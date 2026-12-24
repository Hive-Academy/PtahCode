import {
  isLimitedChildPolicy,
  limitSdkPermissionMode,
  resolveSdkPermissionMode,
} from './sdk-permission-mode';

describe('resolveSdkPermissionMode', () => {
  it('keeps the interactive mapping for an ordinary session', () => {
    expect(resolveSdkPermissionMode('ask')).toBe('default');
    expect(resolveSdkPermissionMode('auto-edit')).toBe('acceptEdits');
    expect(resolveSdkPermissionMode('yolo')).toBe('default');
    expect(resolveSdkPermissionMode('plan')).toBe('plan');
    expect(resolveSdkPermissionMode('acceptEdits')).toBe('acceptEdits');
    expect(resolveSdkPermissionMode('bypassPermissions')).toBe('default');
  });

  it('never gives a limited session acceptEdits', () => {
    expect(resolveSdkPermissionMode('auto-edit', { limited: true })).toBe('default');
    expect(resolveSdkPermissionMode('acceptEdits', { limited: true })).toBe('default');
    expect(
      resolveSdkPermissionMode('auto-edit', { limited: true, surface: 'lane' }),
    ).toBe('default');
  });

  it('leaves plan, ask and yolo of a limited session as they are', () => {
    expect(resolveSdkPermissionMode('plan', { limited: true })).toBe('plan');
    expect(resolveSdkPermissionMode('ask', { limited: true })).toBe('default');
    expect(resolveSdkPermissionMode('yolo', { limited: true, surface: 'lane' })).toBe(
      'bypassPermissions',
    );
  });

  it('uses the lane table on the lane surface', () => {
    const lane = { surface: 'lane' as const };
    expect(resolveSdkPermissionMode('auto-edit', lane)).toBe('acceptEdits');
    expect(resolveSdkPermissionMode('yolo', lane)).toBe('bypassPermissions');
    expect(resolveSdkPermissionMode('ask', lane)).toBe('default');
    expect(resolveSdkPermissionMode(undefined, lane)).toBe('default');
    expect(resolveSdkPermissionMode('nonsense', lane)).toBe('default');
  });
});

describe('limitSdkPermissionMode / isLimitedChildPolicy', () => {
  it('changes only acceptEdits of a limited session', () => {
    expect(limitSdkPermissionMode('acceptEdits', true)).toBe('default');
    expect(limitSdkPermissionMode('acceptEdits', false)).toBe('acceptEdits');
    expect(limitSdkPermissionMode('plan', true)).toBe('plan');
    expect(limitSdkPermissionMode(undefined, true)).toBeUndefined();
  });

  it('marks a policy with a parent or limitedByChild', () => {
    const base = {
      bashAllowlist: [],
      writableRoot: '/w',
      denyWindowMs: 0,
      ownerLabel: 'o',
      childLabel: 'c',
    };
    expect(isLimitedChildPolicy(undefined)).toBe(false);
    expect(isLimitedChildPolicy(base)).toBe(false);
    expect(isLimitedChildPolicy({ ...base, parentRoutingId: 'p' })).toBe(true);
    expect(isLimitedChildPolicy({ ...base, limitedByChild: true })).toBe(true);
  });
});
