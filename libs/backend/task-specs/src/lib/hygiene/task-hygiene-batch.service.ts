/**
 * `TaskHygieneBatchService` — plan, apply, undo and diff one doctor batch
 * (TASK_2026_2412 0c + X1, plan Comp 9).
 *
 * Host-neutral: it reads the OPEN root to plan, and every git step goes
 * through {@link TaskHygieneGitPort}. It never writes into the open root:
 * apply writes carriers only inside the worktree `prepare` created, with the
 * writer's `notify: false`, so that throwaway root never starts an index,
 * a watcher or a transition-detector pass.
 *
 * Safety rules this file keeps:
 *  - Nothing is written before the user confirms (0c.3): `plan()` reads only.
 *  - Only selected rows change (0c.4); every row's bytes are compared with
 *    the previewed `currentText` first (`changed-since-preview`).
 *  - One failing item never aborts the batch silently (X1.4).
 *  - Internal rollback is `abortPrepared` only. `discardCommitted` runs only
 *    from a user's Undo, after `describeBatch` proves the commit is the
 *    host's own and unpublished (D6).
 *  - X1: at most `queueCap` rows that become terminal are applied per batch
 *    while the close-out hook is enabled; the rest are skipped `queue-cap`.
 */
import { inject, injectable } from 'tsyringe';
import { randomUUID } from 'node:crypto';
import * as path from 'path';
import {
  PLATFORM_TOKENS,
  FileType,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  CARRIER_FILE,
  TASK_STATUSES,
  computeDoctorBatchCloseOut,
  retirementSuccessors,
  isSingleTaskPathSegment,
  labelKey,
  type DoctorBatchEvidence,
  type DoctorBatchItemOutcome,
  type DoctorBatchPlan,
  type DoctorBatchResult,
  type DoctorBatchRow,
  type TaskSpecSummary,
  type TaskStatus,
  type TasksHygieneError,
  type TasksHygieneErrorCode,
} from '@ptah-extension/shared';
import { normalizeWorkspaceRoot } from '../normalize-workspace-root';
import {
  ARCHIVED_LABEL,
  hasArchivedLabel,
  parseTaskFile,
  readRawFrontmatterLabels,
  updateFrontmatter,
  type TaskFrontmatter,
} from '../task-frontmatter';
import {
  TaskDoctorService,
  type AdoptAction,
  type CarrierRepairProposal,
} from '../task-doctor.service';
import { TaskWriterService } from '../task-writer.service';
import { TASK_SPECS_TOKENS } from '../di/tokens';
import type { GitMergedEvidenceService } from '../git-evidence/git-merged-evidence.service';
import { evidenceForTask } from '../git-evidence/git-evidence-classifier';
import {
  HYGIENE_STAMP_RE,
  HYGIENE_TRAILER_KEY,
  TASK_HYGIENE_GIT_PORT,
  hygieneBranchName,
  hygieneCommitSubject,
  hygieneWorktreePath,
  isHygieneError,
  type ExistingHygieneRestoreBranch,
  type HygieneBaseTarget,
  type HygieneBatchDescription,
  type PreparedHygieneWorktree,
  type TaskHygieneGitPort,
} from './task-hygiene-git.port';

/** Plans expire so a stale preview can never be applied (plan Comp 9). */
export const HYGIENE_PLAN_TTL_MS = 15 * 60_000;
const MAX_HELD_PLANS = 8;
const MAX_REMEMBERED_RESTORES = 128;
const DAY_MS = 86_400_000;
const TERMINAL: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  'done',
  'cancelled',
]);
const VALID_STATUSES: ReadonlySet<string> = new Set<string>(TASK_STATUSES);
/** `Ptah-Hygiene: <taskId> <kind> from=<status>` — the value part. */
const TRAILER_VALUE_RE =
  /^\S+ (repair|adopt|merged|superseded|artifacts|restore) from=\S+$/;

/** Retirement mutation planned for one carrier; applied with `notify: false`. */
interface RetireProposal {
  currentText: string;
  /** U-P4-1: every confirmed retirement row transitions to `cancelled` + `archived`. */
  nextStatus: 'cancelled';
  supersededBy?: string;
  supersededRelation?: 'duplicates' | 'relates_to';
}

/** A planned row plus the bytes apply needs; never leaves this service. */
interface HeldRow {
  row: DoctorBatchRow;
  folderName: string;
  /** Status before the change, for the trailer; `none` when undeclared. */
  fromStatus: string;
  repair?: CarrierRepairProposal;
  adopt?: AdoptAction;
  retire?: RetireProposal;
}

interface HeldPlan {
  planId: string;
  openRoot: string;
  mainRoot: string;
  stamp: string;
  expiresAt: number;
  rows: Map<string, HeldRow>;
}

export type HygieneOutcome<T> =
  { ok: true; value: T } | { ok: false; error: TasksHygieneError };

export interface HygieneRestoreReceipt {
  taskId: string;
  status: TaskStatus;
  statusInferred: boolean;
  targetBranch: string;
  targetWorktree: string;
  commitSha: string;
}

export type HygieneProgressListener = (progress: {
  batchId: string;
  done: number;
  total: number;
}) => void;

/** UTC `yyyyMMdd-HHmmss`. */
export function hygieneStamp(epochMs: number): string {
  const d = new Date(epochMs);
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`
  );
}

function fail<T>(
  code: TasksHygieneErrorCode,
  message: string,
  guard?: string,
): HygieneOutcome<T> {
  return {
    ok: false,
    error: guard ? { code, message, guard } : { code, message },
  };
}

function outcome(
  held: HeldRow,
  reason?: string,
  message?: string,
): DoctorBatchItemOutcome {
  return {
    rowId: held.row.id,
    taskId: held.row.taskId,
    kind: held.row.kind,
    ...(reason ? { reason } : {}),
    ...(message ? { message } : {}),
  };
}

function repairChanges(proposal: CarrierRepairProposal): string[] {
  const changes: string[] = [];
  if (proposal.defects.includes('bom')) changes.push('strip BOM');
  if (proposal.defects.includes('no-frontmatter'))
    changes.push('+ frontmatter');
  if (proposal.statusInferred) {
    changes.push(`status: ${proposal.proposedStatus} (inferred)`);
  } else if (proposal.declaredStatus !== proposal.proposedStatus) {
    changes.push(
      `status: ${proposal.declaredStatus ?? 'none'} → ${proposal.proposedStatus}`,
    );
  }
  if (proposal.defects.includes('title-missing'))
    changes.push(`+ title: ${proposal.title}`);
  return changes;
}

function parseTaskIdOrder(
  folderName: string,
): readonly [number, number] | null {
  const match = /^TASK_(\d{4})_(\d+)(?:_|$)/.exec(folderName);
  if (!match) return null;
  return [Number(match[1]), Number(match[2])];
}

function isLaterTask(
  later: TaskSpecSummary,
  earlier: TaskSpecSummary,
): boolean {
  const laterTs = later.created ? Date.parse(later.created) : Number.NaN;
  const earlierTs = earlier.created ? Date.parse(earlier.created) : Number.NaN;
  if (
    !Number.isNaN(laterTs) &&
    !Number.isNaN(earlierTs) &&
    laterTs !== earlierTs
  ) {
    return laterTs > earlierTs;
  }
  const a = parseTaskIdOrder(later.folderName);
  const b = parseTaskIdOrder(earlier.folderName);
  if (a && b) {
    return a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1];
  }
  return false;
}

function findSuccessor(
  candidate: TaskSpecSummary,
  tasks: readonly TaskSpecSummary[],
): {
  successor: TaskSpecSummary;
  relation: 'duplicates' | 'relates_to';
} | null {
  let best: {
    successor: TaskSpecSummary;
    relation: 'duplicates' | 'relates_to';
  } | null = null;
  for (const other of tasks) {
    if (other.folderName === candidate.folderName) continue;
    if (other.archived || other.status === 'cancelled') continue;
    let relation: 'duplicates' | 'relates_to' | null = null;
    if (other.duplicates.includes(candidate.folderName))
      relation = 'duplicates';
    else if (other.relatesTo.includes(candidate.folderName))
      relation = 'relates_to';
    if (relation === null) continue;
    if (!isLaterTask(other, candidate)) continue;
    if (best === null) {
      best = { successor: other, relation };
      continue;
    }
    // Prefer `duplicates` over `relates_to`, then newer task, then lexical id.
    if (best.relation !== relation) {
      if (relation === 'duplicates') best = { successor: other, relation };
      continue;
    }
    if (
      isLaterTask(other, best.successor) ||
      (!isLaterTask(best.successor, other) &&
        other.folderName.localeCompare(best.successor.folderName) > 0)
    ) {
      best = { successor: other, relation };
    }
  }
  return best;
}

function extractContradictionArtifacts(message: string): string[] {
  const match = /declares 'backlog' but holds (.+?) —/.exec(message);
  if (!match) return [];
  return match[1]
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function hasStatusInferredFlag(raw: string): boolean {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) return false;
  return /^status_inferred:\s*true\s*$/m.test(match[1]);
}

@injectable()
export class TaskHygieneBatchService {
  private readonly plans = new Map<string, HeldPlan>();
  /** stamps handed out by this process, so two plans never share a branch name. */
  private readonly reservedStamps = new Set<string>();
  /** batchId → delivery, for Undo/diff in this process. */
  private readonly batches = new Map<
    string,
    { mainRoot: string; commitSha: string }
  >();
  /** In-flight restores keyed by `${mainRoot}\0${taskId}` so concurrent/retry calls share one branch. */
  private readonly inFlightRestores = new Map<
    string,
    Promise<HygieneOutcome<HygieneRestoreReceipt>>
  >();
  /** Committed restore receipts keyed by `${mainRoot}\0${taskId}\0${requestId}` (verified live against git). */
  private readonly completedRestoreRequests = new Map<
    string,
    { mainRoot: string; stamp: string; receipt: HygieneRestoreReceipt }
  >();
  /** Committed restore receipts keyed by commitSha so re-restore on an existing branch preserves exact statusInferred. */
  private readonly restoreReceiptsByCommit = new Map<
    string,
    HygieneRestoreReceipt
  >();

  constructor(
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fs: IFileSystemProvider,
    @inject(TOKENS.LOGGER)
    private readonly logger: Logger,
    @inject(TASK_SPECS_TOKENS.TASK_DOCTOR)
    private readonly doctor: TaskDoctorService,
    @inject(TASK_SPECS_TOKENS.TASK_WRITER)
    private readonly writer: TaskWriterService,
    @inject(TASK_HYGIENE_GIT_PORT)
    private readonly git: TaskHygieneGitPort,
    @inject(TASK_SPECS_TOKENS.GIT_MERGED_EVIDENCE, { isOptional: true })
    private readonly mergedEvidence: Pick<
      GitMergedEvidenceService,
      'read'
    > | null = null,
  ) {}

  // -------------------------------------------------------------------------
  // plan — reads only (0c.3)
  // -------------------------------------------------------------------------

  async plan(workspaceRoot: string): Promise<HygieneOutcome<DoctorBatchPlan>> {
    const openRoot = normalizeWorkspaceRoot(workspaceRoot);
    let base: Awaited<ReturnType<TaskHygieneGitPort['resolveBase']>>;
    try {
      base = await this.git.resolveBase(openRoot);
    } catch (error: unknown) {
      return this.gitFailure(
        error,
        'GIT_HISTORY_UNREADABLE',
        'Could not read git history.',
      );
    }

    const held = new Map<string, HeldRow>();
    const claimed = new Set<string>();
    let openTasksChecked: number;
    let commitsRead = 0;
    try {
      const specsDir = path.join(openRoot, '.ptah', 'specs');
      openTasksChecked = await this.countTaskFolders(specsDir);
      for (const proposal of await this.doctor.planCarrierRepairs(openRoot)) {
        const row: DoctorBatchRow = {
          id: `repair:${proposal.folderName}`,
          kind: 'repair',
          taskId: proposal.folderName,
          title: proposal.title,
          evidence: {
            kind: 'carrier-defects',
            defects: [...proposal.defects],
            declaredStatus: proposal.declaredStatus,
          },
          changes: repairChanges(proposal),
          // A carrier that failed to parse was off the board; after the repair
          // it appears with its status, so any terminal status counts (X1
          // errs on the side of counting). That includes a `title-missing`
          // repair of a carrier whose status was already valid. A BOM-only
          // fix changes no status.
          becomesTerminal:
            TERMINAL.has(proposal.proposedStatus) &&
            proposal.defects.some((d) => d !== 'bom'),
          defaultSelected: true,
          proposedText: proposal.proposedText,
          ageDays: await this.ageDays(
            path.join(specsDir, proposal.folderName, CARRIER_FILE),
          ),
        };
        claimed.add(proposal.folderName);
        held.set(row.id, {
          row,
          folderName: proposal.folderName,
          fromStatus: proposal.declaredStatus?.replace(/\s+/g, '_') || 'none',
          repair: proposal,
        });
      }
      const doctorPlan = await this.doctor.plan(openRoot);
      if (!doctorPlan.ok) {
        return fail('SCAN_FAILED', doctorPlan.error.message);
      }
      for (const action of doctorPlan.plan.actions) {
        if (action.kind !== 'adopt') continue;
        const row: DoctorBatchRow = {
          id: `adopt:${action.folderName}`,
          kind: 'adopt',
          taskId: action.folderName,
          title: action.title,
          evidence: {
            kind: 'adoption',
            inferredStatus: action.status,
            inferredFrom: [...action.inferredFrom],
          },
          changes: ['+ task.md', `status: ${action.status} (inferred)`],
          becomesTerminal: TERMINAL.has(action.status),
          defaultSelected: true,
          proposedText: null,
          ageDays: await this.ageDays(path.join(specsDir, action.folderName)),
        };
        claimed.add(action.folderName);
        held.set(row.id, {
          row,
          folderName: action.folderName,
          fromStatus: 'none',
          adopt: action,
        });
      }

      // 0e retirement rows (Comp 12): merged evidence, explicit later
      // successor, and doctor `status_contradicted_by_artifacts`. Age orders
      // only and never creates a candidate. All retirement rows start
      // unselected (`defaultSelected: false`, U1 / 0e.11).
      const parsedTasks = await this.readParsedTasks(specsDir);
      const allTasks = [...parsedTasks.values()].map((entry) => entry.task);

      // 1. 0b merged evidence on any non-terminal, non-archived carrier.
      if (this.mergedEvidence) {
        const evidenceResult = await this.mergedEvidence.read(openRoot);
        if (evidenceResult.ok) {
          commitsRead = evidenceResult.snapshot.commitsRead;
          for (const [folderName, { task, raw }] of parsedTasks) {
            if (
              claimed.has(folderName) ||
              task.archived ||
              TERMINAL.has(task.status)
            )
              continue;
            const ev = evidenceForTask(evidenceResult.snapshot, folderName);
            if (!ev || ev.verdict !== 'merged' || ev.strength === null)
              continue;
            const commit = ev.mergedBy ?? ev.commits[0];
            if (!commit) continue;
            const evidence: DoctorBatchEvidence = {
              kind: 'merged',
              strength: ev.strength,
              shortSha: commit.shortSha,
              date: commit.date,
              subject: commit.subject,
              prNumber: commit.prNumber,
            };
            const successor = findSuccessor(task, allTasks);
            const changes = [`status: ${task.status} → cancelled`];
            if (successor)
              changes.push(
                `+ superseded_by: ${successor.successor.folderName}`,
              );
            changes.push('+ archive tag');
            const row: DoctorBatchRow = {
              id: `merged:${folderName}`,
              kind: 'merged',
              taskId: folderName,
              title: task.title,
              evidence,
              ...(successor && {
                supersededBy: successor.successor.folderName,
              }),
              changes,
              becomesTerminal: true,
              defaultSelected: false,
              proposedText: null,
              ageDays: await this.taskAgeDays(
                task,
                path.join(specsDir, folderName, CARRIER_FILE),
              ),
            };
            claimed.add(folderName);
            held.set(row.id, {
              row,
              folderName,
              fromStatus: task.status,
              retire: {
                ...(successor && {
                  supersededBy: successor.successor.folderName,
                  supersededRelation: successor.relation,
                }),
                currentText: raw,
                nextStatus: 'cancelled',
              },
            });
          }
        } else {
          // Merged evidence failed; logged and
          // planning continues with repair, adopt, superseded and artifacts rows.
          this.logger.warn(
            '[task-specs] hygiene plan git merged evidence unavailable',
            {
              code: evidenceResult.error.code,
              message: evidenceResult.error.message,
            },
          );
        }
      }

      // 2. Explicit successor detection: a later non-cancelled, non-archived
      //    task names the candidate in `duplicates` or `relates_to`.
      for (const [folderName, { task, raw }] of parsedTasks) {
        if (
          claimed.has(folderName) ||
          task.archived ||
          TERMINAL.has(task.status)
        )
          continue;
        const found = findSuccessor(task, allTasks);
        if (!found) continue;
        const evidence: DoctorBatchEvidence = {
          kind: 'superseded',
          supersededBy: found.successor.folderName,
          supersededByTitle: found.successor.title,
          relation: found.relation,
        };
        const row: DoctorBatchRow = {
          id: `superseded:${folderName}`,
          kind: 'superseded',
          taskId: folderName,
          title: task.title,
          evidence,
          changes: [
            `status: ${task.status} → cancelled`,
            `+ superseded_by: ${found.successor.folderName}`,
            '+ archive tag',
          ],
          becomesTerminal: true,
          defaultSelected: false,
          proposedText: null,
          ageDays: await this.taskAgeDays(
            task,
            path.join(specsDir, folderName, CARRIER_FILE),
          ),
        };
        claimed.add(folderName);
        held.set(row.id, {
          row,
          folderName,
          fromStatus: task.status,
          retire: {
            currentText: raw,
            nextStatus: 'cancelled',
            supersededBy: found.successor.folderName,
            supersededRelation: found.relation,
          },
        });
      }

      // 3. Doctor `status_contradicted_by_artifacts` warnings.
      for (const warning of doctorPlan.plan.warnings) {
        if (warning.code !== 'status_contradicted_by_artifacts') continue;
        const entry = parsedTasks.get(warning.folderName);
        if (!entry) continue;
        const { task, raw } = entry;
        if (
          claimed.has(warning.folderName) ||
          task.archived ||
          TERMINAL.has(task.status)
        )
          continue;
        const evidence: DoctorBatchEvidence = {
          kind: 'artifacts',
          artifacts: extractContradictionArtifacts(warning.message),
        };
        const row: DoctorBatchRow = {
          id: `artifacts:${warning.folderName}`,
          kind: 'artifacts',
          taskId: warning.folderName,
          title: task.title,
          evidence,
          changes: [`status: ${task.status} → cancelled`, '+ archive tag'],
          becomesTerminal: true,
          defaultSelected: false,
          proposedText: null,
          ageDays: await this.taskAgeDays(
            task,
            path.join(specsDir, warning.folderName, CARRIER_FILE),
          ),
        };
        claimed.add(warning.folderName);
        held.set(row.id, {
          row,
          folderName: warning.folderName,
          fromStatus: task.status,
          retire: {
            currentText: raw,
            nextStatus: 'cancelled',
          },
        });
      }
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] hygiene plan scan failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return fail('SCAN_FAILED', 'Could not read the task folders.');
    }

    const policy = this.git.closeOutPolicy();
    const stamp = this.reserveStamp();
    const planId = randomUUID();
    const now = Date.now();
    this.prunePlans(now);
    this.plans.set(planId, {
      planId,
      openRoot,
      mainRoot: base.mainRoot,
      stamp,
      expiresAt: now + HYGIENE_PLAN_TTL_MS,
      rows: held,
    });

    const rows = [...held.values()]
      .map((h) => h.row)
      .sort(
        (a, b) => b.ageDays - a.ageDays || a.taskId.localeCompare(b.taskId),
      );
    const defaultCloseOut = computeDoctorBatchCloseOut(
      rows.filter((r) => r.defaultSelected),
      { closeOutHookEnabled: policy.hookEnabled, queueCap: policy.queueCap },
    );
    const targetWorktree = hygieneWorktreePath(base.mainRoot, stamp);
    return {
      ok: true,
      value: {
        planId,
        base: base.base,
        baseSha: base.baseSha,
        commitsRead,
        openTasksChecked,
        rows,
        targetRoot: path.join(targetWorktree, '.ptah', 'specs'),
        targetBranch: hygieneBranchName(stamp),
        targetWorktree,
        plannedCloseOutRuns: defaultCloseOut.admittedRunRowIds.length,
        queueCap: policy.queueCap,
        closeOutHookEnabled: policy.hookEnabled,
      },
    };
  }

  /**
   * The tasks that apply can name in `superseded_by` for these rows: per row its
   * successor, then the successors of that one while its own row is requested
   * too. Null when the plan is not held; a row that is not in the plan has no
   * entry. Reads only, so the plan can still be applied.
   */
  successorsFor(
    planId: string,
    rowIds: readonly string[],
  ): Map<string, string[]> | null {
    const plan = this.plans.get(planId);
    if (!plan) return null;
    const requested = rowIds.flatMap((id) => plan.rows.get(id) ?? []);
    const direct = new Map(
      requested.map((held) => [held.folderName, held.retire?.supersededBy]),
    );
    return new Map(
      requested.map((held) => {
        const chain = new Set<string>();
        let next = held.retire?.supersededBy;
        while (next !== undefined && !chain.has(next)) {
          chain.add(next);
          next = direct.get(next);
        }
        return [held.row.id, [...chain]];
      }),
    );
  }

  // -------------------------------------------------------------------------
  // apply — the only write path, and it writes only in the hygiene worktree
  // -------------------------------------------------------------------------

  async apply(
    workspaceRoot: string,
    planId: string,
    rowIds: readonly string[],
    onProgress?: HygieneProgressListener,
  ): Promise<HygieneOutcome<DoctorBatchResult>> {
    const openRoot = normalizeWorkspaceRoot(workspaceRoot);
    this.prunePlans(Date.now());
    const plan = this.plans.get(planId);
    if (!plan || plan.openRoot !== openRoot) {
      return fail(
        'PLAN_NOT_FOUND',
        'This preview expired. Scan again before applying.',
      );
    }
    // One apply per plan: the stamp names one branch.
    this.plans.delete(planId);

    const skipped: DoctorBatchItemOutcome[] = [];
    const selected: HeldRow[] = [];
    const seen = new Set<string>();
    for (const id of rowIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const held = plan.rows.get(id);
      if (!held) {
        skipped.push({
          rowId: id,
          taskId: '',
          kind: 'repair',
          reason: 'unknown-row',
        });
        continue;
      }
      selected.push(held);
    }

    // X1.2: chunk non-retired close-out candidates under queueCap, oldest first;
    // retired cancellations journal `retired` (0 runs) and are not deferred by queueCap.
    const policy = this.git.closeOutPolicy();
    const closeOut = computeDoctorBatchCloseOut(
      selected.map((h) => h.row),
      { closeOutHookEnabled: policy.hookEnabled, queueCap: policy.queueCap },
    );
    const deferredIds = new Set(closeOut.deferredRunRowIds);
    for (const held of selected) {
      if (deferredIds.has(held.row.id)) {
        skipped.push(
          outcome(
            held,
            'queue-cap',
            `More than ${policy.queueCap} non-retired tasks would start close-out; apply it in a later batch.`,
          ),
        );
      }
    }
    const toApply = selected.filter((h) => !deferredIds.has(h.row.id));

    const branch = hygieneBranchName(plan.stamp);
    const worktree = hygieneWorktreePath(plan.mainRoot, plan.stamp);
    const result: DoctorBatchResult = {
      batchId: plan.stamp,
      applied: [],
      skipped,
      failed: [],
      deliveredAs: 'commit',
      commitSha: null,
      prNumber: null,
      prUrl: null,
      targetBranch: branch,
      targetWorktree: worktree,
      closeOutRunsStarted: 0,
    };
    if (toApply.length === 0) {
      this.reservedStamps.delete(plan.stamp);
      return { ok: true, value: result };
    }

    let prepared: PreparedHygieneWorktree;
    try {
      prepared = await this.git.prepare(openRoot, plan.stamp);
    } catch (error: unknown) {
      this.reservedStamps.delete(plan.stamp);
      return this.gitFailure(
        error,
        'PREPARE_FAILED',
        'Could not create the hygiene worktree.',
      );
    }
    result.targetBranch = prepared.branch;
    result.targetWorktree = prepared.worktreePath;

    const appliedRows: HeldRow[] = [];
    const carriers = new Map<string, string>();
    const invalidEdges = new Set<string>();
    for (const { folderName, retire } of toApply) {
      if (
        retire?.supersededBy &&
        !(await this.verifySuccessorOnBase(
          prepared,
          folderName,
          retire.supersededBy,
          retire.supersededRelation ?? 'duplicates',
        ))
      ) {
        invalidEdges.add(folderName);
      }
    }
    const successors = retirementSuccessors(
      toApply.map((h) => h.row),
      invalidEdges,
    );
    let done = 0;
    for (const held of toApply) {
      const item = await this.applyRow(
        prepared.worktreePath,
        held,
        successors.get(held.folderName),
      );
      if (item.status === 'applied') {
        carriers.set(
          `.ptah/specs/${held.folderName}/${CARRIER_FILE}`,
          item.content,
        );
        appliedRows.push(held);
        result.applied.push(outcome(held));
      } else if (item.status === 'skipped') {
        result.skipped.push(outcome(held, item.reason, item.message));
      } else {
        result.failed.push(outcome(held, item.reason, item.message));
      }
      done += 1;
      this.emitProgress(onProgress, plan.stamp, done, toApply.length);
    }

    const appliedRetirements = new Set(
      appliedRows.filter((h) => h.retire).map((h) => h.folderName),
    );
    const unresolvedPredecessor = toApply.find(
      ({ folderName, retire }) =>
        retire?.supersededBy !== undefined &&
        !invalidEdges.has(folderName) &&
        !appliedRetirements.has(folderName) &&
        appliedRetirements.has(retire.supersededBy),
    );
    if (unresolvedPredecessor) {
      const message = `Retirement deferred because ${unresolvedPredecessor.folderName} could not be updated. Its successor ${unresolvedPredecessor.retire?.supersededBy} must remain available for the next scan.`;
      for (const item of result.applied.splice(0)) {
        result.skipped.push({
          ...item,
          reason: 'changed-since-preview',
          message,
        });
      }
    }
    if (result.applied.length === 0) {
      await this.rollback(prepared, result);
      return { ok: true, value: result };
    }

    const trailers = appliedRows.map(
      (h) =>
        `${HYGIENE_TRAILER_KEY}: ${h.folderName} ${h.row.kind} from=${h.fromStatus}`,
    );
    const message = `${hygieneCommitSubject(plan.stamp)}\n\n${trailers.join('\n')}\n`;
    try {
      const { commitSha } = await this.git.commit(prepared, carriers, message);
      result.commitSha = commitSha;
      this.batches.set(plan.stamp, { mainRoot: prepared.mainRoot, commitSha });
      this.logger.info('[task-specs] hygiene batch committed', {
        batchId: plan.stamp,
        branch: prepared.branch,
        commitSha,
        applied: appliedRows.length,
      });
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] hygiene batch commit failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      const reason = isHygieneError(error)
        ? error.message
        : 'The commit failed.';
      for (const item of result.applied.splice(0)) {
        result.failed.push({
          ...item,
          reason: 'commit-failed',
          message: reason,
        });
      }
      await this.rollback(prepared, result);
    }
    return { ok: true, value: result };
  }

  // -------------------------------------------------------------------------
  // undo / diff — after `describeBatch` proves the batch is the host's own
  // -------------------------------------------------------------------------

  async undo(
    workspaceRoot: string,
    batchId: string,
  ): Promise<HygieneOutcome<{ batchId: string; commitSha: string }>> {
    const verified = await this.verifyBatch(workspaceRoot, batchId, true);
    if (!verified.ok) return verified;
    const target = verified.value;
    try {
      await this.git.discardCommitted(target);
    } catch (error: unknown) {
      return this.gitFailure(
        error,
        'DISCARD_REFUSED',
        'The batch could not be undone.',
      );
    }
    this.batches.delete(batchId);
    this.reservedStamps.delete(batchId);
    this.restoreReceiptsByCommit.delete(target.commitSha);
    for (const [key, entry] of this.completedRestoreRequests) {
      if (entry.stamp === batchId && entry.mainRoot === target.mainRoot) {
        this.completedRestoreRequests.delete(key);
      }
    }
    this.logger.info('[task-specs] hygiene batch discarded by user Undo', {
      batchId,
      commitSha: target.commitSha,
    });
    return { ok: true, value: { batchId, commitSha: target.commitSha } };
  }

  async diff(
    workspaceRoot: string,
    batchId: string,
  ): Promise<
    HygieneOutcome<{
      files: Array<{ path: string; patch: string }>;
      truncated: boolean;
    }>
  > {
    const verified = await this.verifyBatch(workspaceRoot, batchId, false);
    if (!verified.ok) return verified;
    try {
      return { ok: true, value: await this.git.showCommit(verified.value) };
    } catch (error: unknown) {
      return this.gitFailure(
        error,
        'DIFF_FAILED',
        'Could not read the batch commit.',
      );
    }
  }

  // -------------------------------------------------------------------------
  // restore — one-row hygiene batch for one archived/retired task (0e.9, F9.2)
  // -------------------------------------------------------------------------

  async restore(
    workspaceRoot: string,
    taskId: string,
    requestId?: string,
  ): Promise<HygieneOutcome<HygieneRestoreReceipt>> {
    if (!isSingleTaskPathSegment(taskId)) {
      return fail('SCAN_FAILED', 'Task id must be a single folder name.');
    }
    const openRoot = normalizeWorkspaceRoot(workspaceRoot);
    let base: HygieneBaseTarget;
    try {
      base = await this.git.resolveBase(openRoot);
    } catch (error: unknown) {
      return this.gitFailure(
        error,
        'PREPARE_FAILED',
        'Could not create the hygiene worktree.',
      );
    }

    const opKey = `${base.mainRoot}\0${taskId}`;
    const inFlight = this.inFlightRestores.get(opKey);
    if (inFlight !== undefined) {
      return inFlight;
    }

    const run = this.executeRestore(openRoot, base, taskId, requestId);
    this.inFlightRestores.set(opKey, run);
    try {
      return await run;
    } finally {
      if (this.inFlightRestores.get(opKey) === run) {
        this.inFlightRestores.delete(opKey);
      }
    }
  }

  private async executeRestore(
    openRoot: string,
    base: HygieneBaseTarget,
    taskId: string,
    requestId?: string,
  ): Promise<HygieneOutcome<HygieneRestoreReceipt>> {
    const reqKey =
      requestId !== undefined
        ? `${base.mainRoot}\0${taskId}\0${requestId}`
        : null;
    if (reqKey !== null) {
      const previous = this.completedRestoreRequests.get(reqKey);
      if (previous !== undefined) {
        let description: HygieneBatchDescription | null;
        try {
          description = await this.git.describeBatch(
            previous.mainRoot,
            previous.stamp,
          );
        } catch {
          description = null;
        }
        if (
          description !== null &&
          description.commitSha === previous.receipt.commitSha
        ) {
          return { ok: true, value: previous.receipt };
        }
        // Branch was deleted or moved; discard stale entry and allow a fresh restore.
        this.completedRestoreRequests.delete(reqKey);
      }
    }

    let existing: ExistingHygieneRestoreBranch | null;
    try {
      existing = await this.git.findExistingRestoreBranch(
        base.mainRoot,
        taskId,
        base.baseSha,
      );
    } catch (error: unknown) {
      return this.gitFailure(
        error,
        'GIT_HISTORY_UNREADABLE',
        'Could not read git history.',
      );
    }
    if (existing !== null) {
      const receipt = this.receiptFromExistingRestoreBranch(taskId, existing);
      this.batches.set(existing.stamp, {
        mainRoot: base.mainRoot,
        commitSha: existing.commitSha,
      });
      if (reqKey !== null) {
        this.rememberCompletedRestoreRequest(reqKey, {
          mainRoot: base.mainRoot,
          stamp: existing.stamp,
          receipt,
        });
      }
      return { ok: true, value: receipt };
    }

    const stamp = this.reserveStamp();
    let prepared: PreparedHygieneWorktree;
    try {
      prepared = await this.git.prepare(openRoot, stamp);
    } catch (error: unknown) {
      this.reservedStamps.delete(stamp);
      return this.gitFailure(
        error,
        'PREPARE_FAILED',
        'Could not create the hygiene worktree.',
      );
    }

    const abortAndFail = async (
      code: TasksHygieneErrorCode,
      message: string,
    ): Promise<HygieneOutcome<HygieneRestoreReceipt>> => {
      try {
        await this.git.abortPrepared(prepared);
        this.reservedStamps.delete(prepared.stamp);
      } catch (abortErr: unknown) {
        this.logger.error(
          '[task-specs] hygiene restore rollback refused; worktree left in place',
          abortErr instanceof Error ? abortErr : new Error(String(abortErr)),
        );
        return fail(
          code,
          message +
            ` The hygiene worktree or branch was kept for inspection: ${prepared.worktreePath}.`,
        );
      }
      return fail(code, message);
    };

    const carrier = path.join(
      prepared.worktreePath,
      '.ptah',
      'specs',
      taskId,
      CARRIER_FILE,
    );
    let raw: string;
    try {
      if (!(await this.fs.exists(carrier))) {
        return await abortAndFail(
          'SCAN_FAILED',
          `Task '${taskId}' is not on the base branch.`,
        );
      }
      raw = await this.fs.readFile(carrier);
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] hygiene restore read failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return await abortAndFail('SCAN_FAILED', 'Could not read task.md.');
    }

    const parsed = parseTaskFile(taskId, raw);
    if (parsed.kind !== 'task') {
      return await abortAndFail(
        'SCAN_FAILED',
        `Task '${taskId}' has an unreadable carrier.`,
      );
    }
    const currentStatus = parsed.task.status;
    const rawLabels = readRawFrontmatterLabels(raw);
    if (!rawLabels.ok) {
      return await abortAndFail('SCAN_FAILED', rawLabels.reason);
    }
    const hasArchived = hasArchivedLabel(rawLabels.labels);
    if (!hasArchived && parsed.task.supersededBy === undefined) {
      return await abortAndFail(
        'SCAN_FAILED',
        `Task '${taskId}' is neither archived nor superseded.`,
      );
    }

    // F9.2: only rewrite status when the carrier is currently `cancelled`.
    let nextStatus: TaskStatus = currentStatus;
    let statusInferred = false;
    if (currentStatus === 'cancelled') {
      let trailer: Awaited<
        ReturnType<TaskHygieneGitPort['latestHygieneTrailer']>
      >;
      try {
        trailer = await this.git.latestHygieneTrailer(
          prepared.mainRoot,
          taskId,
          prepared.baseSha,
        );
      } catch (error: unknown) {
        await abortAndFail(
          'GIT_HISTORY_UNREADABLE',
          'Could not read git history.',
        );
        return this.gitFailure(
          error,
          'GIT_HISTORY_UNREADABLE',
          'Could not read git history.',
        );
      }
      const candidate = trailer?.fromStatus;
      if (
        candidate !== undefined &&
        VALID_STATUSES.has(candidate) &&
        candidate !== 'cancelled'
      ) {
        nextStatus = candidate as TaskStatus;
      } else {
        nextStatus = 'backlog';
        statusInferred = true;
      }
    }

    const nextLabels = rawLabels.labels.filter(
      (l) => labelKey(l) !== ARCHIVED_LABEL,
    );
    const patch: Partial<TaskFrontmatter> = {
      updated: new Date().toISOString(),
    };
    const remove: string[] = ['superseded_by'];
    if (currentStatus === 'cancelled') {
      patch.status = nextStatus;
      if (statusInferred) patch.status_inferred = true;
    }
    if (hasArchived) {
      if (nextLabels.length > 0) {
        patch.labels = nextLabels;
      } else {
        remove.push('labels');
      }
    }

    const nextRaw = updateFrontmatter(raw, patch, { remove });
    const written = await this.writer.replaceCarrier(
      prepared.worktreePath,
      taskId,
      raw,
      nextRaw,
      { notify: false },
    );
    if (!written.success) {
      return await abortAndFail('SCAN_FAILED', written.error.message);
    }

    const relPath = ['.ptah', 'specs', taskId, CARRIER_FILE].join('/');
    const trailerLine = `${HYGIENE_TRAILER_KEY}: ${taskId} restore from=${currentStatus}`;
    const message = `${hygieneCommitSubject(stamp)}\n\n${trailerLine}\n`;
    let commitSha: string;
    const writes = new Map([[relPath, nextRaw]]);
    try {
      const committed = await this.git.commit(prepared, writes, message);
      commitSha = committed.commitSha;
      this.batches.set(stamp, { mainRoot: prepared.mainRoot, commitSha });
      this.logger.info('[task-specs] hygiene restore committed', {
        batchId: stamp,
        branch: prepared.branch,
        commitSha,
        taskId,
        fromStatus: currentStatus,
        status: nextStatus,
        statusInferred,
      });
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] hygiene restore commit failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return abortAndFail(
        'COMMIT_FAILED',
        isHygieneError(error) ? error.message : 'The restore commit failed.',
      );
    }

    const receipt: HygieneRestoreReceipt = {
      taskId,
      status: nextStatus,
      statusInferred,
      targetBranch: prepared.branch,
      targetWorktree: prepared.worktreePath,
      commitSha,
    };
    this.rememberRestoreReceiptByCommit(commitSha, receipt);
    if (reqKey !== null) {
      this.rememberCompletedRestoreRequest(reqKey, {
        mainRoot: prepared.mainRoot,
        stamp,
        receipt,
      });
    }

    return {
      ok: true,
      value: receipt,
    };
  }

  private receiptFromExistingRestoreBranch(
    taskId: string,
    existing: ExistingHygieneRestoreBranch,
  ): HygieneRestoreReceipt {
    const cached = this.restoreReceiptsByCommit.get(existing.commitSha);
    if (
      cached !== undefined &&
      cached.taskId === taskId &&
      cached.targetBranch === existing.branch
    ) {
      return cached;
    }
    let status: TaskStatus = 'backlog';
    let statusInferred = true;
    if (existing.carrierText !== null) {
      const parsed = parseTaskFile(taskId, existing.carrierText);
      if (parsed.kind === 'task') {
        status = parsed.task.status;
        statusInferred = hasStatusInferredFlag(existing.carrierText);
      }
    }
    return {
      taskId,
      status,
      statusInferred,
      targetBranch: existing.branch,
      targetWorktree: existing.worktreePath,
      commitSha: existing.commitSha,
    };
  }

  private rememberCompletedRestoreRequest(
    key: string,
    entry: { mainRoot: string; stamp: string; receipt: HygieneRestoreReceipt },
  ): void {
    this.completedRestoreRequests.delete(key);
    this.completedRestoreRequests.set(key, entry);
    if (this.completedRestoreRequests.size > MAX_REMEMBERED_RESTORES) {
      const oldest = this.completedRestoreRequests.keys().next().value;
      if (oldest !== undefined) this.completedRestoreRequests.delete(oldest);
    }
  }

  private rememberRestoreReceiptByCommit(
    commitSha: string,
    receipt: HygieneRestoreReceipt,
  ): void {
    this.restoreReceiptsByCommit.delete(commitSha);
    this.restoreReceiptsByCommit.set(commitSha, receipt);
    if (this.restoreReceiptsByCommit.size > MAX_REMEMBERED_RESTORES) {
      const oldest = this.restoreReceiptsByCommit.keys().next().value;
      if (oldest !== undefined) this.restoreReceiptsByCommit.delete(oldest);
    }
  }

  /**
   * Re-derive a batch from its stamp (works after a restart, F16). The commit
   * must carry the host subject for that stamp and well-formed trailers; for
   * Undo it must also be unpublished.
   */
  private async verifyBatch(
    workspaceRoot: string,
    batchId: string,
    forUndo: boolean,
  ): Promise<
    HygieneOutcome<{ mainRoot: string; stamp: string; commitSha: string }>
  > {
    if (!HYGIENE_STAMP_RE.test(batchId)) {
      return fail('BATCH_NOT_FOUND', 'Unknown batch.');
    }
    const known = this.batches.get(batchId);
    let mainRoot = known?.mainRoot;
    if (mainRoot === undefined) {
      try {
        mainRoot = (
          await this.git.resolveBase(normalizeWorkspaceRoot(workspaceRoot))
        ).mainRoot;
      } catch (error: unknown) {
        return this.gitFailure(
          error,
          'GIT_HISTORY_UNREADABLE',
          'Could not read git history.',
        );
      }
    }
    let description: Awaited<ReturnType<TaskHygieneGitPort['describeBatch']>>;
    try {
      description = await this.git.describeBatch(mainRoot, batchId);
    } catch (error: unknown) {
      return this.gitFailure(
        error,
        'GIT_HISTORY_UNREADABLE',
        'Could not read the batch branch.',
      );
    }
    if (description === null) {
      return fail('BATCH_NOT_FOUND', 'The batch branch no longer exists.');
    }
    if (known !== undefined && known.commitSha !== description.commitSha) {
      return fail(
        'UNDO_UNAVAILABLE',
        'The batch branch has moved since it was committed.',
      );
    }
    const wellFormed =
      description.subject === hygieneCommitSubject(batchId) &&
      description.trailers.length > 0 &&
      description.trailers.every((t) => TRAILER_VALUE_RE.test(t));
    if (!wellFormed) {
      return fail(
        'UNDO_UNAVAILABLE',
        'The batch branch does not hold a host-made hygiene commit.',
      );
    }
    if (forUndo && description.published) {
      return fail(
        'UNDO_UNAVAILABLE',
        'The batch was pushed or merged; restore single tasks instead of undoing the batch.',
      );
    }
    return {
      ok: true,
      value: { mainRoot, stamp: batchId, commitSha: description.commitSha },
    };
  }

  // -------------------------------------------------------------------------
  // helpers
  // -------------------------------------------------------------------------

  private async applyRow(
    worktreeRoot: string,
    held: HeldRow,
    effectiveSuccessor?: string | null,
  ): Promise<
    | { status: 'applied'; content: string }
    | { status: 'skipped' | 'failed'; reason?: string; message?: string }
  > {
    try {
      if (held.repair) {
        const written = await this.writer.replaceCarrier(
          worktreeRoot,
          held.folderName,
          held.repair.currentText,
          held.repair.proposedText,
          { notify: false },
        );
        if (written.success)
          return { status: 'applied', content: held.repair.proposedText };
        switch (written.error.code) {
          case 'TASK_CONFLICT':
            return {
              status: 'skipped',
              reason: 'changed-since-preview',
              message: 'task.md on the base branch differs from the preview.',
            };
          case 'TASK_NOT_FOUND':
            return {
              status: 'skipped',
              reason: 'not-on-base',
              message: 'task.md is not on the base branch.',
            };
          default:
            return {
              status: 'failed',
              reason: 'write-failed',
              message: written.error.message,
            };
        }
      }
      if (held.adopt) {
        const adopted = await this.writer.adoptFolder(
          worktreeRoot,
          held.folderName,
          {
            title: held.adopt.title,
            type: held.adopt.type,
            status: held.adopt.status,
            description: held.adopt.description,
            statusInferred: true,
          },
          { notify: false },
        );
        if (adopted.success)
          return { status: 'applied', content: adopted.content };
        switch (adopted.error.code) {
          case 'CARRIER_EXISTS':
            return {
              status: 'skipped',
              reason: 'changed-since-preview',
              message: 'The folder already has a task.md on the base branch.',
            };
          case 'FOLDER_NOT_FOUND':
            return {
              status: 'skipped',
              reason: 'not-on-base',
              message: 'The folder is not on the base branch.',
            };
          default:
            return {
              status: 'failed',
              reason: 'write-failed',
              message: adopted.error.message,
            };
        }
      }
      if (held.retire) {
        const rawLabels = readRawFrontmatterLabels(held.retire.currentText);
        if (!rawLabels.ok) {
          return {
            status: 'skipped',
            reason: 'invalid-labels',
            message: rawLabels.reason,
          };
        }
        if (held.retire.supersededBy !== undefined && !effectiveSuccessor) {
          return {
            status: 'skipped',
            reason: 'changed-since-preview',
            message:
              'Evidence changed on the base branch; refresh the preview.',
          };
        }
        const nextLabels = hasArchivedLabel(rawLabels.labels)
          ? [...rawLabels.labels]
          : [...rawLabels.labels, ARCHIVED_LABEL];
        const patch: Partial<TaskFrontmatter> = {
          status: held.retire.nextStatus,
          labels: nextLabels,
          updated: new Date().toISOString(),
        };
        if (effectiveSuccessor) {
          patch.superseded_by = effectiveSuccessor;
        }
        const nextRaw = updateFrontmatter(held.retire.currentText, patch);
        const written = await this.writer.replaceCarrier(
          worktreeRoot,
          held.folderName,
          held.retire.currentText,
          nextRaw,
          { notify: false },
        );
        if (written.success) return { status: 'applied', content: nextRaw };
        switch (written.error.code) {
          case 'TASK_CONFLICT':
            return {
              status: 'skipped',
              reason: 'changed-since-preview',
              message: 'task.md on the base branch differs from the preview.',
            };
          case 'TASK_NOT_FOUND':
            return {
              status: 'skipped',
              reason: 'not-on-base',
              message: 'task.md is not on the base branch.',
            };
          default:
            return {
              status: 'failed',
              reason: 'write-failed',
              message: written.error.message,
            };
        }
      }
      return {
        status: 'failed',
        reason: 'write-failed',
        message: 'Nothing to write for this row.',
      };
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] hygiene row write failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        status: 'failed',
        reason: 'write-failed',
        message: 'Could not write task.md.',
      };
    }
  }

  /**
   * Re-verify that `supersededBy` still exists in the prepared base commit,
   * is readable, non-cancelled, non-archived, later than the candidate, and
   * still carries the planned qualifying relation (`duplicates` or `relates_to`).
   */
  private async verifySuccessorOnBase(
    prepared: PreparedHygieneWorktree,
    candidateFolder: string,
    supersededBy: string,
    relation: 'duplicates' | 'relates_to',
  ): Promise<boolean> {
    if (
      !isSingleTaskPathSegment(supersededBy) ||
      supersededBy === candidateFolder
    ) {
      return false;
    }
    let candidateRaw: string | null;
    let successorRaw: string | null;
    try {
      [candidateRaw, successorRaw] = await Promise.all([
        this.git.readBaseCarrier(prepared, candidateFolder),
        this.git.readBaseCarrier(prepared, supersededBy),
      ]);
      if (candidateRaw === null || successorRaw === null) return false;
    } catch {
      // degradation-audit: optional-capability - an unreadable successor fails
      // verification, so the row is skipped as "evidence changed" and the user
      // refreshes the preview.
      return false;
    }
    const candidateParsed = parseTaskFile(candidateFolder, candidateRaw);
    const successorParsed = parseTaskFile(supersededBy, successorRaw);
    if (candidateParsed.kind !== 'task' || successorParsed.kind !== 'task')
      return false;
    const successor = successorParsed.task;
    if (successor.archived || successor.status === 'cancelled') return false;
    const hasRelation =
      relation === 'duplicates'
        ? successor.duplicates.includes(candidateFolder)
        : successor.relatesTo.includes(candidateFolder);
    if (!hasRelation) return false;
    return isLaterTask(successor, candidateParsed.task);
  }

  /** Internal rollback: `abortPrepared` only, never `discardCommitted` (F4.2). */
  private async rollback(
    prepared: PreparedHygieneWorktree,
    result: DoctorBatchResult,
  ): Promise<void> {
    try {
      await this.git.abortPrepared(prepared);
      this.reservedStamps.delete(prepared.stamp);
    } catch (error: unknown) {
      // The worktree stays for the user; it is never force-removed outside
      // the guarded path. Reported as a failed item, not swallowed.
      this.logger.error(
        '[task-specs] hygiene rollback refused; worktree left in place',
        error instanceof Error ? error : new Error(String(error)),
      );
      result.failed.push({
        rowId: `rollback:${prepared.stamp}`,
        taskId: '',
        kind: 'repair',
        reason: 'rollback-refused',
        // The guard can refuse after the worktree is gone (branch moved), so
        // the message does not claim which of the two is left.
        message: `The hygiene worktree ${prepared.worktreePath} or its branch could not be fully removed; finish by hand.`,
      });
    }
  }

  private emitProgress(
    listener: HygieneProgressListener | undefined,
    batchId: string,
    done: number,
    total: number,
  ): void {
    if (!listener) return;
    try {
      listener({ batchId, done, total });
    } catch (error: unknown) {
      // degradation-audit: reported - a failing progress sink must not stop
      // the batch; logged and the batch continues.
      this.logger.warn('[task-specs] hygiene progress listener failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private gitFailure<T>(
    error: unknown,
    fallback: TasksHygieneErrorCode,
    message: string,
  ): HygieneOutcome<T> {
    // Typed refusals carry a user-facing message; pass them through.
    if (isHygieneError(error) && error.code === 'HYGIENE_UNAVAILABLE') {
      return fail(error.code, error.message);
    }
    if (isHygieneError(error) && error.code === 'DISCARD_REFUSED') {
      this.logger.warn('[task-specs] hygiene discard refused', {
        guard: error.guard,
        message: error.message,
      });
      return fail(error.code, error.message, error.guard);
    }
    this.logger.error(
      `[task-specs] hygiene git step failed (${fallback})`,
      error instanceof Error ? error : new Error(String(error)),
    );
    return fail(fallback, message);
  }

  private reserveStamp(): string {
    let at = Date.now();
    let stamp = hygieneStamp(at);
    while (this.reservedStamps.has(stamp)) {
      at += 1000;
      stamp = hygieneStamp(at);
    }
    this.reservedStamps.add(stamp);
    return stamp;
  }

  private prunePlans(now: number): void {
    for (const [id, plan] of this.plans) {
      if (plan.expiresAt <= now) {
        this.plans.delete(id);
        this.reservedStamps.delete(plan.stamp);
      }
    }
    while (this.plans.size >= MAX_HELD_PLANS) {
      const oldest = this.plans.keys().next().value;
      if (oldest === undefined) break;
      const plan = this.plans.get(oldest);
      this.plans.delete(oldest);
      if (plan) this.reservedStamps.delete(plan.stamp);
    }
  }

  private async readParsedTasks(
    specsDir: string,
  ): Promise<Map<string, { task: TaskSpecSummary; raw: string }>> {
    const out = new Map<string, { task: TaskSpecSummary; raw: string }>();
    if (!(await this.fs.exists(specsDir))) return out;
    const entries = await this.fs.readDirectory(specsDir);
    const folders = entries
      .filter(
        (e) => e.type === FileType.Directory && e.name.startsWith('TASK_'),
      )
      .map((e) => e.name)
      .sort();
    const knownFolders = new Set(folders);
    for (const folderName of folders) {
      const carrier = path.join(specsDir, folderName, CARRIER_FILE);
      if (!(await this.fs.exists(carrier))) continue;
      let raw: string;
      try {
        raw = await this.fs.readFile(carrier);
      } catch {
        continue;
      }
      const parsed = parseTaskFile(folderName, raw, { knownFolders });
      if (parsed.kind === 'task') {
        out.set(folderName, { task: parsed.task, raw });
      }
    }
    return out;
  }

  private async taskAgeDays(
    task: TaskSpecSummary,
    carrierFilePath: string,
  ): Promise<number> {
    const stamp = task.updated ?? task.created;
    if (stamp) {
      const parsed = Date.parse(stamp);
      if (!Number.isNaN(parsed)) {
        return Math.max(0, Math.floor((Date.now() - parsed) / DAY_MS));
      }
    }
    return this.ageDays(carrierFilePath);
  }

  private async countTaskFolders(specsDir: string): Promise<number> {
    if (!(await this.fs.exists(specsDir))) return 0;
    const entries = await this.fs.readDirectory(specsDir);
    return entries.filter(
      (e) => e.type === FileType.Directory && !e.name.startsWith('.'),
    ).length;
  }

  private async ageDays(target: string): Promise<number> {
    try {
      const stat = await this.fs.stat(target);
      return Math.max(0, Math.floor((Date.now() - stat.mtime) / DAY_MS));
    } catch {
      // degradation-audit: optional-capability - age only orders rows and
      // chunks X1; an unreadable mtime sorts the row as newest (0 days).
      return 0;
    }
  }
}
