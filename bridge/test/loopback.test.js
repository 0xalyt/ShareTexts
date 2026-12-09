import assert from 'node:assert/strict';
import test from 'node:test';

import { runLoopbackProof } from '../scripts/loopback-proof.js';
import { runMdnsProof } from '../scripts/mdns-proof.js';

test('end-to-end loopback Quick Share transfer is byte-exact', { timeout: 30000 }, async () => {
  const proof = await runLoopbackProof();
  assert.equal(proof.type, 'loopback-proof-pass');
  assert.equal(proof.files.length, 3);
  assert.ok(proof.files.every((file) => file.byteExact));
  assert.equal(proof.files[2].bytes, 150001);
  assert.equal(proof.textPayloads[0].text, 'byte-exact text payload ✓');
});

test('mDNS proof passes byte-level assertions; live multicast browse is best-effort evidence', { timeout: 10000 }, async () => {
  const proof = await runMdnsProof({ liveBrowse: false });
  assert.equal(proof.type, 'mdns-byte-proof-pass');
  assert.equal(proof.decodedInstance.pcp, '0x23');
  assert.equal(proof.decodedInstance.serviceIdHash, 'fc9f5e');
  assert.equal(proof.txtKey, 'n');
});
