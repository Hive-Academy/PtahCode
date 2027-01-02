import 'reflect-metadata';
import fs, { mkdtempSync, rmSync, type WriteStream } from 'node:fs';
import { finished } from 'node:stream/promises';
import os from 'os';
import { join } from 'node:path';
import { container as rootContainer } from 'tsyringe';
import {
  BOTS_TOKENS,
  BotApplicationService,
  BotConversationService,
} from '@ptah-extension/bots';
import {
  AUTH_PROVIDERS_TOKENS,
  OpenRouterPricingService,
} from '@ptah-extension/auth-providers';
import { HARNESS_SYNC_TOKENS } from '@ptah-extension/harness-sync';
import {
  BOT_CHAT_COMMAND_ROUTER_TOKEN,
  BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
  BotChatCommandRouter,
  CHAT_TOKENS,
  HARNESS_TOKENS,
  BotsRpcHandlers,
  registerBotAdapters,
} from '@ptah-extension/rpc-handlers';
import { SETTINGS_TOKENS } from '@ptah-extension/settings-core';
import {
  ContentDownloadService,
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { RepositoryIdentityBackfillService } from '@ptah-extension/usage-analytics';
import {
  PERSISTENCE_TOKENS,
  SqliteBotRepository,
  SqliteBotRunRepository,
  SqliteSessionUsageSink,
  type SqliteConnectionService,
  registerSessionStoreServices,
  registerPersistenceSqliteServices,
} from '@ptah-extension/persistence-sqlite';
import {
  TOKENS,
  type Logger,
  type RpcHandler,
} from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { registerBotsComposition } from './register-bots-composition';
import { CliDIContainer } from './container';
import { PromptCacheService } from '@ptah-extension/agent-generation';
import {
  ProcessStartTimeProbe,
  SDK_TOKENS,
  SessionTurnStateRegistry,
  UNATTENDED_BOT_RUN_ATTENDANCE,
  type SdkPermissionHandler,
} from '@ptah-extension/agent-sdk';
import type { CliWorkspaceProvider } from '@ptah-extension/platform-cli';
// eslint-disable-next-line @nx/enforce-module-boundaries -- Test-only access to an unexported constructor; production exports are outside this batch.
import { SkillsShSourceRootService } from '../../../rpc-handlers/src/lib/skills-sh/skills-sh-source-root.service';

// Keep real service registration, but do not start unrelated background jobs.
jest.mock('@ptah-extension/persistence-sqlite', () => {
  const actual = jest.requireActual<
    typeof import('@ptah-extension/persistence-sqlite')
  >('@ptah-extension/persistence-sqlite');
  return {
    ...actual,
    registerSessionStoreServices: jest.fn(actual.registerSessionStoreServices),
  };
});
jest.mock('@ptah-extension/task-specs', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/task-specs')>(
    '@ptah-extension/task-specs',
  ),
  startTaskSpecsIndex: jest.fn<
    ReturnType<typeof import('@ptah-extension/task-specs').startTaskSpecsIndex>,
    Parameters<typeof import('@ptah-extension/task-specs').startTaskSpecsIndex>
  >(() => ({ dispose: (): void => undefined })),
}));
jest.mock('@ptah-extension/session-organization', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/session-organization')>(
    '@ptah-extension/session-organization',
  ),
  startSessionOrganization: jest.fn<
    ReturnType<
      typeof import('@ptah-extension/session-organization').startSessionOrganization
    >,
    Parameters<
      typeof import('@ptah-extension/session-organization').startSessionOrganization
    >
  >(() => ({ dispose: (): void => undefined })),
}));
jest.mock('@ptah-extension/lane-outcomes', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/lane-outcomes')>(
    '@ptah-extension/lane-outcomes',
  ),
  startAndRegisterLaneOutcomes: jest.fn<
    ReturnType<
      typeof import('@ptah-extension/lane-outcomes').startAndRegisterLaneOutcomes
    >,
    Parameters<
      typeof import('@ptah-extension/lane-outcomes').startAndRegisterLaneOutcomes
    >
  >(() => undefined),
}));
jest.mock('./bootstrap/session-store-migration', () => ({
  runCliSessionStoreMigration: jest.fn(async (): Promise<void> => undefined),
}));

function host(repository = true) {
  const container = rootContainer.createChildContainer();
  const methods = new Map<string, (params: unknown) => Promise<unknown>>();
  container.registerInstance(TOKENS.LOGGER, createMockLogger());
  const logger = container.resolve<Logger>(TOKENS.LOGGER);
  container.registerInstance(TOKENS.RPC_HANDLER, {
    registerMethod: (
      name: string,
      handler: (params: unknown) => Promise<unknown>,
    ) => {
      methods.set(name, handler);
    },
  });
  container.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
    getWorkspaceFolders: () => [],
    getWorkspaceRoot: () => undefined,
  });
  container.registerInstance(PLATFORM_TOKENS.DI_CONTAINER, container);
  container.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS, {
    fetchModels: jest.fn(),
  });
  container.registerInstance(
    AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
    {
      resolveStoredModel: jest.fn(),
      resolveProviderProfileForWorkspace: jest.fn(),
    },
  );
  container.registerInstance(HARNESS_SYNC_TOKENS.SOURCE_RESOLVER, {
    resolve: jest.fn(),
  });
  container.registerInstance(SETTINGS_TOKENS.MODEL_SETTINGS, {
    selectedModel: { get: jest.fn() },
  });
  container.registerInstance(TOKENS.CONFIG_MANAGER, {
    getWithDefault: jest.fn(),
  });
  container.registerInstance(TOKENS.AUTH_SECRETS_SERVICE, {
    getProviderKey: jest.fn(),
  });
  container.registerInstance(TOKENS.AGENT_ADAPTER, {
    isSessionActive: jest.fn(() => false),
    interruptSession: jest.fn(),
    interruptCurrentTurn: jest.fn(),
  });
  container.registerInstance(CHAT_TOKENS.SESSION, {
    startBotSession: jest.fn(),
    continueBotSession: jest.fn(),
  });
  // The bot session host requires it: runs settle only on recorded turn ends.
  container.registerInstance(
    SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY,
    new SessionTurnStateRegistry(),
  );
  // Registered by the SDK services in production. The delegation caller watches
  // it for the end of a caller session, so a stand-in keeps the graph resolvable.
  container.registerInstance(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, {
    find: jest.fn(),
    isBotSession: jest.fn(() => false),
    onRecordRemoved: jest.fn(() => () => undefined),
    onRealSessionIdRebound: jest.fn(() => () => undefined),
  });
  if (repository) {
    container.registerInstance(PERSISTENCE_TOKENS.SQLITE_DB_PATH, ':memory:');
    registerPersistenceSqliteServices(container, logger);
    // The real persistence helper binds the repository; opening the connection is lazy.
    container.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      db: null,
    });
  }
  return { container, logger, methods };
}

describe('CLI bots composition', () => {
  it('resolves all bot tokens and catalog prerequisites with RPC disabled', () => {
    const { container, logger, methods } = host();
    registerBotsComposition(container, logger, false);
    for (const token of [
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS,
      HARNESS_SYNC_TOKENS.SOURCE_RESOLVER,
      PLATFORM_TOKENS.WORKSPACE_PROVIDER,
      TOKENS.CONFIG_MANAGER,
      TOKENS.AUTH_SECRETS_SERVICE,
      // RETENTION_PARTICIPANT is a multi-registration token that the
      // memory curator contributes; this composition alone binds none.
      ...Object.values(BOTS_TOKENS).filter(
        (token) => token !== BOTS_TOKENS.RETENTION_PARTICIPANT,
      ),
      SDK_TOKENS.BOT_RUN_POLICY_PROVIDER,
      SDK_TOKENS.BOT_RUN_ATTENDANCE,
      BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
      BOT_CHAT_COMMAND_ROUTER_TOKEN,
    ]) {
      expect(container.resolve(token)).toBeDefined();
    }
    // The chat handlers require the router; the composition must bind it.
    expect(container.resolve(BOT_CHAT_COMMAND_ROUTER_TOKEN)).toBeInstanceOf(
      BotChatCommandRouter,
    );
    expect(container.isRegistered(BOTS_TOKENS.RETENTION_PARTICIPANT)).toBe(
      false,
    );
    expect(container.resolve(BOTS_TOKENS.APPLICATION)).toBeInstanceOf(
      BotApplicationService,
    );
    expect(container.resolve(BOTS_TOKENS.CONVERSATION)).toBeInstanceOf(
      BotConversationService,
    );
    expect(container.resolve(PERSISTENCE_TOKENS.BOT_REPOSITORY)).toBeInstanceOf(
      SqliteBotRepository,
    );
    expect(
      container.resolve(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY),
    ).toBeInstanceOf(SqliteBotRunRepository);
    expect(methods.size).toBe(0);
    expect(container.isRegistered(BotsRpcHandlers)).toBe(false);
  });

  it.each(['repository', 'application'] as const)(
    'starts and registers methods with an unbound %s; resolution fails only on invocation',
    async (missing) => {
      const { container, logger, methods } = host(false);
      expect(() =>
        registerBotsComposition(container, logger, true),
      ).not.toThrow();
      // A sibling of the composed host has no application registration and
      // cannot inherit it. The handler still resolves lazily on invocation.
      const unbound = rootContainer.createChildContainer();
      const handler =
        missing === 'application'
          ? new BotsRpcHandlers(
              container.resolve<RpcHandler>(TOKENS.RPC_HANDLER),
              () =>
                unbound.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION),
              container.resolve<IWorkspaceProvider>(
                PLATFORM_TOKENS.WORKSPACE_PROVIDER,
              ),
              logger,
              {
                resolveConversation: () =>
                  unbound.resolve<BotConversationService>(
                    BOTS_TOKENS.CONVERSATION,
                  ),
                source: 'cli',
              },
            )
          : container.resolve(BotsRpcHandlers);
      if (missing === 'application') {
        expect(unbound.isRegistered(BOTS_TOKENS.APPLICATION, true)).toBe(false);
        expect(container.isRegistered(BOTS_TOKENS.APPLICATION)).toBe(true);
      }
      expect(() => handler.register()).not.toThrow();
      expect([...methods.keys()]).toEqual([...BotsRpcHandlers.METHODS]);
      expect(methods.size).toBe(19);
      const list = methods.get('bots:list');
      if (!list) throw new Error('bots:list was not registered');
      await expect(
        list({ workspaceRoot: process.cwd(), scopeFilter: 'all' }),
      ).rejects.toMatchObject({ errorCode: 'PERSISTENCE_UNAVAILABLE' });
      const status = methods.get('bots:status');
      if (!status) throw new Error('bots:status was not registered');
      await expect(
        status({
          botId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          workspaceRoot: process.cwd(),
        }),
      ).rejects.toMatchObject({ errorCode: 'PERSISTENCE_UNAVAILABLE' });
    },
  );

  it.each([false, true])(
    'keeps one harness health subscription and one owner disposal (RPC=%s)',
    async (enableRpc) => {
      const { container, logger } = host();
      const dispose = jest.fn();
      const onHealth = jest.fn();
      class ReconcilerOwner {
        onHealth = onHealth;
        dispose = dispose;
      }
      container.registerSingleton(
        HARNESS_SYNC_TOKENS.RECONCILER,
        ReconcilerOwner,
      );
      container.registerInstance(HARNESS_SYNC_TOKENS.PROPAGATION, {});
      container.registerInstance(HARNESS_SYNC_TOKENS.BLOCKED_REPAIR, {});
      registerBotsComposition(container, logger, enableRpc);
      const first = container.resolve(HARNESS_TOKENS.HEALTH);
      expect(container.resolve(HARNESS_TOKENS.HEALTH)).toBe(first);
      expect(onHealth).toHaveBeenCalledTimes(1);
      await container.dispose();
      expect(dispose).toHaveBeenCalledTimes(1);
    },
  );

  it('resolves the application at request time and forwards failures to the host logger', async () => {
    const { container, logger, methods } = host(false);
    const error = jest.spyOn(logger, 'error');
    registerBotsComposition(container, logger, true);
    container.registerInstance(BOTS_TOKENS.WORKSPACE_AUTHORIZATION, {
      authorize: async (root: string) => root,
    });
    container.resolve(BotsRpcHandlers).register();
    const failure = new Error('test application failure');
    container.registerInstance(BOTS_TOKENS.APPLICATION, {
      list: async () => {
        throw failure;
      },
    });
    const list = methods.get('bots:list');
    if (!list) throw new Error('bots:list was not registered');
    await expect(list({ workspaceRoot: process.cwd() })).rejects.toThrow(
      'Bot request failed.',
    );
    expect(error).toHaveBeenCalledWith('Bot RPC request failed', failure);

    const botId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const convId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const runId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const message = jest.fn().mockResolvedValue({
      conversation: {
        id: convId,
        botId,
        botName: 'CLI Bot',
        workspaceRoot: process.cwd(),
        phase: 'idle',
        currentRevision: 1,
        activeRun: null,
        queued: [],
        activeLink: null,
        rolloverPrompt: null,
        lastRolloverFailure: null,
      },
      run: {
        id: runId,
        sequence: 1,
        kind: 'message',
        source: 'cli',
        state: 'queued',
        prompt: 'hello',
        botName: 'Review',
        revision: 1,
        config: null,
        steersRunId: null,
        sessionId: null,
        error: null,
        queuedAt: 1,
        startedAt: null,
        endedAt: null,
      },
    });
    container.registerInstance(BOTS_TOKENS.CONVERSATION, { message });
    const send = methods.get('bots:message');
    if (!send) throw new Error('bots:message was not registered');
    await send({
      botId,
      workspaceRoot: process.cwd(),
      prompt: 'hello',
      clientMessageId: '11111111-1111-4111-8111-111111111111',
      mode: 'queue',
    });
    expect(message).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceRoot: process.cwd(),
        prompt: 'hello',
        mode: 'queue',
      }),
      'cli',
      'cli',
    );
  });

  describe('chat:continue on a bot tab through the composed router', () => {
    const botId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const sessionId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const tabId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

    function routeContinue(
      container: ReturnType<typeof host>['container'],
      voice: boolean,
    ) {
      const message = jest.fn().mockResolvedValue({
        conversation: {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          botId,
          botName: 'CLI Bot',
          workspaceRoot: process.cwd(),
          phase: 'working',
          currentRevision: 1,
          activeRun: null,
          queued: [],
          activeLink: null,
          rolloverPrompt: null,
          lastRolloverFailure: null,
        },
        run: {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          state: 'queued',
        },
      });
      // Ownership comes from the stores in production; a fixed owned answer
      // isolates the run source and channel the host records.
      container.registerInstance(BOT_SESSION_OWNERSHIP_GUARD_TOKEN, {
        inspectOwnership: async () => ({
          owned: true,
          botId,
          workspaceRoot: process.cwd(),
          conversationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          linkId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
          linkTabId: tabId,
          linkKind: 'direct',
          lookupFailed: false,
          conflicting: false,
        }),
        assertCanStartOrdinaryChat: async () => ({ degradedFreshStart: false }),
      });
      container.registerInstance(BOTS_TOKENS.CONVERSATION, { message });
      const router = container.resolve<BotChatCommandRouter>(
        BOT_CHAT_COMMAND_ROUTER_TOKEN,
      );
      return {
        message,
        routed: router.route(
          'chat:continue',
          { sessionId, tabId },
          {
            sessionId: sessionId as never,
            tabId,
            prompt: 'hello',
            clientMessageId: '11111111-1111-4111-8111-111111111111',
            ...(voice ? { voice: true } : {}),
          },
          { kind: 'desktop' },
        ),
      };
    }

    it.each([false, true])(
      'records source cli and channel cli from the CLI composition (voice=%s)',
      async (voice) => {
        const { container, logger } = host();
        registerBotsComposition(container, logger, false);
        const { message, routed } = routeContinue(container, voice);
        await expect(routed).resolves.toMatchObject({ kind: 'handled' });
        expect(message).toHaveBeenCalledTimes(1);
        expect(message).toHaveBeenCalledWith(
          expect.objectContaining({ botId, prompt: 'hello', mode: 'queue' }),
          'cli',
          'cli',
        );
      },
    );

    it.each([
      [false, 'tab'],
      [true, 'voice'],
    ] as const)(
      'keeps the desktop source and channel by default (voice=%s)',
      async (voice, channel) => {
        const { container } = host();
        registerBotAdapters(container);
        const { message, routed } = routeContinue(container, voice);
        await expect(routed).resolves.toMatchObject({ kind: 'handled' });
        expect(message).toHaveBeenCalledWith(
          expect.objectContaining({ botId, mode: 'queue' }),
          'ui',
          channel,
        );
      },
    );
  });

  describe('real CLI container bootstrap', () => {
    let temporaryDirectory: string;
    let outputStreams: WriteStream[];
    let previousDbPath: string | undefined;
    let previousSessionsDbPath: string | undefined;
    let previousSettingsDirectory: string | undefined;

    beforeEach(() => {
      // Pricing warmup is unrelated to composition and would fetch a live catalog.
      jest
        .spyOn(OpenRouterPricingService.prototype, 'fetchAndRegister')
        .mockResolvedValue([]);
      // Fail the case if another startup path attempts a fetch, without networking.
      jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(
          new Error('Network requests are disabled in composition tests'),
        );
      outputStreams = [];
      const createWriteStream = fs.createWriteStream;
      jest.spyOn(fs, 'createWriteStream').mockImplementation((...args) => {
        const stream = createWriteStream(...args);
        outputStreams.push(stream);
        return stream;
      });
      temporaryDirectory = mkdtempSync(
        join(os.tmpdir(), 'ptah-bots-composition-'),
      );
      previousDbPath = process.env['PTAH_DB_PATH'];
      previousSessionsDbPath = process.env['PTAH_SESSIONS_DB_PATH'];
      previousSettingsDirectory = process.env['PTAH_SETTINGS_DIR'];
      process.env['PTAH_SETTINGS_DIR'] = temporaryDirectory;
      jest.mocked(registerSessionStoreServices).mockClear();
      jest
        .spyOn(SqliteSessionUsageSink.prototype, 'startFinalizer')
        .mockImplementation(() => undefined);
      process.env['PTAH_DB_PATH'] = join(temporaryDirectory, 'ptah.sqlite');
      process.env['PTAH_SESSIONS_DB_PATH'] = join(
        temporaryDirectory,
        'sessions.sqlite',
      );
      // Some host adapters derive cache and content paths from the home directory.
      jest.spyOn(os, 'homedir').mockReturnValue(temporaryDirectory);
      // CLI's real file-manager adapter lacks disposeWatcher. This test never
      // starts prompt-cache watchers; isolate its unrelated shutdown defect.
      jest
        .spyOn(PromptCacheService.prototype, 'dispose')
        .mockImplementation(() => undefined);
      jest
        .spyOn(ContentDownloadService.prototype, 'ensureContent')
        .mockRejectedValue(
          new Error('Content downloads are disabled in composition tests'),
        );
      jest
        .spyOn(RepositoryIdentityBackfillService.prototype, 'start')
        .mockImplementation(() => undefined);
    });

    afterEach(async () => {
      const container = CliDIContainer.activeContainer;
      try {
        if (container?.isRegistered(PLATFORM_TOKENS.WORKSPACE_PROVIDER)) {
          container
            .resolve<CliWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
            .fileSettings.disposeCrossProcessWatch();
        }
        CliDIContainer.flushSync();
        CliDIContainer.disposeDiagnostics();
        await CliDIContainer.disposeHostRuntime();
        if (container?.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION)) {
          container
            .resolve<SqliteConnectionService>(
              PERSISTENCE_TOKENS.SQLITE_CONNECTION,
            )
            .close();
        }
        for (const result of jest.mocked(registerSessionStoreServices).mock
          .results) {
          if (result.type === 'return') result.value.database.close();
        }
        await container?.dispose();
        for (const stream of outputStreams) {
          if (!stream.writableEnded) stream.end();
          await finished(stream);
        }
        expect(globalThis.fetch).not.toHaveBeenCalled();
      } finally {
        jest.restoreAllMocks();
        if (previousDbPath === undefined) delete process.env['PTAH_DB_PATH'];
        else process.env['PTAH_DB_PATH'] = previousDbPath;
        if (previousSessionsDbPath === undefined)
          delete process.env['PTAH_SESSIONS_DB_PATH'];
        else process.env['PTAH_SESSIONS_DB_PATH'] = previousSessionsDbPath;
        if (previousSettingsDirectory === undefined)
          delete process.env['PTAH_SETTINGS_DIR'];
        else process.env['PTAH_SETTINGS_DIR'] = previousSettingsDirectory;
        // `container.dispose()` above already awaits every DI-tracked
        // disposable (including the harness health reconciler), but a
        // reconcile pass can still be mid-write to `temporaryDirectory`
        // (userDataPath) a tick after its unsubscribe resolves. Retry with a
        // real delay rather than failing on the first `ENOTEMPTY`.
        rmSync(temporaryDirectory, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      }
    });

    it.each(['minimal', 'full'] as const)(
      'resolves bots and harness services from the %s CLI container',
      async (bootstrapMode) => {
        const child = rootContainer.createChildContainer();
        // Prebind metadata-sensitive constructors before full-mode RPC setup.
        child.register(SkillsShSourceRootService, {
          useFactory: (c) =>
            new SkillsShSourceRootService(
              c.resolve<Logger>(TOKENS.LOGGER),
              temporaryDirectory,
            ),
        });
        child.registerInstance(
          ProcessStartTimeProbe,
          new ProcessStartTimeProbe(),
        );
        jest
          .spyOn(rootContainer, 'createChildContainer')
          .mockReturnValueOnce(child);
        const result = CliDIContainer.setup({
          bootstrapMode,
          userDataPath: temporaryDirectory,
          workspacePath: temporaryDirectory,
          logsPath: join(temporaryDirectory, 'logs'),
        });
        await result.workspaceReady;
        for (const token of [
          ...Object.values(BOTS_TOKENS),
          ...Object.values(HARNESS_TOKENS),
          SDK_TOKENS.BOT_RUN_POLICY_PROVIDER,
          SDK_TOKENS.BOT_RUN_ATTENDANCE,
          BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
          BOT_CHAT_COMMAND_ROUTER_TOKEN,
        ]) {
          expect(result.container.isRegistered(token)).toBe(true);
          if (
            bootstrapMode === 'minimal' &&
            (token === BOTS_TOKENS.SESSION_HOST ||
              token === BOTS_TOKENS.CONVERSATION ||
              token === BOTS_TOKENS.DELEGATION)
          ) {
            continue;
          }
          expect(result.container.resolve(token)).toBeInstanceOf(Object);
        }
        expect(
          result.container.resolve(BOTS_TOKENS.APPLICATION),
        ).toBeInstanceOf(BotApplicationService);
        if (bootstrapMode === 'full') {
          expect(
            result.container.resolve(BOTS_TOKENS.CONVERSATION),
          ).toBeInstanceOf(BotConversationService);
        }
        expect(
          result.container.resolve(PERSISTENCE_TOKENS.BOT_REPOSITORY),
        ).toBeInstanceOf(SqliteBotRepository);
        expect(
          result.container.resolve(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY),
        ).toBeInstanceOf(SqliteBotRunRepository);
        expect(result.container.isRegistered(BotsRpcHandlers)).toBe(
          bootstrapMode === 'full',
        );
        // The host registry replaces the unattended default.
        const attendance = result.container.resolve<object>(
          SDK_TOKENS.BOT_RUN_ATTENDANCE,
        );
        expect(attendance).not.toBe(UNATTENDED_BOT_RUN_ATTENDANCE);
        expect(attendance.constructor.name).toBe('BotRunAttendanceRegistry');
        // The bot providers register after registerSdkServices. The handler
        // injects them once, when its singleton is built, so composition must
        // not build it early (the governor's foreground source used to, on
        // subscription): a bot-lane prompt would then deny every run.
        const handler = result.container.resolve<SdkPermissionHandler>(
          SDK_TOKENS.SDK_PERMISSION_HANDLER,
        );
        expect(handler['botRunAttendance']).toBe(attendance);
        expect(handler['botRunPolicies']).toBe(
          result.container.resolve(SDK_TOKENS.BOT_RUN_POLICY_PROVIDER),
        );
        expect(handler['callerCapProvider']).toBe(
          result.container.resolve(SDK_TOKENS.CALLER_CAP_PROVIDER),
        );
      },
    );
  });
});
