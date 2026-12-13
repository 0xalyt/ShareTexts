import assert from 'node:assert/strict';
import { build } from 'esbuild';

const result = await build({
  entryPoints: ['src/components/DevicePortrait.tsx'],
  bundle: true, format: 'esm', platform: 'node', write: false,
});
const { DevicePortrait } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
const source = (kind, model) => DevicePortrait({ kind, model }).props.src;

assert.equal(source('phone', 'Pixel 8'), '/devices/pixel-8.webp');
assert.equal(source('phone', 'pixel 8'), '/devices/pixel-8.webp');
for (const model of ['SM-S911B', 'SM-S911B/DS', 'SM-S911U1', 'SAMSUNG SM-S911W']) {
  assert.equal(source('phone', model), '/devices/galaxy-s23.webp', model);
}
assert.equal(source('phone', 'SM-S916B'), '/devices/galaxy-s23-plus.webp');
assert.equal(source('phone', 'SM-S918U1'), '/devices/galaxy-s23-ultra.webp');
for (const model of ['', 'K', 'Pixel 8 Pro', 'Pixel 8a', 'SM-S921B', 'SM-S911B Extra', '../../pixel-8', '<img>']) {
  assert.equal(source('phone', model), '/devices/phone.webp', `unknown or different model: ${model}`);
}
assert.equal(source('tablet', 'Pixel 8'), '/devices/tablet.webp', 'a phone hint must not override the announced category');
assert.equal(source('desktop', 'SM-S911B'), '/devices/desktop.webp');
console.log('PASS exact device photos, conservative fallback, and local-only asset paths');
