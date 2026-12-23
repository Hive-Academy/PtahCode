import {
  DEFAULT_MAX_RUNNING_SESSIONS,
  countRunningSessions,
  isRunningLimitReached,
  normalizeRunningLimit,
  runningCapMessage,
  runningCountLabel,
} from './canvas-running-cap';
import type {
  MonitoredAgent,
  SubagentRecord,
} from '@ptah-extension/chat-streaming';

const lane = (sessionId: string, status: MonitoredAgent['status']) =>
  ({ parentSessionId: sessionId, status }) as MonitoredAgent;
const subagent = (sessionId: string, status: SubagentRecord['status']) =>
  ({ parentSessionId: sessionId, status }) as SubagentRecord;
const tabs = (sessionIds: readonly (string | null)[]) =>
  sessionIds.map((claudeSessionId, index) => ({
    id: `tab-${index}`,
    claudeSessionId,
  }));

describe('countRunningSessions for canvas tile sessions only', () => {
  it('counts a session with only a starting CLI lane', () => {
    expect(
      countRunningSessions(
        tabs(['starting']),
        () => false,
        [lane('starting', 'starting')],
        [],
      ),
    ).toBe(1);
  });
  it('ignores null, idle, and finished sessions', () => {
    expect(
      countRunningSessions(
        tabs([null, 'idle', 'done']),
        () => false,
        [lane('done', 'completed'), lane('done', 'failed')],
        [subagent('done', 'completed'), subagent('done', 'stopped')],
      ),
    ).toBe(0);
  });

  it('counts CLI and background activity, once per distinct canvas session', () => {
    expect(
      countRunningSessions(
        tabs(['cli', 'background', 'both', 'both', null]),
        (id) => id === 'both',
        [
          lane('cli', 'running'),
          lane('both', 'running'),
          lane('outside', 'running'),
        ],
        [subagent('background', 'background'), subagent('both', 'running')],
      ),
    ).toBe(3);
  });

  it('does not count an agent with an unresolved parent for any session', () => {
    const orphanLane = { status: 'running' } as MonitoredAgent;
    const orphanSubagent = { status: 'running' } as SubagentRecord;
    expect(
      countRunningSessions(
        tabs(['one', 'two']),
        () => false,
        [orphanLane],
        [orphanSubagent],
      ),
    ).toBe(0);
  });

  it('treats all nonterminal monitor subagent states as active', () => {
    for (const status of [
      'pending',
      'running',
      'paused',
      'background',
    ] as const) {
      expect(
        countRunningSessions(
          tabs(['one']),
          () => false,
          [],
          [subagent('one', status)],
        ),
      ).toBe(1);
    }
    for (const status of [
      'completed',
      'failed',
      'killed',
      'stopped',
    ] as const) {
      expect(
        countRunningSessions(
          tabs(['one']),
          () => false,
          [],
          [subagent('one', status)],
        ),
      ).toBe(0);
    }
  });

  it('counts two fresh streaming tabs and still counts a tab once after binding', () => {
    const freshTabs = tabs([null, null]);
    const inFlight = (key: string) =>
      key === 'tab-0' || key === 'tab-1' || key === 'session-0';
    expect(countRunningSessions(freshTabs, inFlight, [], [])).toBe(2);
    expect(
      countRunningSessions(
        [{ ...freshTabs[0], claudeSessionId: 'session-0' }, freshTabs[1]],
        inFlight,
        [],
        [],
      ),
    ).toBe(2);
  });
});

describe('running limit setting', () => {
  it('defaults to 15', () => {
    expect(DEFAULT_MAX_RUNNING_SESSIONS).toBe(15);
    expect(normalizeRunningLimit(undefined)).toBe(15);
  });
  it.each([1, 9, 15, 50])('keeps the custom value %d', (value) => {
    expect(normalizeRunningLimit(value)).toBe(value);
  });
  it('keeps 0, which means no limit', () => {
    expect(normalizeRunningLimit(0)).toBe(0);
  });
  it.each([-1, 51, 1.5, Number.NaN, Infinity, '9', null, true, {}])(
    'falls back to 15 for the invalid value %p',
    (value) => {
      expect(normalizeRunningLimit(value)).toBe(15);
    },
  );
  it('reaches the limit only for a positive limit', () => {
    expect(isRunningLimitReached(14, 15)).toBe(false);
    expect(isRunningLimitReached(15, 15)).toBe(true);
    expect(isRunningLimitReached(99, 0)).toBe(false);
  });
  it('writes the real limit in the message', () => {
    expect(runningCapMessage(15)).toBe(
      '15 sessions are running. Wait for one to finish to start another.',
    );
    expect(runningCapMessage(3)).toContain('3 sessions are running.');
  });
  it('omits "/ 0" from the footer label when there is no limit', () => {
    expect(runningCountLabel(3, 15)).toBe('3 / 15 running');
    expect(runningCountLabel(3, 0)).toBe('3 running');
  });
});
