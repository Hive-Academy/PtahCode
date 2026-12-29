import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, LoggingService, VSCodeService } from '@ptah-extension/core';
import {
  createMockRpcService,
  rpcError,
  rpcSuccess,
  type MockRpcService,
} from '@ptah-extension/core/testing';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { RemoteAccessStore } from './remote-access.store';
import { DUMMY_CODE, makeStatus } from './testing/remote-access-status.fixture';

describe('RemoteAccessStore', () => {
  let rpc: MockRpcService;
  let warn: jest.Mock;

  function create(isRemoteClient = false): RemoteAccessStore {
    rpc = createMockRpcService();
    warn = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: rpc },
        { provide: VSCodeService, useValue: { isElectron: true, isRemoteClient } },
        { provide: LoggingService, useValue: { warn, error: jest.fn(), info: jest.fn(), debug: jest.fn() } },
      ],
    });
    return TestBed.inject(RemoteAccessStore);
  }

  afterEach(() => TestBed.resetTestingModule());

  it('handles exactly the three remoteAccess pushes', () => {
    expect(create().handledMessageTypes).toEqual([
      MESSAGE_TYPES.REMOTE_ACCESS_STATUS_CHANGED,
      MESSAGE_TYPES.REMOTE_ACCESS_DEVICE_PAIRED,
      MESSAGE_TYPES.REMOTE_ACCESS_PAIRING_CODE_ENDED,
    ]);
  });

  it('loads the status and applies status pushes', async () => {
    const store = create();
    rpc.call.mockResolvedValue(rpcSuccess(makeStatus({ revision: 4 })));
    await store.refresh();
    expect(rpc.call).toHaveBeenCalledWith('remoteAccess:getStatus', {}, { timeout: 10_000 });
    expect(store.status()?.revision).toBe(4);
    expect(store.load()).toBe('ready');

    store.handleMessage({
      type: MESSAGE_TYPES.REMOTE_ACCESS_STATUS_CHANGED,
      payload: makeStatus({ revision: 5, counts: { connectedSockets: 1, pairedDevices: 2 } }),
    });
    expect(store.status()?.counts.pairedDevices).toBe(2);
  });

  it('keeps a push that arrived while getStatus was in flight', async () => {
    const store = create();
    type CallResult = Awaited<ReturnType<MockRpcService['call']>>;
    let answer: (value: CallResult) => void = () => undefined;
    rpc.call.mockImplementation(
      () =>
        new Promise<CallResult>((resolve) => {
          answer = resolve;
        }),
    );
    const pending = store.refresh();
    store.handleMessage({
      type: MESSAGE_TYPES.REMOTE_ACCESS_STATUS_CHANGED,
      payload: makeStatus({ revision: 9 }),
    });
    answer(rpcSuccess(makeStatus({ revision: 8 })) as CallResult);
    await pending;
    expect(store.status()?.revision).toBe(9);
  });

  it('reports a read failure as the L1 state and logs no detail', async () => {
    const store = create();
    rpc.call.mockResolvedValue(rpcError('host detail /secret/path'));
    await store.refresh();
    expect(store.load()).toBe('error');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('/secret/path');
  });

  it('turns devicePaired into the U5 toast and tells a repeated label apart', () => {
    const store = create();
    store.handleMessage({ type: MESSAGE_TYPES.REMOTE_ACCESS_DEVICE_PAIRED, payload: { label: 'My phone' } });
    const first = store.toast();
    expect(first?.message).toBe('New device paired: My phone');
    store.handleMessage({ type: MESSAGE_TYPES.REMOTE_ACCESS_DEVICE_PAIRED, payload: { label: 'My phone' } });
    expect(store.toast()?.id).not.toBe(first?.id);
    store.dismissToast(first?.id ?? -1);
    expect(store.toast()).not.toBeNull();
    store.dismissToast(store.toast()?.id ?? -1);
    expect(store.toast()).toBeNull();
  });

  it('records pairingCodeEnded with a sequence number and ignores unknown reasons', () => {
    const store = create();
    store.handleMessage({ type: MESSAGE_TYPES.REMOTE_ACCESS_PAIRING_CODE_ENDED, payload: { reason: 'expired' } });
    store.handleMessage({ type: MESSAGE_TYPES.REMOTE_ACCESS_PAIRING_CODE_ENDED, payload: { reason: 'bogus' } });
    expect(store.pairingEnded()).toEqual({ seq: 1, reason: 'expired' });
  });

  it('hands the pairing code to the caller only: no signal and no log holds it (design 4.3)', async () => {
    const store = create();
    rpc.call.mockResolvedValue(
      rpcSuccess({ ok: true, code: DUMMY_CODE, expiresAt: Date.now() + 300_000, kind: 'tailnet', url: 'https://x.ts.net:8443' }),
    );
    const reply = await store.createPairingCode('tailnet');
    expect(reply?.ok && reply.code).toBe(DUMMY_CODE);
    const held = JSON.stringify([store.status(), store.toast(), store.pairingEnded(), store.lastPairedLabel()]);
    expect(held).not.toContain(DUMMY_CODE);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(DUMMY_CODE);
  });

  it('sends the reset flag only for the unreadable store replacement', async () => {
    const store = create();
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true }));
    await store.signOutAllDevices();
    await store.signOutAllDevices(true);
    expect(rpc.call).toHaveBeenNthCalledWith(1, 'remoteAccess:signOutAllDevices', {}, { timeout: 10_000 });
    expect(rpc.call).toHaveBeenNthCalledWith(
      2,
      'remoteAccess:signOutAllDevices',
      { resetUnreadableStore: true },
      { timeout: 10_000 },
    );
  });

  it('returns null and logs only the error type when the call throws', async () => {
    const store = create();
    rpc.call.mockRejectedValue(new TypeError('socket closed: token abc'));
    expect(await store.enable()).toBeNull();
    expect(warn).toHaveBeenCalledWith('RemoteAccessStore', 'remoteAccess:enable threw', {
      errorType: 'TypeError',
    });
  });

  it('is inert in a remote client: no RPC call and every push ignored (R-P1-31)', async () => {
    const store = create(true);
    await store.refresh();
    expect(await store.createPairingCode('tailnet')).toBeNull();
    expect(await store.signOutAllDevices()).toBeNull();
    store.handleMessage({ type: MESSAGE_TYPES.REMOTE_ACCESS_STATUS_CHANGED, payload: makeStatus() });
    store.handleMessage({ type: MESSAGE_TYPES.REMOTE_ACCESS_DEVICE_PAIRED, payload: { label: 'Phone' } });
    expect(rpc.call).not.toHaveBeenCalled();
    expect(store.status()).toBeNull();
    expect(store.toast()).toBeNull();
  });
});
