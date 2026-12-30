import Graph from 'graphology';
import forceAtlas2 from 'graphology-layout-forceatlas2';
import FA2Layout from 'graphology-layout-forceatlas2/worker';
import Sigma from 'sigma';
import type { GraphModel, RenderEdge, RenderNode } from '../model/graph.types';
import {
  edgeAppearance,
  nodeAppearance,
  sameDistances,
  sameIds,
  type GraphAppearanceState,
} from './graph-appearance';
import { GroupHullLayer } from './group-hull-layer';
import type {
  GraphFocusOptions,
  GraphRendererEvents,
  GraphRendererPort,
} from './graph-renderer.port';
import {
  cameraFrame,
  loneNodeBox,
  placeInFrozenPicture,
  startPosition,
  type PlacedPoint,
} from './node-placement';

export const SIGMA_ADAPTER_MARKER = 'ptah-sigma-adapter';

type Point = { x: number; y: number };

function hexToRgb(hex: string): string | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `${r}, ${g}, ${b}`;
}

function edgeColor(edge: RenderEdge): string {
  const fallbackRgb =
    edge.kind === 'semantic'
      ? '130, 196, 248'
      : edge.kind === 'subject'
        ? '244, 178, 85'
        : '183, 188, 198';
  const rgb = (edge.color ? hexToRgb(edge.color) : null) ?? fallbackRgb;
  const alpha = Math.max(0.5, Math.min(1, edge.opacity));
  return `rgba(${rgb}, ${alpha})`;
}

/**
 * Edge thickness. An edge between bubbles stands for `count` links and grows
 * by one unit each time the count doubles, up to a cap.
 */
function edgeSize(edge: RenderEdge): number {
  return edge.count === undefined
    ? Math.max(0.5, edge.weight * 2)
    : Math.min(MAX_COUNTED_EDGE_SIZE, 1 + Math.log2(Math.max(1, edge.count)));
}

const MAX_COUNTED_EDGE_SIZE = 6;
/** Pointer travel (px) after which a press on the canvas counts as a drag. */
const DRAG_THRESHOLD_PX = 4;
/** Minimum time between two layout progress events while ForceAtlas2 runs. */
const LAYOUT_PROGRESS_INTERVAL_MS = 250;
/** How long ForceAtlas2 runs before it stops and the camera fits the result. */
const LAYOUT_DURATION_MS = 4000;
/** Duration of an animated camera move (fit, pan to a node, zoom control). */
const CAMERA_ANIMATION_MS = 300;
/** Margin (px) inside the visible canvas that a revealed node must keep. */
const REVEAL_MARGIN_PX = 48;
/**
 * Bubbles are drawn far larger than the distance the layout puts between them
 * (the screen scales their size, not the layout), so the layout pushes them
 * apart harder and the fit leaves more room around the outer ones.
 */
const BUBBLE_SCALING_FACTOR = 5;
const FIT_PADDING = 1.25;
const BUBBLE_FIT_PADDING = 1.8;

class SigmaRenderer implements GraphRendererPort {
  private readonly graph = new Graph({ multi: true });
  private sigma: Sigma | null = null;
  private layout: FA2Layout | null = null;
  private observer: ResizeObserver | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Map<
    keyof GraphRendererEvents,
    Set<(payload: never) => void>
  >();
  private readonly sigmaCleanup: Array<() => void> = [];
  private appearance: GraphAppearanceState = {
    selected: new Set<string>(),
    focus: null,
    highlighted: null,
    markers: null,
    labelsVisible: false,
  };
  private frozen = false;
  private reducedMotion = false;
  private destroyed = false;
  private hasModel = false;
  /** Nodes of the current model: where each memory is, also inside a bubble. */
  private modelNodes: readonly RenderNode[] = [];
  /** The model has bubbles: a bubble is far larger than its distance to the next one. */
  private hasBubbles = false;
  private layoutKey: string | null = null;
  private container: HTMLElement | null = null;
  /** Exists only while the model has groups. */
  private hulls: GroupHullLayer | null = null;
  private cachedPositions: ReadonlyMap<string, Point> | null = null;
  /** Set only by a user gesture: wheel, drag, pinch or the zoom controls. */
  private userMovedCamera = false;
  /** A pan to a node since the last fit: the layout end must not undo it. */
  private focusedSinceFit = false;
  private pointerStart: { id: number; x: number; y: number } | null = null;
  private lastObservedSize: { width: number; height: number } | null = null;
  private resizeRafId: number | null = null;
  private trailingResizeRafId: number | null = null;
  private stopWatchingPixelRatio: (() => void) | null = null;
  private refreshQueued = false;
  private layoutsRun = 0;
  private lastLayoutProgressAt = 0;

  public mount(
    container: HTMLElement,
    options: { reducedMotion: boolean },
  ): void {
    if (this.destroyed || this.sigma) return;
    this.reducedMotion = options.reducedMotion;
    this.container = container;
    container.dataset['renderer'] = SIGMA_ADAPTER_MARKER;
    const sigma = new Sigma(this.graph, container, {
      // Labels stay on: the reducer gives a label only to the selected and
      // hovered nodes unless "Show labels" is on, so no settings toggle (and
      // no extra full refresh) is needed when the selection changes.
      settings: { allowInvalidContainer: true, renderLabels: true },
      nodeReducer: (key, data, attributes, state) =>
        nodeAppearance(
          key,
          data,
          this.appearance,
          state.isHovered,
          attributes['bubble'] === true,
        ),
      edgeReducer: (key, data) => {
        const [source, target] = this.graph.extremities(key);
        return edgeAppearance(source, target, data, this.appearance);
      },
    });
    this.sigma = sigma;
    const clickNode = ({
      node,
      event,
    }: {
      node: string;
      event: { original: MouseEvent | TouchEvent };
    }) => {
      const original = event.original;
      this.emit('nodeClick', {
        id: node,
        additive:
          original instanceof MouseEvent &&
          (original.shiftKey || original.ctrlKey || original.metaKey),
      });
    };
    const enterNode = ({ node }: { node: string }) => {
      if (this.graph.hasNode(node)) {
        const pos = sigma.graphToViewport({
          x: this.graph.getNodeAttribute(node, 'x') as number,
          y: this.graph.getNodeAttribute(node, 'y') as number,
        });
        this.emit('nodeHover', { id: node, x: pos.x, y: pos.y });
      } else {
        this.emit('nodeHover', { id: node });
      }
    };
    const leaveNode = () => this.emit('nodeHover', { id: null });
    const clickStage = () => this.emit('stageClick', undefined);
    // A camera update alone does not tell who moved the camera (layout, fit,
    // pan to a node, a gesture), so it only reports the new viewport.
    const viewportChange = () => this.emit('viewportChange', undefined);
    const afterRender = () => {
      this.hulls?.draw();
      if (!this.layout?.isRunning()) return;
      const now = performance.now();
      if (now - this.lastLayoutProgressAt < LAYOUT_PROGRESS_INTERVAL_MS) return;
      this.lastLayoutProgressAt = now;
      // Layout progress: positions moved, so listeners (the minimap) re-read them.
      this.cachedPositions = null;
      this.emit('layoutState', { running: true });
    };
    const onWheel = () => {
      this.userMovedCamera = true;
    };
    const onPointerDown = (event: PointerEvent) => {
      this.pointerStart = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
      };
    };
    const onPointerMove = (event: PointerEvent) => {
      const start = this.pointerStart;
      if (!start) return;
      if (event.buttons === 0) {
        this.pointerStart = null;
        return;
      }
      if (
        Math.hypot(event.clientX - start.x, event.clientY - start.y) >=
        DRAG_THRESHOLD_PX
      ) {
        this.userMovedCamera = true;
        this.pointerStart = null;
      }
    };
    const onPointerEnd = () => {
      this.pointerStart = null;
    };
    sigma.on('clickNode', clickNode);
    sigma.on('enterNode', enterNode);
    sigma.on('leaveNode', leaveNode);
    sigma.on('clickStage', clickStage);
    sigma.on('afterRender', afterRender);
    sigma.getCamera().on('updated', viewportChange);
    container.addEventListener('wheel', onWheel, { passive: true });
    container.addEventListener('pointerdown', onPointerDown, { passive: true });
    container.addEventListener('pointermove', onPointerMove, { passive: true });
    container.addEventListener('pointerup', onPointerEnd, { passive: true });
    container.addEventListener('pointercancel', onPointerEnd, {
      passive: true,
    });
    this.sigmaCleanup.push(
      () => sigma.off('clickNode', clickNode),
      () => sigma.off('enterNode', enterNode),
      () => sigma.off('leaveNode', leaveNode),
      () => sigma.off('clickStage', clickStage),
      () => sigma.off('afterRender', afterRender),
      () => sigma.getCamera().off('updated', viewportChange),
      () => container.removeEventListener('wheel', onWheel),
      () => container.removeEventListener('pointerdown', onPointerDown),
      () => container.removeEventListener('pointermove', onPointerMove),
      () => container.removeEventListener('pointerup', onPointerEnd),
      () => container.removeEventListener('pointercancel', onPointerEnd),
    );
    this.lastObservedSize = {
      width: Math.round(container.clientWidth),
      height: Math.round(container.clientHeight),
    };
    this.observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      const width = Math.round(rect?.width ?? container.clientWidth);
      const height = Math.round(rect?.height ?? container.clientHeight);
      if (
        this.lastObservedSize &&
        width === this.lastObservedSize.width &&
        height === this.lastObservedSize.height
      ) {
        return;
      }
      this.lastObservedSize = { width, height };
      this.scheduleResize();
    });
    this.observer.observe(container);
    this.watchPixelRatio();
  }

  public setModel(model: GraphModel): void {
    if (this.destroyed) return;
    const incomingNodes = new Set(model.nodes.map((node) => node.id));
    const incomingEdges = new Set(model.edges.map((edge) => edge.id));
    const reseed = this.hasModel && model.layoutKey !== this.layoutKey;
    this.layoutKey = model.layoutKey;
    this.hasBubbles = model.nodes.some((node) => node.bubble !== undefined);
    // Null on a frozen graph too when nothing of its picture is left to keep.
    const frozenPlaces = this.frozen
      ? placeInFrozenPicture(model.nodes, this.modelNodes, this.positions())
      : null;
    this.modelNodes = model.nodes;
    if (reseed) {
      // A restarted worker can still deliver a step from the old positions,
      // which would undo the seeds, so the next layout gets a new worker.
      this.stopLayout();
      this.layout?.kill();
      this.layout = null;
      if (!frozenPlaces) {
        // New seeds put the groups somewhere else: the camera follows them, even
        // after a zoom or a pan by the user.
        this.userMovedCamera = false;
        this.focusedSinceFit = false;
      }
    }
    let topologyChanged = !this.hasModel || reseed;
    for (const id of this.graph.edges()) {
      if (!incomingEdges.has(id)) {
        this.graph.dropEdge(id);
        topologyChanged = true;
      }
    }
    for (const id of this.graph.nodes()) {
      if (!incomingNodes.has(id)) {
        this.graph.dropNode(id);
        topologyChanged = true;
      }
    }
    for (const node of model.nodes) {
      if (!this.graph.hasNode(node.id)) topologyChanged = true;
      this.upsertNode(node, reseed, frozenPlaces);
    }
    for (const edge of model.edges) {
      if (!incomingNodes.has(edge.source) || !incomingNodes.has(edge.target))
        continue;
      if (
        !this.graph.hasEdge(edge.id) ||
        this.graph.source(edge.id) !== edge.source ||
        this.graph.target(edge.id) !== edge.target
      ) {
        topologyChanged = true;
      }
      this.upsertEdge(edge);
    }
    this.hasModel = true;
    this.cachedPositions = null;
    this.updateHulls(model);
    this.frameLoneNode();
    // No explicit refresh: Sigma listens to the graph events of the upserts
    // above and schedules one render for the next frame.
    if (topologyChanged) {
      this.stopLayout();
      if (this.graph.order === 1) {
        // No layout: its gravity would pull the node out of the box set above.
        this.focusedSinceFit = false;
        this.layoutsRun++;
        this.settleWithoutLayout(true);
      } else if (this.graph.order > 1) {
        if (!this.frozen) this.startLayout();
        // Raw seeds are no picture: one layout pass makes the one that stays frozen.
        else if (!frozenPlaces) this.runLayoutOnce();
        // The nodes of the picture did not move, but new ones can be outside the view.
        else this.settleWithoutLayout(reseed);
      }
    }
    this.emit('viewportChange', undefined);
  }

  /**
   * Renders now, so that the listeners of `viewportChange` and a pan in the same task read the
   * extent of the new nodes. Then fits, unless the user moved the camera or panned to a node.
   */
  private settleWithoutLayout(fit: boolean): void {
    this.sigma?.refresh();
    if (fit && !this.userMovedCamera && !this.focusedSinceFit)
      this.applyFit(false);
  }

  private frameLoneNode(): void {
    if (!this.sigma) return;
    const box = loneNodeBox(this.graph);
    if (box || this.sigma.getCustomBBox()) this.sigma.setCustomBBox(box);
  }

  private updateHulls(model: GraphModel): void {
    if (model.groups.length === 0) {
      this.hulls?.destroy();
      this.hulls = null;
      return;
    }
    if (!this.sigma || !this.container) return;
    this.hulls ??= new GroupHullLayer(this.container, this.sigma, this.graph);
    this.hulls.setGroups(model.groups);
  }

  /** Where the node goes, or null to keep the position the layout has found. */
  private nextPosition(
    node: RenderNode,
    reseed: boolean,
    frozenPlaces: ReadonlyMap<string, PlacedPoint> | null,
  ): PlacedPoint | null {
    if (frozenPlaces) return frozenPlaces.get(node.id) ?? null;
    if (this.graph.hasNode(node.id) && !reseed) return null;
    return node.seed
      ? { x: node.seed.x, y: node.seed.y }
      : startPosition(node.id);
  }

  private upsertNode(
    node: RenderNode,
    reseed: boolean,
    frozenPlaces: ReadonlyMap<string, PlacedPoint> | null,
  ): void {
    const point = this.nextPosition(node, reseed, frozenPlaces) ?? {
      x: this.graph.getNodeAttribute(node.id, 'x') as number,
      y: this.graph.getNodeAttribute(node.id, 'y') as number,
    };
    const attributes = {
      ...point,
      size: node.size,
      color: node.color,
      label: node.label,
      bubble: node.bubble !== undefined,
    };
    if (this.graph.hasNode(node.id))
      this.graph.replaceNodeAttributes(node.id, attributes);
    else this.graph.addNode(node.id, attributes);
  }

  private upsertEdge(edge: RenderEdge): void {
    const base = {
      source: edge.source,
      target: edge.target,
      size: edgeSize(edge),
      color: edgeColor(edge),
    };
    if (
      this.graph.hasEdge(edge.id) &&
      (this.graph.source(edge.id) !== edge.source ||
        this.graph.target(edge.id) !== edge.target)
    )
      this.graph.dropEdge(edge.id);
    if (this.graph.hasEdge(edge.id))
      this.graph.replaceEdgeAttributes(edge.id, {
        size: base.size,
        color: base.color,
      });
    else
      this.graph.addEdgeWithKey(edge.id, edge.source, edge.target, {
        size: base.size,
        color: base.color,
      });
  }

  public setSelection(ids: readonly string[]): void {
    const selected = new Set(ids);
    if (sameIds(selected, this.appearance.selected)) return;
    this.appearance = { ...this.appearance, selected };
    this.requestRefresh();
  }
  public setHighlight(ids: ReadonlySet<string> | null): void {
    if (sameIds(ids, this.appearance.highlighted)) return;
    this.appearance = { ...this.appearance, highlighted: ids };
    this.requestRefresh();
  }
  public setFocus(distances: ReadonlyMap<string, number> | null): void {
    if (sameDistances(distances, this.appearance.focus)) return;
    this.appearance = { ...this.appearance, focus: distances };
    this.requestRefresh();
  }
  public setMarkers(ids: ReadonlySet<string> | null): void {
    if (sameIds(ids, this.appearance.markers)) return;
    this.appearance = { ...this.appearance, markers: ids };
    this.requestRefresh();
  }
  public setLabelsVisible(on: boolean): void {
    if (on === this.appearance.labelsVisible) return;
    this.appearance = { ...this.appearance, labelsVisible: on };
    this.requestRefresh();
  }

  /**
   * Re-runs the reducers once for all appearance changes made in the same
   * task (the canvas sets selection, highlight and labels from separate
   * effects), and renders on the next frame.
   */
  private requestRefresh(): void {
    if (this.refreshQueued || !this.sigma) return;
    this.refreshQueued = true;
    queueMicrotask(() => {
      this.refreshQueued = false;
      if (!this.destroyed) this.sigma?.refresh({ schedule: true });
    });
  }

  public setFrozen(on: boolean): void {
    this.frozen = on;
    if (on) this.stopLayout();
  }

  public relayout(): void {
    if (!this.frozen && this.hasModel && this.graph.order > 1)
      this.startLayout();
  }

  /**
   * Bubbles differ in size by a lot and the plain layout ignores size, so they would pile up.
   * With `adjustSizes` the layout keeps two nodes apart by their sizes.
   */
  private layoutSettings(): ReturnType<typeof forceAtlas2.inferSettings> {
    const settings = forceAtlas2.inferSettings(this.graph);
    return this.hasBubbles
      ? {
          ...settings,
          adjustSizes: true,
          scalingRatio: (settings.scalingRatio ?? 1) * BUBBLE_SCALING_FACTOR,
        }
      : settings;
  }

  private startLayout(): void {
    if (this.reducedMotion) {
      this.runLayoutOnce();
      return;
    }
    this.stopLayout();
    this.cachedPositions = null;
    // A pan from an earlier selection must not stop the fit of this layout; a
    // pan made while it runs sets the flag again.
    this.focusedSinceFit = false;
    this.layout ??= new FA2Layout(this.graph, {
      settings: this.layoutSettings(),
    });
    this.layout.start();
    this.layoutsRun++;
    this.emit('layoutState', { running: true });
    this.stopTimer = setTimeout(() => {
      this.stopLayout();
      this.fitAfterLayout();
    }, LAYOUT_DURATION_MS);
  }

  /** The whole layout in one step, without a worker and without motion. */
  private runLayoutOnce(): void {
    this.stopLayout();
    this.cachedPositions = null;
    this.focusedSinceFit = false;
    this.emit('layoutState', { running: true });
    forceAtlas2.assign(this.graph, {
      iterations: 80,
      settings: this.layoutSettings(),
    });
    this.cachedPositions = null;
    this.emit('layoutState', { running: false });
    // The first layout needs no fit (the default camera frames the whole
    // graph) and no extra full refresh before the first draw.
    if (this.layoutsRun++ > 0) this.fitAfterLayout();
    this.emit('viewportChange', undefined);
  }

  /**
   * The layout ends: fit the final node extent, unless the user moved the
   * camera or panned to a node since the last fit. Sigma re-normalizes on
   * every layout frame, but the last frame may not be rendered yet, so render
   * first, as a resize does.
   */
  private fitAfterLayout(): void {
    if (this.destroyed || !this.sigma || !this.hasModel || !this.graph.order)
      return;
    if (this.userMovedCamera || this.focusedSinceFit) return;
    this.sigma.refresh();
    this.applyFit(!this.reducedMotion);
  }

  private stopLayout(): void {
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = null;
    if (this.layout?.isRunning()) {
      this.layout.stop();
      this.cachedPositions = null;
      this.emit('layoutState', { running: false });
      this.emit('viewportChange', undefined);
    }
  }

  public fit(): void {
    this.userMovedCamera = false;
    this.applyFit(!this.reducedMotion);
  }

  private applyFit(animate: boolean): void {
    if (!this.sigma || !this.graph.order) return;
    this.focusedSinceFit = false;
    const points = [...this.positions().values()].map(
      (point) => this.sigma?.graphToFramedGraph(point) ?? point,
    );
    const padding = this.hasBubbles ? BUBBLE_FIT_PADDING : FIT_PADDING;
    this.moveCamera(cameraFrame(points, padding), animate);
  }

  public zoom(delta: 1 | -1): void {
    if (!this.sigma) return;
    this.userMovedCamera = true;
    const ratio =
      this.sigma.getCamera().getState().ratio * (delta === 1 ? 0.8 : 1.25);
    this.moveCamera({ ratio });
  }

  /**
   * Pans to a node and centres it in the part of the canvas that a right-side
   * panel does not cover. Not a user camera move: a later resize still
   * re-fits, but the fit at the layout end does not undo the pan.
   */
  public focus(id: string, options: GraphFocusOptions = {}): void {
    const sigma = this.sigma;
    if (!sigma || !this.graph.hasNode(id)) return;
    const node = {
      x: this.graph.getNodeAttribute(id, 'x') as number,
      y: this.graph.getNodeAttribute(id, 'y') as number,
    };
    const { width, height } = sigma.getDimensions();
    const inset =
      width > 0 ? Math.min(Math.max(0, options.rightInset ?? 0), width / 2) : 0;
    if (options.onlyIfHidden) {
      const at = sigma.graphToViewport(node);
      const margin = Math.min(
        REVEAL_MARGIN_PX,
        (width - inset) / 4,
        height / 4,
      );
      if (
        at.x >= margin &&
        at.x <= width - inset - margin &&
        at.y >= margin &&
        at.y <= height - margin
      )
        return;
    }
    const point = sigma.graphToFramedGraph(node);
    if (inset > 0) {
      // Framed offset of half the inset at the current zoom and angle: the
      // camera centre moves right by it, so the node sits left of centre.
      const centre = sigma.viewportToFramedGraph({
        x: width / 2,
        y: height / 2,
      });
      const shifted = sigma.viewportToFramedGraph({
        x: width / 2 + inset / 2,
        y: height / 2,
      });
      point.x += shifted.x - centre.x;
      point.y += shifted.y - centre.y;
    }
    this.focusedSinceFit = true;
    this.moveCamera({ x: point.x, y: point.y });
  }

  private moveCamera(
    state: Partial<{ x: number; y: number; ratio: number }>,
    animate = !this.reducedMotion,
  ): void {
    const camera = this.sigma?.getCamera();
    if (!camera) return;
    if (!animate || this.reducedMotion) {
      // setState does not stop a running camera animation, whose next frames
      // would overwrite this state (Sigma Camera.runAnimation).
      camera.cancelAnimation();
      camera.setState(state);
      return;
    }
    // Sigma resolves, and does not reject, an animation that a newer one
    // replaces or that cancelAnimation stops. A rejection is a real fault in
    // the camera code, so it is logged.
    void Promise.resolve(
      camera.animate(state, { duration: CAMERA_ANIMATION_MS }),
    ).catch((err: unknown) => {
      console.warn('[sigma-adapter] camera animation failed', err);
    });
  }

  public positions(): ReadonlyMap<string, Point> {
    if (this.cachedPositions && !this.layout?.isRunning()) {
      return this.cachedPositions;
    }
    const points = new Map<string, Point>();
    this.graph.forEachNode((id, attributes) =>
      points.set(id, {
        x: attributes['x'] as number,
        y: attributes['y'] as number,
      }),
    );
    if (!this.layout?.isRunning()) {
      this.cachedPositions = points;
    }
    return points;
  }

  public viewport(): {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null {
    if (!this.sigma) return null;
    const { width, height } = this.sigma.getDimensions();
    if (width <= 0 || height <= 0) return null;
    const corners = [
      this.sigma.viewportToGraph({ x: 0, y: 0 }),
      this.sigma.viewportToGraph({ x: width, y: 0 }),
      this.sigma.viewportToGraph({ x: 0, y: height }),
      this.sigma.viewportToGraph({ x: width, y: height }),
    ];
    const xs = corners.map((point) => point.x);
    const ys = corners.map((point) => point.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  }

  public on<K extends keyof GraphRendererEvents>(
    event: K,
    callback: (payload: GraphRendererEvents[K]) => void,
  ): () => void {
    const set =
      this.listeners.get(event) ?? new Set<(payload: never) => void>();
    this.listeners.set(event, set);
    const listener = callback as (payload: never) => void;
    set.add(listener);
    return () => set.delete(listener);
  }

  private emit<K extends keyof GraphRendererEvents>(
    event: K,
    payload: GraphRendererEvents[K],
  ): void {
    for (const callback of this.listeners.get(event) ?? [])
      callback(payload as never);
  }

  public resize(): void {
    this.cancelResizeFrames();
    this.performResize(true);
  }

  /**
   * Leading frame: resize at once so the canvas is never stretched or blank.
   * Trailing frame: one frame after the last size change, resize again
   * (forced) and re-fit, so the camera fits the size that settled and not an
   * intermediate one (window resize, then a side panel that docks).
   */
  private scheduleResize(): void {
    if (typeof requestAnimationFrame !== 'function') {
      this.performResize(true);
      return;
    }
    if (this.resizeRafId !== null) return;
    this.resizeRafId = requestAnimationFrame(() => {
      this.resizeRafId = null;
      this.performResize(false);
      if (this.trailingResizeRafId !== null) {
        cancelAnimationFrame(this.trailingResizeRafId);
      }
      this.trailingResizeRafId = requestAnimationFrame(() => {
        this.trailingResizeRafId = null;
        this.performResize(true);
      });
    });
  }

  /**
   * A change of the device pixel ratio (the window moves to another display,
   * the display scale or the page zoom changes) does not change the CSS size,
   * so no resize observer fires. Sigma reads the ratio on every render but
   * resizes the canvas only on a size change, so the picture would be drawn
   * at the wrong scale. Force a resize when the ratio changes.
   */
  private watchPixelRatio(): void {
    this.stopWatchingPixelRatio?.();
    this.stopWatchingPixelRatio = null;
    if (this.destroyed || typeof matchMedia !== 'function') return;
    const query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const onChange = (): void => {
      this.watchPixelRatio();
      // Only the canvas size: the CSS size and so the framing did not change,
      // and a pan to a node must stay.
      if (this.destroyed || !this.sigma) return;
      this.sigma.resize(true);
      this.sigma.refresh();
      this.emit('viewportChange', undefined);
    };
    query.addEventListener('change', onChange);
    this.stopWatchingPixelRatio = () =>
      query.removeEventListener('change', onChange);
  }

  private cancelResizeFrames(): void {
    if (typeof cancelAnimationFrame !== 'function') return;
    if (this.resizeRafId !== null) cancelAnimationFrame(this.resizeRafId);
    if (this.trailingResizeRafId !== null) {
      cancelAnimationFrame(this.trailingResizeRafId);
    }
    this.resizeRafId = null;
    this.trailingResizeRafId = null;
  }

  private performResize(force: boolean): void {
    if (this.destroyed || !this.sigma) return;
    this.sigma.resize(force);
    // Render first, so the normalization that the fit reads is up to date.
    this.sigma.refresh();
    if (!this.userMovedCamera && this.hasModel && this.graph.order > 0) {
      this.applyFit(false);
    }
    if (this.layout?.isRunning()) {
      this.cachedPositions = null;
      this.emit('layoutState', { running: true });
    }
    this.emit('viewportChange', undefined);
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelResizeFrames();
    this.stopLayout();
    this.layout?.kill();
    this.layout = null;
    this.observer?.disconnect();
    this.observer = null;
    this.stopWatchingPixelRatio?.();
    this.stopWatchingPixelRatio = null;
    for (const cleanup of this.sigmaCleanup) cleanup();
    this.sigmaCleanup.length = 0;
    this.hulls?.destroy();
    this.hulls = null;
    this.container = null;
    this.sigma?.kill();
    this.sigma = null;
    this.cachedPositions = null;
    this.listeners.clear();
  }
}

export function createSigmaRenderer(): GraphRendererPort {
  return new SigmaRenderer();
}
