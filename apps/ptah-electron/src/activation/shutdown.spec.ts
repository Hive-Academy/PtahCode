/**
 * The run-check kill on `will-quit` (TASK_2026_614 G.4, decision G-A).
 *
 * A live `ptah_run_check` owns an Nx process tree that outlives the app unless
 * killed, and the kill is not done when its call returns (win32 `taskkill`
 * after a dynamic import, POSIX SIGKILL after a grace timer). So a running
 * check defers the quit, and the quit is re-issued only after the kill has
 * finished or its budget has run out.
 */

import 'reflect-metadata';
import { container } from 'tsyringe';
import { ElectronDIContainer } from '../di/container';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers';
import type { CodexThreadIdentity } from '@ptah-extension/codex-runtime';
import {
  createElectronCodexBindingHandle,
  createElectronCodexSessionState,
  createElectronCodexShutdownStore,
} from '../di/codex-session-binding';
import {
  killRunningChecks,
  runningCheckPids,
} from '@ptah-extension/vscode-lm-tools';
import { createEmptyBootRefs } from './boot-coordinator';
import type { BootRefs } from './boot-coordinator';
import {
  GITHUB_SETUP_STOP_BUDGET_MS,
  CHAT_SESSION_DISPOSE_BUDGET_MS,
  CODEX_SIGN_IN_STOP_BUDGET_MS,
  MCP_GATEWAY_DISPOSE_BUDGET_MS,
  RUN_CHECK_KILL_BUDGET_MS,
  TASK_END_HOOK_STOP_BUDGET_MS,
  USAGE_IMPORT_WORKER_EXIT_BUDGET_MS,
  CODEX_DISPOSE_BUDGET_MS,
  PROVIDER_SESSION_DISPOSE_BUDGET_MS,
  PROVIDER_SESSION_LEDGER_FLUSH_BUDGET_MS,
  handleWillQuit,
  requiresDeferredDisposal,
  type QuitSequenceDeps,
} from './shutdown';

import {
  disposeElectronCodexBindings,
  hasElectronCodexBindings,
} from '../di/codex-binding-registry';
import {
  disposeElectronProviderSessionBindings,
  flushElectronProviderSessionPidLedgers,
  hasElectronProviderSessionBindings,
  hasElectronProviderSessionPidLedgers,
} from '../di/provider-session-binding-registry';

// Keep the real binding shutdown helpers without loading unrelated RPC handlers.
// These control factories are not used by the shutdown scenarios below.
jest.mock('@ptah-extension/rpc-handlers', () => ({
  createNativeSessionControls: jest.fn(),
  createLegacySessionControlPorts: jest.fn(),
  createLegacyCodexSessionSettings: jest.fn(),
}));

jest.mock('../di/codex-binding-registry', () => ({
  ...jest.requireActual<typeof import('../di/codex-binding-registry')>(
    '../di/codex-binding-registry',
  ),
  disposeElectronCodexBindings: jest.fn(async () => undefined),
  hasElectronCodexBindings: jest.fn(() => false),
}));

jest.mock('../di/provider-session-binding-registry', () => ({
  disposeElectronProviderSessionBindings: jest.fn(async () => undefined),
  hasElectronProviderSessionBindings: jest.fn(() => false),
  flushElectronProviderSessionPidLedgers: jest.fn(async () => undefined),
  hasElectronProviderSessionPidLedgers: jest.fn(() => false),
}));

jest.mock('@ptah-extension/vscode-lm-tools', () => ({
  BROWSER_PROFILE_HOST_TOKEN: Symbol.for('BrowserProfileHost'),
  killRunningChecks: jest.fn(async () => undefined),
  runningCheckPids: jest.fn(() => []),
}));

const kill = jest.mocked(killRunningChecks);
const pids = jest.mocked(runningCheckPids);

/** Refs with only the SQLite connection and diagnostics, both recording. */
function minimalRefs(order: string[]): BootRefs {
  const refs = createEmptyBootRefs();
  refs.sqliteConnection = {
    close: () => order.push('sqliteConnection'),
  } as unknown as BootRefs['sqliteConnection'];
  refs.diagnostics = {
    dispose: () => order.push('diagnostics'),
  } as unknown as BootRefs['diagnostics'];
  return refs;
}

function quitDeps(refs: BootRefs) {
  return {
    refs,
    codexSignIn: {
      isActive: () => false,
      stop: async () => undefined,
    } as QuitSequenceDeps['codexSignIn'],
    abortBoot: jest.fn(),
    isBootRunning: () => false,
    awaitBootCompletion: async () => undefined,
    flushWorkspacePersistence: jest.fn(),
    flushSessionMetadataStores: jest.fn(async () => undefined),
    clearTimers: jest.fn(),
    disposeVoiceWorker: jest.fn(),
    disposeMcpGateway: jest.fn(),
    disposeSpaceConnections: jest.fn(() => Promise.resolve()),
    deferQuit: jest.fn(),
    quit: jest.fn(),
  };
}

async function flushMicrotasks(turns = 30): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('will-quit — the run-check kill', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    kill.mockReset().mockResolvedValue(undefined);
    pids.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('closes an idle remote service on the synchronous path', () => {
    const deps = quitDeps(minimalRefs([]));
    const remote = {
      hasShutdownWork: () => false,
      closeNow: jest.fn(),
      shutdown: jest.fn(),
    };
    deps.refs.remoteAccess = remote;
    expect(handleWillQuit(deps)).toBe(true);
    expect(remote.closeNow).toHaveBeenCalledTimes(1);
    expect(remote.shutdown).not.toHaveBeenCalled();
  });

  it.each([100, 6000])(
    'waits for remote shutdown (%i ms) up to five seconds',
    async (delay) => {
      const deps = quitDeps(minimalRefs([]));
      const shutdown = jest.fn(
        () => new Promise<void>((done) => setTimeout(done, delay)),
      );
      deps.refs.remoteAccess = {
        hasShutdownWork: () => true,
        closeNow: jest.fn(),
        shutdown,
      };
      expect(handleWillQuit(deps)).toBe(false);
      await flushMicrotasks();
      expect(shutdown).toHaveBeenCalledWith({ budgetMs: 5000 });
      expect(deps.quit).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(Math.min(delay, 5000));
      expect(deps.quit).toHaveBeenCalledTimes(1);
    },
  );

  it('awaits plan usage fallback disposal before quitting', async () => {
    const dispose = jest.fn(async () => undefined);
    jest
      .spyOn(ElectronDIContainer, 'isRegistered')
      .mockImplementation(
        (token) => token === AUTH_PROVIDERS_TOKENS.PLAN_USAGE_SERVICE,
      );
    jest.spyOn(ElectronDIContainer, 'resolve').mockReturnValue({ dispose });
    const deps = quitDeps(minimalRefs([]));
    expect(handleWillQuit(deps)).toBe(false);
    await flushMicrotasks();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  describe('real-profile browsers', () => {
    function registered(live: boolean, dispose: () => Promise<void>) {
      jest
        .spyOn(ElectronDIContainer, 'isRegistered')
        .mockImplementation(
          (token) => token === Symbol.for('BrowserProfileHost'),
        );
      jest
        .spyOn(ElectronDIContainer, 'resolve')
        .mockReturnValue({ hasLiveBrowser: () => live, dispose });
      return quitDeps(minimalRefs([]));
    }

    it('quits only after Chrome closed', async () => {
      let closed: () => void = () => undefined;
      const deps = registered(
        true,
        () => new Promise<void>((resolve) => (closed = resolve)),
      );
      expect(handleWillQuit(deps)).toBe(false);
      await flushMicrotasks();
      expect(deps.quit).not.toHaveBeenCalled();
      closed();
      await flushMicrotasks();
      expect(deps.quit).toHaveBeenCalledTimes(1);
    });

    it('quits although the close fails', async () => {
      const deps = registered(true, async () => {
        throw new Error('no answer');
      });
      expect(handleWillQuit(deps)).toBe(false);
      await flushMicrotasks();
      expect(deps.quit).toHaveBeenCalledTimes(1);
    });

    it('does not defer the quit without an open browser', () => {
      expect(
        requiresDeferredDisposal(registered(false, async () => undefined).refs),
      ).toBe(false);
    });
  });

  it('defers the quit while a check is running, with nothing else to await', () => {
    pids.mockReturnValue([4242]);
    const deps = quitDeps(minimalRefs([]));

    expect(requiresDeferredDisposal(deps.refs)).toBe(true);
    expect(handleWillQuit(deps)).toBe(false);
    expect(deps.deferQuit).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledTimes(1);
  });

  it('re-issues the quit only after the kill has finished', async () => {
    pids.mockReturnValue([4242]);
    kill.mockImplementation(
      () => new Promise<void>((resolve) => setTimeout(resolve, 1000)),
    );
    const order: string[] = [];
    const deps = quitDeps(minimalRefs(order));

    handleWillQuit(deps);
    await flushMicrotasks();

    // The rest of the teardown does not queue behind the kill...
    expect(order).toEqual(['sqliteConnection', 'diagnostics']);
    // ...but the quit does.
    expect(deps.quit).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1000);
    await flushMicrotasks();

    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('quits anyway once a wedged kill exceeds its budget', async () => {
    pids.mockReturnValue([4242]);
    kill.mockImplementation(() => new Promise<void>(() => undefined));
    const deps = quitDeps(minimalRefs([]));

    handleWillQuit(deps);
    await flushMicrotasks();
    expect(deps.quit).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(RUN_CHECK_KILL_BUDGET_MS);
    await flushMicrotasks();

    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Run-check kill exceeded'),
    );
  });

  it('stays synchronous when no check is running and nothing else waits', () => {
    const order: string[] = [];
    const deps = quitDeps(minimalRefs(order));

    expect(requiresDeferredDisposal(deps.refs)).toBe(false);
    expect(handleWillQuit(deps)).toBe(true);
    expect(deps.deferQuit).not.toHaveBeenCalled();
    expect(order).toEqual(['sqliteConnection', 'diagnostics']);
  });

  it('awaits agent reap, lane outcomes, then SQLite close before re-issuing quit', async () => {
    const order: string[] = [];
    let finish!: () => void;
    const refs = minimalRefs(order);
    refs.laneOutcomesDisposer = {
      dispose: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
          order.push('lane outcomes');
        }),
    };
    refs.agentProcessManager = {
      disposeAll: async () => {
        order.push('agent reap');
      },
    };
    const deps = quitDeps(refs);

    expect(handleWillQuit(deps)).toBe(false);
    await flushMicrotasks();
    expect(order).toEqual(['agent reap', 'lane outcomes']);
    expect(deps.quit).not.toHaveBeenCalled();

    finish();
    await flushMicrotasks();
    expect(order).toEqual([
      'agent reap',
      'lane outcomes',
      'sqliteConnection',
      'diagnostics',
    ]);
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('stops the WAL checkpoint scheduler before SQLite close', () => {
    const order: string[] = [];
    const refs = minimalRefs(order);
    refs.walCheckpointScheduler = {
      dispose: () => {
        order.push('walCheckpointScheduler');
      },
    };

    expect(handleWillQuit(quitDeps(refs))).toBe(true);

    expect(order).toEqual([
      'walCheckpointScheduler',
      'sqliteConnection',
      'diagnostics',
    ]);
  });

  it('aborts and awaits the review worker before SQLite close', async () => {
    const order: string[] = [];
    let finish!: () => void;
    const refs = minimalRefs(order);
    refs.reviewWorker = {
      dispose: () => {
        order.push('review abort');
      },
      awaitStopped: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
          order.push('review wait');
        }),
    };
    const deps = quitDeps(refs);
    expect(handleWillQuit(deps)).toBe(false);
    await flushMicrotasks();
    expect(order).toEqual(['review abort', 'review wait']);
    finish();
    await flushMicrotasks();
    expect(order).toEqual([
      'review abort',
      'review wait',
      'sqliteConnection',
      'diagnostics',
    ]);
  });

  it('disposes and awaits the task-end hook before SQLite close', async () => {
    const order: string[] = [];
    let finish!: () => void;
    const refs = minimalRefs(order);
    refs.taskEndHook = {
      dispose: () => {
        order.push('task-end dispose');
      },
      awaitStopped: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
          order.push('task-end wait');
        }),
    };
    expect(requiresDeferredDisposal(refs)).toBe(true);
    expect(handleWillQuit(quitDeps(refs))).toBe(false);
    await flushMicrotasks();
    expect(order).toEqual(['task-end dispose', 'task-end wait']);
    finish();
    await flushMicrotasks();
    expect(order).toEqual([
      'task-end dispose',
      'task-end wait',
      'sqliteConnection',
      'diagnostics',
    ]);
  });

  it('stops waiting for the task-end hook at its budget', async () => {
    const order: string[] = [];
    const refs = minimalRefs(order);
    refs.taskEndHook = {
      dispose: () => {
        order.push('task-end dispose');
      },
      awaitStopped: () =>
        new Promise<void>(() => {
          order.push('task-end wait');
        }),
    };
    expect(handleWillQuit(quitDeps(refs))).toBe(false);
    await jest.advanceTimersByTimeAsync(TASK_END_HOOK_STOP_BUDGET_MS - 1);
    expect(order).toEqual(['task-end dispose', 'task-end wait']);
    await jest.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(order).toEqual([
      'task-end dispose',
      'task-end wait',
      'sqliteConnection',
      'diagnostics',
    ]);
  });

  it('disposes and awaits the usage import worker before SQLite close', async () => {
    const order: string[] = [];
    let exited!: () => void;
    const refs = minimalRefs(order);
    refs.usageImportWorker = {
      dispose: () =>
        new Promise<void>((resolve) => {
          order.push('usage import dispose');
          exited = resolve;
        }),
    };
    expect(requiresDeferredDisposal(refs)).toBe(true);
    expect(handleWillQuit(quitDeps(refs))).toBe(false);
    await flushMicrotasks();
    expect(order).toEqual(['usage import dispose']);
    exited();
    await flushMicrotasks();
    expect(order).toEqual([
      'usage import dispose',
      'sqliteConnection',
      'diagnostics',
    ]);
  });

  it('stops waiting for the usage import worker at its budget', async () => {
    const order: string[] = [];
    const refs = minimalRefs(order);
    refs.usageImportWorker = {
      dispose: () =>
        new Promise<void>(() => {
          order.push('usage import dispose');
        }),
    };
    expect(handleWillQuit(quitDeps(refs))).toBe(false);
    await jest.advanceTimersByTimeAsync(USAGE_IMPORT_WORKER_EXIT_BUDGET_MS - 1);
    expect(order).toEqual(['usage import dispose']);
    await jest.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(order).toEqual([
      'usage import dispose',
      'sqliteConnection',
      'diagnostics',
    ]);
  });

  it('treats a null task-end hook as nothing to wait for', () => {
    const order: string[] = [];
    const refs = minimalRefs(order);
    expect(refs.taskEndHook).toBeNull();
    expect(requiresDeferredDisposal(refs)).toBe(false);
    expect(handleWillQuit(quitDeps(refs))).toBe(true);
    expect(order).toEqual(['sqliteConnection', 'diagnostics']);
  });
});

describe('will-quit — Codex sign-in stop', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    kill.mockReset().mockResolvedValue(undefined);
    pids.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('defers an active sign-in and waits for its stop before quitting', async () => {
    const order: string[] = [];
    let finish!: () => void;
    const deps = quitDeps(minimalRefs(order));
    deps.codexSignIn = {
      isActive: () => true,
      stop: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            order.push('codexSignIn');
            finish = resolve;
          }),
      ),
    };

    expect(handleWillQuit(deps)).toBe(false);
    expect(deps.deferQuit).toHaveBeenCalledTimes(1);
    expect(deps.codexSignIn.stop).toHaveBeenCalledTimes(1);
    expect(order.indexOf('codexSignIn')).toBeLessThan(
      order.indexOf('sqliteConnection'),
    );
    await flushMicrotasks();
    expect(deps.quit).not.toHaveBeenCalled();

    finish();
    await flushMicrotasks();
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('keeps the synchronous path for an inactive sign-in', () => {
    const deps = quitDeps(minimalRefs([]));
    const stop = jest.fn(async () => undefined);
    deps.codexSignIn = { isActive: () => false, stop };

    expect(handleWillQuit(deps)).toBe(true);
    expect(deps.deferQuit).not.toHaveBeenCalled();
    expect(deps.quit).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('continues quitting when stop rejects', async () => {
    const deps = quitDeps(minimalRefs([]));
    deps.codexSignIn = {
      isActive: () => true,
      stop: jest.fn(async () => {
        throw new Error('stop failed');
      }),
    };

    expect(handleWillQuit(deps)).toBe(false);
    await flushMicrotasks();
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Codex sign-in stop failed'),
      expect.any(Error),
    );
  });

  it('continues quitting after the two-second stop budget', async () => {
    const deps = quitDeps(minimalRefs([]));
    deps.codexSignIn = {
      isActive: () => true,
      stop: jest.fn(() => new Promise<void>(() => undefined)),
    };

    expect(handleWillQuit(deps)).toBe(false);
    await flushMicrotasks();
    expect(deps.quit).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(CODEX_SIGN_IN_STOP_BUDGET_MS);
    await flushMicrotasks();
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Codex sign-in stop exceeded 2000 ms'),
    );
  });
});

describe('will-quit ? Codex bindings', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    pids.mockReturnValue([]);
    jest.mocked(hasElectronCodexBindings).mockReturnValue(true);
    jest.mocked(disposeElectronCodexBindings).mockReset();
  });

  afterEach(() => {
    jest.mocked(hasElectronCodexBindings).mockReturnValue(false);
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('continues teardown and the final flush after a rejected Codex close', async () => {
    const failure = new Error('scope close failed');
    jest.mocked(disposeElectronCodexBindings).mockRejectedValue(failure);
    const order: string[] = [];
    const deps = quitDeps(minimalRefs(order));
    deps.disposeVoiceWorker.mockImplementation(() => {
      order.push('voice');
    });
    deps.flushSessionMetadataStores.mockImplementation(async () => {
      order.push('flush');
    });
    expect(handleWillQuit(deps)).toBe(false);
    await flushMicrotasks();
    expect(order).toEqual([
      'flush',
      'sqliteConnection',
      'voice',
      'diagnostics',
      'flush',
    ]);
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Codex bindings dispose failed'),
      failure,
    );
  });

  it('stages inactive metadata before SQLite closes when the scope close exceeds its budget', async () => {
    const order: string[] = [];
    const identity: CodexThreadIdentity = {
      threadId: 'thread-1',
      contextId: 'context-1',
      processGeneration: 1,
      normalizedHome: '/home',
      workspaceId: '/work',
      providerId: 'codex',
      profileFingerprint: 'fingerprint',
    };
    let metadataState = 'active';
    const markInactive = jest.fn(async () => {
      metadataState = 'inactive';
      order.push('markInactive');
    });
    const store = createElectronCodexShutdownStore({
      persist: async () => undefined,
      read: async () => identity,
      markInactive,
    });
    await store.persist(identity);
    const otherIdentity = {
      ...identity,
      threadId: 'thread-2',
      contextId: 'context-2',
    };
    await store.persist(otherIdentity);
    const parent = container.createChildContainer();
    let releaseClose: () => void = () => undefined;
    const pendingClose = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    const binding = createElectronCodexBindingHandle({
      routing: {
        capabilities: { nativeCodex: true, nativeCodexGateway: true },
      },
      scopes: new Set([
        {
          container: parent,
          dispose: async () => {
            await pendingClose;
            await store.markInactive(identity);
          },
        },
      ]),
      record: { dispose: jest.fn() },
      lookup: { dispose: jest.fn() },
      store,
      state: createElectronCodexSessionState(parent),
      disposed: false,
    });
    jest
      .mocked(disposeElectronCodexBindings)
      .mockImplementation(
        jest.requireActual<typeof import('../di/codex-binding-registry')>(
          '../di/codex-binding-registry',
        ).disposeElectronCodexBindings,
      );
    const deps = quitDeps(minimalRefs(order));
    deps.flushSessionMetadataStores.mockImplementation(async () => {
      order.push('flush');
    });
    try {
      handleWillQuit(deps);
      await flushMicrotasks();
      expect(metadataState).toBe('inactive');
      expect(order).toEqual(['flush', 'markInactive', 'markInactive']);
      expect(deps.quit).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(CODEX_DISPOSE_BUDGET_MS);
      await flushMicrotasks();
      expect(order).toEqual([
        'flush',
        'markInactive',
        'markInactive',
        'sqliteConnection',
        'diagnostics',
        'flush',
      ]);
      expect(deps.quit).toHaveBeenCalledTimes(1);
      releaseClose();
      await binding.dispose();
      expect(markInactive).toHaveBeenCalledTimes(2);
      expect(markInactive).toHaveBeenCalledWith(identity);
      expect(markInactive).toHaveBeenCalledWith(otherIdentity);
    } finally {
      releaseClose();
      await binding.dispose();
      await parent.dispose();
    }
  });

  it('drains Codex writes before closing storage and performing the final flush', async () => {
    const order: string[] = [];
    jest.mocked(disposeElectronCodexBindings).mockImplementation(async () => {
      order.push('markInactive');
    });
    const deps = quitDeps(minimalRefs(order));
    deps.flushSessionMetadataStores.mockImplementation(async () => {
      order.push('flush');
    });
    handleWillQuit(deps);
    await flushMicrotasks();
    expect(order).toEqual([
      'flush',
      'markInactive',
      'sqliteConnection',
      'diagnostics',
      'flush',
    ]);
  });
});

describe('will-quit ? provider-session bindings', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    pids.mockReturnValue([]);
    jest.mocked(hasElectronProviderSessionBindings).mockReturnValue(true);
    jest.mocked(disposeElectronProviderSessionBindings).mockReset();
  });

  afterEach(() => {
    jest.mocked(hasElectronProviderSessionBindings).mockReturnValue(false);
    jest.mocked(hasElectronCodexBindings).mockReturnValue(false);
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('defers disposal while a provider-session binding is live', () => {
    expect(requiresDeferredDisposal(createEmptyBootRefs())).toBe(true);
  });

  it('disposes provider sessions right after the Codex bindings, before storage closes', async () => {
    const order: string[] = [];
    jest.mocked(hasElectronCodexBindings).mockReturnValue(true);
    jest.mocked(disposeElectronCodexBindings).mockImplementation(async () => {
      order.push('codex');
    });
    jest
      .mocked(disposeElectronProviderSessionBindings)
      .mockImplementation(async () => {
        order.push('providerSessions');
      });
    const deps = quitDeps(minimalRefs(order));
    deps.flushSessionMetadataStores.mockImplementation(async () => {
      order.push('flush');
    });
    handleWillQuit(deps);
    await flushMicrotasks();
    expect(order).toEqual([
      'flush',
      'codex',
      'providerSessions',
      'sqliteConnection',
      'diagnostics',
      'flush',
    ]);
  });

  it('awaits the pid ledger flush after the agents closed, within its own budget', async () => {
    const order: string[] = [];
    jest.mocked(hasElectronProviderSessionPidLedgers).mockReturnValue(true);
    jest
      .mocked(disposeElectronProviderSessionBindings)
      .mockImplementation(async () => {
        order.push('providerSessions');
      });
    jest
      .mocked(flushElectronProviderSessionPidLedgers)
      .mockImplementation(async () => {
        order.push('ledger');
      });
    try {
      const deps = quitDeps(minimalRefs(order));
      deps.flushSessionMetadataStores.mockImplementation(async () => {
        order.push('flush');
      });
      handleWillQuit(deps);
      await flushMicrotasks();
      expect(order).toEqual([
        'flush',
        'providerSessions',
        'ledger',
        'sqliteConnection',
        'diagnostics',
        'flush',
      ]);

      // A ledger write that hangs costs its budget only.
      order.length = 0;
      jest
        .mocked(flushElectronProviderSessionPidLedgers)
        .mockImplementation(() => new Promise<void>(() => undefined));
      const slow = quitDeps(minimalRefs(order));
      slow.flushSessionMetadataStores.mockImplementation(async () => {
        order.push('flush');
      });
      handleWillQuit(slow);
      await flushMicrotasks();
      expect(slow.quit).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(
        PROVIDER_SESSION_LEDGER_FLUSH_BUDGET_MS,
      );
      await flushMicrotasks();
      expect(slow.quit).toHaveBeenCalledTimes(1);
    } finally {
      jest.mocked(hasElectronProviderSessionPidLedgers).mockReturnValue(false);
      jest.mocked(flushElectronProviderSessionPidLedgers).mockReset();
    }
  });

  it('continues teardown after a rejected or slow provider-session close', async () => {
    const failure = new Error('agent close failed');
    jest
      .mocked(disposeElectronProviderSessionBindings)
      .mockRejectedValue(failure);
    const order: string[] = [];
    const deps = quitDeps(minimalRefs(order));
    deps.flushSessionMetadataStores.mockImplementation(async () => {
      order.push('flush');
    });
    handleWillQuit(deps);
    await flushMicrotasks();
    expect(order).toEqual([
      'flush',
      'sqliteConnection',
      'diagnostics',
      'flush',
    ]);
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Provider-session bindings dispose failed'),
      failure,
    );

    order.length = 0;
    jest
      .mocked(disposeElectronProviderSessionBindings)
      .mockImplementation(() => new Promise<void>(() => undefined));
    const slow = quitDeps(minimalRefs(order));
    slow.flushSessionMetadataStores.mockImplementation(async () => {
      order.push('flush');
    });
    handleWillQuit(slow);
    await flushMicrotasks();
    expect(slow.quit).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(PROVIDER_SESSION_DISPOSE_BUDGET_MS);
    await flushMicrotasks();
    expect(order).toEqual([
      'flush',
      'sqliteConnection',
      'diagnostics',
      'flush',
    ]);
    expect(slow.quit).toHaveBeenCalledTimes(1);
  });
});

describe('Electron Codex shutdown metadata staging', () => {
  it('includes a pending persist and refuses new persistence during shutdown', async () => {
    const identity: CodexThreadIdentity = {
      threadId: 'thread-1',
      contextId: 'context-1',
      processGeneration: 1,
      normalizedHome: '/home',
      workspaceId: '/work',
      providerId: 'codex',
      profileFingerprint: 'fingerprint',
    };
    let finishPersist: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      finishPersist = resolve;
    });
    const persist = jest.fn(() => pending);
    const markInactive = jest.fn(async () => undefined);
    const store = createElectronCodexShutdownStore({
      persist,
      markInactive,
      read: async () => identity,
    });
    const writing = store.persist(identity);
    const rejected = expect(writing).rejects.toThrow('shutting down');
    const staged = store.stageInactive();
    expect(markInactive).toHaveBeenCalledWith(identity);
    finishPersist();
    await rejected;
    await staged;
    expect(store.stageInactive()).toBe(staged);
    await expect(store.persist(identity)).rejects.toThrow('shutting down');
    await store.markInactive(identity);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(markInactive).toHaveBeenCalledTimes(1);
  });
});

// Named Claude account sessions hold a run lease in SQLite; the release is a
// write after the session's child exits, so it must settle before the close.
describe('will-quit — main-chat sessions release leases before SQLite close', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    kill.mockReset().mockResolvedValue(undefined);
    pids.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('defers the quit when only chat sessions are captured', () => {
    const refs = minimalRefs([]);
    refs.chatSessions = {
      disposeAllSessionsForShutdown: async () => undefined,
    };

    expect(requiresDeferredDisposal(refs)).toBe(true);
    expect(handleWillQuit(quitDeps(refs))).toBe(false);
  });

  it('defers the quit when the search worker is the only asynchronous ref', () => {
    const refs = minimalRefs([]);
    refs.searchWorker = {
      dispose: async () => undefined,
    } as BootRefs['searchWorker'];
    expect(requiresDeferredDisposal(refs)).toBe(true);
    expect(handleWillQuit(quitDeps(refs))).toBe(false);
  });

  it('waits for SDK teardown before draining usage and closing SQLite', async () => {
    const order: string[] = [];
    let finish!: () => void;
    const refs = minimalRefs(order);
    refs.sdkAdapter = {
      recordHostShutdown: jest.fn(),
      dispose: () =>
        new Promise<void>((resolve) => {
          order.push('sdk dispose');
          finish = resolve;
        }),
    };
    refs.sessionUsageSink = {
      flush: async () => {
        order.push('usage flush');
      },
    };
    const deps = quitDeps(refs);

    expect(handleWillQuit(deps)).toBe(false);
    await flushMicrotasks();
    expect(order).toEqual(['sdk dispose']);
    finish();
    await flushMicrotasks();
    expect(order).toEqual([
      'sdk dispose',
      'usage flush',
      'sqliteConnection',
      'diagnostics',
    ]);
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('queues live session ids before a slow chat disposal and before the usage drain', async () => {
    const order: string[] = [];
    let finish!: () => void;
    const refs = minimalRefs(order);
    refs.sdkAdapter = {
      recordHostShutdown: jest.fn(),
      getLiveSessionUsageIds: () => ['session-a'],
      dispose: async () => {
        order.push('sdk dispose');
      },
    };
    refs.chatSessions = {
      disposeAllSessionsForShutdown: () =>
        new Promise<void>((resolve) => {
          order.push('chat dispose');
          finish = resolve;
        }),
    };
    refs.sessionUsageSink = {
      requestFinalization: async (id) => {
        order.push(`finalize ${id}`);
      },
      flush: async () => {
        order.push('usage flush');
      },
    };
    const deps = quitDeps(refs);
    expect(handleWillQuit(deps)).toBe(false);
    await flushMicrotasks();
    expect(order).toEqual(['finalize session-a', 'chat dispose']);
    finish();
    await flushMicrotasks();
    expect(order).toEqual([
      'finalize session-a',
      'chat dispose',
      'sdk dispose',
      'usage flush',
      'sqliteConnection',
      'diagnostics',
    ]);
  });

  it('records shutdown before interrupting or reaping sessions and settles disposal before SQLite closes', async () => {
    const order: string[] = [];
    let finish!: () => void;
    const refs = minimalRefs(order);
    refs.sdkAdapter = {
      recordHostShutdown: () => {
        order.push('host shutdown');
      },
      dispose: async () => undefined,
    };
    refs.chatSessions = {
      disposeAllSessionsForShutdown: () =>
        new Promise<void>((resolve) => {
          order.push('chat sessions');
          finish = () => {
            order.push('lease released');
            resolve();
          };
        }),
    };
    refs.agentProcessManager = {
      disposeAll: async () => {
        order.push('agent reap');
      },
    };
    const deps = quitDeps(refs);

    handleWillQuit(deps);
    await flushMicrotasks();
    expect(order).toEqual(['host shutdown', 'chat sessions']);
    expect(deps.quit).not.toHaveBeenCalled();

    finish();
    await flushMicrotasks();
    expect(order).toEqual([
      'host shutdown',
      'chat sessions',
      'lease released',
      'agent reap',
      'sqliteConnection',
      'diagnostics',
    ]);
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('bounds a hung session dispose by its budget, then closes SQLite', async () => {
    const order: string[] = [];
    const refs = minimalRefs(order);
    refs.chatSessions = {
      disposeAllSessionsForShutdown: () => new Promise<void>(() => undefined),
    };
    const deps = quitDeps(refs);

    handleWillQuit(deps);
    await flushMicrotasks();
    expect(order).toEqual([]);

    await jest.advanceTimersByTimeAsync(CHAT_SESSION_DISPOSE_BUDGET_MS - 1);
    await flushMicrotasks();
    expect(order).toEqual([]);
    expect(deps.quit).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(order).toEqual(['sqliteConnection', 'diagnostics']);
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Chat session disposal exceeded'),
    );
  });

  it('keeps disposing when the session dispose rejects', async () => {
    const order: string[] = [];
    const refs = minimalRefs(order);
    refs.chatSessions = {
      disposeAllSessionsForShutdown: async () => {
        throw new Error('teardown failed');
      },
    };
    const deps = quitDeps(refs);

    handleWillQuit(deps);
    await flushMicrotasks();

    expect(order).toEqual(['sqliteConnection', 'diagnostics']);
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Chat session disposal failed'),
      expect.objectContaining({ message: 'teardown failed' }),
    );
  });
});

describe('will-quit — the tree-sitter worker', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    kill.mockReset().mockResolvedValue(undefined);
    pids.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('disposes the captured parser: its pending parse settles and its child is killed', async () => {
    // The parser's contract (pinned in workspace-intelligence's
    // tree-sitter-parser.service.worker.spec.ts): dispose() kills the child and
    // answers every waiting request with an error.
    const child = { killed: false };
    let settle: (outcome: string) => void = () => undefined;
    const pending = new Promise<string>((resolve) => {
      settle = resolve;
    });
    const order: string[] = [];
    const refs = minimalRefs(order);
    refs.treeSitterParser = {
      dispose: () => {
        order.push('treeSitterParser');
        child.killed = true;
        settle('terminated');
      },
    };
    const deps = quitDeps(refs);
    deps.disposeVoiceWorker.mockImplementation(() => {
      order.push('voice');
    });
    handleWillQuit(deps);
    await flushMicrotasks();
    await expect(pending).resolves.toBe('terminated');
    expect(child.killed).toBe(true);
    expect(order.indexOf('treeSitterParser')).toBe(order.indexOf('voice') + 1);
  });

  it('disposes the Space connections on quit and tolerates a rejection', async () => {
    const refs = minimalRefs([]);
    const deps = quitDeps(refs);
    deps.disposeSpaceConnections.mockImplementation(() =>
      Promise.reject(new Error('state write failed')),
    );
    handleWillQuit(deps);
    await flushMicrotasks();
    expect(deps.disposeSpaceConnections).toHaveBeenCalledTimes(1);
  });

  it('handles an early Space rejection while the MCP gateway is still stopping', async () => {
    jest.useRealTimers();
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const deps = quitDeps(minimalRefs([]));
      deps.disposeMcpGateway.mockImplementation(
        () => new Promise<void>((resolve) => setTimeout(resolve, 20)),
      );
      deps.disposeSpaceConnections.mockImplementation(() =>
        Promise.reject(new Error('state write failed')),
      );
      handleWillQuit(deps);
      await new Promise<void>((resolve) => setTimeout(resolve, 60));
      expect(unhandled).not.toHaveBeenCalled();
      expect(deps.disposeSpaceConnections).toHaveBeenCalledTimes(1);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('starts compiler disposal on quit and tolerates rejection', async () => {
    const refs = minimalRefs([]);
    const dispose = jest.fn().mockRejectedValue(new Error('worker lost'));
    refs.diagnosticsProvider = { dispose };
    const deps = quitDeps(refs);
    handleWillQuit(deps);
    await flushMicrotasks();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(deps.disposeMcpGateway).toHaveBeenCalled();
  });

  it('continues the quit when no parser was captured', async () => {
    const order: string[] = [];
    const deps = quitDeps(minimalRefs(order));
    handleWillQuit(deps);
    await flushMicrotasks();
    expect(order).toContain('diagnostics');
  });
});

describe('will-quit — MCP gateway dispose (TASK_2026_979 B23)', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('disposes the gateway after SQLite closes, before the quit is issued', async () => {
    const order: string[] = [];
    const deps = quitDeps(minimalRefs(order));
    deps.disposeMcpGateway.mockImplementation(() => {
      order.push('mcpGateway');
    });
    handleWillQuit(deps);
    await flushMicrotasks();
    expect(deps.disposeMcpGateway).toHaveBeenCalledTimes(1);
    expect(order.indexOf('mcpGateway')).toBeGreaterThan(
      order.indexOf('sqliteConnection'),
    );
    expect(order.indexOf('mcpGateway')).toBeLessThan(
      order.indexOf('diagnostics'),
    );
  });

  it('re-issues a deferred quit only after the stdio kills finished (S3)', async () => {
    jest.useFakeTimers();
    try {
      pids.mockReturnValue([4242]);
      const order: string[] = [];
      const deps = quitDeps(minimalRefs(order));
      deps.disposeMcpGateway.mockImplementation(() => {
        order.push('mcpGateway');
        return new Promise<void>((resolve) => setTimeout(resolve, 1000));
      });

      handleWillQuit(deps);
      await flushMicrotasks();

      // Started in the same pass as its siblings; nothing queued behind it.
      expect(order).toEqual(['sqliteConnection', 'mcpGateway', 'diagnostics']);
      expect(deps.quit).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1000);
      await flushMicrotasks();
      expect(deps.quit).toHaveBeenCalledTimes(1);
      expect(console.warn).not.toHaveBeenCalled();
    } finally {
      pids.mockReset().mockReturnValue([]);
      jest.useRealTimers();
    }
  });

  it('quits anyway once a wedged gateway dispose exceeds its budget', async () => {
    jest.useFakeTimers();
    try {
      pids.mockReturnValue([4242]);
      const deps = quitDeps(minimalRefs([]));
      deps.disposeMcpGateway.mockImplementation(
        () => new Promise<void>(() => undefined),
      );

      handleWillQuit(deps);
      await flushMicrotasks();
      expect(deps.quit).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(MCP_GATEWAY_DISPOSE_BUDGET_MS);
      await flushMicrotasks();
      expect(deps.quit).toHaveBeenCalledTimes(1);
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining('MCP gateway dispose exceeded'),
      );
    } finally {
      pids.mockReset().mockReturnValue([]);
      jest.useRealTimers();
    }
  });

  it('keeps disposing when the gateway dispose throws', async () => {
    const order: string[] = [];
    const deps = quitDeps(minimalRefs(order));
    deps.disposeMcpGateway.mockImplementation(() => {
      throw new Error('stdio host gone');
    });
    handleWillQuit(deps);
    await flushMicrotasks();
    expect(order).toContain('diagnostics');
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('MCP gateway dispose failed'),
      'stdio host gone',
    );
  });
});

describe('GitHub setup quit', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    kill.mockReset().mockResolvedValue(undefined);
    pids.mockReset().mockReturnValue([]);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });
  it('starts GitHub stop beside other stops and waits for settlement', async () => {
    const order: string[] = [];
    const deps = quitDeps(minimalRefs(order));
    let settle!: (outcome: 'unconfirmed') => void;
    const stop = jest.fn(
      () =>
        new Promise<'unconfirmed'>((resolve) => {
          settle = resolve;
        }),
    );
    deps.refs.githubSetup = { terminateAll: stop };
    expect(requiresDeferredDisposal(deps.refs)).toBe(true);
    expect(handleWillQuit(deps)).toBe(false);
    expect(stop).toHaveBeenCalledTimes(1);
    await flushMicrotasks();
    expect(deps.quit).not.toHaveBeenCalled();
    expect(order).toContain('sqliteConnection');
    settle('unconfirmed');
    await flushMicrotasks();
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      '[Ptah Electron] GitHub shutdown remains unconfirmed',
    );
  });
  it('bounds a hung GitHub stop without clearing its retained ref', async () => {
    const deps = quitDeps(minimalRefs([]));
    const service = {
      terminateAll: jest.fn(() => new Promise<'confirmed'>(() => undefined)),
    };
    deps.refs.githubSetup = service;
    expect(handleWillQuit(deps)).toBe(false);
    await jest.advanceTimersByTimeAsync(GITHUB_SETUP_STOP_BUDGET_MS);
    await flushMicrotasks();
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(deps.refs.githubSetup).toBe(service);
  });
  it('continues after GitHub stop rejects or throws', async () => {
    for (const terminateAll of [
      () => Promise.reject(new Error('fixture')),
      () => {
        throw new Error('fixture');
      },
    ]) {
      const deps = quitDeps(minimalRefs([]));
      deps.refs.githubSetup = { terminateAll };
      expect(handleWillQuit(deps)).toBe(false);
      await flushMicrotasks();
      expect(deps.quit).toHaveBeenCalledTimes(1);
    }
  });
});

describe('will-quit — session spawner notice flush', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('awaits sessionSpawner.flushPendingNotices before SQLite closes on deferred shutdown', async () => {
    const order: string[] = [];
    let finishFlush!: () => void;
    const refs = minimalRefs(order);
    refs.sessionSpawner = {
      dispose: () => {
        order.push('spawner dispose');
      },
      flushPendingNotices: () =>
        new Promise<void>((resolve) => {
          order.push('spawner flush start');
          finishFlush = () => {
            order.push('spawner flush end');
            resolve();
          };
        }),
    };
    const deps = quitDeps(refs);

    expect(requiresDeferredDisposal(refs)).toBe(true);
    expect(handleWillQuit(deps)).toBe(false);
    await flushMicrotasks();
    expect(order).toEqual(['spawner dispose', 'spawner flush start']);
    expect(deps.quit).not.toHaveBeenCalled();

    finishFlush();
    await flushMicrotasks();
    expect(order).toEqual([
      'spawner dispose',
      'spawner flush start',
      'spawner flush end',
      'sqliteConnection',
      'diagnostics',
    ]);
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('continues past a hung sessionSpawner.flushPendingNotices once sessionSpawnerNoticeFlushBudgetMs expires', async () => {
    const order: string[] = [];
    const refs = minimalRefs(order);
    refs.sessionSpawner = {
      dispose: () => {
        order.push('spawner dispose');
      },
      flushPendingNotices: () => new Promise<void>(() => undefined),
    };
    const deps = {
      ...quitDeps(refs),
      sessionSpawnerNoticeFlushBudgetMs: 150,
    };

    expect(handleWillQuit(deps)).toBe(false);
    await flushMicrotasks();
    expect(order).toEqual(['spawner dispose']);
    expect(deps.quit).not.toHaveBeenCalled();

    jest.advanceTimersByTime(150);
    await flushMicrotasks();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Session spawner notice flush exceeded 150 ms'),
    );
    expect(order).toEqual([
      'spawner dispose',
      'sqliteConnection',
      'diagnostics',
    ]);
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });
});
