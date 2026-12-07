import 'reflect-metadata';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  PERSISTENCE_TOKENS,
  SessionStoreDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  RepositoryIdentityBackfillService,
  USAGE_IMPORT_PASS_QUIET_MS,
  USAGE_RECONCILIATION_TOKENS,
  type IUsageImportWorkerProcess,
  type IUsageImportWorkerProcessFactory,
  type UsageImportInitPayload,
} from '@ptah-extension/usage-analytics';
import {
  USAGE_IMPORT_START_DELAY_MS,
  USAGE_IMPORT_WORKER_CLIENT,
  createUsageImportWorkerClient,
  runRepositoryIdentityBackfill,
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
      listCodexRoots: async () => [CODEX_ROOT],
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

describe('repository identity backfill after data-changing passes', () => {
  class FakeProcess implements IUsageImportWorkerProcess {
    private onMessage: (message: unknown) => void = () => undefined;
    private onExit: (code: number | null) => void = () => undefined;
    /** A worker exits on `shutdown`, so `dispose()` settles without its deadline. */
    readonly postMessage = jest.fn((message: unknown) => {
      if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'shutdown') {
        this.onExit(0);
      }
    });
    readonly kill = jest.fn();
    on(event: 'message', cb: (message: unknown) => void): void;
    on(event: 'exit', cb: (code: number | null) => void): void;
    on(event: 'message' | 'exit', cb: ((message: unknown) => void) | ((code: number | null) => void)): void {
      if (event === 'message') this.onMessage = cb as (message: unknown) => void;
      else this.onExit = cb as (code: number | null) => void;
    }
    emit(message: unknown): void {
      this.onMessage(message);
    }
  }

  function backfillContainer(runOnce?: jest.Mock): {
    container: DependencyContainer;
    logger: ReturnType<typeof makeLogger>;
  } {
    const container = rootContainer.createChildContainer();
    const logger = makeLogger();
    container.register(TOKENS.LOGGER, { useValue: logger });
    if (runOnce) {
      container.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, { useValue: {} });
      container.register<unknown>(RepositoryIdentityBackfillService, { useValue: { runOnce } });
    }
    return { container, logger };
  }

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('runs the backfill once after the quiet period that follows changed passes', async () => {
    const runOnce = jest.fn(async () => ({ updated: 3, unresolved: 0 }));
    const { container, logger } = backfillContainer(runOnce);
    const child = new FakeProcess();
    const factory: IUsageImportWorkerProcessFactory = { spawn: () => child };
    const client = createUsageImportWorkerClient(container, factory, logger);
    client.start(async () => ({ dbPath: DB_PATH, claudeRoots: [], codexRoots: [] }));
    await flush();
    child.emit({ type: 'ready' });

    child.emit({ type: 'pass', changed: false, durationMs: 5 });
    jest.advanceTimersByTime(USAGE_IMPORT_PASS_QUIET_MS);
    expect(runOnce).not.toHaveBeenCalled();

    child.emit({ type: 'pass', changed: true, durationMs: 5 });
    jest.advanceTimersByTime(USAGE_IMPORT_PASS_QUIET_MS / 2);
    child.emit({ type: 'pass', changed: true, durationMs: 5 });
    jest.advanceTimersByTime(USAGE_IMPORT_PASS_QUIET_MS - 1);
    expect(runOnce).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(runOnce).toHaveBeenCalledTimes(1);

    await client.dispose();
  });

  it('does nothing when the backfill is not registered', () => {
    const { container, logger } = backfillContainer();
    expect(() => runRepositoryIdentityBackfill(container, logger)).not.toThrow();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('logs a failed backfill at warn', async () => {
    const runOnce = jest.fn(async () => {
      throw new Error('git probe failed');
    });
    const { container, logger } = backfillContainer(runOnce);
    runRepositoryIdentityBackfill(container, logger);
    await flush();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('backfill after import failed'), {
      error: 'git probe failed',
    });
  });
});
