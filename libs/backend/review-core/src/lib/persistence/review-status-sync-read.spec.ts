import { classifyStatusSyncKind, readReviewStatusSync } from './review-status-sync-read';
import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';

describe('classifyStatusSyncKind', () => {
  it.each([[null, null], ['Superseded attempt', 'superseded'], ['GitHub bot authentication failed', 'auth'], ['GitHub bot token is unavailable', 'auth'], ['GitHub bot token cannot access', 'auth'], ['GitHub requests are deferred', 'rate-limit'], ['GitHub status request timed out', 'timeout'], ['GitHub returned HTTP 500', 'other']] as const)('classifies %s', (input, expected) => {
    expect(classifyStatusSyncKind(input)).toBe(expected);
  });
});

describe('readReviewStatusSync', () => {
  const base = { attempt_id: 'a', generation: 0, target_head_sha: 'a'.repeat(40), machine_id: 'm', state: 'pending', description: 'test', external_id: null,
    sync_pending: 1, retry_at: null, error_summary: null, synced_state: null, synced_description: null };
  const read = (row: unknown) => {
    const get = jest.fn().mockReturnValue(row);
    const prepare = jest.fn().mockReturnValue({ get });
    const result = readReviewStatusSync({ prepare } as unknown as SqliteDatabase, 'a');
    expect(prepare).toHaveBeenCalledWith(expect.stringMatching(/s\.generation = a\.generation AND s\.target_head_sha = a\.head_sha/));
    expect(get).toHaveBeenCalledWith('a');
    return result;
  };
  it('maps a pending row', () => {
    expect(read(base)).toEqual({ state: 'pending', description: 'test', syncedState: null, pending: true, retryAt: null, error: null, kind: null });
  });
  it('maps a written row', () => {
    expect(read({ ...base, state: 'success', sync_pending: 0, synced_state: 'success' })).toMatchObject({ state: 'success', pending: false, syncedState: 'success', error: null });
  });
  it('maps a retrying row', () => {
    const retryAt = Date.UTC(2099, 0, 1);
    expect(read({ ...base, retry_at: retryAt, error_summary: 'GitHub requests are deferred' })).toMatchObject({ pending: true, retryAt: new Date(retryAt).toISOString(), kind: 'rate-limit' });
  });
  it('maps a failed row', () => {
    expect(read({ ...base, state: 'failure', sync_pending: 0, error_summary: 'GitHub returned HTTP 500', synced_state: 'invalid' })).toMatchObject({ state: 'failure', pending: false, kind: 'other', syncedState: null });
  });
  it.each([undefined, { state: 'invalid' }])('ignores missing or invalid rows', (row) => {
    expect(read(row)).toBeUndefined();
  });
  it('redacts credentials and caps the error', () => {
    const token = `ghp_${'a'.repeat(30)}`;
    const result = read({ ...base, error_summary: `${token} ${'x'.repeat(400)}` });
    expect(result?.error).not.toContain(token);
    expect(result?.error).toContain('[REDACTED]');
    expect(result?.error).toHaveLength(300);
  });
  it('reads an out-of-range retry time as unknown', () => {
    expect(read({ ...base, retry_at: 9e15 })?.retryAt).toBeNull();
  });
  it('lets a database error propagate', () => {
    const prepare = jest.fn(() => { throw new Error('no such table'); });
    expect(() => readReviewStatusSync({ prepare } as unknown as SqliteDatabase, 'a')).toThrow('no such table');
  });
});
