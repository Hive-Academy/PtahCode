import type {
  SessionHistoryRouter,
  SessionTurnStateRegistry,
} from '@ptah-extension/agent-sdk';
import type {
  BotHostEvent,
  BotHostSummarizeInput,
  BotHostSummarizeResult,
} from '@ptah-extension/bots';
import type { RpcUserErrorCode, SessionId } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  BotSessionLaunchResult,
  ChatSessionService,
} from '../chat/session/chat-session.service';
import {
  extractLastAssistantText,
  mapHostErrorToCode,
  parseClaudeEffort,
  safeErrorDetail,
  safeErrorKind,
  safePublicHostReason,
} from './bot-session-host-helpers';

export interface BotHostSummaryContext {
  readonly logger: Pick<Logger, 'warn'>;
  readonly chatSession: Pick<ChatSessionService, 'continueBotSession'>;
  readonly historyRouter?: Pick<SessionHistoryRouter, 'readSessionHistory'>;
  readonly turnStateRegistry?: Pick<SessionTurnStateRegistry, 'get'>;
  readonly subscribe: (listener: (event: BotHostEvent) => void) => () => void;
  readonly interruptTurn: (sessionId: string) => Promise<boolean>;
  readonly endSession?: (sessionId: string) => Promise<void>;
  readonly isCancelled?: () => boolean;
}

/** Executes a tool-free rollover summary turn and reads the assistant reply. */
export async function runBotHostRolloverSummary(
  ctx: BotHostSummaryContext,
  input: BotHostSummarizeInput,
): Promise<BotHostSummarizeResult> {
  const runId = input.runId?.trim();
  if (!runId) {
    return {
      ok: false,
      code: 'BOT_POLICY_UNAVAILABLE',
      reason: 'Rollover summary requires an admitted bot run.',
    };
  }
  if (
    input.config.policy.mode !== 'deny' ||
    input.config.policy.noTools !== true
  ) {
    return {
      ok: false,
      code: 'BOT_POLICY_UNAVAILABLE',
      reason: 'Rollover summary requires a tool-free deny policy.',
    };
  }

  const parsedEffort = parseClaudeEffort(input.config.effort);
  if (!parsedEffort.ok) {
    return {
      ok: false,
      code: parsedEffort.code,
      reason: parsedEffort.reason,
    };
  }

  let settleDone = false;
  let cancelled = ctx.isCancelled?.() ?? false;
  if (cancelled) {
    return {
      ok: false,
      code: 'SESSION_ENDED',
      reason: 'Rollover summary was cancelled.',
    };
  }
  const isSummaryCancelled = (): boolean =>
    cancelled || (ctx.isCancelled?.() ?? false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribe: (() => void) | null = null;

  const cleanup = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (unsubscribe !== null) {
      unsubscribe();
      unsubscribe = null;
    }
  };

  try {
    const waitForTurn = new Promise<
      | { readonly kind: 'completed' }
      | {
          readonly kind: 'failed';
          readonly code: RpcUserErrorCode;
          readonly reason: string;
        }
    >((resolve) => {
      const finish = (
        result:
          | { readonly kind: 'completed' }
          | {
              readonly kind: 'failed';
              readonly code: RpcUserErrorCode;
              readonly reason: string;
            },
      ): void => {
        if (settleDone) return;
        settleDone = true;
        cleanup();
        resolve(result);
      };

      unsubscribe = ctx.subscribe((event) => {
        if (event.type === 'session-bound') return;
        const matches =
          event.sessionId === input.sessionId ||
          (event.tabId !== undefined && event.tabId === input.tabId);
        if (!matches) return;
        if (event.type === 'session-ended') {
          if (event.reason) {
            ctx.logger.warn(
              '[BotSessionHostAdapter] Session ended during rollover summary',
              {
                sessionId: input.sessionId,
                reason: event.reason,
              },
            );
          }
          finish({
            kind: 'failed',
            code: event.errorCode ?? 'SESSION_ENDED',
            reason: 'Session ended during rollover summary.',
          });
          return;
        }
        if (event.type === 'turn-settled') {
          if (event.runId !== runId) {
            return;
          }
          if (event.outcome === 'completed') {
            finish({ kind: 'completed' });
          } else {
            if (event.error) {
              ctx.logger.warn(
                '[BotSessionHostAdapter] Rollover summary turn did not complete',
                {
                  sessionId: input.sessionId,
                  outcome: event.outcome,
                  error: event.error,
                },
              );
            }
            finish({
              kind: 'failed',
              code:
                event.errorCode ??
                (event.outcome === 'failed'
                  ? 'PROVIDER_SESSION_RUNTIME_FAILED'
                  : 'SESSION_ENDED'),
              reason: `Rollover summary turn ${event.outcome}.`,
            });
          }
        }
      });

      timer = setTimeout(() => {
        cancelled = true;
        void (async () => {
          let interrupted = false;
          try {
            interrupted = await ctx.interruptTurn(input.sessionId);
          } catch (error: unknown) {
            ctx.logger.warn(
              '[BotSessionHostAdapter] Rollover summary timeout interrupt failed',
              {
                sessionId: input.sessionId,
                errorKind: safeErrorKind(error),
              },
            );
          }
          if (!interrupted && ctx.endSession) {
            try {
              await ctx.endSession(input.sessionId);
            } catch (error: unknown) {
              ctx.logger.warn(
                '[BotSessionHostAdapter] Rollover summary timeout retire failed',
                {
                  sessionId: input.sessionId,
                  errorKind: safeErrorKind(error),
                },
              );
            }
          }
          finish({
            kind: 'failed',
            code: 'SEND_TIMEOUT',
            reason: 'Rollover summary timed out.',
          });
        })();
      }, input.timeoutMs);
      timer.unref?.();
    });

    const sendPromise = ctx.chatSession.continueBotSession({
      botId: input.botId,
      sessionId: input.sessionId as SessionId,
      tabId: input.tabId,
      workspacePath: input.workspaceRoot,
      prompt: input.prompt,
      systemPrompt: input.systemPrompt,
      model: input.config.model,
      ...(parsedEffort.effort !== undefined
        ? { effort: parsedEffort.effort }
        : {}),
      clientMessageId: runId,
      botRunId: runId,
      permissionLevel: 'ask',
      noTools: true,
      isCancelled: isSummaryCancelled,
    });

    let sendResult: BotSessionLaunchResult;
    try {
      const raced = await Promise.race([
        sendPromise.then((res) => ({ kind: 'sent' as const, res })),
        waitForTurn.then((turn) => ({ kind: 'turn' as const, turn })),
      ]);
      if (raced.kind === 'turn') {
        void sendPromise.catch((error: unknown) => {
          ctx.logger.warn(
            '[BotSessionHostAdapter] Delayed rollover summary send rejected after settlement',
            {
              botId: input.botId,
              sessionId: input.sessionId,
              error: safeErrorDetail(error),
            },
          );
        });
        if (raced.turn.kind === 'failed') {
          return {
            ok: false,
            code: raced.turn.code,
            reason: raced.turn.reason,
          };
        }
        sendResult = await sendPromise;
      } else {
        sendResult = raced.res;
      }
    } catch (error: unknown) {
      settleDone = true;
      cleanup();
      const code = mapHostErrorToCode(error);
      ctx.logger.warn('[BotSessionHostAdapter] Rollover summary send threw', {
        botId: input.botId,
        sessionId: input.sessionId,
        code,
        error: safeErrorDetail(error),
      });
      return {
        ok: false,
        code,
        reason: safePublicHostReason(code, 'Rollover summary failed.'),
      };
    }

    if (!sendResult.success) {
      settleDone = true;
      cleanup();
      const code = sendResult.errorCode ?? 'PROVIDER_SESSION_RUNTIME_FAILED';
      ctx.logger.warn('[BotSessionHostAdapter] Rollover summary send failed', {
        botId: input.botId,
        sessionId: input.sessionId,
        code,
        error: sendResult.error,
      });
      return {
        ok: false,
        code,
        reason: safePublicHostReason(code, 'Rollover summary failed.'),
      };
    }

    const turnOutcome = await waitForTurn;
    if (turnOutcome.kind === 'failed') {
      return {
        ok: false,
        code: turnOutcome.code,
        reason: turnOutcome.reason,
      };
    }

    let summaryText = '';
    if (ctx.historyRouter) {
      try {
        const history = await ctx.historyRouter.readSessionHistory(
          input.sessionId,
          input.workspaceRoot,
        );
        summaryText = extractLastAssistantText(history.events);
      } catch (error: unknown) {
        ctx.logger.warn(
          '[BotSessionHostAdapter] Failed to read session history for rollover summary',
          {
            sessionId: input.sessionId,
            error: safeErrorDetail(error),
          },
        );
      }
    }
    if (!summaryText.trim()) {
      summaryText =
        ctx.turnStateRegistry?.get(input.sessionId)?.lastAssistantMessage ?? '';
    }
    const trimmed = summaryText.trim().slice(0, input.maxChars);
    if (!trimmed) {
      return {
        ok: false,
        code: 'PROVIDER_SESSION_RUNTIME_FAILED',
        reason: 'Rollover summary was empty.',
      };
    }
    return { ok: true, text: trimmed };
  } finally {
    cleanup();
  }
}
