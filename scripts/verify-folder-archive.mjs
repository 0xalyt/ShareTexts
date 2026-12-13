// verify-folder-archive — exercises the shipped folder-zip planner and
// streaming builder with no browser. Run:
//   node scripts/verify-folder-archive.mjs
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import {
  archiveFileName,
  createFolderArchiveSession,
  dedupeZipPaths,
  sanitizeZipPath,
} from '../src/lib/folderArchive.js';

let passed = 0;
function ok(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
}

function bytes(text) {
  return new TextEncoder().encode(text);
}

function entry(path, content) {
  const data = typeof content === 'string' ? bytes(content) : content;
  return { path, blob: new Blob([data]) };
}

function sameBytes(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label}: length`);
  for (let i = 0; i < expected.length; i += 1) {
    assert.equal(actual[i], expected[i], `${label}: byte ${i}`);
  }
}

async function build(entries, options = {}) {
  const session = createFolderArchiveSession(entries, {
    maxFileBytes: 16 * 1024 * 1024,
    maxArchiveBytes: 16 * 1024 * 1024,
    archiveName: 'sample.zip',
    ...options,
  });
  const plan = session.review();
  const file = await session.build({ chunkBytes: 1024 });
  return { plan, file, session };
}

// Path sanitization is explicit before any zip exists.
ok('leading slash is stripped', sanitizeZipPath('/root/a.txt') === 'root/a.txt');
ok('drive letter is stripped', sanitizeZipPath('C:\\root\\a.txt') === 'root/a.txt');
ok('backslashes become forward slashes', sanitizeZipPath('root\\nested\\a.txt') === 'root/nested/a.txt');
ok('dot-dot traversal is rejected', sanitizeZipPath('root/../evil.txt') === null);
ok('absolute parent traversal is rejected', sanitizeZipPath('../evil.txt') === null);

const deduped = dedupeZipPaths(['root/a.txt', 'root/a.txt', 'root/a.txt', 'root/b/a.txt']);
ok('exact duplicate paths get numeric suffixes', deduped.join('|') === 'root/a.txt|root/a-2.txt|root/a-3.txt|root/b/a.txt', deduped.join('|'));
ok('equal basenames in different directories are both preserved', deduped[0] === 'root/a.txt' && deduped[3] === 'root/b/a.txt');
ok('archive uses the folder name', archiveFileName('Field notes') === 'Field notes.zip');

// Nested paths, equal basenames, duplicate exact paths and byte roundtrip in
// one real archive. The odd binary payload catches length and CRC mistakes.
const binary = new Uint8Array(4097);
for (let i = 0; i < binary.length; i += 1) binary[i] = (i * 37 + 11) & 0xff;
const entries = [
  entry('sample/docs/readme.txt', 'hello readme'),
  entry('sample/docs/same.txt', 'docs copy'),
  entry('sample/images/same.txt', 'images copy'),
  entry('sample/docs/readme.txt', 'hello readme'),
  entry('sample/bin/payload.bin', binary),
  entry('sample/empty.txt', ''),
];
const { plan, file, session } = await build(entries);
ok('review counts every picked file before generation', plan.sourceFileCount === entries.length, String(plan.sourceFileCount));
ok('review sums bytes before generation', plan.sourceBytes === entries.reduce((sum, item) => sum + item.blob.size, 0), String(plan.sourceBytes));
ok('session reaches built state only after review and confirm', session.state === 'built', session.state);
ok('zip is named as a file', file.name === 'sample.zip', file.name);
ok('preflight zip size is exact', file.size === plan.estimatedArchiveBytes, `${file.size} vs ${plan.estimatedArchiveBytes}`);

const zipped = new Uint8Array(await file.arrayBuffer());
const unzipped = unzipSync(zipped);
const names = Object.keys(unzipped).sort();
ok('nested paths survive in the archive', names.includes('sample/docs/readme.txt') && names.includes('sample/images/same.txt'), names.join(','));
ok('equal basenames in different dirs both exist', Boolean(unzipped['sample/docs/same.txt']) && Boolean(unzipped['sample/images/same.txt']));
ok('duplicate exact path was deduped', Boolean(unzipped['sample/docs/readme-2.txt']), names.join(','));
function passBytes(actual, expected, label) {
  sameBytes(actual, expected, label);
  passed += 1;
  console.log(`PASS ${label} exact`);
}
passBytes(unzipped['sample/docs/readme.txt'], bytes('hello readme'), 'readme roundtrip');
passBytes(unzipped['sample/docs/readme-2.txt'], bytes('hello readme'), 'duplicate roundtrip');
passBytes(unzipped['sample/bin/payload.bin'], binary, 'binary roundtrip');
ok('empty files remain valid empty entries', unzipped['sample/empty.txt']?.length === 0);

// Hostile and mixed separators never become absolute or parent paths.
const hostile = createFolderArchiveSession([
  entry('../evil.txt', 'bad'),
  entry('sample/../evil.txt', 'bad'),
  entry('/sample/absolute.txt', 'absolute'),
  entry('C:\\sample\\drive.txt', 'drive'),
  entry('sample\\back\\slash.txt', 'slash'),
], { maxFileBytes: 1024, maxArchiveBytes: 1024, archiveName: 'hostile.zip' });
const hostilePlan = hostile.review();
ok('two traversal entries are reported before generation', hostilePlan.skippedInvalid.length === 2, String(hostilePlan.skippedInvalid.length));
const hostileFile = await hostile.build({ chunkBytes: 64 });
const hostileUnzip = unzipSync(new Uint8Array(await hostileFile.arrayBuffer()));
ok('stripped relative paths are present', Boolean(hostileUnzip['sample/absolute.txt']) && Boolean(hostileUnzip['sample/drive.txt']) && Boolean(hostileUnzip['sample/back/slash.txt']), Object.keys(hostileUnzip).join(','));
ok('no traversal entry reached the archive', !Object.keys(hostileUnzip).some((name) => name.includes('..') || name.startsWith('/') || /^[A-Za-z]:/.test(name)));

// Oversized entries are named in preflight and never enter the output.
const oversized = createFolderArchiveSession([
  entry('small/ok.txt', 'ok'),
  { path: 'big/too-big.bin', blob: { size: 2048 } },
], { maxFileBytes: 1024, maxArchiveBytes: 4096, archiveName: 'limited.zip' });
const oversizedPlan = oversized.review();
ok('oversize report names the skipped file', oversizedPlan.skippedLarge.length === 1 && oversizedPlan.skippedLarge[0].path === 'big/too-big.bin');
ok('oversize input stays out of included files', oversizedPlan.includedCount === 1 && oversizedPlan.included[0].path === 'small/ok.txt');

// Empty input is a clean preflight rejection, not a corrupt zip or a throw
// inside the compressor.
const emptySession = createFolderArchiveSession([], { archiveName: 'empty.zip' });
const emptyPlan = emptySession.review();
ok('empty input is reported as empty', emptyPlan.empty === true && emptyPlan.canBuild === false);
await assert.rejects(
  () => emptySession.build(),
  (error) => error?.code === 'EMPTY',
);
passed += 1;
console.log('PASS empty input rejects before generation');

// The classic zip count ceiling is reported before generation rather than
// producing a wrapped two-byte central-directory count.
const manyEntries = Array.from({ length: 65536 }, (_, index) => entry(`many/${index}.txt`, ''));
const manyPlan = createFolderArchiveSession(manyEntries, { maxFileBytes: 1024, maxArchiveBytes: 64 * 1024 * 1024 }).review();
ok('entry-count overflow blocks before generation', manyPlan.countOverflow === 1 && manyPlan.canBuild === false, String(manyPlan.countOverflow));

console.log(`\n${passed} folder-archive checks passed`);
