import type {
  BotConversation,
  BotRolloverOutcome,
  BotRun,
  BotTranscriptEntry,
} from '@ptah-extension/shared';

export interface BotRolloverNotice {
  readonly outcome: BotRolloverOutcome;
  readonly message: string;
}

export const HISTORY_PAGE_SIZE = 25;
export const ACTIVE_POLL_INTERVAL_MS = 2_000;
export const IDLE_POLL_INTERVAL_MS = 5_000;
export const MAX_TRANSCRIPT_RETRY_ATTEMPTS = 5;
export const MAX_TRANSCRIPT_BACKOFF_POLLS = 4;

export interface TranscriptPageBound {
  readonly cursor: string;
  readonly limit: number;
  readonly minSeq: number;
  readonly maxSeq: number;
}

export interface FailedTranscriptRetry {
  readonly bound: TranscriptPageBound;
  readonly attempts: number;
  readonly nextPollTick: number;
  readonly requestSeq: number;
}

export interface CompletedTranscriptBound {
  readonly bound: TranscriptPageBound;
  readonly requestSeq: number;
}

/**
 * Refusal codes that `BotConversationService.message()` raises only after
 * `findRunByClientMessageId` confirms no run exists for `clientMessageId`,
 * and that cannot leave a stored row.
 */
const POST_LOOKUP_NONEXISTENCE_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'BOT_ROLLOVER_IN_PROGRESS',
  'TURN_IN_FLIGHT',
  'BOT_ACTIVE_WORK',
  'BOT_SESSION_OWNED',
]);

/**
 * Refusal codes that are definitive only when `clientMessageId` has no prior
 * uncertain submission (pre-persistence validation, host execution
 * availability, and non-message domain checks that cannot leave a stored row).
 *
 * Refusal codes that dispatch-time config re-resolution can raise after the
 * queued run is persisted (`BOT_POLICY_UNAVAILABLE`, `BOT_RESOURCE_MISSING`,
 * `BOT_RUNTIME_UNSUPPORTED`, `BOT_SCHEMA_UNSUPPORTED`, `BOT_DISABLED`,
 * `BOT_ARCHIVED`, `BOT_NOT_FOUND`, `UNAUTHORIZED_WORKSPACE`) are omitted so the
 * deduplication key is retained across retries.
 */
const DEFINITIVE_SEND_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'INVALID_PARAMS',
  'PROVIDER_SESSION_UNAVAILABLE',
  'BOT_SOURCE_INVALID',
  'BOT_RETENTION_UNAVAILABLE',
  ...POST_LOOKUP_NONEXISTENCE_REFUSAL_CODES,
]);

export function isConfirmedPostLookupNonExistenceRefusal(
  errorCode?: string,
): boolean {
  return (
    errorCode !== undefined &&
    POST_LOOKUP_NONEXISTENCE_REFUSAL_CODES.has(errorCode)
  );
}

/**
 * Retains the deduplication key for outcomes that may leave an accepted/queued
 * row on the backend (timeouts, unknown RPC errors, revision conflicts,
 * persistence failures, and dispatch-time config/state refusals), and — once
 * a key already has an uncertain attempt — across refusals raised before the
 * backend's `clientMessageId` lookup or while re-validating an existing queued
 * run.
 */
export function shouldRetainClientMessageId(
  errorCode?: string,
  hasUncertainAttempt = false,
): boolean {
  if (!errorCode) return true;
  if (hasUncertainAttempt) {
    return !POST_LOOKUP_NONEXISTENCE_REFUSAL_CODES.has(errorCode);
  }
  return !DEFINITIVE_SEND_REFUSAL_CODES.has(errorCode);
}

/**
 * A failed run with `startedAt === null` never began execution (for example,
 * a dispatch-time config/policy refusal persisted via `failQueuedRun`).
 */
export function isFailedNeverStartedRun(run: BotRun): boolean {
  return run.state === 'failed' && run.startedAt === null;
}

/**
 * Terminal run acknowledgements that never ran (`cancelled`, or `failed` with
 * `startedAt === null`) were not accepted for execution.
 */
export function isUnacceptedNeverStartedRun(run: BotRun): boolean {
  return run.state === 'cancelled' || isFailedNeverStartedRun(run);
}

export function hasRunsGap(
  existing: readonly BotRun[],
  incoming: readonly BotRun[],
): boolean {
  if (existing.length === 0 || incoming.length === 0) return false;
  const existingIds = new Set(existing.map((run) => run.id));
  if (incoming.some((run) => existingIds.has(run.id))) return false;
  const minIncomingSeq = Math.min(...incoming.map((run) => run.sequence));
  const maxExistingSeq = Math.max(...existing.map((run) => run.sequence));
  return minIncomingSeq > maxExistingSeq + 1;
}

export function pickDeeperCursor(
  a: string | null,
  b: string | null,
): string | null {
  if (a === null || b === null) return null;
  const numA = Number(a);
  const numB = Number(b);
  if (Number.isFinite(numA) && Number.isFinite(numB)) {
    return numA <= numB ? a : b;
  }
  return a;
}

export interface SuspendedTailCursor {
  readonly topSeq: number;
  readonly cursor: string | null;
}

export function mergeTopRunsPage(
  current: readonly BotRun[],
  currentCursor: string | null,
  suspendedTails: readonly SuspendedTailCursor[],
  incoming: readonly BotRun[],
  incomingCursor: string | null,
): {
  readonly runs: readonly BotRun[];
  readonly nextCursor: string | null;
  readonly suspendedTails: SuspendedTailCursor[];
} {
  if (current.length === 0) {
    return { runs: incoming, nextCursor: incomingCursor, suspendedTails: [] };
  }
  if (incoming.length === 0) {
    return {
      runs: current,
      nextCursor: currentCursor,
      suspendedTails: [...suspendedTails],
    };
  }
  const gap = incomingCursor !== null && hasRunsGap(current, incoming);
  if (gap) {
    const maxExistingSeq = Math.max(...current.map((run) => run.sequence));
    return {
      runs: mergeRunsNewestFirst(current, incoming),
      nextCursor: incomingCursor,
      suspendedTails: [
        ...suspendedTails,
        { topSeq: maxExistingSeq, cursor: currentCursor },
      ],
    };
  }
  return {
    runs: mergeRunsNewestFirst(current, incoming),
    nextCursor: pickDeeperCursor(currentCursor, incomingCursor),
    suspendedTails: [...suspendedTails],
  };
}

export function mergeLoadMorePage(
  current: readonly BotRun[],
  currentCursor: string | null,
  suspendedTails: readonly SuspendedTailCursor[],
  requestedCursor: string,
  incoming: readonly BotRun[],
  incomingCursor: string | null,
): {
  readonly runs: readonly BotRun[];
  readonly nextCursor: string | null;
  readonly suspendedTails: SuspendedTailCursor[];
} {
  const runs = mergeRunsNewestFirst(current, incoming);
  const minLoadedSeq =
    incoming.length > 0
      ? Math.min(...incoming.map((run) => run.sequence))
      : null;
  const tailIdx = suspendedTails.findIndex(
    (tail) => tail.cursor === requestedCursor,
  );
  if (tailIdx !== -1) {
    const target = suspendedTails[tailIdx];
    let tailNextCursor = incomingCursor;
    const remaining: SuspendedTailCursor[] = [];
    for (let i = 0; i < suspendedTails.length; i++) {
      if (i === tailIdx) continue;
      const other = suspendedTails[i];
      if (
        minLoadedSeq !== null &&
        other.topSeq < target.topSeq &&
        minLoadedSeq <= other.topSeq + 1
      ) {
        tailNextCursor = pickDeeperCursor(tailNextCursor, other.cursor);
      } else {
        remaining.push(other);
      }
    }
    remaining.push({ topSeq: target.topSeq, cursor: tailNextCursor });
    remaining.sort((a, b) => a.topSeq - b.topSeq);
    return { runs, nextCursor: currentCursor, suspendedTails: remaining };
  }

  let nextCursor =
    currentCursor === requestedCursor
      ? incomingCursor
      : pickDeeperCursor(currentCursor, incomingCursor);
  if (minLoadedSeq === null || suspendedTails.length === 0) {
    return { runs, nextCursor, suspendedTails: [...suspendedTails] };
  }
  const requestedSeq = Number(requestedCursor);
  const remaining: SuspendedTailCursor[] = [];
  for (const tail of suspendedTails) {
    const canBridge =
      (!Number.isFinite(requestedSeq) || tail.topSeq < requestedSeq) &&
      minLoadedSeq <= tail.topSeq + 1;
    if (canBridge) {
      nextCursor = pickDeeperCursor(nextCursor, tail.cursor);
    } else {
      remaining.push(tail);
    }
  }
  return { runs, nextCursor, suspendedTails: remaining };
}

export function computeTranscriptPageBound(
  runs: readonly BotRun[],
): TranscriptPageBound | null {
  if (runs.length === 0) return null;
  let minSeq = runs[0].sequence;
  let maxSeq = runs[0].sequence;
  for (let i = 1; i < runs.length; i++) {
    const seq = runs[i].sequence;
    if (seq < minSeq) minSeq = seq;
    if (seq > maxSeq) maxSeq = seq;
  }
  return {
    cursor: String(maxSeq + 1),
    limit: runs.length,
    minSeq,
    maxSeq,
  };
}

export type NextTranscriptPageDecision =
  | { readonly action: 'done' }
  | { readonly action: 'fail' }
  | {
      readonly action: 'fetch';
      readonly cursor: string;
      readonly cursorNum: number;
      readonly limit: number;
    };

/**
 * Evaluates whether a transcript bound still has uncovered older runs to fetch,
 * enforcing strictly decreasing integer cursors and one page per run at most.
 */
export function resolveNextTranscriptPage(
  bound: TranscriptPageBound,
  prevCursorNum: number,
  nextCursor: string | null,
  pagesFetched: number,
): NextTranscriptPageDecision {
  if (nextCursor === null) {
    return { action: 'done' };
  }
  const trimmed = nextCursor.trim();
  const nextCursorNum = Number(trimmed);
  if (trimmed.length === 0 || !Number.isInteger(nextCursorNum)) {
    return { action: 'fail' };
  }
  if (nextCursorNum <= bound.minSeq) {
    return { action: 'done' };
  }
  if (!Number.isFinite(prevCursorNum) || nextCursorNum >= prevCursorNum) {
    return { action: 'fail' };
  }
  // Each page of a consistent reader consumes at least one run of the bound,
  // so a bound of N runs needs at most N pages. More means a faulty reader.
  if (pagesFetched >= bound.limit) {
    return { action: 'fail' };
  }
  return {
    action: 'fetch',
    cursor: nextCursor,
    cursorNum: nextCursorNum,
    limit: nextCursorNum - bound.minSeq,
  };
}

export function mergeRunsNewestFirst(
  existing: readonly BotRun[],
  incoming: readonly BotRun[],
): BotRun[] {
  const byId = new Map<string, BotRun>();
  for (const run of existing) byId.set(run.id, run);
  for (const run of incoming) byId.set(run.id, run);
  return [...byId.values()].sort((a, b) => b.sequence - a.sequence);
}

export function mergeTranscriptEntriesWithFreshness(
  existing: ReadonlyMap<string, readonly BotTranscriptEntry[]>,
  freshness: Map<string, number>,
  incoming: readonly BotTranscriptEntry[],
  requestSeq: number,
): ReadonlyMap<string, readonly BotTranscriptEntry[]> {
  if (incoming.length === 0) return existing;
  const grouped = new Map<string, BotTranscriptEntry[]>();
  for (const entry of incoming) {
    let bucket = grouped.get(entry.runId);
    if (!bucket) {
      bucket = [];
      grouped.set(entry.runId, bucket);
    }
    bucket.push(entry);
  }
  let next: Map<string, readonly BotTranscriptEntry[]> | null = null;
  for (const [runId, entries] of grouped) {
    const prevSeq = freshness.get(runId) ?? 0;
    if (requestSeq < prevSeq) {
      continue;
    }
    freshness.set(runId, requestSeq);
    next ??= new Map(existing);
    next.set(runId, entries);
  }
  return next ?? existing;
}

export function recordFailedTranscriptPage(
  failedPages: Map<string, FailedTranscriptRetry>,
  bound: TranscriptPageBound,
  pollTickCount: number,
  requestSeq: number,
  completedBounds?: ReadonlyMap<string, CompletedTranscriptBound>,
): void {
  const boundKey = `${bound.cursor}:${bound.limit}`;
  if (completedBounds) {
    const exactCompleted = completedBounds.get(boundKey);
    if (exactCompleted && exactCompleted.requestSeq > requestSeq) {
      return;
    }
    for (const completed of completedBounds.values()) {
      if (
        completed.requestSeq > requestSeq &&
        completed.bound.minSeq <= bound.minSeq &&
        completed.bound.maxSeq >= bound.maxSeq
      ) {
        return;
      }
    }
  }
  const existing = failedPages.get(boundKey);
  if (existing && existing.requestSeq > requestSeq) {
    return;
  }
  const attempts = (existing?.attempts ?? 0) + 1;
  if (attempts >= MAX_TRANSCRIPT_RETRY_ATTEMPTS) {
    failedPages.set(boundKey, {
      bound,
      attempts: MAX_TRANSCRIPT_RETRY_ATTEMPTS,
      nextPollTick: Number.POSITIVE_INFINITY,
      requestSeq,
    });
    return;
  }
  const delayPolls = Math.min(
    MAX_TRANSCRIPT_BACKOFF_POLLS,
    2 ** (attempts - 1),
  );
  failedPages.set(boundKey, {
    bound,
    attempts,
    nextPollTick: pollTickCount + delayPolls,
    requestSeq,
  });
}

export function clearCoveredTranscriptFailures(
  failedPages: Map<string, FailedTranscriptRetry>,
  bound: TranscriptPageBound,
  requestSeq: number,
  completedBounds?: Map<string, CompletedTranscriptBound>,
): void {
  const boundKey = `${bound.cursor}:${bound.limit}`;
  if (completedBounds) {
    const prevCompleted = completedBounds.get(boundKey);
    if (!prevCompleted || prevCompleted.requestSeq < requestSeq) {
      completedBounds.set(boundKey, { bound, requestSeq });
    }
    for (const [key, entry] of completedBounds) {
      if (
        key !== boundKey &&
        entry.requestSeq <= requestSeq &&
        bound.minSeq <= entry.bound.minSeq &&
        bound.maxSeq >= entry.bound.maxSeq
      ) {
        completedBounds.delete(key);
      }
    }
  }
  const exact = failedPages.get(boundKey);
  if (exact && exact.requestSeq <= requestSeq) {
    failedPages.delete(boundKey);
  }
  for (const [key, entry] of failedPages) {
    if (
      entry.requestSeq <= requestSeq &&
      bound.minSeq <= entry.bound.minSeq &&
      bound.maxSeq >= entry.bound.maxSeq
    ) {
      failedPages.delete(key);
    }
  }
}

export function buildAssistantRepliesByRunId(
  transcriptByRunId: ReadonlyMap<string, readonly BotTranscriptEntry[]>,
): ReadonlyMap<string, string> {
  const replies = new Map<string, string>();
  for (const [runId, entries] of transcriptByRunId) {
    const assistantParts = entries
      .filter(
        (entry) => entry.role === 'assistant' && entry.text.trim().length > 0,
      )
      .map((entry) => entry.text);
    if (assistantParts.length > 0) {
      replies.set(runId, assistantParts.join('\n\n'));
    }
  }
  return replies;
}

export function computeRunsSignature(runs: readonly BotRun[]): string {
  return runs
    .slice(0, HISTORY_PAGE_SIZE)
    .map((run) => `${run.id}:${run.state}`)
    .join('|');
}

export function resolveConversationPollMode(
  botId: string | null,
  workspaceRoot: string | null,
  conversation: BotConversation | null,
  rollingOver: boolean,
): 'none' | 'active' | 'idle' {
  if (!botId || !workspaceRoot || !conversation) {
    return 'none';
  }
  if (
    rollingOver ||
    conversation.phase === 'working' ||
    conversation.phase === 'rolling-over'
  ) {
    return 'active';
  }
  return 'idle';
}

/** True while a conversation has a run in flight, queued work or a rollover. */
export function conversationHasActiveWork(
  conversation: BotConversation | null,
  rollingOver: boolean,
): boolean {
  return (
    conversation !== null &&
    (rollingOver ||
      conversation.phase === 'working' ||
      conversation.phase === 'rolling-over' ||
      conversation.activeRun !== null ||
      conversation.queued.length > 0)
  );
}
