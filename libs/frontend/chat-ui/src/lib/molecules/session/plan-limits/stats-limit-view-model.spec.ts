import type {
  OwnerLimitEvidence,
  PlanLimitOwnerSnapshot,
  PlanLimitWindow,
  ProviderAccountUsageStatus,
  QuotaOwnerIdentityKind,
  QuotaOwnerRef,
} from '@ptah-extension/shared';
import { buildStatsLimitViewModel } from './stats-limit-view-model';
import type {
  LaneSubgroupModel,
  StatsLimitLaneRun,
  StatsLimitViewModelInput,
} from './stats-limit-view-model.types';

// Monday 5 Oct 2026 12:00 UTC. Times render in UTC with an explicit
// zone-name locale, so the text is the same on every machine.
const NOW = Date.UTC(2026, 9, 5, 12, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const UTC = { timeZone: 'UTC', zoneNameLocale: 'en-GB' } as const;

function owner(
  providerId: string,
  identityKind: QuotaOwnerIdentityKind,
  fingerprint: string,
  label: string,
): QuotaOwnerRef {
  return {
    key: `${providerId}#${identityKind}:${fingerprint}`,
    providerId,
    identityKind,
    label,
  };
}

// 16-hex fingerprints, so the display labels carry their key suffix
// ("Claude account · aaaa") the way real hashed keys do.
const CLAUDE_A = owner(
  'claude-cli',
  'account',
  'aaaaaaaaaaaaaaaa',
  'Claude account',
);
const CLAUDE_B = owner(
  'claude-cli',
  'account',
  'bbbbbbbbbbbbbbbb',
  'Claude account',
);
const CODEX = owner(
  'openai-codex',
  'cli-store',
  'cccccccccccccccc',
  'Codex account',
);
const ANTHROPIC_KEY = owner(
  'anthropic',
  'credential',
  'kkk',
  'Anthropic API key',
);
const PROXY = owner('unknown', 'unknown', 'ppp', 'Unknown owner');

function planWindow(overrides: Partial<PlanLimitWindow> = {}): PlanLimitWindow {
  return {
    key: 'five_hour',
    kind: 'five_hour',
    label: '5-hour',
    used: { kind: 'percent', percent: 40 },
    usedSource: 'provider-api',
    resetsAt: NOW + 3 * HOUR + 10 * MIN,
    resetSource: 'provider-api',
    lastResetAt: NOW - 2 * HOUR,
    observedAt: NOW - MIN,
    ...overrides,
  };
}

const weekly = (overrides: Partial<PlanLimitWindow> = {}) =>
  planWindow({
    key: 'weekly',
    kind: 'weekly',
    label: 'Weekly',
    resetsAt: NOW + 3 * DAY,
    lastResetAt: NOW - 4 * DAY,
    ...overrides,
  });

/** Opus-only exhaustion read from an error. */
const weeklyOpusExhausted = () =>
  planWindow({
    key: 'weekly_model:opus',
    kind: 'weekly_model',
    label: 'Weekly · Opus',
    modelScope: 'opus',
    used: { kind: 'percent', percent: 100 },
    resetsAt: NOW + 2 * DAY,
    lastResetAt: NOW - 5 * DAY,
    exhaustion: {
      observedAt: NOW - 10 * MIN,
      source: 'error-derived',
      resetsAt: NOW + 2 * DAY,
    },
  });

function snapshot(
  ref: QuotaOwnerRef,
  overrides: Partial<PlanLimitOwnerSnapshot> = {},
): PlanLimitOwnerSnapshot {
  return {
    owner: ref,
    status: 'available',
    windowSetEstablished: true,
    windows: [planWindow(), weekly()],
    ownerEvidence: [],
    ...overrides,
  };
}

let runSeq = 0;
function run(overrides: Partial<StatsLimitLaneRun> = {}): StatsLimitLaneRun {
  runSeq += 1;
  return {
    runId: `run-${runSeq}`,
    cli: 'ptah-cli',
    cliLabel: 'Claude',
    role: 'docs',
    model: 'sonnet',
    modelScope: 'sonnet',
    status: 'completed',
    restored: false,
    startedAt: NOW - HOUR,
    quotaOwner: CLAUDE_A,
    usageTotals: { inputTokens: 1000, outputTokens: 500, costUsd: 0.1 },
    ...overrides,
  };
}

function input(
  overrides: Partial<StatsLimitViewModelInput> = {},
): StatsLimitViewModelInput {
  return {
    sessionId: 'session-1',
    sessionOwnerKey: CLAUDE_A.key,
    sessionModelScope: 'sonnet',
    owners: [snapshot(CLAUDE_A)],
    laneRuns: [],
    now: NOW,
    time: UTC,
    ...overrides,
  };
}

function onlySubgroup(vm: ReturnType<typeof buildStatsLimitViewModel>) {
  expect(vm.laneTiles).toHaveLength(1);
  expect(vm.laneTiles[0].subgroups).toHaveLength(1);
  return vm.laneTiles[0].subgroups[0];
}

function noteTexts(group: LaneSubgroupModel): string[] {
  return group.notes.map((note) => note.text);
}

describe('buildStatsLimitViewModel', () => {
  it('shows the reset for a fresh full provider reading', () => {
    const full = planWindow({
      used: { kind: 'percent', percent: 100 },
      exhaustion: undefined,
    });
    const vm = buildStatsLimitViewModel(input({ owners: [snapshot(CLAUDE_A, { windows: [full] })] }));
    expect(vm.planTiles[0].window?.resetFacts[0]).toContain('Limit reached');
    expect(vm.planTiles[0].window?.resetFacts[0]).toContain('resets');
    expect(vm.planTiles[0].window?.resetFacts[0]).not.toContain('reset unknown');
  });
  it.each([
    ['unsupported-config', 'This configuration does not support plan usage'],
    ['provider-unsupported', 'This provider does not report plan usage'],
    ['cli-unavailable', 'The CLI is unavailable'],
    ['cli-version-unsupported', 'This CLI version does not support plan usage'],
  ] as const)('explains a failed lane usage refresh (%s)', (status, explanation) => {
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE_A), snapshot(CLAUDE_B, {
        status, windows: [], windowSetEstablished: false,
      })],
      laneRuns: [run({ quotaOwner: CLAUDE_B })],
    }));
    expect(noteTexts(onlySubgroup(vm))).toContain(`Plan usage unavailable: ${explanation}`);
    expect(noteTexts(onlySubgroup(vm))).not.toContain(status);
  });

  it('keeps an unavailable account tile label and value concise when its snapshot is missing', () => {
    const vm = buildStatsLimitViewModel(input({ owners: [] }));
    expect(vm.planTiles[0]).toMatchObject({ label: 'Usage', value: 'Unavailable' });
  });

  describe('F53 owner identity (A1)', () => {
    it('same provider, account A session vs account B lane: different owner with full detail', () => {
      const vm = buildStatsLimitViewModel(
        input({
          owners: [snapshot(CLAUDE_A), snapshot(CLAUDE_B)],
          laneRuns: [run({ quotaOwner: CLAUDE_B })],
        }),
      );
      const group = onlySubgroup(vm);
      expect(group.ownerStatus).toBe('different');
      expect(group.ownerLabel).toBe('Different owner');
      expect(group.planTileChips).toEqual([]);
      expect(group.windows.map((entry) => entry.windowKey)).toEqual([
        'five_hour',
        'weekly',
      ]);
      expect(group.windows[0].resetFacts).toEqual([
        'Resets today 15:10 UTC · in 3h 10m',
      ]);
      expect(group.windows[0].sourceChips).toEqual(['Provider API']);
    });

    it('same provider and same account: "Same account as this session" with see-plan-tiles chips', () => {
      const vm = buildStatsLimitViewModel(input({ laneRuns: [run()] }));
      const group = onlySubgroup(vm);
      expect(group.ownerStatus).toBe('same');
      expect(group.ownerText).toBe(
        'Same account as this session · see plan tiles',
      );
      expect(group.windows).toEqual([]);
      expect(group.planTileChips).toEqual([
        {
          planTileId: `plan:${CLAUDE_A.key}:five_hour`,
          chip: { tone: 'success', glyph: '✓', text: '5-hour · OK' },
        },
        {
          planTileId: `plan:${CLAUDE_A.key}:weekly`,
          chip: { tone: 'success', glyph: '✓', text: 'Weekly · OK' },
        },
      ]);
      expect(group.state).toBe('confirmed-room');
      expect(vm.planTiles.map((tile) => tile.id)).toEqual(
        group.planTileChips.map((entry) => entry.planTileId),
      );
    });
  });

  describe('F54 unknown session owner', () => {
    it('shows an unavailable plan tile and never compares a lane with it', () => {
      const vm = buildStatsLimitViewModel(
        input({
          sessionOwnerKey: null,
          owners: [snapshot(CLAUDE_A)],
          laneRuns: [run()],
        }),
      );
      expect(vm.planTiles).toHaveLength(1);
      expect(vm.planTiles[0]).toMatchObject({
        id: 'plan-status:none',
        label: 'Usage',
        value: 'Unavailable',
      });
      expect(vm.indicator).toBeUndefined();
      const group = onlySubgroup(vm);
      expect(group.ownerLabel).toBe('Unknown owner');
      expect(group.ownerStatus).toBe('unknown-session-owner');
      expect(group.planTileChips).toEqual([]);
    });

    it('a lane whose own owner cannot be determined borrows no windows', () => {
      const vm = buildStatsLimitViewModel(
        input({
          owners: [snapshot(CLAUDE_A), snapshot(PROXY)],
          laneRuns: [run({ quotaOwner: PROXY })],
        }),
      );
      const group = onlySubgroup(vm);
      expect(group.ownerStatus).toBe('undetermined');
      expect(group.ownerText).toBe(
        "Limit unavailable · quota owner cannot be determined; no other account's windows are borrowed",
      );
      expect(group.state).toBe('unknown');
      expect(group.windows).toEqual([]);
      expect(group.planTileChips).toEqual([]);
      expect(vm.laneTiles[0].limitChips).toEqual([]);
    });
  });

  describe('F55 account change A to B, restored runs (G3)', () => {
    const owners = [snapshot(CLAUDE_A), snapshot(CLAUDE_B)];

    it('a restored run recorded on A in a session now on B is "Different owner"; a new run on B is "Same account"', () => {
      const vm = buildStatsLimitViewModel(
        input({
          sessionOwnerKey: CLAUDE_B.key,
          owners,
          laneRuns: [
            run({ restored: true, usageTotals: null, quotaOwner: CLAUDE_A }),
            run({ quotaOwner: CLAUDE_B }),
          ],
        }),
      );
      const [first, second] = vm.laneTiles[0].subgroups;
      expect(first.ownerStatus).toBe('different');
      // Status is a badge word, never a "Restored · completed" sentence.
      expect(first.runs[0].status).toEqual({ tone: 'neutral', text: 'Completed' });
      expect(first.runs[0].started).toEqual({
        short: '5 Oct 11:00',
        full: 'Mon 5 Oct 2026 11:00 UTC',
      });
      expect(second.runs[0].started?.short).toBe('5 Oct 11:00');
      expect(second.ownerStatus).toBe('same');
    });

    it('a run with no recorded owner is "owner not recorded", never the current owner', () => {
      const vm = buildStatsLimitViewModel(
        input({
          sessionOwnerKey: CLAUDE_B.key,
          owners,
          laneRuns: [run({ restored: true, quotaOwner: undefined })],
        }),
      );
      const group = onlySubgroup(vm);
      expect(group.ownerStatus).toBe('not-recorded');
      expect(group.ownerLabel).toBe('Unknown owner');
      expect(group.ownerText).toContain('Limit unavailable · owner not recorded');
      // The lane summary states the limit; the footnote never repeats it.
      expect(group.footnote).toBe(
        "owner not recorded; no other account's windows are borrowed",
      );
      expect(vm.laneTiles[0].summary).toBe(
        '1.5k tokens · cost $0.10 · Limit unavailable',
      );
      expect(group.state).toBe('unknown');
      expect(group.windows).toEqual([]);
      expect(group.planTileChips).toEqual([]);
    });

    it('a malformed recorded owner reads as not recorded', () => {
      const malformed = {
        key: 42,
        providerId: 'claude-cli',
        identityKind: 'account',
      } as unknown as QuotaOwnerRef;
      const vm = buildStatsLimitViewModel(
        input({ laneRuns: [run({ quotaOwner: malformed })] }),
      );
      expect(onlySubgroup(vm).ownerStatus).toBe('not-recorded');
    });
  });

  describe('F56 no hidden windows (A2)', () => {
    it('Sonnet session, Opus lane on the same account, Opus-only exhaustion', () => {
      const claude = snapshot(CLAUDE_A, {
        windows: [planWindow(), weekly(), weeklyOpusExhausted()],
      });
      const vm = buildStatsLimitViewModel(
        input({
          owners: [claude],
          laneRuns: [
            run({ model: 'opus', modelScope: 'opus', role: 'refactor' }),
          ],
        }),
      );
      // No session plan tile for the Opus window; the Sonnet session is fine.
      expect(vm.planTiles.map((tile) => tile.id)).toEqual([
        `plan:${CLAUDE_A.key}:five_hour`,
        `plan:${CLAUDE_A.key}:weekly`,
      ]);
      expect(vm.indicator).toBeUndefined();

      const group = onlySubgroup(vm);
      expect(group.ownerStatus).toBe('same');
      expect(group.state).toBe('at-limit');
      expect(group.planTileChips.map((entry) => entry.chip.text)).toEqual([
        '5-hour · OK',
        'Weekly · OK',
      ]);
      expect(group.windows).toHaveLength(1);
      expect(group.windows[0]).toMatchObject({
        windowKey: 'weekly_model:opus',
        state: 'limit-reached',
        usedText: '100% used',
        percent: 100,
        resetFacts: ['Limit reached — resets Wed 7 Oct 12:00 UTC · in 2d 0h'],
        sourceChips: ['used · reset Provider API', 'limit From error'],
      });
      expect(vm.laneTiles[0].tone).toBe('error');
    });
  });

  describe('F57 stable tile ids', () => {
    it('keeps every tile id across a push with new usage values', () => {
      const build = (percent: number, tokens: number) =>
        buildStatsLimitViewModel(
          input({
            owners: [
              snapshot(CLAUDE_A, {
                windows: [planWindow({ used: { kind: 'percent', percent } })],
              }),
            ],
            laneRuns: [
              run({ runId: 'r1', usageTotals: { totalTokens: tokens } }),
            ],
          }),
        );
      const ids = (vm: ReturnType<typeof build>) => [
        ...vm.planTiles.map((tile) => tile.id),
        ...vm.laneTiles.map((tile) => tile.id),
        vm.subtotal?.id,
      ];
      expect(ids(build(40, 100))).toEqual(ids(build(95, 9000)));
      expect(ids(build(40, 100))).toEqual([
        `plan:${CLAUDE_A.key}:five_hour`,
        'lane:ptah-cli:docs',
        'lanes-subtotal',
      ]);
    });
  });

  describe('F58 session isolation', () => {
    it('each session shows only the runs it is given', () => {
      const a = buildStatsLimitViewModel(
        input({
          laneRuns: [
            run({ runId: 'a1', cli: 'codex', cliLabel: 'Codex', role: null }),
          ],
        }),
      );
      const b = buildStatsLimitViewModel(
        input({ sessionId: 'session-2', laneRuns: [run({ runId: 'b1' })] }),
      );
      expect(a.laneTiles.map((tile) => tile.id)).toEqual(['lane:codex:none']);
      expect(b.laneTiles.map((tile) => tile.id)).toEqual([
        'lane:ptah-cli:docs',
      ]);
      expect(a.laneTiles[0].subgroups[0].runs.map((row) => row.runId)).toEqual([
        'a1',
      ]);
      expect(b.laneTiles[0].subgroups[0].runs.map((row) => row.runId)).toEqual([
        'b1',
      ]);
    });
  });

  describe('F59 lane usage stays out of the session totals', () => {
    it('produces no session token or cost field', () => {
      const vm = buildStatsLimitViewModel(input({ laneRuns: [run()] }));
      // Exact key list: a new session token or cost field must fail here.
      expect(Object.keys(vm).sort()).toEqual([
        'inspectorRuns',
        'laneTiles',
        'lanesCount',
        'planTiles',
        'providerLimits',
        'sessionProviderAccountId',
        'sessionProviderCard',
        'sessionProviderLabel',
        'subtotal',
      ]);
      expect(vm.inspectorRuns).toHaveLength(1);
      expect(vm.providerLimits).toHaveLength(1);
    });

    it.each([
      ['null', null],
      ['absent', undefined],
    ])('usageTotals %s reads unknown, never 0', (_label, usageTotals) => {
      const vm = buildStatsLimitViewModel(
        input({ laneRuns: [run({ restored: true, usageTotals })] }),
      );
      const tile = vm.laneTiles[0];
      expect(tile.tokensText).toBe('—');
      expect(tile.costLine).toBe('');
      expect(tile.tokensValue).toBe('');
      expect(tile.costValue).toBe('');
      expect(tile.runChip.text).toBe('Restored · completed');
      expect(tile.runStatusText).toBe('Completed');
      expect(vm.subtotal).toMatchObject({ tokensValue: '', costValue: '' });
      expect(tile.subgroups[0].runs[0]).toMatchObject({
        tokensText: '—',
        costText: '—',
      });
      expect(vm.subtotal?.summary).toBe(
        'Usage unavailable',
      );
    });

    it('an undefined field inside a total is unknown', () => {
      const vm = buildStatsLimitViewModel(
        input({
          laneRuns: [
            run({
              runId: 'known',
              usageTotals: { totalTokens: 1500, costUsd: 0.25 },
            }),
            run({ runId: 'partial', usageTotals: { inputTokens: 700 } }),
          ],
        }),
      );
      const tile = vm.laneTiles[0];
      expect(tile.tokensText).toBe('1.5k tokens');
      expect(tile.tokensUnknownText).toBe('+1 unknown');
      expect(tile.costLine).toBe('cost $0.25 (+1 unknown)');
      const rows = tile.subgroups[0].runs;
      expect(rows[1]).toMatchObject({
        index: 2,
        tokensText: '—',
        costText: '—',
      });
      expect(tile.summary).toBe(
        '1.5k tokens (+1 unknown) · cost $0.25 (+1 unknown) · Room',
      );
      expect(tile.subgroups[0].columns).toEqual({
        model: true,
        tokens: true,
        cost: true,
        started: true,
      });
      // Compact values: an unknown run makes the known sums lower bounds.
      expect(tile.tokensValue).toBe('≥1.5k');
      expect(tile.costValue).toBe('≥$0.25');
      expect(vm.subtotal).toEqual({
        id: 'lanes-subtotal',
        caption: 'lane · not in totals',
        tokensText: '≥1.5k tokens known',
        tokensValue: '≥1.5k',
        costValue: '≥$0.25',
        summary: '≥$0.25 known cost · 1 lane · 2 runs · 1 cost unknown',
      });
    });
  });

  describe('F60 collapsed indicator', () => {
    it('is absent when the session has room or its state is unknown', () => {
      expect(buildStatsLimitViewModel(input()).indicator).toBeUndefined();
      const noSource = snapshot(CLAUDE_A, {
        status: 'no-usage-source',
        windows: [],
        windowSetEstablished: false,
      });
      const vm = buildStatsLimitViewModel(input({ owners: [noSource] }));
      expect(vm.indicator).toBeUndefined();
      expect(vm.planTiles[0]).toMatchObject({
        value: 'No usage source',
        detailLines: [
          'Claude account · aaaa does not report plan usage, so no percentage is shown.',
        ],
      });
    });

    it('shows near limit with window, value and reset', () => {
      const vm = buildStatsLimitViewModel(
        input({
          owners: [
            snapshot(CLAUDE_A, {
              windows: [planWindow({ used: { kind: 'percent', percent: 94 } })],
            }),
          ],
        }),
      );
      expect(vm.indicator).toEqual({
        state: 'near-limit',
        tone: 'warning',
        text: 'Near · 5-hour 94% · resets today 15:10 UTC',
      });
      expect(vm.planTiles[0]).toMatchObject({
        value: '94% used',
        chip: { tone: 'warning', glyph: '▲', text: 'Near limit' },
        tone: 'warning',
      });
    });

    it('shows owner-level exhaustion with zero windows', () => {
      const evidence: OwnerLimitEvidence = {
        observedAt: NOW - 5 * MIN,
        source: 'stream-event',
        resetsAt: NOW + 5 * HOUR + 5 * MIN,
      };
      const vm = buildStatsLimitViewModel(
        input({
          owners: [
            snapshot(CLAUDE_A, {
              windows: [],
              windowSetEstablished: false,
              ownerEvidence: [evidence],
            }),
          ],
        }),
      );
      expect(vm.indicator).toEqual({
        state: 'at-limit',
        tone: 'error',
        text: 'At limit · window unknown · resets today 17:05 UTC',
      });
      expect(vm.planTiles).toEqual([
        expect.objectContaining({
          id: `plan-evidence:${CLAUDE_A.key}`,
          value: 'At limit',
          resetLine: 'window unknown · resets today 17:05 UTC · in 5h 5m',
          chip: { tone: 'error', glyph: '■', text: 'At limit' },
          sourceChips: ['Live event'],
        }),
      ]);
    });
  });

  describe('plan tiles', () => {
    it('uses active exhaustion reset for both absolute text and countdown', () => {
      const window = planWindow({
        used: { kind: 'percent', percent: 100 },
        exhaustion: { observedAt: NOW - MIN, source: 'error-derived', resetsAt: NOW + HOUR },
      });
      const tile = buildStatsLimitViewModel(
        input({ owners: [snapshot(CLAUDE_A, { windows: [window] })] }),
      ).planTiles[0];
      expect(tile.resetsAt).toBe(NOW + HOUR);
      expect(tile.resetLine).toContain('resets today 13:00 UTC');
      expect(tile.resetLine).not.toContain('in 1h');
    });

    it('a reset after the last observation reads unknown with passed and next reset apart', () => {
      const passed = planWindow({
        resetsAt: NOW - 40 * MIN,
        lastResetAt: undefined,
        observedAt: NOW - 68 * MIN,
        used: { kind: 'percent', percent: 80 },
      });
      const vm = buildStatsLimitViewModel(
        input({ owners: [snapshot(CLAUDE_A, { windows: [passed] })] }),
      );
      const tile = vm.planTiles[0];
      expect(tile).toMatchObject({
        value: 'unknown',
        resetLine: 'reset today 11:20 UTC passed · next unknown',
        chip: { tone: 'neutral', glyph: '↻', text: 'Reset · usage unknown' },
        sourceChips: ['Provider API'],
      });
      expect(tile.window?.percent).toBeUndefined();
      expect(tile.resetsAt).toBeUndefined();
      expect(tile.window?.resetFacts).toEqual([
        'Reset today 11:20 UTC · 40m ago came after the last observation (today 10:52 UTC): current usage unknown',
        'Next reset unknown',
      ]);
    });

    it('uses the upcoming reset after a previous reset passed', () => {
      const passed = planWindow({
        lastResetAt: NOW - 40 * MIN,
        resetsAt: NOW + 4 * HOUR,
        observedAt: NOW - 68 * MIN,
      });
      const vm = buildStatsLimitViewModel(
        input({ owners: [snapshot(CLAUDE_A, { windows: [passed] })] }),
      );
      expect(vm.planTiles[0].resetLine).toContain('in 4h 0m');
      expect(vm.planTiles[0].resetsAt).toBeUndefined();
    });

    it('expired owner evidence never claims current exhaustion', () => {
      const vm = buildStatsLimitViewModel(
        input({
          owners: [
            snapshot(CLAUDE_A, {
              windows: [],
              ownerEvidence: [
                {
                  observedAt: NOW - 2 * HOUR,
                  source: 'error-derived',
                  resetsAt: NOW - 10 * MIN,
                },
              ],
            }),
          ],
        }),
      );
      expect(vm.indicator).toBeUndefined();
      expect(vm.planTiles[0]).toMatchObject({
        value: 'Limit hit · expired',
        resetLine: 'window unknown · reset today 11:50 UTC passed',
        chip: { tone: 'neutral', glyph: '↻', text: 'Expired' },
        tone: 'neutral',
      });
    });

    it('shows stale and active cooldown tiles', () => {
      const vm = buildStatsLimitViewModel(
        input({
          owners: [
            snapshot(CLAUDE_A, {
              status: 'stale',
              staleSince: NOW - 47 * MIN,
              windows: [planWindow()],
              cooldown: { until: NOW + 14 * MIN, observedAt: NOW - MIN },
            }),
          ],
        }),
      );
      expect(vm.planTiles.map((tile) => [tile.kind, tile.value])).toEqual([
        ['status', 'Stale'],
        ['window', '40% used'],
        ['cooldown', 'until today 12:14 UTC'],
      ]);
      expect(vm.planTiles[0].resetLine).toBe(
        'cached data · refresh failed today 11:13 UTC',
      );
      expect(vm.planTiles[1].chip?.text).toBe('Aged');
      expect(vm.planTiles[2].resetLine).toBe('retry delay, not a plan reset');
      expect(vm.planTiles[2].sourceChips).toEqual(['From error']);
    });

    it.each([
      ['with windows', [planWindow()]],
      ['without windows', []],
    ])('keeps the stale "refresh failed" status and the cooldown in the dense card notice %s', (_label, windows) => {
      const vm = buildStatsLimitViewModel(
        input({
          owners: [
            snapshot(CLAUDE_A, {
              status: 'stale',
              statusReason: 'cli-exit-error',
              staleSince: NOW - 47 * MIN,
              windows,
              cooldown: { until: NOW + 14 * MIN, observedAt: NOW - MIN },
            }),
          ],
        }),
      );
      const notice = vm.sessionProviderCard?.notice ?? '';
      expect(notice).toContain('Stale: cached data · refresh failed today 11:13 UTC');
      expect(notice).toContain('Cooldown: until today 12:14 UTC');
      expect(notice.match(/CLI exited with an error/gi)).toHaveLength(1);
    });

    it('keeps the owner suffix separate from the truncating caption lead', () => {
      const canonical = buildStatsLimitViewModel(input()).planTiles[0];
      const nonCanonicalOwner = {
        ...CLAUDE_A,
        key: 'claude-cli#account:short',
      };
      const nonCanonical = buildStatsLimitViewModel(
        input({
          sessionOwnerKey: nonCanonicalOwner.key,
          owners: [snapshot(nonCanonicalOwner)],
        }),
      ).planTiles[0];

      expect(canonical).toMatchObject({
        captionLead: 'Claude account',
        captionTail: '· aaaa',
        caption: 'Claude account · aaaa',
      });
      expect(nonCanonical.captionLead).toBe('Claude account');
      expect(nonCanonical.captionTail).toBeUndefined();
      expect(nonCanonical.caption).toBe('Claude account');
    });

    it('renders absolute times in the zone it is given', () => {
      const vm = buildStatsLimitViewModel(
        input({ time: { timeZone: 'Europe/Berlin', zoneNameLocale: 'en-GB' } }),
      );
      expect(vm.planTiles[0].resetLine).toBe(
        'resets today 17:10 CEST',
      );
    });
  });

  describe('saved-evidence owners (Batch 13 binding)', () => {
    it('(i) a past owner known only from saved evidence is last-known evidence, not a failure', () => {
      const past = snapshot(CLAUDE_B, {
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [weekly({ used: { kind: 'percent', percent: 60 } })],
      });
      const vm = buildStatsLimitViewModel(
        input({
          owners: [snapshot(CLAUDE_A), past],
          laneRuns: [run({ quotaOwner: CLAUDE_B })],
        }),
      );
      const group = onlySubgroup(vm);
      expect(group.ownerStatus).toBe('different');
      expect(group.notes[0]).toEqual({
        tone: 'info',
        text: 'No current read for this account · showing its last-known evidence',
      });
      expect(group.windows.map((entry) => entry.windowKey)).toEqual(['weekly']);
      expect(noteTexts(group).join(' ')).not.toContain('service-unavailable');
      expect(vm.laneTiles[0].tone).toBe('neutral');
    });

    it('(i) the face of a last-known owner shows its own last-known value, never "Limit unavailable" (G3)', () => {
      const past = snapshot(CLAUDE_B, {
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [
          planWindow({ used: { kind: 'percent', percent: 20 } }),
          weekly({ used: { kind: 'percent', percent: 60 } }),
        ],
      });
      const vm = buildStatsLimitViewModel(
        input({
          // The session owner A has a weekly window at 40%; it is never borrowed.
          owners: [snapshot(CLAUDE_A), past],
          laneRuns: [
            run({ restored: true, usageTotals: null, quotaOwner: CLAUDE_B }),
          ],
        }),
      );
      const group = onlySubgroup(vm);
      const lastKnown = {
        tone: 'neutral',
        glyph: '◷',
        text: 'Last known · Weekly 60% used',
      };
      // No room is confirmed: the state stays unknown, only the wording follows the panel.
      expect(group.state).toBe('unknown');
      expect(group.stateChip).toEqual(lastKnown);
      expect(vm.laneTiles[0].limitChips).toEqual([
        { chip: lastKnown, sourceChips: ['Provider API'] },
      ]);
      expect(vm.laneTiles[0].tone).toBe('neutral');
    });

    it('(i) a last-known owner with only expired evidence names it on the face', () => {
      const past = snapshot(CLAUDE_B, {
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [],
        ownerEvidence: [
          {
            observedAt: NOW - 3 * DAY,
            source: 'error-derived',
            resetsAt: NOW - DAY,
          },
        ],
      });
      const vm = buildStatsLimitViewModel(
        input({
          owners: [snapshot(CLAUDE_A), past],
          laneRuns: [run({ quotaOwner: CLAUDE_B })],
        }),
      );
      expect(vm.laneTiles[0].limitChips.map((face) => face.chip.text)).toEqual([
        'Last known · limit evidence',
      ]);
      expect(onlySubgroup(vm).state).toBe('unknown');
    });

    it('(i) a last-known owner with an unknown value keeps "Limit unavailable" on the face', () => {
      const past = snapshot(CLAUDE_B, {
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [weekly({ used: undefined, usedSource: undefined })],
      });
      const vm = buildStatsLimitViewModel(
        input({
          owners: [snapshot(CLAUDE_A), past],
          laneRuns: [run({ quotaOwner: CLAUDE_B })],
        }),
      );
      expect(vm.laneTiles[0].limitChips.map((face) => face.chip.text)).toEqual([]);
    });

    it('(ii) a saved Claude account owner with no open session', () => {
      const saved = snapshot(CLAUDE_B, {
        status: 'service-unavailable',
        unavailableReason: 'no-open-session',
        windowSetEstablished: false,
        windows: [],
      });
      const vm = buildStatsLimitViewModel(
        input({
          owners: [snapshot(CLAUDE_A), saved],
          laneRuns: [run({ quotaOwner: CLAUDE_B })],
        }),
      );
      const group = onlySubgroup(vm);
      expect(group.notes).toEqual([
        {
          tone: 'info',
          text: 'No open session for this account · showing its last-known evidence',
        },
      ]);
      expect(group.state).toBe('unknown');
      // No evidence of its own: the session owner's windows are never borrowed.
      expect(group.stateChip.text).toBe('Limit unavailable');
      expect(vm.laneTiles[0].limitChips.map((face) => face.chip.text)).toEqual([]);
    });

    it('(iii) a saved Anthropic API-key owner is unsupported, with no windows', () => {
      const keyOwner = snapshot(ANTHROPIC_KEY, {
        status: 'unsupported-auth',
        windowSetEstablished: false,
        windows: [],
      });
      const vm = buildStatsLimitViewModel(
        input({
          owners: [snapshot(CLAUDE_A), keyOwner],
          laneRuns: [run({ quotaOwner: ANTHROPIC_KEY })],
        }),
      );
      const group = onlySubgroup(vm);
      expect(group.windows).toEqual([]);
      expect(group.notes).toEqual([
        {
          tone: 'neutral',
          text: 'Plan usage is not reported for this sign-in method',
        },
      ]);
      expect(noteTexts(group).join(' ')).not.toContain('last-known');
    });

    it('(iv) an unknown status from a newer backend is a neutral note, never a throw', () => {
      // Version skew: 'telemetry-outage' is no member this build knows, so
      // the assertion stands in for a cached or desynced client. The
      // switch's default must answer with the generic note instead of
      // throwing and blanking the whole stats view model (review M2).
      const unknownStatus =
        'telemetry-outage' as ProviderAccountUsageStatus;
      const keyOwner = snapshot(ANTHROPIC_KEY, {
        status: unknownStatus,
        windowSetEstablished: false,
        windows: [],
      });
      const vm = buildStatsLimitViewModel(
        input({
          owners: [snapshot(CLAUDE_A), keyOwner],
          laneRuns: [run({ quotaOwner: ANTHROPIC_KEY })],
        }),
      );
      const group = onlySubgroup(vm);
      expect(group.notes).toEqual([
        {
          tone: 'neutral',
          text: 'Plan usage unavailable: The latest usage could not be retrieved',
        },
      ]);
      expect(noteTexts(group).join(' ')).not.toContain('last-known');
    });

    it('the session owner failing its read shows an Unavailable tile', () => {
      const vm = buildStatsLimitViewModel(
        input({
          owners: [
            snapshot(CLAUDE_A, {
              status: 'service-unavailable',
              unavailableReason: 'no-open-session',
              windowSetEstablished: false,
              windows: [],
            }),
          ],
        }),
      );
      expect(vm.planTiles).toEqual([
        expect.objectContaining({
          id: `plan-status:${CLAUDE_A.key}`,
          value: 'Unavailable',
          resetLine: '',
          detailLines: ['no open session', 'Plan usage could not be read (no open session).'],
          caption: 'Claude account · aaaa',
          captionLead: 'Claude account',
          captionTail: '· aaaa',
        }),
      ]);
    });
  });

  describe('session owner status reason (issue 1459)', () => {
    const AGY = owner('antigravity', 'cli-store', 'dddddddddddddddd', 'Antigravity account');

    it('names the typed reason in the dashboard words, never the raw status', () => {
      const vm = buildStatsLimitViewModel(input({
        sessionOwnerKey: AGY.key,
        owners: [snapshot(AGY, {
          status: 'service-unavailable', statusReason: 'cli-not-found',
          windowSetEstablished: false, windows: [],
        })],
      }));
      expect(vm.planTiles).toEqual([expect.objectContaining({
        value: 'Unavailable',
        detailLines: ['Antigravity CLI (agy) not found',
          'Plan usage could not be read: Antigravity CLI (agy) not found.'],
      })]);
      expect(JSON.stringify(vm.planTiles)).not.toContain('service-unavailable');
    });

    it('uses the neutral label for another provider and a status sentence without a reason', () => {
      const timedOut = buildStatsLimitViewModel(input({
        owners: [snapshot(CLAUDE_A, {
          status: 'service-unavailable', statusReason: 'cli-timeout',
          windowSetEstablished: false, windows: [],
        })],
      }));
      expect(timedOut.planTiles[0].detailLines).toContain(
        'Plan usage could not be read: Usage read did not respond in time.');
      const bare = buildStatsLimitViewModel(input({
        owners: [snapshot(CLAUDE_A, { status: 'service-unavailable', windowSetEstablished: false, windows: [] })],
      }));
      expect(bare.planTiles[0].detailLines).toContain(
        'Plan usage could not be read: The usage service is unavailable.');
    });
  });

  describe('lane notes and face', () => {
    it('model-scope-unknown and estimated-limit are informational notes', () => {
      const codex = snapshot(CODEX, {
        windows: [planWindow(), weeklyOpusExhausted()],
        ownerEvidence: [
          { observedAt: NOW - MIN, source: 'estimated', resetsAt: NOW + HOUR },
        ],
      });
      const vm = buildStatsLimitViewModel(
        input({
          owners: [snapshot(CLAUDE_A), codex],
          laneRuns: [
            run({
              cli: 'codex',
              cliLabel: 'Codex',
              role: null,
              quotaOwner: CODEX,
              modelScope: null,
            }),
          ],
        }),
      );
      const group = onlySubgroup(vm);
      expect(group.state).toBe('unknown');
      expect(group.notes).toEqual(
        expect.arrayContaining([
          {
            tone: 'info',
            text: 'Model unknown · model-specific limits are not applied',
          },
          {
            tone: 'info',
            text: 'A local estimate suggests a limit · not confirmed',
          },
        ]),
      );
      expect(group.windows.map((entry) => entry.windowKey)).toEqual([
        'five_hour',
      ]);
    });

    it('subgroups by owner and model scope with affected-run wording', () => {
      const claude = snapshot(CLAUDE_A, {
        windows: [
          planWindow({ used: { kind: 'percent', percent: 93 } }),
          weeklyOpusExhausted(),
        ],
      });
      const vm = buildStatsLimitViewModel(
        input({
          owners: [claude],
          laneRuns: [
            run({ model: 'sonnet', modelScope: 'sonnet', status: 'running' }),
            run({ model: 'opus', modelScope: 'Opus' }),
          ],
        }),
      );
      const tile = vm.laneTiles[0];
      expect(tile.label).toBe('Claude · docs');
      expect(tile.caption).toBe('lane · not in totals');
      expect(tile.runChip).toEqual({
        tone: 'live',
        text: 'Live · 1 of 2 running',
      });
      expect(tile.subgroups.map((group) => group.key)).toEqual([
        `${CLAUDE_A.key}|sonnet`,
        `${CLAUDE_A.key}|opus`,
      ]);
      expect(tile.limitChips.map((entry) => entry.chip.text)).toEqual([
        'At limit · 1 of 2 runs (opus)',
        'Near limit · 1 of 2 runs (sonnet)',
      ]);
      expect(tile.limitChips[0].sourceChips).toEqual([
        'used · reset Provider API',
        'limit From error',
      ]);
    });

    it.each(['near-limit', 'at-limit'] as const)('counts unknown runs alongside a %s warning', (state) => {
      const vm = buildStatsLimitViewModel(input({
        owners: [snapshot(CLAUDE_A, {
          // classifyWindow reports at-limit only with active exhaustion
          // evidence; 100% used alone is near-limit by design.
          windows: [planWindow(state === 'at-limit'
            ? {
              used: { kind: 'percent', percent: 100 },
              exhaustion: { observedAt: NOW - 10 * MIN, source: 'error-derived', resetsAt: NOW + 3 * HOUR + 10 * MIN },
            }
            : { used: { kind: 'percent', percent: 93 } })],
        })],
        laneRuns: [run(), run({ quotaOwner: CLAUDE_B }), run({ quotaOwner: CLAUDE_B })],
      }));
      expect(vm.laneTiles[0].limitChips.map((entry) => entry.chip.text)).toEqual([
        `${state === 'at-limit' ? 'At limit' : 'Near limit'} · 1 of 3 runs (sonnet)`,
      ]);
    });

    it('a quota failure run marks the run chip', () => {
      const vm = buildStatsLimitViewModel(
        input({ laneRuns: [run({ status: 'failed', failureKind: 'quota' })] }),
      );
      expect(vm.laneTiles[0].runChip).toEqual({
        tone: 'error',
        glyph: '■',
        text: 'Quota failure',
      });
      expect(vm.lanesCount).toBe(1);
    });

    it('has no lane tiles or subtotal without runs', () => {
      const vm = buildStatsLimitViewModel(input());
      expect(vm.laneTiles).toEqual([]);
      expect(vm.subtotal).toBeUndefined();
      expect(vm.lanesCount).toBe(0);
    });
  });

  describe('failed refresh while data is held', () => {
    it('adds a neutral notice with the newest held observation in local time', () => {
      const vm = buildStatsLimitViewModel(
        input({
          refreshFailed: true,
          owners: [
            snapshot(CLAUDE_A, {
              windows: [
                planWindow({ observedAt: NOW - 2 * HOUR }),
                weekly({ observedAt: NOW - 3 * HOUR }),
              ],
              ownerEvidence: [
                {
                  observedAt: NOW - HOUR - 30 * MIN,
                  source: 'error-derived',
                },
              ],
            }),
          ],
        }),
      );
      expect(vm.refreshNotice).toBe(
        'Refresh failed — showing last observed data (observed today 10:30 UTC)',
      );
    });

    it('keeps the age-based window states as they are', () => {
      const failed = buildStatsLimitViewModel(input({ refreshFailed: true }));
      const ok = buildStatsLimitViewModel(input());
      expect(failed.planTiles).toEqual(ok.planTiles);
      expect(failed.indicator).toEqual(ok.indicator);
    });

    it('has no notice after a good read or when nothing is held', () => {
      expect(buildStatsLimitViewModel(input()).refreshNotice).toBeUndefined();
      expect(
        buildStatsLimitViewModel(input({ refreshFailed: false })).refreshNotice,
      ).toBeUndefined();
      expect(
        buildStatsLimitViewModel(input({ refreshFailed: true, owners: [] }))
          .refreshNotice,
      ).toBeUndefined();
    });

    it('omits the time when no held owner has an observation', () => {
      const vm = buildStatsLimitViewModel(
        input({
          refreshFailed: true,
          owners: [snapshot(CLAUDE_A, { windows: [], ownerEvidence: [] })],
        }),
      );
      expect(vm.refreshNotice).toBe(
        'Refresh failed — showing last observed data',
      );
    });
  });
});

describe('inspector provider grouping', () => {
  it('deduplicates roles and keeps the shared strip output', () => {
    const vm = buildStatsLimitViewModel(input({ laneRuns: [
      run({ role: 'frontend' }), run({ role: 'backend' }), run({ role: 'docs' }),
    ] }));
    expect(vm.providerLimits).toHaveLength(1);
    expect(vm.providerLimits[0].id).toBe('provider:ptah-cli');
    expect(vm.inspectorRuns).toHaveLength(3);
    expect(vm.laneTiles).toHaveLength(3);
    expect(vm.subtotal).toBeDefined();
  });

  it('keeps account, family, reading and notes in separate fields', () => {
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE_A, { windows: [weekly({ group: 'Models', label: 'Models · Weekly' })] })],
      laneRuns: [run(), run({ quotaOwner: CLAUDE_B })],
    }));
    expect(vm.providerLimits[0].ownerDetails).toEqual([
      {
        owner: 'Claude (subscription)', group: 'Models', label: 'Weekly', value: '40% used',
        reset: vm.planTiles[0].window?.reset?.short, source: vm.planTiles[0].sourceChips[0], note: '',
        full: expect.stringContaining(vm.planTiles[0].resetLine),
      },
      { owner: CLAUDE_B.key, note: 'Usage unknown', group: '', label: '', value: '', reset: '', source: '' },
    ]);
  });

  // TASK_2026_2537_175d: one reading, one place. A window that the charts
  // draw is removed from the owner rows here, in the model; a window that no
  // chart shows is kept, because it is the only reading of that family.
  it('removes an owner row that a chart already draws and keeps one that it does not', () => {
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE_A, { windows: [
        weekly({ label: 'Weekly' }),
        weeklyOpusExhausted(),
      ] })],
      laneRuns: [run({ quotaOwner: CLAUDE_A })],
    }));
    const provider = vm.providerLimits[0];
    const drawn = provider.windows.filter(tile => tile.kind === 'window').map(tile => tile.label);
    expect(drawn).toContain('Weekly');
    // The drawn window is stated by its chart alone.
    expect(provider.ownerDetails.map(row => row.label)).not.toContain('Weekly');
    // A window no chart draws keeps its row, so no reading is lost.
    for (const row of provider.ownerDetails.filter(entry => entry.note === '')) {
      expect(drawn).not.toContain(row.label);
    }
  });

  it('does not combine different recorded accounts into one percentage', () => {
    const vm = buildStatsLimitViewModel(input({ laneRuns: [
      run({ quotaOwner: CLAUDE_A }), run({ quotaOwner: CLAUDE_B }),
    ] }));
    expect(vm.providerLimits[0].ownerState).toBe('multiple');
    expect(vm.providerLimits[0].windows).toHaveLength(0);
    expect(vm.providerLimits[0].message).toBe('Multiple accounts');
  });
  it('does not attribute an unowned run to the only known account', () => {
    const vm = buildStatsLimitViewModel(input({ laneRuns: [
      run({ quotaOwner: CLAUDE_A }), run({ quotaOwner: null }),
    ] }));
    expect(vm.providerLimits[0]).toMatchObject({ ownerState: 'multiple', windows: [], message: 'Multiple accounts' });
    expect(vm.providerLimits[0].ownerDetails).toContainEqual({
      owner: 'Unknown owner', note: 'Limits not tracked', group: '', label: '', value: '', reset: '', source: '',
    });
    // C2: one rail, one card anatomy. A provider with no single owner has no
    // snapshot and no window, and still renders a card whose notice says so.
    expect(vm.providerLimits[0].card).toMatchObject({
      pools: [], usageOnly: null, primary: null, notice: 'Multiple accounts',
    });
  });

  it('gives a provider with no owner at all the card and the line the fallback printed', () => {
    const vm = buildStatsLimitViewModel(input({ laneRuns: [run({ quotaOwner: null })] }));
    expect(vm.providerLimits[0].ownerState).toBe('untracked');
    expect(vm.providerLimits[0].message).toBe('Limits not tracked');
    expect(vm.providerLimits[0].card.notice).toBe('Usage not tracked');
    expect(vm.providerLimits[0].card.pools).toEqual([]);
  });

  it('builds the session card even when the account is not resolved, keeping its detail', () => {
    const vm = buildStatsLimitViewModel(input({ sessionOwnerKey: null, owners: [] }));
    expect(vm.sessionProviderCard).toBeDefined();
    expect(vm.sessionProviderCard?.title).toBe('Session');
    // The retired branch showed the reason and its tooltip detail; both stay.
    expect(vm.sessionProviderCard?.notice).toContain('Account not resolved');
    expect(vm.sessionProviderCard?.notice).toContain("This session's account is not resolved yet");
    expect(vm.sessionProviderCard?.pools).toEqual([]);
  });

  it('gives each Ptah CLI agent its own tile under its configured name (TASK_2026_905)', () => {
    const vm = buildStatsLimitViewModel(input({ laneRuns: [
      run({ ptahCliId: 'glm-id', cliLabel: 'Glm', role: null }),
      run({ ptahCliId: 'kimi-id', cliLabel: 'kimi code', role: null }),
    ] }));
    expect(vm.providerLimits.map(p => [p.id, p.label])).toEqual([
      ['provider:ptah-cli:glm-id', 'Glm'],
      ['provider:ptah-cli:kimi-id', 'kimi code'],
    ]);
    expect(vm.laneTiles.map(tile => tile.label)).toEqual(['Glm', 'kimi code']);
  });

  it.each([
    ['older', NOW - 2 * HOUR],
    ['newer', NOW],
  ])('labels an agent group by its configured name when the nameless restore is %s (TASK_2026_905)', (_order, nameless) => {
    const vm = buildStatsLimitViewModel(input({ laneRuns: [
      run({ ptahCliId: 'glm-id', cliLabel: 'Ptah CLI', cliLabelSource: 'product', restored: true, startedAt: nameless, role: null }),
      run({ ptahCliId: 'glm-id', cliLabel: 'Glm', startedAt: NOW - HOUR, role: null }),
    ] }));
    expect(vm.providerLimits).toHaveLength(1);
    expect(vm.providerLimits[0].label).toBe('Glm');
    expect(vm.laneTiles[0].label).toBe('Glm');
  });

  it('falls back to the product name only when no run has a configured name (TASK_2026_905)', () => {
    const vm = buildStatsLimitViewModel(input({ laneRuns: [
      run({ ptahCliId: 'glm-id', cliLabel: 'Ptah CLI', cliLabelSource: 'product', role: null }),
    ] }));
    expect(vm.providerLimits[0].label).toBe('Ptah CLI');
  });

  it('keeps a model-specific window under its own label when scopes differ', () => {
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE_A, { windows: [weeklyOpusExhausted()] })],
      laneRuns: [run({ modelScope: 'opus' }), run({ modelScope: 'sonnet' })],
    }));
    const provider = vm.providerLimits[0];
    expect(provider.message).toBe('');
    expect(provider.windows.map(tile => tile.window?.windowKey)).toEqual([weeklyOpusExhausted().key]);
    expect(provider.windows.some(tile => tile.kind === 'status')).toBe(false);
    expect(provider.indicator?.state).toBe('at-limit');
  });

  it('shows the account-wide windows once across lanes on different models', () => {
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE_A)],
      laneRuns: [run({ modelScope: 'opus' }), run({ modelScope: 'sonnet' }), run({ modelScope: null })],
    }));
    const provider = vm.providerLimits[0];
    expect(provider.message).toBe('');
    expect(provider.accountId).toBeTruthy();
    expect(provider.windows.filter(tile => tile.kind === 'window')).toHaveLength(2);
  });
});

describe('inspector provider states', () => {
  it('projects a trimmed group or null for the same window on older and newer snapshots', () => {
    const ungrouped = planWindow({ label: 'Gemini models 5-hour' });
    const grouped = { ...ungrouped, group: ' Gemini models ' };
    for (const [window, group] of [[ungrouped, null], [grouped, 'Gemini models']] as const) {
      const vm = buildStatsLimitViewModel(input({
        owners: [snapshot(CLAUDE_A, { windows: [window] })], laneRuns: [run()],
      }));
      expect(vm.planTiles[0].window).toMatchObject({ group, label: ungrouped.label });
      expect(vm.providerLimits[0].windows[0].window).toMatchObject({ group, label: ungrouped.label });
    }
  });

  it('uses the typed signed-out reason in the plan tile, provider and lane note', () => {
    const grok = owner('grok', 'account', 'aaaaaaaaaaaaaaaa', 'Grok account');
    const signedOut = snapshot(grok, { status: 'no-usage-source', statusReason: 'cli-not-signed-in', windows: [] });
    const reason = 'Sign in to the Grok CLI (run grok login)';
    const lane = run({ quotaOwner: grok, cli: 'grok', cliLabel: 'Grok' });
    const session = buildStatsLimitViewModel(input({ sessionOwnerKey: grok.key, owners: [signedOut], laneRuns: [lane] }));
    expect(session.planTiles[0].value).toBe(reason);
    expect(session.providerLimits[0].message).toBe(reason);
    expect(session.providerLimits[0].windows).toEqual([]);
    const other = buildStatsLimitViewModel(input({ owners: [snapshot(CLAUDE_A), signedOut], laneRuns: [lane] }));
    expect(other.inspectorRuns[0].notes).toContain(reason);
  });

  it.each(['stale', 'reset-invalidated'] as const)('suppresses the rail and dock limit cue for %s 100%%', state => {
    const window = planWindow({
      used: { kind: 'percent', percent: 100 },
      ...(state === 'reset-invalidated' && { observedAt: NOW - 2 * MIN, resetsAt: NOW - MIN }),
    });
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE_A, { status: state === 'stale' ? 'stale' : 'available', windows: [window] })],
      laneRuns: [run()],
    }));
    expect(vm.indicator).toBeUndefined();
    expect(vm.providerLimits[0].indicator).toBeUndefined();
    expect(vm.planTiles.find(tile => tile.kind === 'window')).toMatchObject({
      tone: 'neutral', window: { state: state === 'stale' ? 'aged' : 'reset-usage-unknown' },
    });
  });
});

describe('inspector owner supplement', () => {
  const cloud = owner('ollama-cloud', 'credential', 'dddddddddddddddd', 'Ollama Cloud');
  const grok = owner('grok', 'cli-store', 'eeeeeeeeeeeeeeee', 'Grok');
  const noSource = snapshot(grok, {
    status: 'no-usage-source', unavailableReason: 'no-open-session', windows: [], windowSetEstablished: false,
  });

  function model(extra: PlanLimitOwnerSnapshot, laneRuns: StatsLimitLaneRun[] = []) {
    return buildStatsLimitViewModel(input({ owners: [snapshot(CLAUDE_A), extra], laneRuns }));
  }

  it('shows Ollama Cloud without a lane', () => {
    const vm = model(snapshot(cloud));
    expect(vm.providerLimits).toHaveLength(1);
    expect(vm.providerLimits[0].card?.providerId).toBe('ollama-cloud');
    expect(vm.providerLimits[0].windows).toHaveLength(2);
    expect(vm.lanesCount).toBe(0);
    expect(vm.subtotal).toBeUndefined();
  });

  it.each([cloud, grok])('skips a ledger-only $providerId owner without a lane', retired => {
    expect(model(snapshot(retired, { configured: false })).providerLimits).toEqual([]);
  });

  it('explains a missing Ollama Cloud API key only when the session uses the account', () => {
    const entry = snapshot(cloud, {
      status: 'unsupported-config', unknownReason: 'missing-api-key', windows: [],
    });
    expect(model(entry).providerLimits).toEqual([]);
    const vm = model(entry, [run({ quotaOwner: cloud })]);
    expect(vm.providerLimits[0]?.card?.notice).toBe('API key missing. Add it in Settings.');
  });

  it('keeps both configured Cloud cards beside a mixed lane group', () => {
    const second = owner('ollama-cloud', 'credential', '123456789abcdddd', 'Ollama Cloud');
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE_A), snapshot(cloud, { configured: true }), snapshot(second, { configured: true })],
      laneRuns: [cloud, second].map(quotaOwner => run({ quotaOwner, cliLabel: 'Ollama Cloud' })),
    }));
    expect(vm.providerLimits).toHaveLength(3);
    const [group, ...accounts] = vm.providerLimits;
    expect(group.card?.notice).toBe('Multiple accounts');
    expect(group.windows).toEqual([]);
    expect(accounts.map(row => row.card?.id)).toEqual([
      `provider:owner:${cloud.key}`, `provider:owner:${second.key}`,
    ]);
    for (const account of accounts) expect(account.windows).toHaveLength(2);
  });

  it('skips owners represented by a single-owner group or the session', () => {
    const entry = snapshot(cloud);
    const rows = model(entry, [run({ quotaOwner: cloud })]).providerLimits;
    expect(rows.map(row => row.id)).toEqual(['provider:ptah-cli']);
    for (const current of [entry, noSource]) {
      const vm = buildStatsLimitViewModel(input({ owners: [current], sessionOwnerKey: current.owner.key }));
      expect(vm.providerLimits).toEqual([]);
    }
  });

  it('explains Grok without quota or invented usage', () => {
    const rows = model(noSource, [run({ quotaOwner: grok, cli: 'grok', cliLabel: 'Grok', usageTotals: null })]).providerLimits;
    expect(rows).toHaveLength(1);
    expect(rows[0].windows).toEqual([]);
    expect(rows[0].card?.pools).toEqual([]);
    expect(rows[0].card?.usageOnly?.reason).toContain('does not report plan limits');
    expect(rows[0].card?.usageOnly?.summary).toBe('Usage only');
    expect(JSON.stringify(rows)).not.toContain('%');
  });

  it('hides local totals of an owner no run of this chat binds', () => {
    // The Grok reader measures one CLI session and the plan-usage cache keys
    // the reading by owner, so a chat with no Grok run must not present
    // another chat's tokens and cost as its own.
    const foreign = snapshot(grok, {
      status: 'no-usage-source',
      unavailableReason: 'no-open-session',
      windows: [],
      windowSetEstablished: false,
      localUsage: {
        kind: 'local-usage', source: 'local-cli', label: 'Local',
        observedAt: NOW, tokens: 720, estimatedCostUsd: 0.42,
      },
    });
    // Without those totals the account has no reading, so it gets no card.
    expect(model(foreign).providerLimits).toEqual([]);
  });

  it('keeps the account request meter of a configured Ollama Cloud card', () => {
    // `/api/usage` counts the account on every machine, so a card that no run
    // of this chat binds can still claim it. Only a `local-cli` reading
    // belongs to one CLI session, and the test above drops that one.
    const metered = snapshot(cloud, {
      status: 'no-usage-source',
      windows: [],
      windowSetEstablished: false,
      localUsage: {
        kind: 'local-usage', source: 'provider-api', label: 'Requests',
        observedAt: NOW, tokens: 0, estimatedCostUsd: 0, requests: 128,
      },
    });
    const rows = model(metered).providerLimits;
    expect(rows).toHaveLength(1);
    const meter = rows[0].windows.filter(tile => tile.kind === 'local-usage');
    expect(meter).toHaveLength(1);
    expect(meter[0].value).toBe('128 requests');
  });

  it('keeps a configured account card when a lane group mixes two accounts', () => {
    // A group with runs on two accounts shows no single account: its
    // "Multiple accounts" card has no windows, so it must not mark either
    // owner as represented. Otherwise the configured-owner pass loses the
    // quota windows and the request meter of the configured Ollama Cloud
    // account (issue #1807).
    const second = owner('ollama-cloud', 'credential', 'ffffffffffffffff', 'Ollama Cloud');
    const metered = snapshot(cloud, {
      localUsage: {
        kind: 'local-usage', source: 'provider-api', label: 'Requests',
        observedAt: NOW, tokens: 0, estimatedCostUsd: 0, requests: 128,
      },
    });
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE_A), metered, snapshot(second)],
      laneRuns: [
        run({ quotaOwner: cloud }),
        run({ quotaOwner: second }),
      ],
    }));
    const mixed = vm.providerLimits.find(row => row.ownerState === 'multiple');
    expect(mixed?.message).toBe('Multiple accounts');
    expect(mixed?.windows).toEqual([]);
    const configured = vm.providerLimits.find(row => row.id === `provider:owner:${cloud.key}`);
    expect(configured).toBeDefined();
    expect(configured?.windows.filter(tile => tile.kind === 'window')).toHaveLength(2);
    expect(configured?.windows.find(tile => tile.kind === 'local-usage')?.value).toBe('128 requests');
  });

  it('shows the Grok API-key reason on the card, provider row and session tile', () => {
    const credential = owner('grok', 'credential', 'aaaaaaaaaaaaaaaa', 'Grok');
    const entry = snapshot(credential, {
      status: 'no-usage-source', statusReason: 'api-key-no-subscription-quota',
      unavailableReason: 'no-open-session', windows: [], windowSetEstablished: false,
    });
    const reason = 'No subscription quota for API-key login; local usage only';
    expect(model(entry).providerLimits).toEqual([]);
    const row = model(entry, [run({ quotaOwner: credential, cli: 'grok', cliLabel: 'Grok' })]).providerLimits[0];
    expect(row.message).toBe(reason);
    expect(row.card?.usageOnly?.reason).toBe(reason);
    expect(row.card?.notice).toBeNull();
    const session = buildStatsLimitViewModel(input({ sessionOwnerKey: credential.key, owners: [entry] }));
    expect(session.planTiles[0]).toMatchObject({ value: reason, unavailableReason: reason });
    expect(session.sessionProviderCard?.notice).toBe(reason);
  });

  it('explains a Grok CLI store of a lane and never shows a percentage', () => {
    const lane = run({ quotaOwner: grok, cli: 'grok', cliLabel: 'Grok' });
    const rows = model(noSource, [lane]).providerLimits;
    expect(rows).toHaveLength(1);
    expect(rows[0].message).toContain('Grok does not report plan limits');
    expect(rows[0].card?.usageOnly?.reason).toBe(rows[0].message);
    expect(JSON.stringify(rows)).not.toMatch(/No open session|%/i);
    const session = buildStatsLimitViewModel(input({ sessionOwnerKey: grok.key, owners: [noSource] }));
    expect(session.planTiles[0].value).toBe('No usage source');
    expect(session.planTiles[0].detailLines[0]).toContain('does not report plan usage');
  });

  it('never shows a Grok owner reading as this chat usage', () => {
    // The owner key identifies an account or CLI store, while the Grok reader
    // measures one CLI session. Two chats on one account would otherwise read
    // each other's tokens and cost, so the card uses only this chat's runs.
    const entry = snapshot(grok, {
      ...noSource,
      localUsage: {
        kind: 'local-usage', source: 'local-cli', label: 'Local', observedAt: NOW,
        tokens: 720, estimatedCostUsd: 0.42,
      },
    });
    for (const runs of [[], [run({ quotaOwner: grok, cliLabel: 'Grok' })]]) {
      const rows = model(entry, runs).providerLimits;
      expect(rows).toHaveLength(runs.length);
      expect(JSON.stringify(rows)).not.toContain('720');
      expect(JSON.stringify(rows)).not.toContain('0.42');
      // One reading is never presented twice beside the card summary.
      expect(rows.flatMap(row => row.windows).filter(tile => tile.kind === 'local-usage')).toEqual([]);
    }
  });

  it('deduplicates repeated keys while keeping distinct Cloud credentials', () => {
    const second = owner('ollama-cloud', 'credential', '123456789abcdddd', 'Ollama Cloud');
    const vm = buildStatsLimitViewModel(input({
      owners: [snapshot(CLAUDE_A), snapshot(cloud), snapshot(cloud), snapshot(second)],
    }));
    expect(vm.providerLimits.map(row => row.id)).toEqual([
      `provider:owner:${cloud.key}`, `provider:owner:${second.key}`,
    ]);
  });

  it('shows every configured account with a reading before any run, and no ledger-only account', () => {
    const agy = owner('antigravity', 'cli-store', 'abababababababab', 'Antigravity');
    const vm = buildStatsLimitViewModel(input({
      sessionId: null, sessionOwnerKey: CLAUDE_A.key,
      owners: [snapshot(CLAUDE_A), snapshot(CODEX), snapshot(agy), noSource, snapshot(cloud, { configured: false })],
    }));
    expect(vm.providerLimits.map(row => row.card?.providerId)).toEqual(['openai-codex', 'antigravity']);
    for (const row of vm.providerLimits) expect(row.windows.length).toBeGreaterThan(0);
  });

  it('lists the model windows of an unused account', () => {
    const rows = buildStatsLimitViewModel(input({
      sessionOwnerKey: CODEX.key,
      owners: [snapshot(CODEX), snapshot(CLAUDE_A, { windows: [planWindow(), weekly(), weeklyOpusExhausted()] })],
    })).providerLimits;
    expect(rows).toHaveLength(1);
    expect(rows[0].windows.map(tile => tile.label)).toEqual(['5-hour', 'Weekly', 'Weekly · Opus']);
    expect(rows[0].windows[2].window?.state).toBe('limit-reached');
  });

  it('lists the model windows of the main account before the session exists', () => {
    // The scope can come from the window key alone.
    const { modelScope: _scope, ...opus } = weeklyOpusExhausted();
    const owners = [snapshot(CLAUDE_A, { windows: [planWindow(), opus] })];
    const labels = (sessionId: string | null) => buildStatsLimitViewModel(input({
      sessionId, sessionOwnerKey: CLAUDE_A.key, sessionModelScope: null, owners,
    })).planTiles.map(tile => tile.label);
    expect(labels(null)).toEqual(['5-hour', 'Weekly · Opus']);
    expect(labels('s1')).toEqual(['5-hour']);
  });

  it('shows the balance of an unused account that reports no window', () => {
    const credits = { hasCredits: true, unlimited: false, balance: '12.50' };
    const bare = snapshot(CODEX, { windows: [], credits });
    const rows = model(bare).providerLimits;
    expect(rows).toHaveLength(1);
    expect(rows[0].windows.map(tile => tile.value)).toContain('12.50 remaining');
    expect(rows[0].card?.notice).toBeNull();
    // Beside plan windows the balance would only make the card taller.
    expect(model(snapshot(CODEX, { credits })).providerLimits[0].windows.every(tile => tile.kind === 'window')).toBe(true);
  });

  it('hides an unused account whose only limit hit expired', () => {
    const hit = (resetsAt: number) => snapshot(grok, {
      status: 'no-usage-source', windows: [],
      ownerEvidence: [{ source: 'error-derived', observedAt: NOW - 2 * HOUR, resetsAt, resetSource: 'error-derived' }],
    });
    expect(model(hit(NOW - HOUR)).providerLimits).toEqual([]);
    expect(model(hit(NOW + HOUR)).providerLimits).toHaveLength(1);
  });

  it('keeps the plan and the API spend of one Codex home apart', () => {
    const period = {
      startAt: 0, endAt: NOW, estimatedCostUsd: 1.5, costBasis: 'estimated-at-api-rates', pricedEvents: 2,
      unpricedEvents: 0, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0,
    };
    const spend = snapshot(CODEX, {
      windows: [], windowSetEstablished: false,
      apiKeyUsage: {
        kind: 'api-spend', availability: 'available', revision: 1, asOf: NOW, coverage: 'complete', budget: null,
        creditEvidence: [], cumulative: period, periods: { today: period, '7d': period, '30d': period },
      } as unknown as PlanLimitOwnerSnapshot['apiKeyUsage'],
    });
    const rows = buildStatsLimitViewModel(input({ owners: [snapshot(CLAUDE_A), snapshot(CODEX), spend] })).providerLimits;
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map(row => row.id)).size).toBe(2);
    expect(rows[1].windows.map(tile => tile.label)).toEqual(['Spend']);
  });
});
