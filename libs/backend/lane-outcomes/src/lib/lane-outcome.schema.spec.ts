import {
  OutcomeDecisionSnapshotSchema,
  OutcomeReportArgsSchema,
  LaneOutcomeRowSchema,
} from './lane-outcome.schema';
import { outcomeRow } from './store/store.test-support';
import {
  MACHINE_CAPABILITIES,
  LANE_LIMIT_WINDOW_KINDS,
  OUTCOME_TASK_KIND_SOURCES,
} from '@ptah-extension/shared';

describe('outcome schemas', () => {
  it('keeps raw JSON separate and degrades invalid facts independently', () => {
    expect(LaneOutcomeRowSchema.parse({
      ...outcomeRow('legacy'), decisionSnapshotJson: '{', firstCiResult: 'pending',
      firstCiStartedAt: 0, firstCiCompletedAt: 1.5, firstCiContradictedAt: -1,
      userVerifiedPin: 2, unclaimedShare: 1.1, rework: false,
    })).toMatchObject({
      decisionSnapshotJson: '{', machineCapabilitiesJson: null, skillsDeliveredJson: null,
      firstCiResult: null, firstCiStartedAt: null, firstCiCompletedAt: null,
      firstCiContradictedAt: null, userVerifiedPin: null, unclaimedShare: null, rework: false,
    });
  });

  it('accepts a narrow decision trace and rejects labels, prose and missing winners', () => {
    const candidate = {
      lane: 'lane', model: 'model', effort: 'high', contextTokens: 8000,
      machineCapabilities: [MACHINE_CAPABILITIES[0]], limitState: 'available',
      usedPct: 25, hoursToReset: 1.5, billing: 'plan', score: 0.8,
    };
    const trace = { decidedAt: 100, chosenIndex: 0, candidates: [candidate] };
    expect(OutcomeDecisionSnapshotSchema.parse(trace)).toEqual(trace);
    for (const extra of [{ displayName: 'label' }, { reason: 'reason' }, { lane: 'free text' }]) {
      expect(OutcomeDecisionSnapshotSchema.safeParse({
        ...trace, candidates: [{ ...candidate, ...extra }],
      }).success).toBe(false);
    }
    expect(OutcomeDecisionSnapshotSchema.safeParse({ ...trace, chosenIndex: 1 }).success).toBe(false);
    expect(OutcomeDecisionSnapshotSchema.safeParse({ ...trace, explanation: 'why' }).success).toBe(false);
  });

  it('accepts a supported bracketed model id', () => {
    const candidate = {
      lane: 'lane', model: 'claude-opus-5[1m]', effort: null, contextTokens: null,
      machineCapabilities: null, limitState: null,
      usedPct: null, hoursToReset: null, billing: null,
    };
    const trace = { decidedAt: 100, chosenIndex: 0, candidates: [candidate] };
    expect(OutcomeDecisionSnapshotSchema.safeParse(trace).success).toBe(true);
  });

  it('accepts only exact report targets and bounded paths', () => {
    expect(
      OutcomeReportArgsSchema.safeParse({
        kind: 'deliverables',
        target: { runId: 'subagent:a' },
        paths: ['src/a.ts'],
      }).success,
    ).toBe(true);
    expect(
      OutcomeReportArgsSchema.safeParse({
        kind: 'review',
        target: { agentId: 'a' },
        verdict: 'revise',
      }).success,
    ).toBe(true);
    expect(
      OutcomeReportArgsSchema.safeParse({
        kind: 'review',
        target: { subagent: 'a' },
        verdict: 'revise',
      }).success,
    ).toBe(false);
    expect(
      OutcomeReportArgsSchema.safeParse({
        kind: 'deliverables',
        target: { runId: 'a' },
        paths: Array(21).fill('a'),
      }).success,
    ).toBe(false);
  });

  it('rejects invalid persistent rows', () => {
    expect(LaneOutcomeRowSchema.safeParse(outcomeRow('r')).success).toBe(true);
    expect(
      LaneOutcomeRowSchema.safeParse({ ...outcomeRow('r'), model: '' }).success,
    ).toBe(false);
    expect(
      LaneOutcomeRowSchema.safeParse({ ...outcomeRow('r'), inputTokens: -1 })
        .success,
    ).toBe(false);
  });

  it.each(OUTCOME_TASK_KIND_SOURCES)('round-trips %s provenance', (source) => {
    const parsed = LaneOutcomeRowSchema.parse({
      ...outcomeRow('source-row'),
      taskKindSource: source,
    });
    expect(parsed.taskKindSource).toBe(source);
  });

  it('decodes null and missing provenance on legacy rows', () => {
    expect(
      LaneOutcomeRowSchema.parse({
        ...outcomeRow('legacy-null'),
        taskKind: null,
        taskKindSource: null,
      }).taskKindSource,
    ).toBeNull();
    const { taskKindSource: _omitted, ...legacy } = outcomeRow('legacy-missing');
    expect(LaneOutcomeRowSchema.parse(legacy).taskKindSource).toBeNull();
    expect(
      LaneOutcomeRowSchema.safeParse({
        ...outcomeRow('invalid-source'),
        taskKindSource: 'guessed',
      }).success,
    ).toBe(false);
  });

  it.each(LANE_LIMIT_WINDOW_KINDS)('round-trips the %s limit window kind', (kind) => {
    const parsed = LaneOutcomeRowSchema.parse({
      ...outcomeRow('limit-row'),
      limitWindowKind: kind,
      limitResetAt: 1_800_000_000_000,
    });
    expect(parsed).toMatchObject({ limitWindowKind: kind, limitResetAt: 1_800_000_000_000 });
  });

  it('decodes missing limit fields as null', () => {
    expect(LaneOutcomeRowSchema.parse(outcomeRow('legacy-limit'))).toMatchObject({
      limitWindowKind: null,
      limitResetAt: null,
    });
  });

  it.each([
    ['an unknown kind', { limitWindowKind: 'fortnightly' }],
    ['a non-string kind', { limitWindowKind: 5 }],
    ['a negative reset', { limitResetAt: -1 }],
    ['a zero reset', { limitResetAt: 0 }],
    ['a fractional reset', { limitResetAt: 1.5 }],
    ['an infinite reset', { limitResetAt: Number.POSITIVE_INFINITY }],
    ['a string reset', { limitResetAt: '1800000000000' }],
  ])('coerces %s to null without rejecting the row', (_label, corrupt) => {
    const result = LaneOutcomeRowSchema.safeParse({ ...outcomeRow('corrupt-limit'), ...corrupt });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ limitWindowKind: null, limitResetAt: null });
  });

  it('accepts a bounded reviewer run only on review reports', () => {
    const review = {
      kind: 'review',
      target: { runId: 'reviewed' },
      verdict: 'approved',
    } as const;
    expect(OutcomeReportArgsSchema.parse({ ...review, reviewerRunId: 'r' }))
      .toMatchObject({ reviewerRunId: 'r' });
    expect(
      OutcomeReportArgsSchema.parse({
        ...review,
        reviewerRunId: 'r'.repeat(200),
      }),
    ).toMatchObject({ reviewerRunId: 'r'.repeat(200) });
    for (const reviewerRunId of ['', 'r'.repeat(201)]) {
      expect(
        OutcomeReportArgsSchema.safeParse({ ...review, reviewerRunId }).success,
      ).toBe(false);
    }
    expect(
      OutcomeReportArgsSchema.safeParse({
        kind: 'deliverables',
        target: { runId: 'reviewed' },
        paths: [],
        reviewerRunId: 'reviewer',
      }).success,
    ).toBe(false);
  });
});
