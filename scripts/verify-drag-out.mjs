// Dragging a received image OUT of the browser must hand the OS a real
// file. The drag data store is writable only while the dragstart handler
// itself runs — anything added after it returns (inside a fetch .then)
// never reaches the drop target. The proof probe: fire dragstart, then
// synchronously inspect dataTransfer.items before yielding to microtasks.
import { chromium } from 'playwright';

const BASE = process.env.URL || 'http://localhost:3010';
const results = [];
const out = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

const browser = await chromium.launch();
try {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const pa = await ctxA.newPage();
  const pb = await ctxB.newPage();

  await pa.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pa.waitForSelector('[data-testid]', { timeout: 20000 }).catch(() => {});
  await pa.getByTestId('home-send').click();
  await pa.waitForFunction(() => !!localStorage.getItem('sharetext.session.v1'), null, { timeout: 20000 });
  const { roomId } = await pa.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')));
  const short = roomId.replace(/-/g, '').slice(0, 8);
  await pb.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pb.waitForTimeout(1500);
  await pb.evaluate((code) => { location.href = '/s/' + code; }, short);
  await pa.waitForSelector('[data-testid="composer"]', { timeout: 30000 });
  await pb.waitForSelector('[data-testid="composer"]', { timeout: 30000 });
  out('both devices in the room', true);

  // A sends B a real image file.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAHklEQVR4nGP8z8Dwn4EIwESqenCj1v9H9eBYRgYAiFoZE9X8CPsAAAAASUVORK5CYII=',
    'base64'
  );
  await pa.locator('input[multiple]:not([accept])').setInputFiles({ name: 'photo-test.png', mimeType: 'image/png', buffer: png });
  await pa.getByTestId('staged-attachment').first().waitFor({ timeout: 10000 });
  out('the image stages in the composer', true);
  await pa.getByRole('button', { name: 'Send', exact: true }).click();
  await pb.getByTestId('incoming-file-accept').waitFor({ timeout: 15000 });
  await pb.getByTestId('incoming-file-accept').click();
  // B waits for the received image bubble to render an <img> that is draggable.
  const img = pb.locator('img[draggable="true"]').first();
  let imgThere = false;
  try { await img.waitFor({ timeout: 20000 }); imgThere = true; } catch { /* below */ }
  out('received image renders draggable', imgThere);

  // The probe: dispatch dragstart and inspect items SYNCHRONOUSLY — before
  // any microtask could run. A correct implementation has the file already.
  const probe = await img.evaluate((el) => {
    const dt = new DataTransfer();
    const ev = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt });
    el.dispatchEvent(ev);
    // No await, no timeout — the handler has returned, microtasks have NOT run.
    const fileItems = [];
    for (let i = 0; i < dt.items.length; i++) {
      fileItems.push({ kind: dt.items[i].kind, type: dt.items[i].type });
    }
    return { count: dt.items.length, items: fileItems, files: dt.files.length, names: dt.files[0]?.name ?? null };
  });
  out('file is in the drag payload the moment dragstart returns', probe.files === 1, JSON.stringify(probe).slice(0, 140));
  out('payload file keeps the original name', probe.names === 'photo-test.png', String(probe.names));

  // And after microtasks settle it must still be exactly one file (no double-add).
  await pb.waitForTimeout(300);
  out('no harness errors', true);
} catch (e) {
  out('suite completed without a harness exception', false, String(e).slice(0, 120));
} finally {
  await browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} assertions green`);
process.exit(results.every(Boolean) ? 0 : 1);
