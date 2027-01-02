import type {
  BotRunRepository,
  StoredBotRun,
} from '@ptah-extension/persistence-sqlite';

/**
 * Wraps a run repository so that every committed write reports the id of the
 * conversation it changed. Each method is listed by hand, so a new repository
 * method is a compile error here until its change reporting is decided.
 *
 * `purgeInTransaction` reports nothing: it deletes the bot's conversations,
 * so no snapshot is left to send.
 *
 * Changes of a delegation conversation are not pushed: listeners match events
 * by bot id and would show a delegated task as the direct conversation. The
 * lane view will carry its own event. The writes that only a delegation has
 * report nothing here; `BotConversationService` drops the id of a delegation
 * for the writes that both kinds share.
 */
export function observeRunRepositoryChanges(
  repository: BotRunRepository,
  onChanged: (conversationId: string) => void,
): BotRunRepository {
  const runChanged = (run: StoredBotRun): void => {
    onChanged(run.conversationId);
  };
  return {
    openConversation: (input) => {
      const snapshot = repository.openConversation(input);
      onChanged(snapshot.conversation.id);
      return snapshot;
    },
    openConversationWithLink: (input) => {
      const snapshot = repository.openConversationWithLink(input);
      onChanged(snapshot.conversation.id);
      return snapshot;
    },
    openDelegationConversation: (input) =>
      repository.openDelegationConversation(input),
    findConversationBySpawnId: (spawnId) =>
      repository.findConversationBySpawnId(spawnId),
    tightenCallerCap: (conversationId, cap) =>
      repository.tightenCallerCap(conversationId, cap),
    findConversationById: (conversationId) =>
      repository.findConversationById(conversationId),
    findConversation: (botId, workspaceRoot) =>
      repository.findConversation(botId, workspaceRoot),
    enqueue: (input) => {
      const result = repository.enqueue(input);
      if (result.status === 'enqueued' && result.created) {
        runChanged(result.run);
      }
      return result;
    },
    claimNext: (input) => {
      const result = repository.claimNext(input);
      if (result.status === 'claimed') runChanged(result.run);
      return result;
    },
    claimRolloverRun: (input) => {
      const run = repository.claimRolloverRun(input);
      runChanged(run);
      return run;
    },
    markRunning: (runId) => {
      const run = repository.markRunning(runId);
      runChanged(run);
      return run;
    },
    settleRun: (input) => {
      const result = repository.settleRun(input);
      if (result.settled) runChanged(result.run);
      return result;
    },
    confirmSteer: (input) => {
      const result = repository.confirmSteer(input);
      runChanged(result.targetRun);
      return result;
    },
    recordRunUsage: (runId, usage) => {
      const run = repository.recordRunUsage(runId, usage);
      runChanged(run);
      return run;
    },
    recordRunResult: (runId, result) => {
      const run = repository.recordRunResult(runId, result);
      runChanged(run);
      return run;
    },
    releaseSteerPending: (runId) => {
      const run = repository.releaseSteerPending(runId);
      runChanged(run);
      return run;
    },
    listPendingSteerRuns: () => repository.listPendingSteerRuns(),
    failQueuedRun: (runId, errorCode) => {
      const run = repository.failQueuedRun(runId, errorCode);
      runChanged(run);
      return run;
    },
    cancelQueued: (conversationId) => {
      const cancelled = repository.cancelQueued(conversationId);
      if (cancelled.length > 0) onChanged(conversationId);
      return cancelled;
    },
    withdrawQueuedRun: (conversationId, runId) => {
      const result = repository.withdrawQueuedRun(conversationId, runId);
      if (result.withdrawn) onChanged(conversationId);
      return result;
    },
    reserveQueuedSteer: (input) => {
      const result = repository.reserveQueuedSteer(input);
      if (result.reserved) onChanged(input.conversationId);
      return result;
    },
    revertSteerReservation: (runId) => {
      const run = repository.revertSteerReservation(runId);
      runChanged(run);
      return run;
    },
    bindSession: (tabId, sdkSessionId) => {
      const link = repository.bindSession(tabId, sdkSessionId);
      onChanged(link.conversationId);
      return link;
    },
    beginRollover: (conversationId, token, owner) => {
      const conversation = repository.beginRollover(
        conversationId,
        token,
        owner,
      );
      onChanged(conversation.id);
      return conversation;
    },
    addCandidate: (input) => {
      const link = repository.addCandidate(input);
      onChanged(link.conversationId);
      return link;
    },
    commitRollover: (conversationId, token, candidateId) => {
      const result = repository.commitRollover(
        conversationId,
        token,
        candidateId,
      );
      onChanged(result.conversation.id);
      return result;
    },
    failRollover: (conversationId, token, reason) => {
      const result = repository.failRollover(conversationId, token, reason);
      onChanged(result.conversation.id);
      return result;
    },
    listRuns: (input) => repository.listRuns(input),
    findRun: (conversationId, runId) =>
      repository.findRun(conversationId, runId),
    findRunByClientMessageId: (conversationId, clientMessageId) =>
      repository.findRunByClientMessageId(conversationId, clientMessageId),
    findLinkBySession: (idOrTabId) => repository.findLinkBySession(idOrTabId),
    activeOrLatestRun: (linkId) => repository.activeOrLatestRun(linkId),
    listUnsettledRuns: () => repository.listUnsettledRuns(),
    listOrphanedDelegationQueues: () =>
      repository.listOrphanedDelegationQueues(),
    listActiveRollovers: () => repository.listActiveRollovers(),
    countRuns: (botId) => repository.countRuns(botId),
    countDelegationRuns: (filter) => repository.countDelegationRuns(filter),
    purgeInTransaction: (botId, retention) =>
      repository.purgeInTransaction(botId, retention),
  };
}
