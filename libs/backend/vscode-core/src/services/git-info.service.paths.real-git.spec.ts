/**
 * GitInfoService path handling against REAL git (TASK_2026_576 RC4,
 * Requirements 1.5 and 1.6).
 *
 * `git status --porcelain=v2` without `-z` C-quotes any path with a byte
 * outside printable ASCII, a `"` or a `\` (under the default
 * `core.quotepath=true`), and the old parser then trimmed what was left. The
 * quoted name matched no numstat key and no file on disk, so stage, unstage
 * and discard failed on it. Every name below goes through the whole loop:
 * status, numstat, diffFile, stage, unstage, discard.
 *
 * Every repository is created under the OS temp directory and deleted
 * afterwards; `core.quotepath` is left at git's default on purpose.
 *
 * Source-under-test:
 *   libs/backend/vscode-core/src/services/git-info.service.ts
 */

import 'reflect-metadata';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import { GitInfoService } from './git-info.service';
import type { WorktreeFileReader } from './git-info.service';
import type { Logger } from '../logging';

const GIT_ENV = { ...process.env, LC_ALL: 'C', LANG: 'C' };

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: GIT_ENV,
  });
}

const createdRepos: string[] = [];

function makeRepo(): string {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-paths-')),
  );
  createdRepos.push(dir);
  git(dir, 'init', '-q', '-b', 'main', '.');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Ptah Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  git(dir, 'config', 'core.autocrlf', 'false');
  return dir;
}

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

const fileReader: WorktreeFileReader = {
  async readFileBytes(filePath: string): Promise<Uint8Array> {
    return fsp.readFile(filePath);
  },
  async exists(filePath: string): Promise<boolean> {
    try {
      await fsp.access(filePath);
      return true;
    } catch {
      return false;
    }
  },
};

/**
 * The names under test. NTFS forbids `"` and treats `\` as a separator, and
 * Win32 strips a trailing space, so those three run on POSIX only.
 */
const NAMES: string[] = [
  'café.txt',
  '研究.txt',
  'ملف.txt',
  ' leading space.txt',
  ...(process.platform === 'win32'
    ? []
    : ['a"b.txt', 'a\\b.txt', 'trailing space.txt ']),
];

describe('GitInfoService paths (real git)', () => {
  jest.setTimeout(120_000);

  let service: GitInfoService;

  it.each(['stageFiles', 'unstageFiles'] as const)(
    '%s rejects an unmatched workspace-relative path with an authorizer',
    async (method) => {
      const repo = makeRepo();
      const folder = path.join(repo, 'folder');
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, 'x'), 'base');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'base');
      const authorize = jest.fn(async () => undefined);
      expect(await service[method](folder, ['folder/x'], authorize)).toEqual({
        success: false,
        error: 'A requested path has no file that Git can change.',
      });
      expect(
        await service[method](folder, ['x', 'missing'], authorize),
      ).toEqual({
        success: false,
        error: 'A requested path has no file that Git can change.',
      });
      for (const name of ['.', 'x']) {
        expect(await service[method](folder, [name], authorize)).toEqual({
          success: true,
        });
      }
      fs.unlinkSync(path.join(folder, 'x'));
      expect(await service[method](folder, ['x'], authorize)).toEqual({
        success: true,
      });
    },
  );

  it.each(['worktree', 'index', 'rename', 'hidden'] as const)(
    'a forced switch asks for each locally changed file first (%s)',
    async (change) => {
      const repo = makeRepo();
      const folder = path.join(repo, 'folder');
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, 'same'), 'base');
      fs.writeFileSync(path.join(repo, 'protected'), 'base');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'base');
      git(repo, 'branch', 'other');
      // The result must cover the repository, also with this configuration.
      git(repo, 'config', 'diff.relative', 'true');
      if (change === 'rename') git(repo, 'mv', 'protected', 'moved');
      else fs.writeFileSync(path.join(repo, 'protected'), 'local');
      if (change === 'index') {
        git(repo, 'add', 'protected');
        fs.writeFileSync(path.join(repo, 'protected'), 'base');
      }
      if (change === 'hidden')
        git(repo, 'update-index', '--assume-unchanged', 'protected');
      const before = git(repo, 'status', '--porcelain');
      const refuse = jest.fn(async () => {
        throw new Error('refused');
      });

      expect(
        await service.checkout(folder, 'other', false, true, {
          authorizeDiscard: refuse,
        }),
      ).toMatchObject({ success: false, error: 'refused' });
      expect(refuse).toHaveBeenCalledWith(
        change === 'rename' ? ['../moved', '../protected'] : ['../protected'],
        [],
      );
      expect(git(repo, 'branch', '--show-current').trim()).toBe('main');
      expect(git(repo, 'status', '--porcelain')).toBe(before);

      expect(
        await service.checkout(folder, 'other', false, true, {
          authorizeDiscard: async () => undefined,
        }),
      ).toMatchObject({ success: true });
      expect(git(repo, 'status', '--porcelain')).toBe('');
    },
  );

  it('an authorized forced switch keeps edits inside a submodule', async () => {
    const library = makeRepo();
    fs.writeFileSync(path.join(library, 'protected'), 'base');
    git(library, 'add', '.');
    git(library, 'commit', '-qm', 'first');
    const repo = makeRepo();
    git(
      repo,
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'add',
      '-q',
      library,
      'sub',
    );
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'branch', 'other');
    git(repo, 'config', 'submodule.recurse', 'true');
    const inner = path.join(repo, 'sub', 'protected');
    fs.writeFileSync(inner, 'local');
    const authorize = jest.fn(async () => undefined);

    expect(
      await service.checkout(repo, 'other', false, true, {
        authorizeDiscard: authorize,
      }),
    ).toMatchObject({ success: true });
    expect(authorize).toHaveBeenLastCalledWith([], []);
    expect(fs.readFileSync(inner, 'utf8')).toBe('local');

    const sub = path.join(repo, 'sub');
    git(sub, 'config', 'user.email', 'test@example.com');
    git(sub, 'config', 'user.name', 'Ptah Test');
    git(sub, 'config', 'commit.gpgsign', 'false');
    git(sub, 'commit', '-qam', 'second');
    git(repo, 'add', 'sub');
    await service.checkout(repo, 'main', false, true, {
      authorizeDiscard: authorize,
    });
    expect(authorize).toHaveBeenLastCalledWith(['sub'], ['sub']);

    git(repo, 'submodule', '--quiet', 'deinit', '-f', 'sub');
    fs.rmdirSync(sub);
    fs.writeFileSync(sub, 'local file in place of the submodule');
    const refused = await service.checkout(repo, 'other', false, true, {
      authorizeDiscard: async (files) => {
        throw new Error(files.join());
      },
    });
    expect(refused).toMatchObject({ success: false, error: 'sub' });
    expect(fs.statSync(sub).isFile()).toBe(true);
  });

  it.each(['stageFiles', 'unstageFiles'] as const)(
    '%s gives one answer for present and missing files that the caller may not know',
    async (method) => {
      const repo = makeRepo();
      const outside = path.join(makeRepo(), 'host');
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'secret'), 'host file');
      fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored\nlink\n');
      fs.writeFileSync(path.join(repo, 'protected'), 'tracked');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'base');
      fs.writeFileSync(path.join(repo, 'ignored'), 'local');
      fs.symlinkSync(outside, path.join(repo, 'link'), 'junction');
      const authorize = jest.fn(async (files: readonly string[]) => {
        if (files.includes('protected')) throw new Error('refused');
      });
      for (const name of [
        'missing',
        'ignored',
        'protected',
        'link/secret',
        'link/missing',
      ]) {
        const result = await service[method](repo, [name], authorize);
        expect({ name, result }).toEqual({
          name,
          result: {
            success: false,
            error: 'A requested path has no file that Git can change.',
          },
        });
      }
    },
  );

  it('staging already staged files and deletions succeeds with an authorizer', async () => {
    const repo = makeRepo();
    fs.writeFileSync(path.join(repo, 'x'), 'base');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    const authorize = jest.fn(async () => undefined);
    fs.writeFileSync(path.join(repo, 'x'), 'changed');
    git(repo, 'add', '.');
    expect(await service.stageFiles(repo, ['x'], authorize)).toEqual({
      success: true,
    });
    fs.unlinkSync(path.join(repo, 'x'));
    git(repo, 'add', '.');
    expect(await service.stageFiles(repo, ['x'], authorize)).toEqual({
      success: true,
    });
    expect(await service.unstageFiles(repo, ['x'], authorize)).toEqual({
      success: true,
    });
  });

  beforeAll(() => {
    const version = execFileSync('git', ['--version'], { encoding: 'utf8' });
    expect(version).toMatch(/^git version/);
  });

  beforeEach(() => {
    service = new GitInfoService(makeLogger());
  });

  afterAll(() => {
    for (const dir of createdRepos.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  function repoWithModified(name: string): string {
    const repo = makeRepo();
    fs.writeFileSync(path.join(repo, name), 'one\n');
    git(repo, 'add', '--', name);
    git(repo, 'commit', '-qm', 'init');
    fs.writeFileSync(path.join(repo, name), 'one\ntwo\n');
    return repo;
  }

  it.each(['stage', 'unstage', 'discard'] as const)(
    'authorizes actual files for subfolder %s and limits the write to requested paths',
    async (operation) => {
      const repo = makeRepo();
      const folder = path.join(repo, 'folder');
      fs.mkdirSync(folder);
      for (const file of ['folder/selected.txt', 'folder/other.txt']) {
        fs.writeFileSync(path.join(repo, file), 'before');
      }
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'initial');
      for (const file of ['folder/selected.txt', 'folder/other.txt']) {
        fs.writeFileSync(path.join(repo, file), 'after');
      }
      if (operation === 'unstage') git(repo, 'add', '.');
      const authorize = jest.fn(async (files: readonly string[]) => {
        expect(files).toEqual(['selected.txt']);
      });
      const result =
        operation === 'stage'
          ? await service.stageFiles(folder, ['selected.txt'], authorize)
          : operation === 'unstage'
            ? await service.unstageFiles(folder, ['selected.txt'], authorize)
            : await service.discardChanges(folder, ['selected.txt'], {
                authorizePaths: authorize,
              });
      expect(result.success).toBe(true);
      expect(authorize).toHaveBeenCalledTimes(1);
      expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe(
        operation === 'stage'
          ? 'folder/selected.txt'
          : operation === 'unstage'
            ? 'folder/other.txt'
            : '',
      );
      expect(fs.readFileSync(path.join(folder, 'other.txt'), 'utf8')).toBe(
        'after',
      );
      expect(fs.readFileSync(path.join(folder, 'selected.txt'), 'utf8')).toBe(
        operation === 'discard' ? 'before' : 'after',
      );
    },
  );

  const denyProtected = async (paths: readonly string[]) => {
    if (paths.some((file) => file.split('/').includes('.env')))
      throw new Error('Remote file refused');
  };

  it.each(['stage', 'unstage', 'discard'] as const)(
    'checks expanded remote %s paths before any write',
    async (operation) => {
      const repo = repoWithModified('.env');
      fs.writeFileSync(path.join(repo, 'safe.txt'), 'safe');
      if (operation === 'unstage') git(repo, 'add', '.');
      const before = git(repo, 'diff', '--cached');
      const result =
        operation === 'stage'
          ? await service.stageFiles(repo, ['.'], denyProtected)
          : operation === 'unstage'
            ? await service.unstageFiles(repo, ['.'], denyProtected)
            : await service.discardChanges(repo, ['.'], {
                authorizePaths: denyProtected,
              });
      expect(result.success).toBe(false);
      expect(git(repo, 'diff', '--cached')).toBe(before);
      expect(fs.readFileSync(path.join(repo, '.env'), 'utf8')).toBe(
        'one\ntwo\n',
      );
      expect(fs.existsSync(path.join(repo, 'safe.txt'))).toBe(true);
    },
  );

  it.each(['stage', 'unstage', 'discard'] as const)(
    'checks the hidden source of a rename for remote %s',
    async (operation) => {
      const repo = repoWithModified('.env');
      git(repo, 'mv', '.env', 'safe.txt');
      const before = git(repo, 'diff', '--cached');
      const result =
        operation === 'stage'
          ? await service.stageFiles(repo, ['safe.txt'], denyProtected)
          : operation === 'unstage'
            ? await service.unstageFiles(repo, ['safe.txt'], denyProtected)
            : await service.discardChanges(repo, ['safe.txt'], {
                authorizePaths: denyProtected,
              });
      expect(result.success).toBe(false);
      expect(git(repo, 'diff', '--cached')).toBe(before);
      expect(fs.existsSync(path.join(repo, 'safe.txt'))).toBe(true);
    },
  );

  it('ignores an unchanged protected file when a folder is staged', async () => {
    const repo = repoWithModified('.env');
    git(repo, 'commit', '-qam', 'settled');
    fs.writeFileSync(path.join(repo, 'safe.txt'), 'safe');
    const result = await service.stageFiles(repo, ['.'], denyProtected);
    expect(result.success).toBe(true);
    expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe(
      'safe.txt',
    );
  });

  it.each([
    ['true', 'new.txt'],
    ['true', 'old.txt'],
    ['false', 'new.txt'],
    ['false', 'old.txt'],
    ['copies', 'new.txt'],
    ['copies', 'old.txt'],
  ])(
    'unstages both sides of a rename with status.renames=%s when only %s is selected',
    async (renames, selected) => {
      const repo = repoWithModified('old.txt');
      git(repo, 'config', 'status.renames', renames);
      git(repo, 'mv', 'old.txt', 'new.txt');
      const result = await service.unstageFiles(
        repo,
        [selected],
        denyProtected,
      );
      expect(result.success).toBe(true);
      expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
    },
  );

  it.each([
    ['a.txt', 'D\told.txt\nA\tb.txt\n'],
    ['b.txt', 'A\ta.txt\n'],
  ])(
    'keeps the pairs that Git reports for a copy next to a rename: %s',
    async (selected, stagedAfter) => {
      const repo = repoWithModified('old.txt');
      git(repo, 'commit', '-qam', 'settled');
      git(repo, 'config', 'status.renames', 'copies');
      git(repo, 'mv', 'old.txt', 'b.txt');
      fs.copyFileSync(path.join(repo, 'b.txt'), path.join(repo, 'a.txt'));
      git(repo, 'add', '.');
      expect(git(repo, 'status', '--porcelain')).toBe(
        'C  old.txt -> a.txt\nR  old.txt -> b.txt\n',
      );
      const result = await service.unstageFiles(
        repo,
        [selected],
        denyProtected,
      );
      expect(result.success).toBe(true);
      const staged = git(
        repo,
        'diff',
        '--cached',
        '--name-status',
        '--no-renames',
      );
      expect(staged.split('\n').sort()).toEqual(stagedAfter.split('\n').sort());
    },
  );

  it.each(['.env', 'app.txt'])(
    'does not unstage config/%s through the old name of a rename',
    async (below) => {
      const repo = repoWithModified('config');
      git(repo, 'commit', '-qam', 'settled');
      git(repo, 'mv', 'config', 'settings.txt');
      fs.mkdirSync(path.join(repo, 'config'));
      fs.writeFileSync(path.join(repo, 'config', below), 'only copy');
      git(repo, 'add', '.');
      fs.rmSync(path.join(repo, 'config'), { recursive: true });
      const before = git(repo, 'ls-files', '--stage');
      const result = await service.unstageFiles(
        repo,
        ['settings.txt'],
        denyProtected,
      );
      expect(result.success).toBe(false);
      expect(git(repo, 'ls-files', '--stage')).toBe(before);
    },
  );

  it('does not drop a staged file that took the name of the old folder', async () => {
    const repo = makeRepo();
    fs.mkdirSync(path.join(repo, 'config'));
    fs.writeFileSync(path.join(repo, 'config', 'item'), 'one\ntwo\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');
    git(repo, 'mv', 'config/item', 'settings.txt');
    fs.rmSync(path.join(repo, 'config'), { recursive: true, force: true });
    fs.writeFileSync(path.join(repo, 'config'), 'only copy');
    git(repo, 'add', '.');
    fs.rmSync(path.join(repo, 'config'));
    const before = git(repo, 'ls-files', '--stage');
    for (const selected of ['settings.txt', 'config/item']) {
      expect(
        await service.unstageFiles(repo, [selected], denyProtected),
      ).toMatchObject({ success: false });
      expect(git(repo, 'ls-files', '--stage')).toBe(before);
    }
  });

  it('refuses a rename whose old name is the open folder', async () => {
    const repo = repoWithModified('config');
    git(repo, 'commit', '-qam', 'settled');
    git(repo, 'mv', 'config', 'moved');
    fs.mkdirSync(path.join(repo, 'config', 'sub'), { recursive: true });
    git(repo, 'mv', 'moved', 'config/sub/app');
    const before = git(repo, 'ls-files', '--stage');
    for (const [folder, selected] of [
      ['config', 'sub/app'],
      ['config/sub', 'app'],
    ]) {
      expect(
        await service.unstageFiles(
          path.join(repo, folder),
          [selected],
          denyProtected,
        ),
      ).toMatchObject({ success: false });
      expect(git(repo, 'ls-files', '--stage')).toBe(before);
    }
  });

  // Only Linux keeps a file name that is not valid UTF-8.
  (process.platform === 'linux' ? it : it.skip)(
    'refuses a rename whose old name is not valid UTF-8',
    async () => {
      const repo = makeRepo();
      const odd = Buffer.concat([
        Buffer.from(repo + path.sep),
        Buffer.from([0xff]),
      ]);
      fs.writeFileSync(odd, 'one\ntwo\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'init');
      fs.renameSync(odd, path.join(repo, 'settings.txt'));
      git(repo, 'add', '.');
      const before = git(repo, 'ls-files', '--stage');
      expect(
        await service.unstageFiles(repo, ['settings.txt'], denyProtected),
      ).toMatchObject({ success: false });
      expect(git(repo, 'ls-files', '--stage')).toBe(before);
    },
  );

  it('unstages a new file in a folder that replaced a deleted file', async () => {
    const repo = repoWithModified('config');
    git(repo, 'commit', '-qam', 'settled');
    git(repo, 'rm', '-q', 'config');
    fs.mkdirSync(path.join(repo, 'config'));
    fs.writeFileSync(path.join(repo, 'config', 'app.txt'), 'something else');
    git(repo, 'add', '.');
    expect(
      await service.unstageFiles(repo, ['config/app.txt'], denyProtected),
    ).toMatchObject({ success: true });
    expect(git(repo, 'diff', '--cached', '--name-status')).toBe('D\tconfig\n');
  });

  it('refuses a protected rename that a copy hides, not the source of the copy', async () => {
    const repo = makeRepo();
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}\n`).join('');
    fs.writeFileSync(path.join(repo, 'template.txt'), lines);
    fs.writeFileSync(path.join(repo, '.env'), `${lines}extra\n`);
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');
    git(repo, 'config', 'status.renames', 'copies');
    git(repo, 'mv', '.env', 'safe.txt');
    fs.writeFileSync(path.join(repo, 'safe.txt'), lines);
    fs.appendFileSync(path.join(repo, 'template.txt'), 'changed\n');
    git(repo, 'add', '.');
    const before = git(repo, 'status', '--porcelain');
    expect(before).toContain('C  template.txt -> safe.txt');
    const result = await service.unstageFiles(
      repo,
      ['safe.txt'],
      denyProtected,
    );
    expect(result.success).toBe(false);
    expect(git(repo, 'status', '--porcelain')).toBe(before);

    expect(
      await service.unstageFiles(repo, ['template.txt'], denyProtected),
    ).toMatchObject({ success: true });
    expect(git(repo, 'diff', '--cached', '--name-status', '--no-renames')).toBe(
      'D\t.env\nA\tsafe.txt\n',
    );
  });

  it.each([
    ['source.txt', 'copy.txt'],
    ['copy.txt', 'source.txt'],
  ])('unstages only %s of a staged copy', async (selected, kept) => {
    const repo = makeRepo();
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    fs.writeFileSync(path.join(repo, 'source.txt'), lines);
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');
    git(repo, 'config', 'status.renames', 'copies');
    fs.writeFileSync(path.join(repo, 'copy.txt'), lines);
    fs.writeFileSync(path.join(repo, 'source.txt'), `${lines}\nmore`);
    git(repo, 'add', '.');
    expect(git(repo, 'status', '--porcelain')).toContain(
      'C  source.txt -> copy.txt',
    );
    const result = await service.unstageFiles(repo, [selected], denyProtected);
    expect(result.success).toBe(true);
    expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe(kept);
  });

  it('stages and unstages both sides of an edited staged rename', async () => {
    const repo = repoWithModified('old.txt');
    git(repo, 'commit', '-qam', 'settled');
    git(repo, 'mv', 'old.txt', 'new.txt');
    fs.appendFileSync(path.join(repo, 'new.txt'), 'three\n');
    const both = ['old.txt', 'new.txt'];
    expect(await service.stageFiles(repo, ['.'], denyProtected)).toMatchObject({
      success: true,
    });
    expect(git(repo, 'diff', '--name-only')).toBe('');
    expect(await service.unstageFiles(repo, both, denyProtected)).toMatchObject(
      { success: true },
    );
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('stages a folder that has a staged deletion', async () => {
    const repo = repoWithModified('old.txt');
    fs.writeFileSync(path.join(repo, 'keep.txt'), 'keep');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'settled');
    git(repo, 'rm', '-q', 'old.txt');
    fs.writeFileSync(path.join(repo, 'keep.txt'), 'changed');
    expect(await service.stageFiles(repo, ['.'], denyProtected)).toMatchObject({
      success: true,
    });
    expect(git(repo, 'status', '--porcelain')).toBe(
      'M  keep.txt\nD  old.txt\n',
    );
  });

  it.each(['desktop', 'remote'] as const)(
    'discards only the named file when its name is also a pattern: %s',
    async (caller) => {
      const repo = repoWithModified('page[id].txt');
      fs.writeFileSync(path.join(repo, 'pagei.txt'), 'other');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'settled');
      fs.writeFileSync(path.join(repo, 'page[id].txt'), 'edit');
      fs.writeFileSync(path.join(repo, 'pagei.txt'), 'keep this edit');
      const result = await service.discardChanges(
        repo,
        ['page[id].txt'],
        caller === 'remote' ? { authorizePaths: denyProtected } : {},
      );
      expect(result.success).toBe(true);
      expect(git(repo, 'status', '--porcelain').trim()).toBe('M pagei.txt');
      expect(fs.readFileSync(path.join(repo, 'pagei.txt'), 'utf8')).toBe(
        'keep this edit',
      );
    },
  );

  it.each(['café.txt', 'page[id].txt'])(
    'applies a hunk of %s with the options of the preview',
    async (name) => {
      const repo = repoWithModified(name);
      const options = {
        literalPathspecs: true,
        acceptPath: () => true,
        readWorktreeFile: (file: string) => fsp.readFile(file),
      };
      const preview = await service.diffFile(
        repo,
        { path: name, comparison: 'worktree' },
        fileReader,
        options,
      );
      if (!preview.snapshotToken) throw new Error('Missing diff snapshot');
      const result = await service.applyHunks(
        repo,
        {
          path: name,
          comparison: 'worktree',
          operation: 'stage',
          hunkIndices: [0],
          snapshotToken: preview.snapshotToken,
        },
        {
          ...fileReader,
          writeFileBytes: (file, bytes) => fsp.writeFile(file, bytes),
        },
        denyProtected,
        options,
      );
      expect(result).toMatchObject({ success: true });
      expect(git(repo, 'diff', '--name-only')).toBe('');
    },
  );

  it('reports the staged hunk even when the final read fails', async () => {
    const name = 'file.txt';
    const repo = repoWithModified(name);
    const options = {
      literalPathspecs: true,
      acceptPath: () => true,
      readWorktreeFile: async (file: string) => {
        if (git(repo, 'diff', '--cached', '--name-only').trim() === name)
          throw new Error('Cannot read file.txt');
        return fsp.readFile(file);
      },
    };
    const request = { path: name, comparison: 'worktree' } as const;
    const preview = await service.diffFile(repo, request, fileReader, options);
    const result = await service.applyHunks(
      repo,
      {
        ...request,
        operation: 'stage',
        hunkIndices: [0],
        snapshotToken: preview.snapshotToken ?? '',
      },
      {
        ...fileReader,
        writeFileBytes: (file, bytes) => fsp.writeFile(file, bytes),
      },
      denyProtected,
      options,
    );
    expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe(name);
    expect(result).toEqual({
      success: true,
      message: 'Changes applied. Refresh the diff before continuing.',
    });
  });

  it('refuses a hunk when the name only matches another file as a pattern', async () => {
    const repo = repoWithModified('pagei.txt');
    const options = {
      literalPathspecs: true,
      acceptPath: () => true,
      readWorktreeFile: async (file: string) =>
        fs.existsSync(file) ? fsp.readFile(file) : null,
    };
    const loose = await service.diffFile(
      repo,
      { path: 'page[i].txt', comparison: 'worktree' },
      fileReader,
    );
    const result = await service.applyHunks(
      repo,
      {
        path: 'page[i].txt',
        comparison: 'worktree',
        operation: 'stage',
        hunkIndices: [0],
        snapshotToken: loose.snapshotToken ?? 'none',
      },
      {
        ...fileReader,
        writeFileBytes: (file, bytes) => fsp.writeFile(file, bytes),
      },
      denyProtected,
      options,
    );
    expect(result.success).toBe(false);
    expect(git(repo, 'diff', '--cached')).toBe('');
  });

  it('runs path authorization inside the write lock', async () => {
    const repo = repoWithModified('safe.txt');
    const order: string[] = [];
    let release!: () => void;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const first = service.stageFiles(repo, ['safe.txt'], async () => {
      order.push('authorize');
      entered();
      await paused;
      order.push('release');
    });
    await started;
    const second = service.unstageFiles(repo, ['safe.txt'], async () => {
      order.push('next');
    });
    release();
    expect((await first).success).toBe(true);
    expect((await second).success).toBe(true);
    expect(order).toEqual(['authorize', 'release', 'next']);
  });

  it('refuses a valid remote hunk before staging a protected file', async () => {
    const repo = repoWithModified('.env');
    const diff = await service.diffFile(
      repo,
      { path: '.env', comparison: 'worktree' },
      fileReader,
    );
    expect(diff.hunks).toHaveLength(1);
    if (!diff.snapshotToken) throw new Error('Missing diff snapshot');
    const authorize = jest.fn(denyProtected);
    const result = await service.applyHunks(
      repo,
      {
        path: '.env',
        comparison: 'worktree',
        operation: 'stage',
        hunkIndices: [0],
        snapshotToken: diff.snapshotToken,
      },
      {
        ...fileReader,
        writeFileBytes: (file, bytes) => fsp.writeFile(file, bytes),
      },
      authorize,
    );
    expect(authorize).toHaveBeenCalledWith(expect.arrayContaining(['.env']));
    expect(result.success).toBe(false);
    expect(git(repo, 'diff', '--cached')).toBe('');
    expect(fs.readFileSync(path.join(repo, '.env'), 'utf8')).toBe('one\ntwo\n');
  });

  it.each(NAMES)(
    'status, numstat, diff, stage, unstage, discard: %j',
    async (name) => {
      const repo = repoWithModified(name);

      const before = await service.getGitInfo(repo);
      expect(before.statusUnavailable).toBeUndefined();
      expect(before.files).toEqual([
        {
          path: name,
          status: 'M',
          staged: false,
          additions: 1,
          deletions: 0,
          binary: false,
        },
      ]);

      const diff = await service.diffFile(
        repo,
        { path: name, comparison: 'worktree' },
        fileReader,
      );
      expect(diff.patch).not.toBeNull();
      expect(diff.hunks).toHaveLength(1);

      await expect(service.stageFiles(repo, [name])).resolves.toEqual({
        success: true,
      });
      const staged = await service.getGitInfo(repo);
      expect(staged.files).toEqual([
        expect.objectContaining({ path: name, staged: true, additions: 1 }),
      ]);

      await expect(service.unstageFiles(repo, [name])).resolves.toEqual({
        success: true,
      });
      const unstaged = await service.getGitInfo(repo);
      expect(unstaged.files).toEqual([
        expect.objectContaining({ path: name, staged: false }),
      ]);

      await expect(service.discardChanges(repo, [name])).resolves.toEqual({
        success: true,
      });
      expect(fs.readFileSync(path.join(repo, name), 'utf8')).toBe('one\n');
      expect((await service.getGitInfo(repo)).files).toEqual([]);
    },
  );

  it.each(NAMES)('discards an untracked file: %j', async (name) => {
    const repo = makeRepo();
    fs.writeFileSync(path.join(repo, 'keep.txt'), 'k\n');
    git(repo, 'add', 'keep.txt');
    git(repo, 'commit', '-qm', 'init');
    fs.writeFileSync(path.join(repo, name), 'new\n');

    const info = await service.getGitInfo(repo);
    expect(info.files).toEqual([
      expect.objectContaining({ path: name, status: '??', additions: 1 }),
    ]);

    await expect(service.discardChanges(repo, [name])).resolves.toEqual({
      success: true,
    });
    expect(fs.existsSync(path.join(repo, name))).toBe(false);
  });

  it('discards a staged rename named by its new path: old restored, new gone', async () => {
    const repo = makeRepo();
    fs.writeFileSync(path.join(repo, 'old name.txt'), 'hello\nworld\n');
    git(repo, 'add', '--', 'old name.txt');
    git(repo, 'commit', '-qm', 'init');
    git(repo, 'mv', 'old name.txt', 'new café.txt');
    fs.appendFileSync(path.join(repo, 'new café.txt'), 'extra\n');

    const info = await service.getGitInfo(repo);
    expect(info.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'new café.txt',
          status: 'R',
          staged: true,
          origPath: 'old name.txt',
        }),
      ]),
    );

    await expect(
      service.discardChanges(repo, ['new café.txt']),
    ).resolves.toEqual({ success: true });

    expect(fs.readFileSync(path.join(repo, 'old name.txt'), 'utf8')).toBe(
      'hello\nworld\n',
    );
    expect(fs.existsSync(path.join(repo, 'new café.txt'))).toBe(false);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('discard all (worktreeOnly) keeps a staged rename and drops only its worktree edit', async () => {
    const repo = makeRepo();
    fs.writeFileSync(path.join(repo, 'old name.txt'), 'hello\nworld\n');
    git(repo, 'add', '--', 'old name.txt');
    git(repo, 'commit', '-qm', 'init');
    git(repo, 'mv', 'old name.txt', 'new café.txt');
    fs.appendFileSync(path.join(repo, 'new café.txt'), 'extra\n');
    fs.writeFileSync(path.join(repo, 'scratch.txt'), 'tmp\n');

    await expect(
      service.discardChanges(repo, ['new café.txt', 'scratch.txt'], {
        worktreeOnly: true,
      }),
    ).resolves.toEqual({ success: true });

    expect(fs.readFileSync(path.join(repo, 'new café.txt'), 'utf8')).toBe(
      'hello\nworld\n',
    );
    expect(fs.existsSync(path.join(repo, 'old name.txt'))).toBe(false);
    expect(fs.existsSync(path.join(repo, 'scratch.txt'))).toBe(false);
    // The rename is still staged, with nothing left unstaged.
    const files = (await service.getGitInfo(repo)).files;
    expect(files).toEqual([
      expect.objectContaining({
        path: 'new café.txt',
        status: 'R',
        staged: true,
        origPath: 'old name.txt',
      }),
    ]);
  });

  it('discard all (worktreeOnly) skips a conflicted path and still discards the rest', async () => {
    const repo = makeRepo();
    fs.writeFileSync(path.join(repo, 'c.txt'), 'base\n');
    fs.writeFileSync(path.join(repo, 'e.txt'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');
    git(repo, 'checkout', '-qb', 'side');
    fs.writeFileSync(path.join(repo, 'c.txt'), 'side\n');
    git(repo, 'commit', '-qam', 'side');
    git(repo, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(repo, 'c.txt'), 'main\n');
    git(repo, 'commit', '-qam', 'main');
    try {
      git(repo, 'merge', '-q', 'side');
    } catch {
      // expected: the merge stops on the conflict
    }
    fs.writeFileSync(path.join(repo, 'e.txt'), 'edited\n');
    const conflicted = fs.readFileSync(path.join(repo, 'c.txt'), 'utf8');

    await expect(
      service.discardChanges(repo, ['c.txt', 'e.txt'], { worktreeOnly: true }),
    ).resolves.toEqual({ success: true });

    expect(fs.readFileSync(path.join(repo, 'e.txt'), 'utf8')).toBe('base\n');
    expect(fs.readFileSync(path.join(repo, 'c.txt'), 'utf8')).toBe(conflicted);
  });

  it('refuses a worktree read through a link that escapes the repository', async () => {
    const repo = makeRepo();
    fs.writeFileSync(path.join(repo, 'keep.txt'), 'k\n');
    git(repo, 'add', 'keep.txt');
    git(repo, 'commit', '-qm', 'init');
    const outside = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-outside-')),
    );
    createdRepos.push(outside);
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret\n');
    // A junction needs no privilege on Windows; elsewhere it is a symlink.
    fs.symlinkSync(outside, path.join(repo, 'link'), 'junction');

    const diff = await service.diffFile(
      repo,
      { path: 'link/secret.txt', comparison: 'worktree' },
      fileReader,
    );

    expect(diff.modified).toEqual(
      expect.objectContaining({ outcome: 'error', code: 'permission-denied' }),
    );
    expect(JSON.stringify(diff)).not.toContain('secret\\n');
  });

  it('fails a staged-rename discard, touching nothing, when the rename lookup read fails', async () => {
    const repo = makeRepo();
    fs.writeFileSync(path.join(repo, 'old.txt'), 'hello\n');
    git(repo, 'add', 'old.txt');
    git(repo, 'commit', '-qm', 'init');
    git(repo, 'mv', 'old.txt', 'new.txt');
    fs.appendFileSync(path.join(repo, 'new.txt'), 'extra\n');
    const statusBefore = git(repo, 'status', '--porcelain=v2');

    // Real git for every call except the unfiltered rename lookup, which
    // fails as it would behind another process's index.lock.
    const seam = service as unknown as {
      execGit: (args: string[], cwd: string, options?: unknown) => unknown;
    };
    const realExecGit = seam.execGit.bind(service);
    jest
      .spyOn(seam, 'execGit')
      .mockImplementation((args: string[], cwd: string, options?: unknown) =>
        args[0] === 'status' && args.includes('--untracked-files=no')
          ? Promise.resolve({
              stdout: '',
              stderr: `fatal: Unable to create '${repo}/.git/index.lock': File exists.\n`,
              exitCode: 128,
            })
          : realExecGit(args, cwd, options),
      );

    await expect(service.discardChanges(repo, ['new.txt'])).resolves.toEqual({
      success: false,
      code: 'LOCKED',
      error: 'Another git process is using this repository.',
    });

    expect(git(repo, 'status', '--porcelain=v2')).toBe(statusBefore);
    expect(fs.readFileSync(path.join(repo, 'new.txt'), 'utf8')).toBe(
      'hello\nextra\n',
    );
    expect(fs.existsSync(path.join(repo, 'old.txt'))).toBe(false);
  });

  it('never lists an ignored file, even when git reports it', async () => {
    const repo = makeRepo();
    fs.writeFileSync(path.join(repo, '.gitignore'), '*.log\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '-qm', 'init');
    fs.writeFileSync(path.join(repo, 'debug.log'), 'noise\n');

    // Ask git itself for the ignored record the parser keeps as `!`.
    const raw = git(repo, 'status', '--porcelain=v2', '-z', '--ignored');
    expect(raw).toContain('! debug.log\0');

    expect((await service.getGitInfo(repo)).files).toEqual([]);
    await expect(service.discardChanges(repo, ['debug.log'])).resolves.toEqual({
      success: true,
    });
    expect(fs.existsSync(path.join(repo, 'debug.log'))).toBe(true);
  });
});
