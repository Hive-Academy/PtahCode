/**
 * Every namespace builder returns an object literal (and nested object
 * literals). The execute_code surface lists the members of object literals
 * only, so a builder that returned a class instance would silently lose its
 * methods. Each builder runs here with dependencies that accept any use.
 */
import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';

const dir = path.join(__dirname, '..', 'namespace-builders');

function anything(): unknown {
  const target = function (): unknown {
    return anything();
  };
  return new Proxy(target, {
    get: (_t, key) =>
      key === 'then'
        ? undefined
        : key === Symbol.toPrimitive
          ? () => ''
          : anything(),
    apply: () => anything(),
  });
}

function nonLiterals(
  node: unknown,
  at: string,
  seen = new Set<object>(),
  out: string[] = [],
): string[] {
  if (node === null || typeof node !== 'object' || seen.has(node)) return out;
  seen.add(node);
  const proto: unknown = Object.getPrototypeOf(node);
  if (proto !== Object.prototype && proto !== null) {
    out.push(at);
    return out;
  }
  for (const [key, value] of Object.entries(node)) {
    nonLiterals(value, `${at}.${key}`, seen, out);
  }
  return out;
}

describe('namespace builders return object literals', () => {
  const files = fs
    .readdirSync(dir)
    .filter((name) => /\.ts$/.test(name) && !/spec|index/.test(name));
  const checked: string[] = [];
  const problems: string[] = [];

  beforeAll(() => {
    for (const file of files) {
      let mod: Record<string, unknown>;
      try {
        mod = jest.requireActual(path.join(dir, file));
      } catch (error) {
        problems.push(`${file}: cannot load: ${(error as Error).message}`);
        continue;
      }
      for (const [name, build] of Object.entries(mod)) {
        if (!/^build\w*Namespace$/.test(name) || typeof build !== 'function') {
          continue;
        }
        try {
          const result = (build as (...args: unknown[]) => unknown)(
            anything(),
            anything(),
            anything(),
          );
          checked.push(name);
          for (const at of nonLiterals(result, name)) {
            problems.push(`${name}: class instance at ${at}`);
          }
        } catch (error) {
          problems.push(`${name}: cannot build: ${(error as Error).message}`);
        }
      }
    }
  });

  it('builds every namespace and finds no class instance', () => {
    expect(problems).toEqual([]);
  });

  it('checks the whole set of builders', () => {
    // 29 today. The count only grows: a builder that is not found here is
    // a builder that this test does not cover.
    expect(checked.length).toBeGreaterThanOrEqual(29);
  });
});
