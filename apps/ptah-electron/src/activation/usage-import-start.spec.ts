import 'reflect-metadata';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import { ProviderAccountService } from '@ptah-extension/auth-providers';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { SessionStoreDatabase } from '@ptah-extension/persistence-sqlite';
import {
  MAX_IMPORT_ROOTS,
  USAGE_RECONCILIATION_TOKENS,
  type UsageImportInitPayload,
} from '@ptah-extension/usage-analytics';
import { USAGE_IMPORT_WORKER_CLIENT } from '../usage-import/usage-import-worker-client';
import {
  USAGE_IMPORT_START_DELAY_MS,
  startUsageImportAfterMigrations,
} from './usage-import-start';

const DB_PATH = '/tmp/ptah-fixture/state/sessions.sqlite';
const CLAUDE_ROOT = '/tmp/claude-home-a';
const CODEX_ROOT = {
  root: '/tmp/codex-home-a/sessions', accountRef: 'ambient', routeFingerprint: 'a'.repeat(64), homePath: '/tmp/codex-home-a',
};

interface FakeClient {
  start: jest.Mock<void, [() => Promise<UsageImportInitPayload>]>;
  dispose: jest.Mock<Promise<void>, []>;
  invalidateRoots: jest.Mock<void, []>;
}

/** The account removals the host reports, as `ProviderAccountService` does. */
function makeAccounts(): {
  service: { onProfileRemoved: (listener: (profileId: string) => void) => () => void };
  remove: (profileId: string) => void;
  listeners: () => number;
} {
  const listeners = new Set<(profileId: string) => void>();
  return {
    service: {
      onProfileRemoved: (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    },
    remove: (profileId) => { for (const listener of listeners) listener(profileId); },
    listeners: () => listeners.size,
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeLogger(): { debug: jest.Mock; info: jest.Mock; warn: jest.Mock; error: jest.Mock } {
  return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function makeContainer(options: {
  client?: FakeClient;
  sessionStore?: boolean;
  gate?: Promise<void>;
  ready?: () => Promise<unknown>;
  codexRoots?: unknown[];
  codexCoverage?: 'complete' | 'partial';
  claudeRoots?: string[];
  claudeCoverage?: 'complete' | 'partial';
} = {}): { container: DependencyContainer; logger: ReturnType<typeof makeLogger> } {
  const container = rootContainer.createChildContainer();
  const logger = makeLogger();
  container.register(TOKENS.LOGGER, { useValue: logger });
  if (options.client) container.register(USAGE_IMPORT_WORKER_CLIENT, { useValue: options.client });
  if (options.sessionStore !== false) {
    container.register<unknown>(SessionStoreDatabase, {
      useValue: { path: DB_PATH, ready: options.ready ?? (async () => ({})) },
    });
  }
  if (options.gate) {
    const gate = options.gate;
    container.register(PLATFORM_TOKENS.SESSION_STORE_GATE, { useValue: { whenReady: () => gate } });
  }
  container.register(USAGE_RECONCILIATION_TOKENS.SOURCES, {
    useValue: {
      listClaudeRoots: async () => options.claudeRoots ?? [CLAUDE_ROOT],
      listCodexRoots: async () => ({
        roots: options.codexRoots ?? [CODEX_ROOT], coverage: options.codexCoverage ?? 'complete',
      }),
      ...(options.claudeCoverage ? { claudeRootCoverage: async () => options.claudeCoverage } : {}),
    },
  });
  return { container, logger };
}

function makeClient(): FakeClient {
  return { start: jest.fn(), dispose: jest.fn(async () => undefined), invalidateRoots: jest.fn() };
}

/** Let the gate and `ready()` promises settle under fake timers. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('startUsageImportAfterMigrations', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('returns null when no worker client is registered', () => {
    const { container } = makeContainer();
    expect(startUsageImportAfterMigrations(container, new AbortController().signal)).toBeNull();
  });

  it('returns null when no session store is registered', () => {
    const client = makeClient();
    const { container } = makeContainer({ client, sessionStore: false });
    expect(startUsageImportAfterMigrations(container, new AbortController().signal)).toBeNull();
    expect(client.start).not.toHaveBeenCalled();
  });

  it('awaits the gate and the store before arming the delay, then forks once', async () => {
    const client = makeClient();
    const gate = deferred();
    const ready = jest.fn(async () => ({}));
    const { container } = makeContainer({ client, gate: gate.promise, ready });
    const handle = startUsageImportAfterMigrations(container, new AbortController().signal);
    expect(handle).not.toBeNull();

    await flush();
    jest.advanceTimersByTime(USAGE_IMPORT_START_DELAY_MS * 2);
    expect(ready).not.toHaveBeenCalled();
    expect(client.start).not.toHaveBeenCalled();

    gate.resolve();
    await flush();
    expect(ready).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(USAGE_IMPORT_START_DELAY_MS - 1);
    expect(client.start).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(client.start).toHaveBeenCalledTimes(1);
  });

  async function initPayload(container: DependencyContainer, client: FakeClient): Promise<UsageImportInitPayload> {
    startUsageImportAfterMigrations(container, new AbortController().signal);
    await flush();
    jest.advanceTimersByTime(USAGE_IMPORT_START_DELAY_MS);
    return client.start.mock.calls[0][0]();
  }

  it('sends the store path, the provider roots and complete coverage as the init payload', async () => {
    const client = makeClient();
    const { container, logger } = makeContainer({ client });
    await expect(initPayload(container, client)).resolves.toEqual({
      dbPath: DB_PATH,
      claudeRoots: [CLAUDE_ROOT],
      codexRoots: [CODEX_ROOT],
      coverage: { claude: 'complete', codex: 'complete' },
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('keeps a legacy plain string Codex root valid', async () => {
    const client = makeClient();
    const { container } = makeContainer({ client, codexRoots: ['/tmp/codex-home-a/sessions'] });
    const payload = await initPayload(container, client);
    expect(payload.codexRoots).toEqual(['/tmp/codex-home-a/sessions']);
    expect(payload.coverage).toEqual({ claude: 'complete', codex: 'complete' });
  });

  it('marks only Codex partial and carries it in the payload when its roots pass the cap', async () => {
    const client = makeClient();
    const codexRoots = Array.from({ length: MAX_IMPORT_ROOTS + 1 }, (_, i) => `/tmp/codex-${i}/sessions`);
    const { container, logger } = makeContainer({ client, codexRoots });
    const payload = await initPayload(container, client);
    expect(payload.codexRoots).toHaveLength(MAX_IMPORT_ROOTS);
    expect(payload.claudeRoots).toEqual([CLAUDE_ROOT]);
    expect(payload.coverage).toEqual({ claude: 'complete', codex: 'partial' });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Codex usage roots are incomplete'), {
      found: MAX_IMPORT_ROOTS + 1, limit: MAX_IMPORT_ROOTS,
    });
  });

  it('marks only Claude partial when its roots pass the cap', async () => {
    const client = makeClient();
    const claudeRoots = Array.from({ length: MAX_IMPORT_ROOTS + 1 }, (_, i) => `/tmp/claude-${i}`);
    const { container } = makeContainer({ client, claudeRoots });
    const payload = await initPayload(container, client);
    expect(payload.claudeRoots).toHaveLength(MAX_IMPORT_ROOTS);
    expect(payload.coverage).toEqual({ claude: 'partial', codex: 'complete' });
  });

  it('drops a root the wire schema refuses and reports Codex partial instead of failing the payload', async () => {
    const client = makeClient();
    const bad = { root: '/tmp/codex-home-b/sessions', accountRef: '', routeFingerprint: 'b'.repeat(64) };
    const { container } = makeContainer({ client, codexRoots: [CODEX_ROOT, bad] });
    const payload = await initPayload(container, client);
    expect(payload.codexRoots).toEqual([CODEX_ROOT]);
    expect(payload.coverage).toEqual({ claude: 'complete', codex: 'partial' });
  });

  it('carries partial coverage that the host listing reported, for example a failed account lookup', async () => {
    const client = makeClient();
    const { container } = makeContainer({ client, codexCoverage: 'partial', claudeCoverage: 'partial' });
    const payload = await initPayload(container, client);
    expect(payload.codexRoots).toEqual([CODEX_ROOT]);
    expect(payload.coverage).toEqual({ claude: 'partial', codex: 'partial' });
  });

  it('re-resolves the usage roots as soon as an account is removed', async () => {
    const client = makeClient();
    const accounts = makeAccounts();
    const { container } = makeContainer({ client });
    container.register<unknown>(ProviderAccountService, { useValue: accounts.service });
    const handle = startUsageImportAfterMigrations(container, new AbortController().signal);
    await flush();
    jest.advanceTimersByTime(USAGE_IMPORT_START_DELAY_MS);
    expect(client.start).toHaveBeenCalledTimes(1);
    expect(accounts.listeners()).toBe(1);

    // The home path and its identity do not change, so only a new listing names the current owner.
    accounts.remove('profile-one');
    expect(client.invalidateRoots).toHaveBeenCalledTimes(1);

    await handle?.dispose();
    expect(accounts.listeners()).toBe(0);
    accounts.remove('profile-two');
    expect(client.invalidateRoots).toHaveBeenCalledTimes(1);
  });

  it('starts the import without the subscription when no account service is registered', async () => {
    const client = makeClient();
    const { container, logger } = makeContainer({ client });
    startUsageImportAfterMigrations(container, new AbortController().signal);
    await flush();
    jest.advanceTimersByTime(USAGE_IMPORT_START_DELAY_MS);
    expect(client.start).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('cancels a pending start and disposes the client', async () => {
    const client = makeClient();
    const { container } = makeContainer({ client });
    const handle = startUsageImportAfterMigrations(container, new AbortController().signal);
    await flush();
    await handle?.dispose();
    jest.advanceTimersByTime(USAGE_IMPORT_START_DELAY_MS);
    expect(client.start).not.toHaveBeenCalled();
    expect(client.dispose).toHaveBeenCalledTimes(1);
  });

  it('does not fork after the boot was aborted', async () => {
    const client = makeClient();
    const { container } = makeContainer({ client });
    const abort = new AbortController();
    startUsageImportAfterMigrations(container, abort.signal);
    await flush();
    abort.abort();
    jest.advanceTimersByTime(USAGE_IMPORT_START_DELAY_MS);
    expect(client.start).not.toHaveBeenCalled();
  });

  it('logs at warn and never forks when the session store cannot open', async () => {
    const client = makeClient();
    const { container, logger } = makeContainer({
      client,
      ready: async () => {
        throw new Error('SQLITE_CANTOPEN');
      },
    });
    startUsageImportAfterMigrations(container, new AbortController().signal);
    await flush();
    jest.advanceTimersByTime(USAGE_IMPORT_START_DELAY_MS);
    expect(client.start).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Usage import start failed'), {
      error: 'SQLITE_CANTOPEN',
    });
  });
});
