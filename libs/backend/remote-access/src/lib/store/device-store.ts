import { join } from 'node:path';
import { z } from 'zod';
import type { SignOutReason } from '@ptah-extension/shared';
import type { Clock } from '../ports';
import {
  STORAGE_FILES,
  TOKENS,
  PAIRING,
  type OriginKind,
} from '../remote-access.constants';
import {
  atomicWrite,
  readPrivateJson,
  savePrivateJson,
  StoreQueue,
  type AtomicWriter,
  type LoadStatus,
} from '../atomic-file';
import {
  DEVICE_ID_PATTERN,
  mintDeviceToken,
  parseDeviceToken,
  verifyDeviceSecret,
} from './device-tokens';

const integer = z.number().int().nonnegative();
const device = z
  .strictObject({
    deviceId: z.string().regex(DEVICE_ID_PATTERN),
    label: z.string().max(PAIRING.labelMaxChars),
    createdAt: integer,
    lastSeenAt: integer,
    absoluteExpiresAt: integer,
    revokedAt: integer.nullable(),
    expiredAt: integer.nullable(),
    // Optional: absent on a record saved before this field existed, which
    // this store treats as already confirmed (see `confirmed` below) so an
    // old, already-used device keeps blocking a new pairing exactly as
    // before. A new record always sets it explicitly (`null` until the
    // device completes its first WebSocket login, then a timestamp).
    confirmedAt: integer.nullable().optional(),
    tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
    credentialEpoch: integer,
    originKind: z.enum(['tailnet', 'loopback']),
    listenerInstanceId: z.string().min(1).nullable(),
  })
  .refine(
    (r) =>
      (r.originKind === 'loopback') === (r.listenerInstanceId !== null) &&
      r.lastSeenAt >= r.createdAt &&
      r.absoluteExpiresAt === r.createdAt + TOKENS.absoluteLifetimeMs,
  );
const schema = z
  .strictObject({
    version: z.literal(1),
    credentialEpoch: integer,
    devices: z.array(device),
  })
  .refine(
    (f) =>
      new Set(f.devices.map((d) => d.deviceId)).size === f.devices.length &&
      f.devices.every((d) => d.credentialEpoch <= f.credentialEpoch),
  );
export type DeviceRecordV1 = z.infer<typeof device>;
export type DeviceStoreFileV1 = z.infer<typeof schema>;
export type TokenVerdict =
  | { ok: true; record: DeviceRecordV1 }
  | { ok: false; reason: 'expired' | 'revoked' | 'invalid' };
interface CreateInput {
  label: string;
  originKind: OriginKind;
  listenerInstanceId: string | null;
  epochAtCompare: number;
}
const retentionMs = 30 * 86400000;
function deadline(r: DeviceRecordV1) {
  return Math.min(r.absoluteExpiresAt, r.lastSeenAt + TOKENS.idleLifetimeMs);
}

export class AdmissionClosedError extends Error {
  constructor() {
    super('Admission closed');
  }
}

export class DeviceLimitError extends Error {
  constructor() {
    super('Device limit reached');
  }
}

export class DeviceStore {
  readonly path: string;
  private readonly queue = new StoreQueue();
  private state: DeviceStoreFileV1 = {
    version: 1,
    credentialEpoch: 0,
    devices: [],
  };
  private unreadable = true;
  private readonly savedSeen = new Map<string, number>();
  constructor(
    userDataDir: string,
    private readonly clock: Pick<Clock, 'now'>,
    private readonly canAdmit: () => boolean,
    private readonly write: AtomicWriter = atomicWrite,
  ) {
    this.path = join(userDataDir, STORAGE_FILES.dir, STORAGE_FILES.devices);
  }
  get health(): 'ok' | 'unreadable' {
    return this.unreadable ? 'unreadable' : 'ok';
  }
  get epoch() {
    return this.state.credentialEpoch;
  }
  load(): Promise<LoadStatus> {
    return this.queue.run(async () => {
      const result = await readPrivateJson(this.path, schema);
      this.unreadable = result.status === 'unreadable';
      this.state =
        result.status === 'ok'
          ? result.data
          : { version: 1, credentialEpoch: 0, devices: [] };
      this.savedSeen.clear();
      return result.status;
    });
  }
  private live(r: DeviceRecordV1, now: number) {
    return (
      r.revokedAt === null &&
      r.expiredAt === null &&
      r.credentialEpoch === this.epoch &&
      deadline(r) > now
    );
  }
  liveRecordCount(kind?: OriginKind): number {
    const now = this.clock.now();
    return this.state.devices.filter(
      (r) => (!kind || kind === r.originKind) && this.live(r, now),
    ).length;
  }
  /** Absent (a record saved before this field existed) counts as confirmed. */
  private confirmed(r: DeviceRecordV1): boolean {
    return r.confirmedAt === undefined || r.confirmedAt !== null;
  }
  /**
   * True when one of the given live records actually blocks a new pairing.
   * A live device whose browser never confirmed receiving its token (it
   * never completed a WebSocket login) does not hold the one-device slot.
   */
  private hasBlockingDevice(live: DeviceRecordV1[]): boolean {
    return live.some((r) => this.confirmed(r));
  }
  /**
   * Live devices that actually block a new pairing. A live device whose
   * browser never confirmed receiving its token (it never completed a
   * WebSocket login) does not hold the one-device slot: `createDevice`
   * supersedes it instead of refusing the new exchange.
   */
  blockingDeviceCount(): number {
    const now = this.clock.now();
    return this.hasBlockingDevice(
      this.state.devices.filter((r) => this.live(r, now)),
    )
      ? 1
      : 0;
  }
  verify(
    token: string,
    ctx: {
      authorityClass: OriginKind;
      listenerInstanceId: string;
      markExpired?: boolean;
    },
  ): TokenVerdict {
    const parsed = parseDeviceToken(token);
    const invalid = { ok: false, reason: 'invalid' } as const;
    const revoked = { ok: false, reason: 'revoked' } as const;
    if (!parsed) return invalid;
    const record = this.state.devices.find(
      (d) => d.deviceId === parsed.deviceId,
    );
    if (
      !verifyDeviceSecret(parsed.secret, record?.tokenHash) ||
      !record ||
      this.unreadable
    )
      return invalid;
    if (
      !this.canAdmit() ||
      record.revokedAt !== null ||
      record.credentialEpoch !== this.epoch
    )
      return revoked;
    if (record.originKind !== ctx.authorityClass) return invalid;
    if (
      record.originKind === 'loopback' &&
      record.listenerInstanceId !== ctx.listenerInstanceId
    )
      return revoked;
    if (record.expiredAt !== null || deadline(record) <= this.clock.now()) {
      if (record.expiredAt === null && ctx.markExpired !== false)
        // degradation-audit: optional-capability - the expiry stamp is best effort; the token is rejected as expired anyway.
        void this.markExpired(record.deviceId).catch(() => undefined);
      return { ok: false, reason: 'expired' };
    }
    return { ok: true, record: { ...record } };
  }
  private assertReadable() {
    if (this.unreadable) throw Error('Device store unreadable');
  }
  private async persist(next: DeviceStoreFileV1, created?: DeviceRecordV1) {
    const cutoff = this.clock.now() - retentionMs;
    next.devices = next.devices.filter((r) => {
      const keep =
        Math.min(r.revokedAt ?? Infinity, r.expiredAt ?? deadline(r)) >= cutoff;
      if (!keep) this.savedSeen.delete(r.deviceId);
      return keep;
    });
    const result = await savePrivateJson(this.path, next, this.write);
    if (!result.ok) {
      if (result.stage === 'after-rename') {
        this.state = next;
        if (created) {
          created.revokedAt = this.clock.now();
          // degradation-audit: reported - the save failure is thrown below; this revocation retry is best effort.
          void this.revokeDevice(created.deviceId).catch(() => undefined);
        }
      }
      throw Error('Device save failed ' + result.stage);
    }
    this.state = next;
  }
  createDevice(input: CreateInput) {
    return this.queue.run(async () => {
      this.assertReadable();
      if (input.epochAtCompare !== this.epoch || !this.canAdmit())
        throw new AdmissionClosedError();
      const now = this.clock.now();
      // Inside the queue: a concurrent createDevice still persisting is
      // counted. A live device the browser never confirmed (it never
      // completed a WebSocket login, e.g. its token-save failed) does not
      // block a new pairing - it is superseded below instead.
      const live = this.state.devices.filter((r) => this.live(r, now));
      if (this.hasBlockingDevice(live)) throw new DeviceLimitError();
      const supersede = new Set(
        live.filter((r) => !this.confirmed(r)).map((r) => r.deviceId),
      );
      const { token, deviceId, tokenHash } = mintDeviceToken();
      if (this.state.devices.some((d) => d.deviceId === deviceId))
        throw Error('Duplicate device');
      const record = device.parse({
        deviceId,
        tokenHash,
        createdAt: now,
        lastSeenAt: now,
        absoluteExpiresAt: now + TOKENS.absoluteLifetimeMs,
        revokedAt: null,
        expiredAt: null,
        confirmedAt: null,
        originKind: input.originKind,
        listenerInstanceId: input.listenerInstanceId,
        credentialEpoch: input.epochAtCompare,
        label: input.label
          .replace(/\p{Cc}/gu, '')
          .slice(0, PAIRING.labelMaxChars),
      });
      const devices = this.state.devices.map((r) =>
        supersede.has(r.deviceId) ? { ...r, revokedAt: now } : r,
      );
      await this.persist({ ...this.state, devices: [...devices, record] }, record);
      return { token, record: { ...record } };
    });
  }
  private change(
    update: (file: DeviceStoreFileV1, now: number) => void,
  ): Promise<void> {
    return this.queue.run(async () => {
      this.assertReadable();
      const next = structuredClone(this.state);
      update(next, this.clock.now());
      await this.persist(next);
    });
  }
  bumpEpoch(_reason: SignOutReason): Promise<void> {
    return this.change((file, now) => {
      if (!Number.isSafeInteger(++file.credentialEpoch))
        throw Error('Epoch exhausted');
      for (const r of file.devices) r.revokedAt ??= now;
    });
  }
  revokeDevice(id: string) {
    return this.change((file, now) => {
      for (const r of file.devices) if (r.deviceId === id) r.revokedAt ??= now;
    });
  }
  revokeStaleLoopback(currentInstanceId: string) {
    return this.change((file, now) => {
      for (const r of file.devices)
        if (
          r.originKind === 'loopback' &&
          r.listenerInstanceId !== currentInstanceId
        )
          r.revokedAt ??= now;
    });
  }
  markExpired(id: string) {
    return this.change((file, now) => {
      for (const r of file.devices) if (r.deviceId === id) r.expiredAt ??= now;
    });
  }
  /** Marks a device's first completed WebSocket login. Idempotent. */
  confirmDevice(id: string) {
    return this.change((file, now) => {
      for (const r of file.devices)
        if (r.deviceId === id && r.confirmedAt === null) r.confirmedAt = now;
    });
  }
  touch(id: string, now: number): void {
    const current = this.state.devices.find((d) => d.deviceId === id);
    if (
      !current ||
      !this.live(current, now) ||
      now <= current.lastSeenAt ||
      !this.canAdmit()
    )
      return;
    const saved = this.savedSeen.get(id) ?? current.lastSeenAt;
    this.savedSeen.set(id, saved);
    current.lastSeenAt = now;
    // Reapply over any snapshot already being flushed, in mutation order.
    // degradation-audit: optional-capability - last-seen is advisory; a later use saves it again.
    void this.queue
      .run(async () => {
        const r = this.state.devices.find((d) => d.deviceId === id);
        if (
          !r ||
          r.revokedAt !== null ||
          r.expiredAt !== null ||
          this.unreadable
        )
          return;
        r.lastSeenAt = Math.max(now, r.lastSeenAt);
        if (
          now - (this.savedSeen.get(id) ?? saved) <
          TOKENS.lastSeenSaveIntervalMs
        )
          return;
        this.savedSeen.set(id, now);
        await this.persist(this.state);
      })
      .catch(() => undefined);
  }
  resetUnreadable(): Promise<void> {
    return this.queue.run(async () => {
      if (!this.unreadable) throw Error('Device store is readable');
      await this.persist({ version: 1, credentialEpoch: 0, devices: [] });
      this.unreadable = false;
    });
  }
}
