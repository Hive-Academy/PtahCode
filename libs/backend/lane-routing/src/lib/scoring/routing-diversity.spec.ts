import type { LaneOutcomeSummary } from '@ptah-extension/shared';
import { deriveChoiceEvidence } from '../matrix/choice-evidence';
import type { MatrixProfile } from '../matrix/matrix.types';
import type { GatheredCall } from '../pipeline/gather';
import { planRoutePhases, taskKindFor, type GateArgs } from '../pipeline/phase-plan';
import { isSendable, resolvePhase } from '../pipeline/phase-resolve';
import { defaultLaneFacts, type LaneCandidate } from '../ranking/candidate.types';
import { advanceClock, lowRiskPhase, selectChallenger } from '../ranking/challenger';
import { emptyRotationState, type ChallengeClock } from '../ranking/rotation.store';
import type { CandidateScore } from '../ranking/score';
import { CHALLENGE_DUE } from '../routing-constants';

const now = Date.UTC(2026, 11, 1);
type Phase = GateArgs['phases'][number];
const mechanical: Phase = { id: 'p', kind: 'implement', shape: 'mechanical' };

function lane(id: string): LaneCandidate {
  return {
    id, family: id, kind: 'lane', installed: true, disabled: false,
    ...(id === 'codex' || id === 'grok' ? { cli: id } : { cli: 'ptah-cli', ptahCliId: id }),
    limitState: 'confirmed-room', facts: defaultLaneFacts('confirmed-room'),
  };
}

function primary(id: string, total: number, prior = 50): CandidateScore {
  return {
    candidate: id === 'grok' ? { ...lane(id), limitState: 'at-limit' } : lane(id),
    total, score: prior, model: id, provenance: 'reported', profileModel: id,
    cell: { kind: 'unknown' }, noProfile: false,
    parts: { prior, learned: total - prior, preference: 0, limit: 0 },
  };
}

function replay(phase: Phase, depth: GateArgs['depth'], trace = false, seed = 80) {
  const kind = taskKindFor(phase.kind);
  const alternate = seed === 80 ? 'antigravity' : 'neon';
  const pool = trace
    ? [primary(alternate, seed + 5, seed), primary('llama', 47), primary('unsloth', 60), primary('grok', 45)]
    : Array.from({ length: 6 }, (_, i) => primary('cold' + i, 55));
  const quality = new Map<string, { sampleCount: number; reviewCount: number }>();
  if (trace) {
    quality.set('llama', { sampleCount: 2, reviewCount: 0 });
    quality.set('unsloth', { sampleCount: 13, reviewCount: 0 });
  }
  const byLane = new Map<string, number>();
  let clock: ChallengeClock = { version: 1, sinceLastChallenge: {} };
  const forced: [number, string][] = [];
  for (let turn = 1; turn <= 50; turn++) {
    const due = clock.sinceLastChallenge[kind] === CHALLENGE_DUE;
    const challenge = due && lowRiskPhase(phase, depth)
      ? selectChallenger({ quality, byLane, automatic: turn - 1 }, 'codex', pool, kind,
          clock.lastChallenger?.[kind]) : undefined;
    const id = challenge?.laneId ?? 'codex';
    if (challenge) forced.push([turn, id]);
    clock = advanceClock(clock, kind, challenge?.laneId);
    byLane.set(id, (byLane.get(id) ?? 0) + 1);
    quality.set(id, { sampleCount: (quality.get(id)?.sampleCount ?? 0) + 1, reviewCount: 0 });
  }
  expect(byLane.get('codex')).toBe(50 - forced.length);
  return forced;
}

it.each([80, 50])('replays a0837255 with alternate prior %i', seed => {
  const alternate = seed === 80 ? 'antigravity' : 'neon';
  expect(replay(mechanical, 'Partial', true, seed)).toEqual([
    [10, alternate], [20, 'llama'], [30, 'unsloth'], [40, alternate], [50, 'unsloth'],
  ]);
});

it.each([
  ['tests', 'test', 5], ['research', 'docs', 5], ['docs', 'docs', 5],
  ['implement', 'contract', 0], ['implement', 'mechanical', 0], ['review', 'review', 0],
  ['architecture', 'docs', 0], ['design', 'docs', 0], ['implement', 'logic', 0],
] as const)('Full %s with %s shape gets %i forced picks', (kind, shape, count) => {
  expect(replay({ id: 'p', kind, shape }, 'Full')).toHaveLength(count);
});

function delivery(id: string, index: number): LaneOutcomeSummary {
  return {
    runId: id + index, laneId: id, family: id, model: id, effort: 'medium', taskKind: 'implement',
    verdict: 'delivered', failureClass: null, finalReview: null, reviseRounds: 0, endedAt: now,
    routingSource: index < 0 ? 'pin' : 'ranking', durationMs: null, costUsd: null,
    inputTokens: null, outputTokens: null,
  };
}

function gather(rows: LaneOutcomeSummary[], rotation: GatheredCall['rotation']): GatheredCall {
  const seeds: MatrixProfile[] = ['codex', 'provider', 'neutral'].map((family, i) => ({
    family, model: family,
    cells: {
      implement: { kind: 'value', score: [80, 65, 50][i], source: 'seed', stale: false, asOf: '2026-11-01' },
      docs: { kind: 'unknown' }, plan: { kind: 'unknown' }, tests: { kind: 'unknown' },
      research: { kind: 'unknown' }, review: { kind: 'unknown' },
    },
  }));
  const lanes: LaneCandidate[] = [lane('codex'), lane('provider'), {
    ...lane('neutral'), limitState: 'unknown',
    limitEvidence: { lookup: 'ok', state: 'unknown', status: 'no-usage-source', readAt: null },
  }];
  return {
    lanes, rotation, roles: [], missing: [], detailReasons: [], rotationUnavailable: false,
    models: new Map(lanes.map(({ id }) => [id, {
      configuredModel: { id, provenance: 'configured' }, models: [{ id, provenance: 'reported' }],
    }])),
    matrix: {
      reasons: [], evidence: deriveChoiceEvidence(rows, now, seeds), outcomeFigures: () => null,
      resolve: (family, model, taskKind) => {
        const cell = seeds.find(seed => seed.model === model)?.cells[taskKind] ?? { kind: 'unknown' };
        return { family, model, taskKind, cell, score: cell.kind === 'value' ? cell.score : 50,
          noProfile: cell.kind === 'unknown', profileModel: model };
      },
    },
  };
}

function plan(gathered: GatheredCall, clock: ChallengeClock, options: Partial<GateArgs> = {}) {
  const args: GateArgs = {
    stage: 'gate-0.1', request: 'Mechanical change', taskType: 'FEATURE', depth: 'Partial',
    phases: [mechanical], ...options,
  };
  return planRoutePhases(args.phases, args, gathered, gathered.rotation, false, [], () => undefined,
    true, undefined, undefined, true, clock);
}

it.each([true, false])('recomputes 40 automatic deliveries, incumbent model stub %s', withModel => {
  const rows = Array.from({ length: 57 }, (_, i) => delivery('codex', -i - 1));
  let clock: ChallengeClock = { version: 1, sinceLastChallenge: {} };
  let rotation = emptyRotationState();
  const picks: string[] = [];
  for (let turn = 0; turn < 40; turn++) {
    const { plans: [phase], cursor } = plan(gather(rows, rotation), clock);
    rotation = cursor;
    expect(phase.rankedByTotal?.[0].scored).toMatchObject({ total: 88, parts: { prior: 80, learned: 8 } });
    const incumbent = phase.rankedByTotal?.[0];
    if (!incumbent) throw new Error('missing leader');
    if (phase.challenge) expect(isSendable(phase)).toBe(false);
    const resolved = resolvePhase(phase, {
      mode: withModel ? 'model' : 'ranking', blockedCause: null, limited: new Set(),
      outcome: withModel ? {
        sent: true, succeeded: true, requestCause: null, notFoundDetail: null,
        answers: new Map([['p', { cause: null, choice: 'o1', confidence: 1, proposal: null }]]),
        offered: new Map([['p', [{ laneId: 'codex', family: 'codex', model: 'codex',
          limitState: 'confirmed-room', score: 88 }]]]),
        inputTokens: null, outputTokens: null, outcomeFigures: 0,
      } : null,
    });
    if (resolved.kind !== 'chosen') throw new Error('missing pick');
    picks.push(resolved.candidate.id);
    rows.push(delivery(resolved.candidate.id, turn));
    clock = advanceClock(clock, phase.taskKind, phase.challenge?.laneId);
  }
  expect(picks.filter(id => id === 'codex')).toHaveLength(36);
  expect(picks.filter(id => id !== 'codex')).toEqual(['provider', 'neutral', 'provider', 'neutral']);
});

it('holds a due slot through high risk, empty pool and failed history, then challenges once', () => {
  const gathered = gather([], emptyRotationState());
  let clock: ChallengeClock = { version: 1, sinceLastChallenge: { implement: 9 } };
  for (let i = 0; i < 12; i++) {
    const phase = plan(gathered, clock, { depth: 'Full' }).plans[0];
    expect(phase.challenge).toBeUndefined();
    expect(phase.ranked[0].scored.parts?.exploration).toBe(0);
    expect(phase.countsForChallenge).toBe(false);
  }
  expect(plan({ ...gathered, lanes: gathered.lanes.slice(0, 1) }, clock).plans[0].challenge).toBeUndefined();
  clock = advanceClock(clock, 'implement');
  expect(plan({ ...gathered, historyUnavailable: true }, clock).plans[0].challenge).toBeUndefined();
  expect(plan(gathered, clock, { preferences: { prefer: ['codex'] } }).plans[0].challenge).toBeUndefined();
  expect(plan(gathered, clock, { pins: [{ phaseId: 'p', executor: 'codex' }] }).plans[0].challenge).toBeUndefined();
  expect(plan(gathered, clock).plans[0].challenge?.laneId).toBe('provider');
  expect(plan(gathered, advanceClock(clock, 'implement', 'provider')).plans[0].challenge).toBeUndefined();
});

it('rotates tied test primaries naturally before any challenge is due', () => {
  let rotation = emptyRotationState();
  let clock: ChallengeClock = { version: 1, sinceLastChallenge: {} };
  const winners = new Set<string>();
  for (let turn = 0; turn < 6; turn++) {
    const { plans: [phase], cursor } = plan(gather([], rotation), clock, {
      phases: [{ id: 'p', kind: 'tests', shape: 'test' }],
    });
    expect(phase.challenge).toBeUndefined();
    winners.add(phase.ranked[0].candidate.id);
    rotation = cursor;
    clock = advanceClock(clock, phase.taskKind);
  }
  expect(winners.size).toBeGreaterThan(1);
  expect(clock.sinceLastChallenge.tests).toBe(6);
});

it('excludes unsupported efforts, fixed rules and unclassified work when due', () => {
  const gathered = gather([], emptyRotationState());
  const clock: ChallengeClock = { version: 1, sinceLastChallenge: { implement: 9 } };
  const models = new Map(gathered.models);
  models.set('provider', {
    configuredModel: { id: 'provider', provenance: 'configured' },
    models: [{
      id: 'provider', provenance: 'reported',
      efforts: { provenance: 'native', supported: ['high'], default: null },
    }],
  });
  expect(plan({ ...gathered, models }, clock).plans[0].challenge?.laneId).toBe('neutral');
  const args: GateArgs = {
    stage: 'gate-0.1', request: 'Mechanical change', taskType: 'FEATURE', depth: 'Minimal',
    phases: [mechanical],
  };
  const ruled = planRoutePhases(args.phases, args, gathered, gathered.rotation, false, [], () => undefined,
    true, undefined, { rules: [{ id: 'fixed', match: { kind: 'implement' }, set: { effort: 'high' } }] },
    true, clock);
  expect(ruled.plans[0].challenge).toBeUndefined();
  expect(lowRiskPhase({ id: 'p', kind: 'implement' }, 'Minimal')).toBe(false);
  expect(lowRiskPhase({ ...mechanical, reviews: ['author'] }, 'Partial')).toBe(false);
});

it('keeps the cold bonus without forcing or counting an unshaped gate', () => {
  const clock: ChallengeClock = { version: 1, sinceLastChallenge: { implement: 9 } };
  const phase = plan(gather([], emptyRotationState()), clock, {
    phases: [{ id: 'p', kind: 'implement' }],
  }).plans[0];
  expect(phase.ranked[0].scored.parts?.exploration).toBe(5);
  expect(phase.challenge).toBeUndefined();
  expect(phase.countsForChallenge).toBe(false);
});

it('balances unverified automatic runs even when quality sample counts stay unequal', () => {
  const rows = [delivery('neutral', -1)];
  const picks: string[] = [];
  for (let turn = 0; turn < 6; turn++) {
    const phase = plan(gather(rows, emptyRotationState()), {
      version: 1, sinceLastChallenge: { implement: 9 },
    }).plans[0];
    const id = phase.challenge?.laneId;
    if (!id) throw new Error('missing challenger');
    picks.push(id);
    rows.push({ ...delivery(id, turn), verdict: 'unverified' });
  }
  expect(picks).toEqual(['provider', 'neutral', 'provider', 'neutral', 'provider', 'neutral']);
});
