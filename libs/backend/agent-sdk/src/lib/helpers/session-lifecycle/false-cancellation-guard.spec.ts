import type { SDKMessage } from '../../types/sdk-types/claude-sdk.types';
import {
  FALSE_CANCELLATION_CONTINUATION,
  FalseCancellationGuard,
} from './false-cancellation-guard';

const sessionId = 'sdk-session';
const toolUseId = 'toolu_read';
const result = {
  type: 'result',
  subtype: 'success',
  session_id: sessionId,
} as SDKMessage;
const cancellation = {
  type: 'user',
  session_id: sessionId,
  message: {
    role: 'user',
    content: [
      {
        type: 'tool_result',
        tool_use_id: toolUseId,
        is_error: true,
        content: [
          {
            type: 'text',
            text: "The user doesn't want to take this action right now. STOP.",
          },
        ],
      },
    ],
  },
} as SDKMessage;

function queryIdentity() {
  return { tabId: 'tab', realSessionId: null, yieldSequence: 3 };
}

function runningCancellation(corrected: boolean): SDKMessage {
  return {
    type: 'user',
    session_id: sessionId,
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUseId,
          is_error: true,
          content:
            "The user doesn't want to proceed with this tool use. STOP." +
            (corrected
              ? ' Correction to the text above: this call was stopped while running. No permission prompt was involved.'
              : ''),
        },
      ],
    },
  } as SDKMessage;
}

function setup() {
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn() };
  let time = 0;
  const guard = new FalseCancellationGuard(logger, () => time);
  return {
    guard,
    logger,
    setTime: (next: number) => {
      time = next;
    },
  };
}

describe('FalseCancellationGuard', () => {
  it('classifies Shape A as host shutdown and does not recover it', () => {
    const { guard, logger } = setup();
    const query = queryIdentity();
    const reportBackstop = jest.fn();
    guard.recordAbort(query, sessionId, 'host.shutdown', 'host-shutdown');
    guard.recordAbort(
      query,
      sessionId,
      'control.interrupt-current-turn',
      'user-stop',
    );

    guard.observe(query, cancellation);

    expect(guard.observe(query, result, reportBackstop)).toBeUndefined();
    expect(reportBackstop).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      '[SessionLifecycle] Cancellation result classified',
      expect.objectContaining({
        classification: 'host-shutdown',
        stopCause: 'host-shutdown',
        origin: 'host.shutdown',
        toolUseIds: [toolUseId],
      }),
    );
  });

  it('caps a session across query replacements and reopens its rolling window', () => {
    const { guard, logger, setTime } = setup();
    const firstQuery = queryIdentity();
    const resumedQuery = queryIdentity();
    const attempt = (
      query: ReturnType<typeof queryIdentity>,
      ending: SDKMessage = result,
    ) => {
      guard.observe(query, cancellation);
      return guard.observe(query, ending)?.admit();
    };
    expect(attempt(firstQuery)).toBe(true);
    setTime(100);
    expect(attempt(firstQuery)).toBe(true);
    expect(attempt(resumedQuery)).toBe(false);
    expect(logger.info).toHaveBeenCalledWith(
      '[SessionLifecycle] Cancellation quota veto',
      {
        sessionId,
        tabId: 'tab',
        turnId: expect.any(String),
        turnSequence: 3,
        toolUseIds: [toolUseId],
        origin: undefined,
        stopCause: undefined,
        operationId: undefined,
      },
    );
    expect(
      attempt(queryIdentity(), { ...result, session_id: 'other-session' }),
    ).toBe(true);
    setTime(3_600_000);
    expect(attempt(resumedQuery)).toBe(true);
    expect(attempt(resumedQuery)).toBe(false);
  });

  it.each(['input', 'abort', 'deny', 'shutdown'] as const)(
    'rechecks %s while the continuation is being queued or delivered',
    (event) => {
      const { guard } = setup();
      for (const alreadyQueued of [false, true]) {
        const query = queryIdentity();
        guard.observe(query, cancellation);
        const admission = guard.observe(query, result);
        if (alreadyQueued) expect(admission?.admit()).toBe(true);
        if (event === 'input') guard.recordHumanInput(query);
        if (event === 'abort')
          guard.recordAbort(
            query,
            sessionId,
            'control.interrupt-current-turn',
            'user-stop',
          );
        if (event === 'deny')
          guard.trackPermission(query, toolUseId)('user-deny', 'user-response');
        if (event === 'shutdown')
          guard.recordAbort(query, sessionId, 'host.shutdown', 'host-shutdown');
        expect(admission?.isCurrent()).toBe(false);
        expect(admission?.admit()).toBe(false);
      }
    },
  );

  it('ignores tool results inside a subagent', () => {
    const { guard } = setup();
    const query = queryIdentity();
    guard.observe(query, {
      ...cancellation,
      parent_tool_use_id: 'parent-tool',
    } as SDKMessage);
    expect(guard.observe(query, result)).toBeUndefined();
  });

  it.each([
    { subtype: 'error_max_turns' },
    { subtype: 'error_max_budget_usd' },
    { subtype: 'error_during_execution' },
    { subtype: 'success', is_error: true },
  ])('closes the window without continuing on %j', (ending) => {
    const { guard } = setup();
    const query = queryIdentity();
    guard.observe(query, cancellation);
    expect(
      guard.observe(query, { ...result, ...ending } as SDKMessage),
    ).toBeUndefined();
    expect(guard.observe(query, result)).toBeUndefined();
  });

  it.each(['deny', 'other tool error', 'human steering'] as const)(
    'suppresses continuation when the turn also contains %s',
    (event) => {
      const { guard } = setup();
      const query = queryIdentity();
      if (event === 'human steering') guard.recordHumanInput(query, true);
      guard.observe(query, cancellation);
      if (event === 'deny')
        guard.trackPermission(query, 'second-tool')(
          'user-deny',
          'user-response',
        );
      if (event === 'other tool error') {
        guard.observe(query, {
          ...cancellation,
          message: {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'second-tool',
                is_error: true,
                content: 'Tool failed',
              },
            ],
          },
        } as SDKMessage);
      }
      expect(guard.observe(query, result)).toBeUndefined();
    },
  );

  it('recognizes the running cancellation only with the correction', () => {
    const { guard, logger } = setup();
    const query = queryIdentity();
    guard.observe(query, runningCancellation(false));
    expect(guard.observe(query, result)).toBeUndefined();
    expect(logger.debug).toHaveBeenCalledWith(
      '[SessionLifecycle] Tool result classified',
      expect.objectContaining({
        toolUseIds: [toolUseId],
        classification: 'other-tool-error',
      }),
    );

    guard.observe(query, runningCancellation(true));
    const admission = guard.observe(query, result);
    expect(admission?.admit()).toBe(true);
    expect(admission?.text).toBe(
      FALSE_CANCELLATION_CONTINUATION +
        ' Before running a cancelled call again, check whether it completed partly or fully, or started work that is still running.',
    );
    expect(guard.observe(query, result)).toBeUndefined();
  });

  it('recovers each host-cancelled turn without spending the ambiguous quota', () => {
    const { guard, logger } = setup();
    const query = queryIdentity();
    for (const index of [1, 2, 3]) {
      const operationId = 'permission-' + index;
      guard.trackPermission(
        query,
        toolUseId,
        operationId,
      )('host-cancel', 'host-timeout');
      guard.observe(query, cancellation);
      expect(guard.observe(query, result)?.admit()).toBe(true);
      expect(logger.info).toHaveBeenCalledWith(
        '[SessionLifecycle] Cancellation result classified',
        expect.objectContaining({
          classification: 'host-attributed',
          operationId,
        }),
      );
    }
    for (const expected of [true, true, false]) {
      guard.trackPermission(query, 'unrelated-tool')(
        'host-cancel',
        'host-timeout',
      );
      guard.observe(query, cancellation);
      expect(guard.observe(query, result)?.admit()).toBe(expected);
    }
  });

  it('stops repeating the same cause and tool arguments and clears the streak on success', () => {
    const { guard, logger } = setup();
    const query = queryIdentity();
    const notice = jest.fn();
    const attempt = (n: number) => {
      const id = `toolu_${n}`;
      guard.observe(query, {
        type: 'assistant',
        session_id: sessionId,
        message: {
          content: [
            {
              type: 'tool_use',
              id,
              name: 'Read',
              input:
                n % 2
                  ? { path: 'private-path', limit: 10 }
                  : { limit: 10, path: 'private-path' },
            },
          ],
        },
      } as SDKMessage);
      guard.trackPermission(query, id)('host-cancel', 'host-timeout');
      guard.observe(query, {
        ...cancellation,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: id,
              is_error: true,
              content: "The user doesn't want to take this action right now.",
            },
          ],
        },
      } as SDKMessage);
      return guard.observe(query, result, notice)?.admit();
    };
    expect([1, 2, 3, 4, 5].map(attempt)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(notice).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenCalledWith(
      expect.stringContaining('The user did not deny anything'),
    );
    expect(logger.info).toHaveBeenCalledWith(
      '[SessionLifecycle] Host cancellation recovery stopped',
      expect.objectContaining({
        sessionId,
        tabId: 'tab',
        toolUseIds: ['toolu_4'],
        origin: 'host-timeout',
        consecutive: 3,
        recoveriesInHour: 3,
      }),
    );
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(
      'private-path',
    );
    guard.observe(query, {
      ...cancellation,
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'successful', content: 'OK' },
        ],
      },
    } as SDKMessage);
    expect(attempt(6)).toBe(true);
  });

  it('caps host recoveries without tool signatures across query replacements and reopens the rolling window', () => {
    const { guard, setTime, logger } = setup();
    const notice = jest.fn();
    const attempt = () => {
      const query = queryIdentity();
      guard.trackPermission(query, toolUseId)('host-cancel', 'host-timeout');
      guard.observe(query, cancellation);
      return guard.observe(query, result, notice)?.admit();
    };
    expect(Array.from({ length: 10 }, () => attempt())).toEqual(
      Array(10).fill(true),
    );
    expect(attempt()).toBe(false);
    expect(attempt()).toBe(false);
    expect(notice).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      '[SessionLifecycle] Host cancellation recovery stopped',
      expect.objectContaining({
        limit: 'hourly',
        recoveriesInHour: 10,
      }),
    );
    setTime(3_600_000);
    expect(attempt()).toBe(true);
  });

  it.each([
    'host-stop',
    'tab-close',
    'parent-steer',
    'runtime-cap',
    'parent-stop',
  ] as const)('never recovers a deliberate %s interruption', (cause) => {
    const { guard } = setup();
    const query = queryIdentity();
    guard.recordAbort(query, sessionId, 'control', cause);
    guard.observe(query, runningCancellation(true));
    expect(guard.observe(query, result)).toBeUndefined();
  });

  it('keeps a permission answer attached to the turn that requested it', () => {
    const { guard } = setup();
    const query = queryIdentity();
    const answer = guard.trackPermission(query, toolUseId);
    guard.recordHostTurn(query, 'human');
    answer('user-deny', 'user-response');
    guard.observe(query, cancellation);
    expect(guard.observe(query, result)?.admit()).toBe(true);
  });

  it('still honors a user deny that settles while the continuation is pending', () => {
    const { guard } = setup();
    const query = queryIdentity();
    const answer = guard.trackPermission(query, toolUseId);
    guard.observe(query, cancellation);
    const continuation = guard.observe(query, result);
    expect(continuation?.isCurrent()).toBe(true);
    answer('user-deny', 'user-response');
    expect(continuation?.admit()).toBe(false);
  });

  it('keeps the last eight diagnostics for the session and emits all diagnostic events', () => {
    const { guard, logger } = setup();
    const query = queryIdentity();
    const origins = [
      'control.interrupt-current-turn',
      'control.interrupt-for-queued-follow-up',
      'control.retire-interrupted-record',
      'control.deregister',
      'control.end-record',
      'control.dispose-interrupt',
      'control.dispose-abort',
      'control.dispose-finally',
      'query.named-admission-expired',
      'query.named-admission-timeout',
      'query.named-auth-epoch-changed',
      'query.named-dispose',
      'query.named-bootstrap-failed',
      'query.named-initial-message-failed',
      'query.initialization-failed',
      'query.provider-turn-failed',
      'registry.invalidate-account-route',
      'registry.evict-stale',
      'registry.displace-existing',
    ];
    const records = origins.map((origin) =>
      guard.recordAbort(query, query.tabId, origin, 'internal-abort'),
    );
    expect(records).toEqual(
      origins.map((origin) => ({
        sessionId: 'tab',
        tabId: 'tab',
        turnId: expect.any(String),
        turnSequence: 3,
        toolUseIds: [],
        origin,
        stopCause: 'internal-abort',
        operationId: expect.any(String),
      })),
    );
    expect(logger.info.mock.calls).toEqual(
      records.map((record) => [
        '[SessionLifecycle] Host interrupt or abort',
        record,
      ]),
    );
    expect(guard.recentAborts(query)).toEqual(records.slice(-8));
    expect(guard.recentAborts(queryIdentity())).toEqual([]);
    guard.observe(query, cancellation);
    expect(guard.observe(query, result)?.admit()).toBe(true);
    expect(logger.info).toHaveBeenCalledWith(
      '[SessionLifecycle] Cancellation result classified',
      expect.objectContaining({
        classification: 'host-attributed',
        operationId: records.at(-1)?.operationId,
      }),
    );
    guard.observe(query, cancellation);
    expect(guard.observe(query, result)?.admit()).toBe(true);
  });

  describe('undelivered continuation', () => {
    const assistant = {
      type: 'assistant',
      session_id: sessionId,
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Continuing.' }],
      },
    } as unknown as SDKMessage;

    function yieldContinuation() {
      const env = setup();
      const query = queryIdentity();
      env.guard.observe(query, cancellation);
      const admission = env.guard.observe(query, result);
      expect(admission?.admit()).toBe(true);
      env.guard.recordHostTurn(query, 'auto-continuation');
      env.setTime(500);
      admission?.yielded();
      return { ...env, query, admission };
    }

    it('hands a yielded but unanswered continuation over exactly once', () => {
      const { guard, query, admission } = yieldContinuation();
      expect(guard.takeUndeliveredContinuation(query)).toEqual({
        text: admission?.text,
        yieldedAt: 500,
      });
      expect(guard.takeUndeliveredContinuation(query)).toBeUndefined();
    });

    it('survives the stream-exit teardown record of the same query', () => {
      const { guard, query } = yieldContinuation();
      guard.recordAbort(query, sessionId, 'control.end-record', 'stream-exit');
      expect(guard.takeUndeliveredContinuation(query)).toBeDefined();
    });

    it.each([
      [
        'model output',
        (g: FalseCancellationGuard, q: ReturnType<typeof queryIdentity>) =>
          g.observe(q, assistant),
      ],
      [
        'a terminal result',
        (g: FalseCancellationGuard, q: ReturnType<typeof queryIdentity>) =>
          g.observe(q, result),
      ],
      [
        'human input',
        (g: FalseCancellationGuard, q: ReturnType<typeof queryIdentity>) =>
          g.recordHumanInput(q),
      ],
      [
        'a user stop',
        (g: FalseCancellationGuard, q: ReturnType<typeof queryIdentity>) =>
          g.recordAbort(
            q,
            sessionId,
            'control.interrupt-current-turn',
            'user-stop',
          ),
      ],
      [
        'host shutdown',
        (g: FalseCancellationGuard, q: ReturnType<typeof queryIdentity>) =>
          g.recordAbort(q, sessionId, 'host.shutdown', 'host-shutdown'),
      ],
    ])('is answered or withdrawn by %s', (_name, event) => {
      const { guard, query } = yieldContinuation();
      event(guard, query);
      expect(guard.takeUndeliveredContinuation(query)).toBeUndefined();
    });

    it('is not answered by a repeat of the result that queued it', () => {
      const { guard } = setup();
      const query = queryIdentity();
      const ending = {
        ...result,
        uuid: '00000000-0000-0000-0000-000000000001',
      } as unknown as SDKMessage;
      guard.observe(query, cancellation);
      const admission = guard.observe(query, ending);
      expect(admission?.admit()).toBe(true);
      guard.recordHostTurn(query, 'auto-continuation');
      admission?.yielded();
      guard.observe(query, ending);
      expect(guard.takeUndeliveredContinuation(query)).toBeDefined();
    });

    it('is not recorded before the continuation is yielded', () => {
      const { guard } = setup();
      const query = queryIdentity();
      guard.observe(query, cancellation);
      expect(guard.observe(query, result)?.admit()).toBe(true);
      expect(guard.takeUndeliveredContinuation(query)).toBeUndefined();
    });
  });

  describe('cancellation evidence', () => {
    it('logs the trigger, callback reach, timing and sanitized CLI stderr for an ambiguous cancellation', () => {
      const { guard, logger, setTime } = setup();
      const query = queryIdentity();
      guard.observe(query, {
        type: 'system',
        subtype: 'task_notification',
        session_id: sessionId,
      } as SDKMessage);
      setTime(1_000);
      guard.trackPermission(
        query,
        'toolu_seen',
        'req',
        'pre-tool-use',
      )('allow', 'pre-tool-use');
      guard.recordCliStderr(
        query,
        `[DEBUG] request Authorization: Bearer ${'x'.repeat(12)}\n\n[ERROR] key ${'sk' + '-ant-'}${'x'.repeat(16)} failed\n` +
          `env ANTHROPIC_AUTH_${'TOK'}EN=${'x'.repeat(9)} X_API_${'KEY'}="${'x'.repeat(3)}" url ?key=${'AI' + 'za'}${'x'.repeat(28)}\n` +
          'jwt eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl done',
      );
      guard.observe(query, cancellation);
      setTime(4_000);
      guard.observe(query, result);

      expect(logger.debug).toHaveBeenCalledWith(
        '[SessionLifecycle] Permission callback disposition',
        expect.objectContaining({
          toolUseIds: ['toolu_seen'],
          callback: 'pre-tool-use',
          elapsedMs: 0,
        }),
      );
      expect(logger.info).toHaveBeenCalledWith(
        '[SessionLifecycle] Cancellation result classified',
        expect.objectContaining({
          classification: 'ambiguous',
          trigger: 'task-notification',
          callbacks: [{ toolUseId, reachedCallback: false }],
          msSinceLastCallback: 3_000,
          cliStderrTail: [
            '[DEBUG] request Authorization: [redacted]',
            '[ERROR] key [redacted] failed',
            'env ANTHROPIC_AUTH_TOKEN=[redacted] X_API_KEY="[redacted]" url ?key=[redacted]',
            'jwt [redacted] done',
          ],
        }),
      );
    });

    it('reports a call that reached canUseTool but was never answered', () => {
      const { guard, logger, setTime } = setup();
      const query = queryIdentity();
      guard.trackPermission(query, toolUseId);
      setTime(2_500);
      guard.observe(query, cancellation);
      guard.observe(query, result);
      expect(logger.info).toHaveBeenCalledWith(
        '[SessionLifecycle] Cancellation result classified',
        expect.objectContaining({
          classification: 'ambiguous',
          callbacks: [
            {
              toolUseId,
              reachedCallback: true,
              callback: 'can-use-tool',
              receivedAgoMs: 2_500,
              replied: false,
            },
          ],
        }),
      );
    });

    function stderrTail(lines: string): string[] {
      const { guard, logger } = setup();
      const query = queryIdentity();
      guard.recordCliStderr(query, lines);
      guard.observe(query, cancellation);
      guard.observe(query, result);
      return (
        logger.info.mock.calls.find(
          ([event]) =>
            event === '[SessionLifecycle] Cancellation result classified',
        )?.[1] as { cliStderrTail: string[] }
      ).cliStderrTail;
    }

    // Fake values, assembled at run time so secret scanners do not read the
    // fixtures as credentials.
    const fake = (prefix: string, length = 24) => prefix + 'x'.repeat(length);
    it.each([
      [
        'basic auth',
        `Authorization: Basic ${fake('')}`,
        'Authorization: [redacted]',
      ],
      [
        'token scheme',
        `proxy-authorization=token ${fake('')}`,
        'proxy-authorization=[redacted]',
      ],
      ['cookies', `Cookie: a=${fake('')}; b=${fake('')}`, 'Cookie: [redacted]'],
      [
        'URL userinfo',
        `fetch https://user:${fake('')}@example.com/r.git`,
        'fetch https://[redacted]@example.com/r.git',
      ],
      [
        'GitHub token',
        `push with ${fake('gh' + 'p_', 30)} ok`,
        'push with [redacted] ok',
      ],
      [
        'credential names',
        `client_${'sec'}ret=${fake('')} and pass${'word'}: "${fake('')}"`,
        `client_${'sec'}ret=[redacted] and pass${'word'}: "[redacted]"`,
      ],
      ['Slack token', `slack ${fake('xo' + 'xb-', 16)}`, 'slack [redacted]'],
      [
        'a JSON value with spaces',
        `{"api_${'key'}": " ${fake('')} ${fake('')}", "n": 1}`,
        `{"api_${'key'}": "[redacted]", "n": 1}`,
      ],
      [
        'a single-quoted value with spaces',
        `pass${'word'}='${fake('')} ${fake('')}' ok`,
        `pass${'word'}='[redacted]' ok`,
      ],
      [
        'a quoted value the line ends inside',
        `to${'ken'}: "${fake('')} ${fake('')}`,
        `to${'ken'}: "[redacted]"`,
      ],
      [
        'a quoted value with an escaped quote',
        `pass${'word'}="${fake('')}\\"${fake('')} z" ok`,
        `pass${'word'}="[redacted]" ok`,
      ],
      [
        'escaped JSON',
        `{\\"api_${'key'}\\": \\"${fake('')}\\", \\"n\\": 1}`,
        `{\\"api_${'key'}\\": \\"[redacted]`,
      ],
    ])('redacts %s', (_name, line, expected) => {
      expect(stderrTail(line)).toEqual([expected]);
    });

    it('bounds the work on a very long line and drops the token the cut split', () => {
      const started = Date.now();
      const [line] = stderrTail(
        'a'.repeat(100_000) + ' token=' + '-'.repeat(100_000) + '\n',
      );
      expect(Date.now() - started).toBeLessThan(1_000);
      expect(line).toBe('[cut]');
      const value = 'v'.repeat(3_000);
      expect(
        stderrTail(`note ${'n'.repeat(1_990)} secret=${value}\n`)[0],
      ).not.toContain('vvv');
    });

    it('stays linear on long word runs inside the scan limit', () => {
      const started = Date.now();
      // Every position starts a credential word, the worst case for backtracking.
      stderrTail('key'.repeat(660) + '\n');
      stderrTail('cookie'.repeat(330) + '\n');
      expect(Date.now() - started).toBeLessThan(500);
    });

    it('redacts a credential split across stderr chunks, and keeps an unterminated last line', () => {
      const { guard, logger } = setup();
      const query = queryIdentity();
      guard.recordCliStderr(query, `[DEBUG] header Authori`);
      guard.recordCliStderr(
        query,
        `zation: Bearer ${'x'.repeat(12)}\nlast line wit`,
      );
      guard.recordCliStderr(query, `h pass${'word'}=${'y'.repeat(8)}`);
      guard.observe(query, cancellation);
      guard.observe(query, result);
      expect(logger.info).toHaveBeenCalledWith(
        '[SessionLifecycle] Cancellation result classified',
        expect.objectContaining({
          cliStderrTail: [
            '[DEBUG] header Authorization: [redacted]',
            `last line with pass${'word'}=[redacted]`,
          ],
        }),
      );
    });

    it('keeps a value after a semicolon redacted', () => {
      expect(
        stderrTail(`pass${'word'}=${'a'.repeat(6)};${'b'.repeat(6)} next\n`),
      ).toEqual([`pass${'word'}=[redacted] next`]);
    });

    it('keeps only the last twenty stderr lines, each bounded', () => {
      const { guard, logger } = setup();
      const query = queryIdentity();
      for (let i = 0; i < 25; i++) guard.recordCliStderr(query, `line ${i}\n`);
      guard.recordCliStderr(query, 'x'.repeat(1_000) + '\n');
      guard.observe(query, cancellation);
      guard.observe(query, result);
      const classified = logger.info.mock.calls.find(
        ([event]) =>
          event === '[SessionLifecycle] Cancellation result classified',
      )?.[1] as { cliStderrTail: string[] };
      expect(classified.cliStderrTail).toHaveLength(20);
      expect(classified.cliStderrTail[0]).toBe('line 6');
      expect(classified.cliStderrTail.at(-1)).toHaveLength(401);
    });
  });

  it('creates no recovery continuation for a bot-marked session', () => {
    const { guard } = setup();
    const botMarked = {
      ...queryIdentity(),
      bot: {
        botId: 'bot-1',
        getLookupIds: () => ({ routingId: 'tab', sessionId: 'sdk-session' }),
      },
    };
    guard.observe(botMarked, cancellation);
    expect(guard.observe(botMarked, result)).toBeUndefined();

    const configMarked = {
      ...queryIdentity(),
      config: { botId: 'bot-2' },
    };
    guard.observe(configMarked, cancellation);
    expect(guard.observe(configMarked, result)).toBeUndefined();
  });
});
