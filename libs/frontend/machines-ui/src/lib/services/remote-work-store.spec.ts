import { chunk, textDelta } from './testing/machines-fixtures';
import { TestBed } from '@angular/core/testing';
import type {
  Delivery,
  Live,
  Owner,
  Ref,
  SendIntent,
  Work,
} from '@ptah-extension/chat-types';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  MachinesApi,
  MachinesFeed,
  MachinesStore,
  RemoteChatAdapter,
  RemoteWorkStore,
  type LeaseKey,
  type LeaseOwner,
  type RemoteWorkConnection,
  type UITransport,
  type WorkPage,
} from '../../services';

const CONNECTION_1: RemoteWorkConnection = {
  machineId: 'm1',
  workerId: 'worker-1',
  connectionGeneration: 1,
};

const LIVE_V1: Live = {
  generation: 1,
  revision: 1,
  confirmed: {
    mode: 'ask',
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    catalogRevision: 1,
  },
  planning: false,
  changedBy: { mine: true, displayName: 'Me' },
};

const LIVE_V2: Live = {
  generation: 1,
  revision: 2,
  confirmed: {
    mode: 'auto-edit',
    model: 'claude-sonnet-4-6',
    effort: 'high',
    catalogRevision: 1,
  },
  planning: false,
  changedBy: { mine: true, displayName: 'Me' },
};

const LIVE_GEN2: Live = {
  generation: 2,
  revision: 1,
  confirmed: {
    mode: 'plan',
    model: 'claude-opus-4-6',
    effort: 'max',
    catalogRevision: 2,
  },
  planning: true,
  changedBy: { mine: false, displayName: 'Peer' },
};

function makeWork(overrides: Partial<Work> = {}): Work {
  return {
    workspaceId: 'proj-a',
    workId: 'work-1',
    generation: 1,
    sessionId: 'sess-1',
    turnId: 'turn-1',
    operationId: 'op-1',
    initiator: { mine: true, displayName: 'Me' },
    origin: 'chat',
    stopOwnership: 'container',
    revision: 1,
    title: 'Investigate bug',
    live: LIVE_V1,
    wait: { questionMs: 300_000, hookMs: 60_000 },
    lock: { state: 'free' },
    state: 'running',
    cards: [],
    reason: null,
    ...overrides,
  };
}

function makeLeaseKey(overrides: Partial<LeaseKey> = {}): LeaseKey {
  return {
    machineId: 'm1',
    workerId: 'worker-1',
    label: 'Workstation',
    workspaceId: 'proj-a',
    workspaceLabel: 'Project A',
    sessionId: 'sess-1',
    ...overrides,
  };
}

function makeOwner(
  workspaceId: string,
  sessionId: string,
  label = 'Workstation',
): Owner {
  return {
    ownerId: `owner-${workspaceId}-${sessionId}`,
    revision: 1,
    target: {
      kind: 'remote',
      location: {
        machineId: 'm1',
        workerId: 'worker-1',
        label,
        workspaceId,
        workspaceLabel: workspaceId,
      },
      binding: { phase: 'bound', sessionId },
    },
  };
}

describe('RemoteWorkStore & services entry', () => {
  let store: RemoteWorkStore;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: ClaudeRpcService, useValue: { call: jest.fn() } }],
    });
    store = TestBed.inject(RemoteWorkStore);
  });

  it('publishes component-free services and a dormant blocked chat transport', async () => {
    expect(RemoteChatAdapter).toBeDefined();
    expect(RemoteWorkStore).toBeDefined();
    expect(MachinesStore).toBeDefined();
    expect(MachinesFeed).toBeDefined();
    expect(MachinesApi).toBeDefined();

    const api = TestBed.inject(MachinesApi);
    const owner = makeOwner('proj-a', 'sess-1');
    const intent: SendIntent = {
      owner,
      op: 'send',
      input: { text: 'hello', draftRevision: 1 },
    };
    const transport = api.createChatTransport();
    await expect(transport(owner, intent)).resolves.toMatchObject({
      state: 'blocked',
    });
  });

  it('merges a paged watch atomically and rejects unrelated continuations', () => {
    store.registerConnection(CONNECTION_1, ['proj-a']);
    const page = { epoch: 'e', revision: 1, items: [makeWork()], next: null };
    store.reconcilePage(CONNECTION_1, page);
    const items = store.workItems({ ...CONNECTION_1, workspaceId: 'proj-a' });
    const delta = {
      ...page,
      revision: 2,
      items: [makeWork({ workId: 'second' })],
    };
    const watch = { mode: 'watch' } as const;
    expect(
      store.reconcilePage(CONNECTION_1, { ...delta, next: 'more' }, watch),
    ).toBe(true);
    expect(items()).toEqual(page.items);
    expect(
      store.reconcilePage(CONNECTION_1, { ...delta, revision: 3 }, watch),
    ).toBe(false);
    expect(
      store.reconcilePage(CONNECTION_1, { ...delta, epoch: 'other' }, watch),
    ).toBe(false);
    expect(
      store.reconcilePage(
        CONNECTION_1,
        { ...delta, items: [makeWork({ workId: 'third' })] },
        watch,
      ),
    ).toBe(true);
    expect(items().map((item) => item.workId)).toEqual([
      'work-1',
      'second',
      'third',
    ]);
    expect(store.snapshotStatus(CONNECTION_1)().catchUp).toBe('ready');
  });

  it('projects authorized replay before work and session catch-up', () => {
    const scope = { owner: makeOwner('proj-a', 's1'), connectionGeneration: 1 };
    const adapter = store.createAdapter(scope);
    const event = (seq: number) =>
      chunk(seq, textDelta('id', 'msg', 'hello', 'stream'));
    store.registerConnection(CONNECTION_1, ['proj-a']);
    expect(adapter.projectEvent(scope, event(1))).not.toBeNull();
    store.reconcilePage(CONNECTION_1, {
      epoch: 'e',
      revision: 1,
      items: [],
      next: null,
    });
    store.setSessionCaughtUp(
      CONNECTION_1,
      { workspaceId: 'proj-a', sessionId: 's1' },
      false,
    );
    expect(adapter.projectEvent(scope, event(2))).not.toBeNull();
    store.registerConnection(CONNECTION_1, []);
    expect(adapter.projectEvent(scope, event(3))).toBeNull();
  });

  it('requires fresh session confirmation after reconnect', () => {
    const owner = makeOwner('proj-a', 's1');
    for (const connectionGeneration of [1, 2]) {
      const connection = { ...CONNECTION_1, connectionGeneration };
      store.registerConnection(connection, ['proj-a']);
      store.reconcilePage(connection, {
        epoch: 'e',
        revision: connectionGeneration,
        items: [],
        next: null,
      });
      expect(store.resolveGrant({ owner, connectionGeneration })).toBeNull();
      store.setSessionCaughtUp(
        connection,
        { workspaceId: 'proj-a', sessionId: 's1' },
        true,
      );
      expect(
        store.resolveGrant({ owner, connectionGeneration }),
      ).not.toBeNull();
    }
  });

  it('filters malformed work without losing valid siblings or throwing on updates', () => {
    store.registerConnection(CONNECTION_1, ['proj-a']);
    const invalid = [
      null,
      { ...makeWork(), live: {} },
      { ...makeWork(), state: 'bad' },
      { ...makeWork(), cards: [null] },
      { ...makeWork(), title: 42 },
      { ...makeWork(), lock: { state: 'held' } },
    ] as unknown as Work[];
    const valid = makeWork({ workId: 'valid' });
    store.reconcilePage(CONNECTION_1, {
      epoch: 'e',
      revision: 1,
      items: [valid, ...invalid],
      next: null,
    });
    expect(
      store.workItems({ ...CONNECTION_1, workspaceId: 'proj-a' })(),
    ).toEqual([valid]);
    for (const item of invalid)
      expect(store.applyWork(CONNECTION_1, item)).toBe(false);
  });

  it('reconciles multi-page snapshots by epoch and revision and blocks enabling until caught up', async () => {
    const scope = { ...CONNECTION_1, workspaceId: 'proj-a' };
    const status = store.snapshotStatus({
      machineId: 'm1',
      workerId: 'worker-1',
    });
    const enabled = store.enabled(scope, 'sess-1');
    const view = store.workView({
      machineId: 'm1',
      workerId: 'worker-1',
      workspaceId: 'proj-a',
      sessionId: 'sess-1',
    });

    expect(status().enabled).toBe(false);
    expect(enabled()).toBe(false);

    store.registerConnection(CONNECTION_1, ['proj-a', 'proj-b']);
    expect(status().catchUp).toBe('catching-up');
    expect(enabled()).toBe(false);

    // Watch deltas cannot complete initial catch-up before a full snapshot.
    expect(
      store.reconcilePage(
        CONNECTION_1,
        {
          epoch: 'ep-1',
          revision: 1,
          items: [makeWork()],
          next: null,
        },
        { mode: 'watch' },
      ),
    ).toBe(false);
    expect(enabled()).toBe(false);

    // Page 1 of 2 stays catching-up and does not commit partial pages.
    const page1: WorkPage = {
      epoch: 'ep-1',
      revision: 2,
      items: [makeWork({ workId: 'w1', revision: 1 })],
      next: 'cursor-2',
    };
    expect(store.reconcilePage(CONNECTION_1, page1)).toBe(true);
    expect(status().catchUp).toBe('catching-up');
    expect(enabled()).toBe(false);
    expect(view().pages).toEqual([]);

    // Duplicate cursor during staging is rejected.
    expect(store.reconcilePage(CONNECTION_1, page1)).toBe(false);

    // Page 2 of 2 commits atomically and enables.
    const page2: WorkPage = {
      epoch: 'ep-1',
      revision: 2,
      items: [makeWork({ workId: 'w2', revision: 1, live: LIVE_V2 })],
      next: null,
    };
    expect(store.reconcilePage(CONNECTION_1, page2)).toBe(true);
    expect(status()).toEqual({
      connectionGeneration: 1,
      epoch: 'ep-1',
      revision: 2,
      catchUp: 'ready',
      enabled: true,
    });
    store.setSessionCaughtUp(
      CONNECTION_1,
      { workspaceId: 'proj-a', sessionId: 'sess-1' },
      true,
    );
    expect(enabled()).toBe(true);
    expect(view().pages).toHaveLength(2);
    expect(view().confirmed).toEqual(LIVE_V2);

    // Stale lower revision in the same epoch is rejected.
    expect(
      store.reconcilePage(CONNECTION_1, {
        epoch: 'ep-1',
        revision: 1,
        items: [makeWork({ workId: 'w1', title: 'Stale', revision: 99 })],
        next: null,
      }),
    ).toBe(false);
    expect(
      store
        .workItems({
          machineId: 'm1',
          workerId: 'worker-1',
          workspaceId: 'proj-a',
        })()
        .find((item) => item.workId === 'w1')?.title,
    ).toBe('Investigate bug');

    // Watch page with higher revision merges without losing sibling work.
    expect(
      store.reconcilePage(
        CONNECTION_1,
        {
          epoch: 'ep-1',
          revision: 3,
          items: [makeWork({ workId: 'w1', title: 'Updated', revision: 2 })],
          next: null,
        },
        { mode: 'watch' },
      ),
    ).toBe(true);
    const merged = store.workItems({
      machineId: 'm1',
      workerId: 'worker-1',
      workspaceId: 'proj-a',
    })();
    expect(merged.map((item) => `${item.workId}:${item.title}`)).toEqual([
      'w1:Updated',
      'w2:Investigate bug',
    ]);

    // New snapshot epoch resets revision space and stays disabled until final page.
    expect(
      store.reconcilePage(CONNECTION_1, {
        epoch: 'ep-2',
        revision: 1,
        items: [makeWork({ workId: 'w-new', revision: 1, live: LIVE_V1 })],
        next: 'ep2-p2',
      }),
    ).toBe(true);
    expect(enabled()).toBe(false);

    // Late page from old epoch ep-1 is rejected while ep-2 is staging.
    expect(
      store.reconcilePage(CONNECTION_1, {
        epoch: 'ep-1',
        revision: 4,
        items: [makeWork({ workId: 'w-old', revision: 5 })],
        next: null,
      }),
    ).toBe(false);

    expect(
      store.reconcilePage(CONNECTION_1, {
        epoch: 'ep-2',
        revision: 1,
        items: [],
        next: null,
      }),
    ).toBe(true);
    expect(status()).toEqual({
      connectionGeneration: 1,
      epoch: 'ep-2',
      revision: 1,
      catchUp: 'ready',
      enabled: true,
    });
    expect(
      store
        .workItems({
          machineId: 'm1',
          workerId: 'worker-1',
          workspaceId: 'proj-a',
        })()
        .map((item) => item.workId),
    ).toEqual(['w-new']);
    expect(view().confirmed).toEqual(LIVE_V1);
  });

  it('isolates identical work, session, and request IDs across two projects', async () => {
    store.registerConnection(CONNECTION_1, ['proj-a', 'proj-b']);

    const sharedWorkA = makeWork({
      workspaceId: 'proj-a',
      workId: 'same-work',
      generation: 1,
      sessionId: 'same-session',
      title: 'Project A work',
      live: LIVE_V1,
    });
    const sharedWorkB = makeWork({
      workspaceId: 'proj-b',
      workId: 'same-work',
      generation: 1,
      sessionId: 'same-session',
      title: 'Project B work',
      live: LIVE_GEN2,
    });

    store.reconcilePage(CONNECTION_1, {
      epoch: 'ep-1',
      revision: 1,
      items: [sharedWorkA, sharedWorkB],
      next: null,
    });

    const leaseOwner: LeaseOwner = {
      webContentsId: 1,
      document: 10,
      ownerId: 'tab-a',
    };
    const leaseA = await store.acquire(
      makeLeaseKey({ workspaceId: 'proj-a', sessionId: 'same-session' }),
      leaseOwner,
    );
    const leaseB = await store.acquire(
      makeLeaseKey({ workspaceId: 'proj-b', sessionId: 'same-session' }),
      { ...leaseOwner, ownerId: 'tab-b' },
    );

    const viewA = store.workView({
      machineId: 'm1',
      workerId: 'worker-1',
      workspaceId: 'proj-a',
      sessionId: 'same-session',
    });
    const viewB = store.workView({
      machineId: 'm1',
      workerId: 'worker-1',
      workspaceId: 'proj-b',
      sessionId: 'same-session',
    });

    expect(viewA().pages[0].items.map((w) => w.title)).toEqual([
      'Project A work',
    ]);
    expect(viewB().pages[0].items.map((w) => w.title)).toEqual([
      'Project B work',
    ]);
    expect(viewA().confirmed).toEqual(LIVE_V1);
    expect(viewB().confirmed).toEqual(LIVE_GEN2);
    expect(viewA().leases).toEqual([leaseA]);
    expect(viewB().leases).toEqual([leaseB]);

    store.setSessionCaughtUp(
      CONNECTION_1,
      { workspaceId: 'proj-b', sessionId: 'same-session' },
      true,
    );
    // Updating Project A work, catch-up, live state, and leases never affects Project B.
    store.applyWork(
      CONNECTION_1,
      makeWork({
        workspaceId: 'proj-a',
        workId: 'same-work',
        generation: 1,
        sessionId: 'same-session',
        revision: 2,
        title: 'Project A updated',
        live: LIVE_V2,
      }),
    );
    store.setSessionCaughtUp(
      CONNECTION_1,
      { workspaceId: 'proj-a', sessionId: 'same-session' },
      false,
    );
    store.release(leaseA);

    expect(viewA().pages[0].items[0].title).toBe('Project A updated');
    expect(viewA().confirmed).toEqual(LIVE_V2);
    expect(viewA().leases).toEqual([]);
    expect(
      store.isEnabled(
        { ...CONNECTION_1, workspaceId: 'proj-a' },
        'same-session',
      ),
    ).toBe(false);

    expect(viewB().pages[0].items[0].title).toBe('Project B work');
    expect(viewB().confirmed).toEqual(LIVE_GEN2);
    expect(viewB().leases).toEqual([leaseB]);
    expect(
      store.isEnabled(
        { ...CONNECTION_1, workspaceId: 'proj-b' },
        'same-session',
      ),
    ).toBe(true);
  });

  it('drops committed, staged, and confirmed data of a workspace that the same worker no longer grants', () => {
    const target = (workspaceId: string, sessionId: string) => ({
      machineId: 'm1',
      workerId: 'worker-1',
      workspaceId,
      sessionId,
    });
    const workA = makeWork({
      workspaceId: 'proj-a',
      workId: 'wa',
      sessionId: 'sa',
    });
    const workB = makeWork({
      workspaceId: 'proj-b',
      workId: 'wb',
      sessionId: 'sb',
    });
    store.registerConnection(CONNECTION_1, ['proj-a', 'proj-b']);
    store.reconcilePage(CONNECTION_1, {
      epoch: 'ep-1',
      revision: 1,
      items: [workA, workB],
      next: null,
    });
    store.setSessionCaughtUp(
      CONNECTION_1,
      { workspaceId: 'proj-b', sessionId: 'sb' },
      true,
    );
    // A staged page that holds both workspaces is not committed yet.
    store.reconcilePage(CONNECTION_1, {
      epoch: 'ep-1',
      revision: 2,
      items: [
        makeWork({ workspaceId: 'proj-a', workId: 'wa2', sessionId: 'sa' }),
        makeWork({ workspaceId: 'proj-b', workId: 'wb2', sessionId: 'sb' }),
      ],
      next: 'cursor-2',
    });
    const viewB = store.workView({ ...target('proj-b', 'sb'), work: workB });
    expect(viewB().confirmed).toEqual(LIVE_V1);

    // The same worker and generation now grants only proj-a.
    store.registerConnection(CONNECTION_1, ['proj-a']);

    expect(viewB().pages.flatMap((page) => page.items)).toEqual([]);
    expect(viewB().confirmed).toBeNull();
    expect(
      store.workView({ ...target('proj-b', 'sb') })().confirmed,
    ).toBeNull();
    expect(store.workItems(target('proj-b', 'sb'))()).toEqual([]);
    expect(
      store
        .backgroundWork('m1', 'worker-1')()
        .map((e) => e.work.workId),
    ).toEqual(['wa']);
    expect(
      store.workView({ ...target('proj-a', 'sa'), work: workA })().confirmed,
    ).toEqual(LIVE_V1);

    // Completing the staged snapshot replaces the items and never commits the
    // revoked workspace (wb2).
    expect(
      store.reconcilePage(CONNECTION_1, {
        epoch: 'ep-1',
        revision: 2,
        items: [],
        next: null,
      }),
    ).toBe(true);
    expect(
      store
        .backgroundWork('m1', 'worker-1')()
        .map((e) => e.work.workId)
        .sort(),
    ).toEqual(['wa2']);

    // A later grant of proj-b starts without its old caught-up flag.
    store.registerConnection(CONNECTION_1, ['proj-a', 'proj-b']);
    expect(
      store.isEnabled({ ...CONNECTION_1, workspaceId: 'proj-b' }, 'sb'),
    ).toBe(false);
  });

  it('rejects stale connection generations, wrong workers, and regressing live updates', () => {
    store.registerConnection(CONNECTION_1, ['proj-a']);
    store.reconcilePage(CONNECTION_1, {
      epoch: 'ep-1',
      revision: 1,
      items: [makeWork({ live: LIVE_V2 })],
      next: null,
    });

    // Regressing live revision or generation is ignored.
    const ref: Ref = { workspaceId: 'proj-a', workId: 'work-1', generation: 1 };
    expect(
      store.applyConfirmedLive(
        CONNECTION_1,
        { workspaceId: 'proj-a', sessionId: 'sess-1', work: ref },
        LIVE_V1,
      ),
    ).toBe(false);

    // Reconnect advances connectionGeneration and requires catch-up again.
    const conn2: RemoteWorkConnection = {
      ...CONNECTION_1,
      connectionGeneration: 2,
    };
    expect(store.registerConnection(conn2)).toBe(true);
    expect(store.isEnabled({ ...CONNECTION_1, workspaceId: 'proj-a' })).toBe(
      false,
    );
    expect(store.isEnabled({ ...conn2, workspaceId: 'proj-a' })).toBe(false);

    // Stale generation 1 pages, work updates, and offline notices are ignored.
    expect(
      store.reconcilePage(CONNECTION_1, {
        epoch: 'ep-1',
        revision: 9,
        items: [makeWork({ title: 'From stale gen', revision: 9 })],
        next: null,
      }),
    ).toBe(false);
    expect(
      store.applyWork(
        CONNECTION_1,
        makeWork({ title: 'Stale work', revision: 9 }),
      ),
    ).toBe(false);
    expect(store.markOffline('m1', 1)).toBe(false);

    // Wrong worker ID is rejected.
    expect(
      store.reconcilePage(
        { machineId: 'm1', workerId: 'other-worker', connectionGeneration: 2 },
        { epoch: 'ep-1', revision: 2, items: [], next: null },
      ),
    ).toBe(false);

    // Generation 2 catches up cleanly (even at the same epoch and revision).
    expect(
      store.reconcilePage(conn2, {
        epoch: 'ep-1',
        revision: 1,
        items: [makeWork({ live: LIVE_V2 })],
        next: null,
      }),
    ).toBe(true);
    expect(store.isEnabled({ ...conn2, workspaceId: 'proj-a' })).toBe(true);

    // Worker replacement clears prior worker's committed state.
    const replaced: RemoteWorkConnection = {
      machineId: 'm1',
      workerId: 'worker-2',
      connectionGeneration: 3,
    };
    store.registerConnection(replaced, ['proj-a']);
    expect(
      store.workItems({
        machineId: 'm1',
        workerId: 'worker-2',
        workspaceId: 'proj-a',
      })(),
    ).toEqual([]);
  });

  it('releases tab leases independently of main background work and fences stale leases on reopen', async () => {
    store.registerConnection(CONNECTION_1, ['proj-a']);
    store.setMainBackgroundSubscription(CONNECTION_1, true);
    store.reconcilePage(CONNECTION_1, {
      epoch: 'ep-1',
      revision: 1,
      items: [makeWork({ state: 'background', title: 'Long build' })],
      next: null,
    });

    const detached: string[] = [];
    const stop = store.onLastLeaseReleased((key, lease) => {
      detached.push(`${key.workspaceId}:${key.sessionId}:${lease.leaseId}`);
    });

    const key = makeLeaseKey();
    const owner1: LeaseOwner = {
      webContentsId: 7,
      document: 1,
      ownerId: 'tab-1',
    };
    const owner2: LeaseOwner = {
      webContentsId: 7,
      document: 2,
      ownerId: 'tab-2',
    };

    const lease1 = await store.acquire(key, owner1);
    const lease2 = await store.acquire(key, owner1);
    expect(lease1.leaseId).not.toBe(lease2.leaseId);

    // Releasing the earlier lease after reopening cannot detach the reopened lease.
    store.release(lease1);
    expect(detached).toEqual([]);
    expect(store.leasesForSession(key)()).toEqual([lease2]);

    // Releasing lease1 a second time is a no-op.
    store.release(lease1);
    expect(detached).toEqual([]);
    expect(store.leasesForSession(key)()).toEqual([lease2]);

    // Second document acquires a lease on the same session; dropping document 1 leaves document 2 alive.
    const lease3 = await store.acquire(key, owner2);
    store.dropDocument(7, 1);
    expect(detached).toEqual([]);
    expect(store.leasesForSession(key)()).toEqual([lease3]);

    // Dropping document 2 releases the final tab lease and notifies tab detach only.
    store.dropDocument(7, 2);
    expect(detached).toEqual([`proj-a:sess-1:${lease3.leaseId}`]);
    expect(store.leasesForSession(key)()).toEqual([]);

    // Main background work and subscription stay completely intact after all tab leases release.
    expect(store.hasMainBackgroundSubscription('m1', 'worker-1')()).toBe(true);
    expect(store.backgroundWork('m1', 'worker-1')()).toHaveLength(1);
    expect(store.backgroundWork('m1', 'worker-1')()[0].work.title).toBe(
      'Long build',
    );
    expect(
      store.workView({
        machineId: 'm1',
        workerId: 'worker-1',
        workspaceId: 'proj-a',
        sessionId: 'sess-1',
      })().pages[0].items,
    ).toHaveLength(1);

    stop();
  });

  it('scopes RemoteChatAdapter grants by store catch-up and exact work rather than labels', async () => {
    const owner = makeOwner('proj-a', 'sess-1', 'Original label');
    const transport = jest
      .fn<ReturnType<UITransport>, Parameters<UITransport>>()
      .mockResolvedValue({ state: 'done' } satisfies Delivery);
    const adapter = store.createAdapter(
      { owner, connectionGeneration: 1 },
      transport,
    );
    const sendIntent: SendIntent = {
      owner: makeOwner('proj-a', 'sess-1', 'Renamed label'),
      op: 'send',
      input: { text: 'ship it', draftRevision: 1 },
    };

    // Blocked before connection catches up.
    store.registerConnection(CONNECTION_1, ['proj-a']);
    await expect(adapter.dispatch(sendIntent)).resolves.toMatchObject({
      state: 'blocked',
    });
    expect(transport).not.toHaveBeenCalled();

    // Enabled after snapshot catch-up; label change does not block delivery.
    store.reconcilePage(CONNECTION_1, {
      epoch: 'ep-1',
      revision: 1,
      items: [makeWork()],
      next: null,
    });
    expect((await adapter.dispatch(sendIntent)).state).toBe('blocked');
    store.setSessionCaughtUp(
      CONNECTION_1,
      { workspaceId: 'proj-a', sessionId: 'sess-1' },
      true,
    );
    await expect(adapter.dispatch(sendIntent)).resolves.toEqual({
      state: 'done',
    });
    expect(transport).toHaveBeenCalledTimes(1);

    const nextSend = {
      ...sendIntent,
      input: { ...sendIntent.input, draftRevision: 2 },
    };
    // Blocked when the session itself is catching up.
    store.setSessionCaughtUp(
      CONNECTION_1,
      { workspaceId: 'proj-a', sessionId: 'sess-1' },
      false,
    );
    await expect(adapter.dispatch(nextSend)).resolves.toMatchObject({
      state: 'blocked',
    });

    // Re-enabled when caught up, then blocked again when connection goes offline.
    store.setSessionCaughtUp(
      CONNECTION_1,
      { workspaceId: 'proj-a', sessionId: 'sess-1' },
      true,
    );
    await expect(adapter.dispatch(nextSend)).resolves.toEqual({
      state: 'done',
    });
    store.markOffline('m1', 1);
    await expect(
      adapter.dispatch({
        ...sendIntent,
        input: { ...sendIntent.input, draftRevision: 3 },
      }),
    ).resolves.toMatchObject({
      state: 'blocked',
    });
    adapter.release();
  });

  it('allows lifecycle and recovery intents before catch-up and while offline while keeping session actions gated', async () => {
    const owner = makeOwner('proj-a', 'sess-1');
    const unboundOwner: Owner = {
      ownerId: 'owner-unbound',
      revision: 1,
      target: {
        kind: 'remote',
        location: {
          machineId: 'm1',
          workerId: 'worker-1',
          label: 'Workstation',
          workspaceId: 'proj-a',
          workspaceLabel: 'proj-a',
        },
        binding: {
          phase: 'unbound',
          work: { workspaceId: 'proj-a', workId: 'work-1', generation: 1 },
        },
      },
    };
    const transport = jest
      .fn<ReturnType<UITransport>, Parameters<UITransport>>()
      .mockResolvedValue({ state: 'done' } satisfies Delivery);

    const adapter = store.createAdapter(
      { owner, connectionGeneration: 1 },
      transport,
    );
    const unboundAdapter = store.createAdapter(
      { owner: unboundOwner, connectionGeneration: 1 },
      transport,
    );

    // Initially offline (before any registerConnection): retryConnection and detach pass; send stays blocked.
    await expect(
      adapter.dispatch({ owner, op: 'retryConnection', input: null }),
    ).resolves.toEqual({ state: 'done' });
    await expect(
      adapter.dispatch({ owner, op: 'detach', input: null }),
    ).resolves.toEqual({ state: 'done' });
    await expect(
      adapter.dispatch({
        owner,
        op: 'send',
        input: { text: 'blocked offline', draftRevision: 1 },
      }),
    ).resolves.toMatchObject({ state: 'blocked' });

    // Connected, before snapshot or session catch-up: all lifecycle/recovery intents pass (bound & unbound).
    store.registerConnection(CONNECTION_1, ['proj-a']);
    for (const intent of [
      { owner, op: 'open', input: null },
      { owner, op: 'subscribe', input: null },
      { owner, op: 'replay', input: { epoch: 'ep-1', afterSeq: 0 } },
      { owner, op: 'refresh', input: null },
      { owner, op: 'detach', input: null },
      { owner, op: 'retryConnection', input: null },
    ] as const) {
      await expect(adapter.dispatch(intent)).resolves.toEqual({
        state: 'done',
      });
    }
    await expect(
      unboundAdapter.dispatch({
        owner: unboundOwner,
        op: 'open',
        input: null,
      }),
    ).resolves.toEqual({ state: 'done' });

    // Session-mutating actions stay blocked before catch-up.
    for (const gated of [
      { owner, op: 'send', input: { text: 'early', draftRevision: 2 } },
      { owner, op: 'selectMode', input: { mode: 'plan' } },
      {
        owner,
        op: 'selectModel',
        input: { model: 'claude-sonnet-4-6', effort: 'medium' },
      },
      {
        owner,
        op: 'stop',
        input: {
          work: { workspaceId: 'proj-a', workId: 'work-1', generation: 1 },
        },
      },
    ] as const) {
      await expect(adapter.dispatch(gated)).resolves.toMatchObject({
        state: 'blocked',
      });
    }

    // While offline after disconnect (stale): recovery, attach, and detach pass; send stays blocked.
    store.markOffline('m1', 1);
    for (const intent of [
      { owner, op: 'retryConnection', input: null },
      { owner, op: 'open', input: null },
      { owner, op: 'subscribe', input: null },
      { owner, op: 'replay', input: { epoch: 'ep-1', afterSeq: 2 } },
      { owner, op: 'refresh', input: null },
      { owner, op: 'detach', input: null },
    ] as const) {
      await expect(adapter.dispatch(intent)).resolves.toEqual({
        state: 'done',
      });
    }
    await expect(
      adapter.dispatch({
        owner,
        op: 'send',
        input: { text: 'stale', draftRevision: 3 },
      }),
    ).resolves.toMatchObject({ state: 'blocked' });

    // Unauthorized workspace blocks attach/sync lifecycle ops.
    store.registerConnection(CONNECTION_1, []);
    await expect(
      adapter.dispatch({ owner, op: 'open', input: null }),
    ).resolves.toMatchObject({ state: 'blocked' });

    // Superseded connection generation blocks all lifecycle ops on the old adapter.
    store.registerConnection({ ...CONNECTION_1, connectionGeneration: 2 }, [
      'proj-a',
    ]);
    await expect(
      adapter.dispatch({ owner, op: 'retryConnection', input: null }),
    ).resolves.toMatchObject({ state: 'blocked' });
    await expect(
      adapter.dispatch({ owner, op: 'detach', input: null }),
    ).resolves.toMatchObject({ state: 'blocked' });
  });
});
