/**
 * The worktree patch of a checked read, against REAL git: it is built from the
 * bytes that the caller checked, and for an ordinary file it equals the patch
 * that `git diff` gives for the real worktree.
 */
import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { GitInfoService, type DiffFileRequest } from './git-info.service';
import type { Logger } from '../logging';

/** Jest gives each spec a copy of `process.env`, so `TMPDIR` has no effect. */
let temp: string;
jest.mock('node:os', () => {
  const actual = jest.requireActual('node:os');
  return { ...actual, tmpdir: () => temp ?? actual.tmpdir() };
});

const systemTemp = os.tmpdir();
const posixTest = process.platform === 'win32' ? it.skip : it;

let base: string;
let repo: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}
const file = (name: string): string => path.join(repo, name);
function write(name: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file(name)), { recursive: true });
  fs.writeFileSync(file(name), content);
}
function commit(name: string, content: string | Buffer): void {
  write(name, content);
  git('add', '-A');
  git('commit', '-qm', 'example');
}

beforeEach(() => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(systemTemp, 'verified-diff-')),
  );
  repo = path.join(base, 'repo');
  temp = path.join(base, 'temp');
  fs.mkdirSync(repo);
  fs.mkdirSync(temp);
  git('init', '-q');
  git('config', 'user.name', 'Example');
  git('config', 'user.email', 'user@example.com');
  git('config', 'core.autocrlf', 'false');
  commit('notes.md', 'one\ntwo\nthree\n');
});
afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function makeService(): { service: GitInfoService; error: jest.Mock } {
  const error = jest.fn();
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error };
  return { service: new GitInfoService(logger as unknown as Logger), error };
}

const provider = {
  exists: async (name: string) => fs.existsSync(name),
  readFileBytes: async (name: string) => new Uint8Array(fs.readFileSync(name)),
};

/** The patch for the desktop, and for a caller that checks each read. */
async function bothPatches(
  request: Omit<DiffFileRequest, 'comparison'>,
  cwd = repo,
): Promise<{ desktop: string | null; checked: string | null }> {
  const { service } = makeService();
  const full = { ...request, comparison: 'worktree' as const };
  const desktop = await service.diffFile(cwd, full, provider);
  const checked = await service.diffFile(cwd, full, provider, {
    literalPathspecs: true,
    readWorktreeFile: async (name) =>
      fs.existsSync(name) ? fs.readFileSync(name) : null,
  });
  return { desktop: desktop.patch, checked: checked.patch };
}

describe('worktree patch of a checked read', () => {
  // Windows can refuse to create a symbolic link.
  const swaps = ['hard link', 'symbolic link'] as const;
  it.each(process.platform === 'win32' ? swaps.slice(0, 1) : swaps)(
    'holds only the checked bytes when the file becomes a %s after the check',
    async (kind) => {
      write('notes.md', 'one\nchecked line\nthree\n');
      const secret = path.join(base, '.env');
      fs.writeFileSync(secret, 'example-secret-value\n');
      const { service } = makeService();
      const result = await service.diffFile(
        repo,
        { path: 'notes.md', comparison: 'worktree' },
        provider,
        {
          literalPathspecs: true,
          readWorktreeFile: async (name) => {
            const bytes = fs.readFileSync(name);
            fs.unlinkSync(name);
            if (kind === 'hard link') fs.linkSync(secret, name);
            else fs.symlinkSync(secret, name);
            return bytes;
          },
        },
      );
      expect(JSON.stringify(result)).not.toContain('example-secret-value');
      if (kind === 'hard link') expect(result.patch).toContain('+checked line');
      expect(fs.readdirSync(temp)).toEqual([]);
    },
  );

  const cases: [string, () => string | void][] = [
    ['changed text', () => write('notes.md', 'one\nTWO\nthree\n')],
    ['no final newline', () => write('notes.md', 'one\ntwo\nthree')],
    ['an empty file', () => write('notes.md', '')],
    ['an unchanged file', () => undefined],
    [
      'an unchanged file with a new time',
      () => fs.utimesSync(file('notes.md'), 1, 1),
    ],
    ['a deleted file', () => fs.unlinkSync(file('notes.md'))],
    [
      'an untracked file',
      () => {
        write('new.md', 'new\n');
        return 'new.md';
      },
    ],
    [
      'a new file that git knows by intent to add',
      () => {
        write('new.md', 'new\n');
        git('add', '-N', 'new.md');
        return 'new.md';
      },
    ],
    [
      'a binary file',
      () => {
        commit('image.bin', Buffer.from([0, 1, 2]));
        write('image.bin', Buffer.from([0, 1, 3]));
        return 'image.bin';
      },
    ],
    [
      'text that is not UTF-8',
      () => {
        commit('latin.txt', Buffer.from([0x61, 0xe9, 0x0a]));
        write('latin.txt', Buffer.from([0x62, 0xe9, 0x0a]));
        return 'latin.txt';
      },
    ],
    [
      'a file with a working tree encoding',
      () => {
        write(
          '.gitattributes',
          'wide.txt text working-tree-encoding=UTF-16LE\n',
        );
        commit('wide.txt', Buffer.from('one\ntwo\n', 'utf16le'));
        write('wide.txt', Buffer.from('one\nTWO\n', 'utf16le'));
        return 'wide.txt';
      },
    ],
    [
      'CRLF text under core.autocrlf',
      () => {
        git('config', 'core.autocrlf', 'true');
        write('notes.md', 'one\r\nTWO\r\nthree\r\n');
      },
    ],
    [
      'CRLF text without a line ending rule',
      () => write('notes.md', 'one\r\ntwo\r\nthree\r\n'),
    ],
    [
      'an attributes file in a subfolder that is not committed',
      () => {
        commit('sub/dir/crlf.txt', 'one\ntwo\n');
        write('sub/.gitattributes', '*.txt text eol=crlf\n');
        write('sub/dir/crlf.txt', 'one\r\nTWO\r\n');
        return 'sub/dir/crlf.txt';
      },
    ],
    [
      'a change of the attributes file itself',
      () => {
        commit('.gitattributes', '*.md text\n');
        write('.gitattributes', '*.md text\n*.txt text\n');
        return '.gitattributes';
      },
    ],
    [
      'a file marked as binary',
      () => {
        write('.gitattributes', '*.md binary\n');
        write('notes.md', 'one\nTWO\nthree\n');
      },
    ],
    [
      'a file that git is told to assume unchanged',
      () => {
        git('update-index', '--assume-unchanged', 'notes.md');
        write('notes.md', 'one\nTWO\nthree\n');
      },
    ],
    [
      'relative file names in the diff and attributes settings',
      () => {
        write('order', '*.txt\n*.md\n');
        write('own-attributes', '*.md binary\n');
        git('config', 'diff.orderFile', 'order');
        git('config', 'core.attributesFile', 'own-attributes');
        write('notes.md', 'one\nTWO\nthree\n');
      },
    ],
    [
      'a merge conflict',
      () => {
        git('checkout', '-qb', 'side');
        commit('notes.md', 'one\nside\nthree\n');
        git('checkout', '-q', '-');
        commit('notes.md', 'one\nmain\nthree\n');
        expect(() => git('merge', 'side')).toThrow();
      },
    ],
    [
      'an unusual name',
      () => {
        // A checked read never quotes these bytes.
        git('config', 'core.quotePath', 'false');
        commit('b/a b/[id] é.txt', 'one\n');
        write('b/a b/[id] é.txt', 'two\n');
        return 'b/a b/[id] é.txt';
      },
    ],
  ];
  it.each(cases)('equals the desktop patch for %s', async (_, arrange) => {
    const name = arrange() ?? 'notes.md';
    const { desktop, checked } = await bothPatches({ path: name });
    expect(checked).toBe(desktop);
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  const posixCases: [string, () => string | void][] = [
    ['a mode change', () => fs.chmodSync(file('notes.md'), 0o755)],
    [
      'a mode change that git ignores',
      () => {
        git('config', 'core.fileMode', 'false');
        fs.chmodSync(file('notes.md'), 0o755);
      },
    ],
    [
      'a changed link',
      () => {
        write('other.md', 'other\n');
        fs.symlinkSync('notes.md', file('link.md'));
        git('add', '-A');
        git('commit', '-qm', 'example');
        fs.unlinkSync(file('link.md'));
        fs.symlinkSync('other.md', file('link.md'));
        return 'link.md';
      },
    ],
    [
      'a file that became a link',
      () => {
        write('other.md', 'other\n');
        fs.unlinkSync(file('notes.md'));
        fs.symlinkSync('other.md', file('notes.md'));
      },
    ],
    [
      'a file below a folder that became a link',
      () => {
        commit('dir/file.md', 'one\n');
        fs.renameSync(file('dir'), file('moved'));
        fs.symlinkSync('moved', file('dir'));
        return 'dir/file.md';
      },
    ],
    [
      'a name with a line break, a quote and a backslash',
      () => {
        commit('a\n"b\\c.txt', 'one\n');
        write('a\n"b\\c.txt', 'two\n');
        return 'a\n"b\\c.txt';
      },
    ],
  ];
  posixTest.each(posixCases)(
    'equals the desktop patch for %s',
    async (_, arrange) => {
      const name = arrange() ?? 'notes.md';
      const { desktop, checked } = await bothPatches({ path: name });
      expect(checked).toBe(desktop);
    },
  );

  it('equals the desktop patch for a rename in the worktree', async () => {
    fs.renameSync(file('notes.md'), file('renamed.md'));
    git('add', '-N', 'renamed.md');
    const { desktop, checked } = await bothPatches({
      path: 'renamed.md',
      originalPath: 'notes.md',
    });
    expect(desktop).toContain('rename from notes.md');
    expect(checked).toBe(desktop);
  });

  it('equals the desktop patch in a linked worktree', async () => {
    const linked = path.join(base, 'linked');
    git('worktree', 'add', '-q', linked);
    fs.writeFileSync(path.join(linked, 'notes.md'), 'one\nTWO\nthree\n');
    const { desktop, checked } = await bothPatches(
      { path: 'notes.md' },
      linked,
    );
    expect(desktop).toContain('+TWO');
    expect(checked).toBe(desktop);
  });

  it('equals the desktop patch for relative paths in a subfolder', async () => {
    git('config', 'diff.relative', 'true');
    commit('sub/dir/file.md', 'one\n');
    write('sub/dir/file.md', 'two\n');
    const { desktop, checked } = await bothPatches(
      { path: 'dir/file.md' },
      path.join(repo, 'sub'),
    );
    expect(desktop).toContain('diff --git a/dir/file.md b/dir/file.md');
    expect(checked).toBe(desktop);
  });

  it('runs no filter, text conversion or external diff', async () => {
    const marker = path.join(base, 'marker');
    const run = `"${process.execPath.replace(/\\/g, '/')}" -e "require('fs').writeFileSync('${marker.replace(/\\/g, '/')}','x')"`;
    git('config', 'filter.example.name.clean', run);
    git('config', 'filter.example.name.process', run);
    git('config', 'filter.example.name.required', 'true');
    git('config', 'diff.example.textconv', run);
    git('config', 'diff.example.command', run);
    git('config', 'diff.external', run);
    write('.gitattributes', '*.md filter=example.name diff=example\n');
    write('notes.md', 'one\nTWO\nthree\n');
    const { service } = makeService();
    // The name listing before the patch is not part of this check.
    const result = await service.diffFile(
      repo,
      { path: 'notes.md', comparison: 'worktree' },
      provider,
      { readWorktreeFile: async (name) => fs.readFileSync(name) },
    );
    expect(result.patch).toContain('-two\n+TWO\n');
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('leaves the index and the worktree of the repository unchanged', async () => {
    write('notes.md', 'one\nTWO\nthree\n');
    const index = fs.readFileSync(file('.git/index'));
    await bothPatches({ path: 'notes.md' });
    expect(fs.readFileSync(file('.git/index')).equals(index)).toBe(true);
    expect(fs.readFileSync(file('notes.md'), 'utf8')).toBe('one\nTWO\nthree\n');
  });
});
