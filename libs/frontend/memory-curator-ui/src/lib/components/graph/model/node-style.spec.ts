import type { MemoryGraphNodeWire } from '@ptah-extension/shared';
import { readGraphPalette } from '../graph-palette';
import type { GraphPalette } from './graph.types';
import {
  clusterKeyOf,
  clusterLabelOf,
  colorOf,
  edgeDash,
  edgeOpacity,
  radiusOf,
  CORE_RADIUS_SCALE,
} from './node-style';

function contrastRatio(fgHex: string, bgHex: string, alpha = 1): number {
  const chan = (hex: string, i: number) =>
    parseInt(hex.slice(1 + i, 3 + i), 16);
  const lum = (hex: string) => {
    const [r, g, b] = [0, 2, 4].map((i) => {
      const c =
        Math.round(chan(hex, i) * alpha + chan(bgHex, i) * (1 - alpha)) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const l1 = lum(fgHex);
  const l2 = lum(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const node = {
  kind: 'fact',
  tier: 'recall',
  salience: 0.5,
  hits: 3,
  sessionId: null,
  subject: null,
} as MemoryGraphNodeWire;
const palette: GraphPalette = {
  kind: { fact: 'red', event: 'blue', entity: 'green', preference: 'yellow' },
  tier: { core: 'gold', recall: 'gray', archival: 'black' },
  session: [],
  cluster: [],
  fallback: 'white',
};
it.each([
  ['kind', 'red'],
  ['tier', 'gray'],
  ['session', 'white'],
  ['cluster', 'white'],
] as const)('color %s', (by, expected) =>
  expect(colorOf(node, by, palette)).toBe(expected),
);
it('derives cluster color from the active clusterBy grouping key', () => {
  const clusterPalette: GraphPalette = {
    ...palette,
    cluster: ['#111111', '#222222', '#333333', '#444444'],
  };
  const n1 = {
    ...node,
    subject: 'Alpha',
    sessionId: 's1',
    kind: 'fact',
  } as MemoryGraphNodeWire;
  const n2 = {
    ...node,
    subject: 'Beta',
    sessionId: 's1',
    kind: 'event',
  } as MemoryGraphNodeWire;
  expect(clusterKeyOf(n1, 'session')).toBe('s1');
  expect(clusterLabelOf(n1, 'session')).toBe('s1');
  expect(colorOf(n1, 'cluster', clusterPalette, 'session')).toBe(
    colorOf(n2, 'cluster', clusterPalette, 'session'),
  );
  expect(clusterLabelOf({ ...node, sessionId: null }, 'session')).toBe(
    'No session',
  );
  expect(colorOf(n1, 'cluster', clusterPalette, 'kind')).not.toBe(
    colorOf(n2, 'cluster', clusterPalette, 'kind'),
  );
});
it.each([
  ['uniform', 6],
  ['salience', 10],
  ['hits', 8],
] as const)('radius %s (non-core)', (by, expected) =>
  expect(radiusOf(node, by)).toBe(expected),
);
it.each([
  ['uniform', 9],
  ['salience', 15],
  ['hits', 12],
] as const)('radius %s (core tier boost)', (by, expected) =>
  expect(radiusOf({ ...node, tier: 'core' }, by)).toBe(expected),
);
it.each(['uniform', 'salience', 'hits'] as const)(
  'core radius is at least 1.5x the radius of the same memory (%s)',
  (by) => {
    for (const salience of [0, 0.3, 1]) {
      for (const hits of [0, 5, 500]) {
        const plain = { ...node, salience, hits, tier: 'recall' as const };
        const core = { ...plain, tier: 'core' as const };
        expect(radiusOf(core, by)).toBeGreaterThanOrEqual(
          radiusOf(plain, by) * CORE_RADIUS_SCALE,
        );
      }
    }
    expect(CORE_RADIUS_SCALE).toBeGreaterThanOrEqual(1.5);
  },
);
it.each([
  ['semantic', 'solid'],
  ['subject', 'dashed'],
  ['session', 'dotted'],
] as const)('dash %s', (kind, expected) =>
  expect(edgeDash(kind)).toBe(expected),
);
it.each([
  ['semantic', 0.6, 0.6],
  ['semantic', 0.3, 0.5],
  ['subject', 1, 0.7],
] as const)('opacity %s', (kind, weight, expected) =>
  expect(edgeOpacity(kind, weight)).toBe(expected),
);
it('enforces light mode edge opacity floor 0.60', () => {
  expect(edgeOpacity('semantic', 0.4, 0.6)).toBe(0.6);
  expect(edgeOpacity('semantic', 0.85, 0.6)).toBe(0.85);
});
it('keeps all palette swatches and edge colors >= 3:1 against dark and light graph backgrounds', () => {
  const doc = document.documentElement;
  const el = document.createElement('div');
  document.body.appendChild(el);
  const checkSwatches = (
    paletteForTheme: GraphPalette,
    backgrounds: readonly string[],
  ) => {
    const swatches = [
      ...Object.values(paletteForTheme.kind),
      ...Object.values(paletteForTheme.tier),
      ...paletteForTheme.session,
      ...paletteForTheme.cluster,
      paletteForTheme.fallback,
    ];
    const edges = paletteForTheme.edges ?? {
      semantic: '',
      subject: '',
      session: '',
    };
    const floor = paletteForTheme.edgeFloor ?? 0;
    for (const bg of backgrounds) {
      for (const swatch of swatches) {
        expect(contrastRatio(swatch, bg)).toBeGreaterThanOrEqual(3);
      }
      expect(contrastRatio(edges.semantic, bg, floor)).toBeGreaterThanOrEqual(
        3,
      );
      expect(contrastRatio(edges.subject, bg, floor)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(edges.session, bg, floor)).toBeGreaterThanOrEqual(3);
    }
  };
  try {
    doc.setAttribute('data-theme-mode', 'dark');
    const dark = readGraphPalette(el);
    expect(dark.edges).toBeDefined();
    expect(dark.edgeFloor).toBeDefined();
    checkSwatches(dark, ['#131317', '#17191d']);

    doc.setAttribute('data-theme-mode', 'light');
    const light = readGraphPalette(el);
    expect(light.edges).toBeDefined();
    expect(light.edgeFloor).toBeDefined();
    checkSwatches(light, ['#faf7f5', '#f7f3fd', '#ffffff']);
  } finally {
    doc.removeAttribute('data-theme-mode');
    el.remove();
  }
});
