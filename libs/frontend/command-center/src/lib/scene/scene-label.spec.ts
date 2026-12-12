import { labelDisplays, fitMiddle, diffWindow } from './scene-label';

const measure = (text: string, mono: boolean) =>
  Array.from(text).reduce((sum, c) => sum + (!mono && c === 'W' ? 11 : 6.1), 0);
const suites: [string, [string, string][]][] = [
  [
    'original',
    [
      ['abcdefghij-red-12345', 'n1-aa'],
      ['abcdefghij-blue-12345', 'n2-bb'],
      ['Codex CLI', 'child:one-ab12'],
      ['Codex CLI', 'child:two-ab12'],
      ['WWWWWWWWW123456A', 'n3-cc'],
      ['WWWWWWWWW123456B', 'n4-dd'],
      ['Codex CLI', 'same-id'],
      ['Codex CLI', 'same_id'],
    ],
  ],
  [
    'canonical equivalence',
    [
      ['Café', 'a'],
      ['Café', 'b'],
      ['Cafe', 'c'],
    ],
  ],
  [
    'long shared id tail',
    [
      ['Codex CLI', 'a' + 'x'.repeat(25)],
      ['Codex CLI', 'b' + 'x'.repeat(25)],
      ['Codex CLI', 'c' + 'x'.repeat(25)],
    ],
  ],
  [
    'whitespace and zero-width',
    [
      ['Codex CLI', 'w1'],
      ['Codex  CLI', 'w2'],
      ['Codex\u200b CLI', 'w3'],
      ['Codex\u00a0CLI', 'w4'],
    ],
  ],
  [
    'literal chip look-alike',
    [
      ['Codex CLI', 'lit-1234'],
      ['Codex CLI', 'lit-5678'],
      ['Codex CLI #1234', 'other-9'],
    ],
  ],
  [
    'empty labels',
    [
      ['', 'e1'],
      ['   ', 'e2'],
      ['\u200b', 'e3'],
    ],
  ],
  [
    'case only',
    [
      ['codex cli', 'c-1'],
      ['Codex CLI', 'c-2'],
    ],
  ],
  [
    'root look-alike',
    [
      ['Ptah', 'w-1'],
      ['Ptah', 'w-2'],
    ],
  ],
  [
    '24 look-alike plates',
    Array.from({ length: 23 }, (_, i) => [
      [
        'Codex CLI',
        'Codex  CLI',
        'Codex CLI #' + (i % 2 ? '0' : '1'),
        'Cafe\u0301',
        'Café',
      ][i % 5],
      'same-' + i,
    ]),
  ],
  [
    'normalization-equivalent ids',
    [
      ['duplicate', 'Café'],
      ['duplicate', 'Cafe\u0301'],
    ],
  ],
];
const agent = (label: string, id: string) => ({
  label,
  id,
  kind: 'agent' as const,
});
describe('labelDisplays', () => {
  it.each(suites)(
    'keeps %s unique, measured and stable under reorder',
    (name, pairs) => {
      const list = [
        { kind: 'root' as const, id: 'root', label: 'Ptah' },
        ...pairs.map(([label, id]) => agent(label, id)),
      ];
      const result = labelDisplays(list, measure);
      expect(result).toEqual(labelDisplays([...list].reverse(), measure));
      const seen = new Set<string>();
      for (const { text, tag } of result.values()) {
        seen.add((text + (tag ? ' ' + tag : '')).normalize('NFKC'));
        const width = tag ? measure(tag, true) + 12 : 0;
        expect(width).toBeLessThanOrEqual(72);
        expect(tag?.length ?? 0).toBeLessThanOrEqual(10);
        expect(measure(text, false) + width).toBeLessThanOrEqual(104);
      }
      expect(seen.size).toBe(list.length);
      expect(result.get('root')).toEqual({
        text: 'Ptah',
        full: 'Ptah',
        tag: null,
      });
      if (name === 'literal chip look-alike') {
        expect(result.get('lit-1234')?.tag).toBe('#1234');
        expect(result.get('other-9')?.tag).toMatch(/^#[a-z0-9]{5}$/);
      }
      if (name === 'original') {
        expect(result.get('child:one-ab12')?.tag).toBe('#eab12');
        expect(result.get('child:two-ab12')?.tag).toBe('#oab12');
      }
      if (name === 'canonical equivalence') {
        expect(result.get('a')?.full).toBe('Café');
        expect(result.get('b')?.full).toBe('Café');
        expect(result.get('c')).toEqual({
          full: 'Cafe',
          text: 'Cafe',
          tag: null,
        });
      }
      if (name === 'long shared id tail')
        for (const [, id] of pairs)
          expect(result.get(id)?.tag).toMatch(/^#[a-z0-9]{5}$/);
      if (name === 'empty labels')
        for (const [, id] of pairs)
          expect(result.get(id)?.full).toBe('Untitled');
      if (name === 'case only')
        for (const [label, id] of pairs)
          expect(result.get(id)).toEqual({
            text: label,
            full: label,
            tag: null,
          });
      if (name === 'normalization-equivalent ids')
        expect(result.get('Café')?.tag).toBe(
          result.get('Cafe\u0301')?.tag + '.2',
        );
    },
  );
  it('fullwidth Ｃodex CLI vs Codex CLI get a chip', () => {
    const displays = labelDisplays(
      [agent('Ｃodex CLI', 'a'), agent('Codex CLI', 'b')],
      measure,
    );
    expect(displays.get('a')?.full).toBe('Ｃodex CLI');
    for (const d of displays.values()) expect(d.tag).toBeTruthy();
  });
  it('leaves Cyrillic а and Latin a distinct (cross-script homoglyphs are not detected)', () => {
    for (const d of labelDisplays(
      [agent('a', 'a'), agent('а', 'b')],
      measure,
    ).values())
      expect(d.tag).toBeNull();
  });
  it('keeps joiners for display but ignores them in comparison', () => {
    const d = labelDisplays(
      [agent('A\u200dB', 'a'), agent('AB', 'b')],
      measure,
    );
    expect(d.get('a')?.full).toBe('A\u200dB');
    expect(d.get('b')?.tag).toBeTruthy();
  });
  it('fits on grapheme boundaries and shows the differing window', () => {
    const emoji = '👩‍💻',
      accent = 'x\u0301';
    const width = (s: string) =>
      Array.from(new Intl.Segmenter().segment(s)).length * 10;
    expect(fitMiddle('long prefix' + emoji, 20, width)).toBe('…' + emoji);
    expect(fitMiddle('long prefix' + accent, 20, width)).toBe('…' + accent);
    expect(fitMiddle('long prefix' + emoji, 10, width)).toBe('…');
    expect(
      diffWindow(
        'abcdefghij-red-12345',
        ['abcdefghij-blue-12345'],
        104,
        measure,
      ),
    ).toBe('abc…-red-12345');
  });
});
