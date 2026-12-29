import type { AgentActionNotice } from '@ptah-extension/shared';
/**
 * In-memory link between parent chat sessions and the child sessions they
 * started (TASK_2026_584).
 *
 * One instance per host, lifetime = process. Records are plain serialisable
 * objects so TASK_2026_580 can persist them without a shape change. Path
 * lookups resolve existing filesystem aliases before comparing records.
 *
 * Records are never mutated in place: every change replaces the record, so a
 * caller holding an older reference never observes a half-applied update.
 */
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { injectable } from 'tsyringe';
import type { PhaseKind } from '@ptah-extension/shared';
import type {
  SessionChildCompletionEnvelope,
  SessionChildRollbackStep,
  SessionChildSnapshot,
  SessionChildTerminalStatus,
} from './session-spawner.port';
import type { SessionChildEndCause } from './session-child-outcome';
import type { PiChildStartReceipt } from './session-child-start.store';

/** Ended records kept for `ptah_session_status`; older ones are pruned. */
export const SESSION_CHILD_ENDED_HISTORY_SIZE = 20;

/** A completion the parent has not yet received (it was not live at settle time). */
export interface SessionChildHeldCompletion {
  readonly heldSince: string;
  readonly envelope: SessionChildCompletionEnvelope;
  /** True when the held item is a quiet carried note rather than an active wake. */
  readonly quiet?: true;
}

/**
 * The stored form of a child. The snapshot's `status` is derived by the
 * spawner at read time; only the terminal status is stored.
 */
export interface SessionChildRecord extends Omit<
  SessionChildSnapshot,
  'status' | 'heldCompletion' | 'outcome'
> {
  /** The task as given to {@link ISessionSpawner.start} (without the contract). */
  readonly task: string;
  readonly piInstruction?: PiChildStartReceipt;
  readonly rollback?: readonly SessionChildRollbackStep[];
  /** Phase kind from start. Kept off the public snapshot. */
  readonly phaseKind?: PhaseKind;
  /** Phase tool denials from start. Kept off the public snapshot. */
  readonly phaseDisallowedTools?: readonly string[];
  /** SDK start confirmed that its query options contain phase denials. */
  readonly toolProfileApplied?: boolean;
  /** Set once by {@link SessionChildRegistry.markEnded}; never cleared. */
  readonly terminalStatus?: SessionChildTerminalStatus;
  readonly paused?: true;
  readonly notice?: AgentActionNotice;
  /**
   * Machine end cause, set with the terminal status (TASK_2026_932). Internal:
   * the snapshot exposes it only through `outcome.cause`.
   */
  readonly endCause?: SessionChildEndCause;
  readonly heldCompletion?: SessionChildHeldCompletion;
  /**
   * Text of quiet completions that the parent did not get yet. Like a held
   * completion it is undelivered: `takeHeldCompletions` or the next notice
   * batch hands it over. Kept off the public snapshot.
   */
  readonly quietCarry?: string;
  /**
   * The child was closed or cleared while a quiet note was undelivered. The
   * record stays only to carry that note (also to a handoff successor);
   * `takeHeldCompletions` removes it. Kept off the public snapshot.
   */
  readonly clearWhenCollected?: true;
  /**
   * The SDK id was inferred from the worktree path, not from the child's own
   * session-id event. Report attribution does not trust it. Kept off the
   * public snapshot.
   */
  readonly sdkSessionIdInferred?: boolean;
}

type UndeliveredState = Pick<
  SessionChildRecord,
  'heldCompletion' | 'quietCarry'
>;

/**
 * A completion that had to wake the parent and did not reach it. It counts as
 * open work and refuses a close; a quiet note does neither.
 */
export function hasUndeliveredWakingCompletion(
  child: Pick<UndeliveredState, 'heldCompletion'>,
): boolean {
  return !!child.heldCompletion && !child.heldCompletion.quiet;
}

/** A quiet note that the parent did not get yet. It must not be lost. */
export function hasUndeliveredQuietNote(child: UndeliveredState): boolean {
  return !!child.heldCompletion?.quiet || !!child.quietCarry;
}

/** Fields a caller may change. Identity, link and end state are not among them. */
type MutableRecordFields = Omit<
  SessionChildRecord,
  | 'childSessionId'
  | 'parentSessionId'
  | 'startedAt'
  | 'terminalStatus'
  | 'endCause'
  | 'endedAt'
  | 'endReason'
  | 'succeeds'
  | 'succeededBy'
  | 'successionCount'
  | 'sdkSessionIdInferred'
>;

/**
 * A patch for {@link SessionChildRegistry.update}. A key present with the
 * value `undefined` CLEARS that optional field (e.g. `pendingPermission`).
 */
export type SessionChildRecordPatch = {
  readonly [K in keyof MutableRecordFields]?:
    MutableRecordFields[K] | undefined;
};

/** Why {@link SessionChildRegistry.checkAttachTarget} refused a target. */
export type SessionChildAttachRefusal =
  | 'not-registered'
  | 'other-parent'
  | 'branch-differs'
  | 'worktree-differs'
  | 'task-differs';

export type SessionChildAttachCheck =
  | {
      readonly ok: true;
      readonly record: SessionChildRecord;
      /** The record has no task id; the caller proves the task in the worktree. */
      readonly taskUnrecorded: boolean;
    }
  | { readonly ok: false; readonly reason: SessionChildAttachRefusal };

/** An outstanding claim on one concurrency slot, taken before a child exists. */
export interface SessionChildReservation {
  readonly id: number;
}

/**
 * `path` without its trailing `/` and `\` characters. A backwards scan rather
 * than a `[\\/]+$` regex, whose backtracking is quadratic on a long run of
 * separators followed by another character.
 */
function trimTrailingSeparators(path: string): string {
  let end = path.length;
  while (end > 0 && (path[end - 1] === '/' || path[end - 1] === '\\')) end--;
  return path.slice(0, end);
}

/** Path key for cwd lookups: resolved, no trailing separator, case-folded on Windows. */
function pathKey(path: string): string {
  let resolved = resolve(path);
  try {
    resolved = realpathSync(resolved);
  } catch {
    // degradation-audit: optional-capability - a pending or removed worktree
    // may not exist yet; its lexical path still supports registry lookups.
  }
  resolved = trimTrailingSeparators(resolved);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Records whose parent tab id or parent SDK id is one of `parentIds`. */
function filterByParent(
  records: Iterable<SessionChildRecord>,
  parentIds: readonly (string | undefined)[],
): readonly SessionChildRecord[] {
  const ids = new Set(
    parentIds.map((id) => id?.trim()).filter((id): id is string => !!id),
  );
  if (ids.size === 0) return [];
  return [...records].filter(
    (record) =>
      ids.has(record.parentSessionId) ||
      (!!record.parentSdkSessionId && ids.has(record.parentSdkSessionId)),
  );
}

@injectable()
export class SessionChildRegistry {
  // Pending and live records share one identity until the child is removed.
  private readonly generations = new Map<string, number>();
  private nextGeneration = 0;

  childGeneration(childSessionId: string): number {
    const current = this.generations.get(childSessionId);
    if (current !== undefined) return current;
    if (!this.pending.has(childSessionId) && !this.records.has(childSessionId))
      throw new Error('Unknown child session');
    const generation = ++this.nextGeneration;
    this.generations.set(childSessionId, generation);
    return generation;
  }

  /** Keyed by child tab id (`childSessionId`). Insertion order = start order. */
  private readonly records = new Map<string, SessionChildRecord>();
  private readonly closeOwnership = new Set<string>();
  private readonly reparentListeners = new Set<
    (record: SessionChildRecord) => void
  >();
  /** SDK session id → child tab id. */
  private readonly bySdkId = new Map<string, string>();
  /** Canonical keys for stored paths; record updates retain the cached key. */
  private readonly storedPathKeys = new Map<string, string>();
  private storedPathKey(record: SessionChildRecord): string {
    let key = this.storedPathKeys.get(record.childSessionId);
    if (key === undefined) {
      key = pathKey(record.worktreePath);
      this.storedPathKeys.set(record.childSessionId, key);
    }
    return key;
  }
  /** Reservations taken by `reserveSlot` and not yet consumed or released. */
  private readonly reservations = new Set<number>();
  private nextReservationId = 1;
  /** Child ids in the order they ended, for pruning. */
  private readonly endedOrder: string[] = [];
  /**
   * Starts still running (TASK_2026_932 E2), keyed by their allocated child
   * id. Kept apart from `records` so the cap, lookups and events never see a
   * child that has no worktree or tab yet; {@link add} replaces the entry.
   */
  private readonly pending = new Map<string, SessionChildRecord>();
  private readonly slotListeners = new Set<() => void>();
  private readonly removalListeners = new Set<(id: string) => void>();

  onSlotReleased(listener: () => void): () => void {
    this.slotListeners.add(listener);
    return () => {
      this.slotListeners.delete(listener);
    };
  }

  onRemoved(listener: (id: string) => void): () => void {
    this.removalListeners.add(listener);
    return () => {
      this.removalListeners.delete(listener);
    };
  }

  private slotReleased(): void {
    for (const listener of this.slotListeners) listener();
  }

  /**
   * Claim one slot synchronously, or `null` when `max` is already taken by
   * live children plus outstanding reservations. Zero means no limit.
   * Synchronous on purpose: two
   * concurrent starts both run their guard before either awaits, so the
   * second one sees the first one's reservation.
   */
  reserveSlot(max: number): SessionChildReservation | null {
    if (max > 0 && this.liveCount() + this.reservations.size >= max)
      return null;
    const id = this.nextReservationId++;
    this.reservations.add(id);
    return { id };
  }

  /** Give back a reservation that did not become a child. Idempotent. */
  release(reservation: SessionChildReservation): void {
    if (this.reservations.delete(reservation.id)) this.slotReleased();
  }

  /**
   * Store a new child, consuming its reservation. Throws on a reservation that
   * is not outstanding or an id already in use: both are spawner bugs, and
   * silently accepting either would break the cap.
   */
  add(
    record: SessionChildRecord,
    reservation: SessionChildReservation,
  ): SessionChildRecord {
    if (!this.reservations.has(reservation.id)) {
      throw new Error(
        `SessionChildRegistry.add: reservation ${reservation.id} is not outstanding`,
      );
    }
    if (this.records.has(record.childSessionId)) {
      throw new Error(
        `SessionChildRegistry.add: child ${record.childSessionId} already exists`,
      );
    }
    this.reservations.delete(reservation.id);
    this.pending.delete(record.childSessionId);
    const stored: SessionChildRecord = { ...record };
    this.storedPathKeys.set(
      stored.childSessionId,
      pathKey(stored.worktreePath),
    );
    this.records.set(stored.childSessionId, stored);
    if (stored.sdkSessionId) {
      this.bySdkId.set(stored.sdkSessionId, stored.childSessionId);
    }
    if (stored.terminalStatus) this.endedOrder.push(stored.childSessionId);
    return stored;
  }

  /**
   * Record a start that is still running so status readers see its id. Throws
   * on an id already in use: the spawner allocates a fresh id per start.
   */
  addPending(record: SessionChildRecord): SessionChildRecord {
    const id = record.childSessionId;
    if (this.records.has(id) || this.pending.has(id)) {
      throw new Error(
        `SessionChildRegistry.addPending: child ${id} already exists`,
      );
    }
    const stored: SessionChildRecord = { ...record };
    this.pending.set(id, stored);
    return stored;
  }

  /** Drop a pending start (refusal or failure). Returns whether it existed. */
  removePending(childSessionId: string): boolean {
    if (!this.pending.delete(childSessionId)) return false;
    this.generations.delete(childSessionId);
    return true;
  }

  updatePending(record: SessionChildRecord): void {
    if (this.pending.has(record.childSessionId))
      this.pending.set(record.childSessionId, record);
  }

  /** Keep startup history when a failed provider launch needs reconciliation. */
  returnToPending(record: SessionChildRecord): void {
    if (this.removeRecord(record.childSessionId, true, false))
      this.addPending(record);
  }

  restoreStartup(record: SessionChildRecord): void {
    if (!record.terminalStatus) {
      this.addPending(record);
      return;
    }
    this.records.set(record.childSessionId, record);
    this.endedOrder.push(record.childSessionId);
    this.pruneEnded();
  }

  /** Preserve an admission that ended before provisioning for status/history. */
  finishPending(
    childSessionId: string,
    status: SessionChildTerminalStatus,
    reason: string,
    fallback?: SessionChildRecord,
    rollback?: readonly SessionChildRollbackStep[],
  ): SessionChildRecord | undefined {
    const current = this.records.get(childSessionId);
    if (current) {
      if (current.terminalStatus) return current;
      this.replace({
        ...current,
        startedAt: fallback?.startedAt ?? current.startedAt,
        startup: fallback?.startup,
        rollback,
      });
      return this.markEnded(childSessionId, status, reason);
    }
    const pending = this.pending.get(childSessionId) ?? fallback;
    if (!pending) return undefined;
    this.pending.delete(childSessionId);
    const ended: SessionChildRecord = {
      ...pending,
      ...(fallback?.startup ? { startup: fallback.startup } : {}),
      ...(rollback ? { rollback } : {}),
      waitingForMemory: false,
      terminalStatus: status,
      endedAt: new Date().toISOString(),
      endReason: reason,
    };
    this.records.set(childSessionId, ended);
    this.endedOrder.push(childSessionId);
    this.pruneEnded();
    return ended;
  }

  /** Pending starts whose recorded parent tab id or SDK id is in `parentIds`. */
  pendingOf(
    parentIds: readonly (string | undefined)[],
  ): readonly SessionChildRecord[] {
    return filterByParent(this.pending.values(), parentIds);
  }

  /** Remove a child entirely (start rollback). Returns whether it existed. */
  remove(childSessionId: string): boolean {
    return this.removeRecord(childSessionId, true);
  }

  private removeRecord(
    childSessionId: string,
    releasesSlot: boolean,
    notifyRemoval = true,
  ): boolean {
    const record = this.records.get(childSessionId);
    if (!record) return false;
    this.records.delete(childSessionId);
    this.storedPathKeys.delete(childSessionId);
    if (record.sdkSessionId) this.bySdkId.delete(record.sdkSessionId);
    const index = this.endedOrder.indexOf(childSessionId);
    if (index >= 0) this.endedOrder.splice(index, 1);
    if (notifyRemoval) {
      this.generations.delete(childSessionId);
      for (const listener of this.removalListeners) listener(childSessionId);
    }
    if (releasesSlot && !record.terminalStatus) this.slotReleased();
    return true;
  }

  /**
   * Remove a terminal child from the registry (TASK_2026_932). Live children
   * are refused; `bySdkId` and `endedOrder` are cleaned.
   */
  removeEnded(childSessionId: string): boolean {
    const record = this.records.get(childSessionId);
    if (!record || !record.terminalStatus) return false;
    return this.remove(childSessionId);
  }

  /** Look a child up by its tab id or its SDK session id. */
  get(id: string | undefined): SessionChildRecord | undefined {
    const key = id?.trim();
    if (!key) return undefined;
    const direct = this.records.get(key);
    if (direct) return direct;
    const tabId = this.bySdkId.get(key);
    return tabId ? this.records.get(tabId) : undefined;
  }

  /** Attach is admitted only against a registered task, canonical path and owner. */
  findAttachTarget(
    id: string,
    taskId: string,
    branch: string,
    worktreePath: string,
    callerIds: readonly (string | undefined)[],
  ): SessionChildRecord | undefined {
    const check = this.checkAttachTarget(
      id,
      taskId,
      branch,
      worktreePath,
      callerIds,
    );
    return check.ok && !check.taskUnrecorded ? check.record : undefined;
  }

  /**
   * Like {@link findAttachTarget}, but names the first check that failed.
   * A child started before its task existed has no `taskId` in its record
   * (a child often creates its own task folder after the start). Such a
   * record is admitted with `taskUnrecorded`, and the caller must prove the
   * task in the worktree. A record with a different `taskId` is never admitted.
   */
  checkAttachTarget(
    id: string,
    taskId: string,
    branch: string,
    worktreePath: string,
    callerIds: readonly (string | undefined)[],
  ): SessionChildAttachCheck {
    const record = this.get(id);
    if (!record) return { ok: false, reason: 'not-registered' };
    const ownedByCaller =
      callerIds.includes(record.parentSessionId) ||
      (!!record.parentSdkSessionId &&
        callerIds.includes(record.parentSdkSessionId));
    if (!ownedByCaller) return { ok: false, reason: 'other-parent' };
    if (record.branch !== branch)
      return { ok: false, reason: 'branch-differs' };
    if (this.storedPathKey(record) !== pathKey(worktreePath)) {
      return { ok: false, reason: 'worktree-differs' };
    }
    if (record.taskId === undefined) {
      return { ok: true, record, taskUnrecorded: true };
    }
    if (record.taskId !== taskId) return { ok: false, reason: 'task-differs' };
    return { ok: true, record, taskUnrecorded: false };
  }

  /**
   * The child whose worktree is `path`, preferring a live one. Used when a
   * turn event arrives before the SDK id was bound.
   */
  findByCwd(path: string | undefined): SessionChildRecord | undefined {
    if (!path?.trim()) return undefined;
    const key = pathKey(path);
    let ended: SessionChildRecord | undefined;
    let live: SessionChildRecord | undefined;
    for (const record of this.records.values()) {
      if (this.storedPathKey(record) !== key) continue;
      if (!record.terminalStatus) {
        // The first live record owns the worktree when several sessions share it.
        live ??= record;
        continue;
      }
      ended = record;
    }
    return live ?? ended;
  }

  /** Every record, live or ended, whose worktree is `path`. */
  listByCwd(path: string | undefined): readonly SessionChildRecord[] {
    if (!path?.trim()) return [];
    const key = pathKey(path);
    return [...this.records.values()].filter(
      (record) => this.storedPathKey(record) === key,
    );
  }

  /** Bind an early SDK event only when cwd identifies one live, unbound child. */
  findUniqueUnboundByCwd(
    path: string | undefined,
  ): SessionChildRecord | undefined {
    if (!path?.trim()) return undefined;
    const key = pathKey(path);
    let match: SessionChildRecord | undefined;
    for (const record of this.records.values()) {
      if (
        record.terminalStatus ||
        record.sdkSessionId ||
        this.storedPathKey(record) !== key
      )
        continue;
      if (match) return undefined;
      match = record;
    }
    return match;
  }

  /**
   * True when `id` belongs to any recorded child, live OR ended. This is the
   * depth guard (depth 1: children cannot start children), and a child the
   * user resumes from its tab after it ended is still a child. Use
   * {@link live} where liveness matters. A child pruned from the ended
   * history is no longer known here (see {@link pruneEnded}).
   */
  isChild(id: string | undefined): boolean {
    return this.get(id) !== undefined;
  }

  /** Every child (live or ended) whose recorded parent tab id or SDK id is in `parentIds`. */
  childrenOf(
    parentIds: readonly (string | undefined)[],
  ): readonly SessionChildRecord[] {
    return filterByParent(this.records.values(), parentIds);
  }

  /**
   * Move a child to a new parent: the session that took over its parent's
   * work through `ptah_session_handoff`. `parentSdkSessionId` absent clears
   * the recorded SDK id, so readers fall back to the new parent tab's live
   * SDK id rather than keep matching the old parent.
   */
  reparent(
    childSessionId: string,
    parentSessionId: string,
    parentSdkSessionId: string | undefined,
  ): SessionChildRecord | undefined {
    const record = this.records.get(childSessionId);
    const parent = parentSessionId.trim();
    if (
      !record ||
      !parent ||
      this.closeOwnership.has(childSessionId) ||
      this.closeOwnership.has(parent)
    ) {
      return undefined;
    }
    const sdkId = parentSdkSessionId?.trim() || undefined;
    if (
      record.parentSessionId === parent &&
      record.parentSdkSessionId === sdkId
    )
      return record;
    const next = {
      ...record,
      parentSessionId: parent,
      parentSdkSessionId: sdkId,
    };
    if (!sdkId) delete next.parentSdkSessionId;
    const updated = this.replace(next);
    for (const listener of this.reparentListeners) listener(updated);
    return updated;
  }

  onReparent(listener: (record: SessionChildRecord) => void): () => void {
    this.reparentListeners.add(listener);
    return () => this.reparentListeners.delete(listener);
  }

  /** Keep ownership stable while an asynchronous close retires the session. */
  reserveCloseOwnership(childSessionId: string): () => void {
    this.closeOwnership.add(childSessionId);
    return () => this.closeOwnership.delete(childSessionId);
  }

  /** Every child (live or ended), in start order. */
  all(): readonly SessionChildRecord[] {
    return [...this.records.values()];
  }

  /** Every child not yet ended, in start order. */
  live(): readonly SessionChildRecord[] {
    return [...this.records.values()].filter((r) => !r.terminalStatus);
  }

  /** Record the child's SDK session id once the SDK resolved it. */
  bindSdkSessionId(
    childSessionId: string,
    sdkSessionId: string,
    options: { readonly inferred?: boolean } = {},
  ): SessionChildRecord | undefined {
    const record = this.records.get(childSessionId);
    const sdkId = sdkSessionId.trim();
    if (!record || !sdkId) return undefined;
    const inferred = options.inferred === true;
    if (record.sdkSessionId === sdkId) {
      // The child's own session-id event confirms an inferred binding.
      if (inferred || !record.sdkSessionIdInferred) return record;
      const confirmed: SessionChildRecord = { ...record };
      delete (confirmed as { sdkSessionIdInferred?: boolean })
        .sdkSessionIdInferred;
      return this.replace(confirmed);
    }
    if (record.sdkSessionId) this.bySdkId.delete(record.sdkSessionId);
    this.bySdkId.set(sdkId, childSessionId);
    const next: SessionChildRecord = { ...record, sdkSessionId: sdkId };
    if (inferred) return this.replace({ ...next, sdkSessionIdInferred: true });
    delete (next as { sdkSessionIdInferred?: boolean }).sdkSessionIdInferred;
    return this.replace(next);
  }

  markReportDelivered(childSessionId: string): SessionChildRecord | undefined {
    const record = this.records.get(childSessionId);
    if (!record) return undefined;
    return this.replace({
      ...record,
      reportsDelivered: record.reportsDelivered + 1,
    });
  }

  /**
   * A report that could not be delivered or queued for its parent: counted.
   * A known child with an inactive parent is queued by the report router
   * instead and is not counted here.
   */
  markReportRefused(
    childSessionId: string,
    summary: string,
  ): SessionChildRecord | undefined {
    const record = this.records.get(childSessionId);
    if (!record) return undefined;
    return this.replace({
      ...record,
      reportsRefused: record.reportsRefused + 1,
      lastRefusedReport: summary,
    });
  }

  /** A live pause keeps the child registered and retains its concurrency slot. */
  markPaused(childSessionId: string, notice: AgentActionNotice): boolean {
    const record = this.records.get(childSessionId);
    if (
      !record ||
      record.terminalStatus ||
      (record.paused && record.notice?.reason === notice.reason)
    )
      return false;
    this.replace({ ...record, paused: true, notice });
    return true;
  }

  clearPause(childSessionId: string): void {
    const child = this.records.get(childSessionId);
    if (child?.paused || child?.notice)
      this.update(childSessionId, { paused: undefined, notice: undefined });
  }

  /** Apply a patch; a key set to `undefined` clears that field. */
  update(
    childSessionId: string,
    patch: SessionChildRecordPatch,
  ): SessionChildRecord | undefined {
    const record = this.records.get(childSessionId);
    if (!record) return undefined;
    const next: Record<string, unknown> = { ...record };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    const updated = next as unknown as SessionChildRecord;
    if (updated.sdkSessionId !== record.sdkSessionId) {
      if (record.sdkSessionId) this.bySdkId.delete(record.sdkSessionId);
      if (updated.sdkSessionId) {
        this.bySdkId.set(updated.sdkSessionId, childSessionId);
      }
    }
    return this.replace(updated);
  }

  /**
   * End a child. Idempotent: the first terminal status and reason win, so a
   * stop followed by the session-end callback keeps the stop's reason. Prunes
   * the ended history to {@link SESSION_CHILD_ENDED_HISTORY_SIZE}.
   */
  markEnded(
    childSessionId: string,
    status: SessionChildTerminalStatus,
    reason: string,
    endedAt: string = new Date().toISOString(),
    endCause?: SessionChildEndCause,
  ): SessionChildRecord | undefined {
    const record = this.records.get(childSessionId);
    if (!record) return undefined;
    if (record.terminalStatus) return record;
    // An ended child is waiting on nothing: its prompt died with it.
    const next: SessionChildRecord = {
      ...record,
      terminalStatus: status,
      endedAt,
      endReason: reason,
      ...(endCause !== undefined ? { endCause } : {}),
    };
    delete (next as { pendingPermission?: unknown }).pendingPermission;
    delete (next as { paused?: true }).paused;
    const ended = this.replace(next);
    this.endedOrder.push(childSessionId);
    this.pruneEnded();
    this.slotReleased();
    return ended;
  }

  /** Replace a live child with a successor in one synchronous step, keeping its slot. */
  succeed(
    predecessorId: string,
    successor: SessionChildRecord,
    reason: string,
    endedAt: string = new Date().toISOString(),
  ): {
    readonly predecessor: SessionChildRecord;
    readonly successor: SessionChildRecord;
  } {
    const prior = this.records.get(predecessorId);
    if (!prior || prior.terminalStatus) {
      throw new Error(
        `SessionChildRegistry.succeed: predecessor ${predecessorId} is not live`,
      );
    }
    if (this.records.has(successor.childSessionId)) {
      throw new Error(
        `SessionChildRegistry.succeed: successor ${successor.childSessionId} already exists`,
      );
    }
    const predecessor: SessionChildRecord = {
      ...prior,
      terminalStatus: 'handed-off',
      endCause: 'handed-off',
      endedAt,
      endReason: reason,
      succeededBy: successor.childSessionId,
    };
    const next: SessionChildRecord = {
      ...successor,
      succeeds: predecessorId,
      successionCount: (prior.successionCount ?? 0) + 1,
    };
    delete (predecessor as { pendingPermission?: unknown }).pendingPermission;
    this.replace(predecessor);
    this.replace(next);
    if (next.sdkSessionId)
      this.bySdkId.set(next.sdkSessionId, next.childSessionId);
    this.endedOrder.push(predecessorId);
    this.pruneEnded();
    return { predecessor, successor: next };
  }

  /** Undo a recorded succession after successor start fails. */
  revertSuccession(
    predecessorId: string,
    successorId: string,
  ): SessionChildRecord | undefined {
    const predecessor = this.records.get(predecessorId);
    const successor = this.records.get(successorId);
    if (
      !predecessor ||
      !successor ||
      predecessor.terminalStatus !== 'handed-off' ||
      predecessor.succeededBy !== successorId ||
      successor.succeeds !== predecessorId
    ) {
      return undefined;
    }
    this.removeRecord(successorId, false);
    const restored: SessionChildRecord = { ...predecessor };
    delete (restored as { terminalStatus?: SessionChildTerminalStatus })
      .terminalStatus;
    delete (restored as { endedAt?: string }).endedAt;
    delete (restored as { endReason?: string }).endReason;
    delete (restored as { endCause?: SessionChildEndCause }).endCause;
    delete (restored as { succeededBy?: string }).succeededBy;
    const index = this.endedOrder.indexOf(predecessorId);
    if (index >= 0) this.endedOrder.splice(index, 1);
    return this.replace(restored);
  }

  /** Follow successor links from a tab or SDK id, for at most 64 hops. */
  resolveLatest(id: string | undefined): SessionChildRecord | undefined {
    let current = this.get(id);
    const seen = new Set<string>();
    for (let hops = 0; current?.succeededBy && hops < 64; hops++) {
      if (seen.has(current.childSessionId)) break;
      seen.add(current.childSessionId);
      const next = this.records.get(current.succeededBy);
      if (!next) break;
      current = next;
    }
    return current;
  }

  /**
   * Drop the oldest ended records beyond `keep`. Live records are never pruned.
   *
   * The bound exists to cap memory in a long-lived host. Its consequence: a
   * pruned ended child is treated exactly like a child after a host restart
   * (implementation-plan.md, "State or persistence") — its reports are no
   * longer attributed (`unattributed-caller`) and, if the user resumes it from
   * its tab, it is no longer depth-guarded by {@link isChild}. TASK_2026_580's
   * durable link removes that gap.
   */
  pruneEnded(keep: number = SESSION_CHILD_ENDED_HISTORY_SIZE): void {
    const excess = this.endedOrder.length - Math.max(keep, 0);
    if (excess <= 0) return;
    for (const id of this.endedOrder.splice(0, excess)) {
      this.remove(id);
    }
  }

  /** Children not yet ended. Reservations are not counted. */
  liveCount(): number {
    let count = 0;
    for (const record of this.records.values()) {
      if (!record.terminalStatus) count++;
    }
    return count;
  }

  private replace(record: SessionChildRecord): SessionChildRecord {
    if (
      this.records.get(record.childSessionId)?.worktreePath !==
      record.worktreePath
    ) {
      this.storedPathKeys.set(
        record.childSessionId,
        pathKey(record.worktreePath),
      );
    }
    this.records.set(record.childSessionId, record);
    return record;
  }
}
