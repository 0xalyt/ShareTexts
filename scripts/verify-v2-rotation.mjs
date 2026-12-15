/* verify-v2-rotation — Phase A slice 6 evidence. The creator rotates the
 * enrolment ticket through the real UI control; the vault updates; the OLD
 * fragment link stops enroling immediately; the NEW link enrols. This is
 * the leak-recovery promise of the whole credential design. */
import { launchBrowser, URL, gotoPage, waitForChat, readVaultCredentials } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const shortCodeOf = (roomId) => roomId.replace(/-/g, '').slice(0, 8).toLowerCase();

const browser = await launchBrowser();
try {
  const creatorCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const creator = await creatorCtx.newPage();
  await gotoPage(creator, URL, { waitUntil: 'domcontentloaded' });
  await creator.getByTestId('home-send').click();
  await creator.waitForFunction(() => !!localStorage.getItem('sharetext.session.v1'), null, { timeout: 20000 });
  const enrolled = await creator.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1') || 'null'));
  out('creator room exists', !!enrolled?.roomId);

  const vault1 = await readVaultCredentials(creator, enrolled.roomId);
  out('vault holds the original ticket', !!vault1?.linkSecret);

  // The real UI path: link segment, then the rotate control.
  await creator.locator('#send-segments-tab-link').click({ timeout: 10000 }).catch(async () => {
    await creator.getByRole('tab', { name: /link/i }).click();
  });
  await creator.getByTestId('rotate-link').click({ timeout: 10000 });
  await creator.waitForFunction(
    (rid) => new Promise((resolve) => {
      const open = indexedDB.open('sharetext-credential-vault-v2', 1);
      open.onsuccess = () => {
        try {
          const req = open.result.transaction('credentials', 'readonly').objectStore('credentials').get(rid);
          req.onsuccess = () => resolve(!!req.result?.linkSecret);
          req.onerror = () => resolve(false);
        } catch { resolve(false); }
      };
      open.onerror = () => resolve(false);
    }),
    enrolled.roomId,
    { timeout: 5000 },
  ).catch(() => {});
  // Rotation settles asynchronously: wait until the vault ticket CHANGES.
  let vault2 = null;
  for (let i = 0; i < 40; i++) {
    vault2 = await readVaultCredentials(creator, enrolled.roomId);
    if (vault2?.linkSecret && vault2.linkSecret !== vault1?.linkSecret) break;
    await creator.waitForTimeout(250);
  }
  out('rotation replaces the vault ticket', !!vault2?.linkSecret && vault2.linkSecret !== vault1?.linkSecret);

  // The old link dies immediately — the leak-recovery promise.
  const staleCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const stale = await staleCtx.newPage();
  await gotoPage(stale, `${URL}/s/${shortCodeOf(enrolled.roomId)}#${vault1.linkSecret}`, { waitUntil: 'domcontentloaded' });
  await stale.waitForTimeout(7000);
  const staleJoined = await stale.getByTestId('composer').first().isVisible().catch(() => false);
  out('OLD fragment link no longer enrols', !staleJoined);

  // The new link enrols — same ceremony as before rotation.
  const joinerCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const joiner = await joinerCtx.newPage();
  await gotoPage(joiner, `${URL}/s/${shortCodeOf(enrolled.roomId)}#${vault2.linkSecret}`, { waitUntil: 'domcontentloaded' });
  const joined = await waitForChat(joiner, 'post-rotation joiner').then(() => true).catch(() => false);
  out('NEW fragment link enrols into the same room', joined);
  if (joined) {
    const joinerState = await joiner.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1') || 'null'));
    out('joiner seated in the rotated room', joinerState?.roomId === enrolled.roomId);
  }
} catch (error) {
  out('rotation gate ran to completion', false, error.message);
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter(r => !r.ok);
console.log(`verify-v2-rotation: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
