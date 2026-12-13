import dgram from 'node:dgram';
import os from 'node:os';

import { mdnsWireServiceType } from '../protocol/identity.js';
import {
  buildQuickShareAdvertisementRecords,
  DnsType,
  encodeDnsQuery,
  encodeDnsResponse,
  MDNS_IPV4_GROUP,
  MDNS_PORT,
  normalizeDnsName,
  parseDnsMessage,
  parseTxtRdata,
  readDnsName,
} from './packet.js';

export function localIPv4Addresses({ includeLoopback = false } = {}) {
  const result = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      const family = entry.family === 'IPv4' || entry.family === 4;
      if (!family) continue;
      if (!includeLoopback && entry.internal) continue;
      result.push(entry.address);
    }
  }
  return [...new Set(result)];
}

function relevantQuestion(question, serviceType, fullInstance, hostName) {
  const qname = normalizeDnsName(question.name).toLowerCase();
  if (![DnsType.PTR, DnsType.SRV, DnsType.TXT, DnsType.A, DnsType.AAAA, DnsType.ANY].includes(question.type)) return false;
  return qname === serviceType.toLowerCase() || qname === fullInstance.toLowerCase() || qname === hostName.toLowerCase();
}

function splitResponse(records, question, serviceType, fullInstance, hostName) {
  const qname = normalizeDnsName(question.name).toLowerCase();
  const serviceKey = serviceType.toLowerCase();
  const instanceKey = fullInstance.toLowerCase();
  const hostKey = hostName.toLowerCase();
  const qtype = question.type;
  const wantAny = qtype === DnsType.ANY;
  const answerPredicate = (record) => {
    const recordName = record.name.toLowerCase();
    if (qname === serviceKey) return record.type === DnsType.PTR && recordName === serviceKey;
    if (qname === instanceKey) {
      if (wantAny) return recordName === instanceKey;
      return recordName === instanceKey && record.type === qtype;
    }
    if (qname === hostKey) {
      if (wantAny) return recordName === hostKey;
      return recordName === hostKey && record.type === qtype;
    }
    return false;
  };
  const answers = records.filter(answerPredicate);
  const answersSet = new Set(answers);
  const additionals = records.filter((record) => !answersSet.has(record));
  return { answers, additionals };
}

export class QuickShareMdnsResponder {
  constructor({
    serviceType,
    instanceName,
    hostName,
    port,
    txtEntries,
    ipv4Addresses,
    ipv6Addresses = [],
    announceIntervalMs = 120000,
  }) {
    this.serviceType = normalizeDnsName(mdnsWireServiceType(serviceType));
    this.instanceName = instanceName;
    this.fullInstance = `${instanceName}.${this.serviceType}`;
    this.hostName = normalizeDnsName(hostName);
    this.port = port;
    this.txtEntries = txtEntries;
    this.ipv4Addresses = ipv4Addresses ?? localIPv4Addresses();
    if (this.ipv4Addresses.length === 0) this.ipv4Addresses = ['127.0.0.1'];
    this.ipv6Addresses = ipv6Addresses;
    this.announceIntervalMs = announceIntervalMs;
    this.socket = null;
    this.announceTimer = null;
    this.started = false;
  }

  records({ goodbye = false } = {}) {
    const ttl = goodbye ? 0 : 120;
    return buildQuickShareAdvertisementRecords({
      serviceType: this.serviceType,
      instanceName: this.instanceName,
      hostName: this.hostName,
      port: this.port,
      txtEntries: this.txtEntries,
      ipv4Addresses: this.ipv4Addresses,
      ipv6Addresses: this.ipv6Addresses,
      ptrTtl: goodbye ? 0 : 4500,
      ttl,
    });
  }

  encodeAnnouncement({ goodbye = false } = {}) {
    return encodeDnsResponse({ records: this.records({ goodbye }) });
  }

  async start() {
    if (this.started) return;
    this.socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.socket.on('error', () => {});
    this.socket.on('message', (message, rinfo) => this.onMessage(message, rinfo));
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      this.socket.once('error', onError);
      this.socket.bind(MDNS_PORT, () => {
        this.socket?.off('error', onError);
        resolve();
      });
    });
    this.socket.setMulticastLoopback(true);
    try {
      this.socket.addMembership(MDNS_IPV4_GROUP);
    } catch {
      // Some platforms require a concrete interface; the per-interface loop below covers that case.
    }
    for (const address of this.ipv4Addresses) {
      if (address === '127.0.0.1') continue;
      try {
        this.socket.addMembership(MDNS_IPV4_GROUP, address);
      } catch {
        // Virtual/disconnected interfaces frequently reject membership. mDNS only needs one viable interface.
      }
    }
    this.started = true;
    await this.announce();
    if (this.announceIntervalMs > 0) {
      this.announceTimer = setInterval(() => {
        this.announce().catch(() => {});
      }, this.announceIntervalMs);
      this.announceTimer.unref();
    }
  }

  async announce(options = {}) {
    if (!this.socket || !this.started) return;
    await this.send(this.encodeAnnouncement(options), MDNS_PORT, MDNS_IPV4_GROUP);
  }

  async send(packet, port, address) {
    if (!this.socket) return;
    await new Promise((resolve, reject) => {
      this.socket.send(packet, port, address, (error) => (error ? reject(error) : resolve()));
    });
  }

  async onMessage(message, rinfo) {
    if (!this.started) return;
    let parsed;
    try {
      parsed = parseDnsMessage(message);
    } catch {
      return;
    }
    if (parsed.isResponse || parsed.questions.length === 0) return;
    const allRecords = this.records();
    const matching = parsed.questions.filter((question) => relevantQuestion(question, this.serviceType, this.fullInstance, this.hostName));
    if (matching.length === 0) return;

    for (const question of matching) {
      const { answers, additionals } = splitResponse(allRecords, question, this.serviceType, this.fullInstance, this.hostName);
      if (answers.length === 0) continue;
      const response = encodeDnsResponse({ records: answers, additionals });
      try {
        if (question.unicastResponse && rinfo.port !== MDNS_PORT) {
          await this.send(response, rinfo.port, rinfo.address);
        } else {
          await this.send(response, MDNS_PORT, MDNS_IPV4_GROUP);
        }
      } catch {
        // A transient interface failure must not terminate the receiver.
      }
    }
  }

  async stop() {
    if (!this.started) return;
    if (this.announceTimer) clearInterval(this.announceTimer);
    this.announceTimer = null;
    try {
      await this.announce({ goodbye: true });
    } catch {
      // Best effort only.
    }
    this.started = false;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      await new Promise((resolve) => {
        try {
          socket.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
  }
}

export function extractQuickShareService(packet) {
  const parsed = parseDnsMessage(packet);
  const records = [...parsed.answers, ...parsed.authorities, ...parsed.additionals];
  const ptr = records.find((record) => record.type === DnsType.PTR);
  const txt = records.find((record) => record.type === DnsType.TXT);
  const srv = records.find((record) => record.type === DnsType.SRV);
  const addresses = [];
  for (const record of records) {
    if (record.type === DnsType.A && record.rdata.length === 4) addresses.push([...record.rdata].join('.'));
    if (record.type === DnsType.AAAA && record.rdata.length === 16) {
      const groups = [];
      for (let i = 0; i < 16; i += 2) groups.push(record.rdata.readUInt16BE(i).toString(16));
      addresses.push(groups.join(':'));
    }
  }
  if (!ptr && !srv && !txt) return null;
  let instance = null;
  if (ptr) {
    try {
      instance = readDnsName(packet, ptr.rdataOffset).name;
    } catch {
      instance = null;
    }
  }
  const txtEntries = txt ? parseTxtRdata(txt.rdata) : [];
  return {
    instance,
    txt: Object.fromEntries(txtEntries.map((entry) => [entry.key, entry.value?.toString('utf8') ?? null])),
    port: srv && srv.rdata.length >= 6 ? srv.rdata.readUInt16BE(4) : undefined,
    addresses,
    rawRecords: records,
  };
}

export async function browseQuickShareOnce({ serviceType, timeoutMs = 3000 } = {}) {
  const normalizedType = normalizeDnsName(mdnsWireServiceType(serviceType));
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const matches = [];
  const promise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(matches);
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // already closed
      }
    };
    socket.on('error', (error) => {
      cleanup();
      reject(error);
    });
    socket.on('message', (message) => {
      try {
        const service = extractQuickShareService(message);
        if (service?.txt?.n) matches.push(service);
      } catch {
        // Ignore unrelated multicast DNS traffic.
      }
    });
    socket.bind(0, () => {
      const query = encodeDnsQuery({
        questions: [{ name: normalizedType, type: DnsType.PTR, unicastResponse: true }],
      });
      socket.send(query, MDNS_PORT, MDNS_IPV4_GROUP, (error) => {
        if (error) {
          cleanup();
          reject(error);
        }
      });
    });
  });
  return promise;
}
