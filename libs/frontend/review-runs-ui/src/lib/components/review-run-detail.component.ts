import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnDestroy, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import type { ReviewFinding, ReviewRun } from '@ptah-extension/review-contracts';
import { PtahAlertComponent, PtahBadgeDirective, PtahButtonDirective, PtahSkeletonComponent } from '@ptah-extension/ui';
import { ReviewRunsStore } from '../review-runs.store';
import { ReviewFindingsPanelComponent } from '../findings/review-findings-panel.component';
import { ReviewConfirmDialogComponent } from './review-confirm-dialog.component';
import { ReviewRunHeaderComponent } from './detail/review-run-header.component';
import { ReviewFailureCalloutComponent } from './detail/review-failure-callout.component';
import { ReviewCauseSummaryComponent } from './detail/review-cause-summary.component';
import { ReviewStatusSyncComponent } from './detail/review-status-sync.component';
import { ReviewRunSummaryComponent } from './detail/review-run-summary.component';
import { ReviewStageCardComponent } from './detail/review-stage-card.component';
import { ReviewLensTableComponent } from './detail/review-lens-table.component';
import { lensCount, lensStages } from './detail/review-run-metrics';
import { usableListing } from './review-lanes/review-lane-options';

@Component({
  selector: 'ptah-review-run-detail',
  standalone: true,
  imports: [PtahAlertComponent, PtahBadgeDirective, PtahButtonDirective, PtahSkeletonComponent, ReviewFindingsPanelComponent,
    ReviewConfirmDialogComponent, ReviewRunHeaderComponent, ReviewFailureCalloutComponent, ReviewCauseSummaryComponent,
    ReviewStatusSyncComponent, ReviewRunSummaryComponent, ReviewStageCardComponent, ReviewLensTableComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <aside role="region" aria-labelledby="review-detail-title" (keydown.escape)="onEscape($event)">
      <ptah-review-run-header [run]="run()" [rerunRunning]="store.rerunState() === 'running'"
        [rerunError]="store.rerunState() === 'error'" [hasToken]="store.hasToken()"
        [publicationPaused]="store.settings()?.globalPublicationPaused ?? false" (back)="closed.emit()" (rerun)="rerun($event)" />
      @switch (loadState()) {
        @case ('loading') {
          <div class="mt-4" role="status">
            <p>Loading run details...</p>
            <ptah-review-run-summary [run]="run()" [loading]="true" />
            <ptah-skeleton class="mt-4 block" />
          </div>
        }
        @case ('error') {
          <ptah-alert class="mt-4 block" tone="error" live="assertive">
            Run details are unavailable. <button type="button" ptahButton variant="ghost" (click)="retry.emit()">Retry</button>
          </ptah-alert>
        }
        @default {
          <ptah-review-failure-callout [run]="run()" />
          @if (retryNotice(); as notice) { <p class="mt-2 text-sm text-state-need">{{ notice }}</p> }
          <ptah-review-cause-summary [run]="run()" [liveLimits]="liveLimits()" />
          <ptah-review-status-sync [run]="run()" />
          <ptah-review-run-summary [run]="run()" />
          <section class="mt-5">
            <div class="flex items-center gap-2"><h3 class="text-ptah-section-title">Stages</h3>
              @if (pipelineStages().length) { <span ptahBadge appearance="soft" size="sm" data-testid="review-detail-stages-count"><span class="ptah-badge-text">{{ pipelineStages().length }}</span></span> }
            </div>
            @if (pipelineStages().length) {
              <ol class="mt-2 grid grid-cols-[repeat(auto-fit,minmax(min(17rem,100%),1fr))] gap-2" data-testid="review-detail-stages">
                @for (stage of pipelineStages(); track $index) { <li class="min-w-0"><ptah-review-stage-card [stage]="stage" /></li> }
              </ol>
            } @else { <p class="text-sm text-base-content-muted">Stage history unavailable.</p> }
          </section>
          <section class="mt-5">
            <div class="flex flex-wrap items-center gap-2"><h3 class="text-ptah-section-title">Lenses</h3>
              @if (lenses().length) { <span ptahBadge appearance="soft" size="sm" data-testid="review-detail-lenses-count"><span class="ptah-badge-text">{{ lenses().length }}</span></span> }
              @if (sameFamilyVerification()) { <span ptahBadge tone="warn"><span class="ptah-badge-text">Weaker evidence · same-family verification</span></span> }
            </div>
            @if (lenses().length) {
              <ptah-review-lens-table class="mt-2" [run]="run()" [findings]="findingsState() === 'ready' ? findings() : null" data-testid="review-detail-lenses" />
            } @else { <p class="text-sm text-base-content-muted">Lens records unavailable.</p> }
          </section>
          <section class="mt-6"><h3 class="text-ptah-section-title">Findings</h3>
            @if (findingsState() === 'loading') { <p class="mt-1 text-sm text-base-content-muted" role="status">Loading findings…</p> }
            @else if (findingsState() === 'error') { <p class="mt-1 text-sm text-base-content-muted" role="alert">Findings are unavailable. <button type="button" ptahButton variant="ghost" (click)="retryFindings.emit()">Retry</button></p> }
            @else { <ptah-review-findings-panel [findings]="findings()" [partialCoverage]="partialCoverage()" /> }
          </section>
          <section class="mt-6"><h3 class="text-ptah-section-title">Walkthrough preview</h3><p class="text-sm text-base-content-muted">Walkthrough preview unavailable.</p></section>
          <section class="mt-6"><h3 class="text-ptah-section-title">Artifacts</h3><p class="text-sm text-base-content-muted">Artifact list unavailable.</p></section>
        }
      }
    </aside>
    @if (confirmLive()) {
      <ptah-review-confirm-dialog dialogId="review-live-rerun-confirm" title="Start live rerun?"
        description="This rerun can publish a new COMMENT review and verified inline comments on the current PR head. CodeRabbit remains enabled."
        confirmLabel="Start live rerun" [requirePermissions]="true" (cancelled)="confirmLive.set(false)" (confirmed)="startLiveRerun()" />
    }
  `,
})
export class ReviewRunDetailComponent implements AfterViewInit, OnDestroy {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private returnFocus: HTMLElement | null = null;
  protected readonly store = inject(ReviewRunsStore);
  protected readonly confirmLive = signal(false);
  public readonly run = input.required<ReviewRun>();
  public readonly findings = input<readonly ReviewFinding[]>([]);
  public readonly findingsState = input<'loading' | 'ready' | 'error'>('ready');
  public readonly loadState = input<'loading' | 'ready' | 'error'>('ready');
  public readonly closed = output<void>();
  public readonly retry = output<void>();
  public readonly retryFindings = output<void>();
  /** Current lane limit states from the lane listing (DS6 / F3); null until it is read or after a failed read. */
  protected readonly liveLimits = computed(() => {
    const listing = usableListing(this.store.laneListing(), this.store.laneListState());
    return listing ? new Map(listing.lanes.map(lane => [lane.id, lane.limitState] as const)) : null;
  });
  /** The attempt id while the open run has a usage-limit stop; a primitive so a refresh of the same run does not re-read lanes. */
  private readonly usageLimitAttempt = computed(() => {
    const run = this.run();
    return run.stages.some(stage => stage.stop?.cause === 'usage-limit') ? run.attemptId : null;
  });
  protected readonly lenses = computed(() => lensStages(this.run()));
  protected readonly pipelineStages = computed(() => this.run().stages.filter(stage => !(stage.name === 'lenses' && stage.scope)));
  protected readonly sameFamilyVerification = computed(() => this.findings().some(finding => finding.verification === 'same-family-weaker'));
  protected readonly partialCoverage = computed(() => {
    const run = this.run();
    if (run.status !== 'partial') return null;
    if (!this.lenses().length && run.stages.length < 16) return { completed: 0, total: 0 };
    return lensCount(run);
  });
  protected readonly retryNotice = computed(() => {
    const { failure, headRetry } = this.run();
    if (failure || !headRetry) return null;
    if (headRetry.automaticRetriesStopped) return 'Automatic retries stopped';
    if (!headRetry.nextEligibleAt) return null;
    return 'Retry after ' + new Date(headRetry.nextEligibleAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  });

  constructor() {
    // Read the live lane limits once per opened run that stopped on a usage limit.
    effect(() => {
      if (this.usageLimitAttempt() === null) return;
      untracked(() => { if (this.store.laneListState() !== 'loading') void this.store.loadLanes(); });
    });
  }

  public ngAfterViewInit(): void {
    const doc = this.element.nativeElement.ownerDocument;
    this.returnFocus = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    // Wait for the inbox to show the detail pane before focusing its title.
    if (doc.defaultView?.matchMedia?.('(max-width: 767.98px), (max-height: 499.98px) and (max-width: 1023.98px)').matches) {
      queueMicrotask(() => this.element.nativeElement.querySelector<HTMLElement>('#review-detail-title')?.focus());
    }
  }

  public ngOnDestroy(): void {
    const target = this.returnFocus;
    // The inbox shows the list pane again after this hook.
    queueMicrotask(() => target?.focus());
  }

  protected onEscape(event: Event): void {
    event.preventDefault();
    this.closed.emit();
  }

  protected rerun(dry: boolean): void {
    if (dry) void this.store.rerun(this.run().attemptId, true);
    else this.confirmLive.set(true);
  }

  protected startLiveRerun(): void {
    this.confirmLive.set(false);
    void this.store.rerun(this.run().attemptId, false);
  }
}
