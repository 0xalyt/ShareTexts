import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { QuickShareReceiver } from '../src/receiver.js';
import { QuickShareLoopbackSender } from '../src/sender.js';

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function deterministicBytes(length, seed) {
  const out = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) out[i] = (seed + i * 31 + (i >> 3)) & 0xff;
  return out;
}

export async function runLoopbackProof({ keepArtifacts = false } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sharetexts-quickshare-proof-'));
  const inputDir = path.join(root, 'input');
  const stagingDir = path.join(root, 'received');
  await fs.mkdir(inputDir, { recursive: true });

  const inputs = [
    { name: 'empty.bin', data: Buffer.alloc(0) },
    { name: 'one byte.txt', data: Buffer.from('x') },
    { name: 'multi-chunk.bin', data: deterministicBytes(150001, 17) },
  ];
  for (const input of inputs) await fs.writeFile(path.join(inputDir, input.name), input.data);

  const receiver = new QuickShareReceiver({
    host: '127.0.0.1',
    port: 0,
    stagingDir,
    advertise: false,
    requestConsent: async () => true,
  });
  const events = [];
  const completion = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for transfer-complete event')), 15000);
    receiver.on('event', (event) => {
      events.push(event);
      if (event.type === 'transfer-complete') {
        clearTimeout(timer);
        resolve(event);
      }
    });
  });
  const advertisement = await receiver.start();
  try {
    const sender = new QuickShareLoopbackSender({ host: '127.0.0.1', port: receiver.port, timeoutMs: 10000 });
    const senderResult = await sender.sendFiles(inputs.map((input) => path.join(inputDir, input.name)), {
      textPayloads: [{ title: 'Proof text', text: 'byte-exact text payload ✓' }],
    });
    const completeEvent = await completion;

    const receivedFiles = [];
    for (const input of inputs) {
      const outputPath = path.join(stagingDir, input.name);
      const received = await fs.readFile(outputPath);
      assert.deepEqual(received, input.data, `${input.name} did not round-trip byte-exactly`);
      receivedFiles.push({
        name: input.name,
        bytes: received.length,
        sha256: sha256Hex(received),
        byteExact: true,
      });
    }
    assert.equal(events.filter((event) => event.type === 'file-complete').length, inputs.length);
    assert.equal(events.filter((event) => event.type === 'text-complete').length, 1);
    const pinEvents = events.filter((event) => event.pinCode);
    assert.ok(pinEvents.length > 0, 'no PIN-bearing protocol events observed');
    assert.equal(senderResult.pinCode, pinEvents.at(-1).pinCode, 'sender and receiver derived different PINs');

    const proof = {
      type: 'loopback-proof-pass',
      tcp: { host: '127.0.0.1', port: receiver.port },
      pinCode: senderResult.pinCode,
      files: receivedFiles,
      textPayloads: completeEvent.texts.map((text) => ({ bytesReceived: text.bytesReceived, text: text.text })),
      eventTypes: events.map((event) => event.type),
      artifactRoot: keepArtifacts ? root : undefined,
    };
    console.log(JSON.stringify(proof, null, 2));
    return proof;
  } finally {
    await receiver.stop();
    if (!keepArtifacts) await fs.rm(root, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  runLoopbackProof().catch((error) => {
    console.error(error.stack ?? error.message);
    process.exitCode = 1;
  });
}
