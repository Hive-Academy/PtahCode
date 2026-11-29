import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  inspectWorktreeNodeModules,
  linkWorktreeNodeModules,
  removeManagedWorktree,
  unlinkWorktreeNodeModules,
} from './worktree-node-modules';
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

it('unlinks before a dirty removal refusal and leaves the dependency target intact', async () => {
  await fs.mkdir(path.dirname(suffix), { recursive: true });
  await fs.writeFile(suffix, 'protected');
  await linkWorktreeNodeModules(root, child, run);
  const dirty: GitWriteRunner = async (args, cwd, options) => {
    if (args[0] === 'rev-parse')
      return { stdout: root, stderr: '', exitCode: 0 };
    if (args[1] === 'remove') {
      await expect(fs.lstat(leaf)).rejects.toMatchObject({ code: 'ENOENT' });
      return {
        stdout: '',
        stderr: 'contains modified or untracked files',
        exitCode: 1,
      };
    }
    return run(args, cwd, options);
  };
  await expect(
    removeManagedWorktree(root, child, false, dirty),
  ).rejects.toThrow(/Unlinked .* then Git removal failed: contains modified/);
  await expect(fs.readFile(suffix, 'utf8')).resolves.toBe('protected');
});
