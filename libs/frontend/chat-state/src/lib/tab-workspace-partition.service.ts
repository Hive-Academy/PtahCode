import { Injectable, signal } from '@angular/core';
import type { Location, Target } from '@ptah-extension/chat-types';
import { TabState } from '@ptah-extension/chat-types';
import { v4 as uuidv4 } from 'uuid';
import { withTerminalFailureSeq } from './terminal-failure-seq';
import {
  createTabOwner,
  readTabTarget,
  replaceTabOwner,
  type TabOwner,
} from './tab-owner';
import {
  buildPersistedTabState,
  isLocalTab,
  persistNeeded,
  sanitizeRestoredTab,
  sanitizeRestoredTabs,
  type PersistedSnapshot,
} from './tab-persistence';

/**
 * Internal type for a workspace's tab set stored in the workspace tab map.
 * Contains the full tab array and the active tab ID for that workspace.
 */
export interface WorkspaceTabSet {
  tabs: TabState[];
  activeTabId: string | null;
}

/**
 * Result of a cross-workspace tab lookup.
 * Includes the tab and the workspace it belongs to.
 *
 * `workspacePath` is `null` when the tab is in the active tab set and no
 * workspace is active (the VS Code panel never activates one): that set
 * belongs to no workspace partition.
 */
export interface TabLookupResult {
  tab: TabState;
  workspacePath: string | null;
}

/**
 * A single workspace-removal emission. Append-only and never cleared: `seq`
 * increments monotonically per removal so every independent consumer can
 * process each removal exactly once by tracking its own last-seen `seq`,
 * regardless of Angular effect-flush ordering (no shared single-shot ack).
 */
export interface WorkspaceRemovalEvent {
  readonly path: string;
  readonly seq: number;
}

/**
 * Insert `tab` directly after the tab with id `afterTabId` and renumber
 * `order` to match the array position. Appends when `afterTabId` is absent.
 * Pure: returns a new array, never touches the input.
 *
 * Used for agent-started child tabs (TASK_2026_584), which open next to their
 * parent in whichever partition holds it.
 */
export function insertTabAfter(
  tabs: readonly TabState[],
  tab: TabState,
  afterTabId: string,
): TabState[] {
  const anchor = tabs.findIndex((t) => t.id === afterTabId);
  const at = anchor === -1 ? tabs.length : anchor + 1;
  const next = [...tabs.slice(0, at), tab, ...tabs.slice(at)];
  return next.map((t, index) =>
    t.order === index ? t : { ...t, order: index },
  );
}

function samePlace(a: Location, b: Location): boolean {
  return (
    a.machineId === b.machineId &&
    a.workerId === b.workerId &&
    a.workspaceId === b.workspaceId
  );
}

/**
 * Which target may follow which.
 *
 * Only a draft can change its destination. A start freezes the place; after it
 * only the binding advances, and a session or a work generation never changes
 * once it is set. `starting` may return to `draft`: that is a start the worker
 * definitely refused, and only the caller can know that. A pairing refresh on
 * the same registration, worker and workspace may change the labels.
 */
function mayReplaceTarget(from: Target, to: Target): boolean {
  if (from.kind === 'quarantined' || to.kind === 'quarantined') return false;
  // A local session id is written by the local send path, never from here.
  if (from.kind === 'local' && (from.sessionId !== null || to.kind === 'local'))
    return false;
  const isDraft = from.kind !== 'remote' || from.binding.phase === 'draft';
  if (to.kind === 'local') return isDraft && to.sessionId === null;
  if (to.kind === 'choosing') return isDraft;
  if (from.kind !== 'remote' || !samePlace(from.location, to.location)) {
    return isDraft && to.binding.phase === 'draft';
  }

  const now = from.binding;
  const next = to.binding;
  switch (now.phase) {
    case 'draft':
      return next.phase === 'draft' || next.phase === 'starting';
    case 'starting':
      return next.phase !== 'starting' || next.operationId === now.operationId;
    case 'unbound':
      return (
        next.phase === 'bound' ||
        (next.phase === 'unbound' &&
          next.work.workId === now.work.workId &&
          next.work.generation === now.work.generation)
      );
    case 'bound':
      return next.phase === 'bound' && next.sessionId === now.sessionId;
  }
}

/** A local tab that never sent anything and has no local-only role. */
function isUnsentLocalTab(tab: TabState): boolean {
  return (
    tab.status === 'fresh' &&
    tab.claudeSessionId === null &&
    tab.messages.length === 0 &&
    !tab.queuedContent &&
    !tab.attachedBinding &&
    !tab.workflow &&
    !tab.commandCenterOrigin &&
    !tab.agentOrigin &&
    !tab.isChildSession
  );
}

/** The tab fields that carry a target. A local tab keeps `target` absent. */
export function targetPatch(
  target: Target,
): Pick<TabState, 'target' | 'claudeSessionId'> {
  return {
    target: target.kind === 'local' ? undefined : target,
    claudeSessionId: null,
  };
}

/**
 * The live owner of each open tab, in every partition.
 *
 * Owners are never stored: a restored tab gets a new owner id, so nothing that
 * was issued before a restart or a close can act on it.
 */
export class TabOwners {
  private readonly entries = new Map<
    string,
    {
      readonly owner: TabOwner;
      readonly target: Target | undefined;
      readonly sessionId: string | null;
    }
  >();

  /** The current owner of the tab, at a new revision when its identity moved. */
  of({ tab, workspacePath }: TabLookupResult): TabOwner | null {
    const sessionId = tab.claudeSessionId ?? null;
    const known = this.entries.get(tab.id);
    if (known && known.target === tab.target && known.sessionId === sessionId) {
      return known.owner;
    }
    const target = readTabTarget(
      { target: tab.target, claudeSessionId: sessionId },
      workspacePath,
    );
    const owner = known
      ? replaceTabOwner(known.owner, known.owner, target)
      : createTabOwner(tab.id, uuidv4(), target);
    if (owner) {
      this.entries.set(tab.id, { owner, target: tab.target, sessionId });
    }
    return owner;
  }

  /** Record an identity change of a tab whose owner was already handed out. */
  refresh(lookup: TabLookupResult): void {
    if (this.entries.has(lookup.tab.id)) this.of(lookup);
  }

  /**
   * Compare-and-swap. The caller must write {@link targetPatch} of the returned
   * owner to the tab before anything else reads it.
   */
  replace(
    lookup: TabLookupResult,
    expected: TabOwner,
    target: Target,
  ): TabOwner | null {
    const current = this.of(lookup);
    const next = replaceTabOwner(current, expected, target);
    if (!current || !next || !mayReplaceTarget(current.target, next.target)) {
      return null;
    }
    if (next.target.kind === 'local') {
      if (next.target.workspaceKey !== lookup.workspacePath) return null;
    } else if (isLocalTab(lookup.tab) && !isUnsentLocalTab(lookup.tab)) {
      return null;
    }
    this.entries.set(lookup.tab.id, {
      owner: next,
      target: targetPatch(next.target).target,
      sessionId: null,
    });
    return next;
  }

  forget(tabId: string): void {
    this.entries.delete(tabId);
  }

  /** Drop the owners of tabs that are not open any more. */
  retain(isOpen: (tabId: string) => boolean): void {
    for (const tabId of [...this.entries.keys()]) {
      if (!isOpen(tabId)) this.entries.delete(tabId);
    }
  }
}

/**
 * TabWorkspacePartitionService - Manages workspace-partitioned tab state
 *
 * Isolates workspace partitioning concerns from core tab CRUD operations.
 *
 * Responsibilities:
 * - Partition tab state by workspace path
 * - Switch workspace context (save current tabs, load target tabs)
 * - Cross-workspace session lookup (O(1) via reverse index)
 * - Per-workspace localStorage persistence
 * - One-time migration from global to workspace-scoped storage
 * - Background workspace tab updates (streaming in non-active workspace)
 * - Session-to-workspace reverse index management
 * - Backend encoded path caching
 *
 * Architecture:
 * - Internal Map<workspacePath, WorkspaceTabSet> for workspace-partitioned state
 * - _sessionToWorkspace reverse index for O(1) cross-workspace session lookup
 * - Per-workspace debounced localStorage saves for background workspaces
 * - One-time migration from global 'ptah.tabs' key to per-workspace keys
 *
 * Integration with TabManagerService:
 * - TabManagerService owns _tabs/_activeTabId signals (UI reactivity)
 * - This service owns the workspace map and handles workspace switching logic
 * - switchWorkspace() accepts current tab state, returns target workspace tabs
 * - updateBackgroundTab() mutates background tabs and bumps a revision signal
 */
@Injectable({ providedIn: 'root' })
export class TabWorkspacePartitionService {
  /**
   * Map of workspace path to tab set. Contains ALL workspace tab sets,
   * including background workspaces. The active workspace's tab set is
   * also mirrored in TabManagerService's _tabs signal for UI reactivity.
   *
   * Cross-workspace streaming depends on this map containing all
   * workspaces, not just the active one.
   *
   * The `null` key is the set that belongs to no workspace. It is kept in the
   * background only while it holds a tab that is not local: such a tab does not
   * depend on a local folder, so opening or removing one must not lose it.
   */
  private readonly _workspaceTabSets = new Map<
    string | null,
    WorkspaceTabSet
  >();

  /**
   * Currently active workspace path. Null when no workspace is active
   * (e.g., app just started, no workspace opened yet).
   */
  private readonly _activeWorkspacePath = signal<string | null>(null);
  private readonly _backgroundRevision = signal(0);

  /**
   * Append-only signal carrying the most recent workspace removal, stamped with
   * a monotonic `seq`. Never cleared: each consumer tracks its own last-seen
   * `seq` and processes an emission exactly once, so no consumer can miss a
   * removal because another consumer "acked" it first (the old single-shot
   * clear-on-read contract was racy across independent effects).
   */
  private readonly _removedWorkspace = signal<WorkspaceRemovalEvent | null>(
    null,
  );
  private _removedSeq = 0;

  readonly activeWorkspacePath$ = this._activeWorkspacePath.asReadonly();
  readonly backgroundRevision$ = this._backgroundRevision.asReadonly();
  readonly removedWorkspace$ = this._removedWorkspace.asReadonly();

  /**
   * Reverse index from sessionId to workspacePath for O(1) lookup.
   * Populated when tabs are created/loaded with a claudeSessionId.
   * Used by findTabBySessionIdAcrossWorkspaces() instead of O(W*T) linear scan.
   */
  private readonly _sessionToWorkspace = new Map<string, string>();

  /**
   * Cache of backend-provided encoded workspace paths.
   * When the backend sends an encodedPath in workspace:switch response,
   * we cache it here so localStorage keys match the backend's encoding.
   */
  private readonly _backendEncodedPaths = new Map<string, string>();

  /**
   * Per-workspace debounce timers for background saves.
   * Prevents hammering localStorage when streaming events update background
   * workspace tabs.
   */
  private readonly _backgroundSaveTimers = new Map<
    string | null,
    ReturnType<typeof setTimeout>
  >();
  private readonly BG_SAVE_DEBOUNCE_MS = 500;

  /**
   * Per-workspace max-wait timers. See `_debouncedBackgroundSave`: the trailing
   * debounce above resets on every background streaming update, so without this
   * a busy background workspace is only persisted in the gaps.
   */
  private readonly _backgroundMaxWaitTimers = new Map<
    string | null,
    ReturnType<typeof setTimeout>
  >();
  private readonly BG_SAVE_MAX_WAIT_MS = 5000;

  /** Last bytes actually written per workspace — see `tab-persistence.ts`. */
  private readonly _lastPersisted = new Map<string | null, PersistedSnapshot>();

  private _panelId: string | undefined;

  initialize(panelId: string | undefined): void {
    this._panelId = panelId;
  }

  /**
   * Get the currently active workspace path.
   */
  get activeWorkspacePath(): string | null {
    return this._activeWorkspacePath();
  }

  /**
   * Switch the active workspace, swapping tab state in and out.
   *
   * Flow:
   * 1. Save current workspace's tab state from provided signals into _workspaceTabSets map
   * 2. Perform one-time migration from global localStorage key if needed
   * 3. Load target workspace's tab state from map (or from localStorage, or create empty)
   * 4. Return the target workspace's tabs and activeTabId for TabManagerService to apply
   *
   * This is the core workspace partitioning mechanism.
   * Called by TabManagerService.switchWorkspace() which delegates here.
   *
   * @param workspacePath - The workspace folder path to switch to
   * @param currentTabs - Current tab state from TabManagerService's _tabs signal
   * @param currentActiveTabId - Current active tab ID from TabManagerService's _activeTabId signal
   * @returns The target workspace's tabs and activeTabId, or null if already active
   */
  switchWorkspace(
    workspacePath: string,
    currentTabs: TabState[],
    currentActiveTabId: string | null,
  ): { tabs: TabState[]; activeTabId: string | null } | null {
    const current = this._activeWorkspacePath();
    if (current === workspacePath) return null;
    if (current || !currentTabs.every(isLocalTab)) {
      this._workspaceTabSets.set(current, {
        tabs: currentTabs,
        activeTabId: currentActiveTabId,
      });
    } else {
      this._workspaceTabSets.delete(null);
    }
    // The set leaves the background: a save that is still pending holds the old
    // tabs and would later overwrite what the active workspace wrote.
    this.flushBackgroundSave(workspacePath);
    this._activeWorkspacePath.set(workspacePath);
    this._backgroundRevision.update((revision) => revision + 1);
    const targetTabSet = this._workspaceTabSets.get(workspacePath);

    if (targetTabSet) {
      this._populateSessionIndex(workspacePath, targetTabSet.tabs);
      return { tabs: targetTabSet.tabs, activeTabId: targetTabSet.activeTabId };
    }
    const loaded = this._loadWorkspaceTabsFromStorage(workspacePath);
    if (loaded) {
      this._workspaceTabSets.set(workspacePath, {
        tabs: loaded.tabs,
        activeTabId: loaded.activeTabId,
      });
      this._populateSessionIndex(workspacePath, loaded.tabs);
      return { tabs: loaded.tabs, activeTabId: loaded.activeTabId };
    }
    this._workspaceTabSets.set(workspacePath, {
      tabs: [],
      activeTabId: null,
    });
    return { tabs: [], activeTabId: null };
  }

  /**
   * Get the tabs for a specific workspace (for inspection, e.g., checking streaming tabs).
   * Returns the tab array for the given workspace, or empty array if not found.
   *
   * Note: For the active workspace, callers should prefer the TabManagerService._tabs signal
   * for reactivity. This method returns the map copy which may lag behind the signal.
   *
   * @param workspacePath - Workspace path to query
   * @param activeTabs - Current active workspace tabs (from signal) for active workspace fast path
   */
  getWorkspaceTabs(
    workspacePath: string | null,
    activeTabs?: TabState[],
  ): TabState[] {
    if (workspacePath === this._activeWorkspacePath() && activeTabs) {
      return activeTabs;
    }
    return this._workspaceTabSets.get(workspacePath)?.tabs ?? [];
  }

  /**
   * Find a tab by session ID with workspace context.
   * Returns both the tab and the workspace it belongs to.
   * Essential for cross-workspace streaming routing.
   *
   * Uses _sessionToWorkspace reverse index for O(1) lookup instead of O(W*T)
   * linear scan across all workspace tab sets.
   *
   * When streaming events arrive for a background workspace's session,
   * this method identifies which workspace the tab belongs to so the
   * update can be applied to the correct workspace's tab set in the map.
   *
   * @param sessionId - Claude session ID to look up
   * @param activeTabs - Current active tab set (from signal). When no workspace
   *   is active, a hit there belongs to the unpartitioned set and reports
   *   `workspacePath: null`, as the by-id lookup does.
   */
  findTabBySessionIdAcrossWorkspaces(
    sessionId: string,
    activeTabs?: TabState[],
  ): TabLookupResult | null {
    const activePath = this._activeWorkspacePath();
    const indexedWsPath = this._sessionToWorkspace.get(sessionId);
    if (indexedWsPath) {
      if (indexedWsPath === activePath && activeTabs) {
        const tab = activeTabs.find((t) => t.claudeSessionId === sessionId);
        if (tab) {
          return { tab, workspacePath: indexedWsPath };
        }
      } else {
        const tabSet = this._workspaceTabSets.get(indexedWsPath);
        if (tabSet) {
          const tab = tabSet.tabs.find((t) => t.claudeSessionId === sessionId);
          if (tab) {
            return { tab, workspacePath: indexedWsPath };
          }
        }
      }
      this._sessionToWorkspace.delete(sessionId);
    }
    const tabs = activePath
      ? (activeTabs ?? this._workspaceTabSets.get(activePath)?.tabs ?? [])
      : (activeTabs ?? []);
    const activeTab = tabs.find((t) => t.claudeSessionId === sessionId);
    if (activeTab) {
      if (activePath) this._sessionToWorkspace.set(sessionId, activePath);
      return { tab: activeTab, workspacePath: activePath };
    }

    for (const [wsPath, tabSet] of this._workspaceTabSets) {
      if (wsPath === activePath) continue;
      const found = tabSet.tabs.find((t) => t.claudeSessionId === sessionId);
      if (found) {
        if (wsPath) this._sessionToWorkspace.set(sessionId, wsPath);
        return { tab: found, workspacePath: wsPath };
      }
    }

    return null;
  }

  /**
   * Find a tab by its (global) tab id with workspace context, searching the
   * active workspace first, then every background workspace partition.
   *
   * Tab ids are global UUIDs, so a background-workspace tab's id will never be
   * present in the active `_tabs` signal. Callers that resolve the OWNER of a
   * streaming event by tab id (e.g. `SESSION_ID_RESOLVED` routing) must use
   * this instead of `tabs().find(...)` to avoid falling through to the active
   * tab and clobbering its live session.
   *
   * Pure lookup — never mutates state.
   *
   * @param tabId - Tab ID to look up
   * @param activeTabs - Current active tab set (from signal). With an active
   *   workspace it is that workspace's fast path (the map copy can lag behind
   *   the signal); with none it is the only tab set, and a hit there reports
   *   `workspacePath: null`.
   */
  findTabByIdAcrossWorkspaces(
    tabId: string,
    activeTabs?: TabState[],
  ): TabLookupResult | null {
    const activePath = this._activeWorkspacePath();
    // With no active workspace (the VS Code panel never activates one) the
    // caller's tab set is the only set and is in no partition, so it must be
    // searched too — otherwise every tab there is invisible to by-id routing.
    const tabs = activePath
      ? (activeTabs ?? this._workspaceTabSets.get(activePath)?.tabs ?? [])
      : (activeTabs ?? []);
    const activeTab = tabs.find((t) => t.id === tabId);
    if (activeTab) {
      return { tab: activeTab, workspacePath: activePath };
    }

    for (const [wsPath, tabSet] of this._workspaceTabSets) {
      if (wsPath === activePath) continue;
      const found = tabSet.tabs.find((t) => t.id === tabId);
      if (found) {
        return { tab: found, workspacePath: wsPath };
      }
    }

    return null;
  }

  /** Ids of the tabs in background (non-active) workspaces that match `predicate`. */
  findBackgroundTabIds(predicate: (tab: TabState) => boolean): string[] {
    const activePath = this._activeWorkspacePath();
    const ids: string[] = [];
    for (const [wsPath, tabSet] of this._workspaceTabSets) {
      if (wsPath === activePath) continue;
      for (const tab of tabSet.tabs) {
        if (predicate(tab)) ids.push(tab.id);
      }
    }
    return ids;
  }

  /**
   * The tabs in background (non-active) workspaces that match `predicate`.
   *
   * The array form of `findBackgroundTabIds`, for callers that need the tab
   * state itself (e.g. the auto-handoff coordinator, which reads each
   * candidate's budget) without one cross-workspace lookup per tab.
   */
  findBackgroundTabs(predicate: (tab: TabState) => boolean): TabState[] {
    const activePath = this._activeWorkspacePath();
    const found: TabState[] = [];
    for (const [wsPath, tabSet] of this._workspaceTabSets) {
      if (wsPath === activePath) continue;
      for (const tab of tabSet.tabs) {
        if (predicate(tab)) found.push(tab);
      }
    }
    return found;
  }

  /**
   * Remove one tab from a BACKGROUND workspace partition (TASK_2026_863).
   *
   * The background counterpart of filtering `TabManagerService._tabs`. The
   * caller owns the safety checks (busy, dirty, session id) and the
   * session-abort side effects; this only removes, indexes, and persists.
   *
   * Refuses (returns `null`) when `workspacePath` is the active workspace —
   * that tab set belongs to `TabManagerService`'s signal — or when no tab with
   * that id is in the partition. On success returns the removed tab.
   */
  removeBackgroundTab(
    tabId: string,
    workspacePath: string | null,
  ): TabState | null {
    if (workspacePath === this._activeWorkspacePath()) return null;
    const tabSet = this._workspaceTabSets.get(workspacePath);
    if (!tabSet) return null;
    const index = tabSet.tabs.findIndex((t) => t.id === tabId);
    if (index === -1) return null;
    const removed = tabSet.tabs[index];
    // Same immutable swap as `updateBackgroundTab`: holders of the old array
    // (e.g. an in-flight `getWorkspaceTabs` result) keep a stable view.
    tabSet.tabs = tabSet.tabs.filter((_, i) => i !== index);
    if (tabSet.activeTabId === tabId) {
      // No other tab takes the place of a tab that is not local.
      tabSet.activeTabId = isLocalTab(removed)
        ? (tabSet.tabs[Math.min(index, tabSet.tabs.length - 1)]?.id ?? null)
        : null;
    }
    if (removed.claudeSessionId) {
      this._sessionToWorkspace.delete(removed.claudeSessionId);
    }
    this._backgroundRevision.update((revision) => revision + 1);
    this._debouncedBackgroundSave(workspacePath, tabSet);
    return removed;
  }

  /**
   * Update a tab in a background workspace (streaming in non-active workspace).
   * Mutates the tab directly in _workspaceTabSets without touching signals.
   *
   * @param tabId - Tab ID to update
   * @param updates - Partial tab state updates
   * @returns true if tab was found and updated, false otherwise
   */
  updateBackgroundTab(tabId: string, updates: Partial<TabState>): boolean {
    const activePath = this._activeWorkspacePath();
    for (const [wsPath, tabSet] of this._workspaceTabSets) {
      if (wsPath === activePath) continue;

      const bgTabIndex = tabSet.tabs.findIndex((t) => t.id === tabId);
      if (bgTabIndex !== -1) {
        const existingTab = tabSet.tabs[bgTabIndex];
        if (
          updates.streamingState !== undefined &&
          updates.streamingState === existingTab.streamingState &&
          Object.keys(updates).length === 1
        ) {
          return true; // No-op but tab was found
        }
        updates = withTerminalFailureSeq(existingTab, updates);
        const updatedTab = {
          ...existingTab,
          ...updates,
          lastActivityAt: Date.now(),
        };
        if (updates.claudeSessionId && wsPath) {
          this._sessionToWorkspace.set(updates.claudeSessionId, wsPath);
        }

        const newTabs = [...tabSet.tabs];
        newTabs[bgTabIndex] = updatedTab;
        tabSet.tabs = newTabs;
        this._backgroundRevision.update((revision) => revision + 1);
        this._debouncedBackgroundSave(wsPath, tabSet);
        return true;
      }
    }

    return false;
  }

  /**
   * Add a tab to a BACKGROUND workspace partition (TASK_2026_584).
   *
   * The background counterpart of appending to `TabManagerService._tabs`: an
   * agent-started child tab whose parent lives in a workspace that is not
   * active is added there, right after `afterTabId`, without touching the
   * background partition's active tab. Persisted through the
   * same debounced background save as `updateBackgroundTab`.
   *
   * Refuses (returns false) when `workspacePath` is the active workspace — the
   * caller owns that tab set through its signal — when the partition is not
   * loaded, or when a tab with the same id is already in it.
   */
  addTabToWorkspace(
    workspacePath: string,
    tab: TabState,
    afterTabId: string,
  ): boolean {
    if (workspacePath === this._activeWorkspacePath()) return false;
    const tabSet = this._workspaceTabSets.get(workspacePath);
    if (!tabSet) return false;
    if (!tabSet.tabs.some((t) => t.id === afterTabId)) return false;
    if (tabSet.tabs.some((t) => t.id === tab.id)) return false;

    tabSet.tabs = insertTabAfter(tabSet.tabs, tab, afterTabId);
    this._backgroundRevision.update((revision) => revision + 1);
    if (tab.claudeSessionId) {
      this._sessionToWorkspace.set(tab.claudeSessionId, workspacePath);
    }
    this._debouncedBackgroundSave(workspacePath, tabSet);
    return true;
  }

  /**
   * Remove all tab state for a workspace.
   * Called when a workspace folder is removed from the layout.
   * Cleans up in-memory state and localStorage.
   *
   * Tabs that are not local do not belong to the folder. They move to the set
   * without a workspace, and keep their identity.
   *
   * @param workspacePath - The workspace folder path to clean up
   * @returns true if the removed workspace was the active one
   */
  removeWorkspaceState(workspacePath: string): boolean {
    const tabSet = this._workspaceTabSets.get(workspacePath);
    const kept =
      tabSet?.tabs.filter((tab) => !isLocalTab(tab)) ??
      this._storedNonLocalTabs(workspacePath);
    if (tabSet) {
      for (const tab of tabSet.tabs) {
        if (tab.claudeSessionId) {
          this._sessionToWorkspace.delete(tab.claudeSessionId);
        }
      }
    }

    if (this._workspaceTabSets.delete(workspacePath)) {
      this._backgroundRevision.update((revision) => revision + 1);
    }
    const pendingTimer = this._backgroundSaveTimers.get(workspacePath);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      this._backgroundSaveTimers.delete(workspacePath);
    }
    this._clearBackgroundMaxWait(workspacePath);
    // Drop the write snapshot with the state it describes, so a workspace that
    // is removed and re-added does not skip its first write against a stale
    // comparison.
    this._lastPersisted.delete(workspacePath);
    this._backendEncodedPaths.delete(workspacePath);
    const storageKey = this._getWorkspaceStorageKey(workspacePath);

    const source = kept.length > 0 ? localStorage.getItem(storageKey) : null;
    localStorage.removeItem(storageKey);
    if (kept.length > 0 && !this._keepWithoutWorkspace(kept) && source !== null)
      this._restoreRecord(storageKey, source);
    const wasActive = this._activeWorkspacePath() === workspacePath;
    if (wasActive) {
      this._activeWorkspacePath.set(null);
      this.flushBackgroundSave(null);
    }
    this._removedWorkspace.set({
      path: workspacePath,
      seq: ++this._removedSeq,
    });

    return wasActive;
  }

  /**
   * Cache a backend-provided encoded path for a workspace.
   * Called when workspace:switch RPC response includes encodedPath.
   */
  setBackendEncodedPath(workspacePath: string, encodedPath: string): void {
    this._backendEncodedPaths.set(workspacePath, encodedPath);
  }

  /**
   * Register a session ID to a workspace in the reverse index.
   * Called when a tab gets its claudeSessionId assigned (e.g., session:id-resolved).
   */
  registerSessionForWorkspace(sessionId: string, workspacePath: string): void {
    this._sessionToWorkspace.set(sessionId, workspacePath);
  }

  /**
   * Remove a session from the reverse index.
   * Called when a tab is closed or a session is cleaned up.
   */
  unregisterSession(sessionId: string): void {
    this._sessionToWorkspace.delete(sessionId);
  }

  /**
   * Get the localStorage key for a specific workspace (public accessor).
   * Used by TabManagerService._doSaveTabState() for active workspace persistence.
   *
   * @param workspacePath - Workspace path to compute key for
   * @returns localStorage key string
   */
  getStorageKeyForWorkspace(workspacePath: string): string {
    return this._getWorkspaceStorageKey(workspacePath);
  }

  /**
   * Sync the in-memory workspace map with the current active tab state.
   * Called by TabManagerService after saving active workspace tabs to localStorage,
   * to keep the map consistent with the signals.
   *
   * @param tabs - Current tab state from _tabs signal
   * @param activeTabId - Current active tab ID from _activeTabId signal
   */
  syncActiveWorkspaceState(tabs: TabState[], activeTabId: string | null): void {
    this._workspaceTabSets.set(this._activeWorkspacePath(), {
      tabs,
      activeTabId,
    });
  }

  /** Write a pending background save now. Does nothing when none is pending. */
  flushBackgroundSave(workspacePath: string | null): void {
    const timer = this._backgroundSaveTimers.get(workspacePath);
    const tabSet = this._workspaceTabSets.get(workspacePath);
    if (!timer || !tabSet) return;
    clearTimeout(timer);
    this._backgroundSaveTimers.delete(workspacePath);
    this._clearBackgroundMaxWait(workspacePath);
    this._saveWorkspaceTabsToStorage(workspacePath, tabSet);
  }

  /**
   * Encode a workspace path for use in localStorage keys.
   *
   * Uses `encodeURIComponent` (which handles all Unicode correctly in
   * browsers) rather than `btoa`, so non-Latin1 characters (e.g.,
   * international usernames like "用户" or "José") are encoded safely.
   *
   * If the backend has provided an encoded path via workspace:switch response,
   * that is used instead to ensure frontend/backend key consistency.
   */
  private _encodeWorkspacePath(workspacePath: string): string {
    const backendEncoded = this._backendEncodedPaths.get(workspacePath);
    if (backendEncoded) {
      return backendEncoded;
    }
    return encodeURIComponent(workspacePath).replace(/%/g, '_');
  }

  /**
   * Get the localStorage key for a specific workspace.
   * Format: ptah.tabs.ws.{encodedPath} or ptah.tabs.ws.{encodedPath}.{panelId}
   * The set without a workspace has the key TabManagerService loads at startup.
   */
  private _getWorkspaceStorageKey(workspacePath: string | null): string {
    if (workspacePath === null) {
      return this._panelId ? `ptah.tabs.${this._panelId}` : 'ptah.tabs';
    }
    const encodedPath = this._encodeWorkspacePath(workspacePath);
    return this._panelId
      ? `ptah.tabs.ws.${encodedPath}.${this._panelId}`
      : `ptah.tabs.ws.${encodedPath}`;
  }

  /**
   * Load a workspace's tab state from localStorage.
   * Returns null if no persisted state exists.
   */
  private _loadWorkspaceTabsFromStorage(
    workspacePath: string | null,
  ): WorkspaceTabSet | null {
    try {
      const key = this._getWorkspaceStorageKey(workspacePath);
      const stored = localStorage.getItem(key);
      if (!stored) return null;

      const state = JSON.parse(stored);
      if (state.version !== 2 || !state.tabs || !Array.isArray(state.tabs)) {
        return null;
      }

      // The workspace path lets dropped legacy Setup tabs be handed off (D6).
      const tabs = sanitizeRestoredTabs(
        state.tabs as TabState[],
        workspacePath ?? undefined,
      );
      const activeTabId: string | null = state.activeTabId ?? null;
      return {
        tabs,
        activeTabId: tabs.some((tab) => tab.id === activeTabId)
          ? activeTabId
          : null,
      };
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn here; the caller gets
      // null and the workspace starts with no restored tabs.
      console.warn(
        '[TabWorkspacePartition] Failed to read stored workspace tab state',
        { errorName: error instanceof Error ? error.name : typeof error },
      );
      return null;
    }
  }

  /**
   * The tabs that are not local in a workspace this run never opened. Only
   * these are read: restoring the local ones would hand its legacy Setup tabs
   * to the Setup store.
   */
  private _storedNonLocalTabs(workspacePath: string): TabState[] {
    try {
      const stored = localStorage.getItem(
        this._getWorkspaceStorageKey(workspacePath),
      );
      const state = stored ? JSON.parse(stored) : null;
      if (state?.version !== 2 || !Array.isArray(state.tabs)) return [];
      return (state.tabs as TabState[])
        .filter((tab) => tab?.target !== undefined)
        .map((tab) => sanitizeRestoredTab(tab, workspacePath))
        .filter((tab) => !isLocalTab(tab));
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn here; the folder is
      // removed as before and an unreadable record has no tab to keep.
      console.warn(
        '[TabWorkspacePartition] Failed to read the tabs of a removed workspace',
        { errorName: error instanceof Error ? error.name : typeof error },
      );
      return [];
    }
  }

  /**
   * Put back the stored record of a removed workspace whose kept tabs could
   * not be stored elsewhere, so they are not lost.
   */
  private _restoreRecord(storageKey: string, record: string): void {
    try {
      localStorage.setItem(storageKey, record);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn here; storage refused
      // both writes, and the kept tabs stay in memory for this session.
      console.warn(
        '[TabWorkspacePartition] Failed to restore the tabs of a removed workspace',
        { errorName: error instanceof Error ? error.name : typeof error },
      );
    }
  }

  /**
   * Add tabs to the set without a workspace and store it at once.
   * @returns false when storage refused the write
   */
  private _keepWithoutWorkspace(tabs: readonly TabState[]): boolean {
    // What storage holds under that key would otherwise be overwritten.
    const rest = this._workspaceTabSets.get(null) ??
      this._loadWorkspaceTabsFromStorage(null) ?? {
        tabs: [],
        activeTabId: null,
      };
    const present = new Set(rest.tabs.map((tab) => tab.id));
    // In place: a save that is already pending holds this object.
    rest.tabs = [...rest.tabs, ...tabs.filter((tab) => !present.has(tab.id))];
    this._workspaceTabSets.set(null, rest);
    return this._saveWorkspaceTabsToStorage(null, rest);
  }

  /**
   * Save a specific workspace's tab set to localStorage.
   * Used for background workspace updates (streaming in background).
   * @returns false when storage refused the write
   */
  private _saveWorkspaceTabsToStorage(
    workspacePath: string | null,
    tabSet: WorkspaceTabSet,
  ): boolean {
    try {
      const key = this._getWorkspaceStorageKey(workspacePath);
      // Same projection + skip-if-unchanged rule as the active-workspace path.
      // A background workspace streams through `updateBackgroundTab`, so this
      // ran on the same per-flush cadence with the same discarded payload.
      if (
        !persistNeeded(
          this._lastPersisted.get(workspacePath) ?? null,
          key,
          tabSet.tabs,
          tabSet.activeTabId,
        )
      ) {
        return true;
      }
      localStorage.setItem(
        key,
        JSON.stringify(buildPersistedTabState(tabSet.tabs, tabSet.activeTabId)),
      );
      this._lastPersisted.set(workspacePath, {
        key,
        tabs: new WeakRef(tabSet.tabs),
        activeTabId: tabSet.activeTabId,
      });
      return true;
    } catch (error) {
      // degradation-audit: reported - logged at warn here; returns false, which the removal path uses to restore the source record.
      console.warn(
        `[TabWorkspacePartition] Failed to save background workspace tab state:`,
        error,
      );
      return false;
    }
  }

  /**
   * Debounced background workspace save.
   * When streaming events rapidly update tabs in background workspaces,
   * this prevents hammering localStorage by coalescing saves per workspace.
   */
  private _debouncedBackgroundSave(
    workspacePath: string | null,
    tabSet: WorkspaceTabSet,
  ): void {
    const existingTimer = this._backgroundSaveTimers.get(workspacePath);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      this._backgroundSaveTimers.delete(workspacePath);
      this._clearBackgroundMaxWait(workspacePath);
      this._saveWorkspaceTabsToStorage(workspacePath, tabSet);
    }, this.BG_SAVE_DEBOUNCE_MS);

    this._backgroundSaveTimers.set(workspacePath, timer);

    // Trailing debounce with reset means a background workspace streaming
    // without a 500 ms gap never persisted. The max-wait timer is started once
    // per pending save and never reset.
    if (!this._backgroundMaxWaitTimers.has(workspacePath)) {
      const maxWait = setTimeout(() => {
        this._backgroundMaxWaitTimers.delete(workspacePath);
        const pending = this._backgroundSaveTimers.get(workspacePath);
        if (pending) {
          clearTimeout(pending);
          this._backgroundSaveTimers.delete(workspacePath);
        }
        this._saveWorkspaceTabsToStorage(workspacePath, tabSet);
      }, this.BG_SAVE_MAX_WAIT_MS);
      this._backgroundMaxWaitTimers.set(workspacePath, maxWait);
    }
  }

  private _clearBackgroundMaxWait(workspacePath: string | null): void {
    const timer = this._backgroundMaxWaitTimers.get(workspacePath);
    if (timer) {
      clearTimeout(timer);
      this._backgroundMaxWaitTimers.delete(workspacePath);
    }
  }

  /**
   * Populate the session-to-workspace reverse index for all tabs in a
   * workspace that have a claudeSessionId.
   * Called during switchWorkspace() when loading tab state.
   */
  private _populateSessionIndex(workspacePath: string, tabs: TabState[]): void {
    for (const tab of tabs) {
      if (tab.claudeSessionId) {
        this._sessionToWorkspace.set(tab.claudeSessionId, workspacePath);
      }
    }
  }
}
