import { randomUUID } from 'node:crypto';
import type WebSocket from 'ws';
import type { RemoteLog } from '../log';
import type { Clock, RemoteMessageSource } from '../ports';
import {
  REMOTE_CLOSE,
  REMOTE_PING,
  WS_LIMITS,
  TOKENS,
} from '../remote-access.constants';
import type { DeviceRecordV1 } from '../store/device-store';

export type ClientSocket = Pick<
  WebSocket,
  'send' | 'ping' | 'close' | 'terminate' | 'bufferedAmount' | 'readyState'
>;
export type ClientDevice = Pick<
  DeviceRecordV1,
  'deviceId' | 'absoluteExpiresAt' | 'lastSeenAt'
>;

export function serializeFrame(
  frame: unknown,
  type: string,
  log: RemoteLog,
): string {
  const text = JSON.stringify(frame);
  if (Buffer.byteLength(text) > WS_LIMITS.outboundWarnBytes)
    log.event('outbound-size-warning', { type });
  return text;
}

export class RemoteClient {
  private readonly clientId = randomUUID();
  private readonly pendingCalls = new Map<string, string>();
  private counter = 0;
  private device?: ClientDevice;
  private forceClose?: NodeJS.Timeout;
  private nextDropLog = -Infinity;
  private nextWakePingAt = -Infinity;
  closing = false;
  pingSentAt: number | null = null;
  constructor(
    private readonly socket: ClientSocket,
    private readonly clock: Clock,
    readonly log: RemoteLog,
    private readonly onClosing: () => void,
  ) {}
  get deviceId() {
    return this.device?.deviceId;
  }
  get source(): RemoteMessageSource {
    if (!this.device) throw Error('Unauthenticated socket');
    return {
      kind: 'remote',
      deviceId: this.device.deviceId,
      clientId: this.clientId,
    };
  }
  authenticate({ deviceId, absoluteExpiresAt, lastSeenAt }: ClientDevice) {
    this.device = { deviceId, absoluteExpiresAt, lastSeenAt };
  }
  touch(now: number) {
    if (this.device)
      this.device.lastSeenAt = Math.max(now, this.device.lastSeenAt);
  }
  get deadline() {
    return this.device
      ? Math.min(
          this.device.absoluteExpiresAt,
          this.device.lastSeenAt + TOKENS.idleLifetimeMs,
        )
      : Infinity;
  }
  canDeliver(): boolean {
    if (this.closing || !this.device || this.socket.readyState !== 1)
      return false;
    if (this.clock.now() >= this.deadline) {
      this.close(REMOTE_CLOSE.UNAUTHORIZED, 'expired');
      return false;
    }
    return true;
  }
  beginCall(correlationId: string) {
    const id = 'r-' + ++this.counter;
    this.pendingCalls.set(id, correlationId);
    return id;
  }
  finishCall(id: string) {
    const original = this.pendingCalls.get(id);
    this.pendingCalls.delete(id);
    return original;
  }
  logDrop(type: string) {
    if (this.clock.now() < this.nextDropLog) return;
    this.nextDropLog = this.clock.now() + 1000;
    this.log.event('frame-dropped', { type });
  }
  /** Rate-limits post-auth application wake pings to one reply per second per client. */
  allowWakePing(): boolean {
    const now = this.clock.now();
    if (now < this.nextWakePingAt) return false;
    this.nextWakePingAt = now + REMOTE_PING.hostRateLimitMs;
    return true;
  }
  send<T extends { type: string }>(frame: T): boolean {
    if (!this.canDeliver()) return false;
    try {
      return this.sendText(serializeFrame(frame, frame.type, this.log));
    } catch {
      // degradation-audit: reported - a failed send closes the client and returns false.
      this.terminate();
      return false;
    }
  }
  sendText(text: string): boolean {
    if (!this.canDeliver()) return false;
    if (this.socket.bufferedAmount > WS_LIMITS.backlogCloseBytes) {
      this.close(REMOTE_CLOSE.SLOW_CLIENT, 'slow-client');
      return false;
    }
    try {
      this.socket.send(text, (err) => {
        if (err) this.terminate();
      });
      return true;
    } catch {
      // degradation-audit: reported - a failed send closes the client and returns false.
      this.terminate();
      return false;
    }
  }
  ping(now: number) {
    if (!this.canDeliver() || this.pingSentAt !== null) return;
    this.pingSentAt = now;
    try {
      this.socket.ping();
    } catch {
      this.terminate();
    }
  }
  private detach() {
    if (this.closing) return;
    this.closing = true;
    this.pendingCalls.clear();
    this.onClosing();
  }
  close(code: number, reason = '') {
    if (this.closing) return;
    this.detach();
    this.forceClose = this.clock.setTimeout(
      () => this.terminate(),
      WS_LIMITS.closeGraceMs,
    );
    try {
      this.socket.close(code, reason);
    } catch {
      this.terminate();
    }
  }
  dispose() {
    this.detach();
    if (this.forceClose) this.clock.clearTimeout(this.forceClose);
  }
  terminate() {
    this.dispose();
    this.socket.terminate();
  }
}
