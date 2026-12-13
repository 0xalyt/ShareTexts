import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export class TransferStoreError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TransferStoreError';
  }
}

const WINDOWS_RESERVED_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

export function sanitizeFileName(input, fallback = 'received-file') {
  let value = String(input ?? '').normalize('NFKC');
  value = [...value]
    .map((char) => {
      const code = char.codePointAt(0);
      if (code < 32 || code === 127) return '_';
      if ('/\\<>:"|?*'.includes(char)) return '_';
      return char;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  value = value.replace(/^[. _]+/, '').replace(/[. ]+$/, '');
  if (!value) value = fallback;
  const extension = path.extname(value);
  const stem = extension ? value.slice(0, -extension.length) : value;
  if (WINDOWS_RESERVED_NAMES.has(stem.toLowerCase())) value = `${value}_`;
  const limit = 120;
  while (Buffer.byteLength(value, 'utf8') > limit) {
    const ext = path.extname(value);
    const base = ext ? value.slice(0, -ext.length) : value;
    value = `${[...base].slice(0, Math.max(1, [...base].length - 1)).join('')}${ext}`;
  }
  return value;
}

export function normalizePayloadId(value, label = 'payload id') {
  try {
    return BigInt.asIntN(64, BigInt(value));
  } catch {
    throw new TransferStoreError(`${label} is not a valid int64`);
  }
}

function normalizeSize(value, label, maxBytes) {
  let size;
  try {
    size = BigInt(value);
  } catch {
    throw new TransferStoreError(`${label} is not a valid integer`);
  }
  if (size < 0n) throw new TransferStoreError(`${label} must be non-negative`);
  if (size > BigInt(maxBytes)) throw new TransferStoreError(`${label} exceeds the configured byte cap`);
  return Number(size);
}

export class TransferStore {
  constructor({
    stagingDir,
    maxFileBytes = 512 * 1024 * 1024,
    maxTotalBytes = 1024 * 1024 * 1024,
  }) {
    this.stagingDir = path.resolve(stagingDir);
    this.maxFileBytes = maxFileBytes;
    this.maxTotalBytes = maxTotalBytes;
    this.expectedFiles = new Map();
    this.activeFiles = new Map();
    this.completedFiles = [];
    this.textPayloads = new Map();
    this.completedTexts = [];
    this.accepted = false;
  }

  async init() {
    await fsp.mkdir(this.stagingDir, { recursive: true });
  }

  registerIntroduction({ fileMetadata = [], textMetadata = [] }) {
    if (this.expectedFiles.size || this.textPayloads.size) throw new TransferStoreError('transfer introduction was already registered');
    let total = 0;
    const seenPayloadIds = new Set();
    for (const input of fileMetadata) {
      const payloadId = normalizePayloadId(input.payloadId, 'file payload id');
      const key = payloadId.toString();
      if (seenPayloadIds.has(key)) throw new TransferStoreError(`duplicate payload id ${key}`);
      seenPayloadIds.add(key);
      const size = normalizeSize(input.size, `size of ${input.name}`, this.maxFileBytes);
      total += size;
      if (total > this.maxTotalBytes) throw new TransferStoreError('transfer exceeds total byte cap');
      const sanitizedName = sanitizeFileName(input.name, `received-file-${key}`);
      this.expectedFiles.set(key, {
        ...input,
        payloadId,
        size,
        sanitizedName,
        accepted: false,
      });
    }
    for (const input of textMetadata) {
      const payloadId = normalizePayloadId(input.payloadId, 'text payload id');
      const key = payloadId.toString();
      if (seenPayloadIds.has(key)) throw new TransferStoreError(`duplicate payload id ${key}`);
      seenPayloadIds.add(key);
      const size = normalizeSize(input.size, `size of text payload ${key}`, this.maxFileBytes);
      total += size;
      if (total > this.maxTotalBytes) throw new TransferStoreError('transfer exceeds total byte cap');
      this.textPayloads.set(key, {
        ...input,
        payloadId,
        size,
        accepted: false,
      });
    }
    return {
      files: [...this.expectedFiles.values()].map((meta) => ({ ...meta })),
      texts: [...this.textPayloads.values()].map((meta) => ({ ...meta })),
      totalBytes: total,
    };
  }

  acceptAll() {
    for (const meta of this.expectedFiles.values()) meta.accepted = true;
    for (const meta of this.textPayloads.values()) meta.accepted = true;
    this.accepted = true;
  }

  rejectAll() {
    this.accepted = false;
  }

  keyFor(payloadId) {
    return normalizePayloadId(payloadId).toString();
  }

  async ensureFileOpen(meta, key) {
    let active = this.activeFiles.get(key);
    if (active) return active;
    if (!meta.accepted) throw new TransferStoreError(`payload ${key} has not been accepted`);
    const tempName = `.sharetexts-${crypto.randomUUID()}.part`;
    const tempPath = path.join(this.stagingDir, tempName);
    const handle = await fsp.open(tempPath, 'wx');
    active = {
      meta,
      tempPath,
      handle,
      bytesReceived: 0,
      closed: false,
    };
    this.activeFiles.set(key, active);
    return active;
  }

  async writeFileChunk({ payloadId, offset, flags, body, declaredTotalSize }) {
    const key = this.keyFor(payloadId);
    const meta = this.expectedFiles.get(key);
    if (!meta) throw new TransferStoreError(`unknown file payload id ${key}`);
    if (!meta.accepted) throw new TransferStoreError(`file payload ${key} was written before consent`);
    const numericOffset = normalizeSize(offset, `file payload ${key} chunk offset`, this.maxTotalBytes);
    if (declaredTotalSize !== undefined && normalizeSize(declaredTotalSize, 'declared total size', this.maxFileBytes) !== meta.size) {
      throw new TransferStoreError(`file payload ${key} total size does not match introduction size ${meta.size}`);
    }
    const active = await this.ensureFileOpen(meta, key);
    if (numericOffset !== active.bytesReceived) {
      throw new TransferStoreError(`file payload ${key} offset ${numericOffset} does not match expected offset ${active.bytesReceived}`);
    }
    const bytes = Buffer.from(body ?? []);
    if (active.bytesReceived + bytes.length > meta.size) {
      throw new TransferStoreError(`file payload ${key} exceeds declared size ${meta.size}`);
    }
    if (bytes.length > 0) {
      await active.handle.write(bytes, 0, bytes.length, numericOffset);
      active.bytesReceived += bytes.length;
    }
    const isLast = (flags & 1) !== 0;
    if (!isLast) {
      return {
        type: 'progress',
        payloadId: meta.payloadId,
        bytesReceived: active.bytesReceived,
        totalBytes: meta.size,
      };
    }
    if (active.bytesReceived !== meta.size) {
      throw new TransferStoreError(`file payload ${key} ended at ${active.bytesReceived} bytes, expected ${meta.size}`);
    }
    await active.handle.close();
    active.closed = true;
    this.activeFiles.delete(key);
    const finalPath = await this.uniqueFinalPath(meta.sanitizedName);
    await fsp.rename(active.tempPath, finalPath);
    const completed = {
      type: 'file-complete',
      payloadId: meta.payloadId,
      name: meta.name,
      sanitizedName: path.basename(finalPath),
      mimeType: meta.mimeType,
      bytesReceived: meta.size,
      path: finalPath,
    };
    this.completedFiles.push(completed);
    return completed;
  }

  async writeBytesChunk({ payloadId, offset, flags, body, declaredTotalSize }) {
    const key = this.keyFor(payloadId);
    const meta = this.textPayloads.get(key);
    if (!meta) return null;
    if (!meta.accepted) throw new TransferStoreError(`text payload ${key} was written before consent`);
    const numericOffset = normalizeSize(offset, `text payload ${key} offset`, this.maxFileBytes);
    if (declaredTotalSize !== undefined && normalizeSize(declaredTotalSize, 'declared text size', this.maxFileBytes) !== meta.size) {
      throw new TransferStoreError(`text payload ${key} total size does not match introduction size ${meta.size}`);
    }
    if (!meta.buffer) meta.buffer = Buffer.alloc(0);
    if (numericOffset !== meta.buffer.length) throw new TransferStoreError(`text payload ${key} offset ${numericOffset} does not match expected offset ${meta.buffer.length}`);
    const bytes = Buffer.from(body ?? []);
    if (meta.buffer.length + bytes.length > meta.size) throw new TransferStoreError(`text payload ${key} exceeds declared size`);
    meta.buffer = Buffer.concat([meta.buffer, bytes]);
    if ((flags & 1) === 0) {
      return { type: 'text-progress', payloadId: meta.payloadId, bytesReceived: meta.buffer.length, totalBytes: meta.size };
    }
    if (meta.buffer.length !== meta.size) throw new TransferStoreError(`text payload ${key} ended at ${meta.buffer.length} bytes, expected ${meta.size}`);
    const completed = {
      type: 'text-complete',
      payloadId: meta.payloadId,
      textType: meta.type,
      textTitle: meta.textTitle,
      text: meta.buffer.toString('utf8'),
      bytesReceived: meta.size,
    };
    this.textPayloads.delete(key);
    this.completedTexts.push(completed);
    return completed;
  }

  async uniqueFinalPath(sanitizedName) {
    const ext = path.extname(sanitizedName);
    const stem = ext ? sanitizedName.slice(0, -ext.length) : sanitizedName;
    for (let index = 0; index < 10000; index += 1) {
      const suffix = index === 0 ? '' : ` (${index})`;
      const candidate = path.join(this.stagingDir, `${stem}${suffix}${ext}`);
      try {
        await fsp.access(candidate, fs.constants.F_OK);
      } catch {
        return candidate;
      }
    }
    throw new TransferStoreError(`cannot choose a unique output name for ${sanitizedName}`);
  }

  isComplete() {
    return this.activeFiles.size === 0
      && this.completedFiles.length === this.expectedFiles.size
      && this.textPayloads.size === 0;
  }

  async cleanupIncomplete() {
    const errors = [];
    for (const active of this.activeFiles.values()) {
      try {
        if (!active.closed) await active.handle.close();
      } catch (error) {
        errors.push(error);
      }
      try {
        await fsp.unlink(active.tempPath);
      } catch (error) {
        if (error?.code !== 'ENOENT') errors.push(error);
      }
    }
    this.activeFiles.clear();
    return errors;
  }
}
