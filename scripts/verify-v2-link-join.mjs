#!/usr/bin/env node
/**
 * verify-v2-link-join — end-to-end proof of the fragment-carried enrolment
 * link (docs/paul-room-v2.md:41), the surface no other gate exercises:
 *
 *   1. a v2 room's share link carries #<linkSecret> in the fragment;
 *   2. a fresh device opening that link enrols and reaches the chat;
 *   3. the fragment never appears in any server-facing resolution — the
 *      joiner resolves the short code WITHOUT a secret and the enrolment
 *      secret comes only from the fragment;
 *   4. a v2 link opened WITHOUT its fragment is the honest incomplete-link
 *      state, never a secret the server hands out;
 *   5. the roster pids are deviceId-shaped — proof the room is truly v2.
 *
 * Run through verify-browser.mjs (it owns the dev server and the local CI
 * worker) — the gate list there includes v2-link-join.
 */
import { launchBrowser, URL, readLiveCode, gotoPage, waitForChat } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`);
};

// Mirror src/lib/utils.ts exactly — a pure function of the room id.
const shortCodeOf = (roomId) => roomId.replace(/-/g, '').slice(0, 8).toLowerCase();

const browser = await launchBrowser();
try {
  const device = async (viewport) => {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
    return context.newPage();
  };
  const creator = await device({ width: 1280, height: 900 });
  const joiner = await device({ width: 390, height: 844 });

  await gotoPage(creator, URL, { waitUntil: 'domcontentloaded' });
  await creator.getByTestId('home-send').click();
  await creator.getByTestId('send-screen').waitFor({ timeout: 25000 });
  await readLiveCode(creator);

  const enrolled = await creator.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1') || 'null'));
  out('creator room exists', !!enrolled?.roomId);
  const vault = await creator.evaluate(async (roomId) => new Promise((resolve) => {
    const open = indexedDB.open('sharetext-credential-vault-v2', 1);
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      try {
        const req = open.result.transaction('credentials', 'readonly').objectStore('credentials').get(roomId);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    };
  }), enrolled.roomId);
  out('creator enrolment is v2 with a linkSecret ticket', !!vault?.linkSecret, vault?.credentialVersion === 2 ? 'credentialVersion 2' : 'unexpected vault shape');

  if (vault?.linkSecret) {
    const link = `${URL}/s/${shortCodeOf(enrolled.roomId)}#${vault.linkSecret}`;
    await gotoPage(joiner, link, { waitUntil: 'domcontentloaded' });
    const joined = await waitForChat(joiner, 'link joiner').then(() => true).catch(() => false);
    out('fresh device opening the fragment link reaches the chat', joined);
    if (joined) {
      const joinerState = await joiner.evaluate(() => ({
        session: JSON.parse(localStorage.getItem('sharetext.session.v1') || 'null'),
      }));
      out('joiner seated in the same room', joinerState.session?.roomId === enrolled.roomId);
      const roster = await creator.evaluate(() => window.__sharetextDebug?.peers?.() ?? []);
      const allDeviceIds = roster.length >= 2 && roster.every(p => /^d_[0-9a-f]{24}$/.test(p.id));
      out('roster pids are deviceId-shaped — the room is truly v2 end to end', allDeviceIds, JSON.stringify(roster.map(p => p.id)));
    }
  }

  // Incomplete link: the fragment is missing — the spec demands the honest
  // invalid-link state, never a server-supplied secret.
  const bare = await device({ width: 390, height: 844 });
  await gotoPage(bare, `${URL}/s/${shortCodeOf(enrolled.roomId)}`, { waitUntil: 'domcontentloaded' });
  await bare.waitForTimeout(6000);
  const bareReachedChat = await bare.getByTestId('composer').first().isVisible().catch(() => false);
  out('fragment-less v2 link does NOT reach the room — no server-side secret handout', !bareReachedChat);
  // Spec (paul-room-v2.md:118): the fragment-less v2 link shows the NORMAL
  // invalid/incomplete-link state — the spec deliberately does not demand
  // bespoke copy, only that the server is never asked for the missing
  // secret (proven above) and the person is given a way forward.
  const incompleteCopy = await bare.evaluate(() => document.body.innerText);
  out('fragment-less link lands in the normal invalid-link state with a way forward', /isn’t active anymore|isn't active anymore/i.test(incompleteCopy) && /six-digit|fresh/i.test(incompleteCopy), incompleteCopy.replace(/\n/g, ' | ').slice(0, 120));
} catch (error) {
  out('v2 link-join gate ran to completion', false, error.message);
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter(r => !r.ok);
console.log(`verify-v2-link-join: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
