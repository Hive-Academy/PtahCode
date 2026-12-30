import {
  afterNextRender,
  Injector,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  NgZone,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import {
  AppStateManager,
  ClaudeRpcService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  type SetupPairState,
  type WizardRecommendAnalysisSkillsResult,
} from '@ptah-extension/shared';
import { PtahAlertComponent, PtahButtonDirective } from '@ptah-extension/ui';
import {
  normalizeSetupWorkspacePath,
  isTerminalSetupRunStatus,
  safeFailureCopy,
  SetupRunStore,
  WizardRpcService,
  type SetupRunRecord,
} from '@ptah-extension/setup-wizard';
import { StackSkillStore } from '../proposal/stack-skill.store';
import {
  canonicalCandidateId,
  type RecommendationApplyResult,
} from '../proposal/stack-coverage';
import { StackSkillConsentComponent } from '../proposal/stack-skill-consent.component';
import {
  StackSkillReviewComponent,
  type SkillDraftCreateAction,
  type SkillDraftPreviewAction,
} from '../proposal/stack-skill-review.component';
import { OnboardingRunPillService } from '../shell/onboarding-run-pill.service';
import {
  skillInstallRpcTimeoutMs,
  skillPreviewRpcTimeoutMs,
} from '../skill-consent-rpc-timeouts';
import { AnalysisStepStore } from './analysis-step.store';

type SetupRecoveryAction =
  'choose-provider' | 'choose-model' | 'sign-in' | 'open-provider' | 'retry';

export interface SetupBlockView {
  readonly message: string;
  readonly actionLabel: string;
  readonly action: SetupRecoveryAction;
  readonly provider: string | null;
  readonly source: 'setup' | 'workspace';
  readonly hasPriorResult: boolean;
}

interface DraftContentSnapshot {
  readonly name: string;
  readonly description: string;
  readonly body: string;
}

interface ConfirmedDirtyDraft {
  readonly draftRevision: number;
  readonly draftSnapshot: DraftContentSnapshot;
}

type PendingDirtyDraftAction =
  | (ConfirmedDirtyDraft & {
      readonly kind: 'rerun';
      readonly runId: string;
    })
  | (ConfirmedDirtyDraft & {
      readonly kind: 'apply';
      readonly data: WizardRecommendAnalysisSkillsResult;
      readonly rerun: boolean;
      readonly version: number;
    });

function snapshotDraft(
  draft: DraftContentSnapshot & { readonly revision: number },
): ConfirmedDirtyDraft {
  return {
    draftRevision: draft.revision,
    draftSnapshot: {
      name: draft.name,
      description: draft.description,
      body: draft.body,
    },
  };
}

function buildSetupBlock(
  state: SetupPairState,
  hasPriorResult: boolean,
): SetupBlockView | null {
  if (state.kind === 'set' || state.kind === 'unset') return null;
  const suffix = hasPriorResult
    ? ' Your previous results remain visible below.'
    : '';
  const base = {
    message: `${safeFailureCopy(state)}${suffix}`,
    provider: state.provider,
    source: state.source,
    hasPriorResult,
  };
  if (
    state.cause === 'not-installed' ||
    state.cause === 'runtime-unavailable'
  ) {
    return {
      ...base,
      actionLabel: 'Open provider settings',
      action: 'open-provider',
    };
  }
  if (
    state.kind === 'unavailable' &&
    state.cause !== 'deferred-provider' &&
    state.cause !== 'role-exception'
  ) {
    return {
      ...base,
      actionLabel: 'Retry',
      action: 'retry',
    };
  }
  if (state.cause === 'not-signed-in') {
    return {
      ...base,
      actionLabel: 'Sign in',
      action: 'sign-in',
    };
  }
  if (state.cause === 'model-missing' || state.cause === 'model-stale') {
    return {
      ...base,
      actionLabel: 'Choose a model',
      action: 'choose-model',
    };
  }
  return {
    ...base,
    actionLabel: 'Choose a provider',
    action: 'choose-provider',
  };
}

function fallbackSetupBlock(hasPriorResult: boolean): SetupBlockView {
  const suffix = hasPriorResult
    ? ' Your previous results remain visible below.'
    : '';
  return {
    message: `Setup model needs attention before finding skills.${suffix}`,
    actionLabel: 'Choose a model',
    action: 'choose-model',
    provider: null,
    source: 'setup',
    hasPriorResult,
  };
}

@Component({
  selector: 'ptah-analyze-skills-page',
  standalone: true,
  imports: [
    StackSkillReviewComponent,
    StackSkillConsentComponent,
    PtahAlertComponent,
    PtahButtonDirective,
  ],
  providers: [StackSkillStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      aria-labelledby="skill-review-title"
      data-testid="analyze-skills-page"
    >
      @if (skillsInstalled()) {
        <h1 id="skill-review-title" tabindex="-1">Skills installed</h1>
        <p role="alert">{{ state.error() }}</p>
        <button
          ptahButton
          variant="ghost"
          type="button"
          [disabled]="leaving()"
          (click)="back()"
        >
          Back
        </button>
        <button
          ptahButton
          variant="primary"
          type="button"
          [busy]="leaving()"
          data-testid="guidance-continue"
          (click)="continueToGuidance()"
        >
          Continue to Project guidance
        </button>
      } @else if (setupBlock() && !summary()) {
        @if (setupBlock(); as block) {
          <div class="space-y-4 p-4">
            <header class="flex items-start gap-3">
              <button
                ptahButton
                variant="ghost"
                type="button"
                [disabled]="leaving()"
                (click)="back()"
              >
                Back
              </button>
              <div>
                <h1
                  id="skill-review-title"
                  tabindex="-1"
                  class="text-xl font-semibold"
                >
                  Choose skills for your stack
                </h1>
                <p class="text-sm text-base-content-muted">
                  Choose skills for this project. You can continue without
                  installing any.
                </p>
              </div>
            </header>
            <ptah-alert
              tone="error"
              live="assertive"
              data-testid="setup-model-blocked"
            >
              {{ block.message }}
              <button
                alertAction
                ptahButton
                variant="secondary"
                size="sm"
                type="button"
                data-testid="setup-model-recovery-action"
                [disabled]="block.action === 'retry' && selectionBusy()"
                (click)="runSetupRecovery(block)"
              >
                {{ block.actionLabel }}
              </button>
            </ptah-alert>
            @if (state.error(); as error) {
              <ptah-alert tone="error" live="assertive">{{ error }}</ptah-alert>
            }
            <div class="flex flex-wrap gap-2">
              <button
                ptahButton
                variant="ghost"
                type="button"
                [disabled]="leaving()"
                (click)="skipSkills()"
              >
                Skip skills
              </button>
            </div>
          </div>
        }
      } @else {
        @if (setupBlock(); as block) {
          <div class="px-4 pt-4">
            <ptah-alert
              tone="error"
              live="assertive"
              data-testid="setup-model-blocked"
            >
              {{ block.message }}
              <button
                alertAction
                ptahButton
                variant="secondary"
                size="sm"
                type="button"
                data-testid="setup-model-recovery-action"
                [disabled]="
                  block.action === 'retry' && (draftBusy() || selectionBusy())
                "
                (click)="runSetupRecovery(block)"
              >
                {{ block.actionLabel }}
              </button>
            </ptah-alert>
          </div>
        }
        @if (pendingDirtyAction(); as pending) {
          <div class="px-4 pt-4">
            <ptah-alert
              tone="warning"
              live="assertive"
              data-testid="dirty-draft-confirm"
            >
              @if (pending.kind === 'rerun') {
                You have unsaved edits in your open skill draft. Re-running
                skill search will discard them.
              } @else {
                New skill recommendations are ready, but applying them will
                discard your unsaved skill draft edits.
              }
              <button
                alertAction
                ptahButton
                variant="ghost"
                size="sm"
                type="button"
                data-testid="dirty-draft-keep"
                (click)="cancelDirtyDraftConfirm()"
              >
                Keep editing
              </button>
              <button
                alertAction
                ptahButton
                variant="danger"
                size="sm"
                type="button"
                data-testid="dirty-draft-discard"
                [disabled]="draftBusy() || selectionBusy()"
                (click)="confirmDirtyDraftAction()"
              >
                {{
                  pending.kind === 'rerun'
                    ? 'Discard edits and re-run'
                    : 'Discard edits and apply'
                }}
              </button>
            </ptah-alert>
          </div>
        }
        @if (recommendationBlockedReason(); as reason) {
          <div class="px-4 pt-4">
            <ptah-alert
              tone="warning"
              live="polite"
              data-testid="recommendation-apply-blocked"
            >
              {{ reason }}
              <button
                alertAction
                ptahButton
                variant="ghost"
                size="sm"
                type="button"
                data-testid="recommendation-apply-blocked-dismiss"
                (click)="dismissRecommendationBlockedReason()"
              >
                Dismiss
              </button>
            </ptah-alert>
          </div>
        }
        <ptah-stack-skill-review
          [store]="state"
          [runId]="loadedRunId()"
          [headingLevel]="1"
          [showOwnerDecision]="false"
          [busy]="leaving()"
          [recommendations]="state.recommendations()"
          [searchResults]="state.searchResults()"
          [retainedSearchResults]="state.retainedSearchResults()"
          [guidanceFacts]="[]"
          [selectedIds]="state.selectedIds()"
          [loading]="state.loading()"
          [searching]="state.searching()"
          [previewing]="state.previewing()"
          [previewScriptCount]="state.previewScriptCount()"
          [stackLoading]="state.loading() && !summary()"
          [detectedItems]="summary()?.detectedItems ?? []"
          [unmatchedItems]="summary()?.unmatchedItems ?? []"
          [searchFailures]="summary()?.searchFailures ?? []"
          [summarySource]="summary()?.summarySource ?? null"
          [warning]="summary()?.warning ?? null"
          [selectionReset]="selectionReset()"
          [error]="state.error()"
          [loadError]="loadError()"
          [backOnLoadError]="backOnLoadError()"
          [searchError]="state.searchError()"
          [query]="state.searchQuery()"
          (selectionToggled)="toggleSelection($event)"
          (queryChange)="state.setSearchQuery($event)"
          (selectionResetDismissed)="dismissSelectionReset()"
          (retryRequested)="retry()"
          (searchRequested)="search($event)"
          (itemSearchRequested)="searchForItem($event)"
          (searchCleared)="clearSearch()"
          (draftPreviewRequested)="generateDraftPreview($event)"
          (draftCreateRequested)="createDraft($event)"
          (continueRequested)="preview()"
          (skip)="skipSkills()"
          (back)="back()"
        >
          <div reviewActions class="flex flex-col items-end gap-1">
            <button
              ptahButton
              variant="secondary"
              type="button"
              data-testid="rerun-skill-search"
              [busy]="state.loading()"
              [title]="rerunDisabledTitle()"
              [disabled]="
                selectionBusy() || !canRetry() || leaving() || draftBusy()
              "
              (click)="retry()"
            >
              Re-run skill search
            </button>
            @if (rerunBlockedReason(); as reason) {
              <p
                role="status"
                data-testid="rerun-blocked-reason"
                class="text-xs text-base-content-muted"
              >
                {{ reason }}
              </p>
            }
          </div>
        </ptah-stack-skill-review>
      }
      <ptah-stack-skill-consent
        [open]="state.stage() === 'consent' || state.stage() === 'installing'"
        [previews]="state.preview()"
        [approvedIds]="state.approvedIds()"
        [busy]="state.stage() === 'installing'"
        [error]="state.error()"
        (approve)="state.approve($event)"
        (install)="install()"
        (cancelRequested)="closeConsent()"
      />
    </section>
  `,
})
export class AnalyzeSkillsPage implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly ngZone = inject(NgZone);
  private readonly loadErrorState = signal(true);
  public readonly loadError = this.loadErrorState.asReadonly();
  private readonly backOnLoadErrorState = signal(false);
  private readonly setupBlockState = signal<SetupBlockView | null>(null);
  public readonly setupBlock = this.setupBlockState.asReadonly();
  private readonly skillsInstalledState = signal(false);
  public readonly skillsInstalled = this.skillsInstalledState.asReadonly();
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly rpc = inject(ClaudeRpcService);
  private readonly workspace = inject(VSCodeService);
  private readonly analysis = inject(AnalysisStepStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly appState = inject(AppStateManager);
  private readonly runPill = inject(OnboardingRunPillService);
  public readonly state = inject(StackSkillStore);
  private readonly wizardRpc = inject(WizardRpcService);
  public readonly summary = signal<WizardRecommendAnalysisSkillsResult | null>(
    null,
  );
  private readonly leavingState = signal(false);
  public readonly leaving = this.leavingState.asReadonly();
  private readonly routedReview = signal<{
    workspaceRoot: string;
    runId: string;
  } | null>(null);
  public readonly loadedRunId = computed(() => {
    const target = this.routedReview();
    return target &&
      target.workspaceRoot === this.workspace.config().workspaceRoot
      ? target.runId
      : (this.analysis.loaded()?.manifest.runId ?? '');
  });
  public readonly canRetry = computed(() =>
    Boolean(this.loadedRunId() && this.workspace.config().workspaceRoot),
  );
  public readonly draftBusy = computed(() => {
    const draft = this.state.openDraft();
    return Boolean(draft?.busy || draft?.previewLoading);
  });
  public readonly selectionBusy = computed(
    () =>
      this.state.loading() ||
      this.state.previewing() ||
      this.state.consentOpen(),
  );
  public readonly rerunBlockedReason = computed<string | null>(() => {
    const draft = this.state.openDraft();
    if (draft?.busy) {
      return 'Wait for skill creation to finish before re-running.';
    }
    if (draft?.previewLoading) {
      return 'Wait for skill draft generation to finish before re-running.';
    }
    return null;
  });
  public readonly rerunDisabledTitle = computed<string>(() => {
    const blocked = this.rerunBlockedReason();
    if (blocked) return blocked;
    return !this.canRetry() ? 'Choose a completed analysis first.' : '';
  });
  public readonly backOnLoadError = computed(
    () => !this.canRetry() || this.backOnLoadErrorState(),
  );
  private readonly selectionResetState = signal(false);
  public readonly selectionReset = this.selectionResetState.asReadonly();
  private readonly pendingDirtyActionState =
    signal<PendingDirtyDraftAction | null>(null);
  public readonly pendingDirtyAction =
    this.pendingDirtyActionState.asReadonly();
  private readonly recommendationBlockedReasonState = signal<string | null>(
    null,
  );
  public readonly recommendationBlockedReason =
    this.recommendationBlockedReasonState.asReadonly();
  private version = 0;
  private searchVersion = 0;
  private identity = '\u0000';
  private installRunId: string | null = null;
  private committedReview: {
    readonly recordId: string | null;
    readonly skillIds: readonly string[];
  } | null = null;
  private readonly setupRuns = inject(SetupRunStore);
  private readonly reviewRecordId = signal<string | null>(null);

  public constructor() {
    effect(() => {
      const runId = this.loadedRunId();
      const root = this.workspace.config().workspaceRoot ?? '';
      const key = `${root}\u0000${runId}`;
      if (key === this.identity) return;
      untracked(() => {
        this.cancelActiveInstall();
        this.releaseReview();
      });
      this.identity = key;
      this.version++;
      this.searchVersion++;
      this.summary.set(null);
      this.setupBlockState.set(null);
      this.selectionResetState.set(false);
      this.pendingDirtyActionState.set(null);
      this.recommendationBlockedReasonState.set(null);
      this.state.reset();
      this.runPill.clear();
      this.loadErrorState.set(true);
      this.backOnLoadErrorState.set(false);
      this.skillsInstalledState.set(false);
      this.committedReview = null;
      if (!runId) this.state.setError('Choose a completed analysis first.');
      else if (root)
        untracked(() => void this.enterReview(runId, this.version));
      else this.state.setError('Open a workspace to find skills.');
    });
    effect(() => {
      const openDraft = this.state.openDraft();
      const pending = this.pendingDirtyActionState();
      if (
        (pending?.kind === 'rerun' && !openDraft?.dirty) ||
        (pending?.kind === 'apply' && !this.matchesDirtyDraft(pending))
      ) {
        this.pendingDirtyActionState.set(null);
      }
    });
    effect(() => {
      const id = this.reviewRecordId();
      if (
        !id ||
        !this.summary() ||
        this.state.loading() ||
        this.loadError() ||
        this.committedReview?.recordId === id
      ) {
        return;
      }
      const selection = this.draftSelectionKeys();
      untracked(() => this.saveSelection(id, selection));
    });
    this.destroyRef.onDestroy(() => {
      this.version++;
      this.cancelActiveInstall();
      this.releaseReview();
      this.runPill.clear();
    });
  }

  public ngOnInit(): void {
    this.route.queryParamMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const slug = params.get('analysis');
        const runId = params.get('run');
        const workspaceRoot = this.workspace.config().workspaceRoot;
        const tab = params.get('tab');
        const matchesRun =
          slug &&
          this.setupRuns
            .runsFor(workspaceRoot)
            .some(
              (record) =>
                (!tab || record.id === tab) &&
                (record.analysisRunId === slug ||
                  (record.workflow === 'analysis' &&
                    record.backendRunId === slug)),
            );
        if (workspaceRoot && slug && matchesRun) {
          this.routedReview.set({ workspaceRoot, runId: slug });
          return;
        }
        this.routedReview.set(null);
        if (slug && this.analysis.selected() !== slug)
          void this.loadSaved(slug);
        else if (!slug && !this.analysis.loaded() && runId)
          void this.loadResumed(runId);
        else if (!this.analysis.loaded())
          this.state.setError('Choose a completed analysis first.');
      });
  }

  private async loadResumed(runId: string): Promise<void> {
    const resumable = await this.wizardRpc.getResumableRun();
    if (
      this.destroyRef.destroyed ||
      this.route.snapshot.queryParamMap.get('run') !== runId
    )
      return;
    const directory =
      resumable.generation?.runId === runId
        ? resumable.generation.analysisDirectory
        : null;
    const slug = directory?.split(/[\\/]/).filter(Boolean).at(-1);
    if (slug) await this.loadSaved(slug);
    else this.state.setError('Choose a completed analysis first.');
  }

  private async loadSaved(slug: string): Promise<void> {
    const root = this.workspace.config().workspaceRoot;
    const routeIdentity = `${this.route.snapshot.queryParamMap.get('analysis') ?? ''}:${this.route.snapshot.queryParamMap.get('run') ?? ''}`;
    const result = await this.analysis.useAnalysis(slug);
    if (
      result !== 'loaded' &&
      result !== 'superseded' &&
      !this.destroyRef.destroyed &&
      root === this.workspace.config().workspaceRoot &&
      routeIdentity ===
        `${this.route.snapshot.queryParamMap.get('analysis') ?? ''}:${this.route.snapshot.queryParamMap.get('run') ?? ''}`
    )
      this.state.setError(
        'That analysis could not be loaded. Choose a completed analysis.',
      );
  }

  private findReview(runId: string) {
    const records = this.setupRuns.runsFor(
      this.workspace.config().workspaceRoot,
    );
    const routeId = this.route.snapshot.queryParamMap.get('tab');
    const reviews = records.filter(
      (record) =>
        record.workflow === 'skill-review' && record.analysisRunId === runId,
    );
    return reviews.find((record) => record.id === routeId) ?? reviews[0];
  }

  private async enterReview(runId: string, version: number): Promise<void> {
    const existing = this.findReview(runId);
    const running = existing?.status === 'running';
    this.state.setLoading(true);
    try {
      const attached = running ? this.attachReview(runId) : null;
      if (running && !attached) return;
      const review = attached
        ? await this.setupRuns.reviewSkills(attached.id)
        : (
            await this.wizardRpc.getSkillReview(
              runId,
              this.workspace.config().workspaceRoot ?? undefined,
            )
          ).review;
      if (version !== this.version || this.destroyRef.destroyed) return;
      if (!review) {
        if (
          existing &&
          ['failed', 'cancelled', 'interrupted'].includes(existing.status)
        ) {
          this.applyLoadFailure(
            existing.error ?? 'Could not load skill recommendations.',
          );
          return;
        }
        this.state.setLoading(false);
        await this.load(runId, version);
        return;
      }
      const record = this.attachReview(runId);
      if (!record) return;
      if (record.status !== 'completed' && record.status !== 'needs-input') {
        this.setupRuns.report(record.id, {
          status: 'needs-input',
          step: 'selecting',
          error: null,
        });
      }
      this.applyLoadedReview(review, record.id, { rerun: false, version });
    } catch (error: unknown) {
      // degradation-audit: reported - applyReviewFailure shows the load error or setup block in the current view.
      if (version !== this.version || this.destroyRef.destroyed) return;
      await this.applyReviewFailure(error, version, false);
    } finally {
      if (version === this.version && !this.destroyRef.destroyed)
        this.state.setLoading(false);
    }
  }

  private async applyReviewFailure(
    error: unknown,
    version: number,
    hasPriorResult: boolean,
  ): Promise<void> {
    const code =
      error instanceof Error && 'code' in error ? error.code : undefined;
    if (code === 'SETUP_MODEL_INVALID') {
      await this.resolveSetupBlockFromRpc(version, hasPriorResult);
      return;
    }
    const message =
      code === 'ANALYSIS_LOAD_FAILED'
        ? 'Could not read the saved analysis.'
        : 'Could not load skill recommendations.';
    this.applyLoadFailure(message);
  }

  private attachReview(runId: string) {
    const workspace = this.workspace.config().workspaceRoot;
    const records = this.setupRuns.runsFor(workspace);
    const otherReviews = records.filter(
      (record) =>
        record.workflow === 'skill-review' && record.analysisRunId !== runId,
    );
    if (otherReviews.some((record) => record.status === 'running')) {
      this.applyLoadFailure(
        'Another skill review is running. Wait for it to finish before opening this review.',
      );
      return null;
    }
    for (const otherReview of otherReviews.filter(
      (record) => record.status === 'needs-input',
    )) {
      this.setupRuns.report(otherReview.id, { status: 'interrupted' });
      this.setupRuns.markSeen(otherReview.id);
    }
    const parent = records.find(
      (record) =>
        record.workflow === 'analysis' &&
        (record.analysisRunId === runId || record.backendRunId === runId),
    );
    const record =
      this.findReview(runId) ??
      this.setupRuns.start('skill-review', workspace, {
        parentId: parent?.id,
        analysisRunId: runId,
      });
    if (!record || record.analysisRunId !== runId) {
      this.applyLoadFailure('Could not open the skill review. Try again.');
      return null;
    }
    if (this.reviewRecordId() !== record.id) {
      this.releaseReview();
      this.setupRuns.attach(record.id);
      this.reviewRecordId.set(record.id);
    }
    return record;
  }

  private releaseReview(): void {
    const id = this.reviewRecordId();
    if (!id) return;
    if (
      this.committedReview?.recordId !== id &&
      this.summary() &&
      !this.state.loading() &&
      !this.loadError()
    ) {
      this.saveSelection(id, this.draftSelectionKeys());
    }
    this.committedReview = null;
    this.setupRuns.release(id);
    this.reviewRecordId.set(null);
  }

  /**
   * Draft selection persisted during edits and navigation away. Keeps
   * unresolved search picks in the draft until explicitly continued or resolved.
   */
  private draftSelectionKeys(): readonly string[] {
    return this.state.selectedSelectionKeys();
  }

  private saveSelection(id: string, selection: readonly string[]): void {
    const saved = this.setupRuns.get(id)?.selection?.skillIds;
    if (
      saved?.length === selection.length &&
      saved.every((key, index) => key === selection[index])
    )
      return;
    this.setupRuns.setSelection(id, selection);
  }

  private applyLoadedReview(
    review: WizardRecommendAnalysisSkillsResult,
    recordId: string,
    options: {
      readonly rerun: boolean;
      readonly discardDirtyDraft?: boolean;
      readonly version: number;
    },
  ): void {
    this.committedReview = null;
    const savedSelection = options.rerun
      ? undefined
      : this.setupRuns.get(recordId)?.selection?.skillIds;
    const applyResult = this.state.applyRecommendationResult(review, {
      discardDirtyDraft: options.discardDirtyDraft,
      selection: savedSelection,
    });
    this.handleApplyRecommendationResult(
      applyResult,
      review,
      options.rerun,
      options.version,
    );
    if (
      applyResult.status === 'ok' &&
      !options.rerun &&
      this.state.unpooledSelectionKeys().length > 0
    ) {
      void this.resolveUnpooledSelections(recordId, options.version);
    }
  }

  private async resolveUnpooledSelections(
    recordId: string,
    version: number,
  ): Promise<void> {
    const unresolved = this.state.unpooledSelectionKeys();
    if (!unresolved.length) return;
    const queries = new Map<string, Set<string>>();
    for (const key of unresolved) {
      const cid = canonicalCandidateId(key);
      const parts = key.split('/').filter(Boolean);
      const raw =
        parts.length >= 3 ? parts.slice(2).join('/') : (parts.at(-1) ?? key);
      const query = raw.trim().length >= 2 ? raw.trim() : key.trim();
      if (query.length < 2) continue;
      const bucket = queries.get(query) ?? new Set<string>();
      bucket.add(cid);
      queries.set(query, bucket);
    }
    await Promise.all(
      [...queries.entries()].map(async ([query, targetSet]) => {
        if (
          version !== this.version ||
          this.destroyRef.destroyed ||
          this.reviewRecordId() !== recordId ||
          this.committedReview !== null
        ) {
          return;
        }
        try {
          const response = await this.rpc.call('wizard:search-skills', {
            query,
          });
          if (
            version !== this.version ||
            this.destroyRef.destroyed ||
            this.reviewRecordId() !== recordId ||
            this.committedReview !== null
          ) {
            return;
          }
          if (!response.isSuccess() || !Array.isArray(response.data?.skills)) {
            return;
          }
          const selected = this.state.selectedCandidateIds();
          const matched = response.data.skills.filter((skill) => {
            const cid = canonicalCandidateId(skill);
            return targetSet.has(cid) && selected.has(cid);
          });
          if (matched.length > 0) {
            this.state.mergeRetainedSearchResults(matched);
          }
        } catch {
          // degradation-audit: optional-capability - unresolved search picks stay in the draft, excluded from consent until validated.
        }
      }),
    );
  }

  private applySetupBlock(block: SetupBlockView): void {
    this.setupBlockState.set(block);
    this.state.setLoading(false);
    if (!this.summary()) {
      this.loadErrorState.set(false);
      this.backOnLoadErrorState.set(false);
      this.state.setError(null);
    }
  }

  private applyLoadFailure(message: string): void {
    this.setupBlockState.set(null);
    this.loadErrorState.set(true);
    this.backOnLoadErrorState.set(true);
    this.state.setError(message);
  }

  private async resolveSetupBlockFromRpc(
    version: number,
    hasPriorResult: boolean,
  ): Promise<void> {
    try {
      const setupResp = await this.rpc.call('wizard:get-setup-model', {});
      if (version !== this.version || this.destroyRef.destroyed) return;
      if (setupResp.isSuccess()) {
        const block = buildSetupBlock(setupResp.data.state, hasPriorResult);
        if (block) {
          this.applySetupBlock(block);
          return;
        }
      }
    } catch {
      // degradation-audit: reported - The fallback Setup block shows model guidance for the active request.
      if (version !== this.version || this.destroyRef.destroyed) return;
    }
    this.applySetupBlock(fallbackSetupBlock(hasPriorResult));
  }

  private buildBusyApplyReason(): string {
    return this.state.openDraft()?.busy
      ? 'New skill recommendations could not be applied while skill creation is in progress. Re-run after it finishes.'
      : 'New skill recommendations could not be applied while a skill draft preview is generating. Re-run after it finishes.';
  }

  private handleApplyRecommendationResult(
    applyResult: RecommendationApplyResult,
    data: WizardRecommendAnalysisSkillsResult,
    rerun: boolean,
    version: number,
  ): void {
    if (applyResult.status === 'ok') {
      this.committedReview = null;
      this.pendingDirtyActionState.set(null);
      this.recommendationBlockedReasonState.set(null);
      this.selectionResetState.set(rerun);
      this.summary.set(data);
      this.runPill.recordRun({
        analysisPair: this.state.analysisPair(),
        stages: data.judge.stages,
      });
      this.loadErrorState.set(false);
      this.backOnLoadErrorState.set(false);
      this.state.setStage('review');
      return;
    }
    if (applyResult.status === 'busy') {
      this.pendingDirtyActionState.set(null);
      this.recommendationBlockedReasonState.set(this.buildBusyApplyReason());
      return;
    }
    this.recommendationBlockedReasonState.set(null);
    const draft = this.state.openDraft();
    if (!draft?.dirty) return;
    this.pendingDirtyActionState.set({
      kind: 'apply',
      data,
      rerun,
      version,
      ...snapshotDraft(draft),
    });
  }

  private matchesDirtyDraft(confirmed: ConfirmedDirtyDraft): boolean {
    const draft = this.state.openDraft();
    return Boolean(
      draft?.dirty &&
      draft.revision === confirmed.draftRevision &&
      draft.name === confirmed.draftSnapshot.name &&
      draft.description === confirmed.draftSnapshot.description &&
      draft.body === confirmed.draftSnapshot.body,
    );
  }

  private async load(
    runId: string,
    version: number,
    rerun = false,
    confirmedDirtyDraft?: ConfirmedDirtyDraft,
  ): Promise<void> {
    const hasPriorResult = this.summary() !== null;
    this.state.setLoading(true);
    try {
      const setupResp = await this.rpc.call('wizard:get-setup-model', {});
      if (version !== this.version || this.destroyRef.destroyed) return;
      if (!setupResp.isSuccess()) {
        if (setupResp.errorCode === 'SETUP_MODEL_INVALID') {
          this.applySetupBlock(fallbackSetupBlock(hasPriorResult));
          return;
        }
        this.applyLoadFailure('Could not load skill recommendations.');
        return;
      }
      const block = buildSetupBlock(setupResp.data.state, hasPriorResult);
      if (block) {
        this.applySetupBlock(block);
        return;
      }

      if (this.state.consentOpen()) return;
      this.setupBlockState.set(null);
      this.loadErrorState.set(!hasPriorResult);
      this.backOnLoadErrorState.set(false);
      this.state.setPreviewing(false);
      this.state.setPreview([]);
      this.state.setError(null);
      const record = this.attachReview(runId);
      if (!record) return;
      let review: WizardRecommendAnalysisSkillsResult | null;
      try {
        review = await this.setupRuns.reviewSkills(record.id, { force: rerun });
      } catch (error: unknown) {
        // degradation-audit: reported - applyReviewFailure shows the recommendation error or setup block in the current view.
        if (version !== this.version || this.destroyRef.destroyed) return;
        await this.applyReviewFailure(error, version, hasPriorResult);
        return;
      }
      if (version !== this.version || this.destroyRef.destroyed) return;
      if (!review) {
        this.applyLoadFailure('Could not load skill recommendations.');
        return;
      }
      if (
        rerun &&
        hasPriorResult &&
        review.summarySource === 'none' &&
        review.warning
      ) {
        this.applyLoadFailure('Could not load skill recommendations.');
        return;
      }
      if (this.state.consentOpen()) return;
      const discardDirtyDraft = Boolean(
        confirmedDirtyDraft && this.matchesDirtyDraft(confirmedDirtyDraft),
      );
      this.applyLoadedReview(review, record.id, {
        rerun,
        discardDirtyDraft,
        version,
      });
    } catch {
      // degradation-audit: reported - applyLoadFailure shows a recommendation error in the current view.
      if (version === this.version && !this.destroyRef.destroyed) {
        this.applyLoadFailure('Could not load skill recommendations.');
      }
    } finally {
      if (version === this.version && !this.destroyRef.destroyed) {
        this.state.setLoading(false);
      }
    }
  }

  public runSetupRecovery(block: SetupBlockView): void {
    if (block.action === 'retry') {
      this.retry();
      return;
    }
    this.appState.requestSettingsTab({
      tab: 'providers',
      section: 'setup',
      ...((block.action === 'sign-in' || block.action === 'open-provider') &&
      block.provider
        ? { providerId: block.provider }
        : {}),
    });
    this.appState.setCurrentView('settings');
  }

  public dismissSelectionReset(): void {
    this.selectionResetState.set(false);
  }
  public dismissRecommendationBlockedReason(): void {
    this.recommendationBlockedReasonState.set(null);
  }
  public cancelDirtyDraftConfirm(): void {
    this.pendingDirtyActionState.set(null);
  }
  public confirmDirtyDraftAction(): void {
    const pending = this.pendingDirtyActionState();
    if (!pending || this.selectionBusy() || this.leaving()) return;
    if (pending.kind === 'rerun') {
      if (this.draftBusy()) {
        this.pendingDirtyActionState.set(null);
        return;
      }
      const runId = this.loadedRunId() || null;
      if (
        !runId ||
        runId !== pending.runId ||
        !this.canRetry() ||
        this.leaving()
      ) {
        this.pendingDirtyActionState.set(null);
        return;
      }
      this.startRerun(runId, {
        draftRevision: pending.draftRevision,
        draftSnapshot: pending.draftSnapshot,
      });
      return;
    }
    if (
      pending.version !== this.version ||
      this.destroyRef.destroyed ||
      !this.matchesDirtyDraft(pending)
    ) {
      this.pendingDirtyActionState.set(null);
      return;
    }
    if (this.draftBusy()) {
      this.pendingDirtyActionState.set(null);
      this.recommendationBlockedReasonState.set(this.buildBusyApplyReason());
      return;
    }
    const applyResult = this.state.applyRecommendationResult(pending.data, {
      discardDirtyDraft: true,
    });
    this.handleApplyRecommendationResult(
      applyResult,
      pending.data,
      pending.rerun,
      pending.version,
    );
  }
  public toggleSelection(key: string): void {
    this.state.toggle(key);
    this.dismissSelectionReset();
  }

  private startRerun(
    runId: string,
    confirmedDirtyDraft?: ConfirmedDirtyDraft,
  ): void {
    this.committedReview = null;
    this.pendingDirtyActionState.set(null);
    this.recommendationBlockedReasonState.set(null);
    this.searchVersion++;
    this.state.setSearching(false);
    this.state.setSearchError(null);
    this.ngZone.run(() => {
      void this.load(
        runId,
        ++this.version,
        this.summary() !== null,
        confirmedDirtyDraft,
      );
    });
  }

  public retry(): void {
    const runId = this.loadedRunId();
    if (!runId || !this.canRetry() || this.leaving()) return;
    if (this.draftBusy() || this.selectionBusy()) return;
    const openDraft = this.state.openDraft();
    if (openDraft?.dirty) {
      this.recommendationBlockedReasonState.set(null);
      this.pendingDirtyActionState.set({
        kind: 'rerun',
        runId,
        ...snapshotDraft(openDraft),
      });
      return;
    }
    this.startRerun(runId);
  }

  public clearSearch(): void {
    this.searchVersion++;
    this.state.setSearchQuery('');
    this.state.setSearchResults([]);
    this.state.setSearching(false);
    this.state.setSearchError(null);
  }
  public async search(query: string): Promise<void> {
    const version = this.version;
    const searchVersion = ++this.searchVersion;
    this.state.setSearchResults([]);
    this.state.setSearching(true);
    this.state.setSearchError(null);
    try {
      const response = await this.rpc.call('wizard:search-skills', { query });
      if (version !== this.version || searchVersion !== this.searchVersion)
        return;
      if (!response.isSuccess()) throw new Error('Search failed');
      this.state.setSearchResults(response.data.skills);
    } catch {
      if (version === this.version && searchVersion === this.searchVersion)
        this.state.setSearchError('Skill search failed. Try again.');
    } finally {
      if (version === this.version && searchVersion === this.searchVersion)
        this.state.setSearching(false);
    }
  }

  public async searchForItem(request: {
    readonly itemId: string;
    readonly query: string;
  }): Promise<void> {
    const query = request.query.trim();
    if (!query) return;
    const version = this.version;
    const searchVersion = ++this.searchVersion;
    this.state.setSearching(true);
    this.state.setSearchError(null);
    try {
      const response = await this.rpc.call('wizard:search-skills', { query });
      if (version !== this.version || searchVersion !== this.searchVersion)
        return;
      if (!response.isSuccess()) throw new Error('Search failed');
      this.state.setItemSearchResults(request.itemId, response.data.skills);
    } catch {
      if (version === this.version && searchVersion === this.searchVersion)
        this.state.setSearchError('Skill search failed. Try again.');
    } finally {
      if (version === this.version && searchVersion === this.searchVersion)
        this.state.setSearching(false);
    }
  }

  public async generateDraftPreview(
    action: SkillDraftPreviewAction,
  ): Promise<void> {
    if (this.state.consentOpen()) return;
    const version = this.version;
    const req = {
      revision: action.revision,
      previewRequestSeq: action.previewRequestSeq,
    };
    const fallback =
      'Could not generate a skill draft. You can write it manually below.';
    try {
      const response = await this.rpc.call(
        'wizard:generate-skill-draft',
        action.params,
        { timeout: 60_000 },
      );
      if (version !== this.version || this.destroyRef.destroyed) return;
      if (!response.isSuccess()) {
        this.state.applyDraftPreviewError(req, fallback);
        return;
      }
      this.state.applyDraftPreviewResult(req, response.data);
    } catch {
      if (version === this.version && !this.destroyRef.destroyed) {
        this.state.applyDraftPreviewError(req, fallback);
      }
    }
  }

  public async createDraft(action: SkillDraftCreateAction): Promise<void> {
    if (this.state.consentOpen()) return;
    const fallback = 'Could not create this skill. Your draft is still here.';
    try {
      const response = await this.rpc.call('harness:create-skill', {
        name: action.submitted.name,
        description: action.submitted.description,
        content: action.submitted.body,
      });
      if (this.destroyRef.destroyed) return;
      if (!response.isSuccess()) {
        this.state.failCreateDraft(action.revision, fallback);
        return;
      }
      this.state.completeCreateDraft(action.revision, response.data.skillPath);
    } catch {
      if (!this.destroyRef.destroyed) {
        this.state.failCreateDraft(action.revision, fallback);
      }
    }
  }

  public async preview(): Promise<void> {
    if (this.skillsInstalled()) {
      await this.continueToGuidance();
      return;
    }
    if (this.selectionBusy() || this.leaving() || this.state.draftOpen())
      return;
    const selected = new Set(this.state.pooledSelectionKeys());
    if (this.loadError() || !selected.size) {
      await this.skipSkills();
      return;
    }
    const version = this.version;
    this.loadErrorState.set(false);
    this.state.setPreviewing(true);
    this.state.setError(null);
    try {
      const response = await this.rpc.call(
        'wizard:preview-skills-for-consent',
        { skills: [...selected] },
        { timeout: skillPreviewRpcTimeoutMs(selected.size) },
      );
      if (version !== this.version) return;
      const previews = response.isSuccess() ? response.data.skills : null;
      const distinctNames = previews
        ? new Set(previews.map((item) => item.skillName))
        : null;
      if (
        !previews ||
        !distinctNames ||
        previews.length !== selected.size ||
        distinctNames.size !== selected.size ||
        previews.some(
          (item) => !selected.has(item.skillName) || !item.contentHash,
        )
      )
        throw new Error('Preview incomplete');
      this.state.openConsent(previews);
    } catch {
      if (version === this.version)
        this.state.setError('Could not preview skills. Try again.');
    } finally {
      if (version === this.version) this.state.setPreviewing(false);
    }
  }

  public async install(): Promise<void> {
    if (this.skillsInstalled()) return;
    const workspacePath = this.workspace.config().workspaceRoot;
    const installWorkspace = normalizeSetupWorkspacePath(workspacePath);
    const previews = this.state.preview();
    if (
      !workspacePath ||
      !installWorkspace ||
      this.state.loading() ||
      this.state.stage() !== 'consent' ||
      !previews.length ||
      previews.some(
        (item) =>
          item.hasScripts && !this.state.approvedIds().has(item.skillName),
      )
    )
      return;
    const version = this.version;
    const isCurrent = (): boolean =>
      version === this.version &&
      installWorkspace ===
        normalizeSetupWorkspacePath(this.workspace.config().workspaceRoot);
    const submittedSkills = previews.map((item) => item.skillName);
    const installRunId = crypto.randomUUID();
    this.installRunId = installRunId;
    this.state.setStage('installing');
    const consentDate = new Date().toISOString();
    try {
      const response = await this.rpc.call(
        'wizard:install-skills-with-consent',
        {
          workspacePath,
          installRunId,
          skills: submittedSkills,
          consentRecords: previews
            .filter((item) => item.hasScripts)
            .map((item) => ({
              skillName: item.skillName,
              contentHash: item.contentHash,
              consentDate,
            })),
        },
        { timeout: skillInstallRpcTimeoutMs(previews.length) },
      );
      if (this.installRunId === installRunId) this.installRunId = null;
      if (!isCurrent()) return;
      if (
        !response.isSuccess() ||
        normalizeSetupWorkspacePath(response.data.workspacePath) !==
          installWorkspace
      ) {
        throw new Error('Install failed');
      }
      const installed = response.data.installed;
      if (!Array.isArray(installed))
        throw new Error('Invalid install response');
      this.state.setInstalled(installed);
      if (!response.data.success || response.data.cancelled) {
        const { cancelled, failedSkill, reason } = response.data;
        this.state.setError(
          [
            cancelled
              ? 'Skill installation was cancelled.'
              : 'Skill setup could not finish.',
            installed.length > 0
              ? `Installed skills: ${installed.join(', ')}.`
              : null,
            failedSkill,
            reason,
          ]
            .filter(Boolean)
            .join(' '),
        );
        this.closeConsent();
        return;
      }
      this.committedReview = {
        recordId: this.reviewRecordId(),
        skillIds: submittedSkills,
      };
      this.skillsInstalledState.set(true);
      await this.continueToGuidance();
    } catch {
      if (isCurrent()) {
        this.state.setError('Could not install skills. Try again.');
        this.closeConsent();
      }
    } finally {
      if (this.installRunId === installRunId) this.installRunId = null;
    }
  }

  private cancelActiveInstall(): void {
    const installRunId = this.installRunId;
    if (!installRunId) return;
    this.installRunId = null;
    void this.rpc
      .call('wizard:cancel-skill-install', { installRunId })
      .catch(() => {
        // degradation-audit: optional-capability - a workspace-pinned install cannot affect the next view.
      });
  }

  public closeConsent(): void {
    if (this.state.stage() === 'consent') this.state.closeConsent();
    else if (this.state.stage() === 'installing') this.state.setStage('review');
    afterNextRender(
      () => {
        if (!this.destroyRef.destroyed)
          this.host.nativeElement
            .querySelector<HTMLElement>(
              '[data-testid="skill-install-primary"], [data-testid="guidance-continue"]',
            )
            ?.focus();
      },
      { injector: this.injector },
    );
  }

  private guidanceIdentity(): string {
    return `${this.identity}:${this.route.snapshot.queryParamMap.get('analysis') ?? ''}:${this.route.snapshot.queryParamMap.get('run') ?? ''}`;
  }

  public skipSkills(): Promise<void> {
    return this.continueToGuidance([]);
  }

  public async continueToGuidance(snapshot?: readonly string[]): Promise<void> {
    if (this.leaving()) return;
    this.leavingState.set(true);
    const identity = this.guidanceIdentity();
    let previousRecord: {
      readonly id: string;
      readonly status: SetupRunRecord['status'];
      readonly step: SetupRunRecord['step'];
      readonly error: string | null;
      readonly selection: readonly string[] | undefined;
    } | null = null;
    try {
      const runId = this.loadedRunId() || null;
      const parent = runId ? this.attachReview(runId) : null;
      if (runId && !parent) return;
      const workspace = this.workspace.config().workspaceRoot;
      if (!workspace) throw new Error('Workspace unavailable');
      const activeGuidance = this.setupRuns
        .runsFor(workspace)
        .find(
          (record) =>
            record.workflow === 'project-guidance' &&
            !isTerminalSetupRunStatus(record.status),
        );
      const parentId = parent?.id ?? null;
      const selection =
        snapshot !== undefined
          ? snapshot
          : this.skillsInstalled() &&
              this.committedReview &&
              this.committedReview.recordId === parentId
            ? this.committedReview.skillIds
            : [];
      if (parent) {
        previousRecord = {
          id: parent.id,
          status: parent.status,
          step: parent.step,
          error: parent.error ?? null,
          selection: parent.selection?.skillIds
            ? [...parent.selection.skillIds]
            : undefined,
        };
      }
      this.committedReview = {
        recordId: parentId,
        skillIds: [...selection],
      };
      if (parent) {
        this.saveSelection(parent.id, selection);
        this.setupRuns.report(parent.id, {
          status: 'completed',
          step: 'selecting',
          error: null,
        });
      }
      const target = activeGuidance
        ? this.setupRuns.targetOf(activeGuidance)
        : {
            subPath: ['analyze', 'guidance'],
            queryParams: runId ? { analysis: runId } : {},
          };
      const navigated = await this.router.navigate(
        ['/onboarding', ...target.subPath],
        { queryParams: target.queryParams },
      );
      if (!navigated) throw new Error('Navigation cancelled');
    } catch {
      if (!this.destroyRef.destroyed && identity === this.guidanceIdentity()) {
        if (!this.skillsInstalled()) {
          this.committedReview = null;
          if (previousRecord && this.reviewRecordId() === previousRecord.id) {
            this.setupRuns.report(previousRecord.id, {
              status: previousRecord.status,
              step: previousRecord.step,
              error: previousRecord.error,
            });
            if (this.summary() && !this.state.loading() && !this.loadError()) {
              this.saveSelection(previousRecord.id, this.draftSelectionKeys());
            } else if (previousRecord.selection !== undefined) {
              this.saveSelection(previousRecord.id, previousRecord.selection);
            }
          }
        }
        this.state.setError(
          this.skillsInstalled()
            ? 'Skills are installed. Could not open the next step. Try again.'
            : 'Could not open Project guidance. Try again.',
        );
        this.closeConsent();
      }
    } finally {
      this.leavingState.set(false);
    }
  }
  public async back(): Promise<void> {
    const requested = this.route.snapshot.queryParamMap.get('analysis');
    const loaded = this.analysis.loaded();
    const loadedSlug =
      loaded?.manifest.runId === this.loadedRunId()
        ? loaded?.manifest.slug
        : undefined;
    const analysis = this.routedReview()
      ? (loadedSlug ?? requested)
      : (this.analysis.selected() ?? loadedSlug ?? requested);
    await this.router.navigate(
      ['/onboarding/analyze'],
      analysis ? { queryParams: { analysis } } : {},
    );
  }
}
