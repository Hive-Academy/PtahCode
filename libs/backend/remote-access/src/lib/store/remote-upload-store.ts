import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import {
  MAX_IMAGE_SIZE_BYTES,
  isTerminalTurnPhase,
  type AgentMessageEnvelopeState,
  type QueuedFollowUpStateChange,
  type TurnStateEvent,
} from '@ptah-extension/shared';
import type { Clock } from '../ports';
import type { RemoteLog } from '../log';
import { STORAGE_FILES } from '../remote-access.constants';

/**
 * Remote uploads: quota reservation, publish, atomic per-message claim and
 * message-bound retention (P2-D23, P2-D28). Every decision is synchronous, so
 * a single-threaded caller gets atomicity without a lock. File removal is the
 * only asynchronous effect; its only feedback is a failed unlink, which keeps
 * the file charged to its device until a sweep retry or a directory wipe
 * removes it.
 *
 * Release and deletion are two decisions (P2-D63). A release frees the quota
 * at once and keeps the file in the device's released pool; only the sweep
 * deletes it, `releasedMs` after the release. While a device's releases younger
 * than that exceed the released cap, the device's new reservations are refused.
 * Device revoke, a host-wide stop and an aborted write still delete at once.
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
   * A reservation still `writing` after 10 minutes loses its quota to the
   * sweep. A real upload (25 MiB at most) finishes well within that even on a
   * slow link; anything older lost its writer (a stalled or leaked request).
   * Only the writer knows whether it created the file, so the file is removed
   * by its own `abort`, never by the sweep.
   */
  writingMs: 600_000,
  /** A released file stays on disk this long before the sweep deletes it. */
  releasedMs: 86_400_000,
  /**
   * Per device, released files younger than `releasedMs`; above it new
   * reservations are refused (`quota`) until they age out.
   */
  releasedBytes: 10 * 50 * 1024 * 1024,
  releasedFiles: 10 * 10,
  /** A chat claim is probed by the sweep from 24 hours; lane claims never are. */
  claimBackstopMs: 86_400_000,
  /** A chat claim whose liveness stays unknown is collected at 7 days. */
  claimCeilingMs: 7 * 86_400_000,
  /** Files of a failed or expired lane envelope, kept outside the quota. */
  retainedBytes: 50 * 1024 * 1024,
  /** The envelope store's own retention of a terminal envelope. */
  retainedMs: 7 * 86_400_000,
  sweepIntervalMs: 60_000,
} as const;
export type UploadLimits = {
  readonly [K in keyof typeof UPLOAD_LIMITS]: number;
};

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

/**
 * `IAgentAdapter.hasLiveClientMessage`, supplied by the retention wiring.
 * `undefined` is no answer (a runtime without the probe) and keeps the claim,
 * exactly like `true`.
 */
export type UploadLivenessProbe = (
  sessionId: string,
  clientMessageId: string,
) => boolean | undefined;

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
  | {
      ok: false;
      reason: 'invalid' | 'too-large' | 'quota' | 'revoked' | 'gone';
    };
export interface UploadInfo {
  uploadId: string;
  kind: UploadKind;
  size: number;
  mediaType?: string;
}
export type PublishResult =
  | { ok: true; upload: UploadInfo }
  | {
      ok: false;
      reason: 'invalid' | 'too-large' | 'quota' | 'revoked' | 'gone';
    };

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

/** The owning message, recorded at admission (P2-D28, retention addendum §3). */
export type ClaimAdmission =
  | {
      method: 'chat:start';
      tabId: string;
      /** The start's own id (host-minted when the caller sent none); the terminal reports it. */
      clientMessageId: string;
    }
  | {
      method: 'chat:continue';
      tabId: string;
      sessionId: string;
      clientMessageId: string;
      /** A `queueIntent` repeat may share its id with a live claim (D6); the handler dedups it. */
      queueIntent?: boolean;
    }
  /** Bound to its envelope by the reply (`DispatchOutcome` `lane`). */
  | { method: 'agent:sendMessage' };
/** `held`: a plain continue waiting in the session queue behind a running turn. */
export type ClaimPhase = 'admitted' | 'queued' | 'held' | 'running';

/** T1, T2, C1 to C3 and reply bookkeeping input. */
export type DispatchOutcome =
  | {
      kind: 'failed';
      /**
       * The refusal happened before the SDK session ever started: no
       * attachment this call carried was used. Chat only (P2 round 7);
       * `agent:sendMessage` keeps its own always-unclaim rule below.
       */
      neverAdmitted?: true;
    }
  | { kind: 'cancelled'; neverAdmitted?: true }
  /** A chat reply. */
  | {
      kind: 'replied';
      sessionId?: string;
      settled?: boolean;
      queueState?: 'queued' | 'admitted';
      /** The message waits in the session queue (`held`) rather than running. */
      enqueued?: boolean;
      /** The handler matched an earlier message; this call's files were never dispatched (C2). */
      deduplicated?: boolean;
    }
  /** An `agent:sendMessage` reply (`AgentMessageOutcome`). */
  | {
      kind: 'lane';
      /** `AgentMessageOutcome.messageId`; absent when nothing was stored. */
      envelopeId?: string;
      /** The reply named an earlier envelope; this call's files were never dispatched (C3). */
      deduplicated?: boolean;
      /**
       * The envelope's state as of the reply, when known. A terminal state applies
       * L1/L2 at once: its terminal event may have fired before this binding existed.
       */
      state?: AgentMessageEnvelopeState;
    };

/** The fields of an `AgentMessageEnvelope` the release rules read (L1 to L3). */
export interface EnvelopeTransition {
  readonly id: string;
  readonly state: AgentMessageEnvelopeState;
}
/**
 * L3 result. `gone`: no claim is bound to the envelope, either because its
 * retained files were evicted or because the envelope never held remote files;
 * a Retry of an envelope that references remote uploads maps it to
 * `attachments-unavailable`. `charged: false`: the files stay in the retained
 * pool because the quota is full.
 */
export type EnvelopeReopenResult =
  { ok: true; charged: boolean } | { ok: false; reason: 'gone' };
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
  envelopeId?: string;
  phase?: ClaimPhase;
  /** Set while the claim's files sit in the retained pool, outside the quota. */
  retainedAt?: number;
  /** Retained, but its envelope was reopened: exempt from every eviction. */
  reopened?: boolean;
}

/**
 * `retained`: claimed by a failed or expired lane envelope; not charged to the quota.
 * `released`: no consumer holds it any more; not charged, deleted only by the sweep.
 */
type UploadState =
  'writing' | 'pending' | 'claimed' | 'retained' | 'released' | 'revoked';
/** A release mark: when, and the release it belongs to (one per claim). */
interface ReleaseMark {
  readonly at: number;
  readonly order: number;
}
/**
 * A write the sweep took the quota from. Kept until its writer's `abort`;
 * only the writer knows whether its file exists.
 */
interface AbandonedWrite {
  readonly path: string;
  readonly deviceRef: string;
  readonly generation: number;
  /** The reservation at the sweep: an upper bound of what the writer wrote. */
  readonly bytes: number;
}
/**
 * The owner of a file this store asked to unlink. When the unlink fails, the
 * file stays charged to the device (one file, `bytes`) until a sweep retry
 * removes it or a revoke of the device supersedes it with a directory delete.
 * `generation` is the device's generation when the file was written: a revoke
 * in between hands the file to the directory delete instead.
 */
interface FileDelete {
  readonly deviceRef: string;
  readonly generation: number;
  readonly bytes: number;
}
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
  /** Set with state `released`: the sweep deletes the file `releasedMs` after `at`. */
  released?: ReleaseMark;
}
interface ClaimBinding {
  readonly method: ClaimAdmission['method'];
  readonly tabId?: string;
  readonly clientMessageId?: string;
  /** Key of a continue; for a start, learned from the reply and used only for the probe. */
  sessionId?: string;
  envelopeId?: string;
  phase: ClaimPhase;
  /** Consumed by the session's running turn, whose terminal names another id. */
  steered?: boolean;
  /** A `chat:continue` admitted with `queueIntent`: a backend-queued follow-up. */
  readonly queueIntent?: boolean;
  /**
   * Admitted as a dedup repeat of an id that live follow-up claims hold. Until
   * its own reply resolves the dedup, no terminal, queue state or turn failure
   * binds it: those name the holder's message, not this request.
   */
  provisional?: boolean;
  /**
   * Set only by this binding's own non-deduplicated dispatch reply
   * (`observeDispatch`): it is the request the handler actually took as live,
   * never implied by admission order alone (A).
   */
  confirmed?: boolean;
  /** Admission order; among claims sharing one message key, a terminal releases the earliest. */
  readonly admittedOrder: number;
  /**
   * Outside the quota since `at`; `order` breaks ties for oldest-first
   * eviction. `reopened`: Retry made the envelope live again while its files
   * did not fit the quota. Such a claim is exempt from age and cap eviction,
   * and the envelope's next failure re-retains it on a fresh clock.
   */
  retained?: { at: number; order: number; reopened: boolean };
}
interface ClaimRecord {
  readonly claimId: string;
  readonly deviceRef: string;
  readonly claimedAt: number;
  readonly uploadIds: Set<string>;
  binding?: ClaimBinding;
}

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
  private readonly abandonedWrites = new Map<string, AbandonedWrite>();
  /** Revoked device directories whose delete failed; the sweep retries them. */
  private readonly pendingDirDeletes = new Set<string>();
  /** Individual files whose unlink failed, by path; charged to their device until the sweep's retry succeeds. */
  private readonly pendingFileDeletes = new Map<string, FileDelete>();
  private liveness?: UploadLivenessProbe;
  private retainedOrder = 0;
  private releasedOrder = 0;
  private admissionOrder = 0;
  /** A terminal naming an id with no confirmed holder yet; applied once one confirms (A). */
  private pendingTerminals = new Map<string, TurnStateObservation>();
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

  /**
   * The symlink-free real path of `path`, refusing it (`UploadPathRefused`)
   * when any ancestor under the root, or the leaf itself, is a symlink. Used
   * by the retention check before forwarding a held path on Retry (E): a
   * preflight check here cannot stop a later replacement of the same
   * component — Node has no `openat` — it only closes every substitution
   * already made before this call returns.
   */
  resolveUploadPath(path: string): Promise<string> {
    return this.guard.resolve(path);
  }

  /**
   * Files and bytes the device holds against its quota; retained and released
   * files are not charged. A file whose unlink failed is charged until the
   * sweep's retry removes it: it still occupies the disk.
   */
  usage(deviceRef: string): { files: number; bytes: number } {
    let files = 0;
    let bytes = 0;
    for (const record of this.uploads.values())
      if (
        record.deviceRef === deviceRef &&
        record.state !== 'revoked' &&
        record.state !== 'retained' &&
        record.state !== 'released'
      ) {
        files++;
        bytes += record.bytes;
      }
    for (const pending of this.pendingFileDeletes.values())
      if (pending.deviceRef === deviceRef) {
        files++;
        bytes += pending.bytes;
      }
    return { files, bytes };
  }

  /**
   * Synchronous: the slot and bytes are taken before the first body byte is
   * read. Refused (`quota`) while the device's young released pool is over the
   * released cap; a slot already granted may still grow and publish.
   */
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
    if (this.releasedPoolFull(deviceRef)) {
      this.log.event('upload-released-full', { deviceRef });
      return { ok: false, reason: 'quota' };
    }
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
   * A writer whose reservation the sweep already took (its `extend` answered
   * `gone`) still removes the file it created here.
   */
  abort(uploadId: string, options: { fileCreated: boolean }): void {
    const abandoned = this.abandonedWrites.get(uploadId);
    if (abandoned) {
      this.abandonedWrites.delete(uploadId);
      if (options.fileCreated)
        void this.remove(abandoned.path, false, undefined, abandoned);
      return;
    }
    const upload = this.uploads.get(uploadId);
    if (!upload || (upload.state !== 'writing' && upload.state !== 'revoked'))
      return;
    this.uploads.delete(uploadId);
    if (options.fileCreated)
      void this.remove(upload.path, false, undefined, upload);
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
      if (!upload || upload.state === 'revoked' || upload.state === 'released')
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
      ...(upload.mediaType === undefined
        ? {}
        : { mediaType: upload.mediaType }),
    });
    return {
      ok: true,
      claimId,
      files: selected.filter((u) => u.kind === 'file').map(claimed),
      images: selected.filter((u) => u.kind === 'image').map(claimed),
    };
  }

  /**
   * Images are released once the dispatch outcome shows the request was
   * admitted; the frame already carried the bytes. Unlike a file-backed
   * release, an image's file is deleted at once, not held for the 24h sweep.
   */
  releaseImages(claimId: string): void {
    const claim = this.claims.get(claimId);
    if (!claim) return;
    for (const id of [...claim.uploadIds]) {
      const upload = this.uploads.get(id);
      if (upload?.kind !== 'image') continue;
      claim.uploadIds.delete(id);
      this.deleteUpload(upload);
    }
    if (claim.uploadIds.size === 0) {
      this.claims.delete(claimId);
      this.dropStalePendingTerminal(claim.binding?.clientMessageId);
    }
  }

  /**
   * Releases the whole claim once; every later call is a no-op. The quota is
   * freed now; the files stay in the released pool until the sweep deletes them.
   */
  releaseClaim(claimId: string): void {
    const claim = this.claims.get(claimId);
    if (!claim) return;
    this.claims.delete(claimId);
    this.dropStalePendingTerminal(claim.binding?.clientMessageId);
    const mark = this.releaseMark();
    for (const id of claim.uploadIds) {
      const upload = this.uploads.get(id);
      if (upload) this.releaseUpload(upload, mark);
    }
    claim.uploadIds.clear();
  }

  /**
   * A pre-admission refusal (no envelope stored) never consumed the claim's
   * uploads: every upload still in the claim returns to `pending`, so the same
   * draft can resend the same `ptah-upload:<id>` references. Images return
   * too: they are inlined before dispatch but deleted only once the request
   * is admitted.
   */
  private unclaimPending(claimId: string): void {
    const claim = this.claims.get(claimId);
    if (!claim) return;
    this.claims.delete(claimId);
    this.dropStalePendingTerminal(claim.binding?.clientMessageId);
    for (const id of claim.uploadIds) {
      const upload = this.uploads.get(id);
      if (upload && upload.state === 'claimed') upload.state = 'pending';
    }
    claim.uploadIds.clear();
  }

  /**
   * A pending terminal outlives no claim of its id: once the last holder is
   * gone, a later message that reuses the id must not inherit it (A).
   */
  private dropStalePendingTerminal(clientMessageId: string | undefined): void {
    if (
      clientMessageId === undefined ||
      !this.pendingTerminals.has(clientMessageId)
    )
      return;
    for (const claim of this.claims.values())
      if (claim.binding?.clientMessageId === clientMessageId) return;
    this.pendingTerminals.delete(clientMessageId);
  }

  /**
   * Records the owning message before dispatch; observation starts here.
   * D6: refuses a chat message whose client message id a live chat claim of
   * the same tab or session already holds, whatever either method, because
   * one consumer terminal would release both. Only a `queueIntent` continue
   * may repeat the id, and only of live `queueIntent` continues on its own
   * session. A plain holder is never a dedup target: the handler refuses that
   * shape (`reusesLiveClientMessage`), and one terminal would release both.
   */
  admit(claimId: string, admission: ClaimAdmission): boolean {
    const claim = this.claims.get(claimId);
    if (!claim || claim.binding) return false;
    switch (admission.method) {
      case 'chat:start':
        if (
          this.messageHolders(
            admission.tabId,
            undefined,
            admission.clientMessageId,
          ).length > 0
        )
          return false;
        claim.binding = {
          method: admission.method,
          tabId: admission.tabId,
          clientMessageId: admission.clientMessageId,
          phase: 'admitted',
          admittedOrder: this.admissionOrder++,
        };
        break;
      case 'chat:continue': {
        const holders = this.messageHolders(
          admission.tabId,
          admission.sessionId,
          admission.clientMessageId,
        );
        const dedupRepeat =
          admission.queueIntent === true &&
          holders.every(
            (held) =>
              held.method === 'chat:continue' &&
              held.sessionId === admission.sessionId &&
              held.queueIntent === true,
          );
        if (holders.length > 0 && !dedupRepeat) return false;
        claim.binding = {
          method: admission.method,
          tabId: admission.tabId,
          sessionId: admission.sessionId,
          clientMessageId: admission.clientMessageId,
          phase: 'admitted',
          admittedOrder: this.admissionOrder++,
          ...(admission.queueIntent === true ? { queueIntent: true } : {}),
          ...(holders.length > 0 ? { provisional: true } : {}),
        };
        break;
      }
      case 'agent:sendMessage':
        claim.binding = {
          method: admission.method,
          phase: 'admitted',
          admittedOrder: this.admissionOrder++,
        };
        break;
    }
    return true;
  }

  /** T1, T2 (C1), C2, C3, the lane bind and reply bookkeeping. */
  observeDispatch(claimId: string, outcome: DispatchOutcome): void {
    const claim = this.claims.get(claimId);
    if (!claim) return;
    const binding = claim.binding;
    // `agent:sendMessage` never reaches its envelope store before a handler
    // throws (invalid params, a limit-gate error) — every such throw surfaces
    // here as `failed` with nothing stored, so the files and images go back
    // to pending, not into the 24h hold `releaseClaim` uses for a consumed
    // claim.
    if (binding?.method === 'agent:sendMessage' && outcome.kind === 'failed') {
      this.unclaimPending(claimId);
      return;
    }
    // A chat refusal before the SDK session ever started (P2 round 7):
    // nothing this call carried was used, so it returns to pending exactly
    // like the `agent:sendMessage` case above, not the 24h consumed hold.
    if (
      (outcome.kind === 'failed' || outcome.kind === 'cancelled') &&
      outcome.neverAdmitted === true
    ) {
      this.unclaimPending(claimId);
      return;
    }
    if (
      outcome.kind === 'failed' ||
      outcome.kind === 'cancelled' ||
      (outcome.kind === 'replied' && outcome.settled === true)
    ) {
      // The request reached a handler: images are consumed, not held.
      this.releaseImages(claimId);
      this.releaseClaim(claimId);
      return;
    }
    if (!binding) return;
    if (binding.method === 'agent:sendMessage') {
      // A reply without an envelope id stored nothing, so nothing was consumed.
      if (outcome.kind === 'lane' && outcome.envelopeId === undefined) {
        this.unclaimPending(claimId);
        return;
      }
      // A deduplicated reply names an earlier envelope that holds its own claim (C3).
      if (outcome.kind !== 'lane' || outcome.deduplicated === true) {
        this.releaseImages(claimId);
        this.releaseClaim(claimId);
        return;
      }
      // The envelope is stored: images are consumed, not held.
      this.releaseImages(claimId);
      // An images-only claim ends here; nothing is left to bind.
      if (!this.claims.has(claimId)) return;
      binding.envelopeId = outcome.envelopeId;
      binding.phase = 'running';
      if (outcome.state !== undefined)
        this.applyEnvelopeTerminal(claim, outcome.state);
      return;
    }
    // A lane outcome for a chat claim is a caller defect; the chat rules still apply.
    if (outcome.kind !== 'replied') return;
    if (outcome.deduplicated === true) {
      // C2: only this call's claim; the original stays bound to its own consumer.
      this.releaseImages(claimId);
      this.releaseClaim(claimId);
      return;
    }
    // The handler took this request as its own message: a dedup repeat is
    // confirmed fresh and binds to its own events from now on. Its images
    // are consumed now; an images-only claim ends here.
    this.releaseImages(claimId);
    if (!this.claims.has(claimId)) return;
    binding.provisional = undefined;
    binding.confirmed = true;
    if (binding.sessionId === undefined && outcome.sessionId !== undefined)
      binding.sessionId = outcome.sessionId;
    const pendingKey = binding.clientMessageId;
    const pending =
      pendingKey !== undefined
        ? this.pendingTerminals.get(pendingKey)
        : undefined;
    if (pendingKey !== undefined && pending) {
      const pendingSessionId = pending.sessionId ?? pending.event.sessionId;
      if (owns(binding, pendingSessionId, pending.tabId)) {
        this.pendingTerminals.delete(pendingKey);
        this.releaseClaim(claimId);
        return;
      }
    }
    if (outcome.queueState === 'queued') {
      if (binding.phase === 'admitted') binding.phase = 'queued';
    } else if (outcome.queueState !== 'admitted' && outcome.enqueued === true) {
      if (binding.phase === 'admitted') binding.phase = 'held';
    } else binding.phase = 'running';
  }

  /**
   * T3: the turn that consumed or retired a claim's own client message id
   * releases it. A continue matches by session, a start by tab (or by the
   * session its reply named); the id itself is per message. A steered
   * continue, whose consuming turn names another id, asks the liveness probe
   * at that session's next terminal. When several claims share the id (A),
   * only a confirmed binding (its own non-deduplicated reply arrived) is
   * released; a terminal whose id has no confirmed holder yet is remembered
   * and reconciled on the next confirming reply for that id. A sole
   * non-provisional holder is released by its terminal even before its reply.
   */
  observeTurnState(observation: TurnStateObservation): void {
    const { event, tabId } = observation;
    const sessionId = observation.sessionId ?? event.sessionId;
    const terminal = isTerminalTurnPhase(event.phase);
    const retirement = event.retirementOnly === true;
    if (!terminal && !retirement) return;
    const consumed = event.consumedClientMessageId;
    const matches: ClaimRecord[] = [];
    for (const claim of [...this.claims.values()]) {
      const binding = claim.binding;
      if (!binding || binding.method === 'agent:sendMessage') continue;
      if (
        consumed !== undefined &&
        binding.clientMessageId === consumed &&
        owns(binding, sessionId, tabId)
      ) {
        matches.push(claim);
      } else if (
        binding.steered === true &&
        terminal &&
        !retirement &&
        sessionId !== undefined &&
        binding.sessionId === sessionId &&
        this.consumerGone(sessionId, binding.clientMessageId)
      )
        this.releaseClaim(claim.claimId);
    }
    const consumer = this.terminalConsumer(matches);
    if (consumer) {
      this.releaseClaim(consumer.claimId);
      if (consumed !== undefined) this.pendingTerminals.delete(consumed);
    } else if (consumed !== undefined && matches.length > 0) {
      // No holder has confirmed yet (A): remember this terminal so the next
      // confirmation for the id releases at once instead of waiting for the
      // claim backstop.
      this.pendingTerminals.set(consumed, observation);
    }
  }

  /**
   * The claim a terminal for a shared id releases (A). A sole holder that is
   * not a provisional repeat is the turn's own request. Among sharers only a
   * confirmed binding (its own reply arrived) actually dispatched; an
   * admitted-but-unconfirmed sharer is never the target, whatever its
   * admission order. Among confirmed sharers (a genuine D6 dedup repeat), the
   * earliest admission releases first.
   */
  private terminalConsumer(matches: ClaimRecord[]): ClaimRecord | undefined {
    if (matches.length === 1 && matches[0].binding?.provisional !== true)
      return matches[0];
    let consumer: ClaimRecord | undefined;
    for (const claim of matches) {
      const order = claim.binding?.admittedOrder ?? Infinity;
      if (
        claim.binding?.confirmed === true &&
        (consumer === undefined ||
          order < (consumer.binding?.admittedOrder ?? Infinity))
      )
        consumer = claim;
    }
    return consumer;
  }

  /** T4 and queue bookkeeping for `(sessionId, clientMessageId)`. */
  observeQueueState(change: QueuedFollowUpStateChange): void {
    for (const claim of [...this.claims.values()]) {
      const binding = claim.binding;
      if (
        binding?.method !== 'chat:continue' ||
        binding.sessionId !== change.sessionId ||
        binding.clientMessageId !== change.clientMessageId ||
        binding.provisional === true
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
          binding.phase = 'running';
          break;
        case 'steered':
          binding.phase = 'running';
          binding.steered = true;
          break;
      }
    }
  }

  /**
   * T6 (replaced): a failed turn never releases by time. It asks the liveness
   * probe about every chat claim of that session and releases only the claims
   * whose id the probe says no live record holds.
   */
  observeTurnFailed(observation: TurnFailedObservation): void {
    for (const claim of [...this.claims.values()]) {
      const binding = claim.binding;
      if (
        binding &&
        binding.method !== 'agent:sendMessage' &&
        !binding.provisional &&
        binding.sessionId === observation.sessionId &&
        this.consumerGone(observation.sessionId, binding.clientMessageId)
      )
        this.releaseClaim(claim.claimId);
    }
  }

  /**
   * L1 and L2 for the claim bound to `envelope.id`. Idempotent: the envelope
   * store reports a terminal record again on every later write.
   */
  observeEnvelopeTerminal(envelope: EnvelopeTransition): void {
    const claim = this.laneClaim(envelope.id);
    if (claim) this.applyEnvelopeTerminal(claim, envelope.state);
  }

  /**
   * L3: Retry reopened a failed or expired envelope. Its retained files are
   * charged to the quota again when they fit. Otherwise they stay outside the
   * quota, but the claim is marked reopened on a fresh clock: the envelope is
   * live again, so neither the age nor the cap eviction may take its files.
   */
  observeEnvelopeReopened(envelope: EnvelopeTransition): EnvelopeReopenResult {
    const claim = this.laneClaim(envelope.id);
    const binding = claim?.binding;
    if (!claim || !binding) return { ok: false, reason: 'gone' };
    if (!binding.retained) return { ok: true, charged: true };
    const held = this.claimUploads(claim);
    const bytes = held.reduce((sum, upload) => sum + upload.bytes, 0);
    if (!this.fits(claim.deviceRef, bytes, held.length)) {
      binding.retained = {
        at: this.clock.now(),
        order: this.retainedOrder++,
        reopened: true,
      };
      return { ok: true, charged: false };
    }
    for (const upload of held) upload.state = 'claimed';
    binding.retained = undefined;
    return { ok: true, charged: true };
  }

  /** Installs the liveness probe that T6 and the backstop ask; returns its remover. */
  useLivenessProbe(probe: UploadLivenessProbe): () => void {
    this.liveness = probe;
    return () => {
      if (this.liveness === probe) this.liveness = undefined;
    };
  }

  /**
   * The backstop and the only deleter of released files: never-claimed
   * uploads after `unusedMs`; the quota of writes stuck past `writingMs`;
   * released files past `releasedMs`; retained files past `retainedMs`, unless their
   * envelope was reopened; and the release of unbound claims past
   * `claimBackstopMs`, and of chat claims past `claimBackstopMs` whose consumer
   * the probe says is gone, or past `claimCeilingMs` when it cannot say.
   * Lane claims are never collected by time. A path a writer may have created
   * (a `writing` or `revoked` record, an abandoned write) is never unlinked
   * here: only the writer's own `abort` knows whether the file exists.
   */
  sweep(): void {
    const now = this.clock.now();
    for (const upload of [...this.uploads.values()]) {
      if (
        upload.state === 'pending' &&
        upload.publishedAt !== undefined &&
        now - upload.publishedAt >= this.limits.unusedMs
      )
        this.deleteUpload(upload);
      else if (
        upload.state === 'writing' &&
        now - upload.createdAt >= this.limits.writingMs
      ) {
        // A writer that never reached publish or abort. Only it knows whether
        // its exclusive create made the file, so the sweep frees the quota and
        // leaves the path to the writer's abort (its next extend says `gone`).
        // The entry is kept until that abort, however late it comes.
        this.log.event('upload-writing-backstop', {
          deviceRef: upload.deviceRef,
          ageMs: now - upload.createdAt,
        });
        this.uploads.delete(upload.uploadId);
        this.abandonedWrites.set(upload.uploadId, {
          path: upload.path,
          deviceRef: upload.deviceRef,
          generation: upload.generation,
          bytes: upload.bytes,
        });
      } else if (
        upload.state === 'released' &&
        upload.released !== undefined &&
        now - upload.released.at >= this.limits.releasedMs
      )
        this.deleteUpload(upload);
    }
    for (const claim of [...this.claims.values()]) {
      const binding = claim.binding;
      if (binding?.retained) {
        if (
          !binding.retained.reopened &&
          now - binding.retained.at >= this.limits.retainedMs
        )
          this.evictRetained(claim, 'age');
        continue;
      }
      if (binding?.method === 'agent:sendMessage') continue;
      const age = now - claim.claimedAt;
      if (age < this.limits.claimBackstopMs) continue;
      let reason: 'unadmitted' | 'consumer-gone' | 'ceiling';
      if (!binding) reason = 'unadmitted';
      else if (
        binding.sessionId !== undefined &&
        this.consumerGone(binding.sessionId, binding.clientMessageId)
      )
        reason = 'consumer-gone';
      else if (age >= this.limits.claimCeilingMs) reason = 'ceiling';
      else continue;
      this.log.event('upload-claim-backstop', {
        deviceRef: claim.deviceRef,
        phase: binding?.phase ?? 'unadmitted',
        reason,
        ageMs: age,
      });
      this.releaseClaim(claim.claimId);
    }
    // A failed revoke delete is retried only while nothing uses the directory
    // again: a new reservation or a late writer may own a path inside it.
    for (const ref of [...this.pendingDirDeletes]) {
      const dir = this.deviceDir(ref);
      const stillUsed =
        [...this.uploads.values()].some((u) => u.deviceRef === ref) ||
        [...this.abandonedWrites.values()].some((w) => dirname(w.path) === dir);
      if (stillUsed) continue;
      void this.remove(dir, true, ref);
    }
    // A failed file unlink is retried only while no record owns the path: an
    // exclusive create by a new reservation or a late writer may hold it.
    for (const [path, pending] of [...this.pendingFileDeletes]) {
      const owned =
        [...this.uploads.values()].some((u) => u.path === path) ||
        [...this.abandonedWrites.values()].some((w) => w.path === path);
      if (owned) continue;
      void this.remove(path, false, undefined, pending);
    }
  }

  /**
   * Service start: forgets every upload, wipes the uploads root and starts the sweep.
   * Rejects, with the sweep stopped again, when the root cannot be wiped: uploads of an
   * earlier process would otherwise stay on disk while remote access reports enabled.
   */
  async start(): Promise<void> {
    this.stop();
    this.forgetAll();
    const timer = this.clock.setInterval(
      () => this.sweep(),
      this.limits.sweepIntervalMs,
    );
    timer.unref();
    this.timer = timer;
    try {
      await this.files.removeTree(this.root);
    } catch (error) {
      if (this.timer === timer) this.stop();
      this.log.event('upload-remove-failed', { kind: 'directory' });
      throw error;
    }
  }

  stop(): void {
    if (this.timer) this.clock.clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Bumps the generation first, so an in-flight write can never publish, then deletes the directory. */
  revokeDevice(deviceRef: string): Promise<void> {
    this.revokeState(deviceRef);
    return this.remove(this.deviceDir(deviceRef), true, deviceRef);
  }

  async revokeAll(): Promise<void> {
    const refs = [...this.generations.keys()];
    for (const ref of refs) this.revokeState(ref);
    await Promise.all(
      refs.map((ref) => this.remove(this.deviceDir(ref), true, ref)),
    );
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
        envelopeId: binding.envelopeId,
        phase: binding.phase,
        retainedAt: binding.retained?.at,
        reopened: binding.retained?.reopened,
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

  /** Frees the quota and keeps the file for the sweep; never unlinks. */
  private releaseUpload(upload: UploadRecord, mark: ReleaseMark): void {
    if (
      this.uploads.get(upload.uploadId) !== upload ||
      upload.state === 'released'
    )
      return;
    upload.state = 'released';
    upload.released = mark;
  }

  private releaseMark(): ReleaseMark {
    return { at: this.clock.now(), order: this.releasedOrder++ };
  }

  /** Sweep only: forgets the upload and unlinks its file. */
  private deleteUpload(upload: UploadRecord): void {
    if (this.uploads.get(upload.uploadId) !== upload) return;
    this.uploads.delete(upload.uploadId);
    void this.remove(upload.path, false, undefined, upload);
  }

  /**
   * The device's released pool, counting only releases still inside their
   * `releasedMs` hold, exceeds `releasedBytes` or `releasedFiles`. Such releases
   * may not be deleted yet, so the device may not add files until they age out.
   */
  private releasedPoolFull(deviceRef: string): boolean {
    const now = this.clock.now();
    let files = 0;
    let bytes = 0;
    for (const upload of this.uploads.values())
      if (
        upload.deviceRef === deviceRef &&
        upload.state === 'released' &&
        upload.released !== undefined &&
        now - upload.released.at < this.limits.releasedMs
      ) {
        files++;
        bytes += upload.bytes;
      }
    return (
      files > this.limits.releasedFiles || bytes > this.limits.releasedBytes
    );
  }

  /**
   * True only when the probe definitively answers that no live record holds
   * the id. No probe, no id, an unanswered probe (`undefined`) or a throw all
   * keep the claim: unknown is never treated as gone.
   */
  private consumerGone(
    sessionId: string,
    clientMessageId: string | undefined,
  ): boolean {
    if (!this.liveness || clientMessageId === undefined) return false;
    let live: boolean | undefined;
    try {
      live = this.liveness(sessionId, clientMessageId);
    } catch {
      // degradation-audit: reported - an unreadable probe keeps the files; the failure is logged and the next trigger asks again.
      this.log.event('upload-liveness-failed');
      return false;
    }
    return live === false;
  }

  /**
   * D6: the live chat claims, start or continue, that already hold
   * `clientMessageId` on `tabId` or on `sessionId`. T3 matches a start by its
   * tab, so a shared id on one tab would let one terminal release both.
   */
  private messageHolders(
    tabId: string,
    sessionId: string | undefined,
    clientMessageId: string,
  ): ClaimBinding[] {
    const holders: ClaimBinding[] = [];
    for (const claim of this.claims.values()) {
      const binding = claim.binding;
      if (
        binding !== undefined &&
        binding.method !== 'agent:sendMessage' &&
        binding.clientMessageId === clientMessageId &&
        (binding.tabId === tabId ||
          (sessionId !== undefined && binding.sessionId === sessionId))
      )
        holders.push(binding);
    }
    return holders;
  }

  private laneClaim(envelopeId: string): ClaimRecord | undefined {
    for (const claim of this.claims.values())
      if (
        claim.binding?.method === 'agent:sendMessage' &&
        claim.binding.envelopeId === envelopeId
      )
        return claim;
    return undefined;
  }

  private claimUploads(claim: ClaimRecord): UploadRecord[] {
    const held: UploadRecord[] = [];
    for (const id of claim.uploadIds) {
      const upload = this.uploads.get(id);
      if (upload) held.push(upload);
    }
    return held;
  }

  /** L1 (`settled`, `cancelled`) and L2 (`failed`, `expired`); other states keep the claim. */
  private applyEnvelopeTerminal(
    claim: ClaimRecord,
    state: AgentMessageEnvelopeState,
  ): void {
    if (state === 'settled' || state === 'cancelled')
      this.releaseClaim(claim.claimId);
    else if (state === 'failed' || state === 'expired') this.retain(claim);
  }

  /**
   * L2: frees the quota at once and keeps the files in the device's retained
   * pool, releasing whole claims oldest first while the pool exceeds
   * `retainedBytes` or `deviceFiles` (the same per-device file-count cap the
   * active quota uses) — a run of empty or small failed uploads must still
   * evict on count, not just payload size. A reopened claim is never
   * released by either cap; its bytes and files still count. Already
   * retained and not reopened: no change, because the envelope store repeats
   * a terminal record on every later write and the age must not reset.
   * Reopened: the envelope failed again, so a fresh clock.
   */
  private retain(claim: ClaimRecord): void {
    const binding = claim.binding;
    if (!binding || (binding.retained && !binding.retained.reopened)) return;
    for (const upload of this.claimUploads(claim)) upload.state = 'retained';
    binding.retained = {
      at: this.clock.now(),
      order: this.retainedOrder++,
      reopened: false,
    };
    const pool: Array<{
      claim: ClaimRecord;
      order: number;
      bytes: number;
      files: number;
      reopened: boolean;
    }> = [];
    let bytes = 0;
    let files = 0;
    for (const held of this.claims.values()) {
      const retained = held.binding?.retained;
      if (held.deviceRef !== claim.deviceRef || !retained) continue;
      const uploads = this.claimUploads(held);
      const size = uploads.reduce((n, u) => n + u.bytes, 0);
      pool.push({
        claim: held,
        order: retained.order,
        bytes: size,
        files: uploads.length,
        reopened: retained.reopened,
      });
      bytes += size;
      files += uploads.length;
    }
    pool.sort((a, b) => a.order - b.order);
    for (const oldest of pool) {
      if (bytes <= this.limits.retainedBytes && files <= this.limits.deviceFiles)
        break;
      if (oldest.reopened) continue;
      bytes -= oldest.bytes;
      files -= oldest.files;
      this.evictRetained(oldest.claim, 'cap');
    }
  }

  /**
   * `cap` (from `retain`): a release; the files join the released pool.
   * `age` (sweep only): the 7-day window has passed, so the files go now.
   */
  private evictRetained(claim: ClaimRecord, reason: 'age' | 'cap'): void {
    const since = claim.binding?.retained?.at;
    this.log.event('upload-retained-evicted', {
      deviceRef: claim.deviceRef,
      reason,
      ...(since === undefined ? {} : { ageMs: this.clock.now() - since }),
    });
    if (reason === 'cap') {
      this.releaseClaim(claim.claimId);
      return;
    }
    this.claims.delete(claim.claimId);
    for (const upload of this.claimUploads(claim)) this.deleteUpload(upload);
    claim.uploadIds.clear();
  }

  private revokeState(deviceRef: string): void {
    this.generations.set(deviceRef, this.generationOf(deviceRef) + 1);
    // The directory delete that follows every revoke (or its retry, or the
    // startup wipe) supersedes the device's failed file unlinks.
    for (const [path, pending] of [...this.pendingFileDeletes])
      if (pending.deviceRef === deviceRef) this.pendingFileDeletes.delete(path);
    for (const claim of [...this.claims.values()])
      if (claim.deviceRef === deviceRef) this.claims.delete(claim.claimId);
    for (const upload of [...this.uploads.values()]) {
      if (upload.deviceRef !== deviceRef) continue;
      if (upload.state === 'writing') {
        // The writer still owns its open file; abort() removes it.
        upload.state = 'revoked';
        upload.bytes = 0;
      } else if (upload.state !== 'revoked')
        this.uploads.delete(upload.uploadId);
    }
  }

  private forgetAll(): void {
    for (const ref of [...this.generations.keys()]) this.revokeState(ref);
    this.claims.clear();
  }

  /**
   * `retryDeviceRef`: a revoked device's directory, retried by the sweep until it goes.
   * `retryFile`: the owner of a single file, kept charged and retried by the
   * sweep until the unlink succeeds, unless a revoke since then hands the file
   * to the device's directory delete.
   */
  private async remove(
    path: string,
    tree: boolean,
    retryDeviceRef?: string,
    retryFile?: FileDelete,
  ): Promise<void> {
    try {
      await (tree ? this.files.removeTree(path) : this.files.removeFile(path));
      if (retryDeviceRef !== undefined)
        this.pendingDirDeletes.delete(retryDeviceRef);
      if (retryFile !== undefined) this.pendingFileDeletes.delete(path);
    } catch {
      // degradation-audit: reported - a revoked device directory and a file of a live device generation are retried by the sweep, any other removal by the startup wipe; the failure is logged without the path.
      if (retryDeviceRef !== undefined)
        this.pendingDirDeletes.add(retryDeviceRef);
      if (
        retryFile !== undefined &&
        retryFile.generation === this.generationOf(retryFile.deviceRef)
      )
        this.pendingFileDeletes.set(path, {
          deviceRef: retryFile.deviceRef,
          generation: retryFile.generation,
          bytes: retryFile.bytes,
        });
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

/** T3 scope: a continue by its session; a start by its tab, or by the session its reply named. */
function owns(
  binding: ClaimBinding,
  sessionId: string | undefined,
  tabId: string,
): boolean {
  if (binding.method === 'chat:start')
    return (
      tabId === binding.tabId ||
      (binding.sessionId !== undefined && sessionId === binding.sessionId)
    );
  return binding.sessionId !== undefined && sessionId === binding.sessionId;
}
