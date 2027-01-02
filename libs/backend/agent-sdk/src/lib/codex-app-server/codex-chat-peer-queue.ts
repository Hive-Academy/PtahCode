import type { Logger } from '@ptah-extension/vscode-core';
import type { CodexChatSession } from './codex-chat-turn-stream';
import { isCodexSpawnRefusal } from '@ptah-extension/codex-runtime';
import { CodexChatAdapterError } from './codex-chat-adapter-error';
import { SessionAdmissionRefusedError } from '../errors/session-admission-refused.error';
import type {
  QueuedFollowUpSnapshot,
  SteerQueuedFollowUpResult,
} from '@ptah-extension/shared';

const MAX_PEER_MESSAGES = 32;
type QueueSession = Pick<
  CodexChatSession,
  'busy' | 'blocked' | 'closing' | 'abort'
>;

interface PeerMessage {
  run(): Promise<void>;
  resolve(): void;
  reject(error: Error): void;
  admissionId: string | undefined;
  onQueued?: () => void;
  admitted: boolean;
  idle: boolean;
  followUp?: QueuedFollowUpSnapshot;
  threadId?: string;
  state?: (
    state: 'delivered' | 'withdrawn' | 'failed' | 'steered',
    reason?: string,
  ) => void;
  steering?: boolean;
}

/** Starts one peer turn at a time; admission settles the caller, idle advances FIFO. */
export class CodexChatPeerQueue {
  private readonly queued = new Map<QueueSession, PeerMessage[]>();
  private readonly active = new Map<QueueSession, PeerMessage>();
  private readonly receipts = new WeakMap<
    QueueSession,
    Map<
      string,
      {
        fingerprint: string;
        state: 'queued' | 'delivered' | 'withdrawn' | 'failed' | 'steered';
      }
    >
  >();

  constructor(private readonly logger: Logger) {}

  hasPending(session: QueueSession): boolean {
    return (
      this.active.has(session) || (this.queued.get(session)?.length ?? 0) > 0
    );
  }

  /**
   * Messages that wait for a turn: every queued entry, plus a started entry
   * whose turn the runtime has not admitted yet. An admitted entry is the
   * running turn, not queued input.
   */
  pendingCount(session: QueueSession): number {
    const starting = this.active.get(session);
    return (
      (this.queued.get(session)?.length ?? 0) +
      (starting && !starting.admitted ? 1 : 0)
    );
  }

  enqueueFollowUp(
    session: QueueSession,
    threadId: string,
    snapshot: QueuedFollowUpSnapshot,
    run: () => Promise<void>,
    state: NonNullable<PeerMessage['state']>,
  ): { accepted: boolean; admitted?: Promise<void> } {
    if (session.closing || session.abort.signal.aborted)
      throw new CodexChatAdapterError('unavailable', 'followUp');
    const receipts =
      this.receipts.get(session) ??
      new Map<
        string,
        {
          fingerprint: string;
          state: 'queued' | 'delivered' | 'withdrawn' | 'failed' | 'steered';
        }
      >();
    this.receipts.set(session, receipts);
    const fingerprint = JSON.stringify([
      snapshot.content,
      snapshot.files ?? [],
      snapshot.images ?? [],
    ]);
    const existing = receipts.get(snapshot.clientMessageId);
    if (existing) {
      if (
        existing.fingerprint !== fingerprint ||
        existing.state === 'withdrawn' ||
        existing.state === 'failed'
      )
        throw new CodexChatAdapterError('unavailable', 'FOLLOW_UP_ID_CONFLICT');
      return { accepted: false };
    }
    const pending = this.queued.get(session) ?? [];
    if (pending.length + Number(this.active.has(session)) >= MAX_PEER_MESSAGES)
      throw new CodexChatAdapterError('busy', 'followUpQueueFull');
    let resolveAdmission!: () => void;
    let rejectAdmission!: (error: Error) => void;
    const admitted = new Promise<void>((resolve, reject) => {
      resolveAdmission = resolve;
      rejectAdmission = reject;
    });
    // Held entries have no waiting caller after enqueue returns.
    // degradation-audit: reported - a rejected admission reaches the user through the entry's state callback.
    void admitted.catch(() => undefined);
    pending.push({
      run,
      resolve: resolveAdmission,
      reject: rejectAdmission,
      admitted: false,
      idle: false,
      admissionId: undefined,
      followUp: snapshot,
      threadId,
      state: (next, reason) => {
        receipts.get(snapshot.clientMessageId)!.state = next;
        state(next, reason);
      },
    });
    this.queued.set(session, pending);
    receipts.set(snapshot.clientMessageId, { fingerprint, state: 'queued' });
    this.startNext(session);
    return { accepted: true, admitted };
  }

  listFollowUps(session: QueueSession): readonly QueuedFollowUpSnapshot[] {
    return (this.queued.get(session) ?? []).flatMap((entry) =>
      entry.followUp && !entry.steering ? [entry.followUp] : [],
    );
  }

  withdrawFollowUp(session: QueueSession, clientMessageId: string): boolean {
    const pending = this.queued.get(session);
    const index =
      pending?.findIndex(
        (entry) => entry.followUp?.clientMessageId === clientMessageId,
      ) ?? -1;
    if (!pending || index < 0 || pending[index].steering) return false;
    const [entry] = pending.splice(index, 1);
    entry.state?.('withdrawn');
    return true;
  }

  async steerFollowUp(
    session: QueueSession,
    clientMessageId: string,
    steer: (
      snapshot: QueuedFollowUpSnapshot,
    ) => Promise<SteerQueuedFollowUpResult>,
  ): Promise<SteerQueuedFollowUpResult> {
    const entry = this.findQueued(session, clientMessageId);
    if (!entry || entry.steering) return { ok: false, code: 'NOT_QUEUED' };
    entry.steering = true;
    try {
      const result = await steer(entry.followUp!);
      if (
        (result.ok || result.code === 'DELIVERY_UNCERTAIN') &&
        this.findQueued(session, clientMessageId) === entry
      ) {
        const pending = this.queued.get(session)!;
        pending.splice(pending.indexOf(entry), 1);
        entry.state?.(result.ok ? 'steered' : 'delivered');
      }
      return result;
    } finally {
      entry.steering = false;
      this.startNext(session);
    }
  }

  private findQueued(
    session: QueueSession,
    id: string,
  ): PeerMessage | undefined {
    return this.queued
      .get(session)
      ?.find((entry) => entry.followUp?.clientMessageId === id);
  }

  /**
   * `onQueued` runs once, only when the message waits behind a turn or earlier
   * input. The promise still settles at admission.
   */
  send(
    session: QueueSession,
    run: () => Promise<void>,
    admissionId?: string,
    onQueued?: () => void,
  ): Promise<void> {
    if (session.closing || session.abort.signal.aborted) {
      return Promise.reject(
        admissionId
          ? new SessionAdmissionRefusedError('session-ended', admissionId)
          : new CodexChatAdapterError('unavailable', 'peerMessage'),
      );
    }
    if (
      admissionId &&
      (session.busy || session.blocked || this.hasPending(session))
    )
      return Promise.reject(
        new SessionAdmissionRefusedError('busy', admissionId),
      );
    const pending = this.queued.get(session) ?? [];
    if (pending.length + Number(this.active.has(session)) >= MAX_PEER_MESSAGES)
      return Promise.reject(
        admissionId
          ? new SessionAdmissionRefusedError('busy', admissionId)
          : new CodexChatAdapterError('busy', 'peerQueueFull'),
      );

    let entry!: PeerMessage;
    const result = new Promise<void>((resolve, reject) => {
      entry = {
        run,
        resolve,
        reject,
        admitted: false,
        idle: false,
        admissionId,
        onQueued,
      };
    });
    pending.push(entry);
    this.queued.set(session, pending);
    this.startNext(session);
    this.reportHeld(session, entry);
    return result;
  }

  private reportHeld(session: QueueSession, entry: PeerMessage): void {
    if (!this.queued.get(session)?.includes(entry)) return;
    const onQueued = entry.onQueued;
    entry.onQueued = undefined;
    try {
      onQueued?.();
    } catch (error: unknown) {
      // degradation-audit: reported - a failing callback must not reject or lose
      // the held message.
      this.logger.warn('[CodexChatAdapter] onQueued callback failed', {
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  onIdle(session: QueueSession): void {
    if (session.closing || session.abort.signal.aborted) {
      this.rejectPending(session);
      return;
    }
    const active = this.active.get(session);
    if (active) {
      active.idle = true;
      if (active.admitted) this.finish(session, active);
    } else {
      this.startNext(session);
    }
  }

  rejectPending(session: QueueSession): void {
    const pending = this.queued.get(session) ?? [];
    const active = this.active.get(session);
    if (active && !active.admitted) pending.unshift(active);
    this.queued.delete(session);
    this.active.delete(session);
    for (const entry of pending) {
      const error = entry.admissionId
        ? new SessionAdmissionRefusedError('session-ended', entry.admissionId)
        : new CodexChatAdapterError('unavailable', 'peerMessage');
      this.logger.error(
        '[CodexChatAdapter] Queued peer message rejected: session unavailable.',
        error,
      );
      entry.reject(error);
      entry.state?.(
        'failed',
        'Session ended before the follow-up was delivered.',
      );
    }
  }

  private startNext(session: QueueSession): void {
    if (this.active.has(session) || session.busy) return;
    if (session.closing || session.abort.signal.aborted) {
      this.rejectPending(session);
      return;
    }
    if (session.blocked) return;
    const pending = this.queued.get(session);
    if (pending?.[0]?.steering) return;
    const entry = pending?.shift();
    if (!entry) {
      this.queued.delete(session);
      return;
    }
    this.active.set(session, entry);
    void Promise.resolve()
      .then(() => {
        if (this.active.get(session) !== entry) return;
        return entry.run();
      })
      .then(
        () => {
          if (this.active.get(session) !== entry) return;
          entry.admitted = true;
          entry.resolve();
          entry.state?.('delivered');
          if (entry.idle || !session.busy) this.finish(session, entry);
        },
        (error: unknown) => {
          if (this.active.get(session) !== entry) return;
          if (
            error instanceof CodexChatAdapterError &&
            error.code === 'busy' &&
            error.operation === 'turn' &&
            !entry.admissionId &&
            !session.closing &&
            !session.abort.signal.aborted
          ) {
            // A non-queue turn claimed busy after this entry was selected.
            // Restore the head and wait for that turn's release notification.
            this.active.delete(session);
            entry.idle = false;
            this.queued.get(session)?.unshift(entry);
            this.startNext(session);
            this.reportHeld(session, entry);
            return;
          }
          entry.admitted = true;
          if (
            entry.admissionId &&
            error instanceof CodexChatAdapterError &&
            error.operation === 'turn' &&
            (error.code === 'busy' || error.code === 'unavailable')
          ) {
            entry.reject(
              new SessionAdmissionRefusedError(
                session.closing || session.abort.signal.aborted
                  ? 'session-ended'
                  : 'busy',
                entry.admissionId,
                { cause: error },
              ),
            );
          } else {
            // A desktop-grant spawn refusal keeps its own code for the caller.
            entry.reject(
              error instanceof CodexChatAdapterError ||
                isCodexSpawnRefusal(error)
                ? error
                : new CodexChatAdapterError('runtime-failed', 'peerMessage', {
                    cause: error,
                  }),
            );
          }
          entry.state?.('failed', 'The follow-up could not be delivered.');
          if (entry.idle || !session.busy) this.finish(session, entry);
        },
      );
  }

  private finish(session: QueueSession, entry: PeerMessage): void {
    if (this.active.get(session) !== entry) return;
    this.active.delete(session);
    this.startNext(session);
  }
}
