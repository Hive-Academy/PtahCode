import type { z } from 'zod';
import { MAX_DECISION_REQUESTS } from '../routing-constants';
import { RouteDecideArgsSchema } from './route-decide-args.schema';
import { RouteDecideWireSchema } from './decision-brief.schema';
import {
  ChosenEntrySchema,
  GateResultSchema,
  PreflightResultSchema,
  PreflightWireSchema,
  RouteDecideResultSchema,
  UnavailableEntrySchema,
} from './route-decide-result.schema';

const usage = {
  requests: 0,
  inputTokens: null,
  outputTokens: null,
  costUsd: null,
};

const gateArgs = {
  stage: 'gate-0.1',
  request: 'Implement and review the feature',
  taskType: 'FEATURE',
  depth: 'Full',
  phases: [
    { id: 'implement', kind: 'implement' },
    { id: 'review', kind: 'review', reviews: ['implement'] },
  ],
};

const unavailable = {
  phaseId: 'implement',
  status: 'unavailable',
  executor: 'unavailable',
  exclusionReason: 'no-eligible-candidate',
  excludedBy: [{ candidate: 'codex', rule: 'at-limit' }],
  pinRule: null,
  needsDisclosedFallback: false,
  source: 'ranking',
  model: null,
  tier: 'sonnet',
  effort: 'medium',
  provenance: null,
  score: null,
  confidence: null,
  fallbackCause: null,
  reason: 'All candidates are at limit',
};

const chosen = {
  phaseId: 'review',
  status: 'chosen',
  executor: { kind: 'lane', id: 'claude', cli: 'claude', family: 'anthropic' },
  model: 'sonnet',
  tier: 'sonnet',
  effort: 'medium',
  provenance: 'reported',
  score: 80,
  source: 'ranking',
  taskKind: 'review',
  confidence: null,
  fallbackCause: null,
  modelProposal: null,
  reason: 'Highest eligible score',
};

describe('roster tier and effort', () => {
  it('requires both fields on chosen and unavailable entries', () => {
    expect(ChosenEntrySchema.safeParse(chosen).success).toBe(true);
    expect(UnavailableEntrySchema.safeParse(unavailable).success).toBe(true);
    for (const [schema, row] of [
      [ChosenEntrySchema, chosen],
      [UnavailableEntrySchema, unavailable],
    ] as const) {
      expect(schema.safeParse({ ...row, tier: undefined }).success).toBe(false);
      expect(schema.safeParse({ ...row, effort: undefined }).success).toBe(false);
    }
  });
});

describe('route-decide arguments', () => {
  it('accepts legacy phases without batch hints', () => {
    expect(RouteDecideArgsSchema.safeParse(gateArgs).success).toBe(true);
  });

  it('accepts valid phase shapes and estimated source-token weights', () => {
    for (const shape of ['mechanical', 'logic', 'contract', 'test', 'docs', 'review']) {
      expect(RouteDecideArgsSchema.safeParse({
        ...gateArgs,
        phases: [{ id: 'implement', kind: 'implement', shape, weight: 200000 }],
      }).success).toBe(true);
    }
    expect(RouteDecideArgsSchema.safeParse({
      ...gateArgs,
      phases: [{ id: 'implement', kind: 'implement', weight: 0 }],
    }).success).toBe(true);
  });

  it('rejects invalid phase shapes and weights', () => {
    for (const weight of [-1, 1.5, 200001]) {
      expect(RouteDecideArgsSchema.safeParse({
        ...gateArgs,
        phases: [{ id: 'implement', kind: 'implement', weight }],
      }).success).toBe(false);
    }
    expect(RouteDecideArgsSchema.safeParse({
      ...gateArgs,
      phases: [{ id: 'implement', kind: 'implement', shape: 'unknown' }],
    }).success).toBe(false);
  });

  it('accepts the two strict stage shapes', () => {
    expect(
      RouteDecideArgsSchema.safeParse({
        stage: 'pre-flight',
        request: 'Plan it',
      }).success,
    ).toBe(true);
    expect(RouteDecideArgsSchema.safeParse(gateArgs).success).toBe(true);
    expect(
      RouteDecideArgsSchema.safeParse({
        stage: 'pre-flight',
        request: 'Plan it',
        phases: [],
      }).success,
    ).toBe(false);
    expect(
      RouteDecideArgsSchema.safeParse({ ...gateArgs, extra: true }).success,
    ).toBe(false);
  });

  it('names duplicate and unknown phase references at their fields', () => {
    const result = RouteDecideArgsSchema.safeParse({
      ...gateArgs,
      phases: [
        { id: 'implement', kind: 'implement', reviews: ['missing'] },
        { id: 'implement', kind: 'review' },
      ],
      pins: [{ phaseId: 'absent', executor: 'codex' }],
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.map((issue) => issue.path.join('.'))).toEqual(
      expect.arrayContaining([
        'phases.1.id',
        'phases.0.reviews.0',
        'pins.0.phaseId',
      ]),
    );
  });

  it('rejects invalid task types, depths, phase kinds, and extra pin fields', () => {
    expect(
      RouteDecideArgsSchema.safeParse({ ...gateArgs, taskType: 'UNKNOWN' })
        .success,
    ).toBe(false);
    expect(
      RouteDecideArgsSchema.safeParse({ ...gateArgs, depth: 'Deep' }).success,
    ).toBe(false);
    expect(
      RouteDecideArgsSchema.safeParse({
        ...gateArgs,
        phases: [{ id: 'x', kind: 'unknown' }],
      }).success,
    ).toBe(false);
    expect(
      RouteDecideArgsSchema.safeParse({
        ...gateArgs,
        pins: [{ phaseId: 'review', executor: 'codex', extra: true }],
      }).success,
    ).toBe(false);
  });
});

describe('route-decide results', () => {
  it('round-trips legacy roster rows and exclusions without trace fields', () => {
    const result = {
      ...gateOf([chosen, unavailable]),
      excluded: [{ phaseId: 'implement', candidate: 'codex', rule: 'at-limit' }],
    };
    expect(RouteDecideResultSchema.parse(result)).toEqual(result);
  });

  it('round-trips signed totals, override parts and rule and pruning details', () => {
    const result = {
      ...gateOf([{
        ...chosen,
        candidates: [
          {
            candidate: 'claude',
            displayName: 'claude',
            total: 124,
            parts: {
              prior: 80, learned: 15, preference: 12, limit: 0, override: 17,
              overrideLabel: 'builtin design/visual-review subagent',
            },
            disposition: 'chosen',
            preferenceSource: 'rule',
            overriddenPreferenceSources: ['call', 'configured'],
          },
          {
            candidate: 'codex',
            displayName: 'codex',
            total: -4,
            disposition: 'ranked',
            rule: 'pruned',
            cause: 'below-band',
            limitEvidence: { state: 'unknown', lookup: 'failed', status: null, readAt: null },
            modelListStatus: 'timeout',
          },
        ],
        explanation: 'claude ranked first',
        traceOmitted: 1,
      }, {
        ...unavailable,
        exclusionReason: 'pin-unavailable',
        pinRule: 'user-rule:review',
        source: 'pin',
        excludedBy: [{ candidate: 'codex', rule: 'user-rule:review' }],
        candidates: [{
          candidate: 'codex',
          displayName: 'codex',
          total: null,
          disposition: 'excluded',
          rule: 'user-rule:review',
        }],
      }]),
      excluded: [
        { phaseId: 'review', candidate: 'codex', rule: 'pruned', cause: 'below-band' },
        { phaseId: 'implement', candidate: 'codex', rule: 'user-rule:review' },
      ],
    };
    expect(RouteDecideResultSchema.parse(result)).toEqual(result);
  });

  it('accepts override labels from 1 to 120 characters', () => {
    const withLabel = (overrideLabel: string) => gateOf([{
      ...chosen,
      candidates: [{
        candidate: 'claude',
        displayName: 'claude',
        total: 100,
        parts: { prior: 90, learned: 0, preference: 0, limit: -5, override: 15, overrideLabel },
        disposition: 'chosen',
      }],
    }]);
    expect(RouteDecideResultSchema.safeParse(withLabel('')).success).toBe(false);
    expect(RouteDecideResultSchema.safeParse(withLabel('builtin design/visual-review subagent')).success).toBe(true);
    expect(RouteDecideResultSchema.safeParse(withLabel('a'.repeat(120))).success).toBe(true);
    expect(RouteDecideResultSchema.safeParse(withLabel('a'.repeat(121))).success).toBe(false);
  });

  it('allows dots, underscores and hyphens in a routing rule id up to 64 characters', () => {
    const rule = `user-rule:A1._-${'x'.repeat(59)}`;
    const result = {
      ...gateOf([chosen]),
      excluded: [{ phaseId: 'implement', candidate: 'codex', rule }],
    };
    expect(RouteDecideResultSchema.parse(result)).toEqual(result);
  });

  it('rejects empty, unsafe and oversized routing rule ids in exclusions', () => {
    for (const id of ['', ' ', 'a;b', 'a\nb', 'a\n', 'x'.repeat(65)]) {
      const result = {
        ...gateOf([chosen]),
        excluded: [{ phaseId: 'implement', candidate: 'codex', rule: `user-rule:${id}` }],
      };
      expect(RouteDecideResultSchema.safeParse(result).success).toBe(false);
    }
  });

  it.each(['deadline', 'model-cold', 'model-busy', 'question-cap'])(
    'accepts the %s fallback on a chosen row and a pre-flight answer',
    (fallbackCause) => {
      const answer = { value: null, source: 'skill-table', confidence: null, fallbackCause, modelProposal: null };
      expect(GateResultSchema.parse(gateOf([{ ...chosen, fallbackCause }])).roster[0].fallbackCause)
        .toBe(fallbackCause);
      expect(PreflightResultSchema.parse({
        stage: 'pre-flight', taskType: answer, depth: answer, overallConfidence: null, reasons: [], usage,
      }).depth.fallbackCause).toBe(fallbackCause);
    },
  );

  it('accepts a pre-flight fallback with null answers', () => {
    const result = {
      stage: 'pre-flight',
      taskType: {
        value: null,
        source: 'skill-table',
        confidence: null,
        fallbackCause: 'timeout',
        modelProposal: null,
      },
      depth: {
        value: null,
        source: 'skill-table',
        confidence: null,
        fallbackCause: 'timeout',
        modelProposal: null,
      },
      overallConfidence: null,
      reasons: ['Decision model timed out'],
      usage,
    };
    expect(PreflightResultSchema.safeParse(result).success).toBe(true);
    expect(RouteDecideResultSchema.safeParse(result).success).toBe(true);
  });

  it('accepts a zero-candidate result without a model request', () => {
    const result = {
      stage: 'gate-0.1',
      roster: [unavailable],
      overallSource: 'ranking',
      overallConfidence: null,
      excluded: [
        { phaseId: 'implement', candidate: 'codex', rule: 'at-limit' },
      ],
      reasons: ['No eligible candidate'],
      usage,
    };
    expect(GateResultSchema.safeParse(result).success).toBe(true);
    expect(RouteDecideResultSchema.safeParse(result).success).toBe(true);
  });

  it.each(['not-listed', 'at-limit', 'reviewer-family'] as const)(
    'accepts an unavailable pin excluded by %s',
    (rule) => {
      const entry = {
        ...unavailable,
        exclusionReason: 'pin-unavailable',
        source: 'pin',
        pinRule: rule,
        excludedBy: [{ candidate: 'pinned-lane', rule }],
      };
      expect(
        GateResultSchema.safeParse({
          stage: 'gate-0.1',
          roster: [entry],
          overallSource: 'ranking',
          overallConfidence: null,
          excluded: [],
          reasons: [],
          usage,
        }).success,
      ).toBe(true);
    },
  );

  it('accepts a reviewer-family unavailable entry requiring disclosed fallback', () => {
    expect(
      GateResultSchema.safeParse({
        stage: 'gate-0.1',
        roster: [
          {
            ...unavailable,
            exclusionReason: 'reviewer-family',
            needsDisclosedFallback: true,
          },
        ],
        overallSource: 'ranking',
        overallConfidence: null,
        excluded: [],
        reasons: [],
        usage,
      }).success,
    ).toBe(true);
  });

  it.each([
    'exclusionReason',
    'model',
    'provenance',
    'score',
    'confidence',
    'fallbackCause',
  ] as const)('rejects unavailable entries with invalid %s', (field) => {
    const entry = { ...unavailable };
    const invalid =
      field === 'exclusionReason'
        ? Object.fromEntries(
            Object.entries(entry).filter(([key]) => key !== field),
          )
        : {
            ...entry,
            [field]:
              field === 'score' || field === 'confidence' ? 1 : 'invalid',
          };
    expect(
      GateResultSchema.safeParse({
        stage: 'gate-0.1',
        roster: [invalid],
        overallSource: 'ranking',
        overallConfidence: null,
        excluded: [],
        reasons: [],
        usage,
      }).success,
    ).toBe(false);
  });

  it('rejects a chosen entry with unavailable executor and requires taskKind', () => {
    const base = {
      stage: 'gate-0.1',
      overallSource: 'ranking',
      overallConfidence: null,
      excluded: [],
      reasons: [],
      usage,
    };
    expect(
      GateResultSchema.safeParse({ ...base, roster: [chosen] }).success,
    ).toBe(true);
    expect(
      GateResultSchema.safeParse({
        ...base,
        roster: [{ ...chosen, executor: 'unavailable' }],
      }).success,
    ).toBe(false);
    expect(
      GateResultSchema.safeParse({
        ...base,
        roster: [
          { ...chosen, executor: { ...chosen.executor, id: 'unavailable' } },
        ],
      }).success,
    ).toBe(false);
    const withoutTaskKind = Object.fromEntries(
      Object.entries(chosen).filter(([key]) => key !== 'taskKind'),
    );
    expect(
      GateResultSchema.safeParse({ ...base, roster: [withoutTaskKind] })
        .success,
    ).toBe(false);
  });
});

const gateOf = (roster: readonly unknown[]) => ({
  stage: 'gate-0.1',
  roster,
  overallSource: 'ranking',
  overallConfidence: null,
  excluded: [],
  reasons: [],
  usage,
});

const issuePaths = (schema: z.ZodType, input: unknown): string[] => {
  const result = schema.safeParse(input);
  return result.success
    ? []
    : result.error.issues.map((issue) => issue.path.join('.'));
};

const withoutKey = <T extends object>(value: T, key: keyof T) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));

describe('route-decide arguments, P1-C5 hardening', () => {
  it('raises one issue at the second pin for a phase pinned twice', () => {
    expect(
      issuePaths(RouteDecideArgsSchema, {
        ...gateArgs,
        pins: [
          { phaseId: 'implement', executor: 'codex' },
          { phaseId: 'implement', executor: 'grok' },
        ],
      }),
    ).toEqual(['pins.1.phaseId']);
  });

  it('accepts one pin per phase', () => {
    expect(
      RouteDecideArgsSchema.safeParse({
        ...gateArgs,
        pins: [
          { phaseId: 'implement', executor: 'codex' },
          { phaseId: 'review', executor: 'grok', model: 'grok-4' },
        ],
      }).success,
    ).toBe(true);
  });

  const boundedFields = {
    'pins.0.executor': (text: string) => ({
      ...gateArgs,
      pins: [{ phaseId: 'implement', executor: text }],
    }),
    'pins.0.model': (text: string) => ({
      ...gateArgs,
      pins: [{ phaseId: 'implement', executor: 'codex', model: text }],
    }),
    'preferences.prefer.0': (text: string) => ({
      ...gateArgs,
      preferences: { prefer: [text] },
    }),
    'phases.1.reviews.0': (text: string) => ({
      ...gateArgs,
      phases: [
        { id: 'implement', kind: 'implement' },
        { id: 'review', kind: 'review', reviews: [text] },
      ],
    }),
  } as const;
  type BoundedField = keyof typeof boundedFields;

  it.each(Object.keys(boundedFields) as BoundedField[])(
    'rejects %s longer than 200 characters at that field',
    (field) => {
      const result = RouteDecideArgsSchema.safeParse(
        boundedFields[field]('x'.repeat(201)),
      );
      expect(result.success).toBe(false);
      if (result.success) return;
      expect(
        result.error.issues
          .filter((issue) => issue.code === 'too_big')
          .map((issue) => issue.path.join('.')),
      ).toEqual([field]);
    },
  );

  it.each(['pins.0.executor', 'pins.0.model', 'preferences.prefer.0'] as const)(
    'accepts %s of exactly 200 characters',
    (field) => {
      expect(
        RouteDecideArgsSchema.safeParse(boundedFields[field]('x'.repeat(200)))
          .success,
      ).toBe(true);
    },
  );

  it.each(['pre-flight', 'gate-0.1'] as const)(
    'rejects a whitespace-only %s request at request',
    (stage) => {
      const request = ' \t\n ';
      const args =
        stage === 'pre-flight' ? { stage, request } : { ...gateArgs, request };
      expect(issuePaths(RouteDecideArgsSchema, args)).toEqual(['request']);
    },
  );

  it('trims the request before checking it', () => {
    const result = RouteDecideArgsSchema.safeParse({
      stage: 'pre-flight',
      request: '  Plan it  ',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.request).toBe('Plan it');
  });
});

describe('route-decide results, P1-C4 cross-field rules', () => {
  const unavailableFixtures = {
    'no-eligible-candidate': unavailable,
    'reviewer-family': {
      ...unavailable,
      phaseId: 'review',
      exclusionReason: 'reviewer-family',
      excludedBy: [{ candidate: 'codex', rule: 'reviewer-family' }],
      needsDisclosedFallback: true,
      reason: 'Only same-family reviewers are eligible',
    },
    'pin-unavailable': {
      ...unavailable,
      exclusionReason: 'pin-unavailable',
      excludedBy: [{ candidate: 'ghost-lane', rule: 'not-listed' }],
      pinRule: 'not-listed',
      source: 'pin',
      reason: 'The pinned lane is not listed',
    },
  } as const;
  type FixtureReason = keyof typeof unavailableFixtures;

  it.each(Object.keys(unavailableFixtures) as FixtureReason[])(
    'accepts an unavailable entry with exclusion reason %s',
    (exclusionReason) => {
      const entry = unavailableFixtures[exclusionReason];
      expect(entry.exclusionReason).toBe(exclusionReason);
      expect(UnavailableEntrySchema.safeParse(entry).success).toBe(true);
      expect(GateResultSchema.safeParse(gateOf([entry])).success).toBe(true);
    },
  );

  it('rejects a pin-unavailable entry whose source is ranking', () => {
    const entry = {
      ...unavailableFixtures['pin-unavailable'],
      source: 'ranking',
    };
    expect(issuePaths(GateResultSchema, gateOf([entry]))).toEqual([
      'roster.0.source',
    ]);
  });

  it.each(['no-eligible-candidate', 'reviewer-family'] as const)(
    'rejects a %s entry whose source is pin',
    (exclusionReason) => {
      const entry = { ...unavailableFixtures[exclusionReason], source: 'pin' };
      expect(issuePaths(GateResultSchema, gateOf([entry]))).toEqual([
        'roster.0.source',
      ]);
    },
  );

  it('rejects a pin-unavailable entry that does not name its pin rule', () => {
    const entry = { ...unavailableFixtures['pin-unavailable'], pinRule: null };
    expect(issuePaths(GateResultSchema, gateOf([entry]))).toEqual([
      'roster.0.pinRule',
    ]);
  });

  it('rejects a reviewer-family entry without the disclosed fallback', () => {
    const entry = {
      ...unavailableFixtures['reviewer-family'],
      needsDisclosedFallback: false,
    };
    expect(issuePaths(GateResultSchema, gateOf([entry]))).toEqual([
      'roster.0.needsDisclosedFallback',
    ]);
  });

  it('rejects a lane executor with neither cli nor ptahCliId', () => {
    const executor = withoutKey(chosen.executor, 'cli');
    expect(
      issuePaths(GateResultSchema, gateOf([{ ...chosen, executor }])),
    ).toEqual(['roster.0.executor.cli']);
    expect(
      GateResultSchema.safeParse(
        gateOf([
          { ...chosen, executor: { ...executor, ptahCliId: 'ptah-cli-1' } },
        ]),
      ).success,
    ).toBe(true);
  });

  it('rejects a subagent executor without a role', () => {
    const executor = { kind: 'subagent', id: 'subagent', family: 'anthropic' };
    expect(
      issuePaths(GateResultSchema, gateOf([{ ...chosen, executor }])),
    ).toEqual(['roster.0.executor.role']);
    expect(
      GateResultSchema.safeParse(
        gateOf([
          { ...chosen, executor: { ...executor, role: 'code-logic-reviewer' } },
        ]),
      ).success,
    ).toBe(true);
  });

  it('accepts a new child session kind without an invented session id', () => {
    const executor = { kind: 'child-session', id: 'child-session', family: 'claude' };
    expect(GateResultSchema.safeParse(gateOf([{ ...chosen, executor }])).success).toBe(true);
    expect(GateResultSchema.safeParse(gateOf([{ ...chosen, executor: { ...executor, sessionId: 'invented' } }])).success).toBe(false);
  });

  it.each(['taskType', 'depth'] as const)(
    'rejects a null %s answer whose source is model',
    (field) => {
      const answer = {
        value: null,
        source: 'skill-table',
        confidence: null,
        fallbackCause: 'timeout',
        modelProposal: null,
      };
      const preflight = {
        stage: 'pre-flight',
        taskType: answer,
        depth: answer,
        overallConfidence: null,
        reasons: [],
        usage,
      };
      expect(PreflightResultSchema.safeParse(preflight).success).toBe(true);
      const modelNull = { ...answer, source: 'model', fallbackCause: null };
      expect(
        issuePaths(PreflightResultSchema, { ...preflight, [field]: modelNull }),
      ).toEqual([`${field}.value`]);
    },
  );

  it('bounds usage requests by MAX_DECISION_REQUESTS', () => {
    const gate = (requests: number) => ({
      ...gateOf([unavailable]),
      usage: { ...usage, requests },
    });
    expect(
      GateResultSchema.safeParse(gate(MAX_DECISION_REQUESTS)).success,
    ).toBe(true);
    expect(
      GateResultSchema.safeParse(gate(MAX_DECISION_REQUESTS + 1)).success,
    ).toBe(false);
  });
});

describe('additive gate fields (C2)', () => {
  it('keeps accepting a legacy option-only proposal and accepts value and threshold', () => {
    const legacy = { option: 'o1', confidence: 0.4 };
    expect(GateResultSchema.safeParse(gateOf([{ ...chosen, modelProposal: legacy }])).success).toBe(true);
    const decoded = { ...legacy, value: 'codex/gpt-6.2-sol', threshold: 0.6 };
    expect(GateResultSchema.safeParse(gateOf([{ ...chosen, modelProposal: decoded }])).success).toBe(true);
    expect(
      GateResultSchema.safeParse(gateOf([{ ...chosen, modelProposal: { ...decoded, threshold: 2 } }])).success,
    ).toBe(false);
  });

  it("accepts priorSource 'local' and cellScore in score parts", () => {
    const parts = {
      prior: 60, learned: 4, preference: 0, limit: 0,
      priorSource: 'local', sampleCount: 12, cellScore: 64,
    };
    const row = {
      ...chosen,
      candidates: [{ candidate: 'claude', displayName: 'claude', total: 64, parts, disposition: 'chosen' }],
    };
    expect(GateResultSchema.safeParse(gateOf([row])).success).toBe(true);
  });

  it('accepts a chosen score above SCORE_MAX and keeps it an integer (R15.1)', () => {
    expect(ChosenEntrySchema.safeParse({ ...chosen, score: 112 }).success).toBe(true);
    expect(ChosenEntrySchema.safeParse({ ...chosen, score: 80.5 }).success).toBe(false);
  });
});

describe('PreflightWireSchema (R18.1)', () => {
  const answer = {
    value: 'FEATURE',
    source: 'model',
    confidence: 0.8,
    fallbackCause: null,
    modelProposal: { value: 'FEATURE', confidence: 0.8, threshold: 0.6 },
  };
  const wire = {
    stage: 'pre-flight',
    taskType: answer,
    depth: { ...answer, value: 'Full', modelProposal: { value: 'Full', confidence: 0.8, threshold: 0.6 } },
    overallConfidence: 0.8,
    reasons: [],
    usage,
  };

  it('accepts decoded proposals', () => {
    expect(PreflightWireSchema.safeParse(wire).success).toBe(true);
  });

  it('rejects the opaque option label on the wire', () => {
    const labelled = { ...answer, modelProposal: { ...answer.modelProposal, option: 'o1' } };
    expect(PreflightWireSchema.safeParse({ ...wire, taskType: labelled }).success).toBe(false);
  });

  it('requires the threshold on the wire', () => {
    const noThreshold = { ...answer, modelProposal: { value: 'FEATURE', confidence: 0.8 } };
    expect(PreflightWireSchema.safeParse({ ...wire, taskType: noThreshold }).success).toBe(false);
  });

  it('is part of the route-decide wire union', () => {
    expect(RouteDecideWireSchema.safeParse(wire).success).toBe(true);
  });
});
