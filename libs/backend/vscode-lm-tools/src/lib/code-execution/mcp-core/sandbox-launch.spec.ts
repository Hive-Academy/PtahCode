import 'reflect-metadata';
import { EventEmitter } from 'node:events';

import type { Logger } from '@ptah-extension/vscode-core';
import { executeCode, launchChosenRuntime } from './code-execution.engine';
import {
  configureSandboxRuntime,
  resetSandboxRuntimeForTests,
  resolveSandboxExecutable,
} from './sandbox-runtime';
import { liveSandboxProcessCount } from './sandbox-process';
import type { SandboxProcess } from './sandbox-process';
import type { PtahAPI } from '../types';

type FakeProcess = SandboxProcess & EventEmitter;

function fakeProcess(): FakeProcess {
  const child = new EventEmitter();
  const stdout = new EventEmitter();
  return Object.assign(child, {
    stdin: null,
    stdout,
    kill: () => true,
  }) as unknown as FakeProcess;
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

  it('forgets the choice when the process dies with an error before any output', async () => {
    const child = fakeProcess();
    launchChosenRuntime('/b/node', () => child);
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

  it('forgets the choice on a process error event before any output', async () => {
    const child = fakeProcess();
    launchChosenRuntime('/b/node', () => child);
    child.emit('error', new Error('ENOENT'));
    expect(await choiceIsMadeAgain()).toBe(true);
  });

  it('keeps the choice when the process ends with an error after output', async () => {
    const child = fakeProcess();
    launchChosenRuntime('/b/node', () => child);
    (child.stdout as unknown as EventEmitter).emit('data', 'x\n');
    child.emit('exit', null, 'SIGKILL');
    expect(await choiceIsMadeAgain()).toBe(false);
  });

  it('keeps the choice when the host stops the process', async () => {
    const child = fakeProcess();
    const launched = launchChosenRuntime('/b/node', () => child);
    launched.kill('SIGKILL');
    child.emit('exit', null, 'SIGKILL');
    expect(await choiceIsMadeAgain()).toBe(false);
  });
});

describe('executeCode with a real process', () => {
  const logger = {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
  const api = {} as unknown as PtahAPI;

  afterEach(async () => {
    resetSandboxRuntimeForTests();
    const end = Date.now() + 8000;
    while (liveSandboxProcessCount() > 0 && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });

  it('chooses the runtime once for two fast runs in sequence', async () => {
    let probes = 0;
    resetSandboxRuntimeForTests(async () => {
      probes += 1;
      return { version: '26.15.1', netDenied: true };
    });
    configureSandboxRuntime({ bundledPath: process.execPath });
    await expect(
      executeCode('return 1 + 1', 20000, { ptahAPI: api, logger }),
    ).resolves.toBe(2);
    await expect(
      executeCode('return 2 + 2', 20000, { ptahAPI: api, logger }),
    ).resolves.toBe(4);
    expect(probes).toBe(1);
  }, 60000);

  it('keeps the choice after a fast time limit', async () => {
    let probes = 0;
    resetSandboxRuntimeForTests(async () => {
      probes += 1;
      return { version: '26.15.1', netDenied: true };
    });
    configureSandboxRuntime({ bundledPath: process.execPath });
    await expect(
      executeCode('await new Promise(() => undefined)', 800, { ptahAPI: api, logger }),
    ).rejects.toThrow('timeout');
    await expect(
      executeCode('return 3', 20000, { ptahAPI: api, logger }),
    ).resolves.toBe(3);
    expect(probes).toBe(1);
  }, 60000);
});
