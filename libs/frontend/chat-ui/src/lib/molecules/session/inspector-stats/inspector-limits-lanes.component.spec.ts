import type {
  PlanLimitOwnerSnapshot,
  PlanLimitWindow,
} from '@ptah-extension/shared';
import { TestBed } from '@angular/core/testing';
import { InspectorLimitsLanesComponent } from './inspector-limits-lanes.component';
import { buildStatsLimitViewModel } from '../plan-limits/stats-limit-view-model';
import type {
  PlanLimitTileModel,
  StatsLimitLaneRun,
} from '../plan-limits/stats-limit-view-model.types';
import type { PlanLimitCardVm } from '@ptah-extension/ui';

/** A dense card view model that carries only an official source badge. */
const cardVm = (title: string): PlanLimitCardVm => ({
  id: title,
  providerId: 'codex',
  title,
  accountLine: null,
  accountChip: null,
  selected: false,
  status: null,
  primary: null,
  sourceBadge: {
    id: 'official',
    text: 'Provider API',
    tone: 'neutral',
    icon: 'shield-check',
    title: 'Provider API',
  },
  pools: [],
  usageOnly: null,
  notice: null,
  updatedText: null,
  updatedTitle: null,
  details: [],
  action: null,
});

const now = Date.UTC(2026, 9, 26, 23, 30);
const run = (runId: string, role: string): StatsLimitLaneRun => ({
  runId,
  cli: 'codex',
  cliLabel: 'Codex',
  role,
  status: 'completed',
  restored: false,
  startedAt: now - 1000,
  usageTotals: null,
});

/** Opens every provider cell, so the assertions can read the detail panels. */
const openSection = (root: HTMLElement, fixture: { detectChanges(): void }) => {
  for (const disclose of root.querySelectorAll<HTMLButtonElement>(
    '[data-testid="limit-cell-disclose"]',
  )) {
    disclose.click();
  }
  fixture.detectChanges();
};

describe('InspectorLimitsLanesComponent', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => TestBed.resetTestingModule());

  function renderLimits() {
    TestBed.configureTestingModule({ imports: [InspectorLimitsLanesComponent] });
    const fixture = TestBed.createComponent(InspectorLimitsLanesComponent);
    fixture.componentRef.setInput('limits', buildStatsLimitViewModel({
      sessionId: 's',
      sessionOwnerKey: null,
      sessionModelScope: null,
      owners: [],
      laneRuns: [run('a', 'frontend')],
      now,
      time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
    }));
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const group = root.querySelector('[data-testid="limits-view-toggle"]');
    const dials = group?.querySelector<HTMLButtonElement>('[data-testid="limits-view-dials"]');
    const bars = group?.querySelector<HTMLButtonElement>('[data-testid="limits-view-bars"]');
    if (!group || !dials || !bars) throw new Error('Missing plan limit view controls');
    return { fixture, root, group, dials, bars };
  }

  it('starts with only the dials and marks Dials pressed', () => {
    const { root, dials, bars } = renderLimits();
    expect(root.querySelector('[data-testid="limits-dials"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="limits-ledger"]')).toBeNull();
    expect(dials.getAttribute('aria-pressed')).toBe('true');
    expect(bars.getAttribute('aria-pressed')).toBe('false');
  });

  it('groups two native view buttons without nested controls', () => {
    const { group, dials, bars } = renderLimits();
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('Plan limit view');
    expect(Array.from(group.querySelectorAll('button'))).toEqual([dials, bars]);
    expect([dials.textContent, bars.textContent]).toEqual(['Dials', 'Bars']);
    const interactive = 'button, a[href], input, select, textarea, [role="button"], [tabindex]';
    expect(group.closest(interactive)).toBeNull();
    for (const button of [dials, bars]) {
      expect(button.type).toBe('button');
      expect(button.parentElement).toBe(group);
      expect(button.querySelector(interactive)).toBeNull();
    }
  });

  it('switches the view and legend together and saves the choice', () => {
    const { fixture, root, dials, bars } = renderLimits();
    const legend = () => root.querySelector('.limits-info')?.getAttribute('aria-label');
    const original = legend();
    expect(original).toContain('Dials show percent used per window.');
    bars.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="limits-ledger"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="limits-dials"]')).toBeNull();
    expect(bars.getAttribute('aria-pressed')).toBe('true');
    expect(dials.getAttribute('aria-pressed')).toBe('false');
    expect(localStorage.getItem('ptah.inspector-limit-view.v1')).toBe('bars');
    expect(legend()).toBe(
      'Each segment is ten percent used. A dashed outline means the reading is not confirmed. A dash means usage is unknown. Select a provider for details.',
    );
    dials.click();
    fixture.detectChanges();
    expect(legend()).toBe(original);
    expect(root.querySelector('[data-testid="limits-dials"]')).not.toBeNull();
    expect(localStorage.getItem('ptah.inspector-limit-view.v1')).toBe('dials');
  });

  it('opens the ledger when Bars was saved before creation', () => {
    localStorage.setItem('ptah.inspector-limit-view.v1', 'bars');
    const { root, bars } = renderLimits();
    expect(root.querySelector('[data-testid="limits-ledger"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="limits-dials"]')).toBeNull();
    expect(bars.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows one provider for three runs across roles, with unknown usage', () => {
    TestBed.configureTestingModule({
      imports: [InspectorLimitsLanesComponent],
    });
    const fixture = TestBed.createComponent(InspectorLimitsLanesComponent);
    fixture.componentRef.setInput(
      'limits',
      buildStatsLimitViewModel({
        sessionId: 's',
        sessionOwnerKey: null,
        sessionModelScope: null,
        owners: [],
        laneRuns: [
          run('a', 'frontend'),
          run('b', 'backend'),
          run('c', 'frontend'),
        ],
        now,
        time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
      }),
    );
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(
      root
        .querySelector('[data-testid="providers-count"]')
        ?.textContent?.trim(),
    ).toBe('2 providers');
    expect(root.querySelectorAll('section')).toHaveLength(1);
    expect(root.textContent).toContain('Usage not tracked');
    expect(root.querySelector('ptah-lane-usage-tile')).toBeNull();
  });

  it('gives every provider cell its own disclosure and detail panel', () => {
    TestBed.configureTestingModule({
      imports: [InspectorLimitsLanesComponent],
    });
    const fixture = TestBed.createComponent(InspectorLimitsLanesComponent);
    fixture.componentRef.setInput(
      'limits',
      buildStatsLimitViewModel({
        sessionId: 's',
        sessionOwnerKey: null,
        sessionModelScope: null,
        owners: [],
        laneRuns: [run('a', 'frontend')],
        now,
        time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
      }),
    );
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="limits-dials"]')).not.toBeNull();
    const disclose = root.querySelector<HTMLButtonElement>(
      '[data-testid="limit-cell-disclose"]',
    );
    expect(disclose?.getAttribute('aria-expanded')).toBe('false');
    const panel = root.querySelector<HTMLElement>('[data-testid="limit-detail"]');
    expect(panel?.hidden).toBe(true);
    expect(disclose?.getAttribute('aria-controls')).toBe(panel?.id);
    // This fixture owns no readable window, so the name carries no count;
    // the counted form has its own test.
    expect(disclose?.getAttribute('aria-label')).toBe(
      'Show the plan limit detail of Session',
    );

    disclose?.click();
    fixture.detectChanges();
    const panelId = disclose?.getAttribute('aria-controls') ?? '';
    expect(panel?.hidden).toBe(false);
    expect(panelId).not.toBe('');
    // `aria-controls` names the panel the control opens, and it exists.
    expect(root.querySelector(`#${panelId}`)).not.toBeNull();
    expect(root.querySelector('[data-testid="limit-detail"]')).not.toBeNull();
    expect(disclose?.getAttribute('aria-expanded')).toBe('true');

    disclose?.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="limit-detail"]')).toBe(panel);
    expect(panel?.hidden).toBe(true);
  });

  it('keeps the sole recorded usage digest visible before and after disclosure', () => {
    const summary = 'Usage only · $0.0123 · 14.2k tok';
    const reason = 'Showing usage from this machine.';
    TestBed.configureTestingModule({ imports: [InspectorLimitsLanesComponent] });
    const fixture = TestBed.createComponent(InspectorLimitsLanesComponent);
    fixture.componentRef.setInput('limits', {
      planTiles: [],
      providerLimits: [{
        id: 'provider:codex',
        label: 'Codex',
        windows: [],
        ownerDetails: [],
        message: '',
        card: { ...cardVm('Codex'), usageOnly: { summary, reason, cells: [] } },
      }],
    });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.gauge')).toBeNull();
    expect(root.querySelector('[data-testid="limit-usage"]')?.textContent).toBe(summary);
    expect(root.querySelector('[data-testid="limits-dials-reason"]')?.textContent).toContain(reason);
    openSection(root, fixture);
    expect(root.querySelector('[data-testid="limit-usage-summary"]')?.textContent).toContain(summary);
    expect(root.querySelector('[data-testid="limits-dials-reason"]')?.textContent).toContain(reason);
  });

  it('keeps Claude first in one section and names every provider once', () => {
    const tile = (id: string, caption: string): PlanLimitTileModel => ({
      id,
      kind: 'window',
      label: 'Weekly',
      captionLead: caption,
      caption,
      value: '63% used',
      resetLine: 'resets in 1d',
      tone: 'neutral',
      sourceChips: ['Provider API'],
      detailLines: [],
      window: {
        windowKey: 'weekly',
        label: 'Weekly',
        state: 'ok',
        usedText: '63% used',
        percent: 63,
        resetFacts: [],
        sourceChips: ['Provider API'],
      },
    });
    const base = buildStatsLimitViewModel({
      sessionId: 's',
      sessionOwnerKey: null,
      sessionModelScope: null,
      owners: [],
      laneRuns: [],
      now,
      time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
    });
    TestBed.configureTestingModule({
      imports: [InspectorLimitsLanesComponent],
    });
    const fixture = TestBed.createComponent(InspectorLimitsLanesComponent);
    fixture.componentRef.setInput('limits', {
      ...base,
      sessionProviderLabel: 'Claude',
      sessionProviderCard: cardVm('Claude'),
      planTiles: [tile('claude', 'Claude account · 227d')],
      providerLimits: [
        {
          id: 'provider:codex',
          label: 'Codex CLI',
          ownerState: 'single',
          windows: [tile('codex', 'Codex account · 58b5')],
          message: '',
          ownerDetails: [],
          card: cardVm('Codex CLI'),
        },
      ],
    });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('section')).toHaveLength(1);
    expect(
      root.querySelector('[data-testid="providers-count"]')?.textContent,
    ).toContain('2 providers');
    // The provider name appears once per provider, not once per window.
    expect(
      [...root.querySelectorAll('.cell-name')].map((n) => n.textContent?.trim()),
    ).toEqual(['Claude', 'Codex']);
    expect(root.querySelectorAll('.gauge')).toHaveLength(2);
  });

  // Regression: the session row was always labelled "Claude", also when the
  // session's owner was the Codex account of a Codex main provider.
  it('labels the session row with the provider of the session owner', () => {
    const render = (sessionOwnerKey: string | null) => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        imports: [InspectorLimitsLanesComponent],
      });
      const fixture = TestBed.createComponent(InspectorLimitsLanesComponent);
      fixture.componentRef.setInput(
        'limits',
        buildStatsLimitViewModel({
          sessionId: 's',
          sessionOwnerKey,
          sessionModelScope: null,
          owners: [
            {
              owner: {
                key: 'codex-owner',
                providerId: 'openai-codex',
                identityKind: 'account',
                label: 'Codex account',
              },
              status: 'available',
              windowSetEstablished: true,
              ownerEvidence: [],
              windows: [
                {
                  key: 'weekly',
                  kind: 'weekly',
                  label: 'Weekly',
                  observedAt: now - 1000,
                  used: { kind: 'percent', percent: 12 },
                  usedSource: 'provider-api',
                  resetsAt: now + 86_400_000,
                  resetSource: 'provider-api',
                },
              ],
            },
          ],
          laneRuns: [],
          now,
          time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
        }),
      );
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      const name = root.querySelector('.cell-name')?.textContent ?? '';
      const chip = root.querySelector('.gauge')?.getAttribute('aria-label') ?? '';
      return `${name} ${chip}`;
    };
    const codex = render('codex-owner');
    expect(codex).toContain('Codex');
    expect(codex).toContain('12 percent used');
    expect(codex).not.toContain('Claude');
    // An unresolved session names no provider.
    const unresolved = render(null);
    expect(unresolved).toContain('Session');
    expect(unresolved).not.toContain('Claude');
  });
});

describe('InspectorLimitsLanesComponent dedupe (M8)', () => {
  afterEach(() => TestBed.resetTestingModule());
  const claude = {
    key: 'claude#account:aaaa227d',
    providerId: 'claude',
    identityKind: 'account',
    label: 'Claude account',
  } as const;
  const codex = {
    key: 'openai-codex#account:bbbb58b5',
    providerId: 'openai-codex',
    identityKind: 'account',
    label: 'Codex account',
  } as const;
  const weekly: PlanLimitWindow = {
    key: 'weekly',
    kind: 'weekly',
    label: 'Weekly',
    observedAt: now - 1000,
    used: { kind: 'percent', percent: 81 },
    usedSource: 'provider-api',
    resetsAt: now + 86_400_000,
    resetSource: 'provider-api',
  };
  const owner = (o: typeof claude | typeof codex): PlanLimitOwnerSnapshot => ({
    owner: o,
    status: 'available',
    windowSetEstablished: true,
    ownerEvidence: [],
    windows: [weekly],
  });
  const renderRows = (laneOwner: typeof claude | typeof codex) => {
    TestBed.configureTestingModule({
      imports: [InspectorLimitsLanesComponent],
    });
    const fixture = TestBed.createComponent(InspectorLimitsLanesComponent);
    fixture.componentRef.setInput(
      'limits',
      buildStatsLimitViewModel({
        sessionId: 's',
        sessionOwnerKey: claude.key,
        sessionModelScope: null,
        owners: [owner(claude), owner(codex)],
        laneRuns: [
          {
            ...run('a', 'frontend'),
            cli: laneOwner === claude ? 'claude' : 'codex',
            cliLabel: laneOwner === claude ? 'Claude' : 'Codex',
            quotaOwner: laneOwner,
          },
        ],
        now,
        time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
      }),
    );
    fixture.detectChanges();
    return [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="limit-cell"]'),
    ];
  };

  it('shows a Claude lane on the session account once, not twice', () => {
    const rows = renderRows(claude);
    // One Claude cell, then the configured Codex account that no lane uses.
    expect(rows).toHaveLength(2);
    expect(rows.map(row => row.getAttribute('data-provider-id'))).toEqual([
      'session-provider', `provider:owner:${codex.key}`,
    ]);
    expect(rows[0].querySelector('.dial-value')?.textContent?.trim()).toBe('81');
  });

  it('keeps the row of a lane on another account', () => {
    expect(renderRows(codex)).toHaveLength(2);
  });
});

describe('Plan Limits provider states', () => {
  const grok = {
    key: 'grok#account:abcd1234',
    providerId: 'grok',
    identityKind: 'account',
    label: 'Grok account',
  } as const;
  const ollama = {
    key: 'ollama-cloud#account:abcd2b78',
    providerId: 'ollama-cloud',
    identityKind: 'account',
    label: 'Ollama account',
  } as const;
  const agy = {
    key: 'antigravity#account:abcdc41e',
    providerId: 'antigravity',
    identityKind: 'account',
    label: 'Antigravity account',
  } as const;
  const hourly: PlanLimitWindow = {
    key: 'five_hour',
    kind: 'five_hour',
    label: '5-hour',
    observedAt: now - 1000,
    used: { kind: 'percent', percent: 0 },
    usedSource: 'provider-api',
  };

  function renderFixture(
    snapshot: PlanLimitOwnerSnapshot,
    laneOwner: typeof snapshot.owner | null = snapshot.owner,
  ) {
    TestBed.configureTestingModule({
      imports: [InspectorLimitsLanesComponent],
    });
    const fixture = TestBed.createComponent(InspectorLimitsLanesComponent);
    fixture.componentRef.setInput(
      'limits',
      buildStatsLimitViewModel({
        sessionId: 's',
        sessionOwnerKey: snapshot.owner.key,
        sessionModelScope: null,
        owners: [snapshot],
        laneRuns: [
          {
            ...run('a', 'frontend'),
            cli: snapshot.owner.providerId,
            cliLabel: snapshot.owner.label,
            quotaOwner: laneOwner,
          },
        ],
        now,
        time: { timeZone: 'UTC', zoneNameLocale: 'en-GB' },
        refreshFailed: true,
      }),
    );
    fixture.detectChanges();
    return fixture;
  }

  const render = (
    snapshot: PlanLimitOwnerSnapshot,
    laneOwner: typeof snapshot.owner | null = snapshot.owner,
  ) => renderFixture(snapshot, laneOwner).nativeElement as HTMLElement;

  /** Renders and opens the section, for the ledger assertions. */
  const renderOpen = (
    snapshot: PlanLimitOwnerSnapshot,
    laneOwner: typeof snapshot.owner | null = snapshot.owner,
  ) => {
    const fixture = renderFixture(snapshot, laneOwner);
    const root = fixture.nativeElement as HTMLElement;
    openSection(root, fixture);
    return root;
  };

  afterEach(() => TestBed.resetTestingModule());

  it('pairs independently labelled and coloured 5h and 7d readings in one tile', () => {
    const fixture = renderFixture({
      owner: ollama,
      status: 'available',
      windowSetEstablished: true,
      source: 'provider-api',
      ownerEvidence: [],
      windows: [
        {
          ...hourly,
          used: { kind: 'percent', percent: 23 },
          resetsAt: now + 300_000,
          resetSource: 'provider-api',
        },
        {
          ...hourly, key: 'weekly', kind: 'weekly', label: 'Weekly',
          used: { kind: 'percent', percent: 95 },
          resetsAt: now + 600_000, resetSource: 'provider-api',
        },
      ],
    });
    const root = fixture.nativeElement as HTMLElement;
    const tile = root.querySelectorAll('[data-testid="limit-cell"]')[0];
    const gauges = [...tile.querySelectorAll('.dial-pair .gauge')];
    expect(gauges.map(gauge => [
      gauge.querySelector('.gauge-cap')?.textContent,
      gauge.querySelector('.dial-value')?.textContent,
      gauge.getAttribute('data-state'),
      gauge.querySelector<SVGCircleElement>('.ring-arc')?.style.getPropertyValue('--pct'),
    ])).toEqual([['5h', '23', 'healthy', '23'], ['7d', '95', 'warning', '95']]);
    expect(tile.querySelectorAll('.cell-name')).toHaveLength(1);
    for (const gauge of gauges) {
      expect(gauge.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 36 36');
      expect(gauge.querySelector('.ring-track')?.getAttribute('pathLength')).toBe('100');
      expect(gauge.querySelector('.ring-arc')?.getAttribute('r')).toBe('15.9');
    }
    expect(tile.querySelector('.cell-dot')).toBeNull();
    openSection(root, fixture);
    const lines = tile.querySelectorAll('.stat-row[data-window-key]');
    expect(lines).toHaveLength(2);
    expect(lines[1].textContent).toContain('95%');
    expect(lines[1].querySelector('.reset')?.textContent).toMatch(/10\s*m/i);
    expect(lines[1].textContent).toMatch(/Provider API/i);
  });

  it('shows Ollama Cloud at limit with an exact 100% and a 0% window', () => {
    const root = renderOpen({
      owner: ollama,
      status: 'available',
      windowSetEstablished: true,
      source: 'provider-api',
      ownerEvidence: [],
      windows: [
        hourly,
        {
          ...hourly,
          key: 'monthly',
          kind: 'monthly',
          label: 'Monthly allowance',
          used: { kind: 'percent', percent: 100 },
          resetsAt: now + 600_000,
          resetSource: 'provider-api',
        },
      ],
    });
    const rows = [...root.querySelectorAll('[data-provider-id] .gauge')];
    const own = rows.slice(0, 2);
    expect(own.map((r) => r.querySelector('.dial-value')?.textContent?.trim())).toEqual([
      '0',
      '100',
    ]);
    expect(own[0].querySelector('.ring-arc')).toBeNull();
    expect(own[1].closest('.cell')?.querySelector('.cell-dot')).not.toBeNull();
    expect(own[1]?.getAttribute('data-state')).toBe('at-limit');
    // A reached limit is named in words, not only drawn in red.
    expect(own[1]?.getAttribute('aria-label')).toMatch(
      /Monthly allowance, 100 percent used, limit reached/,
    );
    expect(own[1]?.getAttribute('aria-label')).not.toContain('?');
    // The refresh notice stays a live region at the top of the section.
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Refresh failed',
    );
  });

  it('shows the signed-out reason for Grok and invents no percent', () => {
    const root = render({
      owner: grok,
      status: 'no-usage-source',
      statusReason: 'cli-not-signed-in',
      windowSetEstablished: false,
      ownerEvidence: [],
      windows: [],
    });
    // The reason is a visible line, not a tooltip only.
    const reasons = [
      ...root.querySelectorAll('[data-testid="limits-dials-reason"]'),
    ].map((node) => node.textContent?.trim());
    expect(reasons).toContain('Grok account: Sign in to the Grok CLI (run grok login)');
    const gauge = root.querySelector('.gauge');
    expect(gauge?.getAttribute('data-state')).toBe('muted');
    expect(gauge?.hasAttribute('data-window-key')).toBe(false);
    expect(gauge?.querySelector('.ring-track')).not.toBeNull();
    expect(gauge?.querySelector('[data-testid="limit-no-source"]')?.textContent).toBe('n/a');
    expect(root.querySelector('.ring-arc')).toBeNull();
    expect(root.textContent).not.toMatch(/[0-9]+%/);
    expect(root.querySelector('ptah-meter')).toBeNull();
  });

  it('states the no-source reason for the session and untracked for an unowned lane', () => {
    const root = render(
      {
        owner: {
          providerId: 'grok',
          key: 'grok#cli-store:eeeeeeeeeeeeeeee',
          identityKind: 'cli-store',
          label: 'Grok',
        },
        status: 'no-usage-source',
        unavailableReason: 'no-open-session',
        windowSetEstablished: false,
        ownerEvidence: [],
        windows: [],
      },
      null,
    );
    const reasons = [
      ...root.querySelectorAll('[data-testid="limits-dials-reason"]'),
    ].map((node) => node.textContent?.trim() ?? '');
    expect(reasons.some((text) => text.includes('No usage source'))).toBe(true);
    expect(reasons.some((text) => text.includes('Usage not tracked'))).toBe(true);
    expect(root.textContent).not.toMatch(/[0-9]+%/);
    expect(root.querySelector('ptah-meter')).toBeNull();
    // No window is readable, so the control must not promise "0 in total".
    const names = [
      ...root.querySelectorAll('[data-testid="limit-cell-disclose"]'),
    ].map((node) => node.getAttribute('aria-label') ?? '');
    // No window is readable, so no control may promise "0 in total".
    expect(names.every((name) => !name.includes('0 in total'))).toBe(true);
    expect(
      names.some((name) => name.startsWith('Show the plan limit detail of')),
    ).toBe(true);
  });

  it('counts the readable windows in the disclose name', () => {
    const root = render({
      owner: agy,
      status: 'available',
      windowSetEstablished: true,
      ownerEvidence: [],
      windows: [{ ...hourly, used: { kind: 'percent', percent: 40 } }],
    });
    const name = root
      .querySelector('[data-testid="limit-cell-disclose"]')
      ?.getAttribute('aria-label');
    expect(name).toBe(
      'Show every plan limit window of Antigravity (subscription) (#c41e), 1 in total',
    );
  });

  it('keeps the full provider name reachable when the cell clips it', () => {
    const root = render({
      owner: agy,
      status: 'available',
      windowSetEstablished: true,
      ownerEvidence: [],
      windows: [{ ...hourly, used: { kind: 'percent', percent: 40 } }],
    });
    const foot = root.querySelector('[data-testid="limit-cell-name"]');
    // The visible text is the short name, so the full name has to stay on the
    // tooltip and on the accessible name.
    expect(foot?.getAttribute('aria-label')).toBe(
      'Antigravity (subscription) (#c41e)',
    );
    expect(foot?.querySelector('.cell-name')?.textContent?.trim()).toBe('Antigravity');
  });

  it('shows the reader-failure reason as a visible line and no meter', () => {
    const root = render({
      owner: grok,
      status: 'cli-unavailable',
      statusReason: 'cli-timeout',
      source: 'cli-command',
      windowSetEstablished: false,
      ownerEvidence: [],
      windows: [],
    });
    expect(root.textContent).toContain('Grok CLI did not respond in time');
    expect(root.querySelector('ptah-meter')).toBeNull();
  });

  it('keeps both family pairs in one track with compact segmented detail rows', () => {
    const family = (group: string, weekly: number, fiveHour: number): PlanLimitWindow[] => {
      const base = { ...hourly, group, resetsAt: now + 86_400_000, usedSource: 'provider-unofficial', resetSource: 'provider-unofficial' } as const;
      return [
        { ...base, key: 'weekly', kind: 'weekly', label: group + ' · Weekly', used: { kind: 'percent', percent: weekly } },
        { ...base, label: group + ' · 5 Hour', used: { kind: 'percent', percent: fiveHour } },
      ];
    };
    const root = renderOpen({
      owner: agy, status: 'available', windowSetEstablished: true, ownerEvidence: [],
      windows: [...family('Gemini Models', 72, 1), ...family('Claude and GPT models', 0, 0)],
    });
    expect(root.querySelector('.cell-wide')).toBeNull();
    expect(root.querySelector('[data-testid="limit-detail-owner"]')).toBeNull();
    const tile = root.querySelectorAll('[data-testid="limit-cell"]').item(0);
    expect([...tile.querySelectorAll('.family-row')].map(row => row.querySelectorAll('.gauge').length)).toEqual([2, 2]);
    const panel = tile.querySelectorAll('[data-testid="limit-detail"]').item(0);
    expect([...panel.querySelectorAll('.caption')].map(node => node.textContent)).toEqual([
      'Gemini Models', 'Claude and GPT models',
    ]);
    // One source for every row: the panel names it once, beside the provider.
    expect(panel.querySelector('[data-testid="limit-panel-source"]')?.textContent).toBe('Unofficial');
    expect(panel.querySelectorAll('[data-testid="limit-reset-head"]')).toHaveLength(1);
    const rows = panel.querySelectorAll('[data-testid="limit-stat-row"]');
    expect(rows).toHaveLength(4);
    expect([...rows].map(row => row.querySelectorAll('i[data-on]').length)).toEqual([7, 1, 0, 0]);
    rows.forEach((row, index) => {
      expect(row.getAttribute('data-state')).toBe('unconfirmed');
      expect(row.querySelectorAll('.segs i')).toHaveLength(10);
      // Assistive text keeps what the short row leaves out.
      const spoken = row.querySelector('.sr-only')?.textContent ?? '';
      expect(spoken).toContain(index % 2 ? '5 Hour' : 'Weekly');
      expect(spoken).toMatch(/Resets? .+Unofficial/);
      const visible = row.querySelectorAll('[aria-hidden="true"]');
      expect(visible).toHaveLength(4);
      expect(row.querySelector('.source')).toBeNull();
      expect(visible.item(0).textContent).toBe(index % 2 ? '5 Hour' : 'Weekly');
      expect([...visible].map(node => node.textContent).join(' ')).not.toMatch(/Gemini Models|Claude and GPT models/);
      expect(row.querySelector('button, a, [tabindex]')).toBeNull();
    });
  });

  it('keeps the source on each row when the rows differ', () => {
    const root = renderOpen({
      owner: agy, status: 'available', windowSetEstablished: true, ownerEvidence: [],
      windows: [
        hourly,
        { ...hourly, key: 'weekly', kind: 'weekly', label: 'Weekly', usedSource: 'provider-unofficial', resetSource: 'provider-unofficial' },
      ],
    });
    const panel = root.querySelector('[data-testid="limit-detail"]');
    expect(panel?.querySelector('[data-testid="limit-panel-source"]')).toBeNull();
    const sources = [...(panel?.querySelectorAll('.source') ?? [])].map(node => node.textContent);
    expect(sources).toHaveLength(2);
    expect(new Set(sources).size).toBe(2);
  });

  it('shows every reported Antigravity window, grouped by model family', () => {
    const gemini: PlanLimitWindow = {
      ...hourly,
      key: 'other:gemini-5h',
      kind: 'other',
      label: '5h',
      group: ' Gemini models ',
    };
    const geminiWeekly: PlanLimitWindow = {
      ...gemini,
      key: 'other:gemini-weekly',
      label: 'Week',
    };
    const others: PlanLimitWindow = {
      ...gemini,
      key: 'other:claude-5h',
      group: 'Claude and GPT models',
    };
    const othersWeekly: PlanLimitWindow = {
      ...others, key: 'other:claude-weekly', label: 'Week',
    };
    const legacy: PlanLimitWindow = {
      ...hourly,
      key: 'other:legacy',
      kind: 'other',
      label: 'Gemini models · 5-hour',
    };
    const malformed = { ...gemini };
    Reflect.set(malformed, 'group', 42);
    const base = {
      owner: agy,
      status: 'available',
      windowSetEstablished: true,
      ownerEvidence: [],
      source: 'cli-command',
    } as const;
    for (const windows of [
      [gemini, geminiWeekly, others, othersWeekly],
      [legacy, hourly],
      [malformed, others],
    ]) {
      const root = renderOpen({ ...base, windows });
      const tile = root.querySelectorAll('[data-testid="limit-cell"]')[0];
      expect(tile.querySelectorAll('.gauge')).toHaveLength(windows.length);
      expect(tile.querySelectorAll('.stat-row[data-window-key]')).toHaveLength(windows.length);
      // Families stand side by side in a full-row card, so the section stays short.
      expect(tile.querySelector('.cell')?.hasAttribute('data-wide')).toBe(tile.querySelectorAll('.family-row').length > 1);
      if (windows.includes(othersWeekly)) {
        expect(tile.querySelector('.cell')?.hasAttribute('data-wide')).toBe(true);
        const families = [...tile.querySelectorAll('.family-row')];
        expect(families.map(row => row.getAttribute('data-family'))).toEqual([
          'Gemini models', 'Claude and GPT models',
        ]);
        for (const row of families) {
          expect([...row.querySelectorAll('.gauge-cap')].map(cap => cap.textContent))
            .toEqual(['5h', '7d']);
        }
      }
      TestBed.resetTestingModule();
    }
  });

  it('heads two families that share a window key with their own lines', () => {
    const root = renderOpen({
      owner: agy,
      status: 'available',
      source: 'cli-command',
      windowSetEstablished: true,
      ownerEvidence: [],
      windows: [
        { ...hourly, group: 'Gemini Models', label: 'Gemini 5h' },
        {
          ...hourly,
          group: 'Claude and GPT models',
          label: 'Claude and GPT 5h',
        },
      ],
    });
    const headings = [...root.querySelectorAll('.fam-label')].map((node) =>
      node.textContent?.trim(),
    );
    expect(headings.slice(0, 2)).toEqual([
      'Gemini Models',
      'Claude and GPT models',
    ]);
  });

  it('shows an unconfirmed reading plainly, without a "?" mark', () => {
    const root = renderOpen({
      owner: agy,
      status: 'available',
      windowSetEstablished: true,
      ownerEvidence: [],
      windows: [{ ...hourly, used: { kind: 'percent', percent: 3.4 } }],
    });
    const row = root.querySelector('.gauge');
    expect(row?.textContent).not.toContain('?');
    expect(row?.querySelector('.dial-value')?.textContent?.trim()).toBe('3');
    // Not confirmed reads as a dashed track, not as a sixth colour.
    expect(row?.getAttribute('data-state')).toBe('unconfirmed');
    expect(row?.getAttribute('aria-label')).toContain('not confirmed');
  });

  it('shows only the specific reason when there is no open session', () => {
    const root = render({
      owner: ollama,
      status: 'service-unavailable',
      unavailableReason: 'no-open-session',
      windowSetEstablished: false,
      ownerEvidence: [],
      windows: [],
    });
    const reasons = [
      ...root.querySelectorAll('[data-testid="limits-dials-reason"]'),
    ].map((node) => node.textContent?.toLowerCase() ?? '');
    expect(reasons.some((text) => text.includes('no open session'))).toBe(true);
    expect(root.textContent).not.toMatch(
      /Unavailable|Plan usage could not be read/,
    );
    expect(root.querySelector('ptah-meter')).toBeNull();
  });

  it('keeps an amount window readable as used of limit in the tooltip', () => {
    const root = renderOpen({
      owner: ollama,
      status: 'available',
      windowSetEstablished: true,
      ownerEvidence: [],
      windows: [
        {
          ...hourly,
          used: { kind: 'amount', amount: 12, limit: 40, unit: 'requests' },
        },
      ],
    });
    const row = root.querySelector('.gauge');
    // The compact face shows one number; the full amount is in the tooltip,
    // which `ptahTooltip` also opens on focus.
    expect(row?.querySelector('.dial-value')?.textContent?.trim()).toBe('30');
    expect(row?.getAttribute('data-state')).toBe('unconfirmed');
    expect(root.querySelector('[data-provider-id]')?.textContent).toBeDefined();
  });

  it('shows a single plain ring and a dash for unknown window usage', () => {
    const root = renderOpen({
      owner: ollama,
      status: 'available',
      windowSetEstablished: true,
      ownerEvidence: [],
      windows: [{ ...hourly, used: undefined }],
    });
    const row = root.querySelector('.gauge');
    expect(row?.closest('.cell')?.querySelectorAll('.ring-track')).toHaveLength(1);
    expect(row?.getAttribute('data-window-key')).toBe('five_hour');
    expect(row?.querySelector('.dial-value')?.textContent?.trim()).toBe('—');
    // An unknown reading draws no arc: not a full ring and not an empty one.
    expect(row?.querySelector('.ring-arc')).toBeNull();
    expect(row?.getAttribute('aria-label')).toContain('usage unknown');
    expect(root.textContent).not.toMatch(/0%/);
    expect(root.querySelector('ptah-meter')).toBeNull();
  });
});
