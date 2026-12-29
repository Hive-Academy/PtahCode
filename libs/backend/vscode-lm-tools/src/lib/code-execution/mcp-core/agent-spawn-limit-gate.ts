/**
 * The pre-spawn limit gate both `ptah_agent_spawn` transports run before
 * `agent.spawn` (cli-lane-limits, Components 8 and 10).
 *
 * A spawn that names a lane (`ptahCliId` wins over `cli`) is refused when the
 * lane is at its plan limit, in an active cooldown, or reads a fresh 100 %
 * window. An unknown lane spawns with a one-line note. An auto-detected spawn,
 * an unlisted lane and an uninstalled or disabled lane are never gated: the
 * spawn's own error stays the answer. Pure; no static string names a vendor.
 */
import {
  classifyOwnerModelLimits,
  FRESHNESS_MS,
  formatToolInstant,
  modelPoolKeyForModel,
  NEAR_LIMIT_PERCENT,
  type LanePoolState,
  type SpawnRoutingAlternative,
  type CliDetectionResult,
} from '@ptah-extension/shared';
import {
  findAgentLimit,
  formatAlternatives,
  formatSpawnLimitBlock,
  laneBlock,
  laneHealthBlock,
  rowName,
  targetRowKey,
  unknownCause,
  type AgentLimit,
  type AgentLimitTarget,
  type LaneBlock,
} from './agent-limit.formatter';
import {
  boundedLimitLookup,
  LIMIT_LOOKUP_PENDING,
  resolvePostSpawnLimits,
  trackLimitLookup,
  type LimitLookupPending,
} from './bounded-limit-lookup';

/** Longest wait (ms) a spawn tool spends on a plan-limit lookup before continuing. */
export const SPAWN_GATE_WAIT_MS = 1_000;

export type SpawnGateVerdict =
  | { readonly kind: 'clear' }
  | { readonly kind: 'unknown'; readonly reason: string }
  | {
      readonly kind: 'blocked';
      readonly limit: AgentLimit;
      readonly block: LaneBlock;
    };

export interface SpawnLimitModelOptions {
  readonly model?: string;
  /** Catalog-backed alternative returned by the host ranker. */
  readonly alternative?: SpawnRoutingAlternative | null;
}

const CLEAR: SpawnGateVerdict = { kind: 'clear' };

/**
 * The lane re-classified for the requested model. A model that maps to a
 * pool keeps its pool key, so the evidence verdict reads that pool and a
 * failure in a sibling pool never blocks it.
 */
function scopedToModel(
  found: AgentLimit,
  model: string,
  now: number,
): AgentLimit {
  const { owner, snapshot } = found;
  if (!owner || !snapshot) return found;
  const state = classifyOwnerModelLimits(owner, snapshot, model, {
    now,
    nearLimitPercent: NEAR_LIMIT_PERCENT,
    freshnessMs: FRESHNESS_MS,
  });
  const poolKey = modelPoolKeyForModel(owner.providerId, model);
  const pooled: LanePoolState | undefined =
    poolKey === undefined ? undefined : { ...state, poolKey, label: poolKey };
  return { ...found, state: pooled ?? state };
}

/** The gate's decision for the lane a spawn request names. */
export function spawnGateVerdict(
  limits: readonly AgentLimit[] | LimitLookupPending | undefined,
  target: AgentLimitTarget | undefined,
  now: number,
  model?: string,
): SpawnGateVerdict {
  if (!target) return CLEAR;
  if (limits === LIMIT_LOOKUP_PENDING) {
    return { kind: 'unknown', reason: 'limit lookup pending' };
  }
  if (!limits) {
    return { kind: 'unknown', reason: 'limit lookup failed' };
  }
  const found = findAgentLimit(limits, target);
  if (!found || !found.row.installed || found.row.disabled) return CLEAR;
  const limit =
    model && found.owner && found.snapshot
      ? scopedToModel(found, model, now)
      : found;
  // An unhealthy lane (item 3) is refused like a limit block; the same
  // `force` override applies. It needs local evidence on the lookup.
  const block = laneBlock(limit, now) ?? laneHealthBlock(limit, now);
  if (block) return { kind: 'blocked', limit, block };
  return limit.state.state === 'unknown'
    ? { kind: 'unknown', reason: unknownCause(limit) }
    : CLEAR;
}

/** Limit block when a spawn reply returns before the background lookup settles. */
export function formatPendingSpawnLimitBlock(attempted = false): string {
  return [
    '**Limit state:** unknown (limit lookup pending)',
    `> Note: limit state unknown (limit lookup pending); ${attempted ? 'attempted' : 'spawned'} without a limit check.`,
    '**Alternatives by limit state:** pending (limit lookup in progress).',
  ].join('\n\n');
}

/** Append the pending limit block when `limits` is still in flight. */
export function appendPendingSpawnLimits(
  formatted: string,
  limits: readonly AgentLimit[] | LimitLookupPending | undefined,
): string {
  return limits === LIMIT_LOOKUP_PENDING
    ? `${formatted}\n\n${formatPendingSpawnLimitBlock(false)}`
    : formatted;
}

/** Limit suffix (`\n\n...` or `''`) for a failed spawn attempt. */
export function formatAttemptedLimitSuffix(
  limits: readonly AgentLimit[] | LimitLookupPending | undefined,
  target: AgentLimitTarget | undefined,
  options: { readonly forced?: boolean } = {},
): string {
  if (!limits) return '';
  const block =
    limits === LIMIT_LOOKUP_PENDING
      ? formatPendingSpawnLimitBlock(true)
      : formatSpawnLimitBlock(limits, target, true, undefined, options);
  return `\n\n${block}`;
}

/** Narrow a bounded lookup outcome to settled `AgentLimit[]` or `undefined`. */
export function settledAgentLimits(
  limits: readonly AgentLimit[] | LimitLookupPending | undefined,
): readonly AgentLimit[] | undefined {
  return limits === LIMIT_LOOKUP_PENDING ? undefined : limits;
}

export interface EvaluatedSpawnGate {
  readonly forced: boolean;
  readonly refusal?: {
    readonly text: string;
    readonly verdict: Extract<SpawnGateVerdict, { kind: 'blocked' }>;
  };
  resolveLimits(
    startLookup: () => Promise<readonly AgentLimit[] | undefined>,
  ): Promise<readonly AgentLimit[] | LimitLookupPending | undefined>;
  peekLimits(): readonly AgentLimit[] | undefined;
}

/** Run the bounded pre-spawn gate check and return the post-spawn resolver. */
export async function evaluateSpawnLimitGate(
  target: AgentLimitTarget | undefined,
  force: boolean | undefined,
  startTargetLookup: (
    namedTarget: AgentLimitTarget,
  ) => Promise<readonly AgentLimit[] | undefined>,
  options: SpawnLimitModelOptions = {},
): Promise<EvaluatedSpawnGate> {
  const preLookup = target ? startTargetLookup(target) : undefined;
  const settlement = preLookup ? trackLimitLookup(preLookup) : undefined;
  const preLimits = preLookup
    ? await boundedLimitLookup(preLookup, SPAWN_GATE_WAIT_MS)
    : undefined;
  const now = Date.now();
  const verdict = preLimits
    ? spawnGateVerdict(preLimits, target, now, options.model)
    : undefined;
  const resolveLimits = (
    startLookup: () => Promise<readonly AgentLimit[] | undefined>,
  ): Promise<readonly AgentLimit[] | LimitLookupPending | undefined> =>
    resolvePostSpawnLimits(
      preLookup,
      preLimits,
      settlement,
      startLookup,
      SPAWN_GATE_WAIT_MS,
    );
  const peekLimits = (): readonly AgentLimit[] | undefined =>
    preLimits === LIMIT_LOOKUP_PENDING ? settlement?.value?.result : preLimits;
  if (
    preLimits &&
    preLimits !== LIMIT_LOOKUP_PENDING &&
    verdict?.kind === 'blocked' &&
    !force
  ) {
    return {
      forced: false,
      refusal: {
        text: formatSpawnRefusal(preLimits, verdict, now, options),
        verdict,
      },
      resolveLimits,
      peekLimits,
    };
  }
  return {
    forced: verdict?.kind === 'blocked' && force === true,
    resolveLimits,
    peekLimits,
  };
}

/** The refusal text of a blocked spawn, followed by the alternatives. */
export function formatSpawnRefusal(
  limits: readonly AgentLimit[],
  verdict: Extract<SpawnGateVerdict, { kind: 'blocked' }>,
  now: number,
  options: SpawnLimitModelOptions = {},
): string {
  const { limit, block } = verdict;
  const reset =
    block.resetsAt === undefined
      ? 'Reset time unknown'
      : `Free again ${formatToolInstant(block.resetsAt, now)}`;
  const state =
    block.kind === 'health'
      ? `is unhealthy (${block.detail})`
      : `is at its plan limit (${block.detail})`;
  const refusal =
    `agent_spawn refused: ${rowName(limit)} ${state}. ` +
    `${block.kind === 'health' ? reset.replace('Free again', 'Retry') : reset}. Nothing was spawned. ` +
    'Pass "force": true to spawn anyway, or pick a lane with room below.';
  const alternatives = formatAlternatives(limits, {
    targetRowKey: targetRowKey(limit.row),
    now,
  });
  const { alternative, model } = options;
  const owner = limit.owner;
  const laneId = limit.row.ptahCliId ?? limit.row.cli;
  // Health is lane-wide: another model on the same lane is refused too.
  if (
    block.kind === 'health' ||
    laneHealthBlock(limit, now) !== undefined ||
    !owner ||
    alternative?.laneId !== laneId ||
    !alternative.model
  ) {
    return `${refusal}\n\n${alternatives}`;
  }
  const blockedPool = modelPoolKeyForModel(owner.providerId, model);
  const siblingPool = modelPoolKeyForModel(owner.providerId, alternative.model);
  const sibling =
    blockedPool &&
    siblingPool &&
    blockedPool !== siblingPool &&
    classifyOwnerModelLimits(owner, limit.snapshot, alternative.model, {
      now,
      nearLimitPercent: NEAR_LIMIT_PERCENT,
      freshnessMs: FRESHNESS_MS,
    }).state === 'confirmed-room'
      ? `Retry this lane with "model": ${JSON.stringify(alternative.model)}.\n\n`
      : '';
  return `${refusal}\n\n${sibling}${alternatives}`;
}

/**
 * The roster rows for a named spawn's lookup: the requested model is set on
 * the target row only, so the lookup resolves the owner that model runs on.
 */
export function rowsWithSpawnModel(
  rows: readonly CliDetectionResult[],
  target: AgentLimitTarget,
  model: string | undefined,
): readonly CliDetectionResult[] {
  const hasBinding =
    'accountBinding' in target && target.accountBinding !== undefined;
  const hasBindingId =
    'accountBindingId' in target && target.accountBindingId !== undefined;
  if (
    model === undefined &&
    target.accountSelection === undefined &&
    target.quotaOwner === undefined &&
    !hasBinding &&
    !hasBindingId &&
    target.resumeState === undefined
  ) {
    return rows;
  }
  const key = targetRowKey(target);
  const withModel = rows.map((row) =>
    targetRowKey(row) === key
      ? {
          ...row,
          ...(model !== undefined && { model }),
          ...(target.accountSelection && {
            accountSelection: target.accountSelection,
          }),
          ...(target.quotaOwner && { quotaOwner: target.quotaOwner }),
          ...(hasBinding && { accountBinding: target.accountBinding }),
          ...(hasBindingId && { accountBindingId: target.accountBindingId }),
          ...(target.resumeState && { resumeState: target.resumeState }),
        }
      : row,
  );
  return withModel;
}
