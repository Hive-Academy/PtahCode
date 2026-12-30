import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import { LensOutputSchema } from '@ptah-extension/review-contracts';
import { REVIEW_CORE_TOKENS } from '../../di/tokens';
import type {
  IReviewRepository,
  ReviewStageRecord,
} from '../persistence/review-repository.interface';
import {
  ReviewLaneRunner,
  ReviewLaneUseSchema,
  type ReviewLaneRequest,
  type ReviewLaneResult,
} from '../lanes/review-lane.runner';
import type { ReviewLaneAttempt } from '../lanes/review-lane-attempt';
import { buildCorrectnessLifecyclePrompt } from '../lanes/prompts/correctness-lifecycle.prompt';
import { buildContractsCallersPrompt } from '../lanes/prompts/contracts-callers.prompt';
import { buildSecurityPrivacyPrompt } from '../lanes/prompts/security-privacy.prompt';
import { buildHostDiConfigPrompt } from '../lanes/prompts/host-di-config.prompt';
import type { ReviewQueueClaim } from '../review-queue.service';
import type { ContextStageResult } from './context-stage.runner';
import { sanitizeReviewFailureMessage } from '../review-failure-sanitizer';
import { recordPromptTruncation } from '../lanes/prompts/prompt-fence';

const lenses = [
  ['correctness-lifecycle', buildCorrectnessLifecyclePrompt],
  ['contracts-callers', buildContractsCallersPrompt],
  ['security-privacy', buildSecurityPrivacyPrompt],
  ['host-di-config', buildHostDiConfigPrompt],
] as const;
export type LensStageResult = {
  lens: (typeof lenses)[number][0];
  result: ReviewLaneResult;
}[];
const MAX_LENS_FAILOVERS = 1;

function canRetryLens(
  result: ReviewLaneResult,
): result is Extract<ReviewLaneResult, { status: 'partial' }> {
  return (
    result.status === 'partial' &&
    /^(?:lane-failed:|status-failed:|(?:no-confirmed-room|deadline|timeout|output-missing)$)/.test(
      result.reason,
    )
  );
}
/** Checkpoints written before lane pools carry no `lane`; they still parse. */
const ResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('partial'),
    reason: z.string(),
    limitCheck: z.literal('unavailable').optional(),
    lane: ReviewLaneUseSchema.optional(),
    family: z.string().optional(),
    deadlinePublished: z.literal(true).optional(),
    output: LensOutputSchema.optional(),
  }),
  z.object({
    status: z.literal('completed'),
    family: z.string(),
    output: LensOutputSchema,
    limitCheck: z.literal('unavailable').optional(),
    deadlinePublished: z.literal(true).optional(),
    lane: ReviewLaneUseSchema.optional(),
  }),
]);

function findingCount(result: ReviewLaneResult): number {
  return result.output && 'findings' in result.output
    ? result.output.findings.length
    : 0;
}

/** Families of lenses that already ran or were reused (requirements 2.7, 3.2). */
function usedFamilies(results: LensStageResult): string[] {
  return results.flatMap(({ result }) => {
    const family =
      result.status === 'completed' || result.deadlinePublished
        ? result.family
        : null;
    return family ? [family] : [];
  });
}

@injectable()
export class LensStageRunner {
  readonly selectedLensCount = lenses.length;
  constructor(
    @inject(ReviewLaneRunner) private readonly lanes: ReviewLaneRunner,
    @inject(REVIEW_CORE_TOKENS.REVIEW_REPOSITORY)
    private readonly repository: IReviewRepository,
  ) {}
  async run(
    claim: ReviewQueueClaim,
    context: ContextStageResult,
    deadline: number,
    attempt: ReviewLaneAttempt,
    signal?: AbortSignal,
    onCompleted?: (completed: number, total: number) => Promise<void>,
  ): Promise<LensStageResult> {
    const results: LensStageResult = [];
    for (const [index, [lens, prompt]] of lenses.entries()) {
      if (signal?.aborted) break;
      const name = `lens:${lens}`;
      const stages = (await this.repository.getStages(claim.attemptId)).filter(
        (row) => row.stage === name,
      );
      const prior = await this.reusableResult(claim.attemptId, name, stages);
      if (prior) {
        results.push({ lens, result: prior });
        await onCompleted?.(results.length, lenses.length);
        continue;
      }
      const builtPrompt = prompt(context.promptInput);
      recordPromptTruncation(builtPrompt, context.coverage);
      const request: ReviewLaneRequest = {
        repo: claim.repo,
        prKey: `${claim.repo.owner}/${claim.repo.name}#${claim.prNumber}`,
        attemptId: claim.attemptId,
        attemptRoot: context.attemptRoot,
        headSha: claim.headSha,
        kind: lens,
        prompt: builtPrompt,
        runDeadlineMs: deadline,
        signal,
        attempt,
        usedLanes: results.flatMap(({ result }) =>
          (result.status === 'completed' || result.deadlinePublished) &&
          result.lane?.lane
            ? [result.lane.lane]
            : [],
        ),
        usedFamilies: usedFamilies(results),
        laterLenses: lenses.slice(index + 1).map(([later]) => later),
      };
      const firstTry = stages.find(
        (row) => row.ordinal === 0 && row.outcome === 'partial',
      );
      const recorded = firstTry
        ? ResultSchema.parse(
            await this.repository.getCheckpoint(claim.attemptId, name, 0),
          )
        : null;
      let result =
        recorded && canRetryLens(recorded) && recorded.lane
          ? recorded
          : await this.runTry(name, 0, request);
      for (let ordinal = 1; ordinal <= MAX_LENS_FAILOVERS; ordinal++) {
        if (
          signal?.aborted ||
          !canRetryLens(result) ||
          !result.lane ||
          !(await this.lanes.hasFailoverWindow(deadline, attempt, lens))
        )
          break;
        const next = await this.runTry(
          name,
          ordinal,
          { ...request, failoverFrom: result.lane },
          result.reason,
        );
        // Keep a first salvage that carries more findings than a second one.
        if (
          next.status === 'completed' ||
          (next.deadlinePublished &&
            !(
              result.deadlinePublished &&
              findingCount(result) > findingCount(next)
            )) ||
          !result.deadlinePublished
        )
          result = next;
      }
      if (signal?.aborted) break;
      results.push({ lens, result });
      await onCompleted?.(results.length, lenses.length);
    }
    return results;
  }

  /**
   * Reads whichever lenses already have a saved checkpoint for this attempt, regardless of this
   * call's own signal. `run` above resolves with its own partial progress on abort, but the retry
   * wrapper that calls it discards that value once the outer signal is aborted too; this lets the
   * caller recover the same checkpoints `run` would have reused on a resumed attempt, instead of
   * reporting zero coverage for lenses that in fact already completed.
   */
  async readCheckpointedResults(attemptId: string): Promise<LensStageResult> {
    const stages = await this.repository.getStages(attemptId);
    const results: LensStageResult = [];
    for (const [lens] of lenses) {
      const name = `lens:${lens}`;
      const result = await this.reusableResult(
        attemptId,
        name,
        stages.filter((row) => row.stage === name),
      );
      if (result) results.push({ lens, result });
    }
    return results;
  }

  /**
   * The saved result a resumed or repeated read reuses for one lens, or null when the lens must run.
   * A completed row wins. Otherwise the failover row (ordinal `MAX_LENS_FAILOVERS`) is final, except
   * that a first try salvaged at its window is kept when the failover published nothing or fewer
   * findings: a failed failover must not lose findings the first try had written.
   */
  private async reusableResult(
    attemptId: string,
    name: string,
    stages: readonly ReviewStageRecord[],
  ): Promise<ReviewLaneResult | null> {
    const prior = stages.find(
      (row) =>
        row.state === 'completed' ||
        (row.ordinal === MAX_LENS_FAILOVERS && row.outcome === 'partial'),
    );
    if (!prior) return null;
    const result = ResultSchema.parse(
      await this.repository.getCheckpoint(attemptId, name, prior.ordinal),
    );
    if (
      prior.state === 'completed' ||
      !stages.some((row) => row.ordinal === 0 && row.outcome === 'partial')
    )
      return result;
    const firstTry = ResultSchema.parse(
      await this.repository.getCheckpoint(attemptId, name, 0),
    );
    return firstTry.deadlinePublished &&
      (!result.deadlinePublished ||
        findingCount(firstTry) > findingCount(result))
      ? firstTry
      : result;
  }

  private async runTry(
    name: string,
    ordinal: number,
    request: ReviewLaneRequest,
    previousReason?: string,
  ): Promise<ReviewLaneResult> {
    const { attemptId, signal } = request;
    const startedAt = new Date().toISOString();
    const row: ReviewStageRecord = {
      attemptId,
      stage: name,
      ordinal,
      state: 'running',
      startedAt,
      endedAt: null,
      outcome: null,
      errorSummary: null,
      artifactHash: null,
      artifactPath: null,
    };
    await this.repository.saveStage(row);
    // True only while this lens owns an open pending run marker: after begin, until the lane returns.
    let pendingRun = false;
    try {
      await this.repository.beginStageLaneRun(attemptId, name, ordinal);
      pendingRun = true;
      const laneResult = await this.lanes.run(request);
      const result =
        previousReason !== undefined &&
        laneResult.status === 'partial' &&
        laneResult.reason === 'no-confirmed-room' &&
        !laneResult.lane?.lane
          ? { ...laneResult, reason: previousReason }
          : laneResult;
      // The lane returned: a failed save below keeps the marker, so its usage reads as unknown and partial.
      pendingRun = false;
      // Always record the lane and its usage, also on abort, so the pending run marker is closed (req 7.1, 7.6).
      await this.repository.saveStageLane(
        attemptId,
        name,
        ordinal,
        result.lane ?? null,
        result.run,
      );
      if (signal?.aborted) {
        // No checkpoint: the lens reruns on resume (req 7.4).
        await this.repository.closeRunningStage(
          attemptId,
          name,
          ordinal,
          startedAt,
          new Date().toISOString(),
        );
        return result;
      }
      await this.repository.saveCheckpoint(attemptId, name, ordinal, result);
      await this.repository.saveStage({
        ...row,
        state: result.status === 'completed' ? 'completed' : 'interrupted',
        endedAt: new Date().toISOString(),
        outcome: result.status,
        errorSummary:
          result.status === 'partial'
            ? sanitizeReviewFailureMessage(
                `${result.limitCheck === 'unavailable' ? 'Ran without a limit check; ' : ''}${
                  result.deadlinePublished
                    ? 'deadline; published the output the lane had written'
                    : result.reason
                }`,
              )
            : result.deadlinePublished
              ? `${result.limitCheck === 'unavailable' ? 'Ran without a limit check; ' : ''}deadline; published the output the lane had written`
              : result.limitCheck === 'unavailable'
                ? 'Ran without a limit check'
                : null,
      });
      return result;
    } catch (error: unknown) {
      // Removing a marker this lens never opened, or already closed, would drop an older run's marker.
      if (pendingRun) await this.removePendingRun(attemptId, name, ordinal);
      if (signal?.aborted)
        await this.repository.closeRunningStage(
          attemptId,
          name,
          ordinal,
          startedAt,
          new Date().toISOString(),
        );
      else
        await this.repository.saveStage({
          ...row,
          state: 'failed',
          endedAt: new Date().toISOString(),
          errorSummary: sanitizeReviewFailureMessage(
            error instanceof Error ? error.message : 'Lens failed',
          ),
        });
      throw error;
    }
  }

  /** Clears the pending run marker after a lens throws; the lens error stays the one rethrown. */
  private async removePendingRun(
    attemptId: string,
    name: string,
    ordinal: number,
  ): Promise<void> {
    try {
      await this.repository.saveStageLane(
        attemptId,
        name,
        ordinal,
        null,
        undefined,
      );
    } catch {
      // degradation-audit: reported — the caller rethrows the lens error; a stale marker reads as partial usage.
    }
  }
}
