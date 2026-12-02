import {
  createEvent,
  type ISecretStorage,
  type SecretChangeEvent,
} from '@ptah-extension/platform-core';
import { MachineTokenStore } from './machine-token-store';

const LEGACY_KEY = 'remote-machine:machine-1:token';
const PREFERRED = 'keyring-preferred';
const REQUIRED = 'keyring-required';

function fixture() {
  const values = new Map([[LEGACY_KEY, 'prior-token']]);
  const [onDidChange] = createEvent<SecretChangeEvent>();
  const secrets = {
    get: jest.fn(async (key: string) => values.get(key)),
    store: jest.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
    delete: jest.fn(async (key: string) => {
      values.delete(key);
    }),
    onDidChange,
  } satisfies ISecretStorage;
  return { secrets, values };
}

function protectedFixture() {
  const { secrets, values } = fixture();
  const provider = {
    ...secrets,
    getStorageBackend: jest.fn<
      ReturnType<NonNullable<ISecretStorage['getStorageBackend']>>,
      []
    >(() => 'protected'),
    getValueProtection: jest.fn<
      ReturnType<NonNullable<ISecretStorage['getValueProtection']>>,
      [string]
    >((key) => (values.has(key) ? 'protected' : 'missing')),
    storeProtected: jest.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
  } satisfies ISecretStorage;
  return { provider, values, tokens: new MachineTokenStore(provider) };
}

it('resolves the exact legacy key with a provider implementing only the generic contract', async () => {
  const { secrets } = fixture();
  const tokens = new MachineTokenStore(secrets);

  await expect(tokens.get('machine-1')).resolves.toBe('prior-token');
  expect(secrets.get).toHaveBeenCalledWith(LEGACY_KEY);
  expect(tokens.inspect('machine-1')).toEqual({
    backend: 'unknown',
    protection: 'unknown',
  });
  expect(tokens.preflight(REQUIRED).status).toBe('blocked');
  await expect(tokens.get('machine-1', REQUIRED)).rejects.toThrow(
    'unavailable',
  );
  await expect(tokens.set('machine-1', 'next-token')).rejects.toThrow(
    'requires acknowledgment',
  );
  expect(secrets.store).not.toHaveBeenCalled();
  expect(tokens.warning()).toMatch(/plain text/);
  await tokens.set('machine-1', 'next-token', PREFERRED, true);
  expect(secrets.store).toHaveBeenCalledWith(LEGACY_KEY, 'next-token');
  await tokens.delete('machine-1');
  expect(secrets.delete).toHaveBeenCalledWith(LEGACY_KEY);
});

it.each(['unavailable', 'basic_text', 'unknown'] as const)(
  'blocks required storage and requires preferred acknowledgment for %s',
  async (backend) => {
    const { provider, tokens } = protectedFixture();
    provider.getStorageBackend.mockReturnValue(backend);
    expect(tokens.preflight(REQUIRED)).toEqual({ backend, status: 'blocked' });
    expect(tokens.preflight(PREFERRED)).toEqual({
      backend,
      status: 'acknowledgment-required',
    });
    await expect(tokens.get('machine-1', REQUIRED)).rejects.toThrow(
      'unavailable',
    );
    expect(provider.get).not.toHaveBeenCalled();

    await expect(
      tokens.stage('machine-1', 'slot-a', 'next-token', REQUIRED, true),
    ).rejects.toThrow('unavailable');
    await expect(
      tokens.stage('machine-1', 'slot-a', 'next-token', PREFERRED),
    ).rejects.toThrow('requires acknowledgment');
    expect(provider.store).not.toHaveBeenCalled();
    expect(provider.storeProtected).not.toHaveBeenCalled();

    await tokens.stage('machine-1', 'slot-a', 'next-token', PREFERRED, true);
    await expect(tokens.get('machine-1', PREFERRED, 'slot-a')).resolves.toBe(
      'next-token',
    );
  },
);

it.each(['plaintext', 'unknown'] as const)(
  'allows legacy migration but rejects a %s entry under required policy even with a keyring',
  async (protection) => {
    const { provider, tokens } = protectedFixture();
    provider.getValueProtection.mockReturnValue(protection);

    expect(tokens.inspect('machine-1')).toEqual({
      backend: 'protected',
      protection,
    });
    await expect(tokens.get('machine-1', REQUIRED)).rejects.toThrow(
      'protection could not be verified',
    );
    expect(provider.get).not.toHaveBeenCalled();
    await expect(tokens.get('machine-1', PREFERRED)).resolves.toBe(
      'prior-token',
    );
  },
);

it('rechecks backend capability after preflight and never falls back after a protected write fails', async () => {
  const { provider, tokens } = protectedFixture();
  expect(tokens.preflight(REQUIRED).status).toBe('protected');
  provider.getStorageBackend.mockReturnValue('unavailable');
  await expect(
    tokens.stage('machine-1', 'slot-a', 'next-token', REQUIRED),
  ).rejects.toThrow('unavailable');
  expect(provider.storeProtected).not.toHaveBeenCalled();

  provider.getStorageBackend.mockReturnValue('protected');
  provider.storeProtected.mockRejectedValue(new Error('Keyring disappeared'));
  await expect(
    tokens.stage('machine-1', 'slot-a', 'next-token', PREFERRED, true),
  ).rejects.toThrow('Machine credential write failed');
  expect(provider.storeProtected).toHaveBeenCalledTimes(1);
  expect(provider.store).not.toHaveBeenCalled();
});

it('isolates staged credentials by machine and slot and cleans up only the specified slot', async () => {
  const { provider, tokens } = protectedFixture();
  await tokens.stage('machine-1', 'slot-a', 'next-token', REQUIRED);
  await tokens.stage('machine-1', 'slot-b', 'other-token', REQUIRED);
  await tokens.stage('machine-2', 'slot-a', 'second-machine-token', REQUIRED);

  await expect(tokens.get('machine-1', REQUIRED)).resolves.toBe('prior-token');
  await expect(tokens.get('machine-1', REQUIRED, 'slot-a')).resolves.toBe(
    'next-token',
  );
  expect(tokens.inspect('machine-1', 'slot-a').protection).toBe('protected');
  await tokens.deletePending('machine-1', 'slot-a');
  expect(provider.delete).not.toHaveBeenCalledWith(LEGACY_KEY);
  expect(tokens.inspect('machine-1', 'slot-a').protection).toBe('missing');
  await expect(
    tokens.get('machine-1', REQUIRED, 'slot-a'),
  ).resolves.toBeUndefined();
  await expect(tokens.get('machine-1', REQUIRED)).resolves.toBe('prior-token');
  await expect(tokens.get('machine-1', REQUIRED, 'slot-b')).resolves.toBe(
    'other-token',
  );
  await expect(tokens.get('machine-2', REQUIRED, 'slot-a')).resolves.toBe(
    'second-machine-token',
  );
});

it('allows cleanup of a staged write that fails after touching its slot', async () => {
  const { provider, values, tokens } = protectedFixture();
  provider.storeProtected.mockImplementationOnce(async (key, value) => {
    values.set(key, value);
    throw new Error('Persistence failed');
  });

  await expect(
    tokens.stage('machine-1', 'slot-a', 'next-token', REQUIRED),
  ).rejects.toThrow('Machine credential write failed');
  await tokens.deletePending('machine-1', 'slot-a');
  expect([...values.keys()]).toEqual([LEGACY_KEY]);
  await expect(tokens.get('machine-1', REQUIRED)).resolves.toBe('prior-token');
});
