import 'reflect-metadata';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { CodexAccountProbe } from '@ptah-extension/codex-runtime';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { NativeApiKeyAccess } from '../auth/native-api-key-access';
import { container } from 'tsyringe';
import {
  CodexUsageScopeRepository,
  PERSISTENCE_TOKENS,
} from '@ptah-extension/persistence-sqlite';
import { TOKENS } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockAuthSecretsService } from '@ptah-extension/vscode-core/testing';
import { CodexHomeAuthService } from './codex/codex-home-auth.service';
import { CodexHomeCoordinator } from './codex/codex-home-coordinator';
import { CodexHomeRegistry } from './codex/codex-home-registry';
import { CodexUsageRefResolver } from './codex/codex-usage-ref.resolver';
import { ProviderAccountStore } from '../accounts/provider-account.store';
import { AUTH_PROVIDERS_TOKENS as T } from '../di/tokens';
import type { ApiKeyProxyBinding } from '../auth/auth-strategy.types';
import { OpenCodeAuthService, OpenCodeTranslationProxy } from './opencode';
import { registerProviders } from './register-providers';

describe('registerProviders Codex home coordination', () => {
  it('registers and resolves lazy coordination and usage singletons without an account store', async () => {
    const home = mkdtempSync(join(os.tmpdir(), 'codex-provider-registration-'));
    const homedir = jest.spyOn(os, 'homedir').mockReturnValue(home);
    try {
      const c = container.createChildContainer();
      c.registerInstance<Pick<CodexUsageScopeRepository, 'claimLegacyScope'>>(
        CodexUsageScopeRepository,
        {
          claimLegacyScope: jest.fn().mockResolvedValue({ legacyOwner: true }),
        },
      );

      registerProviders(c);
      expect(homedir).not.toHaveBeenCalled();
      expect(c.isRegistered(ProviderAccountStore, true)).toBe(false);
      expect(T.SDK_CODEX_HOME_COORDINATOR).toBe(
        Symbol.for('SdkCodexHomeCoordinator'),
      );
      const coordinator = c.resolve(T.SDK_CODEX_HOME_COORDINATOR);
      expect(coordinator).toBeInstanceOf(CodexHomeCoordinator);
      expect(c.resolve(T.SDK_CODEX_HOME_COORDINATOR)).toBe(coordinator);
      expect(existsSync(join(home, '.ptah'))).toBe(false);
      const registry = c.resolve(T.SDK_CODEX_HOME_REGISTRY);
      expect(registry).toBeInstanceOf(CodexHomeRegistry);
      expect(c.resolve(T.SDK_CODEX_HOME_REGISTRY)).toBe(registry);
      const resolver = c.resolve(CodexUsageRefResolver);
      expect(c.resolve(CodexUsageRefResolver)).toBe(resolver);
      await expect(
        resolver.resolve({ routeFingerprint: 'fingerprint', profileId: null }),
      ).resolves.toBe('ambient');
    } finally {
      homedir.mockRestore();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    'preserves a host coordinator and gives it to the registry (inherited=%s)',
    (inherited) => {
      const parent = container.createChildContainer();
      const c = inherited ? parent.createChildContainer() : parent;
      const coordinator = { currentEpoch: jest.fn().mockReturnValue(7) };
      parent.registerInstance(T.SDK_CODEX_HOME_COORDINATOR, coordinator);
      registerProviders(c);
      expect(c.resolve(T.SDK_CODEX_HOME_COORDINATOR)).toBe(coordinator);
      const registry = c.resolve<CodexHomeRegistry>(T.SDK_CODEX_HOME_REGISTRY);
      expect(registry.currentEpoch('fingerprint')).toBe(7);
      expect(coordinator.currentEpoch).toHaveBeenCalledWith('fingerprint');
    },
  );

  it('looks up the optional account store when the registry is first resolved', () => {
    const c = container.createChildContainer();
    registerProviders(c);
    const store = { find: jest.fn() };
    c.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {});
    c.registerInstance<Pick<ProviderAccountStore, 'find'>>(
      ProviderAccountStore,
      store,
    );
    const registry = c.resolve<CodexHomeRegistry>(T.SDK_CODEX_HOME_REGISTRY);
    expect(() =>
      registry.resolve({
        kind: 'named',
        provider: 'openai-codex',
        profileId: 'profile',
      }),
    ).toThrow(expect.objectContaining({ code: 'missing-profile' }));
    expect(store.find).toHaveBeenCalledWith('profile', 'openai-codex');
  });

  it('uses no-store mode when the account store class is registered without SQLite', () => {
    const c = container.createChildContainer();
    c.register(ProviderAccountStore, { useClass: ProviderAccountStore });
    expect(c.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true)).toBe(
      false,
    );
    registerProviders(c);

    const registry = c.resolve<CodexHomeRegistry>(T.SDK_CODEX_HOME_REGISTRY);
    expect(() =>
      registry.resolve({
        kind: 'named',
        provider: 'openai-codex',
        profileId: 'profile',
      }),
    ).toThrow(expect.objectContaining({ code: 'named-unavailable' }));
  });

  it('preserves host registry and usage resolver bindings', () => {
    const parent = container.createChildContainer();
    const registry = { currentEpoch: jest.fn() };
    const resolver = { resolve: jest.fn() };
    parent.registerInstance(T.SDK_CODEX_HOME_REGISTRY, registry);
    parent.registerInstance<Pick<CodexUsageRefResolver, 'resolve'>>(
      CodexUsageRefResolver,
      resolver,
    );
    const c = parent.createChildContainer();
    registerProviders(c);
    expect(c.resolve(T.SDK_CODEX_HOME_REGISTRY)).toBe(registry);
    expect(c.resolve(CodexUsageRefResolver)).toBe(resolver);
  });
});

describe('registerProviders OpenCode bindings', () => {
  it('reads native slot status but never admits Codex API through legacy home consent', async () => {
    const c = container.createChildContainer();
    const home = resolve('registered-home');
    const probe = new CodexAccountProbe(jest.fn());
    jest.spyOn(probe, 'probe').mockResolvedValue({
      status: 'signed-in', account: { type: 'apiKey' }, source: 'provider-cli', checkedAt: 1,
    });
    c.registerInstance(CodexAccountProbe, probe);
    const keys = new NativeApiKeyAccess(createMockAuthSecretsService());
    const status = jest.spyOn(keys, 'status').mockResolvedValue({ status: 'missing' });
    c.registerInstance(NativeApiKeyAccess, keys);
    const data = new Map<string, unknown>();
    c.registerInstance(PLATFORM_TOKENS.STATE_STORAGE, {
      get: (key: string) => data.get(key),
      update: async (key: string, value: unknown) => { data.set(key, value); },
      keys: () => [...data.keys()],
    });
    registerProviders(c);
    const owner = c.resolve<CodexHomeAuthService>(T.SDK_CODEX_HOME_AUTH);
    const snapshot = await owner.snapshot(home);
    expect(await owner.transition(home, snapshot.revision, 'confirm')).toBe(true);
    expect(data.has('codex.connectionActivation.v1')).toBe(true);
    expect(status).toHaveBeenCalledWith('codex-api');
    status.mockClear();
    expect(await owner.admit(home, 'codex-api')).toBe(false);
    expect(status).not.toHaveBeenCalled();
    expect(await owner.admit(home, 'openai-codex')).toBe(false);
  });

  it('registers the same per-container Codex auth owner and a nullable usage client', () => {
    const c = container.createChildContainer();
    registerProviders(c);
    const owner = c.resolve(T.SDK_CODEX_HOME_AUTH);
    expect(owner).toBeInstanceOf(CodexHomeAuthService);
    expect(c.resolve(T.SDK_CODEX_HOME_AUTH)).toBe(owner);
    expect(c.resolve(T.SDK_CODEX_USAGE_CLIENT)).toBeNull();
    expect(T.SDK_CODEX_HOME_AUTH).toBe(Symbol.for('SdkCodexHomeAuth'));
    expect(T.SDK_CODEX_USAGE_CLIENT).toBe(Symbol.for('SdkCodexUsageClient'));
  });

  it.each([false, true])(
    'preserves a composition usage binding inherited=%s',
    (inherited) => {
      const parent = container.createChildContainer();
      const c = inherited ? parent.createChildContainer() : parent;
      const client = { read: jest.fn() };
      parent.registerInstance(T.SDK_CODEX_USAGE_CLIENT, client);
      registerProviders(c);
      expect(c.resolve(T.SDK_CODEX_USAGE_CLIENT)).toBe(client);
    },
  );

  it('resolves four cached proxy bindings and separate subscription auth without starting servers', async () => {
    const c = container.createChildContainer();
    c.registerInstance(TOKENS.LOGGER, createMockLogger());
    c.registerInstance(
      TOKENS.AUTH_SECRETS_SERVICE,
      createMockAuthSecretsService({
        providerKeys: { 'opencode-zen': 'zen-key', 'opencode-go': 'go-key' },
      }),
    );
    registerProviders(c);
    const bindings = c.resolve<readonly ApiKeyProxyBinding[]>(
      T.SDK_API_KEY_PROXY_BINDINGS,
    );
    expect(c.resolve(T.SDK_API_KEY_PROXY_BINDINGS)).toBe(bindings);
    expect(bindings.map((b) => b.providerId)).toEqual([
      'openrouter',
      'sakana',
      'opencode-zen',
      'opencode-go',
    ]);
    const zen = c.resolve<OpenCodeTranslationProxy>(T.SDK_OPENCODE_ZEN_PROXY);
    const go = c.resolve<OpenCodeTranslationProxy>(T.SDK_OPENCODE_GO_PROXY);
    expect(zen).not.toBe(go);
    expect(c.resolve(T.SDK_OPENCODE_ZEN_PROXY)).toBe(zen);
    expect(c.resolve(T.SDK_OPENCODE_GO_PROXY)).toBe(go);
    const zenAuth = c.resolve<OpenCodeAuthService>(T.SDK_OPENCODE_ZEN_AUTH);
    const goAuth = c.resolve<OpenCodeAuthService>(T.SDK_OPENCODE_GO_AUTH);
    expect(zenAuth).not.toBe(goAuth);
    expect(c.resolve(T.SDK_OPENCODE_ZEN_AUTH)).toBe(zenAuth);
    expect(c.resolve(T.SDK_OPENCODE_GO_AUTH)).toBe(goAuth);
    expect(await zenAuth.getApiKey()).toBe('zen-key');
    expect(await goAuth.getApiKey()).toBe('go-key');
    for (const binding of bindings)
      expect(binding.proxy.isRunning()).toBe(false);
    expect(bindings[0].proxy).toBe(c.resolve(T.SDK_OPENROUTER_PROXY));
    expect(bindings[1].proxy).toBe(c.resolve(T.SDK_SAKANA_PROXY));
    expect(bindings[2]).toMatchObject({
      proxy: zen,
      placeholder: 'opencode-proxy-token',
    });
    expect(bindings[3]).toMatchObject({
      proxy: go,
      placeholder: 'opencode-proxy-token',
    });
  });

  it('uses stable Symbol.for tokens', () => {
    expect(T.SDK_OPENCODE_ZEN_AUTH).toBe(Symbol.for('SdkOpenCodeZenAuth'));
    expect(T.SDK_OPENCODE_GO_AUTH).toBe(Symbol.for('SdkOpenCodeGoAuth'));
    expect(T.SDK_OPENCODE_ZEN_PROXY).toBe(Symbol.for('SdkOpenCodeZenProxy'));
    expect(T.SDK_OPENCODE_GO_PROXY).toBe(Symbol.for('SdkOpenCodeGoProxy'));
    expect(T.SDK_API_KEY_PROXY_BINDINGS).toBe(
      Symbol.for('SdkApiKeyProxyBindings'),
    );
  });
});
