/**
 * The worker locks the host objects and then freezes the built-in objects of
 * its realm. Each test runs the exact text that the worker runs first
 * (`WORKER_PRELUDE_SOURCE`: collect, lock, freeze, in that order) in a plain
 * Node process, then walks the standard globals of a fresh context. A global
 * that a new Node version adds and the freeze does not cover makes it fail.
 */
import { spawnSync } from 'node:child_process';

import { WORKER_PRELUDE_SOURCE } from './sandbox-child-source';

/** Run `body` after the prelude and return what it prints as JSON. */
function runAfterPrelude(body: string, before = ''): unknown {
  const script = `var wt = require('node:worker_threads');
${before}
${WORKER_PRELUDE_SOURCE}
${body}`;
  const result = spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    timeout: 20000,
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout);
}

describe('worker realm freeze (exact production order)', () => {
  it('reports no failure', () => {
    expect(
      runAfterPrelude('console.log(JSON.stringify(lockFailures))'),
    ).toEqual([]);
  });

  it('leaves no standard global, member or prototype extensible', () => {
    const open = runAfterPrelude(`
      var vm = require('node:vm');
      var fresh = vm.runInNewContext('Object.getOwnPropertyNames(globalThis)');
      var open = [];
      function check(label, v) {
        if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return;
        if (Object.isExtensible(v)) open.push(label);
        if (typeof v === 'function' && v.prototype && Object.isExtensible(v.prototype)) open.push(label + '.prototype');
      }
      fresh.forEach(function (name) {
        if (name === 'globalThis' || name === 'console') return;
        var v = globalThis[name];
        check(name, v);
        if (v !== null && typeof v === 'object') {
          Object.getOwnPropertyNames(v).forEach(function (m) { try { check(name + '.' + m, v[m]); } catch (e) {} });
        }
      });
      console.log(JSON.stringify(open));`);
    expect(open).toEqual([]);
  });

  it('freezes the built-in objects that the lock changes (function constructors)', () => {
    const open = runAfterPrelude(`
      var proto = Object.getPrototypeOf;
      var objects = {
        AsyncFunction: proto(async function () {}),
        GeneratorFunction: proto(function* () {}),
        AsyncGeneratorFunction: proto(async function* () {}),
      };
      var open = [];
      Object.keys(objects).forEach(function (k) {
        var p = objects[k];
        // The lock replaced the constructor property; the original objects
        // are the ones that were collected before it.
        if (Object.isExtensible(p)) open.push(k + '.prototype-owner');
        var ctor = p.constructor;
        if (typeof ctor !== 'function' || ctor.name !== 'unavailable') open.push(k + '.lock-missing');
      });
      var hidden = hiddenIntrinsics.map(function (e) { return [e[0], Object.isFrozen(e[1])]; })
        .filter(function (e) { return !e[1]; }).map(function (e) { return e[0]; });
      console.log(JSON.stringify(open.concat(hidden)));`);
    expect(open).toEqual([]);
    const names = runAfterPrelude(
      'console.log(JSON.stringify(hiddenIntrinsics.map(function (e) { return e[0]; })))',
    ) as string[];
    expect(names).toEqual(
      expect.arrayContaining([
        'AsyncFunction',
        'GeneratorFunction',
        'AsyncGeneratorFunction',
        'TypedArray',
      ]),
    );
  });

  it('does not throw when Node emits a warning after the freeze', () => {
    const result = runAfterPrelude(`
      var threw = false;
      try { process.emitWarning('x'); process.emitWarning('y', 'DeprecationWarning'); } catch (e) { threw = true; }
      console.log(JSON.stringify({ threw: threw }));`);
    expect(result).toEqual({ threw: false });
  });

  it('lists a pre-fixed emitWarning descriptor that keeps another value', () => {
    const failures = runAfterPrelude(
      'console.log(JSON.stringify(lockFailures))',
      `Object.defineProperty(process, 'emitWarning', { value: process.emitWarning, writable: false, configurable: false });`,
    ) as string[];
    expect(failures).toContain('process.emitWarning');
  });

  it('lists a built-in object that does not freeze', () => {
    const failures = runAfterPrelude(
      'console.log(JSON.stringify(lockFailures))',
      `var original = Object.freeze;
Object.freeze = function (o) { return o === Map ? o : original(o); };`,
    ) as string[];
    expect(failures).toContain('freeze:Map');
  });

  it('lists a hidden built-in object that cannot be collected', () => {
    const failures = runAfterPrelude(
      'console.log(JSON.stringify(lockFailures))',
      `Object.defineProperty(Function.prototype, 'caller', { get: undefined, set: undefined, configurable: true });`,
    ) as string[];
    expect(failures.some((f) => f.startsWith('collect:'))).toBe(true);
  });
});
