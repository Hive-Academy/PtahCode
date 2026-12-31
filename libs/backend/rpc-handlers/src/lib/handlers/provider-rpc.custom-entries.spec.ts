/**
 * ProviderRpcHandlers — user-defined provider entries (TASK_2026_236, batch C2).
 *
 * Behavioural contracts locked in here:
 *
 *   - METHODS carries the five new `provider:*` names, so the manifest (which
 *     reads `ProviderRpcHandlers.METHODS`) partitions RPC_METHOD_NAMES exactly.
 *   - Every method validates its params with zod BEFORE touching the store.
 *   - SECURITY: `apiKey` goes to AuthSecretsService and NEVER into the entry
 *     that gets persisted to `provider.custom.entries`.
 *   - Removing an entry also deletes the stored secret — including when the
 *     entry was already gone, so a stale secret can never be re-adopted by a
 *     future entry that reuses the id.
 *   - `provider:testCustomEntry` returns exactly `{ ok, message, latencyMs? }`
 *     — the internal `failure` classification stays off the wire.
 *
 * Source-under-test:
 *   libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts
 */

// The cli-agent-runtime barrel (plan-limit discovery tokens) reaches the
// workspace-intelligence tree-sitter loader, whose `wasm-bundle-dir` reads
// `import.meta.url` (unparseable under CommonJS ts-jest). Nothing here parses.
jest.mock('../../../../workspace-intelligence/src/ast/wasm-bundle-dir', () => ({
  BUNDLE_DIR: '',
  resolveWasmPath: (filename: string) => filename,
}));
import 'reflect-metadata';

import type {
  ConfigManager,
  Logger,
  RpcHandler,
  SentryService,
} from '@ptah-extension/vscode-core';
import { runWithRpcSource } from '../remote-access';
import {
  createMockRpcHandler,
  createMockAuthSecretsService,
  type MockRpcHandler,
  type MockAuthSecretsService,
} from '@ptah-extension/vscode-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { clearCustomProviderEntries } from '@ptah-extension/shared';
import type { CustomProviderStore } from '@ptah-extension/settings-core';

import { ConnectionCheckRecorder } from '../utils/connection-check-recorder';
import { ProviderRpcHandlers } from './provider-rpc.handlers';

// ---------------------------------------------------------------------------
// Test doubles
// ---------------------------------------------------------------------------

const VALID_ENTRY = {
  id: 'my-gateway',
  name: 'My Gateway',
  baseUrl: 'https://gateway.example.com',
  lane: 'anthropic' as const,
  authEnvVar: 'ANTHROPIC_AUTH_TOKEN' as const,
  keyPrefix: '',
  helpUrl: '',
  createdAt: '2026-08-12T00:00:00.000Z',
};

interface FakeStore {
  load: jest.Mock;
  list: jest.Mock;
  get: jest.Mock;
  add: jest.Mock;
  update: jest.Mock;
  remove: jest.Mock;
}

interface Suite {
  rpc: MockRpcHandler;
  store: FakeStore;
  secrets: MockAuthSecretsService;
  logger: ReturnType<typeof createMockLogger>;
  recorder: ConnectionCheckRecorder;
  configManager: { get: jest.Mock; getWithDefault: jest.Mock; set: jest.Mock };
}

function buildSuite(activeProviderId = 'anthropic'): Suite {
  const logger = createMockLogger();
  const configManager = {
    get: jest.fn(),
    set: jest.fn(async () => undefined),
    getWithDefault: jest.fn((key: string, fallback: unknown) =>
      key === 'anthropicProviderId' ? activeProviderId : fallback,
    ),
  };
  const rpc = createMockRpcHandler();
  const secrets = createMockAuthSecretsService();

  const store: FakeStore = {
    load: jest.fn(() => ({ entries: [VALID_ENTRY], dropped: [] })),
    list: jest.fn(() => [VALID_ENTRY]),
    get: jest.fn((id: string) =>
      id === VALID_ENTRY.id ? VALID_ENTRY : undefined,
    ),
    add: jest.fn(async (input: Record<string, unknown>) => ({
      ...VALID_ENTRY,
      ...input,
    })),
    update: jest.fn(async (id: string, changes: Record<string, unknown>) => ({
      ...VALID_ENTRY,
      id,
      ...changes,
    })),
    remove: jest.fn(async () => true),
  };

  const recorder = new ConnectionCheckRecorder();
  const noop = {} as never;
  const providerModels = { registerDynamicFetcher: jest.fn() };

  const handlers = new ProviderRpcHandlers(
    logger as unknown as Logger,
    rpc as unknown as RpcHandler,
    configManager as unknown as ConfigManager,
    secrets,
    providerModels as never,
    noop,
    noop,
    noop,
    noop,
    noop,
    {
      getAccountUsage: jest.fn(),
      clearCache: jest.fn(),
      close: jest.fn(),
      currentOwnerKey: jest.fn(() => null),
    },
    { captureException: jest.fn() } as unknown as SentryService,
    store as unknown as CustomProviderStore,
    recorder,
    {
      snapshot: jest.fn(),
      ownerSnapshotForProvider: jest.fn(async () => ({
        kind: 'no-owner' as const,
      })),
    },
    { listModels: jest.fn(async () => []) },
    { read: jest.fn() },
    { getEligibility: jest.fn() },
  );
  handlers.register();

  return { rpc, store, secrets, logger, recorder, configManager };
}

function getHandler(
  rpc: MockRpcHandler,
  method: string,
): (params: unknown) => Promise<unknown> {
  const calls = (rpc.registerMethod as jest.Mock).mock.calls as Array<
    [string, (p: unknown) => Promise<unknown>]
  >;
  const match = calls.find(([name]) => name === method);
  if (!match) throw new Error(`Method '${method}' was not registered`);
  return match[1];
}

beforeEach(() => {
  clearCustomProviderEntries();
});

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

describe('ProviderRpcHandlers — custom-entry registration', () => {
  it('registers every declared method exactly once', () => {
    const { rpc } = buildSuite();
    const registered = (rpc.registerMethod as jest.Mock).mock.calls.map(
      ([name]) => name as string,
    );
    expect(registered.sort()).toEqual([
      'provider:addCustomEntry',
      'provider:clearModelTier',
      'provider:getAccountUsage',
      'provider:getBackgroundEligibility',
      'provider:getModelTiers',
      'provider:getPlanLimits',
      'provider:listCustomEntries',
      'provider:listModels',
      'provider:removeCustomEntry',
      'provider:setModelTier',
      'provider:testCustomEntry',
      'provider:updateCustomEntry',
    ]);
  });
});

// ---------------------------------------------------------------------------
// provider:listCustomEntries
// ---------------------------------------------------------------------------

describe('provider:listCustomEntries', () => {
  it('returns the loaded entries', async () => {
    const { rpc, store } = buildSuite();

    const result = await getHandler(rpc, 'provider:listCustomEntries')({});

    expect(store.load).toHaveBeenCalled();
    expect(result).toEqual({ entries: [VALID_ENTRY] });
  });

  it('warns but still answers when entries were dropped', async () => {
    const { rpc, store, logger } = buildSuite();
    store.load.mockReturnValueOnce({
      entries: [],
      dropped: [{ id: 'broken', reason: 'baseUrl: invalid' }],
    });

    const result = await getHandler(rpc, 'provider:listCustomEntries')({});

    expect(result).toEqual({ entries: [] });
    expect(logger.warn).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// provider:addCustomEntry
// ---------------------------------------------------------------------------

describe('provider:addCustomEntry', () => {
  it('rejects params that fail the zod envelope', async () => {
    const { rpc, store } = buildSuite();
    store.get.mockReturnValue(undefined);
    const handler = getHandler(rpc, 'provider:addCustomEntry');

    await expect(handler({})).rejects.toThrow();
    await expect(handler({ entry: { id: 'x' } })).rejects.toThrow();
    // Bad id charset is rejected at the boundary, before the store is asked.
    await expect(
      handler({ entry: { ...VALID_ENTRY, id: 'Not_Valid' } }),
    ).rejects.toThrow();
    expect(store.add).not.toHaveBeenCalled();
  });

  it('persists the entry and stores the key in SecretStorage', async () => {
    const { rpc, store, secrets } = buildSuite();
    store.get.mockReturnValue(undefined);

    const result = await getHandler(
      rpc,
      'provider:addCustomEntry',
    )({
      entry: {
        id: 'my-gateway',
        name: 'My Gateway',
        baseUrl: 'https://gateway.example.com',
        lane: 'anthropic',
      },
      apiKey: 'sk-super-secret',
    });

    expect(result).toEqual({
      entry: expect.objectContaining({ id: 'my-gateway' }),
    });
    expect(secrets.setProviderKey).toHaveBeenCalledWith(
      'my-gateway',
      'sk-super-secret',
    );
    expect(secrets.__dumpProviderKeys().get('my-gateway')).toBe(
      'sk-super-secret',
    );
  });

  it('NEVER hands the api key to the settings store', async () => {
    const { rpc, store } = buildSuite();
    store.get.mockReturnValue(undefined);

    await getHandler(
      rpc,
      'provider:addCustomEntry',
    )({
      entry: {
        id: 'my-gateway',
        name: 'My Gateway',
        baseUrl: 'https://gateway.example.com',
        lane: 'anthropic',
      },
      apiKey: 'sk-super-secret',
    });

    expect(store.add).toHaveBeenCalledTimes(1);
    const persisted = JSON.stringify(store.add.mock.calls[0][0]);
    expect(persisted).not.toContain('sk-super-secret');
    expect(persisted).not.toContain('apiKey');
  });

  it('strips an apiKey smuggled inside the entry object', async () => {
    const { rpc, store } = buildSuite();
    store.get.mockReturnValue(undefined);

    await getHandler(
      rpc,
      'provider:addCustomEntry',
    )({
      entry: {
        id: 'my-gateway',
        name: 'My Gateway',
        baseUrl: 'https://gateway.example.com',
        lane: 'anthropic',
        apiKey: 'sk-smuggled',
      },
    });

    expect(JSON.stringify(store.add.mock.calls[0][0])).not.toContain(
      'sk-smuggled',
    );
  });

  it('does not touch SecretStorage when no key is supplied', async () => {
    const { rpc, secrets, store } = buildSuite();
    store.get.mockReturnValue(undefined);

    await getHandler(
      rpc,
      'provider:addCustomEntry',
    )({
      entry: {
        id: 'my-gateway',
        name: 'My Gateway',
        baseUrl: 'https://gateway.example.com',
        lane: 'anthropic',
      },
    });

    expect(secrets.setProviderKey).not.toHaveBeenCalled();
  });

  it('passes a store error through with its actionable message', async () => {
    const { rpc, store } = buildSuite();
    store.get.mockReturnValue(undefined);
    const storeError = new Error(
      "Provider id 'z-ai' is reserved by a built-in provider.",
    );
    storeError.name = 'CustomProviderStoreError';
    store.add.mockRejectedValueOnce(storeError);

    await expect(
      getHandler(
        rpc,
        'provider:addCustomEntry',
      )({
        entry: {
          id: 'my-gateway',
          name: 'My Gateway',
          baseUrl: 'https://gateway.example.com',
          lane: 'anthropic',
        },
      }),
    ).rejects.toThrow(/reserved by a built-in/);
  });

  it('does NOT leak an unexpected internal error message to the caller', async () => {
    const { rpc, store } = buildSuite();
    store.get.mockReturnValue(undefined);
    store.add.mockRejectedValueOnce(
      new Error('EACCES /home/u/.ptah/settings.json'),
    );

    await expect(
      getHandler(
        rpc,
        'provider:addCustomEntry',
      )({
        entry: {
          id: 'my-gateway',
          name: 'My Gateway',
          baseUrl: 'https://gateway.example.com',
          lane: 'anthropic',
        },
      }),
    ).rejects.toThrow(/Could not save the custom provider entry/);
  });
});

// ---------------------------------------------------------------------------
// provider:updateCustomEntry
// ---------------------------------------------------------------------------

describe('provider:updateCustomEntry', () => {
  it('rejects a missing id or a non-object changes payload', async () => {
    const { rpc } = buildSuite();
    const handler = getHandler(rpc, 'provider:updateCustomEntry');

    await expect(handler({ changes: {} })).rejects.toThrow();
    await expect(handler({ id: '', changes: {} })).rejects.toThrow();
    await expect(handler({ id: 'x', changes: 'nope' })).rejects.toThrow();
  });

  it('applies the change and replaces the stored key when one is supplied', async () => {
    const { rpc, store, secrets } = buildSuite();

    const result = await getHandler(
      rpc,
      'provider:updateCustomEntry',
    )({
      id: 'my-gateway',
      changes: { name: 'Renamed' },
      apiKey: 'sk-rotated',
    });

    expect(store.update).toHaveBeenCalledWith('my-gateway', {
      name: 'Renamed',
    });
    expect(result).toEqual({
      entry: expect.objectContaining({ name: 'Renamed' }),
    });
    expect(secrets.__dumpProviderKeys().get('my-gateway')).toBe('sk-rotated');
  });

  it('clears an old override before publishing an address and replacement key', async () => {
    const { rpc, store, secrets, configManager } = buildSuite();
    await getHandler(
      rpc,
      'provider:updateCustomEntry',
    )({
      id: 'my-gateway',
      changes: { baseUrl: 'https://new.test/v1' },
      apiKey: 'invented-new-key',
    });
    expect(configManager.set).toHaveBeenCalledWith(
      'provider.my-gateway.baseUrl',
      '',
    );
    expect(configManager.set.mock.invocationCallOrder[0]).toBeLessThan(
      store.update.mock.invocationCallOrder[0],
    );
    expect(store.update.mock.invocationCallOrder[0]).toBeLessThan(
      secrets.setProviderKey.mock.invocationCallOrder[0],
    );
  });

  it('leaves the stored key alone when apiKey is omitted', async () => {
    const { rpc, secrets } = buildSuite();
    await secrets.setProviderKey('my-gateway', 'sk-existing');
    secrets.setProviderKey.mockClear();

    await getHandler(
      rpc,
      'provider:updateCustomEntry',
    )({
      id: 'my-gateway',
      changes: { name: 'Renamed' },
    });

    expect(secrets.setProviderKey).not.toHaveBeenCalled();
    expect(secrets.__dumpProviderKeys().get('my-gateway')).toBe('sk-existing');
  });
});

// ---------------------------------------------------------------------------
// provider:removeCustomEntry
// ---------------------------------------------------------------------------

describe('provider:removeCustomEntry', () => {
  it('rejects a missing id', async () => {
    const { rpc } = buildSuite();
    await expect(
      getHandler(rpc, 'provider:removeCustomEntry')({}),
    ).rejects.toThrow();
  });

  it('removes the entry AND deletes the stored secret', async () => {
    const { rpc, store, secrets } = buildSuite();
    await secrets.setProviderKey('my-gateway', 'sk-existing');

    const result = await getHandler(
      rpc,
      'provider:removeCustomEntry',
    )({
      id: 'my-gateway',
    });

    expect(result).toEqual({ removed: true });
    expect(store.remove).toHaveBeenCalledWith('my-gateway');
    expect(secrets.deleteProviderKey).toHaveBeenCalledWith('my-gateway');
    expect(secrets.__dumpProviderKeys().has('my-gateway')).toBe(false);
  });

  it('still deletes the secret when the entry was already gone', async () => {
    const { rpc, store, secrets, configManager } = buildSuite();
    store.remove.mockResolvedValueOnce(false);
    await secrets.setProviderKey('ghost', 'sk-orphan');

    const result = await getHandler(
      rpc,
      'provider:removeCustomEntry',
    )({
      id: 'ghost',
    });

    expect(result).toEqual({ removed: false });
    expect(configManager.set).toHaveBeenCalledWith(
      'provider.ghost.baseUrl',
      '',
    );
    expect(secrets.__dumpProviderKeys().has('ghost')).toBe(false);
  });

  it.each(['cursor', 'codex', 'antigravity'])(
    'does not delete reserved slot %s when no custom entry exists',
    async (id) => {
      const { rpc, store, secrets } = buildSuite();
      store.remove.mockResolvedValueOnce(false);
      await secrets.setProviderKey(id, 'invented-native-key');

      const result = await getHandler(
        rpc,
        'provider:removeCustomEntry',
      )({
        id,
      });

      expect(result).toEqual({ removed: false });
      expect(secrets.__dumpProviderKeys().has(id)).toBe(true);
    },
  );

  it('clears the old address override when an entry is added or removed', async () => {
    const { rpc, configManager } = buildSuite();
    await getHandler(rpc, 'provider:removeCustomEntry')({ id: 'my-gateway' });
    expect(configManager.set).toHaveBeenCalledWith(
      'provider.my-gateway.baseUrl',
      '',
    );
    configManager.set.mockClear();
    await getHandler(
      rpc,
      'provider:addCustomEntry',
    )({
      entry: {
        id: 'new-gateway',
        name: 'New',
        baseUrl: 'https://new.example.test',
        lane: 'openai',
      },
    });
    expect(configManager.set).toHaveBeenCalledWith(
      'provider.new-gateway.baseUrl',
      '',
    );
  });

  it('refuses to add an entry on the Cursor key slot and keeps that key', async () => {
    const { rpc, store, secrets } = buildSuite();
    await secrets.setProviderKey('cursor', 'cursor-key');
    await expect(
      getHandler(
        rpc,
        'provider:addCustomEntry',
      )({
        entry: {
          id: 'cursor',
          name: 'Cursor',
          baseUrl: 'https://new.example.test',
          lane: 'openai',
        },
      }),
    ).rejects.toThrow('reserved');
    expect(store.add).not.toHaveBeenCalled();
    expect(secrets.__dumpProviderKeys().get('cursor')).toBe('cursor-key');
  });

  it('refuses to remove the main agent current connection with CONNECTION_IN_USE and changes nothing (final review M-5)', async () => {
    const { rpc, store, secrets, recorder } = buildSuite('my-gateway');
    await secrets.setProviderKey('my-gateway', 'sk-existing');
    recorder.complete(recorder.begin('my-gateway'), {
      status: 'verified',
      reason: null,
      latencyMs: 90,
      checkedAt: '2026-10-01T00:00:00.000Z',
    });

    const attempt = getHandler(
      rpc,
      'provider:removeCustomEntry',
    )({ id: 'my-gateway' });

    await expect(attempt).rejects.toMatchObject({
      name: 'RpcUserError',
      errorCode: 'CONNECTION_IN_USE',
      message:
        'This connection runs the main agent. Switch the main agent to another connection before removing it.',
    });
    expect(store.remove).not.toHaveBeenCalled();
    expect(secrets.deleteProviderKey).not.toHaveBeenCalled();
    expect(secrets.__dumpProviderKeys().has('my-gateway')).toBe(true);
    expect(recorder.get('my-gateway')?.status).toBe('verified');
  });
});

// ---------------------------------------------------------------------------
// provider:testCustomEntry
// ---------------------------------------------------------------------------

describe('provider:testCustomEntry', () => {
  it('rejects a missing id', async () => {
    const { rpc } = buildSuite();
    await expect(
      getHandler(rpc, 'provider:testCustomEntry')({}),
    ).rejects.toThrow();
  });

  it('answers without probing when the id is unknown', async () => {
    const { rpc, store, secrets } = buildSuite();
    store.get.mockReturnValueOnce(undefined);

    const result = await getHandler(
      rpc,
      'provider:testCustomEntry',
    )({
      id: 'never-saved',
    });

    expect(result).toEqual({
      ok: false,
      message: expect.stringContaining('never-saved'),
    });
    expect(secrets.getProviderKey).not.toHaveBeenCalled();
  });

  it('probes with the stored key and returns only the wire fields', async () => {
    const { rpc, store, secrets } = buildSuite();
    await secrets.setProviderKey('my-gateway', 'sk-stored');
    // A tier mapping keeps the probe on its single-request path, so the
    // assertion below is about the probe call and not about model discovery.
    store.get.mockReturnValueOnce({
      ...VALID_ENTRY,
      defaultTiers: { sonnet: 'm-s', opus: 'm-o', haiku: 'm-h' },
    });

    const fetchMock = jest.fn().mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), {
          code: 'ENOTFOUND',
        }),
      }),
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    try {
      const result = (await getHandler(
        rpc,
        'provider:testCustomEntry',
      )({
        id: 'my-gateway',
      })) as Record<string, unknown>;

      expect(secrets.getProviderKey).toHaveBeenCalledWith('my-gateway');
      expect(result['ok']).toBe(false);
      expect(String(result['message'])).toContain('could not be resolved');
      // The internal classification must not reach the client.
      expect(Object.keys(result).sort()).toEqual([
        'latencyMs',
        'message',
        'ok',
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

// ---------------------------------------------------------------------------
// provider:testCustomEntry records the last connection check (Batch 28c)
// ---------------------------------------------------------------------------

describe('provider:testCustomEntry — last connection check', () => {
  it('records a failed check with its reason and latencyMs: null', async () => {
    const { rpc, store, secrets, recorder } = buildSuite();
    await secrets.setProviderKey('my-gateway', 'sk-stored');
    store.get.mockReturnValueOnce({
      ...VALID_ENTRY,
      defaultTiers: { sonnet: 'm-s', opus: 'm-o', haiku: 'm-h' },
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn().mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), {
          code: 'ENOTFOUND',
        }),
      }),
    ) as unknown as typeof globalThis.fetch;
    try {
      await getHandler(rpc, 'provider:testCustomEntry')({ id: 'my-gateway' });
    } finally {
      globalThis.fetch = originalFetch;
    }

    expect(recorder.get('my-gateway')).toEqual({
      status: 'failed',
      reason: 'unreachable',
      latencyMs: null,
      checkedAt: expect.any(String),
    });
  });

  it('a key-store throw records failed/unclassified and answers fixed text, never the error text', async () => {
    const { rpc, secrets, recorder, logger } = buildSuite();
    secrets.getProviderKey.mockRejectedValueOnce(
      new Error('keychain dump sk-live-Qw8Er4Ty2Ui6Op0As'),
    );

    const result = await getHandler(
      rpc,
      'provider:testCustomEntry',
    )({ id: 'my-gateway' });

    expect(result).toEqual({
      ok: false,
      message: 'Could not test the connection.',
    });
    expect(recorder.get('my-gateway')).toMatchObject({
      status: 'failed',
      reason: 'unclassified',
      latencyMs: null,
    });
    expect(JSON.stringify([result, logger.warn.mock.calls])).not.toContain(
      'Qw8Er4',
    );
  });

  it('an older test that finishes late does not replace a newer check', async () => {
    const { rpc, store, secrets, recorder } = buildSuite();
    await secrets.setProviderKey('my-gateway', 'sk-stored');
    store.get.mockReturnValue({
      ...VALID_ENTRY,
      defaultTiers: { sonnet: 'm-s', opus: 'm-o', haiku: 'm-h' },
    });
    let releaseFirst!: () => void;
    const originalFetch = globalThis.fetch;
    const fetchMock = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            releaseFirst = () =>
              reject(
                Object.assign(new Error('aborted'), { name: 'AbortError' }),
              );
          }),
      )
      .mockRejectedValueOnce(
        Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
        }),
      );
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    try {
      const handler = getHandler(rpc, 'provider:testCustomEntry');
      const first = handler({ id: 'my-gateway' });
      for (let i = 0; i < 50 && fetchMock.mock.calls.length === 0; i++) {
        await Promise.resolve();
      }
      await handler({ id: 'my-gateway' });
      const newer = recorder.get('my-gateway');
      expect(newer).toMatchObject({ status: 'failed', reason: 'unreachable' });
      releaseFirst();
      await first;

      // The first test (an abort = timeout) finished last but started first.
      expect(recorder.get('my-gateway')).toBe(newer);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

// ---------------------------------------------------------------------------
// Entry edits forget a stale last check (Batch 28c revise round 1, S-1)
// ---------------------------------------------------------------------------

describe('custom entry edits and the last connection check', () => {
  function checked(): Suite {
    const suite = buildSuite();
    suite.recorder.complete(suite.recorder.begin('my-gateway'), {
      status: 'verified',
      reason: null,
      latencyMs: 92,
      checkedAt: '2026-10-01T00:00:00.000Z',
    });
    return suite;
  }

  it('provider:removeCustomEntry clears the record', async () => {
    const { rpc, recorder } = checked();
    await getHandler(rpc, 'provider:removeCustomEntry')({ id: 'my-gateway' });
    expect(recorder.get('my-gateway')).toBeUndefined();
  });

  it('provider:removeCustomEntry clears the record even when the key delete fails', async () => {
    const { rpc, recorder, secrets } = checked();
    secrets.deleteProviderKey.mockRejectedValueOnce(new Error('disk'));
    await expect(
      getHandler(rpc, 'provider:removeCustomEntry')({ id: 'my-gateway' }),
    ).rejects.toThrow();
    expect(recorder.get('my-gateway')).toBeUndefined();
  });

  it.each([
    ['a new endpoint', { changes: { baseUrl: 'https://other.example.com' } }],
    ['a new lane', { changes: { lane: 'openai' } }],
    ['a replaced key', { changes: {}, apiKey: 'FAKE0PROVIDER0KEY0AAA' }],
    ['a cleared key', { changes: {}, apiKey: '' }],
  ])(
    'provider:updateCustomEntry with %s clears the record',
    async (_label, edit) => {
      const { rpc, recorder } = checked();
      await getHandler(
        rpc,
        'provider:updateCustomEntry',
      )({ id: 'my-gateway', ...edit });
      expect(recorder.get('my-gateway')).toBeUndefined();
    },
  );

  it('provider:updateCustomEntry with a display-only change keeps the record', async () => {
    const { rpc, recorder } = checked();
    await getHandler(
      rpc,
      'provider:updateCustomEntry',
    )({
      id: 'my-gateway',
      changes: { name: 'Renamed Gateway', helpUrl: 'https://help.example.com' },
    });
    expect(recorder.get('my-gateway')?.status).toBe('verified');
  });
});

describe('custom entry address from a paired device', () => {
  const asDevice = <T>(work: () => Promise<T>) =>
    runWithRpcSource({ kind: 'remote', deviceId: 'd', clientId: 'c' }, work);
  const id = VALID_ENTRY.id;

  it.each([
    { baseUrl: 'https://new.example.test/v1' },
    { modelsEndpoint: 'https://new.example.test/models' },
  ])('refuses %j without a new key and writes nothing', async (changes) => {
    const s = buildSuite();
    await s.secrets.setProviderKey(id, 'saved-key');
    s.secrets.setProviderKey.mockClear();
    await expect(
      asDevice(() =>
        getHandler(s.rpc, 'provider:updateCustomEntry')({ id, changes }),
      ),
    ).rejects.toThrow('Enter the API key again');
    expect(s.store.update).not.toHaveBeenCalled();
    expect(s.secrets.deleteProviderKey).not.toHaveBeenCalled();
    await getHandler(s.rpc, 'provider:updateCustomEntry')({ id, changes });
    expect(s.store.update).toHaveBeenCalledTimes(1);
    expect(s.secrets.deleteProviderKey).not.toHaveBeenCalled();
  });

  it('requires a new key to replace a legacy override with the original URL', async () => {
    const s = buildSuite();
    const setting = `provider.${id}.baseUrl`;
    let override = ' https://override.example.test/v1 ';
    s.configManager.get.mockImplementation((key) =>
      key === setting ? override : undefined,
    );
    s.configManager.set.mockImplementation(async (key, value) => {
      if (key === setting) override = value;
    });
    await s.secrets.setProviderKey(id, 'saved-key');
    const list = getHandler(s.rpc, 'provider:listCustomEntries');
    expect(await asDevice(() => list({}))).toMatchObject({
      entries: [{ baseUrl: override.trim() }],
    });
    const update = getHandler(s.rpc, 'provider:updateCustomEntry');
    const changes = { baseUrl: VALID_ENTRY.baseUrl };
    await expect(asDevice(() => update({ id, changes }))).rejects.toThrow(
      'Enter the API key again',
    );
    expect(s.configManager.set).not.toHaveBeenCalled();
    expect(s.store.update).not.toHaveBeenCalled();
    await asDevice(() => update({ id, changes, apiKey: 'new-key' }));
    expect(s.configManager.set).toHaveBeenCalledWith(setting, '');
    expect(await s.secrets.getProviderKey(id)).toBe('new-key');
  });

  it('leaves an invalid override out of the answers and lets a device replace it', async () => {
    const s = buildSuite();
    s.configManager.get.mockReturnValue('localhost:1234/v1');
    await s.secrets.setProviderKey(id, 'saved-key');
    const list = getHandler(s.rpc, 'provider:listCustomEntries');
    expect(await asDevice(() => list({}))).toMatchObject({
      entries: [{ baseUrl: VALID_ENTRY.baseUrl }],
    });
    const update = getHandler(s.rpc, 'provider:updateCustomEntry');
    expect(
      await asDevice(() => update({ id, changes: { name: 'Renamed' } })),
    ).toMatchObject({ entry: { baseUrl: VALID_ENTRY.baseUrl } });
    const changes = { baseUrl: VALID_ENTRY.baseUrl };
    await expect(asDevice(() => update({ id, changes }))).rejects.toThrow(
      'Enter the API key again',
    );
    await asDevice(() => update({ id, changes, apiKey: 'new-key' }));
    expect(s.configManager.set).toHaveBeenCalledWith(
      `provider.${id}.baseUrl`,
      '',
    );
  });

  it('retains the effective base URL on a models-only edit', async () => {
    const s = buildSuite();
    const baseUrl = 'https://override.example.test/v1';
    s.configManager.get.mockReturnValue(baseUrl);
    const update = getHandler(s.rpc, 'provider:updateCustomEntry');
    const result = await asDevice(() =>
      update({
        id,
        changes: { modelsEndpoint: '/new/models' },
        apiKey: 'new-key',
      }),
    );
    expect(result).toMatchObject({ entry: { baseUrl } });
    expect(s.configManager.set).not.toHaveBeenCalled();
  });

  it('drops the saved key first, then stores the new one', async () => {
    const s = buildSuite();
    await asDevice(() =>
      getHandler(
        s.rpc,
        'provider:updateCustomEntry',
      )({
        id,
        changes: { baseUrl: 'https://new.example.test/v1' },
        apiKey: 'new-key',
      }),
    );
    const order = (mock: jest.Mock) => mock.mock.invocationCallOrder[0];
    expect(order(s.secrets.deleteProviderKey as jest.Mock)).toBeLessThan(
      order(s.store.update),
    );
    expect(order(s.store.update)).toBeLessThan(
      order(s.secrets.setProviderKey as jest.Mock),
    );
    expect(s.secrets.setProviderKey).toHaveBeenCalledWith(id, 'new-key');
  });

  it('serializes custom saves until key storage finishes', async () => {
    const s = buildSuite();
    let release!: () => void;
    let entered!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const storeKey = s.secrets.setProviderKey.getMockImplementation();
    if (!storeKey) throw new Error('Missing mock key store');
    s.secrets.setProviderKey
      .mockImplementationOnce(async (providerId, key) => {
        entered();
        await pending;
        await storeKey(providerId, key);
      })
      .mockRejectedValueOnce(new Error('store failed'));
    const update = getHandler(s.rpc, 'provider:updateCustomEntry');
    const first = asDevice(() =>
      update({
        id,
        changes: { baseUrl: 'https://first.test/v1' },
        apiKey: 'first-key',
      }),
    );
    await firstEntered;
    const second = asDevice(() =>
      update({
        id,
        changes: { baseUrl: 'https://second.test/v1' },
        apiKey: 'second-key',
      }),
    );
    // Attach the rejection assertion before releasing the pending write.
    const secondResult = expect(second).rejects.toThrow();
    await Promise.resolve();
    expect(s.store.update).toHaveBeenCalledTimes(1);
    release();
    await first;
    await secondResult;
    expect(s.store.update).toHaveBeenCalledTimes(2);
    expect(await s.secrets.getProviderKey(id)).toBeUndefined();
  });

  it('needs no key for a change that keeps the address', async () => {
    const s = buildSuite();
    await asDevice(() =>
      getHandler(
        s.rpc,
        'provider:updateCustomEntry',
      )({
        id,
        changes: { name: 'New name' },
      }),
    );
    expect(s.store.update).toHaveBeenCalledTimes(1);
  });
});

describe('custom entry recreation', () => {
  const device = <T>(work: () => Promise<T>) =>
    runWithRpcSource({ kind: 'remote', deviceId: 'd', clientId: 'c' }, work);
  it('removes an orphan before publishing even when replacement storage fails', async () => {
    const s = buildSuite();
    await s.secrets.setProviderKey(VALID_ENTRY.id, 'orphan-key');
    s.secrets.deleteProviderKey.mockRejectedValueOnce(
      new Error('deletion failed'),
    );
    await expect(
      getHandler(s.rpc, 'provider:removeCustomEntry')({ id: VALID_ENTRY.id }),
    ).rejects.toThrow();
    s.store.get.mockReturnValue(undefined);
    s.secrets.setProviderKey.mockRejectedValueOnce(
      new Error('replacement failed'),
    );
    await expect(
      device(() =>
        getHandler(
          s.rpc,
          'provider:addCustomEntry',
        )({
          entry: { ...VALID_ENTRY, baseUrl: 'https://new.test/v1' },
          apiKey: 'replacement',
        }),
      ),
    ).rejects.toThrow();
    expect(await s.secrets.getProviderKey(VALID_ENTRY.id)).toBeUndefined();
    expect(
      s.secrets.deleteProviderKey.mock.invocationCallOrder[1],
    ).toBeLessThan(s.store.add.mock.invocationCallOrder[0]);
  });
  it('does not publish when orphan deletion fails', async () => {
    const s = buildSuite();
    s.store.get.mockReturnValue(undefined);
    s.secrets.deleteProviderKey.mockRejectedValueOnce(
      new Error('deletion failed'),
    );
    await expect(
      device(() =>
        getHandler(
          s.rpc,
          'provider:addCustomEntry',
        )({ entry: VALID_ENTRY, apiKey: 'replacement' }),
      ),
    ).rejects.toThrow();
    expect(s.store.add).not.toHaveBeenCalled();
  });

  it('rejects a built-in id before deleting its key', async () => {
    const s = buildSuite();
    await expect(
      getHandler(
        s.rpc,
        'provider:addCustomEntry',
      )({ entry: { ...VALID_ENTRY, id: 'openrouter' }, apiKey: 'replacement' }),
    ).rejects.toThrow('reserved');
    expect(s.secrets.deleteProviderKey).not.toHaveBeenCalled();
  });
  it('rejects a duplicate before deleting its live key', async () => {
    const s = buildSuite();
    await expect(
      device(() =>
        getHandler(
          s.rpc,
          'provider:addCustomEntry',
        )({ entry: VALID_ENTRY, apiKey: 'replacement' }),
      ),
    ).rejects.toThrow('already exists');
    expect(s.secrets.deleteProviderKey).not.toHaveBeenCalled();
  });
});

describe('native key slots are reserved for custom mutations', () => {
  it.each(['codex', 'antigravity'])(
    'refuses create and update for %s without touching its key',
    async (id) => {
      const { rpc, store, secrets } = buildSuite();
      await secrets.setProviderKey(id, 'invented-native-key');
      await expect(
        getHandler(
          rpc,
          'provider:addCustomEntry',
        )({
          entry: { ...VALID_ENTRY, id },
          apiKey: 'invented-custom-key',
        }),
      ).rejects.toThrow('reserved');
      await expect(
        getHandler(
          rpc,
          'provider:updateCustomEntry',
        )({
          id,
          changes: { name: 'Custom' },
          apiKey: 'invented-custom-key',
        }),
      ).rejects.toThrow('reserved');
      expect(store.add).not.toHaveBeenCalled();
      expect(store.update).not.toHaveBeenCalled();
      expect(secrets.deleteProviderKey).not.toHaveBeenCalled();
      expect(secrets.__dumpProviderKeys().get(id)).toBe('invented-native-key');
    },
  );
});

describe('custom entry recovery regressions', () => {
  it.each(['codex', 'antigravity'])(
    'removes the key and override of an existing legacy %s entry',
    async (id) => {
      const { rpc, store, secrets, configManager } = buildSuite();
      store.get.mockReturnValue({ ...VALID_ENTRY, id });
      store.remove.mockResolvedValue(true);
      await secrets.setProviderKey(id, 'invented-custom-key');
      await expect(
        getHandler(rpc, 'provider:removeCustomEntry')({ id }),
      ).resolves.toEqual({ removed: true });
      expect(await secrets.getProviderKey(id)).toBeUndefined();
      expect(configManager.set).toHaveBeenCalledWith(
        `provider.${id}.baseUrl`,
        '',
      );
    },
  );

  it.each(['codex', 'antigravity'])(
    'explains how to recover a legacy %s entry',
    async (id) => {
      const { rpc, store } = buildSuite();
      store.get.mockReturnValue({ ...VALID_ENTRY, id });
      await expect(
        getHandler(
          rpc,
          'provider:updateCustomEntry',
        )({
          id,
          changes: { name: 'Renamed' },
        }),
      ).rejects.toThrow(
        'Remove the connection and add it again with another name. This also deletes the shared key.',
      );
      expect(store.update).not.toHaveBeenCalled();
    },
  );

  it('does not confirm creation when storing the entry failed', async () => {
    const { rpc, store } = buildSuite();
    store.get.mockReturnValue(undefined);
    store.add.mockRejectedValueOnce(new Error('invented write failure'));
    await expect(
      getHandler(
        rpc,
        'provider:addCustomEntry',
      )({
        entry: VALID_ENTRY,
        apiKey: 'invented-key',
      }),
    ).rejects.not.toHaveProperty('errorCode');
  });

  it('confirms creation when only key storage failed', async () => {
    const { rpc, store, secrets } = buildSuite();
    store.get.mockReturnValue(undefined);
    secrets.setProviderKey.mockRejectedValueOnce(new Error('invented failure'));
    await expect(
      getHandler(
        rpc,
        'provider:addCustomEntry',
      )({
        entry: VALID_ENTRY,
        apiKey: 'invented-key',
      }),
    ).rejects.toMatchObject({ errorCode: 'PERSISTENCE_UNAVAILABLE' });
    expect(store.add).toHaveBeenCalledTimes(1);
  });
});
