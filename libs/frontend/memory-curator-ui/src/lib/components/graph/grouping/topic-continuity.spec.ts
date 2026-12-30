import { clique, makeEdge, makeNode, reversed } from './grouping.fixtures';
import { sameTopicInput, type TopicInput } from './topic-continuity';

describe('sameTopicInput', () => {
  const input: TopicInput = {
    nodes: ['a', 'b', 'c'].map((id) => makeNode(id, { subject: `s-${id}` })),
    edges: clique(['a', 'b', 'c']),
  };

  it('is true for the same memories and links in another order', () => {
    expect(
      sameTopicInput(input, {
        nodes: reversed(input.nodes),
        edges: reversed(input.edges),
      }),
    ).toBe(true);
  });

  it('ignores the direction of a link', () => {
    const edges = input.edges.map((edge) => ({
      ...edge,
      source: edge.target,
      target: edge.source,
    }));
    expect(sameTopicInput(input, { ...input, edges })).toBe(true);
  });

  it.each<[string, Partial<TopicInput>]>([
    ['another memory', { nodes: [...input.nodes.slice(1), makeNode('d')] }],
    ['a memory less', { nodes: input.nodes.slice(1) }],
    [
      'another text',
      { nodes: [makeNode('a', { subject: 'new' }), ...input.nodes.slice(1)] },
    ],
    [
      'two texts swapped',
      {
        nodes: [
          makeNode('a', { subject: 's-b' }),
          makeNode('b', { subject: 's-a' }),
          input.nodes[2],
        ],
      },
    ],
    [
      'another weight',
      { edges: [makeEdge('a', 'b', 'semantic', 0.4), ...input.edges.slice(1)] },
    ],
    [
      'another link kind',
      { edges: [makeEdge('a', 'b', 'subject'), ...input.edges.slice(1)] },
    ],
    [
      'a link twice in place of another',
      { edges: [input.edges[0], input.edges[0], input.edges[2]] },
    ],
  ])('is false for %s', (_name, patch) => {
    expect(sameTopicInput(input, { ...input, ...patch })).toBe(false);
  });
});
