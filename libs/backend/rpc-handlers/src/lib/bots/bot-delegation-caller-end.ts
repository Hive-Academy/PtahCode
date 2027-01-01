import type { SessionLifecycleManager } from '@ptah-extension/agent-sdk';
import type { BotDelegationService } from '@ptah-extension/bots';
import type { BotRunRepository } from '@ptah-extension/persistence-sqlite';
import type { Logger } from '@ptah-extension/vscode-core';

/**
 * Time for a session to register again. A slash command and a configuration
 * change replace the query of a session that goes on.
 */
export const BOT_CALLER_END_GRACE_MS = 5_000;

/** Delays before each retry of a stop that failed. */
export const BOT_CALLER_END_RETRY_DELAYS_MS = [5_000, 15_000, 45_000] as const;

/** Delays before each of the first retries to fail the runs and end their sessions. */
const FAIL_RETRY_DELAYS_MS = Array.from(
  { length: 3 },
  () => BOT_CALLER_END_RETRY_DELAYS_MS[2],
);

/**
 * Delay between the later retries. They go on until the write works, the
 * caller is live again or the watch is disposed, so a failed run never keeps
 * a session that nobody owns.
 */
export const BOT_CALLER_END_LONG_RETRY_MS = 300_000;

export interface BotDelegationCallerEndDependencies {
  readonly lifecycle: Pick<
    SessionLifecycleManager,
    'find' | 'onRecordRemoved' | 'onRealSessionIdRebound'
  >;
  readonly runs: Pick<BotRunRepository, 'countDelegationRuns'>;
  readonly delegation: () => Pick<
    BotDelegationService,
    'stopDelegationsOfCaller' | 'failDelegationsOfCaller'
  >;
  readonly logger: Pick<Logger, 'error'>;
}

/**
 * Stops the delegated runs of a chat session that ended. A caller can be known
 * by its tab id or by its SDK session id, so both are checked. Until the stop,
 * the permission gate denies every call of these runs, because the limits of
 * an ended caller cannot be read. A failed stop is retried a few times; then
 * the runs get a visible failed state and their sessions end, which is also
 * retried, so none goes on without an owner. An SDK session id that a live session replaces with a new
 * one ends like a caller. Returns the disposer of the subscriptions and timers.
 */
export function stopDelegationsWhenCallerEnds(
  deps: BotDelegationCallerEndDependencies,
): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Callers with a run that is not failed yet or a session that goes on. */
  const unfinished = new Set<string>();
  let disposed = false;

  const logFailure = (message: string, error: unknown): void => {
    deps.logger.error(
      `[BotDelegationCallerEnd] ${message}`,
      error instanceof Error ? error : new Error(String(error)),
    );
  };
  const hasOwnerlessRuns = (callerSessionId: string): boolean =>
    deps.lifecycle.find(callerSessionId) === undefined &&
    (unfinished.has(callerSessionId) ||
      deps.runs.countDelegationRuns({ callerSessionId }) > 0);

  const schedule = (
    id: string,
    delayMs: number,
    step: () => Promise<void>,
  ): void => {
    clearTimeout(timers.get(id));
    const timer = setTimeout(() => {
      timers.delete(id);
      void step();
    }, delayMs);
    timer.unref?.();
    timers.set(id, timer);
  };

  // The caller ended again meanwhile: that end started its own attempts.
  const isSuperseded = (id: string): boolean => disposed || timers.has(id);

  const failVisibly = async (id: string, attempt: number): Promise<void> => {
    try {
      if (!hasOwnerlessRuns(id)) return;
      const failed = await deps.delegation().failDelegationsOfCaller(id);
      unfinished.delete(id);
      if (failed.length === 0) return;
      logFailure(
        'Gave up stopping the delegated runs of an ended session',
        new Error(
          `${failed.length} bot tasks were marked as failed or had their session ended.`,
        ),
      );
    } catch (error: unknown) {
      // degradation-audit: reported — retried; the last attempt logs its error
      unfinished.add(id);
      if (isSuperseded(id)) return;
      const retryDelayMs = FAIL_RETRY_DELAYS_MS[attempt];
      if (retryDelayMs === undefined) {
        // Logged once, when the short retries are used up.
        if (attempt === FAIL_RETRY_DELAYS_MS.length) {
          logFailure(
            'Failed to mark the delegated runs of an ended session as failed',
            error,
          );
        }
        schedule(id, BOT_CALLER_END_LONG_RETRY_MS, () =>
          failVisibly(id, attempt + 1),
        );
        return;
      }
      schedule(id, retryDelayMs, () => failVisibly(id, attempt + 1));
    }
  };

  const stopFor = async (id: string, attempt: number): Promise<void> => {
    try {
      if (!hasOwnerlessRuns(id)) return;
      // Stopping can settle the last run before its session ends.
      unfinished.add(id);
      const { failedConversationIds } = await deps
        .delegation()
        .stopDelegationsOfCaller(id);
      if (failedConversationIds.length === 0) {
        unfinished.delete(id);
        return;
      }
      throw new Error(
        `${failedConversationIds.length} bot tasks could not be stopped.`,
      );
    } catch (error: unknown) {
      logFailure(
        'Failed to stop the delegated runs of an ended session',
        error,
      );
    }
    if (isSuperseded(id)) return;
    const retryDelayMs = BOT_CALLER_END_RETRY_DELAYS_MS[attempt];
    if (retryDelayMs === undefined) await failVisibly(id, 0);
    else schedule(id, retryDelayMs, () => stopFor(id, attempt + 1));
  };

  const watchEndOf = (id: string): void =>
    schedule(id, BOT_CALLER_END_GRACE_MS, () => stopFor(id, 0));

  const unsubscribers = [
    deps.lifecycle.onRecordRemoved(({ tabId, realSessionId }) => {
      for (const id of new Set([tabId, realSessionId])) {
        if (id !== null) watchEndOf(id);
      }
    }),
    deps.lifecycle.onRealSessionIdRebound(({ oldSessionId }) =>
      watchEndOf(oldSessionId),
    ),
  ];
  return () => {
    disposed = true;
    for (const unsubscribe of unsubscribers) unsubscribe();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    unfinished.clear();
  };
}
