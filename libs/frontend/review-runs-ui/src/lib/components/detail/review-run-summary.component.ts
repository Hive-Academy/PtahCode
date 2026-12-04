import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ReviewRun } from '@ptah-extension/review-contracts';
import {
  PtahBadgeDirective, PtahDescriptionItemComponent, PtahDescriptionListComponent, PtahDisclosureComponent,
  PtahRelativeTimeComponent, PtahRingComponent, PtahStatComponent, PtahTimerComponent,
} from '@ptah-extension/ui';
import { CircleCheck, Info, LucideAngularModule } from 'lucide-angular';
import { costDisplay, tokensDisplay, USAGE_UNKNOWN, type UsageFigure } from '../review-usage-format';
import { attemptDuration, lensCount, lensOutcomeCounts } from './review-run-metrics';
import { ReviewRunChartsComponent } from './review-run-charts.component';

function tileFigure(figure: UsageFigure, running: boolean, unit?: string) {
  const value = figure.text === USAGE_UNKNOWN ? '' : figure.text.replace(/^≥\s+/, '');
  return {
    value: unit && value ? value.slice(0, -(unit.length + 1)) : value,
    unit, accessibleValue: figure.srText,
    accuracy: figure.partial ? 'lower-bound' as const : 'exact' as const,
    hint: figure.partial ? 'Some stages did not report all usage' : running && !value ? 'Counted as lanes finish' : undefined,
    detail: figure.partial ? figure.srText : undefined,
  };
}

@Component({
  selector: 'ptah-review-run-summary',
  standalone: true,
  imports: [LucideAngularModule, PtahBadgeDirective, PtahDescriptionItemComponent, PtahDescriptionListComponent, PtahDisclosureComponent,
    PtahRelativeTimeComponent, PtahRingComponent, PtahStatComponent, PtahTimerComponent, ReviewRunChartsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="mt-4 space-y-3" aria-label="Coverage" data-testid="review-detail-coverage">
      @if (!loading()) {
        <ptah-description-list density="compact" [divided]="false" ariaLabel="Attempt timing" class="block
          [&_dl]:grid [&_dl]:grid-cols-[repeat(auto-fit,minmax(min(14rem,100%),1fr))] [&_dl]:gap-x-3">
          @for (time of timing(); track time.label) {
            <div ptahDescriptionItem [term]="time.label">
              @if (time.value) {
                <ptah-relative-time [value]="time.value" />
              } @else {
                <span aria-hidden="true">—</span><span class="sr-only">unknown</span>
              }
            </div>
          }
        </ptah-description-list>
      }
      <div class="grid grid-cols-[repeat(auto-fit,minmax(min(9rem,100%),1fr))] gap-3">
        <ptah-stat appearance="surface" layout="tile" size="sm" [headingLevel]="3" valueWrap="break-words"
          label="Duration" value="" [loading]="loading()" [placeholder]="durationKnown() ? '' : run().startedAt ? '—' : 'Not started'"
          [accessibleValue]="durationKnown() ? undefined : run().startedAt ? 'Duration unknown' : 'Not started'"
          data-testid="review-tile-duration">
          <ng-container ptahStatMedia>
            @if (!loading() && durationKnown()) {
              <ptah-timer class="text-sm font-medium" [startedAt]="run().startedAt" [endedAt]="running() ? null : run().completedAt"
                format="compact" label="Duration" />
            }
          </ng-container>
        </ptah-stat>
        <div class="contents" data-testid="review-detail-usage">
          @for (tile of usageTiles(); track tile.label) {
            <ptah-stat appearance="surface" layout="tile" size="sm" [headingLevel]="3" valueWrap="break-words"
              [label]="tile.label" [value]="tile.value" [unit]="tile.unit" [accuracy]="tile.accuracy" placeholder="—"
              [hint]="tile.hint" [detail]="tile.detail" [accessibleValue]="tile.accessibleValue" [loading]="loading()"
              [attr.data-testid]="tile.testId" />
          }
        </div>
        <div class="contents" [attr.data-testid]="loading() ? null : count() ? 'review-detail-lens-count' : 'review-detail-lens-count-unavailable'">
          <ptah-stat appearance="surface" layout="tile" size="sm" [headingLevel]="3" valueWrap="break-words"
            label="Lens coverage" [value]="coverageText()" [accessibleValue]="count() ? undefined : 'Lens count unavailable'"
            placeholder="—" [loading]="loading()" data-testid="review-tile-coverage">
            <ng-container ptahStatMedia>
              @if (!loading() && count(); as count) {
                <ptah-ring [value]="count.completed" [max]="count.total" label="Completed lenses"
                  size="inline" [tone]="coverageTone()" [centerOnly]="true" [indeterminate]="running()" />
              }
            </ng-container>
          </ptah-stat>
        </div>
      </div>
      <ptah-review-run-charts [run]="run()" [loading]="loading()" />
      @if (!loading()) {
        @if (run().status === 'partial') {
          <p class="text-sm text-state-need">Coverage limited. Unchecked paths are not claimed clean.</p>
        }
        @if (run().coverage.length; as count) {
          <ptah-disclosure [label]="'Coverage notes (' + count + ')'" size="sm" [open]="count <= 4">
            <ul class="flex flex-wrap gap-x-3 gap-y-1" data-testid="review-detail-coverage-notes">
              @for (note of run().coverage; track $index) {
                <!-- The shared badge is one fixed-height nowrap line; a coverage note must wrap whole instead of ending in an ellipsis. -->
                <li class="min-w-0"><span ptahBadge appearance="soft" size="sm" class="!h-auto max-w-full !whitespace-normal py-0.5"><lucide-angular [img]="noteIcon(note)" class="size-3.5 shrink-0" aria-hidden="true" /><span class="ptah-badge-text !overflow-visible !whitespace-normal break-all font-mono">{{ note }}</span></span></li>
              }
            </ul>
          </ptah-disclosure>
        }
      }
    </section>
  `,
})
export class ReviewRunSummaryComponent {
  public readonly run = input.required<ReviewRun>();
  public readonly loading = input(false);
  protected noteIcon(note: string) { return /-complete$|:available$/.test(note) ? CircleCheck : Info; }
  protected readonly running = computed(() => this.run().status === 'running');
  protected readonly count = computed(() => lensCount(this.run()));
  protected readonly durationKnown = computed(() => attemptDuration(this.run(), Date.now()).kind !== 'unknown');
  protected readonly timing = computed(() => {
    const run = this.run();
    return [{ label: 'Queued', value: run.createdAt }, { label: 'Started', value: run.startedAt },
      { label: 'Completed', value: run.completedAt }, { label: 'Deadline', value: run.deadlineAt }];
  });
  protected readonly coverageText = computed(() => {
    const count = this.count();
    if (!count) return this.run().status === 'queued' ? '' : 'Lens count unavailable';
    if (this.running()) return `${count.total - lensOutcomeCounts(this.run()).inProgress} finished`;
    return `${count.completed} of ${count.total} lenses completed`;
  });
  protected readonly coverageTone = computed(() => this.run().status === 'failed' ? 'err' : this.run().status === 'partial' ? 'warn' : 'ok');
  protected readonly usageTiles = computed(() => {
    const usage = this.run().usage;
    return [
      { label: 'Tokens', testId: 'review-tile-tokens', ...tileFigure(tokensDisplay(usage), this.running(), 'tokens') },
      { label: 'Cost', testId: 'review-tile-cost', ...tileFigure(costDisplay(usage), this.running()) },
    ];
  });
}
