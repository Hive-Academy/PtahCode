/**
 * Default-options CLI engine composition for a Codex lane launch (round 6 of
 * the review of pull request #1769).
 *
 * `withEngine` defaults the Thoth tier to `'off'`, so no host code calls
 * `SqliteConnectionService.openAndMigrate`. The lane launch still needs the
 * provider account store, because `CodexAccountRefService.refForHome` reads
 * the ownership of the home. This harness composes the same registrars the
 * CLI container composes for that path — real `persistence-sqlite` services
 * against a temporary database, real auth-provider services, and the real
 * Codex lane factory — and never activates Thoth. The lane launch must open
 * the database by itself and return a usage reference.
 *
 * Doubles: the Codex home coordinator (the registrar's default opens a
 * database under the real user home) and the Codex home resolver (the fixture
 * home of the test). Everything else is the production registration.
 */
import 'reflect-metadata';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AUTH_PROVIDERS_TOKENS,
  CodexHomeResolver,
  registerAuthProvidersServices,
} from '@ptah-extension/auth-providers';
import {
  PERSISTENCE_TOKENS,
  registerPersistenceSqliteServices,
  registerSessionStoreServices,
  type SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type CodexAdapterFactory,
  type CodexLaneProfileResolver,
} from '@ptah-extension/cli-agent-runtime';
import { registerCliCodexLaneFactory } from './codex-lane-runtime-composition';

describe('Codex lane launch on a default-options CLI engine', () => {
  let fixture: string;
  let home: string;
  let scope: DependencyContainer | undefined;

  beforeEach(() => {
    fixture = realpathSync.native(mkdtempSync(join(tmpdir(), 'cli-lane-db-')));
    home = join(fixture, 'codex');
    mkdirSync(join(home, 'sessions'), { recursive: true });
  });

  afterEach(async () => {
    if (scope !== undefined) {
      const connection = scope.resolve<SqliteConnectionService>(
        PERSISTENCE_TOKENS.SQLITE_CONNECTION,
      );
      if (connection.isOpen) connection.close();
      await scope.dispose();
      scope = undefined;
    }
    rmSync(fixture, { recursive: true, force: true });
  });

  /** The CLI registration of this path, without any Thoth activation. */
  function compose(): {
    profiles: CodexLaneProfileResolver;
    connection: SqliteConnectionService;
  } {
    const c = rootContainer.createChildContainer();
    scope = c;
    const logger = createMockLogger() as unknown as Logger;
    c.registerInstance(TOKENS.LOGGER, logger);
    c.registerInstance(
      PERSISTENCE_TOKENS.SQLITE_DB_PATH,
      join(fixture, 'ptah.sqlite'),
    );
    // Registered before the provider registrar, which keeps an existing one.
    c.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_COORDINATOR, {
      currentEpoch: () => 0,
    });
    registerPersistenceSqliteServices(c, logger);
    // The CLI container binds the session store too. It is a second database,
    // opened on first use, and it holds the legacy usage scope the ownership
    // read also consults. Only the main account database stays closed.
    registerSessionStoreServices(c, logger, {
      host: 'cli',
      dbPath: join(fixture, 'sessions.sqlite'),
    });
    registerAuthProvidersServices(c, logger);
    // The resolver registration is unconditional, so the fixture home replaces
    // it afterwards; the registry reads the resolver at its first resolution.
    c.registerInstance(
      AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_RESOLVER,
      new CodexHomeResolver(home),
    );
    registerCliCodexLaneFactory(c, logger, {
      env: {},
      platform: { platform: 'linux', arch: 'x64' },
    });
    const { profiles } = c
      .resolve<CodexAdapterFactory>(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY)
      .create() as unknown as { profiles: CodexLaneProfileResolver };
    return {
      profiles,
      connection: c.resolve<SqliteConnectionService>(
        PERSISTENCE_TOKENS.SQLITE_CONNECTION,
      ),
    };
  }

  it('opens the account database itself and returns the ambient reference', async () => {
    const { profiles, connection } = compose();
    // The default tier activates no Thoth runtime: nothing opened it yet.
    expect(connection.isOpen).toBe(false);

    // No named account claims the fixture home, so the ambient scope answers.
    await expect(profiles.usageRefForHome?.(home)).resolves.toMatch(/^ambient/);

    // The launch opened and migrated the account database by itself, so the
    // ownership read reached the provider account store instead of refusing.
    expect(connection.isOpen).toBe(true);
    expect(existsSync(join(fixture, 'ptah.sqlite'))).toBe(true);
  });

  it('keeps the reference stable for a second launch of the same home', async () => {
    const { profiles } = compose();
    const first = await profiles.usageRefForHome?.(home);
    const second = await profiles.usageRefForHome?.(home);
    expect(second).toBe(first);
  });
});
