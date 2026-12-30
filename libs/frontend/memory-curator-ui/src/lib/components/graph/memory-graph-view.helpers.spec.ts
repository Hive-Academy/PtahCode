import type { MemoryGraphNodeWire } from '@ptah-extension/shared';
import {
  GRAPH_BUTTON_TEXT_SM_STYLE,
  GRAPH_VIEW_STYLES,
  clampToPane,
  connectedMemories,
  formatCreatedRangeChip,
  observeGraphPane,
} from './memory-graph-view.helpers';
import {
  DARK_EDGE_FLOOR,
  FALLBACK_GRAPH_PALETTE,
  LIGHT_EDGE_FLOOR,
  palettesEqual,
  readGraphPalette,
} from './graph-palette';

const node = (id: string): MemoryGraphNodeWire => ({
  id,
  subject: id,
  preview: '',
  tier: 'core',
  kind: 'fact',
  salience: 1,
  hits: 0,
  pinned: false,
  sessionId: null,
  workspaceRoot: null,
  createdAt: 0,
  lastUsedAt: 0,
});

describe('memory graph view helpers', () => {
  it('sorts visible connected memories by weight', () => {
    const connected = connectedMemories(
      [node('a')],
      [node('a'), node('b'), node('c')],
      [
        { source: 'a', target: 'b', kind: 'subject', weight: 0.2 },
        { source: 'c', target: 'a', kind: 'session', weight: 0.9 },
      ],
    );
    expect(connected.map((item) => item.node.id)).toEqual(['c', 'b']);
  });
  it('returns no connections for multiple selections', () => {
    expect(
      connectedMemories([node('a'), node('b')], [node('a'), node('b')], []),
    ).toEqual([]);
  });
  it('uses fallback palette when CSS tokens are unavailable and distinguishes dark/light edge floors', () => {
    const element = document.createElement('div');
    expect(readGraphPalette(element).kind.fact).toBe(
      FALLBACK_GRAPH_PALETTE.kind.fact,
    );
    expect(readGraphPalette(element).edgeFloor).toBe(DARK_EDGE_FLOOR);
    document.documentElement.setAttribute('data-theme-mode', 'light');
    try {
      const light = readGraphPalette(element);
      expect(light.edgeFloor).toBe(LIGHT_EDGE_FLOOR);
      expect(light.session).not.toEqual(FALLBACK_GRAPH_PALETTE.session);
      expect(light.cluster).not.toEqual(FALLBACK_GRAPH_PALETTE.cluster);
      expect(palettesEqual(FALLBACK_GRAPH_PALETTE, light)).toBe(false);
      expect(
        palettesEqual(FALLBACK_GRAPH_PALETTE, {
          ...FALLBACK_GRAPH_PALETTE,
          session: light.session,
        }),
      ).toBe(false);
      expect(
        palettesEqual(FALLBACK_GRAPH_PALETTE, {
          ...FALLBACK_GRAPH_PALETTE,
          cluster: light.cluster,
        }),
      ).toBe(false);
      expect(
        palettesEqual(light, { ...light, session: [...light.session] }),
      ).toBe(true);
    } finally {
      document.documentElement.removeAttribute('data-theme-mode');
    }
  });
  it('formats created range chip labels', () => {
    expect(formatCreatedRangeChip(null, null)).toBeNull();
    expect(formatCreatedRangeChip(Date.now() - 7 * 86_400_000, null)).toBe(
      'Last 7 days',
    );
  });
  it('observes layout width and releases theme observer', () => {
    const element = document.createElement('div');
    const onWidth = jest.fn();
    const onTheme = jest.fn();
    const stop = observeGraphPane(element, onWidth, onTheme);
    expect(onWidth).toHaveBeenCalled();
    expect(onTheme).toHaveBeenCalledTimes(1);
    stop();
  });
  it('uses the overlay z-index token for full screen and overrides ptahButton xs/sm font-size to 14px', () => {
    expect(GRAPH_VIEW_STYLES).toContain(
      'z-index: var(--ptah-z-overlay, 1000);',
    );
    const style = document.createElement('style');
    style.textContent = `.btn[data-ptah-button].btn-xs:is(.btn, #ptah-button) { font-size: 12px; } ${GRAPH_BUTTON_TEXT_SM_STYLE}`;
    const btn = document.createElement('button');
    btn.className = 'btn btn-xs text-sm';
    btn.setAttribute('data-ptah-button', '');
    document.head.appendChild(style);
    document.body.appendChild(btn);
    try {
      expect(getComputedStyle(btn).fontSize).toBe('0.875rem');
    } finally {
      btn.remove();
      style.remove();
    }
  });

  it('clamps an overlay to the pane and prefers the left and top edges when it does not fit', () => {
    const pane = { width: 800, height: 500 };
    const size = { width: 200, height: 30 };
    expect(clampToPane({ x: 802, y: 508 }, size, pane)).toEqual({
      x: 588,
      y: 458,
    });
    expect(clampToPane({ x: 2, y: 3 }, size, pane)).toEqual({ x: 12, y: 12 });
    expect(
      clampToPane({ x: 50, y: 50 }, size, { width: 100, height: 20 }),
    ).toEqual({ x: 12, y: 12 });
  });
});
