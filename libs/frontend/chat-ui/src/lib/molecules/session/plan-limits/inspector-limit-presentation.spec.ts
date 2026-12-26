import type { PlanWindowKey, PlanWindowState } from '@ptah-extension/shared';
import type { PlanLimitCardVm } from '@ptah-extension/ui';
import {
  inspectorLimitProvider,
  inspectorLimitStateClass,
  inspectorLimitStateWords,
  inspectorWindowCount,
  shortProviderLabel,
  shortWindowLabel,
  LEDGER_SEGMENTS,
} from './inspector-limit-presentation';
import type {
  PlanLimitTileModel,
  PlanWindowDetailModel,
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
  detail: Partial<PlanWindowDetailModel> & { windowKey: PlanWindowKey },
): PlanLimitTileModel => ({
  id,
  kind: 'window',
  label: detail.label ?? 'Weekly',
  captionLead: '',
  caption: '',
  value: '',
  resetLine: '',
  tone: 'neutral',
  sourceChips: [],
  detailLines: [],
  window: {
    label: 'Weekly',
    state: 'ok',
    usedText: '41% used',
    resetFacts: [],
    sourceChips: [],
    ...detail,
  },
});

const provider = (
  over: Partial<ProviderLaneLimitModel> = {},
): ProviderLaneLimitModel => ({
  id: 'provider:claude',
  label: 'Claude',
  ownerState: 'single',
  windows: [],
  message: '',
  ownerDetails: [],
  card: card('claude'),
  ...over,
});

describe('shortWindowLabel', () => {
  it.each<[PlanWindowKey, string]>([
    ['five_hour', '5h'],
    ['weekly', '7d'],
    ['monthly', '30d'],
    ['overage', 'over'],
    ['weekly_model:opus', '7d'],
    ['other:cli-gemini-models-five_hour', '5h'],
    ['other:cli-gemini-models-weekly', '7d'],
  ])('shortens %s to %s', (key, expected) => {
    expect(shortWindowLabel(key, 'Weekly')).toBe(expected);
  });

  it('reads the period out of a provider alias key', () => {
    expect(shortWindowLabel('other:5h', 'Five')).toBe('5h');
    expect(shortWindowLabel('other:limit5h', 'Five')).toBe('5h');
    expect(shortWindowLabel('other:7d', 'Week')).toBe('7d');
    expect(shortWindowLabel('other:limit7d', 'Week')).toBe('7d');
    expect(shortWindowLabel('other:monthtotal', 'Month')).toBe('30d');
  });

  it('falls back to the window label for an unknown provider key', () => {
    expect(shortWindowLabel('other:burst-credits', 'Burst credits')).toBe('Burs');
  });

  it('never returns an empty short label', () => {
    expect(shortWindowLabel('other:x', '   ')).toBe('win');
  });
});

describe('inspectorLimitStateClass', () => {
  it.each<[PlanWindowState, string]>([
    ['limit-reached', 'at-limit'],
    ['near-limit', 'warning'],
    ['not-confirmed', 'unconfirmed'],
    ['estimate-only', 'unconfirmed'],
    ['aged', 'unconfirmed'],
    ['usage-unknown', 'muted'],
    ['reset-usage-unknown', 'muted'],
    ['ok', 'healthy'],
  ])('maps %s to %s', (state, expected) => {
    expect(inspectorLimitStateClass(state)).toBe(expected);
  });

  it('gives every state words for the accessible name', () => {
    const states: PlanWindowState[] = [
      'limit-reached', 'reset-usage-unknown', 'usage-unknown', 'estimate-only',
      'aged', 'not-confirmed', 'near-limit', 'ok',
    ];
    for (const state of states) {
      expect(inspectorLimitStateWords(state).length).toBeGreaterThan(0);
    }
  });
});

describe('inspectorLimitProvider', () => {
  it('reads the state from the window, never from the percent', () => {
    // 4% used, but the provider refused the last request: the state wins.
    const model = inspectorLimitProvider(
      provider({
        windows: [
          windowTile('plan:claude:weekly', {
            windowKey: 'weekly',
            state: 'limit-reached',
            percent: 4,
            usedText: '4% used',
          }),
        ],
      }),
    );
    expect(model.cells[0]?.state).toBe('at-limit');
    expect(model.cells[0]?.ariaLabel).toContain('limit reached');
    // A reached limit means the window is spent, whatever the last reading was.
    expect(model.cells[0]?.filledSegments).toBe(LEDGER_SEGMENTS);
  });

  it('keeps an absent percent unknown instead of showing a zero', () => {
    const model = inspectorLimitProvider(
      provider({
        windows: [
          windowTile('plan:claude:weekly', {
            windowKey: 'weekly',
            state: 'usage-unknown',
            usedText: 'unknown',
          }),
        ],
      }),
    );
    const cell = model.cells[0];
    expect(cell?.percent).toBeNull();
    expect(cell?.percentText).toBe('');
    expect(cell?.placeholder).toBe('n/a');
    expect(cell?.filledSegments).toBe(0);
    expect(cell?.ariaLabel).toContain('usage unknown');
    expect(cell?.ariaLabel).not.toContain('0 percent');
  });

  it('drops the placeholder when a glyph already reports the state', () => {
    const model = inspectorLimitProvider(
      provider({
        windows: [
          windowTile('plan:claude:monthly', {
            windowKey: 'monthly',
            label: 'Monthly',
            state: 'limit-reached',
            usedText: 'unknown',
          }),
        ],
      }),
    );
    expect(model.cells[0]?.flagGlyph).toBe('■');
    expect(model.cells[0]?.placeholder).toBe('');
  });

  it('names provider, window, number and state in the accessible name', () => {
    const model = inspectorLimitProvider(
      provider({
        windows: [
          windowTile('plan:claude:five_hour', {
            windowKey: 'five_hour',
            label: '5 Hour',
            state: 'near-limit',
            percent: 78.4,
            usedText: '78% used',
          }),
        ],
      }),
    );
    const cell = model.cells[0];
    expect(cell?.ariaLabel).toBe('Claude, 5 Hour, 78 percent used, near the limit');
    expect(cell?.percentText).toBe('78');
    expect(cell?.shortLabel).toBe('5h');
  });

  it('separates the family prefix from the reading without changing unrelated labels', () => {
    const { cells } = inspectorLimitProvider(provider({
      windows: [
        windowTile('g', {
          windowKey: 'weekly', group: 'Gemini Models', label: 'Gemini Models · Weekly',
          usedText: '72% used', reset: { short: '2h', full: '12:00 UTC' },
          sourceChips: ['Unofficial', 'Estimated'],
        }),
        windowTile('u', { windowKey: 'weekly', label: 'Weekly · Opus' }),
        windowTile('m', { windowKey: 'weekly', group: 'Gemini', label: 'Gemini Pro · Weekly' }),
      ],
    }));
    expect(cells[0]).toMatchObject({
      groupLabel: 'Gemini Models', plainLabel: 'Weekly', usedText: '72% used',
      resetShort: '2h', sourceShort: 'Unofficial',
    });
    expect(cells[1]).toMatchObject({
      groupLabel: '', plainLabel: 'Weekly · Opus', resetShort: '', sourceShort: '',
    });
    expect(cells[2]?.plainLabel).toBe('Gemini Pro · Weekly');
  });

  it('puts the family in the accessible name and groups the windows', () => {
    const model = inspectorLimitProvider(
      provider({
        id: 'provider:antigravity',
        label: 'Antigravity',
        card: card('antigravity'),
        windows: [
          windowTile('a:g5', {
            windowKey: 'other:cli-gemini-models-five_hour',
            label: '5 Hour',
            state: 'not-confirmed',
            percent: 1,
            group: 'Gemini Models',
          }),
          windowTile('a:g7', {
            windowKey: 'other:cli-gemini-models-weekly',
            label: 'Weekly',
            state: 'not-confirmed',
            percent: 23,
            group: 'Gemini Models',
          }),
          windowTile('a:c5', {
            windowKey: 'other:cli-claude-models-five_hour',
            label: '5 Hour',
            state: 'not-confirmed',
            percent: 0,
            group: 'Claude and GPT models',
          }),
        ],
      }),
    );
    expect(model.hasFamilies).toBe(true);
    expect(model.families.map((family) => family.group)).toEqual([
      'Gemini Models',
      'Claude and GPT models',
    ]);
    expect(model.families[0]?.cells).toHaveLength(2);
    expect(model.families[0]?.tooltip).toContain('Gemini Models');
    expect(model.cells[0]?.ariaLabel).toBe(
      'Antigravity, Gemini Models, 5 Hour, 1 percent used, not confirmed',
    );
  });

  it('calls a provider with recorded usage a reading, not no source', () => {
    const usage = {
      reason: 'OpenCode does not report plan limits.',
      summary: 'Usage only · $0.0123 · 14.2k tok',
      cells: [
        { key: 'cost', label: 'Cost', value: '$0.0123', caption: null, muted: false },
      ],
    };
    const model = inspectorLimitProvider(
      provider({
        id: 'provider:opencode',
        label: 'OpenCode',
        card: { ...card('opencode'), usageOnly: usage },
        windows: [],
      }),
    );
    // No synthesized cell: the usage below it already carries the value.
    expect(model.cells).toHaveLength(0);
    expect(model.usage).toBe(usage);
  });

  it('does not take a bare "Usage only" label for a reading', () => {
    // A signed-out provider gets a usage block with no value in it. Treating
    // that as a reading would hide the "No source" cell and say nothing.
    const model = inspectorLimitProvider(
      provider({
        id: 'provider:grok',
        label: 'Grok',
        card: {
          ...card('grok'),
          usageOnly: {
            reason: 'Sign in to the Grok CLI (run grok login)',
            summary: 'Usage only',
            cells: [],
          },
        },
        windows: [],
      }),
    );
    expect(model.usage).toBeNull();
    expect(model.cells).toHaveLength(1);
    expect(model.cells[0]?.label).toBe('No source');
  });

  it('reports no source as unknown, not as zero', () => {
    const model = inspectorLimitProvider(
      provider({
        id: 'provider:zed',
        label: 'Zed',
        card: card('zed'),
        message: 'The CLI returned no reading',
        windows: [],
      }),
    );
    expect(model.hasFamilies).toBe(false);
    expect(model.cells).toHaveLength(1);
    const cell = model.cells[0];
    expect(cell?.windowKey).toBeNull();
    expect(cell?.label).toBe('No source');
    expect(cell).toMatchObject({ usedText: '', resetShort: '', sourceShort: '', groupLabel: '', plainLabel: 'No source' });
    expect(cell?.state).toBe('muted');
    expect(cell?.ariaLabel).toBe(
      'Zed, no usage source, the count is unknown, not zero',
    );
    expect(cell?.tooltip).toContain('The CLI returned no reading');
    expect(cell?.tooltip).toContain('unknown, not zero');
  });

  it('builds a tooltip from the reset facts, the note and the sources', () => {
    const model = inspectorLimitProvider(
      provider({
        windows: [
          windowTile('plan:claude:weekly', {
            windowKey: 'weekly',
            state: 'not-confirmed',
            percent: 23,
            usedText: '23% used',
            note: 'the last reset is unknown',
            resetFacts: ['Resets Monday at 09:00', 'in 3 days 4 hours'],
            sourceChips: ['Provider API'],
          }),
        ],
      }),
    );
    const tooltip = model.cells[0]?.tooltip ?? '';
    expect(tooltip).toContain('Claude · Weekly.');
    expect(tooltip).toContain('23% used, not confirmed.');
    expect(tooltip).toContain('the last reset is unknown.');
    expect(tooltip).toContain('Resets Monday at 09:00 · in 3 days 4 hours.');
    expect(tooltip).toContain('Provider API.');
  });

  it('carries the unavailable reason of a window into the tooltip', () => {
    const tile = {
      ...windowTile('plan:claude:weekly', {
        windowKey: 'weekly',
        state: 'usage-unknown',
        usedText: 'unknown',
      }),
      unavailableReason: 'The provider reported no weekly window',
    };
    const model = inspectorLimitProvider(provider({ windows: [tile] }));
    expect(model.cells[0]?.tooltip).toContain(
      'The provider reported no weekly window',
    );
  });

  it('keeps the card notice as the reason, with the owner lines', () => {
    const model = inspectorLimitProvider(
      provider({
        card: card('claude', 'Retry in 4 minutes'),
        ownerDetails: [{ owner: '2 accounts', note: 'Limits not tracked', group: '', label: '', value: '', reset: '', source: '' }],
        windows: [windowTile('plan:claude:weekly', { windowKey: 'weekly' })],
      }),
    );
    expect(model.reason).toBe('Retry in 4 minutes');
    expect(model.ownerDetails).toEqual([{ owner: '2 accounts', note: 'Limits not tracked', group: '', label: '', value: '', reset: '', source: '' }]);
  });

  it('prefers the status tile reason over the card notice', () => {
    // The signed-out case: the view model emits one `status` tile whose
    // `unavailableReason` names the exact command, and no window at all.
    const model = inspectorLimitProvider(
      provider({
        id: 'provider:grok',
        label: 'Grok',
        card: card('grok', 'Sign in to the Grok CLI (run grok login)'),
        windows: [
          {
            id: 'plan-status:grok',
            kind: 'status',
            label: 'Usage',
            captionLead: '',
            caption: '',
            value: 'Sign in to the Grok CLI (run grok login)',
            unavailableReason: 'Sign in to the Grok CLI (run grok login)',
            resetLine: 'plan usage is not reported',
            tone: 'neutral',
            sourceChips: [],
            detailLines: [],
          },
        ],
      }),
    );
    expect(model.reason).toBe('Sign in to the Grok CLI (run grok login)');
    expect(model.cells).toHaveLength(1);
    expect(model.cells[0]?.tooltip).toContain('run grok login');
    expect(model.cells[0]?.ariaLabel).toContain('unknown, not zero');
  });

  it('does not call a provider sourceless when a meter is its reading', () => {
    // Ollama Cloud reports a request count and no plan window. Saying "no
    // source" there contradicts the value the open state shows below it.
    const model = inspectorLimitProvider(
      provider({
        id: 'provider:ollama',
        label: 'Ollama',
        card: card('ollama-cloud'),
        windows: [
          {
            id: 'local',
            kind: 'local-usage',
            label: 'Requests',
            captionLead: '',
            caption: 'Requests this month',
            value: '240',
            resetLine: 'resets 1 January',
            tone: 'neutral',
            sourceChips: [],
            detailLines: [],
          },
        ],
      }),
    );
    expect(model.cells).toHaveLength(0);
    expect(model.extraTiles.map((tile) => tile.id)).toEqual(['local']);
  });

  it('prefers the card notice, which carries the cooldown as well', () => {
    const model = inspectorLimitProvider(
      provider({
        card: card('claude', 'Read failed. Retry in 4 minutes.'),
        windows: [
          {
            id: 'plan-status:claude',
            kind: 'status',
            label: 'Usage',
            captionLead: '',
            caption: '',
            value: 'Read failed',
            unavailableReason: 'Read failed',
            resetLine: '',
            tone: 'neutral',
            sourceChips: [],
            detailLines: [],
          },
        ],
      }),
    );
    expect(model.reason).toBe('Read failed. Retry in 4 minutes.');
  });

  it('carries the account, because two accounts share one provider name', () => {
    const model = inspectorLimitProvider(
      provider({
        accountId: 'abcd227d',
        windows: [windowTile('plan:claude:weekly', { windowKey: 'weekly', percent: 41 })],
      }),
    );
    expect(model.account).toBe('abcd227d');
    expect(model.cells[0]?.tooltip).toContain('Claude (abcd227d)');
  });

  it('has no reason when the provider explains nothing', () => {
    expect(
      inspectorLimitProvider(
        provider({
          windows: [windowTile('plan:claude:weekly', { windowKey: 'weekly' })],
        }),
      ).reason,
    ).toBeNull();
  });

  it('keeps only allowance and local-usage tiles beside the windows', () => {
    const extra = (id: string, kind: PlanLimitTileModel['kind']): PlanLimitTileModel => ({
      id,
      kind,
      label: id,
      captionLead: '',
      caption: '',
      value: '4',
      resetLine: '',
      tone: 'neutral',
      sourceChips: [],
      detailLines: [],
    });
    const model = inspectorLimitProvider(
      provider({
        windows: [
          windowTile('plan:claude:weekly', { windowKey: 'weekly' }),
          extra('plan-allowance:claude', 'window'),
          extra('local', 'local-usage'),
          extra('plan-evidence:claude', 'evidence'),
          extra('plan-cooldown:claude', 'cooldown'),
        ],
      }),
    );
    expect(model.extraTiles.map((tile) => tile.id)).toEqual([
      'local',
    ]);
    // The allowance tile declares kind `window` without a window detail, so it
    // is neither a cell nor an extra tile; the evidence and cooldown tiles are
    // the card's notice, not a row.
    expect(model.cells).toHaveLength(1);
  });

  it('floors the segments, so a full bar only means a full window', () => {
    const cellFor = (percent: number) =>
      inspectorLimitProvider(
        provider({
          windows: [
            windowTile('plan:claude:weekly', { windowKey: 'weekly', percent }),
          ],
        }),
      ).cells[0];
    expect(cellFor(0)?.filledSegments).toBe(0);
    // An active window never draws as empty: 1 to 9 percent lights one.
    expect(cellFor(1)?.filledSegments).toBe(1);
    expect(cellFor(9)?.filledSegments).toBe(1);
    expect(cellFor(10)?.filledSegments).toBe(1);
    expect(cellFor(41)?.filledSegments).toBe(4);
    // 95 must not draw the same full bar as a reached limit.
    expect(cellFor(95)?.filledSegments).toBe(9);
    // An `ok` window at 100 is clamped to 99, so only a reached limit fills
    // the bar; 140 is clamped the same way.
    expect(cellFor(100)?.filledSegments).toBe(9);
    expect(cellFor(140)?.filledSegments).toBe(9);
  });

  it('shows the real percent for paid overage, and still caps a window without it at 99', () => {
    const cellFor = (percent: number, overageAllowed?: boolean) =>
      inspectorLimitProvider(
        provider({
          windows: [
            windowTile('plan:grok:weekly', { windowKey: 'weekly', percent, overageAllowed }),
          ],
        }),
      ).cells[0];
    // A window with overage keeps 100 and 130 as they are, and lights every segment.
    expect(cellFor(100, true)?.percentText).toBe('100');
    expect(cellFor(130, true)?.percentText).toBe('130');
    expect(cellFor(130, true)?.filledSegments).toBe(LEDGER_SEGMENTS);
    // Without overage, the same readings stay at 99 (the state is not limit-reached).
    expect(cellFor(130)?.percentText).toBe('99');
  });

  it.each<[number, PlanWindowState, number]>([
    [72, 'not-confirmed', 7],
    [30, 'ok', 3],
  ])('keeps the floor fill for %i percent (%s)', (percent, state, expected) => {
    const model = inspectorLimitProvider(
      provider({
        windows: [
          windowTile('plan:claude:weekly', { windowKey: 'weekly', percent, state }),
        ],
      }),
    );
    expect(model.cells[0]?.filledSegments).toBe(expected);
  });

  it('never rounds a percent up to 100 unless the limit is reached', () => {
    const at = (percent: number, state: PlanWindowState) =>
      inspectorLimitProvider(
        provider({
          windows: [
            windowTile('plan:claude:weekly', { windowKey: 'weekly', percent, state }),
          ],
        }),
      ).cells[0];
    expect(at(99.6, 'near-limit')?.percentText).toBe('99');
    expect(at(100, 'limit-reached')?.percentText).toBe('100');
  });
});

describe('inspectorWindowCount', () => {
  it('counts windows, not providers, and ignores a no-source row', () => {
    const withWindows = inspectorLimitProvider(
      provider({
        windows: [
          windowTile('a', { windowKey: 'five_hour' }),
          windowTile('b', { windowKey: 'weekly' }),
        ],
      }),
    );
    const withoutWindows = inspectorLimitProvider(
      provider({ id: 'provider:zed', label: 'Zed', card: card('zed') }),
    );
    expect(inspectorWindowCount([withWindows, withoutWindows])).toBe(2);
  });
});

describe('shortProviderLabel', () => {
  const full = 'Codex (subscription)';

  it('drops the subscription suffix and keeps every other name', () => {
    const list = [{ label: full }, { label: 'Codex (API)' }];
    expect(shortProviderLabel(full, list)).toBe('Codex');
    expect(shortProviderLabel('Codex (API)', list)).toBe('Codex (API)');
  });

  it('keeps the suffix when another provider has the short name', () => {
    expect(shortProviderLabel(full, [{ label: full }, { label: 'Codex' }])).toBe(full);
  });
});
