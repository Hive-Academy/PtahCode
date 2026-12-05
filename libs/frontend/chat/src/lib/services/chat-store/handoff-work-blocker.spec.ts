import { isHandoffWorkBlocker } from './handoff-work-blocker';

describe('isHandoffWorkBlocker', () => {
  it('surfaces a failed work status read', () => {
    expect(isHandoffWorkBlocker('/session-handoff', { success: false,
      error: 'The session could not check which work is still running. If nothing is running, press Stop.',
    })).toBe(false);
  });

  it.each([
    { errorCode: 'HANDOFF_WORK_RUNNING' },
    { error: 'Work is still running in this session' },
  ])('recognises a refused handoff with %o', refusal => {
    const outcome = { success: false, ...refusal };
    expect(isHandoffWorkBlocker('/session-handoff now', outcome)).toBe(true);
    expect(isHandoffWorkBlocker('/session-handoff-extra', outcome)).toBe(false);
    expect(isHandoffWorkBlocker('/session-handoff', { ...outcome, success: true })).toBe(false);
  });
});
