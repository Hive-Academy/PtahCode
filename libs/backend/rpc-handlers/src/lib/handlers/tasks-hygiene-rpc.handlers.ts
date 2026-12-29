/**
 * Doctor batch RPC handlers (TASK_2026_2412 0c + X1, plan Comp 9).
 *
 *   - tasks:hygienePlan  - read-only preview of carrier repairs and adoptions
 *   - tasks:hygieneApply - write the selected rows on a new hygiene branch and
 *                          worktree, committed once; pushes
 *                          `tasks:hygieneProgress` while it runs
 *   - tasks:hygieneUndo  - user-clicked Undo of a committed, unpublished batch
 *   - tasks:hygieneDiff    - the batch commit's patch ("View changes")
 *   - tasks:hygieneRestore - restore one archived/retired task on its own
 *                            hygiene branch (0e.9)
 *
 * Every method Zod-parses params with the schemas in `@ptah-extension/shared`
 * and resolves the root to the OPEN folder only (D17): a caller-supplied root
 * must be an authorized workspace. Typed failures come back as
 * `{ ok: false, error }`; anything unexpected is logged here and surfaced as a
 * generic error with no path in it.
 */
import * as path from 'node:path';
import { remoteTaskFolderDocumentsReadable } from '../remote-access/remote-task-documents';
import { injectable, inject } from 'tsyringe';
import {
  TOKENS,
  RpcUserError,
  readPatchSectionPaths,
} from '@ptah-extension/vscode-core';
import type {
  Logger,
  RpcHandler,
  WebviewManager,
} from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  TASK_SPECS_TOKENS,
  normalizeWorkspaceRoot,
  type HygieneOutcome,
  type TaskHygieneBatchService,
} from '@ptah-extension/task-specs';
import {
  TASKS_HYGIENE_PROGRESS_MESSAGE_TYPE,
  TasksHygieneApplyParamsSchema,
  TasksHygieneDiffParamsSchema,
  TasksHygienePlanParamsSchema,
  TasksHygieneRestoreParamsSchema,
  TasksHygieneUndoParamsSchema,
  type DoctorBatchEvidence,
  type DoctorBatchRow,
  type RpcMethodName,
  type TasksHygieneApplyParams,
  type TasksHygieneApplyResult,
  type TasksHygieneDiffParams,
  type TasksHygieneDiffResult,
  type TasksHygienePlanParams,
  type TasksHygienePlanResult,
  type TasksHygieneProgressEvent,
  type TasksHygieneRestoreParams,
  type TasksHygieneRestoreResult,
  type TasksHygieneUndoParams,
  type TasksHygieneUndoResult,
} from '@ptah-extension/shared';
import {
  findOpenWorkspaceRoot,
  isAuthorizedWorkspace,
} from '../utils/workspace-authorization';
import {
  checkRemoteReadable,
  checkRemoteRoot,
  isRemoteCaller,
  isRemoteRestrictedPath,
  REMOTE_FILE_REFUSAL_MESSAGE,
} from '../remote-access/remote-file-access-policy';

/**
 * Whether a remote caller may see this patch section: every name in its header
 * must be readable and allowed. A header that cannot be read hides the section.
 */
function isHygienePatchAllowed(
  root: string,
  file: { path: string; patch: string },
): boolean {
  const names = file.patch ? readPatchSectionPaths(file.patch)?.names : [];
  return (
    names !== undefined &&
    ![file.path, ...names].some((name) =>
      isRemoteRestrictedPath(toRootRelative(root, name)),
    )
  );
}

/** Absolute paths are judged relative to the batch root, like the other filters. */
function toRootRelative(root: string, name: string): string {
  return path.isAbsolute(name) ? path.relative(root, name) : name;
}

async function taskTitleDocumentsReadable(
  root: string,
  row: DoctorBatchRow,
  registeredFolders: readonly string[],
): Promise<boolean> {
  if (row.kind !== 'adopt') {
    const carrier = `.ptah/specs/${row.taskId}/task.md`;
    return (
      await checkRemoteReadable(root, [carrier], undefined, registeredFolders)
    ).ok;
  }
  return remoteTaskFolderDocumentsReadable(root, row.taskId, registeredFolders);
}

function sanitizeHygieneChanges(changes: readonly string[]): string[] {
  return changes.filter(
    (entry) => !entry.startsWith('+ title: ') && !entry.startsWith('status: '),
  );
}

async function sanitizeHygieneEvidence(
  root: string,
  rowReadable: boolean,
  evidence: DoctorBatchEvidence,
  registeredFolders: readonly string[],
): Promise<DoctorBatchEvidence> {
  if (!rowReadable && evidence.kind === 'carrier-defects') {
    return { ...evidence, declaredStatus: null };
  }
  if (evidence.kind === 'superseded') {
    const successorReadable =
      rowReadable &&
      (
        await checkRemoteReadable(
          root,
          [`.ptah/specs/${evidence.supersededBy}/task.md`],
          undefined,
          registeredFolders,
        )
      ).ok;
    if (!successorReadable) {
      return { ...evidence, supersededByTitle: evidence.supersededBy };
    }
  }
  return evidence;
}

@injectable()
export class TasksHygieneRpcHandlers {
  /** RPC methods owned by this handler (SHARED_HANDLERS coverage invariant). */
  static readonly METHODS = [
    'tasks:hygienePlan',
    'tasks:hygieneApply',
    'tasks:hygieneUndo',
    'tasks:hygieneDiff',
    'tasks:hygieneRestore',
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(TOKENS.WEBVIEW_MANAGER)
    private readonly webviewManager: WebviewManager,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: IWorkspaceProvider,
    @inject(TASK_SPECS_TOKENS.TASK_HYGIENE_BATCH)
    private readonly hygiene: TaskHygieneBatchService,
  ) {}

  register(): void {
    this.rpcHandler.registerMethod<
      TasksHygienePlanParams,
      TasksHygienePlanResult
    >('tasks:hygienePlan', async (params) => {
      const remote = isRemoteCaller();
      const parsed = this.parse(TasksHygienePlanParamsSchema, params);
      const root = this.resolveRoot(parsed.workspaceRoot);
      return this.guard('tasks:hygienePlan', async () => {
        const registeredFolders = this.workspace.getWorkspaceFolders();
        if (remote && !(await checkRemoteRoot(root, registeredFolders))) {
          throw new RpcUserError(REMOTE_FILE_REFUSAL_MESSAGE, 'INVALID_PARAMS');
        }
        const outcome = await this.hygiene.plan(root);
        if (!remote || !outcome.ok) {
          return this.toWire(outcome, (plan) => ({
            ok: true as const,
            plan,
          }));
        }
        const rows = await Promise.all(
          outcome.value.rows.map(async (row) => {
            const readable = await taskTitleDocumentsReadable(
              root,
              row,
              registeredFolders,
            );
            const evidence = await sanitizeHygieneEvidence(
              root,
              readable,
              row.evidence,
              registeredFolders,
            );
            if (readable) {
              return evidence === row.evidence ? row : { ...row, evidence };
            }
            const sanitized: DoctorBatchRow = {
              ...row,
              title: row.taskId,
              evidence,
              changes: sanitizeHygieneChanges(row.changes),
            };
            return row.proposedText === null
              ? sanitized
              : {
                  ...sanitized,
                  proposedText: '',
                  contentHidden: true as const,
                };
          }),
        );
        return {
          ok: true as const,
          plan: { ...outcome.value, rows },
        };
      });
    });

    this.rpcHandler.registerMethod<
      TasksHygieneApplyParams,
      TasksHygieneApplyResult
    >('tasks:hygieneApply', async (params) => {
      const parsed = this.parse(TasksHygieneApplyParamsSchema, params);
      const root = this.resolveRoot(parsed.workspaceRoot);
      return this.guard('tasks:hygieneApply', async () => {
        const outcome = await this.hygiene.apply(
          root,
          parsed.planId,
          parsed.rowIds,
          (p) => {
            void this.broadcastProgress(p);
          },
        );
        return this.toWire(outcome, (result) => ({
          ok: true as const,
          result,
        }));
      });
    });

    this.rpcHandler.registerMethod<
      TasksHygieneUndoParams,
      TasksHygieneUndoResult
    >('tasks:hygieneUndo', async (params) => {
      const parsed = this.parse(TasksHygieneUndoParamsSchema, params);
      const root = this.resolveRoot(parsed.workspaceRoot);
      return this.guard('tasks:hygieneUndo', async () =>
        this.toWire(await this.hygiene.undo(root, parsed.batchId), (value) => ({
          ok: true as const,
          batchId: value.batchId,
          commitSha: value.commitSha,
        })),
      );
    });

    this.rpcHandler.registerMethod<
      TasksHygieneDiffParams,
      TasksHygieneDiffResult
    >('tasks:hygieneDiff', async (params) => {
      const remote = isRemoteCaller();
      const parsed = this.parse(TasksHygieneDiffParamsSchema, params);
      const root = this.resolveRoot(parsed.workspaceRoot);
      return this.guard('tasks:hygieneDiff', async () =>
        this.toWire(await this.hygiene.diff(root, parsed.batchId), (value) => ({
          ok: true as const,
          files: remote
            ? value.files.map((file) =>
                isHygienePatchAllowed(root, file)
                  ? file
                  : { ...file, patch: '', contentHidden: true as const },
              )
            : value.files,
          truncated: value.truncated,
        })),
      );
    });

    this.rpcHandler.registerMethod<
      TasksHygieneRestoreParams,
      TasksHygieneRestoreResult
    >('tasks:hygieneRestore', async (params) => {
      const parsed = this.parse(TasksHygieneRestoreParamsSchema, params);
      const root = this.resolveOpenRoot(parsed.workspaceRoot);
      return this.guard('tasks:hygieneRestore', async () => {
        const outcome =
          parsed.requestId !== undefined
            ? await this.hygiene.restore(root, parsed.taskId, parsed.requestId)
            : await this.hygiene.restore(root, parsed.taskId);
        return this.toWire(outcome, (value) => ({
          ok: true as const,
          taskId: value.taskId,
          status: value.status,
          statusInferred: value.statusInferred,
          targetBranch: value.targetBranch,
          targetWorktree: value.targetWorktree,
          commitSha: value.commitSha,
        }));
      });
    });
  }

  private toWire<T, W>(
    outcome: HygieneOutcome<T>,
    onOk: (value: T) => W,
  ):
    | W
    | { ok: false; error: Extract<HygieneOutcome<T>, { ok: false }>['error'] } {
    return outcome.ok
      ? onOk(outcome.value)
      : { ok: false, error: outcome.error };
  }

  /** Progress is advisory; a failed push is logged and the batch continues. */
  private broadcastProgress(event: TasksHygieneProgressEvent): Promise<void> {
    return this.webviewManager
      .broadcastMessage(TASKS_HYGIENE_PROGRESS_MESSAGE_TYPE, event)
      .catch((error: unknown) => {
        this.logger.error(
          '[TasksHygieneRpc] progress broadcast failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      });
  }

  /**
   * Exact open workspace root only (never a child path such as a sibling
   * worktree inside `.claude-worktrees/`). Used by `tasks:hygieneRestore` so a
   * sibling checkout path cannot silently restore the repo base copy instead.
   */
  private resolveOpenRoot(requested: string | undefined): string {
    if (requested === undefined) {
      const root = this.workspace.getWorkspaceRoot();
      if (!root) {
        throw new RpcUserError(
          'No workspace folder open.',
          'WORKSPACE_NOT_OPEN',
        );
      }
      return normalizeWorkspaceRoot(root);
    }
    const openRoot = findOpenWorkspaceRoot(requested, this.workspace);
    if (!openRoot) {
      throw new RpcUserError(
        'Access denied: workspace path is not an open folder.',
        'UNAUTHORIZED_WORKSPACE',
      );
    }
    return normalizeWorkspaceRoot(openRoot);
  }

  /** Open folder only (D17); a caller-supplied root must be authorized. */
  private resolveRoot(requested: string | undefined): string {
    const root = requested ?? this.workspace.getWorkspaceRoot();
    if (!root) {
      throw new RpcUserError('No workspace folder open.', 'WORKSPACE_NOT_OPEN');
    }
    if (
      requested !== undefined &&
      !isAuthorizedWorkspace(requested, this.workspace)
    ) {
      throw new RpcUserError(
        'Access denied: workspace path is not an open folder.',
        'UNAUTHORIZED_WORKSPACE',
      );
    }
    return normalizeWorkspaceRoot(root);
  }

  private parse<T>(
    schema: { safeParse: (v: unknown) => { success: boolean; data?: T } },
    params: unknown,
  ): T {
    const result = schema.safeParse(params ?? {});
    if (!result.success || result.data === undefined) {
      throw new RpcUserError(
        'Invalid task hygiene request parameters.',
        'INVALID_PARAMS',
      );
    }
    return result.data;
  }

  /** Log an unexpected failure server-side; the client gets no path (R4.4). */
  private async guard<T>(method: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error: unknown) {
      if (error instanceof RpcUserError) throw error;
      this.logger.error(
        `[TasksHygieneRpc] ${method} failed`,
        error instanceof Error ? error : new Error(String(error)),
      );
      throw new Error('The task hygiene batch failed unexpectedly.', {
        cause: error,
      });
    }
  }
}
