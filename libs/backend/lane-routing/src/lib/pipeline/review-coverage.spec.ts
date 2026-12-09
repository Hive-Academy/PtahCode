import { toSubagentCandidate, type LaneCandidate, defaultLaneFacts } from '../ranking/candidate.types';
import { constrainPhase } from '../ranking/hard-constraints';
import type { ChosenResolution, GateArgs, PhaseResolution } from './phase-plan';
import { reviewCoverageOf, reviewTargetsOf } from './review-coverage';

type GatePhase = GateArgs['phases'][number];

function lane(id: string, family: string = id): LaneCandidate {
  return {
    kind: 'lane', id, cli: 'codex', family,
    installed: true, facts: defaultLaneFacts(), disabled: false, limitState: 'confirmed-room',
  };
}

function chosen(id: string, family: string = id): ChosenResolution {
  return {
    kind: 'chosen', source: 'ranking', candidate: lane(id, family),
    cause: null, proposal: null, reported: null,
  };
}

const phases: GatePhase[] = [
  { id: 'plan', kind: 'plan' },
  { id: 'plan-review', kind: 'document-review' },
  { id: 'implement', kind: 'implement' },
  { id: 'tests', kind: 'tests' },
  { id: 'code-review', kind: 'review' },
  { id: 'later', kind: 'implement' },
];

const resolutions = new Map<string, PhaseResolution>([
  ['plan', chosen('codex')],
  ['plan-review', chosen('grok')],
  ['implement', chosen('codex')],
  ['tests', chosen('opencode')],
  ['later', chosen('kimi')],
]);

describe('reviewCoverageOf (R7)', () => {
  it('covers every earlier non-review chosen phase when reviews is absent (R7.2)', () => {
    const coverage = reviewCoverageOf({ id: 'code-review' }, phases, resolutions);
    expect(coverage.covers).toEqual(['plan', 'implement', 'tests']);
    expect(coverage.ignored).toEqual([]);
    expect(new Set(coverage.authors.map((author) => author.family))).toEqual(new Set(['codex', 'opencode']));
  });

  it('never covers an earlier review phase implicitly (R7.3)', () => {
    const coverage = reviewCoverageOf({ id: 'code-review' }, phases, resolutions);
    expect(coverage.covers).not.toContain('plan-review');
    expect(coverage.authors.map((author) => author.family)).not.toContain('grok');
  });

  it('covers exactly the listed earlier chosen phases (R7.1)', () => {
    const coverage = reviewCoverageOf(
      { id: 'code-review', reviews: ['implement', 'tests'] }, phases, resolutions,
    );
    expect(coverage.covers).toEqual(['implement', 'tests']);
    expect(coverage.authors).toEqual([
      { phaseId: 'implement', kind: 'implement', family: 'codex' },
      { phaseId: 'tests', kind: 'tests', family: 'opencode' },
    ]);
  });

  it('ignores a later, a self and a non-chosen reviews id (R7.2a)', () => {
    const partial = new Map(resolutions);
    partial.set('tests', { kind: 'unavailable' });
    const coverage = reviewCoverageOf(
      { id: 'code-review', reviews: ['later', 'code-review', 'tests', 'implement'] }, phases, partial,
    );
    expect(coverage.covers).toEqual(['implement']);
    expect(coverage.ignored).toEqual(['later', 'code-review', 'tests']);
    expect(coverage.authors.map((author) => author.family)).toEqual(['codex']);
  });

  it('skips an earlier phase that is not resolved chosen', () => {
    const partial = new Map(resolutions);
    partial.delete('tests');
    expect(reviewCoverageOf({ id: 'code-review' }, phases, partial).covers).toEqual(['plan', 'implement']);
  });

  it('keeps a non-author family eligible for the review (R7.4)', () => {
    const coverage = reviewCoverageOf(
      { id: 'code-review', reviews: ['implement', 'tests'] }, phases, resolutions,
    );
    const result = constrainPhase({
      phase: { id: 'code-review', kind: 'review', reviews: ['implement', 'tests'] },
      candidates: [lane('codex'), lane('opencode'), lane('grok'), toSubagentCandidate('code-logic-reviewer')],
      knownExecutors: coverage.authors,
    });
    expect(result.status).toBe('eligible');
    expect(result.excluded.filter((entry) => entry.rule === 'reviewer-family').map((entry) => entry.candidate).sort())
      .toEqual(['codex', 'opencode']);
    if (result.status !== 'eligible') throw new Error('expected eligible');
    expect(result.eligible.map((candidate) => candidate.id)).toContain('grok');
  });
});

describe('reviewTargetsOf (question stakes, PR #1684 review)', () => {
  const route: GatePhase[] = [
    { id: 'I1', kind: 'implement', weight: 1 },
    { id: 'R1', kind: 'review', weight: 9000 },
    { id: 'R2', kind: 'review', reviews: ['R1', 'I1'], weight: 0 },
    { id: 'R3', kind: 'review' },
  ];

  it('counts an earlier review target that has not resolved yet', () => {
    const pass1 = new Map<string, PhaseResolution>([['I1', chosen('codex')]]);
    expect(reviewTargetsOf(route[2], route, pass1).map((phase) => phase.id)).toEqual(['I1', 'R1']);
    expect(reviewCoverageOf(route[2], route, pass1).covers).toEqual(['I1']);
  });

  it('leaves out a target resolved to something other than chosen, and implicit earlier reviews', () => {
    const resolved = new Map<string, PhaseResolution>([['I1', { kind: 'unavailable' }]]);
    expect(reviewTargetsOf(route[2], route, resolved).map((phase) => phase.id)).toEqual(['R1']);
    expect(reviewTargetsOf(route[3], route, new Map()).map((phase) => phase.id)).toEqual(['I1']);
  });
});
