import {
  buildLaneFacts,
  LANE_DEFAULT_MODEL,
  type LaneLimitState,
  type OutcomeTaskKind,
} from '@ptah-extension/shared';
import { AUTOMATIC_MATRIX_MODEL } from '../matrix/local-derivation';
import { FAMILY_PROFILE_MODEL, type MatrixCell, type ValueMatrixCell } from '../matrix/matrix.types';
import { CLOSENESS_BAND, NEUTRAL_SCORE } from '../routing-constants';
import { toSubagentCandidate, type LaneCandidate, defaultLaneFacts } from './candidate.types';
import {
  burnAdjustment,
  score,
  scoreResolvedCell,
  type ListedModel,
  type ScoreCell,
  type ScoreInput,
  type ScoreMatrix,
} from './score';

/**
 * Lookup that follows `profileModelFor`: `lane-default`, `auto`, and a
 * model with no row read the family profile (`*`).
 */
function matrixOf(
  rows: readonly (readonly [string, string, OutcomeTaskKind, number])[],
): ScoreMatrix {
  const scores = new Map<string, number>();
  for (const [family, model, taskKind, value] of rows) {
    scores.set(`${family}\0${model}\0${taskKind}`, value);
  }
  return {
    resolve(family, model, taskKind): ScoreCell {
      const own = scores.get(`${family}\0${model}\0${taskKind}`);
      const familyScore = scores.get(
        `${family}\0${FAMILY_PROFILE_MODEL}\0${taskKind}`,
      );
      const useFamily =
        model === LANE_DEFAULT_MODEL ||
        model === AUTOMATIC_MATRIX_MODEL ||
        own === undefined;
      const value = useFamily ? familyScore : own;
      if (value === undefined) {
        return {
          score: NEUTRAL_SCORE,
          cell: { kind: 'unknown' },
          profileModel: FAMILY_PROFILE_MODEL,
          noProfile: true,
        };
      }
      const cell: MatrixCell = {
        kind: 'value',
        score: value,
        source: 'seed',
        asOf: '2026-02-19',
        stale: false,
      };
      return {
        score: value,
        cell,
        profileModel: useFamily ? FAMILY_PROFILE_MODEL : model,
        noProfile: false,
      };
    },
  };
}

function lane(family: string, id = family): LaneCandidate {
  return {
    kind: 'lane',
    id,
    cli: 'codex',
    family,
    installed: true,
    facts: defaultLaneFacts(), disabled: false,
    limitState: 'confirmed-room',
  };
}

function listed(
  id: string,
  provenance: ListedModel['provenance'] = 'reported',
  auto?: boolean,
): ListedModel {
  return auto === undefined ? { id, provenance } : { id, provenance, auto };
}

const FAMILY = 50;

function codexMatrix(
  modelScores: Readonly<Record<string, number>>,
  familyScore = FAMILY,
): ScoreMatrix {
  const rows: (readonly [string, string, OutcomeTaskKind, number])[] = [
    ['codex', FAMILY_PROFILE_MODEL, 'implement', familyScore],
  ];
  for (const [model, value] of Object.entries(modelScores)) {
    rows.push(['codex', model, 'implement', value]);
  }
  return matrixOf(rows);
}

function valueCell(
  source: ValueMatrixCell['source'],
  score: number,
  sampleCount?: number,
): ValueMatrixCell {
  return {
    kind: 'value',
    score,
    source,
    asOf: '2026-02-19',
    stale: false,
    ...(sampleCount === undefined ? {} : { sampleCount }),
  };
}

describe('additive score', () => {
  it('gives every unknown cause the same limit part, between room and near-limit (R16)', () => {
    const room = lane('codex');
    const unknown = { ...room, limitState: 'unknown' } as const;
    const noSource: LaneCandidate = {
      ...unknown,
      limitEvidence: { lookup: 'ok', state: 'unknown', status: 'no-usage-source', readAt: null },
    };
    const cell = codexMatrix({}).resolve('codex', LANE_DEFAULT_MODEL, 'implement');
    const scoredRoom = scoreResolvedCell(room, cell, 1);
    const scoredUnknown = scoreResolvedCell(unknown, cell, 1);
    expect(scoreResolvedCell(noSource, cell, 1)).toEqual(scoredUnknown);
    expect(scoredRoom.parts.limit).toBe(0);
    expect(scoredUnknown.parts.limit).toBe(-5);
    expect(scoreResolvedCell({ ...unknown, limitEvidence: {
      lookup: 'ok', state: 'unknown', status: 'stale', readAt: null,
    } }, cell, 1).parts.limit).toBe(-5);
    expect(scoreResolvedCell({
      ...unknown,
      limitEvidence: { lookup: 'timeout', state: 'unknown', status: null, readAt: null },
    }, cell, 1).parts.limit).toBe(-5);
    expect(scoreResolvedCell({ ...unknown, limitEvidence: {
      lookup: 'ok', state: 'unknown', status: 'service-unavailable', readAt: null,
    } }, cell, 1).parts.limit).toBe(-5);
    expect(scoreResolvedCell({ ...noSource, limitState: 'near-limit' }, cell, 1).parts.limit).toBe(-10);
    expect(() => scoreResolvedCell({ ...noSource, limitState: 'at-limit' }, cell, 1)).toThrow('at-limit');
  });
  it.each([[0, 5], [2, 5], [3, 0]])(
    'applies exploration to %i local runs with bonus %i',
    (sampleCount, exploration) => {
      const local = valueCell('local', 90, sampleCount);
      const result = scoreResolvedCell(lane('codex'), {
        score: 90,
        cell: local,
        layers: { local, seed: valueCell('seed', 70) },
        noProfile: false,
        profileModel: FAMILY_PROFILE_MODEL,
      });
      expect(result.parts).toMatchObject({
        prior: 70, priorSource: 'seed', learned: 15, exploration, sampleCount,
      });
      expect(result.total).toBe(85 + exploration);
      const { prior, learned, preference, limit } = result.parts;
      expect(prior + learned + (result.parts.exploration ?? 0) + preference + limit).toBe(result.total);
      expect(result.score).toBe(90);
    },
  );

  it('suppresses learning and exploration for a user cell', () => {
    const user = valueCell('user', 12);
    const result = scoreResolvedCell(lane('codex'), {
      score: 12,
      cell: user,
      layers: { user, local: valueCell('local', 90, 2), seed: valueCell('seed', 70) },
      noProfile: false,
      profileModel: FAMILY_PROFILE_MODEL,
    });
    expect(result.parts).toMatchObject({ prior: 12, priorSource: 'user', learned: 0, exploration: 0 });
    expect(result.total).toBe(12);
  });

  it('caps negative legacy local learning and adds preference, limit and override points', () => {
    const local = valueCell('local', 0, 3);
    const result = scoreResolvedCell({ ...lane('codex'), limitState: 'near-limit' }, {
      score: 0,
      cell: local,
      noProfile: false,
      profileModel: FAMILY_PROFILE_MODEL,
    }, 4, 10);
    expect(result.parts).toEqual({
      prior: 50, priorSource: 'neutral', learned: -15, exploration: 0, sampleCount: 3,
      preference: 2, limit: -10, override: 10,
    });
    expect(result.total).toBe(37);
  });

  it('rejects unchecked limit states and non-finite overrides before scoring', () => {
    const candidate = lane('codex');
    const cell = codexMatrix({}, 65).resolve('codex', LANE_DEFAULT_MODEL, 'implement');
    expect(() => scoreResolvedCell({ ...candidate, limitState: 'constructor' as LaneLimitState }, cell))
      .toThrow(/invalid limit state/);
    expect(() => scoreResolvedCell(candidate, cell, undefined, Infinity))
      .toThrow(/score override must be finite/);
  });

  it('promotes by additive total even when the effective cell scores order models differently', () => {
    const matrix: ScoreMatrix = {
      resolve(_family, model) {
        const cell = model === 'learned'
          ? valueCell('local', 90, 3)
          : valueCell('seed', model === 'seeded' ? 72 : 50);
        return {
          score: cell.score,
          cell,
          profileModel: model === LANE_DEFAULT_MODEL ? FAMILY_PROFILE_MODEL : model,
          noProfile: false,
        };
      },
    };
    const result = score({
      candidate: { ...lane('codex'), cli: 'ptah-cli' },
      models: [listed('learned'), listed('seeded')],
    }, 'implement', matrix);
    expect(result).toMatchObject({ model: 'seeded', total: 77, score: 72 });
  });
});

describe('score', () => {
  it('pins the closeness band used to promote a listed model', () => {
    expect(CLOSENESS_BAND).toBe(5);
  });

  it('promotes a listed model that beats the family cell by more than B', () => {
    const result = score(
      {
        candidate: { ...lane('codex'), cli: 'ptah-cli' },
        models: [listed('gpt-5.4')],
        configuredModel: { id: 'configured-id', provenance: 'configured' },
      },
      'implement',
      codexMatrix({ 'gpt-5.4': FAMILY + CLOSENESS_BAND + 1 }),
    );

    expect(result.model).toBe('gpt-5.4');
    expect(result.provenance).toBe('reported');
    expect(result.score).toBe(FAMILY + CLOSENESS_BAND + 1);
    expect(result.profileModel).toBe('gpt-5.4');
    expect(result.noProfile).toBe(false);
    expect(result.cell).toMatchObject({ kind: 'value', source: 'seed' });
  });

  it('does not promote a listed model exactly B above the family cell', () => {
    const result = score(
      {
        candidate: lane('codex'),
        models: [listed('gpt-5.4')],
        configuredModel: { id: 'glm-5', provenance: 'configured' },
      },
      'implement',
      codexMatrix({
        'gpt-5.4': FAMILY + CLOSENESS_BAND,
        'glm-5': 70,
      }),
    );

    expect(result.model).toBe('glm-5');
    expect(result.provenance).toBe('configured');
    expect(result.score).toBe(70);
  });

  it('promotes a weaker own-profile Codex model with its listing provenance in legacy mode', () => {
    const result = score(
      {
        candidate: lane('codex'),
        models: [listed('family-profile-only'), listed('gpt-5.4')],
      },
      'implement',
      codexMatrix({ 'gpt-5.4': FAMILY - 20 }),
    );

    expect(result.model).toBe('gpt-5.4');
    expect(result.provenance).toBe('reported');
    expect(result.score).toBe(FAMILY - 20);
    expect(result.profileModel).toBe('gpt-5.4');
    expect(result.routedEffort).toBeUndefined();
  });

  it('promotes the strongest evidence-backed system CLI model and carries listing provenance', () => {
    const result = score(
      {
        candidate: lane('codex'),
        models: [listed('lower'), listed('higher', 'fallback')],
      },
      'implement',
      codexMatrix({
        lower: FAMILY + CLOSENESS_BAND + 1,
        higher: FAMILY + CLOSENESS_BAND + 10,
      }),
    );

    expect(result.model).toBe('higher');
    expect(result.provenance).toBe('fallback');
    expect(result.score).toBe(FAMILY + CLOSENESS_BAND + 10);
  });

  it.each(['timeout', 'empty', 'error'] as const)('uses the configured fallback for a %s model listing', (modelListStatus) => {
    const result = score({
      candidate: lane('codex'), models: [listed('gpt-5.4')], modelListStatus,
      configuredModel: { id: 'gpt-5.2', provenance: 'configured' },
    }, 'implement', codexMatrix({ 'gpt-5.4': 90 }));
    expect(result).toMatchObject({ model: 'gpt-5.2', provenance: 'configured' });
    expect(result.routedEffort).toBeUndefined();
  });

  it('uses lane-default when a usable listing has no concrete model profile', () => {
    const result = score({
      candidate: lane('codex'), models: [listed('gpt-5.4'), { ...listed('auto'), auto: true }], modelListStatus: 'ok',
    }, 'implement', codexMatrix({ auto: 90 }));
    expect(result).toMatchObject({ model: LANE_DEFAULT_MODEL, provenance: 'lane-default' });
    expect(result.routedEffort).toBeUndefined();
  });

  it('keeps Ptah CLI fallback promotion behavior', () => {
    const candidate = { ...lane('codex'), cli: 'ptah-cli' as const };
    const result = score({ candidate, models: [listed('higher', 'fallback')] },
      'implement', codexMatrix({ higher: FAMILY + CLOSENESS_BAND + 10 }));
    expect(result.model).toBe('higher');
    expect(result.provenance).toBe('fallback');
  });

  it('keeps Claude lane fallback promotion behavior', () => {
    const candidate = { ...lane('codex'), cli: 'claude' as const };
    const result = score({ candidate, models: [listed('higher', 'fallback')] },
      'implement', codexMatrix({ higher: FAMILY + CLOSENESS_BAND + 10 }));
    expect(result.model).toBe('higher');
    expect(result.provenance).toBe('fallback');
  });

  it('keeps the earlier listed model when promoted scores tie', () => {
    const tied = FAMILY + CLOSENESS_BAND + 1;
    const result = score(
      {
        candidate: { ...lane('codex'), cli: 'ptah-cli' },
        models: [listed('z-model'), listed('a-model')],
      },
      'implement',
      codexMatrix({ 'z-model': tied, 'a-model': tied }),
    );

    expect(result.model).toBe('z-model');
    expect(result.score).toBe(tied);
  });

  it('uses the configured model when no listed model clears the band', () => {
    const result = score(
      {
        candidate: lane('codex'),
        models: [listed('gpt-5.4')],
        configuredModel: { id: 'glm-5', provenance: 'configured' },
      },
      'implement',
      codexMatrix({ 'gpt-5.4': FAMILY + 1, 'glm-5': 65 }),
    );

    expect(result.model).toBe('glm-5');
    expect(result.provenance).toBe('configured');
    expect(result.score).toBe(65);
  });

  it('keeps a configured model id when that model has no profile of its own', () => {
    const result = score(
      {
        candidate: lane('codex'),
        configuredModel: { id: 'glm-5', provenance: 'configured' },
      },
      'implement',
      codexMatrix({}),
    );

    expect(result.model).toBe('glm-5');
    expect(result.provenance).toBe('configured');
    expect(result.score).toBe(FAMILY);
    expect(result.profileModel).toBe(FAMILY_PROFILE_MODEL);
  });

  it('uses a subagent tier when no listed model clears the band', () => {
    const result = score(
      {
        candidate: toSubagentCandidate('reviewer'),
        configuredModel: { id: 'opus', provenance: 'tier' },
      },
      'review',
      matrixOf([['claude', 'opus', 'review', 65]]),
    );

    expect(result.model).toBe('opus');
    expect(result.provenance).toBe('tier');
    expect(result.score).toBe(65);
    expect(result.candidate.id).toBe('subagent:reviewer');
  });

  it('uses lane-default and the neutral score when the cell is unknown', () => {
    const result = score(
      { candidate: lane('unseen') },
      'implement',
      matrixOf([]),
    );

    expect(result.model).toBe(LANE_DEFAULT_MODEL);
    expect(result.provenance).toBe('lane-default');
    expect(result.score).toBe(NEUTRAL_SCORE);
    expect(result.total).toBe(NEUTRAL_SCORE + 5);
    expect(result.parts).toMatchObject({ priorSource: 'neutral', learned: 0, exploration: 5, sampleCount: 0 });
    expect(result.noProfile).toBe(true);
    expect(result.cell).toEqual({ kind: 'unknown' });
  });

  it('reads the family profile for lane-default', () => {
    const result = score(
      { candidate: lane('codex') },
      'implement',
      codexMatrix({}, 65),
    );

    expect(result.model).toBe(LANE_DEFAULT_MODEL);
    expect(result.score).toBe(65);
    expect(result.profileModel).toBe(FAMILY_PROFILE_MODEL);
  });

  it('treats a configured auto id as lane-default', () => {
    const result = score(
      {
        candidate: lane('codex'),
        configuredModel: {
          id: AUTOMATIC_MATRIX_MODEL,
          provenance: 'configured',
        },
      },
      'implement',
      codexMatrix({ auto: 90 }, 65),
    );

    expect(result.model).toBe(LANE_DEFAULT_MODEL);
    expect(result.provenance).toBe('lane-default');
    expect(result.score).toBe(65);
  });

  it('skips an auto listing and a lane-default listing', () => {
    const result = score(
      {
        candidate: lane('codex'),
        models: [
          listed('gpt-5.4', 'reported', true),
          listed(LANE_DEFAULT_MODEL, 'fallback'),
        ],
      },
      'implement',
      codexMatrix({ 'gpt-5.4': 90 }, 65),
    );

    expect(result.model).toBe(LANE_DEFAULT_MODEL);
    expect(result.score).toBe(65);
  });

  it('does not promote a listed model that resolves to the family profile', () => {
    const result = score(
      {
        candidate: lane('codex'),
        models: [listed('missing-model')],
      },
      'implement',
      codexMatrix({}, 65),
    );

    expect(result.model).toBe(LANE_DEFAULT_MODEL);
    expect(result.score).toBe(65);
  });

  it('scores the task kind that was asked for', () => {
    const result = score(
      { candidate: lane('codex') },
      'plan',
      matrixOf([
        ['codex', FAMILY_PROFILE_MODEL, 'implement', 80],
        ['codex', FAMILY_PROFILE_MODEL, 'plan', 35],
      ]),
    );

    expect(result.score).toBe(35);
  });

  it('scores from the family and model, not from the lane id', () => {
    const lookup = codexMatrix({}, 65);
    const left = score(
      { candidate: lane('codex', 'codex') },
      'implement',
      lookup,
    );
    const right = score(
      { candidate: lane('codex', 'other') },
      'implement',
      lookup,
    );

    expect(left.score).toBe(right.score);
    expect(left.model).toBe(right.model);
  });

  it('returns the same score for the same input', () => {
    const models = [listed('gpt-5.4')];
    const input: ScoreInput = {
      candidate: lane('codex'),
      models,
      configuredModel: { id: 'glm-5', provenance: 'configured' },
    };
    const lookup = codexMatrix({ 'gpt-5.4': 52, 'glm-5': 70 });

    expect(score(input, 'implement', lookup)).toEqual(
      score(input, 'implement', lookup),
    );
    expect(models).toEqual([listed('gpt-5.4')]);
  });

  it('rejects a matrix score that is not an integer on the scale', () => {
    const lookup: ScoreMatrix = {
      resolve: () => ({
        score: 50.5,
        cell: { kind: 'unknown' },
        profileModel: FAMILY_PROFILE_MODEL,
        noProfile: true,
      }),
    };

    expect(() =>
      score({ candidate: lane('codex') }, 'implement', lookup),
    ).toThrow(/integer/);
  });
});

describe('burn-rate limit adjustment (TASK_2026_2430, D8)', () => {
  const cell = codexMatrix({}).resolve('codex', LANE_DEFAULT_MODEL, 'implement');
  const NOW = 1_000_000_000_000;
  const WEEK = 7 * 24 * 60 * 60_000;
  const withBurn = (billing: 'subscription' | 'api-key' | 'unknown', usedPct: number, resetsAt: number | null): LaneCandidate => {
    const base = lane('codex');
    return {
      ...base,
      facts: buildLaneFacts({
        limitState: 'confirmed-room', billing, outcomes: [], now: NOW,
        window: { name: 'weekly', usedPct, resetsAt, kind: 'weekly' },
      }),
    };
  };
  const limitOf = (candidate: LaneCandidate) => scoreResolvedCell(candidate, cell, 1).parts.limit;

  it('penalises a subscription lane burning fast by 12, disclosed in the limit part', () => {
    expect(limitOf(withBurn('subscription', 80, NOW + WEEK * 0.5))).toBe(-12);
  });

  it('penalises elevated pressure by 5', () => {
    expect(limitOf(withBurn('subscription', 60, NOW + WEEK * 0.5))).toBe(-5);
  });

  it('is 0 for api-key and unknown billing, and for unknown reset', () => {
    expect(limitOf(withBurn('api-key', 80, NOW + WEEK * 0.5))).toBe(0);
    expect(limitOf(withBurn('unknown', 80, NOW + WEEK * 0.5))).toBe(0);
    expect(limitOf(withBurn('subscription', 80, null))).toBe(0);
  });

  it('is 0 without a window and never positive', () => {
    expect(limitOf(lane('codex'))).toBe(0);
    expect(burnAdjustment(withBurn('subscription', 10, NOW + WEEK * 0.9))).toBeLessThanOrEqual(0);
    expect(burnAdjustment(toSubagentCandidate('x'))).toBe(0);
  });

  it('stacks with the limit-state adjustment', () => {
    const near = { ...withBurn('subscription', 80, NOW + WEEK * 0.5), limitState: 'near-limit' as const };
    expect(limitOf(near)).toBe(-22);
  });
});
