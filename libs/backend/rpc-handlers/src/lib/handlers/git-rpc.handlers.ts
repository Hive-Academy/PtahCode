/**
 * Git RPC Handlers
 *
 * Handles Git-related RPC methods for all hosts that have a real workspace:
 * - git:info             - Get branch info + file status for active workspace
 * - git:worktrees        - List all worktrees for active workspace
 * - git:addWorktree      - Create a new worktree
 * - git:removeWorktree   - Remove an existing worktree
 * - git:stage            - Stage files in the git index
 * - git:unstage          - Unstage files from the git index
 * - git:discard          - Discard working tree changes (destructive)
 * - git:commit           - Create a commit with the provided message
 * - git:showFile         - Show file content from HEAD revision
 * - git:diffFile         - Resolve both sides of a staged/worktree file diff
 * - git:applyHunks       - Stage/unstage/revert selected hunks of one file
 * - git:push             - Push the current branch (sets upstream when missing)
 * - git:pull             - Fast-forward the current branch from its upstream
 * - git:fetch            - Fetch and prune remote-tracking refs
 * - git:branches         - List local/remote branches with ahead/behind counts
 * - git:checkout         - Checkout a branch (with dirty-tree guard)
 * - git:stashList        - List all stash entries
 * - git:stashApply       - Apply one stash entry (kept)
 * - git:stashPop         - Apply and remove one stash entry
 * - git:stashDrop        - Remove one stash entry (destructive)
 * - git:stashShow        - List the files one stash entry changed
 * - git:tags             - List tags sorted by creation date
 * - git:remotes          - List configured remotes
 * - git:lastCommit       - Get the last commit details for a ref
 *
 * Lifted from `apps/ptah-electron/...` into the
 * shared `rpc-handlers` library so all hosts (Electron, CLI, and the VS Code
 * extension if it registers `TOKENS.GIT_INFO_SERVICE`) can serve `git:*`
 * uniformly. The handler reads `GitInfoService` from the shared
 * `vscode-core` library and resolves it via `TOKENS.GIT_INFO_SERVICE`.
 */

import { injectable, inject } from 'tsyringe';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { GIT_DIFF_MAX_SIDE_BYTES } from '@ptah-extension/shared';
import {
  isCanonicalRepoRelativePath,
  isRemoteCaller,
  isRemoteRestrictedPath,
  containsOpenFolder,
  isRemoteRestrictedRoot,
  checkRemoteReadable,
  checkRemoteRoot,
  checkRemoteOpenedFile,
  resolveRemoteRegisteredRoots,
  REMOTE_FILE_REFUSAL_MESSAGE,
  REMOTE_FOLDER_REFUSAL_MESSAGE,
  REMOTE_OPEN_WORKTREE_REFUSAL_MESSAGE,
} from '../remote-access/remote-file-access-policy';
import {
  GitFileRefusedError,
  type DiffFileReadOptions,
  resolveWorktreePath,
  TOKENS,
} from '@ptah-extension/vscode-core';
import type {
  GitInfoService,
  Logger,
  RpcHandler,
  WebviewManager,
} from '@ptah-extension/vscode-core';
import {
  PLATFORM_TOKENS,
  type ISessionOrganizationRecorder,
} from '@ptah-extension/platform-core';
import type {
  IWorkspaceProvider,
  IFileSystemProvider,
} from '@ptah-extension/platform-core';
import { GitOperationOutputThrottle } from './git-operation-output.throttle';
import { GitRootResolver, createWorktreeRootProbe } from './git-root-resolver';
import {
  parseGitApplyHunksParams,
  parseGitCommitParams,
  parseGitDiffFileParams,
  parseGitReviewChangesParams,
  parseGitReviewFileParams,
  parseGitStashRefParams,
  parseGitWorkspaceScopedParams,
} from './git-rpc.schema';
import type {
  GitInfoParams,
  GitInfoResult,
  GitReviewChangesParams,
  GitReviewChangesResult,
  GitReviewFileParams,
  GitReviewFileResult,
  GitWorktreesParams,
  GitWorktreesResult,
  GitAddWorktreeParams,
  GitAddWorktreeResult,
  GitRemoveWorktreeParams,
  GitRemoveWorktreeResult,
  GitStageParams,
  GitStageResult,
  GitUnstageParams,
  GitUnstageResult,
  GitDiscardParams,
  GitDiscardResult,
  GitCommitParams,
  GitCommitResult,
  GitOperationOutputPayload,
  GitShowFileParams,
  GitShowFileResult,
  GitDiffFileParams,
  GitDiffFileResult,
  GitApplyHunksParams,
  GitApplyHunksResult,
  GitDiffComparison,
  GitBlobRead,
  GitReadErrorCode,
  DiffSideRef,
  GitPushParams,
  GitPushResult,
  GitPullParams,
  GitPullResult,
  GitFetchParams,
  GitFetchResult,
  GitStashRefParams,
  GitStashMutationResult,
  GitStashShowParams,
  GitStashShowResult,
  GitBranchesParams,
  GitBranchesResult,
  GitCheckoutParams,
  GitCheckoutResult,
  GitStashListParams,
  GitStashListResult,
  GitTagsParams,
  GitTagsResult,
  GitRemotesParams,
  GitRemotesResult,
  GitLastCommitParams,
  GitLastCommitResult,
  RpcMethodName,
} from '@ptah-extension/shared';

@injectable()
export class GitRpcHandlers {
  /**
   * RPC methods owned by this handler. Used by the SHARED_HANDLERS coverage
   * invariant in `register-all.ts`.
   */
  static readonly METHODS = [
    'git:info',
    'git:reviewChanges',
    'git:reviewFile',
    'git:worktrees',
    'git:addWorktree',
    'git:removeWorktree',
    'git:stage',
    'git:unstage',
    'git:discard',
    'git:commit',
    'git:showFile',
    'git:diffFile',
    'git:applyHunks',
    'git:push',
    'git:pull',
    'git:fetch',
    'git:branches',
    'git:checkout',
    'git:stashList',
    'git:stashApply',
    'git:stashPop',
    'git:stashDrop',
    'git:stashShow',
    'git:tags',
    'git:remotes',
    'git:lastCommit',
  ] as const satisfies readonly RpcMethodName[];

  /**
   * Every `git:*` root goes through this (TASK_2026_855 D5/D17/D18): a named
   * root must be a registered folder or, except for worktree create/remove,
   * a live worktree of one; it is re-validated on every call and a refused
   * root never falls back to the active folder.
   */
  private readonly roots: GitRootResolver;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: IWorkspaceProvider,
    @inject(TOKENS.GIT_INFO_SERVICE)
    private readonly gitInfo: GitInfoService,
    @inject(TOKENS.WEBVIEW_MANAGER)
    private readonly webviewManager: WebviewManager,
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fileSystem: IFileSystemProvider,
    @inject(PLATFORM_TOKENS.SESSION_ORGANIZATION_RECORDER, { isOptional: true })
    private readonly organization?: ISessionOrganizationRecorder,
  ) {
    this.roots = new GitRootResolver({
      workspace,
      probe: createWorktreeRootProbe(gitInfo, fileSystem),
      epoch: () => gitInfo.probeEpoch(),
      warn: (message, context) => this.logger.warn(message, context),
    });
  }

  register(): void {
    this.registerGitInfo();
    this.registerGitReviewChanges();
    this.registerGitReviewFile();
    this.registerGitWorktrees();
    this.registerAddWorktree();
    this.registerRemoveWorktree();
    this.registerGitStage();
    this.registerGitUnstage();
    this.registerGitDiscard();
    this.registerGitCommit();
    this.registerGitShowFile();
    this.registerGitDiffFile();
    this.registerGitApplyHunks();
    this.registerGitPush();
    this.registerGitPull();
    this.registerGitFetch();
    this.registerGitBranches();
    this.registerGitCheckout();
    this.registerGitStashList();
    this.registerGitStashMutations();
    this.registerGitStashShow();
    this.registerGitTags();
    this.registerGitRemotes();
    this.registerGitLastCommit();
  }

  /**
   * git:info - Returns branch info and changed file list for the workspace
   * folder (or a registered worktree of one) named in
   * `params.workspaceRoot`, falling back to the active workspace when
   * omitted. An unregistered folder, or no workspace at all,
   * returns a non-git default.
   */
  private registerGitInfo(): void {
    this.rpcHandler.registerMethod<GitInfoParams, GitInfoResult>(
      'git:info',
      async (params) => {
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:info',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return {
            isGitRepo: false,
            branch: { branch: '', upstream: null, ahead: 0, behind: 0 },
            files: [],
          };
        }

        return this.gitInfo.getGitInfo(wsRoot);
      },
    );
  }

  private registerGitReviewChanges(): void {
    this.rpcHandler.registerMethod<
      GitReviewChangesParams,
      GitReviewChangesResult
    >('git:reviewChanges', async (rawParams) => {
      const params = parseGitReviewChangesParams(rawParams);
      if (!params) return this.reviewChangesFailure('Invalid review request.');
      const root = await this.roots.resolve(
        params.workspaceRoot,
        'git:reviewChanges',
        'folder-or-worktree',
      );
      if (!root) return this.reviewChangesFailure('No workspace folder open.');
      return this.gitInfo.reviewChanges(root, params.base, params.head);
    });
  }

  private registerGitReviewFile(): void {
    this.rpcHandler.registerMethod<GitReviewFileParams, GitReviewFileResult>(
      'git:reviewFile',
      async (rawParams) => {
        const remote = isRemoteCaller();
        const params = parseGitReviewFileParams(rawParams);
        const invalid = this.reviewFileFailure(
          params?.path ?? '',
          params?.originalPath ?? params?.path ?? '',
          params?.baseSha ?? '',
          params?.headSha ?? '',
          'Invalid review file request.',
        );
        if (!params) return invalid;
        if (
          remote &&
          [params.path, params.originalPath].some(
            (value) =>
              value !== undefined &&
              (!isCanonicalRepoRelativePath(value) ||
                isRemoteRestrictedPath(value)),
          )
        ) {
          return this.reviewFileFailure(
            params.path,
            params.originalPath ?? params.path,
            params.baseSha,
            params.headSha,
            REMOTE_FILE_REFUSAL_MESSAGE,
          );
        }
        const originalPath = params.originalPath ?? params.path;
        const root = await this.roots.resolve(
          params.workspaceRoot,
          'git:reviewFile',
          'folder-or-worktree',
        );
        if (!root) return { ...invalid, error: 'No workspace folder open.' };
        if (
          remote &&
          !(await this.isRemoteGitContentAllowed(root, [
            params.path,
            originalPath,
          ]))
        )
          return this.reviewFileFailure(
            params.path,
            originalPath,
            params.baseSha,
            params.headSha,
            REMOTE_FILE_REFUSAL_MESSAGE,
          );
        return this.gitInfo.reviewFile(root, params);
      },
    );
  }

  private reviewChangesFailure(error: string): GitReviewChangesResult {
    return {
      success: false,
      files: [],
      totals: { additions: 0, deletions: 0, binaryFiles: 0 },
      error,
    };
  }

  private reviewFileFailure(
    path: string,
    originalPath: string,
    baseSha: string,
    headSha: string,
    error: string,
  ): GitReviewFileResult {
    const read: GitBlobRead = {
      outcome: 'error',
      code: 'unknown',
      message: error,
    };
    return {
      success: false,
      path,
      originalPath,
      baseSha,
      headSha,
      original: read,
      modified: read,
      error,
    };
  }

  /**
   * git:worktrees - Returns all worktrees for the workspace folder named in
   * `params.workspaceRoot`, falling back to the active workspace. Invalid
   * params, an unregistered folder or no workspace return an empty list.
   */
  private registerGitWorktrees(): void {
    this.rpcHandler.registerMethod<GitWorktreesParams, GitWorktreesResult>(
      'git:worktrees',
      async (rawParams) => {
        const params = parseGitWorkspaceScopedParams(rawParams);
        if (!params) {
          this.logger.warn('[GitRpc] git:worktrees called with invalid params');
          return { worktrees: [] };
        }
        const wsRoot = await this.roots.resolve(
          params.workspaceRoot,
          'git:worktrees',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { worktrees: [] };
        }

        const worktrees = await this.gitInfo.getWorktrees(wsRoot);
        return { worktrees };
      },
    );
  }

  /**
   * git:addWorktree - Creates a new git worktree at the specified path/branch.
   *
   * When `operationId` is supplied the handler returns immediately with
   * `{ success: true, pending: true, operationId }` and runs the git
   * subprocess in the background. The terminal result is delivered via a
   * `git:worktreeChanged` push with the same `operationId`.
   *
   * Falls back to the synchronous path when no `operationId` is supplied so
   * legacy callers continue to work.
   *
   * A worktree becomes a readable root, so a remote caller cannot create one
   * in a restricted folder.
   */
  private registerAddWorktree(): void {
    this.rpcHandler.registerMethod<GitAddWorktreeParams, GitAddWorktreeResult>(
      'git:addWorktree',
      async (params) => {
        const remote = isRemoteCaller();
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:addWorktree',
          'folder',
        );
        if (!wsRoot) {
          return { success: false, error: 'No workspace folder open' };
        }
        if (!params?.branch) {
          return { success: false, error: 'branch is required' };
        }

        let targetPath = params.path;
        if (remote) {
          const checked = await this.checkRemoteWorktreePath(wsRoot, params);
          if ('error' in checked)
            return { success: false, error: checked.error };
          targetPath = checked.path;
        }

        this.logger.info('[GitRpc] Adding worktree', {
          branch: params.branch,
          path: targetPath,
          createBranch: params.createBranch,
          operationId: params.operationId,
        } as unknown as Error);

        const work = this.gitInfo.addWorktree(wsRoot, {
          branch: params.branch,
          path: targetPath,
          createBranch: params.createBranch,
        });

        if (!params.operationId) {
          return work;
        }

        const operationId = params.operationId;
        void work
          .then((result) =>
            this.broadcastWorktreeChange({
              action: 'created',
              operationId,
              success: result.success,
              error: result.error,
              path: result.worktreePath,
              name: params.branch,
            }),
          )
          .catch((error: unknown) => {
            const message =
              error instanceof Error ? error.message : String(error);
            void this.broadcastWorktreeChange({
              action: 'created',
              operationId,
              success: false,
              error: message,
              name: params.branch,
            });
          });

        return { success: true, pending: true, operationId };
      },
    );
  }

  /**
   * The folder a remote `git:addWorktree` may create. The checked spelling is
   * the one git gets, so `..` cannot mean another folder there.
   */
  private async checkRemoteWorktreePath(
    root: string,
    params: GitAddWorktreeParams,
  ): Promise<{ path: string } | { error: string }> {
    let target: string;
    try {
      target = path.resolve(
        resolveWorktreePath(root, params.branch, params.path),
      );
    } catch (error: unknown) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
    return (await isRemoteRestrictedRoot(
      target,
      this.workspace.getWorkspaceFolders(),
    ))
      ? { error: REMOTE_FOLDER_REFUSAL_MESSAGE }
      : { path: target };
  }

  /**
   * git:removeWorktree - Removes an existing git worktree.
   *
   * Async-pending semantics mirror git:addWorktree above.
   */
  private registerRemoveWorktree(): void {
    this.rpcHandler.registerMethod<
      GitRemoveWorktreeParams,
      GitRemoveWorktreeResult
    >('git:removeWorktree', async (params) => {
      const remote = isRemoteCaller();
      const wsRoot = await this.roots.resolve(
        params?.workspaceRoot,
        'git:removeWorktree',
        'folder',
      );
      if (!wsRoot) {
        return { success: false, error: 'No workspace folder open' };
      }
      if (!params?.path) {
        return { success: false, error: 'path is required' };
      }

      const targetPath = remote
        ? path.resolve(wsRoot, params.path)
        : params.path;
      if (
        remote &&
        (await isRemoteRestrictedRoot(
          targetPath,
          this.workspace.getWorkspaceFolders(),
        ))
      ) {
        return { success: false, error: REMOTE_FOLDER_REFUSAL_MESSAGE };
      }
      if (
        remote &&
        (await containsOpenFolder(
          targetPath,
          this.workspace.getWorkspaceFolders(),
        ))
      ) {
        return { success: false, error: REMOTE_OPEN_WORKTREE_REFUSAL_MESSAGE };
      }

      this.logger.info('[GitRpc] Removing worktree', {
        worktreePath: params.path,
        force: params.force,
        operationId: params.operationId,
      } as unknown as Error);

      const work = this.gitInfo
        .removeWorktree(wsRoot, targetPath, params.force)
        .then((result) => {
          if (result.success) {
            const cleanup =
              this.organization?.clearRemovedWorktree?.(targetPath);
            if (cleanup && 'error' in cleanup)
              this.logger.warn(
                '[GitRpc] Worktree removed but session link cleanup failed',
                { error: cleanup.error.message },
              );
          }
          return result;
        });

      if (!params.operationId) {
        return work;
      }

      const operationId = params.operationId;
      const removedPath = targetPath;
      void work
        .then((result) =>
          this.broadcastWorktreeChange({
            action: 'removed',
            operationId,
            success: result.success,
            error: result.error,
            path: removedPath,
          }),
        )
        .catch((error: unknown) => {
          const message =
            error instanceof Error ? error.message : String(error);
          void this.broadcastWorktreeChange({
            action: 'removed',
            operationId,
            success: false,
            error: message,
            path: removedPath,
          });
        });

      return { success: true, pending: true, operationId };
    });
  }

  private broadcastWorktreeChange(payload: {
    action: 'created' | 'removed';
    operationId: string;
    success: boolean;
    error?: string;
    name?: string;
    path?: string;
  }): Promise<void> {
    return this.webviewManager
      .broadcastMessage('git:worktreeChanged', payload)
      .catch((error: unknown) => {
        this.logger.error(
          '[GitRpc] Failed to broadcast git:worktreeChanged',
          error instanceof Error ? error : new Error(String(error)),
        );
      });
  }

  private remoteWritePolicy(
    root: string,
    allowGitlinks = false,
  ):
    | []
    | [
        (
          paths: readonly string[],
          gitlinks?: readonly string[],
        ) => Promise<void>,
      ] {
    if (!isRemoteCaller()) return [];
    const folders = this.workspace.getWorkspaceFolders();
    return [
      async (paths, gitlinks = []) => {
        if (!(await checkRemoteReadable(root, paths, undefined, folders)).ok) {
          throw new Error(REMOTE_FILE_REFUSAL_MESSAGE);
        }
        for (const file of paths) {
          try {
            if (
              (await fs.lstat(path.resolve(root, file))).isDirectory() &&
              !(allowGitlinks && gitlinks.includes(file))
            ) {
              throw new Error(REMOTE_FILE_REFUSAL_MESSAGE);
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
      },
    ];
  }

  /**
   * git:stage - Stage files in the git index.
   */
  private registerGitStage(): void {
    this.rpcHandler.registerMethod<GitStageParams, GitStageResult>(
      'git:stage',
      async (params) => {
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:stage',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { success: false, error: 'No workspace folder open' };
        }

        if (!params?.paths || params.paths.length === 0) {
          return { success: false, error: 'paths must be a non-empty array' };
        }

        return this.gitInfo.stageFiles(
          wsRoot,
          params.paths,
          ...this.remoteWritePolicy(wsRoot, true),
        );
      },
    );
  }

  /**
   * git:unstage - Unstage files from the git index.
   */
  private registerGitUnstage(): void {
    this.rpcHandler.registerMethod<GitUnstageParams, GitUnstageResult>(
      'git:unstage',
      async (params) => {
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:unstage',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { success: false, error: 'No workspace folder open' };
        }

        if (!params?.paths || params.paths.length === 0) {
          return { success: false, error: 'paths must be a non-empty array' };
        }

        return this.gitInfo.unstageFiles(
          wsRoot,
          params.paths,
          ...this.remoteWritePolicy(wsRoot, true),
        );
      },
    );
  }

  /**
   * git:discard - Discard working tree changes (destructive).
   */
  private registerGitDiscard(): void {
    this.rpcHandler.registerMethod<GitDiscardParams, GitDiscardResult>(
      'git:discard',
      async (params) => {
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:discard',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { success: false, error: 'No workspace folder open' };
        }

        if (!params?.paths || params.paths.length === 0) {
          return { success: false, error: 'paths must be a non-empty array' };
        }
        if (
          params.worktreeOnly !== undefined &&
          typeof params.worktreeOnly !== 'boolean'
        ) {
          return { success: false, error: 'worktreeOnly must be a boolean' };
        }
        const worktreeOnly = params.worktreeOnly === true;

        this.logger.warn(
          '[GitRpc] git:discard called — this is a destructive operation',
          { paths: params.paths, worktreeOnly } as unknown as Error,
        );

        return this.gitInfo.discardChanges(wsRoot, params.paths, {
          worktreeOnly,
          ...(isRemoteCaller()
            ? { authorizePaths: this.remoteWritePolicy(wsRoot)[0] }
            : {}),
        });
      },
    );
  }

  /**
   * git:commit - Create a commit with the provided message.
   *
   * With an `operationId`, the hook output streams to the webview as
   * throttled `git:operationOutput` pushes while the commit runs (see
   * {@link GitOperationOutputThrottle}), the last of them sent before the
   * result returns, and `git:cancelOperation` can stop it.
   */
  private registerGitCommit(): void {
    this.rpcHandler.registerMethod<GitCommitParams, GitCommitResult>(
      'git:commit',
      async (rawParams) => {
        const params = parseGitCommitParams(rawParams);
        if (!params) {
          return { success: false, error: 'Invalid commit request.' };
        }

        const wsRoot = await this.roots.resolve(
          params.workspaceRoot,
          'git:commit',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { success: false, error: 'No workspace folder open' };
        }

        if (!params.message.trim()) {
          return { success: false, error: 'Commit message cannot be empty' };
        }

        if (!params.operationId) {
          return this.gitInfo.commit(wsRoot, params.message);
        }
        return this.commitWithLiveOutput(
          wsRoot,
          params.message,
          params.operationId,
        );
      },
    );
  }

  private async commitWithLiveOutput(
    wsRoot: string,
    message: string,
    operationId: string,
  ): Promise<GitCommitResult> {
    // One error log per operation: with the webview gone every push fails.
    let failureLogged = false;
    const output = new GitOperationOutputThrottle(operationId, (payload) =>
      this.broadcastOperationOutput(payload, () => {
        if (failureLogged) return false;
        failureLogged = true;
        return true;
      }),
    );
    try {
      return await this.gitInfo.commit(wsRoot, message, {
        operationId,
        onOutput: (stream, chunk) => output.push(stream, chunk),
      });
    } finally {
      await output.flush();
    }
  }

  /** Push one output chunk; a failure is logged when `shouldLog()` says so. */
  private broadcastOperationOutput(
    payload: GitOperationOutputPayload,
    shouldLog: () => boolean,
  ): Promise<void> {
    return this.webviewManager
      .broadcastMessage('git:operationOutput', payload)
      .catch((error: unknown) => {
        if (!shouldLog()) return;
        this.logger.error(
          '[GitRpc] Failed to broadcast git:operationOutput',
          error instanceof Error ? error : new Error(String(error)),
        );
      });
  }

  /**
   * git:showFile - Show file content from HEAD revision.
   */
  private registerGitShowFile(): void {
    this.rpcHandler.registerMethod<GitShowFileParams, GitShowFileResult>(
      'git:showFile',
      async (params) => {
        const remote = isRemoteCaller();
        if (
          remote &&
          (!isCanonicalRepoRelativePath(params?.path ?? '') ||
            isRemoteRestrictedPath(params?.path ?? ''))
        ) {
          return { content: '', error: REMOTE_FILE_REFUSAL_MESSAGE };
        }
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:showFile',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { content: '' };
        }

        if (!params?.path || !params.path.trim()) {
          return { content: '' };
        }

        if (
          remote &&
          !(await this.isRemoteGitContentAllowed(wsRoot, [params.path]))
        )
          return { content: '', error: REMOTE_FILE_REFUSAL_MESSAGE };
        return this.gitInfo.showFile(wsRoot, params.path);
      },
    );
  }

  /**
   * git:diffFile - Resolve both sides of a file diff in one round trip.
   *
   * Replaces the two-call `git:showFile` + worktree-read pattern the editor
   * used for a diff tab. Both sides come back as structured outcomes, so
   * "absent at this revision" is never flattened into empty content.
   *
   * Failures answer with an `error` outcome on both sides rather than
   * rejecting: a diff tab must be able to show a persistent error state, and
   * a rejected RPC gives the renderer nothing to render.
   */
  private registerGitDiffFile(): void {
    this.rpcHandler.registerMethod<GitDiffFileParams, GitDiffFileResult>(
      'git:diffFile',
      async (rawParams) => {
        const remote = isRemoteCaller();
        const params = parseGitDiffFileParams(rawParams);
        if (!params) {
          this.logger.warn('[GitRpc] git:diffFile called with invalid params');
          return this.diffFileFailure(
            '',
            '',
            'worktree',
            'unknown',
            'Invalid diff request.',
          );
        }

        const originalPath = params.originalPath ?? params.path;
        const wsRoot = await this.roots.resolve(
          params.workspaceRoot,
          'git:diffFile',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return this.diffFileFailure(
            params.path,
            originalPath,
            params.comparison,
            'not-a-repo',
            'No workspace folder open.',
          );
        }

        const refusal = () =>
          this.diffFileFailure(
            params.path,
            originalPath,
            params.comparison,
            'permission-denied',
            REMOTE_FILE_REFUSAL_MESSAGE,
          );
        if (
          remote &&
          (!isCanonicalRepoRelativePath(params.path) ||
            !isCanonicalRepoRelativePath(originalPath) ||
            !(await this.isRemoteGitContentAllowed(wsRoot, [
              params.path,
              originalPath,
            ])))
        )
          return refusal();
        const repositoryRoots = remote
          ? await this.remoteRepositoryRoots(wsRoot)
          : null;
        if (remote && repositoryRoots === null) return refusal();
        let readFailure: { error: unknown } | undefined;
        try {
          const args = [
            wsRoot,
            {
              path: params.path,
              comparison: params.comparison,
              originalPath: params.originalPath,
            },
            this.fileSystem,
          ] as const;
          const result = remote
            ? await this.gitInfo.diffFile(
                ...args,
                this.remoteDiffOptions(repositoryRoots, (error) => {
                  readFailure = { error };
                }),
              )
            : await this.gitInfo.diffFile(...args);
          if (readFailure) throw readFailure.error;
          if (
            remote &&
            !(await this.isRemoteGitContentAllowed(wsRoot, [
              result.path,
              result.originalPath,
            ]))
          )
            return refusal();
          return result;
        } catch (error: unknown) {
          if (remote) {
            this.logRemoteDiffFailure(error);
            return refusal();
          }
          // `GitInfoService.diffFile` rejects path traversal before spawning
          // git. Surface that as a structured read error rather than an
          // unmapped transport fault, and keep the detail in the log.
          this.logger.error(
            '[GitRpc] git:diffFile rejected the request',
            error instanceof Error ? error : new Error(String(error)),
          );
          return this.diffFileFailure(
            params.path,
            originalPath,
            params.comparison,
            'unknown',
            'This file path cannot be diffed.',
          );
        }
      },
    );
  }

  /**
   * How a paired device reads a diff. The hunk write uses the same options,
   * so it works on exactly the file and the patch that the preview showed.
   */
  private remoteDiffOptions(
    roots: Awaited<ReturnType<GitRpcHandlers['remoteRepositoryRoots']>>,
    onReadFailure?: (error: unknown) => void,
  ): DiffFileReadOptions {
    return {
      literalPathspecs: true,
      // Detected rename and copy sources are relative to the repository top
      // level.
      acceptPath: (value) =>
        isCanonicalRepoRelativePath(value) &&
        !isRemoteRestrictedPath(value) &&
        roots !== null &&
        checkRemoteOpenedFile(
          path.join(roots.realTopLevel, value),
          roots.realTopLevel,
          roots.realRegistered,
        ),
      readWorktreeFile: async (absolutePath, root) => {
        try {
          return await this.readRemoteWorktreeFile(absolutePath, root);
        } catch (error: unknown) {
          onReadFailure?.(error);
          throw error;
        }
      },
    };
  }

  /**
   * Log a failed remote diff. The error text can name private paths, so only
   * its system code is kept. A policy refusal is a normal answer.
   */
  private logRemoteDiffFailure(error: unknown): void {
    if (error instanceof GitFileRefusedError) {
      this.logger.debug('[GitRpc] git:diffFile refused a remote read');
      return;
    }
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    this.logger.error('[GitRpc] git:diffFile failed for a remote caller', {
      code:
        typeof code === 'string' && /^[A-Z0-9_]+$/.test(code)
          ? code
          : 'unknown',
    });
  }

  private async isRemoteGitContentAllowed(
    root: string,
    paths: readonly string[],
  ): Promise<boolean> {
    const registeredFolders = this.workspace.getWorkspaceFolders();
    if (!(await checkRemoteRoot(root, registeredFolders))) return false;
    if (
      !(await checkRemoteReadable(root, paths, undefined, registeredFolders)).ok
    )
      return false;
    // Git object paths are relative to the repository top level, which can
    // be a parent of the open folder: judge them from there as well.
    const topLevel = await this.gitInfo.resolveRepositoryRoot(root);
    if (topLevel === null) return false;
    return (
      await checkRemoteReadable(topLevel, paths, undefined, registeredFolders)
    ).ok;
  }

  /**
   * Real paths that a remote check of a repository-relative name needs: the
   * repository top level and the open folders. Null when either is unknown.
   */
  private async remoteRepositoryRoots(
    root: string,
  ): Promise<{ realTopLevel: string; realRegistered: string[] } | null> {
    const topLevel = await this.gitInfo.resolveRepositoryRoot(root);
    if (topLevel === null) return null;
    try {
      const [realTopLevel, realRegistered] = await Promise.all([
        fs.realpath(topLevel),
        resolveRemoteRegisteredRoots(this.workspace.getWorkspaceFolders()),
      ]);
      return { realTopLevel, realRegistered };
    } catch {
      // degradation-audit: reported - an unknown root refuses the remote
      // read; the caller returns the fixed remote refusal message.
      return null;
    }
  }

  private async readRemoteWorktreeFile(
    absolutePath: string,
    root: string,
  ): Promise<
    | { readonly bytes: Buffer; readonly kind: 'file' | 'link' }
    | null
    | { outcome: 'too-large'; byteLength: number }
  > {
    let handle: fs.FileHandle;
    try {
      // Without O_NONBLOCK the open of a named pipe waits for a writer, before
      // the handle check below can refuse it. Windows has no such flag.
      handle = await fs.open(
        absolutePath,
        process.platform === 'win32'
          ? 'r'
          : constants.O_RDONLY | constants.O_NONBLOCK,
      );
    } catch (error) {
      const absent = (value: unknown) =>
        ['ENOENT', 'ENOTDIR'].includes(
          (value as NodeJS.ErrnoException)?.code ?? '',
        );
      if (absent(error)) {
        try {
          await fs.lstat(absolutePath);
        } catch (statError) {
          // degradation-audit: reported - an absent file is the normal
          // deleted-side outcome; any other error is rethrown below.
          if (absent(statError)) return null;
        }
      }
      throw error;
    }
    try {
      const opened = await handle.stat({ bigint: true });
      const [entryStat, realTarget, realRoot, realRegistered] =
        await Promise.all([
          fs.lstat(absolutePath, { bigint: true }),
          fs.realpath(absolutePath),
          fs.realpath(root),
          resolveRemoteRegisteredRoots(this.workspace.getWorkspaceFolders()),
        ]);
      const kind: 'file' | 'link' = entryStat.isSymbolicLink()
        ? 'link'
        : 'file';
      if (
        opened.nlink > 1n ||
        !opened.isFile() ||
        (kind === 'file' &&
          (entryStat.dev !== opened.dev || entryStat.ino !== opened.ino)) ||
        !checkRemoteOpenedFile(realTarget, realRoot, realRegistered)
      )
        throw new GitFileRefusedError();
      const target = await fs.stat(realTarget, { bigint: true });
      if (target.dev !== opened.dev || target.ino !== opened.ino)
        throw new GitFileRefusedError();
      if (opened.size > BigInt(GIT_DIFF_MAX_SIDE_BYTES))
        return { outcome: 'too-large', byteLength: Number(opened.size) };
      // Bound the read even when the file grows after the handle stat.
      const bytes = Buffer.alloc(GIT_DIFF_MAX_SIDE_BYTES + 1);
      let length = 0;
      while (length < bytes.length) {
        const read = await handle.read(
          bytes,
          length,
          bytes.length - length,
          length,
        );
        if (read.bytesRead === 0) break;
        length += read.bytesRead;
      }
      return length > GIT_DIFF_MAX_SIDE_BYTES
        ? { outcome: 'too-large', byteLength: length }
        : { bytes: bytes.subarray(0, length), kind };
    } finally {
      await handle.close();
    }
  }

  /**
   * A `git:diffFile` result whose two sides both failed.
   *
   * `snapshotToken` is empty because no snapshot was taken — a write path must
   * treat an empty token as "never validated", not as a match.
   */
  private diffFileFailure(
    filePath: string,
    originalPath: string,
    comparison: GitDiffComparison,
    code: GitReadErrorCode,
    message: string,
  ): GitDiffFileResult {
    const failure: GitBlobRead = { outcome: 'error', code, message };
    const absent: DiffSideRef = { kind: 'absent' };
    return {
      path: filePath,
      originalPath,
      comparison,
      original: failure,
      modified: failure,
      originalRef: absent,
      modifiedRef: absent,
      patch: null,
      hunks: [],
      snapshotToken: '',
    };
  }

  /**
   * git:applyHunks - Stage, unstage or revert selected hunks of one file.
   *
   * The only `git:*` method that writes to the index or the working tree.
   * Everything that decides whether the write is safe — the operation matrix,
   * the snapshot-staleness refusal, the dry run, the rollback — lives in
   * `GitInfoService.applyHunks` rather than here, so a host that reaches the
   * service directly cannot route around it. This method's job is the RPC
   * boundary: validate the payload before git is touched, resolve the folder
   * against the registered set, and keep raw failure detail out of the reply.
   */
  private registerGitApplyHunks(): void {
    this.rpcHandler.registerMethod<GitApplyHunksParams, GitApplyHunksResult>(
      'git:applyHunks',
      async (rawParams) => {
        // [NFR-3] Shape is proven before any subprocess is spawned.
        const params = parseGitApplyHunksParams(rawParams);
        if (!params) {
          this.logger.warn(
            '[GitRpc] git:applyHunks called with invalid params',
          );
          return {
            success: false,
            code: 'UNKNOWN',
            message: 'Invalid request.',
          };
        }

        const wsRoot = await this.roots.resolve(
          params.workspaceRoot,
          'git:applyHunks',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return {
            success: false,
            code: 'NOT_A_REPO',
            message: 'No workspace folder open.',
          };
        }

        try {
          const args = [
            wsRoot,
            {
              path: params.path,
              originalPath: params.originalPath,
              comparison: params.comparison,
              operation: params.operation,
              hunkIndices: params.hunkIndices,
              snapshotToken: params.snapshotToken,
            },
            this.fileSystem,
          ] as const;
          if (!isRemoteCaller()) return await this.gitInfo.applyHunks(...args);
          return await this.gitInfo.applyHunks(
            ...args,
            this.remoteWritePolicy(wsRoot)[0],
            this.remoteDiffOptions(await this.remoteRepositoryRoots(wsRoot)),
          );
        } catch (error: unknown) {
          // `applyHunks` maps its own failures; reaching here means something
          // escaped it entirely. Keep the detail in the log (NFR-8).
          this.logger.error(
            '[GitRpc] git:applyHunks rejected the request',
            error instanceof Error ? error : new Error(String(error)),
          );
          return {
            success: false,
            code: 'UNKNOWN',
            message: 'The selected changes could not be applied.',
          };
        }
      },
    );
  }

  /**
   * git:push - Push the current branch to its upstream remote.
   */
  private registerGitPush(): void {
    this.rpcHandler.registerMethod<GitPushParams, GitPushResult>(
      'git:push',
      async (params) => {
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:push',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { success: false, error: 'No workspace folder open' };
        }

        this.logger.debug('[GitRpc] git:push', {
          workspaceRoot: wsRoot,
        } as unknown as Error);

        return this.gitInfo.push(wsRoot);
      },
    );
  }

  /** git:pull - Fast-forward the current branch (`git pull --ff-only`). */
  private registerGitPull(): void {
    this.rpcHandler.registerMethod<GitPullParams, GitPullResult>(
      'git:pull',
      async (rawParams) => {
        const params = parseGitWorkspaceScopedParams(rawParams);
        if (!params) return { success: false, error: 'Invalid pull request.' };
        const wsRoot = await this.roots.resolve(
          params.workspaceRoot,
          'git:pull',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { success: false, error: 'No workspace folder open' };
        }
        return this.gitInfo.pull(wsRoot);
      },
    );
  }

  /** git:fetch - Update and prune remote-tracking refs (`git fetch --prune`). */
  private registerGitFetch(): void {
    this.rpcHandler.registerMethod<GitFetchParams, GitFetchResult>(
      'git:fetch',
      async (rawParams) => {
        const params = parseGitWorkspaceScopedParams(rawParams);
        if (!params) return { success: false, error: 'Invalid fetch request.' };
        const wsRoot = await this.roots.resolve(
          params.workspaceRoot,
          'git:fetch',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { success: false, error: 'No workspace folder open' };
        }
        return this.gitInfo.fetch(wsRoot);
      },
    );
  }

  /**
   * git:stashApply / git:stashPop / git:stashDrop - Mutate one stash entry.
   *
   * The stash list cache is invalidated by `GitInfoService` itself (every
   * mutating git argv drops the workspace's read cache), and the working-tree
   * change reaches the renderer through the git watcher's status push — the
   * same refresh path `git:checkout` and `git:push` rely on.
   */
  private registerGitStashMutations(): void {
    const mutations = [
      [
        'git:stashApply',
        (root: string, index: number, expectedHash?: string) =>
          expectedHash !== undefined
            ? this.gitInfo.stashApply(root, index, expectedHash)
            : this.gitInfo.stashApply(root, index),
      ],
      [
        'git:stashPop',
        (root: string, index: number, expectedHash?: string) =>
          expectedHash !== undefined
            ? this.gitInfo.stashPop(root, index, expectedHash)
            : this.gitInfo.stashPop(root, index),
      ],
      [
        'git:stashDrop',
        (root: string, index: number, expectedHash?: string) =>
          expectedHash !== undefined
            ? this.gitInfo.stashDrop(root, index, expectedHash)
            : this.gitInfo.stashDrop(root, index),
      ],
    ] as const;

    for (const [method, run] of mutations) {
      this.rpcHandler.registerMethod<GitStashRefParams, GitStashMutationResult>(
        method,
        async (rawParams) => {
          const params = parseGitStashRefParams(rawParams);
          if (!params) {
            return { success: false, error: 'Invalid stash request.' };
          }
          const wsRoot = await this.roots.resolve(
            params.workspaceRoot,
            method,
            'folder-or-worktree',
          );
          if (!wsRoot) {
            return { success: false, error: 'No workspace folder open' };
          }
          if (method === 'git:stashDrop') {
            this.logger.warn(
              '[GitRpc] git:stashDrop called — this is a destructive operation',
              { index: params.index } as unknown as Error,
            );
          }
          return params.expectedHash !== undefined
            ? run(wsRoot, params.index, params.expectedHash)
            : run(wsRoot, params.index);
        },
      );
    }
  }

  /**
   * git:stashShow - Files changed by one stash entry. The per-file diff is
   * read through `git:reviewChanges` (base `stash@{N}^1`, head `stash@{N}`)
   * and `git:reviewFile`.
   */
  private registerGitStashShow(): void {
    this.rpcHandler.registerMethod<GitStashShowParams, GitStashShowResult>(
      'git:stashShow',
      async (rawParams) => {
        const params = parseGitStashRefParams(rawParams);
        if (!params) {
          return { success: false, files: [], error: 'Invalid stash request.' };
        }
        const wsRoot = await this.roots.resolve(
          params.workspaceRoot,
          'git:stashShow',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return {
            success: false,
            files: [],
            error: 'No workspace folder open',
          };
        }
        return params.expectedHash !== undefined
          ? this.gitInfo.stashShow(wsRoot, params.index, params.expectedHash)
          : this.gitInfo.stashShow(wsRoot, params.index);
      },
    );
  }

  /**
   * git:branches - List local (and optionally remote) branches with ahead/behind counts.
   * Returns an empty result when no workspace is open (CLI adapter path).
   */
  private registerGitBranches(): void {
    this.rpcHandler.registerMethod<GitBranchesParams, GitBranchesResult>(
      'git:branches',
      async (params) => {
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:branches',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          this.logger.debug(
            '[GitRpc] git:branches called with no workspace open',
          );
          return { current: '', local: [], remote: [] };
        }

        return this.gitInfo.getBranches(wsRoot, params?.includeRemote);
      },
    );
  }

  /**
   * git:checkout - Switch branches (`git switch` semantics), optionally creating one.
   * Returns { success: false, dirty: true, conflictingPaths } when git refuses
   * because local changes would be overwritten. `stash` and `track` are passed
   * through to GitInfoService. Validates that branch param is non-empty before delegating.
   */
  private registerGitCheckout(): void {
    this.rpcHandler.registerMethod<GitCheckoutParams, GitCheckoutResult>(
      'git:checkout',
      async (params) => {
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:checkout',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { success: false, error: 'No workspace folder open' };
        }

        if (!params?.branch?.trim()) {
          return { success: false, error: 'branch is required' };
        }

        this.logger.debug('[GitRpc] git:checkout', {
          branch: params.branch,
          createNew: params.createNew,
          force: params.force,
          stash: params.stash,
          track: params.track,
        } as unknown as Error);

        return this.gitInfo.checkout(
          wsRoot,
          params.branch,
          params.createNew,
          params.force,
          {
            stash: params.stash,
            track: params.track,
            ...(isRemoteCaller()
              ? { authorizeDiscard: this.remoteWritePolicy(wsRoot, true)[0] }
              : {}),
          },
        );
      },
    );
  }

  /**
   * git:stashList - List all stash entries for the active workspace.
   */
  private registerGitStashList(): void {
    this.rpcHandler.registerMethod<GitStashListParams, GitStashListResult>(
      'git:stashList',
      async (params) => {
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:stashList',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { count: 0, entries: [] };
        }

        return this.gitInfo.stashList(wsRoot);
      },
    );
  }

  /**
   * git:tags - List tags sorted by creation date (newest first).
   */
  private registerGitTags(): void {
    this.rpcHandler.registerMethod<GitTagsParams, GitTagsResult>(
      'git:tags',
      async (params) => {
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:tags',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { tags: [] };
        }

        return this.gitInfo.getTags(wsRoot, params?.limit);
      },
    );
  }

  /**
   * git:remotes - List all configured remotes with fetch and push URLs.
   */
  private registerGitRemotes(): void {
    this.rpcHandler.registerMethod<GitRemotesParams, GitRemotesResult>(
      'git:remotes',
      async (params) => {
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:remotes',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return { remotes: [] };
        }

        return this.gitInfo.getRemotes(wsRoot);
      },
    );
  }

  /**
   * git:lastCommit - Get the last commit details for a ref (default: HEAD).
   */
  private registerGitLastCommit(): void {
    this.rpcHandler.registerMethod<GitLastCommitParams, GitLastCommitResult>(
      'git:lastCommit',
      async (params) => {
        const wsRoot = await this.roots.resolve(
          params?.workspaceRoot,
          'git:lastCommit',
          'folder-or-worktree',
        );
        if (!wsRoot) {
          return {
            hash: '',
            shortHash: '',
            subject: '',
            body: '',
            author: '',
            authorEmail: '',
            time: 0,
          };
        }

        return this.gitInfo.getLastCommit(wsRoot, params?.ref);
      },
    );
  }
}
