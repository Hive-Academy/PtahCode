import {
  applicableLimits,
  classifyLaneState,
  FRESHNESS_MS,
  NEAR_LIMIT_PERCENT,
  type CliDetectionResult,
  type LaneLookupFailure,
  type OwnerLimitEvidence,
  type PlanLimitOwnerSnapshot,
  type PlanLimitWindow,
  type UsageSourceLabel,
} from '@ptah-extension/shared';
import type { LaneLimitVerdict } from '@ptah-extension/shared';
import {
  blockedColumn,
  effectiveLaneState,
  laneHealthBlock,
  findAgentLimit,
  laneBlock,
  formatAlternatives,
  formatLimitColumn,
  formatPlanLimitRows,
  formatPlanLimitsSection,
  formatSpawnLimitBlock,
  resolveSpawnLimitTarget,
  spawnRequestTarget,
  targetRowKey,
  unknownCause,
  type AgentLimit,
} from './agent-limit.formatter';
import { formatAgentList } from './mcp-response-formatter';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** 2026-10-03 12:00 UTC, the design §5 sample clock. */
const NOW = Date.UTC(2026, 9, 3, 12, 0);

const FIVE_HOUR_NEAR: PlanLimitWindow = {
  key: 'five_hour',
  kind: 'five_hour',
  label: '5-hour session',
  used: { kind: 'percent', percent: 94 },
  usedSource: 'provider-api',
  resetsAt: NOW + 3 * HOUR + 10 * MIN,
  resetSource: 'provider-api',
  lastResetAt: NOW - HOUR - 50 * MIN,
  observedAt: NOW - MIN,
};

const WEEKLY_OPUS_EXHAUSTED: PlanLimitWindow = {
  key: 'weekly_model:opus',
  kind: 'weekly_model',
  label: 'Weekly · Opus',
  modelScope: 'opus',
  used: { kind: 'percent', percent: 100 },
  usedSource: 'provider-api',
  resetsAt: NOW + DAY + 21 * HOUR,
  resetSource: 'provider-api',
  lastResetAt: NOW - 5 * DAY,
  exhaustion: { observedAt: NOW - 5 * MIN, source: 'error-derived' },
  observedAt: NOW - MIN,
};

const FIVE_HOUR_ROOM: PlanLimitWindow = {
  key: 'five_hour',
  kind: 'five_hour',
  label: '5-hour session',
  used: { kind: 'percent', percent: 38 },
  usedSource: 'provider-api',
  resetsAt: NOW + 4 * HOUR + 40 * MIN,
  resetSource: 'provider-api',
  lastResetAt: NOW - 20 * MIN,
  observedAt: NOW - MIN,
};

const WEEKLY_ROOM: PlanLimitWindow = {
  key: 'weekly',
  kind: 'weekly',
  label: 'Weekly',
  used: { kind: 'percent', percent: 12 },
  usedSource: 'provider-api',
  resetsAt: NOW + 5 * DAY + 19 * HOUR + 30 * MIN,
  resetSource: 'provider-api',
  lastResetAt: NOW - DAY,
  observedAt: NOW - MIN,
};

/** Fresh unofficial value, last reset unknown: "not confirmed". */
const FIVE_HOUR_NOT_CONFIRMED: PlanLimitWindow = {
  key: 'five_hour',
  kind: 'five_hour',
  label: '5-hour session',
  used: { kind: 'percent', percent: 57 },
  usedSource: 'provider-unofficial',
  resetsAt: NOW + 5 * HOUR,
  resetSource: 'estimated',
  observedAt: NOW - MIN,
};

const WEEKLY_USAGE_UNKNOWN: PlanLimitWindow = {
  key: 'weekly',
  kind: 'weekly',
  label: 'Weekly',
  observedAt: NOW - MIN,
};

const FIVE_HOUR_ESTIMATE: PlanLimitWindow = {
  key: 'five_hour',
  kind: 'five_hour',
  label: '5-hour session',
  used: { kind: 'percent', percent: 80 },
  usedSource: 'estimated',
  resetsAt: NOW + 2 * HOUR,
  resetSource: 'estimated',
  lastResetAt: NOW - 3 * HOUR,
  observedAt: NOW - MIN,
};

function snapshot(
  overrides: Partial<PlanLimitOwnerSnapshot> = {},
): PlanLimitOwnerSnapshot {
  return {
    owner: {
      key: 'provider#account:fingerprint',
      providerId: 'provider',
      identityKind: 'account',
      label: 'Account',
    },
    status: 'available',
    windowSetEstablished: true,
    windows: [],
    ownerEvidence: [],
    ...overrides,
  };
}

function cliRow(cli: CliDetectionResult['cli']): CliDetectionResult {
  return { cli, installed: true, messagingMode: 'steer' };
}

function ptahCliRow(id: string, name: string): CliDetectionResult {
  return {
    cli: 'ptah-cli',
    installed: true,
    messagingMode: 'queue',
    ptahCliId: id,
    ptahCliName: name,
  };
}

/** A lane result exactly as `LaneLimitLookupService` builds it. */
function lane(
  row: CliDetectionResult,
  owner: PlanLimitOwnerSnapshot | undefined,
  options: { modelScope?: string; lookupFailure?: LaneLookupFailure } = {},
): AgentLimit {
  const state = classifyLaneState(
    owner && applicableLimits(owner, options.modelScope ?? null),
    {
      now: NOW,
      nearLimitPercent: NEAR_LIMIT_PERCENT,
      freshnessMs: FRESHNESS_MS,
      lookupFailure: options.lookupFailure,
    },
  );
  const lookup =
    options.lookupFailure === 'timed-out'
      ? 'timeout'
      : options.lookupFailure === 'failed'
        ? 'failed'
        : 'ok';
  return owner
    ? { row, lookup, owner: owner.owner, snapshot: owner, state }
    : { row, lookup, state };
}

const OWNER_HIT: OwnerLimitEvidence = {
  observedAt: NOW - 20 * MIN,
  source: 'error-derived',
};

// The design §5.1 sample roster (rows named by the formatter's own rule).
const nearLane = lane(
  cliRow('copilot'),
  snapshot({ windows: [FIVE_HOUR_NEAR] }),
);
const atLimitLane = lane(
  cliRow('copilot'),
  snapshot({ windows: [FIVE_HOUR_NEAR, WEEKLY_OPUS_EXHAUSTED] }),
  { modelScope: 'opus' },
);
const roomLane = lane(
  cliRow('codex'),
  snapshot({ windows: [FIVE_HOUR_ROOM, WEEKLY_ROOM] }),
);
const notConfirmedLane = lane(
  cliRow('antigravity'),
  snapshot({ windows: [FIVE_HOUR_NOT_CONFIRMED, WEEKLY_USAGE_UNKNOWN] }),
);
const ownerLevelLane = lane(
  cliRow('opencode'),
  snapshot({ status: 'no-usage-source', ownerEvidence: [OWNER_HIT] }),
);
const timedOutLane = lane(ptahCliRow('glm-1', 'Glm'), undefined, {
  lookupFailure: 'timed-out',
});
const ROSTER = [
  atLimitLane,
  roomLane,
  notConfirmedLane,
  ownerLevelLane,
  timedOutLane,
];

describe('agent limit formatter (TASK_2026_596 Batch 14)', () => {
  it.each(['copilot', 'cursor', 'pi'] as const)(
    'shows no usage source for %s',
    (cli) => {
      expect(
        formatLimitColumn(
          lane(cliRow(cli), snapshot({ status: 'no-usage-source' })),
          NOW,
        ),
      ).toBe('no usage source');
    },
  );
  it.each<[UsageSourceLabel, string]>([
    ['provider-api', 'provider API'],
    ['cli-command', 'CLI command'],
    ['local-state', 'local state'],
    ['session-sdk', 'session SDK'],
    ['local-rpc', 'local RPC'],
  ])('shows %s and the reading age in the limit text', (source, label) => {
    const limit = lane(
      cliRow('codex'),
      snapshot({
        status: 'no-usage-source',
        source,
        readAt: NOW - 12_000,
      }),
    );
    expect(formatLimitColumn(limit, NOW)).toBe(
      `no usage source [${label}, 12s ago]`,
    );
    expect(formatLimitColumn(limit, NOW + 48_000)).toBe(
      `no usage source [${label}, 1m ago]`,
    );
  });

  it('keeps legacy limit text when the source is absent', () => {
    const limit = lane(
      cliRow('codex'),
      snapshot({ status: 'no-usage-source' }),
    );
    expect(formatLimitColumn(limit, NOW)).toBe('no usage source');
  });

  it('F42 snapshots the near-limit list state verbatim', () => {
    expect(formatLimitColumn(nearLane, NOW)).toBe(
      'near limit (5-hour session 94%)',
    );
  });

  it('F43 snapshots the exhausted window state verbatim', () => {
    expect(atLimitLane.state.state).toBe('at-limit');
    expect(formatLimitColumn(atLimitLane, NOW)).toBe(
      'AT LIMIT (Weekly · Opus, resets 2026-10-05 09:00 UTC)',
    );
  });

  it('F44 uses a stable cli plus ptahCliId row key for two lanes', () => {
    const first = lane(ptahCliRow('one', 'One'), undefined, {
      lookupFailure: 'failed',
    });
    const second = lane(ptahCliRow('two', 'Two'), undefined, {
      lookupFailure: 'failed',
    });
    expect(
      findAgentLimit([first, second], { cli: 'ptah-cli', ptahCliId: 'two' }),
    ).toBe(second);
    expect(targetRowKey(second.row)).toBe('ptah-cli:two');
  });

  it('F44 resolves a spawn request to the lane agent.spawn runs', () => {
    expect(spawnRequestTarget({ ptahCliId: 'glm-1' })).toEqual({
      cli: 'ptah-cli',
      ptahCliId: 'glm-1',
    });
    expect(spawnRequestTarget({ cli: 'codex', ptahCliId: 'glm-1' })).toEqual({
      cli: 'ptah-cli',
      ptahCliId: 'glm-1',
    });
    expect(spawnRequestTarget({ cli: 'codex' })).toEqual({ cli: 'codex' });
    const accountSelection = { kind: 'named', profileId: 'profile-a' } as const;
    expect(spawnRequestTarget({ cli: 'claude', accountSelection })).toEqual({
      cli: 'claude',
      accountSelection,
    });
    expect(spawnRequestTarget({})).toBeUndefined();
  });

  it('resolves Claude resume targets from the session record and fails open when unknown', async () => {
    const quotaOwner = {
      providerId: 'anthropic',
      identityKind: 'account' as const,
      key: 'anthropic#account:named',
      label: 'Named',
    };
    const binding = { profileId: 'p-1', runId: 'run-1' };
    expect(
      spawnRequestTarget(
        { cli: 'claude', resume_session_id: 's-named' },
        {
          cli: 'claude',
          quotaOwner,
          accountBinding: binding,
          accountBindingId: 'run-1',
          routeFacts: null,
        },
      ),
    ).toEqual({
      cli: 'claude',
      resumeState: 'known',
      quotaOwner,
      accountBinding: binding,
      accountBindingId: 'run-1',
    });

    expect(
      spawnRequestTarget(
        { cli: 'claude', resume_session_id: 's-ambient' },
        { cli: 'claude', routeFacts: null },
      ),
    ).toEqual({ cli: 'claude', resumeState: 'known' });

    expect(
      spawnRequestTarget(
        {
          cli: 'claude',
          resume_session_id: 's-ambient',
          accountSelection: { kind: 'named', profileId: 'p-1' },
        },
        { cli: 'claude', quotaOwner, routeFacts: null },
      ),
    ).toEqual({
      cli: 'claude',
      resumeState: 'known',
      accountSelection: { kind: 'named', profileId: 'p-1' },
    });

    expect(
      spawnRequestTarget(
        {
          cli: 'claude',
          resume_session_id: 's-ambient',
          accountSelection: { kind: 'ambient' },
        },
        { cli: 'claude', quotaOwner, routeFacts: null },
      ),
    ).toEqual({
      cli: 'claude',
      resumeState: 'known',
      accountSelection: { kind: 'ambient' },
    });

    await expect(
      resolveSpawnLimitTarget(
        { cli: 'claude', resume_session_id: 's-unknown' },
        async () => null,
      ),
    ).resolves.toEqual({ cli: 'claude', resumeState: 'unknown' });

    await expect(
      resolveSpawnLimitTarget(
        { cli: 'claude', resume_session_id: 's-err' },
        async () => {
          throw new Error('boom');
        },
      ),
    ).resolves.toEqual({ cli: 'claude', resumeState: 'unknown' });
  });

  it('F45 snapshots lookup timeout as unknown, never zero', () => {
    expect(formatLimitColumn(timedOutLane, NOW)).toBe(
      'unknown (limit lookup timed out)',
    );
  });

  it('F46 snapshots owner-level exhaustion with the §5.1 list wording', () => {
    expect(formatLimitColumn(ownerLevelLane, NOW)).toBe(
      'AT LIMIT (window unknown, reset unknown) [error-derived] · no usage source',
    );
  });

  it('F46 renders a not-confirmed lane with its window reason', () => {
    expect(formatLimitColumn(notConfirmedLane, NOW)).toBe(
      'unknown (5-hour session: last reset unknown)',
    );
  });

  it('uses the §2.2 reason labels for aged and partial window sets', () => {
    const aged = lane(
      cliRow('codex'),
      snapshot({ status: 'stale', windows: [FIVE_HOUR_ROOM] }),
    );
    expect(formatLimitColumn(aged, NOW)).toBe(
      'unknown (reader failed, aged value)',
    );
    const partial = lane(
      cliRow('copilot'),
      snapshot({ windowSetEstablished: false, windows: [FIVE_HOUR_ROOM] }),
    );
    expect(formatLimitColumn(partial, NOW)).toBe(
      'unknown (window set not established, partial data)',
    );
  });

  it('prints the §5.1 Plan limits rows verbatim', () => {
    const section = formatPlanLimitsSection(ROSTER, NOW);
    expect(section).toContain(
      '### Plan limits\n\n| Agent | Window | Used | State | Reset | Source |\n| --- | --- | --- | --- | --- | --- |',
    );
    expect(section).toContain(
      '| copilot | 5-hour session | 94% | near limit | resets 2026-10-03 15:10 UTC (in 3h 10m) | provider-api |',
    );
    expect(section).toContain(
      '| copilot | Weekly · Opus | 100% | LIMIT REACHED | resets 2026-10-05 09:00 UTC (in 1d 21h) | used+reset provider-api; limit error-derived |',
    );
    expect(section).toContain(
      '| antigravity | 5-hour session | 57% | not confirmed (last reset unknown) | resets 2026-10-03 17:00 UTC (in 5h 0m) | used provider-unofficial; reset estimated |',
    );
    expect(section).toContain(
      '| antigravity | Weekly | unknown | unknown | reset unknown | - |',
    );
    expect(section).toContain(
      '| opencode | (none) | no usage source | AT LIMIT (owner level, window unknown) | reset unknown | error-derived |',
    );
    expect(section).toContain(
      '| Glm | (none) | unknown | limit lookup timed out | - | - |',
    );
  });

  it('lists credits and individual allowance without changing the owner/window row shape', () => {
    const limited = lane(
      cliRow('codex'),
      snapshot({
        windows: [FIVE_HOUR_ROOM],
        allowances: [
          {
            bucketId: 'active',
            label: 'Plan',
            credits: { hasCredits: true, unlimited: true },
            individual: {
              limit: '100',
              used: '25',
              remainingPercent: 75,
              resetsAt: NOW + HOUR,
            },
          },
        ],
      }),
    );
    const rows = formatPlanLimitRows([limited], NOW);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveLength(6);
    expect(rows[0][1]).toBe('5-hour session');
    expect(rows[1]).toEqual([
      'codex',
      'Plan credits',
      'unlimited',
      'unlimited',
      '-',
      '-',
    ]);
    expect(rows[2]).toEqual([
      'codex',
      'Plan allowance',
      '25 of 100 used',
      '75% remaining',
      'resets 2026-10-03 13:00 UTC',
      '-',
    ]);
    const text = formatPlanLimitsSection([limited], NOW);
    expect(text).toContain('| codex | Plan credits | unlimited |');
    expect(text).toContain(
      '| codex | Plan allowance | 25 of 100 used | 75% remaining |',
    );
  });

  it('escapes provider cells in the rendered plan table and clamps allowance percentages', () => {
    const limited = lane(
      cliRow('codex'),
      snapshot({
        windows: [],
        allowances: [
          {
            bucketId: 'active',
            label: 'Plan | `name`\nnext',
            credits: { balance: '12|50', hasCredits: true, unlimited: false },
            individual: { limit: '100', used: '25', remainingPercent: 140 },
          },
        ],
      }),
    );
    const rows = formatPlanLimitRows([limited], NOW);
    expect(rows[1]?.[3]).toBe('100% remaining');
    const text = formatPlanLimitsSection([limited], NOW);
    expect(text).toContain('Plan \\| \\`name\\` next credits');
    expect(text).toContain('12\\|50 remaining');
    expect(text).not.toContain('name`\nnext');
    const negative = lane(
      cliRow('codex'),
      snapshot({
        windows: [],
        allowances: [
          {
            bucketId: 'negative',
            label: 'Plan',
            individual: { limit: '100', used: '25', remainingPercent: -20 },
          },
        ],
      }),
    );
    expect(formatPlanLimitRows([negative], NOW)[0]?.[3]).toBe('0% remaining');
  });

  it('prints the §5.1 alternatives lines verbatim', () => {
    const text = formatAlternatives(ROSTER, { now: NOW });
    expect(text).toContain(
      '**Confirmed room:**\n- codex: 5-hour session 38%, resets 2026-10-03 16:40 UTC (in 4h 40m) [provider-api]; Weekly 12%, resets 2026-10-09 07:30 UTC (in 5d 19h) [provider-api]',
    );
    expect(text).toContain('**Near limit:** none');
    expect(text).toContain(
      '- antigravity: not confirmed: 5-hour session: last reset unknown. 5-hour session 57% (not confirmed, last reset unknown), resets 2026-10-03 17:00 UTC (in 5h 0m) [used provider-unofficial; reset estimated]; Weekly used unknown, reset unknown',
    );
    expect(text).toContain('- Glm: limit lookup timed out; no windows known');
    expect(text).toContain(
      '- copilot: 5-hour session 94% (near limit), resets 2026-10-03 15:10 UTC (in 3h 10m) [provider-api]; Weekly · Opus 100% (LIMIT REACHED), resets 2026-10-05 09:00 UTC (in 1d 21h) [used+reset provider-api; limit error-derived]',
    );
    expect(text).toContain(
      '- opencode: at limit, window unknown, reset unknown [error-derived] · no usage source',
    );
  });

  it('F47 keeps the alternatives heading adjacent to its sentence', () => {
    expect(
      formatAlternatives([nearLane], {
        targetRowKey: 'ptah-cli:other',
        now: NOW,
      }),
    ).toContain(
      '### Alternatives by limit state\nNo other lane has confirmed room.',
    );
  });

  it('F47: the list variant (no target) prints the no-confirmed-room sentence verbatim', () => {
    const text = formatAlternatives([nearLane, notConfirmedLane], {
      now: NOW,
    });
    expect(text).toContain(
      'No lane has confirmed room. Near-limit and unknown lanes may still work; every known reset is listed below.',
    );
    expect(text).not.toContain('every lane is at its limit');
  });

  it('prints the every-lane-at-limit and single-lane sentences', () => {
    expect(
      formatAlternatives([atLimitLane, ownerLevelLane], { now: NOW }),
    ).toContain(
      'No lane has room: every lane is at its limit. Known resets are listed below.',
    );
    expect(
      formatAlternatives([nearLane], { targetRowKey: 'copilot:', now: NOW }),
    ).toBe(
      [
        '### Alternatives by limit state\nNo other lanes are available to list. This does not mean any lane is at its limit.',
        '**Confirmed room:** none',
        '**Near limit:** none',
        '**Unknown:** none',
        '**At limit:** none',
      ].join('\n\n'),
    );
  });

  it('F48 snapshots a warning with its window, reset and source', () => {
    const block = formatSpawnLimitBlock(
      [nearLane],
      { cli: 'copilot' },
      false,
      NOW,
    );
    expect(block).toContain('**Limit state:** near limit (5-hour session 94%)');
    expect(block).toContain(
      '> WARNING: 5-hour session is 94% used; resets 2026-10-03 15:10 UTC (in 3h 10m) [provider-api]. The spawn was still started.',
    );
  });

  it('F48 names the owner-level hit in the warning of a failed spawn', () => {
    const block = formatSpawnLimitBlock(
      [ownerLevelLane],
      { cli: 'opencode' },
      true,
      NOW,
    );
    expect(block).toContain(
      '> WARNING: opencode hit a usage limit at 2026-10-03 11:40 UTC [error-derived]. Window unknown, reset unknown. The spawn was still attempted.',
    );
  });

  it('F49 shows an estimated limit as a note even when it is not the first reason', () => {
    const estimatedHit: OwnerLimitEvidence = {
      observedAt: NOW - 10 * MIN,
      source: 'estimated',
      resetsAt: NOW + HOUR,
    };
    const estimated = lane(
      cliRow('copilot'),
      snapshot({
        windowSetEstablished: false,
        windows: [FIVE_HOUR_ROOM],
        ownerEvidence: [estimatedHit],
      }),
    );
    const kinds = estimated.state.reasons.map((reason) => reason.kind);
    expect(kinds[0]).toBe('window-set-not-established');
    expect(kinds).toContain('estimated-limit');

    const output = formatSpawnLimitBlock(
      [estimated],
      { cli: 'copilot' },
      false,
      NOW,
    );
    expect(output).toContain(
      '> Note (estimate, not a warning): estimated limit reached, resets 2026-10-03 13:00 UTC (in 1h 0m) [estimated]; no provider confirmation.',
    );
    expect(output).not.toContain('WARNING');
  });

  it('F49 shows an estimate-only window as a note, never a warning', () => {
    const estimated = lane(
      cliRow('codex'),
      snapshot({ windows: [FIVE_HOUR_ESTIMATE] }),
    );
    const output = formatSpawnLimitBlock(
      [estimated],
      { cli: 'codex' },
      false,
      NOW,
    );
    expect(output).toContain(
      '> Note (estimate, not a warning): 5-hour session estimated at 80% used [estimated]; no provider confirmation.',
    );
    expect(output).not.toContain('WARNING');
  });

  it('F50 keeps an unmatched spawn target as unknown', () => {
    expect(
      formatSpawnLimitBlock(
        [roomLane],
        { cli: 'ptah-cli', ptahCliId: 'missing' },
        true,
        NOW,
      ),
    ).toContain('**Limit state:** unknown (limit lookup failed)');
  });

  it('F51 labels cooldown as retry delay rather than a plan reset', () => {
    const cooling = lane(
      cliRow('codex'),
      snapshot({
        windows: [FIVE_HOUR_ROOM],
        cooldown: { until: NOW + MIN, observedAt: NOW - MIN },
      }),
    );
    const block = formatSpawnLimitBlock(
      [cooling],
      { cli: 'codex' },
      false,
      NOW,
    );
    expect(block).toContain(
      '**Limit state:** AT LIMIT (cooldown, retry after 2026-10-03 12:01 UTC)',
    );
    expect(block).toContain(
      '**Cooldown:** retrying after 2026-10-03 12:01 UTC (in 1m). This is a retry delay, not a plan reset.',
    );
  });

  it('F51 omits an expired cooldown', () => {
    const expired = lane(
      cliRow('codex'),
      snapshot({
        windows: [FIVE_HOUR_ROOM],
        cooldown: { until: NOW - MIN, observedAt: NOW - 2 * MIN },
      }),
    );
    expect(
      formatSpawnLimitBlock([expired], { cli: 'codex' }, false, NOW),
    ).not.toContain('**Cooldown:**');
  });
});

describe('limit column and spawn block: unknown and at-limit variants', () => {
  it('F42: an empty window set is unknown, never room', () => {
    const empty = lane(cliRow('codex'), snapshot({ windows: [] }));
    expect(empty.state.state).toBe('unknown');
    const column = formatLimitColumn(empty, NOW);
    expect(column).toBe('unknown (no windows reported)');
    expect(column).not.toMatch(/\b0%/);
  });

  it('F43: a single partial Claude event (window set not established) is unknown', () => {
    const partial = lane(
      cliRow('copilot'),
      snapshot({ windowSetEstablished: false, windows: [FIVE_HOUR_ROOM] }),
    );
    expect(partial.state.state).toBe('unknown');
    const column = formatLimitColumn(partial, NOW);
    expect(column).toBe('unknown (window set not established, partial data)');
  });

  it('F44: an aged snapshot observed after the last reset reads aged, not room', () => {
    const aged = lane(
      cliRow('codex'),
      snapshot({
        windows: [
          {
            ...FIVE_HOUR_ROOM,
            observedAt: NOW - FRESHNESS_MS - MIN,
            lastResetAt: NOW - FRESHNESS_MS - 30 * MIN,
          },
        ],
      }),
    );
    expect(aged.state.state).not.toBe('confirmed-room');
    const column = formatLimitColumn(aged, NOW);
    expect(column).toBe('unknown (5-hour session: aged value)');
  });

  it('F51: at-limit with a known-reset window prints the reset and the warning', () => {
    const block = formatSpawnLimitBlock(
      [atLimitLane],
      { cli: 'copilot' },
      false,
      NOW,
    );
    expect(block).toContain(
      '**Limit state:** AT LIMIT (Weekly · Opus, resets 2026-10-05 09:00 UTC)',
    );
    expect(block).toContain('> WARNING:');
    expect(block).toContain('The spawn was still started.');
  });

  it('F51: a failed spawn at the limit keeps the warning and lists alternatives', () => {
    const block = formatSpawnLimitBlock(
      [atLimitLane, roomLane],
      { cli: 'copilot' },
      true,
      NOW,
    );
    expect(block).toContain('The spawn was still attempted.');
    expect(block).toContain('### Alternatives by limit state');
    expect(block).toContain('**Confirmed room:**\n- codex:');
  });
});

describe('formatPlanLimitRows: one implementation for the list and $limits (TASK_2026_623 R10.2)', () => {
  const PLAN_LIMITS_HEADER =
    '### Plan limits\n\n| Agent | Window | Used | State | Reset | Source |\n| --- | --- | --- | --- | --- | --- |';

  /** The body rows of `formatPlanLimitsSection`, split back into cells. */
  function sectionRows(limits: readonly AgentLimit[]): string[][] {
    const section = formatPlanLimitsSection(limits, NOW);
    expect(section.startsWith(`${PLAN_LIMITS_HEADER}\n`)).toBe(true);
    return section
      .slice(PLAN_LIMITS_HEADER.length + 1)
      .split('\n')
      .map((line) => line.slice('| '.length, -' |'.length).split(' | '));
  }

  /** R10.2: the first five cells per row equal the list's, in list order. */
  function expectListEquivalent(limits: readonly AgentLimit[]): string[][] {
    const rows = formatPlanLimitRows(limits, NOW);
    expect(rows.map((cells) => cells.slice(0, 5))).toEqual(
      sectionRows(limits).map((cells) => cells.slice(0, 5)),
    );
    for (const cells of rows) {
      expect(cells).toHaveLength(6);
      for (const cell of cells) expect(cell).not.toBe('');
    }
    return rows;
  }

  const RESET_PASSED_WINDOW: PlanLimitWindow = {
    key: 'five_hour',
    kind: 'five_hour',
    label: '5-hour session',
    used: { kind: 'percent', percent: 70 },
    usedSource: 'provider-api',
    resetsAt: NOW - 10 * MIN,
    resetSource: 'provider-api',
    lastResetAt: NOW - 5 * HOUR - 10 * MIN,
    observedAt: NOW - 30 * MIN,
  };

  it('keeps the list section byte-identical to its own rows', () => {
    const body = formatPlanLimitRows(ROSTER, NOW)
      .map((cells) => `| ${cells.join(' | ')} |`)
      .join('\n');
    expect(formatPlanLimitsSection(ROSTER, NOW)).toBe(
      `${PLAN_LIMITS_HEADER}\n${body}`,
    );
    expect(formatPlanLimitsSection(ROSTER, NOW)).toBe(
      [
        PLAN_LIMITS_HEADER,
        '| copilot | 5-hour session | 94% | near limit | resets 2026-10-03 15:10 UTC (in 3h 10m) | provider-api |',
        '| copilot | Weekly · Opus | 100% | LIMIT REACHED | resets 2026-10-05 09:00 UTC (in 1d 21h) | used+reset provider-api; limit error-derived |',
        '| codex | 5-hour session | 38% | ok | resets 2026-10-03 16:40 UTC (in 4h 40m) | provider-api |',
        '| codex | Weekly | 12% | ok | resets 2026-10-09 07:30 UTC (in 5d 19h) | provider-api |',
        '| antigravity | 5-hour session | 57% | not confirmed (last reset unknown) | resets 2026-10-03 17:00 UTC (in 5h 0m) | used provider-unofficial; reset estimated |',
        '| antigravity | Weekly | unknown | unknown | reset unknown | - |',
        '| opencode | (none) | no usage source | AT LIMIT (owner level, window unknown) | reset unknown | error-derived |',
        '| Glm | (none) | unknown | limit lookup timed out | - | - |',
      ].join('\n'),
    );
  });

  it('returns no rows for no lanes, as the list prints an empty table', () => {
    expect(formatPlanLimitRows([], NOW)).toEqual([]);
    expect(formatPlanLimitsSection([], NOW)).toBe(PLAN_LIMITS_HEADER);
  });

  it('a lane with two windows gives two rows', () => {
    const rows = expectListEquivalent([roomLane]);
    expect(rows.map((cells) => cells.slice(0, 5))).toEqual([
      [
        'codex',
        '5-hour session',
        '38%',
        'ok',
        'resets 2026-10-03 16:40 UTC (in 4h 40m)',
      ],
      [
        'codex',
        'Weekly',
        '12%',
        'ok',
        'resets 2026-10-09 07:30 UTC (in 5d 19h)',
      ],
    ]);
  });

  it('a lane with no windows and no usage source reads (none), no usage source, unknown', () => {
    const noSource = lane(
      cliRow('codex'),
      snapshot({ status: 'no-usage-source' }),
    );
    expect(expectListEquivalent([noSource])).toEqual([
      ['codex', '(none)', 'no usage source', 'unknown', '-', '-'],
    ]);
  });

  it('an owner-level limit with no window reads AT LIMIT (owner level, window unknown)', () => {
    expect(expectListEquivalent([ownerLevelLane])).toEqual([
      [
        'opencode',
        '(none)',
        'no usage source',
        'AT LIMIT (owner level, window unknown)',
        'reset unknown',
        'error-derived',
      ],
    ]);
  });

  it('a reset-usage-unknown window reads used unknown, never the stale percent', () => {
    const resetPassed = lane(
      cliRow('codex'),
      snapshot({ windows: [RESET_PASSED_WINDOW] }),
    );
    expect(resetPassed.state.windows[0]?.state).toBe('reset-usage-unknown');
    const rows = expectListEquivalent([resetPassed]);
    expect(rows).toHaveLength(1);
    const row = rows[0] ?? [];
    expect(row.slice(0, 4)).toEqual([
      'codex',
      '5-hour session',
      'unknown',
      'reset passed, usage unknown',
    ]);
    expect(row.join(' ')).not.toContain('70%');
  });

  it('a failed and a timed-out lookup read limit lookup failed / timed out', () => {
    const failed = lane(cliRow('codex'), undefined, {
      lookupFailure: 'failed',
    });
    expect(expectListEquivalent([failed, timedOutLane])).toEqual([
      ['codex', '(none)', 'unknown', 'limit lookup failed', '-', '-'],
      ['Glm', '(none)', 'unknown', 'limit lookup timed out', '-', '-'],
    ]);
  });

  it('a Ptah CLI lane uses its name, or Unknown without one', () => {
    const named = lane(ptahCliRow('glm-1', 'Glm'), undefined, {
      lookupFailure: 'failed',
    });
    const nameless = lane(
      {
        cli: 'ptah-cli',
        installed: true,
        messagingMode: 'queue',
        ptahCliId: 'nameless-1',
      },
      undefined,
      { lookupFailure: 'failed' },
    );
    const rows = expectListEquivalent([named, nameless]);
    expect(rows.map((cells) => cells[0])).toEqual(['Glm', 'Unknown']);
    expect(rows.flat().join(' ')).not.toContain('nameless-1');
  });

  it('keeps list order across a mixed roster', () => {
    expect(expectListEquivalent(ROSTER)).toHaveLength(8);
  });
});

describe('unknown causes and the gate-aware spawn block (cli-lane-limits)', () => {
  function withSnapshot(
    overrides: Partial<PlanLimitOwnerSnapshot>,
  ): AgentLimit {
    return lane(cliRow('codex'), snapshot({ windows: [], ...overrides }));
  }

  it.each([
    [{ status: 'no-usage-source' as const }, 'no usage source'],
    [
      {
        status: 'service-unavailable' as const,
        unavailableReason: 'no-open-session' as const,
      },
      'no open session',
    ],
    [{ status: 'service-unavailable' as const }, 'reader failed'],
    [
      {
        status: 'service-unavailable' as const,
        statusReason: 'account-unverified' as const,
      },
      'account could not be verified',
    ],
    [
      {
        status: 'service-unavailable' as const,
        statusReason: 'cli-parse-failed' as const,
      },
      'usage response unreadable',
    ],
    [
      {
        status: 'service-unavailable' as const,
        statusReason: 'cli-backoff' as const,
      },
      'usage read paused after a failure',
    ],
    [
      {
        status: 'service-unavailable' as const,
        statusReason: 'usage-budget-exhausted' as const,
      },
      'usage read timed out',
    ],
    [
      {
        status: 'service-unavailable' as const,
        statusReason: 'cli-unavailable' as const,
      },
      'usage reader unavailable',
    ],
    [
      {
        status: 'service-unavailable' as const,
        statusReason: 'cli-not-found' as const,
      },
      'usage reader unavailable',
    ],
    [
      {
        status: 'service-unavailable' as const,
        statusReason: 'cli-timeout' as const,
      },
      'usage reader timed out',
    ],
    [
      {
        status: 'service-unavailable' as const,
        statusReason: 'cli-not-signed-in' as const,
      },
      'sign in required',
    ],
    [
      {
        status: 'service-unavailable' as const,
        statusReason: 'cli-exit-error' as const,
      },
      'usage reader failed',
    ],
    [{ status: 'stale' as const }, 'reader failed, aged value'],
    [{ status: 'provider-unsupported' as const }, 'no reader for provider'],
    [{ status: 'unsupported-config' as const }, 'credential missing'],
    [{ status: 'unsupported-auth' as const }, 'API key, no plan'],
    [{ status: 'cli-unavailable' as const }, 'cli unavailable'],
  ])('names the cause of %o', (overrides, cause) => {
    const limit = withSnapshot(overrides);
    expect(limit.state.state).toBe('unknown');
    expect(unknownCause(limit)).toBe(cause);
    expect(formatLimitColumn(limit, NOW)).toBe(
      cause === 'no usage source' ? cause : `unknown (${cause})`,
    );
  });

  it('says limits are not tracked for a lane with no owner', () => {
    const untracked: AgentLimit = {
      ...lane(cliRow('cursor'), undefined),
      lookup: 'no-owner',
    };
    expect(formatLimitColumn(untracked, NOW)).toBe(
      'unknown (limits not tracked)',
    );
    expect(formatAlternatives([untracked], { now: NOW })).toContain(
      '- cursor: limits not tracked, no limit recorded',
    );
  });

  it('adds the unknown note to a spawn on an unknown lane', () => {
    const untracked: AgentLimit = {
      ...lane(cliRow('cursor'), undefined),
      lookup: 'no-owner',
    };
    expect(
      formatSpawnLimitBlock([untracked], { cli: 'cursor' }, false, NOW),
    ).toContain(
      '> Note: limit state unknown (limits not tracked); spawned without a limit check.',
    );
    expect(
      formatSpawnLimitBlock([timedOutLane], timedOutLane.row, true, NOW),
    ).toContain(
      '> Note: limit state unknown (limit lookup timed out); attempted without a limit check.',
    );
  });

  it('never adds the unknown note to a lane with confirmed room', () => {
    expect(
      formatSpawnLimitBlock([roomLane], { cli: 'codex' }, false, NOW),
    ).not.toContain('> Note: limit state unknown');
  });

  it('says a forced spawn passed the gate', () => {
    const block = formatSpawnLimitBlock(
      [atLimitLane],
      { cli: 'copilot' },
      false,
      NOW,
      { forced: true },
    );
    expect(block).toContain('The spawn was forced past the limit gate.');
    expect(block).not.toContain('The spawn was still started.');
  });

  it('warns on a forced spawn past a cooldown', () => {
    const cooling = lane(
      cliRow('codex'),
      snapshot({
        windows: [FIVE_HOUR_ROOM],
        cooldown: { until: NOW + MIN, observedAt: NOW - MIN },
      }),
    );
    expect(
      formatSpawnLimitBlock([cooling], { cli: 'codex' }, false, NOW, {
        forced: true,
      }),
    ).toContain(
      '> WARNING: codex is in a cooldown, a retry delay. The spawn was forced past the limit gate.',
    );
  });
});

it('shows both model pools with independent resets and groups each pool by its own state', () => {
  const limit = lane(
    cliRow('antigravity'),
    snapshot({
      owner: { ...snapshot().owner, providerId: 'antigravity' },
      windows: [
        {
          ...FIVE_HOUR_ROOM,
          group: 'Claude and GPT models',
          used: { kind: 'percent', percent: 100 },
        },
        { ...FIVE_HOUR_ROOM, group: 'Gemini Models', resetsAt: NOW + HOUR },
      ],
    }),
  );
  expect(formatLimitColumn(limit, NOW)).toContain('Claude and GPT: AT LIMIT');
  expect(formatLimitColumn(limit, NOW)).toContain('Gemini: confirmed room');
  const roster = formatAgentList([limit.row], undefined, [limit]).split(
    '### Plan limits',
  )[0];
  expect(roster).toContain('**Total:** 1');
  expect(roster).toMatch(/^\|.*antigravity.*Claude and GPT: AT LIMIT.*\|$/m);
  expect(roster).toMatch(/^\|.*antigravity.*Gemini: confirmed room.*\|$/m);
  expect(formatPlanLimitRows([limit], NOW)).toMatchObject([
    [
      'antigravity · Claude and GPT',
      '5-hour session',
      '100%',
      expect.any(String),
      expect.stringContaining('16:40'),
      expect.any(String),
    ],
    [
      'antigravity · Gemini',
      '5-hour session',
      '38%',
      expect.any(String),
      expect.stringContaining('13:00'),
      expect.any(String),
    ],
  ]);
  const alternatives = formatAlternatives([limit], { now: NOW });
  expect(alternatives).toMatch(
    /\*\*Confirmed room:\*\*\n- antigravity · Gemini: .*38%.*13:00/,
  );
  expect(alternatives).toMatch(
    /\*\*At limit:\*\*\n- antigravity · Claude and GPT: .*100%.*16:40/,
  );
});

describe('recent usage-limit evidence (TASK_2026_2405, U6/U7, F1)', () => {
  /** The shared verdict for a 10-minute-old usage-limit failure, no source. */
  const RECENT: LaneLimitVerdict = {
    verdict: 'at-limit',
    basis: 'recent-failure',
    provenance: 'error-derived',
    resetsAt: NOW + 5 * MIN,
    resetEstimated: true,
    usageLimitFailures: 1,
    lastUsageLimitAt: NOW - 10 * MIN,
  };
  const withEvidence = (
    limit: AgentLimit,
    laneVerdict: LaneLimitVerdict,
    pools?: Record<string, LaneLimitVerdict>,
  ): AgentLimit => ({
    ...limit,
    localEvidence: {
      lane: laneVerdict,
      ...(pools && { pools }),
      recentOutcomes: [],
    },
  });

  const grok = withEvidence(
    lane(
      cliRow('grok'),
      snapshot({ status: 'no-usage-source', windowSetEstablished: false }),
    ),
    RECENT,
  );
  const cursor = withEvidence(
    { ...lane(cliRow('cursor'), undefined), lookup: 'no-owner' },
    RECENT,
  );

  it('grok: the list column, the At limit line and the Plan limits row', () => {
    const column =
      'AT LIMIT (recent usage-limit failure, reset unknown) [error-derived] · no usage source';
    expect(formatLimitColumn(grok, NOW)).toBe(column);
    // TASK_2026_2408's D5 re-read (`currentLaneLimitVerdict`) expires an
    // estimated-reset recent-failure verdict once `RECENT_FAILURE_BLOCK_MS`
    // has elapsed since `lastUsageLimitAt`, so `now` must be this file's
    // fixed `NOW`, not `formatAgentList`'s default real `Date.now()`.
    expect(formatAgentList([grok.row], undefined, [grok], NOW)).toContain(
      `| ${column} |`,
    );

    const alternatives = formatAlternatives([grok, roomLane], { now: NOW });
    // The whole line, so a repeated suffix fails (code review F1).
    expect(alternatives).toMatch(
      /^- grok: at limit, recent usage-limit failure, reset unknown \[error-derived\] · no usage source$/m,
    );
    expect(alternatives).toContain('**At limit:**\n- grok: ');
    expect(alternatives).not.toContain('no limit recorded');

    expect(formatPlanLimitRows([grok], NOW)).toEqual([
      [
        'grok',
        '(none)',
        'no usage source',
        'AT LIMIT (recent usage-limit failure)',
        'reset unknown',
        'error-derived',
      ],
    ]);
    expect(formatPlanLimitsSection([grok], NOW)).toContain(
      '| grok | (none) | no usage source | AT LIMIT (recent usage-limit failure) | reset unknown | error-derived |',
    );
  });

  it('cursor with no snapshot: blocked, with the exact line and row', () => {
    expect(laneBlock(cursor, NOW)).toEqual({
      kind: 'recent-failure',
      resetsAt: undefined,
      detail: 'recent usage-limit failure',
    });
    expect(formatLimitColumn(cursor, NOW)).toBe(
      'AT LIMIT (recent usage-limit failure, reset unknown) [error-derived]',
    );
    // Same `now` requirement as the grok case above (D5 re-read expiry).
    const list = formatAgentList([cursor.row], undefined, [cursor], NOW);
    expect(list).toContain(
      '- cursor: at limit, recent usage-limit failure, reset unknown [error-derived]',
    );
    expect(list).toContain(
      '| cursor | (none) | unknown | AT LIMIT (recent usage-limit failure) | reset unknown | error-derived |',
    );
    expect(list).not.toContain('no limit recorded');
    expect(formatPlanLimitRows([cursor], NOW)[0][3]).not.toBe('unknown');
  });

  it('prints a known reset and pins the blocked text the tool reuses (U6)', () => {
    const exact = withEvidence(cursor, {
      ...RECENT,
      resetsAt: NOW + 2 * HOUR,
      resetEstimated: false,
    });
    const block = laneBlock(exact, NOW);
    expect(block?.resetsAt).toBe(NOW + 2 * HOUR);
    expect(blockedColumn(block!)).toBe(
      'AT LIMIT (recent usage-limit failure, resets 2026-10-03 14:00 UTC) [error-derived]',
    );
    expect(formatLimitColumn(exact, NOW)).toBe(blockedColumn(block!));
  });

  it('does not refuse a lane for a full window with paid overage, and does for one without', () => {
    const weekly = (overageAllowed?: boolean): PlanLimitWindow => ({
      key: 'weekly',
      kind: 'weekly',
      label: 'Weekly',
      durationMins: 10_080,
      used: { kind: 'percent', percent: 100 },
      usedSource: 'provider-api',
      usedObservedAt: NOW,
      resetsAt: NOW + DAY,
      resetSource: 'provider-api',
      observedAt: NOW,
      ...(overageAllowed && { overageAllowed: true }),
    });
    const withOverage = lane(
      cliRow('grok'),
      snapshot({ windows: [weekly(true)] }),
    );
    const withoutOverage = lane(
      cliRow('grok'),
      snapshot({ windows: [weekly()] }),
    );

    expect(laneBlock(withOverage, NOW)).toBeUndefined();
    expect(laneBlock(withoutOverage, NOW)).toBeDefined();
  });

  it('leaves the lane untouched when the evidence is not a recent failure or is unavailable', () => {
    const plain = lane(
      cliRow('grok'),
      snapshot({ status: 'no-usage-source', windowSetEstablished: false }),
    );
    const unknownVerdict = withEvidence(plain, {
      verdict: 'unknown',
      basis: 'none',
      usageLimitFailures: 1,
      expired: 'success-since',
    });
    const unavailable: AgentLimit = {
      ...plain,
      localEvidence: { unavailable: true },
    };
    for (const limit of [unknownVerdict, unavailable]) {
      expect(laneBlock(limit, NOW)).toBeUndefined();
      expect(formatLimitColumn(limit, NOW)).toBe(formatLimitColumn(plain, NOW));
      expect(formatAlternatives([limit], { now: NOW })).toBe(
        formatAlternatives([plain], { now: NOW }),
      );
      expect(formatPlanLimitRows([limit], NOW)).toEqual(
        formatPlanLimitRows([plain], NOW),
      );
    }
  });

  it('antigravity: only the pool with the recent failure is blocked', () => {
    const pooled = lane(
      cliRow('antigravity'),
      snapshot({
        owner: { ...snapshot().owner, providerId: 'antigravity' },
        windows: [
          { ...FIVE_HOUR_ROOM, group: 'Claude and GPT models' },
          { ...WEEKLY_USAGE_UNKNOWN, group: 'Gemini Models' },
        ],
      }),
    );
    const pools = pooled.state.poolAlternatives ?? [];
    expect(pools.map((pool) => [pool.poolKey, pool.state])).toEqual([
      ['antigravity/claude-gpt', 'confirmed-room'],
      ['antigravity/gemini', 'unknown'],
    ]);
    const limit = withEvidence(pooled, RECENT, {
      'antigravity/claude-gpt': {
        verdict: 'confirmed-room',
        basis: 'windows',
        usageLimitFailures: 0,
      },
      'antigravity/gemini': RECENT,
    });

    const column = formatLimitColumn(limit, NOW);
    expect(column).toContain('Claude and GPT: confirmed room');
    expect(column).toContain(
      'Gemini: AT LIMIT (recent usage-limit failure, reset unknown) [error-derived]',
    );

    const alternatives = formatAlternatives([limit], { now: NOW });
    expect(alternatives).toMatch(
      /\*\*Confirmed room:\*\*\n- antigravity · Claude and GPT: 5-hour session 38%/,
    );
    expect(alternatives).toContain(
      '**At limit:**\n- antigravity · Gemini: at limit, recent usage-limit failure, reset unknown [error-derived]. Weekly used unknown, reset unknown',
    );

    const rows = formatPlanLimitRows([limit], NOW);
    expect(rows.map((row) => row.slice(0, 4))).toEqual([
      ['antigravity · Claude and GPT', '5-hour session', '38%', 'ok'],
      ['antigravity · Gemini', 'Weekly', 'unknown', 'unknown'],
      [
        'antigravity · Gemini',
        '(recent failure)',
        '-',
        'AT LIMIT (recent usage-limit failure)',
      ],
    ]);
    expect(rows[2].slice(4)).toEqual(['reset unknown', 'error-derived']);
  });
});

describe('unhealthy lane display (issue #1734 item 3)', () => {
  const failure = (minutesAgo: number) => ({
    runId: `r${minutesAgo}`,
    laneId: 'copilot',
    model: 'm',
    verdict: 'failed' as const,
    failureClass: 'crash' as const,
    endedAt: NOW - minutesAgo * MIN,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    durationMs: 900_000,
    limitWindowKind: null,
    limitResetAt: null,
  });
  const unhealthy: AgentLimit = {
    ...roomLane,
    localEvidence: {
      lane: {
        verdict: 'confirmed-room',
        basis: 'windows',
        usageLimitFailures: 0,
      },
      recentOutcomes: [failure(1), failure(2), failure(3)],
    },
  };

  it('prints UNHEALTHY with the cause count and the retry time beside the state', () => {
    // The newest crash was 1 min ago, so the 15 min cooldown ends 14 min later.
    expect(formatLimitColumn(unhealthy, NOW)).toContain(
      'confirmed room · UNHEALTHY (3 crashes, retry 12:14 UTC)',
    );
    expect(laneHealthBlock(unhealthy, NOW)?.kind).toBe('health');
  });

  it('prints no UNHEALTHY text when the health breaker setting is off', () => {
    const off = { ...unhealthy, healthBreakerEnabled: false };
    expect(formatLimitColumn(off, NOW)).not.toContain('UNHEALTHY');
    expect(laneHealthBlock(off, NOW)).toBeUndefined();
  });

  it('adds nothing without evidence and keeps the lane state unchanged', () => {
    expect(formatLimitColumn(roomLane, NOW)).not.toContain('UNHEALTHY');
    expect(effectiveLaneState(unhealthy, NOW)).toBe('confirmed-room');
  });

  it('prints UNHEALTHY once the cooldown has passed as healthy again', () => {
    expect(formatLimitColumn(unhealthy, NOW + 20 * MIN)).not.toContain(
      'UNHEALTHY',
    );
  });

  it('warns in the spawn block for a forced spawn', () => {
    const block = formatSpawnLimitBlock(
      [unhealthy],
      { cli: 'codex' },
      false,
      NOW,
      { forced: true },
    );
    expect(block).toContain('> WARNING:');
    expect(block).toContain('is unhealthy (3 crashes)');
  });
});
