import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import { randomBytes } from './crypto/hkdf.js';
import { QuickShareMdnsResponder, localIPv4Addresses } from './mdns/responder.js';
import {
  DeviceType,
  QUICK_SHARE_SERVICE_TYPE,
  base64UrlNoPad,
  buildEndpointInfo,
  buildMdnsInstanceName,
  defaultDeviceName,
  dnsSafeHostname,
  generateEndpointId,
  mdnsWireServiceType,
  osTypeForPlatform,
} from './protocol/identity.js';
import { QuickShareSession } from './protocol/session.js';

export class QuickShareReceiver extends EventEmitter {
  constructor({
    deviceName = defaultDeviceName(),
    deviceType = DeviceType.LAPTOP,
    host = '0.0.0.0',
    port = 0,
    stagingDir = path.resolve('received'),
    requestConsent,
    advertise = true,
    advertiseAddresses,
    mdnsAnnounceIntervalMs,
    maxFrameBytes,
    maxFileBytes,
    maxTotalBytes,
    handshakeTimeoutMs,
    idleTimeoutMs,
    consentTimeoutMs,
    maxSessions = 16,
  } = {}) {
    super();
    this.deviceName = deviceName;
    this.deviceType = deviceType;
    this.host = host;
    this.requestedPort = port;
    this.stagingDir = path.resolve(stagingDir);
    this.requestConsent = requestConsent;
    this.advertise = advertise;
    this.advertiseAddresses = advertiseAddresses;
    this.mdnsAnnounceIntervalMs = mdnsAnnounceIntervalMs;
    this.sessionOptions = {
      maxFrameBytes,
      maxFileBytes,
      maxTotalBytes,
      handshakeTimeoutMs,
      idleTimeoutMs,
      consentTimeoutMs,
    };
    this.server = null;
    this.mdns = null;
    this.sessions = new Set();
    this.maxSessions = maxSessions;
    this.endpointId = generateEndpointId();
    this.identity16 = randomBytes(16);
    this.endpointInfo = buildEndpointInfo({
      deviceName,
      deviceType,
      version: 0,
      visible: true,
      identity16: this.identity16,
    });
    this.endpointInfoBase64 = base64UrlNoPad(this.endpointInfo);
    this.instanceName = buildMdnsInstanceName(this.endpointId);
    this.hostName = `${dnsSafeHostname(os.hostname())}.local.`;
    this.port = null;
  }

  advertisementDescription() {
    return {
      serviceType: QUICK_SHARE_SERVICE_TYPE,
      wireServiceType: mdnsWireServiceType(QUICK_SHARE_SERVICE_TYPE),
      instanceName: this.instanceName,
      fullServiceName: `${this.instanceName}.${mdnsWireServiceType(QUICK_SHARE_SERVICE_TYPE)}`,
      hostName: this.hostName,
      port: this.port,
      endpointId: this.endpointId,
      txt: { n: this.endpointInfoBase64 },
      endpointInfoHex: this.endpointInfo.toString('hex'),
      deviceName: this.deviceName,
      deviceType: this.deviceType,
    };
  }

  async start() {
    if (this.server) throw new Error('receiver is already started');
    this.server = net.createServer((socket) => this.acceptSocket(socket));
    this.server.on('error', (error) => this.emit('error', error));
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      this.server.once('error', onError);
      this.server.listen(this.requestedPort, this.host, () => {
        this.server?.off('error', onError);
        resolve();
      });
    });
    this.port = this.server.address().port;

    if (this.advertise) {
      this.mdns = new QuickShareMdnsResponder({
        serviceType: QUICK_SHARE_SERVICE_TYPE,
        instanceName: this.instanceName,
        hostName: this.hostName,
        port: this.port,
        txtEntries: { n: this.endpointInfoBase64 },
        ipv4Addresses: this.advertiseAddresses ?? localIPv4Addresses(),
        announceIntervalMs: this.mdnsAnnounceIntervalMs ?? 120000,
      });
      await this.mdns.start();
    }
    this.emit('ready', this.advertisementDescription());
    return this.advertisementDescription();
  }

  acceptSocket(socket) {
    if (this.sessions.size >= this.maxSessions) {
      socket.destroy();
      return;
    }
    const session = new QuickShareSession(socket, {
      stagingDir: this.stagingDir,
      requestConsent: this.requestConsent,
      osType: osTypeForPlatform(),
      ...Object.fromEntries(Object.entries(this.sessionOptions).filter(([, value]) => value !== undefined)),
    });
    this.sessions.add(session);
    session.on('event', (event) => this.emit('event', event));
    socket.on('close', () => this.sessions.delete(session));
    session.start().catch((error) => {
      this.emit('event', { type: 'error', sessionId: session.sessionId, at: new Date().toISOString(), message: error.message });
      socket.destroy();
    });
  }

  async stop() {
    for (const session of [...this.sessions]) await session.close();
    if (this.mdns) await this.mdns.stop();
    this.mdns = null;
    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
  }
}
