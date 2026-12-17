import 'reflect-metadata';
import { container as rootContainer } from 'tsyringe';
import { TOKENS, Logger } from '@ptah-extension/vscode-core';
import {
  AmbientEnvSeed,
  SDK_TOKENS,
  resetSharedAmbientEnvSeedForTests,
} from '@ptah-extension/agent-sdk';
import { SETTINGS_TOKENS } from '@ptah-extension/settings-core';
import { AUTH_PROVIDERS_TOKENS } from './tokens';
import {
  registerAuthProvidersServices,
  registerCuratorAuthServices,
} from './register';
import { ProviderAuthResolver } from '../auth/provider-auth-resolver';
import { ProviderEnvResolver } from '../auth/provider-env-resolver';
import { BackgroundTargetResolver } from '../auth/background-target-resolver';
import { DraftVerificationService } from '../auth/draft-verification.service';
import { OpenRouterPricingService } from '../providers/openrouter';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { ClaudeRouteCertifier } from '../accounts/claude-route-certifier';
import { ClaudeLoginConsole } from '../accounts/claude-login-console';
import { PlanLimitLedgerService } from '../quota/plan-limit-ledger.service';
import { ProviderOwnerResolver } from '../quota/provider-owner.resolver';
import { PlanCredentialSource } from '../quota/plan-credential.source';
import { PlanUsageService } from '../quota/plan-usage.service';
import { PERSISTENCE_TOKENS, type SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import type { AmbientCredentialInvalidatorPort, ClaudeAccountSelectionReader, ProviderAccountAdmissionPort,
  ProviderAccountActionPort } from '@ptah-extension/auth-providers-tokens';
import { AuthManager } from '../auth/auth-manager';
import { ProviderModelsService } from '../provider-models.service';
import { CompositeAmbientCredentialInvalidator } from '../auth/composite-ambient-credential-invalidator';
import { ProviderAccountService } from '../accounts/provider-account.service';
import { ProviderAccountActionsService } from '../accounts/provider-account-actions.service';
import * as publicApi from '../../index';

describe('required auth registration without the memory curator', () => {
  afterEach(() => jest.restoreAllMocks());
  // The seed is process-wide on purpose, so a test that forgets a credential
  // in it would otherwise carry that removal into every later test here.
  afterEach(() => resetSharedAmbientEnvSeedForTests());

  function setup() {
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
    c.registerInstance(TOKENS.AUTH_SECRETS_SERVICE, {});
    c.registerInstance(SETTINGS_TOKENS.WORKSPACE_SCOPE_RESOLVER, {
      isStored: () => true,
      read: () => 'claudeCli',
    });
    c.registerInstance(SDK_TOKENS.SDK_INTERNAL_QUERY_SERVICE, {});
    // The Codex proxy reads its quota owner from the Codex account service,
    // which needs these two agent-sdk boundaries (registered by every host).
    c.registerInstance(SDK_TOKENS.SDK_PROCESS_SPAWNER, {});
    c.registerInstance(SDK_TOKENS.SDK_ADAPTER_EVENTS, {
      onAuthFileChanged: jest.fn(),
    });
    registerAuthProvidersServices(c, logger);
    // Host-specific auth boundaries are outside this registration contract.
    c.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH, {});
    return { c, logger };
  }

  it('resolves the draft verifier and its real resolver/proxy graph before optional curator setup', () => {
    const { c } = setup();
    expect(c.resolve(SDK_TOKENS.SDK_PROVIDER_AUTH_RESOLVER)).toBeInstanceOf(
      ProviderAuthResolver,
    );
    expect(
      c.resolve(AUTH_PROVIDERS_TOKENS.SDK_DRAFT_VERIFICATION),
    ).toBeInstanceOf(DraftVerificationService);
  });

  it('resolves the background target resolver before native runner registration', () => {
    const { c } = setup();
    c.registerInstance(TOKENS.SENTRY_SERVICE, {
      captureException: jest.fn(),
      captureMessage: jest.fn(),
    });
    c.registerInstance(SDK_TOKENS.SDK_CLI_DETECTOR, { findExecutable: jest.fn() });
    expect(
      c.isRegistered(SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY, true),
    ).toBe(false);
    expect(c.resolve(SDK_TOKENS.SDK_BACKGROUND_TARGET_RESOLVER)).toBeInstanceOf(
      BackgroundTargetResolver,
    );
  });

  it('registers without persistence and resolves account singletons after phased startup without reading the DB', async () => {
    const { c } = setup();
    const readDb = jest.fn(() => { throw new Error('DB must stay unopened'); });
    const connection: Pick<SqliteConnectionService, 'db' | 'dbPath'> = {
      get db() { return readDb(); }, dbPath: 'unused',
    };
    c.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, connection);
    c.registerInstance(SDK_TOKENS.SDK_CLI_DETECTOR, { findExecutable: jest.fn() });
    const admission = c.resolve<ProviderAccountAdmissionPort>(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ADMISSION);
    const actions = c.resolve<ProviderAccountActionPort>(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ACTIONS);
    expect(admission).toBeInstanceOf(ProviderAccountService);
    expect(actions).toBeInstanceOf(ProviderAccountActionsService);
    expect(c.resolve(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ADMISSION)).toBe(admission);
    expect(c.resolve(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ACTIONS)).toBe(actions);
    expect(c.resolve(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_SELECTION_READER)).toBe(admission);
    const certifier = c.resolve(ClaudeRouteCertifier);
    const loginConsole = c.resolve(ClaudeLoginConsole);
    expect(certifier).toBeInstanceOf(ClaudeRouteCertifier);
    expect(loginConsole).toBeInstanceOf(ClaudeLoginConsole);
    expect(c.resolve(ClaudeRouteCertifier)).toBe(certifier);
    expect(c.resolve(ClaudeLoginConsole)).toBe(loginConsole);
    expect(readDb).not.toHaveBeenCalled();
    const dispose = jest.spyOn(c.resolve(ProviderAccountService), 'dispose');
    const disposeActions = jest.spyOn(c.resolve(ProviderAccountActionsService), 'dispose');
    expect(c.resolve(ProviderAccountActionsService)).toBe(actions);
    await c.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(disposeActions).toHaveBeenCalledTimes(1);
  });

  it('hands out fail-closed admission when the SQL connection is not registered', async () => {
    // VS Code never registers SQLITE_CONNECTION; resolution must not throw.
    const { c } = setup();
    const admission = c.resolve<ProviderAccountAdmissionPort>(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ADMISSION);
    expect(admission).not.toBeInstanceOf(ProviderAccountService);
    expect(c.resolve(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ADMISSION)).toBe(admission);
    const lease = { reservationId: 'reservation-0001', operationId: 'operation-0001', authEpoch: 0 };
    await expect(admission.admitClaudeRoute({
      provider: 'claude', scope: 'main', selection: { kind: 'ambient' },
      operationId: 'operation-0001', runId: 'run-00001',
    })).resolves.toEqual({ code: 'unavailable-storage', summary: 'Account storage is unavailable.' });
    await expect(admission.releaseReservation({ ...lease, reason: 'cancel' }))
      .resolves.toEqual({ code: 'conflict', summary: expect.any(String) });
    await expect(admission.retainUnresolvedReservation(lease))
      .resolves.toEqual({ code: 'conflict', summary: expect.any(String) });
    const reader = c.resolve<ClaudeAccountSelectionReader>(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_SELECTION_READER);
    expect(reader).not.toBeInstanceOf(ProviderAccountService);
    expect(c.resolve(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_SELECTION_READER)).toBe(reader);
    await expect(reader.readStoredSelection('workspace', 'main')).resolves.toEqual({ profileId: null, revision: -1 });
  });

  it('returns typed busy refusals through every account port surface with an injected busy database', async () => {
    const { c } = setup();
    c.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      get db(): never { throw Object.assign(new Error('private database path'), { code: 'SQLITE_BUSY' }); },
      dbPath: 'unused',
    });
    c.registerInstance(SDK_TOKENS.SDK_CLI_DETECTOR, { findExecutable: jest.fn() });
    const admission = c.resolve<ProviderAccountAdmissionPort>(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ADMISSION);
    const actions = c.resolve<ProviderAccountActionPort>(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ACTIONS);
    const target = { provider: 'claude' as const, profileId: 'profile-0001' };
    const command = { ...target, operationId: 'operation-0001', expectedRevision: 0 };
    const results = await Promise.all([
      admission.admitClaudeRoute({ provider: 'claude', scope: 'main', selection: { kind: 'named', profileId: target.profileId },
        operationId: command.operationId, runId: 'run-00001' }),
      actions.readStatus(target), actions.startSignIn(command), actions.signOut(command), actions.cancelSignIn(command),
    ]);
    for (const result of results) expect(result).toEqual({ code: 'busy', summary: 'The account is in use or has an unresolved operation.' });
    const lease = { reservationId: 'lease-0001', operationId: command.operationId, authEpoch: 0 };
    expect(await admission.releaseReservation({ ...lease, reason: 'disposal' })).toMatchObject({ code: 'busy' });
    expect(await admission.retainUnresolvedReservation(lease)).toMatchObject({ code: 'busy' });
    await c.dispose();
  });

  it('exports the metadata facade and keeps account store and certification internals private', () => {
    expect(publicApi.ProviderAccountService).toBe(ProviderAccountService);
    for (const name of ['ProviderAccountStore', 'ProviderAccountActionsService', 'ClaudeAccountCommand',
      'resolveProviderAccountRoute', 'claudeAccountRouteCertification', 'certifyClaudeAccountEnvironment']) {
      expect(Object.prototype.hasOwnProperty.call(publicApi, name)).toBe(false);
    }
  });

  it('resolves the plan-limit services lazily, with agent-sdk tokens registered afterwards', () => {
    const { c } = setup();
    // Hosts run `registerSdkServices` after this library; register the
    // agent-sdk and platform boundaries only now to prove nothing resolved early.
    const registry = { register: jest.fn(() => jest.fn()) };
    c.registerInstance(SDK_TOKENS.SDK_SESSION_PLAN_LIMIT_REGISTRY, registry);
    c.registerInstance(SDK_TOKENS.SDK_SESSION_QUOTA_PROBE, {});
    // The owner resolver's Claude login reader needs the CLI process boundary.
    c.registerInstance(SDK_TOKENS.SDK_CLI_DETECTOR, { findExecutable: jest.fn() });
    c.registerInstance(SDK_TOKENS.SDK_PROCESS_SPAWNER, { spawn: jest.fn() });
    c.registerInstance(PLATFORM_TOKENS.STATE_STORAGE, {
      get: () => undefined,
      update: async () => undefined,
      keys: () => [],
    });

    const ledger = c.resolve<PlanLimitLedgerService>(
      AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER,
    );
    expect(ledger).toBeInstanceOf(PlanLimitLedgerService);
    expect(c.resolve(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER)).toBe(ledger);
    expect(registry.register).toHaveBeenCalledTimes(1);
    expect(
      c.resolve(AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER),
    ).toBeInstanceOf(ProviderOwnerResolver);
    expect(
      c.resolve(AUTH_PROVIDERS_TOKENS.PLAN_CREDENTIAL_SOURCE),
    ).toBeInstanceOf(PlanCredentialSource);
    const usage = c.resolve(AUTH_PROVIDERS_TOKENS.PLAN_USAGE_SERVICE);
    expect(usage).toBeInstanceOf(PlanUsageService);
    expect(c.resolve(AUTH_PROVIDERS_TOKENS.PLAN_USAGE_SERVICE)).toBe(usage);
    ledger.dispose();
  });

  it('fans the ambient-credential invalidator out to the seed and the env resolver only', () => {
    const { c } = setup();
    // Host boundaries the strategies need; not part of this contract.
    c.registerInstance(TOKENS.SENTRY_SERVICE, {
      captureException: jest.fn(),
      captureMessage: jest.fn(),
    });
    c.registerInstance(SDK_TOKENS.SDK_CLI_DETECTOR, {
      findExecutable: jest.fn(),
    });
    const seed = c.resolve<AmbientEnvSeed>(
      AUTH_PROVIDERS_TOKENS.AMBIENT_ENV_SEED,
    );
    const resolver = c.resolve<ProviderEnvResolver>(
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER,
    );
    const resolverForget = jest.spyOn(resolver, 'forgetAmbientCredential');
    const resolve = jest.spyOn(c, 'resolve');
    const invalidator = c.resolve<AmbientCredentialInvalidatorPort>(
      AUTH_PROVIDERS_TOKENS.AMBIENT_CREDENTIAL_INVALIDATOR,
    );
    expect(invalidator).toBeInstanceOf(CompositeAmbientCredentialInvalidator);
    // The seed composes every spawn path's ambient env, and the resolver
    // caches per-scope env built from it. AuthManager holds no capture of
    // its own any more (#1715, B14d), so it is not a target, and building
    // the fan-out must not construct it.
    const targets = (
      invalidator as unknown as {
        targets: readonly AmbientCredentialInvalidatorPort[];
      }
    ).targets;
    expect(targets).toEqual([seed, resolver]);
    expect(targets.some((t) => t instanceof AuthManager)).toBe(false);
    expect(resolve).not.toHaveBeenCalledWith(
      AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER,
    );
    invalidator.forgetAmbientCredential(['ANTHROPIC_API_KEY']);
    expect(seed.isForgotten('ANTHROPIC_API_KEY')).toBe(true);
    expect(resolverForget).toHaveBeenCalledWith(['ANTHROPIC_API_KEY']);
    // One instance, so the fan-out cannot be rebuilt around a stale target.
    expect(
      c.resolve(AUTH_PROVIDERS_TOKENS.AMBIENT_CREDENTIAL_INVALIDATOR),
    ).toBe(invalidator);
  });

  it('republishes the active CLI view when Anthropic tiers are applied', () => {
    const { c } = setup();
    c.registerInstance(TOKENS.SENTRY_SERVICE, {
      captureException: jest.fn(),
      captureMessage: jest.fn(),
    });
    c.registerInstance(SDK_TOKENS.SDK_CLI_DETECTOR, {
      findExecutable: jest.fn(),
    });
    const providerModels = c.resolve<ProviderModelsService>(
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS,
    );
    expect(providerModels.resolveActiveProviderId()).toBe('claude-cli');
    const resolve = jest.spyOn(c, 'resolve');
    // Before AuthManager exists, a tier apply must not make the composition
    // root resolve (and so construct) it from inside the callback.
    providerModels.applyPersistedTiers('anthropic', 'mainAgent');
    expect(resolve).not.toHaveBeenCalledWith(
      AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER,
    );
    resolve.mockRestore();

    const manager = c.resolve<AuthManager>(
      AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER,
    );
    const republish = jest.spyOn(manager, 'republishActiveAuthEnvView');
    providerModels.applyPersistedTiers('claude-cli', 'mainAgent');
    expect(republish).toHaveBeenCalled();
  });

  it('registers the ambient env seed as one already-captured singleton (#1715)', () => {
    const { c } = setup();
    const seed = c.resolve<AmbientEnvSeed>(
      AUTH_PROVIDERS_TOKENS.AMBIENT_ENV_SEED,
    );
    expect(seed).toBeInstanceOf(AmbientEnvSeed);
    // One instance, or two spawn paths would disagree about what the user's
    // own environment was.
    expect(c.resolve(AUTH_PROVIDERS_TOKENS.AMBIENT_ENV_SEED)).toBe(seed);
    // Captured at registration: everything after this point is post-capture
    // by construction, which is what makes the seed's provenance claim true.
    expect(seed.values()).toEqual(expect.any(Object));
  });

  it('invalidates the per-scope env cache when a tier mapping is applied (#1715, D-071 follow-up)', () => {
    const { c } = setup();
    c.registerInstance(TOKENS.SENTRY_SERVICE, {
      captureException: jest.fn(),
      captureMessage: jest.fn(),
    });
    c.registerInstance(SDK_TOKENS.SDK_CLI_DETECTOR, {
      findExecutable: jest.fn(),
    });
    const providerModels = c.resolve<ProviderModelsService>(
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS,
    );
    const resolver = c.resolve<ProviderEnvResolver>(
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER,
    );
    const invalidate = jest.spyOn(resolver, 'invalidate');
    providerModels.applyPersistedTiers('anthropic', 'mainAgent');
    expect(invalidate).toHaveBeenCalled();
  });

  it('registers the per-scope provider env resolver as a singleton (#1715)', () => {
    const { c } = setup();
    const resolver = c.resolve<ProviderEnvResolver>(
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER,
    );
    expect(resolver).toBeInstanceOf(ProviderEnvResolver);
    expect(c.resolve(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER)).toBe(
      resolver,
    );
  });

  it('registers every token the env resolver injects (#1715)', () => {
    // `chat-session` carries its own `providerId` (D-049), so there is no
    // reader token to register or police here.
    const { c } = setup();
    expect(() =>
      c.resolve(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER),
    ).not.toThrow();
  });

  it('preserves the resolver and proxy singletons when a host registers curator auth again', () => {
    const { c, logger } = setup();
    const resolver = c.resolve(SDK_TOKENS.SDK_PROVIDER_AUTH_RESOLVER);
    const manager = c.resolve(AUTH_PROVIDERS_TOKENS.SDK_CURATOR_PROXY_MANAGER);
    registerCuratorAuthServices(c, logger);
    expect(c.resolve(SDK_TOKENS.SDK_PROVIDER_AUTH_RESOLVER)).toBe(resolver);
    expect(c.resolve(AUTH_PROVIDERS_TOKENS.SDK_CURATOR_PROXY_MANAGER)).toBe(
      manager,
    );
  });
});
