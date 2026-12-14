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
  | { kind: 'failed' }
  | { kind: 'cancelled' }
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
}

/** `retained`: claimed by a failed or expired lane envelope; not charged to the quota. */
type UploadState = 'writing' | 'pending' | 'claimed' | 'retained' | 'revoked';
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
  /** Key of a continue; for a start, learned from the reply and used only for the probe. */
  sessionId?: string;
  envelopeId?: string;
  phase: ClaimPhase;
  /** Consumed by the session's running turn, whose terminal names another id. */
  steered?: boolean;
  /** In the retained pool since `at`; `order` breaks ties for oldest-first eviction. */
  retained?: { at: number; order: number };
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
  private liveness?: UploadLivenessProbe;
  private retainedOrder = 0;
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

  /** Files and bytes the device holds against its quota; retained files are not charged. */
  usage(deviceRef: string): { files: number; bytes: number } {
    let files = 0;
    let bytes = 0;
    for (const record of this.uploads.values())
      if (
        record.deviceRef === deviceRef &&
        record.state !== 'revoked' &&
        record.state !== 'retained'
      ) {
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

  /**
   * Records the owning message before dispatch; observation starts here.
   * D6: refuses a continue whose `(sessionId, clientMessageId)` a live claim
   * already holds unless it is a `queueIntent` repeat, because one consumer
   * terminal would release both.
   */
  admit(claimId: string, admission: ClaimAdmission): boolean {
    const claim = this.claims.get(claimId);
    if (!claim || claim.binding) return false;
    switch (admission.method) {
      case 'chat:start':
        claim.binding = {
          method: admission.method,
          tabId: admission.tabId,
          clientMessageId: admission.clientMessageId,
          phase: 'admitted',
        };
        break;
      case 'chat:continue':
        if (
          admission.queueIntent !== true &&
          this.holdsMessage(admission.sessionId, admission.clientMessageId)
        )
          return false;
        claim.binding = {
          method: admission.method,
          tabId: admission.tabId,
          sessionId: admission.sessionId,
          clientMessageId: admission.clientMessageId,
          phase: 'admitted',
        };
        break;
      case 'agent:sendMessage':
        claim.binding = { method: admission.method, phase: 'admitted' };
        break;
    }
    return true;
  }

  /** T1, T2 (C1), C2, C3, the lane bind and reply bookkeeping. */
  observeDispatch(claimId: string, outcome: DispatchOutcome): void {
    const claim = this.claims.get(claimId);
    if (!claim) return;
    if (
      outcome.kind === 'failed' ||
      outcome.kind === 'cancelled' ||
      (outcome.kind === 'replied' && outcome.settled === true)
    ) {
      this.releaseClaim(claimId);
      return;
    }
    const binding = claim.binding;
    if (!binding) return;
    if (binding.method === 'agent:sendMessage') {
      // A reply without an envelope id stored nothing; a deduplicated one
      // names an earlier envelope that holds its own claim (C3).
      if (
        outcome.kind !== 'lane' ||
        outcome.envelopeId === undefined ||
        outcome.deduplicated === true
      ) {
        this.releaseClaim(claimId);
        return;
      }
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
      this.releaseClaim(claimId);
      return;
    }
    if (binding.sessionId === undefined && outcome.sessionId !== undefined)
      binding.sessionId = outcome.sessionId;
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
   * at that session's next terminal.
   */
  observeTurnState(observation: TurnStateObservation): void {
    const { event, tabId } = observation;
    const sessionId = observation.sessionId ?? event.sessionId;
    const terminal = isTerminalTurnPhase(event.phase);
    const retirement = event.retirementOnly === true;
    if (!terminal && !retirement) return;
    const consumed = event.consumedClientMessageId;
    for (const claim of [...this.claims.values()]) {
      const binding = claim.binding;
      if (!binding || binding.method === 'agent:sendMessage') continue;
      if (
        consumed !== undefined &&
        binding.clientMessageId === consumed &&
        owns(binding, sessionId, tabId)
      )
        this.releaseClaim(claim.claimId);
      else if (
        binding.steered === true &&
        terminal &&
        !retirement &&
        sessionId !== undefined &&
        binding.sessionId === sessionId &&
        this.consumerGone(sessionId, binding.clientMessageId)
      )
        this.releaseClaim(claim.claimId);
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
   * charged to the quota again when they fit; otherwise they stay retained and
   * nothing is deleted.
   */
  observeEnvelopeReopened(envelope: EnvelopeTransition): EnvelopeReopenResult {
    const claim = this.laneClaim(envelope.id);
    const binding = claim?.binding;
    if (!claim || !binding) return { ok: false, reason: 'gone' };
    if (!binding.retained) return { ok: true, charged: true };
    const held = this.claimUploads(claim);
    const bytes = held.reduce((sum, upload) => sum + upload.bytes, 0);
    if (!this.fits(claim.deviceRef, bytes, held.length))
      return { ok: true, charged: false };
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
   * The backstop: never-claimed uploads after `unusedMs`, writes stuck past
   * `writingMs`, retained files past `retainedMs`, unbound claims past
   * `claimBackstopMs`, and chat claims past `claimBackstopMs` whose consumer
   * the probe says is gone, or past `claimCeilingMs` when it cannot say.
   * Lane claims are never collected by time.
   */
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
      const binding = claim.binding;
      if (binding?.retained) {
        if (now - binding.retained.at >= this.limits.retainedMs)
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
    await Promise.all(
      refs.map((ref) => this.remove(this.deviceDir(ref), true)),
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

  /** D6: a live continue claim already bound to `(sessionId, clientMessageId)`. */
  private holdsMessage(sessionId: string, clientMessageId: string): boolean {
    for (const claim of this.claims.values()) {
      const binding = claim.binding;
      if (
        binding?.method === 'chat:continue' &&
        binding.sessionId === sessionId &&
        binding.clientMessageId === clientMessageId
      )
        return true;
    }
    return false;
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
   * pool, evicting whole claims oldest first while the pool exceeds
   * `retainedBytes`. Already retained: no change, so the age is not reset.
   */
  private retain(claim: ClaimRecord): void {
    const binding = claim.binding;
    if (!binding || binding.retained) return;
    for (const upload of this.claimUploads(claim)) upload.state = 'retained';
    binding.retained = { at: this.clock.now(), order: this.retainedOrder++ };
    const pool: Array<{ claim: ClaimRecord; order: number; bytes: number }> =
      [];
    let bytes = 0;
    for (const held of this.claims.values()) {
      const retained = held.binding?.retained;
      if (held.deviceRef !== claim.deviceRef || !retained) continue;
      const size = this.claimUploads(held).reduce((n, u) => n + u.bytes, 0);
      pool.push({ claim: held, order: retained.order, bytes: size });
      bytes += size;
    }
    pool.sort((a, b) => a.order - b.order);
    for (const oldest of pool) {
      if (bytes <= this.limits.retainedBytes) break;
      bytes -= oldest.bytes;
      this.evictRetained(oldest.claim, 'cap');
    }
  }

  private evictRetained(claim: ClaimRecord, reason: 'age' | 'cap'): void {
    const since = claim.binding?.retained?.at;
    this.log.event('upload-retained-evicted', {
      deviceRef: claim.deviceRef,
      reason,
      ...(since === undefined ? {} : { ageMs: this.clock.now() - since }),
    });
    this.releaseClaim(claim.claimId);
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
      } else if (upload.state !== 'revoked')
        this.uploads.delete(upload.uploadId);
    }
  }

  private forgetAll(): void {
    for (const ref of [...this.generations.keys()]) this.revokeState(ref);
    this.claims.clear();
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
