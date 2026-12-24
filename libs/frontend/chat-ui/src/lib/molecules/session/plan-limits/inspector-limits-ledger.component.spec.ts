import { TestBed } from '@angular/core/testing';
import type { PlanWindowKey, PlanWindowState } from '@ptah-extension/shared';
import type { PlanLimitCardVm } from '@ptah-extension/ui';
import { inspectorLimitProviders } from './inspector-limit-presentation';
import { InspectorLimitsLedgerComponent } from './inspector-limits-ledger.component';
import { StatsTileExpansionState } from './stats-tile-expansion.state';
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
  accountId: 'work',
  id: 'provider:claude',
  label: 'Claude',
  ownerState: 'single',
  message: '',
  ownerDetails: [{ owner: '2 accounts', note: 'Limits not tracked', group: '', label: '', value: '', reset: '', source: '' }],
  card: card('claude', 'Retry in 4 minutes'),
  windows: [
    windowTile('c5', '5 Hour', 'five_hour', 18, 'ok', 'Models'),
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

function render(models: readonly ProviderLaneLimitModel[]) {
  TestBed.configureTestingModule({ imports: [InspectorLimitsLedgerComponent] });
  const fixture = TestBed.createComponent(InspectorLimitsLedgerComponent);
  const providers = inspectorLimitProviders(models);
  fixture.componentRef.setInput('providers', providers);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, root, providers };
}

describe('InspectorLimitsLedgerComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  it.each<[number | undefined, PlanWindowState, number, string, string]>([
    [0, 'ok', 0, '0%', 'healthy'],
    [1, 'ok', 1, '1%', 'healthy'],
    [5, 'ok', 1, '5%', 'healthy'],
    [9, 'ok', 1, '9%', 'healthy'],
    [5, 'not-confirmed', 1, '5%', 'unconfirmed'],
    [40, 'ok', 4, '40%', 'healthy'],
    [100, 'limit-reached', 10, '100%', 'at-limit'],
    [72, 'not-confirmed', 7, '72%', 'unconfirmed'],
    [undefined, 'usage-unknown', 0, 'n/a', 'muted'],
    [undefined, 'near-limit', 0, '—', 'warning'],
  ])('renders %s percent (%s) with %i lit segments', (percent, state, count, value, ink) => {
    const { root, providers } = render([{
      ...claude,
      windows: [windowTile('week', 'Weekly', 'weekly', percent, state)],
    }]);
    const row = root.querySelector('ul > li[data-window-key="weekly"]');
    expect(row?.getAttribute('data-state')).toBe(ink);
    expect(row?.querySelector('.row-pct')?.textContent?.trim()).toBe(value);
    expect(row?.querySelectorAll('.segs i')).toHaveLength(10);
    expect(providers[0]?.cells[0]?.filledSegments).toBe(count);
    expect(row?.querySelectorAll('.segs i[data-on]')).toHaveLength(count);
  });

  it('shows the no-source stand-in without counting it as a window', () => {
    const { root } = render([{ ...claude, windows: [] }]);
    expect(root.querySelector('li .row-win')?.textContent).toBe('No source');
    expect(root.querySelectorAll('li [data-on]')).toHaveLength(0);
    expect(root.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Show the plan limit detail of Claude (work)',
    );
  });

  it('prints the window name in a row and leaves the family name to the caption', () => {
    const { root } = render([{
      ...claude,
      windows: [
        windowTile('g7', 'Gemini Models · Weekly', 'weekly', 72, 'ok', 'Gemini Models'),
        windowTile('g5', 'Gemini Models · 5 Hour', 'five_hour', 1, 'ok', 'Gemini Models'),
      ],
    }]);
    const text = (selector: string) =>
      [...root.querySelectorAll(selector)].map((node) => node.textContent?.trim());
    expect(text('.fam-row')).toEqual(['Gemini Models']);
    expect(text('li .row-win')).toEqual(['Weekly', '5 Hour']);
  });

  it('exposes each window once as text without adding focus targets', () => {
    const { root, providers } = render([claude]);
    const rows = root.querySelectorAll('ul > li');
    expect(rows).toHaveLength(2);
    rows.forEach((row, index) => {
      expect(row.querySelector('.sr-only')?.textContent).toBe(providers[0]?.cells[index]?.ariaLabel);
      expect(row.querySelectorAll(':scope > [aria-hidden="true"]')).toHaveLength(4);
      expect(row.hasAttribute('tabindex')).toBe(false);
      expect(row.querySelector('button, a, input, [tabindex]')).toBeNull();
    });
  });

  // The panel never compares an owner row against a chart: the view model
  // sends notes only when the charts already state every window, so what
  // arrives here is drawn as it is (TASK_2026_2537_175d).
  it('shows one non-interactive detail per window and every owner row it is given', () => {
    const row = { owner: 'work', group: 'Models', label: '5 Hour', value: '18% used', reset: '2h', source: 'Unofficial', note: '' };
    const { root, providers, fixture } = render([{
      ...claude,
      ownerDetails: [row, { ...row, group: 'Other' }, { ...row, group: '', label: 'Weekly' }],
    }]);
    root.querySelector('button')?.click();
    fixture.detectChanges();
    const detail = root.querySelectorAll('[data-testid="limit-detail"]').item(0);
    const rows = detail.querySelectorAll('[data-testid="limit-stat-row"]');
    expect(rows).toHaveLength(2);
    rows.forEach((stat, index) => {
      expect(stat.querySelector('.sr-only')?.textContent).toBe(providers[0]?.cells[index]?.tooltip);
      expect(stat.querySelectorAll('[aria-hidden="true"]')).toHaveLength(4);
      expect(stat.querySelector('.segs, button, a, input, [tabindex]')).toBeNull();
      expect(stat.hasAttribute('tabindex')).toBe(false);
    });
    expect([...rows].map(stat => stat.querySelector('.reading')?.textContent)).toEqual(['18%', '41%']);
    expect([...detail.querySelectorAll('.caption')].map(node => node.textContent)).toEqual(['Models', 'work', 'Models', 'Other']);
    const owners = detail.querySelectorAll('[data-testid="limit-detail-owner"]');
    expect(owners).toHaveLength(3);
    expect([...owners.item(0).children].map(node => node.textContent)).toEqual(['5 Hour', '18% used', '2h', 'Unofficial']);
  });

  it('keeps one disclosure and a distinct, persistent panel per provider', () => {
    const { fixture, root } = render([claude, { ...claude, id: 'other', accountId: 'personal' }]);
    const buttons = root.querySelectorAll('button');
    const panels = root.querySelectorAll<HTMLElement>('[data-testid="limit-detail"]');
    expect(buttons).toHaveLength(2);
    expect(panels).toHaveLength(2);
    expect(panels[0]?.id).not.toBe(panels[1]?.id);
    buttons.forEach((button, index) => {
      const panel = panels.item(index);
      expect(button.type).toBe('button');
      const expectOpen = (open: boolean) => {
        expect(button.getAttribute('aria-expanded')).toBe(String(open));
        expect(button.getAttribute('aria-controls')).toBe(panel.id);
        expect(document.getElementById(panel.id)).toBe(panel);
        expect(panel.hidden).toBe(!open);
        expect(panels.item(1 - index).hidden).toBe(true);
      };
      expectOpen(false);
      button.click();
      fixture.detectChanges();
      expectOpen(true);
      button.click();
      fixture.detectChanges();
      expectOpen(false);
    });
  });

  it.each(['button', 'panel'])('closes on Escape from the %s and focuses its disclosure', (from) => {
    const { fixture, root } = render([claude, { ...claude, id: 'second' }]);
    const button = root.querySelectorAll('button').item(1);
    button.click();
    fixture.detectChanges();
    const panel = root.querySelectorAll<HTMLElement>('[data-testid="limit-detail"]').item(1);
    const target = from === 'button' ? button : panel.querySelectorAll('p').item(0);
    if (from === 'panel') target.tabIndex = -1;
    target.focus();
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(panel.hidden).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
  });

  it('closes the tooltip of a focused account row on the first Escape and the panel on the second', () => {
    Object.defineProperty(HTMLElement.prototype, 'showPopover', { configurable: true, value: jest.fn() });
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', { configurable: true, value: jest.fn() });
    const full = 'Weekly, 40% used, resets in 2h on Monday at 09:00, Official API, Local log';
    const row = { owner: 'work', group: '', label: 'Weekly', value: '40% used', reset: '2h', source: 'Official API', note: '', full };
    const { fixture, root } = render([{ ...claude, ownerDetails: [row] }]);
    document.body.appendChild(root);
    try {
      const button = root.querySelector('button') as HTMLButtonElement;
      button.click();
      fixture.detectChanges();
      const panel = root.querySelector<HTMLElement>('[data-testid="limit-detail"]') as HTMLElement;
      const account = root.querySelector<HTMLElement>('[data-testid="limit-detail-owner"]') as HTMLElement;
      const press = () => {
        const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        account.dispatchEvent(event);
        fixture.detectChanges();
        return event;
      };
      account.focus();
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(full);
      expect(press().defaultPrevented).toBe(true);
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      expect(panel.hidden).toBe(false);
      expect(button.getAttribute('aria-expanded')).toBe('true');
      press();
      expect(panel.hidden).toBe(true);
      expect(document.activeElement).toBe(button);
    } finally {
      root.remove();
      document.querySelectorAll('.cdk-overlay-container').forEach((element) => element.remove());
      Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
      Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover');
    }
  });

  it('keys the shared expansion state by session and provider', () => {
    TestBed.configureTestingModule({ providers: [StatsTileExpansionState] });
    const { fixture, root } = render([claude]);
    fixture.componentRef.setInput('sessionId', 'first');
    fixture.detectChanges();
    const button = root.querySelectorAll('button').item(0);
    button.click();
    fixture.detectChanges();
    expect(TestBed.inject(StatsTileExpansionState).isOpen('first', claude.id)).toBe(true);
    fixture.componentRef.setInput('sessionId', 'second');
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps the heading and reason visible and groups window, owner and tile details', () => {
    const { root, fixture } = render([claude]);
    expect(root.querySelector('[data-family]')?.textContent?.trim()).toBe('Models');
    expect(root.querySelector('[data-testid="limit-account"]')?.textContent).toBe('work');
    expect(root.querySelector('[data-testid="limits-ledger-reason"]')?.textContent).toContain('Retry');
    const button = root.querySelectorAll('button').item(0);
    expect(button.getAttribute('aria-label')).toBe('Show every plan limit window of Claude (work), 2 in total');
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-label')).toBe('Hide the plan limit detail of Claude (work)');
    const detail = root.querySelector('[data-testid="limit-detail"]');
    expect(detail?.querySelector('.caption')?.textContent).toBe('Models');
    expect(detail?.textContent).toContain('2 accounts');
    expect(detail?.querySelector('[data-testid="limit-detail-owner"]')?.textContent).toBe('Limits not tracked');
    expect(detail?.textContent).toContain('Local usage: 4.1k tokens');
  });

  it('shows every usage cell of a provider that reports no window', () => {
    const reason =
      'OpenCode does not report plan limits. Showing usage from this machine.';
    const { root } = render([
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
    const { root } = render([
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
    // The dials show the digest on the closed cell, so the ledger does too.
    const digest = root.querySelector('[data-testid="limit-usage"]');
    expect(digest?.textContent?.trim()).toBe('Usage only · $0.0123 · 14.2k tok');
    expect(digest?.closest('[data-testid="limit-detail"]')).toBeNull();
  });

  it('shows an extra tile reading outside the closed panel without a focus target', () => {
    const { root } = render([claude]);
    const meter = root.querySelector('[data-testid="limit-meter"]');
    expect(meter?.closest('[data-testid="limit-detail"]')).toBeNull();
    expect(meter?.querySelector('.sr-only')?.textContent?.trim()).toBe('Local usage: 4.1k tokens');
    expect(meter?.querySelectorAll('button, a, input, [tabindex]')).toHaveLength(0);
    expect(meter?.querySelectorAll(':scope > [aria-hidden="true"]')).toHaveLength(2);
  });
});
