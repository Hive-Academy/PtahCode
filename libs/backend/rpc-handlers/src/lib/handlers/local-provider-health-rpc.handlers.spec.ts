jest.mock('../../../../workspace-intelligence/src/ast/wasm-bundle-dir', () => ({
  BUNDLE_DIR: '',
  resolveWasmPath: (filename: string) => filename,
}));

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { createServer, type RequestListener } from 'node:http';
import type {
  ConfigManager,
  IAuthSecretsService,
  Logger,
  RpcHandler,
} from '@ptah-extension/vscode-core';
import { ALLOWED_METHOD_PREFIXES } from '@ptah-extension/vscode-core';
import { UNSLOTH_PROVIDER_ENTRY } from '@ptah-extension/shared';
import { runWithRpcSource, type RpcSource } from '../remote-access';
import { LocalProviderHealthRpcHandlers } from './local-provider-health-rpc.handlers';

type Method = (params: unknown) => Promise<unknown>;

async function serve(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('Missing test port');
  return {
    origin: 'http://127.0.0.1:' + addr.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function setup(baseUrl: unknown, key: string | undefined) {
  const methods = new Map<string, Method>();
  const logger = { debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const config = { get: jest.fn(() => baseUrl) };
  const secrets = { getProviderKey: jest.fn(async () => key) };
  new LocalProviderHealthRpcHandlers(
    logger as unknown as Logger,
    {
      registerMethod: (name: string, fn: Method) => methods.set(name, fn),
    } as unknown as RpcHandler,
    config as unknown as ConfigManager,
    secrets as unknown as IAuthSecretsService,
  ).register();
  const call = (params: unknown, source: RpcSource = { kind: 'desktop' }) =>
    runWithRpcSource(source, async () => {
      const method = methods.get('provider:localHealth');
      if (!method) throw new Error('provider:localHealth is not registered');
      return method(params);
    });
  return { methods, logger, config, secrets, call };
}

const UNSLOTH = { providerId: UNSLOTH_PROVIDER_ENTRY.id };

describe('LocalProviderHealthRpcHandlers', () => {
  it('registers provider:localHealth under an allowed prefix', () => {
    const { methods } = setup(undefined, undefined);
    expect([...methods.keys()]).toEqual([
      ...LocalProviderHealthRpcHandlers.METHODS,
    ]);
    expect(ALLOWED_METHOD_PREFIXES).toContain('provider:');
  });

  it('answers a paired device with no key, user info, path or query', async () => {
    const secret = randomUUID();
    const { call } = setup(
      `http://user:${secret}@192.168.1.20:8888/v1?token=${secret}`,
      secret,
    );
    const result = await call(UNSLOTH, {
      kind: 'remote',
      deviceId: 'd',
      clientId: 'c',
    });
    expect(result).toMatchObject({
      state: 'unavailable',
      notLocal: true,
      address: 'http://192.168.1.20:8888',
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('refuses invalid params before any read', async () => {
    const { call, secrets, config } = setup(undefined, 'k');
    for (const params of [
      {},
      { providerId: 'anthropic' },
      { providerId: UNSLOTH_PROVIDER_ENTRY.id, baseUrl: 'http://evil' },
    ]) {
      await expect(call(params)).rejects.toMatchObject({
        errorCode: 'INVALID_PARAMS',
      });
    }
    expect(secrets.getProviderKey).not.toHaveBeenCalled();
    expect(config.get).not.toHaveBeenCalled();
  });

  it('checks the saved address with the saved key and never returns the key', async () => {
    const secret = randomUUID();
    const server = await serve((req, res) => {
      if (req.headers.authorization !== 'Bearer ' + secret) {
        res.writeHead(401).end();
        return;
      }
      res.end(
        JSON.stringify({
          data: [
            { id: 'qwen', loaded: true, context_length: 32768 },
            { id: 'gemma', loaded: false },
          ],
        }),
      );
    });
    try {
      const { call, config, secrets, logger } = setup(
        server.origin + '/v1/',
        secret,
      );
      const result = await call(UNSLOTH);
      expect(config.get).toHaveBeenCalledWith(
        `provider.${UNSLOTH_PROVIDER_ENTRY.id}.baseUrl`,
      );
      expect(secrets.getProviderKey).toHaveBeenCalledWith(
        UNSLOTH_PROVIDER_ENTRY.id,
      );
      expect(result).toEqual({
        providerId: UNSLOTH_PROVIDER_ENTRY.id,
        state: 'ready',
        address: server.origin,
        models: [
          { id: 'qwen', contextWindow: 32768, loaded: true },
          { id: 'gemma', loaded: false },
        ],
        checkedAt: expect.any(String),
      });
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(logger.debug).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  it('reports a missing key when the server answers but no key is saved', async () => {
    const server = await serve((_, res) => {
      res.end(JSON.stringify({ data: [{ id: 'qwen', loaded: true }] }));
    });
    try {
      const { call, logger } = setup(server.origin, undefined);
      await expect(call(UNSLOTH)).resolves.toMatchObject({
        state: 'missing-key',
      });
      expect(logger.debug).toHaveBeenCalledWith(
        '[LOCAL_HEALTH] provider not ready',
        {
          providerId: UNSLOTH_PROVIDER_ENTRY.id,
          state: 'missing-key',
          notLocal: false,
        },
      );
    } finally {
      await server.close();
    }
  });

  it('uses the default address when none is saved and never leaves this computer', async () => {
    const { call } = setup('   ', 'k');
    const origin = UNSLOTH_PROVIDER_ENTRY.baseUrl;
    const result = (await call(UNSLOTH)) as { address: string };
    expect(result.address).toBe(origin);

    const remote = setup('http://192.168.1.20:8888', 'k');
    await expect(remote.call(UNSLOTH)).resolves.toMatchObject({
      state: 'unavailable',
      notLocal: true,
      address: 'http://192.168.1.20:8888',
    });
    expect(remote.secrets.getProviderKey).not.toHaveBeenCalled();
  });
});
