/**
 * Electron Layout Service
 *
 * Signal-based state management for the Electron desktop 3-panel layout.
 * Manages workspace sidebar width, right-dock panel width/visibility
 * (the `editor*`-named signals below are this dock's slot — the git dock
 * fills it now that `@ptah-extension/editor` is gone, TASK_2026_385),
 * workspace folders, and layout persistence via state storage.
 *
 * Coordinates workspace switching, confirms active streams on close,
 * and issues the initial workspace:switch RPC on renderer load.
 */

import {
  Injectable,
  signal,
  computed,
  inject,
  DestroyRef,
  effect,
  untracked,
} from '@angular/core';
import {
  ActivationResultSchema,
  MESSAGE_TYPES,
  lastPathSegment,
} from '@ptah-extension/shared';
import type {
  SessionId,
  WorkspaceChangedPayload,
  ActivationKey,
  ActivationResult,
  WorkspaceActivationRequest,
} from '@ptah-extension/shared';
import { VSCodeService } from './vscode.service';
import { AppStateManager } from './app-state.service';
import { ClaudeRpcService } from './claude-rpc.service';
import { WORKSPACE_COORDINATOR } from '../tokens/workspace-coordinator.token';
import type { MessageHandler } from './message-router.types';
import {
  clampActiveWorkspaceIndex,
  persistedActiveFolderName,
  persistedWorkspaceFolders,
  type PersistedWorkspaceState,
  type WorkspaceFolder,
} from './electron-layout-persisted-state';

const LAYOUT_STATE_KEY = 'electron-layout';
const DEFAULT_SIDEBAR_WIDTH = 220;
const DEFAULT_EDITOR_WIDTH = 700;
const MIN_SIDEBAR_WIDTH = 160;
const MAX_SIDEBAR_WIDTH = 400;
const MIN_EDITOR_WIDTH = 300;
const DEFAULT_GIT_RAIL_WIDTH = 256;
const MIN_GIT_RAIL_WIDTH = 160;
const MAX_GIT_RAIL_WIDTH = 480;
/**
 * The Apps page's conversation column (left of its splitter). 360px is the
 * approved prototype's width; 240px keeps the header and composer usable. The
 * page lowers the max further so its surface panel keeps >= 360px.
 */
const DEFAULT_APPS_SPLIT_WIDTH = 360;
const MIN_APPS_SPLIT_WIDTH = 240;
const MAX_APPS_SPLIT_WIDTH = 1200;

/** Dynamic max: capped at 50% of viewport to prevent chat panel collapse below its 400px CSS min-width */
const MAX_EDITOR_WIDTH_RATIO = 0.5;

/**
 * Debounce delay for workspace switch RPC calls (ms).
 * Prevents rapid-fire RPC when user clicks through workspaces quickly.
 */
const SWITCH_DEBOUNCE_MS = 100;
const HOST_READ_RETRY_DELAYS_MS = [1_000, 3_000] as const;

export type FolderActivation =
  | { kind: 'active'; path: string }
  | { kind: 'cancelled' }
  | { kind: 'superseded' }
  | {
      kind: 'failed';
      stage: 'pick' | 'switch';
      path?: string;
      activePath: string | null;
    };

interface FolderActivationAttempt {
  readonly activationId: string;
  readonly settled: Promise<void>;
  readonly resolve: () => void;
  detached: boolean;
  key?: ActivationKey;
  terminal?: ActivationResult;
  reconciliation?: Promise<void>;
}

/** The folder shown before a run of quick switches, i.e. the last one the host had. */
interface SwitchBase {
  readonly path: string | undefined;
  readonly index: number;
  /** False once an earlier switch of the run reached the host. */
  certain: boolean;
}

export type FolderPickerOutcome = 'added' | 'cancelled' | 'failed';

@Injectable({ providedIn: 'root' })
export class ElectronLayoutService implements MessageHandler {
  private readonly vscodeService = inject(VSCodeService);
  private readonly appState = inject(AppStateManager);
  private readonly rpcService = inject(ClaudeRpcService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly coordinator = inject(WORKSPACE_COORDINATOR, {
    optional: true,
  });
  private readonly _workspaceSidebarWidth = signal(DEFAULT_SIDEBAR_WIDTH);
  private readonly _workspaceSidebarVisible = signal(false);
  private readonly _editorPanelWidth = signal(DEFAULT_EDITOR_WIDTH);
  private readonly _editorPanelVisible = signal(false);
  private readonly _gitRailWidth = signal(DEFAULT_GIT_RAIL_WIDTH);
  private readonly _gitRailCollapsed = signal(false);
  private readonly _appsSplitWidth = signal(DEFAULT_APPS_SPLIT_WIDTH);
  private readonly _sidebarDragging = signal(false);
  private readonly _editorDragging = signal(false);
  private readonly _workspaceFolders = signal<WorkspaceFolder[]>([]);
  private readonly _activeWorkspaceIndex = signal(0);
  /**
   * False in Electron until the first host sync settles (TASK_2026_721 D11):
   * until then the folder list is the cached guess, not the host's answer,
   * so the shell paints a loading state instead of the welcome. Always true
   * elsewhere, so VS Code never sees the loading state.
   */
  private readonly _workspaceResolved = signal(!this.vscodeService.isElectron);
  /** True from an optimistic folder selection until its backend switch settles. */
  private readonly _workspaceSwitchPending = signal(false);
  /** Refusal or failure message from the last workspace switch attempt, cleared on next switch or dismiss. */
  private readonly _workspaceSwitchError = signal<string | null>(null);
  /**
   * True while a backend sync runs. Kept apart from `_workspaceResolved` so an
   * external WORKSPACE_CHANGED sync never unmounts the shell content.
   */
  private readonly _syncInFlight = signal(false);
  /** Start of the initial workspace resolution, shared across loading view mounts. */
  readonly workspaceResolveStartedAt = Date.now();
  /** Basename of the active folder in the restored layout cache, if any. */
  private readonly _cachedWorkspaceName = signal<string | null>(null);
  private _switchId = 0;
  private readonly ordinarySwitches = new Set<Promise<unknown>>();
  /** Ordinary folder dialogs: they change nothing on the host while open. */
  private readonly openPickers = new Set<Promise<unknown>>();
  private switchBase: SwitchBase = { path: undefined, index: 0, certain: true };
  private debounceSettled: (() => void) | null = null;
  private activation: FolderActivationAttempt | null = null;
  private activationRetry: {
    timer: ReturnType<typeof setTimeout>;
    resume: () => void;
  } | null = null;
  /** A wake-up that arrived while the settlement loop was not asleep. */
  private activationWake = false;
  /**
   * Origin of the newest activation commit. One commit can send several pushes,
   * also after its reply, so a match does not clear it.
   */
  private activationOrigin: string | null = null;
  private disposed = false;
  private activationRequestId = 0;
  /**
   * The id of the newest {@link syncFromBackend} run. Kept apart from
   * `_switchId` because the cache fallback and user switches bump that one
   * too, and neither of them is a sync that will settle resolution later.
   */
  private _latestSyncId = 0;
  private _switchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private _pendingOriginRef: { current: string | null } = { current: null };
  readonly workspaceSidebarWidth = this._workspaceSidebarWidth.asReadonly();
  readonly workspaceSidebarVisible = this._workspaceSidebarVisible.asReadonly();
  readonly editorPanelWidth = this._editorPanelWidth.asReadonly();
  readonly editorPanelVisible = this._editorPanelVisible.asReadonly();
  readonly gitRailWidth = this._gitRailWidth.asReadonly();
  readonly gitRailCollapsed = this._gitRailCollapsed.asReadonly();
  readonly appsSplitWidth = this._appsSplitWidth.asReadonly();
  readonly appsSplitMinWidth = MIN_APPS_SPLIT_WIDTH;
  readonly appsSplitMaxWidth = MAX_APPS_SPLIT_WIDTH;
  readonly sidebarDragging = this._sidebarDragging.asReadonly();
  readonly editorDragging = this._editorDragging.asReadonly();
  readonly workspaceFolders = this._workspaceFolders.asReadonly();
  readonly activeWorkspaceIndex = this._activeWorkspaceIndex.asReadonly();

  readonly activeWorkspace = computed(() => {
    const folders = this._workspaceFolders();
    const index = this._activeWorkspaceIndex();
    return folders[index] ?? null;
  });

  readonly hasWorkspaceFolders = computed(
    () => this._workspaceFolders().length > 0,
  );

  /**
   * True once the first `workspace:getInfo` sync settled, whatever its
   * outcome. Starts true outside Electron.
   */
  readonly workspaceResolved = this._workspaceResolved.asReadonly();
  readonly workspaceSwitchPending = computed(
    () => this._workspaceSwitchPending() || this._syncInFlight(),
  );
  readonly workspaceSwitchError = this._workspaceSwitchError.asReadonly();

  clearWorkspaceSwitchError(): void {
    this._workspaceSwitchError.set(null);
  }

  /**
   * The workspace name to show while {@link workspaceResolved} is false.
   *
   * First the host's startup workspace root: the Electron preload reads it
   * with a sync `get-startup-config` IPC before Angular boots, and the host
   * restored its workspaces before it loaded this page, so it is the active
   * folder whenever there is one. Then the active folder of the cached layout.
   * `null` when neither names a folder.
   */
  readonly pendingWorkspaceName = computed<string | null>(() => {
    const root = this.vscodeService.config().workspaceRoot;
    const hostName = root ? lastPathSegment(root) : '';
    return hostName || this._cachedWorkspaceName();
  });

  readonly handledMessageTypes = [MESSAGE_TYPES.WORKSPACE_CHANGED];

  handleMessage(message: { type: string; payload?: unknown }): void {
    if (!this.vscodeService.isElectron) return;
    const payload = message.payload as WorkspaceChangedPayload | undefined;
    if (payload?.origin && payload.origin === this.activationOrigin) return;
    if (
      payload?.origin !== null &&
      payload?.origin !== undefined &&
      payload.origin === this._pendingOriginRef.current
    ) {
      this._pendingOriginRef.current = null;
      return;
    }
    if (this.activation) {
      this.supersedeWorkspaceSwitch();
      this.resumeActivationRetry();
      return;
    }
    const incomingPath = payload?.workspaceInfo?.path;
    const currentPath = this.activeWorkspace()?.path;
    if (incomingPath && currentPath && incomingPath === currentPath) {
      return;
    }
    void this.trackOrdinary(this.syncFromBackend(null));
  }

  constructor() {
    effect(() => {
      if (this.vscodeService.isConnected?.() && this.appState.isConnected?.()) {
        untracked(() => this.resumeActivationRetry());
      }
    });
    this.destroyRef.onDestroy(() => {
      this.disposed = true;
      this.supersedeWorkspaceSwitch();
      if (this.activation) this.finishActivation(this.activation);
    });
    if (this.vscodeService.isElectron) {
      if (!this.coordinator) {
        console.warn(
          '[ElectronLayout] Running in Electron without WORKSPACE_COORDINATOR — workspace coordination disabled',
        );
      }
      this.restoreLayout();
      this.setupWindowResizeHandler();
    }
  }

  /**
   * Re-clamp the right-dock panel width when the window is resized smaller.
   * Prevents the dock from exceeding 50% of viewport after a window shrink.
   */
  private setupWindowResizeHandler(): void {
    const handler = () => {
      const currentEditor = this._editorPanelWidth();
      const maxEditor = window.innerWidth * MAX_EDITOR_WIDTH_RATIO;
      if (currentEditor > maxEditor) {
        this._editorPanelWidth.set(Math.max(MIN_EDITOR_WIDTH, maxEditor));
      }
    };
    window.addEventListener('resize', handler);
    this.destroyRef.onDestroy(() => {
      window.removeEventListener('resize', handler);
    });
  }

  setWorkspaceSidebarWidth(width: number): void {
    const clamped = Math.min(
      Math.max(width, MIN_SIDEBAR_WIDTH),
      MAX_SIDEBAR_WIDTH,
    );
    this._workspaceSidebarWidth.set(clamped);
  }

  setSidebarDragging(value: boolean): void {
    this._sidebarDragging.set(value);
    if (!value) {
      this.persistLayout();
    }
  }

  toggleWorkspaceSidebar(): void {
    this._workspaceSidebarVisible.update((v) => !v);
    this.persistLayout();
  }

  setEditorPanelWidth(width: number): void {
    const maxWidth = window.innerWidth * MAX_EDITOR_WIDTH_RATIO;
    const clamped = Math.min(Math.max(width, MIN_EDITOR_WIDTH), maxWidth);
    this._editorPanelWidth.set(clamped);
  }

  setEditorDragging(value: boolean): void {
    this._editorDragging.set(value);
    if (!value) {
      this.persistLayout();
    }
  }

  toggleEditorPanel(): void {
    this._editorPanelVisible.update((v) => !v);
    this.persistLayout();
  }

  setEditorPanelVisible(visible: boolean): void {
    this._editorPanelVisible.set(visible);
    this.persistLayout();
  }

  setGitRailWidth(width: number): void {
    if (!Number.isFinite(width)) return;
    this._gitRailWidth.set(
      Math.min(Math.max(width, MIN_GIT_RAIL_WIDTH), MAX_GIT_RAIL_WIDTH),
    );
  }

  commitGitRailWidth(): void {
    this.persistLayout();
  }

  /**
   * One drag frame or key step of the Apps page splitter. Not persisted;
   * `commitAppsSplitWidth()` persists once the gesture ends.
   */
  setAppsSplitWidth(width: number): void {
    if (!Number.isFinite(width)) return;
    this._appsSplitWidth.set(
      Math.round(
        Math.min(Math.max(width, MIN_APPS_SPLIT_WIDTH), MAX_APPS_SPLIT_WIDTH),
      ),
    );
  }

  commitAppsSplitWidth(): void {
    this.persistLayout();
  }

  toggleGitRail(): void {
    this._gitRailCollapsed.update((collapsed) => !collapsed);
    this.persistLayout();
  }

  activateFolder(
    path: string,
    stillWanted: () => boolean,
  ): Promise<FolderActivation> {
    return this.openFolder(path, undefined, stillWanted);
  }

  pickAndActivateFolder(
    mode: 'open' | 'create',
    stillWanted: () => boolean,
  ): Promise<FolderActivation> {
    return this.openFolder(undefined, mode, stillWanted);
  }

  async whenCommitSettled(): Promise<void> {
    const attempt = this.activation;
    if (!attempt) return;
    attempt.detached = true;
    void this.reconcileActivation(attempt);
    await attempt.settled;
  }

  private trackOrdinary<T>(
    work: Promise<T>,
    pending = this.ordinarySwitches,
  ): Promise<T> {
    pending.add(work);
    const done = () => {
      pending.delete(work);
      if (this.activation && this.ordinarySwitches.size === 0)
        this.resumeActivationRetry();
    };
    void work.then(done, done);
    return work;
  }

  private async openFolder(
    path: string | undefined,
    mode: 'open' | 'create' | undefined,
    stillWanted: () => boolean,
  ): Promise<FolderActivation> {
    if (!this.vscodeService.isElectron || this.vscodeService.isRemoteClient) {
      return {
        kind: 'failed',
        stage: mode ? 'pick' : 'switch',
        path,
        activePath: this.activeWorkspace()?.path ?? null,
      };
    }
    // Let scheduled ordinary switches finish before claiming the host generation.
    const requestId = ++this.activationRequestId;
    let id = this._switchId;
    const wanted = () =>
      !this.disposed &&
      this._switchId === id &&
      requestId === this.activationRequestId &&
      stillWanted();
    await this.whenCommitSettled();
    if (!wanted()) return { kind: 'superseded' };
    while (this.ordinarySwitches.size + this.openPickers.size > 0) {
      await Promise.allSettled([...this.ordinarySwitches, ...this.openPickers]);
      if (!wanted()) return { kind: 'superseded' };
    }
    id = ++this._switchId;
    let resolve!: () => void;
    const settled = new Promise<void>((done) => {
      resolve = done;
    });
    const attempt: FolderActivationAttempt = {
      activationId: crypto.randomUUID(),
      settled,
      resolve,
      detached: false,
    };
    this.activation = attempt;
    let stage: 'pick' | 'switch' = mode ? 'pick' : 'switch';
    try {
      const begin = await this.activationCall({
        action: 'begin',
        activationId: attempt.activationId,
      });
      if (begin.activation?.activationId === attempt.activationId) {
        // The host schema is strict: a key with the other result fields is refused.
        const { activationId, generation } = begin.activation;
        attempt.key = { activationId, generation };
      }
      if (
        !wanted() ||
        attempt.detached ||
        !begin.success ||
        begin.activation?.state !== 'pending' ||
        !attempt.key
      ) {
        if (attempt.key) await this.reconcileActivation(attempt);
        else {
          await this.readActualWorkspace();
          this.finishActivation(attempt);
        }
        if (!wanted() || attempt.detached) return { kind: 'superseded' };
        return {
          kind: 'failed',
          stage,
          path,
          activePath: this.activeWorkspace()?.path ?? null,
        };
      }
      const expectedActive = begin.activation.activePath;
      if (mode) {
        const params = { mode, pickOnly: true, activation: attempt.key };
        const picked = await this.rpcService.call(
          'workspace:addFolder',
          params,
          { timeout: 300_000 },
        );
        if (!wanted() || attempt.detached || attempt.terminal) {
          await this.reconcileActivation(attempt);
          return { kind: 'superseded' };
        }
        if (
          !picked.isSuccess() ||
          !picked.data ||
          picked.data.error ||
          !picked.data.path
        ) {
          const cancelled =
            picked.isSuccess() &&
            picked.data &&
            !picked.data.error &&
            !picked.data.path;
          await this.reconcileActivation(attempt);
          if (!wanted()) return { kind: 'superseded' };
          return cancelled
            ? { kind: 'cancelled' }
            : {
                kind: 'failed',
                stage,
                activePath: this.activeWorkspace()?.path ?? null,
              };
        }
        path = picked.data.path;
      }
      stage = 'switch';
      if (!wanted() || attempt.detached || attempt.terminal || !path) {
        await this.reconcileActivation(attempt);
        return { kind: 'superseded' };
      }
      const origin = crypto.randomUUID();
      this.activationOrigin = origin;
      const committed = await this.activationCall(
        { ...attempt.key, action: 'commit', expectedActive, register: true },
        path,
        origin,
      );
      if (!wanted()) attempt.detached = true;
      const terminal = this.matchingTerminal(attempt, committed.activation);
      if (terminal && (terminal.state !== 'active' || committed.success)) {
        attempt.terminal = terminal;
      }
      // Even a terminal answer describes the past. Read the host before painting it.
      await this.reconcileActivation(attempt);
      if (!wanted() || attempt.detached) return { kind: 'superseded' };
      if (
        attempt.terminal?.state === 'active' &&
        attempt.terminal.activePath !== null &&
        this.activeWorkspace()?.path === attempt.terminal.activePath
      ) {
        return { kind: 'active', path: attempt.terminal.activePath };
      }
      if (
        !wanted() ||
        attempt.terminal?.state === 'superseded' ||
        attempt.terminal?.state === 'invalidated'
      ) {
        return { kind: 'superseded' };
      }
      return {
        kind: 'failed',
        stage,
        path,
        activePath: this.activeWorkspace()?.path ?? null,
      };
    } catch {
      // A lost commit reply is not evidence that the host stopped preparing.
      if (attempt.key) await this.reconcileActivation(attempt);
      else {
        await this.readActualWorkspace();
        this.finishActivation(attempt);
      }
      if (!wanted()) return { kind: 'superseded' };
      return {
        kind: 'failed',
        stage,
        path,
        activePath: this.activeWorkspace()?.path ?? null,
      };
    }
  }

  private async activationCall(
    activation: WorkspaceActivationRequest,
    path = '',
    origin?: string,
  ): Promise<{ success: boolean; activation?: ActivationResult }> {
    // The host ignores path for begin/status/invalidate; keep compatibility with ordinary callers' registry entry.
    const params = { path, activation, origin };
    const result = await this.rpcService.call('workspace:switch', params, {
      timeout: 15_000,
    });
    const data = result.data;
    const parsed = ActivationResultSchema.safeParse(
      data && 'activation' in data ? data.activation : undefined,
    );
    return {
      success: result.isSuccess() && data?.success === true,
      activation: parsed.success ? parsed.data : undefined,
    };
  }

  private matchingTerminal(
    attempt: FolderActivationAttempt,
    result?: ActivationResult,
  ): ActivationResult | undefined {
    return result &&
      result.activationId === attempt.key?.activationId &&
      result.generation === attempt.key.generation &&
      result.state !== 'pending'
      ? result
      : undefined;
  }

  private reconcileActivation(attempt: FolderActivationAttempt): Promise<void> {
    if (attempt.reconciliation) return attempt.reconciliation;
    attempt.reconciliation = this.settleActivation(attempt);
    return attempt.reconciliation;
  }

  private async settleActivation(
    attempt: FolderActivationAttempt,
  ): Promise<void> {
    let retryDelay = 1_000;
    while (!this.disposed && this.activation === attempt) {
      this.activationWake = false;
      if (!attempt.terminal && attempt.key) {
        for (const action of ['status', 'invalidate'] as const) {
          try {
            const result = await this.activationCall({
              ...attempt.key,
              action,
            });
            attempt.terminal ??= result.success
              ? this.matchingTerminal(attempt, result.activation)
              : undefined;
            if (attempt.terminal) break;
          } catch {
            // Keep the departure gate closed until the host answers for this key.
          }
        }
      }
      // Only a read that starts after the terminal answer proves the final state.
      const terminal = attempt.terminal;
      const refreshed = await this.readActualWorkspace();
      if (this.activation !== attempt || this.disposed) return;
      if (terminal && refreshed) {
        this.finishActivation(attempt);
        return;
      }
      if (this.activationWake) continue;
      await new Promise<void>((resume) => {
        this.activationRetry = {
          timer: setTimeout(() => {
            this.activationRetry = null;
            resume();
          }, retryDelay),
          resume,
        };
      });
      retryDelay = Math.min(retryDelay * 2, 15_000);
    }
  }

  private finishActivation(attempt: FolderActivationAttempt): void {
    if (this.activation === attempt) {
      this.activation = null;
      this.resumeActivationRetry();
    }
    attempt.resolve();
  }

  private resumeActivationRetry(): void {
    if (!this.activationRetry) {
      this.activationWake = true;
      return;
    }
    const { timer, resume } = this.activationRetry;
    clearTimeout(timer);
    this.activationRetry = null;
    resume();
  }

  /** Ordinary host changes still in flight, without the caller's own one. */
  private otherSwitches(own?: Promise<unknown>): Promise<unknown>[] {
    return [...this.ordinarySwitches].filter((work) => work !== own);
  }

  private async readActualWorkspace(own?: Promise<unknown>): Promise<boolean> {
    if (this.otherSwitches(own).length > 0) return false;
    const id = this._switchId;
    try {
      const result = await this.rpcService.call(
        'workspace:getInfo',
        {},
        { timeout: 15_000 },
      );
      if (
        this.disposed ||
        this.otherSwitches(own).length > 0 ||
        id !== this._switchId ||
        !result.isSuccess() ||
        !result.data
      )
        return false;
      const info = result.data;
      const folders = info.folders ?? [];
      const activePath = info.activeFolder ?? info.root ?? null;
      if (activePath && !folders.includes(activePath)) return false;
      this._workspaceFolders.set(
        folders.map((path) => ({ path, name: this.folderName(path) })),
      );
      const previousIndex = this._activeWorkspaceIndex();
      this._activeWorkspaceIndex.set(
        activePath ? folders.indexOf(activePath) : -1,
      );
      if (activePath) this.coordinateWorkspaceSwitch(activePath, previousIndex);
      else {
        this.appState.setWorkspaceInfo(null);
        this.coordinateWorkspaceCleared();
      }
      this.persistLayout();
      return true;
    } catch (error) {
      // degradation-audit: reported - logged here; the callers keep the last
      // folder state and read it again after the next change.
      console.warn('[ElectronLayout] Could not read the open folder:', error);
      return false;
    }
  }

  /**
   * Programmatically add a workspace folder by its absolute path.
   * Used by WorktreeService to auto-register newly created worktrees.
   * Deduplicates against existing folders and auto-switches to the new folder.
   *
   * Unlike addFolder(), this does not open a file dialog -- it directly
   * registers the given path as a workspace folder.
   */
  async addFolderByPath(folderPath: string): Promise<void> {
    if (this.activation) this.supersedeWorkspaceSwitch();
    const existing = this._workspaceFolders();
    if (existing.some((f) => f.path === folderPath)) {
      const existingIndex = existing.findIndex((f) => f.path === folderPath);
      if (existingIndex >= 0) {
        this.switchWorkspace(existingIndex);
      }
      return;
    }
    try {
      const result = await this.trackOrdinary(
        this.rpcService.call('workspace:registerFolder', {
          path: folderPath,
        }),
      );
      if (!result.isSuccess() || !result.data?.success) {
        console.error(
          '[ElectronLayout] Failed to register folder with backend:',
          result.isSuccess() ? result.data?.error : 'RPC failed',
        );
        return;
      }
    } catch (error) {
      console.error(
        '[ElectronLayout] workspace:registerFolder RPC failed:',
        error,
      );
      return;
    }

    this._workspaceFolders.update((folders) => [
      ...folders,
      {
        path: folderPath,
        name: this.folderName(folderPath),
      },
    ]);

    const newIndex = this._workspaceFolders().length - 1;
    this.switchWorkspace(newIndex);
  }

  async addFolder(mode?: 'open' | 'create'): Promise<FolderPickerOutcome> {
    if (this.activation) this.supersedeWorkspaceSwitch();
    try {
      if (
        this.vscodeService.isRemoteClient &&
        !this.vscodeService.isAvailableRemotely('workspace:addFolder')
      ) {
        return await this.addFolderFromRecent();
      }

      const result = await this.trackOrdinary(
        this.rpcService.call('workspace:addFolder', mode ? { mode } : {}, {
          timeout: 300_000,
        }),
        this.openPickers,
      );
      if (!result.isSuccess() || !result.data) return 'failed';

      const data = result.data;
      if (!data.path) {
        if (data.error) {
          console.error('[ElectronLayout] addFolder error:', data.error);
          return 'failed';
        }
        return 'cancelled';
      }
      const existing = this._workspaceFolders();
      if (existing.some((f) => f.path === data.path)) {
        const existingIndex = existing.findIndex((f) => f.path === data.path);
        if (existingIndex >= 0) {
          this.switchWorkspace(existingIndex);
        }
        return 'added';
      }

      this._workspaceFolders.update((folders) => [
        ...folders,
        {
          path: data.path!,
          name: data.name || this.folderName(data.path!),
        },
      ]);
      const newIndex = this._workspaceFolders().length - 1;
      this.switchWorkspace(newIndex);
      return 'added';
    } catch (error) {
      // degradation-audit: reported — callers receive failed and display a retryable folder error.
      console.error('[ElectronLayout] Failed to add folder:', error);
      return 'failed';
    }
  }

  private async addFolderFromRecent(): Promise<FolderPickerOutcome> {
    const result = await this.rpcService.call('workspace:listRecent', {});
    if (!result.isSuccess() || !result.data) return 'failed';
    const existing = this._workspaceFolders();
    const candidate = result.data.workspaces.find(
      (w) => !existing.some((f) => f.path === w.path),
    );
    if (!candidate) return 'cancelled';
    this._workspaceFolders.update((folders) => [
      ...folders,
      { path: candidate.path, name: candidate.name },
    ]);
    const newIndex = this._workspaceFolders().length - 1;
    this.switchWorkspace(newIndex);
    return 'added';
  }

  /**
   * Remove a workspace folder by index.
   *
   * Before removal, checks for streaming tabs in the workspace.
   * If streaming tabs exist, shows a confirmation dialog. On confirm, sends
   * chat:abort RPC for each streaming session before proceeding with removal.
   * After removal, cleans up TabManagerService and git service state via the
   * WORKSPACE_COORDINATOR.
   *
   * Removal destroys the workspace's tab state, so every remaining (idle)
   * session of the workspace is ended too: once the backend accepted
   * `workspace:removeFolder`, and before cleanup destroys the tabs, each of the
   * workspace's session ids not already aborted as streaming and not open in
   * another workspace's tabs gets a fire-and-forget `chat:abort`. Cancel or a
   * backend rejection ends nothing extra. Switching workspaces never ends a
   * session.
   *
   * Handles edge case: removing the only workspace resets to "no workspace" state.
   * Returns false when index is invalid, user cancels, or backend rejects removal.
   */
  async removeFolder(index: number): Promise<boolean> {
    const folders = this._workspaceFolders();
    if (!Number.isInteger(index) || index < 0 || index >= folders.length)
      return false;

    // A device cannot close a host folder: stop before any session is aborted.
    if (!this.vscodeService.isAvailableRemotely('workspace:removeFolder'))
      return false;

    if (this.activation) this.supersedeWorkspaceSwitch();
    const removedFolder = folders[index];
    let streamingSessionIds: readonly SessionId[] = [];
    if (this.coordinator) {
      streamingSessionIds = this.coordinator.getStreamingSessionIds(
        removedFolder.path,
      );
      // A streaming session also open in a workspace that stays keeps
      // running there; only sessions this workspace alone shows are ended, and
      // only those are counted in (and trigger) the confirm.
      const openElsewhere = this.sessionIdsOpenIn(
        folders.filter((_, i) => i !== index),
      );
      const toAbort = streamingSessionIds.filter(
        (sessionId) => !openElsewhere.has(sessionId),
      );

      if (toAbort.length > 0) {
        const confirmed = await this.coordinator.confirm({
          title: 'Close Workspace?',
          message: `This workspace has ${toAbort.length} active streaming session${
            toAbort.length > 1 ? 's' : ''
          }. Closing it will abort ${
            toAbort.length > 1 ? 'them' : 'it'
          }. Continue?`,
          confirmLabel: 'Close Workspace',
          cancelLabel: 'Cancel',
          confirmStyle: 'error',
        });

        if (!confirmed) {
          return false;
        }
        await Promise.allSettled(
          toAbort.map((sessionId) => this.dispatchSessionAbort(sessionId)),
        );
      }
    }
    try {
      const result = await this.trackOrdinary(
        this.rpcService.call('workspace:removeFolder', {
          path: removedFolder.path,
        }),
      );
      if (!result.isSuccess()) {
        console.error(
          '[ElectronLayout] Backend rejected folder removal:',
          result,
        );
        return false;
      }
    } catch (error) {
      console.error(
        '[ElectronLayout] Failed to remove folder from backend:',
        error,
      );
      return false;
    }
    this.supersedeWorkspaceSwitch();
    // Read the removed workspace's sessions now: after the backend accepted
    // the removal and before cleanupWorkspaceState destroys its tabs.
    this.abortIdleSessionsOfRemovedFolder(
      removedFolder.path,
      streamingSessionIds,
      folders.filter((_, i) => i !== index),
    );
    this._workspaceFolders.update((f) => f.filter((_, i) => i !== index));

    const newLength = this._workspaceFolders().length;
    if (newLength === 0) {
      this._activeWorkspaceIndex.set(0);
    } else if (this._activeWorkspaceIndex() >= newLength) {
      this._activeWorkspaceIndex.set(newLength - 1);
    }
    this.cleanupWorkspaceState(removedFolder.path);
    const newActive = this.activeWorkspace();
    if (newActive) {
      this.coordinateWorkspaceSwitch(
        newActive.path,
        this._activeWorkspaceIndex(),
      );
    } else {
      this.coordinateWorkspaceCleared();
    }

    this.persistLayout();
    return true;
  }

  /**
   * Switch to a workspace by index.
   *
   * Implements debounced workspace switching with stale-response
   * protection. The UI updates immediately (signal set before RPC) for instant
   * perceived switch. The backend RPC is debounced by 100ms to handle rapid
   * clicking. A switchId counter ensures stale RPC responses are discarded.
   *
   * After RPC success: coordinates TabManagerService, the git services, and
   * VSCodeService updates for the new workspace.
   */
  switchWorkspace(index: number): void {
    const folders = this._workspaceFolders();
    if (!Number.isInteger(index) || index < 0 || index >= folders.length)
      return;
    this._workspaceSwitchError.set(null);
    if (
      this._activeWorkspaceIndex() === index &&
      this.vscodeService.config().workspaceRoot === folders[index].path
    ) {
      return;
    }
    if (!this._workspaceSwitchPending()) {
      this.switchBase = {
        path: this.activeWorkspace()?.path,
        index: this._activeWorkspaceIndex(),
        certain: true,
      };
    } else if (this._switchDebounceTimer === null) {
      // The replaced switch was already sent, so the host can be on its folder.
      this.switchBase.certain = false;
    }
    this._workspaceSwitchPending.set(true);
    this._activeWorkspaceIndex.set(index);
    this.persistLayout();
    const folder = folders[index];
    this.debouncedWorkspaceSwitch(folder.path);
  }

  setWorkspaceFolders(folders: WorkspaceFolder[]): void {
    this._workspaceFolders.set(folders);
  }

  /**
   * Debounce workspace switch RPC calls. If called again within SWITCH_DEBOUNCE_MS,
   * the previous pending switch is cancelled and replaced with the new one.
   * Uses a switchId counter to discard stale RPC responses.
   */
  private debouncedWorkspaceSwitch(newPath: string): void {
    if (this._switchDebounceTimer !== null) {
      clearTimeout(this._switchDebounceTimer);
      this._switchDebounceTimer = null;
    }
    this.debounceSettled?.();
    const scheduled = new Promise<void>((resolve) => {
      this.debounceSettled = resolve;
    });
    void this.trackOrdinary(scheduled);
    this.supersedeActivation();
    const currentSwitchId = ++this._switchId;

    this._switchDebounceTimer = setTimeout(async () => {
      this._switchDebounceTimer = null;
      const resolveDebounce = this.debounceSettled;
      this.debounceSettled = null;
      const origin = crypto.randomUUID();
      this._pendingOriginRef.current = origin;

      try {
        const result = await this.trackOrdinary(
          this.rpcService.call('workspace:switch', {
            path: newPath,
            origin,
          }),
        );
        if (this._switchId !== currentSwitchId) {
          return;
        }

        if (!result.isSuccess() || !result.data?.success) {
          console.error(
            '[ElectronLayout] workspace:switch RPC failed:',
            result,
          );
          this._pendingOriginRef.current = null;
          this._workspaceSwitchError.set(
            this.extractWorkspaceSwitchError(result),
          );
          // A transport error does not say whether the host switched.
          if (!result.isSuccess()) this.switchBase.certain = false;
          await this.restoreHostFolder(scheduled, currentSwitchId);
          return;
        }
        this._workspaceSwitchError.set(null);
        this.coordinateWorkspaceSwitch(newPath, this.switchBaseIndex());
      } catch (error) {
        if (this._switchId === currentSwitchId) {
          console.error('[ElectronLayout] Failed to switch workspace:', error);
          this._pendingOriginRef.current = null;
          this._workspaceSwitchError.set(
            error instanceof Error && error.message.trim()
              ? error.message.trim()
              : 'Could not switch workspace.',
          );
          this.switchBase.certain = false;
          await this.restoreHostFolder(scheduled, currentSwitchId);
        }
      } finally {
        resolveDebounce?.();
        if (this._switchId === currentSwitchId)
          this._workspaceSwitchPending.set(false);
      }
    }, SWITCH_DEBOUNCE_MS);
  }

  private extractWorkspaceSwitchError(result: {
    readonly error?: unknown;
    readonly data?: unknown;
  }): string {
    const resultError =
      typeof result.error === 'string' ? result.error.trim() : '';
    if (resultError) return resultError;
    const data = result.data;
    const dataError =
      data &&
      typeof data === 'object' &&
      'error' in data &&
      typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error.trim()
        : '';
    return dataError || 'Could not switch workspace.';
  }

  private switchBaseIndex(): number {
    const { path, index } = this.switchBase;
    const current = this._workspaceFolders().findIndex((f) => f.path === path);
    return current >= 0 ? current : index;
  }

  /**
   * Undo an optimistic selection that the host did not take. Goes back to the
   * folder from before the run of switches, then reads the host when a switch
   * of the run can still have changed it.
   */
  private async restoreHostFolder(
    own: Promise<unknown>,
    switchId: number,
  ): Promise<void> {
    this._activeWorkspaceIndex.set(this.switchBaseIndex());
    this.persistLayout();
    if (this.switchBase.certain) return;
    while (this.otherSwitches(own).length > 0) {
      await Promise.allSettled(this.otherSwitches(own));
      if (this._switchId !== switchId) return;
    }
    // Two failures in a row would leave the base folder on screen, so read again.
    for (const delay of HOST_READ_RETRY_DELAYS_MS) {
      if (await this.readActualWorkspace(own)) return;
      await new Promise<void>((resume) => setTimeout(resume, delay));
      if (this.disposed || this._switchId !== switchId) return;
    }
    await this.readActualWorkspace(own);
  }

  private supersedeActivation(): void {
    if (this.activation) {
      this.activation.detached = true;
      void this.reconcileActivation(this.activation);
    }
  }

  /** Invalidate a user switch when a backend sync, restore, or removal takes over. */
  private supersedeWorkspaceSwitch(): number {
    this.supersedeActivation();
    this.debounceSettled?.();
    this.debounceSettled = null;
    if (this._switchDebounceTimer !== null) {
      clearTimeout(this._switchDebounceTimer);
      this._switchDebounceTimer = null;
    }
    this._pendingOriginRef.current = null;
    this._workspaceSwitchPending.set(false);
    return ++this._switchId;
  }

  /**
   * Coordinate all frontend services after a workspace switch.
   * Called after workspace:switch RPC succeeds or during removeFolder when
   * switching to a new active workspace.
   *
   * Uses WORKSPACE_COORDINATOR DI token (provided by chat library) to avoid
   * circular dependencies between core and chat/git-ui.
   *
   * If coordination fails,
   * reverts _activeWorkspaceIndex to the previous value to prevent leaving
   * the UI in an inconsistent state (sidebar showing workspace A, but chat
   * showing workspace B's tabs).
   */
  private coordinateWorkspaceSwitch(
    newPath: string,
    previousIndex: number,
  ): void {
    try {
      if (this.coordinator) {
        const result = this.coordinator.switchWorkspace(newPath);
        if (result instanceof Promise) {
          result.catch((error) => {
            console.error(
              '[ElectronLayout] Async workspace coordination failed:',
              error,
            );
          });
        }
      }
      this.vscodeService.updateWorkspaceRoot(newPath);
      const workspaceName = this.folderName(newPath);
      this.appState.setWorkspaceInfo({
        name: workspaceName,
        path: newPath,
        type: 'workspace',
      });
    } catch (error) {
      console.error(
        '[ElectronLayout] Failed to coordinate workspace switch:',
        error,
      );
      const targetIndex = this._workspaceFolders().findIndex(
        (f) => f.path === newPath,
      );
      if (targetIndex >= 0 && this._activeWorkspaceIndex() === targetIndex) {
        this._activeWorkspaceIndex.set(previousIndex);
        this.persistLayout();
        console.warn(
          `[ElectronLayout] Reverted activeWorkspaceIndex from ${targetIndex} to ${previousIndex} after coordination failure`,
        );
      }
    }
  }

  /**
   * The mirror of {@link coordinateWorkspaceSwitch} for "no workspace".
   *
   * Both of this service's zero-folder paths — closing the last folder, and a
   * host sync that reports none with nothing cached — used to just call
   * `updateWorkspaceRoot('')` and tell nobody. That left
   * `WorkspaceScopeService` still naming the folder that had been closed, so
   * reopening it was a switch to the "already active" workspace, which
   * correctly early-returns; every scope-keyed cache then served its
   * pre-closure snapshot, and the folder's `.ptah/plugins` can have changed
   * while it was closed (TASK_2026_345, judge round 2).
   *
   * Routed through the coordinator rather than touching the scope from here so
   * that `switchTo` keeps exactly one owner. Core defines the port; the chat
   * library implements the fan-out. Non-fatal for the same reason the switch
   * path is: a coordinator that throws must not leave the sidebar wedged, and
   * `updateWorkspaceRoot('')` still has to run either way.
   */
  private coordinateWorkspaceCleared(): void {
    if (this.coordinator) {
      try {
        const result = this.coordinator.clearWorkspace();
        if (result instanceof Promise) {
          result.catch((error) => {
            console.error(
              '[ElectronLayout] Async workspace clear coordination failed:',
              error,
            );
          });
        }
      } catch (error) {
        console.error(
          '[ElectronLayout] Failed to coordinate workspace clear:',
          error,
        );
      }
    }
    this.vscodeService.updateWorkspaceRoot('');
  }

  /**
   * End the sessions of a removed workspace that the streaming abort did not
   * cover. A session also shown by a tab of a workspace that stays open is
   * kept (`openSessionTab` de-duplicates within the active workspace only, so
   * the same session can be open in two workspaces). Fire-and-forget: a
   * failure is logged and never blocks the removal.
   */
  private abortIdleSessionsOfRemovedFolder(
    removedPath: string,
    alreadyAborted: readonly SessionId[],
    remainingFolders: readonly WorkspaceFolder[],
  ): void {
    const coordinator = this.coordinator;
    if (!coordinator) return;
    try {
      const workspaceSessionIds = coordinator.getSessionIds(removedPath);
      if (workspaceSessionIds.length === 0) return;
      const skip = this.sessionIdsOpenIn(remainingFolders);
      for (const id of alreadyAborted) skip.add(id);
      for (const sessionId of workspaceSessionIds) {
        if (skip.has(sessionId)) continue;
        skip.add(sessionId);
        void this.dispatchSessionAbort(sessionId);
      }
    } catch (error) {
      // Never let session ending block the local removal that follows.
      console.error(
        '[ElectronLayout] Failed to end sessions of removed workspace:',
        error,
      );
    }
  }

  /**
   * Session ids shown by the tabs of the given (staying) folders: the shared
   * rule both removal abort paths use to keep a session open elsewhere.
   * Only in-memory partitions count; a workspace never visited in this app
   * run has none, and it cannot own a live process either (one exists only
   * for a session sent to or resumed in this run, which requires a visit).
   */
  private sessionIdsOpenIn(
    folders: readonly WorkspaceFolder[],
  ): Set<SessionId> {
    const ids = new Set<SessionId>();
    if (!this.coordinator) return ids;
    for (const folder of folders) {
      for (const id of this.coordinator.getSessionIds(folder.path)) {
        ids.add(id);
      }
    }
    return ids;
  }

  /**
   * Send `chat:abort` for one session. Never rejects: a failed result is
   * logged with `console.warn`, a rejected call with `console.error`.
   */
  private async dispatchSessionAbort(sessionId: SessionId): Promise<void> {
    try {
      const result = await this.rpcService.call('chat:abort', {
        sessionId,
        source: 'workspace-remove',
      });
      if (!result.isSuccess()) {
        console.warn(
          `[ElectronLayout] Backend did not abort session ${sessionId}:`,
          result,
        );
      }
    } catch (error) {
      console.error(
        `[ElectronLayout] Failed to abort session ${sessionId}:`,
        error,
      );
    }
  }

  /**
   * Clean up workspace state via the coordinator.
   */
  private cleanupWorkspaceState(workspacePath: string): void {
    if (this.coordinator) {
      try {
        const result = this.coordinator.removeWorkspaceState(workspacePath);
        if (result instanceof Promise) {
          result.catch((error) => {
            console.error(
              '[ElectronLayout] Async workspace cleanup failed:',
              error,
            );
          });
        }
      } catch (error) {
        console.error(
          '[ElectronLayout] Failed to clean up workspace state:',
          error,
        );
      }
    }
  }

  private persistLayout(): void {
    const state = {
      sidebarWidth: this._workspaceSidebarWidth(),
      sidebarVisible: this._workspaceSidebarVisible(),
      editorWidth: this._editorPanelWidth(),
      editorVisible: this._editorPanelVisible(),
      gitRailWidth: this._gitRailWidth(),
      gitRailCollapsed: this._gitRailCollapsed(),
      appsSplitWidth: this._appsSplitWidth(),
    };
    this.vscodeService.setState(LAYOUT_STATE_KEY, state);
  }

  /**
   * Restore layout from persisted webview state.
   *
   * After restoring workspace folders and active index,
   * sends an initial workspace:switch RPC for the active workspace to ensure the
   * backend activates the correct child container on renderer load. Also
   * coordinates TabManagerService and the git services for the restored
   * workspace.
   */
  private restoreLayout(): void {
    const state = this.vscodeService.getState<{
      sidebarWidth?: number;
      sidebarVisible?: boolean;
      editorWidth?: number;
      editorVisible?: boolean;
      gitRailWidth?: number;
      gitRailCollapsed?: boolean;
      appsSplitWidth?: number;
      workspaceFolders?: unknown[];
      activeWorkspaceIndex?: number;
    }>(LAYOUT_STATE_KEY);
    if (state) {
      if (typeof state.sidebarWidth === 'number') {
        this.setWorkspaceSidebarWidth(state.sidebarWidth);
      }
      if (typeof state.sidebarVisible === 'boolean') {
        this._workspaceSidebarVisible.set(state.sidebarVisible);
      }
      if (typeof state.editorWidth === 'number') {
        this.setEditorPanelWidth(state.editorWidth);
      }
      if (typeof state.gitRailWidth === 'number') {
        this.setGitRailWidth(state.gitRailWidth);
      }
      if (typeof state.gitRailCollapsed === 'boolean') {
        this._gitRailCollapsed.set(state.gitRailCollapsed);
      }
      // NaN/Infinity pass the typeof check; the setter drops them, so the
      // default stays.
      if (typeof state.appsSplitWidth === 'number') {
        this.setAppsSplitWidth(state.appsSplitWidth);
      }
      // A non-number (or NaN/Infinity) keeps the `null` default.
      this._cachedWorkspaceName.set(persistedActiveFolderName(state));
    }
    void this.trackOrdinary(this.syncFromBackend(state ?? null));
  }

  /**
   * Single authoritative method that owns ++_switchId and the full
   *   workspace:getInfo → workspace:switch → coordinateWorkspaceSwitch
   * sequence.
   *
   * Both restoreLayout() and handleMessage() delegate here so the two
   * call sites cannot race each other: whichever bumps _switchId last
   * wins; earlier in-flight calls bail at the stale-id guard.
   *
   * Its `finally` marks the workspace resolved on every outcome (success,
   * failed result, throw, or a user switch that superseded it; the user's own
   * switch drives the UI from there), unless a newer sync started, which then
   * settles resolution itself. A cache fallback resolves only once its
   * `workspace:switch` settled. Every RPC here is bounded by
   * `ClaudeRpcService`'s default 30 s timeout, so resolution cannot hang.
   *
   * @param cachedState - Persisted webview state available as a fallback
   *   when the backend has no workspaces. Pass null when there is no
   *   cached state (first launch, or handleMessage path).
   */
  private async syncFromBackend(
    cachedState: PersistedWorkspaceState | null,
  ): Promise<void> {
    const syncId = this.supersedeWorkspaceSwitch();
    this._latestSyncId = syncId;
    this._syncInFlight.set(true);

    try {
      const result = await this.rpcService.call('workspace:getInfo', {});

      if (this._switchId !== syncId) return;

      if (result.isSuccess() && result.data) {
        const info = result.data;

        if (info.folders && info.folders.length > 0) {
          const backendFolders: WorkspaceFolder[] = info.folders.map(
            (p: string) => ({
              path: p,
              name: this.folderName(p),
            }),
          );
          this._workspaceFolders.set(backendFolders);

          const activeIndex = info.activeFolder
            ? Math.max(0, info.folders.indexOf(info.activeFolder))
            : 0;
          this._activeWorkspaceIndex.set(activeIndex);

          const activePath = backendFolders[activeIndex]?.path;
          if (activePath) {
            const switchResult = await this.rpcService.call(
              'workspace:switch',
              {
                path: activePath,
              },
            );

            if (this._switchId !== syncId) return;

            if (switchResult.isSuccess()) {
              this.coordinateWorkspaceSwitch(activePath, activeIndex);
            } else {
              console.error(
                '[ElectronLayout] workspace:switch RPC failed during sync:',
                switchResult,
              );
            }
          }
          this.persistLayout();
        } else {
          if (cachedState) {
            await this.fallBackToPersistedFolders(cachedState);
          } else {
            this._workspaceFolders.set([]);
            this._activeWorkspaceIndex.set(0);
            this.appState.setWorkspaceInfo(null);
            this.coordinateWorkspaceCleared();
          }
        }
      } else if (cachedState) {
        await this.fallBackToPersistedFolders(cachedState);
      }
    } catch {
      // degradation-audit: optional-capability - a failed workspace:getInfo or
      // workspace:switch leaves the folder rail on the last persisted layout
      // rather than blanking it, so nothing fabricates an empty workspace; the
      // host stays authoritative and the next sync or explicit switch reports
      // its own failure through the RPC result the user acted on.
      if (this._switchId !== syncId) return;
      if (cachedState) await this.fallBackToPersistedFolders(cachedState);
    } finally {
      if (this._latestSyncId === syncId) {
        this._workspaceResolved.set(true);
        this._syncInFlight.set(false);
      }
    }
  }

  /**
   * Restore the folder rail from the persisted layout and persist it, then
   * switch the host to the restored active folder. The rail updates
   * synchronously; the returned promise settles with the switch and never
   * rejects, so {@link syncFromBackend} can wait for it before it resolves.
   */
  private async fallBackToPersistedFolders(
    state: PersistedWorkspaceState,
  ): Promise<void> {
    const folders = persistedWorkspaceFolders(state);
    if (folders) this._workspaceFolders.set(folders);
    if (typeof state.activeWorkspaceIndex === 'number') {
      this._activeWorkspaceIndex.set(
        clampActiveWorkspaceIndex(
          state.activeWorkspaceIndex,
          this._workspaceFolders().length,
        ),
      );
    }
    this.persistLayout();

    const restoredIndex = this._activeWorkspaceIndex();
    const activePath = this._workspaceFolders()[restoredIndex]?.path;
    if (!activePath) return;
    const restoreSwitchId = this.supersedeWorkspaceSwitch();
    try {
      const result = await this.rpcService.call('workspace:switch', {
        path: activePath,
      });
      if (this._switchId !== restoreSwitchId) return;
      if (result.isSuccess()) {
        this.coordinateWorkspaceSwitch(activePath, restoredIndex);
      } else {
        console.error(
          '[ElectronLayout] Fallback workspace:switch failed:',
          result,
        );
      }
    } catch (error: unknown) {
      console.error(
        '[ElectronLayout] Fallback workspace:switch failed:',
        error,
      );
    }
  }

  /**
   * The display name for a workspace folder.
   *
   * Delegates to the shared helper rather than keeping its own
   * `split(sep).pop() || path`, which is what this was. That form returns `''`
   * for a path with a trailing separator and the `|| folderPath` guard then put
   * the ENTIRE path in the sidebar's folder-name slot; `lastPathSegment` drops
   * empty segments instead. Kept as a method so the four call sites read the
   * same as before.
   */
  private folderName(folderPath: string): string {
    return lastPathSegment(folderPath);
  }
}
