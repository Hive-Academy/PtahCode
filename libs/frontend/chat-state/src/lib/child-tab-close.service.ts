import { Injectable, inject } from '@angular/core';
import type { TabState } from '@ptah-extension/chat-types';
import type {
  ChildTabCloseResult,
  ChildTabCloseSkipReason,
} from '@ptah-extension/shared';
import { QueuedFollowUpStore } from './queued-follow-up.store';
import { TabManagerService } from './tab-manager.service';

/**
 * Closes the tab of a finished child session only when nothing can be lost
 * (TASK_2026_2450). It never prompts: a tab that needs the user stays open and
 * the result says why.
 */
@Injectable({ providedIn: 'root' })
export class ChildTabCloseService {
  private readonly tabManager = inject(TabManagerService);
  private readonly followUps = inject(QueuedFollowUpStore);

  async closeIfSafe(
    tabId: string,
    expectedSessionId: string | null,
    options?: {
      checkOnly?: boolean;
      extraBlocker?: (tab: TabState) => ChildTabCloseSkipReason | null;
    },
  ): Promise<ChildTabCloseResult> {
    const skipped = (reason: ChildTabCloseSkipReason): ChildTabCloseResult => ({
      tabId,
      outcome: 'skipped',
      reason,
    });
    try {
      const tab = this.findTab(tabId, expectedSessionId);
      if (!tab) return { tabId, outcome: 'not-open' };
      // The handoff predicate: the tab must be bound to exactly the expected
      // session. An empty id counts as unbound.
      if ((tab.claudeSessionId || null) !== expectedSessionId)
        return skipped('session-mismatch');
      const blocker = this.blockerOf(tab);
      // A winding-down turn can be deferred. Never let it hide a draft or permission.
      if (blocker && blocker !== 'live-turn') return skipped(blocker);
      const extra = options?.extraBlocker?.(tab);
      if (extra) return skipped(extra);
      if (blocker) return skipped(blocker);
      const lookup = this.tabManager.findTabByIdAcrossWorkspaces(tab.id);
      if (!lookup) return { tabId, outcome: 'not-open' };
      if (options?.checkOnly) {
        return skipped(
          lookup.workspacePath === this.tabManager.activeWorkspacePath ||
            tab.claudeSessionId
            ? 'safe-to-close'
            : 'close-rejected',
        );
      }
      // No await since the blocker checks, so `closeTab` has nothing to ask.
      if (lookup.workspacePath === this.tabManager.activeWorkspacePath) {
        await this.tabManager.closeTab(tab.id, true);
      } else if (tab.claudeSessionId) {
        this.tabManager.closeTabAcrossWorkspaces(tab.id, tab.claudeSessionId);
      } else {
        // A background tab with no session id has no public close path.
        return skipped('close-rejected');
      }
      const closed =
        this.tabManager.findTabByIdAcrossWorkspaces(tab.id) === null;
      return closed ? { tabId, outcome: 'closed' } : skipped('close-rejected');
    } catch {
      // degradation-audit: reported - returned as skipped close-error
      return skipped('close-error');
    }
  }

  private findTab(
    tabId: string,
    expectedSessionId: string | null,
  ): TabState | null {
    return (
      this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab ??
      this.tabManager.findTabBySessionId(tabId) ??
      (expectedSessionId
        ? this.tabManager.findTabBySessionId(expectedSessionId)
        : null)
    );
  }

  private blockerOf(tab: TabState): ChildTabCloseSkipReason | null {
    if (tab.isDirty) return 'unsent-input';
    if (this.followUps.forTab(tab.id).length > 0) return 'queued-message';
    if (tab.commandCenterOrigin) return 'command-center';
    switch (tab.status) {
      case 'streaming':
      case 'resuming':
      case 'switching':
        return 'live-turn';
      case 'awaiting-background':
      case 'sleeping':
        return 'background-work';
    }
    // An unsettled message tree is a live turn: the tree condition of
    // `isTabBusyGenerating` (chat lib, services/chat-store/tab-busy.ts). The
    // switch above already returned for `awaiting-background` and `sleeping`.
    if (tab.streamingState?.currentMessageId != null) return 'live-turn';
    if (tab.pendingBackgroundTasks?.length) return 'background-work';
    if (tab.status !== 'loaded') return 'other-status';
    return null;
  }
}
