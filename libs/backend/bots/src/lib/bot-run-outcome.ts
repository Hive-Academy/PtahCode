import type { BotRunRepository } from '@ptah-extension/persistence-sqlite';
import {
  logInternalBotFailure,
  type BotDiagnosticLogger,
} from './bot-error-sanitization';
import type { BotHostEvent } from './bot-ports';

/** Stored error of a delegated run whose session has no context left. */
export const BOT_CONTEXT_FULL_ERROR = 'BOT_CONTEXT_FULL';

/** Stored error of a delegated run that went on after its caller ended. */
export const BOT_DELEGATION_STOP_FAILED_ERROR = 'BOT_DELEGATION_STOP_FAILED';

/** Most characters of a turn's final text kept with its run. */
export const BOT_RUN_RESULT_MAX_LENGTH = 100_000;

/**
 * Stores the usage and the final text of a turn of a delegated task with its
 * run, whatever state the run is in: a stopped or steered turn also costs
 * tokens. The caller of the task reads them; a direct run stores neither. A
 * turn without a run id was not started by this library and is ignored. A
 * storage failure is logged and never blocks the settlement of the run.
 */
export function recordRunOutcome(
  repository: BotRunRepository,
  conversationId: string,
  event: Extract<BotHostEvent, { type: 'turn-settled' }>,
  logger?: BotDiagnosticLogger,
): void {
  const { runId, usage, resultText } = event;
  if (runId === undefined) return;
  if (usage === undefined && resultText === undefined) return;
  try {
    const owner = repository.findConversationById(conversationId);
    if (owner?.conversation.kind !== 'delegation') return;
    if (repository.findRun(conversationId, runId) === null) return;
    if (resultText !== undefined) {
      repository.recordRunResult(runId, {
        resultText: resultText.slice(0, BOT_RUN_RESULT_MAX_LENGTH),
      });
    }
    if (usage !== undefined) {
      repository.recordRunUsage(runId, {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        ...(usage.costUsd === undefined
          ? {}
          : { costUsd: usage.costUsd, costSource: 'reported' }),
      });
    }
  } catch (error: unknown) {
    // degradation-audit: reported — logged; the run still settles, without its usage or result
    logInternalBotFailure(
      logger,
      'Failed to record the outcome of a bot run',
      error,
    );
  }
}
