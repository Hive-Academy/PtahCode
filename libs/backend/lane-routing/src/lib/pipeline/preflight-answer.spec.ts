import { DEPTHS } from '../contracts/route-decide-args.schema';
import type { ModelRequestOutcome } from './model-refine';
import {
  emptyTally,
  isProposalLabel,
  noteUsage,
  preflightQuestions,
  readPreflight,
  usageOf,
} from './preflight-answer';
import { compilePreflightReasons } from '../reasons/compile-reasons';
import { CONFIDENCE_THRESHOLD } from '../routing-constants';
import { TASK_TYPES } from '@ptah-extension/shared';

function outcomeOf(overrides: Partial<ModelRequestOutcome> = {}): ModelRequestOutcome {
  return {
    sent: true, succeeded: true, requestCause: null, notFoundDetail: null,
    answers: new Map(), offered: new Map(), inputTokens: 10, outputTokens: 4, outcomeFigures: 0,
    ...overrides,
  };
}

describe('decoded pre-flight proposal (R18.2, R18.3)', () => {
  it('decodes a low-confidence label and names the fallback in the reasons', () => {
    const read = readPreflight({ kind: 'unset' }, outcomeOf({
      answers: new Map([
        ['task_type', { choice: 'o1', cause: 'low-confidence', confidence: 0.2, proposal: { option: 'o1', confidence: 0.2 } }],
        ['depth', { choice: 'o2', cause: null, confidence: 0.9, proposal: null }],
      ]),
    }));
    expect(read.taskType.answer).toEqual({
      value: null,
      source: 'skill-table',
      confidence: null,
      fallbackCause: 'low-confidence',
      modelProposal: { option: 'o1', value: 'FEATURE', confidence: 0.2, threshold: CONFIDENCE_THRESHOLD },
    });
    expect(read.depth.answer.modelProposal).toBeNull();
    const reasons = compilePreflightReasons({
      answers: [read.taskType.facts, read.depth.facts],
      missingInputs: [],
    });
    expect(reasons).toContain(
      `taskType fell back to skill table: low-confidence, proposal FEATURE at 0.2 below ${CONFIDENCE_THRESHOLD}`,
    );
  });

  it('keeps an out-of-range label undecoded', () => {
    const read = readPreflight({ kind: 'unset' }, outcomeOf({
      answers: new Map([
        ['depth', { choice: 'o9', cause: 'low-confidence', confidence: 0.1, proposal: { option: 'o9', confidence: 0.1 } }],
      ]),
    }));
    expect(read.depth.answer.modelProposal).toMatchObject({ value: null, threshold: CONFIDENCE_THRESHOLD });
  });

  it('tells a persisted label from a decoded value', () => {
    expect(['o1', 'o8', 'o12'].every(isProposalLabel)).toBe(true);
    expect(['o0', 'O1', 'o', 'Full', 'codex/gpt-5'].some(isProposalLabel)).toBe(false);
    expect(TASK_TYPES.some(isProposalLabel)).toBe(false);
    expect(DEPTHS.some(isProposalLabel)).toBe(false);
  });
});

describe('usage tally (R19)', () => {
  it('flags an unreported count from a sent request', () => {
    const tally = emptyTally();
    noteUsage(tally, outcomeOf({ outputTokens: null, usageUnreported: true }));
    expect(tally.unreported).toBe(true);
    expect(usageOf(tally)).toMatchObject({ requests: 1, outputTokens: null });
  });

  it('keeps the flag once set and counts real usage otherwise', () => {
    const tally = emptyTally();
    noteUsage(tally, outcomeOf());
    expect(tally.unreported).toBe(false);
    expect(usageOf(tally)).toMatchObject({ requests: 1, inputTokens: 10, outputTokens: 4 });
    noteUsage(tally, outcomeOf({ outputTokens: null, usageUnreported: true }));
    noteUsage(tally, outcomeOf());
    expect(tally.unreported).toBe(true);
  });

  it('sets no flag when no request was sent (R19.1a)', () => {
    const tally = emptyTally();
    noteUsage(tally, null);
    noteUsage(tally, outcomeOf({ sent: false, succeeded: false, requestCause: 'deadline', usageUnreported: true }));
    expect(tally.unreported).toBe(false);
    expect(usageOf(tally).requests).toBe(0);
  });
});

const DESCRIPTIONS = [
  'Full: the goal or scope is vague or open-ended; requirements must be gathered and the solution designed before any code',
  'Partial: a known bug or a clearly specified change touching several files or components; plan it, implement it, review it',
  'Minimal: a tiny, mechanical edit in one place (rename, typo, one-line fix) that one developer can finish directly',
] as const;

describe('preflight depth criteria', () => {
  it('sends the variant D text in DEPTHS order and leaves task type unchanged', () => {
    const [taskType, depth] = preflightQuestions();
    expect(depth).toEqual({
      key: 'depth',
      instructions: 'Choose how much workflow this request needs before code is written.',
      criteria: { o1: DESCRIPTIONS[0], o2: DESCRIPTIONS[1], o3: DESCRIPTIONS[2] },
    });
    expect(DEPTHS).toEqual(['Full', 'Partial', 'Minimal']);
    expect(taskType).toEqual({
      key: 'task_type',
      instructions: 'Choose the task type.',
      criteria: {
        o1: 'FEATURE', o2: 'BUGFIX', o3: 'REFACTORING', o4: 'DOCUMENTATION',
        o5: 'RESEARCH', o6: 'DEVOPS', o7: 'SAAS_INIT', o8: 'CREATIVE',
      },
    });
  });

  it.each([
    ['o1', 'Full'], ['o2', 'Partial'], ['o3', 'Minimal'],
  ] as const)('maps %s back to %s', (choice, value) => {
    const outcome: ModelRequestOutcome = {
      sent: true, succeeded: true, requestCause: null, notFoundDetail: null,
      answers: new Map([['depth', { choice, cause: null, confidence: 0.9, proposal: null }]]),
      offered: new Map(), inputTokens: null, outputTokens: null, outcomeFigures: 0,
    };
    expect(readPreflight({ kind: 'unset' }, outcome).depth.answer).toMatchObject({
      value, source: 'model', confidence: 0.9,
    });
  });
});
