import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  copyPiCheckpoints,
  recordPiCheckpoint,
  rewindPiCheckpoints,
} from './pi-checkpoints';

const fs = jest.requireActual<typeof import('node:fs')>('node:fs');

describe('Pi checkpoints', () => {
  let root: string, path: string, a: string, b: string;
  const seen = new Set<string>();
  const rewind = () =>
    rewindPiCheckpoints(path, root, new Set(['user']), false);
  function record(target: string, original: string | null, after: string) {
    recordPiCheckpoint(
      path,
      'user',
      { tool: 'write', target, original, after },
      seen,
    );
  }
  function changed(target: string) {
    record(target, 'old', 'new');
    fs.writeFileSync(target, 'new');
  }
  beforeEach(() => {
    seen.clear();
    root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'pi-rewind-')));
    path = join(root, 'history.checkpoints');
    a = join(root, 'a');
    b = join(root, 'b');
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('binds execution to the approved preview even when an omitted file becomes edited again', () => {
    changed(a);
    changed(b);
    fs.writeFileSync(b, 'old');
    const preview = rewindPiCheckpoints(path, root, new Set(['user']), true);
    expect(preview.filesChanged).toEqual([a]);
    fs.writeFileSync(b, 'new');
    const result = rewindPiCheckpoints(
      path,
      root,
      new Set(['user']),
      false,
      preview.filesChanged,
    );
    expect(result.filesChanged).toEqual([a]);
    expect(fs.readFileSync(b, 'utf8')).toBe('new');
  });

  it('checks read-only files before restoring any file', () => {
    changed(a);
    changed(b);
    fs.chmodSync(b, 0o444);
    try {
      expect(rewind()).toMatchObject({
        conflict: true,
        filesChanged: [],
        error: expect.stringContaining(b),
      });
      expect(fs.readFileSync(a, 'utf8')).toBe('new');
    } finally {
      fs.chmodSync(b, 0o600);
    }
  });
  it('keeps a concurrent save of a newly created file during rewind', () => {
    record(a, null, 'new');
    fs.writeFileSync(a, 'new');
    const open = fs.openSync;
    let writableOpens = 0;
    jest.spyOn(fs, 'openSync').mockImplementation((target, flags, mode) => {
      const fd = open(target, flags, mode);
      if (
        target === a &&
        typeof flags === 'number' &&
        flags & fs.constants.O_RDWR
      ) {
        if (++writableOpens === 2) fs.writeFileSync(a, 'concurrent save');
      }
      return fd;
    });
    expect(rewind()).toMatchObject({ conflict: true, filesChanged: [] });
    expect(fs.readFileSync(a, 'utf8')).toBe('concurrent save');
  });
  it('names completed restores and retries only the remaining files', () => {
    changed(a);
    changed(b);
    const rename = fs.renameSync;
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === b) throw new Error('rename failed');
      rename(from, to);
    });
    const result = rewind();
    expect(result.error).toContain('Files restored: ' + a);
    expect(result.error).toContain(b);
    expect(fs.readFileSync(b, 'utf8')).toBe('new');
    jest.restoreAllMocks();
    expect(rewind()).toMatchObject({ canRewind: true, filesChanged: [b] });
    expect(rewind()).toMatchObject({ canRewind: true, filesChanged: [] });
  });
  (process.platform === 'linux' ? it : it.skip)(
    'closes a file before it replaces or removes it, as Windows needs',
    () => {
      changed(a);
      record(b, null, 'new');
      fs.writeFileSync(b, 'new');
      const refuseOpen = (target: unknown) => {
        for (const fd of fs.readdirSync('/proc/self/fd')) {
          const link = join('/proc/self/fd', fd);
          if (fs.existsSync(link) && fs.readlinkSync(link) === target)
            throw new Error('EPERM');
        }
      };
      const { renameSync, unlinkSync } = fs;
      jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        refuseOpen(to);
        renameSync(from, to);
      });
      jest.spyOn(fs, 'unlinkSync').mockImplementation((target) => {
        refuseOpen(target);
        unlinkSync(target);
      });
      expect(rewind()).toMatchObject({ canRewind: true, filesChanged: [a, b] });
      expect(fs.readFileSync(a, 'utf8')).toBe('old');
      expect(fs.existsSync(b)).toBe(false);
    },
  );
  it('leaves all original bytes intact on a disk failure', () => {
    changed(a);
    jest.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    expect(rewind().conflict).toBe(true);
    expect(fs.readFileSync(a, 'utf8')).toBe('new');
  });
  it('ignores a stopped creation and stopped writes before and after a successful write', () => {
    record(b, null, 'never-created');
    record(a, 'old', 'cancelled');
    changed(a);
    record(a, 'new', 'cancelled-again');
    expect(rewind()).toMatchObject({ canRewind: true, filesChanged: [a] });
    expect(fs.readFileSync(a, 'utf8')).toBe('old');
  });
  it('rolls back failed appends and repairs a torn tail before appending again', () => {
    changed(a);
    const bytes = fs.readFileSync(path);
    jest.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    expect(() => changed(b)).toThrow('disk full');
    expect(fs.readFileSync(path)).toEqual(bytes);
    fs.appendFileSync(path, '{"body":');
    copyPiCheckpoints(path, path + '.copy', new Set(['user']));
    expect(fs.readFileSync(path + '.copy')).toEqual(bytes);
    changed(b);
    expect(rewind().filesChanged).toEqual([a, b]);
  });
  it('keeps only the first preimage per file per user turn', () => {
    record(a, 'old', 'intermediate');
    record(a, 'intermediate', 'next');
    recordPiCheckpoint(
      path,
      'second',
      { target: a, tool: 'write', original: 'next', after: 'last' },
      new Set(),
    );
    const data = fs.readFileSync(path, 'utf8');
    expect(data).not.toContain('intermediate');
    expect(data).toContain('"before":"next"');
    expect(data).toContain('"beforeHash"');
  });
  describe('after an earlier rewind', () => {
    const turn = (user: string, original: string, after: string) => {
      recordPiCheckpoint(
        path,
        user,
        { target: a, tool: 'write', original, after },
        new Set(),
      );
      fs.writeFileSync(a, after);
    };
    const rewindTo = (...users: string[]) =>
      rewindPiCheckpoints(path, root, new Set(users), false);
    beforeEach(() => {
      turn('one', 'A', 'B');
      turn('two', 'B', 'C');
      turn('three', 'C', 'D');
      expect(rewindTo('two', 'three').filesChanged).toEqual([a]);
      expect(fs.readFileSync(a, 'utf8')).toBe('B');
    });
    it('restores an earlier message', () => {
      expect(rewindTo('one', 'two', 'three').filesChanged).toEqual([a]);
      expect(fs.readFileSync(a, 'utf8')).toBe('A');
    });
    it('restores an earlier message after a new edit', () => {
      turn('four', 'B', 'E');
      expect(rewindTo('one', 'two', 'three', 'four').filesChanged).toEqual([a]);
      expect(fs.readFileSync(a, 'utf8')).toBe('A');
    });
    it('keeps a change from outside', () => {
      fs.writeFileSync(a, 'outside');
      expect(rewindTo('one', 'two', 'three').conflict).toBe(true);
      turn('four', 'outside', 'E');
      expect(rewindTo('one', 'two', 'three', 'four').conflict).toBe(true);
      expect(fs.readFileSync(a, 'utf8')).toBe('E');
    });
  });
  it('stores no more file contents when the archive is full', () => {
    const add = (target: string, user: string) => {
      const original = 'x'.repeat(600);
      const input = { target, tool: 'write' as const, original, after: 'new' };
      recordPiCheckpoint(path, user, input, new Set(), 1000);
      fs.writeFileSync(target, 'new');
    };
    add(a, 'first');
    add(b, 'second');
    expect(fs.statSync(path).size).toBeLessThan(1400);
    const result = rewindPiCheckpoints(path, root, new Set(['second']), false);
    expect(result).toMatchObject({
      conflict: true,
      error: expect.stringContaining(b),
    });
    expect(
      rewindPiCheckpoints(path, root, new Set(['first']), false).filesChanged,
    ).toEqual([a]);
  });
  it('refuses an oversized archive before it reads it', () => {
    changed(a);
    fs.truncateSync(path, 81 * 1024 * 1024);
    const readFile = jest.spyOn(fs, 'readFileSync');
    expect(() => rewind()).toThrow('too large');
    expect(() =>
      copyPiCheckpoints(path, path + '.copy', new Set(['user'])),
    ).toThrow('too large');
    expect(readFile).not.toHaveBeenCalled();
  });
  it('adds nothing to an oversized archive and does not scan or cut it', () => {
    changed(a);
    const size = 81 * 1024 * 1024;
    fs.truncateSync(path, size);
    const scan = jest.spyOn(fs, 'readSync');
    expect(() =>
      recordPiCheckpoint(path, 'user', { protectedTarget: a }, seen),
    ).toThrow('full');
    expect(scan).not.toHaveBeenCalled();
    expect(fs.statSync(path).size).toBe(size);
  });
  it('counts the stored size of a text that JSON makes longer', () => {
    const original = '\n'.repeat(700);
    const input = { target: a, tool: 'write' as const, original, after: 'n' };
    recordPiCheckpoint(path, 'user', input, seen, 1000);
    expect(fs.statSync(path).size).toBeLessThan(700);
  });
  // Windows refuses to replace a file that the restore holds open.
  it.each(process.platform === 'win32' ? ['grown'] : ['replaced', 'grown'])(
    'keeps a file that is %s while the restore runs',
    (how) => {
      changed(a);
      const big = 'x'.repeat(5 * 1024 * 1024);
      const { fsyncSync } = fs;
      jest.spyOn(fs, 'fsyncSync').mockImplementationOnce((fd) => {
        fsyncSync(fd);
        if (how === 'replaced') {
          fs.writeFileSync(b, big);
          fs.renameSync(b, a);
        } else fs.appendFileSync(a, big);
      });
      const readFile = jest.spyOn(fs, 'readFileSync');
      expect(rewind()).toMatchObject({ conflict: true, filesChanged: [] });
      expect(readFile.mock.calls.map(([file]) => file)).not.toContain(a);
      expect(fs.statSync(a).size).toBeGreaterThanOrEqual(big.length);
    },
  );
  it('refuses a very large replacement file without reading it', () => {
    changed(a);
    fs.truncateSync(a, 5 * 1024 * 1024);
    const readFile = jest.spyOn(fs, 'readFileSync');
    expect(rewind().conflict).toBe(true);
    // Only the checkpoint archive.
    expect(readFile).toHaveBeenCalledTimes(1);
  });
  it('combines two case spellings on a case-insensitive volume', () => {
    const alias = join(root, 'A');
    changed(a);
    const native = fs.realpathSync.native;
    jest
      .spyOn(fs.realpathSync, 'native')
      .mockImplementation((value) => (value === alias ? a : native(value)));
    const stat = fs.lstatSync;
    jest
      .spyOn(fs, 'lstatSync')
      .mockImplementation((value, options) =>
        stat(value === alias ? a : value, options),
      );
    record(alias, 'new', 'last');
    fs.writeFileSync(a, 'last');
    expect(rewind()).toMatchObject({ canRewind: true, filesChanged: [a] });
    expect(fs.readFileSync(a, 'utf8')).toBe('old');
  });
});
