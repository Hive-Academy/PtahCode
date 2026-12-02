import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ReviewRun } from '@ptah-extension/review-contracts';
import { PtahAlertComponent, PtahCountdownComponent } from '@ptah-extension/ui';
import { FAILURE_CODE_LABELS, FAILURE_STAGE_LABELS } from './review-failure-labels';

@Component({
  selector: 'ptah-review-failure-callout', standalone: true, imports: [PtahAlertComponent, PtahCountdownComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failure(); as item) {
      <ptah-alert class="mt-4 block" tone="error" [title]="item.title" [headingLevel]="3" live="assertive">
        <p>{{ item.label }}. {{ item.message }} <span class="font-mono">({{ item.code }})</span></p>
        @if (item.stopped) { <p>Automatic retries stopped</p> }
        @else if (item.retryAt) {
          <p>Retry after {{ item.retryTime }}@if (item.futureRetry) {&ngsp;(<ptah-countdown [deadline]="item.retryAt" format="compact" label="Time until retry" />)}</p>
        }
      </ptah-alert>
    }
  `,
})
export class ReviewFailureCalloutComponent {
  readonly run = input.required<ReviewRun>();
  readonly failure = computed(() => {
    const run = this.run(); const failure = run.failure;
    if (!failure) return null;
    const retryAt = run.headRetry?.nextEligibleAt ?? null;
    const now = Date.now();
    return {
      ...failure,
      title: `Failed in ${FAILURE_STAGE_LABELS[failure.stage]}`,
      label: FAILURE_CODE_LABELS[failure.code],
      stopped: run.headRetry?.automaticRetriesStopped,
      retryAt,
      retryTime: retryAt ? new Date(retryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : '',
      futureRetry: retryAt !== null && Date.parse(retryAt) > now,
    };
  });
}
