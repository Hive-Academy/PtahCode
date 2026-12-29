import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as fsPromises from 'node:fs/promises';
import { WorktreeChangeTracker } from './worktree-change-tracker';

// The real `lstat`, wrapped so a test can make one path vanish.
jest.mock('node:fs/promises', () => {
  const actual = jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...actual, lstat: jest.fn(actual.lstat) };
});

describe('WorktreeChangeTracker', () => {
  const tracker = new WorktreeChangeTracker();
  let root: string;
  let base: string | null;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  const write = (name: string, text: string) => writeFileSync(join(root, name), text);
  const capture = () => tracker.snapshot(root, base);
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'run-delta-'));
    git('init', '-q');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.org');
    git('config', 'commit.gpgsign', 'false');
    write('a', 'first\n');
    write('b', 'second\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    base = await tracker.head(root);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('pins the remote branch point separately from the starting HEAD', async () => {
    expect(await tracker.baseCommit(root, base)).toBeNull();
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    // base_commit and head_sha are different facts: a run that starts exactly on the
    // default branch's own tip still has a known base, equal to its own head.
    expect(await tracker.baseCommit(root, base)).toBe(base);
    git('commit', '--allow-empty', '-qm', 'first task edit');
    const first = await tracker.head(root);
    expect(await tracker.baseCommit(root, first)).toBe(base);
    git('update-ref', 'refs/remotes/origin/trunk', 'HEAD');
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    git('commit', '--allow-empty', '-qm', 'later task edit');
    expect(await tracker.baseCommit(root, await tracker.head(root))).toBe(first);
    expect(await tracker.baseCommit(root, first)).toBe(first);
  });

  it('compares dirty and untracked content, ignoring reverted edits', async () => {
    // Pre-existing dirt, settled before this run's own start: the baseline
    // check below must not treat it as raced, even on a coarse (1 s) clock.
    write('a', 'dirty');
    write('new', 'initial');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const startedAtMs = Date.now();
    const start = await capture();
    write('a', 'changed');
    write('new', 'changed');
    expect(
      tracker.diff(start, await capture(), { startedAtMs }),
    ).toMatchObject({ paths: ['a', 'new'], linesChanged: 4 });
    write('a', 'dirty');
    write('new', 'initial');
    expect(
      tracker.diff(start, await capture(), { startedAtMs }),
    ).toEqual({
      source: 'git', paths: [], filesChanged: 0, linesChanged: 0,
    });
  });

  it('keeps both rename paths, deletion tombstones and clean committed edits', async () => {
    const startedAtMs = Date.now();
    const start = await capture();
    renameSync(join(root, 'a'), join(root, 'renamed'));
    rmSync(join(root, 'b'));
    write('fresh', 'one\ntwo');
    git('add', '-A');
    git('commit', '-qm', 'edits');
    const end = await capture();
    expect(end?.files.get('b')?.hash).toBeNull();
    expect(tracker.diff(start, end, { startedAtMs })).toEqual({
      paths: ['a', 'b', 'fresh', 'renamed'], source: 'git', filesChanged: 4, linesChanged: 3,
    });
    expect(
      tracker.diff(start, await tracker.snapshot(root, await tracker.head(root)), {
        startedAtMs,
      }).paths,
    ).toBeNull();
  });

  it('reads unusual names from a subdirectory and counts untracked text', async () => {
    mkdirSync(join(root, 'sub'));
    const startedAtMs = Date.now();
    const start = await tracker.snapshot(join(root, 'sub'), base);
    const name = process.platform === 'win32' ? 'sub/a file' : 'sub/-a\tfile\n[1]';
    write(name, 'two\nlines');
    write('a', 'updated\n');
    expect(
      tracker.diff(start, await capture(), { startedAtMs }),
    ).toEqual({
      source: 'git', paths: ['a', name], filesChanged: 2, linesChanged: 4,
    });
  });

  it('never attributes a failed capture', async () => {
    const startedAtMs = Date.now();
    expect(
      tracker.diff(await capture(), await tracker.snapshot(root, '0'.repeat(40)), { startedAtMs }),
    ).toEqual({
      source: null, paths: null, filesChanged: null, linesChanged: null,
    });
  });

  describe('a path that vanishes after Git listed it', () => {
    const lstatMock = jest.mocked(fsPromises.lstat);
    const realLstat = lstatMock.getMockImplementation();
    // Another writer in the worktree removes the path between the listing and
    // the read. The lstat of that one path then fails with the given code.
    function failRead(name: string, code: string): void {
      lstatMock.mockImplementation(((path: string, ...rest: unknown[]) => {
        if (String(path).endsWith('/' + name)) {
          return Promise.reject(Object.assign(new Error(code), { code }));
        }
        return (realLstat as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
      }) as unknown as typeof fsPromises.lstat);
    }
    afterEach(() => lstatMock.mockImplementation(realLstat));

    it('skips an untracked file that is gone and keeps the other files', async () => {
      write('transient.tmp', 'x');
      write('kept', 'y');
      failRead('transient.tmp', 'ENOENT');
      const snapshot = await capture();
      expect(snapshot).not.toBeNull();
      expect([...(snapshot?.files.keys() ?? [])]).toEqual(['kept']);
    });

    it('reads a listed tracked file that is gone as a deletion', async () => {
      const startedAtMs = Date.now() + 1;
      const start = await capture();
      write('a', 'changed');
      failRead('a', 'ENOENT');
      const end = await capture();
      expect(end?.files.get('a')?.hash).toBeNull();
      expect(tracker.diff(start, end, { startedAtMs })).toMatchObject({ source: 'git', paths: ['a'] });
    });

    it('leaves out a listed added file that is gone, because it was never in the base', async () => {
      write('added', 'x');
      git('add', 'added');
      failRead('added', 'ENOENT');
      const snapshot = await capture();
      expect(snapshot).not.toBeNull();
      expect(snapshot?.files.has('added')).toBe(false);
    });

    it('reports unknown when a path vanished while the baseline was read', async () => {
      write('transient.tmp', 'x');
      failRead('transient.tmp', 'ENOENT');
      const start = await capture();
      lstatMock.mockImplementation(realLstat);
      write('new', 'z');
      const end = await capture();
      expect(tracker.diff(start, end, { startedAtMs: Date.now() + 5000 })).toEqual({
        source: null, paths: null, filesChanged: null, linesChanged: null,
      });
    });

    it('still reports unknown for any other read error', async () => {
      write('extra', 'x');
      failRead('extra', 'EACCES');
      expect(await capture()).toBeNull();
    });
  });

  describe('the baseline race window', () => {
    it('reports unknown when an edit could have landed before the baseline finished reading', async () => {
      // The lane writes 'a' right after the run starts, before the
      // baseline snapshot's own git read ever happens: the baseline itself
      // already shows the edited content, with a recent mtime. That must
      // not be reported as a known zero, however the run ends.
      const startedAtMs = Date.now();
      write('a', 'raced');
      const start = await capture();
      expect(
        tracker.diff(start, await capture(), { startedAtMs }),
      ).toEqual({ source: null, paths: null, filesChanged: null, linesChanged: null });
    });

    it('still reports unknown when the raced edit is followed by a real further edit', async () => {
      // The early, hidden edit must not be masked by a later, genuine one:
      // checking only the end-of-run mtime would miss this entirely.
      const startedAtMs = Date.now();
      write('a', 'raced');
      const start = await capture();
      write('a', 'and then edited again');
      expect(
        tracker.diff(start, await capture(), { startedAtMs }),
      ).toEqual({ source: null, paths: null, filesChanged: null, linesChanged: null });
    });

    it('reports a known zero when nothing changes and the baseline completed in time', async () => {
      const startedAtMs = Date.now();
      const start = await capture();
      expect(
        tracker.diff(start, await capture(), { startedAtMs }),
      ).toEqual({ source: 'git', paths: [], filesChanged: 0, linesChanged: 0 });
    });

    it('still reports correct numbers for a normal run with real changes', async () => {
      const startedAtMs = Date.now();
      const start = await capture();
      write('a', 'updated\n');
      expect(
        tracker.diff(start, await capture(), { startedAtMs }),
      ).toEqual({ source: 'git', paths: ['a'], filesChanged: 1, linesChanged: 2 });
    });

    it('reports unknown when a delete races the baseline, with no edit at all', async () => {
      // Removing a directory entry updates the directory's own mtime, so
      // the same per-entry mtime check catches a bare delete-before-baseline
      // race, with no separate rule needed for this case.
      const startedAtMs = Date.now();
      rmSync(join(root, 'b'));
      const start = await capture();
      expect(
        tracker.diff(start, await capture(), { startedAtMs }),
      ).toEqual({ source: null, paths: null, filesChanged: null, linesChanged: null });
    });

    it('stays known when the baseline deletes a path and nothing races it', async () => {
      // A path the baseline already shows as deleted (a tombstone, no
      // mtime of its own) is measured through its directory's mtime
      // instead; a real delay settles that directory well before this
      // run starts, clearing even the coarse-clock tolerance.
      rmSync(join(root, 'b'));
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const startedAtMs = Date.now();
      const start = await capture();
      expect(
        tracker.diff(start, await capture(), { startedAtMs }),
      ).toEqual({ source: 'git', paths: [], filesChanged: 0, linesChanged: 0 });
    });
  });
});
