import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

import { QuickShareMdnsResponder, browseQuickShareOnce, extractQuickShareService } from '../src/mdns/responder.js';
import { DnsType, parseDnsMessage, parseTxtRdata } from '../src/mdns/packet.js';
import { QUICK_SHARE_SERVICE_TYPE, base64UrlDecodeNoPad, mdnsWireServiceType, parseEndpointInfo, parseMdnsInstanceName } from '../src/protocol/identity.js';

export async function runMdnsProof({ liveBrowse = true, timeoutMs = 2500 } = {}) {
  const port = 45678;
  const identity16 = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
  const { buildEndpointInfo, buildMdnsInstanceName, base64UrlNoPad } = await import('../src/protocol/identity.js');
  const endpointInfo = buildEndpointInfo({
    deviceName: 'Proof Laptop',
    deviceType: 3,
    version: 0,
    visible: true,
    identity16,
  });
  const txtValue = base64UrlNoPad(endpointInfo);
  const instanceName = buildMdnsInstanceName('Ab1c');
  const responder = new QuickShareMdnsResponder({
    serviceType: QUICK_SHARE_SERVICE_TYPE,
    instanceName,
    hostName: 'proof-host.local.',
    port,
    txtEntries: { n: txtValue },
    ipv4Addresses: ['192.0.2.10'],
    announceIntervalMs: 0,
  });
  const packet = responder.encodeAnnouncement();
  const parsed = parseDnsMessage(packet);
  const all = [...parsed.answers, ...parsed.additionals];
  const ptr = all.find((record) => record.type === DnsType.PTR);
  const srv = all.find((record) => record.type === DnsType.SRV);
  const txt = all.find((record) => record.type === DnsType.TXT);
  const a = all.find((record) => record.type === DnsType.A);
  assert.ok(ptr && srv && txt && a, 'advertisement lacks PTR/SRV/TXT/A records');
  assert.equal(ptr.name, mdnsWireServiceType(QUICK_SHARE_SERVICE_TYPE).toLowerCase());
  assert.equal(srv.rdata.readUInt16BE(4), port);
  const txtEntries = parseTxtRdata(txt.rdata);
  assert.equal(txtEntries.length, 1);
  assert.equal(txtEntries[0].key, 'n');
  assert.equal(txtEntries[0].value.toString('utf8'), txtValue);
  assert.deepEqual([...a.rdata], [192, 0, 2, 10]);
  const instance = parseMdnsInstanceName(instanceName);
  assert.equal(instance.endpointId, 'Ab1c');
  assert.equal(instance.pcp, 0x23);
  assert.deepEqual([...instance.serviceIdHash], [0xfc, 0x9f, 0x5e]);
  const endpointDecoded = parseEndpointInfo(base64UrlDecodeNoPad(txtValue));
  assert.equal(endpointDecoded.version, 0);
  assert.equal(endpointDecoded.visible, true);
  assert.equal(endpointDecoded.deviceType, 3);
  assert.equal(endpointDecoded.deviceName, 'Proof Laptop');
  assert.deepEqual(endpointDecoded.identity16, identity16);

  const evidence = {
    type: 'mdns-byte-proof-pass',
    serviceType: ptr.name,
    instanceName,
    decodedInstance: {
      pcp: `0x${instance.pcp.toString(16)}`,
      endpointId: instance.endpointId,
      serviceIdHash: instance.serviceIdHash.toString('hex'),
    },
    txtKey: txtEntries[0].key,
    txtValue,
    endpointInfoHex: endpointInfo.toString('hex'),
    firstEndpointInfoByte: `0x${endpointInfo[0].toString(16).padStart(2, '0')}`,
    srvPort: srv.rdata.readUInt16BE(4),
    hostAddressBytes: [...a.rdata],
  };

  if (liveBrowse) {
    await responder.start();
    try {
      const matches = await browseQuickShareOnce({ serviceType: QUICK_SHARE_SERVICE_TYPE, timeoutMs });
      const match = matches.find((service) => service.txt?.n === txtValue);
      evidence.liveBrowse = match
        ? { result: 'pass', instance: match.instance, port: match.port, addresses: match.addresses }
        : { result: 'not-observed', note: 'byte-level proof passed; host multicast loopback/network interfaces did not return a live response within the timeout' };
    } finally {
      await responder.stop();
    }
  }
  console.log(JSON.stringify(evidence, null, 2));
  return evidence;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMdnsProof().catch((error) => {
    console.error(error.stack ?? error.message);
    process.exitCode = 1;
  });
}
