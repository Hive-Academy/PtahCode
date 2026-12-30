import { inject, injectable } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type IStateStorage,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { SDK_TOKENS } from '../di/tokens';
import type {
  SessionIdResolvedCallbackRegistry,
  SessionIdResolvedPayload,
} from '../helpers/session-id-resolved-callback-registry';
import {
  initialGateState,
  laneChangesResult,
  laneEndResult,
  reduceGate,
  requestEdit,
  type EditDecision,
  type GateEvent,
  type GateState,
  type OpenReason,
} from './delegate-first-state';
import {
  DELEGATE_FIRST_CHILD_SETTING,
  type DelegateFirstKind,
  type DelegateFirstMode,
  type EditRequest,
  type LaneAvailabilitySnapshot,
  type LaneAvailabilitySource,
  type LaneChangesEvent,
  type LaneEndedEvent,
  type LaneTerminalPort,
  type SessionRef,
  type SpawnFailureCause,
} from './delegate-first.types';

export const DELEGATE_FIRST_STORAGE_KEY = 'ptah.delegateFirst.sessions';

const LOG_TAG = '[DelegateFirstService]';
const CONFIG_SECTION = 'ptah';
const MAX_RECORDS = 300;
const MAX_SESSION_ALIASES = 300;
const MAX_SEEN_RUN_KEYS = 500;
const MAX_PENDING_SPAWNS = 500;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const ALLOW_UNTRACKED_DECISION: EditDecision = {
  allow: true,
  via: 'small-edit',
};
const UNKNOWN_AVAILABILITY: LaneAvailabilitySnapshot = {
  status: 'unknown',
  checkedAt: null,
};

interface SessionRecord {
  readonly kind: DelegateFirstKind;
  override?: DelegateFirstMode;
  tabId?: string;
  sessionId?: string;
  gate: GateState;
  readonly pendingSpawns: Set<string>;
  noticeTaken: boolean;
  at: number;
}

interface PersistedSessionEntry {
  readonly kind: DelegateFirstKind;
  readonly override?: DelegateFirstMode;
  readonly at: number;
}

interface PersistedSessionsStore {
  readonly version: 1;
  readonly sessions: Record<string, PersistedSessionEntry>;
}

/**
 * Owns delegate-first session role records, identity reconciliation, and
 * per-session edit gate state across turns and restarts.
 */
@injectable()
export class DelegateFirstService implements LaneTerminalPort {
  private readonly byTabId = new Map<string, SessionRecord>();
  private readonly bySessionId = new Map<string, SessionRecord>();
  private readonly sessionAliases = new Map<string, string>();
  private readonly records = new Set<SessionRecord>();
  private readonly seenRunKeys = new Set<string>();
  private readonly unsubscribe: () => void;
  private persisted: Map<string, PersistedSessionEntry> | null = null;
  private latestWrite = 0;
  private lastWriteFailed = false;
  private availabilitySource: LaneAvailabilitySource | null = null;

  constructor(
    @inject(SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY)
    resolved: Pick<SessionIdResolvedCallbackRegistry, 'register'>,
    @inject(TOKENS.LOGGER)
    private readonly logger: Logger,
    @inject(PLATFORM_TOKENS.STATE_STORAGE, { isOptional: true })
    private readonly storage?: IStateStorage,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspace?: IWorkspaceProvider,
  ) {
    this.unsubscribe = resolved.register((event) => {
      this.onSessionIdResolved(event);
    });
  }

  begin(
    tabId: string,
    kind: DelegateFirstKind,
    override?: DelegateFirstMode,
  ): void {
    this.detachTab(tabId);
    const record = this.createRecord(kind, override, tabId, undefined);
    this.byTabId.set(tabId, record);
    this.addRecord(record);
    this.refreshAvailabilityFor(record);
  }

  /**
   * Set or update the delegate-first mode override for a tracked session (or
   * create one with `kindIfMissing` when none exists yet).
   */
  setMode(
    ref: SessionRef,
    mode: DelegateFirstMode,
    kindIfMissing?: DelegateFirstKind,
  ): void {
    const existing = this.resolveRecord(ref);
    if (!existing) {
      if (kindIfMissing === undefined) return;
      const tabId = normalizeId(ref.tabId);
      const sessionId = normalizeId(ref.sessionId);
      if (tabId === undefined && sessionId === undefined) return;
      if (tabId !== undefined) this.detachTab(tabId);
      if (sessionId !== undefined) this.detachSession(sessionId);
      const record = this.createRecord(kindIfMissing, mode, tabId, sessionId);
      if (tabId !== undefined) this.byTabId.set(tabId, record);
      if (sessionId !== undefined) {
        this.sessionAliases.delete(sessionId);
        this.bySessionId.set(sessionId, record);
        this.persistIfChanged(sessionId, record);
      }
      this.addRecord(record);
      this.refreshAvailabilityFor(record);
      return;
    }

    const tabId = normalizeId(ref.tabId);
    if (tabId !== undefined && existing.tabId === undefined) {
      this.detachTab(tabId);
      existing.tabId = tabId;
      this.byTabId.set(tabId, existing);
    }
    existing.override = mode;
    existing.at = Date.now();
    this.touch(existing);
    if (existing.sessionId !== undefined) {
      this.persistIfChanged(existing.sessionId, existing);
    }
    this.refreshAvailabilityFor(existing);
  }

  inherit(source: SessionRef, target: SessionRef): void {
    const targetTabId = normalizeId(target.tabId);
    const targetSessionId = normalizeId(target.sessionId);
    if (targetTabId === undefined && targetSessionId === undefined) return;
    const sourceRecord = this.resolveRecord(source);
    if (!sourceRecord) return;

    if (targetTabId !== undefined) this.detachTab(targetTabId);
    if (targetSessionId !== undefined) this.detachSession(targetSessionId);

    const record = this.createRecord(
      sourceRecord.kind,
      sourceRecord.override,
      targetTabId,
      targetSessionId,
    );
    if (targetTabId !== undefined) this.byTabId.set(targetTabId, record);
    if (targetSessionId !== undefined) {
      this.sessionAliases.delete(targetSessionId);
      this.bySessionId.set(targetSessionId, record);
      this.persistIfChanged(targetSessionId, record);
    }
    this.addRecord(record);
  }

  isActive(ref: SessionRef): boolean {
    const record = this.resolveRecord(ref);
    if (!record) return false;
    this.touch(record);
    return this.isRecordActive(record);
  }

  isGated(parentId: string): boolean {
    const record = this.resolveByAnyId(parentId);
    return record !== undefined && this.isRecordActive(record);
  }

  /**
   * Returns the session's delegate-first kind and effective mode (explicit
   * override, or `'delegate-first'` for a child session gated by the setting),
   * or `undefined` if the session has no tracked or persisted record.
   */
  sessionState(ref: SessionRef):
    | {
        readonly kind: DelegateFirstKind;
        readonly mode?: DelegateFirstMode;
      }
    | undefined {
    const record = this.resolveRecord(ref);
    if (!record) return undefined;
    this.touch(record);
    const mode =
      record.override ??
      (record.kind === 'child' && this.isChildSettingEnabled()
        ? 'delegate-first'
        : undefined);
    return { kind: record.kind, ...(mode ? { mode } : {}) };
  }

  noteUserMessage(ref: SessionRef): void {
    this.apply(ref, { type: 'user-message' });
  }

  captureUserMessage(ref: SessionRef): () => void {
    const record = this.resolveRecord(ref);
    return () => {
      if (record !== undefined && this.records.has(record)) {
        this.applyToRecord(record, { type: 'user-message' });
      } else {
        this.noteUserMessage(ref);
      }
    };
  }

  noteLaneEnded(event: LaneEndedEvent): void {
    if (!this.rememberRunKey(event.runKey)) return;
    const record = this.resolveByAnyId(event.parentId);
    if (!record) return;
    this.refreshAvailabilityFor(record);
    record.gate = reduceGate(record.gate, {
      type: 'lane-ended',
      result: laneEndResult(event),
    });
    this.touch(record);
  }

  noteLaneChanges(event: LaneChangesEvent): void {
    const result = laneChangesResult(event);
    if (result === null) return;
    const record = this.resolveByAnyId(event.parentId);
    if (!record) return;
    record.gate = reduceGate(record.gate, {
      type: 'lane-changes',
      result,
      startedAt: event.startedAt,
    });
    this.touch(record);
  }

  noteSpawnStarted(ref: SessionRef, toolUseId: string): void {
    const pending = this.resolveRecord(ref)?.pendingSpawns;
    if (!pending) return;
    pending.add(toolUseId);
    if (pending.size > MAX_PENDING_SPAWNS) {
      const oldest = pending.values().next().value;
      if (oldest !== undefined) pending.delete(oldest);
    }
  }

  noteSpawnSettled(ref: SessionRef, toolUseId: string): void {
    this.resolveRecord(ref)?.pendingSpawns.delete(toolUseId);
  }

  clearPendingSpawns(ref: SessionRef): void {
    this.resolveRecord(ref)?.pendingSpawns.clear();
  }

  noteSpawnFailure(callerId: string, cause: SpawnFailureCause): void {
    const record = this.resolveByAnyId(callerId);
    // A subagent failure still counts while a main-thread spawn is pending because they share an MCP caller ID.
    if (
      !record ||
      record.pendingSpawns.size === 0 ||
      !this.isRecordActive(record)
    ) {
      this.logger.debug(
        `${LOG_TAG} Ignored spawn failure without a gated pending spawn`,
      );
      return;
    }
    this.refreshAvailabilityFor(record);
    record.gate = reduceGate(record.gate, { type: 'spawn-failed', cause });
    this.touch(record);
  }

  connectAvailability(source: LaneAvailabilitySource): void {
    this.availabilitySource = source;
  }

  availability(): LaneAvailabilitySnapshot {
    if (!this.availabilitySource) return UNKNOWN_AVAILABILITY;
    try {
      return this.availabilitySource.read();
    } catch (error: unknown) {
      this.logger.warn(`${LOG_TAG} Availability read failed`, {
        error: errorMessage(error),
      });
      return UNKNOWN_AVAILABILITY;
    }
  }

  async availabilityWhenFresh(
    maxWaitMs: number,
  ): Promise<LaneAvailabilitySnapshot> {
    if (!this.availabilitySource) return UNKNOWN_AVAILABILITY;
    try {
      return await this.availabilitySource.whenFresh(maxWaitMs);
    } catch (error: unknown) {
      this.logger.warn(`${LOG_TAG} Availability refresh wait failed`, {
        error: errorMessage(error),
      });
      return UNKNOWN_AVAILABILITY;
    }
  }

  apply(ref: SessionRef, event: GateEvent): void {
    const record = this.resolveRecord(ref);
    if (record) this.applyToRecord(record, event);
  }

  private applyToRecord(record: SessionRecord, event: GateEvent): void {
    record.gate = reduceGate(record.gate, event);
    this.touch(record);
    if (event.type !== 'user-message') return;
    record.noticeTaken = false;
    // A session in normal use gets no session id event that repeats the write.
    if (this.lastWriteFailed && record.sessionId !== undefined) {
      this.persistIfChanged(record.sessionId, record);
    }
  }

  request(ref: SessionRef, toolUseId: string, edit: EditRequest): EditDecision {
    const record = this.resolveRecord(ref);
    if (!record) return ALLOW_UNTRACKED_DECISION;
    const { state, decision } = requestEdit(record.gate, toolUseId, edit);
    record.gate = state;
    this.touch(record);
    return decision;
  }

  openReason(ref: SessionRef): OpenReason | null {
    const record = this.resolveRecord(ref);
    if (!record) return null;
    this.touch(record);
    return record.gate.openReason;
  }

  takeNotice(ref: SessionRef): boolean {
    const record = this.resolveRecord(ref);
    if (!record) return false;
    this.touch(record);
    if (record.noticeTaken) return false;
    record.noticeTaken = true;
    return true;
  }

  dispose(): void {
    this.unsubscribe();
  }

  private onSessionIdResolved(event: SessionIdResolvedPayload): void {
    const tabId = normalizeId(event.tabId);
    const realSessionId = normalizeId(event.realSessionId);
    if (tabId === undefined || realSessionId === undefined) return;
    this.sessionAliases.delete(realSessionId);
    const previousSessionId = normalizeId(event.previousSessionId);
    const tabRecord = this.byTabId.get(tabId);

    if (tabRecord !== undefined) {
      if (tabRecord.sessionId === realSessionId) {
        tabRecord.at = Date.now();
        this.touch(tabRecord);
        this.persistIfChanged(realSessionId, tabRecord);
        return;
      }
      const shouldKeepTabRecord =
        tabRecord.sessionId === undefined ||
        event.isNewSession === true ||
        (previousSessionId !== undefined &&
          tabRecord.sessionId === previousSessionId);

      if (shouldKeepTabRecord) {
        const oldSessionId = tabRecord.sessionId;
        if (
          oldSessionId !== undefined &&
          this.bySessionId.get(oldSessionId) === tabRecord
        ) {
          this.bySessionId.delete(oldSessionId);
        }
        this.detachSession(realSessionId);
        tabRecord.sessionId = realSessionId;
        tabRecord.at = Date.now();
        this.bySessionId.set(realSessionId, tabRecord);
        if (oldSessionId !== undefined && oldSessionId === previousSessionId) {
          this.rememberSessionAlias(oldSessionId, realSessionId);
        }
        this.touch(tabRecord);
        this.persistIfChanged(realSessionId, tabRecord);
        return;
      }
      this.detachTab(tabId);
    }

    const existing = this.resolveBySessionIdOnly(realSessionId);
    if (existing !== undefined) {
      if (
        existing.tabId !== undefined &&
        existing.tabId !== tabId &&
        this.byTabId.get(existing.tabId) === existing
      ) {
        this.byTabId.delete(existing.tabId);
      }
      existing.tabId = tabId;
      existing.at = Date.now();
      this.byTabId.set(tabId, existing);
      this.touch(existing);
      this.persistIfChanged(realSessionId, existing);
    }
  }

  private resolveRecord(ref: SessionRef): SessionRecord | undefined {
    const sessionId = normalizeId(ref.sessionId);
    const tabId = normalizeId(ref.tabId);
    if (sessionId !== undefined) {
      const bySession = this.resolveBySessionIdOnly(sessionId);
      if (bySession !== undefined) return bySession;
      if (tabId !== undefined) {
        const tabRecord = this.byTabId.get(tabId);
        if (
          tabRecord !== undefined &&
          (tabRecord.sessionId === undefined ||
            tabRecord.sessionId === sessionId)
        ) {
          return tabRecord;
        }
      }
      return undefined;
    }
    return tabId !== undefined ? this.byTabId.get(tabId) : undefined;
  }

  private resolveByAnyId(id: string): SessionRecord | undefined {
    const normalized = normalizeId(id);
    if (normalized === undefined) return undefined;
    return (
      this.resolveBySessionIdOnly(normalized) ?? this.byTabId.get(normalized)
    );
  }

  private resolveBySessionIdOnly(sessionId: string): SessionRecord | undefined {
    const seen = new Set<string>();
    let currentId = sessionId;
    while (!seen.has(currentId)) {
      const inMemory = this.bySessionId.get(currentId);
      if (inMemory !== undefined) return inMemory;
      const next = this.sessionAliases.get(currentId);
      if (next === undefined) return this.restoreSession(currentId);
      seen.add(currentId);
      currentId = next;
    }
    return undefined;
  }

  private rememberSessionAlias(previousId: string, currentId: string): void {
    this.sessionAliases.delete(previousId);
    this.sessionAliases.set(previousId, currentId);
    if (this.sessionAliases.size > MAX_SESSION_ALIASES) {
      const oldest = this.sessionAliases.keys().next().value;
      if (oldest !== undefined) this.sessionAliases.delete(oldest);
    }
  }

  private restoreSession(sessionId: string): SessionRecord | undefined {
    const persisted = this.ensurePersistedLoaded().get(sessionId);
    if (persisted === undefined) return undefined;
    const restored = this.createRecord(
      persisted.kind,
      persisted.override,
      undefined,
      sessionId,
    );
    this.bySessionId.set(sessionId, restored);
    this.addRecord(restored);
    this.persistIfChanged(sessionId, restored);
    return restored;
  }

  private createRecord(
    kind: DelegateFirstKind,
    override: DelegateFirstMode | undefined,
    tabId: string | undefined,
    sessionId: string | undefined,
    at: number = Date.now(),
  ): SessionRecord {
    return {
      kind,
      ...(override !== undefined ? { override } : {}),
      tabId,
      sessionId,
      gate: initialGateState(),
      pendingSpawns: new Set(),
      noticeTaken: false,
      at,
    };
  }

  private detachTab(tabId: string): void {
    const existing = this.byTabId.get(tabId);
    if (!existing) return;
    this.byTabId.delete(tabId);
    existing.tabId = undefined;
    if (existing.sessionId === undefined) this.records.delete(existing);
  }

  private detachSession(sessionId: string): void {
    const existing = this.bySessionId.get(sessionId);
    if (!existing) return;
    this.bySessionId.delete(sessionId);
    existing.sessionId = undefined;
    if (existing.tabId === undefined) this.records.delete(existing);
  }

  private addRecord(record: SessionRecord): void {
    this.records.add(record);
    while (this.records.size > MAX_RECORDS) {
      const victim = this.findEvictionVictim(record);
      if (!victim) break;
      this.removeRecord(victim);
    }
  }

  private touch(record: SessionRecord): void {
    if (!this.records.has(record)) return;
    this.records.delete(record);
    this.records.add(record);
  }

  private findEvictionVictim(
    exclude: SessionRecord,
  ): SessionRecord | undefined {
    let oldestUnused: SessionRecord | undefined;
    let oldestOverall: SessionRecord | undefined;
    for (const record of this.records) {
      if (record === exclude) continue;
      oldestOverall ??= record;
      if (record.gate.reservations.length > 0) continue;
      if (record.tabId === undefined) return record;
      oldestUnused ??= record;
    }
    return oldestUnused ?? oldestOverall;
  }

  private removeRecord(record: SessionRecord): void {
    this.records.delete(record);
    if (
      record.tabId !== undefined &&
      this.byTabId.get(record.tabId) === record
    ) {
      this.byTabId.delete(record.tabId);
    }
    if (
      record.sessionId !== undefined &&
      this.bySessionId.get(record.sessionId) === record
    ) {
      this.bySessionId.delete(record.sessionId);
    }
  }

  private rememberRunKey(runKey: string): boolean {
    if (this.seenRunKeys.has(runKey)) return false;
    this.seenRunKeys.add(runKey);
    if (this.seenRunKeys.size > MAX_SEEN_RUN_KEYS) {
      const oldest = this.seenRunKeys.values().next().value;
      if (oldest !== undefined) this.seenRunKeys.delete(oldest);
    }
    return true;
  }

  private isChildSettingEnabled(): boolean {
    if (!this.workspace) return false;
    try {
      return (
        this.workspace.getConfiguration<unknown>(
          CONFIG_SECTION,
          DELEGATE_FIRST_CHILD_SETTING,
          false,
        ) === true
      );
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn here; the gate stays off.
      this.logger.warn(`${LOG_TAG} Failed to read configuration`, {
        key: DELEGATE_FIRST_CHILD_SETTING,
        error: errorMessage(error),
      });
      return false;
    }
  }

  private isRecordActive(record: SessionRecord): boolean {
    if (record.override !== undefined) {
      return record.override === 'delegate-first';
    }
    return record.kind === 'child' && this.isChildSettingEnabled();
  }

  /** Only for a gated session: a refresh can start provider processes. */
  private refreshAvailabilityFor(record: SessionRecord): void {
    if (!this.availabilitySource || !this.isRecordActive(record)) return;
    try {
      this.availabilitySource.refresh();
    } catch (error: unknown) {
      this.logger.warn(`${LOG_TAG} Availability refresh failed`, {
        error: errorMessage(error),
      });
    }
  }

  private ensurePersistedLoaded(): Map<string, PersistedSessionEntry> {
    if (this.persisted !== null) return this.persisted;
    const loaded = new Map<string, PersistedSessionEntry>();
    this.persisted = loaded;
    if (!this.storage) return loaded;
    try {
      const raw = this.storage.get<unknown>(DELEGATE_FIRST_STORAGE_KEY);
      for (const [id, entry] of parsePersistedEntries(raw)) {
        loaded.set(id, entry);
      }
    } catch (error: unknown) {
      this.logger.warn(`${LOG_TAG} Failed to read persisted sessions`, {
        error: errorMessage(error),
      });
    }
    return loaded;
  }

  private persistIfChanged(sessionId: string, record: SessionRecord): void {
    const persisted = this.ensurePersistedLoaded();
    const existing = persisted.get(sessionId);
    if (
      !this.lastWriteFailed &&
      existing !== undefined &&
      existing.kind === record.kind &&
      existing.override === record.override &&
      record.at - existing.at <= ONE_DAY_MS
    ) {
      return;
    }

    const nextEntry: PersistedSessionEntry = {
      kind: record.kind,
      ...(record.override !== undefined ? { override: record.override } : {}),
      at: record.at,
    };
    persisted.delete(sessionId);
    persisted.set(sessionId, nextEntry);
    trimPersistedEntries(persisted, MAX_RECORDS);

    if (!this.storage) return;
    const payload = buildPersistedPayload(persisted);
    const write = ++this.latestWrite;
    try {
      void Promise.resolve(
        this.storage.update(DELEGATE_FIRST_STORAGE_KEY, payload),
      ).then(
        () => this.noteWriteResult(write, false),
        (error: unknown) => this.reportWriteFailure(write, error),
      );
    } catch (error: unknown) {
      this.reportWriteFailure(write, error);
    }
  }

  private reportWriteFailure(write: number, error: unknown): void {
    this.noteWriteResult(write, true);
    this.logger.warn(`${LOG_TAG} Failed to persist sessions`, {
      error: errorMessage(error),
    });
  }

  /** Only the newest write counts, because each payload holds all sessions. */
  private noteWriteResult(write: number, failed: boolean): void {
    if (write === this.latestWrite) this.lastWriteFailed = failed;
  }
}

function parsePersistedEntries(
  raw: unknown,
): Array<[string, PersistedSessionEntry]> {
  if (!isPlainObject(raw) || raw['version'] !== 1) return [];
  const sessions = raw['sessions'];
  if (!isPlainObject(sessions)) return [];
  const valid: Array<[string, PersistedSessionEntry]> = [];
  for (const [id, value] of Object.entries(sessions)) {
    if (!isNonEmptyString(id)) continue;
    const parsed = parsePersistedEntry(value);
    if (parsed !== null) valid.push([id, parsed]);
  }
  valid.sort((a, b) => a[1].at - b[1].at);
  return valid.slice(-MAX_RECORDS);
}

function parsePersistedEntry(raw: unknown): PersistedSessionEntry | null {
  if (!isPlainObject(raw)) return null;
  const kind = raw['kind'];
  const override = raw['override'];
  const at = raw['at'];
  if (!isValidKind(kind)) return null;
  if (override !== undefined && !isValidMode(override)) return null;
  if (!isFiniteNumber(at)) return null;
  return { kind, ...(override !== undefined ? { override } : {}), at };
}

function trimPersistedEntries(
  persisted: Map<string, PersistedSessionEntry>,
  limit: number,
): void {
  if (persisted.size <= limit) return;
  const sorted = Array.from(persisted.entries()).sort(
    (a, b) => a[1].at - b[1].at,
  );
  for (let i = 0; i < sorted.length - limit; i++) {
    persisted.delete(sorted[i][0]);
  }
}

function buildPersistedPayload(
  persisted: Map<string, PersistedSessionEntry>,
): PersistedSessionsStore {
  return {
    version: 1,
    sessions: Object.fromEntries(persisted),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeId(value: unknown): string | undefined {
  return isNonEmptyString(value) ? value : undefined;
}

function isValidKind(value: unknown): value is DelegateFirstKind {
  return value === 'child' || value === 'chat';
}

function isValidMode(value: unknown): value is DelegateFirstMode {
  return value === 'delegate-first' || value === 'hands-on';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
