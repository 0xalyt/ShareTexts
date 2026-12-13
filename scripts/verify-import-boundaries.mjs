#!/usr/bin/env node
/**
 * verify-import-boundaries.mjs — compile-time architecture, not taste.
 *
 * The product has one dependency direction:
 *
 *   composition roots (main/App) → views → components → lib → messages/types
 *
 * plus three deliberately separate worlds:
 *   worker/  edge runtime; it may share only the pinned pure kernel below
 *   bridge/  standalone Quick Share proof-of-concept; no product imports
 *   scripts/ gates and tooling; product code may never depend on them
 *
 * Film and dev pages may consume the product, never the other way round (the
 * composition root may lazy-import dev pages). Server/build files may use lib
 * code, never screens or components.
 *
 * This is a source-graph gate: it resolves static and dynamic first-party
 * imports through the same extension/alias rules Vite and tsc use. Unlike the
 * dead-code ratchet there is no baseline here — these boundaries are already
 * clean and new coupling fails immediately.
 */
import ts from 'typescript';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['src', 'worker/src', 'bridge'];
const SCAN_FILES = ['server.ts', 'vite.config.ts', 'vite.test.config.ts'];
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '/index.ts', '/index.tsx', '/index.js'];

/** The only browser modules the edge runtime is allowed to share. Both are
 *  pure byte/crypto utilities with no DOM, React, locale or storage imports.
 *  Sharing anything else is an architecture decision and belongs in this list
 *  with its reason in the same commit. */
const WORKER_SHARED_KERNEL = new Set([
  'src/lib/sha256.ts',
  'src/lib/binaryUtils.ts',
]);

let failures = 0;
const violations = [];
const unresolved = [];
const out = (ok, label, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};
const posix = (file) => file.replaceAll('\\', '/');
const relOf = (file) => posix(relative(ROOT, file));

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) walk(file, out);
    else if (/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(file);
  }
  return out;
}

function layerOf(rel) {
  if (rel.startsWith('worker/')) return 'worker';
  if (rel.startsWith('bridge/')) return 'bridge';
  if (rel.startsWith('scripts/')) return 'scripts';
  if (rel === 'server.ts' || rel === 'vite.config.ts' || rel === 'vite.test.config.ts') return 'root-tooling';
  if (rel === 'src/types.ts') return 'types';
  if (rel === 'src/App.tsx' || rel === 'src/main.tsx') return 'composition';
  if (rel.startsWith('src/lib/messages/')) return 'messages';
  if (rel.startsWith('src/lib/')) return 'lib';
  if (rel.startsWith('src/components/')) return 'components';
  if (rel.startsWith('src/views/')) return 'views';
  if (rel.startsWith('src/dev/')) return 'dev';
  if (rel.startsWith('src/film/')) return 'film';
  if (rel.startsWith('src/')) return 'src-shared';
  return 'external';
}

function resolveSpecifier(spec, fromFile) {
  // Vite permits resource queries such as `./page.html?raw`; the boundary is
  // about the underlying module, not the loader suffix.
  const cleanSpec = spec.replace(/[?#].*$/, '');
  let candidate = null;
  if (cleanSpec.startsWith('@/')) candidate = join(ROOT, cleanSpec.slice(2));
  else if (cleanSpec.startsWith('/src/')) candidate = join(ROOT, cleanSpec.slice(1));
  else if (cleanSpec.startsWith('./') || cleanSpec.startsWith('../')) candidate = resolve(dirname(fromFile), cleanSpec);
  if (!candidate) return { external: true };

  const candidates = [];
  for (const ext of EXTENSIONS) candidates.push(candidate + ext);
  // TypeScript source often uses the published .js specifier in Node-style
  // library code; accept the source twin when it exists.
  if (/\.js$/.test(candidate)) candidates.push(candidate.replace(/\.js$/, '.ts'), candidate.replace(/\.js$/, '.tsx'));
  if (/\.mjs$/.test(candidate)) candidates.push(candidate.replace(/\.mjs$/, '.mts'));

  for (const file of candidates) {
    if (existsSync(file) && statSync(file).isFile()) return { rel: relOf(file) };
  }
  return { unresolved: posix(relative(ROOT, candidate)) };
}

function importSpecifiers(file, text) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX
    : file.endsWith('.ts') ? ts.ScriptKind.TS
    : ts.ScriptKind.JS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const specs = [];
  const push = (node, spec, kindOfImport) => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    specs.push({ spec, kind: kindOfImport, line: line + 1, col: character + 1 });
  };
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      push(node, node.moduleSpecifier.text, ts.isImportDeclaration(node) ? 'import' : 'export');
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [first] = node.arguments;
      if (first && ts.isStringLiteralLike(first)) push(node, first.text, 'dynamic');
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specs;
}

/** Return the first boundary violation for an edge, or null when the edge is
 *  legal. Rules are deliberately direct-edge rules: transitive safety comes
 *  from every file being held to the same contract. */
function boundaryViolation(edge) {
  const { fromLayer, toLayer, to } = edge;

  // Tooling never becomes a product dependency.
  if (toLayer === 'scripts') return 'product/runtime code must not import scripts/';
  if ((toLayer === 'worker' || toLayer === 'bridge') && fromLayer !== toLayer) {
    return `${toLayer}/ is a separate runtime, not a browser-side dependency`;
  }

  if (fromLayer === 'worker' && toLayer !== 'worker' && !WORKER_SHARED_KERNEL.has(to)) {
    return 'worker/ may share only the pinned pure kernel (src/lib/sha256.ts, src/lib/binaryUtils.ts)';
  }
  if (WORKER_SHARED_KERNEL.has(edge.from) && toLayer !== 'external' && !WORKER_SHARED_KERNEL.has(to)) {
    return 'the worker/browser shared kernel must stay free of product and runtime dependencies';
  }
  if (fromLayer === 'bridge' && toLayer !== 'bridge') return 'bridge/ is a standalone proof-of-concept; it must not depend on product layers';

  if (fromLayer === 'messages' && toLayer !== 'messages') {
    return 'src/lib/messages is data-only and may import only sibling locale modules';
  }
  if (fromLayer === 'lib' && ['components', 'views', 'dev', 'film', 'composition'].includes(toLayer)) {
    return 'src/lib must not depend on UI, routes, dev pages, film, or composition roots';
  }
  if (fromLayer === 'components' && ['views', 'dev', 'film', 'composition'].includes(toLayer)) {
    return 'src/components must not depend on screens, dev pages, film, or composition roots';
  }
  if (fromLayer === 'views' && ['dev', 'film', 'composition'].includes(toLayer)) {
    return 'src/views must not depend on dev pages, film, or composition roots';
  }
  if (fromLayer === 'root-tooling' && ['components', 'views', 'dev', 'film', 'composition'].includes(toLayer)) {
    return 'server/build tooling may use lib code, never UI or composition roots';
  }
  if (toLayer === 'film' && fromLayer !== 'film') return 'src/film is offline tooling; production code must not import it';
  if (toLayer === 'dev' && edge.from !== 'src/main.tsx') return 'src/dev pages may be lazy-loaded only by src/main.tsx';

  return null;
}

const files = [
  ...SCAN_DIRS.flatMap((dir) => walk(join(ROOT, dir))),
  ...SCAN_FILES.map((file) => join(ROOT, file)).filter((file) => existsSync(file)),
];
const edges = [];

for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const from = relOf(file);
  const fromLayer = layerOf(from);
  for (const item of importSpecifiers(file, text)) {
    const resolved = resolveSpecifier(item.spec, file);
    if (resolved.external) continue;
    if (resolved.unresolved) {
      unresolved.push({ from, ...item, to: resolved.unresolved });
      continue;
    }
    const edge = {
      from,
      fromLayer,
      to: resolved.rel,
      toLayer: layerOf(resolved.rel),
      spec: item.spec,
      line: item.line,
      col: item.col,
      kind: item.kind,
    };
    edges.push(edge);
    const reason = boundaryViolation(edge);
    if (reason) violations.push({ ...edge, reason });
  }
}

out(unresolved.length === 0, 'every first-party import resolves through the boundary graph', unresolved.length ? `${unresolved.length} unresolved` : `${edges.length} edges`);
out(violations.length === 0, 'runtime layers obey the one-way import contract', violations.length ? `${violations.length} violation(s)` : 'clean');
out(WORKER_SHARED_KERNEL.size === 2, 'worker shared kernel stays explicit and tiny', [...WORKER_SHARED_KERNEL].join(', '));

if (unresolved.length) {
  console.log('\nUNRESOLVED FIRST-PARTY IMPORTS');
  for (const hit of unresolved.slice(0, 30)) console.log(`  ${hit.from}:${hit.line}  ${hit.kind} "${hit.spec}" -> ${hit.to}`);
}
if (violations.length) {
  console.log('\nBOUNDARY VIOLATIONS');
  for (const hit of violations.slice(0, 40)) console.log(`  ${hit.from}:${hit.line}  ${hit.kind} "${hit.spec}" -> ${hit.to}\n    ${hit.reason}`);
  if (violations.length > 40) console.log(`  … ${violations.length - 40} more`);
}

const edgeCounts = new Map();
for (const edge of edges) {
  if (edge.fromLayer === edge.toLayer) continue;
  const key = `${edge.fromLayer} -> ${edge.toLayer}`;
  edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
}
console.log('\n[verify-import-boundaries] cross-layer edges');
for (const [key, count] of [...edgeCounts].sort()) console.log(`  ${String(count).padStart(4)}  ${key}`);
console.log(`\n[verify-import-boundaries] ${failures === 0 ? 'GREEN' : 'RED'} — ${files.length} files, ${edges.length} imports`);
process.exit(failures === 0 ? 0 : 1);
