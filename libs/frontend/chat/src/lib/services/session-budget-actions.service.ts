import { DestroyRef, Injectable, computed, effect, inject, signal, type Signal } from '@angular/core';
import type { SessionStatus } from '@ptah-extension/chat-types';
import type {
  SessionBudgetStage,
  SessionBudgetState,
} from '@ptah-extension/shared';
import { displayBudgetStage } from '../components/molecules/notifications/session-budget-format';
import { ActionBannerService } from './action-banner.service';
import { ChatStore } from './chat.store';
import {
  FollowUpQueueService,
  rememberPendingManualWrapUp,
  takePendingManualWrapUpNotice,
} from './chat-store/follow-up-queue.service';
import { SessionAutoHandoffService } from './session-auto-handoff.service';
import { SessionHandoffSkillService } from './session-handoff-skill.service';
import {
  buildHandoffAdvisory,
  buildWrapUpPrompt,
} from './session-handoff-prompts';

/** The chat view's resolved tab and session, as the budget banner sees them. */
export interface SessionBudgetView {
  readonly activeTab: Signal<{
    readonly sessionBudget?: SessionBudgetState | null;
    /** The tab's lifecycle status; the live stage counts only while `streaming`. */
    readonly status?: SessionStatus;
    /** Display-only stage from the live feed (TASK_2026_627 D25). */
    readonly liveBudgetStage?: 'handoff' | 'limit' | null;
  } | null>;
  readonly tabId: Signal<string | null>;
  readonly sessionId: Signal<string | null>;
  /** True while this view shows the budget banner, and so its Cancel. */
  readonly bannerVisible: Signal<boolean>;
}

const NO_VIEW: SessionBudgetView = {
  activeTab: signal(null),
  tabId: signal(null),
  sessionId: signal(null),
  bannerVisible: signal(false),
};

/**
 * State behind the session budget banner: the stage to display, the stage the
 * user dismissed per session, and the "Wrap up & hand off" button, which sends
 * one advisory turn once the session is quiet. The inline fallback includes
 * paste-in handoff instructions when the skill is unavailable.
 *
 * The AUTOMATIC hand-off no longer lives here: this service is provided by the
 * chat view, so it sees only the SHOWN tab and only while its banner shows —
 * a background tab at its limit never fired (TASK_2026_863). The root
 * `SessionAutoHandoffCoordinatorService` triggers it for every mounted tab
 * now; this service keeps only the view's DISPLAY and CANCEL roles:
 * {@link autoHandoffQueued} projects the queued state onto the banner, and
 * {@link cancelAutoHandoff} withdraws it. A manual wrap-up marks the session in
 * {@link SessionAutoHandoffService} so the automatic trigger never adds a
 * second hand-off to it.
 *
 * Provided by the chat view, one instance per view. The view calls
 * {@link connect} once with its resolved tab and session.
 */
@Injectable()
export class SessionBudgetActionsService {
  private readonly actionBanner = inject(ActionBannerService);
  private readonly chatStore = inject(ChatStore);
  private readonly autoHandoff = inject(SessionAutoHandoffService);
  private readonly handoffSkill = inject(SessionHandoffSkillService);
  private readonly followUps = inject(FollowUpQueueService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly deferred = signal<{ tabId: string; sessionId: string } | null>(null);
  private deferralTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly lostWrapUp = signal<string | null>(null);

  private readonly view = signal<SessionBudgetView>(NO_VIEW);

  /** Session id → the banner stage the user dismissed in it. */
  private readonly dismissedStages = signal<
    ReadonlyMap<string, SessionBudgetStage>
  >(new Map());

  /** Sessions whose wrap-up prompt was sent from this view. */
  private readonly wrapUpSessions = signal<ReadonlySet<string>>(new Set());

  /** The tab's budget (installed with its stats snapshot), or `null`. */
  readonly budget = computed<SessionBudgetState | null>(
    () => this.view().activeTab()?.sessionBudget ?? null,
  );

  /** True while the shown tab's agent is producing a turn. */
  private readonly turnRunning = computed(
    () => this.view().activeTab()?.status === 'streaming',
  );

  /**
   * The live (estimated) stage, as far as it counts: only while the turn
   * runs and the tab has a budget (D25).
   */
  private readonly liveStage = computed<'handoff' | 'limit' | null>(() => {
    if (!this.turnRunning() || !this.budget()) return null;
    return this.view().activeTab()?.liveBudgetStage ?? null;
  });

  /**
   * The stage the banner shows: the higher of the authoritative budget stage
   * and {@link liveStage}. `null` without a budget.
   */
  readonly displayStage = computed<SessionBudgetStage | null>(() => {
    const budget = this.budget();
    if (!budget) return null;
    return displayBudgetStage(budget.stage, this.liveStage());
  });

  /** The stage the user dismissed in the shown session, or `null`. */
  readonly dismissedStage = computed<SessionBudgetStage | null>(() => {
    const sessionId = this.budget()?.sessionId;
    return sessionId ? (this.dismissedStages().get(sessionId) ?? null) : null;
  });

  /**
   * True while the shown session has a deferred automatic advisory.
   */
  readonly autoHandoffQueued = computed(() => {
    const sessionId = this.budget()?.sessionId;
    const entry = sessionId ? this.autoHandoff.entry(sessionId) : null;
    return entry?.state === 'pending' && entry.queued !== null;
  });

  readonly advisoryWait = computed(() => {
    const sessionId = this.budget()?.sessionId;
    if (!sessionId) return null;
    if (this.deferred()?.sessionId === sessionId) return 'Waiting for compaction to finish';
    return this.followUps.budgetAdvisoryWait(sessionId);
  });

  readonly manualWrapUpQueued = computed(() => !!this.advisoryWait() && !this.autoHandoffQueued());

  readonly handoffNotice = computed(() => {
    const sessionId = this.budget()?.sessionId;
    if (!sessionId) return null;
    const entry = this.autoHandoff.entry(sessionId);
    const count = entry?.retirementWorkCount ?? 0;
    if (entry?.retirementDeferred === 'live-work' && count > 0) {
      return `Previous session stays open until ${count} ${count === 1 ? 'task finishes' : 'tasks finish'}`;
    }
    if (entry?.retirementDeferred === 'turn-in-flight') return 'Previous session stays open until its current turn finishes';
    if (entry?.retirementDeferred) return 'Previous session stays open while its work status is unavailable';
    return this.lostWrapUp() === sessionId ? 'The wrap-up request was not sent before reload.' : null;
  });

  /** True once the wrap-up prompt was sent (or auto-queued) for the shown session. */
  readonly wrapUpSent = computed(() => {
    const sessionId = this.budget()?.sessionId;
    const entry = sessionId ? this.autoHandoff.entry(sessionId) : null;
    const autoSent = entry?.state === 'pending' && entry.attempts === 0 && entry.statusError
      ? false
      : ['pending', 'delivered', 'recorded', 'completed'].includes(entry?.state ?? '');
    return (
      (!!sessionId && this.wrapUpSessions().has(sessionId)) ||
      this.manualWrapUpQueued() ||
      this.autoHandoffQueued() ||
      autoSent
    );
  });

  readonly handoffLabel = computed(() => {
    const entry = this.autoHandoff.entry(this.budget()?.sessionId ?? '');
    if (entry?.state === 'failed') return 'Handoff failed';
    if (entry?.state === 'completed') return 'Handoff completed';
    if (entry?.state === 'recorded') return 'Handoff recorded';
    if (entry?.statusError) return 'Wrap-up requested · Status unavailable';
    return this.wrapUpSent() || this.deferred() ? 'Wrap-up requested' : null;
  });

  constructor() {
    effect(() => {
      if (!this.view().bannerVisible()) return;
      const sessionId = this.budget()?.sessionId;
      if (sessionId && !this.autoHandoff.isManuallyWrappedUp(sessionId) &&
          takePendingManualWrapUpNotice(sessionId)) this.lostWrapUp.set(sessionId);
    });
    effect(() => {
      const intent = this.deferred();
      if (!intent) return;
      const compacting = this.chatStore.isCompactingForTab(intent.tabId);
      if (!this.stillTargets(intent.tabId, intent.sessionId)) {
        rememberPendingManualWrapUp(intent.sessionId, false);
        this.setWrapUpSent(intent.sessionId, false);
        this.clearDeferred();
      } else if (!compacting) {
        rememberPendingManualWrapUp(intent.sessionId, false);
        this.clearDeferred();
        this.setWrapUpSent(intent.sessionId, false);
        void this.requestWrapUp();
      }
    });
    this.destroyRef.onDestroy(() => {
      const intent = this.deferred();
      if (intent) this.setWrapUpSent(intent.sessionId, false);
      this.clearDeferred();
    });
  }

  async retryHandoff(): Promise<void> {
    const sessionId = this.budget()?.sessionId;
    const tabId = this.view().tabId();
    if (!sessionId || !tabId) return;
    const previous = this.autoHandoff.entry(sessionId);
    if (previous?.clientMessageId) {
      if (previous.state !== 'failed') return;
      const ready = await this.followUps.prepareBudgetAdvisoryRetry(
        sessionId, previous.queued?.tabId ?? tabId, previous.clientMessageId,
      );
      if (!this.stillTargets(tabId, sessionId) || this.autoHandoff.entry(sessionId) !== previous) return;
      if (!ready) {
        this.actionBanner.showError('Could not confirm the previous handoff was cleared. Check the transcript before retrying.', tabId);
        return;
      }
    }
    this.autoHandoff.retry(sessionId);
    this.setWrapUpSent(sessionId, false);
    return this.requestWrapUp();
  }

  private clearDeferred(): void {
    if (this.deferralTimer) clearTimeout(this.deferralTimer);
    this.deferralTimer = null;
    this.deferred.set(null);
  }

  private deferManual(tabId: string, sessionId: string): void {
    if (this.deferred()?.tabId === tabId && this.deferred()?.sessionId === sessionId) return;
    this.clearDeferred();
    rememberPendingManualWrapUp(sessionId, true);
    this.setWrapUpSent(sessionId, true);
    this.deferred.set({ tabId, sessionId });
    this.deferralTimer = setTimeout(() => {
      if (!this.chatStore.isCompactingForTab(tabId)) return;
      rememberPendingManualWrapUp(sessionId, false);
      this.clearDeferred();
      this.setWrapUpSent(sessionId, false);
      this.autoHandoff.claim(sessionId);
      this.autoHandoff.transition(sessionId, 'failed');
    }, 600_000);
  }

  /** Binds this service to the view's resolved tab and session. */
  connect(view: SessionBudgetView): void {
    this.view.set(view);
  }

  /**
   * Cancel the shown session's queued automatic hand-off: withdraw exactly
   * that advisory (the rest of the queue stays) and never fire it again for
   * the session. The button becomes available again. Nothing changes when a
   * turn already took it.
   */
  async cancelAutoHandoff(): Promise<void> {
    const sessionId = this.budget()?.sessionId;
    if (!sessionId || !this.autoHandoffQueued()) return;
    const queued = this.autoHandoff.entry(sessionId)?.queued;
    if (!queued) return;
    // Record confirmed cancellation before settlement can release the claim.
    // If admission wins, keep the original claim for delivery and reconciliation.
    const withdrawal = this.followUps.withdrawBudgetAdvisory(queued, () => this.autoHandoff.cancel(sessionId));
    if (!(typeof withdrawal === 'boolean' ? withdrawal : await withdrawal)) return;
    this.setWrapUpSent(sessionId, false);
  }

  cancelManualWrapUp(): void {
    const sessionId = this.budget()?.sessionId;
    if (!sessionId) return;
    if (this.deferred()?.sessionId === sessionId) {
      rememberPendingManualWrapUp(sessionId, false);
      this.clearDeferred();
      this.setWrapUpSent(sessionId, false);
      return;
    }
    this.followUps.withdrawManualBudgetAdvisory(sessionId);
  }

  /** Hide the banner for the shown session until its stage rises. */
  dismiss(): void {
    const sessionId = this.budget()?.sessionId;
    const stage = this.displayStage();
    if (!sessionId || !stage) return;
    this.dismissedStages.update((current) => {
      const next = new Map(current);
      next.set(sessionId, stage);
      return next;
    });
  }

  /** Request a wrap-up advisory for the displayed session. */
  sendWrapUp(): Promise<void> {
    return this.requestWrapUp();
  }

  /**
   * The button's send. Any probe outcome but `available` (skill missing, or
   * the discovery RPC failed) sends the inline wrap-up prompt, which does the
   * same job without the skill.
   */
  private async requestWrapUp(): Promise<void> {
    const tabId = this.view().tabId();
    const budget = this.budget();
    const sessionId = budget?.sessionId;
    if (!tabId || !sessionId || this.wrapUpSent()) return;
    this.lostWrapUp.set(null);
    if (this.chatStore.isCompactingForTab(tabId)) {
      this.deferManual(tabId, sessionId);
      return;
    }
    const autoEntry = this.autoHandoff.entry(sessionId);
    const recoverableClaim = autoEntry?.state === 'pending' && autoEntry.attempts === 0 && autoEntry.statusError;
    if (autoEntry && autoEntry.state !== 'cancelled' && !recoverableClaim && !this.autoHandoff.isManuallyWrappedUp(sessionId)) return;
    this.setWrapUpSent(sessionId, true);
    if (recoverableClaim) this.autoHandoff.release(sessionId);
    try {
      const probe = await this.handoffSkill.probe();
      // The probe is asynchronous: the view may show another tab or session
      // now. Never send into those.
      if (!this.stillTargets(tabId, sessionId)) {
        this.setWrapUpSent(sessionId, false);
        return;
      }
      if (this.chatStore.isCompactingForTab(tabId)) {
        this.setWrapUpSent(sessionId, false);
        this.deferManual(tabId, sessionId);
        return;
      }
      const prompt =
        probe === 'available'
          ? buildHandoffAdvisory(budget)
          : buildWrapUpPrompt(budget);
      const queued = this.followUps.enqueueBudgetAdvisory({
        tabId,
        sessionId,
        content: prompt,
        automatic: false,
        isBlocked: () => this.chatStore.isCompactingForTab(tabId),
        onSettled: (result) => {
          if (result === 'delivered') {
            this.autoHandoff.recordManualDelivery(tabId, sessionId);
            return;
          }
          this.setWrapUpSent(sessionId, false);
          if (result === 'failed') {
            // A failed response may have followed admission. Leave retrying
            // to the user rather than scheduling another automatic advisory.
            this.autoHandoff.markManualWrapUp(sessionId);
            this.actionBanner.showError('Could not confirm the wrap-up request. Check the transcript before retrying.', tabId);
          } else {
            this.actionBanner.showError('The wrap-up request was withdrawn before it ran.', tabId);
          }
        },
      });
      if (!queued) this.setWrapUpSent(sessionId, false);
    } catch (error: unknown) {
      this.setWrapUpSent(sessionId, false);
      this.actionBanner.showError(
        `Could not send the wrap-up request: ${error instanceof Error ? error.message : String(error)}`,
        tabId,
      );
    }
  }

  /**
   * After an await: the view still shows the captured tab and session. False
   * means the user switched away (or the session changed) while the probe
   * ran, so the send must not land in the new view's tab.
   */
  private stillTargets(tabId: string, sessionId: string): boolean {
    const budget = this.budget();
    return this.view().tabId() === tabId && budget?.sessionId === sessionId;
  }

  private setWrapUpSent(sessionId: string, sent: boolean): void {
    // The mark the root coordinator checks: a manual wrap-up must suppress
    // the automatic one for the session, and a failed one must un-suppress it.
    if (sent) this.autoHandoff.markManualWrapUp(sessionId);
    else this.autoHandoff.clearManualWrapUp(sessionId);
    this.wrapUpSessions.update((current) => {
      const next = new Set(current);
      if (sent) next.add(sessionId);
      else next.delete(sessionId);
      return next;
    });
  }
}
