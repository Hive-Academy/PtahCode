import { createHash } from 'node:crypto';
import {
  IdSchema,
  type Capacity,
  type Card,
  type Command,
  type Id,
  type Live,
  type Lock,
  type Outcome,
  type Receipt,
  type Ref,
  type Scope,
  type Wait,
  type Work,
} from '@ptah-extension/worker-protocol';
import type { WorkerPaths } from './paths';
import {
  InvalidCapacityLimitError,
  TurnCapacity,
  parseCapacityLimit,
  type CycleKey,
  type TurnCapacityOptions,
} from './turn-capacity';
import {
  WorkJournal,
  type AcceptedReceipt,
  type ClaimAnswerJournalInput,
  type ClaimAnswerJournalResult,
  type Fence,
  type ForceInterruptJournalResult,
  type Journal,
  type JournalWorkEntry,
  type OwnerRecord,
  type OwnershipForm,
  type PendingPublication,
  type ProcessRecord,
  type SettleAnswerJournalInput,
  type WorkJournalOptions,
  type WorkJournalRecovery,
} from './work-journal';

export type DurableChange =
  | Readonly<{
      changeId: string;
      kind: 'card.registered';
      ref: Ref;
      card: Card;
    }>
  | Readonly<{
      changeId: string;
      kind: 'card.settled';
      ref: Ref;
      card: Card;
      outcome: Outcome;
    }>
  | Readonly<{
      changeId: string;
      kind: 'work.changed';
      ref: Ref;
      work: Work;
    }>
  | Readonly<{
      changeId: string;
      kind: 'live.confirmed';
      ref: Ref;
      sessionId: Id | null;
      live: Live;
    }>;

/**
 * Injected async writer callback representing the session-log / projection
 * sync step (R1). `WorkRegistry` always awaits journal sync first, then awaits
 * this callback, and publishes to observers only after both syncs succeed.
 */
export type DurableWriterCallback = (change: DurableChange) => Promise<void>;

export interface WorkRegistryOptions {
  readonly journal: WorkJournalOptions;
  readonly capacity?: TurnCapacityOptions;
  /**
   * Async writer callback invoked after journal sync and before publication.
   * Defaults to an immediate resolved no-op when not wired.
   */
  readonly writeDurableChange?: DurableWriterCallback;
}

export interface ReserveWorkInput {
  readonly command: Command;
  readonly fingerprint: string;
  readonly scope: Scope;
  readonly ref?: Ref;
  readonly sessionId?: Id | null;
  readonly turnId?: Id;
  readonly origin?: Work['origin'];
  readonly title?: string;
  readonly wait?: Wait;
  readonly lock?: Lock;
  readonly live?: Live | null;
  readonly actorKey?: string | null;
  readonly displayName?: string | null;
}

export type ReserveWorkResult =
  | Readonly<{
      status: 'reserved';
      receipt: AcceptedReceipt;
      work: Work;
      containerName: string;
      capacity: Capacity;
    }>
  | Readonly<{
      status: 'existing';
      receipt: Receipt;
      capacity: Capacity;
    }>
  | Readonly<{
      status: 'refused';
      receipt: Extract<Receipt, { state: 'refused' }>;
      capacity: Capacity;
    }>;

export type RecordWakeResult =
  | Readonly<{
      ok: true;
      counted: boolean;
      capacity: Capacity;
      work: Work;
    }>
  | Readonly<{
      ok: false;
      error: Extract<Receipt, { state: 'refused' }>['error'];
      capacity: Capacity;
    }>;

export type SettleCardResult = Readonly<{
  settled: boolean;
  card: Card;
  receipt: Receipt | null;
  published: boolean;
}>;

export type ForceInterruptResult =
  | Readonly<{
      status: 'interrupted';
      receipt: Extract<Receipt, { state: 'applied' }>;
      work: Work;
      capacity: Capacity;
      releasedSlot: boolean;
    }>
  | Readonly<{
      status: 'existing';
      receipt: Receipt;
      work: Work | null;
      capacity: Capacity;
      releasedSlot: false;
    }>
  | Readonly<{
      status: 'refused';
      receipt: Extract<Receipt, { state: 'refused' }>;
      capacity: Capacity;
      releasedSlot: false;
    }>;

function opaquePeerOperationAlias(
  operationId: Id,
  viewerActorKey: string | null,
): Id {
  const digest = createHash('sha256')
    .update(`${viewerActorKey ?? 'anonymous'}\0${operationId}`)
    .digest('hex')
    .slice(0, 24);
  return IdSchema.parse(`peer_${digest}`);
}

/**
 * Coordinates the durable {@link WorkJournal}, worker-wide {@link TurnCapacity},
 * and dual-sync publication gate into a single runtime state owner.
 */
export class WorkRegistry implements Journal {
  private readonly writeDurableChange: DurableWriterCallback;
  private readonly publishListeners = new Set<
    (change: DurableChange) => void
  >();

  private constructor(
    readonly journal: WorkJournal,
    readonly capacity: TurnCapacity,
    writeDurableChange: DurableWriterCallback,
  ) {
    this.writeDurableChange = writeDurableChange;
  }

  static async open(
    paths: WorkerPaths,
    options: WorkRegistryOptions,
  ): Promise<WorkRegistry> {
    const journal = await WorkJournal.open(paths, options.journal);
    let capacity: TurnCapacity;
    try {
      capacity = await TurnCapacity.open(paths, options.capacity);
    } catch (error) {
      // degradation-audit: reported - best-effort journal close cleanup
      // before rethrowing the TurnCapacity.open error so it does not mask it.
      await journal.close().catch(() => undefined);
      throw error;
    }

    // Reconstruct durable slot holdings and tombstones from the recovered journal.
    for (const entry of journal.listWorkEntries()) {
      const ref: Ref = {
        workspaceId: entry.work.workspaceId,
        workId: entry.work.workId,
        generation: entry.work.generation,
      };
      if (entry.stage === 'terminal' || entry.recoveryStatus === 'not-run') {
        capacity.tombstoneRef(ref);
      } else {
        for (const cycle of entry.activeCycles) {
          capacity.restoreHeldSlot({ ...ref, cycle });
        }
      }
    }

    return new WorkRegistry(
      journal,
      capacity,
      options.writeDurableChange ?? (async () => undefined),
    );
  }

  get recovery(): WorkJournalRecovery {
    return this.journal.recovery;
  }

  onPublish(listener: (change: DurableChange) => void): () => void {
    this.publishListeners.add(listener);
    return () => {
      this.publishListeners.delete(listener);
    };
  }

  lookupOrFence: Fence = (key) => this.journal.lookupOrFence(key);

  claim(
    key: Command,
    fingerprint: string,
    scope: Scope | null,
  ): Promise<Receipt> {
    return this.journal.claim(key, fingerprint, scope);
  }

  getWork(ref: Ref): Work | undefined {
    return this.journal.getWorkEntry(ref)?.work;
  }

  getWorkEntry(ref: Ref): JournalWorkEntry | undefined {
    return this.journal.getWorkEntry(ref);
  }

  listWorks(workspaceId?: Id): readonly Work[] {
    const entries = this.journal.listWorkEntries();
    if (workspaceId === undefined) {
      return entries.map((entry) => entry.work);
    }
    return entries
      .filter((entry) => entry.work.workspaceId === workspaceId)
      .map((entry) => entry.work);
  }

  getOwnerRecord(ref: Ref): OwnerRecord | undefined {
    return this.journal.getOwnerRecord(ref);
  }

  listUnresolvedOwners(): readonly OwnerRecord[] {
    return this.journal.listUnresolvedOwners();
  }

  getPendingPublications(): readonly PendingPublication[] {
    return this.journal.getPendingPublications();
  }

  /**
   * Projects a `Work` snapshot for an authorized recipient: derives `Actor.mine`
   * from private worker actor keys and redacts peer operation IDs. Never emits
   * `controllerId`, PIDs, or start times.
   */
  projectWork(ref: Ref, viewerActorKey: string | null): Work | undefined {
    const entry = this.journal.getWorkEntry(ref);
    if (!entry) return undefined;
    const isOwner =
      viewerActorKey !== null &&
      entry.initiatorActorKey !== null &&
      viewerActorKey === entry.initiatorActorKey;
    const projectedCards: Card[] = entry.work.cards.map((card) => {
      if (!card.outcome) return card;
      const cardEntry = entry.cards.get(card.requestId);
      const outcomeMine =
        viewerActorKey !== null &&
        cardEntry?.settledActorKey !== null &&
        cardEntry?.settledActorKey !== undefined &&
        viewerActorKey === cardEntry.settledActorKey;
      return {
        ...card,
        outcome: {
          ...card.outcome,
          by: { ...card.outcome.by, mine: outcomeMine },
          operationId: outcomeMine ? card.outcome.operationId : null,
        },
      };
    });
    return {
      ...entry.work,
      operationId: isOwner
        ? entry.work.operationId
        : opaquePeerOperationAlias(entry.work.operationId, viewerActorKey),
      initiator: entry.work.initiator
        ? { ...entry.work.initiator, mine: isOwner }
        : null,
      cards: projectedCards,
    };
  }

  /**
   * Reserves capacity and syncs the durable reservation record under the
   * shared admission mutex BEFORE replying to the client or launching the engine.
   */
  async reserveWork(input: ReserveWorkInput): Promise<ReserveWorkResult> {
    return this.journal.withLock(async (tx) => {
      const existing = tx.inspectCommand(input.command);
      if (existing.kind === 'fenced') {
        return {
          status: 'existing',
          receipt: existing.receipt,
          capacity: this.capacity.snapshot(),
        };
      }
      if (existing.kind === 'claimed') {
        const existingWorkspace = existing.scope?.workspaceId ?? null;
        if (
          existing.fingerprint !== input.fingerprint ||
          existingWorkspace !== input.scope.workspaceId
        ) {
          return {
            status: 'existing',
            receipt: {
              operationId: input.command.operationId,
              state: 'refused',
              error: {
                code: 'ID_CONFLICT',
                reason: 'Operation ID was already used with different input',
              },
            },
            capacity: this.capacity.snapshot(),
          };
        }
        return {
          status: 'existing',
          receipt: existing.receipt,
          capacity: this.capacity.snapshot(),
        };
      }

      // Block a new turn on any session that has active or unresolved unknown work.
      if (input.sessionId) {
        const blocked = tx
          .listWorkEntries()
          .some(
            (entry) =>
              entry.stage !== 'terminal' &&
              entry.work.workspaceId === input.scope.workspaceId &&
              entry.work.sessionId === input.sessionId,
          );
        if (blocked) {
          const receipt = await tx.recordRefused(
            input.command,
            input.fingerprint,
            input.scope,
            {
              code: 'TURN_IN_FLIGHT',
              reason: 'Session already has active or unresolved work',
            },
          );
          return {
            status: 'refused',
            receipt,
            capacity: this.capacity.snapshot(),
          };
        }
      }

      const ref = input.ref ?? tx.allocateRef(input.scope.workspaceId);
      const acquired = this.capacity.reserveStart(ref, 0);
      if (!acquired.ok) {
        const receipt = await tx.recordRefused(
          input.command,
          input.fingerprint,
          input.scope,
          acquired.error,
        );
        return {
          status: 'refused',
          receipt,
          capacity: this.capacity.snapshot(),
        };
      }

      try {
        const reserved = await tx.reserve({
          ...input,
          ref,
        });
        if (reserved.status !== 'reserved') {
          this.capacity.rollbackReservation(ref, 0);
          return {
            status: 'existing',
            receipt: reserved.receipt,
            capacity: this.capacity.snapshot(),
          };
        }
        return {
          status: 'reserved',
          receipt: reserved.receipt,
          work: reserved.entry.work,
          containerName: reserved.entry.owner.containerName,
          capacity: this.capacity.snapshot(),
        };
      } catch (error) {
        this.capacity.rollbackReservation(ref, 0);
        throw error;
      }
    });
  }

  /**
   * Syncs launch intent with deterministic `containerName` BEFORE engine prepare.
   */
  recordLaunchIntent(ref: Ref): Promise<OwnerRecord> {
    return this.journal.recordIntent(ref);
  }

  /** Syncs process ownership form BEFORE acknowledging internal engine events. */
  recordOwnership(ref: Ref, form: OwnershipForm): Promise<OwnerRecord> {
    return this.journal.recordOwnership(ref, form);
  }

  /** Syncs cumulative PID/start-time records BEFORE acknowledging internal events. */
  recordProcesses(
    ref: Ref,
    records: readonly ProcessRecord[],
  ): Promise<OwnerRecord> {
    return this.journal.recordProcesses(ref, records);
  }

  /**
   * Syncs post-acceptance submission evidence, then routes the durable change
   * through the injected writer callback and publishes only after both syncs.
   */
  async recordSubmitted(
    ref: Ref,
    sessionId?: Id | null,
  ): Promise<{ receipt: Receipt; work: Work }> {
    const result = await this.journal.recordSubmitted(ref, sessionId);
    await this.publishDurableChange({
      changeId: result.changeId,
      kind: 'work.changed',
      ref,
      work: result.work,
    });
    return { receipt: result.receipt, work: result.work };
  }

  async bindSession(ref: Ref, sessionId: Id): Promise<Work> {
    const result = await this.journal.recordSessionBound(ref, sessionId);
    await this.publishDurableChange({
      changeId: result.changeId,
      kind: 'work.changed',
      ref,
      work: result.work,
    });
    return result.work;
  }

  async confirmLive(ref: Ref, live: Live): Promise<Work> {
    const result = await this.journal.recordLiveConfirmed(ref, live);
    await this.publishDurableChange({
      changeId: result.changeId,
      kind: 'live.confirmed',
      ref,
      sessionId: result.work.sessionId,
      live,
    });
    return result.work;
  }

  async registerCard(card: Card): Promise<Card> {
    const result = await this.journal.recordCardRegistered(card);
    await this.publishDurableChange({
      changeId: result.changeId,
      kind: 'card.registered',
      ref: {
        workspaceId: card.workspaceId,
        workId: card.workId,
        generation: card.generation,
      },
      card: result.card,
    });
    return result.card;
  }

  /**
   * Syncs an answer claim BEFORE releasing the engine resolver.
   */
  claimAnswer(
    input: ClaimAnswerJournalInput,
  ): Promise<ClaimAnswerJournalResult> {
    return this.journal.claimAnswer(input);
  }

  /**
   * Serializes card settlement: awaits journal sync first, then awaits the
   * injected writer callback, and publishes only after both syncs succeed.
   */
  async settleCard(input: SettleAnswerJournalInput): Promise<SettleCardResult> {
    const settled = await this.journal.recordAnswerSettlement(input);
    if (!settled.settled || !settled.changeId) {
      return {
        settled: false,
        card: settled.card,
        receipt: settled.receipt,
        published: false,
      };
    }
    await this.publishDurableChange({
      changeId: settled.changeId,
      kind: 'card.settled',
      ref: input.ref,
      card: settled.card,
      outcome: input.outcome,
    });
    return {
      settled: true,
      card: settled.card,
      receipt: settled.receipt,
      published: true,
    };
  }

  /**
   * Releases one cycle slot when a turn finishes while background/sleeping
   * work remains owned by the worker.
   */
  async recordTurnEnded(
    ref: Ref,
    cycle: number,
    outstanding: number,
    state: 'background' | 'sleeping',
    reason: string,
  ): Promise<{ work: Work; capacity: Capacity; released: boolean }> {
    const result = await this.journal.recordTurnEnded(
      ref,
      cycle,
      outstanding,
      state,
      reason,
    );
    const release = this.capacity.releaseCycle({ ...ref, cycle });
    await this.publishDurableChange({
      changeId: result.changeId,
      kind: 'work.changed',
      ref,
      work: result.work,
    });
    return {
      work: result.work,
      capacity: release.capacity,
      released: release.released,
    };
  }

  /**
   * Counts an admitted background wake once per `CycleKey` (even above `limit`)
   * and syncs the wake cycle in the journal.
   */
  async recordWake(key: CycleKey): Promise<RecordWakeResult> {
    return this.journal.withLock(async (tx) => {
      const entry = tx.getWorkEntry(key);
      if (!entry || entry.stage === 'terminal') {
        return {
          ok: false,
          error: {
            code: 'STALE',
            reason: 'Work generation is not active',
            capacity: this.capacity.snapshot(),
          },
          capacity: this.capacity.snapshot(),
        };
      }
      const counted = this.capacity.countWake(key);
      if (!counted.ok) {
        return {
          ok: false,
          error: counted.error,
          capacity: this.capacity.snapshot(),
        };
      }
      if (!counted.counted) {
        return {
          ok: true,
          counted: false,
          capacity: counted.capacity,
          work: entry.work,
        };
      }
      try {
        const work = await tx.recordWake(key, key.cycle);
        return {
          ok: true,
          counted: true,
          capacity: this.capacity.snapshot(),
          work,
        };
      } catch (error) {
        this.capacity.rollbackReservation(key, key.cycle);
        throw error;
      }
    });
  }

  /**
   * Records proven end of a work generation: cancels only still-open cards,
   * releases all remaining slots once, tombstones `ref`, and publishes after
   * dual sync.
   */
  async recordEnded(
    ref: Ref,
    state: 'ended' | 'failed' | 'interrupted',
    reason: string,
    options?: { submitInFlight?: boolean },
  ): Promise<{ work: Work; capacity: Capacity; releasedCount: number }> {
    const ended = await this.journal.recordWorkEnded(
      ref,
      state,
      reason,
      undefined,
      options,
    );
    const released = this.capacity.releaseAllForRef(ref, { tombstone: true });
    await this.publishDurableChange({
      changeId: ended.changeId,
      kind: 'work.changed',
      ref,
      work: ended.work,
    });
    return {
      work: ended.work,
      capacity: released.capacity,
      releasedCount: released.releasedCount,
    };
  }

  /**
   * Reconciles a boot-recovered unresolved owner after `EnginePort.recover`.
   * `'ended'` marks the work `interrupted` and frees its slot once; `'unknown'`
   * keeps it visible and holding its slot for operator inspection or `--force`.
   */
  async resolveRecoveredOwner(
    ref: Ref,
    outcome: 'ended' | 'unknown',
  ): Promise<Work> {
    const entry = this.journal.getWorkEntry(ref);
    if (!entry) {
      throw new Error('Recovered work not found in journal');
    }
    if (outcome === 'unknown') {
      return entry.work;
    }
    const ended = await this.recordEnded(
      ref,
      'interrupted',
      'Work process proved ended during boot recovery',
    );
    return ended.work;
  }

  /**
   * Operator force-release for unresolved work: atomically journals forced
   * interruption and single slot release, including across duplicate commands
   * and restart, without claiming process termination.
   */
  async forceInterrupt(
    command: Command,
    ref: Ref,
    fingerprint: string,
    reason = 'Force-released by operator without end proof',
    options?: { submitInFlight?: boolean },
  ): Promise<ForceInterruptResult> {
    const outcome: ForceInterruptJournalResult = await this.journal.withLock(
      async (tx) => {
        const result = await tx.recordForceInterrupt(
          command,
          fingerprint,
          ref,
          reason,
          undefined,
          options,
        );
        if (result.status === 'interrupted') {
          this.capacity.releaseAllForRef(ref, { tombstone: true });
        }
        return result;
      },
    );

    if (outcome.status === 'refused') {
      return {
        status: 'refused',
        receipt: outcome.receipt,
        capacity: this.capacity.snapshot(),
        releasedSlot: false,
      };
    }

    if (outcome.status === 'existing') {
      return {
        status: 'existing',
        receipt: outcome.receipt,
        work: outcome.work,
        capacity: this.capacity.snapshot(),
        releasedSlot: false,
      };
    }

    await this.publishDurableChange({
      changeId: outcome.changeId,
      kind: 'work.changed',
      ref,
      work: outcome.work,
    });
    return {
      status: 'interrupted',
      receipt: outcome.receipt,
      work: outcome.work,
      capacity: this.capacity.snapshot(),
      releasedSlot: outcome.releasedSlot,
    };
  }

  /**
   * Command-idempotent wrapper around {@link TurnCapacity.setLimit}.
   */
  async updateCapacityLimit(
    command: Command,
    limit: unknown,
    fingerprint: string,
  ): Promise<Receipt> {
    return this.journal.withLock(async (tx) => {
      const existing = tx.inspectCommand(command);
      if (existing.kind === 'fenced') {
        return existing.receipt;
      }
      if (existing.kind === 'claimed') {
        if (existing.fingerprint !== fingerprint || existing.scope !== null) {
          return {
            operationId: command.operationId,
            state: 'refused',
            error: {
              code: 'ID_CONFLICT',
              reason: 'Operation ID was already used with different input',
            },
          };
        }
        return existing.receipt;
      }

      let validLimit: number;
      try {
        validLimit = parseCapacityLimit(limit);
      } catch (error) {
        const message =
          error instanceof InvalidCapacityLimitError
            ? error.message
            : 'Invalid capacity limit';
        return tx.recordRefused(command, fingerprint, null, {
          code: 'INVALID_PARAMS',
          reason: message,
        });
      }

      await tx.claim(command, fingerprint, null);
      const updated = await this.capacity.setLimit(validLimit);
      const applied: Receipt = {
        operationId: command.operationId,
        state: 'applied',
        result: updated,
      };
      return tx.recordApplied(command, applied);
    });
  }

  /**
   * Publishes durable changes that were synced to the journal prior to a crash
   * but not yet confirmed synced by the writer callback. Runs idempotently at boot.
   */
  async publishPending(): Promise<number> {
    const pending = this.journal.getPendingPublications();
    let count = 0;
    for (const item of pending) {
      await this.publishDurableChange(item);
      count += 1;
    }
    return count;
  }

  async close(): Promise<void> {
    await this.journal.close();
  }

  private async publishDurableChange(change: DurableChange): Promise<void> {
    // Journal sync has already completed before entering this method.
    // Wait for the injected writer callback (R1 file syncs) BEFORE marking
    // published or notifying observers.
    await this.writeDurableChange(change);
    await this.journal.recordPublished(change.changeId);
    for (const listener of this.publishListeners) {
      listener(change);
    }
  }
}
