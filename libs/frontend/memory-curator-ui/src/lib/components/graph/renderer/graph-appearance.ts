/**
 * Per-node and per-edge appearance that Sigma applies at render time through
 * its `nodeReducer` / `edgeReducer` options. Graph attributes keep only the
 * base values (label, size, color); selection, hover, search highlight and
 * the "Show labels" toggle are applied here, so a change of one of them does
 * not rewrite the attributes of every node.
 */

/** Size factor of a selected node (the visual spec asks for 1.35x). */
export const SELECTED_NODE_SCALE = 1.35;
export const DIMMED_NODE_COLOR = '#56616d';
export const DIMMED_EDGE_COLOR = 'rgba(86, 97, 109, 0.12)';
/** Ring drawn around the backdrop of a selected node: a mark that is not a color. */
export const SELECTED_RING_COLOR = '#56616d';
export const SELECTED_RING_WIDTH = 2;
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
  readonly highlighted: ReadonlySet<string> | null;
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
  labelColor?: string;
  depth?: string;
  labelDepth?: string;
}

export function nodeAppearance(
  id: string,
  base: NodeAppearanceBase,
  state: GraphAppearanceState,
  hovered: boolean,
): NodeAppearance {
  const selected = state.selected.has(id);
  const dimmed =
    state.highlighted !== null && !state.highlighted.has(id) && !selected;
  const forced = selected || hovered;
  const appearance: NodeAppearance = {
    color: dimmed ? DIMMED_NODE_COLOR : base.color,
    size: selected ? base.size * SELECTED_NODE_SCALE : base.size,
    // A node without a label stays out of Sigma's label grid, so it cannot
    // take the grid cell of the selected or hovered node.
    label: state.labelsVisible || forced ? base.label : null,
    // "visible" bypasses the label grid and the rendered-size threshold.
    labelVisibility: forced ? 'visible' : 'auto',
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
  }
  if (selected) {
    appearance.backdropBorderColor = SELECTED_RING_COLOR;
    appearance.backdropBorderWidth = SELECTED_RING_WIDTH;
  }
  return appearance;
}

export function edgeAppearance(
  source: string,
  target: string,
  base: { readonly color: string },
  state: GraphAppearanceState,
): { color: string } {
  const dimmed =
    state.highlighted !== null &&
    !state.highlighted.has(source) &&
    !state.highlighted.has(target);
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
