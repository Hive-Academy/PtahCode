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
    const input =
      '~~~\n<!-- spoken: fenced -->\n~~~\n<!-- spoken: outside -->Body';
    expect(stripSpokenBlock(input)).toBe(
      '~~~\n<!-- spoken: fenced -->\n~~~\nBody',
    );
  });

  it('never lets an unterminated fenced comment consume a later unfenced directive (PtahCode review: unfinished fenced comment reaches external chat)', () => {
    const input = [
      '<!-- spoken: real narration -->',
      'Written explanation.',
      '~~~',
      '<!-- spoken: decoy',
      '~~~',
      'Keep this paragraph visible.',
      '<!-- spoken: metadata that must not leak -->',
    ].join('\n');
    // Each directive is matched within its own Markdown region: the fenced
    // opener has no closer before the fence ends, so it stays inside the
    // fence (kept, as literal code) instead of reaching across to steal the
    // later directive's closing "-->". Both real directives are stripped
    // from display and the paragraph between them survives untouched.
    expect(stripSpokenBlock(input)).toBe(
      'Written explanation.\n~~~\n<!-- spoken: decoy\n~~~\nKeep this paragraph visible.\n',
    );
    expect(stripSpokenBlock(input)).not.toContain(
      'metadata that must not leak',
    );
  });

  it('never lets a literal comment opener inside a fence consume a real directive outside it (PtahCode review: literal comment opener consumes the real directive)', () => {
    const input = [
      'Written explanation.',
      '~~~',
      '<!-- spoken: literal example text in the docs',
      '~~~',
      '<!-- spoken: actual directive -->',
    ].join('\n');
    const result = stripSpokenBlock(input);
    expect(result).toBe(
      'Written explanation.\n~~~\n<!-- spoken: literal example text in the docs\n~~~\n',
    );
    expect(result).not.toContain('actual directive');
  });
});

describe('stripSpokenBlock with an opening and a closing block', () => {
  const both =
    '<!-- spoken: I will check the build. -->\nChecking.\n\nTool notes.\n\n<!-- spoken: The build passed. -->\nThe build passed.';

  it('hides every block, not only the first', () => {
    expect(stripSpokenBlock(both)).toBe(
      'Checking.\n\nTool notes.\n\nThe build passed.',
    );
  });

  it('hides a closing block that is still streaming', () => {
    expect(
      stripSpokenBlock(both.replace(' -->\nThe build passed.', ' -')).trim(),
    ).toBe('Checking.\n\nTool notes.');
  });

  it('keeps a quoted example inside a fence while it hides both real blocks', () => {
    const input = `${both}\n\n\`\`\`\n<!-- spoken: Example. -->\n\`\`\``;
    expect(stripSpokenBlock(input)).toContain('<!-- spoken: Example. -->');
    expect(stripSpokenBlock(input)).not.toContain('I will check');
    expect(stripSpokenBlock(input)).not.toContain('The build passed.\n<!--');
  });
});
