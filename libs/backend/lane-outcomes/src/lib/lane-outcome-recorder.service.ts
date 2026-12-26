import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentProcessInfo } from '@ptah-extension/shared';
import type { IPlatformInfo } from '@ptah-extension/platform-core';
import { ActiveWorktreeRegistry } from './active-worktree-registry';
import { WorktreeChangeTracker, type WorktreeChanges } from './worktree-change-tracker';
import {
  LANE_DEFAULT_MODEL,
  SUBAGENT_FAMILY,
  SUBAGENT_LANE_ID,
  type LaneFailureClassifier,
  type LaneFailureClassificationInput,
  type LaneOutcomeRecord,
  type LaneTaskKindClassificationInput,
  type LaneTaskKindClassifier,
  type OutcomeExecutorKind,
  type PhaseKind,
  phaseKindForRole,
} from '@ptah-extension/shared';
import type {
  SdkAdapterSubagentEndedEvent,
  SubagentStopPayload,
} from '@ptah-extension/agent-sdk';
import type { IFileSystemProvider, UsageMissingReason } from '@ptah-extension/platform-core';
import {
  checkDeliverable,
  containedDeliverablePath,
  type DeliverableCheck,
} from './deliverable-check';
import { LaneOutcomeRecordSchema } from './lane-outcome.schema';
import type { LaneOutcomeLogger } from './lane-outcome-logger';
import {
  parseReviewDeliverable,
  type ReviewCaptureRefusal,
} from './review-verdict.parser';
import type { LaneOutcomeRouteIdentity, LaneOutcomeStore } from './store/lane-outcome.store';
import { subagentRunId } from './subagent-join';
import { phaseKindForTaskKind, resolveTaskKind } from './task-kind-mapping';
import {
  DeliverablesPayloadSchema,
  ReviewPayloadSchema,
  deterministicReviewReportId,
  hostDeliverablesReportId,
  isSelfReview,
} from './write/report-effect';
import { parseWroteLines } from './wrote-lines.parser';
import type {
  OutcomeWritePipeline,
  OutcomeWriteResult,
} from './write/outcome-write-pipeline';

export type LaneCompletionOutcomeInput = Omit<
  LaneOutcomeRecord,
  | 'executorKind'
  | 'taskKindSource'
  | 'telemetryJoin'
  | 'skillsLoaded'
  | 'sessionEvidenceClass'
  | 'phaseKind'
> & {
  executorKind: Exclude<LaneOutcomeRecord['executorKind'], 'subagent'>;
} & Pick<LaneFailureClassificationInput, 'status' | 'failureKind' | 'exitCode'> & {
  /**
   * Phase kind of the lane. It resolves the task kind and is stored on the
   * row (`phase_kind`, migration 0075) as the phase grade key.
   */
  readonly phaseKind?: PhaseKind | null;
} & LaneOutcomeRouteIdentity;

/**
 * Transient lane-completion input that never reaches a row, the journal or a
 * log line. `brief` feeds the task-kind classifier only and is dropped once
 * classification settles or its entry is evicted.
 */
export interface LaneCompletionTransient {
  readonly brief?: string;
  readonly turnSeq?: number;
  readonly onChanges?: (filesChanged: number | null) => void;
}

/** Most pending classification briefs and remembered subagent runs. */
const RECORDER_MEMORY_LIMIT = 200;
/** Longest brief handed to the task-kind classifier. */
const BRIEF_MAX_CHARS = 4000;
const REPORT_HOLD_MS = 24 * 60 * 60 * 1000;
const UNVERIFIED_DELIVERABLES = 'Subagent deliverables not verified';
const OUTSIDE_ROOT = 'outside-root';

/** The filesystem calls host deliverable checks make. */
export type DeliverableFileSystem = Pick<
  IFileSystemProvider,
  'stat' | 'realpath'
>;

function errorCode(error: unknown): string {
  return error instanceof Error ? error.name : 'UNKNOWN';
}

/** Adds a key, dropping the oldest entries past the recorder memory limit. */
function rememberBounded<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > RECORDER_MEMORY_LIMIT) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/**
 * An unclassified, unverified subagent row for a run the host never saw stop
 * (external MCP callers). Also the base every subagent producer row builds on.
 */
export function reportedSubagentStopRow(
  agentId: string,
  nowMs: number,
): LaneOutcomeRecord {
  return {
    runId: subagentRunId(agentId),
    executorKind: 'subagent',
    laneId: SUBAGENT_LANE_ID,
    agentId,
    subagentSessionId: null,
    parentSessionId: null,
    workspaceRoot: null,
    family: SUBAGENT_FAMILY,
    provider: null,
    model: LANE_DEFAULT_MODEL,
    role: null,
    taskKind: null,
    taskKindSource: 'unclassified',
    taskId: null,
    verdict: 'unverified',
    failureClass: null,
    startedAt: null,
    endedAt: nowMs,
    durationMs: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    routingSource: 'not-routed',
    reviseRounds: 0,
    finalReview: null,
    deliverablesDeclaredAt: null,
    telemetryJoin: 'unavailable',
    skillsLoaded: null,
    sessionEvidenceClass: null,
  };
}

interface SubagentStopFacts {
  readonly agentId: string;
  readonly agentType: string | null;
  readonly subagentSessionId: string | null;
  readonly parentSessionId: string | null;
  readonly workspaceRoot: string | null;
  readonly timestamp: number;
}

async function hostVersion(appPath: string): Promise<string | null> {
  try {
    const manifest: unknown = JSON.parse(await readFile(join(appPath, 'package.json'), 'utf8'));
    return manifest && typeof manifest === 'object' && 'version' in manifest &&
      typeof manifest.version === 'string' && /^\d+\.\d+\.\d+$/.test(manifest.version)
      ? manifest.version : null;
  } catch {
    // degradation-audit: optional-capability — host_version is best-effort telemetry; an unreadable manifest is unknown, never guessed.
    return null;
  }
}

// Private close-out evidence, never part of the outcome journal or a routing summary.
async function saveChanges(storage: string, runId: string, changes: WorktreeChanges): Promise<void> {
  const directory = join(storage, 'lane-run-changes');
  const key = createHash('sha256').update(runId).digest('hex');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, randomUUID() + '.tmp');
  try {
    await writeFile(temporary, JSON.stringify({ runId, ...changes }), { flag: 'wx', mode: 0o600 });
    await rename(temporary, join(directory, key + '.json'));
  } finally {
    await rm(temporary, { force: true });
  }
}

type LaneStart = Pick<AgentProcessInfo, 'agentId' | 'turnSeq' | 'workingDirectory' | 'phaseKind' | 'taskKind'>;

export class LaneOutcomeRecorder {
  private readonly tracker = new WorktreeChangeTracker();
  private readonly active = new ActiveWorktreeRegistry();
  private readonly starts = new Map<string, ReturnType<LaneOutcomeRecorder['beginRun']>>();
  private readonly pending = new Map<Promise<void>, () => void>();

  recordLaneStart(
    info: LaneStart,
    platform: Pick<IPlatformInfo, 'extensionPath' | 'globalStoragePath'>,
    admissionStatus?: () => AgentProcessInfo['status'] | undefined,
  ): void {
    if (!info.workingDirectory) return;
    const key = JSON.stringify([info.agentId, info.turnSeq ?? 1]);
    if (this.starts.has(key)) return;
    const run = this.beginRun(info, platform, key);
    this.starts.set(key, run);
    // Unacknowledged admissions can disappear without a completion notification.
    if (admissionStatus) {
      const check = () => {
        if (this.starts.get(key) !== run) return;
        const status = admissionStatus();
        if (status === 'starting') setTimeout(check, 1000).unref();
        else if (status === undefined) {
          this.starts.delete(key);
          void run.settle();
        }
      };
      setTimeout(check, 1000).unref();
    }
  }

  private beginRun(info: LaneStart, platform: Pick<IPlatformInfo, 'extensionPath' | 'globalStoragePath'>, key: string) {
    const cwd = info.workingDirectory;
    // The earliest this turn could write: captured before any async capture
    // work starts, so a write landing before the baseline snapshot finishes
    // reading the worktree is never mistaken for pre-existing, untouched state.
    const startedAtMs = Date.now();
    const registration = this.active.register(cwd, key, info.phaseKind ?? phaseKindForTaskKind(info.taskKind ?? null));
    const version = hostVersion(platform.extensionPath);
    // Per-turn diffs use the starting HEAD, independent of the task's branch point.
    const head = this.tracker.head(cwd);
    const base = head.then(headSha => this.tracker.baseCommit(cwd, headSha));
    const start = head.then(headSha => this.tracker.snapshot(cwd, headSha));
    const capture = async () => {
      const headSha = await head;
      const snapshot = await start;
      const end = await this.tracker.snapshot(cwd, headSha).finally(registration.unregister);
      return { headSha, changes: this.tracker.diff(snapshot, end, { startedAtMs }) };
    };
    let captured: ReturnType<typeof capture> | undefined;
    const settle = () => captured ??= capture();
    const finish = async (runId: string) => {
      const { headSha, changes } = await settle();
      try {
        await saveChanges(platform.globalStoragePath, runId, changes);
      } catch {
        this.logger.warn('Lane change capture unavailable', { runId });
      }
      const overlapped = registration.overlapped;
      const rawCount = changes.filesChanged ?? null;
      return {
        facts: { hostVersion: await version, headSha, baseCommit: await base, overlapped },
        filesChanged: overlapped && rawCount !== 0 ? null : rawCount,
      };
    };
    return { settle, finish };
  }

  /** The terminal event precedes asynchronous parent resolution in the notifier. */
  settleLaneTurn(info: AgentProcessInfo): void {
    const key = JSON.stringify([info.agentId, info.turnSeq ?? 1]);
    const run = this.starts.get(key);
    if (!run) return;
    void run.settle();
    // A suppressed completion must not retain its snapshot indefinitely.
    setTimeout(() => {
      if (this.starts.get(key) === run) this.starts.delete(key);
    }, 60_000).unref();
  }

  async drainLaneCaptures(): Promise<void> {
    if (!this.pending.size) return;
    // Preserve the completion even if Git is still blocked during host shutdown.
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.allSettled(this.pending.keys()),
        new Promise<void>(resolve => { timeout = setTimeout(resolve, 1000); }),
      ]);
      for (const fallback of this.pending.values()) fallback();
    } finally {
      clearTimeout(timeout);
    }
  }

  private static readonly codexUsageReasons = new Map<UsageMissingReason, number>();
  private static readonly countedCodexUsageEvents = new Set<string>();

  /** Count each completed Codex lane once, including rejected sink writes. */
  static countCodexUsageReason(eventKey: string, reason: UsageMissingReason): void {
    if (this.countedCodexUsageEvents.has(eventKey)) return;
    if (this.countedCodexUsageEvents.size >= RECORDER_MEMORY_LIMIT) {
      const oldest = this.countedCodexUsageEvents.values().next().value;
      if (oldest !== undefined) this.countedCodexUsageEvents.delete(oldest);
    }
    this.countedCodexUsageEvents.add(eventKey);
    this.codexUsageReasons.set(reason, (this.codexUsageReasons.get(reason) ?? 0) + 1);
  }

  static codexUsageReasonCount(reason: UsageMissingReason): number {
    return this.codexUsageReasons.get(reason) ?? 0;
  }

  /**
   * Per-reason tally of `refuseReview` (R1-b): a refusal changes no row and
   * is otherwise visible only as a warn log line, so a host diagnostic has
   * no other way to tell a contract drift (every refusal the same reason,
   * e.g. 605 `no-target`) from ordinary, varied review noise.
   */
  private static readonly reviewRefusalTallies = new Map<
    ReviewCaptureRefusal,
    number
  >();

  private static countReviewRefusal(reason: ReviewCaptureRefusal): void {
    this.reviewRefusalTallies.set(
      reason,
      (this.reviewRefusalTallies.get(reason) ?? 0) + 1,
    );
  }

  static reviewRefusalCount(reason: ReviewCaptureRefusal): number {
    return this.reviewRefusalTallies.get(reason) ?? 0;
  }

  /** Snapshot of every reason counted so far, for a diagnostic listing. */
  static reviewRefusalCounts(): Readonly<
    Partial<Record<ReviewCaptureRefusal, number>>
  > {
    return Object.fromEntries(this.reviewRefusalTallies);
  }

  private readonly classificationInputs = new Map<
    string,
    LaneFailureClassificationInput
  >();
  /** Transient briefs awaiting post-insert task-kind classification. */
  private readonly briefs = new Map<string, LaneTaskKindClassificationInput>();
  /** Subagent runs a stop producer already enqueued (first writer wins). */
  private readonly subagentRuns = new Map<string, true>();
  /** Runs whose task kind was already sent to the classifier (at most once). */
  private readonly taskKindAttempted = new Map<string, true>();

  constructor(
    private readonly pipeline: OutcomeWritePipeline,
    private readonly store: LaneOutcomeStore,
    private readonly logger: LaneOutcomeLogger,
    private readonly classifier?: LaneFailureClassifier,
    private readonly taskKindClassifier?: LaneTaskKindClassifier,
    private readonly fileSystem?: DeliverableFileSystem,
  ) {}

  recordLaneCompletion(
    input: LaneCompletionOutcomeInput,
    transient: LaneCompletionTransient = {},
  ): void {
    const key = JSON.stringify([input.agentId, transient.turnSeq ?? 1]);
    const run = this.starts.get(key);
    if (!run) {
      this.notifyChanges(transient.onChanges, null, input.runId);
      return this.enqueueCompletion(input, transient);
    }
    this.starts.delete(key);
    const enqueue = (
      facts: Partial<LaneCompletionOutcomeInput> = {},
      filesChanged: number | null = null,
    ) => {
      if (!this.pending.delete(pending)) return;
      this.notifyChanges(transient.onChanges, filesChanged, input.runId);
      this.enqueueCompletion({ ...input, ...facts }, transient);
    };
    const pending: Promise<void> = run.finish(input.runId)
      .then(
        ({ facts, filesChanged }) => enqueue(facts, filesChanged),
        () => enqueue(),
      )
      .catch(() => this.logger.warn('Lane completion capture failed', { runId: input.runId }));
    this.pending.set(pending, () => enqueue());
  }

  private notifyChanges(
    onChanges: LaneCompletionTransient['onChanges'],
    filesChanged: number | null,
    runId: string,
  ): void {
    if (!onChanges) return;
    try {
      onChanges(filesChanged);
    } catch (error: unknown) {
      this.logger.warn('Lane change callback failed', {
        runId,
        code: errorCode(error),
      });
    }
  }

  private enqueueCompletion(input: LaneCompletionOutcomeInput, transient: LaneCompletionTransient): void {
    const { status, failureKind, exitCode, phaseKind, ...facts } = input;
    const row: LaneOutcomeRecord & LaneOutcomeRouteIdentity = {
      ...facts,
      ...resolveTaskKind(input.taskKind, phaseKind ?? null, input.role),
      phaseKind: phaseKind ?? null,
      subagentSessionId: null,
      parentSessionId: input.parentSessionId ?? null,
      workspaceRoot: input.workspaceRoot?.trim() || null,
      telemetryJoin: 'not-applicable',
      skillsLoaded: null,
      sessionEvidenceClass: null,
    };
    const checked = LaneOutcomeRecordSchema.safeParse(row);
    if (!checked.success) {
      this.logger.warn('Invalid lane outcome', { runId: input.runId });
      return;
    }
    if (
      this.classifier &&
      row.failureClass === null &&
      (row.verdict === 'failed' || row.verdict === 'no-deliverable') &&
      status !== 'stopped'
    ) {
      const classification: LaneFailureClassificationInput = {
        runId: row.runId,
        executorKind: input.executorKind,
        family: row.family,
        status,
        verdict: row.verdict,
        failureKind,
        exitCode,
        durationMs: row.durationMs,
      };
      if (!this.classificationInputs.has(row.runId))
        this.classificationInputs.set(row.runId, classification);
    }
    if (row.taskKindSource === 'unclassified')
      this.stashBrief(row.runId, input.executorKind, row.role, transient.brief);
    this.pipeline.enqueue({ kind: 'lane-completion', row: { ...row, decisionSnapshot: checked.data.decisionSnapshot } });
  }

  /**
   * Runs after a row is inserted for the first time: the lane failure
   * classification and, for an unclassified row with a stashed brief, one
   * task-kind classification. Nothing here blocks the insert.
   */
  onLaneRecordInserted(row: LaneOutcomeRecord): void {
    this.classifyFailure(row);
    if (row.taskKindSource === 'unclassified') this.classifyTaskKind(row.runId);
    else this.briefs.delete(row.runId);
  }

  recordSubagentStop(payload: SubagentStopPayload): void {
    this.recordSubagentRow(
      {
        agentId: payload.agentId,
        agentType: payload.agentType,
        subagentSessionId: payload.subagentSessionId,
        parentSessionId: payload.parentSessionId,
        workspaceRoot: payload.workspaceRoot,
        timestamp: payload.timestamp,
      },
      undefined,
    );
  }

  /**
   * Second subagent stop producer (`SdkAdapterEvents.subagentEnded`). Builds
   * the same row as {@link recordSubagentStop}; whichever arrives first
   * writes it and the other only fills missing join fields. A mapped review
   * run's last message is offered to review capture.
   */
  recordSubagentEnded(event: SdkAdapterSubagentEndedEvent): void {
    const message = event.lastAssistantMessage;
    const row = this.recordSubagentRow(
      {
        agentId: event.agentId,
        agentType: event.agentType,
        subagentSessionId: null,
        parentSessionId: event.sessionId || null,
        workspaceRoot: event.cwd || null,
        timestamp: event.timestamp,
      },
      message ?? undefined,
    );
    if (!row || !message?.trim()) return;
    if (this.fileSystem)
      void this.declareWrittenDeliverables(
        this.fileSystem,
        row.runId,
        event.cwd,
        message,
      ).catch((error: unknown) =>
        this.logger.warn(UNVERIFIED_DELIVERABLES, {
          runId: row.runId,
          reason: 'check-failed',
          code: errorCode(error),
        }),
      );
    if (row.taskKind !== 'review') return;
    void this.captureReview({ reviewerRunId: row.runId, text: message }).catch(
      (error: unknown) =>
        this.logger.warn('Review capture failed', {
          reviewerRunId: row.runId,
          code: errorCode(error),
        }),
    );
  }

  markSubagentBudgetStop(agentId: string): void {
    this.pipeline.enqueue({
      kind: 'budget-stop',
      runId: subagentRunId(agentId),
    });
  }

  async declareSubagentDeliverables(
    target: { runId: string },
    checks: readonly {
      exists: boolean;
      bytes: number;
      mtimeMs: number | null;
    }[],
    meta: {
      taskKind?: LaneOutcomeRecord['taskKind'];
      taskId?: string;
      routingSource?: LaneOutcomeRecord['routingSource'];
      origin?: 'host';
    } = {},
    options: { readonly reportId?: string } = {},
  ): Promise<OutcomeWriteResult> {
    const payload = DeliverablesPayloadSchema.safeParse({
      checks,
      ...(meta.taskKind ? { taskKind: meta.taskKind } : {}),
      ...(meta.taskId ? { taskId: meta.taskId } : {}),
      ...(meta.routingSource ? { routingSource: meta.routingSource } : {}),
      ...(meta.origin ? { origin: meta.origin } : {}),
    });
    if (!payload.success) return { ok: false, error: 'invalid deliverables' };
    const now = Date.now();
    return this.pipeline.submit({
      kind: 'deliverables',
      report: {
        kind: 'deliverables',
        reportId: options.reportId ?? randomUUID(),
        runId: target.runId,
        payload: JSON.stringify(payload.data),
        heldAt: now,
        expiresAt: now + REPORT_HOLD_MS,
      },
    });
  }

  async attachReview(
    target: { runId: string },
    verdict: 'approved' | 'rejected' | 'revise',
    options: { readonly reportId?: string } = {},
  ): Promise<OutcomeWriteResult> {
    const payload = ReviewPayloadSchema.safeParse({ verdict });
    if (!payload.success) return { ok: false, error: 'invalid review' };
    const now = Date.now();
    return this.pipeline.submit({
      kind: 'review',
      report: {
        kind: 'review',
        reportId: options.reportId ?? randomUUID(),
        runId: target.runId,
        payload: JSON.stringify(payload.data),
        heldAt: now,
        expiresAt: now + REPORT_HOLD_MS,
      },
    });
  }

  /**
   * Host-observed review capture (Req 7): parses a review run's deliverable
   * with the strict verdict-line grammar and attaches the verdict to the
   * reviewed run once per (reviewed, reviewer) pair. A refusal changes no
   * row and logs identifiers only; the text is never logged or stored.
   */
  async captureReview(input: {
    readonly reviewerRunId: string;
    readonly text: string;
  }): Promise<OutcomeWriteResult> {
    const parsed = parseReviewDeliverable(input.text, input.reviewerRunId);
    if ('refusal' in parsed)
      return this.refuseReview(input.reviewerRunId, parsed.refusal);
    const target = await this.resolveReviewedRun(parsed.reviewedRunId);
    if ('refusal' in target)
      return this.refuseReview(input.reviewerRunId, target.refusal);
    if (
      isSelfReview(target.runId, input.reviewerRunId) ||
      (target.agentId !== null &&
        isSelfReview(target.agentId, input.reviewerRunId))
    )
      return this.refuseReview(input.reviewerRunId, 'self-review');
    const result = await this.attachReview(
      { runId: target.runId },
      parsed.verdict,
      {
        reportId: deterministicReviewReportId(
          target.runId,
          input.reviewerRunId,
        ),
      },
    );
    if (!result.ok)
      this.logger.warn('Review capture not applied', {
        reviewerRunId: input.reviewerRunId,
        reviewedRunId: target.runId,
        error: result.error,
      });
    return result;
  }

  /**
   * Host-observed deliverables: stats the files a subagent names in its
   * `WROTE:` lines under its session root and declares them once per run.
   * An explicit report outranks this one in the store. Any refusal, escape or
   * stat error leaves the row unverified and logs a reason code and the path
   * count only; path text carries user and project names and is never logged.
   */
  private async declareWrittenDeliverables(
    fileSystem: DeliverableFileSystem,
    runId: string,
    root: string,
    message: string,
  ): Promise<void> {
    const parsed = parseWroteLines(message);
    if ('refusal' in parsed) {
      if (parsed.refusal !== 'none')
        this.logger.warn(UNVERIFIED_DELIVERABLES, {
          runId,
          reason: parsed.refusal,
          paths: 0,
        });
      return;
    }
    const paths = parsed.paths.length;
    const unverified = (
      reason: string,
      detail: { readonly code?: string; readonly error?: string } = {},
    ): void =>
      this.logger.warn(UNVERIFIED_DELIVERABLES, {
        runId,
        reason,
        ...detail,
        paths,
      });
    if (!root.trim()) return unverified('no-root');
    // A whole report is refused on one escape, before any filesystem call.
    if (
      parsed.paths.some((path) => containedDeliverablePath(root, path) === null)
    )
      return unverified('escapes-workspace');
    const results = await Promise.all(
      parsed.paths.map((path) => checkDeliverable(fileSystem, root, path)),
    );
    const checks: DeliverableCheck[] = [];
    for (const result of results) {
      if ('errorCode' in result)
        return result.errorCode === OUTSIDE_ROOT
          ? unverified('escapes-workspace')
          : unverified('stat-failed', { code: result.errorCode });
      checks.push(result.check);
    }
    const written = await this.declareSubagentDeliverables(
      { runId },
      checks,
      { origin: 'host' },
      { reportId: hostDeliverablesReportId(runId) },
    );
    // The pipeline's error strings are fixed text and carry no path.
    if (!written.ok) unverified('not-applied', { error: written.error });
  }

  private refuseReview(
    reviewerRunId: string,
    refusal: ReviewCaptureRefusal,
  ): OutcomeWriteResult {
    LaneOutcomeRecorder.countReviewRefusal(refusal);
    this.logger.warn('Review capture refused', { reviewerRunId, refusal });
    return { ok: false, error: `review capture refused: ${refusal}` };
  }

  /**
   * The run a `Reviewed-Run` line names. A bare agent id resolves the way
   * `ptah_outcome_report` resolves an agent target: its subagent run, else its
   * latest lane run, and both at once is ambiguous. Anything else stays as
   * written, so a review of a run that has not landed yet is held for it; a
   * bare agent id held this way joins that agent's first inserted row.
   */
  private async resolveReviewedRun(
    id: string,
  ): Promise<
    | { readonly runId: string; readonly agentId: string | null }
    | { readonly refusal: 'ambiguous' }
  > {
    const subagentId = subagentRunId(id);
    try {
      const [subagent, lane] = await Promise.all([
        this.store.get(subagentId),
        this.store.findLatestByAgent(id),
      ]);
      if (subagent && lane && lane.runId !== subagentId)
        return { refusal: 'ambiguous' };
      const row = subagent ?? lane;
      return row
        ? { runId: row.runId, agentId: row.agentId }
        : { runId: id, agentId: null };
    } catch (error: unknown) {
      // degradation-audit: reported - an unreadable store keeps the id as written; the review is held for that run
      this.logger.warn('Reviewed run lookup failed', {
        reviewedRunId: id,
        code: errorCode(error),
      });
      return { runId: id, agentId: null };
    }
  }

  /**
   * Builds and enqueues one subagent row per `subagent:<agentId>`. Returns
   * the row (also for a later producer, which enriches instead of writing),
   * or null when the facts fail validation.
   */
  private recordSubagentRow(
    facts: SubagentStopFacts,
    brief: string | undefined,
  ): LaneOutcomeRecord | null {
    const role = facts.agentType || null;
    const row: LaneOutcomeRecord = {
      ...reportedSubagentStopRow(facts.agentId, facts.timestamp),
      subagentSessionId: facts.subagentSessionId,
      parentSessionId: facts.parentSessionId,
      workspaceRoot: facts.workspaceRoot,
      role,
      ...resolveTaskKind(null, null, role),
      // A built-in role slug maps to its phase kind (ROLE_PHASE_ALIASES), so the
      // run is graded as a phase. A user-written agent name keeps a null phase.
      phaseKind: role ? phaseKindForRole(role) : null,
    };
    if (!LaneOutcomeRecordSchema.safeParse(row).success) {
      this.logger.warn('Invalid subagent outcome', { agentId: facts.agentId });
      return null;
    }
    if (row.taskKindSource === 'unclassified')
      this.stashBrief(row.runId, 'subagent', role, brief);
    if (this.subagentRuns.has(row.runId)) {
      this.enrichSubagentRun(row);
      return row;
    }
    rememberBounded(this.subagentRuns, row.runId, true);
    this.pipeline.enqueue({ kind: 'subagent-stop', row });
    return row;
  }

  /**
   * A later producer for a run already enqueued: once the pipeline has
   * drained, fill only missing join fields and classify with a brief this
   * producer supplied. A run the store cannot read yet keeps its brief for
   * the insert callback. A run evicted from {@link subagentRuns} is enqueued
   * again instead, and the store's insert-if-absent ignores the duplicate.
   */
  private enrichSubagentRun(row: LaneOutcomeRecord): void {
    const runId = row.runId;
    void this.pipeline
      .flush()
      .then(async () => {
        await this.store.fillMissingSubagentJoin(runId, {
          subagentSessionId: row.subagentSessionId ?? null,
          parentSessionId: row.parentSessionId ?? null,
          workspaceRoot: row.workspaceRoot ?? null,
        });
        const stored = await this.store.get(runId);
        if (!stored) return;
        if (stored.taskKindSource === 'unclassified')
          this.classifyTaskKind(runId);
        else this.briefs.delete(runId);
      })
      .catch((error: unknown) =>
        this.logger.warn('Subagent outcome enrichment failed', {
          runId,
          code: errorCode(error),
        }),
      );
  }

  /** Keeps a bounded, non-blank brief only when a classifier can use it. */
  private stashBrief(
    runId: string,
    executorKind: OutcomeExecutorKind,
    role: string | null,
    brief: string | undefined,
  ): void {
    if (
      !this.taskKindClassifier ||
      !brief?.trim() ||
      this.briefs.has(runId) ||
      this.taskKindAttempted.has(runId)
    )
      return;
    rememberBounded(this.briefs, runId, {
      runId,
      executorKind,
      role,
      brief: brief.slice(0, BRIEF_MAX_CHARS),
    });
  }

  private classifyFailure(row: LaneOutcomeRecord): void {
    const classification = this.classificationInputs.get(row.runId);
    this.classificationInputs.delete(row.runId);
    if (!classification || !this.classifier) return;
    void this.classifier
      .classify(classification)
      .then(async (failureClass) => {
        if (failureClass === null) return;
        await this.store.update(row.runId, { failureClass });
      })
      .catch((error: unknown) =>
        this.logger.warn('Outcome classification failed', {
          runId: row.runId,
          code: errorCode(error),
        }),
      );
  }

  /**
   * At most one request per run: the brief is taken and the run remembered
   * before the call, so a repeated `subagentEnded` cannot classify it again.
   */
  private classifyTaskKind(runId: string): void {
    const input = this.briefs.get(runId);
    this.briefs.delete(runId);
    if (!input || !this.taskKindClassifier || this.taskKindAttempted.has(runId))
      return;
    rememberBounded(this.taskKindAttempted, runId, true);
    // degradation-audit: reported - classification is optional evidence; the row stays unclassified
    void this.taskKindClassifier
      .classify(input)
      .then(async (taskKind) => {
        if (taskKind === null) return;
        await this.store.setClassifiedTaskKind(runId, taskKind);
      })
      .catch((error: unknown) =>
        this.logger.warn('Task kind classification failed', {
          runId,
          code: errorCode(error),
        }),
      );
  }
}
