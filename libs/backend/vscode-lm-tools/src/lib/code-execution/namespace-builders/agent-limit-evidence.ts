/**
 * Local limit evidence for `ptah.agent.limits` (TASK_2026_2405, Component 3).
 *
 * When a caller opts in, each lane gets the shared verdict
 * (`deriveLaneLimitVerdict`) computed from the engine state plus the lane's
 * recent outcome rows and its recorded stops. A pooled lane gets one verdict
 * per pool and a lane verdict that is the worst of them (F3). The spawn gate
 * never opts in, so its behaviour is unchanged.
 *
 * Never throws: a missing, failing or slow outcome reader gives
 * `{ unavailable: true }`, and a failing status read gives no stops.
 */
import {
  deriveLaneLimitVerdict,
  modelPoolKeyForModel,
  normalizeWorkspaceRoot,
  worstLaneLimitVerdict,
  type AgentProcessInfo,
  type LaneLimitEvidenceInput,
  type LaneLimitVerdict,
  type LaneOutcomeReader,
  type LaneOutcomeSummary,
  type LaneStopReason,
  type LaneStopSignal,
} from '@ptah-extension/shared';
import { laneBlock } from '../mcp-core/agent-limit.formatter';
import type {
  AgentLimitWithEvidence,
  LaneLocalEvidence,
  LaneLocalOutcome,
  LaneLocalTotals,
} from '../agent-limit-evidence.types';

/** Upper bound for one lane's outcome read (A2: the reader targets 200 ms). */
export const LANE_EVIDENCE_READ_TIMEOUT_MS = 2_000;
/** How far back evidence counts when the caller sets no window. */
export const DEFAULT_LANE_EVIDENCE_WINDOW_MS = 24 * 60 * 60 * 1_000;
const MAX_RECENT_OUTCOMES = 20;

export interface LaneEvidenceSources {
  /**
   * Resolved at call time; `undefined` when no outcome store is registered.
   * Its read may reject: a rejection marks the lane's evidence unavailable,
   * unlike a resolved empty list (an empty window).
   */
  readonly getOutcomeReader?: () =>
    Pick<LaneOutcomeReader, 'recentOutcomes'> | undefined;
  /** Every agent record this process still holds (live and finished). */
  readonly listAgentRecords: () => readonly AgentProcessInfo[];
  /**
   * The workspace the outcome rows above were scoped to, when known. A stop
   * record stamped with another workspace's key is filtered out of
   * {@link laneStops} the same way an outcome row is filtered at the store —
   * `undefined` here keeps every record visible, matching an unscoped read.
   */
  readonly workspaceRoot?: string;
  readonly logger: {
    debug?(message: string, metadata?: Record<string, unknown>): void;
  };
}

type StopWithReason = LaneStopSignal & { readonly stopReason: LaneStopReason };

const READ_TIMED_OUT = Symbol('lane-evidence-read-timed-out');

/**
 * The engine state and basis before evidence, as the spawn gate sees it.
 * Attached local evidence is ignored, so an evidenced lane gives the same
 * answer as the bare lookup result (code review F8).
 */
export function engineOf(
  limit: AgentLimitWithEvidence,
  now: number,
): LaneLimitEvidenceInput['engine'] {
  const block = laneBlock({ ...limit, localEvidence: undefined }, now);
  if (block) {
    const basis =
      block.kind === 'owner'
        ? 'owner-evidence'
        : block.kind === 'cooldown'
          ? 'cooldown'
          : 'windows';
    return {
      state: 'at-limit',
      basis,
      ...(block.resetsAt !== undefined && { resetsAt: block.resetsAt }),
    };
  }
  const state = limit.state.state;
  return { state, basis: state === 'unknown' ? 'none' : 'windows' };
}

function compactOutcome(outcome: LaneOutcomeSummary): LaneLocalOutcome {
  return {
    runId: outcome.runId,
    laneId: outcome.laneId,
    model: outcome.model,
    verdict: outcome.verdict,
    failureClass: outcome.failureClass,
    endedAt: outcome.endedAt,
    inputTokens: outcome.inputTokens,
    outputTokens: outcome.outputTokens,
    costUsd: outcome.costUsd,
    durationMs: outcome.durationMs,
    limitWindowKind: outcome.limitWindowKind,
    limitResetAt: outcome.limitResetAt,
  };
}

function recordTime(info: AgentProcessInfo): number {
  return Date.parse(info.completedAt ?? info.lastActivityAt ?? info.startedAt);
}

/**
 * Whether a stop record belongs to the workspace the evidence was read for.
 * No `workspaceRoot` (unscoped read) or no `workspaceKey` on the record
 * (unattributable; cannot be stop-record evidence for another workspace)
 * keeps it visible — only a record stamped with a DIFFERENT workspace is
 * dropped (PR #1680 round-5 follow-up: other workspaces' stops leaking in).
 *
 * Containment, not equality: a worktree's `workspaceKey` is its own folder,
 * a descendant of the repo root the evidence call is scoped to, the same
 * direction `AgentSpawnEnvironment.isWithinScope` and the outcome store's own
 * `WORKSPACE_MATCH` already match on — so a worktree's stop is not dropped
 * just because its caller declared the deeper path.
 */
function inWorkspace(
  info: AgentProcessInfo,
  workspaceRoot: string | undefined,
): boolean {
  if (!workspaceRoot || !info.workspaceKey) {
    return true;
  }
  const scopeKey = normalizeWorkspaceRoot(workspaceRoot);
  const recordKey = normalizeWorkspaceRoot(info.workspaceKey);
  return recordKey === scopeKey || recordKey.startsWith(`${scopeKey}/`);
}

/** Whether the caller picked a named account for this row. */
function namesAccount(row: AgentLimitWithEvidence['row']): boolean {
  if (!('accountSelection' in row)) return false;
  const selection: unknown = row.accountSelection;
  return (
    typeof selection === 'object' &&
    selection !== null &&
    'kind' in selection &&
    selection.kind === 'named'
  );
}

/**
 * Whether the per-account ledger alone decides a Claude row's usage limits.
 * A stop or an outcome row names no account, so on a row with a known owner,
 * a named route or a named account it could belong to another account and
 * would block this one until that other account resets. A row with none of
 * these keeps the lane-wide evidence. An owner of kind `unknown` is no known
 * account: the ledger holds nothing under it.
 */
function ledgerDecidesUsageLimits(limit: AgentLimitWithEvidence): boolean {
  const { row } = limit;
  if (row.cli !== 'claude') return false;
  return (
    (limit.owner !== undefined && limit.owner.identityKind !== 'unknown') ||
    limit.namedAccount === true ||
    namesAccount(row) ||
    ('claudeRoute' in row && row.claudeRoute !== undefined) ||
    ('accountBinding' in row && row.accountBinding !== undefined)
  );
}

/**
 * Whether the ledger already holds a recorded stop, so the lane-wide copy is
 * redundant. A run that recorded a known owner filed its stop under that
 * account. A stop with no known owner stays for a row that has an owner, and
 * goes for a row with none, which cannot tell whose it is.
 */
function stopInLedger(
  limit: AgentLimitWithEvidence,
  info: AgentProcessInfo,
): boolean {
  if (limit.owner === undefined || limit.owner.identityKind === 'unknown') {
    return true;
  }
  return (
    info.quotaOwner !== undefined && info.quotaOwner.identityKind !== 'unknown'
  );
}

/** The stops recorded for one lane, newest first. */
function laneStops(
  records: readonly AgentProcessInfo[],
  row: AgentLimitWithEvidence['row'],
  workspaceRoot: string | undefined,
  skipUsageLimit: (info: AgentProcessInfo) => boolean,
): StopWithReason[] {
  const stops: StopWithReason[] = [];
  for (const info of records) {
    const sameLane = row.ptahCliId
      ? info.ptahCliId === row.ptahCliId
      : info.cli === row.cli && !info.ptahCliId;
    if (!sameLane || info.stopReason === undefined) continue;
    if (!inWorkspace(info, workspaceRoot)) continue;
    if (info.stopReason === 'usage-limit' && skipUsageLimit(info)) continue;
    const at = recordTime(info);
    if (!Number.isFinite(at)) continue;
    const model = info.observedModel ?? info.model;
    stops.push({
      stopReason: info.stopReason,
      at,
      ...(info.stopResetAt !== undefined && { stopResetAt: info.stopResetAt }),
      ...(info.stopWindowKind !== undefined && {
        stopWindowKind: info.stopWindowKind,
      }),
      ...(info.stopResetSource !== undefined && {
        stopResetSource: info.stopResetSource,
      }),
      ...(model !== undefined && { model }),
    });
  }
  return stops.sort((a, b) => b.at - a.at);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * One lane's outcome rows, bounded by {@link LANE_EVIDENCE_READ_TIMEOUT_MS}.
 * `undefined` when the reader is missing, rejects or is too slow.
 */
async function readOutcomes(
  sources: LaneEvidenceSources,
  laneId: string,
  sinceMs: number,
): Promise<readonly LaneOutcomeSummary[] | undefined> {
  let reader: Pick<LaneOutcomeReader, 'recentOutcomes'> | undefined;
  try {
    reader = sources.getOutcomeReader?.();
  } catch (error: unknown) {
    // degradation-audit: optional-capability - outcome evidence is optional; the verdict falls back to quota data.
    sources.logger.debug?.('[agent.limits] outcome reader unavailable', {
      errorName: errorName(error),
    });
    return undefined;
  }
  if (!reader) return undefined;
  const source = reader;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof READ_TIMED_OUT>((resolve) => {
    timer = setTimeout(
      () => resolve(READ_TIMED_OUT),
      LANE_EVIDENCE_READ_TIMEOUT_MS,
    );
    // A pending evidence read never keeps the process alive.
    timer.unref?.();
  });
  // The read settles to a value either way, so a rejection that lands after
  // the timeout is still handled here, never left to the process.
  const read = Promise.resolve()
    .then(() => source.recentOutcomes(laneId, { sinceMs }))
    .then(
      (rows) => ({ rows }),
      (error: unknown) => ({ error }),
    );
  try {
    const result = await Promise.race([read, timeout]);
    if (result === READ_TIMED_OUT) {
      sources.logger.debug?.('[agent.limits] outcome read timed out', {
        laneId,
      });
      return undefined;
    }
    if ('error' in result) {
      // Evidence is enrichment only: a failed read leaves the engine verdict.
      sources.logger.debug?.('[agent.limits] outcome read failed', {
        laneId,
        errorName: errorName(result.error),
      });
      return undefined;
    }
    return result.rows;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Whether a model belongs to a pool; a model with no pool counts for every pool. */
function inPool(
  providerId: string,
  poolKey: string,
  model: string | null | undefined,
): boolean {
  const key = modelPoolKeyForModel(providerId, model);
  return key === undefined || key === poolKey;
}

/**
 * The model an outcome ran on, for pool attribution: the resolved model when
 * recorded (a CLI-default run stores `model: 'lane-default'`), else the
 * requested one (PR #1680 review).
 */
function poolModel(outcome: LaneOutcomeSummary): string | null | undefined {
  return outcome.resolvedModel ?? outcome.model;
}

function laneEvidence(
  limit: AgentLimitWithEvidence,
  outcomes: readonly LaneOutcomeSummary[],
  stops: readonly StopWithReason[],
  now: number,
  windowMs: number,
): LaneLocalEvidence {
  // Verdicts and totals read every row in the window; only the returned
  // `recentOutcomes` list is capped (code review F2).
  const sorted = outcomes.slice().sort((a, b) => b.endedAt - a.endedAt);
  const recentOutcomes = sorted
    .slice(0, MAX_RECENT_OUTCOMES)
    .map(compactOutcome);
  const lastStop = stops[0];
  const usageLimitStops = stops.filter(
    (stop) =>
      stop.stopReason === 'usage-limit' &&
      (stop.at >= now - windowMs ||
        (stop.stopResetAt !== undefined && stop.stopResetAt > now)),
  );
  const pools = limit.state.poolAlternatives;
  const providerId =
    limit.owner?.providerId ??
    limit.snapshot?.owner.providerId ??
    limit.row.cli;
  // A model-scoped row (a spawn naming a model) has no pool alternatives; its
  // verdict must still read only that model's pool (review finding 1).
  const scopedPool = modelPoolKeyForModel(
    providerId,
    'model' in limit.row && typeof limit.row.model === 'string'
      ? limit.row.model
      : undefined,
  );
  let lane: LaneLimitVerdict;
  let poolVerdicts: Record<string, LaneLimitVerdict> | undefined;
  if (pools && pools.length > 0) {
    poolVerdicts = {};
    for (const pool of pools) {
      poolVerdicts[pool.poolKey] = deriveLaneLimitVerdict({
        engine: engineOf({ ...limit, state: pool }, now),
        outcomes: sorted.filter((o) =>
          inPool(providerId, pool.poolKey, poolModel(o)),
        ),
        stops: stops.filter((s) => inPool(providerId, pool.poolKey, s.model)),
        now,
        windowMs,
      });
    }
    // F3: the lane verdict is the worst pool verdict, in pool order, so the
    // lane and its pools never disagree.
    const verdicts = poolVerdicts;
    lane = worstLaneLimitVerdict(pools.map((pool) => verdicts[pool.poolKey]));
  } else if (scopedPool !== undefined) {
    lane = deriveLaneLimitVerdict({
      engine: engineOf(limit, now),
      outcomes: sorted.filter((o) =>
        inPool(providerId, scopedPool, poolModel(o)),
      ),
      stops: stops.filter((s) => inPool(providerId, scopedPool, s.model)),
      now,
      windowMs,
    });
    poolVerdicts = { [scopedPool]: lane };
  } else {
    lane = deriveLaneLimitVerdict({
      engine: engineOf(limit, now),
      outcomes: sorted,
      stops,
      now,
      windowMs,
    });
  }
  return {
    lane,
    ...(poolVerdicts && { pools: poolVerdicts }),
    recentOutcomes,
    totals: laneTotals(limit, sorted, stops, now, windowMs),
    ...(lastStop && { lastStop }),
    ...(usageLimitStops.length > 0 && { usageLimitStops }),
  };
}

/**
 * Lane-wide counts over every row and stop (code review F3): for a pooled
 * lane they span all pools, so they agree with the failure models and spend.
 * The counts come from the shared verdict over the whole lane, so a failure
 * with both an outcome row and a stop counts once.
 */
function laneTotals(
  limit: AgentLimitWithEvidence,
  sorted: readonly LaneOutcomeSummary[],
  stops: readonly StopWithReason[],
  now: number,
  windowMs: number,
): LaneLocalTotals {
  const counts = deriveLaneLimitVerdict({
    engine: engineOf(limit, now),
    outcomes: sorted,
    stops,
    now,
    windowMs,
  });
  const since = now - windowMs;
  const inWindow = sorted.filter(
    (row) => Number.isFinite(row.endedAt) && row.endedAt >= since,
  );
  const models = new Set<string>();
  let tokens = 0;
  let costUsd = 0;
  for (const row of inWindow) {
    // The same model pool attribution uses, not the `lane-default` placeholder.
    const model = poolModel(row);
    if (row.failureClass === 'usage-limit' && model) models.add(model);
    tokens += (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
    costUsd += row.costUsd ?? 0;
  }
  return {
    usageLimitFailures: counts.usageLimitFailures,
    ...(counts.lastUsageLimitAt !== undefined && {
      lastUsageLimitAt: counts.lastUsageLimitAt,
    }),
    ...(counts.lastSuccessAt !== undefined && {
      lastSuccessAt: counts.lastSuccessAt,
    }),
    usageLimitModels: [...models],
    outcomes: inWindow.length,
    tokens,
    costUsd,
    sinceMs: since,
  };
}

/**
 * Attach local evidence to every lane, reading each lane in parallel. The
 * input results are not mutated.
 */
export async function attachLaneEvidence(
  limits: readonly AgentLimitWithEvidence[],
  sources: LaneEvidenceSources,
  options: {
    readonly now: number;
    readonly windowMs?: number;
    /** `laneHealthBreaker` setting; default true. Off marks every lane. */
    readonly healthBreakerEnabled?: boolean;
  },
): Promise<AgentLimitWithEvidence[]> {
  const { now } = options;
  const windowMs =
    options.windowMs !== undefined &&
    Number.isFinite(options.windowMs) &&
    options.windowMs > 0
      ? options.windowMs
      : DEFAULT_LANE_EVIDENCE_WINDOW_MS;
  let records: readonly AgentProcessInfo[] = [];
  try {
    records = sources.listAgentRecords();
  } catch (error: unknown) {
    // Stops are optional evidence; the outcome rows still give a verdict.
    sources.logger.debug?.('[agent.limits] agent records unavailable', {
      errorName: errorName(error),
    });
  }
  return Promise.all(
    limits.map(async (limit) => {
      const laneId = limit.row.ptahCliId ?? limit.row.cli;
      const outcomes = await readOutcomes(sources, laneId, now - windowMs);
      // Usage-limit evidence is dropped for a Claude row whose account is
      // known; the health evidence (other failures and stops) stays.
      const ledgerOnly = ledgerDecidesUsageLimits(limit);
      const laneOutcomes =
        ledgerOnly && outcomes
          ? outcomes.filter((row) => row.failureClass !== 'usage-limit')
          : outcomes;
      const stops = laneStops(
        records,
        limit.row,
        sources.workspaceRoot,
        (info) => ledgerOnly && stopInLedger(limit, info),
      );
      const localEvidence: LaneLocalEvidence =
        laneOutcomes === undefined
          ? { unavailable: true }
          : laneEvidence(limit, laneOutcomes, stops, now, windowMs);
      return {
        ...limit,
        localEvidence,
        ...(options.healthBreakerEnabled === false && {
          healthBreakerEnabled: false,
        }),
      };
    }),
  );
}
