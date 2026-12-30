import {
  DIMMED_EDGE_COLOR,
  DIMMED_NODE_COLOR,
  LABEL_BOX_COLOR,
  LABEL_TEXT_COLOR,
  SELECTED_NODE_SCALE,
  edgeAppearance,
  nodeAppearance,
  sameIds,
  type GraphAppearanceState,
} from './graph-appearance';

const base = { label: 'Alpha', size: 8, color: '#1f55c4' };
const state = (
  patch: Partial<GraphAppearanceState> = {},
): GraphAppearanceState => ({
  selected: new Set<string>(),
  highlighted: null,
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

describe('edgeAppearance', () => {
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
