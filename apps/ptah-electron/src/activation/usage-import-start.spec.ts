import 'reflect-metadata';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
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

const DB_PATH = '/home/user/.ptah/state/sessions.sqlite';
const CLAUDE_ROOT = '/home/user/.claude';
const CODEX_ROOT = '/home/user/.codex';

interface FakeClient {
  start: jest.Mock<void, [() => Promise<UsageImportInitPayload>]>;
  dispose: jest.Mock<Promise<void>, []>;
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
      listClaudeRoots: async () => [CLAUDE_ROOT],
      listCodexRoots: async () => options.codexRoots ?? [CODEX_ROOT],
    },
  });
  return { container, logger };
}

function makeClient(): FakeClient {
  return { start: jest.fn(), dispose: jest.fn(async () => undefined) };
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

  it('sends the store path and the provider roots as the init payload', async () => {
    const client = makeClient();
    const { container } = makeContainer({ client });
    startUsageImportAfterMigrations(container, new AbortController().signal);
    await flush();
    jest.advanceTimersByTime(USAGE_IMPORT_START_DELAY_MS);
    const init = client.start.mock.calls[0][0];
    await expect(init()).resolves.toEqual({
      dbPath: DB_PATH,
      claudeRoots: [CLAUDE_ROOT],
      codexRoots: [CODEX_ROOT],
    });
  });

  it('caps an over-long Codex root list and warns instead of failing the whole payload', async () => {
    const client = makeClient();
    const codexRoots = Array.from({ length: MAX_IMPORT_ROOTS + 1 }, (_, i) => `/tmp/codex-${i}/sessions`);
    const { container, logger } = makeContainer({ client, codexRoots });
    startUsageImportAfterMigrations(container, new AbortController().signal);
    await flush();
    jest.advanceTimersByTime(USAGE_IMPORT_START_DELAY_MS);
    const payload = await client.start.mock.calls[0][0]();
    expect(payload.codexRoots).toHaveLength(MAX_IMPORT_ROOTS);
    expect(payload.claudeRoots).toEqual([CLAUDE_ROOT]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Codex roots exceed'), { found: MAX_IMPORT_ROOTS + 1, limit: MAX_IMPORT_ROOTS });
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
