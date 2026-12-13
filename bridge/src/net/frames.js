import { EventEmitter } from 'node:events';

export class FrameCodecError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FrameCodecError';
  }
}

export class LengthPrefixedFrameCodec extends EventEmitter {
  constructor(socket, { maxFrameBytes = 4 * 1024 * 1024 } = {}) {
    super();
    this.socket = socket;
    this.maxFrameBytes = maxFrameBytes;
    this.buffer = Buffer.alloc(0);
    this.destroyed = false;
    this.onData = (chunk) => this.handleData(chunk);
    this.onError = (error) => this.emit('socketError', error);
    this.onClose = () => {
      this.destroyed = true;
      this.emit('close');
    };
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  handleData(chunk) {
    if (this.destroyed) return;
    this.buffer = Buffer.concat([this.buffer, Buffer.from(chunk)]);
    if (this.buffer.length > this.maxFrameBytes + 4) {
      this.fail(new FrameCodecError(`frame input exceeded ${this.maxFrameBytes + 4} buffered bytes`));
      return;
    }
    for (;;) {
      if (this.buffer.length < 4) return;
      const length = this.buffer.readUInt32BE(0);
      if (length === 0) {
        this.fail(new FrameCodecError('zero-length frame is not valid for this protocol'));
        return;
      }
      if (length > this.maxFrameBytes) {
        this.fail(new FrameCodecError(`frame length ${length} exceeds limit ${this.maxFrameBytes}`));
        return;
      }
      if (this.buffer.length < 4 + length) return;
      const frame = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      this.emit('frame', Buffer.from(frame));
    }
  }

  fail(error) {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('error', error);
    this.detach();
    this.socket.destroy();
  }

  detach() {
    this.socket.off('data', this.onData);
    this.socket.off('error', this.onError);
    this.socket.off('close', this.onClose);
  }

  async writeFrame(payload) {
    const bytes = Buffer.from(payload);
    if (bytes.length === 0) throw new FrameCodecError('cannot write zero-length frame');
    if (bytes.length > this.maxFrameBytes) throw new FrameCodecError(`cannot write frame of ${bytes.length} bytes over limit ${this.maxFrameBytes}`);
    const header = Buffer.alloc(4);
    header.writeUInt32BE(bytes.length, 0);
    const packet = Buffer.concat([header, bytes]);
    await new Promise((resolve, reject) => {
      if (this.socket.destroyed) {
        reject(new FrameCodecError('socket is destroyed'));
        return;
      }
      const done = (error) => (error ? reject(error) : resolve());
      if (this.socket.write(packet, done) === false) {
        // The write callback already represents flush completion for this queued write.
      }
    });
  }

  dispose() {
    this.detach();
    this.removeAllListeners();
  }
}
