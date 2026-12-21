/**
 * The `PreToolUse` seam that carries injected knowledge (TASK_2026_2577 B6b).
 *
 * Ptah composes several `PreToolUse` hooks — the command-center gate, the
 * SendMessage budget gate, the paused-tool gate, the gateway gate and the cron
 * approval gate — and all but this one exist to DECIDE a permission. This hook
 * decides nothing. It returns `additionalContext` and never a
 * `permissionDecision`, which is what lets it coexist with the others: the two
 * fields of `PreToolUseHookSpecificOutput` are independent, so a deny from the
 * paused-tool gate cannot overwrite the block and the block cannot soften a
 * deny. `knowledge-injection-gate.spec.ts` proves that against the REAL
 * `SdkQueryOptionsBuilder` output, not against a hand-built array.
 *
 * **Timing, stated so no copy overclaims it.** `PreToolUse` runs AFTER the
 * model wrote the question and its options, so the block shapes what the agent
 * DOES with the answer, never the options on screen.
 *
 * Deny-and-retry is deliberately not used: it fights the hook timer.
 */
import type {
  HookCallback,
  HookCallbackMatcher,
  HookJSONOutput,
} from '../types/sdk-types/claude-sdk.types';
import type { IKnowledgeDecisionResolver } from '@ptah-extension/knowledge-contracts';
import type { KnowledgePromptInjector } from './knowledge-prompt-injector';

/**
 * Both decision seams in one matcher.
 *
 * `AskUserQuestion` is a Claude built-in and is never MCP-prefixed.
 * `ptah_artifact_publish` arrives either bare or as `mcp__ptah__…` depending on
 * how the server is reached, exactly as the renderer already allows for
 * (`published-artifact.ts`). The hook re-checks the name itself, so a looser
 * matcher than intended still cannot inject on the wrong tool.
 */
export const KNOWLEDGE_INJECTION_HOOK_MATCHER =
  '^(?:AskUserQuestion|(?:mcp__ptah__)?ptah_artifact_publish)$';

const ASK_USER_QUESTION = 'AskUserQuestion';
const PUBLISH_TOOL = /^(?:mcp__ptah__)?ptah_artifact_publish$/;

/**
 * Milliseconds the hook gives retrieval before it gives up.
 *
 * A `PreToolUse` hook holds the tool call, and this one holds a question card
 * the user is waiting on. Retrieval that is slower than this adds nothing worth
 * the delay, so the block is simply omitted.
 */
export const KNOWLEDGE_INJECTION_BUDGET_MS = 1_500;

/** Longest query the hook builds from a tool input. */
const MAX_QUERY_CHARS = 600;

export interface KnowledgeInjectionGate {
  /** `PreToolUse` matcher; compose it with the other `PreToolUse` hooks. */
  readonly hookMatcher: HookCallbackMatcher;
}

export interface KnowledgeInjectionGateOptions {
  /** The live session id; the hook reads it per call, not at build time. */
  readonly sessionId: () => string | null;
  readonly workspaceRoot: () => string | null;
  /**
   * The decision record, read through the ONE `tech-decisions` adapter (U12).
   * A rejected promise means no injection, never a thrown hook.
   */
  readonly decisions: IKnowledgeDecisionResolver;
  /** Called when the gate itself fails; the tool call proceeds regardless. */
  readonly onError?: (error: unknown, toolName: string) => void;
  /** Test seam for {@link KNOWLEDGE_INJECTION_BUDGET_MS}. */
  readonly budgetMs?: number;
}

/** True for the two tools this gate injects on, and nothing else. */
export function isKnowledgeInjectionTool(toolName: string): boolean {
  return toolName === ASK_USER_QUESTION || PUBLISH_TOOL.test(toolName);
}

/**
 * The text retrieval searches with, or `''` when the input carries none.
 *
 * Only the question and its option labels, or the artifact TITLE — never the
 * published body. The body is the agent's own output, and feeding it back as a
 * query retrieves what the agent already said instead of what it needs.
 */
export function knowledgeQueryFromToolInput(
  toolName: string,
  toolInput: unknown,
): string {
  if (typeof toolInput !== 'object' || toolInput === null) return '';
  const input = toolInput as Record<string, unknown>;
  const parts: string[] = [];
  if (toolName === ASK_USER_QUESTION) {
    const questions = Array.isArray(input['questions'])
      ? input['questions']
      : [];
    for (const raw of questions) {
      if (typeof raw !== 'object' || raw === null) continue;
      const question = raw as Record<string, unknown>;
      if (typeof question['question'] === 'string')
        parts.push(question['question']);
      if (typeof question['header'] === 'string')
        parts.push(question['header']);
      const options = Array.isArray(question['options'])
        ? question['options']
        : [];
      for (const option of options) {
        if (typeof option !== 'object' || option === null) continue;
        const label = (option as Record<string, unknown>)['label'];
        if (typeof label === 'string') parts.push(label);
      }
    }
  } else if (PUBLISH_TOOL.test(toolName)) {
    if (typeof input['title'] === 'string') parts.push(input['title']);
  }
  return parts.join(' ').trim().slice(0, MAX_QUERY_CHARS);
}

/** The seam name the injector records for this tool. */
function seamOf(toolName: string): 'ask-user-question' | 'artifact-publish' {
  return toolName === ASK_USER_QUESTION
    ? 'ask-user-question'
    : 'artifact-publish';
}

/**
 * The tool name the chat seam reports.
 *
 * `UserPromptSubmit` carries no tool call, but the decision gate and the
 * decision resolver both match on a tool name, and inventing a second shape for
 * this one seam would mean two mappings to keep in step. The host's gate
 * recognises this name with `{ prompt }` as its input.
 */
export const KNOWLEDGE_PROMPT_SEAM_TOOL = 'UserPromptSubmit';

export interface KnowledgePromptBlockInput {
  readonly prompt: string;
  readonly sessionId: string | null;
  readonly workspaceRoot: string | null;
  readonly budgetMs?: number;
  readonly onError?: (error: unknown) => void;
}

/**
 * The knowledge block for the chat seam — the user answering a decision page in
 * their own words — or `''`.
 *
 * This is the THIRD seam, and it shares the injector instance with the two
 * `PreToolUse` seams, which is what makes U13a's per-session per-decision-area
 * de-duplication hold across all three. It returns a string rather than a hook
 * output because the caller joins it with its own `additionalContext` parts.
 */
export async function buildKnowledgePromptBlock(
  injector: Pick<KnowledgePromptInjector, 'buildBlock'>,
  decisions: IKnowledgeDecisionResolver,
  input: KnowledgePromptBlockInput,
): Promise<string> {
  const query = input.prompt.trim().slice(0, MAX_QUERY_CHARS);
  if (query === '') return '';
  const toolInput = { prompt: input.prompt };
  try {
    const decision = await decisions.resolveForTool({
      toolName: KNOWLEDGE_PROMPT_SEAM_TOOL,
      toolInput,
      workspaceRoot: input.workspaceRoot,
    });
    return await injector.buildBlock({
      seam: 'user-prompt',
      toolName: KNOWLEDGE_PROMPT_SEAM_TOOL,
      toolInput,
      query,
      sessionId: input.sessionId,
      workspaceRoot: input.workspaceRoot,
      decision,
      budgetMs: input.budgetMs ?? KNOWLEDGE_INJECTION_BUDGET_MS,
    });
  } catch (error: unknown) {
    // degradation-audit: optional-capability - injected knowledge is additive
    // context. A failure omits the block and the prompt is sent unchanged.
    input.onError?.(error);
    return '';
  }
}

export function createKnowledgeInjectionGate(
  injector: Pick<KnowledgePromptInjector, 'buildBlock'>,
  options: KnowledgeInjectionGateOptions,
): KnowledgeInjectionGate {
  const budgetMs = options.budgetMs ?? KNOWLEDGE_INJECTION_BUDGET_MS;

  const hook: HookCallback = async (hookInput): Promise<HookJSONOutput> => {
    if (
      hookInput.hook_event_name !== 'PreToolUse' ||
      !isKnowledgeInjectionTool(hookInput.tool_name)
    ) {
      return {};
    }
    const toolName = hookInput.tool_name;
    try {
      const query = knowledgeQueryFromToolInput(toolName, hookInput.tool_input);
      if (query === '') return {};
      const workspaceRoot = options.workspaceRoot();
      const decision = await options.decisions.resolveForTool({
        toolName,
        toolInput: hookInput.tool_input,
        workspaceRoot,
      });
      const block = await injector.buildBlock({
        seam: seamOf(toolName),
        toolName,
        toolInput: hookInput.tool_input,
        query,
        sessionId: options.sessionId(),
        workspaceRoot,
        decision,
        budgetMs,
      });
      if (block === '') return {};
      // No `permissionDecision`: this hook must not be able to allow or deny a
      // call, and the other `PreToolUse` hooks must not be able to drop the
      // block. The two fields travel independently.
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          additionalContext: block,
        },
      };
    } catch (error: unknown) {
      // degradation-audit: optional-capability - injected knowledge is additive
      // context. A failure here omits the block; the decision step still runs.
      options.onError?.(error, toolName);
      return {};
    }
  };

  return {
    hookMatcher: { matcher: KNOWLEDGE_INJECTION_HOOK_MATCHER, hooks: [hook] },
  };
}
