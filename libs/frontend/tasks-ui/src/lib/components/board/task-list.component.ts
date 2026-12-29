import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterEveryRender,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleX,
  Clock,
  GitBranch,
  ListTree,
  LucideAngularModule,
  MoreVertical,
  Play,
  Plus,
  User,
} from 'lucide-angular';
import {
  TASK_STATUSES,
  type TaskChildRollup,
  type TaskGraph,
  type TaskSpecSummary,
  type TaskStatus,
} from '@ptah-extension/shared';
import type {
  TaskBoardColumn,
  TaskBulkOutcome,
} from '../../services/tasks-store.service';
import {
  TASK_ESTIMATE_LABELS,
  TASK_STATUS_LABELS,
  isStartableStatus,
  labelChipClass,
} from '../../task-presentation';
import { siblingTaskStartReason } from '../../task-worktree-presentation';
import { isTextEntryTarget } from '../keyboard-target';
import type {
  TaskSelectionToggle,
  TaskStatusChange,
} from './task-card.component';
import { TaskWorktreeBadgesComponent } from './task-worktree-badges.component';
import {
  closeDisconnectedTaskActionMenu,
  closeOwnedTaskActionMenu,
  isTaskActionMenuOpen,
  toggleTaskActionMenu,
} from './task-action-menu';
import type {
  TaskAgentTarget,
  TaskStartRequest,
} from '../../types/task-agent.types';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahIconButtonDirective,
  PtahMeterComponent,
} from '@ptah-extension/ui';

/** One status group, resolved for rendering. */
interface TaskListGroup {
  readonly status: TaskStatus;
  readonly label: string;
  readonly badgeTone: 'neutral' | 'info' | 'warn' | 'err' | 'ok';
  /** The WINDOW — what actually renders. See {@link PAGE_SIZE}. */
  readonly tasks: readonly TaskSpecSummary[];
  /** How many this group holds after filtering, before windowing. */
  readonly matched: number;
  readonly shown: number;
  readonly total: number;
  /** How many of this status the active filter is hiding. */
  readonly hidden: number;
  /** Matched but not rendered yet — the "show more" remainder. */
  readonly windowed: number;
  readonly countTitle: string;
  readonly collapsed: boolean;
  /**
   * This group's status is startable (backlog / blocked) — the row shows its
   * launch controls. Every other status hides them; see `isStartableStatus`.
   */
  readonly startable: boolean;
}

/**
 * How many rows a group renders before it asks.
 *
 * Windowing, NOT pagination, and the distinction is deliberate: the board
 * already holds every task from one `tasks:board` round trip, so there is no
 * page to fetch and no request to make. This caps what the DOM carries and what
 * the user has to scroll past — on a real board that is 72 done against 7
 * everything-else, and the finished work buries the live work by an order of
 * magnitude.
 *
 * Server-side paging would be the wrong tool at this size: it would put a round
 * trip behind every "show more", and it would break the client-side filter,
 * sort and select-all-matching, all of which reason over the whole set.
 *
 * The cap applies to EVERY group, not just the terminal ones. Done is the only
 * group that exceeds it today, but a group that grows past the fold is the same
 * problem whatever its status, and a rule with an exception is one somebody has
 * to remember.
 */
const PAGE_SIZE = 25;

/**
 * How many label chips a row shows before rolling the rest into `+N`.
 *
 * Three, matching the card. The chips sit on the row's own metadata line, which
 * wraps, so they no longer compete with the title for the same cell — the
 * reason the table layout capped this at one. The overflow chip still names
 * every label it stands for.
 */
const MAX_VISIBLE_LABELS = 3;

/** Module-scoped counter so each list instance builds unique reason ids. */
let nextListInstanceId = 0;

/**
 * TaskListComponent
 *
 * The Tasks surface as ONE vertically-scrolling list of status groups, each a
 * stack of detail rows — the alternative to `TaskBoardComponent`'s six-column
 * Kanban, selected by `TaskViewModeService`.
 *
 * ## It consumes the board model unchanged
 *
 * Same `TaskBoardColumn[]` input, same six outputs, same selection / pending /
 * outcome inputs as the board. The two are interchangeable at the host, which
 * is what keeps `TasksViewComponent`'s wiring one `@if` rather than a fork: a
 * facet added to the filter, or a new bulk state, reaches both layouts without
 * either of them being taught about it.
 *
 * ## A row, not a table row
 *
 * Each task is a three-line block: the id and title, the description, and a
 * wrapping metadata line (type, size, labels, dependencies, executor, updated,
 * sub-task progress). This replaced a fixed-column table, which spent most of
 * its width on columns that were empty for most tasks and clipped the two
 * fields that were not — the title and the description — to one line each.
 * Because the metadata line wraps, the row keeps every field at any pane width
 * instead of dropping columns; nothing renders as an em dash placeholder, an
 * absent field is simply absent.
 *
 * ## Isolation is a menu item, not a per-row toggle
 *
 * The card holds `isolate` as local state that Start then reads. A row has no
 * width to spend on a toggle whose value is invisible until you look at it, and
 * a per-row boolean that survives between clicks is state a user has to
 * remember. The `⋮` menu offers "Start isolated" as a distinct action instead,
 * so the intent is carried by the thing that was clicked.
 *
 * ## The group header pins
 *
 * The group header is `sticky top-0` inside this component's single scroll
 * container, so scrolling three hundred rows never costs the user the status
 * they are looking at — the failure that the Kanban's per-column scroll leaves
 * open once a column is longer than the viewport.
 */
@Component({
  selector: 'ptah-task-list',
  standalone: true,
  imports: [
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahCheckboxDirective,
    PtahIconButtonDirective,
    PtahMeterComponent,
    LucideAngularModule,
    TaskWorktreeBadgesComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block h-full min-h-0',
    '(keydown)': 'onKeyDown($event)',
  },
  template: `
    <div class="h-full overflow-y-auto">
      @for (group of groups(); track group.status) {
        <section [attr.aria-label]="group.label + ' group'">
          <!-- Pinned at top-0 of THIS scroll container. The status a user is
               reading must not leave the screen because the group under it is
               long — that is the whole reason the list groups at all. -->
          <header
            class="surface-1 sticky top-0 z-30 flex min-h-10 items-center gap-2 border-b border-surface-border px-4 py-1 compact:px-3 compact:py-0"
          >
            <button
              type="button"
              class="flex items-center gap-1.5 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content compact:min-h-11 compact:min-w-11"
              [attr.aria-expanded]="!group.collapsed"
              [attr.data-testid]="'task-list-group-' + group.status"
              [title]="
                (group.collapsed ? 'Expand ' : 'Collapse ') + group.label
              "
              (click)="toggleGroup(group.status)"
            >
              <lucide-angular
                [img]="group.collapsed ? ChevronRightIcon : ChevronDownIcon"
                class="h-3 w-3"
                aria-hidden="true"
              />
              <span ptahBadge size="sm" [tone]="group.badgeTone">{{
                group.label
              }}</span>
            </button>
            <!-- Filtered over indexed, on the same rule the Kanban column
                 uses: the second number appears ONLY while a filter is hiding
                 something. -->
            <span
              class="font-mono text-xs tabular-nums text-base-content"
              [attr.data-testid]="'task-list-count-' + group.status"
              [title]="group.countTitle"
            >
              @if (group.hidden > 0) {
                {{ group.matched }} of {{ group.total }}
              } @else {
                {{ group.matched }}
              }
            </span>
            <div class="flex-1"></div>
            <!-- Creates the task IN THIS STATUS, which is why it exists as a
                 per-group control at all. tasks:create carries the status,
                 so the task lands in the group whose button was pressed — a
                 plus that silently dropped everything into Backlog would be an
                 affordance that lies about where it puts things. -->
            <button
              type="button"
              ptahIconButton
              [label]="'New task in ' + group.label"
              size="xs"
              [attr.data-testid]="'task-list-add-' + group.status"
              (click)="createInStatus.emit(group.status)"
            >
              <lucide-angular [img]="PlusIcon" class="h-3 w-3" />
            </button>
          </header>

          @if (!group.collapsed) {
            @if (group.tasks.length === 0) {
              <p
                class="px-3 py-3 text-[11px] text-base-content"
                [attr.data-testid]="'task-list-empty-' + group.status"
              >
                @if (group.hidden > 0) {
                  {{ group.hidden }} hidden by the filter
                } @else {
                  No tasks
                }
              </p>
            } @else {
              <div
                role="list"
                class="divide-y divide-surface-border"
                [attr.aria-label]="group.label + ' tasks'"
              >
                @for (task of group.tasks; track task.id) {
                  @let startDisabledReason =
                    siblingTaskStartReason(task.worktree);
                  <!-- Open and checked are shown on DIFFERENT properties, on
                       the same rule TaskCardComponent documents: a left
                       accent for the task whose detail panel is open, a
                       filled surface for one a bulk write would touch. They
                       are independent, so a row can carry both without
                       either being ambiguous, and the checkbox states the
                       second one redundantly (WCAG 1.4.1).

                       On a phone the row re-flows with CSS only: the title
                       takes the first line, the checkbox, id, status and
                       actions the second, the metadata the last. The after:
                       pseudo-element is the forced break between the second
                       and the last line, and relative keeps the visually
                       hidden metadata inside its own row. -->
                  <div
                    role="listitem"
                    data-testid="task-row"
                    class="flex items-start gap-3 border-l-2 border-l-transparent bg-surface-1 px-4 py-3 transition-colors hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-base-content compact:relative compact:flex-wrap compact:items-center compact:gap-x-2 compact:gap-y-0 compact:px-3 compact:py-2 compact:after:order-4 compact:after:basis-full compact:after:content-['']"
                    [class.border-l-primary]="task.id === selectedTaskId()"
                    [class.bg-surface-3]="
                      task.id === selectedTaskId() || selection().has(task.id)
                    "
                    [attr.tabindex]="rovingTabIndex(task.id)"
                    [attr.data-task-id]="task.id"
                    [attr.aria-label]="'Open task ' + task.id"
                    (click)="onRowClick(task.id, $event)"
                    (keydown.enter)="onRowEnter(task.id, $event)"
                    (keydown.space)="onRowSpace(task.id, $event)"
                  >
                    <!-- 24x24 hit area around a 16px box: SC 2.5.8's floor
                         on the control a user hits repeatedly while building
                         a selection. Disabled while its own write is in
                         flight, so the board cannot show an unchecked row
                         for a task being written right now. On a phone the
                         before: pseudo-element grows the box's own hit area
                         to 44x44, so a near miss does not open the task. -->
                    <span
                      class="mt-px flex h-6 w-6 shrink-0 items-center justify-center compact:order-2 compact:-ml-3 compact:mt-0 compact:h-11 compact:w-11"
                    >
                      <input
                        type="checkbox"
                        ptahCheckbox
                        size="xs"
                        class="compact:relative compact:before:absolute compact:before:-inset-[15px] compact:before:content-['']"
                        data-testid="task-row-select"
                        [attr.tabindex]="rovingTabIndex(task.id)"
                        [checked]="selection().has(task.id)"
                        [disabled]="pending().has(task.id)"
                        [attr.aria-label]="selectAriaLabel(task)"
                        [title]="selectAriaLabel(task)"
                        (click)="onCheckboxClick(task.id, $event)"
                      />
                    </span>

                    <!-- min-w-0 is load-bearing: without it the flex child
                         grows to fit its longest text and the row's title
                         stops truncating and pushes the actions off-pane. -->
                    <div
                      class="min-w-0 flex-1 compact:contents"
                      data-testid="task-row-main"
                    >
                      <!-- Line 1: id, title, live state -->
                      <div
                        class="flex min-w-0 items-center gap-2 compact:contents"
                      >
                        <span
                          class="shrink-0 font-mono text-[10px] text-base-content-muted compact:order-2 compact:whitespace-nowrap"
                          >{{ task.id }}</span
                        >
                        <span
                          class="min-w-0 flex-1 truncate text-[13px] font-medium leading-snug compact:order-1 compact:line-clamp-2 compact:basis-full compact:whitespace-normal compact:break-words"
                          data-testid="task-row-title"
                          [title]="task.title"
                          >{{ task.title }}</span
                        >
                        <!-- Phone only: the group header that states the
                             status can be a screen away from the row. -->
                        <span
                          class="hidden compact:order-2 compact:inline-flex"
                          data-testid="task-row-status"
                        >
                          <span ptahBadge size="xs" [tone]="group.badgeTone">{{
                            group.label
                          }}</span>
                        </span>
                        @if (pending().has(task.id)) {
                          <span
                            class="loading loading-spinner loading-xs shrink-0 compact:order-5"
                            data-testid="task-row-pending"
                            role="status"
                            [attr.aria-label]="'Updating ' + task.id"
                          ></span>
                        }
                        @if (!task.frontmatterValid) {
                          <span
                            class="shrink-0 text-warning compact:order-5"
                            title="Frontmatter has validation warnings"
                            [attr.aria-label]="
                              task.validationIssues.length +
                              ' validation warning(s)'
                            "
                          >
                            <lucide-angular
                              [img]="AlertTriangleIcon"
                              class="h-3 w-3"
                            />
                          </span>
                        }
                        <!-- How the LAST bulk run left this row, for the two
                             states that both leave it checked. The word is
                             the signal, never the colour. -->
                        @if (outcomes().get(task.id); as outcome) {
                          <span
                            ptahBadge
                            tone="neutral"
                            size="xs"
                            appearance="outline"
                            class="shrink-0 gap-0.5 text-base-content compact:order-5"
                            [attr.data-testid]="'task-row-outcome-' + outcome"
                            [title]="outcomeTitle(task, outcome)"
                            [attr.aria-label]="outcomeTitle(task, outcome)"
                          >
                            <lucide-angular
                              [img]="
                                outcome === 'failed'
                                  ? CircleXIcon
                                  : CircleDashedIcon
                              "
                              class="h-2.5 w-2.5"
                              aria-hidden="true"
                            />
                            @if (outcome === 'failed') {
                              refused
                            } @else {
                              not attempted
                            }
                          </span>
                        }
                      </div>

                      <!-- Line 2: the description, two lines at most. Dropped
                           in the rail, where the row is navigation beside the
                           task being read rather than the thing being
                           scanned. On a phone the description, estimate,
                           labels, dependencies and executor are hidden from
                           view only (sr-only): the task detail shows each. -->
                      @if (!compact() && task.description) {
                        <p
                          class="mt-0.5 line-clamp-2 text-xs leading-snug text-base-content-muted compact:sr-only"
                          data-testid="task-row-description"
                          [title]="task.description"
                        >
                          {{ task.description }}
                        </p>
                      }

                      <!-- Line 3: metadata. It WRAPS, which is what makes the
                           row responsive: at a narrow width the chips go onto
                           a second line rather than disappearing. -->
                      <div
                        class="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-base-content-muted compact:order-6 compact:mt-0 compact:min-w-0 compact:flex-1"
                        data-testid="task-row-meta"
                      >
                        <span
                          ptahBadge
                          size="xs"
                          appearance="outline"
                          [tone]="task.type ? 'neutral' : 'warn'"
                          data-testid="task-row-type"
                        >
                          {{ task.type ?? 'no type' }}
                        </span>

                        @if (!compact()) {
                          @if (task.estimate; as estimate) {
                            <span
                              ptahBadge
                              tone="neutral"
                              size="xs"
                              [appearance]="
                                estimate === 'L' || estimate === 'XL'
                                  ? 'soft'
                                  : 'outline'
                              "
                              class="font-mono compact:sr-only"
                              [title]="estimateTitle(estimate)"
                              data-testid="task-row-estimate"
                              >{{ estimate }}</span
                            >
                          }

                          @for (label of visibleLabels(task); track label) {
                            <span
                              class="badge badge-xs max-w-[8rem] truncate border font-normal compact:sr-only"
                              [class]="chipClass(label)"
                              [title]="'Label: ' + label"
                              >{{ label }}</span
                            >
                          }
                          @if (hiddenLabelCount(task) > 0) {
                            <span
                              ptahBadge
                              tone="neutral"
                              size="xs"
                              class="font-normal tabular-nums compact:sr-only"
                              [title]="hiddenLabelsTitle(task)"
                              [attr.aria-label]="hiddenLabelsTitle(task)"
                              data-testid="task-row-labels-overflow"
                              >+{{ hiddenLabelCount(task) }}</span
                            >
                          }

                          @if (task.dependsOn.length > 0) {
                            <span
                              class="inline-flex items-center gap-1 compact:sr-only"
                              [title]="
                                'Depends on: ' + task.dependsOn.join(', ')
                              "
                            >
                              <lucide-angular
                                [img]="GitBranchIcon"
                                class="h-3 w-3"
                                aria-hidden="true"
                              />
                              {{ task.dependsOn.length }}
                              <span class="sr-only">dependencies</span>
                            </span>
                          }

                          @if (task.executor; as executor) {
                            <span
                              class="inline-flex min-w-0 max-w-[10rem] items-center gap-1 compact:sr-only"
                              [title]="'Executor: ' + executor"
                              data-testid="task-row-executor"
                            >
                              <lucide-angular
                                [img]="UserIcon"
                                class="h-3 w-3 shrink-0"
                                aria-hidden="true"
                              />
                              <span class="truncate">{{ executor }}</span>
                            </span>
                          }

                          @if (updatedLabel(task); as updated) {
                            <span
                              class="inline-flex items-center gap-1 tabular-nums"
                              [title]="updatedTitle(task)"
                              data-testid="task-row-updated"
                            >
                              <lucide-angular
                                [img]="ClockIcon"
                                class="h-3 w-3 shrink-0"
                                aria-hidden="true"
                              />
                              {{ updated }}
                            </span>
                          }

                          <!-- The rollup is a CONTROL, not a readout: it
                               narrows the board to this task's sub-tasks,
                               exactly as the card's does. The bar is
                               aria-hidden decoration over a button whose
                               accessible name states both the counts and
                               what pressing it does. -->
                          @if (rollup(task); as counts) {
                            <button
                              type="button"
                              class="inline-flex items-center gap-1.5 rounded px-1 py-0.5 hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content compact:min-h-11"
                              [attr.tabindex]="rovingTabIndex(task.id)"
                              [title]="rollupActionTitle(task, counts)"
                              data-testid="task-row-rollup"
                              (click)="
                                $event.stopPropagation();
                                filterChildren.emit(task.id)
                              "
                            >
                              <span class="sr-only">{{
                                rollupActionTitle(task, counts)
                              }}</span>
                              <lucide-angular
                                [img]="ListTreeIcon"
                                class="h-3 w-3 shrink-0"
                                aria-hidden="true"
                              />
                              <ptah-meter
                                class="w-16"
                                [value]="counts.done"
                                [max]="counts.total"
                                label="Child tasks completed"
                                size="sm"
                                tone="primary"
                                [hideLabel]="true"
                                [showValue]="false"
                                barRole="progressbar"
                                aria-hidden="true"
                              />
                              <span
                                class="shrink-0 tabular-nums"
                                aria-hidden="true"
                                data-testid="task-row-rollup-glyph"
                                >{{ counts.done }}/{{ counts.total }}</span
                              >
                            </button>
                          }
                        }
                        @if (task.worktree || task.siblingCopies?.length) {
                          <ptah-task-worktree-badges
                            [task]="task"
                            surface="task-row"
                          />
                        }
                      </div>

                      @if (group.startable && isSibling(task)) {
                        <p
                          [id]="siblingStartReasonId(task.id)"
                          class="mt-1 text-[10px] leading-tight text-base-content-muted compact:order-7 compact:basis-full"
                          data-testid="task-row-start-disabled-reason"
                        >
                          {{ startDisabledReason }}
                        </p>
                      }
                    </div>

                    <!-- Start stays on the row because it is the ONLY launch
                         path in this lib — neither the detail panel nor the
                         bulk bar can start a task. -->
                    <div
                      class="flex shrink-0 items-center gap-0.5 compact:order-7 compact:ml-auto"
                      data-testid="task-row-actions"
                    >
                      @if (group.startable) {
                        <!-- btn-ghost with an explicit hover PAIR, not
                             hover:btn-primary. A daisyui component class
                             behind a variant brings its own background
                             without its own foreground, which is how the
                             card's hover:badge-primary landed at 4.14:1
                             on the default theme. -->
                        <button
                          type="button"
                          ptahButton
                          variant="ghost"
                          size="xs"
                          [attr.tabindex]="rovingTabIndex(task.id)"
                          [disabled]="isSibling(task)"
                          [attr.aria-label]="'Start task ' + task.id"
                          [attr.aria-describedby]="
                            isSibling(task)
                              ? siblingStartReasonId(task.id)
                              : null
                          "
                          [title]="
                            isSibling(task)
                              ? startDisabledReason
                              : 'Start task ' + task.id
                          "
                          data-testid="task-row-start"
                          (click)="
                            $event.stopPropagation(); onStart(task, false)
                          "
                        >
                          <lucide-angular
                            [img]="PlayIcon"
                            class="h-3 w-3"
                            aria-hidden="true"
                          />
                          <span class="compact:hidden">Start</span>
                        </button>
                      }
                      <div class="task-action-menu relative">
                        <button
                          type="button"
                          ptahIconButton
                          label="Task actions"
                          size="xs"
                          [attr.tabindex]="rovingTabIndex(task.id)"
                          [attr.aria-expanded]="menuOpen(group.status, task.id)"
                          (click)="toggleMenu(group.status, task.id, $event)"
                        >
                          <lucide-angular
                            [img]="MoreVerticalIcon"
                            class="h-3 w-3"
                          />
                        </button>
                        <ul
                          [attr.tabindex]="rovingTabIndex(task.id)"
                          [style.display]="
                            menuOpen(group.status, task.id) ? 'flex' : 'none'
                          "
                          class="menu menu-xs absolute right-0 top-full z-40 w-52 rounded-box border border-surface-border bg-surface-2 p-1 shadow-[var(--elev-shadow-raised)] compact:w-64 compact:max-h-[50dvh] compact:flex-nowrap compact:overflow-y-auto compact:[&_button]:min-h-11 compact:[&_button]:content-center compact:[&_summary]:min-h-11 compact:[&_summary]:content-center"
                        >
                          @if (group.startable) {
                            <li [class.disabled]="isSibling(task)">
                              <button
                                type="button"
                                [attr.tabindex]="rovingTabIndex(task.id)"
                                [disabled]="isSibling(task)"
                                [attr.aria-describedby]="
                                  isSibling(task)
                                    ? siblingStartReasonId(task.id)
                                    : null
                                "
                                data-testid="task-row-start-isolated"
                                [title]="
                                  isSibling(task)
                                    ? startDisabledReason
                                    : 'Run implementation in an isolated git worktree — the agent delegates file-editing work to worktree-isolated subagents, keeping changes off the main working tree until reviewed'
                                "
                                (click)="
                                  $event.stopPropagation(); onStart(task, true)
                                "
                              >
                                Start isolated
                              </button>
                            </li>
                            <li [class.disabled]="isSibling(task)">
                              @if (isSibling(task)) {
                                <button
                                  type="button"
                                  [attr.tabindex]="rovingTabIndex(task.id)"
                                  [disabled]="true"
                                  [title]="startDisabledReason"
                                  [attr.aria-describedby]="
                                    siblingStartReasonId(task.id)
                                  "
                                  data-testid="task-row-assign"
                                  (click)="$event.stopPropagation()"
                                >
                                  Assign to agent…
                                </button>
                              } @else {
                                <details>
                                  <summary
                                    [attr.tabindex]="rovingTabIndex(task.id)"
                                    (click)="$event.stopPropagation()"
                                  >
                                    Assign to agent…
                                  </summary>
                                  <ul
                                    class="w-60 bg-surface-2 compact:w-auto compact:whitespace-normal"
                                  >
                                    @if (orchestratorAgents().length > 0) {
                                      <li
                                        class="menu-title px-2 py-1 text-[10px]"
                                      >
                                        Orchestrator
                                      </li>
                                      @for (
                                        target of orchestratorAgents();
                                        track target.id
                                      ) {
                                        <li>
                                          <button
                                            type="button"
                                            [attr.tabindex]="
                                              rovingTabIndex(task.id)
                                            "
                                            [title]="
                                              target.description ?? target.name
                                            "
                                            (click)="
                                              $event.stopPropagation();
                                              onStart(task, false, target)
                                            "
                                          >
                                            {{ target.name }}
                                          </button>
                                        </li>
                                      }
                                    }
                                    @if (specialistAgents().length > 0) {
                                      <li
                                        class="menu-title px-2 py-1 text-[10px]"
                                      >
                                        Specialists
                                      </li>
                                      @for (
                                        target of specialistAgents();
                                        track target.id
                                      ) {
                                        <li>
                                          <button
                                            type="button"
                                            [attr.tabindex]="
                                              rovingTabIndex(task.id)
                                            "
                                            [title]="
                                              target.description ?? target.name
                                            "
                                            (click)="
                                              $event.stopPropagation();
                                              onStart(task, false, target)
                                            "
                                          >
                                            {{ target.name }}
                                          </button>
                                        </li>
                                      }
                                    }
                                    @if (laneAgents().length > 0) {
                                      <li
                                        class="menu-title px-2 py-1 text-[10px]"
                                      >
                                        CLI lanes
                                      </li>
                                      @for (
                                        target of laneAgents();
                                        track target.id
                                      ) {
                                        <li>
                                          <button
                                            type="button"
                                            [attr.tabindex]="
                                              rovingTabIndex(task.id)
                                            "
                                            [title]="
                                              target.description ?? target.name
                                            "
                                            (click)="
                                              $event.stopPropagation();
                                              onStart(task, false, target)
                                            "
                                          >
                                            {{ target.name }}
                                          </button>
                                        </li>
                                      }
                                    }
                                  </ul>
                                </details>
                              }
                            </li>
                          }
                          <li class="menu-title px-2 py-1 text-[10px]">
                            Move to
                          </li>
                          @for (option of statusOptions; track option) {
                            <li>
                              <button
                                type="button"
                                class="justify-between"
                                [attr.tabindex]="rovingTabIndex(task.id)"
                                [class.active]="option === task.status"
                                (click)="
                                  $event.stopPropagation();
                                  onStatusPick(task, option)
                                "
                              >
                                {{ statusLabel(option) }}
                              </button>
                            </li>
                          }
                        </ul>
                      </div>
                    </div>
                  </div>
                }
              </div>

              <!-- The window's remainder, stated as a count and an action.
                   Never a silent truncation: a group that renders 25 of 72
                   with no note is a board claiming the other 47 do not exist.
                   Both controls are offered because the two intents differ —
                   "a few more" while scanning, and "all of it" before a
                   select-all — and only the second is worth the DOM. -->
              @if (group.windowed > 0) {
                <div
                  class="flex items-center gap-2 border-b border-surface-border px-4 py-2 compact:flex-wrap compact:px-3"
                  [attr.data-testid]="'task-list-more-' + group.status"
                >
                  <span class="text-[11px] text-base-content-muted">
                    Showing {{ group.shown }} of {{ group.matched }}
                  </span>
                  <button
                    type="button"
                    ptahButton
                    variant="ghost"
                    size="xs"
                    [attr.data-testid]="'task-list-more-btn-' + group.status"
                    [attr.aria-label]="
                      'Show ' +
                      nextPageCount(group) +
                      ' more ' +
                      group.label +
                      ' tasks'
                    "
                    (click)="showMore(group.status)"
                  >
                    Show {{ nextPageCount(group) }} more
                  </button>
                  <button
                    type="button"
                    ptahButton
                    variant="ghost"
                    size="xs"
                    [attr.data-testid]="'task-list-all-btn-' + group.status"
                    [attr.aria-label]="
                      'Show all ' + group.matched + ' ' + group.label + ' tasks'
                    "
                    (click)="showAll(group.status, group.matched)"
                  >
                    Show all {{ group.matched }}
                  </button>
                </div>
              }
            }
          }
        </section>
      }
    </div>
  `,
})
export class TaskListComponent {
  public readonly columns = input.required<TaskBoardColumn[]>();
  public readonly selectedTaskId = input<string | null>(null);
  /** The multi-selection — see `TaskColumnComponent.selection`. */
  public readonly selection = input<ReadonlySet<string>>(new Set());
  /** Ids with a bulk write in flight. */
  public readonly pending = input<ReadonlySet<string>>(new Set());
  /** Last-run outcomes — see `TaskColumnComponent.outcomes`. */
  public readonly outcomes = input<ReadonlyMap<string, TaskBulkOutcome>>(
    new Map(),
  );
  /** Forwarded to the rollup and nothing else; see `TaskCardComponent.graph`. */
  public readonly graph = input<TaskGraph | null>(null);
  /**
   * Render the narrow variant with the title, essential metadata and actions.
   *
   * Set while the detail panel is open, where the list is a navigation rail
   * beside the task being read rather than the list being scanned. The
   * description and secondary metadata are dropped to keep the 380px rail
   * focused on navigation.
   *
   * Not the phone layout: that one follows the viewport through the
   * `compact:` CSS variant and needs no input.
   */
  public readonly compact = input(false);
  public readonly agentTargets = input<readonly TaskAgentTarget[]>([]);

  public readonly taskSelect = output<string>();
  /** Space on the focused row — toggles its selection. */
  public readonly taskToggle = output<string>();
  /** A checkbox / Ctrl-click / Shift-click gesture. */
  public readonly selectionToggle = output<TaskSelectionToggle>();
  /** Escape with focus in the list; the host decides what it means. */
  public readonly escapePressed = output<void>();
  public readonly statusChange = output<TaskStatusChange>();
  public readonly startTask = output<TaskStartRequest>();
  /** A rollup click: narrow the board to THAT task's sub-tasks. */
  public readonly filterChildren = output<string>();
  /** A group's `+`: open the create flow with THAT status pre-selected. */
  public readonly createInStatus = output<TaskStatus>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);

  public constructor() {
    this.destroyRef.onDestroy(() => closeOwnedTaskActionMenu(this));
    afterEveryRender(() => closeDisconnectedTaskActionMenu(this));
  }

  /** Statuses the user has folded away. Collapsed is a VIEW state, never a filter. */
  private readonly _collapsed = signal<ReadonlySet<TaskStatus>>(new Set());

  /**
   * Per-status render budget, defaulting to {@link PAGE_SIZE}.
   *
   * Keyed by status rather than held as one number, because expanding Done to
   * see all 72 must not also expand every other group — the user asked about
   * one pile of work, not all six.
   *
   * NOT reset when the board refreshes. A `tasks:changed` push arrives every
   * time any carrier is written, and collapsing a group the user had just
   * expanded, underneath them, because something unrelated moved, is worse than
   * holding a slightly generous budget.
   */
  private readonly _limits = signal<ReadonlyMap<TaskStatus, number>>(new Map());
  private readonly _focusedTaskId = signal<string | null>(null);

  protected menuOpen(status: TaskStatus, taskId: string): boolean {
    return isTaskActionMenuOpen(this, `${status}:${taskId}`);
  }

  protected toggleMenu(
    status: TaskStatus,
    taskId: string,
    event: MouseEvent,
  ): void {
    toggleTaskActionMenu(this, `${status}:${taskId}`, event);
  }

  private readonly listInstanceId = nextListInstanceId++;
  protected readonly siblingTaskStartReason = siblingTaskStartReason;
  protected readonly statusOptions = TASK_STATUSES;
  protected readonly orchestratorAgents = computed(() =>
    this.agentTargets().filter((target) => target.category === 'orchestrator'),
  );
  protected readonly specialistAgents = computed(() =>
    this.agentTargets().filter((target) => target.category === 'specialist'),
  );
  protected readonly laneAgents = computed(() =>
    this.agentTargets().filter((target) => target.category === 'lane'),
  );

  protected readonly groups = computed<readonly TaskListGroup[]>(() => {
    const collapsed = this._collapsed();
    const limits = this._limits();
    return this.columns().map((column) => {
      const label = TASK_STATUS_LABELS[column.status];
      const matched = column.tasks.length;
      const total = column.total;
      // Clamped, on the same rule the Kanban column uses: a payload whose
      // indexed total is smaller than the rendered list must fall back to the
      // plain count rather than let the header claim a negative number.
      const hidden = Math.max(0, total - matched);
      const limit = limits.get(column.status) ?? PAGE_SIZE;
      const windowed = column.tasks.slice(0, limit);
      return {
        status: column.status,
        label,
        badgeTone:
          column.status === 'in_progress'
            ? 'info'
            : column.status === 'in_review'
              ? 'warn'
              : column.status === 'blocked'
                ? 'err'
                : column.status === 'done'
                  ? 'ok'
                  : 'neutral',
        tasks: windowed,
        matched,
        shown: windowed.length,
        total,
        hidden,
        windowed: matched - windowed.length,
        // The header states the FILTERED count, never the window's. The window
        // is a rendering budget; showing "25" over a group of 72 would be the
        // board lying about how much work is in it.
        countTitle:
          hidden === 0
            ? `${matched} ${label} task(s)`
            : `${matched} of ${total} ${label} task(s) — ${hidden} hidden by the active filter`,
        collapsed: collapsed.has(column.status),
        startable: isStartableStatus(column.status),
      };
    });
  });

  /**
   * Every REACHABLE row id, top to bottom.
   *
   * Rows inside a collapsed group are excluded, so the arrow keys cannot move
   * focus onto something the user cannot see — and the roving tab stop cannot
   * land there either, which would give the list a tab stop with no visible
   * target.
   */
  private readonly navigationOrder = computed<readonly string[]>(() =>
    this.groups()
      .filter((group) => !group.collapsed)
      .flatMap((group) => group.tasks.map((task) => task.id)),
  );

  /**
   * The row carrying `tabindex="0"`, falling back to the first reachable row.
   *
   * Same contract as the board's: collapsing the group that held the focus, or
   * filtering its row away, must leave the list with a way in from the keyboard
   * rather than zero tab stops.
   */
  protected readonly focusedTaskId = computed<string | null>(() => {
    const order = this.navigationOrder();
    const explicit = this._focusedTaskId();
    if (explicit !== null && order.includes(explicit)) return explicit;
    return order[0] ?? null;
  });

  protected rovingTabIndex(taskId: string): number {
    return this.focusedTaskId() === taskId ? 0 : -1;
  }

  protected isSibling(task: TaskSpecSummary): boolean {
    return task.worktree !== undefined;
  }

  protected siblingStartReasonId(taskId: string): string {
    return `ptah-task-list-${this.listInstanceId}-start-reason-${taskId}`;
  }

  protected statusLabel(status: TaskStatus): string {
    return TASK_STATUS_LABELS[status];
  }

  protected estimateTitle(
    estimate: NonNullable<TaskSpecSummary['estimate']>,
  ): string {
    return `Estimate: ${TASK_ESTIMATE_LABELS[estimate]}`;
  }

  protected chipClass(label: string): string {
    return labelChipClass(label);
  }

  protected visibleLabels(task: TaskSpecSummary): string[] {
    return task.labels.slice(0, MAX_VISIBLE_LABELS);
  }

  protected hiddenLabelCount(task: TaskSpecSummary): number {
    return Math.max(0, task.labels.length - MAX_VISIBLE_LABELS);
  }

  protected hiddenLabelsTitle(task: TaskSpecSummary): string {
    const hidden = task.labels.slice(MAX_VISIBLE_LABELS);
    return `${hidden.length} more label(s): ${hidden.join(', ')}`;
  }

  protected selectAriaLabel(task: TaskSpecSummary): string {
    return this.selection().has(task.id)
      ? `Deselect task ${task.id}`
      : `Select task ${task.id}`;
  }

  protected outcomeTitle(
    task: TaskSpecSummary,
    outcome: TaskBulkOutcome,
  ): string {
    return outcome === 'failed'
      ? `The last bulk change was refused for ${task.id}. It is still selected — see the summary above for the reason.`
      : `The last bulk change never reached ${task.id} — it was cancelled first, so nothing was written. It is still selected.`;
  }

  protected rollup(task: TaskSpecSummary): TaskChildRollup | null {
    return this.graph()?.rollup.get(task.id) ?? null;
  }

  protected rollupActionTitle(
    task: TaskSpecSummary,
    counts: TaskChildRollup,
  ): string {
    return (
      `Sub-tasks: ${counts.done} done · ${counts.open} open · ` +
      `${counts.cancelled} cancelled (${counts.total} total) — show only these sub-tasks`
    );
  }

  /**
   * The `updated` timestamp as `YYYY-MM-DD`, or `null` when there is nothing
   * to show — the row then renders no updated field at all.
   *
   * ISO rather than a localized `Intl` format: it is the shortest unambiguous
   * form, it sorts lexicographically, matching the sort the user picks, and it
   * renders identically on every machine, where the localized form varied with
   * the host locale and made the date assertions environment-dependent.
   *
   * `updated` is `string | null` on the contract and crosses the host bridge,
   * so an unparseable value is treated the same as an absent one rather than
   * rendered as `Invalid Date`.
   */
  protected updatedLabel(task: TaskSpecSummary): string | null {
    const parsed = this.parseUpdated(task);
    return parsed === null ? null : parsed.toISOString().slice(0, 10);
  }

  protected updatedTitle(task: TaskSpecSummary): string {
    const parsed = this.parseUpdated(task);
    return parsed === null
      ? 'This task records no update time.'
      : `Last updated ${parsed.toISOString()}`;
  }

  private parseUpdated(task: TaskSpecSummary): Date | null {
    const raw = task.updated;
    if (raw === null || raw === undefined || raw === '') return null;
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  /** How many the next "show more" would add — the page, or what is left. */
  protected nextPageCount(group: TaskListGroup): number {
    return Math.min(PAGE_SIZE, group.windowed);
  }

  protected showMore(status: TaskStatus): void {
    const next = new Map(this._limits());
    next.set(status, (next.get(status) ?? PAGE_SIZE) + PAGE_SIZE);
    this._limits.set(next);
  }

  protected showAll(status: TaskStatus, matched: number): void {
    const next = new Map(this._limits());
    next.set(status, matched);
    this._limits.set(next);
  }

  /** Fold a status away, or bring it back. */
  protected toggleGroup(status: TaskStatus): void {
    const next = new Set(this._collapsed());
    if (!next.delete(status)) next.add(status);
    this._collapsed.set(next);
  }

  private setCollapsed(status: TaskStatus, collapsed: boolean): boolean {
    const current = this._collapsed();
    if (current.has(status) === collapsed) return false;
    const next = new Set(current);
    if (collapsed) next.add(status);
    else next.delete(status);
    this._collapsed.set(next);
    return true;
  }

  /**
   * A click on the row: open it, unless a modifier says otherwise.
   *
   * Ctrl/Cmd-click toggles the selection, Shift-click extends it, and neither
   * also opens the detail panel — the same three-intent split
   * `TaskCardComponent` documents, because a list and a board that disagree
   * about what Ctrl-click means is worse than either choice.
   */
  protected onRowClick(taskId: string, event: MouseEvent): void {
    if (
      event.target instanceof Element &&
      event.target.closest('[data-testid="task-row-actions"]') !== null
    ) {
      return;
    }
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      event.preventDefault();
      this._focusedTaskId.set(taskId);
      this.selectionToggle.emit({ taskId, range: event.shiftKey });
      return;
    }
    this._focusedTaskId.set(taskId);
    this.taskSelect.emit(taskId);
  }

  protected onCheckboxClick(taskId: string, event: MouseEvent): void {
    event.stopPropagation();
    this._focusedTaskId.set(taskId);
    this.selectionToggle.emit({ taskId, range: event.shiftKey });
  }

  /**
   * Enter on the ROW opens it.
   *
   * The guard is the point: the row wraps Start, the actions menu and the
   * rollup, and a keyboard activation on any of them is a `keydown` that
   * bubbles here BEFORE the synthesised click their own handlers stop. Without
   * it, Enter on the rollup would narrow the board AND open a detail panel for
   * a row that narrowing just hid.
   */
  protected onRowEnter(taskId: string, event: Event): void {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    this._focusedTaskId.set(taskId);
    this.taskSelect.emit(taskId);
  }

  /** Space on the ROW toggles its selection. Same guard, same why. */
  protected onRowSpace(taskId: string, event: Event): void {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    this._focusedTaskId.set(taskId);
    this.taskToggle.emit(taskId);
  }

  protected onStatusPick(task: TaskSpecSummary, status: TaskStatus): void {
    closeOwnedTaskActionMenu(this);
    if (status === task.status) return;
    this.statusChange.emit({ taskId: task.id, status });
  }

  protected onStart(
    task: TaskSpecSummary,
    isolate: boolean,
    targetAgent?: TaskAgentTarget,
  ): void {
    closeOwnedTaskActionMenu(this);
    if (this.isSibling(task)) return;
    this.startTask.emit({ taskId: task.id, isolate, targetAgent });
  }

  /**
   * List navigation.
   *
   * Up/Down walk the flattened reachable order, so they cross a group boundary
   * without the user having to know one is there. Left/Right fold the current
   * group away and bring it back — the list's one two-dimensional axis, since
   * unlike the board there is no column to move sideways to.
   *
   * Bound to the HOST element, never `window` or `document`: a document-level
   * listener would move list focus while the user typed in the chat panel on
   * the other side of the webview.
   */
  protected onKeyDown(event: KeyboardEvent): void {
    if (isTextEntryTarget(event.target)) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.escapePressed.emit();
      return;
    }

    const order = this.navigationOrder();
    const focused = this.focusedTaskId();
    if (focused === null) return;
    const index = order.indexOf(focused);
    if (index === -1) return;

    let moved = false;
    switch (event.key) {
      case 'ArrowDown':
        moved = this.focusAt(order, index + 1);
        break;
      case 'ArrowUp':
        moved = this.focusAt(order, index - 1);
        break;
      case 'ArrowRight':
        moved = this.collapseFocusedGroup(false);
        break;
      case 'ArrowLeft':
        moved = this.collapseFocusedGroup(true);
        break;
      case 'Home':
        moved = this.focusAt(order, 0);
        break;
      case 'End':
        moved = this.focusAt(order, order.length - 1);
        break;
      default:
        return;
    }

    // `preventDefault` ONLY on consumption: a key the list did not act on has
    // to stay available to whatever scrolls the surface.
    if (moved) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  /**
   * Fold or unfold the group holding the focused row.
   *
   * Folding moves the roving tab stop to the group HEADER, because the row it
   * was on is no longer rendered — leaving it there would focus nothing and
   * strand the keyboard mid-list.
   */
  private collapseFocusedGroup(collapse: boolean): boolean {
    const focused = this.focusedTaskId();
    if (focused === null) return false;
    const group = this.groups().find((candidate) =>
      candidate.tasks.some((task) => task.id === focused),
    );
    if (group === undefined) return false;
    if (!this.setCollapsed(group.status, collapse)) return false;
    if (collapse) this.focusGroupHeader(group.status);
    return true;
  }

  private focusAt(order: readonly string[], index: number): boolean {
    const target = order[index];
    if (target === undefined) return false;
    this._focusedTaskId.set(target);
    this.focusElement('data-task-id', target);
    return true;
  }

  private focusGroupHeader(status: TaskStatus): void {
    this.focusElement('data-testid', `task-list-group-${status}`);
  }

  /**
   * Focus the element carrying `attribute="value"`.
   *
   * Matched by reading the attribute off each candidate, NEVER by interpolating
   * the value into a selector string (BR-10): a task id is a folder name from
   * disk, and building `[data-task-id="${id}"]` would be interpolating
   * untrusted text into a selector grammar.
   */
  private focusElement(attribute: string, value: string): void {
    const candidates = this.host.nativeElement.querySelectorAll<HTMLElement>(
      `[${attribute}]`,
    );
    for (const candidate of Array.from(candidates)) {
      if (candidate.getAttribute(attribute) === value) {
        candidate.focus();
        return;
      }
    }
  }

  protected readonly AlertTriangleIcon = AlertTriangle;
  protected readonly ChevronDownIcon = ChevronDown;
  protected readonly ChevronRightIcon = ChevronRight;
  protected readonly CircleDashedIcon = CircleDashed;
  protected readonly CircleXIcon = CircleX;
  protected readonly ClockIcon = Clock;
  protected readonly GitBranchIcon = GitBranch;
  protected readonly ListTreeIcon = ListTree;
  protected readonly MoreVerticalIcon = MoreVertical;
  protected readonly PlayIcon = Play;
  protected readonly PlusIcon = Plus;
  protected readonly UserIcon = User;
}
