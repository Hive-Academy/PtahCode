import type {
  MemoryGraphEdgeKind,
  MemoryGraphNodeWire,
  MemoryKindWire,
  MemoryTierWire,
} from '@ptah-extension/shared';
import type { GroupKey, RenderEdgeKind } from '../grouping/group.types';

export type CreatedPreset = '7d' | '30d' | '91d' | 'all' | 'custom';

export interface MemoryGraphFilters {
  readonly tiers: readonly MemoryTierWire[];
  readonly kinds: readonly MemoryKindWire[];
  readonly pinnedOnly: boolean;
  readonly scope: 'workspace' | 'all';
  readonly sessionId: string | null;
  readonly createdFrom: number | null;
  readonly createdTo: number | null;
  /** The choice that set the created bounds. It has no meaning without bounds. */
  readonly createdPreset?: CreatedPreset;
  readonly edgeKinds: readonly MemoryGraphEdgeKind[];
  readonly minSimilarity: number;
  readonly maxNodes: number;
}

export interface GraphViewOptions {
  readonly colorBy: 'kind' | 'tier' | 'session' | 'cluster';
  readonly sizeBy: 'salience' | 'hits' | 'uniform';
  /** `none` draws no groups. Any other value groups the loaded memories. */
  readonly groupBy: 'none' | GroupKey;
  /** Shows each group as one bubble; one group at a time can be opened. */
  readonly collapse: boolean;
  readonly showLabels: boolean;
  readonly frozen: boolean;
}

export interface GraphPalette {
  readonly kind: Readonly<Record<MemoryKindWire, string>>;
  readonly tier: Readonly<Record<MemoryTierWire, string>>;
  readonly session: readonly string[];
  readonly cluster: readonly string[];
  readonly fallback: string;
  readonly edges?: Readonly<Record<RenderEdgeKind, string>>;
  readonly edgeFloor?: number;
}

export interface RenderNode {
  readonly id: string;
  readonly label: string;
  readonly color: string;
  readonly size: number;
  /** Name of the group of this memory, or an empty string without groups. */
  readonly cluster: string;
  /** Id of the group, or null without groups. */
  readonly groupId?: string | null;
  /**
   * Start position for the layout, used when `GraphModel.layoutKey` changes. Seeds are about one
   * unit apart, closer than the node sizes: only a layout makes a picture of them.
   */
  readonly seed?: { readonly x: number; readonly y: number };
  /** Set on a bubble: the node stands for a whole group. */
  readonly bubble?: {
    readonly groupId: string;
    readonly count: number;
    readonly nodeIds: readonly string[];
  };
  readonly pinned: boolean;
  readonly core: boolean;
  readonly wire: MemoryGraphNodeWire;
}

export interface RenderEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly kind: RenderEdgeKind;
  readonly weight: number;
  readonly dash: 'solid' | 'dashed' | 'dotted';
  readonly opacity: number;
  readonly color?: string;
  /** Set on an edge with a bubble at one end or both: the number of memory links it stands for. */
  readonly count?: number;
}

/** One group, for the hull and the name chip on the canvas. */
export interface RenderGroup {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  /** Color slot 0 to 7 (`--graph-group-N`). */
  readonly slot: number;
  readonly color: string;
  readonly other: boolean;
  readonly nodeIds: readonly string[];
}

export interface GraphModel {
  readonly nodes: readonly RenderNode[];
  readonly edges: readonly RenderEdge[];
  readonly clusters: readonly string[];
  /** Groups to draw as hulls. Empty without groups and in the collapsed view. */
  readonly groups: readonly RenderGroup[];
  /**
   * Changes when the nodes must start from their `seed` again (a new grouping, collapse or
   * open group). Equal keys keep the positions the layout has found. A frozen picture keeps
   * them with any key.
   */
  readonly layoutKey: string;
}
