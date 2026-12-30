import { type DependencyContainer, inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { SDK_TOKENS, SessionActivityRegistry } from '@ptah-extension/agent-sdk';
import {
  PLATFORM_TOKENS,
  type IStateStorage,
} from '@ptah-extension/platform-core';
import {
  SessionId,
  type AIMessageOrigin,
  type IAgentAdapter,
  type ParentDeliveryView,
} from '@ptah-extension/shared';
import { ParentNoticeGate } from './parent-notice-gate';
import { CLI_AGENT_RUNTIME_TOKENS } from '../../di/tokens';
import type {
  IParentActivationHost,
  ParentActivationDeclineReason,
  ParentActivationResult,
} from './parent-activation-host.port';
import {
  ParentEnvelopeStoreService,
  type NewParentDeliveryEnvelope,
  type ParentAdmittedEnqueueResult,
  type ParentDeliveryEnvelope,
  type ParentEnqueueAdmission,
  type ParentEnqueueResult,
  type ParentMutationResult,
} from './parent-envelope-store.service';
import type { ParentCompletionOutboxEntry } from './parent-envelope.schema';
import {
  readCompleteHandoffRecords,
  savedOwnerTarget,
} from './saved-owner-target';
import { classifyParentSendFailure } from './parent-send-failure.classifier';
import { SessionChildRegistry } from '../../session-children/session-child.registry';
import type {
  HandoffAckRecord,
  SessionHandoffAckStore,
} from '../../session-children/session-handoff-ack.store';
import { latestDeliveryTarget } from '../../session-children/session-handoff-lineage';

/** A stored envelope, or a view-only `not-saved` delivery (with `removed` once saved). */
export type ParentDeliveryEvent =
  ParentDeliveryEnvelope | (ParentDeliveryView & { readonly removed?: true });
export interface ParentDeliveryEventSink {
  emit(envelope: ParentDeliveryEvent): void;
}
export type ParentRetryTickListener = () => void | Promise<void>;

const BACKOFF_MS = [5_000, 30_000, 120_000, 600_000] as const;
const PARENT_OFFLINE_RECHECK_MS = 30_000;
/** A child report whose binding never comes back is cancelled after this long. */
const BINDING_WAIT_MS = 24 * 60 * 60 * 1000;
/** A child report whose saved owner never comes back is cancelled this long after its creation. */
const RECORDED_OWNER_WAIT_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * `unknown`: the child is not in the in-memory registry (for example after a
 * host restart) and the row's saved owner proves no recipient. `lookup-failed`: the handoff
 * lineage could not be read, or the binding kept moving while it was read.
 * Neither proves a new owner.
 * `unverified`: the lineage read did not lead to the recipient, but it can be
 * partial (an unreadable shard drops its edges), so it does not prove a new owner.
 */
type SessionOwnerState =
  'matches' | 'changed' | 'unknown' | 'lookup-failed' | 'unverified';
/**
 * `reroute`: a committed handoff edge leads from the recipient into the owner's lineage, so the
 * owner is the recipient's successor and now holds the report's conversation. The report goes
 * to `reroute` instead of being lost.
 */
type SessionOwnerCheck = SessionOwnerState | { readonly reroute: string };

type SessionReportCancelReason =
  | 'owner-changed'
  | 'binding-unavailable'
  | 'parent-session-deleted'
  | 'parent-unavailable';

const HOLD_REASONS = {
  unknown: 'waiting-for-binding',
  'lookup-failed': 'owner-lookup-failed',
  unverified: 'owner-lineage-unverified',
} as const;

/** In-memory retry floor after a failed state write; `delayMs` grows through `BACKOFF_MS`. */
interface RetryFloor {
  readonly at: number;
  readonly delayMs: number;
}

type ActivationDeferralReason =
  | ParentActivationDeclineReason
  | 'no-activation-host'
  | 'activation-threw'
  | 'inactive-after-activation';

interface ActivationDeferral {
  readonly signature: string;
  readonly reason: ActivationDeferralReason;
  readonly retryAt?: number;
  readonly failedAttempts: number;
}

@injectable()
export class ParentDeliveryDrainerService {
  private readonly draining = new Map<string, Promise<void>>();
  private readonly dirty = new Set<string>();
  private readonly accepted = new Map<string, () => void>();
  private readonly retryTickListeners = new Set<ParentRetryTickListener>();
  /** View-only deliveries; bounded by the notifier's pending replay map. */
  private readonly unsaved = new Map<string, ParentDeliveryView>();
  /**
   * Claimed (`sending`) rows that were never dispatched and whose release write
   * failed, with the release reason. Drain passes and retry ticks retry the
   * release; such a row is never sent. Bounded by the store's rows (pruned there).
   */
  private readonly unsentClaims = new Map<string, string>();
  /** Rows whose last state write failed are not retried before this time. */
  private readonly retryNotBefore = new Map<string, RetryFloor>();
  private readonly activationDeferrals = new Map<string, ActivationDeferral>();
  private readonly activationActivity = new Set<string>();
  private readonly unregisterActivity?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private timerAt?: number;
  /** False only while the armed timer carries nothing but the offline poll. */
  private timerKeepAlive = true;
  private tickInFlight = false;
  private disposed = false;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(ParentEnvelopeStoreService)
    private readonly store: ParentEnvelopeStoreService,
    @inject(TOKENS.AGENT_ADAPTER, { isOptional: true })
    private readonly adapter: IAgentAdapter | null,
    @inject(SDK_TOKENS.SDK_SESSION_ACTIVITY_REGISTRY, { isOptional: true })
    activity: SessionActivityRegistry | null,
    @inject(CLI_AGENT_RUNTIME_TOKENS.PARENT_DELIVERY_EVENT_SINK, {
      isOptional: true,
    })
    private readonly sink: ParentDeliveryEventSink | null,
    /** Rechecks a child session's recorded owner before its queued report is sent. */
    @inject(SessionChildRegistry, { isOptional: true })
    private readonly sessionChildren: SessionChildRegistry | null = null,
    @inject(CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF_ACK_STORE, {
      isOptional: true,
    })
    private readonly handoffAcks: SessionHandoffAckStore | null = null,
    @inject(PLATFORM_TOKENS.DI_CONTAINER, { isOptional: true })
    private readonly owningContainer: DependencyContainer | null = null,
    @inject(ParentNoticeGate, { isOptional: true })
    private readonly noticeGate: ParentNoticeGate | null = null,
    @inject(PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE, { isOptional: true })
    private readonly workspaceStorage: IStateStorage | null = null,
  ) {
    this.unregisterActivity = activity?.register(({ sessionId }) => {
      if (
        this.activationDeferrals.has(sessionId) ||
        this.draining.has(sessionId)
      )
        this.activationActivity.add(sessionId);
      void this.drain(sessionId).catch((error: unknown) =>
        this.logCallbackError(error),
      );
    });
    void this.startupDrain();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.timerAt = undefined;
    this.retryTickListeners.clear();
    this.unsaved.clear();
    this.activationDeferrals.clear();
    this.activationActivity.clear();
    this.unregisterActivity?.();
  }

  /** Resolves once the saved receipts are loaded; rejects when the restore failed. */
  restored(): Promise<void> {
    return this.store.restore();
  }

  find(dedupeKey: string): ParentDeliveryEnvelope | undefined {
    return this.store.find(dedupeKey);
  }

  list(parentSessionId?: string): readonly ParentDeliveryEnvelope[] {
    return this.store.list(parentSessionId);
  }

  toView(envelope: ParentDeliveryEnvelope): ParentDeliveryView {
    return this.store.toView(envelope);
  }

  isParentFrozen(parentSessionId: string): boolean {
    return this.store.isParentFrozen(parentSessionId);
  }

  isCompletionSatisfied(
    parentSessionId: string,
    dedupeKey: string,
  ): Promise<boolean> {
    return this.store.isCompletionSatisfied(parentSessionId, dedupeKey);
  }

  backfillCompletionKeys(parentSessionId?: string): Promise<void> {
    return this.store.backfillCompletionKeys(parentSessionId);
  }

  listCompletionOutbox(
    parentSessionId?: string,
  ): Promise<readonly ParentCompletionOutboxEntry[]> {
    return this.store.listCompletionOutbox(parentSessionId);
  }

  async enqueue(
    envelope: NewParentDeliveryEnvelope,
    onAccepted?: () => void,
  ): Promise<ParentEnqueueResult> {
    const saved = await this.store.enqueue(envelope);
    if (!('refused' in saved)) this.accept(saved, onAccepted);
    else if (saved.refused === 'storage-unavailable') this.schedule(5_000);
    return saved;
  }

  /** `enqueue` with an owner check that the store runs inside its serialized write. */
  async enqueueAdmitted(
    envelope: NewParentDeliveryEnvelope,
    admit: ParentEnqueueAdmission,
    onAccepted?: () => void,
  ): Promise<ParentAdmittedEnqueueResult> {
    const saved = await this.store.enqueueAdmitted(envelope, admit);
    if (!('refused' in saved)) this.accept(saved, onAccepted);
    else if (saved.refused === 'storage-unavailable') this.schedule(5_000);
    return saved;
  }

  async cancel(id: string, reason?: string): Promise<ParentMutationResult> {
    const result = await this.store.cancel(id, reason);
    if (!('refused' in result)) this.emitSafely(result);
    return result;
  }

  async consumeCompletion(
    parentSessionId: string,
    dedupeKey: string,
  ): Promise<void> {
    await this.store.consumeCompletion(parentSessionId, dedupeKey);
  }

  async retry(
    id: string,
    options: { confirmDuplicateRisk?: boolean } = {},
  ): Promise<ParentMutationResult> {
    const result = await this.store.retry(id, options);
    if ('refused' in result) return result;
    this.activationDeferrals.delete(result.parentSessionId);
    this.activationActivity.delete(result.parentSessionId);
    this.emitSafely(result);
    void this.drain(result.parentSessionId).catch((error: unknown) =>
      this.logCallbackError(error),
    );
    return result;
  }

  publishUnsaved(view: ParentDeliveryView): void {
    this.unsaved.set(view.deliveryId, view);
    this.emitSafely(view);
  }

  clearUnsaved(deliveryId: string): void {
    const view = this.unsaved.get(deliveryId);
    if (!view) return;
    this.unsaved.delete(deliveryId);
    this.emitSafely({ ...view, removed: true });
  }

  onRetryTick(listener: ParentRetryTickListener): () => void {
    this.retryTickListeners.add(listener);
    return () => this.retryTickListeners.delete(listener);
  }

  scheduleRetry(delayMs: number = BACKOFF_MS[0]): void {
    this.schedule(delayMs);
  }

  drain(parentSessionId: string): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const existing = this.draining.get(parentSessionId);
    if (existing) {
      this.dirty.add(parentSessionId);
      return existing;
    }
    const task = Promise.resolve().then(async () => {
      try {
        do {
          this.dirty.delete(parentSessionId);
          await this.drainOnce(parentSessionId);
        } while (this.dirty.has(parentSessionId));
      } finally {
        if (
          (this.activationDeferrals.has(parentSessionId) ||
            this.activationActivity.has(parentSessionId)) &&
          !this.store
            .list(parentSessionId)
            .some((entry) => this.isPendingCompletion(entry))
        ) {
          this.activationDeferrals.delete(parentSessionId);
          this.activationActivity.delete(parentSessionId);
        }
        this.draining.delete(parentSessionId);
        if (this.dirty.delete(parentSessionId))
          await this.drain(parentSessionId);
      }
    });
    this.draining.set(parentSessionId, task);
    return task;
  }

  async resolveParentSessionId(
    tabId: string,
    sessionId: string,
  ): Promise<void> {
    await this.store.resolveParentSessionId(tabId, sessionId);
    await this.drain(sessionId);
  }

  /** A callback waits until its row is delivered, cancelled or gone, across retries. */
  private accept(saved: ParentDeliveryEnvelope, onAccepted?: () => void): void {
    for (const key of this.accepted.keys()) {
      const state = this.store.find(key)?.state;
      if (state === undefined || state === 'delivered' || state === 'cancelled')
        this.accepted.delete(key);
    }
    if (onAccepted && saved.state === 'pending')
      this.accepted.set(saved.dedupeKey, onAccepted);
    if (saved.state === 'pending') this.emitSafely(saved);
    void this.drain(saved.parentSessionId).catch((error: unknown) =>
      this.logCallbackError(error),
    );
  }

  private async startupDrain(): Promise<void> {
    try {
      await this.store.restore();
      if (this.disposed) return;
      const parents = new Set(
        this.store.list().map((entry) => entry.parentSessionId),
      );
      for (const parentSessionId of parents) await this.drain(parentSessionId);
      this.scheduleNext();
    } catch (error: unknown) {
      // Degradation: a failed restore is retried before any adapter call.
      this.logger.error(
        '[ParentDeliveryDrainer] Startup restore failed',
        this.error(error),
      );
      this.schedule(5_000);
    }
  }

  private async drainOnce(parentSessionId: string): Promise<void> {
    await this.store.restore();
    await this.releaseUnsentClaims();
    if (this.disposed || this.store.isParentFrozen(parentSessionId)) return;
    const id = SessionId.safeParse(parentSessionId);
    if (!id || !this.adapter?.isSessionActive(id)) {
      await this.moveToProvedOwner(parentSessionId);
      if (this.disposed) return;
    }
    if (!id) {
      // Polling cannot resolve an id that is not a session id: no recheck.
      await this.waitForParent(parentSessionId, false);
      return;
    }
    if (!this.adapter?.isSessionActive(id)) {
      const activated = await this.activateParent(id);
      if (this.disposed || this.store.isParentFrozen(parentSessionId)) return;
      if (!activated) {
        await this.expireRecordedOwnerReports(id);
        await this.waitForParent(parentSessionId, true);
        return;
      }
    }
    this.activationDeferrals.delete(parentSessionId);
    this.activationActivity.delete(parentSessionId);
    if (!this.adapter) return;
    for (const pending of this.store
      .list(parentSessionId)
      .filter(
        (entry) =>
          entry.state === 'pending' || entry.state === 'blocked-retryable',
      )) {
      if (this.disposed || this.store.isParentFrozen(parentSessionId)) return;
      if (this.unsentClaims.has(pending.id)) continue;
      const due = Math.max(
        pending.nextRetryAt ?? 0,
        this.retryNotBefore.get(pending.id)?.at ?? 0,
      );
      if (due > Date.now()) {
        this.schedule(due - Date.now());
        continue;
      }
      if (!this.adapter.isSessionActive(id)) {
        await this.waitForParent(parentSessionId, true);
        return;
      }
      if (pending.originKind === 'session') {
        const owner = await this.sessionOwner(pending);
        if (owner !== 'matches') {
          await this.holdSessionReport(pending, owner, false);
          continue;
        }
      }
      // Taken before the claim write and the body read, so a reparent during either is seen.
      const ownersBefore =
        pending.originKind === 'session'
          ? this.ownersSignature(pending)
          : undefined;
      let sending: ParentDeliveryEnvelope | undefined;
      try {
        sending = await this.store.markSending(pending.id);
      } catch (error: unknown) {
        this.logger.error(
          '[ParentDeliveryDrainer] Could not persist sending state',
          this.error(error),
        );
        this.holdAfterWriteFailure(pending.id);
        this.schedule(this.backoff(pending.attempts));
        break;
      }
      // The entry changed state after the snapshot (for example, it was cancelled).
      if (!sending) continue;
      this.emitSafely(sending);
      const body = await this.store.getBody(sending.id);
      if (body === undefined) {
        const unknown = await this.store.markOutcomeUnknown(
          sending.id,
          'body-unavailable',
        );
        if (unknown) this.emitSafely(unknown);
        break;
      }
      // The owner can change while the claim and the body read wait on storage.
      if (sending.originKind === 'session') {
        const owner = await this.sessionOwner(sending);
        if (owner !== 'matches') {
          await this.holdSessionReport(pending, owner, true);
          continue;
        }
      }
      // The durable dispatch mark comes first: after it a restart cannot tell whether the parent
      // got the message, and before it a restart releases the claim safely.
      try {
        if (!(await this.store.markDispatching(sending.id, sending.attemptId)))
          continue;
      } catch (error: unknown) {
        // Degradation: nothing was sent; the claim is released and retried.
        this.logger.error(
          '[ParentDeliveryDrainer] Could not persist dispatch state',
          this.error(error),
        );
        await this.releaseClaim(
          sending.id,
          'dispatch-mark-failed',
          BACKOFF_MS[0],
        );
        continue;
      }
      if (sending.originKind === 'session') {
        // The lookup and the mark awaited: a cancel, a recipient rewrite or a reparent can have
        // landed. Check the claim and the owner binding now; no await may follow before the send.
        const current = this.store.findById(sending.id);
        if (
          !current ||
          current.state !== 'sending' ||
          current.attemptId !== sending.attemptId
        )
          continue;
        if (current.parentSessionId !== parentSessionId) {
          await this.releaseClaim(
            sending.id,
            'recipient-changed',
            BACKOFF_MS[0],
          );
          continue;
        }
        if (this.ownersSignature(current) !== ownersBefore) {
          await this.releaseClaim(
            sending.id,
            'owner-changed-during-claim',
            BACKOFF_MS[0],
          );
          continue;
        }
      }
      if (this.unsentClaims.has(sending.id)) continue;
      const origin: AIMessageOrigin = {
        kind: 'peer',
        from:
          sending.originKind === 'session'
            ? `ptah-session:${sending.agentId}`
            : `ptah-agent:${sending.agentId}`,
        name: sending.originName,
      };
      try {
        if (this.noticeGate) {
          await this.noticeGate.send(this.adapter, id, {
            id: sending.id,
            text: body,
            label: sending.originName ?? sending.agentId,
            origin,
            clientMessageId: sending.id,
          });
        } else {
          await this.adapter.sendMessageToSession(id, body, {
            clientMessageId: sending.id,
            origin,
          });
        }
      } catch (error: unknown) {
        await this.recordSendFailure(sending, error);
        break;
      }
      await this.recordDelivered(sending);
    }
  }

  private isPendingCompletion(entry: ParentDeliveryEnvelope): boolean {
    return (
      entry.kind === 'completion' &&
      (entry.state === 'pending' || entry.state === 'blocked-retryable')
    );
  }

  private async activateParent(parentSessionId: SessionId): Promise<boolean> {
    const deliveryIds = this.store
      .list(parentSessionId)
      .filter(
        (entry) =>
          this.isPendingCompletion(entry) &&
          !this.unsentClaims.has(entry.id) &&
          Math.max(
            entry.nextRetryAt ?? 0,
            this.retryNotBefore.get(entry.id)?.at ?? 0,
          ) <= Date.now(),
      )
      .map((entry) => entry.id);
    const [deliveryId] = deliveryIds;
    if (deliveryId === undefined) return false;
    const signature = JSON.stringify([...deliveryIds].sort());
    const previous = this.activationDeferrals.get(parentSessionId);
    if (previous?.retryAt !== undefined && previous.retryAt > Date.now()) {
      this.schedule(previous.retryAt - Date.now(), { keepAlive: false });
      return false;
    }
    if (
      previous?.signature === signature &&
      !this.activationActivity.has(parentSessionId) &&
      previous.retryAt === undefined
    )
      return false;
    this.activationActivity.delete(parentSessionId);

    let reason: ActivationDeferralReason = 'no-activation-host';
    let detail: string | undefined;
    let result: ParentActivationResult | undefined;
    try {
      // Resolve on demand because the host can depend on the drainer.
      const token = CLI_AGENT_RUNTIME_TOKENS.PARENT_ACTIVATION_HOST;
      // A late lane or session completion must never resume a stopped session child.
      // Reading the live registry leaves no tombstone to evict.
      if (
        this.sessionChildren?.get(parentSessionId)?.terminalStatus === 'stopped'
      ) {
        result = { activated: false, reason: 'stopped' };
      } else if (this.owningContainer?.isRegistered(token, true)) {
        result = await this.owningContainer
          .resolve<IParentActivationHost>(token)
          .activateParentForDelivery({ parentSessionId, deliveryId });
      }
    } catch (error: unknown) {
      reason = 'activation-threw';
      detail = this.reason(error);
    }
    if (this.disposed || this.store.isParentFrozen(parentSessionId))
      return false;
    if (result?.activated && this.adapter?.isSessionActive(parentSessionId))
      return true;
    if (result?.activated) reason = 'inactive-after-activation';
    else if (result) ({ reason, detail } = result);
    if (previous?.signature !== signature || previous.reason !== reason) {
      this.logger.info('[ParentDeliveryDrainer] Completion deferred', {
        parentSessionId,
        deliveryIds,
        reason,
        detail,
      });
    }
    const retryable =
      reason === 'user-active' ||
      reason === 'resume-failed' ||
      reason === 'inactive-after-activation' ||
      reason === 'activation-threw';
    const failedAttempts = retryable
      ? Math.min((previous?.failedAttempts ?? 0) + 1, BACKOFF_MS.length)
      : 0;
    const delay = this.backoff(failedAttempts);
    this.activationDeferrals.set(parentSessionId, {
      signature,
      reason,
      failedAttempts,
      retryAt: retryable ? Date.now() + delay : undefined,
    });
    if (retryable) this.schedule(delay, { keepAlive: false });
    return false;
  }

  /**
   * Whether a queued child-session report may still go to its envelope parent.
   * The registry binding is read again after the async lineage read; if it
   * moved, the check runs once more, then reports `lookup-failed`.
   * A child without a live record is checked by `savedSessionOwner`.
   */
  private async sessionOwner(
    envelope: ParentDeliveryEnvelope,
    retried = false,
  ): Promise<SessionOwnerCheck> {
    const recorded = this.liveOwners(envelope.agentId);
    if (!recorded) return this.savedSessionOwner(envelope);
    if (recorded.includes(envelope.parentSessionId)) return 'matches';
    // Every recorded id is an owner alias: the router may have chosen the
    // successor from the SDK id, so lineage is followed from each of them.
    const owners = recorded.filter((value) => SessionId.safeParse(value));
    if (owners.length === 0 || !this.handoffAcks) return 'changed';
    let forwardedTargets: string[];
    let recipientForwarded: string;
    try {
      const records = await this.handoffAcks.records();
      forwardedTargets = owners.map((owner) =>
        latestDeliveryTarget(records, owner),
      );
      recipientForwarded = latestDeliveryTarget(
        records,
        envelope.parentSessionId,
      );
    } catch (error: unknown) {
      this.logger.error(
        '[ParentDeliveryDrainer] Handoff lineage read failed',
        this.error(error),
      );
      return 'lookup-failed';
    }
    if (this.ownersSignature(envelope) !== recorded.join('\0'))
      return retried ? 'lookup-failed' : this.sessionOwner(envelope, true);
    if (forwardedTargets.includes(envelope.parentSessionId)) return 'matches';
    // A read can omit an unreadable shard's edges, so a missing edge proves nothing.
    // A committed edge out of the recipient into the owner's lineage is positive proof.
    return recipientForwarded !== envelope.parentSessionId &&
      forwardedTargets.includes(recipientForwarded)
      ? { reroute: recipientForwarded }
      : 'unverified';
  }

  /** The owner check of a report whose child has no live record. */
  private async savedSessionOwner(
    envelope: ParentDeliveryEnvelope,
  ): Promise<SessionOwnerCheck> {
    if (!envelope.sessionOwner) return 'unknown';
    let records: readonly HandoffAckRecord[] = [];
    try {
      if (this.handoffAcks) records = await this.handoffAcks.records();
      const storage = this.handoffStorage();
      if (storage) records = await readCompleteHandoffRecords(storage);
    } catch (error: unknown) {
      this.logger.error(
        '[ParentDeliveryDrainer] Handoff lineage read failed',
        this.error(error),
      );
      return 'lookup-failed';
    }
    // A live record that appeared during the read decides on the next pass.
    if (this.liveOwners(envelope.agentId)) return 'lookup-failed';
    const target = savedOwnerTarget(
      records,
      envelope.sessionOwner,
      this.store.isAcceptedHere(envelope.id),
    );
    if (!target) return 'unknown';
    return target === envelope.parentSessionId
      ? 'matches'
      : { reroute: target };
  }

  private handoffStorage(): IStateStorage | undefined {
    if (this.handoffAcks) {
      const storeStorage = Reflect.get(this.handoffAcks, 'storage') as
        IStateStorage | null | undefined;
      if (storeStorage) return storeStorage;
    }
    return this.workspaceStorage ?? undefined;
  }

  /** The recorded owner ids of the child as one value; it changes when a reparent lands. */
  private ownersSignature(
    envelope: ParentDeliveryEnvelope,
  ): string | undefined {
    return (
      this.liveOwners(envelope.agentId) ?? this.savedOwners(envelope)
    )?.join('\0');
  }

  private savedOwners(
    envelope: ParentDeliveryEnvelope,
  ): readonly string[] | undefined {
    const { tab, sdk } = envelope.sessionOwner ?? {};
    const owners = [tab, sdk].filter((value): value is string => !!value);
    return owners.length > 0 ? owners : undefined;
  }

  private unsentSessionReports(
    parentSessionId: string,
  ): readonly ParentDeliveryEnvelope[] {
    return this.store
      .list(parentSessionId)
      .filter(
        (entry) =>
          entry.originKind === 'session' &&
          (entry.state === 'pending' || entry.state === 'blocked-retryable') &&
          (this.retryNotBefore.get(entry.id)?.at ?? 0) <= Date.now(),
      );
  }

  /**
   * Moves the reports of an inactive recipient to the owner that is proved now,
   * so a closed predecessor does not keep them from its live successor. Every
   * other owner state waits: the check runs again before a send.
   */
  private async moveToProvedOwner(parentSessionId: string): Promise<void> {
    for (const entry of this.unsentSessionReports(parentSessionId)) {
      if (this.disposed) return;
      const owner = await this.sessionOwner(entry);
      if (owner === 'lookup-failed') return;
      if (typeof owner === 'object')
        await this.rerouteSessionReport(entry, owner.reroute, false);
    }
  }

  /** The end for a parent that no longer exists and left no delete record. */
  private async expireRecordedOwnerReports(
    parentSessionId: SessionId,
  ): Promise<void> {
    for (const entry of this.unsentSessionReports(parentSessionId)) {
      if (this.disposed) return;
      if (!entry.sessionOwner || this.liveOwners(entry.agentId)) continue;
      if (Date.now() - entry.createdAt <= RECORDED_OWNER_WAIT_MS) continue;
      const owner = await this.sessionOwner(entry);
      if (owner === 'lookup-failed') {
        await this.holdSessionReport(entry, owner, false);
        continue;
      }
      if (typeof owner === 'object') {
        await this.rerouteSessionReport(entry, owner.reroute, false);
        continue;
      }
      // The parent can come online during the lineage read; its own drain sends the report.
      if (owner === 'matches' && this.adapter?.isSessionActive(parentSessionId))
        return;
      await this.cancelStaleSessionReport(
        entry,
        owner === 'changed' ? 'owner-changed' : 'parent-unavailable',
        false,
      );
    }
  }

  private liveOwners(childSessionId: string): readonly string[] | undefined {
    const child = this.sessionChildren?.get(childSessionId);
    if (!child || child.childSessionId !== childSessionId) return undefined;
    return [child.parentSessionId, child.parentSdkSessionId]
      .map((value) => value?.trim())
      .filter((value): value is string => !!value);
  }

  /**
   * A report whose owner is not confirmed is never sent. `reroute` readdresses it to the owner;
   * `changed` cancels it;
   * `unknown`, `unverified` and `lookup-failed` keep the body and wait with
   * bounded backoff; `unknown` and `unverified` are cancelled after 24 hours,
   * but an `unknown` report with a saved owner after 30 days: it can still be proved.
   * Limitation: a restored binding does not wake the drainer; the next backoff
   * tick (at most 10 minutes) or parent activity picks the entry up.
   * `claimed`: the entry is already `sending`; `snapshot` is its state before the claim.
   */
  private async holdSessionReport(
    snapshot: ParentDeliveryEnvelope,
    owner: Exclude<SessionOwnerCheck, 'matches'>,
    claimed: boolean,
  ): Promise<void> {
    if (typeof owner === 'object') {
      await this.rerouteSessionReport(snapshot, owner.reroute, claimed);
      return;
    }
    if (owner === 'changed') {
      await this.cancelStaleSessionReport(snapshot, 'owner-changed', claimed);
      return;
    }
    // `unknown` with a saved owner means that the child has no live record.
    const waitMs =
      owner === 'unknown' && snapshot.sessionOwner
        ? RECORDED_OWNER_WAIT_MS
        : BINDING_WAIT_MS;
    if (owner !== 'lookup-failed' && Date.now() - snapshot.createdAt > waitMs) {
      await this.cancelStaleSessionReport(
        snapshot,
        owner === 'unknown' ? 'binding-unavailable' : 'owner-changed',
        claimed,
      );
      return;
    }
    const reason = HOLD_REASONS[owner];
    const delay = this.deferral(snapshot, reason);
    if (claimed) {
      if (await this.releaseClaim(snapshot.id, reason, delay))
        this.retryNotBefore.delete(snapshot.id);
      return;
    }
    try {
      const next = await this.store.markDeferred(snapshot.id, reason, delay);
      this.retryNotBefore.delete(snapshot.id);
      if (next) this.emitSafely(next);
      this.schedule(delay);
    } catch (error: unknown) {
      // Degradation: the entry keeps its body; the retry floor rechecks the owner later.
      this.logger.error(
        '[ParentDeliveryDrainer] Could not defer child report',
        this.error(error),
      );
      this.holdAfterWriteFailure(snapshot.id);
    }
  }

  /**
   * Moves a claimed, never-dispatched row back to `blocked-retryable`. A failed
   * write keeps it in `unsentClaims` so later passes retry it. `true` once the
   * release persisted or the row left `sending` another way.
   */
  private async releaseClaim(
    id: string,
    reason: string,
    delayMs: number,
  ): Promise<boolean> {
    try {
      const next = await this.store.markBlocked(id, reason, delayMs);
      this.unsentClaims.delete(id);
      if (next) this.emitSafely(next);
      this.schedule(delayMs);
      return true;
    } catch (error: unknown) {
      // Degradation: the row stays `sending` but is never sent; drain passes and retry ticks retry the release.
      this.logger.error(
        '[ParentDeliveryDrainer] Could not release claimed child report',
        this.error(error),
      );
      this.unsentClaims.set(id, reason);
      this.holdAfterWriteFailure(id);
      return false;
    }
  }

  private async releaseUnsentClaims(): Promise<void> {
    for (const [id, reason] of [...this.unsentClaims]) {
      if (this.disposed) return;
      const floor = this.retryNotBefore.get(id)?.at ?? 0;
      if (floor > Date.now()) {
        this.schedule(floor - Date.now());
        continue;
      }
      if (await this.releaseClaim(id, reason, BACKOFF_MS[0]))
        this.retryNotBefore.delete(id);
    }
  }

  /** Sets the next retry floor so a failing write never re-arms a zero-delay timer. */
  private holdAfterWriteFailure(id: string): void {
    const previous = this.retryNotBefore.get(id)?.delayMs ?? 0;
    const delayMs =
      BACKOFF_MS.find((delay) => delay > previous) ??
      BACKOFF_MS[BACKOFF_MS.length - 1];
    this.retryNotBefore.set(id, { at: Date.now() + delayMs, delayMs });
    this.schedule(delayMs);
  }

  /** Grows through `BACKOFF_MS` while the same reason repeats. */
  private deferral(entry: ParentDeliveryEnvelope, reason: string): number {
    const previous =
      entry.lastError === reason && entry.nextRetryAt !== undefined
        ? entry.nextRetryAt - entry.updatedAt
        : 0;
    return (
      BACKOFF_MS.find((delay) => delay > previous + 1_000) ??
      BACKOFF_MS[BACKOFF_MS.length - 1]
    );
  }

  /**
   * Readdresses an unsent report to its owner (a handoff successor, or the SDK session of the
   * owner tab) and drains it there.
   * A claimed row is released first. A failed write keeps the row and its retry floor.
   */
  private async rerouteSessionReport(
    envelope: ParentDeliveryEnvelope,
    target: string,
    claimed: boolean,
  ): Promise<void> {
    if (
      this.store.isParentFrozen(target) &&
      !this.liveOwners(envelope.agentId)
    ) {
      await this.cancelStaleSessionReport(
        envelope,
        'parent-session-deleted',
        claimed,
      );
      return;
    }
    this.logger.info(
      '[ParentDeliveryDrainer] Child session report readdressed to its owner',
      {
        parentSessionId: envelope.parentSessionId,
        targetSessionId: target,
        childSessionId: envelope.agentId,
      },
    );
    if (claimed && !(await this.releaseClaim(envelope.id, 'owner-rerouted', 0)))
      return;
    try {
      const next = await this.store.rerouteReport(envelope.id, target);
      if (!next) {
        // The target is frozen or the row left the unsent states. Hold it so a released claim
        // with a past retry time does not re-arm a zero-delay loop.
        this.holdAfterWriteFailure(envelope.id);
        return;
      }
      this.retryNotBefore.delete(envelope.id);
      this.emitSafely(next);
      void this.drain(target).catch((error: unknown) =>
        this.logCallbackError(error),
      );
    } catch (error: unknown) {
      // Degradation: the row keeps its body and old recipient; the retry floor checks the owner again.
      this.logger.error(
        '[ParentDeliveryDrainer] Could not reroute child report',
        this.error(error),
      );
      this.holdAfterWriteFailure(envelope.id);
    }
  }

  /** The cancelled entry stays in delivery status, so the undelivered outcome is not lost. */
  private async cancelStaleSessionReport(
    envelope: ParentDeliveryEnvelope,
    reason: SessionReportCancelReason,
    claimed: boolean,
  ): Promise<void> {
    this.logger.warn('[ParentDeliveryDrainer] Child session report cancelled', {
      parentSessionId: envelope.parentSessionId,
      childSessionId: envelope.agentId,
      reason,
    });
    let result: ParentMutationResult | undefined;
    try {
      result = await this.cancel(envelope.id, reason);
    } catch (error: unknown) {
      // Degradation: the body is kept; the retry floor rechecks the owner and cancels again.
      this.logger.error(
        '[ParentDeliveryDrainer] Could not cancel stale child report',
        this.error(error),
      );
    }
    if (
      result &&
      (!('refused' in result) || result.refused === 'storage-unavailable')
    ) {
      // Cancelled, or the row is gone (`storage-unavailable` means no such row).
      this.unsentClaims.delete(envelope.id);
      this.retryNotBefore.delete(envelope.id);
      return;
    }
    if (result) {
      this.logger.warn(
        '[ParentDeliveryDrainer] Stale child report cancel refused',
        {
          parentSessionId: envelope.parentSessionId,
          refused: result.refused,
        },
      );
    }
    // A claimed row left `sending` is never drained again, so release it for the retry.
    if (claimed || this.unsentClaims.has(envelope.id))
      await this.releaseClaim(envelope.id, reason, BACKOFF_MS[0]);
    this.holdAfterWriteFailure(envelope.id);
  }

  /** A failed `delivered` write stays `sending` on disk, which restore makes outcome-unknown. */
  private async recordDelivered(
    sending: ParentDeliveryEnvelope,
  ): Promise<void> {
    this.retryNotBefore.delete(sending.id);
    try {
      const delivered = await this.store.markDelivered(sending.dedupeKey);
      if (delivered) this.emitSafely(delivered);
    } catch (error: unknown) {
      this.logger.error(
        '[ParentDeliveryDrainer] Could not persist delivered state',
        this.error(error),
      );
    }
    try {
      this.accepted.get(sending.dedupeKey)?.();
    } catch (error: unknown) {
      this.logCallbackError(error);
    } finally {
      this.accepted.delete(sending.dedupeKey);
    }
  }

  private async recordSendFailure(
    sending: ParentDeliveryEnvelope,
    error: unknown,
  ): Promise<void> {
    const failure = classifyParentSendFailure(error);
    this.logger.warn('[ParentDeliveryDrainer] Parent send failed', {
      parentSessionId: sending.parentSessionId,
      kind: sending.kind,
      failure,
    });
    const next =
      failure === 'not-accepted'
        ? await this.store.markBlocked(
            sending.id,
            this.reason(error),
            this.backoff(sending.attempts),
          )
        : await this.store.markOutcomeUnknown(sending.id, this.reason(error));
    if (!next) return;
    this.emitSafely(next);
    if (next.nextRetryAt !== undefined)
      this.schedule(next.nextRetryAt - Date.now());
  }

  private async waitForParent(
    parentSessionId: string,
    recheck: boolean,
  ): Promise<void> {
    let marked = false;
    try {
      await this.store.markWaiting(parentSessionId);
      marked = true;
    } finally {
      // A failed offline write leaves the rows unmarked; recheck them anyway.
      if (
        recheck &&
        !this.disposed &&
        !this.store.isParentFrozen(parentSessionId) &&
        this.store
          .list(parentSessionId)
          .some(
            (entry) =>
              (entry.state === 'pending' ||
                entry.state === 'blocked-retryable') &&
              (!marked || entry.waitingReason === 'parent-offline'),
          )
      ) {
        // The poll alone must not keep a host process (CLI engine) alive.
        this.schedule(PARENT_OFFLINE_RECHECK_MS, { keepAlive: false });
      }
    }
  }

  /** The earliest due row; a retry floor after a failed write moves a row's due time later. */
  private scheduleNext(): void {
    const entries = this.store.list();
    if (this.activationDeferrals.size > 0) {
      const completionParents = new Set(
        entries
          .filter((entry) => this.isPendingCompletion(entry))
          .map((entry) => entry.parentSessionId),
      );
      for (const id of this.activationDeferrals.keys()) {
        if (!completionParents.has(id)) {
          this.activationDeferrals.delete(id);
          this.activationActivity.delete(id);
        }
      }
    }
    const live = new Set<string>(entries.map((entry) => entry.id));
    for (const id of [...this.unsentClaims.keys()])
      if (!live.has(id)) this.unsentClaims.delete(id);
    for (const id of [...this.retryNotBefore.keys()])
      if (!live.has(id)) this.retryNotBefore.delete(id);
    let next = Number.POSITIVE_INFINITY;
    for (const entry of entries) {
      const floor = this.retryNotBefore.get(entry.id)?.at;
      let due: number | undefined;
      if (entry.state === 'sending' && this.unsentClaims.has(entry.id))
        due = floor ?? Date.now();
      else if (
        (entry.state === 'pending' || entry.state === 'blocked-retryable') &&
        entry.waitingReason !== 'parent-offline' &&
        (entry.nextRetryAt !== undefined || floor !== undefined)
      )
        due = Math.max(entry.nextRetryAt ?? 0, floor ?? 0);
      if (due !== undefined) next = Math.min(next, due);
    }
    if (Number.isFinite(next)) this.schedule(Math.max(0, next - Date.now()));
  }

  private schedule(
    delayMs: number,
    options: { keepAlive?: boolean } = {},
  ): void {
    if (this.disposed) return;
    const due = Date.now() + Math.max(0, delayMs);
    if (this.timer && this.timerAt !== undefined && this.timerAt <= due) {
      // An earlier poll-only timer now also carries a send retry.
      if ((options.keepAlive ?? true) && !this.timerKeepAlive) {
        this.timerKeepAlive = true;
        this.timer.ref?.();
      }
      return;
    }
    // A replaced timer that held a send retry passes its keep-alive on.
    const keepAlive =
      (options.keepAlive ?? true) ||
      (this.timer !== undefined && this.timerKeepAlive);
    if (this.timer) clearTimeout(this.timer);
    this.timerAt = due;
    this.timerKeepAlive = keepAlive;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.timerAt = undefined;
        void this.retryTick().catch((error: unknown) =>
          this.logCallbackError(error),
        );
      },
      Math.max(0, delayMs),
    );
    if (!keepAlive) this.timer.unref?.();
  }

  private async retryTick(): Promise<void> {
    if (this.disposed) return;
    if (this.tickInFlight) {
      // A tick still waits on a send: start only idle parents' drains, so an
      // offline recheck runs and unsettled ticks cannot pile up.
      this.drainIdleParents();
      return;
    }
    this.tickInFlight = true;
    try {
      await this.store.restore();
      await this.releaseUnsentClaims();
      const parents = new Set(
        this.store.list().map((entry) => entry.parentSessionId),
      );
      // Concurrent: one parent's unsettled send must not hold another's drain.
      await Promise.all(
        [...parents].map((parentSessionId) => this.drain(parentSessionId)),
      );
      await this.store.backfillCompletionKeys();
      const listenersFailed = await this.runRetryTickListeners();
      this.scheduleNext();
      if (listenersFailed) this.schedule(BACKOFF_MS[0]);
    } catch (error: unknown) {
      // Degradation: restore and completion backfill retry on the same drainer timer.
      this.logger.error(
        '[ParentDeliveryDrainer] Retry tick failed',
        this.error(error),
      );
      this.schedule(5_000);
    } finally {
      this.tickInFlight = false;
    }
  }

  private drainIdleParents(): void {
    const parents = new Set(
      this.store.list().map((entry) => entry.parentSessionId),
    );
    for (const parentSessionId of parents) {
      if (this.draining.has(parentSessionId)) continue;
      void this.drain(parentSessionId).catch((error: unknown) =>
        this.logCallbackError(error),
      );
    }
  }

  /** A listener that throws still has work, so the same timer runs again. */
  private async runRetryTickListeners(): Promise<boolean> {
    let failed = false;
    for (const listener of [...this.retryTickListeners]) {
      try {
        await listener();
      } catch (error: unknown) {
        failed = true;
        this.logCallbackError(error);
      }
    }
    return failed;
  }

  private backoff(attempts: number): number {
    return BACKOFF_MS[
      Math.min(Math.max(0, attempts - 1), BACKOFF_MS.length - 1)
    ];
  }

  private emitSafely(envelope: ParentDeliveryEvent): void {
    try {
      this.sink?.emit(envelope);
    } catch (error: unknown) {
      this.logCallbackError(error);
    }
  }

  private reason(error: unknown): string {
    return error instanceof Error
      ? error.message.slice(0, 200)
      : 'delivery-failed';
  }

  private error(error: unknown): Error {
    return error instanceof Error
      ? error
      : new Error('Parent delivery operation failed');
  }

  private logCallbackError(error: unknown): void {
    this.logger.error(
      '[ParentDeliveryDrainer] Delivery callback failed',
      this.error(error),
    );
  }
}
