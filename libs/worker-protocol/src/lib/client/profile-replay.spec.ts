import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EventFrame } from '../frames';
import { IdSchema, type Attach, type Card, type Live } from '../chat-profile';
import {
  HistoryLimits,
  type HistoryError,
  type HistoryPage,
} from '../chat-frames';
import { PROFILE2_PROTOCOL_RANGE } from '../version';
import {
  Profile2CallError,
  WorkerClient,
  type HistoryAssemblyFailure,
  type ReadPage,
  type WebSocketCloseEventLike,
  type WebSocketLike,
  type WebSocketMessageEventLike,
} from './worker-client';
import {
  MAX_HELD_FRAMES,
  initialProfile2SessionState,
  initialSessionEventState,
  profile2SessionCursor,
  profile2SessionView,
  reduceProfile2SessionEvent,
  reduceSessionEvent,
  sessionView,
} from './session-event-reducer';

class FakeSocket implements WebSocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: WebSocketMessageEventLike) => void) | null = null;
  onclose: ((event: WebSocketCloseEventLike) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  readonly sent: string[] = [];
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
  }

  open(): void {
    this.onopen?.();
  }

  receive(data: unknown): void {
    this.onmessage?.({ data });
  }

  receiveFrame(frame: unknown): void {
    this.receive(JSON.stringify(frame));
  }

  peerClose(code: number, reason = ''): void {
    this.onclose?.({ code, reason });
  }

  lastRequest(): { id: string; method: string; params: unknown } {
    return JSON.parse(this.sent[this.sent.length - 1]) as {
      id: string;
      method: string;
      params: unknown;
    };
  }
}

const WS_ID = IdSchema.parse('ws-1');
const OTHER_WS_ID = IdSchema.parse('ws-2');
const SESSION_ID = IdSchema.parse('sess-1');
const SESSION_2_ID = IdSchema.parse('sess-2');
const SESSION_3_ID = IdSchema.parse('sess-3');
const CONTROLLER_ID = IdSchema.parse('ctrl-1');
const WORK_ID = IdSchema.parse('work-1');
const REQ_CARD_ID = IdSchema.parse('card-req-1');

function textEvent(id: string, delta = id, sessionId: string = SESSION_ID) {
  return {
    id,
    eventType: 'text_delta' as const,
    timestamp: 1_700_000_000_000,
    sessionId,
    messageId: 'msg-1',
    delta,
    blockIndex: 0,
  };
}

function requireToken(attach: { readonly token: number } | null): number {
  if (attach === null) {
    throw new Error('expected attach command');
  }
  return attach.token;
}

function liveFixture(revision: number): Live {
  return {
    generation: 1,
    revision,
    planning: revision % 2 === 1,
    changedBy: { mine: true, displayName: 'Local' },
    confirmed: {
      mode: 'ask',
      model: 'claude-sonnet',
      effort: 'high',
      catalogRevision: 1,
    },
  };
}

function questionCardFixture(settled: boolean): Card {
  return {
    kind: 'question',
    workspaceId: WS_ID,
    workId: WORK_ID,
    generation: 1,
    requestId: REQ_CARD_ID,
    deadline: null,
    cause: 'question',
    questions: [
      {
        question: 'Proceed?',
        header: 'Confirm',
        multiSelect: false,
        options: [{ label: 'Yes', description: 'Continue' }],
      },
    ],
    answerable: !settled,
    outcome: settled
      ? {
          kind: 'question',
          by: { mine: true, displayName: 'Local' },
          operationId: IdSchema.parse('op-1'),
          source: 'client',
          answers: { Confirm: 'Yes' },
        }
      : null,
  };
}

function logWireAttach(epoch: string, fromSeq: number, headSeq: number) {
  return {
    mode: 'log' as const,
    epoch,
    fromSeq,
    headSeq,
    lock: { state: 'free' as const },
    liveState: null,
    work: [],
    outcomes: [],
    watermark: headSeq,
    next: null,
  };
}

function snapshotHead(
  requestId: string,
  overrides: Partial<Extract<HistoryPage, { source: 'snapshot' }>> = {},
) {
  return {
    source: 'snapshot' as const,
    requestId,
    snapshotId: IdSchema.parse(`snap-${requestId}`),
    workspaceId: WS_ID,
    sessionId: SESSION_ID,
    watermark: { epoch: 'snap-epoch-1', afterSeq: 0 },
    pages: 1,
    eventCount: 1,
    live: false as const,
    ...overrides,
  };
}

function baselineHead(
  requestId: string,
  overrides: Partial<Extract<HistoryPage, { source: 'baseline' }>> = {},
) {
  const seq = overrides.seq ?? 1;
  return {
    source: 'baseline' as const,
    requestId,
    snapshotId: IdSchema.parse(`base-${requestId}-${seq}`),
    workspaceId: WS_ID,
    sessionId: SESSION_ID,
    watermark: overrides.watermark ?? { epoch: 'e-1', afterSeq: seq },
    pages: 1,
    eventCount: 1,
    seq,
    ts: 100,
    historyMark: { count: 1, lastEventId: 'ev-1' },
    ...overrides,
  };
}

function snapshotWireAttach(head: ReturnType<typeof snapshotHead>) {
  return {
    mode: 'snapshot' as const,
    events: [],
    live: false as const,
    ...(head.drivenBy !== undefined ? { drivenBy: head.drivenBy } : {}),
    lock: { state: 'free' as const },
    liveState: null,
    work: [],
    outcomes: [],
    watermark: 0,
    next: null,
    history: head,
  };
}

function replyV2(id: string, result: unknown, now = 1_700_000_000_000) {
  return { v: 1, kind: 'res', id, ok: true, result, meta: { now } };
}

function errorV2(
  id: string,
  code: string,
  reason = 'failed',
  now = 1_700_000_000_000,
) {
  return {
    v: 1,
    kind: 'res',
    id,
    ok: false,
    error: { code, reason },
    meta: { now },
  };
}

interface Profile2Harness {
  client: WorkerClient;
  sockets: FakeSocket[];
  socket: () => FakeSocket;
  events: EventFrame[];
  historyErrors: HistoryError[];
  failures: HistoryAssemblyFailure[];
  authenticate: (workspaceIds?: string[]) => Promise<void>;
  attachLog: (
    sessionId?: typeof SESSION_ID,
    epoch?: string,
    headSeq?: number,
    workspaceId?: typeof WS_ID,
  ) => Promise<{ requestId: string; result: Attach }>;
}

async function createProfile2Harness(): Promise<Profile2Harness> {
  const sockets: FakeSocket[] = [];
  const events: EventFrame[] = [];
  const historyErrors: HistoryError[] = [];
  const failures: HistoryAssemblyFailure[] = [];

  const client = new WorkerClient({
    protocolRange: PROFILE2_PROTOCOL_RANGE,
    createSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    callbacks: {
      onEvent: (frame) => events.push(frame),
      onHistoryError: (frame) => historyErrors.push(frame),
      onHistoryFailure: (failure) => failures.push(failure),
    },
  });

  const openAndAuth = async (workspaceIds: string[] = [WS_ID]) => {
    const opening = client.connect();
    const sock = sockets[sockets.length - 1];
    sock.open();
    await opening;

    const hello = client.call('hello', {
      protocol: PROFILE2_PROTOCOL_RANGE,
      client: { name: 'desktop', version: '2.1.5' },
    });
    sock.receiveFrame({
      v: 1,
      kind: 'res',
      id: sock.lastRequest().id,
      ok: true,
      result: {
        protocol: 2,
        worker: { machineId: 'm-1', displayName: 'Box', ptahVersion: '2.1.5' },
      },
    });
    await hello;

    const auth = client.call('auth', { token: 'tok-1' });
    sock.receiveFrame({
      v: 1,
      kind: 'res',
      id: sock.lastRequest().id,
      ok: true,
      result: {
        role: 'client',
        tokenId: 't-1',
        grant: { machineId: 'm-1', workspaceIds },
      },
    });
    await auth;

    const bind = client.callV2('controller.bind', {
      controllerId: CONTROLLER_ID,
    });
    sock.receiveFrame(replyV2(sock.lastRequest().id, { bound: true }));
    await bind;
  };

  await openAndAuth();

  const attachLog = async (
    sessionId = SESSION_ID,
    epoch = 'e-1',
    headSeq = 1,
    workspaceId = WS_ID,
  ) => {
    const sock = sockets[sockets.length - 1];
    const call = client.callV2('session.attach', { workspaceId, sessionId });
    const requestId = sock.lastRequest().id;
    sock.receiveFrame(replyV2(requestId, logWireAttach(epoch, 0, headSeq)));
    const result = await call;
    return { requestId, result };
  };

  return {
    client,
    sockets,
    socket: () => sockets[sockets.length - 1],
    events,
    historyErrors,
    failures,
    authenticate: openAndAuth,
    attachLog,
  };
}

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('Profile 2 HistoryPage assembly', () => {
  it.each(['log', 'snapshot'] as const)(
    'cancels a pending %s attach on detach before its reply',
    async (mode) => {
      const h = await createProfile2Harness();
      const pending = h.client
        .callV2('session.attach', {
          workspaceId: WS_ID,
          sessionId: SESSION_ID,
        })
        .catch((error: unknown) => error);
      const requestId = h.socket().lastRequest().id;
      const detach = h.client.callV2('session.detach', {
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
      });
      h.socket().receiveFrame(replyV2(h.socket().lastRequest().id, {}));
      await detach;
      const head =
        mode === 'snapshot' ? snapshotHead(requestId) : baselineHead(requestId);
      if (mode === 'log')
        h.socket().receiveFrame(replyV2(requestId, logWireAttach('e-1', 0, 1)));
      h.socket().receiveFrame({
        ...head,
        v: 1,
        kind: 'history',
        index: 0,
        events: [textEvent('ev-1')],
      });
      if (mode === 'snapshot')
        h.socket().receiveFrame(
          replyV2(requestId, snapshotWireAttach(snapshotHead(requestId))),
        );
      expect(await pending).toMatchObject({ code: 'HISTORY_FAILED' });
      expect(h.events).toEqual([]);
      expect(h.client.inFlight).toBe(0);
      expect(h.client.state).toBe('open');
    },
  );

  it('accepts later baselines on subscriptions retained by a grant refresh', async () => {
    const h = await createProfile2Harness();
    const { requestId } = await h.attachLog();
    h.client.updateGrant({ machineId: 'm-1', workspaceIds: [WS_ID] });
    const head = baselineHead(requestId);
    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    expect(h.failures).toEqual([]);
    expect(h.events).toEqual([
      expect.objectContaining({ type: 'worker:baseline' }),
    ]);
  });

  it.each(['log', 'snapshot'] as const)(
    'rejects pending and new %s attaches and history after grant revocation',
    async (mode) => {
      const h = await createProfile2Harness();
      const pending = h.client
        .callV2('session.attach', {
          workspaceId: WS_ID,
          sessionId: SESSION_ID,
        })
        .catch((error: unknown) => error);
      const requestId = h.socket().lastRequest().id;
      h.client.updateGrant(null);
      const head =
        mode === 'snapshot' ? snapshotHead(requestId) : baselineHead(requestId);
      h.socket().receiveFrame({
        ...head,
        v: 1,
        kind: 'history',
        index: 0,
        events: [textEvent('ev-1')],
      });
      h.socket().receiveFrame(
        replyV2(
          requestId,
          mode === 'snapshot'
            ? snapshotWireAttach(snapshotHead(requestId))
            : logWireAttach('e-1', 0, 1),
        ),
      );
      expect(await pending).toMatchObject({ code: 'HISTORY_FAILED' });
      expect(h.events).toEqual([]);
      expect(h.failures).toContainEqual(
        expect.objectContaining({ reason: 'stale-grant' }),
      );
      const sent = h.socket().sent.length;
      await expect(
        h.client.callV2('session.attach', {
          workspaceId: WS_ID,
          sessionId: SESSION_ID,
        }),
      ).rejects.toMatchObject({ code: 'NOT_PERMITTED' });
      expect(h.socket().sent).toHaveLength(sent);
      expect(h.client.inFlight).toBe(0);
      h.client.updateGrant({ machineId: 'm-1', workspaceIds: [WS_ID] });
      await h.attachLog();
    },
  );

  it('allows unrestricted admin attaches and snapshots when no grant was revoked', async () => {
    const h = await createProfile2Harness();
    const auth = h.client.call('auth', { token: 'admin-token' });
    h.socket().receiveFrame({
      v: 1,
      kind: 'res',
      id: h.socket().lastRequest().id,
      ok: true,
      result: { role: 'admin' },
    });
    await auth;
    await h.attachLog();
    const pending = h.client.callV2('session.attach', {
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    const requestId = h.socket().lastRequest().id;
    const head = snapshotHead(requestId);
    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    h.socket().receiveFrame(replyV2(requestId, snapshotWireAttach(head)));
    await expect(pending).resolves.toMatchObject({ mode: 'snapshot' });
  });

  it('assembles multi-page and empty snapshots before resolving Attach without creating a log cursor', async () => {
    const h = await createProfile2Harness();
    const readPage: ReadPage = (session, cursor) =>
      h.client.readPage(session, cursor);

    // Multi-page snapshot via ReadPage.
    const pending = readPage(
      { workspaceId: WS_ID, sessionId: SESSION_ID },
      { epoch: 'prev-epoch', afterSeq: 0 },
    );
    const requestId = h.socket().lastRequest().id;
    const head = snapshotHead(requestId, { pages: 2, eventCount: 3 });

    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1'), textEvent('ev-2')],
    });
    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 1,
      events: [textEvent('ev-3')],
    });
    h.socket().receiveFrame(replyV2(requestId, snapshotWireAttach(head)));

    const assembled = await pending;
    expect(assembled.mode).toBe('snapshot');
    if (assembled.mode === 'snapshot') {
      expect(assembled.events.map((e) => e.id)).toEqual([
        'ev-1',
        'ev-2',
        'ev-3',
      ]);
      expect('history' in assembled).toBe(false);
    }

    // Feed assembled snapshot into the profile 2 reducer: no log cursor created.
    const start = reduceProfile2SessionEvent(
      initialProfile2SessionState({
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
      }),
      { kind: 'connected', generation: h.client.inboundScope.generation },
    );
    const shown = reduceProfile2SessionEvent(start.state, {
      kind: 'attach-succeeded',
      generation: h.client.inboundScope.generation,
      token: requireToken(start.attach),
      result: assembled,
    });
    expect(profile2SessionView(shown.state).source).toBe('snapshot');
    expect(profile2SessionCursor(shown.state)).toBeNull();

    // Empty 1-page snapshot also requires a page and resolves empty events.
    const emptyCall = h.client.callV2('session.attach', {
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    const emptyId = h.socket().lastRequest().id;
    const emptyHead = snapshotHead(emptyId, { pages: 1, eventCount: 0 });
    h.socket().receiveFrame({
      ...emptyHead,
      v: 1,
      kind: 'history',
      index: 0,
      events: [],
    });
    h.socket().receiveFrame(replyV2(emptyId, snapshotWireAttach(emptyHead)));
    const emptyRes = await emptyCall;
    expect(emptyRes.mode).toBe('snapshot');
    if (emptyRes.mode === 'snapshot') {
      expect(emptyRes.events).toEqual([]);
    }
    expect(jest.getTimerCount()).toBe(0);
  });

  it('buffers queued live events during baseline assembly and publishes atomically', async () => {
    const h = await createProfile2Harness();
    const { requestId } = await h.attachLog(SESSION_ID, 'e-1', 3);

    const head = baselineHead(requestId, {
      pages: 2,
      eventCount: 2,
      seq: 1,
      ts: 42,
      historyMark: { count: 2, lastEventId: 'ev-2' },
    });

    // Page 0 arrives, then live events 2 (profile 2 record) and 3 arrive before page 1.
    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    h.socket().receiveFrame({
      v: 1,
      kind: 'evt',
      sessionId: SESSION_ID,
      epoch: 'e-1',
      seq: 2,
      type: 'worker:settings.confirmed',
      ts: 43,
      payload: liveFixture(1),
    });
    h.socket().receiveFrame({
      v: 1,
      kind: 'evt',
      sessionId: SESSION_ID,
      epoch: 'e-1',
      seq: 3,
      type: 'chat:chunk',
      ts: 44,
      payload: { text: 'hello' },
    });

    // Nothing delivered before final page completes validation.
    expect(h.events).toHaveLength(0);

    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 1,
      events: [textEvent('ev-2')],
    });

    expect(h.events.map((e) => [e.seq, e.type])).toEqual([
      [1, 'worker:baseline'],
      [2, 'worker:settings.confirmed'],
      [3, 'chat:chunk'],
    ]);
    expect(h.events[0]).toMatchObject({
      epoch: 'e-1',
      seq: 1,
      ts: 42,
      payload: {
        historyMark: { count: 2, lastEventId: 'ev-2' },
      },
    });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('discards assembly and queued live events on detach and allows fresh attach', async () => {
    const h = await createProfile2Harness();
    const { requestId } = await h.attachLog(SESSION_ID, 'e-1', 2);
    const head = baselineHead(requestId, { pages: 2, eventCount: 2 });

    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    h.socket().receiveFrame({
      v: 1,
      kind: 'evt',
      sessionId: SESSION_ID,
      epoch: 'e-1',
      seq: 2,
      type: 'chat:chunk',
      ts: 101,
      payload: { text: 'buffered' },
    });

    const detach = h.client.callV2('session.detach', {
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    h.socket().receiveFrame(replyV2(h.socket().lastRequest().id, {}));
    await detach;

    expect(h.failures).toEqual([
      expect.objectContaining({
        reason: 'detached',
        source: 'baseline',
        requestId,
      }),
    ]);

    // Late page 1 and late event after detach are rejected / ignored.
    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 1,
      events: [textEvent('ev-2')],
    });
    h.socket().receiveFrame({
      v: 1,
      kind: 'evt',
      sessionId: SESSION_ID,
      epoch: 'e-1',
      seq: 3,
      type: 'chat:chunk',
      ts: 102,
      payload: { text: 'late' },
    });
    expect(h.events).toHaveLength(0);

    // Fresh attach works cleanly afterwards.
    const fresh = await h.attachLog(SESSION_ID, 'e-1', 1);
    const freshHead = baselineHead(fresh.requestId, {
      pages: 1,
      eventCount: 1,
    });
    h.socket().receiveFrame({
      ...freshHead,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-fresh')],
    });
    expect(h.events).toHaveLength(1);
    expect(h.events[0].type).toBe('worker:baseline');
  });

  it('rejects missing pages, duplicate pages, and premature snapshot attach replies', async () => {
    const h = await createProfile2Harness();

    // 1. Missing page 0 on baseline.
    const a1 = await h.attachLog(SESSION_ID, 'e-1', 1);
    const b1 = baselineHead(a1.requestId, { pages: 2, eventCount: 2 });
    h.socket().receiveFrame({
      ...b1,
      v: 1,
      kind: 'history',
      index: 1,
      events: [textEvent('ev-2')],
    });
    expect(h.failures.at(-1)).toMatchObject({ reason: 'missing-page' });

    // 2. Skipped middle page (0 -> 2).
    const a2 = await h.attachLog(SESSION_ID, 'e-1', 1);
    const b2 = baselineHead(a2.requestId, { pages: 3, eventCount: 3 });
    h.socket().receiveFrame({
      ...b2,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    h.socket().receiveFrame({
      ...b2,
      v: 1,
      kind: 'history',
      index: 2,
      events: [textEvent('ev-3')],
    });
    expect(h.failures.at(-1)).toMatchObject({ reason: 'missing-page' });

    // 3. Duplicate page (0 -> 0).
    const a3 = await h.attachLog(SESSION_ID, 'e-1', 1);
    const b3 = baselineHead(a3.requestId, { pages: 2, eventCount: 2 });
    h.socket().receiveFrame({
      ...b3,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    h.socket().receiveFrame({
      ...b3,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    expect(h.failures.at(-1)).toMatchObject({ reason: 'duplicate-page' });

    // 4. Snapshot res arrives after only 1 of 2 pages.
    const snapCall = h.client.callV2('session.attach', {
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    const snapId = h.socket().lastRequest().id;
    const sHead = snapshotHead(snapId, { pages: 2, eventCount: 2 });
    h.socket().receiveFrame({
      ...sHead,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    h.socket().receiveFrame(replyV2(snapId, snapshotWireAttach(sHead)));
    await expect(snapCall).rejects.toMatchObject({
      name: 'Profile2CallError',
      code: 'HISTORY_FAILED',
    });
    expect(h.failures.at(-1)).toMatchObject({
      reason: 'missing-page',
      source: 'snapshot',
    });
    expect(h.events).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('enforces non-renewable 30 s assembly timer and respects earlier call deadlines', async () => {
    const h = await createProfile2Harness();

    // Non-renewable 30 s timer on baseline: page 1 at 20 s does NOT extend past 30 s.
    const { requestId } = await h.attachLog(SESSION_ID, 'e-1', 1);
    const head = baselineHead(requestId, { pages: 3, eventCount: 3 });
    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    jest.advanceTimersByTime(20_000);
    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 1,
      events: [textEvent('ev-2')],
    });
    jest.advanceTimersByTime(9_999);
    expect(h.failures).toHaveLength(0);
    jest.advanceTimersByTime(1);
    expect(h.failures).toEqual([
      expect.objectContaining({
        reason: 'timeout',
        source: 'baseline',
        requestId,
      }),
    ]);

    // Earlier call deadline on snapshot attach: call started at t=0, page 0 at t=10 s -> fails at t=30 s.
    const snapCall = h.client.callV2('session.attach', {
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    const snapId = h.socket().lastRequest().id;
    const sHead = snapshotHead(snapId, { pages: 2, eventCount: 2 });
    const rejected = expect(snapCall).rejects.toMatchObject({
      name: 'WorkerClientError',
      code: 'CALL_TIMEOUT',
    });

    jest.advanceTimersByTime(10_000);
    h.socket().receiveFrame({
      ...sHead,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    jest.advanceTimersByTime(20_000);
    await rejected;
    expect(h.failures.at(-1)).toMatchObject({
      reason: 'timeout',
      source: 'snapshot',
      requestId: snapId,
    });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('rejects mixed-socket pages across reconnects', async () => {
    const h = await createProfile2Harness();
    const firstSocket = h.socket();
    const firstGen = h.client.inboundScope.generation;
    const { requestId } = await h.attachLog(SESSION_ID, 'e-1', 1);
    const head = baselineHead(requestId, { pages: 2, eventCount: 2 });

    firstSocket.receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    firstSocket.peerClose(1006);
    expect(h.failures).toEqual([
      expect.objectContaining({
        reason: 'disconnect',
        generation: firstGen,
        requestId,
      }),
    ]);

    await h.authenticate();
    expect(h.client.inboundScope.generation).toBe(firstGen + 1);
    const second = await h.attachLog(SESSION_ID, 'e-1', 1);

    // Delayed page from old socket is ignored completely.
    firstSocket.receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 1,
      events: [textEvent('ev-stale')],
    });
    expect(h.events).toHaveLength(0);

    // New socket completes its own baseline cleanly.
    const freshHead = baselineHead(second.requestId, {
      pages: 1,
      eventCount: 1,
    });
    h.socket().receiveFrame({
      ...freshHead,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-new')],
    });
    expect(h.events).toHaveLength(1);
    expect(h.events[0].type).toBe('worker:baseline');
  });

  it('discards active assemblies on stale grant and rejects unauthorized workspaces', async () => {
    const h = await createProfile2Harness();
    const { requestId } = await h.attachLog(SESSION_ID, 'e-1', 1);
    const head = baselineHead(requestId, { pages: 2, eventCount: 2 });

    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });

    // Grant rotates to a different workspace while assembly is in flight.
    h.client.updateGrant({ machineId: 'm-1', workspaceIds: [OTHER_WS_ID] });
    expect(h.failures).toEqual([
      expect.objectContaining({
        reason: 'stale-grant',
        source: 'baseline',
        requestId,
      }),
    ]);

    // Trailing page for the revoked grant fails and never delivers.
    h.socket().receiveFrame({
      ...head,
      v: 1,
      kind: 'history',
      index: 1,
      events: [textEvent('ev-2')],
    });
    expect(h.events).toHaveLength(0);

    // Attaching a workspace outside the current grant is refused locally.
    await expect(
      h.client.callV2('session.attach', {
        workspaceId: WS_ID,
        sessionId: SESSION_ID,
      }),
    ).rejects.toMatchObject({
      name: 'Profile2CallError',
      code: 'NOT_PERMITTED',
    });
  });

  it('rejects header swaps between pages, between pages and snapshot res, and duplicate snapshotIds', async () => {
    const h = await createProfile2Harness();

    // 1. Header swap between baseline pages.
    const a1 = await h.attachLog(SESSION_ID, 'e-1', 1);
    const b1 = baselineHead(a1.requestId, { pages: 2, eventCount: 2 });
    h.socket().receiveFrame({
      ...b1,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    h.socket().receiveFrame({
      ...b1,
      snapshotId: IdSchema.parse('swapped-snap'),
      v: 1,
      kind: 'history',
      index: 1,
      events: [textEvent('ev-2')],
    });
    expect(h.failures.at(-1)).toMatchObject({ reason: 'header-mismatch' });

    // 2. Header swap between snapshot page and WireAttach result.
    const snapCall = h.client.callV2('session.attach', {
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    const snapId = h.socket().lastRequest().id;
    const pageHead = snapshotHead(snapId, { pages: 1, eventCount: 1 });
    h.socket().receiveFrame({
      ...pageHead,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    const swappedHead = {
      ...pageHead,
      snapshotId: IdSchema.parse('different-snap-id'),
    };
    h.socket().receiveFrame(replyV2(snapId, snapshotWireAttach(swappedHead)));
    await expect(snapCall).rejects.toMatchObject({
      name: 'Profile2CallError',
      code: 'HISTORY_FAILED',
    });
    expect(h.failures.at(-1)).toMatchObject({ reason: 'header-mismatch' });

    // 3. Reused snapshotId on the same socket.
    const a2 = await h.attachLog(SESSION_ID, 'e-1', 1);
    const dupHead = baselineHead(a2.requestId, {
      snapshotId: b1.snapshotId,
      pages: 1,
      eventCount: 1,
    });
    h.socket().receiveFrame({
      ...dupHead,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-dup')],
    });
    expect(h.failures.at(-1)).toMatchObject({ reason: 'duplicate-snapshot' });
    expect(h.events).toHaveLength(0);
  });

  it('enforces 16 MiB total byte budget, 1 MiB frame bound, and 2 active histories per socket', async () => {
    const h = await createProfile2Harness();

    // 1. Exact 16 MiB across 17 pages succeeds, while 16 MiB + 1 byte (via trailing space) overflows.
    const makeExact16MiBPages = (requestId: string, snapshotId: string) => {
      const head = baselineHead(requestId, {
        snapshotId: IdSchema.parse(snapshotId),
        pages: 17,
        eventCount: 17,
      });
      const pages = Array.from({ length: 17 }, (_, index) => ({
        ...head,
        v: 1 as const,
        kind: 'history' as const,
        index,
        events: [textEvent(`ev-${index}`, '')],
      }));
      const fixed = pages.reduce(
        (sum, page) => sum + Buffer.byteLength(JSON.stringify(page)),
        0,
      );
      const available = HistoryLimits.totalBytes - fixed;
      pages.forEach((page, index) => {
        page.events[0].delta = 'x'.repeat(
          Math.floor(available / pages.length) +
            (index < available % pages.length ? 1 : 0),
        );
      });
      return pages;
    };

    const okAttach = await h.attachLog(SESSION_ID, 'e-1', 1);
    const exactPages = makeExact16MiBPages(okAttach.requestId, 'snap-16m-ok');
    for (const page of exactPages) {
      h.socket().receive(JSON.stringify(page));
    }
    expect(h.events).toHaveLength(1);
    expect(h.events[0].type).toBe('worker:baseline');

    // One byte over 16 MiB (whitespace padding on final page) -> budget-overflow!
    const overAttach = await h.attachLog(SESSION_ID, 'e-1', 2);
    const overPages = makeExact16MiBPages(
      overAttach.requestId,
      'snap-16m-over',
    );
    for (let i = 0; i < overPages.length - 1; i++) {
      h.socket().receive(JSON.stringify(overPages[i]));
    }
    h.socket().receive(JSON.stringify(overPages[overPages.length - 1]) + ' ');
    expect(h.failures.at(-1)).toMatchObject({ reason: 'budget-overflow' });
    expect(h.events).toHaveLength(1);

    // Buffered live events count against the 16 MiB assembly budget too.
    const liveOverAttach = await h.attachLog(SESSION_ID, 'e-1', 3);
    const liveOverPages = makeExact16MiBPages(
      liveOverAttach.requestId,
      'snap-16m-live-over',
    );
    for (let i = 0; i < liveOverPages.length - 1; i++) {
      h.socket().receive(JSON.stringify(liveOverPages[i]));
    }
    // Queue enough live events to push total buffered bytes past 16 MiB before final page arrives.
    const bigChunkPayload = 'q'.repeat(500_000);
    for (let seq = 2; seq <= 4; seq++) {
      h.socket().receiveFrame({
        v: 1,
        kind: 'evt',
        sessionId: SESSION_ID,
        epoch: 'e-1',
        seq,
        type: 'chat:chunk',
        ts: seq,
        payload: { text: bigChunkPayload },
      });
    }
    expect(h.failures.at(-1)).toMatchObject({ reason: 'budget-overflow' });
    expect(h.events).toHaveLength(1);

    // 2. Active histories per socket cap (2 active allowed, 3rd rejected without harming first 2).
    const s1 = await h.attachLog(SESSION_ID, 'e-1', 1);
    const s2 = await h.attachLog(SESSION_2_ID, 'e-2', 1);
    const s3Call = h.client.callV2('session.attach', {
      workspaceId: WS_ID,
      sessionId: SESSION_3_ID,
    });
    const s3Id = h.socket().lastRequest().id;

    const h1 = baselineHead(s1.requestId, {
      sessionId: SESSION_ID,
      watermark: { epoch: 'e-1', afterSeq: 1 },
      pages: 2,
      eventCount: 2,
    });
    const h2 = baselineHead(s2.requestId, {
      sessionId: SESSION_2_ID,
      watermark: { epoch: 'e-2', afterSeq: 1 },
      pages: 2,
      eventCount: 2,
    });
    const h3 = snapshotHead(s3Id, {
      sessionId: SESSION_3_ID,
      pages: 1,
      eventCount: 1,
    });

    h.socket().receiveFrame({
      ...h1,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('a1', 'a', SESSION_ID)],
    });
    h.socket().receiveFrame({
      ...h2,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('b1', 'b', SESSION_2_ID)],
    });
    h.socket().receiveFrame({
      ...h3,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('c1', 'c', SESSION_3_ID)],
    });

    await expect(s3Call).rejects.toMatchObject({
      name: 'Profile2CallError',
      code: 'HISTORY_FAILED',
    });
    expect(h.failures.at(-1)).toMatchObject({ reason: 'active-limit' });

    // First two assemblies finish cleanly.
    h.socket().receiveFrame({
      ...h1,
      v: 1,
      kind: 'history',
      index: 1,
      events: [textEvent('a2', 'a', SESSION_ID)],
    });
    h.socket().receiveFrame({
      ...h2,
      v: 1,
      kind: 'history',
      index: 1,
      events: [textEvent('b2', 'b', SESSION_2_ID)],
    });
    expect(h.events).toHaveLength(3);

    // 3. Single event too large for a 1 MiB frame fails visibly (4400) without delivering or advancing cursor.
    const beforeCount = h.events.length;
    const huge = baselineHead(s1.requestId, {
      snapshotId: IdSchema.parse('snap-huge'),
      seq: 5,
      watermark: { epoch: 'e-1', afterSeq: 5 },
      pages: 1,
      eventCount: 1,
    });
    h.socket().receiveFrame({
      ...huge,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('huge-1', 'z'.repeat(HistoryLimits.frameBytes))],
    });
    expect(h.client.state).toBe('closed');
    expect(h.socket().closeCalls).toEqual([
      { code: 4400, reason: 'protocol-error' },
    ]);
    expect(h.events).toHaveLength(beforeCount);
  });

  it('handles HistoryError for oversized replayed and live baselines without closing socket or auto-retrying', async () => {
    const h = await createProfile2Harness();
    const gen = h.client.inboundScope.generation;

    let state = initialProfile2SessionState({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    const conn = reduceProfile2SessionEvent(state, {
      kind: 'connected',
      generation: gen,
    });
    state = conn.state;

    // 1. Oversized replayed baseline right after attach.
    const replayed = await h.attachLog(SESSION_ID, 'e-1', 4);
    state = reduceProfile2SessionEvent(state, {
      kind: 'attach-succeeded',
      generation: gen,
      token: requireToken(conn.attach),
      result: replayed.result,
    }).state;

    const replayError: HistoryError = {
      v: 1,
      kind: 'history-error',
      requestId: replayed.requestId,
      sessionId: SESSION_ID,
      watermark: { epoch: 'e-1', afterSeq: 4 },
      code: 'TOO_LARGE',
    };
    h.socket().receiveFrame(replayError);
    expect(h.client.state).toBe('open');
    expect(h.historyErrors).toEqual([replayError]);

    const afterReplayErr = reduceProfile2SessionEvent(state, {
      kind: 'history-error',
      generation: gen,
      error: replayError,
    });
    expect(afterReplayErr.attach).toBeNull();
    expect(afterReplayErr.state.recovery).toBeNull();
    expect(afterReplayErr.state.last).toBe(0);
    expect(afterReplayErr.state.historyError).toEqual({
      code: 'TOO_LARGE',
      watermark: replayError.watermark,
    });

    // 2. Oversized live baseline after normal events applied (keeps last cursor = 2).
    const liveAttach = await h.attachLog(SESSION_ID, 'e-1', 2);
    const b1 = baselineHead(liveAttach.requestId, {
      pages: 1,
      eventCount: 1,
      seq: 1,
    });
    h.socket().receiveFrame({
      ...b1,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-1')],
    });
    h.socket().receiveFrame({
      v: 1,
      kind: 'evt',
      sessionId: SESSION_ID,
      epoch: 'e-1',
      seq: 2,
      type: 'chat:chunk',
      ts: 102,
      payload: { text: 'ok' },
    });
    for (const frame of h.events) {
      state = reduceProfile2SessionEvent(state, {
        kind: 'event',
        generation: gen,
        frame,
      }).state;
    }
    expect(profile2SessionCursor(state)).toEqual({ epoch: 'e-1', afterSeq: 2 });

    // Partial live baseline starts, queues seq 4, then worker sends HistoryError FAILED.
    const liveHead = baselineHead(liveAttach.requestId, {
      snapshotId: IdSchema.parse('live-fail-snap'),
      pages: 2,
      eventCount: 2,
      seq: 3,
      watermark: { epoch: 'e-1', afterSeq: 3 },
    });
    h.socket().receiveFrame({
      ...liveHead,
      v: 1,
      kind: 'history',
      index: 0,
      events: [textEvent('ev-live-1')],
    });
    h.socket().receiveFrame({
      v: 1,
      kind: 'evt',
      sessionId: SESSION_ID,
      epoch: 'e-1',
      seq: 4,
      type: 'chat:chunk',
      ts: 104,
      payload: { text: 'queued-lost' },
    });
    const liveErr: HistoryError = {
      v: 1,
      kind: 'history-error',
      requestId: liveAttach.requestId,
      sessionId: SESSION_ID,
      watermark: { epoch: 'e-1', afterSeq: 3 },
      code: 'FAILED',
    };
    h.socket().receiveFrame(liveErr);
    expect(h.client.state).toBe('open');
    expect(h.events).toHaveLength(2); // queued event discarded!

    const afterLiveErr = reduceProfile2SessionEvent(state, {
      kind: 'history-error',
      generation: gen,
      error: liveErr,
    });
    expect(afterLiveErr.attach).toBeNull();
    expect(profile2SessionCursor(afterLiveErr.state)).toEqual({
      epoch: 'e-1',
      afterSeq: 2,
    });

    // Snapshot attach returning HISTORY_TOO_LARGE rejects with Profile2CallError and does not auto-retry.
    const failSnap = h.client.callV2('session.attach', {
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    h.socket().receiveFrame(
      errorV2(h.socket().lastRequest().id, 'HISTORY_TOO_LARGE', 'Too large'),
    );
    const err = await failSnap.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Profile2CallError);
    expect((err as Profile2CallError).code).toBe('HISTORY_TOO_LARGE');

    // Stale HistoryError for old requestId is ignored.
    const fresh = await h.attachLog(SESSION_ID, 'e-1', 5);
    h.socket().receiveFrame({ ...liveErr, requestId: liveAttach.requestId });
    expect(h.historyErrors).toHaveLength(2);
    // Fresh subscription still receives events.
    h.socket().receiveFrame({
      v: 1,
      kind: 'evt',
      sessionId: SESSION_ID,
      epoch: 'e-1',
      seq: 5,
      type: 'chat:chunk',
      ts: 105,
      payload: { text: 'alive' },
    });
    expect(h.events).toHaveLength(3);
    expect(fresh.requestId).not.toBe(liveAttach.requestId);
  });
});

describe('Profile 2 session reducer recovery, epoch binding, and trace parity', () => {
  it('recovers gaps with cursorPosition, updates live settings/cards, and handles past-head resync', () => {
    let state = initialProfile2SessionState({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    const gen = 1;
    const c1 = reduceProfile2SessionEvent(state, {
      kind: 'connected',
      generation: gen,
    });
    state = c1.state;
    expect(c1.attach?.params).toEqual({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });

    state = reduceProfile2SessionEvent(state, {
      kind: 'attach-succeeded',
      generation: gen,
      token: requireToken(c1.attach),
      result: logWireAttach('e-1', 0, 1),
    }).state;

    // Receive seq 1 baseline, then seq 4 (gap!) -> requests replay from { epoch: 'e-1', afterSeq: 1 }.
    state = reduceProfile2SessionEvent(state, {
      kind: 'event',
      generation: gen,
      frame: {
        v: 1,
        kind: 'evt',
        sessionId: SESSION_ID,
        epoch: 'e-1',
        seq: 1,
        type: 'worker:baseline',
        ts: 1,
        payload: {
          events: [textEvent('h-1')],
          historyMark: { count: 1, lastEventId: 'h-1' },
        },
      },
    }).state;

    const gap = reduceProfile2SessionEvent(state, {
      kind: 'event',
      generation: gen,
      frame: {
        v: 1,
        kind: 'evt',
        sessionId: SESSION_ID,
        epoch: 'e-1',
        seq: 4,
        type: 'worker:question.outcome',
        ts: 4,
        payload: questionCardFixture(true),
      },
    });
    state = gap.state;
    expect(gap.attach?.params).toEqual({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
      cursorPosition: { epoch: 'e-1', afterSeq: 1 },
    });
    expect(state.held.map((f) => f.seq)).toEqual([4]);

    // Fill gap with seq 2 (settings) and seq 3 (question request) -> drains seq 4 (settled card).
    state = reduceProfile2SessionEvent(state, {
      kind: 'attach-succeeded',
      generation: gen,
      token: requireToken(gap.attach),
      result: logWireAttach('e-1', 1, 4),
    }).state;
    for (const frame of [
      {
        v: 1 as const,
        kind: 'evt' as const,
        sessionId: SESSION_ID,
        epoch: 'e-1',
        seq: 2,
        type: 'worker:settings.confirmed',
        ts: 2,
        payload: liveFixture(2),
      },
      {
        v: 1 as const,
        kind: 'evt' as const,
        sessionId: SESSION_ID,
        epoch: 'e-1',
        seq: 3,
        type: 'worker:question.request',
        ts: 3,
        payload: questionCardFixture(false),
      },
    ]) {
      state = reduceProfile2SessionEvent(state, {
        kind: 'event',
        generation: gen,
        frame,
      }).state;
    }

    expect(state.last).toBe(4);
    expect(state.held).toEqual([]);
    expect(state.recovery).toBeNull();
    expect(state.liveState?.revision).toBe(2);
    expect(state.cards).toHaveLength(1);
    expect(state.cards[0].outcome?.kind).toBe('question');

    // Past-head attach on reconnect forces fresh resync and retires old epoch.
    const reconnect = reduceProfile2SessionEvent(state, {
      kind: 'connected',
      generation: 2,
    });
    const pastHead = reduceProfile2SessionEvent(reconnect.state, {
      kind: 'attach-succeeded',
      generation: 2,
      token: requireToken(reconnect.attach),
      result: logWireAttach('e-1', 4, 2),
    });
    expect(pastHead.attach?.params).toEqual({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    expect(pastHead.state.last).toBe(0);
    // Stale frame from retired epoch e-1 is ignored.
    const stale = reduceProfile2SessionEvent(pastHead.state, {
      kind: 'event',
      generation: 2,
      frame: {
        v: 1,
        kind: 'evt',
        sessionId: SESSION_ID,
        epoch: 'e-1',
        seq: 1,
        type: 'chat:chunk',
        ts: 10,
        payload: { text: 'stale' },
      },
    });
    expect(stale.state).toBe(pastHead.state);

    // Held-frame overflow drops held frames and requests resync.
    let over = initialProfile2SessionState({
      workspaceId: WS_ID,
      sessionId: SESSION_ID,
    });
    over = reduceProfile2SessionEvent(over, {
      kind: 'connected',
      generation: 1,
    }).state;
    over = reduceProfile2SessionEvent(over, {
      kind: 'event',
      generation: 1,
      frame: {
        v: 1,
        kind: 'evt',
        sessionId: SESSION_ID,
        epoch: 'e-2',
        seq: 1,
        type: 'worker:baseline',
        ts: 1,
        payload: { events: [], historyMark: { count: 0, lastEventId: null } },
      },
    }).state;
    over = { ...over, recovery: null };
    let lastAttach: unknown = null;
    for (let i = 0; i <= MAX_HELD_FRAMES; i++) {
      const step = reduceProfile2SessionEvent(over, {
        kind: 'event',
        generation: 1,
        frame: {
          v: 1,
          kind: 'evt',
          sessionId: SESSION_ID,
          epoch: 'e-2',
          seq: i + 3,
          type: 'chat:chunk',
          ts: i + 3,
          payload: { text: `c-${i}` },
        },
      });
      over = step.state;
      if (step.attach) {
        lastAttach = step.attach.params;
      }
    }
    expect(over.held).toEqual([]);
    expect(lastAttach).toEqual({ workspaceId: WS_ID, sessionId: SESSION_ID });
  });

  it('matches v1 reducer view and cursor on the tracked uninterrupted measured log', () => {
    const fixtureDir = join(__dirname, '..', 'testing', 'v2.1.4');
    const rawLog = JSON.parse(
      readFileSync(join(fixtureDir, 'log.json'), 'utf8'),
    ) as [
      { h: number; epoch: string; sessionId: string; createdAt: string },
      ...Array<{ s: number; t: string; ts: number; p: unknown }>,
    ];
    const cursor = JSON.parse(
      readFileSync(join(fixtureDir, 'cursor.json'), 'utf8'),
    ) as { epoch: string; afterSeq: number };

    const [header, ...entries] = rawLog;
    const sessionId = IdSchema.parse(header.sessionId);
    const frames: EventFrame[] = entries.map((entry) => ({
      v: 1,
      kind: 'evt',
      sessionId,
      epoch: header.epoch,
      seq: entry.s,
      type: entry.t,
      ts: entry.ts,
      payload: entry.p,
    }));

    let v1 = initialSessionEventState(sessionId);
    let v2 = initialProfile2SessionState({ workspaceId: WS_ID, sessionId });
    for (const frame of frames) {
      v1 = reduceSessionEvent(v1, { kind: 'event', frame }).state;
      v2 = reduceProfile2SessionEvent(v2, {
        kind: 'event',
        generation: 0,
        frame,
      }).state;
    }

    expect(v1.epoch).toBe(cursor.epoch);
    expect(v1.last).toBe(cursor.afterSeq);
    expect(profile2SessionCursor(v2)).toEqual(cursor);
    expect(profile2SessionView(v2)).toEqual(sessionView(v1));
  });
});
