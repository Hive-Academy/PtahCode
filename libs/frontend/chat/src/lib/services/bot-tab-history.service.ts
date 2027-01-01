import {
  DestroyRef,
  Injectable,
  Injector,
  computed,
  effect,
  inject,
  untracked,
} from '@angular/core';
import { TabId, TabManagerService } from '@ptah-extension/chat-state';
import { SessionId } from '@ptah-extension/shared';
import { SessionLoaderService } from './chat-store/session-loader.service';

/**
 * Loads the transcript of a bot tab the first time the tab is shown. Without
 * it a tab opened from the bots page or restored after a reload stays empty.
 *
 * The load is targeted and never activates: the host answers `chat:resume` of
 * a bot session read-only. A tab that already shows messages or a live turn is
 * left alone, because a load replaces the transcript.
 *
 * Needs an eager `start()` at bootstrap; it adds one root effect.
 */
@Injectable({ providedIn: 'root' })
export class BotTabHistoryService {
  private readonly tabManager = inject(TabManagerService);
  private readonly injector = inject(Injector);
  /**
   * Loads started on this page, by `tabId|sessionId`. The value identifies one
   * load, because a tab that opens again has the same key.
   */
  private readonly requested = new Map<string, symbol>();
  /**
   * Failed loads, by tab. The marker in `requested` stays until the user
   * leaves the tab: a failure makes the tab loadable again at once, and
   * retrying then would loop on a session that cannot be read.
   */
  private readonly failed = new Map<string, string>();
  private started = false;

  /** String-equal, so the effect runs once per activation. */
  private readonly pendingLoad = computed(() => {
    const tab = this.tabManager.activeTab();
    if (
      !tab?.bot ||
      !tab.claudeSessionId ||
      tab.hasLiveSession === true ||
      tab.status !== 'loaded' ||
      tab.messages.length > 0 ||
      this.tabManager.isTabStreaming(tab.id)
    ) {
      return null;
    }
    return `${tab.id}|${tab.claudeSessionId}`;
  });

  constructor() {
    const stopListening = this.tabManager.onTabClosed(({ tabId }) =>
      this.forgetTab(tabId),
    );
    inject(DestroyRef).onDestroy(stopListening);
  }

  /** Idempotent; called once from bootstrap. */
  start(): void {
    if (this.started) return;
    this.started = true;
    effect(
      () => {
        const activeTabId = this.tabManager.activeTabId();
        const pending = this.pendingLoad();
        untracked(() => {
          this.allowRetryOfOtherTabs(activeTabId);
          if (pending !== null) void this.load(pending);
        });
      },
      { injector: this.injector },
    );
  }

  /** A bot tab opens again with the same ids and no messages, so it loads again. */
  private forgetTab(tabId: string): void {
    this.failed.delete(tabId);
    for (const key of this.requested.keys()) {
      if (key.startsWith(`${tabId}|`)) this.requested.delete(key);
    }
  }

  private allowRetryOfOtherTabs(activeTabId: string | null): void {
    for (const [tabId, key] of this.failed) {
      if (tabId === activeTabId) continue;
      this.failed.delete(tabId);
      this.requested.delete(key);
    }
  }

  private async load(key: string): Promise<void> {
    if (this.requested.has(key)) return;
    const [tabId, session] = key.split('|');
    const targetTabId = TabId.safeParse(tabId);
    const sessionId = SessionId.safeParse(session);
    if (!targetTabId || !sessionId) return;
    const request = Symbol(key);
    this.requested.set(key, request);
    try {
      // Resolved here, so bootstrap does not build the loader.
      await this.injector
        .get(SessionLoaderService)
        .switchSession(sessionId, { targetTabId });
    } catch (error: unknown) {
      // degradation-audit: optional-capability - the bot tab keeps working and
      // the next activation of the tab tries again. The failure of a tab that
      // closed after this load started must not reach a new tab with the same ids.
      if (this.requested.get(key) === request) {
        // The effect saw the user leave before this failure, so it cannot clear
        // the marker; without it the next activation loads again.
        if (this.tabManager.activeTabId() === tabId) {
          this.failed.set(tabId, key);
        } else {
          this.requested.delete(key);
        }
        console.warn('[BotTabHistory] history load failed', {
          errorName: error instanceof Error ? error.name : typeof error,
        });
      }
    }
  }
}
