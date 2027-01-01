import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { TASK_END_TOKENS } from '../di/tokens';
import type { TaskEndHookSettingsReader } from '../config/task-end-hook-config';
import type {
  CloseOutPrStatusPort,
  TaskCloseOutPrStatus,
} from '../ports/pr-status.port';
import type { CloseOutRunRecord } from '../persistence/task-end-store.interface';
import {
  closeOutTaskIdSchema,
  TaskCloseOutService,
  type TaskCloseOutRequest,
} from './task-close-out.service';
import { HELD_RECHECK_DELAY_MS } from './task-pr-reconcile-scan';

const taskSchema = z.object({
  repoId: z.string().min(1),
  taskId: closeOutTaskIdSchema,
  mainRoot: z.string().min(1),
  worktreePath: z.string().min(1),
  branch: z.string().min(1),
  status: z.enum([
    'backlog',
    'in_progress',
    'in_review',
    'blocked',
    'done',
    'cancelled',
  ]),
  sessionIds: z.array(z.string().min(1)),
  autoRemoveMergedWorktreeAndBranch: z.boolean(),
});
const prSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('open'),
    number: z.number().int().positive(),
    url: z.string().url(),
  }),
  z.object({
    kind: z.literal('merged'),
    number: z.number().int().positive(),
    url: z.string().url(),
    mergeCommit: z.string().optional(),
  }),
  z.object({
    kind: z.literal('closed-unmerged'),
    number: z.number().int().positive(),
    url: z.string().url(),
  }),
  z.object({
    kind: z.literal('unknown'),
    number: z.number().int().positive().optional(),
    url: z.string().url().optional(),
    lookupFailed: z.boolean().optional(),
  }),
]);

export type TaskPrReconcileTask = z.infer<typeof taskSchema>;
export type TaskPrReconcileResult =
  | {
      readonly kind: 'open' | 'merged' | 'closed-unmerged' | 'already-recorded';
      readonly number: number;
    }
  | { readonly kind: 'unknown'; readonly lookupFailed?: boolean };

const POLL_MS = 5 * 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;
const LOOKUP_TIMEOUT_MS = 15_000;

type CloseOutLookup = (prNumber: number) => boolean;
/** True while the task's phase table keeps a merged PR from ending the task. */
type HeldLookup = () => Promise<boolean>;
type WatchedTask = {
  task: TaskPrReconcileTask;
  due: number;
  backoff: number;
  hasCloseOut?: CloseOutLookup;
  isHeld?: HeldLookup;
};

type LearningRetryRequest = Omit<
  TaskCloseOutRequest,
  'autoRemoveMergedWorktreeAndBranch'
>;
type LearningWait = {
  readonly request: LearningRetryRequest;
  due: number;
  backoff: number;
};

@injectable()
export class TaskPrReconcilerService {
  private readonly watched = new Map<string, WatchedTask>();
  private readonly learningWaits = new Map<string, LearningWait>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    @inject(TASK_END_TOKENS.CLOSE_OUT_PR_STATUS_PORT)
    private readonly prs: CloseOutPrStatusPort,
    @inject(TASK_END_TOKENS.CLOSE_OUT_SERVICE)
    private readonly closeOut: TaskCloseOutService,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TASK_END_TOKENS.SETTINGS_READER)
    private readonly settings: Pick<TaskEndHookSettingsReader, 'read'>,
  ) {}

  /** Called on startup and task-index changes; one host timer serves all review tasks. */
  async reconcile(
    input: TaskPrReconcileTask,
    hasCloseOut?: CloseOutLookup,
    isHeld?: HeldLookup,
  ): Promise<TaskPrReconcileResult> {
    return this.reconcileTask(
      taskSchema.parse(input),
      undefined,
      hasCloseOut,
      isHeld,
    );
  }

  private async reconcileTask(
    task: TaskPrReconcileTask,
    previousBackoff?: number,
    hasCloseOut?: CloseOutLookup,
    isHeld?: HeldLookup,
  ): Promise<TaskPrReconcileResult> {
    if (this.disposed) return { kind: 'unknown' };
    const pr = await this.lookup(task);
    if (this.disposed) return { kind: 'unknown' };
    const key = `${task.repoId}\0${task.taskId}`;
    if (pr.kind === 'unknown') {
      if (task.status === 'in_review' || task.status === 'in_progress')
        this.watch(
          key,
          task,
          MAX_BACKOFF_MS,
          previousBackoff,
          hasCloseOut,
          isHeld,
        );
      return pr.lookupFailed
        ? { kind: 'unknown', lookupFailed: true }
        : { kind: 'unknown' };
    }
    if (pr.kind === 'closed-unmerged') {
      this.watched.delete(key);
      this.arm();
      return { kind: 'closed-unmerged', number: pr.number };
    }
    if (pr.kind === 'open') {
      if (task.status !== 'done' && task.status !== 'cancelled') {
        this.watch(key, task, POLL_MS, undefined, hasCloseOut, isHeld);
      }
      return { kind: 'open', number: pr.number };
    }
    // A poll runs long after the scan read the phase table, so read it again.
    if (await isHeld?.()) {
      if (this.disposed) return { kind: 'unknown' };
      this.watch(
        key,
        task,
        HELD_RECHECK_DELAY_MS,
        previousBackoff,
        hasCloseOut,
        isHeld,
      );
      return { kind: 'unknown' };
    }
    if (this.disposed) return { kind: 'unknown' };
    this.watched.delete(key);
    this.arm();
    if (task.status === 'cancelled')
      return { kind: 'merged', number: pr.number };
    const autoCloseSessions =
      this.settings.read().taskCloseOut?.autoClearFinishedSessions === true;
    const request: TaskCloseOutRequest = {
      repoId: task.repoId,
      taskId: task.taskId,
      prNumber: pr.number,
      prUrl: pr.url,
      mainRoot: task.mainRoot,
      worktreePath: task.worktreePath,
      branch: task.branch,
      merged: true,
      sessionIds: task.sessionIds,
      autoRemoveMergedWorktreeAndBranch: task.autoRemoveMergedWorktreeAndBranch,
      ...(autoCloseSessions ? { autoCloseSessions: true } : {}),
      // This automatic reconcile path always resolved a live session link
      // (task.worktreePath/branch come from one) before reaching here.
      linked: true,
    };
    if (hasCloseOut?.(pr.number)) {
      // Preserve the linked worktree and sessions for late lane outcomes.
      // recordMerge retries enrichment without replaying cleanup or learning.
      this.closeOut.recordMerge(request);
      return { kind: 'already-recorded', number: pr.number };
    }
    // The close-out service persists the merge and owns conflict warnings.
    void this.closeOut
      .run(request)
      .then((record) => {
        this.watchLearningWait(record, request);
      })
      .catch((error: unknown) => {
        this.logger.error(
          '[task-pr-reconciler] close-out failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      });
    return { kind: 'merged', number: pr.number };
  }

  watchLearningWait(
    record: CloseOutRunRecord,
    request: Pick<TaskCloseOutRequest, 'sessionIds'>,
  ): void {
    if (this.disposed) return;
    if (
      record.steps.some(
        ({ step, state, reason }) =>
          step === 'learning' &&
          state === 'pending' &&
          reason === 'awaiting-main-update',
      )
    ) {
      const previous = this.learningWaits.get(record.runId);
      this.learningWaits.set(record.runId, {
        request: {
          repoId: record.repoId,
          taskId: record.taskId,
          mainRoot: record.mainRoot,
          worktreePath: record.worktreePath,
          branch: record.branch,
          prNumber: record.prNumber,
          prUrl: record.prUrl,
          merged: true,
          sessionIds: request.sessionIds,
          linked: record.linked,
        },
        due: previous?.due ?? Date.now() + POLL_MS,
        backoff: previous?.backoff ?? POLL_MS,
      });
    } else {
      this.learningWaits.delete(record.runId);
    }
    this.arm();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.watched.clear();
    this.learningWaits.clear();
  }

  private async lookup(
    task: TaskPrReconcileTask,
  ): Promise<TaskCloseOutPrStatus | { kind: 'unknown'; lookupFailed: true }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await Promise.race([
        this.prs.prStatus(task.mainRoot, task.branch),
        new Promise<TaskCloseOutPrStatus>((resolve) => {
          timer = setTimeout(
            () => resolve({ kind: 'unknown', lookupFailed: true }),
            LOOKUP_TIMEOUT_MS,
          );
          timer.unref();
        }),
      ]);
      const parsed = prSchema.safeParse(response);
      if (!parsed.success) {
        return { kind: 'unknown', lookupFailed: true };
      }
      return parsed.data;
    } catch {
      return { kind: 'unknown', lookupFailed: true };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private watch(
    key: string,
    task: TaskPrReconcileTask,
    maxBackoffMs: number,
    previousBackoff?: number,
    hasCloseOut?: CloseOutLookup,
    isHeld?: HeldLookup,
  ): void {
    if (this.disposed) return;
    const previous =
      this.watched.get(key)?.backoff ?? previousBackoff ?? POLL_MS;
    const backoff = Math.min(previous * 2, maxBackoffMs);
    this.watched.set(key, {
      task,
      due: Date.now() + backoff,
      backoff,
      hasCloseOut,
      isHeld,
    });
    this.arm();
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.disposed) return;
    let due = Infinity;
    for (const entry of this.watched.values()) due = Math.min(due, entry.due);
    for (const entry of this.learningWaits.values())
      due = Math.min(due, entry.due);
    if (!Number.isFinite(due)) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        const ready = [...this.watched.entries()].filter(
          ([, entry]) => entry.due <= Date.now(),
        );
        for (const [key, entry] of ready) {
          this.watched.delete(key);
          void this.reconcileTask(
            entry.task,
            entry.backoff,
            entry.hasCloseOut,
            entry.isHeld,
          )
            .then((result) => {
              if (result.kind === 'unknown' && result.lookupFailed)
                this.logger.warn(
                  '[task-pr-reconciler] PR lookup failed during poll',
                );
            })
            .catch((error: unknown) => {
              this.logger.error(
                '[task-pr-reconciler] polling failed',
                error instanceof Error ? error : new Error(String(error)),
              );
              this.watch(
                key,
                entry.task,
                MAX_BACKOFF_MS,
                entry.backoff,
                entry.hasCloseOut,
                entry.isHeld,
              );
            });
        }
        for (const [runId, entry] of this.learningWaits) {
          if (entry.due > Date.now()) continue;
          entry.due = Infinity;
          void this.retryLearningWait(runId, entry.request);
        }
        this.arm();
      },
      Math.max(1, due - Date.now()),
    );
    this.timer.unref();
  }
  private async retryLearningWait(
    runId: string,
    request: LearningRetryRequest,
  ): Promise<void> {
    try {
      const closeOutSettings = this.settings.read().taskCloseOut;
      const autoCloseSessions =
        closeOutSettings?.autoClearFinishedSessions === true;
      const record = await this.closeOut.run({
        ...request,
        autoRemoveMergedWorktreeAndBranch:
          request.linked &&
          closeOutSettings?.autoRemoveMergedWorktreeAndBranch === true,
        ...(autoCloseSessions ? { autoCloseSessions: true } : {}),
      });
      const entry = this.learningWaits.get(runId);
      if (!entry) return;
      this.deferLearningPoll(entry);
      this.watchLearningWait(record, entry.request);
    } catch (error: unknown) {
      this.logger.error(
        '[task-pr-reconciler] learning retry failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      const entry = this.learningWaits.get(runId);
      if (entry) this.deferLearningPoll(entry);
      this.arm();
    }
  }

  private deferLearningPoll(entry: LearningWait): void {
    entry.backoff = Math.min(entry.backoff * 2, MAX_BACKOFF_MS);
    entry.due = Date.now() + entry.backoff;
  }
}
