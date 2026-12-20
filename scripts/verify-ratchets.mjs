/**
 * Anti-pattern ratchets (docs/sdlc-audit.md, shortlist items 1 and 3).
 *
 * Two shrink-only ratchets that convert the extraction direction from
 * advice into physics:
 *
 * 1. God-file line counts may never exceed the ceiling recorded here.
 *    The escape direction is proven — src/lib/session/ is full of modules
 *    extracted from these files — but nothing stopped re-absorption until
 *    this gate. Lower a ceiling in the same commit that pays a file down;
 *    never raise one without a written reason in the comment below.
 * 2. react-hooks/exhaustive-deps suppressions may never exceed the count
 *    recorded here. Stale closures over transfer/session state are the
 *    defect class behind the sender-stuck-terminal bug (#182) and the
 *    seat-identity resume mismatch; the suppression pattern is what agents
 *    copy from the god-files they edit. Fix suppressions by correcting
 *    the dependencies or stabilizing with refs — then lower this number.
 *
 * Both ratchets are shrink-only: tightening is always welcome, growth is
 * red. Run: node scripts/verify-ratchets.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let failures = 0;
const out = (ok, label, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

// Recorded 2026-12-15 at the audit. Lower in the same commit that extracts.
// 2026-12-18: the tightening commit (8d7b2029) set aspirational ceilings AND
// broke this script with a syntax error in the same stroke — so it never ran,
// never verified its own numbers, and the files were never actually at those
// sizes. Ceilings re-recorded at measured reality; zero headroom, as designed.
const GOD_FILE_CEILINGS = {
  'src/lib/webrtc.ts': 3406,
  'src/lib/session/messageEngine.ts': 2928,
  'src/views/SingleScreenApp.tsx': 2864,
  'src/views/ChatView.tsx': 2304,
  'src/lib/SessionContext.tsx': 2158,
  'src/components/MessageCard.tsx': 1931,
  'src/views/SpaceView.tsx': 1461,
};

// Any src file NOT listed above may still never exceed the smallest god-file
// ceiling — otherwise the ratchet only guards yesterday's god-files while a
// new one grows next door. Renaming a file does not escape this net: the cap
// applies to every .ts/.tsx in src/ regardless of name.
const GLOBAL_FILE_CAP = 1541;

for (const [file, ceiling] of Object.entries(GOD_FILE_CEILINGS)) {
  const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  out(lines <= ceiling, `${file} within its line ceiling`, `${lines}/${ceiling}${lines < ceiling ? ` — tighten the ratchet: ceiling can drop to ${lines}` : ''}`);
}

// exhaustive-deps suppressions across src/ — recorded at 20 on 2026-12-15.
const SUPPRESSION_CEILING = 20;
const ANY_CEILING = 62;

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(full)) out.push(full);
  }
  return out;
}

{
  const srcRoot = fileURLToPath(new URL('../src', import.meta.url));
  for (const file of walk(srcRoot)) {
    const rel = file.replace(/^.*?[\\/]src[\\/]/, 'src/').replaceAll('\\', '/');
    if (rel in GOD_FILE_CEILINGS) continue;
    const text = readFileSync(file, 'utf8');
    const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    out(lines <= GLOBAL_FILE_CAP, `${rel} within the global per-file cap`, `${lines}/${GLOBAL_FILE_CAP}`);
  }
}

const countPattern = (re) => {
  let total = 0;
  for (const file of walk(fileURLToPath(new URL('../src', import.meta.url)))) {
    const text = readFileSync(file, 'utf8');
    total += (text.match(re) || []).length;
  }
  return total;
};

const suppressions = countPattern(/exhaustive-deps/g);
out(suppressions <= SUPPRESSION_CEILING, 'exhaustive-deps suppressions within ceiling', `${suppressions}/${SUPPRESSION_CEILING}${suppressions < SUPPRESSION_CEILING ? ' — tighten the ratchet' : ''}`);

// Honest count recorded 2026-12-15: 62 (': any' annotations plus 'as any'
// casts across src/). The audit's first grep undercounted at 57 — shell
// escaping; this gate counts in pure JS so the number cannot lie that way.
const anyCount = countPattern(/:\s*any\b|\bas any\b/g);
out(anyCount <= ANY_CEILING, 'any-type usages within ceiling', `${anyCount}/${ANY_CEILING}`);

if (failures) {
  console.log(`RESULT FAIL — ${failures} ratchet violation(s): extract before adding, or fix suppressions before suppressing`);
  process.exit(1);
}
console.log('RESULT PASS — god-file and suppression ratchets hold');
