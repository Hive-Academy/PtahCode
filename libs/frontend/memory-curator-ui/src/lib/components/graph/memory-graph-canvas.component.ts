import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import type { MemoryGraphEdgeWire } from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
import { LucideAngularModule, Maximize2, Minus, Plus } from 'lucide-angular';
import {
  nextInDirectionOrSubject,
  nextInSubjectOrder,
  nextLinked,
  orderNodesBySubject,
  type GraphDirection,
} from './model/keyboard-nav';
import { BUBBLE_PREFIX, bubbleIdOf } from './grouping/collapse-groups';
import type { NodeGroup, RenderEdgeKind } from './grouping/group.types';
import type {
  GraphModel,
  GraphViewOptions,
  RenderNode,
} from './model/graph.types';
import type {
  GraphFocusOptions,
  GraphRendererPort,
} from './renderer/graph-renderer.port';
import { GRAPH_RENDERER_FACTORY } from './renderer/graph-renderer.token';
import { DEFAULT_EDGE_COLORS } from './graph-palette';
import {
  GRAPH_CANVAS_HOST_STYLE,
  clampToPane,
} from './memory-graph-view.helpers';
import {
  GraphLegendComponent,
  type GraphLegendColor,
} from './graph-legend.component';
import {
  GraphMinimapComponent,
  type MinimapPoint,
  type MinimapViewport,
} from './graph-minimap.component';

/** Vertical distance (px) from the hovered node center to the tooltip top. */
const TOOLTIP_OFFSET_Y = 18;
/** Docked inspector width cap, as in `.graph-inspector` (GRAPH_VIEW_STYLES). */
const INSPECTOR_WIDTH_REM = 20;
/** Wait before the live region reads a focus count, so a quick change reads once. */
const FOCUS_ANNOUNCE_DELAY_MS = 500;

function capitalizeWord(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

@Component({
  selector: 'ptah-memory-graph-canvas',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    GraphLegendComponent,
    GraphMinimapComponent,
    PtahAlertComponent,
    PtahIconButtonDirective,
    LucideAngularModule,
  ],
  host: {
    role: 'application',
    tabindex: '0',
    'data-testid': 'memory-graph-canvas',
    '[attr.aria-label]': 'ariaLabel()',
    'aria-describedby': 'memory-graph-keyboard-help',
    '(keydown)': 'onKeydown($event)',
    '(wheel)': 'dropPendingPan()',
    '(pointerdown)': 'dropPendingPan()',
  },
  template: `
    <div #rendererHost class="absolute inset-0 z-0"></div>
    <p id="memory-graph-keyboard-help" class="sr-only">
      Use arrow keys to move between memories, N or Shift N to step through all
      memories, Enter to select, Shift Enter to add, brackets for linked
      memories, Escape to clear, plus or minus to zoom, and zero to fit. Tab
      moves out of the graph.
    </p>
    <div
      data-testid="memory-graph-live"
      aria-live="polite"
      aria-atomic="true"
      class="sr-only"
    >
      {{ announcement() }}
    </div>
    @if (error()) {
      <ptah-alert tone="error" live="assertive" class="absolute left-3 top-3">{{
        error()
      }}</ptah-alert>
    }
    @if (hoveredInfo(); as info) {
      <div
        #tooltip
        data-testid="memory-graph-tooltip"
        aria-hidden="true"
        class="pointer-events-none absolute z-[8] max-w-xs truncate rounded-md border border-surface-border-strong bg-surface-3 px-2 py-1 text-sm text-base-content shadow-sm"
        [style.left.px]="tooltipPosition()?.x"
        [style.top.px]="tooltipPosition()?.y"
      >
        {{ info.label }}
      </div>
    }
    @if (showLegend()) {
      <div
        class="absolute bottom-3 left-3 z-[5]"
        [style.max-width]="legendMaxWidth()"
      >
        <ptah-graph-legend
          [colorBy]="colorMode()"
          [colors]="legendColors()"
          [edgeColors]="edgeColors()"
          [showMixedLinks]="hasMixedLinks()"
          [groups]="groups()"
          [groupPalette]="groupPalette()"
        />
      </div>
    }
    @if (showMinimap()) {
      <div
        class="absolute bottom-3 z-[5]"
        [style.right]="inspectorOpen() ? 'calc(20rem + 4rem)' : '4rem'"
      >
        <ptah-graph-minimap
          [positions]="minimapPositions()"
          [viewport]="minimapViewport()"
        />
      </div>
    }
    <div
      role="group"
      aria-label="Zoom"
      class="absolute bottom-3 z-[5] flex flex-col gap-1 rounded-lg border border-surface-border bg-surface-2 p-1 shadow-sm"
      [style.right]="inspectorOpen() ? 'calc(20rem + 0.75rem)' : '0.75rem'"
    >
      <button
        type="button"
        ptahIconButton
        variant="ghost"
        size="sm"
        label="Zoom in"
        (click)="zoom(1)"
      >
        <lucide-angular [img]="PlusIcon" class="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        ptahIconButton
        variant="ghost"
        size="sm"
        label="Zoom out"
        (click)="zoom(-1)"
      >
        <lucide-angular [img]="MinusIcon" class="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        ptahIconButton
        variant="ghost"
        size="sm"
        label="Fit graph"
        (click)="fit()"
      >
        <lucide-angular [img]="FitIcon" class="size-4" aria-hidden="true" />
      </button>
    </div>
  `,
  styles: [GRAPH_CANVAS_HOST_STYLE],
})
export class MemoryGraphCanvasComponent {
  public readonly model = input.required<GraphModel>();
  public readonly selectedIds = input<readonly string[]>([]);
  public readonly highlightIds = input<ReadonlySet<string> | null>(null);
  /** Steps from the selected memory; null draws no focus. */
  public readonly focusDistances = input<ReadonlyMap<string, number> | null>(
    null,
  );
  /** Memories that carry a marker the user turned on. */
  public readonly markerIds = input<ReadonlySet<string> | null>(null);
  /** The groups for the legend rows; empty without groups. */
  public readonly groups = input<readonly NodeGroup[]>([]);
  /** Colors of the group slots, from the theme. */
  public readonly groupPalette = input<readonly string[]>([]);
  /** Id of the open group in the collapsed view, or null. */
  public readonly openGroupId = input<string | null>(null);
  public readonly frozen = input(false);
  public readonly showLabels = input(false);
  public readonly edges = input<readonly MemoryGraphEdgeWire[]>([]);
  public readonly showMinimap = input(true);
  public readonly showLegend = input(true);
  public readonly inspectorOpen = input(false);
  public readonly colorBy = input<GraphViewOptions['colorBy']>('kind');
  public readonly edgeColors =
    input<Readonly<Record<RenderEdgeKind, string>>>(DEFAULT_EDGE_COLORS);
  public readonly nodeSelect = output<{ id: string; additive: boolean }>();
  public readonly nodeEnter = output<string>();
  public readonly selectionClear = output<void>();
  /** Escape with nothing selected while a group is open. */
  public readonly groupClose = output<void>();
  public readonly rendererError = output<string>();

  protected readonly PlusIcon = Plus;
  protected readonly MinusIcon = Minus;
  protected readonly FitIcon = Maximize2;

  private readonly rendererFactory = inject(GRAPH_RENDERER_FACTORY);
  private readonly destroyRef = inject(DestroyRef);
  private readonly selfElement = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly hostElement =
    viewChild.required<ElementRef<HTMLDivElement>>('rendererHost');
  private readonly tooltipElement =
    viewChild<ElementRef<HTMLElement>>('tooltip');
  private readonly port = signal<GraphRendererPort | null>(null);
  private destroyed = false;
  private layoutRunning = false;
  private lastOpenGroupId: string | null | undefined;
  private settingModel = false;
  private pendingPan: { id: string; options: GraphFocusOptions } | null = null;
  private readonly unsubs: Array<() => void> = [];
  private readonly focusedId = signal<string | null>(null);
  private readonly hovered = signal<{
    id: string;
    x?: number;
    y?: number;
  } | null>(null);
  private linkedIndex = 0;
  protected readonly error = signal<string | null>(null);
  protected readonly announcement = signal('');
  protected readonly minimapPositions = signal<readonly MinimapPoint[]>([]);
  protected readonly minimapViewport = signal<MinimapViewport | null>(null);
  /** The memories on the canvas, also the ones inside bubbles, and their groups. */
  private readonly memoriesText = computed(() => {
    const memories = this.model().nodes.reduce(
      (sum, node) => sum + (node.bubble?.count ?? 1),
      0,
    );
    const groups = this.groups().length;
    return groups === 0
      ? `${memories} memories`
      : `${memories} memories in ${groups} ${groups === 1 ? 'group' : 'groups'}`;
  });
  /** `edges` has every link; the model merges or drops the links of the bubbles. */
  protected readonly ariaLabel = computed(
    () => `Memory graph, ${this.memoriesText()}, ${this.edges().length} links`,
  );
  protected readonly hasMixedLinks = computed(() =>
    this.model().edges.some((edge) => edge.kind === 'mixed'),
  );
  protected readonly colorMode = computed(() => this.colorBy());
  protected readonly hoveredInfo = computed(() => {
    const hover = this.hovered();
    if (!hover) return null;
    const node = this.model().nodes.find((item) => item.id === hover.id);
    if (!node) return null;
    if (node.bubble) {
      const { count } = node.bubble;
      return {
        label: `${node.cluster}: ${count} ${count === 1 ? 'memory' : 'memories'}. Click to open.`,
        x: Math.max(12, Math.round((hover.x ?? 12) + 12)),
        y: Math.max(12, Math.round((hover.y ?? 0) + TOOLTIP_OFFSET_Y)),
      };
    }
    const subject = node.wire.subject || 'Untitled memory';
    const base = `${subject} — ${capitalizeWord(node.wire.kind)} · ${capitalizeWord(node.wire.tier)}`;
    const group = this.activeGroupLabel(node);
    const label = group ? `${base} · ${group}` : base;
    // Below the node: the canvas draws the hovered node's own label to its
    // right, so the tooltip must not cover it.
    return {
      label,
      x: Math.round((hover.x ?? 12) + 12),
      y: Math.round((hover.y ?? 0) + TOOLTIP_OFFSET_Y),
    };
  });
  /** Tooltip and pane sizes, measured after the tooltip renders. */
  private readonly tooltipBounds = signal({
    size: { width: 0, height: 0 },
    pane: { width: Infinity, height: Infinity },
  });
  protected readonly tooltipPosition = computed(() => {
    const info = this.hoveredInfo();
    if (!info) return null;
    const { size, pane } = this.tooltipBounds();
    return clampToPane(info, size, pane);
  });
  protected readonly legendMaxWidth = computed(() => {
    if (this.showMinimap() && this.inspectorOpen())
      return 'calc(100% - 35.75rem)';
    if (this.inspectorOpen()) return 'calc(100% - 25.25rem)';
    if (this.showMinimap()) return 'calc(100% - 15.75rem)';
    return 'calc(100% - 5.25rem)';
  });
  protected readonly legendColors = computed<readonly GraphLegendColor[]>(
    () => {
      const colors = new Map<string, string>();
      for (const node of this.model().nodes) {
        // A bubble has a synthetic wire; its color belongs to a group, not to a kind or tier.
        if (node.bubble && this.colorBy() !== 'cluster') continue;
        const label =
          this.colorBy() === 'kind'
            ? node.wire.kind
            : this.colorBy() === 'tier'
              ? node.wire.tier
              : this.colorBy() === 'session'
                ? (node.wire.sessionId ?? 'No session')
                : node.cluster || 'No group';
        if (!colors.has(label)) colors.set(label, node.color);
      }
      return [...colors].map(([label, color]) => ({ label, color }));
    },
  );
  private readonly orderedNodeIds = computed(() =>
    orderNodesBySubject(
      this.model().nodes.map((node) => ({
        id: node.id,
        subject: node.wire.subject,
      })),
    ),
  );

  public constructor() {
    afterNextRender(() => {
      void this.mount();
    });
    afterRenderEffect({
      read: () => {
        const tooltip = this.tooltipElement()?.nativeElement;
        if (!this.hoveredInfo() || !tooltip) return;
        const pane = this.selfElement.nativeElement;
        const next = {
          size: { width: tooltip.offsetWidth, height: tooltip.offsetHeight },
          pane: { width: pane.clientWidth, height: pane.clientHeight },
        };
        const prev = this.tooltipBounds();
        // Same measurement: write nothing, or every hover move renders twice.
        if (
          prev.size.width === next.size.width &&
          prev.size.height === next.size.height &&
          prev.pane.width === next.pane.width &&
          prev.pane.height === next.pane.height
        ) {
          return;
        }
        this.tooltipBounds.set(next);
      },
    });
    // Before the model: a renderer that learns it later starts a layout and stops it at once,
    // which would freeze the raw start positions.
    effect(() => {
      const renderer = this.port();
      const frozen = this.frozen();
      if (renderer) untracked(() => renderer.setFrozen(frozen));
    });
    effect(() => {
      const renderer = this.port();
      const model = this.model();
      if (!renderer) return;
      untracked(() => {
        // The renderer reports the end of a layout inside `setModel`, before it holds the new
        // nodes: a pan waits until the call has returned.
        this.settingModel = true;
        try {
          renderer.setModel(model);
        } finally {
          this.settingModel = false;
        }
        this.flushPendingPan();
        // A memory that this model does not contain will not appear for this pan.
        if (!this.layoutRunning) this.pendingPan = null;
      });
    });
    effect(() => {
      const renderer = this.port();
      this.model();
      if (this.showMinimap() && renderer) {
        untracked(() => {
          this.refreshMinimapPositions();
          this.refreshMinimapViewport();
        });
      }
    });
    effect(() => {
      const nodes = this.model().nodes;
      const focusedId = this.focusedId();
      if (focusedId && !nodes.some((node) => node.id === focusedId)) {
        this.focusedId.set(this.firstMemoryOfBubble(focusedId));
        this.linkedIndex = 0;
      }
    });
    effect(() => {
      const renderer = this.port();
      const ids = this.selectedIds();
      if (renderer) untracked(() => renderer.setSelection(ids));
    });
    effect(() => {
      const renderer = this.port();
      const ids = this.highlightIds();
      if (renderer) untracked(() => renderer.setHighlight(ids));
    });
    effect(() => {
      const renderer = this.port();
      const distances = this.focusDistances();
      if (renderer) untracked(() => renderer.setFocus(distances));
    });
    effect((onCleanup) => {
      const distances = this.focusDistances();
      if (!distances) return;
      const timer = setTimeout(() => {
        // Bubbles are in the map so that they dim like memories; only memories count.
        let memories = 0;
        for (const id of distances.keys())
          if (!id.startsWith(BUBBLE_PREFIX)) memories++;
        const count = Math.max(0, memories - 1);
        this.announcement.set(
          `${count} ${count === 1 ? 'memory' : 'memories'} within ${this.focusReach(distances)} ${this.focusReach(distances) === 1 ? 'step' : 'steps'} of the selected one`,
        );
      }, FOCUS_ANNOUNCE_DELAY_MS);
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      const openId = this.openGroupId();
      const nodes = this.model().nodes;
      untracked(() => {
        if (openId === this.lastOpenGroupId) return;
        if (openId) {
          // The members arrive with the model: without a name, try again on the next model.
          const label = nodes.find(
            (node) => node.groupId === openId && !node.bubble,
          )?.cluster;
          if (!label) return;
          const position = nodes.find((node) => node.id === this.focusedId());
          this.announcement.set(
            position?.groupId === openId
              ? `Opened group ${label}. Now at ${position.wire.subject || 'Untitled'}`
              : `Opened group ${label}`,
          );
        } else if (this.lastOpenGroupId) {
          this.announcement.set('Group closed');
        }
        this.lastOpenGroupId = openId;
      });
    });
    effect(() => {
      const renderer = this.port();
      const ids = this.markerIds();
      if (renderer) untracked(() => renderer.setMarkers(ids));
    });
    effect(() => {
      const renderer = this.port();
      const showLabels = this.showLabels();
      if (renderer) untracked(() => renderer.setLabelsVisible(showLabels));
    });
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.unsubs.forEach((unsubscribe) => unsubscribe());
      this.port()?.destroy();
    });
  }

  public relayout(): void {
    this.port()?.relayout();
  }
  public fit(): void {
    this.port()?.fit();
    this.refreshMinimapViewport();
  }
  /**
   * @param inspectorOpen whether the docked inspector covers the canvas. The
   * view passes it when it pans right after a selection, before change
   * detection has updated the `inspectorOpen` input.
   */
  public panToNode(id: string, inspectorOpen = this.inspectorOpen()): void {
    const options = this.focusOptions(inspectorOpen);
    // The memory is in a group that has just opened: the model reaches the renderer in the
    // next change detection, and the layout has to finish before the memory has its place.
    if (!this.model().nodes.some((node) => node.id === id)) {
      this.pendingPan = { id, options };
      return;
    }
    this.pendingPan = null;
    this.port()?.focus(id, options);
  }

  /** The user takes the camera: a pan that waited for the layout must not take it back. */
  protected dropPendingPan(): void {
    this.pendingPan = null;
  }

  private flushPendingPan(): void {
    const pending = this.pendingPan;
    if (!pending || this.layoutRunning || this.settingModel) return;
    if (!this.model().nodes.some((node) => node.id === pending.id)) {
      // The layout is over and the memory is not here: no later model should pan to it.
      this.pendingPan = null;
      return;
    }
    this.pendingPan = null;
    this.port()?.focus(pending.id, pending.options);
  }
  public focusCanvas(nodeId?: string): void {
    this.selfElement.nativeElement.focus({ preventScroll: true });
    if (nodeId && this.model().nodes.some((node) => node.id === nodeId)) {
      this.focusedId.set(nodeId);
      this.port()?.focus(nodeId, this.focusOptions());
    }
  }

  /**
   * Width of the docked inspector, which overlays the canvas at
   * min(20rem, 85%) (see `.graph-inspector` in GRAPH_VIEW_STYLES).
   */
  private focusOptions(
    inspectorOpen = this.inspectorOpen(),
  ): GraphFocusOptions {
    if (!inspectorOpen) return {};
    const width = this.selfElement.nativeElement.clientWidth;
    const rem =
      parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return { rightInset: Math.min(INSPECTOR_WIDTH_REM * rem, width * 0.85) };
  }
  protected zoom(delta: 1 | -1): void {
    this.port()?.zoom(delta);
    this.refreshMinimapViewport();
  }

  private async mount(): Promise<void> {
    let renderer: GraphRendererPort;
    try {
      renderer = await this.rendererFactory();
    } catch (error) {
      // degradation-audit: reported - the canvas shows the error and emits rendererError
      if (!this.destroyed) {
        const message = 'Memory graph could not be displayed.';
        this.error.set(message);
        this.rendererError.emit(this.errorDetail(message, error));
      }
      return;
    }
    if (this.destroyed) {
      renderer.destroy();
      return;
    }
    try {
      renderer.mount(this.hostElement().nativeElement, {
        reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)')
          .matches,
      });
      this.unsubs.push(
        renderer.on('nodeClick', (selection) =>
          this.nodeSelect.emit(selection),
        ),
      );
      this.unsubs.push(
        renderer.on('nodeHover', ({ id, x, y }) =>
          this.hovered.set(id ? { id, x, y } : null),
        ),
      );
      this.unsubs.push(
        renderer.on('stageClick', () => this.selectionClear.emit()),
      );
      this.unsubs.push(
        renderer.on('viewportChange', () => {
          if (this.layoutRunning) this.refreshMinimapPositions();
          this.refreshMinimapViewport();
        }),
      );
      this.unsubs.push(
        renderer.on('layoutState', ({ running }) => {
          this.layoutRunning = running;
          if (!running) this.flushPendingPan();
          this.refreshMinimapPositions();
          this.refreshMinimapViewport();
        }),
      );
      this.port.set(renderer);
      this.announcement.set(`Graph loaded, ${this.memoriesText()}`);
      this.refreshMinimapPositions();
      this.refreshMinimapViewport();
    } catch (error) {
      renderer.destroy();
      const message = 'Memory graph could not be displayed.';
      this.error.set(message);
      this.rendererError.emit(this.errorDetail(message, error));
    }
  }

  private refreshMinimapPositions(): void {
    const renderer = this.port();
    if (!renderer || !this.showMinimap()) return;
    // One pass, one object per node: this runs on every layout progress event.
    const points: MinimapPoint[] = [];
    for (const [id, point] of renderer.positions())
      points.push({ id, x: point.x, y: point.y });
    this.minimapPositions.set(points);
  }

  private refreshMinimapViewport(): void {
    const renderer = this.port();
    if (!renderer || !this.showMinimap()) return;
    this.minimapViewport.set(renderer.viewport());
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (
      event.target !== event.currentTarget ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    const renderer = this.port();
    if (!renderer) return;
    const directions: Record<string, GraphDirection> = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
    };
    if (event.key in directions) {
      const positions = [...renderer.positions()].map(([id, point]) => ({
        id,
        ...point,
      }));
      const origin = this.focusedId();
      const ordered = this.orderedNodeIds();
      if (!origin) {
        const first = ordered[0] ?? this.model().nodes[0]?.id;
        if (first) this.focusNode(first);
      } else {
        const next = nextInDirectionOrSubject(
          positions,
          ordered,
          origin,
          directions[event.key],
        );
        if (next) this.focusNode(next);
      }
    } else if (event.key === 'n' || event.key === 'N') {
      const next = nextInSubjectOrder(
        this.orderedNodeIds(),
        this.focusedId(),
        event.shiftKey ? -1 : 1,
      );
      if (next) this.focusNode(next);
    } else if (event.key === 'Enter') {
      const id = this.focusedId();
      if (id) {
        this.nodeSelect.emit({ id, additive: event.shiftKey });
        if (!event.shiftKey) this.nodeEnter.emit(id);
      }
    } else if (event.key === '[' || event.key === ']') {
      const origin = this.focusedId() ?? this.model().nodes[0]?.id;
      if (origin) {
        const next = nextLinked(
          this.model().edges,
          origin,
          event.key === ']' ? this.linkedIndex++ : --this.linkedIndex,
        );
        if (next) this.focusNode(next, true);
      }
    } else if (event.key === 'Escape') {
      if (this.selectedIds().length > 0) {
        this.selectionClear.emit();
      } else if (this.openGroupId()) {
        this.groupClose.emit();
      } else return;
      event.stopPropagation();
    } else if (event.key === '+' || event.key === '=') this.zoom(1);
    else if (event.key === '-') this.zoom(-1);
    else if (event.key === '0') this.fit();
    else return;
    event.preventDefault();
  }

  private focusNode(id: string, preserveLinkedIndex = false): void {
    if (!preserveLinkedIndex && id !== this.focusedId()) this.linkedIndex = 0;
    this.focusedId.set(id);
    this.port()?.focus(id, this.focusOptions());
    const node = this.model().nodes.find((item) => item.id === id);
    if (!node) return;
    if (node.bubble) {
      const { count } = node.bubble;
      this.announcement.set(
        `${node.cluster}, group of ${count} ${count === 1 ? 'memory' : 'memories'}. Press Enter to open it.`,
      );
      return;
    }
    // An edge to a bubble stands for `count` memory links.
    const count = this.model().edges.reduce(
      (sum, edge) =>
        edge.source === id || edge.target === id
          ? sum + (edge.count ?? 1)
          : sum,
      0,
    );
    const base = `${node.wire.subject || 'Untitled'}, ${node.wire.kind}, ${node.wire.tier}, ${count} links`;
    const group = this.activeGroupLabel(node);
    this.announcement.set(group ? `${base}, ${group}` : base);
  }

  /**
   * The keyboard position after a bubble opened: its first memory in the N order, so that the
   * next step continues inside the group. Null when `id` was not a bubble.
   */
  private firstMemoryOfBubble(id: string): string | null {
    const members = new Set(
      this.model()
        .nodes.filter(
          (node) =>
            !node.bubble && node.groupId && bubbleIdOf(node.groupId) === id,
        )
        .map((node) => node.id),
    );
    return this.orderedNodeIds().find((nodeId) => members.has(nodeId)) ?? null;
  }

  /** The largest distance in a focus map: the steps the user asked for, or fewer. */
  private focusReach(distances: ReadonlyMap<string, number>): number {
    let reach = 1;
    for (const distance of distances.values())
      reach = Math.max(reach, distance);
    return reach;
  }

  private activeGroupLabel(node: RenderNode): string | null {
    if (this.colorBy() === 'session') {
      return `Session: ${node.wire.sessionId ?? 'No session'}`;
    }
    if (node.cluster) return `Group: ${node.cluster}`;
    return null;
  }

  private errorDetail(message: string, error: unknown): string {
    const detail = error instanceof Error ? error.message : String(error);
    return `${message} ${detail.slice(0, 160)}`;
  }
}
