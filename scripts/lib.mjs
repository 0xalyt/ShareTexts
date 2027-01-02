import { chromium, firefox, webkit } from 'playwright';
import fs from 'fs';
import os from 'os';

export const URL = process.env.URL || 'http://localhost:3010';

// ── Shared touch-target contract (single source for audit.mjs + walk) ──
// Every button and link needs a ≥40px hit box in both dimensions. Exempt:
// iOS-style switches (role="switch", ~28px tall by design) and sr-only
// elements (skip links — keyboard targets revealed on focus, not thumbs).
// Self-contained (DOM + params only) so it can be injected into evaluate.
export const TAP_TARGET_MIN = 40;
// NOTE: minTarget cannot default to TAP_TARGET_MIN here — the function is
// serialized into the page via page.evaluate, where module consts don't
// exist. Callers pass { minTarget: TAP_TARGET_MIN } (audit.mjs, walk).
export function tapTargetIssues({ minTarget } = {}) {
  const floor = minTarget ?? 40;
  const issues = [];
  for (const el of document.querySelectorAll('button, a')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (el.getAttribute('role') === 'switch') continue;
    if (el.classList.contains('sr-only')) continue;
    if ((r.width < floor || r.height < floor) && !el.classList.contains('hidden')) {
      issues.push({
        name: (el.getAttribute('aria-label') || el.textContent.trim() || '(icon)').slice(0, 30),
        width: Math.round(r.width),
        height: Math.round(r.height),
      });
    }
  }
  return issues;
}

const KNOWN_PATHS = [
  `${os.homedir()}/.local/bin/google-chrome`,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

export function resolveChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  for (const p of KNOWN_PATHS) {
    try {
      if (fs.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  return undefined; // let playwright find its own bundled browser
}

// Which engine the suites drive. Chromium is the default (it can use the
// machine's own Chrome/Edge via CHROME); firefox and webkit come from
// `npx playwright install firefox webkit` and are what CI runs for the P6
// browser matrix. A suite must pass on all three, so nothing here may depend on
// a Chromium-only API.
export function resolveEngine() {
  const want = (process.env.BROWSER || 'chromium').toLowerCase();
  if (want === 'firefox') return { name: 'firefox', type: firefox };
  if (want === 'webkit' || want === 'safari') return { name: 'webkit', type: webkit };
  return { name: 'chromium', type: chromium };
}

export async function launchBrowser(extraArgs = []) {
  const { name, type } = resolveEngine();
  const args = extraArgs;
  if (name !== 'chromium') return type.launch({ headless: true });
  const executablePath = resolveChrome();
  return chromium.launch(
    executablePath ? { headless: true, executablePath, args } : { headless: true, args }
  );
}

export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export async function gotoPage(page, url, options = {}) {
  const firefox = page.context().browser()?.browserType().name() === 'firefox';
  // The relay-protocol gate stubs a page with goto/url/evaluate only.
  const canWait = typeof page.waitForFunction === 'function';
  const before = firefox && canWait ? await page.evaluate(() => performance.timeOrigin).catch(() => 0) : 0;
  try {
    return await page.goto(url, options);
  } catch (error) {
    const message = String(error?.message || '');
    // Firefox under Cross-Origin-Opener-Policy can finish the navigation and
    // still reject Playwright's wait: NS_BINDING_ABORTED, NS_ERROR_FAILURE, or
    // "interrupted by another navigation" to the same URL. Accept that only
    // when this document is a new load of the requested address.
    if (canWait && firefox && (error?.name === 'TimeoutError' || /NS_BINDING_ABORTED|NS_ERROR_FAILURE|interrupted by another navigation/.test(message))) {
      const target = new globalThis.URL(url, page.url() === 'about:blank' ? 'http://localhost' : page.url());
      const loaded = await page.waitForFunction(({ href, beforeOrigin }) => {
        const here = new URL(location.href);
        return performance.timeOrigin !== beforeOrigin
          && here.origin === new URL(href).origin
          && here.pathname === new URL(href).pathname
          && here.search === new URL(href).search
          && document.readyState !== 'loading';
      }, { href: target.href, beforeOrigin: before }, { timeout: 15000 }).then(() => true).catch(() => false);
      if (loaded) return null;
    }
    if (error?.name !== 'TimeoutError' || !firefox || page.url() !== 'about:blank') throw error;
    const loaded = await page.evaluate(target => location.href === new globalThis.URL(target).href && document.readyState === 'complete', url).catch(() => false);
    if (!loaded) throw error;
    // Juggler can miss navigationCommitted across a COOP process switch.
    return page.goto(url, options);
  }
}

/** Generation-aware pairing seed for tests that must mint a TOTP off-screen.
 *  v1 rooms: the stored session secret IS the seed. v2 rooms: the seed lives
 *  in the credential vault (IndexedDB) — minting from the stored secret
 *  (contentSecret) produces codes the worker correctly rejects. Returns the
 *  seed plus the room's creation anchor. */
export async function readPairingSeed(page, storageKey = 'sharetext.session.v1') {
  const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), storageKey);
  if (!stored?.roomId) return { seed: null, createdAt: 0, stored };
  const vaultSeed = await page.evaluate(async (roomId) => {
    try {
      const creds = await new Promise((resolve) => {
        const open = indexedDB.open('sharetext-credential-vault-v2', 1);
        open.onerror = () => resolve(null);
        open.onsuccess = () => {
          try {
            const tx = open.result.transaction('credentials', 'readonly');
            const req = tx.objectStore('credentials').get(roomId);
            req.onsuccess = () => resolve(req.result ?? null);
            req.onerror = () => resolve(null);
          } catch { resolve(null); }
        };
      });
      return creds?.pairingSecret ?? null;
    } catch { return null; }
  }, stored.roomId);
  return { seed: vaultSeed ?? stored.secret, createdAt: stored.createdAt || 0, stored };
}

// v2 link enrolment: a real share carries the linkSecret in the URL fragment
// (docs/paul-room-v2.md — the link holder IS the key holder). Bare /s/ links
// are correctly refused for v2 rooms, so every harness that joins "through
// the shared link" must navigate with the fragment exactly as a pasted share
// would. Falls back to the bare code for legacy v1 rooms (no vault entry).
export async function readVaultCredentials(page, roomId) {
  return page.evaluate(async (rid) => {
    try {
      return await new Promise((resolve) => {
        const open = indexedDB.open('sharetext-credential-vault-v2', 1);
        open.onerror = () => resolve(null);
        open.onsuccess = () => {
          try {
            const req = open.result.transaction('credentials', 'readonly').objectStore('credentials').get(rid);
            req.onsuccess = () => resolve(req.result ?? null);
            req.onerror = () => resolve(null);
          } catch { resolve(null); }
        };
      });
    } catch { return null; }
  }, roomId);
}

export async function shareLinkFor(page, roomId) {
  const short = roomId.replace(/-/g, '').slice(0, 8);
  const vault = await readVaultCredentials(page, roomId);
  return '/s/' + short + (vault?.linkSecret ? '#' + vault.linkSecret : '');
}

export async function readLiveCode(page) {
  // Desktop starts on QR; choose the code just as a keyboard-code user does.
  await showPairingCode(page);
  await page.waitForFunction(() => document.querySelector('[data-testid="send-screen"]')?.getAttribute('aria-busy') !== 'true');
  // Scope to the pairing-code group and require a stable read: the digit
  // tiles animate code rotation (AnimatePresence popLayout briefly renders
  // the OLD digits while the new ones enter), and an unscoped read can pick
  // up countdown or mid-animation digits and produce a hybrid code. Two
  // consecutive identical reads after the animation settles are trustworthy.
  // Locale-free anchor: the group's aria-label is translated (Arabic RTL
  // suites read the code too), so address it by testid, not English name.
  const group = page.getByTestId('pairing-code');
  for (let attempt = 0; attempt < 10; attempt++) {
    const digits = await group.locator('span').filter({ hasText: /^\d$/ }).allTextContents();
    if (digits.length >= 6) {
      const code = digits.slice(-6).join('');
      if (/^\d{6}$/.test(code)) {
        await sleep(250);
        const again = (await group.locator('span').filter({ hasText: /^\d$/ }).allTextContents()).slice(-6).join('');
        if (again === code) return code;
      }
    }
    await sleep(300);
  }
  throw new Error('could not read a stable pairing code');
}

export async function showPairingCode(page) {
  const tab = page.locator('#send-segments-tab-code');
  await tab.waitFor({ timeout: 30000 });
  if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
}

export async function waitForChat(page, label) {
  // Connected chat mounts the composer (SingleScreenApp renders ChatView once
  // the pair is connected); the composer textarea is the reliable marker.
  await page.getByTestId('composer').first().waitFor({ timeout: 20000 })
    .catch(() => console.log(`WARN: ${label} did not reach chat view in 20s`));
}

/**
 * Width, height and format of an image buffer — PNG or JPEG, which is all the
 * share card is ever allowed to be. A preview crawler cares about the bytes,
 * not our intentions, so gates measure the real file.
 */
export function imageInfo(buf) {
  if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG') {
    return { format: 'png', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      const size = buf.readUInt16BE(i + 2);
      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15 carry the dimensions.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { format: 'jpeg', h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      i += 2 + size;
    }
    return { format: 'jpeg', w: 0, h: 0 };
  }
  return { format: 'unknown', w: 0, h: 0 };
}

/**
 * Click something that the dev server may still be re-rendering.
 *
 * A cold Vite server optimises dependencies once and full-reloads the page
 * when it finishes, so a click that starts on the mount can find its target
 * detached a frame later — Playwright then retries forever against a node that
 * no longer exists and the gate dies with `element was detached from the DOM`.
 * That is how `verify:layout` failed its first pre-push run while passing three
 * times by hand. Wait for the load to settle, then retry the click itself
 * across a reload instead of trusting one attempt.
 */
export async function clickStable(page, locator, attempts = 6) {
  for (let i = 0; i < attempts; i++) {
    try {
      await locator.click({ timeout: 8000 });
      return;
    } catch (err) {
      const msg = String(err && err.message);
      if (!/detached|stable|Timeout|not attached/i.test(msg)) throw err;
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(300);
    }
  }
  throw new Error('could not click an element that stayed attached');
}
