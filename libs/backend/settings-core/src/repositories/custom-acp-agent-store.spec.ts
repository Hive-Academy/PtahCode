import type {
  IDisposable,
  ISecretStorage,
} from '@ptah-extension/platform-core';
import {
  clearCustomProviderEntries,
  CUSTOM_ACP_ENTRIES_SETTING_KEY as KEY,
  customAcpSecretKey,
  getAnthropicProvider,
  setCustomAcpAgentEntries,
  setCustomProviderEntries,
  type CustomAcpAgentEntryInput,
} from '@ptah-extension/shared';

import type { ISettingsStore } from '../ports/settings-store.interface';
import { ReactiveSettingsStore } from '../reactive/reactive-settings-store';
import {
  CustomAcpAgentStore,
  CustomAcpAgentStoreError,
} from './custom-acp-agent-store';

const SECRET = 'top-secret-value';

function createBackend(values: Map<string, unknown>): ISettingsStore {
  const none = (): IDisposable => ({ dispose: () => undefined });
  return {
    readGlobal: <T>(key: string) => values.get(key) as T | undefined,
    async writeGlobal<T>(key: string, value: T): Promise<void> {
      await Promise.resolve();
      values.set(key, JSON.parse(JSON.stringify(value)));
    },
    readSecret: async () => undefined,
    writeSecret: async () => undefined,
    deleteSecret: async () => undefined,
    watchGlobal: none,
    watchSecret: none,
    flushSync: () => undefined,
  };
}

function createSecrets(backend: 'protected' | 'basic_text' = 'protected') {
  const values = new Map<string, string>();
  const storage = {
    getStorageBackend: () => backend,
    getValueProtection: (key: string) =>
      values.has(key) ? ('protected' as const) : ('missing' as const),
    storeProtected: jest.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
    get: async (key: string) => values.get(key),
    store: jest.fn(async () => undefined),
    delete: jest.fn(async (key: string) => {
      values.delete(key);
    }),
    onDidChange: () => ({ dispose: () => undefined }),
  } satisfies ISecretStorage;
  return { values, storage };
}

const warn = jest.fn();

function setup(seed?: unknown, secrets = createSecrets()) {
  const values = new Map<string, unknown>();
  if (seed !== undefined) values.set(KEY, seed);
  const store = new CustomAcpAgentStore(
    new ReactiveSettingsStore(createBackend(values)),
    secrets.storage,
    { warn },
  );
  return { store, values, secrets };
}

const input = (
  over: Partial<CustomAcpAgentEntryInput> = {},
): CustomAcpAgentEntryInput => ({
  id: 'my-agent',
  name: 'My agent',
  command: 'my-agent',
  ...over,
});
const withSecret = input({ secretEnvNames: ['API_KEY'] });

describe('CustomAcpAgentStore', () => {
  beforeEach(() => {
    warn.mockClear();
    setCustomAcpAgentEntries([]);
    clearCustomProviderEntries();
  });

  describe('entries', () => {
    it('saves, lists, gets and publishes an agent', async () => {
      const { store } = setup();
      const saved = await store.save(input());
      expect(saved.createdAt).toEqual(expect.any(String));
      expect(store.list()).toEqual([saved]);
      expect(store.get('my-agent')).toEqual(saved);
      expect(getAnthropicProvider('acp-my-agent')?.name).toBe('My agent');
    });

    it('replaces an agent in place and keeps createdAt', async () => {
      const { store } = setup();
      const first = await store.save(input());
      await store.save(input({ id: 'other' }));
      await store.save(input({ name: 'New', createdAt: 'forged' }));
      expect(store.list().map((e) => [e.id, e.name])).toEqual([
        ['my-agent', 'New'],
        ['other', 'My agent'],
      ]);
      expect(store.get('my-agent')?.createdAt).toBe(first.createdAt);
    });

    it('keeps both of two concurrent saves', async () => {
      const { store } = setup();
      await Promise.all([
        store.save(input({ id: 'one' })),
        store.save(input({ id: 'two' })),
      ]);
      expect(store.list().map((e) => e.id)).toEqual(['one', 'two']);
    });

    it('hides malformed entries, keeps them in the file and logs no value', async () => {
      const bad = {
        ...input({ id: 'bad' }),
        command: '',
        env: { [`${SECRET} name`]: SECRET },
      };
      const badId = { id: `${SECRET}.id` };
      const { store, values } = setup([bad, input(), badId]);
      expect(store.load().map((e) => e.id)).toEqual(['my-agent']);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[0][0]).toContain("'bad'");
      expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET);

      await store.save(input({ id: 'next' }));
      expect(values.get(KEY)).toEqual(expect.arrayContaining([bad, badId]));
    });

    it.each([null, 'text', { id: 'x' }, 3])(
      'reads %j as an empty list',
      (seed) => {
        expect(setup(seed).store.list()).toEqual([]);
      },
    );

    it('uses the first of two entries with the same id', () => {
      const { store } = setup([input(), input({ name: 'Second' })]);
      expect(store.list().map((e) => e.name)).toEqual(['My agent']);
    });

    it('refuses an invalid entry without repeating its values', async () => {
      const { store, values } = setup();
      const error = await store
        .save(input({ env: { PATH: SECRET } }))
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CustomAcpAgentStoreError);
      expect(error).toMatchObject({ reason: 'invalid-entry' });
      expect(String(error)).not.toContain(SECRET);
      expect(values.has(KEY)).toBe(false);
    });

    it('refuses an id that a custom provider already uses', async () => {
      setCustomProviderEntries([
        {
          id: 'acp-my-agent',
          name: 'Gateway',
          baseUrl: 'https://gateway.example.com',
          lane: 'anthropic',
          authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
          keyPrefix: '',
          helpUrl: '',
        },
      ]);
      await expect(setup().store.save(input())).rejects.toMatchObject({
        reason: 'id-in-use',
      });
    });

    it('removes an agent, its registry row and its secrets', async () => {
      const { store, secrets } = setup();
      await store.save(withSecret);
      await store.setSecretEnv('my-agent', 'API_KEY', SECRET);
      await expect(store.remove('my-agent')).resolves.toBe(true);
      await expect(store.remove('my-agent')).resolves.toBe(false);
      expect(store.list()).toEqual([]);
      expect(secrets.values.size).toBe(0);
      expect(getAnthropicProvider('acp-my-agent')).toBeUndefined();
    });

    it('keeps the agent when its secrets cannot be deleted', async () => {
      const { store, secrets } = setup();
      await store.save(withSecret);
      secrets.storage.delete.mockRejectedValueOnce(new Error(SECRET));
      const error = await store.remove('my-agent').catch((e: unknown) => e);
      expect(error).toMatchObject({ reason: 'secret-storage-failed' });
      expect(String(error)).not.toContain(SECRET);
      expect(store.get('my-agent')).toBeDefined();
    });
  });

  describe('onChange', () => {
    it('reports list and secret changes until disposed', async () => {
      const { store } = setup();
      const listener = jest.fn();
      const subscription = store.onChange(listener);
      await store.save(withSecret);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0]).toMatchObject([{ id: 'my-agent' }]);
      await store.setSecretEnv('my-agent', 'API_KEY', SECRET);
      expect(listener).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(listener.mock.calls)).not.toContain(SECRET);
      await store.remove('my-agent');
      expect(listener).toHaveBeenLastCalledWith([]);

      subscription.dispose();
      listener.mockClear();
      await store.save(input());
      await store.removeSecrets('my-agent');
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('revision', () => {
    it('rises when the secrets or the started process would change', async () => {
      const { store } = setup();
      let last = store.revision('my-agent');
      const rises = async (change: Promise<unknown>): Promise<void> => {
        await change;
        expect(store.revision('my-agent')).toBeGreaterThan(last);
        last = store.revision('my-agent');
      };
      await rises(store.save(withSecret));
      await rises(store.setSecretEnv('my-agent', 'API_KEY', SECRET));
      await rises(store.setSecretEnv('my-agent', 'API_KEY', 'rotated'));
      await rises(store.removeSecrets('my-agent'));
      await rises(store.save({ ...withSecret, args: ['--acp'] }));
      await rises(store.remove('my-agent'));
      await rises(store.save(withSecret));
      expect(store.revision('other')).toBe(0);
    });

    it('stays for a new icon or background-use switch', async () => {
      const { store } = setup();
      await store.save(withSecret);
      const before = store.revision('my-agent');
      await store.save({ ...withSecret, icon: 'bot', backgroundUse: 'on' });
      expect(store.revision('my-agent')).toBe(before);
    });

    it('is already new when a listener hears of the change', async () => {
      const { store } = setup();
      const seen: number[] = [];
      store.onChange(() => seen.push(store.revision('my-agent')));
      await store.save(withSecret);
      await store.setSecretEnv('my-agent', 'API_KEY', SECRET);
      await store.removeSecrets('my-agent');
      const rising = [...new Set(seen)].sort((a, b) => a - b);
      expect(seen).toHaveLength(3);
      expect(seen).toEqual(rising);
    });

    it('rises when a deletion fails, because values may be gone', async () => {
      const { store, secrets } = setup();
      await store.save(withSecret);
      const before = store.revision('my-agent');
      secrets.storage.delete.mockRejectedValueOnce(new Error(SECRET));
      await expect(store.removeSecrets('my-agent')).rejects.toBeDefined();
      expect(store.revision('my-agent')).toBeGreaterThan(before);
    });
  });

  describe('secret values', () => {
    it('keeps a value only in protected storage', async () => {
      const { store, values, secrets } = setup();
      await store.save(withSecret);
      expect(store.secretEnvState('my-agent')).toEqual({ API_KEY: 'missing' });
      await expect(store.getSecretEnv('my-agent')).resolves.toEqual({});

      await store.setSecretEnv('my-agent', 'API_KEY', SECRET);
      expect(
        secrets.values.get(customAcpSecretKey('my-agent', 'API_KEY')),
      ).toBe(SECRET);
      expect(secrets.storage.store).not.toHaveBeenCalled();
      expect(store.secretEnvState('my-agent')).toEqual({ API_KEY: 'set' });
      await expect(store.getSecretEnv('my-agent')).resolves.toEqual({
        API_KEY: SECRET,
      });
      expect(JSON.stringify([...values, store.list()])).not.toContain(SECRET);
    });

    it('refuses a backend that is not protected', async () => {
      const { store, secrets } = setup(undefined, createSecrets('basic_text'));
      await store.save(withSecret);
      await expect(
        store.setSecretEnv('my-agent', 'API_KEY', SECRET),
      ).rejects.toMatchObject({ reason: 'no-secure-storage' });
      expect(secrets.values.size).toBe(0);
      expect(secrets.storage.store).not.toHaveBeenCalled();
    });

    it('does not put the value in the error of a failed write', async () => {
      const { store, secrets } = setup();
      await store.save(withSecret);
      secrets.storage.storeProtected.mockRejectedValueOnce(new Error(SECRET));
      const error = await store
        .setSecretEnv('my-agent', 'API_KEY', SECRET)
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ reason: 'secret-storage-failed' });
      expect(String(error)).not.toContain(SECRET);
    });

    it('refuses an unknown name and an empty value', async () => {
      const { store } = setup();
      await store.save(withSecret);
      await expect(
        store.setSecretEnv('my-agent', 'OTHER', SECRET),
      ).rejects.toMatchObject({ reason: 'not-found' });
      await expect(
        store.setSecretEnv('my-agent', 'API_KEY', ''),
      ).rejects.toMatchObject({ reason: 'invalid-secret' });
    });

    it('deletes the value of a name that is no longer secret', async () => {
      const { store, secrets } = setup();
      await store.save(withSecret);
      await store.setSecretEnv('my-agent', 'API_KEY', SECRET);
      await store.save(input());
      expect(secrets.values.size).toBe(0);
    });

    it('removes the secrets and keeps the agent', async () => {
      const { store } = setup();
      await store.save(withSecret);
      await store.setSecretEnv('my-agent', 'API_KEY', SECRET);
      await store.removeSecrets('my-agent');
      expect(store.secretEnvState('my-agent')).toEqual({ API_KEY: 'missing' });
    });
  });
});
