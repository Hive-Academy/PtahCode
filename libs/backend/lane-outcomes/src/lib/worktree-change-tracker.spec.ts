import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorktreeChangeTracker } from './worktree-change-tracker';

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
    write('a', 'dirty');
    write('new', 'initial');
    const start = await capture();
    write('a', 'changed');
    write('new', 'changed');
    expect(tracker.diff(start, await capture())).toMatchObject({ paths: ['a', 'new'], linesChanged: 4 });
    write('a', 'dirty');
    write('new', 'initial');
    expect(tracker.diff(start, await capture())).toEqual({
      source: 'git', paths: [], filesChanged: 0, linesChanged: 0,
    });
  });

  it('keeps both rename paths, deletion tombstones and clean committed edits', async () => {
    const start = await capture();
    renameSync(join(root, 'a'), join(root, 'renamed'));
    rmSync(join(root, 'b'));
    write('fresh', 'one\ntwo');
    git('add', '-A');
    git('commit', '-qm', 'edits');
    const end = await capture();
    expect(end?.files.get('b')?.hash).toBeNull();
    expect(tracker.diff(start, end)).toEqual({
      paths: ['a', 'b', 'fresh', 'renamed'], source: 'git', filesChanged: 4, linesChanged: 3,
    });
    expect(tracker.diff(start, await tracker.snapshot(root, await tracker.head(root))).paths).toBeNull();
  });

  it('reads unusual names from a subdirectory and counts untracked text', async () => {
    mkdirSync(join(root, 'sub'));
    const start = await tracker.snapshot(join(root, 'sub'), base);
    const name = process.platform === 'win32' ? 'sub/a file' : 'sub/-a\tfile\n[1]';
    write(name, 'two\nlines');
    write('a', 'updated\n');
    expect(tracker.diff(start, await capture())).toEqual({
      source: 'git', paths: ['a', name], filesChanged: 2, linesChanged: 4,
    });
  });

  it('never attributes a failed capture', async () => {
    expect(tracker.diff(await capture(), await tracker.snapshot(root, '0'.repeat(40)))).toEqual({
      source: null, paths: null, filesChanged: null, linesChanged: null,
    });
  });
});
