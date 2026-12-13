import { signal, type WritableSignal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  AppStateManager,
  AuthStateService,
  ModelStateService,
  PlanLimitsStore,
} from '@ptah-extension/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import type { PlanLimitOwnerSnapshot, PlanLimitsSnapshot } from '@ptah-extension/shared';
import { windowFixture } from '../provider-account-card/provider-account-test.fixtures';
import { PlanLimitsPanelComponent } from './plan-limits-panel.component';
import { refreshFailedNotice } from './refresh-failed-notice';

const NOW = Date.UTC(2026, 10, 18, 12);

function owner(
  providerId: string,
  label: string,
  overrides: Partial<PlanLimitOwnerSnapshot> = {},
  fingerprint = '0123456789abcdef',
): PlanLimitOwnerSnapshot {
  return {
    owner: { key: `${providerId}#account:${fingerprint}`, providerId, identityKind: 'account', label },
    status: 'available',
    windowSetEstablished: true,
    windows: [],
    ownerEvidence: [],
    ...overrides,
  };
}

const snapshotOf = (...owners: PlanLimitOwnerSnapshot[]): PlanLimitsSnapshot => ({
  generatedAt: NOW,
  owners,
  sessionOwners: {},
});

interface FakeStore {
  snapshot: WritableSignal<PlanLimitsSnapshot | null>;
  loading: WritableSignal<boolean>;
  loadError: WritableSignal<boolean>;
  now: WritableSignal<number>;
  load: jest.Mock;
}

describe('PlanLimitsPanelComponent', () => {
  let store: FakeStore;
  let providerId: WritableSignal<string>;
  let appState: { setCurrentView: jest.Mock; openSettingsTab: jest.Mock };
  let fixture: ComponentFixture<PlanLimitsPanelComponent>;
  let currentModel: WritableSignal<string>;
  let activeTab: WritableSignal<{ overrideModel?: string; sessionModel?: string } | null>;

  function render(snapshot: PlanLimitsSnapshot | null, model = ''): HTMLElement {
    store = {
      snapshot: signal(snapshot),
      loading: signal(false),
      loadError: signal(false),
      now: signal(NOW),
      load: jest.fn().mockResolvedValue(undefined),
    };
    providerId = signal('anthropic');
    currentModel = signal(model);
    activeTab = signal(null);
    appState = { setCurrentView: jest.fn(), openSettingsTab: jest.fn() };
    TestBed.configureTestingModule({
      imports: [PlanLimitsPanelComponent],
      providers: [
        { provide: PlanLimitsStore, useValue: store },
        { provide: AuthStateService, useValue: { activeProviderId: providerId } },
        { provide: AppStateManager, useValue: appState },
        { provide: ModelStateService, useValue: { currentModel } },
        { provide: TabManagerService, useValue: { activeTab } },
      ],
    });
    fixture = TestBed.createComponent(PlanLimitsPanelComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const textOf = (el: Element | null | undefined) =>
    el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const cards = (el: HTMLElement) =>
    Array.from(el.querySelectorAll<HTMLElement>('[data-testid="provider-limit-card"]'));

  it('puts the selected provider first, then others, and chips for no readings', () => {
    const el = render(
      snapshotOf(
        owner('openai-codex', 'Codex', { windows: [windowFixture({ key: 'other:c' })] }),
        owner('anthropic', 'Claude', { windows: [windowFixture()] }),
        owner('cursor', 'Cursor'),
      ),
    );
    const list = cards(el);
    expect(list.map((card) => card.dataset['provider'])).toEqual(['anthropic', 'openai-codex']);
    expect(textOf(list[0])).toContain('Selected');
    expect(textOf(list[1])).not.toContain('Selected');
    expect(el.querySelectorAll('[data-testid="provider-limit-chip"]')).toHaveLength(1);
    const chips = el.querySelector('[data-testid="plan-limits-chips"]');
    expect(textOf(chips?.querySelector('h3') ?? null)).toBe('Without usage readings 1');
    expect(textOf(el.querySelector('[data-testid="plan-limits-chips-count"]'))).toBe('1');
    expect(chips?.querySelectorAll('ul > li [data-testid="provider-limit-chip"]')).toHaveLength(1);
  });

  it.each(['none', 'anthropic', 'openai-codex'])(
    'shows an unresolved Claude owner as No recent reading alongside %s',
    (otherProvider) => {
      const unresolved = owner('anthropic', 'Claude identity unavailable (no email)', {
        owner: {
          key: 'anthropic#unknown:0123456789abd525',
          providerId: 'anthropic',
          identityKind: 'unknown',
          label: 'Claude identity unavailable (no email)',
        },
        unknownReason: 'missing-account-email',
        status: 'service-unavailable',
        unavailableReason: 'no-open-session',
        windowSetEstablished: false,
      });
      const reading = owner(otherProvider, 'Account with usage', {
        status: 'stale',
        windows: [windowFixture()],
      });
      const el = render(
        otherProvider === 'none' ? snapshotOf(unresolved) : snapshotOf(unresolved, reading),
      );

      const unresolvedCard = cards(el).find((card) =>
        textOf(card).includes('Claude identity unavailable'),
      );
      expect(unresolvedCard).toBeDefined();
      expect(textOf(unresolvedCard?.querySelector('[data-testid="plan-limit-updated"]'))).toBe(
        'No recent reading',
      );
      expect(textOf(unresolvedCard).match(/No recent reading/g)).toHaveLength(1);
      expect(unresolvedCard?.querySelector('[data-badge="selected"]')).toBeNull();
      const selected = el.querySelector('[data-badge="selected"]');
      if (otherProvider === 'anthropic') {
        expect(textOf(selected?.closest('[data-testid="provider-limit-card"]'))).toContain(
          'Claude (subscription)',
        );
      } else {
        expect(selected).toBeNull();
      }
    },
  );

  it('counts current near-limit owners and still shows last-known readings on their cards', () => {
    const el = render(snapshotOf(
      owner('anthropic', 'Claude', { windows: [windowFixture()] }),
      owner('openai-codex', 'Codex', {
        status: 'service-unavailable',
        unavailableReason: 'no-open-session',
        windows: [windowFixture()],
      }),
    ));

    expect(textOf(cards(el)[1])).toContain('Last known: near limit');
    expect(textOf(el)).toContain('1 near limit');
    expect(textOf(el)).not.toContain('2 near limit');
  });

  it('keeps reported Grok quota windows visible and shows the session-less Grok owner as usage only', () => {
    const el = render(snapshotOf(
      owner('grok', 'Grok CLI', {
        status: 'no-usage-source',
        unavailableReason: 'no-open-session',
        windowSetEstablished: false,
      }),
      owner('grok', 'Grok account', {
        source: 'provider-api',
        readAt: NOW,
        windows: [
          windowFixture({ key: 'other:first' }),
          windowFixture({ key: 'other:second' }),
        ],
      }, 'fedcba9876543210'),
    ));
    providerId.set('grok');
    fixture.detectChanges();

    const [grok] = cards(el);
    expect(grok.dataset['provider']).toBe('grok');
    expect(textOf(grok)).toContain('Selected');
    expect(grok.querySelector('[role="meter"]')).not.toBeNull();
    expect(el.querySelectorAll('[data-testid="provider-limit-chip"]')).toHaveLength(0);
    const usageOnly = cards(el).find((card) => card.querySelector('[data-testid="plan-limit-usage-only"]'));
    expect(textOf(usageOnly)).toContain('Usage only');
    expect(usageOnly?.querySelector('[role="meter"]')).toBeNull();
    expect(cards(el).at(-1)).toBe(usageOnly);
  });

  it('shows both Antigravity pools with four meters, stacked at one card width', () => {
    const agy = (group: string, key: 'five_hour' | 'weekly', percent: number) =>
      windowFixture({
        key,
        kind: key,
        group,
        label: key === 'five_hour' ? '5 Hour' : 'Weekly',
        used: { kind: 'percent', percent },
        usedSource: 'provider-unofficial',
        resetSource: 'provider-unofficial',
        lastResetAt: undefined,
      });
    const el = render(snapshotOf(owner('antigravity', 'Antigravity', {
      source: 'provider-cli',
      readAt: NOW,
      windows: [
        agy('Claude and GPT models', 'weekly', 100),
        agy('Gemini Models', 'weekly', 36),
        agy('Claude and GPT models', 'five_hour', 0),
        agy('Gemini Models', 'five_hour', 4),
      ],
    })));
    const [card] = cards(el);
    // D7: a two-pool card is one grid column like every sibling; the pools
    // stack so their bars stay on one scan column.
    expect(card.classList).not.toContain('plan-limit-card--wide');
    expect(Array.from(card.querySelectorAll('[data-testid="plan-limit-pool-heading"]')).map(textOf)).toEqual([
      'Gemini Models',
      'Claude and GPT models',
    ]);
    expect(card.querySelectorAll('[role="meter"]')).toHaveLength(4);
    expect(textOf(card)).not.toContain('more in Details');
    expect(textOf(card.querySelector('[data-testid="plan-limit-status"]'))).toBe('Claude and GPT at limit');
  });

  it('orders cards: selected, at limit, near limit, available, usage only last', () => {
    const el = render(snapshotOf(
      owner('grok', 'Grok', { status: 'no-usage-source' }),
      owner('openai-codex', 'Codex', { windows: [windowFixture({ used: { kind: 'percent', percent: 40 } })] }),
      owner('kimi', 'Kimi', { windows: [windowFixture({ used: { kind: 'percent', percent: 100 } })] }),
      owner('zai', 'Zai', { windows: [windowFixture()] }),
      owner('anthropic', 'Claude', { windows: [windowFixture({ used: { kind: 'percent', percent: 10 } })] }),
    ));
    expect(cards(el).map((card) => card.dataset['provider'])).toEqual([
      'anthropic', 'kimi', 'zai', 'openai-codex', 'grok',
    ]);
  });

  it('follows the persisted provider selection and loads for it', () => {
    const el = render(
      snapshotOf(
        owner('anthropic', 'Claude', { windows: [windowFixture()] }),
        owner('openai-codex', 'Codex', { windows: [windowFixture({ key: 'other:c' })] }),
      ),
    );
    providerId.set('openai-codex');
    fixture.detectChanges();
    expect(cards(el)[0]?.dataset['provider']).toBe('openai-codex');
    expect(store.load).toHaveBeenLastCalledWith({ providerId: 'openai-codex' });
  });

  it('reports a missing selected reading and incomplete discovery', () => {
    const el = render({
      ...snapshotOf(owner('other', 'Other', { windows: [windowFixture()] })),
      discoveryIncomplete: true,
    });
    expect(textOf(el)).toContain('No usage reading returned for the selected provider');
    expect(textOf(el)).toContain('Provider discovery is incomplete');
  });

  it('shows the amount of an accounting-only owner', () => {
    const el = render(
      snapshotOf(
        owner('other', 'Accounting', {
          localUsage: {
            kind: 'local-usage',
            label: 'Activity',
            tokens: 0,
            estimatedCostUsd: 0,
            requests: 185,
            source: 'provider-api',
            observedAt: NOW,
          },
        }),
      ),
    );
    expect(textOf(el)).toContain('Requests');
    expect(textOf(el)).toContain('185');
  });

  it('summarizes reached and near limits in the header', () => {
    const el = render(
      snapshotOf(
        owner('anthropic', 'Claude', { windows: [windowFixture({ used: { kind: 'percent', percent: 100 } })] }),
        owner('openai-codex', 'Codex', { windows: [windowFixture({ key: 'other:c' })] }),
      ),
    );
    const summary = textOf(el.querySelector('[data-testid="plan-limits-summary"]'));
    expect(summary).toContain('1 limit reached');
    expect(summary).toContain('1 near limit');
  });

  // Review fix: an owner-level hit counts as reached and ranks the card first.
  it('counts and ranks an owner-level limit hit with healthy windows', () => {
    const el = render(
      snapshotOf(
        owner('openai-codex', 'Codex', { windows: [windowFixture({ used: { kind: 'percent', percent: 10 } })] }),
        owner('kimi', 'Kimi', {
          windows: [windowFixture({ used: { kind: 'percent', percent: 10 } })],
          ownerEvidence: [{ source: 'stream-event', observedAt: NOW - 60_000, resetsAt: NOW + 3_600_000 }],
        }),
      ),
    );
    expect(textOf(el.querySelector('[data-testid="plan-limits-summary"]'))).toContain('1 limit reached');
    expect(cards(el).map((card) => card.dataset['provider'])).toEqual(['kimi', 'openai-codex']);
  });

  // Review fix: a usage-only owner with an active hit counts and ranks as at limit.
  it('counts, ranks and renders an owner-level hit on a usage-only card', () => {
    const el = render(
      snapshotOf(
        owner('openai-codex', 'Codex', { windows: [windowFixture({ used: { kind: 'percent', percent: 10 } })] }),
        owner('grok', 'Grok', {
          status: 'no-usage-source',
          ownerEvidence: [{ source: 'stream-event', observedAt: NOW - 60_000, resetsAt: NOW + 3_600_000 }],
        }),
      ),
    );
    expect(textOf(el.querySelector('[data-testid="plan-limits-summary"]'))).toContain('1 limit reached');
    expect(cards(el).map((card) => card.dataset['provider'])).toEqual(['grok', 'openai-codex']);
    const [grok] = cards(el);
    expect(textOf(grok.querySelector('[data-testid="plan-limit-status"]'))).toBe('At limit');
    expect(textOf(grok.querySelector('[data-testid="plan-limit-notice"]'))).toBe('Limit hit - window unknown');
    expect(grok.querySelector('[data-testid="plan-limit-usage-only"]')).not.toBeNull();
  });

  it('keeps readings and shows a relative refresh failure', () => {
    const el = render(snapshotOf(owner('anthropic', 'Claude', { windows: [windowFixture()] })));
    expect(el.querySelector('[data-testid="plan-limits-refresh"]')).toBeNull();
    store.loadError.set(true);
    fixture.detectChanges();
    const notice = textOf(el.querySelector('[data-testid="refresh-failed"]'));
    expect(notice).toContain('Refresh failed');
    expect(notice).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(cards(el)).toHaveLength(1);
  });

  it('uses state panels for loading, first failure and empty responses', () => {
    const el = render(null);
    store.loading.set(true);
    fixture.detectChanges();
    expect(el.querySelector('[aria-busy="true"]')).not.toBeNull();
    const loading = el.querySelector('[data-testid="plan-limits-loading"]');
    expect(loading).not.toBeNull();
    // §1: the skeleton promises the zones the real card has — header lines,
    // the metric, body rows — and nothing it no longer has. Every block is a
    // ptah-skeleton; the ui-class-audit blocks a raw DaisyUI class here.
    const slot = loading?.firstElementChild;
    expect(slot?.querySelectorAll('ptah-skeleton')).toHaveLength(3);
    expect(slot?.querySelector('.w-24 .skeleton.h-4')).not.toBeNull();
    store.loading.set(false);
    store.loadError.set(true);
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    const buttons = Array.from(el.querySelectorAll('button')).map((button) => textOf(button));
    expect(buttons).toEqual(['Retry']);
    el.querySelector('button')?.click();
    expect(store.load).toHaveBeenCalled();
    store.loadError.set(false);
    store.snapshot.set(snapshotOf());
    fixture.detectChanges();
    expect(textOf(el)).toContain('No plan limits yet');
  });

  it('routes the card actions through app state', () => {
    const el = render(
      snapshotOf(
        owner('anthropic', 'Selected', {
          status: 'service-unavailable',
          unavailableReason: 'no-open-session',
        }),
      ),
    );
    el.querySelector<HTMLButtonElement>('[data-testid="plan-limit-action"]')?.click();
    expect(appState.setCurrentView).toHaveBeenCalledWith('chat');
  });
  // Review fix: the selected card takes the chat model's pool from the host.
  describe('active pool from the selected chat model', () => {
    const agy = (group: string, percent: number, kind: 'five_hour' | 'weekly') =>
      windowFixture({
        key: kind,
        kind,
        group,
        label: kind === 'weekly' ? 'Weekly' : '5 Hour',
        used: { kind: 'percent', percent },
        usedSource: 'provider-unofficial',
        resetSource: 'provider-unofficial',
      });
    const agyOwner = () =>
      owner('antigravity', 'Antigravity', {
        windows: [
          agy('Gemini Models', 10, 'weekly'),
          agy('Gemini Models', 5, 'five_hour'),
          agy('Claude and GPT models', 100, 'weekly'),
          agy('Claude and GPT models', 100, 'five_hour'),
        ],
      });

    it('marks the Gemini pool in use and does not headline Claude/GPT', () => {
      const el = render(snapshotOf(agyOwner()), 'gemini-2.5-pro');
      providerId.set('antigravity');
      fixture.detectChanges();
      const card = cards(el).find((entry) => entry.dataset['provider'] === 'antigravity');
      expect(card?.querySelectorAll('[data-badge="in-use"]')).toHaveLength(1);
      expect(textOf(card)).not.toContain('Claude and GPT at limit');
    });

    it('keeps the scoped headline for an unknown model', () => {
      const el = render(snapshotOf(agyOwner()), 'unknown-model');
      providerId.set('antigravity');
      fixture.detectChanges();
      const card = cards(el).find((entry) => entry.dataset['provider'] === 'antigravity');
      expect(card?.querySelector('[data-badge="in-use"]')).toBeNull();
      expect(textOf(card)).toContain('Claude and GPT at limit');
    });

    // Review fix: the chat picker stores a per-tab override and leaves the
    // global model unchanged, so the tab's model decides the pool in use.
    it('follows the active tab override between the two pools', () => {
      const el = render(snapshotOf(agyOwner()), 'gemini-2.5-pro');
      providerId.set('antigravity');
      fixture.detectChanges();
      const card = () => cards(el).find((entry) => entry.dataset['provider'] === 'antigravity');
      const inUsePool = () =>
        textOf(card()?.querySelector('[data-badge="in-use"]')?.closest('ptah-plan-limit-pool'));
      // The headline follows the in-use pool: Gemini is fine, Claude/GPT is at
      // limit. D5: the status badge sits beside the primary metric, not in the
      // header, so the header must never carry it again.
      const headline = () =>
        card()?.querySelector('[data-testid="plan-limit-primary"] [data-badge="at-limit"]');
      expect(card()?.querySelector('[data-testid="plan-limit-header-badges"] [data-badge="at-limit"]')).toBeNull();
      expect(card()?.querySelectorAll('[data-badge="in-use"]')).toHaveLength(1);
      expect(inUsePool()).toContain('Gemini Models');
      expect(headline()).toBeNull();

      activeTab.set({ overrideModel: 'claude-sonnet-4-5' });
      fixture.detectChanges();
      expect(card()?.querySelectorAll('[data-badge="in-use"]')).toHaveLength(1);
      expect(inUsePool()).toContain('Claude and GPT models');
      expect(headline()).not.toBeNull();

      activeTab.set({ overrideModel: 'gemini-2.5-pro', sessionModel: 'claude-sonnet-4-5' });
      fixture.detectChanges();
      expect(inUsePool()).toContain('Gemini Models');
      expect(headline()).toBeNull();
    });

    it('uses the session model of the active tab without an override', () => {
      const el = render(snapshotOf(agyOwner()), 'gemini-2.5-pro');
      providerId.set('antigravity');
      activeTab.set({ sessionModel: 'claude-sonnet-4-5' });
      fixture.detectChanges();
      const card = cards(el).find((entry) => entry.dataset['provider'] === 'antigravity');
      const inUse = card?.querySelector('[data-badge="in-use"]');
      expect(card?.querySelectorAll('[data-badge="in-use"]')).toHaveLength(1);
      expect(textOf(inUse?.closest('ptah-plan-limit-pool'))).toContain('Claude and GPT models');
    });
  });

});

describe('refreshFailedNotice', () => {
  it('returns null without owners and a relative age with readings', () => {
    expect(refreshFailedNotice(snapshotOf(), NOW)).toBeNull();
    const notice = refreshFailedNotice(
      snapshotOf(owner('a', 'A', { windows: [windowFixture({ observedAt: NOW - 4 * 60_000 })] })),
      NOW,
    );
    expect(notice).toContain('observed 4m ago');
  });
});
