/**
 * `ptah_lane_usage` report (TASK_2026_2405, Component 5): a pure renderer from
 * `ptah.agent.limits` results with local evidence to one compact JSON report.
 *
 * Wording is shared with `ptah_agent_list` (U6): `statusLines` is
 * `formatLimitStatusLines`, an unknown lane's `why` is `unknownCause`, and an
 * evidence-blocked lane's `why` starts with the list's `blockedColumn` text.
 * Unknown window fields pass through untouched (R1). Owner keys are never
 * emitted, only labels.
 */
import {
  currentLaneLimitVerdict,
  formatToolSourceText,
  groupAlternatives,
  usedPercent,
  windowObservedAt,
  worstLaneLimitVerdict,
  type ClassifiedWindow,
  type LaneLimitBasis,
  type LaneLimitState,
  type LaneLimitVerdict,
  type LanePoolState,
  type PlanWindowKind,
} from '@ptah-extension/shared';
import { countTokensPiecewise } from '@ptah-extension/tool-output-reducers';
import type { LaneLocalEvidence } from '../../agent-limit-evidence.types';
import { engineOf } from '../../namespace-builders/agent-limit-evidence';
import {
  blockedColumn,
  effectiveLaneState,
  formatLimitColumn,
  formatLimitStatusLines,
  laneBlock,
  laneHealthBlock,
  rowName,
  unknownCause,
  type AgentLimit,
} from '../agent-limit.formatter';
import { LANE_USAGE_RESULT_BUDGET } from '../tool-result-budget';

const MAX_OWNER_EVIDENCE = 3;
const MAX_FAILURE_MODELS = 3;

export interface LaneUsageRenderOptions {
  /** When the request started; a reading at or after it is `refreshed`. */
  readonly startedAt: number;
  readonly now: number;
  readonly refresh: boolean;
  readonly windowHours: number;
  readonly unmatched: readonly string[];
  /**
   * True when the caller named `lanes`: only those lanes were looked up, so
   * no other lane can be suggested as an alternative.
   */
  readonly filtered?: boolean;
}

export interface LaneUsageWindow {
  readonly label: string;
  /** Percent used, rounded; `null` when unknown. */
  readonly used: number | null;
  readonly resetsAt: string | null;
  readonly state: string;
  readonly provenance: string;
  readonly ageSec: number;
}

export interface LaneUsagePool {
  readonly key: string;
  readonly label: string;
  readonly verdict: LaneLimitState;
  readonly basis: LaneLimitBasis;
  readonly why: string;
  readonly windows: readonly LaneUsageWindow[];
}

export interface LaneUsageLocal {
  /** Absent when outcome evidence is unavailable (only source spend shows). */
  readonly usageLimitFailures?: {
    readonly count: number;
    readonly lastAt?: string;
    readonly models?: readonly string[];
  };
  readonly lastStop?: {
    readonly stopReason: string;
    readonly stopResetAt?: string;
    readonly stopWindowKind?: PlanWindowKind;
    readonly at: string;
  };
  readonly lastSuccessAt?: string;
  readonly spend?: {
    readonly tokens: number;
    readonly costUsd: number;
    /** Request count, for a source that meters requests. */
    readonly requests?: number;
    /** Start of the evidence window; lane-outcomes spend only. */
    readonly since?: string;
    /** The usage source's own aggregation range, when it gives one. */
    readonly range?: string;
    /** When the usage source was read; local-cli and provider-api only. */
    readonly observedAt?: string;
    readonly source: 'local-cli' | 'provider-api' | 'lane-outcomes';
  };
}

export interface LaneUsageLane {
  readonly lane: string;
  readonly name: string;
  /** Set only when true: `agentOrchestration.disabledClis` lists the lane. */
  readonly disabled?: true;
  /** Set only when false: the lane's CLI is not installed. */
  readonly installed?: false;
  readonly verdict: LaneLimitState;
  readonly basis: LaneLimitBasis;
  readonly why: string;
  /** The plan window the local evidence that supplied the reset named, when known. */
  readonly limitWindowKind?: PlanWindowKind;
  readonly statusLines: readonly string[];
  readonly windows?: readonly LaneUsageWindow[];
  readonly pools?: readonly LaneUsagePool[];
  readonly source?: {
    readonly label: string;
    readonly readAt?: string;
    readonly ageSec?: number;
    readonly stale: boolean;
    readonly staleSince?: string;
  };
  readonly read: {
    readonly lookup: string;
    readonly status?: string;
    readonly statusReason?: string;
    readonly unavailableReason?: string;
    readonly cache: 'refreshed' | 'cached' | 'none';
  };
  readonly owner?: {
    readonly label?: string;
    readonly evidence?: readonly {
      readonly source: string;
      readonly observedAt: string;
      readonly resetsAt?: string;
      readonly modelScope?: string;
    }[];
    readonly cooldownUntil?: string;
  };
  readonly local?: LaneUsageLocal;
  readonly localEvidence?: 'unavailable';
  readonly suggestedAction: string;
}

export interface LaneUsageReport {
  readonly generatedAt: string;
  readonly refreshed: boolean;
  readonly windowHours: number;
  readonly lanes: readonly LaneUsageLane[];
  readonly alternatives: {
    readonly confirmedRoom: readonly string[];
    readonly nearLimit: readonly string[];
    readonly unknown: readonly string[];
    readonly atLimit: readonly string[];
  };
  readonly unmatched?: readonly string[];
  /** Set when `lanes` filtered the roster: `alternatives` covers only those lanes. */
  readonly alternativesScope?: 'requested-lanes';
  readonly truncated?: true;
  /** Trailing lanes left out so the report fits; their names stay in `alternatives`. */
  readonly omittedLanes?: number;
  /** Names cut from the tail of the `alternatives` lists so the report fits. */
  readonly omittedAlternatives?: number;
  /** Entries cut from the tail of `unmatched` so the report fits. */
  readonly omittedUnmatched?: number;
}

type Evidence = Exclude<LaneLocalEvidence, { unavailable: true }>;

function iso(ms: number | undefined): string | undefined {
  return ms !== undefined && Number.isFinite(ms)
    ? new Date(ms).toISOString()
    : undefined;
}

function ageSec(at: number, now: number): number {
  return Math.max(0, Math.floor((now - at) / 1_000));
}

/** Drops `undefined` and `null` keys so the JSON carries no empty fields. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, entry]) => entry !== undefined && entry !== null,
    ),
  ) as T;
}

/**
 * The attached evidence, its verdicts re-read at `now` so a known reset that
 * passed during the lookup no longer blocks (as `laneBlock` sees it too).
 */
function evidenceOf(limit: AgentLimit, now: number): Evidence | undefined {
  const evidence = limit.localEvidence;
  if (!evidence || 'unavailable' in evidence) return undefined;
  const pools = evidence.pools;
  return {
    ...evidence,
    lane: currentLaneLimitVerdict(evidence.lane, now),
    ...(pools && {
      pools: Object.fromEntries(
        Object.entries(pools).map(([key, verdict]) => [
          key,
          currentLaneLimitVerdict(verdict, now),
        ]),
      ),
    }),
  };
}

function windowEntry(entry: ClassifiedWindow, now: number): LaneUsageWindow {
  const { window, state } = entry;
  const used = usedPercent(window.used);
  return {
    label: window.label,
    used: used === undefined ? null : Math.round(used),
    resetsAt: iso(window.resetsAt) ?? null,
    state,
    provenance: formatToolSourceText(window),
    ageSec: ageSec(windowObservedAt(window), now),
  };
}

/** The verdict and its basis: the shared evidence verdict when attached. */
function verdictOf(
  limit: AgentLimit,
  evidenceVerdict: LaneLimitVerdict | undefined,
  now: number,
): { verdict: LaneLimitState; basis: LaneLimitBasis } {
  if (evidenceVerdict) {
    return { verdict: evidenceVerdict.verdict, basis: evidenceVerdict.basis };
  }
  const engine = engineOf(limit, now);
  return { verdict: effectiveLaneState(limit, now), basis: engine.basis };
}

/**
 * The one-line reason (U6). A blocked lane starts with the list's blocked
 * text; an estimated reset adds the estimate. An unknown lane is
 * `unknownCause`, plus a note when local evidence has expired.
 */
function whyOf(
  limit: AgentLimit,
  verdict: LaneLimitState,
  evidenceVerdict: LaneLimitVerdict | undefined,
  now: number,
): string {
  const base = limitWhyOf(limit, verdict, evidenceVerdict, now);
  const health = laneHealthBlock(limit, now);
  const text = health ? blockedColumn(health) : undefined;
  // The unblocked branch renders `formatLimitColumn`, which already carries it.
  return text && !base.includes(text) ? `${base} · ${text}` : base;
}

function limitWhyOf(
  limit: AgentLimit,
  verdict: LaneLimitState,
  evidenceVerdict: LaneLimitVerdict | undefined,
  now: number,
): string {
  const rawBlock = laneBlock(limit, now);
  // Review round 2, finding 3: under R3 the evidence verdict can lower an
  // engine at-limit's resetsAt to an earlier parsed local reset while
  // keeping basis: 'windows'; laneBlock() only special-cases
  // basis === 'recent-failure', so align the block's own reset with the
  // evidence's lowered one before building `why`, the same reset
  // `suggestedAction` reports.
  // Phase B review finding 2: match R3's exact replacement predicate
  // (lane-limit-evidence.ts) so an elapsed (`<= now`) or non-finite engine
  // resetsAt is also replaced, not just one that is still in the future but
  // later than the parsed reset -- otherwise `why` cites a stale/unknown
  // engine reset tagged with the evidence's window kind while
  // `suggestedAction` cites the future parsed one.
  const block =
    rawBlock &&
    rawBlock.kind !== 'recent-failure' &&
    evidenceVerdict?.resetsAt !== undefined &&
    Number.isFinite(evidenceVerdict.resetsAt) &&
    (rawBlock.resetsAt === undefined ||
      !Number.isFinite(rawBlock.resetsAt) ||
      rawBlock.resetsAt <= now ||
      evidenceVerdict.resetsAt < rawBlock.resetsAt)
      ? { ...rawBlock, resetsAt: evidenceVerdict.resetsAt }
      : rawBlock;
  if (block) {
    const estimate =
      evidenceVerdict?.resetEstimated && evidenceVerdict.resetsAt !== undefined
        ? `; retry estimated after ${iso(evidenceVerdict.resetsAt)} (estimated)`
        : '';
    const windowSuffix =
      evidenceVerdict?.windowKind !== undefined
        ? ` (${evidenceVerdict.windowKind} window)`
        : '';
    return blockedColumn(block) + estimate + windowSuffix;
  }
  if (verdict === 'unknown') {
    const cause = unknownCause(limit);
    switch (evidenceVerdict?.expired) {
      case 'success-since':
        return `${cause}; usage-limit failure cleared by a success since`;
      case 'reset-passed':
        return `${cause}; usage-limit failure cleared, its reset passed`;
      case 'block-elapsed':
        return `${cause}; usage-limit failure with no known reset no longer blocks after 60 min (quota may still be exhausted)`;
      default:
        return cause;
    }
  }
  return formatLimitColumn(limit, now);
}

function poolEntries(
  limit: AgentLimit,
  evidence: Evidence | undefined,
  now: number,
): LaneUsagePool[] | undefined {
  const pools = limit.state.poolAlternatives;
  if (!pools || pools.length === 0) return undefined;
  return pools.map((pool) => {
    const scoped: AgentLimit = { ...limit, state: pool };
    const poolVerdict = evidence?.pools?.[pool.poolKey];
    const { verdict, basis } = verdictOf(scoped, poolVerdict, now);
    return {
      key: pool.poolKey,
      label: pool.label,
      verdict,
      basis,
      why: whyOf(scoped, verdict, poolVerdict, now),
      windows: pool.windows.map((entry) => windowEntry(entry, now)),
    };
  });
}

function sourceEntry(
  limit: AgentLimit,
  now: number,
): LaneUsageLane['source'] {
  const snapshot = limit.snapshot;
  if (!snapshot) return undefined;
  const readAt = snapshot.readAt ?? snapshot.fetchedAt;
  return compact({
    label: snapshot.source ?? snapshot.status,
    readAt: iso(readAt),
    ageSec: readAt === undefined ? undefined : ageSec(readAt, now),
    stale: snapshot.status === 'stale' || snapshot.staleSince !== undefined,
    staleSince: iso(snapshot.staleSince),
  });
}

function readEntry(
  limit: AgentLimit,
  startedAt: number,
): LaneUsageLane['read'] {
  const snapshot = limit.snapshot;
  const readAt = snapshot?.readAt ?? snapshot?.fetchedAt;
  const cache =
    readAt === undefined ? 'none' : readAt >= startedAt ? 'refreshed' : 'cached';
  return compact({
    lookup: limit.lookup,
    status: snapshot?.status,
    statusReason: snapshot?.statusReason,
    unavailableReason: snapshot?.unavailableReason,
    cache,
  });
}

function ownerEntry(
  limit: AgentLimit,
  now: number,
): LaneUsageLane['owner'] {
  const snapshot = limit.snapshot;
  const evidence = (snapshot?.ownerEvidence ?? [])
    .slice()
    .sort((a, b) => b.observedAt - a.observedAt)
    .slice(0, MAX_OWNER_EVIDENCE)
    .map((entry) =>
      compact({
        source: entry.source,
        observedAt: iso(entry.observedAt) ?? '',
        resetsAt: iso(entry.resetsAt),
        modelScope: entry.modelScope,
      }),
    );
  const cooldown = snapshot?.cooldown;
  const owner = compact({
    label: limit.owner?.label ?? snapshot?.owner.label,
    evidence: evidence.length > 0 ? evidence : undefined,
    cooldownUntil:
      cooldown && cooldown.until > now ? iso(cooldown.until) : undefined,
  });
  return Object.keys(owner).length > 0 ? owner : undefined;
}

/** The usage source's own spend; it needs no outcome evidence. */
function sourceSpend(limit: AgentLimit): LaneUsageLocal['spend'] {
  const localUsage = limit.snapshot?.localUsage;
  if (!localUsage) return undefined;
  // The source's own figure covers its own range, not the evidence
  // window, so it carries `range` and `observedAt`, never `since` (F7).
  return compact({
    tokens: localUsage.tokens,
    costUsd: localUsage.estimatedCostUsd,
    requests: localUsage.requests,
    range: localUsage.range,
    observedAt: iso(localUsage.observedAt),
    source: localUsage.source,
  });
}

function spendEntry(
  limit: AgentLimit,
  evidence: Evidence,
  windowSince: number,
): LaneUsageLocal['spend'] {
  const source = sourceSpend(limit);
  if (source) return source;
  // The cutoff the totals were computed from, not one sampled after the
  // outcome reads (PR #1680 review).
  const since = evidence.totals?.sinceMs ?? windowSince;
  let tokens = 0;
  let costUsd = 0;
  if (evidence.totals) {
    if (evidence.totals.outcomes === 0) return undefined;
    tokens = evidence.totals.tokens;
    costUsd = evidence.totals.costUsd;
  } else {
    const rows = evidence.recentOutcomes.filter((row) => row.endedAt >= since);
    if (rows.length === 0) return undefined;
    for (const row of rows) {
      tokens += (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
      costUsd += row.costUsd ?? 0;
    }
  }
  return {
    tokens,
    costUsd: Math.round(costUsd * 10_000) / 10_000,
    since: iso(since) ?? '',
    source: 'lane-outcomes',
  };
}

function localEntry(
  limit: AgentLimit,
  evidence: Evidence,
  since: number,
): LaneUsageLocal {
  // Lane-wide totals when attached: a pooled lane's verdict is only its
  // worst pool's, so its counts would disagree with the models (F3).
  const lane = evidence.totals ?? evidence.lane;
  const models = (
    evidence.totals?.usageLimitModels ?? [
      ...new Set(
        evidence.recentOutcomes
          .filter((row) => row.failureClass === 'usage-limit' && row.model)
          .map((row) => row.model as string),
      ),
    ]
  ).slice(0, MAX_FAILURE_MODELS);
  const stop = evidence.lastStop;
  return compact({
    usageLimitFailures: compact({
      count: lane.usageLimitFailures,
      lastAt: iso(lane.lastUsageLimitAt),
      models: models.length > 0 ? models : undefined,
    }),
    lastStop: stop
      ? compact({
          stopReason: stop.stopReason,
          stopResetAt: iso(stop.stopResetAt),
          stopWindowKind: stop.stopWindowKind,
          at: iso(stop.at) ?? '',
        })
      : undefined,
    lastSuccessAt: iso(lane.lastSuccessAt),
    spend: spendEntry(limit, evidence, since),
  });
}

/**
 * `local` when outcome evidence is unavailable: the usage source's own spend
 * still shows; the outcome-derived fields are left out (PR #1680 review).
 */
function unavailableLocal(limit: AgentLimit): LaneUsageLocal | undefined {
  const spend = sourceSpend(limit);
  return spend ? { spend } : undefined;
}

interface AlternativeEntry {
  readonly limit: AgentLimit;
  readonly pool?: LanePoolState;
  readonly state: LaneLimitState;
}

function alternativeName(entry: AlternativeEntry): string {
  const name = rowName(entry.limit);
  return entry.pool ? `${name} · ${entry.pool.label}` : name;
}

/** U3: the same grouping and order as `formatAlternatives`. */
function groupedAlternatives(
  limits: readonly AgentLimit[],
  now: number,
): ReturnType<typeof groupAlternatives<AlternativeEntry>> {
  return groupAlternatives(
    limits.flatMap<AlternativeEntry>((limit) => {
      const pools = limit.state.poolAlternatives;
      return (
        pools?.map((pool) => {
          const scoped = { ...limit, state: pool };
          return { limit: scoped, pool, state: effectiveLaneState(scoped, now) };
        }) ?? [{ limit, state: effectiveLaneState(limit, now) }]
      );
    }),
  );
}

interface PoolReset {
  readonly resetsAt: number;
  readonly windowKind?: PlanWindowKind;
}

/**
 * The earliest known reset among a pooled lane's at-limit pools, with the
 * window kind that pool's reset named: the lane is usable again as soon as
 * any pool is (PR #1680 review).
 */
function earliestPoolReset(
  limit: AgentLimit,
  evidence: Evidence | undefined,
  now: number,
): PoolReset | undefined {
  const resets = (limit.state.poolAlternatives ?? []).flatMap((pool): PoolReset[] => {
    const scoped: AgentLimit = { ...limit, state: pool };
    const poolVerdict = evidence?.pools?.[pool.poolKey];
    if (verdictOf(scoped, poolVerdict, now).verdict !== 'at-limit') return [];
    const resetsAt =
      poolVerdict?.verdict === 'at-limit'
        ? poolVerdict.resetsAt
        : laneBlock(scoped, now)?.resetsAt;
    if (resetsAt === undefined || !Number.isFinite(resetsAt)) return [];
    return [{
      resetsAt,
      ...(poolVerdict?.verdict === 'at-limit' &&
        poolVerdict.windowKind !== undefined && { windowKind: poolVerdict.windowKind }),
    }];
  });
  return resets.reduce<PoolReset | undefined>(
    (earliest, candidate) =>
      earliest === undefined || candidate.resetsAt < earliest.resetsAt
        ? candidate
        : earliest,
    undefined,
  );
}

function suggestedAction(
  limit: AgentLimit,
  verdict: LaneLimitState,
  evidenceVerdict: LaneLimitVerdict | undefined,
  confirmedRoom: readonly string[],
  now: number,
  filtered: boolean,
  poolReset?: PoolReset,
): string {
  // ptah_agent_spawn refuses a disabled or missing lane whatever its quota
  // (PR #1680 review).
  if (limit.row.disabled) return 'lane-disabled';
  if (!limit.row.installed) return 'lane-not-installed';
  switch (verdict) {
    case 'confirmed-room':
      return 'spawn-ok';
    case 'near-limit':
      return 'spawn-with-care';
    case 'at-limit': {
      const own = rowName(limit);
      const ownPoolPrefix = `${own} · `;
      // Another lane first, then a pool of this lane that still has room:
      // the at-limit pool is never in `confirmedRoom` (PR #1680 review).
      const alternative =
        confirmedRoom.find(
          (name) => name !== own && !name.startsWith(ownPoolPrefix),
        ) ?? confirmedRoom.find((name) => name.startsWith(ownPoolPrefix));
      if (alternative !== undefined) return `use-alternative:${alternative}`;
      // Lanes outside the request were never looked up, so "wait" would
      // hide one that has room (PR #1680 review).
      if (filtered) return 'check-alternatives';
      const resetsAt =
        poolReset?.resetsAt ??
        evidenceVerdict?.resetsAt ??
        laneBlock(limit, now)?.resetsAt;
      // Requirement 4 AC2 belt: never report a wait-until before `now`, even
      // though `currentLaneLimitVerdict` already re-reads the evidence
      // verdict at `now` (`evidenceOf`, line 199).
      const clamped =
        resetsAt !== undefined && Number.isFinite(resetsAt)
          ? Math.max(resetsAt, now)
          : undefined;
      return `wait-until:${iso(clamped) ?? 'unknown'}`;
    }
    default:
      return limit.lookup === 'timeout' || limit.lookup === 'failed'
        ? 'retry-lookup'
        : 'treat-as-risky';
  }
}

/** The index of the worst pool, in pool order on a tie (as `worstLaneLimitVerdict`). */
function worstPoolIndex(pools: readonly LaneUsagePool[]): number {
  const worst = worstLaneLimitVerdict(
    pools.map((pool) => ({
      verdict: pool.verdict,
      basis: pool.basis,
      usageLimitFailures: 0,
    })),
  );
  return Math.max(
    0,
    pools.findIndex(
      (pool) => pool.verdict === worst.verdict && pool.basis === worst.basis,
    ),
  );
}

function laneEntry(
  limit: AgentLimit,
  options: LaneUsageRenderOptions,
  confirmedRoom: readonly string[],
): LaneUsageLane {
  const { now } = options;
  const evidence = evidenceOf(limit, now);
  const pools = poolEntries(limit, evidence, now);
  const worstPool = pools && !evidence ? worstPoolIndex(pools) : undefined;
  // F6: with no evidence verdict a pooled lane rolls up its pool verdicts;
  // the engine's lane windows are only one pool's.
  const { verdict, basis } =
    pools && worstPool !== undefined
      ? { verdict: pools[worstPool].verdict, basis: pools[worstPool].basis }
      : verdictOf(limit, evidence?.lane, now);
  const poolLimit =
    worstPool !== undefined && limit.state.poolAlternatives
      ? { ...limit, state: limit.state.poolAlternatives[worstPool] }
      : limit;
  const since = now - options.windowHours * 3_600_000;
  const unavailable =
    limit.localEvidence !== undefined && 'unavailable' in limit.localEvidence;
  const poolReset =
    verdict === 'at-limit' ? earliestPoolReset(limit, evidence, now) : undefined;
  return compact({
    lane: limit.row.ptahCliId ?? limit.row.cli,
    name: rowName(limit),
    disabled: limit.row.disabled ? (true as const) : undefined,
    installed: limit.row.installed ? undefined : (false as const),
    verdict,
    basis,
    why: whyOf(limit, verdict, evidence?.lane, now),
    // Phase B review finding 1: once a pool supplied the reset, its own
    // windowKind (even undefined) must stand -- `??` would otherwise fall
    // through to a different, worse pool's windowKind via `evidence.lane`.
    limitWindowKind:
      poolReset !== undefined ? poolReset.windowKind : evidence?.lane.windowKind,
    statusLines: formatLimitStatusLines(limit, now),
    windows: pools
      ? undefined
      : limit.state.windows.map((entry) => windowEntry(entry, now)),
    pools,
    source: sourceEntry(limit, now),
    read: readEntry(limit, options.startedAt),
    owner: ownerEntry(limit, now),
    local: evidence
      ? localEntry(limit, evidence, since)
      : unavailable
        ? unavailableLocal(limit)
        : undefined,
    localEvidence: unavailable ? ('unavailable' as const) : undefined,
    suggestedAction: suggestedAction(
      poolLimit,
      verdict,
      evidence?.lane,
      confirmedRoom,
      now,
      options.filtered === true,
      poolReset,
    ),
  });
}

/** Whether the budget step returns the text whole (chars, then tokens). */
export function fitsLaneUsageBudget(text: string): boolean {
  const { chars, tokens } = LANE_USAGE_RESULT_BUDGET;
  return text.length <= chars && countTokensPiecewise(text, tokens) <= tokens;
}

function withoutKey<K extends keyof LaneUsageLane>(
  lane: LaneUsageLane,
  key: K,
): LaneUsageLane {
  const { [key]: _dropped, ...rest } = lane;
  return rest as LaneUsageLane;
}

function isPressed(lane: LaneUsageLane): boolean {
  return lane.verdict === 'at-limit' || lane.verdict === 'near-limit';
}

/**
 * U10: shrink the report until it fits. Spend goes first, then owner
 * evidence, then the windows of lanes that are neither at nor near their
 * limit. A roster still over budget keeps only the verdict fields of those
 * lanes (`lane`, `name`, `verdict`, `basis`, `why`, `read`,
 * `suggestedAction`), then the pressed lanes too; a roster still over budget
 * leaves out trailing lanes and records `omittedLanes`. Never an error,
 * never a cut JSON.
 */
function fitReport(report: LaneUsageReport): LaneUsageReport {
  if (fitsLaneUsageBudget(JSON.stringify(report))) return report;
  const steps: ((lane: LaneUsageLane) => LaneUsageLane)[] = [
    (lane) =>
      lane.local?.spend
        ? { ...lane, local: compact({ ...lane.local, spend: undefined }) }
        : lane,
    (lane) => {
      if (!lane.owner?.evidence) return lane;
      const owner = compact({ ...lane.owner, evidence: undefined });
      return Object.keys(owner).length > 0
        ? { ...lane, owner }
        : withoutKey(lane, 'owner');
    },
    (lane) => {
      if (isPressed(lane)) return lane;
      const trimmed = withoutKey(lane, 'windows');
      return trimmed.pools
        ? {
            ...trimmed,
            pools: trimmed.pools.map((pool) => ({ ...pool, windows: [] })),
          }
        : trimmed;
    },
    (lane) => (isPressed(lane) ? lane : verdictCore(lane)),
    // F5: a roster of pressed lanes alone can still be over budget.
    verdictCore,
  ];
  let current: LaneUsageReport = { ...report, truncated: true };
  for (const step of steps) {
    current = { ...current, lanes: current.lanes.map(step) };
    if (fitsLaneUsageBudget(JSON.stringify(current))) return current;
  }
  // Last resort: leave out trailing lanes, and say how many.
  const lanes = [...current.lanes];
  while (lanes.length > 0) {
    lanes.pop();
    const fitted: LaneUsageReport = {
      ...current,
      lanes: [...lanes],
      omittedLanes: report.lanes.length - lanes.length,
    };
    if (fitsLaneUsageBudget(JSON.stringify(fitted))) return fitted;
  }
  const empty: LaneUsageReport = {
    ...current,
    lanes: [],
    omittedLanes: report.lanes.length,
  };
  if (fitsLaneUsageBudget(JSON.stringify(empty))) return empty;
  return fitNameLists(empty);
}

type Alternatives = LaneUsageReport['alternatives'];

/**
 * Last step (PR #1680 review): a lane-less report whose `alternatives` or
 * `unmatched` names alone exceed the budget keeps a halving prefix of each
 * list and counts what it cut. With no names left it always fits.
 */
function fitNameLists(report: LaneUsageReport): LaneUsageReport {
  const names = report.alternatives;
  const lists = [
    names.confirmedRoom,
    names.nearLimit,
    names.unknown,
    names.atLimit,
  ];
  const unmatched = report.unmatched ?? [];
  const total = (all: readonly (readonly string[])[]): number =>
    all.reduce((sum, list) => sum + list.length, 0);
  let keep = Math.max(unmatched.length, ...lists.map((list) => list.length));
  for (;;) {
    keep = Math.floor(keep / 2);
    const alternatives: Alternatives = {
      confirmedRoom: names.confirmedRoom.slice(0, keep),
      nearLimit: names.nearLimit.slice(0, keep),
      unknown: names.unknown.slice(0, keep),
      atLimit: names.atLimit.slice(0, keep),
    };
    const keptUnmatched = unmatched.slice(0, keep);
    const fitted: LaneUsageReport = compact({
      ...report,
      alternatives,
      unmatched: keptUnmatched.length > 0 ? keptUnmatched : undefined,
      omittedAlternatives:
        total(lists) - total(Object.values(alternatives)) || undefined,
      omittedUnmatched: unmatched.length - keptUnmatched.length || undefined,
    });
    if (keep === 0 || fitsLaneUsageBudget(JSON.stringify(fitted))) {
      return fitted;
    }
  }
}

/** A lane reduced to its verdict fields. */
function verdictCore(lane: LaneUsageLane): LaneUsageLane {
  return compact({
    lane: lane.lane,
    name: lane.name,
    disabled: lane.disabled,
    installed: lane.installed,
    verdict: lane.verdict,
    basis: lane.basis,
    why: lane.why,
    limitWindowKind: lane.limitWindowKind,
    statusLines: [],
    read: lane.read,
    localEvidence: lane.localEvidence,
    suggestedAction: lane.suggestedAction,
  });
}

/** Builds the report object (budget-fitted) for the given lanes. */
export function buildLaneUsageReport(
  limits: readonly AgentLimit[],
  options: LaneUsageRenderOptions,
): LaneUsageReport {
  const { now } = options;
  const groups = groupedAlternatives(limits, now);
  const alternatives = {
    confirmedRoom: groups.confirmedRoom.map(alternativeName),
    nearLimit: groups.nearLimit.map(alternativeName),
    unknown: groups.unknown.map(alternativeName),
    atLimit: groups.atLimit.map(alternativeName),
  };
  // A suggested alternative must be one ptah_agent_spawn accepts: installed
  // and not disabled (PR #1680 review). The listed groups stay complete.
  const spawnableRoom = groups.confirmedRoom
    .filter((entry) => entry.limit.row.installed && !entry.limit.row.disabled)
    .map(alternativeName);
  const report: LaneUsageReport = compact({
    generatedAt: iso(now) ?? '',
    refreshed: options.refresh,
    windowHours: options.windowHours,
    lanes: limits.map((limit) => laneEntry(limit, options, spawnableRoom)),
    alternatives,
    unmatched: options.unmatched.length > 0 ? options.unmatched : undefined,
    alternativesScope: options.filtered
      ? ('requested-lanes' as const)
      : undefined,
  });
  return fitReport(report);
}

/** The tool text: one compact JSON report. */
export function renderLaneUsageReport(report: LaneUsageReport): string {
  return JSON.stringify(report);
}
