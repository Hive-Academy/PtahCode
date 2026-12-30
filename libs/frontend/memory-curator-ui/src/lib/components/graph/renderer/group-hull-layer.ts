import type Graph from 'graphology';
import type Sigma from 'sigma';
import { shortGroupLabel } from '../grouping/topic-names';
import type { RenderGroup } from '../model/graph.types';
import { LABEL_BOX_COLOR, LABEL_TEXT_COLOR } from './graph-appearance';
import {
  CHIP_HEIGHT,
  anchorChip,
  chipWidth,
  convexHull,
  paddedBounds,
  resolveChipCollisions,
  tracePaddedHull,
  type HullBounds,
  type HullChip,
} from './group-hulls';

const HULL_FILL_ALPHA = 0.14;
const HULL_OUTLINE_PX = 1.5;
/** Space (px) between the edge of the largest node of a group and its hull. */
const HULL_PADDING_PX = 14;
const CHIP_PADDING_PX = 8;
const CHIP_RADIUS_PX = 5;
const CHIP_BORDER_PX = 1.5;
/** Length of a chip name that is shortened because two chips collide. */
const SHORT_CHIP_CHARS = 10;

interface HullEntry {
  readonly nodeIds: readonly string[];
  readonly color: string;
  /** Size of the largest node of the group, in graph units. */
  readonly nodeSize: number;
  readonly label: string;
  readonly shortLabel: string;
  readonly chip: HullChip;
}

/**
 * Draws the group hulls on a canvas behind Sigma and the name chips on a
 * canvas in front of it, so nodes never cover a name. The owner creates it
 * only for a model with groups and calls `draw` after each Sigma render, which
 * covers layout steps, camera moves, resizes and pixel ratio changes.
 */
export class GroupHullLayer {
  private readonly hullCanvas: HTMLCanvasElement;
  private readonly chipCanvas: HTMLCanvasElement;
  private readonly hullContext: CanvasRenderingContext2D | null;
  private readonly chipContext: CanvasRenderingContext2D | null;
  private readonly font: string;
  private entries: readonly HullEntry[] = [];
  private chips: readonly HullChip[] = [];
  private points = new Float64Array(0);
  private hull = new Uint32Array(0);
  private readonly bounds: HullBounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };

  public constructor(
    container: HTMLElement,
    private readonly sigma: Sigma,
    private readonly graph: Graph,
  ) {
    this.hullCanvas = createLayerCanvas('group-hulls');
    this.chipCanvas = createLayerCanvas('group-chips');
    container.prepend(this.hullCanvas);
    container.append(this.chipCanvas);
    this.hullContext = this.hullCanvas.getContext('2d');
    this.chipContext = this.chipCanvas.getContext('2d');
    this.font = `600 12px ${getComputedStyle(container).fontFamily || 'sans-serif'}`;
  }

  /** The graph must already hold the nodes of the same model. */
  public setGroups(groups: readonly RenderGroup[]): void {
    const context = this.chipContext;
    if (context) context.font = this.font;
    const widthOf = (text: string): number =>
      (context?.measureText(text).width ?? 0) + CHIP_PADDING_PX * 2;
    // Largest first: small hulls draw over large ones, and the chip of the
    // larger group wins a collision.
    const ordered = [...groups].sort(
      (a, b) => b.count - a.count || (a.id < b.id ? -1 : 1),
    );
    let largest = 0;
    this.entries = ordered.flatMap((group) => {
      const nodeIds = group.nodeIds.filter((id) => this.graph.hasNode(id));
      if (nodeIds.length === 0) return [];
      largest = Math.max(largest, nodeIds.length);
      const label = shortGroupLabel(group.label);
      const shortLabel = shortGroupLabel(group.label, SHORT_CHIP_CHARS);
      return [
        {
          nodeIds,
          color: group.color,
          nodeSize: nodeIds.reduce(
            (size, id) =>
              Math.max(size, this.graph.getNodeAttribute(id, 'size') as number),
            0,
          ),
          label,
          shortLabel,
          chip: {
            fullWidth: widthOf(label),
            shortWidth: widthOf(shortLabel),
            x: 0,
            y: 0,
            placement: 'hidden',
          },
        },
      ];
    });
    this.chips = this.entries.map((entry) => entry.chip);
    if (this.hull.length < largest) {
      this.points = new Float64Array(largest * 2);
      this.hull = new Uint32Array(largest);
    }
  }

  public draw(): void {
    const { hullContext, chipContext } = this;
    if (!hullContext || !chipContext) return;
    const { width, height } = this.sigma.getDimensions();
    const pixelRatio = window.devicePixelRatio || 1;
    prepareCanvas(hullContext, width, height, pixelRatio);
    prepareCanvas(chipContext, width, height, pixelRatio);

    // Graph to viewport is affine for one frame, so three points give the
    // matrix and the loop below needs no object per node.
    const origin = this.sigma.graphToViewport({ x: 0, y: 0 });
    const unitX = this.sigma.graphToViewport({ x: 1, y: 0 });
    const unitY = this.sigma.graphToViewport({ x: 0, y: 1 });
    const xx = unitX.x - origin.x;
    const xy = unitX.y - origin.y;
    const yx = unitY.x - origin.x;
    const yy = unitY.y - origin.y;

    hullContext.lineWidth = HULL_OUTLINE_PX;
    for (const entry of this.entries) {
      let count = 0;
      for (const id of entry.nodeIds) {
        const x = this.graph.getNodeAttribute(id, 'x') as number;
        const y = this.graph.getNodeAttribute(id, 'y') as number;
        this.points[count * 2] = origin.x + x * xx + y * yx;
        this.points[count * 2 + 1] = origin.y + x * xy + y * yy;
        count++;
      }
      const size = convexHull(this.points, count, this.hull);
      const padding = HULL_PADDING_PX + this.sigma.scaleSize(entry.nodeSize);
      hullContext.beginPath();
      tracePaddedHull(hullContext, this.points, this.hull, size, padding);
      hullContext.closePath();
      hullContext.fillStyle = entry.color;
      hullContext.strokeStyle = entry.color;
      hullContext.globalAlpha = HULL_FILL_ALPHA;
      hullContext.fill();
      hullContext.globalAlpha = 1;
      hullContext.stroke();
      paddedBounds(this.points, this.hull, size, padding, this.bounds);
      anchorChip(entry.chip, this.bounds, width, height);
    }
    resolveChipCollisions(this.chips);
    this.drawChips(chipContext);
  }

  private drawChips(context: CanvasRenderingContext2D): void {
    context.font = this.font;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.lineWidth = CHIP_BORDER_PX;
    for (const entry of this.entries) {
      const { chip } = entry;
      if (chip.placement === 'hidden') continue;
      const width = chipWidth(chip);
      context.beginPath();
      context.roundRect(
        chip.x - width / 2,
        chip.y,
        width,
        CHIP_HEIGHT,
        CHIP_RADIUS_PX,
      );
      context.fillStyle = LABEL_BOX_COLOR;
      context.fill();
      context.strokeStyle = entry.color;
      context.stroke();
      context.fillStyle = LABEL_TEXT_COLOR;
      context.fillText(
        chip.placement === 'short' ? entry.shortLabel : entry.label,
        chip.x,
        chip.y + CHIP_HEIGHT / 2 + 0.5,
      );
    }
  }

  public destroy(): void {
    this.hullCanvas.remove();
    this.chipCanvas.remove();
    this.entries = [];
    this.chips = [];
  }
}

function createLayerCanvas(name: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.dataset['layer'] = name;
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.position = 'absolute';
  canvas.style.inset = '0';
  canvas.style.pointerEvents = 'none';
  return canvas;
}

/** Matches the canvas to the CSS size and pixel ratio, and clears it. */
function prepareCanvas(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  pixelRatio: number,
): void {
  const { canvas } = context;
  const pixelWidth = Math.round(width * pixelRatio);
  const pixelHeight = Math.round(height * pixelRatio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const cssWidth = `${width}px`;
  const cssHeight = `${height}px`;
  if (canvas.style.width !== cssWidth) canvas.style.width = cssWidth;
  if (canvas.style.height !== cssHeight) canvas.style.height = cssHeight;
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.clearRect(0, 0, width, height);
}
