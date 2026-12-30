import type {
  MemoryGraphEdgeWire,
  MemoryGraphNodeWire,
} from '@ptah-extension/shared';

/** The node fields that grouping reads. The wire node satisfies this shape. */
export type GroupNode = Pick<
  MemoryGraphNodeWire,
  | 'id'
  | 'subject'
  | 'preview'
  | 'kind'
  | 'sessionId'
  | 'workspaceRoot'
  | 'createdAt'
>;

/** The edge fields that grouping reads. The wire edge satisfies this shape. */
export type GroupEdge = Pick<
  MemoryGraphEdgeWire,
  'source' | 'target' | 'kind' | 'weight'
>;

/** Kind of a drawn link. `mixed`: a link to a bubble that stands for links of several kinds. */
export type RenderEdgeKind = GroupEdge['kind'] | 'mixed';

export type GroupKey =
  'topic' | 'subject' | 'kind' | 'session' | 'time' | 'workspace';

/** One group of loaded memories. `other` marks the merged remainder. */
export interface NodeGroup {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  /** Sorted by id. */
  readonly nodeIds: readonly string[];
  readonly other: boolean;
}

export interface GroupAssignment {
  readonly key: GroupKey;
  /** Ordered by count (largest first), "Other" last. At most `MAX_GROUPS` entries. */
  readonly groups: readonly NodeGroup[];
  /** Node id to group id. Every loaded node has an entry. */
  readonly byNode: ReadonlyMap<string, string>;
  /** Number of nodes that were grouped, i.e. the loaded memories. */
  readonly loaded: number;
}

/** The theme has eight group colors (`--graph-group-0..7`); "Other" takes the last one. */
export const MAX_GROUPS = 8;
export const OTHER_GROUP_ID = 'other';
