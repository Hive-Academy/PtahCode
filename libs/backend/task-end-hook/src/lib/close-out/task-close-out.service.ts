import { inject, injectable } from 'tsyringe';
import {
  TASK_SPECS_TOKENS,
  type TaskIndexService,
} from '@ptah-extension/task-specs';
import { z } from 'zod';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { TASK_END_TOKENS } from '../di/tokens';
import {
  classifyCurationResult,
  formatMemoryDetail,
  isIssue,
  isSuccess,
  parseDoneRefs,
  parseQueuedRefs,
  parseTodoRefs,
  describeCloseOutError,
  sessionRef,
  type SessionCurationOutcome,
} from './memory-step-outcome';
import type {
  CloseOutLookup,
  CloseOutRunRecord,
  CloseOutSessionOutcome,
  CloseOutStep,
  CloseOutStepRecord,
  ITaskCloseOutStore,
} from '../persistence/task-end-store.interface';
import type { CurationPort } from '../ports/curation.port';
import type { HarvestPort } from '../ports/harvest.port';
import type {
  GitCleanupPort,
  GitCleanupResult,
} from '../ports/git-cleanup.port';
import type { SessionClosePort } from '../ports/session-close.port';
import {
  PERSISTENCE_TOKENS,
  type SqliteConnectionService,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  PLATFORM_TOKENS,
  type IPlatformInfo,
  type IStateStorage,
} from '@ptah-extension/platform-core';
import {
  LANE_OUTCOME_PIPELINE,
  LANE_OUTCOME_TOKENS,
  OUTCOME_JOURNAL_KEY,
  type LaneOutcomeRecorder,
  type OutcomeWritePipeline,
  type JournalValue,
} from '@ptah-extension/lane-outcomes';

// The task scanner admits non-hidden folders. Keep the ID within one path segment.
export const closeOutTaskIdSchema = z
  .string()
  .min(1)
  .refine(
    (id) =>
      !id.startsWith('.') &&
      !/[\\/]/.test(id) &&
      !id.includes('\0') &&
      (process.platform !== 'win32' || !id.includes(':')),
  );

const requestSchema = z.object({
  repoId: z.string().min(1),
  taskId: closeOutTaskIdSchema,
  prNumber: z.number().int().positive(),
  prUrl: z.string().url(),
  mainRoot: z.string().min(1),
  worktreePath: z.string().min(1),
  branch: z.string().min(1),
  merged: z.literal(true),
  /**
   * `false` only for the evidence-only manual close-out path (no live
   * session link). Dispose then skips its worktree/branch probe and
   * removal as a clean no-op; `worktreePath`/`branch` are not real in that
   * case. Every other caller sets this `true`.
   */
  linked: z.boolean(),
  sessionIds: z.array(z.string().min(1)),
  autoRemoveMergedWorktreeAndBranch: z.boolean(),
  autoCloseSessions: z.boolean().optional(),
  bypassBackoff: z.boolean().optional(),
});

const LEARNING_RECHECK_MS = 5 * 60_000;

export type TaskCloseOutRequest = z.infer<typeof requestSchema>;

type BackfillPrFacts = (
  db: SqliteDatabase,
  storage: string,
  scope: TaskCloseOutRequest & { repo: string; prKey: string },
  drain: () => Promise<boolean>,
  api: undefined,
  log: (reason: string) => void,
) => Promise<void>;

function pullRequest(request: TaskCloseOutRequest) {
  if (!request.linked || !request.merged) return null;
  const url = new URL(request.prUrl);
  const match = /^\/([\w-]+\/[\w.-]+)\/pull\/(\d+)\/?$/.exec(url.pathname);
  if (
    url.origin !== 'https://github.com' ||
    !match ||
    Number(match[2]) !== request.prNumber
  )
    return null;
  return { repo: match[1], prKey: `${match[1]}#${request.prNumber}` };
}
export type CloseOutStartResult = CloseOutLookup;
type StepResult = {
  readonly state: 'ok' | 'failed' | 'refused' | 'skipped';
  readonly reason: string | null;
  /**
   * Counts and short codes, never transcript text: what the step actually
   * recorded. An `ok` with no detail hid a harvest that wrote nothing 46 times
   * out of 46 (TASK_2026_2554), so a step that can produce nothing MUST report
   * its count here. The `memory` step also lists its failed sessions, with a
   * short code each and, for an exception, its class name and error code (see
   * `memory-step-outcome.ts`).
   */
  readonly detail?: string | null;
};

@injectable()
export class TaskCloseOutService {
  private readonly backfills = new Map<string, Promise<void>>();
  private readonly active = new Map<string, Promise<CloseOutRunRecord>>();
  private readonly conflictWarnings = new Set<string>();
  private readonly learningRecheckAfter = new Map<string, number>();
  private readonly sessionOutcomes = new Map<string, CloseOutSessionOutcome>();

  constructor(
    @inject(TASK_END_TOKENS.STORE) private readonly store: ITaskCloseOutStore,
    @inject(TASK_END_TOKENS.CURATION_PORT)
    private readonly curation: CurationPort,
    @inject(TASK_END_TOKENS.HARVEST_PORT) private readonly harvest: HarvestPort,
    @inject(TASK_END_TOKENS.GIT_CLEANUP_PORT)
    private readonly cleanup: GitCleanupPort,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TASK_SPECS_TOKENS.TASK_INDEX_SERVICE, { isOptional: true })
    private readonly index?: Pick<
      TaskIndexService,
      'notifyStatusOverlayChanged'
    >,
    @inject(TASK_END_TOKENS.SESSION_CLOSE_PORT, { isOptional: true })
    private readonly sessionCloser?: SessionClosePort,
    @inject(Symbol.for('PtahLanePrBackfill'), { isOptional: true })
    private readonly backfillPrFacts?: BackfillPrFacts,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION, { isOptional: true })
    private readonly connection?: SqliteConnectionService,
    @inject(PLATFORM_TOKENS.PLATFORM_INFO, { isOptional: true })
    private readonly platform?: IPlatformInfo,
    @inject(PLATFORM_TOKENS.STATE_STORAGE, { isOptional: true })
    private readonly storage?: IStateStorage,
    @inject(LANE_OUTCOME_TOKENS.RECORDER, { isOptional: true })
    private readonly recorder?: LaneOutcomeRecorder,
    @inject(LANE_OUTCOME_PIPELINE, { isOptional: true })
    private readonly pipeline?: OutcomeWritePipeline,
  ) {}

  async run(input: TaskCloseOutRequest): Promise<CloseOutRunRecord> {
    const { record: run } = this.start(input);
    return this.active.get(run.runId) ?? run;
  }

  /**
   * Accept a task-keyed run immediately; status is persisted before execution.
   * A manual start (the ptah_task_close_out tool) also retries capped or refused steps.
   */
  start(input: TaskCloseOutRequest, manual = false): CloseOutStartResult {
    const request = requestSchema.parse(input);
    const result = this.recordMerge(request);
    const { record } = result;
    if (result.kind === 'conflict' || this.active.has(record.runId))
      return result;
    const work = Promise.resolve().then(async () => {
      // Work from mainRoot and durable evidence. Cleanup need not wait for GitHub.
      const facts = this.backfills.get(record.runId);
      const completed = await this.execute(record.runId, request, manual);
      await facts;
      return completed;
    });
    this.track(record.runId, work);
    void work.catch((error: unknown) => {
      this.logger.error(
        '[task-close-out] run failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    });
    return result;
  }

  /** Persist the merge and enrich lane outcomes without restarting cleanup. */
  recordMerge(request: TaskCloseOutRequest): CloseOutStartResult {
    const alreadyRecorded = Boolean(
      this.store.getCloseOutForTask(request.repoId, request.taskId),
    );
    const result = this.store.getOrCreateCloseOut(request);
    const { record } = result;
    if (result.kind === 'conflict') {
      const key = `${record.repoId}\0${record.taskId}`;
      if (!this.conflictWarnings.has(key)) {
        this.conflictWarnings.add(key);
        this.logger.warn(
          `[task-close-out] identity conflict for ${record.taskId} PR #${record.prNumber} (${result.fields.join(', ')})`,
        );
      }
      return result;
    }
    if (!alreadyRecorded) {
      this.index?.notifyStatusOverlayChanged(record.mainRoot, [record.taskId]);
    }
    // Both manual close-out and automatic scans converge here. Abandoned
    // work is absent because only merged PRs reach this point.
    this.backfillOutcomes(request, record);
    return result;
  }

  private async drainLaneWrites() {
    if (!this.recorder || !this.pipeline || !this.storage) return false;
    await this.recorder.drainLaneCaptures();
    // A flush drains a bounded batch. Never infer completeness from one call.
    let pending = Infinity;
    while (pending > 0) {
      await this.pipeline.flush();
      const journal =
        this.storage.get<JournalValue<unknown>>(OUTCOME_JOURNAL_KEY);
      if (!journal || journal.entries.length >= pending) return false;
      pending = journal.entries.length;
    }
    return true;
  }

  private async collectOutcomes(request: TaskCloseOutRequest) {
    const pr = pullRequest(request);
    const storage = this.platform?.globalStoragePath;
    // Key-value and in-memory stores expose no multi-row transaction. Absent
    // wiring (no PR, no backfill port) is a host configuration state, not a
    // failure: the warning below is for a backfill that started and stalled.
    if (!pr || !storage || !this.connection?.isOpen || !this.backfillPrFacts)
      return;
    await this.backfillPrFacts(
      this.connection.db,
      storage,
      { ...request, ...pr },
      () => this.drainLaneWrites(),
      undefined,
      (reason) =>
        this.logger.warn('[task-close-out] PR outcome enrichment incomplete', {
          reason,
        }),
    );
  }

  /** A later scan can find siblings that were not yet durable at merge time. */
  private backfillOutcomes(
    request: TaskCloseOutRequest,
    record: CloseOutRunRecord,
  ): void {
    if (
      !request.linked ||
      !record.linked ||
      record.identityConflict ||
      record.repoId !== request.repoId ||
      record.taskId !== request.taskId ||
      record.mainRoot !== request.mainRoot ||
      record.worktreePath !== request.worktreePath ||
      record.branch !== request.branch ||
      record.prNumber !== request.prNumber ||
      record.prUrl !== request.prUrl
    )
      return;
    if (this.backfills.has(record.runId)) return;
    const work = this.collectOutcomes(request)
      .catch((error: unknown) => {
        this.logger.warn('[task-close-out] PR outcome enrichment unavailable', {
          reason: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => this.backfills.delete(record.runId));
    this.backfills.set(record.runId, work);
  }

  status(runId: string): CloseOutRunRecord | null {
    const record = this.store.getCloseOut(z.string().min(1).parse(runId));
    return record ? this.withSessionOutcome(record) : null;
  }

  /** Manual retry of the same journalled cleanup steps, with a fresh opt-in snapshot. */
  async cleanupCompleted(
    runId: string,
    allowRemoval: boolean,
  ): Promise<CloseOutRunRecord | null> {
    const run = this.status(runId);
    if (!run) return null;
    const previous = this.active.get(runId);
    const work = (previous ?? Promise.resolve(run))
      .catch(() => run)
      .then(async () => {
        await this.cleanupSteps(this.requireRun(runId), allowRemoval, true);
        return this.requireRun(runId);
      });
    this.track(runId, work);
    return work;
  }

  private track(runId: string, work: Promise<CloseOutRunRecord>): void {
    this.active.set(runId, work);
    // degradation-audit: reported - start() logs this rejection as
    // "run failed" and cleanupCompleted callers log their own failure.
    void work
      .finally(() => {
        if (this.active.get(runId) === work) this.active.delete(runId);
      })
      .catch(() => undefined);
  }

  private requireRun(runId: string): CloseOutRunRecord {
    const record = this.store.getCloseOut(runId);
    if (record === null) throw new Error('close-out run disappeared');
    return this.withSessionOutcome(record);
  }

  private withSessionOutcome(record: CloseOutRunRecord): CloseOutRunRecord {
    const sessions = this.sessionOutcomes.get(record.runId);
    return sessions ? { ...record, sessions } : record;
  }

  private async execute(
    runId: string,
    {
      sessionIds,
      autoRemoveMergedWorktreeAndBranch: allowRemoval,
      autoCloseSessions,
      bypassBackoff,
    }: TaskCloseOutRequest,
    manual: boolean,
  ): Promise<CloseOutRunRecord> {
    const run = this.requireRun(runId);
    const { mainRoot } = run;
    let closeIds: readonly string[] | undefined;
    if (autoCloseSessions === true) {
      try {
        closeIds = this.snapshotSessionIds(run, sessionIds);
      } catch (error: unknown) {
        this.recordSessionCloseFailure(runId, error);
      }
    }
    const previousMemory = run.steps.find((step) => step.step === 'memory');
    // A retry with no linked sessions (the links can be removed between two
    // attempts) must not touch a step that has sessions left to curate: it
    // would charge an attempt for nothing, and it would turn the step into a
    // skipped one, which no retry can reopen. The step stays as it is until
    // the links are back; a manual retry then reaches the failed sessions.
    const keepForRetry =
      sessionIds.length === 0 &&
      (previousMemory?.state === 'failed' ||
        previousMemory?.state === 'running');
    if (!keepForRetry)
      await this.step(
        runId,
        'memory',
        () =>
          this.curateMemory(
            runId,
            run.taskId,
            mainRoot,
            sessionIds,
            previousMemory,
          ),
        false,
        manual,
      );
    await this.learn(this.requireRun(runId), manual, bypassBackoff ?? false);
    if (closeIds)
      await this.closeLinkedSessions(this.requireRun(runId), closeIds);
    await this.cleanupSteps(this.requireRun(runId), allowRemoval, manual);
    return this.requireRun(runId);
  }

  /**
   * Curates each linked session on its own and reports every outcome.
   *
   * - One session that fails, stalls or throws never stops the others.
   * - The step is `failed` when at least one session did not succeed:
   *   `curation-failed` when none succeeded, `curation-partial` when some did.
   *   The step has no partial state, and `failed` is the state that the
   *   attempt cap and the manual retry already handle.
   * - The detail lists the sessions that succeeded. A retry reads that list
   *   from the stored detail and curates only the other sessions, so a session
   *   with a finished pass is not sent to the curator a second time.
   * - The list is saved after each session that succeeds, so a crash in the
   *   loop loses at most the session that was running.
   * - A retry with no linked sessions leaves a failed or running step as it
   *   is (see `execute`), so the saved list is never dropped.
   */
  private async curateMemory(
    runId: string,
    taskId: string,
    mainRoot: string,
    sessionIds: readonly string[],
    previous: CloseOutStepRecord | undefined,
  ): Promise<StepResult> {
    const sessions = new Set(sessionIds);
    if (sessions.size === 0)
      return {
        state: 'skipped',
        reason: 'no-linked-sessions',
        detail: previous?.detail ?? null,
      };
    const stored = this.storedMemoryDetail(runId);
    const done = parseDoneRefs(stored);
    const earlier = parseTodoRefs(stored);
    const finished = new Set(done);
    // Every session that failed before stays on the list until a pass of it
    // succeeds, also in the progress detail, so a crash cannot drop it. A
    // session is on the list while its pass runs, so an interrupted pass is
    // not lost either. A session that no pass has started yet is saved apart
    // (`queued=`), so a crash cannot lose it when its link is gone at the
    // retry, and `earlier` still means only failed or interrupted sessions.
    const todo = new Set(earlier);
    const queued = new Set(parseQueuedRefs(stored));
    for (const ref of done) queued.delete(ref);
    for (const sessionId of sessions) {
      const ref = sessionRef(sessionId);
      if (!done.has(ref) && !earlier.has(ref)) queued.add(ref);
    }
    this.saveProgress(runId, finished, todo, queued);
    const outcomes: SessionCurationOutcome[] = [];
    for (const sessionId of sessions) {
      const ref = sessionRef(sessionId);
      if (done.has(ref)) {
        outcomes.push({
          sessionId,
          ref,
          kind: 'ran',
          code: null,
          error: null,
          carried: true,
        });
        continue;
      }
      if (queued.delete(ref)) {
        todo.add(ref);
        this.saveProgress(runId, finished, todo, queued);
      }
      const outcome = await this.curateSession(sessionId, ref, mainRoot);
      outcomes.push(outcome);
      if (isSuccess(outcome)) {
        finished.add(ref);
        todo.delete(ref);
        this.saveProgress(runId, finished, todo, queued);
      } else if (outcome.kind === 'gated') {
        // A gate on a first attempt is not a failure, as before. A session
        // that failed earlier keeps its place on the list.
        if (!earlier.has(ref)) {
          todo.delete(ref);
          this.saveProgress(runId, finished, todo, queued);
        }
      } else if (isIssue(outcome)) {
        this.saveProgress(runId, finished, todo, queued);
        this.warnSafely('[task-close-out] memory curation did not succeed', {
          runId,
          taskId,
          sessionId,
          sessionRef: ref,
          kind: outcome.kind,
          code: outcome.code,
          error: outcome.error,
        });
      }
    }
    const listed = new Set(outcomes.map((outcome) => outcome.ref));
    const issueRefs = new Set(
      outcomes.filter(isIssue).map((outcome) => outcome.ref),
    );
    // A queued session is left over only when its link is gone: keep it listed.
    const pending = [...todo, ...queued].filter((ref) => !issueRefs.has(ref));
    const detail = formatMemoryDetail(
      outcomes,
      [...done].filter((ref) => !listed.has(ref)),
      pending,
    );
    const ran = outcomes.filter(isSuccess).length;
    if (outcomes.some(isIssue) || pending.length > 0)
      return {
        state: 'failed',
        reason:
          ran > 0 || done.size > 0 ? 'curation-partial' : 'curation-failed',
        detail,
      };
    if (ran === 0)
      return { state: 'skipped', reason: 'all-sessions-gated', detail };
    return { state: 'ok', reason: null, detail };
  }

  private storedMemoryDetail(runId: string): string | null {
    return (
      this.store
        .getCloseOut(runId)
        ?.steps.find((step) => step.step === 'memory')?.detail ?? null
    );
  }

  /**
   * Saves the sessions that finished, while the step is still running. The
   * final detail replaces it. This is best effort: a failed write costs a
   * repeat pass after a crash, and must not stop the loop.
   */
  private saveProgress(
    runId: string,
    finished: ReadonlySet<string>,
    todo: ReadonlySet<string>,
    queued: ReadonlySet<string>,
  ): void {
    try {
      this.store.recordCloseOutStepProgress(
        runId,
        'memory',
        `in-progress done=${[...finished].join(',')}` +
          (todo.size > 0 ? ` todo=${[...todo].join(',')}` : '') +
          (queued.size > 0 ? ` queued=${[...queued].join(',')}` : ''),
      );
    } catch (error: unknown) {
      // degradation-audit: reported - the final detail still lists the
      // sessions; only crash safety is lost for this session.
      this.warnSafely('[task-close-out] memory progress not saved', {
        runId,
        reason: describeCloseOutError(error),
      });
    }
  }

  /** A logging failure must never lose an outcome or block a state write. */
  private warnSafely(message: string, context: Record<string, unknown>): void {
    try {
      this.logger.warn(message, context);
    } catch {
      // degradation-audit: optional-capability - the outcome is also in the
      // stored step detail, so a broken log sink loses only the log line.
    }
  }

  private async curateSession(
    sessionId: string,
    ref: string,
    mainRoot: string,
  ): Promise<SessionCurationOutcome> {
    try {
      const result = await this.curation.curateEndedSession(
        sessionId,
        mainRoot,
        new AbortController().signal,
      );
      return {
        sessionId,
        ref,
        ...classifyCurationResult(result),
        carried: false,
      };
    } catch (error: unknown) {
      // degradation-audit: reported - the exception becomes this session's
      // `threw` outcome (class name and code, logged by the caller) and the other
      // sessions still run.
      return {
        sessionId,
        ref,
        kind: 'threw',
        code: 'port-rejected',
        error: describeCloseOutError(error),
        carried: false,
      };
    }
  }

  private snapshotSessionIds(
    record: CloseOutRunRecord,
    sessionIds: readonly string[],
  ): readonly string[] {
    const closer = this.sessionCloser;
    if (!closer) return sessionIds;
    // Branch names may be reused after close-out has started.
    const ids = this.store.getOrCreateCloseOutSessionSnapshot(
      record.runId,
      () =>
        record.linked && record.steps.every((step) => step.state === 'pending')
          ? closer.matchForTask({
              taskId: record.taskId,
              branch: record.branch,
              mainRoot: record.mainRoot,
              sessionIds,
            })
          : [],
    );
    return [...new Set([...sessionIds, ...ids])];
  }

  private async closeLinkedSessions(
    record: CloseOutRunRecord,
    sessionIds: readonly string[],
  ): Promise<void> {
    const previous = this.sessionOutcomes.get(record.runId);
    if (!this.sessionCloser) {
      this.sessionOutcomes.set(record.runId, {
        state: 'skipped',
        reason: 'session-closer-unavailable',
        closed: [],
        deferred: [],
        skipped: [],
      });
      return;
    }
    try {
      const result = await this.sessionCloser.closeForTask({
        taskId: record.taskId,
        branch: '',
        mainRoot: record.mainRoot,
        sessionIds: [
          ...new Set([
            ...sessionIds,
            ...(previous?.skipped.map((item) => item.sessionId) ?? []),
          ]),
        ],
      });
      const closed = new Set([...(previous?.closed ?? []), ...result.closed]);
      const deferred = new Set([
        ...(previous?.deferred ?? []),
        ...result.deferred,
      ]);
      const skipped = new Map(
        [...(previous?.skipped ?? []), ...result.skipped].map((item) => [
          item.sessionId,
          item,
        ]),
      );
      for (const id of closed) skipped.delete(id);
      const noneMatched = !closed.size && !deferred.size && !skipped.size;
      this.sessionOutcomes.set(record.runId, {
        state: noneMatched ? 'skipped' : 'succeeded',
        reason: noneMatched ? 'no-linked-children' : null,
        closed: [...closed],
        deferred: [...deferred],
        skipped: [...skipped.values()],
      });
    } catch (error: unknown) {
      this.recordSessionCloseFailure(record.runId, error);
    }
  }

  private recordSessionCloseFailure(runId: string, error: unknown): void {
    this.logger.error(
      '[task-close-out] session close failed',
      error instanceof Error ? error : new Error(String(error)),
    );
    const previous = this.sessionOutcomes.get(runId);
    this.sessionOutcomes.set(runId, {
      state: 'failed',
      reason: 'session-close-failed',
      closed: previous?.closed ?? [],
      deferred: previous?.deferred ?? [],
      skipped: previous?.skipped ?? [],
    });
  }

  private async learn(
    { runId, mainRoot, taskId, steps }: CloseOutRunRecord,
    manual: boolean,
    bypassBackoff: boolean,
  ): Promise<void> {
    const learning = steps.find((step) => step.step === 'learning');
    if (!this.canStartStep(learning, false, manual)) {
      this.learningRecheckAfter.delete(runId);
      return;
    }
    const recheckAfter = this.learningRecheckAfter.get(runId);
    if (
      !manual &&
      !bypassBackoff &&
      recheckAfter !== undefined &&
      recheckAfter > Date.now()
    )
      return;

    // degradation-audit: optional-capability - a missing or unreadable task folder in
    // the main checkout means learning keeps waiting for the main update.
    const present =
      mainRoot &&
      (await stat(join(mainRoot, '.ptah', 'specs', taskId))
        .then((info) => info.isDirectory())
        .catch(() => false));
    if (!present) {
      const current = this.requireRun(runId).steps.find(
        (step) => step.step === 'learning',
      );
      if (
        current?.state !== 'running' &&
        this.canStartStep(current, false, manual)
      ) {
        this.store.deferCloseOutStep(runId, 'learning', 'awaiting-main-update');
        // A scan probe must preserve the scheduled retry's eligibility.
        if (!bypassBackoff || recheckAfter === undefined) {
          this.learningRecheckAfter.set(
            runId,
            Date.now() + LEARNING_RECHECK_MS,
          );
        }
      }
      return;
    }
    this.learningRecheckAfter.delete(runId);
    await this.step(
      runId,
      'learning',
      async () => {
        const result = await this.harvest.harvestTask(mainRoot, taskId);
        // Counts only. `harvested` with nothing recorded is the honest common
        // case and must not read as a success: it becomes `skipped` with
        // `no-grade-evidence` so a silent zero is visible (TASK_2026_2554).
        // A port that reports no count is treated as nothing recorded, never
        // as a success: a silent zero is exactly what this step used to hide.
        const graded = result.graded ?? 0;
        const reconciled = result.reconciled ?? 0;
        const detail = `graded=${graded} reconciled=${reconciled}`;
        // `already-harvested` is NOT a silent zero. It means the marker
        // already matches the artifacts, so the grading happened in an earlier
        // pass — the bulk or automatic harvester, or a retry whose first
        // attempt wrote the marker and then failed. That exit returns
        // `graded: 0` by construction, because THIS call wrote nothing, not
        // because nothing exists. Folding it into the zero test below would
        // replace the old silent zero with a new false one, and `skipped` is
        // terminal, so the wrong row would stay (TASK_2026_2554).
        if (result.outcome === 'already-harvested')
          return { state: 'ok', reason: 'already-harvested', detail };
        if (result.outcome === 'harvested') {
          if (graded === 0 && reconciled === 0)
            return {
              state: 'skipped',
              reason: 'no-grade-evidence',
              detail,
            };
          return { state: 'ok', reason: null, detail };
        }
        if (result.outcome === 'not-completed')
          return { state: 'failed', reason: 'task-not-completed', detail };
        return { state: 'failed', reason: result.outcome, detail };
      },
      false,
      manual,
    );
  }

  private async cleanupSteps(
    record: CloseOutRunRecord,
    allowRemoval: boolean,
    manual: boolean,
  ): Promise<void> {
    const { runId, mainRoot, worktreePath, branch, linked } = record;
    const learning = record.steps.find((step) => step.step === 'learning');
    const learningTerminal =
      learning?.state === 'ok' ||
      learning?.state === 'skipped' ||
      (learning?.state === 'failed' &&
        !this.canStartStep(learning, false, false));
    await this.step(
      runId,
      'worktree',
      async () => {
        // Evidence-only close-out (no live session link): worktreePath/branch
        // are not real, so never probe or touch disk — report a clean no-op.
        if (!linked)
          return { state: 'skipped', reason: 'worktree-already-gone' };
        if (!learningTerminal)
          return { state: 'refused', reason: 'learning-pending' };
        if (!allowRemoval)
          return { state: 'refused', reason: 'pending-user-approval' };
        const first = await this.cleanup.inspectTaskWorktree(
          mainRoot,
          worktreePath,
          branch,
        );
        const guard = this.inspectionResult(first, record);
        if (guard) return guard;
        const second = await this.cleanup.inspectTaskWorktree(
          mainRoot,
          worktreePath,
          branch,
        );
        const recheck = this.inspectionResult(second, record);
        if (recheck) return recheck;
        if (second.kind !== 'ok')
          return { state: 'failed', reason: 'inspection-failed' };
        return this.cleanupResult(
          await this.cleanup.removeWorktree(
            mainRoot,
            second.value.canonicalPath,
          ),
        );
      },
      allowRemoval,
      manual,
      learningTerminal,
    );
    await this.step(
      runId,
      'branch',
      async () => {
        if (!linked)
          return { state: 'skipped', reason: 'worktree-already-gone' };
        const current = this.store.getCloseOut(runId);
        const worktree = current?.steps.find(
          (step) => step.step === 'worktree',
        );
        if (worktree?.state !== 'ok')
          return { state: 'refused', reason: 'worktree-removal-pending' };
        if (!allowRemoval)
          return { state: 'refused', reason: 'pending-user-approval' };
        return this.cleanupResult(
          await this.cleanup.deleteBranch(mainRoot, branch),
        );
      },
      allowRemoval,
      manual,
    );
  }

  private async step(
    runId: string,
    name: CloseOutStep,
    action: () => Promise<StepResult>,
    optedIn = false,
    manual = false,
    refreshLearningRefusal = false,
  ): Promise<void> {
    const current = this.store
      .getCloseOut(runId)
      ?.steps.find((step) => step.step === name);
    const refresh =
      refreshLearningRefusal &&
      current?.state === 'refused' &&
      current.reason === 'learning-pending';
    if (!refresh && !this.canStartStep(current, optedIn, manual)) return;
    this.store.startCloseOutStep(runId, name);
    let result: StepResult;
    try {
      result = await action();
    } catch (error: unknown) {
      try {
        this.logger.error(
          '[task-close-out] step failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      } catch {
        // degradation-audit: optional-capability - a broken log sink must not
        // leave the step running; the failed state below is the record.
      }
      // The memory detail lists the sessions that already succeeded, and the
      // loop saves it while it runs; read the stored value, not the one from
      // before this attempt, or a retry would curate those sessions again.
      let detail: string | null = null;
      if (name === 'memory') {
        try {
          detail = this.storedMemoryDetail(runId) ?? current?.detail ?? null;
        } catch {
          // degradation-audit: optional-capability - fall back to the detail
          // read before the attempt.
          detail = current?.detail ?? null;
        }
      }
      result = { state: 'failed', reason: 'dependency-failed', detail };
    }
    this.store.finishCloseOutStep(
      runId,
      name,
      result.state,
      result.reason,
      result.detail ?? null,
    );
  }

  private canStartStep(
    current: CloseOutStepRecord | undefined,
    optedIn: boolean,
    manual: boolean,
  ): boolean {
    if (!current || current.state === 'ok' || current.state === 'skipped')
      return false;
    if (manual) return true;
    if (current.state === 'failed') return current.attempts < 5;
    if (current.state !== 'refused') return true;
    return (
      optedIn &&
      (current.reason === 'pending-user-approval' ||
        current.reason === 'worktree-removal-pending' ||
        current.reason === 'learning-pending')
    );
  }

  private inspectionResult(
    result: Awaited<ReturnType<GitCleanupPort['inspectTaskWorktree']>>,
    record: CloseOutRunRecord,
  ): StepResult | null {
    if (result.kind === 'already-removed')
      return { state: 'ok', reason: 'already-removed' };
    if (result.kind !== 'ok') return this.cleanupResult(result);
    if (
      (process.platform === 'win32'
        ? resolve(result.value.canonicalPath).toLowerCase() !==
          resolve(record.worktreePath).toLowerCase()
        : resolve(result.value.canonicalPath) !==
          resolve(record.worktreePath)) ||
      result.value.branch !== record.branch ||
      !result.value.clean ||
      !result.value.branchMergedIntoMain
    ) {
      return { state: 'refused', reason: 'worktree-not-clean-and-merged' };
    }
    return null;
  }

  private cleanupResult(result: GitCleanupResult<unknown>): StepResult {
    return result.kind === 'ok' || result.kind === 'already-removed'
      ? {
          state: 'ok',
          reason: result.kind === 'already-removed' ? 'already-removed' : null,
        }
      : {
          state: result.kind,
          reason: result.kind === 'refused' ? 'git-refused' : 'git-failed',
        };
  }
}
