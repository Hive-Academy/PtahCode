import { LANE_DEFAULT_MODEL, type LaneOutcomeSummary } from '@ptah-extension/shared';
import {
  GateResultSchema,
  type ModelEffort,
  type ScoreParts,
} from '../contracts/route-decide-result.schema';
import { deriveChoiceEvidence } from '../matrix/choice-evidence';
import { FAMILY_PROFILE_MODEL, type MatrixProfile, type ValueMatrixCell } from '../matrix/matrix.types';
import { NEUTRAL_SCORE } from '../routing-constants';
import { type LaneCandidate, defaultLaneFacts } from './candidate.types';
import type { ChoiceInput } from './choice.types';
import { score, type ListedModel, type ScoreCell, type ScoreInput, type ScoreMatrix } from './score';

const NOW = Date.parse('2026-10-15T00:00:00.000Z');
const AS_OF = new Date(NOW).toISOString();
const CODEX: LaneCandidate = {
  kind: 'lane', id: 'codex', cli: 'codex', family: 'codex',
  installed: true, facts: defaultLaneFacts(), disabled: false, limitState: 'confirmed-room',
};

function runs(count: number, fields: Partial<LaneOutcomeSummary> = {}): LaneOutcomeSummary[] {
  const row: Omit<LaneOutcomeSummary, 'runId'> = {
    laneId: CODEX.id,
    family: CODEX.family,
    taskKind: 'implement',
    model: LANE_DEFAULT_MODEL,
    effort: 'medium',
    verdict: 'delivered',
    finalReview: null,
    failureClass: null,
    reviseRounds: 0,
    endedAt: NOW,
    durationMs: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    routingSource: 'not-routed',
    ...fields,
  };
  return Array.from({ length: count }, (_, index) => ({
    ...row,
    runId: JSON.stringify([row.model, row.effort, row.verdict, row.taskKind, index]),
  }));
}

function choice(rows: LaneOutcomeSummary[], overrides: Partial<ChoiceInput> = {}): ChoiceInput {
  return {
    evidence: deriveChoiceEvidence(rows, NOW),
    policyEffort: 'medium',
    effortFixed: false,
    exploreTurn: false,
    ...overrides,
  };
}

function model(id: string, supported?: readonly string[]): ListedModel {
  return {
    id,
    provenance: 'reported',
    ...(supported === undefined ? {} : { efforts: { provenance: 'native', supported, default: null } }),
  };
}

function matrixCell(profileModel: string, value?: ValueMatrixCell): ScoreCell {
  return {
    profileModel,
    score: value?.score ?? NEUTRAL_SCORE,
    cell: value ?? { kind: 'unknown' },
    noProfile: value === undefined,
  };
}

function value(source: ValueMatrixCell['source'], score: number): ValueMatrixCell {
  return { kind: 'value', source, score, asOf: AS_OF, stale: false };
}

function matrix(values: Readonly<Record<string, ValueMatrixCell>> = {}): ScoreMatrix {
  return {
    resolve: (_family, id) => {
      const key = Object.hasOwn(values, id) ? id : FAMILY_PROFILE_MODEL;
      return matrixCell(key, values[key]);
    },
  };
}

describe('Antigravity effort encoded in the model ID', () => {
  const id = 'gemini-4-hydrogen-high';
  const input: ScoreInput = {
    candidate: { ...CODEX, id: 'antigravity', cli: 'antigravity', family: 'antigravity' },
    models: [{ ...model(id), efforts: { provenance: 'ptah-fallback', supported: [], default: null } }],
  };
  const priors: ScoreMatrix = {
    ...matrix(),
    resolvePair: (family, modelId, taskKind, effort) =>
      family === 'antigravity' && modelId === id && taskKind === 'implement' && effort === 'high'
        ? { ...matrixCell(id, value('seed', 80)), pairProfile: true }
        : matrixCell(FAMILY_PROFILE_MODEL),
  };

  it.each([true, false])('uses the high seed without routing a separate effort (choice enabled: %s)', (enabled) => {
    const result = score({ ...input, choice: choice([], enabled ? { effortFloor: 'high' } : {
      evidence: undefined,
    }) }, 'implement', priors);
    expect(result).toMatchObject({ model: id, effort: 'high', parts: { prior: 80, priorSource: 'seed' } });
    expect(result.routedEffort).toBeUndefined();
  });

  it('checks the floor against the encoded effort, including during prior-only promotion', () => {
    const result = score({ ...input, choice: choice([], { effortFloor: 'xhigh' }) }, 'implement', priors);
    expect(result.model).toBe(LANE_DEFAULT_MODEL);
    expect(result.belowFloorModel).toBeUndefined();
  });

  it.each([
    ['high', [], LANE_DEFAULT_MODEL, 'high'],
    ['low', [], 'gemini-4-hydrogen-low', 'low'],
    ['high', runs(30, { family: 'antigravity', laneId: 'antigravity', model: 'gemini-4-hydrogen-low', effort: 'low' }), 'gemini-4-hydrogen-low', 'low'],
  ] as const)('applies a %s floor to the configured encoded pair', (effortFloor, evidenceRuns, expectedModel, effort) => {
    const low = 'gemini-4-hydrogen-low';
    const result = score({
      ...input,
      configuredModel: { id: low, provenance: 'configured' },
      models: [{ ...model(low), efforts: { provenance: 'ptah-fallback', supported: [], default: null } }],
      choice: choice([...evidenceRuns], { policyEffort: effortFloor, effortFloor }),
    }, 'implement', matrix({ [low]: value('seed', 90) }));
    expect(result).toMatchObject({ model: expectedModel, effort });
    expect(result.belowFloorModel).toBe(expectedModel === LANE_DEFAULT_MODEL ? low : undefined);
  });

  it('omits the default exclusion when a concrete model beats the rejected configured pair', () => {
    const low = 'gemini-4-hydrogen-low';
    const result = score({
      ...input,
      configuredModel: { id: low, provenance: 'configured' },
      models: [low, id].map((modelId) => ({
        ...model(modelId), efforts: { provenance: 'ptah-fallback', supported: [], default: null },
      })),
      choice: choice([], { policyEffort: 'high', effortFloor: 'high' }),
    }, 'implement', matrix({ [low]: value('seed', 90), [id]: value('seed', 80) }));
    expect(result).toMatchObject({ model: id, effort: 'high' });
    expect(result).not.toHaveProperty('belowFloorModel');
  });

  it('promotes the best eligible prior when the legacy winner falls below the floor', () => {
    const low = 'gemini-4-hydrogen-low';
    const result = score({
      ...input,
      models: [low, 'gemini-4-other-high', id].map((modelId) => ({
        ...model(modelId), efforts: { provenance: 'ptah-fallback', supported: [], default: null },
      })),
      configuredModel: { id: 'configured', provenance: 'configured' },
      choice: choice([], { policyEffort: 'high', effortFloor: 'high' }),
    }, 'implement', matrix({
      configured: value('seed', 50),
      [low]: value('seed', 90),
      'gemini-4-other-high': value('seed', 70),
      [id]: value('seed', 80),
    }));
    expect(result).toMatchObject({ model: id, effort: 'high', parts: { prior: 80 } });
  });

  describe.each([true, false])('fixed effort with choice evidence enabled: %s', (enabled) => {
    const fixed = choice([], { policyEffort: 'low', effortFixed: true, ...(!enabled && { evidence: undefined }) });

    it('skips promoting the strong high seed when effort is fixed to low', () => {
      const result = score({ ...input, choice: fixed }, 'implement', priors);
      expect(result.model).toBe(LANE_DEFAULT_MODEL);
    });

    it('promotes the strong high seed when it matches the fixed effort', () => {
      const result = score({ ...input, choice: { ...fixed, policyEffort: 'high' } }, 'implement', priors);
      expect(result).toMatchObject({ model: id, effort: 'high', parts: { prior: 80 } });
      expect(result.routedEffort).toBeUndefined();
    });

    it('excludes a fixed model whose encoded effort conflicts with the rule', () => {
      const result = score({ ...input, fixedModel: input.models?.[0], choice: fixed }, 'implement', priors);
      expect(result.model).toBe(LANE_DEFAULT_MODEL);
    });

    it.each([true, false])('accepts a compatible fixed model (effort pinned: %s)', (effortFixed) => {
      const result = score({
        ...input, fixedModel: input.models?.[0],
        choice: { ...fixed, effortFixed, policyEffort: effortFixed ? 'high' : 'low' },
      }, 'implement', priors);
      expect(result).toMatchObject({ model: id, effort: 'high', parts: { prior: 80 } });
      expect(result.routedEffort).toBeUndefined();
    });
  });
});

describe('model and effort choices', () => {
  describe.each([false, true])('native effort routing with performance routing %s', (enabled) => {
    const policy = choice([], { policyEffort: 'high', ...(!enabled && { evidence: undefined }) });

    it('routes a lowered effort without a seed only when natively supported', () => {
      const pick = (supported: string[]) => score({
        candidate: CODEX, fixedModel: model('claude-opus-5', supported), choice: policy,
      }, 'review', matrix());
      expect(pick(['medium', 'high'])).toMatchObject({ effort: 'medium', routedEffort: 'medium' });
      expect(pick(['high']).routedEffort).toBeUndefined();
    });

    it.each(['local', 'user'] as const)('keeps an unchanged effort when %s shadows a seed', (source) => {
      const id = 'gpt-6-sol';
      const override = value(source, 90);
      const result = score({
        candidate: CODEX, fixedModel: model(id, ['high']),
        choice: enabled && source === 'local'
          ? choice(runs(4, { model: id, effort: 'medium' }), { policyEffort: 'high' })
          : policy,
      }, 'implement', {
        resolve: () => ({
          ...matrixCell(id, override), layers: { seed: value('seed', 80), [source]: override },
        }),
      });
      expect(result.cell).toMatchObject({ source });
      expect(result).toMatchObject({ effort: 'high', routedEffort: 'high' });
    });
  });

  it.each([
    [92, 'high'],
    [80, 'medium'],
  ] as const)('keeps legacy efforts consistent for a high pair scored %i', (pairScore, expected) => {
    const id = 'gpt-6-astra';
    const base = matrixCell(id, value('user', 80));
    const result = score({
      candidate: CODEX, fixedModel: model(id, ['medium', 'high']),
      choice: choice([], { policyEffort: 'high', evidence: undefined }),
    }, 'implement', {
      resolve: () => base,
      resolvePair: (_family, modelId, _kind, effort) => effort === 'high'
        ? { ...matrixCell(modelId, value('user', pairScore)), pairProfile: true }
        : base,
    });
    expect(result).toMatchObject({ effort: expected, routedEffort: expected });
  });

  it.each(['gpt-6-astra', 'gpt-6-sol'])('breaks model-wide seed ties at policy for %s', (id) => {
    const result = score({
      candidate: CODEX, models: [model(id, ['low', 'medium', 'high', 'max'])],
      choice: choice([], { policyEffort: 'high' }),
    }, 'implement', matrix({ [id]: value('seed', 80) }));
    const expected = id === 'gpt-6-astra' ? 'medium' : 'high';
    expect(result).toMatchObject({ model: id, effort: expected, routedEffort: expected });
  });

  it('uses the promoted model policy when the configured fallback has no evidence', () => {
    const result = score({
      candidate: CODEX, configuredModel: { id: 'other', provenance: 'configured' },
      models: [model('opus')], choice: choice([], { policyEffort: 'xhigh' }),
    }, 'implement', matrix({ opus: value('seed', 90) }));
    expect(result).toMatchObject({ model: 'opus', effort: 'high' });
  });

  it('explores from the adjusted baseline and skips low below the adjusted floor', () => {
    const result = score({
      candidate: CODEX, configuredModel: { id: 'opus', provenance: 'configured' },
      models: [model('opus', ['low', 'medium', 'high', 'xhigh'])],
      choice: choice(runs(4, { model: 'opus', routingSource: 'ranking' }), {
        exploreTurn: true, policyEffort: 'high', effortFloor: 'high',
      }),
    }, 'implement', matrix());
    expect(result).toMatchObject({ effort: 'high', parts: { explore: true } });
  });

  it('explores an unsampled model at its own floor', () => {
    const result = score({
      candidate: CODEX, models: [model('fable')],
      choice: choice(runs(4, { effort: 'high', routingSource: 'ranking' }), {
        exploreTurn: true, policyEffort: 'high', effortFloor: 'high',
      }),
    }, 'implement', matrix());
    expect(result).toMatchObject({ model: 'fable', effort: 'medium', parts: { explore: true } });
  });

  it('promotes an own seed profile over the sentinel in both ranking modes', () => {
    const priors = matrix({ [FAMILY_PROFILE_MODEL]: value('user', 66), candidate: value('seed', 90) });
    const input: ScoreInput = { candidate: CODEX, models: [model('candidate', ['high'])] };
    // plan-part-GHI.md H3 allows a listed model with a usable phase seed in both modes.
    expect(score(input, 'implement', priors).model).toBe('candidate');
    expect(score({ ...input, choice: choice([]) }, 'implement', priors).model).toBe('candidate');
  });

  it.each([[63, 'configured', 'medium'], [64, 'candidate', 'high']] as const)(
    'requires more than the closeness band with seed %i against a configured fallback',
    (seed, expectedModel, expectedEffort) => {
      const priors = matrix({
        [FAMILY_PROFILE_MODEL]: value('user', 66),
        candidate: value('seed', seed),
      });
      const input: ScoreInput = {
        candidate: CODEX,
        // plan-part-GHI.md H3 bypasses the band only when it would leave a sentinel.
        configuredModel: { id: 'configured', provenance: 'configured' },
        models: [model('candidate', ['high'])],
      };
      const result = score({
        ...input,
        choice: choice([
          ...runs(10, { model: 'candidate', effort: 'high' }),
          ...runs(10, { model: 'candidate', verdict: 'failed' }),
        ]),
      }, 'implement', priors);
      expect(result).toMatchObject({ model: expectedModel, effort: expectedEffort });
      if (expectedModel === 'candidate') {
        expect(result.parts).toMatchObject({ evidence: 'pair', learned: 8, sampleCount: 10 });
      }
    },
  );

  it('uses the same prior-only promotion and keeps policy effort without local evidence', () => {
    const input: ScoreInput = {
      candidate: CODEX,
      configuredModel: { id: 'selected', provenance: 'configured' },
      models: [model('selected', ['high']), model('other', ['max'])],
    };
    const priors = matrix({ selected: value('seed', 60), other: value('seed', 90) });
    const before = score(input, 'implement', priors);
    expect(before).toMatchObject({ model: 'other', provenance: 'reported', total: 95 });
    expect(score({ ...input, choice: choice([]) }, 'implement', priors)).toMatchObject({
      model: before.model,
      provenance: before.provenance,
      total: before.total,
      effort: 'medium',
      parts: { evidence: 'prior' },
    });
  });

  it('preserves the Ptah CLI seed-80 promotion with no local evidence', () => {
    const input: ScoreInput = {
      candidate: { ...CODEX, cli: 'ptah-cli', family: 'z-ai' },
      models: [model('glm-5', ['high'])],
    };
    const priors = matrix({ 'glm-5': value('seed', 80) });
    const before = score(input, 'implement', priors);
    expect(before).toMatchObject({ model: 'glm-5', provenance: 'reported', total: 85 });
    expect(score({ ...input, choice: choice([]) }, 'implement', priors)).toMatchObject({
      model: before.model, provenance: before.provenance, total: before.total,
      effort: 'medium', parts: { evidence: 'prior' },
    });
  });

  it('ignores evidence for removed and automatic catalog models', () => {
    const result = score({
      candidate: CODEX,
      models: [model('listed'), { ...model('automatic'), auto: true }],
      choice: choice([
        ...runs(40, { model: 'removed' }),
        ...runs(40, { model: 'automatic' }),
      ]),
    }, 'implement', matrix());
    expect(result).toMatchObject({ model: LANE_DEFAULT_MODEL, parts: { evidence: 'prior' } });
  });

  const highOnly = ['high', 'vendor-effort'];
  it.each([
    ['fixed rule', true, model('selected', highOnly)],
    ['fallback support', false, { ...model('selected'), efforts: {
      provenance: 'ptah-fallback', supported: highOnly, default: null,
    } }],
    ['unknown support', false, { ...model('selected'), efforts: { provenance: 'unknown' } }],
  ] as const)('keeps policy effort with %s', (_name, effortFixed, listed) => {
    const result = score({
      candidate: CODEX,
      configuredModel: { id: 'selected', provenance: 'configured' },
      models: [listed],
      choice: choice([
        ...runs(10, { model: 'selected', verdict: 'failed' }),
        ...runs(40, { model: 'selected', effort: 'high' }),
      ], { effortFixed }),
    }, 'implement', matrix());
    expect(result).toMatchObject({ effort: 'medium', score: 25, parts: { evidence: 'pair' } });
  });

  it('uses model evidence before family evidence, and family evidence only for the fallback', () => {
    const rows = [
      ...runs(10, { verdict: 'failed', effort: 'high' }),
      ...runs(30, { model: 'selected', effort: null }),
    ];
    const input: ScoreInput = {
      candidate: CODEX,
      models: [model('listed')],
      choice: choice(rows),
    };
    expect(score(input, 'implement', matrix())).toMatchObject({
      model: LANE_DEFAULT_MODEL, score: 25, parts: { evidence: 'family' },
    });
    expect(score({
      ...input, configuredModel: { id: 'selected', provenance: 'configured' },
    }, 'implement', matrix())).toMatchObject({
      model: 'selected', score: 88, parts: { evidence: 'model' },
    });
  });

  it('lets a pair-specific user cell override learned evidence', () => {
    const input: ScoreInput = {
      candidate: CODEX,
      configuredModel: { id: 'selected', provenance: 'configured' },
      choice: choice(runs(40, { model: 'selected' })),
    };
    const priors: ScoreMatrix = {
      ...matrix(),
      resolvePair: (family, id, taskKind, effort) => {
        expect([family, id, taskKind, effort]).toEqual(['codex', 'selected', 'implement', 'medium']);
        return matrixCell(id, value('user', 12));
      },
    };
    expect(score(input, 'implement', priors)).toMatchObject({
      score: 12, total: 12,
      cell: { source: 'user' },
      parts: { priorSource: 'user', learned: 0, exploration: 0, evidence: 'pair' },
    });
  });

  it('promotes a user-scored model and effort without any runs for that choice', () => {
    const priors: ScoreMatrix = {
      ...matrix(),
      resolvePair: (_family, id, _taskKind, effort) =>
        matrixCell(id, id === 'candidate' && effort === 'high' ? value('user', 95) : undefined),
    };
    const result = score({
      candidate: CODEX,
      models: [model('candidate', ['high'])],
      choice: choice([]),
    }, 'implement', priors);
    expect(result).toMatchObject({
      model: 'candidate', effort: 'high', score: 95,
      parts: { priorSource: 'user', evidence: 'prior' },
    });
  });

  it('keeps the configured model over a higher user score inherited by an unprofiled model', () => {
    const result = score({
      candidate: CODEX,
      configuredModel: { id: 'selected', provenance: 'configured' },
      models: [model('unprofiled', ['high'])],
      choice: choice([]),
    }, 'implement', matrix({
      selected: value('user', 40),
      [FAMILY_PROFILE_MODEL]: value('user', 80),
    }));
    expect(result).toMatchObject({ model: 'selected', effort: 'medium', score: 40 });
  });

  it('lets a family user effort override promote the lane-default effort', () => {
    const priors: ScoreMatrix = {
      ...matrix(),
      resolvePair: (_family, _id, _taskKind, effort) =>
        matrixCell(FAMILY_PROFILE_MODEL, value('user', effort === 'high' ? 80 : 40)),
    };
    const result = score({
      candidate: CODEX,
      models: [model(LANE_DEFAULT_MODEL, ['high'])],
      choice: choice([]),
    }, 'implement', priors);
    expect(result).toMatchObject({ model: LANE_DEFAULT_MODEL, effort: 'high', score: 80 });
  });

  it('uses catalog order and then canonical effort order to break equal scores', () => {
    const input: ScoreInput = {
      candidate: CODEX,
      models: [model('z', ['high', 'low']), model('a', ['high', 'low'])],
      choice: choice(['a', 'z'].flatMap((id) => [
        ...runs(20, { model: id, effort: 'low' }),
        ...runs(20, { model: id, effort: 'high' }),
        ...runs(20, { model: id, verdict: 'failed' }),
      ])),
    };
    const priors = matrix();
    const first = score(input, 'implement', priors);
    expect(first).toMatchObject({ model: 'z', effort: 'low', score: 83 });
    expect(score(input, 'implement', priors)).toEqual(first);
  });

  it('uses the seed prior until local evidence moves it, and keeps the capped path intact', () => {
    const candidate: LaneCandidate = { ...CODEX, family: 'z-ai' };
    const input: ScoreInput = {
      candidate,
      configuredModel: { id: 'glm-5', provenance: 'configured' },
    };
    const priors = matrix({ 'glm-5': value('seed', 80) });
    const cold = score({ ...input, choice: choice([]) }, 'implement', priors);
    expect(cold).toMatchObject({
      score: 80, total: 85, parts: { prior: 80, priorSource: 'seed', learned: 0, evidence: 'prior' },
    });
    const rows = [
      ...runs(40, { family: 'z-ai', model: 'glm-5', verdict: 'failed' }),
      ...runs(40, { family: 'z-ai', model: 'unseeded' }),
    ];
    // The blend prior comes from the seed profiles the store passes. Pass the
    // same glm-5 seed-80 profile, so the blend does not use the packaged default.
    const glm5Seed: readonly MatrixProfile[] = [{
      family: 'z-ai',
      model: 'glm-5',
      cells: {
        implement: {
          kind: 'value', score: 80, source: 'seed', asOf: '2026-10-01',
          stale: false, sourceRef: 'test benchmark', note: 'Blend fixture',
        },
        plan: { kind: 'unknown' },
        review: { kind: 'unknown' },
        research: { kind: 'unknown' },
        tests: { kind: 'unknown' },
        docs: { kind: 'unknown' },
      },
    }];
    const sampled = {
      ...input,
      choice: choice(rows, { evidence: deriveChoiceEvidence(rows, NOW, glm5Seed) }),
    };
    expect(score(sampled, 'implement', priors)).toMatchObject({
      score: 16, total: 72, parts: { prior: 80, priorSource: 'seed', learned: -8, sampleCount: 40 },
    });
    expect(score({ ...sampled, models: [model('unseeded')] }, 'implement', priors)).toMatchObject({
      model: 'glm-5', total: 72, parts: { priorSource: 'seed' },
    });
    const local = { ...value('local', 16), sampleCount: 40 };
    expect(score(input, 'implement', {
      resolve: (family, id, taskKind) => id === 'glm-5'
        ? { ...matrixCell(id, local), layers: { seed: value('seed', 80), local } }
        : priors.resolve(family, id, taskKind),
    }).total).toBe(65);
  });
});

describe('bounded exploration', () => {
  function explorationInput(
    routed: number,
    taskKind: LaneOutcomeSummary['taskKind'] = 'implement',
  ): ScoreInput & { choice: ChoiceInput } {
    return {
      candidate: CODEX,
      models: [model('proven', ['low', 'high']), model('sampled'), model('z'), model('a')],
      choice: choice([
        ...runs(routed, { verdict: 'failed', routingSource: 'ranking', taskKind }),
        ...runs(20, { model: 'proven', taskKind }),
        ...runs(1, { model: 'sampled', verdict: 'unverified', taskKind }),
      ], { exploreTurn: true }),
    };
  }

  it.each(['confirmed-room', 'unknown'] as const)(
    'tries the least-sampled catalog model on the fifth run with limit state %s',
    (limitState) => {
      const input = explorationInput(4);
      const candidate = { ...CODEX, limitState };
      const result = score({ ...input, candidate }, 'implement', matrix());
      const exploit = score({ ...input, candidate, choice: {
        ...input.choice, exploreTurn: false,
      } }, 'implement', matrix());
      expect(exploit.model).toBe('proven');
      expect(result).toMatchObject({
        model: 'z', effort: 'medium', provenance: 'reported', score: NEUTRAL_SCORE,
        total: exploit.total, cell: { kind: 'unknown' },
        parts: { explore: true, sampleCount: 0, effort: 'medium', evidence: 'prior' },
      });
    },
  );

  it('skips exploration outside the permitted turn, on review, and at near-limit', () => {
    const input = explorationInput(4);
    const priors = matrix();
    expect(score(explorationInput(3), 'implement', priors).parts.explore).toBeUndefined();
    expect(score(explorationInput(4, 'review'), 'review', priors).parts.explore).toBeUndefined();
    expect(score({ ...input, candidate: { ...CODEX, limitState: 'near-limit' } }, 'implement', priors)
      .parts.explore).toBeUndefined();
    expect(score({ ...input, choice: { ...input.choice, effortFixed: true } }, 'implement', priors)
      .parts.explore).toBeUndefined();
    expect(() => score({ ...input, candidate: { ...CODEX, limitState: 'at-limit' } }, 'implement', priors))
      .toThrow(/at-limit candidates must be excluded/);
  });

  it('requires enough default samples even when the lane has four routed runs', () => {
    const rows = [
      ...runs(2, { routingSource: 'ranking' }),
      ...runs(2, { model: 'other', routingSource: 'ranking' }),
    ];
    expect(score({
      candidate: CODEX, models: [model('other'), model('unsampled')],
      choice: choice(rows, { exploreTurn: true }),
    }, 'implement', matrix()).parts.explore).toBeUndefined();
  });

  it.each([['max', 'low'], ['low', 'high']] as const)(
    'tries an adjacent native effort in canonical order when %s already has three samples',
    (sampledEffort, expectedEffort) => {
      const rows = [
        ...runs(4, { model: 'selected', routingSource: 'ranking' }),
        ...runs(3, { model: 'selected', effort: sampledEffort, verdict: 'failed' }),
      ];
      const result = score({
        candidate: CODEX,
        configuredModel: { id: 'selected', provenance: 'configured' },
        models: [model('selected', ['max', 'high', 'low'])],
        choice: choice(rows, { exploreTurn: true }),
      }, 'implement', matrix());
      expect(result).toMatchObject({
        model: 'selected', effort: expectedEffort, total: 58,
        parts: { explore: true, sampleCount: 0 },
      });
    },
  );

  it('skips an adjacent effort below the policy floor and explores the next eligible one', () => {
    const input = (effortFloor?: ModelEffort): ScoreInput => ({
      candidate: CODEX,
      configuredModel: { id: 'selected', provenance: 'configured' },
      models: [model('selected', ['medium', 'high', 'xhigh'])],
      choice: choice(runs(4, { model: 'selected', effort: 'high', routingSource: 'ranking' }), {
        exploreTurn: true, policyEffort: 'high', ...(effortFloor === undefined ? {} : { effortFloor }),
      }),
    });
    // No floor: lower-effort exploration stays available.
    expect(score(input(), 'implement', matrix())).toMatchObject({ effort: 'medium', parts: { explore: true } });
    // PR #1684 review: the floored `medium` pair is skipped, not retried forever.
    expect(score(input('high'), 'implement', matrix())).toMatchObject({ effort: 'xhigh', parts: { explore: true } });
  });
});

describe('policy effort floor (R14)', () => {
  function floorInput(lowRuns: number, overrides: Partial<ChoiceInput> = {}): ScoreInput {
    const rows = [
      ...runs(lowRuns, { taskKind: 'plan', model: 'selected', effort: 'low' }),
      ...runs(12, { taskKind: 'plan', model: 'selected', effort: 'xhigh', verdict: 'failed' }),
    ];
    return {
      candidate: CODEX,
      configuredModel: { id: 'selected', provenance: 'configured' },
      models: [model('selected', ['low', 'medium', 'high', 'xhigh'])],
      choice: choice(rows, { policyEffort: 'xhigh', ...overrides }),
    };
  }

  it('keeps the policy effort when the lower-effort pair has fewer than 10 runs', () => {
    const unfloored = score(floorInput(2), 'plan', matrix());
    expect(unfloored.effort).toBe('low');
    const floored = score(floorInput(2, { effortFloor: 'xhigh' }), 'plan', matrix());
    expect(floored).toMatchObject({ model: 'selected', effort: 'xhigh' });
  });

  it('lets a lower-effort pair with at least 10 runs go below the floor', () => {
    const result = score(floorInput(12, { effortFloor: 'xhigh' }), 'plan', matrix());
    expect(result).toMatchObject({ effort: 'low', parts: { evidence: 'pair', sampleCount: 12 } });
  });

  it('never blocks learned evidence above the floor', () => {
    const rows = [
      ...runs(2, { taskKind: 'plan', model: 'selected', effort: 'max' }),
      ...runs(12, { taskKind: 'plan', model: 'selected', effort: 'high', verdict: 'failed' }),
    ];
    const result = score({
      candidate: CODEX,
      configuredModel: { id: 'selected', provenance: 'configured' },
      models: [model('selected', ['high', 'max'])],
      choice: choice(rows, { policyEffort: 'high', effortFloor: 'high' }),
    }, 'plan', matrix());
    expect(result.effort).toBe('max');
  });

  it('does not explore an adjacent effort below the floor; it explores the eligible one above', () => {
    const rows = [
      ...runs(4, { model: 'selected', routingSource: 'ranking' }),
      ...runs(3, { model: 'selected', effort: 'max', verdict: 'failed' }),
    ];
    const input: ScoreInput = {
      candidate: CODEX,
      configuredModel: { id: 'selected', provenance: 'configured' },
      models: [model('selected', ['max', 'high', 'low'])],
      choice: choice(rows, { exploreTurn: true, effortFloor: 'medium' }),
    };
    const result = score(input, 'implement', matrix());
    // `low` is below the floor and skipped; the unsampled `high` pair is explored (PR #1684 review).
    expect(result.effort).toBe('high');
    expect(result.parts.explore).toBe(true);
  });
});

function partsSum(parts: ScoreParts): number {
  return parts.prior + parts.learned + (parts.exploration ?? 0) + parts.preference + parts.limit +
    (parts.override ?? 0);
}

describe('score and parts agree (R15)', () => {

  it('moves the exploit-to-explored difference into exploration only', () => {
    const rows = [
      ...runs(4, { model: 'selected', routingSource: 'ranking' }),
      ...runs(3, { model: 'selected', effort: 'max', verdict: 'failed' }),
    ];
    const exploreChoice = choice(rows, { exploreTurn: true });
    const input: ScoreInput = {
      candidate: CODEX,
      configuredModel: { id: 'selected', provenance: 'configured' },
      models: [model('selected', ['max', 'high', 'low'])],
      choice: exploreChoice,
    };
    const explored = score(input, 'implement', matrix());
    const exploit = score({ ...input, choice: { ...exploreChoice, exploreTurn: false } }, 'implement', matrix());
    expect(explored.parts.explore).toBe(true);
    expect(explored.total).toBe(exploit.total);
    expect(partsSum(explored.parts)).toBe(explored.total);
    expect(explored.parts.learned).toBe(3);
    expect(explored.parts.cellScore).toBe(explored.score);
    expect(partsSum(exploit.parts)).toBe(exploit.total);
    expect(exploit.parts.cellScore).toBe(exploit.score);
  });
});

describe('route choice result schema', () => {
  it('round-trips optional routing, effort-check and choice trace fields', () => {
    const effort: ModelEffort = 'high';
    const result = {
      stage: 'gate-0.1',
      routeId: 'route-1',
      roster: [{
        phaseId: 'implement', status: 'chosen',
        executor: { kind: 'lane', id: 'codex', cli: 'codex', family: 'codex' },
        model: 'selected', provenance: 'reported', tier: 'sonnet', effort,
        effortCheck: {
          requested: effort, provenance: 'native', supported: ['minimal', 'high'],
          inList: true, expected: 'native-match',
        },
        score: 85, source: 'ranking', taskKind: 'implement',
        confidence: null, fallbackCause: null, modelProposal: null, reason: 'Ranking',
        candidates: [{
          candidate: 'codex', displayName: 'Codex', total: 85, disposition: 'chosen',
          parts: { prior: 85, learned: 0, preference: 0, limit: 0, effort, evidence: 'pair', explore: true },
        }],
      }],
      overallSource: 'ranking', overallConfidence: null, excluded: [], reasons: [],
      usage: { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
    };
    expect(GateResultSchema.parse(result)).toEqual(result);
  });
});

describe('bounded learning and seed precedence', () => {
  const configuredModel = { id: 'base', provenance: 'configured' } as const;

  it('uses review evidence for the larger cap, and the tightest fallback cap', () => {
    const learned = (fields: Partial<LaneOutcomeSummary>) => score({
      candidate: CODEX, configuredModel, choice: choice(runs(80, { model: 'base', ...fields })),
    }, 'implement', matrix()).parts.learned;
    expect(learned({})).toBe(8);
    expect(learned({ verdict: 'failed' })).toBe(-8);
    expect(learned({ finalReview: 'rejected' })).toBe(-15);
    expect(learned({ finalReview: 'approved' })).toBe(15);
    expect(learned({ effort: 'high', finalReview: 'rejected' })).toBe(-4);
    expect(learned({ model: LANE_DEFAULT_MODEL })).toBe(4);
  });

  it('ranks on the adjusted pair prior once without model refinement', () => {
    const strength = { tags: ['testing'], confidence: 0.5, contributions: [{ row: 'private' }] } as const;
    const ranked = score({
      candidate: CODEX, configuredModel, models: [model('alternate')],
      choice: { ...choice([]), lowRisk: false },
    }, 'implement', {
      ...matrix(),
      resolvePair: (_family, id) => id === 'alternate'
        ? { ...matrixCell(id, value('seed', 70)), strength }
        : matrixCell(id, value('seed', 60)),
    });
    expect(ranked).toMatchObject({ model: 'alternate', total: 70, parts: { prior: 70 } });
    expect(ranked.strength).toEqual({ tags: ['testing'], confidence: 0.5 });
  });

  it('never shadows a concrete seed with the neutral family bucket', () => {
    const result = score({ candidate: CODEX, configuredModel, choice: choice(runs(50, { verdict: 'failed' })) },
      'implement', matrix({ base: value('seed', 80) }));
    expect(result.parts).toMatchObject({ prior: 80, learned: 0, evidence: 'prior' });
  });

  it.each([true, false])('requires six points for an own seed with pairProfile=%s', pairProfile => {
    const input = {
      candidate: CODEX, configuredModel, models: [model('alternate')],
      choice: { ...choice(runs(40, { model: 'base' })), lowRisk: false },
    };
    const ranked = (prior: number) => score(input, 'implement', {
      ...matrix(),
      resolvePair: (_family, id) => id === 'alternate'
        ? { ...matrixCell(id, value('seed', prior)), pairProfile }
        : matrixCell(id),
    });
    expect(ranked(63).model).toBe('base');
    expect(ranked(64)).toMatchObject({ model: 'alternate', total: 64 });
  });

  it.each([
    ['no-usage-source', 0], ['stale', -5], [null, -5],
  ] as const)('keeps unknown visible for status %s', (status, limit) => {
    const candidate: LaneCandidate = {
      ...CODEX, limitState: 'unknown', limitEvidence: { state: 'unknown', lookup: 'ok', status, readAt: null },
    };
    const result = score({ candidate, choice: choice([]) }, 'implement', matrix());
    expect(result.parts.limit).toBe(limit);
    expect(result.candidate).toMatchObject({ limitState: 'unknown' });
    expect(partsSum(result.parts)).toBe(result.total);
  });
});
