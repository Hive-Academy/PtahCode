import {
  constants,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ContainedFile,
  type ContainmentDeps,
  containedFile,
  readContainedText,
  realpathWithin,
  resolveProjectRoot,
} from './contained-read';

const neverStat: ContainmentDeps['stat'] = async () => {
  throw new Error('stat should not be called by realpathWithin');
};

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
      stat: neverStat,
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
      stat: neverStat,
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
        stat: neverStat,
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

  function fileOf(path: string): ContainedFile {
    const stat = statSync(path);
    return { realPath: path, dev: stat.dev, ino: stat.ino };
  }

  it('reads UTF-8 regular files and rejects directories', async () => {
    const file = join(dir, 'agent.md');
    writeFileSync(file, 'café');
    const root = await resolveProjectRoot(dir);
    if (!root) throw new Error('Expected a resolved root');
    await expect(readContainedText(fileOf(file), root)).resolves.toBe('café');
    await expect(readContainedText(fileOf(dir), root)).rejects.toThrow();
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
    // The link itself was never realpath-validated: stat it directly so the
    // ContainedFile carries real values, exercising the open-time O_NOFOLLOW
    // refusal rather than the dev/ino mismatch check below it.
    const linkStat = statSync(link);
    const root = await resolveProjectRoot(dir);
    if (!root) throw new Error('Expected a resolved root');
    await expect(
      readContainedText(
        { realPath: link, dev: linkStat.dev, ino: linkStat.ino },
        root,
      ),
    ).rejects.toThrow();
  });

  it('refuses a read when the validated file was replaced before open', async () => {
    // containedFile validates `agent.md`, capturing its dev/ino. Before the
    // read happens, the file at that same path is swapped for a different
    // one (simulating a parent-directory replacement an O_NOFOLLOW-only
    // check cannot see, since it only guards the final path component).
    const file = join(dir, 'agent.md');
    writeFileSync(file, 'original');
    const root = await resolveProjectRoot(dir);
    if (!root) throw new Error('Expected a resolved root');
    const validated = await containedFile(file, root);
    if (!validated) throw new Error('Expected validation to accept the file');

    const swapped = join(dir, 'swapped.md');
    writeFileSync(swapped, 'must not be read');
    rmSync(file);
    renameSync(swapped, file);

    await expect(readContainedText(validated, root)).rejects.toThrow(
      /changed after validation/,
    );
  });

  it('accepts a read when the file is unchanged since validation', async () => {
    const file = join(dir, 'agent.md');
    writeFileSync(file, 'café');
    const root = await resolveProjectRoot(dir);
    if (!root) throw new Error('Expected a resolved root');
    const validated = await containedFile(file, root);
    if (!validated) throw new Error('Expected validation to accept the file');
    await expect(readContainedText(validated, root)).resolves.toBe('café');
  });

  it('refuses a non-regular target before any open is attempted', async () => {
    // A named pipe can be stat'd without blocking, unlike opening it for a
    // read. containedFile must reject it using that non-blocking stat alone,
    // so readContainedText never reaches the open call that would hang.
    const file = join(dir, 'agent.md');
    writeFileSync(file, 'café');
    const root = await resolveProjectRoot(dir);
    if (!root) throw new Error('Expected a resolved root');
    const deps: ContainmentDeps = {
      platform: process.platform,
      realpath: async (candidate) => candidate,
      stat: async () => ({ dev: 1, ino: 1, isFile: () => false }),
    };
    await expect(containedFile(file, root, deps)).resolves.toBeNull();
  });

  it('refuses a read when the recheck sees the path leave the root', async () => {
    // containedFile's own realpath+isInside check and readContainedText's
    // open happen as two separate syscalls. If a parent directory is
    // swapped between an earlier validation and the read, the recheck
    // immediately before the open must see the escape and refuse, rather
    // than relying solely on the dev/ino comparison that follows it.
    const file = join(dir, 'agent.md');
    writeFileSync(file, 'café');
    const stat = statSync(file);
    const root = await resolveProjectRoot(dir);
    if (!root) throw new Error('Expected a resolved root');
    const deps: ContainmentDeps = {
      platform: process.platform,
      realpath: async () => join(tmpdir(), 'outside.md'),
      stat: async () => ({ dev: stat.dev, ino: stat.ino, isFile: () => true }),
    };
    await expect(
      readContainedText(
        { realPath: file, dev: stat.dev, ino: stat.ino },
        root,
        deps,
      ),
    ).rejects.toThrow(/left the workspace root/);
  });
});
