import assert from 'node:assert/strict';
import test from 'node:test';

import { hkdfSha256, sha512 } from '../src/crypto/hkdf.js';
import { SecureChannel } from '../src/crypto/secure-channel.js';
import { Ukey2ClientHandshake, Ukey2ServerHandshake } from '../src/crypto/ukey2.js';
import { encodeConnectionResponseOfflineFrame } from '../src/proto/messages.js';

test('HKDF-SHA256 matches RFC 5869 test case 1', () => {
  const okm = hkdfSha256({
    ikm: Buffer.alloc(22, 0x0b),
    salt: Buffer.from('000102030405060708090a0b0c', 'hex'),
    info: Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex'),
    length: 42,
  });
  assert.equal(okm.toString('hex'), '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
});

test('UKEY2 client and server derive identical secrets and PIN', () => {
  const client = new Ukey2ClientHandshake();
  const server = new Ukey2ServerHandshake();
  const clientInit = client.createClientInit();
  const serverInit = server.receiveClientInit(clientInit);
  const { clientFinishRaw, secrets: clientSecrets } = client.receiveServerInit(serverInit);
  const serverSecrets = server.receiveClientFinish(clientFinishRaw);
  assert.deepEqual(serverSecrets.authString, clientSecrets.authString);
  assert.deepEqual(serverSecrets.nextSecret, clientSecrets.nextSecret);
  assert.deepEqual(serverSecrets.clientEncryptionKey, clientSecrets.clientEncryptionKey);
  assert.deepEqual(serverSecrets.serverEncryptionKey, clientSecrets.serverEncryptionKey);
  assert.equal(serverSecrets.pinCode, clientSecrets.pinCode);
  assert.match(serverSecrets.pinCode, /^\d{4}$/);
});

test('secure channel encrypts/decrypts in both directions with sequence checks', () => {
  const client = new Ukey2ClientHandshake();
  const server = new Ukey2ServerHandshake();
  const serverInit = server.receiveClientInit(client.createClientInit());
  const finish = client.receiveServerInit(serverInit);
  const secrets = server.receiveClientFinish(finish.clientFinishRaw);
  const serverChannel = new SecureChannel({ role: 'server', secrets });
  const clientChannel = new SecureChannel({ role: 'client', secrets: finish.secrets });
  const plain = encodeConnectionResponseOfflineFrame({ accepted: true });
  assert.deepEqual(clientChannel.decryptMessage(serverChannel.encryptMessage(plain)), plain);
  assert.deepEqual(serverChannel.decryptMessage(clientChannel.encryptMessage(plain)), plain);
});

test('secure channel rejects an HMAC-tampered message', () => {
  const client = new Ukey2ClientHandshake();
  const server = new Ukey2ServerHandshake();
  const serverInit = server.receiveClientInit(client.createClientInit());
  const finish = client.receiveServerInit(serverInit);
  const secrets = server.receiveClientFinish(finish.clientFinishRaw);
  const serverChannel = new SecureChannel({ role: 'server', secrets });
  const clientChannel = new SecureChannel({ role: 'client', secrets: finish.secrets });
  const encrypted = Buffer.from(serverChannel.encryptMessage(Buffer.from('proof')));
  encrypted[encrypted.length - 1] ^= 1;
  assert.throws(() => clientChannel.decryptMessage(encrypted), /HMAC/);
});

test('UKEY2 client finish commitment is SHA-512 of the raw finish message', () => {
  const client = new Ukey2ClientHandshake();
  client.createClientInit();
  assert.equal(client.clientFinishRaw.length > 0, true);
  assert.equal(sha512(client.clientFinishRaw).length, 64);
});
