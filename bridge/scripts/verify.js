import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

import { runLoopbackProof } from './loopback-proof.js';
import { runMdnsProof } from './mdns-proof.js';
import { auditLicenses } from './license-audit.js';

export async function runVerification() {
  const [major] = process.versions.node.split('.').map(Number);
  assert.ok(major >= 20, `Node 20+ is required; running ${process.version}`);
  const licenseReport = auditLicenses(process.cwd());
  assert.equal(licenseReport.type, 'license-audit-pass');
  const mdns = await runMdnsProof({ liveBrowse: true, timeoutMs: 2500 });
  assert.equal(mdns.type, 'mdns-byte-proof-pass');
  const loopback = await runLoopbackProof();
  assert.equal(loopback.type, 'loopback-proof-pass');
  const summary = {
    type: 'bridge-verification-pass',
    node: process.version,
    mdns: {
      byteProof: true,
      liveBrowse: mdns.liveBrowse?.result ?? 'not-run',
      serviceType: mdns.serviceType,
      txtKey: mdns.txtKey,
    },
    loopback: {
      byteExactFiles: loopback.files.length,
      totalBytes: loopback.files.reduce((sum, file) => sum + file.bytes, 0),
      pinCodeMatched: true,
    },
    licenses: licenseReport.type,
  };
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  runVerification().catch((error) => {
    console.error(error.stack ?? error.message);
    process.exitCode = 1;
  });
}
