import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { InboxRowDirective } from '@ptah-extension/ui';
import {
  CircleAlert,
  Clock,
  Hand,
  LucideAngularModule,
  RotateCw,
} from 'lucide-angular';
import { REVIEW_TRIGGER_LABEL } from './review-trigger-label';
import type { ReviewRun } from '@ptah-extension/review-contracts';

/**
 * Ink of each run state (approved option A): Completed done, In progress run,
 * Waiting idle, Partial / Superseded / Interrupted need, Failed err. The app
 * has no standalone `state-*` classes, so the status takes its ink from the
 * `text-state-*` Tailwind color utilities and the dot from `bg-current`.
 */
export const RUN_STATUS_INK: Readonly<Record<ReviewRun['status'], string>> = {
  queued: 'text-state-idle',
  running: 'text-state-run',
  succeeded: 'text-state-done',
  partial: 'text-state-need',
  failed: 'text-state-err',
  superseded: 'text-state-need',
  skipped: 'text-state-idle',
  interrupted: 'text-state-need',
};

/** Label of a run or stage state, as the run rows show it. */
export function reviewStatusLabel(status: ReviewRun['status']): string {
  if (status === 'succeeded') return 'Completed';
  if (status === 'partial') return 'Partial coverage';
  return status.charAt(0).toUpperCase() + status.slice(1);
}

/**
 * Run list of the Reviews page list pane (approved option A). The rows are
 * options of a `role="listbox"`: the shared `ptahInboxRow` directive owns the
 * option semantics, the focus ring and the gold active line. Each row keeps
 * the failure and head-retry lines of the old table row.
 */
@Component({
  selector: 'ptah-review-runs-list',
  standalone: true,
  imports: [InboxRowDirective, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div role="listbox" aria-label="Review runs">
      @for (run of runs(); track run.attemptId) {
        <button
          type="button"
          ptahInboxRow
          class="compact:min-h-11 compact:min-w-11"
          [selected]="run.attemptId === selectedAttemptId()"
          [attr.aria-label]="rowLabel(run)"
          (click)="openRun($event, run.attemptId)"
          (keydown.arrowdown)="moveFocus($event, 1)"
          (keydown.arrowup)="moveFocus($event, -1)"
        >
          <span
            class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"
          >
            <span class="min-w-0 flex-1 basis-40 truncate text-sm"
              ><span class="sr-only">PR </span
              ><span class="font-bold tabular-nums">#{{ run.prNumber }}</span>
              @if (run.prTitle) {
                <span class="ml-1.5 font-medium">{{ run.prTitle }}</span>
              }
            </span>
            <span
              class="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-current px-2 py-0.5 text-[11px] font-medium"
              [class]="ink(run.status)"
              [title]="progressLabel(run)"
              data-testid="review-run-status"
            >
              <span
                class="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-current"
                aria-hidden="true"
              ></span
              >{{ statusLabel(run.status) }}
            </span>
          </span>
          <span
            class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-base-content-muted"
          >
            <span class="min-w-0 truncate"
              >{{ run.repo.owner }}/{{ run.repo.name }}</span
            >
            <span class="font-mono">{{ run.headSha.slice(0, 10) }}</span>
            <span
              class="inline-flex items-center gap-1"
              data-testid="review-run-trigger"
            >
              <lucide-angular
                [img]="run.trigger === 'manual' ? HandIcon : ClockIcon"
                class="size-3.5"
                aria-hidden="true"
              />{{ triggerLabel[run.trigger] }}
            </span>
          </span>
          @if (run.status === 'failed') {
            @if (run.failure; as failure) {
              <span
                class="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-error"
                [title]="failure.message"
              >
                <lucide-angular
                  [img]="CircleAlertIcon"
                  class="size-3.5 shrink-0"
                  aria-hidden="true"
                /><span class="truncate"
                  >{{ failure.stage }}: {{ failure.message }}</span
                >
              </span>
            }
          }
          @if (run.headRetry?.automaticRetriesStopped) {
            <span class="mt-1 flex items-center gap-1.5 text-xs text-warning"
              ><lucide-angular
                [img]="RotateCwIcon"
                class="size-3.5 shrink-0"
                aria-hidden="true"
              />Automatic retries stopped</span
            >
          } @else if (run.headRetry?.nextEligibleAt; as retryAt) {
            <span class="mt-1 flex items-center gap-1.5 text-xs text-warning"
              ><lucide-angular
                [img]="RotateCwIcon"
                class="size-3.5 shrink-0"
                aria-hidden="true"
              />Retry after {{ retryTime(retryAt) }}</span
            >
          }
        </button>
      }
    </div>
  `,
})
export class ReviewRunsListComponent {
  readonly runs = input.required<readonly ReviewRun[]>();
  /** Attempt id of the open run; marks its row as the selected option. */
  readonly selectedAttemptId = input<string | null>(null);
  readonly open = output<string>();
  protected readonly ClockIcon = Clock;
  protected readonly HandIcon = Hand;
  protected readonly CircleAlertIcon = CircleAlert;
  protected readonly RotateCwIcon = RotateCw;

  protected ink(status: ReviewRun['status']): string {
    return RUN_STATUS_INK[status];
  }

  protected statusLabel(status: ReviewRun['status']): string {
    return reviewStatusLabel(status);
  }

  protected readonly triggerLabel = REVIEW_TRIGGER_LABEL;

  /** The accessible name replaces the row text, so it carries the visible title, status and trigger. */
  protected rowLabel(run: ReviewRun): string {
    const title = run.prTitle ? ` ${run.prTitle}` : '';
    return `PR ${run.prNumber}${title}, ${this.statusLabel(run.status)}, ${this.triggerLabel[run.trigger]}, ${run.repo.owner}/${run.repo.name}, ${this.progressLabel(run)}`;
  }

  /** Progress of the run; the row gives it to assistive technology and as a tooltip. */
  protected progressLabel(run: ReviewRun): string {
    return run.completedAt
      ? 'Finished'
      : run.startedAt
        ? 'In progress'
        : 'Waiting';
  }

  protected retryTime(value: string): string {
    return new Date(value).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  protected openRun(event: MouseEvent, attemptId: string): void {
    // Touch activation does not focus buttons in every browser. Capture the
    // opening row before the detail records its focus-return target.
    if (event.currentTarget instanceof HTMLButtonElement)
      event.currentTarget.focus();
    this.open.emit(attemptId);
  }

  protected moveFocus(event: Event, direction: number): void {
    event.preventDefault();
    const current = event.currentTarget;
    if (!(current instanceof HTMLButtonElement)) return;
    const buttons = Array.from(
      current
        .closest('[role="listbox"]')
        ?.querySelectorAll<HTMLButtonElement>('button[role="option"]') ?? [],
    );
    buttons[buttons.indexOf(current) + direction]?.focus();
  }
}
