// Real three-profile regression: revealing a file from another device tab
// must replace follow intent created when the longer All thread mounts.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { acceptIncomingFile, pairDevices, joinRoom } from './lib/flow.mjs';

const base = process.env.URL || 'http://localhost:3311';
assert.match(new URL(base).hostname, /^(localhost|127\.0\.0\.1)$/);
const browser = await chromium.launch();
const errors = [], productionRequests = [];
async function device(name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 480 }, locale: 'en' });
  await context.route(/https?:\/\/[^/]*\.workers\.dev\//, route => {
    productionRequests.push(route.request().url());
    return route.abort();
  });
  await context.addInitScript(name => localStorage.setItem('sharetext.deviceName', name), name);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  return page;
}
try {
  const A = await device('Studio'), B = await device('Phone'), C = await device('Tablet');
  const { code } = await pairDevices(A, B, base);
  await joinRoom(C, base, code);
  await A.getByRole('tab', { name: /^Tablet,/ }).waitFor();
  await A.getByRole('tab', { name: /^Phone,/ }).click();
  const composer = A.locator('[data-testid="composer"]:enabled');
  await composer.waitFor();
  await A.locator('input[type="file"]:not([accept]):not([webkitdirectory])').setInputFiles({
    name: 'cross-tab-reveal.txt', mimeType: 'text/plain', buffer: Buffer.from('Keep this file visible'),
  });
  await A.getByTestId('send').click();
  await acceptIncomingFile(B, 'cross-tab-reveal.txt');
  await composer.fill(['After the file', ...Array(26).fill('A taller thread below the requested file')].join('\n'));
  await A.getByTestId('send').click();
  await B.locator('.st-verbatim').filter({ hasText: 'After the file' }).waitFor();
  await A.waitForFunction(() => {
    const el = document.querySelector('.room-scroll.h-full');
    return el.scrollHeight - el.scrollTop - el.clientHeight < 2;
  });
  await A.getByRole('tab', { name: /^Tablet,/ }).click();
  await composer.waitFor();
  await A.getByTestId('room-empty').waitFor();
  console.log('PASS device tab is empty and pinned before revealing a file from another thread');
  await A.getByTestId('transfer-pill-reveal').click();
  assert.equal(await A.getByRole('tab', { name: 'All devices', exact: true }).getAttribute('aria-selected'), 'true');
  const visibleAwayFromBottom = () => {
    const el = document.querySelector('.room-scroll.h-full');
    const row = el.querySelector('[data-transfer-message]');
    const r = row?.getBoundingClientRect(), c = el.getBoundingClientRect();
    return r && r.bottom > c.top && r.top < c.bottom && el.scrollHeight - el.scrollTop - el.clientHeight > 200;
  };
  await A.waitForFunction(visibleAwayFromBottom);
  await composer.pressSequentially('Keep the requested file visible');
  assert.equal(await A.evaluate(visibleAwayFromBottom), true, 'typing must preserve the revealed file after switching threads');
  assert.deepEqual(errors, []);
  assert.deepEqual(productionRequests, []);
  console.log('PASS cross-tab Show file preserves its requested file through continued typing');
} finally {
  await browser.close();
}
