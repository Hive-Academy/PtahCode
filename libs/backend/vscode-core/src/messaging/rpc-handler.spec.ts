import 'reflect-metadata';
import { container } from 'tsyringe';
import { BACKGROUND_PIN_SAVE_REFUSAL } from '@ptah-extension/shared';
import { TOKENS } from '../di/tokens';
import { RpcHandler } from './rpc-handler';
import {
  FixedTextUserError,
  RemoteCallerRefusal,
  RpcUserError,
} from './rpc-types';
import { hangBreadcrumbs } from '../diagnostics/hang-breadcrumbs';

describe('RpcHandler.handleMessage — RpcUserError handling', () => {
  let captureException: jest.Mock;
  let logger: {
    debug: jest.Mock;
    info: jest.Mock;
    warn: jest.Mock;
    error: jest.Mock;
  };
  let handler: RpcHandler;

  beforeEach(() => {
    captureException = jest.fn();
    logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };

    container.registerInstance(TOKENS.SENTRY_SERVICE, {
      captureException,
    });

    handler = new RpcHandler(
      logger as unknown as ConstructorParameters<typeof RpcHandler>[0],
      {
        captureException,
      } as unknown as ConstructorParameters<typeof RpcHandler>[1],
      undefined,
    );
  });

  afterEach(() => {
    container.clearInstances();
  });

  it('shows a paired device fixed texts only', async () => {
    const errors = [
      new RemoteCallerRefusal('Enter the key again.'),
      new FixedTextUserError('Connect a bot token.', 'REVIEW_DISABLED'),
      new RpcUserError('private text', 'INVALID_PARAMS'),
    ];
    handler.registerMethod('settings:get', async () => {
      throw errors.shift();
    });
    const send = () =>
      handler.handleMessage(
        { method: 'settings:get', params: {}, correlationId: 'c' },
        { diagnostics: 'redacted' },
      );
    expect(await send()).toMatchObject({
      success: false,
      error: 'Enter the key again.',
      errorCode: 'REMOTE_FORBIDDEN',
    });
    expect(await send()).toMatchObject({
      error: 'Connect a bot token.',
      errorCode: 'REVIEW_DISABLED',
    });
    expect(await send()).toMatchObject({ error: 'Remote RPC refused' });
  });

  it('returns structured errorCode and skips Sentry when handler throws RpcUserError', async () => {
    handler.registerMethod('session:list', async () => {
      throw new RpcUserError('Open a folder first.', 'WORKSPACE_NOT_OPEN');
    });

    const response = await handler.handleMessage({
      method: 'session:list',
      params: {},
      correlationId: 'corr-1',
    });

    expect(response.success).toBe(false);
    expect(response.errorCode).toBe('WORKSPACE_NOT_OPEN');
    expect(response.error).toBe('Open a folder first.');
    expect(response.correlationId).toBe('corr-1');
    expect(captureException).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    [
      'approved-exception',
      'setup-tools-off',
      { cause: 'approved-exception', blockingCell: 'setup-tools-off' },
    ],
    ['signed-out', undefined, { cause: 'signed-out' }],
    ['invalid-cause', 'enhancement', { blockingCell: 'enhancement' }],
    ['not-installed', 'invalid-cell', { cause: 'not-installed' }],
    [{ message: 'private detail' }, ['memory-curator'], {}],
  ])(
    'serializes only valid background refusal details (%p, %p)',
    async (cause, blockingCell, details) => {
      handler.registerMethod('wizard:set-setup-model', async () => {
        throw Object.assign(
          new RpcUserError('Pin refused', 'MODEL_NOT_AVAILABLE'),
          {
            [BACKGROUND_PIN_SAVE_REFUSAL]: true,
            cause,
            blockingCell,
            providerData: { detail: 'private detail' },
          },
        );
      });

      await expect(
        handler.handleMessage({
          method: 'wizard:set-setup-model',
          params: {},
          correlationId: 'setup-pin',
        }),
      ).resolves.toStrictEqual({
        success: false,
        error: 'Pin refused',
        errorCode: 'MODEL_NOT_AVAILABLE',
        correlationId: 'setup-pin',
        ...details,
      });
    },
  );

  it('ignores generic cause and blockingCell on an unmarked user error', async () => {
    handler.registerMethod('session:list', async () => {
      throw Object.assign(new RpcUserError('Sign in first', 'AUTH_REQUIRED'), {
        cause: 'signed-out',
        blockingCell: 'memory-curator',
      });
    });

    await expect(
      handler.handleMessage({
        method: 'session:list',
        params: {},
        correlationId: 'ordinary-error',
      }),
    ).resolves.toStrictEqual({
      success: false,
      error: 'Sign in first',
      errorCode: 'AUTH_REQUIRED',
      correlationId: 'ordinary-error',
    });
  });

  it('accepts the admin prefix but has no built-in remote access handler', async () => {
    const message = {
      method: 'remoteAccess:getStatus',
      params: {},
      correlationId: 'desktop',
    };
    expect((await handler.handleMessage(message)).success).toBe(false);
    handler.registerMethod(message.method, async () => 'stopped');
    expect(await handler.handleMessage(message)).toMatchObject({
      success: true,
      data: 'stopped',
    });
  });

  it('keeps redacted refusals out of diagnostics while preserving the error code', async () => {
    const method = 'session:list';
    const correlationId = 'r-1';
    handler.registerMethod(method, async () => {
      throw new RpcUserError('secret 1234-4567', 'REMOTE_FORBIDDEN');
    });
    const response = await handler.handleMessage(
      { method, correlationId, params: { token: 'private-token' } },
      { diagnostics: 'redacted' },
    );
    expect(response).toMatchObject({
      success: false,
      correlationId,
      errorCode: 'REMOTE_FORBIDDEN',
    });
    expect(logger.debug).toHaveBeenCalledWith(
      'RpcHandler: Handling method "session:list"',
      { correlationId },
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'RpcHandler: Method "session:list" returned user error',
      { correlationId },
    );
    expect(
      JSON.stringify([
        logger.debug.mock.calls,
        logger.warn.mock.calls,
        response,
      ]),
    ).not.toMatch(/1234-4567|private-token/);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('reports only the sanitized error and original frames for redacted exceptions', async () => {
    const method = 'session:list';
    const correlationId = 'r-2';
    const original = new TypeError('private-token\n    at 1234-4567');
    const frame = '    at list (session.ts:1:2)';
    original.stack = original.toString() + '\n' + frame;
    handler.registerMethod(method, async () => {
      throw original;
    });
    const response = await handler.handleMessage(
      { method, correlationId, params: { secret: 'private-param' } },
      { diagnostics: 'redacted' },
    );
    expect(logger.error).toHaveBeenCalledWith(
      'RpcHandler: Method "session:list" failed',
      { correlationId, errorName: 'TypeError' },
    );
    expect(
      JSON.stringify([
        logger.debug.mock.calls,
        logger.error.mock.calls,
        response,
      ]),
    ).not.toMatch(/private-|1234-4567/);
    expect(captureException).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'TypeError',
        message: 'Remote RPC handler failed: session:list',
        stack: 'TypeError: Remote RPC handler failed: session:list\n' + frame,
      }),
      { errorSource: 'rpc-handler', extra: { method, correlationId } },
    );
    expect(original.message).toContain('private-token');
  });

  it.each(['default', 'redacted'] as const)(
    'redacts space methods and does not report them (%s diagnostics)',
    async (diagnostics) => {
      const original = new TypeError('private-key in a message');
      original.name = 'private-name';
      handler.registerMethod('space:saveConnection', async () => {
        throw original;
      });
      handler.registerMethod('space:listConnections', async () => {
        throw new RpcUserError('private-refusal', 'INVALID_PARAMS');
      });
      const failed = await handler.handleMessage(
        {
          method: 'space:saveConnection',
          correlationId: 's-1',
          params: { key: 'private-key' },
        },
        { diagnostics },
      );
      const refused = await handler.handleMessage(
        {
          method: 'space:listConnections',
          correlationId: 's-2',
          params: { key: 'private-key' },
        },
        { diagnostics },
      );
      expect(failed).toEqual({
        success: false,
        error: 'RPC handler failed: space:saveConnection',
        correlationId: 's-1',
      });
      expect(refused).toEqual({
        success: false,
        error: 'RPC refused',
        errorCode: 'INVALID_PARAMS',
        correlationId: 's-2',
      });
      expect(logger.error.mock.calls).toEqual([
        [
          'RpcHandler: Method "space:saveConnection" failed',
          { correlationId: 's-1' },
        ],
      ]);
      expect(
        JSON.stringify([logger.debug.mock.calls, logger.warn.mock.calls]),
      ).not.toContain('private');
      expect(captureException).not.toHaveBeenCalled();
    },
  );

  it('still reports plain Errors to Sentry', async () => {
    handler.registerMethod('session:list', async () => {
      throw new Error('database is on fire');
    });

    const response = await handler.handleMessage({
      method: 'session:list',
      params: {},
      correlationId: 'corr-2',
    });

    expect(response.success).toBe(false);
    expect(response.errorCode).toBeUndefined();
    expect(response.error).toBe('database is on fire');
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'database is on fire' }),
      expect.objectContaining({ errorSource: 'rpc-handler' }),
    );
  });

  it('passes errorCode through for each RpcUserError variant', async () => {
    const cases = [
      'AUTH_REQUIRED',
      'PERSISTENCE_UNAVAILABLE',
      'WORKSPACE_NOT_OPEN',
      'MESSAGE_ID_NOT_FOUND',
      'MODEL_NOT_AVAILABLE',
    ] as const;

    for (const code of cases) {
      handler.registerMethod('session:list', async () => {
        throw new RpcUserError(`msg-${code}`, code);
      });
      const response = await handler.handleMessage({
        method: 'session:list',
        params: {},
        correlationId: `corr-${code}`,
      });
      expect(response.errorCode).toBe(code);
      expect(response.success).toBe(false);
    }
    expect(captureException).not.toHaveBeenCalled();
  });

  describe('repeated refusals (fix-13 log storm)', () => {
    const notFound = (call: unknown[]): boolean =>
      String(call[0]).startsWith('RpcHandler: Method not found');
    const userError = (call: unknown[]): boolean =>
      String(call[0]).includes('returned user error');

    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(0);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('writes one method-not-found warning per method per minute, then the count', async () => {
      for (let i = 0; i < 5; i++) {
        const response = await handler.handleMessage({
          method: 'e2e:rpc-ready-probe',
          params: {},
          correlationId: `probe-${i}`,
        });
        expect(response.success).toBe(false);
        expect(response.error).toBe('Method not found: e2e:rpc-ready-probe');
      }
      await handler.handleMessage({
        method: 'other:missing',
        params: {},
        correlationId: 'other',
      });
      expect(logger.warn.mock.calls.filter(notFound)).toEqual([
        ['RpcHandler: Method not found: "e2e:rpc-ready-probe"'],
        ['RpcHandler: Method not found: "other:missing"'],
      ]);

      jest.setSystemTime(60_000);
      await handler.handleMessage({
        method: 'e2e:rpc-ready-probe',
        params: {},
        correlationId: 'probe-late',
      });
      expect(logger.warn.mock.calls.filter(notFound)).toHaveLength(3);
      expect(logger.warn).toHaveBeenLastCalledWith(
        'RpcHandler: Method not found: "e2e:rpc-ready-probe"',
        { suppressedRepeats: 4 },
      );
    });

    it('rate-limits an identical user error but still writes a different one', async () => {
      handler.registerMethod('git:info', async () => {
        throw new RpcUserError(
          'This worktree is no longer available.',
          'GIT_ROOT_UNAVAILABLE',
        );
      });
      handler.registerMethod('session:list', async () => {
        throw new RpcUserError('Open a folder first.', 'WORKSPACE_NOT_OPEN');
      });

      for (let i = 0; i < 3; i++) {
        const response = await handler.handleMessage({
          method: 'git:info',
          params: {},
          correlationId: `git-${i}`,
        });
        expect(response.errorCode).toBe('GIT_ROOT_UNAVAILABLE');
      }
      await handler.handleMessage({
        method: 'session:list',
        params: {},
        correlationId: 'session',
      });

      expect(logger.warn.mock.calls.filter(userError)).toEqual([
        [
          'RpcHandler: Method "git:info" returned user error (GIT_ROOT_UNAVAILABLE): This worktree is no longer available.',
          { correlationId: 'git-0' },
        ],
        [
          'RpcHandler: Method "session:list" returned user error (WORKSPACE_NOT_OPEN): Open a folder first.',
          { correlationId: 'session' },
        ],
      ]);
    });
  });

  it("accepts 'db:' prefixed methods (TASK_2026_THOTH_PERSISTENCE_HARDENING)", () => {
    // registerMethod should not throw for db: prefixed names
    expect(() => {
      handler.registerMethod('db:health', async () => ({ isOpen: true }));
    }).not.toThrow();

    expect(() => {
      handler.registerMethod('db:reset', async () => ({
        success: true,
        backupPath: null,
        message: 'done',
      }));
    }).not.toThrow();
  });

  it("accepts 'gitWindow:' prefixed methods", () => {
    expect(() => {
      handler.registerMethod('gitWindow:open', async () => ({ ok: true }));
    }).not.toThrow();
  });

  it("handles 'db:' prefixed methods (TASK_2026_THOTH_PERSISTENCE_HARDENING)", async () => {
    handler.registerMethod('db:health', async () => ({
      isOpen: false,
    }));

    const response = await handler.handleMessage({
      method: 'db:health',
      params: {},
      correlationId: 'db-health',
    });

    expect(response.success).toBe(true);
    expect(response.errorCode).toBeUndefined();
  });
});

describe('RpcHandler.handleMessage — slow-handler warning (TASK_2026_323)', () => {
  let logger: {
    debug: jest.Mock;
    info: jest.Mock;
    warn: jest.Mock;
    error: jest.Mock;
  };
  let addBreadcrumb: jest.Mock;

  /**
   * Builds a handler whose slow threshold is driven by the env var, so the
   * tests can pick a bound low enough to cross with a real `await` rather than
   * faking the clock. `slowWarnMs` is read in the field initialiser, so the env
   * var must be set BEFORE construction — hence a factory, not a shared
   * instance from `beforeEach`.
   */
  const buildHandler = (thresholdMs: number, withTracer = true): RpcHandler => {
    process.env['PTAH_RPC_SLOW_WARN_MS'] = String(thresholdMs);
    return new RpcHandler(
      logger as unknown as ConstructorParameters<typeof RpcHandler>[0],
      undefined,
      withTracer
        ? ({
            addBreadcrumb,
            startSpan: jest.fn(),
          } as unknown as ConstructorParameters<typeof RpcHandler>[2])
        : undefined,
    );
  };

  beforeEach(() => {
    logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    addBreadcrumb = jest.fn();
  });

  afterEach(() => {
    delete process.env['PTAH_RPC_SLOW_WARN_MS'];
  });

  it('warns with method and duration when a handler exceeds the threshold', async () => {
    // Threshold 0.0001 ms: any real handler crosses it, so the assertion does
    // not depend on how fast the machine running the suite happens to be.
    const handler = buildHandler(0.0001);
    handler.registerMethod('memory:search', async () => ({ hits: [] }));

    const response = await handler.handleMessage({
      method: 'memory:search',
      params: {},
      correlationId: 'slow-1',
    });

    expect(response.success).toBe(true);
    const slowWarning = logger.warn.mock.calls.find(
      (call) => call[0] === '[RPC] slow handler',
    );
    expect(slowWarning).toBeDefined();
    expect(slowWarning?.[1]).toEqual(
      expect.objectContaining({ method: 'memory:search' }),
    );
    expect(
      (slowWarning?.[1] as { durationMs: number }).durationMs,
    ).toBeGreaterThanOrEqual(0);
  });

  it('stays quiet for a handler under the threshold', async () => {
    const handler = buildHandler(60_000);
    handler.registerMethod('session:list', async () => ({ sessions: [] }));

    await handler.handleMessage({
      method: 'session:list',
      params: {},
      correlationId: 'fast-1',
    });

    expect(
      logger.warn.mock.calls.filter((call) => call[0] === '[RPC] slow handler'),
    ).toHaveLength(0);
    expect(addBreadcrumb).not.toHaveBeenCalled();
  });

  it('marks the method in flight for the hang log while its handler runs, success or throw', async () => {
    const handler = buildHandler(60_000);
    let duringHandler = '';
    handler.registerMethod('chat:continue', async () => {
      duringHandler = hangBreadcrumbs.snapshot()['rpcInFlight'];
      throw new Error('boom');
    });

    await handler.handleMessage({
      method: 'chat:continue',
      params: {},
      correlationId: 'crumb-1',
    });

    expect(duringHandler).toMatch(/^chat:continue@/);
    expect(hangBreadcrumbs.snapshot()['rpcInFlight']).toBe('');
  });

  it('warns even when the slow handler throws', async () => {
    const handler = buildHandler(0.0001);
    handler.registerMethod('chat:sendMessage', async () => {
      throw new Error('boom');
    });

    const response = await handler.handleMessage({
      method: 'chat:sendMessage',
      params: {},
      correlationId: 'slow-throw',
    });

    expect(response.success).toBe(false);
    expect(
      logger.warn.mock.calls.some((call) => call[0] === '[RPC] slow handler'),
    ).toBe(true);
  });

  it('records a tracer breadcrumb when a tracer is injected', async () => {
    const handler = buildHandler(0.0001);
    handler.registerMethod('workspace:analyze', async () => ({}));

    await handler.handleMessage({
      method: 'workspace:analyze',
      params: {},
      correlationId: 'trace-1',
    });

    expect(addBreadcrumb).toHaveBeenCalledWith(
      'rpc',
      'slow handler',
      expect.objectContaining({
        method: 'workspace:analyze',
        correlationId: 'trace-1',
      }),
    );
  });

  it('still warns when no tracer is registered', async () => {
    const handler = buildHandler(0.0001, false);
    handler.registerMethod('workspace:analyze', async () => ({}));

    await handler.handleMessage({
      method: 'workspace:analyze',
      params: {},
      correlationId: 'no-tracer',
    });

    expect(
      logger.warn.mock.calls.some((call) => call[0] === '[RPC] slow handler'),
    ).toBe(true);
    expect(addBreadcrumb).not.toHaveBeenCalled();
  });
});
