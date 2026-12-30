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
import * as fs from 'node:fs/promises';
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
  computeDoctorBatchCloseOut,
  isSingleTaskPathSegment,
  type DoctorBatchPlan,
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
  REMOTE_FILE_REFUSAL_MESSAGE,
} from '../remote-access/remote-file-access-policy';

/**
 * Whether a remote caller may see this patch section. Every name in its header
 * must pass the policy of a direct read, and the changed file must be a regular
 * file in the workspace: nothing can be checked for a name that is not there.
 * A section that creates a `task.md` holds text of the folder's documents, and
 * the open checkout does not have the file yet, so the documents are checked.
 * A carrier that gets a link to a task with a refused carrier is hidden too.
 * A header that cannot be read hides the section.
 */
async function isHygieneFileReadable(
  root: string,
  file: { path: string; patch: string },
  registeredFolders: readonly string[],
): Promise<boolean> {
  const names = file.patch ? readPatchSectionPaths(file.patch)?.names : [];
  if (
    names === undefined ||
    !(
      await checkRemoteReadable(
        root,
        [file.path, ...names],
        undefined,
        registeredFolders,
      )
    ).ok
  )
    return false;
  const folderName = /^\.ptah\/specs\/([^/]+)\/task\.md$/.exec(file.path)?.[1];
  if (folderName !== undefined) {
    const successors = await Promise.all(
      addedSuccessors(file.patch).map((taskId) =>
        carrierReadable(root, taskId, registeredFolders),
      ),
    );
    if (!successors.every(Boolean)) return false;
  }
  const creates = file.patch
    .split('\n@@ ', 1)[0]
    .split('\n')
    .some((line) => line.startsWith('new file mode '));
  try {
    if (folderName !== undefined && creates) {
      const folder = await fs.stat(path.join(root, '.ptah/specs', folderName));
      return (
        folder.isDirectory() &&
        (await remoteTaskFolderDocumentsReadable(
          root,
          folderName,
          registeredFolders,
        ))
      );
    }
    return (await fs.stat(path.resolve(root, file.path))).isFile();
  } catch {
    // degradation-audit: reported - the result tells that files are hidden.
    return false;
  }
}

/** The commit files that a remote caller may see. */
async function readableHygieneFiles(
  root: string,
  files: readonly { path: string; patch: string }[],
  registeredFolders: readonly string[],
): Promise<{ path: string; patch: string }[]> {
  const readable = await Promise.all(
    files.map((file) => isHygieneFileReadable(root, file, registeredFolders)),
  );
  return files.filter((_, index) => readable[index]);
}

/** Whether the open checkout has this carrier and a remote caller may read it. */
async function carrierReadable(
  root: string,
  taskId: string,
  registeredFolders: readonly string[],
): Promise<boolean> {
  if (!isSingleTaskPathSegment(taskId)) return false;
  const carrier = `.ptah/specs/${taskId}/task.md`;
  try {
    return (
      (await checkRemoteReadable(root, [carrier], undefined, registeredFolders))
        .ok && (await fs.stat(path.join(root, carrier))).isFile()
    );
  } catch {
    // degradation-audit: reported - the caller refuses or leaves out the task.
    return false;
  }
}

async function taskDocumentsReadable(
  root: string,
  row: { readonly kind: string; readonly taskId: string },
  registeredFolders: readonly string[],
): Promise<boolean> {
  return row.kind === 'adopt'
    ? isSingleTaskPathSegment(row.taskId) &&
        remoteTaskFolderDocumentsReadable(root, row.taskId, registeredFolders)
    : carrierReadable(root, row.taskId, registeredFolders);
}

/** A successor is known only from the text of the successor's own file. */
async function isRowVisible(
  root: string,
  row: DoctorBatchRow,
  registeredFolders: readonly string[],
): Promise<boolean> {
  const successor =
    row.evidence.kind === 'superseded'
      ? row.evidence.supersededBy
      : row.supersededBy;
  return (
    (await taskDocumentsReadable(root, row, registeredFolders)) &&
    (successor === undefined ||
      (await carrierReadable(root, successor, registeredFolders)))
  );
}

/** The plan without the rows that hold text of a refused file. */
async function remoteHygienePlan(
  root: string,
  plan: DoctorBatchPlan,
  registeredFolders: readonly string[],
): Promise<DoctorBatchPlan> {
  const visible = await Promise.all(
    plan.rows.map((row) => isRowVisible(root, row, registeredFolders)),
  );
  const rows = plan.rows.filter((_, index) => visible[index]);
  return {
    ...plan,
    rows,
    plannedCloseOutRuns: computeDoctorBatchCloseOut(
      rows.filter((row) => row.defaultSelected),
      plan,
    ).admittedRunRowIds.length,
  };
}

/** The tasks that a carrier patch adds as `superseded_by`. */
function addedSuccessors(patch: string): string[] {
  return [...patch.matchAll(/^\+superseded_by:(.*)$/gm)].map(([, value]) =>
    value.trim().replace(/^(['"])(.*)\1$/, '$2'),
  );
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
        return {
          ok: true as const,
          plan: await remoteHygienePlan(root, outcome.value, registeredFolders),
        };
      });
    });

    this.rpcHandler.registerMethod<
      TasksHygieneApplyParams,
      TasksHygieneApplyResult
    >('tasks:hygieneApply', async (params) => {
      const remote = isRemoteCaller();
      const parsed = this.parse(TasksHygieneApplyParamsSchema, params);
      const root = this.resolveRoot(parsed.workspaceRoot);
      return this.guard('tasks:hygieneApply', async () => {
        if (remote)
          await this.requireReadableRows(root, parsed.planId, parsed.rowIds);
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
      return this.guard('tasks:hygieneDiff', async () => {
        const registeredFolders = this.workspace.getWorkspaceFolders();
        if (remote && !(await checkRemoteRoot(root, registeredFolders))) {
          throw new RpcUserError(REMOTE_FILE_REFUSAL_MESSAGE, 'INVALID_PARAMS');
        }
        const outcome = await this.hygiene.diff(root, parsed.batchId);
        const files =
          remote && outcome.ok
            ? await readableHygieneFiles(
                root,
                outcome.value.files,
                registeredFolders,
              )
            : undefined;
        return this.toWire(outcome, (value) => ({
          ok: true as const,
          files: files ?? value.files,
          truncated: value.truncated,
          ...(files && files.length < value.files.length
            ? { someFilesHidden: true as const }
            : {}),
        }));
      });
    });

    this.rpcHandler.registerMethod<
      TasksHygieneRestoreParams,
      TasksHygieneRestoreResult
    >('tasks:hygieneRestore', async (params) => {
      const remote = isRemoteCaller();
      const parsed = this.parse(TasksHygieneRestoreParamsSchema, params);
      const root = this.resolveOpenRoot(parsed.workspaceRoot);
      return this.guard('tasks:hygieneRestore', async () => {
        // The answer holds the status that is in the file.
        if (
          remote &&
          !(await carrierReadable(
            root,
            parsed.taskId,
            this.workspace.getWorkspaceFolders(),
          ))
        )
          throw new RpcUserError(REMOTE_FILE_REFUSAL_MESSAGE, 'INVALID_PARAMS');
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

  /**
   * Refuse a remote apply of a row that the remote plan does not show. Apply
   * writes text of the task's file and the id of its successor into a new
   * worktree, where the caller could read them. The refusal does not tell a
   * hidden row from an unknown or invalid one.
   */
  private async requireReadableRows(
    root: string,
    planId: string,
    rowIds: readonly string[],
  ): Promise<void> {
    const refusal = new RpcUserError(
      REMOTE_FILE_REFUSAL_MESSAGE,
      'INVALID_PARAMS',
    );
    // A row id is `<kind>:<folderName>`.
    const rows = rowIds.map((rowId) => {
      const separator = rowId.indexOf(':');
      return {
        kind: rowId.slice(0, Math.max(separator, 0)),
        taskId: rowId.slice(separator + 1),
      };
    });
    // Before any file access: the id becomes part of a path.
    if (
      !rows.every(({ kind, taskId }) => kind && isSingleTaskPathSegment(taskId))
    )
      throw refusal;
    const successors = this.hygiene.successorsFor(planId, rowIds);
    // Apply answers for a plan that is not held, and writes nothing.
    if (successors === null) return;
    if (!rowIds.every((rowId) => successors.has(rowId))) throw refusal;
    const registeredFolders = this.workspace.getWorkspaceFolders();
    const readable = await Promise.all([
      ...rows.map((row) => taskDocumentsReadable(root, row, registeredFolders)),
      ...[...new Set([...successors.values()].flat())].map((taskId) =>
        carrierReadable(root, taskId, registeredFolders),
      ),
    ]);
    if (!readable.every(Boolean)) throw refusal;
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
