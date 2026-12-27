import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  Injector,
  signal,
  afterNextRender,
} from '@angular/core';
import { LucideAngularModule, X } from 'lucide-angular';
import { AppStateManager } from '@ptah-extension/core';
import {
  SPEC_ROOT,
  TASK_ESTIMATES,
  type TaskEstimate,
  type TaskStatus,
} from '@ptah-extension/shared';
import { TasksStore } from '../services/tasks-store.service';
import { TaskStartService } from '../services/task-start.service';
import { TaskAgentDiscoveryService } from '../services/task-agent-discovery.service';
import { TaskViewsService } from '../services/task-views.service';
import { TaskViewModeService } from '../services/task-view-mode.service';
import { TaskBoardComponent } from './board/task-board.component';
import { TaskListComponent } from './board/task-list.component';
import type {
  TaskSelectionToggle,
  TaskStatusChange,
} from './board/task-card.component';
import type { TaskStartRequest } from '../types/task-agent.types';
import { TaskBulkBarComponent } from './bulk/task-bulk-bar.component';
import { TaskBulkSummaryComponent } from './bulk/task-bulk-summary.component';
import { TaskDetailComponent } from './detail/task-detail.component';
import type { TaskMetadataWrite } from './detail/task-metadata-write';
import { TaskFilterBarComponent } from './filter/task-filter-bar.component';
import { TaskViewMenuComponent } from './filter/task-view-menu.component';
import type { TaskViewRename } from './filter/task-view-menu.component';
import { isTextEntryTarget } from './keyboard-target';
import { TaskCommandPaletteComponent } from './palette/task-command-palette.component';
import {
  buildPaletteEntries,
  type TaskPaletteAction,
} from './palette/palette-entries';
import { TaskBoardHeaderComponent } from './task-board-header.component';
import {
  TaskBoardStatesComponent,
  type TaskBoardStateKind,
} from './task-board-states.component';
import {
  TaskCreateDialogComponent,
  type TaskCreateDraft,
} from './task-create-dialog.component';
import { TaskMaintenanceDialogComponent } from './task-maintenance-dialog.component';
import {
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';

/**
 * TasksViewComponent
 *
 * Top-level standalone Tasks surface. Composes the header, the saved-view and
 * filter toolbar, the disk status rail, the board or list, the detail panel,
 * the bulk region and the dialogs. All data flows through {@link TasksStore};
 * this component holds only which transient surface is open.
 *
 * Start delegates to {@link TaskStartService} (chat prefill, optional worktree
 * isolation, then `TasksStore.updateStatus`), keeping this lib free of any
 * `chat` import (NFR-11).
 */
@Component({
  selector: 'ptah-tasks-view',
  standalone: true,
  imports: [
    PtahButtonDirective,
    PtahIconButtonDirective,
    LucideAngularModule,
    TaskBoardHeaderComponent,
    TaskBoardStatesComponent,
    TaskCreateDialogComponent,
    TaskMaintenanceDialogComponent,
    TaskBoardComponent,
    TaskListComponent,
    TaskBulkBarComponent,
    TaskBulkSummaryComponent,
    TaskDetailComponent,
    TaskCommandPaletteComponent,
    TaskFilterBarComponent,
    TaskViewMenuComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // R10: the palette shortcut is bound to THIS component's host element, never
  // to `window` or `document`. See {@link TasksViewComponent.onKeyDown}.
  host: { '(keydown)': 'onKeyDown($event)' },
  template: `
    <!-- bg-base-100 is surface-0 (styles.css --surface-0: oklch(var(--b1)));
         the class stays because the glass theme clears exactly
         "ptah-tasks-view > .bg-base-100". -->
    <div
      class="flex h-full w-full min-w-0 flex-col overflow-hidden bg-base-100 font-sans text-base-content"
    >
      <ptah-task-board-header
        [totalCount]="store.totalCount()"
        [activeCount]="store.activeCount()"
        [doneCount]="store.doneCount()"
        [mode]="viewMode.mode()"
        [paletteOpen]="paletteOpen()"
        [canWrite]="store.canWriteSpecs()"
        [busy]="store.busy()"
        [loading]="store.loading()"
        [sweeping]="store.sweeping()"
        [excludedCount]="store.excludedCount()"
        (modeChange)="viewMode.setMode($event)"
        (openPalette)="openPalette()"
        (reindex)="store.reindex()"
        (generateRegistry)="store.generateRegistry()"
        (openSweep)="openSweep()"
        (openHygiene)="store.planHygiene()"
        (openExclusions)="openExclusions()"
        (createTask)="openCreate()"
      />

      @if (store.actionMessage(); as message) {
        <div
          class="flex items-center gap-2 border-b border-surface-border bg-surface-1 px-4 py-2 text-sm text-base-content"
          role="status"
          data-testid="tasks-action-message"
        >
          <span class="min-w-0 flex-1">{{ message }}</span>
          <button
            type="button"
            ptahIconButton
            label="Dismiss"
            (click)="store.clearActionMessage()"
          >
            <lucide-angular [img]="XIcon" class="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      }
      @if (store.error(); as error) {
        <div
          class="flex items-center gap-2 border-b border-surface-border bg-surface-1 px-4 py-2 text-sm"
          role="alert"
          data-testid="tasks-error"
        >
          <span class="min-w-0 flex-1 text-error">{{ error }}</span>
          <button
            type="button"
            ptahButton
            variant="ghost"
            data-testid="tasks-error-retry"
            [disabled]="store.loading()"
            (click)="store.loadBoard()"
          >
            Retry
          </button>
        </div>
      }
      @if (taskStart.error(); as startError) {
        <div
          class="flex items-center gap-2 border-b border-surface-border bg-surface-1 px-4 py-2 text-sm"
          role="alert"
          data-testid="tasks-start-error"
        >
          <span class="min-w-0 flex-1 text-error">{{ startError }}</span>
          <button
            type="button"
            ptahIconButton
            label="Dismiss"
            (click)="taskStart.clearError()"
          >
            <lucide-angular [img]="XIcon" class="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      }

      <!-- Saved views + filter. Rendered whenever the board holds anything:
           hiding it once a filter empties the board would remove the only
           control that can undo that (FR-C1.3). Archived rows count too: an
           all-archived board still needs the "Show archived" toggle. -->
      @if (store.totalIndexed() > 0 || store.archivedCount() > 0) {
        <!-- Hidden (not destroyed) under an open task, so its drafts and open
             menus survive Back. -->
        <div
          class="flex flex-shrink-0 flex-wrap items-start gap-2 border-b border-surface-border bg-surface-1 p-3 text-base-content compact:p-2"
          [class.hidden]="detailOpen()"
          data-testid="task-view-bar"
        >
          <ptah-task-view-menu
            [views]="views.views()"
            [activeViewId]="views.activeViewId()"
            [modified]="views.modified()"
            [skipped]="views.skipped()"
            [busy]="views.saving() || views.loading()"
            [error]="views.error()"
            [notice]="views.notice()"
            [(createDraft)]="viewNameDraft"
            [(renamingId)]="viewRenamingId"
            [(renameDraft)]="viewRenameDraft"
            (viewApplied)="views.applyView($event)"
            (viewCreated)="onViewCreated($event)"
            (viewRenamed)="onViewRenamed($event)"
            (viewUpdated)="views.updateView($event)"
            (viewDeleted)="views.deleteView($event)"
            (viewMoved)="views.moveView($event.id, $event.direction)"
            (activeCleared)="views.clearActiveView()"
            (errorDismissed)="views.clearError()"
            (noticeDismissed)="views.clearNotice()"
          />
          <ptah-task-filter-bar
            class="min-w-0 flex-1 compact:w-full compact:flex-none"
            [filter]="store.filter()"
            [sort]="store.sort()"
            [knownLabels]="store.knownLabels()"
            [knownExecutors]="store.knownExecutors()"
            [estimateBuckets]="store.estimateBuckets()"
            [matchedCount]="store.matchedCount()"
            [totalIndexed]="store.totalIndexed()"
            (filterChange)="store.setFilter($event)"
            (sortChange)="store.setSort($event)"
          />
        </div>
      }

      @if (store.loaded() && !store.noWorkspace() && !detailOpen()) {
        <div
          class="flex flex-shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-surface-border px-4 py-2 text-xs text-base-content-muted compact:px-2 compact:py-1"
          data-testid="tasks-status-rail"
        >
          <span class="font-semibold text-base-content">From disk</span>
          <span aria-hidden="true">·</span>
          <span class="min-w-0 break-all font-mono">{{ specRoot }}/</span>
          @if (store.excludedCount() > 0) {
            <span aria-hidden="true">·</span>
            <button
              type="button"
              class="rounded-btn px-1 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content compact:min-h-11"
              aria-haspopup="dialog"
              [attr.aria-expanded]="exclusionsOpen()"
              data-testid="tasks-excluded-trigger"
              title="Show every folder the board skipped, and why"
              (click)="openExclusions()"
            >
              {{ store.excludedCount() }} excluded folder(s) — see why
            </button>
          }
          <span aria-hidden="true">·</span>
          <span aria-live="polite" data-testid="tasks-refresh-state">
            @if (store.loading() || store.busy()) {
              Refreshing…
            } @else {
              Updated just now
            }
          </span>
        </div>
      }

      @if (bulkSummaryVisible(); as summary) {
        <ptah-task-bulk-summary
          [summary]="summary"
          (retry)="store.requestBulk($event)"
          (dismissed)="store.clearBulkSummary()"
        />
      }

      <!-- An open task is a full page (design-spec "Task detail"). The board
           or list stays MOUNTED but hidden underneath, so Back returns to the
           same lanes, scroll, selection and card state. -->
      <div class="flex min-h-0 flex-1" [class.hidden]="detailOpen()">
        @if (boardState(); as state) {
          <ptah-task-board-states
            [kind]="state"
            [specsDirExists]="store.specsDirExists()"
            [totalIndexed]="store.totalIndexed()"
            [busy]="store.loading()"
            (retry)="store.loadBoard()"
            (create)="openCreate()"
            (clearFilter)="store.clearFilter()"
          />
        } @else {
          <div class="min-w-0 flex-1">
            @if (viewMode.mode() === 'list') {
              <ptah-task-list
                [columns]="store.board()"
                [graph]="store.graph()"
                [selectedTaskId]="store.selectedTaskId()"
                [selection]="store.selection()"
                [pending]="store.pending()"
                [outcomes]="store.lastRunOutcomes()"
                [agentTargets]="agentDiscovery.availableAgents()"
                (taskSelect)="onOpenTask($event)"
                (taskToggle)="onTaskToggle($event)"
                (selectionToggle)="onSelectionToggle($event)"
                (escapePressed)="onBoardEscape()"
                (statusChange)="onStatusChange($event)"
                (startTask)="onStartTask($event)"
                (filterChildren)="store.showChildrenOf($event)"
                (createInStatus)="openCreate($event)"
              />
            } @else {
              <ptah-task-board
                [columns]="store.board()"
                [graph]="store.graph()"
                [selectedTaskId]="store.selectedTaskId()"
                [selection]="store.selection()"
                [pending]="store.pending()"
                [outcomes]="store.lastRunOutcomes()"
                [agentTargets]="agentDiscovery.availableAgents()"
                (taskSelect)="onOpenTask($event)"
                (taskToggle)="onTaskToggle($event)"
                (selectionToggle)="onSelectionToggle($event)"
                (escapePressed)="onBoardEscape()"
                (statusChange)="onStatusChange($event)"
                (startTask)="onStartTask($event)"
                (filterChildren)="store.showChildrenOf($event)"
              />
            }
          </div>
        }
      </div>

      @if (detailOpen()) {
        <div class="flex min-h-0 flex-1">
          <!-- The host is the flex item: without flex-1 it shrinks to its
               content width and the full page does not fill the surface. -->
          <ptah-task-detail
            class="flex min-h-0 min-w-0 flex-1"
            [detail]="store.taskDetail()"
            [folderHint]="store.selectedTaskId() ?? ''"
            [graph]="store.graph()"
            [knownLabels]="store.knownLabels()"
            [knownTaskIds]="knownTaskIds()"
            [busy]="writing()"
            [starting]="detailStarting()"
            [isSibling]="store.selectedTaskIsSibling()"
            [worktree]="
              store.selectedTaskSnapshot()?.target.worktree ?? undefined
            "
            [loading]="store.detailLoading()"
            [openDocument]="store.openDocument()"
            [documentContent]="store.documentContent()"
            [documentLoading]="store.documentLoading()"
            (closed)="onCloseTask()"
            (readDocument)="store.readDocument($event)"
            (openArtifact)="store.openArtifact($event)"
            (openTask)="onOpenTask($event)"
            (applyMetadata)="onApplyMetadata($event)"
            (startTask)="onStartTask($event)"
            (statusChange)="onStatusChange($event)"
          />
        </div>
      }

      <!-- The bulk region docks at the content bottom only while there is
           something to act on: a selection, a pending confirmation, or a run
           in flight (the last two own the only Confirm and Cancel there are). -->
      @if (bulkBarVisible()) {
        <div class="flex-shrink-0 px-4 pb-3 pt-2">
          <ptah-task-bulk-bar
            [count]="store.selectionCount()"
            [hiddenCount]="store.hiddenSelectionCount()"
            [matchedCount]="store.matchedCount()"
            [requested]="store.bulkRequest()"
            [progress]="store.bulk()"
            (statusPicked)="store.requestBulkStatus($event)"
            (labelPicked)="store.requestBulkLabel($event.label, $event.mode)"
            (confirmRequest)="store.confirmBulkRequest()"
            (cancelRequest)="store.cancelBulkRequest()"
            (cancelRun)="store.cancelBulk()"
            (selectAllMatching)="store.selectAllMatching()"
            (clearSelection)="store.clearSelection()"
          />
        </div>
      }
    </div>

    <!-- Rendered inside an @if so closing DESTROYS it — the single close path
         its focus restore hangs off. -->
    @if (paletteOpen()) {
      <ptah-task-command-palette
        [entries]="paletteEntries()"
        (run)="onPaletteRun($event)"
        (closed)="closePalette()"
      />
    }

    @if (createStatus(); as status) {
      <ptah-task-create-dialog
        [initialStatus]="status"
        [creating]="creating()"
        (submitted)="submitCreate($event)"
        (cancelled)="closeCreate()"
      />
    }

    <ptah-task-maintenance-dialog
      [sweep]="store.sweep()"
      [sweepDays]="sweepDays"
      [sweeping]="store.sweeping()"
      [hygiene]="store.hygiene()"
      [exclusionsOpen]="exclusionsOpen()"
      [excludedCount]="store.excludedCount()"
      [excludedFolders]="store.excludedFolders()"
      [namesUnavailable]="store.excludedNamesUnavailable()"
      [prSkipCounts]="store.prScanStatus()?.skipped ?? null"
      [prLastScanAt]="store.prScanStatus()?.lastScanAt ?? null"
      [prScanError]="store.prScanError()"
      [prScanPending]="store.prScanPending()"
      (sweepClosed)="store.clearSweep()"
      (sweepConfirmed)="confirmSweep()"
      (hygieneClosed)="store.closeHygiene()"
      (hygieneApplied)="store.applyHygiene($event)"
      (hygieneUndo)="store.undoHygiene($event)"
      (hygieneDiff)="store.hygieneDiff($event)"
      (hygieneRescan)="store.planHygiene()"
      (exclusionsClosed)="closeExclusions()"
    />
  `,
})
export class TasksViewComponent {
  protected readonly store = inject(TasksStore);
  protected readonly taskStart = inject(TaskStartService);
  protected readonly agentDiscovery = inject(TaskAgentDiscoveryService);
  protected readonly views = inject(TaskViewsService);
  protected readonly viewMode = inject(TaskViewModeService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly appState = inject(AppStateManager);
  private openingTaskId: string | null = null;
  private lastWorkspacePath: string | undefined;

  /** Workspace-relative spec root, named in the status rail. */
  protected readonly specRoot = SPEC_ROOT;
  /** Retention policy for the finished-task sweep. */
  protected readonly sweepDays = 7;
  protected readonly XIcon = X;

  /** Which whole-board panel replaces the lanes, or `null` for the lanes. */
  protected readonly boardState = computed<TaskBoardStateKind | null>(() => {
    if (this.store.loading() && !this.store.loaded()) return 'loading';
    if (this.store.noWorkspace()) return 'no-workspace';
    if (this.store.isEmpty()) return 'empty';
    if (this.store.filteredEmpty()) return 'filtered-empty';
    return null;
  });

  protected readonly detailOpen = this.store.detailPageVisible;

  protected onOpenTask(taskId: string): void {
    this.openingTaskId = taskId;
    void this.store.openTask(taskId);
  }

  protected onCloseTask(): void {
    // A dialog can open a task through the store directly, so prefer the open task.
    const taskId = this.store.selectedTaskId() ?? this.openingTaskId;
    this.store.closeTask();
    this.openingTaskId = null;
    if (taskId) {
      afterNextRender(
        () => {
          const rows =
            this.host.nativeElement.querySelectorAll<HTMLElement>(
              '[data-task-id]',
            );
          const row = Array.from(rows).find(
            (candidate) => candidate.dataset['taskId'] === taskId,
          );
          row?.focus({ focusVisible: true });
        },
        { injector: this.injector },
      );
    }
  }

  /** The open task is launching from the detail header's Start in chat. */
  protected readonly detailStarting = computed(() => {
    const id = this.store.selectedTaskId();
    return id !== null && this.taskStart.busyTaskId() === id;
  });

  /** `null` while closed; otherwise the status the New Task dialog opens in. */
  protected readonly createStatus = signal<TaskStatus | null>(null);
  protected readonly creating = signal(false);
  protected readonly exclusionsOpen = signal(false);
  protected readonly paletteOpen = signal(false);
  protected readonly writing = signal(false);

  protected readonly viewNameDraft = signal('');
  protected readonly viewRenamingId = signal<string | null>(null);
  protected readonly viewRenameDraft = signal('');

  /**
   * The ONE task copy and captured checkout target currently displayed by the
   * detail panel, or `null` when no detail is open. Selection-scoped palette
   * commands build their displayed state, computed patch, label precondition
   * and write destination from this single snapshot — never from a promoted
   * board winner.
   */
  private readonly selectedTaskSnapshot = computed(() =>
    this.detailOpen() ? this.store.selectedTaskSnapshot() : null,
  );

  /** Estimates actually in use, so the palette offers no empty facet. */
  private readonly estimatesInUse = computed<readonly TaskEstimate[]>(() => {
    const sized = this.store.estimateBuckets().sized;
    return TASK_ESTIMATES.filter((estimate) => sized[estimate] > 0);
  });

  /**
   * Every palette command, rebuilt from the board snapshot (no RPC). Gated by
   * the SAME `canWriteSpecs` signal as the header, so the keyboard entry point
   * cannot reach a write the header has closed off.
   */
  protected readonly paletteEntries = computed(() => {
    const selected = this.selectedTaskSnapshot();
    return buildPaletteEntries({
      tasks: this.store.allTasks(),
      views: this.views.views(),
      filter: this.store.filter(),
      knownLabels: this.store.knownLabels(),
      knownExecutors: this.store.knownExecutors(),
      estimatesInUse: this.estimatesInUse(),
      selectedTask: selected?.task ?? null,
      selectedTaskTarget: selected?.target ?? null,
      selectionCount: this.store.selectionCount(),
      excludedCount: this.store.excludedCount(),
      busy: this.store.busy() || this.store.loading(),
      canWriteSpecs: this.store.canWriteSpecs(),
    });
  });

  /** Up while there is a selection, a pending confirmation or a run. */
  protected readonly bulkBarVisible = computed(
    () =>
      this.store.selectionCount() > 0 ||
      this.store.bulk() !== null ||
      this.store.bulkRequest() !== null,
  );

  /**
   * The last run's summary, hidden (not cleared) while a confirmation is
   * pending or a run is in flight — declining brings it straight back.
   */
  protected readonly bulkSummaryVisible = computed(() => {
    if (this.store.bulkRequest() !== null) return null;
    if (this.store.bulk() !== null) return null;
    return this.store.bulkSummary();
  });

  protected readonly knownTaskIds = computed<readonly string[]>(() => [
    ...this.store.graph().byId.keys(),
  ]);

  public constructor() {
    effect(() => {
      const workspacePath = this.appState.workspaceInfo()?.path;
      if (workspacePath !== this.lastWorkspacePath) this.openingTaskId = null;
      this.lastWorkspacePath = workspacePath;
    });
    this.store.attachSurface();
    this.destroyRef.onDestroy(() => this.store.detachSurface());
    void this.store.loadBoard();
    void this.agentDiscovery.load();
    void this.views.load();
  }

  protected openCreate(status: TaskStatus = 'backlog'): void {
    this.createStatus.set(status);
  }

  protected closeCreate(): void {
    this.createStatus.set(null);
  }

  protected async submitCreate(draft: TaskCreateDraft): Promise<void> {
    if (this.creating()) return;
    this.creating.set(true);
    try {
      const result = await this.store.createTask({
        title: draft.title,
        type: draft.type,
        ...(draft.status === 'backlog' ? {} : { status: draft.status }),
        ...(draft.description ? { description: draft.description } : {}),
      });
      if (result?.success) this.createStatus.set(null);
    } finally {
      this.creating.set(false);
    }
  }

  protected openExclusions(): void {
    this.exclusionsOpen.set(true);
    void this.store.loadPrScanStatus();
  }

  protected closeExclusions(): void {
    this.exclusionsOpen.set(false);
    this.store.releasePrScanStatus();
  }

  protected openPalette(): void {
    this.paletteOpen.set(true);
  }

  protected closePalette(): void {
    this.paletteOpen.set(false);
  }

  protected async openSweep(): Promise<void> {
    await this.store.previewSweep(this.sweepDays);
  }

  protected async confirmSweep(): Promise<void> {
    await this.store.applySweep(this.sweepDays);
  }

  /**
   * Ctrl+K / Cmd+K opens the palette — scoped to this host, and ignored while
   * typing in a field so it never steals a keystroke from text entry.
   */
  protected onKeyDown(event: KeyboardEvent): void {
    if (isTextEntryTarget(event.target)) return;
    if (event.key === 'Escape') {
      this.onDetailEscape(event);
      return;
    }
    if (event.altKey) return;
    if (!event.ctrlKey && !event.metaKey) return;
    if (event.key.toLowerCase() !== 'k') return;

    this.openPalette();
    event.preventDefault();
    event.stopPropagation();
  }

  /** Dispatch a palette command through the same paths the UI uses. */
  protected onPaletteRun(action: TaskPaletteAction): void {
    this.closePalette();
    switch (action.kind) {
      case 'openTask':
        this.onOpenTask(action.taskId);
        return;
      case 'applyView':
        void this.views.applyView(action.viewId);
        return;
      case 'setStatus':
        void this.store.updateStatus(
          action.taskId,
          action.status,
          action.target === undefined ? undefined : { target: action.target },
        );
        return;
      case 'setLabels':
        void this.store.applyMetadata(
          action.taskId,
          { labels: [...action.labels] },
          {
            ...(action.target === undefined ? {} : { target: action.target }),
            expectLabels: [...action.expectLabels],
          },
        );
        return;
      case 'bulkSetStatus':
        // Through the confirmation gate, never straight to the bulk write.
        this.store.requestBulkStatus(action.status);
        return;
      case 'createTask':
        this.openCreate();
        return;
      case 'setFilter':
        this.store.setFilter(action.filter);
        return;
      case 'clearFilter':
        this.store.clearFilter();
        return;
      case 'openExclusions':
        this.openExclusions();
        return;
      case 'reindex':
        void this.store.reindex();
        return;
      default: {
        const unhandled: never = action;
        void unhandled;
        return;
      }
    }
  }

  protected onTaskToggle(taskId: string): void {
    this.store.toggleSelection(taskId);
  }

  protected onSelectionToggle(toggle: TaskSelectionToggle): void {
    if (toggle.range) {
      this.store.selectRangeTo(toggle.taskId);
      return;
    }
    this.store.toggleSelection(toggle.taskId);
  }

  /** Escape closes detail first, then clears a board selection. */
  protected onBoardEscape(): void {
    if (this.store.selectedTaskId() !== null) {
      this.onCloseTask();
      return;
    }
    if (this.store.selectionCount() > 0) {
      this.store.clearSelection();
    }
  }

  /**
   * Escape on the detail page goes back, as it closed the old side panel —
   * unless something inside the page already handled it. The hidden board's
   * own Escape path cannot fire then, so this is the only one.
   */
  private onDetailEscape(event: KeyboardEvent): void {
    if (!this.detailOpen() || event.defaultPrevented) return;
    // A dialog or the palette above the page owns its own Escape.
    const target = event.target;
    if (target instanceof Element && target.closest('dialog, [role="dialog"]'))
      return;
    event.preventDefault();
    this.onBoardEscape();
  }

  protected async onViewCreated(name: string): Promise<void> {
    if (await this.views.createView(name)) {
      this.viewNameDraft.set('');
    }
  }

  protected async onViewRenamed(rename: TaskViewRename): Promise<void> {
    if (await this.views.renameView(rename.id, rename.name)) {
      this.viewRenamingId.set(null);
      this.viewRenameDraft.set('');
    }
  }

  protected onStatusChange(change: TaskStatusChange): void {
    void this.store.updateStatus(change.taskId, change.status);
  }

  protected async onApplyMetadata(write: TaskMetadataWrite): Promise<void> {
    this.writing.set(true);
    try {
      await this.store.applyMetadata(write.taskId, write.patch);
    } finally {
      this.writing.set(false);
    }
  }

  protected onStartTask(request: TaskStartRequest): void {
    void this.taskStart.start(
      request.taskId,
      request.isolate,
      request.targetAgent,
    );
  }
}
