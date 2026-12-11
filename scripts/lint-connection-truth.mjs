#!/usr/bin/env node
/**
 * lint-connection-truth — UI must not re-derive peer connectivity.
 *
 * Git history has a recurring failure shape: one surface reads a raw socket or
 * WebRTC flag, another reads roster rows, and the room briefly tells three
 * different stories during reconnects. `src/lib/roomConnection.ts` is the
 * deliberate single projection for those facts; SessionContext owns the raw
 * inputs and exposes `roomConnection` / `connectionForTargets` instead.
 *
 * This lint is intentionally narrow and zero-baseline. Components and views
 * may render transport facts such as `connectionType === 'relay'`, and the
 * landing orchestration may still use the legacy `partnerConnecting` edge for
 * its pre-room panel transition. They may not interpret the raw connection
 * existence/history signals below. If a screen needs them, change the
 * canonical projection and its pure-model tests in the same commit.
 */
import ts from 'typescript';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOTS = ['src/components', 'src/views'];
const FORBIDDEN = new Set([
  // Whether the low-level classic transport is open right now.
  'partnerConnected',
  // Whether any peer ever joined this room episode.
  'peerEverJoined',
  // Whether any low-level link ever opened. Aggregate history cannot identify
  // which multi-device row it describes; roomConnection encodes that rule.
  'linkEverConnected',
]);

const files = [];
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name).replaceAll('\\', '/');
    if (entry.isDirectory()) walk(file);
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) files.push(file);
  }
}
for (const root of ROOTS) walk(root);

const hits = [];
function hit(source, file, node, name, shape) {
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  hits.push({ file, line: line + 1, col: character + 1, name, shape });
}

for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && FORBIDDEN.has(node.name.text)) {
      hit(source, file, node.name, node.name.text, 'property access');
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && FORBIDDEN.has(node.argumentExpression.text)) {
      hit(source, file, node.argumentExpression, node.argumentExpression.text, 'dynamic property access');
    } else if (ts.isBindingElement(node)) {
      const propertyName = node.propertyName && ts.isIdentifier(node.propertyName) ? node.propertyName.text : null;
      const bindingName = ts.isIdentifier(node.name) ? node.name.text : null;
      const exposed = propertyName ?? bindingName;
      if (exposed && FORBIDDEN.has(exposed)) hit(source, file, node, exposed, 'destructured binding');
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

if (hits.length) {
  console.error(`lint-connection-truth: ${hits.length} raw connection-signal use(s) in UI\n`);
  for (const h of hits) {
    console.error(`  ${h.file}:${h.line}:${h.col}  ${h.shape} "${h.name}"`);
  }
  console.error('\nRead useSession().roomConnection or connectionForTargets() instead; do not fork the reconnect truth in a view.');
  process.exit(1);
}

console.log(`lint-connection-truth: 0 raw connection-signal uses across ${files.length} UI files`);
