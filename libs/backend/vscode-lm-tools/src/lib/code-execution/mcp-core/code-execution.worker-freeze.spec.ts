/**
 * The worker freezes the built-in objects of its realm after the lock. The
 * test runs the real freeze text in a plain Node process and then walks the
 * standard globals of a fresh context, so a global that a new Node version
 * adds and the freeze does not cover makes the test fail.
 */
import { spawnSync } from 'node:child_process';

import { WORKER_FREEZE_SOURCE } from './sandbox-child-source';

/** Run `body` after the freeze text and return what it prints. */
function runAfterFreeze(body: string): unknown {
  const script = `var lockFailures = [];
${WORKER_FREEZE_SOURCE}
${body}`;
  const result = spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    timeout: 20000,
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout);
}

describe('worker realm freeze', () => {
  it('reports no failure', () => {
    expect(runAfterFreeze('console.log(JSON.stringify(lockFailures))')).toEqual(
      [],
    );
  });

  it('leaves no standard global or its prototype extensible', () => {
    const open = runAfterFreeze(`
      var vm = require('node:vm');
      var fresh = vm.runInNewContext('Object.getOwnPropertyNames(globalThis)');
      var open = [];
      fresh.forEach(function (name) {
        if (name === 'globalThis' || name === 'console') return;
        var v = globalThis[name];
        if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return;
        if (Object.isExtensible(v)) open.push(name);
        if (typeof v === 'function' && v.prototype && Object.isExtensible(v.prototype)) open.push(name + '.prototype');
      });
      console.log(JSON.stringify(open));`);
    expect(open).toEqual([]);
  });

  it('leaves the hidden built-in objects frozen', () => {
    const open = runAfterFreeze(`
      var checks = {
        AsyncFunction: Object.getPrototypeOf(async function () {}).constructor,
        GeneratorFunction: Object.getPrototypeOf(function* () {}).constructor,
        TypedArray: Object.getPrototypeOf(Int8Array),
        ArrayIterator: Object.getPrototypeOf([][Symbol.iterator]()),
        IteratorPrototype: Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())),
        AsyncIteratorPrototype: Object.getPrototypeOf(Object.getPrototypeOf(async function* () {}.prototype)),
      };
      var open = Object.keys(checks).filter(function (k) {
        return Object.isExtensible(checks[k]) || (checks[k].prototype !== undefined && Object.isExtensible(checks[k].prototype));
      });
      console.log(JSON.stringify(open));`);
    expect(open).toEqual([]);
  });

  it('lists a built-in object that does not freeze', () => {
    const script = `var lockFailures = [];
var original = Object.freeze;
Object.freeze = function (o) { return o === Map ? o : original(o); };
${WORKER_FREEZE_SOURCE}
console.log(JSON.stringify(lockFailures));`;
    const result = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(JSON.parse(result.stdout)).toContain('freeze:Map');
  });
});
