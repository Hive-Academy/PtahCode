/**
 * `tasks:gitReconcileReport` — read-only git merged-evidence report
 * (TASK_2026_2412 Comp 6, acceptance 0b.1-0b.7).
 *
 * Writes nothing and starts nothing: it never calls `index.ensureStarted`
 * (which writes `.ptah/specs/README.md`) and never touches the writer. When
 * the index is already started it reads the listed rows; otherwise it scans
 * the folders read-only, like `tasks:doctorPlan`. Kept out of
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
  TaskSpecSummary,
  TaskStatus,
  TasksGitReconcileReportParams,
  TasksGitReconcileReportResult,
} from '@ptah-extension/shared';
import {
  TASK_SPECS_TOKENS,
  evidenceForTask,
  normalizeWorkspaceRoot,
  type GitMergedEvidenceService,
  type TaskIndexService,
  type TaskScannerService,
} from '@ptah-extension/task-specs';
import {
  RpcUserError,
  TOKENS,
  type Logger,
  type RpcHandler,
} from '@ptah-extension/vscode-core';
import { isAuthorizedWorkspace } from '../utils/workspace-authorization';

const METHOD = 'tasks:gitReconcileReport';

const ParamsSchema = z.object({ workspaceRoot: z.string().min(1).optional() });

/** 0b.1: the report covers non-terminal carriers only. */
const REPORTED_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  'backlog', 'in_progress', 'in_review', 'blocked',
]);

@injectable()
export class TasksEvidenceRpcHandlers {
  static readonly METHODS = [METHOD] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: IWorkspaceProvider,
    @inject(TASK_SPECS_TOKENS.TASK_INDEX_SERVICE)
    private readonly index: Pick<TaskIndexService, 'isStarted' | 'list'>,
    @inject(TASK_SPECS_TOKENS.TASK_SCANNER)
    private readonly scanner: Pick<TaskScannerService, 'scan'>,
    @inject(TASK_SPECS_TOKENS.GIT_MERGED_EVIDENCE)
    private readonly evidence: Pick<GitMergedEvidenceService, 'read'>,
  ) {}

  register(): void {
    this.rpcHandler.registerMethod<TasksGitReconcileReportParams, TasksGitReconcileReportResult>(
      METHOD,
      async (params: unknown) => this.report(params),
    );
    this.logger.debug('Tasks evidence RPC handler registered', { method: METHOD });
  }

  private async report(params: unknown): Promise<TasksGitReconcileReportResult> {
    const parsed = ParamsSchema.safeParse(params ?? {});
    if (!parsed.success) {
      throw new RpcUserError('Invalid task request parameters.', 'INVALID_PARAMS');
    }
    const root = this.resolveRoot(parsed.data.workspaceRoot);
    try {
      const read = await this.evidence.read(root);
      // 0b.6: a typed error, never a partial result shown as complete.
      if (!read.ok) return { ok: false, error: read.error };

      const counts: Record<TaskGitEvidenceVerdict, number> = {
        merged: 0, indeterminate: 0, 'no-evidence': 0,
      };
      const entries: TaskGitReconcileEntry[] = [];
      for (const task of await this.carrierRows(root)) {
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

  /** Index rows when already started; otherwise a read-only folder scan. */
  private async carrierRows(root: string): Promise<readonly TaskSpecSummary[]> {
    if (this.index.isStarted(root)) return (await this.index.list(root)).tasks;
    return (await this.scanner.scan(root)).tasks;
  }

  /** Same rule as `TasksRpcHandlers.resolveRoot`: an open folder or a path inside one. */
  private resolveRoot(requested: string | undefined): string {
    const root = requested ?? this.workspace.getWorkspaceRoot();
    if (!root) {
      throw new RpcUserError('No workspace folder open.', 'WORKSPACE_NOT_OPEN');
    }
    if (requested !== undefined && !isAuthorizedWorkspace(requested, this.workspace)) {
      throw new RpcUserError(
        'Access denied: workspace path is not an open folder.',
        'UNAUTHORIZED_WORKSPACE',
      );
    }
    return normalizeWorkspaceRoot(root);
  }
}
