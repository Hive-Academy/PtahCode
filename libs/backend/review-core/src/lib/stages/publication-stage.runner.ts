import { ReviewPublicationStaleHeadError } from '@ptah-extension/review-github';
import { resolve } from 'node:path';
import { inject, injectable } from 'tsyringe';
import {
  PERSISTENCE_TOKENS,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import type { ReviewUsageTotal } from '@ptah-extension/review-contracts';
import { REVIEW_CORE_TOKENS } from '../../di/tokens';
import {
  ReviewArtifactWriter,
  type ReviewPreviewInput,
} from '../lanes/review-artifact.writer';
import { ReviewPolicyService } from '../review-policy.service';
import type { ReviewQueueClaim } from '../review-queue.service';
import type {
  ReviewStageEnvironment,
  ContextStageResult,
} from './context-stage.runner';
import type { LensStageResult } from './lens-stage.runner';
import {
  persistVerifiedFindings,
  verifiedReviewFindings,
} from './publication-finding.persistence';
import {
  persistExportArtifact,
  writeFencedPublicationArtifacts,
} from './publication-artifact.persistence';
import { ReviewPublicationService } from '../publication/review-publication.service';
import {
  assertPublicationCurrent,
  PublicationOutboxRepository,
} from '../publication/publication-outbox.repository';
import type { VerificationResult } from './verification-stage.runner';
import { readStageLaneRecords } from '../persistence/review-stage-lane-record';
import { aggregateReviewUsage } from '../usage/review-usage-total';

export interface PublicationResult {
  artifactPath: string;
  exportPath: string;
  acceptedCount: number;
  suppressedCount: number;
}

/** Writes the local artifact, then publishes when live policy permits. */
@injectable()
export class PublicationStageRunner {
  constructor(
    @inject(REVIEW_CORE_TOKENS.ARTIFACT_WRITER)
    private readonly writer: ReviewArtifactWriter,
    @inject(ReviewPolicyService) private readonly policy: ReviewPolicyService,
    @inject(REVIEW_CORE_TOKENS.ENVIRONMENT)
    private readonly environment: ReviewStageEnvironment,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly sqlite: { readonly db: SqliteDatabase } | null = null,
    @inject(ReviewPublicationService)
    private readonly publication: ReviewPublicationService | null = null,
  ) {}

  /** `triageFamily` is the family of the lane that completed triage; the summary reports it (requirement 3.6). */
  async run(
    claim: ReviewQueueClaim,
    context: ContextStageResult,
    lenses: LensStageResult,
    verdicts: VerificationResult[],
    signal?: AbortSignal,
    triageCompleted = true,
    triageFamily: string | null = null,
  ): Promise<PublicationResult> {
    const fence = { ...claim, leaseOwner: claim.lease.owner };
    const assertCurrent = (): void => {
      signal?.throwIfAborted();
      if (this.sqlite) assertPublicationCurrent(this.sqlite.db, fence);
    };
    assertCurrent();
    if (context.promptInput.headSha !== claim.headSha)
      throw new ReviewPublicationStaleHeadError(
        claim.headSha,
        claim.generation,
        context.promptInput.headSha,
      );
    const operatorSettings = await this.environment.settings();
    const baseConfig = await this.environment.baseConfig(
      claim.repo,
      context.baseSha,
    );
    const settings = this.policy.effectiveSettings(
      operatorSettings,
      baseConfig,
    );
    assertCurrent();
    if (!settings)
      throw new Error('Review settings unavailable for dry-run preview');
    const secrets = (await this.environment.redactionSecrets?.()) ?? [];
    assertCurrent();
    const out = resolve(context.attemptRoot, 'out');
    const accepted: ReviewPreviewInput['accepted'] = [];
    const suppressed: ReviewPreviewInput['suppressed'] = [];
    for (const item of verdicts) {
      if (
        item.result.status === 'completed' &&
        'verdict' in item.result.output &&
        item.result.output.verdict === 'accepted'
      ) {
        if (item.result.output.headSha !== claim.headSha) {
          suppressed.push({
            finding: item.finding,
            reason: 'stale-verifier-head',
          });
          continue;
        }
        const identity =
          this.sqlite && this.publication
            ? new PublicationOutboxRepository(this.sqlite.db).proposeIdentity(
                claim.attemptId,
                item.result.output.candidateId,
                {
                  ...item.finding,
                  verification:
                    item.verification === 'unavailable'
                      ? 'same-family-weaker'
                      : item.verification,
                },
                item.identity,
              )
            : null;
        if (identity?.relation === 'uncertain')
          suppressed.push({
            finding: item.finding,
            reason: 'identity-uncertain',
          });
        else accepted.push(item.finding);
      } else {
        const reason =
          item.result.status === 'partial'
            ? `Verification unavailable: ${item.result.reason}`
            : 'verdict' in item.result.output
              ? `${item.result.output.verdict}: ${item.result.output.reason}`
              : 'Verification unavailable';
        suppressed.push({ finding: item.finding, reason });
      }
    }
    const verified = verifiedReviewFindings(verdicts, claim.headSha);
    if (
      secrets.some(
        (secret) =>
          secret.length >= 4 && JSON.stringify(verified).includes(secret),
      )
    )
      throw new Error('Review finding contains redaction secret');
    if (
      this.sqlite &&
      (!this.publication ||
        claim.dryRun ||
        !this.policy.publication(operatorSettings, baseConfig, claim.repo)
          .allowed) &&
      !signal?.aborted
    )
      persistVerifiedFindings(
        this.sqlite.db,
        claim.attemptId,
        verified,
        undefined,
        fence,
      );
    const triage = triageCompleted ? await this.writer.readTriage(out) : null;
    const walkthrough = triage ? this.writer.triageText(triage) : '';
    assertCurrent();
    const preview: ReviewPreviewInput = {
      headSha: claim.headSha,
      walkthrough,
      accepted,
      suppressed,
      verification: verdicts.map(({ finding, verification }) => ({
        finding,
        label: verification,
      })),
      selectedLenses: [
        {
          lens: 'triage',
          family:
            triageCompleted && triageFamily ? triageFamily : 'unavailable',
          scope: context.coverage.join('; '),
          outcome: triageCompleted ? 'completed' : 'unavailable',
        },
        ...lenses.map(({ lens, result }) => ({
          lens,
          family:
            result.status === 'completed' || result.deadlinePublished
              ? (result.family ?? 'unavailable')
              : 'unavailable',
          scope: context.coverage.join('; '),
          outcome: result.deadlinePublished
            ? 'unavailable: deadline-published'
            : result.status === 'completed'
              ? 'completed'
              : `unavailable: ${result.reason}`,
        })),
      ],
      secrets,
    };
    const write = async (
      directory: string,
    ): Promise<Pick<PublicationResult, 'artifactPath' | 'exportPath'>> => {
      assertCurrent();
      const artifactPath = await this.writer.writePreview(
        directory,
        preview,
        settings,
      );
      assertCurrent();
      const exportPath = await this.writer.writeExport(
        directory,
        preview,
        settings,
      );
      assertCurrent();
      return { artifactPath, exportPath };
    };
    const { artifactPath, exportPath } =
      this.sqlite && claim.generation !== undefined
        ? await writeFencedPublicationArtifacts(
            this.sqlite.db,
            out,
            fence,
            signal,
            write,
          )
        : await write(out);
    if (this.sqlite && claim.generation === undefined)
      await persistExportArtifact(
        this.sqlite.db,
        claim.attemptId,
        exportPath,
        signal,
      );
    assertCurrent();
    if (this.publication && triage)
      await this.publication.publish(
        claim,
        triage,
        context.promptInput.diff,
        verdicts,
        operatorSettings,
        baseConfig,
        secrets,
        context.incrementalScope,
        signal,
        lenses.map(({ lens, result }) => ({
          lens,
          family:
            result.status === 'completed' || result.deadlinePublished
              ? (result.family ?? 'unavailable')
              : 'unavailable',
          status: result.deadlinePublished
            ? 'unavailable: deadline-published'
            : result.status === 'completed'
              ? 'completed'
              : `unavailable: ${result.reason}`,
        })),
        {
          diffTruncated: context.coverage.includes('diff-truncated'),
          usage: this.runUsage(claim.attemptId),
        },
      );
    assertCurrent();
    return {
      artifactPath,
      exportPath,
      acceptedCount: accepted.length,
      suppressedCount: suppressed.length,
    };
  }

  /** Token total of every lane run this attempt stored; null without SQLite or without runs. */
  private runUsage(attemptId: string): ReviewUsageTotal | null {
    if (!this.sqlite) return null;
    return aggregateReviewUsage(
      [...readStageLaneRecords(this.sqlite.db, attemptId).values()].flatMap(
        (record) => record.runs,
      ),
    );
  }
}
