import {
  constants,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ContainmentDeps,
  readContainedText,
  realpathWithin,
  resolveProjectRoot,
} from './contained-read';

describe('canonical project paths', () => {
  it('preserves case-sensitive win32 names and requires a separator boundary', async () => {
    const disk = new Map([
      ['C:\\Work\\ws', 'C:\\Work\\ws'],
      ['C:\\Work\\ws\\link.md', 'C:\\Work\\WS\\x.md'],
      ['C:\\Work\\ws\\prefix.md', 'C:\\Work\\ws2\\x.md'],
      ['C:\\Work\\ws\\inside.md', 'c:/Work/ws/a.md'],
    ]);
    const win: ContainmentDeps = {
      platform: 'win32',
      realpath: async (candidate) => {
        const target = disk.get(candidate);
        if (!target) throw new Error('Missing path');
        return target;
      },
    };
    const root = await resolveProjectRoot('C:\\Work\\ws', win);
    if (!root) throw new Error('Expected a resolved root');

    await expect(
      realpathWithin('C:\\Work\\ws\\link.md', root, win),
    ).resolves.toBeNull();
    await expect(
      realpathWithin('C:\\Work\\ws\\prefix.md', root, win),
    ).resolves.toBeNull();
    await expect(
      realpathWithin('C:\\Work\\ws\\inside.md', root, win),
    ).resolves.toBe('C:\\Work\\ws\\a.md');
  });

  it('accepts equality and children of a filesystem root', async () => {
    const deps: ContainmentDeps = {
      platform: 'linux',
      realpath: async (candidate) => candidate,
    };
    const root = await resolveProjectRoot('/', deps);
    if (!root) throw new Error('Expected a resolved root');
    await expect(realpathWithin('/', root, deps)).resolves.toBe('/');
    await expect(realpathWithin('/a.md', root, deps)).resolves.toBe('/a.md');
  });

  it.each(['ENOENT', 'ELOOP', 'EACCES', 'EPERM', 'EIO'])(
    'fails closed for %s resolving either root or candidate',
    async (code) => {
      const deps: ContainmentDeps = {
        platform: 'linux',
        realpath: async (candidate) => {
          if (candidate === '/ws') return candidate;
          throw Object.assign(new Error(code), { code });
        },
      };
      await expect(resolveProjectRoot('/other', deps)).resolves.toBeNull();
      const root = await resolveProjectRoot('/ws', deps);
      if (!root) throw new Error('Expected a resolved root');
      await expect(
        realpathWithin('/ws/file.md', root, deps),
      ).resolves.toBeNull();
    },
  );
});

describe('readContainedText', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'contained-read-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads UTF-8 regular files and rejects directories', async () => {
    const file = join(dir, 'agent.md');
    writeFileSync(file, 'café');
    await expect(readContainedText(file)).resolves.toBe('café');
    await expect(readContainedText(dir)).rejects.toThrow();
  });

  it('refuses a final symlink at open when O_NOFOLLOW is supported', async () => {
    if (!constants.O_NOFOLLOW) {
      console.warn(
        'Skipping symlink open check because O_NOFOLLOW is unavailable',
      );
      return;
    }
    const target = join(dir, 'target.md');
    const link = join(dir, 'agent.md');
    writeFileSync(target, 'must not be read');
    try {
      symlinkSync(target, link, 'file');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      console.warn(
        'Skipping symlink open check because symlinkSync returned EPERM',
      );
      return;
    }
    await expect(readContainedText(link)).rejects.toThrow();
  });
});
