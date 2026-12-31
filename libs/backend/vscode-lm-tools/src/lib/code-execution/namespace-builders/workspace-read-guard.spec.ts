/**
 * Specs for the workspace containment guard of the path-taking read
 * namespaces: reads stay inside the workspace folders. Real directories and
 * real symlinks, because the guard decides on the canonical form of a path.
 */

import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  NO_WORKSPACE_MESSAGE,
  resolveContainedReadPath,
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
      await symlink(outside, path.join(root, 'escape'), 'dir');
      await expect(
        resolveContainedReadPath('escape/notes.txt', provider(root)),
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
      await symlink(base, path.join(root, 'escape'), 'dir');
      const resolved = await resolveContainedReadPath(
        'escape/../outside/notes.txt',
        provider(root),
      );
      expect(resolved).toBe(path.join(root, 'outside', 'notes.txt'));
      expect(resolved).not.toBe(path.join(outside, 'notes.txt'));
    },
  );

  skipOnWindows(
    'collapses .. so the path judged is the path returned (absolute)',
    async () => {
      await symlink(base, path.join(root, 'escape'), 'dir');
      const resolved = await resolveContainedReadPath(
        `${root}/escape/../outside/notes.txt`,
        provider(root),
      );
      expect(resolved).toBe(path.join(root, 'outside', 'notes.txt'));
      expect(resolved).not.toBe(path.join(outside, 'notes.txt'));
    },
  );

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

  it('names no other path in its refusal', async () => {
    const target = path.join(outside, 'notes.txt');
    await expect(
      resolveContainedReadPath(target, provider(root)),
    ).rejects.toThrow(
      new RegExp(`^"${target.replace(/\\/g, '\\\\')}" resolves`),
    );
  });
});
