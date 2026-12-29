import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { IdSchema, WORKER_CLOSE_CODES } from '@ptah-extension/worker-protocol';
import { adminProof, createAdminKey } from './admin-key';
import { workerPaths } from './paths';
import { TokenStore } from './token-store';
import { PairingWindow } from './pairing-window';
import { WorkspaceRegistry } from './workspace-registry';
import { WorkRegistry } from './work-registry';
import { WorkerSessionIndex } from './worker-session-index';
import {
  createWorkerServer,
  createAdminListener,
  isAdminAddress,
} from './worker-server';

const hello = {
  protocol: { min: 1, max: 2 },
  client: { name: 'test', version: '2' },
};
function send(ws: WebSocket, method: string, params: unknown) {
  ws.send(JSON.stringify({ v: 1, kind: 'req', id: 'a', method, params }));
}
async function call(ws: WebSocket, method: string, params: unknown) {
  const reply = once(ws, 'message');
  send(ws, method, params);
  const [data] = await reply;
  return JSON.parse(String(data)) as {
    ok: boolean;
    result: { adminChallenge: string };
  };
}
it('reserves local proof-only list and exact Stop at 64 paired sockets, rejects 65 and isolates force', async () => {
  const home = await mkdtemp(join(tmpdir(), 'adm-'));
  const paths = workerPaths(home);
  const adminKey = await createAdminKey(paths);
  const tokens = new TokenStore(paths);
  const { token } = await tokens.issue('pc', {
    machineId: 'm',
    workspaceIds: ['w'],
  });
  const registry = await WorkRegistry.open(paths, {
    journal: { workerId: 'm' },
  });
  const workspaceId = IdSchema.parse('w');
  const command = {
    controllerId: IdSchema.parse('pc'),
    operationId: IdSchema.parse('op'),
  };
  const reserved = await registry.reserveWork({
    command,
    scope: { workspaceId },
    fingerprint: 'fp',
  });
  if (reserved.status !== 'reserved') throw new Error('reservation failed');
  const { workId, generation } = reserved.work;
  const stop = {
    workspaceId,
    workId,
    generation,
    controllerId: 'operator',
    operationId: 'stop',
  };
  const operator = jest.fn().mockResolvedValue({
    state: 'unknown',
    operationId: 'stop',
    work: { workspaceId, workId, generation },
  });
  const unused = jest.fn();
  const options = {
    paths,
    adminKey,
    identity: { machineId: 'm', displayName: 'worker', ptahVersion: '1' },
    pairing: new PairingWindow(new WorkspaceRegistry(paths), 'm'),
    tokens,
    handle: unused,
    port: 0,
    profile2: {
      registry,
      sessions: new WorkerSessionIndex(async () => []),
      handlers: {
        'session.start': unused,
        'session.continue': unused,
        'session.attach': unused,
        'session.detach': unused,
        'session.mode.set': unused,
        'models.list': unused,
        'work.stop': unused,
        'work.policy.set': unused,
        'permission.respond': unused,
        'question.respond': unused,
        'admin.work.stop': operator,
        'admin.grants.revoke': unused,
      },
    },
  };
  const remote = await createWorkerServer(options);
  const admin = await createAdminListener(options);
  const clients: WebSocket[] = [];
  async function open(local = false) {
    const ws = new WebSocket(
      local
        ? 'ws+unix://' + admin.address.path + ':/rpc'
        : 'ws://127.0.0.1:' + remote.port + '/rpc',
    );
    clients.push(ws);
    await once(ws, 'open');
    return ws;
  }
  try {
    expect(isAdminAddress(paths, admin.address)).toBe(true);
    if (process.platform !== 'win32')
      expect((await stat(admin.address.path)).mode & 0o777).toBe(0o600);
    const peers = await Promise.all(
      Array.from({ length: 64 }, async () => {
        const ws = await open();
        await call(ws, 'hello', hello);
        expect(await call(ws, 'auth', { token })).toMatchObject({ ok: true });
        return ws;
      }),
    );
    const extra = await open();
    expect((await once(extra, 'close'))[0]).toBe(WORKER_CLOSE_CODES.THROTTLED);
    expect(
      await call(peers[0], 'controller.bind', { controllerId: 'operator' }),
    ).toMatchObject({ ok: true });
    for (const method of [
      'admin.work.stop',
      'work.stop',
      'session.start',
      'operation.get',
    ]) {
      expect(
        await call(peers[0], method, { ...stop, force: true }),
      ).toMatchObject({ ok: false });
    }
    const denied = await open(true);
    await call(denied, 'hello', hello);
    send(denied, 'auth', { token });
    expect((await once(denied, 'close'))[0]).toBe(
      WORKER_CLOSE_CODES.NOT_AUTHENTICATED,
    );
    const ws = await open(true);
    const { result } = await call(ws, 'hello', hello);
    expect(
      await call(ws, 'auth', {
        adminProof: adminProof(adminKey, result.adminChallenge),
      }),
    ).toMatchObject({ ok: true });
    expect(await call(ws, 'work.stop', stop)).toMatchObject({ ok: false });
    expect(await call(ws, 'admin.work.list', {})).toMatchObject({
      ok: true,
      result: { items: [{ workId, generation }] },
    });
    expect(
      await call(ws, 'admin.work.stop', { ...stop, force: 1 }),
    ).toMatchObject({ ok: false });
    expect(operator).not.toHaveBeenCalled();
    for (const force of [undefined, false, true]) {
      expect(
        await call(ws, 'admin.work.stop', { ...stop, force }),
      ).toMatchObject({ ok: true });
      expect(operator.mock.calls.at(-1)?.[0]).toEqual({ ...stop, force });
    }
    expect(unused).not.toHaveBeenCalled();
  } finally {
    for (const ws of clients) ws.terminate();
    await admin.close();
    await remote.close();
    await registry.close();
    await rm(home, { recursive: true, force: true });
  }
}, 15000);
