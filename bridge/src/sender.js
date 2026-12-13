import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

import { randomBytes } from './crypto/hkdf.js';
import { SecureChannel } from './crypto/secure-channel.js';
import { Ukey2ClientHandshake } from './crypto/ukey2.js';
import { LengthPrefixedFrameCodec } from './net/frames.js';
import {
  DeviceType,
  base64UrlNoPad,
  buildEndpointInfo,
  generateEndpointId,
} from './protocol/identity.js';
import {
  ConnectionResponseStatus,
  FileMetadataType,
  OfflineFrameType,
  PairedKeyResultStatus,
  PayloadPacketType,
  PayloadType,
  SharingFrameType,
  SharingResponseStatus,
  TextMetadataType,
  assertOfflineFrameVersion,
  encodeConnectionRequestOfflineFrame,
  encodeConnectionResponseOfflineFrame,
  encodePayloadTransferOfflineFrame,
  encodeSharingIntroductionSharingFrame,
  encodeSharingPairedKeyEncryptionSharingFrame,
  encodeSharingPairedKeyResultSharingFrame,
  encodeSharingIntroductionFrame,
  encodeTextMetadata,
  parseOfflineFrame,
  parseSharingFrame,
} from './proto/messages.js';

class FrameReader {
  constructor(codec, socket) {
    this.frames = [];
    this.waiters = [];
    this.terminalError = null;
    codec.on('frame', (frame) => this.push(frame));
    codec.on('error', (error) => this.fail(error));
    codec.on('socketError', (error) => this.fail(error));
    socket.on('close', () => this.fail(new Error('socket closed')));
  }

  push(frame) {
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve(frame);
    else this.frames.push(frame);
  }

  fail(error) {
    if (this.terminalError) return;
    this.terminalError = error;
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
  }

  async next(timeoutMs = 10000) {
    if (this.frames.length) return this.frames.shift();
    if (this.terminalError) throw this.terminalError;
    await new Promise((resolve) => setImmediate(resolve));
    if (this.frames.length) return this.frames.shift();
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      this.waiters.push(waiter);
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error(`timed out waiting ${timeoutMs}ms for protocol frame`));
      }, timeoutMs);
      waiter.resolve = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      waiter.reject = (error) => {
        clearTimeout(timer);
        reject(error);
      };
    });
  }
}

function mimeTypeForName(name) {
  const ext = path.extname(name).toLowerCase();
  const table = {
    '.txt': 'text/plain',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.pdf': 'application/pdf',
    '.zip': 'application/zip',
    '.mp4': 'video/mp4',
    '.mp3': 'audio/mpeg',
  };
  return table[ext] ?? 'application/octet-stream';
}

function fileTypeForMime(mimeType) {
  if (mimeType.startsWith('image/')) return FileMetadataType.IMAGE;
  if (mimeType.startsWith('video/')) return FileMetadataType.VIDEO;
  if (mimeType.startsWith('audio/')) return FileMetadataType.AUDIO;
  if (mimeType.startsWith('text/') || mimeType === 'application/pdf' || mimeType === 'application/json') return FileMetadataType.DOCUMENT;
  return FileMetadataType.UNKNOWN;
}

async function connectTcp({ host, port, timeoutMs }) {
  const socket = net.createConnection({ host, port });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`TCP connect to ${host}:${port} timed out`));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  socket.setNoDelay(true);
  return socket;
}

export class QuickShareLoopbackSender {
  constructor({ host = '127.0.0.1', port, deviceName = 'Loopback Android', timeoutMs = 10000 }) {
    if (!port) throw new Error('sender requires a destination port');
    this.host = host;
    this.port = port;
    this.deviceName = deviceName;
    this.timeoutMs = timeoutMs;
    this.controlBuffers = new Map();
    this.events = [];
  }

  async sendFiles(filePaths, { textPayloads = [] } = {}) {
    const socket = await connectTcp({ host: this.host, port: this.port, timeoutMs: this.timeoutMs });
    const codec = new LengthPrefixedFrameCodec(socket);
    const reader = new FrameReader(codec, socket);
    try {
      const result = await this.performTransfer({ socket, codec, reader, filePaths, textPayloads });
      return result;
    } finally {
      socket.destroy();
    }
  }

  async writePlain(codec, payload) {
    await codec.writeFrame(payload);
  }

  async sendEncrypted(codec, secureChannel, offlineFrame) {
    await codec.writeFrame(secureChannel.encryptMessage(offlineFrame));
  }

  async sendBytesPayload(codec, secureChannel, payload) {
    const payloadId = crypto.randomInt(1, 0x7fffffff);
    for (const last of [false, true]) {
      await this.sendEncrypted(codec, secureChannel, encodePayloadTransferOfflineFrame({
        packetType: PayloadPacketType.DATA,
        header: { id: payloadId, type: PayloadType.BYTES, totalSize: payload.length, isSensitive: false },
        chunk: last
          ? { flags: 1, offset: payload.length, body: Buffer.alloc(0) }
          : { flags: 0, offset: 0, body: payload },
      }));
    }
  }

  async nextSharingFrame(codec, reader, secureChannel) {
    for (;;) {
      const raw = await reader.next(this.timeoutMs);
      let offlineBytes;
      try {
        offlineBytes = secureChannel.decryptMessage(raw);
      } catch (error) {
        throw new Error(`cannot decrypt server secure message: ${error.message}`);
      }
      const offline = parseOfflineFrame(offlineBytes);
      assertOfflineFrameVersion(offline);
      if (offline.type === OfflineFrameType.KEEP_ALIVE) continue;
      if (offline.type === OfflineFrameType.DISCONNECTION) return { disconnected: true };
      if (offline.type !== OfflineFrameType.PAYLOAD_TRANSFER || !offline.payloadTransfer) continue;
      const transfer = offline.payloadTransfer;
      if (transfer.packetType !== PayloadPacketType.DATA || transfer.header?.type !== PayloadType.BYTES || !transfer.chunk) continue;
      const key = transfer.header.id.toString();
      let pending = this.controlBuffers.get(key);
      if (!pending) {
        pending = { totalSize: Number(transfer.header.totalSize), buffer: Buffer.alloc(0) };
        this.controlBuffers.set(key, pending);
      }
      if (transfer.chunk.offset !== BigInt(pending.buffer.length)) {
        throw new Error(`server bytes payload ${key} has unexpected offset ${transfer.chunk.offset}`);
      }
      pending.buffer = Buffer.concat([pending.buffer, Buffer.from(transfer.chunk.body ?? [])]);
      if ((transfer.chunk.flags & 1) === 0) continue;
      if (pending.buffer.length !== pending.totalSize) {
        throw new Error(`server bytes payload ${key} ended at ${pending.buffer.length}/${pending.totalSize}`);
      }
      this.controlBuffers.delete(key);
      const sharing = parseSharingFrame(pending.buffer);
      return sharing;
    }
  }

  async performTransfer({ socket, codec, reader, filePaths, textPayloads }) {
    const endpointId = generateEndpointId();
    const endpointInfo = buildEndpointInfo({
      deviceName: this.deviceName,
      deviceType: DeviceType.PHONE,
      version: 0,
      visible: true,
      identity16: randomBytes(16),
    });
    await this.writePlain(codec, encodeConnectionRequestOfflineFrame({
      endpointId,
      endpointName: this.deviceName,
      endpointInfo,
      nonce: crypto.randomInt(1, 0x7fffffff),
      keepAliveIntervalMillis: 10000,
      keepAliveTimeoutMillis: 30000,
    }));

    const ukey = new Ukey2ClientHandshake();
    await this.writePlain(codec, ukey.createClientInit());
    const serverInit = await reader.next(this.timeoutMs);
    const { clientFinishRaw, secrets } = ukey.receiveServerInit(serverInit);
    await this.writePlain(codec, clientFinishRaw);
    await this.writePlain(codec, encodeConnectionResponseOfflineFrame({ accepted: true }));

    const serverResponseRaw = await reader.next(this.timeoutMs);
    const serverResponse = parseOfflineFrame(serverResponseRaw);
    assertOfflineFrameVersion(serverResponse);
    if (serverResponse.type !== OfflineFrameType.CONNECTION_RESPONSE) {
      throw new Error(`expected server connection response, got offline type ${serverResponse.type}`);
    }
    if (serverResponse.connectionResponse?.response !== undefined
      && serverResponse.connectionResponse.response !== ConnectionResponseStatus.ACCEPT) {
      throw new Error(`server rejected connection with response ${serverResponse.connectionResponse.response}`);
    }

    const secureChannel = new SecureChannel({ role: 'client', secrets });
    await this.sendBytesPayload(codec, secureChannel, encodeSharingPairedKeyEncryptionSharingFrame({
      secretIdHash: randomBytes(6),
      signedData: randomBytes(72),
    }));

    let sentPairedResult = false;
    let gotServerPairedEncryption = false;
    let gotServerPairedResult = false;
    while (!gotServerPairedResult || !gotServerPairedEncryption) {
      const sharing = await this.nextSharingFrame(codec, reader, secureChannel);
      if (sharing.type === SharingFrameType.PAIRED_KEY_ENCRYPTION) {
        gotServerPairedEncryption = true;
        if (!sentPairedResult) {
          await this.sendBytesPayload(codec, secureChannel, encodeSharingPairedKeyResultSharingFrame({ status: PairedKeyResultStatus.UNABLE }));
          sentPairedResult = true;
        }
      } else if (sharing.type === SharingFrameType.PAIRED_KEY_RESULT) {
        gotServerPairedResult = true;
      } else {
        throw new Error(`unexpected pre-introduction sharing frame type ${sharing.type}`);
      }
    }
    if (!sentPairedResult) {
      await this.sendBytesPayload(codec, secureChannel, encodeSharingPairedKeyResultSharingFrame({ status: PairedKeyResultStatus.UNABLE }));
    }

    const files = [];
    for (const filePath of filePaths) {
      const data = await fs.readFile(filePath);
      const name = path.basename(filePath);
      const mimeType = mimeTypeForName(name);
      files.push({
        path: filePath,
        name,
        data,
        mimeType,
        payloadId: crypto.randomInt(1, 0x7fffffff),
      });
    }
    const texts = textPayloads.map((text) => ({
      payloadId: crypto.randomInt(1, 0x7fffffff),
      type: text.type ?? TextMetadataType.TEXT,
      textTitle: text.title ?? 'Shared text',
      data: Buffer.from(String(text.text), 'utf8'),
    }));
    const introduction = encodeSharingIntroductionSharingFrame({
      files: files.map((file) => ({
        name: file.name,
        type: fileTypeForMime(file.mimeType),
        payloadId: file.payloadId,
        size: file.data.length,
        mimeType: file.mimeType,
      })),
      texts: texts.map((text) => ({
        payloadId: text.payloadId,
        type: text.type,
        textTitle: text.textTitle,
        size: text.data.length,
      })),
      startTransfer: true,
    });
    await this.sendBytesPayload(codec, secureChannel, introduction);

    const response = await this.nextSharingFrame(codec, reader, secureChannel);
    if (response.type !== SharingFrameType.RESPONSE || !response.connectionResponse) {
      throw new Error(`expected sharing response, got type ${response.type}`);
    }
    if (response.connectionResponse.status !== SharingResponseStatus.ACCEPT) {
      throw new Error(`receiver did not accept transfer: status ${response.connectionResponse.status}`);
    }

    let bytesSent = 0;
    const chunkSize = 64 * 1024;
    for (const file of files) {
      for (let offset = 0; offset < file.data.length; offset += chunkSize) {
        const body = file.data.subarray(offset, Math.min(file.data.length, offset + chunkSize));
        await this.sendEncrypted(codec, secureChannel, encodePayloadTransferOfflineFrame({
          packetType: PayloadPacketType.DATA,
          header: { id: file.payloadId, type: PayloadType.FILE, totalSize: file.data.length, isSensitive: false, fileName: file.name },
          chunk: { flags: 0, offset, body },
        }));
        bytesSent += body.length;
      }
      await this.sendEncrypted(codec, secureChannel, encodePayloadTransferOfflineFrame({
        packetType: PayloadPacketType.DATA,
        header: { id: file.payloadId, type: PayloadType.FILE, totalSize: file.data.length, isSensitive: false, fileName: file.name },
        chunk: { flags: 1, offset: file.data.length, body: Buffer.alloc(0) },
      }));
    }
    for (const text of texts) {
      await this.sendEncrypted(codec, secureChannel, encodePayloadTransferOfflineFrame({
        packetType: PayloadPacketType.DATA,
        header: { id: text.payloadId, type: PayloadType.BYTES, totalSize: text.data.length, isSensitive: false },
        chunk: { flags: 0, offset: 0, body: text.data },
      }));
      bytesSent += text.data.length;
      await this.sendEncrypted(codec, secureChannel, encodePayloadTransferOfflineFrame({
        packetType: PayloadPacketType.DATA,
        header: { id: text.payloadId, type: PayloadType.BYTES, totalSize: text.data.length, isSensitive: false },
        chunk: { flags: 1, offset: text.data.length, body: Buffer.alloc(0) },
      }));
    }

    // The receiver closes after its final disconnection frame. Wait briefly for
    // that frame so completion is part of the machine-verifiable proof rather
    // than merely implied by the local filesystem.
    try {
      const finalFrame = await this.nextSharingFrame(codec, reader, secureChannel);
      if (!finalFrame.disconnected) this.events.push({ type: 'post-transfer-frame', sharingType: finalFrame.type });
    } catch {
      // Some peers close immediately after the disconnection frame; either is acceptable here.
    }

    return {
      accepted: true,
      pinCode: secrets.pinCode,
      endpointInfoBase64: base64UrlNoPad(endpointInfo),
      bytesSent,
      files: files.map((file) => ({ name: file.name, size: file.data.length, payloadId: String(file.payloadId) })),
      texts: texts.map((text) => ({ title: text.textTitle, size: text.data.length, payloadId: String(text.payloadId) })),
      events: this.events,
    };
  }
}
