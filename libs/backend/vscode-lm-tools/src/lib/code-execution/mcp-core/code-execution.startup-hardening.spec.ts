/**
 * No host object reaches the code of execute_code, by any route that the
 * runtime offers. Each case runs through a real execution process. When a
 * host object is reached, the code reads the version of the host process.
 */
import 'reflect-metadata';

import type { Logger } from '@ptah-extension/vscode-core';
import { executeCode } from './code-execution.engine';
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

const api = { files: { read: jest.fn(async () => 'x') } } as unknown as PtahAPI;
const run = (code: string): Promise<unknown> =>
  executeCode(code, 20000, { ptahAPI: api, logger: logger() });

/** Source of a function that tells whether a value leads to the host. */
const REACH = `function reach(e) {
  try {
    return e.constructor.constructor('return typeof process === "undefined" ? "none" : process.versions.node')();
  } catch (x) { return 'none'; }
}`;

describe('execute_code: no host object reaches the code', () => {
  afterEach(async () => {
    await until(() => liveSandboxProcessCount() === 0);
  });

  it.each([
    ['import()', `await import('node:fs')`],
    ['import() of a relative path', `await import('./x.js')`],
    ['import() through eval', `await eval("import('node:fs')")`],
    [
      'import() through new Function',
      `await new Function("return import('node:fs')")()`,
    ],
    [
      'import() through the async function constructor',
      `await new (async function () {}).constructor("return import('node:fs')")()`,
    ],
  ])('keeps a rejected %s free of host objects', async (_name, expression) => {
    const result = await run(`${REACH}
      var reached;
      try { ${expression}; reached = 'no error'; }
      catch (e) { reached = { host: reach(e), code: e.code, own: e instanceof TypeError }; }
      return reached;`);
    expect(result).toEqual({
      host: 'none',
      code: 'ERR_SANDBOX_IMPORT',
      own: true,
    });
  });

  it('keeps the rejection of import() through a promise callback free of host objects', async () => {
    const result = await run(`${REACH}
      var seen;
      await import('node:fs').then(null, function (e) { seen = reach(e); });
      return seen;`);
    expect(result).toBe('none');
  });

  it.each([
    [
      'the stack trace hook',
      `var seen; Error.prepareStackTrace = function (e, sites) { seen = sites; return 'x'; };
       new Error('a').stack;
       return { fn: typeof seen[0].getFunction(), self: typeof seen[0].getThis(), host: reach(seen[0]) };`,
      { fn: 'undefined', self: 'undefined', host: 'none' },
    ],
    [
      'an error of an unknown namespace',
      `try { ptah.nope.x(); } catch (e) { return reach(e); }`,
      'none',
    ],
    [
      'an error of a refused call',
      `try { await ptah.files.nope(); } catch (e) { return reach(e); }`,
      'none',
    ],
    [
      'the return value of console',
      `return typeof console.log('x');`,
      'undefined',
    ],
    [
      'a timer handle',
      `var id = setTimeout(function () {}, 1); return typeof id;`,
      'number',
    ],
    [
      'the global names of the context',
      `return ['process', 'require', 'module', 'Buffer', 'fetch', 'WebSocket'].map(function (n) { return typeof globalThis[n]; }).join();`,
      'undefined,undefined,undefined,undefined,undefined,undefined',
    ],
  ])('shows no host object through %s', async (_name, body, expected) => {
    const result = await run(`${REACH}\n${body}`);
    expect(result).toEqual(expected);
  });
});
