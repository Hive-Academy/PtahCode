import { DecimalPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import type { ReembedProgressWire } from '@ptah-extension/shared';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { MemoryIndexStatusService } from './memory-index-status.service';

const stages = {
  preparing: 'Preparing the indexes.',
  downloading: 'Waiting for the model download.',
  hashing: 'Checking for duplicate content.',
  embedding: 'Updating the indexes.',
  retiring: 'Removing old indexes to free space.',
  waiting: 'Indexing is paused.',
  failed: 'Indexing failed.',
  ready: 'The indexes are ready.',
} satisfies Record<ReembedProgressWire['stage'], string>;

const reasons = {
  'low-disk': 'Free disk space to continue.',
  busy: 'Waiting for other tasks to finish.',
  'checkpoint-pressure': 'Waiting for the database to finish writing.',
  offline: 'Check the network connection.',
  unavailable: 'The indexing service is unavailable.',
  failed: 'Try again to resume indexing.',
} satisfies Record<NonNullable<ReembedProgressWire['reasonCode']>, string>;

@Component({
  selector: 'ptah-memory-index-progress',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DecimalPipe, PtahButtonDirective],
  providers: [MemoryIndexStatusService],
  template: `
    @if (state.status(); as status) {
      <section
        aria-label="Search indexes"
        class="mb-[var(--ptah-gap-controls)] flex flex-col gap-[var(--ptah-gap-controls)] text-sm text-base-content"
      >
        <div class="flex flex-wrap items-baseline justify-between gap-[var(--ptah-gap-group)]">
          <h4 class="font-medium">Search indexes</h4>
          <span
            role="status"
            aria-live="polite"
            [class.text-error]="status.reembed?.stage === 'failed'"
          >
            {{ announcement() }}
          </span>
        </div>
        @if (status.downloading) {
          <label class="flex flex-col gap-[var(--ptah-gap-label)]">
            <span class="flex flex-wrap justify-between gap-[var(--ptah-gap-group)]">
              {{
                status.downloadTarget === 'reranker'
                  ? 'Reranker download'
                  : 'Embedding model download'
              }}
              @if (status.progress !== undefined) {
                <span class="tabular-nums"
                  >{{ status.progress * 100 | number: '1.0-0' }}%</span
                >
              }
            </span>
            <progress
              class="progress progress-primary w-full"
              max="1"
              [attr.value]="status.progress ?? null"
            ></progress>
          </label>
        }
        @if (status.reembed; as job) {
          @for (row of rows; track row.key) {
            @let count = job[row.key];
            <div class="flex flex-col gap-[var(--ptah-gap-label)]">
              <div class="flex flex-wrap justify-between gap-[var(--ptah-gap-group)]">
                <span>{{ row.label }}</span>
                <span class="tabular-nums text-base-content-muted">
                  @if (count.total > 0) {
                    {{ count.done | number }} of {{ count.total | number }}
                  } @else if (job.stage === 'ready') {
                    0
                  } @else {
                    Total unknown
                  }
                </span>
              </div>
              @if (count.total > 0 || job.stage !== 'ready') {
                <progress
                  class="progress progress-primary w-full"
                  [attr.aria-label]="row.label"
                  [attr.max]="count.total || null"
                  [attr.value]="count.total ? count.done : null"
                ></progress>
              }
            </div>
          }
          @if (job.stage !== 'ready') {
            <p class="text-xs text-base-content-muted">
              Keyword search is available while the indexes update.
            </p>
          }
        }
        @if (status.error) {
          <p role="alert" class="text-error">The model could not load.</p>
        }
        @if (state.retryFailed()) {
          <p role="alert" class="text-error">The retry failed. Try again.</p>
        }
        @if (
          status.error ||
          status.reembed?.stage === 'failed' ||
          state.retrying() ||
          state.retryFailed()
        ) {
          <button
            type="button"
            ptahButton
            variant="secondary"
            class="self-start"
            [disabled]="state.retrying()"
            (click)="state.retry()"
          >
            {{ state.retrying() ? 'Retrying…' : 'Retry' }}
          </button>
        }
      </section>
    }
  `,
})
export class MemoryIndexProgressComponent {
  protected readonly state = inject(MemoryIndexStatusService);
  protected readonly rows = [
    { key: 'memory', label: 'Memory chunks' },
    { key: 'code', label: 'Unique code blocks' },
  ] as const;
  protected readonly announcement = computed(() => {
    const status = this.state.status();
    const job = status?.reembed;
    if (!job)
      return status?.downloading
        ? 'Loading the model.'
        : status?.ready
          ? 'The model is ready.'
          : 'The model is not ready.';
    if (job.stage === 'waiting' || job.stage === 'failed') {
      const detail = job.reasonCode
        ? reasons[job.reasonCode]
        : job.stage === 'waiting'
          ? 'Waiting for resources.'
          : 'Retry to resume indexing.';
      return stages[job.stage] + ' ' + detail;
    }
    return stages[job.stage];
  });
}
