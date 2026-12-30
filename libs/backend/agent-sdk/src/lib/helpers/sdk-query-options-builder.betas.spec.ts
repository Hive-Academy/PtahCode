/**
 * `Options.betas` gating (TASK_2026_349).
 *
 * The 1M-context beta needs TWO things to be true, and only one of them used
 * to be checked. The base URL answers the TRANSPORT question -- would this
 * endpoint understand an Anthropic beta header at all -- and a third-party
 * endpoint 400s on one, which is why that gate exists. The CREDENTIAL answers
 * a second, independent question: the binary accepts custom betas only from an
 * API-key caller.
 *
 * A `claudeCli` session has an EMPTY `AuthEnv` by design. `CliStrategy` writes
 * no auth env vars (the binary reads its own store in `~/.claude/`), and
 * `AuthManager` clears all three vars from `AuthEnv` AND `process.env` before
 * every strategy runs. So `ANTHROPIC_BASE_URL` is absent, the `!baseUrl`
 * branch called it "Anthropic direct", and the beta went out on every launch.
 * Measured in `tmp/logs/log.log`: the strategy logs as Claude CLI at :583, the
 * builder logs "Enabling 1M context beta for Anthropic direct" at :2312/:2349,
 * and the CLI answers on stderr at :2331/:2365 with "Custom betas are only
 * available for API key users. Ignoring provided betas."
 *
 * These specs assert through `build()` rather than the private helper, because
 * the bug was never in the predicate -- it was in which questions the option
 * was gated on. `betas` reaching `Options` is the thing that matters.
 *
 * The INFO log line is asserted alongside the option: it claimed a 1M window
 * the session did not have, on every query launch, which is what made the
 * defect survive in the log for as long as it did.
 */

import 'reflect-metadata';
import { fakeProviderEnvResolver } from '../auth/testing/fake-provider-env-resolver';
import { ModelNotAvailableError } from '../errors';
import { AmbientEnvSeed } from './ambient-env-seed';
import { credentialKind, endpointCategory } from './claude-route-summary';
import { resetReportedAmbientRoutesForTests } from './compose-child-env';

import { SdkQueryOptionsBuilder } from './sdk-query-options-builder';
import type { AISessionConfig, AuthEnv } from '@ptah-extension/shared';

const ONE_M_BETA = 'context-1m-2025-08-07';
const ENABLE_LOG = '[SdkQueryOptionsBuilder] Enabling 1M context beta';

interface LogCalls {
  info: unknown[][];
  warn: unknown[][];
  error: unknown[][];
  debug: unknown[][];
}

interface BuildResult {
  routeLogs: unknown[];
  betas: readonly string[] | undefined;
  env: Record<string, string | undefined> | undefined;
  infoLines: string[];
  debugLines: string[];
  logCalls: LogCalls;
}

interface BuildOptions {
  ambientEnvSeed?: AmbientEnvSeed;
  hasCachedModels?: boolean;
  supportedModels?: Array<{ value: string }>;
}

function createBuilder(
  authEnv: AuthEnv,
  options?: BuildOptions,
): {
  builder: SdkQueryOptionsBuilder;
  mocks: Record<keyof LogCalls, jest.Mock>;
} {
  const mocks = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  const noopHooks = { createHooks: jest.fn().mockReturnValue({}) };
  const ctor = SdkQueryOptionsBuilder as unknown as new (
    ...args: unknown[]
  ) => SdkQueryOptionsBuilder;

  const builder = new ctor(
    mocks,
    {
      createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
    },
    noopHooks,
    {
      getConfig: jest
        .fn()
        .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
    },
    noopHooks,
    noopHooks,
    fakeProviderEnvResolver(authEnv),
    {
      resolveModelId: jest.fn().mockImplementation((m: string) => m),
      hasCachedModels: jest
        .fn()
        .mockReturnValue(options?.hasCachedModels ?? false),
      getSupportedModels: jest
        .fn()
        .mockResolvedValue(options?.supportedModels ?? []),
    },
    {
      buildBlock: jest.fn().mockResolvedValue(''),
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue(''),
    },
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    undefined,
    undefined,
    undefined,
    {
      issue: jest.fn().mockReturnValue('test-token'),
      revokeSubject: jest.fn(),
    },
    undefined,
    undefined,
    options?.ambientEnvSeed,
  );

  return { builder, mocks };
}

function buildInput(authEnvOverride?: AuthEnv) {
  const userMessageStream = (async function* () {
    // Intentionally empty -- build() attaches the stream, it does not iterate.
  })();

  return {
    userMessageStream,
    abortController: new AbortController(),
    sessionConfig: {
      model: 'claude-sonnet-4-5',
      projectPath: 'D:/tmp/ws',
      tabId: 'tab-fixture',
    } as AISessionConfig,
    ...(authEnvOverride ? { authEnvOverride } : {}),
  };
}

function snapshotLogCalls(mocks: Record<keyof LogCalls, jest.Mock>): LogCalls {
  return {
    info: mocks.info.mock.calls,
    warn: mocks.warn.mock.calls,
    error: mocks.error.mock.calls,
    debug: mocks.debug.mock.calls,
  };
}

function expectNoLogMarkers(
  logCalls: LogCalls,
  markers: readonly string[],
): void {
  const serialized = JSON.stringify([
    ...logCalls.info,
    ...logCalls.warn,
    ...logCalls.error,
    ...logCalls.debug,
  ]);
  for (const marker of markers) {
    expect(serialized).not.toContain(marker);
  }
}

async function buildWithAuthEnv(
  authEnv: AuthEnv,
  authEnvOverride?: AuthEnv,
  options?: BuildOptions,
): Promise<BuildResult> {
  const { builder, mocks } = createBuilder(authEnv, options);
  const cfg = await builder.build(buildInput(authEnvOverride));

  const lines = (mock: jest.Mock): string[] =>
    mock.mock.calls.map((call) => String(call[0]));

  return {
    routeLogs: mocks.info.mock.calls
      .filter(
        ([message]) => message === '[SdkQueryOptionsBuilder] Claude route',
      )
      .map(([, summary]) => summary),
    betas: cfg.options.betas,
    env: cfg.options.env,
    infoLines: lines(mocks.info),
    debugLines: lines(mocks.debug),
    logCalls: snapshotLogCalls(mocks),
  };
}

describe('SdkQueryOptionsBuilder.build — betas require an API credential', () => {
  it('logs the beta decision once per API key or subscription build', async () => {
    const direct = await buildWithAuthEnv({ ANTHROPIC_API_KEY: 'fixture' });
    const subscription = await buildWithAuthEnv({});

    expect(direct.routeLogs).toStrictEqual([
      {
        account: 'ambient',
        claudeConfigDir: expect.any(String),
        settingSources: ['user', 'project', 'local'],
        betas: [ONE_M_BETA],
        betaDecision: 'sent',
        credential: 'api-key',
        endpoint: 'first-party',
      },
    ]);
    expect(subscription.routeLogs).toStrictEqual([
      {
        account: 'ambient',
        claudeConfigDir: expect.any(String),
        settingSources: ['user', 'project', 'local'],
        betas: [],
        betaDecision: 'no-api-credential',
        credential: 'none',
        endpoint: 'first-party',
      },
    ]);
  });

  it('sends NO beta for a Claude CLI session (empty AuthEnv, no base URL)', async () => {
    const result = await buildWithAuthEnv({});

    expect(result.betas).toBeUndefined();
  });

  it('does not log "Enabling 1M context beta" for a Claude CLI session', async () => {
    const result = await buildWithAuthEnv({});

    // The misleading INFO line is the user-visible half of this defect.
    expect(result.infoLines.some((l) => l.includes(ENABLE_LOG))).toBe(false);
    // ...and the skip is still explained, at debug level.
    expect(
      result.debugLines.some((l) =>
        l.includes('Skipping 1M context beta: no API key or auth token'),
      ),
    ).toBe(true);
  });

  it('sends the beta when ANTHROPIC_API_KEY is set (apiKey auth, direct Anthropic)', async () => {
    const result = await buildWithAuthEnv({
      ANTHROPIC_API_KEY: 'sk-ant-api03-fixture',
    });

    expect(result.betas).toEqual([ONE_M_BETA]);
    expect(result.infoLines.some((l) => l.includes(ENABLE_LOG))).toBe(true);
  });

  it('sends the beta when ANTHROPIC_AUTH_TOKEN is set', async () => {
    const result = await buildWithAuthEnv({
      ANTHROPIC_AUTH_TOKEN: 'bearer-fixture',
    });

    expect(result.betas).toEqual([ONE_M_BETA]);
  });

  it('sends the beta for an explicit api.anthropic.com base URL with a key', async () => {
    const result = await buildWithAuthEnv({
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      ANTHROPIC_API_KEY: 'sk-ant-api03-fixture',
    });

    expect(result.betas).toEqual([ONE_M_BETA]);
  });

  it.each([
    ['empty string', ''],
    ['whitespace only', '   '],
  ])(
    'treats an %s ANTHROPIC_API_KEY as absent (the proxy path clears it by assigning "")',
    async (_label, value) => {
      const result = await buildWithAuthEnv({ ANTHROPIC_API_KEY: value });

      expect(result.betas).toBeUndefined();
    },
  );

  it('treats a whitespace-only ANTHROPIC_AUTH_TOKEN as absent', async () => {
    const result = await buildWithAuthEnv({ ANTHROPIC_AUTH_TOKEN: '  ' });

    expect(result.betas).toBeUndefined();
  });
});

describe('SdkQueryOptionsBuilder.build — the transport gate still stands alone', () => {
  it('sends NO beta to a third-party endpoint even WITH a credential', async () => {
    // Regression guard: the credential gate is an ADDITIONAL condition, not a
    // replacement. An Anthropic beta header on OpenRouter is a 400.
    const thirdPartyUrl = 'https://openrouter.ai/api/v1';
    const result = await buildWithAuthEnv({
      ANTHROPIC_BASE_URL: thirdPartyUrl,
      ANTHROPIC_AUTH_TOKEN: 'sk-or-fixture',
    });

    expect(result.betas).toBeUndefined();
    expect(
      result.debugLines.some((l) =>
        l.includes('Skipping 1M context beta for third-party provider'),
      ),
    ).toBe(true);
    expectNoLogMarkers(result.logCalls, [
      thirdPartyUrl,
      'openrouter.ai',
      'sk-or-fixture',
    ]);
  });

  it('sends NO beta to a local translation proxy even WITH a credential', async () => {
    const localProxyUrl = 'http://127.0.0.1:4000';
    const result = await buildWithAuthEnv({
      ANTHROPIC_BASE_URL: localProxyUrl,
      ANTHROPIC_AUTH_TOKEN: 'synthetic-auth-token',
    });

    expect(result.betas).toBeUndefined();
    expectNoLogMarkers(result.logCalls, [
      localProxyUrl,
      '127.0.0.1:4000',
      'synthetic-auth-token',
    ]);
  });
});

describe('SdkQueryOptionsBuilder.build — the route log describes the child env', () => {
  it('reports the child env, not a non-named profile override', async () => {
    // The workspace resolves to the Claude CLI login (empty vars: the child
    // reads the CLI's own credential store), while a profile override names a
    // third-party URL and token. #1766: `credential` and `endpoint` must
    // describe the env the child runs with, not the override the gates read.
    const overrideUrl =
      'https://user:override-secret@third-party.example/v1?token=override-query';
    const overrideToken = 'override-token-sentinel';
    const result = await buildWithAuthEnv(
      {},
      {
        ANTHROPIC_BASE_URL: overrideUrl,
        ANTHROPIC_AUTH_TOKEN: overrideToken,
      },
    );

    const childEnv = result.env ?? {};
    expect(childEnv['ANTHROPIC_BASE_URL']).toBeUndefined();
    expect(childEnv['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
    expect(childEnv['ANTHROPIC_API_KEY']).toBeUndefined();

    const expectedCredential = credentialKind(childEnv);
    const expectedEndpoint = endpointCategory(childEnv['ANTHROPIC_BASE_URL']);
    expect(expectedCredential).toBe('none');
    expect(expectedEndpoint).toBe('first-party');

    expect(result.routeLogs).toStrictEqual([
      {
        account: 'ambient',
        claudeConfigDir: expect.any(String),
        settingSources: ['user', 'project', 'local'],
        betas: [],
        betaDecision: 'third-party-endpoint',
        credential: expectedCredential,
        endpoint: expectedEndpoint,
      },
    ]);
    expectNoLogMarkers(result.logCalls, [
      overrideUrl,
      'third-party.example',
      'override-secret',
      'override-query',
      overrideToken,
    ]);
  });

  it('reports a third-party child env even when the override is a first-party key', async () => {
    // The reverse direction: the resolution is third-party while the override
    // looks like a direct Anthropic key. The log follows the child env, so it
    // names the workspace token and the third-party endpoint.
    const childUrl =
      'https://user:child-secret@openrouter.example/api/v1?token=child-query';
    const childToken = 'workspace-token-sentinel';
    const overrideKey = 'override-key-sentinel';
    const result = await buildWithAuthEnv(
      {
        ANTHROPIC_BASE_URL: childUrl,
        ANTHROPIC_AUTH_TOKEN: childToken,
      },
      { ANTHROPIC_API_KEY: overrideKey },
    );

    const childEnv = result.env ?? {};
    expect(childEnv['ANTHROPIC_BASE_URL']).toBe(childUrl);
    expect(childEnv['ANTHROPIC_AUTH_TOKEN']).toBe(childToken);
    expect(childEnv['ANTHROPIC_API_KEY']).toBeUndefined();

    const expectedCredential = credentialKind(childEnv);
    const expectedEndpoint = endpointCategory(childEnv['ANTHROPIC_BASE_URL']);
    expect(expectedCredential).toBe('auth-token');
    expect(expectedEndpoint).toBe('third-party');

    expect(result.routeLogs).toStrictEqual([
      {
        account: 'ambient',
        claudeConfigDir: expect.any(String),
        settingSources: ['user', 'project', 'local'],
        betas: [ONE_M_BETA],
        betaDecision: 'sent',
        credential: expectedCredential,
        endpoint: expectedEndpoint,
      },
    ]);
    expectNoLogMarkers(result.logCalls, [
      childUrl,
      'openrouter.example',
      'child-secret',
      'child-query',
      childToken,
      overrideKey,
    ]);
  });

  it('logs ambient routing source without shell URL or host across all log levels', async () => {
    resetReportedAmbientRoutesForTests();
    const shellUrl =
      'https://user:shell-secret@gateway.example:8443/v1?key=shell-query';
    const shellToken = 'shell-token-sentinel';
    const ambientEnvSeed = new AmbientEnvSeed(
      {
        ANTHROPIC_BASE_URL: shellUrl,
        ANTHROPIC_AUTH_TOKEN: shellToken,
      },
      'linux',
    );
    const result = await buildWithAuthEnv({}, undefined, { ambientEnvSeed });

    const childEnv = result.env ?? {};
    expect(childEnv['ANTHROPIC_BASE_URL']).toBe(shellUrl);
    expect(childEnv['ANTHROPIC_AUTH_TOKEN']).toBe(shellToken);

    expect(result.routeLogs).toStrictEqual([
      {
        account: 'ambient',
        claudeConfigDir: expect.any(String),
        settingSources: ['user', 'project', 'local'],
        betas: [],
        betaDecision: 'third-party-endpoint',
        credential: credentialKind(childEnv),
        endpoint: endpointCategory(childEnv['ANTHROPIC_BASE_URL']),
      },
    ]);
    expect(result.logCalls.warn).toContainEqual([
      "[SdkQueryOptionsBuilder] The chat carries ANTHROPIC_BASE_URL from the user's shell unless the child sets its own route.",
      { sessionId: undefined, source: 'user-shell' },
    ]);
    expectNoLogMarkers(result.logCalls, [
      shellUrl,
      'gateway.example',
      '8443',
      'shell-secret',
      'shell-query',
      shellToken,
    ]);
  });

  it('logs endpoint category instead of baseUrl on model pre-flight error', async () => {
    const preflightUrl =
      'https://user:preflight-secret@preflight.example/v1?key=preflight-query';
    const preflightToken = 'preflight-token-sentinel';
    const { builder, mocks } = createBuilder(
      {
        ANTHROPIC_BASE_URL: preflightUrl,
        ANTHROPIC_AUTH_TOKEN: preflightToken,
      },
      {
        hasCachedModels: true,
        supportedModels: [{ value: 'allowed-model' }],
      },
    );

    await expect(builder.build(buildInput())).rejects.toBeInstanceOf(
      ModelNotAvailableError,
    );

    const logCalls = snapshotLogCalls(mocks);
    expect(logCalls.error).toStrictEqual([
      [
        "[SdkQueryOptionsBuilder] Model pre-flight failed: 'claude-sonnet-4-5' not in cached model list",
        {
          resolvedModel: 'claude-sonnet-4-5',
          available: ['allowed-model'],
          endpoint: 'third-party',
        },
      ],
    ]);
    expectNoLogMarkers(logCalls, [
      preflightUrl,
      'preflight.example',
      'preflight-secret',
      'preflight-query',
      preflightToken,
    ]);
  });
});
