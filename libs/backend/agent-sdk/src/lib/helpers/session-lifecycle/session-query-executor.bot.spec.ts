/**
 * SessionQueryExecutor — bot permission level on resume (Bots phase 2b, B3b).
 *
 * Verifies that resuming a bot session without an explicit `permissionLevel`
 * uses the bot policy's initial level (`ask` or `yolo`), never the global
 * `SdkPermissionHandler.getPermissionLevel()` (which could be `yolo` or
 * `auto-edit` from interactive settings).
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  AuthEnv,
  ISdkPermissionHandler,
  PermissionLevel,
  SessionId,
} from '@ptah-extension/shared';
import { SessionQueryExecutor } from './session-query-executor.service';
import type { SdkMessageFactory } from '../sdk-message-factory';
import type { SdkModuleLoader } from '../sdk-module-loader';
import type { SdkQueryOptionsBuilder } from '../sdk-query-options-builder';
import type { SdkQueryRunner } from '../sdk-query-runner.service';
import type {
  SDKUserMessage,
  Query,
} from '../../types/sdk-types/claude-sdk.types';
import { SessionRegistry } from './session-registry.service';
import { SessionStreamPump } from './session-stream-pump.service';
import { emptySections } from './first-call-metrics';

function makeLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
  } as unknown as Logger;
}

function emptyAsyncIterable<T>(): AsyncIterable<T> {
  return {
    async *[Symbol.asyncIterator]() {
      // Intentionally empty.
    },
  };
}

function makeHarness(
  options: {
    globalPermissionLevel?: PermissionLevel;
    botInitialLevel?: 'ask' | 'yolo';
  } = {},
) {
  const logger = makeLogger();
  const registry = new SessionRegistry(logger);
  const globalLevel = options.globalPermissionLevel ?? 'yolo';

  const permissionHandler = {
    getPermissionLevel: jest.fn().mockReturnValue(globalLevel),
    cleanupPendingPermissions: jest.fn(),
    getPendingPermissionCount: () => 0,
  } as unknown as ISdkPermissionHandler;

  const queryFn = jest.fn();
  const moduleLoader = {
    getQueryFunction: jest.fn().mockResolvedValue(queryFn),
  } as unknown as SdkModuleLoader;

  let capturedLevelResolver: (() => PermissionLevel) | undefined;
  const buildSpy = jest
    .fn()
    .mockImplementation(
      async (input: {
        permissionMode?: string;
        permissionLevelResolver?: () => PermissionLevel;
      }) => {
        capturedLevelResolver = input.permissionLevelResolver;
        return {
          options: {
            model: 'claude-sonnet-4',
            cwd: '/tmp/bot-ws',
            permissionMode: input.permissionMode,
            settingSources: ['project', 'local'],
            env: {} as AuthEnv,
          },
          firstCallSections: emptySections(),
          prompt: emptyAsyncIterable<SDKUserMessage>(),
          ...(options.botInitialLevel
            ? { botInitialLevel: options.botInitialLevel }
            : {}),
        } as const;
      },
    );

  const resolveBotInitialLevelSpy = jest
    .fn()
    .mockResolvedValue(options.botInitialLevel);

  const queryOptionsBuilder = {
    build: buildSpy,
    resolveBotInitialLevel: resolveBotInitialLevelSpy,
  } as unknown as SdkQueryOptionsBuilder;

  const messageFactory = {
    createUserMessage: jest.fn(async ({ content, sessionId }) => ({
      type: 'user',
      session_id: String(sessionId),
      message: { role: 'user', content },
      parent_tool_use_id: null,
    })),
  } as unknown as SdkMessageFactory;

  const streamPump = new SessionStreamPump(logger, registry, messageFactory);
  const sendMessageSpy = jest.spyOn(streamPump, 'sendMessage');
  const sdkQuery = {
    next: jest.fn().mockResolvedValue({ done: true, value: undefined }),
    return: jest.fn().mockResolvedValue({ done: true, value: undefined }),
    throw: jest.fn(),
    interrupt: jest.fn().mockResolvedValue(undefined),
    streamInput: jest.fn().mockResolvedValue(undefined),
    [Symbol.asyncIterator]() {
      return this;
    },
  } as unknown as Query;

  const queryRunner = {
    invokeWithLoadedQuery: jest.fn().mockReturnValue({ sdkQuery }),
  } as unknown as SdkQueryRunner;

  const executor = new SessionQueryExecutor(
    logger,
    registry,
    streamPump,
    permissionHandler,
    moduleLoader,
    queryOptionsBuilder,
    messageFactory,
    () => ({}),
    queryRunner,
  );

  return {
    executor,
    registry,
    buildSpy,
    resolveBotInitialLevelSpy,
    queryFn,
    queryRunner,
    sendMessageSpy,
    getCapturedLevel: () => capturedLevelResolver?.(),
  };
}

describe('SessionQueryExecutor — bot resume permission level', () => {
  it('uses bot policy level (ask) instead of global yolo on resume when permissionLevel is omitted', async () => {
    const h = makeHarness({
      globalPermissionLevel: 'yolo',
      botInitialLevel: 'ask',
    });

    await h.executor.executeQuery({
      sessionId: 'sdk-sess-1' as SessionId,
      resumeSessionId: 'sdk-sess-1',
      sessionConfig: {
        model: 'claude-sonnet-4',
        projectPath: '/tmp/bot-ws',
        botId: 'bot-1',
      },
    });

    expect(h.resolveBotInitialLevelSpy).toHaveBeenCalledTimes(1);
    expect(h.buildSpy).toHaveBeenCalledWith(
      expect.objectContaining({ permissionMode: 'default' }),
    );
    expect(h.getCapturedLevel()).toBe('ask');
    expect(h.registry.find('sdk-sess-1')?.permissionLevel).toBe('ask');
  });

  it('uses bot policy level (yolo) instead of global ask on resume when policy allows auto', async () => {
    const h = makeHarness({
      globalPermissionLevel: 'ask',
      botInitialLevel: 'yolo',
    });

    await h.executor.executeQuery({
      sessionId: 'sdk-sess-2' as SessionId,
      resumeSessionId: 'sdk-sess-2',
      sessionConfig: {
        model: 'claude-sonnet-4',
        projectPath: '/tmp/bot-ws',
        botId: 'bot-1',
      },
    });

    expect(h.buildSpy).toHaveBeenCalledWith(
      expect.objectContaining({ permissionMode: 'default' }),
    );
    expect(h.getCapturedLevel()).toBe('yolo');
    expect(h.registry.find('sdk-sess-2')?.permissionLevel).toBe('yolo');
  });

  it('honors an explicit permissionLevel on resume when supplied by the caller', async () => {
    const h = makeHarness({
      globalPermissionLevel: 'ask',
      botInitialLevel: 'ask',
    });

    await h.executor.executeQuery({
      sessionId: 'sdk-sess-3' as SessionId,
      resumeSessionId: 'sdk-sess-3',
      permissionLevel: 'yolo',
      sessionConfig: {
        model: 'claude-sonnet-4',
        projectPath: '/tmp/bot-ws',
        botId: 'bot-1',
      },
    });

    expect(h.resolveBotInitialLevelSpy).not.toHaveBeenCalled();
    expect(h.getCapturedLevel()).toBe('yolo');
  });

  it('falls back to global permission level for ordinary sessions on resume', async () => {
    const h = makeHarness({
      globalPermissionLevel: 'auto-edit',
      botInitialLevel: undefined,
    });

    await h.executor.executeQuery({
      sessionId: 'ordinary-sess' as SessionId,
      resumeSessionId: 'ordinary-sess',
      sessionConfig: {
        model: 'claude-sonnet-4',
        projectPath: '/tmp/bot-ws',
      },
    });

    expect(h.buildSpy).toHaveBeenCalledWith(
      expect.objectContaining({ permissionMode: 'acceptEdits' }),
    );
    expect(h.getCapturedLevel()).toBe('auto-edit');
  });

  it('Major 3: aborts query invocation and cleans up the registered record when checkBeforeDispatch rejects after preparation awaits', async () => {
    const h = makeHarness({
      globalPermissionLevel: 'ask',
      botInitialLevel: 'ask',
    });
    (h.queryRunner.invokeWithLoadedQuery as jest.Mock).mockImplementationOnce(
      (
        fn: (args: { prompt: unknown; options: unknown }) => unknown,
        prompt: unknown,
        options: unknown,
      ) => ({
        sdkQuery: fn({ prompt, options }),
      }),
    );

    let releasePrep!: () => void;
    const prepGate = new Promise<void>((resolve) => {
      releasePrep = resolve;
    });
    h.resolveBotInitialLevelSpy.mockImplementationOnce(async () => {
      // Record is already pre-registered in the registry while preparation awaits.
      expect(h.registry.find('tab-bot-cancel')).toBeDefined();
      await prepGate;
      return 'ask';
    });

    let cancelled = false;
    const execPromise = h.executor.executeQuery({
      sessionId: 'tab-bot-cancel' as SessionId,
      sessionConfig: {
        model: 'claude-sonnet-4',
        projectPath: '/tmp/bot-ws',
        botId: 'bot-1',
      },
      initialPrompt: { content: 'Hello bot', files: [], images: [] },
      checkBeforeDispatch: () => {
        if (cancelled) {
          throw new Error('Bot session start was cancelled.');
        }
      },
    });

    for (
      let i = 0;
      i < 20 && !h.resolveBotInitialLevelSpy.mock.calls.length;
      i++
    ) {
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(h.registry.find('tab-bot-cancel')).toBeDefined();
    cancelled = true;
    releasePrep();

    await expect(execPromise).rejects.toThrow(
      'Bot session start was cancelled.',
    );
    expect(h.queryFn).not.toHaveBeenCalled();
    expect(h.registry.find('tab-bot-cancel')).toBeUndefined();
  });

  it('skips sending false-cancellation recovery continuations for bot-marked sessions', async () => {
    const h = makeHarness({
      globalPermissionLevel: 'ask',
      botInitialLevel: 'ask',
    });

    const run = await h.executor.executeQuery({
      sessionId: 'bot-guard-sess' as SessionId,
      sessionConfig: {
        model: 'claude-sonnet-4',
        projectPath: '/tmp/bot-ws',
        botId: 'bot-1',
      },
    });

    run.onMessage({
      type: 'user',
      session_id: 'bot-guard-sess',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_1',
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
    } as never);
    await run.onMessage({
      type: 'result',
      subtype: 'success',
      session_id: 'bot-guard-sess',
    } as never);

    expect(h.sendMessageSpy).not.toHaveBeenCalled();
  });
});
