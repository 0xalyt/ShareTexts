// Minimal protocol-buffer wire implementation for the small proto2 message set
// used by Nearby Connections / Quick Share. No generated code, no dependency.

export const WireType = Object.freeze({
  VARINT: 0,
  FIXED64: 1,
  LENGTH_DELIMITED: 2,
  FIXED32: 5,
});

const textDecoder = new TextDecoder('utf-8', { fatal: true });
const textEncoder = new TextEncoder();

export class ProtoError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProtoError';
  }
}

export function encodeVarint(value) {
  let v = BigInt(value);
  if (v < 0n) v = BigInt.asUintN(64, v);
  const out = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) byte |= 0x80;
    out.push(byte);
  } while (v !== 0n);
  return Buffer.from(out);
}

export function decodeVarint(buffer, offset = 0) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  for (let i = 0; i < 10; i += 1) {
    if (pos >= buffer.length) throw new ProtoError(`truncated varint at offset ${offset}`);
    const byte = buffer[pos];
    pos += 1;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, offset: pos };
    }
    shift += 7n;
  }
  throw new ProtoError(`varint longer than 10 bytes at offset ${offset}`);
}

export function encodeKey(fieldNumber, wireType) {
  if (!Number.isInteger(fieldNumber) || fieldNumber <= 0 || fieldNumber > 0x1fffffff) {
    throw new ProtoError(`invalid protobuf field number ${fieldNumber}`);
  }
  return encodeVarint((BigInt(fieldNumber) << 3n) | BigInt(wireType));
}

export function fieldVarint(fieldNumber, value) {
  return Buffer.concat([encodeKey(fieldNumber, WireType.VARINT), encodeVarint(value)]);
}

export function fieldInt64(fieldNumber, value) {
  return fieldVarint(fieldNumber, BigInt(value));
}

export function fieldBool(fieldNumber, value) {
  return fieldVarint(fieldNumber, value ? 1 : 0);
}

export function fieldBytes(fieldNumber, value) {
  const bytes = Buffer.from(value ?? []);
  return Buffer.concat([
    encodeKey(fieldNumber, WireType.LENGTH_DELIMITED),
    encodeVarint(bytes.length),
    bytes,
  ]);
}

export function fieldString(fieldNumber, value) {
  return fieldBytes(fieldNumber, textEncoder.encode(String(value)));
}

export function fieldMessage(fieldNumber, encodedMessage) {
  return fieldBytes(fieldNumber, encodedMessage);
}

export function fieldFixed32(fieldNumber, value) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(Number(value) >>> 0, 0);
  return Buffer.concat([encodeKey(fieldNumber, WireType.FIXED32), b]);
}

export function fieldFixed64(fieldNumber, value) {
  const b = Buffer.allocUnsafe(8);
  b.writeBigUInt64LE(BigInt.asUintN(64, BigInt(value)), 0);
  return Buffer.concat([encodeKey(fieldNumber, WireType.FIXED64), b]);
}

export function concatFields(parts) {
  return Buffer.concat(parts.filter((part) => part && part.length !== 0));
}

export function parseMessage(buffer, offset = 0, end = buffer.length) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
  if (offset < 0 || end > buffer.length || offset > end) {
    throw new ProtoError('invalid protobuf parse bounds');
  }
  const fields = [];
  let pos = offset;
  while (pos < end) {
    const key = decodeVarint(buffer, pos);
    pos = key.offset;
    const fieldNumber = Number(key.value >> 3n);
    const wireType = Number(key.value & 7n);
    if (fieldNumber === 0) throw new ProtoError('protobuf field number zero');
    let value;
    switch (wireType) {
      case WireType.VARINT: {
        const decoded = decodeVarint(buffer, pos);
        value = decoded.value;
        pos = decoded.offset;
        break;
      }
      case WireType.FIXED64: {
        if (pos + 8 > end) throw new ProtoError(`truncated fixed64 field ${fieldNumber}`);
        value = buffer.readBigUInt64LE(pos);
        pos += 8;
        break;
      }
      case WireType.LENGTH_DELIMITED: {
        const len = decodeVarint(buffer, pos);
        pos = len.offset;
        if (len.value > BigInt(end - pos)) {
          throw new ProtoError(`truncated length-delimited field ${fieldNumber}`);
        }
        const byteLength = Number(len.value);
        value = buffer.subarray(pos, pos + byteLength);
        pos += byteLength;
        break;
      }
      case WireType.FIXED32: {
        if (pos + 4 > end) throw new ProtoError(`truncated fixed32 field ${fieldNumber}`);
        value = BigInt(buffer.readUInt32LE(pos));
        pos += 4;
        break;
      }
      default:
        throw new ProtoError(`unsupported protobuf wire type ${wireType} for field ${fieldNumber}`);
    }
    if (pos > end) throw new ProtoError(`field ${fieldNumber} overruns message`);
    fields.push({ fieldNumber, wireType, value });
  }
  return fields;
}

function signedBigInt(value, bits) {
  return BigInt.asIntN(bits, BigInt(value));
}

export class ProtoReader {
  constructor(buffer) {
    this.buffer = Buffer.from(buffer);
    this.fields = parseMessage(this.buffer);
    this.byField = new Map();
    for (const field of this.fields) {
      if (!this.byField.has(field.fieldNumber)) this.byField.set(field.fieldNumber, []);
      this.byField.get(field.fieldNumber).push(field);
    }
  }

  entries(fieldNumber) {
    return this.byField.get(fieldNumber) ?? [];
  }

  has(fieldNumber) {
    return this.entries(fieldNumber).length > 0;
  }

  one(fieldNumber, expectedWireType, required = false, label = `field ${fieldNumber}`) {
    const entries = this.entries(fieldNumber);
    if (entries.length === 0) {
      if (required) throw new ProtoError(`missing required ${label}`);
      return undefined;
    }
    const field = entries[entries.length - 1];
    if (field.wireType !== expectedWireType) {
      throw new ProtoError(`${label} has wire type ${field.wireType}, expected ${expectedWireType}`);
    }
    return field.value;
  }

  varint(fieldNumber, required = false) {
    const value = this.one(fieldNumber, WireType.VARINT, required);
    return value === undefined ? undefined : value;
  }

  int32(fieldNumber, required = false) {
    const value = this.varint(fieldNumber, required);
    return value === undefined ? undefined : Number(BigInt.asIntN(32, value));
  }

  uint32(fieldNumber, required = false) {
    const value = this.varint(fieldNumber, required);
    return value === undefined ? undefined : Number(BigInt.asUintN(32, value));
  }

  bool(fieldNumber, required = false) {
    const value = this.varint(fieldNumber, required);
    return value === undefined ? undefined : value !== 0n;
  }

  int64(fieldNumber, required = false) {
    const value = this.varint(fieldNumber, required);
    return value === undefined ? undefined : signedBigInt(value, 64);
  }

  bytes(fieldNumber, required = false) {
    const value = this.one(fieldNumber, WireType.LENGTH_DELIMITED, required);
    return value === undefined ? undefined : Buffer.from(value);
  }

  string(fieldNumber, required = false) {
    const value = this.bytes(fieldNumber, required);
    if (value === undefined) return undefined;
    try {
      return textDecoder.decode(value);
    } catch {
      throw new ProtoError(`field ${fieldNumber} is not valid UTF-8`);
    }
  }

  message(fieldNumber, required = false) {
    return this.bytes(fieldNumber, required);
  }

  repeatedVarint(fieldNumber) {
    const out = [];
    for (const field of this.entries(fieldNumber)) {
      if (field.wireType === WireType.VARINT) {
        out.push(field.value);
      } else if (field.wireType === WireType.LENGTH_DELIMITED) {
        // Packed repeated varints. None of the core receive path depends on
        // these, but parsing them keeps forward-compatible metadata intact.
        let pos = 0;
        while (pos < field.value.length) {
          const decoded = decodeVarint(field.value, pos);
          out.push(decoded.value);
          pos = decoded.offset;
        }
      } else {
        throw new ProtoError(`repeated field ${fieldNumber} has invalid wire type`);
      }
    }
    return out;
  }

  repeatedInt64(fieldNumber) {
    return this.repeatedVarint(fieldNumber).map((v) => signedBigInt(v, 64));
  }

  repeatedInt32(fieldNumber) {
    return this.repeatedVarint(fieldNumber).map((v) => Number(BigInt.asIntN(32, v)));
  }

  repeatedBytes(fieldNumber) {
    return this.entries(fieldNumber).map((field) => {
      if (field.wireType !== WireType.LENGTH_DELIMITED) {
        throw new ProtoError(`repeated field ${fieldNumber} has invalid wire type`);
      }
      return Buffer.from(field.value);
    });
  }

  repeatedMessages(fieldNumber) {
    return this.repeatedBytes(fieldNumber);
  }

  repeatedStrings(fieldNumber) {
    return this.repeatedBytes(fieldNumber).map((bytes) => {
      try {
        return textDecoder.decode(bytes);
      } catch {
        throw new ProtoError(`repeated field ${fieldNumber} is not valid UTF-8`);
      }
    });
  }
}

export function expectNoTrailingBytes(buffer, offset, what = 'value') {
  if (offset !== buffer.length) {
    throw new ProtoError(`${what} has ${buffer.length - offset} trailing bytes`);
  }
}
