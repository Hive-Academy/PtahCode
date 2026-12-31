import { injectable, inject } from 'tsyringe';
import type { Logger } from '@ptah-extension/vscode-core';
import { TOKENS } from '@ptah-extension/vscode-core';
import type {
  HookCallbackMatcher,
  HookEvent,
  HookJSONOutput,
  HookInput,
} from '../types/sdk-types/claude-sdk.types';
import { isUserPromptSubmitHook } from '../types/sdk-types/claude-sdk.types';
import { SDK_TOKENS } from '../di/tokens';
import { surfaceHookGuidance } from '../prompt-harness/ptah-ui-hint';
import { resolveHookCwd, resolveHookSessionId } from './hook-session-resolver';
import { agentIdField } from './callback-registry.base';
import { UserPromptSubmitCallbackRegistry } from './user-prompt-submit-callback-registry';
import type { SubagentBudgetMonitor } from './compaction/subagent-budget-monitor';
import type {
  NextTurnReminder,
  NextTurnReminderQueue,
} from './next-turn-reminder.queue';
import { PTAH_UI_FEEDBACK_OWNER } from './ptah-ui-feedback-reminder';
import { buildKnowledgePromptBlock } from './knowledge-injection-gate';
import type { KnowledgePromptInjector } from './knowledge-prompt-injector';
import {
  KNOWLEDGE_CONTRACT_TOKENS,
  type IKnowledgeDecisionResolver,
} from '@ptah-extension/knowledge-contracts';

/**
 * Upper bound for the pending-handoff pointer of one prompt. It backs the
 * index's own 600 ms budget, so a stalled filesystem never holds the prompt.
 */
export const POINTER_TIMEOUT_MS = 1_000;

/** Built-in error classes a callback failure is logged as, most specific first. */
const LOGGED_ERROR_CLASSES = [
  TypeError,
  RangeError,
  ReferenceError,
  SyntaxError,
  Error,
] as const;

/**
 * The class of a thrown value, found with `instanceof` against built-in
 * classes only. No property of the value is read: a callback controls its
 * message, `name` and `code` (any may carry the prompt), and a getter on
 * them could throw.
 */
function callbackErrorType(error: unknown): string {
  const match = LOGGED_ERROR_CLASSES.find((type) => error instanceof type);
  return match ? match.name : typeof error;
}

@injectable()
export class UserPromptSubmitHookHandler {
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(SDK_TOKENS.SDK_USER_PROMPT_SUBMIT_CALLBACK_REGISTRY)
    private readonly callbackRegistry: UserPromptSubmitCallbackRegistry,
    /**
     * Names pending subagent handoff records on main-thread prompts. Absent
     * in callers that construct the handler without one: no pointer.
     */
    @inject(SDK_TOKENS.SDK_SUBAGENT_BUDGET_MONITOR, { isOptional: true })
    private readonly subagentBudgetMonitor?: Pick<
      SubagentBudgetMonitor,
      'handoffPointer'
    >,
    @inject(SDK_TOKENS.SDK_NEXT_TURN_REMINDER_QUEUE, { isOptional: true })
    private readonly nextTurnReminderQueue?: Pick<
      NextTurnReminderQueue,
      'takeEntry' | 'allows'
    >,
    /**
     * The chat seam of knowledge injection (TASK_2026_2577): the user answering
     * a wizard decision page in their own words. BOTH are needed or the seam is
     * off, for the reason given on the `PreToolUse` gate. The SAME injector
     * instance serves all three seams, which is what makes U13a's
     * per-session per-decision-area de-duplication hold across them.
     */
    @inject(SDK_TOKENS.SDK_KNOWLEDGE_PROMPT_INJECTOR, { isOptional: true })
    private readonly knowledgePromptInjector?: Pick<
      KnowledgePromptInjector,
      'buildBlock'
    >,
    @inject(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_RESOLVER, {
      isOptional: true,
    })
    private readonly knowledgeDecisions?: IKnowledgeDecisionResolver,
  ) {}

  createHooks(
    sessionId: string | undefined,
    cwd: string,
    ptahUiHint = false,
  ): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
    return {
      UserPromptSubmit: [
        {
          hooks: [
            async (
              input: HookInput,
              _toolUseId: string | undefined,
              _options: { signal: AbortSignal },
            ): Promise<HookJSONOutput> => {
              if (!isUserPromptSubmitHook(input)) {
                return { continue: true };
              }
              const resolvedSessionId = resolveHookSessionId(
                input.session_id,
                sessionId,
              );
              this.fanOut(
                input.prompt,
                resolvedSessionId,
                cwd,
                sessionId,
                input.agent_id,
              );
              // Main thread only: a subagent's own prompt carries `agent_id`.
              if (input.agent_id || !resolvedSessionId) {
                return { continue: true };
              }
              let drained: NextTurnReminder | null = null;
              try {
                drained =
                  this.nextTurnReminderQueue?.takeEntry(resolvedSessionId) ??
                  null;
              } catch (error: unknown) {
                // degradation-audit: reported - an optional reminder failure cannot stop a prompt.
                this.logger.warn(
                  '[UserPromptSubmitHookHandler] Reminder drain failed, skipping',
                  { errorType: callbackErrorType(error) },
                );
              }
              const pointer = await this.pointer(
                resolvedSessionId,
                resolveHookCwd(input.cwd, cwd) ?? undefined,
              );
              // The feedback line is for sessions where the ptah-ui hint is on
              // (Electron). Other hosts and sessions never show blocks: drop it.
              if (!ptahUiHint && drained?.owner === PTAH_UI_FEEDBACK_OWNER)
                drained = null;
              // Re-checked after the await: its producer may be off by now.
              const reminder = this.stillAllowed(drained);
              const surface = ptahUiHint
                ? surfaceHookGuidance(input.prompt)
                : null;
              // A FOURTH element of the same join, deliberately: the knowledge
              // block injects through this return value, never through
              // `callbackRegistry.notifyAll`, whose callbacks return nothing.
              // It also sits outside the `ptahUiHint` gate, which covers only
              // `surface`.
              const knowledge = await this.knowledgeBlock(
                input.prompt,
                resolvedSessionId,
                resolveHookCwd(input.cwd, cwd),
              );
              const additionalContext = [pointer, reminder, surface, knowledge]
                .filter(Boolean)
                .join('\n\n');
              return additionalContext
                ? {
                    continue: true,
                    hookSpecificOutput: {
                      hookEventName: 'UserPromptSubmit',
                      additionalContext,
                    },
                  }
                : { continue: true };
            },
          ],
        },
      ],
    };
  }

  /**
   * The knowledge block for this prompt, or `''` when the seam is off, the
   * prompt is not at a decision step, or nothing relevant was found.
   *
   * Never throws: a prompt must reach the model whatever retrieval did.
   */
  private async knowledgeBlock(
    prompt: string,
    sessionId: string | null,
    workspaceRoot: string | null,
  ): Promise<string> {
    if (!this.knowledgePromptInjector || !this.knowledgeDecisions) return '';
    return buildKnowledgePromptBlock(
      this.knowledgePromptInjector,
      this.knowledgeDecisions,
      {
        prompt,
        sessionId,
        workspaceRoot,
        onError: (error: unknown) =>
          // No degradation-audit marker here on purpose: this is the REPORTING
          // half, not the catch. `buildKnowledgePromptBlock` owns the catch and
          // carries the marker; a second one here attaches to nothing and the
          // audit calls it orphaned, correctly.
          this.logger.warn(
            '[UserPromptSubmitHookHandler] Knowledge injection failed, skipping',
            { errorType: callbackErrorType(error) },
          ),
      },
    );
  }

  /** Notify the registered prompt callbacks; never throws. */
  private fanOut(
    prompt: string,
    resolvedSessionId: string | null,
    cwd: string,
    closureSessionId: string | undefined,
    agentId: string | undefined,
  ): void {
    try {
      if (this.callbackRegistry.size === 0) {
        return;
      }
      if (!resolvedSessionId) {
        this.logger.warn(
          '[UserPromptSubmitHookHandler] UserPromptSubmit missing sessionId, skipping fan-out',
          { promptLength: prompt?.length ?? 0 },
        );
        return;
      }
      this.callbackRegistry.notifyAll({
        prompt,
        sessionId: resolvedSessionId,
        workspaceRoot: cwd,
        timestamp: Date.now(),
        ...agentIdField(agentId),
      });
    } catch (error: unknown) {
      this.logger.warn(
        '[UserPromptSubmitHookHandler] hook fan-out threw, swallowing',
        {
          errorType: callbackErrorType(error),
          sessionId: closureSessionId,
        },
      );
    }
  }

  /**
   * The drained reminder's text if its owner still allows injection right
   * now (for host routing: the live setting); otherwise `null`. Untagged
   * reminders of other producers always pass.
   */
  private stillAllowed(drained: NextTurnReminder | null): string | null {
    if (!drained || !this.nextTurnReminderQueue) return null;
    try {
      return this.nextTurnReminderQueue.allows(
        drained.owner,
        drained.generation,
      )
        ? drained.text
        : null;
    } catch (error: unknown) {
      // degradation-audit: reported - an unreadable gate withholds only that optional reminder.
      this.logger.warn(
        '[UserPromptSubmitHookHandler] Reminder check failed, skipping',
        { errorType: callbackErrorType(error) },
      );
      return null;
    }
  }

  /** The pending-handoff pointer, within {@link POINTER_TIMEOUT_MS}; never rejects. */
  private async pointer(
    sessionId: string,
    hookCwd: string | undefined,
  ): Promise<string | undefined> {
    if (!this.subagentBudgetMonitor) {
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.subagentBudgetMonitor.handoffPointer(sessionId, hookCwd),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), POINTER_TIMEOUT_MS);
        }),
      ]);
    } catch (error: unknown) {
      // degradation-audit: reported - optional handoff pointer failure is logged and omitted.
      this.logger.warn(
        '[UserPromptSubmitHookHandler] Handoff pointer failed, skipping',
        {
          errorType: error instanceof Error ? error.name : typeof error,
          sessionId,
        },
      );
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
}
