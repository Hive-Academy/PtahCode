/**
 * Deterministic, invented graph for `memory-groups.shot.ts`: 60 memories of
 * six topics, with semantic, subject and session links. Nothing here comes
 * from a real memory database.
 *
 * The links are dense inside a topic and rare between topics, so Louvain finds
 * the topics. The last three memories have no link (marker "No links"), and
 * three pairs have a similarity of 0.97 (marker "Near duplicate"). The first
 * memory of each topic is a hub, so a focus of 1 step and of 2 steps differ.
 */
import type {
  MemoryGraphEdgeWire,
  MemoryGraphNodeWire,
  MemoryGraphResult,
  MemoryKindWire,
} from '@ptah-extension/shared';
import {
  MEMORY_NOW,
  MEMORY_WORKSPACE,
  seededRandom,
} from './memory-page.fixtures';

const DAY = 86_400_000;
const ISOLATED_COUNT = 3;

/** Topics are not equally large, so hulls and bubbles have different sizes. */
const TOPICS: readonly {
  readonly size: number;
  readonly subjects: readonly string[];
  readonly words: string;
}[] = [
  {
    size: 14,
    subjects: ['annual plans', 'refund flow'],
    words: 'billing invoice',
  },
  { size: 12, subjects: ['session tokens'], words: 'login auth' },
  { size: 10, subjects: ['ranking rules', 'synonyms'], words: 'search query' },
  { size: 9, subjects: ['release notes'], words: 'version changelog' },
  { size: 7, subjects: ['color tokens'], words: 'theme design' },
  { size: 5, subjects: ['alert routing'], words: 'dashboard metrics' },
];
const KINDS: readonly MemoryKindWire[] = [
  'fact',
  'preference',
  'event',
  'entity',
];
const SENTENCES: readonly ((subject: string, words: string) => string)[] = [
  (s, w) => `The ${s} code sits next to the ${w} module and has its own tests.`,
  (s, w) => `The team checks ${s} before each ${w} change goes out.`,
  (s, w) => `Decision: keep ${s} behind a flag until the ${w} numbers settle.`,
  (s, w) => `A fix for ${s} closed the last ${w} problem on staging.`,
];

export function makeGroupedGraph(seed = 2645): MemoryGraphResult {
  const random = seededRandom(seed);
  const nodes: MemoryGraphNodeWire[] = [];
  const edges = new Map<string, MemoryGraphEdgeWire>();
  const addNode = (
    subject: string | null,
    preview: string,
    session: string | null,
  ): string => {
    const index = nodes.length;
    const createdAt = MEMORY_NOW - Math.floor(random() * 100 * DAY);
    const id = `mem-${String(index).padStart(5, '0')}`;
    nodes.push({
      id,
      subject,
      preview,
      tier: index < 2 ? 'core' : 'recall',
      kind: KINDS[Math.floor(random() * KINDS.length)],
      salience: Math.round((0.2 + random() * 0.8) * 100) / 100,
      hits: Math.floor(random() * 20),
      pinned: index < 2,
      sessionId: session,
      workspaceRoot: MEMORY_WORKSPACE,
      createdAt,
      lastUsedAt: createdAt + Math.floor(random() * 5 * DAY),
    });
    return id;
  };
  const link = (
    a: string,
    b: string,
    kind: MemoryGraphEdgeWire['kind'],
    weight: number,
  ): void => {
    const [source, target] = a < b ? [a, b] : [b, a];
    const key = `${kind}:${source}:${target}`;
    if (a !== b && !edges.has(key))
      edges.set(key, { source, target, kind, weight });
  };
  // Above 0.75, the default "Minimum similarity", so every link is drawn.
  const similarity = (): number =>
    Math.round((0.78 + random() * 0.14) * 1000) / 1000;

  const hubs: string[] = [];
  TOPICS.forEach((topic, topicIndex) => {
    const members: string[] = [];
    for (let i = 0; i < topic.size; i++) {
      const subject = topic.subjects[i % topic.subjects.length];
      const id = addNode(
        subject,
        SENTENCES[i % SENTENCES.length](subject, topic.words),
        `sess-demo-${topicIndex}-${i % 3}`,
      );
      // The first half links to the hub, the others to a random non-hub.
      if (i > 0) {
        const near = i <= topic.size / 2;
        const target = near
          ? members[0]
          : members[1 + Math.floor(random() * (members.length - 1))];
        link(id, target, 'semantic', similarity());
      }
      if (i > 2 && i % 2 === 0)
        link(id, members[i - topic.subjects.length], 'subject', 1);
      if (i > 3 && i % 3 === 0) link(id, members[i - 3], 'session', 1);
      members.push(id);
    }
    if (topicIndex < 3) link(members[1], members[2], 'semantic', 0.97);
    hubs.push(members[1]);
  });
  // One weak bridge from each topic to the next.
  for (let i = 1; i < hubs.length; i++)
    link(hubs[i - 1], hubs[i], 'semantic', 0.76);
  // Between bubbles: one link that is only same-session, and one that is mixed.
  link(hubs[0], hubs[3], 'session', 1);
  link(hubs[0], hubs[1], 'session', 1);

  for (let i = 0; i < ISOLATED_COUNT; i++)
    addNode(
      'loose ideas',
      `A single idea without a link, number ${i + 1}.`,
      null,
    );

  return {
    nodes,
    edges: [...edges.values()],
    totalMatching: nodes.length,
    capped: false,
    semanticAvailable: true,
    edgeCap: 6 * nodes.length,
  };
}
