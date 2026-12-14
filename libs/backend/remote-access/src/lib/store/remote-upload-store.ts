import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import {
  MAX_IMAGE_SIZE_BYTES,
  isTerminalTurnPhase,
  type QueuedFollowUpStateChange,
  type SessionTurnPhase,
  type TurnStateEvent,
} from '@ptah-extension/shared';
import type { Clock } from '../ports';
import type { RemoteLog } from '../log';
import { STORAGE_FILES } from '../remote-access.constants';

/**
 * Remote uploads: quota reservation, publish, atomic per-message claim and
 * message-bound retention (P2-D23, P2-D28). Every decision is synchronous, so
 * a single-threaded caller gets atomicity without a lock. File removal is the
 * only asynchronous effect and never feeds back into state.
 */
export const UPLOAD_LIMITS = {
  imageBytes: MAX_IMAGE_SIZE_BYTES,
  fileBytes: 25 * 1024 * 1024,
  deviceFiles: 10,
  deviceBytes: 50 * 1024 * 1024,
  messageRefs: 10,
  messageBytes: 50 * 1024 * 1024,
  unusedMs: 3_600_000,
  /**
   * A reservation still `writing` after 10 minutes is reclaimed by the sweep.
   * A real upload (25 MiB at most) finishes well within that even on a slow
   * link; anything older lost its writer (a stalled or leaked request).
   */
  writingMs: 600_000,
  claimBackstopMs: 3_600_000,
  sweepIntervalMs: 60_000,
} as const;
export type UploadLimits = { readonly [K in keyof typeof UPLOAD_LIMITS]: number };

export const UPLOADS_DIR = 'uploads';
/** P2-D15: a sanitized extension only, never a browser name. */
export const UPLOAD_EXTENSION_PATTERN = /^[a-z0-9]{1,10}$/;
const DEVICE_REF_PATTERN = /^[0-9a-f]{32}$/;

export type UploadKind = 'image' | 'file';

/** File effects. Both resolve when the target is already gone. */
export interface UploadFiles {
  removeFile(path: string): Promise<void>;
  removeTree(path: string): Promise<void>;
}

/** A path under the uploads root that is, or passes through, something other than a directory the store made. */
export class UploadPathRefused extends Error {
  constructor() {
    super('upload path refused');
  }
}

/**
 * Confines file effects to the uploads root. The real path of the root's
 * parent is pinned by the first effect (the startup wipe, in the service);
 * every later effect refuses to run when that parent now resolves elsewhere
 * (an ancestor was swapped for a symlink) or when the root or any component
 * below it is a symlink. Effects then use the returned symlink-free real path.
 * Node has no `openat`, so a swap between the check and the effect remains
 * possible; the check closes every substitution made before it.
 */
export class UploadRootGuard {
  private parent?: Promise<string>;

  constructor(readonly root: string) {}

  /** The symlink-free real path of `path`, a path at or below the root. */
  async resolve(path: string): Promise<string> {
    const rel = relative(this.root, path);
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
      throw new UploadPathRefused();
    const pinned = await this.pinnedParent();
    if ((await realpath(dirname(this.root))) !== pinned)
      throw new UploadPathRefused();
    const segments = rel === '' ? [] : rel.split(sep);
    let current = join(pinned, basename(this.root));
    for (let i = 0; ; i++) {
      let stats: Stats;
      try {
        stats = await lstat(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        // The rest does not exist yet; the caller creates it below `current`.
        break;
      }
      if (stats.isSymbolicLink()) throw new UploadPathRefused();
      if (i === segments.length) break;
      if (!stats.isDirectory()) throw new UploadPathRefused();
      current = join(current, segments[i]);
    }
    return join(pinned, basename(this.root), ...segments);
  }

  private async pinnedParent(): Promise<string> {
    const parent = dirname(this.root);
    const pinning = (this.parent ??= mkdir(parent, {
      recursive: true,
      mode: 0o700,
    }).then(() => realpath(parent)));
    try {
      return await pinning;
    } catch (error) {
      // A failed pin is retried by the next effect instead of pinning nothing.
      if (this.parent === pinning) this.parent = undefined;
      throw error;
    }
  }
}

/** File effects confined by `guard`: `rm` never runs on, or through, a symlink. */
export function nodeUploadFiles(guard: UploadRootGuard): UploadFiles {
  return {
    removeFile: async (path) => rm(await guard.resolve(path), { force: true }),
    removeTree: async (path) =>
      rm(await guard.resolve(path), { recursive: true, force: true }),
  };
}

/** `ChatFollowUpQueueService.receipt` shape, supplied by the retention wiring. */
export type UploadReceiptLookup = (
  sessionId: string,
  tabId: string,
  clientMessageId: string,
) => string | undefined;

export interface RemoteUploadStoreOptions {
  files?: UploadFiles;
  limits?: Partial<UploadLimits>;
  salt?: Buffer;
}

export interface ReserveInput {
  kind: UploadKind;
  /** The request's Content-Length, when one was sent. */
  contentLength?: number;
  /** Already validated by the endpoint; checked again here. */
  ext?: string;
}
export type ReserveResult =
  | {
      ok: true;
      uploadId: string;
      dir: string;
      path: string;
      reservedBytes: number;
    }
  | { ok: false; reason: 'invalid' | 'too-large' | 'quota' };
export type ExtendResult =
  | { ok: true }
  | { ok: false; reason: 'invalid' | 'too-large' | 'quota' | 'revoked' | 'gone' };
export interface UploadInfo {
  uploadId: string;
  kind: UploadKind;
  size: number;
  mediaType?: string;
}
export type PublishResult =
  | { ok: true; upload: UploadInfo }
  | { ok: false; reason: 'invalid' | 'too-large' | 'quota' | 'revoked' | 'gone' };

export interface MessageRefs {
  /** Upload ids of `file`-kind uploads. */
  files: readonly string[];
  /** Upload ids of `image`-kind uploads. */
  images: readonly string[];
}
export interface ClaimedUpload {
  uploadId: string;
  path: string;
  size: number;
  mediaType?: string;
}
export type ClaimRefusal =
  | 'empty'
  | 'too-many'
  | 'duplicate'
  | 'missing'
  | 'foreign'
  | 'wrong-kind'
  | 'not-pending'
  | 'too-large';
export type ClaimResult =
  | {
      ok: true;
      claimId: string;
      files: ClaimedUpload[];
      images: ClaimedUpload[];
    }
  | { ok: false; reason: ClaimRefusal };

/** The owning message, recorded at admission (P2-D28). */
export type ClaimAdmission =
  | { method: 'chat:start'; tabId: string }
  | {
      method: 'chat:continue';
      tabId: string;
      sessionId: string;
      clientMessageId: string;
    }
  | { method: 'agent:sendMessage' };
export type ClaimPhase = 'admitted' | 'queued' | 'running';

/** T1/T2 and reply bookkeeping input. */
export type DispatchOutcome =
  | { kind: 'failed' }
  | { kind: 'cancelled' }
  | {
      kind: 'replied';
      sessionId?: string;
      settled?: boolean;
      queueState?: 'queued' | 'admitted';
    };
export interface TurnStateObservation {
  tabId: string;
  sessionId: string | undefined;
  event: TurnStateEvent;
}
export interface TurnFailedObservation {
  sessionId: string;
  timestamp: number;
}

export interface UploadClaimSnapshot {
  claimId: string;
  deviceRef: string;
  claimedAt: number;
  uploadIds: string[];
  method?: ClaimAdmission['method'];
  tabId?: string;
  sessionId?: string;
  clientMessageId?: string;
  phase?: ClaimPhase;
  runningSince?: number;
}

type UploadState = 'writing' | 'pending' | 'claimed' | 'revoked';
interface UploadRecord {
  readonly uploadId: string;
  readonly deviceRef: string;
  readonly kind: UploadKind;
  readonly path: string;
  readonly generation: number;
  readonly createdAt: number;
  state: UploadState;
  /** Quota charge: the reservation while writing, the actual size once published. */
  bytes: number;
  mediaType?: string;
  publishedAt?: number;
}
interface ClaimBinding {
  readonly method: ClaimAdmission['method'];
  readonly tabId?: string;
  readonly clientMessageId?: string;
  sessionId?: string;
  phase: ClaimPhase;
  runningSince?: number;
  /** Owned by the session's current turn rather than a turn named by its id (T5). */
  sessionBound: boolean;
}
interface ClaimRecord {
  readonly claimId: string;
  readonly deviceRef: string;
  readonly claimedAt: number;
  readonly uploadIds: Set<string>;
  binding?: ClaimBinding;
}

const sessionKey = (id: string) => 's:' + id;
const tabKey = (id: string) => 't:' + id;

export class RemoteUploadStore {
  readonly root: string;
  /** Shared with the upload writer so file creation is confined to the same pinned root. */
  readonly guard: UploadRootGuard;
  private readonly limits: UploadLimits;
  private readonly files: UploadFiles;
  private readonly salt: Buffer;
  private readonly uploads = new Map<string, UploadRecord>();
  private readonly claims = new Map<string, ClaimRecord>();
  private readonly generations = new Map<string, number>();
  private readonly lastPhase = new Map<string, SessionTurnPhase>();
  private receipt?: UploadReceiptLookup;
  private timer?: NodeJS.Timeout;

  constructor(
    userDataDir: string,
    private readonly clock: Clock,
    private readonly log: Pick<RemoteLog, 'event'>,
    options: RemoteUploadStoreOptions = {},
  ) {
    this.root = join(userDataDir, STORAGE_FILES.dir, UPLOADS_DIR);
    this.limits = { ...UPLOAD_LIMITS, ...options.limits };
    this.guard = new UploadRootGuard(this.root);
    this.files = options.files ?? nodeUploadFiles(this.guard);
    this.salt = options.salt ?? randomBytes(32);
  }

  /** The salted directory name of a device; never the device id itself. */
  deviceRef(deviceId: string): string {
    return createHmac('sha256', this.salt)
      .update(deviceId)
      .digest('hex')
      .slice(0, 32);
  }

  deviceDir(deviceRef: string): string {
    return join(this.root, deviceRef);
  }

  /** Files and bytes the device holds against its quota. */
  usage(deviceRef: string): { files: number; bytes: number } {
    let files = 0;
    let bytes = 0;
    for (const record of this.uploads.values())
      if (record.deviceRef === deviceRef && record.state !== 'revoked') {
        files++;
        bytes += record.bytes;
      }
    return { files, bytes };
  }

  /** Synchronous: the slot and bytes are taken before the first body byte is read. */
  reserve(deviceRef: string, input: ReserveInput): ReserveResult {
    if (
      !DEVICE_REF_PATTERN.test(deviceRef) ||
      (input.kind !== 'image' && input.kind !== 'file') ||
      (input.ext !== undefined && !UPLOAD_EXTENSION_PATTERN.test(input.ext)) ||
      (input.contentLength !== undefined && !isByteCount(input.contentLength))
    )
      return { ok: false, reason: 'invalid' };
    const limit = this.kindLimit(input.kind);
    if (input.contentLength !== undefined && input.contentLength > limit)
      return { ok: false, reason: 'too-large' };
    const reservedBytes = input.contentLength ?? limit;
    if (!this.fits(deviceRef, reservedBytes, 1))
      return { ok: false, reason: 'quota' };
    const uploadId = randomUUID();
    const dir = this.deviceDir(deviceRef);
    const path = join(
      dir,
      input.ext === undefined ? uploadId : uploadId + '.' + input.ext,
    );
    this.uploads.set(uploadId, {
      uploadId,
      deviceRef,
      kind: input.kind,
      path,
      generation: this.generationOf(deviceRef),
      createdAt: this.clock.now(),
      state: 'writing',
      bytes: reservedBytes,
    });
    return { ok: true, uploadId, dir, path, reservedBytes };
  }

  /** Grows the reservation to `receivedBytes`, or tells the caller to stop reading. */
  extend(uploadId: string, receivedBytes: number): ExtendResult {
    const record = this.writable(uploadId);
    if (!record.ok) return record;
    const upload = record.upload;
    if (!isByteCount(receivedBytes)) return { ok: false, reason: 'invalid' };
    if (receivedBytes > this.kindLimit(upload.kind))
      return { ok: false, reason: 'too-large' };
    if (receivedBytes <= upload.bytes) return { ok: true };
    if (!this.fits(upload.deviceRef, receivedBytes - upload.bytes, 0))
      return { ok: false, reason: 'quota' };
    upload.bytes = receivedBytes;
    return { ok: true };
  }

  /** `writing` → `pending`. Refused without any change when the device was revoked since reservation. */
  publish(
    uploadId: string,
    result: { size: number; mediaType?: string },
  ): PublishResult {
    const record = this.writable(uploadId);
    if (!record.ok) return record;
    const upload = record.upload;
    if (
      !isByteCount(result.size) ||
      (upload.kind === 'image') !== (result.mediaType !== undefined)
    )
      return { ok: false, reason: 'invalid' };
    if (result.size > this.kindLimit(upload.kind))
      return { ok: false, reason: 'too-large' };
    if (
      result.size > upload.bytes &&
      !this.fits(upload.deviceRef, result.size - upload.bytes, 0)
    )
      return { ok: false, reason: 'quota' };
    upload.bytes = result.size;
    upload.state = 'pending';
    upload.publishedAt = this.clock.now();
    if (result.mediaType !== undefined) upload.mediaType = result.mediaType;
    return { ok: true, upload: info(upload) };
  }

  /**
   * Failure, abort or refused publish: frees the reservation, and removes the
   * partial file only when this request created it. A failed exclusive create
   * never created the file at the path, so it must not delete what is there.
   */
  abort(uploadId: string, options: { fileCreated: boolean }): void {
    const upload = this.uploads.get(uploadId);
    if (!upload || (upload.state !== 'writing' && upload.state !== 'revoked'))
      return;
    this.uploads.delete(uploadId);
    if (options.fileCreated) void this.remove(upload.path, false);
  }

  /** Validates and claims the whole ref set of one message, or changes nothing. */
  claimMessage(deviceRef: string, refs: MessageRefs): ClaimResult {
    const wanted: Array<[string, UploadKind]> = [
      ...refs.files.map((id): [string, UploadKind] => [id, 'file']),
      ...refs.images.map((id): [string, UploadKind] => [id, 'image']),
    ];
    if (wanted.length === 0) return { ok: false, reason: 'empty' };
    if (wanted.length > this.limits.messageRefs)
      return { ok: false, reason: 'too-many' };
    if (new Set(wanted.map(([id]) => id)).size !== wanted.length)
      return { ok: false, reason: 'duplicate' };
    const selected: UploadRecord[] = [];
    let total = 0;
    for (const [id, kind] of wanted) {
      const upload = this.uploads.get(id);
      if (!upload || upload.state === 'revoked')
        return { ok: false, reason: 'missing' };
      if (upload.deviceRef !== deviceRef)
        return { ok: false, reason: 'foreign' };
      if (upload.kind !== kind) return { ok: false, reason: 'wrong-kind' };
      if (upload.state !== 'pending')
        return { ok: false, reason: 'not-pending' };
      total += upload.bytes;
      selected.push(upload);
    }
    if (total > this.limits.messageBytes)
      return { ok: false, reason: 'too-large' };
    const claimId = randomUUID();
    for (const upload of selected) upload.state = 'claimed';
    this.claims.set(claimId, {
      claimId,
      deviceRef,
      claimedAt: this.clock.now(),
      uploadIds: new Set(selected.map((u) => u.uploadId)),
    });
    const claimed = (upload: UploadRecord): ClaimedUpload => ({
      uploadId: upload.uploadId,
      path: upload.path,
      size: upload.bytes,
      ...(upload.mediaType === undefined ? {} : { mediaType: upload.mediaType }),
    });
    return {
      ok: true,
      claimId,
      files: selected.filter((u) => u.kind === 'file').map(claimed),
      images: selected.filter((u) => u.kind === 'image').map(claimed),
    };
  }

  /** Images are released once their bytes are read; the frame carries the bytes. */
  releaseImages(claimId: string): void {
    const claim = this.claims.get(claimId);
    if (!claim) return;
    for (const id of [...claim.uploadIds]) {
      const upload = this.uploads.get(id);
      if (upload?.kind !== 'image') continue;
      claim.uploadIds.delete(id);
      this.releaseUpload(upload);
    }
    if (claim.uploadIds.size === 0) this.claims.delete(claimId);
  }

  /** Releases the whole claim once; every later call is a no-op. */
  releaseClaim(claimId: string): void {
    const claim = this.claims.get(claimId);
    if (!claim) return;
    this.claims.delete(claimId);
    for (const id of claim.uploadIds) {
      const upload = this.uploads.get(id);
      if (upload) this.releaseUpload(upload);
    }
    claim.uploadIds.clear();
  }

  /** Records the owning message before dispatch; observation starts here. */
  admit(claimId: string, admission: ClaimAdmission): boolean {
    const claim = this.claims.get(claimId);
    if (!claim || claim.binding) return false;
    const now = this.clock.now();
    switch (admission.method) {
      case 'chat:start':
        claim.binding = {
          method: admission.method,
          tabId: admission.tabId,
          phase: 'running',
          runningSince: now,
          sessionBound: true,
        };
        break;
      case 'chat:continue':
        claim.binding = {
          method: admission.method,
          tabId: admission.tabId,
          sessionId: admission.sessionId,
          clientMessageId: admission.clientMessageId,
          phase: 'admitted',
          sessionBound: false,
        };
        break;
      case 'agent:sendMessage':
        claim.binding = {
          method: admission.method,
          phase: 'running',
          runningSince: now,
          sessionBound: false,
        };
        break;
    }
    return true;
  }

  /** T1, T2 and reply bookkeeping. */
  observeDispatch(claimId: string, outcome: DispatchOutcome): void {
    const claim = this.claims.get(claimId);
    if (!claim) return;
    if (outcome.kind !== 'replied' || outcome.settled === true) {
      this.releaseClaim(claimId);
      return;
    }
    const binding = claim.binding;
    if (!binding) return;
    if (binding.sessionId === undefined && outcome.sessionId !== undefined)
      binding.sessionId = outcome.sessionId;
    if (outcome.queueState === 'queued') {
      if (binding.phase === 'admitted') binding.phase = 'queued';
    } else this.markRunning(binding);
  }

  /** T3 and T5, plus the last observed phase the backstop reads. */
  observeTurnState(observation: TurnStateObservation): void {
    const { event, tabId } = observation;
    const sessionId = observation.sessionId ?? event.sessionId;
    const terminal = isTerminalTurnPhase(event.phase);
    const retirement = event.retirementOnly === true;
    if (!retirement) {
      if (sessionId !== undefined && this.referenced(sessionKey(sessionId)))
        this.lastPhase.set(sessionKey(sessionId), event.phase);
      if (this.referenced(tabKey(tabId)))
        this.lastPhase.set(tabKey(tabId), event.phase);
    }
    if (!terminal && !retirement) return;
    for (const claim of [...this.claims.values()]) {
      const binding = claim.binding;
      if (!binding || !owns(binding, sessionId, tabId)) continue;
      const ownTerminal =
        binding.clientMessageId !== undefined &&
        event.consumedClientMessageId === binding.clientMessageId;
      const sessionTurnEnd =
        binding.sessionBound &&
        binding.phase === 'running' &&
        binding.runningSince !== undefined &&
        terminal &&
        !retirement &&
        event.timestamp >= binding.runningSince;
      if (ownTerminal || sessionTurnEnd) this.releaseClaim(claim.claimId);
    }
  }

  /** T4 and queue bookkeeping for `(sessionId, clientMessageId)`. */
  observeQueueState(change: QueuedFollowUpStateChange): void {
    for (const claim of [...this.claims.values()]) {
      const binding = claim.binding;
      if (
        binding?.method !== 'chat:continue' ||
        binding.sessionId !== change.sessionId ||
        binding.clientMessageId !== change.clientMessageId
      )
        continue;
      switch (change.state) {
        case 'withdrawn':
        case 'failed':
          this.releaseClaim(claim.claimId);
          break;
        case 'queued':
          if (binding.phase === 'admitted') binding.phase = 'queued';
          break;
        case 'delivered':
          this.markRunning(binding);
          break;
        case 'steered':
          this.markRunning(binding);
          binding.sessionBound = true;
          break;
      }
    }
  }

  /** T6: a failed turn releases claims that were running strictly before it. */
  observeTurnFailed(observation: TurnFailedObservation): void {
    for (const claim of [...this.claims.values()]) {
      const binding = claim.binding;
      if (
        binding?.sessionId === observation.sessionId &&
        binding.phase === 'running' &&
        binding.runningSince !== undefined &&
        binding.runningSince < observation.timestamp
      )
        this.releaseClaim(claim.claimId);
    }
  }

  /** Installs the follow-up receipt lookup the backstop needs; returns its remover. */
  useReceiptLookup(lookup: UploadReceiptLookup): () => void {
    this.receipt = lookup;
    return () => {
      if (this.receipt === lookup) this.receipt = undefined;
    };
  }

  /** The backstop: never-claimed uploads after 1 hour, writes stuck past `writingMs`, missed-terminal claims under P2-D28's conditions. */
  sweep(): void {
    const now = this.clock.now();
    for (const upload of [...this.uploads.values()]) {
      if (
        upload.state === 'pending' &&
        upload.publishedAt !== undefined &&
        now - upload.publishedAt >= this.limits.unusedMs
      )
        this.releaseUpload(upload);
      else if (
        upload.state === 'writing' &&
        now - upload.createdAt >= this.limits.writingMs
      ) {
        // A writer that never reached publish or abort. Whether it created the
        // file is unknown here; the reserved UUID name is the store's own.
        this.log.event('upload-writing-backstop', {
          deviceRef: upload.deviceRef,
          ageMs: now - upload.createdAt,
        });
        this.uploads.delete(upload.uploadId);
        void this.remove(upload.path, false);
      } else if (
        upload.state === 'revoked' &&
        now - upload.createdAt >= this.limits.unusedMs
      ) {
        this.uploads.delete(upload.uploadId);
        void this.remove(upload.path, false);
      }
    }
    for (const claim of [...this.claims.values()]) {
      const age = now - claim.claimedAt;
      if (age < this.limits.claimBackstopMs || !this.abandoned(claim)) continue;
      this.log.event('upload-claim-backstop', {
        deviceRef: claim.deviceRef,
        phase: claim.binding?.phase ?? 'unadmitted',
        ageMs: age,
      });
      this.releaseClaim(claim.claimId);
    }
    for (const key of [...this.lastPhase.keys()])
      if (!this.referenced(key)) this.lastPhase.delete(key);
  }

  /** Service start: forgets every upload, wipes the uploads root and starts the sweep. */
  start(): Promise<void> {
    this.stop();
    this.forgetAll();
    const timer = this.clock.setInterval(
      () => this.sweep(),
      this.limits.sweepIntervalMs,
    );
    timer.unref();
    this.timer = timer;
    return this.remove(this.root, true);
  }

  stop(): void {
    if (this.timer) this.clock.clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Bumps the generation first, so an in-flight write can never publish, then deletes the directory. */
  revokeDevice(deviceRef: string): Promise<void> {
    this.revokeState(deviceRef);
    return this.remove(this.deviceDir(deviceRef), true);
  }

  async revokeAll(): Promise<void> {
    const refs = [...this.generations.keys()];
    for (const ref of refs) this.revokeState(ref);
    await Promise.all(refs.map((ref) => this.remove(this.deviceDir(ref), true)));
  }

  claimSnapshot(claimId: string): UploadClaimSnapshot | undefined {
    const claim = this.claims.get(claimId);
    if (!claim) return undefined;
    const binding = claim.binding;
    return {
      claimId: claim.claimId,
      deviceRef: claim.deviceRef,
      claimedAt: claim.claimedAt,
      uploadIds: [...claim.uploadIds],
      ...(binding && {
        method: binding.method,
        tabId: binding.tabId,
        sessionId: binding.sessionId,
        clientMessageId: binding.clientMessageId,
        phase: binding.phase,
        runningSince: binding.runningSince,
      }),
    };
  }

  private kindLimit(kind: UploadKind): number {
    return kind === 'image' ? this.limits.imageBytes : this.limits.fileBytes;
  }

  private fits(deviceRef: string, extraBytes: number, extraFiles: number) {
    const used = this.usage(deviceRef);
    return (
      used.files + extraFiles <= this.limits.deviceFiles &&
      used.bytes + extraBytes <= this.limits.deviceBytes
    );
  }

  private generationOf(deviceRef: string): number {
    const generation = this.generations.get(deviceRef);
    if (generation !== undefined) return generation;
    this.generations.set(deviceRef, 0);
    return 0;
  }

  private writable(
    uploadId: string,
  ):
    | { ok: true; upload: UploadRecord }
    | { ok: false; reason: 'revoked' | 'gone' } {
    const upload = this.uploads.get(uploadId);
    if (!upload) return { ok: false, reason: 'gone' };
    if (
      upload.state === 'revoked' ||
      upload.generation !== this.generationOf(upload.deviceRef)
    )
      return { ok: false, reason: 'revoked' };
    if (upload.state !== 'writing') return { ok: false, reason: 'gone' };
    return { ok: true, upload };
  }

  private releaseUpload(upload: UploadRecord): void {
    if (this.uploads.get(upload.uploadId) !== upload) return;
    this.uploads.delete(upload.uploadId);
    void this.remove(upload.path, false);
  }

  private markRunning(binding: ClaimBinding): void {
    binding.phase = 'running';
    binding.runningSince ??= this.clock.now();
  }

  private referenced(key: string): boolean {
    for (const claim of this.claims.values()) {
      const binding = claim.binding;
      if (!binding) continue;
      if (
        (binding.sessionId !== undefined &&
          sessionKey(binding.sessionId) === key) ||
        (binding.tabId !== undefined && tabKey(binding.tabId) === key)
      )
        return true;
    }
    return false;
  }

  /** P2-D28 backstop conditions for a claim older than the backstop age. */
  private abandoned(claim: ClaimRecord): boolean {
    const binding = claim.binding;
    if (!binding) return true;
    if (binding.phase === 'queued') return false;
    if (binding.sessionId !== undefined || binding.tabId !== undefined) {
      const phase =
        (binding.sessionId === undefined
          ? undefined
          : this.lastPhase.get(sessionKey(binding.sessionId))) ??
        (binding.tabId === undefined
          ? undefined
          : this.lastPhase.get(tabKey(binding.tabId)));
      if (phase === undefined || !isTerminalTurnPhase(phase)) return false;
    }
    if (binding.clientMessageId === undefined) return true;
    if (
      !this.receipt ||
      binding.sessionId === undefined ||
      binding.tabId === undefined
    )
      return false;
    let receipt: string | undefined;
    try {
      receipt = this.receipt(
        binding.sessionId,
        binding.tabId,
        binding.clientMessageId,
      );
    } catch {
      // degradation-audit: reported - an unreadable receipt keeps the files; the failure is logged and the next sweep retries.
      this.log.event('upload-receipt-failed');
      return false;
    }
    return receipt !== 'queued' && receipt !== 'pending';
  }

  private revokeState(deviceRef: string): void {
    this.generations.set(deviceRef, this.generationOf(deviceRef) + 1);
    for (const claim of [...this.claims.values()])
      if (claim.deviceRef === deviceRef) this.claims.delete(claim.claimId);
    for (const upload of [...this.uploads.values()]) {
      if (upload.deviceRef !== deviceRef) continue;
      if (upload.state === 'writing') {
        // The writer still owns its open file; abort() removes it.
        upload.state = 'revoked';
        upload.bytes = 0;
      } else if (upload.state !== 'revoked') this.uploads.delete(upload.uploadId);
    }
  }

  private forgetAll(): void {
    for (const ref of [...this.generations.keys()]) this.revokeState(ref);
    this.claims.clear();
    this.lastPhase.clear();
  }

  private async remove(path: string, tree: boolean): Promise<void> {
    try {
      await (tree ? this.files.removeTree(path) : this.files.removeFile(path));
    } catch {
      // degradation-audit: reported - removal is retried by the startup wipe; the failure is logged without the path.
      this.log.event('upload-remove-failed', {
        kind: tree ? 'directory' : 'file',
      });
    }
  }
}

function isByteCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function info(upload: UploadRecord): UploadInfo {
  return {
    uploadId: upload.uploadId,
    kind: upload.kind,
    size: upload.bytes,
    ...(upload.mediaType === undefined ? {} : { mediaType: upload.mediaType }),
  };
}

function owns(
  binding: ClaimBinding,
  sessionId: string | undefined,
  tabId: string,
): boolean {
  return binding.sessionId !== undefined
    ? sessionId === binding.sessionId
    : binding.tabId !== undefined && tabId === binding.tabId;
}
