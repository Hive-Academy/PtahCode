/**
 * deriveLaneLimitVerdict / worstLaneLimitVerdict (TASK_2026_2405, U4, U5,
 * T11, T12): the one place where local evidence changes a lane verdict.
 */
import {
  currentLaneLimitVerdict,
  deriveLaneLimitVerdict,
  RECENT_FAILURE_BLOCK_MS,
  RECENT_FAILURE_RETRY_MS,
  worstLaneLimitVerdict,
  type LaneLimitEvidenceInput,
  type LaneLimitVerdict,
  type LaneStopSignal,
} from './lane-limit-evidence';
import type { LaneLimitState } from './plan-limits';

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

type Outcome = LaneLimitEvidenceInput['outcomes'][number];

const usageLimitOutcome = (endedAt: number, model = 'm'): Outcome => ({
  verdict: 'failed',
  failureClass: 'usage-limit',
  endedAt,
  model,
});
const success = (endedAt: number): Outcome => ({
  verdict: 'delivered',
  failureClass: null,
  endedAt,
  model: 'm',
});
const usageLimitStop = (at: number, stopResetAt?: number): LaneStopSignal => ({
  stopReason: 'usage-limit',
  at,
  ...(stopResetAt !== undefined && { stopResetAt }),
});

function derive(
  partial: Partial<LaneLimitEvidenceInput> = {},
): LaneLimitVerdict {
  return deriveLaneLimitVerdict({
    engine: { state: 'unknown', basis: 'none' },
    outcomes: [],
    stops: [],
    now: NOW,
    windowMs: DAY,
    ...partial,
  });
}

describe('deriveLaneLimitVerdict', () => {
  it('keeps a known engine state and basis; evidence only fills the counts', () => {
    const verdict = derive({
      engine: { state: 'near-limit', basis: 'windows', resetsAt: NOW + HOUR },
      outcomes: [usageLimitOutcome(NOW - 10 * MIN)],
    });
    expect(verdict).toEqual({
      verdict: 'near-limit',
      basis: 'windows',
      resetsAt: NOW + HOUR,
      usageLimitFailures: 1,
      lastUsageLimitAt: NOW - 10 * MIN,
    });
  });

  it('keeps confirmed room from the engine even with a fresh failure (T3)', () => {
    const verdict = derive({
      engine: { state: 'confirmed-room', basis: 'windows' },
      outcomes: [usageLimitOutcome(NOW - MIN)],
    });
    expect(verdict.verdict).toBe('confirmed-room');
    expect(verdict.basis).toBe('windows');
    expect(verdict.provenance).toBeUndefined();
  });

  it('U5: a 10-minute-old usage-limit failure with no source is at-limit with an estimated reset', () => {
    const verdict = derive({ outcomes: [usageLimitOutcome(NOW - 10 * MIN)] });
    expect(verdict).toEqual({
      verdict: 'at-limit',
      basis: 'recent-failure',
      provenance: 'error-derived',
      resetsAt: NOW - 10 * MIN + RECENT_FAILURE_RETRY_MS,
      resetEstimated: true,
      usageLimitFailures: 1,
      lastUsageLimitAt: NOW - 10 * MIN,
    });
  });

  it('an estimated reset is never before now', () => {
    const verdict = derive({ outcomes: [usageLimitOutcome(NOW - 50 * MIN)] });
    expect(verdict.verdict).toBe('at-limit');
    expect(verdict.resetsAt).toBe(NOW);
    expect(verdict.resetEstimated).toBe(true);
  });

  it('a failure with no known reset stops blocking after RECENT_FAILURE_BLOCK_MS (PR #1680 review)', () => {
    // A transient 429 is filed as usage-limit too; it must not block all day.
    expect(RECENT_FAILURE_BLOCK_MS).toBe(HOUR);
    const verdict = derive({
      outcomes: [usageLimitOutcome(NOW - RECENT_FAILURE_BLOCK_MS - MIN)],
      stops: [usageLimitStop(NOW - RECENT_FAILURE_BLOCK_MS - MIN)],
    });
    expect(verdict).toMatchObject({
      verdict: 'unknown',
      basis: 'none',
      expired: 'block-elapsed',
      usageLimitFailures: 1,
    });
  });

  it('a success after the failure leaves unknown with expired success-since', () => {
    const verdict = derive({
      outcomes: [usageLimitOutcome(NOW - 10 * MIN), success(NOW - 2 * MIN)],
    });
    expect(verdict).toEqual({
      verdict: 'unknown',
      basis: 'none',
      usageLimitFailures: 1,
      lastUsageLimitAt: NOW - 10 * MIN,
      lastSuccessAt: NOW - 2 * MIN,
      expired: 'success-since',
    });
  });

  it('an unverified outcome counts as a success too', () => {
    const verdict = derive({
      outcomes: [
        usageLimitOutcome(NOW - 10 * MIN),
        { verdict: 'unverified', failureClass: null, endedAt: NOW - MIN, model: 'm' },
      ],
    });
    expect(verdict.verdict).toBe('unknown');
    expect(verdict.expired).toBe('success-since');
  });

  it('a passed stopResetAt leaves unknown with expired reset-passed', () => {
    const verdict = derive({ stops: [usageLimitStop(NOW - 3 * HOUR, NOW - HOUR)] });
    expect(verdict).toMatchObject({
      verdict: 'unknown',
      expired: 'reset-passed',
      lastUsageLimitAt: NOW - 3 * HOUR,
    });
    expect(verdict.provenance).toBeUndefined();
  });

  it('a future stopResetAt gives at-limit with the exact reset, even after a success', () => {
    const verdict = derive({
      outcomes: [success(NOW - MIN)],
      stops: [usageLimitStop(NOW - 30 * MIN, NOW + 2 * HOUR)],
    });
    expect(verdict).toEqual({
      verdict: 'at-limit',
      basis: 'recent-failure',
      provenance: 'error-derived',
      resetsAt: NOW + 2 * HOUR,
      usageLimitFailures: 1,
      lastUsageLimitAt: NOW - 30 * MIN,
      lastSuccessAt: NOW - MIN,
    });
  });

  it('takes the latest future reset when several stops carry one', () => {
    const verdict = derive({
      stops: [
        usageLimitStop(NOW - HOUR, NOW + HOUR),
        usageLimitStop(NOW - 2 * HOUR, NOW + 5 * HOUR),
      ],
    });
    expect(verdict.resetsAt).toBe(NOW + 5 * HOUR);
    expect(verdict.resetEstimated).toBeUndefined();
  });

  it('ignores a failure outside the window', () => {
    const verdict = derive({ outcomes: [usageLimitOutcome(NOW - DAY - MIN)] });
    expect(verdict).toEqual({
      verdict: 'unknown',
      basis: 'none',
      usageLimitFailures: 0,
    });
  });

  it('ignores user stops, auth failures and other stop reasons', () => {
    const verdict = derive({
      outcomes: [
        { verdict: 'failed', failureClass: 'user-stop', endedAt: NOW - MIN, model: 'm' },
        { verdict: 'failed', failureClass: 'auth', endedAt: NOW - MIN, model: 'm' },
      ],
      stops: [
        { stopReason: 'auth', at: NOW - MIN },
        { at: NOW - MIN },
        { stopReason: 'repeat-call', at: NOW - MIN, stopResetAt: NOW + HOUR },
      ],
    });
    expect(verdict).toEqual({
      verdict: 'unknown',
      basis: 'none',
      usageLimitFailures: 0,
    });
  });

  it('a usage-limit stop without a reset is a signal on its own', () => {
    const verdict = derive({ stops: [usageLimitStop(NOW - 5 * MIN)] });
    expect(verdict).toMatchObject({
      verdict: 'at-limit',
      basis: 'recent-failure',
      resetEstimated: true,
      resetsAt: NOW - 5 * MIN + RECENT_FAILURE_RETRY_MS,
    });
  });

  it('counts one failed run that left both an outcome and a stop once', () => {
    const verdict = derive({
      outcomes: [usageLimitOutcome(NOW - 5 * MIN)],
      stops: [usageLimitStop(NOW - 5 * MIN)],
    });
    expect(verdict.usageLimitFailures).toBe(1);
  });

  it('skips non-finite times', () => {
    const verdict = derive({
      outcomes: [usageLimitOutcome(Number.NaN)],
      stops: [usageLimitStop(Number.NaN), usageLimitStop(NOW - DAY * 2, Number.NaN)],
    });
    expect(verdict).toEqual({
      verdict: 'unknown',
      basis: 'none',
      usageLimitFailures: 0,
    });
  });

  describe('F2 edge 1: a passed reset clears only the signals at or before it', () => {
    const stop = usageLimitStop(NOW - 2 * HOUR, NOW - HOUR);

    it('a usage-limit outcome after the passed reset is still at-limit', () => {
      const verdict = derive({
        outcomes: [usageLimitOutcome(NOW - 10 * MIN)],
        stops: [stop],
      });
      expect(verdict).toEqual({
        verdict: 'at-limit',
        basis: 'recent-failure',
        provenance: 'error-derived',
        resetsAt: NOW - 10 * MIN + RECENT_FAILURE_RETRY_MS,
        resetEstimated: true,
        usageLimitFailures: 1,
        lastUsageLimitAt: NOW - 10 * MIN,
      });
      expect(verdict.expired).toBeUndefined();
    });

    it('counter-case: an outcome before the passed reset is cleared (reset-passed)', () => {
      const verdict = derive({
        outcomes: [usageLimitOutcome(NOW - 90 * MIN)],
        stops: [stop],
      });
      expect(verdict).toMatchObject({
        verdict: 'unknown',
        basis: 'none',
        expired: 'reset-passed',
        lastUsageLimitAt: NOW - 90 * MIN,
      });
      expect(verdict.provenance).toBeUndefined();
    });

    it('the cutoff is the stop time when the reset precedes it', () => {
      const verdict = derive({
        outcomes: [usageLimitOutcome(NOW - 40 * MIN)],
        stops: [usageLimitStop(NOW - 30 * MIN, NOW - HOUR)],
      });
      expect(verdict.verdict).toBe('unknown');
      expect(verdict.expired).toBe('reset-passed');
    });
  });

  describe('F2 edge 2: a future reset survives the window filter', () => {
    it('a stop older than the window with a reset days ahead is at-limit until that reset', () => {
      const verdict = derive({
        stops: [usageLimitStop(NOW - 25 * HOUR, NOW + 3 * DAY)],
        windowMs: DAY,
      });
      expect(verdict).toEqual({
        verdict: 'at-limit',
        basis: 'recent-failure',
        provenance: 'error-derived',
        resetsAt: NOW + 3 * DAY,
        // PR #1680 review: the stop blocks, but it is not a failure in the window.
        usageLimitFailures: 0,
      });
      expect(verdict.resetEstimated).toBeUndefined();
    });

    it('PR review: an in-window failure is counted, the older blocking stop is not', () => {
      const verdict = derive({
        outcomes: [usageLimitOutcome(NOW - HOUR)],
        stops: [usageLimitStop(NOW - 2 * DAY, NOW + 3 * DAY)],
        windowMs: DAY,
      });
      expect(verdict).toMatchObject({
        verdict: 'at-limit',
        resetsAt: NOW + 3 * DAY,
        usageLimitFailures: 1,
        lastUsageLimitAt: NOW - HOUR,
      });
    });

    it('counter-case: the same old stop with a passed reset is dropped (no expired)', () => {
      const verdict = derive({
        stops: [usageLimitStop(NOW - 25 * HOUR, NOW - HOUR)],
        windowMs: DAY,
      });
      expect(verdict).toEqual({
        verdict: 'unknown',
        basis: 'none',
        usageLimitFailures: 0,
      });
    });
  });
});

describe('currentLaneLimitVerdict (PR #1680 review)', () => {
  const known = derive({ stops: [usageLimitStop(NOW - MIN, NOW + 1_000)] });

  it('a known reset that has passed since derivation no longer blocks', () => {
    expect(known.verdict).toBe('at-limit');
    expect(currentLaneLimitVerdict(known, NOW + 1_500)).toEqual({
      verdict: 'unknown',
      basis: 'none',
      usageLimitFailures: 1,
      lastUsageLimitAt: NOW - MIN,
      expired: 'reset-passed',
    });
  });

  it('leaves a reset still ahead, an estimated reset and engine verdicts alone', () => {
    expect(currentLaneLimitVerdict(known, NOW + 500)).toBe(known);
    const estimated = derive({ outcomes: [usageLimitOutcome(NOW - MIN)] });
    expect(estimated.resetEstimated).toBe(true);
    expect(currentLaneLimitVerdict(estimated, NOW + DAY)).toBe(estimated);
    const engine: LaneLimitVerdict = {
      verdict: 'at-limit',
      basis: 'windows',
      resetsAt: NOW,
      usageLimitFailures: 0,
    };
    expect(currentLaneLimitVerdict(engine, NOW + DAY)).toBe(engine);
  });
});

describe('worstLaneLimitVerdict', () => {
  const verdict = (state: LaneLimitState, basis: LaneLimitVerdict['basis'] = 'windows'): LaneLimitVerdict => ({
    verdict: state,
    basis,
    usageLimitFailures: 0,
  });

  it('orders at-limit > near-limit > unknown > confirmed-room', () => {
    const order: LaneLimitState[] = ['confirmed-room', 'unknown', 'near-limit', 'at-limit'];
    for (let low = 0; low < order.length; low += 1) {
      for (let high = low + 1; high < order.length; high += 1) {
        const a = verdict(order[low]);
        const b = verdict(order[high]);
        expect(worstLaneLimitVerdict([a, b])).toBe(b);
        expect(worstLaneLimitVerdict([b, a])).toBe(b);
      }
    }
  });

  it('the first one wins a tie', () => {
    const first = verdict('at-limit', 'windows');
    const second = verdict('at-limit', 'recent-failure');
    expect(worstLaneLimitVerdict([first, second])).toBe(first);
    expect(worstLaneLimitVerdict([second, first])).toBe(second);
  });

  it('rolls a pooled lane up: a recent-failure pool beats a near-limit pool (F3)', () => {
    const claudeGpt = verdict('near-limit', 'windows');
    const gemini = derive({ outcomes: [usageLimitOutcome(NOW - 5 * MIN, 'gemini')] });
    expect(worstLaneLimitVerdict([claudeGpt, gemini])).toBe(gemini);
  });

  it('is unknown on no basis with no verdicts', () => {
    expect(worstLaneLimitVerdict([])).toEqual({
      verdict: 'unknown',
      basis: 'none',
      usageLimitFailures: 0,
    });
  });
});
