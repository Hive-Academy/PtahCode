/**
 * The public surface of the ptah API in execute_code: what the description
 * lists, what a call can reach, and what stays hidden.
 */
import 'reflect-metadata';

import type { Logger } from '@ptah-extension/vscode-core';
import { describeApi, executeCode } from './code-execution.engine';
import type { PtahAPI } from '../types';

function logger(): Logger {
  return {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

class Service {
  constructor(private readonly deps: { secret: { read: () => string } }) {}
  async search(query: string): Promise<string> {
    return `found ${query}`;
  }
  async other(): Promise<string> {
    return this.deps.secret.read();
  }
  _internal(): string {
    return 'no';
  }
}

class Base {
  inherited(): string {
    return 'base';
  }
}
class Derived extends Base {
  own(): string {
    return 'own';
  }
}

function surface(): PtahAPI {
  return {
    files: { read: async () => 'x', limits: { max: 3 }, empty: {} },
    webSearch: new Service({ secret: { read: () => 'hidden' } }),
    derived: new Derived(),
    wrapped: (() => {
      const service = new Service({ secret: { read: () => 'hidden' } });
      return { search: (q: string) => service.search(q) };
    })(),
    field: { value: 1, nested: { deep: 2 } },
    getter: Object.defineProperty({}, 'dyn', {
      enumerable: true,
      get: () => () => 'x',
    }),
  } as unknown as PtahAPI;
}

describe('describeApi: public surface', () => {
  const { scope, shapeJson } = describeApi(surface());

  it('lists the own methods of namespaces that are object literals', () => {
    expect(scope.has('files.read')).toBe(true);
  });

  it('gives a class instance no public member', () => {
    expect([...scope].filter((p) => /^(webSearch|derived)\./.test(p))).toEqual(
      [],
    );
    expect(shapeJson).not.toContain('deps');
    expect(shapeJson).not.toContain('secret');
    expect(shapeJson).not.toContain('_internal');
  });

  it('never lists a member of Object.prototype or a constructor', () => {
    for (const name of ['constructor', 'toString', 'hasOwnProperty']) {
      expect(scope.has(`files.${name}`)).toBe(false);
    }
  });

  it('leaves out objects that hold no method and getters', () => {
    expect(JSON.parse(shapeJson)).toEqual({
      files: { read: 1 },
      wrapped: { search: 1 },
    });
  });
});

describe('execute_code: the surface matches the description', () => {
  const run = (code: string): Promise<unknown> =>
    executeCode(code, 20_000, { ptahAPI: surface(), logger: logger() });

  it('calls a method of an explicit wrapper', async () => {
    await expect(run(`return await ptah.wrapped.search('a')`)).resolves.toBe(
      'found a',
    );
  });

  it.each([
    "ptah.webSearch.search('a')",
    'ptah.webSearch.deps.secret.read()',
    'ptah.derived.own()',
    'ptah.wrapped.service()',
    'ptah.webSearch._internal()',
    'ptah.field.value',
    'ptah.getter.dyn()',
  ])('does not reach %s', async (expression) => {
    await expect(run(`return String(typeof (${expression}))`)).rejects.toThrow(
      /not available|does not exist|undefined|not a function/,
    );
  });
});

describe('describeApi: shared and long paths', () => {
  it('lists a namespace under both names', () => {
    const shared = { run: () => 1 };
    expect([...describeApi({ a: shared, b: shared }).scope].sort()).toEqual([
      'a.run',
      'b.run',
    ]);
  });

  it('ends on a cycle', () => {
    const node: Record<string, unknown> = { run: () => 1 };
    node['self'] = node;
    expect([...describeApi({ a: node }).scope]).toEqual(['a.run']);
  });

  it('leaves out a path longer than the wire limit', () => {
    const long = 'x'.repeat(199);
    expect([
      ...describeApi({ [long]: { m: () => 1 }, ok: { m: () => 1 } }).scope,
    ]).toEqual(['ok.m']);
  });
});
