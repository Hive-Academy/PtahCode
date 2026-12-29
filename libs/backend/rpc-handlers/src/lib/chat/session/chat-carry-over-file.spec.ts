import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SessionId } from '@ptah-extension/shared';
import { removeCarryOverCopy, saveCarryOverCopy } from './chat-carry-over-file';

const SESSION_ID = '0d4c3f0e-6a51-4c55-9a8e-2d3f8c1b7a10' as SessionId;
const onPosix = process.platform === 'win32' ? it.skip : it;

describe('saveCarryOverCopy', () => {
  let folder: string;
  let outside: string;
  const directory = () => join(folder, '.ptah', 'carry-over');
  const copy = () => join(directory(), `${SESSION_ID}.md`);

  beforeEach(() => {
    folder = realpathSync(mkdtempSync(join(tmpdir(), 'ptah-carry-copy-')));
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'ptah-carry-outside-')));
  });
  afterEach(() => {
    for (const path of [folder, outside]) rmSync(path, { recursive: true, force: true });
  });

  it('writes the copy and a .gitignore for the whole directory, and nothing else', async () => {
    await expect(saveCarryOverCopy(folder, SESSION_ID, 'text')).resolves.toBe(
      `.ptah/carry-over/${SESSION_ID}.md`,
    );
    expect(readFileSync(copy(), 'utf8')).toBe('text');
    expect(readFileSync(join(directory(), '.gitignore'), 'utf8')).toBe('*\n');
    expect(readdirSync(directory()).sort()).toEqual(['.gitignore', `${SESSION_ID}.md`]);
  });

  it('replaces an older copy and a .gitignore that does not ignore the copies', async () => {
    await saveCarryOverCopy(folder, SESSION_ID, 'old');
    writeFileSync(join(directory(), '.gitignore'), '!*.md\n');
    await saveCarryOverCopy(folder, SESSION_ID, 'new');
    expect(readFileSync(copy(), 'utf8')).toBe('new');
    expect(readFileSync(join(directory(), '.gitignore'), 'utf8')).toBe('*\n');
  });

  onPosix('creates private files in a private directory', async () => {
    await saveCarryOverCopy(folder, SESSION_ID, 'text');
    expect(statSync(copy()).mode & 0o777).toBe(0o600);
    expect(statSync(join(directory(), '.gitignore')).mode & 0o777).toBe(0o600);
    expect(statSync(directory()).mode & 0o777).toBe(0o700);
  });

  onPosix('refuses a symlinked .ptah directory', async () => {
    symlinkSync(outside, join(folder, '.ptah'));
    await expect(saveCarryOverCopy(folder, SESSION_ID, 'text')).rejects.toThrow();
    expect(readdirSync(outside)).toEqual([]);
  });

  onPosix('refuses a symlinked carry-over directory', async () => {
    mkdirSync(join(folder, '.ptah'));
    symlinkSync(outside, directory());
    await expect(saveCarryOverCopy(folder, SESSION_ID, 'text')).rejects.toThrow();
    expect(readdirSync(outside)).toEqual([]);
  });

  onPosix('replaces a symlinked copy instead of writing through it', async () => {
    const target = join(outside, 'victim');
    writeFileSync(target, 'untouched');
    mkdirSync(directory(), { recursive: true });
    symlinkSync(target, copy());
    symlinkSync(target, join(directory(), '.gitignore'));
    await saveCarryOverCopy(folder, SESSION_ID, 'text');
    expect(readFileSync(target, 'utf8')).toBe('untouched');
    expect(readFileSync(copy(), 'utf8')).toBe('text');
  });

  it('rejects when the path is taken by a file, and leaves no temporary file', async () => {
    writeFileSync(join(folder, '.ptah'), '');
    await expect(saveCarryOverCopy(folder, SESSION_ID, 'text')).rejects.toThrow();

    rmSync(join(folder, '.ptah'));
    mkdirSync(join(directory(), '.gitignore', 'x'), { recursive: true });
    await expect(saveCarryOverCopy(folder, SESSION_ID, 'text')).rejects.toThrow();
    expect(readdirSync(directory())).toEqual(['.gitignore']);
  });

  it('refuses an id that is not a session id', async () => {
    await expect(
      saveCarryOverCopy(folder, '../../escape' as SessionId, 'text'),
    ).rejects.toThrow('Invalid session id');
    expect(existsSync(join(folder, '.ptah'))).toBe(false);
  });

  describe('removeCarryOverCopy', () => {
    it('removes the copy of this session only, and accepts a missing one', async () => {
      await saveCarryOverCopy(folder, SESSION_ID, 'text');
      const other = join(directory(), '1e5d4a1f-7b62-4d66-8b9f-3e4a9d2c8b21.md');
      writeFileSync(other, 'other');
      await removeCarryOverCopy(folder, SESSION_ID);
      await removeCarryOverCopy(folder, SESSION_ID);
      expect(existsSync(copy())).toBe(false);
      expect(existsSync(other)).toBe(true);
      await expect(removeCarryOverCopy(outside, SESSION_ID)).resolves.toBeUndefined();
    });

    onPosix.each(['.ptah', '.ptah/carry-over'])('refuses a symlinked %s', async (link) => {
      const victim = join(outside, link === '.ptah' ? 'carry-over' : '', `${SESSION_ID}.md`);
      if (link === '.ptah') mkdirSync(join(outside, 'carry-over'));
      else mkdirSync(join(folder, '.ptah'));
      writeFileSync(victim, 'untouched');
      symlinkSync(outside, join(folder, link));
      await expect(removeCarryOverCopy(folder, SESSION_ID)).rejects.toThrow();
      expect(readFileSync(victim, 'utf8')).toBe('untouched');
    });

    it('refuses an id that is not a session id', async () => {
      await expect(
        removeCarryOverCopy(folder, '../../escape' as SessionId),
      ).rejects.toThrow('Invalid session id');
    });
  });
});
