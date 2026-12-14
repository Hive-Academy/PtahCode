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

describe('InspectorLimitsLanesComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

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
    expect(root.querySelectorAll('ptah-provider-lane-limit-tile')).toHaveLength(
      2,
    );
    expect(root.querySelectorAll('section')).toHaveLength(1);
    expect(root.querySelector('select, button')).toBeNull();
    expect(root.textContent).toContain('Usage not tracked');
    expect(root.querySelector('ptah-lane-usage-tile')).toBeNull();
  });

  it('keeps Claude first in one section and aligns provider source lines', () => {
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
    // TASK_2026_2460 C2: every provider row renders the shared card, so the
    // source badge each row shows is the card's, not a hand-written chip.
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
    const providers = [
      ...root.querySelectorAll('ptah-provider-lane-limit-tile'),
    ];
    expect(providers).toHaveLength(2);
    expect(providers[0].textContent).toContain('Claude');
    expect(providers[1].textContent).toContain('Codex');
    // The dense card writes its source as plain footer text, not as a badge.
    expect(
      providers.map((row) =>
        row
          .querySelector('[data-testid="plan-limit-source"]')
          ?.textContent?.trim(),
      ),
    ).toEqual(['Provider API', 'Provider API']);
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
      const row = (fixture.nativeElement as HTMLElement).querySelector(
        'ptah-provider-lane-limit-tile',
      );
      return row?.textContent ?? '';
    };
    const codex = render('codex-owner');
    expect(codex).toContain('Codex');
    expect(codex).toContain('12%');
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
      ...(fixture.nativeElement as HTMLElement).querySelectorAll(
        'ptah-provider-lane-limit-tile',
      ),
    ];
  };

  it('shows a Claude lane on the session account once, not twice', () => {
    const rows = renderRows(claude);
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('81%');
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

  function render(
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
    return fixture.nativeElement as HTMLElement;
  }

  afterEach(() => TestBed.resetTestingModule());

  it('shows Ollama Cloud at limit with exact 100% and a 0% window', () => {
    const root = render({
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
    for (const provider of root.querySelectorAll(
      'ptah-provider-lane-limit-tile',
    )) {
      expect(
        provider
          .querySelector('[data-testid="plan-limit-status"]')
          ?.textContent?.trim(),
      ).toBe('At limit');
      expect(provider.textContent).toContain('2b78');
      expect(
        provider
          .querySelector('[data-testid="plan-limit-source"]')
          ?.textContent?.trim(),
      ).toBe('Official');
      // The pinned headline repeats one row, so read the "All windows" list only.
      const meters = [
        ...provider.querySelectorAll<HTMLElement>(
          '.plan-limit-pools [role="meter"]',
        ),
      ];
      expect(
        meters.map((meter) => meter.getAttribute('aria-valuenow')),
      ).toEqual(['0', '100']);
      expect(meters[1].getAttribute('aria-valuetext')).toBe(
        '100% used, 0% left',
      );
      expect(meters[1].getAttribute('aria-label')).toMatch(
        /Monthly allowance: 100% used.*At limit.*Resets in 10m/,
      );
      expect(provider.textContent).not.toContain('?');
    }
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Refresh failed',
    );
  });

  it('shows the signed-out reason for owned Grok as usage only, with no meter or invented percent', () => {
    const root = render({
      owner: grok,
      status: 'no-usage-source',
      statusReason: 'cli-not-signed-in',
      windowSetEstablished: false,
      ownerEvidence: [],
      windows: [],
    });
    const session = root.querySelector('ptah-provider-lane-limit-tile');
    // The usage body states the reason once; no second notice line repeats it.
    expect(
      session
        ?.querySelector('[data-testid="plan-limit-usage-reason"]')
        ?.textContent?.trim(),
    ).toBe('Sign in to the Grok CLI (run grok login)');
    expect(
      session?.querySelector('[data-testid="plan-limit-notice"]'),
    ).toBeNull();
    // Design-spec §1.1: "Usage only" is the Zone 2 state label now, in the
    // same slot where a limit card shows "Near limit"; the body below it
    // carries the reason instead of a one-line digest (§1.2).
    expect(
      session?.querySelector('[data-testid="plan-limit-status"]')?.textContent,
    ).toContain('Usage only');
    expect(
      session?.querySelector('[data-testid="plan-limit-usage-only"]'),
    ).not.toBeNull();
    expect(session?.textContent).not.toMatch(/No usage source|[0-9]+%/i);
    expect(root.querySelector('ptah-meter')).toBeNull();
  });

  it('keeps the generic no-source wording for a Grok CLI store without an open session and untracked for an unowned lane', () => {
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
    const [session, lane] = root.querySelectorAll(
      'ptah-provider-lane-limit-tile',
    );
    expect(session.textContent).toContain('No usage source');
    expect(session.textContent).not.toMatch(/No open session|[0-9]+%/i);
    expect(lane.textContent).toContain('Usage not tracked');
    expect(lane.textContent).not.toContain('No usage source');
    expect(root.querySelector('ptah-meter')).toBeNull();
  });

  it('shows the reader-failure reason as a visible notice and no meter', () => {
    const root = render({
      owner: grok,
      status: 'cli-unavailable',
      statusReason: 'cli-timeout',
      source: 'cli-command',
      windowSetEstablished: false,
      ownerEvidence: [],
      windows: [],
    });
    const session = root.querySelector('ptah-provider-lane-limit-tile');
    expect(
      session?.querySelector('[data-testid="plan-limit-notice"]')?.textContent,
    ).toContain('Grok CLI did not respond in time');
    expect(root.querySelector('ptah-meter')).toBeNull();
  });

  it('always shows both Antigravity pools and every reported window, grouped by pool', () => {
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
      [gemini, geminiWeekly, others],
      [legacy, hourly],
      [malformed, others],
    ]) {
      const session = render({ ...base, windows }).querySelector(
        'ptah-provider-lane-limit-tile',
      );
      const headings = [
        ...(session?.querySelectorAll(
          '[data-testid="plan-limit-pool-heading"]',
        ) ?? []),
      ].map((node) => node.textContent?.trim());
      expect(headings.slice(0, 2)).toEqual([
        expect.stringMatching(/^Gemini/i),
        'Claude and GPT models',
      ]);
      const real = [
        ...(session?.querySelectorAll('[data-testid="plan-limit-row"]') ?? []),
      ].filter((row) => row.getAttribute('data-state') !== 'placeholder');
      // The worst window shows twice: the pinned headline and the hidden "All
      // windows" list, which stays in the DOM.
      expect(real).toHaveLength(windows.length + 1);
      TestBed.resetTestingModule();
    }
  });

  it('keeps distinct reported pools that share a window key', () => {
    const root = render({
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
    const session = root.querySelector('ptah-provider-lane-limit-tile');
    const headings = [
      ...(session?.querySelectorAll(
        '[data-testid="plan-limit-pool-heading"]',
      ) ?? []),
    ];
    const rows = [
      ...(session?.querySelectorAll('[data-testid="plan-limit-row"]') ?? []),
    ];
    expect(headings.map((node) => node.textContent?.trim())).toEqual([
      'Gemini Models',
      'Claude and GPT models',
    ]);
    // Each pool still accounts for the weekly window it did not report; the
    // second pass folds that unread window into one muted line per pool
    // instead of a row of empty track and dash.
    // The worst window shows twice: the pinned headline and the hidden "All
    // windows" list, which stays in the DOM.
    expect(
      rows.map(
        (row) =>
          row.querySelector('[data-testid="plan-limit-row-label"]')
            ?.textContent,
      ),
    ).toEqual(['Gemini 5h · Gemini', 'Gemini 5h', 'Claude and GPT 5h']);
    expect(rows.map((row) => row.getAttribute('data-state'))).toEqual([
      expect.not.stringMatching('placeholder'),
      expect.not.stringMatching('placeholder'),
      expect.not.stringMatching('placeholder'),
    ]);
    expect(
      new Set(rows.map((row) => row.getAttribute('data-row-id'))).size,
    ).toBe(2);
    const folded = [
      ...(session?.querySelectorAll('[data-testid="plan-limit-unreadable"]') ??
        []),
    ];
    expect(folded.map((node) => node.textContent?.trim())).toEqual([
      '1 window with no reading',
      '1 window with no reading',
    ]);
    expect(folded[0].getAttribute('aria-label')).toContain(
      'Weekly: No reading',
    );
  });

  it('shows an unconfirmed reading plainly, without a "?" mark', () => {
    const root = render({
      owner: agy,
      status: 'available',
      windowSetEstablished: true,
      ownerEvidence: [],
      windows: [{ ...hourly, used: { kind: 'percent', percent: 3.4 } }],
    });
    const row = root.querySelector<HTMLElement>(
      '[data-testid="plan-limit-row"]:not([data-state="placeholder"])',
    );
    expect(row?.textContent).not.toContain('?');
    expect(
      row
        ?.querySelector('[data-testid="plan-limit-row-value"]')
        ?.textContent?.trim(),
    ).toBe('3%');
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
    const session = root.querySelector('ptah-provider-lane-limit-tile');
    const notices =
      session?.querySelectorAll('[data-testid="plan-limit-notice"]') ?? [];
    expect(notices).toHaveLength(1);
    expect(notices[0].textContent?.toLowerCase()).toContain('no open session');
    expect(session?.textContent).not.toMatch(
      /Unavailable|Plan usage could not be read/,
    );
    expect(root.querySelector('ptah-meter')).toBeNull();
  });

  it('shows an amount window as used / limit', () => {
    const root = render({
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
    const row = root.querySelector('[data-testid="plan-limit-row"]');
    const meter = row?.querySelector('[role="meter"]');
    expect(row?.textContent).toContain('12 / 40 requests');
    expect(meter?.getAttribute('aria-valuenow')).toBe('30');
    expect(meter?.getAttribute('aria-valuetext')).toBe(
      '12 / 40 requests used, 28 requests left',
    );
  });

  it('folds a window with unknown usage into one line, never 0%', () => {
    const root = render({
      owner: ollama,
      status: 'available',
      windowSetEstablished: true,
      ownerEvidence: [],
      windows: [{ ...hourly, used: undefined }],
    });
    // Second pass: an unread window draws no bar, no dash and no row of its
    // own. The pool states the count and names the window for a reader.
    expect(root.querySelector('[data-testid="plan-limit-row"]')).toBeNull();
    const folded = root.querySelector('[data-testid="plan-limit-unreadable"]');
    expect(folded?.textContent?.trim()).toBe('1 window with no reading');
    expect(folded?.getAttribute('aria-label')).toMatch(/5 hours: No reading/);
    expect(root.textContent).not.toMatch(/0%/);
    expect(root.querySelector('ptah-meter')).toBeNull();
  });
});
