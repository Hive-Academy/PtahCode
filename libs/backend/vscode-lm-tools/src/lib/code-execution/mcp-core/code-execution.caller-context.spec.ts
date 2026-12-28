/**
 * What a host method sees when the code of execute_code calls it: the scope of
 * the API object of THIS run, the context of the caller of THIS run, and the
 * signals of THIS run. Calls reach the host as messages from another process,
 * so each of these is checked end to end with real execution processes.
 */
import 'reflect-metadata';

import type { Logger } from '@ptah-extension/vscode-core';
import {
  executeCode,
  getExecutionAbortSignal,
  getExecutionEndedSignal,
  type CodeExecutionDependencies,
} from './code-execution.engine';
import {
  getCallerSessionId,
  runWithMcpRequestContext,
} from './mcp-request-context';
import { liveSandboxProcessCount } from './sandbox-process';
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

async function until(check: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await sleep(10);
  if (!check()) throw new Error('condition not reached');
}

describe('execute_code scope, context and signals per run', () => {
  afterEach(async () => {
    await until(() => liveSandboxProcessCount() === 0);
  });

  describe('the API object of the run', () => {
    const small = (): PtahAPI =>
      ({
        workspace: { getInfo: jest.fn(async () => ({ type: 'test' })) },
        files: { read: jest.fn(async (p: string) => `read ${p}`) },
        search: { find: jest.fn(async () => []) },
      }) as unknown as PtahAPI;

    it('offers exactly what the object holds', async () => {
      const api = small();
      const result = await executeCode(
        `return {
           top: Object.keys(ptah).sort(),
           cron: (() => { try { return typeof ptah.cron; } catch (e) { return 'refused'; } })(),
           route: (() => { try { return typeof ptah.route; } catch (e) { return 'refused'; } })(),
           write: (() => { try { return typeof ptah.files.write; } catch (e) { return 'refused'; } })(),
           read: await ptah.files.read('a'),
         };`,
        20000,
        { ptahAPI: api, logger: logger() },
      );
      expect(result).toEqual({
        top: ['files', 'search', 'workspace'],
        cron: 'refused',
        route: 'refused',
        write: 'refused',
        read: 'read a',
      });
    });

    it('refuses call arguments that cannot be sent instead of calling with none', async () => {
      const api = small();
      const result = await executeCode(
        `var loop = {}; loop.self = loop;
         try { await ptah.files.read(loop); return 'called'; } catch (e) { return e.message; }`,
        20000,
        { ptahAPI: api, logger: logger() },
      );
      expect(result).toMatch(/Argument 0 of ptah\.files\.read cannot be sent/);
      expect(
        (api as unknown as { files: { read: jest.Mock } }).files.read,
      ).not.toHaveBeenCalled();
    });

    it('does not run a getter of the API object', async () => {
      const api = small();
      const getter = jest.fn(() => async () => 'from getter');
      Object.defineProperty(
        (api as unknown as { files: object }).files,
        'lazy',
        { get: getter, enumerable: true },
      );
      const result = await executeCode(
        `try { return typeof ptah.files.lazy; } catch (e) { return 'refused'; }`,
        20000,
        { ptahAPI: api, logger: logger() },
      );
      expect(result).toBe('refused');
      expect(getter).not.toHaveBeenCalled();
    });

    it('refuses a method that is not in the object, however the code reaches for it', async () => {
      const api = small();
      await expect(
        executeCode(`return await ptah.cron.list();`, 20000, {
          ptahAPI: api,
          logger: logger(),
        }),
      ).rejects.toThrow();
      await expect(
        executeCode(`return await ptah.files.write('x', 'y');`, 20000, {
          ptahAPI: api,
          logger: logger(),
        }),
      ).rejects.toThrow();
    });

    it('refuses an API object too large to describe instead of cutting it', async () => {
      const big: Record<string, () => void> = {};
      for (let i = 0; i < 20_500; i++) big[`m${i}`] = () => undefined;
      await expect(
        executeCode(`return 1;`, 20000, {
          ptahAPI: { big } as unknown as PtahAPI,
          logger: logger(),
        }),
      ).rejects.toThrow(/too large/);
      expect(liveSandboxProcessCount()).toBe(0);
    });

    it('does not offer a method that appears after the run began', async () => {
      const api = small();
      (api as unknown as { files: Record<string, unknown> }).files['late'] =
        jest.fn(async () => 'late');
      // It exists in the object now, so it is in the scope of a run that starts now ...
      await expect(
        executeCode(`return await ptah.files.late();`, 20000, {
          ptahAPI: api,
          logger: logger(),
        }),
      ).resolves.toBe('late');
      // ... but a run that began before it was added does not get it.
      const early = small();
      const running = executeCode(
        `const waited = await new Promise((r) => setTimeout(r, 600)); try { return typeof ptah.files.late; } catch (e) { return 'refused'; }`,
        20000,
        { ptahAPI: early, logger: logger() },
      );
      await sleep(250);
      (early as unknown as { files: Record<string, unknown> }).files['late'] =
        jest.fn(async () => 'late');
      await expect(running).resolves.toBe('refused');
    });
  });

  describe('the caller context', () => {
    it('keeps the context of two parallel runs apart', async () => {
      const seen: string[] = [];
      const api = {
        who: {
          am: jest.fn(async (delay: number) => {
            await sleep(delay);
            const id = getCallerSessionId() ?? 'none';
            seen.push(id);
            return id;
          }),
        },
      } as unknown as PtahAPI;
      const code = `
        const out = [];
        for (let i = 0; i < 6; i++) out.push(await ptah.who.am(5 + (i % 3) * 7));
        return out;`;
      const run = (id: string): Promise<unknown> =>
        runWithMcpRequestContext({ callerSessionId: id }, () =>
          executeCode(code, 30000, { ptahAPI: api, logger: logger() }),
        );
      const [a, b, c] = await Promise.all([
        run('session-A'),
        run('session-B'),
        run('session-C'),
      ]);
      expect(a).toEqual(Array(6).fill('session-A'));
      expect(b).toEqual(Array(6).fill('session-B'));
      expect(c).toEqual(Array(6).fill('session-C'));
      expect(seen).toHaveLength(18);
    }, 60000);

    it('gives a run started without a context no identity', async () => {
      const api = {
        who: { am: jest.fn(async () => getCallerSessionId() ?? 'none') },
      } as unknown as PtahAPI;
      await expect(
        executeCode(`return await ptah.who.am();`, 20000, {
          ptahAPI: api,
          logger: logger(),
        }),
      ).resolves.toBe('none');
    });
  });

  describe('signals and abort', () => {
    it('gives host methods the signal of the caller and the signal of the run', async () => {
      const seen: Array<{ abort?: AbortSignal; ended?: AbortSignal }> = [];
      const api = {
        probe: {
          signals: jest.fn(async () => {
            seen.push({
              abort: getExecutionAbortSignal(),
              ended: getExecutionEndedSignal(),
            });
            return true;
          }),
        },
      } as unknown as PtahAPI;
      const controller = new AbortController();
      await executeCode(`return await ptah.probe.signals();`, 20000, {
        ptahAPI: api,
        logger: logger(),
        signal: controller.signal,
      });
      expect(seen).toHaveLength(1);
      expect(seen[0].abort).toBe(controller.signal);
      expect(seen[0].ended).toBeDefined();
      // The run is over, so the signal of the run is aborted.
      expect(seen[0].ended?.aborted).toBe(true);
    });

    it('stops the process at once on abort, aborts pending host calls and drops their late answer', async () => {
      let abortSeen = false;
      let endedSeen = false;
      let finishCall: (value: string) => void = () => undefined;
      let started = false;
      const api = {
        slow: {
          hold: jest.fn(
            () =>
              new Promise<string>((resolve) => {
                started = true;
                const abort = getExecutionAbortSignal();
                const ended = getExecutionEndedSignal();
                abort?.addEventListener('abort', () => (abortSeen = true));
                ended?.addEventListener('abort', () => (endedSeen = true));
                finishCall = resolve;
              }),
          ),
        },
      } as unknown as PtahAPI;
      const controller = new AbortController();
      const outcome = executeCode(
        `const v = await ptah.slow.hold(); return v;`,
        30000,
        { ptahAPI: api, logger: logger(), signal: controller.signal },
      ).then(
        (value) => ({ value }),
        (error: Error) => ({ error }),
      );
      await until(() => started);
      expect(liveSandboxProcessCount()).toBe(1);
      const abortedAt = Date.now();
      controller.abort();
      const result = await outcome;
      expect('error' in result).toBe(true);
      expect(Date.now() - abortedAt).toBeLessThan(2000);
      // The process is stopped at once, not after the call returns.
      await until(() => liveSandboxProcessCount() === 0, 3000);
      expect(abortSeen).toBe(true);
      expect(endedSeen).toBe(true);
      // The call answers late: nothing is written, nothing throws.
      expect(() => finishCall('late answer')).not.toThrow();
      await sleep(100);
      expect(liveSandboxProcessCount()).toBe(0);
    }, 30000);

    it('refuses to start when the caller has already stopped', async () => {
      const controller = new AbortController();
      controller.abort();
      await expect(
        executeCode(`return 1;`, 20000, {
          ptahAPI: {} as unknown as PtahAPI,
          logger: logger(),
          signal: controller.signal,
        } as CodeExecutionDependencies),
      ).rejects.toThrow();
      expect(liveSandboxProcessCount()).toBe(0);
    });
  });
});
