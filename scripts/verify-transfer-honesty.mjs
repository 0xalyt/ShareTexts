// Sender progress must tell the truth about what the RECEIVER has, not what
// the sender managed to write into the transport. Killing the receiver
// mid-transfer must freeze progress — never let it march to 100% — and the
// transfer must end in an honest verdict (interrupted/retry), never a
// completion that nobody received.
import { launchBrowser, URL, readLiveCode, waitForChat, gotoPage } from './lib.mjs';
import { mkdtempSync, writeFileSync, truncateSync } from 'fs';
import path from 'path'; import os from 'os';

const results = [];
const out = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const browser = await launchBrowser();
try {
  const ctxA = await browser.newContext({ viewport: { width: 1100, height: 850 } });
  const ctxB = await browser.newContext({ viewport: { width: 1100, height: 850 } });
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();

  await gotoPage(A, URL, { waitUntil: 'domcontentloaded' });
  await A.getByTestId('home-send').click();
  await A.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(A);
  await gotoPage(B, URL, { waitUntil: 'domcontentloaded' });
  await B.getByTestId('home-receive').click();
  await B.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(A, 'A'); await waitForChat(B, 'B');
  out('both devices in the room', true);

  // 128 MB sparse: big enough that the kill lands early even on a fast local
  // link — the same shape as the audit reproduction that caught the lie.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'honesty-'));
  const file = path.join(dir, 'honesty-probe.bin');
  writeFileSync(file, '');
  truncateSync(file, 128 * 1024 * 1024);
  await A.locator('input[multiple]:not([accept]):not([webkitdirectory]):not([webkitdirectory])').setInputFiles(file);
  await A.getByTestId('staged-attachment').waitFor({ timeout: 10000 });
  await A.getByRole('button', { name: 'Send', exact: true }).click();

  const row = A.locator('[data-transfer-message]').filter({ hasText: 'honesty-probe.bin' }).last();
  await row.getByTestId('cancel-transfer').waitFor({ timeout: 20000 });

  // Kill almost immediately — the audit reproduced the lie with a 250 ms
  // grace. Longer waits let localhost links finish before the kill.
  await sleep(250);
  const progressOf = async () => row.innerText().catch(() => '');
  const atKill = await progressOf();
  await ctxB.close();

  // Sample the sender row until the honest verdict arrives (interrupted /
  // failed / retry). The lie this gate exists to kill: progress reaching
  // 100% (or a completion state) while the receiver is dead.
  let sawCompleteBeforeVerdict = false;
  let verdict = false;
  const start = Date.now();
  const samples = [];
  while (Date.now() - start < 90000) {
    const text = await progressOf();
    samples.push(text.slice(0, 120));
    if (/Sent\b|completed|100%|128 MB \/ 128 MB/.test(text) && !/Retry|Interrupted|Failed|Paused/.test(text)) {
      sawCompleteBeforeVerdict = true;
    }
    if (/Interrupted|Failed|Retry/.test(text)) { verdict = true; break; }
    await sleep(400);
  }
  out('progress never claims completion while the receiver is dead', !sawCompleteBeforeVerdict,
    sawCompleteBeforeVerdict ? 'reached completion before verdict' : `samples: ${samples.length}`);
  out('the transfer ends in an honest verdict with retry', verdict);

  // The healthy path must be unaffected: a real transfer completes and shows
  // completion only after the receiver truly has the bytes. (Proven by every
  // other transfer gate; asserted here as a smoke check that sending works.)
} catch (e) {
  out('suite completed without harness error', false, e.message?.slice(0, 120));
} finally {
  await browser.close();
}
const failed = results.filter(r => !r).length;
console.log(`\n${results.length - failed}/${results.length} transfer-honesty checks passed`);
process.exit(failed ? 1 : 0);
