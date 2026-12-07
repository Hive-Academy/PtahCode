/**
 * isAuthorizedWorkspace — unit specs (PR-267 Fix #1).
 *
 * Contracts locked in:
 *   1. Returns false for empty/falsy workspacePath.
 *   2. Returns false when no folders are open.
 *   3. Exact match (after normalization) returns true.
 *   4. Sub-path within a folder returns true.
 *   5. Path that shares only a prefix (not a separator boundary) is rejected —
 *      `/foo/bar` must not accept `/foo/barbaz`.
 *   6. Case-insensitive comparison (Windows paths).
 *   7. Trailing-slash normalization — `/foo/bar/` is accepted when `/foo/bar`
 *      is the registered folder.
 *   8. Backslash paths are separators on win32; on POSIX containment needs the
 *      legacy and host readings to agree (TASK_2026_2424).
 *
 * Mocking posture: explicit IWorkspaceProvider mock with a concrete folder
 * list — the gate logic is actually exercised, never trivially bypassed.
 */

import 'reflect-metadata';

import {
  findOpenWorkspaceRoot,
  isAuthorizedWorkspace,
  sameWorkspaceRoot,
} from './workspace-authorization';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';

function makeProvider(folders: string[]): IWorkspaceProvider {
  return {
    getWorkspaceFolders: jest.fn().mockReturnValue(folders),
    getWorkspaceRoot: jest.fn().mockReturnValue(folders[0] ?? null),
    getActiveFolder: jest.fn().mockReturnValue(folders[0] ?? null),
  } as unknown as IWorkspaceProvider;
}

const FOLDER = '/c/projects/my-repo';

describe('sameWorkspaceRoot', () => {
  it('matches Windows roots across case and trailing separators, preserving the open folder spelling', () => {
    const folder = 'C:\\Users\\Ann\\MyApp';
    expect(sameWorkspaceRoot('c:\\users\\ann\\myapp\\', folder, 'win32')).toBe(
      true,
    );
    expect(
      sameWorkspaceRoot('C:\\Users\\Ann\\MyApp\\child', folder, 'win32'),
    ).toBe(false);
    const platform = process.platform;
    Object.defineProperty(process, 'platform', {
      value: 'win32',
      configurable: true,
    });
    try {
      expect(
        findOpenWorkspaceRoot(
          'c:\\users\\ann\\myapp\\',
          makeProvider([folder]),
        ),
      ).toBe(folder);
    } finally {
      Object.defineProperty(process, 'platform', {
        value: platform,
        configurable: true,
      });
    }
  });
  it.each([null, undefined])(
    'returns no root when the folder list is %p',
    (folders) => {
      const provider = {
        ...makeProvider([]),
        getWorkspaceFolders: jest.fn().mockReturnValue(folders),
      };
      expect(findOpenWorkspaceRoot(FOLDER, provider)).toBeUndefined();
    },
  );

  it('keeps case significant on non-Windows hosts', () => {
    expect(
      sameWorkspaceRoot('/Users/Ann/MyApp', '/users/ann/myapp', 'linux'),
    ).toBe(false);
  });

  it('keeps tolerating a trailing backslash (equality only; callers return the open folder spelling)', () => {
    expect(sameWorkspaceRoot('/ws/a\\', '/ws/a', 'linux')).toBe(true);
    expect(sameWorkspaceRoot('/ws/a/', '/ws/a', 'linux')).toBe(true);
    expect(sameWorkspaceRoot('C:\\ws\\a\\', 'c:/ws/a', 'win32')).toBe(true);
  });
});

describe('isAuthorizedWorkspace', () => {
  describe('early-out guards', () => {
    it('returns false for empty string', () => {
      const provider = makeProvider([FOLDER]);
      expect(isAuthorizedWorkspace('', provider)).toBe(false);
    });

    it('returns false when provider has no folders', () => {
      const provider = makeProvider([]);
      expect(isAuthorizedWorkspace(FOLDER, provider)).toBe(false);
    });

    it('returns false when provider returns null', () => {
      const provider = {
        getWorkspaceFolders: jest.fn().mockReturnValue(null),
      } as unknown as IWorkspaceProvider;
      expect(isAuthorizedWorkspace(FOLDER, provider)).toBe(false);
    });
  });

  describe('exact match', () => {
    it('accepts the exact registered folder', () => {
      const provider = makeProvider([FOLDER]);
      expect(isAuthorizedWorkspace(FOLDER, provider)).toBe(true);
    });

    it('accepts the folder with a trailing slash', () => {
      const provider = makeProvider([FOLDER]);
      expect(isAuthorizedWorkspace(FOLDER + '/', provider)).toBe(true);
    });
  });

  describe('sub-path match', () => {
    it('accepts a path inside the registered folder', () => {
      const provider = makeProvider([FOLDER]);
      expect(isAuthorizedWorkspace(FOLDER + '/src/index.ts', provider)).toBe(
        true,
      );
    });

    it('accepts a deeply-nested path', () => {
      const provider = makeProvider([FOLDER]);
      expect(
        isAuthorizedWorkspace(FOLDER + '/a/b/c/d/file.txt', provider),
      ).toBe(true);
    });
  });

  describe('separator boundary check (prefix safety)', () => {
    it('rejects a path that shares only a non-boundary prefix', () => {
      const provider = makeProvider([FOLDER]);
      // /c/projects/my-repo-extra is NOT inside /c/projects/my-repo
      expect(isAuthorizedWorkspace('/c/projects/my-repo-extra', provider)).toBe(
        false,
      );
    });

    it('rejects a sibling directory with a similar name', () => {
      const provider = makeProvider([FOLDER]);
      expect(isAuthorizedWorkspace('/c/projects/my-repo2', provider)).toBe(
        false,
      );
    });

    it('rejects the parent of the registered folder', () => {
      const provider = makeProvider([FOLDER]);
      expect(isAuthorizedWorkspace('/c/projects', provider)).toBe(false);
    });
  });

  describe('case normalization is win32-only (TASK_2026_191 F2)', () => {
    // F2: folding case unconditionally would let `/WORKSPACE/x` match an
    // authorized `/workspace` on a case-sensitive filesystem. The shared
    // predicate folds case only on win32, so these assertions are driven by the
    // host `process.platform` (mirrors the OS-dependent shell fixtures in the
    // terminal specs).
    const winOnly = process.platform === 'win32';

    it('accepts the same path in a different case only on win32', () => {
      const provider = makeProvider([FOLDER]);
      expect(isAuthorizedWorkspace('/C/Projects/My-Repo', provider)).toBe(
        winOnly,
      );
    });

    it('accepts a sub-path in a different case only on win32', () => {
      const provider = makeProvider([FOLDER]);
      expect(
        isAuthorizedWorkspace('/C/Projects/My-Repo/SRC/File.TS', provider),
      ).toBe(winOnly);
    });

    it('accepts a same-case sub-path on every platform', () => {
      const provider = makeProvider([FOLDER]);
      expect(isAuthorizedWorkspace(FOLDER + '/src/file.ts', provider)).toBe(
        true,
      );
    });
  });

  describe('backslash normalization', () => {
    it('accepts a Windows-style backslash path on win32 only', () => {
      const provider = makeProvider(['C:\\projects\\my-repo']);
      // On POSIX `\` is a file-name character, so the whole string is one
      // relative segment, never a child of the folder (TASK_2026_2424).
      expect(
        isAuthorizedWorkspace('C:\\projects\\my-repo\\src', provider),
      ).toBe(process.platform === 'win32');
    });
  });

  // TASK_2026_2424: separators follow the platform exactly as `fs` does.
  describe('separator rules driven by the platform argument', () => {
    it('refuses a POSIX backslash traversal out of the open folder', () => {
      const provider = makeProvider(['/ws']);
      expect(
        isAuthorizedWorkspace('/ws/a\\b/../../private', provider, 'linux'),
      ).toBe(false);
    });

    it('allows a POSIX file name containing a literal backslash inside the folder (both readings inside)', () => {
      const provider = makeProvider(['/ws']);
      expect(
        isAuthorizedWorkspace('/ws/odd\\name/file.ts', provider, 'linux'),
      ).toBe(true);
    });

    it('accepts both separators and mixed case on win32 as before', () => {
      const provider = makeProvider(['C:\\Projects\\My-Repo']);
      expect(
        isAuthorizedWorkspace(
          'c:/projects/my-repo\\src/A.ts',
          provider,
          'win32',
        ),
      ).toBe(true);
      expect(
        isAuthorizedWorkspace(
          'C:\\projects\\my-repo\\..\\other',
          provider,
          'win32',
        ),
      ).toBe(false);
    });
  });

  describe('multiple folders', () => {
    it('accepts a path that matches the second registered folder', () => {
      const other = '/c/projects/other-repo';
      const provider = makeProvider([FOLDER, other]);
      expect(isAuthorizedWorkspace(other + '/src', provider)).toBe(true);
    });

    it('rejects a path that does not match any registered folder', () => {
      const provider = makeProvider([FOLDER, '/c/projects/other-repo']);
      expect(isAuthorizedWorkspace('/c/projects/unrelated', provider)).toBe(
        false,
      );
    });
  });
});
