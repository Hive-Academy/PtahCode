/**
 * B1 + C3 (TASK_2026_315) — activation-order and heap-budget invariants.
 *
 * These are SOURCE assertions, deliberately. `wireRuntime` is a ~450-line
 * activation function that resolves two dozen DI tokens, opens SQLite, reaches
 * the network and builds an Electron application menu; standing it up in Jest
 * would test the mock graph, not the ordering. What actually broke here is
 * textual sequence inside one function body, and that is what these pin — the
 * same technique `libs/backend/skill-synthesis` uses to keep provider ids out
 * of the lane resolver.
 *
 * The behaviour behind them was verified against a real boot
 * (`tmp/logs/b4-verify.log`): MCP reaches port 51820 and `setPtahMcpPort` fires
 * BEFORE `Booting deferred backend services`, and no `[SdkQueryRunner] MCP
 * disabled (server not running)` appears anywhere in the run. These tests exist
 * so a later edit cannot quietly put it back.
 */

import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container as rootContainer } from 'tsyringe';
import {
  MachineConnection,
  MachineRegistry,
  MachineSecurityStore,
  MachineTokenStore,
  MachinesService,
} from '@ptah-extension/remote-machines';
import type { MachineSummary } from '@ptah-extension/shared';
import {
  SUPPORTED_PROTOCOL_RANGE,
  WorkerClient,
} from '@ptah-extension/worker-protocol';
import { BootCoordinator } from './boot-coordinator';
import { reconnectRemoteMachines } from './wire-runtime';

const RAW_SOURCE = readFileSync(join(__dirname, 'wire-runtime.ts'), 'utf8');
const RAW_BOOTER_SOURCE = readFileSync(
  join(__dirname, 'boot-heavy-services.ts'),
  'utf8',
);
/**
 * `post-window.ts` is read as TEXT and never imported: it evaluates
 * `import.meta.url`, and `tsconfig.spec.json` compiles with `module: commonjs`,
 * so requiring it fails with `TS1343`. The behaviour that moved OUT of it is
 * covered for real in `start-messaging-gateway.spec.ts`; what is left to pin
 * here is that the inline start did not come back.
 */
const RAW_POST_WINDOW_SOURCE = readFileSync(
  join(__dirname, 'post-window.ts'),
  'utf8',
);

/**
 * The source with comments removed.
 *
 * Every assertion below runs against this rather than the raw file. The
 * negative ones must not be satisfiable by prose: the comment beside the new
 * constant explains what the old `Worker heap after warmup` label got wrong,
 * and quoting a retired string in the explanation of why it was retired is not
 * a regression. Only whole-line `//` comments are stripped, so a `//` inside a
 * URL or string literal survives.
 */
function stripComments(raw: string): string {
  return raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

const SOURCE = stripComments(RAW_SOURCE);
const BOOTER_SOURCE = stripComments(RAW_BOOTER_SOURCE);
const POST_WINDOW_SOURCE = stripComments(RAW_POST_WINDOW_SOURCE);
const SHUTDOWN_SOURCE = stripComments(
  readFileSync(join(__dirname, 'shutdown.ts'), 'utf8'),
);

/** Index of a substring, asserting it exists so a rename fails loudly. */
function at(needle: string, source: string = SOURCE): number {
  const index = source.indexOf(needle);
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
}

describe('Electron Machines startup', () => {
  function start(
    machines: Pick<MachinesService, 'list' | 'retry' | 'dispose'>,
  ) {
    const container = rootContainer.createChildContainer();
    container.register(MachinesService, { useValue: machines });
    const coordinator = new BootCoordinator();
    const logger = { warn: jest.fn() };
    const reconnect = reconnectRemoteMachines(container, coordinator, logger);
    return { coordinator, logger, reconnect };
  }

  it('dispatches after RPC registration without blocking pre-window boot and disposes before persistence shuts down', () => {
    const preWindow = SOURCE.slice(
      at('export async function wireRuntimePreWindow('),
    );
    const registration = at('registerRpcSurface(', preWindow);
    const reconnect = at('void reconnectRemoteMachines(', preWindow);
    expect(registration).toBeLessThan(reconnect);
    expect(reconnect).toBeLessThan(
      at("bootStep('RPC surface registered')", preWindow),
    );

    const beforePersistence = at(
      'function disposeBeforePersistence(',
      SHUTDOWN_SOURCE,
    );
    const dispose = at('refs.remoteMachines?.dispose()', SHUTDOWN_SOURCE);
    const afterPersistence = at(
      'async function disposeAfterPersistence(',
      SHUTDOWN_SOURCE,
    );
    expect(dispose).toBeGreaterThan(beforePersistence);
    expect(dispose).toBeLessThan(afterPersistence);
  });

  it('uses the legacy credential and publishes Connected only after verified SSH, authentication and persisted identity', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ptah-machines-boot-'));
    const registry = new MachineRegistry(join(directory, 'machines.json'));
    const security = new MachineSecurityStore(
      join(directory, 'machine-security.json'),
    );
    const endpoint = {
      host: 'host.test',
      port: 22,
      user: 'operator',
      pinRef: 'test-pin',
    };
    const fingerprint = 'SHA256:' + 'A'.repeat(43);
    const legacyEntries = [
      { machineId: 'gatsby', alias: 'gatsby', workerMachineId: 'worker-a' },
      { machineId: 'horus', alias: 'horus' },
      { machineId: 'chappie', alias: 'chappie' },
    ];
    const tokens = new Map(
      legacyEntries.map(({ machineId }) => [
        `remote-machine:${machineId}:token`,
        'legacy-bearer',
      ]),
    );
    const get = jest.fn(async (key: string) => tokens.get(key));
    const deleteSecret = jest.fn();
    const store = jest.fn();
    const verifyWorkerHost = jest.fn(async () => 'worker-a');
    const sshCommand = jest.fn();
    const close = jest.fn();
    const calls = new Map<string, jest.SpyInstance>();
    const connected = new Map<string, string | undefined>();
    const writtenIds = new Map<string, string | undefined>();
    const service = new MachinesService({
      registry,
      security,
      tokens: new MachineTokenStore({
        get,
        delete: deleteSecret,
        store,
        onDidChange: () => ({ dispose: jest.fn() }),
      }),
      trust: {
        observe: jest.fn(async () => ({
          observationId: 'test-observation',
          fingerprint,
          host: endpoint.host,
          port: endpoint.port,
        })),
        confirm: jest.fn(async () => ({
          status: 'pending-first-connect' as const,
          fingerprint,
        })),
        async useApproved({ alias }, _observationId, verify) {
          const result = await verify(
            {
              route: { ...endpoint, alias, proxyJump: null },
              hostKeyAlias: endpoint.pinRef,
              knownHostsFile: join(directory, 'known_hosts'),
              args: ['-o', 'StrictHostKeyChecking=yes'],
            },
            new AbortController().signal,
          );
          if (result.status === 'failed') throw new Error(result.reason);
          return {
            pin: {
              endpoint: { ...endpoint, alias },
              fingerprint,
              verifiedBy: 'auto-pin',
            },
            value: result.value,
          };
        },
        pinned: jest.fn(),
        retire: jest.fn(),
      },
      tunnel: {
        install: jest.fn(),
        confirmInstall: jest.fn(),
        cleanup: jest.fn(),
        identityFile: jest.fn(),
      },
      webviewManager: { broadcastMessage: jest.fn(async () => undefined) },
      ptahVersion: 'test',
      sshCommand,
      verifyWorkerHost,
      createConnection: (options) => {
        const client = new WorkerClient({
          createSocket: () => {
            throw new Error('Unexpected real socket');
          },
        });
        jest.spyOn(client, 'connect').mockResolvedValue(undefined);
        jest.spyOn(client, 'close').mockImplementation(close);
        const call = jest
          .spyOn(client, 'call')
          .mockResolvedValueOnce({
            protocol: SUPPORTED_PROTOCOL_RANGE.max,
            worker: {
              machineId: 'worker-a',
              displayName: 'host',
              ptahVersion: 'test',
            },
          })
          .mockResolvedValueOnce({
            role: 'client',
            tokenId: 'legacy-grant',
            grant: { machineId: 'worker-a', workspaceIds: [] },
          });
        calls.set(options.machineId, call);
        return new MachineConnection({
          ...options,
          createClient: () => client,
          onState: (state) => {
            if (state.state === 'connected') {
              connected.set(
                options.machineId,
                writtenIds.get(options.machineId),
              );
            }
            options.onState?.(state);
          },
        });
      },
    });
    const unpaired = { machineId: 'unpaired', alias: 'unpaired' };
    const pending = { machineId: 'pending', alias: 'pending' };
    const journal = { pending: { slot: 'retained-slot' } };
    const write = registry.write.bind(registry);
    const list = jest.spyOn(service, 'list');
    const retry = jest.spyOn(service, 'retry');
    try {
      await registry.write({ machines: [...legacyEntries, unpaired, pending] });
      await security.update(pending.machineId, () => ({
        profile: { preset: 'trusted-lan', overrides: {} },
        credential: journal,
      }));
      jest.spyOn(registry, 'write').mockImplementation(async (data) => {
        await write(data);
        for (const entry of data.machines) {
          writtenIds.set(entry.machineId, entry.workerMachineId);
        }
      });
      const { coordinator, logger, reconnect } = start(service);
      await reconnect;
      expect(list.mock.invocationCallOrder[0]).toBeLessThan(
        retry.mock.invocationCallOrder[0],
      );
      expect(retry.mock.calls).toEqual(
        [...legacyEntries, unpaired].map(({ machineId }) => [machineId]),
      );
      expect(logger.warn).not.toHaveBeenCalled();
      expect(verifyWorkerHost).toHaveBeenCalledTimes(1);
      expect(verifyWorkerHost.mock.invocationCallOrder[0]).toBeLessThan(
        calls.get('gatsby')?.mock.invocationCallOrder[0] ?? -1,
      );
      for (const { machineId } of legacyEntries) {
        expect(get).toHaveBeenCalledWith(`remote-machine:${machineId}:token`);
        expect(calls.get(machineId)?.mock.calls).toEqual([
          ['hello', expect.any(Object)],
          ['auth', { token: 'legacy-bearer' }],
        ]);
        expect((await security.read(machineId))?.pin?.fingerprint).toBe(
          fingerprint,
        );
      }
      expect(connected).toEqual(
        new Map(legacyEntries.map(({ machineId }) => [machineId, 'worker-a'])),
      );
      expect((await registry.read()).machines).toEqual([
        ...legacyEntries.map((entry) => ({
          ...entry,
          workerMachineId: 'worker-a',
        })),
        unpaired,
        pending,
      ]);
      // Boot recovers the staged slot: the journal is cleared and re-pairing is required.
      expect((await security.read(pending.machineId))?.credential).toEqual({
        remoteRevocation: 'unknown',
      });
      expect(calls.get('unpaired')).not.toHaveBeenCalled();
      // Only the staged pending slot is deleted. Committed tokens stay.
      expect(deleteSecret.mock.calls).toEqual([
        ['remote-machine-pending:pending:retained-slot'],
      ]);
      expect(store).not.toHaveBeenCalled();
      expect(sshCommand).not.toHaveBeenCalled();
      coordinator.abort();
      coordinator.refs.remoteMachines?.dispose();
      expect(close).toHaveBeenCalledTimes(legacyEntries.length);
    } finally {
      service.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('continues other retries after a sanitized failure and leaves pending cleanup alone', async () => {
    const summary = (machineId: string): MachineSummary => ({
      machineId,
      alias: machineId,
      displayName: machineId,
      state: 'offline',
    });
    const pending = {
      ...summary('pending'),
      security: {
        revision: 1,
        profileState: 'configured',
        pairing: 'paired',
        trust: 'verified',
        tunnel: 'cleanup-pending',
        cleanupOperationId: 'retained-operation',
        keyring: 'available',
        credentialStorage: 'keyring',
      },
    } satisfies MachineSummary;
    const retry = jest
      .fn()
      .mockRejectedValueOnce(new Error('raw SSH diagnostics'));
    const { reconnect, logger } = start({
      list: async () => ({
        machines: [summary('offline'), pending, summary('other')],
      }),
      retry,
      dispose: jest.fn(),
    });
    await reconnect;
    expect(retry.mock.calls).toEqual([['offline'], ['other']]);
    expect(logger.warn.mock.calls).toEqual([
      [
        '[Ptah Electron] Remote machine connection failed',
        { machineId: 'offline' },
      ],
    ]);
    expect(pending.security.cleanupOperationId).toBe('retained-operation');
  });

  it('logs a sanitized list failure without rejecting boot', async () => {
    const retry = jest.fn();
    const { reconnect, logger } = start({
      list: jest.fn().mockRejectedValue(new Error('raw SSH diagnostics')),
      retry,
      dispose: jest.fn(),
    });
    await expect(reconnect).resolves.toBeUndefined();
    expect(retry).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls).toEqual([
      ['[Ptah Electron] Remote machines startup failed'],
    ]);
  });

  it('captures disposal before list settles and dispatches no retries after abort', async () => {
    let finishList!: (result: { machines: MachineSummary[] }) => void;
    const list = new Promise<{ machines: MachineSummary[] }>((resolve) => {
      finishList = resolve;
    });
    const retry = jest.fn();
    const dispose = jest.fn();
    const { coordinator, reconnect, logger } = start({
      list: () => list,
      retry,
      dispose,
    });
    coordinator.abort();
    coordinator.refs.remoteMachines?.dispose();
    finishList({
      machines: [
        {
          machineId: 'legacy',
          alias: 'legacy',
          displayName: 'legacy',
          state: 'offline',
        },
      ],
    });
    await reconnect;
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('wireRuntimePreWindow — boot ordering (B1)', () => {
  it('brings MCP up BEFORE the heavy boot that issues the first LLM query', () => {
    // The heavy boot → `bootThothRuntime` starts the memory boot scan, which
    // dials a real curator query per unscanned session. With bring-up after it,
    // those queries saw `mcpServerRunning: false` and ran tool-less while the
    // identical query later in the same boot got the tools.
    // `resolveMcpSessionWiring` reads `IMcpServerStatus.getPort()` live at
    // query time, so this ordering is the whole of the guarantee.
    expect(at('await startCodeExecutionMcp(')).toBeLessThan(
      at('booter.startOrJoin(startupWorkspaceRoot)'),
    );
  });

  it('keeps the rival-CLI registration out of the pre-window phase (TASK_2026_556)', () => {
    // `registerCodeExecutionMcpForSubagents` waits on `CliDetectionService`,
    // which probes every installed CLI in turn: 4-12 s measured, over 30 s at
    // the sum of the probe timeouts. Awaited before the window, it held the
    // app on the preparing shell for all of it — the intermittent e2e
    // start-up timeout. It belongs in `postWindow`, and nowhere before it.
    const postWindowBody = at(
      'const postWindow = async (): Promise<void> => {',
    );
    const registration = at('registerCodeExecutionMcpForSubagents({');

    expect(
      SOURCE.split('registerCodeExecutionMcpForSubagents(').length - 1,
    ).toBe(1);
    expect(registration).toBeGreaterThan(postWindowBody);
    expect(SOURCE).not.toContain('bringUpSubsystems(');
  });

  it('starts the subagent registration without holding the heavy boot behind it', () => {
    // Awaited ahead of `openWindowGate()`, the CLI probes kept the boot on
    // `starting` — and the user on the boot screen — for ~13 s while the real
    // boot took ~1.5 s. Started first so it still runs as early as before, but
    // never awaited, so the gate opens in the same tick.
    const registration = at(
      'void registerCodeExecutionMcpForSubagents({ container, logger: rpcLogger });',
    );
    const gate = at('booter.openWindowGate()');

    expect(registration).toBeLessThan(gate);
    expect(SOURCE.slice(registration, gate)).not.toContain('await ');
    expect(SOURCE).not.toContain('await registerCodeExecutionMcpForSubagents(');
  });

  it('registers the workspace-change listener after bring-up and immediately before the startup RESERVATION', () => {
    // No `await` may sit between registering the listener and reserving the
    // startup root's latch: an interleaved folder-change event would otherwise
    // create the entry for ITS root first, and the startup root would then
    // start a second, concurrent boot (TASK_2026_331 risk 3).
    const listener = at('workspaceProvider.onDidChangeWorkspaceFolders(');
    const reservation = at('booter.startOrJoin(startupWorkspaceRoot)');

    expect(at('await startCodeExecutionMcp(')).toBeLessThan(listener);
    expect(listener).toBeLessThan(reservation);
    expect(SOURCE.slice(listener, reservation)).not.toContain('await ');
  });

  it('propagates on a folder change ONLY when the root has already booted (TASK_2026_345)', () => {
    // A first switch to a root reserves its heavy boot, and that boot runs the
    // identical user-layer pass plus its own `activation` harness reconcile.
    // Propagating unconditionally beside it put two `mirrorAll` and two
    // `reconcile` passes on the same tree in the same second
    // (`tmp/logs/log.log:1206-1223`). The predicate must be read BEFORE
    // `startOrJoin`, which creates the entry — reading it after always answers
    // "reserved" and the propagation would never fire again.
    const read = at('const alreadyBooted = booter.isReserved(active)');
    const reserve = at('booter.startOrJoin(active)');
    const guard = at('if (alreadyBooted) {');
    const propagate = at("propagateHarness(container, active, 'workspace");

    expect(read).toBeLessThan(reserve);
    expect(reserve).toBeLessThan(guard);
    expect(guard).toBeLessThan(propagate);
    expect(SOURCE.slice(read, reserve)).not.toContain('await ');
    // Exactly one propagation call site in this file, and it is the guarded one.
    expect(SOURCE.split('propagateHarness(').length - 1).toBe(1);
  });

  it('has exactly one MCP start call site', () => {
    // The reorder moved the block; a merge that reintroduced the old one would
    // start MCP twice (idempotent, but a combined `bringUpSubsystems` would
    // also re-run `ensureRegisteredForSubagents` in front of the window).
    expect(SOURCE.split('startCodeExecutionMcp(').length - 1).toBe(1);
  });

  it('keeps the heavy boot out of the pre-window phase entirely', () => {
    // The window is created by `registerPostWindow`, which runs between
    // `wireRuntimePreWindow` and `postWindow()`. Anything that opens SQLite,
    // reconciles the harness or imports sessions from inside the pre-window
    // body would put itself back in front of the window.
    expect(SOURCE).not.toContain('bootThothRuntime');
    expect(SOURCE).not.toContain('scanAndImport');
    expect(SOURCE).not.toContain('reconcileHarness');
  });
});

describe('boot-heavy-services — the post-window boot (B1)', () => {
  it('opens SQLite FIRST, before the harness and the session import', () => {
    // Until the readiness contract lands there is no way for an RPC to learn
    // that SQLite is not open yet, so the ONLY bound on that window is this
    // ordering. `bootThothRuntime` awaits `openAndMigrate()` before its own
    // scans, so being first here is what makes the window short.
    const thoth = at('await bootThothRuntime(', BOOTER_SOURCE);
    expect(thoth).toBeLessThan(at('refreshUserLayer(', BOOTER_SOURCE));
    expect(thoth).toBeLessThan(at('reconcileHarness(', BOOTER_SOURCE));
    expect(thoth).toBeLessThan(at('scanAndImport(', BOOTER_SOURCE));
  });

  it('keeps the deliberate double harness reconcile', () => {
    // One pass before the network so a warm start has skills immediately, one
    // after the download so a cold first run does not wait for the NEXT app
    // start (TASK_2026_278). Collapsing them is defect 8.
    expect(BOOTER_SOURCE.split('reconcileHarness(').length - 1).toBe(2);
    // Two CALL SITES for the user-layer pass, same two moments. Since
    // TASK_2026_345 the mirror, the reconcile and the catalog sync are ONE
    // call — `refreshUserLayer` — behind a per-root coalescer, so a boot can no
    // longer run three separately-ordered steps that a concurrent propagation
    // could interleave with.
    expect(BOOTER_SOURCE.split('refreshUserLayer(').length - 1).toBe(2);
    expect(BOOTER_SOURCE).not.toContain('mirrorUserLayer(');
    expect(BOOTER_SOURCE).not.toContain('syncSkillRegistryCatalog(');
  });

  it('holds the one-shot boot as a promise per root, not a boolean', () => {
    // A boolean latch answers "has one started"; every caller needs "has one
    // finished". Keyed by NORMALIZED root so two spellings of one directory
    // join a single boot instead of starting two.
    expect(BOOTER_SOURCE).toContain(
      'const boots = new Map<string, Promise<void>>()',
    );
    expect(BOOTER_SOURCE).toContain('boots.set(key, reserved)');
    expect(BOOTER_SOURCE).toContain('normalizeWorkspaceRoot(workspaceRoot)');
    expect(BOOTER_SOURCE).not.toContain('hasBootedHeavyServices');
  });

  it('reserves synchronously — the map entry is created before any await', () => {
    const reserveStart = at(
      'startOrJoin(workspaceRoot: string | undefined): Promise<void> {',
      BOOTER_SOURCE,
    );
    const setEntry = at('boots.set(key, reserved)', BOOTER_SOURCE);
    expect(BOOTER_SOURCE.slice(reserveStart, setEntry)).not.toContain('await ');
  });
});

describe('the persistence gate (TASK_2026_347)', () => {
  /** The happy-path mark; the other call site is the aborted early return. */
  const HAPPY_PATH_MARK = 'sqliteOpen: thoth.sqliteConnection?.isOpen';

  it('opens the gate immediately after bootThothRuntime and before the mirror', () => {
    // `bootThothRuntime` awaits `openAndMigrate()` to completion, so this is
    // the first instant at which SQLite is open AND migrated. Marking earlier
    // would hand a waiter a database whose migration runner is still applying.
    const thoth = at('await bootThothRuntime(', BOOTER_SOURCE);
    const mark = at(HAPPY_PATH_MARK, BOOTER_SOURCE);

    expect(thoth).toBeLessThan(mark);
    expect(mark).toBeLessThan(at('refreshUserLayer(', BOOTER_SOURCE));
  });

  it('also settles the gate on the aborted early return', () => {
    // Otherwise a quit before the gate opens parks every gated consumer for the
    // rest of the process.
    const abortReturn = at('if (signal.aborted) {', BOOTER_SOURCE);
    const firstMark = at('coordinator.markPersistenceSettled(', BOOTER_SOURCE);

    expect(firstMark).toBeGreaterThan(abortReturn);
    expect(firstMark).toBeLessThan(
      at('await bootThothRuntime(', BOOTER_SOURCE),
    );
    expect(
      BOOTER_SOURCE.split('coordinator.markPersistenceSettled(').length - 1,
    ).toBe(2);
  });
});

describe('post-window — the gateway start is delegated and gated', () => {
  it('delegates to startMessagingGateway', () => {
    expect(POST_WINDOW_SOURCE).toContain('startMessagingGateway({');
    expect(POST_WINDOW_SOURCE).toContain('coordinator,');
  });

  it('skips the start under the e2e harness (TASK_2026_389)', () => {
    expect(POST_WINDOW_SOURCE).toContain(
      "skipStart: process.env['PTAH_E2E'] === '1',",
    );
  });

  it('no longer starts the gateway or the bridge inline', () => {
    // The inline IIFE ran during `registerPostWindow`, which is BEFORE
    // `coordinator.startPostWindow(...)` opens SQLite — the whole defect.
    expect(POST_WINDOW_SOURCE).not.toContain('await gateway.start()');
    expect(POST_WINDOW_SOURCE).not.toContain('bridge.start()');
    expect(POST_WINDOW_SOURCE).not.toContain('GATEWAY_STATUS_CHANGED');
  });
});

describe('wireRuntime — embedder warmup heap budget (C3)', () => {
  it('states the threshold once, as a named constant', () => {
    // It used to be an inline `200` in both the comparison and the message it
    // printed, so the two could drift and neither said what it was for.
    expect(SOURCE).toContain('const WARMUP_HEAP_DELTA_BUDGET_MB = 48');
    expect(SOURCE).not.toContain('budget: 200 MB');
  });

  it('measures the heap DELTA across warmup, not the absolute heap', () => {
    // The embedder runs in a utilityProcess, so `process.memoryUsage()` here
    // reports the MAIN process. Absolute heap tracked workspace size (56.3 /
    // 246.0 / 272.0 MB across three captures) and said nothing about warmup.
    // The delta is attributable, because the index cost is on both sides of
    // the subtraction.
    expect(SOURCE).toContain('const heapBeforeMb = heapUsedMb()');
    expect(SOURCE).toContain('const heapAfterMb = heapUsedMb()');
    expect(SOURCE).toContain('deltaMb > WARMUP_HEAP_DELTA_BUDGET_MB');
  });

  it('no longer calls the main-process heap "Worker heap"', () => {
    expect(SOURCE).not.toContain('Worker heap after warmup');
  });
});

describe('post-window — the boot guards end with the boot (TASK_2026_556)', () => {
  it('disarms the boot guards when the renderer fails to load', () => {
    // A failed renderer load never reaches the goal step, so without this the
    // process-level crash handlers would stay armed for the whole session.
    const loadCatch = POST_WINDOW_SOURCE.slice(
      POST_WINDOW_SOURCE.indexOf('mainWindow.loadFile(rendererPath).catch('),
    );
    const catchBody = loadCatch.slice(0, loadCatch.indexOf('});'));
    expect(catchBody).toContain("reportBootFailure('Renderer did not load'");
    expect(catchBody).toContain('disarmBootGuards()');
  });
});

describe('CLI install runner shutdown capture (TASK_2026_2421 review)', () => {
  it('captures the runner before the RPC surface that exposes agent:installCli is registered', () => {
    const preWindow = SOURCE.slice(
      at('export async function wireRuntimePreWindow('),
    );
    expect(
      at('captureCliInstallRunner(container, coordinator', preWindow),
    ).toBeLessThan(at('registerRpcSurface(', preWindow));
    // Not re-captured after the heavy boot, where a quit during boot missed it.
    const shutdownCapture = SOURCE.slice(
      at('export function captureShutdownHandles('),
    );
    expect(shutdownCapture).not.toContain('CLI_INSTALL_RUNNER');
  });
});

describe('GitHub shutdown capture', () => {
  it('captures setup before the RPC surface is registered', () => {
    const preWindow = SOURCE.slice(
      at('export async function wireRuntimePreWindow('),
    );
    expect(
      at('captureGithubSetup(container, coordinator', preWindow),
    ).toBeLessThan(at('registerRpcSurface(', preWindow));
  });
});
