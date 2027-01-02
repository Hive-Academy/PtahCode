/**
 * SDK Query Options Builder - Constructs SDK query configuration
 *
 * Extracted from SdkAgentAdapter to separate concerns.
 * Handles the complex configuration building for SDK queries including:
 * - System prompt configuration
 * - MCP server setup
 * - Permission callbacks
 * - Subagent hooks
 * - Environment variables
 *
 * Single Responsibility: Build SDK query options from session config
 */

import {
  isLimitedChildPolicy,
  limitSdkPermissionMode,
  resolveSdkPermissionMode,
} from '../permission/sdk-permission-mode';
import { BOT_HOST_DENIED_TOOLS } from '../permission/bot-host-denied-tools';
import { createBotRunPolicyGate } from '../permission/bot-run-policy-gate';
import type { BotRunAttendancePort } from '../permission/bot-run-attendance.port';
import type { CallerCapProvider } from '../permission/caller-cap.provider';
import { parseBotRunPolicySnapshot } from '../permission/bot-run-policy-snapshot';
import {
  botPolicyInitialLevel,
  isDelegatedBotPolicy,
  type BotRunPolicyLookup,
  type BotRunPolicyLookupIds,
  type BotRunPolicyProvider,
} from '../permission/bot-run-policy.provider';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  type AdmittedBotAccess,
  type IMemoryOwnerResolver,
} from '@ptah-extension/memory-contracts';
import {
  sessionBotId,
  type SessionMetadataStore,
} from '../session-metadata-store';
import { injectable, inject } from 'tsyringe';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import {
  normalizeOutputStyleSelection,
  OUTPUT_STYLE_TOKENS,
  type OutputStyleSessionActivationService,
} from '@ptah-extension/output-styles';
import {
  PLATFORM_TOKENS,
  INTERACTIVE_MCP_CREDENTIAL_MAX_AGE_MS,
  isGatewayRoutingId,
  resolveWorkspaceSkillPath,
  type FirstCallSections,
  type HostKind,
  type IWorkspaceProvider,
  type IMcpCallerCredentials,
  type IMcpGateway,
} from '@ptah-extension/platform-core';
import { createCronApprovalGate } from '../permission/cron-approval-gate';
import {
  BUNDLED_CLAUDE_VERSION,
  gateSupport,
  type GateFailure,
} from '../permission/prompt-settlement';
import { readRemoteQuery } from '../remote-admission';
import { createDesktopSubagentGate } from '../permission/desktop-subagent-gate';
import {
  appendToSystemPrompt,
  readLimitedChildInstructions,
} from '../permission/limited-child-instructions';
import type { UnattendedSessionPolicyRegistry } from '../permission/unattended-session-policy.registry';
import {
  createSessionGatewayGate,
  gatewayServesPtah,
} from './gateway-session-wiring';
import { authWorkspaceOf } from './auth-workspace';
import { MemoryPromptInjector } from './memory-prompt-injector';
import { findDuplicateClaudeMdExcludes } from './claude-md-dedup';
import { CodeSymbolPromptInjector } from './code-symbol-prompt-injector';
import { createKnowledgeInjectionGate } from './knowledge-injection-gate';
import type { KnowledgePromptInjector } from './knowledge-prompt-injector';
import {
  KNOWLEDGE_CONTRACT_TOKENS,
  type IKnowledgeDecisionResolver,
} from '@ptah-extension/knowledge-contracts';
import { redactMcpUrl, redactMcpOverrideMap } from './redact-mcp-url';
import {
  buildSessionName,
  buildUniqueSuffix,
  deriveWorkspaceLabel,
} from './session-name.builder';
import type { ActivityHold } from './no-activity-watchdog';
import {
  AISessionConfig,
  ANTHROPIC_DIRECT_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
  AuthEnv,
  SessionId,
  TabId,
  PTAH_MCP_SERVER_NAME,
  resolveSubagentPromptCacheTtl,
  type AuthScope,
  type ResolvedProviderEnv,
  type SubagentPromptCacheTtl,
  type EffectiveCapabilitySet,
  type ICapabilityResolver,
  type McpHttpServerOverride,
  type McpToolProfile,
  type PermissionLevel,
  type SessionMcpNotice,
  type PhaseKind,
  type PhaseDispatchV1,
  type PhaseSkillV1,
  type BotRunPolicySnapshot,
} from '@ptah-extension/shared';
import { SDK_TOKENS } from '../di/tokens';
import {
  createDelegateFirstHooks,
  isSpawnTool,
  type DelegateFirstHooks,
} from '../delegate-first/delegate-first-hooks';
import type { DelegateFirstService } from '../delegate-first/delegate-first.service';
import {
  AUTH_PROVIDERS_TOKENS,
  type ClaudeAccountNamedRoute,
  type ClaudeAccountNamedResolvedResourceContext,
  type ClaudeAccountRoute,
  type ClaudeCertifiedLaunchContext,
} from '@ptah-extension/auth-providers-tokens';
import type { IProviderEnvResolver } from '../auth/provider-env-resolver.port';
import type { IAuthEnvProvider } from '../auth-env.port';
import {
  ambientRoutingNotice,
  composeChildEnv,
  describeAmbientRouting,
  shouldReportAmbientRouting,
} from './compose-child-env';
import { AmbientEnvSeed } from './ambient-env-seed';
import { authViewOf } from './auth-view';
import {
  ClaudeCertifiedLaunchRefusal,
  assertCertifiedLaunch,
  certifiedNamedEnv,
  type ClaudeActualLaunch,
  type ClaudeRunPolicyKey,
} from './claude-certified-launch';
import { SdkError, ModelNotAvailableError } from '../errors';
import { assertSdkAuthProvider } from '../errors/auth-required.error';
import { SdkPermissionHandler } from '../sdk-permission-handler';
import { SubagentHookHandler } from './subagent-hook-handler';
import { CompactionConfigProvider } from './compaction-config-provider';
import {
  CompactionHookHandler,
  type CompactionStartCallback,
} from './compaction-hook-handler';
import {
  WorktreeHookHandler,
  type WorktreeCreatedCallback,
  type WorktreeRemovedCallback,
} from './worktree-hook-handler';
import { PostToolUseHookHandler } from './post-tool-use-hook-handler';
import { SessionStartHookHandler } from './session-start-hook-handler';
import {
  COMMAND_CENTER_DISALLOWED_TOOLS,
  createCommandCenterHooks,
} from './command-center-tools';
import { UserPromptSubmitHookHandler } from './user-prompt-submit-hook-handler';
import { UserPromptExpansionHookHandler } from './user-prompt-expansion-hook-handler';
import { StopHookHandler } from './stop-hook-handler';
import { StopFailureHookHandler } from './stop-failure-hook-handler';
import { SubagentStopHookHandler } from './subagent-stop-hook-handler';
import { TeammateLifecycleHookHandler } from './teammate-lifecycle-hook-handler';
import { SessionEndHookHandler } from './session-end-hook-handler';
import { ToolFailureHookHandler } from './tool-failure-hook-handler';
import {
  classifyCliNotice,
  type SessionMcpStatusCallbackRegistry,
} from './session-mcp-status-callback-registry';
import type { McpServerBackoffService } from './mcp-server-backoff.service';
import {
  CanUseTool,
  HookCallback,
  HookEvent,
  HookCallbackMatcher,
  McpHttpServerConfig,
  type ModelInfo,
  type SdkBeta,
  type Options,
  type Settings,
} from '../types/sdk-types/claude-sdk.types';
import { z } from 'zod';
import type { SDKUserMessage } from './session-lifecycle-manager';
import {
  getAnthropicProvider,
  getAllAnthropicProviders,
  includesUserSettingSource,
} from '@ptah-extension/shared';
import {
  autoCompactModelClass,
  isFirstPartyAnthropicBaseUrl,
  resolveAutoCompactControl,
  type AutoCompactSettings,
} from './auto-compact-control';
import {
  type BetaDecision,
  credentialKind,
  describeClaudeRoute,
  endpointCategory,
} from './claude-route-summary';
import type { SdkRuntimeStateService } from './sdk-runtime-state.service';
import { SdkModelService, TIER_ENV_VAR_MAP } from './sdk-model-service';
import { experimentalBetaEnv, firstByteTimeoutEnv } from './build-safe-env';
import {
  CLAUDE_BUNDLED_SKILL_IDS,
  isSyncedClaudeSkillId,
  readClaudeBuiltinOptInSettings,
  resolveClaudeBuiltinPolicy,
  withoutCollidingBuiltinSkillDenials,
  type ClaudeBuiltinPolicy,
} from './claude-builtin-catalog';
import {
  discoverClaudeSkillNames,
  guardClaudeBuiltinSkillDenials,
} from './claude-skill-name-discovery';
import {
  readSyncedClaudeSkills,
  resolveClaudeConfigDir,
} from './synced-claude-skills.reader';
import {
  CODEX_PROXY_TOKEN_PLACEHOLDER,
  OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
  OLLAMA_AUTH_TOKEN_PLACEHOLDER,
} from '@ptah-extension/shared';
import { PTAH_CORE_SYSTEM_PROMPT } from '../prompt-harness/ptah-core-prompt';
import {
  emptySections,
  type SectionLengths,
} from './session-lifecycle/first-call-metrics';
import {
  PTAH_UI_HINT,
  VISUAL_REPORTS_TEXT,
  visualReportsActive,
} from '../prompt-harness';
import { buildPtahInstructionBundle } from '../prompt-harness/ptah-instruction-bundle';
import {
  buildPtahFullPrompt,
  SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
} from '../prompt-harness/ptah-full-prompt';
import { PTAH_MCP_PORT, PTAH_DISABLE_SDK_AUTO_MEMORY } from '../constants';
import { claudeSupportsMcpInitializeDelivery } from './mcp-servers-delivery';

/**
 * Claude Code ends an HTTP MCP call after 60 s without this value. A browser
 * approval card waits 5 minutes for the person, so the call must wait longer.
 */
const PTAH_MCP_TOOL_TIMEOUT_MS = 330_000;

/**
 * Placeholders `ModelResolver.resolve()` can hand back when a tier has no
 * concrete mapping: the bare tier names and the literal `'default'`. They name
 * a slot, not a model, so the identity block must be omitted rather than
 * announce "You are running as sonnet".
 */
const UNRESOLVED_MODEL_IDS: ReadonlySet<string> = new Set<string>([
  'default',
  ...Object.keys(TIER_ENV_VAR_MAP),
]);

/**
 * Build model identity clarification prompt for third-party providers
 *
 * When using Anthropic-compatible providers (Z.AI, OpenRouter, etc.), the Claude SDK's
 * 'claude_code' preset injects "You are Claude" into the system prompt. This causes
 * third-party models like GLM to incorrectly identify themselves as Claude.
 *
 * This function generates a clarification prompt that overrides the identity
 * when a third-party provider is active.
 *
 * `resolvedModel` MUST be the same value handed to `Options.model` — i.e. the
 * output of `SdkModelService.resolveModelId()` for THIS session. It used to be
 * derived here as `OPUS || SONNET || HAIKU`, which picks the first tier that
 * happens to be defined rather than the tier the session runs on: a
 * `modelTier: 'sonnet'` spawn on a provider whose opus and sonnet mappings
 * differ was ordered to identify as the opus model. Because the block ends with
 * "takes precedence over any other identity instructions", the agent then
 * authoritatively reported a model it was not running.
 *
 * @param providerId - The active provider ID (e.g., 'z-ai', 'openrouter')
 * @param resolvedModel - The concrete model id this session runs on
 * @returns Identity clarification prompt, or undefined when the provider is
 *   Anthropic itself or the model cannot be resolved to a concrete id (a
 *   missing clarification beats a confidently wrong one)
 */
export function buildModelIdentityPrompt(
  providerId: string | null,
  resolvedModel: string | undefined,
): string | undefined {
  if (!providerId) {
    return undefined;
  }

  const provider = getAnthropicProvider(providerId);
  if (!provider) {
    return undefined;
  }

  const actualModel = resolvedModel?.trim();
  if (!actualModel || UNRESOLVED_MODEL_IDS.has(actualModel.toLowerCase())) {
    return undefined;
  }
  return `# Model Identity Clarification

IMPORTANT: You are running as **${actualModel}** provided by **${provider.name}**, NOT Claude by Anthropic.

When asked about your identity, model, or capabilities:
- State that you are ${actualModel} from ${provider.name}
- Do NOT claim to be Claude, Claude Opus, Claude Sonnet, or any Anthropic model
- You may mention you are running through an Anthropic-compatible API interface

This clarification takes precedence over any other identity instructions in the system prompt.`;
}

/**
 * Get the active provider ID from environment
 * Returns the provider ID if using a third-party provider, null if using Anthropic directly
 */
export function getActiveProviderId(authEnv: AuthEnv): string | null {
  const baseUrl = authEnv.ANTHROPIC_BASE_URL;
  if (!baseUrl || baseUrl.includes('api.anthropic.com')) {
    return null;
  }
  if (authEnv.ANTHROPIC_AUTH_TOKEN === CODEX_PROXY_TOKEN_PLACEHOLDER) {
    return 'openai-codex';
  }
  if (authEnv.ANTHROPIC_AUTH_TOKEN === OPENROUTER_PROXY_TOKEN_PLACEHOLDER) {
    return 'openrouter';
  }
  // Merged list — a session running through a user-defined entry must still
  // resolve back to its provider id, or the model-identity system prompt is
  // never injected for that session.
  const providers = getAllAnthropicProviders();
  // Local servers share a host, so the exact address decides first.
  const exact = providers.find(
    (provider) =>
      provider.baseUrl &&
      provider.baseUrl.replace(/\/$/, '') === baseUrl.replace(/\/$/, ''),
  );
  if (exact) return exact.id;
  for (const provider of providers) {
    if (!provider.baseUrl) continue;
    try {
      if (baseUrl.includes(new URL(provider.baseUrl).hostname)) {
        return provider.id;
      }
    } catch {
      // A malformed base URL on one entry must not abort the whole scan.
      continue;
    }
  }

  return null;
}

/**
 * Whether this `AuthEnv` carries a credential the Anthropic API treats as an
 * "API key user".
 *
 * The two accepted shapes are the two an auth strategy can write:
 * `ANTHROPIC_API_KEY` (the direct Anthropic key path) and
 * `ANTHROPIC_AUTH_TOKEN` (the per-provider bearer path). A `claudeCli` session
 * has NEITHER by design -- `CliStrategy` writes no env vars at all and lets the
 * binary read its own credential store -- which is exactly the case this
 * predicate exists to separate from "Anthropic direct".
 *
 * Whitespace-only counts as absent: the translation-proxy path assigns
 * `ANTHROPIC_API_KEY = ''` to clear it rather than deleting the key, so a
 * presence check on the key alone would read a cleared slot as a credential.
 */
export function hasApiCredential(authEnv: AuthEnv): boolean {
  return credentialKind(authEnv) !== 'none';
}

/**
 * The provider id an `AuthEnv` was built for, for building an `AuthScope`
 * (#1715, B11), when no more authoritative source is available (see
 * `authEnvProvider`/`IAuthEnvProvider.resolveActiveAuth[ForPath]`, which
 * callers prefer first). Reuses the same two signals the file already reads
 * elsewhere rather than inventing a third provider-id source:
 * {@link getActiveProviderId} names a third party by its base URL / token
 * placeholder, and {@link hasApiCredential} is what already distinguishes a
 * direct-Anthropic API key from an ambient `claudeCli` login (neither writes
 * a base URL).
 *
 * **Known gap, deliberately not fixed here**: a provider whose
 * `ANTHROPIC_BASE_URL` is a local translation-proxy loopback address
 * (Sakana; a user-defined `lane: 'openai'` entry) cannot be recovered by
 * `getActiveProviderId`'s hostname match against the provider registry's
 * PUBLIC base URL — the loopback socket's hostname never matches. This
 * function is therefore only safe as a last-resort fallback, never as the
 * primary provider-id source.
 */
export function authEnvProviderId(authEnv: AuthEnv): string {
  return (
    getActiveProviderId(authEnv) ??
    (hasApiCredential(authEnv)
      ? ANTHROPIC_DIRECT_PROVIDER_ID
      : CLAUDE_CLI_PROVIDER_ID)
  );
}

/**
 * Input for assembleSystemPrompt() pure function.
 * Encapsulates all parameters needed to build the system prompt
 * for both SdkQueryOptionsBuilder and PtahCliAdapter.
 */
export interface AssembleSystemPromptInput {
  /** Active provider ID (from getActiveProviderId) - for model identity clarification */
  providerId: string | null;
  /**
   * The concrete model id this session runs on — the SAME value assigned to
   * `Options.model`. Feeds `buildModelIdentityPrompt`; when it cannot be
   * resolved the identity block is omitted rather than guessed.
   */
  resolvedModel: string | undefined;
  /** User's custom system prompt (from sessionConfig or UI) */
  userSystemPrompt?: string;
  /**
   * Output-style BODY to append (TASK_2026_197, Req 5.2).
   *
   * Populated ONLY when `ActivationDecision.path === 'inject'` — a user-tier
   * style FILE on a localhost-proxy provider, where `settingSources` drops
   * `'user'` and the SDK never scans `~/.claude/output-styles/` at all. Every
   * other case rides the flag tier (`Options.settings.outputStyle`) instead,
   * which is why this is a separate field from `outputStyleName` and why the
   * two can never both be set — see `assertSingleOutputStylePath`.
   */
  outputStyleBody?: string;
  /** Whether the MCP server is currently running */
  mcpServerRunning: boolean;
  /** Enhanced prompts content (AI-generated guidance) */
  enhancedPromptsContent?: string;
  /** Selected preset: 'claude_code', 'enhanced', or undefined for auto-select */
  preset?: string;
  /** Whether this session may receive the ptah-ui authoring hint. */
  ptahUiHint?: boolean;
  /**
   * The result of `visualReportsActive` for this session. Only
   * `SdkQueryOptionsBuilder` sets it; lane callers leave it unset, so their
   * prompts never carry the "Visual reports" switch text.
   */
  visualReports?: boolean;
}

/**
 * Result of system prompt assembly.
 *
 * Always uses 'preset-append' mode — the SDK's claude_code preset is the base,
 * and our content is appended on top. This preserves the SDK's critical MCP
 * handling, tool routing, and environment context instructions.
 */
export interface SystemPromptAssemblyResult {
  mode: 'preset-append';
  content: string | undefined;
}

/**
 * Assemble the system prompt from its constituent parts.
 *
 * Always uses the SDK's `claude_code` preset as the base — this provides critical
 * built-in behavioral guidance, MCP server handling, tool routing, and environment
 * context that the agent needs to function correctly.
 *
 * PTAH_CORE_SYSTEM_PROMPT is always appended to the preset. It carries only what
 * the preset lacks: the Ptah environment context, the single MCP substitution
 * table, the agent hierarchy and CLI delegation rules, AskUserQuestion and
 * permission-denial guidance, orchestration, a git/PR rule that defers to the
 * workspace's own instructions, and webview formatting. Generic coding behaviour
 * stays in the preset and is not restated. The only deliberate repeat is the MCP
 * handshake, which summarizes the substitution table derived from the same
 * constant. Enhanced prompts (project-specific guidance from the setup wizard)
 * are also appended when available.
 *
 * Shared function used by SdkQueryOptionsBuilder and PtahCliAdapter.
 *
 * @param input - All parameters needed for prompt assembly
 * @returns Assembly result with mode and content (always preset-append)
 */
export function assembleSystemPrompt(
  input: AssembleSystemPromptInput,
  lengths?: SectionLengths,
): SystemPromptAssemblyResult {
  const {
    identityPrompt,
    corePrompt,
    uiHint,
    visualReportsText,
    userSystemPrompt,
    outputStyleBody,
    enhancedPromptsContent,
  } = buildPtahInstructionBundle({
    identityPrompt: buildModelIdentityPrompt(
      input.providerId,
      input.resolvedModel,
    ),
    ptahUiHint: input.ptahUiHint,
    visualReports: input.visualReports,
    userSystemPrompt: input.userSystemPrompt,
    outputStyleBody: input.outputStyleBody,
    enhancedPromptsContent: input.enhancedPromptsContent,
  });
  if (lengths) {
    lengths.identity_chars = identityPrompt?.length ?? 0;
    lengths.ui_chars = (uiHint?.length ?? 0) + (visualReportsText?.length ?? 0);
    lengths.core_chars = corePrompt.length;
    lengths.user_system_chars = userSystemPrompt?.length ?? 0;
    lengths.style_chars = outputStyleBody?.trim() ? outputStyleBody.length : 0;
    lengths.guidance_chars = enhancedPromptsContent?.trim()
      ? enhancedPromptsContent.length
      : 0;
  }
  const appendParts: string[] = [];
  if (identityPrompt) {
    appendParts.push(identityPrompt);
  }
  appendParts.push(corePrompt);
  if (uiHint !== undefined) {
    appendParts.push(uiHint);
  }
  if (visualReportsText !== undefined) {
    appendParts.push(visualReportsText);
  }
  if (userSystemPrompt) {
    appendParts.push(userSystemPrompt);
  }
  // Preset-route style injection; the flag route leaves this field unset.
  if (outputStyleBody?.trim()) {
    appendParts.push(outputStyleBody);
  }
  if (enhancedPromptsContent?.trim()) {
    appendParts.push(enhancedPromptsContent);
  }

  return {
    mode: 'preset-append',
    content: appendParts.length > 0 ? appendParts.join('\n\n') : undefined,
  };
}

/** The two `AISessionConfig` fields that carry an output-style activation. */
type OutputStyleActivationFields = Pick<
  AISessionConfig,
  'outputStyleName' | 'outputStyleBody'
>;

/**
 * Defensive guard: the flag field and the inject field must never both be set.
 *
 * `OutputStyleActivationResolver` defines `inject` as `!fileVisible`, so the
 * two branches are complements of one boolean and this is unreachable through
 * the supported path. It is asserted anyway because the failure mode it
 * guards is silent — a style applied through BOTH the flag tier and the
 * appended prompt is a doubled instruction the user cannot see (R3 / Req 5.3).
 * Throwing here makes a future regression loud at session start instead.
 */
export function assertSingleOutputStylePath(
  sessionConfig?: OutputStyleActivationFields,
): void {
  if (sessionConfig?.outputStyleName && sessionConfig?.outputStyleBody) {
    throw new SdkError(
      'Output style activation is ambiguous: outputStyleName and ' +
        'outputStyleBody are both set. ActivationDecision guarantees exactly ' +
        'one of them; this is a regression in the activation resolver or in ' +
        'the chat-session call site.',
    );
  }
}

/**
 * Build the SDK's FLAG-tier settings object for one session.
 *
 * `PTAH_DISABLE_SDK_AUTO_MEMORY` is a MODULE-LEVEL object handed to the SDK by
 * reference on every query. Mutating it to carry a style would leak that style
 * into every later session, including sessions that chose none (G4) — so a
 * style is merged into a FRESH spread and the shared constant is only ever
 * read.
 *
 * When no style is active, a cached clone of the shared settings is returned
 * with the skill listing cap; the shared constant is never mutated. `outputStyle`
 * stays absent rather than `undefined` or `'default'`, so the flag tier does not
 * clobber a style the user picked for their own Claude Code CLI usage (G4b).
 *
 * The same rule governs auto compaction: `autoCompact` comes from
 * `resolveAutoCompactControl`, which yields `{}` when Ptah has no opinion, and
 * only its present keys are merged. With neither a style nor an auto-compact
 * key, the shared constant is still returned untouched.
 *
 * `subagentPromptCacheTtl` follows the same rule: only the main-session
 * `build()` passes it (the `sdkValue` of `resolveSubagentPromptCacheTtl`), and
 * an undefined value emits no key. `disableBundledSkills` is also emitted only
 * when the session has no enabled SDK bundled skill. `disableSkillShellExecution`
 * is emitted only for a delegated bot run below full auto.
 */
const PTAH_DISABLE_SDK_AUTO_MEMORY_WITH_SKILL_CAP: Settings = Object.freeze({
  ...PTAH_DISABLE_SDK_AUTO_MEMORY,
  skillListingMaxDescChars: 200,
});

const PTAH_DISABLE_SDK_AUTO_MEMORY_WITH_BUNDLED_SKILLS_DISABLED: Settings =
  Object.freeze({
    ...PTAH_DISABLE_SDK_AUTO_MEMORY_WITH_SKILL_CAP,
    disableBundledSkills: true,
  });

export function buildFlagSettings(
  sessionConfig?: OutputStyleActivationFields,
  autoCompact?: AutoCompactSettings,
  capabilityFlags?: Partial<SessionCapabilityFlags>,
  subagentPromptCacheTtl?: SubagentPromptCacheTtl,
  claudeMdExcludes?: readonly string[],
  disableBundledSkills = false,
  disableSkillShellExecution = false,
): Settings {
  assertSingleOutputStylePath(sessionConfig);
  const styleName = normalizeOutputStyleSelection(
    sessionConfig?.outputStyleName,
  );
  const autoCompactKeys: AutoCompactSettings = {
    ...(autoCompact?.autoCompactEnabled === false
      ? { autoCompactEnabled: false }
      : {}),
    ...(autoCompact?.autoCompactWindow !== undefined
      ? { autoCompactWindow: autoCompact.autoCompactWindow }
      : {}),
  };
  const capabilityKeys = capabilitySettingsKeys(capabilityFlags);
  if (
    !styleName &&
    Object.keys(autoCompactKeys).length === 0 &&
    Object.keys(capabilityKeys).length === 0 &&
    subagentPromptCacheTtl === undefined &&
    !claudeMdExcludes?.length &&
    !disableSkillShellExecution
  ) {
    return disableBundledSkills
      ? PTAH_DISABLE_SDK_AUTO_MEMORY_WITH_BUNDLED_SKILLS_DISABLED
      : PTAH_DISABLE_SDK_AUTO_MEMORY_WITH_SKILL_CAP;
  }
  return {
    ...PTAH_DISABLE_SDK_AUTO_MEMORY,
    ...(styleName ? { outputStyle: styleName } : {}),
    ...autoCompactKeys,
    ...capabilityKeys,
    ...(subagentPromptCacheTtl !== undefined ? { subagentPromptCacheTtl } : {}),
    ...(claudeMdExcludes?.length
      ? { claudeMdExcludes: [...claudeMdExcludes] }
      : {}),
    ...(disableBundledSkills ? { disableBundledSkills: true } : {}),
    ...(disableSkillShellExecution ? { disableSkillShellExecution: true } : {}),
    skillListingMaxDescChars: 200,
  };
}

/** Attach query-derived context once, at the SDK input boundary. */
async function* withInitialQueryContext(
  source: AsyncIterable<SDKUserMessage>,
  context: string,
): AsyncIterable<SDKUserMessage> {
  let pendingContext = true;
  for await (const turn of source) {
    if (
      !pendingContext ||
      turn.isSynthetic ||
      turn.parent_tool_use_id !== null
    ) {
      yield turn;
      continue;
    }
    pendingContext = false;
    const { message } = turn;
    const content =
      typeof message.content === 'string'
        ? [{ type: 'text' as const, text: message.content }]
        : message.content;
    const firstText = content.find((block) => block.type === 'text');
    if (firstText?.text.trimStart().startsWith('/')) {
      // Preserve native slash-command dispatch, as for stop context in the stream pump.
      yield {
        type: 'user',
        parent_tool_use_id: null,
        session_id: turn.session_id,
        isSynthetic: true,
        shouldQuery: false,
        message: { role: 'user', content: context },
      };
      yield turn;
    } else {
      yield {
        ...turn,
        message: {
          ...message,
          content: [{ type: 'text', text: context }, ...content],
        },
      };
    }
  }
}

/**
 * Turn cap for a query whose `AISessionConfig` sets no `maxTurns`. Generous
 * enough for long unattended child sessions, still a backstop against a query
 * looping forever (TASK_2026_2378 D1).
 */
export const DEFAULT_SESSION_MAX_TURNS = 1000;

/** Tools that spawn a subagent; the SDK has shipped it under both names. */
const SUBAGENT_SPAWN_TOOLS: readonly string[] = ['Task', 'Agent'];

/**
 * Whether a session built with these tool options can spawn subagents: no
 * subagent tool is disallowed, and an explicit tool list (rather than a
 * preset) still contains one. This is the `'auto'` gate of
 * `resolveSubagentPromptCacheTtl`.
 */
export function canSpawnSubagents(
  options: Pick<Options, 'tools' | 'disallowedTools'>,
): boolean {
  const isSubagentTool = (name: string) => SUBAGENT_SPAWN_TOOLS.includes(name);
  if (options.disallowedTools?.some(isSubagentTool)) return false;
  return Array.isArray(options.tools)
    ? options.tools.some(isSubagentTool)
    : true;
}

/**
 * The capability decisions that ride the FLAG tier (TASK_2026_560, C5).
 *
 * The flag tier outranks user, project and local settings, so a server denied
 * here stays off even when the user's own `enableAllProjectMcpServers` or a
 * repository `.mcp.json` would load it. That is also why this is the same on a
 * direct session and on a proxied one: a custom base URL drops the `user`
 * setting source, but it never drops the flag tier.
 */
export interface SessionCapabilityFlags {
  /** Servers that must not load: policy-denied plus the back-off set. */
  deniedMcpServers: readonly string[];
  /** Repository-declared servers the user approved explicitly. */
  approvedProjectMcpServers: readonly string[];
  /** Skill names hidden through `skillOverrides`, bare and `plugin:skill`. */
  deniedSkillNames: readonly string[];
}

/** Settings keys for {@link SessionCapabilityFlags}; empty lists emit nothing. */
function capabilitySettingsKeys(
  flags: Partial<SessionCapabilityFlags> | undefined,
): Pick<
  Settings,
  | 'disabledMcpjsonServers'
  | 'deniedMcpServers'
  | 'enabledMcpjsonServers'
  | 'skillOverrides'
> {
  const denied = flags?.deniedMcpServers ?? [];
  const approved = flags?.approvedProjectMcpServers ?? [];
  const skills = flags?.deniedSkillNames ?? [];
  return {
    ...(denied.length > 0
      ? {
          disabledMcpjsonServers: [...denied],
          deniedMcpServers: denied.map((serverName) => ({ serverName })),
        }
      : {}),
    ...(approved.length > 0 ? { enabledMcpjsonServers: [...approved] } : {}),
    ...(skills.length > 0
      ? {
          skillOverrides: Object.fromEntries(
            skills.map((name) => [name, 'off' as const]),
          ),
        }
      : {}),
  };
}

/**
 * The flag-tier lists for one session under `policy`.
 *
 * - Verified: the policy's denied servers plus the back-off set, the
 *   explicitly approved repository servers (never one that is also denied —
 *   back-off wins, AC-4.7), and the denied skills. ptah is denied only when
 *   the policy turned it OFF.
 * - Unverified: only the back-off set, plus ptah when a readable store turned
 *   it OFF. Nothing else can be trusted, and the
 *   caller runs strict MCP with `skills: []` instead (see
 *   {@link capabilityIsolationOptions}), so no list here could widen anything.
 */
export function capabilityFlagsFor(
  policy: EffectiveCapabilitySet,
  backingOffServers: readonly string[],
): SessionCapabilityFlags {
  if (policy.status !== 'verified') {
    // ptah OFF comes from a store that WAS readable, so it is trusted and
    // denied here exactly as on the verified path.
    return {
      deniedMcpServers: uniqueNames([
        ...(policy.ptahEnabled ? [] : [PTAH_MCP_SERVER_NAME]),
        ...backingOffServers,
      ]),
      approvedProjectMcpServers: [],
      deniedSkillNames: [],
    };
  }
  const denied = uniqueNames([
    ...policy.deniedMcpServers.filter((name) => name !== PTAH_MCP_SERVER_NAME),
    ...(policy.ptahEnabled ? [] : [PTAH_MCP_SERVER_NAME]),
    ...backingOffServers,
  ]);
  const deniedSet = new Set(denied);
  return {
    deniedMcpServers: denied,
    approvedProjectMcpServers: uniqueNames(
      policy.approvedProjectMcpServers,
    ).filter((name) => !deniedSet.has(name)),
    deniedSkillNames: uniqueNames(policy.deniedSkillNames),
  };
}

/**
 * Add the Claude built-in skill denials (TASK_2026_853) to a session's flag
 * lists, on the verified path only.
 *
 * Unverified: the session already runs with `skills: []` (see
 * {@link capabilityIsolationOptions}), which hides every skill, so the lists
 * stay exactly as {@link capabilityFlagsFor} returned them. Built-in TOOL
 * denials are not here: they ride `Options.disallowedTools` on both paths.
 */
export function withClaudeBuiltinSkillDenials(
  flags: SessionCapabilityFlags,
  policy: Pick<EffectiveCapabilitySet, 'status'>,
  builtinPolicy: Pick<ClaudeBuiltinPolicy, 'deniedSkillNames'>,
): SessionCapabilityFlags {
  if (policy.status !== 'verified') return flags;
  return {
    ...flags,
    deniedSkillNames: uniqueNames([
      ...flags.deniedSkillNames,
      ...builtinPolicy.deniedSkillNames,
    ]),
  };
}

/**
 * The options that isolate a session's MCP and skill sources.
 *
 * - Unverified policy: only the MCP servers passed in `mcpServers` load, and
 *   no skill is listed (`skills: []`), whatever the gateway does.
 * - Verified policy with `ptah` served by the MCP gateway (C11): strict MCP,
 *   so `ptah` is the only MCP source and the CLI does not also load its own
 *   copies of the servers the gateway serves. Skills stay on the flag tier.
 * - Verified policy without the gateway: empty, today's behaviour.
 *
 * Callers spread this before any narrower option (the `'none'` one-shot), and
 * nothing spread after it sets `strictMcpConfig: false`.
 */
export function capabilityIsolationOptions(
  policy: EffectiveCapabilitySet,
  servedByGateway: boolean,
): Pick<Options, 'strictMcpConfig' | 'skills'> {
  if (policy.status !== 'verified')
    return { strictMcpConfig: true, skills: [] };
  return servedByGateway ? { strictMcpConfig: true } : {};
}

/**
 * Remove every server the session must not load from a built `mcpServers` map.
 *
 * Verified: ptah goes only when the policy turned it OFF, and every denied
 * name goes, including one a caller override supplied. Unverified: ptah alone
 * survives (unless the store could be read and says OFF), because every other
 * entry is an override whose policy is unknown.
 */
export function filterMcpServersByPolicy<T>(
  servers: Record<string, T>,
  policy: EffectiveCapabilitySet,
  deniedMcpServers: readonly string[],
): Record<string, T> {
  const denied = new Set(deniedMcpServers);
  return Object.fromEntries(
    Object.entries(servers).filter(([name]) => {
      if (name === PTAH_MCP_SERVER_NAME) return policy.ptahEnabled;
      if (policy.status !== 'verified') return false;
      return !denied.has(name);
    }),
  );
}

/**
 * The policy a session falls back to when none could be resolved: the
 * resolver is not registered, or it threw. Fail closed (R8): unverified, with
 * ptah kept because no readable store says it is OFF.
 */
export function unverifiedCapabilityPolicy(
  cwd: string,
  reason: string,
): EffectiveCapabilitySet {
  return {
    physicalRoot: cwd,
    policyKey: cwd,
    status: 'unverified',
    reasons: [{ path: cwd, error: reason }],
    ptahEnabled: true,
    deniedMcpServers: [],
    approvedProjectMcpServers: [],
    deniedSkillNames: [],
    disabledPluginIds: [],
    harnessFingerprint: '',
  };
}

/**
 * Resolve the capability policy for `cwd`, never throwing and never widening.
 *
 * `ICapabilityResolver.resolve` promises not to throw; the catch is the guard
 * for an implementation that breaks that promise, because a thrown resolver
 * must fail the session CLOSED, not fail it outright and not let it start
 * unrestricted. The logged message keeps the detail; the reason carried to the
 * UI is a fixed phrase.
 */
export async function resolveSessionCapabilityPolicy(
  resolver: ICapabilityResolver | null | undefined,
  cwd: string,
  logger: Pick<Logger, 'warn'>,
  pluginConfigAncestorRoots?: readonly string[],
): Promise<EffectiveCapabilitySet> {
  if (!resolver) {
    logger.warn(
      '[CapabilityPolicy] No capability resolver is registered; the session runs with Ptah tools only and no skills',
      { cwd },
    );
    return unverifiedCapabilityPolicy(
      cwd,
      'the capability resolver is not available',
    );
  }
  try {
    return await (pluginConfigAncestorRoots === undefined
      ? resolver.resolve(cwd)
      : resolver.resolve(cwd, { pluginConfigAncestorRoots }));
  } catch (error: unknown) {
    logger.warn(
      '[CapabilityPolicy] The capability resolver failed; the session runs with Ptah tools only and no skills',
      { cwd, error: error instanceof Error ? error.message : String(error) },
    );
    return unverifiedCapabilityPolicy(cwd, 'the capability resolver failed');
  }
}

/** The chat-chip notice for a session built under an unverified policy. */
export function capabilityPolicyNotice(
  policy: EffectiveCapabilitySet,
): SessionMcpNotice {
  const causes = policy.reasons
    .map((reason) => `${reason.path} (${reason.error})`)
    .join(', ');
  const loaded = policy.ptahEnabled
    ? 'Only Ptah tools are loaded'
    : 'No MCP tools are loaded';
  return {
    code: 'capability-policy-unverified',
    message:
      `${loaded} and skills are off: Ptah couldn't read ${causes || 'the capability policy'}. ` +
      'Fix the file and start a new session.',
  };
}

function uniqueNames(names: readonly string[]): string[] {
  return [...new Set(names)];
}

/**
 * The closed set of values the CLI accepts for `crossSessionInbound`.
 *
 * `accept` is what Ptah asks for: an inbound turn from a peer session is
 * delivered instead of being held until it expires. `hold` and `refuse` are the
 * CLI's other two settings and are listed so a value read from a settings file
 * can be validated against the real set rather than against a guess.
 */
export const CROSS_SESSION_INBOUND_VALUES = [
  'accept',
  'hold',
  'refuse',
] as const;

export type CrossSessionInbound = (typeof CROSS_SESSION_INBOUND_VALUES)[number];

/**
 * Serialize the flag tier for `Options.settings`.
 *
 * This is the ONE place the flag-tier object becomes a string, and it builds no
 * settings object of its own — `buildFlagSettings` stays the single object
 * builder (and keeps returning the frozen shared constant by identity when no
 * style is active).
 *
 * **Why a string and not an object.** The installed `Settings` interface models
 * no `crossSessionInbound` key and carries no index signature, so an object
 * literal with that key does not typecheck and the only object-shaped fixes are
 * a cast, a `@ts-ignore`, or a temp settings file with a lifecycle to own.
 * `Options.settings?: string | Settings` makes the string form type-legal, and
 * the SDK passes a non-object settings value straight through to `--settings`.
 *
 * **Why the parameter is `string` and not `CrossSessionInbound`.** The value is
 * validated against the closed set and OMITTED when it does not match, with a
 * warn. An unrecognised value is worse than no value: the CLI would then hold
 * every inbound message even when a higher-precedence source says `accept`. A
 * TS union alone would not protect a value that arrives from a settings file at
 * runtime.
 *
 * The shared auto-memory settings constant is never mutated. The output always
 * includes the skill description cap and optionally disables bundled skills.
 */
export function buildFlagSettingsArg(
  sessionConfig?: OutputStyleActivationFields,
  crossSessionInbound?: string,
  logger?: Pick<Logger, 'warn'>,
  autoCompact?: AutoCompactSettings,
  capabilityFlags?: Partial<SessionCapabilityFlags>,
  subagentPromptCacheTtl?: SubagentPromptCacheTtl,
  claudeMdExcludes?: readonly string[],
  disableBundledSkills = false,
  disableSkillShellExecution = false,
): string {
  const settings = buildFlagSettings(
    sessionConfig,
    autoCompact,
    capabilityFlags,
    subagentPromptCacheTtl,
    claudeMdExcludes,
    disableBundledSkills,
    disableSkillShellExecution,
  );
  if (crossSessionInbound === undefined) {
    return JSON.stringify(settings);
  }
  const isKnown = (CROSS_SESSION_INBOUND_VALUES as readonly string[]).includes(
    crossSessionInbound,
  );
  if (!isKnown) {
    logger?.warn(
      '[SdkQueryOptionsBuilder] Ignoring unrecognised crossSessionInbound value — ' +
        'the session starts with the default inbound behaviour rather than an ' +
        'unknown one',
      { crossSessionInbound, allowed: CROSS_SESSION_INBOUND_VALUES },
    );
    return JSON.stringify(settings);
  }
  return JSON.stringify({ ...settings, crossSessionInbound });
}

/**
 * Input parameters for building query options
 */
export interface QueryOptionsInput {
  /** Validated phase and host-resolved skills for this SDK session. */
  phase?: PhaseDispatchV1;
  skills?: readonly PhaseSkillV1[];
  /** Certified account route supplied by admission; omitted preserves ambient auth. */
  accountRoute?: ClaudeAccountRoute;
  /**
   * Certified launch for a named `accountRoute`. A named route without it
   * refuses `identity-unproved`; an ambient route ignores it.
   */
  accountLaunch?: ClaudeCertifiedLaunchContext;
  /** Certified resource context for resolving account-scoped prompt styles. */
  accountResources?: ClaudeAccountNamedResolvedResourceContext;
  /** Async iterable stream of user messages */
  userMessageStream: AsyncIterable<SDKUserMessage>;
  /** Controller to abort the query */
  abortController: AbortController;
  /** Session configuration (model, workspace, system prompt) */
  sessionConfig?: AISessionConfig;
  /** Session ID to resume (undefined for new sessions) */
  resumeSessionId?: string;
  /**
   * Session ID for hook tracking.
   * Used by compaction hooks to identify which session triggered compaction.
   */
  sessionId?: string;
  /**
   * Callback for compaction start events.
   * Called when SDK begins compacting (summarizing) conversation history.
   */
  onCompactionStart?: CompactionStartCallback;
  /** Callback when SDK creates a worktree */
  onWorktreeCreated?: WorktreeCreatedCallback;
  /** Callback when SDK removes a worktree */
  onWorktreeRemoved?: WorktreeRemovedCallback;
  /**
   * Whether the MCP server is currently running.
   * When false, MCP config will not be included.
   * This prevents configuring Claude with a dead MCP endpoint.
   * Defaults to true for backward compatibility.
   */
  mcpServerRunning?: boolean;
  /**
   * Enabled project guidance from the workspace's enhanced prompt service.
   * The main chat marks its full-prompt route with `sessionConfig.preset`.
   */
  enhancedPromptsContent?: string;
  /**
   * Initial SDK permission mode based on current autopilot config.
   * Mapped from the per-session level: 'auto-edit' → 'acceptEdits',
   * 'plan' → 'plan', and both 'ask' and 'yolo' → 'default'. YOLO uses
   * 'default' (NOT 'bypassPermissions') on purpose so the canUseTool callback
   * always runs — it auto-approves every tool for yolo while still routing
   * interactive tools (AskUserQuestion/ExitPlanMode) to the UI.
   * Defaults to 'default' (canUseTool callback handles everything).
   */
  permissionMode?: SdkQueryOptions['permissionMode'];
  /**
   * Explicit path to Claude Code CLI executable (cli.js).
   * Passed through to SDK SessionOptions to override the default
   * import.meta.url-based resolution which bakes in the CI runner path at
   * bundle time.
   */
  pathToClaudeCodeExecutable?: string;
  /**
   * When true, resume + forkSession together create a NEW session ID instead
   * of mutating the resumed transcript. Used by the fork-session RPC path.
   * Has no effect unless `resumeSessionId` is also set.
   */
  forkSession?: boolean;
  /**
   * Toggle SDK file checkpointing for this session. Defaults to ON when
   * unspecified — file checkpointing is required by `Query.rewindFiles()`,
   * which is the underlying mechanism for the rewind feature. Pass `false`
   * explicitly to opt out (e.g., performance-sensitive contexts).
   */
  enableFileCheckpointing?: boolean;
  /**
   * When true, the SDK emits `SDKPartialAssistantMessage` events
   * (`subtype: 'stream_event'`) for finer-grained streaming deltas. Mirrors
   * `Options.includePartialMessages` from the Claude Agent SDK. Defaults to
   * ON when unspecified to preserve historical Ptah behavior — the existing
   * stream consumers (StreamTransformer, SdkMessageTransformer) already
   * handle these events. Pass `false` to opt out (reduces event volume on
   * bandwidth-sensitive paths).
   */
  includePartialMessages?: boolean;
  /**
   * When true, the SDK forwards the full nested subagent conversation
   * (assistant/user text + thinking) through the message stream so live
   * subagent transcripts render in the execution tree. Mirrors
   * `Options.forwardSubagentText`. Defaults to ON when unspecified. This is a
   * deliberate killswitch: forwarded text shares the per-session capped event
   * buffer with the root conversation, so a caller can pass `false` to fall
   * back to the lighter task_* summary path if a chatty subagent is observed
   * evicting root/sibling events under load.
   */
  forwardSubagentText?: boolean;
  /**
   * Caller-supplied MCP HTTP server overrides — merged OVER the registry-
   * built map by `mergeMcpOverride` (caller wins on key collision). Reserved
   * for the Anthropic-compatible HTTP proxy. When `undefined` or an empty
   * object, the builder's `mcpServers` output is byte-identical to the prior
   * behavior.
   */
  mcpServersOverride?: Record<string, McpHttpServerOverride>;
  /**
   * The user's initial message text for this turn.
   * Drives memory recall and workspace symbol lookup for the first user turn
   * sent on this query's input stream.
   */
  initialUserQuery?: string;
  /**
   * Per-call AuthEnv override (sourced from a ProviderProfile). When provided,
   * the builder uses these values instead of the DI-singleton AuthEnv for
   * base URL, auth tokens, tier env vars, and provider-identity prompt
   * resolution. Reserved for the Ptah CLI unified-adapter path where the
   * profile carries third-party provider auth.
   */
  authEnvOverride?: AuthEnv;
  /**
   * Resolves the CURRENT per-session permission level, read live by the
   * canUseTool callback on every tool call. Supplied by SessionQueryExecutor
   * bound to the session's SessionRecord so tool gating is scoped per
   * session/workspace instead of read from the global handler field. Omitted
   * by non-interactive callers, which fall back to the global default.
   */
  permissionLevelResolver?: () => PermissionLevel;
  /**
   * The session's no-stream-activity watchdog, as a hold handle.
   *
   * Every blocking branch of `canUseTool` — permission prompt, AskUserQuestion,
   * ExitPlanMode — parks the turn with zero SDK messages in flight, which is
   * indistinguishable from a wedged provider to a timer that only watches the
   * stream. Wrapping the callback in hold/release makes the distinction
   * explicit: time a human spends reading a prompt is never counted against the
   * provider, so a 3-minute deliberation can no longer kill the session
   * (TASK_2026_317). Omitted by callers with no watchdog, which behave exactly
   * as before.
   */
  activityHold?: ActivityHold;
  /**
   * Resolves the session's REAL SDK id, read live when a prompt is raised.
   *
   * The routing ids below are fixed at build time, and for a NEW session the
   * SDK UUID does not exist yet — so they fall back to `sessionConfig.tabId`.
   * That is the correlation id for a surface workflow, which makes the prompt
   * unroutable to anything but a chat tab. Supplied by `SessionQueryExecutor`
   * bound to the SessionRecord so the id is correct by the first tool call.
   * See `SdkPermissionHandler.createCallback`'s `sessionIdResolver`.
   */
  sessionIdResolver?: () => string | undefined;
  /**
   * The capability policy this session is built under (TASK_2026_560, C5),
   * resolved by `SessionQueryExecutor` before the harness sync so both use one
   * snapshot. Verified: enforced on the flag tier. Unverified: strict MCP with
   * ptah only, `skills: []`, and the `capability-policy-unverified` notice.
   *
   * Omitted only by a caller outside the executor. The builder then fails
   * closed exactly as for an unverified policy — it never builds an
   * unrestricted session for want of a policy — but emits no notice, because
   * such a caller has no chat chip to show it in.
   */
  capabilityPolicy?: EffectiveCapabilitySet;
}

/** The launch values a set of SDK options would start one child with. */
export function namedActualLaunch(options: Options): ClaudeActualLaunch {
  const settings = options.settings;
  return {
    executablePath: options.pathToClaudeCodeExecutable,
    env: options.env ?? {},
    cwd: options.cwd,
    settingSources: options.settingSources,
    flagSettings:
      settings === undefined || typeof settings === 'string'
        ? settings
        : JSON.stringify(settings),
    managedSettings: options.managedSettings,
    extraArgs: options.extraArgs,
  };
}

/**
 * Fixed bootstrap: never spread conversation options into this object.
 * Throws `ClaudeCertifiedLaunchRefusal` without a launch, or when the options
 * do not pass the `bootstrap` check against it.
 */
export function buildNamedAccountBootstrapOptions(
  route: ClaudeAccountNamedRoute,
  abortController: AbortController,
  launch: ClaudeCertifiedLaunchContext | undefined,
): Options {
  if (!launch) throw new ClaudeCertifiedLaunchRefusal('identity-unproved');
  const options: Options = {
    cwd: tmpdir(),
    abortController,
    pathToClaudeCodeExecutable: launch.executable.sdkExecutablePath,
    env: certifiedNamedEnv(route, launch),
    systemPrompt: '',
    settingSources: [],
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    persistSession: false,
    maxTurns: 1,
    canUseTool: async () => ({
      behavior: 'deny',
      message: 'Account admission pending.',
    }),
  };
  assertCertifiedLaunch(launch, namedActualLaunch(options), 'bootstrap');
  return options;
}

/** The certified launch of a named input; `undefined` for an ambient input. */
function namedInputLaunch(
  input: QueryOptionsInput,
):
  | { route: ClaudeAccountNamedRoute; launch: ClaudeCertifiedLaunchContext }
  | undefined {
  if (input.accountRoute?.kind !== 'named') return undefined;
  if (!input.accountLaunch)
    throw new ClaudeCertifiedLaunchRefusal('identity-unproved');
  return { route: input.accountRoute, launch: input.accountLaunch };
}

/** Run-policy env keys the named final run requests, each set to `'1'`. */
function namedRunPolicy(
  workflowsDisabled: boolean | undefined,
  betaEnv: Readonly<Record<string, string>>,
): ClaudeRunPolicyKey[] {
  const policy: ClaudeRunPolicyKey[] = [];
  if (workflowsDisabled) policy.push('CLAUDE_CODE_DISABLE_WORKFLOWS');
  if (betaEnv['CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS'] === '1') {
    policy.push('CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS');
  }
  return policy;
}

/**
 * SDK query options structure — directly aliased from the SDK's canonical
 * `Options` type. Aliasing `Options` directly surfaces compile errors when we
 * attempt to set properties that do not exist in the SDK.
 *
 * Subagent visibility flows via two complementary channels, both handled by
 * SdkMessageTransformer:
 *  - the built-in task_* system message stream (task_started / task_progress /
 *    task_updated / task_notification) for the collapsed task-node summary; and
 *  - `forwardSubagentText: true` (a real Option in SDK 0.3.150) which forwards
 *    the full nested subagent conversation (assistant/user text + thinking) as
 *    messages carrying `parent_tool_use_id` = the spawning Task tool_use id.
 */
export type SdkQueryOptions = Options;

/** Apply the same host-resolved phase and skills to the SDK prompt. */
export function withPhaseDelivery(
  systemPrompt: Options['systemPrompt'],
  cwd: string,
  phase?: PhaseDispatchV1,
  skills?: readonly PhaseSkillV1[],
  lengths?: SectionLengths,
): Options['systemPrompt'] {
  if (!phase && !skills?.length) return systemPrompt;
  if (
    !systemPrompt ||
    typeof systemPrompt !== 'object' ||
    Array.isArray(systemPrompt) ||
    systemPrompt.type !== 'preset'
  ) {
    throw new SdkError('Phase delivery requires a preset system prompt.');
  }
  const skillBlocks = (skills ?? phase?.skills ?? []).map((skill) => {
    if (skill.text) return `Skill ${skill.name}: ${skill.text}`;
    if (!skill.path?.trim()) return undefined;

    const realCandidate = resolveWorkspaceSkillPath(cwd, skill.path);
    if (!realCandidate) return undefined;
    try {
      return `Skill ${skill.name}: ${readFileSync(realCandidate, 'utf8')}`;
    } catch {
      // degradation-audit: optional-capability - an unreadable skill file is
      // skipped like a missing one (decision O-6); the phase text still applies.
      return undefined;
    }
  });
  if (lengths) {
    lengths.phase_chars = phase?.text?.length ?? 0;
    lengths.skills_chars = skillBlocks.reduce(
      (sum, block) => sum + (block?.length ?? 0),
      0,
    );
  }
  return {
    ...systemPrompt,
    append: [systemPrompt.append, phase?.text, ...skillBlocks]
      .filter(Boolean)
      .join('\n\n'),
  };
}

export class BotPolicyUnavailableError extends SdkError {
  readonly code = 'BOT_POLICY_UNAVAILABLE' as const;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BotPolicyUnavailableError';
  }
}

type ResolvedBotSession =
  | {
      readonly isBotSession: false;
      readonly hasProvider: boolean;
    }
  | {
      readonly isBotSession: true;
      readonly hasProvider: true;
      readonly botId: string;
      readonly runId: string;
      readonly policy: BotRunPolicySnapshot;
      readonly getBotLookupIds: () => BotRunPolicyLookupIds;
    };

function normalizeBotId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Complete query configuration returned by builder
 */
export interface QueryConfig {
  /** Local only. Never part of the SDK options. */
  readonly firstCallSections?: FirstCallSections;
  /** Phase denials merged into the built options (builder evidence). */
  readonly toolProfileApplied?: true;
  /** Initial permission level dictated by the bot policy when active. */
  readonly botInitialLevel?: 'ask' | 'yolo';
  /** Resolved bot identity and lookup ids when the session is a bot session. */
  readonly botSession?: {
    readonly botId: string;
    readonly runId: string;
    readonly getBotLookupIds: () => BotRunPolicyLookupIds;
  };
  /** Prompt for SDK: async iterable of user messages */
  prompt: AsyncIterable<SDKUserMessage>;
  /** SDK query options (typed directly as SDK's Options) */
  options: Options;
  /**
   * The session's effective subagent prompt-cache TTL (host env, else the
   * setting, else the SDK default). The subagent budget monitor prices cache
   * writes with it when a message does not report its TTL split.
   */
  subagentPromptCacheTtl?: SubagentPromptCacheTtl;
}

/**
 * Builds SDK query options from session configuration
 *
 * Responsibilities:
 * - System prompt construction (preset + optional append)
 * - MCP server configuration (Ptah HTTP server)
 * - Permission callback creation
 * - Subagent lifecycle hooks
 * - Environment variable passthrough
 * - stderr capture for debugging
 */
@injectable()
export class SdkQueryOptionsBuilder {
  /** Live interactive credential subjects, keyed by tab id. */
  private readonly interactiveSubjects = new Map<string, Set<string>>();

  /** Revokes every interactive credential issued for this tab. */
  revokeMcpSubject(tabId: string): void {
    const subjects = this.interactiveSubjects.get(tabId);
    if (!subjects) return;
    this.interactiveSubjects.delete(tabId);
    for (const subject of subjects) {
      this.mcpCallerCredentials?.revokeSubject(subject);
    }
  }

  /**
   * Records an issued subject. When the session's controller aborts, its
   * own subject is revoked. Thus a displaced session loses its token and a
   * replacement session in the same tab keeps its token.
   */
  private trackInteractiveSubject(
    tabId: string,
    subject: string,
    signal: AbortSignal | undefined,
  ): void {
    let subjects = this.interactiveSubjects.get(tabId);
    if (!subjects) {
      subjects = new Set<string>();
      this.interactiveSubjects.set(tabId, subjects);
    }
    subjects.add(subject);
    signal?.addEventListener(
      'abort',
      () => {
        this.mcpCallerCredentials?.revokeSubject(subject);
        const live = this.interactiveSubjects.get(tabId);
        live?.delete(subject);
        if (live?.size === 0) this.interactiveSubjects.delete(tabId);
      },
      { once: true },
    );
  }

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(SDK_TOKENS.SDK_PERMISSION_HANDLER)
    private readonly permissionHandler: SdkPermissionHandler,
    @inject(SDK_TOKENS.SDK_SUBAGENT_HOOK_HANDLER)
    private readonly subagentHookHandler: SubagentHookHandler,
    @inject(SDK_TOKENS.SDK_COMPACTION_CONFIG_PROVIDER)
    private readonly compactionConfigProvider: CompactionConfigProvider,
    @inject(SDK_TOKENS.SDK_COMPACTION_HOOK_HANDLER)
    private readonly compactionHookHandler: CompactionHookHandler,
    @inject(SDK_TOKENS.SDK_WORKTREE_HOOK_HANDLER)
    private readonly worktreeHookHandler: WorktreeHookHandler,
    /**
     * The per-scope env resolver (#1715). Required: every launch decision and
     * the child env come from the session's own resolution, so a container
     * without it must fail at resolution rather than launch on another
     * provider's env (B14b). There is no shared auth env to fall back on.
     */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER)
    private readonly providerEnvResolver: IProviderEnvResolver,
    @inject(SDK_TOKENS.SDK_MODEL_SERVICE)
    private readonly modelService: SdkModelService,
    @inject(SDK_TOKENS.SDK_MEMORY_PROMPT_INJECTOR)
    private readonly memoryPromptInjector: MemoryPromptInjector,
    @inject(SDK_TOKENS.SDK_POST_TOOL_USE_HOOK_HANDLER)
    private readonly postToolUseHookHandler: PostToolUseHookHandler,
    @inject(SDK_TOKENS.SDK_USER_PROMPT_SUBMIT_HOOK_HANDLER)
    private readonly userPromptSubmitHookHandler: UserPromptSubmitHookHandler,
    @inject(SDK_TOKENS.SDK_USER_PROMPT_EXPANSION_HOOK_HANDLER)
    private readonly userPromptExpansionHookHandler: UserPromptExpansionHookHandler,
    @inject(SDK_TOKENS.SDK_STOP_HOOK_HANDLER)
    private readonly stopHookHandler: StopHookHandler,
    @inject(SDK_TOKENS.SDK_STOP_FAILURE_HOOK_HANDLER)
    private readonly stopFailureHookHandler: StopFailureHookHandler,
    @inject(SDK_TOKENS.SDK_SESSION_END_HOOK_HANDLER)
    private readonly sessionEndHookHandler: SessionEndHookHandler,
    @inject(SDK_TOKENS.SDK_TOOL_FAILURE_HOOK_HANDLER)
    private readonly toolFailureHookHandler: ToolFailureHookHandler,
    @inject(SDK_TOKENS.SDK_SESSION_START_HOOK_HANDLER)
    private readonly sessionStartHookHandler: SessionStartHookHandler,
    @inject(SDK_TOKENS.SDK_SUBAGENT_STOP_HOOK_HANDLER)
    private readonly subagentStopHookHandler: SubagentStopHookHandler,
    @inject(SDK_TOKENS.SDK_TEAMMATE_LIFECYCLE_HOOK_HANDLER)
    private readonly teammateLifecycleHookHandler: TeammateLifecycleHookHandler,
    @inject(SDK_TOKENS.SDK_CODE_SYMBOL_PROMPT_INJECTOR, { isOptional: true })
    private readonly codeSymbolPromptInjector?: CodeSymbolPromptInjector,
    /**
     * Fan-out for the one stderr line Ptah surfaces — the CLI's own notice that
     * a third-party auth source has taken precedence over the user's claude.ai
     * login, which is why their Gmail / Calendar / Drive / Canva connectors
     * never load (TASK_2026_375 F4). The other producer of the same signal is
     * `StreamTransformer`, from the SDK `init` message.
     *
     * LAST and optional, deliberately. This constructor has twenty parameters
     * and its specs build it through `new ctor(...args: unknown[])` with
     * positional stubs — several of them shorter than the full list. Inserting
     * a required parameter in the middle would silently re-bind ten existing
     * stubs to the wrong fields, which is a worse defect than the one this
     * fixes. `registerSdkServices` registers the token unconditionally, so
     * every real host has it.
     */
    @inject(SDK_TOKENS.SDK_SESSION_MCP_STATUS_CALLBACK_REGISTRY, {
      isOptional: true,
    })
    private readonly mcpStatus?: SessionMcpStatusCallbackRegistry,
    @inject(SDK_TOKENS.SDK_MCP_SERVER_BACKOFF_SERVICE, {
      isOptional: true,
    })
    private readonly mcpBackoffService?: McpServerBackoffService,
    /**
     * Reads `agentOrchestration.subagentPromptCacheTtl` from the store
     * `agent:setConfig` writes. Last and optional for the reason given on
     * `mcpStatus`; without it the setting reads as `'auto'`.
     */
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspace?: IWorkspaceProvider,
    @inject(PLATFORM_TOKENS.HOST_KIND, { isOptional: true })
    private readonly hostKind?: HostKind,
    @inject(PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS, { isOptional: true })
    private readonly mcpCallerCredentials?: IMcpCallerCredentials,
    @inject(PLATFORM_TOKENS.MCP_GATEWAY, { isOptional: true })
    private readonly mcpGateway?: IMcpGateway,
    @inject(OUTPUT_STYLE_TOKENS.SESSION_ACTIVATION, { isOptional: true })
    private readonly outputStyleActivation?: OutputStyleSessionActivationService,
    /**
     * The captured ambient seed and the workspace-scoped provider reader
     * (#1715, B11). LAST and optional for the reason given on `mcpStatus`.
     * Both are registered unconditionally by `registerAuthProvidersServices`;
     * without the seed the child composes from an empty one.
     */
    @inject(AUTH_PROVIDERS_TOKENS.AMBIENT_ENV_SEED, { isOptional: true })
    private readonly ambientEnvSeed?: AmbientEnvSeed,
    /**
     * The chat session's own **declared** provider (D-049, criterion 6): a
     * workspace can be configured for a provider whose `ANTHROPIC_BASE_URL`
     * is a local translation-proxy loopback address (Sakana; a user-defined
     * `lane: 'openai'` entry), which `getActiveProviderId`'s hostname match
     * cannot recover — it only knows the provider registry's PUBLIC base
     * URL, never the private socket a proxy binds to. `resolveActiveAuthForPath`
     * reads the persisted auth selection directly, so it is the authoritative
     * source; `authEnvProviderId` is kept only as this constructor's own
     * fallback when the token is absent.
     */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER, { isOptional: true })
    private readonly authEnvProvider?: IAuthEnvProvider,
    /**
     * Ingested knowledge at a decision step (TASK_2026_2577). BOTH are needed
     * or neither hook is composed: an injector with no decision resolver could
     * only inject against an `open` record, which releases nothing but neutral
     * passages. Absent is the normal state on a host with knowledge off.
     */
    @inject(SDK_TOKENS.SDK_KNOWLEDGE_PROMPT_INJECTOR, { isOptional: true })
    private readonly knowledgePromptInjector?: KnowledgePromptInjector,
    @inject(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_RESOLVER, {
      isOptional: true,
    })
    private readonly knowledgeDecisions?: IKnowledgeDecisionResolver,
    /**
     * A child session below yolo is registered here under its tab id before
     * it starts, on a first start, a resume and a successor. The builder
     * reads it to drop the project and local setting sources.
     */
    @inject(SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY, {
      isOptional: true,
    })
    private readonly unattendedPolicies?: UnattendedSessionPolicyRegistry,
    @inject(SDK_TOKENS.BOT_RUN_POLICY_PROVIDER, { isOptional: true })
    private readonly botRunPolicies?: BotRunPolicyProvider,
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE, { isOptional: true })
    private readonly metadataStore?: Pick<SessionMetadataStore, 'get'>,
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER, { isOptional: true })
    private readonly memoryOwnerResolver?: IMemoryOwnerResolver,
    /** Version of the selected Claude Code. Optional: without it the version is unknown. */
    @inject(SDK_TOKENS.SDK_RUNTIME_STATE, { isOptional: true })
    private readonly runtimeState?: Pick<
      SdkRuntimeStateService,
      'getCliJsPath' | 'getCliVersion'
    >,
    /** Optional delegate-first edit gate. */
    @inject(SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE, { isOptional: true })
    private readonly delegateFirst?: DelegateFirstService,
    @inject(SDK_TOKENS.CALLER_CAP_PROVIDER, { isOptional: true })
    private readonly callerCapProvider?: CallerCapProvider,
    // Hosts without bot tabs omit this port; every bot run is then unattended.
    @inject(SDK_TOKENS.BOT_RUN_ATTENDANCE, { isOptional: true })
    private readonly botRunAttendance?: BotRunAttendancePort,
  ) {}

  /**
   * Makes the CLI of a remote query block a call when an approval hook fails,
   * where its Claude Code is proven to support that. Any other version would
   * refuse to start with the option, so it is left out there. Local queries do
   * not use this policy.
   */
  private approvalGateFailure(
    executable: string | undefined,
    namedVersion: string | null | undefined,
  ): GateFailure {
    const version =
      namedVersion ??
      (executable === undefined
        ? BUNDLED_CLAUDE_VERSION
        : executable === this.runtimeState?.getCliJsPath()
          ? (this.runtimeState.getCliVersion() ?? null)
          : null);
    const failure = gateSupport(version);
    if (!failure.onFailure)
      this.logger.warn(
        '[SdkQueryOptionsBuilder] This Claude Code version is not verified for onFailure on approval hooks; starting without it',
        { version: version ?? 'unknown' },
      );
    return failure;
  }

  /**
   * Resolves the initial permission level dictated by an active bot policy for
   * this session identity, or `undefined` for an ordinary session. Refuses
   * fail-closed if the session is marked with `botId` and has no active policy.
   */
  async resolveBotInitialLevel(input: {
    readonly sessionConfig?: AISessionConfig;
    readonly resumeSessionId?: string;
    readonly sessionId?: string;
    readonly sessionIdResolver?: () => string | undefined;
  }): Promise<'ask' | 'yolo' | undefined> {
    const botSession = await this.resolveBotSession(input);
    return botSession.isBotSession
      ? botPolicyInitialLevel(botSession.policy)
      : undefined;
  }

  private async resolveBotSession(input: {
    readonly sessionConfig?: AISessionConfig;
    readonly resumeSessionId?: string;
    readonly sessionId?: string;
    readonly sessionIdResolver?: () => string | undefined;
  }): Promise<ResolvedBotSession> {
    const { sessionConfig, resumeSessionId, sessionId, sessionIdResolver } =
      input;
    if (
      sessionConfig?.botId !== undefined &&
      normalizeBotId(sessionConfig.botId) === undefined
    ) {
      throw new BotPolicyUnavailableError('Invalid botId in sessionConfig');
    }
    const configBotId = normalizeBotId(sessionConfig?.botId);
    const storedMetadata =
      resumeSessionId && this.metadataStore
        ? await this.metadataStore.get(resumeSessionId)
        : null;
    const storedBotId = sessionBotId(storedMetadata);
    if (configBotId && storedBotId && configBotId !== storedBotId) {
      throw new BotPolicyUnavailableError(
        'Session botId disagrees with stored botId marker',
      );
    }
    const resolvedBotId = configBotId ?? storedBotId;
    const routingId = sessionConfig?.tabId ?? sessionId;
    const getBotLookupIds = (): BotRunPolicyLookupIds => ({
      routingId,
      sessionId: sessionIdResolver?.() ?? resumeSessionId ?? sessionId,
    });

    if (!this.botRunPolicies) {
      if (resolvedBotId) {
        throw new BotPolicyUnavailableError(
          'Bot run policy provider is unavailable for bot session',
        );
      }
      return { isBotSession: false, hasProvider: false };
    }

    let lookup: BotRunPolicyLookup;
    try {
      lookup = this.botRunPolicies.lookup(getBotLookupIds());
    } catch (error: unknown) {
      lookup = {
        kind: 'unavailable',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    if (
      !lookup ||
      typeof lookup !== 'object' ||
      typeof lookup.kind !== 'string'
    ) {
      lookup = {
        kind: 'unavailable',
        reason: 'Bot run policy provider returned an invalid lookup result',
      };
    }

    switch (lookup.kind) {
      case 'active': {
        const policy = parseBotRunPolicySnapshot(lookup.policy);
        if (!policy) {
          throw new BotPolicyUnavailableError(
            'Active bot run policy snapshot is malformed',
          );
        }
        if (resolvedBotId && lookup.botId !== resolvedBotId) {
          throw new BotPolicyUnavailableError(
            'Active bot run policy botId does not match session botId',
          );
        }
        return {
          isBotSession: true,
          hasProvider: true,
          botId: lookup.botId,
          runId: lookup.runId,
          policy,
          getBotLookupIds,
        };
      }
      case 'refused': {
        throw new BotPolicyUnavailableError(
          lookup.reason?.trim()
            ? `Bot run policy refused: ${lookup.reason}`
            : 'Bot run policy refused',
        );
      }
      case 'none': {
        if (resolvedBotId) {
          throw new BotPolicyUnavailableError(
            'Bot run policy is missing for bot session',
          );
        }
        return { isBotSession: false, hasProvider: true };
      }
      case 'unavailable': {
        if (resolvedBotId) {
          throw new BotPolicyUnavailableError(
            lookup.reason?.trim()
              ? `Bot run policy unavailable: ${lookup.reason}`
              : 'Bot run policy store is unavailable',
          );
        }
        this.logger.warn(
          '[SdkQueryOptionsBuilder] Bot run policy store unavailable; continuing ordinary session',
          { reason: lookup.reason },
        );
        return { isBotSession: false, hasProvider: true };
      }
      default: {
        if (resolvedBotId) {
          throw new BotPolicyUnavailableError(
            'Bot run policy lookup returned an unknown status',
          );
        }
        this.logger.warn(
          '[SdkQueryOptionsBuilder] Unknown bot run policy lookup status; continuing ordinary session',
        );
        return { isBotSession: false, hasProvider: true };
      }
    }
  }

  private resolveBotMemoryAccess(
    botId: string,
    memorySessionId: string | undefined,
    cwd: string | undefined,
  ): AdmittedBotAccess {
    if (!memorySessionId || memorySessionId.trim().length === 0) {
      throw new MemoryOwnershipError(
        'OWNER_CONTEXT_MISSING',
        'Bot session has no session identity for memory ownership resolution',
      );
    }
    if (!this.memoryOwnerResolver) {
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Memory owner resolver is not available for bot session',
      );
    }
    const resolution = this.memoryOwnerResolver.resolveForSession(
      memorySessionId,
      cwd ?? null,
    );
    if (resolution.kind !== 'bot') {
      throw new MemoryOwnershipError(
        'PROVENANCE_UNRESOLVED',
        `Bot session ${memorySessionId} has no admitted memory ownership`,
      );
    }
    if (resolution.access.principalBotId !== botId) {
      throw new MemoryOwnershipError(
        'PROVENANCE_UNRESOLVED',
        `Bot session ${memorySessionId} memory owner does not match botId ${botId}`,
      );
    }
    return resolution.access;
  }

  /**
   * Build complete SDK query configuration
   *
   * @param input - Query input parameters
   * @returns Complete query configuration for SDK
   * @throws Error if model is not provided in session config
   *
   * @example
   * ```typescript
   * const config = await builder.build({
   *   userMessageStream,
   *   abortController,
   *   sessionConfig: { model: 'claude-sonnet-4', projectPath: '/workspace' }
   * });
   *
   * const sdkQuery = query({ prompt: config.prompt, options: config.options });
   * ```
   */
  async build(input: QueryOptionsInput): Promise<QueryConfig> {
    const {
      phase,
      skills,
      userMessageStream,
      abortController,
      sessionConfig,
      resumeSessionId,
      sessionId,
      onCompactionStart,
      onWorktreeCreated,
      onWorktreeRemoved,
      mcpServerRunning = true,
      enhancedPromptsContent,
      permissionMode = 'default',
      pathToClaudeCodeExecutable,
      forkSession,
      enableFileCheckpointing,
      includePartialMessages,
      forwardSubagentText,
      mcpServersOverride,
      initialUserQuery,
      authEnvOverride,
      permissionLevelResolver,
      activityHold,
      sessionIdResolver,
      capabilityPolicy,
    } = input;

    const named = namedInputLaunch(input);
    if (!sessionConfig?.model) {
      throw new SdkError('Model not provided - ensure SDK is initialized');
    }
    this.warnIfForkOptionsDroppedSilently(input);
    if (!sessionConfig?.projectPath) {
      throw new SdkError(
        'projectPath is required — cannot start an SDK session without a workspace folder. ' +
          'Callers must resolve workspace path from IWorkspaceProvider before reaching here.',
      );
    }
    // A named run starts in the directory its launch was certified for.
    const cwd = named ? named.launch.cwd : sessionConfig.projectPath;
    const botSession = await this.resolveBotSession({
      sessionConfig,
      resumeSessionId,
      sessionId,
      sessionIdResolver,
    });
    const botMemoryAccess = botSession.isBotSession
      ? this.resolveBotMemoryAccess(
          botSession.botId,
          sessionIdResolver?.() ??
            resumeSessionId ??
            sessionConfig?.tabId ??
            sessionId,
          cwd,
        )
      : undefined;
    const ambientSeed =
      this.ambientEnvSeed ?? new AmbientEnvSeed({}, process.platform);
    // The real per-scope env (#1715, B11), resolved once and used only on
    // the ambient branch below — a named run's env is entirely the
    // certified launch's own, and `composeChildEnv` must never run on that
    // branch (`## Two env models`).
    let resolvedProviderEnv: ResolvedProviderEnv | null = null;
    if (!named) {
      const authWorkspace =
        authWorkspaceOf(sessionConfig) ?? sessionConfig.projectPath;
      const chatScope: AuthScope = {
        kind: 'chat-session',
        sessionId: String(sessionId),
        workspacePath: authWorkspace,
        providerId: this.authEnvProvider
          ? this.authEnvProvider.resolveActiveAuthForPath(authWorkspace)
              .providerId
          : authEnvProviderId(authEnvOverride ?? {}),
      };
      assertSdkAuthProvider(chatScope.providerId);
      resolvedProviderEnv = await this.providerEnvResolver.resolve(chatScope);
      assertSdkAuthProvider(resolvedProviderEnv.providerId);
    }
    // Every launch decision (model, base-URL validation, settingSources,
    // betas, identity prompt) reads the session's OWN env: the certified
    // named env, a profile override, or the auth view of this session's
    // resolution (B14b). Never a process-global value another session's
    // configure can rewrite mid-build.
    const sessionAuthView: Readonly<AuthEnv> | null = resolvedProviderEnv
      ? authViewOf(ambientSeed, resolvedProviderEnv)
      : null;
    const effectiveAuthEnv: AuthEnv = named
      ? certifiedNamedEnv(named.route, named.launch)
      : (authEnvOverride ?? sessionAuthView ?? {});
    const model = this.modelService.resolveModelId(
      sessionConfig.model,
      effectiveAuthEnv,
    );
    const envSonnet =
      effectiveAuthEnv.ANTHROPIC_DEFAULT_SONNET_MODEL || 'default';
    const envOpus = effectiveAuthEnv.ANTHROPIC_DEFAULT_OPUS_MODEL || 'default';
    const envHaiku =
      effectiveAuthEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL || 'default';
    this.logger.info(`[SdkQueryOptionsBuilder] SDK call with model: ${model}`, {
      model,
      envSonnet,
      envOpus,
      envHaiku,
      endpoint: endpointCategory(effectiveAuthEnv.ANTHROPIC_BASE_URL),
    });
    this.validateBaseUrlForProvider(effectiveAuthEnv);
    await this.validateModelAvailability(
      model,
      effectiveAuthEnv,
      input.accountRoute,
      abortController.signal,
      named?.launch,
    );
    if (!model.startsWith('claude-')) {
      const claudeTiers = [envSonnet, envOpus, envHaiku].filter(
        (t) => t !== 'default' && t.startsWith('claude-'),
      );
      if (claudeTiers.length > 0) {
        this.logger.warn(
          `[SdkQueryOptionsBuilder] Model mismatch: main model is '${model}' but ${claudeTiers.length} tier(s) still point to Claude models (${claudeTiers.join(', ')}). ` +
            'Subagents spawned by the SDK will use these Claude models, potentially consuming premium requests at a higher rate. ' +
            'Update tier mappings in the model selector to match your preferred provider.',
        );
      }
    }
    // The config dir the Claude child reads (D-B2): a named run's certified
    // launch env alone (it never inherits the host env), otherwise the auth
    // env then the host env the child inherits, else `~/.claude`.
    const claudeConfigDir = resolveClaudeConfigDir(
      named ? [named.launch.env] : [effectiveAuthEnv, process.env],
    );
    const fullPrompt =
      sessionConfig.preset === 'enhanced' &&
      !!enhancedPromptsContent?.trim() &&
      !phase &&
      !skills?.length &&
      isFirstPartyAnthropicBaseUrl(effectiveAuthEnv.ANTHROPIC_BASE_URL);
    assertSingleOutputStylePath(sessionConfig);
    let fullPromptStyleBody = sessionConfig.outputStyleBody;
    let flagStyleConfig: OutputStyleActivationFields | undefined =
      sessionConfig;
    if (
      fullPrompt &&
      (named || (!fullPromptStyleBody && sessionConfig.outputStyleName))
    ) {
      // Named runs can read style files only through their admitted resources.
      if (
        named &&
        (!this.outputStyleActivation ||
          input.accountResources?.route !== named.route)
      ) {
        this.logger.warn(
          '[SdkQueryOptionsBuilder] Skipping named-account output style: activation or matching admitted resources are unavailable',
        );
        fullPromptStyleBody = undefined;
        flagStyleConfig = undefined;
      } else {
        try {
          const style = await this.outputStyleActivation?.resolveSessionFields(
            {
              workspaceRoot: cwd,
              injectIntoSystemPrompt: true,
              selectedStyleName: sessionConfig.outputStyleName,
              selectionWorkspacePath: sessionConfig.projectPath,
              ...(!named
                ? { ambientConfigDir: resolve(cwd, claudeConfigDir) }
                : {}),
            },
            input.accountResources,
          );
          fullPromptStyleBody = style?.outputStyleBody;
          if (style?.outputStyleUnavailable) flagStyleConfig = undefined;
        } catch (error) {
          if (!named) throw error;
          this.logger.warn(
            '[SdkQueryOptionsBuilder] Named-account output style discovery failed; starting without a style',
            { sessionId, reason: 'account output style unavailable' },
          );
          fullPromptStyleBody = undefined;
          flagStyleConfig = undefined;
        }
      }
    }
    if (fullPrompt && fullPromptStyleBody) {
      flagStyleConfig = undefined;
    }
    const lengths = emptySections();
    const systemPrompt = await this.buildSystemPrompt(
      sessionConfig,
      enhancedPromptsContent,
      mcpServerRunning,
      cwd,
      effectiveAuthEnv,
      model,
      fullPrompt ? { outputStyleBody: fullPromptStyleBody } : undefined,
      lengths,
      botMemoryAccess,
    );
    const queryContext = await this.buildInitialQueryContext(
      initialUserQuery,
      cwd,
      lengths,
      botMemoryAccess,
    );
    const routingId = sessionConfig?.tabId ?? sessionId;
    const routingSessionId = SessionId.safeParse(routingId);
    const routingTabId = sessionConfig?.tabId
      ? TabId.safeParse(sessionConfig.tabId)
      : null;
    if (routingId && routingSessionId === null) {
      this.logger.warn(
        '[SdkQueryOptionsBuilder] Permission routing id is not a UUID — falling back to broadcast',
        { routingId },
      );
    }
    if (sessionConfig?.tabId && routingTabId === null) {
      this.logger.warn(
        '[SdkQueryOptionsBuilder] Permission tabId is not a UUID — falling back to broadcast',
        { tabId: sessionConfig.tabId },
      );
    }
    const remoteQuery = readRemoteQuery(sessionConfig);
    if (
      remoteQuery &&
      !this.permissionHandler.hasRemotePrompts(sessionConfig.tabId)
    )
      throw new SdkError('A remote query needs open prompts for its tab');
    const permissionCallback: CanUseTool = botSession.hasProvider
      ? this.permissionHandler.createCallback(
          routingSessionId ?? undefined,
          undefined,
          routingTabId ?? undefined,
          permissionLevelResolver,
          sessionConfig?.tabId,
          sessionIdResolver,
          undefined,
          botSession.isBotSession,
        )
      : this.permissionHandler.createCallback(
          routingSessionId ?? undefined,
          undefined,
          routingTabId ?? undefined,
          permissionLevelResolver,
          sessionConfig?.tabId,
          sessionIdResolver,
        );
    // A session that asks on the project page loses `AskUserQuestion` (see
    // `disallowedTools` below). The tab stays registered with the permission
    // handler while the query lives, so a call that still arrives is denied.
    // A remote chat never asks there: its questions are cards of its work item.
    const pageQuestions =
      sessionConfig?.questionCards === 'page' && !remoteQuery;
    if (pageQuestions && sessionConfig?.tabId) {
      const release = this.permissionHandler.holdPageQuestions(
        sessionConfig.tabId,
      );
      if (abortController.signal.aborted) release();
      else
        abortController.signal.addEventListener('abort', release, {
          once: true,
        });
    }
    // Silence while `canUseTool` is parked is Ptah's own doing, not the
    // provider's — see `QueryOptionsInput.activityHold`. The hold is taken for
    // every tool call, not just the blocking ones: an auto-approved tool
    // resolves in the same tick, so the cost is a matched hold/release pair,
    // and there is no list of "which branches block" to keep in step.
    const heldPermissionCallback: CanUseTool = activityHold
      ? async (toolName, input_, options) => {
          activityHold.hold();
          try {
            return await permissionCallback(toolName, input_, options);
          } finally {
            activityHold.release();
          }
        }
      : permissionCallback;
    // An SDK allow rule (for example `mcp__ptah__*` in project settings)
    // decides a call before `canUseTool`. `PreToolUse` runs first, so the
    // cron write approval also runs there (permission/cron-approval-gate.ts).
    const cronApprovalGate = createCronApprovalGate(heldPermissionCallback, {
      onError: (error, toolName) =>
        this.logger.warn(
          '[SdkQueryOptionsBuilder] Cron approval prompt failed; denying the call',
          {
            toolName,
            error: error instanceof Error ? error.message : String(error),
          },
        ),
    });
    // Gateway tools are asked ahead of allow rules too; the gate wraps the cron gate.
    const gatewayGate = createSessionGatewayGate(
      this.mcpGateway,
      heldPermissionCallback,
      cronApprovalGate.canUseTool,
      this.logger,
    );
    const baseCanUseToolCallback: CanUseTool =
      gatewayGate?.canUseTool ?? cronApprovalGate.canUseTool;
    const botRunPolicyGate = botSession.isBotSession
      ? createBotRunPolicyGate({
          provider: this.botRunPolicies,
          callerCapProvider: this.callerCapProvider,
          getIds: botSession.getBotLookupIds,
          next: baseCanUseToolCallback,
          prompt: heldPermissionCallback,
          isBotSession: true,
          isAttended: (lookup) =>
            this.botRunAttendance?.isAttended(lookup) === true,
          onError: (error, toolName) =>
            this.logger.warn(
              '[SdkQueryOptionsBuilder] Bot run policy gate failed; denying the call',
              {
                toolName,
                error: error instanceof Error ? error.message : String(error),
              },
            ),
        })
      : undefined;
    // A skill can run shell commands while it loads, and only the Skill
    // call reaches the permission gate. The bot's own rules decide every
    // call of a delegated run, and the caller can lower its level during the
    // run, so the skills of a delegated run never run inline commands.
    const disableSkillShell =
      botSession.isBotSession && isDelegatedBotPolicy(botSession.policy);
    const canUseToolCallback: CanUseTool =
      botRunPolicyGate?.canUseTool ?? baseCanUseToolCallback;
    const hooks = this.createHooks(
      cwd,
      sessionId,
      onCompactionStart,
      onWorktreeCreated,
      onWorktreeRemoved,
      activityHold,
      this.ptahUiHintEnabled(sessionConfig),
      phase?.kind,
      botMemoryAccess === undefined,
    );
    // The SDK may auto-allow SendMessage before canUseTool. PreToolUse still
    // runs for auto-allowed tools and can deny a stopped or near-limit target.
    const budgetMessageGate: HookCallback = async (hookInput) => {
      if (
        hookInput.hook_event_name !== 'PreToolUse' ||
        hookInput.tool_name !== 'SendMessage'
      ) {
        return {};
      }
      try {
        const toolInput = z
          .object({ to: z.string() })
          .safeParse(hookInput.tool_input);
        if (!toolInput.success) return {};
        const budgetSession = sessionIdResolver?.() ?? sessionId;
        if (!budgetSession) {
          this.logger.warn(
            '[SdkQueryOptionsBuilder] SendMessage budget gate missing session id; allowing the call',
            {
              hasSessionId: false,
              eventName: hookInput.hook_event_name,
              agentId: toolInput.data.to,
              toolName: hookInput.tool_name,
            },
          );
          // No session-independent stopped-target state is available here, so allow this call.
          return {};
        }
        const refusal = this.permissionHandler.budgetSendMessageRefusal(
          toolInput.data.to,
          budgetSession,
        );
        if (!refusal) return {};
        this.permissionHandler.logBudgetSendMessageHookDenial(
          budgetSession,
          routingTabId ?? undefined,
          hookInput.tool_use_id,
        );
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: refusal,
          },
        };
      } catch (error: unknown) {
        // degradation-audit: reported - logged at warn; the budget gate fails
        // open so a defect in it never blocks every SendMessage.
        this.logger.warn(
          '[SdkQueryOptionsBuilder] SendMessage budget gate failed; allowing the call',
          {
            toolUseId: hookInput.tool_use_id,
            error: error instanceof Error ? error.message : String(error),
          },
        );
        return {};
      }
    };
    // Bypass-permissions skips canUseTool, so a paused subagent or session is also
    // denied here. Matcher-less: it sees every tool call, and does one cheap lookup.
    const pausedToolGate: HookCallback = async (hookInput) => {
      if (hookInput.hook_event_name !== 'PreToolUse') return {};
      try {
        const denial = await this.permissionHandler.budgetToolDenial(
          hookInput.tool_name,
          hookInput.tool_input,
          sessionIdResolver?.() ?? sessionId,
          hookInput.agent_id,
          routingTabId ?? undefined,
        );
        if (!denial) return {};
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: denial,
          },
        };
      } catch (error: unknown) {
        // degradation-audit: reported - logged at warn; the pause gate fails
        // open so a defect in it never blocks every tool call.
        this.logger.warn(
          '[SdkQueryOptionsBuilder] Paused-tool gate failed; allowing the call',
          {
            toolUseId: hookInput.tool_use_id,
            error: error instanceof Error ? error.message : String(error),
          },
        );
        return {};
      }
    };
    const commandCenter =
      sessionConfig.sessionRole === 'command-center'
        ? createCommandCenterHooks()
        : undefined;
    if (commandCenter) {
      hooks.UserPromptSubmit = [
        { hooks: [commandCenter.reset] },
        ...(hooks.UserPromptSubmit ?? []),
      ];
    }
    // Ingested knowledge at a decision step (TASK_2026_2577 B6b). It returns
    // `additionalContext` and never a `permissionDecision`, so it is composed
    // AFTER the permission gates: nothing it returns can reach their decision,
    // and nothing they decide can drop its block.
    const knowledgeGate =
      this.knowledgePromptInjector && this.knowledgeDecisions
        ? createKnowledgeInjectionGate(this.knowledgePromptInjector, {
            sessionId: () => sessionIdResolver?.() ?? sessionId ?? null,
            workspaceRoot: () => sessionConfig.projectPath ?? null,
            decisions: this.knowledgeDecisions,
            onError: (error, toolName) =>
              // No degradation-audit marker here on purpose: this is the
              // REPORTING half, not the catch. `createKnowledgeInjectionGate`
              // owns the catch and carries the marker; a second one here
              // attaches to nothing and the audit calls it orphaned.
              this.logger.warn(
                '[SdkQueryOptionsBuilder] Knowledge injection failed; continuing without it',
                {
                  toolName,
                  error: error instanceof Error ? error.message : String(error),
                },
              ),
          })
        : undefined;
    const desktopSubagentGate = createDesktopSubagentGate();
    const gateFailure: GateFailure = remoteQuery
      ? this.approvalGateFailure(
          named
            ? named.launch.executable.sdkExecutablePath
            : pathToClaudeCodeExecutable,
          named?.launch.executable.version,
        )
      : {};
    hooks.PreToolUse = [
      ...(botRunPolicyGate
        ? [{ ...botRunPolicyGate.hookMatcher, ...gateFailure }]
        : []),
      ...(commandCenter ? [{ hooks: [commandCenter.gate] }] : []),
      { matcher: 'SendMessage', hooks: [budgetMessageGate] },
      { hooks: [pausedToolGate] },
      desktopSubagentGate.hookMatcher,
      ...(gatewayGate ? [{ ...gatewayGate.hookMatcher, ...gateFailure }] : []),
      { ...cronApprovalGate.hookMatcher, ...gateFailure },
      ...(knowledgeGate ? [knowledgeGate.hookMatcher] : []),
      ...(hooks.PreToolUse ?? []),
    ];
    const compactionConfig = this.compactionConfigProvider.getConfig();
    // The class follows the same first-party test as the 1M beta and the
    // model pre-flight. Both shipped class defaults defer to the runtime;
    // classification also supports explicit class defaults in the resolver.
    const modelClass = autoCompactModelClass(
      effectiveAuthEnv.ANTHROPIC_BASE_URL,
    );
    const autoCompact = resolveAutoCompactControl({
      enabled: compactionConfig.enabled,
      windowTokens: compactionConfig.contextTokenThreshold,
      modelClass,
      envWindow: compactionConfig.envWindow ?? null,
    });
    this.logger.info('[SdkQueryOptionsBuilder] Auto-compact window', {
      enabled: compactionConfig.enabled,
      window: autoCompact.effectiveWindow,
      source: autoCompact.source,
      modelClass,
    });
    const sessionTools =
      botSession.isBotSession && botSession.policy.noTools === true
        ? []
        : {
            type: 'preset' as const,
            preset: 'claude_code' as const,
          };
    // Claude built-ins Ptah does not use stay off unless the user opted in
    // (TASK_2026_853). Read on every build so a settings change applies to
    // the next session; a read failure counts as no opt-ins.
    const builtinOptIns = readClaudeBuiltinOptInSettings(
      this.workspace,
      this.logger,
    );
    const builtinPolicy = resolveClaudeBuiltinPolicy(builtinOptIns);
    const enabledBundledSkills = new Set(
      builtinOptIns.enabledSkills.filter((name) =>
        CLAUDE_BUNDLED_SKILL_IDS.includes(name),
      ),
    );
    const deniedBundledSkills =
      enabledBundledSkills.size === 0
        ? []
        : CLAUDE_BUNDLED_SKILL_IDS.filter(
            (name) => !enabledBundledSkills.has(name),
          );
    // Preserve Claude preset denials and apply the phase profile to every route.
    if (
      phase &&
      (!phase.toolProfile || !Array.isArray(phase.toolProfile.disallowedTools))
    ) {
      throw new SdkError(
        'Phase tool profile requires a disallowedTools array.',
      );
    }
    const phaseDisallowedTools = phase
      ? uniqueNames([...phase.toolProfile.disallowedTools])
      : undefined;
    const disallowedTools = uniqueNames([
      ...builtinPolicy.disallowedTools,
      ...(phaseDisallowedTools ?? []),
      ...(commandCenter ? COMMAND_CENTER_DISALLOWED_TOOLS : []),
      ...(pageQuestions ? ['AskUserQuestion'] : []),
      ...(botSession.isBotSession
        ? [
            ...BOT_HOST_DENIED_TOOLS,
            ...botSession.policy.hostDeny,
            ...botSession.policy.deny,
          ]
        : []),
    ]);
    // The host env var wins inside the SDK (it inherits `process.env` below);
    // `sdkValue` still follows the setting so clearing the env restores it.
    const subagentTtl = resolveSubagentPromptCacheTtl({
      setting: this.workspace?.getConfiguration<unknown>(
        'ptah',
        'agentOrchestration.subagentPromptCacheTtl',
        'auto',
      ),
      envValue: process.env['CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL'],
      canSpawnSubagents: canSpawnSubagents({
        tools: sessionTools,
        disallowedTools,
      }),
    });
    this.logger.info(
      `[SdkQueryOptionsBuilder] subagentPromptCacheTtl effective=${subagentTtl.effective} source=${subagentTtl.source} sdkOption=${subagentTtl.sdkValue ?? 'unset'}`,
    );
    const extraArgs = this.buildExtraArgs(
      enableFileCheckpointing ?? true,
      cwd,
      routingId,
      sessionConfig.sessionName,
    );
    this.logger.info('[SdkQueryOptionsBuilder] Building SDK query options', {
      cwd,
      model,
      isResume: !!resumeSessionId,
      resumeSessionId: resumeSessionId
        ? `${resumeSessionId.slice(0, 8)}...`
        : undefined,
      permissionMode,
      hasCanUseToolCallback: !!canUseToolCallback,
      compactionEnabled: compactionConfig.enabled,
      compactionThreshold: compactionConfig.contextTokenThreshold,
      autoCompact,
      mcpEnabled: mcpServerRunning,
      hasEnhancedPrompts: !!enhancedPromptsContent,
      mcpOverrideKeys: mcpServersOverride
        ? Object.keys(mcpServersOverride)
        : [],
      mcpOverrides: redactMcpOverrideMap(mcpServersOverride),
    });
    if (!includesUserSettingSource(effectiveAuthEnv.ANTHROPIC_BASE_URL)) {
      this.logger.info(
        '[SdkQueryOptionsBuilder] Localhost ANTHROPIC_BASE_URL session (translation proxy or local provider): user-tier settings (~/.claude skills, commands, agents, hooks, output styles, settings.json) are not loaded; project (.claude/) and local tiers are. See TASK_2026_408 ownership.md.',
      );
    }

    const backingOffServers =
      this.mcpBackoffService?.getBackingOffServers() ?? [];
    if (backingOffServers.length > 0) {
      this.logger.warn(
        `[SdkQueryOptionsBuilder] Suppressing ${backingOffServers.length} failed MCP server(s) under back-off: ${backingOffServers.join(', ')}`,
      );
    }

    // `includesUserSettingSource` (shared) is the ONE definition of this
    // predicate. `output-styles` calls the same function to decide whether
    // a user-tier style file will be visible to the binary — the two must
    // agree, and now they cannot disagree.
    // Host-loop entry point for path A (translation proxy): a localhost
    // base URL drops the user tier, so only project/local `.claude/`
    // skills and commands load. See .ptah/specs/TASK_2026_408/ownership.md.
    // A named run replaces the ambient sources with its certified launch
    // sources.
    // A child session below yolo takes no permission rules, hooks or tool
    // servers from project or local files: the child can write those files.
    const childPolicy = this.unattendedPolicies?.get(routingId);
    const limitedChild =
      isLimitedChildPolicy(childPolicy) &&
      (permissionLevelResolver?.() ?? 'ask') !== 'yolo';
    // `acceptEdits` approves an edit inside the working directory in the CLI's
    // own check, before `canUseTool` runs, so a limited child could write a
    // protected settings file without a prompt. `default` hands every call to
    // the permission handler, which already allows the in-root edits.
    const effectivePermissionMode = botSession.isBotSession
      ? resolveSdkPermissionMode(botPolicyInitialLevel(botSession.policy))
      : limitSdkPermissionMode(permissionMode, limitedChild);
    if (limitedChild && named) {
      // A certified launch fixes its setting sources. Fail closed.
      throw new Error(
        'A child session below yolo cannot use a named account route, because that route loads project and local settings. Run the parent session in yolo, or use the default account.',
      );
    }
    const settingSources: Array<'user' | 'project' | 'local'> = named
      ? [...named.launch.settingSources]
      : limitedChild
        ? includesUserSettingSource(effectiveAuthEnv.ANTHROPIC_BASE_URL)
          ? ['user']
          : []
        : includesUserSettingSource(effectiveAuthEnv.ANTHROPIC_BASE_URL)
          ? ['user', 'project', 'local']
          : ['project', 'local'];

    const policy = this.sessionCapabilityPolicy(capabilityPolicy, cwd);
    const bundledSkillDiscovery =
      policy.status === 'verified' && deniedBundledSkills.length > 0
        ? await discoverClaudeSkillNames(
            { cwds: [cwd], claudeConfigDir, settingSources },
            deniedBundledSkills,
          )
        : undefined;
    const safeDeniedBundledSkills =
      policy.status !== 'verified' || bundledSkillDiscovery === undefined
        ? []
        : withoutCollidingBuiltinSkillDenials(
            deniedBundledSkills,
            bundledSkillDiscovery.status === 'known'
              ? bundledSkillDiscovery.found
              : null,
            CLAUDE_BUNDLED_SKILL_IDS,
          ).deniedSkillNames;
    // Exact repeats of a nearer CLAUDE.md (a workspace nested in a copy of
    // its own checkout) would be sent on every turn. The flag tier unions
    // with the user's own `claudeMdExcludes`. The helper excludes nothing
    // unless the kept copy is sure to load (see its doc).
    const claudeMdExcludes = await findDuplicateClaudeMdExcludes(cwd, {
      settingSources,
      claudeConfigDir,
    });
    if (claudeMdExcludes.length > 0) {
      this.logger.info(
        '[SdkQueryOptionsBuilder] Excluding repeated CLAUDE.md copies',
        { cwd, claudeMdExcludes },
      );
    }
    // Only the verified path emits skill denials, so only it pays for the
    // synced read and the same-name discovery. claude.ai account-synced
    // skills are denied by their qualified `anthropic-skills:<name>` key,
    // which never hides a same-name workspace skill (A0 spike case b); the
    // read degrades to none on any failure. A bare built-in skill denial
    // would also hide a same-name workspace, user or plugin skill, so those
    // denials are dropped first (R1). Only the tiers this session loads are
    // scanned (R2): a proxied session drops `user`, so a user-only same-name
    // skill keeps the denial. A synced key on a proxied route, where the
    // user tier is not loaded, is ignored by the CLI (A0 assumption 3).
    const sessionBuiltinPolicy =
      policy.status === 'verified'
        ? await guardClaudeBuiltinSkillDenials(
            resolveClaudeBuiltinPolicy({
              ...builtinOptIns,
              syncedSkillIds: (
                await readSyncedClaudeSkills(claudeConfigDir, this.logger)
              ).map((skill) => skill.id),
            }),
            { cwds: [cwd], claudeConfigDir, settingSources },
            this.logger,
          )
        : builtinPolicy;
    const capabilityFlags = withClaudeBuiltinSkillDenials(
      capabilityFlagsFor(policy, backingOffServers),
      policy,
      sessionBuiltinPolicy,
    );
    // Account skill names stay out of the info log; only their count.
    const deniedSkills =
      policy.status === 'verified' ? sessionBuiltinPolicy.deniedSkillNames : [];
    this.logger.info('[SdkQueryOptionsBuilder] Claude built-in policy', {
      disallowedTools,
      deniedBuiltinSkills: deniedSkills.filter(
        (name) => !isSyncedClaudeSkillId(name),
      ),
      deniedSyncedSkillCount: deniedSkills.filter(isSyncedClaudeSkillId).length,
      capabilityPolicy: policy.status,
    });
    const configuredMcpServers = filterMcpServersByPolicy(
      this.mergeMcpOverride(
        // Same `routingId` the permission callback above is keyed on, and the
        // same precedence `SessionQueryExecutor` uses for its registry key.
        this.buildMcpServers(
          mcpServerRunning,
          routingId,
          sessionConfig.mcpToolProfile,
          cwd,
          abortController.signal,
          phase,
          phaseDisallowedTools,
          botSession.isBotSession,
        ),
        mcpServersOverride,
      ),
      policy,
      capabilityFlags.deniedMcpServers,
    );
    const delegateFirstHooks = this.createDelegateFirst(
      input,
      cwd,
      mcpServerRunning && PTAH_MCP_SERVER_NAME in configuredMcpServers,
      disallowedTools,
    );
    if (delegateFirstHooks) {
      // Last on each event, so every existing hook keeps its position.
      for (const [event, matcher] of [
        ['PreToolUse', delegateFirstHooks.preToolUse],
        ['PostToolUse', delegateFirstHooks.postToolUse],
        ['PostToolUseFailure', delegateFirstHooks.postToolUseFailure],
        ['Stop', delegateFirstHooks.stop],
      ] as const) {
        hooks[event] = [...(hooks[event] ?? []), matcher];
      }
    }
    if (policy.status !== 'verified' && capabilityPolicy && routingId) {
      // Published once, at build, on the same channel and under the same
      // routing id as the CLI's own stderr notice below; the consumer re-keys
      // it when the SDK UUID arrives.
      this.mcpStatus?.notifyAll({
        kind: 'notice',
        sessionId: routingId,
        notice: capabilityPolicyNotice(policy),
      });
    }
    const mcpAttemptKey = routingId ? randomUUID() : undefined;
    if (routingId && mcpAttemptKey) {
      this.mcpBackoffService?.trackStderrSession(
        routingId,
        mcpAttemptKey,
        abortController.signal,
      );
    }

    // The env the child process actually starts with: the certified named
    // launch, or the three-step composition from the session's own resolution.
    // Never `effectiveAuthEnv`, which a non-named profile override can
    // replace; assigned to `options.env` below (#1766).
    const childEnv = named
      ? certifiedNamedEnv(
          named.route,
          named.launch,
          namedRunPolicy(
            sessionConfig?.workflowsDisabled,
            experimentalBetaEnv(effectiveAuthEnv.ANTHROPIC_BASE_URL),
          ),
        )
      : (() => {
          // The three-step composition (#1715, D-016): strip every
          // provider name from the host env, restore the user's own
          // ambient values the resolution does not conflict with, then
          // apply the resolved provider's own values. Replaces the old
          // `{ ...process.env, ...effectiveAuthEnv }` spread, which
          // carried the user's ENTIRE shell environment (including
          // stale provider names) into the chat child.
          const composed = composeChildEnv(
            process.env,
            ambientSeed,
            resolvedProviderEnv as ResolvedProviderEnv,
          );
          // D-016's visible diagnostic: report, never remove.
          const routing = ambientRoutingNotice(
            ambientSeed,
            resolvedProviderEnv as ResolvedProviderEnv,
          );
          if (routing && shouldReportAmbientRouting(routing, 'chat')) {
            this.logger.warn(
              `[SdkQueryOptionsBuilder] ${describeAmbientRouting(routing, 'chat')}`,
              { sessionId, source: routing.source },
            );
          }
          return {
            ...composed,
            NO_PROXY: '127.0.0.1,localhost',
            ...experimentalBetaEnv(composed['ANTHROPIC_BASE_URL']),
            // SDK first-byte wait below the no-activity watchdog window, so the
            // SDK retry is announced before the watchdog can fire. A named run
            // keeps the SDK default: its certified env takes '1' keys only.
            ...firstByteTimeoutEnv({ ...process.env, ...composed }),
            // No CLAUDE_CODE_MAX_CONTEXT_TOKENS: the pinned CLI reads it only
            // when DISABLE_COMPACT is also set (see auto-compact-control.ts).
            // Kill switch: disable the SDK's built-in workflows (ultracode/workflow
            // keyword) only when the persisted `workflows.disabled` config resolved
            // to true at the session origination point (chat-session.service). When
            // absent/false the env is untouched so workflows stay ON.
            ...(sessionConfig?.workflowsDisabled
              ? { CLAUDE_CODE_DISABLE_WORKFLOWS: '1' }
              : {}),
          };
        })();

    // `credential` and `endpoint` describe `childEnv`, the env assigned to
    // `options.env`, so the line never claims a route the child does not run.
    // `betas`, `betaDecision` and `settingSources` still describe the gates
    // above, which read `effectiveAuthEnv` on purpose (B14b); moving them to
    // the child env is a separate behavior change (#1766 decision).
    const { betas, betaDecision } = this.buildBetas(effectiveAuthEnv);
    this.logger.info(
      '[SdkQueryOptionsBuilder] Claude route',
      describeClaudeRoute({
        named: named?.route,
        claudeConfigDir,
        settingSources,
        betas,
        betaDecision,
        env: childEnv,
      }),
    );

    const phaseDelivered = withPhaseDelivery(
      systemPrompt,
      cwd,
      phase,
      skills,
      lengths,
    );
    // A limited child does not load the project CLAUDE.md as a setting
    // source, so the host adds it as plain text. Text gives no permission.
    const delivered = limitedChild
      ? appendToSystemPrompt(
          phaseDelivered,
          await readLimitedChildInstructions(cwd, (found, kept) =>
            this.logger.warn(
              '[SdkQueryOptionsBuilder] Project instructions cut for a limited child session',
              { found, kept },
            ),
          ),
        )
      : phaseDelivered;
    if (normalizeOutputStyleSelection(flagStyleConfig?.outputStyleName))
      lengths.style_chars = null;
    lengths.host_system_chars = Array.isArray(delivered)
      ? delivered.reduce((sum, block) => sum + block.length, 0)
      : typeof delivered === 'object' && delivered?.type === 'preset'
        ? (delivered.append?.length ?? 0)
        : 0;
    return {
      firstCallSections: Object.freeze(lengths),
      prompt: queryContext
        ? withInitialQueryContext(userMessageStream, queryContext)
        : userMessageStream,
      // Builder evidence: the phase denials were merged into this options set.
      // This does not certify a later caller's mutations to Options before query().
      ...(commandCenter ||
      (phaseDisallowedTools?.length &&
        phaseDisallowedTools.every((tool) => disallowedTools.includes(tool)))
        ? { toolProfileApplied: true as const }
        : {}),
      ...(botSession.isBotSession
        ? {
            botInitialLevel: botPolicyInitialLevel(botSession.policy),
            botSession: {
              botId: botSession.botId,
              runId: botSession.runId,
              getBotLookupIds: botSession.getBotLookupIds,
            },
          }
        : {}),
      options: {
        abortController,
        cwd,
        model,
        resume: resumeSessionId,
        maxTurns: this.calculateMaxTurns(sessionConfig),
        systemPrompt: delivered,
        // Flag tier. Fresh per session when a style is active; the shared
        // PTAH_DISABLE_SDK_AUTO_MEMORY constant itself is never mutated (G4),
        // and the `outputStyle` key is absent entirely when no style is
        // chosen so a CLI-chosen style is not clobbered (G4b). Auto-compaction
        // keys ride the same tier under the same absence rule.
        //
        // Serialized because `crossSessionInbound: 'accept'` rides along and
        // the installed `Settings` interface does not model that key — see
        // `buildFlagSettingsArg`. `accept` is what makes a turn injected by a
        // peer session arrive instead of being held until it expires.
        //
        // The capability flags ride the same tier, which is what makes a
        // direct and a proxied session enforce the same lists: a custom base
        // URL drops the `user` setting source, never the flag tier. The
        // subagent prompt-cache TTL is set here only (main session).
        settings: buildFlagSettingsArg(
          flagStyleConfig,
          'accept',
          this.logger,
          autoCompact,
          {
            ...capabilityFlags,
            deniedSkillNames: uniqueNames([
              ...(capabilityFlags.deniedSkillNames ?? []),
              ...safeDeniedBundledSkills,
            ]),
          },
          subagentTtl.sdkValue,
          claudeMdExcludes,
          enabledBundledSkills.size === 0,
          disableSkillShell,
        ),
        tools: sessionTools,
        // Applies on the verified and the unverified path alike, and on every
        // route: it is an SDK option, not a setting source.
        disallowedTools,
        mcpServers: configuredMcpServers,
        // Strict MCP when the gateway serves `ptah` here (C11): `ptah` is
        // then the only MCP source, so no native copy duplicates a served one.
        ...capabilityIsolationOptions(
          policy,
          gatewayServesPtah(this.mcpGateway, configuredMcpServers),
        ),
        permissionMode: effectivePermissionMode,
        allowDangerouslySkipPermissions:
          !botSession.isBotSession &&
          effectivePermissionMode === 'bypassPermissions',
        canUseTool:
          delegateFirstHooks?.watchPermission(canUseToolCallback) ??
          canUseToolCallback,
        includePartialMessages: includePartialMessages ?? true,
        // Forward the full nested subagent conversation (assistant/user text +
        // thinking) through the message stream. Forwarded messages carry
        // `parent_tool_use_id` = the spawning Task tool_use id, which the
        // message-transform pipeline already propagates onto every emitted event
        // (message_start / text_delta / thinking_delta / message_complete) via
        // `parentToolUseId`, and the streaming transformer keys its per-message
        // state by that same id — so forwarded text is attributed to the correct
        // subagent node without any transform change. Defaults ON (additive to
        // the task_* summary path; does not alter existing tool_use/tool_result
        // subagent handling), but plumbed so a caller can disable it — see the
        // QueryOptionsInput.forwardSubagentText killswitch note.
        forwardSubagentText: forwardSubagentText ?? true,
        // Computed once above so the built-in skill guard scans exactly the
        // tiers this child loads.
        settingSources,
        // A named run gets the certified env only, plus run-policy keys; the
        // ambient path the composed session env. Built once above so the route
        // log describes exactly what the child receives.
        env: childEnv,
        // A named account child's stderr can carry its config path, email,
        // organization or credential text, so none of it is logged, parsed or
        // published: only a fixed severity classification is (the lane does
        // the same for its named children).
        stderr: named
          ? (data: string) => {
              if (data.includes('[ERROR]')) {
                this.logger.warn(
                  '[SdkQueryOptionsBuilder] Named account child reported an error diagnostic.',
                );
              } else {
                this.logger.debug(
                  '[SdkQueryOptionsBuilder] Named account child diagnostic received.',
                );
              }
            }
          : (data: string) => {
              this.mcpBackoffService?.checkStderrForFailure(
                data,
                Date.now(),
                mcpAttemptKey,
              );
              // stderr is for logging/observability only. Stuck-session detection
              // is handled by the no-activity watchdog (NoActivityWatchdog),
              // NOT by pattern-matching stderr text — no session is aborted here.
              //
              // ONE exception, and it does not change that rule: the CLI writes an
              // informational line here when a third-party auth source takes
              // precedence over the user's claude.ai login, which is the whole
              // reason their claude.ai connectors are silently absent. It is
              // published, never acted on. This is not turn state — it lands once
              // per session at start and no chunk depends on it — so the direct
              // channel is correct here in a way it is not for `turn_state`. See
              // `SessionMcpStatusCallbackRegistry`'s file header.
              const notice = classifyCliNotice(data);
              const noticeSessionId = sessionIdResolver?.() ?? routingId;
              if (notice && noticeSessionId) {
                // The SDK UUID once it exists, else the routing id the webview
                // already knows. The consumer re-keys on
                // `SessionIdResolvedCallbackRegistry`, so either is routable.
                this.mcpStatus?.notifyAll({
                  kind: 'notice',
                  sessionId: noticeSessionId,
                  notice,
                });
              }
              if (data.includes('[ERROR]')) {
                this.logger.error(
                  `[SdkQueryOptionsBuilder] CLI stderr: ${data}`,
                );
              } else if (data.includes('[WARN]')) {
                this.logger.warn(
                  `[SdkQueryOptionsBuilder] CLI stderr: ${data}`,
                );
              } else {
                this.logger.debug(
                  `[SdkQueryOptionsBuilder] CLI stderr: ${data}`,
                );
              }
            },
        hooks,
        thinking: sessionConfig?.thinking,
        effort: sessionConfig?.effort,
        pathToClaudeCodeExecutable: named
          ? named.launch.executable.sdkExecutablePath
          : pathToClaudeCodeExecutable,
        // A certified env cannot take the env-reference fallback, so a named
        // launch sends MCP servers over stdin when its Claude Code can read
        // them there; `SdkQueryRunner` refuses it otherwise (TASK_2026_2392).
        ...(named &&
        claudeSupportsMcpInitializeDelivery(named.launch.executable.version)
          ? { mcpServersDelivery: 'initialize' as const }
          : {}),
        betas,
        enableFileCheckpointing: enableFileCheckpointing ?? true,
        // ONE merged extraArgs object. `--name` cannot be appended beside the
        // checkpointing spread this replaced: a user who disables file
        // checkpointing would lose their session name with it.
        ...(Object.keys(extraArgs).length > 0 ? { extraArgs } : {}),
        // The session TITLE — a DIFFERENT surface from the registry `--name`
        // above. It is the user's name RAW, because a human reads it, and it
        // is set for a NEW session only: on a resume the SDK gives the
        // PERSISTED title precedence (`sdk.d.ts` `Options.title`), so setting
        // it there is a silent no-op. `SessionTitleService.retitle` is the
        // path that changes an existing session's title.
        ...(!resumeSessionId && sessionConfig.sessionTitle
          ? { title: sessionConfig.sessionTitle }
          : {}),
        forkSession: resumeSessionId ? forkSession : undefined,
      },
      subagentPromptCacheTtl: subagentTtl.effective,
    };
  }

  /**
   * Build the ONE `extraArgs` object for a session.
   *
   * Two independent flags live here and neither may switch the other off:
   * `--replay-user-messages` is tied to file checkpointing, while `--name` is
   * tied to nothing. Before this method they shared a single conditional
   * spread, so disabling checkpointing would silently have taken the session
   * name with it.
   *
   * A name that cannot be composed is logged at `warn` and the key is omitted —
   * a naming problem never costs a session.
   *
   * `sessionName` is the name the USER gave the session, and it takes the
   * `role` slot so a peer browsing the session list reads something a human
   * chose instead of `chat`. It is handed to `buildSessionName` UNSANITISED:
   * that builder already slugifies every part and already caps the head, and
   * a second sanitiser here could only disagree with it.
   */
  private buildExtraArgs(
    fileCheckpointingEnabled: boolean,
    cwd: string,
    routingId?: string,
    sessionName?: string,
  ): Record<string, string | null> {
    const extraArgs: Record<string, string | null> = {};
    if (fileCheckpointingEnabled) {
      extraArgs['replay-user-messages'] = null;
    }

    // The main interactive session. A spawned agent names its own role.
    const workspaceLabel = deriveWorkspaceLabel(cwd);
    // The routing id is unique per TAB, not per process: a restarted tab keeps
    // it, and two live CLI processes then registered the same name. The suffix
    // therefore carries a per-call nonce on top of the routing-id head, so this
    // spawn's name cannot collide with the name the previous process holds.
    const uniqueSuffix = buildUniqueSuffix(routingId);

    let composedName = sessionName
      ? buildSessionName({ role: sessionName, workspaceLabel, uniqueSuffix })
      : undefined;
    if (sessionName && !composedName) {
      // The user's name held nothing `[a-z0-9-]` survives — an emoji-only or
      // punctuation-only name. Falling through to the `chat` role keeps the
      // deliberate name this session would have had anyway; dropping `--name`
      // here would hand the session back to the CLI's derived naming, which
      // is the exact defect Requirement 2 fixed.
      this.logger.warn(
        '[SdkQueryOptionsBuilder] The session name did not survive ' +
          'slugification — falling back to the default role for --name',
        { cwd, sessionNameLength: sessionName.length },
      );
    }
    composedName ??= buildSessionName({
      role: 'chat',
      workspaceLabel,
      uniqueSuffix,
    });

    if (composedName) {
      extraArgs['name'] = composedName;
    } else {
      this.logger.warn(
        '[SdkQueryOptionsBuilder] Could not compose a session name — starting ' +
          'the session without --name, so the CLI derives one',
        { cwd, hasRoutingId: !!routingId },
      );
    }

    return extraArgs;
  }

  /**
   * The policy to build under: the caller's, or — when a caller outside
   * `SessionQueryExecutor` supplied none — an unverified one, so a missing
   * policy can only narrow the session (R8).
   */
  private sessionCapabilityPolicy(
    supplied: EffectiveCapabilitySet | undefined,
    cwd: string,
  ): EffectiveCapabilitySet {
    if (supplied) {
      if (supplied.status !== 'verified') {
        this.logger.warn(
          '[SdkQueryOptionsBuilder] Capability policy is unverified — strict MCP with Ptah only, no skills',
          { cwd, reasons: supplied.reasons },
        );
      }
      return supplied;
    }
    this.logger.warn(
      '[SdkQueryOptionsBuilder] No capability policy was supplied — building with Ptah tools only and no skills',
      { cwd },
    );
    return unverifiedCapabilityPolicy(
      cwd,
      'no capability policy was supplied to the session builder',
    );
  }

  /**
   * Emit a structured warning when forkSession is requested without a
   * resumeSessionId. Behavior is intentionally preserved (silent drop into
   * `undefined`) — but observability is added so misconfigured callers
   * surface in logs instead of silently producing fresh sessions.
   *
   * Called inline below; extracted for readability and to keep the main
   * `build()` flow uncluttered.
   */
  private warnIfForkOptionsDroppedSilently(input: QueryOptionsInput): void {
    const { resumeSessionId, forkSession, sessionId } = input;
    if (resumeSessionId) return;
    if (forkSession === undefined) return;
    this.logger.warn(
      '[SdkQueryOptionsBuilder] forkSession was set without a resumeSessionId — the option will be dropped because it only applies to resumed sessions.',
      {
        sessionId: sessionId ? `${sessionId.slice(0, 8)}...` : undefined,
        hasForkSession: forkSession !== undefined,
        forkSession,
      },
    );
  }

  /**
   * Validate that ANTHROPIC_BASE_URL is present when the active auth token is
   * a non-Anthropic provider placeholder.
   *
   * Providers such as Ollama and OpenRouter write a
   * known placeholder string into `ANTHROPIC_AUTH_TOKEN` (e.g. 'ollama',
   * 'openrouter-proxy-managed') and point `ANTHROPIC_BASE_URL` at their local
   * endpoint. If the strategy's `configure()` never ran — typically because the
   * user hasn't selected the provider yet — `ANTHROPIC_BASE_URL` stays empty
   * while the placeholder token remains, and the SDK silently falls back to
   * api.anthropic.com. Anthropic rejects/drops the request and the UI hangs.
   *
   * Throw here so the error surfaces to the UI with clear remediation.
   */
  private validateBaseUrlForProvider(env: AuthEnv): void {
    const baseUrl = env.ANTHROPIC_BASE_URL?.trim();
    const authToken = env.ANTHROPIC_AUTH_TOKEN;

    if (baseUrl) {
      return;
    }
    const placeholderToProvider: Record<string, string> = {
      [OLLAMA_AUTH_TOKEN_PLACEHOLDER]: 'Ollama',
      [OPENROUTER_PROXY_TOKEN_PLACEHOLDER]: 'OpenRouter',
    };

    const providerName = authToken
      ? placeholderToProvider[authToken]
      : undefined;

    if (providerName) {
      const message =
        `Provider '${providerName}' is not configured — ANTHROPIC_BASE_URL is missing. ` +
        `Select the provider in settings to configure it, or switch to Anthropic direct.`;
      this.logger.error(`[SdkQueryOptionsBuilder] ${message}`, {
        providerName,
        hasBaseUrl: false,
        hasAuthToken: !!authToken,
      });
      throw new SdkError(message);
    }
  }

  /**
   * Cache-only pre-flight check that the resolved model ID is in the
   * third-party provider's advertised list. No-op for direct Anthropic connections.
   *
   * @throws ModelNotAvailableError when the model is absent from the cached list
   */
  private async validateModelAvailability(
    resolvedModel: string,
    env: AuthEnv,
    accountRoute?: ClaudeAccountRoute,
    signal?: AbortSignal,
    accountLaunch?: ClaudeCertifiedLaunchContext,
  ): Promise<void> {
    if (accountRoute?.kind === 'named') {
      const models = await this.modelService.getSupportedModels(
        accountRoute,
        signal,
        accountLaunch,
      );
      if (
        models.length &&
        !models.some((model) => model.value === resolvedModel)
      ) {
        throw new SdkError('Selected model is unavailable for this account.');
      }
      return;
    }
    const baseUrl = env.ANTHROPIC_BASE_URL?.trim();
    if (isFirstPartyAnthropicBaseUrl(baseUrl)) {
      return;
    }
    // The cached catalog is keyed on the process-global auth. A session whose
    // env (workspace provider or profile override) targets another endpoint
    // has no applicable catalog, and checking it against the global one would
    // spuriously reject a model valid for the session's own provider.
    if (!this.modelService.hasCachedModels(env)) {
      this.logger.debug(
        '[SdkQueryOptionsBuilder] Skipping model pre-flight: no cached models for this session env',
        { resolvedModel },
      );
      return;
    }

    let supportedModels: ModelInfo[];
    try {
      supportedModels = await this.modelService.getSupportedModels();
    } catch {
      // degradation-audit: optional-capability - the pre-flight only turns a
      // later provider rejection into an earlier message; returning skips the
      // check and the query proceeds, as it already does with no cached list.
      this.logger.warn(
        '[SdkQueryOptionsBuilder] Model pre-flight: getSupportedModels() threw — skipping check',
        { resolvedModel },
      );
      return;
    }

    if (supportedModels.length === 0) {
      return;
    }

    const modelIds = supportedModels.map((m) => m.value);
    if (modelIds.includes(resolvedModel)) {
      return;
    }
    this.logger.error(
      `[SdkQueryOptionsBuilder] Model pre-flight failed: '${resolvedModel}' not in cached model list`,
      {
        resolvedModel,
        available: modelIds.slice(0, 10),
        endpoint: endpointCategory(baseUrl),
      },
    );
    throw new ModelNotAvailableError(resolvedModel, modelIds);
  }

  /**
   * Build beta headers for SDK query.
   *
   * The Claude CLI automatically enables the `context-1m-2025-08-07` beta for
   * first-party (api.anthropic.com) connections, unlocking 1M token context for
   * Opus and Sonnet 4.6 models. The SDK module does NOT auto-enable this — we
   * must pass it explicitly via the `betas` query option.
   *
   * Skipped for third-party providers (OpenRouter, Z.AI, proxies) as
   * they don't support Anthropic beta headers and would return 400 errors.
   *
   * TWO gates, and they ask different questions. The base URL answers the
   * TRANSPORT question ("would this endpoint understand an Anthropic beta
   * header?"); the credential answers the ENTITLEMENT question ("will the
   * binary accept one from this caller?"). Only the first existed, so a
   * `claudeCli` session -- whose `AuthEnv` is deliberately EMPTY, because
   * `CliStrategy` sets no env vars and lets the binary read its own store in
   * `~/.claude/` -- fell into the `!baseUrl` branch, was classified
   * "Anthropic direct", and shipped the beta on every launch. The CLI answered
   * on stderr: "Custom betas are only available for API key users. Ignoring
   * provided betas." (TASK_2026_349; measured at log.log:2312/2331 with the
   * strategy logged as Claude CLI at log.log:583). The request still worked --
   * the cost was an INFO line claiming a 1M window the session never had.
   *
   * The credential is read from `AuthEnv` ONLY, never with a `process.env`
   * fallback. `AuthManager.doConfigureAuthentication` clears all three auth
   * vars out of `process.env` as well as the `AuthEnv` singleton before every
   * strategy runs, so an ambient key cannot survive a switch to `claudeCli`;
   * falling back would resurrect a credential the chosen auth method deleted.
   * Blank counts as absent -- the proxy path writes `ANTHROPIC_API_KEY = ''`
   * rather than deleting the key.
   *
   * DECISION (#1731), made for both routes on purpose, not by accident:
   * - API-key route (first-party URL + key or token in `AuthEnv`): SENT.
   * - Subscription route (ambient `claudeCli`, empty `AuthEnv`): NOT sent. The
   *   binary ignores it and says so on stderr (evidence above).
   * - Named-account route (`certifiedNamedEnv`, no credential): NOT sent, for
   *   the same reason as the subscription route.
   * - Third-party endpoint: NOT sent, even with a credential.
   * Every build logs the outcome as `betaDecision` in its 'Claude route' line.
   *
   * @returns The betas (undefined when none) and the decision code
   */
  private buildBetas(env: AuthEnv): {
    betas: SdkBeta[] | undefined;
    betaDecision: BetaDecision;
  } {
    const baseUrl = env.ANTHROPIC_BASE_URL?.trim();

    if (!isFirstPartyAnthropicBaseUrl(baseUrl)) {
      this.logger.debug(
        '[SdkQueryOptionsBuilder] Skipping 1M context beta for third-party provider',
        { endpoint: endpointCategory(baseUrl) },
      );
      return { betas: undefined, betaDecision: 'third-party-endpoint' };
    }

    if (!hasApiCredential(env)) {
      this.logger.debug(
        '[SdkQueryOptionsBuilder] Skipping 1M context beta: no API key or auth token ' +
          '(subscription credentials managed by the Claude CLI do not accept custom betas)',
      );
      return { betas: undefined, betaDecision: 'no-api-credential' };
    }

    this.logger.info(
      '[SdkQueryOptionsBuilder] Enabling 1M context beta for Anthropic direct',
    );
    return { betas: ['context-1m-2025-08-07'], betaDecision: 'sent' };
  }

  /**
   * Build system prompt configuration.
   *
   * Main Claude chat can opt into Ptah's full prompt. Other callers keep the
   * Claude Code preset and its existing append.
   *
   * @param sessionConfig - Session configuration with optional custom system prompt and preset selection
   * @param enhancedPromptsContent - Optional AI-generated guidance from EnhancedPromptsService
   * @param mcpServerRunning - Whether MCP server is running
   * @param cwd - Workspace root for workspace-scoped memory recall
   * @param resolvedModel - The concrete model id assigned to `Options.model`,
   *   so the identity clarification names the model the session actually runs on
   * @param fullPrompt - Resolved style for the full-prompt route
   */
  private async buildSystemPrompt(
    sessionConfig: AISessionConfig | undefined,
    enhancedPromptsContent: string | undefined,
    mcpServerRunning: boolean,
    cwd: string | undefined,
    effectiveAuthEnv: AuthEnv,
    resolvedModel?: string,
    fullPrompt?: { outputStyleBody?: string },
    lengths: SectionLengths = emptySections(),
    botMemoryAccess?: AdmittedBotAccess,
  ): Promise<SdkQueryOptions['systemPrompt']> {
    const activeProviderId = getActiveProviderId(effectiveAuthEnv);

    if (activeProviderId) {
      this.logger.info(
        `[SdkQueryOptionsBuilder] Third-party provider detected (${activeProviderId}) - adding identity clarification`,
      );
    }

    let sessionStartBlock = '';
    if (botMemoryAccess) {
      sessionStartBlock =
        await this.memoryPromptInjector.buildBotSessionStartBlock(
          botMemoryAccess,
        );
    } else if (cwd) {
      sessionStartBlock =
        await this.memoryPromptInjector.buildSessionStartBlock(cwd);
    }
    let corpusPrimeBlock = '';
    const corpusName = sessionConfig?.corpusName?.trim();
    if (corpusName && !botMemoryAccess) {
      corpusPrimeBlock =
        await this.memoryPromptInjector.buildCorpusBlock(corpusName);
    }
    const ptahUiHint = this.ptahUiHintEnabled(sessionConfig);
    const visualReports = visualReportsActive(
      { ptahUiHint, answerAudience: sessionConfig?.answerAudience },
      sessionConfig?.visualReports,
    );
    lengths.memory_snapshot_chars = sessionStartBlock.length;
    lengths.named_corpus_chars = corpusPrimeBlock.length;
    if (fullPrompt) {
      const full = buildPtahFullPrompt();
      const emitted = (block?: string) => (block?.trim() ? block.length : 0);
      lengths.sdk_preset_chars = 0;
      lengths.core_chars = PTAH_CORE_SYSTEM_PROMPT.length;
      lengths.full_preamble_chars =
        full.length - PTAH_CORE_SYSTEM_PROMPT.length;
      lengths.ui_chars =
        (ptahUiHint ? PTAH_UI_HINT.length : 0) +
        (visualReports ? VISUAL_REPORTS_TEXT.length : 0);
      lengths.user_system_chars = emitted(sessionConfig?.systemPrompt);
      lengths.style_chars = emitted(fullPrompt.outputStyleBody);
      lengths.guidance_chars = emitted(enhancedPromptsContent);
      lengths.memory_snapshot_chars = emitted(sessionStartBlock);
      lengths.named_corpus_chars = emitted(corpusPrimeBlock);
      const blocks = [
        full,
        ptahUiHint ? PTAH_UI_HINT : undefined,
        visualReports ? VISUAL_REPORTS_TEXT : undefined,
        sessionConfig?.systemPrompt,
        fullPrompt.outputStyleBody,
        enhancedPromptsContent,
        SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
        `Today's date: ${new Date().toLocaleDateString('sv-SE')}`,
        sessionStartBlock,
        corpusPrimeBlock,
      ].filter((block): block is string => !!block?.trim());
      return blocks;
    }
    const result = assembleSystemPrompt(
      {
        providerId: activeProviderId,
        resolvedModel,
        userSystemPrompt: sessionConfig?.systemPrompt,
        mcpServerRunning,
        enhancedPromptsContent,
        preset: sessionConfig?.preset,
        outputStyleBody: sessionConfig?.outputStyleBody,
        ptahUiHint,
        visualReports,
      },
      lengths,
    );
    const append =
      [result.content, sessionStartBlock, corpusPrimeBlock]
        .filter(Boolean)
        .join('\n\n') || undefined;

    return {
      type: 'preset' as const,
      preset: 'claude_code' as const,
      append,
    };
  }

  private async buildInitialQueryContext(
    query?: string,
    cwd?: string,
    lengths: SectionLengths = emptySections(),
    botMemoryAccess?: AdmittedBotAccess,
  ): Promise<string | undefined> {
    if (!query?.trim()) return undefined;
    if (query.trimStart().startsWith('/')) return undefined;
    const memoryBlock = botMemoryAccess
      ? await this.memoryPromptInjector.buildBotBlock(query, botMemoryAccess)
      : await this.memoryPromptInjector.buildBlock(query, cwd);
    const codeSymbolBlock = await this.codeSymbolPromptInjector?.buildBlock(
      query,
      cwd,
    );
    lengths.recall_chars = memoryBlock?.length ?? 0;
    lengths.symbols_chars = codeSymbolBlock?.length ?? 0;
    const context = [memoryBlock, codeSymbolBlock].filter(Boolean).join('\n\n');
    if (!context) return undefined;
    return `<system-reminder>\n${context}\n</system-reminder>`;
  }

  /**
   * Build MCP servers configuration.
   *
   * Enables the Ptah HTTP MCP server (execute_code + 11 namespaces).
   * Returns an empty object when the server is not running.
   *
   * The `/session/{id}` segment is how an MCP tool call learns WHICH session
   * made it. `extractCallerSessionId` (vscode-lm-tools `http-server.handler`)
   * parses it back off the URL onto `request._callerSessionId`, and
   * `ptah_agent_spawn` uses it as the agent's `parentSessionId`.
   *
   * The id is the ROUTING id — `sessionConfig.tabId` preferred over the raw
   * `sessionId` — because that is the key `SessionRegistry.register` uses
   * (`registerKey`, `SessionQueryExecutor`), and the consumer's
   * `resolveSessionId` resolves it through `find()` before use. Passing the
   * raw `sessionId` could name a key the registry was never indexed under.
   * A tabId here is correct and expected (`http-server.handler.ts:143`
   * documents the format as `/session/{tabId}`); for a NEW session it is also
   * the only id that exists yet, since the canonical SDK UUID does not arrive
   * until the system `init` message.
   *
   * Apps sessions append `/profile/apps` after the workspace segment.
   * The reader is `extractCallerToolProfile` in
   * vscode-lm-tools `http-server.handler.ts`.
   *
   * @throws SdkError when no routing id is available. Dropping the segment
   * instead — which this used to do — produced a working MCP endpoint whose
   * calls arrived anonymous, and the consumer then attributed the spawn to
   * an active-session fallback. With two sessions open, session B's
   * `ptah_agent_spawn` could be recorded under session A. Every legitimate no-caller-id path (stdio, CLI, internal
   * one-shot queries) builds its MCP config in `SdkQueryRunner`'s separate
   * `buildOneShotMcpServers`, which has no session segment by construction —
   * so on this interactive path a missing id is a broken caller, not a mode
   * (TASK_2026_295).
   */
  private buildMcpServers(
    mcpServerRunning = true,
    routingSessionId?: string,
    toolProfile?: McpToolProfile,
    cwd?: string,
    signal?: AbortSignal,
    phase?: PhaseDispatchV1,
    phaseDisallowedTools?: readonly string[],
    isBotSession = false,
  ): Record<string, McpHttpServerConfig> {
    if (!mcpServerRunning) {
      this.logger.info(
        '[SdkQueryOptionsBuilder] MCP servers disabled (server not running)',
        { mcpServerRunning },
      );
      return {};
    }
    if (!routingSessionId || routingSessionId.trim().length === 0) {
      throw new SdkError(
        'Cannot build the Ptah MCP server URL without a session routing id. ' +
          'The /session/{id} segment is what tells an MCP tool call which session made it; ' +
          'without it every call arrives anonymous and spawned lanes have no parent. Callers must supply sessionConfig.tabId ' +
          'or sessionId before starting an interactive session.',
      );
    }
    if (!this.mcpCallerCredentials || !cwd) {
      throw new SdkError(
        'MCP caller credentials are unavailable for this session.',
      );
    }
    // Teardown aborts the controller and then revokes this tab's subject. If
    // that ran while build() awaited, a token issued now would outlive the
    // session. A teardown after this point revokes the token it issues.
    if (signal?.aborted) {
      throw new SdkError(
        'Session ended before its Ptah MCP credential was issued.',
      );
    }
    // Each token gets its own subject, so a teardown of one session never
    // revokes the token of a newer session in the same tab.
    const subject = `claude-interactive:${routingSessionId}:${randomUUID()}`;
    const token = this.mcpCallerCredentials.issue(
      {
        kind: 'session',
        sessionId: routingSessionId,
        workspaceRoot: cwd,
        ...(toolProfile === 'apps' ? { toolProfile: 'apps' as const } : {}),
        ...(phase
          ? {
              phaseKind: phase.kind,
              disallowedTools: phaseDisallowedTools,
            }
          : {}),
        capability: 'privileged',
        // This host asks the user before every cron write: the cron branch
        // of `SdkPermissionHandler` runs in `canUseTool` and, ahead of SDK
        // allow rules, in `PreToolUse` (permission/cron-approval-gate.ts).
        // A bot run has no interactive user approval surface.
        cronWriteApproval: !isBotSession,
        // A chat tab has a person who can answer the approval card that the
        // MCP server shows for an action on a real browser profile.
        // A sender in a messaging app or a bot run is not that person.
        browserApproval: !isBotSession && !isGatewayRoutingId(routingSessionId),
        // A bound gateway means the gateway gate is installed (see above).
        ...(this.mcpGateway && {
          gatewayApproval: { mode: 'host-prompted' },
        }),
      },
      subject,
      INTERACTIVE_MCP_CREDENTIAL_MAX_AGE_MS,
    );
    this.trackInteractiveSubject(routingSessionId, subject, signal);
    const sessionUrl = `http://localhost:${PTAH_MCP_PORT}/session/${encodeURIComponent(routingSessionId)}/workspace/${encodeURIComponent(cwd)}`;
    const mcpConfig: Record<string, McpHttpServerConfig> = {
      ptah: {
        type: 'http',
        url: toolProfile === 'apps' ? `${sessionUrl}/profile/apps` : sessionUrl,
        headers: { Authorization: `Bearer ${token}` },
        timeout: PTAH_MCP_TOOL_TIMEOUT_MS,
      },
    };
    this.logger.info('[SdkQueryOptionsBuilder] MCP servers ENABLED', {
      mcpServerRunning,
      mcpUrl: redactMcpUrl(mcpConfig['ptah'].url),
    });
    return mcpConfig;
  }

  /**
   * Merge caller-supplied MCP HTTP overrides over the registry-built map.
   * Keep the generated Ptah URL: its session segment is the caller identity.
   *
   * Returns the original `base` reference unchanged when `override` is
   * `undefined` or empty — preserves identity for the existing chat path so
   * the merge is a no-op on every non-proxy call site.
   */
  private mergeMcpOverride(
    base: Record<string, McpHttpServerConfig>,
    override: Record<string, McpHttpServerOverride> | undefined,
  ): Record<string, McpHttpServerConfig> {
    if (!override || Object.keys(override).length === 0) {
      return base;
    }
    return {
      ...base,
      ...(override as Record<string, McpHttpServerConfig>),
      ...(base['ptah'] ? { ptah: base['ptah'] } : {}),
    };
  }

  /**
   * The query's turn cap: `sessionConfig.maxTurns`, else
   * `DEFAULT_SESSION_MAX_TURNS`.
   *
   * Safety limit: without a cap the SDK runs unlimited agentic turns, and each
   * turn is a provider round-trip. `maxTokens` is deliberately not used —
   * tokens and turns are unrelated units (TASK_2026_2378 D1).
   */
  private calculateMaxTurns(sessionConfig?: AISessionConfig): number {
    return sessionConfig?.maxTurns ?? DEFAULT_SESSION_MAX_TURNS;
  }

  private ptahUiHintEnabled(sessionConfig?: AISessionConfig): boolean {
    return (
      this.hostKind === 'electron' &&
      (sessionConfig?.mcpToolProfile ?? 'coding') === 'coding' &&
      sessionConfig?.ptahUiFence === true
    );
  }

  /**
   * The delegate-first hooks, or null for a session that is never gated: it
   * cannot start a lane, or it is a Command Center session. The hooks read the
   * mode on each call, so a change applies to a running session.
   */
  private createDelegateFirst(
    { sessionConfig, sessionId, sessionIdResolver }: QueryOptionsInput,
    cwd: string,
    hasPtahServer: boolean,
    disallowedTools: readonly string[],
  ): DelegateFirstHooks | null {
    if (
      !this.delegateFirst ||
      !hasPtahServer ||
      sessionConfig?.mcpToolProfile === 'apps' ||
      sessionConfig?.sessionRole === 'command-center' ||
      disallowedTools.some(isSpawnTool)
    ) {
      return null;
    }
    return createDelegateFirstHooks({
      service: this.delegateFirst,
      // `sessionId` can be the tab id of a new chat, so it is never reported as
      // the SDK id. Until the resolver knows that id, the hook input gives it.
      ref: () => ({
        tabId: sessionConfig?.tabId ?? sessionId,
        sessionId: sessionIdResolver?.(),
      }),
      sessionRoot: cwd,
      logger: this.logger,
    });
  }

  /** Create merged lifecycle hooks (subagent + compaction + worktree) for SDK query options. */
  private createHooks(
    cwd: string,
    sessionId?: string,
    onCompactionStart?: CompactionStartCallback,
    onWorktreeCreated?: WorktreeCreatedCallback,
    onWorktreeRemoved?: WorktreeRemovedCallback,
    activityHold?: ActivityHold,
    ptahUiHint = false,
    phaseKind?: PhaseKind,
    memoryContext = false,
  ): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
    // Root tool lifetime, not child registration, owns watchdog protection.
    const subagentHooks = this.subagentHookHandler.createHooks(
      cwd,
      sessionId,
      phaseKind,
      { memoryContext },
    );
    const compactionHooks = this.compactionHookHandler.createHooks(
      sessionId,
      cwd,
      onCompactionStart,
    );

    const worktreeHooks = this.worktreeHookHandler.createHooks(
      onWorktreeCreated,
      onWorktreeRemoved,
    );
    const postToolUseHooks = this.postToolUseHookHandler.createHooks(
      sessionId,
      cwd,
    );
    const userPromptSubmitHooks = this.userPromptSubmitHookHandler.createHooks(
      sessionId,
      cwd,
      ptahUiHint,
    );
    const userPromptExpansionHooks =
      this.userPromptExpansionHookHandler.createHooks(sessionId, cwd);
    const stopHooks = this.stopHookHandler.createHooks(sessionId, cwd);
    const stopFailureHooks = this.stopFailureHookHandler.createHooks(
      sessionId,
      cwd,
    );
    const sessionEndHooks = this.sessionEndHookHandler.createHooks(
      sessionId,
      cwd,
    );
    const toolFailureHooks = this.toolFailureHookHandler.createHooks(
      sessionId,
      cwd,
    );
    const sessionStartHooks = this.sessionStartHookHandler.createHooks(
      sessionId,
      cwd,
    );
    const subagentStopHooks = this.subagentStopHookHandler.createHooks(
      sessionId,
      cwd,
    );
    const teammateLifecycleHooks =
      this.teammateLifecycleHookHandler.createHooks(sessionId, cwd);
    const mergedHooks: Partial<Record<HookEvent, HookCallbackMatcher[]>> = {};
    for (const hooks of [
      activityHold?.lifecycleHooks?.() ?? {},
      subagentHooks,
      compactionHooks,
      worktreeHooks,
      postToolUseHooks,
      userPromptSubmitHooks,
      userPromptExpansionHooks,
      stopHooks,
      stopFailureHooks,
      sessionEndHooks,
      toolFailureHooks,
      sessionStartHooks,
      subagentStopHooks,
      teammateLifecycleHooks,
    ]) {
      for (const [event, matchers] of Object.entries(hooks)) {
        const key = event as HookEvent;
        mergedHooks[key] = [...(mergedHooks[key] || []), ...matchers];
      }
    }
    this.logger.info('[SdkQueryOptionsBuilder] SDK hooks created for session', {
      cwd,
      sessionId: sessionId ? `${sessionId.slice(0, 8)}...` : 'not-provided',
      hookEvents: Object.keys(mergedHooks),
      hasSubagentStart: !!mergedHooks.SubagentStart,
      hasSubagentStop: !!mergedHooks.SubagentStop,
      hasTaskCreated: !!mergedHooks.TaskCreated,
      hasTaskCompleted: !!mergedHooks.TaskCompleted,
      hasTeammateIdle: !!mergedHooks.TeammateIdle,
      hasPreCompact: !!mergedHooks.PreCompact,
      hasWorktreeCreate: !!mergedHooks.WorktreeCreate,
      hasWorktreeRemove: !!mergedHooks.WorktreeRemove,
      subagentStartHooksCount: mergedHooks.SubagentStart?.length ?? 0,
      subagentStopHooksCount: mergedHooks.SubagentStop?.length ?? 0,
      preCompactHooksCount: mergedHooks.PreCompact?.length ?? 0,
      worktreeCreateHooksCount: mergedHooks.WorktreeCreate?.length ?? 0,
      worktreeRemoveHooksCount: mergedHooks.WorktreeRemove?.length ?? 0,
      hasCompactionCallback: !!onCompactionStart,
    });

    return mergedHooks;
  }
}
