/**
 * Bot memory ownership contracts.
 *
 * Two host-only paths reach the memory store. The ordinary path keeps the
 * optional-argument ports (`IMemoryReader`, `IMemoryLister`,
 * `IMemoryUsageRecorder`) and always means the unowned partition. The bot path
 * goes through `IBotMemoryAccess`, whose every method requires an
 * `AdmittedBotAccess` minted by `IBotMemoryAdmission`. Nothing here is parsed
 * from tool arguments, RPC params or hook payloads.
 */

import type { BotMemoryScope } from '@ptah-extension/shared';
import type {
  MemoryWriteRequest,
  MemoryWriteResult,
} from '@ptah-extension/platform-core';
import type { MemoryHitPage, MemoryListPage } from './memory-reader.port';

/** Host-held only. The internal input of `resolveMemoryPartition`. */
export interface MemoryOwnerContext {
  readonly botId: string;
  readonly memoryScope: BotMemoryScope;
  /** Canonical root of the run. Required. */
  readonly workspaceRoot: string;
}

/**
 * Today's semantics, minus owned rows. `legacyRoot` is the folder of an open
 * linked git worktree: `root` is then its main checkout, and the rows that were
 * stored under the worktree folder itself are read too. It only ever adds to a
 * named `root`.
 */
export interface UnownedMemoryPartition {
  readonly kind: 'unowned';
  readonly root: string | null | undefined;
  readonly legacyRoot?: string;
}

export type MemoryPartition =
  | UnownedMemoryPartition
  /** A private-memory bot: its own rows at exactly `root`. */
  | {
      readonly kind: 'owned';
      readonly ownerBotId: string;
      readonly root: string;
    }
  /** A workspace-memory bot: unowned rows at exactly `root`, in every root mode. */
  | { readonly kind: 'workspace'; readonly root: string };

export type MemoryOwnershipErrorCode =
  | 'OWNER_CONTEXT_MISSING'
  | 'ROOT_RULE_VIOLATION'
  | 'OWNER_NOT_LIVE'
  | 'PROVENANCE_UNRESOLVED'
  | 'DELEGATE_ADMISSION_REFUSED'
  | 'MEMORY_UNAVAILABLE';

/** Typed refusal of a bot memory operation. Raised before any read or write. */
export class MemoryOwnershipError extends Error {
  constructor(
    readonly code: MemoryOwnershipErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MemoryOwnershipError';
  }
}

function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === '';
}

/**
 * Pure partition resolution. Roots are compared by strict string equality:
 * callers pass roots that the host already canonicalised, and a non-canonical
 * spelling is refused, never widened.
 *
 * - `ctx` undefined: `unowned(rootArg)` (non-bot caller).
 * - `private`: `owned(botId, ctx.workspaceRoot)`.
 * - `workspace` W: `workspace(W)`, and `ctx.workspaceRoot` must equal W.
 * - An empty or missing run root or W: `ROOT_RULE_VIOLATION`.
 * - With a context, a `rootArg` other than `undefined` must equal the run root;
 *   `null` (NULL-only) and any other root are `ROOT_RULE_VIOLATION`.
 * - An empty `botId` or an unknown memory scope: `OWNER_CONTEXT_MISSING`.
 */
export function resolveMemoryPartition(
  ctx: MemoryOwnerContext | undefined,
  rootArg?: string | null,
): MemoryPartition {
  if (ctx === undefined) return { kind: 'unowned', root: rootArg };
  if (isBlank(ctx.botId)) {
    throw new MemoryOwnershipError(
      'OWNER_CONTEXT_MISSING',
      'Bot memory access requires a bot id',
    );
  }
  if (isBlank(ctx.workspaceRoot)) {
    throw new MemoryOwnershipError(
      'ROOT_RULE_VIOLATION',
      'Bot memory access requires the run root',
    );
  }
  if (rootArg !== undefined && rootArg !== ctx.workspaceRoot) {
    throw new MemoryOwnershipError(
      'ROOT_RULE_VIOLATION',
      'The requested root does not match the run root',
    );
  }
  const scope = ctx.memoryScope;
  switch (scope?.kind) {
    case 'private':
      return { kind: 'owned', ownerBotId: ctx.botId, root: ctx.workspaceRoot };
    case 'workspace':
      if (isBlank(scope.workspaceRoot)) {
        throw new MemoryOwnershipError(
          'ROOT_RULE_VIOLATION',
          'Workspace memory requires a workspace root',
        );
      }
      if (scope.workspaceRoot !== ctx.workspaceRoot) {
        throw new MemoryOwnershipError(
          'ROOT_RULE_VIOLATION',
          'The run root does not match the workspace memory root',
        );
      }
      return { kind: 'workspace', root: scope.workspaceRoot };
    default:
      throw new MemoryOwnershipError(
        'OWNER_CONTEXT_MISSING',
        'Bot memory access requires a known memory scope',
      );
  }
}

declare const ADMITTED_BOT_ACCESS_BRAND: unique symbol;

/**
 * Proof that `IBotMemoryAdmission.admit` accepted a bot call. Frozen.
 * `principalBotId` is the liveness principal and is kept apart from
 * `partition`: a workspace-memory bot has a `workspace` partition with no owner
 * but is still checked for liveness by its own id.
 */
export interface AdmittedBotAccess {
  readonly [ADMITTED_BOT_ACCESS_BRAND]: true;
  readonly principalBotId: string;
  readonly partition: Exclude<MemoryPartition, { kind: 'unowned' }>;
  readonly runRoot: string;
}

/**
 * Admitted values are tracked by identity, so a spread copy, a JSON round trip
 * or a hand-written literal is never admitted.
 */
const admittedAccesses = new WeakSet<object>();

/**
 * Mints an `AdmittedBotAccess`. Only `IBotMemoryAdmission` implementations
 * call it, after they checked liveness, definition scope and the root rule.
 */
export function createAdmittedBotAccess(input: {
  readonly principalBotId: string;
  readonly partition: MemoryPartition;
  readonly runRoot: string;
}): AdmittedBotAccess {
  const { principalBotId, partition, runRoot } = input;
  if (isBlank(principalBotId)) {
    throw new MemoryOwnershipError(
      'OWNER_CONTEXT_MISSING',
      'Bot memory access requires a bot id',
    );
  }
  if (partition.kind === 'unowned') {
    throw new MemoryOwnershipError(
      'OWNER_CONTEXT_MISSING',
      'Bot memory access requires an owned or workspace partition',
    );
  }
  if (isBlank(runRoot) || partition.root !== runRoot) {
    throw new MemoryOwnershipError(
      'ROOT_RULE_VIOLATION',
      'The partition root does not match the run root',
    );
  }
  const access = Object.freeze({
    principalBotId,
    partition: Object.freeze({ ...partition }),
    runRoot,
  }) as AdmittedBotAccess;
  admittedAccesses.add(access);
  return access;
}

export function isAdmittedBotAccess(
  value: unknown,
): value is AdmittedBotAccess {
  return (
    typeof value === 'object' &&
    value !== null &&
    admittedAccesses.has(value) &&
    !isBlank((value as { principalBotId?: unknown }).principalBotId)
  );
}

/**
 * Throws `OWNER_CONTEXT_MISSING` for `undefined`, a non-object, an unbranded
 * value or an empty bot id. Every `IBotMemoryAccess` method runs it first,
 * before any statement or worker call.
 */
export function assertAdmitted(
  access: unknown,
): asserts access is AdmittedBotAccess {
  if (!isAdmittedBotAccess(access)) {
    throw new MemoryOwnershipError(
      'OWNER_CONTEXT_MISSING',
      'Bot memory access requires an admitted owner context',
    );
  }
}

export interface BotMemoryAdmissionRequest {
  readonly botId: string;
  /** Canonical root of the run. */
  readonly runRoot: string;
  /** What the caller asked for. Never widens the partition. */
  readonly requested: {
    readonly root?: string | null;
    readonly global?: boolean;
  };
}

export interface IBotMemoryAdmission {
  /**
   * Reads the stored bot and admits the call, or throws `MemoryOwnershipError`:
   * `OWNER_NOT_LIVE` (missing or tombstoned bot), `OWNER_CONTEXT_MISSING`
   * (no definition), `ROOT_RULE_VIOLATION` (run root outside the definition
   * scope, omitted or NULL root, `global: true`, root other than `runRoot`),
   * `MEMORY_UNAVAILABLE` (ownership not wired on this host).
   */
  admit(request: BotMemoryAdmissionRequest): AdmittedBotAccess;
}

/** Synchronous liveness on the memory database connection. */
export interface IMemoryOwnerLiveness {
  isLive(botId: string): boolean;
}

/**
 * Payload types of the bot memory port that the memory implementation owns.
 * The implementation binds them to its concrete types; this package does not
 * depend on it.
 */
export interface BotMemoryAccessTypes {
  readonly searchIndexFilter: unknown;
  readonly searchIndexResponse: unknown;
  readonly timelineRequest: unknown;
  readonly timelineResponse: unknown;
  readonly getObservationsRequest: unknown;
  readonly getObservationsResponse: unknown;
  readonly memory: unknown;
  readonly chunk: unknown;
  readonly chunkInsert: unknown;
}

export type QuarantineRestoreSelector =
  | { readonly ids: readonly string[] }
  | { readonly reason: string }
  | { readonly all: true };

/**
 * The bot-required memory path. Every method takes the admitted access as its
 * first, required argument, runs `assertAdmitted` first and operates only in
 * `access.partition`. A missing or invalid access throws
 * `OWNER_CONTEXT_MISSING`; a principal that is no longer live throws
 * `OWNER_NOT_LIVE`. Unlike `IMemoryUsageRecorder`, `recordUse` throws on
 * refusal.
 */
export interface IBotMemoryAccess<
  T extends BotMemoryAccessTypes = BotMemoryAccessTypes,
> {
  search(
    access: AdmittedBotAccess,
    query: string,
    topK?: number,
  ): Promise<MemoryHitPage>;
  searchIndex(
    access: AdmittedBotAccess,
    filter: T['searchIndexFilter'],
  ): Promise<T['searchIndexResponse']>;
  timeline(
    access: AdmittedBotAccess,
    request: T['timelineRequest'],
  ): Promise<T['timelineResponse']>;
  getObservations(
    access: AdmittedBotAccess,
    request: T['getObservationsRequest'],
  ): Promise<T['getObservationsResponse']>;

  listSnapshot(
    access: AdmittedBotAccess,
    limit: number,
  ): Promise<MemoryListPage>;
  listAll(
    access: AdmittedBotAccess,
    tier?: string,
    limit?: number,
    offset?: number,
  ): MemoryListPage;
  /** Revision of the partition's writes. Checks liveness first. */
  getRevision(access: AdmittedBotAccess): number;

  getById(access: AdmittedBotAccess, id: string): T['memory'] | null;
  getChunks(
    access: AdmittedBotAccess,
    id: string,
  ): Promise<readonly T['chunk'][]>;

  setPinned(access: AdmittedBotAccess, id: string, pinned: boolean): boolean;
  forget(access: AdmittedBotAccess, id: string): void;
  restoreQuarantined(
    access: AdmittedBotAccess,
    selector: QuarantineRestoreSelector,
  ): { readonly restored: number };
  appendChunks(
    access: AdmittedBotAccess,
    id: string,
    chunks: readonly T['chunkInsert'][],
  ): Promise<'appended' | 'ineligible'>;
  recordUse(access: AdmittedBotAccess, memoryIds: readonly string[]): void;

  /** Owner-aware upsert; `req.workspaceRoot` must equal the partition root. */
  upsertOwned(
    access: AdmittedBotAccess,
    req: MemoryWriteRequest,
  ): Promise<MemoryWriteResult>;
}

export type BotSessionRole = 'root' | 'child';

/**
 * Durable bot provenance of a session. A lookup of an aliased (re-keyed) id
 * returns the target's provenance with `viaAlias` set to the looked-up id.
 */
export type BotSessionProvenance =
  | {
      readonly state: 'active';
      readonly sessionId: string;
      readonly role: BotSessionRole;
      readonly botId: string;
      readonly workspaceRoot: string;
      readonly parentSessionId: string | null;
      readonly viaAlias: string | null;
    }
  | {
      readonly state: 'refused';
      readonly sessionId: string;
      readonly role: BotSessionRole;
      readonly botId: string | null;
      readonly workspaceRoot: string | null;
      readonly parentSessionId: string | null;
      readonly refusalReason: string;
      readonly viaAlias: string | null;
    };

/** Host-only association of sessions with bots. */
export interface IBotSessionAssociation {
  /** Identical re-registration is a no-op; a conflict throws `PROVENANCE_UNRESOLVED`. */
  registerRoot(input: {
    readonly sessionId: string;
    readonly botId: string;
    readonly workspaceRoot: string;
  }): void;
  /**
   * Copies the bot from the parent row. A missing parent stores a refused child
   * and throws `DELEGATE_ADMISSION_REFUSED`.
   */
  registerChild(input: {
    readonly sessionId: string;
    readonly parentSessionId: string;
    readonly workspaceRoot: string;
  }): void;
  /**
   * Records a known bot or delegate session whose owner or parent is unknown.
   * Revokes an existing association of the session.
   */
  markUnresolved(input: {
    readonly sessionId: string;
    readonly role: BotSessionRole;
    readonly reason: string;
  }): void;
  /**
   * Stores the session as refused only when it has no row, atomically; an
   * existing association is left intact. Returns whether a row was inserted.
   * Optional so read-only fakes need not implement it.
   */
  refuseIfAbsent?(
    sessionId: string,
    reason: string,
    role?: BotSessionRole,
  ): boolean;
  /** Re-keys in its own `BEGIN IMMEDIATE` transaction. */
  rekey(fromSessionId: string, toSessionId: string): void;
  /** Re-keys inside a transaction the caller already holds open. */
  rekeyInTransaction(fromSessionId: string, toSessionId: string): void;
  get(sessionId: string): BotSessionProvenance | null;
}

/** Capture-time resolution: `none` = ordinary session (today's behaviour). */
export type CaptureOwnerResolution =
  | { readonly kind: 'none' }
  | { readonly kind: 'bot'; readonly access: AdmittedBotAccess };

export interface IMemoryOwnerResolver {
  /**
   * Throws `MemoryOwnershipError` (`PROVENANCE_UNRESOLVED`, `OWNER_NOT_LIVE`,
   * `DELEGATE_ADMISSION_REFUSED`, `ROOT_RULE_VIOLATION`, `MEMORY_UNAVAILABLE`).
   * Returns `none` only when the lookup succeeded and found no row.
   */
  resolveForSession(
    sessionId: string,
    cwd: string | null,
  ): CaptureOwnerResolution;
}
