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
