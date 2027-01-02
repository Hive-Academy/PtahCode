import type { GeminiConnectionId } from '../providers/native-connection-ids';
import type { AgentActionNotice } from './agent-action.types';
import type { AgentDeliveryReceipt } from './agent-messaging.types';
/**
 * Agent Process Types for Async Agent Orchestration
 *
 * Branded AgentId, status enum, process tracking types.
 */
import { v4 as uuidv4 } from 'uuid';
import type { AgentTurnTelemetry } from './agent-turn-usage.types';
import type { FlatStreamEventUnion } from './execution';
import type { PlanWindowKind, QuotaOwnerRef } from './plan-limit.types';
import type {
  ProviderAccountBinding,
  ProviderAccountSelection,
} from './provider-account.types';
import type {
  OutcomeDecisionSnapshot,
  OutcomeEffortSource,
  OutcomeModelSource,
  OutcomeRoutingSource,
  OutcomeTaskKind,
} from './lane-outcome.types';
import type {
  EffortDisposition,
  LaneReportedSession,
  ValueProvenance,
} from './lane-native-values.types';
import type { AgentMessagingCapability } from './agent-messaging.types';

/**
 * Branded AgentId type - prevents mixing with other string IDs
 * Pattern: libs/shared/src/lib/types/branded.types.ts:15
 */
export type AgentId = string & { readonly __brand: 'AgentId' };

/**
 * AgentId smart constructors with validation
 * Pattern: libs/shared/src/lib/types/branded.types.ts:34-66
 */
export const AgentId = {
  create(): AgentId {
    return uuidv4() as AgentId;
  },
  validate(id: string): id is AgentId {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      id,
    );
  },
  from(id: string): AgentId {
    if (!AgentId.validate(id)) {
      throw new TypeError(`Invalid AgentId format: ${id}`);
    }
    return id as AgentId;
  },
  /**
   * Safely convert string to AgentId, returns null if invalid
   */
  safeParse(id: string): AgentId | null {
    return AgentId.validate(id) ? (id as AgentId) : null;
  },
};

/**
 * `starting`: the lane has an agent ID and a concurrency slot, but no running
 * handle yet. It is a live (non-terminal) status, like `running`.
 */
export type AgentStatus =
  'starting' | 'running' | 'completed' | 'failed' | 'timeout' | 'stopped';

/** A lane holding a concurrency slot, whether its process handle exists yet or not. */
export function isLiveAgentStatus(status: AgentStatus): boolean {
  return status === 'starting' || status === 'running';
}

/**
 * Why an agent run failed or was stopped, beyond its `AgentStatus`.
 *
 * THE single failure/stop-kind union for agent runs. A new reason (a budget,
 * repeat or blocked-model stop) joins here as a new member; never declare a
 * parallel `stopReason`. `'quota'` means the run hit a provider plan limit
 * and maps one-to-one to TASK_2026_535 `failure_kind: quota`; the run's
 * `status` stays `failed`.
 */
export type AgentFailureKind = 'quota';

/**
 * Every CLI backed by a first-party adapter that spawns a real binary.
 *
 * SINGLE SOURCE OF TRUTH. `CliType` is derived from it, and so is every
 * surface that has to enumerate spawnable CLIs — the MCP `ptah_agent_spawn`
 * schema (`tool-description.builder.ts`), the stdio dispatcher's zod enum
 * (`agent-tool.dispatcher.ts`), and default-CLI selection
 * (`AgentSpawnEnvironment.preferredCli`). Adding an adapter means adding one
 * literal HERE; the other surfaces follow automatically. Order is the
 * auto-detect fallback order, so a new member is appended, never inserted.
 *
 * `claude` is the native Claude Agent SDK lane (system Claude, optionally on a
 * named account). `ptah-cli` is deliberately NOT a member: those agents are
 * user-configured Anthropic-compatible providers selected by `ptahCliId`, not
 * a system lane.
 */
export const SYSTEM_CLI_TYPES = [
  'codex',
  'copilot',
  'cursor',
  'antigravity',
  'opencode',
  'pi',
  'grok',
  'kimi',
  'claude',
  'codex-api',
] as const;

export type SystemCliType = (typeof SYSTEM_CLI_TYPES)[number];

export type CliType = SystemCliType | 'ptah-cli';

/**
 * The vendor of an ACP profile. A custom ACP agent is a chat provider and not
 * a lane, so it is not a {@link CliType}.
 */
export type AcpVendorId = CliType | 'custom-acp';

/**
 * A workspace role an agent can be spawned as, resolved from `.claude/agents/<name>.md`.
 *
 * `body` has the frontmatter stripped and is otherwise untransformed; adapters
 * apply their own CLI rewrite before delivery.
 */
export interface AgentRoleDefinition {
  readonly name: string;
  readonly description?: string;
  readonly body: string;
  /** Absolute path of the role file the definition was read from. */
  readonly sourcePath: string;
  /** UTF-8 byte length of `body`. */
  readonly bytes: number;
}

/**
 * How a role reached the agent.
 *
 * - `preamble` — the role body was injected into the agent's instructions.
 * - `native` — the CLI selected the role through its own agent mechanism.
 */
export type AgentRoleDelivery = 'preamble' | 'native';

/**
 * The adapter channel that carries a role to the agent.
 *
 * `agent-selection` is reserved for native role selection and is not used by
 * preamble delivery.
 */
export type AgentRoleChannel =
  | 'task-prompt'
  | 'developer-instructions'
  | 'system-prompt'
  | 'agent-selection';

export type LanePermissionMode = 'plan' | 'ask' | 'auto-edit' | 'yolo';
export type LaneNetworkMode = 'allow' | 'deny';
export type LaneSupportState = 'supported' | 'unsupported';

export interface LaneCapabilitySupport {
  readonly state: LaneSupportState;
  /** Required for unsupported. Never infer support from this text. */
  readonly reason?: string;
}

export interface LanePermissionCapability extends LaneCapabilitySupport {
  /** Diagnostic native name, for example "workspace-write". */
  readonly nativeMode?: string;
  /** Network modes valid with this permission mode. */
  readonly networkModes: readonly LaneNetworkMode[];
}

export interface LaneLimitReaderCapability {
  readonly state: 'available' | 'no-reliable-source';
  /** Present only for an implemented reader. */
  readonly source?: string;
  readonly reason?: string;
}

export interface CliAdapterManifest {
  readonly messaging: {
    readonly steer: LaneCapabilitySupport;
    readonly interrupt: LaneCapabilitySupport;
    readonly continuation: LaneCapabilitySupport;
    readonly resume: LaneCapabilitySupport;
  };
  readonly roleChannel: AgentRoleChannel;
  readonly permissionModes: Readonly<
    Partial<Record<LanePermissionMode, LanePermissionCapability>>
  >;
  readonly networkModes: Readonly<
    Record<LaneNetworkMode, LaneCapabilitySupport>
  >;
  readonly limitReader: LaneLimitReaderCapability;
  readonly mcp: LaneCapabilitySupport;
  /** Per-turn input the lane accepts from the composer. Absent: not declared. */
  readonly turnInput?: LaneTurnInputCapabilities;
  /** When the lane reports token usage. Absent: not declared. */
  readonly usage?: LaneUsageCapability;
  /** Which lane prompts reach the host as approval or question cards. Absent: not declared. */
  readonly prompts?: LanePromptCapabilities;
}

/** Support for a per-turn setting (model or reasoning effort). */
export interface LaneTurnSettingSupport extends LaneCapabilitySupport {
  /** `next-spawn`: the value takes effect only when the lane process restarts. */
  readonly appliesAt?: 'next-turn' | 'next-spawn';
}

/** Support for inline images on a turn. */
export interface LaneImageInputSupport extends LaneCapabilitySupport {
  /** True when images may also ride on a steer, not only on a full turn. */
  readonly onSteer?: boolean;
  /**
   * True when a stopped lane's cold resume carries the images into its first
   * resumed turn. Absent: a stopped lane refuses images ("need a running lane").
   */
  readonly onResume?: boolean;
}

/** Support for attached workspace files on a turn. */
export interface LaneFileInputSupport extends LaneCapabilitySupport {
  /** `reference`: native file reference; `path-text`: paths are written into the message. */
  readonly delivery?: 'reference' | 'path-text';
}

/** Support for provider slash commands sent as a turn. */
export interface LaneCommandInputSupport extends LaneCapabilitySupport {
  /** Command names the host hides and refuses (permission-policy commands). */
  readonly blocked?: readonly string[];
}

/** Per-turn input a lane accepts. */
export interface LaneTurnInputCapabilities {
  readonly model: LaneTurnSettingSupport;
  readonly effort: LaneTurnSettingSupport;
  readonly images: LaneImageInputSupport;
  readonly files: LaneFileInputSupport;
  readonly commands: LaneCommandInputSupport;
  readonly skills: LaneCapabilitySupport;
}

/** When a lane reports token usage: during the turn or only once it ends. */
export interface LaneUsageCapability {
  readonly timing: 'live' | 'turn-end';
  readonly reason?: string;
}

/** Lane prompts the host can show and answer. */
export interface LanePromptCapabilities {
  readonly approvals: LaneCapabilitySupport;
  readonly questions: LaneCapabilitySupport;
}

/** The approval mode the lane actually runs with, as far as the host knows. */
export interface LaneEffectiveApproval {
  readonly mode: LanePermissionMode | 'unknown';
  /** Why the mode is what it is, in words the UI can show. */
  readonly reason: string;
}

export interface EffectiveLaneCapabilities {
  readonly agentId: AgentId;
  readonly resolvedAt: number;
  readonly source: 'live-handle' | 'restored-record';
  readonly messaging: CliAdapterManifest['messaging'];
  readonly mcp: LaneCapabilitySupport;
  /**
   * Resolved per-turn input. Optional in the type so producers compile before the
   * resolver fills it; a consumer treats absence as "not reported yet".
   */
  readonly turnInput?: LaneTurnInputCapabilities;
  /** Resolved usage timing; absence means not reported yet. */
  readonly usage?: LaneUsageCapability;
  /** Resolved prompt support; absence means not reported yet. */
  readonly prompts?: LanePromptCapabilities;
  /** Approval mode the lane runs with; absence means not reported yet. */
  readonly effectiveApproval?: LaneEffectiveApproval;
}

export interface EffectiveLanePolicy {
  /** Omitted means the adapter's pre-existing default. */
  readonly permission?: LanePermissionMode;
  readonly network?: LaneNetworkMode;
  readonly nativeDescription?: string;
  readonly permissionSource?: 'spawn' | 'saved' | 'built-in' | 'parent-plan';
  readonly networkSource?: 'spawn' | 'saved' | 'built-in' | 'parent-plan';
}

export interface LaneSpawnPolicyRefusal {
  readonly code:
    | 'UNSUPPORTED_LANE_POLICY'
    | 'PARENT_FULL_AUTO_REFUSES_PROMPT'
    | 'MODEL_BELOW_EFFORT_FLOOR';
  readonly field: 'permission' | 'network' | 'combination' | 'model';
  readonly cli: CliType | 'ptah-cli';
  readonly requested: EffectiveLanePolicy;
  readonly reason: string;
}

/** Authenticated external MCP caller identity, separate from a Ptah session. */
export interface ExternalOwnerKey {
  readonly transport: 'http' | 'stdio';
  readonly principal: string;
  readonly exclusive: boolean;
}

export interface AgentProcessInfo {
  /** Admission is waiting for enough free memory. */
  waitingForMemory?: boolean;
  /** CLI is a placeholder until detection resolves. */
  readonly cliDetectionPending?: boolean;
  /** Ptah MCP attachment warning, when the lane could not use its report tool. */
  mcpAttachmentWarning?: string;
  mcpAttachment?: 'attached' | 'not-attached' | 'not-configured';
  readonly agentId: AgentId;
  readonly cli: CliType;
  readonly task: string;
  readonly workingDirectory: string;
  /** Canonical workspace identity captured from the spawning caller at spawn. */
  readonly workspaceKey?: string;
  readonly taskFolder?: string;
  status: AgentStatus;
  readonly startedAt: string; // ISO timestamp
  /** Monotone turn number for same-record continuation. Absent in older payloads. */
  turnSeq?: number;
  /** ISO timestamp when agent finished (completed/failed/stopped/timeout). Used to freeze timer display. */
  completedAt?: string;
  /** ISO timestamp after which output was lost during a host restart. */
  outputLostAfter?: string;
  /** ISO timestamp of the latest lane output or terminal event. */
  lastActivityAt?: string;
  exitCode?: number;
  readonly pid?: number;
  /** CLI-native session ID from the init event. Enables session resume. */
  readonly cliSessionId?: string;
  /** CLI session IDs abandoned earlier in this same agent run. */
  readonly replacesCliSessionIds?: readonly string[];
  /** Parent Ptah Claude SDK session that spawned this CLI agent via ptah_agent_spawn.
   *  Mutable: initially set to tab ID, then resolved to real SDK UUID. */
  parentSessionId?: string;
  /** The lane was started by a child session below yolo. A resume keeps the limit. */
  readonly limitedByChild?: boolean;
  /** The lane was started by a child session at yolo. A resume after a restart keeps no limit. */
  readonly unrestrictedByChild?: boolean;
  /** Human-readable display name for the CLI agent (e.g., 'Codex', 'Copilot SDK'). */
  readonly displayName?: string;
  /** Model identifier used by the CLI agent (e.g., 'gpt-4o'). */
  readonly model?: string;
  /** Reasoning effort requested for this lane's turns, when one was set. */
  reasoningEffort?: string;
  /** Model the provider reported it actually used on the latest turn. */
  observedModel?: string;
  readonly modelSource?: OutcomeModelSource;
  readonly spawnEffort?: {
    readonly requested: string | null;
    readonly sent: string | null;
    readonly source: OutcomeEffortSource;
    readonly provenance: ValueProvenance;
    readonly disposition: EffortDisposition;
  };
  /** Latest native session values (2.12.3). Absent: the handle reports none. */
  reportedSession?: LaneReportedSession;
  /** Native session evidence, separate from per-turn usage and billing. */
  sessionUsageEvidence?: LaneSessionUsageEvidence;
  readonly routeFacts?: RouteSpawnFacts;
  /** Display name of the Ptah CLI agent (only set when cli === 'ptah-cli') */
  readonly ptahCliName?: string;
  /** Ptah CLI agent registry ID (only set when cli === 'ptah-cli'). Needed for resume. */
  readonly ptahCliId?: string;
  /** Provider configured for this Ptah CLI lane at spawn; stable even before quota owner discovery. */
  readonly providerId?: string;
  /** Native agy connection bound at spawn and retained for resume. */
  readonly nativeConnectionId?: GeminiConnectionId;
  /** When set, this agent is a resumed version of the given previous agent.
   *  Frontend uses this to replace the old card instead of creating a new one. */
  readonly resumedFromAgentId?: string;
  /** Whether the agent's handle can continue the same conversation with a follow-up. */
  readonly supportsContinuation?: boolean;
  /** Adapter-declared capabilities available before session setup. */
  readonly potentialCapabilities?: CliAdapterManifest;
  /** Live capabilities resolved after session setup. */
  readonly effectiveCapabilities?: EffectiveLaneCapabilities;
  /** Spawn policy requested for this lane; omitted fields use adapter defaults. */
  readonly effectivePolicy?: EffectiveLanePolicy;
  /** Permission and network explicitly supplied on the spawn call. */
  readonly requestedPolicy?: Pick<
    EffectiveLanePolicy,
    'permission' | 'network'
  >;
  /** Workspace role name the agent was spawned as. */
  readonly role?: string;
  /** How the role was delivered (only set when `role` is set). */
  readonly roleDelivery?: AgentRoleDelivery;
  /** Adapter channel that carried the role (only set when `role` is set). */
  readonly roleChannel?: AgentRoleChannel;
  /**
   * Deliverable paths the spawner declared for this lane, as given on the
   * spawn request. Kept on the record because the completion signal is built
   * after the process is gone and the request object is not reachable there.
   */
  readonly deliverables?: readonly string[];
  /** Set when the run failed for a classified reason (see `AgentFailureKind`). */
  failureKind?: AgentFailureKind;
  /**
   * Quota owner this run used, recorded at spawn or when it first becomes
   * known. May move from an `unknown` identity kind to a known one, or from a
   * `cli-store` owner to an `account` owner for the same provider; it is never
   * overwritten otherwise.
   */
  quotaOwner?: QuotaOwnerRef;
  /** Backend-resolved model scope for plan-limit windows; null when unknown. */
  readonly modelScope?: string | null;
  /**
   * The input size of the lane's most recent model request, as far as it is
   * known (TASK_2026_597, R9.1). The resume gate reads it to decide between
   * resuming this lane and starting a fresh one. `source` says how the figure
   * was obtained: `rollout` (read from the Codex rollout file), `stream` (a
   * per-request figure the adapter reported) or `estimate` (anything coarser,
   * such as a per-turn total).
   */
  readonly lastRequestContext?: LaneRequestContext;
  /**
   * The task the lane chain began with, set only on a lane the resume gate
   * started fresh in place of a resume (TASK_2026_597). `task` on such a
   * record is the follow-up message; this keeps the first task so a later
   * fresh handoff from this lane still carries it.
   */
  readonly originalTask?: string;
  /**
   * Why the lane ended: a budget stop, a classified provider
   * limit/auth error, or a host restart that interrupted a running lane.
   * Unset for ordinary completion and caller stops.
   */
  stopReason?: LaneStopReason;
  /** Durable completed-turn counters used by the CLI budget resume gate. */
  readonly agentBudget?: AgentBudgetRecord;
  readonly notice?: AgentActionNotice;
  /** Known provider reset time, in Unix milliseconds, for a usage-limit exit. */
  stopResetAt?: number;
  /**
   * The limit window the usage-limit exit named (five-hour, weekly, ...), parsed from the
   * provider's error text. Set only when `stopReason === 'usage-limit'` and the classifier
   * named a window; absent for every other provider and for an unparsed error.
   */
  stopWindowKind?: PlanWindowKind;
  /**
   * Where `stopResetAt` came from, set only when `stopReason === 'usage-limit'`:
   * `'error-derived'` when the provider's error text or structured payload named the reset
   * directly; `'ledger'` when it fell back to a plan-limit ledger snapshot (cooldown, owner
   * evidence, or an exhausted window). Only an `'error-derived'` reset may override a
   * confirmed-room or near-limit engine verdict (TASK_2026_2408).
   */
  stopResetSource?: LaneStopResetSource;
  /**
   * Task kind this lane was routed for (TASK_2026_646, Req 5.2, SC-6).
   * Copied from the spawn request; the outcome record keeps `null` when the
   * spawn did not name one.
   */
  readonly taskKind?: OutcomeTaskKind;
  /**
   * What routed this lane (TASK_2026_646, SC-6): `model` (a model was
   * pinned), `ranking` (the router chose it) or `pin` (the lane itself was
   * pinned). Absent means the run was not routed, recorded as `not-routed`
   * on the outcome record.
   */
  readonly routingSource?: Exclude<OutcomeRoutingSource, 'not-routed'>;
  /**
   * Set when the spawn carried a phase with a non-empty denial list.
   * `filtered` means this executor applied that list to its built-in tools.
   */
  readonly toolProfileAdapter?: import('./phase-contract.types').ToolProfileAdapterResultV1;
  /** Phase assigned when this lane was spawned. */
  readonly phaseKind?: import('./phase-contract.types').PhaseKind;
  /**
   * Latest Ptah ask or pause notice for a live lane (TASK_2026_2297, P4). A paused lane stays
   * alive; absent means no Ptah threshold is active.
   */
  actionNotice?: AgentActionNotice;
}

const AGENT_BUDGET_STOP_REASONS = [
  'budget',
  'telemetry-unavailable',
  'duration',
] as const;
/**
 * Why the host ended a lane (TASK_2026_597, R9.4):
 * `repeat-call` — legacy: written only by builds before TASK_2026_2423, whose
 * removed repeat-call guard stopped a lane that repeated one identical tool
 * call. Kept so persisted records from those builds still parse. `usage-limit`,
 * `auth` and `session-mismatch` classify a provider exit. `host-restart` —
 * a persisted `running` lane that an earlier host run left behind; restore
 * (or the durable normalization of the session metadata) stamps it so a
 * resume can continue the CLI session.
 */
export const LANE_STOP_REASONS = [
  'repeat-call',
  'usage-limit',
  'auth',
  'session-mismatch',
  'host-restart',
  ...AGENT_BUDGET_STOP_REASONS,
] as const;
export type LaneStopReason = (typeof LANE_STOP_REASONS)[number];
/**
 * Provenance of a usage-limit stop's `stopResetAt` (TASK_2026_2408): `'error-derived'` when
 * parsed from the provider's own error text or structured payload, `'ledger'` when it fell back
 * to a plan-limit ledger snapshot. Only `'error-derived'` resets may override a confirmed-room or
 * near-limit engine verdict.
 */
export type LaneStopResetSource = 'error-derived' | 'ledger';
export interface AgentBudgetRecord {
  readonly weightedTokens: number;
  readonly rawTokens: number;
  readonly largestTurnTokens?: number;
  readonly unavailableTurns?: number;
  readonly turnIds: readonly string[];
  readonly turnCount?: number;
  readonly startedAtMs: number;
  readonly stopWeightedTokens?: number;
  readonly maxDurationMin?: number;
}
/** True for a budget-owned stop, including unavailable turn telemetry. */
export function isAgentBudgetStopReason(
  reason: LaneStopReason | undefined,
): boolean {
  return (
    reason !== undefined &&
    AGENT_BUDGET_STOP_REASONS.some((value) => value === reason)
  );
}

/**
 * What the resume gate did with a `resumeSessionId` spawn (TASK_2026_597):
 * `resumed` — the session was continued; `fresh` — a new lane was started
 * with a handoff brief instead, so the CLI does not have the old context.
 */
export interface AgentResumeOutcome {
  readonly decision: 'resumed' | 'fresh';
  /** Why, in words a caller can show as is. */
  readonly reason: string;
  /** False when this host holds no record of the session: a fresh brief then has no original task, final text or changed files. */
  readonly sessionKnown: boolean;
}

/** Where a {@link LaneRequestContext} figure came from. */
export type LaneRequestContextSource = 'rollout' | 'stream' | 'estimate';

/** Input tokens of a lane's last model request, with its source. */
export interface LaneRequestContext {
  readonly tokens: number;
  readonly source: LaneRequestContextSource;
}

export interface RouteCalibration {
  readonly taskType: import('./task-spec.types').TaskType | null;
  readonly depth: 'Full' | 'Partial' | 'Minimal' | null;
  readonly proposalTaskType: string | null;
  readonly proposalDepth: string | null;
  readonly proposalConfidence: number | null;
}

export interface RouteSpawnFacts {
  readonly decisionSnapshot?: OutcomeDecisionSnapshot | null;
  readonly routeId: string;
  readonly phaseId: string;
  readonly laneId: string;
  readonly model: string;
  readonly effort: string;
  readonly routedEffort?: string;
  /** A lane-default route must not restore this model from workspace settings. */
  readonly belowFloorModel?: string;
  readonly source: Exclude<OutcomeRoutingSource, 'not-routed'>;
  readonly decisionModel: string | null;
  readonly proposalConfidence: number | null;
  readonly calibration?: RouteCalibration | null;
  /** Set only for `source === 'pin'`. `null` when the policy never checked. */
  readonly userVerifiedPin?: boolean | null;
}

export type SpawnRoutingPolicy = 'off' | 'advise' | 'enforce';

export interface SpawnRoutingAlternative {
  readonly laneId: string;
  readonly total: number | null;
  readonly model?: string;
  readonly effort?: string;
}

export interface SpawnRoutingBypass {
  readonly policy: Exclude<SpawnRoutingPolicy, 'off'>;
  readonly pinnedLane: string;
  readonly ranking: 'ranked' | 'unavailable';
  readonly pinHeld: boolean;
  readonly reason: 'at-limit' | 'ranked-lower' | 'ineligible' | null;
  readonly pinReason: string | null;
  readonly alternative: SpawnRoutingAlternative | null;
}

/**
 * Structured warning emitted when an expired route reference is re-ranked
 * against live session phase context rather than throwing (PR4 A3).
 */
export interface RouteFallbackWarning {
  readonly code: 'route-reranked';
  readonly lane: string;
  readonly alternative: null;
}

/**
 * A structured spawn warning (TASK_2026_2404 R21.2; TASK_2026_2517 PR4 A3).
 * - `pinned-at-limit`: the pin proceeds although the spawn ranking holds the
 *   pinned lane at its limit; `alternative` is the ranked lane to fall back to.
 * - `route-reranked`: an expired route reference was re-ranked once against
 *   the caller's live phase context.
 */
export type SpawnRoutingWarning =
  | {
      readonly code: 'pin-not-user-named';
      readonly ignoredLane: string;
      readonly startedLane: string;
    }
  | {
      readonly code: 'pinned-at-limit';
      readonly lane: string;
      readonly alternative: SpawnRoutingAlternative | null;
    }
  | RouteFallbackWarning;

export interface SpawnRoutingSummary {
  readonly facts: RouteSpawnFacts;
  readonly alternative: SpawnRoutingAlternative | null;
}

export interface SpawnAgentRequest {
  /** Route the coordinator spawns from. Caller-set. Unknown ids are ignored. */
  readonly route?: { readonly routeId: string; readonly phaseId: string };
  /** Resolved by the MCP entry from `route`. NOT set by callers. */
  readonly routeFacts?: RouteSpawnFacts;
  /** Validated phase handoff for lane delivery. */
  readonly phase?: import('./phase-contract.types').PhaseDispatchV1;
  /** Host-resolved skills, including standalone skills without a phase. */
  readonly skills?: readonly import('./phase-contract.types').PhaseSkillV1[];
  /** Task description for the CLI agent */
  readonly task: string;
  /** Which CLI to use (auto-detected if omitted) */
  readonly cli?: CliType;
  /** Standalone agy defaults to antigravity-cli. Only gemini-api selects a key. */
  readonly nativeConnectionId?: GeminiConnectionId;
  /** Working directory (defaults to workspace root) */
  readonly workingDirectory?: string;
  /**
   * Host-internal. Ledger usage rows of this lane are keyed here instead of `workingDirectory`.
   * Not in any MCP or RPC parameter schema; the `execute_code` spawn and `resumeRequest` drop it.
   */
  readonly usageWorkspaceRoot?: string;
  /** Omit the host MCP attachment for isolated, ephemeral work such as review attempts. */
  readonly attachMcp?: boolean;
  /**
   * Inactivity window in milliseconds — how long the agent may produce NO
   * output before it is treated as hung (default: 3600000 = 1hr). The window is
   * re-armed by every output flush, so a working agent never hits it. `0`
   * disables the watchdog. There is no maximum.
   */
  readonly timeout?: number;
  /** Files the agent should focus on */
  readonly files?: string[];
  /**
   * Host-internal: images that ride on the first turn of a cold lane resume
   * (a stopped lane whose manifest sets `turnInput.images.onResume`). Never
   * logged or persisted; spawn tools do not accept it.
   */
  readonly turnImages?: readonly import('./rpc/rpc-chat.types').InlineImageAttachment[];
  /** Task-tracking folder for shared workspace */
  readonly taskFolder?: string;
  /**
   * The files this lane MUST write before it exits. A relative entry is
   * resolved against `taskFolder` when one is given, otherwise against
   * `workingDirectory`.
   *
   * Two things depend on it, and both are the point of declaring it:
   * the lane is told to write exactly these paths (the prompt contract), and
   * {@link LaneCompletionSignal} reports whether each one exists once the lane
   * is gone. Without it a completion signal can only say the process exited,
   * which is the failure mode TASK_2026_515 was filed for.
   */
  readonly deliverables?: readonly string[];
  /** Model identifier for CLI agents (e.g., 'claude-sonnet-4.6'). Passed as --model flag. */
  readonly model?: string;
  /**
   * Reasoning effort for this lane (TASK_2026_597, R2.3 step 1). Wins over the
   * per-CLI setting and the in-chat effort. A value the CLI does not accept is
   * ignored and the next step applies.
   */
  readonly effort?: string;
  /** Resume a previous CLI session by its CLI-native session ID */
  readonly resumeSessionId?: string;
  /** Original effective policy snapshot supplied by an internal lane resumer. */
  readonly resumePolicy?: EffectiveLanePolicy;
  /** Parent Ptah Claude SDK session ID. Injected by MCP server, NOT set by callers. */
  readonly parentSessionId?: string;
  readonly externalOwner?: ExternalOwnerKey;
  /** Parent chat level captured by the MCP entry, never supplied by a lane caller. */
  readonly parentLevel?: LanePermissionMode;
  /**
   * True when the caller is a child session below yolo. Set by the MCP entry,
   * never by a lane caller. The lane then gets no more Ptah tools than its child.
   */
  readonly limitedByChild?: boolean;
  /**
   * True when the caller is a child session at yolo. Set by the MCP entry,
   * never by a lane caller. It records that the lane has no limit.
   */
  readonly unrestrictedByChild?: boolean;
  /** Project-specific guidance (enhanced prompts). Injected by MCP server, NOT set by callers. */
  readonly projectGuidance?: string;
  /** Absolute paths to enabled plugin directories.
   *  Each directory contains skills/ subdirectory with SKILL.md files.
   *  Injected by MCP server, NOT set by callers. */
  readonly pluginPaths?: string[];
  /** Ptah CLI agent ID from PtahCliRegistry. When set, spawns via Ptah CLI agent instead of CLI. */
  readonly ptahCliId?: string;
  /** Model tier for Ptah CLI agents and system Claude lanes.
   * Ptah CLI maps the tier through provider settings and defaults to sonnet.
   * System Claude uses the tier as an SDK model alias when model is omitted.
   * Other system CLIs ignore it. */
  readonly modelTier?: 'opus' | 'sonnet' | 'haiku';
  /** When set, this agent is resuming a previous agent. Frontend replaces the old card in-place. */
  readonly resumedFromAgentId?: string;
  /** Workspace role name from `.claude/agents/<name>.md` the agent should act as. */
  readonly role?: string;
  /** Resolved definition of `role`. Injected by MCP server, NOT set by callers. */
  readonly roleDefinition?: AgentRoleDefinition;
  /**
   * Task kind this lane is spawned for (TASK_2026_646, Req 5.2, SC-6).
   * Copied onto the tracked process info and from there onto the lane's
   * outcome record. Absent when the spawn did not name one.
   */
  readonly taskKind?: OutcomeTaskKind;
  /**
   * What routed this lane: `model` (a model was pinned), `ranking` (the
   * router chose it) or `pin` (the lane itself was pinned)
   * (TASK_2026_646, SC-6). Never forwarded to the CLI; the outcome record
   * keeps `not-routed` when absent.
   */
  readonly routingSource?: Exclude<OutcomeRoutingSource, 'not-routed'>;
  /**
   * Account route a caller asked for (TASK_2026_712). Only a `claude` system
   * lane takes one, and every entry point refuses a named selection before
   * spawn while named lane admission is release-held (D7), so the value that
   * arrives here is `omitted` or `ambient`: the route a lane takes with no
   * selection. Absent means the caller sent none.
   */
  readonly accountSelection?: ProviderAccountSelection;
  /** Per-spawn native permission mode. Omit to preserve the adapter default. */
  readonly permission?: LanePermissionMode;
  /** Per-spawn network policy. `deny` requires native enforcement. */
  readonly network?: LaneNetworkMode;
}

export interface AgentOutput {
  readonly agentId: AgentId;
  readonly stdout: string;
  readonly stderr: string;
  /** Lines in the returned stdout + stderr, including final partial lines */
  readonly lineCount: number;
  /** Lines in parsed stdout + stderr before applying the read window */
  readonly totalLines: number;
  /** Parsed lines excluded by the read window (totalLines minus lineCount) */
  readonly omittedLines: number;
  /** Parsed stdout lines before windowing (each stream is windowed on its own) */
  readonly stdoutTotalLines: number;
  /** Parsed stderr lines before windowing */
  readonly stderrTotalLines: number;
  /** Whether output was truncated due to buffer limit */
  readonly truncated: boolean;
}

export interface SpawnAgentResult {
  readonly routing?: SpawnRoutingSummary;
  readonly routingBypass?: SpawnRoutingBypass;
  readonly routingWarnings?: readonly SpawnRoutingWarning[];
  readonly waitingForMemory?: boolean;
  /** CLI is a placeholder until detection resolves. */
  readonly cliDetectionPending?: boolean;
  /** Resolved skill text was included in the spawn prompt. */
  readonly skillDelivery?: 'inline';
  readonly agentId: AgentId;
  readonly cli: CliType;
  readonly status: AgentStatus;
  readonly startedAt: string;
  readonly effectivePolicy?: EffectiveLanePolicy;
  readonly requestedPolicy?: Pick<
    EffectiveLanePolicy,
    'permission' | 'network'
  >;
  /** CLI-native session ID captured from init event. Null if not yet available. */
  readonly cliSessionId?: string;
  /** Display name of the Ptah CLI agent (only set when cli === 'ptah-cli') */
  readonly ptahCliName?: string;
  /** Ptah CLI agent registry ID (only set when cli === 'ptah-cli'). Needed for resume. */
  readonly ptahCliId?: string;
  /** Workspace role name the agent was spawned as. */
  readonly role?: string;
  /** How the role was delivered (only set when `role` is set). */
  readonly roleDelivery?: AgentRoleDelivery;
  /** Adapter channel that carried the role (only set when `role` is set). */
  readonly roleChannel?: AgentRoleChannel;
  /** Set only on a spawn that asked to resume a session: whether it was resumed or started fresh, and why. */
  readonly resumeDecision?: AgentResumeOutcome;
  /** Same field as {@link AgentProcessInfo.toolProfileAdapter}, on the spawn return. */
  readonly toolProfileAdapter?: import('./phase-contract.types').ToolProfileAdapterResultV1;
}

export * from './agent-messaging.types';

export interface CliDetectionResult {
  readonly cli: CliType;
  readonly installed: boolean;
  readonly path?: string;
  readonly version?: string;
  readonly codexSource?: 'installed' | 'bundled';
  readonly codexReason?: string;
  /**
   * The probe could not finish (an older probe's child is still alive), so
   * `installed: false` means "unknown", not "absent".
   */
  readonly probeIncomplete?: boolean;
  /** Best messaging mechanism this CLI offers for a message sent to a live agent. */
  readonly messagingMode: AgentMessagingCapability;
  /** Ptah CLI agent registry ID (only set when cli === 'ptah-cli') */
  readonly ptahCliId?: string;
  /** Display name of the Ptah CLI agent (only set when cli === 'ptah-cli') */
  readonly ptahCliName?: string;
  /** Provider name (e.g., 'OpenRouter', 'Z.AI') — only set when cli === 'ptah-cli' */
  readonly providerName?: string;
  /** Provider ID (e.g., 'openrouter', 'z-ai') — only set when cli === 'ptah-cli' */
  readonly providerId?: string;
  /** Native agy connection bound at spawn and retained for resume. */
  readonly nativeConnectionId?: GeminiConnectionId;
  /**
   * Lane family of this row (`laneFamilyOf` over cli / ptahCliId /
   * providerId), the key the outcome pipeline groups and reports this lane
   * under (TASK_2026_646, SC-5). Computed by the row builder, so rows it did
   * not fill in carry no family.
   */
  readonly family?: string;
  /** User's preferred rank (1 = highest). 0 or absent means unranked. Set by ptah_agent_list. */
  readonly preferredRank?: number;
  /**
   * True when the user put this CLI in `agentOrchestration.disabledClis`.
   *
   * A disabled CLI is a HARD disable: it is skipped by default selection AND
   * an explicit `ptah_agent_spawn { cli }` for it is rejected. It is still
   * reported by `ptah_agent_list` (rather than omitted) so the restriction is
   * discoverable before a spawn fails. Never set for `ptah-cli` agents — those
   * are switched off with their own `enabled: false` registry field.
   */
  readonly disabled?: boolean;
  /** How a role given to this CLI is delivered. */
  readonly roleDelivery?: AgentRoleDelivery;
  /** Adapter channel this CLI uses to carry a role. */
  readonly roleChannel?: AgentRoleChannel;
  /** Full adapter-declared lane capabilities for management and spawn preview. */
  readonly manifest?: CliAdapterManifest;
}

/**
 * Discriminator for structured CLI output segments.
 * Emitted by SDK-based adapters (Codex) that have access
 * to structured event data. Copilot (raw text) falls back to regex parsing.
 */
export type CliOutputSegmentType =
  | 'text'
  | 'thinking'
  | 'tool-call'
  | 'tool-result'
  | 'tool-result-error'
  | 'error'
  | 'info'
  | 'command'
  | 'file-change'
  /**
   * Host echo of a message the user sent to the lane: the body only, never
   * the Ptah header. Not provider output: it carries no usage.
   */
  | 'user';

/**
 * What a usage figure covers: `message` is one provider message; `turn` is
 * the turn total so far; `cumulative` is a running snapshot that restarts
 * each turn (the host takes the delta to the previous snapshot of the same
 * turn and resets at turn end), never a whole-session total. Re-exported by
 * `@ptah-extension/platform-core`.
 */
export type UsageScope = 'message' | 'turn' | 'cumulative';

/** Latest provider evidence for one native session. */
export interface LaneSessionUsageEvidence {
  readonly sessionId?: string;
  readonly processGeneration: number;
  readonly usage: Readonly<
    Pick<
      NonNullable<CliOutputSegment['usage']>,
      | 'model'
      | 'inputTokens'
      | 'outputTokens'
      | 'cacheReadTokens'
      | 'cacheWriteTokens'
      | 'contextTokens'
      | 'costUsd'
    >
  > & {
    readonly contextWindow?: number;
    readonly cost?: { readonly amount: number; readonly currency: string };
  };
}

/**
 * A single structured output segment from a CLI agent.
 * Produced by SDK adapters alongside raw text deltas.
 */
export interface CliOutputSegment {
  readonly type: CliOutputSegmentType;
  readonly content: string;
  readonly turnTelemetry?: AgentTurnTelemetry;
  /** Scope of `usage` on this segment; overrides the lane handle's default scope. */
  readonly usageScope?: UsageScope;
  readonly usage?: {
    readonly model?: string;
    readonly models?: {
      modelId: string;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
    }[];
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    /** Prompt-cache tokens served from an existing cache entry. */
    readonly cacheReadTokens?: number;
    /** Prompt-cache tokens written while serving the request. */
    readonly cacheWriteTokens?: number;
    /** Context size reported by the provider for this request. */
    readonly contextTokens?: number;
    readonly totalTokens?: number;
    readonly costUsd?: number;
    readonly durationMs?: number;
  };
  /** Tool name (for tool-call, tool-result, tool-result-error) */
  readonly toolName?: string;
  /** Summarized tool arguments (for tool-call) */
  readonly toolArgs?: string;
  /** Raw tool input object (for tool-call) — enables structured rendering in UI */
  readonly toolInput?: Record<string, unknown>;
  /** Exit code (for command segments) */
  readonly exitCode?: number;
  /** File change kind: 'added', 'modified', 'deleted' (for file-change) */
  readonly changeKind?: string;
  /** Links a tool-call segment to its corresponding tool-result segment */
  readonly toolCallId?: string;
  /** Provider message the text belongs to; a change starts a new text block. */
  readonly messageId?: string;
  /** Host send time in epoch ms (for `user` segments), to order the echo among stream events. */
  readonly sentAt?: number;
  /**
   * Images the user sent with the message (for `user` segments), for the
   * echo thumbnail. Live deltas only: the persisted output drops them, so a
   * reloaded transcript shows the echo text without its images.
   */
  readonly images?: readonly import('./rpc/rpc-chat.types').InlineImageAttachment[];
  /**
   * A host notice for the lane transcript (on an `info` segment), not
   * provider output: e.g. "Grok ran /context and returned no output." Stream
   * lanes build their transcript from stream events, which carry no notice,
   * so the transcript shows these segments as a status row at `sentAt`.
   */
  readonly hostNotice?: true;
}

export interface AgentOutputDelta {
  readonly agentId: AgentId;
  readonly stdoutDelta: string;
  readonly stderrDelta: string;
  readonly timestamp: number;
  /** Structured output segments from SDK-based adapters (optional — absent for raw CLI adapters) */
  readonly segments?: readonly CliOutputSegment[];
  /** Rich streaming events from Ptah CLI adapter (optional — only ptah-cli uses this) */
  readonly streamEvents?: readonly FlatStreamEventUnion[];
  /**
   * Whether a steer can join the running turn now. Present only on the delta
   * where it changed for a lane whose handle exposes steer (a Claude lane
   * offers steer only while one of its tools runs). The composer refetches
   * `agent:previewMessage` when it sees this field.
   */
  readonly steerAvailable?: boolean;
}

/**
 * Reference to a CLI agent session linked to a parent Ptah session.
 * Stored in SessionMetadata.cliSessions[] for resume capability.
 */
export interface CliSessionReference {
  /** Validated effective permission and network snapshot for cold resume. */
  readonly effectivePolicy?: EffectiveLanePolicy;
  /** Original explicit permission and network request for this lane. */
  readonly requestedPolicy?: Pick<
    EffectiveLanePolicy,
    'permission' | 'network'
  >;
  /** Last observed turn number. Absent in older persisted references. */
  readonly turnSeq?: number;
  /** Immutable run snapshot. Malformed persisted values must refuse resume. */
  readonly accountBinding?: ProviderAccountBinding;
  /** Opaque authoritative registry linkage; canonical paths stay backend-only. */
  readonly accountBindingId?: string;
  /** CLI-native session ID */
  readonly cliSessionId: string;
  /** Earlier CLI session IDs abandoned by this same run; internal restore bookkeeping. */
  readonly replacesCliSessionIds?: readonly string[];
  /** Which CLI produced this session */
  readonly cli: CliType;
  /** Adapter-declared capabilities available before session setup. */
  readonly potentialCapabilities?: CliAdapterManifest;
  /** Canonical workspace identity inherited from the original lane. */
  readonly workspaceKey?: string;
  /** The lane was started by a limited child session; a restored lane keeps the limit. */
  readonly limitedByChild?: boolean;
  /** The lane was started by a child session at yolo; a restored lane keeps no limit. */
  readonly unrestrictedByChild?: boolean;
  /** Model selected for this lane, when known. */
  readonly model?: string;
  /** Lane-default exclusion for cold resume. The workspace supplies the live policy. */
  readonly floorExclusion?: Pick<
    RouteSpawnFacts,
    'routeId' | 'phaseId' | 'source' | 'effort'
  > & {
    readonly belowFloorModel: string;
  };
  /** Ptah's branded AgentId that ran this session */
  readonly agentId: AgentId;
  /** Task description the agent was given */
  readonly task: string;
  /** ISO timestamp when the session started */
  readonly startedAt: string;
  /** ISO timestamp when the CLI run finished. Absent in older sessions. */
  readonly completedAt?: string;
  /** ISO timestamp of the last observed output or event. Absent in older sessions. */
  readonly lastActivityAt?: string;
  /** Final agent status */
  readonly status: AgentStatus;
  /** Why the host stopped this lane, when known. Persisted with an interrupted restore. */
  readonly stopReason?: LaneStopReason;
  readonly agentBudget?: AgentBudgetRecord;
  readonly notice?: AgentActionNotice;
  /** Epoch milliseconds when a usage-limit stop resets, when known. */
  readonly stopResetAt?: number;
  /**
   * ISO time of the running-output checkpoint a host-restart lane's output
   * ends at; later output was lost. Absent when nothing was lost.
   */
  readonly outputLostAfter?: string;
  /**
   * Host process run that wrote a `running` reference; internal restore
   * bookkeeping, never returned by the restore read. A running reference from
   * another run (or with none) is durably normalized as `host-restart`.
   */
  readonly hostRunId?: string;
  /** Persisted raw stdout output (capped at 100KB). Absent in older sessions. */
  readonly stdout?: string;
  /** Persisted structured output segments. Absent in older sessions. */
  readonly segments?: readonly CliOutputSegment[];
  /** Persisted rich streaming events (Ptah CLI only). Absent in older sessions. */
  readonly streamEvents?: readonly FlatStreamEventUnion[];
  /** Ptah CLI agent registry ID (only set when cli === 'ptah-cli'). Needed for resume. */
  readonly ptahCliId?: string;
  /**
   * Display name of the Ptah CLI agent at spawn (only set when cli === 'ptah-cli').
   * Absent in older sessions; a restored card then falls back to the product name.
   */
  readonly ptahCliName?: string;
  /** Provider the Ptah CLI lane ran through (only set when cli === 'ptah-cli'). Absent in older sessions. */
  readonly providerId?: string;
  /** Native agy connection bound at spawn and retained for resume. */
  readonly nativeConnectionId?: GeminiConnectionId;
  /** Real SDK session UUID. Enables the SessionImporterService to cross-reference
   *  JSONL files against known child sessions and skip re-importing them. */
  readonly sdkSessionId?: string;
  /**
   * Quota owner recorded for this run. Absent in older sessions; a missing or
   * malformed value restores as "Unknown owner", never as the current owner.
   */
  readonly quotaOwner?: QuotaOwnerRef;
  /** Backend-resolved model scope for plan-limit windows; null when unknown. */
  readonly modelScope?: string | null;
}

/* ---------------------------------------------------------------------------
 * Lane completion signal (TASK_2026_515)
 *
 * A lane spawned through `ptah_agent_spawn` used to end in silence: the
 * orchestrator either polled `ptah_agent_status` in a loop or waited with no
 * information at all. These types describe the signal the agent process
 * manager pushes into the spawning session when a lane reaches a terminal
 * status.
 *
 * The signal deliberately carries MORE than the process outcome. An exit code
 * of 0 with no deliverable written is the exact failure the task was filed
 * for, so the verdict is derived from the declared deliverables as well as the
 * status.
 * ------------------------------------------------------------------------- */

/** One declared deliverable, as observed on disk after the lane finished. */
export interface LaneDeliverableCheck {
  /** Absolute path the check was made against. */
  readonly path: string;
  readonly exists: boolean;
  /** Size in bytes. Present only when the file exists. */
  readonly bytes?: number;
  /**
   * True when the file was written after the lane started, so an artifact left
   * behind by an earlier run is not read as this lane's work. Absent when the
   * modification time could not be read.
   */
  readonly writtenAfterSpawn?: boolean;
  /**
   * True when a task folder was given and the file was found only under the lane's working
   * directory. Lanes that share a working directory can write each other's files, so nothing ties
   * such a file to this lane: the verdict is never a clean `delivered` and the reader must check it.
   */
  readonly foundOutsideTaskFolder?: boolean;
}

/**
 * What the orchestrator should conclude about the lane.
 *
 * A lane the host stopped (`stopReason` set) is judged like a completed one:
 * by its deliverables.
 *
 * - `delivered` — terminal status `completed` (or a host stop) AND every
 *   declared deliverable exists.
 * - `no-deliverable` — terminal status `completed` (or a host stop) but at
 *   least one declared deliverable is missing or empty. The lane ended without
 *   doing the work it was given.
 * - `unverified` — terminal status `completed` (or a host stop) and nothing
 *   was declared, so there is nothing to check, or every deliverable was
 *   found but one only outside the task folder (`foundOutsideTaskFolder`),
 *   where nothing ties it to this lane. Read the output before you trust it.
 * - `stopped` — the caller (the user's Stop or `ptah_agent_stop`) stopped the
 *   lane: status `stopped` with no host `stopReason`. Not a failure; the work
 *   is unfinished and can be resumed.
 * - `failed` — any other ending: a crash or a timeout.
 */
export type LaneCompletionVerdict =
  'delivered' | 'no-deliverable' | 'unverified' | 'failed' | 'stopped';

/** The payload pushed to the session that spawned the lane. */
export interface LaneCompletionSignal {
  readonly notice?: AgentActionNotice;
  readonly receipt?: AgentDeliveryReceipt;
  /** A budget warning was held after the turn and has not reached the lane. */
  readonly heldBudgetWarning?: boolean;
  readonly mcpAttachmentWarning?: string;
  readonly mcpAttachment?: AgentProcessInfo['mcpAttachment'];
  readonly agentId: string;
  readonly cli: CliType;
  /** The label a person recognizes the lane by. */
  readonly agentLabel: string;
  /** Workspace role the lane ran as, when it was spawned with one. */
  readonly role?: string;
  /** Terminal status. Never `running`. */
  readonly status: AgentStatus;
  readonly exitCode?: number;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly durationMs: number;
  readonly taskFolder?: string;
  /** First line of the task the lane was given, for recognition only. */
  readonly taskHeadline: string;
  readonly deliverables: readonly LaneDeliverableCheck[];
  /**
   * The deliverable paths as the spawn declared them, in the order of `deliverables`. A check
   * reports the resolved path, which can differ between runs of one declared file.
   */
  readonly declaredDeliverables?: readonly string[];
  /**
   * Every place each declared deliverable may live (the task folder and the working directory
   * resolution), parallel to `declaredDeliverables`. It tells two runs of one declared name apart
   * when their folders differ.
   */
  readonly deliverableCandidates?: readonly (readonly string[])[];
  readonly verdict: LaneCompletionVerdict;
  /**
   * How many `ptah_agent_report` bodies this lane delivered before it exited.
   * `0` means the lane never reported, so the only account of its work is its
   * output buffer and whatever it wrote to disk.
   */
  readonly reportsDelivered: number;
  readonly reportAttempts?: number;
  readonly reportsFailed?: number;
  /** CLI-native session id, when the adapter reported one. Enables a resume. */
  readonly cliSessionId?: string;
  /** Why the host stopped the lane. Absent when it ended on its own or the caller stopped it. */
  readonly stopReason?: LaneStopReason;
  /**
   * The latest Ptah action notice the lane received before it ended, as context
   * only: the lane's own ending stays its cause.
   */
  readonly actionNotice?: AgentActionNotice;
  /** Short read hint for work interrupted by an agent budget stop. */
  readonly progressPointer?: string;
  readonly budgetLimit?: string;
  /** Tool calls the lane made in its last task, when the host counted them. */
  readonly toolCalls?: number;
  /** Caller messages a host stop discarded from the lane's queue. Absent when none were. */
  readonly queuedMessagesDropped?: number;
  /**
   * Legacy: for a `repeat-call` stop, how many times the repeated call ran.
   * Written only by builds before TASK_2026_2423.
   */
  readonly repeatedCalls?: number;
}

/** Per-tool call and error counters stored inside {@link ToolCallSummary}. */
export interface ToolCallSummaryToolStats {
  calls: number;
  errors: number;
}

/** Substitutable native call breakdown stored inside {@link ToolCallSummary}. */
export interface ToolCallSummarySubstitutableNative {
  textSearch: number;
  fileRead: number;
  pathListing: number;
  gitRead: number;
}

/**
 * Metadata-only summary of tool calls observed for a CLI lane, updated across
 * every tool-call/result segment even past the 500-segment persistence cap.
 * Keys in `byTool` are normalized safe tool identifiers only (at most 100);
 * unsafe vendor names map to a fixed per-server bucket (`native:other`,
 * `mcp:other`, `ptah:other`). No arguments, results, commands, or paths are
 * stored.
 */
export interface ToolCallSummary {
  totalCalls: number;
  ptahCalls: number;
  nativeCalls: number;
  otherMcpCalls: number;
  discoveryCalls: number;
  ptahErrors: number;
  nativeErrors: number;
  unknownOutcomes: number;
  /**
   * Number of tool calls that started strictly before the first Ptah tool call
   * (in call-issuance order) that later succeeded (`tool-result`), or `null` if
   * no Ptah call succeeded. Result arrival order does not change this count: an
   * earlier Ptah call that errors or never receives a result does not satisfy
   * this boundary, whereas a later-arriving success for an earlier Ptah call
   * lowers the count to that call's issuance ordinal.
   */
  callsBeforeFirstPtahSuccess: number | null;
  substitutableNative: ToolCallSummarySubstitutableNative;
  byTool: Record<string, ToolCallSummaryToolStats>;
  byToolOverflow: number;
}

/** Why a completion signal was not delivered. */
export type LaneCompletionRefusalReason =
  /** The lane was spawned with no parent session recorded. */
  | 'no-parent-recorded'
  /** The parent session is recorded but is no longer live in this host. */
  | 'parent-session-not-active'
  /** No chat runtime is registered in this host. */
  | 'chat-runtime-unavailable'
  /** The chat runtime rejected the injected turn. */
  | 'delivery-failed'
  /** The completion could not be saved; the producer must replay it. */
  | 'storage-unavailable'
  /** A signal for this same terminal transition was already delivered. */
  | 'already-signalled';

export interface LaneCompletionDelivery {
  readonly delivered: boolean;
  /** Present exactly when `delivered` is false. */
  readonly reason?: LaneCompletionRefusalReason;
  /** The session the signal reached. Present only on a delivery. */
  readonly parentSessionId?: string;
  /** The signal that was built, delivered or not. Absent only for a duplicate. */
  readonly signal?: LaneCompletionSignal;
}
