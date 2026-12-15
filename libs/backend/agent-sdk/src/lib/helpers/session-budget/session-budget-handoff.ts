import type {
  SessionBudgetConfig,
  SessionBudgetStage,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { MainThreadNoticeQueue } from '../main-thread-notice-queue';
import type { SessionBudgetFigure } from './session-budget-stage';

type Queue = Pick<MainThreadNoticeQueue, 'post' | 'withdraw'>;
export type HandoffRoute = 'available' | 'boundary' | 'delivered' | 'uncertain';

function qualifies(stage: SessionBudgetStage): boolean {
  return stage === 'handoff' || stage === 'limit';
}

function tokens(value: number): string {
  if (value >= 1_000_000) return Number((value / 1_000_000).toFixed(2)) + 'M';
  if (value >= 1_000) return Number((value / 1_000).toFixed(2)) + 'k';
  return String(Number(value.toFixed(2)));
}

/** Only fixed host labels and validated figures reach the hook. */
export function handoffNotice(
  figure: SessionBudgetFigure,
  threshold: number,
): string | null {
  const { used, limit, percent, measure, compactions } = figure;
  if (
    used === null ||
    percent === null ||
    ![used, limit, percent].every(Number.isFinite)
  ) {
    return null;
  }
  const unit =
    measure === 'tokens'
      ? 'raw tokens'
      : measure === 'weighted-fallback'
        ? 'weighted fallback tokens'
        : 'weighted tokens';
  const spend =
    measure === 'cost' || measure === 'cost-lower-bound'
      ? `${used.toFixed(2)} of ${limit.toFixed(2)} USD`
      : `${tokens(used)} of ${tokens(limit)} ${unit}`;
  const reason =
    compactions > 0 && percent < threshold
      ? ` after ${compactions} compaction${compactions === 1 ? '' : 's'}`
      : '';
  const amount = figure.lowerBound ? 'at least ' : '';
  return `Estimated session spend reached ${amount}${spend} (${Number(percent.toFixed(1))}%)${reason}. Finish your current step and run /session-handoff.`;
}

/** One attempt across handoff and limit. Only the settled route survives release. */
export class SessionBudgetHandoff {
  private pending: string | null = null;
  private waitingForFigure = false;

  constructor(
    private readonly sessionId: string,
    private readonly queue: Queue | undefined,
    private readonly logger: Logger,
    private route: HandoffRoute = 'available',
  ) {}

  consider(
    from: SessionBudgetStage,
    figure: SessionBudgetFigure,
    config: SessionBudgetConfig,
  ): void {
    if (this.route !== 'available' || this.pending || !qualifies(figure.stage))
      return;
    if (!this.waitingForFigure && qualifies(from)) return;
    if (!this.sessionId.length || !config.autoHandoffAtLimit || !this.queue) {
      this.transition('boundary');
      return;
    }
    const text = handoffNotice(figure, config.handoffPercent);
    if (!text) {
      this.waitingForFigure = true;
      return;
    }
    this.waitingForFigure = false;
    this.pending = text;
    try {
      this.queue.post(this.sessionId, text, () => {
        if (this.pending === text) this.transition('boundary');
      });
    } catch (error: unknown) {
      // degradation-audit: reported - let the confirmed budget request handoff.
      this.transition('boundary');
      this.logger.warn('[SessionBudget] Handoff notice failed', {
        sessionId: this.sessionId,
        error,
      });
    }
  }

  /** Read the settled route without withdrawing a queued notice. */
  allowsBoundary(enabled: boolean): boolean {
    return enabled && this.route === 'boundary';
  }

  get hasPendingNotice(): boolean {
    return this.pending !== null || this.waitingForFigure;
  }

  /** Only outward states reserve the renderer route. Internal evaluation never consumes it. */
  canQueue(stage: SessionBudgetStage, enabled: boolean): boolean {
    // A confirmed change of measure can invalidate a pending high estimate.
    if (this.settle() === 'available' && qualifies(stage)) {
      this.transition('boundary');
    }
    return enabled && this.route !== 'delivered' && this.route !== 'uncertain';
  }

  settle(): HandoffRoute {
    if (this.waitingForFigure) this.transition('boundary');
    if (!this.pending || !this.queue) return this.route;
    try {
      // Overflow and clear synchronously report drops. Only take can remove
      // this pending text without reporting a drop or a successful withdrawal.
      const withdrawn = this.queue.withdraw(this.sessionId, this.pending);
      this.transition(withdrawn ? 'boundary' : 'delivered');
    } catch (error: unknown) {
      // degradation-audit: reported - avoid a duplicate on ambiguous delivery.
      this.transition('uncertain');
      this.logger.warn('[SessionBudget] Handoff withdrawal failed', {
        sessionId: this.sessionId,
        error,
      });
    }
    return this.route;
  }

  private transition(route: HandoffRoute): void {
    this.pending = null;
    this.waitingForFigure = false;
    this.route = route;
    this.logger.info('[SessionBudget] Automatic handoff route', {
      sessionId: this.sessionId,
      route,
    });
  }
}
