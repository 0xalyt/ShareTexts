#!/usr/bin/env node
/**
 * Regression proof for the commandless helper bundle: the zip must be a real
 * zip, carry the current bridge/control plane, make its starters executable,
 * bootstrap only checksum-verified runtimes, never enable auto-accept, and a
 * double-click-equivalent Unix start/stop must bring the loopback API up.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { buildQuickShareHelper } from './build-quickshare-helper.mjs';

const run = promisify(execFile);
const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sharetexts-helper-package-'));
const port = 47820 + Math.floor(Math.random() * 900);
let helperDir;
try {
  const built = await buildQuickShareHelper(path.join(root, 'dist'));
  out('quickshare package: bundle builds', built.bytes > 100000 && built.entries >= 25, `${built.entries} entries, ${built.bytes} bytes`);

  const zipTest = await run('unzip', ['-t', built.file]).then(() => true).catch(() => false);
  out('quickshare package: zip container is valid', zipTest);

  const list = (await run('unzip', ['-Z', '-l', built.file])).stdout;
  const required = [
    'sharetexts-quickshare-helper/README.txt',
    'sharetexts-quickshare-helper/bridge/src/cli.js',
    'sharetexts-quickshare-helper/bridge/src/control/runtime.js',
    'sharetexts-quickshare-helper/bridge/src/control/server.js',
    'sharetexts-quickshare-helper/Start ShareTexts Quick Share Helper.sh',
    'sharetexts-quickshare-helper/Start ShareTexts Quick Share Helper.command',
    'sharetexts-quickshare-helper/Start ShareTexts Quick Share Helper.cmd',
    'sharetexts-quickshare-helper/Start ShareTexts Quick Share Helper.ps1',
    'sharetexts-quickshare-helper/Stop ShareTexts Quick Share Helper.sh',
    'sharetexts-quickshare-helper/Stop ShareTexts Quick Share Helper.cmd',
  ];
  out('quickshare package: bridge, starters, stoppers, and README are present', required.every(name => list.includes(name)));
  out('quickshare package: Unix starters are executable', list.split('\n').filter(line => line.includes('Start ShareTexts Quick Share Helper.sh') || line.includes('Start ShareTexts Quick Share Helper.command')).every(line => line.startsWith('-rwxr-xr-x')));

  const extractDir = path.join(root, 'extract');
  await fs.mkdir(extractDir);
  await run('unzip', ['-q', built.file, '-d', extractDir]);
  helperDir = path.join(extractDir, 'sharetexts-quickshare-helper');
  const unixStart = await fs.readFile(path.join(helperDir, 'Start ShareTexts Quick Share Helper.sh'), 'utf8');
  const windowsStart = await fs.readFile(path.join(helperDir, 'Start ShareTexts Quick Share Helper.ps1'), 'utf8');
  const readme = await fs.readFile(path.join(helperDir, 'README.txt'), 'utf8');
  out('quickshare package: starters use control mode and never auto-accept',
    unixStart.includes(' receive --control ') && windowsStart.includes('receive --control --staging-dir') && !unixStart.includes('--auto-accept') && !windowsStart.includes('--auto-accept'));
  out('quickshare package: runtime bootstrap is checksum-verified',
    unixStart.includes('SHASUMS256.txt') && unixStart.includes('did not match its checksum') && windowsStart.includes('SHASUMS256.txt') && windowsStart.includes('Get-FileHash'));
  out('quickshare package: bundled runtime is a supported security release and unsupported system runtimes are not trusted',
    unixStart.includes('node-v24.24.0-') && unixStart.includes('"$NODE_MAJOR" -ge 24') && windowsStart.includes('node-v24.24.0-win-') && windowsStart.includes('$major -ge 24'));
  out('quickshare package: Windows starter quotes paths containing spaces',
    windowsStart.includes('$arguments =') && windowsStart.includes(' + $cli + ') && windowsStart.includes(' + $received + ') && windowsStart.includes('receive --control --staging-dir'));
  out('quickshare package: README states the honest browser/helper boundary',
    readme.includes('browser cannot') && readme.includes('advertise a computer') && readme.includes('not an AirDrop implementation') && readme.includes('No terminal command is needed') && readme.includes('It connects itself'));

  const startOutput = await run(path.join(helperDir, 'Start ShareTexts Quick Share Helper.sh'), {
    env: { ...process.env, SHARETEXTS_QUICKSHARE_CONTROL_PORT: String(port) },
    timeout: 15000,
  }).then(result => result.stdout).catch(error => `${error.stdout ?? ''}${error.stderr ?? ''}${error.message}`);
  const started = await (async () => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/v1/status`, { cache: 'no-store' });
        if (response.ok) return await response.json();
      } catch {
        // keep polling while the child starts
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
  })();
  out('quickshare package: double-click-equivalent start launches the control API without typed commands',
    started?.ok === true && started.visible === true && started.receiver?.port > 0, startOutput.trim());

  await run(path.join(helperDir, 'Stop ShareTexts Quick Share Helper.sh'), { timeout: 5000 }).catch(() => {});
  const stopped = await fetch(`http://127.0.0.1:${port}/v1/status`, { cache: 'no-store' }).then(() => false).catch(() => true);
  out('quickshare package: stop script stops the helper', stopped);
} catch (error) {
  out('quickshare package: verification completed without throwing', false, error.message);
} finally {
  if (helperDir) await run(path.join(helperDir, 'Stop ShareTexts Quick Share Helper.sh'), { timeout: 3000 }).catch(() => {});
  await fs.rm(root, { recursive: true, force: true }).catch(() => {});
}

const passed = results.filter(result => result.ok).length;
console.log(`\nverify-quickshare-package: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
