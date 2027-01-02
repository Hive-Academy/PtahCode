import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import type WebSocket from 'ws';
import {
  ClientInbound,
  IdSchema,
  PROFILE2_PROTOCOL_RANGE,
  SUPPORTED_PROTOCOL_RANGE,
  WorkerClientError,
  type Attach,
  type EventFrame,
  type HistoryError,
  type HistoryPage,
  type Id,
  type Push2,
  type Receipt,
  type WireAttach,
} from '@ptah-extension/worker-protocol';
import {
  ChatConnection,
  type ChatConnectionOptions,
  type ViewProgress,
} from './chat-connection';
import {
  ControllerLedgerError,
  ControllerReceiptsLedger,
  type ControllerLedger,
  type ControllerLocation,
  type DraftRef,
} from './controller-receipts';
import {
  PreAuthPayloadExceededError,
  type MachineHistoryError,
} from './machine-connection';

const id = (value: string): Id => IdSchema.parse(value);
const WS_ID = id('ws_0123456789ab');
const WORKER_ID = id('worker-1');
const MACHINE_ID = id('machine-1');
const SESSION_ID = id('session-1');

type FakeSocket = EventEmitter & {
  send: jest.Mock;
  close: jest.Mock;
  ping: jest.Mock;
  terminate: jest.Mock;
  emitServerFrame(frame: unknown): void;
  emitRawClose(code: number): void;
};

interface RecordedRequest {
  readonly socketIndex: number;
  readonly id: string;
  readonly method: string;
  readonly params: unknown;
}

function makeLocation(
  overrides: Partial<ControllerLocation> = {},
): ControllerLocation {
  return {
    machineId: MACHINE_ID,
    workerId: WORKER_ID,
    label: 'Build Box',
    workspaceId: WS_ID,
    workspaceLabel: 'Ptah',
    ...overrides,
  };
}

function makeDraft(overrides: Partial<DraftRef> = {}): DraftRef {
  return {
    draftId: id('draft-1'),
    ownerId: id('owner-1'),
    revision: 1,
    sessionId: null,
    ...overrides,
  };
}

function logEvent(
  seq: number,
  options: {
    sessionId?: Id;
    epoch?: string;
    type?: EventFrame['type'];
    payload?: unknown;
  } = {},
): EventFrame {
  return {
    v: 1,
    kind: 'evt',
    sessionId: options.sessionId ?? SESSION_ID,
    epoch: options.epoch ?? 'epoch-1',
    seq,
    type: options.type ?? 'chat:chunk',
    ts: 1000 + seq,
    payload: options.payload ?? { text: `chunk-${seq}` },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createHarness(
  ledger: ControllerLedger,
  overrides: Partial<ChatConnectionOptions> = {},
  onRequest?: (
    req: RecordedRequest,
    socket: FakeSocket,
  ) => Promise<void> | void,
) {
  const sockets: FakeSocket[] = [];
  const transports: PassThrough[] = [];
  const guardedStreams: Duplex[] = [];
  const wsOptions: WebSocket.ClientOptions[] = [];
  const requests: RecordedRequest[] = [];
  const delays: number[] = [];
  const historyErrors: MachineHistoryError[] = [];
  const pushes: Push2[] = [];

  const replyOk = (
    socket: FakeSocket,
    requestId: string,
    result: unknown,
    v2 = false,
  ) => {
    socket.emitServerFrame(
      v2
        ? {
            v: 1,
            kind: 'res',
            id: requestId,
            ok: true,
            result,
            meta: { now: 1_700_000_000_000 },
          }
        : {
            v: 1,
            kind: 'res',
            id: requestId,
            ok: true,
            result,
          },
    );
  };

  const replyV2Error = (
    socket: FakeSocket,
    requestId: string,
    code: string,
    reason: string,
  ) => {
    socket.emitServerFrame({
      v: 1,
      kind: 'res',
      id: requestId,
      ok: false,
      error: { code, reason },
      meta: { now: 1_700_000_000_000 },
    });
  };

  const defaultRespond = (req: RecordedRequest, socket: FakeSocket) => {
    const protocol = overrides.protocolRange?.max === 2 ? 2 : 1;
    if (req.method === 'hello') {
      replyOk(socket, req.id, {
        protocol,
        worker: {
          machineId: WORKER_ID,
          displayName: 'Build Box',
          ptahVersion: '2.1.5',
        },
      });
      return;
    }
    if (req.method === 'auth') {
      replyOk(socket, req.id, {
        role: 'client',
        tokenId: 'tok-1',
        grant: { machineId: WORKER_ID, workspaceIds: [WS_ID] },
      });
      return;
    }
    if (req.method === 'controller.bind') {
      replyOk(socket, req.id, { bound: true }, true);
      return;
    }
    if (req.method === 'session.attach') {
      if (protocol === 2) {
        const result: Attach = {
          mode: 'log',
          epoch: 'epoch-1',
          fromSeq: 0,
          headSeq: 0,
          lock: { state: 'free' },
          liveState: null,
          work: [],
          outcomes: [],
          watermark: 0,
          next: null,
        };
        replyOk(socket, req.id, result, true);
      } else {
        replyOk(socket, req.id, {
          mode: 'log',
          epoch: 'epoch-1',
          fromSeq: 0,
          headSeq: 0,
        });
      }
      return;
    }
    if (req.method === 'session.detach') {
      replyOk(socket, req.id, {}, protocol === 2);
      return;
    }
    if (req.method === 'session.start') {
      const p = req.params as { operationId: Id };
      const receipt: Receipt = {
        operationId: p.operationId,
        state: 'accepted',
        work: { workspaceId: WS_ID, workId: id('work-1'), generation: 1 },
        sessionId: null,
      };
      replyOk(socket, req.id, receipt, true);
      return;
    }
    if (req.method === 'work.watch') {
      replyOk(
        socket,
        req.id,
        { epoch: 'work-epoch', revision: 1, items: [], next: null },
        true,
      );
      return;
    }
    replyOk(socket, req.id, {}, protocol === 2);
  };

  const connection = new ChatConnection({
    machineId: MACHINE_ID,
    alias: 'build-box',
    ledger,
    token: 'secret-token',
    workerMachineId: WORKER_ID,
    ptahVersion: '2.1.5',
    random: () => 0.5,
    onHistoryError: (err) => historyErrors.push(err),
    onPush: (frame) => pushes.push(frame),
    setTimer: (_cb, delay) => {
      delays.push(delay);
      return { delay } as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: () => undefined,
    createTransport: () => {
      const stream = new PassThrough();
      transports.push(stream);
      return stream;
    },
    createWebSocket: (_url, options) => {
      wsOptions.push(options);
      const createConn = (
        options as unknown as { createConnection?: () => Duplex }
      ).createConnection;
      const guarded = createConn?.();
      if (guarded) guardedStreams.push(guarded);
      const socketIndex = sockets.length;
      const socket = new EventEmitter() as FakeSocket;
      socket.emitServerFrame = (frame: unknown) => {
        socket.emit('message', Buffer.from(JSON.stringify(frame)));
      };
      socket.emitRawClose = (code: number) => {
        socket.emit('close', code, Buffer.alloc(0));
      };
      socket.send = jest.fn((raw: string) => {
        const frame = JSON.parse(raw) as {
          id: string;
          method: string;
          params: unknown;
        };
        const record: RecordedRequest = {
          socketIndex,
          id: frame.id,
          method: frame.method,
          params: frame.params,
        };
        requests.push(record);
        queueMicrotask(() => {
          if (onRequest) {
            void onRequest(record, socket);
          } else {
            defaultRespond(record, socket);
          }
        });
      });
      socket.close = jest.fn(() => socket.emitRawClose(1000));
      socket.ping = jest.fn();
      socket.terminate = jest.fn();
      guarded?.on('error', (err) => socket.emit('error', err));
      sockets.push(socket);
      queueMicrotask(() => socket.emit('open'));
      return socket as unknown as WebSocket;
    },
    ...overrides,
  });

  return {
    connection,
    sockets,
    transports,
    guardedStreams,
    wsOptions,
    requests,
    delays,
    historyErrors,
    pushes,
    replyOk,
    replyV2Error,
    defaultRespond,
  };
}

describe('ChatConnection', () => {
  let root: string;
  let ledger: ControllerReceiptsLedger;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ptah-chat-connection-'));
    ledger = await ControllerReceiptsLedger.open({
      ledgerPath: join(root, 'controller-receipts.json'),
    });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('keeps default protocol at 1..1 and uses 8 MiB ws ceiling with compression off and 1 MiB pre-auth guard', async () => {
    const h = createHarness(ledger);
    await h.connection.connect();

    expect(h.connection.state).toBe('connected');
    expect(h.connection.profile).toBe(1);
    expect(h.connection.controllerBound).toBe(false);
    expect(h.requests.map((r) => r.method)).toEqual(['hello', 'auth']);
    expect(h.requests[0].params).toMatchObject({
      protocol: SUPPORTED_PROTOCOL_RANGE,
    });
    expect(h.wsOptions[0].maxPayload).toBe(
      ClientInbound.authenticatedV1HistoryBytes,
    );
    expect(h.wsOptions[0].perMessageDeflate).toBe(false);
    h.connection.dispose();
  });

  it('binds immutable ledger installation at profile 2 auth, persists commands before send, and rejects forged installation, duplicate sends, changed worker, and delayed sockets', async () => {
    const sendOrder: string[] = [];
    const realRecord = ledger.record.bind(ledger);
    jest
      .spyOn(ledger, 'record')
      .mockImplementation(async (location, command, draft, method) => {
        sendOrder.push(`ledger:${command.operationId}`);
        return realRecord(location, command, draft, method);
      });

    const delayedStart = deferred<void>();
    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      async (req, socket) => {
        if (req.method === 'session.start') {
          const p = req.params as { operationId: Id; controllerId: Id };
          sendOrder.push(`wire:${p.operationId}:${p.controllerId}`);
          if (p.operationId === 'op-delayed') {
            await delayedStart.promise;
          }
        }
        h.defaultRespond(req, socket);
      },
    );

    await h.connection.connect();
    expect(h.connection.profile).toBe(2);
    expect(h.connection.controllerBound).toBe(true);
    expect(h.requests.map((r) => r.method)).toEqual([
      'hello',
      'auth',
      'controller.bind',
    ]);
    expect(h.requests[2].params).toEqual({
      controllerId: ledger.installation,
    });

    // work.watch succeeds once controller.bind completed.
    await expect(
      h.connection.callV2('work.watch', { epoch: 'work-epoch', revision: 0 }),
    ).resolves.toMatchObject({ revision: 1 });

    // Persist Command to ledger BEFORE wire send, always stamping ledger.installation.
    const startParams = {
      operationId: id('op-1'),
      workspaceId: WS_ID,
      prompt: 'hello remote',
      wait: { questionMs: 300_000, hookMs: 60_000 },
      settings: {
        mode: 'ask' as const,
        model: 'claude-sonnet',
        effort: 'medium' as const,
        catalogRevision: 1,
      },
    };
    const receipt = await h.connection.sendCommand(
      'session.start',
      makeLocation(),
      startParams,
      makeDraft(),
    );
    expect(receipt.state).toBe('accepted');
    expect(sendOrder).toEqual([
      'ledger:op-1',
      `wire:op-1:${ledger.installation}`,
    ]);

    // Duplicate send with same operationId is rejected without hitting wire.
    const wireCountBeforeDup = h.requests.length;
    await expect(
      h.connection.sendCommand(
        'session.start',
        makeLocation(),
        startParams,
        makeDraft(),
      ),
    ).rejects.toMatchObject({ code: 'DUPLICATE_OPERATION' });
    expect(h.requests).toHaveLength(wireCountBeforeDup);

    // Caller-supplied controllerId is rejected at runtime.
    await expect(
      h.connection.sendCommand(
        'session.start',
        makeLocation(),
        {
          ...startParams,
          operationId: id('op-forged'),
          controllerId: id('forged-install'),
        } as unknown as typeof startParams,
        makeDraft(),
      ),
    ).rejects.toMatchObject({ code: 'INSTALLATION_MISMATCH' });

    // Changed worker identity is rejected before persisting or sending.
    await expect(
      h.connection.sendCommand(
        'session.start',
        makeLocation({ workerId: id('different-worker') }),
        { ...startParams, operationId: id('op-wrong-worker') },
        makeDraft(),
      ),
    ).rejects.toMatchObject({ code: 'PAIRING_REJECTED' });
    expect(ledger.get(id('op-wrong-worker'))).toBeUndefined();

    // Delayed socket reply after replacement is rejected.
    const pendingDelayed = h.connection.sendCommand(
      'session.start',
      makeLocation(),
      { ...startParams, operationId: id('op-delayed') },
      makeDraft(),
    );
    await Promise.resolve();
    await Promise.resolve();
    h.sockets[0].emitRawClose(1006);
    delayedStart.resolve();
    await expect(pendingDelayed).rejects.toBeInstanceOf(WorkerClientError);

    h.connection.dispose();
  });

  it('rejects a worker identity change during connect without sending the token', async () => {
    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      (req, socket) => {
        if (req.method === 'hello') {
          h.replyOk(socket, req.id, {
            protocol: 2,
            worker: {
              machineId: id('imposter-worker'),
              displayName: 'Imposter',
              ptahVersion: '2.1.5',
            },
          });
          return;
        }
        h.defaultRespond(req, socket);
      },
    );

    await expect(h.connection.connect()).rejects.toMatchObject({
      code: 'PAIRING_REJECTED',
    });
    expect(h.connection.state).toBe('unpaired');
    expect(h.connection.reason).toBe('worker-identity-changed');
    expect(h.requests.map((r) => r.method)).toEqual(['hello']);
    h.connection.dispose();
  });

  it('never sends on the wire when ledger persistence fails before send', async () => {
    const failingLedger = {
      installation: ledger.installation,
      record: jest.fn(async () => {
        throw new ControllerLedgerError('WRITE_FAILED', 'disk full');
      }),
    };
    const h = createHarness(failingLedger, {
      protocolRange: PROFILE2_PROTOCOL_RANGE,
    });
    await h.connection.connect();
    const beforeSend = h.requests.length;

    await expect(
      h.connection.sendCommand(
        'session.start',
        makeLocation(),
        {
          operationId: id('op-disk-full'),
          workspaceId: WS_ID,
          prompt: 'hi',
          wait: { questionMs: 300_000, hookMs: 60_000 },
          settings: {
            mode: 'ask',
            model: 'claude-sonnet',
            effort: null,
            catalogRevision: 1,
          },
        },
        makeDraft(),
      ),
    ).rejects.toMatchObject({ code: 'WRITE_FAILED' });

    expect(h.requests).toHaveLength(beforeSend);
    h.connection.dispose();
  });

  it('reference-counts session attach across owners and ignores stale handle detach after reopen', async () => {
    const h = createHarness(ledger, {
      protocolRange: PROFILE2_PROTOCOL_RANGE,
    });
    await h.connection.connect();

    const owner1 = h.connection.openView({
      ownerId: id('owner-1'),
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    const owner2 = h.connection.openView({
      ownerId: id('owner-2'),
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });

    await owner1.attach();
    expect(h.connection.getAttachRefCount(SESSION_ID)).toBe(1);
    await owner2.attach();
    expect(h.connection.getAttachRefCount(SESSION_ID)).toBe(2);

    // Detaching first owner decrements refcount but does NOT send session.detach.
    await owner1.detach();
    expect(h.connection.getAttachRefCount(SESSION_ID)).toBe(1);
    expect(
      h.requests.filter((r) => r.method === 'session.detach'),
    ).toHaveLength(0);

    // Reopen owner1 with a fresh handle; calling stale owner1.detach() must NOT detach reopened owner1.
    const owner1Reopened = h.connection.openView({
      ownerId: id('owner-1'),
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    await owner1Reopened.attach();
    expect(h.connection.getAttachRefCount(SESSION_ID)).toBe(2);

    await owner1.detach();
    expect(h.connection.getAttachRefCount(SESSION_ID)).toBe(2);
    expect(
      h.requests.filter((r) => r.method === 'session.detach'),
    ).toHaveLength(0);

    // Detaching both active owners drops refcount to 0 and sends session.detach once.
    await owner1Reopened.detach();
    expect(h.connection.getAttachRefCount(SESSION_ID)).toBe(1);
    expect(
      h.requests.filter((r) => r.method === 'session.detach'),
    ).toHaveLength(0);

    await owner2.detach();
    expect(h.connection.getAttachRefCount(SESSION_ID)).toBe(0);
    expect(
      h.requests.filter((r) => r.method === 'session.detach'),
    ).toHaveLength(1);
    h.connection.dispose();
  });

  it('forgets a closed view, and keeps a detached or reopened one', async () => {
    const h = createHarness(ledger, {
      protocolRange: PROFILE2_PROTOCOL_RANGE,
    });
    await h.connection.connect();
    const open = () =>
      h.connection.openView({
        ownerId: id('owner-1'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
      });
    const progress = () =>
      h.connection.getViewProgress(id('owner-1'), SESSION_ID);
    const detaches = () =>
      h.requests.filter((r) => r.method === 'session.detach').length;

    const first = open();
    await first.attach();
    await first.detach();
    expect(progress()).toMatchObject({ attached: false });
    await first.attach();
    expect(progress()).toMatchObject({ attached: true });

    const second = open();
    await second.attach();
    await first.close();
    expect(progress()).toMatchObject({ attached: true });
    expect(h.connection.getAttachRefCount(SESSION_ID)).toBe(1);
    expect(detaches()).toBe(1);

    // A view that opens while the detach is on its way is a new one.
    const closing = second.close();
    expect(progress()).toBeUndefined();
    const third = open();
    await closing;
    expect(progress()).toMatchObject({ attached: false });
    expect(detaches()).toBe(2);
    await expect(second.attach()).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
    });

    await third.close();
    expect(progress()).toBeUndefined();
    expect(h.connection.getAttachRefCount(SESSION_ID)).toBe(0);
    h.connection.dispose();
  });

  it('handles offline open without promoting or deduplicating detached received-only frames', async () => {
    const receivedSeqs: number[] = [];
    const h = createHarness(ledger, {
      protocolRange: PROFILE2_PROTOCOL_RANGE,
    });

    // Open view while machine is offline.
    const view = h.connection.openView(
      {
        ownerId: id('offline-tab'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
        autoAttach: false,
      },
      {
        onEvent: (evt) => receivedSeqs.push(evt.seq),
      },
    );
    expect(view.getProgress()).toEqual({
      generation: 1,
      attached: false,
      applied: null,
      received: null,
    });

    // Machine connects; frames arrive while view is still detached (e.g. another subscription).
    await h.connection.connect();
    h.sockets[0].emitServerFrame(logEvent(1));
    h.sockets[0].emitServerFrame(logEvent(9));
    h.sockets[0].emitServerFrame(logEvent(17));

    // Transport high-water moved to 17, but applied stays null and nothing was delivered.
    expect(view.getProgress()).toEqual({
      generation: 1,
      attached: false,
      applied: null,
      received: { epoch: 'epoch-1', afterSeq: 17 },
    });
    expect(receivedSeqs).toEqual([]);

    // Explicit attach starts at zero (applied is null, NOT received=17).
    await view.attach();
    const attachReq = h.requests.find((r) => r.method === 'session.attach');
    expect(attachReq?.params).toEqual({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });

    for (let seq = 1; seq <= 17; seq += 1) {
      h.sockets[0].emitServerFrame(logEvent(seq));
    }
    expect(receivedSeqs).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));
    expect(view.getProgress().applied).toEqual({
      epoch: 'epoch-1',
      afterSeq: 17,
    });
    h.connection.dispose();
  });

  it('serializes overlapping auto-attach and explicit attach, fences earlier attempts, and buffers arrivals through attach completion', async () => {
    const autoGate = deferred<void>();
    const autoStarted = deferred<void>();
    const delivered: number[] = [];
    let attachCalls = 0;

    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      async (req, socket) => {
        if (req.method === 'session.attach') {
          attachCalls += 1;
          if (attachCalls === 1) {
            autoStarted.resolve();
            // Deliver a live frame while auto-attach is in flight, then wait.
            socket.emitServerFrame(logEvent(5));
            await autoGate.promise;
            h.replyOk(
              socket,
              req.id,
              {
                mode: 'log',
                epoch: 'epoch-1',
                fromSeq: 0,
                headSeq: 5,
                lock: { state: 'free' },
                liveState: null,
                work: [],
                outcomes: [],
                watermark: 5,
                next: null,
              },
              true,
            );
            return;
          }
          // Second (explicit) attach: emit frames 2, 3 while in flight before replying!
          socket.emitServerFrame(logEvent(2));
          socket.emitServerFrame(logEvent(3));
          h.replyOk(
            socket,
            req.id,
            {
              mode: 'log',
              epoch: 'epoch-1',
              fromSeq: 0,
              headSeq: 3,
              lock: { state: 'free' },
              liveState: null,
              work: [],
              outcomes: [],
              watermark: 3,
              next: null,
            },
            true,
          );
          return;
        }
        h.defaultRespond(req, socket);
      },
    );

    const view = h.connection.openView(
      {
        ownerId: id('overlap-tab'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
        autoAttach: true,
      },
      {
        onEvent: (evt) => delivered.push(evt.seq),
      },
    );

    const connecting = h.connection.connect();
    await autoStarted.promise;

    // While auto-attach is in flight, trigger an explicit attach.
    const explicitAttach = view.attach({ fromCursor: null });
    // Release the fenced auto-attach.
    autoGate.resolve();
    await connecting;
    await explicitAttach;

    // Explicit attach ran strictly after auto-attach (serialized, never overlapping).
    expect(attachCalls).toBe(2);
    // Frames 2 and 3 arrived during explicit attach and were buffered (waiting for 1).
    expect(delivered).toEqual([]);
    expect(view.getProgress().applied).toBeNull();
    expect(view.getProgress().received).toEqual({
      epoch: 'epoch-1',
      afterSeq: 5,
    });

    // When frame 1 arrives, 1, 2, 3 drain contiguously in exact order!
    h.sockets[0].emitServerFrame(logEvent(1));
    expect(delivered).toEqual([1, 2, 3]);
    expect(view.getProgress().applied).toEqual({
      epoch: 'epoch-1',
      afterSeq: 3,
    });
    h.connection.dispose();
  });

  it('restarts the view cursor when a profile 1 cursor past the head answers fromSeq 0', async () => {
    const delivered: number[] = [];
    let attaches = 0;
    const h = createHarness(ledger, {}, (req, socket) => {
      if (req.method !== 'session.attach') {
        h.defaultRespond(req, socket);
        return;
      }
      attaches += 1;
      const { afterSeq } = req.params as { afterSeq: number };
      // The worker kept its epoch but lost the tail: the baseline is record 1.
      h.replyOk(socket, req.id, {
        mode: 'log',
        epoch: 'epoch-1',
        fromSeq: attaches === 1 ? 0 : afterSeq,
        headSeq: attaches === 1 ? 0 : 1,
      });
    });
    const view = h.connection.openView(
      {
        ownerId: id('restart-tab'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
        autoAttach: false,
      },
      { onEvent: (evt) => delivered.push(evt.seq) },
    );
    await h.connection.connect();
    await view.attach({ fromCursor: null });
    for (let seq = 1; seq <= 6; seq += 1) {
      h.sockets[0].emitServerFrame(logEvent(seq));
    }
    expect(view.getProgress().applied).toEqual({
      epoch: 'epoch-1',
      afterSeq: 6,
    });
    delivered.length = 0;
    // The next attach starts at the applied cursor 6, past the head 1.
    await view.attach();
    expect(
      h.requests.filter((r) => r.method === 'session.attach'),
    ).toHaveLength(3);
    // The replay starts at record 1, below the old cursor 6.
    h.sockets[0].emitServerFrame(logEvent(1));
    h.sockets[0].emitServerFrame(logEvent(2));
    expect(delivered).toEqual([1, 2]);
    h.connection.dispose();
  });

  it('holds out-of-order frames without advancing applied progress and replays from applied on reconnect', async () => {
    const delivered: number[] = [];
    const progressTrace: ViewProgress[] = [];
    const h = createHarness(ledger, {
      protocolRange: PROFILE2_PROTOCOL_RANGE,
    });
    await h.connection.connect();

    const view = h.connection.openView(
      {
        ownerId: id('ooo-tab'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
      },
      {
        onEvent: (evt, progress) => {
          delivered.push(evt.seq);
          progressTrace.push(progress);
        },
      },
    );
    await view.attach();

    // Send 3, 2, then 1 out of order.
    h.sockets[0].emitServerFrame(logEvent(3));
    expect(delivered).toEqual([]);
    expect(view.getProgress().applied).toBeNull();
    expect(view.getProgress().received).toEqual({
      epoch: 'epoch-1',
      afterSeq: 3,
    });

    h.sockets[0].emitServerFrame(logEvent(2));
    expect(delivered).toEqual([]);
    expect(view.getProgress().applied).toBeNull();

    h.sockets[0].emitServerFrame(logEvent(1));
    expect(delivered).toEqual([1, 2, 3]);
    expect(view.getProgress().applied).toEqual({
      epoch: 'epoch-1',
      afterSeq: 3,
    });

    // Now send 5 (gap at 4), then disconnect before 4 arrives.
    h.sockets[0].emitServerFrame(logEvent(5));
    expect(view.getProgress().applied).toEqual({
      epoch: 'epoch-1',
      afterSeq: 3,
    });
    expect(view.getProgress().received).toEqual({
      epoch: 'epoch-1',
      afterSeq: 5,
    });

    h.sockets[0].emitRawClose(1006);
    await h.connection.retry();

    // Auto-reattach must replay from applied (3), NEVER from received (5).
    const lastAttach = h.requests
      .filter((r) => r.method === 'session.attach')
      .at(-1);
    expect(lastAttach?.params).toEqual({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
      cursorPosition: { epoch: 'epoch-1', afterSeq: 3 },
    });
    h.connection.dispose();
  });

  it('ignores stale callbacks from obsolete sockets and detached views', async () => {
    const delivered: number[] = [];
    const h = createHarness(ledger, {
      protocolRange: PROFILE2_PROTOCOL_RANGE,
    });
    await h.connection.connect();

    const view = h.connection.openView(
      {
        ownerId: id('stale-tab'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
      },
      { onEvent: (evt) => delivered.push(evt.seq) },
    );
    await view.attach();

    const oldSocket = h.sockets[0];
    oldSocket.emitRawClose(1006);
    await h.connection.retry();

    // Late frames, pushes, and close from the obsolete socket are ignored.
    oldSocket.emitServerFrame(logEvent(1));
    oldSocket.emitServerFrame({
      v: 1,
      kind: 'ctl',
      type: 'capacity.changed',
      payload: { limit: 4, used: 1, revision: 1 },
    });
    oldSocket.emitRawClose(4401);

    expect(delivered).toEqual([]);
    expect(h.pushes).toEqual([]);
    expect(h.connection.state).toBe('connected');

    // After detach, frames on the live socket are ignored for this view.
    await view.detach();
    h.sockets[1].emitServerFrame(logEvent(1));
    expect(delivered).toEqual([]);
    expect(view.getProgress().applied).toBeNull();
    h.connection.dispose();
  });

  it('advances applied progress in profile 2 only after P2 completely validates and assembles HistoryPage frames, and suppresses retry on HistoryError and close 1009', async () => {
    const delivered: EventFrame[] = [];
    const viewErrors: MachineHistoryError[] = [];
    const snapshots: unknown[] = [];

    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      (req, socket) => {
        if (req.method === 'session.attach') {
          const p = req.params as { sessionId: Id };
          if (p.sessionId === id('snapshot-session')) {
            const snapPage: HistoryPage = {
              v: 1,
              kind: 'history',
              source: 'snapshot',
              requestId: req.id,
              snapshotId: id('snap-1'),
              workspaceId: WS_ID,
              sessionId: p.sessionId,
              watermark: { epoch: 'snap-epoch', afterSeq: 0 },
              pages: 1,
              eventCount: 1,
              index: 0,
              live: false,
              events: [
                {
                  id: 'ev-snap-1',
                  eventType: 'text_delta',
                  timestamp: 100,
                  messageId: 'm-1',
                  blockIndex: 0,
                  delta: 'from snapshot',
                },
              ],
            };
            const wireAttach: WireAttach = {
              mode: 'snapshot',
              live: false,
              events: [],
              lock: { state: 'free' },
              liveState: null,
              work: [],
              outcomes: [],
              watermark: 0,
              next: null,
              history: {
                source: 'snapshot',
                requestId: req.id,
                snapshotId: id('snap-1'),
                workspaceId: WS_ID,
                sessionId: p.sessionId,
                watermark: { epoch: 'snap-epoch', afterSeq: 0 },
                pages: 1,
                eventCount: 1,
                live: false,
              },
            };
            socket.emitServerFrame(snapPage);
            h.replyOk(socket, req.id, wireAttach, true);
            return;
          }
          if (p.sessionId === id('oversize-snap-session')) {
            h.replyV2Error(
              socket,
              req.id,
              'HISTORY_TOO_LARGE',
              'Snapshot exceeded limit.',
            );
            return;
          }
        }
        h.defaultRespond(req, socket);
      },
    );

    await h.connection.connect();

    // 1. Validated multi-page baseline only advances applied after final page completes.
    const logView = h.connection.openView(
      {
        ownerId: id('p2-log'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
      },
      {
        onEvent: (evt) => delivered.push(evt),
        onHistoryError: (err) => viewErrors.push(err),
      },
    );
    await logView.attach();
    const attachReqId = h.requests.find(
      (r) => r.method === 'session.attach',
    )?.id;
    expect(attachReqId).toBeDefined();

    const page0: HistoryPage = {
      v: 1,
      kind: 'history',
      source: 'baseline',
      requestId: attachReqId as string,
      snapshotId: id('base-1'),
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
      watermark: { epoch: 'epoch-1', afterSeq: 5 },
      pages: 2,
      eventCount: 2,
      index: 0,
      seq: 5,
      ts: 5000,
      historyMark: { count: 2, lastEventId: 'ev-2' },
      events: [
        {
          id: 'ev-1',
          eventType: 'text_delta',
          timestamp: 10,
          messageId: 'm-1',
          blockIndex: 0,
          delta: 'part-1',
        },
      ],
    };
    const page1: HistoryPage = {
      ...page0,
      index: 1,
      events: [
        {
          id: 'ev-2',
          eventType: 'text_delta',
          timestamp: 20,
          messageId: 'm-1',
          blockIndex: 0,
          delta: 'part-2',
        },
      ],
    };

    // After page 0 alone, applied MUST NOT advance.
    h.sockets[0].emitServerFrame(page0);
    expect(delivered).toHaveLength(0);
    expect(logView.getProgress().applied).toBeNull();

    // After page 1 completes validation, assembled worker:baseline advances applied to 5.
    h.sockets[0].emitServerFrame(page1);
    expect(delivered).toHaveLength(1);
    expect(delivered[0].type).toBe('worker:baseline');
    expect(logView.getProgress().applied).toEqual({
      epoch: 'epoch-1',
      afterSeq: 5,
    });

    // 2. Profile 2 snapshot resolves assembled events without creating a log cursor.
    const snapView = h.connection.openView(
      {
        ownerId: id('p2-snap'),
        workspaceId: WS_ID,
        sessionId: id('snapshot-session'),
      },
      { onSnapshot: (snap) => snapshots.push(snap) },
    );
    const snapResult = await snapView.attach();
    expect(snapResult.profile).toBe(2);
    expect(snapshots).toHaveLength(1);
    expect(snapView.getProgress().applied).toBeNull();

    // 3. Snapshot HISTORY_TOO_LARGE rejects and does not auto-retry.
    const failSnapView = h.connection.openView({
      ownerId: id('p2-snap-fail'),
      workspaceId: WS_ID,
      sessionId: id('oversize-snap-session'),
    });
    await expect(failSnapView.attach()).rejects.toMatchObject({
      code: 'HISTORY_TOO_LARGE',
    });
    expect(h.delays).toEqual([]);

    // 4. Baseline HistoryError keeps applied cursor at 5 and suppresses automatic retry.
    const historyErr: HistoryError = {
      v: 1,
      kind: 'history-error',
      requestId: attachReqId as string,
      sessionId: SESSION_ID,
      watermark: { epoch: 'epoch-1', afterSeq: 6 },
      code: 'TOO_LARGE',
    };
    h.sockets[0].emitServerFrame(historyErr);
    expect(logView.getProgress().applied).toEqual({
      epoch: 'epoch-1',
      afterSeq: 5,
    });
    expect(logView.getProgress().attached).toBe(false);
    expect(viewErrors.at(-1)).toMatchObject({
      source: 'history-error',
      code: 'HISTORY_TOO_LARGE',
    });
    await expect(logView.attach({ auto: true })).rejects.toMatchObject({
      code: 'HISTORY_FAILED',
    });
    expect(h.delays).toEqual([]);

    // 5. WebSocket close 1009 stops without scheduling a reconnect loop.
    h.sockets[0].emitRawClose(1009);
    expect(h.connection.state).toBe('offline');
    expect(h.delays).toEqual([]);
    expect(h.connection.historyError).toMatchObject({
      source: 'oversize',
      code: 'HISTORY_TOO_LARGE',
      closeCode: 1009,
    });
    h.connection.dispose();
  });

  it('rejects > 1 MiB pre-auth incoming stream bytes before ws buffering and suppresses reconnect loop', async () => {
    const h = createHarness(ledger, {}, () => undefined);
    const pending = h.connection.connect();
    await Promise.resolve();
    await Promise.resolve();

    let streamErr: Error | undefined;
    h.guardedStreams[0].on('error', (err) => {
      streamErr = err;
    });
    h.transports[0].write(Buffer.alloc(ClientInbound.normalBytes + 1, 0x78));

    await expect(pending).rejects.toThrow();
    expect(streamErr).toBeInstanceOf(PreAuthPayloadExceededError);
    expect(h.delays).toEqual([]);
    expect(h.connection.historyError).toMatchObject({
      source: 'oversize',
      code: 'PRE_AUTH_PAYLOAD_EXCEEDED',
      closeCode: 1009,
    });
    h.connection.dispose();
  });

  it('rejects commands whose params workspace differs from location.workspaceId before recording or sending (S1)', async () => {
    const otherWorkspace = id('ws_other999999');
    const h = createHarness(ledger, { protocolRange: PROFILE2_PROTOCOL_RANGE });
    await h.connection.connect();
    const requestCountBefore = h.requests.length;

    await expect(
      h.connection.sendCommand(
        'session.start',
        makeLocation({ workspaceId: WS_ID }),
        {
          operationId: id('op-wrong-ws-start'),
          workspaceId: otherWorkspace,
          prompt: 'hello wrong workspace',
          wait: { questionMs: 300_000, hookMs: 60_000 },
          settings: {
            mode: 'ask',
            model: 'claude-sonnet',
            effort: 'medium',
            catalogRevision: 1,
          },
        },
        makeDraft(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    expect(ledger.get(id('op-wrong-ws-start'))).toBeUndefined();
    expect(h.requests).toHaveLength(requestCountBefore);

    await expect(
      h.connection.sendCommand(
        'session.mode.set',
        makeLocation({ workspaceId: WS_ID }),
        {
          operationId: id('op-wrong-ws-mode'),
          target: { workspaceId: otherWorkspace, sessionId: SESSION_ID },
          revision: 1,
          mode: 'plan',
        },
        makeDraft(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    expect(ledger.get(id('op-wrong-ws-mode'))).toBeUndefined();
    expect(h.requests).toHaveLength(requestCountBefore);

    h.connection.dispose();
  });

  it('persists a received receipt and reports unknown instead of NOT_CONNECTED when the connection changes after send (S2)', async () => {
    const opId = id('op-accepted-then-close');
    const workRef = {
      workspaceId: WS_ID,
      workId: id('work-accepted'),
      generation: 2,
    };
    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      (req, socket) => {
        if (req.method === 'session.start') {
          const receipt: Receipt = {
            operationId: opId,
            state: 'accepted',
            work: workRef,
            sessionId: SESSION_ID,
          };
          h.replyOk(socket, req.id, receipt, true);
          // Connection closes right after the reply is delivered, before sendCommand resumes.
          socket.emitRawClose(1006);
          return;
        }
        h.defaultRespond(req, socket);
      },
    );
    await h.connection.connect();

    const outcome = await h.connection.sendCommand(
      'session.start',
      makeLocation(),
      {
        operationId: opId,
        workspaceId: WS_ID,
        prompt: 'accepted before close',
        wait: { questionMs: 300_000, hookMs: 60_000 },
        settings: {
          mode: 'ask',
          model: 'claude-sonnet',
          effort: 'medium',
          catalogRevision: 1,
        },
      },
      makeDraft(),
    );

    expect(outcome).toEqual({
      operationId: opId,
      state: 'unknown',
      work: workRef,
    });
    expect(ledger.get(opId)).toMatchObject({
      operationId: opId,
      state: 'accepted',
      work: workRef,
      sessionId: SESSION_ID,
    });

    const reopened = await ControllerReceiptsLedger.open({
      ledgerPath: ledger.path,
    });
    expect(reopened.get(opId)?.state).toBe('accepted');
    h.connection.dispose();
  });

  it('marks a never-sent recorded command as refused when the connection changes before wire send (minor)', async () => {
    const opId = id('op-never-sent');
    const recordGate = deferred<void>();
    const realRecord = ledger.record.bind(ledger);
    jest
      .spyOn(ledger, 'record')
      .mockImplementationOnce(async (location, command, draft, method) => {
        await realRecord(location, command, draft, method);
        await recordGate.promise;
      });

    const h = createHarness(ledger, { protocolRange: PROFILE2_PROTOCOL_RANGE });
    await h.connection.connect();
    const requestsBefore = h.requests.length;

    const pending = h.connection.sendCommand(
      'session.start',
      makeLocation(),
      {
        operationId: opId,
        workspaceId: WS_ID,
        prompt: 'never reaches wire',
        wait: { questionMs: 300_000, hookMs: 60_000 },
        settings: {
          mode: 'ask',
          model: 'claude-sonnet',
          effort: 'medium',
          catalogRevision: 1,
        },
      },
      makeDraft(),
    );

    await Promise.resolve();
    h.sockets[0].emitRawClose(1006);
    recordGate.resolve();

    await expect(pending).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    expect(h.requests).toHaveLength(requestsBefore);
    expect(ledger.get(opId)?.state).toBe('refused');

    const reopened = await ControllerReceiptsLedger.open({
      ledgerPath: ledger.path,
    });
    expect(reopened.get(opId)?.state).toBe('refused');
    h.connection.dispose();
  });

  it('marks view gapped, notifies onGap, and re-attaches once from applied on attach-buffer overflow (S4)', async () => {
    const attachGates = [deferred<void>(), deferred<void>()];
    let attachCount = 0;
    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      async (req, socket) => {
        if (req.method === 'session.attach') {
          const gate = attachGates[attachCount++];
          if (gate) await gate.promise;
          h.defaultRespond(req, socket);
          return;
        }
        h.defaultRespond(req, socket);
      },
    );
    await h.connection.connect();

    const gaps: Array<{ reason: string; progress: ViewProgress }> = [];
    const view = h.connection.openView(
      {
        ownerId: id('gap-attach-tab'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
      },
      {
        onGap: (gap, progress) => {
          gaps.push({ reason: gap.reason, progress });
        },
      },
    );

    const firstAttach = view.attach();
    await Promise.resolve();
    await Promise.resolve();

    // Emit 1025 frames (> MAX_BUFFERED_ATTACH_FRAMES=1024) while attach #1 is in flight.
    for (let seq = 1; seq <= 1025; seq++) {
      h.sockets[0].emitServerFrame(logEvent(seq));
    }
    attachGates[0].resolve();
    await firstAttach;

    expect(gaps).toHaveLength(1);
    expect(gaps[0].reason).toBe('attach-buffer-overflow');
    expect(gaps[0].progress.gapped).toBe(true);
    expect(gaps[0].progress.attached).toBe(false);
    expect(gaps[0].progress.applied).toEqual({
      epoch: 'epoch-1',
      afterSeq: 1024,
    });

    // Wait for chained automatic re-attach #2 to send on the wire.
    await Promise.resolve();
    await Promise.resolve();
    const attachReqsAfterFirst = h.requests.filter(
      (r) => r.method === 'session.attach',
    );
    expect(attachReqsAfterFirst).toHaveLength(2);
    expect(attachReqsAfterFirst[1].params).toEqual({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
      cursorPosition: { epoch: 'epoch-1', afterSeq: 1024 },
    });

    // If re-attach #2 ALSO overflows, notify onGap and keep gapped without looping a 3rd attach.
    for (let seq = 1025; seq <= 2050; seq++) {
      h.sockets[0].emitServerFrame(logEvent(seq));
    }
    attachGates[1].resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(gaps).toHaveLength(2);
    expect(view.getProgress().gapped).toBe(true);
    expect(view.getProgress().attached).toBe(false);
    expect(
      h.requests.filter((r) => r.method === 'session.attach'),
    ).toHaveLength(2);

    h.connection.dispose();
  });

  it('gaps and reattaches an attached view of the session when another view attach fails after it was sent', async () => {
    let attachCount = 0;
    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      async (req, socket) => {
        if (req.method === 'session.attach' && ++attachCount === 2) {
          h.replyV2Error(socket, req.id, 'HISTORY_FAILED', 'Replay failed.');
          return;
        }
        h.defaultRespond(req, socket);
      },
    );
    await h.connection.connect();

    const gaps: string[] = [];
    const viewA = h.connection.openView(
      { ownerId: id('shared-a'), workspaceId: WS_ID, sessionId: SESSION_ID },
      { onGap: (gap) => gaps.push(gap.reason) },
    );
    const viewB = h.connection.openView({
      ownerId: id('shared-b'),
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    await viewA.attach();
    await expect(viewB.attach()).rejects.toMatchObject({
      code: 'HISTORY_FAILED',
    });

    expect(gaps).toEqual(['shared-attach-failed']);
    // A reattaches on the same connection and restores the subscription.
    await new Promise((resolve) => setImmediate(resolve));
    expect(
      h.requests.filter((req) => req.method === 'session.attach'),
    ).toHaveLength(3);
    expect(viewA.getProgress().attached).toBe(true);
    expect(viewB.getProgress().attached).toBe(false);
    h.connection.dispose();
  });

  it('reattaches an attached view each time another view attach fails on an idle session', async () => {
    let attachCount = 0;
    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      async (req, socket) => {
        if (req.method === 'session.attach') {
          attachCount += 1;
          // Attach 1 is A, 2 is B (fails), 3 is A's reattach, 4 is B again
          // (fails), 5 is A's second reattach.
          if (attachCount === 2 || attachCount === 4) {
            h.replyV2Error(socket, req.id, 'HISTORY_FAILED', 'Replay failed.');
            return;
          }
        }
        h.defaultRespond(req, socket);
      },
    );
    await h.connection.connect();

    const gaps: string[] = [];
    const viewA = h.connection.openView(
      { ownerId: id('idle-a'), workspaceId: WS_ID, sessionId: SESSION_ID },
      { onGap: (gap) => gaps.push(gap.reason) },
    );
    const viewB = h.connection.openView({
      ownerId: id('idle-b'),
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    await viewA.attach();

    await expect(viewB.attach()).rejects.toMatchObject({
      code: 'HISTORY_FAILED',
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(viewA.getProgress().attached).toBe(true);

    // No event arrives between the two failures, so A's applied cursor
    // does not move past its gap guard.
    await expect(viewB.attach()).rejects.toMatchObject({
      code: 'HISTORY_FAILED',
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(gaps).toEqual(['shared-attach-failed', 'shared-attach-failed']);
    expect(
      h.requests.filter((req) => req.method === 'session.attach'),
    ).toHaveLength(5);
    expect(viewA.getProgress().attached).toBe(true);
    expect(viewB.getProgress().attached).toBe(false);
    h.connection.dispose();
  });

  it('keeps an attached view attached when another view is detached while its attach is in flight', async () => {
    let attachCount = 0;
    let releaseB: (() => void) | undefined;
    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      async (req, socket) => {
        if (req.method === 'session.attach' && ++attachCount === 2) {
          releaseB = () => h.defaultRespond(req, socket);
          return;
        }
        h.defaultRespond(req, socket);
      },
    );
    await h.connection.connect();

    const gaps: string[] = [];
    const viewA = h.connection.openView(
      { ownerId: id('fence-a'), workspaceId: WS_ID, sessionId: SESSION_ID },
      { onGap: (gap) => gaps.push(gap.reason) },
    );
    const viewB = h.connection.openView({
      ownerId: id('fence-b'),
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    await viewA.attach();

    const attachB = viewB.attach();
    await new Promise((resolve) => setImmediate(resolve));
    expect(releaseB).toBeDefined();
    await viewB.detach();
    releaseB?.();
    await expect(attachB).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(gaps).toEqual([]);
    expect(
      h.requests.filter((req) => req.method === 'session.attach'),
    ).toHaveLength(2);
    expect(viewA.getProgress().attached).toBe(true);
    h.connection.dispose();
  });

  it('marks view gapped, notifies onGap, and re-attaches once from applied when held frames fill (S4)', async () => {
    const h = createHarness(ledger, { protocolRange: PROFILE2_PROTOCOL_RANGE });
    await h.connection.connect();

    const gaps: Array<{ reason: string; progress: ViewProgress }> = [];
    const view = h.connection.openView(
      {
        ownerId: id('gap-held-tab'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
      },
      {
        onGap: (gap, progress) => {
          gaps.push({ reason: gap.reason, progress });
        },
      },
    );
    await view.attach();

    // Advance applied to 1, then skip 2 and emit 513 out-of-order frames (3..515).
    h.sockets[0].emitServerFrame(logEvent(1));
    for (let seq = 3; seq <= 515; seq++) {
      h.sockets[0].emitServerFrame(logEvent(seq));
    }

    expect(gaps).toHaveLength(1);
    expect(gaps[0].reason).toBe('held-frames-overflow');
    expect(gaps[0].progress.gapped).toBe(true);
    expect(gaps[0].progress.attached).toBe(false);
    expect(gaps[0].progress.applied).toEqual({ epoch: 'epoch-1', afterSeq: 1 });

    // Wait for the one automatic re-attach to complete.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const attachReqs = h.requests.filter((r) => r.method === 'session.attach');
    expect(attachReqs).toHaveLength(2);
    expect(attachReqs[1].params).toEqual({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
      cursorPosition: { epoch: 'epoch-1', afterSeq: 1 },
    });

    // If the gap persists and overflows heldFrames again without progress advancing,
    // no second automatic re-attach is sent.
    for (let seq = 3; seq <= 515; seq++) {
      h.sockets[0].emitServerFrame(logEvent(seq));
    }
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(gaps).toHaveLength(2);
    expect(view.getProgress().gapped).toBe(true);
    expect(view.getProgress().attached).toBe(false);
    expect(
      h.requests.filter((r) => r.method === 'session.attach'),
    ).toHaveLength(2);

    h.connection.dispose();
  });

  it('does not advance applied or report CONNECTION_CLOSED when onEvent throws, and replays the failed event on re-attach (M5)', async () => {
    const attachGate = deferred<void>();
    let gateAttach = true;
    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      async (req, socket) => {
        if (req.method === 'session.attach' && gateAttach) {
          gateAttach = false;
          await attachGate.promise;
        }
        h.defaultRespond(req, socket);
      },
    );
    await h.connection.connect();

    const delivered: number[] = [];
    const errors: Array<{ error: unknown; progress: ViewProgress }> = [];
    let failOnSeq: number | null = 2;
    const view = h.connection.openView(
      { ownerId: id('throw-tab'), workspaceId: WS_ID, sessionId: SESSION_ID },
      {
        onEvent: (evt) => {
          if (evt.seq === failOnSeq) {
            throw new Error(`callback boom at ${evt.seq}`);
          }
          delivered.push(evt.seq);
        },
        onError: (error, progress) => {
          errors.push({ error, progress });
        },
      },
    );

    // Part 1: throw during buffered attach drain must NOT reject with CONNECTION_CLOSED
    // and must keep applied at 1 (before failing frame 2).
    const attachPromise = view.attach();
    await Promise.resolve();
    await Promise.resolve();
    h.sockets[0].emitServerFrame(logEvent(1));
    h.sockets[0].emitServerFrame(logEvent(2));
    h.sockets[0].emitServerFrame(logEvent(3));
    attachGate.resolve();

    await expect(attachPromise).resolves.toMatchObject({ profile: 2 });
    expect(delivered).toEqual([1]);
    expect(errors).toHaveLength(1);
    expect(view.getProgress().applied).toEqual({
      epoch: 'epoch-1',
      afterSeq: 1,
    });
    expect(view.getProgress().attached).toBe(false);
    expect(view.getProgress().failed).toBe(true);

    // Re-attach replays from afterSeq: 1 so frame 2 is not skipped.
    failOnSeq = null;
    await view.attach();
    const secondAttach = h.requests
      .filter((r) => r.method === 'session.attach')
      .at(-1);
    expect(secondAttach?.params).toEqual({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
      cursorPosition: { epoch: 'epoch-1', afterSeq: 1 },
    });
    expect(view.getProgress().failed).toBeUndefined();

    // Part 2: throw during drained held frame must keep applied before the throwing frame.
    failOnSeq = 3;
    h.sockets[0].emitServerFrame(logEvent(3)); // held while 2 is missing
    h.sockets[0].emitServerFrame(logEvent(2)); // delivers 2, then drains 3 which throws

    expect(delivered).toEqual([1, 2]);
    expect(errors).toHaveLength(2);
    expect(view.getProgress().applied).toEqual({
      epoch: 'epoch-1',
      afterSeq: 2,
    });
    expect(view.getProgress().attached).toBe(false);
    expect(view.getProgress().failed).toBe(true);

    // Subsequent re-attach starts from afterSeq: 2 so frame 3 is replayed.
    failOnSeq = null;
    await view.attach();
    const thirdAttach = h.requests
      .filter((r) => r.method === 'session.attach')
      .at(-1);
    expect(thirdAttach?.params).toEqual({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
      cursorPosition: { epoch: 'epoch-1', afterSeq: 2 },
    });

    h.connection.dispose();
  });

  it('persists queryOperation receipts into the controller ledger and preserves terminal state', async () => {
    const opId = id('op-query-persist');
    const workRef = {
      workspaceId: WS_ID,
      workId: id('work-query-1'),
      generation: 1,
    };
    let nextQueryReceipt: Receipt = {
      operationId: opId,
      state: 'ended',
      work: workRef,
      sessionId: SESSION_ID,
    };

    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      (req, socket) => {
        if (req.method === 'session.start') {
          const accepted: Receipt = {
            operationId: opId,
            state: 'accepted',
            work: workRef,
            sessionId: null,
          };
          socket.emitServerFrame({
            v: 1,
            kind: 'res',
            id: req.id,
            ok: true,
            result: accepted,
            meta: { now: 1_700_000_000_000 },
          });
          return;
        }
        if (req.method === 'operation.get') {
          socket.emitServerFrame({
            v: 1,
            kind: 'res',
            id: req.id,
            ok: true,
            result: nextQueryReceipt,
            meta: { now: 1_700_000_000_000 },
          });
          return;
        }
        h.defaultRespond(req, socket);
      },
    );
    await h.connection.connect();

    const startReceipt = await h.connection.sendCommand(
      'session.start',
      makeLocation(),
      {
        operationId: opId,
        workspaceId: WS_ID,
        prompt: 'reconcile via operation.get',
        wait: { questionMs: 300_000, hookMs: 60_000 },
        settings: {
          mode: 'ask',
          model: 'claude-sonnet',
          effort: 'medium',
          catalogRevision: 1,
        },
      },
      makeDraft(),
    );
    expect(startReceipt.state).toBe('accepted');
    expect(ledger.get(opId)?.state).toBe('accepted');

    const queried = await h.connection.queryOperation(
      { machineId: MACHINE_ID, workerId: WORKER_ID, workspaceId: WS_ID },
      opId,
    );
    expect(queried).toEqual(nextQueryReceipt);
    expect(ledger.get(opId)).toMatchObject({
      operationId: opId,
      state: 'ended',
      work: workRef,
      sessionId: SESSION_ID,
    });

    const reopened = await ControllerReceiptsLedger.open({
      ledgerPath: ledger.path,
    });
    expect(reopened.get(opId)).toMatchObject({
      operationId: opId,
      state: 'ended',
      work: workRef,
      sessionId: SESSION_ID,
    });

    // A later unknown response from operation.get must not downgrade an already terminal entry.
    nextQueryReceipt = {
      operationId: opId,
      state: 'unknown',
      work: null,
    };
    const unknownReply = await h.connection.queryOperation(
      { machineId: MACHINE_ID, workerId: WORKER_ID, workspaceId: WS_ID },
      opId,
    );
    expect(unknownReply.state).toBe('unknown');
    expect(ledger.get(opId)?.state).toBe('ended');

    h.connection.dispose();
  });

  it('queries capacity.get via callV2', async () => {
    const capacity = { limit: 4, used: 2, revision: 1 };
    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      (req, socket) => {
        if (req.method === 'capacity.get') {
          h.replyOk(socket, req.id, capacity, true);
          return;
        }
        h.defaultRespond(req, socket);
      },
    );
    await h.connection.connect();

    await expect(h.connection.callV2('capacity.get', {})).resolves.toEqual(
      capacity,
    );
    h.connection.dispose();
  });

  it('reports non-history auto-attach failures to onError instead of swallowing', async () => {
    const errors: Array<{ error: unknown; progress: ViewProgress }> = [];
    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      (req, socket) => {
        if (req.method === 'session.attach') {
          h.replyV2Error(socket, req.id, 'NOT_FOUND', 'Session not found.');
          return;
        }
        h.defaultRespond(req, socket);
      },
    );

    const view = h.connection.openView(
      {
        ownerId: id('auto-fail-tab'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
        autoAttach: true,
      },
      {
        onError: (error, progress) => {
          errors.push({ error, progress });
        },
      },
    );

    await h.connection.connect();
    expect(errors).toHaveLength(1);
    expect(errors[0].progress.failed).toBe(true);
    expect(view.getProgress().attached).toBe(false);
    expect(view.getProgress().failed).toBe(true);
    h.connection.dispose();
  });

  it('keeps auto-attach enabled on retryable attach errors and retries on the next reconnect', async () => {
    const errors: Array<{ error: unknown; progress: ViewProgress }> = [];
    let attachAttempt = 0;
    const h = createHarness(
      ledger,
      { protocolRange: PROFILE2_PROTOCOL_RANGE },
      (req, socket) => {
        if (req.method === 'session.attach') {
          attachAttempt += 1;
          if (attachAttempt === 1) {
            h.replyV2Error(socket, req.id, 'PRESSURE', 'Worker busy.');
            return;
          }
          h.defaultRespond(req, socket);
          return;
        }
        h.defaultRespond(req, socket);
      },
    );

    const view = h.connection.openView(
      {
        ownerId: id('retryable-auto-tab'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
        autoAttach: true,
      },
      {
        onError: (error, progress) => {
          errors.push({ error, progress });
        },
      },
    );

    await h.connection.connect();
    expect(errors).toHaveLength(1);
    expect(errors[0].progress.failed).toBeUndefined();
    expect(view.getProgress().failed).toBeUndefined();
    expect(view.getProgress().attached).toBe(false);

    // Disconnect and reconnect: auto-attach must retry automatically.
    h.sockets[0].emitRawClose(1006);
    await h.connection.retry();
    expect(attachAttempt).toBe(2);
    expect(view.getProgress().attached).toBe(true);
    expect(view.getProgress().failed).toBeUndefined();
    h.connection.dispose();
  });

  it('keeps auto-attach enabled when a retryable WorkerClientError such as CALL_TIMEOUT occurs', async () => {
    const errors: Array<{ error: unknown; progress: ViewProgress }> = [];
    let callCount = 0;
    let clientCallbacks:
      | Parameters<NonNullable<ChatConnectionOptions['createClient']>>[0]
      | undefined;
    const h = createHarness(ledger, {
      protocolRange: PROFILE2_PROTOCOL_RANGE,
      createClient: (callbacks) => {
        clientCallbacks = callbacks;
        const fakeClient = {
          profile: 2 as const,
          inboundScope: { generation: 1 },
          connect: jest.fn(async () => ({
            profile: 2 as const,
            workerId: WORKER_ID,
            machineId: WORKER_ID,
            grant: null,
            supportedRange: PROFILE2_PROTOCOL_RANGE,
            serverVersion: '2.1.5',
            protocol: 2,
          })),
          callV2: jest.fn(async (method: string) => {
            if (method === 'controller.bind') return { bound: true };
            if (method === 'session.attach') {
              callCount += 1;
              if (callCount === 1) {
                throw new WorkerClientError('CALL_TIMEOUT');
              }
              return {
                mode: 'log',
                epoch: 'epoch-1',
                fromSeq: 0,
                headSeq: 0,
                lock: { state: 'free' },
                liveState: null,
                work: [],
                outcomes: [],
                watermark: 0,
                next: null,
              };
            }
            return {};
          }),
          call: jest.fn(async (method: string) => {
            if (method === 'hello') {
              return {
                protocol: 2,
                worker: {
                  machineId: WORKER_ID,
                  displayName: 'Build Box',
                  ptahVersion: '2.1.5',
                },
              };
            }
            if (method === 'auth') {
              return {
                role: 'client',
                tokenId: 'tok-1',
                grant: { machineId: WORKER_ID, workspaceIds: [WS_ID] },
              };
            }
            return {};
          }),
          close: jest.fn(() => callbacks.onClose(1000)),
          dispose: jest.fn(),
        };
        return fakeClient as unknown as ReturnType<
          NonNullable<ChatConnectionOptions['createClient']>
        >;
      },
    });

    const view = h.connection.openView(
      {
        ownerId: id('timeout-auto-tab'),
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
        autoAttach: true,
      },
      {
        onError: (error, progress) => {
          errors.push({ error, progress });
        },
      },
    );

    try {
      await h.connection.connect();
      expect(callCount).toBe(1);
      expect(errors).toHaveLength(1);
      expect(errors[0].error).toBeInstanceOf(WorkerClientError);
      expect((errors[0].error as WorkerClientError).code).toBe('CALL_TIMEOUT');
      expect(errors[0].progress.failed).toBeUndefined();
      expect(view.getProgress().failed).toBeUndefined();

      clientCallbacks?.onClose(1006);
      await h.connection.retry();
      expect(callCount).toBe(2);
      expect(view.getProgress().attached).toBe(true);
    } finally {
      h.connection.dispose();
    }
  });

  it('logs fixed message and error code for keyring delete and ledger update failures', async () => {
    const logged: string[] = [];
    const onTokenRejected = jest.fn(async () => {
      const err = new Error('sensitive/keyring/path') as Error & {
        code?: string;
      };
      err.code = 'EACCES';
      throw err;
    });
    const updateSpy = jest
      .spyOn(ledger, 'updateReceipt')
      .mockRejectedValue(
        new ControllerLedgerError('WRITE_FAILED', '/secret/ledger/path'),
      );

    try {
      const opId1 = id('op-log-1');
      const opId2 = id('op-log-2');
      const workRef = {
        workspaceId: WS_ID,
        workId: id('work-log-1'),
        generation: 1,
      };
      const h = createHarness(
        ledger,
        {
          protocolRange: PROFILE2_PROTOCOL_RANGE,
          onTokenRejected,
          logger: { error: (message) => logged.push(message) },
        },
        (req, socket) => {
          if (req.method === 'auth' && req.socketIndex === 1) {
            socket.emitRawClose(4401);
            return;
          }
          if (req.method === 'session.start') {
            h.replyOk(
              socket,
              req.id,
              {
                operationId: opId1,
                state: 'accepted',
                work: workRef,
                sessionId: null,
              },
              true,
            );
            return;
          }
          if (req.method === 'operation.get') {
            h.replyOk(
              socket,
              req.id,
              {
                operationId: opId1,
                state: 'ended',
                work: workRef,
                sessionId: SESSION_ID,
              },
              true,
            );
            return;
          }
          h.defaultRespond(req, socket);
        },
      );
      await h.connection.connect();

      const receipt = await h.connection.sendCommand(
        'session.start',
        makeLocation(),
        {
          operationId: opId1,
          workspaceId: WS_ID,
          prompt: 'persist failure test',
          wait: { questionMs: 300_000, hookMs: 60_000 },
          settings: {
            mode: 'ask',
            model: 'claude-sonnet',
            effort: 'medium',
            catalogRevision: 1,
          },
        },
        makeDraft(),
      );
      expect(receipt.state).toBe('accepted');

      const queried = await h.connection.queryOperation(
        { machineId: MACHINE_ID, workerId: WORKER_ID, workspaceId: WS_ID },
        opId1,
      );
      expect(queried.state).toBe('ended');

      // Gate ledger.record so connection closes before wire send and markNeverSentRefused runs.
      const recordGate = deferred<void>();
      const realRecord = ledger.record.bind(ledger);
      const recordSpy = jest
        .spyOn(ledger, 'record')
        .mockImplementationOnce(async (location, command, draft, method) => {
          await realRecord(location, command, draft, method);
          await recordGate.promise;
        });

      const pendingOffline = h.connection.sendCommand(
        'session.start',
        makeLocation(),
        {
          operationId: opId2,
          workspaceId: WS_ID,
          prompt: 'offline failure test',
          wait: { questionMs: 300_000, hookMs: 60_000 },
          settings: {
            mode: 'ask',
            model: 'claude-sonnet',
            effort: 'medium',
            catalogRevision: 1,
          },
        },
        makeDraft({ draftId: id('draft-2') }),
      );
      await Promise.resolve();
      h.sockets[0].emitRawClose(1006);
      recordGate.resolve();
      await expect(pendingOffline).rejects.toMatchObject({
        code: 'NOT_CONNECTED',
      });
      recordSpy.mockRestore();

      // Trigger rejectToken via 4401 once auth starts on the next connection attempt.
      await h.connection.retry().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(logged).toEqual([
        'Failed to persist command receipt (WRITE_FAILED).',
        'Failed to persist queried receipt (WRITE_FAILED).',
        'Failed to persist refused receipt (WRITE_FAILED).',
        'Failed to delete rejected machine token (EACCES).',
      ]);
      for (const line of logged) {
        expect(line).not.toContain('sensitive/keyring/path');
        expect(line).not.toContain('/secret/ledger/path');
      }
      h.connection.dispose();
    } finally {
      updateSpy.mockRestore();
    }
  });
});
