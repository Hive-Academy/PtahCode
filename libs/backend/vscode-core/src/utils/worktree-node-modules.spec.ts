import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  addManagedWorktree,
  inspectWorktreeNodeModules,
  linkWorktreeNodeModules,
  removeManagedWorktree,
  unlinkWorktreeNodeModules,
} from './worktree-node-modules';
import { readPendingWorktreeCheckout } from './worktree-mutation';
import { isWorktreeBeingRemoved, knownWorktreeOwner, worktreeRemovalEpoch } from './worktree-registration';
import type { GitWriteRunner } from '../services/git/git-write-lock';

let root: string;
let child: string;
let source: string;
let leaf: string;
let suffix: string;

const run: GitWriteRunner = async () => ({
  exitCode: 0,
  stderr: '',
  stdout: `worktree ${root}\0branch refs/heads/main\0\0worktree ${child}\0branch refs/heads/child\0\0`,
});

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'ptah-deps-')));
  child = path.join(root, 'child');
  source = path.join(root, 'node_modules');
  leaf = path.join(child, 'node_modules');
  suffix = path.join(source, '.bin', 'sentinel');
  await fs.mkdir(child);
});

afterEach(async () => {
  const info = await fs.lstat(leaf).catch(() => undefined);
  if (info?.isSymbolicLink()) {
    if (process.platform === 'win32') await fs.rmdir(leaf);
    else await fs.unlink(leaf);
  } else if (info?.isDirectory()) {
    await fs.rmdir(leaf);
  }
  await fs.unlink(suffix).catch(() => undefined);
  await fs.rmdir(path.dirname(suffix)).catch(() => undefined);
  await fs.rmdir(source).catch(() => undefined);
  await fs.rmdir(child);
  await fs.rmdir(path.join(root, 'ptah-worktree.lock')).catch(() => undefined);
  await fs.rmdir(root);
});

it('links to the primary checkout from a sibling and removes only the managed leaf', async () => {
  await fs.mkdir(path.dirname(suffix), { recursive: true });
  await fs.writeFile(suffix, 'protected');
  await expect(linkWorktreeNodeModules(child, child, run)).resolves.toEqual({
    status: 'linked',
    linkPath: leaf,
  });
  await expect(
    linkWorktreeNodeModules(child, child, run),
  ).resolves.toMatchObject({ status: 'linked' });
  await expect(
    inspectWorktreeNodeModules(root, child, run),
  ).resolves.toMatchObject({ status: 'linked' });
  await expect(
    unlinkWorktreeNodeModules(root, child, run),
  ).resolves.toMatchObject({ status: 'removed' });
  await expect(
    unlinkWorktreeNodeModules(root, child, run),
  ).resolves.toMatchObject({ status: 'absent' });
  await expect(fs.readFile(suffix, 'utf8')).resolves.toBe('protected');
});

it('reports missing dependencies without creating a dangling link', async () => {
  await expect(
    linkWorktreeNodeModules(root, child, run),
  ).resolves.toMatchObject({ status: 'source-absent' });
  await expect(fs.lstat(leaf)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('recognizes a Windows 8.3 path for a registered long-name worktree', async () => {
  const shortPath = path.join(path.dirname(root), 'PTAH-D~1', 'child');
  const nativeFs = jest.requireActual<typeof fs>('node:fs/promises');
  const realpath = nativeFs.realpath;
  const lstat = nativeFs.lstat;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!platform) throw new Error('Expected an own process.platform property');
  const expand = (value: Parameters<typeof fs.realpath>[0]) => {
    if (value === shortPath) return child;
    if (value === path.dirname(shortPath)) return root;
    return value;
  };
  const resolve = jest.spyOn(nativeFs, 'realpath').mockImplementation(
    (value) => realpath(expand(value)),
  );
  const stat = jest.spyOn(nativeFs, 'lstat').mockImplementation(
    (value) => lstat(expand(value)),
  );
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  try {
    await expect(inspectWorktreeNodeModules(root, shortPath, run)).resolves.toEqual({
      status: 'absent',
      linkPath: leaf,
    });
  } finally {
    resolve.mockRestore();
    stat.mockRestore();
    Object.defineProperty(process, 'platform', platform);
  }
});

it('refuses a real directory and the primary checkout', async () => {
  await fs.mkdir(leaf);
  await expect(linkWorktreeNodeModules(root, child, run)).rejects.toThrow(
    /expected a managed link/,
  );
  await expect(unlinkWorktreeNodeModules(root, child, run)).rejects.toThrow(
    /expected a managed link/,
  );
  await expect(unlinkWorktreeNodeModules(root, root, run)).rejects.toThrow(
    /secondary worktree/,
  );
  expect((await fs.lstat(leaf)).isDirectory()).toBe(true);
});

it.each(['wrong', 'dangling'])('preserves a %s link', async (kind) => {
  const target = kind === 'wrong' ? root : source;
  await fs.symlink(
    target,
    leaf,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await expect(linkWorktreeNodeModules(root, child, run)).rejects.toThrow();
  await expect(unlinkWorktreeNodeModules(root, child, run)).rejects.toThrow();
  expect((await fs.lstat(leaf)).isSymbolicLink()).toBe(true);
});

it('leaves the managed dependency link intact when the checkout is dirty', async () => {
  await fs.mkdir(path.dirname(suffix), { recursive: true });
  await fs.writeFile(suffix, 'protected');
  await linkWorktreeNodeModules(root, child, run);
  const dirty = jest.fn<ReturnType<GitWriteRunner>, Parameters<GitWriteRunner>>(async (args, cwd, options) => {
    if (args[0] === 'rev-parse')
      return { stdout: root, stderr: '', exitCode: 0 };
    if (args[0] === 'status') {
      expect(cwd).toBe(child);
      expect((await fs.lstat(leaf)).isSymbolicLink()).toBe(true);
      return { stdout: '?? node_modules\0 M tracked.ts\0', stderr: '', exitCode: 0 };
    }
    return run(args, cwd, options);
  });
  await expect(
    removeManagedWorktree(root, child, false, dirty),
  ).rejects.toThrow(/contains modified or untracked files/);
  expect(dirty.mock.calls.some(([args]) => args[1] === 'remove')).toBe(false);
  expect((await fs.lstat(leaf)).isSymbolicLink()).toBe(true);
  await expect(fs.readFile(suffix, 'utf8')).resolves.toBe('protected');
});

it('allows unforced removal when only the verified dependency link is untracked', async () => {
  const before = worktreeRemovalEpoch();
  await fs.mkdir(source);
  await linkWorktreeNodeModules(root, child, run);
  const clean: GitWriteRunner = async (args, cwd, options) => {
    if (args[0] === 'rev-parse') return { stdout: root, stderr: '', exitCode: 0 };
    if (args[0] === 'status') return { stdout: '?? node_modules\0', stderr: '', exitCode: 0 };
    if (args[1] === 'remove') {
      expect(isWorktreeBeingRemoved(child)).toBe(true);
      expect(worktreeRemovalEpoch()).toBeGreaterThan(before);
      await expect(fs.lstat(leaf)).rejects.toMatchObject({ code: 'ENOENT' });
      return { stdout: '', stderr: '', exitCode: 0 };
    }
    return run(args, cwd, options);
  };
  await expect(removeManagedWorktree(root, child, false, clean))
    .resolves.toMatchObject({ status: 'removed' });
  expect(isWorktreeBeingRemoved(child)).toBe(false);
  expect(worktreeRemovalEpoch()).toBe(before + 2);
  expect(knownWorktreeOwner(child)).toBe(root);
});

it.each([
  { remotes: 'origin', preferred: '', selected: 'origin' },
  { remotes: 'origin\nupstream', preferred: 'upstream', selected: 'upstream' },
  { remotes: 'origin\nupstream', preferred: '', selected: '' },
])('resolves a remote-only branch with remotes $remotes and preference $preferred', async ({
  remotes, preferred, selected,
}) => {
  const target = path.join(root, 'topic');
  const sha = 'a'.repeat(40);
  const ok = (stdout: string) => ({ stdout, stderr: '', exitCode: 0 });
  const miss = { stdout: '', stderr: '', exitCode: 1 };
  const remoteRunner = jest.fn<ReturnType<GitWriteRunner>, Parameters<GitWriteRunner>>(async (args) => {
    if (args[1] === '--git-common-dir') return ok(root);
    if (args[0] === 'remote') return ok(remotes);
    if (args[1] === '--get-all') {
      const remote = args[2] === 'remote.origin.fetch' ? 'origin' : 'upstream';
      return ok(`+refs/heads/*:refs/tracking/${remote}/*`);
    }
    if (args[1] === '--get') return preferred ? ok(preferred) : miss;
    if (args[1] === '--verify') {
      return args[3]?.startsWith('refs/tracking/') ? ok(sha) : miss;
    }
    if (args[1] === 'add') {
      expect(args).toEqual([
        'worktree', 'add', '--track', '-b', 'topic', '--end-of-options', target,
        `refs/tracking/${selected}/topic`,
      ]);
      await expect(readPendingWorktreeCheckout(root, target))
        .resolves.toMatchObject({ baseSha: sha, branch: 'topic' });
      return { ...miss, stderr: 'stop after recording checkout' };
    }
    return run(args, root);
  });
  await expect(addManagedWorktree(root, target, 'topic', false, remoteRunner))
    .rejects.toThrow(selected ? 'stop after recording checkout' : 'Multiple remotes track branch');
  expect(remoteRunner.mock.calls.some(([args]) => args[1] === 'add'))
    .toBe(Boolean(selected));
});

it.each([
  { label: 'default HEAD', startPoint: undefined, verified: 'HEAD' },
  { label: 'explicit start point', startPoint: 'b'.repeat(40), verified: 'b'.repeat(40) },
])('creates a new branch from the $label', async ({ startPoint, verified }) => {
  const target = path.join(root, 'hygiene');
  const sha = startPoint ?? 'c'.repeat(40);
  const ok = (stdout: string) => ({ stdout, stderr: '', exitCode: 0 });
  const verifiedRefs: string[] = [];
  const branchRunner = jest.fn<ReturnType<GitWriteRunner>, Parameters<GitWriteRunner>>(async (args) => {
    if (args[1] === '--git-common-dir') return ok(root);
    if (args[1] === '--verify') {
      verifiedRefs.push(args[3]);
      return ok(sha);
    }
    if (args[1] === 'add') {
      expect(args).toEqual([
        'worktree', 'add', '-b', 'chore/x', '--end-of-options', target, sha,
      ]);
      await expect(readPendingWorktreeCheckout(root, target))
        .resolves.toMatchObject({ baseSha: sha, branch: 'chore/x' });
      return { stdout: '', stderr: 'stop after recording checkout', exitCode: 1 };
    }
    return run(args, root);
  });
  await expect(
    startPoint === undefined
      ? addManagedWorktree(root, target, 'chore/x', true, branchRunner)
      : addManagedWorktree(root, target, 'chore/x', true, branchRunner, { startPoint }),
  ).rejects.toThrow('stop after recording checkout');
  expect(verifiedRefs).toEqual([verified]);
});
