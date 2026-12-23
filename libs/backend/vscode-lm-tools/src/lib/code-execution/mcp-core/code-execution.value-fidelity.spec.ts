/**
 * Values that cross the process boundary of execute_code, in both directions.
 * Each case runs end to end with a real execution process.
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

function apiWith(mock: jest.Mock): PtahAPI {
  return { files: { read: mock } } as unknown as PtahAPI;
}

const run = (code: string, api: PtahAPI): Promise<unknown> =>
  executeCode(code, 20000, { ptahAPI: api, logger: logger() });

describe('execute_code value fidelity', () => {
  afterEach(async () => {
    await until(() => liveSandboxProcessCount() === 0);
  });

  describe('call arguments', () => {
    it('keeps an undefined argument, so a default parameter works', async () => {
      const mockWithDefault = jest.fn(async (a = 'default') => `got ${a}`);
      const api = { files: { read: mockWithDefault } } as unknown as PtahAPI;
      const result = await run(`return await ptah.files.read(undefined);`, api);
      expect(result).toBe('got default');
      expect(mockWithDefault.mock.calls[0]).toHaveLength(1);
    });

    it('keeps the count and order of arguments around an undefined one', async () => {
      const mock = jest.fn(async () => 'ok');
      await run(
        `return await ptah.files.read('a', undefined, { b: 1 });`,
        apiWith(mock),
      );
      const args = mock.mock.calls[0] as unknown[];
      expect(args).toHaveLength(3);
      expect(args).toEqual(['a', undefined, { b: 1 }]);
    });

    it('keeps null, an empty object and no argument apart', async () => {
      const mock = jest.fn(async () => 'ok');
      await run(
        `var first = await ptah.files.read(); await ptah.files.read({}); await ptah.files.read(null); return 'done';`,
        apiWith(mock),
      );
      expect(mock.mock.calls).toEqual([[], [{}], [null]]);
    });

    it('does not let a value of the code imitate the envelope fields', async () => {
      const mock = jest.fn(async () => 'ok');
      await run(
        `await ptah.files.read({ n: 9, u: [0], a: [1], undef: true });`,
        apiWith(mock),
      );
      expect(mock.mock.calls[0]).toEqual([
        { n: 9, u: [0], a: [1], undef: true },
      ]);
    });

    it('drops an undefined object field, as JSON does', async () => {
      const mock = jest.fn(async () => 'ok');
      await run(
        `await ptah.files.read({ a: 1, b: undefined });`,
        apiWith(mock),
      );
      expect(mock.mock.calls[0]).toStrictEqual([{ a: 1 }]);
    });

    it.each([
      ['a function', `() => 1`],
      ['a symbol', `Symbol('s')`],
      ['a BigInt', `10n`],
      ['a nested BigInt', `{ deep: { n: 10n } }`],
      ['a nested function', `{ f() {} }`],
      ['a circular value', `(() => { const o = {}; o.self = o; return o; })()`],
    ])('rejects %s and names the argument', async (_name, expression) => {
      const mock = jest.fn(async () => 'ok');
      const result = await run(
        `try { await ptah.files.read('fine', ${expression}); return 'called'; }
         catch (e) { return e.message; }`,
        apiWith(mock),
      );
      expect(result).toMatch(/Argument 1 of ptah\.files\.read cannot be sent/);
      expect(mock).not.toHaveBeenCalled();
    });

    it('keeps the fields of an object that only claims to be an Error', async () => {
      const mock = jest.fn(async () => 'ok');
      await run(
        `await ptah.files.read({ [Symbol.toStringTag]: 'Error', useful: 42 });`,
        apiWith(mock),
      );
      expect(mock.mock.calls[0]).toStrictEqual([{ useful: 42 }]);
    });

    it('gives toJSON the position of its argument as the key', async () => {
      const mock = jest.fn(async () => 'ok');
      await run(
        `await ptah.files.read('a', { toJSON(key) { return { key }; } });`,
        apiWith(mock),
      );
      expect(mock.mock.calls[0]).toStrictEqual(['a', { key: '1' }]);
    });

    it('keeps a long Error name and message', async () => {
      const mock = jest.fn(async () => 'ok');
      await run(
        `const e = new Error('m'.repeat(70000)); e.name = 'N'.repeat(100);
         await ptah.files.read(e);`,
        apiWith(mock),
      );
      expect(mock.mock.calls[0]).toStrictEqual([
        { name: 'N'.repeat(100), message: 'm'.repeat(70000) },
      ]);
    });

    it('keeps the fields of a returned object that only claims to be an Error', async () => {
      expect(
        await run(
          `return { [Symbol.toStringTag]: 'Error', useful: 42 };`,
          apiWith(jest.fn()),
        ),
      ).toEqual({ useful: 42 });
    });

    it('rejects an argument whose toJSON returns undefined', async () => {
      const mock = jest.fn(async () => 'ok');
      const result = await run(
        `try { await ptah.files.read('a', { toJSON() { return undefined; } }); return 'called'; }
         catch (e) { return e.message; }`,
        apiWith(mock),
      );
      expect(result).toMatch(/Argument 1 of ptah\.files\.read cannot be sent/);
      expect(mock).not.toHaveBeenCalled();
    });

    it('names the argument whose toJSON throws', async () => {
      const mock = jest.fn(async () => 'ok');
      const result = await run(
        `try { await ptah.files.read(0, 1, { toJSON() { throw new Error('custom'); } }); return 'called'; }
         catch (e) { return e.message; }`,
        apiWith(mock),
      );
      expect(result).toMatch(/Argument 2 of ptah\.files\.read cannot be sent/);
      expect(mock).not.toHaveBeenCalled();
    });

    it('keeps the message of a real Error that has a toStringTag', async () => {
      if (typeof (Error as { isError?: unknown }).isError !== 'function') {
        return;
      }
      const mock = jest.fn(async () => 'ok');
      await run(
        `await ptah.files.read(Object.assign(new Error('msg'), { [Symbol.toStringTag]: 'Error' }));`,
        apiWith(mock),
      );
      expect(mock.mock.calls[0]).toStrictEqual([
        { name: 'Error', message: 'msg' },
      ]);
    });

    it('runs toJSON once and names the argument that fails, also with a key-dependent hook', async () => {
      const mock = jest.fn(async () => 'ok');
      const result = await run(
        `var count = 0;
         try {
           await ptah.files.read(
             { toJSON() { count++; return 1; } },
             0,
             { toJSON(k) { if (k === '2') throw new Error('custom'); return 1; } },
             10n
           );
           return 'called';
         } catch (e) { return [e.message, count]; }`,
        apiWith(mock),
      );
      expect(result).toEqual([
        expect.stringMatching(
          /^Argument 2 of ptah\.files\.read cannot be sent/,
        ),
        1,
      ]);
      expect(mock).not.toHaveBeenCalled();
    });

    it('does not let a changed Array.prototype.toJSON alter an argument', async () => {
      const mock = jest.fn(async () => 'ok');
      const result = await run(
        `Array.prototype.toJSON = function () { return Array.from(this); };
         try { await ptah.files.read({ toJSON() { return undefined; } }, 2); return 'called'; }
         catch (e) { return e.message; }`,
        apiWith(mock),
      );
      expect(result).toMatch(/^Argument 0 of ptah\.files\.read cannot be sent/);
      expect(mock).not.toHaveBeenCalled();
    });

    it('keeps the name and message of an Error argument', async () => {
      const mock = jest.fn(async () => 'ok');
      await run(
        `await ptah.files.read(new RangeError('too far'));`,
        apiWith(mock),
      );
      expect(mock.mock.calls[0]).toEqual([
        { name: 'RangeError', message: 'too far' },
      ]);
    });
  });

  describe('host replies', () => {
    it('returns undefined for an undefined reply and null for a null reply', async () => {
      const result = await run(
        `const a = await ptah.files.read('x');
         const b = await ptah.files.read('y');
         return { a: a === undefined, b: b === null };`,
        apiWith(jest.fn(async (p: string) => (p === 'x' ? undefined : null))),
      );
      expect(result).toEqual({ a: true, b: true });
    });

    it('does not let a returned value imitate the undefined marker', async () => {
      const result = await run(
        `const v = await ptah.files.read(); return v;`,
        apiWith(jest.fn(async () => ({ undef: true }))),
      );
      expect(result).toEqual({ undef: true });
    });

    it('keeps name and message of a returned Error', async () => {
      const result = await run(
        `const v = await ptah.files.read(); return { name: v.name, message: v.message };`,
        apiWith(jest.fn(async () => new TypeError('bad'))),
      );
      expect(result).toEqual({ name: 'TypeError', message: 'bad' });
    });

    it('gives a clear error for a reply that has no JSON form, not undefined', async () => {
      for (const reply of [
        () => () => 1,
        () => Symbol('s'),
        () => ({ toJSON: () => undefined }),
      ]) {
        const result = await run(
          `try { await ptah.files.read(); return 'returned'; } catch (e) { return e.message; }`,
          apiWith(jest.fn(async () => reply())),
        );
        expect(result).toMatch(/cannot be converted to JSON/);
      }
    });

    it('gives a clear error for a reply that JSON cannot hold', async () => {
      const result = await run(
        `try { return await ptah.files.read(); } catch (e) { return e.message; }`,
        apiWith(jest.fn(async () => ({ count: 1n }))),
      );
      expect(result).toMatch(/cannot be converted/);
    });
  });

  describe('script results', () => {
    it('returns a BigInt as decimal text', async () => {
      expect(
        await run(`return 12345678901234567890n;`, apiWith(jest.fn())),
      ).toBe('12345678901234567890');
    });

    it.each([
      ['a circular object', `const o = {}; o.self = o; return o;`],
      ['an object with a BigInt', `return { count: 1n };`],
    ])('gives a clear error for %s, not a placeholder', async (_name, code) => {
      await expect(run(code, apiWith(jest.fn()))).rejects.toThrow(
        /cannot be converted/,
      );
    });

    it('keeps name and message of a returned Error', async () => {
      expect(
        await run(`return new Error('failed');`, apiWith(jest.fn())),
      ).toEqual({ name: 'Error', message: 'failed' });
    });
  });
});
