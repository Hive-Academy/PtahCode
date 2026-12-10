import { type LaneCandidate, defaultLaneFacts } from '../ranking/candidate.types';
import { DECISION_QUESTIONS_PER_CALL } from '../routing-constants';
import type { ChosenResolution, GateArgs, PhasePlan, PhaseResolution } from './phase-plan';
import { byStakes, questionGap, stakesOf } from './question-order';
import { reviewCoverageOf } from './review-coverage';
import { policyForPhase } from './tier-effort-policy';

type GatePhase = GateArgs['phases'][number];

function lane(id: string): LaneCandidate {
  return {
    kind: 'lane', id, cli: 'codex', family: id,
    installed: true, facts: defaultLaneFacts(), disabled: false, limitState: 'confirmed-room',
  };
}

/** A sendable plan whose in-band options score `totals` (default: a 2-lane tie). */
function plan(phaseId: string, kind: PhasePlan['kind'], weight?: number, totals: readonly number[] = [80, 80]): PhasePlan {
  const ranked = totals.map((total, index) => {
    const candidate = lane(`${phaseId}-lane-${index}`);
    return {
      candidate,
      scored: {
        candidate, model: 'm', provenance: 'reported' as const, score: total, total,
        cell: { kind: 'unknown' as const }, profileModel: '*', noProfile: true,
      },
    };
  });
  return {
    phaseId, kind, taskKind: 'implement', policy: policyForPhase(kind),
    ...(weight === undefined ? {} : { weight }),
    constraint: {
      phaseId, status: 'eligible', eligible: ranked.map((row) => row.candidate),
      excluded: [], pinAccepted: false,
    },
    spread: null,
    ranked,
  };
}

function order(plans: readonly PhasePlan[], stakes: ReadonlyMap<string, number>): string[] {
  return [...plans].sort(byStakes(stakes, plans.map((entry) => entry.phaseId))).map((entry) => entry.phaseId);
}

function chosen(id: string): ChosenResolution {
  return { kind: 'chosen', source: 'ranking', candidate: lane(id), cause: null, proposal: null, reported: null };
}

describe('stakesOf (R13.1a)', () => {
  it('uses the own weight, 0 when unset', () => {
    expect(stakesOf({ weight: 8000 })).toBe(8000);
    expect(stakesOf({})).toBe(0);
  });

  it('uses the maximum of the own weight and the covered weights', () => {
    expect(stakesOf({ weight: 1000 }, [{ weight: 12000 }, {}])).toBe(12000);
    expect(stakesOf({ weight: 20000 }, [{ weight: 12000 }])).toBe(20000);
  });
});

describe('questionGap', () => {
  it('is the gap between the two highest in-band scores', () => {
    expect(questionGap(plan('p', 'implement', undefined, [80, 77, 76]))).toBe(3);
  });

  it('is +Infinity with a single in-band option', () => {
    expect(questionGap(plan('p', 'implement', undefined, [80, 60]))).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('byStakes (R13.1)', () => {
  it('asks implement (12000) before plan (8000) and caps the third phase in pass 1', () => {
    const plans = [plan('plan', 'plan', 8000), plan('tests', 'tests'), plan('implement', 'implement', 12000)];
    const stakes = new Map(plans.map((entry) => [entry.phaseId, stakesOf(entry)]));
    const ordered = order(plans, stakes);
    expect(ordered).toEqual(['implement', 'plan', 'tests']);
    expect(ordered.slice(DECISION_QUESTIONS_PER_CALL)).toEqual(['tests']);
  });

  it('orders pass-2 reviews by the weight of the phases they cover', () => {
    const gatePhases: GatePhase[] = [
      { id: 'plan', kind: 'plan', weight: 8000 },
      { id: 'plan-review', kind: 'document-review', reviews: ['plan'] },
      { id: 'design', kind: 'design' },
      { id: 'design-review', kind: 'document-review', weight: 1000, reviews: ['design'] },
      { id: 'implement', kind: 'implement', weight: 12000 },
      { id: 'code-review', kind: 'review', reviews: ['implement'] },
    ];
    const resolutions = new Map<string, PhaseResolution>(
      ['plan', 'design', 'implement'].map((id) => [id, chosen(id)]),
    );
    const weightOf = new Map(gatePhases.map((phase) => [phase.id, phase]));
    const reviews = [
      plan('plan-review', 'document-review'),
      plan('design-review', 'document-review', 1000),
      plan('code-review', 'review'),
    ];
    const stakes = new Map(reviews.map((entry) => {
      const phase = weightOf.get(entry.phaseId);
      if (phase === undefined) throw new Error('missing phase');
      const covered = reviewCoverageOf(phase, gatePhases, resolutions).covers.map((id) => weightOf.get(id) ?? {});
      return [entry.phaseId, stakesOf(entry, covered)];
    }));
    expect(stakes).toEqual(new Map([['plan-review', 8000], ['design-review', 1000], ['code-review', 12000]]));
    const ordered = order(reviews, stakes);
    expect(ordered.slice(0, DECISION_QUESTIONS_PER_CALL)).toEqual(['code-review', 'plan-review']);
    expect(ordered.slice(DECISION_QUESTIONS_PER_CALL)).toEqual(['design-review']);
  });

  it('breaks equal stakes by the smaller gap, then by plan order', () => {
    const plans = [
      plan('wide', 'implement', 5000, [80, 76]),
      plan('single', 'implement', 5000, [80, 60]),
      plan('close', 'implement', 5000, [80, 79]),
      plan('close-later', 'implement', 5000, [70, 69]),
    ];
    const stakes = new Map(plans.map((entry) => [entry.phaseId, stakesOf(entry)]));
    expect(order(plans, stakes)).toEqual(['close', 'close-later', 'wide', 'single']);
  });

  it('keeps plan order when stakes and gaps tie', () => {
    const plans = [plan('c', 'implement'), plan('a', 'implement'), plan('b', 'implement')];
    expect(order(plans, new Map())).toEqual(['c', 'a', 'b']);
    expect([...plans].sort(byStakes(new Map(), ['b', 'a', 'c'])).map((entry) => entry.phaseId))
      .toEqual(['b', 'a', 'c']);
  });
});
