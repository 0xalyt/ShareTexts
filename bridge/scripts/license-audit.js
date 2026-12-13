import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function auditLicenses(root = process.cwd()) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const dependencyNames = Object.keys(pkg.dependencies ?? {});
  const devDependencyNames = Object.keys(pkg.devDependencies ?? {});
  const report = {
    type: dependencyNames.length + devDependencyNames.length === 0 ? 'license-audit-pass' : 'license-audit-review-required',
    package: pkg.name,
    npmDependencies: [],
    npmDevDependencies: [],
    runtime: {
      name: 'Node.js',
      requiredVersion: pkg.engines?.node,
      license: 'MIT (Node.js core; runtime is external, not vendored)',
    },
    referencePolicy: {
      copiedCode: 'none intentionally copied',
      apache20References: ['google/nearby protocol schemas and behavior', 'google/ukey2 protocol behavior'],
      copyleftReferences: 'RQuickShare was reference-only; no GPL code or generated implementation text was copied',
    },
  };
  if (dependencyNames.length + devDependencyNames.length !== 0) {
    report.dependencyNames = [...dependencyNames, ...devDependencyNames];
  }
  console.log(JSON.stringify(report, null, 2));
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = auditLicenses();
  if (report.type !== 'license-audit-pass') process.exitCode = 1;
}
