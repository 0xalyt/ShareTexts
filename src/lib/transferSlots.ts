/**
 * Send-side bulk concurrency lanes. Only the lazily loaded wire protocol uses
 * these; keeping them out of `transferShared` (which the entry graph imports)
 * keeps the classes out of first-load JavaScript. The instances are module
 * singletons shared by every importer, exactly as in `transferShared` before.
 */

/** Bounded concurrency for file sends on one PeerManager. */
class TransferSlots {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly max: number) {}
  wouldBlock(): boolean { return this.active >= this.max; }
  acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise(resolve => this.queue.push(resolve));
  }
  release(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.active--;
  }
}

/** Page-wide send pipelines. Multi-device fan-out must not open one deep
 *  encryption pipeline per recipient at the same instant. */
class GlobalSendSlots {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly max: number) {}
  wouldBlock(): boolean { return this.active >= this.max; }
  acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.queue.push(resolve));
  }
  release(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.active--;
  }
}

export const fileSendSlots = new TransferSlots(3);
export const globalSendSlots = new GlobalSendSlots(3);
