import crypto from 'node:crypto';

import {
  encodeDeviceToDeviceMessage,
  encodeGcmMetadata,
  encodeHeaderAndBody,
  encodeSecureHeader,
  encodeSecureMessage,
  EncScheme,
  GcmType,
  parseDeviceToDeviceMessage,
  parseGcmMetadata,
  parseHeaderAndBody,
  parseSecureMessage,
  SigScheme,
} from '../proto/messages.js';
import { hmacSha256, randomBytes, timingSafeEqualBytes } from './hkdf.js';

export class SecureChannelError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SecureChannelError';
  }
}

export class SecureChannel {
  constructor({ role, secrets }) {
    if (role !== 'server' && role !== 'client') throw new Error(`unknown secure channel role ${role}`);
    this.role = role;
    if (role === 'server') {
      this.decryptKey = secrets.clientEncryptionKey;
      this.recvHmacKey = secrets.clientHmacKey;
      this.encryptKey = secrets.serverEncryptionKey;
      this.sendHmacKey = secrets.serverHmacKey;
    } else {
      this.decryptKey = secrets.serverEncryptionKey;
      this.recvHmacKey = secrets.serverHmacKey;
      this.encryptKey = secrets.clientEncryptionKey;
      this.sendHmacKey = secrets.clientHmacKey;
    }
    this.sendSequence = 0;
    this.receiveSequence = 0;
  }

  encryptMessage(offlineFrameBytes) {
    this.sendSequence += 1;
    const d2d = encodeDeviceToDeviceMessage({
      message: offlineFrameBytes,
      sequenceNumber: this.sendSequence,
    });
    const iv = randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', this.encryptKey, iv);
    const encrypted = Buffer.concat([cipher.update(d2d), cipher.final()]);
    const publicMetadata = encodeGcmMetadata({ type: GcmType.DEVICE_TO_DEVICE_MESSAGE, version: 1 });
    const header = encodeSecureHeader({
      signatureScheme: SigScheme.HMAC_SHA256,
      encryptionScheme: EncScheme.AES_256_CBC,
      iv,
      publicMetadata,
    });
    const headerAndBody = encodeHeaderAndBody({ header, body: encrypted });
    const signature = hmacSha256(this.sendHmacKey, headerAndBody);
    return encodeSecureMessage({ headerAndBody, signature });
  }

  decryptMessage(secureMessageBytes) {
    let secureMessage;
    try {
      secureMessage = parseSecureMessage(secureMessageBytes);
    } catch (error) {
      throw new SecureChannelError(`cannot parse SecureMessage: ${error.message}`);
    }
    const expectedMac = hmacSha256(this.recvHmacKey, secureMessage.headerAndBody);
    if (!timingSafeEqualBytes(expectedMac, secureMessage.signature)) {
      throw new SecureChannelError('SecureMessage HMAC verification failed');
    }

    let headerAndBody;
    let plaintext;
    try {
      headerAndBody = parseHeaderAndBody(secureMessage.headerAndBody);
      if (headerAndBody.header.signatureScheme !== SigScheme.HMAC_SHA256) {
        throw new SecureChannelError(`unsupported signature scheme ${headerAndBody.header.signatureScheme}`);
      }
      if (headerAndBody.header.encryptionScheme !== EncScheme.AES_256_CBC) {
        throw new SecureChannelError(`unsupported encryption scheme ${headerAndBody.header.encryptionScheme}`);
      }
      if (!headerAndBody.header.iv || headerAndBody.header.iv.length !== 16) {
        throw new SecureChannelError('SecureMessage AES-CBC IV missing or invalid');
      }
      if (!headerAndBody.header.publicMetadata) throw new SecureChannelError('SecureMessage public metadata missing');
      const metadata = parseGcmMetadata(headerAndBody.header.publicMetadata);
      if (metadata.type !== GcmType.DEVICE_TO_DEVICE_MESSAGE || metadata.version !== 1) {
        throw new SecureChannelError(`unsupported SecureGCM metadata type=${metadata.type} version=${metadata.version}`);
      }
      const decipher = crypto.createDecipheriv('aes-256-cbc', this.decryptKey, headerAndBody.header.iv);
      plaintext = Buffer.concat([decipher.update(headerAndBody.body), decipher.final()]);
    } catch (error) {
      if (error instanceof SecureChannelError) throw error;
      throw new SecureChannelError(`cannot decrypt SecureMessage: ${error.message}`);
    }

    let d2d;
    try {
      d2d = parseDeviceToDeviceMessage(plaintext);
    } catch (error) {
      throw new SecureChannelError(`cannot parse DeviceToDeviceMessage: ${error.message}`);
    }
    this.receiveSequence += 1;
    if (d2d.sequenceNumber !== this.receiveSequence) {
      throw new SecureChannelError(`DeviceToDeviceMessage sequence mismatch: expected ${this.receiveSequence}, got ${d2d.sequenceNumber}`);
    }
    return Buffer.from(d2d.message);
  }
}
