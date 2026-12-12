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
});
