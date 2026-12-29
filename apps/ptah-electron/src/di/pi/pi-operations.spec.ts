import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ProviderApprovalSink,
  ProviderSessionPermission,
} from '@ptah-extension/provider-session-contracts';
import { PiGate } from './pi-gate';
import { createPiNativeOperations } from './pi-operations';

// Windows needs extra rights for file links, but not for folder junctions.
const folderLink = process.platform === 'win32' ? 'junction' : 'dir';
const linkFiles = process.platform === 'win32' ? it.skip : it;

describe('Pi tool approval', () => {
  let root: string, outside: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'pi-root-')));
    outside = await realpath(await mkdtemp(join(tmpdir(), 'pi-out-')));
  });
  afterEach(async () => {
    await Promise.all(
      [root, outside].map((path) => rm(path, { recursive: true, force: true })),
    );
  });
  function fixture(mode: ProviderSessionPermission = 'ask', roots = [root]) {
    const request = jest
      .fn<
        ReturnType<ProviderApprovalSink['request']>,
        Parameters<ProviderApprovalSink['request']>
      >()
      .mockResolvedValue('accept');
    const life = new AbortController();
    const gate = new PiGate(
      () => ({
        mode,
        turnId: 't',
        sessionId: 'chat',
        threadId: 'thread',
        generation: 1,
        revision: 1,
        capability: 'privileged',
      }),
      life.signal,
      { request },
      () => 'valid',
    );
    const checkpoint = jest.fn();
    const ops = createPiNativeOperations(roots, checkpoint);
    let id = 0;
    return {
      checkpoint,
      request,
      life,
      call: (name: string, args: unknown) =>
        gate.call(String(++id), name, args, life.signal, ops),
    };
  }

  it.each(['ask', 'auto-edit', 'yolo'] as const)(
    'records the original at approval in %s mode',
    async (mode) => {
      const target = join(root, 'file');
      await writeFile(target, 'old');
      const f = fixture(mode);
      await f.call('write', { path: 'file', content: 'new' });
      expect(f.checkpoint).toHaveBeenCalledWith({
        tool: 'write',
        target,
        original: 'old',
        after: 'new',
      });
    },
  );

  it.each([
    '.git/config',
    'sub/.GIT/hooks/pre-commit',
    '.husky/pre-commit',
    '.vscode/tasks.json',
    '.claude/settings.json',
    'GIT~1/config',
    'VSCODE~1/tasks.json',
    '.v\u017fcode/tasks.json',
    '.g\u200cit/config',
    '.mcp.json',
    '.cursor/mcp.json',
    '.codex/config.toml',
    '.gemini/settings.json',
    '.devcontainer/devcontainer.json',
    'opencode.json',
    '.agents/skills/a/SKILL.md',
    '.zed/tasks.json',
    '.vs/tasks.vs.json',
    '.gitmodules',
    '.gitattributes',
    '.githooks/pre-commit',
    '.npmrc',
    'packages/a/.npmrc',
    '.claude.json',
    '.pi/settings.json',
    '.antigravity/settings.json',
    '.envrc',
    '.bashrc',
    '.zshenv',
    '.ptah/mcp-installed.json',
    'plain/HEAD',
    'plain/head.',
  ])('asks before a change to %s in auto-edit mode', async (path) => {
    const f = fixture('auto-edit');
    await f.call('write', { path, content: 'new' });
    expect(f.request).toHaveBeenCalledTimes(1);
    f.request.mockResolvedValueOnce('decline');
    await expect(f.call('write', { path, content: 'new' })).rejects.toThrow();
  });

  it('asks for each file below a Git folder with another name', async () => {
    await mkdir(join(root, 'store/hooks'), { recursive: true });
    const f = fixture('auto-edit');
    await f.call('write', { path: 'store/config', content: 'new' });
    expect(f.request).not.toHaveBeenCalled();
    await writeFile(join(root, 'store/HEAD'), 'ref: refs/heads/main');
    await f.call('write', { path: 'store/config', content: 'next' });
    await f.call('write', { path: 'store/hooks/a', content: 'new' });
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(f.request.mock.calls[0])).toContain(
      'Git can use this folder as a repository',
    );
  });

  it('does not ask for ordinary files with a similar name', async () => {
    await mkdir(join(root, 'src/HEAD'), { recursive: true });
    const f = fixture('auto-edit');
    for (const path of [
      'src/a.ts',
      'src/HEAD/a.ts',
      'src/agents/a.ts',
      'src/profile/a.ts',
      'src/pi/a.ts',
      'npmrc',
      '.pipeline/a.yml',
      '.gitignore',
      '.ptah/specs/a.md',
    ])
      await f.call('write', { path, content: 'new' });
    expect(f.request).not.toHaveBeenCalled();
  });

  it('asks when a protected folder links to a plain folder', async () => {
    await mkdir(join(root, 'plain'));
    await symlink(join(root, 'plain'), join(root, '.vscode'), folderLink);
    const f = fixture('auto-edit');
    await f.call('write', { path: '.vscode/tasks.json', content: 'new' });
    expect(f.request).toHaveBeenCalledTimes(1);
  });

  it('does not ask for names that only look like Git folders', async () => {
    const f = fixture('auto-edit');
    for (const path of ['.gitignore', '.github/a.yml', 'my.git/a', 'git/a'])
      await f.call('write', { path, content: 'new' });
    expect(f.request).not.toHaveBeenCalled();
  });

  it('does not checkpoint a write blocked by plan mode', async () => {
    const f = fixture('plan');
    await expect(
      f.call('write', { path: 'file', content: 'new' }),
    ).rejects.toThrow();
    expect(f.checkpoint).not.toHaveBeenCalled();
  });

  it('does not write checkpoint markers for shell commands', async () => {
    const f = fixture();
    await f.call('bash', { command: 'pwd' });
    expect(f.checkpoint).not.toHaveBeenCalled();
  });

  it('shows the exact change and command, and changes nothing itself', async () => {
    const target = join(root, 'file');
    await writeFile(target, 'zero\none\ntwo');
    const f = fixture();
    await expect(
      f.call('edit', {
        path: 'file',
        edits: [
          { oldText: 'two', newText: '2' },
          { oldText: 'zero', newText: '0' },
        ],
      }),
    ).resolves.toEqual({ path: target });
    expect(f.request.mock.calls[0][0].input).toMatchObject({
      target,
      diff: { before: 'zero\none\ntwo', after: '0\none\n2' },
    });
    await expect(f.call('bash', { command: 'pwd' })).resolves.toEqual({
      cwd: root,
      timeout: 120,
    });
    expect(f.request.mock.calls[1][0].input).toMatchObject({
      command: 'pwd',
      cwd: root,
      timeout: 120,
    });
    await expect(f.call('read', { path: 'file' })).resolves.toEqual({
      path: target,
    });
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(await readFile(target, 'utf8')).toBe('zero\none\ntwo');
  });

  it('refuses a denied, stopped or malformed call', async () => {
    const f = fixture();
    f.request.mockResolvedValue('decline');
    await expect(
      f.call('write', { path: 'x', content: 'x' }),
    ).rejects.toThrow();
    await expect(f.call('bash', { command: 'pwd' })).rejects.toThrow();
    await expect(f.call('bash', { command: 'pwd', env: {} })).rejects.toThrow();
    f.life.abort();
    await expect(f.call('bash', { command: 'pwd' })).rejects.toThrow();
    expect(f.request).toHaveBeenCalledTimes(2);
  });

  it.each(['missing', 'aa'])(
    'requires a unique match for %s including overlaps',
    async (oldText) => {
      await writeFile(join(root, 'file'), 'aaa');
      const f = fixture();
      await expect(
        f.call('edit', { path: 'file', edits: [{ oldText, newText: 'x' }] }),
      ).rejects.toThrow();
      expect(f.request).not.toHaveBeenCalled();
    },
  );

  it('refuses paths and folder links that leave the workspace', async () => {
    await writeFile(join(outside, 'file'), 'safe');
    await symlink(outside, join(root, 'link'), folderLink);
    const f = fixture();
    for (const path of [
      join(outside, 'file'),
      join('..', 'x'),
      join('link', 'file'),
      join('link', 'new', 'file'),
    ])
      await expect(f.call('write', { path, content: 'bad' })).rejects.toThrow();
    await expect(
      f.call('read', { path: join('link', 'file') }),
    ).rejects.toThrow();
    expect(f.request).not.toHaveBeenCalled();
  });

  it('refuses a network path before it touches the file system', async () => {
    const f = fixture();
    const lstat = jest.spyOn(jest.requireActual('node:fs'), 'lstatSync');
    try {
      for (const path of ['//host/share/file', '//host/share/../../x'])
        await expect(f.call('read', { path })).rejects.toThrow();
      expect(lstat).not.toHaveBeenCalled();
    } finally {
      lstat.mockRestore();
    }
    expect(f.request).not.toHaveBeenCalled();
  });

  linkFiles('refuses broken and outside file links', async () => {
    await writeFile(join(outside, 'file'), 'safe');
    await symlink(join(outside, 'file'), join(root, 'file'));
    await symlink(join(outside, 'absent'), join(root, 'broken'));
    const f = fixture();
    for (const path of ['file', 'broken'])
      await expect(f.call('write', { path, content: 'bad' })).rejects.toThrow();
    expect(f.request).not.toHaveBeenCalled();
  });

  it('refuses a file or folder that changed while the card was open', async () => {
    await writeFile(join(root, 'x'), 'first');
    await mkdir(join(root, 'sub'));
    const f = fixture();
    f.request.mockImplementationOnce(async () => {
      await writeFile(join(root, 'x'), 'second version');
      return 'accept';
    });
    await expect(
      f.call('write', { path: 'x', content: 'bad' }),
    ).rejects.toThrow();
    f.request.mockImplementationOnce(async () => {
      await rename(join(root, 'sub'), join(root, 'old'));
      await symlink(outside, join(root, 'sub'), folderLink);
      return 'accept';
    });
    await expect(
      f.call('write', { path: join('sub', 'x'), content: 'bad' }),
    ).rejects.toThrow();
    expect(await readdir(outside)).toEqual([]);
  });

  it('refuses folders, missing files and content over 1 MiB', async () => {
    await mkdir(join(root, 'folder'));
    await writeFile(join(root, 'large'), Buffer.alloc(1024 * 1024 + 1));
    const f = fixture();
    for (const path of ['folder', 'missing', 'large', '.'])
      await expect(f.call('read', { path })).rejects.toThrow();
    await expect(
      f.call('write', { path: 'new', content: 'x'.repeat(1024 * 1024) }),
    ).rejects.toThrow();
    expect(f.request).not.toHaveBeenCalled();
  });

  it('refuses a path that Pi would change to another file name', async () => {
    await writeFile(join(root, 'June report'), 'other');
    await writeFile(join(root, 'June\u00a0report'), 'shown');
    const f = fixture();
    for (const tool of ['read', 'write'])
      await expect(
        f.call(tool, {
          path: 'June\u00a0report',
          ...(tool === 'write' ? { content: 'x' } : {}),
        }),
      ).rejects.toThrow('special space');
    expect(f.request).not.toHaveBeenCalled();
  });

  it.each([
    ['one\r\ntwo\r\n', 'one\ntwo'],
    ['\uFEFFone\ntwo\n', 'one\r\ntwo'],
  ])('previews edits with the line rules of Pi', async (content, oldText) => {
    await writeFile(join(root, 'file'), content);
    const f = fixture();
    await f.call('edit', {
      path: 'file',
      edits: [{ oldText, newText: 'a\r\nb' }],
    });
    expect(f.request.mock.calls[0][0].input).toMatchObject({
      diff: { before: 'one\ntwo\n', after: 'a\nb\n' },
    });
  });

  it('accepts new folders and a second workspace folder', async () => {
    const f = fixture('auto-edit', [root, outside]);
    await expect(
      f.call('write', { path: join('a', 'b', 'c'), content: 'x' }),
    ).resolves.toEqual({ path: join(root, 'a', 'b', 'c') });
    await expect(
      f.call('write', { path: join(outside, 'second'), content: 'x' }),
    ).resolves.toEqual({ path: join(outside, 'second') });
  });
});
