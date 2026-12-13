// verify-folder-reporting — unit-level proof that count/size/limits exist
// before zip generation can begin. No browser, no Playwright.
//   node scripts/verify-folder-reporting.mjs
import assert from 'node:assert/strict';
import { createFolderArchiveSession } from '../src/lib/folderArchive.js';

let passed = 0;
function pass(message) {
  passed += 1;
  console.log(`PASS ${message}`);
}

function entry(path, text) {
  return { path, blob: new Blob([text]) };
}

const source = [
  entry('report/a.txt', 'aaaa'),
  entry('report/nested/b.txt', 'bbbbbb'),
  entry('report/c.txt', 'cc'),
];
const session = createFolderArchiveSession(source, {
  maxFileBytes: 1024,
  maxArchiveBytes: 1024,
  archiveName: 'report.zip',
});

// The state machine itself is the guardrail: bytes cannot be read into a zip
// until review() has produced the report object the UI renders.
await assert.rejects(
  () => session.build(),
  (error) => error?.code === 'REVIEW_REQUIRED',
);
pass('build before review is refused');

const events = [];
const plan = session.review();
events.push({ type: 'report', count: plan.sourceFileCount, bytes: plan.sourceBytes });

assert.equal(plan.sourceFileCount, 3);
assert.equal(plan.sourceBytes, 12);
assert.equal(plan.includedCount, 3);
assert.equal(plan.skippedLarge.length, 0);
assert.equal(plan.canBuild, true);
pass('review reports count and total size before generation');

const file = await session.build({
  chunkBytes: 4,
  onProgress(done, total) {
    events.push({ type: 'generation', done, total });
  },
});
events.push({ type: 'generated', size: file.size });

assert.equal(events[0].type, 'report');
assert.deepEqual({ count: events[0].count, bytes: events[0].bytes }, { count: 3, bytes: 12 });
assert.ok(events.slice(1).some((event) => event.type === 'generation'), 'progress events exist after the report');
assert.equal(events.at(-1).type, 'generated');
pass('generation events only happen after the report');

// Limit reporting is part of the same pre-generation object, including the
// exact path of a file the archive will leave out.
const limited = createFolderArchiveSession([
  entry('limited/ok.txt', 'ok'),
  { path: 'limited/too-big.bin', blob: { size: 2048 } },
], { maxFileBytes: 1024, maxArchiveBytes: 4096 }).review();
assert.equal(limited.sourceFileCount, 2);
assert.equal(limited.skippedLarge.length, 1);
assert.equal(limited.skippedLarge[0].path, 'limited/too-big.bin');
assert.equal(limited.includedCount, 1);
pass('oversized files are reported by path before generation');

console.log(`\n${passed} folder-reporting checks passed`);
