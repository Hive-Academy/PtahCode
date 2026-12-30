import type {
  GroupAssignment,
  GroupEdge,
  GroupNode,
  NodeGroup,
} from './group.types';

/** What the topic search reads. */
export interface TopicInput {
  readonly nodes: readonly GroupNode[];
  readonly edges: readonly GroupEdge[];
}

/** Weight per link kind and pair of memories. Topics have no link direction. */
function linkWeights(edges: readonly GroupEdge[]): Map<string, number> {
  const weights = new Map<string, number>();
  for (const { source, target, kind, weight } of edges) {
    const ends = source < target ? [source, target] : [target, source];
    const key = [kind, ...ends].join('\u0000');
    weights.set(key, (weights.get(key) ?? 0) + weight);
  }
  return weights;
}

/**
 * True when both inputs give the same topics: the same memories with the same text (the topic
 * names come from it) and the same links, in any order. Other fields, for example `pinned`, do
 * not count.
 */
export function sameTopicInput(a: TopicInput, b: TopicInput): boolean {
  return sameNodes(a.nodes, b.nodes) && sameLinks(a.edges, b.edges);
}

function sameNodes(a: readonly GroupNode[], b: readonly GroupNode[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((node) => [node.id, node] as const));
  return a.every((node) => {
    const other = byId.get(node.id);
    return (
      other !== undefined &&
      node.subject === other.subject &&
      node.preview === other.preview
    );
  });
}

function sameLinks(a: readonly GroupEdge[], b: readonly GroupEdge[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const left = linkWeights(a);
  const right = linkWeights(b);
  return (
    left.size === right.size &&
    [...left].every(([key, weight]) => right.get(key) === weight)
  );
}

/** The assignment without the memories that are gone, and without the groups that are now empty. */
export function limitAssignment(
  assignment: GroupAssignment,
  nodes: readonly GroupNode[],
): GroupAssignment {
  const present = new Set(nodes.map((node) => node.id));
  const groups: NodeGroup[] = [];
  const byNode = new Map<string, string>();
  for (const group of assignment.groups) {
    const nodeIds = group.nodeIds.filter((id) => present.has(id));
    if (nodeIds.length === 0) continue;
    groups.push({ ...group, nodeIds, count: nodeIds.length });
    for (const id of nodeIds) byNode.set(id, group.id);
  }
  return { ...assignment, groups, byNode, loaded: byNode.size };
}

/**
 * Gives a group of `next` the id it has in `previous` when its members are the same. A topic id
 * comes from the first member, so without this a forgotten first member would give an unchanged
 * topic a new id, which closes it, colors it again and restarts the layout.
 */
export function keepGroupIds(
  next: GroupAssignment,
  previous: GroupAssignment,
): GroupAssignment {
  const membersKey = (group: NodeGroup): string => group.nodeIds.join('\u0000');
  const previousIds = new Map(
    previous.groups
      .filter((group) => !group.other)
      .map((group) => [membersKey(group), group.id] as const),
  );
  const groups = next.groups.map((group) => {
    const id = group.other ? undefined : previousIds.get(membersKey(group));
    return id === undefined ? group : { ...group, id };
  });
  const byNode = new Map<string, string>();
  for (const group of groups)
    for (const id of group.nodeIds) byNode.set(id, group.id);
  return { ...next, groups, byNode };
}
