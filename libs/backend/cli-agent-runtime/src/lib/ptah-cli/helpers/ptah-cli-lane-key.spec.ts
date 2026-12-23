import { readPtahCliLaneKey } from './ptah-cli-lane-key';

function secrets(slots: Record<string, string>, shared?: string) {
  return {
    getProviderKey: jest.fn(async (slot: string) => slots[slot]),
    getCredential: jest.fn(async () => shared),
  };
}

describe('readPtahCliLaneKey', () => {
  const cloud = { id: 'a1', providerId: 'ollama-cloud', credentialSource: 'instance' } as const;

  it("prefers the Ollama Cloud lane's own key", async () => {
    const store = secrets({ 'ptahCli.a1': 'own', 'ollama-cloud': 'main' });
    await expect(readPtahCliLaneKey(store, cloud)).resolves.toBe('own');
  });

  it.each([undefined, '  ', 'ollama'])(
    'uses the main Ollama Cloud key when the lane slot holds %p',
    async (own) => {
      const store = secrets({ ...(own !== undefined && { 'ptahCli.a1': own }), 'ollama-cloud': 'main' });
      await expect(readPtahCliLaneKey(store, cloud)).resolves.toBe('main');
    },
  );

  it.each<Record<string, string>>([{}, { 'ollama-cloud': 'ollama' }])(
    'returns null for a daemon sign-in setup with no real key',
    async (slots) => {
      await expect(readPtahCliLaneKey(secrets(slots), cloud)).resolves.toBeNull();
    },
  );

  it('does not read the main key when a custom cloud URL is set', async () => {
    const store = secrets({ 'ollama-cloud': 'main' });
    await expect(readPtahCliLaneKey(store, cloud, 'https://gateway.example')).resolves.toBeNull();
    expect(store.getProviderKey.mock.calls).toEqual([['ptahCli.a1']]);
  });

  it('never lends a provider key to a lane of another provider', async () => {
    const store = secrets({ openrouter: 'main', 'ollama-cloud': 'main' });
    await expect(
      readPtahCliLaneKey(store, { id: 'a1', providerId: 'openrouter' }),
    ).resolves.toBeNull();
    expect(store.getProviderKey.mock.calls).toEqual([['ptahCli.a1']]);
  });

  it('reads the host API key for a shared-connection Claude API lane', async () => {
    const store = secrets({ 'ptahCli.a1': 'own' }, 'host');
    await expect(
      readPtahCliLaneKey(store, {
        id: 'a1', providerId: 'anthropic-api', credentialSource: 'shared-connection',
      }),
    ).resolves.toBe('host');
    expect(store.getProviderKey).not.toHaveBeenCalled();
  });
});
