import type { SDKMessage } from '../../types/sdk-types/claude-sdk.types';
import { FalseCancellationGuard } from './false-cancellation-guard';

const sessionId = 'sdk-session';
const toolUseId = 'toolu_read';
const result = { type: 'result', subtype: 'success', session_id: sessionId } as SDKMessage;
const cancellation = {
  type: 'user',
  session_id: sessionId,
  message: {
    role: 'user',
    content: [{
      type: 'tool_result',
      tool_use_id: toolUseId,
      is_error: true,
      content: [{ type: 'text', text: "The user doesn't want to take this action right now. STOP." }],
    }],
  },
} as SDKMessage;

function setup() {
  const logger = { info: jest.fn(), warn: jest.fn() };
  let time = 0;
  const guard = new FalseCancellationGuard(logger, () => time);
  return { guard, logger, setTime: (next: number) => { time = next; } };
}

describe('FalseCancellationGuard', () => {
  it('caps a session across query replacements and reopens its rolling window', () => {
    const { guard, setTime } = setup();
    const firstQuery = {};
    const resumedQuery = {};
    const attempt = (query: object, ending: SDKMessage = result) => {
      guard.observe(query, cancellation);
      return guard.observe(query, ending)?.admit();
    };
    expect(attempt(firstQuery)).toBe(true);
    setTime(100);
    expect(attempt(firstQuery)).toBe(true);
    expect(attempt(resumedQuery)).toBe(false);
    expect(attempt({}, { ...result, session_id: 'other-session' })).toBe(true);
    setTime(3_600_000);
    expect(attempt(resumedQuery)).toBe(true);
    expect(attempt(resumedQuery)).toBe(false);
  });

  it.each(['input', 'abort', 'deny'] as const)(
    'rechecks %s while the continuation is being queued or delivered',
    (event) => {
      const { guard } = setup();
      for (const alreadyQueued of [false, true]) {
        const query = {};
        guard.observe(query, cancellation);
        const admission = guard.observe(query, result);
        if (alreadyQueued) expect(admission?.admit()).toBe(true);
        if (event === 'input') guard.recordHumanInput(query);
        if (event === 'abort') guard.recordAbort(query, sessionId, 'control.interrupt-current-turn');
        if (event === 'deny') guard.recordDeny(query, toolUseId);
        expect(admission?.isCurrent()).toBe(false);
        expect(admission?.admit()).toBe(false);
      }
    },
  );

  it('ignores tool results inside a subagent', () => {
    const { guard } = setup();
    const query = {};
    guard.observe(query, { ...cancellation, parent_tool_use_id: 'parent-tool' } as SDKMessage);
    expect(guard.observe(query, result)).toBeUndefined();
  });

  it.each([
    { subtype: 'error_max_turns' },
    { subtype: 'error_max_budget_usd' },
    { subtype: 'error_during_execution' },
    { subtype: 'success', is_error: true },
  ])('closes the window without continuing on %j', (ending) => {
    const { guard } = setup();
    const query = {};
    guard.observe(query, cancellation);
    expect(guard.observe(query, { ...result, ...ending } as SDKMessage)).toBeUndefined();
    expect(guard.observe(query, result)).toBeUndefined();
  });

  it.each(['deny', 'other tool error', 'human steering'] as const)(
    'suppresses continuation when the turn also contains %s',
    (event) => {
      const { guard } = setup();
      const query = {};
      if (event === 'human steering') guard.recordHumanInput(query, true);
      guard.observe(query, cancellation);
      if (event === 'deny') guard.recordDeny(query, 'second-tool');
      if (event === 'other tool error') {
        guard.observe(query, {
          ...cancellation,
          message: {
            role: 'user',
            content: [{
              type: 'tool_result', tool_use_id: 'second-tool', is_error: true, content: 'Tool failed',
            }],
          },
        } as SDKMessage);
      }
      expect(guard.observe(query, result)).toBeUndefined();
    },
  );

  it('keeps the last eight diagnostics for the session and emits all diagnostic events', () => {
    const { guard, logger, setTime } = setup();
    const query = {};
    const origins = [
      'control.interrupt-current-turn', 'control.interrupt-for-queued-follow-up',
      'control.retire-interrupted-record', 'control.deregister', 'control.end-record',
      'control.dispose-interrupt', 'control.dispose-abort', 'control.dispose-finally',
      'query.named-admission-expired', 'query.named-admission-timeout',
      'query.named-auth-epoch-changed', 'query.named-dispose', 'query.named-bootstrap-failed',
      'query.named-initial-message-failed', 'query.initialization-failed', 'query.provider-turn-failed',
      'registry.invalidate-account-route', 'registry.evict-stale', 'registry.displace-existing',
    ];
    const records = origins.map((origin, time) => ({ sessionId, origin, time }));
    for (const { origin, time } of records) {
      setTime(time);
      guard.recordAbort(query, sessionId, origin);
    }
    expect(logger.info.mock.calls).toEqual(records.map((record) => [
      '[SessionLifecycle] Host interrupt or abort', record,
    ]));
    expect(guard.recentAborts(query)).toEqual(records.slice(-8));
    expect(guard.recentAborts({})).toEqual([]);
    guard.observe(query, cancellation);
    expect(guard.observe(query, result)).toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
    guard.observe(query, cancellation);
    expect(guard.observe(query, result)?.admit()).toBe(true);
  });
});
