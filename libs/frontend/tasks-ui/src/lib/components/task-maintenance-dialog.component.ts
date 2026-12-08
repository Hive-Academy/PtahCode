import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import {
  NativeDrawerComponent,
  PtahButtonDirective,
  PtahRelativeTimeComponent,
} from '@ptah-extension/ui';
import {
  SPEC_ROOT,
  TASK_PR_SKIP_REASONS,
  type ExcludedTaskFolder,
  type TaskPrSkipReason,
  type TaskStatus,
  type TasksSweepResult,
} from '@ptah-extension/shared';
import {
  TASK_STATUS_LABELS,
  taskExclusionReasonLabel,
  taskPrSkipReasonLabel,
  taskPrSkipReasonSentence,
} from '../task-presentation';
import type { TaskHygieneState } from '../services/tasks-store.service';
import { TaskDoctorBatchDialogComponent } from './task-doctor-batch-dialog.component';

const FOCUSABLE = 'button:not([disabled])';

/**
 * TaskSweepDialogComponent
 *
 * The retention-sweep preview and report. DESTRUCTIVE, so the preview is the
 * contract: the confirm button names the exact count and the table names every
 * folder. Folders git has never seen are marked and skipped by the host, so
 * they never count towards the confirm.
 *
 * Rendered inside an `@if` on the store's sweep plan; focus returns to the
 * opener when the plan is cleared.
 */
@Component({
  selector: 'ptah-task-sweep-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown)': 'onKeyDown($event)' },
  template: `
    <dialog
      class="modal modal-open"
      aria-labelledby="task-sweep-title"
      data-testid="tasks-sweep-dialog"
    >
      <div
        #box
        class="modal-box max-w-2xl bg-surface-2 border border-surface-border rounded-box p-5 text-base-content shadow-[var(--elev-shadow-raised)]"
      >
        <h2 id="task-sweep-title" class="mb-1 text-lg font-semibold">
          @if (plan().previewOnly) {
            Delete finished tasks older than {{ days() }} days?
          } @else {
            Swept {{ plan().deleted.length }} finished task(s)
          }
        </h2>

        @if (plan().previewOnly) {
          <p class="mb-3 text-sm text-base-content-muted">
            This deletes the folders from disk. Committed folders stay
            recoverable with <span class="font-mono">git show</span>; anything
            git has not seen is skipped rather than destroyed.
          </p>
        }

        @if (plan().candidates.length === 0) {
          <p class="text-sm" data-testid="tasks-sweep-empty">
            Nothing has aged out. No finished task is older than
            {{ days() }} days.
          </p>
        } @else {
          <div
            class="max-h-72 overflow-y-auto rounded-box border border-surface-border bg-surface-1"
          >
            <table class="w-full text-sm">
              <tbody>
                @for (item of plan().candidates; track item.taskId) {
                  <tr
                    class="border-b border-surface-border last:border-b-0"
                    [attr.data-testid]="'tasks-sweep-row-' + item.taskId"
                  >
                    <td class="px-3 py-2 font-mono text-xs">
                      {{ item.taskId }}
                    </td>
                    <td class="px-3 py-2">{{ statusLabel(item.status) }}</td>
                    <td class="px-3 py-2 tabular-nums text-base-content-muted">
                      {{ item.ageDays }}d old
                    </td>
                    <td class="px-3 py-2">
                      @if (!item.committed) {
                        <span
                          class="badge badge-ghost border-surface-border text-base-content"
                          title="git has no copy of this folder, so deleting it could not be undone. It will be skipped."
                          >not in git — skipped</span
                        >
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }

        @if (!plan().previewOnly && plan().skipped.length > 0) {
          <p
            class="mt-3 text-sm text-base-content"
            role="status"
            data-testid="tasks-sweep-skipped"
          >
            {{ plan().skipped.length }} folder(s) were left alone — see the
            badges above.
          </p>
        }

        <div class="mt-4 flex justify-end gap-2">
          <button
            type="button"
            ptahButton
            variant="ghost"
            data-testid="tasks-sweep-close"
            (click)="closed.emit()"
          >
            @if (plan().previewOnly) {
              Cancel
            } @else {
              Close
            }
          </button>
          @if (plan().previewOnly && deletableCount() > 0) {
            <button
              type="button"
              ptahButton
              variant="danger"
              [disabled]="sweeping()"
              data-testid="tasks-sweep-confirm"
              (click)="confirmed.emit()"
            >
              @if (sweeping()) {
                <span
                  class="loading loading-spinner loading-xs"
                  aria-hidden="true"
                ></span>
              }
              Delete {{ deletableCount() }} folder(s)
            </button>
          }
        </div>
      </div>
      <button
        type="button"
        class="modal-backdrop"
        tabindex="-1"
        aria-label="Close"
        (click)="closed.emit()"
      ></button>
    </dialog>
  `,
})
export class TaskSweepDialogComponent {
  public readonly plan = input.required<TasksSweepResult>();
  public readonly days = input(7);
  public readonly sweeping = input(false);

  public readonly closed = output<void>();
  public readonly confirmed = output<void>();

  /** Only committed folders are deleted; the confirm names that count. */
  protected readonly deletableCount = computed(
    () => this.plan().candidates.filter((c) => c.committed).length,
  );

  private readonly box = viewChild.required<ElementRef<HTMLElement>>('box');

  public constructor() {
    const opener = inject(DOCUMENT).activeElement;
    afterNextRender(() =>
      this.box().nativeElement.querySelector<HTMLElement>(FOCUSABLE)?.focus(),
    );
    inject(DestroyRef).onDestroy(() => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    });
  }

  protected statusLabel(status: TaskStatus): string {
    return TASK_STATUS_LABELS[status];
  }

  protected onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!this.sweeping()) this.closed.emit();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusables = Array.from(
      this.box().nativeElement.querySelectorAll<HTMLElement>(FOCUSABLE),
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && event.target === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && event.target === last) {
      event.preventDefault();
      first.focus();
    }
  }
}

/** One pull-request check skip reason with its count and copy. */
interface PrSkipRow {
  readonly reason: TaskPrSkipReason;
  readonly count: number;
  readonly label: string;
  readonly sentence: string;
}

/** `HH:mm` in local time, zero-padded, independent of the locale. */
function clockTime(ms: number): string {
  const at = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** One excluded folder plus the sentence explaining its typed reason. */
interface ExcludedFolderRow extends ExcludedTaskFolder {
  readonly reasonLabel: string;
}

/**
 * TaskMaintenanceDialogComponent
 *
 * The maintenance surfaces the Manage menu opens: the retention-sweep dialog,
 * the doctor batch dialog ("Review stale tasks…") and the excluded-folders
 * drawer.
 *
 * The drawer also carries the pull-request check block (0a.7): how many tasks
 * the last reconcile scan skipped, per reason, and when it ran. Zero counts
 * stay visible so the layout is stable; no scan yet says so in words.
 *
 * The drawer lists EVERY skipped folder by name with its typed reason. A count
 * alone tells a user that folders vanished without telling them which, or why.
 */
@Component({
  selector: 'ptah-task-maintenance-dialog',
  standalone: true,
  imports: [
    PtahButtonDirective,
    NativeDrawerComponent,
    PtahRelativeTimeComponent,
    TaskSweepDialogComponent,
    TaskDoctorBatchDialogComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (sweep(); as plan) {
      <ptah-task-sweep-dialog
        [plan]="plan"
        [days]="sweepDays()"
        [sweeping]="sweeping()"
        (closed)="sweepClosed.emit()"
        (confirmed)="sweepConfirmed.emit()"
      />
    }

    @if (hygiene(); as state) {
      <ptah-task-doctor-batch-dialog
        [state]="state"
        (closed)="hygieneClosed.emit()"
        (applied)="hygieneApplied.emit($event)"
        (undo)="hygieneUndo.emit($event)"
        (viewChanges)="hygieneDiff.emit($event)"
        (rescan)="hygieneRescan.emit()"
      />
    }

    <ptah-native-drawer
      [isOpen]="exclusionsOpen()"
      ariaLabel="Folders excluded from the board"
      widthClass="w-full max-w-xl"
      (closed)="exclusionsClosed.emit()"
    >
      <div drawer-header class="flex flex-col gap-0.5">
        <h2 class="text-base font-semibold text-base-content">
          {{ excludedCount() }} folder(s) skipped
        </h2>
        <p class="text-sm text-base-content-muted">
          These sub-folders of
          <span class="font-mono">{{ specRoot }}</span> exist on disk but never
          reach the board.
        </p>
      </div>

      <section
        class="mb-4 flex flex-col gap-2"
        aria-labelledby="tasks-pr-check-title"
        data-testid="tasks-pr-check"
      >
        <h3
          id="tasks-pr-check-title"
          class="text-sm font-semibold text-base-content"
        >
          Pull-request check
        </h3>
        @if (prScanPending()) {
          <p
            class="text-xs text-base-content-muted"
            role="status"
            data-testid="tasks-pr-check-loading"
          >
            Reading the pull-request check status…
          </p>
        } @else if (prScanError(); as message) {
          <p
            class="text-xs text-base-content-muted"
            data-testid="tasks-pr-check-error"
          >
            The pull-request check status could not be read ({{ message }}).
          </p>
        } @else if (prLastScanAt() === null || prSkipCounts() === null) {
          <p
            class="text-xs text-base-content-muted"
            data-testid="tasks-pr-check-never"
          >
            The pull-request check has not run since the app started. It runs
            after the next reindex.
          </p>
        } @else if (prSkippedTotal() === 0) {
          <p
            class="text-xs text-base-content-muted"
            data-testid="tasks-pr-check-clean"
          >
            Every open task was checked. Last check {{ prLastScanTime() }}.
          </p>
        } @else {
          <p
            class="text-xs text-base-content-muted"
            data-testid="tasks-pr-check-summary"
          >
            Last check {{ prLastScanTime() }}
            @if (prLastScanAt(); as at) {
              (<ptah-relative-time [value]="at" />)
            }
            . These tasks were not checked for a merged pull request.
          </p>
        }
        @if (prSkipRows().length > 0) {
          <dl class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            @for (row of prSkipRows(); track row.reason) {
              <div
                class="flex flex-col gap-1 rounded-box border border-surface-border bg-surface-2 px-3 py-2"
                [attr.data-testid]="'tasks-pr-skip-' + row.reason"
              >
                <dt class="flex items-baseline justify-between gap-2">
                  <span class="text-xs font-semibold text-base-content">{{
                    row.label
                  }}</span>
                  <span
                    class="font-mono text-sm tabular-nums text-base-content"
                    data-testid="tasks-pr-skip-count"
                    >{{ row.count }}</span
                  >
                </dt>
                <dd class="text-xs text-base-content-muted">
                  {{ row.sentence }}
                </dd>
                <dd class="font-mono text-[10px] text-base-content-muted">
                  {{ row.reason }}
                </dd>
              </div>
            }
          </dl>
        }
      </section>

      @if (rows().length > 0) {
        <ul class="flex flex-col gap-2" data-testid="tasks-excluded-list">
          @for (folder of rows(); track folder.folderName) {
            <li
              class="flex flex-col gap-1 rounded-box border border-surface-border bg-surface-2 px-3 py-2"
              data-testid="tasks-excluded-row"
            >
              <div class="flex flex-wrap items-center gap-2">
                <span
                  class="break-all font-mono text-xs text-base-content"
                  data-testid="tasks-excluded-name"
                >
                  {{ folder.folderName }}
                </span>
                <span
                  class="badge badge-ghost border-surface-border font-mono text-xs text-base-content"
                >
                  {{ folder.reason }}
                </span>
              </div>
              <p
                class="text-sm text-base-content-muted"
                data-testid="tasks-excluded-reason"
              >
                {{ folder.reasonLabel }}
              </p>
            </li>
          }
        </ul>
      } @else if (namesUnavailable()) {
        <p
          class="text-sm text-base-content-muted"
          data-testid="tasks-excluded-unnamed"
        >
          This host reported {{ excludedCount() }} skipped folder(s) but did not
          name them. Run Reindex; if the list stays empty the host predates the
          named-exclusion contract and must be updated.
        </p>
      } @else {
        <p class="text-sm text-base-content-muted">
          Nothing is being skipped — every task folder on disk is on the board.
        </p>
      }
    </ptah-native-drawer>
  `,
})
export class TaskMaintenanceDialogComponent {
  public readonly sweep = input<TasksSweepResult | null>(null);
  public readonly sweepDays = input(7);
  public readonly sweeping = input(false);
  /** The doctor batch session; `null` keeps its dialog closed. */
  public readonly hygiene = input<TaskHygieneState | null>(null);
  public readonly exclusionsOpen = input(false);
  public readonly excludedCount = input(0);
  public readonly excludedFolders = input<readonly ExcludedTaskFolder[]>([]);
  /** The host reported a count but no names (pre-contract host). */
  public readonly namesUnavailable = input(false);
  /** Last PR reconcile scan's skip counts per reason; `null` = never scanned. */
  public readonly prSkipCounts = input<Readonly<
    Record<TaskPrSkipReason, number>
  > | null>(null);
  /** Epoch ms of the last PR reconcile scan; `null` = never scanned. */
  public readonly prLastScanAt = input<number | null>(null);
  /** Why the scan status could not be read; `null` when it was (or is pending). */
  public readonly prScanError = input<string | null>(null);
  /** A scan status request is in flight; `null` status does not mean "never". */
  public readonly prScanPending = input(false);

  public readonly sweepClosed = output<void>();
  public readonly sweepConfirmed = output<void>();
  public readonly hygieneClosed = output<void>();
  public readonly hygieneApplied = output<readonly string[]>();
  public readonly hygieneUndo = output<string>();
  public readonly hygieneDiff = output<string>();
  public readonly hygieneRescan = output<void>();
  public readonly exclusionsClosed = output<void>();

  protected readonly specRoot = SPEC_ROOT;

  /** One row per known reason, zeros included; empty when never scanned. */
  protected readonly prSkipRows = computed<readonly PrSkipRow[]>(() => {
    const counts = this.prSkipCounts();
    if (counts === null || this.prLastScanAt() === null) return [];
    if (this.prScanError() !== null || this.prScanPending()) return [];
    return TASK_PR_SKIP_REASONS.map((reason) => ({
      reason,
      count: counts[reason] ?? 0,
      label: taskPrSkipReasonLabel(reason),
      sentence: taskPrSkipReasonSentence(reason),
    }));
  });

  protected readonly prSkippedTotal = computed(() =>
    this.prSkipRows().reduce((sum, row) => sum + row.count, 0),
  );

  protected readonly prLastScanTime = computed(() => {
    const at = this.prLastScanAt();
    return at === null ? '' : clockTime(at);
  });

  protected readonly rows = computed<readonly ExcludedFolderRow[]>(() =>
    this.excludedFolders().map((folder) => ({
      ...folder,
      reasonLabel: taskExclusionReasonLabel(folder.reason),
    })),
  );
}
