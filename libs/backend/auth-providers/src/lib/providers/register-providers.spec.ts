import 'reflect-metadata';
import { resolve } from 'node:path';
import { CodexAccountProbe } from '@ptah-extension/codex-runtime';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { NativeApiKeyAccess } from '../auth/native-api-key-access';
import { container } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockAuthSecretsService } from '@ptah-extension/vscode-core/testing';
import { CodexHomeAuthService } from './codex/codex-home-auth.service';
import { AUTH_PROVIDERS_TOKENS as T } from '../di/tokens';
import type { ApiKeyProxyBinding } from '../auth/auth-strategy.types';
import { OpenCodeAuthService, OpenCodeTranslationProxy } from './opencode';
import { registerProviders } from './register-providers';

describe('registerProviders OpenCode bindings', () => {
  it('binds the registered Codex owner to global consent and native slot status', async () => {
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
    expect(await owner.admit(home, 'codex-api')).toBe(true);
    expect(status).toHaveBeenCalledWith('codex-api');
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
