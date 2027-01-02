import 'reflect-metadata';
import type {
  AISessionConfig,
  AuthEnv,
  ISdkPermissionHandler,
  PermissionLevel,
  SessionId,
} from '@ptah-extension/shared';
import type {
  Logger,
  SubagentRegistryService,
} from '@ptah-extension/vscode-core';
import type { IModelResolver } from '../../auth-env.port';
import { createEditFence, withRemoteQuery } from '../../remote-admission';
import type { RemoteQueryBinding } from '../../remote-admission.types';
import type { Options } from '../../types/sdk-types/claude-sdk.types';
import { SdkAdapterEvents } from '../sdk-adapter-events.service';
import type { SdkMessageFactory } from '../sdk-message-factory';
import type { SdkModuleLoader } from '../sdk-module-loader';
import type { SdkQueryOptionsBuilder } from '../sdk-query-options-builder';
import type { SdkQueryRunner } from '../sdk-query-runner.service';
import type { SessionEndCallbackRegistry } from '../session-end-callback-registry';
import { emptySections } from './first-call-metrics';
import { SessionControl } from './session-control.service';
import { SessionQueryExecutor } from './session-query-executor.service';
import { SessionRegistry } from './session-registry.service';
import { SessionStreamPump } from './session-stream-pump.service';

const TAB = 'tab_settings' as SessionId;

function makeBinding() {
  const fence = createEditFence();
  return {
    hooks: { PreToolUse: [{ matcher: 'Edit', hooks: [jest.fn()] }] },
    spawn: jest.fn(),
    permissionReached: jest.fn(),
    changeLevel: jest.fn<
      Promise<void>,
      Parameters<RemoteQueryBinding['changeLevel']>
    >((_level, send, settle) => fence.change(send, settle)),
    attachQuery: jest.fn(),
    observe: jest.fn(),
    streamEnded: jest.fn(),
  };
}

function setup(remote: boolean) {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
  } as unknown as Logger;
  const registry = new SessionRegistry(logger);
  const remoteLevelChanged = jest.fn();
  const permissionHandler = {
    cleanupPendingPermissions: jest.fn(),
    remoteLevelChanged,
    getPermissionLevel: jest.fn(() => 'ask'),
    getPendingPermissionCount: () => 0,
  } as unknown as ISdkPermissionHandler;
  const messageFactory = {
    createUserMessage: jest.fn(async ({ content }: { content: string }) => ({
      type: 'user',
      session_id: TAB,
      message: { role: 'user', content },
      parent_tool_use_id: null,
    })),
  } as unknown as SdkMessageFactory;
  const pump = new SessionStreamPump(logger, registry, messageFactory);
  const control = new SessionControl(
    logger,
    registry,
    permissionHandler,
    {
      beginSessionTeardown: jest.fn(),
      endSessionTeardown: jest.fn(),
      markAllInterrupted: jest.fn(),
    } as unknown as SubagentRegistryService,
    { resolve: (model: string) => model } as unknown as IModelResolver,
    { notifyAll: jest.fn() } as unknown as SessionEndCallbackRegistry,
    null,
    null,
    null,
    new SdkAdapterEvents(logger),
  );
  const binding = makeBinding();
  const base = { model: 'model', projectPath: '/tmp/ws' } as AISessionConfig;
  const config = remote
    ? withRemoteQuery(base, binding as unknown as RemoteQueryBinding)
    : base;
  return {
    logger,
    registry,
    permissionHandler,
    remoteLevelChanged,
    messageFactory,
    pump,
    control,
    binding,
    config,
  };
}

function withRecord(remote: boolean) {
  const h = setup(remote);
  const rec = h.registry.register(TAB, h.config, new AbortController());
  rec.permissionLevel = 'ask';
  let applied: string | null = 'high';
  const query = {
    setPermissionMode: jest.fn(async (_mode: string) => undefined),
    applyFlagSettings: jest.fn(
      async ({ effortLevel }: { effortLevel: string | null }) => {
        applied = effortLevel;
      },
    ),
    getSettings: jest.fn(async (): Promise<unknown> => ({
      applied: { effort: applied },
    })),
  };
  rec.query = query as never;
  return { ...h, rec, query };
}

describe('permission level of a session', () => {
  it('applies a raise of a local session at once and a remote one after the answer', async () => {
    for (const remote of [false, true]) {
      const h = withRecord(remote);
      let acknowledge = (): void => undefined;
      h.query.setPermissionMode.mockImplementationOnce(
        () =>
          new Promise<undefined>((resolve) => {
            acknowledge = () => resolve(undefined);
          }),
      );
      const change = h.control.setSessionPermissionLevel(TAB, 'yolo');
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(h.query.setPermissionMode).toHaveBeenCalled();
      expect(h.rec.permissionLevel).toBe(remote ? 'ask' : 'yolo');
      acknowledge();
      await change;
      expect(h.rec.permissionLevel).toBe('yolo');
      expect(h.binding.changeLevel).toHaveBeenCalledTimes(remote ? 1 : 0);
    }
  });

  it.each([false, true])(
    'applies a lower level at once while the SDK has not answered (remote: %s)',
    async (remote) => {
      const h = withRecord(remote);
      h.rec.permissionLevel = 'yolo';
      let acknowledge = (): void => undefined;
      h.query.setPermissionMode.mockImplementationOnce(
        () =>
          new Promise<undefined>((resolve) => {
            acknowledge = () => resolve(undefined);
          }),
      );
      const change = h.control.setSessionPermissionLevel(TAB, 'ask');
      expect(h.rec.permissionLevel).toBe('ask');
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(h.query.setPermissionMode).toHaveBeenCalled();
      expect(h.rec.permissionLevel).toBe('ask');
      acknowledge();
      await change;
      expect(h.rec.permissionLevel).toBe('ask');
    },
  );

  it.each([
    [false, 'yolo', 'plan', 'plan'],
    [false, 'yolo', 'ask', 'ask'],
    [false, 'ask', 'yolo', 'ask'],
    [false, 'auto-edit', 'yolo', 'auto-edit'],
    [true, 'yolo', 'plan', 'plan'],
    [true, 'yolo', 'ask', 'ask'],
    [true, 'ask', 'yolo', 'ask'],
    [true, 'auto-edit', 'yolo', 'auto-edit'],
  ] as const)(
    'keeps the stricter level after a rejected setter (remote: %s, %s to %s)',
    async (remote, from, target, stricter) => {
      const h = withRecord(remote);
      h.rec.permissionLevel = from;
      h.query.setPermissionMode.mockRejectedValueOnce(new Error('rejected'));
      await expect(
        h.control.setSessionPermissionLevel(TAB, target),
      ).rejects.toThrow('rejected');
      expect(h.rec.permissionLevel).toBe(stricter);
    },
  );

  it.each([false, true])(
    'keeps the level of the newer change when an older raise is rejected (remote: %s)',
    async (remote) => {
      const h = withRecord(remote);
      h.rec.permissionLevel = 'auto-edit';
      let fail = (_error: Error): void => undefined;
      h.query.setPermissionMode.mockImplementationOnce(
        () => new Promise<undefined>((_resolve, reject) => (fail = reject)),
      );
      const raise = h.control.setSessionPermissionLevel(TAB, 'yolo');
      const rejected = expect(raise).rejects.toThrow('rejected');
      for (let i = 0; i < 10; i++) await Promise.resolve();
      const newer = h.control.setSessionPermissionLevel(TAB, 'plan');
      expect(h.rec.permissionLevel).toBe('plan');
      fail(new Error('rejected'));
      await rejected;
      await newer;
      expect(h.rec.permissionLevel).toBe('plan');
    },
  );

  it('keeps a lower level that waits behind a raise of a remote session', async () => {
    const h = withRecord(true);
    let acknowledge = (): void => undefined;
    h.query.setPermissionMode.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          acknowledge = () => resolve(undefined);
        }),
    );
    const raise = h.control.setSessionPermissionLevel(TAB, 'yolo');
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const lower = h.control.setSessionPermissionLevel(TAB, 'plan');
    expect(h.rec.permissionLevel).toBe('plan');
    acknowledge();
    await raise;
    expect(h.rec.permissionLevel).toBe('plan');
    await lower;
    expect(h.rec.permissionLevel).toBe('plan');
  });
});

describe('the plan approval of a session', () => {
  it.each([
    [true, 1],
    [false, 0],
  ])(
    'ends with a confirmed level change only (remote: %s)',
    async (remote, calls) => {
      const h = withRecord(remote);
      h.query.setPermissionMode.mockRejectedValueOnce(new Error('rejected'));
      await expect(
        h.control.setSessionPermissionLevel(TAB, 'plan'),
      ).rejects.toThrow('rejected');
      expect(h.remoteLevelChanged).not.toHaveBeenCalled();
      await h.control.setSessionPermissionLevel(TAB, 'plan');
      expect(h.remoteLevelChanged.mock.calls).toEqual(
        Array.from({ length: calls }, () => [TAB]),
      );
    },
  );
});

describe('permission level of a remote session without an answer in time', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  async function late(from: PermissionLevel, to: PermissionLevel) {
    const h = withRecord(true);
    h.rec.permissionLevel = from;
    let answer = (_error?: Error): void => undefined;
    h.query.setPermissionMode.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve, reject) => {
          answer = (error) => (error ? reject(error) : resolve(undefined));
        }),
    );
    const change = h.control.setSessionPermissionLevel(TAB, to);
    const rejected = expect(change).rejects.toThrow('in time');
    await jest.advanceTimersByTimeAsync(0);
    const pending = h.rec.permissionLevel;
    await jest.advanceTimersByTimeAsync(10_000);
    await rejected;
    return {
      ...h,
      pending,
      answer: async (error?: Error) => {
        answer(error);
        await jest.advanceTimersByTimeAsync(0);
      },
    };
  }

  it.each([
    ['ask', 'yolo', 'ask'],
    ['ask', 'auto-edit', 'ask'],
    ['plan', 'ask', 'plan'],
    ['yolo', 'ask', 'ask'],
    ['auto-edit', 'plan', 'plan'],
  ] as const)(
    'keeps the stricter level from %s to %s until the answer',
    async (from, to, stricter) => {
      const h = await late(from, to);
      expect(h.pending).toBe(stricter);
      expect(h.rec.permissionLevel).toBe(stricter);
      await h.answer();
      expect(h.rec.permissionLevel).toBe(to);
    },
  );

  it('keeps the stricter level after a late refusal', async () => {
    const h = await late('yolo', 'ask');
    await h.answer(new Error('rejected'));
    expect(h.rec.permissionLevel).toBe('ask');
  });

  it('goes back to the earlier level after a late refusal of a raise', async () => {
    const h = await late('ask', 'yolo');
    await h.answer(new Error('rejected'));
    expect(h.rec.permissionLevel).toBe('ask');
  });

  it('keeps the stricter level when the next change is refused', async () => {
    const h = await late('yolo', 'ask');
    h.query.setPermissionMode.mockRejectedValueOnce(new Error('rejected'));
    await expect(
      h.control.setSessionPermissionLevel(TAB, 'auto-edit'),
    ).rejects.toThrow('rejected');
    expect(h.rec.permissionLevel).toBe('ask');
  });
});

describe('effort of a session', () => {
  it.each(['high', 'max'] as const)(
    'proves remote effort %s even when the record already contains it',
    async (effort) => {
      const h = withRecord(true);
      h.rec.currentEffort = effort;
      await h.control.setSessionEffort(TAB, effort);
      expect(h.query.applyFlagSettings).toHaveBeenCalledWith({
        effortLevel: effort,
      });
      expect(h.query.getSettings).toHaveBeenCalled();
      expect(h.rec.currentEffort).toBe(effort);
    },
  );

  it('rejects a same-effort remote update when the runtime does not apply it', async () => {
    const h = withRecord(true);
    h.rec.currentEffort = 'max';
    h.query.getSettings.mockResolvedValue({ applied: { effort: 'high' } });
    await expect(h.control.setSessionEffort(TAB, 'max')).rejects.toThrow(
      'high applies',
    );
  });

  it('keeps an unchanged local max out of the flag layer', async () => {
    const h = withRecord(false);
    h.rec.currentEffort = 'max';
    await h.control.setSessionEffort(TAB, 'max');
    expect(h.query.applyFlagSettings).not.toHaveBeenCalled();
    expect(h.query.getSettings).not.toHaveBeenCalled();
  });

  it('sends max unchanged and proves it for a remote session', async () => {
    const h = withRecord(true);
    await h.control.setSessionEffort(TAB, 'max');
    expect(h.query.applyFlagSettings.mock.calls).toEqual([
      [{ effortLevel: 'max' }],
    ]);
    expect(h.query.getSettings).toHaveBeenCalled();
    expect(h.rec.currentEffort).toBe('max');
  });

  it('goes back to the previous tier when another one applies', async () => {
    const h = withRecord(true);
    h.rec.currentEffort = 'high';
    h.query.getSettings.mockResolvedValue({ applied: { effort: 'high' } });
    await expect(h.control.setSessionEffort(TAB, 'max')).rejects.toThrow(
      'high applies',
    );
    expect(h.query.applyFlagSettings).toHaveBeenLastCalledWith({
      effortLevel: 'high',
    });
    expect(h.rec.currentEffort).toBe('high');
  });

  it('keeps the local mapping of max', async () => {
    const h = withRecord(false);
    await h.control.setSessionEffort(TAB, 'max');
    expect(h.query.applyFlagSettings.mock.calls).toEqual([
      [{ effortLevel: 'xhigh' }],
    ]);
    expect(h.query.getSettings).not.toHaveBeenCalled();
  });
});

describe('input of a remote session', () => {
  it.each([
    { queueIntent: 'queue', clientMessageId: 'm' },
    { background: true },
  ])('refuses the queue: %j', async (options) => {
    const h = withRecord(true);
    await expect(
      h.pump.sendMessage(TAB, 'hello', [], [], options as never),
    ).rejects.toMatchObject({ reason: 'busy' });
    expect(h.rec.messageQueue).toEqual([]);
  });

  it('vetoes a host redelivery', async () => {
    const h = withRecord(true);
    const veto = jest.fn();
    await expect(
      h.pump.sendMessage(TAB, 'hello', [], [], {
        automaticContinuation: { veto } as never,
      }),
    ).rejects.toMatchObject({ reason: 'busy' });
    expect(veto).toHaveBeenCalledWith('record');
  });

  it('admits one message and refuses the next one while it is busy', async () => {
    const h = withRecord(true);
    await h.pump.sendMessage(TAB, 'hello');
    await expect(h.pump.sendMessage(TAB, 'again')).rejects.toMatchObject({
      reason: 'busy',
    });
    expect(h.rec.messageQueue).toHaveLength(1);
  });
});

describe('start of a remote query', () => {
  function withExecutor() {
    const h = setup(true);
    const sdkQuery = { interrupt: jest.fn() };
    const canUseTool = jest.fn(async () => ({ behavior: 'allow' }));
    const invoke = jest.fn(
      (_query: unknown, _prompt: unknown, _options: Options) => ({ sdkQuery }),
    );
    const executor = new SessionQueryExecutor(
      h.logger,
      h.registry,
      h.pump,
      h.permissionHandler,
      {
        getQueryFunction: jest.fn().mockResolvedValue(jest.fn()),
      } as unknown as SdkModuleLoader,
      {
        build: jest.fn(async () => ({
          options: {
            model: 'model',
            cwd: '/tmp/ws',
            env: {} as AuthEnv,
            canUseTool,
          },
          firstCallSections: emptySections(),
          prompt: {},
        })),
        resolveBotInitialLevel: jest.fn(),
      } as unknown as SdkQueryOptionsBuilder,
      h.messageFactory,
      () => ({}),
      { invokeWithLoadedQuery: invoke } as unknown as SdkQueryRunner,
    );
    return { ...h, executor, invoke, sdkQuery, canUseTool };
  }

  it('refuses an initial prompt before it registers a session', async () => {
    const h = withExecutor();
    await expect(
      h.executor.executeQuery({
        sessionId: TAB,
        sessionConfig: h.config,
        initialPrompt: { content: 'hello' },
      }),
    ).rejects.toThrow('without an initial prompt');
    expect(h.registry.find(TAB)).toBeUndefined();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it('puts the fence and the spawn on the options and reports the stream', async () => {
    const h = withExecutor();
    const run = await h.executor.executeQuery({
      sessionId: TAB,
      sessionConfig: { ...h.config },
    });
    const options = h.invoke.mock.calls[0][2];
    expect(options.hooks?.PreToolUse?.[0]).toBe(h.binding.hooks.PreToolUse[0]);
    const context = {
      toolUseID: 'edit',
      signal: new AbortController().signal,
    } as never;
    await options.canUseTool?.('Edit', {}, context);
    expect(h.binding.permissionReached).toHaveBeenCalledWith('edit');
    expect(h.canUseTool).toHaveBeenCalledWith('Edit', {}, context);
    const launch = {} as never;
    options.spawnClaudeCodeProcess?.(launch);
    expect(h.binding.spawn).toHaveBeenCalledWith(launch, options.stderr);

    expect(h.binding.attachQuery).toHaveBeenCalledWith(h.sdkQuery);
    const message = { type: 'result', subtype: 'success' } as never;
    await run.onMessage?.(message);
    expect(h.binding.observe).toHaveBeenCalledWith(message);
    run.onStreamEnd?.();
    expect(h.binding.streamEnded).toHaveBeenCalledTimes(1);
  });
});
