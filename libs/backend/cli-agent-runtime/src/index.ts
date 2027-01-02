export * from './lib/cli-agents';
export * from './lib/cli-agents/external-delivery';
export type { SpawnAdmission } from './lib/cli-agents/agent-spawn-admission';
export { parentLanePermission } from './lib/cli-agents/parent-lane-permission';
export {
  laneMcpTokenCapability,
  limitedChildLaneRefusal,
} from './lib/cli-agents/lane-mcp-token-rule';
export { ptahMcpServerUrl } from './lib/cli-agents/cli-adapters/ptah-mcp-url';
export {
  AgentSpawnEnvironment,
  PiLaneFolderError,
} from './lib/cli-agents/agent-spawn-environment.service';
export {
  codexLaneSandboxMode,
  resolveCliLanePolicy,
} from './lib/cli-agents/cli-lane-policy-resolver';
export type {
  PiInstruction,
  PiLaneCall,
  PiLaneOptions,
} from './lib/cli-agents/cli-lane-policy-resolver';
export type { IAgentSpawnTrustedRoots } from './lib/cli-agents/agent-spawn-environment.service';
export {
  classifyLaneFailureClass,
  type LaneFailureClassInput,
} from './lib/cli-agents/limits/lane-failure-class';
export { matchesAuthFailure } from './lib/cli-agents/limits/lane-auth-classifier';
export {
  classifyLaneLimit,
  laneLimitEvidence,
} from './lib/cli-agents/limits/lane-limit-classifier';
export * from './lib/ptah-cli';
export * from './lib/mcp-directory';
export * from './lib/skills-directory';
export * from './lib/roles';
export * from './lib/session-children';
export type {
  SessionChildEligibility,
  SessionChildReconciliation,
  SessionChildStartupCancelResult,
  SessionChildStartupDismissResult,
  SessionChildStartupRow,
  SessionChildStartupSnapshot,
  SessionChildStartupState,
  SessionChildStartupUpdate,
} from './lib/session-children/session-spawner.port';
export {
  CapabilityToggleStore,
  CapabilityToggleStoreError,
  capabilityPolicyKey,
  capabilityWorkspaceKey,
  defaultCapabilityStoreDir,
} from './lib/capabilities/capability-toggle-store';
export {
  CapabilityResolverService,
  CapabilityRequestError,
  type CapabilityPluginSource,
  type CapabilityResolverDependencies,
} from './lib/capabilities/capability-resolver.service';
export type {
  McpDeclarationInventory,
  McpDeclarationSourceStatus,
} from './lib/mcp-directory/mcp-install.service';
// Plan limits (TASK_2026_596): lane lookup for the agent tools, owner
// discovery for the plan-limits RPC.
export {
  LaneLimitLookupService,
  type LaneLimitLookupOptions,
  type LaneLimitLookupRow,
  type LaneLimitLookupStatus,
  type LaneLimitResult,
} from './lib/cli-agents/limits/lane-limit-lookup.service';
export {
  PlanLimitOwnerDiscoveryService,
  type DiscoveredPlanOwner,
  type PlanOwnerDiscoveryRequest,
  type PlanOwnerOrigin,
  type SelectedProviderDiscovery,
} from './lib/cli-agents/limits/plan-limit-owner-discovery.service';
export {
  CLI_AGENT_RUNTIME_TOKENS,
  PI_CHILD_ERRORS,
  PI_CHILD_SAVED_ONLY,
  type PiChildConsentLookup,
} from './lib/di/tokens';
// The ACP spawn policy every lane uses; the provider-session main chat reuses
// it so an `agy.cmd` shim spawns the same way on Windows.
export {
  laneAcpBaseEnv,
  laneAcpCommandPreparer,
} from './lib/cli-agents/cli-adapters/provider-session/lane-acp-spawn';
export type { CodexAdapterFactory } from './lib/cli-agents/cli-adapters/cli-adapter.interface';
export {
  CodexAppServerLaneAdapter,
  CodexLaneResumeIdentityError,
} from './lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter';
export {
  CodexLaneWriteDacDeniedError,
  CodexLaneWriteDacPreflight,
} from './lib/cli-agents/cli-adapters/codex/codex-lane-write-dac-preflight';
export type {
  CodexLaneRuntimeProvider,
  CodexLaneProfileResolver,
  CodexLaneIdentityStore,
} from './lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter';
export type {
  CodexLaneBinary,
  CodexLaneBinaryProbe,
} from './lib/cli-agents/cli-adapters/codex/codex-app-server-lane-binary';
export type {
  CodexLaneCredentialProbe,
  CodexLaneCredentialStatus,
} from './lib/cli-agents/cli-adapters/codex/codex-app-server-lane-auth';
export type { CodexLaneProfileInput } from './lib/cli-agents/cli-adapters/codex/codex-lane-profile';
export { MCP_ATTACHMENT_TIMEOUT_MS } from './lib/cli-agents/mcp-attachment-probe.port';
export type {
  IMcpAttachmentProbe,
  McpAttachment,
  McpAttachmentAttempt,
} from './lib/cli-agents/mcp-attachment-probe.port';
export type { CliAgentRuntimeDIToken } from './lib/di/tokens';
// Certified lane persistence (TASK_2026_719 B17): bound only by a certifying host.
export { CLAUDE_LANE_ACCOUNT_PERSISTENCE } from './lib/di/tokens';
export type { ClaudeLaneAccountPersistence } from './lib/claude/claude-sdk-lane-runner';
export { registerCliAgentRuntimeServices } from './lib/di/register';
export { LaneAccountResumeError } from './lib/cli-agents/lane-resume-gate';
export { withRestoredOutputLoss } from './lib/cli-agents/lane-restore';

export {
  wireSdkCallbacks,
  type WireSdkCallbacksOptions,
  type WireSdkCallbacksContext,
  type SdkCallbackPlatform,
  type WorktreeCreatedData,
} from './lib/wiring/sdk-callbacks';
export {
  wireAgentEventListeners,
  registerAgentDeliveryPushSinks,
  persistCliSessionReference,
  type WireAgentEventListenersOptions,
  type WireAgentEventListenersContext,
  type AgentEventPlatform,
} from './lib/wiring/agent-events';
export {
  AgentMessageCoordinator,
  CAPABILITY_METADATA_UNAVAILABLE,
  type AgentMessageCoordinatorDeps,
  type HeldFilesCheck,
} from './lib/cli-agents/messaging/agent-message-coordinator.service';
export { AgentLaneResumeService } from './lib/cli-agents/messaging/agent-lane-resume.service';
export {
  AgentMessageAckService,
  AGENT_MESSAGE_ACK_NOTE_MAX_CHARS,
  type AgentMessageAckRefusal,
  type AgentMessageAckRequest,
  type AgentMessageAckRequestState,
  type AgentMessageAckResult,
} from './lib/cli-agents/messaging/agent-message-ack.service';
export { ParentDeliveryDrainerService } from './lib/cli-agents/parent-delivery/parent-delivery-drainer.service';
export type {
  IParentActivationHost,
  ParentActivationDeclineReason,
  ParentActivationResult,
} from './lib/cli-agents/parent-delivery/parent-activation-host.port';
export {
  AgentMessageEnvelopeStore,
  AgentMessageStorageError,
  AgentMessageValidationError,
  type AgentMessagePersistence,
} from './lib/cli-agents/messaging/envelope/agent-message-envelope.store';
export type { AgentMessageEnvelope } from './lib/cli-agents/messaging/envelope/agent-message-envelope.schema';
export { AgentIdAliasRegistry } from './lib/cli-agents/messaging/agent-id-alias.registry';
export {
  AgentMessageDeliveryScheduler,
  type AgentMessageDeliveryScheduling,
} from './lib/cli-agents/messaging/agent-message-delivery.scheduler';
export {
  LaneDeliveryLimitGate,
  LANE_LIMIT_GATE_DEADLINE_MS,
  LANE_LIMIT_RESET_RETRY_DELAY_MS,
  planLimitRetry,
  requiresLimitGate,
  type LaneDeliveryLimitLookup,
  type LimitGateDecision,
  type LimitRetryPlan,
} from './lib/cli-agents/messaging/lane-delivery-limit.gate';
export type { AgentMessageDispatchJournal } from './lib/cli-agents/messaging/agent-message-dispatch-journal.port';
export {
  LaneMessagePolicy,
  type LaneMessageDecision,
  type LaneMessageDenyReason,
  type LaneMessagePolicyDeps,
  type VerifiedLaneSender,
} from './lib/cli-agents/messaging/lane-message.policy';
export {
  LaneSenderRateLimiter,
  LANE_SENDER_RATE_LIMIT,
  LANE_SENDER_RATE_WINDOW_MS,
} from './lib/cli-agents/messaging/lane-sender-rate.limiter';
export {
  ParentSessionPurgeService,
  type ParentSessionPurge,
  type ParentSessionPurgeOutcome,
  type ParentSessionExistence,
} from './lib/cli-agents/messaging/parent-session-purge.service';
export type { AgentDeliveryReceiptEventSink } from './lib/cli-agents/messaging/agent-delivery-receipt-event-sink';
export {
  LaneSpawnPolicyError,
  findBlockedLaneModel,
  type TrustedSpawnRouteFacts,
} from './lib/cli-agents/lane-spawn-policy';
export {
  CodexRolloutUsageCollector,
  listCodexRolloutFiles,
  selectedCodexUsageRoots,
} from './lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader';
export { listCodexFiles } from './lib/cli-agents/cli-adapters/codex/codex-rollout-file-source';

export {
  antigravityModelPool,
  antigravityGroupPool,
} from './lib/cli-agents/limits/antigravity-pool';
export * from './lib/background-run';
// Guided CLI install and sign-in (TASK_2026_2421).
export * from './lib/cli-setup';
