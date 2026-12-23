import {
  configureSandboxRuntime,
  invalidateSandboxRuntime,
  probeSandboxRuntime,
  resetSandboxRuntimeForTests,
  resolveSandboxExecutable,
  resolveSandboxExecutableWithin,
  type SandboxRuntimeProbe,
} from './sandbox-runtime';
import {
  nodeSupportsPermissionFlag,
  SandboxUnavailableError,
} from './sandbox-process';

type Answers = Record<string, SandboxRuntimeProbe | null>;

function useProbes(answers: Answers): string[] {
  const calls: string[] = [];
  resetSandboxRuntimeForTests(async (executable) => {
    calls.push(executable);
    return answers[executable] ?? null;
  });
  return calls;
}

const HOST = process.execPath;

describe('resolveSandboxExecutable', () => {
  afterEach(() => resetSandboxRuntimeForTests());

  it('prefers the bundled runtime when it denies the network', async () => {
    useProbes({
      '/b/node': { version: '26.15.1', netDenied: true },
      [HOST]: { version: '26.0.0', netDenied: true },
    });
    configureSandboxRuntime({ bundledPath: '/b/node' });
    await expect(resolveSandboxExecutable()).resolves.toBe('/b/node');
  });

  it('uses the host runtime when the bundled one does not start, and warns once', async () => {
    useProbes({ [HOST]: { version: '26.0.0', netDenied: true } });
    const warn = jest.fn();
    configureSandboxRuntime({ bundledPath: '/b/node', warn });
    await expect(resolveSandboxExecutable()).resolves.toBe(HOST);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('uses a runtime without network denial and warns once', async () => {
    useProbes({ [HOST]: { version: '24.1.0', netDenied: false } });
    const warn = jest.fn();
    configureSandboxRuntime({ warn });
    await expect(resolveSandboxExecutable()).resolves.toBe(HOST);
    await expect(resolveSandboxExecutable()).resolves.toBe(HOST);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('skips a runtime that has no permission flag', async () => {
    useProbes({
      '/b/node': { version: '22.0.0', netDenied: false },
      [HOST]: { version: '26.0.0', netDenied: true },
    });
    configureSandboxRuntime({ bundledPath: '/b/node' });
    await expect(resolveSandboxExecutable()).resolves.toBe(HOST);
  });

  it('rejects when no runtime can be used, and tries again at the next run', async () => {
    const calls = useProbes({
      [HOST]: { version: '20.0.0', netDenied: false },
    });
    configureSandboxRuntime({});
    await expect(resolveSandboxExecutable()).rejects.toBeInstanceOf(
      SandboxUnavailableError,
    );
    await expect(resolveSandboxExecutable()).rejects.toBeInstanceOf(
      SandboxUnavailableError,
    );
    expect(calls).toHaveLength(2);
  });

  it('probes once and keeps the answer', async () => {
    const calls = useProbes({ [HOST]: { version: '26.0.0', netDenied: true } });
    configureSandboxRuntime({});
    await resolveSandboxExecutable();
    await resolveSandboxExecutable();
    expect(calls).toHaveLength(1);
  });

  it('states both facts in one warning when the bundled runtime fails and the host has no network denial', async () => {
    useProbes({ [HOST]: { version: '24.1.0', netDenied: false } });
    const warn = jest.fn();
    configureSandboxRuntime({ bundledPath: '/b/node', warn });
    await resolveSandboxExecutable();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('did not start');
    expect(warn.mock.calls[0][0]).toContain('no network denial');
  });
});

describe('choice after a failed bundled start', () => {
  afterEach(() => {
    jest.useRealTimers();
    resetSandboxRuntimeForTests();
  });

  it('tries the bundled runtime again after the retry time and warns once', async () => {
    jest.useFakeTimers({ now: 1_000_000, doNotFake: ['setTimeout'] });
    let bundledWorks = false;
    resetSandboxRuntimeForTests(async (executable) => {
      if (executable === '/b/node') {
        return bundledWorks ? { version: '26.15.1', netDenied: true } : null;
      }
      return { version: '26.0.0', netDenied: true };
    });
    const warn = jest.fn();
    configureSandboxRuntime({ bundledPath: '/b/node', warn });
    await expect(resolveSandboxExecutable()).resolves.toBe(HOST);
    bundledWorks = true;
    await expect(resolveSandboxExecutable()).resolves.toBe(HOST);
    jest.setSystemTime(1_000_000 + 61_000);
    await expect(resolveSandboxExecutable()).resolves.toBe('/b/node');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('invalidateSandboxRuntime', () => {
  afterEach(() => resetSandboxRuntimeForTests());

  it('makes the next run choose again after the chosen runtime failed to start', async () => {
    const calls = useProbes({
      '/b/node': { version: '26.15.1', netDenied: true },
      [HOST]: { version: '26.0.0', netDenied: true },
    });
    configureSandboxRuntime({ bundledPath: '/b/node' });
    await expect(resolveSandboxExecutable()).resolves.toBe('/b/node');
    await resolveSandboxExecutable();
    expect(calls).toEqual(['/b/node']);
    invalidateSandboxRuntime('/b/node');
    await expect(resolveSandboxExecutable()).resolves.toBe('/b/node');
    expect(calls).toEqual(['/b/node', '/b/node']);
  });

  it('does not forget a newer choice after a late failure of an older runtime', async () => {
    const calls = useProbes({
      '/b/node': null,
      [HOST]: { version: '26.0.0', netDenied: true },
    });
    configureSandboxRuntime({ bundledPath: '/b/node' });
    await expect(resolveSandboxExecutable()).resolves.toBe(HOST);
    expect(calls).toEqual(['/b/node', HOST]);
    // A process that started with the earlier runtime fails late.
    invalidateSandboxRuntime('/b/node');
    await expect(resolveSandboxExecutable()).resolves.toBe(HOST);
    expect(calls).toEqual(['/b/node', HOST]);
  });
});

describe('resolveSandboxExecutableWithin', () => {
  afterEach(() => resetSandboxRuntimeForTests());

  const wait = (signal?: AbortSignal, timeoutMs = 5000) =>
    resolveSandboxExecutableWithin({
      signal,
      timeoutMs,
      cancelledMessage: 'cancelled',
      timeoutMessage: 'timed out',
    });

  it('ends at once when the signal aborts during a pending probe', async () => {
    resetSandboxRuntimeForTests(() => new Promise(() => undefined));
    configureSandboxRuntime({});
    const controller = new AbortController();
    const pending = wait(controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow('cancelled');
  });

  it('ends when the time limit passes during a pending probe', async () => {
    resetSandboxRuntimeForTests(() => new Promise(() => undefined));
    configureSandboxRuntime({});
    await expect(wait(undefined, 20)).rejects.toThrow('timed out');
  });

  it('gives the choice when the probe answers in time', async () => {
    useProbes({ [HOST]: { version: '26.0.0', netDenied: true } });
    configureSandboxRuntime({});
    await expect(wait()).resolves.toBe(HOST);
  });
});

describe('probeSandboxRuntime (real process)', () => {
  it('proves network denial by an attempt', async () => {
    const answer = await probeSandboxRuntime(process.execPath);
    // A runtime that has the permission flag must answer the probe.
    if (!nodeSupportsPermissionFlag(process.versions.node)) return;
    expect(answer).not.toBeNull();
    const major = Number(process.versions.node.split('.')[0]);
    expect(answer?.netDenied).toBe(major >= 26);
  }, 30000);
});
