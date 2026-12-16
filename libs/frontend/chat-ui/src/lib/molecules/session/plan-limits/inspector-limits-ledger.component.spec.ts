import { TestBed } from '@angular/core/testing';
import type { PlanWindowKey, PlanWindowState } from '@ptah-extension/shared';
import type { PlanLimitCardVm } from '@ptah-extension/ui';
import {
  inspectorLimitProviders,
  LEDGER_SEGMENTS,
} from './inspector-limit-presentation';
import { InspectorLimitsLedgerComponent } from './inspector-limits-ledger.component';
import type {
  PlanLimitTileModel,
  ProviderLaneLimitModel,
} from './stats-limit-view-model.types';

const card = (providerId: string, notice: string | null = null): PlanLimitCardVm => ({
  id: providerId,
  providerId,
  title: providerId,
  accountLine: null,
  accountChip: null,
  selected: false,
  status: null,
  primary: null,
  sourceBadge: null,
  pools: [],
  usageOnly: null,
  notice,
  updatedText: null,
  updatedTitle: null,
  details: [],
  action: null,
});

const windowTile = (
  id: string,
  label: string,
  windowKey: PlanWindowKey,
  percent: number | undefined,
  state: PlanWindowState,
  group?: string,
): PlanLimitTileModel => ({
  id,
  kind: 'window',
  label,
  captionLead: '',
  caption: '',
  value: '',
  resetLine: '',
  tone: 'neutral',
  sourceChips: [],
  detailLines: [],
  window: {
    windowKey,
    label,
    state,
    usedText: percent === undefined ? 'unknown' : `${percent}% used`,
    percent,
    group: group ?? null,
    resetFacts: [],
    sourceChips: [],
  },
});

const claude: ProviderLaneLimitModel = {
  id: 'provider:claude',
  label: 'Claude',
  ownerState: 'single',
  message: '',
  ownerDetails: ['2 accounts · Limits not tracked'],
  card: card('claude', 'Retry in 4 minutes'),
  windows: [
    windowTile('c5', '5 Hour', 'five_hour', 18, 'ok'),
    windowTile('c7', 'Weekly', 'weekly', 41, 'ok'),
    {
      id: 'local',
      kind: 'local-usage',
      label: 'Local usage',
      captionLead: '',
      caption: '',
      value: '4.1k tokens',
      resetLine: '',
      tone: 'neutral',
      sourceChips: [],
      detailLines: [],
    },
  ],
};

const render = (models: readonly ProviderLaneLimitModel[]) => {
  TestBed.configureTestingModule({ imports: [InspectorLimitsLedgerComponent] });
  const fixture = TestBed.createComponent(InspectorLimitsLedgerComponent);
  fixture.componentRef.setInput('providers', inspectorLimitProviders(models));
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
};

describe('InspectorLimitsLedgerComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('shows every usage cell of a provider that reports no window', () => {
    const reason =
      'OpenCode does not report plan limits. Showing usage from this machine.';
    const root = render([
      {
        id: 'provider:opencode',
        label: 'OpenCode',
        ownerState: 'single',
        message: '',
        ownerDetails: [],
        card: {
          ...card('opencode'),
          usageOnly: {
            reason,
            summary: 'Usage only · $0.0123 · 14.2k tok',
            cells: [
              { key: 'cost', label: 'Cost', value: '$0.0123', caption: null, muted: false },
              { key: 'tok', label: 'Tokens', value: '14.2k tok', caption: null, muted: false },
            ],
          },
        },
        windows: [],
      },
    ]);
    expect(root.querySelector('[data-testid="limit-usage-rows"]')).not.toBeNull();
    expect(root.textContent).toContain('$0.0123');
    expect(root.textContent).toContain('14.2k tok');
    expect(root.querySelector('[data-testid="limit-row"]')).toBeNull();
    // The shared rows print the reason, so the ledger must not repeat it.
    expect(root.querySelectorAll('[data-testid="limits-ledger-reason"]')).toHaveLength(0);
    expect(root.textContent?.match(/does not report plan limits/g)).toHaveLength(1);
  });

  it('falls back to the usage digest when the block carries no cell', () => {
    const reason = 'OpenCode does not report plan limits.';
    const root = render([
      {
        id: 'provider:opencode',
        label: 'OpenCode',
        ownerState: 'single',
        message: '',
        ownerDetails: [],
        card: {
          ...card('opencode'),
          // What the chat builder produces: every value in the digest.
          usageOnly: { reason, summary: 'Usage only · $0.0123 · 14.2k tok', cells: [] },
        },
        windows: [],
      },
    ]);
    expect(
      root.querySelector('[data-testid="limit-usage-summary"]')?.textContent?.trim(),
    ).toBe('Usage only · $0.0123 · 14.2k tok');
    // The digest carries no reason of its own, so the notice stays.
    expect(
      root.querySelector('[data-testid="limits-ledger-reason"]')?.textContent?.trim(),
    ).toBe(reason);
  });

  it('renders one row per window with the full window name and percent', () => {
    const root = render([claude]);
    const rows = [...root.querySelectorAll('.row')];
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.querySelector('.row-win')?.textContent?.trim())).toEqual([
      '5 Hour',
      'Weekly',
    ]);
    expect(rows.map((r) => r.querySelector('.row-pct')?.textContent?.trim())).toEqual([
      '18%',
      '41%',
    ]);
  });

  it('draws the bar as ten segments and lights them from the percent', () => {
    const root = render([claude]);
    const rows = [...root.querySelectorAll('.row')];
    const lit = (row: Element) => row.querySelectorAll('.segs i.on').length;
    expect(rows[0]?.querySelectorAll('.segs i')).toHaveLength(LEDGER_SEGMENTS);
    // Floored: 18% lights one segment, 41% lights four.
    expect(lit(rows[0] as Element)).toBe(1);
    expect(lit(rows[1] as Element)).toBe(4);
  });

  it('fills the bar of a reached limit whatever the last reading was', () => {
    const root = render([
      { ...claude, windows: [windowTile('x', 'Monthly', 'monthly', 4, 'limit-reached')] },
    ]);
    const row = root.querySelector('.row');
    expect(row?.classList.contains('seg-at-limit')).toBe(true);
    expect(row?.querySelectorAll('.segs i.on')).toHaveLength(LEDGER_SEGMENTS);
    expect(row?.querySelector('.row-flag')?.textContent?.trim()).toBe('■');
  });

  it('shows n/a instead of a zero when the usage is unknown', () => {
    const root = render([
      { ...claude, windows: [windowTile('x', 'Weekly', 'weekly', undefined, 'usage-unknown')] },
    ]);
    const row = root.querySelector('.row');
    expect(row?.querySelector('.row-pct')?.textContent?.trim()).toBe('n/a');
    expect(row?.querySelectorAll('.segs i.on')).toHaveLength(0);
    expect(row?.classList.contains('seg-muted')).toBe(true);
  });

  it('gives every row an accessible name that carries the status', () => {
    const root = render([claude]);
    for (const button of root.querySelectorAll('button')) {
      const label = button.getAttribute('aria-label')?.trim() ?? '';
      expect(label.length).toBeGreaterThan(0);
    }
    expect(root.querySelector('.row')?.getAttribute('aria-label')).toBe(
      'Claude, 5 Hour, 18 percent used, healthy',
    );
  });

  it('puts no flow content inside a row button', () => {
    const root = render([claude]);
    for (const button of root.querySelectorAll('button')) {
      expect(
        button.querySelector('div, p, section, ul, ol, li, h1, h2, h3, h4, h5, h6, table'),
      ).toBeNull();
    }
  });

  it('hides the bar, the indent and the flag from the accessible name', () => {
    const root = render([claude]);
    for (const selector of ['.segs', '.row-ind', '.row-flag']) {
      for (const node of root.querySelectorAll(selector)) {
        expect(node.getAttribute('aria-hidden')).toBe('true');
      }
    }
  });

  it('keeps the reason, the owner lines and the non-window tiles', () => {
    const root = render([claude]);
    expect(
      root.querySelector('[data-testid="limits-ledger-reason"]')?.textContent?.trim(),
    ).toBe('Retry in 4 minutes');
    expect(
      root.querySelector('[data-testid="limits-ledger-owner"]')?.textContent?.trim(),
    ).toBe('2 accounts · Limits not tracked');
    const extra = root.querySelector('[data-testid="plan-extra-tile"]');
    expect(extra?.getAttribute('data-tile-id')).toBe('local');
    expect(extra?.textContent).toContain('4.1k tokens');
  });

  it('heads each model family with its own line', () => {
    const root = render([
      {
        ...claude,
        label: 'Antigravity',
        card: card('antigravity'),
        ownerDetails: [],
        windows: [
          windowTile('g5', '5 Hour', 'other:g-five_hour', 1, 'not-confirmed', 'Gemini Models'),
          windowTile('c5', '5 Hour', 'other:c-five_hour', 0, 'not-confirmed', 'Claude models'),
        ],
      },
    ]);
    expect([...root.querySelectorAll('.fam-row')].map((n) => n.textContent?.trim())).toEqual([
      'Gemini Models',
      'Claude models',
    ]);
    expect(root.querySelectorAll('.row')).toHaveLength(2);
  });

  it('shows a provider without a window as one no-source row', () => {
    const root = render([
      {
        id: 'provider:zed',
        label: 'Zed',
        ownerState: 'untracked',
        message: 'The CLI returned no reading',
        ownerDetails: [],
        card: card('zed'),
        windows: [],
      },
    ]);
    const row = root.querySelector('.row');
    expect(row?.querySelector('.row-win')?.textContent?.trim()).toBe('No source');
    expect(row?.querySelector('.row-pct')?.textContent?.trim()).toBe('n/a');
    expect(row?.getAttribute('aria-label')).toContain('unknown, not zero');
  });
});
