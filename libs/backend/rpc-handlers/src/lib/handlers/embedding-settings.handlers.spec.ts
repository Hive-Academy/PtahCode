import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import type { Logger } from '@ptah-extension/vscode-core';
import type { EmbedderSettingsResult } from '@ptah-extension/shared';
import { EmbeddingSettingsHandlers } from './embedding-settings.handlers';

const handlers = new Map<string, (params: unknown) => Promise<unknown>>();
const secrets = {
  hasProviderKey: jest.fn(async () => true),
  setProviderKey: jest.fn(async (_slot: string, _value: string) => undefined),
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
const router = { enabled: true, failure: () => undefined };
const config = {
  providerId: 'openai-compat',
  endpoint: 'https://one.example',
  model: 'm',
  dimension: 32,
};
function call(method: string, params: unknown) {
  const handler = handlers.get('embedder:' + method);
  if (!handler) throw new Error('No handler');
  return handler(params);
}
const read = () => call('settings', {}) as Promise<EmbedderSettingsResult>;
beforeEach(async () => {
  jest.clearAllMocks();
  root = '/a';
  router.enabled = true;
  dir = mkdtempSync(join(tmpdir(), 'ptah-embedding-rpc-'));
  connection = new SqliteConnectionService(join(dir, 'db'), logger);
  await connection.openAndMigrate();
  const settings = new EmbeddingSettingsHandlers(
    {
      getWorkspaceRoot: () => root,
      getWorkspaceFolders: () => ['/a', '/b'],
    } as never,
    connection,
    router as never,
    { refreshWorkspace: jest.fn() },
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
  root = '/b';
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
  expect(secrets.setProviderKey).toHaveBeenCalledWith(
    expect.stringMatching(/^embedding\.openai-compat\.[a-f0-9]{64}$/),
    'test-secret',
  );
  secrets.setProviderKey.mockRejectedValueOnce(new Error('test-secret'));
  await expect(call('key', payload)).rejects.toThrow(
    /^Embedding settings unavailable or outdated$/,
  );
  router.enabled = false;
  await expect(call('key', payload)).rejects.toThrow();
  expect(JSON.stringify(await read())).not.toContain('test-secret');
  root = '/b';
  router.enabled = true;
  await expect(call('key', payload)).rejects.toThrow();
  expect(secrets.setProviderKey).toHaveBeenCalledTimes(2);
});
