import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import { executeCode } from './code-execution.engine';
import {
  configureSandboxRuntime,
  resetSandboxRuntimeForTests,
} from './sandbox-runtime';
import { liveSandboxProcessCount } from './sandbox-process';
import type { PtahAPI } from '../types';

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
      executeCode('await new Promise(() => undefined)', 800, {
        ptahAPI: api,
        logger,
      }),
    ).rejects.toThrow('timeout');
    await expect(
      executeCode('return 3', 20000, { ptahAPI: api, logger }),
    ).resolves.toBe(3);
    expect(probes).toBe(1);
  }, 60000);
});

describe('the warning for a runtime without network denial', () => {
  const api = {} as unknown as PtahAPI;
  const isWarning = (call: unknown[]): boolean =>
    String(call[0]).includes('has no network denial');

  function useRuntimeWithoutDenial(warn?: (message: string) => void): void {
    resetSandboxRuntimeForTests(async () => ({
      version: '26.0.0',
      netDenied: false,
    }));
    configureSandboxRuntime(warn ? { warn } : {});
  }

  function makeLogger(warn = jest.fn()): Logger {
    return {
      info: jest.fn(),
      debug: jest.fn(),
      warn,
      error: jest.fn(),
    } as unknown as Logger;
  }

  afterEach(async () => {
    resetSandboxRuntimeForTests();
    const end = Date.now() + 8000;
    while (liveSandboxProcessCount() > 0 && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });

  it('goes once through the engine logger when the host set no callback', async () => {
    useRuntimeWithoutDenial();
    const warn = jest.fn();
    const logger = makeLogger(warn);
    await Promise.all([
      executeCode('return 1', 20000, { ptahAPI: api, logger }),
      executeCode('return 2', 20000, { ptahAPI: api, logger }),
    ]);
    await executeCode('return 3', 20000, { ptahAPI: api, logger });
    expect(warn.mock.calls.filter(isWarning)).toHaveLength(1);
  }, 60000);

  it('goes only to the callback when the host set one', async () => {
    const callback = jest.fn();
    useRuntimeWithoutDenial(callback);
    const warn = jest.fn();
    const logger = makeLogger(warn);
    await executeCode('return 1', 20000, { ptahAPI: api, logger });
    await executeCode('return 2', 20000, { ptahAPI: api, logger });
    expect(callback).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.filter(isWarning)).toHaveLength(0);
  }, 60000);

  it('does not stop the run when the logger fails', async () => {
    useRuntimeWithoutDenial();
    const logger = makeLogger(
      jest.fn(() => {
        throw new Error('logger failed');
      }),
    );
    await expect(
      executeCode('return 5', 20000, { ptahAPI: api, logger }),
    ).resolves.toBe(5);
  }, 60000);
});
