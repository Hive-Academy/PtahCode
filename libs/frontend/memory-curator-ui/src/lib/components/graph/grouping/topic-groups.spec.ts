import {
  OTHER_GROUP_ID,
  type GroupAssignment,
  type GroupEdge,
  type GroupNode,
} from './group.types';
import { clique, makeEdge, makeNode, reversed } from './grouping.fixtures';
import {
  createSeededRandom,
  groupNodesByTopic,
  MIN_TOPIC_SIZE,
} from './topic-groups';

const BILLING = ['b1', 'b2', 'b3', 'b4', 'b5'];
const DEPLOY = ['d1', 'd2', 'd3', 'd4'];
const LONER = ['z1'];

function fixture() {
  const nodes = [
    ...BILLING.map((id) =>
      makeNode(id, {
        subject: 'Invoices',
        preview: 'invoice export and billing totals',
      }),
    ),
    ...DEPLOY.map((id) =>
      makeNode(id, {
        subject: 'Release',
        preview: 'deploy pipeline and rollback steps',
      }),
    ),
    ...LONER.map((id) => makeNode(id, { preview: 'unrelated note' })),
  ];
  // Two dense groups joined by one weak link; z1 has no link.
  const edges = [
    ...clique(BILLING),
    ...clique(DEPLOY),
    makeEdge('b1', 'd1', 'semantic', 0.76),
  ];
  return { nodes, edges };
}

function partition(assignment: GroupAssignment): string[][] {
  return assignment.groups.map((group) => [...group.nodeIds]);
}

describe('groupNodesByTopic', () => {
  it('finds the two dense groups and puts the unlinked memory in Other topics', () => {
    const { nodes, edges } = fixture();
    const result = groupNodesByTopic(nodes, edges);
    expect(result.key).toBe('topic');
    expect(partition(result)).toEqual([BILLING, DEPLOY, LONER]);
    const other = result.groups[2];
    expect(other).toMatchObject({
      id: OTHER_GROUP_ID,
      label: 'Other topics',
      other: true,
      count: 1,
    });
    expect(result.byNode.get('z1')).toBe(OTHER_GROUP_ID);
    expect(result.loaded).toBe(10);
  });

  it('names the groups from their words and derives ids from the smallest member', () => {
    const { nodes, edges } = fixture();
    const [first, second] = groupNodesByTopic(nodes, edges).groups;
    expect(first.id).toBe('topic:b1');
    expect(second.id).toBe('topic:d1');
    expect(first.label).toMatch(/invoice|billing|export|totals/);
    expect(second.label).toMatch(/release|deploy|pipeline|rollback|steps/);
    expect(first.label).not.toBe(second.label);
  });

  it('gives the same groups for the same input, in any order, without random state', () => {
    const { nodes, edges } = fixture();
    const expected = groupNodesByTopic(nodes, edges);
    const spy = jest.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not be used');
    });
    try {
      for (let run = 0; run < 3; run += 1) {
        const again = groupNodesByTopic(reversed(nodes), reversed(edges));
        expect(again.groups).toEqual(expected.groups);
        expect([...again.byNode]).toEqual([...expected.byNode]);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('sends a community smaller than the minimum to Other topics', () => {
    const nodes = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => makeNode(id));
    const edges = [...clique(['a', 'b', 'c', 'd']), makeEdge('e', 'f')];
    expect(MIN_TOPIC_SIZE).toBe(3);
    const result = groupNodesByTopic(nodes, edges);
    expect(partition(result)).toEqual([
      ['a', 'b', 'c', 'd'],
      ['e', 'f'],
    ]);
    expect(result.groups[1].other).toBe(true);
  });

  it('merges subject and session edges of one pair with the semantic edge', () => {
    const nodes = ['a', 'b', 'c', 'd'].map((id) => makeNode(id));
    const edges = [
      makeEdge('a', 'b', 'semantic', 0.8),
      makeEdge('a', 'b', 'subject', 1),
      makeEdge('a', 'b', 'session', 1),
      makeEdge('a', 'c', 'subject', 1),
      makeEdge('b', 'c', 'subject', 1),
      makeEdge('c', 'd', 'semantic', 0.9),
    ];
    expect(() => groupNodesByTopic(nodes, edges)).not.toThrow();
    expect(groupNodesByTopic(nodes, edges).byNode.size).toBe(4);
  });

  it('ignores edges to unknown memories and self links', () => {
    const nodes = ['a', 'b', 'c'].map((id) => makeNode(id));
    const edges = [
      ...clique(['a', 'b', 'c']),
      makeEdge('a', 'missing'),
      { source: 'a', target: 'a', kind: 'subject' as const, weight: 1 },
    ];
    const result = groupNodesByTopic(nodes, edges);
    expect(partition(result)).toEqual([['a', 'b', 'c']]);
  });

  it('handles no nodes and no edges', () => {
    expect(groupNodesByTopic([], []).groups).toEqual([]);
    const lone = groupNodesByTopic([makeNode('a'), makeNode('b')], []);
    expect(partition(lone)).toEqual([['a', 'b']]);
    expect(lone.groups[0].other).toBe(true);
  });

  it('caps the number of groups and keeps every memory assigned', () => {
    const nodes: GroupNode[] = [];
    const edges: GroupEdge[] = [];
    for (let g = 0; g < 12; g += 1) {
      const ids = Array.from(
        { length: 3 },
        (_, i) => `g${String(g).padStart(2, '0')}m${i}`,
      );
      ids.forEach((id) => nodes.push(makeNode(id)));
      edges.push(...clique(ids));
    }
    const result = groupNodesByTopic(nodes, edges);
    expect(result.groups.length).toBeLessThanOrEqual(8);
    expect(result.groups[result.groups.length - 1].other).toBe(true);
    expect(result.byNode.size).toBe(36);
  });
});

describe('createSeededRandom', () => {
  it('gives the same sequence for the same seed, values in [0, 1)', () => {
    const a = createSeededRandom(7);
    const b = createSeededRandom(7);
    const first = [a(), a(), a()];
    expect(first).toEqual([b(), b(), b()]);
    expect(first.every((value) => value >= 0 && value < 1)).toBe(true);
    expect(createSeededRandom(8)()).not.toBe(first[0]);
  });
});
