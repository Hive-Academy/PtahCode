import type { ProfileContext } from './profile-dispatch';
import type { WorkRegistry } from './work-registry';
import { computeCommandFingerprint, refKey } from './work-journal';
import type { Answer, EngineHandle, Emit } from './engine-admission';
import {
  CardSchema,
  IdSchema,
  type Command,
  type Id,
  type Ref,
  type Receipt,
  type Card,
  type Failure,
} from '@ptah-extension/worker-protocol';
import type {
  ISdkPermissionHandler,
  PermissionRequest,
  PermissionResponse,
} from '@ptah-extension/shared';
import { SessionLogWriter } from './session-log-writer';

export class PermissionAnswerError extends Error {
  readonly code = 'ALREADY_ANSWERED';
  constructor() {
    super('The permission request was already answered or expired.');
  }
}

export function assertManualApproval(
  argv: readonly string[],
  autoApprove: string | undefined,
): void {
  if (argv.includes('--auto-approve') || autoApprove === 'true')
    throw new Error(
      'The worker requires manual approval for remote permission requests.',
    );
}

/**
 * How long a remote session's permission request waits for the controller
 * before the worker denies it (decision 27; supersedes `timeoutAt: 0` for
 * sessions a worker serves). Local, non-worker sessions keep their own policy.
 */
export const REMOTE_PERMISSION_TIMEOUT_MS = 60_000;

/** Diagnostic reason when the controller did not answer in time. */
export const REMOTE_PERMISSION_TIMEOUT_REASON =
  'No answer from the controller within 60 s';

/** `by` of the `worker:permission.answered` record an expiry writes. */
export const REMOTE_PERMISSION_TIMEOUT_BY = 'Worker timeout';

/**
 * The deadline a worker enforces for `request`: 60 s after it was raised, or
 * the engine's own deadline when that is earlier. A request without a usable
 * timestamp counts from `now`.
 */
export function remotePermissionDeadline(
  request: Pick<PermissionRequest, 'timestamp' | 'timeoutAt'>,
  now: number = Date.now(),
): number {
  const createdAt =
    Number.isFinite(request.timestamp) && request.timestamp > 0
      ? request.timestamp
      : now;
  const deadline = createdAt + REMOTE_PERMISSION_TIMEOUT_MS;
  return Number.isFinite(request.timeoutAt) && request.timeoutAt > 0
    ? Math.min(request.timeoutAt, deadline)
    : deadline;
}

/**
 * The forwarded copy of a `permission:request` payload, carrying the worker's
 * deadline as `timeoutAt` so the controller can show a countdown. Anything
 * that is not a request record passes through unchanged.
 */
export function withRemotePermissionDeadline(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null) return payload;
  const record = payload as Record<string, unknown>;
  if (typeof record['timestamp'] !== 'number') return payload;
  const timeoutAt =
    typeof record['timeoutAt'] === 'number' ? record['timeoutAt'] : 0;
  return {
    ...record,
    timeoutAt: remotePermissionDeadline({
      timestamp: record['timestamp'],
      timeoutAt,
    }),
  };
}

export interface PendingPermissionOptions {
  /** The session log that receives the expiry's `worker:permission.answered`. */
  findWriter?: (sessionId: string) => SessionLogWriter | undefined;
  /** Runs after a request expired, so the caller can drop its own routing. */
  onExpired?: (requestId: string, sessionId: string) => void;
}

interface Pending {
  /** Unset while the request is held for a start whose session is unknown. */
  sessionId?: string;
  /** Tab of the start a held request waits on. */
  tabId?: string;
  request: PermissionRequest;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Consumes the request right after the SDK accepts the reply, with no await
 * in between, so concurrent replies cannot both win. A refused reply leaves
 * the request pending. Each request is denied when its deadline passes
 * unanswered.
 */
export class PendingPermissionIndex {
  private readonly pending = new Map<string, Pending>();
  constructor(
    private readonly handler: ISdkPermissionHandler,
    private readonly options: PendingPermissionOptions = {},
  ) {}

  add(request: PermissionRequest, sessionFromTab?: string): void {
    const sessionId = request.sessionId ?? sessionFromTab;
    if (!sessionId) return;
    this.take(request.id);
    this.pending.set(request.id, {
      sessionId,
      request,
      timer: this.startTimer(request),
    });
  }

  /**
   * Holds a request raised by a start whose session ID is not resolved yet.
   * Its deadline runs from now on; `bindTab` attaches it to the session
   * without restarting the clock.
   */
  hold(request: PermissionRequest, tabId: string): void {
    this.take(request.id);
    this.pending.set(request.id, {
      tabId,
      request,
      timer: this.startTimer(request),
    });
  }

  /** Number of requests held for `tabId`. */
  heldCount(tabId: string): number {
    let count = 0;
    for (const entry of this.pending.values())
      if (!entry.sessionId && entry.tabId === tabId) count++;
    return count;
  }

  /** Binds the requests held for `tabId` to its session; returns their IDs. */
  bindTab(tabId: string, sessionId: string): string[] {
    const bound: string[] = [];
    for (const [id, entry] of this.pending)
      if (!entry.sessionId && entry.tabId === tabId) {
        entry.sessionId = sessionId;
        bound.push(id);
      }
    return bound;
  }

  /**
   * Denies now the requests held for `tabId`: its start ended without a
   * session, so no controller can answer them.
   */
  denyHeld(tabId: string): void {
    for (const [id, entry] of this.pending) {
      if (!entry.sessionId && entry.tabId === tabId) {
        this.take(id);
        this.handler.cancelRequest?.(
          id,
          'host-teardown',
          'Session start ended without a session',
        );
      }
    }
  }

  remove(requestId: string): void {
    this.take(requestId);
  }
  clearSession(sessionId: string): void {
    for (const [id, entry] of this.pending)
      if (entry.sessionId === sessionId) this.take(id);
  }
  /** Worker shutdown: stops every timer without answering. */
  dispose(): void {
    for (const id of [...this.pending.keys()]) this.take(id);
  }

  async answer(
    sessionId: string,
    response: PermissionResponse,
    by: string,
    writer: Pick<SessionLogWriter, 'enqueue'>,
  ): Promise<void> {
    if (response.decision !== 'allow' && response.decision !== 'deny')
      throw new PermissionAnswerError();
    const entry = this.pending.get(response.id);
    if (!entry || entry.sessionId !== sessionId)
      throw new PermissionAnswerError();
    // The handler can refuse the answer by throwing (an agent controls the
    // desktop). The entry and its timer stay then, so the answer can be sent
    // again and the deadline still closes the request.
    const handled = this.handler.handleResponse(response.id, response);
    this.take(response.id);
    if (!handled) throw new PermissionAnswerError();
    await writer.enqueue('worker:permission.answered', {
      requestId: response.id,
      decision: response.decision,
      by,
    });
  }

  private startTimer(
    request: PermissionRequest,
  ): ReturnType<typeof setTimeout> {
    const delay = Math.max(0, remotePermissionDeadline(request) - Date.now());
    const timer = setTimeout(() => this.expire(request.id), delay);
    // A pending prompt must not keep the worker process alive on its own.
    timer.unref?.();
    return timer;
  }

  /** Removes a request and stops its timer; returns what was pending. */
  private take(requestId: string): Pending | undefined {
    const entry = this.pending.get(requestId);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    return entry;
  }

  private expire(requestId: string): void {
    const entry = this.take(requestId);
    if (!entry) return;
    this.handler.cancelRequest?.(
      requestId,
      'host-timeout',
      REMOTE_PERMISSION_TIMEOUT_REASON,
    );
    // A held request has no session: no routing and no log to write to.
    if (!entry.sessionId) return;
    this.options.onExpired?.(requestId, entry.sessionId);
    const writer = this.options.findWriter?.(entry.sessionId);
    // degradation-audit: reported - an append failure degrades the writer,
    // which aborts the turn and sends subscribers ctl session-state.
    writer
      ?.enqueue('worker:permission.answered', {
        requestId,
        decision: 'deny',
        by: REMOTE_PERMISSION_TIMEOUT_BY,
      })
      .catch(() => undefined);
  }
}

/** Validate against the registered request, never against client-supplied metadata. */
function answerBlocker(card: Card, value: Answer): Failure['code'] | undefined {
  if (card.outcome) return 'ALREADY_ANSWERED';
  if (card.deadline !== null && card.deadline <= Date.now()) return 'EXPIRED';
  if (card.kind === 'permission') {
    if (!('decision' in value) || (value.decision === 'always' && !card.always))
      return 'INVALID_PARAMS';
  } else if (
    !card.answerable ||
    !('answers' in value) ||
    card.questions.some((q) => !Object.hasOwn(value.answers, q.question))
  )
    return 'INVALID_PARAMS';
  return undefined;
}
export async function recordEngineCard(
  registry: WorkRegistry,
  ref: Ref,
  value: Card,
): Promise<void> {
  const card = CardSchema.parse(value);
  if (refKey(card) !== refKey(ref)) throw new Error('Wrong card owner');
  const previous = registry.getWorkEntry(ref)?.cards.get(card.requestId);
  if (previous && previous.card.kind !== card.kind)
    throw new Error('Request kind changed');
  if (!previous) await registry.registerCard({ ...card, outcome: null });
  if (card.outcome && !previous?.card.outcome) {
    const won =
      card.outcome.source === 'client' &&
      previous?.claimCommand?.operationId === card.outcome.operationId;
    await registry.settleCard({
      ref,
      requestId: card.requestId,
      outcome: card.outcome,
      winningCommand: won ? previous?.claimCommand : null,
      actorKey: won ? previous?.claimActorKey : '',
    });
  }
}
export async function answerEngineCard(
  registry: WorkRegistry,
  handleFor: (ref: Ref) => EngineHandle | undefined,
  emit: Emit,
  displayName: string,
  p: Command & Ref & { requestId: Id },
  value: Answer,
  context: ProfileContext,
): Promise<Receipt> {
  const ref = {
    workspaceId: p.workspaceId,
    workId: p.workId,
    generation: p.generation,
  };
  const cmd = { operationId: p.operationId, controllerId: p.controllerId };
  const kind = 'answers' in value ? 'question' : 'permission';
  const fingerprint = computeCommandFingerprint(kind + '.respond', ref, p);
  const { actorKey } = context;

  const result = await registry.journal.withLock(async (tx) => {
    await context.check();
    const scope = { workspaceId: ref.workspaceId };
    if (tx.inspectCommand(cmd).kind !== 'missing')
      return tx.claim(cmd, fingerprint, scope);
    const handle = handleFor(ref);
    const card = tx.getWorkEntry(ref)?.cards.get(p.requestId)?.card;
    const blocked = card ? answerBlocker(card, value) : 'STALE';
    if (!handle || blocked || !actorKey)
      return tx.recordRefused(cmd, fingerprint, scope, {
        code: blocked ?? 'STALE',
        reason: 'Answer is not eligible',
      });
    const claimed = await tx.claimAnswer({
      command: cmd,
      fingerprint,
      ref,
      requestId: p.requestId,
      answerKind: kind,
      actorKey,
      displayName,
    });
    if (claimed.status !== 'claimed') return claimed.receipt;
    return { handle, actorKey };
  });
  if (!('handle' in result)) return result;
  await context.check();
  const current = registry.getWorkEntry(ref)?.cards.get(p.requestId);
  if (
    handleFor(ref) === result.handle &&
    current?.answerDelivery === 'claimed' &&
    !answerBlocker(current.card, value)
  ) {
    const card = await result.handle.answer(p.requestId, value, {
      operationId: p.operationId,
      actorKey: IdSchema.parse(result.actorKey),
      displayName,
    });
    if (card.requestId !== p.requestId || card.kind !== kind || !card.outcome)
      throw new Error('Invalid answer confirmation');
    await emit(card);
  }
  return (
    registry.journal.getReceipt(cmd) ?? {
      state: 'unknown',
      operationId: p.operationId,
      work: ref,
    }
  );
}
