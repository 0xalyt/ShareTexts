/* verify-v2-memberless-wait — Phase B slice B4 evidence.
 * Creator creates a v2 room, then disconnects (leaving the room memberless).
 * A joiner enrols through the fragment link while zero members are online:
 *   1. The joiner enters the room in an honest waiting state
 *      (data-testid="room-key-pending") with the composer disabled.
 *   2. When the creator returns (reloads its own tab and resumes its v2
 *      seat), the creator wraps the room contentSecret to the joiner's
 *      ephemeral ECDH key.
 *   3. The joiner's waiting state clears automatically, the composer
 *      unlocks, and its vault holds the byte-identical contentSecret. */
import { launchBrowser, URL, gotoPage, waitForChat, readVaultCredentials } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};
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
  const vaultCreator = await readVaultCredentials(creator, enrolled.roomId);
  out('creator vault holds contentSecret + linkSecret', !!vaultCreator?.contentSecret && !!vaultCreator?.linkSecret);

  // Creator goes offline (navigates to about:blank so its WebSocket closes
  // while its IndexedDB + localStorage stay intact in creatorCtx).
  await creator.goto('about:blank');
  await creator.waitForTimeout(1200);

  // Joiner enters the now-memberless room via fragment link.
  const joinerCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const joiner = await joinerCtx.newPage();
  await gotoPage(joiner, `${URL}/s/${shortCodeOf(enrolled.roomId)}#${vaultCreator.linkSecret}`, { waitUntil: 'domcontentloaded' });

  const pendingBanner = joiner.getByTestId('room-key-pending');
  const sawWaiting = await pendingBanner.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false);
  out('memberless joiner sees honest waiting state', sawWaiting);

  const composerDisabledWhileWaiting = await joiner.getByTestId('composer').isDisabled().catch(() => false);
  out('composer is disabled while waiting for content key', composerDisabledWhileWaiting);

  // Creator returns — restores its v2 seat and wraps the content key for the waiting joiner.
  await gotoPage(creator, URL, { waitUntil: 'domcontentloaded' });
  await waitForChat(creator, 'returning creator').catch(() => {});

  const cleared = await pendingBanner.waitFor({ state: 'hidden', timeout: 20000 }).then(() => true).catch(() => false);
  out('waiting state clears once creator returns and wraps key', cleared);

  const composerEnabledAfter = await joiner.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="composer"]');
      return !!el && !el.hasAttribute('disabled');
    },
    null,
    { timeout: 15000 },
  ).then(() => true).catch(() => false);
  out('composer unlocks once content key arrives', composerEnabledAfter);

  const vaultJoiner = await readVaultCredentials(joiner, enrolled.roomId);
  out(
    'joiner vault contentSecret matches creator after return',
    !!vaultJoiner?.contentSecret && vaultJoiner.contentSecret === vaultCreator.contentSecret,
  );
} catch (error) {
  out('memberless-wait gate ran to completion', false, error.message);
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter(r => !r.ok);
console.log(`verify-v2-memberless-wait: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
