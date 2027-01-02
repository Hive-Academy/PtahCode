import 'reflect-metadata';
import { PtahCliRegistry } from './ptah-cli-registry';

const sentinel = 'instance-key-sentinel';

function harness(providerId: string) {
  const log = jest.fn();
  const credential = jest.fn(async () => sentinel);
  const sdk = jest.fn();
  const persistence = {
    ensureMigrated: jest.fn(),
    loadConfigs: () => [
      { id: 'lane', name: 'Lane', providerId, enabled: true },
    ],
    saveConfigs: jest.fn(),
  };
  const registry = new PtahCliRegistry(
    { info: log, warn: log, error: log } as never,
    {
      getCredential: credential,
      hasProviderKey: credential,
      getProviderKey: credential,
      setProviderKey: credential,
    } as never,
    { getQueryFunction: sdk } as never,
    null as never,
    null as never,
    null as never,
    null as never,
    null as never,
    { getCachedModelIds: jest.fn() } as never,
    persistence as never,
    null as never,
    null as never,
    null as never,
    null as never,
  );
  return { registry, credential, sdk, log, persistence };
}

describe('Ptah CLI native provider exclusion', () => {
  it.each(['antigravity-cli', 'gemini-api', 'openai-codex', 'codex-api'])(
    'keeps %s visible but refuses instance credentials and SDK launches',
    async (providerId) => {
      const { registry, credential, sdk, log, persistence } =
        harness(providerId);
      expect(
        registry.getAvailableProviders().map((provider) => provider.id),
      ).not.toContain(providerId);
      const summaries = await registry.listAgents();
      expect(summaries).toMatchObject([
        {
          providerId,
          providerName: expect.stringContaining('native'),
          status: 'unconfigured',
          hasApiKey: false,
          hasStoredKey: false,
        },
      ]);
      await expect(
        registry.createAgent('new', providerId, sentinel),
      ).rejects.toThrow('native');
      await expect(registry.updateAgent('lane', {}, sentinel)).rejects.toThrow(
        'native',
      );
      await expect(registry.getProfile('lane')).resolves.toBeUndefined();
      const test = await registry.testConnection('lane');
      expect(test).toMatchObject({
        success: false,
        error: expect.stringContaining('native'),
      });
      await expect(registry.spawnAgent('lane', 'run')).rejects.toThrow(
        'native',
      );
      expect(credential).not.toHaveBeenCalled();
      expect(persistence.saveConfigs).not.toHaveBeenCalled();
      expect(sdk).not.toHaveBeenCalled();
      expect(JSON.stringify([summaries, test, log.mock.calls])).not.toContain(
        sentinel,
      );
    },
  );

  it('refuses a native selection or inherited credential on a generic instance', async () => {
    const { registry, credential, log, persistence } = harness('anthropic-api');
    await expect(
      registry.updateAgent('lane', { apiKey: sentinel } as never),
    ).rejects.toThrow('credential override');
    await expect(
      registry.updateAgent('lane', { providerId: 'codex-api' } as never),
    ).rejects.toThrow('Cannot change');
    expect(persistence.saveConfigs).not.toHaveBeenCalled();
    for (const options of [
      { nativeConnectionId: 'gemini-api' },
      Object.create({ apiKey: sentinel }),
    ]) {
      await expect(registry.spawnAgent('lane', 'run', options)).rejects.toThrow(
        'credential override',
      );
    }
    expect(credential).not.toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain(sentinel);
  });
});

describe('Ptah CLI Unsloth lanes (TASK_2027_049_93ca)', () => {
  it('offers Unsloth Studio as a lane provider and lists its lane', async () => {
    const { registry } = harness('unsloth-studio');
    expect(
      registry.getAvailableProviders().map((provider) => provider.id),
    ).toContain('unsloth-studio');
    const summaries = await registry.listAgents();
    // Not the native refusal: the lane keeps its Unsloth name and key lookup.
    expect(summaries).toMatchObject([
      { providerId: 'unsloth-studio', providerName: 'Unsloth' },
    ]);
    expect(summaries[0]?.hasStoredKey).toBeTruthy();
  });
});
