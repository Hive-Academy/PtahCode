import 'reflect-metadata';
import { RemoteCallerRefusal } from '@ptah-extension/vscode-core';
import { runWithRpcSource, type RpcSource } from './rpc-caller-context';
import {
  ADDRESS_DESKTOP_ONLY,
  AGENT_KEY_USES_ADDRESS,
  assertRemoteAddressProvider,
  checkRemoteAddressChange,
  customEntryAddressChanged,
  NEW_ADDRESS_NEEDS_KEY,
} from './remote-address-change';

const remote: RpcSource = { kind: 'remote', deviceId: 'd', clientId: 'c' };
const desktop: RpcSource = { kind: 'desktop' };

function check(
  source: RpcSource,
  keys: Record<string, string>,
  input: {
    providerId?: string;
    apiKey?: string;
    agents?: unknown;
    reset?: boolean;
  } = {},
) {
  return runWithRpcSource(source, () =>
    checkRemoteAddressChange({
      providerId: input.providerId ?? 'openrouter',
      apiKey: input.apiKey,
      secrets: { getProviderKey: async (id) => keys[id] },
      config: { get: <T>() => input.agents as T },
      reset: input.reset,
    }),
  );
}

describe('checkRemoteAddressChange', () => {
  it.each([undefined, '', '  '])(
    'refuses a device without a key (%j)',
    (apiKey) =>
      expect(
        check(remote, { openrouter: 'saved' }, { apiKey }),
      ).rejects.toThrow(new RemoteCallerRefusal(NEW_ADDRESS_NEEDS_KEY)),
  );
  it('accepts a device with a new key and drops the saved one', () =>
    expect(
      check(remote, { openrouter: 'saved' }, { apiKey: 'new' }),
    ).resolves.toBe(true));
  it('leaves the desktop unchanged', () =>
    expect(check(desktop, { openrouter: 'saved' })).resolves.toBe(false));
  it('refuses when a CLI agent holds its own key for the provider', () =>
    expect(
      check(
        remote,
        { 'ptahCli.a1': 'own' },
        {
          apiKey: 'new',
          agents: [null, { id: 'a1', providerId: 'openrouter' }],
        },
      ),
    ).rejects.toThrow(AGENT_KEY_USES_ADDRESS));
  it('needs a key for a new address of a key provider, but not for a reset without a saved key', async () => {
    await expect(check(remote, {})).rejects.toThrow(NEW_ADDRESS_NEEDS_KEY);
    await expect(check(remote, {}, { reset: true })).resolves.toBe(true);
    await expect(
      check(remote, { openrouter: 'saved' }, { reset: true }),
    ).rejects.toThrow(NEW_ADDRESS_NEEDS_KEY);
  });
  it('needs no key for a local provider without a saved key', async () => {
    await expect(check(remote, {}, { providerId: 'ollama' })).resolves.toBe(
      true,
    );
    await expect(
      check(
        remote,
        { 'ollama-cloud': 'saved' },
        { providerId: 'ollama-cloud' },
      ),
    ).rejects.toThrow(NEW_ADDRESS_NEEDS_KEY);
  });
});

describe('assertRemoteAddressProvider', () => {
  const assertAs = (source: RpcSource, id: string) =>
    runWithRpcSource(source, async () => assertRemoteAddressProvider(id));
  it.each(['openai-codex', 'claude-cli', 'anthropic', 'unknown-id'])(
    'keeps the address of %s on the desktop',
    async (id) => {
      await expect(assertAs(remote, id)).rejects.toThrow(ADDRESS_DESKTOP_ONLY);
      await expect(assertAs(desktop, id)).resolves.toBeUndefined();
    },
  );
  it('accepts a provider with an API key', () =>
    expect(assertAs(remote, 'openrouter')).resolves.toBeUndefined());
});

describe('customEntryAddressChanged', () => {
  const current = {
    baseUrl: 'https://a.test',
    modelsEndpoint: 'https://a.test/m',
  };
  it.each([
    [{ baseUrl: 'https://b.test' }, true],
    [{ modelsEndpoint: 'https://b.test/m' }, true],
    [{ baseUrl: 'https://a.test', name: 'New' }, false],
    [{ modelsEndpoint: null }, false],
  ])('%j -> %s', (changes, expected) =>
    expect(customEntryAddressChanged(current, changes)).toBe(expected),
  );
});
