import Graph from 'graphology';
import louvain from 'graphology-communities-louvain';
import { capGroups, compareGroups } from './group-by-field';
import {
  OTHER_GROUP_ID,
  type GroupAssignment,
  type GroupEdge,
  type GroupNode,
  type NodeGroup,
} from './group.types';
import { nameTopics } from './topic-names';

/**
 * Share of each link kind in the community search. A semantic link counts with its cosine
 * similarity. Subject and session links are weaker evidence of one topic: many memories can
 * share a session without sharing a subject matter.
 */
export const TOPIC_EDGE_WEIGHT = { subject: 0.5, session: 0.25 } as const;
/** Communities with fewer members than this go to "Other topics". */
export const MIN_TOPIC_SIZE = 3;
export const TOPIC_SEED = 0x2645;
export const TOPIC_OTHER_LABEL = 'Other topics';

/** Small seeded generator (mulberry32). The same seed gives the same sequence everywhere. */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function edgeWeight(edge: GroupEdge): number {
  if (edge.kind === 'semantic') return Math.max(0, edge.weight);
  return TOPIC_EDGE_WEIGHT[edge.kind];
}

/**
 * Finds topics among the loaded memories with the Louvain method.
 *
 * Deterministic: nodes and edges are added in sorted order and the generator is seeded, so the
 * same loaded memories always give the same groups and names. Memories without a link, and
 * communities of fewer than `MIN_TOPIC_SIZE`, form one "Other topics" group.
 */
export function groupNodesByTopic(
  nodes: readonly GroupNode[],
  edges: readonly GroupEdge[],
  seed: number = TOPIC_SEED,
): GroupAssignment {
  const ordered = [...nodes].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const byId = new Map(ordered.map((node) => [node.id, node] as const));

  // One undirected edge per pair: weights of different link kinds add up.
  const pairWeight = new Map<string, number>();
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    const [a, b] =
      edge.source < edge.target
        ? [edge.source, edge.target]
        : [edge.target, edge.source];
    const key = `${a}\u0000${b}`;
    pairWeight.set(key, (pairWeight.get(key) ?? 0) + edgeWeight(edge));
  }

  const graph = new Graph({ type: 'undirected', multi: false });
  for (const node of ordered) graph.addNode(node.id);
  for (const key of [...pairWeight.keys()].sort()) {
    const weight = pairWeight.get(key) ?? 0;
    if (weight <= 0) continue;
    const [a, b] = key.split('\u0000');
    graph.addEdge(a, b, { weight });
  }

  const communityOf: Record<string, number> =
    graph.size > 0
      ? louvain(graph, {
          getEdgeWeight: 'weight',
          randomWalk: false,
          rng: createSeededRandom(seed),
        })
      : {};

  const buckets = new Map<number, string[]>();
  const unlinked: string[] = [];
  for (const node of ordered) {
    const community = communityOf[node.id];
    if (community === undefined || graph.degree(node.id) === 0) {
      unlinked.push(node.id);
      continue;
    }
    const list = buckets.get(community);
    if (list) list.push(node.id);
    else buckets.set(community, [node.id]);
  }

  const topics: { id: string; ids: string[] }[] = [];
  for (const ids of buckets.values()) {
    if (ids.length >= MIN_TOPIC_SIZE)
      topics.push({ id: `topic:${ids[0]}`, ids });
    else unlinked.push(...ids);
  }

  const provisional: NodeGroup[] = topics.map((topic) => ({
    id: topic.id,
    label: '',
    count: topic.ids.length,
    nodeIds: topic.ids,
    other: false,
  }));
  provisional.sort(compareGroups);

  const members = new Map<string, GroupNode[]>();
  for (const group of provisional) {
    members.set(
      group.id,
      group.nodeIds
        .map((id) => byId.get(id))
        .filter((node): node is GroupNode => node !== undefined),
    );
  }
  const names = nameTopics(members);

  const groups: NodeGroup[] = provisional.map((group) => ({
    ...group,
    label: names.get(group.id) ?? group.id,
  }));
  if (unlinked.length > 0) {
    groups.push({
      id: OTHER_GROUP_ID,
      label: TOPIC_OTHER_LABEL,
      count: unlinked.length,
      nodeIds: [...unlinked].sort(),
      other: true,
    });
  }

  const capped = capGroups(groups, TOPIC_OTHER_LABEL);
  return {
    key: 'topic',
    groups: capped.groups,
    byNode: capped.byNode,
    loaded: ordered.length,
  };
}
