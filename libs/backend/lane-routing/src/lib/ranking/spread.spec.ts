import type { LaneLimitState, OutcomeTaskKind } from '@ptah-extension/shared';
import { CLOSENESS_BAND, TIE_BREAK_STEPS } from '../routing-constants';
import { toSubagentCandidate, type LaneCandidate, defaultLaneFacts } from './candidate.types';
import {
  emptyRotationState,
  lastCandidateId,
  rotationKey,
  withPick,
  type RotationState,
} from './rotation.store';
import {
  orderCappedOptions,
  spread,
  type RankedCandidate,
  type SpreadInput,
  type SpreadPreferences,
  type SpreadResult,
} from './spread';

function lane(
  id: string,
  limitState: LaneLimitState = 'confirmed-room',
  preferredRank?: number,
): LaneCandidate {
  return {
    kind: 'lane',
    id,
    cli: 'codex',
    family: 'codex',
    installed: true,
    facts: defaultLaneFacts(), disabled: false,
    limitState,
    ...(preferredRank !== undefined ? { preferredRank } : {}),
  };
}

function ranked(
  id: string,
  score: number,
  limitState: LaneLimitState = 'confirmed-room',
  preferredRank?: number,
): RankedCandidate {
  return { candidate: lane(id, limitState, preferredRank), score };
}

function subagent(role: string, score: number): RankedCandidate {
  return { candidate: toSubagentCandidate(role), score };
}

function decide(
  candidates: readonly RankedCandidate[],
  rotation: RotationState = emptyRotationState(),
  preferences?: SpreadPreferences,
  phaseId = 'build',
  taskKind: OutcomeTaskKind = 'implement',
): SpreadResult {
  return spread({ phaseId, taskKind, candidates, preferences, rotation });
}

function pickId(result: SpreadResult): string {
  const id = result.pick?.candidate.id;
  if (id === undefined) throw new Error('expected a pick');
  return id;
}

function ids(result: SpreadResult): string[] {
  return result.ranking.map((entry) => entry.candidate.id);
}

it('scores no-usage-source as neutral (no penalty), keeps unknown below room, and excludes at-limit (R16)', () => {
  const unknown = lane('unknown', 'unknown');
  const noSource: LaneCandidate = {
    ...unknown,
    id: 'no-source',
    limitEvidence: { lookup: 'ok', state: 'unknown', status: 'no-usage-source', readAt: null },
  };
  const result = decide([
    ranked('room', 50),
    { candidate: noSource, score: 50 },
    { candidate: unknown, score: 50 },
    ranked('blocked', 50, 'at-limit'),
  ]);
  expect(result.rankingByTotal.map(({ candidate, total }) => [candidate.id, total]))
    .toEqual([['room', 50], ['no-source', 50], ['unknown', 45]]);
});

it('rotates six equal primaries through a cap of four and protects strictly higher totals', () => {
  const peers = ['f', 'e', 'd', 'c', 'b', 'a'].map((laneId) => ({ laneId, score: 80 }));
  let last: string | null = null;
  const offered = new Set<string>();
  for (let round = 0; round < peers.length; round++) {
    const cut: ReturnType<typeof orderCappedOptions<(typeof peers)[number]>> = orderCappedOptions(peers, 4, last);
    expect(cut.options).toHaveLength(4);
    for (const row of cut.options) offered.add(row.laneId);
    last = cut.firstBoundaryId ?? null;
  }
  expect(offered.size).toBe(6);
  expect(orderCappedOptions([{ laneId: 'low', score: 79 }, ...peers], 2, 'c').options)
    .toEqual([{ laneId: 'd', score: 80 }, { laneId: 'e', score: 80 }]);
});

describe('spread requirement 7.1', () => {
  it('keeps the first tie-break pick and cursor when rotation is disabled', () => {
    const candidates = [ranked('a', 80), ranked('b', 80)];
    const rotation = withPick(emptyRotationState(), 'build|implement', 'a');
    const first = spread({ phaseId: 'build', taskKind: 'implement', candidates, rotation, rotate: false });
    const second = spread({ phaseId: 'build', taskKind: 'implement', candidates, rotation: first.rotation, rotate: false });
    expect(pickId(first)).toBe('a');
    expect(pickId(second)).toBe('a');
    expect(first.rotation).toBe(rotation);
    expect(second.rotationChangedChoice).toBe(false);
  });
  it('chooses N different lanes across N consecutive decisions for one key', () => {
    const candidates = [ranked('a', 50), ranked('b', 50), ranked('c', 50)];
    const picks: string[] = [];
    let rotation = emptyRotationState();
    let changed = false;
    for (let step = 0; step < candidates.length; step += 1) {
      const result = decide(candidates, rotation);
      picks.push(pickId(result));
      changed = result.rotationChangedChoice;
      rotation = result.rotation;
    }

    expect(new Set(picks).size).toBe(candidates.length);
    expect(picks).toEqual(['a', 'b', 'c']);
    expect(changed).toBe(true);
    const wrapped = decide(candidates, rotation);
    expect(pickId(wrapped)).toBe('a');
    expect(wrapped.rotationChangedChoice).toBe(false);
    expect(wrapped.key).toBe('build|implement');
  });
});

describe('spread requirement 7.2', () => {
  it('chooses the confirmed-room lane when the other is within B and unknown', () => {
    const result = decide([
      ranked('unknown-lane', 80, 'unknown'),
      ranked('room', 78, 'confirmed-room'),
    ]);

    expect(pickId(result)).toBe('room');
    expect(ids(result)).toEqual(['room', 'unknown-lane']);
  });

  it('chooses confirmed-room over near-limit inside the band', () => {
    const result = decide([
      ranked('near', 80, 'near-limit'),
      ranked('room', 76, 'confirmed-room'),
    ]);

    expect(pickId(result)).toBe('room');
  });

  it('ranks unknown ahead of near-limit and does not treat unknown as room', () => {
    const unknownVsNear = decide([
      ranked('near', 50, 'near-limit'),
      ranked('missing', 50, 'unknown'),
    ]);
    expect(pickId(unknownVsNear)).toBe('missing');

    const roomWins = decide([
      ranked('missing', 80, 'unknown'),
      ranked('room', 76, 'confirmed-room'),
    ]);
    expect(pickId(roomWins)).toBe('room');
    expect(ids(roomWins)).toEqual(['room', 'missing']);
  });

  it('rotates across limit classes when adjusted totals are within the band', () => {
    const key = rotationKey('build', 'implement');
    const rotation = withPick(emptyRotationState(), key, 'room');
    const result = decide(
      [ranked('missing', 80, 'unknown'), ranked('room', 80, 'confirmed-room')],
      rotation,
    );

    expect(pickId(result)).toBe('missing');
  });
});

describe('spread requirement 7.3', () => {
  const leader = 80;

  it('pins the documented closeness band', () => {
    expect(CLOSENESS_BAND).toBe(5);
  });

  it('keeps a lane inside the band when it trails by B-1', () => {
    const key = rotationKey('build', 'implement');
    const rotation = withPick(emptyRotationState(), key, 'leader');
    const result = decide(
      [
        ranked('leader', leader),
        ranked('weaker', leader - (CLOSENESS_BAND - 1)),
      ],
      rotation,
    );

    expect(pickId(result)).toBe('weaker');
    expect(result.rotationChangedChoice).toBe(true);
  });

  it('keeps a lane inside the band when it trails by exactly B', () => {
    const key = rotationKey('build', 'implement');
    const rotation = withPick(emptyRotationState(), key, 'leader');
    const result = decide(
      [ranked('leader', leader), ranked('weaker', leader - CLOSENESS_BAND)],
      rotation,
    );

    expect(pickId(result)).toBe('weaker');
  });

  it('does not rotate a lane that trails by B+1', () => {
    const key = rotationKey('build', 'implement');
    const onLeader = withPick(emptyRotationState(), key, 'leader');
    const onWeaker = withPick(emptyRotationState(), key, 'weaker');
    const candidates = [
      ranked('leader', leader),
      ranked('weaker', leader - (CLOSENESS_BAND + 1)),
    ];

    expect(pickId(decide(candidates, onLeader))).toBe('leader');
    const held = decide(candidates, onWeaker);
    expect(pickId(held)).toBe('leader');
    expect(held.rotationChangedChoice).toBe(false);
    expect(ids(held)).toEqual(['leader', 'weaker']);
  });
});

describe('spread requirement 7.4', () => {
  it('returns the same choice for the same inputs and rotation state', () => {
    const rotation = withPick(
      emptyRotationState(),
      rotationKey('build', 'implement'),
      'a',
    );
    const input: SpreadInput = {
      phaseId: 'build',
      taskKind: 'implement',
      candidates: [
        ranked('a', 80),
        ranked('b', 78),
        ranked('c', 70, 'near-limit'),
      ],
      preferences: { prefer: ['b'] },
      rotation,
    };
    const before = rotation.entries.map((entry) => ({ ...entry }));

    expect(spread(input)).toEqual(spread(input));
    expect(rotation.entries).toEqual(before);
  });
});

describe('spread requirement 7.6', () => {
  it('drops an at-limit lane and advances the stored cursor by id', () => {
    const candidates = [ranked('a', 50), ranked('b', 50), ranked('c', 50)];
    let rotation = emptyRotationState();
    expect(pickId(decide(candidates, rotation))).toBe('a');
    rotation = decide(candidates, rotation).rotation;
    expect(pickId(decide(candidates, rotation))).toBe('b');
    rotation = decide(candidates, rotation).rotation;

    const skipped = decide(
      [ranked('a', 50), ranked('b', 50, 'at-limit'), ranked('c', 50)],
      rotation,
    );
    expect(pickId(skipped)).toBe('c');
    expect(ids(skipped)).toEqual(['c', 'a']);
    rotation = skipped.rotation;

    const returned = decide(candidates, rotation);
    expect(pickId(returned)).toBe('a');
    const reentered = decide(candidates, returned.rotation);
    expect(pickId(reentered)).toBe('b');
  });

  it('keeps the pick in the boosted band when the last lane becomes at-limit', () => {
    const key = rotationKey('build', 'implement');
    const rotation = withPick(emptyRotationState(), key, 'c');
    const result = decide(
      [
        ranked('a', 50, 'confirmed-room', 1),
        ranked('c', 50, 'at-limit', 2),
        ranked('b', 50, 'confirmed-room', 3),
      ],
      rotation,
    );

    expect(pickId(result)).toBe('a');
  });

  it('ignores an at-limit lane even when its score is higher', () => {
    const result = decide([ranked('hot', 100, 'at-limit'), ranked('room', 40)]);

    expect(pickId(result)).toBe('room');
    expect(ids(result)).toEqual(['room']);
  });
});

describe('spread tie-break', () => {
  it('offers the rotated band first and exposes the separate total order', () => {
    const key = rotationKey('build', 'implement');
    const rotation = withPick(emptyRotationState(), key, 'a');
    const result = decide(
      [
        ranked('a', 80),
        ranked('b', 80),
        ranked('c', 83, 'unknown'),
        ranked('d', 70),
      ],
      rotation,
    );

    expect(pickId(result)).toBe('b');
    expect(ids(result)).toEqual(['b', 'c', 'a', 'd']);
    expect(result.rankingByTotal.map(({ candidate }) => candidate.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(result.rotationChangedChoice).toBe(true);
  });

  it('orders a preferred id ahead of an earlier id inside the band', () => {
    const result = decide(
      [ranked('a', 50), ranked('b', 50)],
      emptyRotationState(),
      { prefer: ['b'] },
    );

    expect(pickId(result)).toBe('b');
    expect(result.preferenceChangedChoice).toBe(true);
    expect(result.rotationChangedChoice).toBe(false);
  });

  it('lets a preference boost change which lane leads the band', () => {
    const result = decide(
      [ranked('a', 80), ranked('b', 70)],
      emptyRotationState(),
      { prefer: ['b'] },
    );

    expect(pickId(result)).toBe('b');
    expect(result.preferenceChangedChoice).toBe(true);
  });

  it('lets a preference boost outweigh the near-limit adjustment', () => {
    const result = decide(
      [ranked('room', 50), ranked('near', 50, 'near-limit')],
      emptyRotationState(),
      { prefer: ['near'] },
    );

    expect(pickId(result)).toBe('near');
    expect(result.preferenceChangedChoice).toBe(true);
  });

  it('orders preferredRank ascending, and ranked before unranked', () => {
    const result = decide([
      ranked('a', 50, 'confirmed-room', 0),
      ranked('c', 50),
      ranked('b', 50, 'confirmed-room', 2),
      ranked('d', 50, 'confirmed-room', 1),
    ]);

    expect(pickId(result)).toBe('d');
    expect(result.preferenceChangedChoice).toBe(true);
  });

  it('orders a lane ahead of a subagent in the same limit class', () => {
    const result = decide([subagent('alpha', 50), ranked('z', 50, 'unknown')]);

    expect(pickId(result)).toBe('z');
  });

  it('applies the unknown limit adjustment to a subagent', () => {
    const result = decide([
      ranked('near', 50, 'near-limit'),
      ranked('room', 50),
      subagent('helper', 50),
    ]);

    expect(ids(result)).toEqual(['room', 'subagent:helper', 'near']);
  });

  it('does not treat a subagent as better than the best lane class', () => {
    const result = decide([
      ranked('missing', 50, 'unknown'),
      subagent('helper', 50),
    ]);

    expect(pickId(result)).toBe('missing');
  });

  it('rotates subagents by id when no lane is eligible', () => {
    const result = decide([subagent('b', 50), subagent('a', 50)]);

    expect(pickId(result)).toBe('subagent:a');
  });

  it('advances by tie-break order when the last pick is still eligible', () => {
    const key = rotationKey('build', 'implement');
    const rotation = withPick(emptyRotationState(), key, 'a');
    const result = decide(
      [
        ranked('b', 50, 'confirmed-room', 3),
        ranked('c', 50, 'confirmed-room', 2),
        ranked('a', 50, 'confirmed-room', 1),
      ],
      rotation,
    );

    expect(pickId(result)).toBe('c');
  });

  it('places a cursor whose candidate is absent by id order', () => {
    const key = rotationKey('build', 'implement');
    const rotation = withPick(emptyRotationState(), key, 'm');
    const result = decide(
      [
        ranked('a', 50, 'confirmed-room', 1),
        ranked('z', 54, 'confirmed-room', 3),
      ],
      rotation,
    );

    expect(pickId(result)).toBe('z');
  });

  it.each([
    ['absent', []],
    ['hard-excluded', [ranked('b', 90, 'at-limit')]],
  ])('selects the ordinal successor in a mixed-score band when the cursor is %s', (_label, extra) => {
    const rotation = withPick(emptyRotationState(), rotationKey('build', 'implement'), 'b');
    const result = decide(
      [ranked('a', 80), ranked('z', 78), ranked('m', 77), ranked('c', 74), ...extra],
      rotation,
    );
    expect(pickId(result)).toBe('m');
    expect(ids(result)).toEqual(['m', 'a', 'z', 'c']);
    expect(result.rankingByTotal.map(({ candidate }) => candidate.id)).toEqual(['a', 'z', 'm', 'c']);
  });

  it('leaves another phase key untouched', () => {
    const other = rotationKey('plan-phase', 'plan');
    const rotation = withPick(emptyRotationState(), other, 'kept');
    const result = decide([ranked('a', 50)], rotation);

    expect(lastCandidateId(result.rotation, other)).toBe('kept');
    expect(lastCandidateId(result.rotation, result.key)).toBe('a');
  });

  it('returns no pick when every lane is at-limit', () => {
    const rotation = emptyRotationState();
    const result = decide([ranked('a', 80, 'at-limit')], rotation);

    expect(result.pick).toBeNull();
    expect(result.ranking).toEqual([]);
    expect(result.rotation).toBe(rotation);
    expect(result.rotationChangedChoice).toBe(false);
    expect(result.preferenceChangedChoice).toBe(false);
  });

  it('rejects a duplicate candidate id', () => {
    expect(() => decide([ranked('a', 50), ranked('a', 40)])).toThrow(/unique/);
  });

  it('rejects a score off the routing scale', () => {
    expect(() => decide([ranked('a', 101)])).toThrow(/integer/);
  });

  it('rejects an unknown runtime limit state even with a supplied total', () => {
    expect(() => decide([{ ...ranked('a', 50, 'constructor' as LaneLimitState), total: 50 }]))
      .toThrow(/invalid limit state/);
  });

  it('rejects non-finite base totals from unchecked score parts', () => {
    const parts = { prior: 50, learned: 0, preference: 0, limit: 0 };
    expect(() => decide([{ ...ranked('a', 50), parts: { ...parts, override: NaN } }]))
      .toThrow(/base total must be finite/);
    expect(() => decide([{ ...ranked('a', 50), total: 50, parts: { ...parts, preference: Infinity } }]))
      .toThrow(/base total must be finite/);
  });
});

describe('additive spread', () => {
  it('rotates negative totals within five points of the actual maximum', () => {
    const result = decide([
      { ...ranked('leader', 5), total: -3 },
      { ...ranked('edge', 5), total: -8 },
      { ...ranked('outside', 5), total: -9 },
    ], withPick(emptyRotationState(), rotationKey('build', 'implement'), 'leader'));
    expect(result.pick).toMatchObject({ candidate: { id: 'edge' }, total: -8 });
    expect(ids(result)).toEqual(['edge', 'leader', 'outside']);
  });

  it('breaks equal totals by preference rank, limit class, executor kind and ordinal id', () => {
    expect(TIE_BREAK_STEPS).toEqual(['total', 'preferenceRank', 'limitClass', 'executorKind', 'candidateId']);
    const result = decide([
      { ...ranked('z', 50), total: 70 },
      { ...ranked('a', 50), total: 70 },
      { ...ranked('unknown', 50, 'unknown'), total: 70 },
      { ...subagent('a', 50), total: 70 },
      { ...ranked('near', 50, 'near-limit'), total: 70 },
      { ...ranked('pref-first', 50, 'near-limit'), total: 58 },
      { ...ranked('pref-second', 50), total: 62 },
    ], emptyRotationState(), { prefer: ['pref-first', 'pref-second'] });
    expect(result.ranking.map(({ total }) => total)).toEqual(Array(7).fill(70));
    expect(ids(result)).toEqual([
      'pref-first', 'pref-second', 'a', 'z', 'unknown', 'subagent:a', 'near',
    ]);
  });

  it('compares the unboosted result from the original rotation cursor', () => {
    const key = rotationKey('build', 'implement');
    const incoming = withPick(emptyRotationState(), key, 'a');
    const candidates = [ranked('a', 60), ranked('b', 59), ranked('c', 54)];
    const result = decide(candidates, incoming, { prefer: ['b'] });
    expect(pickId(result)).toBe('b');
    expect(result.preferenceChangedChoice).toBe(false);
    expect(pickId(decide(candidates, result.rotation))).toBe('a');
    expect(lastCandidateId(incoming, key)).toBe('a');
    expect(lastCandidateId(result.rotation, key)).toBe('b');
  });

  it('reports the rule list and both overridden sources without stacking boosts', () => {
    const result = spread({
      phaseId: 'build',
      taskKind: 'implement',
      candidates: [ranked('a', 50, 'confirmed-room', 1), ranked('b', 50), ranked('c', 50)],
      rotation: emptyRotationState(),
      preferences: { prefer: ['b'] },
      rulePrefer: ['c'],
    });
    expect(result).toMatchObject({
      preferenceSource: 'rule',
      overriddenPreferenceSources: ['call', 'configured'],
      preferenceMatches: [{ entry: 'c', status: 'matched' }],
    });
    expect(result.ranking.map(({ candidate, total }) => [candidate.id, total]))
      .toEqual([['c', 62], ['a', 50], ['b', 50]]);
  });

  it.each([
    { description: 'empty rule', prefer: ['b'], source: 'call', ignored: ['rule'], pick: 'b', overridden: ['configured'] },
    { description: 'empty rule and call', prefer: [], source: 'configured', ignored: ['rule', 'call'], pick: 'a', overridden: [] },
  ])('preserves the lower-precedence boost with $description', ({ prefer, source, ignored, pick, overridden }) => {
    const result = spread({
      phaseId: 'build',
      taskKind: 'implement',
      candidates: [ranked('a', 50, 'confirmed-room', 1), ranked('b', 50)],
      rotation: emptyRotationState(),
      preferences: { prefer },
      rulePrefer: [],
    });
    expect(result).toMatchObject({
      preferenceSource: source,
      overriddenPreferenceSources: overridden,
      preferenceMatches: [
        ...ignored.map((source) => ({ source, status: 'empty, ignored' })),
        { entry: pick, status: 'matched' },
      ],
      pick: { candidate: { id: pick }, total: 62 },
    });
  });

  it('uses the full inventory to report ineligible preferences without falling through to configuration', () => {
    const room = ranked('room', 50, 'confirmed-room', 1);
    const result = spread({
      phaseId: 'build',
      taskKind: 'implement',
      candidates: [room],
      inventory: [room.candidate, lane('hot', 'at-limit')],
      rotation: emptyRotationState(),
      preferences: { prefer: ['hot'] },
    });
    expect(result).toMatchObject({
      preferenceSource: 'call',
      overriddenPreferenceSources: ['configured'],
      preferenceMatches: [{ entry: 'hot', status: 'ineligible' }],
      pick: { total: 50 },
      preferenceChangedChoice: false,
    });
  });

  it('replaces a carried preference part while retaining the override and legacy score', () => {
    const result = decide([{
      ...ranked('a', 50),
      total: 108,
      parts: { prior: 50, learned: 5, limit: 0, preference: 8, override: 45 },
    }], emptyRotationState(), { prefer: ['a'] });
    expect(result.pick).toMatchObject({
      total: 112,
      score: 50,
      parts: { preference: 12, override: 45 },
    });
  });

  it('applies totalOverride after preference and in the counterfactual while preserving parts sum and closeness band', () => {
    const sub = {
      ...subagent('design', 50),
      total: 50,
      parts: { prior: 50, learned: 5, limit: -5, preference: 0 },
      totalOverride: { target: 100, label: 'builtin design/visual-review subagent' },
    };
    const competitor = {
      ...ranked('codex', 92),
      total: 97,
      parts: { prior: 92, learned: 5, limit: 0, preference: 0 },
    };

    // Call prefers the overridden subagent: total stays 100 (not 112), override adjusts to 38, competitor at 97 stays in band.
    const preferred = decide([sub, competitor], emptyRotationState(), { prefer: ['subagent:design'] });
    expect(preferred.pick).toMatchObject({
      candidate: { id: 'subagent:design' },
      total: 100,
      parts: {
        prior: 50,
        learned: 5,
        limit: -5,
        preference: 12,
        override: 38,
        overrideLabel: 'builtin design/visual-review subagent',
      },
    });
    const parts = preferred.pick?.parts;
    expect(parts).toBeDefined();
    if (parts) {
      expect(parts.prior + parts.learned + parts.preference + parts.limit + (parts.override ?? 0)).toBe(100);
    }
    // Counterfactual also applies totalOverride (100 vs 97), so preference did not change the choice.
    expect(preferred.preferenceChangedChoice).toBe(false);

    // Rotation proves competitor at 97 stays inside the 5-point band of 100.
    const key = rotationKey('build', 'implement');
    const rotated = decide([sub, competitor], withPick(emptyRotationState(), key, 'subagent:design'), {
      prefer: ['subagent:design'],
    });
    expect(pickId(rotated)).toBe('codex');
    expect(rotated.rotationChangedChoice).toBe(true);

    // Rejects non-finite totalOverride target.
    expect(() =>
      decide([{ ...sub, totalOverride: { target: Number.NaN, label: 'bad' } }]),
    ).toThrow(/total override must be finite/);
  });
});
