/**
 * `tasks:gitReconcileReport` — read-only git merged-evidence report
 * (TASK_2026_2412 Comp 6, acceptance 0b.1-0b.7).
 *
 * Writes nothing and starts nothing: it never calls `index.ensureStarted`
 * (which writes `.ptah/specs/README.md`) and never touches the writer. It
 * always scans the carriers read-only, like `tasks:doctorPlan`. The index is
 * not consulted: a started latch can still be mid warm-up, and `index.list()`
 * turns a store-read failure into an empty list, so neither can tell an empty
 * workspace from an unread one (PR #1703 review). Kept out of
 * `tasks-rpc.handlers.ts` so P2 does not edit that file.
 */
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type {
  RpcMethodName,
  TaskGitEvidenceVerdict,
  TaskGitReconcileEntry,
  TaskStatus,
  TasksGitReconcileReportParams,
  TasksGitReconcileReportResult,
} from '@ptah-extension/shared';
import {
  TASK_SPECS_TOKENS,
  evidenceForTask,
  normalizeWorkspaceRoot,
  type GitEvidenceErrorCode,
  type GitMergedEvidenceService,
  type TaskScannerService,
} from '@ptah-extension/task-specs';
import {
  RpcUserError,
  TOKENS,
  type Logger,
  type RpcHandler,
} from '@ptah-extension/vscode-core';
import {
  checkRemoteRoot,
  isRemoteCaller,
  REMOTE_FILE_REFUSAL_MESSAGE,
} from '../remote-access/remote-file-access-policy';
import {
  hideRestrictedTaskRows,
  isHiddenTaskRow,
} from '../remote-access/remote-task-rows';
import { isAuthorizedWorkspace } from '../utils/workspace-authorization';

const METHOD = 'tasks:gitReconcileReport';

const ParamsSchema = z.object({ workspaceRoot: z.string().min(1).optional() });

/** 0b.1: the report covers non-terminal carriers only. */
const REPORTED_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  'backlog',
  'in_progress',
  'in_review',
  'blocked',
]);

/** Fixed client-facing messages; the raw evidence message stays in the host log. */
const EVIDENCE_ERROR_MESSAGES: Readonly<Record<GitEvidenceErrorCode, string>> =
  {
    NOT_A_REPOSITORY: 'The workspace folder is not a git repository.',
    GIT_UNAVAILABLE: 'git is not installed or not on PATH.',
    NO_BASE_BRANCH:
      'No default branch (origin/HEAD, main or master) was found.',
    GIT_FAILED: 'Reading the git history failed.',
  };

@injectable()
export class TasksEvidenceRpcHandlers {
  static readonly METHODS = [
    METHOD,
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: IWorkspaceProvider,
    @inject(TASK_SPECS_TOKENS.TASK_SCANNER)
    private readonly scanner: Pick<TaskScannerService, 'scan'>,
    @inject(TASK_SPECS_TOKENS.GIT_MERGED_EVIDENCE)
    private readonly evidence: Pick<GitMergedEvidenceService, 'read'>,
  ) {}

  register(): void {
    this.rpcHandler.registerMethod<
      TasksGitReconcileReportParams,
      TasksGitReconcileReportResult
    >(METHOD, async (params: unknown) => this.report(params));
    this.logger.debug('Tasks evidence RPC handler registered', {
      method: METHOD,
    });
  }

  private async report(
    params: unknown,
  ): Promise<TasksGitReconcileReportResult> {
    const remote = isRemoteCaller();
    const parsed = ParamsSchema.safeParse(params ?? {});
    if (!parsed.success) {
      throw new RpcUserError(
        'Invalid task request parameters.',
        'INVALID_PARAMS',
      );
    }
    const root = this.resolveRoot(parsed.data.workspaceRoot);
    const folders = this.workspace.getWorkspaceFolders();
    if (remote && !(await checkRemoteRoot(root, folders))) {
      throw new RpcUserError(REMOTE_FILE_REFUSAL_MESSAGE, 'INVALID_PARAMS');
    }
    try {
      const read = await this.evidence.read(root);
      // 0b.6: a typed error, never a partial result shown as complete.
      // The service message can carry an absolute path or raw git stderr: log
      // it here and return a fixed message per code across the RPC boundary.
      if (!read.ok) {
        this.logger.warn(`[TasksEvidenceRpc] ${METHOD} evidence unavailable`, {
          code: read.error.code,
          message: read.error.message,
        });
        return {
          ok: false,
          error: {
            code: read.error.code,
            message: EVIDENCE_ERROR_MESSAGES[read.error.code],
          },
        };
      }

      const scan = await this.scanner.scan(root);
      // An absent or empty `.ptah/specs/` is a complete empty report; an
      // unreadable folder or carrier is an incomplete one and never `ok`.
      const unreadable = scan.excluded.filter(
        (folder) => folder.reason === 'unreadable',
      ).length;
      if (scan.specsDirUnreadable || unreadable > 0) {
        return {
          ok: false,
          error: {
            code: 'CARRIERS_UNREADABLE',
            message: scan.specsDirUnreadable
              ? 'The task folder could not be read.'
              : `${unreadable} task carrier(s) could not be read.`,
          },
        };
      }

      const counts: Record<TaskGitEvidenceVerdict, number> = {
        merged: 0,
        indeterminate: 0,
        'no-evidence': 0,
      };
      const entries: TaskGitReconcileEntry[] = [];
      const tasks = remote
        ? await hideRestrictedTaskRows(root, scan.tasks, folders)
        : scan.tasks;
      for (const task of tasks) {
        // A hidden row has a placeholder status, not the one in its file. All
        // of them are left out: to leave out only the finished ones would tell
        // the caller which hidden tasks are finished.
        if (isHiddenTaskRow(task)) continue;
        const carrierStatus = task.carrierStatus ?? task.status;
        if (!REPORTED_STATUSES.has(carrierStatus)) continue;
        const found = evidenceForTask(read.snapshot, task.id);
        const verdict = found?.verdict ?? 'no-evidence';
        counts[verdict] += 1;
        entries.push({
          taskId: task.id,
          title: task.title,
          carrierStatus,
          verdict,
          strength: found?.strength ?? null,
          commits: found ? found.commits.map((commit) => ({ ...commit })) : [],
        });
      }
      entries.sort((a, b) => a.taskId.localeCompare(b.taskId));
      return {
        ok: true,
        base: read.snapshot.base,
        baseSha: read.snapshot.baseSha,
        commitsRead: read.snapshot.commitsRead,
        entries,
        counts,
      };
    } catch (error: unknown) {
      if (error instanceof RpcUserError) throw error;
      // The raw error may carry an absolute path; log it here, return a generic message.
      this.logger.error(
        `[TasksEvidenceRpc] ${METHOD} failed`,
        error instanceof Error ? error : new Error(String(error)),
      );
      throw new Error('Git reconcile report failed.');
    }
  }

  /** Same rule as `TasksRpcHandlers.resolveRoot`: an open folder or a path inside one. */
  private resolveRoot(requested: string | undefined): string {
    const root = requested ?? this.workspace.getWorkspaceRoot();
    if (!root) {
      throw new RpcUserError('No workspace folder open.', 'WORKSPACE_NOT_OPEN');
    }
    // Authorize the exact path that is read. `isPathWithinRoots` treats `\` as a
    // separator on every OS but `path.resolve` does not on POSIX, so checking
    // the raw input could admit `/ws/a\b/../../x` and then read `/x`.
    const normalized = normalizeWorkspaceRoot(root);
    if (
      requested !== undefined &&
      !isAuthorizedWorkspace(normalized, this.workspace)
    ) {
      throw new RpcUserError(
        'Access denied: workspace path is not an open folder.',
        'UNAUTHORIZED_WORKSPACE',
      );
    }
    return normalized;
  }
}
