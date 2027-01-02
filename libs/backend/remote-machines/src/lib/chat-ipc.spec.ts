import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ChatIPC,
  ChatReply,
  MachineCall,
  PublicMethod,
} from '@ptah-extension/shared';
import {
  PROFILE2_PROTOCOL_RANGE,
  Profile2CallError,
  WORKER_LIMITS,
  WorkerClientError,
  type Card,
  type EventFrame,
  type Push2,
  type V2,
  type Work,
  type WorkerClient,
} from '@ptah-extension/worker-protocol';
import { WebSocketServer } from 'ws';
import { ChatConnection, type ChatConnectionOptions } from './chat-connection';
import {
  MachineChat,
  unavailableChat,
  type ChatDocument,
  type LeaseKey,
  type LeaseOwner,
  type MachineChatOptions,
} from './chat-ipc';
import type { MachineConnectionOptions } from './machine-connection';
import {
  MachinesService,
  verifyWorkerHost,
  type MachinesServiceOptions,
} from './machines-service';
import { createSshStdioTransport } from './ssh-stdio-transport';

jest.mock('./ssh-stdio-transport', () => ({
  createSshStdioTransport: jest.fn(),
}));

type PublicResult<K extends PublicMethod> = Extract<
  Extract<ChatReply, { method: K }>['response'],
  { ok: true }
>['result'];
/** Methods whose worker result no longer fits the public DTO. */
type Misfit = {
  [K in PublicMethod]: V2[K][1] extends PublicResult<K> ? never : K;
}[PublicMethod];

const WS = 'ws_0123456789ab';
const WORKER = 'worker-1';
const session = { workspaceId: WS, sessionId: 'session-1' };
const ref = { workspaceId: WS, workId: 'work-1', generation: 1 };
const live = {
  generation: 1,
  revision: 1,
  confirmed: {
    mode: 'ask',
    model: 'model',
    effort: null,
    catalogRevision: 0,
  },
  planning: false,
  changedBy: null,
};
const work = {
  ...ref,
  sessionId: 'session-1',
  turnId: 'turn-1',
  operationId: 'op-peer',
  initiator: { mine: true, displayName: 'This computer' },
  origin: 'chat',
  stopOwnership: 'container',
  revision: 1,
  title: 'Task',
  live,
  wait: { questionMs: null, hookMs: 60_000 },
  lock: { state: 'free' },
  state: 'running',
  cards: [],
  reason: null,
} as unknown as Work;
const attached = {
  mode: 'log',
  epoch: 'epoch-1',
  fromSeq: 0,
  headSeq: 0,
  lock: { state: 'free' },
  liveState: null,
  work: [work],
  outcomes: [],
  watermark: 0,
  next: null,
};

type Callbacks = Parameters<
  NonNullable<ChatConnectionOptions['createClient']>
>[0];

let directory: string;
const running: { dispose(): void }[] = [];
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chat-ipc-'));
});
afterEach(async () => {
  for (const item of running.splice(0)) item.dispose();
  await rm(directory, { recursive: true, force: true });
});

function page(webContentsId: number, document: number) {
  const listeners: (() => void)[] = [];
  const sent: { type: string; payload: { machineId: string; chat: never } }[] =
    [];
  let gone = false;
  const value: ChatDocument = {
    webContentsId,
    document,
    send: (message) => {
      if (!gone) sent.push(message as (typeof sent)[number]);
      return !gone;
    },
    onGone: (listener) => {
      if (gone) listener();
      else listeners.push(listener);
    },
  };
  return {
    value,
    sent,
    kinds: () => sent.map(({ payload }) => (payload.chat as never)['kind']),
    drop: () => {
      gone = true;
      for (const listener of listeners.splice(0)) listener();
    },
  };
}

/** A worker peer behind the real ChatConnection and the real ledger. */
function worker(profile: 1 | 2 = 2) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const answers = new Map<string, () => unknown>();
  const callbacks: Callbacks[] = [];
  const answer = async (method: string, params: unknown) => {
    calls.push({ method, params: params as Record<string, unknown> });
    const custom = answers.get(method);
    if (custom) return custom();
    switch (method) {
      case 'hello':
        return {
          protocol: profile,
          worker: {
            machineId: WORKER,
            displayName: 'Box',
            ptahVersion: '2.2.0',
          },
        };
      case 'auth':
        return {
          role: 'client',
          tokenId: 'token-1',
          grant: { machineId: WORKER, workspaceIds: [WS] },
        };
      case 'session.attach':
        return attached;
      case 'work.list':
        return { epoch: 'work', revision: 1, items: [work], next: null };
      case 'work.get':
        return work;
      default:
        return 'operationId' in (params as object)
          ? {
              operationId: (params as { operationId: string }).operationId,
              state: 'accepted',
              work: ref,
              sessionId: null,
            }
          : {};
    }
  };
  const createClient = (next: Callbacks) => {
    callbacks.push(next);
    return {
      profile,
      inboundScope: { generation: 1 },
      connect: async () => undefined,
      call: answer,
      callV2: answer,
      close: () => undefined,
    } as unknown as WorkerClient;
  };
  return {
    calls,
    answers,
    createClient,
    peer: () => callbacks[callbacks.length - 1],
    methods: () => calls.map(({ method }) => method),
  };
}

async function setup(profile: 1 | 2 = 2) {
  const box = worker(profile);
  const main = page(1, 1);
  let caller: ChatDocument | null = main.value;
  const timers: (() => void)[] = [];
  const connections: ChatConnection[] = [];
  const ledgerPath = join(directory, 'receipts.json');
  const chat = new MachineChat({
    ledgerPath,
    document: () => caller,
    protocolRange: PROFILE2_PROTOCOL_RANGE,
    createConnection: (options) => {
      const connection = new ChatConnection({
        ...options,
        createClient: box.createClient,
        setTimer: (callback) => {
          timers.push(callback);
          return 0 as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimer: () => undefined,
      });
      connections.push(connection);
      return connection;
    },
  });
  running.push(chat);
  const target = {
    machineId: 'machine-1',
    alias: 'box',
    label: 'Box',
    token: 'secret',
    workerMachineId: WORKER,
    ptahVersion: '2.2.0',
  };
  chat.openDocument();
  await chat.bind(target);
  const state = () => {
    const states = main.sent.filter(
      ({ payload }) => (payload.chat as never)['kind'] === 'state',
    );
    return states[states.length - 1].payload.chat as {
      connected: boolean;
      connectionGeneration: number;
      profile: number | null;
      workspaceIds: string[];
    };
  };
  const input = (call: MachineCall, extra: object = {}) =>
    ({
      machineId: 'machine-1',
      workerId: WORKER,
      connectionGeneration: state().connectionGeneration,
      call,
      ...extra,
    }) as ChatIPC;
  const attach = (ownerId: string, leaseId: string) =>
    chat.handle(
      input(
        { method: 'session.attach', params: session },
        { view: { ownerId, leaseId } },
      ),
    );
  const detach = (ownerId: string, leaseId: string) =>
    chat.handle(
      input(
        { method: 'session.detach', params: session },
        { view: { ownerId, leaseId } },
      ),
    );
  const event = (seq: number, extra: Partial<EventFrame> = {}): EventFrame => ({
    v: 1,
    kind: 'evt',
    sessionId: session.sessionId,
    epoch: 'epoch-1',
    seq,
    type: 'chat:chunk',
    ts: seq,
    payload: { text: String(seq) },
    ...extra,
  });
  return {
    box,
    main,
    chat,
    target,
    timers,
    ledgerPath,
    state,
    input,
    attach,
    detach,
    event,
    /** Views that the connection still knows, with their callbacks. */
    owners: () => connections[0]['owners'].size,
    detached: () =>
      box.methods().filter((method) => method === 'session.detach').length,
    use: (document: ChatDocument | null) => {
      caller = document;
    },
  };
}
const list: MachineCall = { method: 'work.list', params: {} };
const stop = (operationId = 'op-1'): MachineCall => ({
  method: 'work.stop',
  params: { operationId, ...ref },
});
/** The durable entry of one command, or undefined when there is none. */
const journalEntry = (ledgerPath: string, operationId: string) =>
  JSON.parse(readFileSync(ledgerPath, 'utf8')).entries[operationId];
const refused = (code: string) => ({
  response: { ok: false, error: { code } },
});

describe('MachineChat', () => {
  it('keeps DTO parity between the worker and the public results', () => {
    const misfits: [Misfit] extends [never] ? [] : [Misfit] = [];
    expect(misfits).toEqual([]);
  });

  it('is dormant without profile 2 in its range', () => {
    const options = { ledgerPath: 'unused', document: () => null };
    expect(MachineChat.enabled(undefined)).toBe(false);
    expect(MachineChat.enabled(options)).toBe(false);
    expect(
      MachineChat.enabled({
        ...options,
        protocolRange: PROFILE2_PROTOCOL_RANGE,
      }),
    ).toBe(true);
  });

  it('answers unavailable while unbound and at profile 1', async () => {
    const { chat, input, state } = await setup(1);
    expect(state()).toMatchObject({ connected: true, profile: 1 });
    expect(chat.ownsDrive('machine-1')).toBe(false);
    for (const call of [
      input(list),
      { ...input(list), machineId: 'other' },
      input(stop()),
    ])
      await expect(chat.handle(call)).resolves.toEqual(unavailableChat(call));
  });

  it('inserts the installation ID and journals a command before it is sent', async () => {
    const { chat, box, input, ledgerPath, main } = await setup();
    let journalled: unknown;
    box.answers.set('work.stop', () => {
      journalled = journalEntry(ledgerPath, 'op-1');
      return {
        operationId: 'op-1',
        state: 'accepted',
        work: ref,
        sessionId: null,
      };
    });
    await expect(chat.handle(input(stop()))).resolves.toMatchObject({
      method: 'work.stop',
      response: { ok: true, result: { state: 'accepted' } },
    });
    const sent = box.calls.find(({ method }) => method === 'work.stop');
    const bound = box.calls.find(({ method }) => method === 'controller.bind');
    expect(sent?.params['controllerId']).toBe(bound?.params['controllerId']);
    expect(sent?.params['controllerId']).toEqual(expect.any(String));
    // The peer read this entry before it answered the call.
    expect(journalled).toMatchObject({
      operationId: 'op-1',
      method: 'work.stop',
      controllerId: sent?.params['controllerId'],
      state: 'pending',
      work: null,
    });
    // The installation ID and the token never reach the renderer.
    expect(JSON.stringify(main.sent)).not.toContain(
      String(sent?.params['controllerId']),
    );
    await expect(chat.handle(input(stop()))).resolves.toMatchObject(
      refused('ID_CONFLICT'),
    );
  });

  it('refuses a forged sender, owner, worker, generation or workspace', async () => {
    const { chat, box, input, use, main } = await setup();
    const before = box.calls.length;
    const owner: LeaseOwner = { webContentsId: 1, document: 1, ownerId: 'tab' };
    const view = { ownerId: 'tab', leaseId: 'lease-1' };
    const attach = input(
      { method: 'session.attach', params: session },
      { view },
    );
    for (const sender of [
      { ...owner, webContentsId: 9 },
      { ...owner, document: 9 },
      { ...owner, ownerId: 'forged' },
    ])
      await expect(chat.invoke(sender, attach)).resolves.toMatchObject(
        refused('NOT_PERMITTED'),
      );
    for (const [call, code] of [
      [{ ...input(list), workerId: 'forged' }, 'STALE'],
      [{ ...input(list), connectionGeneration: 99 }, 'STALE'],
      [
        input({ method: 'models.list', params: { workspaceId: 'ws_other' } }),
        'NOT_PERMITTED',
      ],
      [
        input({
          method: 'session.mode.set',
          params: {
            operationId: 'op-2',
            target: { ...ref, workspaceId: 'ws_other' },
            revision: 1,
            mode: 'ask',
          },
        }),
        'NOT_PERMITTED',
      ],
    ] as const)
      await expect(chat.handle(call as ChatIPC)).resolves.toMatchObject(
        refused(code),
      );
    use(null);
    await expect(chat.handle(input(list))).resolves.toMatchObject(
      refused('NOT_PERMITTED'),
    );
    main.drop();
    use(main.value);
    await expect(chat.handle(input(list))).resolves.toMatchObject(
      refused('NOT_PERMITTED'),
    );
    expect(box.calls).toHaveLength(before);
  });

  it('claims work as mine only when the local ledger has the command', async () => {
    const { chat, box, input } = await setup();
    const own = { ...work, operationId: 'op-1' };
    const outside = { ...work, workspaceId: 'ws_other' };
    await chat.handle(input(stop()));
    box.answers.set('work.list', () => ({
      epoch: 'work',
      revision: 1,
      items: [own, work, outside],
      next: null,
    }));
    const { response } = await chat.handle(input(list));
    expect(response).toMatchObject({
      ok: true,
      result: {
        items: [
          { operationId: 'op-1', initiator: { mine: true } },
          { operationId: 'op-peer', initiator: { mine: false } },
        ],
      },
    });
    expect(response).toHaveProperty('result.items.length', 2);
  });

  it('separates a definite refusal from an uncertain command', async () => {
    const { chat, box, input } = await setup();
    const fail = (error: Error) => () => {
      throw error;
    };
    box.answers.set(
      'work.stop',
      fail(new Profile2CallError({ code: 'STOP_FAILED', reason: 'No.' })),
    );
    await expect(chat.handle(input(stop('a')))).resolves.toMatchObject(
      refused('STOP_FAILED'),
    );
    for (const [id, error] of [
      ['b', new WorkerClientError('CALL_TIMEOUT')],
      ['c', new WorkerClientError('CONNECTION_CLOSED')],
      ['d', new Error('unexpected')],
    ] as const) {
      box.answers.set('work.stop', fail(error));
      await expect(chat.handle(input(stop(id)))).resolves.toMatchObject({
        response: {
          ok: true,
          result: { operationId: id, state: 'unknown', work: null },
        },
      });
    }
    box.answers.set('work.list', fail(new WorkerClientError('CALL_TIMEOUT')));
    await expect(chat.handle(input(list))).resolves.toMatchObject(
      refused('CLOSING'),
    );
  });

  it.each([
    { state: 'submitted', work: { ...ref, workId: 'work-b' }, sessionId: 'b' },
    { state: 'refused', error: { code: 'BUSY', reason: 'Not run.' } },
  ])(
    'does not settle a command with a $state receipt of another operation',
    async (body) => {
      const { chat, box, input, ledgerPath } = await setup();
      const foreign = () => ({ operationId: 'op-b', ...body });
      const unknown = {
        response: {
          ok: true,
          result: { operationId: 'op-a', state: 'unknown', work: null },
        },
      };
      let sent: unknown;
      box.answers.set('work.stop', () => {
        sent = journalEntry(ledgerPath, 'op-a');
        return foreign();
      });
      await expect(chat.handle(input(stop('op-a')))).resolves.toEqual({
        method: 'work.stop',
        ...unknown,
      });
      expect(sent).toMatchObject({ state: 'pending', work: null });
      expect(journalEntry(ledgerPath, 'op-a')).toEqual(sent);
      expect(journalEntry(ledgerPath, 'op-b')).toBeUndefined();
    },
  );

  it('does not answer a lookup with the receipt of another operation', async () => {
    const { chat, box, input, ledgerPath } = await setup();
    box.answers.set('work.stop', () => {
      throw new WorkerClientError('CALL_TIMEOUT');
    });
    await chat.handle(input(stop('op-a')));
    const pending = journalEntry(ledgerPath, 'op-a');
    expect(pending).toMatchObject({ state: 'pending', work: null });
    box.answers.set('operation.get', () => ({
      operationId: 'op-b',
      state: 'submitted',
      work: { ...ref, workId: 'work-b' },
      sessionId: 'b',
    }));
    await expect(
      chat.handle(
        input({
          method: 'operation.get',
          params: { workspaceId: WS, operationId: 'op-a' },
        }),
      ),
    ).resolves.toEqual({
      method: 'operation.get',
      response: {
        ok: true,
        result: { operationId: 'op-a', state: 'unknown', work: null },
      },
    });
    expect(journalEntry(ledgerPath, 'op-a')).toEqual(pending);
    expect(journalEntry(ledgerPath, 'op-b')).toBeUndefined();
  });

  it('sends a session event only to the document that leased the view', async () => {
    const { chat, box, main, attach, event, use, detach } = await setup();
    const other = page(1, 2);
    use(other.value);
    chat.openDocument();
    use(main.value);
    box.peer().onEvent(event(1));
    expect(main.kinds()).not.toContain('event');
    await expect(attach('tab', 'lease-1')).resolves.toMatchObject({
      response: {
        ok: true,
        result: { mode: 'log', work: [{ initiator: { mine: false } }] },
      },
    });
    box.peer().onEvent(event(1));
    box.peer().onEvent(event(1, { sessionId: 'unexpected' }));
    expect(main.sent[main.sent.length - 1]).toEqual({
      type: 'machines:event',
      payload: {
        machineId: 'machine-1',
        chat: {
          kind: 'event',
          workerId: WORKER,
          connectionGeneration: 1,
          profile: 2,
          ...session,
          ownerId: 'tab',
          leaseId: 'lease-1',
          epoch: 'epoch-1',
          seq: 1,
          type: 'chat:chunk',
          payload: { text: '1' },
        },
      },
    });
    expect(main.kinds().filter((kind) => kind === 'event')).toHaveLength(1);
    expect(other.kinds()).not.toContain('event');
    await detach('tab', 'lease-1');
    box.peer().onEvent(event(2));
    expect(main.kinds().filter((kind) => kind === 'event')).toHaveLength(1);
  });

  it('corrects a claimed answer in an event card', async () => {
    const { box, main, attach, event } = await setup();
    await attach('tab', 'lease-1');
    const card = {
      ...ref,
      requestId: 'request-1',
      deadline: null,
      cause: null,
      kind: 'permission',
      tool: 'Bash',
      argumentsJson: '{}',
      always: false,
      outcome: {
        by: { mine: true, displayName: 'Peer' },
        operationId: 'op-peer',
        source: 'client',
        kind: 'permission',
        value: { decision: 'allow' },
      },
    } as unknown as Card;
    box
      .peer()
      .onEvent(event(1, { type: 'worker:permission.outcome', payload: card }));
    expect(main.sent[main.sent.length - 1].payload.chat).toMatchObject({
      payload: { outcome: { by: { mine: false } } },
    });
  });

  it('corrects a claimed settings change in work, snapshots and events', async () => {
    const { chat, box, main, attach, event, input } = await setup();
    const claimed = {
      ...live,
      changedBy: { mine: true, displayName: 'Peer' },
    };
    const corrected = { changedBy: { mine: false, displayName: 'Peer' } };
    const items = [{ ...work, live: claimed }];
    box.answers.set('work.list', () => ({
      epoch: 'work',
      revision: 1,
      items,
      next: null,
    }));
    await expect(chat.handle(input(list))).resolves.toMatchObject({
      response: { ok: true, result: { items: [{ live: corrected }] } },
    });
    box.answers.set('session.attach', () => ({
      ...attached,
      liveState: claimed,
      work: items,
    }));
    await expect(attach('tab', 'lease-1')).resolves.toMatchObject({
      response: {
        ok: true,
        result: { liveState: corrected, work: [{ live: corrected }] },
      },
    });
    for (const [index, type] of [
      'worker:settings.confirmed',
      'worker:planning.changed',
    ].entries()) {
      box.peer().onEvent(event(index + 1, { type, payload: claimed }));
      expect(main.sent[main.sent.length - 1].payload.chat).toMatchObject({
        type,
        payload: corrected,
      });
    }
  });

  it('claims a settings receipt only when the ledger has its command', async () => {
    const { chat, box, input } = await setup();
    await chat.handle(input(stop('op-1')));
    const read = (operationId: string) => {
      box.answers.set('operation.get', () => ({
        operationId,
        state: 'applied',
        result: { ...live, changedBy: { mine: true, displayName: 'Peer' } },
      }));
      return chat.handle(
        input({
          method: 'operation.get',
          params: { workspaceId: WS, operationId },
        }),
      );
    };
    await expect(read('op-1')).resolves.toMatchObject({
      response: { ok: true, result: { result: { changedBy: { mine: true } } } },
    });
    await expect(read('op-peer')).resolves.toMatchObject({
      response: {
        ok: true,
        result: { result: { changedBy: { mine: false } } },
      },
    });
  });

  it('ignores a stale release after the view was reopened', async () => {
    const { chat, attach, detach, detached, box, main, event } = await setup();
    await attach('tab', 'lease-1');
    await attach('tab', 'lease-2');
    await detach('tab', 'lease-1');
    expect(detached()).toBe(0);
    box.peer().onEvent(event(1));
    expect(main.sent[main.sent.length - 1].payload.chat).toMatchObject({
      kind: 'event',
      leaseId: 'lease-2',
    });
    await detach('forged', 'lease-2');
    expect(detached()).toBe(0);
    await detach('tab', 'lease-2');
    expect(detached()).toBe(1);
    expect(chat.ownsDrive('machine-1')).toBe(true);
  });

  it('detaches once after the last view, and only the session', async () => {
    const { chat, attach, detach, detached, box, main, use } = await setup();
    const next = page(1, 2);
    await attach('tab', 'lease-1');
    await attach('list', 'lease-2');
    use(next.value);
    // A reloaded page can reuse both the owner ID and the lease ID.
    await attach('tab', 'lease-1');
    main.drop();
    expect(detached()).toBe(0);
    await detach('tab', 'lease-1');
    expect(detached()).toBe(1);
    const push: Push2 = {
      v: 1,
      kind: 'ctl',
      type: 'work.changed',
      payload: { epoch: 'work', revision: 2, ref },
    } as Push2;
    box.peer().onPush(push);
    box.peer().onPush({
      ...push,
      payload: { ...push.payload, ref: { ...ref, workspaceId: 'ws_other' } },
    } as Push2);
    expect(next.kinds().filter((kind) => kind === 'work')).toHaveLength(1);
    await expect(
      chat.acquire({} as never, {
        webContentsId: 1,
        document: 1,
        ownerId: 'x',
      }),
    ).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('releases and retires a failed first attach', async () => {
    const { box, attach, main, event } = await setup();
    box.answers.set('session.attach', () => {
      throw new Profile2CallError({ code: 'NOT_FOUND', reason: 'Gone.' });
    });
    await expect(attach('tab', 'lease-1')).resolves.toMatchObject(
      refused('NOT_FOUND'),
    );
    box.answers.delete('session.attach');
    box.peer().onEvent(event(1));
    expect(main.kinds()).not.toContain('event');
    // A closed lease ID cannot be acquired again; a retry needs a new one.
    await expect(attach('tab', 'lease-1')).resolves.toMatchObject(
      refused('STALE'),
    );
    await expect(attach('tab', 'lease-2')).resolves.toMatchObject({
      response: { ok: true },
    });
  });

  it('keeps no view of a document that is gone', async () => {
    const { attach, owners, detached, use, box, main, event } = await setup();
    await attach('list', 'lease-1');
    expect(owners()).toBe(1);
    for (let document = 2; document < 12; document++) {
      const next = page(1, document);
      use(next.value);
      await expect(attach('tab', 'lease-1')).resolves.toMatchObject({
        response: { ok: true },
      });
      expect(owners()).toBe(2);
      next.drop();
      expect(owners()).toBe(1);
    }
    expect(detached()).toBe(0);
    box.peer().onEvent(event(1));
    expect(main.kinds()).toContain('event');
  });

  it('keeps no view of a failed first attach', async () => {
    const { attach, owners, box } = await setup();
    await attach('list', 'lease-1');
    box.answers.set('session.attach', () => {
      throw new Profile2CallError({ code: 'NOT_FOUND', reason: 'Gone.' });
    });
    for (let n = 0; n < 10; n++)
      await expect(attach(`tab-${n}`, `failed-${n}`)).resolves.toMatchObject(
        refused('NOT_FOUND'),
      );
    expect(owners()).toBe(1);
  });

  it('keeps the view of a newer attach that overlaps one of the same lease', async () => {
    const { box, attach, detach, detached, main, event } = await setup();
    const [older, newer] = await Promise.all([
      attach('tab', 'lease-1'),
      attach('tab', 'lease-1'),
    ]);
    expect(older).toMatchObject(refused('STALE'));
    expect(newer).toMatchObject({ response: { ok: true } });
    box.peer().onEvent(event(1));
    expect(main.sent[main.sent.length - 1].payload.chat).toMatchObject({
      kind: 'event',
      leaseId: 'lease-1',
    });
    await detach('tab', 'lease-1');
    expect(detached()).toBe(1);
  });

  it('releases the view when the last of two overlapping attaches fails', async () => {
    const { box, attach, owners } = await setup();
    box.answers.set('session.attach', () => {
      throw new Profile2CallError({ code: 'NOT_FOUND', reason: 'Gone.' });
    });
    const [older, newer] = await Promise.all([
      attach('tab', 'lease-1'),
      attach('tab', 'lease-1'),
    ]);
    expect(older).toMatchObject(refused('STALE'));
    expect(newer).toMatchObject(refused('NOT_FOUND'));
    box.answers.delete('session.attach');
    expect(owners()).toBe(0);
    // The released lease ID is retired, not kept by a view.
    await expect(attach('other', 'lease-1')).resolves.toMatchObject(
      refused('STALE'),
    );
    await expect(attach('other', 'lease-2')).resolves.toMatchObject({
      response: { ok: true },
    });
  });

  it('refuses the lease ID of a closed attach and accepts a fresh one', async () => {
    const { box, attach, detach, main, event } = await setup();
    let answer: (value: unknown) => void = () => undefined;
    box.answers.set(
      'session.attach',
      () => new Promise((resolve) => (answer = resolve)),
    );
    const older = attach('tab', 'lease-1');
    await new Promise((resolve) => setImmediate(resolve));
    await detach('tab', 'lease-1');
    box.answers.delete('session.attach');
    await expect(attach('tab', 'lease-1')).resolves.toMatchObject(
      refused('STALE'),
    );
    await expect(attach('tab', 'lease-2')).resolves.toMatchObject({
      response: { ok: true },
    });
    answer(attached);
    await expect(older).resolves.toMatchObject(refused('STALE'));
    box.peer().onEvent(event(1));
    expect(main.sent[main.sent.length - 1].payload.chat).toMatchObject({
      kind: 'event',
      leaseId: 'lease-2',
    });
  });

  it('keeps a reopened view when the detach of the closed one repeats', async () => {
    const { attach, detach, detached, owners, box, main, event } =
      await setup();
    await attach('tab', 'lease-1');
    // A second attach on a live lease shares its view.
    await expect(attach('tab', 'lease-1')).resolves.toMatchObject({
      response: { ok: true },
    });
    expect(owners()).toBe(1);
    await detach('tab', 'lease-1');
    await detach('tab', 'lease-1');
    expect(detached()).toBe(1);
    await expect(attach('tab', 'lease-1')).resolves.toMatchObject(
      refused('STALE'),
    );
    await attach('tab', 'lease-2');
    await detach('tab', 'lease-1');
    expect(detached()).toBe(1);
    box.peer().onEvent(event(1));
    expect(main.sent[main.sent.length - 1].payload.chat).toMatchObject({
      kind: 'event',
      leaseId: 'lease-2',
    });
  });

  it('refuses the lease ID of a view that a newer one replaced', async () => {
    const { attach, detach, detached } = await setup();
    await attach('tab', 'lease-1');
    await attach('tab', 'lease-2');
    await expect(attach('tab', 'lease-1')).resolves.toMatchObject(
      refused('STALE'),
    );
    await detach('tab', 'lease-1');
    expect(detached()).toBe(0);
    await detach('tab', 'lease-2');
    expect(detached()).toBe(1);
  });

  it('releases only the exact lease object', async () => {
    const { chat, attach, detached } = await setup();
    const key = {
      machineId: 'machine-1',
      workerId: WORKER,
      label: 'Box',
      workspaceLabel: WS,
      ...session,
    } as LeaseKey;
    const owner = { webContentsId: 1, document: 1, ownerId: 'tab' };
    const first = await chat.acquire(key, owner, 'lease-1');
    await attach('tab', 'lease-1');
    chat.release(first);
    const second = await chat.acquire(key, owner, 'lease-1');
    await attach('tab', 'lease-1');
    expect(second).toEqual(first);
    expect(detached()).toBe(1);
    chat.release(first);
    expect(detached()).toBe(1);
    chat.release(second);
    expect(detached()).toBe(2);
  });

  it('forgets the closed lease IDs of a document that is gone', async () => {
    const { chat, attach, detach, use } = await setup();
    for (let document = 2; document < 5; document++) {
      const next = page(1, document);
      use(next.value);
      // Each document has its own lease IDs.
      await expect(attach('tab', 'lease-1')).resolves.toMatchObject({
        response: { ok: true },
      });
      await detach('tab', 'lease-1');
      expect(chat['retired'].size).toBe(1);
      next.drop();
      expect(chat['retired'].size).toBe(0);
    }
  });

  it('detaches the session when a reopened view cannot attach', async () => {
    const { box, attach, detach, detached } = await setup();
    const refuseAttach = () => {
      throw new Profile2CallError({ code: 'NOT_FOUND', reason: 'Gone.' });
    };
    await attach('tab', 'lease-1');
    await attach('list', 'lease-2');
    box.answers.set('session.attach', refuseAttach);
    await expect(attach('tab', 'lease-3')).resolves.toMatchObject(
      refused('NOT_FOUND'),
    );
    // The host keeps one subscription for both views, so it does not detach yet.
    // A real worker may drop the subscription that the list view still uses
    // (see C1, open item 9).
    expect(detached()).toBe(0);
    await expect(attach('list', 'lease-4')).resolves.toMatchObject(
      refused('NOT_FOUND'),
    );
    expect(detached()).toBe(1);
    await detach('list', 'lease-4');
    expect(detached()).toBe(1);
  });

  it('detaches a replaced attach that the worker accepted', async () => {
    const { box, attach, detached } = await setup();
    let answer: (value: unknown) => void = () => undefined;
    box.answers.set(
      'session.attach',
      () => new Promise((resolve) => (answer = resolve)),
    );
    const older = attach('tab', 'lease-1');
    await new Promise((resolve) => setImmediate(resolve));
    const newer = attach('tab', 'lease-1');
    box.answers.set('session.attach', () => {
      throw new Profile2CallError({ code: 'NOT_FOUND', reason: 'Gone.' });
    });
    answer(attached);
    await expect(older).resolves.toMatchObject(refused('STALE'));
    await expect(newer).resolves.toMatchObject(refused('NOT_FOUND'));
    expect(detached()).toBe(1);
  });

  it('keeps the subscription of a reopened view when the old attach ends', async () => {
    const { box, attach, detach, detached } = await setup();
    let refuseOlder: (error: Error) => void = () => undefined;
    box.answers.set(
      'session.attach',
      () => new Promise((_resolve, reject) => (refuseOlder = reject)),
    );
    const older = attach('tab', 'lease-1');
    await new Promise((resolve) => setImmediate(resolve));
    box.answers.delete('session.attach');
    await expect(attach('tab', 'lease-2')).resolves.toMatchObject({
      response: { ok: true },
    });
    refuseOlder(new Profile2CallError({ code: 'NOT_FOUND', reason: 'Gone.' }));
    await expect(older).resolves.toMatchObject(refused('NOT_FOUND'));
    await detach('tab', 'lease-2');
    expect(detached()).toBe(1);
  });

  it('can bind a machine again after its connection could not be made', async () => {
    const box = worker();
    const main = page(1, 1);
    let broken = true;
    const chat = new MachineChat({
      ledgerPath: join(directory, 'receipts.json'),
      document: () => main.value,
      protocolRange: PROFILE2_PROTOCOL_RANGE,
      createConnection: (options) => {
        if (broken) throw new Error('no connection');
        return new ChatConnection({
          ...options,
          createClient: box.createClient,
        });
      },
    });
    running.push(chat);
    const target = {
      machineId: 'machine-1',
      alias: 'box',
      label: 'Box',
      token: 'secret',
      workerMachineId: WORKER,
      ptahVersion: '2.2.0',
    };
    await expect(chat.bind(target)).rejects.toThrow('no connection');
    broken = false;
    await chat.bind(target);
    expect(chat.ownsDrive('machine-1')).toBe(true);
  });

  it('never repeats a generation after a reconnect or a new binding', async () => {
    const { chat, box, input, state, timers, target } = await setup();
    const first = input(list);
    box.peer().onClose(1006);
    expect(state()).toMatchObject({ connected: false, profile: null });
    expect(chat.ownsDrive('machine-1')).toBe(true);
    await expect(chat.handle(first)).resolves.toMatchObject(refused('CLOSING'));
    timers[0]();
    await new Promise((resolve) => setImmediate(resolve));
    expect(state()).toMatchObject({ connected: true, workspaceIds: [WS] });
    const second = input(list);
    await expect(chat.handle(first)).resolves.toMatchObject(refused('STALE'));
    await expect(chat.handle(second)).resolves.toMatchObject({
      response: { ok: true },
    });
    chat.unbind('machine-1');
    expect(state().connected).toBe(false);
    await expect(chat.handle(second)).resolves.toEqual(unavailableChat(second));
    await chat.bind(target);
    await expect(chat.handle(second)).resolves.toMatchObject(refused('STALE'));
  });
});

describe('MachinesService chat', () => {
  async function service(chat: Partial<MachineChatOptions>) {
    const box = worker();
    const main = page(1, 1);
    let options: MachineConnectionOptions | undefined;
    const v1 = {
      state: 'connected',
      connect: async () => undefined,
      call: jest.fn(async () => ({})),
      dispose: jest.fn(),
    };
    const ledgerPath = join(directory, 'receipts.json');
    const machines = new MachinesService({
      registry: {
        read: async () => ({
          machines: [
            { machineId: 'machine-1', alias: 'box', workerMachineId: WORKER },
          ],
        }),
        write: async () => undefined,
      },
      tokens: { get: async () => 'secret' },
      security: {
        read: async () => ({
          profile: {
            preset: 'trusted-lan',
            overrides: { tokenStorage: 'keyring-preferred' },
          },
          pin: {},
        }),
        reconcile: async () => new Map(),
      },
      trust: { pinned: async () => ({}), retire: () => undefined },
      tunnel: {},
      webviewManager: { broadcastMessage: async () => undefined },
      ptahVersion: '2.2.0',
      createConnection: (next: MachineConnectionOptions) => {
        options = next;
        return v1;
      },
      chat: {
        ledgerPath,
        document: () => main.value,
        createConnection: (next: ChatConnectionOptions) =>
          new ChatConnection({
            ...next,
            requirements: undefined,
            createClient: box.createClient,
          }),
        ...chat,
      },
    } as unknown as MachinesServiceOptions);
    running.push(machines);
    await machines.list();
    options?.onState?.({ machineId: 'machine-1', state: 'connected' });
    return { machines, main, box, v1, ledgerPath };
  }
  const drive = (machines: MachinesService) =>
    [
      machines.call('machine-1', 'session.start', {
        workspaceId: WS,
        prompt: 'hello',
      }),
      machines.call('machine-1', 'session.continue', {
        sessionId: 's',
        prompt: 'hello',
      }),
      machines.call('machine-1', 'session.stop', { sessionId: 's' }),
      machines.call('machine-1', 'permission.respond', {
        sessionId: 's',
        requestId: 'r',
        decision: 'allow',
      }),
    ] as Promise<unknown>[];

  it('opens nothing and answers unavailable with the default range', async () => {
    const { machines, main, box, ledgerPath, v1 } = await service({});
    const call = {
      machineId: 'machine-1',
      workerId: WORKER,
      connectionGeneration: 1,
      call: list,
    } as ChatIPC;
    await expect(machines.chat(call)).resolves.toEqual(unavailableChat(call));
    await Promise.all(drive(machines));
    expect(v1.call).toHaveBeenCalledTimes(4);
    expect(box.calls).toEqual([]);
    expect(main.sent).toEqual([]);
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it('refuses direct profile 1 drive calls once chat uses profile 2', async () => {
    const { machines, main, v1 } = await service({
      protocolRange: PROFILE2_PROTOCOL_RANGE,
    });
    await new Promise<void>((resolve) => {
      const wait = () =>
        main.sent.some(
          ({ payload }) => (payload.chat as never)['connected'] === true,
        )
          ? resolve()
          : setTimeout(wait, 5);
      wait();
    });
    for (const call of drive(machines))
      await expect(call).rejects.toMatchObject({
        code: 'MACHINE_NOT_FOUND_OR_FORBIDDEN',
      });
    expect(v1.call).not.toHaveBeenCalled();
    await machines.call('machine-1', 'sessions.list', { workspaceId: WS });
    expect(v1.call).toHaveBeenCalledTimes(1);
    main.sent.length = 0;
    await machines.list();
    expect(main.kinds()).toEqual(['state']);
  });
});

describe('verifyWorkerHost', () => {
  it.each([
    ['accepts a hello', 0, true],
    ['rejects a hello above 1 MiB', WORKER_LIMITS.maxPayloadBytes, false],
  ])('%s', async (_name, padding, accepted) => {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    try {
      await new Promise((resolve) => server.once('listening', resolve));
      const methods: string[] = [];
      server.on('connection', (socket) => {
        socket.on('error', () => undefined);
        socket.on('message', (data) => {
          const { id, method } = JSON.parse(data.toString());
          methods.push(method);
          const frame = JSON.stringify({
            v: 1,
            kind: 'res',
            id,
            ok: true,
            result: {
              protocol: 1,
              worker: {
                machineId: WORKER,
                displayName: 'Box',
                ptahVersion: '2.2.0',
              },
            },
          });
          // JSON allows trailing spaces, so only the size differs.
          socket.send(frame + ' '.repeat(padding));
        });
      });
      const { port } = server.address() as AddressInfo;
      jest
        .mocked(createSshStdioTransport)
        .mockImplementation(() => connect(port, '127.0.0.1'));
      const verified = verifyWorkerHost(
        {
          invocation: { route: { alias: 'box' }, args: [] },
          identityFile: '',
        } as unknown as Parameters<typeof verifyWorkerHost>[0],
        '2.2.0',
        new AbortController().signal,
      );
      if (accepted) await expect(verified).resolves.toBe(WORKER);
      else await expect(verified).rejects.toBeInstanceOf(WorkerClientError);
      expect(methods).toEqual(['hello']);
    } finally {
      for (const client of server.clients) client.terminate();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
