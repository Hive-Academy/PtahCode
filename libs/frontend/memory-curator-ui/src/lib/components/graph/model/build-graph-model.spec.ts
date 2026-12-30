import type {
  MemoryGraphNodeWire,
  MemoryGraphEdgeWire,
} from '@ptah-extension/shared';
import { DEFAULT_GRAPH_VIEW } from '../../../services/memory-graph-state.service';
import { groupNodesByField } from '../grouping/group-by-field';
import { buildGraphModel } from './build-graph-model';
import type { GraphPalette } from './graph.types';
const palette: GraphPalette = {
  kind: { fact: 'red', event: 'blue', entity: 'green', preference: 'yellow' },
  tier: { core: 'gold', recall: 'gray', archival: 'black' },
  session: [],
  cluster: [],
  fallback: 'white',
};
const nodes = [
  {
    id: 'b',
    kind: 'fact',
    tier: 'core',
    salience: 0.5,
    hits: 1,
    subject: 'B',
    pinned: false,
  },
  {
    id: 'a',
    kind: 'fact',
    tier: 'core',
    salience: 0.5,
    hits: 1,
    subject: 'A',
    pinned: false,
  },
] as MemoryGraphNodeWire[];
const edges = [
  { source: 'a', target: 'b', kind: 'subject', weight: 1 },
  { source: 'a', target: 'missing', kind: 'semantic', weight: 0.8 },
] as MemoryGraphEdgeWire[];
it.each([
  ['normal', nodes, edges, ['a', 'b'], 1],
  ['reverse', [...nodes].reverse(), [...edges].reverse(), ['a', 'b'], 1],
] as const)(
  '%s stable model',
  (_name, inputNodes, inputEdges, expectedIds, edgeCount) => {
    const model = buildGraphModel(
      inputNodes,
      inputEdges,
      DEFAULT_GRAPH_VIEW,
      palette,
    );
    expect(model.nodes.map((node) => node.id)).toEqual(expectedIds);
    expect(model.edges).toHaveLength(edgeCount);
    expect(model.clusters).toEqual(['']);
  },
);

it('has no groups and the layout key none without a grouping', () => {
  const model = buildGraphModel(nodes, edges, DEFAULT_GRAPH_VIEW, palette);
  expect(model.groups).toEqual([]);
  expect(model.layoutKey).toBe('none');
  expect(model.nodes.every((node) => node.cluster === '')).toBe(true);
  expect(model.nodes.every((node) => node.seed === undefined)).toBe(true);
});

describe('with a grouping', () => {
  const groupPalette: GraphPalette = {
    ...palette,
    cluster: ['#000', '#111', '#222', '#333', '#444', '#555', '#666', '#777'],
  };
  const grouped = [
    {
      id: '1',
      kind: 'fact',
      tier: 'core',
      salience: 0.5,
      hits: 1,
      subject: 'Alpha',
      sessionId: 's1',
      pinned: false,
    },
    {
      id: '2',
      kind: 'event',
      tier: 'core',
      salience: 0.5,
      hits: 1,
      subject: 'Beta',
      sessionId: 's1',
      pinned: false,
    },
    {
      id: '3',
      kind: 'fact',
      tier: 'core',
      salience: 0.5,
      hits: 1,
      subject: 'Gamma',
      sessionId: null,
      pinned: false,
    },
  ] as MemoryGraphNodeWire[];
  const links = [
    { source: '1', target: '2', kind: 'subject', weight: 1 },
    { source: '2', target: '3', kind: 'session', weight: 1 },
  ] as MemoryGraphEdgeWire[];

  it('names the group of each node, colors by group on request, seeds the layout and lists the groups', () => {
    const assignment = groupNodesByField(grouped, 'session');
    const model = buildGraphModel(
      grouped,
      links,
      { ...DEFAULT_GRAPH_VIEW, colorBy: 'cluster' },
      groupPalette,
      { assignment, collapse: false, openGroupId: null },
    );
    expect(model.nodes.map((node) => node.cluster)).toEqual([
      'Session s1',
      'Session s1',
      'No session',
    ]);
    expect(model.nodes[0].color).toBe(model.nodes[1].color);
    expect(model.nodes[0].color).not.toBe(model.nodes[2].color);
    expect(model.nodes.every((node) => node.seed !== undefined)).toBe(true);
    expect(model.groups.map((group) => [group.label, group.count])).toEqual([
      ['Session s1', 2],
      ['No session', 1],
    ]);
    expect(model.groups[0].color).toBe(model.nodes[0].color);
    expect(model.layoutKey).toContain('session|nodes');
  });

  it('keeps kind colors when the color is not by group', () => {
    const assignment = groupNodesByField(grouped, 'session');
    const model = buildGraphModel(
      grouped,
      links,
      DEFAULT_GRAPH_VIEW,
      groupPalette,
      {
        assignment,
        collapse: false,
        openGroupId: null,
      },
    );
    expect(model.nodes[0].color).toBe('red');
    expect(model.nodes[1].color).toBe('blue');
  });

  it('collapses to one bubble per group and counts the links between them', () => {
    const assignment = groupNodesByField(grouped, 'session');
    const model = buildGraphModel(
      grouped,
      links,
      DEFAULT_GRAPH_VIEW,
      groupPalette,
      {
        assignment,
        collapse: true,
        openGroupId: null,
      },
    );
    expect(model.nodes).toHaveLength(2);
    expect(model.nodes.every((node) => node.bubble !== undefined)).toBe(true);
    expect(model.nodes.map((node) => node.bubble?.count).sort()).toEqual([
      1, 2,
    ]);
    expect(model.edges).toHaveLength(1);
    expect(model.edges[0].count).toBe(1);
    expect(model.groups).toEqual([]);
    expect(model.layoutKey).toContain('bubbles');
  });

  it('shows the memories of the open group beside the other bubbles', () => {
    const assignment = groupNodesByField(grouped, 'session');
    const openId = assignment.groups[0].id;
    const model = buildGraphModel(
      grouped,
      links,
      DEFAULT_GRAPH_VIEW,
      groupPalette,
      {
        assignment,
        collapse: true,
        openGroupId: openId,
      },
    );
    expect(model.nodes.filter((node) => node.bubble).length).toBe(1);
    expect(
      model.nodes.filter((node) => !node.bubble).map((node) => node.id),
    ).toEqual(['1', '2']);
    expect(model.layoutKey).not.toBe(
      buildGraphModel(grouped, links, DEFAULT_GRAPH_VIEW, groupPalette, {
        assignment,
        collapse: true,
        openGroupId: null,
      }).layoutKey,
    );
  });

  it('draws the links inside the open group as without a grouping and counts the links to bubbles', () => {
    const theme: GraphPalette = {
      ...groupPalette,
      edges: {
        semantic: '#a00',
        subject: '#0a0',
        session: '#00a',
        mixed: '#aaa',
      },
    };
    const inside = [
      { source: '1', target: '2', kind: 'semantic', weight: 0.8 },
      { source: '1', target: '2', kind: 'session', weight: 1 },
      { source: '1', target: '2', kind: 'subject', weight: 1 },
    ] as MemoryGraphEdgeWire[];
    const toBubble = [
      { source: '1', target: '3', kind: 'subject', weight: 1 },
      { source: '1', target: '3', kind: 'session', weight: 1 },
    ] as MemoryGraphEdgeWire[];
    const assignment = groupNodesByField(grouped, 'session');
    const model = buildGraphModel(
      grouped,
      [...toBubble, ...inside],
      DEFAULT_GRAPH_VIEW,
      theme,
      {
        assignment,
        collapse: true,
        openGroupId: assignment.byNode.get('1') ?? null,
      },
    );
    const ungrouped = buildGraphModel(
      grouped,
      inside,
      DEFAULT_GRAPH_VIEW,
      theme,
    );
    expect(ungrouped.edges.map((edge) => edge.kind)).toEqual([
      'semantic',
      'session',
      'subject',
    ]);
    expect(model.edges.filter((edge) => edge.count === undefined)).toEqual(
      ungrouped.edges,
    );
    expect(
      model.edges
        .filter((edge) => edge.count !== undefined)
        .map((edge) => edge.count),
    ).toEqual([2]);
  });

  it.each([
    ['session', ['session', 'session'], '#00a', 'dotted'],
    ['semantic', ['semantic', 'semantic'], '#a00', 'solid'],
    ['subject', ['subject'], '#0a0', 'dashed'],
    ['mixed', ['semantic', 'session', 'semantic'], '#aaa', 'dashed'],
  ] as const)(
    'draws a link between bubbles as %s when it stands for %j',
    (kind, kinds, color, dash) => {
      const theme: GraphPalette = {
        ...groupPalette,
        edges: {
          semantic: '#a00',
          subject: '#0a0',
          session: '#00a',
          mixed: '#aaa',
        },
      };
      const between = kinds.map((edgeKind, index) => ({
        source: index % 2 ? '2' : '1',
        target: '3',
        kind: edgeKind,
        weight: 1,
      }));
      const { edges } = buildGraphModel(
        grouped,
        between,
        DEFAULT_GRAPH_VIEW,
        theme,
        {
          assignment: groupNodesByField(grouped, 'session'),
          collapse: true,
          openGroupId: null,
        },
      );
      expect(edges).toHaveLength(1);
      expect(edges[0]).toMatchObject({
        kind,
        color,
        dash,
        count: kinds.length,
      });
    },
  );

  it.each([false, true])(
    'keeps the layout key when only the group counts change (collapse: %s)',
    (collapse) => {
      const keyOf = (input: MemoryGraphNodeWire[]) =>
        buildGraphModel(input, links, DEFAULT_GRAPH_VIEW, groupPalette, {
          assignment: groupNodesByField(input, 'session'),
          collapse,
          openGroupId: null,
        }).layoutKey;
      const extra = { ...grouped[0], id: '4' };
      const otherGroup = { ...grouped[0], id: '5', sessionId: 's2' };
      expect(keyOf([...grouped, extra])).toBe(keyOf(grouped));
      expect(keyOf([...grouped, otherGroup])).not.toBe(keyOf(grouped));
    },
  );
});
