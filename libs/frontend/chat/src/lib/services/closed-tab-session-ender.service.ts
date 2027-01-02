import { DestroyRef, Injectable, inject, untracked } from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  TabManagerService,
  type ClosedTabEvent,
} from '@ptah-extension/chat-state';
import type { SessionId } from '@ptah-extension/shared';

/**
 * ClosedTabSessionEnderService — ends the backend session of a tab the user
 * closed (TASK_2026_592).
 *
 * Reacts to `TabManagerService.onTabClosed` and sends `chat:abort` for the
 * closed tab's session, so closing a tab stops its claude process instead of
 * leaving it alive until app exit. It acts only on a real `close`:
 *   - `forceClose` (pop-out transfer) and `reset` (`/clear`) never end a
 *     session here. Reset releases the previous tab binding on the host.
 *   - A streaming close already sent `chat:abort` through the abort listener
 *     in `MessageSenderService` (`streamAbortDispatched`); a second abort could
 *     overwrite the first one's persisted resume state, so it is skipped.
 *   - A session still shown by another tab (any workspace partition, canvas
 *     tiles included) or by a non-tab surface bound to the same conversation
 *     (setup-wizard / harness via `TabSessionBinding.bindSurface`) is kept
 *     alive, but the host still needs to know THIS tab closed (#1577): it
 *     gets `chat:tab-closed` instead, so it drops only this tab's binding
 *     and stream-end record rather than stranding them for a later
 *     offline-parent-delivery resume to target.
 *   - A bot tab takes the same path: the host reads `tab-close` as a release
 *     of the tab, so the bot keeps working.
 *   - A tab that was not a local chat (`remoteOwner`) has no session on this
 *     host. Its close sends nothing, whatever id the event carries.
 *
 * Root singleton, instantiated eagerly by the shells. Both RPCs are
 * fire-and-forget: `closeTab` never waits for them and a failure is logged,
 * never thrown out of the effect.
 */
@Injectable({ providedIn: 'root' })
export class ClosedTabSessionEnderService {
  private readonly tabManager = inject(TabManagerService);
  private readonly claudeRpcService = inject(ClaudeRpcService);
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    // `onTabClosed` delivers every event synchronously, so back-to-back closes
    // cannot coalesce before this service evaluates each orphaned session.
    this.destroyRef.onDestroy(
      this.tabManager.onTabClosed((closed) =>
        untracked(() => this.endSessionIfOrphaned(closed)),
      ),
    );
  }

  private endSessionIfOrphaned(closed: ClosedTabEvent): void {
    if (closed.remoteOwner) return;
    if (closed.kind === 'forceClose') return;
    if (closed.streamAbortDispatched === true) return;
    if (typeof closed.sessionId !== 'string' || closed.sessionId.length === 0)
      return;
    if (closed.kind === 'reset') {
      this.notifyTabClosed(closed.tabId, closed.sessionId as SessionId);
      return;
    }

    const view = this.tabManager.sessionViewOnClose(
      closed.tabId,
      closed.sessionId as SessionId,
    );
    const { sessionId } = view;
    if (view.stillDisplayed) {
      this.notifyTabClosed(closed.tabId, sessionId);
      return;
    }

    const params = { ...view, source: 'tab-close' as const };
    try {
      this.claudeRpcService.call('chat:abort', params).catch((error) => {
        this.warn(closed.tabId, sessionId, error);
      });
    } catch (error) {
      this.warn(closed.tabId, sessionId, error);
    }
  }

  /**
   * Release this view when the tab resets or another
   * tab or surface still shows (#1577). Fire-and-forget, same as `chat:abort`.
   */
  private notifyTabClosed(tabId: string, sessionId: SessionId): void {
    const params = { tabId, sessionId };
    try {
      this.claudeRpcService.call('chat:tab-closed', params).catch((error) => {
        this.warn(tabId, sessionId, error);
      });
    } catch (error) {
      this.warn(tabId, sessionId, error);
    }
  }

  private warn(tabId: string, sessionId: string, error: unknown): void {
    console.warn('[ClosedTabSessionEnder] RPC failed on tab close', {
      tabId,
      sessionId,
      error,
    });
  }
}
