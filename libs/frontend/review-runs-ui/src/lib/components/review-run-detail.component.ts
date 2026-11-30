import { ChangeDetectionStrategy, Component, ElementRef, AfterViewInit, OnDestroy, input, output, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import type { ReviewFinding, ReviewRun, ReviewUsageTotal, StageRecord } from '@ptah-extension/review-contracts';
import { ReviewRunsStore } from '../review-runs.store';
import { ReviewConfirmDialogComponent } from './review-confirm-dialog.component';
import { ReviewFindingsPanelComponent } from '../findings/review-findings-panel.component';
import { RUN_STATUS_INK, reviewStatusLabel } from './review-runs-list.component';
import { PtahBadgeDirective, PtahButtonDirective, PtahMeterComponent } from '@ptah-extension/ui';
import { fallbackNotes, laneLine, type StageLaneLine } from './review-stage-lane';
import { costDisplay, tokensDisplay, type UsageFigure } from './review-usage-format';

/** The run contract and the query return 16 stage records at most. */
const STAGE_LIMIT = 16;

@Component({
  selector: 'ptah-review-run-detail', standalone: true, imports: [NgTemplateOutlet, ReviewFindingsPanelComponent, ReviewConfirmDialogComponent, PtahButtonDirective, PtahBadgeDirective, PtahMeterComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <!-- A usage figure: an unknown or partial value hides its symbol from screen readers and reads its sentence instead. -->
    <ng-template #usageFigure let-figure><span [attr.title]="figure.partial ? figure.srText : null"><span [attr.aria-hidden]="figure.text === figure.srText ? null : 'true'">{{ figure.text }}</span>@if (figure.text !== figure.srText) {<span class="sr-only">{{ figure.srText }}</span>}</span></ng-template>
    <div>
      <aside role="region" aria-labelledby="review-detail-title" (keydown)="onKeydown($event)">
        <header class="flex items-start justify-between gap-4"><div class="min-w-0">
          <button type="button" ptahButton variant="ghost" class="mb-2 min-[768px]:hidden" aria-label="Close run details" (click)="closed.emit()">All runs</button>
          <h2 id="review-detail-title" class="truncate text-xl font-semibold" tabindex="-1"><span class="sr-only">PR </span>#{{ run().prNumber }} {{ run().prTitle || 'review' }}</h2>
          <p class="text-sm text-base-content-muted" [title]="'Attempt ' + run().attemptId">{{ run().repo.owner }}/{{ run().repo.name }} · <span class="font-mono">{{ run().headSha.slice(0, 10) }}</span> · {{ run().trigger === 'poll' ? 'Poll' : 'Manual' }}</p>
        </div>
          <span ptahBadge appearance="outline" size="xs" class="shrink-0" data-testid="review-detail-state"><span class="inline-flex min-w-0 items-center gap-1.5" [class]="ink(run().status)"><span class="h-2 w-2 shrink-0 rounded-full bg-current" aria-hidden="true"></span><span class="ptah-badge-text">{{ label(run().status) }}</span></span></span>
        </header>
        <div class="mt-3 flex flex-wrap gap-2" data-testid="review-detail-rerun">
          <button type="button" ptahButton variant="primary" title="A dry run creates a local preview. CodeRabbit stays enabled." [disabled]="store.rerunState() === 'running'" (click)="store.rerun(run().attemptId, true)">Rerun dry run</button>
          <button type="button" ptahButton variant="ghost" title="A live rerun can publish comments. CodeRabbit stays enabled." [disabled]="store.rerunState() === 'running' || !store.hasToken() || store.settings()?.globalPublicationPaused" (click)="confirmLive.set(true)">Rerun live</button>
        </div>
        @if (store.rerunState() === 'error') { <p role="alert" class="mt-2 text-sm text-error">Rerun could not be started.</p> }
        @if (run().failure; as failure) {
          <p class="alert alert-error mt-4 text-sm" role="alert">Failed in {{ failure.stage }}: {{ failure.message }} ({{ failure.code }})</p>
        }
        @if (run().headRetry?.automaticRetriesStopped) { <p class="mt-2 text-sm text-warning">Automatic retries stopped</p> }
        @else if (run().headRetry?.nextEligibleAt; as retryAt) { <p class="mt-2 text-sm text-warning">Retry after {{ retryTime(retryAt) }}</p> }
        @if (loadState() === 'loading') { <p class="mt-5" role="status">Loading run details…</p> }
        @else if (loadState() === 'error') { <div class="alert alert-error mt-5" role="alert">Run details are unavailable. <button type="button" ptahButton variant="ghost" (click)="retry.emit()">Retry</button></div> }
        @else {
          <section class="surface-2 mt-4 rounded-box p-4" aria-label="Coverage" data-testid="review-detail-coverage">
            <div class="flex items-center justify-between gap-2 text-sm"><span class="font-semibold">Coverage</span>
              @if (lensCount(); as count) { <span data-testid="review-detail-lens-count">{{ count.completed }} of {{ count.total }} lenses completed</span> }
              @else { <span class="text-base-content-muted" data-testid="review-detail-lens-count-unavailable">Lens count unavailable</span> }
            </div>
            @if (lensCount(); as count) { <ptah-meter class="mt-2 block w-full" [value]="count.completed" [max]="count.total" label="Completed lenses" size="xs" tone="primary" [hideLabel]="true" [showValue]="false" barRole="progressbar" aria-label="Completed lenses" /> }
            <p class="mt-2 text-xs text-base-content-muted" data-testid="review-detail-usage">Usage: @if (run().usage; as usage) {<ng-container *ngTemplateOutlet="usageFigure; context: { $implicit: tokens(usage) }" />&ngsp;<span class="whitespace-nowrap">·&nbsp;<ng-container *ngTemplateOutlet="usageFigure; context: { $implicit: cost(usage) }" /></span>} @else {<span aria-hidden="true">—</span><span class="sr-only">unknown</span>}</p>
            @if (run().status === 'partial') { <p class="mt-2 text-sm text-state-need">Coverage limited. Unchecked paths are not claimed clean.</p> }
            @if (run().coverage.length) { <h3 class="mt-3 text-xs font-semibold">Coverage notes</h3>
              <ul class="mt-1 flex flex-wrap gap-x-3 gap-y-1" data-testid="review-detail-coverage-notes">@for (note of run().coverage; track $index) { <li class="break-all font-mono text-xs text-base-content-muted">{{ note }}</li> }</ul> }
          </section>
          <section class="mt-5"><h3 class="font-semibold">Stages</h3>
            @if (pipelineStages().length === 0) { <p class="text-sm text-base-content-muted">Stage history unavailable.</p> }
            @else { <ol class="mt-2 grid grid-cols-1 gap-2 min-[768px]:grid-cols-2 min-[1400px]:grid-cols-4" data-testid="review-detail-stages">
              @for (stage of pipelineStages(); track stage.name + ':' + (stage.scope ?? '')) { <li class="surface-2 rounded-box px-3 py-2">
                <p class="flex items-center gap-1.5 truncate text-sm" [class]="ink(stage.status)"><span class="h-2 w-2 shrink-0 rounded-full bg-current" aria-hidden="true"></span>{{ stageLabel(stage) }}</p>
                <p class="text-xs text-base-content-muted">{{ label(stage.status) }}{{ stage.durationMs === null ? '' : ' · ' + seconds(stage.durationMs) }}</p>
                @if (stage.usage; as usage) { <p class="text-xs text-base-content-muted" data-testid="review-stage-usage"><ng-container *ngTemplateOutlet="usageFigure; context: { $implicit: tokens(usage) }" />&ngsp;<span class="whitespace-nowrap">·&nbsp;<ng-container *ngTemplateOutlet="usageFigure; context: { $implicit: cost(usage) }" /></span>@if (usage.runs > 1) {&ngsp;<span class="whitespace-nowrap">·&nbsp;{{ usage.runs }} runs</span>}</p> }
                @if (stageLane(stage, stage.name === 'triage' || stage.name === 'verification'); as line) {
                  <p class="truncate text-xs text-base-content-muted" data-testid="review-stage-lane"><span class="font-mono">{{ line.lane }}</span> · @if (line.model) {<span class="font-mono">{{ line.model }}</span>} @else {lane default}@if (line.family) { · family {{ line.family }}}</p>
                } @else if (stage.family) { <p class="text-xs text-base-content-muted" data-testid="review-stage-family">Family: {{ stage.family }}</p> }
                @for (note of stageFallbacks(stage); track $index) { <p class="mt-1 border-l-2 border-state-need pl-2 text-xs text-base-content" data-testid="review-stage-fallback">{{ note }}</p> }
                @if (stage.error) { <p class="text-xs" role="status">{{ stage.error }}</p> }
              </li> }
            </ol> }
          </section>
          <section class="mt-5"><h3 class="font-semibold">Lenses</h3>
            @if (lensStages().length) { <ul class="mt-2 grid grid-cols-1 gap-2 min-[1100px]:grid-cols-2" data-testid="review-detail-lenses">@for (lens of lensStages(); track lens.scope) { <li class="surface-2 rounded-box px-3 py-2">
              <p class="flex items-center gap-1.5 truncate text-sm font-semibold" [class]="ink(lens.status)"><span class="h-2 w-2 shrink-0 rounded-full bg-current" aria-hidden="true"></span>{{ lens.scope }}</p>
              <p class="text-xs text-base-content-muted">{{ label(lens.status) }}{{ lens.durationMs === null ? '' : ' · ' + seconds(lens.durationMs) }}</p>
              @if (lens.usage; as usage) { <p class="text-xs text-base-content-muted" data-testid="review-stage-usage"><ng-container *ngTemplateOutlet="usageFigure; context: { $implicit: tokens(usage) }" />&ngsp;<span class="whitespace-nowrap">·&nbsp;<ng-container *ngTemplateOutlet="usageFigure; context: { $implicit: cost(usage) }" /></span>@if (usage.runs > 1) {&ngsp;<span class="whitespace-nowrap">·&nbsp;{{ usage.runs }} runs</span>}</p> }
              @if (stageLane(lens, false); as line) {
                <p class="truncate text-xs text-base-content-muted" data-testid="review-stage-lane"><span class="font-mono">{{ line.lane }}</span> · @if (line.model) {<span class="font-mono">{{ line.model }}</span>} @else {lane default}</p>
              }
              <p class="text-xs text-base-content-muted">Family: {{ lens.family ?? 'Unavailable' }} · Verifier family: {{ family('verification') ?? 'Unavailable' }}</p>
              @for (note of stageFallbacks(lens); track $index) { <p class="mt-1 border-l-2 border-state-need pl-2 text-xs text-base-content" data-testid="review-stage-fallback">{{ note }}</p> }
              @if (lens.error) { <p class="text-xs" role="status">{{ lens.error }}</p> }
            </li> }</ul> }
            @else { <p class="text-sm text-base-content-muted">Lens records unavailable.</p> }
            @if (sameFamilyVerification()) { <span ptahBadge tone="warn" class="mt-2"><span class="ptah-badge-text">Weaker evidence · same-family verification</span></span> }
          </section>
          <section class="mt-6">
          <h3 class="font-semibold">Findings</h3>
            @if (findingsState() === 'loading') { <p class="mt-1 text-sm text-base-content-muted" role="status">Loading findings…</p> }
            @else if (findingsState() === 'error') { <p class="mt-1 text-sm text-base-content-muted" role="alert">Findings are unavailable. <button type="button" ptahButton variant="ghost" (click)="retryFindings.emit()">Retry</button></p> }
            @else { <ptah-review-findings-panel [findings]="findings()" [partialCoverage]="partialCoverage()" /> }
          </section>
          <section class="mt-6"><h3 class="font-semibold">Walkthrough preview</h3><p class="text-sm text-base-content-muted">Walkthrough preview unavailable.</p></section>
          <section class="mt-6"><h3 class="font-semibold">Artifacts</h3><p class="text-sm text-base-content-muted">Artifact list unavailable.</p></section>
        }
      </aside>
      @if (confirmLive()) { <ptah-review-confirm-dialog dialogId="review-live-rerun-confirm" title="Start live rerun?" description="This rerun can publish a new COMMENT review and verified inline comments on the current PR head. CodeRabbit remains enabled." confirmLabel="Start live rerun" [requirePermissions]="true" (cancelled)="confirmLive.set(false)" (confirmed)="startLiveRerun()" /> }
    </div>
  `,
})
export class ReviewRunDetailComponent implements AfterViewInit, OnDestroy {
  retryTime(value: string): string { return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }); }
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private returnFocus: HTMLElement | null = null;
  readonly store = inject(ReviewRunsStore);
  readonly confirmLive = signal(false);
  readonly run = input.required<ReviewRun>();
  readonly findings = input<readonly ReviewFinding[]>([]);
  readonly findingsState = input<'loading' | 'ready' | 'error'>('ready');
  readonly loadState = input<'loading' | 'ready' | 'error'>('ready');
  readonly closed = output<void>();
  readonly retry = output<void>();
  readonly retryFindings = output<void>();
  ngAfterViewInit(): void { const doc = this.element.nativeElement.ownerDocument; this.returnFocus = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    // Below 768 px the inbox shows one pane, so the run row is hidden now: move focus into the detail.
    const view = doc.defaultView;
    // The inbox layout shows the detail pane after this hook, so the focus call waits for it.
    if (typeof view?.matchMedia === 'function' && view.matchMedia('(max-width: 767.98px)').matches) queueMicrotask(() => this.element.nativeElement.querySelector<HTMLElement>('#review-detail-title')?.focus());
  }
  // The inbox layout shows the list pane again after this hook: a hidden row cannot take focus.
  ngOnDestroy(): void { const target = this.returnFocus; queueMicrotask(() => target?.focus()); }
  ink(status: ReviewRun['status']): string { return RUN_STATUS_INK[status]; }
  label(status: ReviewRun['status']): string { return reviewStatusLabel(status); }
  seconds(ms: number): string { return Math.round(ms / 1000) + 's'; }
  /** One record for each lens that ran: the contract gives a lens as a `lenses` stage with the lens name in `scope`. */
  lensStages(): StageRecord[] { return this.run().stages.filter(stage => stage.name === 'lenses' && !!stage.scope); }
  /** The stages without the lens records, which have their own section. */
  pipelineStages(): StageRecord[] { return this.run().stages.filter(stage => !(stage.name === 'lenses' && !!stage.scope)); }
  /**
   * Completed lenses of the lenses that ran. `coverage` holds scope notes (diff, dependencies, checks), not lenses.
   * No count when there is no lens record, or when the stage list is at its limit and can be cut.
   */
  lensCount(): { completed: number; total: number } | null {
    const lenses = this.lensStages();
    if (lenses.length === 0 || this.run().stages.length >= STAGE_LIMIT) return null;
    return { completed: lenses.filter(lens => lens.status === 'succeeded').length, total: lenses.length };
  }
  /**
   * Lens coverage for the findings total of a partial run, so "0 findings" is not read as clean.
   * No lens stage at all means nothing was reviewed; a capped stage list leaves the count unknown.
   */
  partialCoverage(): { completed: number; total: number } | null {
    if (this.run().status !== 'partial') return null;
    if (this.lensStages().length === 0 && this.run().stages.length < STAGE_LIMIT) return { completed: 0, total: 0 };
    return this.lensCount();
  }
  /** Weaker evidence only when the verifier marked a loaded finding so (decisions.md D14), not from the stage families. */
  sameFamilyVerification(): boolean { return this.findings().some(finding => finding.verification === 'same-family-weaker'); }
  /** Lane and model for records written after lane pools; null on older and lane-less records. */
  stageLane(stage: StageRecord, withFamily: boolean): StageLaneLine | null { return laneLine(stage, withFamily); }
  stageFallbacks(stage: StageRecord): string[] { return fallbackNotes(stage); }
  /** Usage figures of a stage or the run; records without usage (older runs) show none or "—". */
  tokens(usage: ReviewUsageTotal): UsageFigure { return tokensDisplay(usage); }
  cost(usage: ReviewUsageTotal): UsageFigure { return costDisplay(usage); }
  startLiveRerun(): void { this.confirmLive.set(false); void this.store.rerun(this.run().attemptId, false); }
  stageLabel(stage: StageRecord): string {
    if (stage.name === 'lenses' && stage.scope) return stage.scope;
    if (stage.name === 'lens-attempt' && stage.scope) return `Earlier lens try (${stage.scope})`;
    return {
      discovery: 'Discovery', context: 'Context', checks: 'Checks', triage: 'Triage', lenses: 'Lenses',
      'lens-attempt': 'Earlier lens try', verification: 'Verification', identity: 'Identity', publication: 'Publication',
    }[stage.name];
  }
  family(name: StageRecord['name']): string | null { return this.run().stages.find(stage => stage.name === name)?.family ?? null; }
  onKeydown(event: Event): void {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.key === 'Escape') { event.preventDefault(); this.closed.emit(); }
  }
}
