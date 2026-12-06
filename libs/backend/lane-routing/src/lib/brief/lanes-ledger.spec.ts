import type { LaneCandidate } from '../ranking/candidate.types';
import { ROUTE_BRIEF_TTL_MS } from '../routing-constants';
import type { BriefPhaseFacts } from './brief.types';
import { expiresAtOf, lanesLedger, unavailableExecutors } from './lanes-ledger';
import { REFERENCE_LANES, REFERENCE_NOW_MS, referenceRouteBriefInput } from './__fixtures__/reference-route';

const openPools = REFERENCE_LANES.antigravity.modelLimits;

describe('unavailableExecutors (R8, PR #1684 review)', () => {
  it('keeps a disabled or not-installed executor listed even with an open pool', () => {
    const input = referenceRouteBriefInput();
    const lanes: LaneCandidate[] = input.lanes.map((lane) =>
      lane.id === 'claude' || lane.id === 'copilot' ? { ...lane, modelLimits: openPools } : lane);
    expect(unavailableExecutors(input.phases, lanes)).toEqual(expect.arrayContaining([
      { executor: 'claude', state: 'disabled' },
      { executor: 'copilot', state: 'not-installed' },
    ]));
  });

  it('still drops an at-limit executor that has an open pool (R8.2)', () => {
    const input = referenceRouteBriefInput();
    const phases: BriefPhaseFacts[] = input.phases.map((facts) => ({
      ...facts,
      excluded: [...facts.excluded, { candidate: 'antigravity', rule: 'at-limit' }],
    }));
    const listed = unavailableExecutors(phases, input.lanes).map((entry) => entry.executor);
    expect(listed).not.toContain('antigravity');
  });
});

describe('expiresAtOf (R12.2, R21)', () => {
  it('caps the TTL at a chosen lane recent usage-limit reset without inventing a window', () => {
    const input = referenceRouteBriefInput();
    const resetsAt = REFERENCE_NOW_MS + 60_000;
    const phases: BriefPhaseFacts[] = input.phases.map((facts) => {
      if (facts.phaseId !== 'plan-review' || facts.chosen === null) return facts;
      const candidate: LaneCandidate = {
        ...REFERENCE_LANES.grok,
        limitState: 'near-limit',
        recentLimit: { usageLimitFailures: 1, resetsAt, resetEstimated: true },
      };
      return { ...facts, chosen: { ...facts.chosen, candidate } };
    });
    const ledger = lanesLedger(phases, input.lanes);
    expect(ledger.find((entry) => entry.lane === 'grok')?.window).toBeUndefined();
    expect(expiresAtOf(REFERENCE_NOW_MS, ledger, phases)).toBe(resetsAt);
    expect(expiresAtOf(REFERENCE_NOW_MS, [], [])).toBe(REFERENCE_NOW_MS + ROUTE_BRIEF_TTL_MS);
  });
});
