import { EventEmitter } from 'node:events';

import { QuickShareReceiver } from '../receiver.js';
import { QuickShareControlServer } from './server.js';

class ConsentBroker {
  constructor() {
    this.pending = new Map();
  }

  requestConsent(request) {
    if (!request?.sessionId) return Promise.resolve(false);
    this.cancel(request.sessionId);
    return new Promise((resolve) => {
      this.pending.set(request.sessionId, { request, resolve });
    });
  }

  decide(sessionId, accepted) {
    const pending = this.pending.get(sessionId);
    if (!pending) return false;
    this.pending.delete(sessionId);
    pending.resolve({ accepted: accepted === true });
    return true;
  }

  cancel(sessionId) {
    const pending = this.pending.get(sessionId);
    if (!pending) return false;
    this.pending.delete(sessionId);
    pending.resolve({ accepted: false, cancelled: true });
    return true;
  }
}

function withoutLocalPaths(value) {
  if (Array.isArray(value)) return value.map(withoutLocalPaths);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'path' || key === 'tempPath') continue;
    out[key] = withoutLocalPaths(item);
  }
  return out;
}

function transferSnapshot(transfer) {
  return withoutLocalPaths(transfer);
}

const CLOSED_STATES = new Set(['completed', 'rejected', 'error', 'disconnected', 'cancelled']);

export class QuickShareBridgeRuntime extends EventEmitter {
  constructor({ deviceName, receiver = {}, control = {} } = {}) {
    super();
    this.deviceName = deviceName;
    this.receiverOptions = { ...receiver };
    this.controlServer = new QuickShareControlServer(this, control);
    this.consent = new ConsentBroker();
    this.sessions = new Map();
    this.receiver = null;
    this.receiverPort = 0;
    this.controlPort = 0;
    this.visible = false;
    this.visibilityTask = Promise.resolve();
    this.eventSeq = 0;
    this.eventLog = [];
    this.progressEventAt = new Map();
  }

  emitRuntimeEvent(event) {
    const stamped = { ...withoutLocalPaths(event), seq: ++this.eventSeq };
    this.eventLog.push(stamped);
    if (this.eventLog.length > 100) this.eventLog.splice(0, this.eventLog.length - 100);
    this.emit('event', stamped);
  }

  eventAfter(seq) {
    return this.eventLog.find((event) => event.seq > seq) ?? null;
  }

  makeReceiver() {
    const receiver = new QuickShareReceiver({
      ...this.receiverOptions,
      deviceName: this.deviceName ?? this.receiverOptions.deviceName,
      requestConsent: (request) => this.consent.requestConsent(request),
    });
    receiver.on('event', (event) => this.recordEvent(event));
    receiver.on('ready', (advertisement) => {
      this.emitRuntimeEvent({
        type: 'receiver-ready',
        at: new Date().toISOString(),
        advertisement,
      });
    });
    receiver.on('error', (error) => {
      this.emitRuntimeEvent({
        type: 'receiver-error',
        at: new Date().toISOString(),
        message: error?.message ?? 'receiver error',
      });
    });
    return receiver;
  }

  async start() {
    if (this.visible) return;
    try {
      await this.setVisibleNow(true);
      await this.controlServer.start();
      this.controlPort = this.controlServer.port;
    } catch (error) {
      await this.setVisibleNow(false).catch(() => {});
      throw error;
    }
  }

  async stop() {
    await this.controlServer.stop().catch(() => {});
    this.controlPort = 0;
    await this.setVisibleNow(false).catch(() => {});
    for (const sessionId of this.consent.pending.keys()) this.consent.cancel(sessionId);
  }

  async setVisibleNow(visible) {
    if (visible === this.visible) return;
    if (!visible) {
      const receiver = this.receiver;
      this.receiver = null;
      this.visible = false;
      this.receiverPort = 0;
      if (receiver) await receiver.stop();
      this.cancelActiveSessions('receiver-hidden');
    } else {
      const receiver = this.makeReceiver();
      await receiver.start();
      this.receiver = receiver;
      this.receiverPort = receiver.port;
      this.visible = true;
    }
    this.emitRuntimeEvent({
      type: 'visibility-changed',
      at: new Date().toISOString(),
      visible: this.visible,
      receiverPort: this.receiverPort,
    });
  }

  setVisible(visible) {
    const task = this.visibilityTask.then(() => this.setVisibleNow(visible === true));
    this.visibilityTask = task.catch(() => {});
    return task;
  }

  cancelActiveSessions(reason) {
    const at = new Date().toISOString();
    for (const transfer of this.sessions.values()) {
      if (CLOSED_STATES.has(transfer.state)) continue;
      transfer.state = 'cancelled';
      transfer.reason = reason;
      transfer.updatedAt = at;
      this.consent.cancel(transfer.sessionId);
      this.clearProgressEvents(transfer.sessionId);
      this.emitRuntimeEvent({
        type: 'transfer-cancelled',
        sessionId: transfer.sessionId,
        at,
        reason,
      });
    }
  }

  ensureTransfer(sessionId) {
    if (!sessionId) return null;
    let transfer = this.sessions.get(sessionId);
    if (!transfer) {
      transfer = {
        sessionId,
        state: 'connecting',
        pinCode: undefined,
        remoteDevice: undefined,
        files: [],
        texts: [],
        totalBytes: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      this.sessions.set(sessionId, transfer);
    }
    return transfer;
  }

  updatePayload(list, payloadId, patch) {
    const key = String(payloadId);
    const index = list.findIndex((item) => String(item.payloadId) === key);
    if (index === -1) list.push({ payloadId: key, ...patch });
    else list[index] = { ...list[index], ...patch, payloadId: key };
  }


  shouldEmitProgress(event) {
    const total = Number(event.totalBytes ?? 0);
    const received = Number(event.bytesReceived ?? 0);
    if (total > 0 && received >= total) return true;
    const key = `${event.sessionId}:${event.payloadId}`;
    const now = Date.now();
    const previous = this.progressEventAt.get(key) ?? 0;
    if (now - previous < 120) return false;
    this.progressEventAt.set(key, now);
    return true;
  }

  clearProgressEvents(sessionId) {
    for (const key of this.progressEventAt.keys()) {
      if (key.startsWith(`${sessionId}:`)) this.progressEventAt.delete(key);
    }
  }

  recordEvent(event) {
    const transfer = this.ensureTransfer(event.sessionId);
    if (transfer) {
      transfer.updatedAt = event.at;
      if (event.pinCode) transfer.pinCode = event.pinCode;
      switch (event.type) {
        case 'connection-open':
          transfer.state = 'connected';
          transfer.remoteAddress = event.remoteAddress;
          break;
        case 'connection-request':
          transfer.state = 'securing';
          transfer.remoteDevice = event.remoteDevice;
          break;
        case 'ukey2-key-exchange-complete':
          transfer.state = 'secured';
          break;
        case 'transfer-request':
          transfer.state = 'waiting-consent';
          transfer.remoteDevice = event.remoteDevice ?? transfer.remoteDevice;
          transfer.files = (event.files ?? []).map((file) => ({ ...file, bytesReceived: 0 }));
          transfer.texts = (event.texts ?? []).map((text) => ({ ...text, bytesReceived: 0 }));
          transfer.totalBytes = event.totalBytes ?? 0;
          transfer.requestedAt = event.at;
          break;
        case 'transfer-accepted':
          transfer.state = 'receiving';
          break;
        case 'file-progress':
          transfer.state = 'receiving';
          this.updatePayload(transfer.files, event.payloadId, {
            bytesReceived: event.bytesReceived,
            totalBytes: event.totalBytes,
          });
          break;
        case 'file-complete':
          this.updatePayload(transfer.files, event.payloadId, {
            name: event.name,
            sanitizedName: event.sanitizedName,
            mimeType: event.mimeType,
            bytesReceived: event.bytesReceived,
            path: event.path,
            complete: true,
          });
          break;
        case 'text-complete':
          this.updatePayload(transfer.texts, event.payloadId, {
            textType: event.textType,
            textTitle: event.textTitle,
            text: event.text,
            bytesReceived: event.bytesReceived,
            complete: true,
          });
          break;
        case 'transfer-complete':
          transfer.state = 'completed';
          transfer.completedAt = event.at;
          transfer.files = (event.files ?? transfer.files).map((file) => ({ ...file, complete: true }));
          transfer.texts = (event.texts ?? transfer.texts).map((text) => ({ ...text, complete: true }));
          break;
        case 'transfer-rejected':
          transfer.state = 'rejected';
          transfer.reason = event.reason;
          transfer.status = event.status;
          break;
        case 'transfer-cancelled':
          if (!CLOSED_STATES.has(transfer.state)) transfer.state = 'cancelled';
          break;
        case 'peer-disconnected':
          if (!CLOSED_STATES.has(transfer.state)) transfer.state = 'disconnected';
          break;
        case 'error':
          if (!CLOSED_STATES.has(transfer.state)) {
            transfer.state = 'error';
            transfer.error = event.message;
          }
          break;
        default:
          break;
      }
      if (['transfer-accepted', 'transfer-rejected', 'transfer-complete', 'transfer-cancelled', 'peer-disconnected', 'error'].includes(event.type)) {
        this.consent.cancel(event.sessionId);
      }
      if (['transfer-rejected', 'transfer-complete', 'transfer-cancelled', 'peer-disconnected', 'error'].includes(event.type)) {
        this.clearProgressEvents(event.sessionId);
      }
      this.pruneSessions();
    }
    if (event.type !== 'file-progress' || this.shouldEmitProgress(event)) this.emitRuntimeEvent(event);
  }

  pruneSessions() {
    const closed = [...this.sessions.values()]
      .filter((transfer) => CLOSED_STATES.has(transfer.state))
      .sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)));
    while (this.sessions.size > 20 && closed.length) {
      const oldest = closed.shift();
      this.sessions.delete(oldest.sessionId);
    }
  }

  decideConsent(sessionId, accepted) {
    return this.consent.decide(sessionId, accepted);
  }

  completedFile(sessionId, payloadId) {
    const transfer = this.sessions.get(sessionId);
    const file = transfer?.files.find((candidate) => String(candidate.payloadId) === String(payloadId));
    if (!file?.complete || !file.path) return null;
    return {
      path: file.path,
      name: file.sanitizedName || file.name || 'received-file',
      mimeType: file.mimeType || 'application/octet-stream',
      size: file.bytesReceived ?? file.size,
    };
  }

  snapshot() {
    const pending = [];
    const recent = [];
    for (const transfer of this.sessions.values()) {
      const snapshot = transferSnapshot(transfer);
      if (transfer.state === 'waiting-consent') pending.push(snapshot);
      else recent.push(snapshot);
    }
    recent.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return {
      ok: true,
      name: 'sharetexts-quickshare-bridge',
      apiVersion: 1,
      deviceName: this.receiver?.deviceName ?? this.deviceName,
      visible: this.visible,
      receiver: { host: this.receiver?.host ?? this.receiverOptions.host ?? '0.0.0.0', port: this.receiverPort },
      pendingCount: pending.length,
      pending,
      recent: recent.slice(0, 20),
      eventSeq: this.eventSeq,
    };
  }
}
