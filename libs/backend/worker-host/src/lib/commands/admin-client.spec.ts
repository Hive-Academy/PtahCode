import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import type { WorkerPaths } from '@ptah-extension/worker-runtime';
import {
  Admin2UnavailableError,
  adminCall,
  operatorCall,
} from './admin-client';
import { WorkerNotRunningError, runningEndpoint } from './status';

// adminCall loads the runtime barrel, which loads the engine graph: warm it
// outside the case timeouts, platform-core first.
beforeAll(async () => {
  await import('@ptah-extension/platform-core');
  await import('@ptah-extension/worker-runtime');
  await import('@ptah-extension/worker-protocol');
}, 180_000);

const CASE_TIMEOUT = 60_000;
const CHALLENGE = 'c'.repeat(43);
const KEY = Buffer.alloc(32, 7);

let home: string;
let paths: WorkerPaths;
let squatter: WebSocketServer | undefined;
let localServer: Server | undefined;
let localSockets: WebSocketServer | undefined;
let cleanupTasks: (() => Promise<void>)[] = [];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'ptah-worker-admin-client-'));
  const { workerPaths } = await import('@ptah-extension/worker-runtime');
  paths = workerPaths(home);
  await mkdir(paths.directory, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(paths.directory, 0o700);
  await writeFile(paths.adminKey, KEY, { mode: 0o600 });
  cleanupTasks = [];
});

afterEach(async () => {
  for (const task of cleanupTasks.splice(0))
    await task().catch(() => undefined);
  await new Promise<void>((resolve) =>
    squatter ? squatter.close(() => resolve()) : resolve(),
  );
  squatter = undefined;
  if (localSockets) {
    for (const client of localSockets.clients) client.terminate();
    await new Promise<void>((resolve) => localSockets?.close(() => resolve()));
    localSockets = undefined;
  }
  if (localServer) {
    const server = localServer;
    localServer = undefined;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  await rm(home, { recursive: true, force: true });
});

/** A listener on the endpoint port that answers `hello` as another machine. */
async function listen(machineId: string): Promise<{
  port: number;
  methods: string[];
  frames: string[];
}> {
  const methods: string[] = [];
  const frames: string[] = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  squatter = server;
  await new Promise<void>((resolve) => server.once('listening', resolve));
  server.on('connection', (socket) =>
    socket.on('message', (data) => {
      frames.push(data.toString());
      const frame = JSON.parse(data.toString()) as {
        id: string;
        method: string;
      };
      methods.push(frame.method);
      socket.send(
        JSON.stringify({
          v: 1,
          kind: 'res',
          id: frame.id,
          ok: true,
          result:
            frame.method === 'hello'
              ? {
                  protocol: 1,
                  worker: { machineId, displayName: 'x', ptahVersion: '1' },
                  adminChallenge: CHALLENGE,
                }
              : frame.method === 'admin.grants.list'
                ? []
                : { role: 'admin' },
        }),
      );
    }),
  );
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  return { port: address.port, methods, frames };
}

/** A local IPC WebSocket listener simulating an impostor or custom Admin2 server. */
async function listenLocal(
  socketPath: string,
  options: {
    machineId: string;
    protocol?: number;
    mode?: number;
  },
): Promise<{ methods: string[]; frames: string[] }> {
  const methods: string[] = [];
  const frames: string[] = [];
  const server = createServer((_, res) => {
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true });
  localServer = server;
  localSockets = wss;
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/rpc') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.on('message', (data) => {
        frames.push(data.toString());
        const frame = JSON.parse(data.toString()) as {
          id: string;
          method: string;
        };
        methods.push(frame.method);
        if (frame.method === 'hello') {
          ws.send(
            JSON.stringify({
              v: 1,
              kind: 'res',
              id: frame.id,
              ok: true,
              result: {
                protocol: options.protocol ?? 2,
                worker: {
                  machineId: options.machineId,
                  displayName: 'x',
                  ptahVersion: '1',
                },
                adminChallenge: CHALLENGE,
              },
            }),
          );
          return;
        }
        if (frame.method === 'auth') {
          ws.send(
            JSON.stringify({
              v: 1,
              kind: 'res',
              id: frame.id,
              ok: true,
              result: { role: 'admin' },
            }),
          );
          return;
        }
        ws.send(
          JSON.stringify({
            v: 1,
            kind: 'res',
            id: frame.id,
            ok: true,
            result: {
              epoch: 'epoch-1',
              revision: 0,
              items: [],
              next: null,
            },
            meta: { now: Date.now() },
          }),
        );
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(
      { path: socketPath, readableAll: false, writableAll: false },
      () => {
        server.off('error', reject);
        resolve();
      },
    );
  });
  if (process.platform !== 'win32')
    await chmod(socketPath, options.mode ?? 0o600);
  return { methods, frames };
}

async function writeEndpoint(record: unknown): Promise<void> {
  await writeFile(paths.endpoint, JSON.stringify(record), { mode: 0o600 });
}

function validAdminPath(hex = 'a'.repeat(24)): string {
  return join(paths.directory, `admin-${hex}`);
}

it(
  'does not send the admin key to a listener that answers as another machine',
  async () => {
    const { workerMachineId } = await import('@ptah-extension/worker-runtime');
    const { port, methods } = await listen('machine_someone_else');
    await writeEndpoint({
      host: '127.0.0.1',
      port,
      pid: process.pid,
      machineId: workerMachineId(),
    });
    await expect(adminCall(paths, 'admin.status', {})).rejects.toThrow(
      'not this worker; no admin proof was sent',
    );
    expect(methods).toEqual(['hello']);
  },
  CASE_TIMEOUT,
);

it(
  'treats an endpoint whose owner process is dead as a stopped service',
  async () => {
    const { workerMachineId } = await import('@ptah-extension/worker-runtime');
    const { port, methods } = await listen(workerMachineId());
    const child = spawnSync(process.execPath, ['-e', '']);
    await writeEndpoint({
      host: '127.0.0.1',
      port,
      pid: child.pid,
      machineId: workerMachineId(),
    });
    await expect(adminCall(paths, 'admin.status', {})).rejects.toBeInstanceOf(
      WorkerNotRunningError,
    );
    expect(methods).toEqual([]);
  },
  CASE_TIMEOUT,
);

it(
  'refuses an endpoint record that does not name its owner',
  async () => {
    const { port, methods } = await listen('machine_x');
    await writeEndpoint({ host: '127.0.0.1', port });
    await expect(adminCall(paths, 'admin.status', {})).rejects.toThrow(
      'does not name its owner',
    );
    expect(methods).toEqual([]);
  },
  CASE_TIMEOUT,
);

it(
  'sends a listener with the right machine ID and a live PID only an HMAC, never the key',
  async () => {
    const { adminProof, workerMachineId } =
      await import('@ptah-extension/worker-runtime');
    const { port, methods, frames } = await listen(workerMachineId());
    await writeEndpoint({
      host: '127.0.0.1',
      port,
      pid: process.pid,
      machineId: workerMachineId(),
    });
    // The impostor answers auth and the call, but cannot form a valid result.
    await expect(adminCall(paths, 'admin.status', {})).rejects.toThrow(
      'Invalid worker response',
    );
    expect(methods).toEqual(['hello', 'auth', 'admin.status']);
    const auth = JSON.parse(frames[1] ?? '{}') as { params?: unknown };
    expect(auth.params).toEqual({ adminProof: adminProof(KEY, CHALLENGE) });
    for (const frame of frames) {
      expect(frame).not.toContain(KEY.toString('base64url'));
      expect(frame).not.toContain(KEY.toString('hex'));
      expect(frame).not.toContain(KEY.toString('base64'));
    }
  },
  CASE_TIMEOUT,
);

it(
  'accepts old endpoint records without admin and refuses Admin2 without TCP fallback',
  async () => {
    const { workerMachineId } = await import('@ptah-extension/worker-runtime');
    const machineId = workerMachineId();
    const { port, methods } = await listen(machineId);
    await writeEndpoint({
      host: '127.0.0.1',
      port,
      pid: process.pid,
      machineId,
    });
    const endpoint = await runningEndpoint(paths);
    expect(endpoint).toEqual({
      host: '127.0.0.1',
      port,
      pid: process.pid,
      machineId,
    });
    expect(endpoint.admin).toBeUndefined();
    await expect(
      operatorCall(paths, 'admin.work.list', {}),
    ).rejects.toBeInstanceOf(Admin2UnavailableError);
    expect(methods).toEqual([]);
  },
  CASE_TIMEOUT,
);

it(
  'validates and preserves a real local admin address and authenticates with HMAC proof',
  async () => {
    const { adminProof, workerMachineId } =
      await import('@ptah-extension/worker-runtime');
    const machineId = workerMachineId();
    const { port } = await listen(machineId);
    const adminPath = validAdminPath();
    const { methods, frames } = await listenLocal(adminPath, { machineId });
    await writeEndpoint({
      host: '127.0.0.1',
      port,
      pid: process.pid,
      machineId,
      admin: { transport: 'local', path: adminPath },
    });
    const endpoint = await runningEndpoint(paths);
    expect(endpoint.admin).toEqual({ transport: 'local', path: adminPath });
    const page = await operatorCall(paths, 'admin.work.list', {});
    expect(page).toEqual({
      epoch: 'epoch-1',
      revision: 0,
      items: [],
      next: null,
    });
    expect(methods).toEqual(['hello', 'auth', 'admin.work.list']);
    const auth = JSON.parse(frames[1] ?? '{}') as { params?: unknown };
    expect(auth.params).toEqual({ adminProof: adminProof(KEY, CHALLENGE) });
    for (const frame of frames) {
      expect(frame).not.toContain(KEY.toString('base64url'));
      expect(frame).not.toContain(KEY.toString('hex'));
      expect(frame).not.toContain(KEY.toString('base64'));
    }
  },
  CASE_TIMEOUT,
);

it(
  'refuses forged admin addresses in endpoint.json without sending any proof',
  async () => {
    const { workerMachineId } = await import('@ptah-extension/worker-runtime');
    const machineId = workerMachineId();
    const { port } = await listen(machineId);
    const outsideSocket = join(home, 'outside.sock');
    const { methods: outsideMethods } = await listenLocal(outsideSocket, {
      machineId,
    });

    const forgedRecords = [
      { transport: 'tcp', path: validAdminPath() },
      { transport: 'local', path: outsideSocket },
      {
        transport: 'local',
        path: join(paths.directory, '..', 'admin-' + 'a'.repeat(24)),
      },
      { transport: 'local', path: join(paths.directory, 'admin-nothex') },
      { transport: 'local', path: validAdminPath(), extra: true },
    ];
    for (const admin of forgedRecords) {
      await writeEndpoint({
        host: '127.0.0.1',
        port,
        pid: process.pid,
        machineId,
        admin,
      });
      await expect(runningEndpoint(paths)).rejects.toThrow(
        'invalid admin address; no admin proof was sent',
      );
      await expect(operatorCall(paths, 'admin.work.list', {})).rejects.toThrow(
        'invalid admin address; no admin proof was sent',
      );
    }

    // Missing socket on disk must not break runningEndpoint / TCP adminCall,
    // while withOperator / operatorCall still refuses it without sending proof.
    await writeEndpoint({
      host: '127.0.0.1',
      port,
      pid: process.pid,
      machineId,
      admin: { transport: 'local', path: validAdminPath('b'.repeat(24)) },
    });
    if (process.platform !== 'win32') {
      await expect(runningEndpoint(paths)).resolves.toMatchObject({
        host: '127.0.0.1',
        port,
        admin: { transport: 'local', path: validAdminPath('b'.repeat(24)) },
      });
      await expect(adminCall(paths, 'admin.grants.list', {})).resolves.toEqual(
        [],
      );
      await expect(operatorCall(paths, 'admin.work.list', {})).rejects.toThrow(
        'admin socket is unavailable; no admin proof was sent',
      );
    }

    if (process.platform !== 'win32') {
      // A symlink inside the worker directory pointing outside is refused by operatorCall,
      // while runningEndpoint / TCP adminCall keep working.
      const linkPath = validAdminPath('c'.repeat(24));
      await symlink(outsideSocket, linkPath);
      await writeEndpoint({
        host: '127.0.0.1',
        port,
        pid: process.pid,
        machineId,
        admin: { transport: 'local', path: linkPath },
      });
      await expect(runningEndpoint(paths)).resolves.toMatchObject({
        host: '127.0.0.1',
        port,
      });
      await expect(adminCall(paths, 'admin.grants.list', {})).resolves.toEqual(
        [],
      );
      await expect(operatorCall(paths, 'admin.work.list', {})).rejects.toThrow(
        'invalid ownership or permissions; no admin proof was sent',
      );

      // A plain file masquerading as the admin socket is refused by operatorCall,
      // while runningEndpoint / TCP adminCall keep working.
      const filePath = validAdminPath('d'.repeat(24));
      await writeFile(filePath, 'not a socket', { mode: 0o600 });
      await writeEndpoint({
        host: '127.0.0.1',
        port,
        pid: process.pid,
        machineId,
        admin: { transport: 'local', path: filePath },
      });
      await expect(runningEndpoint(paths)).resolves.toMatchObject({
        host: '127.0.0.1',
        port,
      });
      await expect(adminCall(paths, 'admin.grants.list', {})).resolves.toEqual(
        [],
      );
      await expect(operatorCall(paths, 'admin.work.list', {})).rejects.toThrow(
        'invalid ownership or permissions; no admin proof was sent',
      );
    }

    expect(outsideMethods).toEqual([]);
  },
  CASE_TIMEOUT,
);

it(
  'refuses an overly permissive admin socket and an impostor admin listener without sending proof',
  async () => {
    const { workerMachineId } = await import('@ptah-extension/worker-runtime');
    const machineId = workerMachineId();
    const { port } = await listen(machineId);

    if (process.platform !== 'win32') {
      const loosePath = validAdminPath('e'.repeat(24));
      const { methods: looseMethods } = await listenLocal(loosePath, {
        machineId,
        mode: 0o644,
      });
      await writeEndpoint({
        host: '127.0.0.1',
        port,
        pid: process.pid,
        machineId,
        admin: { transport: 'local', path: loosePath },
      });
      await expect(runningEndpoint(paths)).resolves.toMatchObject({
        host: '127.0.0.1',
        port,
      });
      await expect(adminCall(paths, 'admin.grants.list', {})).resolves.toEqual(
        [],
      );
      await expect(operatorCall(paths, 'admin.work.list', {})).rejects.toThrow(
        'invalid ownership or permissions; no admin proof was sent',
      );
      expect(looseMethods).toEqual([]);
      // Tighten permissions to test impostor identity refusal next.
      await chmod(loosePath, 0o600);
      await new Promise<void>((resolve) => {
        localServer?.close(() => resolve());
        localServer?.closeAllConnections();
      });
      localServer = undefined;
      localSockets = undefined;
    }

    // Wrong machineId in endpoint.json never even sends hello.
    const impostorPath = validAdminPath('f'.repeat(24));
    const { methods: wrongEndpointMethods } = await listenLocal(impostorPath, {
      machineId: 'machine_impostor',
    });
    await writeEndpoint({
      host: '127.0.0.1',
      port,
      pid: process.pid,
      machineId: 'machine_other',
      admin: { transport: 'local', path: impostorPath },
    });
    await expect(operatorCall(paths, 'admin.work.list', {})).rejects.toThrow(
      'not this worker; no admin proof was sent',
    );
    expect(wrongEndpointMethods).toEqual([]);

    // Right machineId in endpoint.json, wrong machineId in hello -> only hello sent, no auth.
    await writeEndpoint({
      host: '127.0.0.1',
      port,
      pid: process.pid,
      machineId,
      admin: { transport: 'local', path: impostorPath },
    });
    await expect(operatorCall(paths, 'admin.work.list', {})).rejects.toThrow(
      'not this worker; no admin proof was sent',
    );
    expect(wrongEndpointMethods).toEqual(['hello']);
  },
  CASE_TIMEOUT,
);
