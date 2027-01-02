/**
 * Boot guard for the knowledge RPC capability.
 *
 * `KnowledgeRpcHandlers` injects the SQLite connection and the knowledge
 * store. If the Electron profile turns `knowledge` on while composition did not
 * bind them, resolving the handler throws and boot aborts. These specs run the
 * real composition, the real host profile and the real handler plan, and
 * resolve the handler the way `registerRpcSurface` does.
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { container as root, type DependencyContainer } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  KnowledgeRpcHandlers,
  resolveRpcHandlerPlan,
  type RpcHandlerPlanStep,
} from '@ptah-extension/rpc-handlers';
import {
  PERSISTENCE_TOKENS,
  SqliteConnectionService,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { RpcUserError, TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { createElectronRpcHostProfile } from '../rpc-host-profile';
import { composeKnowledgeForBoot } from './knowledge-composition';

const Database = require('better-sqlite3') as new (
  file: string,
) => SqliteDatabase;

type Handler = (params?: unknown) => Promise<unknown>;

function makeLogger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
  };
}

describe('Electron boot guard — knowledge RPC capability', () => {
  let container: DependencyContainer;
  let logger: ReturnType<typeof makeLogger>;
  let methods: Map<string, Handler>;
  let dir: string;

  beforeEach(() => {
    container = root.createChildContainer();
    logger = makeLogger();
    methods = new Map();
    container.registerInstance(TOKENS.LOGGER, logger);
    container.registerInstance(TOKENS.RPC_HANDLER, {
      registerMethod: (name: string, handler: Handler) => {
        methods.set(name, handler);
      },
    });
    // The handler requires the workspace provider on every host, because an
    // import checks the receiving workspace against the open folders. The
    // production Electron container registers the real one.
    container.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      getWorkspaceFolders: () => [],
    });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-boot-guard-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function plan(): readonly RpcHandlerPlanStep[] {
    return resolveRpcHandlerPlan(
      createElectronRpcHostProfile(container, logger as unknown as Logger),
    );
  }

  function knowledgeStep(): RpcHandlerPlanStep | undefined {
    return plan().find(({ key }) => key === 'knowledge');
  }

  /** What boot does for the knowledge step: resolve the handler, register it. */
  function bootKnowledgeHandler(): void {
    const step = knowledgeStep();
    if (step) {
      container.resolve<{ register(): void }>(step.ctor as never).register();
    }
  }

  it('turns knowledge off and still boots when no SQLite connection is registered', () => {
    expect(
      container.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true),
    ).toBe(false);

    composeKnowledgeForBoot(container, logger as unknown as Logger);

    expect(knowledgeStep()).toBeUndefined();
    expect(() => container.resolve(KnowledgeRpcHandlers)).toThrow();
    expect(() => bootKnowledgeHandler()).not.toThrow();
    expect([...methods.keys()].some((m) => m.startsWith('knowledge:'))).toBe(
      false,
    );
  });

  it('turns knowledge off and still boots when composition throws', () => {
    container.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      useFactory: () => {
        throw new Error('connection refused');
      },
    });

    composeKnowledgeForBoot(container, logger as unknown as Logger);

    expect(logger.warn).toHaveBeenCalledWith(
      '[Electron DI] Knowledge registration skipped (non-fatal)',
      { error: 'connection refused' },
    );
    expect(knowledgeStep()).toBeUndefined();
    expect(() => bootKnowledgeHandler()).not.toThrow();
  });

  it('keeps knowledge on when only the session-end hook fails', () => {
    container.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      get db(): SqliteDatabase {
        throw new Error('not open yet');
      },
    });
    container.registerInstance(SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY, {
      register: () => {
        throw new Error('registry refused');
      },
    });

    composeKnowledgeForBoot(container, logger as unknown as Logger);

    expect(knowledgeStep()?.ctor).toBe(KnowledgeRpcHandlers);
    expect(() => bootKnowledgeHandler()).not.toThrow();
  });

  it('serves knowledge when composition completes', () => {
    container.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      get db(): SqliteDatabase {
        throw new Error('not open yet');
      },
    });

    composeKnowledgeForBoot(container, logger as unknown as Logger);

    expect(knowledgeStep()?.ctor).toBe(KnowledgeRpcHandlers);
    expect(() => bootKnowledgeHandler()).not.toThrow();
    expect(methods.has('knowledge:listBases')).toBe(true);
  });

  it('boots, and answers as persistence offline, when the migration is refused', async () => {
    // A database written by a newer build: the runner refuses to downgrade.
    const file = path.join(dir, 'state.db');
    const seed = new Database(file);
    seed.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    seed.exec(
      'INSERT INTO schema_migrations(version, applied_at) VALUES (9999, 1)',
    );
    seed.close();

    const connection = new SqliteConnectionService(
      file,
      logger as unknown as Logger,
    );
    connection.configure({ vecPathResolver: null });
    container.registerInstance(
      PERSISTENCE_TOKENS.SQLITE_CONNECTION,
      connection,
    );
    composeKnowledgeForBoot(container, logger as unknown as Logger);

    await expect(connection.openAndMigrate()).rejects.toThrow(
      /Refusing to downgrade/,
    );

    expect(connection.isOpen).toBe(false);
    expect(knowledgeStep()?.ctor).toBe(KnowledgeRpcHandlers);
    expect(() => bootKnowledgeHandler()).not.toThrow();
    const listBases = methods.get('knowledge:listBases');
    await expect(listBases?.()).rejects.toBeInstanceOf(RpcUserError);
    await expect(listBases?.()).rejects.toThrow(/Persistence is offline/);
  });
});
