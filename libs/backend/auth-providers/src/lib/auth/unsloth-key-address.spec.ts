/**
 * Every route that takes the saved Unsloth key, with the real
 * `AuthSecretsService`: after the saved address changes, the key reaches no
 * env and no request. Without a saved key, a token of the user's shell is
 * never used for Unsloth.
 */
import 'reflect-metadata';
import axios from 'axios';
import { AmbientEnvSeed, composeChildEnv } from '@ptah-extension/agent-sdk';
import {
  AuthSecretsService,
  type ConfigManager,
  type Logger,
} from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockConfigManager } from '@ptah-extension/vscode-core/testing';
import { ProviderModelsService } from '../provider-models.service';
import type { ActiveProviderResolver } from './active-provider-resolver';
import { ProviderAuthResolver } from './provider-auth-resolver';
import { ProviderEnvResolver } from './provider-env-resolver';
import { ApiKeyStrategy } from './strategies/api-key.strategy';
import { WorkspaceProviderProfileResolver } from './workspace-provider-profile-resolver';

const ID = 'unsloth-studio';
const URL_KEY = `provider.${ID}.baseUrl`;
const SLOT = `ptah.auth.provider.${ID}`;
const HOME = 'http://127.0.0.1:8888';
const OTHER = 'http://127.0.0.1:9999';
const FAKE = 'fake words only';
const REENTER = /enter .*key again/i;

function setup(
  values: Record<string, unknown> = {},
  saved: Record<string, string> = { [SLOT]: FAKE },
) {
  const stored = new Map(Object.entries(saved));
  const logger = createMockLogger() as unknown as Logger;
  const config = createMockConfigManager({ values });
  const configManager = config as unknown as ConfigManager;
  const secrets = new AuthSecretsService(
    {
      secrets: {
        get: async (key: string) => stored.get(key),
        store: async (key: string, value: string) => {
          stored.set(key, value);
        },
        delete: async (key: string) => {
          stored.delete(key);
        },
      },
    } as unknown as ConstructorParameters<typeof AuthSecretsService>[0],
    logger,
    configManager,
  );
  const active = {
    resolveActiveAuth: () => ({
      providerId: 'anthropic',
      authMethod: 'apiKey',
    }),
  } as unknown as ActiveProviderResolver;
  const models = new ProviderModelsService(logger, configManager, active);
  const strategy = new ApiKeyStrategy(
    logger,
    configManager,
    secrets,
    models,
    [],
    {} as never,
  );
  const oneShot = new ProviderAuthResolver(
    logger,
    configManager,
    secrets,
    models,
    {} as never,
    {} as never,
    { retryAfterMs: () => 0 } as never,
  );
  const scoped = () =>
    new ProviderEnvResolver(
      logger,
      configManager,
      secrets,
      models,
      {} as never,
      {} as never,
      { retryAfterMs: () => 0 } as never,
      [],
    );
  const profiles = new WorkspaceProviderProfileResolver(
    logger,
    configManager,
    secrets,
    models,
    { resolve: (model: string) => model } as never,
    active,
    {} as never,
    {} as never,
    {} as never,
    { read: jest.fn() },
  );
  return {
    config,
    secrets,
    strategy,
    configure: (id = ID, envSnapshot = {}) =>
      strategy.configure({ providerId: id, envSnapshot }),
    oneShot: (id = ID) => oneShot.resolve(id),
    scoped: (id = ID) =>
      scoped().resolve({ kind: 'lane', laneId: 'lane', providerId: id }),
    profile: () =>
      profiles.buildSetupProfile(
        { authMethod: 'thirdParty', providerId: ID },
        '/work',
        'local-model',
      ),
    list: async (id = ID) =>
      models.fetchModels(id, (await secrets.getProviderKey(id)) ?? null),
  };
}

describe('the saved Unsloth key after the address changed', () => {
  const get = jest.spyOn(axios, 'get');
  beforeEach(() => {
    get.mockReset();
    get.mockResolvedValue({ data: { data: [{ id: 'local-model' }] } });
  });
  afterAll(() => get.mockRestore());

  it('reaches no chat env and leaves the provider not configured', async () => {
    const h = setup();
    expect((await h.configure()).providerEnv).toMatchObject({
      ANTHROPIC_BASE_URL: HOME,
      ANTHROPIC_AUTH_TOKEN: FAKE,
    });
    get.mockClear();
    await h.config.set(URL_KEY, OTHER);
    const refused = await h.configure();
    expect(refused.configured).toBe(false);
    expect(refused.providerEnv).toBeUndefined();
    expect(refused.errorMessage).toMatch(REENTER);
    expect(JSON.stringify(refused)).not.toContain(FAKE);
    expect(get).not.toHaveBeenCalled();
  });

  it('reaches no one-shot, lane or workspace env', async () => {
    const h = setup();
    expect((await h.oneShot())?.env).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: FAKE,
    });
    expect(JSON.stringify(await h.profile())).toContain(FAKE);

    await h.config.set(URL_KEY, OTHER);
    await expect(h.oneShot()).rejects.toThrow(REENTER);
    await expect(h.scoped()).rejects.toThrow(REENTER);
    expect(JSON.stringify(await h.profile())).not.toContain(FAKE);
  });

  it('reaches no model list request', async () => {
    const h = setup();
    expect((await h.list()).models).toHaveLength(1);
    get.mockClear();
    await h.config.set(URL_KEY, OTHER);
    expect(await h.list()).toMatchObject({
      models: [],
      failureReason: 'no-key',
    });
    expect(get).not.toHaveBeenCalled();
  });

  it('works for the new address when the user enters it again', async () => {
    const h = setup();
    await h.configure();
    await h.config.set(URL_KEY, OTHER);
    await h.secrets.setProviderKey(ID, FAKE);
    const pair = { ANTHROPIC_BASE_URL: OTHER, ANTHROPIC_AUTH_TOKEN: FAKE };
    expect((await h.configure()).providerEnv).toMatchObject(pair);
    expect((await h.oneShot())?.env).toMatchObject(pair);
    expect((await h.scoped()).vars).toMatchObject(pair);
    get.mockClear();
    await h.list();
    expect(get.mock.calls.every(([url]) => url.startsWith(OTHER))).toBe(true);
  });

  it('stays with the custom entry that owned the id before', async () => {
    const h = setup({
      'provider.custom.entries': [
        { id: ID, name: 'Mine', baseUrl: 'http://10.0.0.5:1234/v1' },
      ],
    });
    expect((await h.configure()).configured).toBe(false);
    await expect(h.oneShot()).rejects.toThrow(REENTER);
    await h.list();
    expect(get).not.toHaveBeenCalled();
  });

  it('does not pair a key with an address that was read before it', async () => {
    const h = setup({ [URL_KEY]: HOME });
    const read = h.secrets.getProviderKey.bind(h.secrets);
    await read(ID);
    for (const run of [() => h.configure(), h.profile]) {
      await h.config.set(URL_KEY, OTHER);
      // The address goes back while the key is read.
      jest.spyOn(h.secrets, 'getProviderKey').mockImplementationOnce((id) => {
        void h.config.set(URL_KEY, HOME);
        return read(id);
      });
      const text = JSON.stringify(await run());
      expect(text).toContain(FAKE);
      expect(text).not.toContain(OTHER);
    }
  });

  it('does not change another provider with a moved address', async () => {
    const h = setup({}, { 'ptah.auth.provider.z-ai': FAKE });
    await h.configure('z-ai');
    await h.config.set('provider.z-ai.baseUrl', OTHER);
    const pair = { ANTHROPIC_BASE_URL: OTHER, ANTHROPIC_AUTH_TOKEN: FAKE };
    expect((await h.configure('z-ai')).providerEnv).toMatchObject(pair);
    expect((await h.oneShot('z-ai'))?.env).toMatchObject(pair);
    expect((await h.scoped('z-ai')).vars).toMatchObject(pair);
  });
});

describe('a shell token without a saved Unsloth key', () => {
  const AMBIENT = 'shell words of another service';
  const shell = {
    ANTHROPIC_AUTH_TOKEN: AMBIENT,
    ANTHROPIC_API_KEY: AMBIENT,
  };
  const get = jest.spyOn(axios, 'get');
  const original = { ...process.env };
  beforeEach(() => {
    get.mockReset();
    get.mockResolvedValue({ data: { data: [{ id: 'local-model' }] } });
    Object.assign(process.env, shell);
  });
  afterEach(() => {
    process.env = { ...original };
  });
  afterAll(() => get.mockRestore());

  it.each([HOME, OTHER])('does not configure chat for %s', async (url) => {
    const h = setup({ [URL_KEY]: url }, {});
    const refused = await h.configure(ID, shell);
    expect(refused.configured).toBe(false);
    expect(refused.providerEnv).toBeUndefined();
    expect(refused.errorMessage).toContain('No API key configured');
    expect(JSON.stringify(refused)).not.toContain(AMBIENT);
    expect(get).not.toHaveBeenCalled();
  });

  it('reaches no one-shot, lane or workspace env and no model list', async () => {
    const h = setup({}, {});
    await expect(h.oneShot()).rejects.toThrow(/not configured/);
    await expect(h.scoped()).rejects.toThrow(/not configured/);
    expect(await h.profile()).toMatchObject({ ok: false });
    expect(await h.secrets.hasProviderKey(ID)).toBe(false);
    expect(await h.list()).toMatchObject({
      models: [],
      failureReason: 'no-key',
    });
    expect(get).not.toHaveBeenCalled();
  });

  it('stays out of the child env when a Studio key is saved', async () => {
    const h = setup();
    expect((await h.configure(ID, shell)).providerEnv).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: FAKE,
    });
    const child = composeChildEnv(
      shell,
      new AmbientEnvSeed(shell),
      await h.scoped(),
    );
    expect(child).toMatchObject({
      ANTHROPIC_BASE_URL: HOME,
      ANTHROPIC_AUTH_TOKEN: FAKE,
    });
    expect(JSON.stringify(child)).not.toContain(AMBIENT);
    expect(JSON.stringify((await h.oneShot())?.env)).not.toContain(AMBIENT);
    expect(JSON.stringify(await h.profile())).not.toContain(AMBIENT);
  });

  it('still configures another provider with an env fallback', async () => {
    const h = setup({}, {});
    expect(await h.configure('z-ai', shell)).toMatchObject({
      configured: true,
      providerEnv: { ANTHROPIC_AUTH_TOKEN: AMBIENT },
    });
  });
});
