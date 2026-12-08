import 'reflect-metadata';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import {
  RepositoryIdentityBackfillService,
  USAGE_IMPORT_PASS_QUIET_MS,
  type IUsageImportWorkerProcess,
  type IUsageImportWorkerProcessFactory,
} from '@ptah-extension/usage-analytics';
import {
  USAGE_IMPORT_WORKER_CLIENT,
  createUsageImportWorkerClient,
  runRepositoryIdentityBackfill,
} from './usage-import-worker-client';

const DB_PATH = '/home/dev/.ptah/state/sessions.sqlite';

function makeLogger(): { debug: jest.Mock; info: jest.Mock; warn: jest.Mock; error: jest.Mock } {
  return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

/** Let pending promises settle under fake timers. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

it('uses one global symbol for the Electron worker client token', () => {
  expect(USAGE_IMPORT_WORKER_CLIENT).toBe(Symbol.for('ElectronUsageImportWorkerClient'));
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

  it('tells the ledger sink at once for every changed pass, apart from the backfill throttle', async () => {
    const runOnce = jest.fn(async () => ({ updated: 0, unresolved: 0 }));
    const { container, logger } = backfillContainer(runOnce);
    const child = new FakeProcess();
    const sink = { notifyLedgerChanged: jest.fn() };
    const client = createUsageImportWorkerClient(container, { spawn: () => child }, logger, sink);
    client.start(async () => ({ dbPath: DB_PATH, claudeRoots: [], codexRoots: [] }));
    await flush();
    child.emit({ type: 'ready' });

    child.emit({ type: 'pass', changed: false, durationMs: 5 });
    expect(sink.notifyLedgerChanged).not.toHaveBeenCalled();
    child.emit({ type: 'pass', changed: true, durationMs: 5 });
    expect(sink.notifyLedgerChanged).toHaveBeenCalledWith('import');
    child.emit({ type: 'pass', changed: true, durationMs: 5 });
    expect(sink.notifyLedgerChanged).toHaveBeenCalledTimes(2);
    expect(runOnce).not.toHaveBeenCalled();
    jest.advanceTimersByTime(USAGE_IMPORT_PASS_QUIET_MS);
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
