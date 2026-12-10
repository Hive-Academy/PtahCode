import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  AlertTriangle,
  Archive,
  CircleDashed,
  CircleX,
  Copy,
  CornerLeftUp,
  GitBranch,
  GitPullRequest,
  LucideAngularModule,
  MessagesSquare,
  MoreVertical,
  Play,
  User,
} from 'lucide-angular';
import {
  TASK_STATUSES,
  type SessionTurnPhase,
  type TaskChildRollup,
  type TaskGraph,
  type TaskLinkedSession,
  type TaskSpecSummary,
  type TaskStatus,
} from '@ptah-extension/shared';
import {
  TasksStore,
  type TaskBulkOutcome,
  type TaskRestoreReceipt,
} from '../../services/tasks-store.service';
import { TaskSessionLinksService } from '../../services/task-session-links.service';
import type {
  TaskAgentTarget,
  TaskStartRequest,
} from '../../types/task-agent.types';
import {
  TASK_STATUS_LABELS,
  isStartableStatus,
  labelChipClass,
} from '../../task-presentation';
import { TaskCardBadgesComponent } from './task-card-badges.component';
import {
  TaskCardStatsComponent,
  TaskCardUpdatedComponent,
  hasTaskCardStats,
  hasUpdatedAge,
} from './task-card-stats.component';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahIconButtonDirective,
  PtahToggleDirective,
} from '@ptah-extension/ui';

/**
 * Payload emitted when the Start action fires. `isolate` requests
 * agent-managed worktree isolation (F-D1): the orchestrate prompt carries a
 * directive so the agent isolates its own work — the host creates no worktree.
 */
/** Payload emitted when the user picks a new status from the card menu. */
export interface TaskStatusChange {
  taskId: string;
  status: TaskStatus;
}

/**
 * A request to change the MULTI-SELECTION (FR-C4.1) — never the detail panel.
 *
 * `range` carries the Shift modifier rather than a resolved list of ids,
 * because the card cannot see the board: what lies "between" two cards is a
 * property of the filtered, sorted, column-flattened order, which only the
 * store knows. The card reports the gesture; the store resolves what it means.
 */
export interface TaskSelectionToggle {
  readonly taskId: string;
  /** Shift was held — extend from the store's anchor instead of toggling one. */
  readonly range: boolean;
}

/**
 * Accessible reason shown on a sibling card's disabled Start controls.
 * Launching a task requires the target checkout to be the open workspace.
 */
const SIBLING_START_DISABLED_REASON = 'Open this worktree to start the task.';

/**
 * Accessible reason shown on a sibling card's disabled Restore control.
 * Hygiene restore operates on the open workspace's base branch only.
 */
const SIBLING_RESTORE_DISABLED_REASON =
  'Open this worktree to restore the task.';

/** Module-scoped counters so each card's disabled/pending-reason element gets a unique id. */
let nextStartReasonId = 0;
let nextRestoreReasonId = 0;

/** Visible word for a session's live phase. `none`: not loaded in this host. */
const SESSION_PHASE_LABELS: Record<SessionTurnPhase | 'none', string> = {
  generating: 'running',
  'awaiting-background': 'background work',
  sleeping: 'sleeping',
  idle: 'idle',
  failed: 'failed',
  none: 'not open',
};

/**
 * Dot fill per phase. A secondary cue only: every dot also has a high-contrast
 * ring (template) and every phase is written out on the line below. `none` is
 * hollow, so "not open" also differs by shape.
 */
const SESSION_PHASE_DOT_CLASSES: Record<SessionTurnPhase | 'none', string> = {
  generating: 'bg-info motion-safe:animate-pulse',
  'awaiting-background': 'bg-warning',
  sleeping: 'bg-secondary',
  idle: 'bg-success',
  failed: 'bg-error',
  none: 'bg-transparent',
};

/** Order the written phase summary takes: what needs attention first. */
const SESSION_PHASE_ORDER: readonly (SessionTurnPhase | 'none')[] = [
  'failed',
  'generating',
  'awaiting-background',
  'sleeping',
  'idle',
  'none',
];

/** Dots shown; past this a "+N" marker stands for the rest. */
const MAX_SESSION_DOTS = 5;

/** `, 2 of 5 todos done` for a session that reported todos, else `''`. */
function todoSummary(session: TaskLinkedSession): string {
  const todos = session.todos;
  return todos && todos.total > 0
    ? `, ${todos.done} of ${todos.total} todos done`
    : '';
}

/** A PR URL rendered as a link must be http(s); anything else is not linked. */
const HTTP_URL = /^https?:\/\//i;

/** Last segment of a worktree path, either separator, trailing ones ignored. */
function worktreeFolderName(path: string): string {
  const segments = path.split(/[\\/]+/).filter((part) => part !== '');
  return segments[segments.length - 1] ?? path;
}

/**
 * Presentational task card. `@Input`/`@Output` for everything the board owns;
 * owns only the local worktree-isolation toggle UI state. The Start action
 * emits {@link startTask}; `TaskStartService` (wired by `TasksViewComponent`)
 * runs the launch flow.
 *
 * Its linked sessions (TASK_2026_580) are read from the root
 * {@link TaskSessionLinksService}, which fetches once for the whole board; the
 * card only retains it while mounted and runs no timer of its own.
 */
@Component({
  selector: 'ptah-task-card',
  standalone: true,
  imports: [
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahCheckboxDirective,
    PtahIconButtonDirective,
    PtahToggleDirective,
    LucideAngularModule,
    TaskCardBadgesComponent,
    TaskCardStatsComponent,
    TaskCardUpdatedComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <!-- Checked and selected are shown DIFFERENTLY on purpose: a ring for the
         open task, a filled surface for a checked one. Sharing one treatment
         would make "I am reading this" and "a bulk action will write this"
         indistinguishable at a glance, on a board where only the second is
         destructive. The checkbox carries the state redundantly, so the
         surface is never the only visual signal (WCAG 1.4.1). -->
    <!-- The card surface is NOT a control. The title button is the keyboard
         open target and the roving focus root; the checkbox, status menu,
         rollup, crumb, PR link and Start are its SIBLINGS, never nested
         interactive descendants of a button. The title's ::after overlay
         stretches over the card, so a pointer click anywhere on the surface
         still opens (or, with Ctrl/Cmd/Shift, selects) the task; the sibling
         controls are raised above that overlay.
         The open task wears ring-2 ring-primary plus a base-content outline,
         because the primary ring alone is 1.25:1 on anubis-light. -->
    <article
      class="relative rounded-box border border-surface-border bg-surface-2 p-2.5 text-base-content shadow-[var(--elev-shadow)] transition-colors hover:bg-surface-3"
      [class.border-dashed]="isArchived()"
      [class.ring-2]="selected()"
      [class.ring-primary]="selected()"
      [class.outline]="selected()"
      [class.outline-2]="selected()"
      [class.outline-offset-2]="selected()"
      [class.outline-base-content]="selected()"
      [class.bg-surface-3]="checked()"
      [attr.data-archived]="isArchived() ? 'true' : null"
      [attr.aria-label]="task().title"
      data-testid="task-card"
    >
      <div
        class="flex flex-col gap-2 [&_.dropdown]:z-20 [&_a]:relative [&_a]:z-10 [&_button]:relative [&_button]:z-10 [&_input]:relative [&_input]:z-10 [&_label]:relative [&_label]:z-10"
        data-testid="task-card-body"
      >
        <!-- Header row: checkbox, status pill, then right-aligned the pending
             spinner or bulk outcome, the updated age, the warning icon and the
             status menu. It never wraps: everything after the pill is
             shrink-0, and the pill is the one item that shrinks (min-w-0, its
             word truncates), so at a 190px body "In Progress" with a spinner,
             a warning, the age and the menu gives way by ellipsis, not by a
             second line or an overflow past the card edge. -->
        <div
          class="flex flex-nowrap items-start justify-between gap-1"
          data-testid="task-card-header"
        >
          <!-- The multi-select checkbox (FR-C4.1). It is the DISCOVERABLE half
               of the selection model: Ctrl-click and Shift-click do the same
               job faster, but neither announces itself, and a selection model
               reachable only by modifier keys is one most users never find.

               It binds click rather than change, because the gesture needs the
               Shift modifier and a change event does not carry one. The native
               toggle still happens; the checked binding is re-applied from the
               store on the change-detection pass, so the store stays the only
               authority on what is selected. -->
          <!-- 24x24, not checkbox-xs's 16. SC 2.5.8's floor, and the third
               control in this task to be held to it after Batch 7's rollup
               (badge-xs 12px -> btn-xs 24px) and Batch 9's chip remove. It is
               also the control a user hits repeatedly while building a
               selection, so it is the one where an undersized target costs the
               most mis-clicks — and a mis-click here silently changes which
               carriers a bulk write lands on.

               Disabled while its own write is in flight: leaving it live
               allows an unchecked-and-spinning card, which claims the task is
               out of the run at the moment it is being written. -->
          <input
            type="checkbox"
            ptahCheckbox
            size="sm"
            class="h-6 w-6 shrink-0"
            data-testid="task-card-select"
            [attr.tabindex]="rovingTabIndex()"
            [checked]="checked()"
            [disabled]="pending()"
            [attr.aria-label]="selectAriaLabel()"
            [title]="selectAriaLabel()"
            (click)="onCheckboxClick($event)"
          />
          <!-- Status pill: the status ink (TASK_STATUS_INK, measured per theme)
               on a 10% tint of itself, with a dot. The word is the signal; the
               ink and the dot reinforce it (WCAG 1.4.1). Not a ptahBadge: the
               badge family owns its own ink, and the status ink is the
               contract this lib already audits for status text. One static
               [class.x] per ink, not [class]="...": the UI class audit
               rejects a dynamic class expression. The spec pins these to
               TASK_STATUS_INK. -->
          <span
            class="ml-1.5 inline-flex h-5 min-w-0 items-center gap-1 self-center rounded-full border px-1.5 text-[11px] font-medium leading-none [background-color:color-mix(in_oklch,currentColor_10%,transparent)] [border-color:color-mix(in_oklch,currentColor_60%,transparent)]"
            [class.text-base-content-muted]="
              task().status === 'backlog' || task().status === 'cancelled'
            "
            [class.text-state-run]="task().status === 'in_progress'"
            [class.text-state-need]="task().status === 'in_review'"
            [class.text-state-err]="task().status === 'blocked'"
            [class.text-state-done]="task().status === 'done'"
            data-testid="task-card-status"
            [attr.data-status]="task().status"
          >
            <span
              class="h-1.5 w-1.5 shrink-0 rounded-full bg-current"
              aria-hidden="true"
            ></span>
            <span class="truncate" data-testid="task-card-status-label">{{
              statusLabel(task().status)
            }}</span>
          </span>
          <span class="flex-1"></span>
          <!-- A write for THIS card is in flight (FR-C4.11). Per-card rather
               than a board-wide busy state: a 120-task run takes several
               seconds, and "the whole board is busy" tells the user nothing
               about which twenty carriers are being written right now. -->
          @if (pending()) {
            <span
              class="loading loading-spinner loading-xs shrink-0"
              data-testid="task-card-pending"
              role="status"
              [attr.aria-label]="'Updating ' + task().id"
            ></span>
          }
          <!-- How the LAST run left this card, for the two states that both
               leave it checked. Without this, a cancelled 120-task run shows
               eighty cards in one visual state carrying two different
               meanings — one refused a write, the other was never asked — and
               the user cannot tell which of them Retry is for.

               The word is the signal, never the colour: "refused" and "not
               attempted" say it outright, and the glyph beside each is
               aria-hidden reinforcement (WCAG 1.4.1). -->
          @if (bulkOutcome(); as outcome) {
            <span
              ptahBadge
              tone="neutral"
              size="xs"
              appearance="outline"
              class="gap-0.5 shrink-0 text-base-content"
              [attr.data-testid]="'task-card-outcome-' + outcome"
              [title]="outcomeTitle()"
              [attr.aria-label]="outcomeTitle()"
            >
              <lucide-angular
                [img]="outcome === 'failed' ? CircleXIcon : CircleDashedIcon"
                class="w-2.5 h-2.5"
                aria-hidden="true"
              />
              @if (outcome === 'failed') {
                refused
              } @else {
                not attempted
              }
            </span>
          }
          <div
            class="flex items-center gap-1 flex-shrink-0"
            data-testid="task-card-header-end"
          >
            <!-- The updated age: its only place on the card, compact ("3d"),
                 with the full sentence as its name and title. -->
            @if (hasAge()) {
              <ptah-task-card-updated [updated]="task().updated" />
            }
            @if (!task().frontmatterValid) {
              <span
                class="text-warning"
                title="Frontmatter has validation warnings"
                [attr.aria-label]="
                  task().validationIssues.length + ' validation warning(s)'
                "
              >
                <lucide-angular [img]="AlertTriangleIcon" class="w-3 h-3" />
              </span>
            }
            <div class="dropdown dropdown-end">
              <button
                type="button"
                [attr.tabindex]="rovingTabIndex()"
                ptahIconButton
                label="Change status"
                (click)="$event.stopPropagation()"
              >
                <lucide-angular
                  [img]="MoreVerticalIcon"
                  class="h-4 w-4"
                  aria-hidden="true"
                />
              </button>
              <ul
                [attr.tabindex]="rovingTabIndex()"
                class="dropdown-content menu menu-xs z-20 w-44 rounded-box border border-surface-border bg-surface-2 p-1 shadow-[var(--elev-shadow-raised)]"
              >
                @for (option of statusOptions(); track option) {
                  <li>
                    <button
                      type="button"
                      class="justify-between"
                      [attr.tabindex]="rovingTabIndex()"
                      [class.active]="option === task().status"
                      (click)="$event.stopPropagation(); onStatusPick(option)"
                    >
                      {{ statusLabel(option) }}
                    </button>
                  </li>
                }
                @if (isArchived()) {
                  <li
                    class="my-1 border-t border-surface-border"
                    aria-hidden="true"
                  ></li>
                  <li
                    [class.disabled]="isSibling()"
                    [title]="
                      isSibling() ? siblingRestoreDisabledReason : null
                    "
                  >
                    <button
                      type="button"
                      class="justify-between"
                      [class.opacity-60]="isSibling()"
                      [class.cursor-not-allowed]="isSibling()"
                      data-testid="task-card-restore"
                      [attr.tabindex]="rovingTabIndex()"
                      [disabled]="restoring() || isSibling()"
                      [title]="restoreButtonTitle()"
                      [attr.aria-describedby]="restoreDescribedBy()"
                      (click)="$event.stopPropagation(); onRestore()"
                    >
                      @if (pendingRestoreReceipt()) {
                        Restore pending merge
                      } @else {
                        Restore from archive
                      }
                    </button>
                  </li>
                  @if (isSibling()) {
                    <li class="pointer-events-none px-2 py-0.5">
                      <p
                        [id]="siblingRestoreReasonId"
                        class="p-0 text-[10px] leading-tight text-base-content-muted whitespace-normal"
                        data-testid="task-card-restore-disabled-reason"
                      >
                        {{ siblingRestoreDisabledReason }}
                      </p>
                    </li>
                  } @else if (pendingRestoreReceipt(); as receipt) {
                    <li class="pointer-events-none px-2 py-0.5">
                      <p
                        [id]="pendingRestoreReasonId"
                        class="p-0 text-[10px] leading-tight text-base-content-muted whitespace-normal"
                        data-testid="task-card-restore-pending"
                      >
                        Committed on {{ receipt.targetBranch }} — pending merge.
                      </p>
                    </li>
                  }
                }
              </ul>
            </div>
          </div>
        </div>

        <!-- Parent breadcrumb (FR-B3.4). Rendered from the DECLARED parent —
             that is the only evidence of what the author meant. Whether it is
             navigable comes from the derived graph: a claim the graph refused
             (dangling / cycle / two levels deep) is shown as a non-interactive
             value beside the reason it was refused, never as a link that goes
             nowhere. -->
        @if (parentCrumb(); as crumb) {
          <div
            class="flex items-center gap-1 min-w-0"
            data-testid="task-card-parent"
            [attr.role]="crumb.navigable ? null : 'note'"
            [attr.aria-label]="crumb.navigable ? null : crumb.ariaLabel"
          >
            <lucide-angular
              [img]="CornerLeftUpIcon"
              class="w-2.5 h-2.5 shrink-0 text-base-content-muted"
            />
            @if (crumb.navigable) {
              <button
                type="button"
                class="text-[11px] font-mono text-base-content-muted hover:text-primary hover:underline truncate"
                [attr.tabindex]="rovingTabIndex()"
                [attr.aria-label]="'Open parent task ' + crumb.id"
                [title]="'Open parent task ' + crumb.id"
                (click)="$event.stopPropagation(); selectTask.emit(crumb.id)"
              >
                {{ crumb.id }}
              </button>
            } @else {
              <span
                class="text-[11px] font-mono text-base-content-muted truncate"
                [title]="crumb.reason"
              >
                {{ crumb.id }}
              </span>
              <span
                class="text-[11px] text-warning flex-shrink-0"
                [title]="crumb.reason"
                >not linked</span
              >
            }
          </div>
        }

        @if (supersededByCrumb(); as crumb) {
          <div
            class="flex items-center gap-1 min-w-0 text-[10px]"
            data-testid="task-card-superseded-by"
            [attr.role]="crumb.navigable ? null : 'note'"
            [attr.aria-label]="crumb.navigable ? null : crumb.ariaLabel"
          >
            <lucide-angular
              [img]="CornerLeftUpIcon"
              class="w-2.5 h-2.5 shrink-0 text-base-content-muted"
              aria-hidden="true"
            />
            <span class="shrink-0 text-base-content-muted">Replaced by</span>
            @if (crumb.navigable) {
              <button
                type="button"
                class="inline-flex min-h-6 min-w-6 items-center font-mono text-base-content-muted hover:text-primary hover:underline truncate focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
                data-testid="task-card-superseded-by-link"
                [attr.tabindex]="rovingTabIndex()"
                [attr.aria-label]="'Open replacing task ' + crumb.id"
                [title]="'Open replacing task ' + crumb.id"
                (click)="$event.stopPropagation(); selectTask.emit(crumb.id)"
              >
                {{ crumb.id }}
              </button>
            } @else {
              <span
                class="font-mono text-base-content-muted truncate"
                [title]="crumb.reason"
              >
                {{ crumb.id }}
              </span>
            }
          </div>
        }

        <!-- Title: the card's keyboard open target (Enter opens, Space
             toggles selection) and its roving focus root. The clamp lives on
             an inner span: line-clamp sets overflow:hidden, and on the button
             itself it clipped the text to the button's corner radius — a pill
             (--rounded-btn: 2rem) in the light themes, which cut the first
             glyph of each line. -->
        <div class="flex min-w-0 flex-col gap-0.5">
          <button
            type="button"
            class="!static rounded-sm text-left text-[13px] font-semibold leading-[1.35] tracking-[-0.005em] text-base-content after:absolute after:inset-0 after:rounded-box focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
            [attr.tabindex]="rovingTabIndex()"
            [attr.data-task-id]="task().id"
            [attr.aria-label]="'Open task ' + task().id + ': ' + task().title"
            data-testid="task-card-open"
            (click)="onCardClick($event)"
            (keydown.enter)="onCardEnter($event)"
            (keydown.space)="onCardSpace($event)"
          >
            <span class="line-clamp-3" data-testid="task-card-title">{{
              task().title
            }}</span>
          </button>
          <span
            class="truncate font-mono text-[11px] text-base-content-muted"
            [title]="task().folderName"
          >
            {{ task().folderName }}/
          </span>
        </div>

        <!-- Meta row: type, estimate, executor, duplicate, merged (git), and
             archived marker (0e.7; design-spec §3.3). -->
        <div class="flex flex-wrap items-center gap-1 min-w-0">
          <ptah-task-card-badges
            [type]="task().type"
            [estimate]="task().estimate"
            [executor]="task().executor"
            [duplicates]="task().duplicates"
            [mergedEvidence]="task().mergedEvidence"
          />
          @if (isArchived()) {
            <span
              ptahBadge
              tone="neutral"
              appearance="outline"
              size="xs"
              class="gap-0.5 text-base-content"
              role="note"
              data-testid="task-card-archived"
              title="Retired: hidden from the board unless Show archived is on. task.md stays in .ptah/specs."
              aria-label="archived. Retired: hidden from the board unless Show archived is on. task.md stays in .ptah/specs."
            >
              <lucide-angular
                [img]="ArchiveIcon"
                class="w-2.5 h-2.5 shrink-0"
                aria-hidden="true"
              />
              archived
            </span>
          }
        </div>

        <!-- Worktree markers (0f.1, 0f.2; design-spec 3.4). Neutral outline
             badges, non-interactive: info ink fails AA on the hover surface.
             A sibling row names the branch it lives on; an open row with
             copies elsewhere says how many. The title, repeated as the
             accessible name, says where and what the card's actions act on. -->
        @if (worktreeBadge() || siblingCopiesBadge()) {
          <div
            class="flex flex-wrap items-center gap-1 min-w-0"
            data-testid="task-card-worktree-row"
          >
            @if (worktreeBadge(); as badge) {
              <span
                ptahBadge
                tone="neutral"
                size="xs"
                appearance="outline"
                class="gap-0.5 max-w-full text-base-content"
                role="note"
                data-testid="task-card-worktree"
                [title]="badge.title"
                [attr.aria-label]="badge.title"
              >
                <lucide-angular
                  [img]="GitBranchIcon"
                  class="w-2.5 h-2.5 shrink-0"
                  aria-hidden="true"
                />
                <span class="ptah-badge-text font-mono" aria-hidden="true">{{
                  badge.text
                }}</span>
              </span>
            }
            @if (siblingCopiesBadge(); as badge) {
              <span
                ptahBadge
                tone="neutral"
                size="xs"
                appearance="outline"
                class="gap-0.5 text-base-content"
                role="note"
                data-testid="task-card-sibling-copies"
                [title]="badge.title"
                [attr.aria-label]="badge.title"
              >
                <lucide-angular
                  [img]="CopyIcon"
                  class="w-2.5 h-2.5 shrink-0"
                  aria-hidden="true"
                />
                <span aria-hidden="true"
                  >also in
                  <span
                    class="tabular-nums"
                    data-testid="task-card-sibling-copies-count"
                    >{{ badge.count }}</span
                  >
                  {{ badge.count === 1 ? 'worktree' : 'worktrees' }}</span
                >
              </span>
            }
          </div>
        }

        <!-- Label chips. Colour is hashed from the label text and is never the
             sole carrier of meaning — every chip renders the text the author
             typed, verbatim, as an interpolation (NFR-4 / NFR-13).

             Bounded on both axes, because the board has exactly ONE column
             width (16rem) and no wider layout to fall back on: each chip is
             capped and truncated so one long unbroken label cannot escape the
             card, and the count is capped so a heavily-labelled task cannot
             push the card to twice the height of its neighbours. -->
        @if (task().labels.length > 0) {
          <div
            class="flex items-center flex-wrap gap-1 min-w-0"
            data-testid="task-card-labels"
          >
            @for (label of visibleLabels(); track $index) {
              <span
                ptahBadge
                tone="neutral"
                size="xs"
                class="border font-medium text-[11px] max-w-[9rem] min-w-[1.5rem] text-center"
                [class]="chipClass(label)"
                [title]="'Label: ' + label"
              >
                <!-- The text sits in a .ptah-badge-text child: direct text in
                     the inline-flex badge clips without an ellipsis. flex-1
                     lets text-center centre a short label in the 1.5rem
                     floor; a long one ends in an ellipsis on the right. -->
                <span class="ptah-badge-text flex-1">{{ label }}</span>
              </span>
            }
            @if (hiddenLabels().length > 0) {
              <span
                ptahBadge
                tone="neutral"
                size="xs"
                class="font-normal tabular-nums"
                [title]="hiddenLabelsTitle()"
                [attr.aria-label]="hiddenLabelsTitle()"
                data-testid="task-card-labels-overflow"
              >
                +{{ hiddenLabels().length }}
              </span>
            }
          </div>
        }

        <!-- Stats strip: sub-task ring, dependency and relation counts. Rendered
             only when one of them has data, so a bare card keeps its four
             blocks and gains no row of zeros. -->
        @if (hasStats()) {
          <ptah-task-card-stats
            [rollup]="childRollup()"
            [rollupActionTitle]="rollupActionTitle()"
            [dependsOn]="task().dependsOn"
            [relatesTo]="task().relatesTo"
            [tabIndex]="rovingTabIndex()"
            (filterChildren)="filterChildren.emit(task().id)"
          />
        }

        <!-- Linked sessions (TASK_2026_580). Line 1: one live-phase dot per
             session (capped, then "+N"), and the count. Line 2: every phase
             in words, wrapping instead of truncating, so phase is never
             carried by colour alone (WCAG 1.4.1) at the 240px card width. The
             PR link sits beside both lines. Absent when the task has no
             linked session or the host has no organization store (VS Code).
             The note's name repeats every session with its phase. -->
        @if (sessions().length > 0) {
          <div
            class="flex items-start gap-1.5 min-w-0 text-[11px] text-base-content"
            data-testid="task-card-sessions"
          >
            <span
              class="flex flex-col gap-0.5 min-w-0 flex-1"
              role="note"
              [attr.aria-label]="sessionsSummary()"
              [title]="sessionsSummary()"
            >
              <span class="flex items-center flex-wrap gap-1 min-w-0">
                <lucide-angular
                  [img]="MessagesSquareIcon"
                  class="w-3 h-3 shrink-0"
                  aria-hidden="true"
                />
                <!-- Every dot carries a base-content/70 ring: 6.18:1 light,
                     7.69:1 dark against the card, so the shape meets 3:1
                     (SC 1.4.11) whatever the phase fill is. -->
                <span
                  class="flex items-center gap-0.5 shrink-0"
                  aria-hidden="true"
                >
                  @for (dot of sessionDots(); track dot.sessionId) {
                    <span
                      class="inline-block w-2.5 h-2.5 rounded-full border border-base-content/70"
                      [class]="dot.dotClass"
                      data-testid="task-card-session-dot"
                      [attr.data-phase]="dot.phase"
                    ></span>
                  }
                </span>
                @if (hiddenSessionCount() > 0) {
                  <span
                    class="tabular-nums shrink-0"
                    data-testid="task-card-session-overflow"
                    [attr.aria-label]="hiddenSessionsLabel()"
                    [title]="hiddenSessionsLabel()"
                  >
                    +{{ hiddenSessionCount() }}
                  </span>
                }
                <span
                  class="tabular-nums whitespace-nowrap shrink-0"
                  aria-hidden="true"
                  data-testid="task-card-session-count"
                >
                  {{ sessionCountLabel() }}
                </span>
              </span>
              <span
                class="flex flex-wrap gap-x-1 min-w-0"
                aria-hidden="true"
                data-testid="task-card-session-phase"
              >
                @for (
                  part of phaseSummary();
                  track part.phase;
                  let last = $last
                ) {
                  <span class="whitespace-nowrap"
                    >{{ part.text }}{{ last ? '' : ' ·' }}</span
                  >
                }
              </span>
              @if (todoProgress(); as todos) {
                <!-- Todo completion as a bar: decorative, because the line
                     below states the same count in words and the row's note
                     names every session's progress. -->
                <span
                  class="mt-0.5 block h-1 w-full overflow-hidden rounded-full bg-base-content/15"
                  aria-hidden="true"
                  data-testid="task-card-session-todos-bar"
                >
                  <span
                    class="block h-full rounded-full bg-state-done"
                    [style.width.%]="todos.percent"
                  ></span>
                </span>
                <span
                  class="truncate tabular-nums text-base-content-muted"
                  aria-hidden="true"
                  data-testid="task-card-session-todos"
                  >Todos {{ todos.count
                  }}{{ todos.active ? ' · ' + todos.active : '' }}</span
                >
              }
            </span>
            <!-- 24x24 minimum (SC 2.5.8). Underlined base-content text, so it
                 reads as a link by shape and passes contrast on every theme. -->
            @if (firstPr(); as pr) {
              <a
                class="link inline-flex items-center justify-center gap-0.5 min-h-6 min-w-6 px-1 shrink-0 rounded text-base-content tabular-nums focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-base-content"
                [href]="pr.url"
                target="_blank"
                rel="noopener noreferrer"
                [attr.tabindex]="rovingTabIndex()"
                [attr.aria-label]="pr.title"
                [title]="pr.title"
                data-testid="task-card-session-pr"
                (click)="$event.stopPropagation()"
              >
                <lucide-angular
                  [img]="GitPullRequestIcon"
                  class="w-3 h-3"
                  aria-hidden="true"
                />
                {{ pr.label }}
              </a>
            }
          </div>
        }

        <!-- Actions: agent-managed worktree isolation toggle + Start. Only
             backlog and blocked tasks are startable. Every other card has no
             footer: the status pill in the header already names its status.
             Fits a 190px body: Isolate (~62px) + gap + Start/assign (~96px).
             Start/assign never shrinks; the Isolate label is the item that
             gives way (min-w-0, truncating word), so the assign button is
             never pushed past the card edge. -->
        @if (canStart()) {
          <div
            class="flex items-center justify-between gap-2 border-t border-surface-border pt-2"
            data-testid="task-card-actions"
          >
            <label
              class="flex min-w-0 items-center gap-1"
              [class.cursor-pointer]="!isSibling()"
              [class.cursor-not-allowed]="isSibling()"
              [class.opacity-60]="isSibling()"
              [title]="
                isSibling()
                  ? siblingStartDisabledReason
                  : 'Run implementation in an isolated git worktree — the agent delegates file-editing work to worktree-isolated subagents, keeping changes off the main working tree until reviewed'
              "
            >
              <input
                type="checkbox"
                ptahToggle
                size="xs"
                [attr.tabindex]="rovingTabIndex()"
                [checked]="isolate()"
                [disabled]="isSibling()"
                [attr.aria-describedby]="
                  isSibling() ? siblingStartReasonId : null
                "
                (click)="$event.stopPropagation()"
                (change)="onIsolateToggle($event)"
                aria-label="Run implementation in an isolated git worktree"
              />
              <span class="truncate text-[11px] text-base-content"
                >Isolate</span
              >
            </label>
            <div
              class="join shrink-0"
              data-testid="task-card-start-group"
              [attr.title]="isSibling() ? siblingStartDisabledReason : null"
            >
              <button
                type="button"
                ptahButton
                variant="secondary"
                size="xs"
                class="join-item gap-1"
                [attr.tabindex]="rovingTabIndex()"
                [disabled]="isSibling()"
                [attr.title]="isSibling() ? siblingStartDisabledReason : null"
                [attr.aria-describedby]="
                  isSibling() ? siblingStartReasonId : null
                "
                (click)="$event.stopPropagation(); onStart()"
                [attr.aria-label]="'Start task ' + task().id"
              >
                <lucide-angular [img]="PlayIcon" class="w-3 h-3" />
                Start
              </button>
              <div class="dropdown dropdown-end">
                <button
                  type="button"
                  ptahButton
                  variant="secondary"
                  size="xs"
                  class="join-item px-0"
                  [attr.tabindex]="rovingTabIndex()"
                  [disabled]="isSibling()"
                  [attr.aria-label]="
                    'Assign task ' + task().id + ' to an agent'
                  "
                  [attr.aria-describedby]="
                    isSibling() ? siblingStartReasonId : null
                  "
                  [title]="
                    isSibling()
                      ? siblingStartDisabledReason
                      : 'Assign to agent…'
                  "
                  (click)="$event.stopPropagation()"
                >
                  <lucide-angular [img]="UserIcon" class="w-3 h-3" />
                </button>
                @if (!isSibling()) {
                  <ul
                    [attr.tabindex]="rovingTabIndex()"
                    class="dropdown-content menu menu-xs z-30 mt-1 w-64 rounded-box border border-surface-border bg-surface-2 p-1 shadow-[var(--elev-shadow-raised)]"
                    aria-label="Available task agents"
                  >
                    @if (orchestratorAgents().length > 0) {
                      <li class="menu-title px-2 py-1 text-[10px]">
                        Orchestrator
                      </li>
                      @for (target of orchestratorAgents(); track target.id) {
                        <li>
                          <button
                            type="button"
                            [attr.tabindex]="rovingTabIndex()"
                            [title]="target.description ?? target.name"
                            (click)="$event.stopPropagation(); onStart(target)"
                          >
                            {{ target.name }}
                          </button>
                        </li>
                      }
                    }
                    @if (specialistAgents().length > 0) {
                      <li class="menu-title px-2 py-1 text-[10px]">
                        Specialists
                      </li>
                      @for (target of specialistAgents(); track target.id) {
                        <li>
                          <button
                            type="button"
                            [attr.tabindex]="rovingTabIndex()"
                            [title]="target.description ?? target.name"
                            (click)="$event.stopPropagation(); onStart(target)"
                          >
                            {{ target.name }}
                          </button>
                        </li>
                      }
                    }
                    @if (laneAgents().length > 0) {
                      <li class="menu-title px-2 py-1 text-[10px]">
                        CLI lanes
                      </li>
                      @for (target of laneAgents(); track target.id) {
                        <li>
                          <button
                            type="button"
                            [attr.tabindex]="rovingTabIndex()"
                            [title]="target.description ?? target.name"
                            (click)="$event.stopPropagation(); onStart(target)"
                          >
                            {{ target.name }}
                          </button>
                        </li>
                      }
                    }
                  </ul>
                }
              </div>
            </div>
          </div>

          @if (isSibling()) {
            <p
              [id]="siblingStartReasonId"
              class="text-[10px] leading-tight text-base-content-muted mt-0.5"
              data-testid="task-card-start-disabled-reason"
            >
              {{ siblingStartDisabledReason }}
            </p>
          }

          <!-- Isolation hint (F-D1): the agent isolates its own implementation
               work in a worktree inside the workspace — the host creates nothing. -->
          @if (isolate() && !isSibling()) {
            <p class="text-[10px] leading-tight text-base-content-muted mt-0.5">
              The agent isolates implementation in a dedicated git worktree,
              keeping changes off the main working tree until reviewed.
            </p>
          }
        }
      </div>
    </article>
  `,
})
export class TaskCardComponent {
  public readonly task = input.required<TaskSpecSummary>();
  /**
   * This card is the one the DETAIL PANEL is open on.
   *
   * Not the same thing as {@link checked}, and the two are deliberately not
   * merged: `selected` means "you are reading this", `checked` means "a bulk
   * action would write this". A card can be either, both, or neither, and the
   * card renders them differently because confusing them is how a user comes to
   * believe that opening a task put it in the selection.
   */
  public readonly selected = input(false);
  /** This card is in the MULTI-SELECTION (FR-C4.1). See {@link selected}. */
  public readonly checked = input(false);
  /** A bulk write covering this card is in flight right now (FR-C4.11). */
  public readonly pending = input(false);
  /**
   * How the last bulk run left this task, or `null` if it was not in one (or
   * it succeeded, in which case the card is no longer selected and there is
   * nothing to explain). See {@link TaskBulkOutcome}.
   */
  public readonly bulkOutcome = input<TaskBulkOutcome | null>(null);
  /**
   * Whether this card is the board's ONE roving tab stop (FR-C7.1).
   *
   * Fed board → column → card. `TaskBoardComponent` guarantees exactly one
   * card carries `true` whenever the board holds any task, so a board rendered
   * with a filter that hides the previously-focused card still has a way in
   * from the keyboard.
   *
   * ## What the roving treatment actually covers
   *
   * Every focusable node in this template, not just the root. The card root is
   * a `role="button"` that CONTAINS the status-menu trigger, its menu, the
   * parent crumb, the child rollup, the isolate toggle and Start — six
   * focusable descendants. Roving the root alone would leave all six of them in
   * the tab order on all 181 cards, which is the defect this input exists to
   * close rather than a smaller version of the same problem.
   */
  public readonly focused = input(false);
  /** Cached assignment roster supplied by the Tasks surface. */
  public readonly agentTargets = input<readonly TaskAgentTarget[]>([]);
  /**
   * The derived board graph, for the two facts a card cannot know about itself:
   * whether its declared `parent` claim was honoured, and how many children
   * claim IT.
   *
   * Optional and defaulted to `null` so the card stays usable standalone. With
   * no graph the card renders the declared parent as a non-navigable value with
   * a stated reason and renders no rollup — it never guesses, and it never
   * offers an affordance it cannot honour.
   */
  public readonly graph = input<TaskGraph | null>(null);

  public readonly selectTask = output<string>();
  /**
   * Space was pressed on the card itself — toggle its selection (FR-C7.2).
   *
   * Distinct from {@link selectTask}, which always opens. The host now maps it
   * onto the multi-selection: Space adds or removes this card from the set that
   * a bulk action would write, and opens nothing. FR-C4's model re-pointed the
   * reducer for this event; this component did not change to carry it, which is
   * what the event being "Space happened on this card" rather than "close the
   * panel" bought.
   */
  public readonly toggleTask = output<string>();
  /**
   * A multi-selection gesture: the checkbox, Ctrl-click, or Shift-click
   * (FR-C4.1–4.2).
   *
   * Separate from {@link toggleTask}, which is the keyboard's Space and carries
   * no modifier information, and from {@link selectTask}, which opens the
   * detail panel. Three events because there are three distinct intents.
   */
  public readonly selectionToggle = output<TaskSelectionToggle>();
  public readonly statusChange = output<TaskStatusChange>();
  public readonly startTask = output<TaskStartRequest>();
  /**
   * The child rollup was activated: narrow the board to THIS task's sub-tasks
   * (FR-B3.3). Carries this task's id — the PARENT — because that is what the
   * shared `childrenOf` facet is keyed by.
   */
  public readonly filterChildren = output<string>();
  /** Emitted when the user picks "Restore from archive" in the status menu (0e.9). */
  public readonly restoreTask = output<string>();

  /** Local UI state: whether the Start action should request isolation. */
  public readonly isolate = signal(false);
  /** True while a restore RPC triggered from this card is in flight. */
  protected readonly restoring = signal(false);

  private readonly sessionLinks = inject(TaskSessionLinksService);
  private readonly store = tryInjectTasksStore();

  public constructor() {
    inject(DestroyRef).onDestroy(this.sessionLinks.retain());
  }

  /** This task's linked sessions, primary first and then newest. */
  protected readonly sessions = computed<readonly TaskLinkedSession[]>(() =>
    this.sessionLinks.linksFor(this.task().id),
  );

  protected readonly sessionDots = computed(() =>
    this.sessions()
      .slice(0, MAX_SESSION_DOTS)
      .map((session) => {
        const phase = session.livePhase ?? 'none';
        return {
          sessionId: session.sessionId,
          phase,
          dotClass: SESSION_PHASE_DOT_CLASSES[phase],
        };
      }),
  );

  protected readonly sessionCountLabel = computed(() => {
    const count = this.sessions().length;
    return count === 1 ? '1 session' : `${count} sessions`;
  });

  /** Sessions past the dot cap, shown as "+N". */
  protected readonly hiddenSessionCount = computed(() =>
    Math.max(0, this.sessions().length - MAX_SESSION_DOTS),
  );

  protected readonly hiddenSessionsLabel = computed(() => {
    const hidden = this.hiddenSessionCount();
    return hidden === 1
      ? '1 more session not shown as a dot'
      : `${hidden} more sessions not shown as dots`;
  });

  /**
   * Every phase present, written out: "running" for one session, otherwise
   * "1 failed", "2 running", … in {@link SESSION_PHASE_ORDER}. This line wraps
   * rather than truncates, so it is the visible, colour-free statement of
   * phase for every session, not only the first.
   */
  protected readonly phaseSummary = computed(() => {
    const sessions = this.sessions();
    const counts = new Map<SessionTurnPhase | 'none', number>();
    for (const session of sessions) {
      const phase = session.livePhase ?? 'none';
      counts.set(phase, (counts.get(phase) ?? 0) + 1);
    }
    return SESSION_PHASE_ORDER.filter((phase) => counts.has(phase)).map(
      (phase) => ({
        phase,
        text:
          sessions.length === 1
            ? SESSION_PHASE_LABELS[phase]
            : `${counts.get(phase)} ${SESSION_PHASE_LABELS[phase]}`,
      }),
    );
  });

  /** The sessions row's accessible name: every session with its phase. */
  protected readonly sessionsSummary = computed(() => {
    const sessions = this.sessions();
    if (sessions.length === 0) return '';
    const noun = sessions.length === 1 ? 'linked session' : 'linked sessions';
    const items = sessions
      .map(
        (session) =>
          `${session.name || 'Untitled session'}, ${SESSION_PHASE_LABELS[session.livePhase ?? 'none']}${todoSummary(session)}`,
      )
      .join('; ');
    return `${sessions.length} ${noun}: ${items}`;
  });

  /**
   * Todo progress of the first session that reported any, in session order
   * (primary first). The row's accessible name carries every session's.
   */
  protected readonly todoProgress = computed(() => {
    for (const session of this.sessions()) {
      const todos = session.todos;
      if (!todos || todos.total <= 0) continue;
      return {
        count: `${todos.done}/${todos.total}`,
        percent: Math.max(
          0,
          Math.min(100, Math.round((todos.done / todos.total) * 100)),
        ),
        active: todos.inProgress,
      };
    }
    return null;
  });

  /** The first http(s) PR link across the sessions, in session order. */
  protected readonly firstPr = computed(() => {
    for (const session of this.sessions()) {
      const link = session.prLinks.find((candidate) =>
        HTTP_URL.test(candidate.url),
      );
      if (!link) continue;
      const label = link.number !== null ? `#${link.number}` : 'PR';
      const repo = link.repo ? ` in ${link.repo}` : '';
      const state = link.state ? `, ${link.state}` : '';
      return {
        url: link.url,
        label,
        title: `Open pull request ${label}${repo}${state} in the browser`,
      };
    }
    return null;
  });

  /**
   * `0` on the focused card, `-1` on every other — bound to the root AND to
   * each focusable descendant. See {@link focused}.
   */
  protected readonly rovingTabIndex = computed(() => (this.focused() ? 0 : -1));

  protected readonly statusOptions = computed(() => TASK_STATUSES);
  /**
   * How many label chips a card shows before rolling the rest into `+N`.
   *
   * Three, because the lane is at least 240px wide and a chip caps at 9rem: three
   * chips wrap to at most two lines, which is the most the card can spend on
   * labels without dominating the title. This is a presentation cap only —
   * nothing is hidden from the data, and the overflow chip names every label it
   * stands for.
   */
  private static readonly MAX_VISIBLE_LABELS = 3;

  protected readonly visibleLabels = computed(() =>
    this.task().labels.slice(0, TaskCardComponent.MAX_VISIBLE_LABELS),
  );

  protected readonly hiddenLabels = computed(() =>
    this.task().labels.slice(TaskCardComponent.MAX_VISIBLE_LABELS),
  );

  protected readonly hiddenLabelsTitle = computed(() => {
    const hidden = this.hiddenLabels();
    return hidden.length === 0
      ? ''
      : `${hidden.length} more label(s): ${hidden.join(', ')}`;
  });

  /** Whether the stats strip has any cell to render. */
  protected readonly hasStats = computed(() =>
    hasTaskCardStats({
      rollup: this.childRollup(),
      dependsOn: this.task().dependsOn,
      relatesTo: this.task().relatesTo,
    }),
  );

  /** Whether the header shows an updated age (the date parses). */
  protected readonly hasAge = computed(() =>
    hasUpdatedAge(this.task().updated),
  );

  /**
   * Child counts for this task, or `null` when it has none.
   *
   * Read out of the graph's rollup, which is itself read out of every CHILD's
   * frontmatter — so a parent card gaining a rollup involves no write to the
   * parent's carrier (FR-B3.2). Only parents that HAVE children appear in the
   * map, so `null` is the exact "render nothing" case (plan §6.7).
   */
  protected readonly childRollup = computed<TaskChildRollup | null>(
    () => this.graph()?.rollup.get(this.task().id) ?? null,
  );

  protected readonly rollupTitle = computed(() => {
    const rollup = this.childRollup();
    if (rollup === null) return '';
    return `Sub-tasks: ${rollup.done} done · ${rollup.open} open · ${rollup.cancelled} cancelled (${rollup.total} total)`;
  });

  /**
   * The rollup's accessible name and tooltip.
   *
   * It states the counts AND what activating it does. A control named only by
   * its value tells a screen-reader user what it says and nothing about what
   * pressing it will do to the board.
   */
  protected readonly rollupActionTitle = computed(() => {
    const rollup = this.childRollup();
    if (rollup === null) return '';
    return `${this.rollupTitle()} — show only these sub-tasks`;
  });

  /**
   * The declared parent, plus whether the graph honoured the claim.
   *
   * `null` when no `parent` key was declared — absent renders nothing, with no
   * "no parent" placeholder (plan §6.7). When the claim was refused the reason
   * comes from the task's OWN parent validation issue, so the card repeats the
   * backend's sentence rather than inventing a second, drift-prone one.
   *
   * `ariaLabel` carries the id AND the reason on the refused branch. A `title`
   * alone does not discharge "disabled with a stated reason": it needs a mouse
   * and a hover, so keyboard and screen-reader users get the bare id with no
   * explanation at all. Naming the wrapper instead of adding `tabindex` keeps
   * the reason reachable without spending a tab stop per card — the board is
   * meant to become ONE tab stop under FR-C7, and 181 new ones would be a
   * regression that batch then has to undo.
   */
  protected readonly parentCrumb = computed<{
    readonly id: string;
    readonly navigable: boolean;
    readonly reason: string;
    readonly ariaLabel: string;
  } | null>(() => {
    const task = this.task();
    const parent = task.parent;
    if (parent === undefined || parent.length === 0) return null;

    const refused = (reason: string) => ({
      id: parent,
      navigable: false,
      reason,
      ariaLabel: `Parent ${parent}, not linked. ${reason}`,
    });

    const graph = this.graph();
    if (graph === null) {
      return refused(
        'The board index is not available here, so the parent cannot be opened from this card.',
      );
    }
    if (graph.effectiveParent.get(task.id) === parent) {
      return { id: parent, navigable: true, reason: '', ariaLabel: '' };
    }
    const issue = task.validationIssues.find(
      (candidate) => candidate.field === 'parent',
    );
    return refused(
      issue?.message ??
        `The parent claim '${parent}' was not honoured, so there is nothing to open.`,
    );
  });

  /** True when the task carries the reserved `archived` label (0e.7). */
  protected readonly isArchived = computed(
    () => this.task().archived === true,
  );

  /**
   * "Replaced by <id>" crumb (0e.7; design-spec §3.3). Navigable when the
   * target exists in the board graph (or when no graph was supplied in
   * standalone rendering); non-interactive with a reason when dangling.
   */
  protected readonly supersededByCrumb = computed<{
    readonly id: string;
    readonly navigable: boolean;
    readonly reason: string;
    readonly ariaLabel: string;
  } | null>(() => {
    const task = this.task();
    const id = task.supersededBy?.trim();
    if (!id) return null;
    const graph = this.graph();
    if (graph === null || graph.byId.has(id)) {
      return { id, navigable: true, reason: '', ariaLabel: '' };
    }
    const issue = task.validationIssues.find(
      (candidate) => candidate.field === 'superseded_by',
    );
    const reason =
      issue?.message ??
      `Task '${id}' does not exist in this workspace, so there is nothing to open.`;
    return {
      id,
      navigable: false,
      reason,
      ariaLabel: `Replaced by ${id}, not found. ${reason}`,
    };
  });

  /** Only backlog / blocked are startable — see `isStartableStatus`. */
  protected readonly canStart = computed(() =>
    isStartableStatus(this.task().status),
  );
  /** True when this card's row lives in a sibling worktree rather than the open root. */
  protected readonly isSibling = computed(
    () => this.task().worktree !== undefined,
  );
  protected readonly siblingStartDisabledReason = SIBLING_START_DISABLED_REASON;
  protected readonly siblingStartReasonId = `ptah-task-card-start-reason-${nextStartReasonId++}`;
  protected readonly siblingRestoreDisabledReason =
    SIBLING_RESTORE_DISABLED_REASON;
  protected readonly siblingRestoreReasonId = `ptah-task-card-restore-reason-${nextRestoreReasonId++}`;
  protected readonly pendingRestoreReasonId = `ptah-task-card-restore-pending-${nextRestoreReasonId++}`;
  /** Outstanding committed-but-unmerged restore receipt for this open-root archived card. */
  protected readonly pendingRestoreReceipt = computed<TaskRestoreReceipt | null>(
    () => {
      if (this.isSibling() || !this.isArchived() || this.store === null) {
        return null;
      }
      return this.store.restoreReceipt?.(this.task().id) ?? null;
    },
  );
  protected readonly restoreButtonTitle = computed<string | null>(() => {
    if (this.isSibling()) return this.siblingRestoreDisabledReason;
    const receipt = this.pendingRestoreReceipt();
    if (receipt !== null) {
      return `Restore committed on ${receipt.targetBranch} — pending merge.`;
    }
    return null;
  });
  protected readonly restoreDescribedBy = computed<string | null>(() => {
    if (this.isSibling()) return this.siblingRestoreReasonId;
    if (this.pendingRestoreReceipt() !== null) {
      return this.pendingRestoreReasonId;
    }
    return null;
  });
  protected readonly orchestratorAgents = computed(() =>
    this.agentTargets().filter((target) => target.category === 'orchestrator'),
  );
  protected readonly specialistAgents = computed(() =>
    this.agentTargets().filter((target) => target.category === 'specialist'),
  );
  protected readonly laneAgents = computed(() =>
    this.agentTargets().filter((target) => target.category === 'lane'),
  );

  protected readonly AlertTriangleIcon = AlertTriangle;
  protected readonly ArchiveIcon = Archive;
  protected readonly MoreVerticalIcon = MoreVertical;
  protected readonly UserIcon = User;
  protected readonly PlayIcon = Play;
  protected readonly CornerLeftUpIcon = CornerLeftUp;
  protected readonly CircleXIcon = CircleX;
  protected readonly CircleDashedIcon = CircleDashed;
  protected readonly MessagesSquareIcon = MessagesSquare;
  protected readonly GitPullRequestIcon = GitPullRequest;
  protected readonly GitBranchIcon = GitBranch;
  protected readonly CopyIcon = Copy;

  /**
   * The sibling-row marker (0f.1): set only when the row lives in another
   * worktree. The badge shows the branch, or the worktree folder name when
   * the worktree has a detached HEAD.
   */
  protected readonly worktreeBadge = computed<{
    readonly text: string;
    readonly title: string;
  } | null>(() => {
    const worktree = this.task().worktree;
    if (worktree === undefined) return null;
    const where =
      worktree.branch === null
        ? `Lives in worktree ${worktree.path} (detached HEAD).`
        : `Lives in worktree ${worktree.path} on branch ${worktree.branch}.`;
    return {
      text: worktree.branch ?? worktreeFolderName(worktree.path),
      title: `${where} Opening, editing and status changes act on that worktree.`,
    };
  });

  /**
   * The "also in N worktrees" badge (0f.2): the open-root row of a task that
   * other worktrees also hold. The title lists every copy.
   */
  protected readonly siblingCopiesBadge = computed<{
    readonly count: number;
    readonly title: string;
  } | null>(() => {
    const copies = this.task().siblingCopies ?? [];
    if (copies.length === 0) return null;
    const places = copies
      .map((copy) =>
        copy.branch === null
          ? `${copy.path} (detached HEAD)`
          : `${copy.path} (branch ${copy.branch})`,
      )
      .join('; ');
    const lead =
      copies.length === 1
        ? `A copy also exists in ${places}.`
        : `Copies also exist in: ${places}.`;
    const worktree = this.task().worktree;
    const shown =
      worktree === undefined
        ? 'the copy in this checkout'
        : `the copy in ${worktree.path}`;
    return {
      count: copies.length,
      title: `${lead} This card shows ${shown}.`,
    };
  });

  protected statusLabel(status: TaskStatus): string {
    return TASK_STATUS_LABELS[status];
  }

  /** Hashed chip classes for one label — see `labelChipClass`. */
  protected chipClass(label: string): string {
    return labelChipClass(label);
  }

  protected onIsolateToggle(event: Event): void {
    if (this.isSibling()) return;
    this.isolate.set((event.target as HTMLInputElement).checked);
  }

  /**
   * The checkbox's accessible name — and it names the ACTION, not the state.
   *
   * "Select TASK_2026_181" on a checked box would be wrong, and a bare
   * "Select" would be one of 181 identical controls to anyone navigating by
   * name. The checked state is already announced by the control's role, so the
   * name only has to say which task and which direction.
   */
  /**
   * The outcome badge's full sentence. It states what happened AND what is
   * true now, because the badge text alone ("not attempted") does not say that
   * the task is still selected and still waiting.
   */
  protected readonly outcomeTitle = computed(() => {
    const outcome = this.bulkOutcome();
    if (outcome === null) return '';
    if (outcome === 'failed') {
      return `The last bulk change was refused for ${this.task().id}. It is still selected — see the summary above for the reason.`;
    }
    return this.task().worktree === undefined
      ? `The last bulk change never reached ${this.task().id} — it was cancelled first, so nothing was written. It is still selected.`
      : `The last bulk change skipped ${this.task().id} — it lives in another worktree and bulk changes only write this checkout, so nothing was written. It is still selected.`;
  });

  protected readonly selectAriaLabel = computed(() =>
    this.checked()
      ? `Deselect task ${this.task().id}`
      : `Select task ${this.task().id}`,
  );

  /**
   * A click on the checkbox is always a selection gesture, never an open.
   *
   * `stopPropagation` keeps it off the card root's handler — without it the
   * detail panel would open every time somebody ticked a box, which is the
   * precise conflation `checked` and `selected` exist to keep apart.
   */
  protected onCheckboxClick(event: MouseEvent): void {
    event.stopPropagation();
    this.selectionToggle.emit({
      taskId: this.task().id,
      range: event.shiftKey,
    });
  }

  /**
   * A click on the card body: open it, unless a modifier says otherwise.
   *
   * Ctrl/Cmd-click toggles the selection and Shift-click extends it — the two
   * gestures every list in every desktop application has used for thirty years.
   * A plain click still opens the detail panel, so nothing a user already knew
   * about this board has changed.
   *
   * The modifier branch does NOT open the panel as well. Doing both would mean
   * a Ctrl-click that adds a card to a twelve-task selection also throws the
   * detail panel open over it, which is neither of the two things the user
   * asked for.
   */
  protected onCardClick(event: MouseEvent): void {
    if (
      event.target instanceof Element &&
      event.target.closest('[data-testid="task-card-actions"]') !== null
    ) {
      return;
    }
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      event.preventDefault();
      this.selectionToggle.emit({
        taskId: this.task().id,
        range: event.shiftKey,
      });
      return;
    }
    this.selectTask.emit(this.task().id);
  }

  /**
   * Enter on the CARD opens it (FR-C7.2).
   *
   * ## The guard is the whole point of this method
   *
   * The card root is a `role="button"` wrapping four-to-six real `<button>`
   * descendants. Each of those stops the `click` it produces — but a keyboard
   * activation is a `keydown` that bubbles to this handler FIRST and then, in a
   * real browser, a synthesised `click` that the descendant stops. So before
   * this guard existed, pressing Enter on the child rollup narrowed the board
   * to that parent's sub-tasks (which excludes the parent) AND opened the
   * detail panel for the now-invisible parent, from one keypress.
   *
   * `event.target !== event.currentTarget` is the exact test: `currentTarget`
   * is this root div for the duration of the dispatch, and `target` is whatever
   * the user was actually on. A descendant's activation therefore leaves this
   * handler without doing anything, and the descendant's own handler is left to
   * do its one job.
   *
   * This defect predates the child rollup — Batch 3 established the pattern and
   * every button added since inherited it. The `.click()`-driven assertion that
   * covered the rollup proved only the MOUSE path; the keyboard path is
   * asserted in `task-card.component.spec.ts` alongside this.
   */
  protected onCardEnter(event: Event): void {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    this.selectTask.emit(this.task().id);
  }

  /** Space on the CARD toggles its selection (FR-C7.2). Same guard, same why. */
  protected onCardSpace(event: Event): void {
    if (event.target !== event.currentTarget) return;
    // Unconditional: a Space that reaches a card must never also scroll the
    // column, whether or not it ends up toggling anything.
    event.preventDefault();
    this.toggleTask.emit(this.task().id);
  }

  protected onStatusPick(status: TaskStatus): void {
    if (status === this.task().status) return;
    this.statusChange.emit({ taskId: this.task().id, status });
  }

  protected onRestore(): void {
    if (!this.isArchived() || this.isSibling() || this.restoring()) return;
    const id = this.task().id;
    this.restoreTask.emit(id);
    if (this.store !== null) {
      this.restoring.set(true);
      void this.store.restoreTask(id).finally(() => {
        this.restoring.set(false);
      });
    }
  }

  protected onStart(targetAgent?: TaskAgentTarget): void {
    if (this.isSibling()) return;
    this.startTask.emit({
      taskId: this.task().id,
      isolate: this.isolate(),
      targetAgent,
    });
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
