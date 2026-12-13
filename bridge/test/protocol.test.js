import assert from 'node:assert/strict';
import test from 'node:test';

import { DnsType, parseDnsMessage, parseTxtRdata } from '../src/mdns/packet.js';
import { QuickShareMdnsResponder } from '../src/mdns/responder.js';
import {
  DeviceType,
  QUICK_SHARE_SERVICE_TYPE,
  base64UrlDecodeNoPad,
  base64UrlNoPad,
  buildEndpointInfo,
  buildMdnsInstanceName,
  mdnsWireServiceType,
  parseEndpointInfo,
  parseMdnsInstanceName,
} from '../src/protocol/identity.js';
import {
  Medium,
  OfflineFrameType,
  PayloadType,
  encodeConnectionRequestOfflineFrame,
  encodePayloadTransferOfflineFrame,
  encodeSharingIntroductionSharingFrame,
  parseOfflineFrame,
  parseSharingFrame,
} from '../src/proto/messages.js';
import { decodeVarint, encodeVarint } from '../src/proto/wire.js';

test('protobuf varints round-trip including negative int64 encoding', () => {
  for (const value of [0n, 1n, 127n, 128n, 2n ** 53n, -1n, -123456789n]) {
    const encoded = encodeVarint(value);
    assert.equal(decodeVarint(encoded).value, BigInt.asUintN(64, value));
  }
});

test('connection request and payload transfer protobufs round-trip', () => {
  const endpointInfo = Buffer.from('00112233445566778899aabbccddeeff05416e64726f6964', 'hex');
  const connection = encodeConnectionRequestOfflineFrame({
    endpointId: 'Ab1c',
    endpointName: 'Android',
    endpointInfo,
    nonce: 42,
    mediums: [Medium.WIFI_LAN],
  });
  const parsedConnection = parseOfflineFrame(connection);
  assert.equal(parsedConnection.type, OfflineFrameType.CONNECTION_REQUEST);
  assert.equal(parsedConnection.connectionRequest.endpointId, 'Ab1c');
  assert.deepEqual(parsedConnection.connectionRequest.endpointInfo, endpointInfo);

  const payload = encodePayloadTransferOfflineFrame({
    header: { id: -123n, type: PayloadType.FILE, totalSize: 4 },
    chunk: { flags: 1, offset: 4, body: Buffer.alloc(0) },
  });
  const parsedPayload = parseOfflineFrame(payload);
  assert.equal(parsedPayload.type, OfflineFrameType.PAYLOAD_TRANSFER);
  assert.equal(parsedPayload.payloadTransfer.header.id, -123n);
  assert.equal(parsedPayload.payloadTransfer.chunk.offset, 4n);
});

test('sharing introduction protobuf round-trips file metadata', () => {
  const encoded = encodeSharingIntroductionSharingFrame({
    files: [{ name: 'proof.bin', type: 5, payloadId: 123n, size: 150001, mimeType: 'application/octet-stream' }],
    texts: [{ textTitle: 'hello', type: 1, payloadId: 124n, size: 5 }],
  });
  const parsed = parseSharingFrame(encoded);
  assert.equal(parsed.type, 1);
  assert.equal(parsed.introduction.files[0].name, 'proof.bin');
  assert.equal(parsed.introduction.files[0].payloadId, 123n);
  assert.equal(parsed.introduction.texts[0].size, 5n);
});

test('Quick Share mDNS instance and endpoint info match byte-level specification', () => {
  const instanceName = buildMdnsInstanceName('Ab1c');
  const instance = parseMdnsInstanceName(instanceName);
  assert.equal(instance.pcp, 0x23);
  assert.equal(instance.endpointId, 'Ab1c');
  assert.deepEqual([...instance.serviceIdHash], [0xfc, 0x9f, 0x5e]);
  assert.deepEqual([...instance.reserved], [0, 0]);
  assert.equal(base64UrlDecodeNoPad(instanceName).length, 10);

  const identity16 = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
  const endpoint = buildEndpointInfo({ deviceName: 'Proof Laptop', deviceType: DeviceType.LAPTOP, version: 0, visible: true, identity16 });
  assert.equal(endpoint[0], 0x06);
  assert.deepEqual(endpoint.subarray(1, 17), identity16);
  assert.equal(endpoint[17], 12);
  assert.equal(endpoint.subarray(18).toString(), 'Proof Laptop');
  const parsed = parseEndpointInfo(endpoint);
  assert.equal(parsed.visible, true);
  assert.equal(parsed.deviceType, 3);
  assert.equal(parsed.deviceName, 'Proof Laptop');
});

test('mDNS advertisement contains wire-service PTR, SRV port, TXT n, and A bytes', () => {
  const endpoint = buildEndpointInfo({ deviceName: 'Proof Laptop', deviceType: 3, identity16: Buffer.alloc(16, 7) });
  const txtValue = base64UrlNoPad(endpoint);
  const responder = new QuickShareMdnsResponder({
    serviceType: QUICK_SHARE_SERVICE_TYPE,
    instanceName: buildMdnsInstanceName('Ab1c'),
    hostName: 'proof-host.local.',
    port: 45678,
    txtEntries: { n: txtValue },
    ipv4Addresses: ['192.0.2.10'],
    announceIntervalMs: 0,
  });
  const parsed = parseDnsMessage(responder.encodeAnnouncement());
  const records = parsed.answers;
  const ptr = records.find((record) => record.type === DnsType.PTR);
  const srv = records.find((record) => record.type === DnsType.SRV);
  const txt = records.find((record) => record.type === DnsType.TXT);
  const a = records.find((record) => record.type === DnsType.A);
  assert.equal(ptr.name, mdnsWireServiceType().toLowerCase());
  assert.equal(srv.rdata.readUInt16BE(4), 45678);
  assert.equal(parseTxtRdata(txt.rdata)[0].key, 'n');
  assert.equal(parseTxtRdata(txt.rdata)[0].value.toString(), txtValue);
  assert.deepEqual([...a.rdata], [192, 0, 2, 10]);
});
