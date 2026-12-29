import { TestBed } from '@angular/core/testing';
import { RpcResult } from '@ptah-extension/core';
import {
  MESSAGE_TYPES,
  type MachineDraft,
  type MachineSecurityProfile,
  type MachineSecurityState,
  type MachineSummary,
  type MachinesHostKeyObserveResult,
  type MachinesInventoryResult,
  type MachinesListResult,
  type MachinesProfilePairResult,
  type MachinesStoragePreflightResult,
  type MachinesTunnelCleanupResult,
  type MachinesTunnelInstallResult,
  type MachinesEventPayload,
  type MachinesSessionAttachResult,
  type MachinesStatePayload,
  type RpcUserErrorCode,
} from '@ptah-extension/shared';
import { MachinesApi } from './machines-api';
import { MachinesFeed } from './machines-feed';
import { MachinesStore, type RemoteSessionView } from './machines-store';
import { toTranscriptEvents } from './transcript-events';
import {
  HISTORY_MESSAGE,
  LIVE_MESSAGE,
  MACHINE_ID,
  SESSION_ID,
  baseline,
  chunk,
  referenceLog,
} from './testing/machines-fixtures';

const HORUS: MachineSummary = {
  machineId: MACHINE_ID,
  alias: 'horus',
  displayName: 'Horus',
  state: 'connected',
  lastSeenAt: 100,
};

const ok = <T>(data: T): RpcResult<T> => new RpcResult(true, data);
const fail = <T>(error: string, code?: RpcUserErrorCode): RpcResult<T> =>
  new RpcResult<T>(false, undefined, error, code);

const logAttach = (
  fromSeq: number,
  headSeq: number,
  epoch = 'e1',
): RpcResult<MachinesSessionAttachResult> =>
  ok({ mode: 'log', epoch, fromSeq, headSeq });

/** Let pending promise callbacks (RPC answers) run. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setup() {
  TestBed.resetTestingModule();
  const api = {
    list: jest.fn().mockResolvedValue(ok({ machines: [HORUS] })),
    workspaces: jest.fn().mockResolvedValue(
      ok({
        workspaces: [{ workspaceId: 'w1', name: 'app', path: '/srv/app' }],
      }),
    ),
    sessions: jest.fn().mockResolvedValue(
      ok({
        sessions: [
          {
            sessionId: SESSION_ID,
            title: 'Fix bug',
            state: 'running',
            updatedAt: 1,
            provider: 'claude',
            logged: true,
          },
        ],
      }),
    ),
    attach: jest.fn().mockResolvedValue(logAttach(1, 0)),
    replay: jest.fn().mockResolvedValue(fail('no replay expected')),
    detach: jest.fn().mockResolvedValue(ok({ detached: true })),
    continue: jest.fn().mockResolvedValue(ok({ turnId: 't2' })),
    stop: jest.fn().mockResolvedValue(ok({ stopped: true })),
    respondPermission: jest.fn().mockResolvedValue(ok({ applied: true })),
    draftCreate: jest.fn(),
    draftUpdate: jest.fn(),
    draftSave: jest.fn(),
    draftCancel: jest.fn().mockResolvedValue(ok({ status: 'not-needed' })),
    hostKeyObserve: jest.fn(),
    hostKeyConfirm: jest.fn(),
    profileApply: jest.fn(),
    tunnelInstall: jest.fn(),
    tunnelCleanup: jest.fn(),
    inventory: jest.fn(),
    storagePreflight: jest.fn(),
    pairViaSsh: jest.fn(),
    pair: jest.fn(),
    remove: jest.fn(),
  };
  TestBed.configureTestingModule({
    providers: [{ provide: MachinesApi, useValue: api }],
  });
  const store = TestBed.inject(MachinesStore);
  const feed = TestBed.inject(MachinesFeed);
  const push = (event: MachinesEventPayload): void =>
    feed.handleMessage({ type: MESSAGE_TYPES.MACHINES_EVENT, payload: event });
  const pushAll = (events: readonly MachinesEventPayload[]): void =>
    events.forEach(push);
  const pushState = (state: Omit<MachinesStatePayload, 'machineId'>): void =>
    feed.handleMessage({
      type: MESSAGE_TYPES.MACHINES_STATE,
      payload: { machineId: MACHINE_ID, ...state },
    });
  const view = (): RemoteSessionView | null =>
    store.sessionView(MACHINE_ID, SESSION_ID)();
  return { api, store, push, pushAll, pushState, view };
}

async function openedSession() {
  const ctx = setup();
  await ctx.store.loadMachines();
  await ctx.store.openSession(MACHINE_ID, SESSION_ID);
  return ctx;
}

/** The view a client that never disconnected ends with. */
async function referenceView(): Promise<RemoteSessionView | null> {
  const { pushAll, view } = await openedSession();
  pushAll(referenceLog());
  return view();
}

describe('MachinesStore', () => {
  it('4.2: duplicates and a gap across a reconnect render equal to no disconnect', async () => {
    const expected = await referenceView();
    const log = referenceLog();
    const { api, push, pushAll, pushState, view } = await openedSession();

    pushAll(log.slice(0, 5)); // seq 1..5
    pushState({ state: 'offline', nextRetryAt: 500 });
    // seq 6 and 7 are lost while the link is down.
    pushState({ state: 'reconnecting' });
    pushState({ state: 'connected', lastSeenAt: 600 });
    // Electron main re-attached from its own older cursor (3): duplicates.
    pushAll(log.slice(3, 7)); // seq 4..7
    // A live event overtakes seq 8: a gap.
    api.replay.mockResolvedValueOnce(logAttach(8, 9));
    push(log[8]); // seq 9
    expect(view()?.catchingUp).toBe(true);
    expect(api.replay).toHaveBeenCalledWith(MACHINE_ID, SESSION_ID, 7);
    await flush();
    pushAll([log[7], log[8], log[9]]); // seq 8, 9 again, 10

    expect(expected?.last).toBe(10);
    expect(view()).toEqual(expected);
    expect(view()?.catchingUp).toBe(false);
  });

  it('4.2: a failed re-attach in main makes the store replay from its cursor', async () => {
    const expected = await referenceView();
    const log = referenceLog();
    const { api, pushAll, pushState, view } = await openedSession();
    api.replay.mockResolvedValue(logAttach(6, 10));

    pushAll(log.slice(0, 5));
    pushState({ state: 'offline' });
    pushState({ state: 'connected', reason: 'session-reattach-failed' });
    expect(api.replay).toHaveBeenCalledWith(MACHINE_ID, SESSION_ID, 5);
    await flush();
    pushAll(log.slice(3)); // seq 4..10, 4 and 5 duplicates

    expect(view()).toEqual(expected);
  });

  it('re-attaches a session opened while offline once the machine reconnects', async () => {
    const { api, store, pushState, view } = setup();
    await store.loadMachines();
    pushState({ state: 'offline' });
    api.attach.mockResolvedValueOnce(fail('Horus is offline'));
    await store.openSession(MACHINE_ID, SESSION_ID);
    expect(view()?.error?.message).toBe('Horus is offline');
    await expect(
      store.sendPrompt(MACHINE_ID, SESSION_ID, 'hi'),
    ).resolves.toEqual({ ok: false, refused: 'not-open' });

    pushState({ state: 'connected' });
    expect(api.attach).toHaveBeenCalledTimes(2);
    await flush();
    expect(view()?.error).toBeNull();
    await expect(
      store.sendPrompt(MACHINE_ID, SESSION_ID, 'hi'),
    ).resolves.toEqual({ ok: true, value: undefined });
  });

  it('applies connection and session changes from a push with an older security revision', async () => {
    const { api, store, pushState, view } = await securitySetup();
    pushState({
      state: 'reconnecting',
      nextRetryAt: 120,
      lastSeenAt: 110,
      security: { ...SECURITY, revision: 3, trust: 'changed' },
    });
    expect(store.machine(MACHINE_ID)()).toMatchObject({
      state: 'reconnecting',
      nextRetryAt: 120,
      lastSeenAt: 110,
      security: SECURITY,
    });
    api.attach.mockResolvedValueOnce(fail('Horus is offline'));
    await store.openSession(MACHINE_ID, SESSION_ID);

    pushState({
      state: 'connected',
      reason: 'session-reattach-failed',
      security: { ...SECURITY, revision: 3 },
    });
    expect(api.attach).toHaveBeenCalledTimes(2);
    await flush();
    expect(view()?.error).toBeNull();
    expect(store.machine(MACHINE_ID)()).toMatchObject({
      state: 'connected',
      reason: 'session-reattach-failed',
      security: SECURITY,
    });
  });

  it('a failed attach while connected does not attach again until a reconnect', async () => {
    const { api, store, pushState } = setup();
    await store.loadMachines();
    pushState({ state: 'offline' });
    api.attach.mockResolvedValue(fail('refused'));
    await store.openSession(MACHINE_ID, SESSION_ID);
    pushState({ state: 'connected' });
    await flush();
    expect(api.attach).toHaveBeenCalledTimes(2);

    // Still detached while connected: further pushes start no attach.
    pushState({ state: 'connected', lastSeenAt: 700 });
    pushState({ state: 'connected', reason: 'session-reattach-failed' });
    await flush();
    expect(api.attach).toHaveBeenCalledTimes(2);
    expect(api.replay).not.toHaveBeenCalled();

    // The next reconnect tries once more.
    pushState({ state: 'offline' });
    pushState({ state: 'connected' });
    await flush();
    expect(api.attach).toHaveBeenCalledTimes(3);
  });

  it('A5: history and live events of the same message are idempotent', async () => {
    const { pushAll, view } = await openedSession();
    pushAll([
      baseline(1, HISTORY_MESSAGE),
      ...LIVE_MESSAGE.map((event, index) => chunk(index + 2, event)),
    ]);
    expect(view()?.last).toBe(LIVE_MESSAGE.length + 1);
    expect(view()?.events).toEqual(toTranscriptEvents(HISTORY_MESSAGE));
  });

  it('a new epoch resets the session cursor and replays from 0', async () => {
    const { api, pushAll, view } = await openedSession();
    api.replay.mockResolvedValue(logAttach(1, 4, 'e2'));
    pushAll(referenceLog());
    pushAll([referenceLog('e2')[3]]); // seq 4 of e2
    expect(view()?.epoch).toBe('e2');
    expect(view()?.events).toEqual([]);
    expect(api.replay).toHaveBeenCalledWith(MACHINE_ID, SESSION_ID, 0);
    await flush();
    pushAll(referenceLog('e2').slice(0, 3));
    expect(view()?.last).toBe(4);
  });

  it('a machine going offline never marks its sessions failed', async () => {
    const { api, store, pushAll, pushState, view } = await openedSession();
    await store.loadWorkspaces(MACHINE_ID);
    await store.loadSessions(MACHINE_ID, 'w1');
    pushAll(referenceLog().slice(0, 7)); // mid-turn, permission pending
    const before = view();

    pushState({ state: 'offline', nextRetryAt: 900 });

    const after = view();
    expect(after?.stale).toBe(true);
    expect(after?.machineState).toBe('offline');
    expect(after?.turnId).toBe('t1');
    expect(after?.events).toBe(before?.events);
    expect(after?.pendingPermissions).toEqual(before?.pendingPermissions);
    expect(store.sessionsByWorkspace(MACHINE_ID)()[0].sessions[0].state).toBe(
      'running',
    );
    expect(store.machine(MACHINE_ID)()).toMatchObject({
      state: 'offline',
      nextRetryAt: 900,
      lastSeenAt: 100,
    });
    expect(store.pendingApprovalCount()).toBe(1);
    expect(api.replay).not.toHaveBeenCalled();
    await expect(
      store.sendPrompt(MACHINE_ID, SESSION_ID, 'hi'),
    ).resolves.toEqual({ ok: false, refused: 'not-connected' });
  });

  it('a waiting approval carries the answer mode of its session', async () => {
    const { api, store, pushAll } = await openedSession();
    pushAll(referenceLog().slice(0, 7)); // mid-turn, permission pending
    const waiting = () =>
      store.pendingApprovalRequestsByMachine().get(MACHINE_ID) ?? [];

    expect(waiting()).toHaveLength(1);
    expect(waiting()[0]).toMatchObject({
      sessionId: SESSION_ID,
      mode: 'answerable',
    });

    // The lock check failed: the request is from a cached view now.
    api.continue.mockResolvedValue(
      fail('Lock unavailable', 'SESSION_DRIVER_LOCK_UNAVAILABLE'),
    );
    await store.sendPrompt(MACHINE_ID, SESSION_ID, 'hi');
    expect(waiting()).toHaveLength(1);
    expect(waiting()[0].mode).toBe('cached');
    await expect(
      store.respondPermission(
        MACHINE_ID,
        SESSION_ID,
        waiting()[0].request.id,
        'allow',
      ),
    ).resolves.toEqual({ ok: false, refused: 'watch-only' });
    expect(api.respondPermission).not.toHaveBeenCalled();
  });

  it('keeps the machine state reason from the push', async () => {
    const { store, pushState } = setup();
    await store.loadMachines();
    pushState({ state: 'unpaired', reason: 'worker-identity-changed' });
    expect(store.machine(MACHINE_ID)()?.reason).toBe('worker-identity-changed');
    pushState({ state: 'connected' });
    expect(store.machine(MACHINE_ID)()?.reason).toBeUndefined();
  });

  describe('watch-only (design 4.9, Q1 (a))', () => {
    it('a snapshot attach shows the saved transcript and refuses every action', async () => {
      const ctx = setup();
      ctx.api.attach.mockResolvedValue(
        ok({
          mode: 'snapshot',
          events: HISTORY_MESSAGE,
          live: false,
          drivenBy: 'Horus keyboard',
        }),
      );
      await ctx.store.loadMachines();
      await ctx.store.openSession(MACHINE_ID, SESSION_ID);
      ctx.pushAll(referenceLog());

      expect(ctx.view()).toMatchObject({
        mode: 'snapshot',
        watchOnly: true,
        drivenBy: 'Horus keyboard',
        events: toTranscriptEvents(HISTORY_MESSAGE),
      });
      const refused = { ok: false, refused: 'watch-only' };
      await expect(
        ctx.store.sendPrompt(MACHINE_ID, SESSION_ID, 'hi'),
      ).resolves.toEqual(refused);
      await expect(
        ctx.store.stopSession(MACHINE_ID, SESSION_ID),
      ).resolves.toEqual(refused);
      await expect(
        ctx.store.respondPermission(MACHINE_ID, SESSION_ID, 'p1', 'allow'),
      ).resolves.toEqual(refused);
      expect(ctx.api.continue).not.toHaveBeenCalled();
      expect(ctx.api.stop).not.toHaveBeenCalled();
      expect(ctx.api.respondPermission).not.toHaveBeenCalled();
    });

    it('a send refused with SESSION_DRIVEN_ELSEWHERE re-attaches to show the holder', async () => {
      const ctx = await openedSession();
      ctx.api.continue.mockResolvedValue(
        fail('Driven elsewhere', 'SESSION_DRIVEN_ELSEWHERE'),
      );
      ctx.api.attach.mockResolvedValue(
        ok({ mode: 'snapshot', events: [], live: false, drivenBy: 'CLI' }),
      );
      const outcome = await ctx.store.sendPrompt(MACHINE_ID, SESSION_ID, 'hi');
      await flush();
      expect(outcome).toMatchObject({
        ok: false,
        error: { code: 'SESSION_DRIVEN_ELSEWHERE' },
      });
      expect(ctx.api.attach).toHaveBeenCalledTimes(2);
      expect(ctx.view()).toMatchObject({ watchOnly: true, drivenBy: 'CLI' });
    });

    it('a lock check failure is watch-only and keeps the cached transcript', async () => {
      const ctx = await openedSession();
      ctx.pushAll(referenceLog());
      const cached = ctx.view()?.events;
      ctx.api.attach.mockResolvedValue(
        fail('lock', 'SESSION_DRIVER_LOCK_UNAVAILABLE'),
      );
      await ctx.store.openSession(MACHINE_ID, SESSION_ID);
      expect(ctx.view()).toMatchObject({
        lockUnavailable: true,
        watchOnly: true,
        drivenBy: null,
      });
      expect(ctx.view()?.events).toBe(cached);

      // Refresh succeeds: the session is available again.
      ctx.api.attach.mockResolvedValue(logAttach(1, 10));
      await ctx.store.openSession(MACHINE_ID, SESSION_ID);
      expect(ctx.view()).toMatchObject({
        lockUnavailable: false,
        watchOnly: false,
      });
    });
  });

  it('sends, stops and answers permissions on a live session', async () => {
    const { api, store } = await openedSession();
    await expect(
      store.sendPrompt(MACHINE_ID, SESSION_ID, 'hi'),
    ).resolves.toEqual({
      ok: true,
      value: undefined,
    });
    await store.stopSession(MACHINE_ID, SESSION_ID);
    await store.respondPermission(MACHINE_ID, SESSION_ID, 'p1', 'deny');
    expect(api.continue).toHaveBeenCalledWith(MACHINE_ID, SESSION_ID, 'hi');
    expect(api.stop).toHaveBeenCalledWith(MACHINE_ID, SESSION_ID);
    expect(api.respondPermission).toHaveBeenCalledWith({
      machineId: MACHINE_ID,
      sessionId: SESSION_ID,
      requestId: 'p1',
      decision: 'deny',
    });
  });

  it('ignores an attach answer superseded by a newer one', async () => {
    const ctx = setup();
    await ctx.store.loadMachines();
    let answerFirst: (
      value: RpcResult<MachinesSessionAttachResult>,
    ) => void = () => undefined;
    ctx.api.attach.mockReturnValueOnce(
      new Promise((resolve) => {
        answerFirst = resolve;
      }),
    );
    const first = ctx.store.openSession(MACHINE_ID, SESSION_ID);
    ctx.api.attach.mockResolvedValueOnce(
      ok({ mode: 'snapshot', events: [], live: false }),
    );
    await ctx.store.openSession(MACHINE_ID, SESSION_ID);
    answerFirst(logAttach(1, 0));
    await first;
    expect(ctx.view()?.mode).toBe('snapshot');
  });

  it('closing a session detaches and drops its events', async () => {
    const { api, store, push, view } = await openedSession();
    await store.closeSession(MACHINE_ID, SESSION_ID);
    push(referenceLog()[0]);
    expect(view()).toBeNull();
    expect(api.detach).toHaveBeenCalledWith(MACHINE_ID, SESSION_ID);
  });
});

const SECURITY_PROFILE: MachineSecurityProfile = {
  preset: 'remote-vps',
  overrides: {},
};
const EDITOR_FINGERPRINT = 'SHA256:' + 'A'.repeat(43);
const STRICT_PROFILE: MachineSecurityProfile = {
  preset: 'strict',
  overrides: {},
};
function editorObservation(
  observationId: string,
): MachinesHostKeyObserveResult {
  return {
    status: 'observed',
    observationId,
    fingerprint: EDITOR_FINGERPRINT,
    host: 'horus',
    port: 22,
  };
}
const SECURITY: MachineSecurityState = {
  revision: 4,
  profileState: 'configured',
  profile: SECURITY_PROFILE,
  pairing: 'paired',
  trust: 'verified',
  tunnel: 'verified',
  keyring: 'available',
  credentialStorage: 'keyring',
};
const STORAGE: MachinesStoragePreflightResult = {
  keyring: 'available',
  credentialStorage: 'keyring',
  decision: 'allowed',
};
const DRAFT: MachineDraft = {
  draftId: 'd1',
  revision: 0,
  alias: 'new-alias',
  profile: SECURITY_PROFILE,
};
const VERIFIED: MachinesTunnelInstallResult = {
  status: 'verified',
  operationId: 'install-1',
  checks: {
    workerForward: true,
    shellDenied: true,
    commandDenied: true,
    subsystemDenied: true,
    reverseForwardDenied: true,
    otherDestinationDenied: true,
  },
};

function deferredResult<T>() {
  let resolve!: (result: RpcResult<T>) => void;
  const promise = new Promise<RpcResult<T>>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function securitySetup() {
  const ctx = setup();
  ctx.api.list.mockResolvedValue(
    ok({
      machines: [
        { ...HORUS, security: SECURITY },
        {
          machineId: 'other',
          alias: 'other',
          displayName: 'Other',
          state: 'offline',
          security: SECURITY,
        },
      ],
    }),
  );
  await ctx.store.loadMachines();
  return ctx;
}

describe('MachinesStore security flows', () => {
  it('keeps the newest revision and represents the four states and current grant independently', async () => {
    const { store, api, pushState } = await securitySetup();
    await store.loadWorkspaces(MACHINE_ID);
    const view = store.machineSecurity(MACHINE_ID);
    pushState({
      state: 'connected',
      security: { ...SECURITY, revision: 8, trust: 'changed' },
    });
    pushState({ state: 'connected', security: { ...SECURITY, revision: 7 } });
    api.list.mockResolvedValueOnce(
      ok({ machines: [{ ...HORUS, security: SECURITY }] }),
    );
    await store.loadMachines();

    expect(view()).toMatchObject({
      revision: 8,
      connectivity: 'blocked',
      hostTrust: 'changed',
      tunnelKey: 'verified',
      credentialStorage: { protection: 'keyring', keyring: 'available' },
      currentGrant: [{ workspaceId: 'w1' }],
    });
    pushState({ state: 'reconnecting' });
    expect(view()?.revision).toBe(8);
    expect(view()?.hostTrust).toBe('changed');
  });

  it('keeps a same-revision push that arrived during a list request and accepts fresh list metadata', async () => {
    const { store, api, pushState } = await securitySetup();
    const pending = deferredResult<MachinesListResult>();
    api.list.mockReturnValueOnce(pending.promise);
    const request = store.loadMachines();
    pushState({ state: 'reconnecting', security: SECURITY });
    pending.resolve(ok({ machines: [{ ...HORUS, security: SECURITY }] }));
    await request;
    expect(store.machine(MACHINE_ID)()?.state).toBe('reconnecting');

    api.list.mockResolvedValueOnce(
      ok({
        machines: [
          { ...HORUS, displayName: 'Worker name', security: SECURITY },
        ],
      }),
    );
    await store.loadMachines();
    expect(store.machine(MACHINE_ID)()?.displayName).toBe('Worker name');
  });

  it('GA19 binds a single storage flight and focus intent to its originating machine and generation', async () => {
    const { store, api } = await securitySetup();
    const old = deferredResult<MachinesStoragePreflightResult>();
    const current = deferredResult<MachinesStoragePreflightResult>();
    api.storagePreflight
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise);
    expect(store.openSecurityFlow({ kind: 'fix', machineId: MACHINE_ID })).toBe(
      true,
    );
    const first = store.checkSecurityStorage();
    expect(store.checkSecurityStorage()).toBe(first);
    expect(api.storagePreflight).toHaveBeenCalledTimes(1);

    store.openSecurityFlow({ kind: 'fix', machineId: 'other' });
    const second = store.checkSecurityStorage();
    expect(api.storagePreflight.mock.calls).toEqual([
      [{ machineId: MACHINE_ID, revision: 4 }],
      [{ machineId: 'other', revision: 4 }],
    ]);
    current.resolve(ok(STORAGE));
    await second;
    const intent = store.securityFocusIntent();
    expect(intent).toMatchObject({
      machineId: 'other',
      target: 'storage-result',
    });

    old.resolve(
      ok({ ...STORAGE, keyring: 'unavailable', decision: 'blocked' }),
    );
    await expect(first).resolves.toEqual({ ok: false, refused: 'stale' });
    expect(store.securityFlow()?.storage).toEqual(STORAGE);
    expect(store.securityFocusIntent()).toBe(intent);
    if (!intent) throw new Error('Expected a focus intent');
    expect(store.consumeSecurityFocus(intent)).toBe(true);
    expect(store.consumeSecurityFocus(intent)).toBe(false);
  });

  it('clears focus on recheck and ignores storage replies from an older machine revision', async () => {
    const { store, api, pushState } = await securitySetup();
    store.openSecurityFlow({ kind: 'fix', machineId: MACHINE_ID });
    api.storagePreflight.mockResolvedValueOnce(ok(STORAGE));
    await store.checkSecurityStorage();
    const previous = store.securityFocusIntent();
    const pending = deferredResult<MachinesStoragePreflightResult>();
    api.storagePreflight.mockReturnValueOnce(pending.promise);
    const request = store.checkSecurityStorage();
    expect(store.securityFocusIntent()).toBeNull();
    pushState({ state: 'offline', security: { ...SECURITY, revision: 5 } });
    pending.resolve(ok(STORAGE));
    await expect(request).resolves.toEqual({ ok: false, refused: 'stale' });
    expect(store.securityFlow()?.storage).toBeNull();
    expect(store.securityFocusIntent()).toBeNull();
    if (!previous) throw new Error('Expected a focus intent');
    expect(store.consumeSecurityFocus(previous)).toBe(false);
  });

  it('ignores inventory from an edited draft and rejects a mismatched reply for the current draft', async () => {
    const { store, api } = await securitySetup();
    store.openSecurityFlow({ kind: 'add' });
    api.draftCreate.mockResolvedValueOnce(ok(DRAFT));
    await store.prepareSecurityDraft(DRAFT.alias, SECURITY_PROFILE);
    const inventory = deferredResult<MachinesInventoryResult>();
    api.inventory.mockReturnValueOnce(inventory.promise);
    const request = store.loadSecurityInventory();
    const edited = { ...DRAFT, revision: 1, alias: 'edited' };
    api.draftUpdate.mockResolvedValueOnce(ok(edited));
    await store.prepareSecurityDraft(edited.alias, SECURITY_PROFILE);

    inventory.resolve(
      ok({ status: 'unavailable', draftId: DRAFT.draftId, revision: 0 }),
    );
    await expect(request).resolves.toEqual({ ok: false, refused: 'stale' });
    expect(store.securityFlow()?.draft).toEqual(edited);
    api.inventory.mockResolvedValueOnce(
      ok({ status: 'stale', draftId: 'other-draft', revision: 1 }),
    );
    await expect(store.loadSecurityInventory()).resolves.toEqual({
      ok: false,
      refused: 'stale',
    });
    expect(store.securityFlow()?.workspaces.inventory).toBeNull();
  });

  it('GA14 rolls back the original revision and operation before changing the alias', async () => {
    const { store, api } = await securitySetup();
    store.openSecurityFlow({ kind: 'add' });
    api.draftCreate.mockResolvedValueOnce(ok(DRAFT));
    await store.prepareSecurityDraft(DRAFT.alias, SECURITY_PROFILE);
    api.tunnelInstall.mockResolvedValueOnce(ok(VERIFIED));
    await store.installSecurityTunnel();
    api.tunnelCleanup.mockResolvedValueOnce(ok({ status: 'removed' }));
    api.draftUpdate.mockResolvedValueOnce(
      ok({ ...DRAFT, revision: 1, alias: 'edited' }),
    );
    await store.prepareSecurityDraft('edited', SECURITY_PROFILE);
    expect(api.tunnelCleanup).toHaveBeenCalledWith({
      target: { draftId: DRAFT.draftId, revision: 0 },
      operationId: 'install-1',
    });
    expect(api.tunnelCleanup.mock.invocationCallOrder[0]).toBeLessThan(
      api.draftUpdate.mock.invocationCallOrder[0],
    );
    expect(store.securityFlow()?.tunnel.installed).toBeNull();
    expect(store.securityFlow()?.alias).toBe('edited');
  });

  it('GA12 blocks draft save and enrollment while tunnel cleanup is pending', async () => {
    const { store, api, pushState } = await securitySetup();
    pushState({
      state: 'unpaired',
      security: { ...SECURITY, tunnel: 'not-hardened' },
    });
    store.openSecurityFlow({ kind: 'repair', machineId: MACHINE_ID });
    api.draftCreate.mockResolvedValueOnce(
      ok({ ...DRAFT, alias: HORUS.alias, machineId: MACHINE_ID }),
    );
    await store.prepareSecurityDraft(HORUS.alias, SECURITY_PROFILE);
    api.storagePreflight.mockResolvedValueOnce(ok(STORAGE));
    await store.checkSecurityStorage();
    expect(
      store.setSecurityWorkspaceSelection({
        mode: 'selected',
        workspaceIds: ['ws_0123456789ab'],
      }),
    ).toBe(true);
    const cleanup = { status: 'pending', operationId: 'remaining' } as const;
    api.tunnelInstall.mockResolvedValueOnce(
      ok({ status: 'failed', reason: 'rollback-failed', cleanup }),
    );
    await store.installSecurityTunnel();

    await expect(store.enroll('ssh')).resolves.toEqual({
      ok: false,
      refused: 'blocked',
    });
    await expect(store.saveSecurityDraft()).resolves.toEqual({
      ok: false,
      refused: 'blocked',
    });
    expect(api.pairViaSsh).not.toHaveBeenCalled();
    expect(api.draftSave).not.toHaveBeenCalled();
    expect(store.pendingTunnelCleanup().get('remaining')?.outcome).toEqual(
      cleanup,
    );
  });

  it('GA13 skips an already verified tunnel in locked repair without replacing it', async () => {
    const { store, api } = await securitySetup();
    store.openSecurityFlow({ kind: 'repair', machineId: MACHINE_ID });
    api.draftCreate.mockResolvedValueOnce(
      ok({ ...DRAFT, alias: HORUS.alias, machineId: MACHINE_ID }),
    );
    await store.prepareSecurityDraft(HORUS.alias, SECURITY_PROFILE);
    expect(store.skipSecurityTunnel()).toBe(true);
    await expect(store.installSecurityTunnel()).resolves.toEqual({
      ok: false,
      refused: 'blocked',
    });
    await store.closeSecurityFlow();
    expect(api.tunnelInstall).not.toHaveBeenCalled();
    expect(api.tunnelCleanup).not.toHaveBeenCalled();
    expect(store.machineSecurity(MACHINE_ID)()?.tunnelKey).toBe('verified');
  });

  it('cancels the original draft while installation is outstanding and tracks pending cleanup outside the flow', async () => {
    const { store, api } = await securitySetup();
    store.openSecurityFlow({ kind: 'add' });
    api.draftCreate.mockResolvedValueOnce(ok(DRAFT));
    await store.prepareSecurityDraft(DRAFT.alias, SECURITY_PROFILE);
    const install = deferredResult<MachinesTunnelInstallResult>();
    api.tunnelInstall.mockReturnValueOnce(install.promise);
    const request = store.installSecurityTunnel();
    const pending = { status: 'pending', operationId: 'install-1' } as const;
    api.draftCancel.mockResolvedValueOnce(ok(pending));
    await store.closeSecurityFlow();
    store.openSecurityFlow({ kind: 'fix', machineId: 'other' });
    install.resolve(ok(VERIFIED));
    await expect(request).resolves.toEqual({ ok: false, refused: 'stale' });
    expect(api.draftCancel).toHaveBeenCalledWith({
      draftId: 'd1',
      revision: 0,
    });
    expect(store.pendingTunnelCleanup().get('install-1')).toMatchObject({
      alias: DRAFT.alias,
      outcome: pending,
    });
    expect(store.securityFlow()?.tunnel.installed).toBeNull();
    expect(store.securityFocusIntent()).toBeNull();
  });

  it('keeps the draft until cancellation is confirmed and retries the same reference', async () => {
    const { store, api } = await securitySetup();
    store.openSecurityFlow({ kind: 'add' });
    api.draftCreate.mockResolvedValueOnce(ok(DRAFT));
    await store.prepareSecurityDraft(DRAFT.alias, SECURITY_PROFILE);
    const cancel = deferredResult<MachinesTunnelCleanupResult>();
    api.draftCancel.mockReturnValueOnce(cancel.promise);

    const first = store.closeSecurityFlow();
    expect(store.securityFlow()?.draft).toEqual(DRAFT);
    await expect(store.closeSecurityFlow()).resolves.toEqual({
      ok: false,
      refused: 'busy',
    });
    cancel.resolve(fail('request failed'));
    await expect(first).resolves.toMatchObject({
      ok: false,
      error: expect.any(Object),
    });
    expect(store.securityFlow()).toMatchObject({
      draft: DRAFT,
      draftCancelFailed: true,
    });
    expect(store.openSecurityFlow({ kind: 'fix', machineId: MACHINE_ID })).toBe(
      false,
    );

    await expect(store.closeSecurityFlow()).resolves.toMatchObject({
      ok: true,
    });
    expect(api.draftCancel.mock.calls).toEqual([
      [{ draftId: DRAFT.draftId, revision: DRAFT.revision }],
      [{ draftId: DRAFT.draftId, revision: DRAFT.revision }],
    ]);
    expect(store.securityFlow()).toBeNull();
  });

  it('refreshes a legacy row to obtain the revision for standard removal', async () => {
    const { store, api } = setup();
    await store.loadMachines();
    expect(store.machine(MACHINE_ID)()?.security).toBeUndefined();
    await expect(store.remove(MACHINE_ID)).resolves.toMatchObject({
      ok: false,
    });
    expect(api.remove).not.toHaveBeenCalled();

    api.list.mockResolvedValueOnce(
      ok({
        machines: [
          { ...HORUS, security: { ...SECURITY, profileState: 'legacy' } },
        ],
      }),
    );
    api.remove.mockResolvedValueOnce(
      ok({
        status: 'removed',
        hadCredential: false,
        revokedOnWorker: false,
        revokeAttempted: false,
        remoteRevocation: 'not-attempted',
        tunnelCleanup: { status: 'not-needed' },
      }),
    );

    await expect(store.remove(MACHINE_ID)).resolves.toMatchObject({ ok: true });
    expect(api.remove).toHaveBeenCalledWith({
      machineId: MACHINE_ID,
      mode: 'standard',
      revision: SECURITY.revision,
    });
    expect(store.machine(MACHINE_ID)()).toBeNull();
  });
});

describe('MachinesStore enrollment boundaries', () => {
  it.each(['current', 'retired'] as const)(
    'settles a paired reply behind a newer push only for a current flow (%s)',
    async (flowState) => {
      const { store, api, pushState } = await securitySetup();
      store.openSecurityFlow({ kind: 'repair', machineId: MACHINE_ID });
      api.draftCreate.mockResolvedValueOnce(
        ok({ ...DRAFT, alias: HORUS.alias, machineId: MACHINE_ID }),
      );
      await store.prepareSecurityDraft(HORUS.alias, SECURITY_PROFILE);
      api.storagePreflight.mockResolvedValueOnce(ok(STORAGE));
      await store.checkSecurityStorage();
      store.setSecurityWorkspaceSelection({
        mode: 'selected',
        workspaceIds: ['ws_0123456789ab'],
      });
      const reply = deferredResult<MachinesProfilePairResult>();
      api.pairViaSsh.mockReturnValueOnce(reply.promise);

      const pending = store.enroll('ssh');
      const paired = { ...SECURITY, revision: 5, pairing: 'paired' } as const;
      pushState({ state: 'connected', security: { ...paired, revision: 6 } });
      if (flowState === 'retired') {
        api.remove.mockResolvedValueOnce(
          ok({
            status: 'removed',
            tunnelCleanup: { status: 'not-needed' },
          }),
        );
        await store.remove(MACHINE_ID);
        store.openSecurityFlow({ kind: 'fix', machineId: 'other' });
      }
      reply.resolve(
        ok({ status: 'paired', machine: { ...HORUS, security: paired } }),
      );

      if (flowState === 'current') {
        await expect(pending).resolves.toMatchObject({ ok: true });
        expect(store.securityFlow()?.pairing?.status).toBe('paired');
        expect(store.securityFlow()?.summary?.security?.revision).toBe(6);
        expect(store.machine(MACHINE_ID)()?.security?.revision).toBe(6);
      } else {
        await expect(pending).resolves.toEqual({ ok: false, refused: 'stale' });
        expect(store.securityFlow()).toMatchObject({
          machineId: 'other',
          summary: null,
          pairing: null,
        });
        expect(store.machine(MACHINE_ID)()).toBeNull();
      }
    },
  );
  it('sends the prepared revision, draft and selection through the correct API branch', async () => {
    const { store, api } = await securitySetup();
    store.openSecurityFlow({ kind: 'repair', machineId: MACHINE_ID });
    const draft = { ...DRAFT, alias: HORUS.alias, machineId: MACHINE_ID };
    api.draftCreate.mockResolvedValueOnce(ok(draft));
    await store.prepareSecurityDraft(HORUS.alias, SECURITY_PROFILE);
    api.storagePreflight.mockResolvedValueOnce(ok(STORAGE));
    await store.checkSecurityStorage();
    const selection = {
      mode: 'selected' as const,
      workspaceIds: ['ws_0123456789ab'],
    };
    expect(store.setSecurityWorkspaceSelection(selection)).toBe(true);
    api.pair.mockResolvedValueOnce(
      ok({ status: 'paired', machine: { ...HORUS, security: SECURITY } }),
    );

    await expect(store.enroll('code', 'ABCD1234')).resolves.toMatchObject({
      ok: true,
      value: { status: 'paired' },
    });
    expect(api.pair).toHaveBeenCalledWith({
      machineId: MACHINE_ID,
      revision: 4,
      draft: { draftId: 'd1', revision: 0 },
      selection,
      code: 'ABCD1234',
    });
    expect(api.pairViaSsh).not.toHaveBeenCalled();
    expect(store.securityFlow()?.summary?.machineId).toBe(MACHINE_ID);
    expect(store.securityFlow()).not.toHaveProperty('code');
  });

  it('GA14 cannot save the old draft after an alias update fails', async () => {
    const { store, api } = await securitySetup();
    store.openSecurityFlow({ kind: 'add' });
    api.draftCreate.mockResolvedValueOnce(ok(DRAFT));
    await store.prepareSecurityDraft(DRAFT.alias, SECURITY_PROFILE);
    api.draftUpdate.mockResolvedValueOnce(
      fail('raw SSH stderr', 'MACHINE_UNREACHABLE'),
    );

    await expect(
      store.prepareSecurityDraft('edited', SECURITY_PROFILE),
    ).resolves.toEqual({
      ok: false,
      error: {
        message: 'The machine security request failed.',
        code: 'MACHINE_UNREACHABLE',
      },
    });
    await expect(store.saveSecurityDraft()).resolves.toEqual({
      ok: false,
      refused: 'stale',
    });
    expect(api.draftSave).not.toHaveBeenCalled();
  });

  it('retires a confirmation immediately when the fingerprint text is edited and restored', async () => {
    const { store, api } = await securitySetup();
    store.openSecurityFlow({ kind: 'fix', machineId: MACHINE_ID });
    const fingerprint = 'SHA256:' + 'A'.repeat(43);
    api.hostKeyObserve.mockResolvedValueOnce(
      ok({
        status: 'observed',
        observationId: 'observed-1',
        fingerprint,
        host: 'horus',
        port: 22,
      }),
    );
    api.hostKeyConfirm.mockResolvedValueOnce(
      ok({ status: 'verified', fingerprint }),
    );
    await store.observeSecurityHostKey();
    await store.confirmSecurityHostKey();
    expect(store.securityFlow()?.hostKey.confirmation?.status).toBe('verified');

    store.setExpectedFingerprint('edit');
    store.setExpectedFingerprint('');
    expect(store.securityFlow()?.hostKey).toMatchObject({
      stale: true,
      confirmation: null,
    });
    await expect(store.confirmSecurityHostKey()).resolves.toEqual({
      ok: false,
      refused: 'blocked',
    });
    expect(api.hostKeyConfirm).toHaveBeenCalledTimes(1);
  });

  it('GA7 binds a LAN-to-Remote observation to the proposed policy and requires confirmation', async () => {
    const { store, api } = await securitySetup();
    api.list.mockResolvedValueOnce(
      ok({
        machines: [
          {
            ...HORUS,
            security: {
              ...SECURITY,
              profile: { preset: 'trusted-lan', overrides: {} },
            },
          },
        ],
      }),
    );
    await store.loadMachines();
    store.openSecurityFlow({ kind: 'editor', machineId: MACHINE_ID });
    store.setSecurityProfile(SECURITY_PROFILE);
    api.hostKeyObserve.mockResolvedValueOnce(
      ok(editorObservation('remote-observation')),
    );
    api.profileApply.mockResolvedValueOnce(
      ok({
        status: 'applied',
        machine: {
          ...HORUS,
          state: 'reconnecting',
          security: { ...SECURITY, revision: 5 },
        },
      }),
    );

    await store.observeSecurityHostKey();
    expect(api.hostKeyObserve).toHaveBeenCalledWith({
      machineId: MACHINE_ID,
      revision: 4,
      proposedProfile: SECURITY_PROFILE,
    });
    await expect(store.applySecurityProfile()).resolves.toEqual({
      ok: false,
      refused: 'blocked',
    });
    expect(store.confirmEditorFingerprint()).toBe(true);
    expect(store.canApplySecurityProfile()).toBe(true);
    await expect(store.applySecurityProfile()).resolves.toMatchObject({
      ok: true,
      value: { status: 'applied' },
    });
    expect(api.profileApply).toHaveBeenCalledWith({
      machineId: MACHINE_ID,
      revision: 4,
      profile: SECURITY_PROFILE,
      observationId: 'remote-observation',
    });
    expect(api.hostKeyConfirm).not.toHaveBeenCalled();
    expect(store.securityFlow()?.hostKey.observation).toBeNull();
  });

  it('GA10 sends trimmed paste proof, retires a host mismatch and distinguishes a stale host reply', async () => {
    const { store, api } = await securitySetup();
    store.openSecurityFlow({ kind: 'editor', machineId: MACHINE_ID });
    store.setSecurityProfile(STRICT_PROFILE);
    store.setExpectedFingerprint(`  ${EDITOR_FINGERPRINT}  `);
    api.hostKeyObserve
      .mockResolvedValueOnce(ok(editorObservation('first')))
      .mockResolvedValueOnce(ok(editorObservation('second')));
    api.profileApply
      .mockResolvedValueOnce(ok({ status: 'fingerprint-mismatch' }))
      .mockResolvedValueOnce(ok({ status: 'stale' }));

    await store.observeSecurityHostKey();
    expect(store.canApplySecurityProfile()).toBe(false);
    expect(store.checkEditorFingerprint()).toBe(true);
    await expect(store.applySecurityProfile()).resolves.toEqual({
      ok: true,
      value: { status: 'fingerprint-mismatch' },
    });
    expect(api.profileApply).toHaveBeenCalledWith({
      machineId: MACHINE_ID,
      revision: 4,
      profile: STRICT_PROFILE,
      observationId: 'first',
      expectedFingerprint: EDITOR_FINGERPRINT,
    });
    expect(store.securityFlow()?.editor.applyResult?.status).toBe(
      'fingerprint-mismatch',
    );
    expect(store.securityFlow()?.hostKey.observation).toBeNull();
    expect(store.checkEditorFingerprint()).toBe(false);
    expect(store.canApplySecurityProfile()).toBe(false);

    await store.observeSecurityHostKey();
    expect(store.securityFlow()?.editor.applyResult).toBeNull();
    expect(store.canApplySecurityProfile()).toBe(false);
    expect(store.checkEditorFingerprint()).toBe(true);
    await expect(store.applySecurityProfile()).resolves.toEqual({
      ok: true,
      value: { status: 'stale' },
    });
    expect(store.securityFlow()?.editor.applyResult?.status).toBe('stale');
    expect(store.canApplySecurityProfile()).toBe(false);
  });

  it('GA10 discards delayed observations after input edits, restoration and re-reads', async () => {
    const { store, api } = await securitySetup();
    store.openSecurityFlow({ kind: 'editor', machineId: MACHINE_ID });
    store.setSecurityProfile(STRICT_PROFILE);
    store.setExpectedFingerprint(EDITOR_FINGERPRINT);
    const beforeTextEdit = deferredResult<MachinesHostKeyObserveResult>();
    const beforeProfileEdit = deferredResult<MachinesHostKeyObserveResult>();
    const beforeReread = deferredResult<MachinesHostKeyObserveResult>();
    api.hostKeyObserve
      .mockReturnValueOnce(beforeTextEdit.promise)
      .mockReturnValueOnce(beforeProfileEdit.promise)
      .mockReturnValueOnce(beforeReread.promise)
      .mockResolvedValue(ok(editorObservation('current')));

    const textRead = store.observeSecurityHostKey();
    store.setExpectedFingerprint('edited');
    store.setExpectedFingerprint(EDITOR_FINGERPRINT);
    beforeTextEdit.resolve(ok(editorObservation('retired-text')));
    await expect(textRead).resolves.toEqual({ ok: false, refused: 'stale' });
    expect(store.checkEditorFingerprint()).toBe(false);

    const profileRead = store.observeSecurityHostKey();
    store.setSecurityProfile(SECURITY_PROFILE);
    store.setSecurityProfile(STRICT_PROFILE);
    beforeProfileEdit.resolve(ok(editorObservation('retired-profile')));
    await expect(profileRead).resolves.toEqual({ ok: false, refused: 'stale' });
    expect(store.canApplySecurityProfile()).toBe(false);

    store.setExpectedFingerprint(EDITOR_FINGERPRINT);
    const oldRead = store.observeSecurityHostKey();
    await store.observeSecurityHostKey();
    beforeReread.resolve(ok(editorObservation('retired-reread')));
    await expect(oldRead).resolves.toEqual({ ok: false, refused: 'stale' });
    expect(store.securityFlow()?.hostKey.observation).toMatchObject({
      observationId: 'current',
    });
    expect(store.canApplySecurityProfile()).toBe(false);
    expect(store.checkEditorFingerprint()).toBe(true);

    store.setExpectedFingerprint('edited');
    store.setExpectedFingerprint(EDITOR_FINGERPRINT);
    expect(store.securityFlow()?.hostKey.observation).toBeNull();
    expect(store.canApplySecurityProfile()).toBe(false);
  });

  it('retains the saved pin without proof when the effective host-key policy stays the same', async () => {
    const { store, api } = await securitySetup();
    store.openSecurityFlow({ kind: 'editor', machineId: MACHINE_ID });
    const profile: MachineSecurityProfile = {
      ...SECURITY_PROFILE,
      overrides: { hostKey: 'confirm' },
    };
    store.setSecurityProfile(profile);
    api.profileApply.mockResolvedValueOnce(ok({ status: 'cleanup-pending' }));

    expect(store.securityEditorNeedsHostKey()).toBe(false);
    expect(store.canApplySecurityProfile()).toBe(true);
    await store.applySecurityProfile();
    expect(api.profileApply).toHaveBeenCalledWith({
      machineId: MACHINE_ID,
      revision: 4,
      profile,
    });
    expect(api.hostKeyObserve).not.toHaveBeenCalled();
  });
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Fake feed matching M1's MachineConnection semantics:
 * - Tracks transport-received high-water separately from view-applied cursor.
 * - While a view is detached, automatic-attach records advance `received` only
 *   and never advance `applied` or deduplicate a later explicit attach from 0.
 * - Supports delayed attach/detach completion and live appends during attach.
 */
function createM1FakeFeed(ctx: ReturnType<typeof setup>, epoch = 'e1') {
  let connected = false;
  const log: MachinesEventPayload[] = [];
  let attached = false;
  let attachGeneration = 0;
  let appliedSeq: number | null = null;
  let receivedSeq: number | null = null;
  let nextAttachDeferred: Deferred<void> | null = null;
  let nextDetachDeferred: Deferred<void> | null = null;

  const emitToFeed = (event: MachinesEventPayload): void => {
    receivedSeq = Math.max(receivedSeq ?? 0, event.seq);
    if (attached) {
      if (appliedSeq !== null && event.seq <= appliedSeq) return;
      appliedSeq = event.seq;
    }
    ctx.push(event);
  };

  ctx.api.attach.mockImplementation(
    async (_machineId: string, _sessionId: string) => {
      const startedConnected = connected;
      const gate = nextAttachDeferred;
      nextAttachDeferred = null;
      if (gate !== null) {
        await gate.promise;
      }
      if (!startedConnected || !connected) {
        return fail('Horus is offline');
      }
      const gen = ++attachGeneration;
      // Explicit attach starts from view-applied progress (or 0 when detached),
      // never from transport `receivedSeq`.
      const startAfter = attached && appliedSeq !== null ? appliedSeq : 0;
      attached = true;
      const headSeq = log.length;
      const snapshot = log.slice(startAfter, headSeq);
      // Deliver replay records on the microtask turn after the attach response,
      // matching M1's post-attach replay stream (and skipping if superseded).
      queueMicrotask(() => {
        if (!attached || attachGeneration !== gen) return;
        for (const record of snapshot) {
          if (!attached || attachGeneration !== gen) return;
          ctx.push(record);
        }
        appliedSeq = Math.max(appliedSeq ?? 0, headSeq);
      });
      return logAttach(startAfter + 1, headSeq, epoch);
    },
  );

  ctx.api.detach.mockImplementation(async () => {
    const gate = nextDetachDeferred;
    nextDetachDeferred = null;
    if (gate !== null) {
      await gate.promise;
    }
    attached = false;
    attachGeneration += 1;
    appliedSeq = null;
    return ok({ detached: true });
  });

  return {
    append(
      records: readonly MachinesEventPayload[],
      options?: {
        readonly emitLive?: boolean;
        readonly detachedAutoAttach?: boolean;
      },
    ): void {
      for (const record of records) {
        log.push(record);
        if (options?.detachedAutoAttach) {
          // Transport automatic attach sees records while view is detached:
          // `receivedSeq` advances, `appliedSeq` does not, and any stray push
          // is dropped by the detached view.
          receivedSeq = Math.max(receivedSeq ?? 0, record.seq);
          ctx.push(record);
        } else if (options?.emitLive) {
          emitToFeed(record);
        }
      }
    },
    setOffline(): void {
      connected = false;
      ctx.pushState({ state: 'offline', nextRetryAt: 500 });
    },
    reconnect(): void {
      connected = true;
      ctx.pushState({ state: 'connected', lastSeenAt: 600 });
    },
    delayNextAttach(): Deferred<void> {
      const gate = deferred<void>();
      nextAttachDeferred = gate;
      return gate;
    },
    delayNextDetach(): Deferred<void> {
      const gate = deferred<void>();
      nextDetachDeferred = gate;
      return gate;
    },
    receivedSeq: () => receivedSeq,
    appliedSeq: () => appliedSeq,
  };
}

describe('MachinesStore offline open, M1 automatic attach, and replacement views', () => {
  it('delivers every record once from zero after offline open, detached automatic attach, reconnect, and delayed completion without manual Refresh', async () => {
    const expected = await referenceView();
    const log = referenceLog();
    const ctx = setup();
    await ctx.store.loadMachines();
    const feed = createM1FakeFeed(ctx);

    // Open while offline.
    feed.setOffline();
    const offlineOutcome = await ctx.store.openSession(MACHINE_ID, SESSION_ID);
    expect(offlineOutcome).toEqual({
      ok: false,
      error: { message: 'Horus is offline' },
    });
    expect(ctx.view()?.mode).toBe('detached');
    expect(ctx.view()?.last).toBe(0);

    // Records 1..6 arrive during detached automatic attach; transport received
    // advances to 6 while view stays detached at 0.
    feed.append(log.slice(0, 6), { detachedAutoAttach: true });
    expect(feed.receivedSeq()).toBe(6);
    expect(feed.appliedSeq()).toBeNull();
    expect(ctx.view()?.mode).toBe('detached');
    expect(ctx.view()?.last).toBe(0);

    // Reconnect triggers explicit attach from zero automatically; delay its
    // completion while live records 7..10 arrive out of order.
    const attachGate = feed.delayNextAttach();
    feed.reconnect();
    expect(ctx.api.attach).toHaveBeenCalledTimes(2);
    expect(ctx.view()?.mode).toBe('attaching');

    feed.append(log.slice(6, 10));
    // Live records 9 and 10 overtake replay while attach is still pending.
    ctx.push(log[8]);
    ctx.push(log[9]);

    attachGate.resolve(undefined);
    await flush();

    // Every record 1..10 appears once, cursor contiguous through head, no Refresh.
    expect(ctx.api.attach).toHaveBeenCalledTimes(2);
    expect(ctx.api.replay).not.toHaveBeenCalled();
    expect(ctx.view()?.mode).toBe('log');
    expect(ctx.view()?.error).toBeNull();
    expect(ctx.view()?.last).toBe(10);
    expect(ctx.view()?.target).toBe(10);
    expect(ctx.view()?.held).toEqual([]);
    expect(ctx.view()?.recovery).toBe('none');
    expect(ctx.view()?.catchingUp).toBe(false);
    expect(ctx.view()?.events).toEqual(expected?.events);
  });

  it('recovers when a delayed offline attach finishes after reconnect', async () => {
    const expected = await referenceView();
    const log = referenceLog();
    const ctx = setup();
    await ctx.store.loadMachines();
    const feed = createM1FakeFeed(ctx);

    feed.setOffline();
    const staleOfflineGate = feed.delayNextAttach();
    const offlineOpen = ctx.store.openSession(MACHINE_ID, SESSION_ID);
    expect(ctx.view()?.mode).toBe('attaching');

    // Append records during detached automatic attach, then reconnect before
    // the initial offline attach settles.
    feed.append(log.slice(0, 10), { detachedAutoAttach: true });
    feed.reconnect();
    await flush();

    // Resolve the stale pre-reconnect offline attach late; it must be ignored.
    staleOfflineGate.resolve(undefined);
    await offlineOpen;
    await flush();

    expect(ctx.view()?.mode).toBe('log');
    expect(ctx.view()?.error).toBeNull();
    expect(ctx.view()?.last).toBe(10);
    expect(ctx.view()?.target).toBe(10);
    expect(ctx.view()?.held).toEqual([]);
    expect(ctx.view()?.catchingUp).toBe(false);
    expect(ctx.view()?.events).toEqual(expected?.events);
  });

  it('drops a delayed attach when detached and streams cleanly into a replacement view', async () => {
    const expected = await referenceView();
    const log = referenceLog();
    const ctx = setup();
    await ctx.store.loadMachines();
    const feed = createM1FakeFeed(ctx);

    feed.setOffline();
    await ctx.store.openSession(MACHINE_ID, SESSION_ID);
    feed.append(log.slice(0, 5), { detachedAutoAttach: true });

    // Reconnect starts delayed attach #1; detach before it finishes.
    const delayedAttach1 = feed.delayNextAttach();
    feed.reconnect();
    const delayedDetach = feed.delayNextDetach();
    const closing = ctx.store.closeSession(MACHINE_ID, SESSION_ID);
    expect(ctx.view()).toBeNull();

    // Open a replacement view while both attach #1 and detach are still pending.
    const replacementOpen = ctx.store.openSession(MACHINE_ID, SESSION_ID);
    expect(ctx.view()?.mode).toBe('attaching');

    // Stale events and the superseded attach #1 arrive before detach completes.
    ctx.push(log[4]);
    delayedAttach1.resolve(undefined);
    await flush();

    // Append the rest of the log, then let detach finish so replacement attach runs.
    feed.append(log.slice(5, 10));
    delayedDetach.resolve(undefined);
    await closing;
    await replacementOpen;
    await flush();

    expect(ctx.view()?.mode).toBe('log');
    expect(ctx.view()?.error).toBeNull();
    expect(ctx.view()?.last).toBe(10);
    expect(ctx.view()?.target).toBe(10);
    expect(ctx.view()?.held).toEqual([]);
    expect(ctx.view()?.recovery).toBe('none');
    expect(ctx.view()?.catchingUp).toBe(false);
    expect(ctx.view()?.events).toEqual(expected?.events);

    // Detaching while another delayed attach is in flight keeps the view closed.
    const delayedAttach3 = feed.delayNextAttach();
    const refresh = ctx.store.openSession(MACHINE_ID, SESSION_ID);
    await ctx.store.closeSession(MACHINE_ID, SESSION_ID);
    delayedAttach3.resolve(undefined);
    await refresh;
    await flush();
    expect(ctx.view()).toBeNull();
  });
});
