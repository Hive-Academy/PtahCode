import type { LimitPoolVm, LimitRowVm } from '@ptah-extension/shared';
import type { PlanLimitCardVm, PlanLimitSpendRow } from '@ptah-extension/ui';
import { buildBoardRow, compactBoardCard, filledSegments, splitBoardTitle } from './plan-limit-board-row.model';

const row = (over: Partial<LimitRowVm> = {}): LimitRowVm => ({
  id: '|weekly', label: 'Weekly', state: 'available', percent: 47, measuredPercent: 47, valueText: '47%',
  amountText: null, remainingText: null, tone: 'ok', stripes: false, dimmed: false,
  resetRelative: 'Resets in 2d 12h', resetSpan: '2d', resetAbsolute: null, resetTitle: null,
  updatedText: null, updatedTitle: null, badges: [], pace: null, history: null, detail: '',
  ariaLabel: 'Weekly limit', ariaValueText: '47% used', ...over,
});
const pool = (rows: LimitRowVm[], over: Partial<LimitPoolVm> = {}): LimitPoolVm => ({
  key: 'default', heading: null, shortLabel: null, active: false, badges: [], rows, readableRows: rows,
  unreadable: null, missing: false, ...over,
});
const card = (over: Partial<PlanLimitCardVm> = {}): PlanLimitCardVm => ({
  id: 'x', providerId: 'anthropic', title: 'Claude (subscription)', accountLine: null, accountChip: null,
  selected: false, status: null, primary: null, sourceBadge: null, pools: [], usageOnly: null, notice: null,
  updatedText: null, updatedTitle: null, details: [], action: null, ...over,
});
const spend = (key: string, label: string, over: Partial<PlanLimitSpendRow> = {}): PlanLimitSpendRow => ({
  key, label, cost: '$6.80', lowerBound: false, costMuted: false, costTitle: null,
  inputTokens: '12K', outputTokens: '3.4K', cacheReadTokens: '258K', cacheWriteTokens: '9K', ...over,
});

describe('splitBoardTitle', () => {
  it.each([
    ['Claude (subscription)', 'Claude', 'subscription'],
    ['Codex · API key · pay-as-you-go', 'Codex', 'API key'],
    ['Ollama Cloud', 'Ollama Cloud', null],
  ])('splits %s', (title, name, plan) => {
    expect(splitBoardTitle(title)).toEqual({ name, plan });
  });
});

describe('filledSegments', () => {
  it.each([[0, 0], [0.4, 1], [34, 6], [99.9, 19], [100, 20]])('fills %d%% as %d', (percent, filled) => {
    expect(filledSegments(percent)).toBe(filled);
  });
});

describe('buildBoardRow', () => {
  it('puts the nearest limit in the circle and the other windows in lines', () => {
    const five = row({ id: '|five', label: '5 hours', percent: 34, valueText: '34%', resetRelative: 'Resets in 3h 12m' });
    const vm = buildBoardRow(card({ pools: [pool([five, row()])] }));
    expect(vm.ring).toMatchObject({ text: '47%', percent: 47, dashed: false });
    expect(vm.heading).toBe('Weekly');
    expect(vm.captions).toEqual(['Resets in 2d 12h']);
    expect(vm.windows.map(({ label, value, reset }) => [label, value, reset])).toEqual([['5 hours', '34%', '3h 12m']]);
  });

  it('says that there is no other window', () => {
    expect(buildBoardRow(card({ pools: [pool([row()])] })).texts).toEqual([{ text: 'No other window', title: null }]);
  });

  it('names the pools of a provider with two pools and marks the pool in use', () => {
    const vm = buildBoardRow(card({
      pools: [
        pool([row()], { key: 'g', heading: 'Gemini Models', shortLabel: 'Gemini', active: true }),
        pool([row({ percent: 80, valueText: '80%' })], { key: 'c', heading: 'Claude and GPT models', shortLabel: 'Claude and GPT' }),
      ],
      sourceBadge: { id: 'unofficial', text: 'Unofficial', tone: 'neutral', icon: null, title: '' },
    }));
    expect(vm.ring).toMatchObject({ text: '47%', dashed: true });
    expect(vm.captions[0]).toBe('Gemini Models · in use');
    expect(vm.windows[0]).toMatchObject({ label: 'Claude and GPT · Weekly', inUse: false, dashed: true });
  });

  it('shows no invented percent for a reached limit and keeps unread windows as text', () => {
    const vm = buildBoardRow(card({
      pools: [pool([row({ state: 'limit-reached', tone: 'err', percent: 100, measuredPercent: null, valueText: 'No reading', resetRelative: null }), row({ id: 'm', label: 'Monthly', state: 'limit-reached', tone: 'err', resetRelative: null, percent: 100, measuredPercent: 80, valueText: '80%' })], {
        unreadable: { count: 1, text: '1 window with no reading', title: '5 hours: No reading' },
      })],
    }));
    expect(vm.ring).toMatchObject({ text: 'Limit', percent: 100, tone: 'err', meter: { valueText: 'At limit' } });
    expect(vm.captions).toEqual(['Reset time unknown']);
    expect(vm.windows[0]).toMatchObject({ value: 'Limit', segments: 20, meterValue: 'At limit' });
    expect(vm.texts).toEqual([{ text: '1 window with no reading', title: '5 hours: No reading' }]);
  });

  it('shows the fullest window when no last reset is confirmed', () => {
    const unconfirmed = { state: 'not-confirmed' as const };
    const vm = buildBoardRow(card({ pools: [pool([
      row({ ...unconfirmed, id: 'a', percent: 18, measuredPercent: 18, valueText: '18%' }),
      row({ ...unconfirmed, id: 'b', percent: 64, measuredPercent: 64, valueText: '64%' }),
    ])] }));
    expect(vm.ring.text).toBe('64%');
    expect(vm.windows.map((line) => line.value)).toEqual(['18%']);
  });

  it.each([
    ['Claude (subscription)', '(subscription) · a6b0', 'subscription · a6b0'],
    ['Codex (API) · API key · pay-as-you-go', 'Not active', 'API key · Not active'],
  ])('joins the plan of %s once', (title, accountLine, plan) => {
    expect(buildBoardRow(card({ title, accountLine })).plan).toBe(plan);
  });

  it('has no arc and no figure when nothing was read', () => {
    const vm = buildBoardRow(card({ pools: [pool([], { unreadable: { count: 2, text: '2 windows with no reading', title: 'a | b' } })] }));
    expect(vm.ring).toMatchObject({ text: 'n/a', percent: null, meter: null });
    expect(vm.heading).toBe('No reading');
  });

  it('shows the spend of today once and moves the notes to Details', () => {
    const today = spend('today', 'Today', { cost: '$1.23' });
    const vm = buildBoardRow(card({
      providerId: 'codex-api',
      title: 'Codex · API key · pay-as-you-go',
      primary: { value: '$1.23', caption: 'Today · API key spend', muted: false, title: '', ariaText: '', lowerBound: true },
      notice: 'Not split by key.',
      usageOnly: {
        reason: 'No plan limits for API keys.', summary: '',
        cells: [{ key: 'today', label: 'Today', value: '4 requests', caption: null, muted: false }],
        spendRows: [spend('week', '7 days', { lowerBound: true })], promotedSpendRow: today, spendNote: 'lower bound',
      },
    }));
    expect(vm.ring).toMatchObject({ text: '$1.23', figure: true, lowerBound: true });
    expect([vm.heading, ...vm.captions]).toEqual(['Today', '4 requests', 'All keys']);
    expect(vm.usage.map(({ label, cost, lowerBound }) => [label, cost, lowerBound])).toEqual([
      ['Today', null, false], ['7 days', '$6.80', true],
    ]);
    expect(vm.usage[0].tokens).toBe('In 12K · Out 3.4K · Cache 258K');
    expect(vm.usage[0].tokensTitle).toContain('cache write 9K');
    expect(vm.notice).toBe('lower bound');
    expect(vm.details.map((item) => item.value)).toEqual(['No plan limits for API keys.', 'Not split by key.']);
  });

  it('gives the reason and the action of a provider without a reading', () => {
    const action = { kind: 'add-key' as const, label: 'Settings', providerId: 'grok' };
    const compact = compactBoardCard({ key: 'grok', providerId: 'grok', label: 'Grok', reason: 'Sign in to the Grok CLI', action });
    expect(compact.action).toBe(action);
    expect(buildBoardRow(compact)).toMatchObject({
      name: 'Grok', heading: 'No data', ring: { text: 'n/a' }, texts: [{ text: 'Sign in to the Grok CLI', title: null }],
    });
  });
});
