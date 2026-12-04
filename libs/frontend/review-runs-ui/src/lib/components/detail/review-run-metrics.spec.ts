import type { ReviewRun, StageRecord } from '@ptah-extension/review-contracts';
import { attemptDuration, lensCount, lensDonutSegments, lensDurationRows, lensOutcomeCounts } from './review-run-metrics';

const stage = (scope: string, status: StageRecord['status'], durationMs: number | null, name: StageRecord['name'] = 'lenses'): StageRecord =>
  ({ name, scope, status, durationMs, family: null, error: null, artifactPath: null });
const run: ReviewRun = {
  repo: { owner: 'owner', name: 'repo' }, prNumber: 1, headSha: 'a'.repeat(40), attemptId: 'one',
  trigger: 'poll', configHash: null, status: 'queued', createdAt: '2026-01-01T00:00:00.000Z',
  startedAt: null, completedAt: null, deadlineAt: null, coverage: [], stages: [],
};

describe('review run metrics', () => {
  it('keeps queued and running unknown values distinct from zero', () => {
    expect(attemptDuration(run, 1000)).toEqual({ kind: 'unknown', durationMs: null });
    const running: ReviewRun = { ...run, status: 'running', startedAt: '2026-01-01T00:00:00.000Z', stages: [stage('security', 'running', null)] };
    expect(attemptDuration(running, Date.parse('2026-01-01T00:00:03.000Z'))).toEqual({ kind: 'elapsed', durationMs: 3000 });
    expect(lensDurationRows(running)[0]).toMatchObject({ durationMs: null, max: null, valueText: 'unknown', running: true });
    expect(lensCount(run)).toBeNull();
  });
  it('counts failed and partial lenses and supplies a shared duration maximum without usage', () => {
    const legacy: ReviewRun = { ...run, status: 'failed', startedAt: '2026-01-01T00:00:00.000Z', completedAt: '2026-01-01T00:00:10.000Z', stages: [stage('a', 'succeeded', 3000), stage('b', 'partial', 5000), stage('c', 'failed', null)] };
    expect(attemptDuration(legacy, 0)).toEqual({ kind: 'known', durationMs: 10000 });
    expect(lensCount(legacy)).toEqual({ completed: 1, total: 3 });
    expect(lensOutcomeCounts(legacy)).toEqual({ succeeded: 1, partial: 1, failed: 1, inProgress: 0 });
    expect(lensDonutSegments(legacy).map(segment => segment.label)).toEqual(['Succeeded', 'Partial or interrupted', 'Failed']);
    expect(lensDurationRows(legacy)).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'a', max: 5000 }), expect.objectContaining({ label: 'c', max: 5000, valueText: 'unknown' })]));
  });
  it('excludes earlier tries and refuses a count at the stage limit', () => {
    const lenses = [stage('security', 'succeeded', 1000), stage('security', 'failed', 500, 'lens-attempt')];
    expect(lensCount({ ...run, status: 'partial', stages: lenses })).toEqual({ completed: 1, total: 1 });
    expect(lensDonutSegments({ ...run, stages: lenses })).toHaveLength(1);
    expect(lensCount({ ...run, stages: [...lenses, ...Array.from({ length: 14 }, () => stage('x', 'queued', null, 'checks'))] })).toBeNull();
  });
});
