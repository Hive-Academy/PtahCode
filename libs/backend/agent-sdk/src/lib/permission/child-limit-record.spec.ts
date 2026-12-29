import {
  CHILD_LIMIT_OWNER_LABEL,
  CHILD_LIMIT_RECORD_VERSION,
  levelOfChildLimit,
  narrowerChildLevel,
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
  describe('level of a resumed child', () => {
    it('gives a yolo child the level yolo and no policy', () => {
      const read = readChildLimit(valid({ level: 'unlimited' }));
      expect(levelOfChildLimit(read)).toBe('yolo');
      expect(policyFromChildLimit(read, '/root')).toBeUndefined();
    });

    it('follows the parent level when the user changed nothing', () => {
      const read = readChildLimit(valid({ level: 'ask' }));
      expect(levelOfChildLimit(read, 'yolo')).toBe('yolo');
      expect(levelOfChildLimit(read, 'plan')).toBe('plan');
      expect(levelOfChildLimit(read, undefined)).toBe('ask');
    });

    it('gives a yolo child the policy of the stored record when the parent is limited now', () => {
      const read = readChildLimit(valid({ level: 'unlimited' }));
      expect(levelOfChildLimit(read, 'plan')).toBe('plan');
      expect(policyFromChildLimit(read, '/root', 'plan')).toMatchObject({
        writableRoot: '/work/tree',
        limitedByChild: true,
      });
    });

    it('gives no policy for a limited record when the parent is yolo now', () => {
      const read = readChildLimit(valid({ level: 'plan' }));
      expect(policyFromChildLimit(read, '/root', 'yolo')).toBeUndefined();
    });

    it.each(['ask', 'auto-edit', 'plan', 'yolo'] as const)(
      'keeps the level %s that the user set, whatever the parent level is',
      (userLevel) => {
        const read = readChildLimit(valid({ level: 'unlimited', userLevel }));
        expect(levelOfChildLimit(read, 'yolo')).toBe(userLevel);
        expect(levelOfChildLimit(read, 'plan')).toBe(userLevel);
        expect(levelOfChildLimit(read, undefined)).toBe(userLevel);
      },
    );

    it('treats an unknown user level as a damaged record', () => {
      expect(readChildLimit({ ...valid(), userLevel: 'root' })).toEqual({
        status: 'damaged',
      });
    });

    it('does not let a damaged record follow a yolo parent', () => {
      const read = readChildLimit({ version: 99 });
      expect(levelOfChildLimit(read, 'yolo')).toBe('ask');
    });
  });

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
    expect(levelOfChildLimit(read)).toBe('yolo');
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

describe('narrowerChildLevel', () => {
  it('returns the stricter of two levels and ignores a missing one', () => {
    expect(narrowerChildLevel('yolo', 'plan')).toBe('plan');
    expect(narrowerChildLevel('ask', 'auto-edit')).toBe('ask');
    expect(narrowerChildLevel('yolo', 'yolo')).toBe('yolo');
    expect(narrowerChildLevel(undefined, 'ask')).toBe('ask');
    expect(narrowerChildLevel('plan', undefined)).toBe('plan');
    expect(narrowerChildLevel(undefined, undefined)).toBeUndefined();
  });
});
