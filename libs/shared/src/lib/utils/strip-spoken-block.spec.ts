import { stripSpokenBlock } from './strip-spoken-block';

describe('stripSpokenBlock', () => {
  it.each([
    ['', ''],
    ['\n  untouched\n\n\n', '\n  untouched\n\n\n'],
    ['<!-- spoken: Hello -->\n\n  Body', '  Body'],
    ['a<!--spoken mid-->b', 'ab'],
    ['<!--SpOkEn: first--><!-- SPOKEN second -->Body', 'Body'],
    ['<!--\nspoken\n: one\ntwo\n-->Body', 'Body'],
    ['<!-- spoken: first -->A --> B', 'A --> B'],
    ['A\r\n\r\n<!--spoken-->\r\n  B', 'A\r\n\r\n  B'],
    ['Before<!-- spoken: partial --', 'Before'],
    ['<!--spoken', ''],
    ['<!-- other --><!-- spokenWord -->', '<!-- other --><!-- spokenWord -->'],
    ['<!-- spoken: أهلاً -->النص', 'النص'],
    ['A\n\n<!-- spoken -->\n\n  B\n\n\nC', 'A\n\n  B\n\n\nC'],
  ])('strips only spoken metadata (%#)', (input, expected) => {
    expect(stripSpokenBlock(input)).toBe(expected);
  });

  it('keeps a decoy spoken comment inside a fence and strips the real one outside it', () => {
    const input =
      '```\nExample: <!-- spoken: decoy --> stays as documentation.\n```\n<!-- spoken: real -->Body';
    expect(stripSpokenBlock(input)).toBe(
      '```\nExample: <!-- spoken: decoy --> stays as documentation.\n```\nBody',
    );
  });

  it('strips a spoken comment that is the only match even when it sits inside a fence', () => {
    const input = '```\n<!-- spoken: only -->\n```\nBody';
    expect(stripSpokenBlock(input)).toBe('```\n\n```\nBody');
  });

  it('strips only the unfenced match when one of two matches is fenced', () => {
    const input = '~~~\n<!-- spoken: fenced -->\n~~~\n<!-- spoken: outside -->Body';
    expect(stripSpokenBlock(input)).toBe(
      '~~~\n<!-- spoken: fenced -->\n~~~\nBody',
    );
  });
});
