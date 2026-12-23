import * as path from 'node:path';
import type {
  IWorkspaceLifecycleProvider,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  WORKSPACE_PATH_MAX_CHARS,
  type ActivationKey,
  type ActivationResult,
  type ActivationState,
  type WorkspaceActivationRequest,
} from '@ptah-extension/shared';
import {
  RpcUserError,
  rememberOpenedTaskWorktree,
  type Logger,
  type WorkspaceContextManager,
} from '@ptah-extension/vscode-core';
import { currentRpcSource } from '../remote-access/rpc-caller-context';

type CommitPreparedWorkspaceResult = ReturnType<
  WorkspaceContextManager['commitPreparedWorkspace']
>;

export const WORKSPACE_ACTIVATION_WINDOW_HOST = Symbol.for(
  'WorkspaceActivationWindowHost',
);

export interface WorkspaceActivationWindowHost {
  mainWindowId(): number | null;
  onWindowDestroyed(windowId: number, callback: () => void): boolean;
}

export interface WorkspaceSwitchActivationOutcome {
  readonly success: boolean;
  readonly path?: string;
  readonly name?: string;
  readonly encodedPath?: string;
  readonly error?: string;
  readonly activation?: ActivationResult;
}

export interface WorkspaceActivationDeps {
  readonly workspaceProvider: IWorkspaceProvider;
  readonly workspaceLifecycle: IWorkspaceLifecycleProvider;
  readonly workspaceContextManager: WorkspaceContextManager;
  readonly logger?: Pick<Logger, 'info' | 'warn' | 'error'>;
  readonly resolveWindowHost?: () => WorkspaceActivationWindowHost | undefined;
  readonly onCommitted?: (committedPath: string) => void;
}

interface CommitSpec {
  readonly normalizedPath: string;
  readonly expectedActive: string | null;
  readonly register: boolean;
}

interface ExecuteCommitInput {
  readonly rawPath: string;
  readonly spec: CommitSpec;
  readonly origin?: string;
}

interface ActivationRecord {
  readonly activationId: string;
  readonly generation: number;
  readonly ownerWindowId: number;
  state: ActivationState;
  activePath: string | null;
  readonly initialActivePath: string | null;
  commitSpec?: CommitSpec;
  inFlightCommit?: Promise<WorkspaceSwitchActivationOutcome>;
  terminalSwitchResult?: WorkspaceSwitchActivationOutcome;
}

const MAX_RETAINED_ACTIVATIONS = 64;

/**
 * Plain bounded insertion-ordered store for activation records (holds no
 * settings or permission data). Batch B5c changes this to a Map together with
 * its reviewed row in permission-write-sites.spec.ts.
 */
class BoundedActivationRecords {
  private readonly byId: Record<string, ActivationRecord> = Object.create(
    null,
  ) as Record<string, ActivationRecord>;
  private readonly order: string[] = [];

  constructor(private readonly maxEntries: number) {}

  get(activationId: string): ActivationRecord | undefined {
    return Object.prototype.hasOwnProperty.call(this.byId, activationId)
      ? this.byId[activationId]
      : undefined;
  }

  private isEvictable(id: string): boolean {
    const candidate = this.byId[id];
    return (
      candidate !== undefined &&
      candidate.state !== 'pending' &&
      candidate.inFlightCommit === undefined
    );
  }

  hasCapacityForNew(): boolean {
    return (
      this.order.length < this.maxEntries ||
      this.order.some((id) => this.isEvictable(id))
    );
  }

  put(activationId: string, record: ActivationRecord): void {
    if (!Object.prototype.hasOwnProperty.call(this.byId, activationId)) {
      this.order.push(activationId);
    }
    this.byId[activationId] = record;

    while (this.order.length > this.maxEntries) {
      const evictIndex = this.order.findIndex((id) => this.isEvictable(id));
      if (evictIndex < 0) break;
      const [evictedId] = this.order.splice(evictIndex, 1);
      if (evictedId !== undefined) delete this.byId[evictedId];
    }
  }

  deleteByWindow(windowId: number): ActivationRecord[] {
    const removed: ActivationRecord[] = [];
    for (let i = this.order.length - 1; i >= 0; i -= 1) {
      const id = this.order[i];
      const record = id !== undefined ? this.byId[id] : undefined;
      if (record && record.ownerWindowId === windowId) {
        removed.push(record);
        this.order.splice(i, 1);
        delete this.byId[id];
      }
    }
    return removed;
  }
}

function pathsEqual(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return path.resolve(a) === path.resolve(b);
}

function sameCommitSpec(a: CommitSpec, b: CommitSpec): boolean {
  return (
    a.normalizedPath === b.normalizedPath &&
    a.expectedActive === b.expectedActive &&
    a.register === b.register
  );
}

/**
 * Coordinates the desktop-main-only workspace activation protocol (begin,
 * prepare, synchronous commit, status, and invalidate) across picker, storage,
 * and lifecycle updates.
 */
export class WorkspaceActivationCoordinator {
  private generation = 0;
  private pendingKey: ActivationKey | null = null;
  private readonly records = new BoundedActivationRecords(
    MAX_RETAINED_ACTIVATIONS,
  );
  private readonly watchedWindows = new Set<number>();
  private committingSync = false;

  constructor(private readonly deps: WorkspaceActivationDeps) {}

  isCommittingSync(): boolean {
    return this.committingSync;
  }

  /**
   * Enforce desktop main-window caller identity before touching any state.
   * Fails closed when no window host is bound, the host throws, or
   * `mainWindowId()` is null.
   */
  assertDesktopMainCaller(): number {
    const source = currentRpcSource();
    if (source.kind !== 'desktop' || typeof source.windowId !== 'number') {
      throw new RpcUserError(
        'Workspace activation is available in the desktop main window only.',
        'REMOTE_FORBIDDEN',
      );
    }
    const mainId = this.resolveMainWindowId();
    if (mainId === null || source.windowId !== mainId) {
      throw new RpcUserError(
        'Workspace activation is restricted to the main window.',
        'REMOTE_FORBIDDEN',
      );
    }
    return source.windowId;
  }

  /**
   * Verify a picker request carrying an activation key before opening a dialog.
   */
  verifyPendingForPicker(key: ActivationKey):
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly error: string;
        readonly activation?: ActivationResult;
      } {
    const windowId = this.assertDesktopMainCaller();
    const record = this.lookupOwnedRecord(key, windowId);
    if (!record) return { ok: false, error: 'Unknown activation key' };
    if (!this.isRecordStillCurrent(record, windowId)) {
      if (record.state === 'pending') {
        this.transitionRecord(record, 'superseded', this.currentActivePath());
      }
      return {
        ok: false,
        error: `Activation ${record.state}`,
        activation: this.toActivationResult(record),
      };
    }
    return { ok: true };
  }

  /**
   * Supersede any pending activation when an external switch, folder addition,
   * registration, removal, or active change happens outside our synchronous commit.
   */
  supersedeExternal(): void {
    if (this.committingSync) return;
    this.generation += 1;
    this.supersedePendingKey();
  }

  private supersedePendingKey(): void {
    if (!this.pendingKey) return;
    const pending = this.records.get(this.pendingKey.activationId);
    if (pending && pending.state === 'pending') {
      pending.state = 'superseded';
      pending.activePath = this.currentActivePath();
    }
    this.pendingKey = null;
  }

  /**
   * Invalidate and purge all activation records owned by a destroyed window.
   */
  invalidateWindow(windowId: number): void {
    this.watchedWindows.delete(windowId);
    const removed = this.records.deleteByWindow(windowId);
    let invalidatedPending = false;
    for (const record of removed) {
      if (record.state === 'pending') {
        record.state = 'invalidated';
        record.activePath = this.currentActivePath();
        invalidatedPending = true;
      }
      if (this.pendingKey?.activationId === record.activationId) {
        this.pendingKey = null;
        invalidatedPending = true;
      }
    }
    if (invalidatedPending || removed.length > 0) this.generation += 1;
  }

  async handle(
    request: WorkspaceActivationRequest,
    options: { readonly path?: unknown; readonly origin?: string },
  ): Promise<WorkspaceSwitchActivationOutcome> {
    const windowId = this.assertDesktopMainCaller();
    switch (request.action) {
      case 'begin':
        return this.handleBegin(request.activationId, windowId);
      case 'status':
        return this.handleStatus(request, windowId);
      case 'invalidate':
        return this.handleInvalidate(request, windowId);
      case 'commit':
        return this.handleCommit(request, windowId, options);
    }
  }

  private handleBegin(
    activationId: string,
    windowId: number,
  ): WorkspaceSwitchActivationOutcome {
    if (this.committingSync) {
      return {
        success: false,
        error: 'Workspace activation commit in progress',
      };
    }
    const existing = this.records.get(activationId);
    if (existing) {
      if (existing.ownerWindowId !== windowId) {
        throw new RpcUserError(
          'Workspace activation key belongs to another window.',
          'REMOTE_FORBIDDEN',
        );
      }
      if (
        existing.state === 'pending' &&
        this.pendingKey?.activationId === activationId &&
        existing.generation === this.generation
      ) {
        return {
          success: true,
          activation: this.toActivationResult(
            existing,
            existing.initialActivePath,
          ),
        };
      }
      return {
        success: existing.state === 'active',
        ...(existing.state === 'active'
          ? {}
          : { error: `Activation ${existing.state}` }),
        activation: this.toActivationResult(existing),
      };
    }
    if (!this.ensureWindowWatch(windowId)) {
      return {
        success: false,
        error:
          'Workspace activation requires a host that watches window destruction.',
      };
    }
    if (!this.records.hasCapacityForNew()) {
      return {
        success: false,
        error: 'Too many pending or in-flight workspace activations',
      };
    }
    this.supersedePendingKey();
    this.generation += 1;
    const gen = this.generation;
    const initialActivePath = this.currentActivePath();
    const record: ActivationRecord = {
      activationId,
      generation: gen,
      ownerWindowId: windowId,
      state: 'pending',
      activePath: initialActivePath,
      initialActivePath,
    };
    this.records.put(activationId, record);
    this.pendingKey = { activationId, generation: gen };
    return {
      success: true,
      activation: this.toActivationResult(record, initialActivePath),
    };
  }

  private handleStatus(
    key: ActivationKey,
    windowId: number,
  ): WorkspaceSwitchActivationOutcome {
    const record = this.lookupOwnedRecord(key, windowId);
    if (!record) return { success: false, error: 'Unknown activation key' };
    const activePath =
      record.state === 'pending' ? this.currentActivePath() : record.activePath;
    return {
      success: true,
      activation: this.toActivationResult(record, activePath),
    };
  }

  private handleInvalidate(
    key: ActivationKey,
    windowId: number,
  ): WorkspaceSwitchActivationOutcome {
    const record = this.lookupOwnedRecord(key, windowId);
    if (!record) return { success: false, error: 'Unknown activation key' };
    if (record.state !== 'pending') {
      return { success: true, activation: this.toActivationResult(record) };
    }
    this.transitionRecord(record, 'invalidated', this.currentActivePath());
    this.generation += 1;
    return { success: true, activation: this.toActivationResult(record) };
  }

  private async handleCommit(
    request: Extract<WorkspaceActivationRequest, { action: 'commit' }>,
    windowId: number,
    options: { readonly path?: unknown; readonly origin?: string },
  ): Promise<WorkspaceSwitchActivationOutcome> {
    if (
      typeof options.path !== 'string' ||
      options.path.length === 0 ||
      options.path.length > WORKSPACE_PATH_MAX_CHARS
    ) {
      return { success: false, error: 'path is required' };
    }
    const rawPath = options.path;
    const normalizedPath = path.resolve(rawPath);
    const normalizedExpected =
      request.expectedActive !== null
        ? path.resolve(request.expectedActive)
        : null;

    const record = this.lookupOwnedRecord(request, windowId);
    if (!record) {
      return { success: false, error: 'Unknown activation key' };
    }

    const spec: CommitSpec = {
      normalizedPath,
      expectedActive: normalizedExpected,
      register: request.register,
    };

    if (record.inFlightCommit) {
      return this.checkSpecConflict(record, spec) ?? record.inFlightCommit;
    }

    if (record.state !== 'pending') {
      if (
        (record.state === 'active' || record.state === 'failed') &&
        record.terminalSwitchResult
      ) {
        return (
          this.checkSpecConflict(record, spec) ?? record.terminalSwitchResult
        );
      }
      return {
        success: false,
        error: `Activation ${record.state}`,
        activation: this.toActivationResult(record),
      };
    }

    if (this.committingSync) {
      return {
        success: false,
        error: 'Workspace activation commit already in progress',
      };
    }
    if (!this.isRecordStillCurrent(record, windowId)) {
      return this.failOutcome(
        record,
        'superseded',
        'Activation superseded',
        this.currentActivePath(),
        'superseded',
        false,
      );
    }

    const currentActive = this.currentActivePath();
    if (!pathsEqual(currentActive, normalizedExpected)) {
      const nextState = pathsEqual(record.initialActivePath, normalizedExpected)
        ? 'superseded'
        : 'failed';
      if (nextState === 'failed') record.commitSpec = spec;
      const msg = 'Active workspace changed before commit';
      return this.failOutcome(
        record,
        nextState,
        msg,
        currentActive,
        'active-changed',
      );
    }

    record.commitSpec = spec;
    const promise = this.executeCommit(record, {
      rawPath,
      spec,
      origin: options.origin,
    });
    record.inFlightCommit = promise;
    try {
      return await promise;
    } finally {
      record.inFlightCommit = undefined;
    }
  }

  private async executeCommit(
    record: ActivationRecord,
    input: ExecuteCommitInput,
  ): Promise<WorkspaceSwitchActivationOutcome> {
    const { rawPath, spec, origin } = input;
    const {
      normalizedPath,
      expectedActive: normalizedExpected,
      register,
    } = spec;
    const expectedStorageActive =
      this.deps.workspaceContextManager.getActiveWorkspacePath?.() ?? null;
    const prep =
      await this.deps.workspaceContextManager.prepareWorkspace(rawPath);

    if (
      register &&
      prep.success &&
      this.isRecordStillCurrent(record, record.ownerWindowId)
    ) {
      await rememberOpenedTaskWorktree(rawPath);
    }

    if (!this.isRecordStillCurrent(record, record.ownerWindowId)) {
      prep.release();
      const targetState =
        record.state === 'pending' ? 'superseded' : record.state;
      return this.failOutcome(
        record,
        'superseded',
        `Activation ${targetState}`,
        this.currentActivePath(),
        'cancelled-or-superseded',
        false,
      );
    }
    if (!prep.success) {
      prep.release();
      return this.failOutcome(
        record,
        'failed',
        prep.error,
        this.currentActivePath(),
        'prepare-failed',
      );
    }

    let commitResult: CommitPreparedWorkspaceResult;
    let addedFolderPath: string | null = null;
    let previousLifecycleActive: string | undefined;
    const lifecycle = this.deps.workspaceLifecycle;

    this.committingSync = true;
    try {
      commitResult = this.deps.workspaceContextManager.commitPreparedWorkspace({
        workspacePath: rawPath,
        expectedActivePath: expectedStorageActive,
        preparation: prep,
        canCommit: () =>
          this.isRecordStillCurrent(record, record.ownerWindowId) &&
          pathsEqual(this.currentActivePath(), normalizedExpected),
        onActivate: () => {
          previousLifecycleActive = lifecycle.getActiveFolder();
          const folders = this.deps.workspaceProvider.getWorkspaceFolders();
          const alreadyReg = folders.some((f) => pathsEqual(f, normalizedPath));
          // The provider consumes the origin at each event, so every step sets it.
          const withOrigin = (step: () => void): void => {
            lifecycle.setPendingOrigin?.(origin ?? null);
            try {
              step();
            } finally {
              lifecycle.setPendingOrigin?.(null);
            }
          };
          if (register && !alreadyReg) {
            addedFolderPath = rawPath;
            withOrigin(() => lifecycle.addFolder(rawPath));
          }
          withOrigin(() => lifecycle.setActiveFolder(rawPath));
          if (
            !pathsEqual(lifecycle.getActiveFolder() ?? null, normalizedPath)
          ) {
            throw new Error(
              'Workspace lifecycle did not activate requested folder',
            );
          }
        },
        onRollback: () =>
          this.rollbackLifecycle(
            record,
            addedFolderPath,
            previousLifecycleActive,
            origin,
          ),
        onRollbackError: (step) =>
          this.logEvent(
            'error',
            '[RPC] workspace:switch activation rollback step failed',
            record,
            step === 'storage'
              ? 'rollback-storage-failed'
              : 'rollback-lifecycle-failed',
          ),
      });
    } finally {
      this.committingSync = false;
    }

    if (!commitResult.ok) {
      const nextState: Exclude<ActivationState, 'pending'> =
        record.state === 'pending'
          ? commitResult.reason === 'cancelled-or-superseded' ||
            commitResult.reason === 'active-changed'
            ? 'superseded'
            : 'failed'
          : record.state;
      return this.failOutcome(
        record,
        nextState,
        commitResult.error,
        commitResult.activePath ?? this.currentActivePath(),
        commitResult.reason,
      );
    }

    this.transitionRecord(
      record,
      'active',
      commitResult.activePath ?? normalizedPath,
    );
    this.generation += 1;
    this.logEvent(
      'info',
      '[RPC] workspace:switch activation committed',
      record,
    );

    const outcome: WorkspaceSwitchActivationOutcome = {
      success: true,
      path: rawPath,
      name: rawPath.split(/[/\\]/).pop() ?? 'Workspace',
      encodedPath: commitResult.encodedPath,
      activation: this.toActivationResult(record),
    };
    record.terminalSwitchResult = outcome;
    this.deps.onCommitted?.(rawPath);
    return outcome;
  }

  private toActivationResult(
    record: ActivationRecord,
    activePath: string | null = record.activePath,
  ): ActivationResult {
    return {
      activationId: record.activationId,
      generation: record.generation,
      state: record.state,
      activePath,
    };
  }

  private transitionRecord(
    record: ActivationRecord,
    state: Exclude<ActivationState, 'pending'>,
    activePath: string | null,
  ): void {
    record.state = state;
    record.activePath = activePath;
    if (this.pendingKey?.activationId === record.activationId) {
      this.pendingKey = null;
    }
  }

  private failOutcome(
    record: ActivationRecord,
    state: Exclude<ActivationState, 'pending'>,
    error: string,
    activePath: string | null,
    reason: string,
    bumpGeneration = true,
  ): WorkspaceSwitchActivationOutcome {
    if (record.state === 'pending') {
      this.transitionRecord(record, state, activePath);
    } else {
      record.activePath = activePath;
      if (this.pendingKey?.activationId === record.activationId) {
        this.pendingKey = null;
      }
    }
    if (bumpGeneration) this.generation += 1;
    const outcome: WorkspaceSwitchActivationOutcome = {
      success: false,
      error,
      activation: this.toActivationResult(record),
    };
    if (record.state === 'failed') record.terminalSwitchResult = outcome;
    const isFailed = record.state === 'failed';
    const msg = isFailed
      ? '[RPC] workspace:switch activation failed'
      : '[RPC] workspace:switch activation did not commit';
    this.logEvent(isFailed ? 'error' : 'warn', msg, record, reason);
    return outcome;
  }

  private checkSpecConflict(
    record: ActivationRecord,
    spec: CommitSpec,
  ): WorkspaceSwitchActivationOutcome | undefined {
    if (!record.commitSpec || sameCommitSpec(record.commitSpec, spec)) {
      return undefined;
    }
    return {
      success: false,
      error: 'Conflicting commit parameters for activation key',
    };
  }

  private rollbackLifecycle(
    record: ActivationRecord,
    addedFolderPath: string | null,
    previousLifecycleActive: string | undefined,
    origin: string | undefined,
  ): void {
    const rbMsg = '[RPC] workspace:switch activation rollback';
    this.logEvent('warn', rbMsg, record, 'lifecycle-failed');
    const stepMsg = '[RPC] workspace:switch activation rollback step failed';
    const run = (reason: string, fn: () => void): void => {
      try {
        fn();
      } catch {
        this.logEvent('error', stepMsg, record, reason);
      }
    };
    const lifecycle = this.deps.workspaceLifecycle;
    // Undo events belong to this commit too. A failing origin call must not
    // stop the undo step itself.
    const undo = (reason: string, step: () => void): void => {
      run('rollback-set-origin-failed', () =>
        lifecycle.setPendingOrigin?.(origin ?? null),
      );
      run(reason, step);
      run('rollback-clear-origin-failed', () =>
        lifecycle.setPendingOrigin?.(null),
      );
    };
    if (addedFolderPath !== null) {
      undo('rollback-remove-folder-failed', () =>
        lifecycle.removeFolder(addedFolderPath),
      );
    }
    if (previousLifecycleActive !== undefined) {
      undo('rollback-restore-active-failed', () =>
        lifecycle.setActiveFolder(previousLifecycleActive),
      );
    }
  }

  private logEvent(
    level: 'info' | 'warn' | 'error',
    message: string,
    record: ActivationRecord,
    reason?: string,
  ): void {
    const state =
      level !== 'info' && record.state === 'pending' ? 'failed' : record.state;
    this.deps.logger?.[level](message, {
      activationId: record.activationId,
      state,
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  private lookupOwnedRecord(
    key: ActivationKey,
    windowId: number,
  ): ActivationRecord | undefined {
    const record = this.records.get(key.activationId);
    if (!record) return undefined;
    if (record.ownerWindowId !== windowId) {
      throw new RpcUserError(
        'Workspace activation key belongs to another window.',
        'REMOTE_FORBIDDEN',
      );
    }
    return record.generation === key.generation ? record : undefined;
  }

  private resolveMainWindowId(): number | null {
    try {
      const windowHost = this.deps.resolveWindowHost?.();
      if (!windowHost || typeof windowHost.mainWindowId !== 'function') {
        return null;
      }
      const mainId = windowHost.mainWindowId();
      return typeof mainId === 'number' ? mainId : null;
    } catch {
      return null;
    }
  }

  private isRecordStillCurrent(
    record: ActivationRecord,
    windowId: number,
  ): boolean {
    return (
      record.state === 'pending' &&
      this.pendingKey?.activationId === record.activationId &&
      this.pendingKey?.generation === record.generation &&
      this.generation === record.generation &&
      this.resolveMainWindowId() === windowId
    );
  }

  private currentActivePath(): string | null {
    return (
      this.deps.workspaceContextManager.getActiveWorkspacePath?.() ??
      this.deps.workspaceLifecycle.getActiveFolder?.() ??
      null
    );
  }

  private ensureWindowWatch(windowId: number): boolean {
    let windowHost: WorkspaceActivationWindowHost | undefined;
    try {
      windowHost = this.deps.resolveWindowHost?.();
    } catch {
      return false;
    }
    if (!windowHost || typeof windowHost.onWindowDestroyed !== 'function') {
      return false;
    }
    if (this.watchedWindows.has(windowId)) return true;
    try {
      const subscribed = windowHost.onWindowDestroyed(windowId, () => {
        this.invalidateWindow(windowId);
      });
      if (subscribed !== true) return false;
      this.watchedWindows.add(windowId);
      return true;
    } catch {
      return false;
    }
  }
}
