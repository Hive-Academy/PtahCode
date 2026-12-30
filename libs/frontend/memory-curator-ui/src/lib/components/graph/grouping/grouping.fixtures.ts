import type { GroupEdge, GroupNode } from './group.types';

export function makeNode(
  id: string,
  patch: Partial<GroupNode> = {},
): GroupNode {
  return {
    id,
    subject: null,
    preview: '',
    kind: 'fact',
    sessionId: null,
    workspaceRoot: null,
    createdAt: Date.UTC(2026, 0, 15),
    ...patch,
  } as GroupNode;
}

export function makeEdge(
  a: string,
  b: string,
  kind: GroupEdge['kind'] = 'semantic',
  weight = 0.9,
): GroupEdge {
  const [source, target] = a < b ? [a, b] : [b, a];
  return { source, target, kind, weight };
}

/** Links every pair of `ids` with a semantic edge. */
export function clique(ids: readonly string[], weight = 0.9): GroupEdge[] {
  const edges: GroupEdge[] = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1)
      edges.push(makeEdge(ids[i], ids[j], 'semantic', weight));
  }
  return edges;
}

/** Same list, reversed: a different input order for determinism tests. */
export function reversed<T>(items: readonly T[]): T[] {
  return [...items].reverse();
}
