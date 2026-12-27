import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { REVIEW_TRIGGER_LABEL } from '../review-trigger-label';
import type { ReviewRun } from '@ptah-extension/review-contracts';
import { PtahButtonDirective, PtahStatusComponent } from '@ptah-extension/ui';
import type { PtahStatus } from '@ptah-extension/ui';
import { reviewStatusLabel } from '../review-runs-list.component';

const STATUS: Record<ReviewRun['status'], PtahStatus> = {
  queued: 'queued',
  running: 'running',
  succeeded: 'completed',
  partial: 'needs-review',
  failed: 'failed',
  superseded: 'warning',
  skipped: 'pending',
  interrupted: 'warning',
};

@Component({
  selector: 'ptah-review-run-header',
  standalone: true,
  imports: [PtahButtonDirective, PtahStatusComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header
      class="flex items-start justify-between gap-4 compact:flex-col compact:gap-2"
    >
      <div class="min-w-0 compact:w-full">
        <button
          type="button"
          ptahButton
          variant="ghost"
          class="mb-2 min-[768px]:hidden compact:!inline-flex"
          aria-label="Close run details"
          (click)="back.emit()"
        >
          Back to runs
        </button>
        <h2
          id="review-detail-title"
          class="truncate text-xl font-semibold compact:line-clamp-3 compact:whitespace-normal compact:[overflow-wrap:anywhere]"
          [attr.aria-label]="
            'PR #' + run().prNumber + ' ' + (run().prTitle || 'review')
          "
          tabindex="-1"
        >
          PR #{{ run().prNumber }} {{ run().prTitle || 'review' }}
        </h2>
        <p
          class="text-sm text-base-content-muted compact:[overflow-wrap:anywhere]"
          [title]="'Attempt ' + run().attemptId"
        >
          {{ run().repo.owner }}/{{ run().repo.name }} ·
          <span class="font-mono">{{ run().headSha.slice(0, 10) }}</span> ·
          {{ triggerLabel[run().trigger] }}
        </p>
      </div>
      <span data-testid="review-detail-state"
        ><ptah-status
          [status]="status()"
          [label]="label()"
          appearance="pill"
          size="sm"
      /></span>
    </header>
    <div class="mt-3 flex flex-wrap gap-2" data-testid="review-detail-rerun">
      <button
        type="button"
        ptahButton
        variant="primary"
        title="A dry run creates a local preview. CodeRabbit stays enabled."
        [disabled]="rerunRunning()"
        (click)="rerun.emit(true)"
      >
        Rerun dry run
      </button>
      <button
        type="button"
        ptahButton
        variant="ghost"
        title="A live rerun can publish comments. CodeRabbit stays enabled."
        [disabled]="rerunRunning() || !hasToken() || publicationPaused()"
        (click)="rerun.emit(false)"
      >
        Rerun live
      </button>
    </div>
    @if (rerunError()) {
      <p role="alert" class="mt-2 text-sm text-error">
        Rerun could not be started.
      </p>
    }
  `,
})
export class ReviewRunHeaderComponent {
  protected readonly triggerLabel = REVIEW_TRIGGER_LABEL;
  readonly run = input.required<ReviewRun>();
  readonly rerunRunning = input(false);
  readonly rerunError = input(false);
  readonly hasToken = input(false);
  readonly publicationPaused = input(false);
  readonly back = output<void>();
  readonly rerun = output<boolean>();
  readonly status = computed(() => STATUS[this.run().status]);
  readonly label = computed(() => reviewStatusLabel(this.run().status));
}
