import { deriveLaneHealth, type LaneHealthOutcome } from './lane-health';

const NOW = 1_000_000_000_000;
const MIN = 60_000;

function o(
  agoMin: number,
  verdict: LaneHealthOutcome['verdict'],
  failureClass: LaneHealthOutcome['failureClass'] = null,
  durationMs?: number | null,
): LaneHealthOutcome {
  return {
    verdict,
    failureClass,
    endedAt: NOW - agoMin * MIN,
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

describe('deriveLaneHealth', () => {
  it('is healthy with no outcomes', () => {
    expect(deriveLaneHealth({ outcomes: [], now: NOW })).toEqual({
      state: 'healthy',
      failures: 0,
    });
  });
  it('trips after three consecutive crashes', () => {
    const h = deriveLaneHealth({
      outcomes: [
        o(1, 'failed', 'crash'),
        o(2, 'failed', 'crash'),
        o(3, 'failed', 'crash'),
      ],
      now: NOW,
    });
    expect(h.state).toBe('unhealthy');
    expect(h.cause).toBe('crash');
    expect(h.failures).toBe(3);
    expect(h.since).toBe(NOW - 3 * MIN);
    expect(h.until).toBe(NOW - MIN + 15 * MIN);
  });
  it('stays healthy under the threshold', () => {
    const h = deriveLaneHealth({
      outcomes: [o(1, 'failed', 'auth'), o(2, 'failed', 'auth')],
      now: NOW,
    });
    expect(h.state).toBe('healthy');
    expect(h.failures).toBe(2);
  });
  it('counts failed and no-deliverable infrastructure outcomes toward the configured threshold', () => {
    const outcomes = [
      o(1, 'failed', 'infrastructure'),
      o(2, 'failed', 'usage-limit', 5_000),
      o(3, 'no-deliverable', 'infrastructure'),
    ];
    const input = { outcomes, now: NOW };

    expect(deriveLaneHealth(input)).toEqual({ state: 'healthy', failures: 2 });
    expect(
      deriveLaneHealth({ ...input, policy: { failThreshold: 2 } }),
    ).toEqual({
      state: 'unhealthy',
      cause: 'crash',
      failures: 2,
      since: NOW - 3 * MIN,
      until: NOW - MIN + 15 * MIN,
    });
  });
  it.each(['crash', 'infrastructure'] as const)(
    'a newer success ends a %s streak',
    (failureClass) => {
      const h = deriveLaneHealth({
        outcomes: [
          o(1, 'delivered'),
          o(2, 'failed', failureClass),
          o(3, 'failed', failureClass),
          o(4, 'failed', failureClass),
        ],
        now: NOW,
      });
      expect(h.state).toBe('healthy');
      expect(h.failures).toBe(0);
    },
  );
  it('ignores user-stop, usage-limit, timeout and bad-output without breaking the streak', () => {
    const h = deriveLaneHealth({
      outcomes: [
        o(1, 'failed', 'crash'),
        o(2, 'failed', 'user-stop', 5000),
        o(3, 'failed', 'usage-limit', 5000),
        o(4, 'failed', 'timeout', 5000),
        o(5, 'failed', 'bad-output', 5000),
        o(6, 'failed', 'crash'),
        o(7, 'failed', 'auth'),
      ],
      now: NOW,
    });
    expect(h.state).toBe('unhealthy');
    expect(h.failures).toBe(3);
  });
  it('counts fast failures with a known short duration', () => {
    const h = deriveLaneHealth({
      outcomes: [
        o(1, 'no-deliverable', null, 15_000),
        o(2, 'failed', null, 60_000),
        o(3, 'failed', null, 19_000),
      ],
      now: NOW,
    });
    expect(h.state).toBe('unhealthy');
    expect(h.cause).toBe('fast-failure');
  });
  it('does not count a slow failure or a null or missing duration', () => {
    const h = deriveLaneHealth({
      outcomes: [
        o(1, 'failed', null, null),
        o(2, 'failed', null),
        o(3, 'failed', null, 60_001),
      ],
      now: NOW,
    });
    expect(h).toEqual({ state: 'healthy', failures: 0 });
  });
  it.each(['crash', 'infrastructure'] as const)(
    'becomes healthy after the %s cooldown',
    (failureClass) => {
      const outcomes = [
        o(20, 'failed', failureClass),
        o(21, 'failed', failureClass),
        o(22, 'failed', failureClass),
      ];
      const h = deriveLaneHealth({ outcomes, now: NOW });
      expect(h).toEqual({ state: 'healthy', failures: 3 });
    },
  );
  it('re-trips with one new failure after the cooldown (half-open)', () => {
    const outcomes = [
      o(0.5, 'failed', 'crash'),
      o(20, 'failed', 'crash'),
      o(21, 'failed', 'crash'),
    ];
    expect(deriveLaneHealth({ outcomes, now: NOW }).state).toBe('unhealthy');
  });
  it('ignores outcomes outside the lookback', () => {
    const h = deriveLaneHealth({
      outcomes: [
        o(61, 'failed', 'crash'),
        o(62, 'failed', 'crash'),
        o(63, 'failed', 'crash'),
      ],
      now: NOW,
    });
    expect(h).toEqual({ state: 'healthy', failures: 0 });
  });
  it('accepts unsorted input and a policy override', () => {
    const h = deriveLaneHealth({
      outcomes: [o(3, 'failed', 'crash'), o(1, 'failed', 'crash')],
      now: NOW,
      policy: { failThreshold: 2 },
    });
    expect(h.state).toBe('unhealthy');
  });
});
