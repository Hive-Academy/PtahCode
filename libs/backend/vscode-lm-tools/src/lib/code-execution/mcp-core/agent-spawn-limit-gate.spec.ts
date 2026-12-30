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
} from '@ptah-extension/shared';
import {
  effectiveLaneState,
  formatAlternatives,
  formatLimitColumn,
  formatSpawnLimitBlock,
  laneBlock,
  type AgentLimit,
} from './agent-limit.formatter';
import {
  appendPendingSpawnLimits,
  evaluateSpawnLimitGate,
  formatAttemptedLimitSuffix,
  formatPendingSpawnLimitBlock,
  formatSpawnRefusal,
  rowsWithSpawnModel,
  SPAWN_GATE_WAIT_MS,
  spawnGateVerdict,
  type SpawnGateVerdict,
} from './agent-spawn-limit-gate';
import { LIMIT_LOOKUP_PENDING } from './bounded-limit-lookup';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** 2026-10-03 12:00 UTC. */
const NOW = Date.UTC(2026, 9, 3, 12, 0);

function window(
  percent: number,
  overrides: Partial<PlanLimitWindow> = {},
): PlanLimitWindow {
  return {
    key: 'five_hour',
    kind: 'five_hour',
    label: '5-hour session',
    used: { kind: 'percent', percent },
    usedSource: 'provider-api',
    resetsAt: NOW + 2 * HOUR,
    resetSource: 'provider-api',
    lastResetAt: NOW - 3 * HOUR,
    observedAt: NOW - MIN,
    ...overrides,
  };
}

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

function cliRow(
  cli: CliDetectionResult['cli'],
  overrides: Partial<CliDetectionResult> = {},
): CliDetectionResult {
  return { cli, installed: true, messagingMode: 'steer', ...overrides };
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
  options: {
    lookup?: AgentLimit['lookup'];
    lookupFailure?: LaneLookupFailure;
  } = {},
): AgentLimit {
  const state = classifyLaneState(owner && applicableLimits(owner, null), {
    now: NOW,
    nearLimitPercent: NEAR_LIMIT_PERCENT,
    freshnessMs: FRESHNESS_MS,
    lookupFailure: options.lookupFailure,
  });
  const lookup = options.lookup ?? 'ok';
  return owner
    ? { row, lookup, owner: owner.owner, snapshot: owner, state }
    : { row, lookup, state };
}

const EXHAUSTED = lane(
  cliRow('codex'),
  snapshot({
    windows: [
      window(100, {
        exhaustion: { observedAt: NOW - 5 * MIN, source: 'error-derived' },
      }),
    ],
  }),
);
const OWNER_HIT: OwnerLimitEvidence = {
  observedAt: NOW - 10 * MIN,
  source: 'error-derived',
};
const OWNER_LEVEL = lane(
  cliRow('opencode'),
  snapshot({ status: 'no-usage-source', ownerEvidence: [OWNER_HIT] }),
);
const COOLING = lane(
  cliRow('codex'),
  snapshot({
    windows: [window(40)],
    cooldown: { until: NOW + 15 * MIN, observedAt: NOW - MIN },
  }),
);
const FULL = lane(
  cliRow('antigravity'),
  snapshot({ windows: [window(100, { usedSource: 'provider-unofficial' })] }),
);
const ROOM = lane(cliRow('copilot'), snapshot({ windows: [window(20)] }));

function blocked(
  verdict: SpawnGateVerdict,
): Extract<SpawnGateVerdict, { kind: 'blocked' }> {
  if (verdict.kind !== 'blocked') {
    throw new Error(`expected a blocked verdict, got ${verdict.kind}`);
  }
  return verdict;
}

describe('laneBlock', () => {
  it('blocks an exhausted window and carries its reset', () => {
    expect(laneBlock(EXHAUSTED, NOW)).toEqual({
      kind: 'window',
      resetsAt: NOW + 2 * HOUR,
      detail: '5-hour session limit reached',
    });
  });

  it('blocks owner-level evidence without a reset as reset unknown', () => {
    expect(laneBlock(OWNER_LEVEL, NOW)).toEqual({
      kind: 'owner',
      resetsAt: undefined,
      detail: 'usage limit hit, window unknown',
    });
  });

  it('blocks an active cooldown until the cooldown ends', () => {
    expect(laneBlock(COOLING, NOW)).toEqual({
      kind: 'cooldown',
      resetsAt: NOW + 15 * MIN,
      detail: 'cooldown active',
    });
  });

  it('does not block on an expired cooldown', () => {
    const expired = lane(
      cliRow('codex'),
      snapshot({
        windows: [window(40)],
        cooldown: { until: NOW - MIN, observedAt: NOW - 2 * MIN },
      }),
    );
    expect(laneBlock(expired, NOW)).toBeUndefined();
  });

  it('does not block a malformed row without a snapshot', () => {
    const malformed: AgentLimit = {
      row: EXHAUSTED.row,
      lookup: EXHAUSTED.lookup,
      state: EXHAUSTED.state,
    };
    expect(laneBlock(malformed, NOW)).toBeUndefined();
  });

  it('blocks a fresh 100 % window the engine files as at limit', () => {
    expect(FULL.state.state).toBe('at-limit');
    expect(laneBlock(FULL, NOW)).toEqual({
      kind: 'window',
      resetsAt: NOW + 2 * HOUR,
      detail: '5-hour session limit reached',
    });
  });

  it('does not block a 99 % window', () => {
    const almost = lane(
      cliRow('antigravity'),
      snapshot({ windows: [window(99)] }),
    );
    expect(laneBlock(almost, NOW)).toBeUndefined();
    expect(effectiveLaneState(almost, NOW)).toBe('near-limit');
  });

  it('does not block a 100 % window whose reset has passed', () => {
    const passed = lane(
      cliRow('antigravity'),
      snapshot({ windows: [window(100, { resetsAt: NOW - MIN })] }),
    );
    expect(laneBlock(passed, NOW)).toBeUndefined();
  });

  it('reads every blocked lane as at limit', () => {
    for (const limit of [EXHAUSTED, OWNER_LEVEL, COOLING, FULL]) {
      expect(effectiveLaneState(limit, NOW)).toBe('at-limit');
    }
    expect(effectiveLaneState(ROOM, NOW)).toBe('confirmed-room');
  });
});

describe('spawnGateVerdict', () => {
  const LIMITS = [EXHAUSTED, ROOM, FULL];

  it('blocks the named at-limit lane', () => {
    const verdict = blocked(spawnGateVerdict(LIMITS, { cli: 'codex' }, NOW));
    expect(verdict.limit).toBe(EXHAUSTED);
    expect(verdict.block.kind).toBe('window');
  });

  it('clears a lane with room', () => {
    expect(spawnGateVerdict(LIMITS, { cli: 'copilot' }, NOW)).toEqual({
      kind: 'clear',
    });
  });

  it('clears an auto-detected spawn', () => {
    expect(spawnGateVerdict(LIMITS, undefined, NOW)).toEqual({
      kind: 'clear',
    });
  });

  it('clears a lane with no row, so the spawn error stays the answer', () => {
    expect(spawnGateVerdict(LIMITS, { cli: 'cursor' }, NOW)).toEqual({
      kind: 'clear',
    });
  });

  it('clears an uninstalled or disabled lane', () => {
    const uninstalled = {
      ...EXHAUSTED,
      row: cliRow('codex', { installed: false }),
    };
    const disabled = { ...EXHAUSTED, row: cliRow('codex', { disabled: true }) };
    expect(spawnGateVerdict([uninstalled], { cli: 'codex' }, NOW).kind).toBe(
      'clear',
    );
    expect(spawnGateVerdict([disabled], { cli: 'codex' }, NOW).kind).toBe(
      'clear',
    );
  });

  it('resolves ptahCliId over cli', () => {
    const glm = lane(
      ptahCliRow('glm-1', 'Glm'),
      snapshot({ ownerEvidence: [OWNER_HIT] }),
    );
    const verdict = spawnGateVerdict(
      [EXHAUSTED, glm],
      { cli: 'ptah-cli', ptahCliId: 'glm-1' },
      NOW,
    );
    expect(blocked(verdict).limit).toBe(glm);
  });

  it('answers unknown with its cause when nothing blocks', () => {
    const untracked = lane(cliRow('cursor'), undefined, { lookup: 'no-owner' });
    expect(spawnGateVerdict([untracked], { cli: 'cursor' }, NOW)).toEqual({
      kind: 'unknown',
      reason: 'limits not tracked',
    });
    const timedOut = lane(cliRow('codex'), undefined, {
      lookup: 'timeout',
      lookupFailure: 'timed-out',
    });
    expect(spawnGateVerdict([timedOut], { cli: 'codex' }, NOW)).toEqual({
      kind: 'unknown',
      reason: 'limit lookup timed out',
    });
  });

  it('treats a pending or failed lookup as unknown, never blocked', () => {
    expect(SPAWN_GATE_WAIT_MS).toBe(1_000);
    const pending = spawnGateVerdict(
      LIMIT_LOOKUP_PENDING,
      { cli: 'codex' },
      NOW,
    );
    expect(pending.kind).not.toBe('blocked');
    expect(pending).toEqual({
      kind: 'unknown',
      reason: 'limit lookup pending',
    });

    const failed = spawnGateVerdict(undefined, { cli: 'codex' }, NOW);
    expect(failed.kind).not.toBe('blocked');
    expect(failed).toEqual({
      kind: 'unknown',
      reason: 'limit lookup failed',
    });

    expect(spawnGateVerdict(LIMIT_LOOKUP_PENDING, undefined, NOW)).toEqual({
      kind: 'clear',
    });
  });
});

describe('pending spawn limit formatting', () => {
  it('formats pending limit state and one-line pending alternatives', () => {
    const block = formatPendingSpawnLimitBlock(false);
    expect(block).toContain('**Limit state:** unknown (limit lookup pending)');
    expect(block).toContain(
      '> Note: limit state unknown (limit lookup pending); spawned without a limit check.',
    );
    const alternativesLines = block
      .split('\n')
      .filter((line) => line.includes('Alternatives'));
    expect(alternativesLines).toEqual([
      '**Alternatives by limit state:** pending (limit lookup in progress).',
    ]);
  });

  it('formats attempted suffix and appends pending block only when pending', () => {
    expect(appendPendingSpawnLimits('## Agent Spawned', undefined)).toBe(
      '## Agent Spawned',
    );
    expect(
      appendPendingSpawnLimits('## Agent Spawned', LIMIT_LOOKUP_PENDING),
    ).toContain('**Limit state:** unknown (limit lookup pending)');
    expect(
      formatAttemptedLimitSuffix(LIMIT_LOOKUP_PENDING, { cli: 'codex' }),
    ).toContain('attempted without a limit check.');
    expect(formatAttemptedLimitSuffix(undefined, { cli: 'codex' })).toBe('');
  });
});

describe('formatSpawnRefusal', () => {
  it('names the lane, the reset and the alternatives', () => {
    const limits = [EXHAUSTED, ROOM];
    const verdict = blocked(spawnGateVerdict(limits, { cli: 'codex' }, NOW));
    expect(formatSpawnRefusal(limits, verdict, NOW)).toBe(
      'agent_spawn refused: codex is at its plan limit (5-hour session limit reached). ' +
        'Free again 2026-10-03 14:00 UTC (in 2h 0m). Nothing was spawned. ' +
        'Pass "force": true to spawn anyway, or pick a lane with room below.\n\n' +
        formatAlternatives(limits, { targetRowKey: 'codex:', now: NOW }),
    );
  });

  it('says the reset time is unknown when a hit has none', () => {
    const verdict = blocked(
      spawnGateVerdict([OWNER_LEVEL], { cli: 'opencode' }, NOW),
    );
    expect(formatSpawnRefusal([OWNER_LEVEL], verdict, NOW)).toContain(
      '(usage limit hit, window unknown). Reset time unknown. Nothing was spawned.',
    );
  });
});

describe('limit column for gate-only blocks', () => {
  it('shows an active cooldown as at limit with its retry time', () => {
    expect(formatLimitColumn(COOLING, NOW)).toBe(
      'AT LIMIT (cooldown, retry after 2026-10-03 12:15 UTC)',
    );
  });

  it('shows a fresh 100 % window as at limit with its reset', () => {
    expect(formatLimitColumn(FULL, NOW)).toBe(
      'AT LIMIT (5-hour session, resets 2026-10-03 14:00 UTC)',
    );
  });

  it('groups gate-blocked lanes under At limit', () => {
    const text = formatAlternatives([COOLING, FULL, ROOM], { now: NOW });
    const atLimit = text.slice(text.indexOf('**At limit:**'));
    expect(atLimit).toContain('- codex:');
    expect(atLimit).toContain('- antigravity:');
    expect(atLimit).not.toContain('- copilot:');
  });
});

describe('rowsWithSpawnModel', () => {
  it('sets the model on the target row only', () => {
    const rows = [cliRow('opencode'), cliRow('codex')];
    expect(
      rowsWithSpawnModel(rows, { cli: 'opencode' }, 'opencode-go/model'),
    ).toEqual([{ ...rows[0], model: 'opencode-go/model' }, rows[1]]);
  });

  it('preserves explicit account selection without a model', () => {
    const rows = [cliRow('claude'), cliRow('codex')];
    const accountSelection = { kind: 'named', profileId: 'profile-a' } as const;
    expect(
      rowsWithSpawnModel(rows, { cli: 'claude', accountSelection }, undefined),
    ).toEqual([{ ...rows[0], accountSelection }, rows[1]]);
  });

  it('forwards resume binding and owner onto the matching row only', () => {
    const rows = [cliRow('claude'), cliRow('codex')];
    const quotaOwner = {
      providerId: 'anthropic',
      identityKind: 'account' as const,
      key: 'anthropic#account:named',
      label: 'Named',
    };
    const accountBinding = { runId: 'run-1' };
    expect(
      rowsWithSpawnModel(
        rows,
        {
          cli: 'claude',
          resumeState: 'known',
          quotaOwner,
          accountBinding,
          accountBindingId: 'run-1',
        },
        undefined,
      ),
    ).toEqual([
      {
        ...rows[0],
        resumeState: 'known',
        quotaOwner,
        accountBinding,
        accountBindingId: 'run-1',
      },
      rows[1],
    ]);
  });

  it('returns the rows unchanged without a model', () => {
    const rows = [cliRow('opencode')];
    expect(rowsWithSpawnModel(rows, { cli: 'opencode' }, undefined)).toBe(rows);
  });
});

it('offers a confirmed same-owner sibling pool first and clears an explicit retry (I6)', async () => {
  const owner = {
    key: 'ag',
    providerId: 'antigravity',
    identityKind: 'account',
    label: 'Account',
  } as const;
  const limit = lane(
    cliRow('antigravity'),
    snapshot({
      owner,
      windows: [
        window(100, { modelScope: 'antigravity/claude-gpt' }),
        window(0, { modelScope: 'antigravity/gemini' }),
      ],
    }),
  );
  const target = { cli: 'antigravity' } as const;
  const model = 'claude-opus-4';
  const alternative = {
    laneId: 'antigravity',
    model: 'gemini-3-pro',
    effort: 'high',
    total: 70,
  };
  const verdict = spawnGateVerdict([limit], target, NOW, model);
  expect(verdict.kind).toBe('blocked');
  if (verdict.kind !== 'blocked')
    throw new Error('Expected a blocked Claude pool');
  const text = formatSpawnRefusal([limit], verdict, NOW, {
    model,
    alternative,
  });
  expect(text).toMatch(
    /Retry this lane with "model": "gemini-3-pro"\.[\s\S]*Alternatives/,
  );
  expect(spawnGateVerdict([limit], target, NOW, alternative.model).kind).toBe(
    'clear',
  );
  expect(
    formatSpawnRefusal([limit], verdict, NOW, {
      model,
      alternative: { ...alternative, model: 'claude-sonnet-4' },
    }),
  ).not.toContain('Retry this lane');
  expect(formatSpawnRefusal([limit], verdict, NOW, { model })).not.toContain(
    'Retry this lane',
  );
  const now = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  try {
    const lookup = jest.fn().mockResolvedValue([limit]);
    const forced = await evaluateSpawnLimitGate(target, true, lookup, {
      model,
      alternative,
    });
    expect(forced).toMatchObject({ forced: true });
    expect(forced.refusal).toBeUndefined();
    const unforced = await evaluateSpawnLimitGate(target, false, lookup, {
      model,
      alternative,
    });
    expect(unforced.refusal?.text).toContain(
      'Retry this lane with "model": "gemini-3-pro"',
    );
  } finally {
    now.mockRestore();
  }
});

describe('unhealthy lane (issue #1734 item 3)', () => {
  const failure = (minutesAgo: number) => ({
    runId: `r${minutesAgo}`,
    laneId: 'copilot',
    model: 'm',
    verdict: 'no-deliverable' as const,
    failureClass: null,
    endedAt: NOW - minutesAgo * MIN,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    durationMs: 15_000,
    limitWindowKind: null,
    limitResetAt: null,
  });
  const withOutcomes = (
    outcomes: Array<
      Omit<ReturnType<typeof failure>, 'verdict'> & {
        verdict: 'delivered' | 'no-deliverable';
      }
    >,
  ): AgentLimit => ({
    ...ROOM,
    localEvidence: {
      lane: {
        verdict: 'confirmed-room',
        basis: 'windows',
        usageLimitFailures: 0,
      },
      recentOutcomes: outcomes,
    },
  });
  const target = { cli: 'copilot' } as const;

  it('blocks a lane with three fast failures, with the health reason', () => {
    const verdict = blocked(
      spawnGateVerdict(
        [withOutcomes([failure(1), failure(2), failure(3)])],
        target,
        NOW,
      ),
    );
    expect(verdict.block.kind).toBe('health');
    expect(verdict.block.detail).toBe('3 fast failures');
    const text = formatSpawnRefusal([verdict.limit], verdict, NOW);
    expect(text).toContain('is unhealthy (3 fast failures)');
    expect(text).toContain('"force": true');
    expect(text).not.toContain('plan limit');
  });

  it('treats an unhealthy lane as clear when the health breaker setting is off', () => {
    const off = {
      ...withOutcomes([failure(1), failure(2), failure(3)]),
      healthBreakerEnabled: false,
    };
    expect(spawnGateVerdict([off], target, NOW).kind).toBe('clear');
    expect(formatAlternatives([off], { now: NOW })).not.toContain('UNHEALTHY');
  });

  it('keeps the lane clear with two failures, after a delivery, or without evidence', () => {
    expect(
      spawnGateVerdict([withOutcomes([failure(1), failure(2)])], target, NOW)
        .kind,
    ).toBe('clear');
    const delivered = { ...failure(1), verdict: 'delivered' as const };
    expect(
      spawnGateVerdict(
        [withOutcomes([delivered, failure(2), failure(3), failure(4)])],
        target,
        NOW,
      ).kind,
    ).toBe('clear');
    expect(spawnGateVerdict([ROOM], target, NOW).kind).toBe('clear');
  });

  it('lets force spawn an unhealthy lane (existing override)', async () => {
    const limit = withOutcomes([failure(1), failure(2), failure(3)]);
    const clock = jest.spyOn(Date, 'now').mockReturnValue(NOW);
    try {
      const forced = await evaluateSpawnLimitGate(target, true, async () => [
        limit,
      ]);
      expect(forced.refusal).toBeUndefined();
      expect(forced.forced).toBe(true);
      const refused = await evaluateSpawnLimitGate(target, false, async () => [
        limit,
      ]);
      expect(refused.refusal?.verdict.block.kind).toBe('health');
    } finally {
      clock.mockRestore();
    }
  });
});

describe('pooled lane evidence and unhealthy alternatives (issue #1734 fix round FA)', () => {
  const POOL_OWNER = {
    key: 'antigravity#account:fingerprint',
    providerId: 'antigravity',
    identityKind: 'account' as const,
    label: 'Account',
  };
  const poolWindow = (group: string): PlanLimitWindow =>
    ({ ...window(20), group }) as PlanLimitWindow;
  const pooled = (): AgentLimit => {
    const base = lane(
      cliRow('antigravity'),
      snapshot({
        owner: POOL_OWNER,
        windows: [
          poolWindow('Claude and GPT models'),
          poolWindow('Gemini Models'),
        ],
      }),
    );
    return {
      ...base,
      localEvidence: {
        lane: {
          verdict: 'at-limit',
          basis: 'recent-failure',
          usageLimitFailures: 1,
          resetsAt: NOW + HOUR,
        },
        pools: {
          'antigravity/claude-gpt': {
            verdict: 'at-limit',
            basis: 'recent-failure',
            usageLimitFailures: 1,
            resetsAt: NOW + HOUR,
          },
          'antigravity/gemini': {
            verdict: 'confirmed-room',
            basis: 'windows',
            usageLimitFailures: 0,
          },
        },
        recentOutcomes: [],
      },
    };
  };
  const target = { cli: 'antigravity' } as const;

  it('F1: a failure in the claude-gpt pool does not block a gemini-model spawn', () => {
    expect(
      spawnGateVerdict([pooled()], target, NOW, 'gemini-2.5-pro').kind,
    ).toBe('clear');
  });

  it('F1: the same failure still blocks a spawn on the failed pool', () => {
    const verdict = spawnGateVerdict(
      [pooled()],
      target,
      NOW,
      'claude-sonnet-4-5',
    );
    expect(verdict.kind).toBe('blocked');
  });

  const crashes = Array.from({ length: 3 }, (_, i) => ({
    runId: `r${i}`,
    laneId: 'copilot',
    model: 'm',
    verdict: 'no-deliverable' as const,
    failureClass: null,
    endedAt: NOW - (i + 1) * MIN,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    durationMs: 15_000,
    limitWindowKind: null,
    limitResetAt: null,
  }));
  const unhealthyRoom: AgentLimit = {
    ...ROOM,
    localEvidence: {
      lane: {
        verdict: 'confirmed-room',
        basis: 'windows',
        usageLimitFailures: 0,
      },
      recentOutcomes: crashes,
    },
  };

  it('F6: an unhealthy lane with room is not listed under Confirmed room and is labelled', () => {
    const text = formatAlternatives([EXHAUSTED, unhealthyRoom], {
      targetRowKey: 'codex',
      now: NOW,
    });
    expect(text).toContain('**Confirmed room:** none');
    expect(text).toContain('UNHEALTHY (3 fast failures)');
  });

  it('F6: no sibling-pool retry hint for an unhealthy refusal', () => {
    const base = pooled();
    const evidence = base.localEvidence;
    if (!evidence || 'unavailable' in evidence)
      throw new Error('fixture has evidence');
    const limit: AgentLimit = {
      ...base,
      localEvidence: { ...evidence, recentOutcomes: crashes },
    };
    const verdict = blocked(
      spawnGateVerdict([limit], target, NOW, 'claude-sonnet-4-5'),
    );
    // The lane-wide check is health or the pool block; force health only.
    const health = {
      ...verdict,
      block: { kind: 'health' as const, detail: '3 fast failures' },
    };
    const text = formatSpawnRefusal([limit], health, NOW, {
      model: 'claude-sonnet-4-5',
      alternative: { laneId: 'antigravity', model: 'gemini-2.5-pro' } as never,
    });
    expect(text).not.toContain('Retry this lane with');
  });

  it('R2 N3: a pool-tagged gate state falls back to the lane verdict when evidence has no pools', () => {
    const base = pooled();
    const evidence = base.localEvidence;
    if (!evidence || 'unavailable' in evidence)
      throw new Error('fixture has evidence');
    const { pools: _pools, ...withoutPools } = evidence;
    const limit: AgentLimit = { ...base, localEvidence: withoutPools };
    expect(spawnGateVerdict([limit], target, NOW, 'gemini-2.5-pro').kind).toBe(
      'blocked',
    );
  });

  it('R2 N5: no sibling retry hint when a limit-blocked lane is also unhealthy', () => {
    const base = pooled();
    const evidence = base.localEvidence;
    if (!evidence || 'unavailable' in evidence)
      throw new Error('fixture has evidence');
    const limit: AgentLimit = {
      ...base,
      localEvidence: { ...evidence, recentOutcomes: crashes },
    };
    const verdict = blocked(
      spawnGateVerdict([limit], target, NOW, 'claude-sonnet-4-5'),
    );
    expect(verdict.block.kind).not.toBe('health');
    const alternative = {
      laneId: 'antigravity',
      model: 'gemini-2.5-pro',
    } as never;
    const text = formatSpawnRefusal([limit], verdict, NOW, {
      model: 'claude-sonnet-4-5',
      alternative,
    });
    expect(text).not.toContain('Retry this lane with');
    const healthy = formatSpawnRefusal(
      [pooled()],
      blocked(spawnGateVerdict([pooled()], target, NOW, 'claude-sonnet-4-5')),
      NOW,
      {
        model: 'claude-sonnet-4-5',
        alternative,
      },
    );
    expect(healthy).toContain('Retry this lane with');
  });

  it('F6: a forced spawn of an unhealthy near-limit lane still warns about health', () => {
    const near: AgentLimit = {
      ...unhealthyRoom,
      state: { ...unhealthyRoom.state, state: 'near-limit' },
    };
    const text = formatSpawnLimitBlock([near], { cli: 'copilot' }, false, NOW, {
      forced: true,
    });
    expect(text).toContain('is unhealthy (3 fast failures)');
  });
});
