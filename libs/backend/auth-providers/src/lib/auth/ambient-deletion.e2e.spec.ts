/**
 * Ambient credential deletion, end to end (#1715, B14d).
 *
 * A host launched with `ANTHROPIC_API_KEY=K` must stop handing K to every
 * child once the user removes the key, and `ANTHROPIC_BASE_URL` (routing, not
 * a credential) must survive. Built on the real registration
 * (`registerAuthProvidersServices`), the real process-wide `AmbientEnvSeed`,
 * the real `ProviderEnvResolver`, the real `AuthManager` + `ApiKeyStrategy`
 * and the real `ActiveAuthEnvStore`. Only the platform boundaries are
 * stubbed (secrets, config, sign-in status, Sentry); nothing touches the
 * network.
 *
 * The removal RPC handlers live in `rpc-handlers`, which this lib must not
 * import. Both handlers call the same port the same way: they resolve the
 * variable with `resolveRemovedAmbientVar(providerId)` and call
 * `ambientCredentials.forgetAmbientCredential([removedVar])`
 * (`auth:deleteStoredKey` -> `api-key-methods.ts`, `llm:removeApiKey` ->
 * `llm-rpc-app.handlers.ts`). For direct Anthropic
 * (`ANTHROPIC_DIRECT_PROVIDER_ID`) `resolveRemovedAmbientVar` returns exactly
 * `'ANTHROPIC_API_KEY'` (`ambient-credential-removal.ts`), so each handler is
 * driven here through that port call, per handler.
 *
 * Child envs are built the way the production builders build them:
 * `composeChildEnv(process.env, seed, resolver.resolve(scope))` for the chat
 * `options.env` (`sdk-query-options-builder.ts`) and the one-shot env
 * (`sdk-query-runner.service.ts`), and `composeChildEnv(hostEnv, seed, empty)`
 * for a lane base (`cliLaneBaseEnv` in cli-agent-runtime, which this lib must
 * not import either).
 */

import 'reflect-metadata';
import { container as rootContainer } from 'tsyringe';
import { TOKENS, Logger } from '@ptah-extension/vscode-core';
import {
  SDK_TOKENS,
  composeChildEnv,
  resetSharedAmbientEnvSeedForTests,
  sharedAmbientEnvSeed,
  type AmbientEnvSeed,
} from '@ptah-extension/agent-sdk';
import { SETTINGS_TOKENS } from '@ptah-extension/settings-core';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
  AUTH_ENV_KEYS,
  emptyResolvedProviderEnv,
  type AuthScope,
  type ResolvedProviderEnv,
} from '@ptah-extension/shared';
import type { AmbientCredentialInvalidatorPort } from '@ptah-extension/auth-providers-tokens';
import { ClaudeAmbientLoginStatusReader } from '../accounts/claude-ambient-login-status';
import { OpenRouterPricingService } from '../providers/openrouter';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import { registerAuthProvidersServices } from '../di/register';
import { AuthManager } from './auth-manager';
import { ActiveAuthEnvStore } from './active-auth-env-store';
import { ProviderEnvResolver } from './provider-env-resolver';

const K = 'sk-ant-api-ambient-K';
const GATEWAY = 'https://gateway.example.test';
const WATCHED = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
] as const;

const chatScope: AuthScope = {
  kind: 'chat-session',
  sessionId: 'session-1',
  workspacePath: 'workspace-1',
  providerId: CLAUDE_CLI_PROVIDER_ID,
};
const oneShotScope: AuthScope = { kind: 'one-shot', providerId: CLAUDE_CLI_PROVIDER_ID };

/** What `resolveRemovedAmbientVar(ANTHROPIC_DIRECT_PROVIDER_ID)` yields. */
const REMOVED_VAR = 'ANTHROPIC_API_KEY';

const removalHandlers: ReadonlyArray<
  readonly [string, (port: AmbientCredentialInvalidatorPort) => void]
> = [
  [
    'auth:deleteStoredKey',
    (port) => port.forgetAmbientCredential([REMOVED_VAR]),
  ],
  [
    'llm:removeApiKey',
    (port) => port.forgetAmbientCredential([REMOVED_VAR]),
  ],
];

describe('ambient credential deletion (end to end)', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const name of WATCHED) {
      savedEnv[name] = process.env[name];
      delete process.env[name];
    }
    resetSharedAmbientEnvSeedForTests();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    resetSharedAmbientEnvSeedForTests();
    for (const name of WATCHED) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  });

  /** A host started with the given ambient env and no stored credential. */
  function startHost(ambient: Partial<Record<(typeof WATCHED)[number], string>>) {
    for (const [name, value] of Object.entries(ambient)) {
      process.env[name] = value;
    }
    const c = rootContainer.createChildContainer();
    const logger = Logger.prototype;
    for (const method of ['debug', 'info', 'warn', 'error'] as const) {
      jest.spyOn(logger, method).mockImplementation(() => undefined);
    }
    jest
      .spyOn(OpenRouterPricingService.prototype, 'warmup')
      .mockImplementation(() => undefined);
    c.registerInstance(TOKENS.LOGGER, logger);
    c.registerInstance(TOKENS.CONFIG_MANAGER, { get: jest.fn() });
    // No stored credential of any kind: the removal already happened.
    c.registerInstance(TOKENS.AUTH_SECRETS_SERVICE, {
      getCredential: jest.fn().mockResolvedValue(undefined),
      getProviderKey: jest.fn().mockResolvedValue(undefined),
    });
    c.registerInstance(SETTINGS_TOKENS.WORKSPACE_SCOPE_RESOLVER, {
      read: jest.fn(() => undefined),
      isStored: jest.fn(() => false),
    });
    c.registerInstance(SDK_TOKENS.SDK_INTERNAL_QUERY_SERVICE, {});
    c.registerInstance(SDK_TOKENS.SDK_PROCESS_SPAWNER, {});
    c.registerInstance(SDK_TOKENS.SDK_ADAPTER_EVENTS, {
      onAuthFileChanged: jest.fn(),
    });
    c.registerInstance(TOKENS.SENTRY_SERVICE, {
      captureException: jest.fn(),
      captureMessage: jest.fn(),
    });
    c.registerInstance(SDK_TOKENS.SDK_CLI_DETECTOR, {
      findExecutable: jest.fn(),
    });
    registerAuthProvidersServices(c, logger);
    c.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH, {});
    // Sign-in status is read from disk by the real reader; keep it offline.
    c.registerInstance(ClaudeAmbientLoginStatusReader, {
      read: jest.fn().mockResolvedValue({
        state: 'signed-out',
        checkedAt: '2026-10-29T00:00:00.000Z',
      }),
    } as unknown as ClaudeAmbientLoginStatusReader);

    const seed = c.resolve<AmbientEnvSeed>(AUTH_PROVIDERS_TOKENS.AMBIENT_ENV_SEED);
    const invalidator = c.resolve<AmbientCredentialInvalidatorPort>(
      AUTH_PROVIDERS_TOKENS.AMBIENT_CREDENTIAL_INVALIDATOR,
    );
    const resolver = c.resolve<ProviderEnvResolver>(
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER,
    );
    const manager = c.resolve<AuthManager>(AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER);
    const view = c.resolve<ActiveAuthEnvStore>(
      AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_AUTH_ENV_VIEW,
    );
    return { c, seed, invalidator, resolver, manager, view };
  }

  /**
   * The host environment a child is composed from. Post-scrub `process.env`
   * (the D-1 scrub already removed the identity names), plus nothing else.
   */
  const hostEnv = (): Record<string, string | undefined> => ({ ...process.env });

  /** Every composed child env, labelled by builder. */
  async function composedEnvs(
    seed: AmbientEnvSeed,
    resolver: ProviderEnvResolver,
  ): Promise<Record<string, Record<string, string>>> {
    const chat = await resolver.resolve(chatScope);
    const oneShot = await resolver.resolve(oneShotScope);
    const lane: ResolvedProviderEnv = emptyResolvedProviderEnv(
      'lane-base',
      'lane',
      'lane base carries no resolution of its own',
    );
    return {
      chat: composeChildEnv(hostEnv(), seed, chat),
      oneShot: composeChildEnv(hostEnv(), seed, oneShot),
      lane: composeChildEnv(hostEnv(), seed, lane),
    };
  }

  function expectNoValue(
    envs: Record<string, Record<string, string>>,
    secret: string,
  ): void {
    for (const [label, env] of Object.entries(envs)) {
      expect({ label, values: Object.values(env) }).toEqual({
        label,
        values: expect.not.arrayContaining([secret]),
      });
    }
  }

  function expectViewFree(view: ActiveAuthEnvStore, secret: string): void {
    const entries = [
      view.active(),
      view.get(ANTHROPIC_DIRECT_PROVIDER_ID),
      view.get(CLAUDE_CLI_PROVIDER_ID),
      view.get('apiKey'),
    ];
    for (const entry of entries) {
      if (entry === null) continue;
      for (const key of AUTH_ENV_KEYS) expect(entry[key]).not.toBe(secret);
    }
  }

  describe.each(removalHandlers)('after %s', (_label, remove) => {
    it('keeps the removed ambient key out of every child env and the active view', async () => {
      const { seed, invalidator, resolver, manager, view } = startHost({
        ANTHROPIC_API_KEY: K,
      });

      // D-1: the one-time scrub removed it from process.env after capture.
      expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
      expect(seed.value('ANTHROPIC_API_KEY')).toBe(K);

      // Sanity: before removal the seed puts K into every child, so this
      // test can see it.
      const before = await composedEnvs(seed, resolver);
      for (const env of Object.values(before)) {
        expect(env['ANTHROPIC_API_KEY']).toBe(K);
      }
      // ...and a configure from the ambient key publishes it.
      const configured = await manager.configureAuthentication('apiKey');
      expect(configured.configured).toBe(true);
      expect(view.active()?.ANTHROPIC_API_KEY).toBe(K);

      remove(invalidator);

      const after = await composedEnvs(seed, resolver);
      expectNoValue(after, K);
      for (const env of Object.values(after)) {
        expect(env['ANTHROPIC_API_KEY']).toBeUndefined();
      }
      expect(seed.value('ANTHROPIC_API_KEY')).toBeUndefined();

      // Reconfigure: with no stored key it must not fall back to K.
      const result = await manager.configureAuthentication('apiKey');
      expect(result.configured).toBe(false);
      expectViewFree(view, K);
      expect(view.active()).toBeNull();

      // AuthManager never writes provider variables into process.env.
      for (const name of WATCHED) {
        expect(process.env[name]).toBeUndefined();
      }
    });
  });

  // #1715 B15: the configure path logs its env summary; no logger call may
  // receive the key itself, nor the full base URL (host only).
  it('logs no credential value and only the base URL host while configuring', async () => {
    const { manager, resolver } = startHost({
      ANTHROPIC_API_KEY: K,
      ANTHROPIC_BASE_URL: GATEWAY,
    });
    await manager.configureAuthentication('apiKey');
    await resolver.resolve(chatScope);

    const calls = (['debug', 'info', 'warn', 'error'] as const).flatMap(
      (method) => jest.mocked(Logger.prototype[method]).mock.calls as unknown[][],
    );
    expect(calls.length).toBeGreaterThan(0);
    const logged = calls
      .map((args) =>
        args
          .map((arg: unknown) =>
            arg instanceof Error ? `${arg.message} ${arg.stack}` : JSON.stringify(arg),
          )
          .join(' '),
      )
      .join('\n');
    expect(logged).not.toContain(K);
    expect(logged).not.toContain(GATEWAY);
    expect(logged).toContain('[AuthManager] Env summary');
  });

  it('keeps ANTHROPIC_BASE_URL: the seed refuses to forget it and a refresh keeps it', async () => {
    const { seed, invalidator, resolver, manager } = startHost({
      ANTHROPIC_API_KEY: K,
      ANTHROPIC_BASE_URL: GATEWAY,
    });
    expect(process.env['ANTHROPIC_BASE_URL']).toBeUndefined();

    // The port's type excludes the routing variable; this is the runtime guard.
    invalidator.forgetAmbientCredential(['ANTHROPIC_BASE_URL'] as never);
    expect(seed.value('ANTHROPIC_BASE_URL')).toBe(GATEWAY);
    expect(seed.isForgotten('ANTHROPIC_BASE_URL')).toBe(false);

    // An ordinary refresh: resolver cache invalidation and a reconfigure.
    resolver.invalidate();
    await manager.configureAuthentication('apiKey');

    const envs = await composedEnvs(seed, resolver);
    for (const env of Object.values(envs)) {
      expect(env['ANTHROPIC_BASE_URL']).toBe(GATEWAY);
    }
    // Removing the credential next to it leaves the route alone too.
    invalidator.forgetAmbientCredential([REMOVED_VAR]);
    const afterRemoval = await composedEnvs(seed, resolver);
    for (const env of Object.values(afterRemoval)) {
      expect(env['ANTHROPIC_BASE_URL']).toBe(GATEWAY);
      expect(env['ANTHROPIC_API_KEY']).toBeUndefined();
    }
    expect(sharedAmbientEnvSeed()).toBe(seed);
  });
});
