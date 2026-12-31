import 'reflect-metadata';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  BOTS_TOKENS,
  BotApplicationService,
  BotConversationService,
  registerBotsServices,
  type BotHostEvent,
  type BotSessionHostPort,
} from '@ptah-extension/bots';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers';
import { HARNESS_SYNC_TOKENS } from '@ptah-extension/harness-sync';
import { MEMORY_CONTRACT_TOKENS } from '@ptah-extension/memory-contracts';
import {
  MEMORY_TOKENS,
  registerMemoryCuratorServices,
} from '@ptah-extension/memory-curator';
import {
  PERSISTENCE_TOKENS,
  SqliteBotRepository,
  SqliteBotRunRepository,
  registerPersistenceSqliteServices,
  type SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  BotsRpcHandlers,
  CHAT_TOKENS,
  registerBotAdapters,
  registerHarnessServices,
} from '@ptah-extension/rpc-handlers';
import { SETTINGS_TOKENS } from '@ptah-extension/settings-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { registerBotsComposition } from './register-bots-composition';
import { registerThothLibraries } from './thoth/register-thoth-libraries';

jest.mock('./thoth/cli-integrity-worker-factory', () => ({
  CliIntegrityWorkerFactory: class {
    spawn() {
      const exitListeners: Array<(code: number | null) => void> = [];
      return {
        postMessage: (): void => {
          queueMicrotask(() => {
            for (const listener of exitListeners) listener(1);
          });
        },
        on: (event: 'message' | 'exit', cb: (arg: unknown) => void): void => {
          if (event === 'exit') {
            exitListeners.push(cb as (code: number | null) => void);
          }
        },
        kill: (): void => undefined,
      };
    }
  },
}));
jest.mock('@ptah-extension/task-specs', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/task-specs')>(
    '@ptah-extension/task-specs',
  ),
  startTaskSpecsIndex: jest.fn(() => ({ dispose: (): void => undefined })),
}));
jest.mock('@ptah-extension/session-organization', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/session-organization')>(
    '@ptah-extension/session-organization',
  ),
  startSessionOrganization: jest.fn(() => ({ dispose: (): void => undefined })),
}));

type RpcMethod = (params: unknown) => Promise<unknown>;

interface FakeSessionHostControl {
  readonly port: BotSessionHostPort;
  readonly started: string[];
  readonly sent: Array<{ sessionId: string; prompt: string }>;
  readonly interrupted: string[];
  emit: (event: BotHostEvent) => void;
}

function createFakeSessionHost(): FakeSessionHostControl {
  const listeners = new Set<(event: BotHostEvent) => void>();
  const started: string[] = [];
  const sent: Array<{ sessionId: string; prompt: string }> = [];
  const interrupted: string[] = [];

  const port: BotSessionHostPort = {
    resolve: async () => ({
      ok: true,
      runtime: 'claude-sdk',
      providerId: 'claude-cli',
      model: 'claude-sonnet-4-6',
      hostDeny: [],
    }),
    start: async (input) => {
      started.push(input.tabId);
      return { started: true };
    },
    send: async (input) => {
      sent.push({ sessionId: input.sessionId, prompt: input.prompt });
      return { sent: true };
    },
    retireForRevision: async () => undefined,
    interruptTurn: async (sessionId) => {
      interrupted.push(sessionId);
      return true;
    },
    end: async () => undefined,
    contextUsage: () => null,
    summarize: async () => ({ ok: true, text: 'summary' }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    port,
    started,
    sent,
    interrupted,
    emit: (event) => {
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

function registerHostPorts(
  container: DependencyContainer,
  workspaceRoot: string,
  methods: Map<string, RpcMethod>,
): void {
  container.registerInstance(TOKENS.LOGGER, createMockLogger());
  container.registerInstance(PLATFORM_TOKENS.TRACER, {
    startSpan: <T>(_n: string, _o: unknown, fn: () => T): T => fn(),
  });
  container.registerInstance(TOKENS.RPC_HANDLER, {
    registerMethod: (name: string, handler: RpcMethod) => {
      methods.set(name, handler);
    },
  });
  container.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
    getWorkspaceFolders: () => [workspaceRoot],
    getWorkspaceRoot: () => workspaceRoot,
    getConfiguration: <T>(_section: string, _key: string, def?: T) => def as T,
    onDidChangeConfiguration: () => ({ dispose: (): void => undefined }),
    onDidChangeWorkspaceFolders: () => ({ dispose: (): void => undefined }),
  });
  container.registerInstance(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, {
    readFile: async () => '',
    writeFile: async () => undefined,
    exists: async () => false,
    mkdir: async () => undefined,
    readdir: async () => [],
    stat: async () => ({ isFile: () => false, isDirectory: () => false }),
  });
  container.registerInstance(PLATFORM_TOKENS.DI_CONTAINER, container);
  for (const token of [
    SDK_TOKENS.SDK_SESSION_ACTIVITY_REGISTRY,
    SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_USER_PROMPT_SUBMIT_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_STOP_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_TOOL_FAILURE_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_SESSION_END_HOOK_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_SESSION_START_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY,
    MEMORY_CONTRACT_TOKENS.COMPACTION_CALLBACK_REGISTRY,
  ]) {
    container.registerInstance(token, {
      register: () => (): void => undefined,
    });
  }
  container.registerInstance(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, {});
  container.registerInstance(SDK_TOKENS.SDK_MODEL_SERVICE, {});
  container.registerInstance(SDK_TOKENS.SDK_JSONL_READER, {
    read: async () => '',
  });
  container.registerInstance(SDK_TOKENS.SDK_CURATOR_RATE_LIMIT, {
    tryAcquire: () => ({
      allowed: true,
      limit: 10,
      resetAt: 0,
      usedThisWindow: 0,
    }),
  });
  container.registerInstance(MEMORY_TOKENS.CURATOR_LLM, {
    extract: async () => ({ status: 'empty', drafts: [] }),
    resolve: async () => [],
  });
  container.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS, {
    fetchModels: jest.fn(async () => []),
  });
  container.registerInstance(
    AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
    {
      resolveStoredModel: jest.fn(),
      resolveProviderProfileForWorkspace: jest.fn(),
    },
  );
  container.registerInstance(HARNESS_SYNC_TOKENS.SOURCE_RESOLVER, {
    resolve: jest.fn(async () => ({ skills: [] })),
  });
  container.registerInstance(SETTINGS_TOKENS.MODEL_SETTINGS, {
    selectedModel: { get: jest.fn() },
  });
  container.registerInstance(TOKENS.CONFIG_MANAGER, {
    getWithDefault: jest.fn((_s: string, _k: string, def: unknown) => def),
  });
  container.registerInstance(TOKENS.AUTH_SECRETS_SERVICE, {
    getProviderKey: jest.fn(async () => undefined),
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
}

function callMethod(
  methods: Map<string, RpcMethod>,
  name: string,
  params: unknown,
): Promise<unknown> {
  const fn = methods.get(name);
  if (!fn) throw new Error(`Missing RPC method ${name}`);
  return fn(params);
}

describe('CLI / Electron bot conversation parity', () => {
  let tempDir: string;
  let dbPath: string;
  let workspaceDir: string;
  let previousDbPath: string | undefined;

  beforeEach(() => {
    tempDir = mkdtempSync(join(os.tmpdir(), 'ptah-bots-conv-parity-'));
    dbPath = join(tempDir, 'ptah.sqlite');
    workspaceDir = join(tempDir, 'workspace');
    mkdirSync(workspaceDir, { recursive: true });
    previousDbPath = process.env['PTAH_DB_PATH'];
  });

  afterEach(() => {
    if (previousDbPath === undefined) delete process.env['PTAH_DB_PATH'];
    else process.env['PTAH_DB_PATH'] = previousDbPath;
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('resolves the same BotConversationService and repositories, executes start/message/status/stop on CLI without renderer state, and shares records with Electron', async () => {
    const cliMethods = new Map<string, RpcMethod>();
    const cliSessionHost = createFakeSessionHost();
    const cli = rootContainer.createChildContainer();
    registerHostPorts(cli, workspaceDir, cliMethods);
    process.env['PTAH_DB_PATH'] = dbPath;
    registerThothLibraries(cli, cli.resolve<Logger>(TOKENS.LOGGER));
    registerBotsComposition(cli, cli.resolve<Logger>(TOKENS.LOGGER), true);
    // Override SESSION_HOST after registerBotAdapters so parity tests drive the fake host.
    cli.registerInstance(BOTS_TOKENS.SESSION_HOST, cliSessionHost.port);

    const cliConnection = cli.resolve<SqliteConnectionService>(
      PERSISTENCE_TOKENS.SQLITE_CONNECTION,
    );
    await cliConnection.openAndMigrate();

    const electronMethods = new Map<string, RpcMethod>();
    const electronSessionHost = createFakeSessionHost();
    const electron = rootContainer.createChildContainer();
    registerHostPorts(electron, workspaceDir, electronMethods);
    electron.registerInstance(PERSISTENCE_TOKENS.SQLITE_DB_PATH, dbPath);
    const electronLogger = electron.resolve<Logger>(TOKENS.LOGGER);
    registerPersistenceSqliteServices(electron, electronLogger);
    registerMemoryCuratorServices(electron, electronLogger);
    registerHarnessServices(electron);
    registerBotAdapters(electron);
    registerBotsServices(electron);
    // Override SESSION_HOST after registerBotAdapters so parity tests drive the fake host.
    electron.registerInstance(
      BOTS_TOKENS.SESSION_HOST,
      electronSessionHost.port,
    );
    electron.register(BotsRpcHandlers, {
      useFactory: (c) =>
        new BotsRpcHandlers(
          c.resolve(TOKENS.RPC_HANDLER),
          () => c.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION),
          c.resolve(PLATFORM_TOKENS.WORKSPACE_PROVIDER),
          electronLogger,
          {
            resolveConversation: () =>
              c.resolve<BotConversationService>(BOTS_TOKENS.CONVERSATION),
            source: 'ui',
            workspaceAuthorization: c.resolve(
              BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
            ),
          },
        ),
    });
    const electronConnection = electron.resolve<SqliteConnectionService>(
      PERSISTENCE_TOKENS.SQLITE_CONNECTION,
    );
    await electronConnection.openAndMigrate();

    try {
      expect(cli.resolve(BOTS_TOKENS.APPLICATION)).toBeInstanceOf(
        BotApplicationService,
      );
      expect(electron.resolve(BOTS_TOKENS.APPLICATION)).toBeInstanceOf(
        BotApplicationService,
      );
      expect(cli.resolve(BOTS_TOKENS.CONVERSATION)).toBeInstanceOf(
        BotConversationService,
      );
      expect(electron.resolve(BOTS_TOKENS.CONVERSATION)).toBeInstanceOf(
        BotConversationService,
      );
      expect(cli.resolve(PERSISTENCE_TOKENS.BOT_REPOSITORY)).toBeInstanceOf(
        SqliteBotRepository,
      );
      expect(
        electron.resolve(PERSISTENCE_TOKENS.BOT_REPOSITORY),
      ).toBeInstanceOf(SqliteBotRepository);
      expect(cli.resolve(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY)).toBeInstanceOf(
        SqliteBotRunRepository,
      );
      expect(
        electron.resolve(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY),
      ).toBeInstanceOf(SqliteBotRunRepository);

      cli.resolve(BotsRpcHandlers).register();
      electron.resolve(BotsRpcHandlers).register();

      const cliListBefore = (await callMethod(cliMethods, 'bots:list', {
        workspaceRoot: workspaceDir,
        scopeFilter: 'all',
      })) as { executionAvailable: boolean };
      expect(cliListBefore.executionAvailable).toBe(true);

      const created = (await callMethod(cliMethods, 'bots:create', {
        definition: {
          name: 'Parity Bot',
          instructions: 'Stay deterministic.',
          scope: { kind: 'workspace', workspaceRoot: workspaceDir },
        },
      })) as { record: { id: string } };
      const botId = created.record.id;

      const started = (await callMethod(cliMethods, 'bots:start', {
        botId,
        workspaceRoot: workspaceDir,
      })) as { conversation: { id: string; phase: string } };
      expect(started.conversation.phase).toBe('idle');

      const firstMessage = (await callMethod(cliMethods, 'bots:message', {
        botId,
        workspaceRoot: workspaceDir,
        prompt: 'First CLI turn',
        clientMessageId: '11111111-1111-4111-8111-111111111111',
        mode: 'queue',
      })) as { run: { id: string; source: string } };
      expect(firstMessage.run.source).toBe('cli');
      expect(cliSessionHost.started).toHaveLength(1);
      const tabId = cliSessionHost.started[0];
      const sdkSessionId = '22222222-2222-4222-8222-222222222222';
      cliSessionHost.emit({
        type: 'session-bound',
        tabId,
        sessionId: sdkSessionId,
      });

      const runningStatus = (await callMethod(cliMethods, 'bots:status', {
        botId,
        workspaceRoot: workspaceDir,
      })) as {
        conversation: {
          phase: string;
          activeLink: { sessionId: string | null } | null;
          activeRun: { id: string } | null;
        } | null;
      };
      expect(runningStatus.conversation).toMatchObject({
        phase: 'working',
        activeLink: { sessionId: sdkSessionId },
        activeRun: { id: firstMessage.run.id },
      });

      cliSessionHost.emit({
        type: 'turn-settled',
        tabId,
        sessionId: sdkSessionId,
        runId: firstMessage.run.id,
        outcome: 'completed',
      });

      const secondMessage = (await callMethod(cliMethods, 'bots:message', {
        botId,
        workspaceRoot: workspaceDir,
        prompt: 'Active turn to stop',
        clientMessageId: '33333333-3333-4333-8333-333333333333',
        mode: 'queue',
      })) as { run: { id: string } };
      const queuedMessage = (await callMethod(cliMethods, 'bots:message', {
        botId,
        workspaceRoot: workspaceDir,
        prompt: 'Queued turn to cancel',
        clientMessageId: '44444444-4444-4444-8444-444444444444',
        mode: 'queue',
      })) as { run: { id: string } };
      expect(cliSessionHost.sent).toHaveLength(1);

      const stopped = (await callMethod(cliMethods, 'bots:stop', {
        botId,
        workspaceRoot: workspaceDir,
      })) as {
        stoppedRunId: string | null;
        cancelled: Array<{ id: string; prompt: string; state: string }>;
        conversation: { phase: string };
      };
      expect(stopped.stoppedRunId).toBe(secondMessage.run.id);
      expect(stopped.cancelled.map((run) => run.id)).toEqual([
        queuedMessage.run.id,
      ]);
      expect(stopped.cancelled.map((run) => run.prompt)).toEqual([
        'Queued turn to cancel',
      ]);
      expect(stopped.conversation.phase).toBe('idle');
      expect(cliSessionHost.interrupted).toEqual([sdkSessionId]);

      // Electron container reads the exact same record, conversation, and runs.
      const electronGet = (await callMethod(electronMethods, 'bots:get', {
        id: botId,
      })) as {
        executionAvailable: boolean;
        record: { id: string; name: string };
      };
      expect(electronGet.executionAvailable).toBe(true);
      expect(electronGet.record.id).toBe(botId);
      expect(electronGet.record.name).toBe('Parity Bot');

      const electronStatus = (await callMethod(electronMethods, 'bots:status', {
        botId,
        workspaceRoot: workspaceDir,
      })) as {
        conversation: {
          id: string;
          activeLink: { sessionId: string | null } | null;
          phase: string;
        } | null;
      };
      expect(electronStatus.conversation).toMatchObject({
        id: started.conversation.id,
        activeLink: { sessionId: sdkSessionId },
        phase: 'idle',
      });

      const cliRuns = (await callMethod(cliMethods, 'bots:runs', {
        botId,
        workspaceRoot: workspaceDir,
        limit: 10,
      })) as { runs: Array<{ id: string; source: string; state: string }> };
      const electronRuns = (await callMethod(electronMethods, 'bots:runs', {
        botId,
        workspaceRoot: workspaceDir,
        limit: 10,
      })) as { runs: Array<{ id: string; source: string; state: string }> };
      expect(electronRuns.runs).toEqual(cliRuns.runs);
      expect(electronRuns.runs.map((run) => run.source)).toEqual([
        'cli',
        'cli',
        'cli',
      ]);
      expect(electronRuns.runs.map((run) => run.state)).toEqual([
        'cancelled',
        'stopped',
        'completed',
      ]);
    } finally {
      cli.resolve<BotConversationService>(BOTS_TOKENS.CONVERSATION).dispose();
      electron
        .resolve<BotConversationService>(BOTS_TOKENS.CONVERSATION)
        .dispose();
      cliConnection.close();
      electronConnection.close();
      await cli.dispose();
      await electron.dispose();
    }
  });
});
