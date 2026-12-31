import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { isCredentialPath } from '../handlers/file-link-root-policy';
import { type GuardSource } from './rpc-caller-context';
import {
  checkRemoteOpenedFile,
  checkRemoteRoot,
  checkRemoteReadable,
  isCanonicalRepoRelativePath,
  isRemoteCaller,
  isRemoteRestrictedPath,
  isRemoteRestrictedRoot,
} from './remote-file-access-policy';

describe('remote file access policy', () => {
  it.each([
    '.g\u0131t/config',
    '.\u017f\u017fh/x',
    '.ENV',
    '.Git/config',
    '.SSH/x',
    '.git',
    'a\\.git\\config',
    '.env.',
    '.ENV  ',
    'file.md:stream',
    '%2e%65nv',
    '%invalid',
    '../notes.md',
    'a/../../notes.md',
    '/notes.md',
    'C:/notes.md',
    '',
    '.ptah/specs/a/data.json',
    '.ptah/other/x.md',
    'pkg/.ptah/specs/x.md',
    '.ptah/tmp/.env.md',
    '.ptah/specs/x/id_rsa.md',
    '.git-old/config',
    '.ptah/tmp/.ptah/x.md',
    'a/../.env',
  ])('refuses the listed relative path %s', (value) => {
    expect(isRemoteRestrictedPath(value)).toBe(true);
  });
  it.each([
    '.ptah/specs/a/report.md',
    '.ptah/analysis/chart.png',
    '.ptah/tmp/clip.mp4',
    '.gitignore',
    '.gitattributes',
    '.github/readme.md',
    '.git-blame-ignore-revs',
    'a/../notes.md',
    'notes.md',
  ])('allows the document path %s', (value) => {
    expect(isRemoteRestrictedPath(value)).toBe(false);
  });
  it.each(['linux', 'darwin', 'win32'] as const)(
    'preserves local matching on %s',
    (platform) => {
      for (const value of [
        '.git/config',
        '.git',
        '.ptah/other/file.md',
        'notes.kdbx',
        'secrets.json',
        'secrets.yaml',
        'secrets.yml',
        'secrets.toml',
        'secrets.env',
        'secrets.ini',
        'notes.jks',
        'notes.keystore',
        '.vault-token',
        '.terraformrc',
        '.htpasswd',
        '.yarnrc.yml',
      ]) {
        expect(isCredentialPath(value, platform)).toBe(false);
        expect(isRemoteRestrictedPath(value)).toBe(true);
      }
    },
  );
  it('uses remote rules for unknown sources', () => {
    expect(isRemoteCaller({ kind: 'unknown' } as unknown as GuardSource)).toBe(
      true,
    );
    expect(isRemoteCaller({ kind: 'desktop' })).toBe(false);
    expect(isRemoteCaller({ kind: 'internal' })).toBe(false);
    expect(
      isRemoteCaller({
        kind: 'remote',
        deviceId: 'device-a',
        clientId: 'client-a',
      }),
    ).toBe(true);
  });
  it('checks resolved paths and missing parents', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-policy-'));
    try {
      await fs.mkdir(path.join(root, '.git'));
      await fs.writeFile(path.join(root, '.git/config'), 'example-token-value');
      await fs.symlink(
        path.join(root, '.git/config'),
        path.join(root, 'notes.md'),
      );
      await fs.symlink(
        path.join(root, 'absent.md'),
        path.join(root, 'dangling.md'),
      );
      await fs.symlink(path.join(root, '.git'), path.join(root, 'alias'));
      for (const candidate of [
        '.git/config',
        '.git/missing',
        'notes.md',
        'dangling.md',
        'alias/missing.md',
      ]) {
        expect(
          await checkRemoteReadable(root, [candidate], undefined, [root]),
        ).toEqual({
          ok: false,
        });
      }
      expect(
        await checkRemoteReadable(root, ['new/folder/notes.md'], undefined, [
          root,
        ]),
      ).toEqual({
        ok: true,
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('refuses an existing hard-linked candidate file in checkRemoteReadable', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-link-'));
    try {
      await fs.writeFile(path.join(root, '.env'), 'example-token-value');
      await fs.writeFile(path.join(root, 'ordinary.md'), 'example-notes');
      await fs.mkdir(path.join(root, '.ptah', 'specs', 'TASK_2026_001'), {
        recursive: true,
      });
      const linkedDoc = path.join(
        root,
        '.ptah',
        'specs',
        'TASK_2026_001',
        'context.md',
      );
      try {
        await fs.link(path.join(root, '.env'), linkedDoc);
      } catch (error) {
        if (
          ['EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP'].includes(
            (error as NodeJS.ErrnoException).code ?? '',
          )
        )
          return;
        throw error;
      }
      expect(
        await checkRemoteReadable(
          root,
          ['.ptah/specs/TASK_2026_001/context.md'],
          undefined,
          [root],
        ),
      ).toEqual({ ok: false });
      expect(
        await checkRemoteReadable(root, ['ordinary.md'], undefined, [root]),
      ).toEqual({ ok: true });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('remote root policy', () => {
  it('checks derived roots as directories and accepts explicitly registered roots', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'root-policy-'));
    try {
      for (const dir of ['.git', '.aws', '.ptah/tmp', 'worktree'])
        await fs.mkdir(path.join(root, dir), { recursive: true });
      for (const dir of ['.git', '.aws', '.ptah/tmp']) {
        const link = path.join(root, 'linked-root');
        await fs.symlink(path.join(root, dir), link);
        expect(await checkRemoteRoot(link, [root])).toBe(false);
        expect(await checkRemoteRoot(link, [])).toBe(false);
        expect(await checkRemoteRoot(link, [link])).toBe(true);
        await fs.unlink(link);
      }
      expect(await checkRemoteRoot(path.join(root, 'worktree'), [root])).toBe(
        true,
      );
      expect(await checkRemoteRoot(path.join(root, 'absent'), [root])).toBe(
        false,
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('requires canonical repository-relative paths', () => {
    for (const invalid of [
      '',
      './notes.txt',
      '/notes.txt',
      'src/',
      'src/.',
      'src//a.ts',
      '.',
      '..',
      'a/../b',
    ]) {
      expect(isCanonicalRepoRelativePath(invalid, 'linux')).toBe(false);
    }
    for (const valid of [
      'src/a.ts',
      'notes.md',
      'café.txt',
      'app/[id]/page.tsx',
    ]) {
      expect(isCanonicalRepoRelativePath(valid, 'linux')).toBe(true);
    }
    expect(isCanonicalRepoRelativePath('.\\notes.txt', 'win32')).toBe(false);
    expect(isCanonicalRepoRelativePath('src\\.', 'win32')).toBe(false);
    expect(isCanonicalRepoRelativePath('src\\', 'win32')).toBe(false);
    expect(isCanonicalRepoRelativePath('src\\\\a.ts', 'win32')).toBe(false);
    expect(isCanonicalRepoRelativePath('src\\a.ts', 'win32')).toBe(true);
  });

  it('evaluates rules across derived root boundaries while preserving registered workspaces', async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'derived-root-policy-')),
    );
    try {
      const registered = path.join(base, 'registered-workspace');
      const configDir = path.join(base, 'target', '.config');
      const codexDir = path.join(base, 'target', '.codex');
      const ordinaryWt = path.join(base, 'ordinary-worktree');
      const configWorkspace = path.join(base, '.config', 'my-workspace');

      await fs.mkdir(registered, { recursive: true });
      await fs.mkdir(path.join(configDir, 'gh'), { recursive: true });
      await fs.writeFile(
        path.join(configDir, 'gh', 'hosts.yml'),
        'example-token-value',
      );
      await fs.mkdir(codexDir, { recursive: true });
      await fs.writeFile(
        path.join(codexDir, 'auth.json'),
        'example-token-value',
      );
      await fs.mkdir(ordinaryWt, { recursive: true });
      await fs.writeFile(path.join(ordinaryWt, 'notes.md'), 'example-notes');
      await fs.mkdir(configWorkspace, { recursive: true });
      await fs.writeFile(
        path.join(configWorkspace, 'notes.md'),
        'example-notes',
      );

      const linkedConfigRoot = path.join(base, 'wt-config');
      const linkedCodexRoot = path.join(base, 'wt-codex');
      await fs.symlink(configDir, linkedConfigRoot);
      await fs.symlink(codexDir, linkedCodexRoot);

      expect(
        checkRemoteOpenedFile(
          path.join(configDir, 'gh', 'hosts.yml'),
          configDir,
          [registered],
        ),
      ).toBe(false);
      expect(
        await checkRemoteReadable(
          linkedConfigRoot,
          ['gh/hosts.yml'],
          undefined,
          [registered],
        ),
      ).toEqual({ ok: false });

      expect(
        checkRemoteOpenedFile(path.join(codexDir, 'auth.json'), codexDir, [
          registered,
        ]),
      ).toBe(false);
      expect(
        await checkRemoteReadable(linkedCodexRoot, ['auth.json'], undefined, [
          registered,
        ]),
      ).toEqual({ ok: false });

      expect(await checkRemoteRoot(ordinaryWt, [registered])).toBe(true);
      expect(
        await checkRemoteReadable(ordinaryWt, ['notes.md'], undefined, [
          registered,
        ]),
      ).toEqual({ ok: true });

      expect(await checkRemoteRoot(configWorkspace, [configWorkspace])).toBe(
        true,
      );
      expect(
        await checkRemoteReadable(configWorkspace, ['notes.md'], undefined, [
          configWorkspace,
        ]),
      ).toEqual({ ok: true });
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('allows task documents at the worktree root boundary while refusing listed entries in nested and sibling worktrees', async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'worktree-boundary-policy-')),
    );
    try {
      const mainRoot = path.join(base, 'main');
      const nestedWt = path.join(mainRoot, '.claude-worktrees', 'wt');
      const siblingWt = path.join(base, 'sibling-wt');
      for (const wt of [mainRoot, nestedWt, siblingWt]) {
        await fs.mkdir(path.join(wt, '.ptah', 'specs', 'T'), {
          recursive: true,
        });
        await fs.mkdir(path.join(wt, '.ptah', 'other'), { recursive: true });
        await fs.mkdir(path.join(wt, '.ptah', 'tmp', '.ptah'), {
          recursive: true,
        });
        await fs.mkdir(path.join(wt, 'pkg', '.ptah', 'specs', 'T'), {
          recursive: true,
        });
        await fs.mkdir(path.join(wt, '.git'), { recursive: true });
        await fs.writeFile(
          path.join(wt, '.ptah', 'specs', 'T', 'context.md'),
          'example-context',
        );
        await fs.writeFile(
          path.join(wt, '.ptah', 'other', 'notes.md'),
          'example-notes',
        );
        await fs.writeFile(
          path.join(wt, '.ptah', 'tmp', '.ptah', 'notes.md'),
          'example-notes',
        );
        await fs.writeFile(
          path.join(wt, 'pkg', '.ptah', 'specs', 'T', 'context.md'),
          'example-context',
        );
        await fs.writeFile(path.join(wt, '.env'), 'example-token-value');
        await fs.writeFile(
          path.join(wt, '.git', 'config'),
          'example-token-value',
        );
      }

      for (const wt of [mainRoot, nestedWt, siblingWt]) {
        expect(
          checkRemoteOpenedFile(
            path.join(wt, '.ptah', 'specs', 'T', 'context.md'),
            wt,
            [mainRoot],
          ),
        ).toBe(true);
        expect(
          await checkRemoteReadable(
            wt,
            ['.ptah/specs/T/context.md'],
            undefined,
            [mainRoot],
          ),
        ).toEqual({ ok: true });
        for (const denied of [
          '.env',
          '.git/config',
          '.ptah/other/notes.md',
          '.ptah/tmp/.ptah/notes.md',
          'pkg/.ptah/specs/T/context.md',
        ]) {
          expect(
            await checkRemoteReadable(wt, [denied], undefined, [mainRoot]),
          ).toEqual({ ok: false });
        }
      }
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});

describe('a new root for a remote caller', () => {
  let base: string;
  let open: string;
  beforeEach(async () => {
    base = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'ptah-remote-new-root-')),
    );
    open = path.join(base, 'project');
    await fs.mkdir(open);
    await fs.mkdir(path.join(base, '.ssh'));
    await fs.symlink(path.join(base, '.ssh'), path.join(open, 'link'));
    await fs.symlink(path.join(base, 'gone'), path.join(open, 'dangling'));
  });
  afterEach(() => fs.rm(base, { recursive: true, force: true }));

  it.each([
    '.ssh',
    '.ssh/new',
    '.ssh.bak',
    '.aws/new/deeper',
    '.config',
    '.config-old',
    '.config/gh',
    '.codex',
    'AppData/Roaming/Microsoft',
    'project/.git/x',
    'project/.ptah',
    'project/link',
    'project/link/new',
    'project/dangling',
  ])('refuses %s', async (folder) => {
    expect(await isRemoteRestrictedRoot(path.join(base, folder), [open])).toBe(
      true,
    );
  });

  it.each([
    'other',
    'other/new/deeper',
    'config',
    '.config/app',
    'project',
    'project/.claude-worktrees/feat-x',
  ])('allows %s', async (folder) => {
    expect(await isRemoteRestrictedRoot(path.join(base, folder), [open])).toBe(
      false,
    );
  });

  it('allows a folder that is open already', async () => {
    const ssh = path.join(base, '.ssh');
    expect(await isRemoteRestrictedRoot(ssh, [ssh])).toBe(false);
  });
});

describe('remote containment on a case-sensitive volume', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const usePlatform = (value: NodeJS.Platform): void => {
    Object.defineProperty(process, 'platform', { ...platform, value });
  };
  afterEach(() => {
    if (platform) Object.defineProperty(process, 'platform', platform);
  });

  it('keeps sibling folders whose names differ only in case apart on macOS', () => {
    usePlatform('darwin');
    expect(checkRemoteOpenedFile('/base/Notes/a.md', '/base/notes', [])).toBe(
      false,
    );
    expect(checkRemoteOpenedFile('/base/notes/a.md', '/base/notes', [])).toBe(
      true,
    );
  });

  it('still matches listed names without regard to case on macOS', () => {
    usePlatform('darwin');
    for (const name of ['.ENV', '.Git/config', '.SSH/x'])
      expect(
        checkRemoteOpenedFile(`/base/notes/${name}`, '/base/notes', [
          '/base/notes',
        ]),
      ).toBe(false);
  });

  it('accepts a differently spelled root through its real path on macOS', async () => {
    usePlatform('darwin');
    const realpath = (async (value: string) =>
      value.toLowerCase()) as typeof fs.realpath;
    expect(
      await checkRemoteRoot('/Base/.Config/Work', ['/base/.config/work'], {
        realpath,
      }),
    ).toBe(true);
  });
});

describe('backslashes in names', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const usePlatform = (value: NodeJS.Platform): void => {
    Object.defineProperty(process, 'platform', { ...platform, value });
  };
  afterEach(() => {
    if (platform) Object.defineProperty(process, 'platform', platform);
  });
  const posix = ['linux', 'darwin'] as const;
  const onPosix = process.platform === 'win32' ? it.skip : it;

  it.each(posix)('refuses a name listed as one segment on %s', (value) => {
    usePlatform(value);
    for (const name of [
      '.env.a\\b',
      'docs/.env.a\\b',
      '%2eenv.a%5cb',
      'id_rsa.old\\b',
      '.npmrc.bak\\b',
      // The folder is `.ptah`, but no folder below it is named `specs`.
      '.ptah/specs\\a.md',
    ])
      expect([name, isRemoteRestrictedPath(name)]).toEqual([name, true]);
  });

  it.each([...posix, 'win32'] as const)(
    'refuses a name listed when a backslash separates on %s',
    (value) => {
      usePlatform(value);
      for (const name of [
        'x\\.env',
        '.git\\config',
        '.ssh.old\\b',
        'x\\..\\..',
      ])
        expect([name, isRemoteRestrictedPath(name)]).toEqual([name, true]);
    },
  );

  it.each([...posix, 'win32'] as const)(
    'allows an ordinary name with a backslash on %s',
    (value) => {
      usePlatform(value);
      for (const name of ['notes\\a.md', '.ptah/specs/T/a\\b.md'])
        expect([name, isRemoteRestrictedPath(name)]).toEqual([name, false]);
    },
  );

  it('reads a backslash only as a separator on Windows', () => {
    usePlatform('win32');
    expect(isRemoteRestrictedPath('.env.a\\b')).toBe(false);
    expect(isRemoteRestrictedPath('.ptah\\specs\\a.md')).toBe(false);
  });

  onPosix('judges a resolved file by both readings', () => {
    for (const folders of [['/w'], []]) {
      expect(checkRemoteOpenedFile('/w/.env.a\\b', '/w', folders)).toBe(false);
      expect(checkRemoteOpenedFile('/w/x\\.env', '/w', folders)).toBe(false);
      expect(checkRemoteOpenedFile('/w/notes\\a.md', '/w', folders)).toBe(true);
      // The root is found in each reading, also when its name has a backslash.
      const file = '/w/a\\b/.ptah/specs/T/x.md';
      expect(checkRemoteOpenedFile(file, '/w/a\\b', folders)).toBe(true);
      expect(checkRemoteOpenedFile(file, '/w', folders)).toBe(false);
    }
  });

  onPosix('judges a readable file and a root by both readings', async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'backslash-policy-')),
    );
    try {
      for (const name of ['.env.a\\b', 'x\\.env', 'notes\\a.md'])
        await fs.writeFile(path.join(root, name), 'example');
      const readable = (name: string) =>
        checkRemoteReadable(root, [name], undefined, [root]);
      expect(await readable('.env.a\\b')).toEqual({ ok: false });
      expect(await readable('x\\.env')).toEqual({ ok: false });
      expect(await readable('notes\\a.md')).toEqual({ ok: true });
      expect(await readable(path.join(root, 'notes\\a.md'))).toEqual({
        ok: true,
      });

      for (const [name, allowed] of [
        ['.config/gh.a\\b', false],
        ['x\\.ssh', false],
        ['notes\\a', true],
      ] as const) {
        await fs.mkdir(path.join(root, name), { recursive: true });
        expect([
          name,
          await checkRemoteRoot(path.join(root, name), [root]),
        ]).toEqual([name, allowed]);
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('the generated task registry', () => {
  it('is refused under every spelling of its path', () => {
    for (const name of [
      '.ptah/specs/registry.md',
      '.ptah/specs/Registry.MD',
      '.ptah/specs/registry.md.',
      '.ptah/specs/./registry.md',
      '.ptah\\specs\\registry.md',
      '.ptah/specs/registry%2emd',
    ])
      expect([name, isRemoteRestrictedPath(name)]).toEqual([name, true]);
  });

  it('leaves other documents readable', () => {
    for (const name of [
      '.ptah/specs/README.md',
      '.ptah/specs/registry-notes.md',
      '.ptah/specs/TASK_2026_001/registry.md',
      '.ptah/analysis/registry.md',
      'docs/registry.md',
      'registry.md',
    ])
      expect([name, isRemoteRestrictedPath(name)]).toEqual([name, false]);
  });

  it('is refused as a file, through a link and below a nested root', async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'registry-policy-')),
    );
    try {
      for (const root of [base, path.join(base, 'nested')]) {
        const specs = path.join(root, '.ptah', 'specs');
        await fs.mkdir(specs, { recursive: true });
        await fs.writeFile(path.join(specs, 'registry.md'), 'example-title');
        await fs.writeFile(path.join(specs, 'README.md'), 'example-readme');
        const readable = (name: string) =>
          checkRemoteReadable(root, [name], undefined, [base]);
        expect(await readable('.ptah/specs/registry.md')).toEqual({
          ok: false,
        });
        expect(await readable('.ptah/specs/README.md')).toEqual({ ok: true });
        try {
          await fs.symlink(
            path.join(specs, 'registry.md'),
            path.join(root, 'tasks.md'),
          );
        } catch (error) {
          // Windows without the link privilege.
          if ((error as NodeJS.ErrnoException).code === 'EPERM') continue;
          throw error;
        }
        expect(await readable('tasks.md')).toEqual({ ok: false });
      }
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});
