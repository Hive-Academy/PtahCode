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
