import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import { WS_LIMITS } from '../remote-access.constants';

/** The only readable path from the TCP stream to ws, including the upgrade head. */
export class PreAuthGate extends Duplex {
  private counted = 0;
  private limited = true;
  overflowed = false;
  constructor(
    private readonly raw: Socket,
    private readonly onOverflow: () => void,
  ) {
    super();
    raw.pause();
    raw.on('data', (chunk: Buffer) => this.feed(chunk));
    raw.once('end', () => this.push(null));
    raw.once('error', (err) => this.destroy(err));
    raw.once('close', () => this.destroy());
  }
  feed(chunk: Buffer): void {
    if (this.overflowed || this.destroyed || !chunk.length) return;
    if (this.limited) {
      if (this.counted + chunk.length > WS_LIMITS.preAuthRawBytes) {
        this.overflowed = true;
        this.raw.pause();
        this.onOverflow();
        return;
      }
      this.counted += chunk.length;
    }
    if (!this.push(chunk)) this.raw.pause();
  }
  unlimited(): void {
    this.limited = false;
  }
  override _read(): void {
    if (!this.overflowed) this.raw.resume();
  }
  override _write(
    chunk: Buffer,
    encoding: BufferEncoding,
    done: (error?: Error | null) => void,
  ): void {
    this.raw.write(chunk, encoding, done);
  }
  override _final(done: () => void): void {
    this.raw.end(done);
  }
  override _destroy(
    error: Error | null,
    done: (error: Error | null) => void,
  ): void {
    this.raw.destroy();
    done(error);
  }
  setTimeout(ms: number, callback?: () => void): this {
    this.raw.setTimeout(ms, callback);
    return this;
  }
  setNoDelay(value = true): this {
    this.raw.setNoDelay(value);
    return this;
  }
}
