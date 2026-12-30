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

/**
 * True when both inputs give the same topics: the same memories with the same text (the topic
 * names come from it) and the same links. Other fields, for example `pinned`, do not count.
 */
export function sameTopicInput(a: TopicInput, b: TopicInput): boolean {
  return (
    (a.nodes === b.nodes ||
      (a.nodes.length === b.nodes.length &&
        a.nodes.every((node, index) => {
          const other = b.nodes[index];
          return (
            node.id === other.id &&
            node.subject === other.subject &&
            node.preview === other.preview
          );
        }))) &&
    (a.edges === b.edges ||
      (a.edges.length === b.edges.length &&
        a.edges.every((edge, index) => {
          const other = b.edges[index];
          return (
            edge.source === other.source &&
            edge.target === other.target &&
            edge.kind === other.kind &&
            edge.weight === other.weight
          );
        })))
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
