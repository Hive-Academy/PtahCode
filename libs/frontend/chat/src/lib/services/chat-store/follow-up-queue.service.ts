import {
  DestroyRef,
  Injectable,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { v4 as uuidv4 } from 'uuid';
import {
  AuthStateService,
  ClaudeRpcService,
  LoggingService,
} from '@ptah-extension/core';
import {
  createExecutionChatMessage,
  SessionId,
  parseRpcUserErrorCode,
  providerRuntimeFor,
  type QueuedFollowUpSnapshot,
  type RpcMethodResult,
} from '@ptah-extension/shared';
import {
  CommandCenterSendLockService,
  QueuedFollowUpStore,
  TabManagerService,
  type ClosedTabEvent,
  type QueuedFollowUpEntry,
  type QueuedFollowUpRef,
} from '@ptah-extension/chat-state';
import { StreamingHandlerService } from '@ptah-extension/chat-streaming';
import type { SendMessageOptions, TabState } from '@ptah-extension/chat-types';
import { ActionBannerService } from '../action-banner.service';
import { ComposerRestoreService } from '../composer-restore.service';
import {
  MessageSenderService,
  SESSION_FOLDER_UNAVAILABLE_CODE,
  type SendOutcome,
} from '../message-sender.service';
import { MessageValidationService } from '../message-validation.service';
import { CARRY_OVER_BUSY_TEXT } from '../provider-carry-over.service';
import {
  isAutomaticAdvisorySnapshot,
  mintAutomaticAdvisoryId,
  reachesAutoHandoffStage,
} from '../session-handoff-prompts';
import { StreamViewportController } from '../stream-viewport-controller.service';
import {
  parseQueuedMessageStateEvent,
  validSnapshots,
} from './queued-follow-up-event';
import { HANDOFF_SLASH, isHandoffWorkBlocker } from './handoff-work-blocker';
import { isTabBusyGenerating } from './tab-busy';

/** The backend's slash-command test: a message is a command only when it starts with one. */
const SLASH_COMMAND = /^\/[a-zA-Z]/;
const LOG = 'FollowUpQueueService';
const ADVISORY_RECHECK_MS = 2_000;
const MAX_ADVISORY_RECHECK_MS = 30_000;
const WAITING_FOR_QUIET = 'Waiting for the session to be quiet';
type WorkStatus = RpcMethodResult<'session:handoffWorkStatus'>;

function manualWrapUpKey(sessionId: string): string {
  return `ptah.pendingManualWrapUp.${sessionId}`;
}

export function rememberPendingManualWrapUp(
  sessionId: string,
  pending: boolean,
): void {
  try {
    if (pending) sessionStorage.setItem(manualWrapUpKey(sessionId), '1');
    else sessionStorage.removeItem(manualWrapUpKey(sessionId));
  } catch {
    // Storage can be unavailable in an embedded renderer.
  }
}

export function takePendingManualWrapUpNotice(sessionId: string): boolean {
  try {
    if (!sessionStorage.getItem(manualWrapUpKey(sessionId))) return false;
    rememberPendingManualWrapUp(sessionId, false);
    return true;
  } catch {
    // degradation-audit: optional-capability - session storage can be
    // unavailable in an embedded renderer; the reload notice is then skipped.
    return false;
  }
}

export type AdvisoryOutcome = 'delivered' | 'withdrawn' | 'failed' | 'stopped';

interface BudgetAdvisory {
  readonly sessionId: string;
  readonly tabId: string;
  readonly onAdopted?: (tabId: string) => void;
  readonly content: string;
  readonly automatic: boolean;
  readonly isBlocked: () => boolean;
  readonly onSettled: (outcome: AdvisoryOutcome) => void;
}

export type AdvisoryRestorer = (
  ref: QueuedFollowUpRef & { sessionId: string },
) => Pick<BudgetAdvisory, 'onSettled' | 'onAdopted'> | null;

/**
 * Holds the coordinator's restorer for automatic advisories found after a
 * reload. A dependency-free slot, so the coordinator need not construct the
 * queue service eagerly.
 */
@Injectable({ providedIn: 'root' })
export class BudgetAdvisoryRestorerSlot {
  restore: AdvisoryRestorer | null = null;
}

interface PendingBudgetAdvisory extends BudgetAdvisory {
  tabId: string;
  readonly clientMessageId: string;
  phase: 'held' | 'checking' | 'sending' | 'confirming' | 'queued';
  receiptCheckInFlight?: boolean;
  receiptMisses?: number;
  receiptChecks?: number;
  withdrawal?: Promise<boolean>;
  pendingWithdrawal?: {
    promise: Promise<boolean>;
    resolve: (withdrawn: boolean) => void;
  };
  onWithdrawn?: () => void;
  withdrawnDuringRequest?: boolean;
  outcome?: AdvisoryOutcome;
}
const RECEIPT_RECHECK_DELAYS_MS = [2000, 4000, 8000, 16000, 30000] as const;
const COMMITTED_RECEIPT_DEADLINE_MS = 10 * 60 * 1000;
/** Shown when the outcome is unknown: the backend may still deliver the message. */
const UNCONFIRMED_SEND_MESSAGE =
  'Could not confirm whether the queued message was sent. It is back in the composer.';

type ReceiptCheck = {
  timer?: ReturnType<typeof setTimeout>;
  deadlineTimer?: ReturnType<typeof setTimeout>;
  cancelled: boolean;
  attempt: number;
  committed?: boolean;
  /** Consecutive lookups that found no receipt after the backend committed. */
  committedMisses?: number;
};

/** A committed receipt missing this many times in a row is gone from the backend. */
const COMMITTED_MISS_LIMIT = 3;

const FAILURE_REASON = {
  SESSION_CHANGED: 'the session changed',
  SESSION_NOT_FOUND: 'the session changed',
  SESSION_ENDED: 'the session ended',
  [SESSION_FOLDER_UNAVAILABLE_CODE]: "the session's folder is not available",
  AUTH_REQUIRED: 'sign-in is needed',
  PROVIDER_MISMATCH: "the session's provider changed",
  SEND_TIMEOUT: 'the request timed out',
  CODEX_UNAVAILABLE: 'the provider is not connected',
  SESSION_DRIVEN_ELSEWHERE: 'the session is connected elsewhere',
} as const;
const NEW_CHAT_FAILURE = 'a new chat is starting in this tab';
const UNKNOWN_FAILURE = 'the request could not be completed';

function safeFailureReason(
  code: unknown,
  cancelled: boolean,
  timedOut: boolean,
): string {
  if (cancelled) return 'the request was stopped';
  if (timedOut) return 'the request timed out';
  const parsed = parseRpcUserErrorCode(code);
  return parsed && parsed in FAILURE_REASON
    ? FAILURE_REASON[parsed as keyof typeof FAILURE_REASON]
    : UNKNOWN_FAILURE;
}

const NOTE = {
  turnChanged: 'The turn changed. It stays queued for the next turn.',
  unsupported: 'Send now is not available for this session.',
  sessionEnded: 'The session ended.',
  steerFailed: 'Could not send it now. It stays queued.',
} as const;

/**
 * Backend-owned follow-up queue, renderer side (TASK_2026_884).
 *
 * A message typed while the tab's turn runs is handed to the backend AT ONCE
 * (`chat:continue` + `queueIntent: 'next-turn'`) for the tab and session
 * captured when it was typed; the backend admits it as the next turn of that
 * session, whether or not the tab is shown. Nothing here waits for a terminal
 * `turn_state` to release a text follow-up, and nothing is ever sent to a
 * session other than the captured one.
 *
 * The renderer holds an item itself (`held`) only while it cannot hand it
 * over yet, and sends it, in FIFO order, once that clears:
 * - a slash command (the backend never queues one): sent as a normal
 *   `chat:continue` when nothing older is pending and the tab is idle — by
 *   status alone for a hidden tab, whose stream is not delivered;
 * - anything typed after a held command, so order is kept;
 * - a tab whose new session is not bound yet (sent once it is);
 * - a tab held by the Command Center send lock (sent after release).
 *
 * Failed items become an editable composer draft. Stop returns the confirmed
 * withdrawn items and the held ones to the composer, in FIFO order.
 */
@Injectable({ providedIn: 'root' })
export class FollowUpQueueService {
  private readonly stopWithdrawals = new Map<
    string,
    (QueuedFollowUpSnapshot & { tabId: string })[]
  >();
  private readonly uncertainRetries = new Map<
    string,
    Pick<SendMessageOptions, 'origin' | 'authoredText'> & {
      sessionId: SessionId;
      content: string;
      clientMessageId: string;
    }
  >();
  private readonly receiptChecks = new Map<string, ReceiptCheck>();
  private readonly store = inject(QueuedFollowUpStore);
  private readonly tabManager = inject(TabManagerService);
  private readonly rpc = inject(ClaudeRpcService);
  private readonly sender = inject(MessageSenderService);
  private readonly streamingHandler = inject(StreamingHandlerService);
  private readonly viewport = inject(StreamViewportController);
  private readonly sendLock = inject(CommandCenterSendLockService);
  private readonly composerRestore = inject(ComposerRestoreService);
  private readonly actionBanner = inject(ActionBannerService);
  private readonly authState = inject(AuthStateService);
  private readonly validator = inject(MessageValidationService);
  private readonly logger = inject(LoggingService);
  private readonly budgetAdvisories = new Map<string, PendingBudgetAdvisory>();
  private readonly stoppingBudgetAdvisories = new Set<PendingBudgetAdvisory>();
  private readonly advisoryWait = signal<ReadonlyMap<string, string>>(
    new Map(),
  );
  private readonly observedHandoffs = new Set<string>();
  private readonly heldHandoffTabs = new Set<string>();
  private advisoryTimer: ReturnType<typeof setTimeout> | null = null;
  private advisoryDelay = ADVISORY_RECHECK_MS;
  private destroyed = false;

  /** Tabs with one send in flight: one at a time per tab keeps FIFO order. */
  private readonly sending = new Set<string>();

  constructor() {
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(
      this.tabManager.onTabClosed((event) => this.onTabClosed(event)),
    );
    // A timed-out start that never bound a session: held prompts can never
    // drain (the pump needs a bound session), so they go back to the composer.
    const offAbandoned = this.sender.onStartAbandoned?.((tabId) =>
      this.draftHeld(tabId),
    );
    if (offAbandoned) destroyRef.onDestroy(offAbandoned);
    destroyRef.onDestroy(() => {
      this.destroyed = true;
      for (const id of this.receiptChecks.keys()) this.cancelReceiptCheck(id);
      this.uncertainRetries.clear();
      for (const entry of this.budgetAdvisories.values())
        entry.pendingWithdrawal?.resolve(false);
      this.budgetAdvisories.clear();
      this.stoppingBudgetAdvisories.clear();
      this.heldHandoffTabs.clear();
      this.observedHandoffs.clear();
      this.workSince.clear();
      if (this.advisoryTimer !== null) clearTimeout(this.advisoryTimer);
    });
    // Wakes only while something is held: with no held item the effect reads
    // nothing else, so it costs nothing per tab update.
    effect(() => {
      const tabIds = this.store.tabsWithHeldEntries();
      if (tabIds.length === 0) return;
      this.tabManager.tabs();
      this.tabManager.backgroundTabsRevision();
      this.tabManager.streamingTabIds();
      this.sendLock.state();
      untracked(() => {
        for (const tabId of tabIds) this.pump(tabId);
      });
    });
    // A removed workspace takes its tabs with no close event.
    effect(() => {
      this.tabManager.tabs();
      this.tabManager.backgroundTabsRevision();
      untracked(() => {
        for (const entry of this.budgetAdvisories.values()) {
          if (
            entry.automatic &&
            this.findTab(entry.tabId)?.claudeSessionId !== entry.sessionId
          ) {
            this.stopUnboundAdvisory(entry);
          }
        }
      });
    });

    effect(() => {
      if (!this.tabManager.removedWorkspace$()) return;
      untracked(() => this.forgetRemovedTabs());
    });
  }

  private readonly restorerSlot = inject(BudgetAdvisoryRestorerSlot);

  registerAdvisoryRestorer(restore: AdvisoryRestorer): void {
    this.restorerSlot.restore = restore;
  }

  /** Budget advice waits independently of composer traffic and its send-now actions. */
  enqueueBudgetAdvisory(request: BudgetAdvisory): QueuedFollowUpRef | null {
    if (this.budgetAdvisories.has(request.sessionId)) return null;
    const entry: PendingBudgetAdvisory = {
      ...request,
      clientMessageId: request.automatic ? mintAutomaticAdvisoryId() : uuidv4(),
      phase: 'held',
    };
    this.budgetAdvisories.set(entry.sessionId, entry);
    if (!entry.automatic) {
      this.setAdvisoryWait(entry.sessionId, WAITING_FOR_QUIET);
      rememberPendingManualWrapUp(entry.sessionId, true);
    }
    this.scheduleAdvisoryCheck(0, true);
    const { sessionId, tabId, clientMessageId } = entry;
    return { sessionId, tabId, clientMessageId };
  }

  /** Run onWithdrawn before settlement lets the coordinator release its claim. */
  withdrawBudgetAdvisory(
    ref: QueuedFollowUpRef,
    onWithdrawn?: () => void,
  ): boolean | Promise<boolean> {
    const entry = ref.sessionId && this.budgetAdvisories.get(ref.sessionId);
    if (!entry || entry.clientMessageId !== ref.clientMessageId) return false;
    if (entry.phase === 'sending' && !entry.automatic) return false;
    entry.onWithdrawn ??= onWithdrawn;
    if (entry.pendingWithdrawal) return entry.pendingWithdrawal.promise;
    if (entry.phase === 'sending' || entry.phase === 'confirming') {
      let resolve!: (withdrawn: boolean) => void;
      const promise = new Promise<boolean>((finish) => {
        resolve = finish;
      });
      entry.pendingWithdrawal = { promise, resolve };
      return promise;
    }
    if (entry.phase === 'queued') {
      return this.withdrawQueuedBudgetAdvisory(entry);
    }
    this.settleBudgetAdvisory(entry, 'withdrawn');
    return true;
  }

  /** Retry sends a manual wrap-up, so first retire any earlier automatic submission. */
  async prepareBudgetAdvisoryRetry(
    sessionId: string,
    tabId: string,
    clientMessageId: string,
  ): Promise<boolean> {
    if (this.budgetAdvisories.has(sessionId)) return false;
    const session = SessionId.from(sessionId);
    const receipt = await this.lookupReceipt(session, tabId, clientMessageId);
    if (!receipt || receipt.committed || this.budgetAdvisories.has(sessionId))
      return false;
    if (receipt.state !== 'queued')
      return receipt.state === undefined || receipt.state === 'rejected';
    return this.requestAdvisoryWithdrawal({
      sessionId,
      tabId,
      clientMessageId,
    });
  }

  private async requestAdvisoryWithdrawal({
    sessionId,
    tabId,
    clientMessageId,
  }: Pick<
    PendingBudgetAdvisory,
    'sessionId' | 'tabId' | 'clientMessageId'
  >): Promise<boolean> {
    try {
      const result = await this.rpc.call('chat:queued-withdraw', {
        sessionId: SessionId.from(sessionId),
        tabId,
        clientMessageId,
      });
      return result.success && result.data?.withdrawn === true;
    } catch (error: unknown) {
      // degradation-audit: reported — logged as a warning; false keeps the claim for a later retry.
      this.logger.warn(LOG, 'Budget advisory could not be withdrawn', {
        tabId,
        sessionId,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return false;
    }
  }

  private withdrawQueuedBudgetAdvisory(
    entry: PendingBudgetAdvisory,
  ): Promise<boolean> {
    if (entry.withdrawal) return entry.withdrawal;
    const owner = entry.tabId;
    entry.withdrawal = this.requestAdvisoryWithdrawal(entry)
      .then((withdrawn) => {
        if (
          !withdrawn &&
          !entry.outcome &&
          !entry.withdrawnDuringRequest &&
          owner !== entry.tabId
        ) {
          return this.requestAdvisoryWithdrawal(entry);
        }
        return withdrawn;
      })
      .then((withdrawn) => {
        if (withdrawn || entry.withdrawnDuringRequest)
          this.settleBudgetAdvisory(entry, 'withdrawn');
        return entry.outcome === 'withdrawn' || entry.outcome === 'stopped';
      })
      .finally(() => {
        entry.withdrawal = undefined;
      });
    return entry.withdrawal;
  }

  budgetAdvisoryWait(sessionId: string): string | null {
    return this.advisoryWait().get(sessionId) ?? null;
  }

  withdrawManualBudgetAdvisory(sessionId: string): boolean {
    const entry = this.budgetAdvisories.get(sessionId);
    return (
      !!entry && !entry.automatic && this.withdrawBudgetAdvisory(entry) === true
    );
  }

  private readonly workSince = new Map<
    string,
    { signature: string; since: number }
  >();

  private advisoryWaitText(
    key: string,
    status: WorkStatus,
    action: 'Withdraw the command' | 'Cancel the handoff',
  ): string {
    const groups =
      status.work?.filter((group) => group.kind !== 'wakeup') ?? [];
    if (
      status.state !== 'unknown' &&
      (status.state !== 'busy' || !groups.length)
    ) {
      this.workSince.delete(key);
      return WAITING_FOR_QUIET;
    }
    const signature =
      status.state === 'unknown'
        ? 'unknown'
        : JSON.stringify(
            groups
              .map(({ kind, ids }) => JSON.stringify([kind, [...ids].sort()]))
              .sort(),
          );
    const previous = this.workSince.get(key);
    if (previous?.signature !== signature)
      this.workSince.set(key, { signature, since: Date.now() });
    const escalated =
      previous?.signature === signature &&
      Date.now() - previous.since >= 600_000;
    if (status.state === 'unknown') {
      return escalated
        ? 'The session work status could not be read for 10 min. If nothing is running, press Stop.'
        : 'Waiting for the session work status';
    }
    const description = groups
      .map(({ kind, ids, items }) => {
        if (kind === 'turn') return 'the current turn';
        const noun =
          kind === 'sdk-work'
            ? 'SDK work item'
            : kind === 'child'
              ? 'child session'
              : kind.replaceAll('-', ' ');
        const names = new Map(
          items?.map((item) => [item.id, item.label.trim()]),
        );
        const labels = ids.flatMap((id) => {
          const label = names.get(id);
          if (label === id || label?.startsWith('background tool ')) return [];
          return [label || id];
        });
        return `${ids.length} ${noun}${ids.length === 1 ? '' : 's'}${labels.length ? ` (${labels.join(', ')})` : ''}`;
      })
      .join(' · ');
    return escalated
      ? `No change for 10 min — still waiting for ${description}. Stop that work, or ${action}.`
      : `Waiting for ${description}`;
  }

  private setAdvisoryWait(sessionId: string, text: string | null): void {
    if (text === null) this.workSince.delete(`advisory:${sessionId}`);
    this.advisoryWait.update((current) => {
      if ((current.get(sessionId) ?? null) === text) return current;
      const next = new Map(current);
      if (text === null) next.delete(sessionId);
      else next.set(sessionId, text);
      return next;
    });
  }

  private scheduleAdvisoryCheck(delay: number, reschedule = false): void {
    if (reschedule && this.advisoryTimer !== null) {
      clearTimeout(this.advisoryTimer);
      this.advisoryTimer = null;
    }
    if (this.destroyed || this.advisoryTimer !== null) return;
    if (this.budgetAdvisories.size === 0 && this.heldHandoffTabs.size === 0) {
      this.advisoryDelay = ADVISORY_RECHECK_MS;
      return;
    }
    this.advisoryTimer = setTimeout(() => {
      this.advisoryTimer = null;
      for (const tabId of [...this.heldHandoffTabs]) {
        if (this.sending.has(tabId)) continue;
        this.heldHandoffTabs.delete(tabId);
        this.pump(tabId);
      }
      for (const entry of this.budgetAdvisories.values()) {
        if (entry.phase === 'held') {
          void this.flushBudgetAdvisory(entry);
        } else if (entry.phase === 'confirming' || entry.phase === 'queued') {
          void this.checkBudgetAdvisoryReceipt(entry);
        }
      }
      const nextDelay = this.advisoryDelay;
      this.advisoryDelay = Math.min(nextDelay * 2, MAX_ADVISORY_RECHECK_MS);
      this.scheduleAdvisoryCheck(nextDelay);
    }, delay);
  }

  private async flushBudgetAdvisory(
    entry: PendingBudgetAdvisory,
  ): Promise<void> {
    if (!this.canFlushBudgetAdvisory(entry)) return;
    if (entry.automatic) {
      await this.submitAutomaticBudgetAdvisory(entry);
      return;
    }
    const { tabId, sessionId } = entry;
    entry.phase = 'checking';
    try {
      if (!(await this.hasQuietBudgetWork(entry))) return;
      const outcome = await this.sender.sendBudgetAdvisory(
        entry.content,
        tabId,
        SessionId.from(sessionId),
        async () => {
          if (!(await this.hasQuietBudgetWork(entry))) return false;
          entry.phase = 'sending';
          this.setAdvisoryWait(sessionId, null);
          if (!entry.automatic) rememberPendingManualWrapUp(sessionId, false);
          return true;
        },
      );
      // A turn won admission in the meantime. The advisory was never sent.
      if (outcome.turnInFlight || outcome.advisoryDeferred) {
        if (
          this.budgetAdvisories.get(sessionId) === entry &&
          !this.budgetAdvisoryWait(sessionId)
        ) {
          this.setAdvisoryWait(sessionId, WAITING_FOR_QUIET);
          if (!entry.automatic) rememberPendingManualWrapUp(sessionId, true);
        }
        return;
      }
      this.settleBudgetAdvisory(
        entry,
        outcome?.success === true ? 'delivered' : 'failed',
      );
    } catch (error: unknown) {
      this.logger.warn(LOG, 'Budget advisory could not be sent', {
        tabId,
        sessionId,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      this.settleBudgetAdvisory(entry, 'failed');
    } finally {
      if (this.budgetAdvisories.get(sessionId) === entry) entry.phase = 'held';
    }
  }

  private async submitAutomaticBudgetAdvisory(
    entry: PendingBudgetAdvisory,
  ): Promise<void> {
    const { tabId, sessionId, clientMessageId, content } = entry;
    entry.phase = 'sending';
    this.sending.add(tabId);
    try {
      const result = await this.sender.submitQueuedFollowUp({
        tabId,
        sessionId: SessionId.from(sessionId),
        clientMessageId,
        content,
        options: { origin: 'generated' },
      });
      const current = this.budgetAdvisories.get(sessionId);
      if (current !== entry) return;
      const data = result.data;
      if (
        result.success &&
        data?.success !== false &&
        data?.cancelled !== true
      ) {
        if (data?.queueState === 'queued') {
          entry.phase = 'queued';
        } else {
          if (
            data?.enqueued === true &&
            data.settled !== true &&
            this.findTab(entry.tabId)?.claudeSessionId === sessionId
          ) {
            this.tabManager.markStreaming(entry.tabId);
          }
          this.settleBudgetAdvisory(entry, 'delivered');
        }
      } else if (data?.cancelled === true) {
        this.settleBudgetAdvisory(entry, 'stopped');
      } else if (current.phase !== 'queued') {
        const error = data?.error ?? result.error;
        if (
          (data?.errorCode ?? result.errorCode) === 'SEND_TIMEOUT' ||
          (typeof error === 'string' && error.startsWith('RPC timeout:'))
        ) {
          entry.phase = 'confirming';
        } else {
          this.settleBudgetAdvisory(entry, 'failed');
        }
      }
    } catch (error: unknown) {
      this.logger.warn(LOG, 'Budget advisory could not be confirmed', {
        tabId,
        sessionId,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      const current = this.budgetAdvisories.get(sessionId);
      if (current === entry && current.phase === 'sending')
        current.phase = 'confirming';
    } finally {
      this.sending.delete(tabId);
      this.withdrawAfterSubmission(entry);
      if (!this.destroyed) this.pump(tabId);
    }
  }

  private withdrawAfterSubmission(entry: PendingBudgetAdvisory): void {
    const pending = entry.pendingWithdrawal;
    if (
      !pending ||
      entry.outcome ||
      entry.phase !== 'queued' ||
      this.sending.has(entry.tabId) ||
      this.budgetAdvisories.get(entry.sessionId) !== entry ||
      this.stopWithdrawals.has(entry.sessionId)
    )
      return;
    void this.withdrawQueuedBudgetAdvisory(entry).then((withdrawn) => {
      entry.pendingWithdrawal = undefined;
      pending.resolve(withdrawn);
    });
  }

  private async checkBudgetAdvisoryReceipt(
    entry: PendingBudgetAdvisory,
  ): Promise<void> {
    if (
      entry.receiptCheckInFlight ||
      entry.withdrawal ||
      this.stopWithdrawals.has(entry.sessionId)
    )
      return;
    const { sessionId, tabId, clientMessageId } = entry;
    entry.receiptCheckInFlight = true;
    try {
      const tab = this.findTab(tabId);
      if (tab?.claudeSessionId !== sessionId) {
        this.stopUnboundAdvisory(entry);
        return;
      }
      if (
        entry.phase === 'queued' &&
        !this.budgetAdvisoryStillApplies(entry, tab) &&
        (await this.withdrawQueuedBudgetAdvisory(entry))
      )
        return;
      if (
        this.budgetAdvisories.get(sessionId) !== entry ||
        entry.tabId !== tabId
      )
        return;
      const missLimit =
        entry.phase === 'confirming'
          ? RECEIPT_RECHECK_DELAYS_MS.length
          : COMMITTED_MISS_LIMIT;
      const abandonPending =
        entry.phase === 'confirming' &&
        (entry.receiptChecks ?? 0) >= missLimit - 1;
      const receipt = await this.lookupReceipt(
        SessionId.from(sessionId),
        tabId,
        clientMessageId,
        abandonPending,
      );
      if (this.budgetAdvisories.get(sessionId) !== entry) return;
      if (
        !receipt ||
        entry.tabId !== tabId ||
        entry.withdrawal ||
        this.stopWithdrawals.has(sessionId)
      )
        return;
      // An owner mismatch also returns an undefined receipt. Once queued,
      // only positive evidence can overturn the backend's acknowledgement.
      if (entry.phase === 'queued' && receipt.state === undefined) return;
      entry.receiptChecks = (entry.receiptChecks ?? 0) + 1;
      switch (receipt.state) {
        case 'queued':
          entry.phase = 'queued';
          entry.receiptMisses = 0;
          this.withdrawAfterSubmission(entry);
          break;
        case 'delivered':
        case 'steered':
          this.settleBudgetAdvisory(entry, 'delivered');
          break;
        case 'rejected':
          this.settleBudgetAdvisory(entry, 'failed');
          break;
        case 'pending':
          entry.receiptMisses = 0;
          break;
        case undefined:
          if (!receipt.committed) {
            entry.receiptMisses = (entry.receiptMisses ?? 0) + 1;
            if (entry.receiptMisses >= missLimit)
              this.settleBudgetAdvisory(entry, 'failed');
          }
      }
    } finally {
      entry.receiptCheckInFlight = false;
    }
  }

  private async hasQuietBudgetWork(
    entry: PendingBudgetAdvisory,
  ): Promise<boolean> {
    if (!this.canFlushBudgetAdvisory(entry)) return false;
    const { tabId, sessionId } = entry;
    const status = await this.readHandoffWork(tabId, sessionId);
    if (!this.canFlushBudgetAdvisory(entry)) return false;
    if (status.state === 'quiet') {
      this.workSince.delete(`advisory:${sessionId}`);
      return true;
    }
    this.setAdvisoryWait(
      sessionId,
      this.advisoryWaitText(
        `advisory:${sessionId}`,
        status,
        'Cancel the handoff',
      ),
    );
    return false;
  }

  private async readHandoffWork(
    tabId: string,
    sessionId: string,
  ): Promise<WorkStatus> {
    try {
      const result = await this.rpc.call(
        'session:handoffWorkStatus',
        { tabId, sessionId },
        { timeout: 5_000 },
      );
      if (result.success && result.data) return result.data;
    } catch (error: unknown) {
      this.logger.warn(LOG, 'Budget advisory work state unavailable', {
        tabId,
        sessionId,
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
    return { state: 'unknown' };
  }

  private canFlushBudgetAdvisory(entry: PendingBudgetAdvisory): boolean {
    if (this.budgetAdvisories.get(entry.sessionId) !== entry) return false;
    const tab = this.findTab(entry.tabId);
    if (!tab || !this.budgetAdvisoryStillApplies(entry, tab)) {
      this.settleBudgetAdvisory(entry, 'withdrawn');
      return false;
    }
    return (
      (entry.automatic
        ? !this.stopWithdrawals.has(entry.sessionId)
        : this.isIdle(tab)) &&
      !entry.isBlocked() &&
      !this.sending.has(tab.id) &&
      !this.sendLock.isHeld(tab.id) &&
      !this.sender.isStartPending?.(tab.id) &&
      !this.sender.isMovingToNewChat?.(tab.id) &&
      !this.hasPending(tab.id)
    );
  }

  private budgetAdvisoryStillApplies(
    entry: PendingBudgetAdvisory,
    tab = this.findTab(entry.tabId),
  ): boolean {
    return (
      tab?.claudeSessionId === entry.sessionId &&
      (!entry.automatic ||
        (tab.sessionBudget?.sessionId === entry.sessionId &&
          reachesAutoHandoffStage(tab.sessionBudget.stage) &&
          tab.sessionBudget.autoHandoff === true))
    );
  }

  private settleBudgetAdvisory(
    entry: PendingBudgetAdvisory,
    outcome: AdvisoryOutcome,
    consumedAt?: number,
  ): void {
    if (this.budgetAdvisories.get(entry.sessionId) !== entry) return;
    entry.outcome = outcome;
    this.budgetAdvisories.delete(entry.sessionId);
    this.setAdvisoryWait(entry.sessionId, null);
    if (!entry.automatic) rememberPendingManualWrapUp(entry.sessionId, false);
    if (
      this.budgetAdvisories.size === 0 &&
      this.heldHandoffTabs.size === 0 &&
      this.advisoryTimer !== null
    ) {
      clearTimeout(this.advisoryTimer);
      this.advisoryTimer = null;
      this.advisoryDelay = ADVISORY_RECHECK_MS;
    }
    if (entry.automatic && outcome === 'delivered')
      this.appendDeliveredBubble(entry, consumedAt);
    if (outcome !== 'delivered') entry.onWithdrawn?.();
    entry.onSettled(outcome);
    entry.pendingWithdrawal?.resolve(outcome !== 'delivered');
  }

  /** Whether the tab's current view has a follow-up waiting. Reactive. */
  hasPending(tabId: string): boolean {
    const tab = this.findTab(tabId);
    return this.store.hasPendingForView(tabId, tab?.claudeSessionId ?? null);
  }

  /**
   * Queue `content` for the tab (the caller decided the tab cannot take a
   * normal send now). Returns at once, before any RPC, so the composer can
   * clear; the outcome arrives through the store. `null` for invalid text.
   */
  enqueue(
    tabId: string,
    content: string,
    options?: SendMessageOptions & { ownerToken?: string },
  ): QueuedFollowUpRef | null {
    const validation = this.validator.validate(content);
    if (!validation.valid) {
      this.logger.warn(LOG, 'invalid follow-up content', validation.reason);
      return null;
    }
    const sanitized = this.validator.sanitize(content);
    const sendOptions: SendMessageOptions = {
      ...(options?.origin && { origin: options.origin }),
      ...(options?.authoredText !== undefined && {
        authoredText: options.authoredText,
      }),
      ...(options?.files?.length ? { files: options.files } : {}),
      ...(options?.images?.length ? { images: options.images } : {}),
      ...(options?.effort !== undefined ? { effort: options.effort } : {}),
    };
    const ownerToken = options?.ownerToken;
    const tab = this.findTab(tabId);
    const retry = this.uncertainRetries.get(tabId);
    this.uncertainRetries.delete(tabId);
    const entry: QueuedFollowUpEntry = {
      clientMessageId:
        retry &&
        retry.sessionId === tab?.claudeSessionId &&
        retry.content === sanitized &&
        retry.origin === sendOptions.origin &&
        retry.authoredText === sendOptions.authoredText
          ? retry.clientMessageId
          : uuidv4(),
      tabId,
      sessionId: tab?.claudeSessionId ?? null,
      content: sanitized,
      ...(Object.keys(sendOptions).length > 0 ? { options: sendOptions } : {}),
      ...(ownerToken ? { ownerToken } : {}),
      isCommand: SLASH_COMMAND.test(sanitized.trim()),
      phase: 'held',
    };
    this.store.add(entry);
    this.pump(tabId);
    return {
      clientMessageId: entry.clientMessageId,
      tabId,
      sessionId: entry.sessionId,
    };
  }

  /** Apply one `chat:queued-message-state` push. It never releases anything. */
  handleStateEvent(payload: unknown): void {
    const event = parseQueuedMessageStateEvent(payload);
    if (!event) return;
    const advisory = this.budgetAdvisories.get(event.sessionId);
    if (
      advisory?.automatic &&
      advisory.clientMessageId === event.clientMessageId
    ) {
      this.adoptBudgetAdvisory(advisory, event.tabId);
      switch (event.state) {
        case 'queued':
          advisory.phase = 'queued';
          advisory.receiptMisses = 0;
          this.withdrawAfterSubmission(advisory);
          return;
        case 'delivered':
        case 'steered':
          this.settleBudgetAdvisory(advisory, 'delivered');
          return;
        case 'withdrawn':
          if (this.stoppingBudgetAdvisories.has(advisory)) {
            this.settleBudgetAdvisory(advisory, 'stopped');
            return;
          }
          if (advisory.withdrawal) {
            advisory.withdrawnDuringRequest = true;
            return;
          }
          this.settleBudgetAdvisory(advisory, 'withdrawn');
          return;
        case 'failed':
          this.settleBudgetAdvisory(advisory, 'failed');
          return;
      }
    }
    const entry = this.store.get(event.clientMessageId);
    if (!entry || entry.tabId !== event.tabId) return;
    if (entry.sessionId !== null && entry.sessionId !== event.sessionId) return;
    switch (event.state) {
      case 'queued':
        this.cancelReceiptCheck(entry.clientMessageId);
        if (entry.phase === 'submitting') {
          this.store.update(entry.clientMessageId, { phase: 'queued' });
        }
        return;
      case 'delivered':
      case 'steered':
        this.deliver(entry.clientMessageId, event.state);
        return;
      case 'withdrawn':
        this.cancelReceiptCheck(entry.clientMessageId);
        if (this.stopWithdrawals.has(event.sessionId)) {
          this.stopWithdrawals.get(event.sessionId)?.push({
            clientMessageId: entry.clientMessageId,
            content: entry.content,
            tabId: entry.tabId,
          });
        }
        // The caller that withdrew it (Withdraw or Stop) restores the text
        // from its own reply.
        this.store.settle(entry.clientMessageId, 'withdrawn');
        return;
      case 'failed':
        this.logger.warn(LOG, 'queued follow-up failed push', {
          errorCode: parseRpcUserErrorCode(event.errorCode),
          tabId: event.tabId,
          sessionId: event.sessionId,
          clientMessageId: event.clientMessageId,
        });
        this.fail(
          entry.clientMessageId,
          safeFailureReason(event.errorCode, false, false),
        );
        return;
    }
  }

  /** The ordered stream can confirm consumption before the queue receipt arrives. */
  handleConsumedPrompt(
    sessionId: string,
    clientMessageId: string,
    outcome: 'delivered' | 'steered',
    timestamp: number,
    payload?: {
      readonly steeredText?: string;
      readonly imageCount?: number;
      readonly attachmentNames?: readonly string[];
      readonly excludeTabIds?: ReadonlySet<string>;
    },
  ): void {
    if (outcome === 'steered' && payload?.steeredText !== undefined) {
      this.cancelReceiptCheck(clientMessageId);
      const entry = this.store.get(clientMessageId);
      const owned = entry?.sessionId === sessionId ? entry : undefined;
      if (owned) this.store.settle(clientMessageId, outcome);
      // `tabs()` has only the active workspace. The user can change it between
      // Send now and the boundary, and no later event adds the bubble.
      const owner = owned && this.findTab(owned.tabId);
      const bound = new Map(
        [
          ...this.tabManager.tabs(),
          ...this.tabManager.findBackgroundTabsBySessionId(sessionId),
          ...(owner ? [owner] : []),
        ].map((tab) => [tab.id, tab]),
      );
      for (const tab of bound.values()) {
        if (
          tab.claudeSessionId !== sessionId ||
          payload.excludeTabIds?.has(tab.id)
        )
          continue;
        if (tab.messages.some((message) => message.id === clientMessageId))
          continue;
        const local = owned?.tabId === tab.id ? owned : undefined;
        const message = createExecutionChatMessage({
          id: clientMessageId,
          role: 'user',
          rawContent: payload.steeredText,
          timestamp,
          sessionId,
          files:
            local?.options?.files ??
            (payload.attachmentNames
              ? [...payload.attachmentNames]
              : undefined),
          imageCount: local?.options?.images?.length ?? payload.imageCount,
        });
        this.tabManager.setMessages(tab.id, [...tab.messages, message]);
      }
      return;
    }
    const advisory = this.budgetAdvisories.get(sessionId);
    if (advisory?.automatic && advisory.clientMessageId === clientMessageId) {
      this.settleBudgetAdvisory(advisory, 'delivered', timestamp);
      return;
    }
    const entry = this.store.get(clientMessageId);
    if (entry?.sessionId === sessionId)
      this.deliver(clientMessageId, outcome, timestamp);
  }

  private reconcileAdvisory(
    sessionId: string,
    tabId: string,
    item: QueuedFollowUpSnapshot,
  ): void {
    // The backend filters list results by owning tab. Some snapshots also name it explicitly.
    const owner =
      'tabId' in item && typeof item.tabId === 'string'
        ? item.tabId
        : undefined;
    const current = this.budgetAdvisories.get(sessionId);
    if (current) {
      if (
        !current.automatic ||
        current.clientMessageId !== item.clientMessageId
      )
        return;
      if (owner) this.adoptBudgetAdvisory(current, owner);
      current.phase = 'queued';
      current.receiptMisses = 0;
      this.withdrawAfterSubmission(current);
      return;
    }
    const ref = {
      sessionId,
      tabId: owner ?? tabId,
      clientMessageId: item.clientMessageId,
    };
    const callbacks = this.restorerSlot.restore?.(ref) ?? null;
    if (!callbacks) return;
    this.budgetAdvisories.set(sessionId, {
      ...ref,
      ...callbacks,
      content: item.content,
      phase: 'queued',
      automatic: true,
      isBlocked: () => false,
    });
    this.scheduleAdvisoryCheck(ADVISORY_RECHECK_MS);
  }

  /** Add the backend's held items of a session view this renderer missed. */
  async reconcile(tabId: string, sessionId: string): Promise<void> {
    const session = SessionId.safeParse(sessionId);
    if (!session) return;
    const advisory = this.budgetAdvisories.get(sessionId);
    try {
      const result = await this.rpc.call('chat:queued-list', {
        sessionId: session,
        tabId,
      });
      if (!result.success || !result.data) return;
      // The view may have moved on during the await; the items stay keyed to
      // the captured tab and session either way.
      if (this.findTab(tabId)?.claudeSessionId !== sessionId) return;
      const snapshots = validSnapshots(result.data.items);
      const current = this.budgetAdvisories.get(sessionId);
      const snapshot = snapshots.find(isAutomaticAdvisorySnapshot);
      if (snapshot && (!advisory || current === advisory))
        this.reconcileAdvisory(sessionId, tabId, snapshot);
      const items = snapshots.filter(
        (item) =>
          !isAutomaticAdvisorySnapshot(item) &&
          item.clientMessageId !== advisory?.clientMessageId &&
          item.clientMessageId !== current?.clientMessageId,
      );
      this.store.reconcile(tabId, sessionId, items);
    } catch (error: unknown) {
      this.logger.warn(LOG, 'chat:queued-list failed', {
        errorName: error instanceof Error ? error.name : typeof error,
        tabId,
        sessionId,
      });
    }
  }

  /**
   * Withdraw one item. With `restore`, its text goes back to the composer
   * (the composer's Withdraw); the automatic hand-off's Cancel discards it.
   * False when it was already claimed by a turn or is mid-submission.
   */
  async withdraw(
    ref: QueuedFollowUpRef,
    options: { restore: boolean },
  ): Promise<boolean> {
    const entry = this.store.get(ref.clientMessageId);
    if (!entry || entry.phase === 'submitting') return false;
    if (entry.phase === 'held') {
      this.store.settle(entry.clientMessageId, 'withdrawn');
      if (options.restore) this.toComposer(entry.tabId, [entry.content]);
      this.pump(entry.tabId);
      return true;
    }
    const session = entry.sessionId && SessionId.safeParse(entry.sessionId);
    if (!session) return false;
    try {
      const result = await this.rpc.call('chat:queued-withdraw', {
        sessionId: session,
        tabId: entry.tabId,
        clientMessageId: entry.clientMessageId,
      });
      if (!result.success || result.data?.withdrawn !== true) return false;
      this.store.settle(entry.clientMessageId, 'withdrawn');
      if (options.restore) this.toComposer(entry.tabId, [entry.content]);
      this.pump(entry.tabId);
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn here; false keeps the
      // entry in the queue.
      this.logger.warn(LOG, 'chat:queued-withdraw failed', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return false;
    }
  }

  /** Send now is available for native-runtime steering and Claude interruption. */
  canSendNow(tabId: string): boolean {
    return !!this.findTab(tabId)?.claudeSessionId;
  }

  /**
   * A session on the Claude Agent SDK, whose "Send now" is interrupt-and-send.
   * Native runtimes (Codex, provider sessions) steer instead. The active
   * provider id for Claude is `anthropic` (API key) or `claude-cli` (CLI
   * login) (AuthStateService.activeProviderId); both resolve to the Claude SDK
   * like every other non-native id; the backend refuses an unsupported
   * session.
   */
  isClaudeSession(tabId: string): boolean {
    const tab = this.findTab(tabId);
    return (
      !!tab?.claudeSessionId &&
      providerRuntimeFor(
        tab.providerId ?? this.authState.activeProviderId(),
      ) === 'claude-sdk'
    );
  }

  /**
   * Codex steers immediately; Claude waits for the promoted turn's delivered
   * event. A refused action leaves the item queued with a short note.
   */
  async sendNow(ref: QueuedFollowUpRef): Promise<void> {
    const entry = this.store.get(ref.clientMessageId);
    const session = entry?.sessionId && SessionId.safeParse(entry.sessionId);
    if (!entry || entry.phase !== 'queued' || !session) return;
    // The tab moves to a new chat: the old session takes no prompt now.
    if (this.sender.isMovingToNewChat?.(entry.tabId))
      return this.noteFor(entry, NOTE.steerFailed);
    this.store.update(entry.clientMessageId, { note: undefined });
    try {
      const result = await this.rpc.call('chat:queued-steer', {
        sessionId: session,
        tabId: entry.tabId,
        clientMessageId: entry.clientMessageId,
      });
      const data = result.success ? result.data : undefined;
      if (!data) return this.noteFor(entry, NOTE.steerFailed);
      if (data.ok) {
        if (!data.mode) this.deliver(entry.clientMessageId, 'steered');
        return;
      }
      switch (data.code) {
        case 'TURN_CHANGED':
          return this.noteFor(entry, NOTE.turnChanged);
        case 'UNSUPPORTED':
          return this.noteFor(entry, NOTE.unsupported);
        case 'INTERRUPT_FAILED':
          return this.noteFor(entry, NOTE.steerFailed);
        case 'SESSION_ENDED':
          return this.noteFor(entry, NOTE.sessionEnded);
        case 'NOT_QUEUED':
          return; // already claimed or withdrawn; its push settles it
      }
    } catch (error: unknown) {
      this.logger.warn(LOG, 'chat:queued-steer failed', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      this.noteFor(entry, NOTE.steerFailed);
    }
  }

  /**
   * Stop, before `chat:abort`: take the tab's held items of the stopped
   * session so none of them starts a turn after the interrupt.
   */
  takeHeldForStop(tabId: string, sessionId: string): readonly string[] {
    const held = this.store
      .forView(tabId, sessionId)
      .filter((entry) => entry.phase === 'held');
    for (const entry of held)
      this.store.settle(entry.clientMessageId, 'withdrawn');
    return held.map((entry) => entry.content);
  }

  beginStop(sessionId: string): void {
    this.stopWithdrawals.set(sessionId, []);
    const advisory = this.budgetAdvisories.get(sessionId);
    if (!advisory?.automatic) return;
    if (advisory.phase === 'held') {
      this.settleBudgetAdvisory(advisory, 'stopped');
    } else {
      this.stoppingBudgetAdvisories.add(advisory);
    }
  }

  endStop(
    sessionId: string,
  ): readonly (QueuedFollowUpSnapshot & { tabId: string })[] {
    const withdrawn = this.stopWithdrawals.get(sessionId) ?? [];
    this.stopWithdrawals.delete(sessionId);
    const advisory = [...this.stoppingBudgetAdvisories].find(
      (entry) => entry.sessionId === sessionId,
    );
    // The caller restores the abort reply immediately after collecting pushes.
    if (advisory)
      queueMicrotask(() => this.stoppingBudgetAdvisories.delete(advisory));
    return withdrawn;
  }

  /**
   * Stop, after `chat:abort`: the items the backend confirmed withdrawn come
   * back first (they are older), then the held ones, all in FIFO order.
   */
  restoreAfterStop(
    tabId: string,
    withdrawn: unknown,
    heldTexts: readonly string[],
  ): void {
    const snapshots = validSnapshots(withdrawn)
      .filter(
        (snapshot): snapshot is QueuedFollowUpSnapshot & { tabId: string } =>
          typeof (snapshot as { tabId?: unknown }).tabId === 'string',
      )
      .filter((snapshot) => {
        const advisory = [
          ...this.stoppingBudgetAdvisories,
          ...this.budgetAdvisories.values(),
        ].find(
          (entry) =>
            entry.automatic &&
            entry.clientMessageId === snapshot.clientMessageId,
        );
        if (!advisory) return !isAutomaticAdvisorySnapshot(snapshot);
        this.settleBudgetAdvisory(advisory, 'stopped');
        return false;
      });
    for (const snapshot of snapshots) {
      this.store.settle(snapshot.clientMessageId, 'withdrawn');
    }
    for (const owner of new Set(snapshots.map((snapshot) => snapshot.tabId))) {
      this.toComposer(
        owner,
        snapshots
          .filter((snapshot) => snapshot.tabId === owner)
          .map((snapshot) => snapshot.content),
      );
    }
    this.toComposer(tabId, heldTexts);
  }

  /**
   * A failed turn (`chat:error`): nothing the renderer holds may start a turn
   * on its own afterwards. Held items become a composer draft.
   */
  draftHeld(tabId: string): void {
    const held = this.store.forTab(tabId).filter((e) => e.phase === 'held');
    for (const entry of held)
      this.store.settle(entry.clientMessageId, 'failed');
    this.toComposer(
      tabId,
      held.map((entry) => entry.content),
    );
  }

  /** Send the oldest held item of the tab when nothing blocks it. */
  private pump(tabId: string): void {
    if (this.sending.has(tabId)) return;
    const tab = this.findTab(tabId);
    if (!tab) return;
    const bound = tab.claudeSessionId;
    if (!bound) return; // a new session is still starting
    this.draftHeldOfOtherSessions(tab, bound);
    const entries = this.store.forTab(tabId);
    const index = entries.findIndex((e) => e.phase === 'held');
    if (index < 0) return;
    const entry = entries[index];
    if (this.sendLock.isHeld(tabId, entry.ownerToken)) return;
    if (entry.isCommand) {
      // Every older item must be settled and the turn over: the backend
      // runs a slash command only as a normal turn.
      if (index > 0 || !this.isIdle(tab)) return;
      if (HANDOFF_SLASH.test(entry.content.trim())) {
        if (!this.heldHandoffTabs.has(tabId))
          void this.checkHeldHandoff(entry, bound);
      } else {
        void this.sendCommand(entry, bound);
      }
      return;
    }
    if (entries.slice(0, index).some((e) => e.phase === 'submitting')) return;
    void this.submit(entry, bound);
  }

  private async checkHeldHandoff(
    entry: QueuedFollowUpEntry,
    sessionId: SessionId,
  ): Promise<void> {
    const { tabId, clientMessageId } = entry;
    if (!this.observedHandoffs.has(clientMessageId)) {
      this.observedHandoffs.add(clientMessageId);
      this.store.onSettled(clientMessageId, () => {
        this.observedHandoffs.delete(clientMessageId);
        this.heldHandoffTabs.delete(tabId);
        this.workSince.delete(`handoff:${clientMessageId}`);
      });
    }
    this.heldHandoffTabs.add(tabId);
    this.sending.add(tabId);
    const status = await this.readHandoffWork(tabId, sessionId);
    this.sending.delete(tabId);
    const tab = this.findTab(tabId);
    const head = this.store.forTab(tabId)[0];
    if (
      this.destroyed ||
      tab?.claudeSessionId !== sessionId ||
      head?.clientMessageId !== clientMessageId ||
      head.phase !== 'held'
    ) {
      this.heldHandoffTabs.delete(tabId);
      if (!this.destroyed) this.pump(tabId);
      return;
    }
    if (
      status.state === 'quiet' &&
      this.isIdle(tab) &&
      !this.sendLock.isHeld(tabId, entry.ownerToken)
    ) {
      this.heldHandoffTabs.delete(tabId);
      this.workSince.delete(`handoff:${clientMessageId}`);
      void this.sendCommand(entry, sessionId);
      return;
    }
    this.noteFor(
      entry,
      this.advisoryWaitText(
        `handoff:${clientMessageId}`,
        status,
        'Withdraw the command',
      ),
    );
    this.heldHandoffTabs.add(tabId);
    this.scheduleAdvisoryCheck(this.advisoryDelay);
  }

  /** Held items captured for an earlier session of the tab are never sent there. */
  private draftHeldOfOtherSessions(tab: TabState, bound: string): void {
    const stale = this.store
      .forTab(tab.id)
      .filter(
        (e) =>
          e.phase === 'held' && e.sessionId !== null && e.sessionId !== bound,
      );
    for (const entry of stale)
      this.store.settle(entry.clientMessageId, 'failed');
    this.toComposer(
      tab.id,
      stale.map((entry) => entry.content),
    );
  }

  private async submit(
    entry: QueuedFollowUpEntry,
    sessionId: SessionId,
  ): Promise<void> {
    const { tabId, clientMessageId } = entry;
    this.sending.add(tabId);
    this.store.update(clientMessageId, { phase: 'submitting', sessionId });
    let outcome: 'queued' | 'admitted' | 'failed' = 'failed';
    let startedTurn = false;
    let reason = UNKNOWN_FAILURE;
    let uncertain = false;
    try {
      const result = await this.sender.submitQueuedFollowUp({
        content: entry.content,
        sessionId,
        tabId,
        clientMessageId,
        options: entry.options,
      });
      const data = result.data;
      if (
        result.success &&
        data?.success !== false &&
        data?.cancelled !== true
      ) {
        outcome = data?.queueState === 'queued' ? 'queued' : 'admitted';
        startedTurn = data?.enqueued === true && data.settled !== true;
      } else {
        const rawError = data?.error ?? result.error;
        const errorCode = data?.errorCode ?? result.errorCode;
        const timedOut =
          errorCode === 'SEND_TIMEOUT' ||
          (typeof rawError === 'string' && rawError.startsWith('RPC timeout:'));
        uncertain = timedOut;
        reason = safeFailureReason(
          errorCode,
          data?.cancelled === true,
          timedOut,
        );
        if (rawError === CARRY_OVER_BUSY_TEXT) reason = NEW_CHAT_FAILURE;
        const refusedCode = parseRpcUserErrorCode(errorCode);
        // The host log keeps only the console text, so the fields go in it too.
        this.logger.warn(
          LOG,
          `queued chat:continue refused errorCode=${refusedCode ?? 'none'} tabId=${tabId} sessionId=${sessionId}`,
          { errorCode: refusedCode, tabId, sessionId, clientMessageId },
        );
      }
    } catch (error: unknown) {
      uncertain = true;
      reason = safeFailureReason(
        undefined,
        false,
        error instanceof Error && /timeout/i.test(error.message),
      );
      this.logger.warn(LOG, 'queued chat:continue failed', {
        errorName: error instanceof Error ? error.name : typeof error,
        tabId,
        sessionId,
        clientMessageId,
      });
    }
    if (outcome === 'failed' && uncertain && this.store.get(clientMessageId)) {
      const receipt = await this.lookupReceipt(
        sessionId,
        tabId,
        clientMessageId,
      );
      if (receipt?.state === 'queued') outcome = 'queued';
      if (receipt?.state === 'delivered' || receipt?.state === 'steered')
        outcome = 'admitted';
      if (receipt?.state === 'rejected') {
        uncertain = false;
        reason = safeFailureReason(receipt.errorCode, false, false);
      }
    }
    // A push may have settled it while the RPC was in flight.
    const current = this.store.get(clientMessageId);
    if (current) {
      if (outcome === 'queued') {
        if (current.phase === 'submitting') {
          this.store.update(clientMessageId, { phase: 'queued' });
        }
      } else if (outcome === 'admitted') {
        // The session was idle, so the message started a turn at once. Status
        // only: the turn's own turn_state (or its hidden status copy) ends it.
        if (startedTurn && this.findTab(tabId)?.claudeSessionId === sessionId) {
          this.tabManager.markStreaming(tabId);
        }
        this.deliver(clientMessageId, 'delivered');
      } else if (current.phase === 'submitting') {
        if (uncertain) {
          this.scheduleReceiptRecheck(entry, sessionId);
        } else {
          this.fail(clientMessageId, reason);
        }
      }
    }
    this.sending.delete(tabId);
    this.pump(tabId);
  }

  private scheduleReceiptRecheck(
    entry: QueuedFollowUpEntry,
    sessionId: SessionId,
  ): void {
    const id = entry.clientMessageId;
    const check = this.receiptChecks.get(id) ?? {
      cancelled: false,
      attempt: 0,
    };
    if (check.cancelled || check.timer) return;
    const delay = RECEIPT_RECHECK_DELAYS_MS[check.attempt];
    if (delay === undefined) {
      void this.abandonUncertain(entry, sessionId, check);
      return;
    }
    this.receiptChecks.set(id, check);
    check.timer = setTimeout(() => {
      check.timer = undefined;
      check.attempt++;
      void this.recheckUncertain(entry, sessionId, check);
    }, delay);
  }

  private async abandonUncertain(
    entry: QueuedFollowUpEntry,
    sessionId: SessionId,
    check: ReceiptCheck,
  ): Promise<void> {
    const { clientMessageId, tabId } = entry;
    const receipt = await this.lookupReceipt(
      sessionId,
      tabId,
      clientMessageId,
      true,
    );
    if (
      check.cancelled ||
      this.store.get(clientMessageId)?.phase !== 'submitting'
    )
      return;
    if (receipt?.state === 'queued') {
      this.cancelReceiptCheck(clientMessageId);
      this.store.update(clientMessageId, { phase: 'queued' });
    } else if (receipt?.state === 'delivered' || receipt?.state === 'steered') {
      this.deliver(clientMessageId, receipt.state);
    } else if (receipt?.state === 'rejected') {
      this.fail(clientMessageId, 'it could not be confirmed');
    } else if (receipt?.state === 'pending' && receipt.committed) {
      check.committedMisses = 0;
      if (!check.committed) {
        check.committed = true;
        check.deadlineTimer = setTimeout(() => {
          check.deadlineTimer = undefined;
          if (
            !check.cancelled &&
            this.store.get(clientMessageId)?.phase === 'submitting'
          ) {
            this.actionBanner.showInfo(
              'Still confirming whether the queued message was sent.',
              tabId,
            );
          }
        }, COMMITTED_RECEIPT_DEADLINE_MS);
      }
      check.timer = setTimeout(() => {
        check.timer = undefined;
        void this.abandonUncertain(entry, sessionId, check);
      }, 30000);
    } else if (
      check.committed &&
      receipt !== null &&
      receipt.state === undefined &&
      this.countCommittedMiss(check)
    ) {
      // The backend no longer holds the committed receipt (expired or restarted), so stop polling.
      this.settleUnconfirmed(entry, sessionId);
    } else if (
      check.committed ||
      check.attempt <= RECEIPT_RECHECK_DELAYS_MS.length
    ) {
      check.attempt++;
      check.timer = setTimeout(() => {
        check.timer = undefined;
        void this.abandonUncertain(entry, sessionId, check);
      }, 30000);
    } else {
      this.settleUnconfirmed(entry, sessionId);
    }
  }

  /** Counts one missing committed receipt; true once the miss limit is reached. */
  private countCommittedMiss(check: ReceiptCheck): boolean {
    check.committedMisses = (check.committedMisses ?? 0) + 1;
    return check.committedMisses >= COMMITTED_MISS_LIMIT;
  }

  private settleUnconfirmed(
    entry: QueuedFollowUpEntry,
    sessionId: SessionId,
  ): void {
    const { tabId, clientMessageId } = entry;
    this.logger.warn(LOG, 'queued receipt could not be confirmed', {
      tabId,
      clientMessageId,
    });
    this.uncertainRetries.set(tabId, {
      origin: entry.options?.origin,
      authoredText: entry.options?.authoredText,
      sessionId,
      content: entry.content,
      clientMessageId,
    });
    this.fail(clientMessageId, undefined, UNCONFIRMED_SEND_MESSAGE);
  }

  private async recheckUncertain(
    entry: QueuedFollowUpEntry,
    sessionId: SessionId,
    check: { cancelled: boolean; attempt: number },
  ): Promise<void> {
    const { clientMessageId, tabId } = entry;
    if (
      check.cancelled ||
      this.store.get(clientMessageId)?.phase !== 'submitting'
    )
      return;
    const receipt = await this.lookupReceipt(sessionId, tabId, clientMessageId);
    if (
      check.cancelled ||
      this.store.get(clientMessageId)?.phase !== 'submitting'
    )
      return;
    if (receipt?.state === 'queued') {
      this.cancelReceiptCheck(clientMessageId);
      this.store.update(clientMessageId, { phase: 'queued' });
    } else if (receipt?.state === 'delivered' || receipt?.state === 'steered')
      this.deliver(clientMessageId, receipt.state);
    else if (receipt?.state === 'rejected') {
      this.fail(
        clientMessageId,
        safeFailureReason(receipt.errorCode, false, false),
      );
    } else this.scheduleReceiptRecheck(entry, sessionId);
  }

  private async lookupReceipt(
    sessionId: SessionId,
    tabId: string,
    clientMessageId: string,
    abandonPending = false,
  ): Promise<{
    state:
      'queued' | 'delivered' | 'steered' | 'pending' | 'rejected' | undefined;
    errorCode?: unknown;
    committed?: boolean;
  } | null> {
    try {
      const result = await this.rpc.call('chat:queued-list', {
        sessionId,
        tabId,
        clientMessageId,
        ...(abandonPending ? { abandonPending: true } : {}),
      });
      if (!result.success || !result.data) return null;
      if (
        result.data.items.some(
          (item) => item.clientMessageId === clientMessageId,
        )
      )
        return { state: 'queued' };
      return {
        state: result.data.receipt,
        errorCode: result.data.receiptErrorCode,
        committed: result.data.receiptCommitted,
      };
    } catch (error: unknown) {
      // degradation-audit: reported — the lookup failure is logged and the caller treats null as an unknown receipt.
      this.logger.warn(LOG, 'queued receipt lookup failed', {
        errorName: error instanceof Error ? error.name : typeof error,
        tabId,
        sessionId,
        clientMessageId,
      });
      return null;
    }
  }

  private cancelReceiptCheck(clientMessageId: string): void {
    const check = this.receiptChecks.get(clientMessageId);
    if (!check) return;
    check.cancelled = true;
    if (check.timer) clearTimeout(check.timer);
    if (check.deadlineTimer) clearTimeout(check.deadlineTimer);
    this.receiptChecks.delete(clientMessageId);
  }

  private cancelTabReceiptChecks(tabId: string): void {
    for (const entry of this.store.forTab(tabId))
      this.cancelReceiptCheck(entry.clientMessageId);
    this.uncertainRetries.delete(tabId);
  }

  private async sendCommand(
    entry: QueuedFollowUpEntry,
    sessionId: SessionId,
  ): Promise<void> {
    const { tabId, clientMessageId } = entry;
    this.sending.add(tabId);
    this.store.update(clientMessageId, { phase: 'submitting', sessionId });
    let outcome: SendOutcome | undefined;
    try {
      outcome = await this.sender.send(entry.content, {
        ...entry.options,
        tabId,
        ...(entry.ownerToken ? { ownerToken: entry.ownerToken } : {}),
      });
      if (
        isHandoffWorkBlocker(entry.content, outcome) &&
        this.store.get(clientMessageId)
      ) {
        this.heldHandoffTabs.add(tabId);
        this.store.update(clientMessageId, { phase: 'held' });
        this.advisoryDelay = ADVISORY_RECHECK_MS;
        this.scheduleAdvisoryCheck(this.advisoryDelay, true);
        return;
      }
    } catch (error: unknown) {
      this.logger.warn(LOG, 'held slash command send failed', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    } finally {
      this.sending.delete(tabId);
    }
    if (outcome?.success) {
      // The normal send path wrote its own bubble.
      this.store.settle(clientMessageId, 'delivered');
    } else if (outcome?.errorCode === SESSION_FOLDER_UNAVAILABLE_CODE) {
      // The sender withdraws the prompt when the folder is unavailable.
      this.fail(
        clientMessageId,
        FAILURE_REASON[SESSION_FOLDER_UNAVAILABLE_CODE],
      );
    } else if (outcome?.keepDraft) {
      if (
        outcome.error === CARRY_OVER_BUSY_TEXT ||
        (!outcome.error && !outcome.errorAlreadyShown)
      ) {
        this.fail(clientMessageId, NEW_CHAT_FAILURE);
      } else {
        this.fail(
          clientMessageId,
          undefined,
          `${outcome.error ?? 'A queued command was not sent.'} The command is back in the composer.`,
        );
      }
    } else if (this.store.settle(clientMessageId, 'failed')) {
      // The sender kept the prompt as the failed bubble; do not duplicate it.
      this.actionBanner.showError('A queued command was not sent.', tabId);
    }
    this.pump(tabId);
  }

  private deliver(
    clientMessageId: string,
    outcome: 'delivered' | 'steered',
    consumedAt?: number,
  ): void {
    this.cancelReceiptCheck(clientMessageId);
    const entry = this.store.settle(clientMessageId, outcome);
    if (entry) this.appendDeliveredBubble(entry, consumedAt);
  }

  private fail(
    clientMessageId: string,
    reason?: string,
    message?: string,
  ): void {
    this.cancelReceiptCheck(clientMessageId);
    const entry = this.store.settle(clientMessageId, 'failed');
    if (!entry) return;
    this.toComposer(entry.tabId, [entry.content]);
    this.actionBanner.showError(
      message ??
        (reason
          ? `A queued message was not sent (${reason}). It is back in the composer.`
          : 'A queued message was not sent. It is back in the composer.'),
      entry.tabId,
    );
  }

  /** The user bubble, once a turn took the item, on the tab still showing its session. */
  private appendDeliveredBubble(
    entry: Pick<
      QueuedFollowUpEntry,
      'tabId' | 'sessionId' | 'clientMessageId' | 'content' | 'options'
    >,
    consumedAt?: number,
  ): void {
    const tab = this.findTab(entry.tabId);
    if (!tab?.claudeSessionId || tab.claudeSessionId !== entry.sessionId)
      return;
    if (tab.messages.some((message) => message.id === entry.clientMessageId))
      return;
    const images = entry.options?.images;
    const message = createExecutionChatMessage({
      id: entry.clientMessageId,
      role: 'user',
      rawContent: entry.content,
      ...(consumedAt === undefined ? {} : { timestamp: consumedAt }),
      files: entry.options?.files,
      ...(images && images.length > 0 ? { imageCount: images.length } : {}),
      sessionId: tab.claudeSessionId,
    });
    this.tabManager.setMessages(tab.id, [...tab.messages, message]);
    if (consumedAt === undefined)
      this.streamingHandler.recordUserPromptBoundary(tab.id, message);
  }

  private adoptBudgetAdvisory(
    entry: PendingBudgetAdvisory,
    tabId: string,
  ): void {
    if (
      entry.tabId === tabId ||
      this.findTab(tabId)?.claudeSessionId !== entry.sessionId
    )
      return;
    entry.tabId = tabId;
    entry.onAdopted?.(tabId);
  }

  private stopUnboundAdvisory(entry: PendingBudgetAdvisory): void {
    // A revoked binding cannot be polled. Stop the claim even if the last
    // best-effort withdrawal fails, so reopening cannot trigger a second send.
    if (entry.phase !== 'held' && !entry.withdrawal)
      void this.requestAdvisoryWithdrawal(entry);
    this.settleBudgetAdvisory(entry, 'stopped');
  }

  private onTabClosed(event: ClosedTabEvent): void {
    for (const entry of this.budgetAdvisories.values()) {
      if (entry.automatic && entry.tabId === event.tabId)
        this.stopUnboundAdvisory(entry);
    }
    this.heldHandoffTabs.delete(event.tabId);
    this.cancelTabReceiptChecks(event.tabId);
    if (event.kind === 'reset') {
      // The tab survives as a fresh conversation: what it still held goes
      // back to its composer; items already in the backend stay with the old
      // session and drop out of this view.
      this.draftHeld(event.tabId);
      return;
    }
    this.store.removeTab(event.tabId);
    this.composerRestore.discard(event.tabId);
  }

  private forgetRemovedTabs(): void {
    const tabIds = new Set(this.store.entries().map((entry) => entry.tabId));
    for (const tabId of tabIds) {
      if (this.findTab(tabId)) continue;
      this.cancelTabReceiptChecks(tabId);
      this.store.removeTab(tabId);
      this.composerRestore.discard(tabId);
    }
  }

  private noteFor(entry: QueuedFollowUpEntry, note: string): void {
    if (this.store.get(entry.clientMessageId)) {
      this.store.update(entry.clientMessageId, { note });
    }
  }

  private toComposer(tabId: string, texts: readonly string[]): void {
    if (texts.length === 0 || !this.findTab(tabId)) return;
    this.composerRestore.restore(tabId, texts);
  }

  /**
   * Foreground idle check. A hidden tab gets only the status
   * of its terminal `turn_state` (no tree finalization), so its status alone
   * decides; a shown tab uses the dispatcher's full predicate.
   */
  private isIdle(tab: TabState): boolean {
    const hidden =
      this.viewport.tierFor(tab.id) === 'hidden' ||
      !this.tabManager.tabs().some((t) => t.id === tab.id);
    if (hidden) return tab.status !== 'streaming' && tab.status !== 'resuming';
    return !isTabBusyGenerating({
      status: tab.status,
      streamingState: tab.streamingState,
      isStreamingTab: this.tabManager.isTabStreaming(tab.id),
    });
  }

  private findTab(tabId: string): TabState | null {
    return this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab ?? null;
  }
}
