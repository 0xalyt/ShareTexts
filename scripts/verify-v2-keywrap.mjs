/* verify-v2-keywrap — Phase B evidence. A joiner enrols through the
 * fragment link; an online member wraps the room contentSecret to the
 * joiner's ephemeral ECDH key; the wrap travels the relay as opaque
 * ciphertext; the joiner verifies the member's signature, confirms the
 * signed joiner-key is its own, unwraps — and the unwrapped secret is
 * byte-identical to the creator's. Proof the peer-brokered path executes
 * end to end, not just in the unit harness. */
import { launchBrowser, URL, gotoPage, waitForChat, readVaultCredentials } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const shortCodeOf = (roomId) => roomId.replace(/-/g, '').slice(0, 8).toLowerCase();
const wrapEvents = (page) => page.evaluate(() => window.__sharetextKeywrap ?? []);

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
  out('creator vault holds contentSecret + ticket', !!vaultCreator?.contentSecret && !!vaultCreator?.linkSecret);

  const joinerCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const joiner = await joinerCtx.newPage();
  await gotoPage(joiner, `${URL}/s/${shortCodeOf(enrolled.roomId)}#${vaultCreator.linkSecret}`, { waitUntil: 'domcontentloaded' });
  const joined = await waitForChat(joiner, 'keywrap joiner').then(() => true).catch(() => false);
  out('joiner enrols through the fragment link', joined);

  // The brokerage is asynchronous courtesy traffic — give the wrap a
  // moment to ride the relay both ways.
  let sent = [];
  let accepted = [];
  for (let i = 0; i < 40; i++) {
    sent = await wrapEvents(creator);
    accepted = await wrapEvents(joiner);
    if (sent.some(e => e.startsWith('wrap-sent')) && accepted.includes('wrap-accepted')) break;
    await creator.waitForTimeout(250);
  }
  out('member wrapped the content key for the joiner', sent.some(e => e.startsWith('wrap-sent')), sent.join(','));
  out('joiner verified + accepted the wrap', accepted.includes('wrap-accepted'), accepted.join(','));
  out('no key divergence between custody and wrap', !accepted.includes('divergence'), accepted.join(','));

  const vaultJoiner = await readVaultCredentials(joiner, enrolled.roomId);
  out('joiner vault contentSecret is byte-identical to the creator\'s',
    !!vaultJoiner?.contentSecret && vaultJoiner.contentSecret === vaultCreator.contentSecret);
} catch (error) {
  out('keywrap gate ran to completion', false, error.message);
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter(r => !r.ok);
console.log(`verify-v2-keywrap: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
