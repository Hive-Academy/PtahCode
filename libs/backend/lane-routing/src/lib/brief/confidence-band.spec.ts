import { bandOf, confidenceOf, decidedByOf, limitOf } from './confidence-band';
import { REFERENCE_LANES, referenceRouteBriefInput } from './__fixtures__/reference-route';

const facts = (phase: string) => {
  const found = referenceRouteBriefInput().phases.find((entry) => entry.phaseId === phase);
  if (found === undefined) throw new Error(phase);
  return found;
};

describe('bandOf (R4.2)', () => {
  it.each([
    [{ n: 18, margin: 8, limit: 'unknown', decidedBy: 'evidence' }, 'high'],
    [{ n: 18, margin: 5, limit: 'room', decidedBy: 'evidence' }, 'medium'],
    [{ n: 4, margin: 20, limit: 'room', decidedBy: 'evidence' }, 'medium'],
    [{ n: 2, margin: 20, limit: 'room', decidedBy: 'evidence' }, 'low'],
    [{ n: 18, margin: 8, limit: 'near', decidedBy: 'evidence' }, 'low'],
    [{ n: 18, margin: 0, limit: 'room', decidedBy: 'tie-break' }, 'low'],
    [{ n: 18, margin: 8, limit: 'room', decidedBy: 'rotation' }, 'low'],
    [{ n: 18, margin: null, limit: 'room', decidedBy: 'only-eligible' }, 'medium'],
  ] as const)('%j -> %s', (input, band) => {
    expect(bandOf(input)).toBe(band);
  });
});

describe('confidenceOf', () => {
  it('band ignores model confidence (R4.3)', () => {
    const base = facts('code-review');
    if (base.row.status !== 'chosen') throw new Error('code-review is chosen');
    const row = base.row;
    const low = { ...base, row: { ...row, confidence: 0.1 }, proposal: { value: 'kimi/kimi-k3', confidence: 0.1 } };
    const high = { ...base, row: { ...row, confidence: 0.99 }, proposal: { value: 'kimi/kimi-k3', confidence: 0.99 } };
    expect(confidenceOf(low)).toEqual(confidenceOf(high));
  });

  it('maps limit states: room only for confirmed room, non-lanes unknown (R16.3)', () => {
    expect(limitOf(REFERENCE_LANES.kimi)).toBe('room');
    expect(limitOf(REFERENCE_LANES.codex)).toBe('near');
    expect(limitOf(REFERENCE_LANES.grok)).toBe('unknown');
    expect(limitOf({ kind: 'child-session', id: 'child-session', family: 'claude' })).toBe('unknown');
  });

  it('applies the decidedBy precedence', () => {
    const plan = facts('plan');
    expect(decidedByOf({ ...plan, row: { ...plan.row, source: 'pin' } })).toBe('pin');
    expect(decidedByOf({ ...plan, ranked: plan.ranked.slice(0, 1) })).toBe('only-eligible');
    expect(decidedByOf({ ...plan, preferenceChangedChoice: true })).toBe('preference');
    const seeded = { ...plan, chosen: plan.chosen === null ? null : { ...plan.chosen, n: 0, parts: { prior: 63, learned: 0, preference: 0, limit: 0, priorSource: 'seed' as const } } };
    expect(decidedByOf(seeded)).toBe('seed');
    const limitGap = {
      ...plan,
      chosen: plan.chosen === null ? null : { ...plan.chosen, parts: { prior: 50, learned: 0, preference: 0, limit: 0 } },
      ranked: plan.ranked.map((option, index) => index === 1 ? { ...option, parts: { prior: 50, learned: 0, preference: 0, limit: -10 } } : option),
    };
    expect(decidedByOf(limitGap)).toBe('limit');
  });
});
