import {
  BackgroundEligibilityService,
  SDK_TOKENS,
} from '@ptah-extension/agent-sdk';
import { BOTS_TOKENS } from '@ptah-extension/bots';
import { USER_LAYER_COMPOSITION_TOKENS } from '@ptah-extension/user-layer-composition';
import { MEMORY_TOKENS } from '@ptah-extension/memory-curator';
import { MEMORY_CONTRACT_TOKENS } from '@ptah-extension/memory-contracts';
import { GITHUB_SETUP_TOKENS } from './github-setup-composition';
import { CLI_AGENT_RUNTIME_TOKENS } from '@ptah-extension/cli-agent-runtime';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers-tokens';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  DESKTOP_CAPABILITIES_TOKEN,
  SPACE_STATE_SERVICE,
} from '@ptah-extension/vscode-lm-tools';
import {
  LANE_SPEND_LEDGER,
  LANE_SPEND_READER,
} from '@ptah-extension/vscode-core';
import {
  RepositoryIdentityBackfillService,
  USAGE_ANALYTICS_TOKENS,
  USAGE_RECONCILIATION_TOKENS,
} from '@ptah-extension/usage-analytics';
import { CODEX_RUNTIME_TOKENS } from '@ptah-extension/codex-runtime';
import {
  AnalyticsRpcHandlers,
  BOT_CHAT_COMMAND_ROUTER_TOKEN,
  BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
  BotDraftsRpcHandlers,
  BotsRpcHandlers,
  ConfigScopeRpcHandlers,
  EnhancedPromptsRpcHandlers,
  LlmRpcHandlers,
  SetupRpcHandlers,
  WizardGenerationRpcHandlers,
  EditorRpcHandlers,
  ElectronFileOpenRpcHandlers,
  FileViewRpcHandlers,
  FileEditRpcHandlers,
  GitWatchRpcHandlers,
  RecentWorkspacesService,
  DisplayWindowRpcHandlers,
  GitWindowRpcHandlers,
  SpaceRpcHandlers,
  ReviewRpcHandlers,
  RoutingEvidenceRpcHandlers,
  UsageRpcHandlers,
} from '@ptah-extension/rpc-handlers';
import {
  SKILL_FILE_WRITER_TOKEN,
  SKILL_SYNTHESIS_TOKENS,
} from '@ptah-extension/skill-synthesis';
import {
  CHAT_TOKENS,
  SESSION_DELETE_TOKENS,
} from '@ptah-extension/rpc-handlers';
import {
  SKILL_RECOMMENDATION_SERVICE,
  SKILL_JUDGE_SERVICE,
  SKILL_DRAFT_GENERATION_SERVICE,
  SKILL_PROJECT_GUIDANCE_SERVICE,
  SKILL_SELECTION_SERVICE,
  SKILL_CONSENT_SERVICE,
} from '@ptah-extension/rpc-handlers';
import { LANE_ROUTING_TOKENS } from '@ptah-extension/lane-routing';
import { LANE_OUTCOME_TOKENS } from '@ptah-extension/lane-outcomes';
import {
  REVIEW_CORE_TOKENS,
  REVIEW_CONTEXT_TOKENS,
  REVIEW_LANE_TOKENS,
} from '@ptah-extension/review-core';
import { REVIEW_GITHUB_TOKENS } from '@ptah-extension/review-github';
import {
  TASK_HYGIENE_GIT_PORT,
  TASK_SPECS_TOKENS,
} from '@ptah-extension/task-specs';
import { TASK_END_TOKENS } from '@ptah-extension/task-end-hook';
import {
  PERSISTENCE_TOKENS,
  SessionStoreDatabase,
} from '@ptah-extension/persistence-sqlite';
import { USAGE_IMPORT_WORKER_CLIENT } from '../usage-import/usage-import-worker-client';
import { CODEX_SIGN_IN_QUIT_HANDLE } from './codex-login-composition';
import { REVIEW_SYNC_TOKENS } from '../services/review/review-sync-schedule.service';

export const EXPECTED_RESOLVABLE = [
  AnalyticsRpcHandlers,
  ConfigScopeRpcHandlers,
  SetupRpcHandlers,
  WizardGenerationRpcHandlers,
  EnhancedPromptsRpcHandlers,
  LlmRpcHandlers,
  EditorRpcHandlers,
  ElectronFileOpenRpcHandlers,
  FileViewRpcHandlers,
  FileEditRpcHandlers,
  // `git:watchRoots` (TASK_2026_855 D20); needs GIT_ROOT_WATCH_REGISTRY_TOKEN.
  GitWatchRpcHandlers,
  RecentWorkspacesService,
  DisplayWindowRpcHandlers,
  GitWindowRpcHandlers,
  SpaceRpcHandlers,
  ReviewRpcHandlers,
  RoutingEvidenceRpcHandlers,
  UsageRpcHandlers,
] as const;

/** Lib-owned tokens composed by Electron in addition to handler classes. */
export const EXPECTED_RESOLVABLE_TOKENS = [
  ['SPACE_HOST', PLATFORM_TOKENS.SPACE_HOST],
  ['SPACE_STATE_SERVICE', SPACE_STATE_SERVICE],
  ['DESKTOP_CAPABILITIES', DESKTOP_CAPABILITIES_TOKEN],
  ['BOTS_RPC_HANDLERS', BotsRpcHandlers],
  ['BOT_DRAFTS_RPC_HANDLERS', BotDraftsRpcHandlers],
  ['BOT_REPOSITORY', PERSISTENCE_TOKENS.BOT_REPOSITORY],
  ['BOT_RUN_REPOSITORY', PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY],
  ['BOT_APPLICATION', BOTS_TOKENS.APPLICATION],
  ['BOT_CONVERSATION', BOTS_TOKENS.CONVERSATION],
  ['BOT_SOURCE_READER', BOTS_TOKENS.SOURCE_READER],
  ['BOT_CATALOG', BOTS_TOKENS.CATALOG],
  ['BOT_WORKSPACE_AUTHORIZATION', BOTS_TOKENS.WORKSPACE_AUTHORIZATION],
  ['BOT_SESSION_HOST', BOTS_TOKENS.SESSION_HOST],
  ['BOT_RUN_POLICY_PROVIDER', SDK_TOKENS.BOT_RUN_POLICY_PROVIDER],
  ['BOT_RUN_ATTENDANCE', SDK_TOKENS.BOT_RUN_ATTENDANCE],
  ['CALLER_CAP_PROVIDER', SDK_TOKENS.CALLER_CAP_PROVIDER],
  ['BOT_DELEGATION', BOTS_TOKENS.DELEGATION],
  ['BOT_DELEGATION_CALLER', BOTS_TOKENS.DELEGATION_CALLER],
  ['BOT_SESSION_OWNERSHIP_GUARD', BOT_SESSION_OWNERSHIP_GUARD_TOKEN],
  // Required by ChatRpcHandlers (G25 command table).
  ['BOT_CHAT_COMMAND_ROUTER', BOT_CHAT_COMMAND_ROUTER_TOKEN],
  // Bot-private memory ownership (TASK_2026_2391), bound at the end of
  // `registerMemoryCuratorServices` in phase 2.
  ['MEMORY_OWNER_LIVENESS', MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS],
  ['BOT_SESSION_ASSOCIATION', MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION],
  ['MEMORY_OWNER_RESOLVER', MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER],
  ['BOT_MEMORY_ACCESS', MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS],
  ['BOT_MEMORY_ADMISSION', MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION],
  // Multi-registration token: consumers read it with `resolveAll`.
  ['BOT_RETENTION_PARTICIPANT', BOTS_TOKENS.RETENTION_PARTICIPANT],
  ['TASK_DIGEST', TASK_SPECS_TOKENS.TASK_DIGEST],
  ['TASK_LINK_RESOLVER', TASK_SPECS_TOKENS.TASK_LINK_RESOLVER],
  // Doctor batch (TASK_2026_2412 0c). The git port is the Electron adapter when
  // the task-end hook composition ran (SQLite present), else the null object.
  ['TASK_HYGIENE_BATCH', TASK_SPECS_TOKENS.TASK_HYGIENE_BATCH],
  ['TASK_HYGIENE_GIT_PORT', TASK_HYGIENE_GIT_PORT],
  [
    'TASK_STATUS_TRANSITION_REGISTRY',
    TASK_SPECS_TOKENS.TASK_STATUS_TRANSITION_REGISTRY,
  ],
  [
    'SDK_PLAN_APPROVED_CALLBACK_REGISTRY',
    SDK_TOKENS.SDK_PLAN_APPROVED_CALLBACK_REGISTRY,
  ],
  ['SDK_DELEGATE_FIRST_SERVICE', SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE],
  ['SDK_BACKGROUND_MODEL_RUNNER', SDK_TOKENS.SDK_BACKGROUND_MODEL_RUNNER],
  [
    'SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY',
    SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY,
  ],
  ['SDK_BACKGROUND_TARGET_RESOLVER', SDK_TOKENS.SDK_BACKGROUND_TARGET_RESOLVER],
  ['BACKGROUND_ELIGIBILITY_SERVICE', BackgroundEligibilityService],
  [
    'USER_LAYER_MIRROR_SERVICE',
    USER_LAYER_COMPOSITION_TOKENS.USER_LAYER_MIRROR_SERVICE,
  ],
  ['SKILL_RECOMMENDATION_SERVICE', SKILL_RECOMMENDATION_SERVICE],
  ['SKILL_JUDGE_SERVICE', SKILL_JUDGE_SERVICE],
  ['SKILL_DRAFT_GENERATION_SERVICE', SKILL_DRAFT_GENERATION_SERVICE],
  ['SKILL_RANKING_CALLER', LANE_ROUTING_TOKENS.SKILL_RANKING_CALLER],
  ['SKILL_PROJECT_GUIDANCE_SERVICE', SKILL_PROJECT_GUIDANCE_SERVICE],
  ['SKILL_SELECTION_SERVICE', SKILL_SELECTION_SERVICE],
  ['SKILL_CONSENT_SERVICE', SKILL_CONSENT_SERVICE],
  ['SKILL_FILE_WRITER_TOKEN', SKILL_FILE_WRITER_TOKEN],
  ['PHASE_DEFINITION_READER', LANE_ROUTING_TOKENS.PHASE_DEFINITION_READER],
  ['HOST_ROUTING_COORDINATOR', CHAT_TOKENS.HOST_ROUTING_COORDINATOR],
  ['SESSION_USAGE_SINK', PLATFORM_TOKENS.SESSION_USAGE_SINK],
  ['LANE_SPEND_LEDGER', LANE_SPEND_LEDGER],
  ['LANE_SPEND_READER', LANE_SPEND_READER],
  ['SESSION_DRIVER_LOCK', PLATFORM_TOKENS.SESSION_DRIVER_LOCK],
  ['WINDOWS_JOB_ASSIGNER', PLATFORM_TOKENS.WINDOWS_JOB_ASSIGNER],
  [
    'SESSION_DRIVER_LOCK_COORDINATOR',
    CHAT_TOKENS.SESSION_DRIVER_LOCK_COORDINATOR,
  ],
  // Backend-owned follow-up queue (TASK_2026_884), bound by registerChatServices.
  ['FOLLOW_UP_QUEUE', CHAT_TOKENS.FOLLOW_UP_QUEUE],
  ['PARENT_ACTIVATION_HOST', CLI_AGENT_RUNTIME_TOKENS.PARENT_ACTIVATION_HOST],
  // Null default from registerChatServices; the provider-session binding
  // replaces it with the probe before AuthRpcHandlers resolves (P8).
  ['PROVIDER_SESSION_AUTH_STATUS', CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS],
  ['ROUTING_EVIDENCE_SERVICE', LANE_ROUTING_TOKENS.ROUTING_EVIDENCE_SERVICE],
  ['USER_LANE_PIN_RECORDING', Symbol.for('LaneRoutingUserPinRecording')],
  ['USER_LANE_PIN_REGISTRY', LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY],
  ['HOST_ROUTING_SETTING', LANE_ROUTING_TOKENS.HOST_ROUTING_SETTING],
  ['DECISION_GUARD', LANE_ROUTING_TOKENS.DECISION_GUARD],
  ['LANE_TASK_KIND_CLASSIFIER', LANE_ROUTING_TOKENS.TASK_KIND_CLASSIFIER],
  ['OUTCOME_TASK_KIND_CLASSIFIER', LANE_OUTCOME_TOKENS.TASK_KIND_CLASSIFIER],
  ['SDK_NEXT_TURN_REMINDER_QUEUE', SDK_TOKENS.SDK_NEXT_TURN_REMINDER_QUEUE],
  ['SDK_CLI_AGENT_OWNER_LOOKUP', SDK_TOKENS.SDK_CLI_AGENT_OWNER_LOOKUP],
  ['SESSION_HISTORY_ROUTER', SDK_TOKENS.SESSION_HISTORY_ROUTER],
  ['REVIEW_ORCHESTRATOR', REVIEW_CORE_TOKENS.ORCHESTRATOR],
  ['REVIEW_QUERY_REPOSITORY', REVIEW_CORE_TOKENS.QUERY_REPOSITORY],
  ['REVIEW_SETTINGS_STORE', REVIEW_CORE_TOKENS.SETTINGS_STORE],
  ['REVIEW_LANE_SETTINGS_STORE', REVIEW_CORE_TOKENS.LANE_SETTINGS_STORE],
  ['REVIEW_LANE_SELECTION', REVIEW_CORE_TOKENS.LANE_SELECTION],
  ['REVIEW_LANE_LISTING', REVIEW_CORE_TOKENS.LANE_LISTING],
  ['REVIEW_ARTIFACT_READER', REVIEW_CORE_TOKENS.ARTIFACT_READER],
  ['REVIEW_SECRET_PRESENCE', REVIEW_CORE_TOKENS.SECRET_PRESENCE],
  ['REVIEW_GITHUB', REVIEW_CORE_TOKENS.GITHUB],
  ['REVIEW_ENVIRONMENT', REVIEW_CORE_TOKENS.ENVIRONMENT],
  ['REVIEW_PUBLICATION_GUARD', REVIEW_GITHUB_TOKENS.PUBLICATION_GUARD],
  ['REVIEW_GITHUB_PORT', REVIEW_GITHUB_TOKENS.REVIEW_PORT],
  ['REVIEW_PUBLICATION_PORT', REVIEW_GITHUB_TOKENS.PUBLICATION_PORT],
  ['REVIEW_CONTEXT_FILES', REVIEW_CONTEXT_TOKENS.FILES],
  ['REVIEW_COMMAND_RUNNER', REVIEW_CONTEXT_TOKENS.COMMAND_RUNNER],
  ['REVIEW_LANE_GATEWAY', REVIEW_LANE_TOKENS.GATEWAY],
  ['REVIEW_LANE_FILES', REVIEW_LANE_TOKENS.FILES],
  ['REVIEW_ARTIFACT_FILES', REVIEW_CORE_TOKENS.ARTIFACT_FILES],
  // Review sync job and its optional status/thread hooks (TASK_2026_901), bound in phase 2.
  ['REVIEW_SYNC_HOOKS', REVIEW_SYNC_TOKENS.HOOKS],
  ['REVIEW_SYNC_SCHEDULE', REVIEW_SYNC_TOKENS.SCHEDULE],
  ['CODEX_SIGN_IN_QUIT_HANDLE', CODEX_SIGN_IN_QUIT_HANDLE],
  ['SDK_CODEX_LOGIN', AUTH_PROVIDERS_TOKENS.SDK_CODEX_LOGIN],
  ['SDK_CODEX_READINESS', AUTH_PROVIDERS_TOKENS.SDK_CODEX_READINESS],
  // Guided CLI install and sign-in (TASK_2026_2421), bound in phase 2.
  ['GH_RESOLVER', GITHUB_SETUP_TOKENS.GH_RESOLVER],
  ['GITHUB_SETUP_SERVICE', GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE],
  ['CLI_INSTALL_RUNNER', CLI_AGENT_RUNTIME_TOKENS.CLI_INSTALL_RUNNER],
  ['CLI_SIGN_IN_LAUNCHER', CLI_AGENT_RUNTIME_TOKENS.CLI_SIGN_IN_LAUNCHER],
  // Slow SQLite statements -> hang breadcrumbs; bound in phase 2 before the
  // persistence registration, optional in the lib (main-loop-sync-blocks).
  ['SQLITE_SLOW_STATEMENT_SINK', PERSISTENCE_TOKENS.SQLITE_SLOW_STATEMENT_SINK],
  ['SQLITE_SEARCH_WORKER', MEMORY_TOKENS.SQLITE_SEARCH_WORKER],
  // WAL checkpoints off the main thread (main-loop-sync-blocks fix 11): the
  // worker factory is bound in phase 2 before the persistence registration,
  // which registers the scheduler. VS Code and the CLI bind no factory.
  [
    'WAL_CHECKPOINT_WORKER_FACTORY',
    PERSISTENCE_TOKENS.WAL_CHECKPOINT_WORKER_FACTORY,
  ],
  ['WAL_CHECKPOINT_SCHEDULER', PERSISTENCE_TOKENS.WAL_CHECKPOINT_SCHEDULER],
  // One-shot read-only `dbstat` size report (U4), registered with persistence.
  ['SQLITE_TABLE_SIZE_REPORT', PERSISTENCE_TOKENS.SQLITE_TABLE_SIZE_REPORT],
  // `db:reset` pauses the checkpoint worker through this port (review-11).
  ['SQLITE_EXCLUSIVE_ACCESS', PERSISTENCE_TOKENS.SQLITE_EXCLUSIVE_ACCESS],
  [
    'USAGE_RECONCILIATION_TRIGGER',
    PLATFORM_TOKENS.USAGE_RECONCILIATION_TRIGGER,
  ],
  // Summaries request a bounded background import pass through this alias.
  ['USAGE_RECONCILIATION_REFRESH', USAGE_RECONCILIATION_TOKENS.REFRESH],
  [
    'USAGE_RECONCILIATION_IMPORT_COLLECTORS',
    USAGE_RECONCILIATION_TOKENS.IMPORT_COLLECTORS,
  ],
  ['REPOSITORY_IDENTITY_BACKFILL', RepositoryIdentityBackfillService],
  // Background usage import (TASK_2026_2422): the worker client is the trigger,
  // refresh and health; the session store is what the import start awaits.
  ['USAGE_IMPORT_WORKER_CLIENT', USAGE_IMPORT_WORKER_CLIENT],
  [
    'USAGE_RECONCILIATION_IMPORT_HEALTH',
    USAGE_RECONCILIATION_TOKENS.IMPORT_HEALTH,
  ],
  // Pushes `usage:ledgerChanged` for import passes and background Codex reads.
  ['USAGE_LEDGER_CHANGED_SINK', USAGE_ANALYTICS_TOKENS.LEDGER_CHANGED_SINK],
  ['SESSION_STORE_DATABASE', SessionStoreDatabase],
  // MCP gateway (TASK_2026_979), bound by registerCliAgentRuntimeServices in
  // phase 2 because Electron registers the auth secrets service in phase 1.
  ['MCP_GATEWAY', PLATFORM_TOKENS.MCP_GATEWAY],
] as const;

/**
 * Task-end hook services (TASK_2026_886, R6), bound by
 * `registerTaskEndHookComposition` in phase 2 when SQLite is registered. The
 * run reader is the slot `PtahAPIBuilder` takes optionally; resolving it
 * builds the detector with every host port (D39).
 */
export const EXPECTED_TASK_END_TOKENS = [
  ['TASK_END_STORE', TASK_END_TOKENS.STORE],
  ['TASK_END_WORKER', TASK_END_TOKENS.WORKER],
  ['TASK_END_RUN_READER', TASK_END_TOKENS.RUN_READER],
  ['TASK_END_PR_SCAN_STATUS', TASK_END_TOKENS.PR_SCAN_STATUS],
  ['TASK_COMPLETION_LEDGER', SKILL_SYNTHESIS_TOKENS.TASK_COMPLETION_LEDGER],
] as const;

/** Runtime-owned message services, available after phase 2 registration. */
export const EXPECTED_AGENT_MESSAGE_TOKENS = [
  CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_COORDINATOR,
  CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_ENVELOPE_STORE,
  CLI_AGENT_RUNTIME_TOKENS.AGENT_LANE_RESUME,
  CLI_AGENT_RUNTIME_TOKENS.AGENT_ID_ALIAS_REGISTRY,
  CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_SCHEDULER,
  CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_ACK,
  CLI_AGENT_RUNTIME_TOKENS.LANE_DELIVERY_LIMIT_GATE,
  CLI_AGENT_RUNTIME_TOKENS.LANE_MESSAGE_POLICY,
  CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_DISPATCH_JOURNAL,
  CLI_AGENT_RUNTIME_TOKENS.AGENT_OUTPUT_JOURNAL,
  CLI_AGENT_RUNTIME_TOKENS.EXTERNAL_COMPLETION_OUTBOX,
  CLI_AGENT_RUNTIME_TOKENS.EXTERNAL_COMPLETION_RECORDER,
  CLI_AGENT_RUNTIME_TOKENS.PARENT_SESSION_PURGE,
  CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_ATTACHMENT_STORE,
] as const;

/**
 * Electron-only port bound in `phase-4-handlers.ts` (TASK_2026_855 D20).
 * Same symbol as `PLATFORM_TOKENS.GIT_ROOT_WATCH_REGISTRY`. Kept out of
 * `EXPECTED_RESOLVABLE` because that list is handler classes and the smoke
 * title reads `.name`.
 */
export const GIT_ROOT_WATCH_REGISTRY_TOKEN = Symbol.for(
  'PlatformGitRootWatchRegistry',
);

/** Phase-2 singleton; kept separate from the handler-class census. */
export const HOST_ATTENTION_COORDINATOR_TOKEN = Symbol.for(
  'HostAttentionCoordinator',
);

/**
 * Optional port registered by `registerSharedRpcHandlers` (Batch 14).
 * Same symbol as `LANE_ROUTING_TOKENS.LANE_MODEL_LISTING`. Kept out of
 * `EXPECTED_RESOLVABLE` because that list is handler classes and the smoke
 * title reads `.name`.
 */
export const LANE_MODEL_LISTING_TOKEN = Symbol.for(
  'LaneRoutingLaneModelListing',
);

/**
 * Optional port registered by `registerSdkServices` (Batch 19).
 * Same symbol as `LANE_ROUTING_TOKENS.STRUCTURED_DECISION`. Kept out of
 * `EXPECTED_RESOLVABLE` because that list is handler classes and the smoke
 * title reads `.name`.
 */
export const STRUCTURED_DECISION_TOKEN = Symbol.for(
  'LaneRoutingStructuredDecision',
);

/**
 * Lib-owned config registered by `registerLaneRoutingServices` (Batch 30a).
 * Same symbol as `LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG`. Kept out of
 * `EXPECTED_RESOLVABLE` because that list is handler classes and the smoke
 * title reads `.name`.
 */
export const DECISION_MODEL_CONFIG_TOKEN = Symbol.for(
  'LaneRoutingDecisionModelConfig',
);

/**
 * Lib-owned catalog registered by `registerLaneRoutingServices`
 * (TASK_2026_684 Batch 13). Same symbol as
 * `LANE_ROUTING_TOKENS.DECISION_MODEL_CATALOG`. Kept out of
 * `EXPECTED_RESOLVABLE` because that list is handler classes and the smoke
 * title reads `.name`.
 */
export const DECISION_MODEL_CATALOG_TOKEN = Symbol.for(
  'LaneRoutingDecisionModelCatalog',
);

/** SDK defaults before bootstrap installs the complete Electron binding. */
export const EXPECTED_NULL_RUNTIME_TOKENS = [
  SDK_TOKENS.SESSION_RUNTIME_IDENTITY_LOOKUP,
  SDK_TOKENS.CODEX_CHAT_ADAPTER_PORTS,
  SDK_TOKENS.RUNTIME_ADMISSION_PORT,
  SDK_TOKENS.LEGACY_SESSION_CONTROL_PORTS,
  SDK_TOKENS.NATIVE_SESSION_CONTROLS,
  SDK_TOKENS.NATIVE_SESSION_HISTORY_PORT,
  SDK_TOKENS.LEGACY_SESSION_CONTROLS,
  SDK_TOKENS.SESSION_RUNTIME_ROUTER,
  SDK_TOKENS.CODEX_CHAT_ADAPTER,
  SDK_TOKENS.ROUTING_AGENT_ADAPTER,
  SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS,
  SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER,
  SDK_TOKENS.PROVIDER_SESSION_CONTROLS,
  SDK_TOKENS.PROVIDER_SESSION_HISTORY_PORT,
] as const;

export const EXPECTED_RUNTIME_TOKENS = [
  ...EXPECTED_NULL_RUNTIME_TOKENS,
  SDK_TOKENS.RUNTIME_HOST_CAPABILITIES,
] as const;

/** Bound once by `finishElectronNativeChatCore`, independent of Codex (A13). */
export const ELECTRON_NATIVE_CHAT_CORE_TOKENS = [
  SDK_TOKENS.SESSION_RUNTIME_IDENTITY_LOOKUP,
  SDK_TOKENS.RUNTIME_ADMISSION_PORT,
  SDK_TOKENS.RUNTIME_HOST_CAPABILITIES,
] as const;

/** Bound by the provider-session binding's `register` (P8, component 11). */
export const ELECTRON_PROVIDER_SESSION_BOUND_TOKENS = [
  SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS,
  SDK_TOKENS.PROVIDER_SESSION_HISTORY_PORT,
  SDK_TOKENS.PROVIDER_SESSION_CONTROLS,
  CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS,
  SESSION_DELETE_TOKENS.PROVIDER_SESSION_RELEASE,
] as const;

export const ELECTRON_CODEX_BOUND_TOKENS = [
  CODEX_RUNTIME_TOKENS.SelectionSnapshot,
  SDK_TOKENS.CODEX_CHAT_ADAPTER_PORTS,
  SDK_TOKENS.NATIVE_SESSION_CONTROLS,
  SDK_TOKENS.LEGACY_SESSION_CONTROL_PORTS,
  SDK_TOKENS.NATIVE_SESSION_HISTORY_PORT,
] as const;
