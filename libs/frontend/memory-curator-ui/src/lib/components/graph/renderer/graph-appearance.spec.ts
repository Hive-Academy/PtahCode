import {
  DIMMED_EDGE_COLOR,
  DIMMED_NODE_COLOR,
  LABEL_BOX_COLOR,
  LABEL_TEXT_COLOR,
  MARKER_RING_COLOR,
  SELECTED_RING_COLOR,
  SELECTED_NODE_SCALE,
  edgeAppearance,
  nodeAppearance,
  sameDistances,
  sameIds,
  type GraphAppearanceState,
} from './graph-appearance';

const base = { label: 'Alpha', size: 8, color: '#1f55c4' };
const state = (
  patch: Partial<GraphAppearanceState> = {},
): GraphAppearanceState => ({
  selected: new Set<string>(),
  focus: null,
  highlighted: null,
  markers: null,
  labelsVisible: false,
  ...patch,
});

describe('nodeAppearance', () => {
  it('gives a plain node no label so it stays out of the label grid', () => {
    expect(nodeAppearance('a', base, state(), false)).toEqual({
      color: '#1f55c4',
      size: 8,
      label: null,
      labelVisibility: 'auto',
    });
  });

  it('always labels the selected node and marks it with size, a ringed backdrop and the top layer', () => {
    const result = nodeAppearance(
      'a',
      base,
      state({ selected: new Set(['a']), highlighted: new Set(['zzz']) }),
      false,
    );
    expect(result).toEqual({
      color: '#1f55c4', // a selected node is never dimmed
      size: 8 * SELECTED_NODE_SCALE,
      label: 'Alpha',
      labelVisibility: 'visible',
      backdropVisibility: 'visible',
      backdropColor: LABEL_BOX_COLOR,
      labelColor: LABEL_TEXT_COLOR,
      backdropBorderColor: '#56616d',
      backdropBorderWidth: 2,
      depth: 'topNodes',
      labelDepth: 'topNodes',
    });
  });

  it.each([
    ['selected', true, false],
    ['hovered', false, true],
  ])(
    'draws the %s label text in the same layer as its box, so the box cannot cover it',
    (_name, isSelected, hovered) => {
      const result = nodeAppearance(
        'a',
        base,
        state({ selected: new Set(isSelected ? ['a'] : []) }),
        hovered,
      );
      // Sigma filters backdrops by `depth` and label text by `labelDepth`.
      expect(result.labelDepth).toBe(result.depth);
      expect(result.depth).toBe('topNodes');
    },
  );

  it('gives the label box and its text colors with at least 4.5:1 contrast', () => {
    const luminance = (hex: string): number => {
      const channel = (offset: number): number => {
        const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
    };
    const [light, dark] = [
      luminance(LABEL_BOX_COLOR),
      luminance(LABEL_TEXT_COLOR),
    ].sort((x, y) => y - x);
    expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(4.5);
    const hovered = nodeAppearance('a', base, state(), true);
    expect(hovered.backdropColor).toBe(LABEL_BOX_COLOR);
    expect(hovered.labelColor).toBe(LABEL_TEXT_COLOR);
  });

  it('always labels the hovered node', () => {
    expect(nodeAppearance('a', base, state(), true)).toMatchObject({
      label: 'Alpha',
      labelVisibility: 'visible',
      backdropVisibility: 'visible',
      size: 8,
    });
  });

  it('shows every label with "Show labels" and lets Sigma cull them', () => {
    expect(
      nodeAppearance('a', base, state({ labelsVisible: true }), false),
    ).toMatchObject({ label: 'Alpha', labelVisibility: 'auto' });
  });

  it('dims a node outside the search highlight', () => {
    expect(
      nodeAppearance('a', base, state({ highlighted: new Set(['b']) }), false)
        .color,
    ).toBe(DIMMED_NODE_COLOR);
  });
});

describe('precedence: selection, focus, search highlight, markers', () => {
  const only = (id: string) => new Set([id]);

  it('never dims the selected node, even outside focus and highlight', () => {
    const s = state({
      selected: only('a'),
      focus: new Map([['b', 0]]),
      highlighted: only('b'),
    });
    expect(nodeAppearance('a', base, s, false).color).toBe(base.color);
  });

  it('lets the focus decide while a search highlight is set', () => {
    const s = state({
      focus: new Map([
        ['a', 0],
        ['b', 2],
      ]),
      highlighted: only('c'),
    });
    expect(nodeAppearance('b', base, s, false).color).toBe(base.color);
    expect(nodeAppearance('c', base, s, false)).toMatchObject({
      color: DIMMED_NODE_COLOR,
      size: base.size,
    });
  });

  it('rings a marked node with a mark that differs from the selection ring', () => {
    const marked = nodeAppearance(
      'a',
      base,
      state({ markers: only('a') }),
      false,
    );
    expect(marked).toMatchObject({
      color: base.color,
      label: null,
      backdropVisibility: 'visible',
      backdropColor: 'transparent',
      backdropArea: 'node',
      backdropShadowBlur: 0,
      backdropBorderColor: MARKER_RING_COLOR,
    });
    expect(marked.depth).toBeUndefined();
    expect(MARKER_RING_COLOR).not.toBe(SELECTED_RING_COLOR);
  });

  it('gives the selection ring and the dimming precedence over a marker', () => {
    const markers = only('a');
    expect(
      nodeAppearance('a', base, state({ markers, selected: only('a') }), false)
        .backdropBorderColor,
    ).toBe(SELECTED_RING_COLOR);
    for (const patch of [
      { focus: new Map([['b', 0]]) },
      { highlighted: only('b') },
    ])
      expect(
        nodeAppearance('a', base, state({ markers, ...patch }), false)
          .backdropVisibility,
      ).toBeUndefined();
  });

  it('keeps the label box of a hovered marked node', () => {
    expect(
      nodeAppearance('a', base, state({ markers: only('a') }), true),
    ).toMatchObject({
      backdropColor: LABEL_BOX_COLOR,
      backdropBorderColor: MARKER_RING_COLOR,
    });
  });
});

describe('bubble appearance', () => {
  it('shows the name in a box when labels are off', () => {
    expect(nodeAppearance('a', base, state(), false, true)).toMatchObject({
      label: 'Alpha',
      labelVisibility: 'visible',
      backdropArea: 'label',
      backdropColor: LABEL_BOX_COLOR,
      labelColor: LABEL_TEXT_COLOR,
    });
  });
});

describe('edgeAppearance', () => {
  it('dims an edge when one end is focused out, whatever the highlight says', () => {
    const s = state({
      focus: new Map([
        ['a', 0],
        ['b', 1],
      ]),
      highlighted: new Set(['c']),
    });
    expect(edgeAppearance('a', 'b', { color: '#fff' }, s).color).toBe('#fff');
    expect(edgeAppearance('a', 'c', { color: '#fff' }, s).color).toBe(
      DIMMED_EDGE_COLOR,
    );
  });

  it('dims an edge when neither end is highlighted', () => {
    const s = state({ highlighted: new Set(['c']) });
    expect(edgeAppearance('a', 'b', { color: '#fff' }, s).color).toBe(
      DIMMED_EDGE_COLOR,
    );
    expect(edgeAppearance('a', 'c', { color: '#fff' }, s).color).toBe('#fff');
    expect(edgeAppearance('a', 'b', { color: '#fff' }, state()).color).toBe(
      '#fff',
    );
  });
});

describe('sameIds', () => {
  it('compares id sets by content', () => {
    expect(sameIds(null, null)).toBe(true);
    expect(sameIds(new Set(['a']), null)).toBe(false);
    expect(sameIds(new Set(['a', 'b']), new Set(['b', 'a']))).toBe(true);
    expect(sameIds(new Set(['a']), new Set(['b']))).toBe(false);
  });
});

describe('sameDistances', () => {
  it('compares focus maps by content', () => {
    const a = new Map([['a', 0]]);
    expect(sameDistances(null, null)).toBe(true);
    expect(sameDistances(a, null)).toBe(false);
    expect(sameDistances(a, new Map([['a', 0]]))).toBe(true);
    expect(sameDistances(a, new Map([['a', 1]]))).toBe(false);
  });
});
