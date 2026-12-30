/**
 * Per-node and per-edge appearance that Sigma applies at render time through
 * its `nodeReducer` / `edgeReducer` options. Graph attributes keep only the
 * base values (label, size, color); selection, hover, focus, search highlight,
 * markers and the "Show labels" toggle are applied here, so a change of one of
 * them does not rewrite the attributes of every node.
 *
 * Precedence: selection, then focus, then search highlight, then markers. A
 * selected node never dims, the highlight has no effect while the focus view
 * is on, and a dimmed or selected node draws no marker ring.
 */

/** Size factor of a selected node (the visual spec asks for 1.35x). */
export const SELECTED_NODE_SCALE = 1.35;
export const DIMMED_NODE_COLOR = '#56616d';
export const DIMMED_EDGE_COLOR = 'rgba(86, 97, 109, 0.12)';
/** Ring drawn around the backdrop of a selected node: a mark that is not a color. */
export const SELECTED_RING_COLOR = '#56616d';
export const SELECTED_RING_WIDTH = 2;
/**
 * Ring of a marked node: a thin circle with a gap around the node, without the
 * filled box, shadow and gray border of a selected node. At least 3:1 on the
 * light and on the dark canvas.
 */
export const MARKER_RING_COLOR = '#d6409f';
export const MARKER_RING_WIDTH = 2.5;
/** Distance (px) from the node to the outer edge of its marker ring. */
export const MARKER_RING_OFFSET = 6;
/**
 * Label box and label text of the selected and hovered node. Set together, in
 * both themes, so the text never takes the box color (16.5:1 contrast).
 */
export const LABEL_BOX_COLOR = '#ffffff';
export const LABEL_TEXT_COLOR = '#1b1f24';
/** Sigma depth layer drawn last: the forced node, its box and its text. */
export const TOP_NODES_LAYER = 'topNodes';

export interface GraphAppearanceState {
  readonly selected: ReadonlySet<string>;
  /** Steps from the focused memory; a node that is not in the map dims. */
  readonly focus: ReadonlyMap<string, number> | null;
  readonly highlighted: ReadonlySet<string> | null;
  readonly markers: ReadonlySet<string> | null;
  readonly labelsVisible: boolean;
}

export interface NodeAppearanceBase {
  readonly label: string | null;
  readonly size: number;
  readonly color: string;
}

/** Subset of Sigma's `NodeDisplayData` that the reducer writes. */
export interface NodeAppearance {
  label: string | null;
  size: number;
  color: string;
  labelVisibility: 'auto' | 'visible';
  backdropVisibility?: 'visible' | 'hidden';
  backdropBorderColor?: string;
  backdropBorderWidth?: number;
  backdropColor?: string;
  backdropShadowBlur?: number;
  backdropPadding?: number;
  backdropArea?: 'both' | 'node' | 'label';
  labelColor?: string;
  depth?: string;
  labelDepth?: string;
}

export function nodeAppearance(
  id: string,
  base: NodeAppearanceBase,
  state: GraphAppearanceState,
  hovered: boolean,
  bubble = false,
): NodeAppearance {
  const selected = state.selected.has(id);
  const dimmed = !selected && !inActiveSet(id, state);
  const forced = selected || hovered;
  const appearance: NodeAppearance = {
    color: dimmed ? DIMMED_NODE_COLOR : base.color,
    size: selected ? base.size * SELECTED_NODE_SCALE : base.size,
    // A node without a label stays out of Sigma's label grid, so it cannot
    // take the grid cell of the selected or hovered node.
    label: state.labelsVisible || forced || bubble ? base.label : null,
    // "visible" bypasses the label grid and the rendered-size threshold.
    labelVisibility: forced || bubble ? 'visible' : 'auto',
  };
  if (forced) {
    // Sigma draws each depth layer as backdrops, nodes, then labels, and
    // filters backdrops by `depth` but label text by `labelDepth`. A reducer
    // that sets only `depth` leaves the text one layer lower, under the box.
    appearance.backdropVisibility = 'visible';
    appearance.backdropColor = LABEL_BOX_COLOR;
    appearance.labelColor = LABEL_TEXT_COLOR;
    appearance.depth = TOP_NODES_LAYER;
    appearance.labelDepth = TOP_NODES_LAYER;
  } else if (bubble) {
    // The name of a bubble always shows, so it needs its own box to stay
    // readable on both canvas colors.
    appearance.backdropVisibility = 'visible';
    appearance.backdropColor = LABEL_BOX_COLOR;
    appearance.backdropArea = 'label';
    appearance.backdropShadowBlur = 0;
    appearance.backdropPadding = 3;
    appearance.labelColor = LABEL_TEXT_COLOR;
  }
  if (selected) {
    appearance.backdropBorderColor = SELECTED_RING_COLOR;
    appearance.backdropBorderWidth = SELECTED_RING_WIDTH;
  } else if (!dimmed && state.markers?.has(id)) {
    appearance.backdropBorderColor = MARKER_RING_COLOR;
    appearance.backdropBorderWidth = MARKER_RING_WIDTH;
    if (!forced && !bubble) {
      appearance.backdropVisibility = 'visible';
      appearance.backdropColor = 'transparent';
      appearance.backdropArea = 'node';
      appearance.backdropShadowBlur = 0;
      appearance.backdropPadding = MARKER_RING_OFFSET;
    }
  }
  return appearance;
}

/** Whether the focus view, or else the search highlight, keeps the node. */
function inActiveSet(id: string, state: GraphAppearanceState): boolean {
  if (state.focus) return state.focus.has(id);
  return state.highlighted?.has(id) ?? true;
}

/**
 * The focus view dims an edge when either end is outside it. The search
 * highlight dims an edge only when both ends are outside.
 */
export function edgeAppearance(
  source: string,
  target: string,
  base: { readonly color: string },
  state: GraphAppearanceState,
): { color: string } {
  const sourceIn = inActiveSet(source, state);
  const targetIn = inActiveSet(target, state);
  const dimmed = state.focus ? !sourceIn || !targetIn : !sourceIn && !targetIn;
  return { color: dimmed ? DIMMED_EDGE_COLOR : base.color };
}

export function sameIds(
  a: ReadonlySet<string> | null,
  b: ReadonlySet<string> | null,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

export function sameDistances(
  a: ReadonlyMap<string, number> | null,
  b: ReadonlyMap<string, number> | null,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const [id, distance] of a) if (b.get(id) !== distance) return false;
  return true;
}
