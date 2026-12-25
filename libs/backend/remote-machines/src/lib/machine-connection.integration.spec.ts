import 'reflect-metadata';
jest.mock('@ptah-extension/rpc-handlers', () => ({
  capabilities: (value: unknown) => value,
  RPC_CAPABILITIES: [],
}));
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as netConnect } from 'node:net';
import WebSocket from 'ws';
import { NullSessionDriverLock } from '@ptah-extension/platform-core';
import type { EventFrame, WorkerClient } from '@ptah-extension/worker-protocol';
import {
  createWorkerServer,
  PairingWindow,
  SessionEventLog,
  SessionFanOut,
  SessionLogWriter,
  TokenStore,
  Transcript,
  WorkspaceRegistry,
  workerPaths,
  type WorkerServer,
} from '@ptah-extension/worker-runtime';
import {
  MachineConnection,
  type MachineConnectionRequirements,
} from './machine-connection';

let server: WorkerServer | undefined;
let directory: string;
let connection: MachineConnection | undefined;
afterEach(async () => {
  connection?.dispose();
  await server?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
  connection = undefined;
  server = undefined;
});

it('connects over a real Duplex, round-trips a call, then schedules retry on server close', async () => {
  directory = await mkdtemp(join(tmpdir(), 'ptah-machine-duplex-'));
  const paths = workerPaths(directory);
  const tokens = new TokenStore(paths);
  const grant = { machineId: 'm', workspaceIds: [] };
  const issued = await tokens.issue('desktop', grant);
  server = await createWorkerServer({
    port: 0,
    identity: {
      machineId: 'm',
      displayName: 'machine',
      ptahVersion: 'test-version',
    },
    pairing: new PairingWindow(new WorkspaceRegistry(paths), 'm'),
    tokens,
    handle: async (method) => {
      if (method === 'workspaces.list') return [];
      throw new Error(`Unexpected method ${method}`);
    },
  });
  const port = server.port;
  connection = new MachineConnection({
    machineId: 'm',
    alias: 'host',
    token: issued.token,
    workerMachineId: 'm',
    ptahVersion: 'test-version',
    port,
    createTransport: () => netConnect(port, '127.0.0.1'),
    random: () => 0,
  });
  await connection.connect();
  expect(connection.state).toBe('connected');
  expect(await connection.call('workspaces.list', {})).toEqual([]);
  const wrong = new MachineConnection({
    machineId: 'local',
    alias: 'host',
    token: issued.token,
    workerMachineId: 'different-worker',
    ptahVersion: 'test-version',
    port,
    createTransport: () => netConnect(port, '127.0.0.1'),
  });
  await expect(wrong.connect()).rejects.toThrow();
  expect(wrong.state).toBe('unpaired');
  expect(wrong.reason).toBe('worker-identity-changed');
  wrong.dispose();
  await server.close();
  server = undefined;
  for (let i = 0; i < 30 && connection.state === 'connected'; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(connection.state).toBe('offline');
  expect(connection.nextRetryAt).toBeGreaterThan(Date.now());
  connection.dispose();
  connection = undefined;
}, 15000);

it('revokes on the live exchange client before reconnecting with the prior grant', async () => {
  directory = await mkdtemp(join(tmpdir(), 'ptah-machine-exchange-'));
  const paths = workerPaths(directory);
  const tokens = new TokenStore(paths);
  const workspaces = new WorkspaceRegistry(paths);
  const workspace = await workspaces.register(directory);
  const grant = { machineId: 'worker', workspaceIds: [workspace.workspaceId] };
  const prior = await tokens.issue('previous desktop', grant);
  const pairing = new PairingWindow(workspaces, 'worker');
  server = await createWorkerServer({
    port: 0,
    identity: {
      machineId: 'worker',
      displayName: 'machine',
      ptahVersion: 'test-version',
    },
    pairing,
    tokens,
    handle: async (method, _params, _grant, _admin, peer) => {
      if (method === 'workspaces.list') return [];
      if (method === 'token.revokeSelf' && peer.tokenId) {
        await tokens.revoke(peer.tokenId);
        return {};
      }
      throw new Error('Unexpected worker request');
    },
  });
  const port = server.port;
  const requirements: MachineConnectionRequirements = {
    prepareTransport: async () => ({
      invocation: {
        route: {
          alias: 'host',
          host: 'host',
          port: 22,
          user: 'test',
          proxyJump: null,
        },
        knownHostsFile: join(directory, 'known_hosts'),
        hostKeyAlias: 'pin',
        args: ['-o', 'StrictHostKeyChecking=yes'],
      },
      identityFile: join(directory, 'identity'),
    }),
  };
  const stages: string[] = [];
  const wire: Array<{
    sent: jest.SpyInstance;
    close: jest.SpyInstance;
    socket: WebSocket;
  }> = [];
  const methods = (index: number) =>
    wire[index].sent.mock.calls.map(([data]) => {
      const frame = JSON.parse(String(data)) as { method: string };
      return frame.method;
    });
  const machine = new MachineConnection({
    machineId: 'local',
    alias: 'host',
    token: prior.token,
    workerMachineId: 'worker',
    ptahVersion: 'test-version',
    requirements,
    port,
    createTransport: () => netConnect(port, '127.0.0.1'),
    createWebSocket: (url, options) => {
      const socket = new WebSocket(url, options);
      wire.push({
        sent: jest.spyOn(socket, 'send'),
        close: jest.spyOn(socket, 'close'),
        socket,
      });
      stages.push('open transport');
      return socket;
    },
    onState: ({ state }) => stages.push(state),
  });
  connection = machine;
  const { code } = pairing.open(60, []);
  let revalidate: Promise<void> | undefined;
  let issuedId: string | undefined;
  let revoked: boolean | undefined;
  try {
    await expect(
      machine.exchange(code, async (issued, revoke) => {
        stages.push('validate');
        issuedId = tokens.authenticate(issued.token)?.tokenId;
        expect(issued.workerMachineId).toBe('worker');
        expect(issued.grant.workspaceIds).toEqual([]);
        expect(methods(0)).toEqual(['hello', 'pair.exchange']);
        expect(wire[0].socket.readyState).toBe(WebSocket.OPEN);

        // The scope mismatch rejects this grant. A concurrent requirements edit
        // invalidates the generation while compensation still owns the client.
        revalidate = machine.setRequirements({ ...requirements });
        await revoke();
        revoked = tokens.authenticate(issued.token) === null;
        expect(wire[0].close).not.toHaveBeenCalled();
        stages.push('revoked');
        throw new Error('Grant failed validation');
      }),
    ).rejects.toMatchObject({ code: 'PAIRING_REJECTED' });
    expect(issuedId).toBeDefined();
    expect(revoked).toBe(true);
    expect(wire[0].close).toHaveBeenCalledTimes(1);
    expect(methods(0)).toEqual([
      'hello',
      'pair.exchange',
      'auth',
      'token.revokeSelf',
    ]);
    expect(revalidate).toBeDefined();
    await revalidate;
    expect(methods(1)).toEqual(['hello', 'auth']);
    expect(tokens.authenticate(prior.token)?.grant).toEqual(grant);
    expect(stages).toEqual([
      'open transport',
      'validate',
      'offline',
      'revoked',
      'reconnecting',
      'open transport',
      'connected',
    ]);
    expect(await machine.call('workspaces.list', {})).toEqual([]);
  } finally {
    pairing.close();
  }
}, 15000);

it('restarts from the log start when the real Transcript answers a cursor past the head of the same epoch', async () => {
  directory = await mkdtemp(join(tmpdir(), 'ptah-machine-replay-'));
  const log = await SessionEventLog.open(workerPaths(directory), 's');
  const writer = new SessionLogWriter(log, new SessionFanOut(), {
    onAppendFailed: jest.fn(),
  });
  const transcript = new Transcript(
    { readForResume: async () => ({ events: [] }) },
    new NullSessionDriverLock(),
    {
      kind: 'worker',
      hostname: 'host',
      pid: 1,
      label: 'worker',
      acquiredAt: '',
      responding: true,
    },
  );
  await transcript.baseline('s', writer);
  const head = log.head;
  const attaches: Array<{ afterSeq: number; epoch?: string }> = [];
  const wires: Array<{
    onEvent(frame: EventFrame): void;
    onClose(code: number): void;
  }> = [];
  const forwarded: Array<{ seq: number; restart?: true }> = [];
  connection = new MachineConnection({
    onEvent: ({ seq, restart }) => forwarded.push({ seq, restart }),
    machineId: 'local',
    alias: 'host',
    token: 'secret',
    workerMachineId: 'worker',
    ptahVersion: '1',
    random: () => 0.5,
    setTimer: () => 0 as unknown as ReturnType<typeof setTimeout>,
    clearTimer: () => undefined,
    createClient: (callbacks) => {
      wires.push(callbacks);
      return {
        connect: async () => undefined,
        close: () => callbacks.onClose(1000),
        call: async (method: string, params: unknown) => {
          if (method === 'hello')
            return {
              protocol: 1,
              worker: {
                machineId: 'worker',
                displayName: 'host',
                ptahVersion: '1',
              },
            };
          if (method === 'auth')
            return {
              role: 'client',
              tokenId: 't',
              grant: { machineId: 'worker', workspaceIds: [] },
            };
          const attach = params as { afterSeq: number; epoch?: string };
          attaches.push(attach);
          return transcript.attach('s', log, writer, attach.afterSeq, true);
        },
      } as unknown as WorkerClient;
    },
  });
  await connection.connect();
  await connection.attach('s');
  // The controller applied events beyond the head the worker still has: the
  // worker kept its epoch but lost the tail of its log.
  wires[0].onEvent({
    v: 1,
    kind: 'evt',
    sessionId: 's',
    epoch: log.epoch,
    seq: head + 5,
    type: 'chat:chunk',
    ts: Date.now(),
    payload: {},
  } as EventFrame);
  wires[0].onClose(1006);
  await connection.retry();
  // The next reconnect resumes from the cursor that the restart set.
  wires[1].onClose(1006);
  await connection.retry();
  expect(attaches.map((attach) => attach.afterSeq)).toEqual([
    0,
    head + 5,
    0,
    0,
  ]);
  // No frame of the restarted log came before the second close, so the first
  // frame after it still tells the renderer to restart its view.
  const replayed = log.replay();
  forwarded.length = 0;
  for (const frame of replayed.slice(0, 1)) wires[2].onEvent(frame);
  expect(forwarded).toEqual([{ seq: 1, restart: true }]);
  await log.close();
}, 15000);
