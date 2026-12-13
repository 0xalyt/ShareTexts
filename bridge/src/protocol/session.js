import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

import { randomBytes } from '../crypto/hkdf.js';
import { SecureChannel } from '../crypto/secure-channel.js';
import { Ukey2Error, Ukey2ServerHandshake } from '../crypto/ukey2.js';
import { LengthPrefixedFrameCodec } from '../net/frames.js';
import {
  OfflineFrameType,
  PairedKeyResultStatus,
  PayloadPacketType,
  PayloadType,
  SharingFrameType,
  SharingResponseStatus,
  TextMetadataType,
  Ukey2AlertType,
  assertOfflineFrameVersion,
  assertSharingFrameVersion,
  encodeConnectionResponseOfflineFrame,
  encodeDisconnectionOfflineFrame,
  encodeKeepAliveOfflineFrame,
  encodePayloadTransferOfflineFrame,
  encodeSharingPairedKeyEncryptionSharingFrame,
  encodeSharingPairedKeyResultSharingFrame,
  encodeSharingResponseSharingFrame,
  encodeUkey2Alert,
  parseOfflineFrame,
  parseSharingFrame,
} from '../proto/messages.js';
import { TransferStore } from '../transfer/store.js';
import { parseEndpointInfo } from './identity.js';

export class SessionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SessionError';
  }
}

function payloadIdString(value) {
  return BigInt.asIntN(64, BigInt(value)).toString();
}

function publicFile(meta) {
  return {
    payloadId: meta.payloadId.toString(),
    name: meta.name,
    sanitizedName: meta.sanitizedName,
    mimeType: meta.mimeType,
    size: meta.size,
    type: meta.type,
  };
}

function publicText(meta) {
  return {
    payloadId: meta.payloadId.toString(),
    textTitle: meta.textTitle,
    size: meta.size,
    type: meta.type,
  };
}

export class QuickShareSession extends EventEmitter {
  constructor(socket, {
    stagingDir,
    requestConsent,
    osType,
    maxFrameBytes = 5 * 1024 * 1024,
    maxControlPayloadBytes = 5 * 1024 * 1024,
    maxFileBytes,
    maxTotalBytes,
    handshakeTimeoutMs = 30000,
    idleTimeoutMs = 120000,
    consentTimeoutMs = 120000,
    keepAliveIntervalMs = 10000,
  }) {
    super();
    this.socket = socket;
    this.sessionId = crypto.randomUUID();
    this.codec = new LengthPrefixedFrameCodec(socket, { maxFrameBytes });
    this.state = 'initial';
    this.startedAt = Date.now();
    this.lastActivityAt = Date.now();
    this.handshakeTimeoutMs = handshakeTimeoutMs;
    this.idleTimeoutMs = idleTimeoutMs;
    this.consentTimeoutMs = consentTimeoutMs;
    this.keepAliveIntervalMs = keepAliveIntervalMs;
    this.maxControlPayloadBytes = maxControlPayloadBytes;
    this.requestConsent = requestConsent;
    this.osType = osType;
    this.ukey2 = new Ukey2ServerHandshake();
    this.secureChannel = null;
    this.bytesBuffers = new Map();
    this.store = new TransferStore({ stagingDir, maxFileBytes, maxTotalBytes });
    this.remoteDevice = null;
    this.pinCode = null;
    this.processingQueue = Promise.resolve();
    this.terminated = false;
    this.cleanupStarted = false;
    this.consentTask = null;

    this.codec.on('frame', (frame) => this.enqueueFrame(frame));
    this.codec.on('error', (error) => void this.fatal(error));
    this.codec.on('socketError', (error) => void this.fatal(error));
    this.codec.on('close', () => void this.cleanupIncomplete());
    this.socket.setNoDelay(true);

    this.watchdog = setInterval(() => this.checkTimeouts(), 250);
    this.watchdog.unref();
  }

  async start() {
    await this.store.init();
    this.keepAliveTimer = setInterval(() => {
      if (!this.secureChannel || this.terminated) return;
      this.sendEncryptedOfflineFrame(encodeKeepAliveOfflineFrame({ ack: false })).catch(() => {});
    }, this.keepAliveIntervalMs);
    this.keepAliveTimer.unref();
    this.emitEvent('connection-open', { remoteAddress: this.socket.remoteAddress, remotePort: this.socket.remotePort });
  }

  emitEvent(type, details = {}) {
    this.emit('event', {
      type,
      sessionId: this.sessionId,
      at: new Date().toISOString(),
      state: this.state,
      pinCode: this.pinCode,
      ...details,
    });
  }

  enqueueFrame(frame) {
    if (this.terminated) return;
    this.processingQueue = this.processingQueue
      .then(() => this.handleFrame(frame))
      .catch((error) => this.fatal(error));
  }

  checkTimeouts() {
    if (this.terminated) return;
    const now = Date.now();
    if (!this.secureChannel && now - this.startedAt > this.handshakeTimeoutMs) {
      void this.fatal(new SessionError('UKEY2/plaintext handshake timed out'));
      return;
    }
    const inactivityLimit = this.state === 'waiting-consent'
      ? this.consentTimeoutMs + 10000
      : this.idleTimeoutMs;
    if (now - this.lastActivityAt > inactivityLimit) {
      void this.fatal(new SessionError(`connection idle for more than ${inactivityLimit}ms`));
    }
  }

  async writePlainFrame(payload) {
    await this.codec.writeFrame(payload);
  }

  async sendEncryptedOfflineFrame(offlineFrame) {
    if (!this.secureChannel) throw new SessionError('secure channel is not established');
    await this.codec.writeFrame(this.secureChannel.encryptMessage(offlineFrame));
  }

  async sendSharingFrame(sharingFrame) {
    const payloadId = crypto.randomInt(1, 0x7fffffff);
    const first = encodePayloadTransferOfflineFrame({
      packetType: PayloadPacketType.DATA,
      header: {
        id: payloadId,
        type: PayloadType.BYTES,
        totalSize: sharingFrame.length,
        isSensitive: false,
      },
      chunk: { flags: 0, offset: 0, body: sharingFrame },
    });
    await this.sendEncryptedOfflineFrame(first);
    const last = encodePayloadTransferOfflineFrame({
      packetType: PayloadPacketType.DATA,
      header: {
        id: payloadId,
        type: PayloadType.BYTES,
        totalSize: sharingFrame.length,
        isSensitive: false,
      },
      chunk: { flags: 1, offset: sharingFrame.length, body: Buffer.alloc(0) },
    });
    await this.sendEncryptedOfflineFrame(last);
  }

  async handleFrame(frame) {
    if (this.terminated) return;
    this.lastActivityAt = Date.now();
    switch (this.state) {
      case 'initial':
        await this.handleConnectionRequest(frame);
        return;
      case 'received-connection-request':
        await this.handleUkeyClientInit(frame);
        return;
      case 'sent-ukey-server-init':
        await this.handleUkeyClientFinish(frame);
        return;
      case 'received-ukey-client-finish':
        await this.handleClientConnectionResponse(frame);
        return;
      default:
        await this.handleEncryptedFrame(frame);
    }
  }

  async handleConnectionRequest(frame) {
    let offline;
    try {
      offline = parseOfflineFrame(frame);
      assertOfflineFrameVersion(offline);
    } catch (error) {
      throw new SessionError(`invalid initial offline frame: ${error.message}`);
    }
    if (offline.type !== OfflineFrameType.CONNECTION_REQUEST || !offline.connectionRequest) {
      throw new SessionError(`expected CONNECTION_REQUEST, got offline frame type ${offline.type}`);
    }
    const request = offline.connectionRequest;
    if (!request.endpointInfo) throw new SessionError('connection request lacks endpoint_info');
    try {
      this.remoteDevice = parseEndpointInfo(request.endpointInfo);
    } catch (error) {
      throw new SessionError(`connection request endpoint_info is invalid: ${error.message}`);
    }
    if (!this.remoteDevice.deviceName && request.endpointName) this.remoteDevice.deviceName = request.endpointName;
    this.state = 'received-connection-request';
    this.emitEvent('connection-request', {
      endpointId: request.endpointId,
      remoteDevice: { ...this.remoteDevice, identity16: undefined },
      mediums: request.mediums,
    });
  }

  async handleUkeyClientInit(frame) {
    try {
      const response = this.ukey2.receiveClientInit(frame);
      await this.writePlainFrame(response);
      this.state = 'sent-ukey-server-init';
      this.emitEvent('ukey2-client-init-accepted');
    } catch (error) {
      if (error instanceof Ukey2Error && error.alertType) {
        await this.writePlainFrame(encodeUkey2Alert(error.alertType, error.message)).catch(() => {});
      }
      throw error;
    }
  }

  async handleUkeyClientFinish(frame) {
    const secrets = this.ukey2.receiveClientFinish(frame);
    this.secureChannel = new SecureChannel({ role: 'server', secrets });
    this.pinCode = secrets.pinCode;
    this.state = 'received-ukey-client-finish';
    this.emitEvent('ukey2-key-exchange-complete', { pinCode: this.pinCode });
  }

  async handleClientConnectionResponse(frame) {
    let offline;
    try {
      offline = parseOfflineFrame(frame);
      assertOfflineFrameVersion(offline);
    } catch (error) {
      throw new SessionError(`invalid plaintext connection response: ${error.message}`);
    }
    if (offline.type !== OfflineFrameType.CONNECTION_RESPONSE || !offline.connectionResponse) {
      throw new SessionError(`expected plaintext CONNECTION_RESPONSE, got type ${offline.type}`);
    }
    if (offline.connectionResponse.response !== undefined && offline.connectionResponse.response !== 1) {
      throw new SessionError('client rejected the Nearby Connections connection response');
    }
    await this.writePlainFrame(encodeConnectionResponseOfflineFrame({ accepted: true, osType: this.osType }));
    this.emitEvent('connection-response-sent');
    // Nearby Share's account-certificate/pairing path is not available to a
    // local-only receiver. Send the same explicit UNABLE fallback shape used
    // by existing interoperable receivers rather than pretending pairing exists.
    const paired = encodeSharingPairedKeyEncryptionSharingFrame({
      secretIdHash: randomBytes(6),
      signedData: randomBytes(72),
    });
    await this.sendSharingFrame(paired);
    this.state = 'sent-connection-response';
  }

  async handleEncryptedFrame(frame) {
    if (!this.secureChannel) throw new SessionError('encrypted frame arrived before key exchange');
    let offlineBytes;
    try {
      offlineBytes = this.secureChannel.decryptMessage(frame);
    } catch (error) {
      throw new SessionError(`secure message rejected: ${error.message}`);
    }
    let offline;
    try {
      offline = parseOfflineFrame(offlineBytes);
      assertOfflineFrameVersion(offline);
    } catch (error) {
      throw new SessionError(`invalid encrypted offline frame: ${error.message}`);
    }

    if (offline.type === OfflineFrameType.KEEP_ALIVE) {
      if (!offline.keepAlive?.ack) await this.sendEncryptedOfflineFrame(encodeKeepAliveOfflineFrame({ ack: true }));
      return;
    }
    if (offline.type === OfflineFrameType.DISCONNECTION) {
      this.emitEvent('peer-disconnected');
      await this.close();
      return;
    }
    if (offline.type !== OfflineFrameType.PAYLOAD_TRANSFER || !offline.payloadTransfer) {
      this.emitEvent('ignored-offline-frame', { offlineType: offline.type });
      return;
    }
    await this.processPayloadTransfer(offline.payloadTransfer);
  }

  validatePayloadTransfer(transfer) {
    if (transfer.packetType !== PayloadPacketType.DATA) {
      if (transfer.packetType === PayloadPacketType.PAYLOAD_ACK) return false;
      throw new SessionError(`unsupported payload packet type ${transfer.packetType}`);
    }
    if (!transfer.header) throw new SessionError('payload transfer lacks payload_header');
    if (!transfer.chunk) throw new SessionError('payload transfer lacks payload_chunk');
    return true;
  }

  async processPayloadTransfer(transfer) {
    if (!this.validatePayloadTransfer(transfer)) return;
    const { header, chunk } = transfer;
    const key = payloadIdString(header.id);
    if (header.type === PayloadType.BYTES) {
      if (this.store.textPayloads.has(key)) {
        const result = await this.store.writeBytesChunk({
          payloadId: header.id,
          offset: chunk.offset,
          flags: chunk.flags,
          body: chunk.body ?? Buffer.alloc(0),
          declaredTotalSize: header.totalSize,
        });
        if (result?.type === 'text-complete') {
          this.emitEvent('text-complete', { ...result, payloadId: result.payloadId.toString() });
          await this.closeWhenTransferComplete();
        }
        return;
      }
      await this.processControlBytesPayload(header, chunk, key);
      return;
    }
    if (header.type === PayloadType.FILE) {
      if (this.state !== 'receiving-files') throw new SessionError(`file payload ${key} arrived in state ${this.state}`);
      const result = await this.store.writeFileChunk({
        payloadId: header.id,
        offset: chunk.offset,
        flags: chunk.flags,
        body: chunk.body ?? Buffer.alloc(0),
        declaredTotalSize: header.totalSize,
      });
      if (result.type === 'progress') {
        this.emitEvent('file-progress', { ...result, payloadId: result.payloadId.toString() });
      } else {
        this.emitEvent('file-complete', { ...result, payloadId: result.payloadId.toString() });
        await this.closeWhenTransferComplete();
      }
      return;
    }
    throw new SessionError(`unsupported payload type ${header.type}`);
  }

  async processControlBytesPayload(header, chunk, key) {
    if (header.totalSize < 0n || header.totalSize > BigInt(this.maxControlPayloadBytes)) {
      throw new SessionError(`bytes payload ${key} exceeds control-payload cap`);
    }
    const totalSize = Number(header.totalSize);
    let pending = this.bytesBuffers.get(key);
    if (!pending) {
      pending = { totalSize, buffer: Buffer.alloc(0) };
      this.bytesBuffers.set(key, pending);
    }
    if (pending.totalSize !== totalSize) throw new SessionError(`bytes payload ${key} changed total_size`);
    if (chunk.offset !== BigInt(pending.buffer.length)) {
      throw new SessionError(`bytes payload ${key} offset ${chunk.offset} does not match expected offset ${pending.buffer.length}`);
    }
    const body = Buffer.from(chunk.body ?? []);
    if (pending.buffer.length + body.length > totalSize) throw new SessionError(`bytes payload ${key} exceeds total_size`);
    pending.buffer = Buffer.concat([pending.buffer, body]);
    if ((chunk.flags & 1) === 0) return;
    if (pending.buffer.length !== totalSize) {
      throw new SessionError(`bytes payload ${key} ended at ${pending.buffer.length} bytes, expected ${totalSize}`);
    }
    this.bytesBuffers.delete(key);
    let sharing;
    try {
      sharing = parseSharingFrame(pending.buffer);
      assertSharingFrameVersion(sharing);
    } catch (error) {
      throw new SessionError(`invalid Nearby Sharing frame in bytes payload ${key}: ${error.message}`);
    }
    await this.processSharingFrame(sharing);
  }

  async processSharingFrame(frame) {
    if (frame.type === SharingFrameType.CANCEL) {
      this.emitEvent('transfer-cancelled');
      await this.close();
      return;
    }
    if (this.state === 'sent-connection-response') {
      if (frame.type !== SharingFrameType.PAIRED_KEY_ENCRYPTION || !frame.pairedKeyEncryption) {
        throw new SessionError(`expected PAIRED_KEY_ENCRYPTION sharing frame, got ${frame.type}`);
      }
      this.emitEvent('paired-key-encryption-received');
      await this.sendSharingFrame(encodeSharingPairedKeyResultSharingFrame({ status: PairedKeyResultStatus.UNABLE }));
      this.state = 'sent-paired-key-result';
      return;
    }
    if (this.state === 'sent-paired-key-result') {
      if (frame.type !== SharingFrameType.PAIRED_KEY_RESULT || !frame.pairedKeyResult) {
        throw new SessionError(`expected PAIRED_KEY_RESULT sharing frame, got ${frame.type}`);
      }
      this.emitEvent('paired-key-result-received', { status: frame.pairedKeyResult.status });
      this.state = 'received-paired-key-result';
      return;
    }
    if (this.state === 'received-paired-key-result') {
      if (frame.type !== SharingFrameType.INTRODUCTION || !frame.introduction) {
        throw new SessionError(`expected INTRODUCTION sharing frame, got ${frame.type}`);
      }
      await this.processIntroduction(frame.introduction);
      return;
    }
    this.emitEvent('ignored-sharing-frame', { sharingType: frame.type });
  }

  async processIntroduction(introduction) {
    const unsupportedCount = (introduction.wifiCredentialsCount ?? 0) + (introduction.appCount ?? 0) + (introduction.streamCount ?? 0);
    if (unsupportedCount > 0 || (introduction.files.length === 0 && introduction.texts.length === 0)) {
      await this.sendSharingFrame(encodeSharingResponseSharingFrame(SharingResponseStatus.UNSUPPORTED_ATTACHMENT_TYPE));
      this.emitEvent('transfer-rejected', { reason: 'unsupported-attachment-type' });
      await this.close();
      return;
    }
    let summary;
    try {
      summary = this.store.registerIntroduction({
        fileMetadata: introduction.files,
        textMetadata: introduction.texts,
      });
    } catch (error) {
      await this.sendSharingFrame(encodeSharingResponseSharingFrame(SharingResponseStatus.NOT_ENOUGH_SPACE));
      this.emitEvent('transfer-rejected', { reason: error.message });
      await this.close();
      return;
    }
    this.state = 'waiting-consent';
    const request = {
      sessionId: this.sessionId,
      pinCode: this.pinCode,
      remoteDevice: this.remoteDevice ? {
        deviceName: this.remoteDevice.deviceName,
        deviceType: this.remoteDevice.deviceType,
        visible: this.remoteDevice.visible,
      } : undefined,
      files: [...this.store.expectedFiles.values()].map(publicFile),
      texts: [...this.store.textPayloads.values()].map(publicText),
      totalBytes: summary.totalBytes,
    };
    this.emitEvent('transfer-request', request);
    this.consentTask = this.resolveConsent(request);
    this.consentTask.catch((error) => void this.fatal(error));
  }

  async resolveConsent(request) {
    let decision;
    let consentTimer;
    try {
      decision = await Promise.race([
        Promise.resolve(this.requestConsent ? this.requestConsent(request) : false),
        new Promise((_, reject) => {
          consentTimer = setTimeout(() => reject(new SessionError('consent timed out')), this.consentTimeoutMs);
        }),
      ]);
    } catch (error) {
      this.emitEvent('transfer-rejected', { reason: error.message });
      await this.sendSharingFrame(encodeSharingResponseSharingFrame(SharingResponseStatus.TIMED_OUT)).catch(() => {});
      await this.close();
      return;
    } finally {
      if (consentTimer) clearTimeout(consentTimer);
    }
    if (this.terminated) return;
    const accepted = decision === true || decision?.accepted === true;
    const status = accepted
      ? SharingResponseStatus.ACCEPT
      : (decision?.status ?? SharingResponseStatus.REJECT);
    if (accepted) this.store.acceptAll();
    else this.store.rejectAll();
    await this.sendSharingFrame(encodeSharingResponseSharingFrame(status));
    if (!accepted) {
      this.emitEvent('transfer-rejected', { reason: 'user-or-policy', status });
      await this.close();
      return;
    }
    this.state = 'receiving-files';
    this.emitEvent('transfer-accepted');
  }

  async closeWhenTransferComplete() {
    if (!this.store.isComplete() || this.terminated) return;
    this.state = 'completed';
    this.emitEvent('transfer-complete', {
      files: this.store.completedFiles.map((file) => ({ ...file, payloadId: file.payloadId.toString() })),
      texts: this.store.completedTexts.map((text) => ({ ...text, payloadId: text.payloadId.toString() })),
    });
    await this.sendEncryptedOfflineFrame(encodeDisconnectionOfflineFrame({ requestSafeToDisconnect: true }));
    await this.close();
  }

  async cleanupIncomplete() {
    if (this.cleanupStarted) return;
    this.cleanupStarted = true;
    const errors = await this.store.cleanupIncomplete();
    if (errors.length > 0) this.emitEvent('partial-cleanup-errors', { count: errors.length });
  }

  async close() {
    if (this.terminated) return;
    this.terminated = true;
    clearInterval(this.watchdog);
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    await this.cleanupIncomplete();
    try {
      this.socket.end();
    } catch {
      // already closed
    }
    setTimeout(() => {
      if (!this.socket.destroyed) this.socket.destroy();
    }, 250).unref();
  }

  async fatal(error) {
    if (this.terminated) return;
    const alertType = error instanceof Ukey2Error ? error.alertType : undefined;
    this.emitEvent('error', { message: error.message, errorName: error.name, alertType });
    if (!this.secureChannel && alertType && this.state !== 'initial') {
      try {
        await this.writePlainFrame(encodeUkey2Alert(alertType, error.message));
      } catch {
        // best effort
      }
    }
    await this.close();
  }
}
