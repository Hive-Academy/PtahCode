import {
  CHILD_LIMIT_OWNER_LABEL,
  CHILD_LIMIT_RECORD_VERSION,
  levelOfChildLimit,
  policyFromChildLimit,
  readChildLimit,
  type SessionChildLimit,
} from './child-limit-record';

const valid = (over: Partial<SessionChildLimit> = {}): SessionChildLimit => ({
  version: CHILD_LIMIT_RECORD_VERSION,
  level: 'ask',
  writableRoot: '/work/tree',
  parentRoutingId: 'parent-tab',
  childLabel: 'child (branch)',
  bashAllowlist: ['npm test'],
  denyWindowMs: 1000,
  ...over,
});

describe('child limit record', () => {
  it('reads a missing record as absent and gives no policy and no level', () => {
    const read = readChildLimit(undefined);
    expect(read).toEqual({ status: 'absent' });
    expect(policyFromChildLimit(read, '/root')).toBeUndefined();
    expect(levelOfChildLimit(read)).toBeUndefined();
  });

  it.each(['ask', 'auto-edit', 'plan'] as const)(
    'gives a limited policy and the level for a new child at %s',
    (level) => {
      const read = readChildLimit(valid({ level }));
      expect(levelOfChildLimit(read)).toBe(level);
      expect(policyFromChildLimit(read, '/root')).toMatchObject({
        writableRoot: '/work/tree',
        parentRoutingId: 'parent-tab',
        bashAllowlist: ['npm test'],
        limitedByChild: true,
        ownerLabel: CHILD_LIMIT_OWNER_LABEL,
      });
    },
  );

  it('gives no limit for a new unlimited child', () => {
    const read = readChildLimit(valid({ level: 'unlimited' }));
    expect(read.status).toBe('valid');
    expect(policyFromChildLimit(read, '/root')).toBeUndefined();
    expect(levelOfChildLimit(read)).toBeUndefined();
  });

  it.each([
    ['not an object', 'ask'],
    ['null', null],
    ['unknown version', { ...valid(), version: 99 }],
    ['unknown level', { ...valid(), level: 'root' }],
    ['no writable root', { ...valid(), writableRoot: '' }],
    ['bad allowlist', { ...valid(), bashAllowlist: [1] }],
    ['no deny window', { ...valid(), denyWindowMs: undefined }],
    ['NaN deny window', { ...valid(), denyWindowMs: NaN }],
    ['infinite deny window', { ...valid(), denyWindowMs: Infinity }],
    ['negative deny window', { ...valid(), denyWindowMs: -1 }],
    ['bad parent id', { ...valid(), parentRoutingId: 5 }],
  ])('treats a damaged record (%s) as limited at ask', (_name, raw) => {
    const read = readChildLimit(raw);
    expect(read).toEqual({ status: 'damaged' });
    expect(levelOfChildLimit(read)).toBe('ask');
    expect(policyFromChildLimit(read, '/root')).toMatchObject({
      writableRoot: '/root',
      bashAllowlist: [],
      denyWindowMs: 0,
      limitedByChild: true,
    });
  });

  it('names the limit and how to lift it in the deny text', () => {
    expect(CHILD_LIMIT_OWNER_LABEL).toContain('This child session is limited');
    expect(CHILD_LIMIT_OWNER_LABEL).toContain('change the permission mode');
  });
});
