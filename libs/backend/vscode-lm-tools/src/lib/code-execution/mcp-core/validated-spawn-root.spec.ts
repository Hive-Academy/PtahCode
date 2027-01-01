import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { validatedSpawnRoot } from './validated-spawn-root';

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
};

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, {
    cwd,
    env: GIT_ENV,
    stdio: 'ignore',
    windowsHide: true,
  });
}

function initRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
}

describe('validatedSpawnRoot', () => {
  let tmp: string; // canonical temp root
  let repo: string;
  let linked: string; // linked worktree OUTSIDE the open folder
  let otherRepo: string;
  let outside: string;

  beforeAll(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vsr-')));
    repo = path.join(tmp, 'repo');
    linked = path.join(tmp, 'linked');
    otherRepo = path.join(tmp, 'other');
    outside = path.join(tmp, 'outside');
    initRepo(repo);
    fs.mkdirSync(path.join(repo, 'src'));
    git(repo, 'worktree', 'add', '-q', '-b', 'feature', linked);
    fs.mkdirSync(path.join(linked, 'pkg'));
    initRepo(otherRepo);
    fs.mkdirSync(outside);
  });

  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('accepts an open folder and a subdirectory, returning the real path', async () => {
    expect(await validatedSpawnRoot(repo, [repo])).toBe(repo);
    expect(await validatedSpawnRoot(path.join(repo, 'src'), [repo])).toBe(
      path.join(repo, 'src'),
    );
  });

  it('accepts a registered linked worktree of an open folder', async () => {
    expect(await validatedSpawnRoot(linked, [repo])).toBe(linked);
    expect(await validatedSpawnRoot(path.join(linked, 'pkg'), [repo])).toBe(
      path.join(linked, 'pkg'),
    );
  });

  it('accepts a child whose name starts with two dots', async () => {
    const preview = path.join(repo, '..preview');
    fs.mkdirSync(preview);
    expect(await validatedSpawnRoot(preview, [repo])).toBe(preview);
  });

  it('rejects a cancelled request before starting any probes', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(
      await validatedSpawnRoot(repo, [repo], controller.signal),
    ).toBeUndefined();
  });

  it('rejects directories that are neither in a folder nor a worktree', async () => {
    expect(await validatedSpawnRoot(outside, [repo])).toBeUndefined();
    expect(await validatedSpawnRoot(otherRepo, [repo])).toBeUndefined();
    expect(await validatedSpawnRoot(tmp, [repo])).toBeUndefined();
  });

  it('rejects relative, empty, missing and non-directory paths', async () => {
    expect(await validatedSpawnRoot('repo', [repo])).toBeUndefined();
    expect(await validatedSpawnRoot('', [repo])).toBeUndefined();
    expect(
      await validatedSpawnRoot(path.join(repo, 'nope'), [repo]),
    ).toBeUndefined();
    const file = path.join(repo, 'file.txt');
    fs.writeFileSync(file, 'x');
    expect(await validatedSpawnRoot(file, [repo])).toBeUndefined();
  });

  it('rejects UNC paths before any filesystem access', async () => {
    const realpath = jest.spyOn(fs.promises, 'realpath');
    try {
      expect(
        await validatedSpawnRoot('\\\\server\\share\\x', [repo]),
      ).toBeUndefined();
      expect(
        await validatedSpawnRoot('//server/share/x', [repo]),
      ).toBeUndefined();
      expect(realpath).not.toHaveBeenCalled();
    } finally {
      realpath.mockRestore();
    }
  });

  it('ignores relative and UNC open folders', async () => {
    expect(
      await validatedSpawnRoot(repo, ['repo', '//srv/share']),
    ).toBeUndefined();
  });

  it('fails closed with no open folders', async () => {
    expect(await validatedSpawnRoot(repo, [])).toBeUndefined();
  });

  const symlinkIt = process.platform === 'win32' ? it.skip : it;

  symlinkIt(
    'keeps distinct case-sensitive sibling directories separate',
    async () => {
      for (const name of ['Repo', 'Linked']) {
        const sibling = path.join(tmp, name);
        // Case-insensitive volumes already resolve this spelling to the original.
        if (fs.existsSync(sibling)) continue;
        fs.mkdirSync(sibling);
        expect(await validatedSpawnRoot(sibling, [repo])).toBeUndefined();
      }
    },
  );

  symlinkIt('rejects canonical names that readers would rewrite', async () => {
    for (const name of ['trailing ', 'literal\\backslash']) {
      const child = path.join(repo, name);
      fs.mkdirSync(child);
      expect(await validatedSpawnRoot(child, [repo])).toBeUndefined();
    }
  });

  symlinkIt('rejects a symlink inside a folder that escapes it', async () => {
    const link = path.join(repo, 'escape');
    fs.symlinkSync(outside, link, 'dir');
    expect(await validatedSpawnRoot(link, [repo])).toBeUndefined();
  });

  symlinkIt('resolves a symlinked cwd that stays inside a folder', async () => {
    const link = path.join(tmp, 'into-repo');
    fs.symlinkSync(path.join(repo, 'src'), link, 'dir');
    expect(await validatedSpawnRoot(link, [repo])).toBe(path.join(repo, 'src'));
  });

  symlinkIt('accepts an open folder given through a symlink', async () => {
    const link = path.join(tmp, 'repo-link');
    fs.symlinkSync(repo, link, 'dir');
    expect(await validatedSpawnRoot(path.join(repo, 'src'), [link])).toBe(
      path.join(repo, 'src'),
    );
  });

  it('rejects a worktree whose directory is gone (stale registration)', async () => {
    const gone = path.join(tmp, 'gone');
    git(repo, 'worktree', 'add', '-q', '-b', 'gone', gone);
    fs.rmSync(gone, { recursive: true, force: true });
    expect(await validatedSpawnRoot(gone, [repo])).toBeUndefined();
  });

  symlinkIt('rejects a worktree path replaced by a symlink', async () => {
    const swapped = path.join(tmp, 'swapped');
    git(repo, 'worktree', 'add', '-q', '-b', 'swapped', swapped);
    fs.rmSync(swapped, { recursive: true, force: true });
    fs.symlinkSync(outside, swapped, 'dir');
    expect(await validatedSpawnRoot(swapped, [repo])).toBeUndefined();
  });

  it('rejects a listed worktree pointing at a different repository', async () => {
    const forged = path.join(tmp, 'forged');
    git(repo, 'worktree', 'add', '-q', '-b', 'forged', forged);
    fs.writeFileSync(
      path.join(forged, '.git'),
      `gitdir: ${path.join(otherRepo, '.git')}\n`,
    );
    expect(await validatedSpawnRoot(forged, [repo])).toBeUndefined();
  });

  it('does not treat a worktree as valid when its open folder is a subdirectory', async () => {
    expect(
      await validatedSpawnRoot(linked, [path.join(repo, 'src')]),
    ).toBeUndefined();
  });
});
