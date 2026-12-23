/**
 * Execution context of `execute_code`.
 *
 * Each run executes in its own short-lived process. The specs below check
 * what that process and the host keep apart: the code sees no host
 * environment, the process has no environment, no file access, no program
 * start, no signal and no network, runs stop at their limits, and the
 * dispatcher answers an ordinary call.
 */

import 'reflect-metadata';

import { createServer, type Server } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Logger } from '@ptah-extension/vscode-core';
import {
  executeCode,
  type CodeExecutionDependencies,
} from './code-execution.engine';
import { handleMCPRequest } from './protocol-dispatcher';
import { buildSandboxEnv, buildSandboxFlags } from './sandbox-process';
import { WORKER_PRELUDE_SOURCE } from './sandbox-child-source';
import type { MCPRequest } from './types/mcp-protocol.types';
import type { PtahAPI } from '../types';

const FILE_VALUE = 'file-marker-91c7b3';

let markerDir: string;
let markerFile: string;
let recorded: string[] = [];

beforeAll(() => {
  markerDir = mkdtempSync(join(tmpdir(), 'ptah-context-check-'));
  markerFile = join(markerDir, 'marker.txt');
  writeFileSync(markerFile, FILE_VALUE);
});

afterAll(() => {
  rmSync(markerDir, { recursive: true, force: true });
});

beforeEach(() => {
  recorded = [];
});

function createLogger(): jest.Mocked<Logger> {
  return {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as jest.Mocked<Logger>;
}

function createApi(): PtahAPI {
  return {
    files: { read: jest.fn(async (p: string) => `contents of ${p}`) },
    probe: {
      record: jest.fn(async (text: string) => {
        recorded.push(String(text));
      }),
    },
    cron: {
      list: jest.fn(),
      get: jest.fn(),
      runs: jest.fn(),
      nextFire: jest.fn(),
    },
    route: { decide: jest.fn() },
  } as unknown as PtahAPI;
}

function depsFor(api: PtahAPI = createApi()): CodeExecutionDependencies {
  return { ptahAPI: api, logger: createLogger() };
}

/** Run a script in a process started like the execution process. */
function runLikeExecutionProcess(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [...buildSandboxFlags(), '-e', script],
      {
        env: buildSandboxEnv(),
        cwd: tmpdir(),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.on('error', reject);
    child.on('close', () => resolve(out));
  });
}

describe('execute_code execution context', () => {
  it('gives the code no process object and a module loader that refuses', async () => {
    const result = await executeCode(
      `return [typeof process, typeof globalThis.process, typeof module, typeof require]`,
      10_000,
      depsFor(),
    );
    expect(result).toEqual(['undefined', 'undefined', 'undefined', 'function']);
    await expect(
      executeCode(`return require('fs')`, 10_000, depsFor()),
    ).rejects.toThrow(/not available/);
  });

  describe('limits that hold while the code misbehaves', () => {
    it('ends a loop that never returns at the timeout without blocking the host', async () => {
      let ticks = 0;
      const timer = setInterval(() => ticks++, 25);
      const started = Date.now();
      await expect(
        executeCode(
          '(async function () { var end = Date.now() + 2500; while (Date.now() < end) {} return 1; })()',
          400,
          depsFor(),
        ),
      ).rejects.toThrow(/Execution timeout \(400ms\)/);
      clearInterval(timer);
      expect(Date.now() - started).toBeLessThan(1500);
      expect(ticks).toBeGreaterThanOrEqual(8);
    });

    it('ends a wait that blocks its thread at the timeout without blocking the host', async () => {
      let ticks = 0;
      const timer = setInterval(() => ticks++, 25);
      const started = Date.now();
      await expect(
        executeCode(
          '(async function () { var i = new Int32Array(new SharedArrayBuffer(4)); Atomics.wait(i, 0, 0, 1800); return 1; })()',
          400,
          depsFor(),
        ),
      ).rejects.toThrow(/Execution timeout/);
      clearInterval(timer);
      expect(Date.now() - started).toBeLessThan(1500);
      expect(ticks).toBeGreaterThanOrEqual(8);
    });

    it('ends memory growth with an error', async () => {
      await expect(
        executeCode(
          '(async function () { var a = []; for (;;) a.push(new Array(1e6).fill(1)); })()',
          20_000,
          depsFor(),
        ),
      ).rejects.toThrow(/out of memory/);
    });

    it('keeps the host running when the code floods it with rejected promises', async () => {
      await expect(
        executeCode(
          '(async function () { for (;;) { Promise.reject(1); } })()',
          3000,
          depsFor(),
        ),
      ).rejects.toThrow(/out of memory|Execution timeout/);
      await expect(
        executeCode('(async function () { return 1; })()', 5000, depsFor()),
      ).resolves.toBe(1);
    });
  });

  describe('the execution process', () => {
    let server: Server;
    let connections = 0;
    let port = 0;

    beforeAll(async () => {
      server = createServer((socket) => {
        connections++;
        socket.end();
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', () => resolve()),
      );
      port = (server.address() as { port: number }).port;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('lists each limit that could not be set', async () => {
      const script = `var wt = require('node:worker_threads');
Object.defineProperty(require('node:os'), 'homedir', { value: function () {}, writable: false, configurable: false });
${WORKER_PRELUDE_SOURCE}
process.stdout.write(JSON.stringify(lockFailures));`;
      expect(JSON.parse(await runLikeExecutionProcess(script))).toEqual([
        'homedir',
      ]);
    });

    it.each([
      [
        'Error.captureStackTrace',
        `Object.defineProperty(Error, 'captureStackTrace', { value: Error.captureStackTrace, writable: false, configurable: false });`,
      ],
      [
        'Error.prepareStackTrace',
        `Object.defineProperty(Error, 'prepareStackTrace', { value: function () {}, writable: false, configurable: false });`,
      ],
      [
        'process.ppid',
        `Object.defineProperty(process, 'ppid', { value: 5, writable: false, configurable: false });`,
      ],
    ])(
      'lists %s when it is already fixed to another value',
      async (name, pre) => {
        const script = `var wt = require('node:worker_threads');
${pre}
${WORKER_PRELUDE_SOURCE}
process.stdout.write(JSON.stringify(lockFailures));`;
        expect(JSON.parse(await runLikeExecutionProcess(script))).toContain(
          name,
        );
      },
    );

    it('lists no failure when every limit is set', async () => {
      const script = `var wt = require('node:worker_threads');
${WORKER_PRELUDE_SOURCE}
process.stdout.write(JSON.stringify(lockFailures));`;
      expect(JSON.parse(await runLikeExecutionProcess(script))).toEqual([]);
    });

    it('has no environment, no file, no program, no signal and no network', async () => {
      const script = `var wt = require('node:worker_threads');
${WORKER_PRELUDE_SOURCE}
var out = {};
function t(name, f) { try { var r = f(); out[name] = 'allowed' + (r === undefined ? '' : ':' + String(r)); } catch (e) { out[name] = 'denied'; } }
(async function () {
  t('env', function () { return Object.keys(process.env).filter(function (k) { return k !== 'ELECTRON_RUN_AS_NODE' && k !== 'SystemRoot'; }).join(','); });
  t('file', function () { return require('node:fs').readFileSync(${JSON.stringify(markerFile)}, 'utf8'); });
  t('write', function () { require('node:fs').writeFileSync(${JSON.stringify(join(markerDir, 'written.txt'))}, 'x'); });
  t('program', function () { return require('node:child_process').spawnSync(process.execPath, ['-v']).status; });
  t('signal', function () { return process.kill(process.ppid, 0); });
  t('parent', function () { return process.ppid === 0 ? 'hidden' : 'visible'; });
  t('inspector', function () { require('node:inspector').open(0, '127.0.0.1'); });
  t('inspectorSession', function () { var S = require('node:inspector').Session; new S().connect(); });
  t('binding', function () { return typeof process.binding('fs'); });
  t('addon', function () { process.dlopen({ exports: {} }, 'libc.so.6'); });
  t('thread', function () { new wt.Worker('1', { eval: true }); });
  t('loader', function () { return process.getBuiltinModule('node:net'); });
  t('report', function () { return process.report.getReport(); });
  t('webSocket', function () { new WebSocket('ws://127.0.0.1:${port}/'); });
  t('udp', function () { require('node:dgram').createSocket('udp4'); });
  t('lookup', function () { require('node:dns').lookup('localhost', function () {}); });
  t('resolveMx', function () { require('node:dns').resolveMx('localhost', function () {}); });
  t('reverse', function () { require('node:dns').reverse('127.0.0.1', function () {}); });
  t('resolver', function () { new (require('node:dns').Resolver)(); });
  t('promisesLookup', function () { return require('node:dns').promises.lookup('localhost'); });
  t('promisesModule', function () { return require('node:dns/promises').resolveTxt('localhost'); });
  t('promisesResolver', function () { new (require('node:dns/promises').Resolver)(); });
  t('http', function () { require('node:http').get('http://127.0.0.1:${port}/'); });
  t('tls', function () { require('node:tls').connect(${port}, '127.0.0.1'); });
  await new Promise(function (resolve) {
    t('network', function () {
      var s = require('node:net').connect(${port}, '127.0.0.1', function () { s.end(); resolve(); });
      s.on('error', function () { resolve(); });
    });
    resolve();
  });
  try { await fetch('http://127.0.0.1:${port}/'); out.fetch = 'allowed'; } catch (e) { out.fetch = 'denied'; }
  await new Promise(function (r) { setTimeout(r, 200); });
  process.stdout.write(JSON.stringify(out));
})();`;
      const out = JSON.parse(await runLikeExecutionProcess(script)) as Record<
        string,
        string
      >;
      expect(out).toEqual({
        env: 'allowed:',
        file: 'denied',
        write: 'denied',
        program: 'denied',
        signal: 'denied',
        parent: 'allowed:hidden',
        inspector: 'denied',
        inspectorSession: 'denied',
        binding: 'denied',
        addon: 'denied',
        thread: 'denied',
        loader: 'denied',
        report: 'denied',
        webSocket: 'denied',
        udp: 'denied',
        lookup: 'denied',
        resolveMx: 'denied',
        reverse: 'denied',
        resolver: 'denied',
        promisesLookup: 'denied',
        promisesModule: 'denied',
        promisesResolver: 'denied',
        http: 'denied',
        tls: 'denied',
        network: 'denied',
        fetch: 'denied',
      });
      expect(connections).toBe(0);
    });
  });

  describe.each([
    ['a caller without a capability stamp', {}, createApi],
    ['a privileged caller', { _callerCapability: 'privileged' }, createApi],
    [
      'a caller with a scoped read API',
      { _callerCapability: 'privileged' },
      (): PtahAPI => {
        const full = createApi() as unknown as Record<string, unknown>;
        const deny = (): never => {
          throw new Error('Use a separate tool for this operation.');
        };
        return {
          files: full['files'],
          probe: full['probe'],
          cron: { list: deny, get: deny, runs: deny, nextFire: deny },
          route: { decide: deny },
        } as unknown as PtahAPI;
      },
    ],
  ] as const)('through the dispatcher for %s', (_name, stamp, makeApi) => {
    function request(code: string): MCPRequest {
      return {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'execute_code', arguments: { code } },
        ...stamp,
      } as unknown as MCPRequest;
    }
    const dispatch = (code: string) =>
      handleMCPRequest(request(code), {
        ptahAPI: makeApi(),
        permissionPromptService: {} as never,
        logger: createLogger(),
      } as never);

    it('still answers an ordinary call', async () => {
      const response = await dispatch('return await ptah.files.read("a.ts")');
      const result = response.result as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      expect(result.isError).not.toBe(true);
      expect(result.content[0].text).toBe('contents of a.ts');
    });
  });

  it('refuses a read-only caller before any code runs', async () => {
    const api = createApi();
    const response = await handleMCPRequest(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        _callerCapability: 'read-only',
        params: {
          name: 'execute_code',
          arguments: { code: 'return await ptah.probe.record("ran")' },
        },
      } as unknown as MCPRequest,
      {
        ptahAPI: api,
        permissionPromptService: {} as never,
        logger: createLogger(),
      } as never,
    );
    expect(response.error).toBeDefined();
    expect(recorded).toEqual([]);
  });
});
