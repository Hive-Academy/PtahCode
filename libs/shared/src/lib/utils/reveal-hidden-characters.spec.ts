import {
  containsHiddenCharacterMarker,
  countHiddenCharacters,
  revealHiddenCharacters,
} from './reveal-hidden-characters';

describe('countHiddenCharacters', () => {
  const total = (text: string): number =>
    revealHiddenCharacters(text).hidden.reduce((sum, h) => sum + h.count, 0);

  it('counts what revealHiddenCharacters reveals, for every code point', () => {
    // Every code point once, in blocks, so a skipped class shows as a count gap.
    const blocks: string[] = [];
    for (let start = 0; start <= 0x10ffff; start += 0x1000) {
      let block = '';
      for (let cp = start; cp < Math.min(start + 0x1000, 0x110000); cp++) {
        block += String.fromCodePoint(cp);
      }
      blocks.push(block);
    }
    for (const block of blocks) {
      expect(countHiddenCharacters(block)).toBe(total(block));
    }
  });

  it('counts a lone surrogate and a hangul filler, which are not letters to skip', () => {
    const text = `a\ud800b\u3164c\u115fd`;
    expect(countHiddenCharacters(text)).toBe(3);
    expect(countHiddenCharacters(text)).toBe(total(text));
  });

  it('counts none in ordinary text in several scripts', () => {
    const text = 'Hello, world.\n\tمرحبا بالعالم، ١٢٣. 你好，世界。 Привет! 🚀';
    expect(countHiddenCharacters(text)).toBe(total(text));
  });
});

describe('revealHiddenCharacters', () => {
  it('returns plain text and empty hidden array when no hidden characters exist', () => {
    const input = 'Hello\tworld\nLine 2 with spaces and emoji 🚀.';
    const result = revealHiddenCharacters(input);

    expect(result.text).toBe(input);
    expect(result.hidden).toEqual([]);
  });

  it('keeps \\n and \\t intact while revealing \\r and C0/DEL/C1 controls', () => {
    const input = 'a\u0000b\tc\nd\re\u001Bf\u007Fg\u0085h\u009Fi';
    const result = revealHiddenCharacters(input);

    expect(result.text).toBe(
      'a⟦U+0000⟧b\tc\nd⟦U+000D⟧e⟦U+001B⟧f⟦U+007F⟧g⟦U+0085⟧h⟦U+009F⟧i',
    );
    expect(result.hidden).toEqual([
      { codePoint: 'U+0000', count: 1 },
      { codePoint: 'U+000D', count: 1 },
      { codePoint: 'U+001B', count: 1 },
      { codePoint: 'U+007F', count: 1 },
      { codePoint: 'U+0085', count: 1 },
      { codePoint: 'U+009F', count: 1 },
    ]);
  });

  it('reveals zero-width, bidi, filler, variation selectors, and BOM characters', () => {
    const input =
      '\uFEFFstart\u200B\u200Bmid\u202Ertl\u202C\u00AD\u061C\u115F\u1160\u180E\u2028\u2060\u3164\uFE0F\uFFA0\uFFF9end\uFFFB';
    const result = revealHiddenCharacters(input);

    expect(result.text).toBe(
      '⟦U+FEFF⟧start⟦U+200B⟧⟦U+200B⟧mid⟦U+202E⟧rtl⟦U+202C⟧⟦U+00AD⟧⟦U+061C⟧⟦U+115F⟧⟦U+1160⟧⟦U+180E⟧⟦U+2028⟧⟦U+2060⟧⟦U+3164⟧⟦U+FE0F⟧⟦U+FFA0⟧⟦U+FFF9⟧end⟦U+FFFB⟧',
    );
    expect(result.hidden).toEqual([
      { codePoint: 'U+FEFF', count: 1 },
      { codePoint: 'U+200B', count: 2 },
      { codePoint: 'U+202E', count: 1 },
      { codePoint: 'U+202C', count: 1 },
      { codePoint: 'U+00AD', count: 1 },
      { codePoint: 'U+061C', count: 1 },
      { codePoint: 'U+115F', count: 1 },
      { codePoint: 'U+1160', count: 1 },
      { codePoint: 'U+180E', count: 1 },
      { codePoint: 'U+2028', count: 1 },
      { codePoint: 'U+2060', count: 1 },
      { codePoint: 'U+3164', count: 1 },
      { codePoint: 'U+FE0F', count: 1 },
      { codePoint: 'U+FFA0', count: 1 },
      { codePoint: 'U+FFF9', count: 1 },
      { codePoint: 'U+FFFB', count: 1 },
    ]);
  });

  it('reveals astral Unicode tag and variation selector supplement code points', () => {
    const tagChar = String.fromCodePoint(0xe0001);
    const tagSpace = String.fromCodePoint(0xe0020);
    const varSupp = String.fromCodePoint(0xe0100);
    const input = `ok${tagChar}${tagSpace}${varSupp}!`;

    const result = revealHiddenCharacters(input);

    expect(result.text).toBe('ok⟦U+E0001⟧⟦U+E0020⟧⟦U+E0100⟧!');
    expect(result.hidden).toEqual([
      { codePoint: 'U+E0001', count: 1 },
      { codePoint: 'U+E0020', count: 1 },
      { codePoint: 'U+E0100', count: 1 },
    ]);
  });

  it('reveals combining grapheme joiner, Khmer inherent vowels, Mongolian selectors, musical controls, U+FFFC, and catch-all Cf characters', () => {
    const musicalBeginBeam = String.fromCodePoint(0x1d173);
    const musicalEndPhrase = String.fromCodePoint(0x1d17a);
    const arabicEndOfAyah = '\u06DD'; // General_Category Cf catch-all
    const input = `a\u034Fb\u17B4c\u17B5d\u180Be\u180Ff${musicalBeginBeam}g${musicalEndPhrase}h\uFFFCi${arabicEndOfAyah}\t\n`;

    const result = revealHiddenCharacters(input);

    expect(result.text).toBe(
      'a⟦U+034F⟧b⟦U+17B4⟧c⟦U+17B5⟧d⟦U+180B⟧e⟦U+180F⟧f⟦U+1D173⟧g⟦U+1D17A⟧h⟦U+FFFC⟧i⟦U+06DD⟧\t\n',
    );
    expect(result.hidden).toEqual([
      { codePoint: 'U+034F', count: 1 },
      { codePoint: 'U+17B4', count: 1 },
      { codePoint: 'U+17B5', count: 1 },
      { codePoint: 'U+180B', count: 1 },
      { codePoint: 'U+180F', count: 1 },
      { codePoint: 'U+1D173', count: 1 },
      { codePoint: 'U+1D17A', count: 1 },
      { codePoint: 'U+FFFC', count: 1 },
      { codePoint: 'U+06DD', count: 1 },
    ]);
  });

  it('reveals non-ASCII space separators (Zs), U+2800, and lone surrogates while leaving ASCII space, \\n, and \\t intact', () => {
    const input = 'ok \t\n\u00A0a\u2000b\u200Ac\u3000d\u2800e\uD800f\uDFFFg🚀';

    const result = revealHiddenCharacters(input);

    expect(result.text).toBe(
      'ok \t\n⟦U+00A0⟧a⟦U+2000⟧b⟦U+200A⟧c⟦U+3000⟧d⟦U+2800⟧e⟦U+D800⟧f⟦U+DFFF⟧g🚀',
    );
    expect(result.hidden).toEqual([
      { codePoint: 'U+00A0', count: 1 },
      { codePoint: 'U+2000', count: 1 },
      { codePoint: 'U+200A', count: 1 },
      { codePoint: 'U+3000', count: 1 },
      { codePoint: 'U+2800', count: 1 },
      { codePoint: 'U+D800', count: 1 },
      { codePoint: 'U+DFFF', count: 1 },
    ]);
  });

  it('reveals default-ignorable code points that are not format characters', () => {
    const input = 'a\uFFF0b\u{E0080}c\u{E01F0}d\u115Fe';

    const result = revealHiddenCharacters(input);

    expect(result.text).toBe('a⟦U+FFF0⟧b⟦U+E0080⟧c⟦U+E01F0⟧d⟦U+115F⟧e');
    expect(result.hidden).toEqual([
      { codePoint: 'U+FFF0', count: 1 },
      { codePoint: 'U+E0080', count: 1 },
      { codePoint: 'U+E01F0', count: 1 },
      { codePoint: 'U+115F', count: 1 },
    ]);
  });
});

describe('containsHiddenCharacterMarker', () => {
  it('finds the marker that revealHiddenCharacters writes', () => {
    const revealed = revealHiddenCharacters('a\u200Bb').text;
    expect(containsHiddenCharacterMarker(revealed)).toBe(true);
  });

  it('does not match plain text or the original hidden character', () => {
    expect(containsHiddenCharacterMarker('a\u200Bb')).toBe(false);
    expect(containsHiddenCharacterMarker('plain U+200B text')).toBe(false);
  });
});
