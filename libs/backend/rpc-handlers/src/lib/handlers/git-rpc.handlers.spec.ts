/**
 * GitRpcHandlers — unit specs.
 *
 * Coverage matrix:
 *   METHODS invariant  — all 17 entries present (9 original + 6 + git:push
 *                        + git:diffFile)
 *   METHODS invariant  — each of the 6 new names explicitly asserted
 *   register()         — wires all 17 methods into the RpcHandler
 *   git:push           — workspace guard returns { success:false } when wsRoot is null
 *   git:push           — delegates to gitInfo.push with the resolved workspace root
 *   git:branches       — workspace guard returns empty result when wsRoot is null
 *   git:branches       — delegates to gitInfo.getBranches with includeRemote
 *   git:checkout       — workspace guard returns { success:false } when wsRoot is null
 *   git:checkout       — rejects when params.branch is blank (param validation)
 *   git:checkout       — passes dirty flag through from GitInfoService
 *   git:checkout       — delegates with force=true when caller provides it
 *   git:stashList      — workspace guard returns empty result when wsRoot is null
 *   git:stashList      — delegates to gitInfo.stashList
 *   git:tags           — delegates to gitInfo.getTags with limit
 *   git:remotes        — delegates to gitInfo.getRemotes
 *   git:lastCommit     — delegates to gitInfo.getLastCommit with ref
 *   git:diffFile       — delegates with the file system provider
 *   git:diffFile       — forwards originalPath for staged renames
 *   git:diffFile       — rejects malformed params without invoking git
 *   git:diffFile       — returns a not-a-repo error result with no workspace
 *   git:diffFile       — maps a thrown rejection to an error result
 *   git:commit/stage   — code, hookOutput, exitCode, hash, subject reach the
 *                        RPC result unchanged (TASK_2026_576 RC1)
 *   git:commit         — strict params; with an operationId the hook output
 *                        is pushed and flushed before the result (Component 30)
 *
 * Mocking posture: direct constructor injection; narrow mock surfaces.
 *
 * Source-under-test:
 *   libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts
 */

import 'reflect-metadata';
import type { GitDiffFileResult } from '@ptah-extension/shared';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync } from 'node:fs';
import fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { runWithRpcSource } from '../remote-access/rpc-caller-context';
import {
  REMOTE_FILE_REFUSAL_MESSAGE,
  REMOTE_OPEN_WORKTREE_REFUSAL_MESSAGE,
} from '../remote-access/remote-file-access-policy';

import type {
  Logger,
  RpcHandler,
  WebviewManager,
} from '@ptah-extension/vscode-core';
import {
  GitFileRefusedError,
  GitInfoService,
} from '@ptah-extension/vscode-core';
import {
  createMockRpcHandler,
  type MockRpcHandler,
} from '@ptah-extension/vscode-core/testing';
import { FileType } from '@ptah-extension/platform-core';
import type {
  IWorkspaceProvider,
  IFileSystemProvider,
} from '@ptah-extension/platform-core';
import {
  createMockWorkspaceProvider,
  createMockFileSystemProvider,
  type MockWorkspaceProvider,
  type MockFileSystemProvider,
} from '@ptah-extension/platform-core/testing';
import {
  GIT_DIFF_MAX_SIDE_BYTES,
  type GitWorktreeInfo,
} from '@ptah-extension/shared';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';

import { GitRpcHandlers } from './git-rpc.handlers';

// ---------------------------------------------------------------------------
// Narrow GitInfoService mock — only the 6 new methods + 1 existing.
// ---------------------------------------------------------------------------
type MockGitInfo = jest.Mocked<
  Pick<
    GitInfoService,
    | 'getGitInfo'
    | 'stageFiles'
    | 'unstageFiles'
    | 'discardChanges'
    | 'commit'
    | 'reviewChanges'
    | 'reviewFile'
    | 'getBranches'
    | 'checkout'
    | 'stashList'
    | 'getTags'
    | 'getRemotes'
    | 'getLastCommit'
    | 'push'
    | 'pull'
    | 'fetch'
    | 'stashApply'
    | 'stashPop'
    | 'stashDrop'
    | 'stashShow'
    | 'showFile'
    | 'diffFile'
    | 'applyHunks'
    | 'getWorktrees'
    | 'probeWorktreeList'
    | 'probeCommonDir'
    | 'probeEpoch'
    | 'invalidateProbeReadCache'
    | 'addWorktree'
    | 'removeWorktree'
    | 'resolveRepositoryRoot'
  >
>;

function createMockGitInfo(): MockGitInfo {
  const getWorktrees = jest.fn().mockResolvedValue([]);
  return {
    getGitInfo: jest.fn().mockResolvedValue({
      isGitRepo: true,
      branch: { branch: 'main', upstream: null, ahead: 0, behind: 0 },
      files: [],
    }),
    stageFiles: jest.fn().mockResolvedValue({ success: true }),
    unstageFiles: jest.fn().mockResolvedValue({ success: true }),
    commit: jest.fn().mockResolvedValue({ success: true }),
    reviewChanges: jest.fn().mockResolvedValue({
      success: true,
      base: { name: 'main', sha: 'a'.repeat(40) },
      head: { name: 'feature', sha: 'b'.repeat(40) },
      mergeBaseSha: 'a'.repeat(40),
      files: [],
      totals: { additions: 0, deletions: 0, binaryFiles: 0 },
    }),
    reviewFile: jest.fn().mockResolvedValue({
      success: true,
      path: 'src/a.ts',
      originalPath: 'src/a.ts',
      baseSha: 'a'.repeat(40),
      headSha: 'b'.repeat(40),
      original: { outcome: 'content', content: 'old' },
      modified: { outcome: 'content', content: 'new' },
    }),
    getBranches: jest.fn().mockResolvedValue({
      current: 'main',
      local: [],
      remote: [],
    }),
    checkout: jest.fn().mockResolvedValue({ success: true }),
    stashList: jest.fn().mockResolvedValue({ count: 0, entries: [] }),
    getTags: jest.fn().mockResolvedValue({ tags: [] }),
    getRemotes: jest.fn().mockResolvedValue({ remotes: [] }),
    getLastCommit: jest.fn().mockResolvedValue({
      hash: '',
      shortHash: '',
      subject: '',
      body: '',
      author: '',
      authorEmail: '',
      time: 0,
    }),
    push: jest.fn().mockResolvedValue({ success: true }),
    pull: jest.fn().mockResolvedValue({ success: true }),
    fetch: jest.fn().mockResolvedValue({ success: true }),
    stashApply: jest.fn().mockResolvedValue({ success: true }),
    stashPop: jest.fn().mockResolvedValue({ success: true }),
    stashDrop: jest.fn().mockResolvedValue({ success: true }),
    stashShow: jest.fn().mockResolvedValue({
      success: true,
      files: [{ path: 'a.txt', status: 'M' }],
    }),
    showFile: jest.fn().mockResolvedValue({ content: 'example-file-content' }),
    diffFile: jest.fn().mockResolvedValue({
      path: 'src/a.ts',
      originalPath: 'src/a.ts',
      comparison: 'worktree',
      original: { outcome: 'content', content: 'old' },
      modified: { outcome: 'content', content: 'new' },
      originalRef: { kind: 'index' },
      modifiedRef: { kind: 'worktree' },
      patch: null,
      hunks: [],
      snapshotToken: 'token',
    }),
    applyHunks: jest
      .fn()
      .mockResolvedValue({ success: true, snapshotToken: 'token-2' }),
    getWorktrees,
    // The root probe reads the same `git worktree list` as getWorktrees.
    probeWorktreeList: jest.fn((folder: string) =>
      getWorktrees(folder).then(
        (worktrees: GitWorktreeInfo[]) => ({ kind: 'listed', worktrees }),
        (cause: unknown) => ({
          kind: 'failed',
          cause: cause instanceof Error ? cause : new Error(String(cause)),
        }),
      ),
    ),
    probeCommonDir: jest
      .fn()
      .mockResolvedValue({ kind: 'dir', path: '/workspace/.git' }),
    probeEpoch: jest.fn(() => 0),
    invalidateProbeReadCache: jest.fn(),
    addWorktree: jest
      .fn()
      .mockResolvedValue({ success: true, worktreePath: '/wt/feature' }),
    removeWorktree: jest.fn().mockResolvedValue({ success: true }),
    discardChanges: jest.fn().mockResolvedValue({ success: true }),
    resolveRepositoryRoot: jest.fn(async (dir: string) => dir),
  };
}

// ---------------------------------------------------------------------------
// Test suite builder
// ---------------------------------------------------------------------------
interface MockWebviewManager {
  broadcastMessage: jest.Mock;
}

interface Suite {
  handlers: GitRpcHandlers;
  rpc: MockRpcHandler;
  workspace: MockWorkspaceProvider;
  gitInfo: MockGitInfo;
  logger: MockLogger;
  webviewManager: MockWebviewManager;
  fileSystem: MockFileSystemProvider;
}

function createMockWebviewManager(): MockWebviewManager {
  return {
    broadcastMessage: jest.fn().mockResolvedValue(undefined),
  };
}

function buildSuite(wsRoot: string | null = '/workspace'): Suite {
  const logger = createMockLogger();
  const rpc = createMockRpcHandler();
  const workspace = createMockWorkspaceProvider(
    wsRoot ? { folders: [wsRoot] } : { folders: [] },
  );
  // Override getWorkspaceRoot to return null when no folders
  if (!wsRoot) {
    workspace.getWorkspaceRoot.mockReturnValue(undefined);
  }
  const gitInfo = createMockGitInfo();
  const webviewManager = createMockWebviewManager();
  const fileSystem = createMockFileSystemProvider();
  fileSystem.stat.mockResolvedValue({
    type: FileType.Directory,
    ctime: 0,
    mtime: 0,
    size: 0,
  });

  const handlers = new GitRpcHandlers(
    logger as unknown as Logger,
    rpc as unknown as RpcHandler,
    workspace as unknown as IWorkspaceProvider,
    gitInfo as unknown as GitInfoService,
    webviewManager as unknown as WebviewManager,
    fileSystem as unknown as IFileSystemProvider,
  );

  return {
    handlers,
    rpc,
    workspace,
    gitInfo,
    logger,
    webviewManager,
    fileSystem,
  };
}

/** Retrieve a registered handler by method name for direct invocation. */
function getHandler(
  rpc: MockRpcHandler,
  method: string,
): (params: unknown) => Promise<unknown> {
  const calls = (rpc.registerMethod as jest.Mock).mock.calls as Array<
    [string, (p: unknown) => Promise<unknown>]
  >;
  const match = calls.find(([name]) => name === method);
  if (!match) throw new Error(`Method '${method}' was not registered`);
  return match[1];
}

// ===========================================================================
// METHODS coverage invariant
// ===========================================================================

describe('GitRpcHandlers.METHODS coverage invariant', () => {
  it('contains exactly 26 entries including the two historical review reads', () => {
    expect(GitRpcHandlers.METHODS).toHaveLength(26);
  });

  it('contains the pull/fetch and stash mutation methods', () => {
    const methods: readonly string[] = GitRpcHandlers.METHODS;
    for (const method of [
      'git:pull',
      'git:fetch',
      'git:stashApply',
      'git:stashPop',
      'git:stashDrop',
      'git:stashShow',
    ]) {
      expect(methods).toContain(method);
    }
  });

  it('contains git:push', () => {
    expect(GitRpcHandlers.METHODS).toContain('git:push');
  });

  it('contains git:diffFile', () => {
    expect(GitRpcHandlers.METHODS).toContain('git:diffFile');
  });

  it('contains git:applyHunks', () => {
    expect(GitRpcHandlers.METHODS).toContain('git:applyHunks');
  });

  it('contains all 6 new method names from TASK_2026_111', () => {
    const methods: readonly string[] = GitRpcHandlers.METHODS;
    expect(methods).toContain('git:branches');
    expect(methods).toContain('git:checkout');
    expect(methods).toContain('git:stashList');
    expect(methods).toContain('git:tags');
    expect(methods).toContain('git:remotes');
    expect(methods).toContain('git:lastCommit');
  });

  it('contains all 9 original method names', () => {
    const methods: readonly string[] = GitRpcHandlers.METHODS;
    expect(methods).toContain('git:info');
    expect(methods).toContain('git:worktrees');
    expect(methods).toContain('git:addWorktree');
    expect(methods).toContain('git:removeWorktree');
    expect(methods).toContain('git:stage');
    expect(methods).toContain('git:unstage');
    expect(methods).toContain('git:discard');
    expect(methods).toContain('git:commit');
    expect(methods).toContain('git:showFile');
  });

  it('has no duplicates', () => {
    const methods: readonly string[] = GitRpcHandlers.METHODS;
    const unique = new Set(methods);
    expect(unique.size).toBe(methods.length);
  });
});

// ===========================================================================
// register() wires all methods
// ===========================================================================

describe('GitRpcHandlers.register()', () => {
  it('registers all methods into the RpcHandler', () => {
    const { handlers, rpc } = buildSuite();
    handlers.register();

    const registeredNames = (rpc.registerMethod as jest.Mock).mock.calls.map(
      ([name]) => name as string,
    );

    for (const method of GitRpcHandlers.METHODS) {
      expect(registeredNames).toContain(method);
    }
  });
});

// ===========================================================================
// git:info
// ===========================================================================

describe('git:info handler', () => {
  it('uses the active workspace root when no workspaceRoot param is given', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:info');

    await handler({});

    expect(gitInfo.getGitInfo).toHaveBeenCalledWith('/workspace');
  });

  it('scopes to params.workspaceRoot when it is a registered workspace folder', async () => {
    const { handlers, rpc, workspace, gitInfo } = buildSuite();
    workspace.getWorkspaceFolders.mockReturnValue(['/workspace', '/other']);
    handlers.register();
    const handler = getHandler(rpc, 'git:info');

    await handler({ workspaceRoot: '/other' });

    expect(gitInfo.getGitInfo).toHaveBeenCalledWith('/other');
  });

  it('matches registered folders ignoring slash direction and trailing slashes, and runs on the registered one', async () => {
    const { handlers, rpc, workspace, gitInfo } = buildSuite();
    workspace.getWorkspaceFolders.mockReturnValue(['D:\\projects\\other']);
    handlers.register();
    const handler = getHandler(rpc, 'git:info');

    await handler({ workspaceRoot: 'D:/projects/other/' });

    expect(gitInfo.getGitInfo).toHaveBeenCalledWith('D:\\projects\\other');
  });

  it('rejects an unregistered workspaceRoot with GIT_ROOT_UNAVAILABLE', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:info');

    await expect(
      handler({ workspaceRoot: '/elsewhere' }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo.getGitInfo).not.toHaveBeenCalled();
  });

  it('returns the non-git default when no workspace is open', async () => {
    const { handlers, rpc, gitInfo } = buildSuite(null);
    handlers.register();
    const handler = getHandler(rpc, 'git:info');

    const result = (await handler({})) as { isGitRepo: boolean };

    expect(result.isGitRepo).toBe(false);
    expect(gitInfo.getGitInfo).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// Worktree roots (TASK_2026_855 D5/D17/D18): every git:* method but worktree
// create/remove accepts a live worktree of an open folder, re-validated per call
// ===========================================================================

describe('worktree roots', () => {
  const WORKTREE = '/workspace/.claude-worktrees/feature';

  function suiteWithWorktree(): Suite {
    const suite = buildSuite();
    suite.gitInfo.getWorktrees.mockResolvedValue([
      {
        path: '/workspace',
        branch: 'main',
        head: 'a',
        isMain: true,
        isBare: false,
      },
      {
        path: WORKTREE,
        branch: 'feature',
        head: 'b',
        isMain: false,
        isBare: false,
      },
    ]);
    suite.fileSystem.stat.mockImplementation(async (dir: string) => {
      const normalized = dir.replace(/\\/g, '/').replace(/\/$/, '');
      if (normalized !== WORKTREE && normalized !== '/workspace') {
        throw Object.assign(new Error(`ENOENT: ${dir}`), { code: 'ENOENT' });
      }
      return { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 };
    });
    suite.handlers.register();
    return suite;
  }

  it('git:info reads a registered worktree of an open folder, as git lists it', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();

    await getHandler(rpc, 'git:info')({ workspaceRoot: `${WORKTREE}/` });

    expect(gitInfo.getWorktrees).toHaveBeenCalledWith('/workspace');
    expect(gitInfo.getGitInfo).toHaveBeenCalledWith(WORKTREE);
  });

  it('git:info refuses a path git does not list as a worktree', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();

    await expect(
      getHandler(
        rpc,
        'git:info',
      )({
        workspaceRoot: '/workspace/.claude-worktrees/other',
      }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo.getGitInfo).not.toHaveBeenCalled();
  });

  it('git:info answers the retryable error when the worktree list cannot be read', async () => {
    const { handlers, rpc, gitInfo, fileSystem } = buildSuite();
    fileSystem.stat.mockResolvedValue({
      type: FileType.Directory,
      ctime: 0,
      mtime: 0,
      size: 0,
    });
    gitInfo.getWorktrees.mockRejectedValue(new Error('git failed'));
    handlers.register();

    await expect(
      getHandler(rpc, 'git:info')({ workspaceRoot: WORKTREE }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_PROBE_FAILED' });
    expect(gitInfo.getWorktrees).toHaveBeenCalledWith('/workspace');
    expect(gitInfo.getGitInfo).not.toHaveBeenCalled();
  });

  it('git:info refuses a listed worktree whose common dir is another repository', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();
    gitInfo.probeCommonDir.mockImplementation(async (dir: string) => ({
      kind: 'dir',
      path: dir === WORKTREE ? '/elsewhere/.git' : '/workspace/.git',
    }));

    await expect(
      getHandler(rpc, 'git:info')({ workspaceRoot: WORKTREE }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo.getGitInfo).not.toHaveBeenCalled();
  });

  it('git:info refuses a listed worktree that git marks prunable', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();
    gitInfo.getWorktrees.mockResolvedValue([
      {
        path: WORKTREE,
        branch: 'feature',
        head: 'b',
        isMain: false,
        isBare: false,
        prunable: true,
      },
    ]);

    await expect(
      getHandler(rpc, 'git:info')({ workspaceRoot: WORKTREE }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo.getGitInfo).not.toHaveBeenCalled();
  });

  it('git:info refuses a listed worktree whose directory is gone', async () => {
    const { rpc, gitInfo, fileSystem } = suiteWithWorktree();
    fileSystem.stat.mockRejectedValue(
      Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
    );

    await expect(
      getHandler(rpc, 'git:info')({ workspaceRoot: WORKTREE }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo.probeCommonDir).not.toHaveBeenCalled();
    expect(gitInfo.getGitInfo).not.toHaveBeenCalled();
  });

  it('git:diffFile reads from a registered worktree', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();

    await getHandler(
      rpc,
      'git:diffFile',
    )({
      workspaceRoot: WORKTREE,
      path: 'src/a.ts',
      comparison: 'worktree',
    });

    expect(gitInfo.diffFile).toHaveBeenCalledWith(
      WORKTREE,
      expect.objectContaining({ path: 'src/a.ts', comparison: 'worktree' }),
      expect.anything(),
    );
  });

  it('a registered folder resolves without listing worktrees', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();

    await getHandler(rpc, 'git:info')({ workspaceRoot: '/workspace' });

    expect(gitInfo.getWorktrees).not.toHaveBeenCalled();
    expect(gitInfo.getGitInfo).toHaveBeenCalledWith('/workspace');
  });

  it('git:stage runs in a registered worktree', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();

    await getHandler(
      rpc,
      'git:stage',
    )({
      workspaceRoot: WORKTREE,
      paths: ['src/a.ts'],
    });

    expect(gitInfo.stageFiles).toHaveBeenCalledWith(WORKTREE, ['src/a.ts']);
  });

  it('git:commit runs in a registered worktree', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();

    await getHandler(
      rpc,
      'git:commit',
    )({
      workspaceRoot: WORKTREE,
      message: 'feat: x',
    });

    expect(gitInfo.commit).toHaveBeenCalledWith(WORKTREE, 'feat: x');
  });

  it('git:discard runs in a registered worktree', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();

    await getHandler(
      rpc,
      'git:discard',
    )({
      workspaceRoot: WORKTREE,
      paths: ['src/a.ts'],
    });

    expect(gitInfo.discardChanges).toHaveBeenCalledWith(
      WORKTREE,
      ['src/a.ts'],
      { worktreeOnly: false },
    );
  });

  it('git:removeWorktree refuses a worktree root (folder-only) and warns', async () => {
    const { rpc, gitInfo, logger } = suiteWithWorktree();

    await expect(
      getHandler(
        rpc,
        'git:removeWorktree',
      )({
        workspaceRoot: WORKTREE,
        path: WORKTREE,
      }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo.removeWorktree).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      '[GitRoot] git:removeWorktree refused workspaceRoot',
      expect.objectContaining({ workspaceRoot: WORKTREE, policy: 'folder' }),
    );
  });

  it('git:addWorktree refuses a worktree root (folder-only)', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();

    await expect(
      getHandler(
        rpc,
        'git:addWorktree',
      )({
        workspaceRoot: WORKTREE,
        branch: 'x',
      }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo.addWorktree).not.toHaveBeenCalled();
  });

  it('refuses the second write after the worktree is removed between two writes', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();
    const stage = getHandler(rpc, 'git:stage');

    await stage({ workspaceRoot: WORKTREE, paths: ['src/a.ts'] });
    gitInfo.getWorktrees.mockResolvedValue([
      {
        path: '/workspace',
        branch: 'main',
        head: 'a',
        isMain: true,
        isBare: false,
      },
    ]);
    await expect(
      stage({ workspaceRoot: WORKTREE, paths: ['src/b.ts'] }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });

    expect(gitInfo.stageFiles).toHaveBeenCalledTimes(1);
  });

  it('a refused named root never falls back to the active folder', async () => {
    const { rpc, gitInfo } = suiteWithWorktree();

    await expect(
      getHandler(
        rpc,
        'git:commit',
      )({
        workspaceRoot: '/workspace/.claude-worktrees/other',
        message: 'feat: x',
      }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });

    expect(gitInfo.commit).not.toHaveBeenCalled();
  });

  it('a refused named root on a write rejects with the worktree message', async () => {
    const { rpc, gitInfo, logger } = suiteWithWorktree();

    await expect(
      getHandler(
        rpc,
        'git:stage',
      )({
        workspaceRoot: '/workspace/.claude-worktrees/other',
        paths: ['src/a.ts'],
      }),
    ).rejects.toMatchObject({
      errorCode: 'GIT_ROOT_UNAVAILABLE',
      message: 'This worktree is no longer available.',
    });

    expect(gitInfo.stageFiles).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      '[GitRoot] git:stage refused workspaceRoot',
      expect.objectContaining({
        workspaceRoot: '/workspace/.claude-worktrees/other',
      }),
    );
  });
});

// ===========================================================================
// git:branches
// ===========================================================================

// ===========================================================================
// git:push
// ===========================================================================

describe('historical review handlers', () => {
  it('validates refs and delegates a registered workspace review', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:reviewChanges');

    await handler({
      workspaceRoot: '/workspace',
      base: 'main',
      head: 'feature',
    });

    expect(gitInfo.reviewChanges).toHaveBeenCalledWith(
      '/workspace',
      'main',
      'feature',
    );
  });

  it.each([
    { base: '--output=/tmp/x', head: 'main' },
    { base: 'main', head: '' },
    { base: 'main', head: 'feature', extra: true },
  ])('rejects malformed review refs without invoking git', async (params) => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const result = (await getHandler(rpc, 'git:reviewChanges')(params)) as {
      success: boolean;
    };

    expect(result.success).toBe(false);
    expect(gitInfo.reviewChanges).not.toHaveBeenCalled();
  });

  it('rejects a well-formed but unissued/unregistered review file boundary', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    await expect(
      getHandler(
        rpc,
        'git:reviewFile',
      )({
        workspaceRoot: '/elsewhere',
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
        path: 'src/a.ts',
      }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo.reviewFile).not.toHaveBeenCalled();
  });

  it.each(['../secret', '/absolute', 'src//a.ts'])(
    'rejects unsafe review path %s',
    async (path) => {
      const { handlers, rpc, gitInfo } = buildSuite();
      handlers.register();
      const result = (await getHandler(
        rpc,
        'git:reviewFile',
      )({
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
        path,
      })) as { success: boolean };
      expect(result.success).toBe(false);
      expect(gitInfo.reviewFile).not.toHaveBeenCalled();
    },
  );
});

describe('git:push handler', () => {
  it('returns { success: false, error } when workspace root is null', async () => {
    const { handlers, rpc } = buildSuite(null);
    handlers.register();
    const handler = getHandler(rpc, 'git:push');

    const result = (await handler({})) as { success: boolean; error?: string };

    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('delegates to gitInfo.push with the resolved workspace root', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:push');

    const result = (await handler({})) as { success: boolean };

    expect(gitInfo.push).toHaveBeenCalledWith('/workspace');
    expect(result.success).toBe(true);
  });
});

describe.each([
  ['git:pull', 'pull'],
  ['git:fetch', 'fetch'],
] as const)('%s handler', (method, serviceMethod) => {
  it('delegates with the active workspace root when params are omitted', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    const result = await getHandler(rpc, method)(undefined);

    expect(gitInfo[serviceMethod]).toHaveBeenCalledWith('/workspace');
    expect(result).toEqual({ success: true });
  });

  it('refuses an unregistered workspaceRoot without invoking git', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    await expect(
      getHandler(rpc, method)({ workspaceRoot: '/elsewhere' }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo[serviceMethod]).not.toHaveBeenCalled();
  });

  it('rejects unknown params without invoking git', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    const result = (await getHandler(rpc, method)({ remote: 'evil' })) as {
      success: boolean;
    };

    expect(result.success).toBe(false);
    expect(gitInfo[serviceMethod]).not.toHaveBeenCalled();
  });
});

describe.each([
  ['git:stashApply', 'stashApply'],
  ['git:stashPop', 'stashPop'],
  ['git:stashDrop', 'stashDrop'],
  ['git:stashShow', 'stashShow'],
] as const)('%s handler', (method, serviceMethod) => {
  it('delegates the validated index for a registered workspace', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    await getHandler(rpc, method)({ workspaceRoot: '/workspace', index: 2 });

    expect(gitInfo[serviceMethod]).toHaveBeenCalledWith('/workspace', 2);
  });

  it('delegates expectedHash when provided', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    const hash = 'a'.repeat(40);
    await getHandler(
      rpc,
      method,
    )({
      workspaceRoot: '/workspace',
      index: 2,
      expectedHash: hash,
    });

    expect(gitInfo[serviceMethod]).toHaveBeenCalledWith('/workspace', 2, hash);
  });

  it.each([
    [{ index: -1 }],
    [{ index: 1.5 }],
    [{ index: '0' }],
    [{}],
    [undefined],
    [{ index: 0, ref: 'HEAD' }],
    [{ index: 0, expectedHash: 'not-a-hash' }],
    [{ index: 0, expectedHash: '1234' }],
  ])('rejects invalid params %j without invoking git', async (params) => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    const result = (await getHandler(rpc, method)(params)) as {
      success: boolean;
    };

    expect(result.success).toBe(false);
    expect(gitInfo[serviceMethod]).not.toHaveBeenCalled();
  });

  it('refuses when no workspace is open', async () => {
    const { handlers, rpc, gitInfo } = buildSuite(null);
    handlers.register();

    const result = (await getHandler(rpc, method)({ index: 0 })) as {
      success: boolean;
      error?: string;
    };

    expect(result.success).toBe(false);
    expect(result.error).toBe('No workspace folder open');
    expect(gitInfo[serviceMethod]).not.toHaveBeenCalled();
  });
});

describe('git:stashShow handler result shape', () => {
  it('returns an empty file list on invalid params', async () => {
    const { handlers, rpc } = buildSuite();
    handlers.register();

    await expect(
      getHandler(rpc, 'git:stashShow')({ index: -3 }),
    ).resolves.toEqual({
      success: false,
      files: [],
      error: 'Invalid stash request.',
    });
  });
});

describe('git:branches handler', () => {
  it('returns empty result when workspace root is null', async () => {
    const { handlers, rpc } = buildSuite(null);
    handlers.register();
    const handler = getHandler(rpc, 'git:branches');

    const result = (await handler({})) as {
      current: string;
      local: unknown[];
      remote: unknown[];
    };

    expect(result.current).toBe('');
    expect(result.local).toEqual([]);
    expect(result.remote).toEqual([]);
  });

  it('scopes to params.workspaceRoot when it is a registered workspace folder', async () => {
    const { handlers, rpc, workspace, gitInfo } = buildSuite();
    workspace.getWorkspaceFolders.mockReturnValue(['/workspace', '/other']);
    handlers.register();
    const handler = getHandler(rpc, 'git:branches');

    await handler({ includeRemote: false, workspaceRoot: '/other' });

    expect(gitInfo.getBranches).toHaveBeenCalledWith('/other', false);
  });

  it('delegates to gitInfo.getBranches with includeRemote param', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:branches');

    gitInfo.getBranches.mockResolvedValueOnce({
      current: 'main',
      local: [
        { name: 'main', isRemote: false, ahead: 0, behind: 0, isCurrent: true },
      ],
      remote: [],
    });

    const result = (await handler({ includeRemote: true })) as {
      current: string;
    };

    expect(gitInfo.getBranches).toHaveBeenCalledWith('/workspace', true);
    expect(result.current).toBe('main');
  });
});

// ===========================================================================
// RC1 / RC8 pass-through — the handler returns the service result unchanged
// ===========================================================================

describe('git mutation result pass-through (TASK_2026_576 RC1)', () => {
  it('git:commit forwards HOOK_FAILED with hookOutput, exitCode and code untouched', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const failure = {
      success: false,
      code: 'HOOK_FAILED' as const,
      exitCode: 1,
      hookOutput: 'lint failed in src/calc.ts\n1 problem\n',
      error: 'A git hook rejected the commit (exit code 1).',
    };
    gitInfo.commit.mockResolvedValueOnce(failure);

    const result = await getHandler(rpc, 'git:commit')({ message: 'feat: x' });

    expect(gitInfo.commit).toHaveBeenCalledWith('/workspace', 'feat: x');
    expect(result).toEqual(failure);
  });

  it('git:commit forwards the hash and subject read back from git', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const success = {
      success: true,
      commitHash: 'abc1234',
      subject: 'feat: x',
    };
    gitInfo.commit.mockResolvedValueOnce(success);

    await expect(
      getHandler(rpc, 'git:commit')({ message: 'feat: x' }),
    ).resolves.toEqual(success);
  });

  it.each(['TIMEOUT', 'CANCELLED', 'LOCKED'] as const)(
    'git:commit forwards code %s',
    async (code) => {
      const { handlers, rpc, gitInfo } = buildSuite();
      handlers.register();
      gitInfo.commit.mockResolvedValueOnce({
        success: false,
        code,
        error: 'x',
      });

      await expect(
        getHandler(rpc, 'git:commit')({ message: 'feat: x' }),
      ).resolves.toEqual({ success: false, code, error: 'x' });
    },
  );

  it.each([
    ['an unknown key', { message: 'feat: x', amend: true }],
    ['a non-string message', { message: 42 }],
    ['a missing message', {}],
    [
      'an operationId that is not a token',
      { message: 'm', operationId: 'a b' },
    ],
    ['an empty operationId', { message: 'm', operationId: '' }],
  ])('git:commit refuses %s without running git', async (_label, params) => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    await expect(getHandler(rpc, 'git:commit')(params)).resolves.toEqual({
      success: false,
      error: 'Invalid commit request.',
    });
    expect(gitInfo.commit).not.toHaveBeenCalled();
  });

  it('git:stage forwards LOCKED with the fixed message', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const locked = {
      success: false,
      code: 'LOCKED' as const,
      error: 'Another git process is using this repository.',
    };
    gitInfo.stageFiles.mockResolvedValueOnce(locked);

    await expect(
      getHandler(rpc, 'git:stage')({ paths: ['a.txt'] }),
    ).resolves.toEqual(locked);
  });
});

// ===========================================================================
// git:discard — workspaceRoot scoping guard for a destructive operation
// ===========================================================================

describe('git:discard handler workspace scoping', () => {
  it('rejects an unregistered workspaceRoot instead of falling back to the active folder', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:discard');

    await expect(
      handler({ paths: ['src/main.ts'], workspaceRoot: '/elsewhere' }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo.discardChanges).not.toHaveBeenCalled();
  });

  it('forwards worktreeOnly only when the caller asks for it', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:discard');

    await handler({ paths: ['a.txt'] });
    await handler({ paths: ['a.txt', 'b.txt'], worktreeOnly: true });

    expect(gitInfo.discardChanges).toHaveBeenNthCalledWith(
      1,
      '/workspace',
      ['a.txt'],
      { worktreeOnly: false },
    );
    expect(gitInfo.discardChanges).toHaveBeenNthCalledWith(
      2,
      '/workspace',
      ['a.txt', 'b.txt'],
      { worktreeOnly: true },
    );
  });

  it('refuses a non-boolean worktreeOnly without discarding', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    const result = (await getHandler(
      rpc,
      'git:discard',
    )({ paths: ['a.txt'], worktreeOnly: 'yes' })) as { success: boolean };

    expect(result.success).toBe(false);
    expect(gitInfo.discardChanges).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// Worktree RPCs — workspaceRoot scoping (TASK_2026_576 RC10)
// ===========================================================================

describe('worktree handlers workspace scoping', () => {
  it('git:worktrees lists the active workspace when no workspaceRoot is given', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    await getHandler(rpc, 'git:worktrees')(undefined);

    expect(gitInfo.getWorktrees).toHaveBeenCalledWith('/workspace');
  });

  it('git:worktrees lists the registered folder named in workspaceRoot', async () => {
    const { handlers, rpc, workspace, gitInfo } = buildSuite();
    workspace.getWorkspaceFolders.mockReturnValue(['/workspace', '/other']);
    handlers.register();

    await getHandler(rpc, 'git:worktrees')({ workspaceRoot: '/other' });

    expect(gitInfo.getWorktrees).toHaveBeenCalledWith('/other');
  });

  // Review #7: a stalled host must never publish "no worktrees".
  it('git:worktrees fails, rather than answering an empty list, when the listing fails', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    gitInfo.getWorktrees.mockRejectedValue(
      new Error('git worktree list timed out after 10000ms'),
    );
    handlers.register();

    await expect(getHandler(rpc, 'git:worktrees')(undefined)).rejects.toThrow(
      'timed out',
    );
  });

  it('git:worktrees rejects an unregistered workspaceRoot', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    await expect(
      getHandler(rpc, 'git:worktrees')({ workspaceRoot: '/elsewhere' }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    // The root check lists the open folder's worktrees; the refused root
    // itself is never listed.
    expect(gitInfo.getWorktrees).not.toHaveBeenCalledWith('/elsewhere');
  });

  it('git:worktrees returns an empty list and warns for malformed params', async () => {
    const { handlers, rpc, gitInfo, logger } = buildSuite();
    handlers.register();

    const result = await getHandler(
      rpc,
      'git:worktrees',
    )({ workspaceRoot: 42 });

    expect(result).toEqual({ worktrees: [] });
    expect(gitInfo.getWorktrees).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      '[GitRpc] git:worktrees called with invalid params',
    );
  });

  it('git:addWorktree runs in the registered folder named in workspaceRoot', async () => {
    const { handlers, rpc, workspace, gitInfo } = buildSuite();
    workspace.getWorkspaceFolders.mockReturnValue(['/workspace', '/other']);
    handlers.register();

    await getHandler(
      rpc,
      'git:addWorktree',
    )({ branch: 'feature', workspaceRoot: '/other' });

    expect(gitInfo.addWorktree).toHaveBeenCalledWith('/other', {
      branch: 'feature',
      path: undefined,
      createBranch: undefined,
    });
  });

  it('git:addWorktree rejects an unregistered workspaceRoot', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    await expect(
      getHandler(
        rpc,
        'git:addWorktree',
      )({ branch: 'feature', workspaceRoot: '/elsewhere' }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo.addWorktree).not.toHaveBeenCalled();
  });

  it('git:removeWorktree runs in the registered folder named in workspaceRoot', async () => {
    const { handlers, rpc, workspace, gitInfo } = buildSuite();
    workspace.getWorkspaceFolders.mockReturnValue(['/workspace', '/other']);
    handlers.register();

    await getHandler(
      rpc,
      'git:removeWorktree',
    )({ path: '/other/.claude-worktrees/a', workspaceRoot: '/other' });

    expect(gitInfo.removeWorktree).toHaveBeenCalledWith(
      '/other',
      '/other/.claude-worktrees/a',
      undefined,
    );
  });

  it('git:removeWorktree rejects an unregistered workspaceRoot', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    await expect(
      getHandler(
        rpc,
        'git:removeWorktree',
      )({ path: '/elsewhere/wt', workspaceRoot: '/elsewhere' }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });
    expect(gitInfo.removeWorktree).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// git:checkout
// ===========================================================================

describe('git:checkout handler', () => {
  it('returns { success: false } when workspace root is null', async () => {
    const { handlers, rpc } = buildSuite(null);
    handlers.register();
    const handler = getHandler(rpc, 'git:checkout');

    const result = (await handler({ branch: 'main' })) as { success: boolean };

    expect(result.success).toBe(false);
  });

  it('returns { success: false, error } when branch param is blank', async () => {
    const { handlers, rpc } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:checkout');

    const result = (await handler({ branch: '   ' })) as {
      success: boolean;
      error?: string;
    };

    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('returns { success: false, error } when branch param is missing', async () => {
    const { handlers, rpc } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:checkout');

    const result = (await handler({})) as { success: boolean; error?: string };

    expect(result.success).toBe(false);
  });

  it('passes the dirty flag through from GitInfoService', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:checkout');

    gitInfo.checkout.mockResolvedValueOnce({ success: false, dirty: true });

    const result = (await handler({ branch: 'feat/x', force: false })) as {
      success: boolean;
      dirty?: boolean;
    };

    expect(result.success).toBe(false);
    expect(result.dirty).toBe(true);
  });

  it('passes force=true to gitInfo.checkout when caller provides it', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:checkout');

    await handler({ branch: 'feat/x', force: true });

    expect(gitInfo.checkout).toHaveBeenCalledWith(
      '/workspace',
      'feat/x',
      undefined,
      true,
      { stash: undefined, track: undefined },
    );
  });

  it('checks the discarded files only for a remote device', async () => {
    const root = await fs.mkdtemp(path.join(tmpdir(), 'git-switch-'));
    try {
      await fs.writeFile(path.join(root, '.env'), 'EXAMPLE=local');
      await fs.writeFile(path.join(root, 'notes.md'), 'example-notes');
      const { handlers, rpc, gitInfo } = buildSuite(root);
      handlers.register();
      const handler = getHandler(rpc, 'git:checkout');

      await runWithRpcSource(
        { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
        () => handler({ branch: 'feat/x', force: true }),
      );

      const authorize = gitInfo.checkout.mock.calls[0][4]?.authorizeDiscard;
      await expect(authorize?.(['notes.md'])).resolves.toBeUndefined();
      await expect(authorize?.(['notes.md', '.env'])).rejects.toThrow(
        REMOTE_FILE_REFUSAL_MESSAGE,
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('passes stash and track through to gitInfo.checkout', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:checkout');

    await handler({ branch: 'origin/feat', stash: true, track: true });

    expect(gitInfo.checkout).toHaveBeenCalledWith(
      '/workspace',
      'origin/feat',
      undefined,
      undefined,
      { stash: true, track: true },
    );
  });

  it('returns a dirty refusal with conflictingPaths unchanged', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:checkout');
    gitInfo.checkout.mockResolvedValueOnce({
      success: false,
      dirty: true,
      conflictingPaths: ['src/a.ts'],
    });

    const result = await handler({ branch: 'feat/x' });

    expect(result).toEqual({
      success: false,
      dirty: true,
      conflictingPaths: ['src/a.ts'],
    });
  });
});

// ===========================================================================
// git:stashList
// ===========================================================================

describe('git:stashList handler', () => {
  it('returns empty result when workspace root is null', async () => {
    const { handlers, rpc } = buildSuite(null);
    handlers.register();
    const handler = getHandler(rpc, 'git:stashList');

    const result = (await handler({})) as { count: number; entries: unknown[] };

    expect(result.count).toBe(0);
    expect(result.entries).toEqual([]);
  });

  it('delegates to gitInfo.stashList', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:stashList');

    const stashResult = {
      count: 2,
      entries: [
        {
          index: 0,
          hash: '1111111111111111111111111111111111111111',
          message: 'WIP on main',
          ref: 'stash@{0}',
        },
        {
          index: 1,
          hash: '2222222222222222222222222222222222222222',
          message: 'WIP on feat',
          ref: 'stash@{1}',
        },
      ],
    };
    gitInfo.stashList.mockResolvedValueOnce(stashResult);

    const result = (await handler({})) as { count: number };

    expect(gitInfo.stashList).toHaveBeenCalledWith('/workspace');
    expect(result.count).toBe(2);
  });
});

// ===========================================================================
// git:tags
// ===========================================================================

describe('git:tags handler', () => {
  it('delegates to gitInfo.getTags with limit param', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:tags');

    gitInfo.getTags.mockResolvedValueOnce({ tags: [] });

    await handler({ limit: 10 });

    expect(gitInfo.getTags).toHaveBeenCalledWith('/workspace', 10);
  });

  it('returns empty tags when workspace root is null', async () => {
    const { handlers, rpc } = buildSuite(null);
    handlers.register();
    const handler = getHandler(rpc, 'git:tags');

    const result = (await handler({})) as { tags: unknown[] };

    expect(result.tags).toEqual([]);
  });
});

// ===========================================================================
// git:remotes
// ===========================================================================

describe('git:remotes handler', () => {
  it('delegates to gitInfo.getRemotes', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:remotes');

    const remotesResult = {
      remotes: [
        {
          name: 'origin',
          fetchUrl: 'https://github.com/user/repo.git',
          pushUrl: 'https://github.com/user/repo.git',
        },
      ],
    };
    gitInfo.getRemotes.mockResolvedValueOnce(remotesResult);

    const result = (await handler({})) as { remotes: unknown[] };

    expect(gitInfo.getRemotes).toHaveBeenCalledWith('/workspace');
    expect(result.remotes).toHaveLength(1);
  });

  it('returns empty remotes when workspace root is null', async () => {
    const { handlers, rpc } = buildSuite(null);
    handlers.register();
    const handler = getHandler(rpc, 'git:remotes');

    const result = (await handler({})) as { remotes: unknown[] };

    expect(result.remotes).toEqual([]);
  });
});

// ===========================================================================
// git:lastCommit
// ===========================================================================

describe('git:lastCommit handler', () => {
  it('delegates to gitInfo.getLastCommit with ref param', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:lastCommit');

    const commitResult = {
      hash: 'abc123',
      shortHash: 'abc123',
      subject: 'feat: new feature',
      body: '',
      author: 'Dev',
      authorEmail: 'dev@example.com',
      time: 1700000000000,
    };
    gitInfo.getLastCommit.mockResolvedValueOnce(commitResult);

    const result = (await handler({ ref: 'HEAD~1' })) as { subject: string };

    expect(gitInfo.getLastCommit).toHaveBeenCalledWith('/workspace', 'HEAD~1');
    expect(result.subject).toBe('feat: new feature');
  });

  it('returns empty result when workspace root is null', async () => {
    const { handlers, rpc } = buildSuite(null);
    handlers.register();
    const handler = getHandler(rpc, 'git:lastCommit');

    const result = (await handler({})) as { hash: string };

    expect(result.hash).toBe('');
  });
});

// ===========================================================================
// git:diffFile (TASK_2026_173)
// ===========================================================================

describe('git:diffFile handler', () => {
  it('delegates to gitInfo.diffFile with the file system provider', async () => {
    const { handlers, rpc, gitInfo, fileSystem } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:diffFile');

    await handler({
      workspaceRoot: '/workspace',
      path: 'src/a.ts',
      comparison: 'staged',
    });

    expect(gitInfo.diffFile).toHaveBeenCalledWith(
      '/workspace',
      { path: 'src/a.ts', comparison: 'staged', originalPath: undefined },
      fileSystem,
    );
  });

  it('forwards originalPath so a staged rename diffs against its source', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:diffFile');

    await handler({
      path: 'src/new-name.ts',
      comparison: 'staged',
      originalPath: 'src/old-name.ts',
    });

    expect(gitInfo.diffFile).toHaveBeenCalledWith(
      '/workspace',
      {
        path: 'src/new-name.ts',
        comparison: 'staged',
        originalPath: 'src/old-name.ts',
      },
      expect.anything(),
    );
  });

  it('rejects malformed params without invoking git', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:diffFile');

    const result = (await handler({
      path: 'src/a.ts',
      comparison: 'head-to-worktree',
    })) as { original: { outcome: string; code: string } };

    expect(gitInfo.diffFile).not.toHaveBeenCalled();
    expect(result.original.outcome).toBe('error');
  });

  it('returns a not-a-repo error result when no workspace is open', async () => {
    const { handlers, rpc, gitInfo } = buildSuite(null);
    handlers.register();
    const handler = getHandler(rpc, 'git:diffFile');

    const result = (await handler({
      path: 'src/a.ts',
      comparison: 'worktree',
    })) as {
      original: { outcome: string; code: string };
      modified: { outcome: string };
      snapshotToken: string;
    };

    expect(gitInfo.diffFile).not.toHaveBeenCalled();
    expect(result.original.outcome).toBe('error');
    expect(result.original.code).toBe('not-a-repo');
    expect(result.modified.outcome).toBe('error');
    expect(result.snapshotToken).toBe('');
  });

  it('maps a thrown path-validation rejection to an error result, not a fault', async () => {
    const { handlers, rpc, gitInfo, logger } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:diffFile');

    gitInfo.diffFile.mockRejectedValueOnce(
      new Error(`Path traversal detected: "../etc/passwd" contains '..'`),
    );

    const result = (await handler({
      path: '../etc/passwd',
      comparison: 'worktree',
    })) as { original: { outcome: string; message: string } };

    expect(result.original.outcome).toBe('error');
    expect(result.original.message).not.toContain('..');
    expect(logger.error).toHaveBeenCalled();
  });
});

// ===========================================================================
// git:applyHunks (TASK_2026_173 D2)
//
// The service owns every safety decision; these cover the RPC boundary only:
// Zod-before-git, the registered-folder guard, and sanitized failures.
// ===========================================================================

describe('git:applyHunks handler', () => {
  const validParams = {
    workspaceRoot: '/workspace',
    path: 'src/a.ts',
    comparison: 'worktree' as const,
    operation: 'stage' as const,
    hunkIndices: [0, 2],
    snapshotToken: 'token',
  };

  it('delegates to gitInfo.applyHunks with the file system provider', async () => {
    const { handlers, rpc, gitInfo, fileSystem } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:applyHunks');

    const result = await handler(validParams);

    expect(gitInfo.applyHunks).toHaveBeenCalledWith(
      '/workspace',
      {
        path: 'src/a.ts',
        originalPath: undefined,
        comparison: 'worktree',
        operation: 'stage',
        hunkIndices: [0, 2],
        snapshotToken: 'token',
      },
      fileSystem,
    );
    expect(result).toEqual({ success: true, snapshotToken: 'token-2' });
  });

  it('forwards originalPath so a staged rename applies against its source', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:applyHunks');

    await handler({
      ...validParams,
      comparison: 'staged',
      operation: 'unstage',
      originalPath: 'src/old-name.ts',
    });

    expect(gitInfo.applyHunks).toHaveBeenCalledWith(
      '/workspace',
      expect.objectContaining({ originalPath: 'src/old-name.ts' }),
      expect.anything(),
    );
  });

  it.each([
    ['an unknown operation', { ...validParams, operation: 'obliterate' }],
    [
      'an unknown comparison',
      { ...validParams, comparison: 'head-to-worktree' },
    ],
    ['an empty hunk selection', { ...validParams, hunkIndices: [] }],
    ['a negative hunk ordinal', { ...validParams, hunkIndices: [-1] }],
    ['a fractional hunk ordinal', { ...validParams, hunkIndices: [1.5] }],
    ['an empty snapshot token', { ...validParams, snapshotToken: '' }],
    ['a missing snapshot token', { ...validParams, snapshotToken: undefined }],
    ['an empty path', { ...validParams, path: '' }],
  ])('rejects %s without invoking git', async (_label, params) => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:applyHunks');

    const result = (await handler(params)) as {
      success: boolean;
      code: string;
    };

    expect(gitInfo.applyHunks).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.code).toBe('UNKNOWN');
  });

  it('refuses an unregistered workspace folder without invoking git', async () => {
    const { handlers, rpc, gitInfo, logger } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:applyHunks');

    await expect(
      handler({ ...validParams, workspaceRoot: '/somewhere/else' }),
    ).rejects.toMatchObject({ errorCode: 'GIT_ROOT_UNAVAILABLE' });

    expect(gitInfo.applyHunks).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('returns NOT_A_REPO when no root is named and no workspace is open', async () => {
    const { handlers, rpc, gitInfo } = buildSuite(null);
    handlers.register();
    const handler = getHandler(rpc, 'git:applyHunks');

    const result = (await handler({
      ...validParams,
      workspaceRoot: undefined,
    })) as { code: string };

    expect(gitInfo.applyHunks).not.toHaveBeenCalled();
    expect(result.code).toBe('NOT_A_REPO');
  });

  it('rejects a named root when no workspace is open', async () => {
    const { handlers, rpc, gitInfo } = buildSuite(null);
    handlers.register();
    const handler = getHandler(rpc, 'git:applyHunks');

    await expect(handler(validParams)).rejects.toMatchObject({
      errorCode: 'GIT_ROOT_UNAVAILABLE',
    });
    expect(gitInfo.applyHunks).not.toHaveBeenCalled();
  });

  it('maps a thrown rejection to a sanitized failure, not a transport fault', async () => {
    const { handlers, rpc, gitInfo, logger } = buildSuite();
    handlers.register();
    const handler = getHandler(rpc, 'git:applyHunks');

    gitInfo.applyHunks.mockRejectedValueOnce(
      new Error(
        `Path traversal detected: "../etc/passwd" contains '..' segments`,
      ),
    );

    const result = (await handler(validParams)) as {
      success: boolean;
      code: string;
      message: string;
      snapshotToken?: string;
    };

    expect(result.success).toBe(false);
    expect(result.code).toBe('UNKNOWN');
    expect(result.message).not.toContain('..');
    expect(result.message).not.toContain('passwd');
    // A failure must never look like a fresh snapshot to the caller.
    expect(result.snapshotToken).toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });
});

// ===========================================================================
// git:commit with an operationId — live, throttled hook output (Component 30)
// ===========================================================================

describe('git:commit live output (TASK_2026_576 Component 30)', () => {
  type CommitOptions = {
    operationId?: string;
    onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void;
  };

  afterEach(() => {
    jest.useRealTimers();
  });

  it('forwards the operationId and an onOutput callback to the service', async () => {
    const { handlers, rpc, gitInfo } = buildSuite();
    handlers.register();

    await getHandler(
      rpc,
      'git:commit',
    )({
      message: 'feat: x',
      operationId: 'op-1',
    });

    expect(gitInfo.commit).toHaveBeenCalledWith(
      '/workspace',
      'feat: x',
      expect.objectContaining({
        operationId: 'op-1',
        onOutput: expect.any(Function),
      }),
    );
  });

  it('pushes the hook output as git:operationOutput, flushed before the result returns', async () => {
    jest.useFakeTimers();
    const { handlers, rpc, gitInfo, webviewManager } = buildSuite();
    handlers.register();
    gitInfo.commit.mockImplementationOnce(
      async (_root: string, _message: string, options?: CommitOptions) => {
        options?.onOutput?.('stdout', 'lint: 1\n');
        options?.onOutput?.('stdout', 'lint: 2\n');
        options?.onOutput?.('stderr', 'warning\n');
        return { success: true, commitHash: 'abc1234', subject: 'feat: x' };
      },
    );

    // No timer is advanced: whatever reached the webview did so through the
    // final flush, before the handler resolved.
    const result = await getHandler(
      rpc,
      'git:commit',
    )({
      message: 'feat: x',
      operationId: 'op-1',
    });

    expect(result).toEqual({
      success: true,
      commitHash: 'abc1234',
      subject: 'feat: x',
    });
    expect(webviewManager.broadcastMessage.mock.calls).toEqual([
      [
        'git:operationOutput',
        { operationId: 'op-1', stream: 'stdout', chunk: 'lint: 1\nlint: 2\n' },
      ],
      [
        'git:operationOutput',
        { operationId: 'op-1', stream: 'stderr', chunk: 'warning\n' },
      ],
    ]);
  });

  it('still flushes, and still returns the failure, when the commit is refused', async () => {
    const { handlers, rpc, gitInfo, webviewManager } = buildSuite();
    handlers.register();
    const failure = {
      success: false,
      code: 'HOOK_FAILED' as const,
      hookOutput: 'nope\n',
      error: 'A git hook rejected the commit (exit code 1).',
    };
    gitInfo.commit.mockImplementationOnce(
      async (_root: string, _message: string, options?: CommitOptions) => {
        options?.onOutput?.('stderr', 'nope\n');
        return failure;
      },
    );

    await expect(
      getHandler(rpc, 'git:commit')({ message: 'm', operationId: 'op-2' }),
    ).resolves.toEqual(failure);
    expect(webviewManager.broadcastMessage).toHaveBeenCalledWith(
      'git:operationOutput',
      { operationId: 'op-2', stream: 'stderr', chunk: 'nope\n' },
    );
  });

  it('a failed broadcast is logged and does not fail the commit', async () => {
    const { handlers, rpc, gitInfo, webviewManager, logger } = buildSuite();
    handlers.register();
    webviewManager.broadcastMessage.mockRejectedValue(new Error('gone'));
    gitInfo.commit.mockImplementationOnce(
      async (_root: string, _message: string, options?: CommitOptions) => {
        options?.onOutput?.('stdout', 'x');
        return { success: true, commitHash: 'abc1234', subject: 'm' };
      },
    );

    await expect(
      getHandler(rpc, 'git:commit')({ message: 'm', operationId: 'op-3' }),
    ).resolves.toMatchObject({ success: true });
    expect(logger.error).toHaveBeenCalledWith(
      '[GitRpc] Failed to broadcast git:operationOutput',
      expect.any(Error),
    );
  });

  it('logs a failing broadcast once per operation, not once per push', async () => {
    const { handlers, rpc, gitInfo, webviewManager, logger } = buildSuite();
    handlers.register();
    webviewManager.broadcastMessage.mockRejectedValue(new Error('gone'));
    gitInfo.commit.mockImplementationOnce(
      async (_root: string, _message: string, options?: CommitOptions) => {
        options?.onOutput?.('stdout', 'x');
        options?.onOutput?.('stderr', 'y');
        options?.onOutput?.('stdout', 'z');
        return { success: true, commitHash: 'abc1234', subject: 'm' };
      },
    );

    await getHandler(rpc, 'git:commit')({ message: 'm', operationId: 'op-4' });

    const pushes = webviewManager.broadcastMessage.mock.calls.filter(
      ([type]) => type === 'git:operationOutput',
    );
    expect(pushes.length).toBeGreaterThan(1);
    const failureLogs = logger.error.mock.calls.filter(
      ([message]) =>
        message === '[GitRpc] Failed to broadcast git:operationOutput',
    );
    expect(failureLogs).toHaveLength(1);
  });
});

describe('remote git file reads', () => {
  const remote = {
    kind: 'remote',
    deviceId: 'device-a',
    clientId: 'client-a',
  } as const;
  let root: string;
  let suite: Suite;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(tmpdir(), 'git-policy-'));
    await fs.mkdir(path.join(root, '.git'));
    await fs.writeFile(path.join(root, '.git/config'), 'example-config-value');
    await fs.writeFile(path.join(root, 'notes.md'), 'example-notes');
    suite = buildSuite(root);
    suite.handlers.register();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = { path: 'notes.md', comparison: 'worktree' } as const;
  function expectDiffRefusal(result: unknown) {
    expect(result).toMatchObject({
      original: { outcome: 'error', message: REMOTE_FILE_REFUSAL_MESSAGE },
      modified: { outcome: 'error', message: REMOTE_FILE_REFUSAL_MESSAGE },
      patch: null,
      hunks: [],
      snapshotToken: '',
    });
  }
  function unwrapReadBytes(read: unknown): Buffer | null {
    const candidate =
      read && typeof read === 'object' && 'bytes' in read
        ? (read as { bytes: unknown }).bytes
        : read;
    return Buffer.isBuffer(candidate) ? candidate : null;
  }
  function useReader() {
    suite.gitInfo.diffFile.mockImplementation(
      async (workspace, params, _provider, options) => {
        const read = await options?.readWorktreeFile(
          path.join(workspace, params.path),
          workspace,
        );
        const bytes = unwrapReadBytes(read);
        return {
          path: params.path,
          originalPath: params.originalPath ?? params.path,
          comparison: params.comparison,
          original: { outcome: 'content', content: 'example-original' },
          modified: {
            outcome: 'content',
            content: bytes ? bytes.toString() : '',
          },
          originalRef: { kind: 'index' },
          modifiedRef: { kind: 'worktree' },
          patch: null,
          hunks: [],
          snapshotToken: 'example-snapshot',
        };
      },
    );
  }
  it('refuses a derived root linked to a listed directory', async () => {
    const linkedRoot = path.join(root, 'derived');
    await fs.symlink(path.join(root, '.git'), linkedRoot);
    const roots = (
      suite.handlers as unknown as {
        roots: { resolve: (...args: unknown[]) => Promise<string> };
      }
    ).roots;
    jest.spyOn(roots, 'resolve').mockResolvedValue(linkedRoot);
    expectDiffRefusal(
      await runWithRpcSource(remote, () =>
        getHandler(
          suite.rpc,
          'git:diffFile',
        )({ path: 'config', comparison: 'worktree' }),
      ),
    );
    expect(suite.gitInfo.diffFile).not.toHaveBeenCalled();
    await runWithRpcSource({ kind: 'desktop' }, () =>
      getHandler(
        suite.rpc,
        'git:diffFile',
      )({ path: 'config', comparison: 'worktree' }),
    );
    expect(suite.gitInfo.diffFile).toHaveBeenCalled();
  });
  it('returns an absent worktree side for an ordinary deleted file', async () => {
    await fs.unlink(path.join(root, 'notes.md'));
    suite.gitInfo.diffFile.mockImplementation(
      async (workspace, params, _provider, options) => {
        expect(
          await options?.readWorktreeFile(
            path.join(workspace, params.path),
            workspace,
          ),
        ).toBeNull();
        return {
          path: params.path,
          originalPath: params.path,
          patch: null,
        } as GitDiffFileResult;
      },
    );
    const result = await runWithRpcSource(remote, () =>
      getHandler(suite.rpc, 'git:diffFile')(request),
    );
    expect(result).toMatchObject({ path: 'notes.md' });
    expect(suite.gitInfo.diffFile).toHaveBeenCalled();
  });
  it('refuses a worktree file with multiple links', async () => {
    try {
      await fs.link(path.join(root, 'notes.md'), path.join(root, 'second.md'));
    } catch (error) {
      if (
        ['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        return;
      throw error;
    }
    useReader();
    expectDiffRefusal(
      await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:diffFile')(request),
      ),
    );
  });
  it.each([
    { ...request, path: '.env' },
    { ...request, path: '.git/config' },
    { ...request, path: '.env', comparison: 'staged' },
    { ...request, originalPath: '.env' },
    { ...request, path: '.ptah/session.txt' },
  ])('refuses a listed diff pair %j before calling git', async (params) => {
    expectDiffRefusal(
      await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:diffFile')(params),
      ),
    );
    expect(suite.gitInfo.diffFile).not.toHaveBeenCalled();
    await runWithRpcSource({ kind: 'desktop' }, () =>
      getHandler(suite.rpc, 'git:diffFile')(params),
    );
    expect(suite.gitInfo.diffFile).toHaveBeenCalledWith(
      root,
      params,
      suite.fileSystem,
    );
  });
  it('uses the same refusal for existing and absent listed files', async () => {
    const invoke = () =>
      runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:diffFile')({ ...request, path: '.env' }),
      );
    const absent = await invoke();
    await fs.writeFile(path.join(root, '.env'), 'example-token-value');
    expect(await invoke()).toEqual(absent);
    expect(suite.gitInfo.diffFile).not.toHaveBeenCalled();
  });
  it('refuses a link to a listed real path before calling git', async () => {
    await fs.unlink(path.join(root, 'notes.md'));
    await fs.symlink('.git/config', path.join(root, 'notes.md'));
    expectDiffRefusal(
      await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:diffFile')(request),
      ),
    );
    expect(suite.gitInfo.diffFile).not.toHaveBeenCalled();
  });
  it('reads a normal worktree file through its verified handle', async () => {
    useReader();
    expect(
      await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:diffFile')(request),
      ),
    ).toMatchObject({
      modified: { outcome: 'content', content: 'example-notes' },
    });
    expect(suite.fileSystem.readFileBytes).not.toHaveBeenCalled();
  });
  it('refuses a link introduced after the initial path check', async () => {
    useReader();
    const open = fs.open;
    jest
      .spyOn(fs, 'open')
      .mockImplementationOnce(async (...args: Parameters<typeof fs.open>) => {
        await fs.unlink(path.join(root, 'notes.md'));
        await fs.symlink('.git/config', path.join(root, 'notes.md'));
        return open(...args);
      });
    expectDiffRefusal(
      await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:diffFile')(request),
      ),
    );
  });
  it('refuses an identity mismatch and closes the opened handle without reading', async () => {
    useReader();
    const open = fs.open;
    let close: jest.SpyInstance | undefined;
    let read: jest.SpyInstance | undefined;
    jest
      .spyOn(fs, 'open')
      .mockImplementationOnce(async (...args: Parameters<typeof fs.open>) => {
        const handle = await open(...args);
        close = jest.spyOn(handle, 'close');
        read = jest.spyOn(handle, 'read');
        await fs.rename(
          path.join(root, 'notes.md'),
          path.join(root, 'previous.md'),
        );
        await fs.writeFile(path.join(root, 'notes.md'), 'example-replacement');
        return handle;
      });
    expectDiffRefusal(
      await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:diffFile')(request),
      ),
    );
    expect(close).toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
  it('preserves the worktree size cap without reading oversized bytes', async () => {
    const handle = await fs.open(path.join(root, 'notes.md'), 'r+');
    await handle.truncate(GIT_DIFF_MAX_SIDE_BYTES + 1);
    await handle.close();
    const open = fs.open;
    let read: jest.SpyInstance | undefined;
    jest
      .spyOn(fs, 'open')
      .mockImplementationOnce(async (...args: Parameters<typeof fs.open>) => {
        const opened = await open(...args);
        read = jest.spyOn(opened, 'read');
        return opened;
      });
    suite.gitInfo.diffFile.mockImplementationOnce(
      async (workspace, params, _provider, options) => {
        expect(
          await options?.readWorktreeFile(
            path.join(workspace, params.path),
            workspace,
          ),
        ).toEqual({
          outcome: 'too-large',
          byteLength: GIT_DIFF_MAX_SIDE_BYTES + 1,
        });
        return {
          path: params.path,
          originalPath: params.path,
          comparison: params.comparison,
          original: { outcome: 'absent' },
          modified: {
            outcome: 'too-large',
            byteLength: GIT_DIFF_MAX_SIDE_BYTES + 1,
          },
          originalRef: { kind: 'absent' },
          modifiedRef: { kind: 'worktree' },
          patch: null,
          hunks: [],
          snapshotToken: 'example-snapshot',
        };
      },
    );
    expect(
      await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:diffFile')(request),
      ),
    ).toMatchObject({ modified: { outcome: 'too-large' }, patch: null });
    expect(read).not.toHaveBeenCalled();
  });

  (process.platform === 'win32' ? it.skip : it)(
    'refuses a named pipe without waiting for a writer',
    async () => {
      const pipe = path.join(root, 'pipe.md');
      execFileSync('mkfifo', [pipe]);
      useReader();
      let timer: NodeJS.Timeout | undefined;
      try {
        expectDiffRefusal(
          await Promise.race([
            runWithRpcSource(remote, () =>
              getHandler(
                suite.rpc,
                'git:diffFile',
              )({ path: 'pipe.md', comparison: 'worktree' }),
            ),
            new Promise((resolve) => {
              timer = setTimeout(() => resolve('timed out'), 2_000);
            }),
          ]),
        );
      } finally {
        clearTimeout(timer);
        // A short-lived writer releases a reader that is still waiting.
        closeSync(openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK));
      }
    },
  );

  (process.platform === 'win32' ? it.skip : it)(
    'still reads a link to an ordinary file inside the folder',
    async () => {
      await fs.symlink('notes.md', path.join(root, 'link.md'));
      let observedKind: string | undefined;
      suite.gitInfo.diffFile.mockImplementationOnce(
        async (workspace, params, _provider, options) => {
          const read = await options?.readWorktreeFile(
            path.join(workspace, params.path),
            workspace,
          );
          if (read && typeof read === 'object' && 'kind' in read) {
            observedKind = read.kind;
          }
          const bytes = unwrapReadBytes(read);
          return {
            path: params.path,
            originalPath: params.originalPath ?? params.path,
            comparison: params.comparison,
            original: { outcome: 'content', content: 'example-original' },
            modified: {
              outcome: 'content',
              content: bytes ? bytes.toString() : '',
            },
            originalRef: { kind: 'index' },
            modifiedRef: { kind: 'worktree' },
            patch: null,
            hunks: [],
            snapshotToken: 'example-snapshot',
          };
        },
      );
      expect(
        await runWithRpcSource(remote, () =>
          getHandler(
            suite.rpc,
            'git:diffFile',
          )({ path: 'link.md', comparison: 'worktree' }),
        ),
      ).toMatchObject({ modified: { content: 'example-notes' } });
      expect(observedKind).toBe('link');
    },
  );

  (process.platform === 'win32' ? it.skip : it)(
    'refuses a remote diff when a file is swapped for a link between read and check, leaving desktop unchanged',
    async () => {
      const repoRoot = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'git-rpc-link-swap-')),
      );
      try {
        const git = (...args: string[]) =>
          execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
        git('init', '-q');
        git('config', 'user.name', 'Example');
        git('config', 'user.email', 'user@example.com');
        const notesPath = path.join(repoRoot, 'notes.md');
        const secretPath = path.join(repoRoot, 'secret.txt');
        await fs.writeFile(notesPath, 'one\ntwo\n');
        await fs.writeFile(secretPath, 'example-secret-value\n');
        git('add', 'notes.md', 'secret.txt');
        git('commit', '-qm', 'initial');
        await fs.writeFile(notesPath, 'one\ntwo-edited\n');

        const realSuite = buildSuite(repoRoot);
        const realGitInfo = new GitInfoService(
          realSuite.logger as unknown as Logger,
        );
        realSuite.fileSystem.exists.mockImplementation(async (target) => {
          try {
            await fs.stat(target);
            return true;
          } catch {
            return false;
          }
        });
        realSuite.fileSystem.readFileBytes.mockImplementation(
          async (target) => new Uint8Array(await fs.readFile(target)),
        );
        const realHandlers = new GitRpcHandlers(
          realSuite.logger as unknown as Logger,
          realSuite.rpc as unknown as RpcHandler,
          realSuite.workspace as unknown as IWorkspaceProvider,
          realGitInfo,
          realSuite.webviewManager as unknown as WebviewManager,
          realSuite.fileSystem as unknown as IFileSystemProvider,
        );
        realHandlers.register();

        const internalGitInfo = realGitInfo as unknown as {
          readBlob: (
            workspacePath: string,
            revision: string,
            filePath: string,
          ) => Promise<unknown>;
        };
        const readBlob = internalGitInfo.readBlob.bind(realGitInfo);
        jest
          .spyOn(internalGitInfo, 'readBlob')
          .mockImplementationOnce(async (...args) => {
            const blob = await readBlob(...args);
            await fs.unlink(notesPath);
            await fs.symlink('secret.txt', notesPath);
            return blob;
          });

        const remoteResult = await runWithRpcSource(remote, () =>
          getHandler(
            realSuite.rpc,
            'git:diffFile',
          )({
            path: 'notes.md',
            comparison: 'worktree',
            workspaceRoot: repoRoot,
          }),
        );
        expectDiffRefusal(remoteResult);
        expect(realSuite.logger.error).not.toHaveBeenCalled();

        const desktopResult = await runWithRpcSource({ kind: 'desktop' }, () =>
          getHandler(
            realSuite.rpc,
            'git:diffFile',
          )({
            path: 'notes.md',
            comparison: 'worktree',
            workspaceRoot: repoRoot,
          }),
        );
        expect(desktopResult).toMatchObject({
          path: 'notes.md',
          modified: { outcome: 'content', content: 'example-secret-value\n' },
          patch: expect.stringContaining('120000'),
        });
      } finally {
        await fs.rm(repoRoot, { recursive: true, force: true });
      }
    },
  );

  it('refuses a remote diff of the task registry but not of its neighbour', async () => {
    const specs = path.join(root, '.ptah', 'specs');
    await fs.mkdir(specs, { recursive: true });
    await fs.writeFile(path.join(specs, 'registry.md'), 'example-title');
    await fs.writeFile(path.join(specs, 'README.md'), 'example-readme');
    useReader();
    const diff = (kind: typeof remote | { kind: 'desktop' }, name: string) =>
      runWithRpcSource(kind, () =>
        getHandler(
          suite.rpc,
          'git:diffFile',
        )({ path: `.ptah/specs/${name}`, comparison: 'worktree' }),
      );
    expectDiffRefusal(await diff(remote, 'registry.md'));
    expect(suite.gitInfo.diffFile).not.toHaveBeenCalled();
    expect(await diff(remote, 'README.md')).toMatchObject({
      modified: { outcome: 'content', content: 'example-readme' },
    });
    suite.gitInfo.diffFile.mockClear();
    await diff({ kind: 'desktop' }, 'registry.md');
    expect(suite.gitInfo.diffFile).toHaveBeenCalledTimes(1);
  });

  describe('logging of a failed remote diff', () => {
    const diff = () =>
      runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:diffFile')(request),
      );
    const failure = () =>
      Object.assign(
        new Error(`EIO: example-notes, open '${path.join(root, 'notes.md')}'`),
        { code: 'EIO' },
      );
    function expectOneFixedLog() {
      expect(suite.logger.error.mock.calls).toEqual([
        ['[GitRpc] git:diffFile failed for a remote caller', { code: 'EIO' }],
      ]);
      expect(suite.logger.warn).not.toHaveBeenCalled();
    }

    it('logs an unexpected git error once without its text', async () => {
      suite.gitInfo.diffFile.mockRejectedValue(failure());
      expectDiffRefusal(await diff());
      expectOneFixedLog();
    });

    it('logs an unexpected worktree read error once without its text', async () => {
      useReader();
      jest.spyOn(fs, 'open').mockRejectedValueOnce(failure());
      expectDiffRefusal(await diff());
      expectOneFixedLog();
    });

    it('names an error without a system code as unknown', async () => {
      suite.gitInfo.diffFile.mockRejectedValue(new Error(root));
      expectDiffRefusal(await diff());
      expect(suite.logger.error.mock.calls).toEqual([
        [
          '[GitRpc] git:diffFile failed for a remote caller',
          { code: 'unknown' },
        ],
      ]);
    });

    it('does not log a policy refusal as an error', async () => {
      suite.gitInfo.diffFile.mockRejectedValueOnce(new GitFileRefusedError());
      expectDiffRefusal(await diff());
      useReader();
      jest.spyOn(fs, 'open').mockImplementationOnce(async (target) => {
        // The entry becomes a folder between the first check and the open.
        await fs.unlink(target as string);
        await fs.mkdir(target as string);
        return fs.open(target, 'r');
      });
      expectDiffRefusal(await diff());
      expect(suite.logger.error).not.toHaveBeenCalled();
      expect(suite.logger.warn).not.toHaveBeenCalled();
    });
  });

  it('checks the paths reported by git before returning a diff', async () => {
    const result = await suite.gitInfo.diffFile(
      root,
      request,
      suite.fileSystem,
    );
    suite.gitInfo.diffFile.mockResolvedValue({
      ...result,
      originalPath: '.env',
    });
    expectDiffRefusal(
      await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:diffFile')(request),
      ),
    );
  });
  it.each(['.ENV', '.Git/config', 'a\\.env'])(
    'refuses showFile for %s on remote callers only',
    async (file) => {
      expect(
        await runWithRpcSource(remote, () =>
          getHandler(suite.rpc, 'git:showFile')({ path: file }),
        ),
      ).toEqual({ content: '', error: REMOTE_FILE_REFUSAL_MESSAGE });
      expect(suite.gitInfo.showFile).not.toHaveBeenCalled();
      expect(
        await runWithRpcSource({ kind: 'desktop' }, () =>
          getHandler(suite.rpc, 'git:showFile')({ path: file }),
        ),
      ).toEqual({ content: 'example-file-content' });
    },
  );
  it('allows showFile for an ordinary object path', async () => {
    expect(
      await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:showFile')({ path: 'notes.md' }),
      ),
    ).toEqual({ content: 'example-file-content' });
  });
  it('refuses a review rename with a listed original path on remote callers only', async () => {
    const params = {
      path: 'notes.md',
      originalPath: '.env',
      baseSha: 'a'.repeat(40),
      headSha: 'b'.repeat(40),
    };
    expect(
      await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:reviewFile')(params),
      ),
    ).toMatchObject({ success: false, error: REMOTE_FILE_REFUSAL_MESSAGE });
    expect(suite.gitInfo.reviewFile).not.toHaveBeenCalled();
    const desktop = await runWithRpcSource({ kind: 'desktop' }, () =>
      getHandler(suite.rpc, 'git:reviewFile')(params),
    );
    expect(desktop).toEqual(await suite.gitInfo.reviewFile(root, params));
  });

  it('refuses non-canonical repository-relative paths remotely while keeping ordinary paths and desktop unchanged', async () => {
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.writeFile(path.join(root, 'src/a.ts'), 'example-ts');

    const nonCanonical = [
      { path: './notes.txt', originalPath: 'notes.txt', comparison: 'staged' },
      { path: 'src/.', comparison: 'worktree' },
    ] as const;
    for (const params of nonCanonical) {
      expectDiffRefusal(
        await runWithRpcSource(remote, () =>
          getHandler(suite.rpc, 'git:diffFile')(params),
        ),
      );
      expect(suite.gitInfo.diffFile).not.toHaveBeenCalled();
      await runWithRpcSource({ kind: 'desktop' }, () =>
        getHandler(suite.rpc, 'git:diffFile')(params),
      );
      expect(suite.gitInfo.diffFile).toHaveBeenCalledWith(
        root,
        expect.objectContaining({ path: params.path }),
        suite.fileSystem,
      );
      suite.gitInfo.diffFile.mockClear();
    }

    expect(
      await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:showFile')({ path: './notes.txt' }),
      ),
    ).toEqual({ content: '', error: REMOTE_FILE_REFUSAL_MESSAGE });
    expect(suite.gitInfo.showFile).not.toHaveBeenCalled();

    expect(
      await runWithRpcSource(remote, () =>
        getHandler(
          suite.rpc,
          'git:reviewFile',
        )({
          path: './notes.txt',
          baseSha: 'a'.repeat(40),
          headSha: 'b'.repeat(40),
        }),
      ),
    ).toMatchObject({ success: false, error: REMOTE_FILE_REFUSAL_MESSAGE });
    expect(suite.gitInfo.reviewFile).not.toHaveBeenCalled();

    useReader();
    expect(
      await runWithRpcSource(remote, () =>
        getHandler(
          suite.rpc,
          'git:diffFile',
        )({
          path: 'src/a.ts',
          comparison: 'worktree',
        }),
      ),
    ).toMatchObject({
      path: 'src/a.ts',
      modified: { outcome: 'content', content: 'example-ts' },
    });
  });

  it('allows non-ASCII and bracketed filenames remotely on git:diffFile', async () => {
    await fs.mkdir(path.join(root, 'app/[id]'), { recursive: true });
    await fs.writeFile(path.join(root, 'café.txt'), 'example-cafe');
    await fs.writeFile(path.join(root, 'app/[id]/page.tsx'), 'example-page');
    useReader();

    for (const [file, content] of [
      ['café.txt', 'example-cafe'],
      ['app/[id]/page.tsx', 'example-page'],
    ] as const) {
      expect(
        await runWithRpcSource(remote, () =>
          getHandler(
            suite.rpc,
            'git:diffFile',
          )({
            path: file,
            comparison: 'worktree',
          }),
        ),
      ).toMatchObject({
        path: file,
        modified: { outcome: 'content', content },
      });
    }
  });

  it('allows filenames requiring git C-quoting remotely on git:diffFile', async () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['say "hi".txt', 'example-quote'],
      ['tab\tname.txt', 'example-tab'],
      ['line\nname.txt', 'example-newline'],
      ...(process.platform !== 'win32'
        ? ([['back\\slash.txt', 'example-backslash']] as const)
        : []),
    ];
    for (const [file, content] of cases) {
      await fs.writeFile(path.join(root, file), content);
    }
    useReader();

    for (const [file, content] of cases) {
      expect(
        await runWithRpcSource(remote, () =>
          getHandler(
            suite.rpc,
            'git:diffFile',
          )({
            path: file,
            comparison: 'worktree',
          }),
        ),
      ).toMatchObject({
        path: file,
        modified: { outcome: 'content', content },
      });
    }
  });

  it('enforces multi-segment rules on derived roots while preserving ordinary worktrees and registered workspaces under .config', async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'git-derived-root-')),
    );
    try {
      const configDir = path.join(base, 'store', '.config');
      const codexDir = path.join(base, 'store', '.codex');
      const ordinaryWt = path.join(base, 'ordinary-wt');
      const registeredUnderConfig = path.join(base, '.config', 'my-repo');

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
      await fs.mkdir(registeredUnderConfig, { recursive: true });
      await fs.writeFile(
        path.join(registeredUnderConfig, 'notes.md'),
        'example-notes',
      );

      const wtConfig = path.join(base, 'wt-config');
      const wtCodex = path.join(base, 'wt-codex');
      await fs.symlink(configDir, wtConfig);
      await fs.symlink(codexDir, wtCodex);

      const roots = (
        suite.handlers as unknown as {
          roots: { resolve: (...args: unknown[]) => Promise<string> };
        }
      ).roots;
      useReader();

      jest.spyOn(roots, 'resolve').mockResolvedValue(wtConfig);
      expectDiffRefusal(
        await runWithRpcSource(remote, () =>
          getHandler(
            suite.rpc,
            'git:diffFile',
          )({
            path: 'gh/hosts.yml',
            comparison: 'worktree',
          }),
        ),
      );
      await runWithRpcSource({ kind: 'desktop' }, () =>
        getHandler(
          suite.rpc,
          'git:diffFile',
        )({
          path: 'gh/hosts.yml',
          comparison: 'worktree',
        }),
      );
      expect(suite.gitInfo.diffFile).toHaveBeenCalledTimes(1);

      jest.spyOn(roots, 'resolve').mockResolvedValue(wtCodex);
      expectDiffRefusal(
        await runWithRpcSource(remote, () =>
          getHandler(
            suite.rpc,
            'git:diffFile',
          )({
            path: 'auth.json',
            comparison: 'worktree',
          }),
        ),
      );

      jest.spyOn(roots, 'resolve').mockResolvedValue(ordinaryWt);
      expect(
        await runWithRpcSource(remote, () =>
          getHandler(
            suite.rpc,
            'git:diffFile',
          )({
            path: 'notes.md',
            comparison: 'worktree',
          }),
        ),
      ).toMatchObject({
        modified: { outcome: 'content', content: 'example-notes' },
      });

      const configSuite = buildSuite(registeredUnderConfig);
      configSuite.handlers.register();
      configSuite.gitInfo.diffFile.mockImplementation(
        async (workspace, params, _provider, options) => {
          const read = await options?.readWorktreeFile(
            path.join(workspace, params.path),
            workspace,
          );
          const bytes =
            read && typeof read === 'object' && 'bytes' in read
              ? read.bytes
              : read;
          return {
            path: params.path,
            originalPath: params.originalPath ?? params.path,
            comparison: params.comparison,
            original: { outcome: 'content', content: 'example-original' },
            modified: {
              outcome: 'content',
              content: Buffer.isBuffer(bytes) ? bytes.toString() : '',
            },
            originalRef: { kind: 'index' },
            modifiedRef: { kind: 'worktree' },
            patch: null,
            hunks: [],
            snapshotToken: 'example-snapshot',
          };
        },
      );
      expect(
        await runWithRpcSource(remote, () =>
          getHandler(
            configSuite.rpc,
            'git:diffFile',
          )({
            path: 'notes.md',
            comparison: 'worktree',
          }),
        ),
      ).toMatchObject({
        modified: { outcome: 'content', content: 'example-notes' },
      });
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('allows task documents remotely in nested and sibling worktrees on git:diffFile while refusing listed names', async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'git-worktree-docs-')),
    );
    try {
      const mainRoot = path.join(base, 'main');
      const nestedWt = path.join(mainRoot, '.claude-worktrees', 'wt');
      const siblingWt = path.join(base, 'sibling-wt');
      for (const wt of [nestedWt, siblingWt]) {
        await fs.mkdir(path.join(wt, '.ptah', 'specs', 'T'), {
          recursive: true,
        });
        await fs.mkdir(path.join(wt, 'pkg', '.ptah', 'specs', 'T'), {
          recursive: true,
        });
        await fs.writeFile(
          path.join(wt, '.ptah', 'specs', 'T', 'context.md'),
          'example-context',
        );
        await fs.writeFile(
          path.join(wt, 'pkg', '.ptah', 'specs', 'T', 'context.md'),
          'example-context',
        );
        await fs.writeFile(path.join(wt, '.env'), 'example-token-value');
      }

      const wtSuite = buildSuite(mainRoot);
      wtSuite.handlers.register();
      wtSuite.gitInfo.diffFile.mockImplementation(
        async (workspace, params, _provider, options) => {
          const read = await options?.readWorktreeFile(
            path.join(workspace, params.path),
            workspace,
          );
          const bytes =
            read && typeof read === 'object' && 'bytes' in read
              ? read.bytes
              : read;
          return {
            path: params.path,
            originalPath: params.originalPath ?? params.path,
            comparison: params.comparison,
            original: { outcome: 'content', content: 'example-original' },
            modified: {
              outcome: 'content',
              content: Buffer.isBuffer(bytes) ? bytes.toString() : '',
            },
            originalRef: { kind: 'index' },
            modifiedRef: { kind: 'worktree' },
            patch: null,
            hunks: [],
            snapshotToken: 'example-snapshot',
          };
        },
      );
      const roots = (
        wtSuite.handlers as unknown as {
          roots: { resolve: (...args: unknown[]) => Promise<string> };
        }
      ).roots;

      for (const wt of [nestedWt, siblingWt]) {
        jest.spyOn(roots, 'resolve').mockResolvedValue(wt);
        expect(
          await runWithRpcSource(remote, () =>
            getHandler(
              wtSuite.rpc,
              'git:diffFile',
            )({
              path: '.ptah/specs/T/context.md',
              comparison: 'worktree',
            }),
          ),
        ).toMatchObject({
          path: '.ptah/specs/T/context.md',
          modified: { outcome: 'content', content: 'example-context' },
        });
        for (const denied of ['.env', 'pkg/.ptah/specs/T/context.md']) {
          expectDiffRefusal(
            await runWithRpcSource(remote, () =>
              getHandler(
                wtSuite.rpc,
                'git:diffFile',
              )({
                path: denied,
                comparison: 'worktree',
              }),
            ),
          );
        }
      }
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('refuses multi-segment paths across derived root boundaries on git:showFile and git:reviewFile remotely while leaving desktop unchanged', async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'git-object-derived-root-')),
    );
    try {
      const registered = path.join(base, 'registered');
      const configDir = path.join(base, 'store', '.config');
      const codexDir = path.join(base, 'store', '.codex');
      await fs.mkdir(registered, { recursive: true });
      await fs.mkdir(configDir, { recursive: true });
      await fs.mkdir(codexDir, { recursive: true });
      const wtConfig = path.join(base, 'wt-config');
      const wtCodex = path.join(base, 'wt-codex');
      await fs.symlink(configDir, wtConfig);
      await fs.symlink(codexDir, wtCodex);

      const objectSuite = buildSuite(registered);
      objectSuite.handlers.register();
      const roots = (
        objectSuite.handlers as unknown as {
          roots: { resolve: (...args: unknown[]) => Promise<string> };
        }
      ).roots;

      for (const [derivedRoot, objectPath] of [
        [wtConfig, 'gh/hosts.yml'],
        [wtCodex, 'auth.json'],
      ] as const) {
        jest.spyOn(roots, 'resolve').mockResolvedValue(derivedRoot);

        objectSuite.gitInfo.showFile.mockClear();
        expect(
          await runWithRpcSource(remote, () =>
            getHandler(objectSuite.rpc, 'git:showFile')({ path: objectPath }),
          ),
        ).toEqual({ content: '', error: REMOTE_FILE_REFUSAL_MESSAGE });
        expect(objectSuite.gitInfo.showFile).not.toHaveBeenCalled();
        expect(
          await runWithRpcSource({ kind: 'desktop' }, () =>
            getHandler(objectSuite.rpc, 'git:showFile')({ path: objectPath }),
          ),
        ).toEqual({ content: 'example-file-content' });

        objectSuite.gitInfo.reviewFile.mockClear();
        const reviewParams = {
          path: objectPath,
          baseSha: 'a'.repeat(40),
          headSha: 'b'.repeat(40),
        };
        expect(
          await runWithRpcSource(remote, () =>
            getHandler(objectSuite.rpc, 'git:reviewFile')(reviewParams),
          ),
        ).toMatchObject({ success: false, error: REMOTE_FILE_REFUSAL_MESSAGE });
        expect(objectSuite.gitInfo.reviewFile).not.toHaveBeenCalled();
        await runWithRpcSource({ kind: 'desktop' }, () =>
          getHandler(objectSuite.rpc, 'git:reviewFile')(reviewParams),
        );
        expect(objectSuite.gitInfo.reviewFile).toHaveBeenCalledWith(
          derivedRoot,
          reviewParams,
        );
      }
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('judges git object paths from the repository top level when the open folder is a subfolder of it', async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'git-object-top-level-')),
    );
    try {
      const topLevel = path.join(base, 'home', '.config');
      const openFolder = path.join(topLevel, 'nvim');
      await fs.mkdir(path.join(topLevel, 'gh'), { recursive: true });
      await fs.mkdir(openFolder, { recursive: true });
      await fs.writeFile(path.join(topLevel, 'gh', 'hosts.yml'), 'example');

      const suite = buildSuite(openFolder);
      suite.handlers.register();
      suite.gitInfo.resolveRepositoryRoot.mockResolvedValue(topLevel);
      const diffParams = {
        path: 'gh/hosts.yml',
        comparison: 'staged' as const,
      };

      expect(
        await runWithRpcSource(remote, () =>
          getHandler(suite.rpc, 'git:showFile')({ path: 'gh/hosts.yml' }),
        ),
      ).toEqual({ content: '', error: REMOTE_FILE_REFUSAL_MESSAGE });
      const diffResult = await runWithRpcSource(remote, () =>
        getHandler(suite.rpc, 'git:diffFile')(diffParams),
      );
      expect(JSON.stringify(diffResult)).toContain(REMOTE_FILE_REFUSAL_MESSAGE);
      expect(suite.gitInfo.showFile).not.toHaveBeenCalled();
      expect(suite.gitInfo.diffFile).not.toHaveBeenCalled();

      expect(
        await runWithRpcSource(remote, () =>
          getHandler(suite.rpc, 'git:showFile')({ path: 'init.lua' }),
        ),
      ).toEqual({ content: 'example-file-content' });

      const reviewParams = {
        path: 'gh/hosts.yml',
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
      };
      expect(
        await runWithRpcSource(remote, () =>
          getHandler(suite.rpc, 'git:reviewFile')(reviewParams),
        ),
      ).toMatchObject({ success: false, error: REMOTE_FILE_REFUSAL_MESSAGE });
      expect(suite.gitInfo.reviewFile).not.toHaveBeenCalled();

      // A detected rename source is named from the repository top level.
      suite.gitInfo.diffFile.mockImplementation(
        async (_root, params, _fs, options) => {
          if (options?.acceptPath && !options.acceptPath('gh/hosts.yml'))
            throw new Error('example refusal');
          return {
            path: params.path,
            originalPath: params.originalPath ?? params.path,
            comparison: params.comparison,
            original: { outcome: 'content', content: 'old' },
            modified: { outcome: 'content', content: 'new' },
            originalRef: { kind: 'index' },
            modifiedRef: { kind: 'worktree' },
            patch: null,
            hunks: [],
            snapshotToken: 'token',
          };
        },
      );
      const renamed = { path: 'safe.yml', comparison: 'staged' as const };
      expect(
        JSON.stringify(
          await runWithRpcSource(remote, () =>
            getHandler(suite.rpc, 'git:diffFile')(renamed),
          ),
        ),
      ).toContain(REMOTE_FILE_REFUSAL_MESSAGE);
      expect(
        await runWithRpcSource({ kind: 'desktop' }, () =>
          getHandler(suite.rpc, 'git:diffFile')(renamed),
        ),
      ).toMatchObject({ path: 'safe.yml', modified: { content: 'new' } });

      suite.gitInfo.resolveRepositoryRoot.mockClear();
      expect(
        await runWithRpcSource({ kind: 'desktop' }, () =>
          getHandler(suite.rpc, 'git:showFile')({ path: 'gh/hosts.yml' }),
        ),
      ).toEqual({ content: 'example-file-content' });
      expect(suite.gitInfo.resolveRepositoryRoot).not.toHaveBeenCalled();
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('refuses remote git object reads when the repository top level is unknown', async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'git-object-no-top-level-')),
    );
    try {
      const suite = buildSuite(base);
      suite.handlers.register();
      suite.gitInfo.resolveRepositoryRoot.mockResolvedValue(null);

      expect(
        await runWithRpcSource(remote, () =>
          getHandler(suite.rpc, 'git:showFile')({ path: 'src/a.ts' }),
        ),
      ).toEqual({ content: '', error: REMOTE_FILE_REFUSAL_MESSAGE });
      expect(
        JSON.stringify(
          await runWithRpcSource(remote, () =>
            getHandler(
              suite.rpc,
              'git:diffFile',
            )({
              path: 'src/a.ts',
              comparison: 'staged',
            }),
          ),
        ),
      ).toContain(REMOTE_FILE_REFUSAL_MESSAGE);
      expect(suite.gitInfo.showFile).not.toHaveBeenCalled();
      expect(suite.gitInfo.diffFile).not.toHaveBeenCalled();
      expect(
        await runWithRpcSource({ kind: 'desktop' }, () =>
          getHandler(suite.rpc, 'git:showFile')({ path: 'src/a.ts' }),
        ),
      ).toEqual({ content: 'example-file-content' });
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});

describe('remote worktree removal policy', () => {
  it.each([
    ['the worktree itself', 'tree', 'tree', undefined],
    ['the worktree itself, with an operation', 'tree', 'tree', 'remove-op'],
    ['a folder below the worktree', 'tree/packages/app', 'tree', undefined],
    ['the worktree, named through a link', 'tree', 'link', undefined],
    ['a missing folder below the worktree', 'tree/gone/app', 'tree', undefined],
  ])(
    'refuses a device while the desktop has %s open',
    async (_name, openFolder, requested, operationId) => {
      const base = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'git-remove-open-')),
      );
      try {
        const root = path.join(base, 'project');
        const open = path.join(base, ...openFolder.split('/'));
        await fs.mkdir(root);
        await fs.mkdir(open, { recursive: true });
        await fs.rm(path.join(base, 'tree', 'gone'), {
          recursive: true,
          force: true,
        });
        await fs.mkdir(path.join(base, 'tree-2'));
        await fs.symlink(
          path.join(base, 'tree'),
          path.join(base, 'link'),
          'junction',
        );
        const suite = buildSuite(root);
        suite.workspace.getWorkspaceFolders.mockReturnValue([root, open]);
        suite.handlers.register();
        const remove = (source: 'remote' | 'desktop', name: string) =>
          runWithRpcSource(
            source === 'remote'
              ? { kind: 'remote', deviceId: 'device', clientId: 'client' }
              : { kind: 'desktop' },
            () =>
              getHandler(
                suite.rpc,
                'git:removeWorktree',
              )({
                workspaceRoot: root,
                path: path.join(base, name),
                force: true,
                operationId,
              }),
          );

        expect(await remove('remote', requested)).toEqual({
          success: false,
          error: REMOTE_OPEN_WORKTREE_REFUSAL_MESSAGE,
        });
        expect(suite.gitInfo.removeWorktree).not.toHaveBeenCalled();

        // A worktree that is not open, and the desktop itself, stay allowed.
        expect(await remove('remote', 'tree-2')).toMatchObject({
          success: true,
        });
        expect(await remove('desktop', requested)).toMatchObject({
          success: true,
        });
        expect(suite.gitInfo.removeWorktree).toHaveBeenCalledTimes(2);
      } finally {
        await fs.rm(base, { recursive: true, force: true });
      }
    },
  );

  it.each(['tree', 'alias'])(
    'judges an open folder that cannot be resolved by its name (%s)',
    async (parent) => {
      const base = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'git-remove-dangling-')),
      );
      try {
        const root = path.join(base, 'project');
        const dangling = path.join(base, 'tree', 'dangling');
        for (const name of ['project', 'tree', 'tree-2'])
          await fs.mkdir(path.join(base, name));
        await fs.symlink(path.join(base, 'gone'), dangling, 'junction');
        const suite = buildSuite(root);
        await fs.symlink(
          path.join(base, 'tree'),
          path.join(base, 'alias'),
          'junction',
        );
        suite.workspace.getWorkspaceFolders.mockReturnValue([
          root,
          path.join(base, parent, 'dangling'),
        ]);
        suite.handlers.register();
        const remove = (name: string) =>
          runWithRpcSource(
            { kind: 'remote', deviceId: 'device', clientId: 'client' },
            () =>
              getHandler(
                suite.rpc,
                'git:removeWorktree',
              )({ workspaceRoot: root, path: path.join(base, name) }),
          );

        expect(await remove('tree')).toEqual({
          success: false,
          error: REMOTE_OPEN_WORKTREE_REFUSAL_MESSAGE,
        });
        expect(suite.gitInfo.removeWorktree).not.toHaveBeenCalled();
        expect(await remove('tree-2')).toMatchObject({ success: true });
      } finally {
        await fs.rm(base, { recursive: true, force: true });
      }
    },
  );

  it.each([undefined, 'remove-op'])(
    'refuses a restricted worktree before either route (%s)',
    async (operationId) => {
      const root = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'git-remove-policy-')),
      );
      try {
        const suite = buildSuite(root);
        suite.handlers.register();
        const target = path.join(root, '.ssh', 'tree');
        await fs.mkdir(target, { recursive: true });
        const result = await runWithRpcSource(
          { kind: 'remote', deviceId: 'device', clientId: 'client' },
          () =>
            getHandler(
              suite.rpc,
              'git:removeWorktree',
            )({ path: target, force: true, operationId }),
        );
        expect(result).toMatchObject({ success: false });
        expect(suite.gitInfo.removeWorktree).not.toHaveBeenCalled();
        await runWithRpcSource({ kind: 'desktop' }, () =>
          getHandler(
            suite.rpc,
            'git:removeWorktree',
          )({ path: target, force: true }),
        );
        expect(suite.gitInfo.removeWorktree).toHaveBeenCalled();
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
  );
});

describe('remote Git write authorization', () => {
  it.each([
    'git:stage',
    'git:unstage',
    'git:discard',
    'git:applyHunks',
  ] as const)(
    'passes a restricted-path check into %s execution',
    async (method) => {
      const root = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'git-write-policy-')),
      );
      try {
        await fs.writeFile(path.join(root, 'safe.ts'), 'safe');
        const suite = buildSuite(root);
        suite.handlers.register();
        await runWithRpcSource(
          { kind: 'remote', deviceId: 'device', clientId: 'client' },
          () =>
            getHandler(
              suite.rpc,
              method,
            )(
              method === 'git:applyHunks'
                ? {
                    path: 'safe.ts',
                    comparison: 'worktree',
                    operation: 'stage',
                    hunkIndices: [0],
                    snapshotToken: 'snapshot',
                  }
                : { paths: ['safe.ts'] },
            ),
        );
        const authorize =
          method === 'git:stage'
            ? suite.gitInfo.stageFiles.mock.calls[0]?.[2]
            : method === 'git:unstage'
              ? suite.gitInfo.unstageFiles.mock.calls[0]?.[2]
              : method === 'git:discard'
                ? suite.gitInfo.discardChanges.mock.calls[0]?.[2]
                    ?.authorizePaths
                : suite.gitInfo.applyHunks.mock.calls[0]?.[3];
        if (!authorize) throw new Error('Missing remote write authorization');
        await expect(authorize(['.env'])).rejects.toThrow(
          REMOTE_FILE_REFUSAL_MESSAGE,
        );
        await expect(authorize(['safe.ts'])).resolves.toBeUndefined();
        await fs.mkdir(path.join(root, 'ordinary-directory'));
        await expect(authorize(['ordinary-directory'])).rejects.toThrow(
          REMOTE_FILE_REFUSAL_MESSAGE,
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
  );
});

describe('remote Git writes (real git)', () => {
  let repo: string;
  const remote = {
    kind: 'remote',
    deviceId: 'device',
    clientId: 'client',
  } as const;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

  beforeEach(async () => {
    repo = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), 'remote-write-')),
    );
    git(repo, 'init', '-q');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'commit.gpgsign', 'false');
    await fs.mkdir(path.join(repo, 'folder'));
    await fs.writeFile(path.join(repo, 'folder', 'safe.txt'), 'before');
    await fs.writeFile(path.join(repo, 'outside.txt'), 'before');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'initial');
  });

  afterEach(async () => {
    await fs.rm(repo, { recursive: true, force: true });
  });

  function setup(root: string) {
    const suite = buildSuite(root);
    const service = new GitInfoService(suite.logger as unknown as Logger);
    suite.gitInfo.stageFiles.mockImplementation(
      service.stageFiles.bind(service),
    );
    suite.gitInfo.unstageFiles.mockImplementation(
      service.unstageFiles.bind(service),
    );
    suite.gitInfo.discardChanges.mockImplementation(
      service.discardChanges.bind(service),
    );
    suite.handlers.register();
    return (method: string, paths = ['.']) =>
      runWithRpcSource(remote, () => getHandler(suite.rpc, method)({ paths }));
  }

  it.each(['stage', 'unstage', 'discard'] as const)(
    'runs subfolder %s all against the actual files',
    async (operation) => {
      await fs.writeFile(path.join(repo, 'folder', 'safe.txt'), 'after');
      await fs.writeFile(path.join(repo, 'outside.txt'), 'after');
      if (operation === 'unstage') git(repo, 'add', '.');
      const request = setup(path.join(repo, 'folder'));
      expect(await request(`git:${operation}`)).toMatchObject({
        success: true,
      });
      expect(git(repo, 'diff', '--cached', '--name-only')).toBe(
        operation === 'stage'
          ? 'folder/safe.txt'
          : operation === 'unstage'
            ? 'outside.txt'
            : '',
      );
      expect(
        await fs.readFile(path.join(repo, 'folder', 'safe.txt'), 'utf8'),
      ).toBe(operation === 'discard' ? 'before' : 'after');
      expect(await fs.readFile(path.join(repo, 'outside.txt'), 'utf8')).toBe(
        'after',
      );
    },
  );

  it.each(
    (['stage', 'unstage', 'discard'] as const).flatMap((operation) =>
      (['', 'folder'] as const).map((target) => [operation, target] as const),
    ),
  )(
    'runs %s all in a folder that is opened through a link to "/%s"',
    async (operation, target) => {
      const link = `${repo}-link`;
      await fs.symlink(path.join(repo, target), link, 'junction');
      try {
        await fs.writeFile(path.join(repo, 'folder', 'safe.txt'), 'after');
        if (operation === 'unstage') git(repo, 'add', '.');
        expect(await setup(link)(`git:${operation}`)).toMatchObject({
          success: true,
        });
        expect(git(repo, 'diff', '--cached', '--name-only')).toBe(
          operation === 'stage' ? 'folder/safe.txt' : '',
        );
        expect(
          await fs.readFile(path.join(repo, 'folder', 'safe.txt'), 'utf8'),
        ).toBe(operation === 'discard' ? 'before' : 'after');
      } finally {
        await fs.unlink(link);
      }
    },
  );

  it.each(['stage', 'unstage', 'discard'] as const)(
    'refuses a restricted file in a subfolder before %s',
    async (operation) => {
      await fs.writeFile(
        path.join(repo, 'folder', '.env'),
        'invented-test-value',
      );
      await fs.writeFile(path.join(repo, 'folder', 'safe.txt'), 'after');
      if (operation === 'unstage') git(repo, 'add', '.');
      const before = git(repo, 'diff', '--cached');
      expect(
        await setup(path.join(repo, 'folder'))(`git:${operation}`),
      ).toMatchObject({
        success: false,
        error: REMOTE_FILE_REFUSAL_MESSAGE,
      });
      expect(git(repo, 'diff', '--cached')).toBe(before);
      expect(
        await fs.readFile(path.join(repo, 'folder', 'safe.txt'), 'utf8'),
      ).toBe('after');
    },
  );

  it('refuses a rename whose source is outside the opened folder', async () => {
    git(repo, 'mv', 'outside.txt', 'folder/moved.txt');
    const before = git(repo, 'diff', '--cached');
    expect(await setup(path.join(repo, 'folder'))('git:unstage')).toMatchObject(
      {
        success: false,
        error: REMOTE_FILE_REFUSAL_MESSAGE,
      },
    );
    expect(git(repo, 'diff', '--cached')).toBe(before);
  });

  it.each([
    ['stage', false],
    ['unstage', false],
    ['stage', true],
    ['unstage', true],
  ] as const)(
    'allows a changed submodule for %s (subfolder=%s)',
    async (operation, subfolder) => {
      const source = path.join(repo, '.git', 'test-source');
      await fs.mkdir(source);
      git(source, 'init', '-q');
      git(source, 'config', 'user.name', 'Test');
      git(source, 'config', 'user.email', 'test@example.com');
      git(source, 'config', 'commit.gpgsign', 'false');
      await fs.writeFile(path.join(source, 'file.txt'), 'first');
      git(source, 'add', '.');
      git(source, 'commit', '-qm', 'first');
      git(
        repo,
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        '-q',
        source,
        'folder/module',
      );
      git(repo, 'commit', '-qm', 'submodule');
      const module = path.join(repo, 'folder', 'module');
      git(
        module,
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--allow-empty',
        '-qm',
        'second',
      );
      if (operation === 'unstage') git(repo, 'add', 'folder/module');
      expect(
        await setup(subfolder ? path.join(repo, 'folder') : repo)(
          `git:${operation}`,
          ['.'],
        ),
      ).toMatchObject({ success: true });
      expect(git(repo, 'diff', '--cached', '--name-only')).toBe(
        operation === 'stage' ? 'folder/module' : '',
      );
      expect(await setup(repo)('git:discard', ['folder/module'])).toMatchObject(
        { success: false, error: REMOTE_FILE_REFUSAL_MESSAGE },
      );
    },
  );
});
