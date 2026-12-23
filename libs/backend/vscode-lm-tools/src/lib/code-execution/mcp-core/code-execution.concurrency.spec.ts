/**
 * End-to-end checks of how execute_code runs share the host: many runs in a
 * row, more parallel runs than slots, a host method that starts another run,
 * abort, and no process left behind.
 */
import 'reflect-metadata';

import type { Logger } from '@ptah-extension/vscode-core';
import {
  executeCode,
  type CodeExecutionDependencies,
} from './code-execution.engine';
import { liveSandboxProcessCount, MAX_PARALLEL_RUNS } from './sandbox-process';
import type { PtahAPI } from '../types';

function logger(): Logger {
  return {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function settle(): Promise<void> {
  const until = Date.now() + 5000;
  while (liveSandboxProcessCount() > 0 && Date.now() < until) await sleep(25);
}

describe('execute_code runs sharing the host', () => {
  let active = 0;
  let peak = 0;
  let api: PtahAPI;
  let deps: CodeExecutionDependencies;

  beforeEach(() => {
    active = 0;
    peak = 0;
    api = {
      wait: {
        hold: jest.fn(async (ms: number) => {
          active++;
          peak = Math.max(peak, active);
          await sleep(ms);
          active--;
          return 'held';
        }),
        echo: jest.fn(async (value: unknown) => value),
      },
      nested: {
        run: jest.fn(async (code: string) => executeCode(code, 20000, deps)),
      },
    } as unknown as PtahAPI;
    deps = { ptahAPI: api, logger: logger() };
  });

  afterEach(async () => {
    await settle();
    expect(liveSandboxProcessCount()).toBe(0);
  });

  it('answers many runs in a row', async () => {
    const started = Date.now();
    for (let i = 0; i < 12; i++) {
      await expect(executeCode(`${i} + 1`, 20000, deps)).resolves.toBe(i + 1);
    }
    // Generous bound: the point is that it stays well away from a stall.
    expect(Date.now() - started).toBeLessThan(60000);
  }, 90000);

  it('answers many calls of one run', async () => {
    const result = await executeCode(
      `let sum = 0; for (let i = 0; i < 300; i++) sum += await ptah.wait.echo(i); return sum;`,
      30000,
      deps,
    );
    expect(result).toBe((299 * 300) / 2);
  }, 60000);

  it('lets more runs than slots queue up and all finish', async () => {
    const runs = Array.from({ length: MAX_PARALLEL_RUNS + 4 }, (_, i) =>
      executeCode(
        `const held = await ptah.wait.hold(300); return held === "held" ? ${i} : -1;`,
        20000,
        deps,
      ),
    );
    await expect(Promise.all(runs)).resolves.toEqual(runs.map((_, i) => i));
    expect(peak).toBeLessThanOrEqual(MAX_PARALLEL_RUNS);
    expect(peak).toBeGreaterThan(1);
  }, 90000);

  it('does not stall when every slot holds a run that starts another run', async () => {
    const runs = Array.from({ length: MAX_PARALLEL_RUNS }, (_, i) =>
      executeCode(
        `return await ptah.nested.run('return ${i} * 2');`,
        30000,
        deps,
      ),
    );
    await expect(Promise.all(runs)).resolves.toEqual(runs.map((_, i) => i * 2));
  }, 90000);

  it('stops a queued or running run when its caller aborts', async () => {
    const controller = new AbortController();
    const pending = executeCode(
      `const held = await ptah.wait.hold(5000); return held;`,
      20000,
      {
        ...deps,
        signal: controller.signal,
      },
    );
    await sleep(500);
    controller.abort();
    await expect(pending).rejects.toThrow();
    await settle();
    expect(liveSandboxProcessCount()).toBe(0);
  }, 30000);
});
