import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ReviewRun } from '@ptah-extension/review-contracts';
import { PtahDonutComponent, PtahMeterComponent, PtahSkeletonComponent, SurfaceCardComponent } from '@ptah-extension/ui';
import { lensDonutSegments, lensDurationRows, lensStages } from './review-run-metrics';
import type { LensOutcome } from './review-run-metrics';
import type { PtahMeterTone } from '@ptah-extension/ui';

const OUTCOME_COLOR: Record<LensOutcome, string> = {
  succeeded: 'var(--state-ink-done)', partial: 'var(--state-ink-need)',
  failed: 'var(--state-ink-err)', inProgress: 'var(--state-ink-idle)',
};

@Component({
  selector: 'ptah-review-run-charts',
  standalone: true,
  imports: [PtahDonutComponent, PtahMeterComponent, PtahSkeletonComponent, SurfaceCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (loading() || segments().length) {
      <div class="grid grid-cols-[repeat(auto-fit,minmax(min(20rem,100%),1fr))] gap-3">
        @if (loading()) {
          <ptah-skeleton shape="block" /><ptah-skeleton shape="block" />
        } @else {
          <ptah-surface-card ariaLabel="Lens outcomes" data-testid="review-chart-outcomes">
            <h3 class="mb-2 text-ptah-section-title">Lens outcomes</h3>
            <div class="flex flex-wrap items-center gap-3">
              <ptah-donut [segments]="segments()" label="Lens outcomes" centerCaption="lenses" />
              <ul class="space-y-1 text-sm">
                @for (segment of segments(); track segment.outcome) {
                  <li><span class="mr-1 inline-block size-2 rounded-full" [style.backgroundColor]="segment.color" aria-hidden="true"></span>{{ segment.label }} {{ segment.value }}</li>
                }
              </ul>
            </div>
          </ptah-surface-card>
          <ptah-surface-card ariaLabel="Lens duration" data-testid="review-chart-duration">
            <h3 class="mb-2 text-ptah-section-title">Lens duration</h3>
            @if (slowest(); as row) {
              <p class="sr-only">Slowest lens: {{ row.label }}, {{ row.valueText }}.</p>
            }
            <div role="group" aria-label="Lens duration in seconds" class="space-y-2">
              @for (row of rows(); track $index) {
                @if (row.durationMs !== null || row.running) {
                  <ptah-meter size="xs" [value]="row.durationMs ?? 0" [max]="row.max || 1" [label]="row.label"
                    [tone]="row.tone" [indeterminate]="row.durationMs === null" [valueText]="row.running && row.durationMs === null ? 'running' : row.valueText" />
                } @else {
                  <p class="text-xs">{{ row.label }} · unknown</p>
                }
              }
            </div>
          </ptah-surface-card>
        }
      </div>
    }
  `,
})
export class ReviewRunChartsComponent {
  public readonly run = input.required<ReviewRun>();
  public readonly loading = input(false);
  protected readonly segments = computed(() => lensDonutSegments(this.run()).map(segment => ({ ...segment, color: OUTCOME_COLOR[segment.outcome] })));
  protected readonly rows = computed(() => {
    const lenses = lensStages(this.run());
    return lensDurationRows(this.run()).map((row, index) => {
      const status = lenses[index].status;
      const tone: PtahMeterTone = status === 'succeeded' ? 'ok' : status === 'failed' ? 'err' : status === 'partial' || status === 'interrupted' ? 'warn' : 'neutral';
      return { ...row, tone };
    });
  });
  protected readonly slowest = computed(() => this.rows().find(row => row.durationMs !== null && row.durationMs === row.max));
}
