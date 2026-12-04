import {
  formatAgentActionNotice,
  formatAgentActionReason,
  formatBudgetAskReadOnly,
  formatBudgetAskWritable,
  formatBudgetCeilingDeny,
  formatBudgetPauseNotice,
  formatBudgetReadOnlyCeilingDeny,
  formatActivityOverdue,
  formatSessionOverdue,
  formatBudgetAskNotice,
  formatChildPauseNotice,
  formatChildRuntimeAsk,
  formatExplicitUserStopContext,
  formatProviderHang,
  formatProviderInputClosed,
  formatWatchdogFinalFailure,
  formatWatchdogNoSafeRetry,
  formatWatchdogRetry,
  formatHandoffNormalReturn,
  formatHandoffNotesDelay,
  formatHandoffRecordFailure,
  formatLaneToolGateUnavailable,
  formatPermissionExpired,
  formatPermissionTeardown,
  formatUnattachedLaneIdentity,
  type AgentActionNotice,
  type AgentActionReason,
} from './agent-action.types';

const notice = (reason: AgentActionReason, extra: Partial<AgentActionNotice> = {}): AgentActionNotice => ({
  actor: 'ptah-budget',
  action: 'asked-handoff',
  reason,
  nextStep: 'write-notes-and-return',
  ...extra,
});

describe('formatAgentActionReason', () => {
  it.each([
    [notice('context-budget', { measured: 127_500, limit: 150_000, unit: 'tokens' }), 'context reached 127500 of 150000 tokens'],
    [notice('weighted-budget', { measured: 5, limit: 10, unit: 'tokens' }), 'weighted lifetime usage reached 5 of 10 tokens'],
    [notice('raw-budget', { measured: 5, limit: 10, unit: 'tokens' }), 'raw lifetime usage reached 5 of 10 tokens'],
    [notice('duration', { measured: 5_400_000, unit: 'milliseconds' }), 'runtime reached 90 minutes'],
    [notice('runtime-cap', { measured: 7_200_000, unit: 'milliseconds' }), 'runtime reached 120 minutes'],
    [notice('telemetry-unavailable', { measured: 3, unit: 'turns' }), 'usage telemetry was unavailable for 3 consecutive turns'],
    [notice('repeat-call', { measured: 20, unit: 'calls' }), 'the same tool call repeated 20 times in one turn'],
    [notice('lane-inactive', { measured: 3_600_000, unit: 'milliseconds' }), 'the lane produced no output for 60 minutes'],
    [notice('lane-inactive'), 'the configured lane output wait expired'],
    [notice('succession-limit'), 'the succession allowance is exhausted'],
    [notice('successor-start-failed'), 'the successor could not start'],
  ])('renders the planned fragment %#', (input, expected) => {
    expect(formatAgentActionReason(input)).toBe(expected);
  });

  it('falls back to a number-free fragment when the measurement is missing or not finite', () => {
    expect(formatAgentActionReason(notice('context-budget'))).toBe('context reached its token limit');
    expect(formatAgentActionReason(notice('weighted-budget', { measured: Number.NaN }))).toBe('weighted lifetime usage reached its token limit');
    expect(formatAgentActionReason(notice('raw-budget', { measured: 7 }))).toBe('raw lifetime usage reached 7 tokens');
    expect(formatAgentActionReason(notice('duration'))).toBe('runtime reached its limit');
    expect(formatAgentActionReason(notice('telemetry-unavailable'))).toBe('usage telemetry was unavailable');
  });

  it('has a fragment for every reason', () => {
    const reasons: AgentActionReason[] = [
      'context-budget', 'weighted-budget', 'raw-budget', 'duration', 'telemetry-unavailable', 'notes-overdue',
      'handoff-record-unavailable', 'runtime-cap', 'succession-limit', 'successor-start-failed', 'session-budget',
      'handoff-complete', 'repeat-call', 'lane-inactive', 'tool-gate-unavailable', 'provider-no-response',
      'provider-input-closed', 'compaction-overdue', 'permission-cancelled', 'permission-timeout',
      'identity-unavailable', 'user-stop', 'host-shutdown',
    ];
    for (const reason of reasons) expect(formatAgentActionReason(notice(reason)).length).toBeGreaterThan(0);
  });
});

describe('message builders', () => {
  const context = notice('context-budget', { measured: 128_000, limit: 150_000, unit: 'tokens' });
  const because = 'context reached 128000 of 150000 tokens';

  it('formats the exact budget ask texts', () => {
    expect(formatBudgetAskWritable(context, '.ptah/notes/a.md')).toBe(
      `Ptah budget monitor advisory: ${because}. This is advice, not a stop. Do not stop mid-task. Finish your current task or milestone and its deliverables. Return only at that boundary. If work remains after it, write progress and remaining work to .ptah/notes/a.md before you return.`,
    );
    expect(formatBudgetAskReadOnly(context)).toBe(
      `Ptah budget monitor advisory: ${because}. This is advice, not a stop. Do not stop mid-task. Finish your current task or milestone. Return only at that boundary, with your findings and any remaining work in your final report.`,
    );
  });

  it('formats the exact ceiling deny and pause texts', () => {
    expect(formatBudgetCeilingDeny(context)).toBe(
      `Ptah budget monitor paused new work tools because ${because}. Use only the permitted handoff tools, then return normally.`,
    );
    expect(formatBudgetReadOnlyCeilingDeny(context)).toBe(
      `Ptah budget monitor paused new work tools because ${because}. You may use your permitted Read, Grep, and Glob tools and return your findings in your final report.`,
    );
    expect(formatBudgetPauseNotice(context, 'agent-1')).toBe(
      `Ptah budget monitor paused new work for agent-1 because ${because}. The execution remains live. Review its progress and decide how it should continue.`,
    );
  });

  it('formats the exact notes delay, return and record failure texts', () => {
    expect(formatHandoffNotesDelay('agent-1')).toBe(
      'Ptah budget monitor is still waiting for agent-1 to return its handoff after 10 minutes. The execution remains live. Review its progress.',
    );
    expect(formatHandoffNormalReturn('agent-1', 'the handoff record')).toBe(
      'agent-1 returned normally after a Ptah budget monitor handoff request. Continue from the handoff record.',
    );
    expect(formatHandoffRecordFailure('agent-1')).toBe(
      'Ptah could not save the handoff record for agent-1. Continue from its final report in the execution transcript.',
    );
  });

  it('formats the exact permission and stop texts', () => {
    expect(formatPermissionTeardown('Bash', notice('host-shutdown', { action: 'ended' }))).toBe(
      'Ptah host closed the permission request for Bash because the host is shutting down. Review the session state before retrying.',
    );
    expect(formatPermissionExpired('Bash')).toBe(
      'Ptah host denied Bash because its permission request expired. Request permission again if the tool is still needed.',
    );
    expect(formatUnattachedLaneIdentity('Bash')).toBe(
      'Ptah host denied Bash because the lane identity was unavailable before the permission deadline. Return a report if the tool remains unavailable.',
    );
    expect(formatExplicitUserStopContext()).toBe(
      'Ptah recorded an explicit user stop for the previous turn. Review the current state before repeating any interrupted work.',
    );
  });

  it('keeps every template plain ASCII', () => {
    const all = [
      formatBudgetAskWritable(context, 'n.md'), formatBudgetAskReadOnly(context), formatBudgetCeilingDeny(context),
      formatBudgetReadOnlyCeilingDeny(context), formatBudgetPauseNotice(context, 'a'), formatHandoffNotesDelay('a'),
      formatHandoffNormalReturn('a', 'p'), formatHandoffRecordFailure('a'), formatPermissionExpired('t'),
      formatUnattachedLaneIdentity('t'), formatExplicitUserStopContext(),
    ];
    for (const text of all) expect(text).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe('formatAgentActionNotice', () => {
  const ask = notice('weighted-budget', { measured: 2_550_000, limit: 3_000_000, unit: 'tokens' });
  const pause = notice('weighted-budget', { action: 'paused', measured: 6_000_000, limit: 3_000_000, unit: 'tokens', nextStep: 'return-report' });

  it('selects the writable ask only when a notes path is available and the role may write', () => {
    expect(formatAgentActionNotice(ask, { notesPath: 'n.md' })).toBe(formatBudgetAskWritable(ask, 'n.md'));
    expect(formatAgentActionNotice(ask)).toBe(formatBudgetAskReadOnly(ask));
    expect(formatAgentActionNotice(ask, { notesPath: 'n.md', readOnly: true })).toBe(formatBudgetAskReadOnly(ask));
  });

  it('selects the pause copy by audience and role', () => {
    expect(formatAgentActionNotice(pause)).toBe(formatBudgetCeilingDeny(pause));
    expect(formatAgentActionNotice(pause, { readOnly: true })).toBe(formatBudgetReadOnlyCeilingDeny(pause));
    expect(formatAgentActionNotice(pause, { audience: 'parent', id: 'agent-1' })).toBe(formatBudgetPauseNotice(pause, 'agent-1'));
  });

  it('routes lifecycle reasons to their own templates', () => {
    expect(formatAgentActionNotice(notice('notes-overdue'), { id: 'a' })).toBe(formatHandoffNotesDelay('a'));
    expect(formatAgentActionNotice(notice('handoff-record-unavailable', { action: 'ended' }), { id: 'a' })).toBe(formatHandoffRecordFailure('a'));
    expect(formatAgentActionNotice(notice('handoff-complete', { action: 'ended' }), { id: 'a', pointer: 'p' })).toBe(formatHandoffNormalReturn('a', 'p'));
    expect(formatAgentActionNotice(notice('permission-timeout', { action: 'ended' }), { tool: 'Bash' })).toBe(formatPermissionExpired('Bash'));
    expect(formatAgentActionNotice(notice('identity-unavailable', { action: 'ended' }), { tool: 'Bash' })).toBe(formatUnattachedLaneIdentity('Bash'));
    expect(formatAgentActionNotice(notice('permission-cancelled', { action: 'ended' }), { tool: 'Bash' })).toBe(
      formatPermissionTeardown('Bash', notice('permission-cancelled', { action: 'ended' })),
    );
    expect(formatAgentActionNotice(notice('user-stop', { actor: 'user', action: 'ended' }))).toBe(formatExplicitUserStopContext());
  });

  it('uses neutral fallbacks for missing context values', () => {
    expect(formatAgentActionNotice(notice('notes-overdue'))).toContain('waiting for the agent to return');
    expect(formatAgentActionNotice(notice('permission-timeout', { action: 'ended' }))).toContain('denied the tool because');
  });
});

describe('Ptah actor labels and tool gate notice', () => {
  const watchdog = notice('lane-inactive', { actor: 'ptah-watchdog', measured: 3_600_000, unit: 'milliseconds' });

  it('labels watchdog notices as the Ptah watchdog', () => {
    expect(formatBudgetAskReadOnly(watchdog)).toMatch(/^Ptah watchdog advisory: the lane produced no output for 60 minutes\./);
    expect(formatBudgetCeilingDeny({ ...watchdog, action: 'paused' })).toMatch(/^Ptah watchdog paused new work tools/);
    expect(formatBudgetPauseNotice({ ...watchdog, action: 'paused' }, 'agent-1')).toMatch(/^Ptah watchdog paused new work for agent-1/);
  });

  it('keeps the budget monitor label for budget notices', () => {
    expect(formatBudgetAskReadOnly(notice('repeat-call'))).toMatch(/^Ptah budget monitor advisory:/);
  });

  it('formats the parent notice for a paused lane without a tool gate', () => {
    const gate = notice('tool-gate-unavailable', { action: 'paused', nextStep: 'review-live-agent' });
    const text =
      'Ptah budget monitor paused new work for agent-1 because no verified tool gate is available. This CLI has no verified tool gate and may still be running tools. Review its progress and decide whether to let it finish or stop it explicitly.';
    expect(formatLaneToolGateUnavailable(gate, 'agent-1')).toBe(text);
    expect(formatAgentActionNotice(gate, { id: 'agent-1', audience: 'parent' })).toBe(text);
    expect(formatAgentActionNotice(gate)).toContain('paused new work for the agent because');
  });
});

describe('P2 watchdog and child cap copy', () => {
  it('formats the exact watchdog texts', () => {
    expect(formatProviderHang(180)).toBe(
      'Ptah watchdog ended the turn because the provider sent no response for 180 seconds while no work was accounted for. Review the current state before retrying the turn.',
    );
    expect(formatWatchdogRetry()).toBe(
      'Ptah watchdog is retrying the first turn once because the provider sent no response and the previous attempt produced no output or tool activity. Continue the original task.',
    );
    expect(formatWatchdogFinalFailure('c1')).toBe(
      'Ptah watchdog could not recover the first turn for c1. The provider did not respond. Review its worktree and start or resume the session when ready.',
    );
    expect(formatWatchdogNoSafeRetry('c1')).toBe(
      'Ptah watchdog could not safely retry the first turn for c1. Review the session and its worktree before starting another attempt.',
    );
    expect(formatActivityOverdue('a Monitor watch')).toBe(
      'Ptah watchdog is still waiting for a Monitor watch. Review the session if the wait is unexpected.',
    );
    expect(formatProviderInputClosed()).toBe(
      'The provider input channel closed. Ptah ended the affected turn for recovery. Review the current state and send a new message to retry.',
    );
  });

  it('never names the user for a watchdog end', () => {
    const text = formatAgentActionNotice({
      actor: 'ptah-watchdog',
      action: 'ended',
      reason: 'provider-no-response',
      nextStep: 'retry-first-turn',
      measured: 180_000,
      unit: 'milliseconds',
    });
    expect(text).toContain('for 180 seconds');
    expect(text.toLowerCase()).not.toContain('the user');
  });

  it('formats the child runtime ask and pause', () => {
    const ask: AgentActionNotice = {
      actor: 'ptah-budget',
      action: 'asked-handoff',
      reason: 'runtime-cap',
      nextStep: 'write-notes-and-return',
      limit: 120,
    };
    const measured = { ...ask, measured: 6_000_000, limit: 7_200_000, unit: 'milliseconds' as const };
    const notesPath = 'notes/HANDOFF.md';
    const advisory = 'This session has run for about 100 minutes. This is advice, not a stop. ' +
      'Nothing will be paused or interrupted. Do not stop mid-task. Finish your current task or milestone. ' +
      'If the whole task is complete, report the result and stay idle. No handoff is needed. ' +
      'Only if substantial work remains after your current milestone, write HANDOFF.md at notes/HANDOFF.md ' +
      'and call ptah_session_handoff at that boundary.';
    expect(formatChildRuntimeAsk(measured, notesPath)).toBe(advisory);
    expect(formatAgentActionNotice(measured, { childSession: true, notesPath })).toBe(advisory);
    expect(formatChildRuntimeAsk(ask, undefined)).toContain('This session has run for about 120 minutes.');
    expect(formatChildRuntimeAsk(ask, undefined)).toContain('write HANDOFF.md and call ptah_session_handoff');
    const pause: AgentActionNotice = { ...ask, action: 'paused', nextStep: 'review-live-agent', measured: 135 };
    expect(formatChildPauseNotice(pause, 'c1')).toBe(
      'Ptah budget monitor paused new work for c1 because runtime reached 135 minutes. Review its notes and worktree. Continue after choosing a successor or explicitly resuming work.',
    );
    expect(formatAgentActionNotice(pause, { childSession: true, id: 'c1', audience: 'parent' })).toBe(
      formatChildPauseNotice(pause, 'c1'),
    );
    expect(formatAgentActionNotice(pause, { childSession: true, audience: 'agent' })).toContain(
      'paused new work tools',
    );
  });
});

describe('notice copy for the UI (TASK_2026_2310)', () => {
  it('tells the person that a session looks overdue and stays running', () => {
    const text = formatSessionOverdue(['2 open tasks (monitor)', 'compaction']);
    expect(text).toContain('2 open tasks (monitor), compaction');
    expect(text).toContain('may be stuck');
    expect(text).not.toMatch(/stopped|aborted|killed/i);
  });

  it('lists each wait once and caps the list', () => {
    expect(formatSessionOverdue(['Bash', 'Bash', 'Bash'])).toBe(
      'Ptah watchdog is still waiting for Bash. The provider may be stuck.',
    );
    const many = formatSessionOverdue(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(many).toContain('a, b, c, d, e and 2 more');
  });

  it('falls back to a neutral phrase without operations', () => {
    expect(formatSessionOverdue([])).toContain('open work');
  });

  it('words a subagent ask for the person and keeps the execution live', () => {
    const ask: AgentActionNotice = {
      actor: 'ptah-budget',
      action: 'asked-handoff',
      reason: 'context-budget',
      nextStep: 'write-notes-and-return',
      measured: 130_000,
      limit: 150_000,
    };
    expect(formatBudgetAskNotice(ask, 'a1')).toBe(
      'Ptah budget monitor advised a1 to hand off at its next milestone because context reached 130000 of 150000 tokens. The execution continues.',
    );
  });
});
