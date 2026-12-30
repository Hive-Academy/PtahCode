import type { GraphPalette } from './model/graph.types';

export const DARK_EDGE_FLOOR = 0.5;
export const LIGHT_EDGE_FLOOR = 0.6;

const DARK_EDGES_FALLBACK: NonNullable<GraphPalette['edges']> = {
  semantic: '#82c4f8',
  subject: '#f4b255',
  session: '#b7bcc6',
  mixed: '#f4f3f0',
};

export const DEFAULT_EDGE_COLORS: NonNullable<GraphPalette['edges']> =
  DARK_EDGES_FALLBACK;

/**
 * Eight group colors, in the order of the slots `--graph-group-0..7`; the last one is for
 * "Other". A group color is never the only sign of a group: the hull has a name chip.
 */
const DARK_GROUP_COLORS: readonly string[] = [
  '#e57373',
  '#4dd0e1',
  '#aed581',
  '#ffb74d',
  '#ba68c8',
  '#4db6ac',
  '#f06292',
  '#90a4ae',
];

const LIGHT_GROUP_COLORS: readonly string[] = [
  '#c62828',
  '#00838f',
  '#558b2f',
  '#e65100',
  '#8e24aa',
  '#00796b',
  '#ad1457',
  '#546e7a',
];

export const FALLBACK_GRAPH_PALETTE: GraphPalette = {
  kind: {
    fact: '#5b8def',
    preference: '#ab7ee8',
    event: '#e3a65b',
    entity: '#5fbf9f',
  },
  tier: { core: '#d5a348', recall: '#5b8def', archival: '#89919e' },
  session: ['#5b8def', '#ab7ee8', '#5fbf9f', '#e3a65b'],
  cluster: DARK_GROUP_COLORS,
  fallback: '#89919e',
  edges: DARK_EDGES_FALLBACK,
  edgeFloor: DARK_EDGE_FLOOR,
};

const LIGHT_KIND_FALLBACK: GraphPalette['kind'] = {
  fact: '#7c5700',
  preference: '#6a3fc2',
  event: '#1f55c4',
  entity: '#0b6e62',
};

const LIGHT_TIER_FALLBACK: GraphPalette['tier'] = {
  core: '#945a00',
  recall: '#1f55c4',
  archival: '#59606b',
};

const LIGHT_SESSION_FALLBACK: readonly string[] = [
  '#1f55c4',
  '#6a3fc2',
  '#0b6e62',
  '#945a00',
];

const LIGHT_EDGES_FALLBACK: NonNullable<GraphPalette['edges']> = {
  semantic: '#143a8a',
  subject: '#613600',
  session: '#45433f',
  mixed: '#17150f',
};

function isLightTheme(element: Element): boolean {
  const root = element.ownerDocument.documentElement;
  const mode =
    root.getAttribute('data-theme-mode') ??
    root.getAttribute('data-glass-mode');
  return mode === 'light';
}

export function readGraphPalette(element: Element): GraphPalette {
  const view = element.ownerDocument.defaultView;
  if (!view) return FALLBACK_GRAPH_PALETTE;
  const style = view.getComputedStyle(element);
  const token = (name: string, fallback: string): string =>
    style.getPropertyValue(name).trim() || fallback;
  const light = isLightTheme(element);
  const base = FALLBACK_GRAPH_PALETTE;
  const kindDefaults = light ? LIGHT_KIND_FALLBACK : base.kind;
  const tierDefaults = light ? LIGHT_TIER_FALLBACK : base.tier;
  return {
    kind: {
      fact: token('--graph-fact', token('--color-info', kindDefaults.fact)),
      preference: token(
        '--graph-preference',
        token('--color-secondary', kindDefaults.preference),
      ),
      event: token(
        '--graph-event',
        token('--color-warning', kindDefaults.event),
      ),
      entity: token(
        '--graph-entity',
        token('--color-success', kindDefaults.entity),
      ),
    },
    tier: {
      core: token(
        '--graph-tier-core',
        light ? tierDefaults.core : token('--color-warning', tierDefaults.core),
      ),
      recall: token(
        '--graph-tier-recall',
        light
          ? tierDefaults.recall
          : token('--color-info', tierDefaults.recall),
      ),
      archival: token(
        '--graph-tier-archival',
        light
          ? tierDefaults.archival
          : token('--color-base-content-muted', tierDefaults.archival),
      ),
    },
    session: light ? LIGHT_SESSION_FALLBACK : base.session,
    cluster: (light ? LIGHT_GROUP_COLORS : base.cluster).map((color, slot) =>
      token(`--graph-group-${slot}`, color),
    ),
    fallback: token(
      '--color-base-content-muted',
      light ? LIGHT_TIER_FALLBACK.archival : base.fallback,
    ),
    edges: light
      ? {
          semantic: token(
            '--graph-edge-semantic',
            LIGHT_EDGES_FALLBACK.semantic,
          ),
          subject: token('--graph-edge-subject', LIGHT_EDGES_FALLBACK.subject),
          session: token('--graph-edge', LIGHT_EDGES_FALLBACK.session),
          mixed: token('--graph-edge-mixed', LIGHT_EDGES_FALLBACK.mixed),
        }
      : {
          semantic: token(
            '--graph-edge-semantic',
            DARK_EDGES_FALLBACK.semantic,
          ),
          subject: token('--graph-edge-subject', DARK_EDGES_FALLBACK.subject),
          session: token('--graph-edge', DARK_EDGES_FALLBACK.session),
          mixed: token('--graph-edge-mixed', DARK_EDGES_FALLBACK.mixed),
        },
    edgeFloor: light ? LIGHT_EDGE_FLOOR : DARK_EDGE_FLOOR,
  };
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function palettesEqual(a: GraphPalette, b: GraphPalette): boolean {
  return (
    a.edgeFloor === b.edgeFloor &&
    a.fallback === b.fallback &&
    a.kind.fact === b.kind.fact &&
    a.kind.preference === b.kind.preference &&
    a.kind.event === b.kind.event &&
    a.kind.entity === b.kind.entity &&
    a.tier.core === b.tier.core &&
    a.tier.recall === b.tier.recall &&
    a.tier.archival === b.tier.archival &&
    arraysEqual(a.session, b.session) &&
    arraysEqual(a.cluster, b.cluster) &&
    a.edges?.semantic === b.edges?.semantic &&
    a.edges?.subject === b.edges?.subject &&
    a.edges?.session === b.edges?.session &&
    a.edges?.mixed === b.edges?.mixed
  );
}
