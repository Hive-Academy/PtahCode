import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ReviewRun } from '@ptah-extension/review-contracts';
import { PtahAlertComponent, PtahStatusComponent } from '@ptah-extension/ui';
import { statusSyncPresentation, truncateReviewDetail } from './review-cause-presentation';

@Component({
  selector: 'ptah-review-status-sync', standalone: true, imports: [PtahAlertComponent, PtahStatusComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (view(); as vm) {
      <div class="mt-4" data-testid="review-status-sync">
        @if (vm.presentation.state === 'written') {
          <p>GitHub status: <ptah-status status="completed" appearance="inline" label="Written" /> {{ vm.description }} {{ vm.syncedState }}</p>
        } @else {
          <ptah-alert [tone]="vm.presentation.tone" [title]="vm.presentation.title" [compact]="vm.compact">
            <p>{{ vm.presentation.label }}</p>
            @if (vm.retryTime) { <p>Retry at {{ vm.retryTime }}</p> }
            @if (vm.error; as error) { <p [title]="error.title">{{ error.text }}</p> }
            @if (vm.stale) { <p>PR checks on GitHub may be out of date.</p> }
          </ptah-alert>
        }
      </div>
    }
  `,
})
export class ReviewStatusSyncComponent {
  readonly run = input.required<ReviewRun>();
  readonly view = computed(() => {
    const sync = this.run().statusSync; const presentation = statusSyncPresentation(sync);
    if (!sync || !presentation) return null;
    const state = presentation.state;
    const stale = state === 'retrying' || state === 'failed';
    return {
      presentation,
      description: sync.description,
      syncedState: sync.syncedState,
      compact: state === 'waiting' || state === 'superseded',
      stale,
      retryTime: (state === 'waiting' || state === 'retrying') && sync.retryAt ? new Date(sync.retryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : null,
      error: stale && sync.error ? truncateReviewDetail(sync.error) : null,
    };
  });
}
