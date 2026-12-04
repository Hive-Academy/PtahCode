import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { TaskCleanupAdapter, type GitRunner } from './task-cleanup.adapter';

jest.mock('vscode', () => jest.requireActual('../../../../../__mocks__/vscode'), { virtual: true });

let root: string;
let tree: string;
let dependencies: string;
let link: string;
let list: string;
const branch = 'feat/task';
const mainEntry = () => `worktree ${root}\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/main\n`;

function fixture(status = '', merged = true, untracked = '') {
  const calls: string[][] = [];
  let removed = false;
  const run: GitRunner = async args => {
    calls.push([...args]);
    switch (args[0]) {
      case 'worktree': {
        if (args[1] === 'list') {
          const output = removed ? mainEntry() : list;
          return { stdout: args.includes('-z') ? output.replace(/\n/g, '\0') : output, exitCode: 0 };
        }
        removed = true;
        return { stdout: '', exitCode: 0 };
      }
      case 'rev-parse': return { stdout: '.git\n', exitCode: 0 };
      case 'symbolic-ref': return { stdout: 'main\n', exitCode: 0 };
      case 'status': return { stdout: status, exitCode: 0 };
      case 'ls-files': return { stdout: args.includes('--others') ? untracked : '', exitCode: 0 };
      case 'merge-base': return { stdout: '', exitCode: merged ? 0 : 1 };
      case 'show-ref': return { stdout: '', exitCode: 0 };
      default: return { stdout: '', exitCode: 0 };
    }
  };
  return { adapter: new TaskCleanupAdapter({ error: jest.fn() }, run), calls };
}

describe('TaskCleanupAdapter', () => {
  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'ptah-cleanup-')));
    tree = path.join(root, '.claude-worktrees', 'task');
    dependencies = path.join(root, 'node_modules');
    link = path.join(tree, 'node_modules');
    list = `${mainEntry()}\nworktree ${tree}\nHEAD ${'b'.repeat(40)}\nbranch refs/heads/${branch}\n\n`;
    await fs.mkdir(tree, { recursive: true });
    await fs.mkdir(path.join(root, '.git'));
    await fs.mkdir(path.join(dependencies, '.bin'), { recursive: true });
    await fs.writeFile(path.join(dependencies, '.bin', 'sentinel'), 'preserve me');
  });

  afterEach(async () => {
    const leaf = await fs.lstat(link).catch(() => undefined);
    if (leaf?.isSymbolicLink() && process.platform !== 'win32') await fs.unlink(link);
    else if (leaf) await fs.rmdir(link);
    await fs.rmdir(tree).catch((error: unknown) => {
      if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) throw error;
    });
    await fs.rmdir(path.dirname(tree));
    await fs.rmdir(path.join(root, '.git', 'ptah-worktree.lock')).catch((error: unknown) => {
      if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) throw error;
    });
    await fs.rmdir(path.join(root, '.git'));
    await fs.unlink(path.join(dependencies, '.bin', 'sentinel'));
    await fs.rmdir(path.join(dependencies, '.bin'));
    await fs.rmdir(dependencies);
    await fs.rmdir(root);
  });

  async function linkDependencies(): Promise<void> {
    await fs.symlink(dependencies, link, process.platform === 'win32' ? 'junction' : 'dir');
  }

  it('inspects a registered clean merged task worktree', async () => {
    const { adapter } = fixture();
    expect(await adapter.inspectTaskWorktree(root, tree, branch)).toEqual({ kind: 'ok', value: { canonicalPath: tree, branch, clean: true, branchMergedIntoMain: true } });
  });

  it('refuses outside paths and dirty or unmerged removal', async () => {
    const { adapter, calls } = fixture('?? new-file\n', false);
    expect((await adapter.inspectTaskWorktree(root, path.resolve('outside'), branch)).kind).toBe('refused');
    expect((await adapter.removeWorktree(root, tree)).kind).toBe('refused');
    expect(calls.some(args => args[0] === 'worktree' && args[1] === 'remove')).toBe(false);
  });

  it('uses only non-force removal and deletion vectors', async () => {
    const { adapter, calls } = fixture();
    expect((await adapter.removeWorktree(root, tree)).kind).toBe('ok');
    expect((await adapter.deleteBranch(root, branch)).kind).toBe('ok');
    expect(calls).toContainEqual(['worktree', 'remove', '--', tree]);
    expect(calls).toContainEqual(['branch', '-d', '--', branch]);
    expect(calls.some(args => args.includes('--force') || args.includes('-D'))).toBe(false);
  });

  it('treats an unknown merge ref as a refusal', async () => {
    const run: GitRunner = async args => {
      if (args[0] === 'worktree') return { stdout: args.includes('-z') ? list.replace(/\n/g, '\0') : list, exitCode: 0 };
      if (args[0] === 'symbolic-ref') return { stdout: 'main\n', exitCode: 0 };
      if (args[0] === 'merge-base') return { stdout: '', exitCode: 128 };
      return { stdout: '', exitCode: 0 };
    };
    expect((await new TaskCleanupAdapter({ error: jest.fn() }, run)
      .inspectTaskWorktree(root, tree, branch)).kind).toBe('refused');
  });

  it('recognizes a missing and unregistered worktree', async () => {
    await fs.rmdir(tree);
    const run: GitRunner = async () => ({ stdout: `worktree ${root}\nHEAD abc\nbranch refs/heads/main\n`, exitCode: 0 });
    expect(await new TaskCleanupAdapter({ error: jest.fn() }, run)
      .inspectTaskWorktree(root, tree, branch)).toEqual({ kind: 'already-removed', reason: 'already-removed' });
  });

  it.each([
    ['tracked changes', ' M tracked.txt\0', ''],
    ['untracked files', '', 'new-file\0'],
  ])('preserves the link and target when a linked worktree has %s', async (_case, status, untracked) => {
    await linkDependencies();
    const { adapter, calls } = fixture(status, true, untracked);
    await expect(adapter.removeWorktree(root, tree)).resolves.toMatchObject({ kind: 'refused' });
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    expect(calls).not.toContainEqual(['worktree', 'remove', '--', tree]);
    expect(await fs.readdir(path.join(dependencies, '.bin'))).toEqual(['sentinel']);
  });

  it('refuses a real dependency directory before Git removal', async () => {
    await fs.mkdir(link);
    const { adapter, calls } = fixture();
    await expect(adapter.removeWorktree(root, tree)).resolves.toMatchObject({ kind: 'refused' });
    expect((await fs.lstat(link)).isDirectory()).toBe(true);
    expect(calls).not.toContainEqual(['worktree', 'remove', '--', tree]);
  });

  it('unlinks under the lease, reports a Git refusal, and safely retries', async () => {
    await linkDependencies();
    let removals = 0;
    const run: GitRunner = async args => {
      if (args[0] === 'status') {
        expect(args.includes('--untracked-files=no')).toBe(removals === 0);
        return { stdout: '', exitCode: 0 };
      }
      if (args[0] === 'rev-parse') return { stdout: '.git\n', exitCode: 0 };
      if (args[0] === 'symbolic-ref') return { stdout: 'main\n', exitCode: 0 };
      if (args[1] === 'list') return { stdout: args.includes('-z') ? list.replace(/\n/g, '\0') : list, exitCode: 0 };
      if (args.includes('--others')) {
        expect(args).toContain('--exclude=/node_modules');
        expect(removals).toBe(0);
      }
      if (args[1] === 'remove') {
        await expect(fs.lstat(link)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await fs.readdir(path.join(root, '.git', 'ptah-worktree.lock'))).toHaveLength(1);
        expect(await fs.readdir(path.join(dependencies, '.bin'))).toEqual(['sentinel']);
        removals++;
        return { stdout: '', exitCode: removals === 1 ? 1 : 0 };
      }
      return { stdout: '', exitCode: 0 };
    };
    const adapter = new TaskCleanupAdapter({ error: jest.fn() }, run);
    await expect(adapter.removeWorktree(root, tree)).resolves.toMatchObject({
      kind: 'failed', reason: 'Dependency link removed, but Git worktree removal failed',
    });
    await expect(adapter.removeWorktree(root, tree)).resolves.toMatchObject({ kind: 'ok' });
    expect(removals).toBe(2);
    expect(await fs.readFile(path.join(dependencies, '.bin', 'sentinel'), 'utf8')).toBe('preserve me');
  });

});
