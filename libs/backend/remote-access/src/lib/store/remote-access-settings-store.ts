import { join } from 'node:path';
import { z } from 'zod';
import type { SignOutReason } from '@ptah-extension/shared';
import { STORAGE_FILES } from '../remote-access.constants';
import {
  parseManualOrigin,
  parseHostHeader,
  parseOrigin,
} from '../http/origin-policy';
import {
  atomicWrite,
  readPrivateJson,
  savePrivateJson,
  StoreQueue,
  type AtomicWriter,
  type LoadStatus,
} from '../atomic-file';
import type { DeviceStore } from './device-store';

export interface RemoteAccessSettingsFileV1 {
  version: 1;
  enabled: boolean;
  pendingSignOut: { reason: SignOutReason; since: number } | null;
  ownership: OwnershipRecordV1 | null;
  manualOrigin: {
    canonical: string;
    exclusiveConfirmedAt: number | null;
  } | null;
  lastVerifiedAuthority: {
    authority: string;
    mode: 'managed' | 'manual';
    verifiedAt: number;
  } | null;
  manualWithdrawal?: { at: number; reason: SignOutReason } | null;
  hostObservation: {
    result: 'rewritten';
    tailscaleVersion: string;
    appVersion: string;
    at: number;
  } | null;
}
export interface OwnershipRecordV1 {
  tailnetPort: number;
  path: '/';
  target: string;
  dnsName: string;
  cliPath: string;
  addArgv: readonly string[];
  state: 'applying' | 'applied';
  generation: number;
  updatedAt: number;
}
const reason = z.enum([
  'manual',
  'foreign-handler',
  'origin-changed',
  'remote-access-off',
  'port-held',
  'pending-marker',
  'manual-origin-changed',
  'trust-metadata-lost',
  'store-reset',
] as const satisfies readonly SignOutReason[]);
const integer = z.number().int().nonnegative();
const text = z.string().min(1);
const canonical = text.refine((value) => {
  const parsed = parseManualOrigin(value);
  return 'canonical' in parsed && value === parsed.canonical;
});
const ownership = z
  .strictObject({
    tailnetPort: integer.min(1).max(65535),
    path: z.literal('/'),
    target: text.refine((value) => {
      const parsed = parseOrigin(value);
      return (
        parsed?.host === '127.0.0.1' &&
        value === 'http://127.0.0.1:' + parsed.port
      );
    }),
    dnsName: text.refine((value) => {
      const parsed = parseHostHeader(value);
      return (
        parsed?.host === value &&
        'canonical' in parseManualOrigin('https://' + value)
      );
    }),
    cliPath: text,
    addArgv: z.array(text).length(4),
    state: z.enum(['applying', 'applied']),
    generation: integer,
    updatedAt: integer,
  })
  .refine(
    (r) =>
      r.addArgv[0] === 'serve' &&
      r.addArgv[1] === '--bg' &&
      r.addArgv[2] === '--https=' + r.tailnetPort &&
      r.addArgv[3] === r.target,
  );
const schema = z.strictObject({
  version: z.literal(1),
  enabled: z.boolean(),
  pendingSignOut: z.strictObject({ reason, since: integer }).nullable(),
  ownership: ownership.nullable(),
  manualOrigin: z
    .strictObject({ canonical, exclusiveConfirmedAt: integer.nullable() })
    .nullable(),
  manualWithdrawal: z
    .strictObject({ at: integer, reason })
    .nullable()
    .optional(),
  lastVerifiedAuthority: z
    .strictObject({
      authority: text,
      mode: z.enum(['managed', 'manual']),
      verifiedAt: integer,
    })
    .refine((r) =>
      r.mode === 'manual'
        ? canonical.safeParse(r.authority).success
        : canonical.safeParse(r.authority).success ||
          canonical.safeParse('https://' + r.authority).success,
    )
    .nullable(),
  hostObservation: z
    .strictObject({
      result: z.literal('rewritten'),
      tailscaleVersion: text,
      appVersion: text,
      at: integer,
    })
    .nullable(),
});
function defaults(): RemoteAccessSettingsFileV1 {
  return {
    version: 1,
    enabled: false,
    pendingSignOut: null,
    ownership: null,
    manualOrigin: null,
    lastVerifiedAuthority: null,
    hostObservation: null,
  };
}
export type LoadClassification =
  | 'normal'
  | 'new-profile'
  | 'trust-metadata-lost'
  | 'settings-unreadable'
  | 'blocked';
type DeviceHealth = Pick<DeviceStore, 'health' | 'liveRecordCount'>;
export function classifyLoad(
  status: LoadStatus,
  settings: RemoteAccessSettingsFileV1,
  devices: DeviceHealth,
): LoadClassification {
  if (devices.health === 'unreadable') return 'blocked';
  if (status === 'ok')
    return settings.lastVerifiedAuthority === null &&
      devices.liveRecordCount('tailnet') > 0
      ? 'trust-metadata-lost'
      : 'normal';
  if (devices.liveRecordCount() > 0) return 'trust-metadata-lost';
  return status === 'missing' ? 'new-profile' : 'settings-unreadable';
}
export class RemoteAccessSettingsStore {
  readonly path: string;
  private readonly queue = new StoreQueue();
  private value = defaults();
  private status: LoadStatus = 'unreadable';
  constructor(
    userDataDir: string,
    private readonly write: AtomicWriter = atomicWrite,
  ) {
    this.path = join(userDataDir, STORAGE_FILES.dir, STORAGE_FILES.settings);
  }
  get current() {
    return structuredClone(this.value);
  }
  load(): Promise<LoadStatus> {
    return this.queue.run(async () => {
      const result = await readPrivateJson(this.path, schema);
      this.status = result.status;
      this.value = result.status === 'ok' ? result.data : defaults();
      return this.status;
    });
  }
  /** Resolves once every queued read or write has settled. */
  drain(): Promise<void> {
    return this.queue.run(async () => undefined);
  }
  classify(devices: DeviceHealth): LoadClassification {
    return classifyLoad(this.status, this.value, devices);
  }
  /** Only an explicit enable or recovery after a saved bump may replace unreadable settings. */
  update(
    patch: Partial<RemoteAccessSettingsFileV1>,
    options?: { replaceUnreadable: true },
  ): Promise<void> {
    const changes = structuredClone(patch);
    return this.queue.run(async () => {
      if (this.status === 'unreadable' && !options?.replaceUnreadable)
        throw Error('Settings unreadable');
      const next = schema.parse({ ...this.value, ...changes });
      const result = await savePrivateJson(this.path, next, this.write);
      if (!result.ok) {
        if (result.stage === 'after-rename') {
          this.value.enabled &&= next.enabled;
          this.value.pendingSignOut ??= next.pendingSignOut;
          if (
            !next.manualOrigin ||
            next.manualOrigin.exclusiveConfirmedAt === null
          )
            this.value.manualOrigin = next.manualOrigin;
          this.value.manualWithdrawal ??= next.manualWithdrawal;
        }
        throw Error('Settings save failed ' + result.stage);
      }
      this.value = next;
      this.status = 'ok';
    });
  }
}
