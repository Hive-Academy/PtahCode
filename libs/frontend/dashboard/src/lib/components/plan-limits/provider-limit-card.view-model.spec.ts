import type {
  LocalTimeOptions,
  PlanLimitOwnerSnapshot,
  PlanLimitWindow,
} from '@ptah-extension/shared';
import {
  buildProviderLimitCard,
  buildProviderLimitCompact,
  hasLimitReading,
  isUsageOnlyOwner,
} from './provider-limit-card.view-model';

const NOW = Date.UTC(2026, 9, 3, 12, 0);
const MIN = 60_000;
const TIME: LocalTimeOptions = { timeZone: 'UTC', zoneNameLocale: 'en-GB' };
const ISO = /\d{4}-\d{2}-\d{2}T/;

function win(overrides: Partial<PlanLimitWindow> = {}): PlanLimitWindow {
  return {
    key: 'other:test',
    kind: 'other',
    label: 'Test',
    observedAt: NOW - 2 * MIN,
    lastResetAt: NOW - 2 * 60 * MIN,
    resetsAt: NOW + 3 * 60 * MIN,
    used: { kind: 'percent', percent: 40 },
    ...overrides,
  };
}

function owner(
  windows: readonly PlanLimitWindow[],
  overrides: Partial<PlanLimitOwnerSnapshot> = {},
): PlanLimitOwnerSnapshot {
  return {
    owner: {
      key: 'claude-cli#account:0123456789abcdef',
      providerId: 'claude-cli',
      identityKind: 'account',
      label: 'Claude account',
    },
    status: 'available',
    windowSetEstablished: true,
    windows,
    ownerEvidence: [],
    source: 'provider-api',
    readAt: NOW - MIN,
    ...overrides,
  };
}

const card = (o: PlanLimitOwnerSnapshot, selected = false) =>
  buildProviderLimitCard(o, { selected, now: NOW, time: TIME });

const agy = (group: string, kind: 'five_hour' | 'weekly', percent: number): PlanLimitWindow =>
  win({
    key: kind,
    kind,
    group,
    label: kind === 'five_hour' ? '5 Hour' : 'Weekly',
    used: { kind: 'percent', percent },
    usedSource: 'provider-unofficial',
    resetSource: 'provider-unofficial',
    lastResetAt: undefined,
  });

describe('provider-limit-card.view-model', () => {
  it('shows both Antigravity pools with all four windows, uncapped and grouped', () => {
    const { vm } = card(owner(
      [
        agy('Claude and GPT models', 'weekly', 100),
        agy('Gemini Models', 'weekly', 36),
        agy('Claude and GPT models', 'five_hour', 0),
        agy('Gemini Models', 'five_hour', 4),
      ],
      { owner: { key: 'antigravity#account:c91f00000000c91f', providerId: 'antigravity', identityKind: 'account', label: 'Antigravity' } },
    ));
    expect(vm.pools.map((pool) => [pool.heading, pool.rows.length])).toEqual([
      ['Gemini Models', 2],
      ['Claude and GPT models', 2],
    ]);
    expect(vm.wide).toBe(true);
    // The worst pool does not speak for the whole provider.
    expect(vm.status?.text).toBe('Claude and GPT at limit');
    expect(vm.sourceBadge?.text).toBe('Unofficial');
    const keys = vm.details.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('never renders an empty body: a window-less failed read names its reason', () => {
    const kimiOwner = {
      key: 'kimi-code#account:0123456789abcdef',
      providerId: 'kimi-code',
      identityKind: 'account' as const,
      label: 'Kimi Code',
    };
    const failed = card(owner([], {
      owner: kimiOwner,
      status: 'cli-unavailable',
      statusReason: 'cli-timeout',
      source: undefined,
      readAt: undefined,
    }), true).vm;
    expect(failed.pools).toEqual([]);
    expect(failed.usageOnly).toBeNull();
    expect(failed.notice).toBe('Usage read did not respond in time');

    const unread = card(owner([], {
      owner: kimiOwner,
      status: 'cli-unavailable',
      source: undefined,
      readAt: undefined,
    })).vm;
    expect(unread.notice).toBe('No usage reading yet');
  });

  it('splits a short title from the account line', () => {
    const { vm, label } = card(owner([win()], { account: { planType: 'Max 20x' } as unknown as PlanLimitOwnerSnapshot['account'] }));
    expect(vm.title).toBe('Claude account');
    expect(vm.accountLine).toContain('Max 20x');
    expect(vm.accountChip).toMatch(/^#/);
    expect(label).toContain('Claude account');
  });

  it('ranks at-limit, near-limit and available cards', () => {
    expect(card(owner([win({ used: { kind: 'percent', percent: 100 }, usedSource: 'provider-api' })])).rank).toBe(0);
    expect(card(owner([win({ used: { kind: 'percent', percent: 95 }, usedSource: 'provider-api', resetSource: 'provider-api' })])).rank).toBe(1);
    const ok = card(owner([win({ usedSource: 'provider-api', resetSource: 'provider-api' })]));
    expect(ok.rank).toBe(2);
    expect(ok.vm.status).toBeNull();
  });

  it('shows an owner with no current reading as last known, not as a current limit', () => {
    const { vm, rank } = card(owner([win({ used: { kind: 'percent', percent: 95 }, usedSource: 'provider-api', resetSource: 'provider-api' })], {
      status: 'service-unavailable',
      source: undefined,
      readAt: undefined,
    }));
    expect(vm.status?.text).toBe('Last known: near limit');
    expect(vm.status?.tone).toBe('neutral');
    expect(rank).toBe(3);
  });

  it('writes the footer once: source badge and updated age, no raw ISO', () => {
    const { vm } = card(owner([win({ usedSource: 'provider-api' })]));
    expect(vm.sourceBadge?.text).toBe('Official');
    expect(vm.updatedText).toBe('Updated 2m ago');
    expect(vm.updatedText).not.toMatch(ISO);
  });

  it('builds a compact line for an owner without a reading', () => {
    const o = owner([], { status: 'cli-unavailable', source: undefined, readAt: undefined });
    expect(hasLimitReading(o)).toBe(false);
    expect(isUsageOnlyOwner(o)).toBe(false);
    const compact = buildProviderLimitCompact(o, NOW, TIME);
    expect(compact.providerId).toBe('claude-cli');
    expect(compact.reason.length).toBeGreaterThan(0);
  });

  it('builds a usage-only card for a provider with no plan limits', () => {
    const grok = owner([], {
      owner: { key: 'grok#cli-store:26e800000000026e8', providerId: 'grok', identityKind: 'cli-store', label: 'Grok CLI login' },
      status: 'no-usage-source',
      source: undefined,
      readAt: undefined,
    });
    const { vm, rank } = card(grok);
    expect(rank).toBe(5);
    expect(vm.pools).toEqual([]);
    expect(vm.usageOnly?.reason).toContain('does not report plan limits');
    expect(vm.status).toBeNull();
  });

  it('shows cost, tokens and requests in a usage-only body', () => {
    const local = card(owner([], {
      localUsage: { kind: 'local-usage', label: 'Local usage', tokens: 14_200, estimatedCostUsd: 0.0496, observedAt: NOW, source: 'local-cli' },
    })).vm.usageOnly;
    expect(local?.cells.map((cell) => [cell.label, cell.value])).toEqual([
      ['Cost', '$0.05'],
      ['Tokens', '14.2K'],
    ]);
    expect(local?.summary).toBe('Usage only · $0.05 · 14.2K');
    const requests = card(owner([], {
      localUsage: { kind: 'local-usage', label: 'Activity', tokens: 0, estimatedCostUsd: 0, requests: 185, observedAt: NOW, source: 'provider-api' },
    })).vm;
    expect(requests.usageOnly?.cells.map((cell) => [cell.label, cell.value])).toEqual([['Requests', '185']]);
    expect(requests.sourceBadge?.text).toBe('Provider API');
  });

  it('retains every window, accounting item, model and scoped owner evidence in Details', () => {
    const { vm } = card(owner(
      [0, 1, 2, 3].map((i) => win({ key: `other:${i}`, label: `Window ${i}` })),
      {
        localUsage: { kind: 'local-usage', label: 'Local usage', tokens: 1234, estimatedCostUsd: 5, observedAt: NOW, source: 'local-cli', models: [{ model: 'model-a', requests: 3 }, { model: 'model-b', requests: 4 }] },
        ownerEvidence: [0, 1, 2, 3].map((i) => ({ observedAt: NOW - MIN, source: 'stream-event', modelScope: `scope-${i}` })),
      },
    ));
    expect(vm.pools[0].rows).toHaveLength(4);
    for (const label of ['Window 0', 'Window 1', 'Window 2', 'Window 3', 'model-a', 'model-b']) {
      expect(vm.details.some((item) => item.term === label)).toBe(true);
    }
    const values = vm.details.map((item) => item.value).join(' ');
    expect(values).toContain('1,234 tokens');
    expect(values).toContain('$5.00 USD');
    for (const i of [0, 1, 2, 3]) expect(values).toContain(`scope-${i}`);
  });

  it('keeps owner-only active evidence visible without a percentage', () => {
    const { vm } = card(owner([], { ownerEvidence: [{ source: 'stream-event', observedAt: NOW, modelScope: 'sonnet' }] }));
    expect(vm.notice).toContain('Limit hit (sonnet)');
    expect(vm.pools).toEqual([]);
    expect(vm.details.some((item) => String(item.value).includes('sonnet'))).toBe(true);
  });

  it('shows relative cooldown and stale notices, reserving absolute times for Details', () => {
    const { vm } = card(owner([win()], {
      status: 'stale', staleSince: NOW - MIN,
      cooldown: { until: NOW + 5 * MIN, observedAt: NOW },
    }));
    expect(vm.notice).toContain('in 5m');
    expect(vm.notice).toContain('1m ago');
    expect(vm.notice).not.toMatch(/12:|11:|UTC|2026/);
    expect(vm.details.find((item) => item.key === 'cooldown')?.value).toContain('12:05');
    expect(vm.details.find((item) => item.key === 'notice')?.value).toContain('11:59');
  });

  // Review fix: Details uses the same disabled classification as the row.
  it('reports a disabled window as Disabled in Details, never a cached percent', () => {
    const disabled = { ...win({ key: 'five_hour', kind: 'five_hour', label: '5 Hour', used: { kind: 'percent', percent: 99 } }), disabled: true } as PlanLimitWindow;
    const { vm } = card(owner([disabled, win({ key: 'weekly', kind: 'weekly', label: 'Weekly' })]));
    const fiveHour = vm.details.filter((item) => item.key.startsWith('window:|five_hour'));
    expect(fiveHour.find((item) => item.key === 'window:|five_hour')?.value).toBe('Disabled');
    expect(fiveHour.map((item) => String(item.value)).join(' ')).not.toMatch(/99|unknown/i);
    expect(vm.pools[0].rows.find((row) => row.id === '|five_hour')?.valueText).toBe('Disabled');
  });

  // Live fix V3: the provider label already carries the group prefix
  // ("Gemini Models · Weekly"), and Details had two reset rows in two formats.
  it('names the pool once and shows one reset row in the card format', () => {
    const weekly = {
      ...agy('Gemini Models', 'weekly', 37),
      label: 'Gemini Models · Weekly',
      resetsAt: NOW + 2 * 24 * 60 * MIN + 3 * 60 * MIN,
    };
    const { vm } = card(owner(
      [weekly],
      { owner: { key: 'antigravity#account:c91f00000000c91f', providerId: 'antigravity', identityKind: 'account', label: 'Antigravity' } },
    ));
    const terms = vm.details.map((item) => item.term);
    expect(terms).toContain('Gemini Models · Weekly');
    expect(terms).toContain('Gemini Models · Weekly status');
    expect(terms.join(' ')).not.toContain('Gemini Models · Gemini Models');
    expect(terms).not.toContain('Reset information');
    const resets = vm.details.filter((item) => item.term === 'Resets');
    expect(resets.map((item) => item.value)).toEqual(['in 2d 3h · Mon 15:00']);
    const row = vm.pools.flatMap((pool) => pool.rows).find((entry) => entry.label === 'Weekly' && entry.percent !== null);
    expect(row?.resetAbsolute).toBe('Mon 15:00');
  });
  // Review fix: an owner-level hit ("limit reached", window unknown) drives
  // the header badge, the panel count and the rank, as on the chat card.
  describe('owner-level limit hits', () => {
    const hit = (overrides: Partial<PlanLimitOwnerSnapshot['ownerEvidence'][number]> = {}) => ({
      source: 'stream-event' as const,
      observedAt: NOW - MIN,
      resetsAt: NOW + 60 * MIN,
      ...overrides,
    });
    const antigravity = {
      key: 'antigravity#account:c91f00000000c91f',
      providerId: 'antigravity',
      identityKind: 'account' as const,
      label: 'Antigravity',
    };

    it('marks a card with healthy windows at limit and ranks it first', () => {
      const result = card(owner([win({ used: { kind: 'percent', percent: 10 } })], { ownerEvidence: [hit()] }));
      expect(result.vm.status).toMatchObject({ id: 'at-limit', text: 'At limit', tone: 'err' });
      expect(result.vm.status?.title).toContain('did not say which window');
      expect(result.rank).toBe(0);
      expect(result.vm.notice).toContain('Limit hit - window unknown');
    });

    it('marks a card with no windows at limit', () => {
      const result = card(owner([], { ownerEvidence: [hit({ resetsAt: undefined })] }));
      expect(result.vm.status).toMatchObject({ id: 'at-limit', text: 'At limit' });
      expect(result.vm.status?.title).toContain('Reset time unknown');
      expect(result.rank).toBe(0);
      expect(result.vm.pools).toEqual([]);
    });

    it('names the pool of a hit scoped to a pool that is not in use', () => {
      const result = buildProviderLimitCard(
        owner(
          [agy('Gemini Models', 'weekly', 20), agy('Claude and GPT models', 'weekly', 30)],
          { owner: antigravity, ownerEvidence: [hit({ modelScope: 'antigravity/claude-gpt' })] },
        ),
        { selected: true, now: NOW, time: TIME, activePoolKey: 'antigravity/gemini' },
      );
      expect(result.vm.status).toMatchObject({ id: 'at-limit', text: 'Claude and GPT at limit' });
      expect(result.rank).toBe(0);
    });

    it('reads a hit on the pool in use as At limit', () => {
      const result = buildProviderLimitCard(
        owner([agy('Gemini Models', 'weekly', 20)], {
          owner: antigravity,
          ownerEvidence: [hit({ modelScope: 'antigravity/gemini' })],
        }),
        { selected: true, now: NOW, time: TIME, activePoolKey: 'antigravity/gemini' },
      );
      expect(result.vm.status?.text).toBe('At limit');
    });

    it('ignores expired and estimated evidence', () => {
      const result = card(owner([win({ used: { kind: 'percent', percent: 10 } })], {
        ownerEvidence: [hit({ resetsAt: NOW - MIN }), hit({ source: 'estimated' })],
      }));
      expect(result.vm.status).toBeNull();
      expect(result.rank).toBe(2);
    });

    it('keeps an active hit current on an owner with no current reading', () => {
      const result = card(owner([win({ used: { kind: 'percent', percent: 10 } })], {
        status: 'service-unavailable',
        source: undefined,
        readAt: undefined,
        ownerEvidence: [hit()],
      }));
      expect(result.vm.status).toMatchObject({ id: 'at-limit', text: 'At limit' });
      expect(result.rank).toBe(0);
    });

    // Review fix: a usage-only owner keeps its body but shows an active hit.
    const grokOwner = {
      key: 'grok#cli-store:26e800000000026e8',
      providerId: 'grok',
      identityKind: 'cli-store' as const,
      label: 'Grok CLI login',
    };
    const grok = (ownerEvidence: PlanLimitOwnerSnapshot['ownerEvidence']) =>
      owner([], { owner: grokOwner, status: 'no-usage-source', source: undefined, readAt: undefined, ownerEvidence });
    const localUsage = { kind: 'local-usage' as const, label: 'Local usage', tokens: 14_200, estimatedCostUsd: 0.0496, observedAt: NOW, source: 'local-cli' as const };

    it('marks a no-usage-source owner at limit and ranks it with other at-limit cards', () => {
      const result = card(grok([hit()]));
      expect(result.vm.usageOnly?.reason).toContain('does not report plan limits');
      expect(result.vm.status).toMatchObject({ id: 'at-limit', text: 'At limit', tone: 'err' });
      expect(result.vm.notice).toBe('Limit hit - window unknown');
      expect(result.rank).toBe(0);
    });

    it('marks a windowless owner with local usage at limit', () => {
      const result = card(owner([], { localUsage, ownerEvidence: [hit({ modelScope: 'sonnet' })] }));
      expect(result.vm.usageOnly?.summary).toBe('Usage only · $0.05 · 14.2K');
      expect(result.vm.status?.id).toBe('at-limit');
      expect(result.vm.notice).toBe('Limit hit (sonnet) - window unknown');
      expect(result.rank).toBe(0);
    });

    it('leaves the plain usage-only card when the evidence has expired', () => {
      const result = card(grok([hit({ resetsAt: NOW - MIN })]));
      expect(result.vm.usageOnly).not.toBeNull();
      expect(result.vm.status).toBeNull();
      expect(result.vm.notice).toBeNull();
      expect(result.rank).toBe(5);
    });
  });
});
