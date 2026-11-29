import { classifyByRules, type RuleClassification, type RuleMentionCounts } from './rule-classifier';

/** The context request of TASK_2026_2354_d7a8 (task title plus the user request in context.md). */
const CONTEXT_REQUEST =
  'Make host lane routing automatic and data-backed. The main agent must use the decision matrix, ' +
  'the installed CLI lanes and the provider resources automatically, from the user message, with no ' +
  '`/orchestrate` command and no skill. Today ptah_agent_spawn calls carry no route, and the routing ' +
  'reminder is dropped when the decision model is cold. Do not start a local model load.';

type Expected = Pick<RuleClassification, 'engineering' | 'taskType' | 'depth'>;

const FIXTURES: ReadonlyArray<readonly [number, string, RuleMentionCounts | undefined, Expected]> = [
  [1, CONTEXT_REQUEST, undefined, { engineering: 'yes', taskType: 'FEATURE', depth: 'Full' }],
  [2, 'hi there!', undefined, { engineering: 'no', taskType: null, depth: null }],
  [3, 'thanks, that works', undefined, { engineering: 'no', taskType: null, depth: null }],
  [4, 'What is the difference between a mutex and a semaphore?', undefined, { engineering: 'no', taskType: null, depth: null }],
  [5, 'Scaffold workspace for a new SaaS with multi-tenant billing and add auth', undefined, { engineering: 'yes', taskType: 'SAAS_INIT', depth: 'Full' }],
  [6, 'Fix the Docker deploy pipeline that fails on arm64', undefined, { engineering: 'yes', taskType: 'DEVOPS', depth: 'Partial' }],
  [7, 'Build a landing page for the marketing site', undefined, { engineering: 'yes', taskType: 'CREATIVE', depth: 'Full' }],
  [8, 'Add a retry option to the session export', undefined, { engineering: 'yes', taskType: 'FEATURE', depth: 'Full' }],
  [
    9,
    'Fix the null error in libs/backend/lane-routing/src/lib/scope/scope-check.service.ts',
    undefined,
    { engineering: 'yes', taskType: 'BUGFIX', depth: 'Minimal' },
  ],
  [
    10,
    'Refactor routing-reminder.format.ts, routing-reminder.format.spec.ts and host-routing.coordinator.ts',
    undefined,
    { engineering: 'yes', taskType: 'REFACTORING', depth: 'Partial' },
  ],
  [11, 'Fix the crash in a.ts b.ts c.ts d.ts e.ts', undefined, { engineering: 'yes', taskType: 'BUGFIX', depth: 'Full' }],
  [12, 'Optimize startup in apps/ptah-electron and libs/backend/agent-sdk', undefined, { engineering: 'yes', taskType: 'REFACTORING', depth: 'Full' }],
  [13, 'Update the readme guide for the CLI lanes', undefined, { engineering: 'yes', taskType: 'DOCUMENTATION', depth: 'Partial' }],
  [14, 'Investigate why lane spawns are slow', undefined, { engineering: 'yes', taskType: 'RESEARCH', depth: 'Partial' }],
  [15, 'Please address the prefix handling in the host config', undefined, { engineering: 'yes', taskType: 'FEATURE', depth: 'Full' }],
  [16, 'Rename the helper', { files: 1 }, { engineering: 'yes', taskType: 'FEATURE', depth: 'Minimal' }],
];

describe('classifyByRules', () => {
  it.each(FIXTURES)('fixture %i: %s', (_index, text, counts, expected) => {
    const result = classifyByRules(text, counts);
    expect({ engineering: result.engineering, taskType: result.taskType, depth: result.depth }).toEqual(expected);
    expect(result.source).toBe('rules');
  });

  it('lets the higher row win when two rows match', () => {
    expect(classifyByRules('Fix the Docker deploy pipeline')).toMatchObject({ taskType: 'DEVOPS', matchedKeyword: 'pipeline' });
    expect(classifyByRules('Add a guide and fix the bug')).toMatchObject({ taskType: 'FEATURE', matchedKeyword: 'add' });
    expect(classifyByRules('Document and refactor the parser')).toMatchObject({ taskType: 'REFACTORING', matchedKeyword: 'refactor' });
  });

  it('matches whole words only', () => {
    expect(classifyByRules('Please address the prefix handling in the host config').matchedKeyword).toBeNull();
    expect(classifyByRules('rebuilding everything').engineering).toBe('no');
  });

  it.each(['', '   ', '\n\t'])('classifies empty input %j as non-engineering', (text) => {
    expect(classifyByRules(text)).toEqual({ engineering: 'no', taskType: null, depth: null, matchedKeyword: null, source: 'rules' });
  });

  it.each([
    ['Fix the Docker deploy pipeline that fails on arm64', 'FIX THE DOCKER DEPLOY PIPELINE THAT FAILS ON ARM64!!!'],
    ['Update the readme guide for the CLI lanes', 'update, the README; guide for the cli lanes.'],
    ['Fix the crash in a.ts b.ts c.ts d.ts e.ts', 'fix the CRASH in A.TS, B.TS, C.TS, D.TS, E.TS.'],
    ['Please address the prefix handling in the host config', 'PLEASE address the prefix handling in the HOST config...'],
    [CONTEXT_REQUEST, CONTEXT_REQUEST.toUpperCase()],
    ['hi there!', 'HI THERE.'],
  ])('ignores casing and punctuation: %s', (original, variant) => {
    expect(classifyByRules(variant)).toEqual(classifyByRules(original));
  });

  it('prefers supplied counts over derived counts and ignores invalid ones', () => {
    expect(classifyByRules('Fix the crash in a.ts b.ts c.ts d.ts e.ts', { files: 1 }).depth).toBe('Minimal');
    expect(classifyByRules('Add a retry option', { libraries: 2 }).depth).toBe('Full');
    expect(classifyByRules('Fix the crash in a.ts', { files: null }).depth).toBe('Minimal');
    expect(classifyByRules('Fix the crash in a.ts', { files: Number.NaN }).depth).toBe('Minimal');
  });

  it('keeps a matched row engineering even in question form', () => {
    expect(classifyByRules('How do I fix this bug?')).toMatchObject({ engineering: 'yes', taskType: 'BUGFIX', depth: 'Minimal' });
  });

  it('is deterministic for repeated calls', () => {
    expect(classifyByRules(CONTEXT_REQUEST)).toEqual(classifyByRules(CONTEXT_REQUEST));
  });
});
