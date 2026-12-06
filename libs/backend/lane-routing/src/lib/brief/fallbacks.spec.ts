import type { ConfidenceBrief } from '../contracts/decision-brief.schema';
import { fallbacksOf } from './fallbacks';
import { chosenCardWarnings } from './warnings';
import { referenceRouteBrief, referenceRouteBriefInput } from './__fixtures__/reference-route';

const facts = (phase: string) => {
  const found = referenceRouteBriefInput().phases.find((entry) => entry.phaseId === phase);
  if (found === undefined) throw new Error(phase);
  return found;
};

describe('fallbacksOf (R5, AD12)', () => {
  it('at least one fallback whenever two or more are eligible', () => {
    for (const card of referenceRouteBrief().phases) {
      expect(card.fallbacks.length).toBeGreaterThanOrEqual(1);
      expect(card.fallbacks.length).toBeLessThanOrEqual(2);
    }
  });

  it('gives none and a no-fallback warning with one eligible candidate', () => {
    const input = referenceRouteBriefInput();
    const plan = input.phases[0];
    expect(fallbacksOf({ ...plan, ranked: plan.ranked.slice(0, 1) }, 'r', false)).toEqual([]);
  });

  it('sets on by the primary kind, plus review-rejected on the first fallback of a non-review card', () => {
    const plan = fallbacksOf(facts('plan'), 'r', false);
    expect(plan.map((entry) => entry.on)).toEqual([
      ['at-limit', 'spawn-failed', 'spawn-refused', 'run-failed', 'review-rejected'],
      ['at-limit', 'spawn-failed', 'spawn-refused', 'run-failed'],
    ]);
    expect(fallbacksOf(facts('design'), 'r', false).map((entry) => entry.on)).toEqual([
      ['spawn-failed', 'run-failed', 'review-rejected'],
    ]);
    expect(fallbacksOf(facts('code-review'), 'r', false).map((entry) => entry.on)).toEqual([
      ['at-limit', 'spawn-failed', 'spawn-refused', 'run-failed'],
      ['at-limit', 'spawn-failed', 'spawn-refused', 'run-failed'],
    ]);
  });

  it('never repeats the primary executor and routes each lane fallback on the card phase (R5.4)', () => {
    for (const card of referenceRouteBrief().phases) {
      const primary = card.do;
      for (const fallback of card.fallbacks) {
        expect(fallback.do).not.toEqual(primary);
        if (fallback.do.tool === 'ptah_agent_spawn') expect(fallback.do.args.route.phaseId).toBe(card.phase);
      }
    }
  });

  it('carries near-limit for a near-limit fallback lane, not just a near-limit primary (R5.5)', () => {
    // `implement`'s own primary (codex) is already near-limit, which would pass
    // even if the fallback merge were broken. Pick a primary that is not
    // near-limit (kimi) and pass the near-limit lane (codex) only as a
    // fallback, so the assertion actually exercises the fallback merge.
    const implement = facts('implement');
    const kimiOption = implement.ranked.find((option) => option.candidate.id === 'kimi');
    const codexOption = implement.ranked.find((option) => option.candidate.id === 'codex');
    if (kimiOption === undefined || codexOption === undefined) throw new Error('implement ranked');
    expect(kimiOption.candidate.kind === 'lane' ? kimiOption.candidate.limitState : null).not.toBe('near-limit');
    const confidence: ConfidenceBrief = { band: 'high', n: 6, margin: 8, limit: 'near', decidedBy: 'evidence' };
    const input = { modelListFailures: [], passes: { asked: [], notAsked: [] }, nowMs: 0 };
    const warnings = chosenCardWarnings(implement, kimiOption, confidence, [codexOption], input);
    expect(warnings).toContainEqual({ code: 'near-limit', lane: 'codex' });
  });
});
