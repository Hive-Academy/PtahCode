import 'reflect-metadata';
import {
  streamProviderSessionTurn,
  type ProviderSessionChatSession,
  type ProviderSessionTurnDependencies,
} from './provider-session-turn-stream';

function fixture() {
  const prompt = jest.fn();
  const detach = jest.fn();
  let changed: () => void = () => {
    throw new Error('Missing subscription');
  };
  const live = {
    onCommandsUpdated: (listener: () => void) => {
      changed = listener;
      return detach;
    },
    prompt,
    events: () => ({
      [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true }) }),
    }),
    prepareSlashTurn: jest.fn(async () => ({
      kind: 'native-compact',
      resolvedSnapshotVersion: 1,
      dispatchText: '/compact',
    })),
  };
  const session = {
    live,
    prepared: { seed: { profile: 'antigravity' } },
    approvals: { cancelAll: jest.fn() },
  } as unknown as ProviderSessionChatSession;
  const admission = { accepted: jest.fn(), rejected: jest.fn() };
  const coordinator = {
    admitManualCompact: jest.fn(() => ({
      decision: { action: 'send' },
      reservationId: '1',
    })),
    releaseManualReservation: jest.fn(),
  };
  const deps = {
    manualCompactAdmission: coordinator,
    current: () => session.live,
    live: async () => live,
    waitForLowerPermission: async () => undefined,
    onIdle: jest.fn(),
    failure: (e: unknown) => e,
  } as unknown as ProviderSessionTurnDependencies;
  const send = () =>
    streamProviderSessionTurn(
      session,
      { text: '/compact', userTypedSlash: true },
      deps,
      { admission },
    ).next();
  return {
    notify: () => changed(),
    detach,
    live,
    prompt,
    session,
    admission,
    coordinator,
    deps,
    send,
  };
}
it('refuses replacement after lookup before admission, echo or reservation', async () => {
  const h = fixture();
  h.deps.waitForLowerPermission = async () => {
    h.session.live = undefined;
  };
  await expect(h.send()).rejects.toThrow();
  expect(h.prompt).not.toHaveBeenCalled();
  expect(h.admission.accepted).not.toHaveBeenCalled();
  expect(h.coordinator.admitManualCompact).not.toHaveBeenCalled();
});
it('rejects a new advertisement during the last permission wait before coalescing', async () => {
  const h = fixture();
  h.deps.waitForLowerPermission = async () => h.notify();
  await expect(h.send()).rejects.toMatchObject({
    errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
  });
  expect(h.coordinator.admitManualCompact).not.toHaveBeenCalled();
  expect(h.prompt).not.toHaveBeenCalled();
  expect(h.admission.accepted).not.toHaveBeenCalled();
  expect(h.detach).toHaveBeenCalledTimes(1);
});

it('settles a coalesced native compact before admission', async () => {
  const h = fixture();
  h.coordinator.admitManualCompact.mockReturnValue({
    decision: { action: 'coalesced' },
    reservationId: '1',
  });
  await expect(h.send()).rejects.toThrow();
  expect(h.prompt).not.toHaveBeenCalled();
  expect(h.admission.accepted).not.toHaveBeenCalled();
});
it('releases native reservation on final runtime refusal', async () => {
  const h = fixture();
  h.prompt.mockRejectedValue(new Error('declined'));
  await expect(h.send()).rejects.toThrow('declined');
  expect(h.coordinator.releaseManualReservation).toHaveBeenCalledTimes(1);
  expect(h.admission.accepted).not.toHaveBeenCalled();
});
