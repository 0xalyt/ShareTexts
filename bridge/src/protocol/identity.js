import os from 'node:os';

import { randomBytes } from '../crypto/hkdf.js';

export const QUICK_SHARE_SERVICE_TYPE = '_FC9F5ED42C8A._tcp.';
export const QUICK_SHARE_MDNS_SERVICE_TYPE = '_FC9F5ED42C8A._tcp.local.';

export function mdnsWireServiceType(registrationType = QUICK_SHARE_SERVICE_TYPE) {
  // DNS-SD registration uses an empty/default domain. On the multicast wire
  // that default domain is local., even though the registered service type
  // string itself remains `_FC9F5ED42C8A._tcp.`.
  const normalized = String(registrationType).endsWith('.') ? String(registrationType) : `${registrationType}.`;
  return normalized.endsWith('.local.') ? normalized : `${normalized}local.`;
}
export const DeviceType = Object.freeze({
  UNKNOWN: 0,
  PHONE: 1,
  TABLET: 2,
  LAPTOP: 3,
  CAR: 4,
  FOLDABLE: 5,
  XR: 6,
});

export function base64UrlNoPad(buffer) {
  return Buffer.from(buffer).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function base64UrlDecodeNoPad(text) {
  let value = String(text).replaceAll('-', '+').replaceAll('_', '/');
  while (value.length % 4 !== 0) value += '=';
  return Buffer.from(value, 'base64');
}

export function generateEndpointId(randomSource = randomBytes) {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const bytes = randomSource(4);
  return [...bytes].map((byte) => alphabet[byte % alphabet.length]).join('');
}

export function buildMdnsInstanceName(endpointId) {
  if (!/^[0-9A-Za-z]{4}$/.test(endpointId)) throw new Error(`invalid endpoint id ${endpointId}`);
  const endpointAscii = Buffer.from(endpointId, 'ascii');
  const nameBytes = Buffer.concat([
    Buffer.from([0x23]),
    endpointAscii,
    Buffer.from([0xfc, 0x9f, 0x5e]),
    Buffer.from([0, 0]),
  ]);
  return base64UrlNoPad(nameBytes);
}

export function parseMdnsInstanceName(name) {
  const decoded = base64UrlDecodeNoPad(name);
  if (decoded.length !== 10) throw new Error(`Quick Share instance name decodes to ${decoded.length} bytes, expected 10`);
  if (decoded[0] !== 0x23) throw new Error(`unexpected PCP byte 0x${decoded[0].toString(16)}`);
  if (!decoded.subarray(5, 8).equals(Buffer.from([0xfc, 0x9f, 0x5e]))) throw new Error('service-id hash mismatch');
  if (decoded[8] !== 0 || decoded[9] !== 0) throw new Error('trailing reserved bytes are not zero');
  return {
    pcp: decoded[0],
    endpointId: decoded.subarray(1, 5).toString('ascii'),
    serviceIdHash: decoded.subarray(5, 8),
    reserved: decoded.subarray(8, 10),
  };
}

export function buildEndpointInfo({
  deviceName,
  deviceType = DeviceType.LAPTOP,
  version = 0,
  visible = true,
  identity16 = randomBytes(16),
  tlvRecords = [],
}) {
  const nameBytes = Buffer.from(String(deviceName), 'utf8');
  if (visible && nameBytes.length === 0) throw new Error('visible endpoint requires a device name');
  if (visible && nameBytes.length > 255) throw new Error('device name exceeds 255 UTF-8 bytes');
  if (!Buffer.isBuffer(identity16) || identity16.length !== 16) throw new Error('endpoint identity must be exactly 16 bytes');
  if (deviceType < 0 || deviceType > 7) throw new Error(`invalid endpoint device type ${deviceType}`);
  const firstByte = ((version & 0b111) << 5) | ((visible ? 0 : 1) << 4) | ((deviceType & 0b111) << 1);
  const parts = [Buffer.from([firstByte]), Buffer.from(identity16)];
  if (visible) parts.push(Buffer.from([nameBytes.length]), nameBytes);
  for (const tlv of tlvRecords) {
    if (!Number.isInteger(tlv.type) || tlv.type < 0 || tlv.type > 255) throw new Error('invalid TLV type');
    if (!Buffer.isBuffer(tlv.value) || tlv.value.length > 255) throw new Error('invalid TLV value');
    parts.push(Buffer.from([tlv.type, tlv.value.length]), tlv.value);
  }
  return Buffer.concat(parts);
}

export function parseEndpointInfo(buffer) {
  const bytes = Buffer.from(buffer);
  if (bytes.length < 17) throw new Error('endpoint info shorter than 17 bytes');
  const first = bytes[0];
  const version = (first >> 5) & 0b111;
  const visible = ((first >> 4) & 1) === 0;
  const deviceType = (first >> 1) & 0b111;
  const identity16 = bytes.subarray(1, 17);
  let offset = 17;
  let deviceName;
  if (visible) {
    if (offset >= bytes.length) throw new Error('endpoint info missing device-name length');
    const length = bytes[offset];
    offset += 1;
    if (length === 0 || offset + length > bytes.length) throw new Error('endpoint info device-name length is invalid');
    deviceName = bytes.subarray(offset, offset + length).toString('utf8');
    offset += length;
  }
  const tlvRecords = [];
  while (bytes.length - offset >= 2) {
    const type = bytes[offset];
    const length = bytes[offset + 1];
    offset += 2;
    if (offset + length > bytes.length) throw new Error('endpoint info TLV overruns buffer');
    tlvRecords.push({ type, value: bytes.subarray(offset, offset + length) });
    offset += length;
  }
  if (offset !== bytes.length) throw new Error('endpoint info has a trailing partial TLV');
  return { version, visible, deviceType, identity16, deviceName, tlvRecords };
}

export function defaultDeviceName() {
  const hostname = os.hostname().trim();
  return hostname || 'ShareTexts Bridge';
}

export function dnsSafeHostname(input, fallback = 'sharetexts-bridge') {
  const normalized = String(input ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 63);
  return normalized || fallback;
}

export function osTypeForPlatform(platform = process.platform) {
  if (platform === 'win32') return 3;
  if (platform === 'darwin') return 4;
  if (platform === 'linux') return 100;
  return 0;
}
