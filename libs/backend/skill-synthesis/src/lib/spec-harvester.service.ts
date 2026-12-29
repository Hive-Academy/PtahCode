/**
 * SpecHarvesterService — turns `.ptah/specs/TASK_*` orchestration artifacts into
 * skill telemetry. A merged ledger record or a terminal carrier makes a spec
 * eligible for harvest. Legacy carrier-less folders are skipped. Three jobs:
 *  1. harvest()  — reconcile the optimistic `succeeded:true` invocation events
 *     of each finished task against its task-level verdict (`taskVerdict`:
 *     done -> the latest work review; cancelled -> succeeded only with a merged
 *     record and a succeeded work review, otherwise failed). Cancelled carriers
 *     wait for merge evidence before the one-time reconcile, by task id within
 *     the same workspace, and write review grades. Folders skipped for want of
 *     a carrier are warned about once per run rather than dropped silently.
 *  2. getRecentFindings() — feed review reports into the enhancer (SpecFindingsPort).
 *  3. listSpecs() / clearStaleSpecs() — classify and prune harvested specs.
 *
 * Reads the workspace `.ptah/specs` folder and writes task reconciliation
 * through SkillInvocationEventStore and review grades through SkillTaskGradeStore.
 */
import {
  mkdir,
  lstat,
  open,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import * as os from 'node:os';
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  PLATFORM_TOKENS,
  normalizeWorkspaceRoot,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { BATCHES_FILE, CARRIER_FILE } from '@ptah-extension/shared';
import {
  resolveCompletion,
  type LedgerState,
} from './completion/resolve-completion';
import type {
  MergedLedgerRead,
  TaskCompletionLedger,
} from './completion/task-completion-ledger.port';
import { SKILL_SYNTHESIS_TOKENS } from './di/tokens';
import { SkillInvocationEventStore } from './skill-invocation-event.store';
import {
  SkillTaskGradeStore,
  type GradeAttribution,
  type SkillTaskGrade,
} from './skill-task-grade.store';
import {
  extractSpec,
  HARVEST_MARKER_FILE,
  isDocumentReview,
  latestWorkReviewRounds,
  taskVerdict,
  type HarvestedSpec,
  type SpecReviewVerdict,
} from './spec-extractor';
import type { SpecFindingsPort } from './spec-findings.port';
import { SpecSkipCache } from './spec-skip-cache';
import type { SkillRegistryKind } from './skill-registry.store';

const ARCHIVE_DIR = '.archive';
const DEFAULT_RETENTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_FINDING_SPECS = 3;
const MAX_FINDINGS_CHARS = 4000;
const MAX_SKIP_WARN_ROOTS = 64;
/**
 * How many blocked review chains are named in `reasons`, one key each. A task
 * folder can hold a review chain per subject, so the NAMED keys are capped
 * while the aggregate `review-chain-blocked` count stays exact.
 */
const MAX_NAMED_BLOCKED_CHAINS = 8;

export type SpecStatus = 'active' | 'complete-unharvested' | 'harvested';

export interface SpecSummary {
  readonly taskId: string;
  readonly status: SpecStatus;
  readonly batchCount: number;
  readonly harvestedAt: number | null;
  readonly ageDays: number | null;
}

export interface HarvestResult {
  /** TASK_* folders with a valid `task.md` carrier. */
  readonly scanned: number;
  /** Finished specs whose grades and marker were written this run. */
  readonly harvested: number;
  /** Invocation events reconciled this run (summed over every finished spec). */
  readonly reconciled: number;
  /** Scanned specs still awaiting completion. */
  readonly pending: number;
  /** TASK_* folders skipped because they have no valid `task.md` carrier. */
  readonly skippedFolders: number;
  readonly alreadyHarvested: number;
  readonly completedFromStore: number;
  readonly storeAvailable: boolean;
  readonly unrecoverable: number;
  readonly reviewsWithoutVerdict: number;
  readonly reviewsUnparsed: number;
  readonly reasons: Readonly<Record<string, number>>;
  readonly failedTaskIds: readonly string[];
}

/** What {@link SpecHarvesterService.harvestTask} reports for one task folder. */
export interface TaskHarvestResult {
  readonly outcome:
    | 'harvested'
    | 'already-harvested'
    | 'no-carrier'
    | 'harvest-failed'
    | 'not-completed';
  /** Invocation events reconciled by this call; a count, never text. */
  readonly reconciled: number;
  /**
   * Grades written by this call; a count, never text. `0` with outcome
   * `harvested` is the honest and common case: the harvest completed and found
   * no decisive verdict to attribute. The caller MUST NOT read `harvested`
   * alone as "something was learned" (TASK_2026_2554).
   */
  readonly graded: number;
  readonly reasons?: Readonly<Record<string, number>>;
}

/** How the shared per-spec body ended for one finished spec. */
type SpecHarvestExit =
  | 'already-harvested'
  | 'grades-held'
  | 'grades-failed'
  | 'marker-failed'
  /**
   * The review listing failed, so the spec's review set is incomplete. Nothing
   * is reconciled, graded, pruned or marked: an incomplete set would delete
   * recorded grades and then record a terminal state (TASK_2026_2569 A).
   */
  | 'scan-failed'
  | 'harvested'
  /**
   * A retired `cancelled` carrier: the mark (TASK_2026_2412 0e.6) suppresses
   * reconciliation and grading, so neither a success nor a failure is recorded.
   */
  | 'skipped-retired';

const TASK_OUTCOME_BY_EXIT: Readonly<
  Record<SpecHarvestExit, TaskHarvestResult['outcome']>
> = {
  'already-harvested': 'already-harvested',
  harvested: 'harvested',
  'grades-held': 'harvest-failed',
  'grades-failed': 'harvest-failed',
  'marker-failed': 'harvest-failed',
  'scan-failed': 'harvest-failed',
  // Retirement is not a verdict on the work: the task is simply not graded.
  'skipped-retired': 'not-completed',
};

export type HarvestTrigger = 'manual' | 'auto';

export interface HarvestOptions {
  /** Who started the run; logged with the run's counts. */
  readonly trigger?: HarvestTrigger;
}

export interface ClearStaleResult {
  readonly cleared: number;
  readonly mode: 'archive' | 'delete';
  readonly taskIds: readonly string[];
}

interface HarvestMarker {
  readonly version: number;
  readonly artifactDigest: string;
  readonly attributionDigest?: string;
  readonly taskId: string;
  readonly harvestedAt: number;
  readonly reconciledCount: number;
}

const HarvestMarkerSchema = z.object({
  taskId: z.string(),
  harvestedAt: z.number(),
  reconciledCount: z.number(),
  version: z.number().optional(),
  artifactDigest: z.string().optional(),
  attributionDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});

/**
 * Version 3: task-level reconciliation (P3/P4). A marker from an older version
 * makes the spec re-harvest once.
 */
const MARKER_VERSION = 3;

/**
 * The reviews sharing the newest `modifiedAt`, in their original order. One
 * entry unless several reviews were written in the same millisecond.
 */
function latestReviews(
  reviews: readonly SpecReviewVerdict[],
): SpecReviewVerdict[] {
  if (reviews.length === 0) return [];
  const latestAt = Math.max(...reviews.map((review) => review.modifiedAt));
  return reviews.filter((review) => review.modifiedAt === latestAt);
}

function matchesCliReview(
  review: SpecReviewVerdict,
  attribution: GradeAttribution,
  attributions: readonly GradeAttribution[],
): boolean {
  if (review.runId !== null) return review.runId === attribution.runId;
  if (review.sessionId === null || review.sessionId !== attribution.sessionId)
    return false;
  return (
    attributions.filter(
      (candidate) =>
        candidate.kind === attribution.kind &&
        candidate.sessionId === review.sessionId,
    ).length === 1
  );
}

@injectable()
export class SpecHarvesterService implements SpecFindingsPort {
  private readonly gradeFailures = new Map<
    string,
    { digest: string; attempts: number }
  >();
  private readonly skipCache = new SpecSkipCache();
  /** Last skipped set warned about, per specs root. */
  private readonly lastSkippedByRoot = new Map<string, string>();
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: IWorkspaceProvider,
    @inject(SkillInvocationEventStore)
    private readonly events: SkillInvocationEventStore,
    @inject(SKILL_SYNTHESIS_TOKENS.SKILL_TASK_GRADE_STORE)
    private readonly grades?: SkillTaskGradeStore,
    @inject(SKILL_SYNTHESIS_TOKENS.TASK_COMPLETION_LEDGER, { isOptional: true })
    private readonly ledger?: TaskCompletionLedger,
  ) {}

  /**
   * Reconcile the invocation events of every finished spec under the workspace
   * `.ptah/specs` and write review grades for specs whose artifacts changed.
   *
   * Event reconciliation runs for every finished spec with a task verdict on
   * every run, marker or not: the store only touches rows with
   * `reconciled_at IS NULL`, so it is idempotent and overlapping runs cannot
   * flip an event twice. A cancelled carrier is the exception while no merged
   * record exists: its fallback verdict is deferred (reason
   * `cancelled-awaiting-merge`) so a later merge can still decide the rows.
   * Grades and the marker are written only when the
   * marker is missing, from an older version, or has a different digest.
   */
  async harvest(
    workspaceRoot?: string,
    options: HarvestOptions = {},
  ): Promise<HarvestResult> {
    const requestedRoot = workspaceRoot ?? this.resolveWorkspaceRoot();
    const root = this.resolveSpecsRoot(requestedRoot);
    const workspace = normalizeWorkspaceRoot(join(root, '..', '..'));
    const { state, read } = await this.readLedger(requestedRoot);
    const { specs, skippedFolders } = await this.readSpecs(root, {
      warnOnSkipped: true,
    });
    let harvested = 0;
    let reconciled = 0;
    let pending = 0;
    let alreadyHarvested = 0;
    let completedFromStore = 0;
    let unrecoverable = 0;
    let reviewsWithoutVerdict = 0;
    let reviewsUnparsed = 0;
    const reasons: Record<string, number> = {};
    const failedTaskIds: string[] = [];
    /** Count a reason and return its NEW total, so a caller can log only the first. */
    const countReason = (reason: string, count = 1): number => {
      reasons[reason] = (reasons[reason] ?? 0) + count;
      return reasons[reason];
    };
    if (state !== 'ok') countReason('close-out-store-unavailable');
    const now = Date.now();

    for (const spec of specs) {
      const merged = read?.merged.get(spec.taskId) ?? null;
      const resolution = resolveCompletion(spec.taskStatus, merged, state);
      if (!resolution.completed) {
        pending += 1;
        continue;
      }
      if (merged && !merged.prUrl) {
        unrecoverable += 1;
        failedTaskIds.push(spec.taskId);
        countReason('invalid-merged-record');
        this.logger.warn('[spec-harvester] merged record has no PR URL', {
          taskId: spec.taskId,
        });
        continue;
      }
      if (resolution.source === 'close-out-store') completedFromStore += 1;
      if (resolution.note) countReason(resolution.note);
      reviewsWithoutVerdict += spec.reviewsWithoutVerdict;
      reviewsUnparsed += spec.reviewsUnparsed;
      if (spec.reviewOutcome !== 'succeeded' && spec.reviewOutcome !== 'failed')
        countReason(spec.reviewOutcome);
      try {
        const result = await this.harvestCompletedSpec(
          spec,
          workspace,
          now,
          read?.repositoryRoots,
          merged !== null,
          state,
          countReason,
        );
        reconciled += result.reconciled;
        if (result.exit === 'already-harvested') alreadyHarvested += 1;
        // Retired specs are neither harvested nor failed; the reason count keeps
        // them visible in the run's `reasons`.
        if (result.exit === 'skipped-retired') countReason('skipped-retired');
        if (TASK_OUTCOME_BY_EXIT[result.exit] === 'harvest-failed')
          failedTaskIds.push(spec.taskId);
        // Bulk harvest counts grade writes even if writing the marker failed.
        if (result.exit === 'harvested' || result.exit === 'marker-failed')
          harvested += 1;
      } catch (error: unknown) {
        // degradation-audit: reported - retain the task id and continue scanning.
        countReason('harvest-failed');
        failedTaskIds.push(spec.taskId);
        this.logger.warn('[spec-harvester] task harvest failed', {
          taskId: spec.taskId,
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    }

    const result: HarvestResult = {
      scanned: specs.length,
      harvested,
      reconciled,
      pending,
      skippedFolders,
      alreadyHarvested,
      completedFromStore,
      storeAvailable: state === 'ok',
      unrecoverable,
      reviewsWithoutVerdict,
      reviewsUnparsed,
      reasons,
      failedTaskIds,
    };
    this.logger.info('[spec-harvester] harvest complete', {
      trigger: options.trigger ?? 'unspecified',
      ...result,
    });
    return result;
  }

  private async readLedger(workspaceRoot: string): Promise<{
    state: LedgerState;
    read?: Extract<MergedLedgerRead, { kind: 'ok' }>;
  }> {
    if (!this.ledger) return { state: 'not-bound' };
    try {
      const read = await this.ledger.readMerged(workspaceRoot);
      if (read.kind === 'ok') return { state: 'ok', read };
    } catch {
      // degradation-audit: reported - the caller records the carrier fallback once.
    }
    return { state: 'unavailable' };
  }

  /**
   * Harvest the one spec folder `<workspaceRoot>/.ptah/specs/<taskId>` with the
   * same per-spec body as {@link harvest}. No other folder is read or written.
   *
   * Outcomes: `no-carrier` (no folder, or no valid `task.md`), `not-completed`
   * (completion is still pending, or the carrier is a retired `cancelled` task
   * that is deliberately not graded), `already-harvested` (the
   * current marker matches the artifacts), `harvested`, and `harvest-failed`
   * (invalid arguments, a specs root outside the workspace, grades that could
   * not be written, or a marker that was not written). `reconciled` counts the
   * invocation events reconciled by this call; the store's `reconciled_at`
   * guard keeps a second harvest from reconciling any event twice, and a
   * cancelled carrier without a merged record is left unreconciled (reason
   * `cancelled-awaiting-merge`) until merge evidence arrives.
   */
  async harvestTask(
    workspaceRoot: string,
    taskId: string,
  ): Promise<TaskHarvestResult> {
    if (!isAbsolute(workspaceRoot)) {
      this.logger.warn(
        '[spec-harvester] task harvest refused: workspace root is not absolute',
      );
      return { outcome: 'harvest-failed', reconciled: 0, graded: 0 };
    }
    // One path segment: the folder name itself, never a path into or out of the specs root.
    if (
      taskId.length === 0 ||
      taskId === '.' ||
      taskId === '..' ||
      /[/\\\0]/.test(taskId)
    ) {
      this.logger.warn(
        '[spec-harvester] task harvest refused: task id is not a single path segment',
      );
      return { outcome: 'harvest-failed', reconciled: 0, graded: 0 };
    }
    const root = this.resolveSpecsRoot(workspaceRoot);
    const rootState = await this.specsRootState(root);
    if (rootState === 'missing')
      return { outcome: 'no-carrier', reconciled: 0, graded: 0 };
    if (rootState === 'outside')
      return { outcome: 'harvest-failed', reconciled: 0, graded: 0 };
    // `extractSpec` applies the same real-path containment to the one folder.
    const spec = await extractSpec(join(root, taskId), root);
    if (!spec) return { outcome: 'no-carrier', reconciled: 0, graded: 0 };
    const { state, read } = await this.readLedger(workspaceRoot);
    const merged = read?.merged.get(spec.taskId) ?? null;
    const resolution = resolveCompletion(spec.taskStatus, merged, state);
    const reasons: Record<string, number> = {};
    /** Count a reason and return its NEW total, so a caller can log only the first. */
    const countReason = (reason: string, count = 1): number => {
      reasons[reason] = (reasons[reason] ?? 0) + count;
      return reasons[reason];
    };
    if (state !== 'ok') countReason('close-out-store-unavailable');
    if (resolution.note === 'carrier-cancelled-but-merged')
      countReason(resolution.note);
    const workspace = normalizeWorkspaceRoot(join(root, '..', '..'));
    let outcome: TaskHarvestResult['outcome'] = 'not-completed';
    let reconciled = 0;
    let graded = 0;
    if (merged && !merged.prUrl) {
      countReason('invalid-merged-record');
      outcome = 'harvest-failed';
    } else if (resolution.completed) {
      try {
        const result = await this.harvestCompletedSpec(
          spec,
          workspace,
          Date.now(),
          read?.repositoryRoots,
          merged !== null,
          state,
          countReason,
        );
        outcome = TASK_OUTCOME_BY_EXIT[result.exit];
        reconciled = result.reconciled;
        graded = result.graded;
      } catch (error: unknown) {
        // degradation-audit: reported - surface the failed task to the caller.
        countReason('harvest-failed');
        outcome = 'harvest-failed';
        this.logger.warn('[spec-harvester] task harvest failed', {
          taskId: spec.taskId,
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    }
    this.logger.info('[spec-harvester] task harvest complete', {
      taskId: spec.taskId,
      outcome,
      reconciled,
      graded,
      storeAvailable: state === 'ok',
      reviewsWithoutVerdict: spec.reviewsWithoutVerdict,
      reviewsUnparsed: spec.reviewsUnparsed,
      reasons,
    });
    return { outcome, reconciled, graded, reasons };
  }

  /**
   * The per-spec body shared by {@link harvest} and {@link harvestTask}:
   * reconcile the task's invocation events (every call, marker or not), then
   * write grades and the marker unless the current marker matches.
   */
  private async harvestCompletedSpec(
    spec: HarvestedSpec,
    workspace: string,
    now: number,
    repositoryRoots: readonly string[] | undefined,
    merged: boolean,
    ledgerState: LedgerState,
    countReason: (reason: string, count?: number) => number,
  ): Promise<{
    readonly exit: SpecHarvestExit;
    readonly reconciled: number;
    /** Grades written by this spec; `0` is normal and must stay visible. */
    readonly graded: number;
  }> {
    if (spec.scanFailed) {
      // FIRST, before reconciliation, grading, pruning and the marker. An
      // incomplete review set makes every one of those wrong: the prune deletes
      // review grades that still have evidence on disk, and the marker records
      // the reduced artifact digest as the harvested truth. Failing here keeps
      // the task in `failedTaskIds` so the next run retries it.
      countReason('review-scan-failed');
      this.logger.warn(
        '[spec-harvester] review scan failed; no prune or marker',
        {
          taskId: spec.taskId,
        },
      );
      return { exit: 'scan-failed', reconciled: 0, graded: 0 };
    }
    if (spec.retired && spec.taskStatus === 'cancelled') {
      // 0e.6: a retired carrier is not a failed one. Scoring it `failed` would
      // call reconcileTaskEvents with `succeeded: false` and write a failed
      // grade against every lane of the retired task. The marker still records
      // the artifacts it was written for, so withdrawing the mark (restore)
      // changes task.md's digest and re-harvests normally.
      const marker = await this.readMarker(spec.dir);
      const current = marker?.version === MARKER_VERSION;
      if (current && marker?.artifactDigest === spec.artifactDigest) {
        return { exit: 'skipped-retired', reconciled: 0, graded: 0 };
      }
      await this.writeMarker(
        spec,
        now,
        current ? (marker?.reconciledCount ?? 0) : 0,
      );
      return { exit: 'skipped-retired', reconciled: 0, graded: 0 };
    }
    if (spec.reviewListingBlocked !== null) {
      countReason(`review-listing-blocked:${spec.reviewListingBlocked}`);
      this.logger.warn(
        '[spec-harvester] review listing unreadable; no review verdict',
        { taskId: spec.taskId, code: spec.reviewListingBlocked },
      );
    }
    if (spec.blockedReviewChains.length > 0) {
      // The file name and the kind are in the reason KEY, not only in the
      // capped diagnostics, so nothing can hide which artifact withheld the
      // verdict. Every name is relative to the task folder.
      // The AGGREGATE count is exact, so a large folder is never hidden. Only
      // the NAMED keys are capped, because one key per chain would otherwise
      // let a folder of many review subjects grow the reasons object without
      // a bound.
      countReason('review-chain-blocked', spec.blockedReviewChains.length);
      const named = spec.blockedReviewChains.slice(0, MAX_NAMED_BLOCKED_CHAINS);
      for (const blocked of named) {
        countReason(`review-chain-blocked:${blocked.file}:${blocked.kind}`);
      }
      this.logger.warn(
        '[spec-harvester] review chain undecided; verdict withheld',
        {
          taskId: spec.taskId,
          blocked: named.map((chain) => `${chain.file}:${chain.kind}`),
          blockedTotal: spec.blockedReviewChains.length,
        },
      );
    }
    const workVerdict = taskVerdict(spec.reviews);
    // A cancelled task that never merged is failed whatever the reviews say, so
    // that verdict alone does not depend on them. Every other verdict reads the
    // review set, and a set with a blocked chain or an unreadable listing can
    // not prove the absence of a `succeeded` verdict: writing `failed` from it
    // records a result that was never read (TASK_2026_2569 A, found in the
    // independent review). The reviews of a blocked chain are already out of
    // `spec.reviews`, so no stale verdict can reach this point.
    const cancelledWithoutMerge = spec.taskStatus === 'cancelled' && !merged;
    const verdict = cancelledWithoutMerge
      ? 'failed'
      : spec.taskStatus === 'cancelled' && workVerdict !== 'succeeded'
        ? 'failed'
        : workVerdict;
    const withheld =
      verdict !== null &&
      !cancelledWithoutMerge &&
      (spec.reviewListingBlocked !== null ||
        spec.blockedReviewChains.length > 0);
    if (withheld) countReason('reconcile-skipped-incomplete-reviews');
    // A cancelled fallback is not merge evidence. Reconciliation flips each
    // event only once, so leave rows open until a merged record arrives.
    if (cancelledWithoutMerge) countReason('cancelled-awaiting-merge');
    const count =
      cancelledWithoutMerge || verdict === null || withheld
        ? 0
        : this.events.reconcileTaskEvents({
            taskId: spec.taskId,
            workspaceRoot: workspace,
            succeeded: verdict === 'succeeded',
            verdictSource: `spec:${spec.taskId}`,
            reconciledAt: now,
            ...(repositoryRoots === undefined ? {} : { repositoryRoots }),
          });
    if (this.grades && ledgerState === 'unavailable') {
      return { exit: 'grades-failed', reconciled: count, graded: 0 };
    }
    const marker = await this.readMarker(spec.dir);
    const current = marker?.version === MARKER_VERSION;
    let attributionDigest: string | undefined;
    if (this.grades) {
      try {
        attributionDigest = this.grades.attributionFingerprint(
          spec.taskId,
          workspace,
          repositoryRoots,
        );
      } catch (error: unknown) {
        // degradation-audit: reported - a RETRYABLE failure, never a success.
        // Falling back to artifact-only matching hid a real database failure:
        // the artifact marker still matched, grading was bypassed, and the run
        // reported success, so close-out never retried (TASK_2026_2569 B).
        // There is NO retry cap here on purpose: a cap would hide a database
        // failure behind a held state. Only the LOG is capped, at the first
        // task of the run, because one database outage fails every task. The
        // exact total stays in `reasons`, so nothing is hidden.
        const failures = countReason('attribution-fingerprint-failed');
        if (failures === 1) {
          this.logger.warn(
            '[spec-harvester] attribution fingerprint unavailable',
            {
              taskId: spec.taskId,
              reason: error instanceof Error ? error.name : 'unknown',
            },
          );
        }
        return { exit: 'grades-failed', reconciled: count, graded: 0 };
      }
    }
    const retryDigest = `${spec.artifactDigest}:${attributionDigest ?? ''}`;
    if (
      current &&
      marker?.artifactDigest === spec.artifactDigest &&
      (attributionDigest === undefined ||
        marker.attributionDigest === attributionDigest)
    ) {
      return { exit: 'already-harvested', reconciled: count, graded: 0 };
    }
    let graded = 0;
    if (this.grades) {
      const failure = this.gradeFailures.get(spec.dir);
      if (failure?.digest === retryDigest && failure.attempts >= 3) {
        return { exit: 'grades-held', reconciled: count, graded: 0 };
      }
      const result = this.writeGrades(
        spec,
        workspace,
        now,
        repositoryRoots,
        countReason,
      );
      graded = result.graded;
      if (result.status === 'refused')
        return { exit: 'grades-failed', reconciled: count, graded };
      if (result.status === 'failed') {
        this.gradeFailures.set(spec.dir, {
          digest: retryDigest,
          attempts: failure?.digest === retryDigest ? failure.attempts + 1 : 1,
        });
        return { exit: 'grades-failed', reconciled: count, graded };
      }
      this.gradeFailures.delete(spec.dir);
    }
    const written = await this.writeMarker(
      spec,
      now,
      (current ? (marker?.reconciledCount ?? 0) : 0) + count,
      attributionDigest,
    );
    return {
      exit: written ? 'harvested' : 'marker-failed',
      reconciled: count,
      graded,
    };
  }

  private writeGrades(
    spec: HarvestedSpec,
    workspaceRoot: string,
    now: number,
    repositoryRoots: readonly string[] | undefined,
    countReason: (reason: string, count?: number) => number,
  ): { status: 'written' | 'refused' | 'failed'; graded: number } {
    if (!this.grades) return { status: 'written', graded: 0 };
    try {
      const attributions = this.grades.findAttributions(
        spec.taskId,
        workspaceRoot,
        repositoryRoots,
      );
      if (attributions.length === 0) countReason('no-attributions');
      // A qualified `plugin:name` slug matches no registry row, so its event is
      // excluded and another attribution hides the loss. Report it; resolving
      // the alias would risk crediting a different skill (TASK_2026_2569 C).
      // A diagnostic counter must NEVER block grading, so its own failure stays
      // local instead of reaching the catch below, which would hold the task
      // after three attempts and write no grade at all.
      let unresolved = 0;
      try {
        unresolved = this.grades.countUnresolvedSkillSlugs(
          spec.taskId,
          workspaceRoot,
          repositoryRoots,
        );
      } catch (error: unknown) {
        // degradation-audit: reported - a count only; grading continues.
        this.logger.warn('[spec-harvester] unresolved slug count unavailable', {
          taskId: spec.taskId,
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
      if (unresolved > 0) countReason('unresolved-skill-slug', unresolved);
      if (attributions.length === 0 && spec.batches.length > 0) {
        this.logger.warn(
          '[spec-harvester] no grade attributions for spec batches',
          {
            taskId: spec.taskId,
            batchCount: spec.batches.length,
            attributionCount: 0,
          },
        );
      }
      const grades: SkillTaskGrade[] = [];
      for (const attribution of attributions) {
        if (attribution.reason) countReason(attribution.reason);
        const cli =
          attribution.executorKind === 'cli' ||
          attribution.executorKind === 'ptah-cli';
        const siblings = attributions.filter(
          (candidate) =>
            candidate.kind === attribution.kind &&
            candidate.slug === attribution.slug,
        );
        const batch =
          !cli && attribution.kind === 'agent' && siblings.length === 1
            ? spec.batches.find((item) => item.slug === attribution.slug)
            : undefined;
        // Planning-document reviews never grade work on any branch (as in taskVerdict).
        const matching = spec.reviews.filter(
          (review) =>
            !isDocumentReview(review.file) &&
            (cli
              ? matchesCliReview(review, attribution, attributions)
              : (review.runId !== null && review.runId === attribution.runId) ||
                (review.runId === null &&
                  review.sessionId !== null &&
                  review.sessionId === attribution.sessionId &&
                  siblings.length === 1) ||
                (review.runId === null &&
                  review.sessionId === null &&
                  siblings.length === 1 &&
                  attribution.kind === 'agent')),
        );
        const selected = latestWorkReviewRounds(matching);
        const laneVerdict =
          attribution.finalReview === 'approved'
            ? 'pass'
            : attribution.finalReview === 'rejected'
              ? 'fail'
              : null;
        if (
          !cli &&
          !batch &&
          !laneVerdict &&
          new Set(selected.map((review) => review.verdict)).size > 1
        ) {
          this.logger.warn('[spec-harvester] conflicting review verdicts', {
            taskId: spec.taskId,
            slug: attribution.slug.slice(0, 80),
          });
          continue;
        }
        const cliOutcome = cli ? taskVerdict(matching) : null;
        const cliVerdict =
          cliOutcome === 'succeeded'
            ? 'pass'
            : cliOutcome === 'failed'
              ? 'fail'
              : null;
        const cliSources = selected.filter(
          (item) => item.verdict === cliVerdict,
        );
        const review = cli
          ? cliVerdict && cliSources.length === 1
            ? cliSources[0]
            : undefined
          : latestReviews(selected).at(-1);
        const verdict = batch
          ? batch.status === 'COMPLETE'
            ? 'pass'
            : 'fail'
          : (laneVerdict ?? (cli ? cliVerdict : review?.verdict));
        if (!verdict) continue;
        grades.push({
          taskId: spec.taskId,
          subjectKind: attribution.kind,
          subjectSlug: attribution.slug,
          attributionKey: attribution.attributionKey,
          runId: attribution.runId,
          verdict,
          sourceFile: batch
            ? BATCHES_FILE
            : laneVerdict
              ? 'lane_outcome_records'
              : (review?.file ?? null),
          sourceDigest: spec.artifactDigest,
          evidenceSource: batch
            ? 'batch'
            : laneVerdict
              ? 'lane-final-review'
              : 'task-review',
          workspaceRoot,
          gradedAt: now,
          findingsRef: review ? `${spec.taskId}/${review.file}` : null,
          phaseKind: attribution.phaseKind ?? null,
          executorKind: attribution.executorKind ?? null,
        });
      }
      const write =
        grades.length === 0
          ? { written: [] as readonly string[], refused: 0, failure: null }
          : this.grades.writeGrades(
              spec.taskId,
              workspaceRoot,
              grades,
              repositoryRoots,
            );
      // An incomplete write must not prune: the rows it did not reach are not
      // stale, they were never attempted (TASK_2026_2569 D).
      if (write.failure !== null) {
        countReason('grade-write-incomplete');
        this.logger.warn('[spec-harvester] grade write incomplete', {
          taskId: spec.taskId,
          reason: write.failure,
          written: write.written.length,
        });
        return { status: 'failed', graded: write.written.length };
      }
      if (write.refused > 0) {
        countReason('cross-repo-key-collision', write.refused);
        this.logger.warn(
          '[spec-harvester] grade key owned by another workspace',
          {
            taskId: spec.taskId,
            refused: write.refused,
          },
        );
        return { status: 'refused', graded: write.written.length };
      }
      // An incomplete review set is not a complete one, so it is no evidence
      // that the grades outside it are stale. The set is incomplete when the
      // list was truncated, or when a listed artifact exists but can never be
      // read (oversized, excluded, permanently unreadable). The grades just
      // written stay, and the marker is still written, so this is NOT a
      // failure and never becomes a retry loop: only the prune is skipped
      // (TASK_2026_2569 A).
      if (spec.reviewsIncomplete) {
        countReason('prune-skipped-incomplete-reviews');
        this.logger.info(
          '[spec-harvester] review set incomplete; prune skipped',
          {
            taskId: spec.taskId,
            kept: write.written.length,
          },
        );
        return { status: 'written', graded: write.written.length };
      }
      const removed = this.grades.removeAbsent(
        spec.taskId,
        workspaceRoot,
        write.written,
      );
      if (removed > 0) {
        this.logger.info('[spec-harvester] pruned stale grades', {
          taskId: spec.taskId,
          removed,
          kept: write.written.length,
        });
      }
      return { status: 'written', graded: write.written.length };
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the digest is retried on the next harvest.
      this.logger.warn('[spec-harvester] grade write unavailable', {
        taskId: spec.taskId,
        reason: error instanceof Error ? error.name : 'unknown',
      });
      return { status: 'failed', graded: 0 };
    }
  }

  /** Classify every TASK_* spec for the cleanup UI. */
  async listSpecs(workspaceRoot?: string): Promise<SpecSummary[]> {
    const root = this.resolveSpecsRoot(workspaceRoot);
    const { specs } = await this.readSpecs(root);
    const now = Date.now();
    const summaries: SpecSummary[] = [];
    for (const spec of specs) {
      const status: SpecStatus = !spec.completed
        ? 'active'
        : spec.harvested
          ? 'harvested'
          : 'complete-unharvested';
      const marker = spec.harvested ? await this.readMarker(spec.dir) : null;
      const harvestedAt = marker?.harvestedAt ?? null;
      summaries.push({
        taskId: spec.taskId,
        status,
        batchCount: spec.batches.length,
        harvestedAt,
        ageDays:
          harvestedAt === null
            ? null
            : Math.floor((now - harvestedAt) / DAY_MS),
      });
    }
    return summaries;
  }

  /**
   * Remove specs that are completed AND harvested AND older than the retention
   * window. Active / in-flight specs are never touched. Default mode archives
   * into `.ptah/specs/.archive/`; `delete` removes irrecoverably.
   */
  async clearStaleSpecs(
    workspaceRoot?: string,
    options: { retentionDays?: number; mode?: 'archive' | 'delete' } = {},
  ): Promise<ClearStaleResult> {
    const root = this.resolveSpecsRoot(workspaceRoot);
    const mode = options.mode ?? 'archive';
    const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
    const cutoff = Date.now() - retentionDays * DAY_MS;
    const { specs } = await this.readSpecs(root);
    const cleared: string[] = [];

    for (const spec of specs) {
      if (!spec.completed || !spec.harvested) continue;
      const marker = await this.readMarker(spec.dir);
      const harvestedAt = marker?.harvestedAt ?? spec.windowEnd;
      if (harvestedAt > cutoff) continue;
      try {
        if (mode === 'archive') {
          const archiveRoot = join(root, ARCHIVE_DIR);
          await mkdir(archiveRoot, { recursive: true });
          await rename(spec.dir, join(archiveRoot, spec.taskId));
        } else {
          await rm(spec.dir, { recursive: true, force: true });
        }
        cleared.push(spec.taskId);
      } catch (error: unknown) {
        this.logger.warn('[spec-harvester] clear-stale failed for spec', {
          taskId: spec.taskId,
          mode,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (cleared.length > 0) {
      this.logger.info('[spec-harvester] cleared stale specs', {
        mode,
        count: cleared.length,
      });
    }
    return { cleared: cleared.length, mode, taskIds: cleared };
  }

  /** SpecFindingsPort — graded review findings for a slug's most recent specs. */
  async getRecentFindings(
    slug: string,
    kind?: SkillRegistryKind,
  ): Promise<string | null> {
    if (!slug) return null;
    let root: string;
    try {
      root = this.resolveSpecsRoot();
    } catch {
      // degradation-audit: optional-capability - Workspace spec findings are
      // optional enhancement evidence; null means none can be resolved.
      return null;
    }
    const workspace = normalizeWorkspaceRoot(join(root, '..', '..'));
    const specs = (await this.readSpecs(root)).specs
      .filter(
        (spec) =>
          spec.completed &&
          spec.reviewFindings.length > 0 &&
          (spec.batches.some((b) => b.slug === slug) ||
            (this.grades?.hasGradeForTask(spec.taskId, slug, kind, workspace) ??
              false)),
      )
      .sort((a, b) => b.windowEnd - a.windowEnd)
      .slice(0, MAX_FINDING_SPECS);
    if (specs.length === 0) return null;
    return specs
      .map((spec) => `[${spec.taskId}]\n${spec.reviewFindings}`)
      .join('\n\n---\n\n')
      .slice(0, MAX_FINDINGS_CHARS);
  }

  /**
   * Read every `TASK_*` folder under the specs root.
   *
   * `extractSpec` returns null for a folder with no readable `task.md` carrier.
   * Those nulls used to be dropped silently, which made a whole class of
   * failure — a missed carrier — indistinguishable from "nothing to harvest".
   * `warnOnSkipped` surfaces them.
   *
   * The warn is emitted ONCE PER RUN naming every skipped folder, not once per
   * folder and not once per read attempt: a workspace can easily carry a dozen
   * carrier-less folders, and per-folder logging would turn a real signal into
   * noise. Only `harvest()` opts in — the read-only accessors run on hot paths
   * where this would repeat without telling anyone anything new.
   *
   * Returns the specs and the number of skipped carrier-less folders.
   */
  private async readSpecs(
    root: string,
    options: { warnOnSkipped?: boolean } = {},
  ): Promise<{ specs: HarvestedSpec[]; skippedFolders: number }> {
    if ((await this.specsRootState(root)) !== 'contained')
      return { specs: [], skippedFolders: 0 };
    let entries: string[];
    try {
      entries = await readdir(root);
    } catch {
      // degradation-audit: optional-capability - The specs directory is
      // optional; an unreadable or absent root contains no harvest candidates.
      return { specs: [], skippedFolders: 0 };
    }
    const specs: HarvestedSpec[] = [];
    const skipped: string[] = [];
    for (const entry of entries) {
      if (!entry.startsWith('TASK_')) continue;
      const directory = join(root, entry);
      // Only a definite carrier miss is remembered (SpecSkipCache); a
      // carrier that exists but fails to read or parse is re-read every time.
      if ((await this.skipCache.classify(directory)) === 'skip') {
        skipped.push(entry);
        continue;
      }
      const spec = await extractSpec(directory, root);
      if (spec) specs.push(spec);
      else skipped.push(entry);
    }
    if (options.warnOnSkipped === true) this.warnSkippedOnChange(root, skipped);
    return { specs, skippedFolders: skipped.length };
  }

  /** Warn when a root's skipped set differs from the last one warned for it. */
  private warnSkippedOnChange(root: string, skipped: string[]): void {
    const skippedSet = [...skipped].sort().join(',');
    const previous = this.lastSkippedByRoot.get(root);
    if (skipped.length > 0 && skippedSet !== previous) {
      this.logger.warn(
        `[spec-harvester] skipped ${skipped.length} TASK_* folder(s) with no valid ${CARRIER_FILE} carrier — invisible to harvesting and to the Tasks board`,
        { folders: skipped, carrier: CARRIER_FILE },
      );
    }
    this.lastSkippedByRoot.delete(root);
    if (this.lastSkippedByRoot.size >= MAX_SKIP_WARN_ROOTS) {
      const oldest = this.lastSkippedByRoot.keys().next().value;
      if (oldest !== undefined) this.lastSkippedByRoot.delete(oldest);
    }
    this.lastSkippedByRoot.set(root, skippedSet);
  }

  /**
   * Real-path containment of the specs root: `missing` when it or its
   * workspace does not resolve, `outside` (warned) when it resolves outside
   * the workspace, `contained` otherwise.
   */
  private async specsRootState(
    root: string,
  ): Promise<'missing' | 'outside' | 'contained'> {
    // degradation-audit: optional-capability - a workspace without .ptah/specs has no specs to read.
    const actualRoot = await realpath(root).catch(() => null);
    // degradation-audit: optional-capability - an unresolvable workspace root means no specs to read.
    const actualWorkspace = await realpath(join(root, '..', '..')).catch(
      () => null,
    );
    if (!actualRoot || !actualWorkspace) return 'missing';
    const rootWithinWorkspace = relative(actualWorkspace, actualRoot);
    if (
      !rootWithinWorkspace ||
      rootWithinWorkspace.startsWith('..') ||
      isAbsolute(rootWithinWorkspace)
    ) {
      this.logger.warn('[spec-harvester] spec root resolves outside workspace');
      return 'outside';
    }
    return 'contained';
  }

  /** Write the harvest marker atomically; `false` (warned) when it was not written. */
  private async writeMarker(
    spec: HarvestedSpec,
    harvestedAt: number,
    reconciledCount: number,
    attributionDigest?: string,
  ): Promise<boolean> {
    const marker: HarvestMarker = {
      version: MARKER_VERSION,
      artifactDigest: spec.artifactDigest,
      ...(attributionDigest === undefined ? {} : { attributionDigest }),
      taskId: spec.taskId,
      harvestedAt,
      reconciledCount,
    };
    try {
      const target = join(spec.dir, HARVEST_MARKER_FILE);
      const temp = join(
        spec.dir,
        `.harvested-${process.pid}-${Date.now()}.tmp`,
      );
      await writeFile(temp, JSON.stringify(marker, null, 2), {
        encoding: 'utf8',
        flag: 'wx',
      });
      await rename(temp, target);
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; `harvestTask` reports harvest-failed.
      this.logger.warn('[spec-harvester] failed to write harvest marker', {
        taskId: spec.taskId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  private async readMarker(dir: string): Promise<HarvestMarker | null> {
    try {
      const path = join(dir, HARVEST_MARKER_FILE);
      const info = await lstat(path);
      if (!info.isFile() || info.size > 4096) return null;
      const actual = await realpath(path);
      const relativePath = relative(await realpath(dir), actual);
      if (relativePath.startsWith('..') || isAbsolute(relativePath))
        return null;
      const handle = await open(path, 'r');
      let raw: string;
      try {
        const buffer = Buffer.alloc(4097);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead > 4096) return null;
        raw = buffer.subarray(0, bytesRead).toString('utf8');
      } finally {
        await handle.close();
      }
      const value: unknown = JSON.parse(raw);
      const parsed = HarvestMarkerSchema.safeParse(value);
      if (!parsed.success) return null;
      const data = parsed.data;
      return {
        taskId: data.taskId,
        harvestedAt: data.harvestedAt,
        reconciledCount: data.reconciledCount,
        version: data.version ?? 0,
        artifactDigest: data.artifactDigest ?? '',
        attributionDigest: data.attributionDigest,
      };
    } catch {
      // degradation-audit: optional-capability - The harvest marker is cache
      // state; null safely treats the spec as not yet harvested.
      return null;
    }
  }

  private resolveSpecsRoot(workspaceRoot?: string): string {
    const root = workspaceRoot ?? this.resolveWorkspaceRoot();
    return join(root, '.ptah', 'specs');
  }

  private resolveWorkspaceRoot(): string {
    try {
      const root = this.workspaceProvider.getWorkspaceRoot();
      if (root && root.length > 0) return root;
    } catch {
      // fall through to homedir
    }
    return os.homedir();
  }
}
