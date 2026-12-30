import { isBase64Text } from './base64-text';

// The anchored patterns the call sites used before this check.
const STAR = /^[A-Za-z0-9+/]*={0,2}$/;
const PLUS = /^[A-Za-z0-9+/]+={0,2}$/;

const variants = [
  ['the * pattern', {}, (value: string) => STAR.test(value)],
  ['the + pattern', { requireData: true }, (value: string) => PLUS.test(value)],
  [
    'whole quads and the * pattern',
    { wholeQuads: true },
    (value: string) => value.length % 4 === 0 && STAR.test(value),
  ],
] as const;

const SHORT_CASES = [
  '',
  '=',
  '==',
  '===',
  '====',
  'A',
  'A=',
  'A==',
  'A===',
  'AA==',
  'AAA=',
  'AAAA',
  'AAAA====',
  'Zg==',
  'YQ==',
  'Zh==',
  'A=A',
  'A=A=',
  '=A',
  '==A',
  'AB=C',
  'AAAA=AAA',
  '+/+/',
  '0123456789',
  'abcxyzABCXYZ',
  '-',
  '_',
  'A-B_',
  '-w==',
  '_w==',
  ' ',
  ' AAAA',
  'AAAA ',
  'Z g==',
  '\tA',
  'AA\n',
  'Zg==\n',
  'Zg==\r\n',
  '\u0000',
  'A\u0000',
  'é',
  'AAA\u00e9',
  '\uFF21',
  '\u{1F600}',
  '\uD800',
  'data:image/png;base64,AAAA',
  // Characters on either side of each alphabet range.
  '@',
  '[',
  '`',
  '{',
  '.',
  ':',
  ',',
  '*',
  '0',
  '9',
  'Z',
  'z',
];

/** Every string of up to four characters over a small boundary alphabet. */
function exhaustiveShortStrings(): string[] {
  const alphabet = ['A', 'z', '0', '+', '/', '=', '-', '_', ' ', 'é', '@', '['];
  const out: string[] = [''];
  let previous = [''];
  for (let length = 1; length <= 4; length++) {
    const next = previous.flatMap((prefix) => alphabet.map((c) => prefix + c));
    out.push(...next);
    previous = next;
  }
  return out;
}

const SEVEN_MILLION = 7_000_000;

describe('isBase64Text', () => {
  it.each(variants)(
    'agrees with %s on short cases',
    (_label, options, reference) => {
      const mismatches = [...SHORT_CASES, ...exhaustiveShortStrings()].filter(
        (value) => isBase64Text(value, options) !== reference(value),
      );
      expect(mismatches).toEqual([]);
    },
  );

  it('returns without throwing on 7,000,000-character strings', () => {
    const valid = 'A'.repeat(SEVEN_MILLION);
    const padded = 'A'.repeat(SEVEN_MILLION - 2) + '==';
    const invalidLast = 'A'.repeat(SEVEN_MILLION - 1) + '!';
    const invalidFirst = '!' + 'A'.repeat(SEVEN_MILLION - 1);
    const paddingInside =
      'A'.repeat(SEVEN_MILLION / 2) + '=' + 'A'.repeat(SEVEN_MILLION / 2 - 1);
    for (const options of variants.map(([, value]) => value)) {
      expect(isBase64Text(valid, options)).toBe(true);
      expect(isBase64Text(padded, options)).toBe(true);
      expect(isBase64Text(invalidLast, options)).toBe(false);
      expect(isBase64Text(invalidFirst, options)).toBe(false);
      expect(isBase64Text(paddingInside, options)).toBe(false);
    }
    // Over any image cap and not whole quads.
    const overLimit = 'A'.repeat(SEVEN_MILLION + 1);
    expect(isBase64Text(overLimit)).toBe(true);
    expect(isBase64Text(overLimit, { wholeQuads: true })).toBe(false);
  });
});
