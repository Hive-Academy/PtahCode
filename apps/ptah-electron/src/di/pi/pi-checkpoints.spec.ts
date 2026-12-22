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
