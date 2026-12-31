import {
  CHAT_SPOKEN_FORMAT,
  withoutNarration,
} from './voice-narration.service';

/** Instruction lines that earlier versions of the app appended to a prompt. */
const OLD_FULL = `Start this reply with exactly one invisible spoken block, in the first text segment only, in this format: <!-- spoken: ... -->. Write 1-4 short, natural sentences a person can listen to. Match the language of the user's last message. Give the answer or outcome first, then say what is running, done or failed. Inside the block use no URLs, file paths, commit hashes, IDs, code, inline code, tables or Markdown, and never "--" or "-->". Put the full written reply after the block.`;
const OLD_REMINDER =
  'Keep starting each reply with the one invisible spoken block, in the first text segment only.';
const block = (line: string) =>
  `\n\n<system-reminder>\n${line}\n</system-reminder>`;

describe('CHAT_SPOKEN_FORMAT', () => {
  it('asks for an opening block before the first tool call and a closing block with the result', () => {
    expect(CHAT_SPOKEN_FORMAT.full).toContain('<!-- spoken: ... -->');
    expect(CHAT_SPOKEN_FORMAT.full).toContain('before your first tool call');
    expect(CHAT_SPOKEN_FORMAT.full).toContain('one closing block');
    expect(CHAT_SPOKEN_FORMAT.full).toContain(
      'must not copy a block word for word',
    );
    expect(CHAT_SPOKEN_FORMAT.full).toContain(
      'If no tools are needed, write one block only',
    );
    expect(CHAT_SPOKEN_FORMAT.full).not.toContain('first text segment only');
  });

  it('keeps the safety rules for what a block may hold', () => {
    expect(CHAT_SPOKEN_FORMAT.full).toContain(
      'no URLs, file paths, commit hashes',
    );
    expect(CHAT_SPOKEN_FORMAT.full).toContain('never "--" or "-->"');
  });
});

describe('withoutNarration', () => {
  it.each([
    ['current full', CHAT_SPOKEN_FORMAT.full],
    ['current reminder', CHAT_SPOKEN_FORMAT.reminder],
    ['current stop', CHAT_SPOKEN_FORMAT.stop],
    ['older full', OLD_FULL],
    ['older reminder', OLD_REMINDER],
  ])('removes the %s instruction from a stored prompt', (_name, line) => {
    expect(withoutNarration(`Fix the parser${block(line)}`)).toBe(
      'Fix the parser',
    );
  });

  it('leaves text that does not end with an instruction', () => {
    expect(withoutNarration('Fix the parser')).toBe('Fix the parser');
    expect(withoutNarration(`${block(OLD_REMINDER)} and more`)).toContain(
      'and more',
    );
  });
});
