import { redactGitWriteResult } from '../policy/remote-redactions';
import { isDesktopOnlyMessageType } from '@ptah-extension/shared';
import type { Clock, RemotePushSink } from '../ports';
import type { RemoteLog } from '../log';
import type { DeviceStore } from '../store/device-store';
import { REMOTE_CLOSE, WS_LIMITS } from '../remote-access.constants';
import {
  RemoteClient,
  serializeFrame,
  type ClientSocket,
  type ClientDevice,
} from './remote-client';

function filteredPush(
  message: unknown,
): { type: string; [key: string]: unknown } | null {
  if (!message || typeof message !== 'object' || !('type' in message))
    return null;
  const { type } = message;
  if (
    typeof type !== 'string' ||
    type === 'auth:ok' ||
    isDesktopOnlyMessageType(type)
  )
    return null;
  if (type === 'git:operationOutput' || type === 'git:worktreeChanged') {
    const payload = 'payload' in message ? message.payload : undefined;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      return null;
    return {
      ...message,
      type,
      payload:
        type === 'git:operationOutput'
          ? // Chunks can split a credential anywhere, so do not forward their text.
            { ...payload, chunk: 'Git output is available on the host.' }
          : redactGitWriteResult(payload),
    };
  }
  if (type !== 'batch') return message as { type: string };
  const payload = 'payload' in message ? message.payload : null;
  if (
    !payload ||
    typeof payload !== 'object' ||
    !('events' in payload) ||
    !Array.isArray(payload.events)
  )
    return null;
  const events = payload.events.map(filteredPush).filter(Boolean);
  const batch = { ...message, type, payload: { ...payload, events } };
  return events.length ? batch : null;
}

export class RemoteClientHub implements RemotePushSink {
  private readonly pending = new Map<RemoteClient, NodeJS.Timeout>();
  private readonly live = new Set<RemoteClient>();
  private heartbeat?: NodeJS.Timeout;
  private expiry?: NodeJS.Timeout;
  private pongTimer?: NodeJS.Timeout;
  constructor(
    private readonly clock: Clock,
    private readonly store: Pick<DeviceStore, 'touch' | 'confirmDevice'>,
    private readonly log: RemoteLog,
    private readonly onChange: () => void = () => undefined,
  ) {}
  get count() {
    return this.live.size;
  }
  open(socket: ClientSocket): RemoteClient {
    const client = new RemoteClient(socket, this.clock, this.log, () =>
      this.remove(client),
    );
    if (this.pending.size >= WS_LIMITS.maxPendingAuth)
      client.close(REMOTE_CLOSE.TOO_MANY, 'too-many');
    else
      this.pending.set(
        client,
        this.clock.setTimeout(
          () => client.close(REMOTE_CLOSE.UNAUTHORIZED, 'auth-timeout'),
          WS_LIMITS.authTimeoutMs,
        ),
      );
    return client;
  }
  private clearPending(client: RemoteClient) {
    const timer = this.pending.get(client);
    if (timer) this.clock.clearTimeout(timer);
    return this.pending.delete(client);
  }
  async confirmAndAuthenticate(client: RemoteClient, id: string) {
    const verdict = await this.store.confirmDevice(id);
    if (!verdict.ok) {
      client.close(REMOTE_CLOSE.UNAUTHORIZED, verdict.reason);
      return false;
    }
    return this.authenticate(client, verdict.record);
  }
  authenticate(client: RemoteClient, record: ClientDevice): boolean {
    if (!this.clearPending(client)) return false;
    const peers = [...this.live].filter(
      (peer) => peer.deviceId === record.deviceId,
    );
    // One live connection per device: a new one takes over. close() detaches
    // synchronously, so each evicted peer has left `live` before the cap check.
    for (const peer of peers)
      peer.close(REMOTE_CLOSE.OPENED_ELSEWHERE, 'opened-elsewhere');
    if (this.live.size >= WS_LIMITS.maxAuthenticated) {
      client.close(REMOTE_CLOSE.TOO_MANY, 'too-many');
      return false;
    }
    client.authenticate(record);
    this.live.add(client);
    if (!client.canDeliver()) return false;
    if (!this.heartbeat)
      this.heartbeat = this.clock.setInterval(() => {
        const now = this.clock.now();
        for (const peer of this.live) peer.ping(now);
        this.schedulePong();
      }, WS_LIMITS.pingIntervalMs);
    this.scheduleExpiry();
    this.onChange();
    return true;
  }
  private remove(client: RemoteClient) {
    this.clearPending(client);
    if (!this.live.delete(client)) return;
    if (!this.live.size && this.heartbeat) {
      this.clock.clearInterval(this.heartbeat);
      this.heartbeat = undefined;
    }
    this.scheduleExpiry();
    this.schedulePong();
    this.onChange();
  }
  activity(client: RemoteClient) {
    if (!this.live.has(client) || !client.canDeliver() || !client.deviceId)
      return false;
    const now = this.clock.now();
    this.store.touch(client.deviceId, now);
    for (const peer of this.live)
      if (peer.deviceId === client.deviceId) peer.touch(now);
    this.scheduleExpiry();
    return true;
  }
  pong(client: RemoteClient) {
    client.pingSentAt = null;
    this.schedulePong();
  }
  private schedulePong() {
    if (this.pongTimer) this.clock.clearTimeout(this.pongTimer);
    const earliest = Math.min(
      ...[...this.live].map((c) => c.pingSentAt ?? Infinity),
    );
    if (earliest === Infinity) return;
    this.pongTimer = this.clock.setTimeout(
      () => {
        const cutoff = this.clock.now() - WS_LIMITS.pongTimeoutMs;
        for (const client of this.live)
          if (client.pingSentAt !== null && client.pingSentAt <= cutoff)
            client.terminate();
        this.schedulePong();
      },
      Math.max(0, earliest + WS_LIMITS.pongTimeoutMs - this.clock.now()),
    );
  }
  private scheduleExpiry() {
    if (this.expiry) this.clock.clearTimeout(this.expiry);
    const earliest = Math.min(...[...this.live].map((c) => c.deadline));
    if (earliest === Infinity) return;
    this.expiry = this.clock.setTimeout(
      () => this.onSystemResume(),
      Math.min(0x7fffffff, Math.max(0, earliest - this.clock.now())),
    );
  }
  onSystemResume() {
    const now = this.clock.now();
    for (const c of this.live)
      if (now >= c.deadline) c.close(REMOTE_CLOSE.UNAUTHORIZED, 'expired');
    this.scheduleExpiry();
  }
  closeDevice(id: string) {
    for (const client of this.live)
      if (client.deviceId === id)
        client.close(REMOTE_CLOSE.UNAUTHORIZED, 'revoked');
  }
  closeAll(code: number, reason: string) {
    for (const c of [...this.pending.keys(), ...this.live])
      c.close(code, reason);
  }
  hasLiveClients() {
    return [...this.live].some((c) => c.canDeliver());
  }
  deliver(message: unknown): void {
    try {
      if (!this.hasLiveClients()) return;
      const push = filteredPush(message);
      if (!push) return;
      const text = serializeFrame(push, push.type, this.log);
      for (const client of this.live) client.sendText(text);
    } catch {
      // degradation-audit: reported - log delivery failures without disrupting other pushes.
      this.log.event('push-failed');
    }
  }
}
