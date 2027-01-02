/**
 * Bot run policy gate for both `PreToolUse` and `canUseTool` (Bots phase 2b, B3a).
 *
 * One pure decision function {@link decideBotToolCall} serves both seams:
 * 1. A matcher-less `PreToolUse` hook placed FIRST in `hooks.PreToolUse` so SDK
 *    allow rules and `bypassPermissions` (`yolo`) cannot bypass deny rules. In
 *    a delegated run below full auto it denies a call that needs an answer when
 *    nobody attends the run, and sends every other call to `canUseTool` with a
 *    hook `ask`. A hook `deny` is final. A hook `ask` opens a permission
 *    request, which a `PermissionRequest` hook of a settings file can also
 *    answer.
 * 2. The top of `decide()` in `SdkPermissionHandler.createCallback` (and
 *    {@link createBotRunPolicyGate}'s `canUseTool` pre-check), before cron,
 *    unattended, safe-tool, yolo, auto-edit, background-agent, and rule-store
 *    branches.
 *
 * Fail-closed: any missing/unavailable/refused policy on a bot session, invalid
 * snapshot, or thrown error denies the call. Never reads
 * `UnattendedSessionPolicyRegistry`.
 */
import type {
  BotRunPolicySnapshot,
  PermissionLevel,
} from '@ptah-extension/shared';
import { buildBotNoPromptDenyMessage } from '../system-abort-permission-message';
import type { BotRunAttendanceLookup } from './bot-run-attendance.port';
import type { CallerCapProvider } from './caller-cap.provider';
import { classifyToolAtLevel } from './classify-tool-at-level';
import type {
  CanUseTool,
  HookCallback,
  HookCallbackMatcher,
  HookJSONOutput,
} from '../types/sdk-types/claude-sdk.types';
import {
  isBotHostDeniedTool,
  matchesBotToolList,
} from './bot-host-denied-tools';
import {
  botPolicyInitialLevel,
  isDelegatedBotPolicy,
  type BotRunPolicyLookup,
  type BotRunPolicyLookupIds,
  type BotRunPolicyProvider,
} from './bot-run-policy.provider';
import { parseBotRunPolicySnapshot } from './bot-run-policy-snapshot';
import { AUTO_EDIT_TOOLS, SAFE_TOOLS } from './permission-tool-classifier';

export type BotToolCallSeam = 'pre-tool-use' | 'can-use-tool';

export const BOT_POLICY_INACTIVE_DENY_MESSAGE =
  'Bot run policy is not active for this session, so the tool call was denied.';
export const BOT_POLICY_UNAVAILABLE_DENY_MESSAGE =
  'Bot run policy store is unavailable, so the tool call was denied.';
export const BOT_POLICY_ERROR_DENY_MESSAGE =
  'Bot run policy evaluation failed, so the tool call was denied.';
export const BOT_POLICY_NO_NEXT_CALLBACK_DENY_MESSAGE =
  'No fallback permission handler is configured for this bot tool call.';

export interface DecideBotToolCallInput {
  readonly provider?: BotRunPolicyProvider;
  readonly callerCapProvider?: CallerCapProvider;
  readonly ids: BotRunPolicyLookupIds;
  readonly toolName: string;
  readonly toolInput?: unknown;
  readonly seam: BotToolCallSeam;
  /**
   * Whether the session is known to be a bot session.
   * - `true`: `none`, `unavailable`, or missing provider denies (fail-closed).
   * - `false`: ordinary session (`none` or `unavailable` passes through;
   *   `active` or `refused` still applies by session identity).
   * - `undefined`: `none` or missing provider passes through; `unavailable`
   *   denies (fail-closed when store cannot answer).
   */
  readonly isBotSession?: boolean;
  readonly onError?: (error: unknown, toolName: string) => void;
}

export type BotToolCallDecision =
  | {
      readonly outcome: 'pass-through';
      readonly isBotSession: false;
    }
  | {
      readonly outcome: 'deny';
      readonly reason: string;
      readonly isBotSession: true;
    }
  | {
      /**
       * `pre-tool-use`: send the call to `canUseTool`, ahead of allow rules.
       * `can-use-tool`: the caller's level needs an approval prompt.
       */
      readonly outcome: 'ask';
      /**
       * True when only a person can allow the call; false when the bot's own
       * rules allow it in `canUseTool`.
       */
      readonly needsAnswer: boolean;
      readonly policy: BotRunPolicySnapshot;
      readonly botId: string;
      readonly runId: string;
      readonly isBotSession: true;
    }
  | {
      readonly outcome: 'allow';
      readonly policy: BotRunPolicySnapshot;
      readonly botId: string;
      readonly runId: string;
      readonly isBotSession: true;
    }
  | {
      readonly outcome: 'no-decision';
      readonly policy: BotRunPolicySnapshot;
      readonly botId: string;
      readonly runId: string;
      readonly isBotSession: true;
    };

export interface BotRunPolicyGate {
  /** Matcher-less `PreToolUse` hook; place first in `hooks.PreToolUse`. */
  readonly hookMatcher: HookCallbackMatcher;
  /** `canUseTool` pre-check wrapping `next` (or failing closed without `next`). */
  readonly canUseTool: CanUseTool;
}

export interface BotRunPolicyGateOptions {
  readonly provider?: BotRunPolicyProvider;
  readonly callerCapProvider?: CallerCapProvider;
  readonly getIds: () => BotRunPolicyLookupIds;
  readonly next?: CanUseTool;
  /** Direct permission handler, bypassing cached cron and gateway decisions. */
  readonly prompt?: CanUseTool;
  /** Defaults to `true` because the gate is attached for bot sessions. */
  readonly isBotSession?: boolean;
  /**
   * Whether a person attends the run. A missing or throwing check counts as
   * not attended, so the hook denies a call that needs an answer.
   */
  readonly isAttended?: (lookup: BotRunAttendanceLookup) => boolean;
  readonly onError?: (error: unknown, toolName: string) => void;
}

function isValidLookup(lookup: unknown): lookup is BotRunPolicyLookup {
  return (
    typeof lookup === 'object' &&
    lookup !== null &&
    'kind' in lookup &&
    typeof (lookup as { kind: unknown }).kind === 'string'
  );
}

function deny(reason: string): BotToolCallDecision {
  return { outcome: 'deny', reason, isBotSession: true };
}

function hookDeny(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
}

function hookAsk(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: reason,
    },
  };
}

function isDirectAllowEligible(toolName: string): boolean {
  return toolName !== 'AskUserQuestion' && toolName !== 'ExitPlanMode';
}

function isBackgroundShellToolCall(
  toolName: string,
  toolInput: unknown,
): boolean {
  if (toolName !== 'Bash' && toolName !== 'PowerShell') return false;
  if (
    typeof toolInput !== 'object' ||
    toolInput === null ||
    Array.isArray(toolInput)
  ) {
    return false;
  }
  const value = (toolInput as { run_in_background?: unknown })
    .run_in_background;
  // Only an absent flag, `false` or the string "false" runs in the foreground.
  if (value === undefined || value === false) return false;
  return !(typeof value === 'string' && value.trim().toLowerCase() === 'false');
}

// Preserve an outer ask if the live level rises before the handler rechecks.
export const BOT_CALLER_ASK = Symbol('botCallerAsk');

const LEVELS: readonly PermissionLevel[] = ['plan', 'ask', 'auto-edit', 'yolo'];

function callerDecision(
  policy: BotRunPolicySnapshot,
  input: DecideBotToolCallInput,
): 'allow' | 'ask' | 'deny' | 'unattended' {
  const cap = policy.callerCap;
  if (!cap) return policy.delegated ? 'deny' : 'allow';
  if (matchesBotToolList(cap.deny, input.toolName)) return 'deny';

  const live = input.callerCapProvider?.current(cap.callerSessionId);
  if (
    !live ||
    !Array.isArray(live.deny) ||
    !live.deny.every((name) => typeof name === 'string' && name.trim()) ||
    matchesBotToolList(live.deny, input.toolName)
  ) {
    return 'deny';
  }

  const rank = Math.min(LEVELS.indexOf(cap.level), LEVELS.indexOf(live.level));
  const level = LEVELS[rank];
  if (!level) return 'deny';
  const result = classifyToolAtLevel(level, input.toolName, input.toolInput);
  if (result === 'ask' && !cap.attended) return 'unattended';
  return result;
}

/**
 * Evaluates a single tool call against the session's live bot run policy.
 *
 * Evaluation order:
 * 1. Not `active`: deny (except ordinary sessions where `none` passes through).
 * 2. In `hostDeny` or `deny`: deny at every level, including subagents.
 * 2b. `noTools: true` (rollover summary): deny every tool call before safe-tool,
 *     `AskUserQuestion`, and `allow` exceptions at both seams.
 * 3. Apply the stored and live caller limits before any allow.
 * 4. Mode deny can veto even a caller prompt.
 * 5. PreToolUse asks when the caller's level asks or a delegated run starts below
 *    full auto, and says whether the call needs a person's answer. Otherwise,
 *    and always for a direct bot, it gives no decision.
 * 6. canUseTool asks when the caller's level asks, else applies explicit allow.
 * 7. Otherwise continue at the live session level.
 */
export function decideBotToolCall(
  input: DecideBotToolCallInput,
): BotToolCallDecision {
  try {
    const { provider, ids, toolName, seam, isBotSession, onError } = input;
    if (!provider) {
      return isBotSession === true
        ? deny(BOT_POLICY_UNAVAILABLE_DENY_MESSAGE)
        : { outcome: 'pass-through', isBotSession: false };
    }

    const lookup = provider.lookup(ids);
    if (!isValidLookup(lookup)) {
      return deny(BOT_POLICY_UNAVAILABLE_DENY_MESSAGE);
    }

    if (lookup.kind === 'none') {
      return isBotSession === true
        ? deny(BOT_POLICY_INACTIVE_DENY_MESSAGE)
        : { outcome: 'pass-through', isBotSession: false };
    }

    if (lookup.kind === 'refused') {
      return deny(
        lookup.reason?.trim()
          ? `Bot run policy refused: ${lookup.reason}`
          : BOT_POLICY_INACTIVE_DENY_MESSAGE,
      );
    }

    if (lookup.kind === 'unavailable') {
      if (isBotSession === false) {
        onError?.(
          new Error(lookup.reason || BOT_POLICY_UNAVAILABLE_DENY_MESSAGE),
          toolName,
        );
        return { outcome: 'pass-through', isBotSession: false };
      }
      return deny(
        lookup.reason?.trim()
          ? `Bot run policy unavailable: ${lookup.reason}`
          : BOT_POLICY_UNAVAILABLE_DENY_MESSAGE,
      );
    }

    if (lookup.kind !== 'active') {
      return deny(BOT_POLICY_UNAVAILABLE_DENY_MESSAGE);
    }

    const policy = parseBotRunPolicySnapshot(lookup.policy);
    if (!policy) {
      return deny(BOT_POLICY_UNAVAILABLE_DENY_MESSAGE);
    }

    if (typeof toolName !== 'string' || toolName.trim().length === 0) {
      return deny('Tool call denied: missing tool name under bot policy.');
    }

    const { botId, runId } = lookup;

    // Rule 2: hostDeny, background shell calls, and deny win at every level,
    // over allow, and for subagents.
    if (
      isBotHostDeniedTool(toolName) ||
      matchesBotToolList(policy.hostDeny, toolName)
    ) {
      return deny(
        `Tool "${toolName}" is denied by host policy for bot sessions.`,
      );
    }
    if (isBackgroundShellToolCall(toolName, input.toolInput)) {
      return deny(
        `Tool "${toolName}" with run_in_background=true is denied by host policy for bot sessions.`,
      );
    }
    if (matchesBotToolList(policy.deny, toolName)) {
      return deny(`Tool "${toolName}" is denied by this bot's tool policy.`);
    }

    // Rule 2b: summary-only no-tools restriction denies every tool call —
    // before safe-tool, AskUserQuestion, and explicit allow exceptions.
    if (policy.noTools === true) {
      return deny(
        `Tool "${toolName}" is denied because tools are disabled for this bot run.`,
      );
    }

    if (policy.available && !matchesBotToolList(policy.available, toolName)) {
      return deny(`Tool "${toolName}" is unavailable to this bot.`);
    }

    const caller = callerDecision(policy, input);
    if (caller === 'deny') {
      return deny(`Tool "${toolName}" is denied by the caller's permissions.`);
    }

    if (caller === 'unattended') {
      return deny(buildBotNoPromptDenyMessage(toolName));
    }

    const explicitlyAllowed = matchesBotToolList(policy.allow, toolName);
    if (
      policy.mode === 'deny' &&
      !SAFE_TOOLS.includes(toolName) &&
      toolName !== 'AskUserQuestion' &&
      !explicitlyAllowed
    ) {
      return deny(
        `Tool "${toolName}" is denied because this bot runs in deny mode.`,
      );
    }

    const active = { policy, botId, runId, isBotSession: true } as const;
    if (caller === 'ask') {
      return { outcome: 'ask', needsAnswer: true, ...active };
    }
    // The SDK starts at ask for an auto-edit cap. Both caller limits have
    // allowed this call, so an automatic bot can still perform file edits.
    const autoEdit =
      policy.delegated === true &&
      policy.mode === 'auto' &&
      policy.callerCap?.level === 'auto-edit' &&
      AUTO_EDIT_TOOLS.includes(toolName);
    const directlyAllowed =
      (explicitlyAllowed || autoEdit) && isDirectAllowEligible(toolName);
    if (seam === 'pre-tool-use') {
      return isDelegatedBotPolicy(policy) &&
        botPolicyInitialLevel(policy) !== 'yolo'
        ? {
            outcome: 'ask',
            needsAnswer: !directlyAllowed && !SAFE_TOOLS.includes(toolName),
            ...active,
          }
        : { outcome: 'no-decision', ...active };
    }

    if (directlyAllowed) {
      return { outcome: 'allow', ...active };
    }
    return { outcome: 'no-decision', ...active };
  } catch (error: unknown) {
    // degradation-audit: reported - caller logs via onError, and the gate
    // fails closed by denying the tool call.
    input.onError?.(error, input.toolName);
    return deny(BOT_POLICY_ERROR_DENY_MESSAGE);
  }
}

/**
 * Builds the matcher-less `PreToolUse` hook and `canUseTool` pre-check for a
 * bot session.
 */
export function createBotRunPolicyGate(
  options: BotRunPolicyGateOptions,
): BotRunPolicyGate {
  const isBotSession = options.isBotSession ?? true;

  const isAttended = (
    lookup: BotRunAttendanceLookup,
    toolName: string,
  ): boolean => {
    try {
      return options.isAttended?.(lookup) === true;
    } catch (error: unknown) {
      // degradation-audit: reported - the run counts as unattended and the
      // hook denies the call (fail closed).
      options.onError?.(error, toolName);
      return false;
    }
  };

  const hook: HookCallback = async (hookInput) => {
    if (hookInput.hook_event_name !== 'PreToolUse') return {};
    try {
      const baseIds = options.getIds();
      const ids: BotRunPolicyLookupIds = {
        routingId: baseIds.routingId,
        sessionId:
          baseIds.sessionId ||
          (typeof hookInput.session_id === 'string' &&
          hookInput.session_id.length > 0
            ? hookInput.session_id
            : undefined),
      };
      const decision = decideBotToolCall({
        provider: options.provider,
        callerCapProvider: options.callerCapProvider,
        ids,
        toolName: hookInput.tool_name,
        toolInput: hookInput.tool_input,
        seam: 'pre-tool-use',
        isBotSession,
        onError: options.onError,
      });
      if (decision.outcome === 'deny') {
        return hookDeny(decision.reason);
      }
      if (decision.outcome === 'ask') {
        if (
          decision.needsAnswer &&
          !isAttended({ runId: decision.runId, ...ids }, hookInput.tool_name)
        ) {
          return hookDeny(buildBotNoPromptDenyMessage(hookInput.tool_name));
        }
        // A PermissionRequest hook of a settings file must not decide a call
        // of an attended delegated run. This `ask` does not prevent that: it
        // must be handled before the host marks delegated tabs as attended.
        return hookAsk(
          `Tool "${hookInput.tool_name}" needs a decision from the bot's permission handler.`,
        );
      }
      return {};
    } catch (error: unknown) {
      // degradation-audit: reported - fail closed if getIds() or hook throws.
      options.onError?.(error, hookInput.tool_name);
      return hookDeny(BOT_POLICY_ERROR_DENY_MESSAGE);
    }
  };

  const canUseTool: CanUseTool = async (toolName, input, context) => {
    let decision: BotToolCallDecision;
    try {
      decision = decideBotToolCall({
        provider: options.provider,
        callerCapProvider: options.callerCapProvider,
        ids: options.getIds(),
        toolName,
        toolInput: input,
        seam: 'can-use-tool',
        isBotSession,
        onError: options.onError,
      });
    } catch (error: unknown) {
      // degradation-audit: reported - fail closed if getIds() throws.
      options.onError?.(error, toolName);
      return {
        behavior: 'deny',
        message: BOT_POLICY_ERROR_DENY_MESSAGE,
        interrupt: false,
      };
    }

    if (decision.outcome === 'deny') {
      return {
        behavior: 'deny',
        message: decision.reason,
        interrupt: false,
      };
    }
    if (decision.outcome === 'allow') {
      return {
        behavior: 'allow',
        updatedInput: input,
      };
    }
    if (decision.outcome === 'ask') {
      if (options.prompt) {
        const promptContext = { ...context, [BOT_CALLER_ASK]: true };
        return options.prompt(toolName, input, promptContext);
      }
    } else if (options.next) {
      return options.next(toolName, input, context);
    }
    return {
      behavior: 'deny',
      message: BOT_POLICY_NO_NEXT_CALLBACK_DENY_MESSAGE,
      interrupt: false,
    };
  };

  return {
    hookMatcher: { hooks: [hook] },
    canUseTool,
  };
}
