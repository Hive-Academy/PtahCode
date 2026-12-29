import {
  BriefCardSchema,
  DecisionBriefSchema,
  RouteDecideWireSchema,
  WARNING_CODES,
  withIgnoredLanePins,
  type BriefCard,
  type DecisionBrief,
} from './decision-brief.schema';

const ROUTE_ID = '7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37';

const laneDo = (cli: string, phaseId: string) => ({
  tool: 'ptah_agent_spawn' as const,
  args: {
    cli,
    model: 'gpt-6.2-sol',
    effort: 'high' as const,
    taskKind: 'plan' as const,
    route: { routeId: ROUTE_ID, phaseId },
  },
});

const chosenCard: BriefCard = {
  phase: 'plan',
  kind: 'plan',
  status: 'chosen',
  source: 'ranking',
  do: laneDo('codex', 'plan'),
  why: 'codex 63 vs kimi 55 (+8), evidence n=6',
  confidence: { band: 'low', n: 6, margin: 8, limit: 'near', decidedBy: 'evidence' },
  fallbacks: [
    { on: ['at-limit', 'spawn-failed', 'spawn-refused', 'run-failed'], do: laneDo('kimi', 'plan') },
    {
      on: ['spawn-failed', 'run-failed'],
      do: { tool: 'Agent', args: { subagent_type: 'software-architect', model: 'opus' } },
    },
  ],
  warnings: [{ code: 'near-limit', lane: 'codex', detail: 'weekly 91%' }],
  report: { kind: 'deliverables', taskKind: 'plan', routingSource: 'ranking' },
};

const reviewCard: BriefCard = {
  phase: 'code-review',
  kind: 'review',
  status: 'chosen',
  source: 'model',
  do: { tool: 'Agent', args: { subagent_type: 'code-logic-reviewer', model: 'sonnet' } },
  why: 'subagent 70 vs grok 60 (+10), decided by model-choice, n=12',
  confidence: { band: 'high', n: 12, margin: 10, limit: 'room', decidedBy: 'model-choice' },
  fallbacks: [],
  warnings: [{ code: 'no-fallback' }],
  reviews: { covers: ['plan'], authorFamilies: ['openai'], reviewerFamily: 'claude' },
  report: { kind: 'review' },
};

const unavailableCard: BriefCard = {
  phase: 'design-review',
  kind: 'review',
  status: 'unavailable',
  source: 'ranking',
  do: null,
  why: 'reviewer-family: 3 excluded, at-limit: 1 excluded',
  confidence: null,
  fallbacks: [],
  warnings: [],
  exclusion: { reason: 'reviewer-family', needsDisclosedFallback: true },
};

const brief: DecisionBrief = {
  stage: 'gate-0.1',
  detail: 'brief',
  routeId: ROUTE_ID,
  issuedAt: '2026-12-05T17:20:04Z',
  expiresAt: '2026-12-05T17:50:04Z',
  refreshIf: ['expired', 'host-restarted', 'lane-state-changed', 'route-evicted'],
  decidedBy: {
    mode: 'mixed',
    decisionModel: 'system-one:claude-haiku-5',
    asked: ['code-review'],
    notAsked: ['plan'],
  },
  phases: [chosenCard, reviewCard, unavailableCard],
  unavailable: [
    { executor: 'claude', state: 'disabled' },
    { executor: 'copilot', state: 'not-installed' },
  ],
  lanes: [
    {
      lane: 'codex',
      phases: ['plan'],
      limit: 'near-limit',
      window: { name: 'weekly', usedPct: 91, resetsAt: '2026-12-07T00:00:00Z' },
      projectedBurn: null,
    },
    {
      lane: 'antigravity',
      phases: [],
      limit: 'unknown',
      modelsAtLimit: { models: ['claude-*', 'gpt-*'], window: 'weekly' },
      projectedBurn: null,
    },
  ],
  warnings: [{ code: 'near-limit-concentration', lane: 'codex' }],
  evidence: {
    cold: [{ lane: 'kimi', taskKind: 'plan', n: 1 }],
    next: { phase: 'plan', try: { executor: 'kimi', model: 'kimi-k3' }, why: 'kimi has n=1 for plan' },
  },
  learn: {
    tool: 'ptah_outcome_report',
    afterRun: {
      deliverables: ['target', 'paths', 'taskId'],
      review: ['target', 'verdict', 'reviewerRunId'],
    },
    onFallback: { routingSource: 'pin' },
  },
  usage: { requests: 1, inputTokens: 1200, outputTokens: 80 },
};

const traceRow = {
  phaseId: 'plan',
  status: 'chosen',
  executor: { kind: 'lane', id: 'codex', cli: 'codex', family: 'openai' },
  model: 'gpt-6.2-sol',
  tier: 'opus',
  effort: 'high',
  provenance: 'reported',
  score: 63,
  source: 'ranking',
  taskKind: 'plan',
  confidence: null,
  fallbackCause: null,
  modelProposal: null,
  reason: 'Highest eligible score',
};

function messagesOf(result: { success: boolean; error?: { issues: { message: string }[] } }): string {
  return JSON.stringify(result.error?.issues.map((entry) => entry.message) ?? []);
}

describe('DecisionBriefSchema', () => {
  it('accepts a complete brief', () => {
    const result = DecisionBriefSchema.safeParse(brief);
    expect(messagesOf(result)).toBe('[]');
    expect(result.success).toBe(true);
  });

  it('is part of the route-decide wire union', () => {
    expect(RouteDecideWireSchema.safeParse(brief).success).toBe(true);
  });

  describe('R1.1: a brief carries no trace field', () => {
    it.each([
      ['overallSource', { overallSource: 'mixed' }],
      ['overallConfidence', { overallConfidence: 0.7 }],
      ['excluded', { excluded: [] }],
      ['reasons', { reasons: [] }],
      ['traceOmitted', { traceOmitted: 1 }],
    ])('rejects %s in brief mode and accepts it in trace mode', (key, extra) => {
      const asBrief = DecisionBriefSchema.safeParse({ ...brief, ...extra });
      expect(asBrief.success).toBe(false);
      expect(messagesOf(asBrief)).toContain(`${key} is a trace field`);
      expect(DecisionBriefSchema.safeParse({ ...brief, ...extra, detail: 'trace' }).success).toBe(true);
    });

    it('rejects usage.costUsd in brief mode only', () => {
      const usage = { ...brief.usage, costUsd: 0.01 };
      expect(DecisionBriefSchema.safeParse({ ...brief, usage }).success).toBe(false);
      expect(DecisionBriefSchema.safeParse({ ...brief, usage, detail: 'trace' }).success).toBe(true);
    });

    it('rejects a card trace in brief mode and accepts a matching one in trace mode', () => {
      const phases = [{ ...chosenCard, trace: traceRow }, reviewCard, unavailableCard];
      expect(DecisionBriefSchema.safeParse({ ...brief, phases }).success).toBe(false);
      expect(DecisionBriefSchema.safeParse({ ...brief, phases, detail: 'trace' }).success).toBe(true);
    });

    it('has no candidates, explanation or reason keys on a card', () => {
      for (const key of ['candidates', 'explanation', 'reason']) {
        expect(BriefCardSchema.safeParse({ ...chosenCard, [key]: 'x' }).success).toBe(false);
      }
    });
  });

  describe('R8.1: unavailable executors are never named', () => {
    it('rejects a card do that names an unavailable executor', () => {
      const result = DecisionBriefSchema.safeParse({
        ...brief,
        unavailable: [...brief.unavailable, { executor: 'codex', state: 'at-limit' }],
      });
      expect(result.success).toBe(false);
      expect(messagesOf(result)).toContain('codex is listed in unavailable[]');
    });

    it('rejects a fallback that names an unavailable executor', () => {
      const result = DecisionBriefSchema.safeParse({
        ...brief,
        unavailable: [...brief.unavailable, { executor: 'kimi', state: 'not-installed' }],
      });
      expect(result.success).toBe(false);
      expect(messagesOf(result)).toContain('kimi is listed in unavailable[]');
    });

    it('lists each executor once', () => {
      const result = DecisionBriefSchema.safeParse({
        ...brief,
        unavailable: [...brief.unavailable, { executor: 'claude', state: 'not-installed' }],
      });
      expect(result.success).toBe(false);
    });

    it('rejects an unknown unavailable state', () => {
      const result = DecisionBriefSchema.safeParse({
        ...brief,
        unavailable: [{ executor: 'claude', state: 'reviewer-family' }],
      });
      expect(result.success).toBe(false);
    });
  });

  it('rejects expiresAt before issuedAt', () => {
    expect(
      DecisionBriefSchema.safeParse({ ...brief, expiresAt: '2026-12-05T17:00:00Z' }).success,
    ).toBe(false);
  });

  it('accepts every warning code and rejects detail over 120 characters', () => {
    for (const code of WARNING_CODES) {
      expect(DecisionBriefSchema.safeParse({ ...brief, warnings: [code === 'pin-not-user-named' ? { code, ignoredLane: 'grok', startedLane: 'codex' } : { code }] }).success).toBe(true);
    }
    expect(WARNING_CODES).toContain('recent-usage-limit');
    expect(
      DecisionBriefSchema.safeParse({ ...brief, warnings: [{ code: 'tie-break', detail: 'x'.repeat(121) }] })
        .success,
    ).toBe(false);
    expect(
      DecisionBriefSchema.safeParse({ ...brief, warnings: [{ code: 'not-a-code' }] }).success,
    ).toBe(false);
  });
});

describe('BriefCardSchema', () => {
  it('accepts chosen, review and unavailable cards', () => {
    for (const card of [chosenCard, reviewCard, unavailableCard]) {
      const result = BriefCardSchema.safeParse(card);
      expect(messagesOf(result)).toBe('[]');
    }
  });

  describe('R3.2: why names confidence.decidedBy', () => {
    it('rejects a chosen why without the decisive factor', () => {
      const result = BriefCardSchema.safeParse({ ...chosenCard, why: 'codex 63 vs kimi 55 (+8), n=6' });
      expect(result.success).toBe(false);
      expect(messagesOf(result)).toContain('why must name confidence.decidedBy');
    });

    it('rejects why over 160 characters', () => {
      expect(BriefCardSchema.safeParse({ ...chosenCard, why: `evidence ${'x'.repeat(152)}` }).success).toBe(false);
    });
  });

  describe('R7.6: reviewer-family keeps the disclosed-fallback invariant', () => {
    it('rejects a reviewer-family card without the disclosed fallback', () => {
      const result = BriefCardSchema.safeParse({
        ...unavailableCard,
        exclusion: { reason: 'reviewer-family', needsDisclosedFallback: false },
      });
      expect(result.success).toBe(false);
      expect(messagesOf(result)).toContain('disclosed fallback');
    });

    it('accepts an independence-weakened warning on a chosen review card', () => {
      expect(
        BriefCardSchema.safeParse({
          ...reviewCard,
          warnings: [{ code: 'independence-weakened', lane: 'codex' }],
        }).success,
      ).toBe(true);
    });

    it('requires reviews on a chosen review card', () => {
      const { reviews: _reviews, ...withoutReviews } = reviewCard;
      expect(BriefCardSchema.safeParse(withoutReviews).success).toBe(false);
    });
  });

  it('ties source pin to pin-unavailable on unavailable cards', () => {
    const pinNoReason = BriefCardSchema.safeParse({ ...unavailableCard, source: 'pin' });
    expect(pinNoReason.success).toBe(false);
    expect(
      BriefCardSchema.safeParse({
        ...unavailableCard,
        source: 'pin',
        exclusion: { reason: 'pin-unavailable', needsDisclosedFallback: false },
      }).success,
    ).toBe(true);
    expect(
      BriefCardSchema.safeParse({
        ...unavailableCard,
        exclusion: { reason: 'pin-unavailable', needsDisclosedFallback: false },
      }).success,
    ).toBe(false);
  });

  it.each([
    ['do', { do: null }],
    ['confidence', { confidence: null }],
    ['report', { report: undefined }],
    ['exclusion', { exclusion: { reason: 'no-eligible-candidate', needsDisclosedFallback: false } }],
  ])('rejects a chosen card with bad %s', (_key, patch) => {
    expect(BriefCardSchema.safeParse({ ...chosenCard, ...patch }).success).toBe(false);
  });

  it.each([
    ['do', { do: laneDo('codex', 'design-review') }],
    ['fallbacks', { fallbacks: [{ on: ['run-failed'], do: laneDo('kimi', 'design-review') }] }],
    ['report', { report: { kind: 'review' } }],
    ['exclusion', { exclusion: undefined }],
    ['model source', { source: 'model' }],
  ])('rejects an unavailable card with bad %s', (_key, patch) => {
    expect(BriefCardSchema.safeParse({ ...unavailableCard, ...patch }).success).toBe(false);
  });

  it('requires route.phaseId to equal the card phase on do and fallbacks', () => {
    expect(BriefCardSchema.safeParse({ ...chosenCard, do: laneDo('codex', 'implement') }).success).toBe(false);
    expect(
      BriefCardSchema.safeParse({
        ...chosenCard,
        fallbacks: [{ on: ['at-limit'], do: laneDo('kimi', 'implement') }],
      }).success,
    ).toBe(false);
  });

  it('requires exactly one of cli or ptahCliId on a lane do', () => {
    const base = laneDo('codex', 'plan');
    expect(
      BriefCardSchema.safeParse({ ...chosenCard, do: { ...base, args: { ...base.args, ptahCliId: 'anubis' } } })
        .success,
    ).toBe(false);
    const { cli: _cli, ...noLane } = base.args;
    expect(BriefCardSchema.safeParse({ ...chosenCard, do: { ...base, args: noLane } }).success).toBe(false);
    expect(
      BriefCardSchema.safeParse({ ...chosenCard, do: { ...base, args: { ...noLane, ptahCliId: 'anubis' } } })
        .success,
    ).toBe(true);
  });

  it('rejects prompt keys in do.args', () => {
    const base = laneDo('codex', 'plan');
    expect(
      BriefCardSchema.safeParse({ ...chosenCard, do: { ...base, args: { ...base.args, task: 'x' } } }).success,
    ).toBe(false);
    expect(
      BriefCardSchema.safeParse({
        ...chosenCard,
        do: { tool: 'ptah_session_start', args: { model: 'opus', branch: 'feat/x' } },
      }).success,
    ).toBe(false);
  });

  it("matches report.kind 'review' to review-kind cards", () => {
    expect(BriefCardSchema.safeParse({ ...chosenCard, report: { kind: 'review' } }).success).toBe(false);
    expect(
      BriefCardSchema.safeParse({
        ...reviewCard,
        report: { kind: 'deliverables', taskKind: 'review', routingSource: 'model' },
      }).success,
    ).toBe(false);
  });

  it('caps fallbacks at two and rejects an empty on', () => {
    const fallback = chosenCard.fallbacks[0];
    expect(
      BriefCardSchema.safeParse({ ...chosenCard, fallbacks: [fallback, fallback, fallback] }).success,
    ).toBe(false);
    expect(
      BriefCardSchema.safeParse({ ...chosenCard, fallbacks: [{ ...fallback, on: [] }] }).success,
    ).toBe(false);
  });

  it('requires a trace row to match the card phase and status', () => {
    expect(BriefCardSchema.safeParse({ ...chosenCard, trace: traceRow }).success).toBe(true);
    expect(
      BriefCardSchema.safeParse({ ...chosenCard, trace: { ...traceRow, phaseId: 'implement' } }).success,
    ).toBe(false);
  });

  it('accepts a trace row whose score exceeds 100 (R15.1)', () => {
    expect(BriefCardSchema.safeParse({ ...chosenCard, trace: { ...traceRow, score: 112 } }).success).toBe(true);
  });
});

it('adds the ignored pin to its phase with the actual lane, or null for a non-lane card', () => {
  const updated = withIgnoredLanePins(brief, new Map([['plan', 'grok'], ['code-review', 'kimi']]));
  expect(DecisionBriefSchema.safeParse(updated).success).toBe(true);
  for (const [phase, ignoredLane, startedLane] of [['plan', 'grok', 'codex'], ['code-review', 'kimi', null]]) {
    expect(updated.phases.find((card) => card.phase === phase)?.warnings).toContainEqual({
      code: 'pin-not-user-named', ignoredLane, startedLane,
    });
  }
  expect(DecisionBriefSchema.safeParse({ ...brief, warnings: [{ code: 'pin-not-user-named' }] }).success).toBe(false);
});
