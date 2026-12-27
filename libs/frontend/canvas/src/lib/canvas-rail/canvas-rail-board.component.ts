import { TemplatePortal } from '@angular/cdk/portal';
import { PtahButtonDirective } from '@ptah-extension/ui';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  TemplateRef,
  ViewContainerRef,
  isDevMode,
  afterNextRender,
  afterRenderEffect,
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
import { NgTemplateOutlet } from '@angular/common';
import {
  ChildTabCloseBlocker,
  ConfirmationDialogService,
  InspectorShellController,
  PreviousSessionsDialogService,
  RailTranscriptRetentionCoordinator,
  RecentSessionsStore,
  TabManagerService,
} from '@ptah-extension/chat';
import { ChildTabCloseService } from '@ptah-extension/chat-state';
import {
  AppStateManager,
  LayoutBreakpointService,
  NavigationDrawerService,
  SURFACE_ACTIVE,
  VSCodeService,
} from '@ptah-extension/core';
import {
  SidebarTabComponent,
  StatsTileExpansionState,
  type CompactRailState,
} from '@ptah-extension/chat-ui';
import { CanvasStore } from '../canvas.store';
import {
  type CanvasRailSort,
  railWidthBand,
  railWidthPx,
} from '../canvas-board-mode';
import { CanvasLayoutService } from '../canvas-layout.service';
import { CanvasLayoutPersistenceService } from '../canvas-layout-persistence.service';
import { CanvasRenderMetricsService } from '../canvas-render-metrics.service';
import { CanvasDetailService } from '../canvas-detail/canvas-detail.service';
import { effectiveCanvasLaneKind } from '../canvas-detail/canvas-lane-view.component';
import {
  AgentMonitorStore,
  BackgroundAgentStore,
} from '@ptah-extension/chat-streaming';
import {
  CanvasInspectorDockComponent,
  injectCanvasInspectorDockState,
  isCanvasInspectorTabbable,
} from './canvas-inspector-dock.component';
import {
  CANVAS_DRAWER_RAIL_REGISTER,
  CanvasRailComponent,
} from './canvas-rail.component';
import { sameTileOrder, sortRailTiles } from './canvas-rail-grouping.util';
import {
  nextRailStatusMatch,
  railNeighbourAfterRemoval,
  railTreeMove,
} from './canvas-rail-tree';
import { CANVAS_RAIL_VIEW, type CanvasRailView } from './canvas-rail-view';
import {
  closeFinishedChild,
  railClearFinishedConfirm,
  railClearFinishedMessage,
  type RailClearResult,
} from './canvas-rail-clear-finished';
import { CanvasFocusAreaComponent } from './canvas-focus-area.component';
import { focusNeighbourCard, restoreBoardFocus } from './canvas-board-focus';
import {
  LucideAngularModule,
  RotateCw,
  TriangleAlert,
  X,
} from 'lucide-angular';
// Referenced only inside the empty board's `@defer` block, so the hero and its
// vitals molecules load in a lazy chunk (canvas-empty-board.lazy-boundary.spec.ts).
import { CanvasEmptyBoardComponent } from './canvas-empty-board.component';
import {
  checkRailGeometry,
  railCardHeight,
  sampleRailGeometry,
  type RailGeometryBaseline,
} from './canvas-rail-geometry';

const TABBABLE =
  'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';
/** Open layers inside a pane that own their focus: Details dialog, menus, an overlay dock. */
const PANE_OVERLAYS = '[role="dialog"], [role="menu"]';
// Compact the left rail before two rails crowd the session pane.
const RAIL_AUTO_COLLAPSE_PX = 720;

/** One current board condition, stamped by the shell so a refreshed source can reappear. */
export interface CanvasBoardNotice {
  readonly kind: 'write-failure' | 'read-only' | 'cap';
  readonly text: string;
  readonly key: string;
}

interface RailCloseRequest {
  readonly workspacePath: string;
  readonly removedId: string;
  readonly previousVisible: readonly string[];
  readonly wasSelected: boolean;
  readonly wasSplit: boolean;
  readonly survivor: string | null;
  readonly focusOwner: Element | null;
  readonly finishRender?: () => void;
}

@Component({
  selector: 'ptah-canvas-rail-board',
  standalone: true,
  imports: [
    PtahButtonDirective,
    CanvasRailComponent,
    CanvasInspectorDockComponent,
    CanvasFocusAreaComponent,
    CanvasEmptyBoardComponent,
    SidebarTabComponent,
    NgTemplateOutlet,
    LucideAngularModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    RailTranscriptRetentionCoordinator,
    InspectorShellController,
    StatsTileExpansionState,
    {
      provide: CANVAS_DRAWER_RAIL_REGISTER,
      useFactory: () => {
        const board = inject(CanvasRailBoardComponent);
        return (view: CanvasRailView | null) => board.setDrawerRailView(view);
      },
    },
  ],
  host: {
    class: 'block h-full min-h-0',
    '[style.display]': 'visible() ? null : "none"',
    'data-canvas-board-mode': 'rail',
    '[attr.data-canvas-live-views]': 'liveViews()',
    '[attr.data-canvas-focus-swaps]': 'focusSwaps()',
    '[attr.data-canvas-rail-shifts]': 'railShifts()',
    '[attr.data-canvas-rail-order-mismatches]': 'railOrderMismatches()',
    '(keydown)': 'onTabKey($event)',
  },
  styles: [
    `
      :host-context([data-glass='on']) .canvas-rail-board-layout {
        gap: 8px;
      }
      @media (max-width: 639.98px),
        (max-height: 499.98px) and (max-width: 1023.98px) {
        ::ng-deep ptah-canvas-rail [data-action='open-beside'] {
          display: none;
        }
      }
      @keyframes rail-pane-enter {
        from {
          opacity: 0;
          transform: translateX(8px);
        }
        to {
          opacity: 1;
          transform: translateX(0);
        }
      }
      @media (prefers-reduced-motion: no-preference) {
        .rail-pane-enter {
          animation: rail-pane-enter 180ms var(--ptah-ease-soft) both;
        }
        [data-testid='rail-pane-container']:has(> .rail-pane-enter) {
          overflow: clip;
        }
      }
    `,
  ],
  template: `
    @if (visible()) {
      <div
        class="canvas-rail-board-layout relative flex h-full min-h-0 min-w-0"
      >
        @if (isExpanded()) {
          <!-- While the board is empty the Rail stays mounted (its instance and
               scroll survive) but hidden behind the Sessions tab below. -->
          <ptah-canvas-rail
            [style.display]="railHidden() ? 'none' : null"
            [attr.inert]="compactSheetOpen() ? '' : null"
            [tiles]="orderedTiles()"
            [workspacePath]="workspacePath()"
            [states]="railStates()"
            [focusedTabId]="focusedId()"
            [density]="board().railDensity"
            [sort]="board().railSort"
            [revealRequest]="store.revealRequest()"
            [repairHold]="closeRepairHold()"
            [collapsed]="effectiveCollapsed()"
            [autoCollapsed]="autoCollapsed()"
            [band]="band()"
            [runningCount]="store.runningSessionCount()"
            [runningLimit]="store.runningLimit()"
            [capMessage]="store.runningCapMessage()"
            [canStart]="!store.showsStartBlock()"
            [canAdd]="store.canAddTile()"
            [holdTabId]="holdTabId()"
            [surfaceActive]="surfaceActive()"
            [previousSessionsOpen]="previousSessions.isOpen()"
            [splitDisabledReason]="splitDisabledReason()"
            (focusRequested)="focus($event)"
            (collapseToggled)="toggleCollapse()"
            (densityToggled)="toggleDensity()"
            (sortToggled)="toggleSort()"
            (jumpTo)="jumpTo($event)"
            (newSession)="newSession($event)"
            (previousSessionsRequested)="previousSessions.open()"
            (scrolled)="store.setRailScrollTop(workspacePath(), $event)"
            (railState)="onRailState($event)"
            (announced)="announce($event)"
            (staleAction)="
              announce('This request has changed. Open the current request.')
            "
            (lanesRequested)="onLanesRequested($event)"
            (openBesideRequested)="openBeside($event)"
            (moveUpRequested)="move($event, -1)"
            (moveDownRequested)="move($event, 1)"
            (closeRequested)="close($event)"
            (clearFinishedRequested)="clearFinished($event)"
          />
        }
        <ng-template #drawerRailTemplate>
          <ptah-canvas-rail
            presentation="drawer"
            [tiles]="orderedTiles()"
            [workspacePath]="workspacePath()"
            [states]="railStates()"
            [focusedTabId]="focusedId()"
            density="comfortable"
            [sort]="drawerSort()"
            [revealRequest]="store.revealRequest()"
            [repairHold]="closeRepairHold()"
            [collapsed]="false"
            [autoCollapsed]="false"
            [band]="band()"
            [runningCount]="store.runningSessionCount()"
            [runningLimit]="store.runningLimit()"
            [capMessage]="store.runningCapMessage()"
            [canStart]="!store.showsStartBlock()"
            [canAdd]="store.canAddTile()"
            [holdTabId]="holdTabId()"
            [surfaceActive]="drawerSurfaceActive()"
            [previousSessionsOpen]="previousSessions.isOpen()"
            [splitDisabledReason]="splitDisabledReason()"
            (focusRequested)="focusFromDrawer($event)"
            (sortToggled)="toggleDrawerSort()"
            (jumpTo)="jumpTo($event)"
            (newSession)="newSession($event)"
            (previousSessionsRequested)="previousSessions.open()"
            (scrolled)="onDrawerScroll($event)"
            (railState)="onRailState($event)"
            (announced)="announce($event)"
            (staleAction)="
              announce('This request has changed. Open the current request.')
            "
            (lanesRequested)="onLanesRequested($event)"
            (openBesideRequested)="openBeside($event)"
            (moveUpRequested)="move($event, -1)"
            (moveDownRequested)="move($event, 1)"
            (closeRequested)="close($event)"
            (clearFinishedRequested)="clearFinished($event)"
          />
        </ng-template>
        @if (orderedTiles().length === 0) {
          <!-- The hero is lazy: everything it pulls in (vitals store, rings,
               stat molecules) stays out of the initial bundle. -->
          @defer (on immediate) {
            <ptah-canvas-empty-board
              [workspacePath]="workspacePath()"
              [visible]="surfaceActive()"
              [notice]="notice()"
              [newSessionBlockReason]="newSessionBlockReason()"
              (newSessionRequested)="newSession($event)"
              (noticeDismissed)="noticeDismissed.emit($event)"
              (previousSessionsRequested)="previousSessions.open()"
            />
          } @placeholder {
            <!-- The notice is the board's: it shows here too, so a condition
                 raised while the chunk loads is never lost. -->
            <div
              class="order-first flex min-h-0 min-w-0 flex-1 flex-col"
              data-testid="canvas-empty-board-placeholder"
            >
              @if (notice()) {
                <div class="mx-auto w-full max-w-[588px] shrink-0 p-4">
                  <ng-container [ngTemplateOutlet]="noticeTemplate" />
                </div>
              }
            </div>
          } @error {
            <!-- A failed chunk load is cached by Angular and the module
                 loader, so a remount would fail again: Reload restarts the
                 renderer instead (as electron-shell's welcome). -->
            <div
              class="order-first flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
              data-testid="canvas-empty-board-error"
            >
              @if (notice()) {
                <div class="w-full max-w-[588px]">
                  <ng-container [ngTemplateOutlet]="noticeTemplate" />
                </div>
              }
              <p class="text-sm text-base-content" role="alert">
                The workspace overview could not load.
              </p>
              <button
                ptahButton
                variant="primary"
                size="sm"
                type="button"
                (click)="reloadWindow()"
              >
                <lucide-angular
                  [img]="reloadIcon"
                  class="size-3.5"
                  aria-hidden="true"
                />
                Reload
              </button>
            </div>
          }
          @if (isExpanded()) {
            <ptah-sidebar-tab
              data-sessions-tab
              label="Sessions"
              side="right"
              [isOpen]="emptyRailOpen()"
              [newCount]="0"
              (toggled)="emptyRailOpen.set(!emptyRailOpen())"
            />
          }
        } @else {
          <div
            class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto"
            [attr.data-glass-surface]="isElectron ? null : 'chrome'"
          >
            @if (notice()) {
              <div class="mx-auto w-full max-w-[780px] shrink-0 p-4">
                <ng-container [ngTemplateOutlet]="noticeTemplate" />
              </div>
            }
            <div
              class="flex min-h-0 min-w-0 flex-1 overflow-x-auto compact:overflow-x-hidden"
              [class.overflow-y-auto]="splitStacked() && splitVisible()"
              [class.overflow-y-hidden]="!splitStacked() || !splitVisible()"
              [class.flex-col]="splitStacked() && splitVisible()"
              [class.flex-row]="!splitStacked() || !splitVisible()"
              [class.gap-1]="splitVisible()"
              [attr.inert]="compactSheetOpen() ? '' : null"
              data-testid="rail-pane-container"
            >
              @for (side of sides; track side) {
                @if (paneTab(side); as id) {
                  @let orchestratorLane =
                    effectiveLaneKind(id) === 'orchestrator';
                  <section
                    class="relative flex-1"
                    data-testid="canvas-tile"
                    [animate.enter]="splitVisible() ? 'rail-pane-enter' : ''"
                    [class.min-w-[360px]]="splitVisible()"
                    [class.min-w-0]="!splitVisible()"
                    [class.min-h-0]="!splitVisible() || !splitStacked()"
                    [class.min-h-[240px]]="splitVisible() && splitStacked()"
                    [class.overflow-hidden]="orchestratorLane"
                    [class.overflow-y-auto]="!orchestratorLane"
                    [class.border-base-content-muted]="splitVisible()"
                    [class.border-l]="
                      splitVisible() &&
                      !splitStacked() &&
                      paneNumber(side) === 2
                    "
                    [class.border-t]="
                      splitVisible() && splitStacked() && paneNumber(side) === 2
                    "
                    [attr.data-pane-divider]="
                      splitVisible() && paneNumber(side) === 2
                        ? splitStacked()
                          ? 'horizontal'
                          : 'vertical'
                        : null
                    "
                    [style.order]="visualOrder().indexOf(side)"
                    [attr.data-pane-side]="side"
                    [attr.aria-label]="paneLabel(side, id)"
                    (click)="activatePane(side)"
                    (focusin)="activatePane(side)"
                  >
                    <ptah-canvas-focus-area
                      class="block h-full min-h-0 min-w-0"
                      [focusedTabId]="id"
                      [paneId]="side"
                      [paneFocused]="activeSide() === side"
                      [splitDisplayed]="splitVisible()"
                      (toggleDetailsRequested)="toggleDetails()"
                      (closeSplitRequested)="closeSplit()"
                      (closePaneRequested)="closePane($event)"
                      (swapPanesRequested)="swapPanes()"
                    />
                  </section>
                }
              }
            </div>
          </div>
        }
        <ng-template #noticeTemplate>
          @if (notice(); as currentNotice) {
            <div
              class="surface-3 mx-auto flex min-h-12 w-full items-center gap-3 rounded-lg border border-warning px-3 py-2.5 text-sm text-base-content"
              [attr.role]="currentNotice.kind === 'cap' ? 'status' : 'alert'"
              data-testid="canvas-board-notice"
            >
              <lucide-angular
                [img]="alertIcon"
                class="size-4 shrink-0"
                aria-hidden="true"
              /><span class="flex-1">{{ currentNotice.text }}</span>
              <button
                ptahButton
                variant="ghost"
                size="xs"
                type="button"
                aria-label="Dismiss notice"
                (click)="noticeDismissed.emit(currentNotice.key)"
              >
                <lucide-angular
                  [img]="closeIcon"
                  class="size-3.5"
                  aria-hidden="true"
                />
              </button>
            </div>
          }
        </ng-template>
        <ptah-canvas-inspector-dock
          [root]="boardElement"
          [focusedId]="focusedId()"
          [splitDisplayed]="splitDisplayed()"
          [visible]="visible()"
          [compactSheet]="compactSheet()"
          [dockShown]="dockShown()"
          [availableWidth]="dockAvailableWidth()"
          [panelId]="inspectorPanelId(focusedId() ?? '')"
          [stats]="stats.inputs()"
          [state]="railStates().get(focusedId() ?? '') ?? 'idle'"
          [(dockOpen)]="dockOpen"
          [(detailsOpen)]="detailsOpen"
          (layoutChanged)="anchor()"
        />
      </div>
      <div class="sr-only" aria-live="polite" data-canvas-rail-announcement>
        {{ announcement() }}
      </div>
    }
  `,
})
export class CanvasRailBoardComponent {
  readonly isElectron = inject(VSCodeService).isElectron;
  readonly reloadIcon = RotateCw;
  readonly alertIcon = TriangleAlert;
  readonly closeIcon = X;
  readonly sides = ['left', 'right'] as const;
  readonly workspacePath = input.required<string>();
  readonly visible = input.required<boolean>();
  readonly notice = input<CanvasBoardNotice | null>(null);
  readonly noticeDismissed = output<string>();
  /** The footer or empty board asked for the host's named New session popover. */
  readonly newSessionRequested = output<HTMLElement>();
  readonly recentSessions = inject(RecentSessionsStore);
  readonly store = inject(CanvasStore);
  readonly previousSessions = inject(PreviousSessionsDialogService);
  readonly layout = inject(CanvasLayoutService);
  readonly persistence = inject(CanvasLayoutPersistenceService);
  readonly detail = inject(CanvasDetailService);
  private readonly monitor = inject(AgentMonitorStore);
  private readonly background = inject(BackgroundAgentStore);
  readonly metrics = inject(CanvasRenderMetricsService);
  private readonly tabs = inject(TabManagerService);
  private readonly confirmation = inject(ConfirmationDialogService);
  private readonly childTabCloser = inject(ChildTabCloseService);
  sessionTab(id: string) {
    return this.tabs.findTabByIdAcrossWorkspaces(id)?.tab;
  }
  inspectorPanelId(id: string): string {
    return `rail-${this.paneTab('right') === id ? 'right' : 'left'}-lane-panel`;
  }
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly boardElement = this.host.nativeElement;
  private readonly inlineRailView = viewChild(CANVAS_RAIL_VIEW);
  private readonly drawerRailView = signal<CanvasRailView | null>(null);
  readonly railView = computed(
    () => this.inlineRailView() ?? this.drawerRailView() ?? undefined,
  );
  private readonly drawerRailTemplate =
    viewChild<TemplateRef<unknown>>('drawerRailTemplate');
  private readonly vcr = inject(ViewContainerRef);
  private readonly inspector = viewChild(CanvasInspectorDockComponent);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly breakpoints = inject(LayoutBreakpointService, {
    optional: true,
  });
  private readonly navDrawer = inject(NavigationDrawerService, {
    optional: true,
  });
  private readonly appState = inject(AppStateManager, { optional: true });
  // Keep the rail inline wherever the shell has no drawer opener.
  readonly usesDrawerRail = computed(
    () =>
      this.isElectron &&
      !!this.navDrawer &&
      (this.breakpoints?.isCompact() ?? false),
  );
  readonly isExpanded = computed(() => !this.usesDrawerRail());

  setDrawerRailView(view: CanvasRailView | null): void {
    this.drawerRailView.set(view);
  }
  readonly railStates = signal<ReadonlyMap<string, CompactRailState>>(
    new Map(),
  );
  readonly holdTabId = signal<string | null>(null);
  readonly activeSide = signal<'left' | 'right'>('left');
  readonly otherTabId = signal<string | null>(null);
  readonly visualOrder = signal<readonly ('left' | 'right')[]>([
    'left',
    'right',
  ]);
  readonly splitDisplayed = computed(() => !!this.otherTabId());
  readonly splitVisible = computed(
    () => this.splitDisplayed() && !(this.breakpoints?.isCompact() ?? false),
  );
  readonly splitStacked = computed(() => this.layout.containerWidth() < 1440);
  effectiveLaneKind(
    tabId: string,
  ): 'orchestrator' | 'cli' | 'subagent' | 'background' {
    const sessionId =
      this.tabs.findTabByIdAcrossWorkspaces(tabId)?.tab.claudeSessionId ?? null;
    return effectiveCanvasLaneKind(
      this.detail.laneKeyFor(tabId),
      sessionId,
      this.monitor,
      this.background,
    );
  }
  readonly splitDisabledReason = computed(() =>
    this.orderedTiles().length < 2
      ? 'Open another session first to split'
      : null,
  );
  private closeQueue: Promise<void> | null = null;
  private readonly pendingClose = signal<RailCloseRequest | null>(null);
  private readonly bulkCloseWorkspace = signal<string | null>(null);
  private readonly currentClose = computed(() => {
    const request = this.pendingClose();
    return request?.workspacePath === this.workspacePath() && this.visible()
      ? request
      : null;
  });
  readonly closeRepairHold = computed(
    () =>
      this.currentClose() !== null ||
      (this.visible() && this.bulkCloseWorkspace() === this.workspacePath()),
  );
  private lastFocusedId: string | null = null;
  private lastOrderedIds: readonly string[] = [];
  private readonly parentActive =
    inject(SURFACE_ACTIVE, { optional: true }) ?? signal(true);
  /**
   * This board is the active workspace's AND the canvas surface is on screen.
   * A standalone route keeps the canvas mounted but hidden (`*ptahRetainWhile`),
   * so `visible()` alone would let a focus repair call `switchTab` behind the
   * user's back (C1).
   */
  readonly surfaceActive = computed(
    () => this.visible() && this.parentActive(),
  );
  readonly drawerSurfaceActive = computed(
    () => this.visible() && (this.navDrawer?.isOpen() ?? false),
  );
  readonly announcement = signal('');
  readonly liveViews = signal(0);
  readonly focusSwaps = computed(() => {
    this.metrics.version();
    return this.metrics.snapshot().focusSwaps;
  });
  readonly railShifts = computed(() => {
    this.metrics.version();
    return this.metrics.snapshot().railShifts;
  });
  private readonly geometryOrderMismatches = signal(0);
  readonly railOrderMismatches = this.geometryOrderMismatches.asReadonly();
  readonly board = computed(() => this.store.boardFor(this.workspacePath()));
  private readonly drawerSorts = signal<ReadonlyMap<string, CanvasRailSort>>(
    new Map(),
  );
  readonly drawerSort = computed<CanvasRailSort>(
    () => this.drawerSorts().get(this.workspacePath()) ?? this.board().railSort,
  );
  private readonly activeSort = computed<CanvasRailSort>(() =>
    this.usesDrawerRail() ? this.drawerSort() : this.board().railSort,
  );
  /** Display order before grouping; the same order the rail renders. */
  readonly orderedTiles = computed(
    () =>
      sortRailTiles(
        this.store.tilesFor(this.workspacePath())(),
        this.activeSort(),
        this.railStates(),
        (tabId) =>
          this.tabs.findTabByIdAcrossWorkspaces(tabId)?.tab.lastActivityAt,
      ),
    { equal: sameTileOrder },
  );
  readonly isEmptyBoard = computed(() => this.orderedTiles().length === 0);
  /**
   * The Sessions tab of an empty board. Transient: it is never persisted (so
   * `store.setRailCollapsed` is untouched) and closes again on every change
   * between empty and populated; the first tile shows the normal Rail with its
   * persisted collapsed state.
   */
  readonly emptyRailOpen = linkedSignal({
    source: this.isEmptyBoard,
    computation: () => false,
  });
  readonly railHidden = computed(
    () => this.isEmptyBoard() && !this.emptyRailOpen(),
  );
  readonly focusedId = computed(() => {
    const tiles = this.orderedTiles();
    const id = this.store.focusedTabIdFor(this.workspacePath());
    const ids = new Set(tiles.map((tile) => tile.tabId));
    const request = this.currentClose();
    if (request?.wasSelected && !ids.has(request.removedId)) {
      return railNeighbourAfterRemoval(
        request.previousVisible,
        request.previousVisible.filter((candidate) => ids.has(candidate)),
        request.removedId,
      );
    }
    return id && ids.has(id) ? id : (tiles[0]?.tabId ?? null);
  });
  readonly focusedTab = computed(() => {
    const id = this.focusedId();
    return id ? (this.tabs.findTabByIdAcrossWorkspaces(id)?.tab ?? null) : null;
  });
  private readonly inspectorState = injectCanvasInspectorDockState({
    focusedId: this.focusedId,
    focusedTab: this.focusedTab,
    width: this.layout.containerWidth,
    leftRailWidth: () =>
      this.isExpanded()
        ? railWidthPx(this.effectiveCollapsed(), this.band())
        : 0,
    splitDisplayed: this.splitDisplayed,
  });
  readonly detailsOpen = this.inspectorState.detailsOpen;
  readonly compactSheet = this.inspectorState.compactSheet;
  readonly compactSheetOpen = this.inspectorState.compactSheetOpen;
  readonly stats = this.inspectorState.stats;
  readonly dockOpen = this.inspectorState.dockOpen;
  readonly dockShown = this.inspectorState.dockShown;
  readonly dockAvailableWidth = this.inspectorState.dockAvailableWidth;
  readonly band = computed(() => railWidthBand(this.layout.containerWidth()));
  readonly newSessionBlockReason = computed(() =>
    this.store.showsStartBlock() ? this.store.runningCapMessage() : null,
  );
  /** The board width forces the 56 px Rail, whatever the persisted preference. */
  readonly autoCollapsed = computed(
    () =>
      (this.layout.containerWidth() > 0 &&
        this.layout.containerWidth() < RAIL_AUTO_COLLAPSE_PX) ||
      (!this.splitDisplayed() && this.band() === 'sm' && this.dockOpen()),
  );
  readonly effectiveCollapsed = computed(
    () => this.board().railCollapsed || this.autoCollapsed(),
  );
  private geometryBaseline: RailGeometryBaseline | null = null;
  private restoredScroll = false;
  private drawerRestoredScroll = false;
  private readonly drawerScrollTops = new Map<string, number>();

  constructor() {
    effect((onCleanup) => {
      const tpl = this.drawerRailTemplate();
      const register = this.visible() && !this.isExpanded() && !!tpl;
      const drawer = this.navDrawer;
      if (!register || !drawer) return;
      const portal = new TemplatePortal(
        tpl,
        this.vcr,
        undefined,
        this.injector,
      );
      untracked(() => drawer.registerSessionListPortal(portal));
      onCleanup(() => {
        drawer.clearSessionListPortal(portal);
      });
    });
    effect(() => {
      const isEmpty = this.isEmptyBoard();
      const visible = this.visible();
      const workspacePath = this.workspacePath();
      if (visible && isEmpty)
        untracked(() => void this.recentSessions.load(workspacePath));
    });
    effect((onCleanup) => {
      if (!this.visible()) return;
      const document = this.host.nativeElement.ownerDocument;
      const window = document.defaultView;
      // A press places a caret, and its `selectionchange` fires before
      // `pointerup`; the press hold must survive it, so `up` re-reads instead.
      const activePointerIds = new Set<number>();
      const stopTracking = () => {
        document.removeEventListener('pointerup', up);
        document.removeEventListener('pointercancel', up);
        this.host.nativeElement.removeEventListener(
          'lostpointercapture',
          lostCapture,
        );
        window?.removeEventListener('blur', releaseAll);
        document.removeEventListener('visibilitychange', hidden);
      };
      const releaseAll = () => {
        if (activePointerIds.size === 0) return;
        activePointerIds.clear();
        stopTracking();
        selection();
      };
      const hidden = () => {
        if (document.hidden) releaseAll();
      };
      // One pointer losing capture ends only that pointer; the hold ends with
      // the last tracked pointer, exactly as the last `up` does.
      const lostCapture = (event: PointerEvent) => up(event);
      const selection = () => {
        if (activePointerIds.size > 0) return;
        // Hold only for selected text. A collapsed caret (left by a plain click,
        // or by a focused field such as the Rename input) is not a selection to
        // protect; holding on it kept a renamed card's visible title stale.
        const current = document.getSelection();
        const node =
          current && !current.isCollapsed && current.toString()
            ? current.anchorNode
            : null;
        const element = node instanceof Element ? node : node?.parentElement;
        this.holdTabId.set(
          element && this.host.nativeElement.contains(element)
            ? (element.closest<HTMLElement>('[data-rail-card]')?.dataset[
                'tabId'
              ] ?? null)
            : null,
        );
      };
      const down = (event: PointerEvent) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (activePointerIds.size === 0) {
          document.addEventListener('pointerup', up);
          document.addEventListener('pointercancel', up);
          this.host.nativeElement.addEventListener(
            'lostpointercapture',
            lostCapture,
          );
          window?.addEventListener('blur', releaseAll);
          document.addEventListener('visibilitychange', hidden);
        }
        activePointerIds.add(event.pointerId);
        this.holdTabId.set(
          target.closest<HTMLElement>('[data-rail-card]')?.dataset['tabId'] ??
            null,
        );
      };
      const up = (event: PointerEvent) => {
        if (
          !activePointerIds.delete(event.pointerId) ||
          activePointerIds.size > 0
        )
          return;
        stopTracking();
        selection();
      };
      document.addEventListener('selectionchange', selection);
      this.host.nativeElement.addEventListener('pointerdown', down);
      onCleanup(() => {
        document.removeEventListener('selectionchange', selection);
        this.host.nativeElement.removeEventListener('pointerdown', down);
        stopTracking();
        activePointerIds.clear();
        // A hide or destroy mid-press ends the press; no card stays held.
        this.holdTabId.set(null);
      });
    });
    effect(() => {
      const ids = new Set(this.orderedTiles().map((tile) => tile.tabId));
      const states = this.railStates();
      if ([...states.keys()].every((id) => ids.has(id))) return;
      this.railStates.set(new Map([...states].filter(([id]) => ids.has(id))));
    });
    effect(() => {
      const ids = new Set(this.orderedTiles().map((tile) => tile.tabId));
      const focused = this.store.focusedTabIdFor(this.workspacePath());
      const other = this.otherTabId();
      const writable = this.surfaceActive();
      const request = this.currentClose();
      if (request && !ids.has(request.removedId)) return;
      if (!other && !this.activeId() && ids.size) {
        const removedAt = this.lastOrderedIds.indexOf(this.lastFocusedId ?? '');
        const neighbours =
          removedAt < 0
            ? []
            : [
                ...this.lastOrderedIds.slice(removedAt + 1),
                ...this.lastOrderedIds.slice(0, removedAt).reverse(),
              ];
        this.lastFocusedId = neighbours.find((id) => ids.has(id)) ?? null;
      }
      this.lastOrderedIds = [...ids];
      if (!this.visible()) {
        if (other) {
          // C2: the focused pane's tab is gone, so the other pane survives the collapse.
          if (!this.activeId() && ids.has(other)) this.lastFocusedId = other;
          this.collapseSplit();
        }
        return;
      }
      // C1: store writes (`focusTile` -> `switchTab`) wait for an active surface;
      // `lastFocusedId` keeps the choice and this effect re-runs on activation.
      if (!other && ids.size && (!focused || !ids.has(focused))) {
        const id = this.activeId() ?? [...ids][0];
        this.lastFocusedId = id;
        if (writable && focused !== id)
          this.store.focusTile(id, { reveal: false });
        return;
      }
      if (
        other &&
        (!ids.has(other) || !ids.has(focused ?? this.lastFocusedId ?? ''))
      ) {
        const survivor = ids.has(other) ? other : this.activeId();
        this.collapseSplit();
        if (writable && survivor && focused !== survivor)
          this.store.focusTile(survivor, { reveal: false });
        this.lastFocusedId = survivor;
        this.announce('Split closed because a session was removed.');
        return;
      }
      if (!focused || !ids.has(focused) || focused === this.lastFocusedId)
        return;
      if (other && focused === other) {
        this.otherTabId.set(this.lastFocusedId);
        this.activeSide.set(this.opposite(this.activeSide()));
      } else if (other) {
        this.announceReplaced(focused);
      }
      this.lastFocusedId = focused;
      this.assertDistinct();
    });
    let wasStacked = this.splitStacked();
    effect(() => {
      const stacked = this.splitStacked();
      if (stacked !== wasStacked && this.splitDisplayed()) {
        this.announce(
          stacked
            ? 'Sessions stacked top and bottom.'
            : 'Sessions side by side.',
        );
      }
      wasStacked = stacked;
    });
    effect(() => {
      const failed = this.persistence.writeFailed();
      if (failed && this.visible())
        this.announce('Layout changes could not be saved.');
    });
    let wasCompact = this.compactSheet();
    let dockWasOpen = false; // Capture the bound input state on the first effect run.
    effect(() => {
      const compact = this.compactSheet();
      // A hidden board measures 0 px; that is not a resize across the threshold.
      if (this.layout.containerWidth() === 0) return;
      // One resize can cross sm/md and 400 px at once; the band reset (D-3) has
      // then already closed `dockOpen`, so hand off the state from the last run.
      const dockOpenBefore = dockWasOpen;
      dockWasOpen = this.dockOpen();
      if (compact === wasCompact) return;
      wasCompact = compact;
      untracked(() =>
        this.inspector()?.handOffInspector(compact, dockOpenBefore),
      );
    });
    let previousBand = this.band();
    effect(() => {
      const band = this.band();
      if (band !== previousBand) {
        previousBand = band;
        this.anchor();
      }
    });
    afterRenderEffect(() => {
      const request = this.pendingClose();
      if (!request) return;
      if (this.currentClose() !== request) {
        this.pendingClose.set(null);
        request.finishRender?.();
        return;
      }
      const rail = this.railView();
      const finish = request.finishRender;
      if (
        !finish ||
        !rail ||
        rail.consumedTileIds().has(request.removedId) ||
        rail.visibleIds().includes(request.removedId)
      )
        return;
      untracked(() => {
        try {
          const focusDeferred = this.applyClose(request, rail.visibleIds());
          if (focusDeferred)
            afterNextRender(finish, { injector: this.injector });
          else finish();
        } catch (error) {
          finish();
          throw error;
        } finally {
          this.pendingClose.set(null);
        }
      });
    });
    afterRenderEffect(() => {
      // Pane hosts mount and unmount with the pane tabs (Open beside, Close pane),
      // so the live-view count must re-measure when they change.
      for (const side of this.sides) this.paneTab(side);
      const mounted = this.host.nativeElement.querySelectorAll(
        'ptah-canvas-lane-view',
      ).length;
      if (this.liveViews() !== mounted) this.liveViews.set(mounted);
      if (!this.visible()) return;
      const rail = this.railView();
      const density = this.board().railDensity;
      const collapsed = this.effectiveCollapsed();
      this.railStates();
      const cards = [
        ...(this.list()?.querySelectorAll<HTMLElement>('[data-rail-card]') ??
          []),
      ];
      if (this.usesDrawerRail()) {
        if (!this.drawerRestoredScroll) {
          const list = this.list();
          if (list) {
            this.drawerRestoredScroll = true;
            list.scrollTop = Math.min(
              this.drawerScrollTops.get(this.workspacePath()) ?? 0,
              Math.max(0, list.scrollHeight - list.clientHeight),
            );
          }
        }
      } else {
        this.drawerRestoredScroll = false;
        if (!this.restoredScroll) {
          const list = this.list();
          if (list) {
            this.restoredScroll = true;
            list.scrollTop = Math.min(
              this.board().railScrollTop,
              Math.max(0, list.scrollHeight - list.clientHeight),
            );
          }
        }
      }
      if (!rail || this.railHidden()) return;
      const sample = sampleRailGeometry(
        cards,
        `${density}|${collapsed}|${rail.layoutKey()}`,
      );
      const result = checkRailGeometry(
        this.geometryBaseline,
        sample,
        railCardHeight(density, collapsed),
        rail.visibleIds(),
      );
      this.geometryBaseline = result.baseline;
      if (result.orderMismatches)
        this.geometryOrderMismatches.update(
          (count) => count + result.orderMismatches,
        );
      if (result.shifts) this.metrics.increment('railShifts', result.shifts);
    });
  }
  private list(): HTMLElement | null {
    return (
      this.host.nativeElement.querySelector<HTMLElement>(
        'ptah-canvas-rail .overflow-y-auto',
      ) ??
      (this.isExpanded()
        ? null
        : this.host.nativeElement.ownerDocument.querySelector<HTMLElement>(
            '#ptah-navigation-drawer ptah-canvas-rail [data-rail-scroll]',
          ))
    );
  }

  anchor(targetId?: string): void {
    afterNextRender(
      () => {
        const list = this.list();
        const card = [
          ...(list?.querySelectorAll<HTMLElement>('[data-rail-card]') ?? []),
        ].find(
          (element) =>
            element.dataset['tabId'] === (targetId ?? this.focusedId()),
        );
        if (list && card) {
          const cardBounds = card.getBoundingClientRect();
          const top =
            cardBounds.top - list.getBoundingClientRect().top + list.scrollTop;
          const bottom = top + cardBounds.height;
          if (top < list.scrollTop) list.scrollTop = top;
          else if (bottom > list.scrollTop + list.clientHeight)
            list.scrollTop = bottom - list.clientHeight;
        }
      },
      { injector: this.injector },
    );
  }
  private opposite(side: 'left' | 'right'): 'left' | 'right' {
    return side === 'left' ? 'right' : 'left';
  }
  private assertDistinct(): void {
    if (
      isDevMode() &&
      this.otherTabId() &&
      this.otherTabId() === this.store.focusedTabIdFor(this.workspacePath())
    ) {
      throw new Error('Rail panes must show distinct sessions');
    }
  }
  private activeId(): string | null {
    const ids = this.orderedTiles().map((tile) => tile.tabId);
    const request = this.currentClose();
    if (request?.wasSelected && !ids.includes(request.removedId)) {
      return request.wasSplit ? null : this.focusedId();
    }
    const focused = this.store.focusedTabIdFor(this.workspacePath());
    if (focused && ids.includes(focused)) return focused;
    return this.lastFocusedId && ids.includes(this.lastFocusedId)
      ? this.lastFocusedId
      : null;
  }

  paneTab(side: 'left' | 'right'): string | null {
    if (this.breakpoints?.isCompact() && side !== this.activeSide())
      return null;
    const focused = this.store.focusedTabIdFor(this.workspacePath());
    const other = this.otherTabId();
    if (side !== this.activeSide()) {
      if (!other) return null;
      if (focused === other) {
        const fallback = this.activeId();
        return fallback !== other ? fallback : null;
      }
      return this.orderedTiles().some((tile) => tile.tabId === other)
        ? other
        : null;
    }
    return this.activeId();
  }
  /** Visual position of a pane: 1 for left/top, 2 for right/bottom. Follows Swap panes. */
  paneNumber(side: 'left' | 'right'): 1 | 2 {
    return this.visualOrder().indexOf(side) === 0 ? 1 : 2;
  }

  panePlace(side: 'left' | 'right'): 'Left' | 'Right' | 'Top' | 'Bottom' {
    const first = this.paneNumber(side) === 1;
    return this.splitStacked()
      ? first
        ? 'Top'
        : 'Bottom'
      : first
        ? 'Left'
        : 'Right';
  }

  paneLabel(side: 'left' | 'right', id: string): string {
    const title = this.title(id);
    return this.splitDisplayed()
      ? `${this.panePlace(side)} session: ${title}${this.activeSide() === side ? ', active' : ''}`
      : `Focused session: ${title}`;
  }

  activatePane(side: 'left' | 'right'): void {
    if (side === this.activeSide()) return;
    const id = this.otherTabId();
    if (!id) return;
    // A Rail card or lane action can write store focus before its event reaches
    // the board. The board's last focused tab is the pane being vacated.
    const current = this.lastFocusedId;
    if (!current || current === id) return;
    this.otherTabId.set(current);
    this.activeSide.set(side);
    this.lastFocusedId = id;
    this.store.focusTile(id);
    this.assertDistinct();
  }

  openBeside(id: string): void {
    if (this.breakpoints?.isCompact()) return;
    const ids = this.orderedTiles().map((tile) => tile.tabId);
    const current = this.activeId();
    if (!ids.includes(id) || !current || !ids.includes(current)) {
      this.announce('This session is no longer on this board.');
      return;
    }
    if (id === current) {
      this.announce('This session is already focused.');
      return;
    }
    if (id === this.otherTabId()) {
      this.activatePane(this.opposite(this.activeSide()));
      return;
    }
    if (!this.splitDisplayed()) {
      this.detailsOpen.set(false);
      this.activeSide.set('left');
    }
    this.otherTabId.set(current);
    this.activeSide.set(this.opposite(this.activeSide()));
    this.lastFocusedId = id;
    this.store.focusTile(id);
    this.assertDistinct();
    this.announce(`${this.title(id)} opened beside ${this.title(current)}.`);
  }
  /** Collapse to single focus; a new split always starts in the default visual order. */
  private collapseSplit(): void {
    this.otherTabId.set(null);
    this.visualOrder.set(['left', 'right']);
    this.detailsOpen.set(false);
  }
  /** Header "Close split": keep the active tab in its own host. */
  closeSplit(): void {
    if (!this.splitDisplayed()) return;
    this.lastFocusedId = this.activeId();
    this.collapseSplit();
    this.announce('Split closed.');
    this.restoreHeaderFocus();
  }
  /**
   * Header "Close pane": release the invoked pane's host. Closing the active
   * pane focuses the survivor, which stays in its own host; closing the
   * inactive pane leaves store focus untouched. No session is closed.
   */
  closePane(side: 'left' | 'right'): void {
    if (!this.splitDisplayed()) return;
    const closingActive = side === this.activeSide();
    const survivor = closingActive ? this.otherTabId() : this.activeId();
    this.collapseSplit();
    this.lastFocusedId = survivor;
    if (closingActive) {
      this.activeSide.set(this.opposite(side));
      if (
        survivor &&
        this.store.focusedTabIdFor(this.workspacePath()) !== survivor
      )
        this.store.focusTile(survivor, { reveal: false });
    }
    this.announce(`Pane closed. ${this.title(survivor ?? '')} stays open.`);
    this.restoreHeaderFocus();
  }
  /**
   * Header "Swap panes": only the CSS `order` of the two stable wrappers
   * changes. Tab ids, hosts, lane panel ids and transcripts stay put.
   */
  swapPanes(): void {
    if (!this.splitDisplayed()) return;
    const [first, second] = this.visualOrder();
    this.visualOrder.set([second, first]);
    const label = (side: 'left' | 'right') =>
      this.paneLabel(side, this.paneTab(side) ?? '');
    this.announce(`Panes swapped. ${label(second)}; ${label(first)}.`);
    this.restoreHeaderFocus();
  }

  move(id: string, direction: -1 | 1): void {
    if (this.activeSort() !== 'manual') {
      this.announce('Switch the rail to manual order to move sessions.');
      return;
    }
    const rail = this.railView();
    const storedIds = this.store
      .tilesFor(this.workspacePath())()
      .map((tile) => tile.tabId);
    const move = rail && railTreeMove(storedIds, rail.tree(), id, direction);
    if (!move) {
      this.announce('This session cannot move in that direction.');
      return;
    }
    this.geometryBaseline = null;
    this.store.reorderTiles(move.ids);
    this.announce(
      `${this.title(id)} moved to position ${move.position} of ${move.siblingCount}.`,
    );
    afterNextRender(() => this.railView()?.focusRow(id), {
      injector: this.injector,
    });
    this.anchor(id);
  }

  focus(id: string): void {
    if (id === this.otherTabId()) {
      this.activatePane(this.opposite(this.activeSide()));
      this.anchor();
      return;
    }
    if (this.splitDisplayed() && id !== this.lastFocusedId)
      this.announceReplaced(id);
    this.lastFocusedId = id;
    this.store.focusTile(id);
    this.anchor();
  }
  focusFromDrawer(id: string): void {
    this.focus(id);
    this.navDrawer?.close();
    if (
      !this.parentActive() &&
      this.appState &&
      this.appState.currentView() !== 'chat'
    ) {
      this.appState.setCurrentView('chat');
    }
  }
  toggleCollapse(): void {
    // A click cannot change what is shown here, so it must not rewrite the preference.
    if (this.autoCollapsed() || !this.isExpanded()) return;
    this.geometryBaseline = null;
    this.store.setRailCollapsed(
      this.workspacePath(),
      !this.board().railCollapsed,
    );
    this.anchor();
  }
  toggleDensity(): void {
    if (this.usesDrawerRail()) return;
    this.geometryBaseline = null;
    this.holdTabId.set(null);
    this.store.setRailDensity(
      this.workspacePath(),
      this.board().railDensity === 'dense' ? 'comfortable' : 'dense',
    );
    this.anchor();
  }
  toggleSort(): void {
    if (this.usesDrawerRail()) {
      this.toggleDrawerSort();
      return;
    }
    const sort = this.board().railSort === 'recent' ? 'manual' : 'recent';
    this.geometryBaseline = null;
    this.store.setRailSort(this.workspacePath(), sort);
    this.announce(
      sort === 'recent'
        ? 'Sessions sorted by recent activity.'
        : 'Sessions in manual order.',
    );
    this.anchor();
  }
  toggleDrawerSort(): void {
    const sort: CanvasRailSort =
      this.drawerSort() === 'recent' ? 'manual' : 'recent';
    this.geometryBaseline = null;
    this.drawerSorts.update((current) =>
      new Map(current).set(this.workspacePath(), sort),
    );
    this.announce(
      sort === 'recent'
        ? 'Sessions sorted by recent activity.'
        : 'Sessions in manual order.',
    );
    this.anchor();
  }
  onDrawerScroll(px: number): void {
    this.drawerScrollTops.set(
      this.workspacePath(),
      Number.isFinite(px) ? Math.max(0, Math.round(px)) : 0,
    );
  }
  toggleDetails(): void {
    this.inspector()?.toggleDetails();
  }
  closeDock(): void {
    this.inspector()?.closeDock();
  }
  /**
   * Footer and zero-tile empty-board "New session": ask the host to open its
   * one named popover. The board never creates a session itself; the host
   * stays the final cap gate and announces a refusal in its dock status line.
   */
  newSession(element: HTMLElement): void {
    this.newSessionRequested.emit(element);
  }
  /** Retry of the deferred empty board: restarts the renderer (see its `@error`). */
  reloadWindow(): void {
    this.host.nativeElement.ownerDocument.defaultView?.location.reload();
  }
  /** Called by the host after its popover added `id` to this board. */
  sessionCreated(id: string): void {
    this.geometryBaseline = null;
    this.focus(id);
  }
  private armClose(id: string, bulk = false): RailCloseRequest {
    const active = this.activeId();
    const other = this.otherTabId();
    const board = this.host.nativeElement;
    const request: RailCloseRequest = {
      workspacePath: this.workspacePath(),
      removedId: id,
      previousVisible: this.railView()?.visibleIds() ?? [],
      wasSelected: active === id,
      wasSplit: other !== null && (!bulk || active === id || other === id),
      survivor: active === id ? other : active,
      focusOwner: board.ownerDocument.activeElement,
    };
    this.pendingClose.set(request);
    return request;
  }

  private async enqueueClose(
    run: (release: () => void) => Promise<void>,
  ): Promise<void> {
    const previous = this.closeQueue;
    let resolve!: () => void;
    const done = new Promise<void>((finish) => {
      resolve = finish;
    });
    this.closeQueue = done;
    if (previous) await previous;
    let unregister: (() => void) | undefined;
    const release = () => {
      if (!this.destroyRef.destroyed) unregister?.();
      unregister = undefined;
      if (this.closeQueue === done) this.closeQueue = null;
      resolve();
    };
    if (this.destroyRef.destroyed) {
      release();
      return;
    }
    unregister = this.destroyRef.onDestroy(release);
    try {
      await run(release);
    } catch (error) {
      release();
      throw error;
    }
  }

  close(id: string): Promise<void> {
    const workspacePath = this.workspacePath();
    const rail = this.railView();
    return this.enqueueClose(async (release) => {
      if (
        this.workspacePath() !== workspacePath ||
        !this.visible() ||
        this.railView() !== rail ||
        !this.orderedTiles().some((tile) => tile.tabId === id)
      ) {
        release();
        return;
      }
      const request = this.armClose(id);
      let waitForRender = false;
      try {
        await this.store.removeTile(id);
        waitForRender =
          !this.destroyRef.destroyed &&
          this.currentClose() === request &&
          !this.orderedTiles().some((tile) => tile.tabId === id) &&
          !!this.railView();
        // Dispatch callers can render after awaiting close. The queue still
        // waits for the rendered projection and focus repair before advancing.
        if (waitForRender)
          this.pendingClose.set({ ...request, finishRender: release });
      } finally {
        if (!waitForRender) {
          const hadPending = this.pendingClose() === request;
          if (hadPending) this.pendingClose.set(null);
          if (
            hadPending &&
            !this.destroyRef.destroyed &&
            !this.orderedTiles().some((tile) => tile.tabId === id)
          ) {
            this.applyClose(
              request,
              this.orderedTiles().map((tile) => tile.tabId),
              false,
            );
          }
          release();
        }
      }
    });
  }

  private applyClose(
    request: RailCloseRequest,
    visibleIds: readonly string[],
    restoreFocus = true,
  ): boolean {
    const next = railNeighbourAfterRemoval(
      request.previousVisible,
      visibleIds,
      request.removedId,
    );
    this.geometryBaseline = null;
    if (request.wasSplit) {
      const survivor =
        this.orderedTiles().find((tile) => tile.tabId === request.survivor)
          ?.tabId ?? null;
      this.collapseSplit();
      this.lastFocusedId = survivor;
      if (request.wasSelected && survivor) {
        this.activeSide.update((side) => this.opposite(side));
        if (
          this.surfaceActive() &&
          this.store.focusedTabIdFor(request.workspacePath) !== survivor
        )
          this.store.focusTile(survivor, { reveal: false });
      }
      if (restoreFocus)
        this.announce('Split closed because a session was removed.');
    } else if (request.wasSelected && next) {
      this.lastFocusedId = next;
      if (this.surfaceActive()) this.store.focusTile(next, { reveal: false });
    }
    this.anchor();
    const board = this.host.nativeElement;
    const owner = request.focusOwner;
    if (
      restoreFocus &&
      (!owner?.isConnected ||
        owner === board.ownerDocument.body ||
        board.contains(owner))
    ) {
      const active = board.ownerDocument.activeElement;
      if (!active?.isConnected || active === board.ownerDocument.body) {
        if (next) {
          this.railView()?.focusRow(next);
          return false;
        }
        focusNeighbourCard(board, next, this.injector);
        return true;
      }
    }
    return false;
  }

  async clearFinished(parentId: string): Promise<void> {
    const rail = this.railView();
    const opening = rail?.clearFinishedView(parentId);
    if (!rail || !opening?.candidates.length) {
      this.announce(railClearFinishedMessage([], 0));
      rail?.focusClearFinishedTrigger(parentId);
      return;
    }

    const workspacePath = this.workspacePath();
    const inOrigin = () =>
      !this.destroyRef.destroyed &&
      this.workspacePath() === workspacePath &&
      this.tabs.activeWorkspacePath$() === workspacePath;
    const confirmed = await this.confirmation.confirm(
      railClearFinishedConfirm(opening.candidates.length, opening.parentTitle),
    );
    if (!confirmed) {
      this.restoreClearFinishedFocus(parentId, inOrigin, true);
      return;
    }

    const confirmingRail = inOrigin() ? this.railView() : undefined;
    const candidates =
      confirmingRail
        ?.clearFinishedView(parentId)
        ?.candidates.map((candidate) => ({ ...candidate })) ?? [];
    const inConfirmingRail = () =>
      inOrigin() && !!confirmingRail && this.railView() === confirmingRail;
    return this.enqueueClose(async (release) => {
      const results: RailClearResult[] = [];
      if (candidates.length && inConfirmingRail())
        this.bulkCloseWorkspace.set(workspacePath);
      try {
        for (const candidate of candidates) {
          const { tabId, sessionId } = candidate;
          const currentRail = this.railView();
          if (!inOrigin() || !currentRail || currentRail !== confirmingRail) {
            results.push({
              tabId,
              outcome: 'skipped',
              reason: 'workspace changed',
            });
            continue;
          }
          const check = currentRail.clearFinishedCheck(parentId, candidate);
          if (check === 'eligible') {
            results.push(await this.closeFinishedWithHold(tabId, sessionId));
          } else if (check === 'gone') {
            results.push({ tabId, outcome: 'not-open' });
          } else {
            results.push({
              tabId,
              outcome: 'skipped',
              reason: typeof check === 'string' ? check : check.blocked,
            });
          }
        }
        this.announce(railClearFinishedMessage(results, candidates.length));
        this.restoreClearFinishedFocus(
          parentId,
          inConfirmingRail,
          false,
          () => {
            this.bulkCloseWorkspace.set(null);
            release();
          },
        );
      } catch (error) {
        this.bulkCloseWorkspace.set(null);
        throw error;
      }
    });
  }

  private restoreClearFinishedFocus(
    parentId: string,
    inOrigin: () => boolean,
    cancelled = false,
    finish?: () => void,
  ): void {
    if (!inOrigin()) {
      finish?.();
      return;
    }
    afterNextRender(
      () => {
        // The global dialog also restores its opener after rendering.
        queueMicrotask(() => {
          try {
            if (!inOrigin()) return;
            const rail = this.railView();
            if (cancelled && rail?.focusClearFinishedTrigger(parentId)) return;
            if (rail?.visibleIds().includes(parentId)) rail.focusRow(parentId);
            else rail?.focusEscapeTarget();
          } finally {
            finish?.();
          }
        });
      },
      { injector: this.injector },
    );
  }

  private async closeFinishedWithHold(
    tabId: string,
    sessionId: string | null,
  ): Promise<RailClearResult> {
    const request = this.armClose(tabId, true);
    try {
      const result = await closeFinishedChild(
        this.childTabCloser,
        this.injector.get(ChildTabCloseBlocker),
        tabId,
        sessionId,
      );
      if (result.outcome === 'closed' && this.currentClose() === request) {
        const remaining = new Set(
          this.orderedTiles().map((tile) => tile.tabId),
        );
        if (!remaining.has(tabId)) {
          // Settle the pane selection before arming the next removal. The batch restores row focus once.
          const visible =
            this.railView()?.visibleIds() ?? request.previousVisible;
          this.applyClose(
            request,
            visible.filter((id) => remaining.has(id)),
            false,
          );
        }
      }
      return result;
    } finally {
      if (this.pendingClose() === request) this.pendingClose.set(null);
    }
  }

  jumpTo(state: CompactRailState): void {
    const tree = this.railView()?.tree();
    if (!tree) return;
    const id = nextRailStatusMatch(
      tree,
      this.railStates(),
      this.focusedId(),
      state,
    );
    if (!id) return;
    if (this.usesDrawerRail()) {
      this.focusFromDrawer(id);
    } else {
      this.focus(id);
    }
  }
  onRailState(event: { tabId: string; state: CompactRailState }): void {
    const previous = this.railStates().get(event.tabId);
    if (previous === event.state) return;
    this.railStates.update((states) =>
      new Map(states).set(event.tabId, event.state),
    );
    if (previous && (event.state === 'needs' || event.state === 'error')) {
      const title =
        this.tabs.findTabByIdAcrossWorkspaces(event.tabId)?.tab.title ??
        'Session';
      this.announce(
        `${title} ${event.state === 'needs' ? 'needs you' : 'stopped with an error'}`,
      );
    }
  }
  announce(message: string): void {
    this.announcement.set(message);
  }
  private announceReplaced(id: string): void {
    this.announce(`${this.title(id)} replaced the active pane.`);
  }
  private title(id: string): string {
    return this.tabs.findTabByIdAcrossWorkspaces(id)?.tab.title ?? 'Session';
  }
  /** Focus lost with a pane's controls goes to the surviving session's control. */
  private restoreHeaderFocus(): void {
    restoreBoardFocus(
      this.host.nativeElement,
      this.activeSide,
      () => this.activeId(),
      this.injector,
    );
  }
  /**
   * B3: stacked panes with a swapped `visualOrder` would Tab bottom-first in
   * DOM order. At a pane boundary, and on entry from the Rail, move focus in
   * visual order instead: Rail, top pane, bottom pane, then what follows.
   * Inert side by side (DOM order kept there by design) and in the default
   * order. Open overlays own their focus and are never counted as tabbable.
   */
  onTabKey(event: KeyboardEvent): void {
    if (
      event.key !== 'Tab' ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    const [top, bottom] = this.visualOrder();
    if (!this.splitDisplayed() || !this.splitStacked() || top === 'left')
      return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.closest(PANE_OVERLAYS))
      return;
    const container = this.host.nativeElement.querySelector<HTMLElement>(
      '[data-testid="rail-pane-container"]',
    );
    const topPane = container?.querySelector<HTMLElement>(
      `:scope > [data-pane-side="${top}"]`,
    );
    const bottomPane = container?.querySelector<HTMLElement>(
      `:scope > [data-pane-side="${bottom}"]`,
    );
    if (!container || !topPane || !bottomPane) return;
    const dom = [
      ...this.host.nativeElement.ownerDocument.querySelectorAll<HTMLElement>(
        TABBABLE,
      ),
    ].filter((element) => isCanvasInspectorTabbable(element));
    const outside = (position: number) =>
      dom.filter(
        (el) =>
          !container.contains(el) &&
          !!(container.compareDocumentPosition(el) & position),
      );
    const visual = [
      ...outside(Node.DOCUMENT_POSITION_PRECEDING),
      ...dom.filter((el) => topPane.contains(el)),
      ...dom.filter((el) => bottomPane.contains(el)),
      ...outside(Node.DOCUMENT_POSITION_FOLLOWING),
    ];
    const index = visual.indexOf(target);
    if (index < 0) return;
    const step = event.shiftKey ? -1 : 1;
    const wrap = (list: readonly HTMLElement[], at: number) =>
      list[(at + list.length) % list.length];
    const next = wrap(visual, index + step);
    if (next === wrap(dom, dom.indexOf(target) + step)) return;
    event.preventDefault();
    next.focus();
  }
  onLanesRequested(id: string): void {
    this.focus(id);
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>(
            `[data-pane-side="${this.activeSide()}"] ptah-canvas-focus-area [role="tab"][aria-selected="true"]`,
          )
          ?.focus(),
      { injector: this.injector },
    );
  }
}
