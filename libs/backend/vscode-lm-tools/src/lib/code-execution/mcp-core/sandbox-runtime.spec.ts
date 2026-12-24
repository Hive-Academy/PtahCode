import {
  configureSandboxRuntime,
  probeSandboxRuntime,
  resetSandboxRuntimeForTests,
  resolveSandboxExecutable,
  resolveSandboxRuntime,
  resolveSandboxRuntimeWithin,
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
  afterEach(() => {
    jest.useRealTimers();
    resetSandboxRuntimeForTests();
  });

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

  it('starts the error with the note when the bundled runtime does not start', async () => {
    useProbes({});
    configureSandboxRuntime({ bundledPath: '/b/node' });
    await expect(resolveSandboxExecutable()).rejects.toThrow(
      /^execute_code is unavailable: The bundled script runtime did not start\. no runtime with the permission flag/,
    );
  });

  it('starts the error with the note when the bundled runtime is missing', async () => {
    useProbes({});
    configureSandboxRuntime({ bundledMissing: true });
    await expect(resolveSandboxExecutable()).rejects.toThrow(
      /^execute_code is unavailable: The bundled script runtime is missing from this app\. no runtime with the permission flag/,
    );
  });

  it('keeps the error message when no bundled runtime is expected', async () => {
    useProbes({});
    configureSandboxRuntime({});
    await expect(resolveSandboxExecutable()).rejects.toThrow(
      /^execute_code is unavailable: no runtime with the permission flag is available \(needs Node 23\.5 or newer\)$/,
    );
  });

  it('probes once and keeps the answer', async () => {
    const calls = useProbes({ [HOST]: { version: '26.0.0', netDenied: true } });
    configureSandboxRuntime({});
    await resolveSandboxExecutable();
    await resolveSandboxExecutable();
    expect(calls).toHaveLength(1);
  });

  it('keeps the first candidate when no runtime denies the network, and warns once', async () => {
    const calls = useProbes({
      '/b/node': { version: '26.15.1', netDenied: false },
      [HOST]: { version: '26.0.0', netDenied: false },
    });
    const warn = jest.fn();
    configureSandboxRuntime({ bundledPath: '/b/node', warn });
    await expect(resolveSandboxExecutable()).resolves.toBe('/b/node');
    expect(calls).toEqual(['/b/node', HOST]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('no network denial');
    expect(warn.mock.calls[0][0]).toContain('Node 26.15.1');
  });

  it('states a missing bundled runtime and the lack of network denial in one warning', async () => {
    useProbes({ [HOST]: { version: '24.1.0', netDenied: false } });
    const warn = jest.fn();
    configureSandboxRuntime({ bundledMissing: true, warn });
    await expect(resolveSandboxExecutable()).resolves.toBe(HOST);
    await expect(resolveSandboxExecutable()).resolves.toBe(HOST);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('missing');
    expect(warn.mock.calls[0][0]).toContain('no network denial');
  });

  it('keeps the notice of a missing bundled runtime when the host denies the network', async () => {
    useProbes({ [HOST]: { version: '26.0.0', netDenied: true } });
    const warn = jest.fn();
    configureSandboxRuntime({ bundledMissing: true, warn });
    await expect(resolveSandboxExecutable()).resolves.toBe(HOST);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('missing');
    expect(warn.mock.calls[0][0]).toContain('host runtime is used');
  });

  it('does not warn about a missing bundled runtime when a bundled path exists', async () => {
    useProbes({ '/b/node': { version: '26.15.1', netDenied: true } });
    const warn = jest.fn();
    configureSandboxRuntime({
      bundledPath: '/b/node',
      bundledMissing: true,
      warn,
    });
    await expect(resolveSandboxExecutable()).resolves.toBe('/b/node');
    expect(warn).not.toHaveBeenCalled();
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

describe('a runtime choice', () => {
  afterEach(() => {
    jest.useRealTimers();
    resetSandboxRuntimeForTests();
  });

  it('makes the next run choose again after the choice is forgotten', async () => {
    const calls = useProbes({
      '/b/node': { version: '26.15.1', netDenied: true },
      [HOST]: { version: '26.0.0', netDenied: true },
    });
    configureSandboxRuntime({ bundledPath: '/b/node' });
    const choice = await resolveSandboxRuntime();
    expect(choice.executable).toBe('/b/node');
    await resolveSandboxExecutable();
    expect(calls).toEqual(['/b/node']);
    choice.forget();
    await expect(resolveSandboxExecutable()).resolves.toBe('/b/node');
    expect(calls).toEqual(['/b/node', '/b/node']);
  });

  it('does not forget a newer choice after a late failure of an older one', async () => {
    const calls = useProbes({
      '/b/node': { version: '26.15.1', netDenied: true },
    });
    configureSandboxRuntime({ bundledPath: '/b/node' });
    const first = await resolveSandboxRuntime();
    first.forget();
    const second = await resolveSandboxRuntime();
    // Same executable, newer choice: the late failure of the first is ignored.
    first.forget();
    const third = await resolveSandboxRuntime();
    expect(calls).toEqual(['/b/node', '/b/node']);
    expect(third.executable).toBe(second.executable);
  });

  it('keeps a newer choice and its retry time after a late failure of the same executable', async () => {
    jest.useFakeTimers({ now: 1_000_000, doNotFake: ['setTimeout'] });
    const calls: string[] = [];
    resetSandboxRuntimeForTests(async (executable) => {
      calls.push(executable);
      return executable === HOST
        ? { version: '26.0.0', netDenied: true }
        : null;
    });
    configureSandboxRuntime({ bundledPath: '/b/node' });
    // First choice: the bundled runtime fails, the host runtime is chosen.
    const first = await resolveSandboxRuntime();
    expect(first.executable).toBe(HOST);
    // After the retry time the choice is made again and gives the same path.
    jest.setSystemTime(1_000_000 + 61_000);
    const second = await resolveSandboxRuntime();
    expect(second.executable).toBe(HOST);
    expect(calls).toEqual(['/b/node', HOST, '/b/node', HOST]);
    // A late failure of the first choice changes nothing.
    first.forget();
    jest.setSystemTime(1_000_000 + 62_000);
    await resolveSandboxRuntime();
    expect(calls).toHaveLength(4);
    // The retry time of the second choice still holds: the bundled runtime
    // is tried again once it has passed.
    jest.setSystemTime(1_000_000 + 122_000);
    await resolveSandboxRuntime();
    expect(calls.slice(4)).toEqual(['/b/node', HOST]);
  });
});

describe('the warning of a choice', () => {
  afterEach(() => resetSandboxRuntimeForTests());

  const noDenial = { version: '26.0.0', netDenied: false };

  it('is given once by the choice that made it', async () => {
    resetSandboxRuntimeForTests(async () => noDenial);
    configureSandboxRuntime({});
    const choice = await resolveSandboxRuntime();
    expect(choice.takeWarning()).toContain('has no network denial');
    expect(choice.takeWarning()).toBeUndefined();
    const again = await resolveSandboxRuntime();
    expect(again.takeWarning()).toBeUndefined();
  });

  it('is not given when the host set a callback', async () => {
    resetSandboxRuntimeForTests(async () => noDenial);
    const warn = jest.fn();
    configureSandboxRuntime({ warn });
    const choice = await resolveSandboxRuntime();
    expect(choice.takeWarning()).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('is kept when a new configuration comes during the choice', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    resetSandboxRuntimeForTests(async () => {
      await gate;
      return noDenial;
    });
    configureSandboxRuntime({});
    const pending = resolveSandboxRuntime();
    // A second configuration replaces the state while the probe runs.
    configureSandboxRuntime({ warn: jest.fn() });
    release();
    const choice = await pending;
    expect(choice.takeWarning()).toContain('has no network denial');
    // The newer configuration keeps its own state: no warning from the old one.
    const newer = await resolveSandboxRuntime();
    expect(newer.takeWarning()).toBeUndefined();
  });
});

describe('resolveSandboxRuntimeWithin', () => {
  afterEach(() => resetSandboxRuntimeForTests());

  const wait = (signal?: AbortSignal, timeoutMs = 5000) =>
    resolveSandboxRuntimeWithin({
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
    await expect(wait()).resolves.toMatchObject({ executable: HOST });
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
