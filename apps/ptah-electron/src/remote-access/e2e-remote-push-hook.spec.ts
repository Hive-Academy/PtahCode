import {
  E2E_REMOTE_PUSH_GLOBAL,
  installE2eRemotePushHook,
  shouldInstallE2eRemotePushHook,
} from './e2e-remote-push-hook';

const FLAGS = { PTAH_E2E: '1', PTAH_E2E_REMOTE_PUSH: '1' };

describe('e2e remote push hook', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>)[E2E_REMOTE_PUSH_GLOBAL];
  });

  it.each([
    [false, FLAGS, true],
    [true, FLAGS, false],
    [false, { PTAH_E2E: '1' }, false],
    [false, { PTAH_E2E_REMOTE_PUSH: '1' }, false],
    [false, { PTAH_E2E: 'true', PTAH_E2E_REMOTE_PUSH: '1' }, false],
    [false, {}, false],
  ])('isPackaged=%s env=%j installs=%s', (isPackaged, env, expected) => {
    expect(shouldInstallE2eRemotePushHook(isPackaged, env)).toBe(expected);
    const target = { sendToRenderer: jest.fn(() => true) };
    expect(installE2eRemotePushHook(target, isPackaged, env)).toBe(expected);
    expect(E2E_REMOTE_PUSH_GLOBAL in globalThis).toBe(expected);
  });

  it('forwards a push to sendToRenderer unchanged', () => {
    const target = { sendToRenderer: jest.fn(() => true) };
    installE2eRemotePushHook(target, false, FLAGS);
    const hook = (globalThis as Record<string, unknown>)[
      E2E_REMOTE_PUSH_GLOBAL
    ] as { send(message: unknown): boolean };
    const message = { type: 'chat:chunk', payload: { text: 'invented' } };
    expect(hook.send(message)).toBe(true);
    expect(target.sendToRenderer).toHaveBeenCalledWith(message);
    expect(Object.isFrozen(hook)).toBe(true);
  });
});
