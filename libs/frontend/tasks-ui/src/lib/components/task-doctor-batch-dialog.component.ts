import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import {
  AlertTriangle,
  CirclePause,
  GitBranch,
  GitMerge,
  LucideAngularModule,
} from 'lucide-angular';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahCheckboxDirective,
} from '@ptah-extension/ui';
import {
  computeDoctorBatchCloseOut,
  retirementSuccessors,
  type DoctorBatchCarrierDefect,
  type DoctorBatchCloseOutBreakdown,
  type DoctorBatchEvidence,
  type DoctorBatchRow,
  type DoctorBatchRowKind,
  type TasksHygieneErrorCode,
} from '@ptah-extension/shared';
import { TASK_STATUS_LABELS } from '../task-presentation';
import {
  TasksStore,
  type TaskHygieneError,
  type TaskHygieneState,
} from '../services/tasks-store.service';

/**
 * Focus-trap selector for the doctor batch dialog. Unlike the sweep dialog's
 * buttons-only selector, it includes the row checkboxes and preview summaries
 * (design-spec §3.1 Interaction), so Shift+Tab from the first checkbox wraps
 * inside the modal instead of leaving it.
 */
const DIALOG_FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), [href], summary, [tabindex]:not([tabindex="-1"])';

/**
 * Shown in place of a preview or patch that the host withheld from a remote
 * device. Same sentence as the host's refusal (`REMOTE_FILE_REFUSAL_MESSAGE`).
 */
const CONTENT_HIDDEN_TEXT = 'This file is not available on a remote device.';

/** The row kinds the "Fix task files" group holds. */
const FIX_KINDS: ReadonlySet<DoctorBatchRowKind> = new Set(['repair', 'adopt']);

export type DoctorBatchGroupKey = 'fix' | 'merged' | 'superseded' | 'artifacts';

export interface DoctorBatchGroup {
  readonly key: DoctorBatchGroupKey;
  readonly title: string;
  readonly hint: string | null;
  readonly rows: readonly DoctorBatchRow[];
}

const RETIREMENT_GROUP_SPECS: ReadonlyArray<{
  readonly key: Exclude<DoctorBatchGroupKey, 'fix'>;
  readonly kind: Extract<
    DoctorBatchRowKind,
    'merged' | 'superseded' | 'artifacts'
  >;
  readonly title: string;
  readonly hint: string;
}> = [
  {
    key: 'merged',
    kind: 'merged',
    title: 'Merged on main',
    hint: 'A commit on main cites the task ID. Retiring marks the task cancelled and archived. Not selected by default.',
  },
  {
    key: 'superseded',
    kind: 'superseded',
    title: 'Replaced by another task',
    hint: 'A newer task covers the same work. Not selected by default.',
  },
  {
    key: 'artifacts',
    kind: 'artifacts',
    title: 'Work already complete',
    hint: 'The folder holds a passing review and test report, but the status was never moved. Not selected by default.',
  },
];

/**
 * Exhaustive plain-text summary for every {@link DoctorBatchEvidence} variant.
 * Checked with a `never` default so widening the union fails typecheck here.
 */
export function formatDoctorBatchEvidence(
  evidence: DoctorBatchEvidence,
): string {
  switch (evidence.kind) {
    case 'carrier-defects': {
      const defects = evidence.defects.map((d) => DEFECT_LABELS[d] ?? d);
      const declared =
        evidence.declaredStatus !== null
          ? ` · declared status "${evidence.declaredStatus}"`
          : '';
      return `Found ${defects.join(', ')}${declared}`;
    }
    case 'adoption': {
      const status = TASK_STATUS_LABELS[evidence.inferredStatus];
      return evidence.inferredFrom.length > 0
        ? `No task.md. Status ${status}, inferred from ${evidence.inferredFrom.join(', ')}.`
        : `No task.md and no artifacts, so it starts in ${status}.`;
    }
    case 'merged': {
      const pr =
        evidence.prNumber !== null ? ` · PR #${evidence.prNumber}` : '';
      return `merged (git) ${evidence.shortSha} ${evidence.date} ${evidence.subject}${pr}`;
    }
    case 'superseded':
      return `Replaced by ${evidence.supersededBy} (${evidence.supersededByTitle})`;
    case 'artifacts':
      return `Found ${evidence.artifacts.join(', ')}`;
    default: {
      const exhaustive: never = evidence;
      return String(exhaustive);
    }
  }
}

const DEFECT_LABELS: Record<DoctorBatchCarrierDefect, string> = {
  bom: 'byte order mark',
  'no-frontmatter': 'no frontmatter',
  'status-alias': 'status alias',
  'status-in-body': 'status in the body',
  'status-missing': 'no status',
  'title-missing': 'no title',
};

/** Heading and sentence per typed hygiene failure. No apology (design §6). */
const HYGIENE_ERROR_TEXT: Record<
  TasksHygieneErrorCode,
  { readonly title: string; readonly body: string }
> = {
  GIT_HISTORY_UNREADABLE: {
    title: 'Could not read git history',
    body: 'This folder is not a git repository, or git is not installed. Nothing was changed. Open the repository root and try again.',
  },
  HYGIENE_UNAVAILABLE: {
    title: 'Review stale tasks is not available here',
    body: 'This host cannot create the hygiene branch and worktree. Nothing was changed.',
  },
  SCAN_FAILED: {
    title: 'Could not scan the task folders',
    body: 'Nothing was changed. Scan again to retry.',
  },
  PLAN_NOT_FOUND: {
    title: 'The preview is out of date',
    body: 'The preview expired before it was applied. Nothing was changed. Scan again for a fresh preview.',
  },
  PREPARE_FAILED: {
    title: 'Could not create the hygiene branch',
    body: 'The branch or its worktree could not be created. Nothing was changed.',
  },
  COMMIT_FAILED: {
    title: 'Could not commit the changes',
    body: 'The batch was rolled back. Your main checkout is unchanged.',
  },
  BATCH_NOT_FOUND: {
    title: 'This batch no longer exists',
    body: 'Its branch or worktree was already removed.',
  },
  UNDO_UNAVAILABLE: {
    title: 'This batch cannot be undone here',
    body: 'Only a committed batch that was not pushed or merged can be discarded.',
  },
  DISCARD_REFUSED: {
    title: 'Undo was refused',
    body: 'A safety check stopped the discard. Nothing was removed.',
  },
  DIFF_FAILED: {
    title: 'Could not read the changes',
    body: 'The batch commit diff could not be read.',
  },
};

/** Text for a typed failure; an unknown code shows the host's own message. */
export function hygieneErrorText(error: TaskHygieneError): {
  readonly title: string;
  readonly body: string;
} {
  if (error.code === 'APPLY_UNCONFIRMED') {
    return {
      title: 'Apply did not report back',
      body: `The batch may still have completed. Check branch ${error.targetBranch} before you scan again.`,
    };
  }
  const known = HYGIENE_ERROR_TEXT[error.code] as
    { readonly title: string; readonly body: string } | undefined;
  if (!known) return { title: 'The batch failed', body: error.message };
  return error.code === 'DISCARD_REFUSED' && error.guard
    ? { title: known.title, body: `${known.body} Guard: ${error.guard}.` }
    : known;
}

const HTTP_URL = /^https?:\/\//i;

/**
 * TaskDoctorBatchDialogComponent
 *
 * "Review stale tasks…" (design-spec §3.1, TASK_2026_2412 0c + 0e + X1).
 * Previews the host's doctor batch plan across task-file repairs/adoptions
 * and the three retirement groups (merged, superseded, artifacts), and
 * applies the selected rows. Nothing is written into the open checkout: the
 * host commits on a new branch in its own worktree, and Undo discards that
 * commit while it is unpublished.
 *
 * Presentational: every phase comes from the store's {@link TaskHygieneState};
 * the only local state is the row selection, which resets per plan.
 */
@Component({
  selector: 'ptah-task-doctor-batch-dialog',
  standalone: true,
  imports: [
    LucideAngularModule,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahCheckboxDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown)': 'onKeyDown($event)' },
  templateUrl: './task-doctor-batch-dialog.component.html',
})
export class TaskDoctorBatchDialogComponent {
  public readonly state = input.required<TaskHygieneState>();

  public readonly closed = output<void>();
  /** Apply these plan row ids. */
  public readonly applied = output<readonly string[]>();
  public readonly undo = output<string>();
  public readonly viewChanges = output<string>();
  public readonly rescan = output<void>();
  /** Navigate to a replacing task named in a `superseded` evidence line. */
  public readonly openTask = output<string>();

  protected readonly contentHiddenText = CONTENT_HIDDEN_TEXT;
  protected readonly phase = computed(() => this.state().phase);
  /** Reference-stable across progress pushes (the store keeps the object). */
  protected readonly plan = computed(() => this.state().plan);

  /**
   * Non-empty groups in design-spec §3.1 order: Fix task files (repairs then
   * adoptions, oldest first within each), then Merged on main, Replaced by
   * another task, and Work already complete (oldest first within each).
   *
   * Depends only on `plan()`, never on `selected()`, so toggling checkboxes
   * never recreates group or row DOM nodes and preserves keyboard focus.
   */
  protected readonly groups = computed<readonly DoctorBatchGroup[]>(() => {
    const rows = this.plan()?.rows ?? [];
    const result: DoctorBatchGroup[] = [];
    const rank = (row: DoctorBatchRow) => (row.kind === 'repair' ? 0 : 1);
    const fixRows = rows
      .filter((row) => FIX_KINDS.has(row.kind))
      .sort((a, b) => rank(a) - rank(b) || b.ageDays - a.ageDays);
    if (fixRows.length > 0) {
      result.push({
        key: 'fix',
        title: 'Fix task files',
        hint: null,
        rows: fixRows,
      });
    }
    for (const spec of RETIREMENT_GROUP_SPECS) {
      const groupRows = rows
        .filter((row) => row.kind === spec.kind)
        .sort((a, b) => b.ageDays - a.ageDays);
      if (groupRows.length > 0) {
        result.push({
          key: spec.key,
          title: spec.title,
          hint: spec.hint,
          rows: groupRows,
        });
      }
    }
    return result;
  });

  /** Flat rows across all rendered groups, in display order. */
  protected readonly allRows = computed<readonly DoctorBatchRow[]>(() =>
    this.groups().flatMap((group) => group.rows),
  );

  /** Row selection; resets to the plan's `defaultSelected` per plan. */
  protected readonly selected = linkedSignal<ReadonlySet<string>>(
    () =>
      new Set(
        this.allRows()
          .filter((row) => row.defaultSelected)
          .map((row) => row.id),
      ),
  );

  private readonly selectedRows = computed(() =>
    this.allRows().filter((row) => this.selected().has(row.id)),
  );
  private readonly successors = computed(() =>
    retirementSuccessors(this.selectedRows()),
  );
  private readonly resolvedRows = computed(() =>
    this.selectedRows().filter(
      (row) => this.successors().get(row.taskId) !== null,
    ),
  );

  protected readonly previewChanges = computed(() => {
    const selected = this.selectedRows();
    const changes = new Map<string, string[]>();
    const successors = this.successors();
    for (const row of selected) {
      const direct =
        row.evidence.kind === 'superseded'
          ? row.evidence.supersededBy
          : row.supersededBy;
      if (!direct) continue;
      const effective = successors.get(row.taskId);
      if (effective === direct) continue;
      changes.set(
        row.id,
        effective
          ? row.changes.map((change) =>
              change === `+ superseded_by: ${direct}`
                ? `+ superseded_by: ${effective}`
                : change,
            )
          : ['Deferred: no surviving successor in this selection'],
      );
    }
    return changes;
  });

  protected readonly selectedCount = computed(() => this.selected().size);

  /** Shared X1.1 / X1.2 terminal + close-out breakdown for the live selection. */
  protected readonly closeOutBreakdown = computed<DoctorBatchCloseOutBreakdown>(
    () => {
      const plan = this.plan();
      return computeDoctorBatchCloseOut(this.resolvedRows(), {
        closeOutHookEnabled: plan?.closeOutHookEnabled ?? false,
        queueCap: plan?.queueCap ?? 0,
      });
    },
  );

  protected readonly changeCount = computed(
    () => this.closeOutBreakdown().applicableCount,
  );

  /** Selected rows that move a task into `done` or `cancelled` in this batch (X1). */
  protected readonly terminalCount = computed(() => {
    const breakdown = this.closeOutBreakdown();
    return breakdown.terminalRowIds.length - breakdown.deferredRunRowIds.length;
  });

  /** Selected terminal rows whose task-end journals `retired` (0 close-out runs). */
  protected readonly retiredTerminalCount = computed(
    () => this.closeOutBreakdown().retiredTerminalRowIds.length,
  );

  /** Mirrors the host's `plannedCloseOutRuns` rule for the live selection. */
  protected readonly closeOutRuns = computed(
    () => this.closeOutBreakdown().admittedRunRowIds.length,
  );

  /** Non-retired close-out rows deferred to a later batch by `queueCap`. */
  protected readonly deferredCloseOutRuns = computed(
    () => this.closeOutBreakdown().deferredRunRowIds.length,
  );

  /** The X1 notice's bold line, live with the selection. */
  protected readonly x1Sentence = computed(() => {
    const plan = this.plan();
    const breakdown = this.closeOutBreakdown();
    const deferred = breakdown.deferredRunRowIds.length;
    const terminal = breakdown.terminalRowIds.length - deferred;
    const retired = breakdown.retiredTerminalRowIds.length;
    const runs = breakdown.admittedRunRowIds.length;
    const eligibleRuns = runs + deferred;

    const retiredPart =
      retired > 0 ? ` ${retired} retired (no close-out run).` : '';
    const cap =
      plan?.closeOutHookEnabled && eligibleRuns > 0
        ? deferred > 0
          ? ` (at most ${plan.queueCap} at a time; ${deferred} deferred to a later batch)`
          : ` (at most ${plan.queueCap} at a time)`
        : '';
    return `${terminal} task(s) move to a finished status.${retiredPart} Close-out runs this starts: ${runs}${cap}.`;
  });

  protected readonly progressDone = computed(
    () => this.state().progress?.done ?? 0,
  );
  protected readonly progressTotal = computed(
    () => this.state().progress?.total ?? 0,
  );
  protected readonly progressPercent = computed(() => {
    const total = this.progressTotal();
    return total > 0 ? Math.round((this.progressDone() / total) * 100) : 0;
  });

  protected readonly isPartial = computed(() => {
    const result = this.state().result;
    return !!result && result.skipped.length + result.failed.length > 0;
  });

  protected readonly rollbackRefused = computed(() =>
    (this.state().result?.failed ?? []).some(
      (item) => item.reason === 'rollback-refused',
    ),
  );

  protected readonly heading = computed(() => {
    const result = this.state().result;
    if (this.phase() !== 'applied' || !result) return 'Review stale tasks';
    if (this.state().undoneCommitSha) return 'Batch undone';
    const applied = result.applied.length;
    const total = applied + result.skipped.length + result.failed.length;
    return this.isPartial()
      ? `Applied ${applied} of ${total} changes`
      : `Applied ${applied} changes`;
  });

  /** The PR link, only for an http(s) URL the host returned. */
  protected readonly prHref = computed(() => {
    const result = this.state().result;
    if (!result || result.deliveredAs !== 'pr' || !result.prUrl) return null;
    return HTTP_URL.test(result.prUrl) ? result.prUrl : null;
  });

  protected readonly appliedFixedCount = computed(
    () =>
      (this.state().result?.applied ?? []).filter((item) =>
        FIX_KINDS.has(item.kind),
      ).length,
  );

  protected readonly appliedRetiredCount = computed(
    () =>
      (this.state().result?.applied ?? []).filter(
        (item) => !FIX_KINDS.has(item.kind),
      ).length,
  );

  protected readonly skeletonRows = [0, 1, 2, 3, 4];
  protected readonly AlertTriangleIcon = AlertTriangle;
  protected readonly CirclePauseIcon = CirclePause;
  protected readonly GitBranchIcon = GitBranch;
  protected readonly GitMergeIcon = GitMerge;

  private readonly store = tryInjectTasksStore();

  /**
   * Changes only when the focus target can change: a new phase, or Undo
   * removing its own button. Progress pushes and diff loads leave it equal,
   * so they never move the user's focus.
   */
  private readonly focusKey = computed(
    () => `${this.phase()}:${this.state().undoneCommitSha !== null}`,
  );

  private readonly box = viewChild.required<ElementRef<HTMLElement>>('box');
  private readonly injector = inject(Injector);

  public constructor() {
    const opener = inject(DOCUMENT).activeElement;
    // First focus per phase, and again after Undo removes its own button:
    // the group checkbox when rows exist, else the first enabled footer
    // control (design-spec §3.1 Interaction).
    effect(() => {
      this.focusKey();
      untracked(() =>
        afterNextRender(() => this.focusFirst(), { injector: this.injector }),
      );
    });
    inject(DestroyRef).onDestroy(() => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    });
  }

  protected toggle(rowId: string): void {
    this.selected.update((current) => {
      const next = new Set(current);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }

  protected groupSelectedCount(group: DoctorBatchGroup): number {
    const selected = this.selected();
    let count = 0;
    for (const row of group.rows) {
      if (selected.has(row.id)) count++;
    }
    return count;
  }

  protected isGroupAllSelected(group: DoctorBatchGroup): boolean {
    return (
      group.rows.length > 0 &&
      this.groupSelectedCount(group) === group.rows.length
    );
  }

  protected isGroupSomeSelected(group: DoctorBatchGroup): boolean {
    const count = this.groupSelectedCount(group);
    return count > 0 && count < group.rows.length;
  }

  protected toggleGroup(groupKey: DoctorBatchGroupKey): void {
    const group = this.groups().find((candidate) => candidate.key === groupKey);
    if (!group) return;
    const selectAll = !this.isGroupAllSelected(group);
    this.selected.update((current) => {
      const next = new Set(current);
      for (const row of group.rows) {
        if (selectAll) next.add(row.id);
        else next.delete(row.id);
      }
      return next;
    });
  }

  protected rowAriaLabel(row: DoctorBatchRow): string {
    return FIX_KINDS.has(row.kind)
      ? `Fix ${row.taskId}`
      : `Retire ${row.taskId}`;
  }

  protected onOpenTask(taskId: string): void {
    this.openTask.emit(taskId);
    if (this.store !== null) {
      void this.store.openTask(taskId);
      this.closed.emit();
    }
  }

  protected apply(): void {
    if (this.changeCount() === 0) return;
    const ids = this.resolvedRows().map((row) => row.id);
    if (ids.length > 0) this.applied.emit(ids);
  }

  protected evidenceText(row: DoctorBatchRow): string {
    return formatDoctorBatchEvidence(row.evidence);
  }

  protected errorText(error: TaskHygieneError): {
    readonly title: string;
    readonly body: string;
  } {
    return hygieneErrorText(error);
  }

  /** Close unless a batch is applying (its outcome would be lost). */
  protected requestClose(): void {
    if (this.phase() === 'applying') return;
    this.closed.emit();
  }

  /** Two-step Undo: the first click arms it, the second emits. */
  protected readonly confirmingUndo = signal(false);

  protected onUndo(batchId: string): void {
    if (!this.confirmingUndo()) {
      this.confirmingUndo.set(true);
      return;
    }
    this.confirmingUndo.set(false);
    this.undo.emit(batchId);
  }

  protected shortSha(sha: string): string {
    return sha.slice(0, 7);
  }

  protected onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      // Not while applying: closing would lose the outcome and the Undo handle.
      event.preventDefault();
      event.stopPropagation();
      this.requestClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusables = this.focusables();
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

  /** Focusable controls, minus content inside a collapsed preview. */
  private focusables(): HTMLElement[] {
    return Array.from(
      this.box().nativeElement.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE),
    ).filter((el) => {
      const collapsed = el.closest('details:not([open])');
      return !collapsed || el === collapsed.querySelector('summary');
    });
  }

  private focusFirst(): void {
    const root = this.box().nativeElement;
    const target =
      root.querySelector<HTMLElement>(
        '[data-testid="tasks-doctor-group-toggle"]',
      ) ??
      root.querySelector<HTMLElement>(
        '[data-doctor-footer] button:not([disabled]), [data-doctor-footer] [href]',
      );
    target?.focus();
  }
}

function tryInjectTasksStore(): TasksStore | null {
  try {
    return inject(TasksStore, { optional: true });
  } catch {
    // degradation-audit: optional-capability - inject() throws only outside an
    // injection context (isolated component tests); the component then runs
    // without store-backed actions.
    return null;
  }
}
