/**
 * Agent Namespace Builder
 *
 * Async agent orchestration via CLI agents. Provides spawn, status, read,
 * message, report, stop, list, waitFor, waitForAgents methods for managing headless CLI
 * agents as background workers. Which agents exist is a runtime fact answered by `list`
 * (`SYSTEM_CLI_TYPES` for the shipped adapters, user config for Ptah CLI
 * providers) — this layer never names a vendor.
 *
 * Pattern: libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/orchestration-namespace.builder.ts
 */

import { formatIgnoredPinWarning } from '../mcp-core/mcp-response-formatter';
import type { AgentNamespace } from '../types';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { desktopApprovalGuard } from '@ptah-extension/vscode-core';
import { resolveWorkspaceSkillPath } from '@ptah-extension/platform-core';
import {
  parsePhaseDispatch,
  type RouteRecordReader,
} from '@ptah-extension/lane-routing';
import {
  AgentSpawnArgsSchema,
  MAX_EFFORT_LENGTH,
  agentSpawnAccountRefusal,
  agentSpawnConnectionRefusal,
} from '../mcp-core/agent-spawn-args.schema';
import {
  getBoundSpawnRoute,
  isSpawnRouteResolved,
  publicSpawnRouting,
  resolveSpawnRoute,
  spawnRouteContext,
  SpawnRouteRefusal,
  type SpawnRouteReader,
  type SpawnRouteResolution,
} from '../mcp-core/spawn-route-resolver';
import {
  auditSpawnRefusal,
  auditSpawnStart,
  laneAttributionSession,
} from '../mcp-core/spawn-bypass-audit';
import {
  AgentSpawnEnvironment,
  type TrustedSpawnRouteFacts,
} from '@ptah-extension/cli-agent-runtime';
import { readProviderAccountSelectionField } from '@ptah-extension/shared/schemas';
import { getExecutionAbortSignal } from '../mcp-core/code-execution.engine';
import {
  agentSpawnTiming,
  type AgentSpawnTiming,
} from '../mcp-core/agent-spawn-dedupe';
import {
  mcpAckCallerAgentId,
  mcpControlActor,
} from './agent-message-control-actor';
import { runLaneUsage } from '../mcp-core/tools/lane-usage.handler';
import { attachLaneEvidence } from './agent-limit-evidence';
import {
  getCallerAgentId,
  getCallerBinding,
  getCallerSessionId,
  getAuthenticatedExternalOwner,
  isMcpRequestInFlight,
} from '../mcp-core/mcp-request-context';
import {
  MAX_AGENT_WAIT_MS,
  AgentMessageError,
  limitedChildLaneRefusal,
  PTAH_CLI_ROLE_DELIVERY,
  renderLaneCompletionContract,
  type AgentProcessManager,
  type AgentReportDelivery,
  type AgentReportInput,
  type CliDetectionService,
  type LaneLimitLookupOptions,
  type LaneLimitLookupService,
  type SdkHandle,
  type SpawnAdmission,
  type VerifiedLaneSender,
} from '@ptah-extension/cli-agent-runtime';
import type {
  AgentMessageOutcome,
  AgentMessageSender,
  AgentRoleDefinition,
  CliAdapterManifest,
  LaneOutcomeReader,
  EffectiveLanePolicy,
  CliDetectionResult,
  ProviderAccountSelection,
  SpawnAgentRequest,
  SpawnAgentResult,
  SpawnRoutingPolicy,
} from '@ptah-extension/shared';
import {
  AgentId,
  FRESHNESS_MS,
  NEAR_LIMIT_PERCENT,
  OUTCOME_ROUTING_SOURCES,
  OUTCOME_TASK_KINDS,
  classifyLaneState,
  laneDeliverablesPlanRefusal,
  laneFamilyOf,
  normalizeWorkspaceRoot,
} from '@ptah-extension/shared';

/**
 * The lane the in-flight call's credential binding proves (Component 15):
 * an `agent` binding the HTTP gate accepted, never the untokened read-only
 * caller whose binding is built from its URL, and never a URL field.
 */
function mcpVerifiedLaneSender(): VerifiedLaneSender | undefined {
  const binding = getCallerBinding();
  if (
    !binding ||
    binding.kind !== 'agent' ||
    binding.capability === 'read-only'
  )
    return undefined;
  if (binding.agentId === undefined || !AgentId.validate(binding.agentId))
    return undefined;
  return {
    agentId: AgentId.from(binding.agentId),
    ...(binding.workspaceRoot ? { workspaceRoot: binding.workspaceRoot } : {}),
    ...(binding.sessionId ? { sessionId: binding.sessionId } : {}),
  };
}

/**
 * The sender of an MCP message, from the request context:
 * - a verified lane binding is that lane; the coordinator runs the lane policy;
 * - an `/agent/{id}` caller without one has no proven identity (`null`);
 * - else a `/session/{id}` caller is that parent session (unchanged);
 * - else an anonymous parent, which may not use an idempotency key.
 */
function mcpMessageSender(): {
  readonly sender: AgentMessageSender;
  readonly lane?: VerifiedLaneSender;
} | null {
  const lane = mcpVerifiedLaneSender();
  if (lane)
    return {
      sender: { kind: 'lane', agentId: lane.agentId, verified: true },
      lane,
    };
  if (getCallerAgentId()) return null;
  const sessionId = getCallerSessionId();
  return {
    sender: sessionId ? { kind: 'parent', sessionId } : { kind: 'parent' },
  };
}

/**
 * The viewer of an MCP status read: a verified lane sees only envelopes it
 * sent or that target it; an unproven lane caller sees none (`null`); any
 * other caller keeps the Phase 1 unfiltered read.
 */
function mcpStatusViewer(): AgentMessageSender | undefined | null {
  const lane = mcpVerifiedLaneSender();
  if (lane) return { kind: 'lane', agentId: lane.agentId, verified: true };
  return getCallerAgentId() ? null : undefined;
}

function identityMissingOutcome(agentId: AgentId): AgentMessageOutcome {
  return {
    mode: 'unsupported',
    reasonCode: 'identity-missing',
    detail: 'identity-missing',
    requestedAgentId: agentId,
  };
}

/**
 * Minimal summary returned by PtahCliRegistry.listAgents().
 * Only includes fields needed by the agent namespace builder.
 *
 * @see PtahCliSummary in libs/shared/src/lib/types/ptah-cli.types.ts for the full type
 * @see PtahCliRegistry.listAgents() in libs/backend/agent-sdk/src/lib/ptah-cli/ptah-cli-registry.ts
 * @warning Keep fields in sync with the canonical PtahCliSummary type
 */
interface PtahCliListEntry {
  id: string;
  name: string;
  providerName: string;
  providerId?: string;
  hasApiKey: boolean;
  enabled: boolean;
}

/**
 * Discriminated union for spawnAgent() failure results.
 * Mirrors SpawnAgentFailure from @ptah-extension/agent-sdk -- duplicated
 * here to avoid circular dependency between vscode-lm-tools -> agent-sdk.
 *
 * @see SpawnAgentFailure in libs/backend/agent-sdk/src/lib/ptah-cli/ptah-cli-registry.ts
 * @warning Keep status values in sync with the canonical type
 */
interface SpawnAgentFailure {
  status: 'not_found' | 'disabled' | 'no_api_key' | 'unknown_provider';
  message: string;
}

/**
 * Minimal interface for PtahCliRegistry to avoid circular dependency
 * between vscode-lm-tools -> agent-sdk. Only includes methods used by the
 * agent namespace builder.
 *
 * @see PtahCliRegistry in libs/backend/agent-sdk/src/lib/ptah-cli/ptah-cli-registry.ts
 * @warning If PtahCliRegistry's public API changes, this interface MUST be updated
 */
interface PtahCliRegistryLike {
  hasMcpPort?(): boolean;
  getMcpPort?(): number | undefined;
  listAgents(): Promise<PtahCliListEntry[]>;
  spawnAgent(
    id: string,
    task: string,
    options?: {
      workingDirectory?: string;
      resumeSessionId?: string;
      /** Throws when the spawn was stopped during setup. */
      checkSpawnActive?: () => void;
      parentSessionId?: string;
      modelTier?: 'opus' | 'sonnet' | 'haiku';
      model?: string;
      /** Reserved agent id — rides the spawn's MCP URL as `/agent/{id}`. */
      agentId?: string;
      /** Holds the lane's tools while a Ptah pause is active. */
      laneToolGate?: ReturnType<AgentProcessManager['laneToolGateFor']>;
      role?: AgentRoleDefinition;
      permission?: SpawnAgentRequest['permission'];
      network?: SpawnAgentRequest['network'];
      parentLevel?: SpawnAgentRequest['parentLevel'];
      phase?: SpawnAgentRequest['phase'];
      deliverables?: SpawnAgentRequest['deliverables'];
    },
  ): Promise<
    | {
        handle: SdkHandle;
        agentName: string;
        setAgentId: (id: string) => void;
        potentialCapabilities?: CliAdapterManifest;
        effectivePolicy?: EffectiveLanePolicy;
        toolProfileApplied?: boolean;
      }
    | SpawnAgentFailure
  >;
}

/**
 * Dependencies for agent namespace
 */
function trustedContextFacts(
  request: Pick<SpawnAgentRequest, 'route' | 'cli' | 'ptahCliId'>,
): TrustedSpawnRouteFacts | undefined {
  const facts = spawnRouteContext.getStore()?.facts;
  return facts &&
    facts.routeId === request.route?.routeId &&
    facts.phaseId === request.route.phaseId &&
    facts.laneId === (request.ptahCliId ?? request.cli)
    ? facts
    : undefined;
}

export interface AgentNamespaceDependencies {
  getMessageCoordinator?: () =>
    | Pick<
        import('@ptah-extension/cli-agent-runtime').AgentMessageCoordinator,
        'send' | 'getReceipt' | 'retry' | 'cancel' | 'acknowledge'
      >
    | undefined;
  agentProcessManager: AgentProcessManager;
  cliDetectionService: CliDetectionService;
  /** Lazy getter for workspace root path. Called at spawn time to get the current workspace root. */
  getWorkspaceRoot: () => string;
  /**
   * The call's workspace root with no fallback, for scoping local limit
   * evidence (TASK_2026_2405 follow-up): `undefined` on an unscoped read,
   * unlike {@link getWorkspaceRoot}'s `os.homedir()` fallback, which would
   * otherwise hide every stop record's real `workspaceKey`. A host that
   * never wires this keeps today's unscoped behaviour (no filtering),
   * rather than reusing `getWorkspaceRoot`'s fallback.
   */
  getScopedWorkspaceRoot?: () => string | undefined;
  /** Reads `agentOrchestration.laneHealthBreaker`; default on when omitted. */
  isHealthBreakerEnabled?: () => boolean;
  /**
   * Returns the capped project guidance from enhanced prompts (async). Called
   * at spawn time for system-CLI lanes, which receive this and never the full
   * generated system prompt (TASK_2026_597, R3.4). Ptah CLI lanes read their
   * guidance in the spawn-options service instead.
   */
  getProjectGuidance?: () => Promise<string | undefined>;
  /** Returns absolute paths to enabled plugin directories (async). */
  getPluginPaths?: () => Promise<string[] | undefined>;
  /** Lazy resolver for PtahCliRegistry (avoids hard dependency on agent-sdk) */
  getPtahCliRegistry?: () => PtahCliRegistryLike | undefined;
  /** Lazy reader backed by the same route service that issued the route ID. */
  getRouteRecordReader?: () =>
    | (RouteRecordReader & Required<Pick<RouteRecordReader, 'spawnContext'>>)
    | undefined;
  /** Optional spawn routing policy reader for direct/Code Mode spawns. */
  readSpawnRoutingPolicy?: () => SpawnRoutingPolicy;
  resolveModel?: (
    ...args: Parameters<AgentSpawnEnvironment['resolveModel']>
  ) => string | undefined;
  /** Returns CLI types that are disabled by the user. Called at spawn/list time to filter out disabled agents. */
  getDisabledClis?: () => string[];
  /** Returns the user's preferred agent order for sorting list() results. */
  getPreferredAgentOrder?: () => string[];
  /** Resolves a tab ID to its real SDK session UUID. Used for MCP session threading. */
  resolveSessionId?: (tabIdOrSessionId: string) => string;
  getParentLevel?: (
    tabIdOrSessionId: string,
  ) => SpawnAgentRequest['parentLevel'];
  /**
   * True when the caller is a recorded child session. A lane that a child
   * below yolo starts gets no more Ptah tools than that child.
   */
  isChildCaller?: (tabIdOrSessionId: string) => boolean;
  /**
   * Deliver a child agent's or child session's report to the session that
   * started it (TASK_2026_402, Component 7; the `childSessionId` form is
   * TASK_2026_584). A structural FUNCTION rather than the
   * `AgentReportRouter` class, so this lib keeps depending on
   * `cli-agent-runtime`'s barrel for types only. `AgentReportDelivery` is
   * imported by name deliberately: the refusal reason is a closed union, and
   * widening it to `string` here would let a caller invent a reason no test
   * covers.
   *
   * Optional because a host that never registered `cli-agent-runtime`'s
   * container has no router to resolve. The resolver in
   * `ptah-api-builder.service.ts` supplies a function that throws a NAMED
   * error in that case — absent wiring must be a clear error, never a silent
   * no-op that reports a delivery nobody made.
   */
  deliverAgentReport?: (
    input: AgentReportInput,
  ) => Promise<AgentReportDelivery>;
  /**
   * Resolve a workspace role name to its definition. Throws `AgentRoleError`
   * for every resolution failure; a spawn never proceeds without the role it
   * asked for.
   */
  resolveAgentRole?: (
    workspaceRoot: string,
    role: string,
  ) => Promise<AgentRoleDefinition>;
  /** List the role names defined for a workspace. */
  listAgentRoles?: (workspaceRoot: string) => Promise<string[]>;
  /** Optional plan-limit enrichment supplied by cli-agent-runtime. */
  getLaneLimits?: Pick<LaneLimitLookupService, 'lookup'>['lookup'];
  /**
   * Lazy outcome reader for `limits(..., { includeLocalEvidence })`
   * (TASK_2026_2405). Resolved per call; `undefined` when no outcome store
   * is registered, which marks the evidence unavailable.
   */
  getLaneOutcomeReader?: () =>
    Pick<LaneOutcomeReader, 'recentOutcomes'> | undefined;
  /** Receives the one-line WARN for a spawn field this layer drops or a lane ignores. */
  logger: {
    warn(message: string, metadata?: Record<string, unknown>): void;
    /** Evidence-read failures (error name only). */
    debug?(message: string, metadata?: Record<string, unknown>): void;
  };
}

/**
 * `execute_code` callers are untyped JavaScript, so a spawn request can carry
 * keys `SpawnAgentRequest` no longer has. `systemPrompt` is the one that
 * matters: system-CLI lanes stopped receiving a generated system prompt
 * (TASK_2026_597, R3.4), and a caller-supplied one is dropped here.
 */
type UntypedSpawnRequest = Omit<SpawnAgentRequest, 'accountSelection'> & {
  readonly systemPrompt?: unknown;
  /** Read through the strict shared reader; see {@link assertAccountSelection}. */
  readonly accountSelection?: unknown;
  /** Code Mode callers may supply pinReason, routingContext, resume_session_id, or force. */
  readonly pinReason?: unknown;
  readonly routingContext?: unknown;
  readonly resume_session_id?: unknown;
  readonly force?: unknown;
};

/** The HTTP bridge installs the same canonical route owner used by direct tools. */
export const codeModeRouteCaller = new AsyncLocalStorage<{
  sessionKey?: string;
}>();

export function requestRouteOwner(
  resolveSession?: (id: string) => string | undefined,
): string | undefined {
  const agentId = getCallerAgentId();
  const binding = getCallerBinding();
  if (agentId || binding?.kind === 'agent')
    return laneAttributionSession(agentId, binding);
  const session = getCallerSessionId()?.trim();
  return session ? (resolveSession?.(session) ?? session) : undefined;
}

type DispatchRequest = Pick<SpawnAgentRequest, 'route' | 'cli' | 'ptahCliId'>;
type DispatchMarker = Pick<RouteRecordReader, 'markPrimaryDispatched'>;
type SpawnMethod = AgentNamespace['spawn'] | AgentNamespace['executeSpawn'];
const commonSpawnMethods = new WeakSet<SpawnMethod>();
const pendingDispatchMarks = new WeakMap<DispatchRequest, () => void>();

function markRouteDispatch(
  host: DispatchMarker | undefined,
  owner: string | undefined,
  request: DispatchRequest,
): void {
  if (!request.route || !owner || !host?.markPrimaryDispatched) return;
  const executor = request.ptahCliId
    ? { ptahCliId: request.ptahCliId }
    : request.cli
      ? { cli: request.cli }
      : undefined;
  if (executor)
    host.markPrimaryDispatched(
      request.route.routeId,
      request.route.phaseId,
      owner,
      executor,
    );
}

/** The common namespace still has preflight work. Other adapters dispatch here. */
export function markTransportDispatch(
  launch: SpawnMethod,
  host: DispatchMarker | undefined,
  owner: string | undefined,
  request: DispatchRequest,
): void {
  if (!host?.markPrimaryDispatched || !owner || !request.route) return;
  if (commonSpawnMethods.has(launch)) {
    pendingDispatchMarks.set(request, () =>
      markRouteDispatch(host, owner, request),
    );
  } else {
    markRouteDispatch(host, owner, request);
  }
}

function toCodeModeRouteInput(
  request: UntypedSpawnRequest,
  accountSelection: ProviderAccountSelection | undefined,
  force: boolean | undefined,
): Parameters<typeof resolveSpawnRoute>[0] {
  const resumeId =
    request.resume_session_id !== undefined
      ? request.resume_session_id
      : request.resumeSessionId;
  const raw: Record<string, unknown> = {
    task: request.task,
    ...(request.cli !== undefined ? { cli: request.cli } : {}),
    ...(request.ptahCliId !== undefined
      ? { ptahCliId: request.ptahCliId }
      : {}),
    ...(request.nativeConnectionId !== undefined
      ? { nativeConnectionId: request.nativeConnectionId }
      : {}),
    ...(request.workingDirectory !== undefined
      ? { workingDirectory: request.workingDirectory }
      : {}),
    ...(request.timeout !== undefined ? { timeout: request.timeout } : {}),
    ...(request.files !== undefined ? { files: request.files } : {}),
    ...(request.taskFolder !== undefined
      ? { taskFolder: request.taskFolder }
      : {}),
    ...(request.deliverables !== undefined
      ? { deliverables: request.deliverables }
      : {}),
    ...(request.model !== undefined ? { model: request.model } : {}),
    ...(request.modelTier !== undefined
      ? { modelTier: request.modelTier }
      : {}),
    ...(resumeId !== undefined ? { resume_session_id: resumeId } : {}),
    ...(request.role !== undefined ? { role: request.role } : {}),
    ...(request.phase !== undefined ? { phase: request.phase } : {}),
    ...(request.skills !== undefined ? { skills: request.skills } : {}),
    ...(request.effort !== undefined ? { effort: request.effort } : {}),
    ...(request.taskKind !== undefined ? { taskKind: request.taskKind } : {}),
    ...(request.routingSource !== undefined
      ? { routingSource: request.routingSource }
      : {}),
    ...(request.route !== undefined ? { route: request.route } : {}),
    ...(request.routingContext !== undefined
      ? { routingContext: request.routingContext }
      : {}),
    ...(request.pinReason !== undefined
      ? { pinReason: request.pinReason }
      : {}),
    ...(accountSelection !== undefined ? { accountSelection } : {}),
    ...(request.permission !== undefined
      ? { permission: request.permission }
      : {}),
    ...(request.network !== undefined ? { network: request.network } : {}),
    ...(force !== undefined
      ? { force }
      : request.force !== undefined
        ? { force: request.force }
        : {}),
  };
  return raw as Parameters<typeof resolveSpawnRoute>[0];
}

/**
 * `accountSelection` at the `execute_code` boundary: the same strict shared
 * reader and the same refusal rules as the MCP spawn schema, so both surfaces
 * accept and refuse identical values. A malformed value (null, extra keys, a
 * path or token field, a bad profile id) is refused, never read as ambient.
 * Returns the parsed selection, which past the refusal is a selection on a
 * `claude` lane: ambient, omitted, or named on a fresh spawn (the runtime
 * admits a named account and refuses the spawn when it cannot prove it).
 */
function assertAccountSelection(
  request: UntypedSpawnRequest,
): ProviderAccountSelection | undefined {
  const field = readProviderAccountSelectionField(request.accountSelection);
  if (field.status === 'omitted') return undefined;
  if (field.status === 'invalid') {
    throw new Error(
      'ptah.agent.spawn: "accountSelection" must be {"kind":"omitted"}, ' +
        '{"kind":"ambient"} or {"kind":"named","profileId":"<id>"}. ' +
        'The agent was not spawned.',
    );
  }
  const refusal = agentSpawnAccountRefusal({
    cli: request.cli,
    ptahCliId: request.ptahCliId,
    resumeSessionId: request.resumeSessionId,
    accountSelection: field.selection,
  });
  if (refusal !== undefined) {
    throw new Error(`ptah.agent.spawn: ${refusal} The agent was not spawned.`);
  }
  return field.selection;
}

/**
 * Credential and environment keys no spawn caller may set. The host alone
 * resolves a lane's credential, from the selected connection.
 */
const CREDENTIAL_OVERRIDE_FIELDS = [
  'env',
  'apiKey',
  'apiKeyEnv',
  'credentialKind',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'CODEX_API_KEY',
  'OPENAI_API_KEY',
] as const;

/**
 * `nativeConnectionId` and credential overrides at the `execute_code`
 * boundary, with the refusal rules of the MCP spawn schema. No value is echoed.
 */
function assertNativeConnection(request: UntypedSpawnRequest): void {
  const override = CREDENTIAL_OVERRIDE_FIELDS.find((key) => key in request);
  const refusal =
    override !== undefined
      ? `"${override}" is not a spawn field; a caller cannot set a lane's credential or environment.`
      : agentSpawnConnectionRefusal(request);
  if (refusal !== undefined) {
    throw new Error(`ptah.agent.spawn: ${refusal} The agent was not spawned.`);
  }
}

/**
 * `effort` at the `execute_code` boundary: the same string, 1..32 rule the
 * MCP spawn schema applies (`agent-spawn-args.schema.ts`), so the `Lane
 * policy` log line that echoes an ignored effort stays bounded. The value
 * itself is never echoed: it may be anything.
 */
function assertEffort(effort: unknown): void {
  if (effort === undefined) return;
  if (
    typeof effort !== 'string' ||
    effort.length < 1 ||
    effort.length > MAX_EFFORT_LENGTH
  ) {
    const got =
      typeof effort === 'string'
        ? `a ${effort.length}-char string`
        : typeof effort;
    throw new Error(
      `ptah.agent.spawn: "effort" must be a string of 1 to ${MAX_EFFORT_LENGTH} ` +
        `characters (got ${got}). The agent was not spawned.`,
    );
  }
}

/**
 * `permission: 'plan'` combined with declared `deliverables` at the
 * `execute_code` boundary: the same refusal and message the MCP spawn
 * schema applies (`laneDeliverablesPlanRefusal`), so both surfaces refuse
 * the same combination identically. This only sees the raw spawn request;
 * a lane whose EFFECTIVE permission resolves to `plan` through a saved
 * default or a parent ceiling is caught later, once resolved, by the same
 * shared function in the lane's own spawn pipeline —
 * `AgentProcessManager.doSpawn` for a system CLI, `PtahCliRegistry
 * .spawnAgent` for a `ptahCliId` lane.
 */
function assertPlanDeliverables(request: UntypedSpawnRequest): void {
  const refusal = laneDeliverablesPlanRefusal({
    permission: request.permission,
    deliverables: request.deliverables,
  });
  if (refusal !== undefined) {
    throw new Error(`ptah.agent.spawn: ${refusal} The agent was not spawned.`);
  }
}

function assertOutcomeField(
  field: 'taskKind' | 'routingSource',
  value: unknown,
  allowed: readonly string[],
): void {
  if (value === undefined) return;
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(
      `ptah.agent.spawn: "${field}" must be one of ${allowed.join(', ')}. The agent was not spawned.`,
    );
  }
}

/**
 * Build the agent namespace for ptah.agent.*
 */
const NO_PARENT_NOTICE =
  'External completion: check the next tool result for a Completion ID block, or re-check with ptah_agent_status / ptah_agent_read at most 5 times, each at least 60 s apart.';

const resolvedSkillsSchema = z.array(
  z
    .object({
      name: z.string().min(1),
      path: z.string().min(1).optional(),
      text: z.string().min(1).optional(),
    })
    .strict()
    .refine((skill) => Boolean(skill.path || skill.text)),
);

/**
 * Time one of the parallel namespace steps without serialising it: the step
 * keeps running inside `Promise.all` and only a fulfilled step records its
 * duration. A skipped, unwired or failed step leaves its field null, while
 * `namespaceResolutionMs` still covers the whole wait in every case.
 */
function measureNamespaceStep<T>(
  timing: AgentSpawnTiming | undefined,
  field: 'guidanceMs' | 'pluginPathsMs',
  startedAt: number | null,
  step: Promise<T>,
): Promise<T> {
  if (!timing || startedAt === null) return step;
  return step.then((value: T) => {
    timing[field] = Math.round(performance.now() - startedAt);
    return value;
  });
}

export function buildAgentNamespace(
  deps: AgentNamespaceDependencies,
): AgentNamespace {
  const {
    agentProcessManager,
    cliDetectionService,
    getWorkspaceRoot,
    getScopedWorkspaceRoot,
    isHealthBreakerEnabled,
    getProjectGuidance,
    getPluginPaths,
    getPtahCliRegistry,
    getRouteRecordReader,
    resolveModel,
    getDisabledClis,
    getPreferredAgentOrder,
    resolveSessionId,
    getParentLevel,
    isChildCaller,
    deliverAgentReport,
    resolveAgentRole,
    listAgentRoles,
    getLaneLimits,
    getLaneOutcomeReader,
    logger,
  } = deps;

  const resolveCallerParentId = (rawCallerId: string) =>
    resolveSessionId?.(rawCallerId) ?? rawCallerId;

  /** The wired lookup; a throw gives one explicit `unknown` per row. */
  const lookupLaneLimits = async (
    lookup: NonNullable<typeof getLaneLimits>,
    rows: readonly CliDetectionResult[],
    options: LaneLimitLookupOptions | undefined,
  ) => {
    try {
      return await lookup(rows, options);
    } catch {
      // Limit lookup is enrichment only. Preserve each lane's ownership
      // boundary and make a failed lookup explicitly unknown.
      const now = Date.now();
      return rows.map((row) => ({
        row,
        lookup: 'failed' as const,
        state: classifyLaneState(undefined, {
          now,
          nearLimitPercent: NEAR_LIMIT_PERCENT,
          freshnessMs: FRESHNESS_MS,
          lookupFailure: 'failed' as const,
        }),
      }));
    }
  };

  /**
   * The limit of the caller of this call. A lane of a limited child that
   * starts a lane itself keeps the limit and never gets a wider level than the
   * calling lane. A caller lane with no lane record counts as limited at plan:
   * a live lane always has a record, so a missing one cannot be proved free.
   */
  const readCallerLimit = (rawSessionId: string | undefined) => {
    const callerAgentId =
      isMcpRequestInFlight() && !rawSessionId ? getCallerAgentId() : undefined;
    const lookup = agentProcessManager.findAgentInfo;
    const callerLane = callerAgentId
      ? agentProcessManager.findAgentInfo?.(callerAgentId)
      : undefined;
    const callerLaneLimited =
      callerLane?.limitedByChild === true ||
      (callerAgentId !== undefined &&
        lookup !== undefined &&
        callerLane === undefined);
    const reportedLevel = rawSessionId
      ? getParentLevel?.(rawSessionId)
      : callerLaneLimited
        ? callerLane?.effectivePolicy?.permission &&
          callerLane.effectivePolicy.permission !== 'yolo'
          ? callerLane.effectivePolicy.permission
          : 'plan'
        : undefined;
    // A recognized child caller with an unknown level fails closed at plan.
    const unknownChildLevel =
      rawSessionId !== undefined &&
      reportedLevel === undefined &&
      isChildCaller?.(rawSessionId) === true;
    const parentLevel = unknownChildLevel ? ('plan' as const) : reportedLevel;
    const limitedByChild =
      callerLaneLimited ||
      unknownChildLevel ||
      (rawSessionId !== undefined &&
        parentLevel !== undefined &&
        parentLevel !== 'yolo' &&
        isChildCaller?.(rawSessionId) === true);
    // A child at yolo: the host records that the lane has no limit.
    const unrestrictedByChild =
      rawSessionId !== undefined &&
      parentLevel === 'yolo' &&
      isChildCaller?.(rawSessionId) === true;
    return { parentLevel, limitedByChild, unrestrictedByChild };
  };

  const executeNamespaceSpawn = async (
    rawRequest: UntypedSpawnRequest,
    admission?: SpawnAdmission,
    force?: boolean,
  ): Promise<SpawnAgentResult> => {
    const timing = agentSpawnTiming.getStore();
    const resolutionStartedAt = performance.now();
    try {
      AgentSpawnEnvironment.rejectPiAuthorityFields(rawRequest, force);
      if (AgentSpawnEnvironment.piCall) {
        AgentSpawnEnvironment.checkPiRegistryTarget(
          rawRequest.cli,
          rawRequest.ptahCliId,
          !rawRequest.resumeSessionId,
        );
        if (rawRequest.ptahCliId) {
          AgentSpawnEnvironment.checkPiConfiguredOptions(rawRequest);
        }
      }
      if (rawRequest.phase) parsePhaseDispatch(rawRequest.phase);
      assertNativeConnection(rawRequest);
      assertEffort(rawRequest.effort);
      assertPlanDeliverables(rawRequest);
      assertOutcomeField('taskKind', rawRequest.taskKind, OUTCOME_TASK_KINDS);
      assertOutcomeField(
        'routingSource',
        rawRequest.routingSource,
        OUTCOME_ROUTING_SOURCES,
      );
      const initialRoute = AgentSpawnArgsSchema.shape.route.parse(
        rawRequest.route,
      );
      let accountSelection = assertAccountSelection(rawRequest);
      if (rawRequest.systemPrompt !== undefined) {
        logger.warn(
          'ptah.agent.spawn: "systemPrompt" is not a spawn field and was dropped; ' +
            'lanes receive the capped project guidance instead.',
        );
      }

      // The request context is transport-owned. An explicit parent remains
      // available to internal callers outside an MCP request.
      const rawSessionId = isMcpRequestInFlight()
        ? getCallerSessionId()?.trim() || undefined
        : rawRequest.parentSessionId?.trim() ||
          AgentSpawnEnvironment.piCall?.ownerId;
      const activeSessionId = rawSessionId
        ? resolveCallerParentId(rawSessionId)
        : undefined;
      const { parentLevel, limitedByChild, unrestrictedByChild } =
        readCallerLimit(rawSessionId);

      const boundRoute = getBoundSpawnRoute(namespace);
      const bridgeCaller = codeModeRouteCaller.getStore();
      // Internal calls on legacy hosts may still use their explicit parent for route lookup.
      const routeOwner = bridgeCaller
        ? bridgeCaller.sessionKey
        : isMcpRequestInFlight() || boundRoute?.verifyUserPin
          ? requestRouteOwner(resolveSessionId)
          : activeSessionId;
      const shouldEnforceCodeModeRoute =
        !isSpawnRouteResolved() &&
        (isMcpRequestInFlight() ||
          boundRoute !== undefined ||
          deps.readSpawnRoutingPolicy !== undefined);
      let codeModeResolution: SpawnRouteResolution | undefined;
      let request: UntypedSpawnRequest = rawRequest;
      let route = initialRoute;
      const auditContext = {
        sessionId: routeOwner,
        workspaceRoot: () => {
          const root =
            deps.getScopedWorkspaceRoot?.() ??
            rawRequest.workingDirectory ??
            getWorkspaceRoot();
          return root ? normalizeWorkspaceRoot(root) : undefined;
        },
        debug: (message: string) => logger.debug?.(message),
      };
      if (shouldEnforceCodeModeRoute) {
        const reader = getRouteRecordReader?.();
        const routeDeps: Partial<SpawnRouteReader> = {
          ...(reader
            ? {
                spawnFacts: reader.spawnFacts.bind(reader),
                spawnContext: reader.spawnContext.bind(reader),
                ...(reader.sessionPhaseContext
                  ? {
                      sessionPhaseContext:
                        reader.sessionPhaseContext.bind(reader),
                    }
                  : {}),
                ...(reader.routeOwnership
                  ? { routeOwnership: reader.routeOwnership.bind(reader) }
                  : {}),
                ...(reader.fallbackAllowed
                  ? { fallbackAllowed: reader.fallbackAllowed.bind(reader) }
                  : {}),
              }
            : {}),
          ...boundRoute,
          ...(deps.readSpawnRoutingPolicy
            ? { readSpawnRoutingPolicy: deps.readSpawnRoutingPolicy }
            : {}),
        };
        const resolution = await resolveSpawnRoute(
          toCodeModeRouteInput(rawRequest, accountSelection, force),
          {
            route: routeDeps,
            resumeRecord: namespace.resumeRecord,
            spawnLimitModel: namespace.spawnLimitModel,
            callerSessionId: routeOwner,
            limitedByChild,
            transport: 'http',
            debug: (message) => logger.debug?.(message),
          },
        );
        if (resolution.refusal) {
          auditSpawnRefusal(
            boundRoute,
            auditContext,
            resolution.audit,
            resolution.refusal,
            resolution.spawnArgs,
          );
          throw new SpawnRouteRefusal(resolution.refusal, resolution.audit);
        }
        codeModeResolution = resolution;
        route = resolution.spawnArgs.route;
        accountSelection = resolution.spawnArgs.accountSelection;
        request = {
          ...rawRequest,
          cli: resolution.spawnArgs.cli,
          ptahCliId: resolution.spawnArgs.ptahCliId,
          model: resolution.spawnArgs.model,
          modelTier: resolution.spawnArgs.modelTier,
          effort: resolution.spawnArgs.effort,
          nativeConnectionId: resolution.spawnArgs.nativeConnectionId,
          accountSelection,
          pinReason: resolution.spawnArgs.pinReason,
          route: resolution.spawnArgs.route,
          routingSource: resolution.spawnArgs.routingSource,
          resumeSessionId: resolution.spawnArgs.resume_session_id,
        };
      }

      const pi = AgentSpawnEnvironment.piCall;
      if (pi) {
        const card = pi.card;
        AgentSpawnEnvironment.checkPiRegistryTarget(
          request.cli,
          request.ptahCliId,
          !request.resumeSessionId,
        );
        if (request.ptahCliId) {
          AgentSpawnEnvironment.checkPiConfiguredOptions(request);
        }
        if (
          !card ||
          (!request.cli && !request.ptahCliId) ||
          !activeSessionId ||
          (parentLevel !== undefined && parentLevel !== pi.chatMode)
        ) {
          throw new Error(
            'Pi lane has no matching approved adapter and parent',
          );
        }
        AgentSpawnEnvironment.checkPiOptions(card, request);
        AgentSpawnEnvironment.checkPiTarget(pi, {
          action: request.resumeSessionId ? 'resume' : 'spawn',
          owner: activeSessionId,
          target: request.ptahCliId ? 'ptah-cli' : request.cli,
          targetId: request.ptahCliId ?? request.resumeSessionId,
          folder:
            request.workingDirectory ??
            (request.resumeSessionId ? card.folder : getWorkspaceRoot()),
          instruction: request.task,
          permission:
            request.permission ??
            (request.resumeSessionId ? card.effectiveMode : undefined),
          network: request.network ?? (card.network ? 'allow' : 'deny'),
        });
      }
      const resolvedSkills = resolvedSkillsSchema.parse(
        request.skills === undefined
          ? (request.phase?.skills ?? [])
          : request.skills,
      );
      const skillsStartedAt =
        resolvedSkills.length > 0 ? performance.now() : null;
      const skillText = resolvedSkills
        .map((skill) => {
          if (skill.text) return `### Skill: ${skill.name}\n${skill.text}`;
          const path = resolveWorkspaceSkillPath(
            getWorkspaceRoot(),
            skill.path ?? '',
          );
          if (!path)
            throw new Error(`Resolved skill ${skill.name} could not be read`);
          try {
            return `### Skill: ${skill.name}\n${readFileSync(path, 'utf8')}`;
          } catch {
            // degradation-audit: reported - the caller receives a bounded skill read error.
            throw new Error(`Resolved skill ${skill.name} could not be read`);
          }
        })
        .join('\n\n');
      if (timing && skillsStartedAt !== null) {
        timing.skillsMs = Math.round(performance.now() - skillsStartedAt);
      }
      const deliveryText = [request.phase?.text, skillText]
        .filter(Boolean)
        .join('\n\n');
      const deliveredTask = deliveryText
        ? `${request.task}\n\n${deliveryText}`
        : request.task;

      // An HTTP MCP caller (execute_code) without session identity gets an
      // ownerless lane. Say so in the result and the log; never guess one.
      const contextFacts =
        codeModeResolution?.routing?.facts ?? trustedContextFacts(request);
      const routing =
        codeModeResolution?.routing ??
        (contextFacts ? spawnRouteContext.getStore() : undefined);
      const formatSpawnResult = (result: SpawnAgentResult) => {
        const baseRouting = result.routing
          ? publicSpawnRouting({
              ...result.routing,
              alternative: routing
                ? routing.alternative
                : result.routing.alternative,
            })
          : publicSpawnRouting(codeModeResolution?.routing);
        const spawned: SpawnAgentResult = {
          ...result,
          ...(baseRouting ? { routing: baseRouting } : {}),
          ...(codeModeResolution &&
          result.status === 'running' &&
          codeModeResolution.routingBypass
            ? { routingBypass: codeModeResolution.routingBypass }
            : {}),
          ...(codeModeResolution &&
          result.status === 'running' &&
          codeModeResolution.routingWarnings
            ? { routingWarnings: codeModeResolution.routingWarnings }
            : {}),
        };
        if (codeModeResolution && spawned.status === 'running') {
          auditSpawnStart(
            boundRoute,
            auditContext,
            codeModeResolution.audit,
            spawned.agentId,
            spawned.ptahCliId ?? spawned.cli,
            spawned.routingWarnings,
          );
        }
        const warning = [
          formatIgnoredPinWarning(spawned).trim(),
          limitedByChild
            ? 'This lane loads only user settings, so project settings are not loaded. A Claude lane gets the project CLAUDE.md, when the lane directory has one, as plain text, cut at 20000 characters. Put any other rules that the work needs in the brief.'
            : '',
        ]
          .filter(Boolean)
          .join('\n');
        if (!isMcpRequestInFlight() || activeSessionId) {
          return warning ? { ...spawned, notice: warning } : spawned;
        }
        logger.warn('[agent namespace] Lane spawned without parent session', {
          transport: 'http',
          agentId: spawned.agentId,
        });
        return {
          ...spawned,
          parentSessionId: undefined,
          notice: [
            getAuthenticatedExternalOwner()?.exclusive
              ? NO_PARENT_NOTICE
              : 'No parent session or exclusive external owner: completion delivery is unavailable. Re-check with ptah_agent_status / ptah_agent_read at most 5 times, each at least 60 s apart.',
            warning,
          ]
            .filter(Boolean)
            .join('\n'),
        };
      };
      let roleDefinition: AgentRoleDefinition | undefined;
      const roleStartedAt =
        request.role !== undefined ? performance.now() : null;
      if (request.role !== undefined) {
        if (!resolveAgentRole) {
          throw new Error(
            'Agent roles are unavailable: no role resolver is wired into this ' +
              'host, so the agent was not spawned. Register the CLI agent ' +
              'runtime container before building the Ptah API, or spawn ' +
              'without "role".',
          );
        }
        roleDefinition = await resolveAgentRole(
          getWorkspaceRoot(),
          request.role,
        );
      }
      if (timing && roleStartedAt !== null) {
        timing.roleMs = Math.round(performance.now() - roleStartedAt);
      }
      const limitedLaneRefusal = limitedChildLaneRefusal(
        request.ptahCliId ? 'ptah-cli' : request.cli,
        limitedByChild,
        request.permission,
      );
      if (limitedLaneRefusal) throw new Error(limitedLaneRefusal);
      if (limitedByChild && !request.workingDirectory) {
        // The default directory is the workspace root of the process, not
        // the worktree of the child. The lane would write there freely.
        throw new Error(
          '[limited-child-lane-refused] A limited child session must give "workingDirectory" (its own worktree) when it starts a lane.',
        );
      }
      let routeFacts: TrustedSpawnRouteFacts | undefined;
      if (route) {
        const { routeId, phaseId } = route;
        const laneId = request.ptahCliId || request.cli;
        const facts =
          contextFacts ??
          getRouteRecordReader?.()?.spawnFacts(routeId, phaseId);
        if (
          facts &&
          facts.routeId === routeId &&
          facts.phaseId === phaseId &&
          facts.laneId === laneId
        ) {
          routeFacts = facts;
        } else {
          logger.warn('ptah.agent.spawn: No route facts for the spawn lane.', {
            routeId,
            phaseId,
            laneId,
          });
        }
      }
      const markDispatch =
        pendingDispatchMarks.get(rawRequest) ??
        (() => {
          if (codeModeResolution && routeOwner && request.route) {
            markRouteDispatch(
              boundRoute ?? getRouteRecordReader?.(),
              routeOwner,
              request,
            );
          }
        });
      if (request.ptahCliId) {
        const model = pi
          ? request.model
          : (resolveModel?.(
              'ptah-cli',
              request.model,
              request.modelTier,
              routeFacts,
            ) ?? request.model);
        const registry = getPtahCliRegistry?.();
        if (!registry) {
          throw new Error(
            'Ptah CLI registry not available. Ptah CLI agents require the Agent SDK.',
          );
        }
        const workingDirectory = request.workingDirectory ?? getWorkspaceRoot();

        // The registry's spawn options have no effort field: a Ptah CLI lane
        // runs at its provider's default. Said once, rather than dropped
        // without notice (PR1-M1).
        if (request.effort !== undefined) {
          logger.warn(
            'ptah.agent.spawn: Ptah CLI lanes do not take "effort"; it is ignored for this lane.',
            { ptahCliId: request.ptahCliId, effort: request.effort },
          );
        }

        // The registry builds AND starts the handle, so the blocked-model check
        // (R9.5) and the resume gate (R9.1) run here, before it does
        // (TASK_2026_614, E.4 and B-m2). On `fresh` the lane gets the handoff
        // task and no resume id; the record keeps the caller's message.
        const prepared = await agentProcessManager.prepareSdkHandleSpawn({
          cli: 'ptah-cli',
          task: request.task,
          model,
          resumeSessionId: request.resumeSessionId,
        });

        // ONE id, minted once, before the handle exists (TASK_2026_402).
        // `spawnFromSdkHandle` would otherwise mint it AFTER the handle — and
        // therefore after the MCP URL baked into that handle — so the URL could
        // never name the record. Reserving here and passing the same value to
        // both is what lets the child's `/agent/{id}` segment be true.
        const agentId =
          admission?.agentId ?? agentProcessManager.reserveAgentId();

        // A Ptah CLI lane's task string goes to the SDK verbatim and never
        // passes through `buildTaskPrompt`, so the completion contract is
        // rendered here from the SAME function the rival-CLI adapters use
        // (TASK_2026_515), with the messaging block included here.
        const ptahCliTask =
          `${prepared.task}${deliveryText ? `\n\n${deliveryText}` : ''}\n\n` +
          renderLaneCompletionContract({
            effectivePermission:
              parentLevel === 'plan' || request.permission === 'plan'
                ? 'plan'
                : undefined,
            taskFolder: request.taskFolder,
            deliverables: request.deliverables,
            canUsePtahMcp: registry.hasMcpPort?.() === true,
            includeMessaging: !prepared.resumeSessionId,
          });

        const laneToolGate = agentProcessManager.laneToolGateFor(agentId);
        // The registry calls this right before the SDK query starts. The
        // entry check ran before the resume gate and the registry setup
        // awaited, so the launch asks the desktop grant guard again.
        const checkSpawnActive = admission
          ? () => agentProcessManager.assertSpawnActive(admission)
          : () => desktopApprovalGuard.assertAtLaunch('ptah_agent_spawn');
        markDispatch();
        const result = await registry
          .spawnAgent(request.ptahCliId, pi ? prepared.task : ptahCliTask, {
            workingDirectory,
            resumeSessionId: prepared.resumeSessionId,
            ...(prepared.checkResumeOwner
              ? { checkResumeOwner: prepared.checkResumeOwner }
              : {}),
            checkSpawnActive,
            parentSessionId: activeSessionId,
            modelTier: request.modelTier,
            model,
            agentId,
            laneToolGate,
            role: roleDefinition,
            permission: request.permission,
            network: request.network,
            parentLevel,
            deliverables: request.deliverables,
            ...(request.phase ? { phase: request.phase } : {}),
          })
          .catch((error: unknown) => {
            // Setup can issue a lane token for the reserved id. With an
            // admission, failSpawn in the catch below revokes it; without
            // one, the manager revokes it here.
            if (!admission)
              agentProcessManager.revokeReservedAgentToken(agentId);
            throw error;
          });
        if ('status' in result) {
          throw new Error(
            `Ptah CLI agent spawn failed: ${result.message}. ` +
              'Use ptah_agent_list to see available agents.',
          );
        }

        const spawnResult = await agentProcessManager.spawnFromSdkHandle(
          result.handle,
          {
            // The RECORD keeps the task the caller gave, not the prompt the
            // lane was handed: the tile, the persisted session reference and
            // the completion signal's headline all read this field, and the
            // appended contract is plumbing rather than the task.
            task: request.task,
            taskKind: request.taskKind,
            routingSource: routeFacts?.source,
            ...(model && { model }),
            ...(routeFacts ? { routeFacts } : {}),
            spawnEffort: {
              requested: request.effort ?? null,
              sent: null,
              source: request.effort === undefined ? 'none' : 'request',
              provenance: 'unknown',
              disposition:
                request.effort === undefined
                  ? 'none-requested'
                  : 'fallback-allowlist',
            },
            cli: 'ptah-cli',
            workingDirectory,
            taskFolder: request.taskFolder,
            deliverables: request.deliverables,
            parentSessionId: activeSessionId,
            externalOwner: getAuthenticatedExternalOwner(),
            ptahCliName: result.agentName,
            ptahCliId: request.ptahCliId,
            potentialCapabilities: result.potentialCapabilities,
            effectivePolicy: result.effectivePolicy,
            requestedPolicy: {
              permission: request.permission,
              network: request.network,
            },
            ...(request.phase
              ? { toolProfileApplied: result.toolProfileApplied }
              : {}),
            mcpPort: registry.getMcpPort?.(),
            // A registry that cannot say its port cannot say MCP was expected.
            expectsMcp: registry.getMcpPort !== undefined,
            timeout: request.timeout,
            resumeSessionId: prepared.resumeSessionId,
            ...(prepared.resumeDecision
              ? { resumeDecision: prepared.resumeDecision }
              : {}),
            ...(prepared.originalTask !== undefined
              ? { originalTask: prepared.originalTask }
              : {}),
            agentId,
            ...(unrestrictedByChild ? { unrestrictedByChild: true } : {}),
            ...(admission ? { admission } : {}),
            ...(request.phase ? { phase: request.phase } : {}),
            ...(roleDefinition
              ? {
                  roleStamp: {
                    role: roleDefinition.name,
                    ...PTAH_CLI_ROLE_DELIVERY,
                  },
                }
              : {}),
          },
        );
        result.setAgentId(spawnResult.agentId);

        return {
          ...formatSpawnResult(spawnResult),
          ...(resolvedSkills.length && { skillDelivery: 'inline' as const }),
        };
      }
      if (request.cli) {
        const disabledClis = getDisabledClis?.() ?? [];
        if (disabledClis.includes(request.cli)) {
          throw new Error(
            `CLI agent '${request.cli}' is disabled. ` +
              'Enable it in Settings > Providers > CLI Agents or use a different CLI. ' +
              'Use ptah_agent_list to see available agents.',
          );
        }
      }

      // System-CLI lanes get the capped project guidance only. The full
      // generated system prompt is never fetched for them: `buildTaskPrompt`
      // preferred it over the guidance, which bypassed the guidance cap on
      // every lane (TASK_2026_597, R3.4).
      const guidanceStartedAt = getProjectGuidance ? performance.now() : null;
      const guidanceStep = measureNamespaceStep(
        timing,
        'guidanceMs',
        guidanceStartedAt,
        getProjectGuidance?.() ?? Promise.resolve(undefined),
      );
      // Marked after the guidance call returns its promise, so synchronous
      // guidance work is not counted as plugin-path time.
      const pluginPathsStartedAt = getPluginPaths ? performance.now() : null;
      const [projectGuidance, pluginPaths] = await Promise.all([
        guidanceStep,
        measureNamespaceStep(
          timing,
          'pluginPathsMs',
          pluginPathsStartedAt,
          getPluginPaths?.() ?? Promise.resolve(undefined),
        ),
      ]);
      const workingDirectory =
        pi?.card?.folder ?? request.workingDirectory ?? getWorkspaceRoot();

      // Drop the raw parentSessionId before spreading: `...request` would
      // otherwise carry an unusable '' straight through, since the conditional
      // spread below only overwrites when a resolved id exists. A
      // caller-supplied roleDefinition is dropped too: only the resolver may
      // produce one. So is a caller-supplied systemPrompt (warned above). The
      // raw accountSelection is replaced by the parsed one from the check
      // above: only a selection on a `claude` lane gets this far (ambient,
      // omitted, or named on a fresh spawn), and it is forwarded as typed.
      // A caller-supplied externalOwner is dropped: only the authenticated
      // transport binding may set it, never the request body.
      const {
        parentSessionId: _rawParentSessionId,
        externalOwner: _rawExternalOwner,
        parentLevel: _rawParentLevel,
        limitedByChild: _rawLimitedByChild,
        unrestrictedByChild: _rawUnrestrictedByChild,
        resumePolicy: _rawResumePolicy,
        roleDefinition: _callerRoleDefinition,
        systemPrompt: _callerSystemPrompt,
        accountSelection: _rawAccountSelection,
        // Only the route reader can supply facts for a spawn.
        routeFacts: _callerRouteFacts,
        routingSource: _callerRoutingSource,
        // Host-internal ledger key: a caller must not re-key its usage rows.
        usageWorkspaceRoot: _rawUsageWorkspaceRoot,
        // Never persist or forward pinReason or routingContext into process creation.
        pinReason: _callerPinReason,
        routingContext: _callerRoutingContext,
        resume_session_id: _callerResumeSessionId,
        force: _callerForce,
        ...requestFields
      } = request;

      const enrichedRequest = {
        ...requestFields,
        task: deliveredTask,
        ...(routeFacts && { routeFacts, routingSource: routeFacts.source }),
        ...(accountSelection && { accountSelection }),
        ...(workingDirectory && { workingDirectory }),
        ...(activeSessionId && { parentSessionId: activeSessionId }),
        ...(getAuthenticatedExternalOwner() && {
          externalOwner: getAuthenticatedExternalOwner(),
        }),
        ...(parentLevel && { parentLevel }),
        ...(limitedByChild && { limitedByChild: true }),
        ...(unrestrictedByChild && { unrestrictedByChild: true }),
        ...(roleDefinition && { roleDefinition }),
        ...(projectGuidance && { projectGuidance }),
        ...(pluginPaths && pluginPaths.length > 0 && { pluginPaths }),
      };
      if (timing)
        timing.namespaceResolutionMs = Math.round(
          performance.now() - resolutionStartedAt,
        );
      markDispatch();
      return {
        ...formatSpawnResult(
          await (admission
            ? force === undefined
              ? agentProcessManager.executeSpawn(admission, enrichedRequest)
              : agentProcessManager.executeSpawn(
                  admission,
                  enrichedRequest,
                  force,
                )
            : force === undefined
              ? agentProcessManager.spawn(enrichedRequest)
              : agentProcessManager.spawn(enrichedRequest, force)),
        ),
        ...(resolvedSkills.length && { skillDelivery: 'inline' as const }),
      };
    } catch (error: unknown) {
      if (admission) agentProcessManager.failSpawn(admission, error);
      throw error;
    } finally {
      if (timing && timing.namespaceResolutionMs === null) {
        timing.namespaceResolutionMs = Math.round(
          performance.now() - resolutionStartedAt,
        );
      }
    }
  };

  const namespace: AgentNamespace = {
    resolveCallerParentId,
    isLimitedChildCaller: (sessionId?: string) => {
      const rawSessionId = isMcpRequestInFlight()
        ? getCallerSessionId()?.trim() || undefined
        : sessionId?.trim() || undefined;
      return readCallerLimit(rawSessionId).limitedByChild;
    },
    hasConfiguredSpawnLane: async (ptahCliId, signal) => {
      const registry = getPtahCliRegistry?.();
      if (!registry || signal.aborted) return undefined;
      const configured = (await registry.listAgents()).find(
        (agent) => agent.id === ptahCliId,
      );
      if (signal.aborted) return undefined;
      return configured
        ? configured.enabled && configured.hasApiKey
          ? true
          : undefined
        : false;
    },
    spawnLimitModel: (request) => {
      const cli = request.ptahCliId ? 'ptah-cli' : request.cli;
      return cli && resolveModel
        ? resolveModel(
            cli,
            request.model,
            request.modelTier,
            trustedContextFacts(request),
          )
        : request.model;
    },
    resumeRecord: async (sessionId: string, cli?: SpawnAgentRequest['cli']) =>
      agentProcessManager.resumeRecord(sessionId, cli),
    // Same guard as the `ptah_agent_spawn` tool: no new agent starts while an
    // agent holds the desktop.
    spawn: async (request, force?: boolean) => {
      desktopApprovalGuard.assert('ptah_agent_spawn', request);
      return executeNamespaceSpawn(request, undefined, force);
    },
    beginSpawn: (request) => {
      desktopApprovalGuard.assert('ptah_agent_spawn', request);
      AgentSpawnEnvironment.rejectPiAuthorityFields(request);
      const {
        accountSelection: _accountSelection,
        externalOwner: _rawExternalOwner,
        routeFacts: _callerRouteFacts,
        routingSource: _callerRoutingSource,
        // Only the trusted review gateway keys a lane's spend to a workspace.
        usageWorkspaceRoot: _rawUsageWorkspaceRoot,
        ...safeRequest
      } = request;
      const rawSessionId = isMcpRequestInFlight()
        ? getCallerSessionId()?.trim() || undefined
        : request.parentSessionId?.trim() ||
          AgentSpawnEnvironment.piCall?.ownerId;
      return agentProcessManager.beginSpawn({
        ...safeRequest,
        cli: request.ptahCliId ? 'ptah-cli' : request.cli,
        workingDirectory:
          request.workingDirectory ??
          (request.resumeSessionId && AgentSpawnEnvironment.piCall
            ? AgentSpawnEnvironment.piCall.card?.folder
            : getWorkspaceRoot()),
        parentSessionId: rawSessionId
          ? resolveCallerParentId(rawSessionId)
          : undefined,
        ...(getAuthenticatedExternalOwner() && {
          externalOwner: getAuthenticatedExternalOwner(),
        }),
      });
    },
    executeSpawn: async (ticket, request, force?: boolean) => {
      try {
        desktopApprovalGuard.assert('ptah_agent_spawn', request);
        return AgentSpawnEnvironment.withSpawnAdmission(ticket, () =>
          executeNamespaceSpawn(request, ticket, force),
        );
      } catch (error) {
        agentProcessManager.failSpawn(ticket, error);
        throw error;
      }
    },
    markSpawnReplied: (ticket) => agentProcessManager.markSpawnReplied(ticket),
    failSpawn: (ticket, error) => agentProcessManager.failSpawn(ticket, error),

    status: async (agentId?) => {
      return agentProcessManager.getStatus(agentId);
    },

    read: async (agentId, tail?, offset?) => {
      // getStatus() already refuses an agent that exists but belongs to
      // another workspace (and an unknown id) with the same clear message.
      // readOutput() itself has no such check: without this, a caller
      // recommended to fall back to a read (there is no completion push)
      // could read another workspace's stdout/stderr.
      agentProcessManager.getStatus(agentId);
      return agentProcessManager.readOutput(agentId, tail, offset);
    },

    message: async (
      agentId,
      message,
      delivery,
      allowPartialTurnLoss,
      idempotencyKey,
    ) => {
      desktopApprovalGuard.assert('ptah_agent_message', { agentId });
      if (!AgentId.validate(agentId))
        throw new AgentMessageError('not_found', 'Agent not found.');
      if (AgentSpawnEnvironment.piCall) {
        // Durable envelope retries cannot carry the gate's per-instruction lease.
        return agentProcessManager.sendToAgent(
          agentId,
          message,
          delivery,
          undefined,
          allowPartialTurnLoss,
        );
      }
      const coordinator = deps.getMessageCoordinator?.();
      if (coordinator) {
        const caller = mcpMessageSender();
        // An agent caller without a verified binding is never attributed by URL.
        if (!caller) return identityMissingOutcome(AgentId.from(agentId));
        const request = {
          agentId: AgentId.from(agentId),
          message,
          delivery,
          allowPartialTurnLoss,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        };
        return caller.lane
          ? coordinator.send(request, caller.sender, caller.lane)
          : coordinator.send(request, caller.sender);
      }
      // Without a coordinator no lane policy can run, so a lane or unproven
      // agent caller fails closed; only parent and user callers fall back.
      const fallbackCaller = mcpMessageSender();
      if (!fallbackCaller) return identityMissingOutcome(AgentId.from(agentId));
      if (fallbackCaller.lane) {
        return {
          mode: 'unsupported',
          reasonCode: 'delivery-refused',
          detail: 'delivery-refused',
          requestedAgentId: AgentId.from(agentId),
        };
      }
      // The outcome is RETURNED, not swallowed: `unsupported` means nothing
      // was delivered and `interrupt-resume` means a turn's partial work was
      // discarded. A `void` return would have made both look like a success.
      return agentProcessManager.sendToAgent(
        agentId,
        message,
        delivery,
        undefined,
        allowPartialTurnLoss,
      );
    },
    messageStatus: async (agentId, messageId) => {
      if (!AgentId.validate(agentId))
        throw new AgentMessageError('not_found', 'Agent not found.');
      if (AgentSpawnEnvironment.piCall) {
        agentProcessManager.getStatus(agentId);
        return agentProcessManager.getAgentMessageStatus(agentId, messageId);
      }
      const coordinator = deps.getMessageCoordinator?.();
      const viewer = mcpStatusViewer();
      if (viewer === null)
        throw new AgentMessageError('not_found', 'Message receipt not found.');
      if (!coordinator) {
        // No coordinator means no viewer scoping: a lane caller sees nothing.
        if (viewer)
          throw new AgentMessageError(
            'not_found',
            'Message receipt not found.',
          );
        return agentProcessManager.getAgentMessageStatus(agentId, messageId);
      }
      return viewer
        ? coordinator.getReceipt(AgentId.from(agentId), messageId, viewer)
        : coordinator.getReceipt(AgentId.from(agentId), messageId);
    },
    control: async (agentId, messageId, action, confirmDuplicateRisk) => {
      // A retry sends the message again and is refused while an agent holds
      // the desktop; a cancel passes.
      desktopApprovalGuard.assert('ptah_agent_message_control', { action });
      if (!AgentId.validate(agentId))
        throw new AgentMessageError('not_found', 'Agent not found.');
      if (AgentSpawnEnvironment.piCall) {
        // Pi messages have no envelope, so the coordinator does not know them.
        // getStatus refuses a lane of another chat.
        agentProcessManager.getStatus(agentId);
        if (
          action !== 'cancel' ||
          !agentProcessManager.cancelPendingAgentMessage(agentId, messageId)
        )
          throw new AgentMessageError(
            'not_found',
            'The message is not pending, so it cannot be cancelled.',
          );
        return agentProcessManager.getAgentMessageStatus(agentId, messageId);
      }
      const coordinator = deps.getMessageCoordinator?.();
      if (!coordinator) {
        throw new Error(
          'Message retry and cancel are unavailable: no message coordinator is wired into this host.',
        );
      }
      // The actor comes from the verified caller binding, never the URL, so a
      // caller acts only on messages it sent. Absent or unverified identity throws.
      const actor = mcpControlActor();
      return action === 'retry'
        ? coordinator.retry(AgentId.from(agentId), messageId, actor, {
            confirmDuplicateRisk,
          })
        : coordinator.cancel(AgentId.from(agentId), messageId, actor);
    },
    ack: async (messageId, state, note) => {
      // The acknowledging lane is the credential's agent, never an argument.
      const callerAgentId = mcpAckCallerAgentId();
      if (!callerAgentId)
        return { ok: false, messageId, code: 'unattributed-caller' };
      const coordinator = deps.getMessageCoordinator?.();
      if (!coordinator) {
        throw new Error(
          'Message acknowledgment is unavailable: no message coordinator is wired into this host.',
        );
      }
      return coordinator.acknowledge(
        { messageId, state, ...(note ? { note } : {}) },
        { agentId: callerAgentId },
      );
    },

    report: async (input) => {
      if (!deliverAgentReport) {
        // Absent wiring is a clear error, never a silent no-op — the same rule
        // `harness-namespace.builder.ts` follows for its optional
        // collaborators. A `delivered: false` here would be indistinguishable
        // from a refusal the agent could act on.
        throw new Error(
          'Agent reporting is unavailable: no report router is wired into this ' +
            'host. Register the CLI agent runtime container before building the ' +
            'Ptah API.',
        );
      }
      return deliverAgentReport(input);
    },

    stop: async (agentId) => {
      return agentProcessManager.stop(agentId);
    },

    list: async () => {
      const cliResults = await cliDetectionService.detectAll();
      const disabledClis = getDisabledClis?.() ?? [];
      // Disabled CLIs are MARKED, not dropped. `spawn` rejects an explicit
      // `cli` that is disabled, so omitting them here left the caller
      // discovering the restriction only by failing a spawn.
      const enabledCliResults: CliDetectionResult[] =
        disabledClis.length > 0
          ? cliResults.map((c) =>
              disabledClis.includes(c.cli) ? { ...c, disabled: true } : c,
            )
          : cliResults;

      const registry = getPtahCliRegistry?.();
      let merged: CliDetectionResult[];
      if (!registry) {
        merged = enabledCliResults;
      } else {
        try {
          const ptahCliAgents = await registry.listAgents();
          const ptahCliResults: CliDetectionResult[] = ptahCliAgents
            .filter((a) => a.enabled && a.hasApiKey)
            .map((a) => ({
              cli: 'ptah-cli' as const,
              installed: true,
              messagingMode: 'queue',
              ptahCliId: a.id,
              ptahCliName: a.name,
              providerName: a.providerName,
              providerId: a.providerId,
              ...PTAH_CLI_ROLE_DELIVERY,
            }));

          merged = [...enabledCliResults, ...ptahCliResults];
        } catch {
          merged = enabledCliResults;
        }
      }
      // The row builder is the one place family is computed (TASK_2026_646,
      // SC-5): every row the list returns groups under the key the outcome
      // pipeline reports this lane under. Rows a host builds by hand carry
      // no family until they pass through here.
      const withFamily: CliDetectionResult[] = merged.map((r) => ({
        ...r,
        family: laneFamilyOf(r),
      }));
      const preferredOrder = getPreferredAgentOrder?.() ?? [];
      if (preferredOrder.length > 0) {
        const rankMap = new Map<string, number>();
        preferredOrder.forEach((entry, idx) => rankMap.set(entry, idx + 1));
        const getIdentifier = (r: CliDetectionResult): string =>
          r.cli === 'ptah-cli' && r.ptahCliId ? r.ptahCliId : r.cli;
        withFamily.sort((a, b) => {
          const rankA =
            rankMap.get(getIdentifier(a)) ?? Number.MAX_SAFE_INTEGER;
          const rankB =
            rankMap.get(getIdentifier(b)) ?? Number.MAX_SAFE_INTEGER;
          return rankA - rankB;
        });
        return withFamily.map((r) => ({
          ...r,
          preferredRank: rankMap.get(getIdentifier(r)) ?? 0,
        }));
      }
      return withFamily.map((r) => ({ ...r, preferredRank: 0 }));
    },

    limits: async (rows, options) => {
      if (!getLaneLimits) return undefined;
      // The evidence keys are this namespace's own; the lookup never sees
      // them, so a call without them reaches it exactly as before.
      const { includeLocalEvidence, recentWindowMs, ...lookupOptions } =
        options ?? {};
      const results = await lookupLaneLimits(
        getLaneLimits,
        rows,
        options === undefined ? undefined : lookupOptions,
      );
      if (!includeLocalEvidence) return results;
      return attachLaneEvidence(
        results,
        {
          getOutcomeReader: getLaneOutcomeReader,
          listAgentRecords: () => {
            const records = agentProcessManager.getStatus();
            return Array.isArray(records) ? records : [records];
          },
          // Scopes stop-record evidence to this call's workspace, the same
          // root the outcome reader uses, so another workspace's stop never
          // feeds this lane's verdict (PR #1680 round-5 follow-up). Unlike
          // `getWorkspaceRoot()`, this has no `os.homedir()` fallback: an
          // unscoped call (nothing resolves) must stay unscoped here too,
          // not start matching stops against a home directory nothing is
          // ever stamped with.
          workspaceRoot: getScopedWorkspaceRoot?.(),
          logger,
        },
        {
          now: Date.now(),
          windowMs: recentWindowMs,
          healthBreakerEnabled: isHealthBreakerEnabled?.() ?? true,
        },
      );
    },

    listRoles: async () => {
      return listAgentRoles ? listAgentRoles(getWorkspaceRoot()) : [];
    },

    // One event-driven wait (TASK_2026_597, D13): it settles on the lane's
    // `agent:exited` event, with no polling loop behind it.
    waitFor: async (agentId, options?) => {
      // Normalised here, the same way `waitForAgents` clamps it, so the
      // timeout named in the error below is the wait that actually ran.
      const requested = options?.timeout ?? MAX_AGENT_WAIT_MS;
      const timeoutMs =
        typeof requested === 'number' && requested > 0
          ? Math.min(Math.floor(requested), MAX_AGENT_WAIT_MS)
          : 0;
      // The `execute_code` run's signal: a caller that stops waiting ends
      // this wait now instead of at its timer.
      const result = await agentProcessManager.waitForAgents(
        [agentId],
        'all',
        timeoutMs,
        getExecutionAbortSignal(),
      );
      const entry = result.entries[0];
      if (result.cancelled && entry?.state !== 'exited') {
        throw new Error(
          `waitFor cancelled for agent ${agentId}: the caller stopped ` +
            'waiting. The agent keeps running.',
        );
      }
      if (entry?.state === 'exited') {
        return entry.info;
      }
      if (entry?.state === 'running') {
        throw new Error(
          `waitFor timed out after ${timeoutMs}ms for agent ${agentId}: it is ` +
            `still ${entry.info?.status === 'starting' ? 'starting' : 'running'}. ` +
            'Call waitFor again to keep waiting.',
        );
      }
      // `not_found` or `other_workspace`: `getStatus` throws the established
      // message for each (the `Agent not found: <id>` prefix callers match
      // on, or the "exists but belongs to another workspace" one). The throw
      // below is reached only if the record appeared in between.
      agentProcessManager.getStatus(agentId);
      throw new Error(`Agent not found: ${agentId}`);
    },

    waitForAgents: async (agentIds, mode, timeoutMs, signal) =>
      agentProcessManager.waitForAgents(agentIds, mode, timeoutMs, signal),

    // The `ptah_lane_usage` report as an object (TASK_2026_2405, U12): the
    // same parse, match, lookup and render as the MCP tool.
    usage: (args) => runLaneUsage(args, namespace),
  };
  commonSpawnMethods.add(namespace.spawn);
  commonSpawnMethods.add(namespace.executeSpawn);
  // A limited child sees, and so ranks and routes, only the lanes that it may start.
  const listAllLanes = namespace.list;
  namespace.list = async () => {
    const rows = await listAllLanes();
    const rawSessionId = isMcpRequestInFlight()
      ? getCallerSessionId()?.trim() || undefined
      : undefined;
    if (!readCallerLimit(rawSessionId).limitedByChild) return rows;
    return rows.filter(
      (row) => limitedChildLaneRefusal(row.cli, true) === undefined,
    );
  };
  return namespace;
}
