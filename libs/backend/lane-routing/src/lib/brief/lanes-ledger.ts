/**
 * Route-level `unavailable[]` (R8), `lanes[]` (R9) and route warnings (R6.5,
 * R9.4, R10.3, R19).
 */
import type {
  BriefWarning,
  LaneLedgerEntry,
  UnavailableExecutor,
  UnavailableState,
} from '../contracts/decision-brief.schema';
import { UNAVAILABLE_STATES } from '../contracts/decision-brief.schema';
import type { LaneCandidate } from '../ranking/candidate.types';
import { ROUTE_BRIEF_TTL_MS } from '../routing-constants';
import type { BriefInput, BriefPhaseFacts } from './brief.types';
import { hasPartialLimit, warning } from './warnings';

function isUnavailableState(rule: string): rule is UnavailableState {
  return UNAVAILABLE_STATES.some((state) => state === rule);
}

/**
 * Executors excluded by a phase-independent rule in every phase that
 * considered them. An at-limit lane with a per-model pool that is not at its
 * limit stays selectable and is never listed (R8.2).
 */
export function unavailableExecutors(
  phases: readonly BriefPhaseFacts[],
  lanes: readonly LaneCandidate[],
): UnavailableExecutor[] {
  const verdict = new Map<string, UnavailableState | null>();
  for (const facts of phases) {
    for (const id of facts.candidateIds) {
      const rule = facts.excluded.find((entry) => entry.candidate === id && isUnavailableState(entry.rule))?.rule;
      const state = rule !== undefined && isUnavailableState(rule) ? rule : null;
      if (!verdict.has(id)) verdict.set(id, state);
      else if (state === null) verdict.set(id, null);
    }
  }
  const lanesById = new Map(lanes.map((lane) => [lane.id, lane]));
  const out: UnavailableExecutor[] = [];
  for (const [executor, state] of verdict) {
    if (state === null) continue;
    const pools = lanesById.get(executor)?.modelLimits?.pools ?? [];
    // R8.2 keeps only an at-limit lane selectable through an open pool.
    if (state === 'at-limit' && pools.some((pool) => pool.state !== 'at-limit')) continue;
    out.push({ executor, state });
  }
  return out;
}

function ledgerEntry(lane: LaneCandidate, phases: readonly string[]): LaneLedgerEntry {
  const window = lane.limitWindow;
  const atLimitPools = hasPartialLimit(lane)
    ? (lane.modelLimits?.pools ?? []).filter((pool) => pool.state === 'at-limit')
    : [];
  return {
    lane: lane.id,
    phases: [...phases],
    limit: lane.limitState,
    ...(window === undefined ? {} : {
      window: {
        name: window.name,
        usedPct: window.usedPct,
        resetsAt: window.resetsAt === null ? null : new Date(window.resetsAt).toISOString(),
      },
    }),
    ...(atLimitPools.length === 0 ? {} : {
      modelsAtLimit: {
        models: atLimitPools.map((pool) => pool.key),
        window: atLimitPools.map((pool) => pool.label).join(', '),
      },
    }),
    projectedBurn: null,
  };
}

/** One entry per primary lane, then one per other lane with a per-model limit (R9.1). */
export function lanesLedger(
  phases: readonly BriefPhaseFacts[],
  lanes: readonly LaneCandidate[],
): LaneLedgerEntry[] {
  const primaries = new Map<string, string[]>();
  for (const facts of phases) {
    const candidate = facts.chosen?.candidate;
    if (candidate?.kind !== 'lane') continue;
    primaries.set(candidate.id, [...(primaries.get(candidate.id) ?? []), facts.phaseId]);
  }
  const lanesById = new Map(lanes.map((lane) => [lane.id, lane]));
  const out: LaneLedgerEntry[] = [];
  for (const [id, ids] of primaries) {
    const lane = lanesById.get(id) ?? phases.find((facts) => facts.chosen?.candidate.id === id)?.chosen?.candidate;
    if (lane?.kind === 'lane') out.push(ledgerEntry(lane, ids));
  }
  for (const lane of lanes) {
    if (!primaries.has(lane.id) && hasPartialLimit(lane)) out.push(ledgerEntry(lane, []));
  }
  return out;
}

export function routeWarnings(input: BriefInput, ledger: readonly LaneLedgerEntry[]): BriefWarning[] {
  const out: BriefWarning[] = [];
  for (const entry of ledger) {
    if (entry.limit !== 'near-limit' || entry.phases.length < 2) continue;
    const at = entry.window === undefined ? '' : ` at ${entry.window.name}${entry.window.usedPct === null ? '' : ` ${Math.round(entry.window.usedPct)}%`}`;
    out.push(warning('near-limit-concentration', entry.lane, `${entry.phases.length} primaries${at}`));
  }
  for (const lane of input.modelListFailures) out.push(warning('model-list-timeout', lane));
  if (input.seed.unmatched) out.push(warning('seed-unmatched'));
  if (input.seed.stale) out.push(warning('seed-stale'));
  if (input.usageUnreported) out.push(warning('usage-unreported'));
  return out;
}

/**
 * Advisory lifetime: the TTL, capped by the earliest reset of a chosen
 * near-limit lane (R12.2), from its usage window or its recent usage-limit
 * failure (R21).
 */
export function expiresAtOf(
  nowMs: number,
  ledger: readonly LaneLedgerEntry[],
  phases: readonly BriefPhaseFacts[],
): number {
  let expires = nowMs + ROUTE_BRIEF_TTL_MS;
  const cap = (resetMs: number): void => {
    if (Number.isFinite(resetMs)) expires = Math.min(expires, Math.max(nowMs, resetMs));
  };
  for (const entry of ledger) {
    if (entry.limit !== 'near-limit' || entry.phases.length === 0) continue;
    const reset = entry.window?.resetsAt;
    if (reset !== undefined && reset !== null) cap(Date.parse(reset));
  }
  for (const facts of phases) {
    const candidate = facts.chosen?.candidate;
    if (candidate?.kind !== 'lane' || candidate.limitState !== 'near-limit') continue;
    const recentReset = candidate.recentLimit?.resetsAt;
    if (recentReset !== undefined) cap(recentReset);
  }
  return expires;
}
