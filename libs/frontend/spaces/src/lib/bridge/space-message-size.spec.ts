import { fitsJsonBytes } from './space-message-size';

const jsonBytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

describe('fitsJsonBytes', () => {
  it.each([
    ['ASCII', { a: 'text', b: [1, -2.5, true, false, null] }],
    ['two, three and four byte characters', { é: 'ش€😀' }],
    ['escapes', 'quote " slash \\ line \n bell \u0007 lone \ud800'],
    ['empty containers', { a: {}, b: [], c: [[], {}] }],
    ['a large exponent', [1e300, 1.5e-9]],
  ])('measures %s exactly as UTF-8 JSON', (_name, value) => {
    const size = jsonBytes(value);
    expect(fitsJsonBytes(value, size)).toBe(true);
    expect(fitsJsonBytes(value, size - 1)).toBe(false);
  });

  it('refuses a cycle and a value that expands through shared references', () => {
    const cycle: Record<string, unknown> = {};
    cycle['self'] = cycle;
    expect(fitsJsonBytes(cycle, 1024)).toBe(false);

    let shared: unknown = 'x';
    for (let i = 0; i < 60; i++) shared = [shared, shared];
    expect(fitsJsonBytes(shared, 256 * 1024)).toBe(false);
  });

  it('accepts deep nesting within the limit without a stack overflow', () => {
    let deep: unknown = 0;
    for (let i = 0; i < 50_000; i++) deep = [deep];
    expect(fitsJsonBytes(deep, 256 * 1024)).toBe(true);
  });

  it.each([
    ['ArrayBuffer', new ArrayBuffer(8)],
    ['typed array', new Uint8Array(8)],
    ['Map', new Map([['a', 1]])],
    ['Set', new Set([1])],
    ['Date', new Date(0)],
    ['bigint', 1n],
    ['sparse array', new Array(3)],
    ['array with a named field', Object.assign([1], { hidden: 'x' })],
  ])('refuses a %s, which is not JSON', (_name, value) => {
    expect(fitsJsonBytes({ value }, 1024)).toBe(false);
  });

  it('counts the name of a field with no value', () => {
    expect(fitsJsonBytes({ ['k'.repeat(100)]: undefined }, 100)).toBe(false);
    expect(fitsJsonBytes({ a: undefined }, 100)).toBe(true);
  });
});
