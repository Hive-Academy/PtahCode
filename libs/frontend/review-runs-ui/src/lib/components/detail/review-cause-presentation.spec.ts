import type { ReviewRun, ReviewStatusSync, StageRecord } from '@ptah-extension/review-contracts';
import { causeLensCount, causePresentation, groupCauses, statusSyncPresentation, usageResetDetail } from './review-cause-presentation';

const stage = (overrides: Partial<StageRecord>): StageRecord => ({ name: 'lenses', status: 'failed', family: null, scope: 'correctness', durationMs: null, error: null, artifactPath: null, ...overrides });
const run = (...stages: StageRecord[]) => ({ stages } as ReviewRun);
const stop = (cause: NonNullable<NonNullable<StageRecord['stop']>['cause']>, resetAt: string | null = null, limitCheckSkipped = false) => ({ cause, resetAt, limitCheckSkipped });
const sync = (overrides: Partial<ReviewStatusSync>): ReviewStatusSync => ({ state: 'pending', description: '', syncedState: null, pending: false, retryAt: null, error: null, kind: null, ...overrides });

describe('cause presentation', () => {
  it('returns no lens count at or above the stage cap', () => {
    const stages = Array.from({ length: 17 }, () => stage({ stop: stop('auth') }));
    expect(causeLensCount(run(...stages.slice(0, 15)))).toEqual({ affected: 15, total: 15 });
    expect(causeLensCount(run(...stages.slice(0, 16)))).toBeNull();
    expect(causeLensCount(run(...stages))).toBeNull();
  });
  it('names each admission gate and presents legacy rows neutrally', () => {
    expect(causePresentation('no-room').label).toBe('No selectable lane');
    expect(causePresentation('budget').label).toBe('PR lane cap reached');
    expect(causePresentation('operator-reserve').label).toBe('Operator slot reserved');
    expect(causePresentation('review-capacity').label).toBe('Review capacity full');
  });
  it('presents every cause', () => {
    for (const cause of ['usage-limit', 'auth', 'timeout', 'deadline', 'no-room', 'output-missing', 'output-invalid', 'source-mutated', 'lane-failed', 'other'] as const) expect(causePresentation(cause).label).toBeTruthy();
  });
  it('groups equal reset times, separates distinct times, orders causes and then notes', () => {
    const summary = groupCauses(run(
      stage({ lane: 'codex', stop: stop('auth', null, true), ranModels: ['Y'] }),
      stage({ lane: 'claude', stop: stop('usage-limit', '2026-01-01T00:00:00Z', true) }),
      stage({ lane: 'codex', stop: stop('usage-limit', '2026-01-01T00:00:00Z', true) }),
      stage({ stop: stop('usage-limit', '2026-01-02T00:00:00Z') }),
    ));
    expect(summary.rows.map((row) => row.cause)).toEqual(['usage-limit', 'usage-limit', 'auth']);
    expect(summary.rows.map((row) => row.stages.length)).toEqual([2, 1, 1]);
    expect(summary.notes.map((note) => [note.label, note.icon, note.tone])).toEqual([
      ['Ran without a limit check', 'ShieldOff', 'warn'], ['Lane default ran Y', 'Replace', 'info'],
    ]);
    expect(summary.notes[0].lanes).toEqual(['codex', 'claude']);
  });
  it('limits raw details and retains full title, never exposes non-lens errors', () => {
    const long = 'a'.repeat(161);
    const result = groupCauses(run(stage({ stop: stop('output-invalid'), error: long }), stage({ stop: stop('lane-failed'), error: 'short' }), stage({ error: 'legacy' }), stage({ name: 'verification', stop: stop('other'), error: 'masked' })));
    expect(result.rows.find((row) => row.cause === 'output-invalid')?.details).toEqual([{ text: 'a'.repeat(160), title: long }]);
    expect(result.rows.find((row) => row.cause === 'lane-failed')?.details).toEqual([{ text: 'short', title: null }]);
    expect(result.rows.find((row) => row.cause === 'other')?.details).toEqual([{ text: 'legacy', title: null }]);
  });
  it('formats known and unknown reset times', () => {
    const date = new Date('2026-01-01T12:34:00Z');
    const hhmm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    expect(usageResetDetail(null, date.getTime())).toBe('Reset time unknown');
    expect(usageResetDetail('invalid', date.getTime())).toBe('Reset time unknown');
    expect(usageResetDetail(date.toISOString(), date.getTime() - 1)).toBe(`Resets ${hhmm}`);
    expect(usageResetDetail(date.toISOString(), date.getTime() + 1)).toBe(`Limit reset at ${hhmm}`);
  });
  it('counts affected lenses including fallback', () => {
    expect(causeLensCount(null)).toEqual({ affected: 0, total: 0 });
    // An earlier lens try is not a current lens, but its sanitized error still explains the stop.
    const earlier = run(stage({ name: 'lens-attempt', error: 'earlier try failed' }), stage({ stop: stop('timeout') }));
    expect(causeLensCount(earlier)).toEqual({ affected: 1, total: 1 });
    expect(groupCauses(earlier).rows.find((row) => row.cause === 'other')?.details).toEqual([{ text: 'earlier try failed', title: null }]);
    expect(causeLensCount(run(stage({ stop: stop('auth') }), stage({ error: 'legacy' }), stage({}), stage({ name: 'triage', stop: stop('auth') })))).toEqual({ affected: 2, total: 3 });
  });
  it('presents all sync states and kinds', () => {
    expect(statusSyncPresentation(null)).toBeNull();
    expect(statusSyncPresentation(sync({}))?.state).toBe('written');
    expect(statusSyncPresentation(sync({ pending: true }))?.label).toBe('GitHub status is waiting to be written.');
    expect(statusSyncPresentation(sync({ pending: true, error: 'x', kind: 'auth' }))).toEqual({ state: 'retrying', tone: 'warning', title: 'GitHub status not updated', label: 'Bot authentication refused' });
    expect(statusSyncPresentation(sync({ error: 'x', kind: 'rate-limit' }))).toEqual({ state: 'failed', tone: 'error', title: 'GitHub status could not be written', label: 'GitHub rate limit reached' });
    expect(statusSyncPresentation(sync({ error: 'x', kind: 'timeout' }))?.label).toBe('Timed out talking to GitHub');
    expect(statusSyncPresentation(sync({ error: 'x', kind: 'other' }))?.label).toBe('Status sync failed');
    expect(statusSyncPresentation(sync({ kind: 'superseded' }))).toEqual({ state: 'superseded', tone: 'info', title: '', label: 'A newer attempt owns the GitHub status.' });
  });
});
