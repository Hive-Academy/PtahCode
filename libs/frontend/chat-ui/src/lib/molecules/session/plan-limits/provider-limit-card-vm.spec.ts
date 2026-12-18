import { MISSING_API_KEY_LABEL, NO_OPEN_SESSION_LABEL, PLAN_LIMIT_REASON_LABELS } from '@ptah-extension/shared';
import type { PlanLimitOwnerSnapshot, PlanLimitWindow } from '@ptah-extension/shared';
import { providerLimitCardVm, sharedActivePoolKey } from './provider-limit-card-vm';

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 5, 15, 0);
const UTC = { timeZone: 'UTC', zoneNameLocale: 'en-GB' };

function agy(group: string, kind: 'five_hour' | 'weekly', percent: number): PlanLimitWindow {
  return {
    key: kind,
    kind,
    group,
    label: kind === 'five_hour' ? '5 Hour' : 'Weekly',
    used: { kind: 'percent', percent },
    usedSource: 'provider-unofficial',
    resetSource: 'provider-unofficial',
    resetsAt: NOW + 3 * 60 * MIN,
    observedAt: NOW - 3 * MIN,
  };
}

function snapshot(providerId: string, windows: PlanLimitWindow[], status = 'available'): PlanLimitOwnerSnapshot {
  return {
    owner: { key: `${providerId}:acct`, providerId, label: providerId },
    status,
    windows,
  } as unknown as PlanLimitOwnerSnapshot;
}

const ANTIGRAVITY = snapshot('antigravity', [
  agy('Claude and GPT models', 'weekly', 100),
  agy('Claude and GPT models', 'five_hour', 0),
  agy('Gemini Models', 'weekly', 36),
  agy('Gemini Models', 'five_hour', 3),
]);

function card(activePoolKey: string | null, snap = ANTIGRAVITY, extra = {}) {
  return providerLimitCardVm({
    id: 'provider:antigravity', title: 'Antigravity', snapshot: snap, activePoolKey,
    now: NOW, time: UTC, accountId: 'c91f', ...extra,
  });
}

describe('providerLimitCardVm (design-spec §5.5, test 26)', () => {
  it('shows both Antigravity pools with the lane pool in use and a headline from that pool', () => {
    const vm = card('antigravity/gemini');
    expect(vm.pools.map(pool => [pool.key, pool.active])).toEqual([
      ['antigravity/gemini', true],
      ['antigravity/claude-gpt', false],
    ]);
    expect(vm.pools.every(pool => pool.rows.length === 2)).toBe(true);
    expect(vm.pools[0].badges.map(badge => badge.id)).toContain('in-use');
    expect(vm.status).toBeNull();
    expect(vm.accountChip).toBe('#c91f');
    expect(vm.updatedText).toBe('Updated 3m ago');
    expect(vm.usageOnly).toBeNull();
    // §2.2: the metric repeats the worst readable row. The pool in use has
    // no confirmed reading here, so the figure falls back to the other pool
    // and the caption names it: the card lists pools in configured order, so
    // the heading under the metric is not always the metric's own pool.
    expect(vm.primary?.value).toBe('100%');
    expect(vm.primary?.caption).toBe('used · Weekly · Claude and GPT');
    expect(vm.primary?.title).toBe(vm.primary?.caption);
    expect(vm.primary?.ariaText).toBe('100% used, Weekly, Claude and GPT');
    expect(JSON.stringify(vm)).not.toContain('?');
  });

  it('shows both pools with none active for an unknown model, scoping the headline', () => {
    const vm = card(null);
    expect(vm.pools).toHaveLength(2);
    expect(vm.pools.some(pool => pool.active)).toBe(false);
    expect(vm.status?.text).toBe('Claude and GPT at limit');
  });

  it('reflects the active pool when that pool is at its limit', () => {
    expect(card('antigravity/claude-gpt').status?.id).toBe('at-limit');
  });

  it('renders a Grok owner with no usage source as a usage-only one-liner', () => {
    const vm = card(null, snapshot('grok', [], 'no-usage-source'), {
      title: 'Grok', usage: { costValue: '$0.04', tokensValue: '20.9k' },
    });
    expect(vm.usageOnly?.summary).toBe('Usage only · $0.04 · 20.9k tok');
    expect(vm.pools).toEqual([]);
    expect(vm.status).toBeNull();
    expect(vm.notice).toBeNull();
    // The lane cost is the card's one figure; the body keeps only its reason.
    expect(vm.primary).toMatchObject({ value: '$0.04', caption: 'Cost', muted: false });
  });

  it('keeps a bare usage-only line when no usage value is known', () => {
    const vm = card(null, snapshot('grok', [], 'no-usage-source'), {
      title: 'Grok', usage: { costValue: '', tokensValue: '' },
    });
    expect(vm.usageOnly).toMatchObject({ cells: [], summary: 'Usage only' });
    // Unknown usage is never shown as a zero.
    expect(vm.primary).toMatchObject({ value: '—', caption: 'No usage recorded', muted: true });
  });

  it('falls back to the token count when only it is known', () => {
    const vm = card(null, snapshot('grok', [], 'no-usage-source'), {
      title: 'Grok', usage: { costValue: '', tokensValue: '20.9k' },
    });
    expect(vm.primary).toMatchObject({ value: '20.9k', caption: 'Tokens', muted: false });
  });

  it('shows "Limits not tracked" for an owner with no windows and no usage', () => {
    const vm = card(null, snapshot('claude', []));
    expect(vm.usageOnly).toBeNull();
    expect(vm.notice).toBe('Limits not tracked');
    expect(vm.primary).toBeNull();
  });

  it('builds a card for a provider with no owner snapshot at all (C2)', () => {
    const vm = providerLimitCardVm({
      id: 'provider:codex', title: 'Codex', snapshot: null, activePoolKey: null,
      now: NOW, time: UTC, notice: 'Usage not tracked',
    });
    expect(vm.pools).toEqual([]);
    expect(vm.usageOnly).toBeNull();
    expect(vm.primary).toBeNull();
    expect(vm.notice).toBe('Usage not tracked');
    expect(vm.title).toBe('Codex');
  });

  // Review fix: a usage-only card still shows an active owner-level limit hit.
describe('stale card notices', () => {
  const stale: PlanLimitOwnerSnapshot = { ...ANTIGRAVITY, status: 'stale', statusReason: 'cli-exit-error' };
  const timing = 'Stale: cached data · refresh failed today 11:13 UTC';
  const cause = 'Antigravity CLI exited with an error';

  it('keeps the failure cause beside the stale timing', () => {
    expect(card(null, stale, { notice: timing }).notice).toBe(`${timing}. ${cause}`);
  });

  it('keeps a cause already embedded in the notice only once', () => {
    const notice = `${cause.toUpperCase()}. ${timing}`;
    expect(card(null, stale, { notice }).notice).toBe(notice);
  });

  it('shows just the cause without a supplied notice', () => {
    expect(card(null, stale).notice).toBe(cause);
  });
});

describe('usage-only owners with owner-level limit evidence', () => {
    const active = [{ source: 'stream-event' as const, observedAt: NOW - MIN, resetsAt: NOW + 60 * MIN }];
    const usage = { costValue: '$0.04', tokensValue: '20.9k' };

    it('marks a no-usage-source owner at limit and keeps its usage-only body', () => {
      const vm = card(null, snapshot('grok', [], 'no-usage-source'), { title: 'Grok', usage, evidence: active });
      expect(vm.usageOnly?.summary).toBe('Usage only · $0.04 · 20.9k tok');
      expect(vm.status).toMatchObject({ id: 'at-limit', text: 'At limit', tone: 'err' });
      expect(vm.notice).toMatch(/^Limit hit · window unknown · resets /);
      expect(vm.notice).not.toContain('Usage only');
    });

    it('marks a windowless owner with local usage at limit', () => {
      const vm = card(null, snapshot('kimi-code', []), { title: 'Kimi', usage, evidence: active });
      expect(vm.usageOnly).not.toBeNull();
      expect(vm.pools).toEqual([]);
      expect(vm.status?.id).toBe('at-limit');
      expect(vm.notice).toContain('Limit hit · window unknown');
      expect(vm.notice).not.toContain('Limits not tracked');
    });

    it('leaves the plain usage-only card when the evidence has expired', () => {
      const expired = [{ ...active[0], resetsAt: NOW - MIN }];
      const vm = card(null, snapshot('grok', [], 'no-usage-source'), { title: 'Grok', usage, evidence: expired });
      expect(vm.usageOnly?.summary).toBe('Usage only · $0.04 · 20.9k tok');
      expect(vm.status).toBeNull();
      expect(vm.notice).toBeNull();
    });
  });

  it('resolves a shared lane pool and drops it for unknown or mixed models', () => {
    expect(sharedActivePoolKey('antigravity', [{ modelScope: 'antigravity/gemini' }])).toBe('antigravity/gemini');
    expect(sharedActivePoolKey('antigravity', [{ model: null }])).toBeNull();
    expect(sharedActivePoolKey('antigravity', [
      { modelScope: 'antigravity/gemini' }, { modelScope: 'antigravity/claude-gpt' },
    ])).toBeNull();
  });
});

describe('usage-only reason priority', () => {
  const grok = {
    ...snapshot('grok', [], 'no-usage-source'),
    unavailableReason: 'no-open-session' as const,
  };

  it('keeps the Grok no-source explanation beside a live hit', () => {
    const vm = card(null, grok, {
      title: 'Grok',
      evidence: [{ source: 'stream-event', observedAt: NOW - MIN, resetsAt: NOW + MIN }],
    });
    expect(vm.notice).toContain('Limit hit');
    expect(vm.notice).not.toContain(NO_OPEN_SESSION_LABEL);
    // This card carries no totals, so the sentence promises none.
    expect(vm.usageOnly?.reason).toBe('Grok does not report plan limits.');
  });

  it('offers the machine usage sentence only with totals to show', () => {
    const vm = card(null, grok, {
      title: 'Grok',
      usage: { tokensValue: '720', costValue: '$0.42' },
    });
    expect(vm.usageOnly?.reason).toBe(
      'Grok does not report plan limits. Showing usage from this machine.',
    );
    expect(vm.usageOnly?.summary).toBe('Usage only · $0.42 · 720 tok');
  });

  it('explains an unavailable account even without local usage', () => {
    const vm = card(null, { ...grok, status: 'service-unavailable' });
    expect(vm.notice).toBe(NO_OPEN_SESSION_LABEL);
  });

  it('prefers a missing API key over the route failure without a supplied notice', () => {
    const vm = card(null, { ...grok, status: 'unsupported-config', unknownReason: 'missing-api-key' });
    expect(vm.notice).toBe(MISSING_API_KEY_LABEL);
  });

  it.each([null, 'Cooldown: until today 15:10 UTC'])('keeps the credential reason in the usage body with notice %s', notice => {
    const vm = card(null, {
      ...grok,
      owner: { ...grok.owner, identityKind: 'credential', key: 'grok#credential:aaaaaaaaaaaaaaaa' },
      statusReason: 'api-key-no-subscription-quota',
    }, { title: 'Grok', notice });
    const reason = PLAN_LIMIT_REASON_LABELS['api-key-no-subscription-quota'];
    expect(vm.notice).toBe(notice);
    expect(vm.usageOnly?.reason).toBe(reason);
  });
});
