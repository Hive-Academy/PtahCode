import { isLimitedParent } from './parent-lane-level';

describe('isLimitedParent', () => {
  it('never limits a parent that is no child session', () => {
    expect(isLimitedParent(false, 'plan', undefined)).toBe(false);
    expect(isLimitedParent(false, undefined, undefined)).toBe(false);
  });

  it.each(['plan', 'ask', 'auto-edit'] as const)('limits a live child at %s, stored mark or not', (level) => {
    expect(isLimitedParent(true, level, undefined)).toBe(true);
    expect(isLimitedParent(true, level, true)).toBe(true);
  });

  it('does not limit a live child at yolo', () => {
    expect(isLimitedParent(true, 'yolo', undefined)).toBe(false);
  });

  it('keeps no limit after a restart when the record stores the unrestricted mark', () => {
    expect(isLimitedParent(true, undefined, true)).toBe(false);
  });

  it.each([undefined, false])('stays limited after a restart without the mark (%s)', (stored) => {
    expect(isLimitedParent(true, undefined, stored)).toBe(true);
  });
});
