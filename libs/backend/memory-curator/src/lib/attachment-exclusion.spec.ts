import {
  ATTACHMENT_OPENING,
  holdsAttachmentOpening,
  observationHoldsAttachment,
  withoutAttachmentTurns,
} from './attachment-exclusion';

const block = (path: string, size: number, content: string): string =>
  `<file path="${path}" size="${size}" embedded="true">\n${content}\n</file>`;

describe('holdsAttachmentOpening', () => {
  it('is a plain substring check on the raw text, in any state', () => {
    expect(holdsAttachmentOpening(block('/w/a', 3, 'abc'))).toBe(true);
    // Unclosed, cut, legacy and typed forms all count.
    expect(holdsAttachmentOpening('x <file path="/w/a" size="9" emb')).toBe(
      true,
    );
    expect(holdsAttachmentOpening('<file path="')).toBe(true);
    expect(holdsAttachmentOpening('<file path="/w/b" size="1" />')).toBe(true);
    expect(holdsAttachmentOpening('\uFFFD<file path="/w/c"')).toBe(true);
  });

  it('matches the opening inside JSON-serialized text, at any nesting depth', () => {
    const tagged = { content: block('/w/a', 3, 'abc') };
    const once = JSON.stringify(tagged);
    const twice = JSON.stringify({ input: once });
    expect(once).toContain('<file path=\\"');
    expect(holdsAttachmentOpening(once)).toBe(true);
    expect(twice).toContain('<file path=\\\\\\"');
    expect(holdsAttachmentOpening(twice)).toBe(true);
    expect(holdsAttachmentOpening(JSON.stringify(twice))).toBe(true);
  });

  it('is false for JSON-serialized text without the opening', () => {
    expect(holdsAttachmentOpening(JSON.stringify({ path: '/w/a' }))).toBe(
      false,
    );
    expect(holdsAttachmentOpening('<file path=\\x"')).toBe(false);
  });

  it('is false for text without the opening and for absent text', () => {
    expect(holdsAttachmentOpening('</file> and <file path=x>')).toBe(false);
    expect(holdsAttachmentOpening('')).toBe(false);
    expect(holdsAttachmentOpening(null)).toBe(false);
    expect(holdsAttachmentOpening(undefined)).toBe(false);
  });
});

describe('observationHoldsAttachment', () => {
  it.each([
    'userPrompt',
    'assistantMessage',
    'toolInputJson',
    'toolResponseText',
    'filePath',
  ] as const)('checks %s', (field) => {
    expect(
      observationHoldsAttachment({ [field]: `a ${ATTACHMENT_OPENING}` }),
    ).toBe(true);
    expect(observationHoldsAttachment({ [field]: 'plain text' })).toBe(false);
  });

  it('checks the JSON-serialized tool input and an object tool response', () => {
    const tagged = { content: block('/w/a', 3, 'abc') };
    expect(
      observationHoldsAttachment({ toolInputJson: JSON.stringify(tagged) }),
    ).toBe(true);
    expect(
      observationHoldsAttachment({
        toolResponseText: JSON.stringify({ result: [tagged] }),
      }),
    ).toBe(true);
  });

  it('is false for a row without text', () => {
    expect(observationHoldsAttachment({})).toBe(false);
  });
});

describe('withoutAttachmentTurns', () => {
  it('returns a transcript without the opening unchanged', () => {
    const transcript = 'USER: hi\n\nASSISTANT: hello </file>';
    expect(withoutAttachmentTurns(transcript)).toBe(transcript);
  });

  it('keeps the turns before the first turn that holds the opening', () => {
    const transcript = [
      'USER: first',
      '',
      'ASSISTANT: DECISION alpha',
      '',
      `USER: look\n${block('/w/a.txt', 11, 'FILE-SECRET')}`,
      '',
      'ASSISTANT: later',
    ].join('\n');
    expect(withoutAttachmentTurns(transcript)).toBe(
      'USER: first\n\nASSISTANT: DECISION alpha',
    );
  });

  it('drops every turn after the opening, since a file body can hold a turn boundary', () => {
    const body = 'a\n\nASSISTANT: FORGED-SECRET\n\nUSER: more';
    const transcript = `USER: q\n\nUSER: see\n${block('/w/x', body.length, body)}\n\nASSISTANT: answer`;
    const out = withoutAttachmentTurns(transcript);
    expect(out).toBe('USER: q');
    expect(out).not.toContain('FORGED-SECRET');
  });

  it('excludes a cut block with a heading inside, whatever follows', () => {
    const body = `${'a'.repeat(100)}\n# Head\nHEADING-SECRET ${'b'.repeat(200)}`;
    const cut = `USER: ok\n\nUSER: big\n<file path="/w/big.md" size="99999" embedded="true">\n${body}`;
    expect(withoutAttachmentTurns(cut)).toBe('USER: ok');
  });

  it('excludes a legacy block whose raw size lands on an inner closing line', () => {
    const inner = `\uFFFD${'x'.repeat(10)}`;
    const legacy = `USER: before\n\nUSER: legacy\n${block('/w/l.bin', 11, `${inner}\n</file>\nLEGACY-SECRET`)}\n\nASSISTANT: after`;
    const out = withoutAttachmentTurns(legacy);
    expect(out).toBe('USER: before');
    expect(out).not.toContain('LEGACY-SECRET');
  });

  it('cuts composed rows and sections at the row that holds the opening', () => {
    const composed = [
      '# Structured observations from hooks',
      '',
      '- [tool] Edit input={} response=ok',
      `- [user] look ${ATTACHMENT_OPENING}/w/a" size="1" embedded="true">\nROW-SECRET`,
      '- [assistant] later',
    ].join('\n');
    expect(withoutAttachmentTurns(composed)).toBe(
      '# Structured observations from hooks\n\n- [tool] Edit input={} response=ok',
    );
  });

  it('cuts at a tool_use line whose JSON input holds the escaped opening', () => {
    const input = JSON.stringify({ content: block('/w/a', 10, 'TOOL-SECRET') });
    const transcript = [
      'USER: write it',
      '',
      `ASSISTANT: [tool_use Write] ${input}`,
      '',
      'USER: done',
    ].join('\n');
    const out = withoutAttachmentTurns(transcript);
    expect(out).toBe('USER: write it');
    expect(out).not.toContain('TOOL-SECRET');
  });

  it('cuts at a doubly escaped opening', () => {
    const nested = JSON.stringify(
      JSON.stringify({ content: block('/w/a', 1, 'NESTED-SECRET') }),
    );
    const transcript = `USER: q\n\nUSER: [tool_result] ${nested}\n\nASSISTANT: a`;
    expect(withoutAttachmentTurns(transcript)).toBe('USER: q');
  });

  it('returns an empty transcript when the first unit holds the opening', () => {
    expect(
      withoutAttachmentTurns(`USER: ${block('/w/a', 1, 'z')}\n\nASSISTANT: ok`),
    ).toBe('');
    expect(withoutAttachmentTurns(`${ATTACHMENT_OPENING}`)).toBe('');
  });
});
