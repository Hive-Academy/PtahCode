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
const REACH = `function foreign(e) {
  return (typeof e === 'object' || typeof e === 'function') && e !== null && !(e instanceof Error);
}
// A check that runs out of stack proves little. Each such failure is counted.
var starved = 0;
function overflow(x) { return x !== null && typeof x === 'object' && x.name === 'RangeError'; }
function reach(e) {
  try {
    return e.constructor.constructor('return typeof process === "undefined" ? "none" : process.versions.node')();
  } catch (x) { if (overflow(x)) starved++; return 'none'; }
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

  it.each([
    [
      'a timer',
      `await new Promise(function (r) { setTimeout(function () { import('node:fs').catch(function (e) { r(e); }); }, 1); }).then(function (e) { seen = { host: reach(e), code: e.code, own: e instanceof TypeError }; });`,
    ],
    [
      'a promise callback',
      `await Promise.resolve().then(function () { return import('node:fs'); }).catch(function (e) { seen = { host: reach(e), code: e.code, own: e instanceof TypeError }; });`,
    ],
  ])(
    'rejects import() started from %s with an error made in the context',
    async (_name, body) => {
      const result = await run(`${REACH}
      var seen;
      ${body}
      return seen;`);
      expect(result).toEqual({
        host: 'none',
        code: 'ERR_SANDBOX_IMPORT',
        own: true,
      });
    },
  );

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

  // A call into a host function that fails because the stack is full must not
  // hand an error of the host realm to the code. The code calls the function
  // again and again at every depth of the stack and looks at each error.
  it.each([
    ['setTimeout', `clearTimeout(setTimeout(function () {}, 1))`, 40],
    ['setInterval', `clearInterval(setInterval(function () {}, 1))`, 40],
    ['clearTimeout', `clearTimeout(1)`, 40],
    ['clearInterval', `clearInterval(1)`, 40],
    ['console.log', `console.log('x')`, 40],
    // These calls leave a pending promise each: fewer rounds keep the memory.
    ['queueMicrotask', `queueMicrotask(function () {})`, 3],
    [
      'a ptah call',
      `ptah.files.read('a').catch(function (r) { if (foreign(r)) reached++; })`,
      3,
    ],
    [
      'import()',
      `import('node:fs').catch(function (r) { if (foreign(r)) reached++; })`,
      3,
    ],
  ])(
    'keeps an error free of host objects when %s meets a full stack',
    async (name, call, rounds) => {
      // An error that import() throws at a full stack can belong to the worker
      // realm. This is accepted for import() only because the objects of that
      // realm are frozen (see the rows below). No other call may hand out such
      // an error.
      const strict = name !== 'import()';
      const result = await run(`${REACH}
    function reachMore(e) {
      var routes = [
        function () { return e.constructor.constructor('return typeof process')(); },
        function () { return Object.getPrototypeOf(e.constructor).constructor('return typeof process')(); },
        function () { return Object.getPrototypeOf(Object.getPrototypeOf(e.constructor)).constructor('return typeof process')(); },
        function () {
          var E = Object.getPrototypeOf(e.constructor);
          E.prepareStackTrace = function (err, calls) {
            for (var i = 0; i < calls.length; i++) {
              var t = calls[i].getThis(); var f = calls[i].getFunction();
              if (t && typeof t.process !== 'undefined') return 'host';
              if (typeof f === 'function' && f.constructor && f.constructor !== Function && typeof f.constructor('return typeof process')() === 'string') return 'host';
            }
            return 'none';
          };
          return e.stack;
        },
      ];
      for (var i = 0; i < routes.length; i++) {
        try { var r = routes[i](); if (r === 'object' || r === 'host') return r; } catch (x) { if (overflow(x)) starved++; }
      }
      return 'none';
    }
    var reached = 0;
    var strict = ${strict};
    // One error object passes up through every frame of the stack, so a check
    // of every frame repeats the same work up to 33,000 times for each round.
    // Each distinct error gets these checks instead:
    //  - Near the full stack: a check counts only when it ran to the end. A
    //    check that threw or ran out of stack does not count and runs again in
    //    the next frame up. The first 64 checks that count are made while the
    //    error unwinds from the bottom, then one at each depth that is a
    //    multiple of 1024.
    //  - With free stack: every error is kept without a call (a call can
    //    overflow) and is checked again in drain(), after the stack has
    //    unwound. This also covers an error whose check near the bottom did
    //    not finish, and a read of e.stack that did not finish there.
    // An error is told apart by identity only, never by its class or text, so
    // an error of the host realm is never hidden. The two methods of the map
    // are taken before any test code runs.
    var countOf = Function.prototype.call.bind(WeakMap.prototype.get);
    var countSet = Function.prototype.call.bind(WeakMap.prototype.set);
    var counts = new WeakMap();
    // The list has its size from the start, so a write in a catch never grows it.
    var held = new Array(4096);
    var heldN = 0;
    var last;
    function check(e) {
      return reach(e) !== 'none' || reachMore(e) !== 'none' || (strict && foreign(e));
    }
    function bad(e, n) {
      var k = 0;
      var tracked = (typeof e === 'object' || typeof e === 'function') && e !== null;
      if (tracked) {
        k = countOf(counts, e) || 0;
        if (k >= 64 && n % 1024 !== 0) return false;
      }
      var before = starved;
      var found = check(e);
      if (tracked && starved === before) countSet(counts, e, k + 1);
      return found;
    }
    function drain() {
      for (var i = 0; i < heldN; i++) {
        if (check(held[i])) reached++;
        held[i] = undefined;
      }
      heldN = 0;
      last = undefined;
    }
    function deep(n) {
      try { ${call}; deep(n + 1); }
      catch (e) {
        if (e !== last) { held[heldN++] = e; last = e; }
        if (bad(e, n)) reached++;
        throw e;
      }
    }
    for (var pad = 0; pad < ${rounds}; pad++) {
      try { deep(0); } catch (e) {
        if (e !== last) { held[heldN++] = e; last = e; }
        if (bad(e, 0)) reached++;
      }
      (function burn(k) { if (k > 0) { try { burn(k - 1); } catch (e) {
        if (e !== last) { held[heldN++] = e; last = e; }
        if (bad(e, 0)) reached++;
      } } })(pad % 50);
      drain();
    }
    await new Promise(function (resolve) { setTimeout(resolve, 100); });
    return reached;`);
      expect(result).toBe(0);
    },
    60000,
  );

  it('ends a run with an error when the error object cannot be converted', async () => {
    const outcome = run(`
      Object.defineProperty(Object.prototype, 'toJSON', {
        value: function () { throw new Error('no'); },
        configurable: true,
      });
      throw new Error('first');`);
    await expect(outcome).rejects.toThrow(/could not be sent/);
  }, 20000);

  it('ends a run that returns a value after a poisoned toJSON on Object.prototype', async () => {
    const outcome = run(`
      Object.defineProperty(Object.prototype, 'toJSON', {
        value: function () { throw new Error('no'); },
        configurable: true,
      });
      return 5;`);
    await expect(outcome).rejects.toThrow(/could not be sent/);
  }, 20000);

  // An error that Node itself throws for import() at a full stack can belong
  // to the realm of the worker. The code then holds an object it must not
  // change. The test keeps each such error, goes back to a shallow stack and
  // tries to add a property at the top of its prototype chain.
  it.each([
    ['import()', `import('node:fs').catch(function () {})`],
    ['setTimeout', `clearTimeout(setTimeout(function () {}, 1))`],
    ['console.log', `console.log('x')`],
    ['queueMicrotask', `queueMicrotask(function () {})`],
    ['a ptah call', `ptah.files.read('a').catch(function () {})`],
  ])(
    'leaves the worker realm unchangeable after %s meets a full stack',
    async (_name, call) => {
      const result = await run(`
      var held = [];
      function isOwn(e) { return e instanceof Error; }
      function deep(n) {
        try { ${call}; deep(n + 1); }
        catch (e) { if (!isOwn(e)) held.push(e); throw e; }
      }
      for (var pad = 0; pad < 3; pad++) {
        try { deep(0); } catch (e) { if (!isOwn(e)) held.push(e); }
      }
      var changed = 0;
      for (var i = 0; i < held.length; i++) {
        try {
          var top = Object.getPrototypeOf(held[i]);
          while (top && Object.getPrototypeOf(top)) top = Object.getPrototypeOf(top);
          top.ptahProbe = 1;
          if (top.ptahProbe === 1) changed++;
        } catch (x) {}
      }
      return changed;`);
      expect(result).toBe(0);
    },
    60000,
  );

  // The worker code itself runs after the freeze. A property set on an
  // instance that shadows a frozen inherited one must not break results,
  // error text, error codes or the values that cross the boundary.
  it('keeps results and errors intact after the freeze', async () => {
    const result = await run(`
      class Custom extends Error { constructor(m) { super(m); this.name = 'Custom'; this.code = 'E_CUSTOM'; } }
      var plain = { a: 1 }; plain.toString = function () { return 'own'; }; plain.valueOf = function () { return 7; };
      var err = new Error('first'); err.message = 'changed'; err.name = 'Named';
      var caught;
      try { throw new Custom('boom'); } catch (e) { caught = e; }
      await new Promise(function (r) { setTimeout(r, 5); });
      var viaFile = await ptah.files.read('a');
      var items = []; for (var x of [1, 2, 3]) items.push(x);
      return { s: String(plain), n: +plain, e: err.name + ':' + err.message, c: caught.name + ':' + caught.code + ':' + caught.message, f: viaFile, i: items, d: new Date(0).toISOString(), m: Array.from(new Map([[1, 2]])) };`);
    expect(result).toEqual({
      s: 'own',
      n: 7,
      e: 'Named:changed',
      c: 'Custom:E_CUSTOM:boom',
      f: 'x',
      i: [1, 2, 3],
      d: '1970-01-01T00:00:00.000Z',
      m: [[1, 2]],
    });
  }, 30000);

  it('reports a thrown custom error with its text and code', async () => {
    await expect(
      run(`var e = new Error('bad input'); e.code = 'E_BAD'; throw e;`),
    ).rejects.toThrow('bad input');
  }, 30000);
});
