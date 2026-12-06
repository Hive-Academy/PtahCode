import type { ConfidenceBrief } from '../contracts/decision-brief.schema';
import type { BriefPhaseFacts } from './brief.types';
import { chosenCardWarnings } from './warnings';
import { referenceRouteBriefInput } from './__fixtures__/reference-route';

const confidence: ConfidenceBrief = { band: 'high', n: 6, margin: 8, limit: 'near', decidedBy: 'evidence' };

function planWithSupported(supported: readonly string[] | null): BriefPhaseFacts {
  const plan = referenceRouteBriefInput().phases.find((facts) => facts.phaseId === 'plan');
  if (plan === undefined || plan.row.status !== 'chosen') throw new Error('no chosen plan phase');
  return {
    ...plan,
    row: {
      ...plan.row,
      effortCheck: {
        requested: 'xhigh',
        provenance: 'native',
        supported: supported === null ? null : [...supported],
        inList: supported === null ? null : supported.includes('xhigh'),
        expected: supported?.length === 0 ? 'lane-takes-no-effort' : 'native-match',
      },
    },
  };
}

function belowPolicy(facts: BriefPhaseFacts): string | undefined {
  if (facts.chosen === null) throw new Error('no chosen option');
  const input = { modelListFailures: [], passes: { asked: [], notAsked: [] }, nowMs: 0 };
  return chosenCardWarnings(facts, facts.chosen, confidence, [], input)
    .find((entry) => entry.code === 'effort-below-policy')?.detail;
}

describe('effort-below-policy (R14.4, PR #1684 review)', () => {
  it('reports a known empty effort list under a floor as highest supported none', () => {
    expect(belowPolicy(planWithSupported([]))).toBe('policy xhigh, highest supported none');
  });

  it('stays silent for an unknown list or one that reaches the floor', () => {
    expect(belowPolicy(planWithSupported(null))).toBeUndefined();
    expect(belowPolicy(planWithSupported(['high', 'xhigh']))).toBeUndefined();
  });
});
