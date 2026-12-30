import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { AppStateManager } from '@ptah-extension/core';
import {
  MEMORY_GRAPH_LIMITS,
  type MemoryGraphEdgeKind,
  type MemoryWire,
} from '@ptah-extension/shared';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { MemoryGraphStateService } from '../../services/memory-graph-state.service';
import { MemoryRpcService } from '../../services/memory-rpc.service';
import { MemoryStateService } from '../../services/memory-state.service';
import { GraphFilterRailComponent } from './graph-filter-rail.component';
import { GraphSelectionBarComponent } from './graph-selection-bar.component';
import { GraphSummaryComponent } from './graph-summary.component';
import { GraphToolbarComponent } from './graph-toolbar.component';
import {
  connectedMemories,
  formatCreatedRangeChip,
  GRAPH_VIEW_STYLES,
  observeGraphPane,
  restoreInertElements,
  setModalInertSiblings,
  trapModalTabKey,
} from './memory-graph-view.helpers';
import {
  DEFAULT_EDGE_COLORS,
  FALLBACK_GRAPH_PALETTE,
  palettesEqual,
  readGraphPalette,
} from './graph-palette';
import { BUBBLE_PREFIX } from './grouping/collapse-groups';
import { buildGraphModel, type GraphGrouping } from './model/build-graph-model';
import { withBubbleDistances, withBubbleIds } from './model/bubble-sets';
import type { GraphPalette } from './model/graph.types';
import { orderNodesBySubject } from './model/keyboard-nav';
import { MemoryGraphCanvasComponent } from './memory-graph-canvas.component';
import {
  MemoryInspectorComponent,
  type InspectorLinkFocusTarget,
  type InspectorLinkSelection,
} from './memory-inspector.component';

const MAX_INSPECTOR_HISTORY = 20;

type InspectorOpener =
  | { readonly kind: 'canvas'; readonly nodeId?: string }
  | { readonly kind: 'summary'; readonly nodeId: string };

type TopModalKind = 'inspector-sheet' | 'filter-sheet' | 'fullscreen' | null;

interface InspectorBackEntry {
  readonly nodeIds: readonly string[];
  readonly linkNodeId: string;
  readonly linkKind?: MemoryGraphEdgeKind;
  readonly visibleCount?: number;
}

@Component({
  selector: 'ptah-memory-graph-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PtahButtonDirective,
    GraphToolbarComponent,
    GraphFilterRailComponent,
    GraphSummaryComponent,
    MemoryGraphCanvasComponent,
    MemoryInspectorComponent,
    GraphSelectionBarComponent,
  ],
  styles: [GRAPH_VIEW_STYLES],
  templateUrl: './memory-graph-view.component.html',
})
export class MemoryGraphViewComponent {
  public readonly openHealth = output<void>();
  protected readonly state = inject(MemoryGraphStateService);
  private readonly memory = inject(MemoryStateService);
  private readonly rpc = inject(MemoryRpcService);
  private readonly appState = inject(AppStateManager);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly filterPanelId = 'memory-graph-filter-panel';
  private readonly pane = viewChild<ElementRef<HTMLElement>>('pane');
  private readonly toolbar = viewChild<GraphToolbarComponent>('toolbar');
  private readonly filterRailWrap =
    viewChild<ElementRef<HTMLElement>>('filterRailWrap');
  private readonly filterRail =
    viewChild<GraphFilterRailComponent>('filterRail');
  private readonly summaryPanel =
    viewChild<GraphSummaryComponent>('summaryPanel');
  private readonly inspectorWrap =
    viewChild<ElementRef<HTMLElement>>('inspectorWrap');
  private readonly inspector = viewChild<MemoryInspectorComponent>('inspector');
  protected readonly canvas =
    viewChild<MemoryGraphCanvasComponent>('graphCanvas');

  protected readonly palette = signal<GraphPalette>(FALLBACK_GRAPH_PALETTE);
  protected readonly edgeColors = computed(
    () => this.palette().edges ?? DEFAULT_EDGE_COLORS,
  );
  protected readonly frameWidth = signal(1280);
  protected readonly summaryOpen = signal(false);
  protected readonly fullscreen = signal(false);
  protected readonly rendererError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly detail = signal<MemoryWire | null>(null);
  protected readonly detailLoading = signal(false);
  protected readonly busy = signal(false);
  protected readonly restoreLinkFocus = signal<InspectorLinkFocusTarget | null>(
    null,
  );

  private readonly localFiltersOpenByWorkspace = signal<
    Readonly<Record<string, boolean>>
  >({});
  private matchCursor = 0;
  private inspectorOpener: InspectorOpener | null = null;
  private inspectorHistory: InspectorBackEntry[] = [];
  private restoreLinkSeq = 0;
  private pendingInspectorFocus = false;
  private pendingFilterSheetFocus = false;
  private filterSheetOpener: HTMLElement | null = null;
  private prevTopModal: TopModalKind = null;
  private pendingSummaryFocus = false;
  private inertElements: HTMLElement[] = [];

  protected readonly isPhone = computed(() => this.frameWidth() < 640);
  protected readonly isNarrow = computed(() => this.frameWidth() < 1200);
  protected readonly showMinimap = computed(() => this.frameWidth() >= 1168);
  protected readonly filterPanelMode = computed<'docked' | 'overlay' | 'sheet'>(
    () => (this.isPhone() ? 'sheet' : this.isNarrow() ? 'overlay' : 'docked'),
  );
  protected readonly filtersOpen = computed(() => {
    if (this.state.filtersOpen) {
      return this.state.filtersOpen() ?? this.frameWidth() >= 1600;
    }
    const key = this.appState.workspaceInfo()?.path ?? '__none__';
    const localMap = this.localFiltersOpenByWorkspace();
    const override = key in localMap ? localMap[key] : null;
    return override ?? this.frameWidth() >= 1600;
  });
  protected readonly inspectorOpen = computed(
    () => this.state.selectedNodes().length > 0,
  );
  /** The inspector docked over the right edge of the canvas (not the phone sheet). */
  private readonly dockedInspectorOpen = computed(
    () => this.inspectorOpen() && !this.isPhone(),
  );
  protected readonly isPhoneFilterSheet = computed(
    () => this.filtersOpen() && this.filterPanelMode() === 'sheet',
  );
  protected readonly isPhoneInspectorSheet = computed(
    () => this.inspectorOpen() && this.isPhone(),
  );
  protected readonly topModalKind = computed<TopModalKind>(() => {
    if (this.isPhoneInspectorSheet()) return 'inspector-sheet';
    if (this.isPhoneFilterSheet()) return 'filter-sheet';
    if (this.fullscreen()) return 'fullscreen';
    return null;
  });
  protected readonly topModalElement = computed<HTMLElement | null>(() => {
    switch (this.topModalKind()) {
      case 'inspector-sheet':
        return this.inspectorWrap()?.nativeElement ?? null;
      case 'filter-sheet':
        return this.filterRailWrap()?.nativeElement ?? null;
      case 'fullscreen':
        return this.pane()?.nativeElement ?? null;
      default:
        return null;
    }
  });
  protected readonly activeFilterCount = computed(
    () =>
      this.state.activeFilterCount?.() ??
      (this.state.isDefaultFilters() ? 0 : 1),
  );
  protected readonly canShowMax = computed(
    () =>
      this.state.capped() &&
      this.state.nodes().length < MEMORY_GRAPH_LIMITS.maxNodes.max &&
      this.state.filters().maxNodes < MEMORY_GRAPH_LIMITS.maxNodes.max,
  );
  protected readonly rangeLabel = computed(() =>
    formatCreatedRangeChip(
      this.state.filters().createdFrom,
      this.state.filters().createdTo,
    ),
  );

  private readonly singleSelectedId = computed(
    () =>
      this.state.selectedNodes().length === 1
        ? this.state.selectedNodes()[0].id
        : null,
    { equal: Object.is },
  );
  private readonly modelViewOptions = computed(
    () => {
      const { colorBy, sizeBy } = this.state.view();
      return { colorBy, sizeBy };
    },
    {
      equal: (a, b) => a.colorBy === b.colorBy && a.sizeBy === b.sizeBy,
    },
  );
  private readonly grouping = computed<GraphGrouping | null>(() => {
    const assignment = this.state.groupAssignment();
    if (!assignment) return null;
    return {
      assignment,
      collapse: this.state.view().collapse,
      openGroupId: this.state.openGroupId(),
    };
  });
  protected readonly model = computed(() =>
    buildGraphModel(
      this.state.nodes(),
      this.state.edges(),
      this.modelViewOptions(),
      this.palette(),
      this.grouping(),
    ),
  );
  /** Marker words and group name of the memory in the inspector (the first one selected). */
  protected readonly inspectorMarkers = computed(() => {
    const first = this.state.selectedNodes()[0];
    return first ? (this.state.markers().byNode.get(first.id) ?? []) : [];
  });
  protected readonly inspectorGroupName = computed(() => {
    const first = this.state.selectedNodes()[0];
    const assignment = this.state.groupAssignment();
    if (!first || !assignment) return null;
    const groupId = assignment.byNode.get(first.id);
    return (
      assignment.groups.find((group) => group.id === groupId)?.label ?? null
    );
  });
  protected readonly highlightIds = computed(() =>
    withBubbleIds(
      this.state.searchQuery().trim() ? this.state.matchIds() : null,
      this.model(),
      this.state.groupAssignment(),
    ),
  );
  protected readonly focusDistances = computed(() =>
    withBubbleDistances(
      this.state.focusDistances(),
      this.model(),
      this.state.groupAssignment(),
    ),
  );
  protected readonly markerIds = computed(() =>
    withBubbleIds(
      this.state.markerRingIds(),
      this.model(),
      this.state.groupAssignment(),
    ),
  );
  /** Bulk actions use only the selected memories that are on the screen. */
  protected readonly selectedNodeIds = computed(() =>
    this.state.selectedNodes().map((node) => node.id),
  );
  protected readonly timestamps = computed(() =>
    this.state.nodes().map((node) => node.createdAt),
  );
  protected readonly connected = computed(() =>
    connectedMemories(
      this.state.selectedNodes(),
      this.state.nodes(),
      this.state.edges(),
    ),
  );
  private readonly orderedMatchIds = computed(() => {
    const matches = this.state.matchIds();
    const matchedNodes = this.state
      .nodes()
      .filter((node) => matches.has(node.id))
      .map((node) => ({ id: node.id, subject: node.subject }));
    return orderNodesBySubject(matchedNodes);
  });
  private detailSeq = 0;

  public constructor() {
    afterNextRender(() => {
      const element = this.pane()?.nativeElement;
      if (!element) return;
      this.destroyRef.onDestroy(
        observeGraphPane(
          element,
          (width) => this.frameWidth.set(width),
          () => {
            const next = readGraphPalette(element);
            if (!palettesEqual(this.palette(), next)) this.palette.set(next);
          },
        ),
      );
    });
    effect(() => {
      const workspacePath = this.appState.workspaceInfo()?.path;
      queueMicrotask(() => {
        if (
          !this.destroyRef.destroyed &&
          workspacePath === this.appState.workspaceInfo()?.path
        )
          void this.state.refresh();
      });
    });
    effect(() => {
      const id = this.singleSelectedId();
      const seq = ++this.detailSeq;
      this.detail.set(null);
      if (!id) {
        this.detailLoading.set(false);
        return;
      }
      this.detailLoading.set(true);
      void this.rpc
        .get(id)
        .then((result) => {
          if (seq === this.detailSeq) this.detail.set(result.memory);
        })
        .catch(() => {
          if (seq === this.detailSeq) this.detail.set(null);
        })
        .finally(() => {
          if (seq === this.detailSeq) this.detailLoading.set(false);
        });
    });
    this.destroyRef.onDestroy(() => {
      ++this.detailSeq;
      restoreInertElements(this.inertElements);
    });
    effect(() => {
      const kind = this.topModalKind();
      const modalEl = this.topModalElement();
      this.syncModalInert(modalEl, this.pane()?.nativeElement ?? null);

      const prev = this.prevTopModal;
      this.prevTopModal = kind;

      if (kind === 'filter-sheet' && prev !== 'filter-sheet') {
        this.pendingFilterSheetFocus = true;
      } else if (kind !== 'filter-sheet') {
        this.pendingFilterSheetFocus = false;
      }

      if (
        kind === 'inspector-sheet' &&
        prev !== 'inspector-sheet' &&
        !this.restoreLinkFocus()
      ) {
        this.pendingInspectorFocus = true;
      } else if (!this.inspectorOpen()) {
        this.pendingInspectorFocus = false;
      }

      const rail = this.filterRail();
      if (
        kind === 'filter-sheet' &&
        this.pendingFilterSheetFocus &&
        rail &&
        modalEl &&
        !modalEl.hasAttribute('inert')
      ) {
        this.pendingFilterSheetFocus = false;
        rail.focusPanel();
      }

      const inspector = this.inspector();
      if (
        this.inspectorOpen() &&
        this.pendingInspectorFocus &&
        inspector &&
        (!modalEl || !modalEl.hasAttribute('inert'))
      ) {
        this.pendingInspectorFocus = false;
        inspector.focusHeading();
      }
    });
    effect(() => {
      const summary = this.summaryPanel();
      if (summary && this.pendingSummaryFocus) {
        this.pendingSummaryFocus = false;
        summary.focusHeading();
      }
    });
  }

  protected toggleFilters(): void {
    const next = !this.filtersOpen();
    if (next && this.filterPanelMode() === 'sheet') {
      const active = this.pane()?.nativeElement.ownerDocument.activeElement;
      this.filterSheetOpener = active instanceof HTMLElement ? active : null;
      this.pendingFilterSheetFocus = true;
    } else if (!next) {
      this.pendingFilterSheetFocus = false;
      this.filterSheetOpener = null;
    }
    this.setFiltersOpenState(next);
    this.syncModalInert(
      this.topModalElement(),
      this.pane()?.nativeElement ?? null,
    );
    if (next && this.topModalKind() === 'filter-sheet') {
      const existing = this.filterRail();
      if (existing) {
        this.pendingFilterSheetFocus = false;
        existing.focusPanel();
      }
    }
  }

  protected closeFilters(restoreFocus = false): void {
    this.pendingFilterSheetFocus = false;
    if (!this.filtersOpen()) return;
    const opener = this.filterSheetOpener;
    this.filterSheetOpener = null;
    this.setFiltersOpenState(false);
    this.syncModalInert(
      this.topModalElement(),
      this.pane()?.nativeElement ?? null,
    );
    if (restoreFocus) {
      queueMicrotask(() => {
        if (opener && opener.isConnected && !opener.closest('[inert]')) {
          opener.focus({ preventScroll: true });
        } else {
          this.toolbar()?.focusFiltersButton();
        }
      });
    }
  }

  private setFiltersOpenState(open: boolean): void {
    const key = this.appState.workspaceInfo()?.path ?? '__none__';
    this.localFiltersOpenByWorkspace.update((map) => ({ ...map, [key]: open }));
    this.state.setFiltersOpen?.(open);
  }

  protected toggleSummary(): void {
    const next = !this.summaryOpen();
    this.summaryOpen.set(next);
    if (next) {
      const existing = this.summaryPanel();
      if (existing) existing.focusHeading();
      else this.pendingSummaryFocus = true;
    } else {
      this.pendingSummaryFocus = false;
    }
  }

  protected closeSummary(restoreFocus = false): void {
    this.pendingSummaryFocus = false;
    if (!this.summaryOpen()) return;
    this.summaryOpen.set(false);
    if (restoreFocus) {
      queueMicrotask(() => this.toolbar()?.focusSummaryButton());
    }
  }

  protected toggleFullscreen(): void {
    if (this.fullscreen()) this.exitFullscreen();
    else this.enterFullscreen();
  }

  private enterFullscreen(): void {
    this.fullscreen.set(true);
    this.syncModalInert(
      this.topModalElement(),
      this.pane()?.nativeElement ?? null,
    );
    queueMicrotask(() => this.canvas()?.focusCanvas());
  }

  private exitFullscreen(): void {
    if (!this.fullscreen()) return;
    this.fullscreen.set(false);
    this.syncModalInert(
      this.topModalElement(),
      this.pane()?.nativeElement ?? null,
    );
    queueMicrotask(() => this.toolbar()?.focusFullscreenButton());
  }

  private syncModalInert(
    modalEl: HTMLElement | null,
    paneEl: HTMLElement | null,
  ): void {
    if (!modalEl || !paneEl) {
      restoreInertElements(this.inertElements);
      return;
    }
    this.inertElements = setModalInertSiblings(
      modalEl,
      this.inertElements,
      paneEl.ownerDocument.body,
    );
  }

  protected onSearchQuery(query: string): void {
    this.matchCursor = 0;
    this.state.setSearchQuery(query);
  }

  protected stepMatch(delta: 1 | -1): void {
    const ids = this.orderedMatchIds();
    if (ids.length === 0) return;
    this.matchCursor = (this.matchCursor + delta + ids.length) % ids.length;
    this.state.revealMemory(ids[this.matchCursor]);
    this.canvas()?.panToNode(ids[this.matchCursor], this.dockedInspectorOpen());
  }

  protected clearCreatedRange(): void {
    this.state.patchFilters({
      createdFrom: null,
      createdTo: null,
      createdPreset: undefined,
    });
  }

  protected onCanvasNodeSelect(selection: {
    id: string;
    additive: boolean;
  }): void {
    const bubble = this.model().nodes.find(
      (node) => node.id === selection.id,
    )?.bubble;
    if (bubble) {
      // A bubble stands for a whole group: a click opens the group.
      this.state.openGroup(bubble.groupId);
      return;
    }
    const wasOpen = this.inspectorOpen();
    this.inspectorHistory = [];
    this.restoreLinkFocus.set(null);
    this.state.select(selection.id, selection.additive);
    if (!selection.additive || !wasOpen || !this.inspectorOpener) {
      this.inspectorOpener = { kind: 'canvas', nodeId: selection.id };
    }
    if (!selection.additive) {
      if (this.isPhone()) {
        this.focusInspectorHeadingSoon();
      }
      queueMicrotask(() =>
        this.canvas()?.panToNode(selection.id, this.dockedInspectorOpen()),
      );
    } else if (!wasOpen && this.isPhone()) {
      this.focusInspectorHeadingSoon();
    }
  }

  protected onCanvasNodeEnter(id: string): void {
    // Enter on a bubble opened its group in `onCanvasNodeSelect`; there is no memory to inspect.
    // The model no longer has the bubble at this point, so only the id can tell.
    if (id.startsWith(BUBBLE_PREFIX)) return;
    this.inspectorHistory = [];
    this.restoreLinkFocus.set(null);
    this.inspectorOpener = { kind: 'canvas', nodeId: id };
    this.focusInspectorHeadingSoon();
  }

  protected onCanvasSelectionClear(): void {
    this.closeInspector(false);
  }

  protected openFromSummary(id: string): void {
    this.inspectorHistory = [];
    this.restoreLinkFocus.set(null);
    this.inspectorOpener = { kind: 'summary', nodeId: id };
    this.state.select(id, false);
    this.focusInspectorHeadingSoon();
    queueMicrotask(() =>
      this.canvas()?.panToNode(id, this.dockedInspectorOpen()),
    );
  }

  protected selectFromInspector(selection: InspectorLinkSelection): void {
    const currentIds = this.state.selectedNodes().map((node) => node.id);
    if (currentIds.length > 0) {
      if (this.inspectorHistory.length >= MAX_INSPECTOR_HISTORY) {
        this.inspectorHistory.shift();
      }
      this.inspectorHistory.push({
        nodeIds: currentIds,
        linkNodeId: selection.id,
        linkKind: selection.kind,
        visibleCount: selection.visibleCount,
      });
    }
    this.restoreLinkFocus.set(null);
    this.state.select(selection.id, false);
    this.focusInspectorHeadingSoon();
    queueMicrotask(() =>
      this.canvas()?.panToNode(selection.id, this.dockedInspectorOpen()),
    );
  }

  private focusInspectorHeadingSoon(): void {
    const existing = this.inspector();
    if (existing) {
      this.pendingInspectorFocus = false;
      existing.focusHeading();
    } else {
      this.pendingInspectorFocus = true;
    }
  }

  /** Go back to the selection a followed link came from. False when there is none. */
  private stepInspectorBack(): boolean {
    this.pendingInspectorFocus = false;
    const visibleIds = new Set(this.state.nodes().map((node) => node.id));
    while (this.inspectorHistory.length > 0) {
      const back = this.inspectorHistory.pop();
      if (!back) continue;
      const existingIds = back.nodeIds.filter((id) => visibleIds.has(id));
      if (existingIds.length === 0) continue;
      this.state.select(existingIds[0], false);
      for (let i = 1; i < existingIds.length; i++) {
        this.state.select(existingIds[i], true);
      }
      this.restoreLinkFocus.set({
        nodeId: back.linkNodeId,
        kind: back.linkKind,
        visibleCount: back.visibleCount,
        seq: ++this.restoreLinkSeq,
      });
      if (existingIds.length === 1) {
        queueMicrotask(() =>
          this.canvas()?.panToNode(existingIds[0], this.dockedInspectorOpen()),
        );
      }
      return true;
    }
    return false;
  }

  /** Dismiss the inspector at once, also after followed links. */
  protected closeInspector(restoreFocus = true): void {
    this.pendingInspectorFocus = false;
    this.inspectorHistory = [];
    this.restoreLinkFocus.set(null);
    const opener = this.inspectorOpener;
    this.inspectorOpener = null;
    this.state.clearSelection();
    this.syncModalInert(
      this.topModalElement(),
      this.pane()?.nativeElement ?? null,
    );
    if (!restoreFocus) return;
    if (this.topModalKind() === 'filter-sheet') {
      this.prevTopModal = 'filter-sheet';
      this.pendingFilterSheetFocus = true;
      const rail = this.filterRail();
      if (rail) {
        this.pendingFilterSheetFocus = false;
        rail.focusPanel();
      }
      return;
    }
    if (!opener) return;
    queueMicrotask(() => {
      if (this.topModalKind() === 'filter-sheet') {
        this.filterRail()?.focusPanel();
        return;
      }
      if (opener.kind === 'summary') {
        if (
          this.summaryOpen() &&
          this.summaryPanel()?.focusNodeButton(opener.nodeId)
        ) {
          return;
        }
        this.toolbar()?.focusSummaryButton();
        return;
      }
      this.canvas()?.focusCanvas(opener.nodeId);
    });
  }

  protected onPaneKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      if (event.defaultPrevented) return;
      if (this.filterRail()?.closeCreatedPopover()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (this.inspectorOpen()) {
        if (!this.stepInspectorBack()) this.closeInspector(true);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (this.filtersOpen() && this.filterPanelMode() === 'sheet') {
        this.closeFilters(true);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (this.summaryOpen()) {
        this.closeSummary(true);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (this.filtersOpen() && this.filterPanelMode() === 'overlay') {
        this.closeFilters(true);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (this.fullscreen()) {
        this.exitFullscreen();
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }

    if (event.key === 'Tab') {
      const modalEl = this.topModalElement();
      if (modalEl) trapModalTabKey(modalEl, event);
    }
  }

  protected async runAction(
    action: 'pin' | 'unpin' | 'forget',
    ids: readonly string[],
  ): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.actionError.set(null);
    try {
      for (const id of ids) {
        const succeeded = await this.memory[action](id);
        if (!succeeded) {
          this.actionError.set(this.memory.error() ?? 'Memory action failed.');
          break;
        }
        if (action === 'forget') this.state.removeNodes([id]);
        else this.state.patchNode(id, { pinned: action === 'pin' });
      }
    } catch {
      this.actionError.set(this.memory.error() ?? 'Memory action failed.');
    } finally {
      this.busy.set(false);
    }
  }
}
