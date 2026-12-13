import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';

import { QuickShareReceiver } from '../src/receiver.js';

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

test('receiver caps simultaneous unauthenticated sessions', { timeout: 10000 }, async () => {
  const receiver = new QuickShareReceiver({ host: '127.0.0.1', port: 0, advertise: false, maxSessions: 2 });
  await receiver.start();
  const sockets = [];
  try {
    for (let index = 0; index < 5; index += 1) {
      sockets.push(net.connect({ host: '127.0.0.1', port: receiver.port }));
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(receiver.sessions.size, 2);
    assert.ok(sockets.some((socket) => socket.destroyed || socket.closed));
  } finally {
    for (const socket of sockets) socket.destroy();
    await receiver.stop();
  }
});
