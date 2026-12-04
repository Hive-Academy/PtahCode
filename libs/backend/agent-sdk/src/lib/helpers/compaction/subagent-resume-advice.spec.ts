import { adviseSubagentResume, buildBudgetResumeRefusal } from './subagent-resume-advice';

describe('buildBudgetResumeRefusal', () => {
  const state = { contextTokens: 849, handoffTokens: 1000, warningRatio: 0.85, stopped: false, stopState: 'none' as const };
  it('allows unknown and below-limit usage', () => {
    expect(buildBudgetResumeRefusal(state)).toBeNull();
    expect(buildBudgetResumeRefusal({ ...state, contextTokens: null })).toBeNull();
  });

  it('refuses an explicit stop even without usage', () => {
    expect(buildBudgetResumeRefusal({ ...state, contextTokens: null, stopped: true, stopState: 'stopped' }))
      .toBe('Ptah stopped this agent. Start a new agent with a short brief from the available context.');
  });

  it.each(['stopped', 'failed'] as const)('refuses an SDK %s outcome', (sdkOutcome) => {
    expect(buildBudgetResumeRefusal({ ...state, sdkOutcome }, 'agent-1'))
      .toContain(`The SDK reports that agent-1 ${sdkOutcome}.`);
  });

  it('allows a settled advisory handoff and still refuses an explicit stop', () => {
    const settled = {
      ...state, contextTokens: 900, stopped: true, running: false,
      lifecycle: 'settled' as const, recordPath: 'handoff.md',
    };
    expect(buildBudgetResumeRefusal(settled, 'agent-1')).toBeNull();
    expect(buildBudgetResumeRefusal({ ...settled, stopState: 'stopped' }, 'agent-1'))
      .toBe('Ptah stopped this agent (handoff record: handoff.md). Start a new agent with a short brief from the handoff record.');
  });

  it('allows new work even with a legacy budget pause state', () => {
    const paused = {
      ...state, running: true, lifecycle: 'paused' as const, contextTokens: 1200,
      pauseNotice: { actor: 'ptah-budget', action: 'paused', reason: 'telemetry-unavailable', nextStep: 'review-live-agent' } as const,
    };
    expect(buildBudgetResumeRefusal(paused, 'agent-2')).toBeNull();
    expect(buildBudgetResumeRefusal({ ...paused, pauseNotice: undefined }, 'agent-2')).toBeNull();
  });

  it('permits steering a running agent that was only asked for a handoff admission phase', () => {
    expect(buildBudgetResumeRefusal({ ...state, running: true, lifecycle: 'asked', warned: true, contextTokens: 900 })).toBeNull();
  });
  it('reports a handoff in progress while it is being finalized', () => {
    expect(buildBudgetResumeRefusal({ ...state, stopped: true, lifecycle: 'finalizing', stopState: 'pending' }))
      .toContain('is returning its handoff');
  });

  it('allows resuming a warned idle subagent with low context usage', () => {
    expect(buildBudgetResumeRefusal({ ...state, running: false, warned: true, warningRatio: 0.7, contextTokens: 100 }))
      .toBeNull();
  });

  it('allows steering or resuming a subagent past the context warning ratio', () => {
    expect(buildBudgetResumeRefusal({ ...state, contextTokens: 900, running: true })).toBeNull();
    expect(buildBudgetResumeRefusal({ ...state, contextTokens: 900, running: false })).toBeNull();
  });
});

describe('adviseSubagentResume', () => {
  const base = {
    stopped: false,
    cacheState: 'warm' as const,
    handoffTokens: 1000,
    budgetReached: false,
  };

  it.each([
    [849, 'resume'],
    [850, 'resume'],
    [1000, 'resume'],
    [undefined, 'resume'],
  ] as const)('with %s context tokens returns %s', (contextTokens, expected) => {
    expect(adviseSubagentResume({ ...base, contextTokens })).toBe(expected);
  });

  it('refuses a stopped agent even without usage', () => {
    expect(adviseSubagentResume({ ...base, stopped: true, contextTokens: undefined })).toBe('fresh');
  });

  it('resumes a warm subagent after reaching its budget', () => {
    expect(adviseSubagentResume({ ...base, budgetReached: true, contextTokens: 100 })).toBe('resume');
  });

  it('still recommends a fresh agent when the cache is cold', () => {
    expect(adviseSubagentResume({ ...base, budgetReached: true, cacheState: 'cold', contextTokens: 100 })).toBe('fresh');
  });
});
