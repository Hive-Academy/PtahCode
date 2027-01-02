/**
 * Specs for the workspace containment guard of the path-taking read
 * namespaces: reads stay inside the workspace folders. Real directories and
 * real symlinks, because the guard decides on the canonical form of a path.
 */

import {
  mkdtemp,
  mkdir,
  realpath as realpathNative,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  NO_WORKSPACE_MESSAGE,
  resolveContainedReadPath,
  rootContainmentCheck,
  type WorkspaceReadGuardProvider,
} from './workspace-read-guard';

const skipOnWindows = process.platform === 'win32' ? it.skip : it;

describe('resolveContainedReadPath', () => {
  let base: string;
  let root: string;
  let outside: string;

  function provider(
    workspaceRoot: string | undefined,
    folders: string[] = workspaceRoot === undefined ? [] : [workspaceRoot],
  ): WorkspaceReadGuardProvider {
    return {
      getWorkspaceRoot: () => workspaceRoot,
      getWorkspaceFolders: () => folders,
    };
  }

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'ptah-read-guard-'));
    root = path.join(base, 'ws');
    outside = path.join(base, 'outside');
    await mkdir(path.join(root, 'src'), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(outside, 'notes.txt'), 'outside the workspace\n');
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('accepts a workspace-relative path and returns it under the root', async () => {
    await expect(
      resolveContainedReadPath('src/a.ts', provider(root)),
    ).resolves.toBe(path.join(root, 'src', 'a.ts'));
  });

  it('accepts an absolute path inside the workspace unchanged', async () => {
    const target = path.join(root, 'src', 'a.ts');
    await expect(
      resolveContainedReadPath(target, provider(root)),
    ).resolves.toBe(target);
  });

  it('refuses an absolute path outside the workspace', async () => {
    await expect(
      resolveContainedReadPath(path.join(outside, 'notes.txt'), provider(root)),
    ).rejects.toThrow('resolves outside the workspace');
  });

  it('refuses a relative path that climbs out with ..', async () => {
    await expect(
      resolveContainedReadPath('../outside/notes.txt', provider(root)),
    ).rejects.toThrow('resolves outside the workspace');
  });

  skipOnWindows(
    'refuses a symlink inside the workspace that points outside',
    async () => {
      await symlink(
        path.join(outside, 'notes.txt'),
        path.join(root, 'src', 'link.enc'),
      );
      await expect(
        resolveContainedReadPath('src/link.enc', provider(root)),
      ).rejects.toThrow('resolves outside the workspace');
    },
  );

  skipOnWindows(
    'refuses a path that reaches outside through a symlinked directory',
    async () => {
      await symlink(outside, path.join(root, 'linked'), 'dir');
      await expect(
        resolveContainedReadPath('linked/notes.txt', provider(root)),
      ).rejects.toThrow('resolves outside the workspace');
    },
  );

  skipOnWindows(
    'accepts a file under a workspace root that is itself reached by a symlink',
    async () => {
      const alias = path.join(base, 'alias');
      await symlink(root, alias, 'dir');
      await expect(
        resolveContainedReadPath('src/a.ts', provider(alias)),
      ).resolves.toBe(path.join(alias, 'src', 'a.ts'));
    },
  );

  skipOnWindows(
    'collapses .. so the path judged is the path returned (relative)',
    async () => {
      // A shallow directory symlink inside the root, as a worktree's
      // `node_modules` link is. The canonical form is taken AFTER `..` is
      // collapsed, so the returned path must be collapsed as well.
      await symlink(base, path.join(root, 'linked'), 'dir');
      const resolved = await resolveContainedReadPath(
        'linked/../outside/notes.txt',
        provider(root),
      );
      expect(resolved).toBe(path.join(root, 'outside', 'notes.txt'));
      expect(resolved).not.toBe(path.join(outside, 'notes.txt'));
    },
  );

  skipOnWindows(
    'judges an absolute .. path by the directory the link leads to',
    async () => {
      // `${root}/linked/..` is the parent of `base`, which is outside.
      await symlink(base, path.join(root, 'linked'), 'dir');
      await expect(
        resolveContainedReadPath(
          `${root}/linked/../outside/notes.txt`,
          provider(root),
        ),
      ).rejects.toThrow('resolves outside the workspace');
    },
  );

  skipOnWindows(
    'returns the file an absolute path names through a link and ..',
    async () => {
      await mkdir(path.join(root, 'nested', 'dir'), { recursive: true });
      await writeFile(path.join(root, 'nested', 'file.txt'), 'NESTED\n');
      await writeFile(path.join(root, 'file.txt'), 'ROOT\n');
      await symlink(
        path.join(root, 'nested', 'dir'),
        path.join(root, 'link'),
        'dir',
      );
      const realRoot = await realpathNative(root);
      await expect(
        resolveContainedReadPath(`${root}/link/../file.txt`, provider(root)),
      ).resolves.toBe(path.join(realRoot, 'nested', 'file.txt'));
      await expect(
        resolveContainedReadPath(`${root}/link/../new.txt`, provider(root)),
      ).resolves.toBe(path.join(realRoot, 'nested', 'new.txt'));
    },
  );

  describe('a recorded root whose name ends in a space', () => {
    let spaced: string;

    beforeEach(async () => {
      spaced = `${root} `;
      await mkdir(spaced, { recursive: true });
      await writeFile(path.join(spaced, 'own.txt'), 'own\n');
    });

    skipOnWindows.each([
      ['a host-recorded root', () => provider(undefined, []), true],
      ['an open folder', () => provider(spaced), false],
    ])('keeps %s exactly as recorded', async (_label, make, hostRecorded) => {
      const options = hostRecorded
        ? { getHostWorkspaceRoots: () => [spaced] }
        : {};
      await expect(
        resolveContainedReadPath(
          path.join(root, 'src', 'a.ts'),
          make(),
          options,
        ),
      ).rejects.toThrow('resolves outside the workspace');
      await expect(
        resolveContainedReadPath('own.txt', make(), options),
      ).resolves.toBe(path.join(spaced, 'own.txt'));
    });

    it('still refuses a blank recorded root', async () => {
      await expect(
        resolveContainedReadPath('src/a.ts', provider(undefined, ['  ']), {
          getHostWorkspaceRoots: () => ['  '],
        }),
      ).rejects.toThrow(NO_WORKSPACE_MESSAGE);
    });
  });

  it('accepts a file that does not exist yet inside the workspace', async () => {
    await expect(
      resolveContainedReadPath('src/new-file.ts', provider(root)),
    ).resolves.toBe(path.join(root, 'src', 'new-file.ts'));
  });

  it('refuses every path when no workspace is open', async () => {
    await expect(
      resolveContainedReadPath('src/a.ts', provider(undefined)),
    ).rejects.toThrow(NO_WORKSPACE_MESSAGE);
  });

  it('refuses a session root the host does not have open', async () => {
    // The session root can come from the caller's MCP URL, so it does not
    // widen the allowed set on its own.
    await expect(
      resolveContainedReadPath('notes.txt', provider(outside, [root])),
    ).rejects.toThrow('resolves outside the workspace');
  });

  it('refuses a session root when the host has no folder open', async () => {
    // With no open folder the session root can be the caller's own
    // `/workspace/{root}` segment, so it is not a root on its own.
    await expect(
      resolveContainedReadPath('src/a.ts', provider(root, [])),
    ).rejects.toThrow(NO_WORKSPACE_MESSAGE);
  });

  it('accepts a root the host recorded but does not have open', async () => {
    // A lane whose working directory is its own git worktree.
    await expect(
      resolveContainedReadPath('src/a.ts', provider(undefined, []), {
        getHostWorkspaceRoots: () => [root],
      }),
    ).resolves.toBe(path.join(root, 'src', 'a.ts'));
  });

  it('a caller-declared session root does not widen the host-recorded roots', async () => {
    await expect(
      resolveContainedReadPath('notes.txt', provider(outside, [root]), {
        getHostWorkspaceRoots: () => [root],
      }),
    ).rejects.toThrow('resolves outside the workspace');
  });

  it('accepts a session root inside an open folder', async () => {
    const nested = path.join(root, 'src');
    await expect(
      resolveContainedReadPath('a.ts', provider(nested, [root])),
    ).resolves.toBe(path.join(nested, 'a.ts'));
  });

  it('a caller-declared root outside the workspace does not widen the roots', async () => {
    await expect(
      resolveContainedReadPath('notes.txt', provider(root), {
        explicitRoot: outside,
      }),
    ).rejects.toThrow('resolves outside the workspace');
  });

  it('uses an explicit root inside the workspace as the base', async () => {
    await expect(
      resolveContainedReadPath('a.ts', provider(root), {
        explicitRoot: path.join(root, 'src'),
      }),
    ).resolves.toBe(path.join(root, 'src', 'a.ts'));
  });

  it('ignores an explicit root that is not absolute', async () => {
    await expect(
      resolveContainedReadPath('src/a.ts', provider(root), {
        explicitRoot: '..',
      }),
    ).resolves.toBe(path.join(root, 'src', 'a.ts'));
  });

  it('refuses a path that holds a NUL byte', async () => {
    await expect(
      resolveContainedReadPath('src/a.ts\u0000.png', provider(root)),
    ).rejects.toThrow('resolves outside the workspace');
  });

  it('refuses an empty path', async () => {
    await expect(
      resolveContainedReadPath('   ', provider(root)),
    ).rejects.toThrow('A file path is required.');
  });

  describe('UNC, device and unresolvable paths', () => {
    const share = '//host/share';

    function enoent(target: string): NodeJS.ErrnoException {
      return Object.assign(new Error(`ENOENT: ${target}`), { code: 'ENOENT' });
    }

    it.each([
      ['a UNC path', '\\\\other\\share\\a.ts'],
      ['a forward-slash UNC path', '//other/share/a.ts'],
      ['a device path', '\\\\?\\C:\\other\\a.ts'],
    ])(
      'refuses %s outside every root without resolving it',
      async (_label, target) => {
        const realpath = jest.fn(async (p: string) => p);
        await expect(
          resolveContainedReadPath(target, provider(root), { realpath }),
        ).rejects.toThrow('resolves outside the workspace');
        expect(realpath).not.toHaveBeenCalled();
      },
    );

    it('resolves a UNC path that lies inside a UNC root', async () => {
      const target = `${share}/src/a.ts`;
      const realpath = jest.fn(async (p: string) => p);
      await expect(
        resolveContainedReadPath(target, provider(undefined, []), {
          realpath,
          getHostWorkspaceRoots: () => [share],
        }),
      ).resolves.toBe(path.normalize(target));
      expect(realpath).toHaveBeenCalled();
    });

    it('accepts the real-path spelling of a root reached by a symlink', async () => {
      // A local path is judged on its canonical form only.
      const alias = '/alias/ws';
      const real = '/data/ws';
      const realpath = jest.fn(async (p: string) =>
        p.startsWith(alias) ? `${real}${p.slice(alias.length)}` : p,
      );
      await expect(
        resolveContainedReadPath(`${real}/src/a.ts`, provider(alias), {
          realpath,
        }),
      ).resolves.toBe(path.normalize(`${real}/src/a.ts`));
    });

    it('falls back to the parent when a segment is missing', async () => {
      const realpath = jest.fn(async (p: string) => {
        if (p.endsWith('missing.ts')) throw enoent(p);
        return p;
      });
      await expect(
        resolveContainedReadPath('src/missing.ts', provider(root), {
          realpath,
          lstat: async (p: string) => {
            throw enoent(p);
          },
        }),
      ).resolves.toBe(path.join(root, 'src', 'missing.ts'));
    });

    it('refuses a path whose resolution fails for another reason', async () => {
      const realpath = jest.fn(async (p: string) => {
        if (p.endsWith('a.ts')) {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        }
        return p;
      });
      await expect(
        resolveContainedReadPath('src/a.ts', provider(root), { realpath }),
      ).rejects.toThrow('resolves outside the workspace');
    });
  });

  skipOnWindows('refuses a link whose target does not exist', async () => {
    await symlink(
      path.join(outside, 'missing.txt'),
      path.join(root, 'src', 'dangling.txt'),
    );
    await expect(
      resolveContainedReadPath('src/dangling.txt', provider(root)),
    ).rejects.toThrow('resolves outside the workspace');
  });

  it('names no other path in its refusal', async () => {
    const target = path.join(outside, 'notes.txt');
    await expect(
      resolveContainedReadPath(target, provider(root)),
    ).rejects.toThrow(
      new RegExp(`^"${target.replace(/\\/g, '\\\\')}" resolves`),
    );
  });
});

describe('rootContainmentCheck', () => {
  let base: string;
  let root: string;

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'ptah-root-check-'));
    root = path.join(base, 'ws');
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('reads the canonical form of the root once for every target it judges', async () => {
    const realpath = jest.fn((target: string) => realpathNative(target));
    const insideRoot = await rootContainmentCheck(root, { realpath });

    await expect(insideRoot(path.join(root, 'src', 'a.ts'))).resolves.toBe(
      true,
    );
    await expect(insideRoot(path.join(root, 'src'))).resolves.toBe(true);
    await expect(insideRoot(path.join(base, 'elsewhere.ts'))).resolves.toBe(
      false,
    );
    expect(
      realpath.mock.calls.filter(([target]) => target === path.resolve(root)),
    ).toHaveLength(1);
  });

  it('answers false for every target when the root cannot be resolved', async () => {
    const realpath = jest.fn(async (): Promise<string> => {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    });
    const insideRoot = await rootContainmentCheck(root, { realpath });

    await expect(insideRoot(path.join(root, 'src', 'a.ts'))).resolves.toBe(
      false,
    );
  });
});
