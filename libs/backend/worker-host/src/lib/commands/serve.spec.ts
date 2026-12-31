import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { WebSocket } from 'ws';
import type { RemoteEngineHost } from './engine-port';
import type { CliBootstrapResult } from '@ptah-extension/cli-engine';
import { bundleVersion, mainDatabaseState, serveCommand } from './serve';

const SQLITE_CONNECTION = Symbol.for('PtahSqliteConnection');

// Warm the engine module graph once, so the 60 s case timeouts measure the
// case and not the cold import (88.8 s on a CI shard). Same order as serve.ts:
// platform-core first.
beforeAll(async () => {
  await import('@ptah-extension/platform-core');
  await import('@ptah-extension/cli-agent-runtime');
  await import('@ptah-extension/cli-engine');
  await import('@ptah-extension/worker-runtime');
  await import('@ptah-extension/worker-protocol');
  await import('@ptah-extension/agent-sdk');
  await import('@ptah-extension/rpc-handlers');
}, 180_000);

it('reads the package version adjacent to the worker bundle', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ptah-worker-bundle-'));
  const previous = process.argv[1];
  try {
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({ version: '9.8.7' }),
    );
    process.argv[1] = join(directory, 'worker.js');
    await expect(bundleVersion()).resolves.toBe('9.8.7');
  } finally {
    process.argv[1] = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

it('reports the main database state without a path', () => {
  const container = (
    unavailable: { reason: string } | null,
    registered = true,
  ) => ({
    isRegistered: () => registered,
    resolve: <T>() => ({ unavailable }) as T,
  });
  expect(mainDatabaseState(container(null))).toEqual({
    open: true,
    detail: 'The main database is open.',
  });
  expect(mainDatabaseState(container({ reason: 'migration_failed' }))).toEqual({
    open: false,
    detail: 'The main database is unavailable (migration_failed).',
  });
  expect(mainDatabaseState(container(null, false)).open).toBe(false);
});

const checks = {
  nodeVersion: () => '22.0.0',
  sqliteMemory: async () => undefined,
  ptahVersion: async () => '1.2.3',
};

it('refuses auto approval, old Node, and SQLite failure before bootstrap', async () => {
  const bootstrap = jest.fn();
  const base = {
    port: 0,
    maxActiveTurns: 4,
    paths: {
      directory: '/tmp/unused',
      workspaces: '/tmp/unused/workspaces',
      tokens: '/tmp/unused/tokens',
      adminKey: '/tmp/unused/key',
      endpoint: '/tmp/unused/endpoint',
      events: '/tmp/unused/events',
    },
    argv: [],
    bootstrap,
  };
  await expect(
    serveCommand({ ...base, argv: ['--auto-approve'], checks }),
  ).rejects.toThrow('manual approval');
  await expect(
    serveCommand({ ...base, autoApprove: 'true', checks }),
  ).rejects.toThrow('manual approval');
  await expect(
    serveCommand({
      ...base,
      checks: { ...checks, nodeVersion: () => '21.9.0' },
    }),
  ).rejects.toThrow('Node 22');
  await expect(
    serveCommand({
      ...base,
      checks: {
        ...checks,
        sqliteMemory: async () => {
          throw new Error('native load');
        },
      },
    }),
  ).rejects.toThrow('better-sqlite3');
  expect(bootstrap).not.toHaveBeenCalled();
});

it.each(['SIGTERM', 'SIGINT'] as const)(
  'starts a loopback WebSocket with yolo autopilot and stops on %s',
  async (signal) => {
    const home = await mkdtemp(join(tmpdir(), 'ptah-worker-host-'));
    await import('@ptah-extension/platform-core');
    const { workerPaths } = await import('@ptah-extension/worker-runtime');
    const paths = workerPaths(home);
    const shutdown = new AbortController();
    const sdk = {
      initialize: jest.fn(async () => true),
      dispose: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      // Stand-ins for the driver lock and workspace lifecycle the session
      // composition resolves; this case drives no session.
      held: jest.fn(() => []),
      addFolder: jest.fn(),
    };
    // The main database: opened before the listener, closed after it stops.
    const order: string[] = [];
    const connection = {
      openAndMigrate: jest.fn(async () => {
        order.push('open');
      }),
      close: jest.fn(() => {
        order.push('close');
      }),
      vecLoadDiagnostic: { ok: true },
      unavailable: null,
    };
    const container = {
      clearInstances: jest.fn(),
      resolve: jest.fn((token: unknown) =>
        token === SQLITE_CONNECTION ? connection : sdk,
      ),
      isRegistered: jest.fn((token: unknown) => token === SQLITE_CONNECTION),
    };
    const call = jest
      .fn<Promise<unknown>, [string, unknown?]>()
      .mockResolvedValue({
        success: true,
        data: { enabled: true, permissionLevel: 'yolo' },
      });
    const bootstrap = jest.fn(
      (options: { pushAdapter?: unknown }) =>
        ({
          container,
          transport: { call },
          pushAdapter: options.pushAdapter,
          fireAndForget: { handlePermissionResponse: jest.fn() },
          logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
        }) as unknown as CliBootstrapResult,
    );
    let ready!: (endpoint: { host: string; port: number }) => void;
    const endpointReady = new Promise<{ host: string; port: number }>(
      (resolve) => {
        ready = resolve;
      },
    );
    const serving = serveCommand({
      port: 0,
      maxActiveTurns: 4,
      paths,
      argv: [],
      checks,
      bootstrap,
      readiness: async () => ({ ready: true, checks: [] }),
      shutdown: shutdown.signal,
      onReady: ready,
    });
    let socket: WebSocket | undefined;
    try {
      const endpoint = await Promise.race([
        endpointReady,
        serving.then(() => {
          throw new Error('Worker stopped before listening');
        }),
      ]);
      expect(call.mock.calls.map(([method]) => method)).not.toContain(
        'config:autopilot-get',
      );
      socket = new WebSocket(`ws://${endpoint.host}:${endpoint.port}/rpc`);
      await new Promise<void>((resolve, reject) => {
        socket?.once('open', resolve);
        socket?.once('error', reject);
      });
      expect(bootstrap).toHaveBeenCalledWith(
        expect.objectContaining({
          bootstrapMode: 'full',
          hostProfile: expect.objectContaining({ host: 'worker' }),
        }),
      );
      // The worker opens the main database before it listens: the session
      // account gate reads it, so a closed one refuses every fresh session.
      expect(order).toEqual(['open']);
      const response = new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          socket?.off('message', onMessage);
          socket?.off('close', onClose);
          socket?.off('error', onError);
        };
        const onMessage = () => {
          cleanup();
          resolve();
        };
        const onClose = () => {
          cleanup();
          reject(new Error('WebSocket closed before hello reply'));
        };
        const onError = (err: Error) => {
          cleanup();
          reject(err);
        };
        socket?.on('message', onMessage);
        socket?.once('close', onClose);
        socket?.once('error', onError);
      });
      socket.send(
        JSON.stringify({
          v: 1,
          kind: 'req',
          id: '1',
          method: 'hello',
          params: {
            protocol: { min: 1, max: 1 },
            client: { name: 'test', version: '1' },
          },
        }),
      );
      await response;
      process.emit(signal);
      await serving;
      expect(order).toEqual(['open', 'close']);
    } finally {
      shutdown.abort();
      socket?.terminate();
      await serving.catch(() => undefined);
    }
  },
  // The first case compiles the host graph inside the test; a cold run takes over 45 s.
  180_000,
);

it('wires WorkerService onError to stderr logger for quarantined logs and connection errors without leaking paths', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ptah-worker-host-onerror-'));
  await import('@ptah-extension/platform-core');
  const runtime = await import('@ptah-extension/worker-runtime');
  const paths = runtime.workerPaths(home);
  const v2Dir = join(dirname(paths.events), 'events-v2');
  await mkdir(v2Dir, { recursive: true });
  await writeFile(
    join(v2Dir, 'quarantined_s1.jsonl'),
    `${JSON.stringify({
      h: 2,
      epoch: 'orphan-v2',
      sessionId: 'quarantined_s1',
      createdAt: '2026-01-01T00:00:00.000Z',
      projection: 1,
      legacyEpoch: 'missing-v1',
    })}\n`,
  );

  const registry = new runtime.WorkspaceRegistry(paths);
  await registry.load();
  const projectDir = join(home, 'project');
  await mkdir(projectDir);
  const workspace = await registry.register(projectDir);
  const tokens = new runtime.TokenStore(paths);
  await tokens.load();
  const { token } = await tokens.issue('spec-client', {
    machineId: runtime.workerMachineId(),
    workspaceIds: [workspace.workspaceId],
  });

  const stderrLines: string[] = [];
  const stderrSpy = jest
    .spyOn(process.stderr, 'write')
    .mockImplementation((chunk: string | Uint8Array) => {
      stderrLines.push(typeof chunk === 'string' ? chunk : chunk.toString());
      return true;
    });

  const shutdown = new AbortController();
  const sdk = {
    initialize: jest.fn(async () => true),
    dispose: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    held: jest.fn(() => []),
    addFolder: jest.fn(),
  };
  const connection = {
    openAndMigrate: jest.fn(async () => undefined),
    close: jest.fn(),
    vecLoadDiagnostic: { ok: true },
    unavailable: null,
  };
  const container = {
    clearInstances: jest.fn(),
    resolve: jest.fn((tokenArg: unknown) =>
      tokenArg === SQLITE_CONNECTION ? connection : sdk,
    ),
    isRegistered: jest.fn(
      (tokenArg: unknown) => tokenArg === SQLITE_CONNECTION,
    ),
  };
  const bootstrap = jest.fn(
    (opts: { pushAdapter?: unknown }) =>
      ({
        container,
        transport: {
          call: jest.fn(async (method: string) => {
            if (method === 'session:list') {
              throw new Error(`${home}/secret-user-path`);
            }
            return { success: true, data: {} };
          }),
        },
        pushAdapter: opts.pushAdapter,
        fireAndForget: { handlePermissionResponse: jest.fn() },
        logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
      }) as unknown as CliBootstrapResult,
  );
  let ready!: (endpoint: { host: string; port: number }) => void;
  const endpointReady = new Promise<{ host: string; port: number }>(
    (resolve) => {
      ready = resolve;
    },
  );
  const serving = serveCommand({
    port: 0,
    maxActiveTurns: 4,
    paths,
    argv: [],
    checks,
    bootstrap,
    readiness: async () => ({ ready: true, checks: [] }),
    shutdown: shutdown.signal,
    onReady: ready,
  });
  let socket: WebSocket | undefined;
  try {
    const endpoint = await Promise.race([
      endpointReady,
      serving.then(() => {
        throw new Error('Worker stopped before listening');
      }),
    ]);

    expect(
      stderrLines.some(
        (line) =>
          line.includes('quarantined_s1') &&
          line.includes('TRANSCRIPT_UNAVAILABLE') &&
          !line.includes(home),
      ),
    ).toBe(true);

    socket = new WebSocket(`ws://${endpoint.host}:${endpoint.port}/rpc`);
    await new Promise<void>((resolve, reject) => {
      socket?.once('open', resolve);
      socket?.once('error', reject);
    });
    const sendAndWait = (id: string, method: string, params: unknown) =>
      new Promise<{ ok?: boolean; error?: { code: string } }>(
        (resolve, reject) => {
          const cleanup = () => {
            socket?.off('message', onMessage);
            socket?.off('close', onClose);
            socket?.off('error', onError);
          };
          const onMessage = (raw: Buffer | string) => {
            const parsed = JSON.parse(raw.toString()) as {
              id?: string;
              ok?: boolean;
              error?: { code: string };
            };
            if (parsed.id === id) {
              cleanup();
              resolve(parsed);
            }
          };
          const onClose = () => {
            cleanup();
            reject(new Error(`WebSocket closed waiting for ${method}`));
          };
          const onError = (err: Error) => {
            cleanup();
            reject(err);
          };
          socket?.on('message', onMessage);
          socket?.once('close', onClose);
          socket?.once('error', onError);
          socket?.send(
            JSON.stringify({ v: 1, kind: 'req', id, method, params }),
          );
        },
      );

    await sendAndWait('1', 'hello', {
      protocol: { min: 1, max: 1 },
      client: { name: 'test', version: '1' },
    });
    const authRes = await sendAndWait('2', 'auth', { token });
    expect(authRes.ok).toBe(true);

    const listRes = await sendAndWait('3', 'sessions.list', {
      workspaceId: workspace.workspaceId,
    });
    expect(listRes.ok).toBe(false);
    expect(
      stderrLines.some(
        (line) =>
          line.includes('worker service error: RemoteMethodError (INTERNAL)') &&
          !line.includes('secret-user-path') &&
          !line.includes(home),
      ),
    ).toBe(true);

    shutdown.abort();
    await serving;
  } finally {
    stderrSpy.mockRestore();
    shutdown.abort();
    socket?.terminate();
    await serving.catch(() => undefined);
    await rm(home, { recursive: true, force: true });
  }
}, 180_000);

function mockServeBootstrap() {
  const sdk = {
    initialize: jest.fn(async () => true),
    dispose: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    held: jest.fn(() => []),
    addFolder: jest.fn(),
  };
  const connection = {
    openAndMigrate: jest.fn(async () => undefined),
    close: jest.fn(),
    vecLoadDiagnostic: { ok: true },
    unavailable: null,
  };
  const container = {
    clearInstances: jest.fn(),
    resolve: jest.fn((tokenArg: unknown) =>
      tokenArg === SQLITE_CONNECTION ? connection : sdk,
    ),
    isRegistered: jest.fn(
      (tokenArg: unknown) => tokenArg === SQLITE_CONNECTION,
    ),
  };
  return jest.fn(
    (opts: { pushAdapter?: unknown }) =>
      ({
        container,
        transport: {
          call: jest.fn(async () => ({ success: true, data: {} })),
        },
        pushAdapter: opts.pushAdapter,
        fireAndForget: { handlePermissionResponse: jest.fn() },
        logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
      }) as unknown as CliBootstrapResult,
  );
}

it('blocks a second remoteEngine serve before opening the journal or calling engine.recover, releases on failure, and keeps the non-engine path unchanged', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ptah-worker-host-lock-'));
  await import('@ptah-extension/platform-core');
  const runtime = await import('@ptah-extension/worker-runtime');
  const paths = runtime.workerPaths(home);
  const shutdown1 = new AbortController();
  const shutdown5 = new AbortController();
  let serving1: Promise<void> | undefined;
  let serving5: Promise<void> | undefined;
  try {
    const makeEngine = (recover: jest.Mock) => ({
      port: {
        recover,
        prepare: jest.fn(),
      },
      catalog: jest.fn(async () => ({
        revision: 1,
        defaultModel: 'm',
        models: [],
      })),
      legacySettings: jest.fn(async () => ({
        mode: 'ask' as const,
        model: 'm',
        effort: 'medium' as const,
        catalogRevision: 1,
      })),
      denyOverflow: jest.fn(),
    });

    const recover1 = jest.fn(async () => 'ended' as const);
    let ready1!: (endpoint: { host: string; port: number }) => void;
    const endpointReady1 = new Promise<{ host: string; port: number }>(
      (resolve) => {
        ready1 = resolve;
      },
    );
    serving1 = serveCommand({
      port: 0,
      maxActiveTurns: 4,
      paths,
      argv: [],
      checks,
      bootstrap: mockServeBootstrap(),
      readiness: async () => ({ ready: true, checks: [] }),
      remoteEngine: makeEngine(recover1),
      shutdown: shutdown1.signal,
      onReady: ready1,
    });
    await Promise.race([
      endpointReady1,
      serving1.then(() => {
        throw new Error('Worker 1 stopped before listening');
      }),
    ]);

    const journalPath = runtime.workJournalPath(paths);
    const beforeBytes = await readFile(journalPath);

    const recover2 = jest.fn(async () => 'ended' as const);
    await expect(
      serveCommand({
        port: 0,
        maxActiveTurns: 4,
        paths,
        argv: [],
        checks,
        bootstrap: mockServeBootstrap(),
        readiness: async () => ({ ready: true, checks: [] }),
        remoteEngine: makeEngine(recover2),
      }),
    ).rejects.toBeInstanceOf(runtime.FileLockBusyError);
    expect(recover2).not.toHaveBeenCalled();
    expect(await readFile(journalPath)).toEqual(beforeBytes);

    shutdown1.abort();
    await serving1;
    serving1 = undefined;

    // A failed start after EngineAdmission.open must release the directory lock.
    const recover3 = jest.fn(async () => 'ended' as const);
    await expect(
      serveCommand({
        port: 0,
        maxActiveTurns: 4,
        paths,
        argv: [],
        checks,
        bootstrap: mockServeBootstrap(),
        readiness: async () => ({
          ready: false,
          checks: [
            {
              id: 'provider',
              label: 'Provider',
              status: 'fail',
              detail: 'down',
            },
          ],
        }),
        remoteEngine: makeEngine(recover3),
      }),
    ).rejects.toThrow('Worker is not ready');

    const shutdown4 = new AbortController();
    let ready4!: (endpoint: { host: string; port: number }) => void;
    const endpointReady4 = new Promise<{ host: string; port: number }>(
      (resolve) => {
        ready4 = resolve;
      },
    );
    const compose4 = jest.fn(async (host: RemoteEngineHost) => {
      expect(host.registry.list()).toEqual([]);
      expect(host.container.resolve).toEqual(expect.any(Function));
      return makeEngine(jest.fn(async () => 'ended' as const));
    });
    const serving4 = serveCommand({
      port: 0,
      maxActiveTurns: 4,
      paths,
      argv: [],
      checks,
      bootstrap: mockServeBootstrap(),
      readiness: async () => ({ ready: true, checks: [] }),
      // A composition is called once the worker's own services exist.
      remoteEngine: compose4,
      shutdown: shutdown4.signal,
      onReady: ready4,
    });
    try {
      await Promise.race([
        endpointReady4,
        serving4.then(() => {
          throw new Error('Worker 4 stopped before listening');
        }),
      ]);
      expect(compose4).toHaveBeenCalledTimes(1);
    } finally {
      shutdown4.abort();
      await serving4;
    }

    // Released path without remoteEngine still fails on port conflict, not FileLockBusyError.
    let ready5!: (endpoint: { host: string; port: number }) => void;
    const endpointReady5 = new Promise<{ host: string; port: number }>(
      (resolve) => {
        ready5 = resolve;
      },
    );
    serving5 = serveCommand({
      port: 0,
      maxActiveTurns: 4,
      paths,
      argv: [],
      checks,
      bootstrap: mockServeBootstrap(),
      readiness: async () => ({ ready: true, checks: [] }),
      shutdown: shutdown5.signal,
      onReady: ready5,
    });
    const endpoint5 = await Promise.race([
      endpointReady5,
      serving5.then(() => {
        throw new Error('Worker 5 stopped before listening');
      }),
    ]);
    await expect(
      serveCommand({
        port: endpoint5.port,
        maxActiveTurns: 4,
        paths,
        argv: [],
        checks,
        bootstrap: mockServeBootstrap(),
        readiness: async () => ({ ready: true, checks: [] }),
      }),
    ).rejects.toThrow(`Worker port ${endpoint5.port} is already in use`);
  } finally {
    shutdown1.abort();
    shutdown5.abort();
    await serving1?.catch(() => undefined);
    await serving5?.catch(() => undefined);
    await rm(home, { recursive: true, force: true });
  }
}, 180_000);

it('advertises only protocol range 1..1 and omits admin and journal when remoteEngine is absent', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ptah-worker-host-p1-'));
  await import('@ptah-extension/platform-core');
  const runtime = await import('@ptah-extension/worker-runtime');
  const paths = runtime.workerPaths(home);
  const shutdown = new AbortController();
  let ready!: (endpoint: { host: string; port: number }) => void;
  const endpointReady = new Promise<{ host: string; port: number }>(
    (resolve) => {
      ready = resolve;
    },
  );
  const serving = serveCommand({
    port: 0,
    maxActiveTurns: 4,
    paths,
    argv: [],
    checks,
    bootstrap: mockServeBootstrap(),
    readiness: async () => ({ ready: true, checks: [] }),
    shutdown: shutdown.signal,
    onReady: ready,
  });
  let socket1: WebSocket | undefined;
  let socket2: WebSocket | undefined;
  try {
    const endpoint = await Promise.race([
      endpointReady,
      serving.then(() => {
        throw new Error('Worker stopped before listening');
      }),
    ]);

    const endpointRecord = JSON.parse(
      await readFile(paths.endpoint, 'utf8'),
    ) as { admin?: unknown };
    expect(endpointRecord.admin).toBeUndefined();
    await expect(stat(runtime.workJournalPath(paths))).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const helloCall = async (
      min: number,
      max: number,
    ): Promise<{
      socket: WebSocket;
      reply: Record<string, unknown>;
      closeCode: Promise<number>;
    }> => {
      const ws = new WebSocket(`ws://${endpoint.host}:${endpoint.port}/rpc`);
      const closeCode = new Promise<number>((resolve) =>
        ws.once('close', resolve),
      );
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      const reply = await new Promise<Record<string, unknown>>(
        (resolve, reject) => {
          const cleanup = () => {
            ws.off('message', onMessage);
            ws.off('close', onClose);
            ws.off('error', onError);
          };
          const onMessage = (raw: Buffer | string) => {
            cleanup();
            resolve(JSON.parse(raw.toString()) as Record<string, unknown>);
          };
          const onClose = () => {
            cleanup();
            reject(new Error('WebSocket closed before hello reply'));
          };
          const onError = (err: Error) => {
            cleanup();
            reject(err);
          };
          ws.on('message', onMessage);
          ws.once('close', onClose);
          ws.once('error', onError);
          ws.send(
            JSON.stringify({
              v: 1,
              kind: 'req',
              id: 'hello-1',
              method: 'hello',
              params: {
                protocol: { min, max },
                client: { name: 'test', version: '1' },
              },
            }),
          );
        },
      );
      return { socket: ws, reply, closeCode };
    };

    const res1 = await helloCall(1, 2);
    socket1 = res1.socket;
    expect(res1.reply).toMatchObject({
      ok: true,
      result: { protocol: 1 },
    });

    const res2 = await helloCall(2, 2);
    socket2 = res2.socket;
    expect(res2.reply).toMatchObject({
      ok: false,
      error: {
        code: 'VERSION_MISMATCH',
        detail: { worker: { min: 1, max: 1 } },
      },
    });
    expect(await res2.closeCode).toBe(4409);
  } finally {
    shutdown.abort();
    socket1?.terminate();
    socket2?.terminate();
    await serving.catch(() => undefined);
    await rm(home, { recursive: true, force: true });
  }
}, 180_000);
