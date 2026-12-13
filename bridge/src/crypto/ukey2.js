import crypto from 'node:crypto';

import {
  encodeGenericPublicKeyEcP256,
  encodeUkey2ClientFinished,
  encodeUkey2ClientInit,
  encodeUkey2Message,
  encodeUkey2ServerInit,
  parseGenericPublicKey,
  parseUkey2ClientFinished,
  parseUkey2ClientInit,
  parseUkey2Message,
  parseUkey2ServerInit,
  Ukey2AlertType,
  Ukey2HandshakeCipher,
  Ukey2MessageType,
} from '../proto/messages.js';
import { hkdfSha256, randomBytes, sha256, sha512, timingSafeEqualBytes } from './hkdf.js';

export const UKEY2_NEXT_PROTOCOL = 'AES_256_CBC-HMAC_SHA256';
const P256_COMPRESSED_COORDINATE_BYTES = 32;
const D2D_SALT = Buffer.from('82AA55A0D397F88346CA1CEE8D3909B95F13FA7DEB1D4AB38376B8256DA85510', 'hex');
const SECURE_MESSAGE_SALT = sha256(Buffer.from('SecureMessage', 'utf8'));

export class Ukey2Error extends Error {
  constructor(message, alertType = undefined) {
    super(message);
    this.name = 'Ukey2Error';
    this.alertType = alertType;
  }
}

export function encodeP256CoordinateSigned(coordinate32) {
  const bytes = Buffer.from(coordinate32);
  if (bytes.length !== P256_COMPRESSED_COORDINATE_BYTES) {
    throw new Ukey2Error(`P-256 coordinate must be 32 bytes, got ${bytes.length}`, Ukey2AlertType.BAD_PUBLIC_KEY);
  }
  // The schema stores a positive big-endian two's-complement integer. When the
  // high bit is set a leading zero is required to keep the value positive.
  if ((bytes[0] & 0x80) !== 0) return Buffer.concat([Buffer.from([0]), bytes]);
  // Canonical signed representation drops insignificant leading zero bytes.
  let first = 0;
  while (first < bytes.length - 1 && bytes[first] === 0 && (bytes[first + 1] & 0x80) === 0) first += 1;
  return bytes.subarray(first);
}

export function decodeP256CoordinateSigned(encoded) {
  let bytes = Buffer.from(encoded);
  if (bytes.length === 0 || bytes.length > 33) {
    throw new Ukey2Error(`invalid P-256 coordinate length ${bytes.length}`, Ukey2AlertType.BAD_PUBLIC_KEY);
  }
  // Accept the canonical positive two's-complement forms used by Google and
  // implementations that leave the raw fixed-width coordinate unchanged.
  while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.subarray(1);
  if (bytes.length > 32) {
    throw new Ukey2Error(`invalid P-256 coordinate length ${bytes.length}`, Ukey2AlertType.BAD_PUBLIC_KEY);
  }
  return Buffer.concat([Buffer.alloc(32 - bytes.length), bytes]);
}

export function generateP256KeyPair() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const publicKeyUncompressed = ecdh.getPublicKey(null, 'uncompressed');
  if (publicKeyUncompressed.length !== 65 || publicKeyUncompressed[0] !== 4) {
    throw new Ukey2Error('unexpected P-256 public key encoding', Ukey2AlertType.INTERNAL_ERROR);
  }
  const x = publicKeyUncompressed.subarray(1, 33);
  const y = publicKeyUncompressed.subarray(33, 65);
  return {
    ecdh,
    privateKey: ecdh.getPrivateKey(),
    publicKeyUncompressed,
    x,
    y,
    encodedPublicKey: encodeGenericPublicKeyEcP256(
      encodeP256CoordinateSigned(x),
      encodeP256CoordinateSigned(y),
    ),
  };
}

export function uncompressedP256FromGenericPublicKey(encoded) {
  const parsed = parseGenericPublicKey(encoded);
  const x = decodeP256CoordinateSigned(parsed.x);
  const y = decodeP256CoordinateSigned(parsed.y);
  return Buffer.concat([Buffer.from([4]), x, y]);
}

export function computeP256Secret(privateKey, peerPublicKeyUncompressed) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(privateKey));
  try {
    return ecdh.computeSecret(Buffer.from(peerPublicKeyUncompressed));
  } catch (error) {
    throw new Ukey2Error(`invalid peer P-256 public key: ${error.message}`, Ukey2AlertType.BAD_PUBLIC_KEY);
  }
}

export function deriveUkey2Secrets({ privateKey, peerEncodedPublicKey, clientInitRaw, serverInitRaw }) {
  const peerPublicKey = uncompressedP256FromGenericPublicKey(peerEncodedPublicKey);
  const ecdhSecret = computeP256Secret(privateKey, peerPublicKey);
  const derivedSecret = sha256(ecdhSecret);
  const transcript = Buffer.concat([Buffer.from(clientInitRaw), Buffer.from(serverInitRaw)]);
  const authString = hkdfSha256({
    ikm: derivedSecret,
    salt: Buffer.from('UKEY2 v1 auth', 'utf8'),
    info: transcript,
    length: 32,
  });
  const nextSecret = hkdfSha256({
    ikm: derivedSecret,
    salt: Buffer.from('UKEY2 v1 next', 'utf8'),
    info: transcript,
    length: 32,
  });

  const d2dClientKey = hkdfSha256({ ikm: nextSecret, salt: D2D_SALT, info: Buffer.from('client'), length: 32 });
  const d2dServerKey = hkdfSha256({ ikm: nextSecret, salt: D2D_SALT, info: Buffer.from('server'), length: 32 });

  const clientEncryptionKey = hkdfSha256({ ikm: d2dClientKey, salt: SECURE_MESSAGE_SALT, info: Buffer.from('ENC:2'), length: 32 });
  const clientHmacKey = hkdfSha256({ ikm: d2dClientKey, salt: SECURE_MESSAGE_SALT, info: Buffer.from('SIG:1'), length: 32 });
  const serverEncryptionKey = hkdfSha256({ ikm: d2dServerKey, salt: SECURE_MESSAGE_SALT, info: Buffer.from('ENC:2'), length: 32 });
  const serverHmacKey = hkdfSha256({ ikm: d2dServerKey, salt: SECURE_MESSAGE_SALT, info: Buffer.from('SIG:1'), length: 32 });

  return {
    authString,
    nextSecret,
    pinCode: pinCodeFromAuthKey(authString),
    d2dClientKey,
    d2dServerKey,
    clientEncryptionKey,
    clientHmacKey,
    serverEncryptionKey,
    serverHmacKey,
  };
}

export function pinCodeFromAuthKey(authKey) {
  const modulo = 9973;
  let hash = 0;
  let multiplier = 1;
  for (const unsigned of Buffer.from(authKey)) {
    const signed = unsigned < 128 ? unsigned : unsigned - 256;
    hash = (hash + signed * multiplier) % modulo;
    multiplier = (multiplier * 31) % modulo;
  }
  return String(Math.abs(hash)).padStart(4, '0');
}

function validateClientInit(raw) {
  let outer;
  try {
    outer = parseUkey2Message(raw);
  } catch (error) {
    throw new Ukey2Error(`cannot parse UKEY2 client init wrapper: ${error.message}`, Ukey2AlertType.BAD_MESSAGE);
  }
  if (outer.messageType !== Ukey2MessageType.CLIENT_INIT) {
    throw new Ukey2Error(`expected UKEY2 CLIENT_INIT, got ${outer.messageType}`, Ukey2AlertType.BAD_MESSAGE_TYPE);
  }
  let clientInit;
  try {
    clientInit = parseUkey2ClientInit(outer.messageData);
  } catch (error) {
    throw new Ukey2Error(`cannot parse UKEY2 client init data: ${error.message}`, Ukey2AlertType.BAD_MESSAGE_DATA);
  }
  if (clientInit.version !== 1) throw new Ukey2Error('unsupported UKEY2 version', Ukey2AlertType.BAD_VERSION);
  if (clientInit.random.length !== 32) throw new Ukey2Error('UKEY2 client random must be 32 bytes', Ukey2AlertType.BAD_RANDOM);
  if (clientInit.nextProtocol !== UKEY2_NEXT_PROTOCOL) {
    throw new Ukey2Error(`unsupported UKEY2 next protocol ${clientInit.nextProtocol}`, Ukey2AlertType.BAD_NEXT_PROTOCOL);
  }
  return clientInit;
}

export class Ukey2ServerHandshake {
  constructor(randomSource = randomBytes) {
    this.randomSource = randomSource;
    this.keyPair = null;
    this.clientInitRaw = null;
    this.serverInitRaw = null;
    this.clientCommitment = null;
    this.secrets = null;
  }

  receiveClientInit(raw) {
    const clientInit = validateClientInit(raw);
    const commitment = clientInit.cipherCommitments.find((entry) => entry.handshakeCipher === Ukey2HandshakeCipher.P256_SHA512);
    if (!commitment || commitment.commitment.length === 0) {
      throw new Ukey2Error('client offered no P256_SHA512 commitment', Ukey2AlertType.BAD_HANDSHAKE_CIPHER);
    }

    this.keyPair = generateP256KeyPair();
    this.clientCommitment = commitment.commitment;
    this.clientInitRaw = Buffer.from(raw);
    const serverInit = encodeUkey2ServerInit({
      version: 1,
      random: this.randomSource(32),
      handshakeCipher: Ukey2HandshakeCipher.P256_SHA512,
      publicKey: this.keyPair.encodedPublicKey,
    });
    this.serverInitRaw = encodeUkey2Message(Ukey2MessageType.SERVER_INIT, serverInit);
    return this.serverInitRaw;
  }

  receiveClientFinish(raw) {
    if (!this.keyPair || !this.clientInitRaw || !this.serverInitRaw || !this.clientCommitment) {
      throw new Ukey2Error('UKEY2 server handshake is not ready for client finish', Ukey2AlertType.INCORRECT_MESSAGE);
    }
    let outer;
    try {
      outer = parseUkey2Message(raw);
    } catch (error) {
      throw new Ukey2Error(`cannot parse UKEY2 client finish wrapper: ${error.message}`);
    }
    if (outer.messageType !== Ukey2MessageType.CLIENT_FINISH) {
      throw new Ukey2Error(`expected UKEY2 CLIENT_FINISH, got ${outer.messageType}`);
    }
    if (!timingSafeEqualBytes(sha512(raw), this.clientCommitment)) {
      throw new Ukey2Error('UKEY2 client finish commitment mismatch');
    }
    const clientFinish = parseUkey2ClientFinished(outer.messageData);
    this.secrets = deriveUkey2Secrets({
      privateKey: this.keyPair.privateKey,
      peerEncodedPublicKey: clientFinish.publicKey,
      clientInitRaw: this.clientInitRaw,
      serverInitRaw: this.serverInitRaw,
    });
    return this.secrets;
  }
}

export class Ukey2ClientHandshake {
  constructor(randomSource = randomBytes) {
    this.randomSource = randomSource;
    this.keyPair = generateP256KeyPair();
    this.clientFinishRaw = encodeUkey2Message(
      Ukey2MessageType.CLIENT_FINISH,
      encodeUkey2ClientFinished({ publicKey: this.keyPair.encodedPublicKey }),
    );
    this.clientInitRaw = null;
    this.serverInitRaw = null;
    this.secrets = null;
  }

  createClientInit() {
    const commitment = sha512(this.clientFinishRaw);
    const clientInit = encodeUkey2ClientInit({
      version: 1,
      random: this.randomSource(32),
      cipherCommitments: [{ handshakeCipher: Ukey2HandshakeCipher.P256_SHA512, commitment }],
      nextProtocol: UKEY2_NEXT_PROTOCOL,
    });
    this.clientInitRaw = encodeUkey2Message(Ukey2MessageType.CLIENT_INIT, clientInit);
    return this.clientInitRaw;
  }

  receiveServerInit(raw) {
    if (!this.clientInitRaw) throw new Ukey2Error('client init has not been created', Ukey2AlertType.INCORRECT_MESSAGE);
    let outer;
    try {
      outer = parseUkey2Message(raw);
    } catch (error) {
      throw new Ukey2Error(`cannot parse UKEY2 server init wrapper: ${error.message}`, Ukey2AlertType.BAD_MESSAGE);
    }
    if (outer.messageType === Ukey2MessageType.ALERT) {
      throw new Ukey2Error('peer sent a UKEY2 alert', Ukey2AlertType.BAD_MESSAGE_TYPE);
    }
    if (outer.messageType !== Ukey2MessageType.SERVER_INIT) {
      throw new Ukey2Error(`expected UKEY2 SERVER_INIT, got ${outer.messageType}`, Ukey2AlertType.BAD_MESSAGE_TYPE);
    }
    let serverInit;
    try {
      serverInit = parseUkey2ServerInit(outer.messageData);
    } catch (error) {
      throw new Ukey2Error(`cannot parse UKEY2 server init data: ${error.message}`, Ukey2AlertType.BAD_MESSAGE_DATA);
    }
    if (serverInit.version !== 1) throw new Ukey2Error('unsupported UKEY2 version', Ukey2AlertType.BAD_VERSION);
    if (serverInit.random.length !== 32) throw new Ukey2Error('UKEY2 server random must be 32 bytes', Ukey2AlertType.BAD_RANDOM);
    if (serverInit.handshakeCipher !== Ukey2HandshakeCipher.P256_SHA512) {
      throw new Ukey2Error('server selected unsupported UKEY2 cipher', Ukey2AlertType.BAD_HANDSHAKE_CIPHER);
    }
    this.serverInitRaw = Buffer.from(raw);
    this.secrets = deriveUkey2Secrets({
      privateKey: this.keyPair.privateKey,
      peerEncodedPublicKey: serverInit.publicKey,
      clientInitRaw: this.clientInitRaw,
      serverInitRaw: this.serverInitRaw,
    });
    return {
      clientFinishRaw: this.clientFinishRaw,
      secrets: this.secrets,
    };
  }
}
