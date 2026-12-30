import { groupProviderAccounts } from '../provider-account-card/provider-account-grouping.model';
import type {
  ApiLaneSpend,
  LaneSpendPeriod,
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

const agy = (
  group: string,
  kind: 'five_hour' | 'weekly',
  percent: number,
): PlanLimitWindow =>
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
    const { vm } = card(
      owner(
        [
          agy('Claude and GPT models', 'weekly', 100),
          agy('Gemini Models', 'weekly', 36),
          agy('Claude and GPT models', 'five_hour', 0),
          agy('Gemini Models', 'five_hour', 4),
        ],
        {
          owner: {
            key: 'antigravity#account:c91f00000000c91f',
            providerId: 'antigravity',
            identityKind: 'account',
            label: 'Antigravity',
          },
        },
      ),
    );
    expect(vm.pools.map((pool) => [pool.heading, pool.rows.length])).toEqual([
      ['Gemini Models', 2],
      ['Claude and GPT models', 2],
    ]);
    // Zone 2 repeats the worst readable row and names its pool (§2.2).
    expect(vm.primary).toMatchObject({ value: '100%', muted: false });
    expect(vm.primary?.caption).toBe('used · Weekly · Claude and GPT');
    expect(vm.primary?.ariaText).toBe('100% used, Weekly, Claude and GPT');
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
    const failed = card(
      owner([], {
        owner: kimiOwner,
        status: 'cli-unavailable',
        statusReason: 'cli-timeout',
        source: undefined,
        readAt: undefined,
      }),
      true,
    ).vm;
    expect(failed.pools).toEqual([]);
    expect(failed.usageOnly).toBeNull();
    // No window and no usage: no figure is invented for Zone 2.
    expect(failed.primary).toBeNull();
    expect(failed.notice).toBe('Usage read did not respond in time');

    const unread = card(
      owner([], {
        owner: kimiOwner,
        status: 'cli-unavailable',
        source: undefined,
        readAt: undefined,
      }),
    ).vm;
    expect(unread.notice).toBe('No usage reading yet');
  });

  it('splits a short title from the account line', () => {
    const { vm, label } = card(
      owner([win()], {
        account: {
          planType: 'Max 20x',
        } as unknown as PlanLimitOwnerSnapshot['account'],
      }),
    );
    expect(vm.title).toBe('Claude (subscription)');
    expect(vm.accountLine).toContain('Max 20x');
    expect(vm.accountChip).toMatch(/^#/);
    expect(label).toContain('Claude (subscription)');
  });

  it('ranks at-limit, near-limit and available cards', () => {
    expect(
      card(
        owner([
          win({
            used: { kind: 'percent', percent: 100 },
            usedSource: 'provider-api',
          }),
        ]),
      ).rank,
    ).toBe(0);
    expect(
      card(
        owner([
          win({
            used: { kind: 'percent', percent: 95 },
            usedSource: 'provider-api',
            resetSource: 'provider-api',
          }),
        ]),
      ).rank,
    ).toBe(1);
    const ok = card(
      owner([win({ usedSource: 'provider-api', resetSource: 'provider-api' })]),
    );
    expect(ok.rank).toBe(2);
    expect(ok.vm.status).toBeNull();
  });

  it('shows an owner with no current reading as last known, not as a current limit', () => {
    const { vm, rank } = card(
      owner(
        [
          win({
            used: { kind: 'percent', percent: 95 },
            usedSource: 'provider-api',
            resetSource: 'provider-api',
          }),
        ],
        {
          status: 'service-unavailable',
          source: undefined,
          readAt: undefined,
        },
      ),
    );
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
    const o = owner([], {
      status: 'cli-unavailable',
      source: undefined,
      readAt: undefined,
    });
    expect(hasLimitReading(o)).toBe(false);
    expect(isUsageOnlyOwner(o)).toBe(false);
    const compact = buildProviderLimitCompact(o, NOW, TIME);
    expect(compact.providerId).toBe('claude-cli');
    expect(compact.reason.length).toBeGreaterThan(0);
  });

  it('builds a usage-only card for a provider with no plan limits', () => {
    const grok = owner([], {
      owner: {
        key: 'grok#cli-store:26e800000000026e8',
        providerId: 'grok',
        identityKind: 'cli-store',
        label: 'Grok CLI login',
      },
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

  it('promotes the first usage figure into the metric and drops it from the body', () => {
    const localCard = card(
      owner([], {
        localUsage: {
          kind: 'local-usage',
          label: 'Local usage',
          tokens: 14_200,
          estimatedCostUsd: 0.0496,
          observedAt: NOW,
          source: 'local-cli',
        },
      }),
    ).vm;
    // §2.2: the cost is Zone 2, so only the remaining figure stays a body row.
    expect(localCard.primary).toMatchObject({
      value: '$0.05',
      caption: 'est. API rates',
      muted: false,
    });
    expect(
      localCard.usageOnly?.cells.map((cell) => [cell.label, cell.value]),
    ).toEqual([['Tokens', '14.2K']]);
    expect(localCard.usageOnly?.cells.map((cell) => cell.value)).not.toContain(
      '$0.05',
    );
    // The dense tooltip still names every figure the card was built from.
    expect(localCard.usageOnly?.summary).toBe('Usage only · $0.05 · 14.2K');
    const requests = card(
      owner([], {
        localUsage: {
          kind: 'local-usage',
          label: 'Activity',
          tokens: 0,
          estimatedCostUsd: 0,
          requests: 185,
          observedAt: NOW,
          source: 'provider-api',
        },
      }),
    ).vm;
    expect(requests.primary).toMatchObject({
      value: '185',
      caption: 'Requests',
      muted: false,
    });
    expect(requests.usageOnly?.cells).toEqual([]);
    expect(requests.sourceBadge?.text).toBe('Provider API');
  });

  it('never shows an unknown cost as a figure: the metric stays the placeholder', () => {
    const vm = card(
      owner([], {
        localUsage: {
          kind: 'local-usage',
          label: 'Local usage',
          tokens: 14_200,
          estimatedCostUsd: Number.NaN,
          observedAt: NOW,
          source: 'local-cli',
        },
      }),
    ).vm;
    expect(vm.primary).toMatchObject({
      value: '—',
      caption: 'Cost unavailable',
      muted: true,
    });
    expect(vm.primary?.value).not.toContain('0');
    expect(vm.usageOnly?.cells.map((cell) => cell.label)).toEqual(['Tokens']);
  });

  it('retains every window, accounting item, model and scoped owner evidence in Details', () => {
    const { vm } = card(
      owner(
        [0, 1, 2, 3].map((i) =>
          win({ key: `other:${i}`, label: `Window ${i}` }),
        ),
        {
          localUsage: {
            kind: 'local-usage',
            label: 'Local usage',
            tokens: 1234,
            estimatedCostUsd: 5,
            observedAt: NOW,
            source: 'local-cli',
            models: [
              { model: 'model-a', requests: 3 },
              { model: 'model-b', requests: 4 },
            ],
          },
          ownerEvidence: [0, 1, 2, 3].map((i) => ({
            observedAt: NOW - MIN,
            source: 'stream-event',
            modelScope: `scope-${i}`,
          })),
        },
      ),
    );
    expect(vm.pools[0].rows).toHaveLength(4);
    for (const label of [
      'Window 0',
      'Window 1',
      'Window 2',
      'Window 3',
      'model-a',
      'model-b',
    ]) {
      expect(vm.details.some((item) => item.term === label)).toBe(true);
    }
    const values = vm.details.map((item) => item.value).join(' ');
    expect(values).toContain('1,234 tokens');
    expect(values).toContain('$5.00 USD');
    for (const i of [0, 1, 2, 3]) expect(values).toContain(`scope-${i}`);
  });

  it('keeps owner-only active evidence visible without a percentage', () => {
    const { vm } = card(
      owner([], {
        ownerEvidence: [
          { source: 'stream-event', observedAt: NOW, modelScope: 'sonnet' },
        ],
      }),
    );
    expect(vm.notice).toContain('Limit hit (sonnet)');
    expect(vm.pools).toEqual([]);
    expect(
      vm.details.some((item) => String(item.value).includes('sonnet')),
    ).toBe(true);
  });

  it('shows relative cooldown and stale notices, reserving absolute times for Details', () => {
    const { vm } = card(
      owner([win()], {
        status: 'stale',
        staleSince: NOW - MIN,
        cooldown: { until: NOW + 5 * MIN, observedAt: NOW },
      }),
    );
    expect(vm.notice).toContain('in 5m');
    expect(vm.notice).toContain('1m ago');
    expect(vm.notice).not.toMatch(/12:|11:|UTC|2026/);
    expect(vm.details.find((item) => item.key === 'cooldown')?.value).toContain(
      '12:05',
    );
    expect(vm.details.find((item) => item.key === 'notice')?.value).toContain(
      '11:59',
    );
  });

  // Review fix: Details uses the same disabled classification as the row.
  it('reports a disabled window as Disabled in Details, never a cached percent', () => {
    const disabled = {
      ...win({
        key: 'five_hour',
        kind: 'five_hour',
        label: '5 Hour',
        used: { kind: 'percent', percent: 99 },
      }),
      disabled: true,
    } as PlanLimitWindow;
    const { vm } = card(
      owner([
        disabled,
        win({ key: 'weekly', kind: 'weekly', label: 'Weekly' }),
      ]),
    );
    const fiveHour = vm.details.filter((item) =>
      item.key.startsWith('window:|five_hour'),
    );
    expect(
      fiveHour.find((item) => item.key === 'window:|five_hour')?.value,
    ).toBe('Disabled');
    expect(fiveHour.map((item) => String(item.value)).join(' ')).not.toMatch(
      /99|unknown/i,
    );
    expect(
      vm.pools[0].rows.find((row) => row.id === '|five_hour')?.valueText,
    ).toBe('Disabled');
  });

  // Live fix V3: the provider label already carries the group prefix
  // ("Gemini Models · Weekly"), and Details had two reset rows in two formats.
  it('names the pool once and shows one reset row in the card format', () => {
    const weekly = {
      ...agy('Gemini Models', 'weekly', 37),
      label: 'Gemini Models · Weekly',
      resetsAt: NOW + 2 * 24 * 60 * MIN + 3 * 60 * MIN,
    };
    const { vm } = card(
      owner([weekly], {
        owner: {
          key: 'antigravity#account:c91f00000000c91f',
          providerId: 'antigravity',
          identityKind: 'account',
          label: 'Antigravity',
        },
      }),
    );
    const terms = vm.details.map((item) => item.term);
    expect(terms).toContain('Gemini Models · Weekly');
    expect(terms).toContain('Gemini Models · Weekly status');
    expect(terms.join(' ')).not.toContain('Gemini Models · Gemini Models');
    expect(terms).not.toContain('Reset information');
    const resets = vm.details.filter((item) => item.term === 'Resets');
    expect(resets.map((item) => item.value)).toEqual(['in 2d 3h · Mon 15:00']);
    const row = vm.pools
      .flatMap((pool) => pool.rows)
      .find((entry) => entry.label === 'Weekly' && entry.percent !== null);
    expect(row?.resetAbsolute).toBe('Mon 15:00');
  });
  // Review fix: an owner-level hit ("limit reached", window unknown) drives
  // the header badge, the panel count and the rank, as on the chat card.
  describe('owner-level limit hits', () => {
    const hit = (
      overrides: Partial<PlanLimitOwnerSnapshot['ownerEvidence'][number]> = {},
    ) => ({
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
      const result = card(
        owner([win({ used: { kind: 'percent', percent: 10 } })], {
          ownerEvidence: [hit()],
        }),
      );
      expect(result.vm.status).toMatchObject({
        id: 'at-limit',
        text: 'At limit',
        tone: 'err',
      });
      expect(result.vm.status?.title).toContain('did not say which window');
      expect(result.rank).toBe(0);
      expect(result.vm.notice).toContain('Limit hit - window unknown');
    });

    it('marks a card with no windows at limit', () => {
      const result = card(
        owner([], { ownerEvidence: [hit({ resetsAt: undefined })] }),
      );
      expect(result.vm.status).toMatchObject({
        id: 'at-limit',
        text: 'At limit',
      });
      expect(result.vm.status?.title).toContain('Reset time unknown');
      expect(result.rank).toBe(0);
      expect(result.vm.pools).toEqual([]);
    });

    it('names the pool of a hit scoped to a pool that is not in use', () => {
      const result = buildProviderLimitCard(
        owner(
          [
            agy('Gemini Models', 'weekly', 20),
            agy('Claude and GPT models', 'weekly', 30),
          ],
          {
            owner: antigravity,
            ownerEvidence: [hit({ modelScope: 'antigravity/claude-gpt' })],
          },
        ),
        {
          selected: true,
          now: NOW,
          time: TIME,
          activePoolKey: 'antigravity/gemini',
        },
      );
      expect(result.vm.status).toMatchObject({
        id: 'at-limit',
        text: 'Claude and GPT at limit',
      });
      expect(result.rank).toBe(0);
    });

    it('reads a hit on the pool in use as At limit', () => {
      const result = buildProviderLimitCard(
        owner([agy('Gemini Models', 'weekly', 20)], {
          owner: antigravity,
          ownerEvidence: [hit({ modelScope: 'antigravity/gemini' })],
        }),
        {
          selected: true,
          now: NOW,
          time: TIME,
          activePoolKey: 'antigravity/gemini',
        },
      );
      expect(result.vm.status?.text).toBe('At limit');
    });

    it('ignores expired and estimated evidence', () => {
      const result = card(
        owner([win({ used: { kind: 'percent', percent: 10 } })], {
          ownerEvidence: [
            hit({ resetsAt: NOW - MIN }),
            hit({ source: 'estimated' }),
          ],
        }),
      );
      expect(result.vm.status).toBeNull();
      expect(result.rank).toBe(2);
    });

    it('keeps an active hit current on an owner with no current reading', () => {
      const result = card(
        owner([win({ used: { kind: 'percent', percent: 10 } })], {
          status: 'service-unavailable',
          source: undefined,
          readAt: undefined,
          ownerEvidence: [hit()],
        }),
      );
      expect(result.vm.status).toMatchObject({
        id: 'at-limit',
        text: 'At limit',
      });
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
      owner([], {
        owner: grokOwner,
        status: 'no-usage-source',
        source: undefined,
        readAt: undefined,
        ownerEvidence,
      });
    const localUsage = {
      kind: 'local-usage' as const,
      label: 'Local usage',
      tokens: 14_200,
      estimatedCostUsd: 0.0496,
      observedAt: NOW,
      source: 'local-cli' as const,
    };

    it('marks a no-usage-source owner at limit and ranks it with other at-limit cards', () => {
      const result = card(grok([hit()]));
      expect(result.vm.usageOnly?.reason).toContain(
        'does not report plan limits',
      );
      expect(result.vm.status).toMatchObject({
        id: 'at-limit',
        text: 'At limit',
        tone: 'err',
      });
      expect(result.vm.notice).toBe('Limit hit - window unknown');
      expect(result.rank).toBe(0);
    });

    it('marks a windowless owner with local usage at limit', () => {
      const result = card(
        owner([], {
          localUsage,
          ownerEvidence: [hit({ modelScope: 'sonnet' })],
        }),
      );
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

  describe('API-key spend card', () => {
    const DAY = 24 * 60 * MIN;
    const apiOwner = {
      key: 'claude-cli#credential:0123456789abcdef',
      providerId: 'claude-cli',
      identityKind: 'credential' as const,
      label: 'Anthropic API key',
    };
    const period = (
      overrides: Partial<LaneSpendPeriod> = {},
    ): LaneSpendPeriod => ({
      startAt: NOW - DAY,
      endAt: NOW,
      knownCostMicroUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      pricedEvents: 0,
      unpricedEvents: 0,
      ...overrides,
    });
    const spend = (overrides: Partial<ApiLaneSpend> = {}): ApiLaneSpend => {
      const priced = period({
        knownCostMicroUsd: 1_234_000,
        inputTokens: 12_000,
        outputTokens: 3_400,
        cacheReadTokens: 250_000,
        cacheCreationTokens: 8_100,
        pricedEvents: 4,
      });
      return {
        kind: 'api-spend',
        availability: 'available',
        revision: 3,
        asOf: NOW - MIN,
        periods: { today: priced, '7d': priced, '30d': priced },
        cumulative: priced,
        coverage: 'complete',
        budget: null,
        creditEvidence: [],
        ...overrides,
      };
    };
    // Batch 2 contract: an API-key owner is 'available' with no windows.
    const apiKey = (apiKeyUsage: ApiLaneSpend) =>
      owner([], {
        owner: apiOwner,
        apiKeyUsage,
        source: undefined,
        readAt: undefined,
      });

    it.each([
      ['gemini-api', 'Antigravity (API)'],
      ['codex-api', 'Codex (API) · API key · pay-as-you-go'],
    ])(
      'shows only Ptah spend for %s and links to its settings',
      (providerId, title) => {
        const sentinel = 'SENTINEL_PRIVATE_LABEL';
        const snapshot = owner([win()], {
          owner: { ...apiOwner, providerId, label: sentinel },
          apiKeyUsage: spend(),
          status: 'stale',
        });
        const { vm } = card(snapshot);
        expect(hasLimitReading(snapshot)).toBe(false);
        expect(isUsageOnlyOwner(snapshot)).toBe(true);
        expect(vm).toMatchObject({
          title,
          providerId,
          selected: false,
          pools: [],
          status: null,
          action: { providerId, label: 'Settings' },
          sourceBadge: { text: 'Recorded by Ptah' },
          usageOnly: {
            reason: 'No plan limits for API keys. Showing usage only.',
            summary: 'API key · Today $1.23 · 30 days $1.23',
          },
        });
        expect(vm.usageOnly?.cells.map((cell) => cell.value)).toEqual(
          Array(3).fill('4 requests'),
        );
        expect(vm.accountLine).toBe('Not active');
        expect(vm.notice).toBe(
          providerId === 'codex-api'
            ? 'Codex home total, all keys. Not split by key.'
            : null,
        );
        expect(JSON.stringify(vm)).not.toContain(sentinel);
      },
    );

    it('never turns an Antigravity CLI reading into Gemini spend', () => {
      const cli = owner([], {
        owner: {
          ...apiOwner,
          providerId: 'antigravity',
          identityKind: 'cli-store',
          label: 'Antigravity',
        },
        apiKeyUsage: spend(),
      });
      expect(isUsageOnlyOwner(cli)).toBe(false);
      expect(card(cli).vm.usageOnly).toBeNull();
      expect(card(cli).vm.sourceBadge?.text).not.toBe('Recorded by Ptah');
    });

    it('keeps same-home Codex API discovery separate from the ChatGPT plan', () => {
      const home = {
        ...apiOwner,
        providerId: 'openai-codex',
        label: 'OpenAI Codex',
      };
      const plan = owner([win()], { owner: home });
      const spendOnly = owner([], { owner: home, apiKeyUsage: spend() });
      const views = (active: string) => {
        const groups = groupProviderAccounts(
          [plan, spendOnly, plan],
          active,
          NOW,
          TIME,
        );
        return [
          ...groups.selected,
          ...groups.other,
          ...groups.withoutReadings,
        ].map((record) => card(record.owner, record.isSelectedProvider).vm);
      };
      const [cli, api] = views('openai-codex');
      for (const id of ['openai-codex', 'codex-api']) {
        const cards = views(id);
        expect(cards).toHaveLength(2);
        expect(
          cards.filter((vm) => vm.selected).map((vm) => vm.providerId),
        ).toEqual([id]);
      }
      expect(cli.id).not.toBe(api.id);
      expect(cli.pools.length).toBeGreaterThan(0);
      expect(cli.usageOnly).toBeNull();
      expect(api.providerId).toBe('codex-api');
      expect(api.action?.providerId).toBe('codex-api');
    });

    it('keeps the home total on the selected API card even when usage is unavailable', () => {
      const home = { ...apiOwner, providerId: 'openai-codex' };
      const cli = card(owner([win()], { owner: home, status: 'stale' })).vm;
      const api = card(
        owner([], { owner: { ...home, providerId: 'codex-api' } }),
        true,
      ).vm;
      expect([cli.selected, api.selected]).toEqual([false, true]);
      expect(api.notice).toBe('Codex home total, all keys. Not split by key.');
      expect(api.usageOnly?.summary).toBe('API key · usage unavailable');
      expect(api.action).toMatchObject({
        kind: 'retry',
        providerId: 'codex-api',
      });
    });

    it.each(['gemini-api', 'codex-api'])(
      'offers Settings instead of Retry for a missing %s key',
      (providerId) => {
        const vm = card(
          owner([], {
            owner: { ...apiOwner, providerId },
            status: 'service-unavailable',
            unavailableReason: 'no-open-session',
            unknownReason: 'missing-api-key',
          }),
        ).vm;
        expect(vm.usageOnly?.reason).toBe(
          'API key missing. Add it in Settings.',
        );
        expect(vm.primary).toBeNull();
        expect(vm.action).toMatchObject({ kind: 'add-key', label: 'Settings' });
      },
    );

    it('offers Settings and drops cached pools for a missing legacy API key', () => {
      const snapshot = owner([win()], {
        owner: apiOwner,
        status: 'service-unavailable',
        unavailableReason: 'no-open-session',
        unknownReason: 'missing-api-key',
      });
      const vm = card(snapshot).vm;
      const compact = buildProviderLimitCompact(snapshot, NOW, TIME);
      const action = {
        kind: 'add-key',
        label: 'Settings',
        providerId: apiOwner.providerId,
      };
      expect(vm.pools).toEqual([]);
      expect(vm.usageOnly?.reason).toBe('API key missing. Add it in Settings.');
      expect(compact.reason).toBe(vm.usageOnly?.reason);
      expect(vm.action).toEqual(action);
      expect(compact.action).toEqual(action);
    });

    it.each(['claude-cli', 'openai-codex'])(
      'keeps Go to chat for %s without an open session',
      (providerId) => {
        const snapshot = owner([], {
          owner: { ...owner([]).owner, providerId },
          status: 'service-unavailable',
          unavailableReason: 'no-open-session',
        });
        const action = {
          kind: 'open-session',
          label: 'Go to chat',
          providerId,
        };
        expect(card(snapshot).vm.action).toEqual(action);
        expect(buildProviderLimitCompact(snapshot, NOW, TIME).action).toEqual(
          action,
        );
      },
    );

    it('distinguishes empty, unpriced, partial and unreadable Gemini records', () => {
      const gemini = (apiKeyUsage?: ApiLaneSpend) =>
        card(
          owner([], {
            owner: { ...apiOwner, providerId: 'gemini-api' },
            apiKeyUsage,
          }),
        ).vm;
      const empty = period();
      const unknown = period({ unpricedEvents: 1 });
      const mixed = period({
        pricedEvents: 2,
        unpricedEvents: 1,
        knownCostMicroUsd: 500_000,
      });
      const usage = gemini(
        spend({
          coverage: 'partial',
          cumulative: mixed,
          periods: { today: empty, '7d': unknown, '30d': mixed },
        }),
      ).usageOnly;
      // Today is the card's metric, so the body lists the longer periods only.
      expect(
        usage?.spendRows?.map((row) => [row.label, row.cost, row.lowerBound]),
      ).toEqual([
        ['7 days', 'Not priced', false],
        ['30 days', '$0.50', true],
      ]);
      expect(usage?.emptyState).toBeUndefined();
      expect(
        gemini(
          spend({
            cumulative: empty,
            periods: { today: empty, '7d': empty, '30d': empty },
          }),
        ).usageOnly,
      ).toMatchObject({
        summary: 'API key · no spend recorded',
        emptyState: 'no-usage',
      });
      for (const vm of [
        gemini(),
        gemini(spend({ availability: 'unavailable' })),
      ]) {
        expect(vm.action).toMatchObject({ label: 'Retry', kind: 'retry' });
        expect(vm.usageOnly?.summary).toBe('API key · usage unavailable');
        expect(vm.usageOnly?.emptyState).toBeUndefined();
        expect(vm.usageOnly?.spendRows).toBeUndefined();
      }
    });

    it('makes the first spend period the metric, with its lower-bound mark and the no-data captions', () => {
      // §2.2: an API-key card's metric is today's spend, and the body lists
      // the longer periods, so no card states the same figure twice.
      const today = card(apiKey(spend())).vm;
      expect(today.primary).toMatchObject({
        value: '$1.23',
        caption: 'Today · API key spend',
        muted: false,
      });
      expect(today.usageOnly?.spendRows?.map((row) => row.key)).toEqual([
        '7d',
        '30d',
      ]);
      // Review fix: the body prints token figures only for the rows it keeps,
      // so the promoted period's figures move to the Details popover instead
      // of leaving the card.
      const tokens = today.details.find((item) => item.key === 'today-tokens');
      expect(tokens?.term).toBe('Today tokens');
      expect(tokens?.value).toBe(
        'In 12K · Out 3.4K · Cache read 250K · Cache write 8.1K',
      );
      const mixed = period({
        pricedEvents: 2,
        unpricedEvents: 1,
        knownCostMicroUsd: 500_000,
      });
      const lower = card(
        apiKey(spend({ periods: { today: mixed, '7d': mixed, '30d': mixed } })),
      ).vm;
      // The `≥` is a flag, never baked into the figure: the metric renders the
      // glyph aria-hidden beside an sr-only "at least".
      expect(lower.primary?.value).toBe('$0.50');
      expect(lower.primary?.lowerBound).toBe(true);
      expect(lower.primary?.ariaText).toContain('at least $0.50');
      // Review fix: the sentence that explains why the promoted figure is a
      // lower bound moves to Details with it. The longer periods keep their
      // own sentence in the title of their cost.
      const note = lower.details.find((item) => item.key === 'today-cost');
      expect(note?.term).toBe('Today spend');
      expect(note?.value).toContain('had no known price');
      expect(
        card(apiKey(spend({ availability: 'unavailable' }))).vm.primary,
      ).toMatchObject({
        value: '—',
        caption: 'Cost unavailable',
        muted: true,
      });
      const empty = period();
      const noSpend = card(
        apiKey(
          spend({
            cumulative: empty,
            periods: { today: empty, '7d': empty, '30d': empty },
          }),
        ),
      ).vm;
      expect(noSpend.primary).toMatchObject({
        value: '—',
        caption: 'No usage recorded',
        muted: true,
      });
      expect(noSpend.primary?.value).not.toContain('0');
    });

    it('shows the applied rate per model in the Pricing details', () => {
      const rate = {
        inputMicroUsdPerMtok: 3_000_000,
        outputMicroUsdPerMtok: 15_000_000,
        cacheReadMicroUsdPerMtok: 300_000,
        cacheCreationMicroUsdPerMtok: 1_875_000,
        source: 'openrouter' as const,
        version: 'or-1',
      };
      const gemini = (apiKeyUsage: ApiLaneSpend) =>
        card(
          owner([], {
            owner: { ...apiOwner, providerId: 'gemini-api' },
            apiKeyUsage,
          }),
        ).vm;
      const vm = gemini(
        spend({
          modelRates: [
            { modelId: 'claude-sonnet-5-5', rate, observedAtMs: NOW },
            {
              modelId: 'gpt-6-sol',
              rate: {
                ...rate,
                inputMicroUsdPerMtok: null,
                source: 'unavailable',
                version: null,
              },
              observedAtMs: NOW,
            },
          ],
        }),
      );
      expect(
        vm.details.find((item) => item.key === 'rates:claude-sonnet-5-5'),
      ).toEqual({
        key: 'rates:claude-sonnet-5-5',
        term: 'Pricing · claude-sonnet-5-5',
        value:
          'In $3/M · Out $15/M · Cache read $0.3/M · Cache write $1.875/M · openrouter or-1',
      });
      // Unknown buckets are left out, never shown as $0.
      expect(
        vm.details.find((item) => item.key === 'rates:gpt-6-sol')?.value,
      ).toBe('Out $15/M · Cache read $0.3/M · Cache write $1.875/M');
      expect(vm.details.some((item) => item.key === 'rates')).toBe(false);
    });

    it('keeps the generic Pricing line when the ledger has no rate', () => {
      const vm = card(
        owner([], {
          owner: { ...apiOwner, providerId: 'gemini-api' },
          apiKeyUsage: spend(),
        }),
      ).vm;
      expect(vm.details.find((item) => item.key === 'rates')?.value).toBe(
        'USD, from model rates per million tokens when each turn completed.',
      );
    });

    it('renders an API-key owner as a usage-only card, never a compact line', () => {
      const o = apiKey(spend());
      expect(hasLimitReading(o)).toBe(false);
      expect(isUsageOnlyOwner(o)).toBe(true);
      const { vm, rank } = card(o);
      expect(rank).toBe(5);
      expect(vm.pools).toEqual([]);
      expect(vm.notice).toBeNull();
      expect(vm.usageOnly?.reason).toContain('API key · pay-as-you-go');
      expect(vm.sourceBadge?.text).toBe('Recorded by Ptah');
      expect(vm.updatedText).toBe('Updated 1m ago');
    });

    it('maps each period to exact cost and token figures', () => {
      const usage = card(apiKey(spend())).vm.usageOnly;
      expect(usage?.spendRows?.map((row) => row.label)).toEqual([
        '7 days',
        '30 days',
      ]);
      expect(usage?.spendRows?.[0]).toMatchObject({
        key: '7d',
        cost: '$1.23',
        lowerBound: false,
        costMuted: false,
        inputTokens: '12K',
        outputTokens: '3.4K',
        cacheReadTokens: '250K',
        cacheWriteTokens: '8.1K',
      });
      expect(usage?.spendNote).toBeNull();
      expect(usage?.summary).toBe('API key · Today $1.23 · 30 days $1.23');
    });

    it('labels a period with unpriced requests as a lower bound', () => {
      const partialPeriod = period({
        knownCostMicroUsd: 2_000_000,
        pricedEvents: 3,
        unpricedEvents: 2,
      });
      const vm = card(
        apiKey(
          spend({
            coverage: 'partial',
            periods: {
              today: period(),
              '7d': period({ knownCostMicroUsd: 500_000, pricedEvents: 1 }),
              '30d': partialPeriod,
            },
            cumulative: partialPeriod,
          }),
        ),
      ).vm;
      const usage = vm.usageOnly;
      const [week, month] = usage?.spendRows ?? [];
      expect(month).toMatchObject({ cost: '$2.00', lowerBound: true });
      expect(month.costTitle).toContain('2 requests of 5 had no known price');
      // No unpriced requests and no cache writes: exact even under partial coverage.
      expect(week).toMatchObject({ cost: '$0.50', lowerBound: false });
      // No activity at all: no cost, distinct from unpriced activity. Today is
      // the metric now, so that figure is asserted there.
      expect(vm.primary).toMatchObject({ value: '—', muted: true });
      expect(usage?.spendNote).toContain('lower bound');
      expect(usage?.summary).toBe('API key · Today — · 30 days ≥ $2.00');
    });

    it('labels cache writes under partial coverage as a lower bound', () => {
      const withCacheWrites = period({
        knownCostMicroUsd: 900_000,
        pricedEvents: 2,
        cacheCreationTokens: 5_000,
      });
      const row = card(
        apiKey(
          spend({
            coverage: 'partial',
            periods: {
              today: withCacheWrites,
              '7d': withCacheWrites,
              '30d': withCacheWrites,
            },
            cumulative: withCacheWrites,
          }),
        ),
      ).vm.usageOnly?.spendRows?.[0];
      expect(row).toMatchObject({ cost: '$0.90', lowerBound: true });
    });

    it('says "Not priced" when a period has requests but none priced', () => {
      const unpriced = period({ inputTokens: 100, unpricedEvents: 1 });
      const row = card(
        apiKey(
          spend({
            coverage: 'none',
            periods: { today: unpriced, '7d': unpriced, '30d': unpriced },
            cumulative: unpriced,
          }),
        ),
      ).vm.usageOnly?.spendRows?.[0];
      expect(row).toMatchObject({
        cost: 'Not priced',
        lowerBound: false,
        costMuted: true,
      });
      expect(row?.costTitle).toBe('1 request had no known price.');
    });

    it('shows an empty state with no rows when nothing was recorded', () => {
      const none = period({ startAt: 0 });
      const usage = card(
        apiKey(
          spend({
            coverage: 'none',
            periods: { today: period(), '7d': period(), '30d': period() },
            cumulative: none,
          }),
        ),
      ).vm.usageOnly;
      expect(usage?.reason).toContain('No spend recorded yet');
      expect(usage?.emptyState).toBe('no-usage');
      expect(usage?.spendRows).toBeUndefined();
      expect(usage?.cells).toEqual([]);
    });

    it('anchors the empty state to the last reset when there was one', () => {
      const reset = period({ startAt: Date.UTC(2026, 9, 1, 9, 0) });
      const usage = card(
        apiKey(
          spend({
            coverage: 'none',
            periods: { today: period(), '7d': period(), '30d': period() },
            cumulative: reset,
          }),
        ),
      ).vm.usageOnly;
      expect(usage?.reason).toMatch(/No spend recorded since .*09:00/);
    });

    it('shows an unavailable notice without fabricated zeros', () => {
      const usage = card(
        apiKey(
          spend({
            availability: 'unavailable',
            periods: null,
            cumulative: null,
            coverage: 'none',
          }),
        ),
      ).vm.usageOnly;
      expect(usage?.reason).toContain('Usage data unavailable');
      expect(usage?.emptyState).toBeUndefined();
      expect(usage?.spendRows).toBeUndefined();
      expect(usage?.cells).toEqual([]);
      expect(usage?.summary).toBe('API key · usage unavailable');
    });

    it('leaves an owner without apiKeyUsage on its existing path', () => {
      const plain = owner([], {
        owner: apiOwner,
        status: 'unsupported-auth',
        source: undefined,
        readAt: undefined,
      });
      expect(isUsageOnlyOwner(plain)).toBe(false);
      const local = card(
        owner([], {
          localUsage: {
            kind: 'local-usage',
            label: 'Local usage',
            tokens: 14_200,
            estimatedCostUsd: 0.0496,
            observedAt: NOW,
            source: 'local-cli',
          },
        }),
      ).vm;
      expect(local.usageOnly?.spendRows).toBeUndefined();
      expect(local.usageOnly?.summary).toBe('Usage only · $0.05 · 14.2K');
    });
  });
});
