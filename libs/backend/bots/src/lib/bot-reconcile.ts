import {
  BotRunRepositoryError,
  type BotRunRepository,
} from '@ptah-extension/persistence-sqlite';
import {
  logInternalBotFailure,
  type BotDiagnosticLogger,
} from './bot-error-sanitization';
import type { BotHostIdentity, BotSessionHostPort } from './bot-ports';

export interface BotReconcileResult {
  readonly interruptedRuns: number;
  readonly activeOtherHostRuns: number;
  readonly failedRollovers: number;
}

export interface RunBotReconcileDeps {
  readonly runRepository: BotRunRepository;
  readonly sessionHost: BotSessionHostPort;
  readonly hostIdentity: BotHostIdentity;
  readonly isDispatching: (runId: string) => boolean;
  readonly hasInFlightRollover: (conversationId: string) => boolean;
  /** True until this process has reconciled once; it then owns no queue yet. */
  readonly firstOfProcess?: boolean;
  readonly logger?: BotDiagnosticLogger;
}

/** Checks whether a recorded host process `(pid, startedAt)` is still alive. */
export async function isBotHostOwnerAlive(
  sessionHost: BotSessionHostPort,
  hostIdentity: BotHostIdentity,
  hostPid: number | null,
  hostStartedAt: number | null,
): Promise<boolean> {
  if (hostPid === null) return false;
  if (
    hostPid === hostIdentity.pid &&
    hostStartedAt === hostIdentity.startedAt
  ) {
    return true;
  }
  if (sessionHost.isProcessAlive) {
    return await sessionHost.isProcessAlive(hostPid, hostStartedAt);
  }
  if (hostPid === hostIdentity.pid) {
    // Same PID with a different start time means PID reuse after restart.
    return false;
  }
  try {
    process.kill(hostPid, 0);
    return true;
  } catch {
    // degradation-audit: reported — a failed signal probe means the owner process is gone
    return false;
  }
}

/**
 * Reconciles unsettled runs and stale rollover tokens left behind by crashed
 * host processes while preserving live foreign-host runs and rollovers.
 */
export async function runBotReconcile(
  deps: RunBotReconcileDeps,
): Promise<BotReconcileResult> {
  let interruptedRuns = 0;
  let activeOtherHostRuns = 0;
  let failedRollovers = 0;
  const queuesToCheck = new Set<string>();

  const unsettled = deps.runRepository.listUnsettledRuns();
  for (const run of unsettled) {
    if (deps.isDispatching(run.id)) continue;
    const alive = await isBotHostOwnerAlive(
      deps.sessionHost,
      deps.hostIdentity,
      run.hostPid,
      run.hostStartedAt,
    );
    if (alive) {
      activeOtherHostRuns++;
      continue;
    }
    const res = deps.runRepository.settleRun({
      runId: run.id,
      state: 'interrupted',
      error: 'HOST_RESTARTED',
      releasePendingSteers: true,
    });
    if (!res.settled) continue;
    interruptedRuns++;
    queuesToCheck.add(run.conversationId);
  }

  const pendingSteers = deps.runRepository.listPendingSteerRuns();
  for (const { steerRun, targetRun } of pendingSteers) {
    if (
      targetRun !== null &&
      (targetRun.state === 'starting' || targetRun.state === 'running')
    ) {
      continue;
    }
    const ownerAlive =
      targetRun !== null
        ? await isBotHostOwnerAlive(
            deps.sessionHost,
            deps.hostIdentity,
            targetRun.hostPid,
            targetRun.hostStartedAt,
          )
        : false;
    if (ownerAlive) continue;
    try {
      deps.runRepository.releaseSteerPending(steerRun.id);
    } catch (error: unknown) {
      // degradation-audit: reported — conflict/not-found means row already transitioned; other failures logged
      if (!(
        error instanceof BotRunRepositoryError &&
        (error.code === 'conflict' || error.code === 'not-found')
      )) {
        logInternalBotFailure(
          deps.logger,
          'Failed to release steer_pending for dead-owner target run',
          error,
        );
      }
    }
  }

  // A peer can die after startup while preparing a delegation. Check its
  // queue after releasing pending steers, even if no active run remains.
  const candidates = new Set([
    ...queuesToCheck,
    ...deps.runRepository.listOrphanedDelegationQueues(),
  ]);
  for (const id of candidates) {
    const snapshot = deps.runRepository.findConversationById(id);
    if (snapshot?.conversation.kind !== 'delegation' || snapshot.activeRun) {
      continue;
    }
    for (const run of snapshot.queued) {
      // A legacy row has no owner to probe and may be in local dispatch.
      if (
        run.hostPid === null &&
        !deps.firstOfProcess &&
        !queuesToCheck.has(id)
      ) {
        continue;
      }
      const alive = await isBotHostOwnerAlive(
        deps.sessionHost,
        deps.hostIdentity,
        run.hostPid,
        run.hostStartedAt,
      );
      // A claim or a new enqueue can race the probe. Withdraw only this row
      // and only if it is still queued.
      if (!alive) deps.runRepository.withdrawQueuedRun(id, run.id);
    }
  }

  const rollovers = deps.runRepository.listActiveRollovers();
  for (const conv of rollovers) {
    if (conv.rolloverToken === null) continue;
    if (deps.hasInFlightRollover(conv.id)) continue;
    const ownerProcessAlive = await isBotHostOwnerAlive(
      deps.sessionHost,
      deps.hostIdentity,
      conv.rolloverOwnerPid,
      conv.rolloverOwnerStartedAt,
    );
    const ownerHostAlive = deps.sessionHost.isRolloverOwnerAlive
      ? await deps.sessionHost.isRolloverOwnerAlive(conv.id, conv.rolloverToken)
      : false;
    if (ownerProcessAlive || ownerHostAlive) continue;

    const snapshot = deps.runRepository.findConversationById(conv.id);
    const candidateSessionId = snapshot?.candidateLink?.sessionId ?? null;
    try {
      deps.runRepository.failRollover(
        conv.id,
        conv.rolloverToken,
        'Host restarted while rollover was in progress.',
      );
      failedRollovers++;
    } catch (error: unknown) {
      if (!(
        error instanceof BotRunRepositoryError && error.code === 'conflict'
      )) {
        logInternalBotFailure(
          deps.logger,
          'Failed to reconcile stale rollover',
          error,
        );
      }
    }
    if (candidateSessionId !== null) {
      try {
        await deps.sessionHost.end(candidateSessionId);
      } catch (error: unknown) {
        logInternalBotFailure(
          deps.logger,
          'Failed to end stale rollover candidate session',
          error,
        );
      }
    }
  }

  return { interruptedRuns, activeOtherHostRuns, failedRollovers };
}
