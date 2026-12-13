#!/usr/bin/env node
/**
 * verify-deadcode.mjs — exact dead-code ratchet, powered by Knip.
 *
 *   node scripts/verify-deadcode.mjs                  check the baseline
 *   node scripts/verify-deadcode.mjs --write-baseline shrink it after cleanup
 *
 * Knip finds unused files, exports, exported types and duplicate named/default
 * exports. The repository does not pretend its historical baseline is clean:
 * scripts/verify-deadcode.baseline.json records the current truth exactly.
 * The gate is still deterministic — anything new fails, anything fixed must
 * shrink the baseline in the same commit, and a removed item cannot quietly
 * come back because the stale baseline entry fails as "missing" until removed.
 *
 * Known analysis limits are recorded in the baseline file itself. The largest
 * one: browser gates import some production modules by the web-absolute string
 * `/src/…` inside page.evaluate(), which static analysis cannot resolve. Those
 * rows are therefore baselined once, not silently ignored forever.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'verify-deadcode.baseline.json');
const KNIP_PATH = join(ROOT, 'node_modules', 'knip', 'bin', 'knip.js');
const WRITE = process.argv.includes('--write-baseline');

let failures = 0;
const out = (ok, label, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

const keyOf = (issue) => JSON.stringify([issue.type, issue.file, issue.name]);
const sortIssues = (issues) => [...issues].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));

function canonicalize(report) {
  const issues = new Map();
  const put = (type, file, name) => {
    const issue = { type, file, name };
    issues.set(keyOf(issue), issue);
  };
  for (const row of report.issues ?? []) {
    for (const item of row.files ?? []) put('file', row.file, item.name);
    for (const item of row.exports ?? []) put('export', row.file, item.name);
    for (const item of row.types ?? []) put('type', row.file, item.name);
    for (const pair of row.duplicates ?? []) {
      const names = pair.map((item) => item.name).sort().join(' + ');
      put('duplicate', row.file, names);
    }
  }
  return sortIssues([...issues.values()]);
}

/** The checked-in baseline is grouped by file so a review shows one export
 *  list per module instead of five JSON objects per symbol. Comparison always
 *  happens on the flattened canonical rows above. */
function groupIssues(issues) {
  const grouped = { files: [], exports: {}, types: {}, duplicates: {} };
  for (const issue of issues) {
    if (issue.type === 'file') grouped.files.push(issue.file);
    else {
      const bucket = issue.type === 'export' ? 'exports' : issue.type === 'type' ? 'types' : 'duplicates';
      (grouped[bucket][issue.file] ||= []).push(issue.name);
    }
  }
  return grouped;
}

function flattenIssues(grouped) {
  const issues = [];
  for (const file of grouped?.files ?? []) issues.push({ type: 'file', file, name: file });
  for (const [bucket, type] of [['exports', 'export'], ['types', 'type'], ['duplicates', 'duplicate']]) {
    for (const [file, names] of Object.entries(grouped?.[bucket] ?? {})) {
      for (const name of names) issues.push({ type, file, name });
    }
  }
  return sortIssues(issues);
}

function countsOf(issues) {
  const counts = { files: 0, exports: 0, types: 0, duplicates: 0 };
  for (const issue of issues) {
    if (issue.type === 'file') counts.files++;
    else if (issue.type === 'export') counts.exports++;
    else if (issue.type === 'type') counts.types++;
    else if (issue.type === 'duplicate') counts.duplicates++;
  }
  return counts;
}

const describe = (issue) => `${issue.type}  ${issue.file}  ${issue.name}`;
const printDiff = (title, rows) => {
  if (!rows.length) return;
  console.log(`\n${title} (${rows.length})`);
  for (const row of rows.slice(0, 40)) console.log(`  ${describe(row)}`);
  if (rows.length > 40) console.log(`  … ${rows.length - 40} more`);
};

if (!existsSync(KNIP_PATH)) {
  out(false, 'knip is installed', 'run npm install');
  process.exit(1);
}

const run = spawnSync(process.execPath, [
  KNIP_PATH,
  '--no-progress',
  '--reporter', 'json',
  '--no-exit-code',
], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});

if (run.error || run.status !== 0) {
  out(false, 'knip analysis completes', String(run.error || run.stderr || run.status).slice(0, 500));
  process.exit(1);
}

let report;
try {
  report = JSON.parse(run.stdout);
} catch (error) {
  out(false, 'knip emits parseable JSON', String(error).slice(0, 200));
  process.exit(1);
}

const current = canonicalize(report);
const counts = countsOf(current);
const knipVersion = JSON.parse(readFileSync(join(ROOT, 'node_modules', 'knip', 'package.json'), 'utf8')).version;

if (WRITE) {
  const baseline = {
    baselineVersion: 1,
    tool: `knip@${knipVersion}`,
    scope: ['files', 'exports', 'types', 'duplicates'],
    policy: 'Exact no-growth ratchet. Fix dead code, then regenerate this file in the same commit. Never grow it to hide new dead code.',
    knownAnalysisLimits: [
      'Browser gates can import modules through web-absolute /src/… strings inside page.evaluate(); Knip cannot resolve those as filesystem imports.',
      'One-off diagnostic scripts remain baselined until they are either wired into npm/CI or deleted. The ratchet prevents new orphans while the archive is worked down.',
      'Duplicate named/default component exports are recorded as legacy API surface. New code should export one shape only.',
    ],
    counts,
    issues: groupIssues(current),
  };
  writeFileSync(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`PASS  dead-code baseline written — ${counts.files} files, ${counts.exports} exports, ${counts.types} types, ${counts.duplicates} duplicate pairs`);
  process.exit(0);
}

if (!existsSync(BASELINE_PATH)) {
  out(false, 'dead-code baseline exists', 'run node scripts/verify-deadcode.mjs --write-baseline');
  process.exit(1);
}

const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
const baselineIssues = flattenIssues(baseline.issues);
const baselineCounts = countsOf(baselineIssues);
const currentKeys = new Set(current.map(keyOf));
const baselineKeys = new Set(baselineIssues.map(keyOf));
const added = current.filter((issue) => !baselineKeys.has(keyOf(issue)));
const missing = baselineIssues.filter((issue) => !currentKeys.has(keyOf(issue)));

out(baseline.tool === `knip@${knipVersion}`, 'baseline matches the installed knip version', `${baseline.tool || 'unknown'} vs knip@${knipVersion}`);
out(added.length === 0, 'no new dead files, unused exports, unused types, or duplicate exports', added.length ? `${added.length} new` : 'clean');
out(missing.length === 0, 'baseline shrinks when dead code is fixed', missing.length ? `${missing.length} stale entr${missing.length === 1 ? 'y' : 'ies'}` : 'exact');

printDiff('NEW DEAD CODE — fix it; do not grow the baseline', added);
printDiff('FIXED OR RENAMED BASELINE ITEMS — regenerate with --write-baseline', missing);

console.log(`\n[verify-deadcode] current ${counts.files} files / ${counts.exports} exports / ${counts.types} types / ${counts.duplicates} duplicate pairs; baseline ${baselineCounts.files} / ${baselineCounts.exports} / ${baselineCounts.types} / ${baselineCounts.duplicates}`);
if (failures) {
  console.log('[verify-deadcode] RED');
  process.exit(1);
}
console.log('[verify-deadcode] GREEN');
