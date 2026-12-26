import { Injectable, inject } from '@angular/core';
import { AuthStateService, VSCodeService } from '@ptah-extension/core';
import { SessionId } from '@ptah-extension/shared';
import { TabManagerService } from '@ptah-extension/chat-state';
import { SessionLoaderService } from './session-loader.service';
import { CompactionLifecycleService } from './compaction-lifecycle.service';
import { FollowUpQueueService } from './follow-up-queue.service';
import { SessionLivenessReconcilerService } from './session-liveness-reconciler.service';
import { TabState } from '@ptah-extension/chat-types';
import {
  ProviderCarryOverService,
  type CarryOverClaim,
} from '../provider-carry-over.service';
import { UsageLimitNoticeStore } from '../usage-limit-notice.store';

/**
 * ChatLifecycleService - Cross-cutting reactive lifecycle work.
 *
 * Responsibilities:
 * - bootstrap: kick off async initialization (loadSessions,
 *   restoreCliSessionsForActiveTab, loadAuthStatus) after services are
 *   ready; flips ChatStore._servicesReady via callback
 * - handleSessionIdResolved: replace placeholder tab IDs with real SDK UUIDs
 * - handleChatError: 3-tier tab routing, error presentation + queue drop only
 *   (the ordered `turn_state` owns finalization / status / spinner)
 *
 * All log strings preserved with `[ChatStore]` prefix to maintain debug
 * continuity with consumers and existing log analysis tooling.
 */
@Injectable({ providedIn: 'root' })
export class ChatLifecycleService {
  private readonly authState = inject(AuthStateService);
  private readonly vscodeService = inject(VSCodeService);
  private readonly tabManager = inject(TabManagerService);
  private readonly sessionLoader = inject(SessionLoaderService);
  private readonly compactionLifecycle = inject(CompactionLifecycleService);
  private readonly followUps = inject(FollowUpQueueService);
  private readonly livenessReconciler = inject(
    SessionLivenessReconcilerService,
  );
  private readonly carryOver = inject(ProviderCarryOverService);
  private readonly usageLimits = inject(UsageLimitNoticeStore);

  /**
   * Eagerly initialize services via dynamic import
   * This runs async but updates servicesReady signal when complete
   */
  async bootstrap(setServicesReady: () => void): Promise<void> {
    try {
      setServicesReady();
      const workspaceRoot = this.vscodeService.config().workspaceRoot;
      if (workspaceRoot) {
        this.sessionLoader.loadSessions().catch((err) => {
          console.error('[ChatStore] Failed to auto-load sessions:', err);
        });
        this.sessionLoader.restoreCliSessionsForActiveTab().catch((err) => {
          console.warn('[ChatStore] Failed to restore CLI sessions:', err);
        });
        this.livenessReconciler.reconcileRestoredTabs().catch((err) => {
          console.warn(
            '[ChatStore] Failed to reconcile session liveness:',
            err,
          );
        });
      }
      this.authState.loadAuthStatus().catch((err) => {
        console.error('[ChatStore] Failed to load auth status:', err);
      });
    } catch (error) {
      console.error('[ChatStore] Failed to initialize services:', error);
    }
  }

  /**
   * Handle session ID resolution from backend
   * Backend sends real SDK UUID after SDK returns it from system init message
   * Without this, tabs store placeholder IDs (msg_XXX) which SDK rejects on resume
   *
   * Uses tabId for direct routing - no temp ID lookup needed.
   *
   * Flow:
   * 1. User sends message → backend creates stream with tabId
   * 2. Backend SDK returns real UUID → sends SESSION_ID_RESOLVED with tabId
   * 3. This method finds tab directly by tabId and updates claudeSessionId
   * 4. Future resume attempts use valid UUID format
   */
  handleSessionIdResolved(data: {
    tabId: string;
    realSessionId: string;
    /** A provider carry-over's request ID, when the host stamped one (R1). */
    carryOverRequestId?: string;
  }): void {
    const { tabId, realSessionId, carryOverRequestId } = data;

    // A carry-over pending on this tab decides first (AC 7.6, 7.7): a skipped
    // resolution binds nothing, not even through the active-tab fallback.
    const claim = this.claimCarryOver(
      tabId,
      realSessionId,
      carryOverRequestId,
    );
    if (claim === 'skip') {
      this.refreshSessionsAfterResolution();
      return;
    }

    // Resolve the OWNING tab across ALL workspaces by tab id. Tab ids are
    // global UUIDs, so a background-workspace owner is invisible to the
    // active-only `tabs()` signal. Attaching via the owner's id lets the
    // workspace-aware `attachSession` write to the correct partitioned
    // TabState (active signal OR background partition) instead of clobbering
    // the active tab's live session with a foreign workspace's session id.
    const owner = this.tabManager.findTabByIdAcrossWorkspaces(tabId);

    if (owner) {
      this.tabManager.attachSession(owner.tab.id, realSessionId);
      // The notice and the tab's release follow the attach (AC 4.1, 4.3).
      if (claim === 'bind') this.carryOver.completeBinding(tabId);
    } else {
      // Last-resort fallback for the genuine "brand-new draft, tab id not yet
      // in any partition" case. Guarded by `!activeTab.claudeSessionId` so it
      // can NEVER overwrite a tab that already owns a live session — that
      // guard is the fix for the cross-workspace clobber.
      const activeTab = this.tabManager.activeTab();
      if (
        activeTab &&
        !activeTab.claudeSessionId &&
        (activeTab.status === 'streaming' || activeTab.status === 'draft')
      ) {
        this.tabManager.attachSession(activeTab.id, realSessionId);
      } else {
        console.debug('[ChatStore] No tab found for session ID resolution:', {
          tabId,
          realSessionId,
        });
      }
    }
    this.refreshSessionsAfterResolution();
  }

  /**
   * The carry-over claim for a resolution. A throw counts as `'none'`, so a
   * guard bug can never break normal session resolution.
   */
  private claimCarryOver(
    tabId: string,
    realSessionId: string,
    requestId: string | undefined,
  ): CarryOverClaim {
    try {
      return this.carryOver.claimSessionResolution(
        tabId,
        realSessionId,
        requestId,
      );
    } catch (error) {
      // degradation-audit: reported — a claim bug is logged and resolution continues as 'none'.
      console.warn('[ChatStore] Carry-over claim failed; resolving as usual', {
        tabId,
        realSessionId,
        error: error instanceof Error ? error.name : typeof error,
      });
      return 'none';
    }
  }

  private refreshSessionsAfterResolution(): void {
    this.sessionLoader.loadSessions().catch((err) => {
      console.warn(
        '[ChatStore] Failed to refresh sessions after ID resolved:',
        err,
      );
    });
  }

  /**
   * Handle chat error signal from backend
   * Called when an error occurs during chat (CLI error, network error, etc.)
   *
   * Routes by tabId (primary) instead of sessionId lookup:
   * - tabId: Direct tab routing (preferred)
   * - sessionId: Real SDK UUID for reference and fallback
   *
   * Presentation only (TASK_2026_360, review F3): surfaces the error, drops
   * the queued input (nothing may auto-send after a failed turn) and refreshes
   * the sidebar. It does NOT finalize, write `status` or clear the spinner —
   * the ordered `failed` / `idle` `turn_state` the broadcaster pushes into the
   * chunk batch before CHAT_ERROR owns those. `SESSION_TURN_FAILED` is an
   * unordered hook push and CHAT_ERROR trails the batch; either one finalizing
   * here could cut off the last delta still sitting in the batch buffer.
   *
   * The one exception is a session that never started
   * ({@link settleFailedSessionStart}): it has no stream, so no `turn_state`
   * will ever settle its tab.
   */
  handleChatError(data: {
    tabId?: string;
    sessionId?: string;
    error: string;
  }): void {
    this.compactionLifecycle.clearCompactionState();
    // A chat error for the tab ends any carry-over holding it.
    if (data.tabId) this.carryOver.onChatError(data.tabId);

    console.error('[ChatStore] Chat error:', data);
    if (this.settleFailedSessionStart(data)) return;
    let targetTabs: readonly TabState[] = [];
    if (data.tabId) {
      const directTab =
        this.tabManager.tabs().find((t) => t.id === data.tabId) ?? null;
      if (directTab) {
        targetTabs = [directTab];
      }
    }
    if (targetTabs.length === 0 && data.sessionId) {
      targetTabs = this.tabManager.findTabsBySessionId(
        SessionId.from(data.sessionId),
      );
    }
    if (targetTabs.length === 0) {
      const activeTab = this.tabManager.activeTab();
      if (
        data.sessionId &&
        activeTab?.claudeSessionId &&
        activeTab.claudeSessionId !== data.sessionId
      ) {
        console.warn('[ChatStore] Error for unknown session', {
          sessionId: data.sessionId,
          activeTabSessionId: activeTab.claudeSessionId,
        });
        return;
      }

      if (activeTab) {
        targetTabs = [activeTab];
      }
    }

    if (targetTabs.length === 0) {
      console.warn('[ChatStore] No target tab for chat error');
      return;
    }
    for (const tab of targetTabs) {
      this.dropQueue(tab.id);
      // Not for the active-tab fallback above: that tab may not have failed.
      if (tab.id === data.tabId || tab.claudeSessionId === data.sessionId) {
        this.usageLimits.recordFailure(tab, data.error);
      }
    }
    this.refreshSessionsAfterError();
  }

  /**
   * Nothing the renderer holds may start a turn on its own after a failed
   * turn: those follow-ups become a composer draft. Items already in the
   * backend queue are failed (or kept) by the backend itself.
   */
  private dropQueue(tabId: string): void {
    this.followUps.draftHeld(tabId);
  }

  /**
   * A failed start of an announced session (TASK_2026_655). The host adopts a
   * handoff or agent child tab before it launches the SDK session; when the
   * launch fails it sends `chat:error` with `sessionId` equal to the tab id,
   * because no SDK session id exists. No `turn_state` follows, so this path
   * settles the tab itself: idle, not live, with the reason in the transcript.
   * Handled here, in any workspace partition, so the active-tab fallback
   * below never touches an unrelated tab. Returns `true` when handled.
   */
  private settleFailedSessionStart(data: {
    tabId?: string;
    sessionId?: string;
    error: string;
  }): boolean {
    if (!data.tabId || data.sessionId !== data.tabId) return false;
    if (!this.tabManager.markSessionStartFailed(data.tabId, data.error)) {
      return false;
    }
    this.dropQueue(data.tabId);
    this.refreshSessionsAfterError();
    return true;
  }

  private refreshSessionsAfterError(): void {
    this.sessionLoader.loadSessions().catch((err) => {
      console.warn('[ChatStore] Failed to refresh sessions after error:', err);
    });
  }
}
