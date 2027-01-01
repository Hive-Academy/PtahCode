import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { container as rootContainer, type InjectionToken } from 'tsyringe';
import {
  BOTS_TOKENS,
  BOT_DRAFT_TOKENS,
  BotApplicationService,
  BotConversationService,
} from '@ptah-extension/bots';
import { BOT_DRAFT_TOOL_NAMES } from '@ptah-extension/shared';
import {
  BOT_DRAFT_SESSION_LOOKUP_TOKEN,
  BOT_DRAFT_TOOLS_TOKEN,
  BOT_SESSION_PROBE_TOKEN,
  canListBotDraftTools,
  handleBotDraftToolCall,
  type BotDraftToolsPort,
  type BotSessionProbe,
} from '@ptah-extension/vscode-lm-tools';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers-tokens';
import {
  SDK_TOKENS,
  SdkPermissionHandler,
  SessionTurnStateRegistry,
  UNATTENDED_BOT_RUN_ATTENDANCE,
} from '@ptah-extension/agent-sdk';
import { LANE_ROUTING_TOKENS } from '@ptah-extension/lane-routing';
import { registerOutputStyleServices } from '@ptah-extension/output-styles';
import { HARNESS_SYNC_TOKENS } from '@ptah-extension/harness-sync';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  PERSISTENCE_TOKENS,
  registerPersistenceSqliteServices,
  SqliteBotRepository,
  SqliteBotRunRepository,
  SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import {
  BOT_CHAT_COMMAND_ROUTER_TOKEN,
  BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
  BOT_TRANSCRIPT_READER_TOKEN,
  BotChatCommandRouter,
  BotDraftsRpcHandlers,
  BotsRpcHandlers,
  CHAT_TOKENS,
  registerHarnessServices,
} from '@ptah-extension/rpc-handlers';
import { MEMORY_CONTRACT_TOKENS } from '@ptah-extension/memory-contracts';
import { SETTINGS_TOKENS } from '@ptah-extension/settings-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { EXPECTED_RESOLVABLE_TOKENS } from './expected-resolvable';
import { registerBotsComposition } from './register-bots-composition';
import { registerPhase4Handlers } from './phase-4-handlers';

type Method = (params: unknown) => Promise<unknown>;
const collaborators = [
  AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS,
  AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
  HARNESS_SYNC_TOKENS.SOURCE_RESOLVER,
  PLATFORM_TOKENS.WORKSPACE_PROVIDER,
  SETTINGS_TOKENS.MODEL_SETTINGS,
  TOKENS.CONFIG_MANAGER,
  TOKENS.AUTH_SECRETS_SERVICE,
  TOKENS.AGENT_ADAPTER,
  CHAT_TOKENS.SESSION,
];
// RETENTION_PARTICIPANT is a multi-registration token that the memory curator
// contributes (resolved with resolveAll); this composition alone binds none.
const singleBotTokens = Object.values(BOTS_TOKENS).filter(
  (token) => token !== BOTS_TOKENS.RETENTION_PARTICIPANT,
);

// Like container.smoke.spec.ts, register host port fixtures while exercising
// the production persistence, harness, bot adapter and application factories.
function setup(persistence = true) {
  const c = rootContainer.createChildContainer();
  const methods = new Map<string, Method>();
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
  };
  c.registerInstance(TOKENS.LOGGER, logger);
  c.registerInstance(TOKENS.RPC_HANDLER, {
    registerMethod: (name: string, handler: Method) => {
      if (methods.has(name)) throw new Error(`Duplicate method: ${name}`);
      methods.set(name, handler);
    },
  });
  c.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
    getWorkspaceFolders: () => [],
  });
  c.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS, {
    fetchModels: jest.fn(),
  });
  c.registerInstance(
    AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
    {
      resolveStoredModel: jest.fn(),
      resolveProviderProfileForWorkspace: jest.fn(),
    },
  );
  c.registerInstance(HARNESS_SYNC_TOKENS.SOURCE_RESOLVER, {
    resolve: jest.fn(),
  });
  c.registerInstance(SETTINGS_TOKENS.MODEL_SETTINGS, {
    selectedModel: { get: jest.fn() },
  });
  c.registerInstance(TOKENS.CONFIG_MANAGER, { getWithDefault: jest.fn() });
  c.registerInstance(TOKENS.AUTH_SECRETS_SERVICE, {
    getProviderKey: jest.fn(),
  });
  c.registerInstance(TOKENS.AGENT_ADAPTER, {
    isSessionActive: jest.fn(() => false),
    interruptSession: jest.fn(),
    interruptCurrentTurn: jest.fn(),
  });
  c.registerInstance(CHAT_TOKENS.SESSION, {
    startBotSession: jest.fn(),
    continueBotSession: jest.fn(),
  });
  // Registered by the SDK services in production; the bot host requires it.
  c.registerInstance(
    SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY,
    new SessionTurnStateRegistry(),
  );
  // Registered by the SDK services in production. The delegation caller watches
  // it for the end of a caller session, so a stand-in keeps the graph resolvable.
  c.registerInstance(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, {
    find: jest.fn(),
    isBotSession: jest.fn(() => false),
    onRecordRemoved: jest.fn(() => () => undefined),
    onRealSessionIdRebound: jest.fn(() => () => undefined),
  });
  if (persistence) {
    c.registerInstance(PERSISTENCE_TOKENS.SQLITE_DB_PATH, ':memory:');
    registerPersistenceSqliteServices(c, c.resolve<Logger>(TOKENS.LOGGER));
  }
  registerHarnessServices(c);
  return { c, methods, logger, hostLogger: c.resolve<Logger>(TOKENS.LOGGER) };
}

function method(methods: Map<string, Method>, name: string): Method {
  const handler = methods.get(name);
  if (!handler) throw new Error(`Missing method: ${name}`);
  return handler;
}

describe('Electron bots composition (B10)', () => {
  it('boots the real phase 4 registrations and resolves the bots graph', () => {
    const { c, methods, hostLogger } = setup();
    registerOutputStyleServices(c, hostLogger);
    for (const token of [
      LANE_ROUTING_TOKENS.HOST_ROUTING_SETTING,
      LANE_ROUTING_TOKENS.SCOPE_CHECK_SERVICE,
      LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE,
      LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
      SDK_TOKENS.SDK_NEXT_TURN_REMINDER_QUEUE,
      TOKENS.PTAH_API_BUILDER,
    ])
      c.registerInstance(token, {});
    registerPhase4Handlers(c, hostLogger);
    for (const token of [
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS,
      HARNESS_SYNC_TOKENS.SOURCE_RESOLVER,
      PLATFORM_TOKENS.WORKSPACE_PROVIDER,
      TOKENS.CONFIG_MANAGER,
      TOKENS.AUTH_SECRETS_SERVICE,
      BOTS_TOKENS.APPLICATION,
      BOTS_TOKENS.SOURCE_READER,
      BOTS_TOKENS.CATALOG,
      BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
      SDK_TOKENS.BOT_RUN_POLICY_PROVIDER,
      BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
      BOT_CHAT_COMMAND_ROUTER_TOKEN,
    ]) {
      expect(c.resolve(token)).toBeDefined();
    }
    expect(c.isRegistered(BOTS_TOKENS.CONVERSATION)).toBe(true);
    expect(c.isRegistered(BOTS_TOKENS.SESSION_HOST)).toBe(true);
    expect(c.resolve(PERSISTENCE_TOKENS.BOT_REPOSITORY)).toBeInstanceOf(
      SqliteBotRepository,
    );
    expect(c.resolve(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY)).toBeInstanceOf(
      SqliteBotRunRepository,
    );
    expect(c.resolve(BotsRpcHandlers)).toBeInstanceOf(BotsRpcHandlers);
    expect(methods.size).toBe(0);
    c.resolve(BotsRpcHandlers).register();
    expect([...methods.keys()]).toEqual([...BotsRpcHandlers.METHODS]);
    expect(methods.size).toBe(19);
  });

  it('resolves all B05 collaborators and every bot service through production factories', () => {
    const { c, methods, hostLogger } = setup();
    registerBotsComposition(c, hostLogger);
    expect(methods.size).toBe(0);
    c.resolve(BotsRpcHandlers).register();
    for (const token of collaborators) expect(c.resolve(token)).toBeDefined();
    for (const token of [
      ...singleBotTokens,
      SDK_TOKENS.BOT_RUN_POLICY_PROVIDER,
      BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
      BOT_CHAT_COMMAND_ROUTER_TOKEN,
    ]) {
      const service = c.resolve(token);
      expect(service).toBeDefined();
      expect(c.resolve(token)).toBe(service);
    }
    expect(c.resolve(BOTS_TOKENS.APPLICATION)).toBeInstanceOf(
      BotApplicationService,
    );
    expect(c.resolve(BOTS_TOKENS.CONVERSATION)).toBeInstanceOf(
      BotConversationService,
    );
    expect(c.resolve(BotsRpcHandlers)).toBeInstanceOf(BotsRpcHandlers);
  });

  it('overrides the unattended default with the host attendance registry the permission handler and session host share', () => {
    const { c, hostLogger } = setup();
    // Phase 2 (registerSdkServices) binds the default and the lazy handler
    // singleton; phase 4 composes the bots afterwards.
    c.register(SDK_TOKENS.BOT_RUN_ATTENDANCE, {
      useValue: UNATTENDED_BOT_RUN_ATTENDANCE,
    });
    c.registerSingleton(
      SDK_TOKENS.SDK_PERMISSION_HANDLER,
      SdkPermissionHandler,
    );
    c.registerInstance(TOKENS.SUBAGENT_REGISTRY_SERVICE, {
      getToolCallIdByAgentId: jest.fn().mockReturnValue(null),
      get: jest.fn(),
    });
    c.registerInstance(TOKENS.WEBVIEW_MANAGER, {
      sendMessage: jest.fn().mockResolvedValue(true),
    });
    registerBotsComposition(c, hostLogger);

    const attendance = c.resolve<object>(SDK_TOKENS.BOT_RUN_ATTENDANCE);
    expect(attendance).not.toBe(UNATTENDED_BOT_RUN_ATTENDANCE);
    // The registry class is not on the rpc-handlers barrel; check by name.
    expect(attendance.constructor.name).toBe('BotRunAttendanceRegistry');
    expect(c.resolve(SDK_TOKENS.BOT_RUN_ATTENDANCE)).toBe(attendance);
    const handler = c.resolve<SdkPermissionHandler>(
      SDK_TOKENS.SDK_PERMISSION_HANDLER,
    );
    expect(Reflect.get(handler, 'botRunAttendance')).toBe(attendance);
    expect(c.resolve(BOTS_TOKENS.SESSION_HOST)).toHaveProperty(
      'deps.attendance',
      attendance,
    );
  });

  it('composes the bot chat command router that the chat handlers require', () => {
    const { c, hostLogger } = setup();
    expect(c.isRegistered(BOT_CHAT_COMMAND_ROUTER_TOKEN, true)).toBe(false);
    registerBotsComposition(c, hostLogger);
    const router = c.resolve(BOT_CHAT_COMMAND_ROUTER_TOKEN);
    expect(router).toBeInstanceOf(BotChatCommandRouter);
    expect(c.resolve(BOT_CHAT_COMMAND_ROUTER_TOKEN)).toBe(router);
  });

  it('shares the existing connection and repository singleton, without configuring a clock or opening a DB', () => {
    const { c, methods, hostLogger } = setup();
    const configure = jest.spyOn(SqliteBotRepository.prototype, 'configure');
    const open = jest.spyOn(
      SqliteConnectionService.prototype,
      'openAndMigrate',
    );
    registerBotsComposition(c, hostLogger);
    expect(methods.size).toBe(0);
    c.resolve(BotsRpcHandlers).register();
    const connection = c.resolve(PERSISTENCE_TOKENS.SQLITE_CONNECTION);
    const repository = c.resolve(PERSISTENCE_TOKENS.BOT_REPOSITORY);
    const runRepository = c.resolve(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY);
    expect(repository).toBeInstanceOf(SqliteBotRepository);
    expect(runRepository).toBeInstanceOf(SqliteBotRunRepository);
    expect(repository).toHaveProperty('connection', connection);
    expect(c.resolve(PERSISTENCE_TOKENS.SQLITE_CONNECTION)).toBe(connection);
    expect(c.resolve(BOTS_TOKENS.APPLICATION)).toHaveProperty(
      'deps.repository',
      repository,
    );
    expect(configure).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    configure.mockRestore();
    open.mockRestore();
  });

  it('serves exactly nineteen bot methods without resolving application, conversation, or persistence at startup', () => {
    const { c, methods, hostLogger } = setup();
    const resolve = jest.spyOn(c, 'resolve');
    const register = jest.spyOn(c, 'register');
    registerBotsComposition(c, hostLogger);
    expect(methods.size).toBe(0);
    c.resolve(BotsRpcHandlers).register();
    expect(register.mock.calls.map(([token]) => token)).toEqual([
      BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
      BOTS_TOKENS.SOURCE_READER,
      BOTS_TOKENS.CATALOG,
      SDK_TOKENS.BOT_RUN_POLICY_PROVIDER,
      SDK_TOKENS.BOT_RUN_ATTENDANCE,
      SDK_TOKENS.CALLER_CAP_PROVIDER,
      BOTS_TOKENS.DELEGATION_CALLER,
      BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
      BOT_CHAT_COMMAND_ROUTER_TOKEN,
      BOTS_TOKENS.SESSION_HOST,
      BOT_TRANSCRIPT_READER_TOKEN,
      BOTS_TOKENS.APPLICATION,
      BOTS_TOKENS.CONVERSATION,
      BOTS_TOKENS.DELEGATION,
      BOT_DRAFT_TOKENS.CHANGE_NOTIFIER,
      BOT_DRAFT_TOKENS.DESKTOP_CONTROL,
      BOT_DRAFT_TOKENS.BOTS_PORT,
      BOT_DRAFT_TOKENS.SERVICE,
      BotDraftsRpcHandlers,
      BOT_DRAFT_SESSION_LOOKUP_TOKEN,
      BOT_SESSION_PROBE_TOKEN,
      BOT_DRAFT_TOOLS_TOKEN,
      BotsRpcHandlers,
    ]);
    expect([...methods.keys()]).toEqual([...BotsRpcHandlers.METHODS]);
    expect(methods.size).toBe(19);
    for (const token of [
      BOTS_TOKENS.APPLICATION,
      BOTS_TOKENS.CONVERSATION,
      BOTS_TOKENS.SESSION_HOST,
      PERSISTENCE_TOKENS.BOT_REPOSITORY,
      PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY,
      PERSISTENCE_TOKENS.SQLITE_CONNECTION,
    ]) {
      expect(resolve).not.toHaveBeenCalledWith(token);
    }
    expect(
      [...methods.keys()].some((name) => /schedule|trigger/.test(name)),
    ).toBe(false);
  });

  it('serves the six draft methods and binds the tool ports and the change notifier', () => {
    const { c, methods, hostLogger } = setup();
    registerBotsComposition(c, hostLogger);
    c.resolve(BotDraftsRpcHandlers).register();
    expect([...methods.keys()]).toEqual([...BotDraftsRpcHandlers.METHODS]);
    expect(methods.size).toBe(6);
    for (const token of [
      BOT_DRAFT_TOOLS_TOKEN,
      BOT_SESSION_PROBE_TOKEN,
      BOT_DRAFT_SESSION_LOOKUP_TOKEN,
      BOT_DRAFT_TOKENS.CHANGE_NOTIFIER,
    ]) {
      expect(c.isRegistered(token, true)).toBe(true);
    }
  });

  describe('the ptah_bot_* tools in the real desktop composition', () => {
    const chatCaller = {
      sessionId: 'chat-tab-1',
      binding: {
        kind: 'session' as const,
        sessionId: 'chat-tab-1',
        capability: 'privileged' as const,
      },
      capability: 'privileged' as const,
      workspaceRoot: null,
      surface: 'chat' as const,
    };
    const draftCount = (c: ReturnType<typeof setup>['c']): number =>
      (
        c
          .resolve<SqliteConnectionService>(
            PERSISTENCE_TOKENS.SQLITE_CONNECTION,
          )
          .db.prepare('SELECT COUNT(*) AS n FROM bot_drafts')
          .get() as { n: number }
      ).n;
    // The host passes these to the dispatcher the way HttpMcpServerService
    // resolves them: optional, so an unbound token is `undefined`.
    const toolDeps = (c: ReturnType<typeof setup>['c']) => ({
      botDraftTools: c.isRegistered(BOT_DRAFT_TOOLS_TOKEN, true)
        ? c.resolve<BotDraftToolsPort>(BOT_DRAFT_TOOLS_TOKEN)
        : undefined,
      botSessionProbe: c.isRegistered(BOT_SESSION_PROBE_TOKEN, true)
        ? c.resolve<BotSessionProbe>(BOT_SESSION_PROBE_TOKEN)
        : undefined,
      isChildCaller: () => false,
      getParentSessionId: () => null,
    });
    const args = {
      draft: {
        name: 'Review Bot',
        whyBot: 'Reviews.',
        instructions: 'Do it.',
        scope: 'user',
      },
    };

    // The memory owner resolver comes from the memory phase, which this
    // spec does not boot. Without it the probe cannot tell a bot session from
    // a chat session, so it must fail closed.
    const bindProbeDependencies = (c: ReturnType<typeof setup>['c']): void => {
      c.registerInstance(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER, {
        resolveForSession: () => ({ kind: 'user' }),
      });
    };

    it('lists nothing when the probe dependencies are missing', async () => {
      const { c, hostLogger } = setup();
      registerBotsComposition(c, hostLogger);
      await expect(canListBotDraftTools(chatCaller, toolDeps(c))).resolves.toBe(
        false,
      );
    });

    it('lists the five tools for a chat session', async () => {
      const { c, hostLogger } = setup();
      registerBotsComposition(c, hostLogger);
      bindProbeDependencies(c);
      await c
        .resolve<SqliteConnectionService>(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
        .openAndMigrate();
      expect(BOT_DRAFT_TOOL_NAMES).toHaveLength(5);
      expect(await canListBotDraftTools(chatCaller, toolDeps(c))).toBe(true);
    });

    it('does not list or run the tools for a caller that is not a chat session', async () => {
      const { c, hostLogger } = setup();
      registerBotsComposition(c, hostLogger);
      await c
        .resolve<SqliteConnectionService>(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
        .openAndMigrate();
      const lane = { ...chatCaller, agentId: 'lane-1' };
      expect(await canListBotDraftTools(lane, toolDeps(c))).toBe(false);
      for (const name of BOT_DRAFT_TOOL_NAMES) {
        const reply = await handleBotDraftToolCall(
          name,
          name.includes('propose') ? args : {},
          lane,
          toolDeps(c),
        );
        expect(reply.isError).toBe(true);
      }
      expect(draftCount(c)).toBe(0);
    });

    it('writes a draft row for a chat session, and nothing is created', async () => {
      const { c, hostLogger } = setup();
      registerBotsComposition(c, hostLogger);
      bindProbeDependencies(c);
      await c
        .resolve<SqliteConnectionService>(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
        .openAndMigrate();
      const reply = await handleBotDraftToolCall(
        'ptah_bot_propose',
        args,
        chatCaller,
        toolDeps(c),
      );
      expect(reply.isError).toBe(false);
      expect(draftCount(c)).toBe(1);
      const bots = (
        c
          .resolve<SqliteConnectionService>(
            PERSISTENCE_TOKENS.SQLITE_CONNECTION,
          )
          .db.prepare('SELECT COUNT(*) AS n FROM bots')
          .get() as { n: number }
      ).n;
      expect(bots).toBe(0);
    });
  });

  it('registers every method without persistence and resolves storage only on a request', async () => {
    const { c, methods, hostLogger } = setup(false);
    registerBotsComposition(c, hostLogger);
    expect(methods.size).toBe(0);
    c.resolve(BotsRpcHandlers).register();
    expect(methods.size).toBe(19);
    await expect(
      method(methods, 'bots:list')({ workspaceRoot: 'D:/work' }),
    ).rejects.toMatchObject({ errorCode: 'PERSISTENCE_UNAVAILABLE' });
    await expect(
      method(
        methods,
        'bots:status',
      )({
        botId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        workspaceRoot: 'D:/work',
      }),
    ).rejects.toMatchObject({ errorCode: 'PERSISTENCE_UNAVAILABLE' });
    c.registerInstance(BOTS_TOKENS.APPLICATION, {
      list: async () => {
        throw new Error('late application');
      },
    });
    await expect(
      method(methods, 'bots:list')({ workspaceRoot: 'D:/work' }),
    ).rejects.toThrow('Bot request failed.');
    expect(hostLogger.error).toHaveBeenCalled();
  });

  it('supplies the host logger, ui source, and resolves replacement services lazily', async () => {
    const { c, methods, logger, hostLogger } = setup();
    registerBotsComposition(c, hostLogger);
    c.registerInstance(BOTS_TOKENS.WORKSPACE_AUTHORIZATION, {
      authorize: async (root: string) => root,
    });
    expect(methods.size).toBe(0);
    c.resolve(BotsRpcHandlers).register();
    const failure = new Error('host-private detail');
    c.registerInstance(BOTS_TOKENS.APPLICATION, {
      list: async () => {
        throw failure;
      },
    });
    await expect(
      method(methods, 'bots:list')({ workspaceRoot: 'D:/work' }),
    ).rejects.toThrow('Bot request failed.');
    expect(logger.error).toHaveBeenCalledWith(
      'Bot RPC request failed',
      failure,
    );

    const botId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const convId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const runId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const message = jest.fn().mockResolvedValue({
      conversation: {
        id: convId,
        botId,
        botName: 'Test',
        workspaceRoot: 'D:/work',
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
        source: 'ui',
        state: 'queued',
        prompt: 'hello',
        botName: 'Test',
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
    c.registerInstance(BOTS_TOKENS.CONVERSATION, { message });
    await method(
      methods,
      'bots:message',
    )({
      botId,
      workspaceRoot: 'D:/work',
      prompt: 'hello',
      clientMessageId: '11111111-1111-4111-8111-111111111111',
      mode: 'queue',
    });
    expect(message).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceRoot: 'D:/work',
        prompt: 'hello',
        mode: 'queue',
      }),
      'ui',
      'tab',
    );
  });

  it('covers all bot service, adapter, repository tokens and handler in expected-resolvable', () => {
    const { c, methods, hostLogger } = setup();
    registerBotsComposition(c, hostLogger);
    expect(methods.size).toBe(0);
    c.resolve(BotsRpcHandlers).register();
    expect(
      EXPECTED_RESOLVABLE_TOKENS.some(
        ([, value]) => value === BOTS_TOKENS.RETENTION_PARTICIPANT,
      ),
    ).toBe(true);
    for (const token of [
      ...singleBotTokens,
      PERSISTENCE_TOKENS.BOT_REPOSITORY,
      PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY,
      SDK_TOKENS.BOT_RUN_POLICY_PROVIDER,
      SDK_TOKENS.BOT_RUN_ATTENDANCE,
      BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
      BOT_CHAT_COMMAND_ROUTER_TOKEN,
      BotsRpcHandlers,
    ]) {
      expect(
        EXPECTED_RESOLVABLE_TOKENS.some(([, value]) => value === token),
      ).toBe(true);
      expect(c.resolve(token as InjectionToken<unknown>)).toBeDefined();
    }
  });

  it('keeps persistence and memory ownership in phase 2, adapters before chat/session in phase 4, and reconcile after SQLite open', () => {
    const phase2 = readFileSync(
      join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    const phase4 = readFileSync(join(__dirname, 'phase-4-handlers.ts'), 'utf8');
    const helper = readFileSync(
      join(__dirname, 'register-bots-composition.ts'),
      'utf8',
    );
    const bootHeavy = readFileSync(
      join(__dirname, '../activation/boot-heavy-services.ts'),
      'utf8',
    );
    const expectInOrder = (
      source: string,
      first: string,
      second: string,
    ): void => {
      const firstIndex = source.indexOf(first);
      const secondIndex = source.indexOf(second);
      expect(firstIndex).toBeGreaterThanOrEqual(0);
      expect(secondIndex).toBeGreaterThanOrEqual(0);
      expect(firstIndex).toBeLessThan(secondIndex);
    };

    expect(phase2).toContain(
      'registerPersistenceSqliteServices(container, logger)',
    );
    expect(phase2).toContain(
      'registerMemoryCuratorServices(container, logger)',
    );
    expectInOrder(
      phase4,
      'registerHarnessServices(container)',
      'registerBotsComposition(container, logger)',
    );
    expectInOrder(
      phase4,
      'registerBotsComposition(container, logger)',
      'registerChatServices(container)',
    );
    expectInOrder(
      phase4,
      'registerBotsComposition(container, logger)',
      'registerSingleton(ChatRpcHandlers)',
    );
    expectInOrder(
      phase4,
      'registerBotsComposition(container, logger)',
      'registerSingleton(SessionRpcHandlers)',
    );
    expect(helper).not.toContain('.register()');
    expectInOrder(
      helper,
      'registerBotAdapters(container)',
      'registerBotsServices(container, {',
    );
    expectInOrder(
      helper,
      'registerBotsServices(container, {',
      'new BotsRpcHandlers(',
    );
    // Conversation changes are pushed to the renderer, not polled.
    expectInOrder(
      helper,
      'registerBotsServices(container, {',
      'onConversationChanged: createBotConversationChangedBroadcaster(container)',
    );
    // Bot record changes are pushed too, for a conversation panel that is open.
    expectInOrder(
      helper,
      'const onBotChanged = createBotChangedBroadcaster(container)',
      'registerBotDraftAdapters(container, { onBotChanged })',
    );
    expectInOrder(helper, 'new BotsRpcHandlers(', '            onBotChanged,');
    expectInOrder(bootHeavy, 'await bootThothRuntime(', '.reconcile()');
  });
});
