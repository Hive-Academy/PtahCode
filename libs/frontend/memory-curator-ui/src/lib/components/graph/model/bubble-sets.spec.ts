import type { GroupAssignment } from '../grouping/group.types';
import { withBubbleDistances, withBubbleIds } from './bubble-sets';
import type { GraphModel, RenderNode } from './graph.types';

const node = (id: string, groupId: string, count?: number): RenderNode => ({
  id,
  label: id,
  color: '#fff',
  size: 5,
  cluster: groupId,
  groupId,
  ...(count === undefined ? {} : { bubble: { groupId, count, nodeIds: [] } }),
  pinned: false,
  core: false,
  wire: {
    id,
    subject: id,
    preview: '',
    tier: 'recall',
    kind: 'fact',
    salience: 0,
    hits: 0,
    pinned: false,
    sessionId: null,
    workspaceRoot: null,
    createdAt: 0,
    lastUsedAt: 0,
  },
});
const modelOf = (nodes: RenderNode[]): GraphModel => ({
  nodes,
  edges: [],
  clusters: [],
  groups: [],
  layoutKey: 'topic',
});
const assignment: GroupAssignment = {
  key: 'topic',
  groups: [
    {
      id: 'g1',
      label: 'One',
      count: 3,
      nodeIds: ['a', 'b', 'c'],
      other: false,
    },
    { id: 'g2', label: 'Two', count: 1, nodeIds: ['d'], other: false },
  ],
  byNode: new Map([
    ['a', 'g1'],
    ['b', 'g1'],
    ['c', 'g1'],
    ['d', 'g2'],
  ]),
  loaded: 4,
};
const bubbles = modelOf([
  node('bubble:g1', 'g1', 3),
  node('bubble:g2', 'g2', 1),
]);
const plain = modelOf([node('a', 'g1'), node('d', 'g2')]);

describe('withBubbleIds', () => {
  it('passes null through', () => {
    expect(withBubbleIds(null, bubbles, assignment)).toBeNull();
  });

  it('returns the same set without bubbles or without a grouping', () => {
    const ids = new Set(['a']);
    expect(withBubbleIds(ids, plain, assignment)).toBe(ids);
    expect(withBubbleIds(ids, bubbles, null)).toBe(ids);
  });

  it('adds only the bubbles with a member in the set, and keeps the input unchanged', () => {
    const ids = new Set(['b']);
    expect(withBubbleIds(ids, bubbles, assignment)).toEqual(
      new Set(['b', 'bubble:g1']),
    );
    expect(ids).toEqual(new Set(['b']));
  });

  it('adds no bubble when no member is in the set', () => {
    expect(withBubbleIds(new Set(['x']), bubbles, assignment)).toEqual(
      new Set(['x']),
    );
  });
});

describe('withBubbleDistances', () => {
  it('passes null through', () => {
    expect(withBubbleDistances(null, bubbles, assignment)).toBeNull();
  });

  it('returns the same map without bubbles or without a grouping', () => {
    const distances = new Map([['a', 0]]);
    expect(withBubbleDistances(distances, plain, assignment)).toBe(distances);
    expect(withBubbleDistances(distances, bubbles, null)).toBe(distances);
  });

  it('gives a bubble the smallest distance of its members, and skips a bubble out of reach', () => {
    const distances = new Map([
      ['a', 3],
      ['b', 1],
      ['c', 2],
    ]);
    const result = withBubbleDistances(distances, bubbles, assignment);
    expect(result?.get('bubble:g1')).toBe(1);
    expect(result?.has('bubble:g2')).toBe(false);
    expect(distances.size).toBe(3);
  });

  it('keeps distance zero for the bubble that holds the focused memory', () => {
    const result = withBubbleDistances(
      new Map([
        ['a', 1],
        ['b', 0],
      ]),
      bubbles,
      assignment,
    );
    expect(result?.get('bubble:g1')).toBe(0);
  });
});
