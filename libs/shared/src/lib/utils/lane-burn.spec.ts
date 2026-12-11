import { deriveLaneBurn } from './lane-burn';

const NOW = 1_000_000_000_000;
const H = 3_600_000;

describe('deriveLaneBurn', () => {
  it('is undefined when usage or reset is missing', () => {
    expect(
      deriveLaneBurn(
        { usedPct: null, resetsAt: NOW + H, kind: 'five_hour' },
        NOW,
      ),
    ).toBeUndefined();
    expect(
      deriveLaneBurn({ usedPct: 50, resetsAt: null, kind: 'five_hour' }, NOW),
    ).toBeUndefined();
  });
  it('is undefined when the window length is unknown', () => {
    expect(
      deriveLaneBurn({ usedPct: 50, resetsAt: NOW + H }, NOW),
    ).toBeUndefined();
    expect(
      deriveLaneBurn({ usedPct: 50, resetsAt: NOW + H, kind: 'monthly' }, NOW),
    ).toBeUndefined();
  });
  it('is undefined once the reset passed', () => {
    expect(
      deriveLaneBurn({ usedPct: 90, resetsAt: NOW, kind: 'five_hour' }, NOW),
    ).toBeUndefined();
  });
  it('uses the kind default duration', () => {
    // 5h window, 1h left -> elapsed 0.8; used 40% -> ratio 0.5
    const b = deriveLaneBurn(
      { usedPct: 40, resetsAt: NOW + H, kind: 'five_hour' },
      NOW,
    );
    expect(b?.elapsedFraction).toBeCloseTo(0.8);
    expect(b?.ratio).toBeCloseTo(0.5);
    expect(b?.pressure).toBe('none');
    expect(b?.windowKind).toBe('five_hour');
  });
  it('prefers an explicit duration', () => {
    const b = deriveLaneBurn(
      { usedPct: 50, resetsAt: NOW + H, durationMins: 120 },
      NOW,
    );
    expect(b?.elapsedFraction).toBeCloseTo(0.5);
    expect(b?.ratio).toBeCloseTo(1);
  });
  it('clamps elapsed fraction to the minimum', () => {
    const b = deriveLaneBurn(
      { usedPct: 10, resetsAt: NOW + 5 * H - 1000, kind: 'five_hour' },
      NOW,
    );
    expect(b?.elapsedFraction).toBe(0.05);
    expect(b?.ratio).toBeCloseTo(2);
  });
  it('is high at ratio 1.5 with usage >= 50', () => {
    // elapsed 0.5 (2.5h of 5h), used 75 -> ratio 1.5
    const b = deriveLaneBurn(
      { usedPct: 75, resetsAt: NOW + 2.5 * H, kind: 'five_hour' },
      NOW,
    );
    expect(b?.pressure).toBe('high');
  });
  it('is not high below 50% used even at a high ratio', () => {
    const b = deriveLaneBurn(
      { usedPct: 45, resetsAt: NOW + 4 * H, kind: 'five_hour' },
      NOW,
    );
    expect(b?.ratio).toBeGreaterThan(1.5);
    expect(b?.pressure).toBe('elevated');
  });
  it('is elevated at ratio 1.15 with usage >= 30', () => {
    // elapsed 0.5, used 57.5 -> ratio 1.15
    const b = deriveLaneBurn(
      { usedPct: 57.5, resetsAt: NOW + 2.5 * H, kind: 'five_hour' },
      NOW,
    );
    expect(b?.pressure).toBe('elevated');
  });
  it('is none just below the elevated ratio', () => {
    const b = deriveLaneBurn(
      { usedPct: 56, resetsAt: NOW + 2.5 * H, kind: 'five_hour' },
      NOW,
    );
    expect(b?.pressure).toBe('none');
  });
  it('is none when usage is below the elevated floor', () => {
    const b = deriveLaneBurn(
      { usedPct: 20, resetsAt: NOW + 4.5 * H, kind: 'five_hour' },
      NOW,
    );
    expect(b?.pressure).toBe('none');
  });
  it('uses 10080 minutes for weekly', () => {
    const b = deriveLaneBurn(
      { usedPct: 50, resetsAt: NOW + 84 * H, kind: 'weekly' },
      NOW,
    );
    expect(b?.elapsedFraction).toBeCloseTo(0.5);
  });
});
