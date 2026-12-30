import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { inject, injectable } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type IStateStorage,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import type {
  LaneCompletionVerdict,
  LaneStopReason,
  ParentDeliveryState,
  ParentDeliveryView,
} from '@ptah-extension/shared';
import {
  PARENT_COMPLETION_KEYS_PREFIX,
  PARENT_COMPLETION_OUTBOX_PREFIX,
  PARENT_ENVELOPE_BODY_PREFIX,
  PARENT_ENVELOPE_INDEX_KEY,
  PARENT_TOMBSTONE_KEY,
  ParentCompletionKeySchema,
  ParentCompletionKeyShardSchema,
  ParentCompletionOutboxEntrySchema,
  ParentCompletionOutboxSchema,
  ParentEnvelopeBodySchema,
  ParentEnvelopeIndexSchema,
  ParentEnvelopeRecordSchema,
  ParentTombstoneIndexSchema,
  ParentTombstonePersistError,
  ParentTombstoneRecordSchema,
  type ParentCompletionKey,
  type ParentCompletionOutboxEntry,
  type ParentEnvelopeRecord,
  type ParentSessionOwner,
  type ParentTombstonePhase,
  type ParentTombstoneRecord,
} from './parent-envelope.schema';
import {
  mergeCompletionKeyShards,
  mergeOutboxShards,
} from './parent-shard-merge';

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PURGED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PENDING_REPORTS = 64;
const MAX_BODY_RECORDS = 1_024;
const MAX_TOMBSTONES = 512;

export interface ParentDeliveryEnvelope {
  readonly id: `lane-delivery:${string}`;
  readonly parentSessionId: string;
  readonly agentId: string;
  readonly kind: 'report' | 'completion';
  readonly dedupeKey: string;
  readonly body?: string;
  readonly preview?: string;
  readonly verdict?: LaneCompletionVerdict;
  readonly stopReason?: LaneStopReason;
  readonly originName?: string;
  /** `session` for a child chat session report; absent for a lane. */
  readonly originKind?: 'agent' | 'session';
  /** The verified owner of a child session report; absent on a lane and on an older row. */
  readonly sessionOwner?: ParentSessionOwner;
  readonly createdAt: number;
  readonly completedAt?: string;
  readonly updatedAt: number;
  readonly state: ParentDeliveryState;
  readonly attempts: number;
  readonly lastError?: string;
  readonly nextRetryAt?: number;
  readonly attemptId?: string;
  readonly everDispatched?: boolean;
  /** See the record schema: `false` while a claim has not reached the adapter call. */
  readonly dispatchStarted?: boolean;
  readonly bodyBytes: number;
  readonly deliveredAt?: number;
  readonly cancelledAt?: number;
  readonly waitingReason?: 'parent-offline';
  readonly removed?: true;
}

export type NewParentDeliveryEnvelope = Omit<
  ParentDeliveryEnvelope,
  | 'state'
  | 'attempts'
  | 'updatedAt'
  | 'bodyBytes'
  | 'body'
  | 'preview'
  | 'removed'
> & { readonly body: string };
export type ParentEnvelopeRefusal =
  'parent-inbox-full' | 'storage-unavailable' | 'parent-session-deleted';
export type ParentEnqueueResult =
  | ParentDeliveryEnvelope
  | {
      readonly refused: ParentEnvelopeRefusal;
    };
/**
 * Re-checked inside the store's serialization, before dedupe, so an owner change
 * between the caller's check and the write cannot queue a row for the old owner.
 * `existing` is the row already stored under the same dedupe key, if any.
 */
export type ParentEnqueueAdmission = (
  existing: ParentDeliveryEnvelope | undefined,
) => boolean;
export type ParentAdmittedEnqueueResult =
  | ParentEnqueueResult
  | {
      readonly refused: 'admission-refused';
    };
export type ParentMutationResult =
  | ParentDeliveryEnvelope
  | {
      readonly refused: ParentEnvelopeRefusal | 'confirmation-required';
    };

export interface ParentEnvelopeStore {
  enqueue(envelope: NewParentDeliveryEnvelope): Promise<ParentEnqueueResult>;
  pending(parentSessionId: string): readonly ParentDeliveryEnvelope[];
  find(dedupeKey: string): ParentDeliveryEnvelope | undefined;
  markDelivered(dedupeKey: string): Promise<ParentDeliveryEnvelope | undefined>;
  markFailed(
    dedupeKey: string,
    reason: string,
  ): Promise<ParentDeliveryEnvelope | undefined>;
}

/** Durable parent reports, completions, deletion tombstones and completion replay keys. */
@injectable()
export class ParentEnvelopeStoreService implements ParentEnvelopeStore {
  private readonly entries = new Map<string, ParentDeliveryEnvelope>();
  private readonly tombstones = new Map<string, ParentTombstoneRecord>();
  /** Rows with a saved owner accepted by this process, where the owner's tab id still proves it. */
  private readonly acceptedHere = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private restorePromise?: Promise<void>;
  private restored = false;
  readonly ready: Promise<void>;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(PLATFORM_TOKENS.STATE_STORAGE)
    private readonly storage: IStateStorage,
  ) {
    this.ready = this.restore();
    this.ready.catch((error: unknown) => {
      // Degradation: the store stays not-ready; enqueue refuses and the drainer timer retries.
      this.logger.error(
        '[ParentEnvelopeStore] Restore failed',
        this.error(error),
      );
    });
  }

  restore(): Promise<void> {
    if (this.restored) return Promise.resolve();
    if (!this.restorePromise) {
      this.restorePromise = this.performRestore().then(
        () => {
          this.restored = true;
        },
        (error: unknown) => {
          this.restorePromise = undefined;
          throw error;
        },
      );
    }
    return this.restorePromise;
  }

  find(dedupeKey: string): ParentDeliveryEnvelope | undefined {
    return this.entries.get(dedupeKey);
  }

  findById(id: string): ParentDeliveryEnvelope | undefined {
    return [...this.entries.values()].find((entry) => entry.id === id);
  }

  isAcceptedHere(id: string): boolean {
    return this.acceptedHere.has(id);
  }

  list(parentSessionId?: string): readonly ParentDeliveryEnvelope[] {
    return [...this.entries.values()]
      .filter(
        (entry) =>
          !parentSessionId || entry.parentSessionId === parentSessionId,
      )
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  pending(parentSessionId: string): readonly ParentDeliveryEnvelope[] {
    return this.list(parentSessionId).filter(
      (entry) => entry.state === 'pending',
    );
  }

  async getBody(id: string): Promise<string | undefined> {
    await this.restore();
    return this.serialize(async () => {
      await this.pruneSafelyLocked();
      const entry = this.findById(id);
      if (!entry || entry.bodyBytes === 0) return undefined;
      const parsed = ParentEnvelopeBodySchema.safeParse(
        this.storage.get<unknown>(`${PARENT_ENVELOPE_BODY_PREFIX}${id}`),
      );
      return parsed.success ? parsed.data.text : undefined;
    });
  }

  async enqueue(
    input: NewParentDeliveryEnvelope,
  ): Promise<ParentEnqueueResult> {
    const result = await this.enqueueWith(input, undefined);
    // Unreachable: only an `admit` callback can refuse admission.
    if ('refused' in result && result.refused === 'admission-refused')
      throw new Error('Parent envelope admission refused without a check');
    return result;
  }

  /** `enqueue` whose `admit` runs inside the serialized write, before the dedupe lookup. */
  enqueueAdmitted(
    input: NewParentDeliveryEnvelope,
    admit: ParentEnqueueAdmission,
  ): Promise<ParentAdmittedEnqueueResult> {
    return this.enqueueWith(input, admit);
  }

  private async enqueueWith(
    input: NewParentDeliveryEnvelope,
    admit: ParentEnqueueAdmission | undefined,
  ): Promise<ParentAdmittedEnqueueResult> {
    try {
      await this.restore();
    } catch (error: unknown) {
      // Degradation: an unrestored store refuses acceptance instead of creating memory-only work.
      this.logger.error(
        '[ParentEnvelopeStore] Restore unavailable',
        this.error(error),
      );
      return { refused: 'storage-unavailable' };
    }
    return this.serialize(async () => {
      await this.pruneSafelyLocked();
      if (this.isParentFrozen(input.parentSessionId))
        return { refused: 'parent-session-deleted' };
      const existing = this.entries.get(input.dedupeKey);
      if (admit && !admit(existing)) return { refused: 'admission-refused' };
      if (existing) {
        if (existing.kind === 'completion')
          await this.finalizeCompletionLocked(existing);
        return existing;
      }
      if (input.kind === 'report') {
        const pending = this.list(input.parentSessionId).filter(
          (entry) =>
            entry.kind === 'report' &&
            entry.state !== 'delivered' &&
            entry.state !== 'cancelled',
        );
        const bodyRecords = this.list().filter(
          (entry) => entry.bodyBytes > 0 && entry.state !== 'cancelled',
        );
        if (
          pending.length >= MAX_PENDING_REPORTS ||
          bodyRecords.length >= MAX_BODY_RECORDS
        )
          return { refused: 'parent-inbox-full' };
      }
      const now = Date.now();
      const record = this.toRecord({
        ...input,
        state: 'pending',
        attempts: 0,
        updatedAt: now,
        bodyBytes: Buffer.byteLength(input.body, 'utf8'),
      });
      const body = ParentEnvelopeBodySchema.safeParse(
        this.bodyDocument(record, input.body),
      );
      if (!body.success) {
        // Fail closed: restore would drop an invalid body, so nothing is written or indexed.
        this.logger.error(
          '[ParentEnvelopeStore] Envelope body rejected',
          body.error,
        );
        return { refused: 'storage-unavailable' };
      }
      try {
        await this.writeBodyLocked(record, input.body);
        this.entries.set(record.dedupeKey, record);
        await this.persistIndexLocked();
      } catch (error: unknown) {
        // Degradation: fail closed; a written body is an orphan that restore re-indexes.
        this.entries.delete(record.dedupeKey);
        this.logger.error(
          '[ParentEnvelopeStore] Envelope persist failed',
          this.error(error),
        );
        return { refused: 'storage-unavailable' };
      }
      if (record.sessionOwner) this.acceptedHere.add(record.id);
      const accepted: ParentDeliveryEnvelope = { ...record, body: input.body };
      if (record.kind === 'completion')
        await this.finalizeCompletionLocked(record);
      return accepted;
    });
  }

  /**
   * Starts a send attempt. Returns `undefined` when the entry is no longer
   * `pending` or `blocked-retryable` (for example, a cancel won the race
   * after the drainer took its snapshot), so the caller must skip it.
   */
  async markSending(id: string): Promise<ParentDeliveryEnvelope | undefined> {
    await this.restore();
    return this.serialize(async () => {
      const existing = this.requireById(id);
      if (this.isParentFrozen(existing.parentSessionId))
        throw new Error('parent-session-deleted');
      if (
        existing.state !== 'pending' &&
        existing.state !== 'blocked-retryable'
      )
        return undefined;
      return this.replaceLocked(existing, {
        state: 'sending',
        attempts: existing.attempts + 1,
        attemptId: randomUUID(),
        everDispatched: true,
        dispatchStarted: false,
        nextRetryAt: undefined,
        waitingReason: undefined,
      });
    });
  }

  /**
   * Durable mark, written before the adapter call: from here a restart cannot tell whether the
   * parent got the message. Applies only to the live claim `attemptId`; `undefined` otherwise.
   */
  async markDispatching(
    id: string,
    attemptId: string | undefined,
  ): Promise<ParentDeliveryEnvelope | undefined> {
    await this.restore();
    return this.serialize(async () => {
      const existing = this.findById(id);
      if (
        !existing ||
        existing.state !== 'sending' ||
        existing.attemptId !== attemptId
      )
        return undefined;
      if (existing.dispatchStarted === true) return existing;
      return this.replaceLocked(existing, { dispatchStarted: true });
    });
  }

  async markDelivered(
    dedupeKey: string,
  ): Promise<ParentDeliveryEnvelope | undefined> {
    await this.restore();
    return this.serialize(async () => {
      const existing = this.entries.get(dedupeKey);
      if (!existing) return undefined;
      // A cancel that landed while the send was in flight stays the final state: the person's
      // decision is not overwritten. The send did happen, so the row records that fact.
      if (existing.state === 'cancelled') {
        if (existing.deliveredAt !== undefined) return existing;
        return this.replaceLocked(existing, {
          deliveredAt: Date.now(),
          lastError: 'delivered-after-cancel',
        });
      }
      const delivered = await this.replaceLocked(existing, {
        state: 'delivered',
        deliveredAt: Date.now(),
        lastError: undefined,
        nextRetryAt: undefined,
        waitingReason: undefined,
      });
      if (delivered.kind === 'completion')
        await this.finalizeCompletionLocked(delivered);
      return delivered;
    });
  }

  async markFailed(
    dedupeKey: string,
    reason: string,
  ): Promise<ParentDeliveryEnvelope | undefined> {
    return this.markBlocked(dedupeKey, reason, 5_000);
  }

  async markBlocked(
    idOrKey: string,
    reason: string,
    delayMs: number,
  ): Promise<ParentDeliveryEnvelope | undefined> {
    await this.restore();
    return this.serialize(async () => {
      const existing = this.entries.get(idOrKey) ?? this.findById(idOrKey);
      // A send result applies only to an in-flight attempt; a concurrent cancel stays cancelled.
      if (!existing || existing.state !== 'sending') return undefined;
      return this.replaceLocked(existing, {
        state: 'blocked-retryable',
        lastError: reason,
        dispatchStarted: undefined,
        nextRetryAt: Date.now() + delayMs,
        waitingReason: undefined,
      });
    });
  }

  async markOutcomeUnknown(
    idOrKey: string,
    reason: string,
  ): Promise<ParentDeliveryEnvelope | undefined> {
    await this.restore();
    return this.serialize(async () => {
      const existing = this.entries.get(idOrKey) ?? this.findById(idOrKey);
      // A send result applies only to an in-flight attempt; a concurrent cancel stays cancelled.
      if (!existing || existing.state !== 'sending') return undefined;
      return this.replaceLocked(existing, {
        state: 'outcome-unknown',
        lastError: reason,
        nextRetryAt: undefined,
        waitingReason: undefined,
      });
    });
  }

  /**
   * Holds an unclaimed entry (`pending` or `blocked-retryable`) for `delayMs`
   * without a send attempt; the body is kept. Returns `undefined` when the
   * entry is gone or in another state.
   */
  async markDeferred(
    id: string,
    reason: string,
    delayMs: number,
  ): Promise<ParentDeliveryEnvelope | undefined> {
    await this.restore();
    return this.serialize(async () => {
      const existing = this.findById(id);
      if (
        !existing ||
        (existing.state !== 'pending' && existing.state !== 'blocked-retryable')
      )
        return undefined;
      const now = Date.now();
      return this.replaceLocked(
        existing,
        {
          state: 'blocked-retryable',
          lastError: reason,
          nextRetryAt: now + Math.max(0, delayMs),
          waitingReason: undefined,
        },
        now,
      );
    });
  }

  async markWaiting(parentSessionId: string): Promise<void> {
    await this.restore();
    return this.serialize(async () => {
      // The drainer schedules an activity recheck separately from send retries.
      for (const entry of this.list(parentSessionId)) {
        const waiting =
          entry.state === 'pending' &&
          entry.waitingReason === 'parent-offline' &&
          entry.nextRetryAt === undefined;
        if (
          !waiting &&
          (entry.state === 'blocked-retryable' || entry.state === 'pending')
        )
          await this.replaceLocked(entry, {
            state: 'pending',
            waitingReason: 'parent-offline',
            nextRetryAt: undefined,
          });
      }
    });
  }

  /** `reason`, when given, is kept as the entry's `lastError`. */
  async cancel(id: string, reason?: string): Promise<ParentMutationResult> {
    await this.restore();
    return this.serialize(async () => {
      const existing = this.findById(id);
      if (!existing) return { refused: 'storage-unavailable' };
      if (this.isParentFrozen(existing.parentSessionId))
        return { refused: 'parent-session-deleted' };
      if (existing.state === 'delivered' || existing.state === 'cancelled')
        return existing;
      return this.cancelLocked(existing, reason);
    });
  }

  async retry(
    id: string,
    options: { confirmDuplicateRisk?: boolean } = {},
  ): Promise<ParentMutationResult> {
    await this.restore();
    return this.serialize(async () => {
      const existing = this.findById(id);
      if (!existing) return { refused: 'storage-unavailable' };
      if (this.isParentFrozen(existing.parentSessionId))
        return { refused: 'parent-session-deleted' };
      if (
        existing.state === 'outcome-unknown' &&
        options.confirmDuplicateRisk !== true
      )
        return { refused: 'confirmation-required' };
      if (existing.state === 'delivered' || existing.state === 'cancelled')
        return existing;
      return this.replaceLocked(existing, {
        state: 'pending',
        nextRetryAt: undefined,
        lastError: undefined,
        waitingReason: undefined,
        dispatchStarted: undefined,
      });
    });
  }

  async resolveParentSessionId(
    tabId: string,
    sessionId: string,
  ): Promise<void> {
    await this.restore();
    return this.serialize(async () => {
      for (const entry of this.list(tabId)) {
        const owner = entry.sessionOwner;
        if (
          entry.state !== 'pending' &&
          !(owner && entry.state === 'blocked-retryable')
        )
          continue;
        const acceptedHere = this.isAcceptedHere(entry.id);
        // After a restart another conversation can open in the owner's tab: the row waits.
        if (owner && !owner.sdk && !acceptedHere) continue;
        // A known SDK id is the owner, whatever opens in its tab. The row must leave the tab:
        // a live child record also names the tab, so a row left there could go to that session.
        const target = owner?.sdk ?? sessionId;
        const body = ParentEnvelopeBodySchema.safeParse(
          this.storage.get<unknown>(
            `${PARENT_ENVELOPE_BODY_PREFIX}${entry.id}`,
          ),
        );
        if (body.success)
          await this.storage.update(
            `${PARENT_ENVELOPE_BODY_PREFIX}${entry.id}`,
            {
              ...body.data,
              parentSessionId: target,
            },
          );
        await this.replaceLocked(entry, {
          parentSessionId: target,
          // The owner tab has its SDK id only now; a known SDK id is never replaced.
          ...(acceptedHere && owner?.tab === tabId && !owner.sdk
            ? { sessionOwner: { ...owner, sdk: sessionId } }
            : {}),
        });
      }
      await this.moveParentShardLocked(
        PARENT_COMPLETION_OUTBOX_PREFIX,
        tabId,
        sessionId,
      );
      await this.moveParentShardLocked(
        PARENT_COMPLETION_KEYS_PREFIX,
        tabId,
        sessionId,
      );
    });
  }

  /**
   * Readdresses an unsent row to `parentSessionId` (a handoff reparented the child, so the
   * recipient's successor now owns it). Keeps the dedupe key, id and body; the row becomes
   * `pending` again. Returns `undefined` when the row is gone, was already sent or cancelled,
   * or either parent is frozen.
   */
  async rerouteReport(
    id: string,
    parentSessionId: string,
  ): Promise<ParentDeliveryEnvelope | undefined> {
    await this.restore();
    return this.serialize(async () => {
      const existing = this.findById(id);
      if (
        !existing ||
        (existing.state !== 'pending' && existing.state !== 'blocked-retryable')
      )
        return undefined;
      if (existing.parentSessionId === parentSessionId) return existing;
      if (
        this.isParentFrozen(existing.parentSessionId) ||
        this.isParentFrozen(parentSessionId)
      )
        return undefined;
      const bodyKey = `${PARENT_ENVELOPE_BODY_PREFIX}${existing.id}`;
      const body = ParentEnvelopeBodySchema.safeParse(
        this.storage.get<unknown>(bodyKey),
      );
      if (body.success)
        await this.storage.update(bodyKey, { ...body.data, parentSessionId });
      try {
        return await this.replaceLocked(existing, {
          parentSessionId,
          state: 'pending',
          nextRetryAt: undefined,
          lastError: undefined,
          waitingReason: undefined,
        });
      } catch (error: unknown) {
        // The index write failed: put the body back so it still names the recorded parent.
        if (body.success) {
          try {
            await this.storage.update(bodyKey, body.data);
          } catch (restoreError: unknown) {
            this.logger.error(
              '[ParentEnvelopeStore] Reroute body restore failed',
              this.error(restoreError),
            );
          }
        }
        throw error;
      }
    });
  }

  async putCompletionOutbox(entry: ParentCompletionOutboxEntry): Promise<void> {
    await this.restore();
    return this.serialize(async () => {
      const validated = ParentCompletionOutboxEntrySchema.parse(entry);
      const keys = await this.readCompletionKeysLocked(
        validated.parentSessionId,
      );
      if (keys.some((item) => item.dedupeKey === validated.dedupeKey)) return;
      const { entries, malformed } = this.readOutboxShardLocked(
        validated.parentSessionId,
      );
      const next = [
        ...entries.filter((item) => item.dedupeKey !== validated.dedupeKey),
        validated,
      ];
      await this.storage.update(this.outboxKey(validated.parentSessionId), {
        version: 1,
        entries: [...malformed, ...next],
      });
    });
  }

  async listCompletionOutbox(
    parentSessionId?: string,
  ): Promise<readonly ParentCompletionOutboxEntry[]> {
    await this.restore();
    if (parentSessionId) return this.readOutboxLocked(parentSessionId);
    const result: ParentCompletionOutboxEntry[] = [];
    for (const key of this.storage.keys()) {
      if (!key.startsWith(PARENT_COMPLETION_OUTBOX_PREFIX)) continue;
      result.push(
        ...(await this.readOutboxLocked(
          key.slice(PARENT_COMPLETION_OUTBOX_PREFIX.length),
        )),
      );
    }
    return result;
  }

  async removeCompletionOutbox(
    parentSessionId: string,
    dedupeKey: string,
  ): Promise<void> {
    await this.restore();
    return this.serialize(() =>
      this.removeCompletionOutboxLocked(parentSessionId, dedupeKey),
    );
  }

  async consumeCompletion(
    parentSessionId: string,
    dedupeKey: string,
  ): Promise<void> {
    await this.restore();
    await this.serialize(async () => {
      const keys = await this.readCompletionKeysLocked(parentSessionId);
      if (!keys.some((item) => item.dedupeKey === dedupeKey)) {
        const key = ParentCompletionKeySchema.parse({
          dedupeKey,
          state: 'cancelled',
          at: Date.now(),
        });
        try {
          await this.storage.update(this.completionKeysKey(parentSessionId), {
            version: 1,
            keys: [...keys, key],
          });
        } catch (error: unknown) {
          this.logger.error(
            '[ParentEnvelopeStore] Consumed completion key persist failed',
            this.error(error),
          );
          return;
        }
      }
      await this.removeCompletionOutboxLocked(parentSessionId, dedupeKey);
    });
  }

  async isCompletionSatisfied(
    parentSessionId: string,
    dedupeKey: string,
  ): Promise<boolean> {
    await this.restore();
    return this.serialize(async () => {
      const indexed = this.entries.get(dedupeKey);
      if (
        indexed?.kind === 'completion' &&
        indexed.parentSessionId === parentSessionId
      )
        return true;
      const keys = await this.readCompletionKeysLocked(parentSessionId);
      return keys.some((entry) => entry.dedupeKey === dedupeKey);
    });
  }

  async backfillCompletionKeys(parentSessionId?: string): Promise<void> {
    await this.restore();
    return this.serialize(async () => {
      await this.pruneSafelyLocked();
      for (const entry of this.list(parentSessionId)) {
        if (entry.kind !== 'completion') continue;
        try {
          await this.writeCompletionKeyLocked(entry);
          await this.removeCompletionOutboxLocked(
            entry.parentSessionId,
            entry.dedupeKey,
          );
          await this.pruneCompletionIndexLocked(entry);
        } catch (error: unknown) {
          // Degradation: the retained index and outbox replay the backfill on the next tick.
          this.logger.error(
            '[ParentEnvelopeStore] Completion key backfill failed',
            this.error(error),
          );
        }
      }
      await this.dropShardSatisfiedOutboxLocked(parentSessionId);
    });
  }

  async markIntent(sessionId: string): Promise<void> {
    await this.restoreForTombstone(sessionId, 'intent');
    return this.serialize(async () => {
      if (this.tombstones.has(sessionId)) return;
      this.pruneTombstonesLocked();
      while (this.tombstones.size >= MAX_TOMBSTONES) {
        const oldest = [...this.tombstones.values()]
          .filter((entry) => entry.phase === 'purged')
          .sort((a, b) => a.updatedAt - b.updatedAt)[0];
        if (!oldest)
          throw new ParentTombstonePersistError(
            sessionId,
            'intent',
            new Error('Tombstone capacity contains only pending purges.'),
          );
        this.tombstones.delete(oldest.sessionId);
      }
      const now = Date.now();
      const record: ParentTombstoneRecord = {
        sessionId,
        phase: 'intent',
        markedAt: now,
        updatedAt: now,
      };
      this.tombstones.set(sessionId, record);
      try {
        await this.persistTombstonesLocked();
      } catch (error: unknown) {
        this.tombstones.delete(sessionId);
        throw new ParentTombstonePersistError(sessionId, 'intent', error);
      }
    });
  }

  async markMetadataDeleted(sessionId: string): Promise<void> {
    await this.restoreForTombstone(sessionId, 'metadata-deleted');
    return this.serialize(async () => {
      const previous = this.tombstones.get(sessionId);
      const now = Date.now();
      this.tombstones.set(sessionId, {
        sessionId,
        phase: 'metadata-deleted',
        markedAt: previous?.markedAt ?? now,
        updatedAt: now,
      });
      try {
        await this.persistTombstonesLocked();
      } catch (error: unknown) {
        throw new ParentTombstonePersistError(
          sessionId,
          'metadata-deleted',
          error,
        );
      }
    });
  }

  async markPurged(sessionId: string): Promise<void> {
    await this.restoreForTombstone(sessionId, 'purged');
    return this.serialize(async () => {
      const previous = this.tombstones.get(sessionId);
      const now = Date.now();
      this.tombstones.set(sessionId, {
        sessionId,
        phase: 'purged',
        markedAt: previous?.markedAt ?? now,
        updatedAt: now,
        purgedAt: now,
      });
      try {
        await this.persistTombstonesLocked();
      } catch (error: unknown) {
        if (previous) this.tombstones.set(sessionId, previous);
        else this.tombstones.delete(sessionId);
        throw new ParentTombstonePersistError(sessionId, 'purged', error);
      }
    });
  }

  async clearTombstone(sessionId: string): Promise<void> {
    await this.restoreForTombstone(sessionId, 'cleared');
    return this.serialize(async () => {
      const previous = this.tombstones.get(sessionId);
      this.tombstones.delete(sessionId);
      try {
        await this.persistTombstonesLocked();
      } catch (error: unknown) {
        if (previous) this.tombstones.set(sessionId, previous);
        throw new ParentTombstonePersistError(sessionId, 'cleared', error);
      }
    });
  }

  tombstonePhase(sessionId: string): ParentTombstonePhase | undefined {
    return this.tombstones.get(sessionId)?.phase;
  }

  isParentFrozen(sessionId: string): boolean {
    return this.tombstones.has(sessionId);
  }

  listPendingPurges(): readonly ParentTombstoneRecord[] {
    return [...this.tombstones.values()].filter(
      (entry) => entry.phase !== 'purged',
    );
  }

  async purgeUndeliveredForParent(sessionId: string): Promise<number> {
    await this.restore();
    return this.serialize(async () => {
      if (this.tombstonePhase(sessionId) !== 'metadata-deleted') {
        this.logger.error(
          '[ParentEnvelopeStore] Purge refused before metadata deletion',
          {
            sessionId,
          },
        );
        return 0;
      }
      let count = 0;
      for (const entry of this.list(sessionId)) {
        if (entry.state === 'delivered' || entry.state === 'cancelled')
          continue;
        await this.cancelLocked(entry);
        count++;
      }
      await this.storage.update(this.outboxKey(sessionId), undefined);
      await this.storage.update(this.completionKeysKey(sessionId), undefined);
      return count;
    });
  }

  toView(entry: ParentDeliveryEnvelope): ParentDeliveryView {
    return {
      deliveryId: entry.id,
      agentId: entry.agentId,
      parentSessionId: entry.parentSessionId,
      kind: entry.kind,
      state: entry.state,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      attempts: entry.attempts,
      ...(entry.lastError ? { lastError: entry.lastError } : {}),
      ...(entry.nextRetryAt !== undefined
        ? { nextRetryAt: entry.nextRetryAt }
        : {}),
      ...(entry.waitingReason ? { waitingReason: entry.waitingReason } : {}),
      ...(entry.everDispatched !== undefined
        ? { everDispatched: entry.everDispatched }
        : {}),
      ...(entry.preview ? { preview: entry.preview } : {}),
      ...(entry.verdict ? { verdict: entry.verdict } : {}),
      ...(entry.stopReason ? { stopReason: entry.stopReason } : {}),
    };
  }

  private async performRestore(): Promise<void> {
    this.entries.clear();
    this.tombstones.clear();
    const tombstoneIndex = ParentTombstoneIndexSchema.parse(
      this.storage.get<unknown>(PARENT_TOMBSTONE_KEY) ?? {
        version: 1,
        records: [],
      },
    );
    let malformedTombstones = 0;
    for (const value of tombstoneIndex.records) {
      const parsed = ParentTombstoneRecordSchema.safeParse(value);
      if (!parsed.success) malformedTombstones++;
      else this.tombstones.set(parsed.data.sessionId, parsed.data);
    }
    if (malformedTombstones > 0) {
      this.logger.error('[ParentEnvelopeStore] Dropped malformed tombstones', {
        count: malformedTombstones,
      });
      this.pruneTombstonesLocked();
      await this.persistTombstonesLocked();
    }
    const stored = this.storage.get<unknown>(PARENT_ENVELOPE_INDEX_KEY);
    const index = ParentEnvelopeIndexSchema.parse(
      stored ?? { version: 1, records: [] },
    );
    let malformed = 0;
    for (const value of index.records) {
      const parsed = ParentEnvelopeRecordSchema.safeParse(value);
      if (!parsed.success) {
        malformed++;
        continue;
      }
      const restored =
        parsed.data.state !== 'sending'
          ? parsed.data
          : parsed.data.dispatchStarted === false
            ? {
                // Claimed but never handed to the adapter: nothing was sent, so it is safe to send again.
                ...parsed.data,
                state: 'blocked-retryable' as const,
                lastError: 'host-restarted-before-send',
                nextRetryAt: Date.now(),
                dispatchStarted: undefined,
                updatedAt: Date.now(),
              }
            : {
                ...parsed.data,
                state: 'outcome-unknown' as const,
                lastError: 'host-restarted',
                updatedAt: Date.now(),
              };
      this.entries.set(restored.dedupeKey, restored);
    }
    await this.reindexOrphansLocked();
    if (malformed > 0)
      this.logger.error(
        '[ParentEnvelopeStore] Dropped malformed parent envelopes',
        { malformed },
      );
    await this.persistIndexLocked();
    await this.pruneSafelyLocked();
    await this.backfillRestoredCompletionsLocked();
  }

  private async writeBodyLocked(
    record: ParentEnvelopeRecord,
    text: string,
  ): Promise<void> {
    await this.storage.update(
      `${PARENT_ENVELOPE_BODY_PREFIX}${record.id}`,
      this.bodyDocument(record, text),
    );
  }

  private bodyDocument(
    record: ParentEnvelopeRecord,
    text: string,
  ): Record<string, unknown> {
    return {
      text,
      envelopeId: record.id,
      parentSessionId: record.parentSessionId,
      agentId: record.agentId,
      kind: record.kind,
      dedupeKey: record.dedupeKey,
      ...(record.verdict ? { verdict: record.verdict } : {}),
      ...(record.stopReason ? { stopReason: record.stopReason } : {}),
      ...(record.originName ? { originName: record.originName } : {}),
      ...(record.originKind ? { originKind: record.originKind } : {}),
      createdAt: record.createdAt,
    };
  }

  private async pruneSafelyLocked(): Promise<void> {
    try {
      await this.pruneExpiredLocked();
    } catch (error: unknown) {
      // Degradation: retention is retried by the next store operation; nothing is lost.
      this.logger.error(
        '[ParentEnvelopeStore] Retention pass failed',
        this.error(error),
      );
    }
  }

  private async reindexOrphansLocked(): Promise<void> {
    for (const key of this.storage.keys()) {
      if (!key.startsWith(PARENT_ENVELOPE_BODY_PREFIX)) continue;
      const parsed = ParentEnvelopeBodySchema.safeParse(
        this.storage.get<unknown>(key),
      );
      if (!parsed.success || this.entries.has(parsed.data.dedupeKey)) continue;
      const { text, envelopeId, ...metadata } = parsed.data;
      const record = ParentEnvelopeRecordSchema.parse({
        ...metadata,
        id: envelopeId,
        state: 'pending',
        attempts: 0,
        updatedAt: Date.now(),
        lastError: 'index-lost',
        bodyBytes: Buffer.byteLength(text, 'utf8'),
      });
      this.entries.set(record.dedupeKey, record);
    }
  }

  private async replaceLocked(
    existing: ParentDeliveryEnvelope,
    patch: Partial<ParentDeliveryEnvelope>,
    now = Date.now(),
  ): Promise<ParentDeliveryEnvelope> {
    const next = this.toRecord({
      ...existing,
      ...patch,
      updatedAt: now,
    });
    this.entries.set(next.dedupeKey, next);
    try {
      await this.persistIndexLocked();
    } catch (error: unknown) {
      this.entries.set(existing.dedupeKey, existing);
      throw error;
    }
    return next;
  }

  private async cancelLocked(
    existing: ParentDeliveryEnvelope,
    reason?: string,
  ): Promise<ParentDeliveryEnvelope> {
    let cancelled = await this.replaceLocked(existing, {
      state: 'cancelled',
      cancelledAt: Date.now(),
      nextRetryAt: undefined,
      waitingReason: undefined,
      ...(reason ? { lastError: reason } : {}),
    });
    if (existing.bodyBytes > 0) {
      try {
        await this.storage.update(
          `${PARENT_ENVELOPE_BODY_PREFIX}${existing.id}`,
          undefined,
        );
        cancelled = await this.replaceLocked(cancelled, { bodyBytes: 0 });
      } catch (error: unknown) {
        // Degradation: retention retries a body delete that failed after cancellation.
        this.logger.error(
          '[ParentEnvelopeStore] Cancelled body delete failed',
          this.error(error),
        );
      }
    }
    if (cancelled.kind === 'completion')
      await this.finalizeCompletionLocked(cancelled);
    return cancelled;
  }

  /** Acceptance order: durable body and index → durable shard key → outbox removal. */
  private async finalizeCompletionLocked(
    entry: ParentDeliveryEnvelope,
  ): Promise<void> {
    try {
      await this.writeCompletionKeyLocked(entry);
    } catch (error: unknown) {
      // Degradation: acceptance remains durable and the pinned index drives a later backfill.
      this.logger.error(
        '[ParentEnvelopeStore] Completion key persist failed',
        this.error(error),
      );
      return;
    }
    try {
      await this.removeCompletionOutboxLocked(
        entry.parentSessionId,
        entry.dedupeKey,
      );
    } catch (error: unknown) {
      // Degradation: a durable outbox entry makes the later replay a no-op.
      this.logger.error(
        '[ParentEnvelopeStore] Completion outbox removal failed',
        this.error(error),
      );
    }
    try {
      await this.pruneCompletionIndexLocked(entry);
    } catch (error: unknown) {
      // Degradation: retention retries index pruning after delivery is already durable.
      this.logger.error(
        '[ParentEnvelopeStore] Completion index pruning failed',
        this.error(error),
      );
    }
  }

  private async writeCompletionKeyLocked(
    entry: ParentDeliveryEnvelope,
  ): Promise<void> {
    const keys = await this.readCompletionKeysLocked(entry.parentSessionId);
    if (keys.some((key) => key.dedupeKey === entry.dedupeKey)) return;
    const key: ParentCompletionKey = {
      dedupeKey: entry.dedupeKey,
      state: entry.state === 'cancelled' ? 'cancelled' : 'accepted',
      at: Date.now(),
    };
    await this.storage.update(this.completionKeysKey(entry.parentSessionId), {
      version: 1,
      keys: [...keys, key],
    });
  }

  private async readCompletionKeysLocked(
    parentSessionId: string,
  ): Promise<ParentCompletionKey[]> {
    const shard = ParentCompletionKeyShardSchema.parse(
      this.storage.get<unknown>(this.completionKeysKey(parentSessionId)) ?? {
        version: 1,
        keys: [],
      },
    );
    return shard.keys.map((value) => ParentCompletionKeySchema.parse(value));
  }

  private async readOutboxLocked(
    parentSessionId: string,
  ): Promise<ParentCompletionOutboxEntry[]> {
    return this.readOutboxShardLocked(parentSessionId).entries;
  }

  /**
   * A malformed outbox entry cannot be replayed, so it is skipped (warn) instead of blocking
   * every valid entry. It is never removed: each rewrite keeps it, and only the parent purge
   * deletes it. A malformed shard container still throws and blocks replay (never empty).
   */
  private readOutboxShardLocked(parentSessionId: string): {
    entries: ParentCompletionOutboxEntry[];
    malformed: unknown[];
  } {
    const outbox = ParentCompletionOutboxSchema.parse(
      this.storage.get<unknown>(this.outboxKey(parentSessionId)) ?? {
        version: 1,
        entries: [],
      },
    );
    const entries: ParentCompletionOutboxEntry[] = [];
    const malformed: unknown[] = [];
    for (const value of outbox.entries) {
      const parsed = ParentCompletionOutboxEntrySchema.safeParse(value);
      if (parsed.success) entries.push(parsed.data);
      else malformed.push(value);
    }
    if (malformed.length > 0)
      this.logger.warn(
        '[ParentEnvelopeStore] Skipped malformed completion outbox entries',
        {
          parentSessionId,
          count: malformed.length,
        },
      );
    return { entries, malformed };
  }

  private async removeCompletionOutboxLocked(
    parentSessionId: string,
    dedupeKey: string,
  ): Promise<void> {
    const { entries, malformed } = this.readOutboxShardLocked(parentSessionId);
    if (!entries.some((entry) => entry.dedupeKey === dedupeKey)) return;
    await this.storage.update(this.outboxKey(parentSessionId), {
      version: 1,
      entries: [
        ...malformed,
        ...entries.filter((entry) => entry.dedupeKey !== dedupeKey),
      ],
    });
  }

  /** An outbox entry whose key is already durable in the shard is a finished replay. */
  private async dropShardSatisfiedOutboxLocked(
    parentSessionId?: string,
  ): Promise<void> {
    const parents = parentSessionId
      ? [parentSessionId]
      : this.storage
          .keys()
          .filter((key) => key.startsWith(PARENT_COMPLETION_OUTBOX_PREFIX))
          .map((key) => key.slice(PARENT_COMPLETION_OUTBOX_PREFIX.length));
    for (const parent of parents) {
      try {
        const keys = new Set(
          (await this.readCompletionKeysLocked(parent)).map(
            (key) => key.dedupeKey,
          ),
        );
        for (const entry of await this.readOutboxLocked(parent))
          if (keys.has(entry.dedupeKey))
            await this.removeCompletionOutboxLocked(parent, entry.dedupeKey);
      } catch (error: unknown) {
        // Degradation: an unreadable shard or outbox keeps the entry for a later no-op replay.
        this.logger.error(
          '[ParentEnvelopeStore] Completion outbox cleanup failed',
          this.error(error),
        );
      }
    }
  }

  private async pruneExpiredLocked(): Promise<void> {
    const now = Date.now();
    for (const entry of this.list()) {
      if (entry.state !== 'delivered' && entry.state !== 'cancelled') continue;
      const at = entry.deliveredAt ?? entry.cancelledAt ?? entry.updatedAt;
      const expired = now - at >= RETENTION_MS;
      const completionExpired =
        entry.kind === 'completion' && (entry.state === 'cancelled' || expired);
      if ((expired || entry.state === 'cancelled') && entry.bodyBytes > 0) {
        await this.storage.update(
          `${PARENT_ENVELOPE_BODY_PREFIX}${entry.id}`,
          undefined,
        );
        await this.replaceLocked(entry, { bodyBytes: 0 });
      }
      if (entry.kind === 'report' && expired) {
        this.entries.delete(entry.dedupeKey);
        this.acceptedHere.delete(entry.id);
        await this.persistIndexLocked();
      } else if (
        entry.kind === 'completion' &&
        completionExpired &&
        (await this.hasDurableCompletionKeyLocked(entry))
      ) {
        this.entries.delete(entry.dedupeKey);
        await this.persistIndexLocked();
      }
    }
  }

  private async pruneCompletionIndexLocked(
    entry: ParentDeliveryEnvelope,
  ): Promise<void> {
    const current = this.entries.get(entry.dedupeKey);
    if (!current || current.kind !== 'completion') return;
    const expired =
      current.state === 'cancelled' ||
      (current.deliveredAt !== undefined &&
        Date.now() - current.deliveredAt >= RETENTION_MS);
    // A body whose delete failed keeps its index entry, so retention retries the delete
    // first; pruning it here would let the orphan scan re-index a cancelled completion.
    if (!expired || current.bodyBytes > 0) return;
    const keys = await this.readCompletionKeysLocked(current.parentSessionId);
    if (!keys.some((key) => key.dedupeKey === current.dedupeKey)) return;
    this.entries.delete(current.dedupeKey);
    await this.persistIndexLocked();
  }

  /**
   * An unreadable key shard blocks pruning of that parent's completions only (fail closed:
   * the index keeps the dedupe key); the retention pass continues with the other parents.
   */
  private async hasDurableCompletionKeyLocked(
    entry: ParentDeliveryEnvelope,
  ): Promise<boolean> {
    try {
      const keys = await this.readCompletionKeysLocked(entry.parentSessionId);
      return keys.some((key) => key.dedupeKey === entry.dedupeKey);
    } catch (error: unknown) {
      // Degradation: the index entry is kept as the dedupe record until the shard reads again.
      this.logger.error(
        '[ParentEnvelopeStore] Completion key shard unreadable; pruning held',
        this.error(error),
      );
      return false;
    }
  }

  private async backfillRestoredCompletionsLocked(): Promise<void> {
    for (const entry of this.list()) {
      if (entry.kind !== 'completion') continue;
      try {
        await this.writeCompletionKeyLocked(entry);
        await this.removeCompletionOutboxLocked(
          entry.parentSessionId,
          entry.dedupeKey,
        );
        await this.pruneCompletionIndexLocked(entry);
      } catch (error: unknown) {
        // Degradation: a shard outage leaves both durable dedupe sources available for retry.
        this.logger.error(
          '[ParentEnvelopeStore] Restored completion backfill failed',
          this.error(error),
        );
      }
    }
  }

  private async moveParentShardLocked(
    prefix: string,
    tabId: string,
    sessionId: string,
  ): Promise<void> {
    const oldKey = `${prefix}${tabId}`;
    const moved = this.storage.get<unknown>(oldKey);
    if (moved === undefined) return;
    const newKey = `${prefix}${sessionId}`;
    // A resumed session may already hold its own shard: merge, never overwrite.
    const target = this.storage.get<unknown>(newKey);
    let merged: unknown;
    try {
      merged =
        prefix === PARENT_COMPLETION_OUTBOX_PREFIX
          ? mergeOutboxShards(target, moved, sessionId)
          : mergeCompletionKeyShards(target, moved);
    } catch (error: unknown) {
      // degradation-audit: reported - a malformed shard is logged and both shards stay as
      // they are, so no valid entry or dedupe key is lost; the readers fail closed on it.
      this.logger.error(
        `[ParentEnvelopeStore] Shard ${oldKey} not moved to ${newKey}: a shard is malformed`,
        this.error(error),
      );
      return;
    }
    await this.storage.update(newKey, merged);
    await this.storage.update(oldKey, undefined);
  }

  private requireById(id: string): ParentDeliveryEnvelope {
    const existing = this.findById(id);
    if (!existing) throw new Error('Parent delivery was not found.');
    return existing;
  }

  private toRecord(entry: ParentDeliveryEnvelope): ParentEnvelopeRecord {
    const { body, preview, removed, completedAt, ...record } = entry;
    void body;
    void preview;
    void removed;
    void completedAt;
    return ParentEnvelopeRecordSchema.parse(record);
  }

  private async persistIndexLocked(): Promise<void> {
    await this.storage.update(PARENT_ENVELOPE_INDEX_KEY, {
      version: 1,
      records: this.list().map((entry) => this.toRecord(entry)),
    });
  }

  private pruneTombstonesLocked(): void {
    const cutoff = Date.now() - PURGED_RETENTION_MS;
    for (const entry of [...this.tombstones.values()])
      if (
        entry.phase === 'purged' &&
        (entry.purgedAt ?? entry.updatedAt) < cutoff
      )
        this.tombstones.delete(entry.sessionId);
  }

  private async persistTombstonesLocked(): Promise<void> {
    await this.storage.update(PARENT_TOMBSTONE_KEY, {
      version: 1,
      records: [...this.tombstones.values()],
    });
  }

  private async restoreForTombstone(
    sessionId: string,
    phase: ParentTombstonePhase | 'cleared',
  ): Promise<void> {
    try {
      await this.restore();
    } catch (error: unknown) {
      throw new ParentTombstonePersistError(sessionId, phase, error);
    }
  }

  private outboxKey(parentSessionId: string): string {
    return `${PARENT_COMPLETION_OUTBOX_PREFIX}${parentSessionId}`;
  }

  private completionKeysKey(parentSessionId: string): string {
    return `${PARENT_COMPLETION_KEYS_PREFIX}${parentSessionId}`;
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.chain.then(operation);
    this.chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private error(error: unknown): Error {
    return error instanceof Error
      ? error
      : new Error('Parent envelope storage operation failed');
  }
}
