import 'reflect-metadata';
import {
  applicableLimits,
  classifyLaneState,
  FRESHNESS_MS,
  NEAR_LIMIT_PERCENT,
  type CliDetectionResult,
} from '@ptah-extension/shared';
import {
  LaneAvailabilitySnapshotStore,
  LIMITS_REFRESH_MS,
  REFRESH_TIME_LIMIT_MS,
  SNAPSHOT_MAX_AGE_MS,
  SNAPSHOT_REFRESH_MS,
} from './lane-availability-snapshot';
import type {
  AgentLimitsOptions,
  AgentLimitWithEvidence,
} from './agent-limit-evidence.types';

const START = Date.UTC(2026, 11, 24, 12);
const MIN = 60_000;

const CODEX: CliDetectionResult = {
  cli: 'codex',
  installed: true,
  messagingMode: 'steer',
};
const COPILOT: CliDetectionResult = { ...CODEX, cli: 'copilot' };

function limitOf(
  row: CliDetectionResult,
  percent: number,
  cooldownUntil?: number,
): AgentLimitWithEvidence {
  const owner = {
    key: `${row.cli}#account:a`,
    providerId: row.cli,
    identityKind: 'account' as const,
    label: 'Account',
  };
  const snapshot = {
    owner,
    status: 'available' as const,
    windowSetEstablished: true,
    windows: [
      {
        key: 'five_hour' as const,
        kind: 'five_hour' as const,
        label: '5-hour session',
        used: { kind: 'percent' as const, percent },
        usedSource: 'provider-api' as const,
        resetsAt: START + 180 * MIN,
        resetSource: 'provider-api' as const,
        observedAt: START - MIN,
      },
    ],
    ownerEvidence: [],
    ...(cooldownUntil !== undefined && {
      cooldown: { until: cooldownUntil, observedAt: START - MIN },
    }),
  };
  return {
    row,
    lookup: 'ok',
    owner,
    snapshot,
    state: classifyLaneState(applicableLimits(snapshot, null), {
      now: START,
      nearLimitPercent: NEAR_LIMIT_PERCENT,
      freshnessMs: FRESHNESS_MS,
    }),
  };
}

function unknownLimit(row: CliDetectionResult): AgentLimitWithEvidence {
  return {
    row,
    lookup: 'timeout',
    state: classifyLaneState(undefined, {
      now: START,
      nearLimitPercent: NEAR_LIMIT_PERCENT,
      freshnessMs: FRESHNESS_MS,
      lookupFailure: 'timed-out',
    }),
  };
}

function unhealthyLimit(row: CliDetectionResult): AgentLimitWithEvidence {
  return {
    ...limitOf(row, 10),
    localEvidence: {
      lane: {
        verdict: 'confirmed-room',
        basis: 'windows',
        usageLimitFailures: 0,
      },
      recentOutcomes: [1, 2, 3].map((minutesAgo) => ({
        runId: `r${minutesAgo}`,
        laneId: row.cli,
        model: 'm',
        verdict: 'failed' as const,
        failureClass: 'crash' as const,
        endedAt: START - minutesAgo * MIN,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        durationMs: 900_000,
        limitWindowKind: null,
        limitResetAt: null,
      })),
    },
  };
}

function setup(
  rows: readonly CliDetectionResult[],
  limits: readonly AgentLimitWithEvidence[] | undefined,
) {
  const list = jest.fn(async () => [...rows]);
  const readLimits = jest.fn<
    Promise<readonly AgentLimitWithEvidence[] | undefined>,
    [readonly CliDetectionResult[], AgentLimitsOptions?]
  >(async () => limits);
  const logger = { debug: jest.fn() };
  const store = new LaneAvailabilitySnapshotStore(
    { list, limits: readLimits },
    logger,
  );
  return { store, list, readLimits, logger };
}

const flush = () => jest.advanceTimersByTimeAsync(0);

describe('LaneAvailabilitySnapshotStore', () => {
  beforeEach(() => jest.useFakeTimers({ now: START }));
  afterEach(() => jest.useRealTimers());

  it.each<
    [
      string,
      CliDetectionResult[],
      AgentLimitWithEvidence[],
      'available' | 'none' | 'unknown',
    ]
  >([
    ['all lanes full', [CODEX], [limitOf(CODEX, 100)], 'none'],
    [
      'all lanes in a cooldown',
      [CODEX],
      [limitOf(CODEX, 10, START + MIN)],
      'none',
    ],
    ['all lanes unhealthy', [CODEX], [unhealthyLimit(CODEX)], 'none'],
    ['all lanes disabled', [{ ...CODEX, disabled: true }], [], 'none'],
    ['no lane installed', [{ ...CODEX, installed: false }], [], 'none'],
    ['an empty list', [], [], 'none'],
    ['one lane at 97%', [CODEX], [limitOf(CODEX, 97)], 'available'],
    ['a timed-out lookup', [CODEX], [unknownLimit(CODEX)], 'unknown'],
    [
      'a failed lookup',
      [CODEX],
      [{ ...unknownLimit(CODEX), lookup: 'failed' }],
      'unknown',
    ],
    [
      'a failed lookup beside a full lane',
      [CODEX, COPILOT],
      [unknownLimit(CODEX), limitOf(COPILOT, 100)],
      'unknown',
    ],
    [
      'a failed lookup beside a free lane',
      [CODEX, COPILOT],
      [unknownLimit(CODEX), limitOf(COPILOT, 10)],
      'available',
    ],
    [
      'a failed lookup of an unhealthy lane',
      [CODEX],
      [
        {
          ...unknownLimit(CODEX),
          localEvidence: unhealthyLimit(CODEX).localEvidence,
        },
      ],
      'none',
    ],
    [
      'a lane whose limits are never tracked',
      [CODEX],
      [{ ...unknownLimit(CODEX), lookup: 'no-owner' }],
      'available',
    ],
    [
      'one free lane beside a full one',
      [CODEX, COPILOT],
      [limitOf(CODEX, 100), limitOf(COPILOT, 10)],
      'available',
    ],
    [
      'the health breaker switched off',
      [CODEX],
      [{ ...unhealthyLimit(CODEX), healthBreakerEnabled: false }],
      'available',
    ],
  ])('%s', async (_name, rows, limits, status) => {
    const { store } = setup(rows, limits);
    expect(await store.whenFresh(2_000)).toEqual({ status, checkedAt: START });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('asks for local evidence in the background, for usable lanes only', async () => {
    const { store, readLimits } = setup(
      [CODEX, { ...COPILOT, disabled: true }],
      [limitOf(CODEX, 10)],
    );
    await store.whenFresh(2_000);
    expect(readLimits).toHaveBeenCalledWith(
      [CODEX],
      expect.objectContaining({ includeLocalEvidence: true, background: true }),
    );
  });

  it('reads as unknown after a rejected list, and logs the name only', async () => {
    const { store, list, logger } = setup([CODEX], []);
    list.mockRejectedValue(new TypeError('secret detail'));
    expect(await store.whenFresh(2_000)).toEqual({
      status: 'unknown',
      checkedAt: null,
    });
    expect(JSON.stringify(logger.debug.mock.calls)).toContain('TypeError');
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('secret');
  });

  it('reads as unknown when the limits are undefined', async () => {
    const { store } = setup([CODEX], undefined);
    expect((await store.whenFresh(2_000)).status).toBe('unknown');
  });

  it('caches missing limits as a fresh unknown until a later refresh', async () => {
    const goodLimits = [limitOf(CODEX, 10)];
    const { store, list, readLimits } = setup([CODEX], goodLimits);
    expect((await store.whenFresh(2_000)).status).toBe('available');

    jest.setSystemTime(START + 1_000);
    readLimits.mockResolvedValueOnce(undefined);
    store.refresh();
    await flush();
    expect(store.read()).toEqual({
      status: 'unknown',
      checkedAt: START + 1_000,
    });

    jest.setSystemTime(START + SNAPSHOT_REFRESH_MS);
    expect((await store.whenFresh(2_000)).status).toBe('unknown');
    expect(list).toHaveBeenCalledTimes(2);
    expect(readLimits).toHaveBeenCalledTimes(2);

    jest.setSystemTime(START + 2_000 + SNAPSHOT_REFRESH_MS);
    expect(store.read().status).toBe('unknown');
    await flush();
    expect(store.read().status).toBe('available');
    expect(readLimits).toHaveBeenCalledTimes(3);
  });

  it('answers a read at once and starts at most one refresh', async () => {
    const { store, list } = setup([CODEX], [limitOf(CODEX, 10)]);
    expect(store.read()).toEqual({ status: 'unknown', checkedAt: null });
    store.read();
    store.refresh();
    expect(list).toHaveBeenCalledTimes(1);
    await flush();
    expect(store.read().status).toBe('available');
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('keeps the last value during a refresh and after a failed one', async () => {
    const { store, list } = setup([CODEX], [limitOf(CODEX, 10)]);
    await store.whenFresh(2_000);
    let fail: (error: Error) => void = () => undefined;
    list.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject)),
    );
    jest.setSystemTime(START + SNAPSHOT_REFRESH_MS + 1);
    expect(store.read().status).toBe('available');
    expect(list).toHaveBeenCalledTimes(2);
    fail(new Error('closed'));
    await flush();
    expect(store.read()).toEqual({ status: 'available', checkedAt: START });
  });

  it('reads a value older than 15 minutes as unknown', async () => {
    const { store, list } = setup([CODEX], [limitOf(CODEX, 10)]);
    await store.whenFresh(2_000);
    list.mockReturnValue(new Promise(() => undefined));
    jest.setSystemTime(START + SNAPSHOT_MAX_AGE_MS);
    expect(store.read().status).toBe('available');
    jest.setSystemTime(START + SNAPSHOT_MAX_AGE_MS + 1);
    expect(store.read()).toEqual({ status: 'unknown', checkedAt: START });
  });

  it('does not wait for a value younger than 15 minutes', async () => {
    const { store, list } = setup([CODEX], [limitOf(CODEX, 10)]);
    await store.whenFresh(2_000);
    list.mockReturnValue(new Promise(() => undefined));
    jest.setSystemTime(START + 10 * MIN);
    expect((await store.whenFresh(2_000)).status).toBe('available');
  });

  it('gives the refreshed value for a value older than 15 minutes', async () => {
    const { store } = setup([CODEX], [limitOf(CODEX, 10)]);
    await store.whenFresh(2_000);
    const later = START + SNAPSHOT_MAX_AGE_MS + 1;
    jest.setSystemTime(later);
    expect(await store.whenFresh(2_000)).toEqual({
      status: 'available',
      checkedAt: later,
    });
  });

  it('stops waiting after maxWaitMs, and a hung refresh ends at its limit', async () => {
    const { store, list } = setup([CODEX], [limitOf(CODEX, 10)]);
    let finishLate: (rows: CliDetectionResult[]) => void = () => undefined;
    list.mockImplementationOnce(
      () => new Promise((resolve) => (finishLate = resolve)),
    );
    const settled = jest.fn();
    void store.whenFresh(2_000).then(settled);
    await jest.advanceTimersByTimeAsync(1_999);
    expect(settled).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith({
      status: 'unknown',
      checkedAt: null,
    });

    store.refresh();
    expect(list).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(REFRESH_TIME_LIMIT_MS);
    expect(jest.getTimerCount()).toBe(0);

    // The late answer of the refresh that was given up is not stored.
    finishLate([]);
    await flush();
    expect(store.read().status).toBe('unknown');
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
    expect(store.read().status).toBe('available');
  });

  it('reuses the limit readings between periodic refreshes', async () => {
    const { store, list, readLimits } = setup(
      [CODEX],
      [limitOf(CODEX, 10, START + 2 * MIN)],
    );
    expect((await store.whenFresh(2_000)).status).toBe('none');

    // The cooldown ended: the stored reading is evaluated at the new time.
    jest.setSystemTime(START + 3 * MIN);
    store.read();
    await flush();
    expect(store.read().status).toBe('available');
    expect(list).toHaveBeenCalledTimes(2);
    expect(readLimits).toHaveBeenCalledTimes(1);

    jest.setSystemTime(START + 3 * MIN + LIMITS_REFRESH_MS);
    store.read();
    await flush();
    expect(readLimits).toHaveBeenCalledTimes(2);
  });

  it('reads the limits again at the next refresh after a lookup timed out', async () => {
    const { store, readLimits } = setup([CODEX], [unknownLimit(CODEX)]);
    expect((await store.whenFresh(2_000)).status).toBe('unknown');
    readLimits.mockResolvedValue([limitOf(CODEX, 100)]);
    jest.setSystemTime(START + SNAPSHOT_REFRESH_MS + 1);
    store.read();
    await flush();
    expect(store.read().status).toBe('none');
  });

  it('reads the limits again after an event, a failed read or a lane change', async () => {
    const { store, list, readLimits } = setup([CODEX], [limitOf(CODEX, 10)]);
    await store.whenFresh(2_000);
    readLimits.mockRejectedValueOnce(new Error('closed'));
    store.refresh();
    await flush();
    expect(readLimits).toHaveBeenCalledTimes(2);

    jest.setSystemTime(START + 2 * MIN);
    store.read();
    await flush();
    expect(readLimits).toHaveBeenCalledTimes(3);

    list.mockResolvedValue([CODEX, COPILOT]);
    jest.setSystemTime(START + 4 * MIN);
    store.read();
    await flush();
    expect(readLimits).toHaveBeenCalledTimes(4);
  });
});
