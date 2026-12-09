import {
  SUBAGENT_FAMILY,
  type CliDetectionResult,
} from '@ptah-extension/shared';
import {
  GateResultSchema,
  UnavailableEntrySchema,
} from '../contracts/route-decide-result.schema';
import {
  defaultLaneFacts,
  toLaneCandidate,
  toSubagentCandidate,
  type ChildSessionCandidate,
  type LaneCandidate,
  type RoutingCandidate,
} from './candidate.types';
import {
  constrainPhase,
  type ConstrainPhaseInput,
  type KnownPhaseExecutor,
  type PhaseConstraintResult,
} from './hard-constraints';

const usage = {
  requests: 0,
  inputTokens: null,
  outputTokens: null,
  costUsd: null,
};

const chosen = {
  phaseId: 'implement',
  status: 'chosen',
  executor: { kind: 'lane', id: 'grok', cli: 'grok', family: 'grok' },
  model: 'grok-4',
  tier: 'sonnet',
  effort: 'medium',
  provenance: 'reported',
  score: 80,
  source: 'ranking',
  taskKind: 'implement',
  confidence: null,
  fallbackCause: null,
  modelProposal: null,
  reason: 'only eligible candidate',
};

function lane(
  fields: Omit<
    LaneCandidate,
    'kind' | 'family' | 'installed' | 'disabled' | 'limitState' | 'facts'
  > &
    Partial<
      Pick<
        LaneCandidate,
        | 'family'
        | 'installed'
        | 'disabled'
        | 'limitState'
        | 'ptahCliId'
        | 'preferredRank'
        | 'facts'
      >
    >,
): LaneCandidate {
  return {
    kind: 'lane',
    id: fields.id,
    cli: fields.cli,
    family: fields.family ?? fields.cli,
    installed: fields.installed ?? true,
    disabled: fields.disabled ?? false,
    limitState: fields.limitState ?? 'confirmed-room',
    facts: fields.facts ?? defaultLaneFacts(fields.limitState ?? 'confirmed-room'),
    ...(fields.ptahCliId !== undefined ? { ptahCliId: fields.ptahCliId } : {}),
    ...(fields.preferredRank !== undefined
      ? { preferredRank: fields.preferredRank }
      : {}),
  };
}

function implementer(
  family: string,
  phaseId = 'implement',
): KnownPhaseExecutor {
  return { phaseId, kind: 'implement', family };
}

function reviewOf(
  family: string,
  candidates: readonly RoutingCandidate[],
): ConstrainPhaseInput {
  return {
    phase: { id: 'review', kind: 'review', reviews: ['implement'] },
    candidates,
    knownExecutors: [implementer(family)],
  };
}

function ids(result: PhaseConstraintResult): readonly string[] {
  return result.status === 'eligible'
    ? result.eligible.map((candidate) => candidate.id)
    : [];
}

describe('constrainPhase requirement 3.2', () => {
  it('accepts an eligible child pin and refuses incapable or missing child pins', () => {
    const child: ChildSessionCandidate = {
      kind: 'child-session',
      id: 'child-session',
      family: SUBAGENT_FAMILY,
    };
    const input: ConstrainPhaseInput = {
      phase: { id: 'look', kind: 'visual-review', requiredCapabilities: ['browser'] },
      candidates: [child],
      pin: { executor: 'child-session' },
      toolNames: new Map([['child-session', ['ptah_browser_navigate']]]),
    };
    expect(ids(constrainPhase(input))).toEqual(['child-session']);
    expect(constrainPhase({ ...input, toolNames: new Map([['child-session', []]]) })).toMatchObject({
      status: 'unavailable', exclusionReason: 'pin-unavailable', pinRule: 'missing-capability',
    });
    expect(constrainPhase({ ...input, toolNames: new Map([['child-session', null]]) })).toMatchObject({
      status: 'unavailable', exclusionReason: 'pin-unavailable', pinRule: 'capability-unknown',
    });
    expect(constrainPhase({ ...input, candidates: [] })).toMatchObject({
      status: 'unavailable', exclusionReason: 'pin-unavailable', pinRule: 'not-listed',
    });
  });
  it('routes visual review to a capable lane and excludes one without browser tools', () => {
    const result = constrainPhase({
      phase: { id: 'look', kind: 'visual-review', requiredCapabilities: ['browser'] },
      candidates: [lane({ id: 'codex', cli: 'codex' }), lane({ id: 'grok', cli: 'grok' })],
      toolNames: new Map([['codex', []], ['grok', ['ptah_browser_navigate']]]),
    });

    expect(ids(result)).toEqual(['grok']);
    expect(result.excluded).toEqual([
      { candidate: 'codex', rule: 'missing-capability', capability: 'browser' },
    ]);
  });

  it('excludes an unreadable list and reports the capability when none are capable', () => {
    const result = constrainPhase({
      phase: { id: 'look', kind: 'visual-review', requiredCapabilities: ['browser'] },
      candidates: [lane({ id: 'codex', cli: 'codex' }), lane({ id: 'grok', cli: 'grok' })],
      toolNames: new Map([['codex', null], ['grok', []]]),
    });

    expect(result).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'missing-capability',
      excluded: [
        { candidate: 'codex', rule: 'capability-unknown', capability: 'browser' },
        { candidate: 'grok', rule: 'missing-capability', capability: 'browser' },
      ],
    });
  });

  it('lets a capable pin win and refuses an incapable pin', () => {
    const input: ConstrainPhaseInput = {
      phase: { id: 'look', kind: 'design', requiredCapabilities: ['browser'] },
      candidates: [lane({ id: 'codex', cli: 'codex' }), lane({ id: 'grok', cli: 'grok' })],
      toolNames: new Map([['codex', []], ['grok', ['ptah_browser_screenshot']]]),
    };
    expect(ids(constrainPhase({ ...input, pin: { executor: 'grok' } }))).toEqual(['grok']);
    expect(constrainPhase({ ...input, pin: { executor: 'codex' } })).toMatchObject({
      status: 'unavailable', exclusionReason: 'pin-unavailable', pinRule: 'missing-capability',
      excluded: [{ candidate: 'codex', rule: 'missing-capability', capability: 'browser' }],
    });
  });

  it('keeps an ordinary phase eligible without reading tool names', () => {
    expect(ids(constrainPhase({
      phase: { id: 'build', kind: 'implement' },
      candidates: [lane({ id: 'codex', cli: 'codex' })],
    }))).toEqual(['codex']);
  });

  it('excludes an at-limit lane with rule at-limit and keeps the other lane', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      candidates: [
        lane({ id: 'codex', cli: 'codex', limitState: 'at-limit' }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
    });

    expect(result.status).toBe('eligible');
    expect(ids(result)).toEqual(['grok']);
    expect(result.excluded).toEqual([{ candidate: 'codex', rule: 'at-limit' }]);
  });

  it('excludes a disabled lane with rule disabled', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      candidates: [
        lane({ id: 'codex', cli: 'codex', disabled: true }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
    });

    expect(ids(result)).toEqual(['grok']);
    expect(result.excluded).toEqual([{ candidate: 'codex', rule: 'disabled' }]);
  });

  it('excludes a not-installed lane with rule not-installed', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      candidates: [
        lane({ id: 'codex', cli: 'codex', installed: false }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
    });

    expect(ids(result)).toEqual(['grok']);
    expect(result.excluded).toEqual([
      { candidate: 'codex', rule: 'not-installed' },
    ]);
  });

  it('reports at-limit when that lane is also disabled and not installed', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      candidates: [
        lane({
          id: 'codex',
          cli: 'codex',
          limitState: 'at-limit',
          disabled: true,
          installed: false,
        }),
      ],
    });

    expect(result.status).toBe('unavailable');
    expect(result.excluded).toEqual([{ candidate: 'codex', rule: 'at-limit' }]);
  });

  it('keeps confirmed-room, near-limit and unknown lanes in input order', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      candidates: [
        lane({ id: 'grok', cli: 'grok', limitState: 'near-limit' }),
        lane({ id: 'codex', cli: 'codex', limitState: 'unknown' }),
        lane({ id: 'copilot', cli: 'copilot', limitState: 'confirmed-room' }),
      ],
    });

    expect(ids(result)).toEqual(['grok', 'codex', 'copilot']);
    expect(result.excluded).toEqual([]);
  });

  it('returns no-eligible-candidate when every lane is at-limit', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      candidates: [
        lane({ id: 'codex', cli: 'codex', limitState: 'at-limit' }),
        lane({ id: 'grok', cli: 'grok', limitState: 'at-limit' }),
      ],
    });

    expect(result).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'no-eligible-candidate',
      pinRule: null,
      needsDisclosedFallback: false,
      excluded: [
        { candidate: 'codex', rule: 'at-limit' },
        { candidate: 'grok', rule: 'at-limit' },
      ],
    });
  });
});

describe('constrainPhase requirement 3.3', () => {
  it('returns reviewer-family when the only spawnable reviewer shares the implementer family', () => {
    const result = constrainPhase(
      reviewOf('codex', [
        lane({ id: 'codex', cli: 'codex', family: 'codex' }),
        lane({ id: 'also-codex', cli: 'copilot', family: 'codex' }),
      ]),
    );

    expect(result).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'reviewer-family',
      pinRule: null,
      needsDisclosedFallback: true,
      excluded: [
        { candidate: 'codex', rule: 'reviewer-family' },
        { candidate: 'also-codex', rule: 'reviewer-family' },
      ],
    });
    expect(result.status).toBe('unavailable');
    if (result.status !== 'unavailable') {
      return;
    }
    expect(
      UnavailableEntrySchema.safeParse({
        phaseId: result.phaseId,
        status: 'unavailable',
        executor: 'unavailable',
        exclusionReason: result.exclusionReason,
        excludedBy: result.excluded,
        pinRule: result.pinRule,
        needsDisclosedFallback: result.needsDisclosedFallback,
        source: 'ranking',
        model: null,
        tier: 'sonnet',
        effort: 'medium',
        provenance: null,
        score: null,
        confidence: null,
        fallbackCause: null,
        reason: 'same family as the implementer',
      }).success,
    ).toBe(true);
  });

  it('keeps a different-family lane and excludes the implementer family with rule reviewer-family', () => {
    const subagent = toSubagentCandidate('code-logic-reviewer');
    const result = constrainPhase(
      reviewOf('claude', [
        lane({ id: 'claude', cli: 'copilot', family: 'claude' }),
        subagent,
        lane({ id: 'grok', cli: 'grok', family: 'grok' }),
      ]),
    );

    expect(ids(result)).toEqual(['grok']);
    expect(result.excluded).toEqual([
      { candidate: 'claude', rule: 'reviewer-family' },
      { candidate: subagent.id, rule: 'reviewer-family' },
    ]);
  });

  it('forbids a Claude subagent reviewer when the covered author is an anthropic-api Ptah CLI agent (R7.7)', () => {
    const subagent = toSubagentCandidate('code-logic-reviewer');
    const result = constrainPhase(
      reviewOf('anthropic-api', [
        subagent,
        lane({ id: 'claude-cli-agent', cli: 'ptah-cli', family: 'claude-cli', ptahCliId: 'cc' }),
        lane({ id: 'grok', cli: 'grok', family: 'grok' }),
      ]),
    );

    expect(ids(result)).toEqual(['grok']);
    expect(result.excluded).toEqual([
      { candidate: subagent.id, rule: 'reviewer-family' },
      { candidate: 'claude-cli-agent', rule: 'reviewer-family' },
    ]);
  });

  it('forbids an anthropic-api Ptah CLI reviewer when the covered author is a Claude subagent (R7.7)', () => {
    const result = constrainPhase(
      reviewOf(SUBAGENT_FAMILY, [
        lane({ id: 'anubis', cli: 'ptah-cli', family: 'anthropic-api', ptahCliId: 'anubis' }),
        lane({ id: 'codex', cli: 'codex', family: 'codex' }),
      ]),
    );

    expect(ids(result)).toEqual(['codex']);
    expect(result.excluded).toEqual([{ candidate: 'anubis', rule: 'reviewer-family' }]);
  });

  it('excludes every earlier author family, including child sessions and subagents', () => {
const child: ChildSessionCandidate = { id: 'child-session', kind: 'child-session', family: SUBAGENT_FAMILY };
    const result = constrainPhase({
      phase: { id: 'review', kind: 'review', reviews: ['implement'] },
      knownExecutors: [
        { phaseId: 'plan', kind: 'plan', family: 'codex' },
        { phaseId: 'previous-review', kind: 'document-review', family: SUBAGENT_FAMILY },
      ],
      candidates: [
        lane({ id: 'codex', cli: 'codex' }),
        toSubagentCandidate('code-logic-reviewer'),
        child,
        lane({ id: 'grok', cli: 'grok' }),
      ],
    });

    expect(ids(result)).toEqual(['grok']);
    expect(result.excluded).toEqual([
      { candidate: 'codex', rule: 'reviewer-family' },
      { candidate: 'subagent:code-logic-reviewer', rule: 'reviewer-family' },
      { candidate: child.id, rule: 'reviewer-family' },
    ]);
  });

  it('forbids every implement phase family when reviews is omitted', () => {
    const result = constrainPhase({
      phase: { id: 'review', kind: 'review' },
      knownExecutors: [
        implementer('codex'),
        implementer('grok', 'implement-b'),
      ],
      candidates: [
        lane({ id: 'codex', cli: 'codex' }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
    });

    expect(result).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'reviewer-family',
      needsDisclosedFallback: true,
    });
  });

  it('excludes the author family on document-review with rule reviewer-family', () => {
    const result = constrainPhase({
      phase: {
        id: 'doc-review',
        kind: 'document-review',
        reviews: ['implement'],
      },
      knownExecutors: [implementer('codex')],
      candidates: [
        lane({ id: 'codex', cli: 'codex' }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
    });

    expect(ids(result)).toEqual(['grok']);
    expect(result.excluded).toEqual([
      { candidate: 'codex', rule: 'reviewer-family' },
    ]);
  });

  it('returns reviewer-family when the other family is at-limit and a same-family lane is spawnable', () => {
    const result = constrainPhase(
      reviewOf('codex', [
        lane({ id: 'codex', cli: 'codex', limitState: 'confirmed-room' }),
        lane({ id: 'grok', cli: 'grok', limitState: 'at-limit' }),
      ]),
    );

    expect(result).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'reviewer-family',
      needsDisclosedFallback: true,
      excluded: [
        { candidate: 'codex', rule: 'reviewer-family' },
        { candidate: 'grok', rule: 'at-limit' },
      ],
    });
  });

  it('discloses the family fallback when the independent candidate lacks required capabilities', () => {
    const result = constrainPhase({
      ...reviewOf('codex', [lane({ id: 'codex', cli: 'codex' }), lane({ id: 'grok', cli: 'grok' })]),
      phase: { id: 'review', kind: 'review', requiredCapabilities: ['browser'] },
      toolNames: new Map([['codex', ['ptah_browser_navigate']], ['grok', []]]),
    });
    expect(result).toMatchObject({
      exclusionReason: 'reviewer-family', needsDisclosedFallback: true,
    });
  });

  it('returns no-eligible-candidate when the same-family reviewer is at-limit', () => {
    const result = constrainPhase(
      reviewOf('codex', [
        lane({ id: 'codex', cli: 'codex', limitState: 'at-limit' }),
      ]),
    );

    expect(result).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'no-eligible-candidate',
      needsDisclosedFallback: false,
      excluded: [{ candidate: 'codex', rule: 'at-limit' }],
    });
  });

  it('does not apply reviewer-family when deferReviewerFamily is set', () => {
    const result = constrainPhase({
      ...reviewOf('codex', [lane({ id: 'codex', cli: 'codex' })]),
      deferReviewerFamily: true,
    });

    expect(ids(result)).toEqual(['codex']);
    expect(result.excluded).toEqual([]);
  });
});

describe('constrainPhase requirement 3.4', () => {
  it('excludes a lane without browser and keeps a capable subagent', () => {
    const subagent = toSubagentCandidate('visual-reviewer');
    const result = constrainPhase({
      phase: { id: 'visual', kind: 'visual-review', requiredCapabilities: ['browser'] },
      candidates: [lane({ id: 'codex', cli: 'codex' }), subagent],
      toolNames: new Map([['codex', []], [subagent.id, ['ptah_browser_navigate']]]),
    });

    expect(result.status).toBe('eligible');
    if (result.status !== 'eligible') {
      return;
    }
    expect(result.eligible.map((candidate) => candidate.kind)).toEqual([
      'subagent',
    ]);
    expect(ids(result)).toEqual([subagent.id]);
    expect(result.excluded).toEqual([
      { candidate: 'codex', rule: 'missing-capability', capability: 'browser' },
    ]);
  });

  it('excludes lanes without browser on design', () => {
    const subagent = toSubagentCandidate('custom-designer');
    const result = constrainPhase({
      phase: { id: 'design', kind: 'design', requiredCapabilities: ['browser'] },
      candidates: [
        lane({ id: 'codex', cli: 'codex' }),
        lane({ id: 'grok', cli: 'grok' }),
        subagent,
      ],
      toolNames: new Map([['codex', []], ['grok', []], [subagent.id, ['ptah_browser_navigate']]]),
    });

    expect(ids(result)).toEqual([subagent.id]);
    expect(result.excluded).toEqual([
      { candidate: 'codex', rule: 'missing-capability', capability: 'browser' },
      { candidate: 'grok', rule: 'missing-capability', capability: 'browser' },
    ]);
  });

  it('returns missing-capability when no candidate has browser', () => {
    const result = constrainPhase({
      phase: { id: 'visual', kind: 'visual-review', requiredCapabilities: ['browser'] },
      candidates: [lane({ id: 'codex', cli: 'codex' })],
    });

    expect(result).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'missing-capability',
      needsDisclosedFallback: false,
      excluded: [{ candidate: 'codex', rule: 'capability-unknown', capability: 'browser' }],
    });
  });
});

describe('constrainPhase requirement 3.5', () => {
  it('rejects a batch-size field on the gate result and on a roster entry', () => {
    const gate = {
      stage: 'gate-0.1' as const,
      roster: [chosen],
      overallSource: 'ranking' as const,
      overallConfidence: null,
      excluded: [],
      reasons: [],
      usage,
    };

    expect(GateResultSchema.safeParse(gate).success).toBe(true);
    expect(GateResultSchema.safeParse({ ...gate, batchSize: 6 }).success).toBe(
      false,
    );
    expect(
      GateResultSchema.safeParse({
        ...gate,
        roster: [{ ...chosen, batchSize: 6 }],
      }).success,
    ).toBe(false);

    const constrained = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      candidates: [lane({ id: 'grok', cli: 'grok' })],
    });
    expect(constrained).not.toHaveProperty('batchSize');
  });
});

describe('constrainPhase requirement 3.6', () => {
  it('returns pin-unavailable with rule at-limit and does not substitute another lane', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      pin: { executor: 'codex' },
      candidates: [
        lane({ id: 'codex', cli: 'codex', limitState: 'at-limit' }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
    });

    expect(result).toEqual({
      phaseId: 'implement',
      status: 'unavailable',
      exclusionReason: 'pin-unavailable',
      excluded: [{ candidate: 'codex', rule: 'at-limit' }],
      pinRule: 'at-limit',
      needsDisclosedFallback: false,
    });
  });

  it('returns pin-unavailable with rule not-listed when the pin names no row', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      pin: { executor: 'missing' },
      candidates: [lane({ id: 'codex', cli: 'codex' })],
    });

    expect(result).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'pin-unavailable',
      pinRule: 'not-listed',
      needsDisclosedFallback: false,
      excluded: [{ candidate: 'missing', rule: 'not-listed' }],
    });
  });

  it('re-ranks independent reviewers when the pin shares an author family', () => {
    const result = constrainPhase({
      ...reviewOf('codex', [
        lane({ id: 'codex', cli: 'codex' }),
        lane({ id: 'grok', cli: 'grok' }),
      ]),
      pin: { executor: 'codex' },
    });

    expect(ids(result)).toEqual(['grok']);
    expect(result).toMatchObject({
      status: 'eligible',
      pinAccepted: false,
      excluded: [{ candidate: 'codex', rule: 'reviewer-family' }],
    });
  });

  it('returns pin-unavailable with missing browser and does not move the pin', () => {
    const subagent = toSubagentCandidate('custom-designer');
    const result = constrainPhase({
      phase: { id: 'design', kind: 'design', requiredCapabilities: ['browser'] },
      pin: { executor: 'codex' },
      candidates: [lane({ id: 'codex', cli: 'codex' }), subagent],
      toolNames: new Map([['codex', []], [subagent.id, ['ptah_browser_navigate']]]),
    });

    expect(result).toEqual({
      phaseId: 'design',
      status: 'unavailable',
      exclusionReason: 'pin-unavailable',
      excluded: [{ candidate: 'codex', rule: 'missing-capability', capability: 'browser' }],
      pinRule: 'missing-capability',
      needsDisclosedFallback: false,
    });
  });

  it('accepts a spawnable pin and does not keep another eligible lane', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      pin: { executor: 'grok' },
      candidates: [
        lane({ id: 'cursor', cli: 'cursor', limitState: 'at-limit' }),
        lane({ id: 'codex', cli: 'codex' }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
    });

    expect(result.status).toBe('eligible');
    if (result.status !== 'eligible') {
      return;
    }
    expect(result.pinAccepted).toBe(true);
    expect(ids(result)).toEqual(['grok']);
    expect(result.excluded).toEqual([
      { candidate: 'cursor', rule: 'at-limit' },
    ]);
  });

  it('resolves a unique cli pin to that lane id', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      pin: { executor: 'ptah-cli' },
      candidates: [
        lane({
          id: 'z-ai-1',
          cli: 'ptah-cli',
          ptahCliId: 'z-ai-1',
          family: 'z-ai',
        }),
      ],
    });

    expect(result.status).toBe('eligible');
    if (result.status !== 'eligible') {
      return;
    }
    expect(result.pinAccepted).toBe(true);
    expect(ids(result)).toEqual(['z-ai-1']);
  });

  it('returns pin-unavailable with rule not-listed when the cli pin is ambiguous', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      pin: { executor: 'ptah-cli' },
      candidates: [
        lane({ id: 'a', cli: 'ptah-cli', ptahCliId: 'a', family: 'z-ai' }),
        lane({ id: 'b', cli: 'ptah-cli', ptahCliId: 'b', family: 'requesty' }),
      ],
    });

    expect(result).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'pin-unavailable',
      pinRule: 'not-listed',
      excluded: [{ candidate: 'ptah-cli', rule: 'not-listed' }],
    });
  });
});

describe('constrainPhase userExclusions', () => {
  it('excludes a user-excluded candidate with its user-rule tag and keeps remaining candidates', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      candidates: [
        lane({ id: 'codex', cli: 'codex' }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
      userExclusions: new Map([['codex', 'user-rule:no-codex']]),
    });

    expect(result.status).toBe('eligible');
    expect(ids(result)).toEqual(['grok']);
    expect(result.excluded).toEqual([
      { candidate: 'codex', rule: 'user-rule:no-codex' },
    ]);
  });

  it('lets a pin beat a user exclusion while keeping user exclusions on non-pinned candidates', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      pin: { executor: 'codex' },
      candidates: [
        lane({ id: 'codex', cli: 'codex' }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
      userExclusions: new Map([
        ['codex', 'user-rule:no-codex'],
        ['grok', 'user-rule:no-grok'],
      ]),
    });

    expect(result).toEqual({
      phaseId: 'implement',
      status: 'eligible',
      eligible: [lane({ id: 'codex', cli: 'codex' })],
      excluded: [{ candidate: 'grok', rule: 'user-rule:no-grok' }],
      pinAccepted: true,
    });
  });

  it('lets at-limit beat both a pin and a user exclusion without duplicating the exclusion', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      pin: { executor: 'codex' },
      candidates: [
        lane({ id: 'codex', cli: 'codex', limitState: 'at-limit' }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
      userExclusions: new Map([['codex', 'user-rule:no-codex']]),
    });

    expect(result).toEqual({
      phaseId: 'implement',
      status: 'unavailable',
      exclusionReason: 'pin-unavailable',
      excluded: [{ candidate: 'codex', rule: 'at-limit' }],
      pinRule: 'at-limit',
      needsDisclosedFallback: false,
    });
  });

  it('uses the existing unavailable path when every candidate is excluded by user rules', () => {
    const result = constrainPhase({
      phase: { id: 'implement', kind: 'implement' },
      candidates: [
        lane({ id: 'codex', cli: 'codex' }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
      userExclusions: new Map([
        ['codex', 'user-rule:block-all'],
        ['grok', 'user-rule:block-all'],
      ]),
    });

    expect(result).toEqual({
      phaseId: 'implement',
      status: 'unavailable',
      exclusionReason: 'no-eligible-candidate',
      excluded: [
        { candidate: 'codex', rule: 'user-rule:block-all' },
        { candidate: 'grok', rule: 'user-rule:block-all' },
      ],
      pinRule: null,
      needsDisclosedFallback: false,
    });
    if (result.status !== 'unavailable') {
      return;
    }
    expect(
      UnavailableEntrySchema.safeParse({
        phaseId: result.phaseId,
        status: 'unavailable',
        executor: 'unavailable',
        exclusionReason: result.exclusionReason,
        excludedBy: result.excluded,
        pinRule: result.pinRule,
        needsDisclosedFallback: result.needsDisclosedFallback,
        source: 'ranking',
        model: null,
        tier: 'sonnet',
        effort: 'medium',
        provenance: null,
        score: null,
        confidence: null,
        fallbackCause: null,
        reason: 'every candidate excluded by user rule',
      }).success,
    ).toBe(true);
  });

  it('keeps the reviewer-family fallback cause when the other family is user-excluded', () => {
    const result = constrainPhase({
      ...reviewOf('codex', [
        lane({ id: 'codex', cli: 'codex', family: 'codex' }),
        lane({ id: 'grok', cli: 'grok', family: 'grok' }),
      ]),
      userExclusions: new Map([
        ['codex', 'user-rule:no-codex'],
        ['grok', 'user-rule:no-grok'],
      ]),
    });

    expect(result).toEqual({
      phaseId: 'review',
      status: 'unavailable',
      exclusionReason: 'reviewer-family',
      excluded: [
        { candidate: 'codex', rule: 'reviewer-family' },
        { candidate: 'grok', rule: 'user-rule:no-grok' },
      ],
      pinRule: null,
      needsDisclosedFallback: true,
    });
  });
});

describe('constrainPhase determinism', () => {
  it('returns the same result for the same input without mutating candidates', () => {
    const candidates = [
      lane({ id: 'codex', cli: 'codex', limitState: 'at-limit' }),
      lane({ id: 'grok', cli: 'grok' }),
    ];
    const input: ConstrainPhaseInput = {
      phase: { id: 'implement', kind: 'implement' },
      candidates,
    };
    const before = candidates.map((candidate) => candidate.id);

    expect(constrainPhase(input)).toEqual(constrainPhase(input));
    expect(candidates.map((candidate) => candidate.id)).toEqual(before);
  });
});

describe('candidate types', () => {
  const baseRow = {
    cli: 'codex',
    installed: true,
    messagingMode: 'none',
  } satisfies CliDetectionResult;

  it('uses cli as the id and unknown when the limit map is null or misses the key', () => {
    expect(toLaneCandidate(baseRow, null)).toMatchObject({
      id: 'codex',
      family: 'codex',
      limitState: 'unknown',
      disabled: false,
    });
    expect(toLaneCandidate(baseRow, new Map()).limitState).toBe('unknown');
  });

  it('uses ptahCliId, the listed family, and the limit stored under that id', () => {
    const listed = toLaneCandidate(
      {
        cli: 'ptah-cli',
        ptahCliId: 'a1',
        providerId: 'z-ai',
        family: 'custom',
        installed: false,
        disabled: true,
        preferredRank: 0,
        messagingMode: 'none',
      },
      null,
    );
    expect(listed).toMatchObject({
      id: 'a1',
      ptahCliId: 'a1',
      family: 'custom',
      installed: false,
      disabled: true,
      limitState: 'unknown',
      preferredRank: 0,
    });

    const computed = toLaneCandidate(
      {
        cli: 'ptah-cli',
        ptahCliId: 'a1',
        providerId: 'z-ai',
        installed: true,
        messagingMode: 'none',
      },
      new Map([['a1', 'confirmed-room']]),
    );
    expect(computed.family).toBe('z-ai');
    expect(computed.limitState).toBe('confirmed-room');
  });

  it('builds a subagent candidate in the subagent family and rejects a blank role', () => {
    expect(toSubagentCandidate('backend-developer')).toEqual({
      kind: 'subagent',
      id: 'subagent:backend-developer',
      role: 'backend-developer',
      family: SUBAGENT_FAMILY,
    });
    expect(() => toSubagentCandidate('  ')).toThrow(/non-empty/);
  });
});

const UNHEALTHY_FACTS = {
  ...defaultLaneFacts('confirmed-room'),
  health: { state: 'unhealthy' as const, cause: 'crash' as const, failures: 3, until: 1 },
};

describe('constrainPhase unhealthy lane (TASK_2026_2430)', () => {
  const phase = { id: 'implement', kind: 'implement' } as const;

  it('excludes an unhealthy lane with rule unhealthy and keeps the healthy one', () => {
    const result = constrainPhase({
      phase,
      candidates: [
        lane({ id: 'codex', cli: 'codex', facts: UNHEALTHY_FACTS }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
    });
    expect(ids(result)).toEqual(['grok']);
    expect(result.excluded).toEqual([{ candidate: 'codex', rule: 'unhealthy' }]);
  });

  it('keeps the lane when its health is healthy (breaker off never writes unhealthy)', () => {
    const result = constrainPhase({ phase, candidates: [lane({ id: 'codex', cli: 'codex' })] });
    expect(ids(result)).toEqual(['codex']);
  });

  it('refuses a pin on an unhealthy lane with pinRule unhealthy', () => {
    const result = constrainPhase({
      phase,
      candidates: [
        lane({ id: 'codex', cli: 'codex', facts: UNHEALTHY_FACTS }),
        lane({ id: 'grok', cli: 'grok' }),
      ],
      pin: { executor: 'codex' },
    });
    expect(result).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'pin-unavailable',
      pinRule: 'unhealthy',
    });
  });

  it('reports at-limit before unhealthy', () => {
    const result = constrainPhase({
      phase,
      candidates: [lane({ id: 'codex', cli: 'codex', limitState: 'at-limit', facts: UNHEALTHY_FACTS })],
    });
    expect(result.excluded).toEqual([{ candidate: 'codex', rule: 'at-limit' }]);
  });
});

describe('constrainPhase visual-review reviewer family (TASK_2026_2430)', () => {
  const visual = (candidates: readonly RoutingCandidate[]): ConstrainPhaseInput => ({
    phase: { id: 'visual', kind: 'visual-review', reviews: ['implement'] },
    candidates,
    knownExecutors: [implementer('claude')],
  });

  it('excludes the author family and keeps an independent lane', () => {
    const result = constrainPhase(visual([
      lane({ id: 'claude-lane', cli: 'claude', family: 'claude' }),
      lane({ id: 'codex', cli: 'codex' }),
    ]));
    expect(ids(result)).toEqual(['codex']);
    expect(result.excluded).toEqual([{ candidate: 'claude-lane', rule: 'reviewer-family' }]);
  });

  it('needs a disclosed fallback when only the author family remains', () => {
    const result = constrainPhase(visual([lane({ id: 'claude-lane', cli: 'claude', family: 'claude' })]));
    expect(result).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'reviewer-family',
      needsDisclosedFallback: true,
    });
  });

  it('defers the family rule when deferReviewerFamily is set', () => {
    const result = constrainPhase({
      ...visual([lane({ id: 'claude-lane', cli: 'claude', family: 'claude' })]),
      deferReviewerFamily: true,
    });
    expect(ids(result)).toEqual(['claude-lane']);
  });
});

describe('toLaneCandidate facts', () => {
  const row = { cli: 'codex', installed: true, messagingMode: 'none' } as const;

  it('builds default healthy facts without evidence', () => {
    const candidate = toLaneCandidate(row, null);
    expect(candidate.facts).toEqual({
      limitState: 'unknown', billing: 'unknown', health: { state: 'healthy', failures: 0 },
    });
  });

  it('carries billing, window burn and spend from the evidence and never health', () => {
    const now = 1_000_000_000_000;
    const candidate = toLaneCandidate(
      row,
      new Map([['codex', 'near-limit']]),
      new Map([['codex', {
        state: 'near-limit', lookup: 'ok', status: 'available', readAt: now,
        billing: 'subscription',
        window: { name: 'weekly', usedPct: 80, resetsAt: now + 7 * 24 * 60 * 60_000 * 0.5, kind: 'weekly' },
      }]]),
      now,
    );
    expect(candidate.facts.billing).toBe('subscription');
    expect(candidate.facts.burn?.pressure).toBe('high');
    expect(candidate.facts.health).toEqual({ state: 'healthy', failures: 0 });
  });
});
