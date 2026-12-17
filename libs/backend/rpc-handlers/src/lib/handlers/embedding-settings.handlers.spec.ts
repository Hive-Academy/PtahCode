import 'reflect-metadata';
import { mkdirSync, renameSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import { RpcUserError } from '@ptah-extension/vscode-core';
import {
  configureEmbeddingWorkspace,
  readEmbeddingSelection,
} from '@ptah-extension/memory-curator';
import {
  VectorIndexSchemaService,
  VectorIndexRegistry,
} from '@ptah-extension/persistence-sqlite';
import { EmbedderRpcHandlers } from './embedder-rpc.handlers';
import type { Logger } from '@ptah-extension/vscode-core';
import type { EmbedderSettingsResult } from '@ptah-extension/shared';
import { EmbeddingSettingsHandlers } from './embedding-settings.handlers';

const handlers = new Map<string, (params: unknown) => Promise<unknown>>();
const secrets = {
  hasProviderKey: jest.fn(async () => true),
  setProtectedProviderKey: jest.fn(
    async (_slot: string, _value: string) => true,
  ),
  deleteProviderKey: jest.fn(async (_slot: string) => undefined),
};
const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
} as unknown as Logger;
let root: string;
let dir: string;
let connection: SqliteConnectionService;
const refreshWorkspace = jest.fn();
const router = { enabled: true, failure: jest.fn() };
const config = {
  providerId: 'openai-compat',
  endpoint: 'https://one.example',
  model: 'm',
  dimension: 32,
} as const;
function call(method: string, params: unknown) {
  const handler = handlers.get('embedder:' + method);
  if (!handler) throw new Error('No handler');
  return handler(params);
}
const read = () => call('settings', {}) as Promise<EmbedderSettingsResult>;
beforeEach(async () => {
  jest.clearAllMocks();
  refreshWorkspace.mockClear();
  router.enabled = true;
  dir = mkdtempSync(join(tmpdir(), 'ptah-embedding-rpc-'));
  root = join(dir, 'a');
  mkdirSync(root);
  mkdirSync(join(dir, 'b'));
  connection = new SqliteConnectionService(join(dir, 'db'), logger);
  await connection.openAndMigrate();
  const settings = new EmbeddingSettingsHandlers(
    {
      getWorkspaceRoot: () => root,
      getWorkspaceFolders: () => [join(dir, 'a'), join(dir, 'b')],
    } as never,
    connection,
    router as never,
    { refreshWorkspace },
    secrets,
  );
  settings.register({
    registerMethod: (
      name: string,
      handler: (input: unknown) => Promise<unknown>,
    ) => handlers.set(name, handler),
  } as never);
});
afterEach(() => {
  connection.close();
  rmSync(dir, { recursive: true, force: true });
});
it('rejects forged roots, malformed URLs and stale workspace mutations', async () => {
  const { workspaceRevision } = await read();
  const payload = {
    workspaceRevision,
    config,
    allowHosted: true,
    expectedRevision: 0,
  };
  await expect(call('configure', { ...payload, root: '/b' })).rejects.toThrow();
  await expect(
    call('configure', {
      ...payload,
      config: { ...config, endpoint: 'http://private' },
    }),
  ).rejects.toThrow();
  root = join(dir, 'b');
  await expect(call('configure', payload)).rejects.toThrow();
  expect((await read()).config.providerId).toBe('local');
});
it('keeps hosted selection local until consent and fences stale saves', async () => {
  const { workspaceRevision } = await read();
  const payload = {
    workspaceRevision,
    config,
    allowHosted: false,
    expectedRevision: 0,
  };
  expect(await call('configure', payload)).toMatchObject({
    effectiveProvider: 'local',
    reasonCode: 'consent-required',
    optedIn: false,
  });
  expect(
    await call('configure', { ...payload, allowHosted: true }),
  ).toMatchObject({ reasonCode: 'revision-conflict', revision: 1 });
  expect(
    await call('configure', {
      ...payload,
      expectedRevision: 1,
      allowHosted: true,
    }),
  ).toMatchObject({ revision: 2, optedIn: true });
});
it('only returns presence and never reflects storage exceptions or key values', async () => {
  const { workspaceRevision } = await read();
  const payload = {
    workspaceRevision,
    providerId: config.providerId,
    endpoint: config.endpoint,
    action: 'set',
    value: 'test-secret',
  };
  expect(await call('key', payload)).toEqual({ hasKey: true });
  expect(secrets.setProtectedProviderKey).toHaveBeenCalledWith(
    expect.stringMatching(/^embedding\.openai-compat\.[a-f0-9]{64}$/),
    'test-secret',
  );
  secrets.setProtectedProviderKey.mockRejectedValueOnce(
    new Error('test-secret'),
  );
  await expect(call('key', payload)).rejects.toThrow(
    /^Unlock your operating system keychain before saving an embedding key\.$/,
  );
  router.enabled = false;
  await expect(call('key', payload)).rejects.toThrow();
  expect(JSON.stringify(await read())).not.toContain('test-secret');
  root = join(dir, 'b');
  router.enabled = true;
  await expect(call('key', payload)).rejects.toThrow();
  expect(secrets.setProtectedProviderKey).toHaveBeenCalledTimes(2);
});

it.each(['set', 'delete'] as const)(
  'acknowledges a committed %s after switching workspaces',
  async (action) => {
    const { workspaceRevision } = await read();
    const switchRoot = () => {
      root = join(dir, 'b');
    };
    if (action === 'set')
      secrets.setProtectedProviderKey.mockImplementationOnce(async () => {
        switchRoot();
        return true;
      });
    else
      secrets.deleteProviderKey.mockImplementationOnce(async () => {
        switchRoot();
        return undefined;
      });
    await expect(
      call('key', {
        workspaceRevision,
        providerId: config.providerId,
        endpoint: config.endpoint,
        action,
        ...(action === 'set' ? { value: 'fixture' } : {}),
      }),
    ).resolves.toEqual({ hasKey: action === 'set' });
    expect(secrets.hasProviderKey).not.toHaveBeenCalled();
  },
);
it('rejects stale workspace tokens after directory replacement as user errors', async () => {
  const { workspaceRevision } = await read();
  renameSync(root, root + '-old');
  mkdirSync(root);
  await expect(
    call('configure', {
      workspaceRevision,
      config,
      expectedRevision: 0,
      allowHosted: true,
    }),
  ).rejects.toBeInstanceOf(RpcUserError);
  expect((await read()).revision).toBe(0);
});
it('rejects unprotected writes and refreshes all users of the same slot on set and delete', async () => {
  const { workspaceRevision } = await read();
  const other = join(dir, 'b');
  for (const target of [root, other])
    configureEmbeddingWorkspace(connection.db, target, 0, config, true);
  const payload = {
    workspaceRevision,
    providerId: config.providerId,
    endpoint: config.endpoint,
  };
  secrets.setProtectedProviderKey.mockResolvedValueOnce(false);
  await expect(
    call('key', { ...payload, action: 'set', value: 'secret' }),
  ).rejects.toThrow('keychain');
  expect(refreshWorkspace).not.toHaveBeenCalled();
  await call('key', { ...payload, action: 'set', value: 'secret' });
  await call('key', { ...payload, action: 'delete' });
  expect(refreshWorkspace.mock.calls).toEqual([
    [root],
    [other],
    [root],
    [other],
  ]);
});
it('reports a live dirty memory route before code is ready and maps pause reasons', async () => {
  const db = connection.db;
  configureEmbeddingWorkspace(db, root, 0, config, true);
  const auth = readEmbeddingSelection(db, root).authorization;
  if (!auth) throw new Error();
  const schema = new VectorIndexSchemaService(db);
  schema.ensure(auth.space, 'memory');
  const route = schema.lookup(auth.space, 'memory', 1);
  const registry = new VectorIndexRegistry(db);
  const lease = route && registry.claim(route, 'test', 30000, root);
  if (!lease) throw new Error();
  registry.publish(
    lease,
    { stage: 'dirty', cursor: null, total: 0, completed: 0 },
    () => true,
  );
  expect((await read()).effectiveProvider).toBe(config.providerId);
  for (const [reason, code] of [
    ['rate-limited', 'busy'],
    ['missing-key', 'failed'],
    ['timeout', 'offline'],
  ]) {
    router.failure.mockReturnValueOnce({ reason, until: Infinity });
    expect((await read()).reembed?.reasonCode).toBe(code);
  }
});
it('separates local recovery from scheduling the displayed workspace job', async () => {
  configureEmbeddingWorkspace(connection.db, root, 0, config, true);
  const rpc = {
    registerMethod: (
      name: string,
      handler: (input: unknown) => Promise<unknown>,
    ) => handlers.set(name, handler),
  };
  const retry = jest.fn();
  new EmbedderRpcHandlers(
    logger,
    rpc as never,
    { retry, getStatus: () => ({ ready: false, downloading: false }) } as never,
    {
      getWorkspaceRoot: () => root + '/',
      getWorkspaceFolders: () => [root],
    } as never,
    connection,
    router as never,
    { refreshWorkspace } as never,
    secrets as never,
  ).register();
  retry.mockRejectedValueOnce(new Error('offline'));
  expect(await call('retry', {})).toMatchObject({ ok: false });
  expect(refreshWorkspace).not.toHaveBeenCalled();
  const snapshot = await read();
  const request = {
    workspaceRevision: snapshot.workspaceRevision,
    jobId: snapshot.reembed?.jobId,
  };
  expect(await call('retry', { ...request, jobId: 'old' })).not.toHaveProperty(
    'queuedJobId',
  );
  expect(refreshWorkspace).not.toHaveBeenCalled();
  refreshWorkspace.mockReturnValueOnce(false).mockReturnValueOnce(true);
  expect(await call('retry', request)).not.toHaveProperty('queuedJobId');
  expect(await call('retry', request)).toMatchObject({
    ok: false,
    queuedJobId: request.jobId,
  });
  expect(refreshWorkspace).toHaveBeenCalledWith(root);
  root = join(dir, 'b');
  configureEmbeddingWorkspace(connection.db, root, 0, config, true);
  expect(await call('retry', request)).not.toHaveProperty('queuedJobId');
  expect(refreshWorkspace).toHaveBeenCalledTimes(2);
  expect(retry).toHaveBeenCalledTimes(1);
});
it('allows only local settings reads without a usable directory identity', async () => {
  const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
  const stat = fs.statSync(root, { bigint: true });
  const spy = jest
    .spyOn(fs, 'statSync')
    .mockReturnValue(Object.assign(stat, { ino: 0n }));
  try {
    const snapshot = await read();
    expect(snapshot).toMatchObject({
      effectiveProvider: 'local',
      optedIn: false,
      revision: 0,
    });
    await expect(
      call('configure', {
        workspaceRevision: snapshot.workspaceRevision,
        expectedRevision: 0,
        config,
        allowHosted: true,
      }),
    ).rejects.toBeInstanceOf(RpcUserError);
    expect(refreshWorkspace).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
