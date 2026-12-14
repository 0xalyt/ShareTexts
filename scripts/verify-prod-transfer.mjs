// Production smoke: pair on the LIVE site, text both ways, 3MB file A→B,
// and room persistence across A's refresh. Uses the repo's proven helpers.
// The file check is byte-exact: a bubble rendering the filename proves only
// that metadata arrived — the release standard is that the receiver can
// download bytes identical to what was sent.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { launchBrowser, sleep, readLiveCode, waitForChat } from './lib.mjs';

const LIVE = process.env.PROD_URL || 'https://sharetexts.online/';
const FAILS = [];
const ok = (name, cond) => {
  console.log(`${cond ? 'OK ' : 'FAIL'} ${name}`);
  if (!cond) FAILS.push(name);
};

// Position-dependent payload: uniform bytes cannot detect reordering or
// truncation passing as completion. byte[i] = i % 251 catches both.
const payload = Buffer.alloc(3 * 1024 * 1024);
for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
const payloadSha = createHash('sha256').update(payload).digest('hex');

async function main() {
  const browser = await launchBrowser();
  const ctxA = await browser.newContext({ acceptDownloads: true });
  const ctxB = await browser.newContext({ acceptDownloads: true });
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  const errs = [];
  for (const [n, p] of [['A', A], ['B', B]]) p.on('pageerror', e => errs.push(`[${n}] ${e.message}`));

  await A.goto(LIVE, { waitUntil: 'domcontentloaded' });
  await B.goto(LIVE, { waitUntil: 'domcontentloaded' });

  // Pair via the same entry points the E2E uses.
  await A.getByRole('button', { name: 'Send' }).first().click();
  await A.getByRole('group', { name: 'Pairing code' }).waitFor({ timeout: 15000 });
  const code = await readLiveCode(A);
  await B.getByRole('button', { name: 'Receive' }).first().click();
  // The join input is now Rare UI's OtpInput — six slot inputs, all
  // inputmode=numeric. Fill the FIRST slot: its fill-forward distributes
  // the whole code across all six, exactly like a human paste (same path
  // verify-mobile-ui uses). The old strict locator resolved to 6 elements
  // and crashed before pairing ever started.
  await B.locator('input[inputmode="numeric"]').first().fill(code);
  await waitForChat(B, 'B');
  await waitForChat(A, 'A');
  ok('pair → both in chat', true);

  // Text A→B.
  await A.locator('textarea').first().fill('prod ping from A');
  await A.getByRole('button', { name: 'Send', exact: true }).click();
  await sleep(2500);
  ok('A→B text', (await B.locator('body').innerText()).includes('prod ping from A'));

  // Text B→A.
  await B.locator('textarea').first().fill('prod pong from B');
  await B.getByRole('button', { name: 'Send', exact: true }).click();
  await sleep(2500);
  ok('B→A text', (await A.locator('body').innerText()).includes('prod pong from B'));

  // 3MB file A→B — the exact case that used to hang forever.
  const fin = A.locator('input[type=file]').first();
  ok('file input mounts when connected', (await fin.count()) > 0);
  await fin.setInputFiles({
    name: 'probe.bin',
    mimeType: 'application/octet-stream',
    buffer: payload,
  });
  await sleep(1000);
  await A.getByRole('button', { name: 'Send', exact: true }).click();
  // Metadata is not delivery. The completion signal is the receiver's
  // download affordance — it only renders once the bytes have arrived and
  // the checksum pass has run. A consent offer, if one appears, is accepted
  // first so the bytes can flow at all.
  const acceptBtn = B.locator('[data-transfer-message]').first(); // auto-accept: row, not sheet
  const downloadBtn = B.locator('button[data-testid="transfer-download"]');
  let fileReady = false;
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    if (await acceptBtn.isVisible().catch(() => false)) {
      await acceptBtn.click().catch(() => {});
      continue;
    }
    if ((await downloadBtn.count()) > 0) { fileReady = true; break; }
  }
  ok('A→B 3MB file completes on B (download affordance, not filename)', fileReady);
  if (fileReady) {
    try {
      const [download] = await Promise.all([
        B.waitForEvent('download', { timeout: 30000 }),
        downloadBtn.first().click(),
      ]);
      const saved = await download.path();
      const got = await readFile(saved);
      const gotSha = createHash('sha256').update(got).digest('hex');
      ok('downloaded length matches exactly', got.length === payload.length);
      ok('downloaded bytes are identical (sha-256)', gotSha === payloadSha);
    } catch (e) {
      ok('receiver download produces byte-identical file', false);
      console.log('  download error:', String(e).slice(0, 200));
    }
  } else {
    ok('downloaded bytes are identical (sha-256)', false);
  }

  // Persistence: A refreshes → room must survive (composer returns).
  await A.reload({ waitUntil: 'domcontentloaded' });
  await sleep(7000);
  ok('A reconnects after refresh', (await A.getByTestId('composer').count()) > 0);
  const canSend = (await A.locator('textarea').count()) > 0;
  if (canSend) {
    await A.locator('textarea').first().fill('after refresh');
    await A.getByRole('button', { name: 'Send', exact: true }).click();
    await sleep(2500);
    ok('post-refresh send reaches B', (await B.locator('body').innerText()).includes('after refresh'));
  } else {
    ok('post-refresh send reaches B', false);
  }

  console.log('\npage errors:', errs.length ? errs.slice(0, 4) : 'none');
  console.log(FAILS.length ? `RESULT: ${FAILS.length} FAILED` : 'RESULT: ALL GREEN');
  await browser.close();
  process.exit(FAILS.length ? 1 : 0);
}
main().catch(e => { console.error('FATAL', String(e).slice(0, 400)); process.exit(1); });
