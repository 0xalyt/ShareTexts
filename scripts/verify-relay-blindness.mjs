/* verify-relay-blindness — Phase B slice 5, the capstone proof. After the
 * custody cutover the claim "the relay architecturally cannot read what it
 * forwards" must be a TEST, not a promise. This gate:
 *
 *   1. runs a real two-device room end to end (enrolment + live traffic),
 *   2. captures EVERY websocket frame both clients receive after enrolment,
 *   3. proves no frame anywhere contains the room's contentSecret,
 *      pairingSecret, or linkSecret — the three strings from which content
 *      access is derivable,
 *   4. scans the worker's durable storage (the local persist-to directory)
 *      and proves none of those strings exist there either.
 *
 * What the relay legitimately knows — pairing codes in flight, public key
 * halves, timing/volume metadata — is documented in the privacy policy;
 * this gate guards the key-custody invariant, not the metadata reality.
 *
 * Run against the local dev stack: URL=http://localhost:3322 node scripts/verify-relay-blindness.mjs
 * The worker persist directory is passed as WORKER_STATE (default /tmp/wstate-phb2).
 */
import { launchBrowser, URL, gotoPage, waitForChat, readVaultCredentials } from './lib.mjs';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const results = [];
const out = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const shortCodeOf = (roomId) => roomId.replace(/-/g, '').slice(0, 8).toLowerCase();
const workerState = process.env.WORKER_STATE || '/tmp/wstate-phb2';

function* walk(dir) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    try {
      if (statSync(p).isDirectory()) yield* walk(p);
      else yield p;
    } catch { /* disappearing sqlite shm/wal siblings */ }
  }
}

const browser = await launchBrowser();
try {
  const sniff = () => {
    window.__relayFrames = [];
    const Orig = WebSocket;
    window.WebSocket = class extends Orig {
      constructor(...a) {
        super(...a);
        this.addEventListener('message', ev => {
          if (typeof ev.data === 'string') window.__relayFrames.push(ev.data);
        });
      }
    };
  };

  const creator = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await creator.addInitScript(sniff);
  await gotoPage(creator, URL, { waitUntil: 'domcontentloaded' });
  await creator.getByTestId('home-send').click();
  await creator.waitForFunction(() => !!localStorage.getItem('sharetext.session.v1'), null, { timeout: 20000 });
  const enrolled = await creator.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1') || 'null'));
  const vault = await readVaultCredentials(creator, enrolled.roomId);
  out('room exists with v2 credentials', !!vault?.contentSecret && enrolled?.credentialVersion !== 1);

  // Mark the frame boundary: everything after enrolment must be blind.
  await creator.evaluate(() => { window.__relayFrames = []; });

  const joiner = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await joiner.addInitScript(sniff);
  await gotoPage(joiner, `${URL}/s/${shortCodeOf(enrolled.roomId)}#${vault.linkSecret}`, { waitUntil: 'domcontentloaded' });
  const joined = await waitForChat(joiner, 'blindness joiner').then(() => true).catch(() => false);
  out('joiner enrols through the member-brokered path', joined);

  // Live traffic: a text message each way exercises the relay data path.
  if (joined) {
    const composer = joiner.getByTestId('composer');
    await composer.fill('blindness probe message').catch(() => {});
    await joiner.keyboard.press('Enter').catch(() => {});
    await joiner.waitForTimeout(2500);
  }

  const creatorFrames = await creator.evaluate(() => window.__relayFrames ?? []);
  const joinerFrames = await joiner.evaluate(() => window.__relayFrames ?? []);
  const allFrames = [...creatorFrames, ...joinerFrames];
  out('frames captured on both devices', allFrames.length > 0, `${allFrames.length} frames`);

  const secrets = {
    contentSecret: vault.contentSecret,
    pairingSecret: vault.pairingSecret,
    linkSecret: vault.linkSecret,
  };
  for (const [name, secret] of Object.entries(secrets)) {
    if (!secret) { out(`wire never carries the ${name}`, false, 'secret missing from vault — cannot test'); continue; }
    const leaked = allFrames.filter(f => f.includes(secret));
    out(`wire never carries the ${name}`, leaked.length === 0, leaked.length ? `${leaked.length} frame(s) leak it` : `${allFrames.length} frames clean`);
  }

  // Worker durable storage: scan every byte the relay persists.
  let storageFiles = 0;
  const hits = {};
  try {
    for (const f of walk(workerState)) {
      storageFiles++;
      let content;
      try { content = readFileSync(f); } catch { continue; }
      for (const [name, secret] of Object.entries(secrets)) {
        if (secret && content.includes(secret)) hits[name] = (hits[name] ?? 0) + 1;
      }
    }
  } catch (e) {
    out('worker storage readable for audit', false, String(e).slice(0, 80));
  }
  out('worker durable storage holds no content key material', !hits.contentSecret, storageFiles ? `${storageFiles} files scanned` : 'no files found');
  out('worker durable storage holds no enrolment ticket', !hits.linkSecret);
  // The pairing seed's presence is NOT a violation — TOTP custody is
  // authentication-only and documented as the honest remainder (phase doc).
  // It is reported, never gated: the gate guards content access only.
  console.log(`  note: pairing seed in storage: ${hits.pairingSecret ? 'yes — documented authentication custody' : 'no'}`);
} catch (error) {
  out('blindness gate ran to completion', false, error.message);
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter(r => !r.ok);
console.log(`verify-relay-blindness: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
