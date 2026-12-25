/**
 * `ptah.route` namespace (TASK_2026_646, part A §8).
 *
 * `decide` resolves `LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE` on every
 * call. Hosts do not call `registerLaneRoutingServices` until Batch 30, so
 * this is a locator, not an `@inject` on a class a host constructs today.
 * An unregistered service throws {@link RoutingUnavailableError} (F9)
 * before any agent I/O.
 */
import {
  applicableLimits,
  classifyOwnerModelLimits,
  DEFAULT_LANE_HEALTH_POLICY,
  FRESHNESS_MS,
  laneBillingMode,
  MODEL_POOLS,
  modelPoolKeys,
  NEAR_LIMIT_PERCENT,
  usedPercent,
  type CliDetectionResult,
  type LaneLimitState,
  type LanePoolState,
  type LaneStateContext,
  type RoutingBypassEvent,
  type SpawnRoutingPolicy,
} from '@ptah-extension/shared';
import {
  DEFAULT_SPAWN_ROUTING_POLICY,
  gatePinAttestationKey,
  LANE_ROUTING_TOKENS,
  RouteDecideArgsSchema,
  withIgnoredLanePins,
  type UserLaneIdentity,
  type UserLanePinRegistry,
  type RouteLaneSelector,
  selectLimitWindow,
  type RouteLimitEvidence,
  type RouteCandidateSource,
  type RouteDecideArgs,
  toPreflightWire,
  type RouteDecideWire,
  type RouteDecideService,
  type HostRoutingSetting,
  type RoutingBypassRecorderPort,
} from '@ptah-extension/lane-routing';
import type { AgentNamespace } from '../types';
import {
  bindSpawnRouteToAgent,
  spawnLaneInRows,
  type SpawnRouteReader,
} from '../mcp-core/spawn-route-resolver';
import { GatePinPolicyRefusal } from '../mcp-core/gate-pin-policy-refusal';
import { effectiveLaneState, type AgentLimit } from '../mcp-core/agent-limit.formatter';
import { composeEffectiveToolList, type EffectiveToolListDependencies } from '../mcp-core/effective-tool-list';
import { laneMcpTokenCapability, type SessionChildEligibility } from '@ptah-extension/cli-agent-runtime';

/** F9. The skill treats this sentence as "tool not listed". */
export const ROUTING_UNAVAILABLE_MESSAGE =
  "routing is not available in this host; use the skill's rule tables";

export class RoutingUnavailableError extends Error {
  constructor() {
    super(ROUTING_UNAVAILABLE_MESSAGE);
    this.name = 'RoutingUnavailableError';
  }
}

/**
 * The two container methods this namespace uses. `DependencyContainer`
 * satisfies it. `isRegistered(token, true)` includes parent containers.
 */
export interface RouteServiceLocator {
  isRegistered(token: symbol, recursive?: boolean): boolean;
  resolve<T>(token: symbol): T;
}

export interface RouteNamespace extends Partial<SpawnRouteReader> {
  markPrimaryDispatched?: RouteDecideService['markPrimaryDispatched'];
  recordBypass?(event: RoutingBypassEvent): void;
  /** Counts an audit event the dispatcher could not build (R2-8). */
  noteBypassDropped?(): void;
  decide(
    args: RouteDecideArgs,
    context?: { readonly sessionKey?: string; readonly deadlineAtMs?: number },
  ): Promise<RouteDecideWire>;
}

export interface RouteNamespaceDependencies {
  readonly agent: Pick<AgentNamespace, 'list' | 'limits' | 'listRoles' | 'hasConfiguredSpawnLane'>;
  /** Lazy caller-bound child eligibility; absent hosts offer no child session. */
  readonly childSession?: {
    canStart(): SessionChildEligibility;
    /** True when the caller session is pinned to a named account (do-args). */
    isNamedAccountParent?(): Promise<boolean>;
  };
  readonly hasIDECapabilities: boolean;
  readonly isUserPinRecordingActive?: () => boolean;
  readonly readUserLaneInventory?: () => readonly UserLaneIdentity[];
  readonly readSpawnRoutingPolicy?: SpawnRouteReader['readSpawnRoutingPolicy'];
  /** Read on every call. Absent or unregistered → F9, and no agent I/O. */
  readonly container: RouteServiceLocator | undefined;
}

type RouteAgent = RouteNamespaceDependencies['agent'];

/**
 * `RouteDecideService` when the host has registered it. `undefined` when
 * the container is missing or the token is not registered. Does not throw
 * for the unregistered case.
 */
export function resolveRouteDecideService(
  container: RouteServiceLocator | undefined,
): RouteDecideService | undefined {
  if (!container) return undefined;
  const token = LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE;
  if (!container.isRegistered(token, true)) return undefined;
  return container.resolve<RouteDecideService>(token);
}

/**
 * Limit-map key. Same rule as lane-routing's `laneCandidateId`: `ptahCliId`
 * for a Ptah CLI row that has one, otherwise `cli`. That helper is not on
 * the public barrel.
 */
function limitKey(row: Pick<CliDetectionResult, 'cli' | 'ptahCliId'>): string {
  if (row.cli === 'ptah-cli' && row.ptahCliId) return row.ptahCliId;
  return row.cli;
}

type RouteLimitWindow = NonNullable<RouteLimitEvidence['window']>;
type RecentLimitInputs = NonNullable<
  Awaited<ReturnType<NonNullable<RouteCandidateSource['recentLimitInputs']>>>
> extends ReadonlyMap<string, infer V> ? V : never;

export function laneLimitWindow(
  entry: Pick<AgentLimit, 'state'>,
  now: number,
  burnRatePenalty = true,
): RouteLimitWindow | undefined {
  const windows: RouteLimitWindow[] = [];
  for (const { state, window } of entry.state.windows) {
    if (window.disabled || state === 'estimate-only') continue;
    const active = state === 'ok' || state === 'near-limit' || state === 'limit-reached' || state === 'not-confirmed';
    const percent = active || state === 'aged' ? usedPercent(window.used) : undefined;
    const usedPct = percent === undefined ? null : Math.max(0, percent);
    const resetsAt = state === 'reset-usage-unknown' && (window.resetsAt ?? 0) <= now ? null : window.resetsAt ?? null;
    if (usedPct === null && resetsAt === null) continue;
    // Facts and pool scoring recompute burn from kind or duration. Aged usage is display-only.
    windows.push({
      name: window.label, usedPct, resetsAt,
      ...(state !== 'aged' && { kind: window.kind }),
      ...(active && window.durationMins !== undefined && { durationMins: window.durationMins }),
    });
  }
  return selectLimitWindow(windows, now, burnRatePenalty);
}

/** Last-7-day API-key spend in USD (display only), or undefined when not known. */
function recentSpendOf(
  snapshot: Pick<AgentLimit, 'snapshot'>['snapshot'],
): number | undefined {
  const spend = snapshot?.apiKeyUsage;
  if (spend?.availability !== 'available' || !spend.periods) return undefined;
  return spend.periods['7d'].knownCostMicroUsd / 1_000_000;
}

/** One model pool's state, tagged so its own local evidence verdict applies. */
function poolState(
  owner: NonNullable<AgentLimit['owner']>,
  snapshot: NonNullable<AgentLimit['snapshot']>,
  key: string,
  context: LaneStateContext,
): LanePoolState {
  return {
    ...classifyOwnerModelLimits(owner, snapshot, key, context),
    poolKey: key,
    label: MODEL_POOLS[owner.providerId]?.[key]?.label ?? key,
  };
}

export function buildRouteCandidateSource(
  agent: RouteAgent,
  readListDeps?: () => EffectiveToolListDependencies | null,
  childSession?: {
    canStart(): SessionChildEligibility;
    isNamedAccountParent?(): Promise<boolean>;
  },
  now: () => number = Date.now,
): RouteCandidateSource {
  const limitEvidence: NonNullable<RouteCandidateSource['limitEvidence']> = async (rows, options) => {
    // Local evidence on, like `ptah_agent_list`: a lane that list shows AT
    // LIMIT from a recent usage-limit failure (error-derived) must read the
    // same state here, or spawn and roster ranking offer it (issue #1734, O1).
    const { burnRatePenalty, ...readOptions } = options ?? {};
    const listed = await agent.limits?.(rows, {
      ...readOptions,
      allowCliFallback: true,
      background: true,
      includeLocalEvidence: true,
    });
    if (listed === undefined) return null;
    const map = new Map<string, RouteLimitEvidence>();
    const checkedAt = now();
    for (const entry of listed) {
      const { owner, snapshot } = entry;
      const context = { now: checkedAt, nearLimitPercent: NEAR_LIMIT_PERCENT, freshnessMs: FRESHNESS_MS };
      const modelLimits = owner && snapshot && applicableLimits(snapshot, undefined).poolAlternatives?.length
        ? {
            owner,
            snapshot,
            context,
            pools: modelPoolKeys(owner.providerId).map((key) => {
              const scoped = { ...entry, state: poolState(owner, snapshot, key, context) };
              const window = laneLimitWindow(scoped, checkedAt, burnRatePenalty);
              return {
                key,
                label: MODEL_POOLS[owner.providerId]?.[key]?.label ?? key,
                // Include local error-derived blocks for this pool.
                state: effectiveLaneState(scoped, checkedAt),
                ...(window === undefined ? {} : { window }),
              };
            }),
          }
        : undefined;
      const window = laneLimitWindow(entry, checkedAt, burnRatePenalty);
      const billing = laneBillingMode(entry.snapshot);
      const recentSpendUsd = recentSpendOf(entry.snapshot);
      map.set(limitKey(entry.row), {
        state: effectiveLaneState(entry, checkedAt),
        lookup: entry.lookup,
        status: entry.snapshot?.status ?? null,
        readAt: entry.snapshot?.readAt ?? null,
        ...(modelLimits === undefined ? {} : { modelLimits }),
        ...(window === undefined ? {} : { window }),
        ...(billing === 'unknown' ? {} : { billing }),
        ...(recentSpendUsd === undefined ? {} : { recentSpendUsd }),
      });
    }
    return map;
  };
  // R21: the outcome rows and stops `agent.limits` reads for its local
  // evidence; the router applies the shared verdict to them itself.
  const recentLimitInputs: NonNullable<RouteCandidateSource['recentLimitInputs']> = async (
    rows,
    { windowMs, ...options },
  ) => {
    const listed = await agent.limits?.(rows, {
      ...options,
      allowCliFallback: true,
      background: true,
      includeLocalEvidence: true,
      // Health reads its own lookback: ask for the longer of the two.
      recentWindowMs: Math.max(windowMs, DEFAULT_LANE_HEALTH_POLICY.lookbackMs),
    });
    if (listed === undefined) return null;
    const map = new Map<string, RecentLimitInputs>();
    for (const entry of listed) {
      const evidence = entry.localEvidence;
      if (evidence === undefined || 'unavailable' in evidence) continue;
      map.set(limitKey(entry.row), {
        outcomes: evidence.recentOutcomes,
        // Every usage-limit stop the shared verdict reads, so a newer stop
        // of another reason cannot hide an earlier block with a future reset.
        stops: evidence.usageLimitStops ?? [],
      });
    }
    return map;
  };
  return {
    childSessionEligible: () => childSession?.canStart().ok === true,
    namedAccountParent: childSession?.isNamedAccountParent
      ? () => childSession.isNamedAccountParent?.() ?? Promise.resolve(false)
      : undefined,
    rows: async () => {
      const rows = [...await agent.list()];
      const rowsById = new Map(rows.map(row => [limitKey(row), row]));
      return Object.defineProperty(rows, 'rowsById', { value: rowsById });
    },

    limits: async (rows, options) => {
      const evidence = await limitEvidence(rows, options);
      if (evidence === null) return null;
      const states = new Map<string, LaneLimitState>();
      for (const [id, entry] of evidence) states.set(id, entry.state);
      return states;
    },
    limitEvidence,
    recentLimitInputs,

    // A rejection stays a rejection. Gather records "roles unavailable"
    // and still offers built-in roles. Swallowing it as [] would hide that.
    roles: () => agent.listRoles(),

    tools: async (candidate, phase, rowsById) => {
      const capability = candidate.kind === 'lane'
        ? laneMcpTokenCapability(candidate.cli)
        : 'privileged';
      if (capability === null) return [];
      if (candidate.kind === 'lane') {
        const row = rowsById?.get(candidate.id);
        if (row?.manifest?.mcp.state === 'unsupported') return [];
        if (row?.manifest?.mcp.state !== 'supported') return null;
      }
      // An absent host config cannot prove the list matches tools/list.
      const effectiveListDeps = readListDeps?.();
      if (effectiveListDeps == null) return null;
      return composeEffectiveToolList(
        candidate.kind === 'lane' ? { kind: 'agent' } : { kind: 'session' },
        'coding',
        capability,
        { kind: candidate.kind === 'lane' ? 'agent' : 'session',
          capability,
          phaseKind: phase.kind,
          disallowedTools: phase.toolProfile?.disallowedTools ?? [],
        },
        effectiveListDeps,
      ).map((tool) => tool.name);
    },
  };
}

export function buildRouteNamespace(
  deps: RouteNamespaceDependencies,
): RouteNamespace {
  const service = () => {
    const resolved = resolveRouteDecideService(deps.container);
    if (!resolved) throw new RoutingUnavailableError();
    return resolved;
  };
  const candidateSource = () => buildRouteCandidateSource(deps.agent, () => {
    const token = LANE_ROUTING_TOKENS.HOST_ROUTING_SETTING;
    if (!deps.container?.isRegistered(token, true)) return null;
    const setting = deps.container.resolve<Pick<HostRoutingSetting, 'disabledMcpNamespaces'>>(token);
    const disabledMcpNamespaces = setting.disabledMcpNamespaces();
    return disabledMcpNamespaces === null
      ? null
      : { hasIDECapabilities: deps.hasIDECapabilities, disabledMcpNamespaces };
  }, deps.childSession);
  const recordingActive = deps.isUserPinRecordingActive?.() === true;
  const readInventory = () => deps.readUserLaneInventory?.() ?? [];
  const verifyUserPin = (
    callerSessionId: string | undefined,
    selector: RouteLaneSelector,
    inventory: readonly UserLaneIdentity[],
  ): 'named' | 'not-named' => {
    const token = LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY;
    if (!callerSessionId || !deps.container?.isRegistered(token, true)) return 'not-named';
    const id = 'cli' in selector ? selector.cli : selector.ptahCliId;
    const matches = inventory.filter((lane) => lane.id === id);
    const [lane] = matches;
    if (matches.length !== 1 || !lane || lane.cli !== ('cli' in selector ? selector.cli : undefined)) {
      return 'not-named';
    }
    return deps.container.resolve<UserLanePinRegistry>(token).verify([callerSessionId], lane, inventory);
  };
  const routeNamespace: RouteNamespace = {
    ...(recordingActive && {
      verifyUserPin: (callerSessionId: string | undefined, selector: RouteLaneSelector) =>
        verifyUserPin(callerSessionId, selector, readInventory()),
    }),
    // Code Mode and the MCP tool share this boundary: validate strict args,
    // enforce gate pin policy once, strip pinReason before storage/model calls,
    // discard caller proof fields, and decode pre-flight proposals (R18.1, PR4 A1).
    decide: async (args, context) => {
      const parsed = RouteDecideArgsSchema.safeParse(args);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((issue) => `${issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)'}: ${issue.message}`)
          .join('; ');
        throw new Error(`Invalid route decide arguments: ${issues}`);
      }
      const safeContext = context
        ? {
            ...(context.sessionKey !== undefined ? { sessionKey: context.sessionKey } : {}),
            ...(context.deadlineAtMs !== undefined ? { deadlineAtMs: context.deadlineAtMs } : {}),
          }
        : undefined;
      let forwardedArgs: RouteDecideArgs = parsed.data;
      let validatedGatePins: Set<string> | undefined;
      const ignoredPins = new Map<string, string>();
      if (parsed.data.stage === 'gate-0.1' && parsed.data.pins && parsed.data.pins.length > 0) {
        let policy: SpawnRoutingPolicy = DEFAULT_SPAWN_ROUTING_POLICY;
        try {
          const read = deps.readSpawnRoutingPolicy?.();
          if (read === 'off' || read === 'advise' || read === 'enforce') policy = read;
        } catch {
          policy = DEFAULT_SPAWN_ROUTING_POLICY;
        }
        // The schema has checked duplicate phases on the original pin list.
        const inventory = policy === 'enforce' && recordingActive ? readInventory() : undefined;
        const pins = parsed.data.pins.flatMap((pin) => {
          if (!inventory) return [pin];
          const { executor } = pin;
          const exact = inventory.find((lane) => lane.id === executor);
          if (!exact && (executor === 'child-session' || executor.startsWith('subagent:'))) return [pin];
          // A generic Ptah CLI selector can identify a lane only when unique.
          // Forward its verified ID so a later candidate read cannot change the target.
          const candidates = !exact && executor === 'ptah-cli' ? inventory.filter((lane) => !lane.cli) : [];
          const lane = exact ?? (candidates.length === 1 ? candidates[0] : undefined);
          if (lane) {
            const selector = lane.cli ? { cli: lane.cli } : { ptahCliId: lane.id };
            if (verifyUserPin(safeContext?.sessionKey, selector, inventory) === 'named') {
              return [{ ...pin, executor: lane.id }];
            }
          }
          ignoredPins.set(pin.phaseId, lane?.id ?? executor);
          return [];
        });
        for (const pin of pins) {
          if (policy === 'enforce' && pin.pinReason === undefined) {
            throw new GatePinPolicyRefusal(
              `Gate pin for phase "${pin.phaseId}" (${pin.executor}) requires a pinReason under enforce policy.`,
            );
          }
          if (pin.pinReason !== undefined) {
            validatedGatePins ??= new Set<string>();
            validatedGatePins.add(gatePinAttestationKey(pin.phaseId, pin.executor));
          }
        }
        forwardedArgs = {
          ...parsed.data,
          pins: pins.map(({ pinReason: _reason, ...pin }) => pin),
        };
      }
      const result = await service().decide(
        forwardedArgs,
        candidateSource(),
        validatedGatePins !== undefined
          ? { ...safeContext, validatedGatePins }
          : safeContext,
      );
      if (result.stage === 'pre-flight') return toPreflightWire(result);
      return ignoredPins.size ? withIgnoredLanePins(result, ignoredPins) : result;
    },
    readSpawnRoutingPolicy: deps.readSpawnRoutingPolicy,
    get fallbackAllowed(): RouteNamespace['fallbackAllowed'] {
      const resolved = resolveRouteDecideService(deps.container);
      return resolved?.fallbackAllowed?.bind(resolved);
    },
    get markPrimaryDispatched(): RouteNamespace['markPrimaryDispatched'] {
      const resolved = resolveRouteDecideService(deps.container);
      return resolved?.markPrimaryDispatched?.bind(resolved);
    },
    get recordBypass(): RouteNamespace['recordBypass'] {
      const token = LANE_ROUTING_TOKENS.ROUTING_BYPASS_RECORDER;
      if (!deps.container?.isRegistered(token, true)) return undefined;
      const recorder = deps.container.resolve<RoutingBypassRecorderPort>(token);
      return recorder.record.bind(recorder);
    },
    get noteBypassDropped(): RouteNamespace['noteBypassDropped'] {
      const token = LANE_ROUTING_TOKENS.ROUTING_BYPASS_RECORDER;
      if (!deps.container?.isRegistered(token, true)) return undefined;
      const recorder = deps.container.resolve<RoutingBypassRecorderPort>(token);
      return recorder.noteDropped?.bind(recorder);
    },
    async hasSpawnLane(selector, signal) {
      if (selector.ptahCliId && deps.agent.hasConfiguredSpawnLane) {
        return deps.agent.hasConfiguredSpawnLane(selector.ptahCliId, signal);
      }
      const rows = await deps.agent.list();
      if (signal.aborted) return undefined;
      const match = spawnLaneInRows(rows, selector);
      // Combined lists can omit provider rows if registration failed.
      return selector.ptahCliId && match === false ? undefined : match;
    },
    get spawnContext(): SpawnRouteReader['spawnContext'] | undefined {
      const resolved = resolveRouteDecideService(deps.container);
      return resolved?.spawnContext?.bind(resolved);
    },
    get rankForSpawn(): SpawnRouteReader['rankForSpawn'] | undefined {
      const resolved = resolveRouteDecideService(deps.container);
      if (!resolved?.rankForSpawn) return undefined;
      return (args, captureRows) => {
        const source = candidateSource();
        return resolved.rankForSpawn(args, {
          ...source,
          rows: async (...options) => {
            const rows = await source.rows(...options);
            captureRows?.(rows);
            return rows;
          },
        });
      };
    },
    get spawnFacts(): SpawnRouteReader['spawnFacts'] | undefined {
      const resolved = resolveRouteDecideService(deps.container);
      return resolved?.spawnFacts?.bind(resolved);
    },
    get sessionPhaseContext(): SpawnRouteReader['sessionPhaseContext'] | undefined {
      const resolved = resolveRouteDecideService(deps.container);
      return resolved?.sessionPhaseContext?.bind(resolved);
    },
    get routeOwnership(): SpawnRouteReader['routeOwnership'] | undefined {
      const resolved = resolveRouteDecideService(deps.container);
      return resolved?.routeOwnership?.bind(resolved);
    },
  };
  if (deps.agent && typeof deps.agent === 'object') {
    bindSpawnRouteToAgent(deps.agent, routeNamespace);
  }
  return routeNamespace;
}
