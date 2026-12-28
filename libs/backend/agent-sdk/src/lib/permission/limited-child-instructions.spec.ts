import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  appendToSystemPrompt,
  LIMITED_CHILD_INSTRUCTIONS_MAX_CHARS,
  readLimitedChildInstructions,
} from './limited-child-instructions';

describe('limited child project instructions', () => {
  let base: string;
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'limited-instr-'));
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it('reads CLAUDE.md as plain text', async () => {
    fs.writeFileSync(path.join(base, 'CLAUDE.md'), 'Run few tests.');
    await expect(readLimitedChildInstructions(base)).resolves.toContain('Run few tests.');
  });

  it('returns nothing without a file', async () => {
    await expect(readLimitedChildInstructions(base)).resolves.toBeUndefined();
  });

  it('skips a link that leaves the directory', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'limited-out-'));
    fs.writeFileSync(path.join(outside, 'secret.md'), 'outside text');
    fs.symlinkSync(path.join(outside, 'secret.md'), path.join(base, 'CLAUDE.md'));
    await expect(readLimitedChildInstructions(base)).resolves.toBeUndefined();
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('cuts a long file and reports the cut', async () => {
    fs.writeFileSync(path.join(base, 'CLAUDE.md'), 'x'.repeat(LIMITED_CHILD_INSTRUCTIONS_MAX_CHARS + 500));
    const onTruncated = jest.fn();
    const text = await readLimitedChildInstructions(base, onTruncated);
    expect(onTruncated).toHaveBeenCalledTimes(1);
    expect(text).toContain('cut at the size limit');
  });

  it('adds text to every system prompt shape', () => {
    expect(appendToSystemPrompt('a', 't')).toBe('a\n\nt');
    expect(appendToSystemPrompt(['a'], 't')).toEqual(['a', 't']);
    expect(appendToSystemPrompt({ type: 'preset', append: 'a' }, 't')).toEqual({ type: 'preset', append: 'a\n\nt' });
    expect(appendToSystemPrompt('a', undefined)).toBe('a');
  });
});
