export const MDNS_PORT = 5353;
export const MDNS_IPV4_GROUP = '224.0.0.251';
export const MDNS_IPV6_GROUP = 'ff02::fb';

export const DnsType = Object.freeze({
  A: 1,
  PTR: 12,
  TXT: 16,
  AAAA: 28,
  SRV: 33,
  ANY: 255,
});

export const DnsClass = Object.freeze({
  IN: 1,
});

export class MdnsPacketError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MdnsPacketError';
  }
}

export function normalizeDnsName(name) {
  // Preserve label case on the wire. DNS comparisons are case-insensitive, but
  // Quick Share encodes endpoint IDs as case-sensitive base64 inside the service
  // instance label, so lowercasing the emitted bytes would corrupt the endpoint ID.
  let value = String(name).trim();
  if (!value.endsWith('.')) value += '.';
  return value;
}

export function encodeDnsName(name) {
  const normalized = normalizeDnsName(name);
  if (normalized === '.') return Buffer.from([0]);
  const labels = normalized.slice(0, -1).split('.');
  const parts = [];
  for (const label of labels) {
    const bytes = Buffer.from(label, 'utf8');
    if (bytes.length === 0 || bytes.length > 63) throw new MdnsPacketError(`invalid DNS label ${label}`);
    parts.push(Buffer.from([bytes.length]), bytes);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

export function readDnsName(packet, offset) {
  const labels = [];
  let cursor = offset;
  let consumedEnd = null;
  let jumps = 0;
  for (;;) {
    if (cursor >= packet.length) throw new MdnsPacketError('DNS name overruns packet');
    const length = packet[cursor];
    if ((length & 0xc0) === 0xc0) {
      if (cursor + 1 >= packet.length) throw new MdnsPacketError('truncated DNS compression pointer');
      const pointer = ((length & 0x3f) << 8) | packet[cursor + 1];
      if (pointer >= packet.length) throw new MdnsPacketError('DNS compression pointer out of range');
      if (consumedEnd === null) consumedEnd = cursor + 2;
      cursor = pointer;
      jumps += 1;
      if (jumps > packet.length / 2 + 2) throw new MdnsPacketError('DNS compression pointer loop');
      continue;
    }
    if ((length & 0xc0) !== 0) throw new MdnsPacketError('unsupported DNS label encoding');
    cursor += 1;
    if (length === 0) {
      if (consumedEnd === null) consumedEnd = cursor;
      return { name: `${labels.join('.')}.`, endOffset: consumedEnd };
    }
    if (length > 63 || cursor + length > packet.length) throw new MdnsPacketError('invalid DNS label length');
    labels.push(packet.subarray(cursor, cursor + length).toString('utf8'));
    cursor += length;
  }
}

export function parseDnsMessage(packet) {
  const bytes = Buffer.from(packet);
  if (bytes.length < 12) throw new MdnsPacketError('DNS packet shorter than header');
  const id = bytes.readUInt16BE(0);
  const flags = bytes.readUInt16BE(2);
  const qdcount = bytes.readUInt16BE(4);
  const ancount = bytes.readUInt16BE(6);
  const nscount = bytes.readUInt16BE(8);
  const arcount = bytes.readUInt16BE(10);
  let offset = 12;
  const questions = [];
  for (let i = 0; i < qdcount; i += 1) {
    const parsedName = readDnsName(bytes, offset);
    offset = parsedName.endOffset;
    if (offset + 4 > bytes.length) throw new MdnsPacketError('truncated DNS question');
    const type = bytes.readUInt16BE(offset);
    const qclassRaw = bytes.readUInt16BE(offset + 2);
    offset += 4;
    questions.push({
      name: parsedName.name.toLowerCase(),
      type,
      qclass: qclassRaw & 0x7fff,
      unicastResponse: (qclassRaw & 0x8000) !== 0,
    });
  }

  const parseRecords = (count) => {
    const records = [];
    for (let i = 0; i < count; i += 1) {
      const parsedName = readDnsName(bytes, offset);
      offset = parsedName.endOffset;
      if (offset + 10 > bytes.length) throw new MdnsPacketError('truncated DNS resource record');
      const type = bytes.readUInt16BE(offset);
      const rrclassRaw = bytes.readUInt16BE(offset + 2);
      const ttl = bytes.readUInt32BE(offset + 4);
      const rdlength = bytes.readUInt16BE(offset + 8);
      offset += 10;
      if (offset + rdlength > bytes.length) throw new MdnsPacketError('truncated DNS resource data');
      const rdataOffset = offset;
      const rdata = bytes.subarray(offset, offset + rdlength);
      offset += rdlength;
      records.push({
        name: parsedName.name.toLowerCase(),
        type,
        rrclass: rrclassRaw & 0x7fff,
        flush: (rrclassRaw & 0x8000) !== 0,
        ttl,
        rdata,
        rdataOffset,
      });
    }
    return records;
  };

  return {
    id,
    flags,
    isResponse: (flags & 0x8000) !== 0,
    questions,
    answers: parseRecords(ancount),
    authorities: parseRecords(nscount),
    additionals: parseRecords(arcount),
    endOffset: offset,
  };
}

export function encodeQuestion({ name, type, qclass = DnsClass.IN, unicastResponse = false }) {
  const q = Buffer.alloc(4);
  q.writeUInt16BE(type, 0);
  q.writeUInt16BE((qclass & 0x7fff) | (unicastResponse ? 0x8000 : 0), 2);
  return Buffer.concat([encodeDnsName(name), q]);
}

export function encodeResourceRecord({ name, type, ttl, rdata, flush = false, rrclass = DnsClass.IN }) {
  const fixed = Buffer.alloc(10);
  fixed.writeUInt16BE(type, 0);
  fixed.writeUInt16BE((rrclass & 0x7fff) | (flush ? 0x8000 : 0), 2);
  fixed.writeUInt32BE(Math.max(0, ttl) >>> 0, 4);
  fixed.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([encodeDnsName(name), fixed, Buffer.from(rdata)]);
}

export function ipv4ToRdata(address) {
  const parts = String(address).split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    throw new MdnsPacketError(`invalid IPv4 address ${address}`);
  }
  return Buffer.from(parts);
}

export function ipv6ToRdata(address) {
  const clean = String(address).split('%')[0];
  const halves = clean.split('::');
  if (halves.length > 2) throw new MdnsPacketError(`invalid IPv6 address ${address}`);
  const parseGroup = (group) => (group === '' ? 0 : Number.parseInt(group, 16));
  const left = halves[0] === '' ? [] : halves[0].split(':').map(parseGroup);
  const right = halves.length === 2 && halves[1] !== '' ? halves[1].split(':').map(parseGroup) : [];
  if ([...left, ...right].some((part) => !Number.isInteger(part) || part < 0 || part > 0xffff)) {
    throw new MdnsPacketError(`invalid IPv6 address ${address}`);
  }
  let groups;
  if (halves.length === 2) {
    const missing = 8 - left.length - right.length;
    if (missing < 0) throw new MdnsPacketError(`invalid IPv6 address ${address}`);
    groups = [...left, ...Array(missing).fill(0), ...right];
  } else {
    groups = left;
  }
  if (groups.length !== 8) throw new MdnsPacketError(`invalid IPv6 address ${address}`);
  const out = Buffer.alloc(16);
  groups.forEach((group, index) => out.writeUInt16BE(group, index * 2));
  return out;
}

export function encodeTxtEntry(key, value) {
  const keyBuffer = Buffer.from(String(key), 'utf8');
  if (keyBuffer.length === 0 || keyBuffer.length > 254) throw new MdnsPacketError('invalid TXT key length');
  let bytes;
  if (value === null || value === undefined) bytes = keyBuffer;
  else bytes = Buffer.concat([keyBuffer, Buffer.from('='), Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8')]);
  if (bytes.length > 255) throw new MdnsPacketError(`TXT entry ${key} exceeds 255 bytes`);
  return Buffer.concat([Buffer.from([bytes.length]), bytes]);
}

export function encodeTxtRdata(entries) {
  return Buffer.concat(Object.entries(entries).map(([key, value]) => encodeTxtEntry(key, value)));
}

export function parseTxtRdata(rdata) {
  const bytes = Buffer.from(rdata);
  const entries = [];
  let offset = 0;
  while (offset < bytes.length) {
    const length = bytes[offset];
    offset += 1;
    if (offset + length > bytes.length) throw new MdnsPacketError('TXT entry overruns rdata');
    const entry = bytes.subarray(offset, offset + length);
    offset += length;
    const equals = entry.indexOf(0x3d);
    entries.push(equals === -1
      ? { key: entry.toString('utf8'), value: null }
      : { key: entry.subarray(0, equals).toString('utf8'), value: entry.subarray(equals + 1) });
  }
  return entries;
}

export function buildQuickShareAdvertisementRecords({
  serviceType,
  instanceName,
  hostName,
  port,
  txtEntries,
  ipv4Addresses = [],
  ipv6Addresses = [],
  ptrTtl = 4500,
  ttl = 120,
}) {
  const normalizedType = normalizeDnsName(serviceType);
  const normalizedHost = normalizeDnsName(hostName);
  const fullInstance = `${instanceName}.${normalizedType}`;
  const records = [];

  records.push({
    name: normalizedType,
    type: DnsType.PTR,
    ttl: ptrTtl,
    flush: false,
    rdata: encodeDnsName(fullInstance),
  });

  const srv = Buffer.alloc(6);
  srv.writeUInt16BE(0, 0);
  srv.writeUInt16BE(0, 2);
  srv.writeUInt16BE(port, 4);
  records.push({
    name: fullInstance,
    type: DnsType.SRV,
    ttl,
    flush: true,
    rdata: Buffer.concat([srv, encodeDnsName(normalizedHost)]),
  });

  records.push({
    name: fullInstance,
    type: DnsType.TXT,
    ttl,
    flush: true,
    rdata: encodeTxtRdata(txtEntries),
  });

  for (const address of ipv4Addresses) {
    records.push({ name: normalizedHost, type: DnsType.A, ttl, flush: true, rdata: ipv4ToRdata(address) });
  }
  for (const address of ipv6Addresses) {
    records.push({ name: normalizedHost, type: DnsType.AAAA, ttl, flush: true, rdata: ipv6ToRdata(address) });
  }
  return records;
}

export function encodeDnsResponse({ id = 0, records, questions = [], authorities = [], additionals = [] }) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  // Response, authoritative answer; recursion is never used in multicast DNS.
  header.writeUInt16BE(0x8400, 2);
  header.writeUInt16BE(questions.length, 4);
  header.writeUInt16BE(records.length, 6);
  header.writeUInt16BE(authorities.length, 8);
  header.writeUInt16BE(additionals.length, 10);
  return Buffer.concat([
    header,
    ...questions.map((question) => encodeQuestion(question)),
    ...records.map((record) => encodeResourceRecord(record)),
    ...authorities.map((record) => encodeResourceRecord(record)),
    ...additionals.map((record) => encodeResourceRecord(record)),
  ]);
}

export function encodeDnsQuery({ id = 0, questions }) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0, 2);
  header.writeUInt16BE(questions.length, 4);
  return Buffer.concat([header, ...questions.map((question) => encodeQuestion(question))]);
}
