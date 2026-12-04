import type { WizardRecommendAnalysisSkillsResult } from '@ptah-extension/shared';
import { sameSetupWorkspacePath } from '../setup-run-persistence';
import type { SetupRunRecord } from '../setup-run.types';
import { WizardRpcError, type WizardRpcService } from '../wizard-rpc.service';
import { FAILURE_COPY, type SetupRunRecordHost } from './setup-run-host';

export class SetupRunSkillReviewCoordinator {
  /** The in-flight judged review per skill-review record. */
  private readonly reviews = new Map<
    string,
    Promise<WizardRecommendAnalysisSkillsResult | null>
  >();

  public constructor(
    private readonly host: SetupRunRecordHost,
    private readonly rpc: WizardRpcService,
  ) {}

  public async reviewSkills(
    id: string,
    options: { force?: boolean } = {},
  ): Promise<WizardRecommendAnalysisSkillsResult | null> {
    const record = this.host.get(id);
    const analysisRunId = record?.analysisRunId;
    if (
      !record ||
      record.workflow !== 'skill-review' ||
      !analysisRunId ||
      !this.isCurrentWorkspace(record)
    ) {
      return null;
    }
    const inFlight = this.reviews.get(id);
    if (inFlight) return inFlight;
    if (!options.force) {
      const stored = await this.readStoredReview(
        analysisRunId,
        record.workspacePath,
      );
      const raced = this.reviews.get(id);
      if (raced) return raced;
      if (!this.isCurrentWorkspace(record)) {
        this.interruptReview(record);
        return null;
      }
      if (stored) {
        this.applyReviewed(id);
        return stored;
      }
    }
    this.host.markLiveThisSession(id);
    this.host.apply(id, { status: 'running', step: 'reviewing', error: null });
    const review = this.judgeReview(record, analysisRunId);
    this.reviews.set(id, review);
    try {
      return await review;
    } finally {
      if (this.reviews.get(id) === review) this.reviews.delete(id);
    }
  }

  private async judgeReview(
    record: SetupRunRecord,
    analysisRunId: string,
  ): Promise<WizardRecommendAnalysisSkillsResult | null> {
    const { id, status, workspacePath } = record;
    try {
      const result = await this.rpc.recommendAnalysisSkills(
        analysisRunId,
        workspacePath,
      );
      if (!this.isCurrentWorkspace(record)) {
        this.interruptReview(record);
        return null;
      }
      this.applyReviewed(id);
      return result;
    } catch (error: unknown) {
      if (
        !this.isCurrentWorkspace(record) ||
        (error instanceof WizardRpcError &&
          error.code === 'UNAUTHORIZED_WORKSPACE')
      ) {
        this.interruptReview(record);
        return null;
      }
      this.host.apply(
        id,
        status === 'needs-input' || status === 'completed'
          ? { status, step: 'selecting' }
          : { status: 'failed', error: FAILURE_COPY['skill-review'] },
      );
      throw error;
    }
  }

  private isCurrentWorkspace(record: SetupRunRecord): boolean {
    return sameSetupWorkspacePath(
      record.workspacePath,
      this.host.workspacePath(),
    );
  }

  private interruptReview(record: SetupRunRecord): void {
    if (this.host.get(record.id)?.status !== 'running') return;
    const { status } = record;
    this.host.apply(
      record.id,
      status === 'running'
        ? { status: 'interrupted' }
        : { status, step: record.step, error: record.error ?? null },
    );
  }

  public async reconcile(record: SetupRunRecord): Promise<void> {
    if (
      record.status !== 'running' ||
      this.reviews.has(record.id) ||
      this.host.isLiveThisSession(record.id) ||
      !record.analysisRunId ||
      !this.isCurrentWorkspace(record)
    ) {
      return;
    }
    let stored: Awaited<ReturnType<WizardRpcService['getSkillReview']>>;
    try {
      stored = await this.rpc.getSkillReview(
        record.analysisRunId,
        record.workspacePath,
      );
    } catch {
      // degradation-audit: optional-capability - an unreadable stored review keeps the last known status
      return;
    }
    if (this.reviews.has(record.id) || !this.isCurrentWorkspace(record)) return;
    if (stored.review) this.applyReviewed(record.id);
    // The judged call was cut by a reload before it stored a review.
    else this.host.apply(record.id, { status: 'interrupted' });
  }

  private async readStoredReview(
    analysisRunId: string,
    workspacePath: string,
  ): Promise<WizardRecommendAnalysisSkillsResult | null> {
    try {
      return (await this.rpc.getSkillReview(analysisRunId, workspacePath))
        .review;
    } catch {
      // degradation-audit: optional-capability - an unreadable stored review falls back to a new judged review
      return null;
    }
  }

  private applyReviewed(id: string): void {
    const record = this.host.get(id);
    if (!record || record.status === 'completed') return;
    this.host.apply(id, {
      status: 'needs-input',
      step: 'selecting',
      error: null,
    });
  }
}
