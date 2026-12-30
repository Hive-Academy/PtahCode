import { RepositoryIdentityBackfillService } from '@ptah-extension/usage-analytics';
/**
 * Unit tests for `shutdownHostRuntime` — the one host-runtime teardown helper
 * (TASK_2026_326 finding 1).
 *
 * Two things make this worth pinning rather than trusting by inspection:
 *
 *   - The ORDER is a correctness property, not a style choice. An agent
 *     subprocess talks to its provider through a ptah-cli proxy lease, so
 *     stopping the proxy first strands a live child on a dead endpoint.
 *   - `PtahCliRegistry.disposeAll()` was called from NOWHERE in the CLI or the
 *     TUI before this helper existed, so the proxy half is new surface with no
 *     prior coverage anywhere in the graph.
 */

import {
  container as rootContainer,
  instanceCachingFactory,
  type DependencyContainer,
} from 'tsyringe';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers-tokens';
import { LANE_OUTCOME_TOKENS } from '@ptah-extension/lane-outcomes';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';

import {
  shutdownAgentProcesses,
  shutdownHostRuntime,
  shutdownPtahCliProxies,
  shutdownPlanUsage,
  shutdownWorkspaceWatcher,
  trackPlanUsageForShutdown,
} from './shutdown-host-runtime.js';

const LANE_COMPLETION_NOTIFIER_TOKEN = Symbol.for('LaneCompletionNotifier');
const AGENT_PROCESS_MANAGER_TOKEN = Symbol.for('AgentProcessManager');
const PTAH_CLI_REGISTRY_TOKEN = Symbol.for('SdkPtahCliRegistry');
const WORKSPACE_WATCHER_TOKEN = Symbol.for('PlatformWorkspaceWatcher');
const PLAN_USAGE_DISPOSER_TOKEN = Symbol.for('CliPlanUsageDisposer');

interface FakeSubsystems {
  agentDisposeAll: jest.Mock;
  proxyDisposeAll: jest.Mock;
  watcherDispose: jest.Mock;
  /** Ordered log of which half ran, appended by the two mocks above. */
  order: string[];
}

/**
 * Build a container double registering the two teardown tokens.
 *
 * `registered` selects which tokens answer `isRegistered === true`; anything
 * outside it behaves exactly like a `mode: 'minimal'` bootstrap, where neither
 * subsystem was ever registered.
 */
function makeContainer(
  registered: (symbol | typeof RepositoryIdentityBackfillService)[] = [
    AGENT_PROCESS_MANAGER_TOKEN,
    PTAH_CLI_REGISTRY_TOKEN,
  ],
  overrides: {
    agentDisposeAll?: jest.Mock;
    proxyDisposeAll?: jest.Mock;
    watcherDispose?: jest.Mock;
    backfillStop?: jest.Mock;
  } = {},
): { container: DependencyContainer; fakes: FakeSubsystems } {
  const order: string[] = [];
  const agentDisposeAll =
    overrides.agentDisposeAll ??
    jest.fn(async () => {
      order.push('agents');
    });
  const proxyDisposeAll =
    overrides.proxyDisposeAll ??
    // Deliberately synchronous — this mirrors the real
    // `PtahCliRegistry.disposeAll()`, which returns void, not a promise.
    jest.fn(() => {
      order.push('proxies');
    });

  const watcherDispose =
    overrides.watcherDispose ??
    jest.fn(() => {
      order.push('watcher');
    });

  const registeredSet = new Set(registered);
  const container = {
    isRegistered: jest.fn(
      (token: symbol | typeof RepositoryIdentityBackfillService) =>
        registeredSet.has(token),
    ),
    resolve: jest.fn(
      (token: symbol | typeof RepositoryIdentityBackfillService) => {
        if (token === RepositoryIdentityBackfillService)
          return { stop: overrides.backfillStop };
        if (token === AGENT_PROCESS_MANAGER_TOKEN) {
          return { disposeAll: agentDisposeAll };
        }
        if (token === PTAH_CLI_REGISTRY_TOKEN) {
          return { disposeAll: proxyDisposeAll };
        }
        if (token === WORKSPACE_WATCHER_TOKEN) {
          return { dispose: watcherDispose };
        }
        throw new Error(`unexpected token: ${String(token)}`);
      },
    ),
  } as unknown as DependencyContainer;

  return {
    container,
    fakes: { agentDisposeAll, proxyDisposeAll, watcherDispose, order },
  };
}

describe('shutdownHostRuntime', () => {
  let stderrSpy: jest.SpyInstance;

  beforeEach(() => {
    stderrSpy = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
  });

  afterEach(() => {
    stderrSpy.mockRestore();
  });

  describe('both subsystems registered', () => {
    it('disposes agent processes BEFORE ptah-cli proxies', async () => {
      const { container, fakes } = makeContainer();

      await shutdownHostRuntime(container);

      expect(fakes.order).toEqual(['agents', 'proxies']);
    });

    it('disposes a registered workspace watcher last, once', async () => {
      const { container, fakes } = makeContainer([
        AGENT_PROCESS_MANAGER_TOKEN,
        PTAH_CLI_REGISTRY_TOKEN,
        WORKSPACE_WATCHER_TOKEN,
      ]);

      await shutdownHostRuntime(container);

      expect(fakes.order).toEqual(['agents', 'proxies', 'watcher']);
      expect(fakes.watcherDispose).toHaveBeenCalledTimes(1);
    });

    it('disposes each subsystem exactly once', async () => {
      const { container, fakes } = makeContainer();

      await shutdownHostRuntime(container);

      expect(fakes.agentDisposeAll).toHaveBeenCalledTimes(1);
      expect(fakes.proxyDisposeAll).toHaveBeenCalledTimes(1);
    });

    it('waits for an async agent disposal to settle before starting the proxies', async () => {
      const order: string[] = [];
      const agentDisposeAll = jest.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push('agents');
      });
      const proxyDisposeAll = jest.fn(() => {
        order.push('proxies');
      });
      const { container } = makeContainer(
        [AGENT_PROCESS_MANAGER_TOKEN, PTAH_CLI_REGISTRY_TOKEN],
        { agentDisposeAll, proxyDisposeAll },
      );

      await shutdownHostRuntime(container);

      expect(order).toEqual(['agents', 'proxies']);
    });
  });

  describe('missing registrations', () => {
    it('does not throw and disposes nothing when neither token is registered', async () => {
      const { container, fakes } = makeContainer([]);

      await expect(shutdownHostRuntime(container)).resolves.toBeUndefined();

      expect(fakes.agentDisposeAll).not.toHaveBeenCalled();
      expect(fakes.proxyDisposeAll).not.toHaveBeenCalled();
      expect(container.resolve).not.toHaveBeenCalled();
    });

    it('still disposes the proxies when the agent manager is missing', async () => {
      const { container, fakes } = makeContainer([PTAH_CLI_REGISTRY_TOKEN]);

      await expect(shutdownHostRuntime(container)).resolves.toBeUndefined();

      expect(fakes.agentDisposeAll).not.toHaveBeenCalled();
      expect(fakes.proxyDisposeAll).toHaveBeenCalledTimes(1);
    });

    it('still disposes the agents when the ptah-cli registry is missing', async () => {
      const { container, fakes } = makeContainer([AGENT_PROCESS_MANAGER_TOKEN]);

      await expect(shutdownHostRuntime(container)).resolves.toBeUndefined();

      expect(fakes.agentDisposeAll).toHaveBeenCalledTimes(1);
      expect(fakes.proxyDisposeAll).not.toHaveBeenCalled();
    });

    /**
     * Pins the `typeof isRegistered === 'function'` guard: the SDK-init-failure
     * teardown runs against partial container doubles, and a `TypeError` there
     * would mask `sdk_init_failed` (see `with-engine.spec.ts`).
     */
    it('does not throw when the container has no isRegistered at all', async () => {
      const partial = {
        resolve: jest.fn(),
      } as unknown as DependencyContainer;

      await expect(shutdownHostRuntime(partial)).resolves.toBeUndefined();
      expect(partial.resolve).not.toHaveBeenCalled();
    });

    it('does not throw when there is no container at all', async () => {
      await expect(shutdownHostRuntime(undefined)).resolves.toBeUndefined();
    });
  });

  describe('failure isolation', () => {
    it('runs proxy disposal even when agent disposal rejects', async () => {
      const agentDisposeAll = jest.fn(async () => {
        throw new Error('agent teardown exploded');
      });
      const { container, fakes } = makeContainer(
        [AGENT_PROCESS_MANAGER_TOKEN, PTAH_CLI_REGISTRY_TOKEN],
        { agentDisposeAll },
      );

      await expect(shutdownHostRuntime(container)).resolves.toBeUndefined();

      expect(fakes.proxyDisposeAll).toHaveBeenCalledTimes(1);
      const written = stderrSpy.mock.calls.map((c) => String(c[0]));
      expect(
        written.some((line) => line.includes('agent process disposal failed')),
      ).toBe(true);
      expect(
        written.some((line) => line.includes('agent teardown exploded')),
      ).toBe(true);
    });

    it('runs proxy disposal even when agent disposal throws synchronously', async () => {
      const agentDisposeAll = jest.fn(() => {
        throw new Error('sync agent boom');
      });
      const { container, fakes } = makeContainer(
        [AGENT_PROCESS_MANAGER_TOKEN, PTAH_CLI_REGISTRY_TOKEN],
        { agentDisposeAll },
      );

      await expect(shutdownHostRuntime(container)).resolves.toBeUndefined();

      expect(fakes.proxyDisposeAll).toHaveBeenCalledTimes(1);
    });

    it('absorbs a proxy disposal failure without disturbing the agent half', async () => {
      const proxyDisposeAll = jest.fn(() => {
        throw new Error('proxy teardown exploded');
      });
      const { container, fakes } = makeContainer(
        [AGENT_PROCESS_MANAGER_TOKEN, PTAH_CLI_REGISTRY_TOKEN],
        { proxyDisposeAll },
      );

      await expect(shutdownHostRuntime(container)).resolves.toBeUndefined();

      expect(fakes.agentDisposeAll).toHaveBeenCalledTimes(1);
      const written = stderrSpy.mock.calls.map((c) => String(c[0]));
      expect(
        written.some((line) => line.includes('ptah-cli proxy disposal failed')),
      ).toBe(true);
    });

    it('absorbs each resolve() failure and still attempts the usage sink drain', async () => {
      const container = {
        isRegistered: jest.fn(() => true),
        resolve: jest.fn(() => {
          throw new Error('resolution failed');
        }),
      } as unknown as DependencyContainer;

      await expect(shutdownHostRuntime(container)).resolves.toBeUndefined();

      // Every step was attempted — one failure does not skip the next.
      expect(
        (container.resolve as jest.Mock).mock.calls.map(([token]) => token),
      ).toEqual([
        RepositoryIdentityBackfillService,
        PLAN_USAGE_DISPOSER_TOKEN,
        LANE_COMPLETION_NOTIFIER_TOKEN,
        AGENT_PROCESS_MANAGER_TOKEN,
        PTAH_CLI_REGISTRY_TOKEN,
        LANE_OUTCOME_TOKENS.DISPOSER,
        PLATFORM_TOKENS.SESSION_USAGE_SINK,
        WORKSPACE_WATCHER_TOKEN,
      ]);
      expect(stderrSpy.mock.calls.map(([message]) => String(message))).toEqual(
        expect.arrayContaining([
          expect.stringContaining(
            'session usage drain failed: resolution failed',
          ),
        ]),
      );
    });
  });

  describe('workspace watcher', () => {
    it('is not resolved when unregistered', async () => {
      const { container, fakes } = makeContainer();

      await shutdownWorkspaceWatcher(container);

      expect(fakes.watcherDispose).not.toHaveBeenCalled();
      expect(container.resolve).not.toHaveBeenCalled();
    });

    it('absorbs a throwing dispose and reports it on stderr', async () => {
      const watcherDispose = jest.fn(() => {
        throw new Error('watch host kill failed');
      });
      const { container } = makeContainer([WORKSPACE_WATCHER_TOKEN], {
        watcherDispose,
      });

      await expect(shutdownHostRuntime(container)).resolves.toBeUndefined();

      const written = stderrSpy.mock.calls.map((c) => String(c[0]));
      expect(
        written.some((line) =>
          line.includes(
            'workspace watcher disposal failed: watch host kill failed',
          ),
        ),
      ).toBe(true);
    });
  });

  it('awaits lane outcomes and continues shutdown after a disposal failure', async () => {
    const token = LANE_OUTCOME_TOKENS.DISPOSER;
    const order: string[] = [];
    const container = {
      isRegistered: jest.fn((candidate: symbol) => candidate === token),
      resolve: jest.fn(() => ({
        dispose: async () => {
          order.push('lane outcomes');
          throw new Error('journal drain failed');
        },
      })),
    } as unknown as DependencyContainer;

    await expect(shutdownHostRuntime(container)).resolves.toBeUndefined();
    expect(order).toEqual(['lane outcomes']);
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'lane outcomes disposal failed: journal drain failed',
      ),
    );
  });

  it('drains after agent reap and before watcher disposal', async () => {
    const order: string[] = [];
    const container = {
      isRegistered: jest.fn(() => true),
      resolve: jest.fn(
        (token: symbol | typeof RepositoryIdentityBackfillService) => {
          if (token === AGENT_PROCESS_MANAGER_TOKEN)
            return {
              disposeAll: async () => {
                order.push('agents');
              },
            };
          if (token === PTAH_CLI_REGISTRY_TOKEN)
            return {
              disposeAll: () => {
                order.push('proxies');
              },
            };
          if (token === LANE_OUTCOME_TOKENS.DISPOSER)
            return {
              dispose: async () => {
                order.push('outcomes');
              },
            };
          if (token === PLAN_USAGE_DISPOSER_TOKEN)
            return {
              dispose: async () => {
                order.push('plan usage');
              },
            };
          if (token === WORKSPACE_WATCHER_TOKEN)
            return {
              dispose: () => {
                order.push('watcher');
              },
            };
          throw new Error(`unexpected token: ${String(token)}`);
        },
      ),
    } as Pick<DependencyContainer, 'isRegistered' | 'resolve'>;

    await shutdownHostRuntime(container as DependencyContainer);
    expect(order).toEqual([
      'plan usage',
      'agents',
      'proxies',
      'outcomes',
      'watcher',
    ]);
  });

  it('saves held reports before the agents end, and goes on after 2 s when the save hangs', async () => {
    jest.useFakeTimers();
    try {
      const order: string[] = [];
      const container = {
        isRegistered: (token: symbol) =>
          token === LANE_COMPLETION_NOTIFIER_TOKEN ||
          token === AGENT_PROCESS_MANAGER_TOKEN,
        resolve: (token: symbol) =>
          token === LANE_COMPLETION_NOTIFIER_TOKEN
            ? {
                dispose: () => {
                  order.push('held reports');
                  return new Promise<void>(() => undefined);
                },
              }
            : { disposeAll: async () => void order.push('agents') },
      } as unknown as DependencyContainer;
      const done = shutdownHostRuntime(container);
      await jest.advanceTimersByTimeAsync(1_999);
      expect(order).toEqual(['held reports']);
      await jest.advanceTimersByTimeAsync(1);
      await done;
      expect(order).toEqual(['held reports', 'agents']);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([true, false])(
    'disposes the plan usage service only after use (used: %s)',
    async (used) => {
      const container = rootContainer.createChildContainer();
      const dispose = jest.fn(async () => undefined);
      const create = jest.fn(() => ({ dispose }));
      container.register(AUTH_PROVIDERS_TOKENS.PLAN_USAGE_SERVICE, {
        useFactory: instanceCachingFactory(create),
      });
      trackPlanUsageForShutdown(container);
      if (used) container.resolve(AUTH_PROVIDERS_TOKENS.PLAN_USAGE_SERVICE);

      await shutdownPlanUsage(container);
      expect(create).toHaveBeenCalledTimes(used ? 1 : 0);
      expect(dispose).toHaveBeenCalledTimes(used ? 1 : 0);
    },
  );

  it('continues after 2 s when a limit read does not stop', async () => {
    jest.useFakeTimers();
    try {
      const agents = jest.fn(async () => undefined);
      const container = {
        isRegistered: (token: symbol) =>
          token === PLAN_USAGE_DISPOSER_TOKEN ||
          token === AGENT_PROCESS_MANAGER_TOKEN,
        resolve: (token: symbol) =>
          token === AGENT_PROCESS_MANAGER_TOKEN
            ? { disposeAll: agents }
            : { dispose: () => new Promise<void>(() => undefined) },
      } as unknown as DependencyContainer;
      const done = shutdownHostRuntime(container);
      await jest.advanceTimersByTimeAsync(1999);
      expect(agents).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      await done;
      expect(agents).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  describe('individual halves', () => {
    it('shutdownAgentProcesses touches only the agent manager', async () => {
      const { container, fakes } = makeContainer();

      await shutdownAgentProcesses(container);

      expect(fakes.agentDisposeAll).toHaveBeenCalledTimes(1);
      expect(fakes.proxyDisposeAll).not.toHaveBeenCalled();
    });

    it('shutdownPtahCliProxies touches only the ptah-cli registry', async () => {
      const { container, fakes } = makeContainer();

      await shutdownPtahCliProxies(container);

      expect(fakes.proxyDisposeAll).toHaveBeenCalledTimes(1);
      expect(fakes.agentDisposeAll).not.toHaveBeenCalled();
    });
  });
});

describe('repository backfill teardown (TASK_2026_2254_b94b)', () => {
  it('stops backfill in normal and repeated common shutdown', async () => {
    const backfillStop = jest.fn();
    const { container } = makeContainer([RepositoryIdentityBackfillService], {
      backfillStop,
    });
    await shutdownHostRuntime(container);
    await shutdownHostRuntime(container);
    expect(backfillStop).toHaveBeenCalledTimes(2);
  });

  it('tolerates partial initialization without backfill registration', async () => {
    const { container } = makeContainer([]);
    await expect(shutdownHostRuntime(container)).resolves.toBeUndefined();
    expect(container.resolve).not.toHaveBeenCalled();
  });

  it('isolates an unresolvable backfill and still stops other subsystems', async () => {
    const { container, fakes } = makeContainer([
      RepositoryIdentityBackfillService,
      AGENT_PROCESS_MANAGER_TOKEN,
    ]);
    const stderr = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    jest.spyOn(container, 'resolve').mockImplementationOnce(() => {
      throw new Error('unresolvable backfill');
    });
    try {
      await expect(shutdownHostRuntime(container)).resolves.toBeUndefined();
      expect(fakes.agentDisposeAll).toHaveBeenCalledTimes(1);
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining('unresolvable backfill'),
      );
    } finally {
      stderr.mockRestore();
    }
  });
});
