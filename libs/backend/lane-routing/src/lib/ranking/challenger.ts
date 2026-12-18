import type { OutcomeTaskKind } from '@ptah-extension/shared';
import type { ExplorationHistory } from '../matrix/choice-evidence';
import { CHALLENGE_DUE, EXPLORATION_MIN_SAMPLES, NEUTRAL_SCORE } from '../routing-constants';
import type { ChallengeClock } from './rotation.store';
import { hasNoUsageSource, type CandidateScore } from './score';
import type { RouteDecideArgs } from '../contracts/route-decide-args.schema';

type Gate = Extract<RouteDecideArgs, { stage: 'gate-0.1' }>;

export function lowRiskPhase(phase: Gate['phases'][number], depth: Gate['depth']): boolean {
  if (phase.reviews?.length) return false;
  switch (phase.kind) {
    case 'docs':
    case 'research':
      return phase.shape === 'docs';
    case 'tests':
      return phase.shape === 'test';
    case 'implement':
      return phase.shape === 'mechanical' && depth !== 'Full';
    default:
      return false;
  }
}

export interface Challenge {
  laneId: string;
  sampleCount: number;
  reason: 'cold-lane' | 'low-share' | 'unreviewed';
}

export function advanceClock(clock: ChallengeClock, kind: OutcomeTaskKind, challenged: boolean): ChallengeClock {
  const counts = clock.sinceLastChallenge;
  return {
    version: 1,
    sinceLastChallenge: {
      ...counts,
      [kind]: challenged ? 0 : Math.min(CHALLENGE_DUE, (counts[kind] ?? 0) + 1),
    },
  };
}

export function selectChallenger(
  history: ExplorationHistory,
  incumbent: string,
  primaries: readonly CandidateScore[],
): Challenge | undefined {
  const pool: { challenge: Challenge; runs: number; total: number; priority: number }[] = [];
  for (const { candidate, parts, total } of primaries) {
    if (candidate.kind !== 'lane' || !candidate.installed || candidate.disabled ||
        candidate.facts.health.state !== 'healthy' || candidate.recentLimit ||
        !parts || parts.prior < NEUTRAL_SCORE || parts.priorSource === 'user' || parts.explore) continue;
    const laneId = candidate.ptahCliId ?? candidate.id;
    if (laneId === incumbent) continue;
    if (candidate.limitState !== 'confirmed-room' && !hasNoUsageSource(candidate)) continue;
    const { sampleCount, reviewCount } = history.quality.get(laneId) ?? { sampleCount: 0, reviewCount: 0 };
    const runs = history.byLane.get(laneId) ?? 0;
    const cold = sampleCount < EXPLORATION_MIN_SAMPLES;
    const lowShare = history.automatic === 0 || runs * 10 < history.automatic;
    if (!cold && !lowShare && reviewCount > 0) continue;
    pool.push({
      challenge: { laneId, sampleCount, reason: cold ? 'cold-lane' : lowShare ? 'low-share' : 'unreviewed' },
      runs, total: total ?? parts.prior, priority: Math.min(sampleCount, EXPLORATION_MIN_SAMPLES),
    });
  }
  pool.sort((a, b) => a.priority - b.priority || a.runs - b.runs || b.total - a.total ||
    (a.challenge.laneId < b.challenge.laneId ? -1 : a.challenge.laneId > b.challenge.laneId ? 1 : 0));
  return pool[0]?.challenge;
}
