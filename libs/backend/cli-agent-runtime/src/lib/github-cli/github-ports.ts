import type { SpawnLaunchGuard } from '@ptah-extension/platform-core';

/** webContents lifetime. A successor window never inherits the owner's records. */
export type OwnerWindowId = number;

/** Advance on auth transitions, observed identity changes and loss of verification. */
export type AccountGeneration = number;

export interface OwnedProcess {
  /** Both pipes stream raw bytes through close, including after a deadline. */
  readonly stdout: AsyncIterable<Uint8Array>;
  readonly stderr: AsyncIterable<Uint8Array>;
  /** Reports child close or definite non-start. Normal POSIX completion also needs
   * an absent group before lease release. After a failed stop, a late close starts one
   * new confirmation of the same tree, and only its result can lift the fence.
   * `hostStopped` marks a stop request before the child ended. Its code then proves
   * nothing: `taskkill /F` ends a child with code 1, not with a signal.
   */
  readonly end: Promise<
    | { kind: 'closed'; code: number | null; hostStopped?: true }
    | { kind: 'not-started'; errorCode?: string }
  >;
  /** Confirm non-start or close and successful tree termination (also ESRCH for a POSIX group).
   * After 10s without proof, retain the lease, running slot and scratch folder.
   * A subsequent stop may confirm only the original owned tree.
   */
  stop(): Promise<'confirmed' | 'unconfirmed'>;
}

export interface GhProcessPort {
  /** Register synchronously. Launch an absolute executable without a shell in the sanitized env.
   * Write the payload then close stdin, or close immediately when omitted. Abort requests stop.
   */
  start(input: {
    path: string;
    args: readonly string[];
    cwd: string;
    env: Readonly<Record<string, string | undefined>>;
    guard?: SpawnLaunchGuard;
    stdin?: string | Uint8Array;
    signal: AbortSignal;
  }): OwnedProcess;
  /** Fence new stages and initiate every owned stop before awaiting any result. */
  terminateAll(): Promise<Awaited<ReturnType<OwnedProcess['stop']>>>;
  /** Retry stop() on every currently fenced handle, or confirm immediately when none exist. */
  retryFenced(): Promise<Awaited<ReturnType<OwnedProcess['stop']>>>;
  /** Synchronously report whether any handle is currently fenced. */
  hasFenced?(): boolean;
  /** Report an unconfirmed stop, and the end of the last fence. Returns the unsubscribe function. */
  onFenceChange?(listener: () => void): () => void;
}

export interface GhRequestPort {
  /** One credential-free GET. Return redirects untouched so the caller validates every hop. */
  request(
    url: string,
    signal: AbortSignal,
  ): Promise<{
    status: number;
    location?: string;
    body: AsyncIterable<Uint8Array>;
  }>;
}

export interface GhUseLease {
  /** Release once on confirmed non-start or safe close. Timeout alone retains the fence. */
  release(): void;
}

export interface GhUseLockPort {
  /** Hold before resolution through the end of every child using the executable or helper. */
  acquireShared(signal: AbortSignal): Promise<GhUseLease>;
  /** Update and recovery wait for all readers. Their internal probes use this lease. */
  acquireExclusive(signal: AbortSignal): Promise<GhUseLease>;
}

export type GhResolution =
  | {
      kind: 'ready';
      path: string;
      version: string;
      origin: 'user' | 'ptah';
      guard: SpawnLaunchGuard;
    }
  | { kind: 'too-old'; path: string; version: string; guard: SpawnLaunchGuard }
  | { kind: 'missing' }
  | { kind: 'failed'; reason: 'timeout' | 'spawn-failed' | 'unparseable' };

export interface GhResolverPort {
  /** Resolve under the caller's lease. acceptOld permits the PR reader to use the
   * guarded path from a too-old result while preserving its actual classification.
   */
  resolve(options: {
    acceptOld?: boolean;
    signal: AbortSignal;
  }): Promise<GhResolution>;
  /** Drop cached evidence after installation, explicit refresh or a launch guard refusal. */
  invalidate(): void;
}

export interface FolderPickerPort {
  /** A dismissed native directory picker returns null. */
  chooseDirectory(ownerWindowId: OwnerWindowId): Promise<string | null>;
  /** Reveal only the owner record's validated local path. */
  showFolder(ownerWindowId: OwnerWindowId, path: string): Promise<boolean>;
}

export interface ExternalPagePort {
  /** Open a host-validated GitHub or Git download URL after an explicit action. */
  open(ownerWindowId: OwnerWindowId, url: string): Promise<boolean>;
}

export interface MainWindowPort {
  mainWindowId(): OwnerWindowId | null;
  /** Capture the current document now. Recheck window and document when invoking the callback. */
  captureDelivery(ownerWindowId: OwnerWindowId): (deliver: () => void) => void;
  onReload(listener: (ownerWindowId: OwnerWindowId) => void): () => void;
  onDestroyed(listener: (ownerWindowId: OwnerWindowId) => void): () => void;
}

export interface GhRepository {
  nodeId: string;
  ownerId: string;
  url: string;
  owner: string;
  name: string;
  visibility: 'private' | 'public' | 'internal';
  canPush: boolean;
  empty: boolean;
  pushedAt: string | null;
}

type RepositoryName = Pick<GhRepository, 'owner' | 'name'>;
type ObservedRepository = Pick<
  GhRepository,
  'owner' | 'name' | 'url' | 'visibility'
>;

export interface GhCreateInput extends RepositoryName {
  actorId: string;
  login: string;
  accountGeneration: AccountGeneration;
  ownerId: string;
  ownerKind: 'user' | 'organization';
  requestId: string;
  description?: string;
  visibility: Exclude<GhRepository['visibility'], 'internal'>;
}

export type GhApiResult<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'http'; status: number }
  | {
      kind: 'network' | 'timeout' | 'cancelled' | 'stop-failed' | 'unreadable';
    };

/** Evidence from exactly one dispatch. Observed fields describe the returned candidate.
 * Contradictions permanently disqualify that attempt from credit or automatic clone.
 */
export type GhCreateOutcome =
  /** Proven: no request started. Cancelled, stale or not launched. */
  | {
      kind: 'not-dispatched';
      reason: 'cancelled' | 'stale' | 'spawn-failed' | 'stop-failed';
    }
  | {
      kind: 'not-dispatched';
      reason: 'api-failed';
      failure: Exclude<GhApiResult<never>, { kind: 'ok' }>;
    }
  | {
      kind: 'created';
      repository: ObservedRepository & Pick<GhRepository, 'nodeId' | 'ownerId'>;
      verifiedActorId: string;
    }
  | {
      kind: 'refused';
      code:
        | 'invalid-name'
        | 'signed-out'
        | 'rate-limited'
        | 'owner-denied'
        | 'name-taken'
        | 'visibility-forbidden'
        | 'create-rejected';
    }
  | {
      kind: 'unconfirmed';
      repositoryId?: string;
      verifiedActorId?: string;
      observed?: ObservedRepository;
      contradiction: boolean;
      stopFailed?: boolean;
    };

export interface GithubApiPort {
  identity(
    signal: AbortSignal,
  ): Promise<GhApiResult<{ login: string; nodeId: string }>>;
  repository(
    ref: RepositoryName | Pick<GhRepository, 'nodeId'>,
    signal: AbortSignal,
  ): Promise<GhApiResult<GhRepository>>;
  activeMembership(
    org: string,
    signal: AbortSignal,
  ): Promise<GhApiResult<{ active: boolean; ownerId: string }>>;
  /**
   * One explicit request, one dispatch. `beforeDispatch` counts only until the
   * write starts: check it directly before the launch. After the launch it must
   * not stop the request. Classify any possible write under the API deadline.
   */
  createRepository(
    input: GhCreateInput,
    beforeDispatch: AbortSignal,
  ): Promise<GhCreateOutcome>;
}

/** Compare all three fields before use, publication or recursive scratch cleanup. */
export interface FolderIdentity {
  readonly realPath: string;
  readonly dev: bigint;
  readonly ino: bigint;
}

export interface DestinationGrant {
  readonly destinationId: string;
  readonly ownerWindowId: OwnerWindowId;
  readonly parent: FolderIdentity;
}

/** Host-issued choice from a verified read. Recheck generation and membership at dispatch. */
export interface OwnerChoiceGrant extends Pick<
  GhCreateInput,
  'owner' | 'ownerKind' | 'ownerId' | 'actorId' | 'login' | 'accountGeneration'
> {
  readonly ownerWindowId: OwnerWindowId;
  readonly ownerChoiceId: string;
}

/** Single use, consumed atomically with a new explicit request for the same target. */
export interface RetryGrant extends Pick<
  GhCreateInput,
  'actorId' | 'accountGeneration' | 'owner' | 'name' | 'visibility'
> {
  readonly retryId: string;
  readonly ownerWindowId: OwnerWindowId;
}

export interface CreateAttempt {
  readonly operationId: string;
  readonly ownerWindowId: OwnerWindowId;
  readonly input: Readonly<GhCreateInput>;
  /** Pending until classified. Preserve trusted IDs, actor proof and contradictions together. */
  outcome?: GhCreateOutcome;
}

/** One host-lifetime block per lower-case owner/name across all accounts and windows. */
export interface OwnerNameBlock extends RepositoryName {
  readonly attempts: CreateAttempt[];
  retryGrant?: RetryGrant;
}

type CreateRefusal = Extract<GhCreateOutcome, { kind: 'refused' }>['code'];

export interface CloneProgress {
  readonly phase: 'receiving' | 'resolving' | 'checkout';
  readonly percent: number;
  readonly received?: string;
}

export interface OperationRecord {
  readonly operationId: string;
  readonly requestId: string;
  readonly ownerWindowId: OwnerWindowId;
  readonly accountGeneration: AccountGeneration;
  readonly actorId: string;
  readonly login: string;
  readonly kind: 'clone' | 'create' | 'clone-created';
  state:
    | 'running'
    | 'cancelling'
    | 'stop-failed'
    | 'succeeded'
    | 'cancelled'
    | 'failed'
    | 'unconfirmed';
  stage: 'resolve' | 'create' | 'clone';
  repository: RepositoryName;
  childPath: string;
  parent: FolderIdentity;
  staging?: FolderIdentity;
  checkout?: FolderIdentity;
  retainedPath?: string;
  remote?: {
    repository: Extract<GhCreateOutcome, { kind: 'created' }>['repository'];
    createdByPtah: boolean;
  };
  empty?: boolean;
  failure?: {
    code:
      | CreateRefusal
      | 'network'
      | 'timeout'
      | 'no-access'
      | 'git-missing'
      | 'gh-missing'
      | 'busy'
      | 'invalid-target'
      | 'destination-expired'
      | 'destination-not-writable'
      | 'target-exists'
      | 'target-changed'
      | 'path-too-long'
      | 'disk-full'
      | 'identity-changed'
      | 'create-unconfirmed'
      | 'clone-failed'
      | 'stop-failed'
      | 'unexpected';
    repository?: RepositoryName;
    childPath?: string;
    operationId?: string;
  };
  /** Set at the start of the clone stage. */
  cloneStartedAt?: number;
  cloneProgress?: CloneProgress;
  readonly createAttempts: CreateAttempt[];
  createCheck?: 'created' | 'namesake' | 'retry-allowed' | 'unknown';
  opened: boolean;
  access:
    | 'not-checked'
    | 'checking'
    | 'verified'
    | 'read-only'
    | 'empty'
    | 'needs-setup'
    /** The user allowed the change, and nothing changed. The question stays open. */
    | 'setup-failed'
    /** The user allowed the change. Git settings may have changed, and access is not proven. */
    | 'setup-incomplete'
    | 'declined'
    | 'foreign-helper'
    | 'inconclusive';
  /** Revoke on destruction. Only the owner can answer for the active, verified checkout. */
  questionOpen: boolean;
  manualGitCommand?: string;
}
