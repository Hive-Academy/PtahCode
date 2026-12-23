import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { launchChosenRuntime } from './code-execution.engine';
import {
  configureSandboxRuntime,
  resetSandboxRuntimeForTests,
  resolveSandboxExecutable,
} from './sandbox-runtime';
import type { SandboxProcess } from './sandbox-process';

function fakeProcess(): SandboxProcess & EventEmitter {
  return Object.assign(new EventEmitter(), {
    stdin: null,
    stdout: null,
    kill: () => true,
  }) as unknown as SandboxProcess & EventEmitter;
}

describe('launchChosenRuntime', () => {
  let probes: number;

  beforeEach(async () => {
    probes = 0;
    resetSandboxRuntimeForTests(async () => {
      probes += 1;
      return { version: '26.15.1', netDenied: true };
    });
    configureSandboxRuntime({ bundledPath: '/b/node' });
    await resolveSandboxExecutable();
    expect(probes).toBe(1);
  });

  afterEach(() => resetSandboxRuntimeForTests());

  async function choiceIsMadeAgain(): Promise<boolean> {
    await resolveSandboxExecutable();
    return probes === 2;
  }

  it('keeps the choice when the process runs and ends well', async () => {
    const child = fakeProcess();
    launchChosenRuntime('/b/node', () => child);
    child.emit('exit', 0, null);
    expect(await choiceIsMadeAgain()).toBe(false);
  });

  it('forgets the choice when the process dies with an error at start', async () => {
    const child = fakeProcess();
    launchChosenRuntime(
      '/b/node',
      () => child,
      () => 1_000,
    );
    child.emit('exit', 1, null);
    expect(await choiceIsMadeAgain()).toBe(true);
  });

  it('forgets the choice when the process cannot start', async () => {
    expect(() =>
      launchChosenRuntime('/b/node', () => {
        throw new Error('spawn failed');
      }),
    ).toThrow('spawn failed');
    expect(await choiceIsMadeAgain()).toBe(true);
  });

  it('forgets the choice on a process error event', async () => {
    const child = fakeProcess();
    launchChosenRuntime('/b/node', () => child);
    child.emit('error', new Error('ENOENT'));
    expect(await choiceIsMadeAgain()).toBe(true);
  });

  it('keeps the choice when a late failure ends a long run', async () => {
    const child = fakeProcess();
    let time = 1_000;
    launchChosenRuntime(
      '/b/node',
      () => child,
      () => time,
    );
    time += 60_000;
    child.emit('exit', 1, null);
    expect(await choiceIsMadeAgain()).toBe(false);
  });
});
