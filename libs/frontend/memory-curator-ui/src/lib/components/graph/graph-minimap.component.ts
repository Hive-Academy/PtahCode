import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';

export interface MinimapPoint {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}
export interface MinimapViewport {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const MINIMAP_WIDTH = 100;
const MINIMAP_HEIGHT = 70;

interface MinimapBounds {
  readonly minX: number;
  /** Top edge: Sigma's graph y grows up, SVG y grows down. */
  readonly maxY: number;
  readonly width: number;
  readonly height: number;
}

/** One pass over the points (and the viewport corners) for the bounds. */
function minimapBounds(
  points: readonly MinimapPoint[],
  viewport: MinimapViewport | null,
): MinimapBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  if (viewport) {
    minX = Math.min(minX, viewport.x);
    maxX = Math.max(maxX, viewport.x + viewport.width);
    minY = Math.min(minY, viewport.y);
    maxY = Math.max(maxY, viewport.y + viewport.height);
  }
  if (minX > maxX) return { minX: 0, maxY: 1, width: 1, height: 1 };
  const height = Math.max(1, maxY - minY);
  return {
    minX,
    maxY: minY + height,
    width: Math.max(1, maxX - minX),
    height,
  };
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

@Component({
  selector: 'ptah-graph-minimap',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  // All dots are one path of zero-length round-capped segments: one attribute
  // write per update instead of two per node (2,800 nodes in the largest
  // graphs). Stroke width 3 gives the size of an r=1.5 circle.
  template: `
    <svg
      aria-hidden="true"
      class="block h-24 w-40 rounded-lg border border-surface-border bg-surface-2 text-base-content shadow-sm"
      viewBox="0 0 100 70"
    >
      <path
        data-minimap-dots
        [attr.d]="dotsPath() || null"
        fill="none"
        stroke="currentColor"
        stroke-width="3"
        stroke-linecap="round"
      />
      @if (box(); as rect) {
        <rect
          [attr.x]="rect.x"
          [attr.y]="rect.y"
          [attr.width]="rect.width"
          [attr.height]="rect.height"
          fill="none"
          stroke="currentColor"
          stroke-width="1"
        />
      }
    </svg>
  `,
})
export class GraphMinimapComponent {
  public readonly positions = input.required<readonly MinimapPoint[]>();
  public readonly viewport = input<MinimapViewport | null>(null);
  protected readonly bounds = computed(() =>
    minimapBounds(this.positions(), this.viewport()),
  );
  protected readonly dotsPath = computed(() => {
    const bounds = this.bounds();
    let path = '';
    for (const point of this.positions()) {
      path += `M${round1(this.x(point.x, bounds))} ${round1(this.y(point.y, bounds))}h0`;
    }
    return path;
  });
  protected readonly box = computed(() => {
    const viewport = this.viewport();
    if (!viewport) return null;
    const bounds = this.bounds();
    return {
      x: this.x(viewport.x, bounds),
      // The top edge of the viewport is its largest graph y.
      y: this.y(viewport.y + viewport.height, bounds),
      width: (viewport.width * MINIMAP_WIDTH) / bounds.width,
      height: (viewport.height * MINIMAP_HEIGHT) / bounds.height,
    };
  });
  private x(value: number, bounds: MinimapBounds): number {
    return ((value - bounds.minX) * MINIMAP_WIDTH) / bounds.width;
  }
  private y(value: number, bounds: MinimapBounds): number {
    return ((bounds.maxY - value) * MINIMAP_HEIGHT) / bounds.height;
  }
}
