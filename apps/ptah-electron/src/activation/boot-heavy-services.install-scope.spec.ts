/**
 * Install-scope migration trigger in the Electron heavy boot
 * (TASK_2026_853 Phase D, D-6 wiring, D-D5).
 *
 * Pins three things about `boot-heavy-services.ts`:
 *
 *   1. ORDER — the migration's `run()` is started after the window exists and
 *      before `refreshUserLayer`.
 *   2. NOT AWAITED — a `run()` that never settles neither holds the boot nor
 *      the user-layer pass after it.
 *   3. NON-FATAL — a rejected `run()` is logged through the Logger and a
 *      migration that cannot even be resolved is logged to the console; in
 *      both cases the boot continues to the reconcile.
 *
 * The booter is driven for real against a hand-rolled container in the
 * three-phase shape `main.ts` runs (reserve, window, open the gate), like
 * `boot-order.spec.ts`. The Thoth runtime and `plugin-activation` are mocked:
 * that spec already pins their own ordering, and here they are only markers.
 */

import 'reflect-metadata';

const mockCallOrder: string[] = [];

jest.mock('@ptah-extension/agent-generation', () => ({
  ...jest.requireActual<object>(
    '../../../../libs/backend/agent-generation/src/lib/di/tokens',
  ),
  migrateWorkspaceAnalysisIndex: jest.fn(
    async (
      ...args: Parameters<
        typeof import('../../../../libs/backend/agent-generation/src/lib/services/migrate-workspace-analysis-index').migrateWorkspaceAnalysisIndex
      >
    ) => {
      mockCallOrder.push('analysisIndex.migrate');
      await jest
        .requireActual<
          typeof import('../../../../libs/backend/agent-generation/src/lib/services/migrate-workspace-analysis-index')
        >(
          '../../../../libs/backend/agent-generation/src/lib/services/migrate-workspace-analysis-index',
        )
        .migrateWorkspaceAnalysisIndex(...args);
    },
  ),
}));

jest.mock('./table-size-report-start', () => ({
  startTableSizeReportAfterMigrations: jest.fn(() => {
    mockCallOrder.push('tableSizeReport.start');
  }),
}));

jest.mock('./plugin-activation', () => ({
  initPluginLoader: jest.fn(() => {
    mockCallOrder.push('initPluginLoader');
  }),
  refreshUserLayer: jest.fn(async () => {
    mockCallOrder.push('refreshUserLayer');
  }),
  reconcileHarness: jest.fn(async () => {
    mockCallOrder.push('reconcileHarness');
  }),
  propagateHarness: jest.fn(async () => undefined),
}));

jest.mock('@ptah-extension/thoth-runtime', () => ({
  bootThothRuntime: jest.fn(async () => {
    mockCallOrder.push('bootThothRuntime');
    return {
      sqliteConnection: { isOpen: true },
      memoryCurator: null,
      memoryTrigger: null,
      symbolWatcher: null,
      statusBridgeDisposables: [],
      cronScheduler: null,
    };
  }),
  startThothCron: jest.fn(async () => {
    mockCallOrder.push('startThothCron');
  }),
  createActivityEmitter: jest.fn(() => jest.fn()),
}));

// Only the class token is needed; the real barrel pulls the whole RPC graph.
const mockExpireDueBotDrafts = jest.fn(async (..._args: unknown[]) => 0);
jest.mock('@ptah-extension/rpc-handlers', () => ({
  InstallScopeMigrationService: class InstallScopeMigrationService {},
  expireDueBotDrafts: (...args: unknown[]) => mockExpireDueBotDrafts(...args),
}));

import type { DependencyContainer } from 'tsyringe';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { TOKENS } from '@ptah-extension/vscode-core';
import { InstallScopeMigrationService } from '@ptah-extension/rpc-handlers';
import {
  AGENT_GENERATION_TOKENS,
  migrateWorkspaceAnalysisIndex,
} from '@ptah-extension/agent-generation';

import { BootCoordinator } from './boot-coordinator';
import { createHeavyServicesBooter } from './boot-heavy-services';
import { refreshUserLayer } from './plugin-activation';

function makeContainer(
  entries: Array<[unknown, unknown]>,
): DependencyContainer {
  const map = new Map<unknown, unknown>(entries);
  return {
    isRegistered: (token: unknown) => map.has(token),
    resolve: (token: unknown) => {
      if (!map.has(token)) throw new Error(`not registered: ${String(token)}`);
      return map.get(token);
    },
  } as unknown as DependencyContainer;
}

/** Wraps `container` so `TOKENS.BACKGROUND_WORK_GOVERNOR` resolves to `governor`. */
function withGovernor(
  container: DependencyContainer,
  governor: { isClear: () => boolean; whenClear: () => Promise<unknown> },
): DependencyContainer {
  return {
    isRegistered: (token: unknown, recursive?: boolean) =>
      token === TOKENS.BACKGROUND_WORK_GOVERNOR
        ? true
        : container.isRegistered(token as never, recursive),
    resolve: (token: unknown) =>
      token === TOKENS.BACKGROUND_WORK_GOVERNOR
        ? governor
        : container.resolve(token as never),
  } as unknown as DependencyContainer;
}

interface Harness {
  container: DependencyContainer;
  run: jest.Mock;
  logger: { error: jest.Mock; warn: jest.Mock; info: jest.Mock };
}

/**
 * `run` is the migration's `run()`. Pass `null` to leave the service
 * unregistered, so resolving it throws.
 */
function makeHarness(
  run: jest.Mock | null,
  migrateLegacyBlock: () => Promise<void> = jest.fn(async () => undefined),
): Harness {
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
  const entries: Array<[unknown, unknown]> = [
    [TOKENS.LOGGER, logger],
    [AGENT_GENERATION_TOKENS.ANALYSIS_CLAUDE_MD_LINKER, { migrateLegacyBlock }],
    [
      PLATFORM_TOKENS.CONTENT_DOWNLOAD,
      {
        getPluginsPath: jest.fn(() => '/plugins'),
        // Never settles: keeps the post-download pass out of the order.
        ensureContent: jest.fn(() => new Promise(() => undefined)),
      },
    ],
  ];
  if (run !== null) entries.push([InstallScopeMigrationService, { run }]);
  return {
    container: makeContainer(entries),
    run: run ?? jest.fn(),
    logger,
  };
}

/** Reserve pre-window, create the window, open the gate, await the boot. */
async function driveBoot(
  container: DependencyContainer,
  roots: readonly string[] = ['/ws'],
  coordinator = new BootCoordinator(),
): Promise<void> {
  const booter = createHeavyServicesBooter({
    container,
    coordinator,
  });
  const reserved = roots.map((root) => booter.startOrJoin(root));
  // Several turns: the reservation must not start anything before the window.
  await Promise.resolve();
  await Promise.resolve();
  mockCallOrder.push('createMainWindow');
  booter.openWindowGate();
  await Promise.all(reserved);
}

beforeEach(() => {
  mockCallOrder.length = 0;
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('Electron heavy boot — install-scope migration trigger', () => {
  it('expires due bot drafts once at boot and then every hour, not once per workspace', async () => {
    jest.useFakeTimers();
    const { container } = makeHarness(null);
    const boot = driveBoot(container, ['/ws-a', '/ws-b']);
    await jest.advanceTimersByTimeAsync(2000);
    await boot;
    expect(mockExpireDueBotDrafts).toHaveBeenCalledTimes(1);
    expect(mockExpireDueBotDrafts).toHaveBeenCalledWith(container);
    await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(mockExpireDueBotDrafts).toHaveBeenCalledTimes(2);
  });

  it('logs a failed bot draft expiry and keeps booting', async () => {
    jest.useFakeTimers();
    mockExpireDueBotDrafts.mockRejectedValueOnce(new Error('db busy'));
    const { container } = makeHarness(null);
    const boot = driveBoot(container);
    await jest.advanceTimersByTimeAsync(2000);
    await boot;
    expect(console.warn).toHaveBeenCalledWith(
      '[Ptah Electron] Bot draft expiry failed (non-fatal):',
      'db busy',
    );
  });

  it('finishes boot after the timeout while analysis index migration remains pending', async () => {
    jest.useFakeTimers();
    const pending = jest.fn(() => new Promise<void>(() => undefined));
    const { container } = makeHarness(null, pending);
    const boot = driveBoot(container);
    await jest.advanceTimersByTimeAsync(1999);
    expect(refreshUserLayer).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await boot;
    expect(migrateWorkspaceAnalysisIndex).toHaveBeenCalledWith(
      container,
      '/ws',
    );
    expect(refreshUserLayer).toHaveBeenCalledWith(
      container,
      '/ws',
      'activation',
    );
    expect(mockCallOrder).toContain('reconcileHarness');
  });

  it('waits for migration completion before activating the workspace', async () => {
    let finish: (() => void) | undefined;
    const pending = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { container } = makeHarness(null, pending);
    const boot = driveBoot(container);
    await new Promise((resolve) => setImmediate(resolve));
    expect(refreshUserLayer).not.toHaveBeenCalled();
    if (!finish) throw new Error('Migration did not start');
    finish();
    await boot;
    expect(refreshUserLayer).toHaveBeenCalled();
  });

  it('migrates the analysis index for each opened workspace before harness activation', async () => {
    const { container } = makeHarness(null);
    await driveBoot(container, ['/first', '/second']);
    expect(migrateWorkspaceAnalysisIndex).toHaveBeenCalledWith(
      container,
      '/first',
    );
    expect(migrateWorkspaceAnalysisIndex).toHaveBeenCalledWith(
      container,
      '/second',
    );
    expect(migrateWorkspaceAnalysisIndex).toHaveBeenCalledTimes(2);
    expect(mockCallOrder.indexOf('analysisIndex.migrate')).toBeGreaterThan(
      mockCallOrder.indexOf('createMainWindow'),
    );
    expect(mockCallOrder.indexOf('analysisIndex.migrate')).toBeLessThan(
      mockCallOrder.indexOf('refreshUserLayer'),
    );
  });
  it('starts table size reporting after the final heavy boot phase', async () => {
    const { container } = makeHarness(null);
    await driveBoot(container);
    expect(mockCallOrder.indexOf('tableSizeReport.start')).toBeGreaterThan(
      mockCallOrder.indexOf('startThothCron'),
    );
    expect(mockCallOrder.indexOf('tableSizeReport.start')).toBeGreaterThan(
      mockCallOrder.indexOf('reconcileHarness'),
    );
  });
  it('starts the migration after heavy boot even when the governor is clear', async () => {
    const run = jest.fn(async () => {
      mockCallOrder.push('migration.run');
    });
    const { container } = makeHarness(run);
    const governor = {
      isClear: jest.fn(() => true),
      whenClear: jest.fn(async () => {
        mockCallOrder.push('governor.whenClear');
        return 'clear';
      }),
    };

    await driveBoot(withGovernor(container, governor));

    expect(run).not.toHaveBeenCalled();
    await new Promise((resolve) => setImmediate(resolve));

    expect(governor.whenClear).toHaveBeenCalledWith({
      signal: expect.any(AbortSignal),
      lane: 'install-scope-migration',
    });
    expect(run).toHaveBeenCalledTimes(1);
    const at = (name: string) => mockCallOrder.indexOf(name);
    expect(at('createMainWindow')).toBeGreaterThanOrEqual(0);
    expect(at('migration.run')).toBeGreaterThan(at('createMainWindow'));
    expect(at('migration.run')).toBeGreaterThan(at('initPluginLoader'));
    expect(at('governor.whenClear')).toBeGreaterThan(at('startThothCron'));
    expect(at('migration.run')).toBeGreaterThan(at('reconcileHarness'));
    expect(at('refreshUserLayer')).toBeLessThan(at('reconcileHarness'));
  });

  it('does not await the migration: a run that never settles leaves the boot complete', async () => {
    let settled = false;
    const run = jest.fn(() => {
      mockCallOrder.push('migration.run');
      return new Promise<void>(() => undefined).finally(() => {
        settled = true;
      });
    });
    const { container } = makeHarness(run);

    // Resolves although `run()` is still pending.
    await driveBoot(container);

    await new Promise((resolve) => setImmediate(resolve));
    expect(run).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    expect(refreshUserLayer).toHaveBeenCalledWith(
      container,
      '/ws',
      'activation',
    );
    expect(mockCallOrder).toContain('reconcileHarness');
  });

  it('logs a rejected run through the Logger and still finishes the boot', async () => {
    const failure = new Error('ledger unreadable');
    const run = jest.fn(async () => {
      throw failure;
    });
    const { container, logger } = makeHarness(run);

    await driveBoot(container);
    // Let the detached rejection handler run.
    await new Promise((resolve) => setImmediate(resolve));

    expect(logger.error).toHaveBeenCalledWith(
      '[Ptah Electron] Install-scope migration failed (non-fatal)',
      failure,
    );
    expect(mockCallOrder).toEqual(
      expect.arrayContaining(['refreshUserLayer', 'reconcileHarness']),
    );
  });

  it('logs a migration that cannot be resolved and still finishes the boot', async () => {
    const { container } = makeHarness(null);

    await driveBoot(container);

    await new Promise((resolve) => setImmediate(resolve));
    expect(console.error).toHaveBeenCalledWith(
      '[Ptah Electron] Install-scope migration could not start (non-fatal):',
      expect.stringContaining('not registered'),
    );
    expect(mockCallOrder).toEqual(
      expect.arrayContaining(['refreshUserLayer', 'reconcileHarness']),
    );
  });

  it('starts the migration once per process, not once per workspace boot', async () => {
    const run = jest.fn(async () => undefined);
    const { container } = makeHarness(run);

    await driveBoot(container, ['/ws-a', '/ws-b']);

    await new Promise((resolve) => setImmediate(resolve));
    expect(refreshUserLayer).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('defers the migration until the background-work governor clears, without the boot waiting on it', async () => {
    const run = jest.fn(async () => {
      mockCallOrder.push('migration.run');
    });
    let releaseClear: ((outcome: 'clear' | 'timeout') => void) | undefined;
    const governor = {
      isClear: jest.fn(() => false),
      whenClear: jest.fn(
        () =>
          new Promise<'clear' | 'timeout'>((resolve) => {
            releaseClear = resolve;
          }),
      ),
    };
    const { container } = makeHarness(run);

    await driveBoot(withGovernor(container, governor));
    await new Promise((resolve) => setImmediate(resolve));
    expect(governor.whenClear).toHaveBeenCalledTimes(1);
    // The boot itself finishes without waiting for the governor to clear.
    expect(run).not.toHaveBeenCalled();

    releaseClear?.('clear');
    await new Promise((resolve) => setImmediate(resolve));

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('skips the migration when the background-work governor is disposed (AbortError)', async () => {
    const run = jest.fn(async () => {
      mockCallOrder.push('migration.run');
    });
    const abortError = Object.assign(new Error('governor disposed'), {
      name: 'AbortError',
    });
    const governor = {
      isClear: jest.fn(() => false),
      whenClear: jest.fn(() => Promise.reject(abortError)),
    };
    const { container } = makeHarness(run);

    await driveBoot(withGovernor(container, governor));
    await new Promise((resolve) => setImmediate(resolve));

    expect(governor.whenClear).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('skips the migration if boot aborts while waiting for admission', async () => {
    const run = jest.fn(async () => undefined);
    const coordinator = new BootCoordinator();
    let release: ((outcome: 'clear') => void) | undefined;
    const governor = {
      isClear: jest.fn(() => false),
      whenClear: jest.fn(
        () =>
          new Promise<'clear'>((resolve) => {
            release = resolve;
          }),
      ),
    };
    const { container } = makeHarness(run);

    await driveBoot(withGovernor(container, governor), ['/ws'], coordinator);
    await new Promise((resolve) => setImmediate(resolve));
    expect(governor.whenClear).toHaveBeenCalledWith({
      signal: coordinator.abortSignal,
      lane: 'install-scope-migration',
    });
    coordinator.abort();
    release?.('clear');
    await new Promise((resolve) => setImmediate(resolve));

    expect(run).not.toHaveBeenCalled();
  });

  it('runs the migration anyway when the governor wait fails for a reason other than disposal', async () => {
    const run = jest.fn(async () => {
      mockCallOrder.push('migration.run');
    });
    const governor = {
      isClear: jest.fn(() => false),
      whenClear: jest.fn(() => Promise.reject(new Error('governor defect'))),
    };
    const { container } = makeHarness(run);

    await driveBoot(withGovernor(container, governor));
    await new Promise((resolve) => setImmediate(resolve));

    expect(governor.whenClear).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
