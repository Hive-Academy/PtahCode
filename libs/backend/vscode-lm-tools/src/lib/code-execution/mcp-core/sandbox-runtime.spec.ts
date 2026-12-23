import {
  configureSandboxRuntime,
  resetSandboxRuntimeForTests,
  resolveSandboxExecutable,
  type SandboxRuntimeProbe,
} from './sandbox-runtime';
import { SandboxUnavailableError } from './sandbox-process';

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
});
