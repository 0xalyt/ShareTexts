import {
  ProtoError,
  ProtoReader,
  concatFields,
  fieldBool,
  fieldBytes,
  fieldInt64,
  fieldMessage,
  fieldString,
  fieldVarint,
} from './wire.js';

// Enum values from the Apache-2.0 Nearby Connections / SecureMessage protobuf
// schemas. Only the small receive-path subset is materialized here.

export const OfflineVersion = Object.freeze({ UNKNOWN: 0, V1: 1 });
export const OfflineFrameType = Object.freeze({
  UNKNOWN: 0,
  CONNECTION_REQUEST: 1,
  CONNECTION_RESPONSE: 2,
  PAYLOAD_TRANSFER: 3,
  BANDWIDTH_UPGRADE_NEGOTIATION: 4,
  KEEP_ALIVE: 5,
  DISCONNECTION: 6,
  PAIRED_KEY_ENCRYPTION: 7,
});

export const Medium = Object.freeze({
  UNKNOWN: 0,
  MDNS: 1,
  BLUETOOTH: 2,
  WIFI_HOTSPOT: 3,
  BLE: 4,
  WIFI_LAN: 5,
  WIFI_AWARE: 6,
  NFC: 7,
  WIFI_DIRECT: 8,
  WEB_RTC: 9,
  BLE_L2CAP: 10,
  USB: 11,
  WEB_RTC_NON_CELLULAR: 12,
  AWDL: 13,
});

export const ConnectionResponseStatus = Object.freeze({
  UNKNOWN: 0,
  ACCEPT: 1,
  REJECT: 2,
});

export const OsType = Object.freeze({
  UNKNOWN: 0,
  ANDROID: 1,
  CHROME_OS: 2,
  WINDOWS: 3,
  APPLE: 4,
  LINUX: 100,
});

export const PayloadPacketType = Object.freeze({ UNKNOWN: 0, DATA: 1, CONTROL: 2, PAYLOAD_ACK: 3 });
export const PayloadType = Object.freeze({ UNKNOWN: 0, BYTES: 1, FILE: 2, STREAM: 3 });
export const PayloadChunkFlag = Object.freeze({ LAST_CHUNK: 1 });

export const Ukey2MessageType = Object.freeze({
  UNKNOWN: 0,
  ALERT: 1,
  CLIENT_INIT: 2,
  SERVER_INIT: 3,
  CLIENT_FINISH: 4,
});
export const Ukey2HandshakeCipher = Object.freeze({ RESERVED: 0, P256_SHA512: 100, CURVE25519_SHA512: 200 });
export const Ukey2AlertType = Object.freeze({
  BAD_MESSAGE: 1,
  BAD_MESSAGE_TYPE: 2,
  INCORRECT_MESSAGE: 3,
  BAD_MESSAGE_DATA: 4,
  BAD_VERSION: 100,
  BAD_RANDOM: 101,
  BAD_HANDSHAKE_CIPHER: 102,
  BAD_NEXT_PROTOCOL: 103,
  BAD_PUBLIC_KEY: 104,
  INTERNAL_ERROR: 200,
});

export const PublicKeyType = Object.freeze({ EC_P256: 1, RSA2048: 2, DH2048_MODP: 3 });
export const SigScheme = Object.freeze({ HMAC_SHA256: 1, ECDSA_P256_SHA256: 2, RSA2048_SHA256: 3 });
export const EncScheme = Object.freeze({ NONE: 1, AES_256_CBC: 2 });
export const GcmType = Object.freeze({ DEVICE_TO_DEVICE_MESSAGE: 13 });

export const SharingFrameType = Object.freeze({
  UNKNOWN: 0,
  INTRODUCTION: 1,
  RESPONSE: 2,
  PAIRED_KEY_ENCRYPTION: 3,
  PAIRED_KEY_RESULT: 4,
  CERTIFICATE_INFO: 5,
  CANCEL: 6,
  PROGRESS_UPDATE: 7,
  BINDINGS: 8,
});
export const SharingResponseStatus = Object.freeze({
  UNKNOWN: 0,
  ACCEPT: 1,
  REJECT: 2,
  NOT_ENOUGH_SPACE: 3,
  UNSUPPORTED_ATTACHMENT_TYPE: 4,
  TIMED_OUT: 5,
});
export const PairedKeyResultStatus = Object.freeze({ UNKNOWN: 0, SUCCESS: 1, FAIL: 2, UNABLE: 3, SHOULD_PROVISION: 4 });
export const FileMetadataType = Object.freeze({
  UNKNOWN: 0,
  IMAGE: 1,
  VIDEO: 2,
  ANDROID_APP: 3,
  AUDIO: 4,
  DOCUMENT: 5,
  CONTACT_CARD: 6,
});
export const TextMetadataType = Object.freeze({ UNKNOWN: 0, TEXT: 1, URL: 2, ADDRESS: 3, PHONE_NUMBER: 4 });

function optionalVarint(field, value) {
  return value === undefined || value === null ? Buffer.alloc(0) : fieldVarint(field, value);
}

function optionalInt64(field, value) {
  return value === undefined || value === null ? Buffer.alloc(0) : fieldInt64(field, value);
}

function optionalBytes(field, value) {
  return value === undefined || value === null ? Buffer.alloc(0) : fieldBytes(field, value);
}

function optionalString(field, value) {
  return value === undefined || value === null ? Buffer.alloc(0) : fieldString(field, value);
}

function optionalBool(field, value) {
  return value === undefined || value === null ? Buffer.alloc(0) : fieldBool(field, value);
}

function optionalMessage(field, value) {
  return value === undefined || value === null ? Buffer.alloc(0) : fieldMessage(field, value);
}

// ---------- UKEY2 ----------

export function encodeUkey2Message(type, messageData) {
  return concatFields([
    fieldVarint(1, type),
    fieldBytes(2, messageData),
  ]);
}

export function parseUkey2Message(buffer) {
  const r = new ProtoReader(buffer);
  return {
    messageType: r.int32(1, true),
    messageData: r.bytes(2, true),
  };
}

export function encodeUkey2ClientInit({ version = 1, random, cipherCommitments, nextProtocol }) {
  const commitments = (cipherCommitments ?? []).map((commitment) => concatFields([
    fieldVarint(1, commitment.handshakeCipher),
    fieldBytes(2, commitment.commitment),
  ]));
  return concatFields([
    fieldVarint(1, version),
    fieldBytes(2, random),
    ...commitments.map((commitment) => fieldMessage(3, commitment)),
    fieldString(4, nextProtocol),
  ]);
}

export function parseUkey2ClientInit(buffer) {
  const r = new ProtoReader(buffer);
  const cipherCommitments = r.repeatedMessages(3).map((encoded) => {
    const c = new ProtoReader(encoded);
    return {
      handshakeCipher: c.int32(1, true),
      commitment: c.bytes(2, true),
    };
  });
  return {
    version: r.int32(1, true),
    random: r.bytes(2, true),
    cipherCommitments,
    nextProtocol: r.string(4, true),
  };
}

export function encodeUkey2ServerInit({ version = 1, random, handshakeCipher, publicKey }) {
  return concatFields([
    fieldVarint(1, version),
    fieldBytes(2, random),
    fieldVarint(3, handshakeCipher),
    fieldBytes(4, publicKey),
  ]);
}

export function parseUkey2ServerInit(buffer) {
  const r = new ProtoReader(buffer);
  return {
    version: r.int32(1, true),
    random: r.bytes(2, true),
    handshakeCipher: r.int32(3, true),
    publicKey: r.bytes(4, true),
  };
}

export function encodeUkey2ClientFinished({ publicKey }) {
  return concatFields([fieldBytes(1, publicKey)]);
}

export function parseUkey2ClientFinished(buffer) {
  const r = new ProtoReader(buffer);
  return { publicKey: r.bytes(1, true) };
}

export function encodeUkey2Alert(type, errorMessage = undefined) {
  const alert = concatFields([
    fieldVarint(1, type),
    optionalString(2, errorMessage),
  ]);
  return encodeUkey2Message(Ukey2MessageType.ALERT, alert);
}

export function parseUkey2Alert(buffer) {
  const r = new ProtoReader(buffer);
  return {
    type: r.int32(1, true),
    errorMessage: r.string(2),
  };
}

// ---------- SecureMessage / SecureGCM ----------

export function encodeEcP256PublicKey(x, y) {
  return concatFields([
    fieldBytes(1, x),
    fieldBytes(2, y),
  ]);
}

export function encodeGenericPublicKeyEcP256(x, y) {
  return concatFields([
    fieldVarint(1, PublicKeyType.EC_P256),
    fieldMessage(2, encodeEcP256PublicKey(x, y)),
  ]);
}

export function parseGenericPublicKey(buffer) {
  const r = new ProtoReader(buffer);
  const type = r.int32(1, true);
  if (type !== PublicKeyType.EC_P256) throw new ProtoError(`unsupported public key type ${type}`);
  const nested = new ProtoReader(r.message(2, true));
  return {
    type,
    x: nested.bytes(1, true),
    y: nested.bytes(2, true),
  };
}

export function encodeGcmMetadata({ type = GcmType.DEVICE_TO_DEVICE_MESSAGE, version = 1 }) {
  return concatFields([
    fieldVarint(1, type),
    fieldVarint(2, version),
  ]);
}

export function parseGcmMetadata(buffer) {
  const r = new ProtoReader(buffer);
  return {
    type: r.int32(1, true),
    version: r.int32(2) ?? 0,
  };
}

export function encodeSecureHeader({ signatureScheme, encryptionScheme, iv, publicMetadata, associatedDataLength }) {
  return concatFields([
    fieldVarint(1, signatureScheme),
    fieldVarint(2, encryptionScheme),
    optionalBytes(5, iv),
    optionalBytes(6, publicMetadata),
    optionalVarint(7, associatedDataLength),
  ]);
}

export function parseSecureHeader(buffer) {
  const r = new ProtoReader(buffer);
  return {
    signatureScheme: r.int32(1, true),
    encryptionScheme: r.int32(2, true),
    verificationKeyId: r.bytes(3),
    decryptionKeyId: r.bytes(4),
    iv: r.bytes(5),
    publicMetadata: r.bytes(6),
    associatedDataLength: r.uint32(7) ?? 0,
  };
}

export function encodeHeaderAndBody({ header, body }) {
  return concatFields([
    fieldMessage(1, header),
    fieldBytes(2, body),
  ]);
}

export function parseHeaderAndBody(buffer) {
  const r = new ProtoReader(buffer);
  return {
    headerEncoded: r.message(1, true),
    header: parseSecureHeader(r.message(1, true)),
    body: r.bytes(2, true),
  };
}

export function encodeSecureMessage({ headerAndBody, signature }) {
  return concatFields([
    fieldBytes(1, headerAndBody),
    fieldBytes(2, signature),
  ]);
}

export function parseSecureMessage(buffer) {
  const r = new ProtoReader(buffer);
  return {
    headerAndBody: r.bytes(1, true),
    signature: r.bytes(2, true),
  };
}

export function encodeDeviceToDeviceMessage({ message, sequenceNumber }) {
  return concatFields([
    fieldBytes(1, message),
    fieldVarint(2, sequenceNumber),
  ]);
}

export function parseDeviceToDeviceMessage(buffer) {
  const r = new ProtoReader(buffer);
  return {
    message: r.bytes(1, true),
    sequenceNumber: r.int32(2, true),
  };
}

// ---------- Nearby Connections offline frames ----------

export function encodeOfflineFrame(version, v1Encoded) {
  return concatFields([
    fieldVarint(1, version),
    fieldMessage(2, v1Encoded),
  ]);
}

function encodeV1Frame(type, fieldNumber, payloadEncoded) {
  return concatFields([
    fieldVarint(1, type),
    optionalMessage(fieldNumber, payloadEncoded),
  ]);
}

export function encodeConnectionRequestFrame({
  endpointId,
  endpointName,
  endpointInfo,
  nonce,
  mediums = [Medium.WIFI_LAN],
  keepAliveIntervalMillis,
  keepAliveTimeoutMillis,
}) {
  return concatFields([
    optionalString(1, endpointId),
    optionalString(2, endpointName),
    optionalVarint(4, nonce),
    ...mediums.map((medium) => fieldVarint(5, medium)),
    optionalBytes(6, endpointInfo),
    optionalVarint(8, keepAliveIntervalMillis),
    optionalVarint(9, keepAliveTimeoutMillis),
  ]);
}

export function parseConnectionRequestFrame(buffer) {
  const r = new ProtoReader(buffer);
  return {
    endpointId: r.string(1),
    endpointName: r.string(2),
    handshakeData: r.bytes(3),
    nonce: r.int32(4),
    mediums: r.repeatedInt32(5),
    endpointInfo: r.bytes(6),
    keepAliveIntervalMillis: r.int32(8),
    keepAliveTimeoutMillis: r.int32(9),
  };
}

export function encodeConnectionRequestOfflineFrame(args) {
  return encodeOfflineFrame(
    OfflineVersion.V1,
    encodeV1Frame(OfflineFrameType.CONNECTION_REQUEST, 2, encodeConnectionRequestFrame(args)),
  );
}

export function encodeOsInfo(osType) {
  return concatFields([fieldVarint(1, osType)]);
}

export function encodeConnectionResponseFrame({ accepted = true, osType = OsType.UNKNOWN } = {}) {
  return concatFields([
    fieldVarint(1, 0), // legacy STATUS_OK / STATUS_CONNECTION_REJECTED numeric slot; ACCEPT is encoded in field 3.
    fieldVarint(3, accepted ? ConnectionResponseStatus.ACCEPT : ConnectionResponseStatus.REJECT),
    fieldMessage(4, encodeOsInfo(osType)),
  ]);
}

export function parseConnectionResponseFrame(buffer) {
  const r = new ProtoReader(buffer);
  let osType;
  const osInfo = r.message(4);
  if (osInfo) osType = new ProtoReader(osInfo).int32(1);
  return {
    status: r.int32(1),
    response: r.int32(3),
    osType,
    keepAliveTimeoutMillis: r.int32(9),
  };
}

export function encodeConnectionResponseOfflineFrame(args = {}) {
  return encodeOfflineFrame(
    OfflineVersion.V1,
    encodeV1Frame(OfflineFrameType.CONNECTION_RESPONSE, 3, encodeConnectionResponseFrame(args)),
  );
}

export function encodePayloadHeader({ id, type, totalSize, isSensitive = false, fileName, parentFolder, lastModifiedTimestampMillis }) {
  return concatFields([
    fieldInt64(1, id),
    fieldVarint(2, type),
    optionalInt64(3, totalSize),
    optionalBool(4, isSensitive),
    optionalString(5, fileName),
    optionalString(6, parentFolder),
    optionalInt64(7, lastModifiedTimestampMillis),
  ]);
}

export function parsePayloadHeader(buffer) {
  const r = new ProtoReader(buffer);
  return {
    id: r.int64(1, true),
    type: r.int32(2, true),
    totalSize: r.int64(3) ?? 0n,
    isSensitive: r.bool(4) ?? false,
    fileName: r.string(5),
    parentFolder: r.string(6),
    lastModifiedTimestampMillis: r.int64(7),
  };
}

export function encodePayloadChunk({ flags = 0, offset = 0n, body, index }) {
  return concatFields([
    fieldVarint(1, flags),
    fieldInt64(2, offset),
    optionalBytes(3, body),
    optionalVarint(4, index),
  ]);
}

export function parsePayloadChunk(buffer) {
  const r = new ProtoReader(buffer);
  return {
    flags: r.int32(1, true),
    offset: r.int64(2, true),
    body: r.bytes(3),
    index: r.int32(4),
  };
}

export function encodePayloadTransferFrame({ packetType = PayloadPacketType.DATA, header, chunk, controlMessage }) {
  return concatFields([
    fieldVarint(1, packetType),
    optionalMessage(2, header ? encodePayloadHeader(header) : undefined),
    optionalMessage(3, chunk ? encodePayloadChunk(chunk) : undefined),
    optionalBytes(4, controlMessage),
  ]);
}

export function parsePayloadTransferFrame(buffer) {
  const r = new ProtoReader(buffer);
  const header = r.message(2);
  const chunk = r.message(3);
  const control = r.message(4);
  let controlMessage;
  if (control) {
    const c = new ProtoReader(control);
    controlMessage = { event: c.int32(1), offset: c.int64(2) };
  }
  return {
    packetType: r.int32(1, true),
    header: header ? parsePayloadHeader(header) : undefined,
    chunk: chunk ? parsePayloadChunk(chunk) : undefined,
    controlMessage,
  };
}

export function encodePayloadTransferOfflineFrame(args) {
  return encodeOfflineFrame(
    OfflineVersion.V1,
    encodeV1Frame(OfflineFrameType.PAYLOAD_TRANSFER, 4, encodePayloadTransferFrame(args)),
  );
}

export function encodeKeepAliveFrame({ ack = false, seqNum } = {}) {
  return concatFields([
    optionalBool(1, ack),
    optionalVarint(2, seqNum),
  ]);
}

export function parseKeepAliveFrame(buffer) {
  const r = new ProtoReader(buffer);
  return {
    ack: r.bool(1) ?? false,
    seqNum: r.uint32(2),
  };
}

export function encodeKeepAliveOfflineFrame(args = {}) {
  return encodeOfflineFrame(
    OfflineVersion.V1,
    encodeV1Frame(OfflineFrameType.KEEP_ALIVE, 6, encodeKeepAliveFrame(args)),
  );
}

export function encodeDisconnectionFrame({ requestSafeToDisconnect = false, ackSafeToDisconnect = false } = {}) {
  return concatFields([
    optionalBool(1, requestSafeToDisconnect),
    optionalBool(2, ackSafeToDisconnect),
  ]);
}

export function encodeDisconnectionOfflineFrame(args = {}) {
  return encodeOfflineFrame(
    OfflineVersion.V1,
    encodeV1Frame(OfflineFrameType.DISCONNECTION, 7, encodeDisconnectionFrame(args)),
  );
}

export function parseOfflineFrame(buffer) {
  const r = new ProtoReader(buffer);
  const version = r.int32(1, true);
  const v1Encoded = r.message(2, true);
  const v1Reader = new ProtoReader(v1Encoded);
  const type = v1Reader.int32(1, true);
  const result = { version, type };
  const connectionRequest = v1Reader.message(2);
  const connectionResponse = v1Reader.message(3);
  const payloadTransfer = v1Reader.message(4);
  const keepAlive = v1Reader.message(6);
  const disconnection = v1Reader.message(7);
  if (connectionRequest) result.connectionRequest = parseConnectionRequestFrame(connectionRequest);
  if (connectionResponse) result.connectionResponse = parseConnectionResponseFrame(connectionResponse);
  if (payloadTransfer) result.payloadTransfer = parsePayloadTransferFrame(payloadTransfer);
  if (keepAlive) result.keepAlive = parseKeepAliveFrame(keepAlive);
  if (disconnection) {
    const d = new ProtoReader(disconnection);
    result.disconnection = {
      requestSafeToDisconnect: d.bool(1) ?? false,
      ackSafeToDisconnect: d.bool(2) ?? false,
    };
  }
  return result;
}

// ---------- Nearby Sharing frames carried inside BYTES payloads ----------

export function encodeSharingFrame(version, v1Encoded) {
  return concatFields([
    fieldVarint(1, version),
    fieldMessage(2, v1Encoded),
  ]);
}

function encodeSharingV1Frame(type, fieldNumber, payloadEncoded) {
  return concatFields([
    fieldVarint(1, type),
    fieldNumber ? optionalMessage(fieldNumber, payloadEncoded) : Buffer.alloc(0),
  ]);
}

export function encodeSharingPairedKeyEncryptionFrame({ signedData, secretIdHash, optionalSignedData, qrCodeHandshakeData, supportsProvisioning } = {}) {
  return concatFields([
    optionalBytes(1, signedData),
    optionalBytes(2, secretIdHash),
    optionalBytes(3, optionalSignedData),
    optionalBytes(4, qrCodeHandshakeData),
    optionalBool(5, supportsProvisioning),
  ]);
}

export function parseSharingPairedKeyEncryptionFrame(buffer) {
  const r = new ProtoReader(buffer);
  return {
    signedData: r.bytes(1),
    secretIdHash: r.bytes(2),
    optionalSignedData: r.bytes(3),
    qrCodeHandshakeData: r.bytes(4),
    supportsProvisioning: r.bool(5),
  };
}

export function encodeSharingPairedKeyEncryptionSharingFrame(args = {}) {
  return encodeSharingFrame(
    OfflineVersion.V1,
    encodeSharingV1Frame(SharingFrameType.PAIRED_KEY_ENCRYPTION, 4, encodeSharingPairedKeyEncryptionFrame(args)),
  );
}

export function encodeSharingPairedKeyResultFrame({ status = PairedKeyResultStatus.UNABLE, osType } = {}) {
  return concatFields([
    fieldVarint(1, status),
    optionalVarint(2, osType),
  ]);
}

export function parseSharingPairedKeyResultFrame(buffer) {
  const r = new ProtoReader(buffer);
  return {
    status: r.int32(1, true),
    osType: r.int32(2),
  };
}

export function encodeSharingPairedKeyResultSharingFrame(args = {}) {
  return encodeSharingFrame(
    OfflineVersion.V1,
    encodeSharingV1Frame(SharingFrameType.PAIRED_KEY_RESULT, 5, encodeSharingPairedKeyResultFrame(args)),
  );
}

export function encodeSharingConnectionResponseFrame({ status }) {
  return concatFields([fieldVarint(1, status)]);
}

export function parseSharingConnectionResponseFrame(buffer) {
  const r = new ProtoReader(buffer);
  return { status: r.int32(1, true) };
}

export function encodeSharingResponseSharingFrame(status) {
  return encodeSharingFrame(
    OfflineVersion.V1,
    encodeSharingV1Frame(SharingFrameType.RESPONSE, 3, encodeSharingConnectionResponseFrame({ status })),
  );
}

export function encodeFileMetadata(file) {
  return concatFields([
    optionalString(1, file.name),
    optionalVarint(2, file.type),
    optionalInt64(3, file.payloadId),
    optionalInt64(4, file.size),
    optionalString(5, file.mimeType),
    optionalInt64(6, file.id),
    optionalString(7, file.parentFolder),
    optionalInt64(8, file.attachmentHash),
    optionalBool(9, file.isSensitiveContent),
  ]);
}

export function parseFileMetadata(buffer) {
  const r = new ProtoReader(buffer);
  return {
    name: r.string(1),
    type: r.int32(2) ?? FileMetadataType.UNKNOWN,
    payloadId: r.int64(3, true),
    size: r.int64(4, true),
    mimeType: r.string(5) ?? 'application/octet-stream',
    id: r.int64(6),
    parentFolder: r.string(7),
    attachmentHash: r.int64(8),
    isSensitiveContent: r.bool(9) ?? false,
  };
}

export function encodeTextMetadata(text) {
  return concatFields([
    optionalString(2, text.textTitle),
    optionalVarint(3, text.type),
    optionalInt64(4, text.payloadId),
    optionalInt64(5, text.size),
    optionalInt64(6, text.id),
    optionalBool(7, text.isSensitiveText),
    optionalString(8, text.untrustedPreviewUrl),
  ]);
}

export function parseTextMetadata(buffer) {
  const r = new ProtoReader(buffer);
  return {
    textTitle: r.string(2),
    type: r.int32(3) ?? TextMetadataType.UNKNOWN,
    payloadId: r.int64(4, true),
    size: r.int64(5, true),
    id: r.int64(6),
    isSensitiveText: r.bool(7) ?? false,
    untrustedPreviewUrl: r.string(8),
  };
}

export function encodeSharingIntroductionFrame({ files = [], texts = [], startTransfer, useCase, expectMore } = {}) {
  return concatFields([
    ...files.map((file) => fieldMessage(1, encodeFileMetadata(file))),
    ...texts.map((text) => fieldMessage(2, encodeTextMetadata(text))),
    optionalBool(6, startTransfer),
    optionalVarint(8, useCase),
    optionalBool(12, expectMore),
  ]);
}

export function parseSharingIntroductionFrame(buffer) {
  const r = new ProtoReader(buffer);
  return {
    files: r.repeatedMessages(1).map(parseFileMetadata),
    texts: r.repeatedMessages(2).map(parseTextMetadata),
    requiredPackage: r.string(3),
    wifiCredentialsCount: r.repeatedMessages(4).length,
    appCount: r.repeatedMessages(5).length,
    startTransfer: r.bool(6),
    streamCount: r.repeatedMessages(7).length,
    useCase: r.int32(8),
    previewPayloadIds: r.repeatedInt64(9),
    transferId: r.string(10),
    continuation: r.bool(11),
    expectMore: r.bool(12),
  };
}

export function encodeSharingIntroductionSharingFrame(args = {}) {
  return encodeSharingFrame(
    OfflineVersion.V1,
    encodeSharingV1Frame(SharingFrameType.INTRODUCTION, 2, encodeSharingIntroductionFrame(args)),
  );
}

export function encodeSharingCancelSharingFrame() {
  return encodeSharingFrame(
    OfflineVersion.V1,
    encodeSharingV1Frame(SharingFrameType.CANCEL, 0, Buffer.alloc(0)),
  );
}

export function parseSharingFrame(buffer) {
  const r = new ProtoReader(buffer);
  const version = r.int32(1, true);
  const v1Encoded = r.message(2, true);
  const v1 = new ProtoReader(v1Encoded);
  const type = v1.int32(1, true);
  const result = { version, type };
  const introduction = v1.message(2);
  const response = v1.message(3);
  const pairedKeyEncryption = v1.message(4);
  const pairedKeyResult = v1.message(5);
  if (introduction) result.introduction = parseSharingIntroductionFrame(introduction);
  if (response) result.connectionResponse = parseSharingConnectionResponseFrame(response);
  if (pairedKeyEncryption) result.pairedKeyEncryption = parseSharingPairedKeyEncryptionFrame(pairedKeyEncryption);
  if (pairedKeyResult) result.pairedKeyResult = parseSharingPairedKeyResultFrame(pairedKeyResult);
  return result;
}

export function assertSharingFrameVersion(frame) {
  if (frame.version !== OfflineVersion.V1) throw new ProtoError(`unsupported sharing frame version ${frame.version}`);
}

export function assertOfflineFrameVersion(frame) {
  if (frame.version !== OfflineVersion.V1) throw new ProtoError(`unsupported offline frame version ${frame.version}`);
}
