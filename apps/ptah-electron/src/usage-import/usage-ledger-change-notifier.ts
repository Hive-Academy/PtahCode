/**
 * Pushes `usage:ledgerChanged` to the renderer when usage data newer than the
 * views' last summary exists: an import pass wrote ledger rows, or a
 * background Codex read warmed the live-source cache.
 *
 * - The first notification after a quiet window is pushed at once, so the
 *   first changed pass after start refreshes the dashboard promptly.
 * - Notifications inside the following {@link USAGE_LEDGER_PUSH_WINDOW_MS}
 *   fold into one trailing push at the window's end; a burst of passes gives
 *   at most one push per window.
 * - The webview manager is resolved at push time, so the notifier can be
 *   bound before the window exists. A failed push is logged at debug: the
 *   views keep their summary and the next change pushes again.
 */
import type { DependencyContainer } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import { MESSAGE_TYPES, type UsageLedgerChangedPayload } from '@ptah-extension/shared';
import type { UsageImportWorkerLogger, UsageLedgerChangedSink } from '@ptah-extension/usage-analytics';

/** Window over which later notifications fold into one trailing push. */
export const USAGE_LEDGER_PUSH_WINDOW_MS = 3_000;

type Reason = UsageLedgerChangedPayload['reason'];

interface WebviewBroadcaster {
  broadcastMessage(type: string, payload: unknown): Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class UsageLedgerChangeNotifier implements UsageLedgerChangedSink {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: Reason | null = null;
  private disposed = false;

  constructor(
    private readonly container: DependencyContainer,
    private readonly logger: Pick<UsageImportWorkerLogger, 'debug'>,
    private readonly windowMs = USAGE_LEDGER_PUSH_WINDOW_MS,
  ) {}

  notifyLedgerChanged(reason: Reason): void {
    if (this.disposed) return;
    if (this.timer !== null) {
      this.pending = reason;
      return;
    }
    this.push(reason);
    this.openWindow();
  }

  /** Cancel a pending trailing push. Idempotent. */
  dispose(): void {
    this.disposed = true;
    this.pending = null;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private openWindow(): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      const reason = this.pending;
      this.pending = null;
      if (reason === null || this.disposed) return;
      this.push(reason);
      this.openWindow();
    }, this.windowMs);
    this.timer.unref?.();
  }

  private push(reason: Reason): void {
    if (!this.container.isRegistered(TOKENS.WEBVIEW_MANAGER, true)) return;
    const payload: UsageLedgerChangedPayload = { reason };
    try {
      // degradation-audit: reported - logged at debug; the views keep their
      // summary and the next ledger change pushes again.
      void this.container
        .resolve<WebviewBroadcaster>(TOKENS.WEBVIEW_MANAGER)
        .broadcastMessage(MESSAGE_TYPES.USAGE_LEDGER_CHANGED, payload)
        .catch((error: unknown) => {
          this.logger.debug('[Ptah Electron] usage:ledgerChanged push failed', { error: errorMessage(error) });
        });
    } catch (error: unknown) {
      // degradation-audit: reported - logged at debug; same recovery as above.
      this.logger.debug('[Ptah Electron] usage:ledgerChanged push failed', { error: errorMessage(error) });
    }
  }
}
