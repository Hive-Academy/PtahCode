import { AdmissionControl } from './admission-control';
function deferred() {
  let save!: () => void, fail!: () => void;
  const promise = new Promise<void>((resolve, reject) => {
    save = resolve;
    fail = reject;
  });
  return { promise, save, fail };
}
function fixture() {
  const deps = {
    closeAll: jest.fn(),
    stopAccepting: jest.fn(),
    cancelCode: jest.fn(),
    allowlist: { suspend: jest.fn(), restoreAfterManualSignOut: jest.fn() },
    bumpEpoch: jest.fn(async () => undefined as void),
    fallback: jest.fn(async () => undefined),
  };
  return { deps, control: new AdmissionControl(deps) };
}
it('suspends synchronously and settles only after both manual bumps', async () => {
  const { control, deps } = fixture();
  const a = deferred(),
    b = deferred();
  deps.bumpEpoch.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const previous = control.generation;
  const first = control.revoke('manual'),
    second = control.revoke('manual');
  expect(control.generation).toBe(previous + 2);
  expect(control.canAdmit()).toBe(false);
  expect(deps.closeAll).toHaveBeenCalledWith(4401, 'revoked');
  expect(deps.allowlist.suspend).toHaveBeenCalledTimes(2);
  expect(deps.cancelCode).not.toHaveBeenCalled();
  expect(await control.settled(0)).toBe('timeout');
  const settled = control.settled(1000);
  a.save();
  await first;
  expect(control.pending).toBe(true);
  expect(deps.allowlist.restoreAfterManualSignOut).not.toHaveBeenCalled();
  b.save();
  await second;
  expect(await settled).toBe('saved');
  expect(control.isCurrent(previous)).toBe(false);
  expect(control.canAdmit()).toBe(true);
  expect(deps.allowlist.restoreAfterManualSignOut).toHaveBeenCalledTimes(1);
});
it('latches failed revocation across later successful saves', async () => {
  const { control, deps } = fixture();
  deps.bumpEpoch.mockRejectedValueOnce(Error());
  const first = control.revoke('manual');
  expect(await control.settled(1000)).toBe('failed');
  expect(await first).toBe('failed');
  expect(await control.revoke('manual')).toBe('saved');
  expect(deps.fallback).toHaveBeenCalledWith('manual');
  expect(control.denyAll).toBe(true);
  expect(control.canAdmit()).toBe(false);
  expect(deps.allowlist.restoreAfterManualSignOut).not.toHaveBeenCalled();
});
it('stops acceptance synchronously and never restores after mixed revocations', async () => {
  const { control, deps } = fixture();
  const stop = control.revoke('remote-access-off', { disable: true });
  expect(deps.stopAccepting).toHaveBeenCalled();
  expect(deps.closeAll).toHaveBeenCalledWith(4410, 'disabled');
  expect(deps.cancelCode).toHaveBeenCalledWith('disable');
  await Promise.all([stop, control.revoke('manual')]);
  expect(deps.allowlist.restoreAfterManualSignOut).not.toHaveBeenCalled();
});
it.each([
  'foreign-handler',
  'origin-changed',
  'port-held',
  'pending-marker',
  'manual-origin-changed',
  'trust-metadata-lost',
  'store-reset',
] as const)('cancels pairing on %s', async (reason) => {
  const { control, deps } = fixture();
  await control.revoke(reason);
  expect(deps.cancelCode).toHaveBeenCalled();
  expect(deps.allowlist.restoreAfterManualSignOut).not.toHaveBeenCalled();
});
