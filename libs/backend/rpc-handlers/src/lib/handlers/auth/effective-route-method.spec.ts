import 'reflect-metadata';
import type { AuthGetEffectiveRouteResult } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { ConnectionCheckRecorder } from '../../utils/connection-check-recorder';
import { failedCheck } from '../connection-check';
import { EffectiveRouteMethod, type EffectiveRouteMethodDeps } from './effective-route-method';

const sentinel = 'SENTINEL_TEST_CREDENTIAL_ONLY';

function setup(
  status?: string,
  authenticated = true,
  installed = true,
  driver = 'gemini-api',
  codexHomeMissing = false,
) {
  let read!: () => Promise<AuthGetEffectiveRouteResult>;
  const logger = createMockLogger();
  const connectionChecks = new ConnectionCheckRecorder();
  const auth = {
    providerSessionStatus: { antigravity: { installed, authenticated } },
    nativeApiKeyStatus: status ? {
      'gemini-api': { status, keyHint: sentinel, secret: sentinel },
    } : undefined,
    codexAuthenticated: false,
    codexHomeMissing,
  };
  const catalogue = {
    providers: ['antigravity-cli', 'gemini-api', 'openai-codex', 'codex-api'].map(name => ({
      name, authType: 'apiKey', hasApiKey: true, isLocal: false, requiresProxy: false,
    })),
  };
  const handleMessage = jest.fn(async ({ method }: { method: string }) => ({
    success: true, data: method === 'auth:getAuthStatus' ? auth : catalogue,
  }));
  new EffectiveRouteMethod({
    logger,
    connectionChecks,
    rpcHandler: {
      registerMethod: (_name: string, handler: typeof read) => { read = handler; },
      handleMessage,
    },
    statusCache: { cacheKey: jest.fn(), getFresh: jest.fn(), generation: 0 },
    scopeResolver: {
      effectiveKey: () => 'authMethod',
      getActivePath: () => undefined,
      read: (key: string) => key === 'authMethod' ? 'thirdParty' : driver,
    },
    configManager: { get: jest.fn() },
  } as unknown as EffectiveRouteMethodDeps).registerGetEffectiveRoute();
  return { read, connectionChecks, logger, handleMessage };
}

describe('auth:getEffectiveRoute native connections', () => {
  it.each([
    ['openai-codex', 'oauth'],
    ['codex-api', 'api-key'],
  ])('reports the %s credential separately from its refusal strategy', async (driver, modality) => {
    const result = await setup('saved', true, true, driver).read();
    expect(result).toMatchObject({
      driverProviderId: driver,
      route: 'oauth-proxy',
      resolvedAuthModality: modality,
    });
    expect(JSON.stringify(result)).not.toContain(sentinel);
  });

  it.each([
    ['saved', 'authentication-deferred', true],
    ['missing', 'needs-key', false],
    ['unreadable', 'unauthenticated', false],
    [undefined, 'unauthenticated', false],
  ] as const)('separates a %s key from a positive agy login', async (status, verdict, ready) => {
    const { read } = setup(status);
    const result = await read();
    expect(result).toMatchObject({ ready, driverProviderId: 'gemini-api' });
    expect(result.providers.filter(p => p.id === 'gemini-api')).toEqual([{
      id: 'gemini-api', type: 'apiKey', status: verdict,
      nativeApiKeyStatus: { status: status ?? 'disabled' },
    }]);
    expect(result.providers).toContainEqual({ id: 'antigravity-cli', type: 'cli', status: 'connected' });
    expect(result.providers).toContainEqual({ id: 'openai-codex', type: 'oauth', status: 'unauthenticated' });
    expect(JSON.stringify(result)).not.toContain(sentinel);
  });

  it.each([
    [true, 'missing'],
    [false, 'unauthenticated'],
  ] as const)('resolves openai-codex to %s when the Codex home is missing is %s', async (codexHomeMissing, status) => {
    const result = await setup('saved', true, true, 'gemini-api', codexHomeMissing).read();
    expect(result.providers).toContainEqual({ id: 'openai-codex', type: 'oauth', status });
  });

  it('requires installation but does not require CLI sign-in for a saved key', async () => {
    const result = await setup('saved', false).read();
    expect(result.ready).toBe(true);
    expect(result.providers.find(p => p.id === 'antigravity-cli')?.status).toBe('unauthenticated');
    const missing = await setup('saved', false, false).read();
    expect(missing.ready).toBe(false);
    expect(missing.providers.find(p => p.id === 'gemini-api')).toMatchObject({
      status: 'not-installed', nativeApiKeyStatus: { status: 'saved' },
    });
  });

  it('never returns the stored key hint, even a well-formed one', async () => {
    const harness = setup('saved');
    const read = harness.read;
    // Replace the sentinel with a hint that passes the masked-hint schema.
    const auth = await harness.handleMessage({ method: 'auth:getAuthStatus' });
    (auth.data as { nativeApiKeyStatus: Record<string, { keyHint?: string }> })
      .nativeApiKeyStatus['gemini-api'].keyHint = '•••• wxyz';
    harness.handleMessage.mockClear();
    const result = await read();
    expect(result.providers.find(p => p.id === 'gemini-api')?.nativeApiKeyStatus).toEqual({ status: 'saved' });
    expect(JSON.stringify(result)).not.toContain('wxyz');
    expect(JSON.stringify(result)).not.toContain('keyHint');
  });

  it('keeps the newer rejection isolated even when an older success arrives late', async () => {
    const { read, connectionChecks } = setup('saved');
    const old = connectionChecks.begin('gemini-api');
    const rejected = failedCheck('credential-rejected');
    connectionChecks.complete(connectionChecks.begin('gemini-api'), rejected);
    connectionChecks.complete(old, { ...rejected, status: 'verified', reason: null });
    const result = await read();
    expect(result.ready).toBe(false);
    expect(result.providers.find(p => p.id === 'gemini-api')?.lastCheck).toEqual(rejected);
    expect(result.providers.find(p => p.id === 'antigravity-cli')?.lastCheck).toBeUndefined();
    connectionChecks.clear('gemini-api');
    expect((await read()).ready).toBe(true);
  });

  it('sanitizes status errors including the error name', async () => {
    const { read, handleMessage, logger } = setup();
    handleMessage.mockRejectedValueOnce(Object.assign(new Error(sentinel), { name: sentinel }));
    await expect(read()).rejects.toThrow(/^Unable to read the effective route$/);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(sentinel);
  });
});
