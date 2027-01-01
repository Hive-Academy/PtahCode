import { RpcUserError, type Logger } from '@ptah-extension/vscode-core';
import type {
  QueuedFollowUpSnapshot,
  QueuedFollowUpStateChange,
  SessionId,
  SteerQueuedFollowUpResult,
} from '@ptah-extension/shared';
import { ProviderSessionChatAdapterError } from './provider-session-chat-adapter-error';
import type { ProviderSessionRealpath } from './provider-session-turn-files';
import {
  providerTurnInput,
  type ProviderSessionChatSession as Session,
  type ProviderSessionTurnInput,
  type ProviderSessionTurnOptions,
} from './provider-session-turn-stream';

/** Held turns of one session beyond this are refused as busy. */
const MAX_QUEUED_TURNS = 32;

/** A turn held until the running one ends: a follow-up or a peer message. */
export interface ProviderSessionQueuedTurn {
  readonly input: ProviderSessionTurnInput;
  readonly clientMessageId?: string;
  readonly inboundPeer?: { readonly label: string };
  /** Present for a backend-owned follow-up (state is reported, no caller waits). */
  readonly followUp?: QueuedFollowUpSnapshot;
  /** Present for a peer message whose sender waits for admission. */
  readonly waiter?: {
    resolve(): void;
    reject(error: Error): void;
  };
}

interface FollowUpQueueDependencies {
  readonly logger: Logger;
  /** Confines a steered turn's file references like a prompt's. */
  readonly realpath: ProviderSessionRealpath;
  /** Publish one turn; resolves at admission (the prompt receipt). */
  publish(
    session: Session,
    input: ProviderSessionTurnInput,
    options: Pick<
      ProviderSessionTurnOptions,
      'clientMessageId' | 'inboundPeer'
    >,
  ): Promise<void>;
  failure(error: unknown, operation: string): ProviderSessionChatAdapterError;
  /** Start the next held turn if the session is idle (after a re-queue). */
  drainIfIdle(session: Session): void;
  /** The last permission change that the provider has not answered yet. */
  pendingPermission(session: Session): Promise<void> | undefined;
  /** The provider refused a lower level, so the running turn has the old one. */
  keepsOldPermission(session: Session): boolean;
}

interface AntigravityReservation {
  readonly item: ProviderSessionQueuedTurn;
  readonly cancelled: Promise<void>;
  cancel(): void;
  outcome?: 'withdrawn' | 'failed' | 'changed' | 'steered';
  dispatching?: boolean;
}

interface PendingSteer {
  readonly item: ProviderSessionQueuedTurn;
  /** The provider has the text, so only its answer says what happened. */
  submitted?: boolean;
  settled?: 'withdrawn' | 'steered' | 'failed';
}

/**
 * The backend-owned follow-up queue of provider sessions (TASK_2026_884
 * contract): FIFO per session, one turn at a time, admitted when the running
 * turn ends. Peer messages share the FIFO without state reports.
 */
export class ProviderSessionFollowUpQueue {
  private readonly queues = new Map<Session, ProviderSessionQueuedTurn[]>();
  private readonly pendingSteers = new Map<
    Session,
    Map<string, PendingSteer>
  >();
  private readonly agyReservations = new Map<
    Session,
    Map<string, AntigravityReservation>
  >();
  private readonly agySerial = new WeakMap<Session, Promise<void>>();
  private readonly stopGenerations = new WeakMap<Session, number>();
  private readonly listeners = new Set<
    (change: QueuedFollowUpStateChange) => void
  >();

  constructor(private readonly deps: FollowUpQueueDependencies) {}

  noteStop(session: Session): void {
    this.stopGenerations.set(session, this.stopGeneration(session) + 1);
    for (const [id, pending] of this.agyReservations.get(session) ?? []) {
      if (pending.outcome) continue;
      pending.outcome = 'failed';
      this.removeQueued(session, pending.item);
      if (pending.item.followUp)
        this.emit(
          session.id,
          pending.item.followUp,
          'failed',
          'The turn was stopped.',
        );
      pending.cancel();
      this.agyReservations.get(session)?.delete(id);
    }
  }

  hasHeld(session: Session): boolean {
    return this.heldCount(session) > 0 || this.pendingSteers.has(session);
  }

  /** Every held turn of the FIFO, follow-ups and peer messages alike. */
  heldCount(session: Session): number {
    return this.queues.get(session)?.length ?? 0;
  }

  isQueued(session: Session, clientMessageId: string): boolean {
    return (
      this.index(session, clientMessageId) >= 0 ||
      this.pendingSteers.get(session)?.has(clientMessageId) === true
    );
  }

  onState(listener: (change: QueuedFollowUpStateChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Hold a follow-up and report it as queued. */
  holdFollowUp(
    session: Session,
    input: ProviderSessionTurnInput,
    followUp: QueuedFollowUpSnapshot,
  ): void {
    this.enqueue(session, {
      input,
      clientMessageId: followUp.clientMessageId,
      followUp,
    });
    this.emit(session.id, followUp, 'queued');
  }

  /**
   * Hold a peer message; resolves when its turn is admitted. `onQueued` runs
   * once the message has its FIFO slot.
   */
  holdPeer(
    session: Session,
    item: Omit<ProviderSessionQueuedTurn, 'waiter' | 'followUp'>,
    onQueued?: () => void,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.enqueue(session, { ...item, waiter: { resolve, reject } });
      try {
        onQueued?.();
      } catch (error: unknown) {
        // degradation-audit: reported - a failing callback must not reject or
        // lose the held message.
        this.deps.logger.warn(
          '[ProviderSessionChatAdapter] onQueued callback failed',
          { error: error instanceof Error ? error.message : 'unknown' },
        );
      }
    });
  }

  /** Start the next held turn. The caller checks the session is idle. */
  drain(session: Session): void {
    const reservations = this.agyReservations.get(session);
    if (reservations?.size) {
      for (const pending of reservations.values()) {
        if (!pending.outcome) {
          pending.outcome = 'changed';
          pending.cancel();
        }
      }
      return;
    }
    // A pending steer still owns its FIFO slot until admission or requeue settles.
    if (this.pendingSteers.get(session)?.size) return;
    const next = this.queues.get(session)?.shift();
    if (!next) return;
    this.deps
      .publish(session, next.input, {
        ...(next.clientMessageId
          ? { clientMessageId: next.clientMessageId }
          : {}),
        ...(next.inboundPeer ? { inboundPeer: next.inboundPeer } : {}),
      })
      .then(
        () => {
          if (next.followUp) this.emit(session.id, next.followUp, 'delivered');
          next.waiter?.resolve();
        },
        (error: unknown) => {
          const failure =
            session.prepared.seed.profile === 'pi' &&
            error instanceof RpcUserError
              ? error
              : this.deps.failure(error, 'followUp');
          if (next.followUp)
            this.emit(
              session.id,
              next.followUp,
              'failed',
              failure instanceof RpcUserError
                ? failure.message
                : 'The message could not be sent to the provider.',
            );
          next.waiter?.reject(failure);
        },
      );
  }

  /**
   * The provider refused a new permission level. A turn that was already held
   * must not start by itself in the old level. True when a follow-up of the
   * user failed, because its state shows the reason.
   */
  refuseHeld(session: Session, error: unknown): boolean {
    for (const pending of this.agyReservations.get(session)?.values() ?? []) {
      if (!pending.outcome) {
        pending.outcome = 'failed';
        pending.cancel();
      }
    }
    this.agyReservations.delete(session);
    const held = [...(this.queues.get(session) ?? [])];
    this.queues.delete(session);
    // A steer that still prepares its text is held too.
    for (const [id, pending] of this.pendingSteers.get(session) ?? []) {
      if (pending.settled || pending.submitted) continue;
      pending.settled = 'failed';
      // At once, so a retry with the same id does not count as queued.
      this.deletePendingSteer(session, id, pending);
      held.push(pending.item);
    }
    for (const item of held) {
      if (item.followUp)
        this.emit(
          session.id,
          item.followUp,
          'failed',
          'The new permission level was not applied, so this message was not sent.',
        );
      item.waiter?.reject(this.deps.failure(error, 'permission'));
    }
    return held.some((item) => item.followUp !== undefined);
  }

  /** The session closed: every held turn fails. */
  rejectAll(session: Session): void {
    for (const pending of this.agyReservations.get(session)?.values() ?? []) {
      if (!pending.outcome) {
        pending.outcome = 'failed';
        pending.cancel();
      }
    }
    this.agyReservations.delete(session);
    const queue = this.queues.get(session) ?? [];
    this.queues.delete(session);
    for (const item of queue) {
      this.failEnded(session, item);
    }
    const steers = this.pendingSteers.get(session);
    this.pendingSteers.delete(session);
    if (steers) {
      for (const pending of steers.values()) {
        if (pending.settled) continue;
        pending.settled = 'failed';
        this.failEnded(session, pending.item);
      }
    }
  }

  withdraw(session: Session, clientMessageId: string): boolean {
    const reservation = this.agyReservations.get(session)?.get(clientMessageId);
    if (reservation) {
      if (reservation.outcome || reservation.dispatching) return false;
      reservation.outcome = 'withdrawn';
      this.removeQueued(session, reservation.item);
      if (reservation.item.followUp)
        this.emit(session.id, reservation.item.followUp, 'withdrawn');
      reservation.cancel();
      return true;
    }
    const queue = this.queues.get(session);
    const index = this.index(session, clientMessageId);
    if (queue && index >= 0) {
      const [item] = queue.splice(index, 1);
      if (item.followUp) this.emit(session.id, item.followUp, 'withdrawn');
      return true;
    }
    const steers = this.pendingSteers.get(session);
    const pending = steers?.get(clientMessageId);
    if (!pending || pending.settled || pending.submitted) return false;
    pending.settled = 'withdrawn';
    steers?.delete(clientMessageId);
    if (steers?.size === 0) this.pendingSteers.delete(session);
    if (pending.item.followUp)
      this.emit(session.id, pending.item.followUp, 'withdrawn');
    // The file check of this steer can take long. No other turn waits for it.
    this.deps.drainIfIdle(session);
    return true;
  }

  list(session: Session): readonly QueuedFollowUpSnapshot[] {
    const queued = (this.queues.get(session) ?? []).flatMap((item) =>
      item.followUp ? [item.followUp] : [],
    );
    const steering = [
      ...(this.pendingSteers.get(session)?.values() ?? []),
    ].flatMap((entry) =>
      !entry.settled && entry.item.followUp ? [entry.item.followUp] : [],
    );
    return [...queued, ...steering];
  }

  /** Steer a held follow-up into the running turn when the provider can steer. */
  async steer(
    session: Session,
    clientMessageId: string,
  ): Promise<SteerQueuedFollowUpResult> {
    if (
      session.prepared.seed.profile === 'antigravity' &&
      session.prepared.seed.consumer === 'chat'
    )
      return this.steerAntigravity(session, clientMessageId);
    try {
      return await this.steerHeld(session, clientMessageId);
    } finally {
      // The turn can end while the steer waits, and a held turn then counts on
      // this one to start.
      this.deps.drainIfIdle(session);
    }
  }

  private removeQueued(
    session: Session,
    item: ProviderSessionQueuedTurn,
  ): void {
    const queue = this.queues.get(session);
    const index = queue?.indexOf(item) ?? -1;
    if (index >= 0) queue?.splice(index, 1);
  }

  private async steerAntigravity(
    session: Session,
    clientMessageId: string,
  ): Promise<SteerQueuedFollowUpResult> {
    const item = this.queues
      .get(session)
      ?.find((entry) => entry.clientMessageId === clientMessageId);
    if (!item || this.agyReservations.get(session)?.has(clientMessageId))
      return { ok: false, code: 'NOT_QUEUED' };
    const live = session.live;
    if (item.input.userTypedSlash || !live?.steer || !live.capabilities().steer)
      return { ok: false, code: 'UNSUPPORTED' };
    const turnId = session.turnId;
    if (
      !turnId ||
      !session.busy ||
      session.stopRequested ||
      this.deps.keepsOldPermission(session)
    )
      return { ok: false, code: 'TURN_CHANGED' };
    const generation = this.stopGeneration(session);
    let cancel!: () => void;
    const cancelled = new Promise<void>((resolve) => {
      cancel = resolve;
    });
    const pending: AntigravityReservation = { item, cancelled, cancel };
    const reservations =
      this.agyReservations.get(session) ??
      new Map<string, AntigravityReservation>();
    reservations.set(clientMessageId, pending);
    this.agyReservations.set(session, reservations);
    const predecessor = this.agySerial.get(session) ?? Promise.resolve();
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.agySerial.set(
      session,
      predecessor.then(() => released),
    );
    const check = (): void => {
      if (
        pending.outcome ||
        session.closing ||
        session.abort.signal.aborted ||
        session.stopRequested ||
        generation !== this.stopGeneration(session) ||
        session.turnId !== turnId ||
        session.live !== live ||
        !session.busy ||
        this.deps.keepsOldPermission(session)
      )
        throw new ProviderSessionChatAdapterError('cancelled', 'steer');
    };
    const wait = async <T>(work: Promise<T>): Promise<T> => {
      // Promise.race installs rejection handlers even when cancellation wins.
      const outcome = await Promise.race([
        work.then((value) => ({ value })),
        cancelled.then(() => undefined),
      ]);
      check();
      if (!outcome)
        throw new ProviderSessionChatAdapterError('cancelled', 'steer');
      return outcome.value;
    };
    const accepted = (): void => {
      if (pending.outcome === 'steered') return;
      pending.outcome = 'steered';
      this.removeQueued(session, item);
      if (item.followUp) this.emit(session.id, item.followUp, 'steered');
    };
    try {
      await wait(predecessor);
      check();
      if (item.input.images?.length && !live.capabilities().images)
        throw new ProviderSessionChatAdapterError(
          'unsupported-option',
          'steer',
        );
      const input = await wait(
        providerTurnInput(session, item.input, this.deps.realpath),
      );
      for (
        let permission = this.deps.pendingPermission(session);
        permission;
        permission = this.deps.pendingPermission(session)
      ) {
        await wait(permission);
      }
      check();
      pending.dispatching = true;
      await live.steer(
        {
          ...input,
          ...(item.clientMessageId && {
            clientMessageId: item.clientMessageId,
          }),
        },
        turnId,
        accepted,
      );
      accepted();
      return { ok: true };
    } catch (error: unknown) {
      if (pending.outcome === 'steered') return { ok: true };
      if (!pending.outcome) {
        this.deps.failure(error, 'steer');
        const preSend =
          typeof error === 'object' &&
          error !== null &&
          'preSend' in error &&
          error.preSend === true;
        if (
          session.closing ||
          session.abort.signal.aborted ||
          session.stopRequested ||
          generation !== this.stopGeneration(session) ||
          (pending.dispatching && !preSend)
        ) {
          pending.outcome = 'failed';
          this.removeQueued(session, item);
          if (item.followUp)
            this.emit(
              session.id,
              item.followUp,
              'failed',
              'The message could not be sent to the provider.',
            );
        }
      }
      return {
        ok: false,
        code: pending.outcome === 'withdrawn' ? 'NOT_QUEUED' : 'TURN_CHANGED',
      };
    } finally {
      if (reservations.get(clientMessageId) === pending)
        reservations.delete(clientMessageId);
      if (
        !reservations.size &&
        this.agyReservations.get(session) === reservations
      )
        this.agyReservations.delete(session);
      release();
      this.deps.drainIfIdle(session);
    }
  }

  private async steerHeld(
    session: Session,
    clientMessageId: string,
  ): Promise<SteerQueuedFollowUpResult> {
    const queue = this.queues.get(session) ?? [];
    const index = this.index(session, clientMessageId);
    if (index < 0) return { ok: false, code: 'NOT_QUEUED' };
    const live = session.live;
    if (
      queue[index].input.userTypedSlash ||
      !live?.steer ||
      !live.capabilities().steer
    )
      return { ok: false, code: 'UNSUPPORTED' };
    const turnId = session.turnId;
    if (!session.busy || !turnId || session.stopRequested)
      return { ok: false, code: 'TURN_CHANGED' };
    // The message stays queued. The user sees that it waits for the next turn.
    if (this.deps.keepsOldPermission(session))
      return { ok: false, code: 'TURN_CHANGED' };
    const stopGeneration = this.stopGeneration(session);
    const [item] = queue.splice(index, 1);
    const pending: PendingSteer = { item };
    this.addPendingSteer(session, clientMessageId, pending);
    try {
      if (item.input.images?.length && !live.capabilities().images)
        throw new ProviderSessionChatAdapterError(
          'unsupported-option',
          'steer',
          {
            option: 'images',
          },
        );
      const input = {
        ...(await providerTurnInput(session, item.input, this.deps.realpath)),
        ...(item.clientMessageId && { clientMessageId: item.clientMessageId }),
        ...(item.inboundPeer && { inboundPeer: item.inboundPeer }),
      };
      // A refused change fails this steer through refuseHeld.
      let change = this.deps.pendingPermission(session);
      while (change) {
        await change.catch(() => {
          // degradation-audit: reported - the change caller receives its own rejection.
        });
        change = this.deps.pendingPermission(session);
      }
      // These waits are long. The user can stop, close or withdraw meanwhile.
      if (
        pending.settled ||
        session.closing ||
        session.stopRequested ||
        stopGeneration !== this.stopGeneration(session) ||
        session.turnId !== turnId ||
        session.live !== live
      )
        throw new ProviderSessionChatAdapterError('cancelled', 'steer');
      pending.submitted = true;
      await live.steer(input, turnId);
    } catch (error) {
      this.deletePendingSteer(session, clientMessageId, pending);
      if (pending.settled) {
        return {
          ok: false,
          code: pending.settled === 'withdrawn' ? 'NOT_QUEUED' : 'TURN_CHANGED',
        };
      }
      if (
        session.prepared.seed.profile === 'pi' &&
        error instanceof RpcUserError
      ) {
        pending.settled = 'failed';
        if (item.followUp)
          this.emit(session.id, item.followUp, 'failed', error.message);
        item.waiter?.reject(error);
        return { ok: false, code: 'UNSUPPORTED' };
      }
      this.deps.failure(error, 'steer');
      if (
        stopGeneration !== this.stopGeneration(session) ||
        session.stopRequested
      ) {
        pending.settled = 'failed';
        if (item.followUp)
          this.emit(
            session.id,
            item.followUp,
            'failed',
            'The turn was stopped.',
          );
        item.waiter?.reject(
          new ProviderSessionChatAdapterError('cancelled', 'steer'),
        );
        return { ok: false, code: 'TURN_CHANGED' };
      }
      pending.settled = 'failed';
      this.requeue(session, item, index);
      return { ok: false, code: 'TURN_CHANGED' };
    }
    this.deletePendingSteer(session, clientMessageId, pending);
    if (pending.settled) {
      return {
        ok: false,
        code: pending.settled === 'withdrawn' ? 'NOT_QUEUED' : 'TURN_CHANGED',
      };
    }
    pending.settled = 'steered';
    if (item.followUp) this.emit(session.id, item.followUp, 'steered');
    return { ok: true };
  }

  /**
   * A refused steer puts the follow-up back into the session's current queue
   * (the steer awaited: the turn may have ended, the queue drained or the
   * session closed meanwhile). A closed session fails it instead.
   */
  private requeue(
    session: Session,
    item: ProviderSessionQueuedTurn,
    index: number,
  ): void {
    if (session.closing || session.abort.signal.aborted) {
      if (item.followUp)
        this.emit(session.id, item.followUp, 'failed', 'The session ended.');
      item.waiter?.reject(
        new ProviderSessionChatAdapterError('unavailable', 'followUp'),
      );
      return;
    }
    const queue = this.queues.get(session) ?? [];
    queue.splice(Math.min(index, queue.length), 0, item);
    this.queues.set(session, queue);
    this.deps.drainIfIdle(session);
  }

  /** Report a follow-up admitted at once (nothing was running). */
  delivered(sessionId: SessionId, followUp: QueuedFollowUpSnapshot): void {
    this.emit(sessionId, followUp, 'delivered');
  }

  private enqueue(session: Session, item: ProviderSessionQueuedTurn): void {
    const queue = this.queues.get(session) ?? [];
    if (queue.length >= MAX_QUEUED_TURNS)
      throw new ProviderSessionChatAdapterError('busy', 'followUpQueueFull');
    queue.push(item);
    this.queues.set(session, queue);
  }

  private stopGeneration(session: Session): number {
    return this.stopGenerations.get(session) ?? 0;
  }

  private addPendingSteer(
    session: Session,
    clientMessageId: string,
    pending: PendingSteer,
  ): void {
    const steers =
      this.pendingSteers.get(session) ?? new Map<string, PendingSteer>();
    steers.set(clientMessageId, pending);
    this.pendingSteers.set(session, steers);
  }

  private deletePendingSteer(
    session: Session,
    clientMessageId: string,
    pending: PendingSteer,
  ): void {
    const steers = this.pendingSteers.get(session);
    if (steers?.get(clientMessageId) !== pending) return;
    steers.delete(clientMessageId);
    if (steers.size === 0) this.pendingSteers.delete(session);
  }

  private failEnded(session: Session, item: ProviderSessionQueuedTurn): void {
    if (item.followUp)
      this.emit(session.id, item.followUp, 'failed', 'The session ended.');
    item.waiter?.reject(
      new ProviderSessionChatAdapterError('unavailable', 'followUp'),
    );
  }

  private index(session: Session, clientMessageId: string): number {
    return (this.queues.get(session) ?? []).findIndex(
      (item) => item.followUp?.clientMessageId === clientMessageId,
    );
  }

  private emit(
    sessionId: SessionId,
    followUp: QueuedFollowUpSnapshot,
    state: QueuedFollowUpStateChange['state'],
    reason?: string,
  ): void {
    const change: QueuedFollowUpStateChange = {
      sessionId,
      clientMessageId: followUp.clientMessageId,
      state,
      ...(reason ? { reason } : {}),
    };
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch (error: unknown) {
        // degradation-audit: reported - one subscriber must not block queue
        // settlement or other subscribers.
        this.deps.logger.warn(
          '[ProviderSessionChatAdapter] follow-up listener failed',
          { error: error instanceof Error ? error.message : 'unknown' },
        );
      }
    }
  }
}
