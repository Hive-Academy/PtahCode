import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createMockStateStorage } from '@ptah-extension/platform-core/testing';
import {
  ElectronSecretStorage,
  type SafeStorageApi,
} from '@ptah-extension/platform-electron';
import { SPACE_HOST_LENGTH } from '@ptah-extension/shared/mcp-apps-contracts';
import {
  SpaceConnectionStore,
  spaceConnectionHost,
  spaceKeySlot,
  spaceLastPathKey,
  spaceManifestKey,
} from './space-connection-store';

const KEY = 'fixture-app-key-7f3a';
const NEW_KEY = 'fixture-app-key-91bc';
const URL_A = 'https://app.example.com/mcp';

const dirs: string[] = [];
const platform = Object.getOwnPropertyDescriptor(
  process,
  'platform',
) as PropertyDescriptor;
afterEach(async () => {
  Object.defineProperty(process, 'platform', platform);
  jest.restoreAllMocks();
  await Promise.all(
    dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

/** Reversible, and different from the plain text. */
function safeStorage(backend: string, available = true): SafeStorageApi {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (text) =>
      Buffer.from(`v11${Buffer.from(text).toString('hex')}`),
    decryptString: (data) =>
      Buffer.from(data.toString().slice(3), 'hex').toString(),
  };
}

async function setup(
  backend = 'gnome_libsecret',
  available = true,
  clearOriginData = jest.fn(async (_host: string) => undefined),
  hooks: {
    onBeforeRemove?: (
      connectionId: string,
      host: string,
    ) => Promise<void> | void;
    onAfterRemove?: (host: string) => Promise<void> | void;
    onConnectionSaved?: (connection: unknown) => void;
  } = {},
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ptah-spaces-'));
  dirs.push(dir);
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
  const secrets = new ElectronSecretStorage(
    dir,
    safeStorage(backend, available),
  );
  const state = createMockStateStorage();
  const logger = { warn: jest.fn(), error: jest.fn() };
  const store = new SpaceConnectionStore({
    state,
    secrets,
    clearOriginData,
    logger,
    ...hooks,
  });
  const add = async (key?: string) => {
    const saved = await store.saveConnection({
      name: 'Desk',
      serverUrl: URL_A,
      ...(key ? { key } : {}),
    });
    if (!saved.ok) throw new Error(saved.reason);
    return saved.connection;
  };
  const secretFile = () =>
    fs.readFile(path.join(dir, 'secrets.json'), 'utf8').catch(() => '');
  return { store, state, secrets, logger, clearOriginData, add, secretFile };
}

describe('SpaceConnectionStore', () => {
  it('stores the key in protected storage only', async () => {
    const { store, state, secrets, logger, add, secretFile } = await setup();
    const plain = jest.spyOn(secrets, 'store');
    const connection = await add(KEY);

    expect(connection).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: 'Desk',
      serverUrl: URL_A,
      createdAt: expect.any(Number),
      keyState: 'set',
    });
    expect(plain).not.toHaveBeenCalled();
    expect(secrets.getValueProtection(spaceKeySlot(connection.id))).toBe(
      'protected',
    );
    expect(await store.readKey(connection.id)).toBe(KEY);
    const visible = JSON.stringify([
      connection,
      await store.listConnections(),
      [...state.__state.entries],
      logger.warn.mock.calls,
      logger.error.mock.calls,
      await secretFile(),
    ]);
    expect(visible).not.toContain(KEY);
  });

  it.each([
    ['basic_text', true],
    ['unknown', true],
    ['gnome_libsecret', false],
  ])(
    'refuses a key with backend %s (available: %s) and saves nothing',
    async (backend, available) => {
      const { store, state, secretFile } = await setup(backend, available);
      const result = await store.saveConnection({
        name: 'Desk',
        serverUrl: URL_A,
        key: KEY,
      });
      expect(result).toEqual({
        ok: false,
        reason: 'no-secure-storage',
        message:
          'This computer has no secure storage. Ptah cannot save the key.',
      });
      expect(await store.listConnections()).toEqual([]);
      expect(state.update).not.toHaveBeenCalled();
      expect(await secretFile()).toBe('');
    },
  );

  it('reports a failed key write without the cause', async () => {
    const { store, secrets, logger } = await setup();
    jest
      .spyOn(secrets, 'storeProtected')
      .mockRejectedValue(new Error(`disk full ${KEY}`));
    const result = await store.saveConnection({
      name: 'Desk',
      serverUrl: URL_A,
      key: KEY,
    });
    expect(result).toMatchObject({ ok: false, reason: 'key-not-saved' });
    expect(await store.listConnections()).toEqual([]);
    expect(
      JSON.stringify([result, logger.warn.mock.calls, logger.error.mock.calls]),
    ).not.toContain(KEY);
  });

  it('removes a new key when the record cannot be written', async () => {
    const { store, state, secretFile } = await setup();
    state.update.mockRejectedValueOnce(new Error('disk full'));
    await expect(
      store.saveConnection({ name: 'Desk', serverUrl: URL_A, key: KEY }),
    ).rejects.toThrow('disk full');
    expect(JSON.parse(await secretFile())).toEqual({});
  });

  it('adds a connection with no key', async () => {
    const { store, add } = await setup('basic_text');
    const connection = await add();
    expect(connection.keyState).toBe('missing');
    expect(await store.readKey(connection.id)).toBeUndefined();
  });

  it('refuses an invalid server URL', async () => {
    const { store } = await setup();
    expect(
      await store.saveConnection({
        name: 'Desk',
        serverUrl: 'http://app.example.com/mcp',
        key: KEY,
      }),
    ).toMatchObject({ ok: false, reason: 'invalid-server-url' });
    expect(await store.listConnections()).toEqual([]);
  });

  it('changes name and key of a connection and keeps its server URL', async () => {
    const { store, add } = await setup();
    const { id, createdAt } = await add(KEY);
    const update = {
      connectionId: id,
      name: 'Desk 2',
      key: NEW_KEY,
      serverUrl: 'https://other.example/mcp',
    } as unknown as Parameters<typeof store.saveConnection>[0];
    expect(await store.saveConnection(update)).toEqual({
      ok: true,
      connection: {
        id,
        name: 'Desk 2',
        serverUrl: URL_A,
        createdAt,
        keyState: 'set',
      },
    });
    expect(await store.readKey(id)).toBe(NEW_KEY);
    expect((await store.listConnections()).map((c) => c.serverUrl)).toEqual([
      URL_A,
    ]);
  });

  it('leaves the old key intact when a mixed update cannot rename', async () => {
    const { store, state, add } = await setup();
    const original = await add(KEY);
    state.update.mockRejectedValueOnce(new Error('disk full'));
    await expect(
      store.saveConnection({
        connectionId: original.id,
        name: 'Desk 2',
        key: NEW_KEY,
      }),
    ).rejects.toThrow('disk full');
    expect(await store.readKey(original.id)).toBe(KEY);
    expect(await store.listConnections()).toEqual([original]);
  });

  it('restores the old name if the replacement key cannot be saved', async () => {
    const { store, secrets, add } = await setup();
    const original = await add(KEY);
    jest.spyOn(secrets, 'storeProtected').mockRejectedValueOnce(new Error());
    const result = await store.saveConnection({
      connectionId: original.id,
      name: 'Desk 2',
      key: NEW_KEY,
    });
    expect(result).toMatchObject({ ok: false, reason: 'key-not-saved' });
    expect(await store.listConnections()).toEqual([original]);
    expect(await store.readKey(original.id)).toBe(KEY);
  });

  it('reports a partial save if the rename cannot be undone', async () => {
    const { store, secrets, state, add, logger } = await setup();
    const { id } = await add(KEY);
    jest.spyOn(secrets, 'storeProtected').mockImplementationOnce(async () => {
      state.update.mockRejectedValueOnce(new Error('disk full'));
      throw new Error(NEW_KEY);
    });
    const result = await store.saveConnection({
      connectionId: id,
      name: 'Desk 2',
      key: NEW_KEY,
    });
    expect(result).toMatchObject({
      ok: false,
      reason: 'key-not-saved',
      message: expect.stringContaining('The name changed'),
    });
    expect(JSON.stringify([result, logger.error.mock.calls])).not.toContain(
      NEW_KEY,
    );
    expect(await store.readKey(id)).toBe(KEY);
    expect((await store.listConnections())[0].name).toBe('Desk 2');
  });

  it('gives a second connection to the same server its own id and origin', async () => {
    const { store, add } = await setup();
    const [first, second] = await Promise.all([add(KEY), add(NEW_KEY)]);
    expect(await store.listConnections()).toHaveLength(2);
    const hosts = [first, second].map((c) =>
      spaceConnectionHost(c.id, c.serverUrl),
    );
    expect(hosts[0]).not.toBe(hosts[1]);
    expect(hosts[0]).toHaveLength(SPACE_HOST_LENGTH);
  });

  it('answers not-found for an unknown connection', async () => {
    const { store, secretFile, clearOriginData } = await setup();
    const connectionId = '6f1c2f0e-3a55-4b7e-9d55-0f3f5c1a2b3c';
    expect(
      await store.saveConnection({ connectionId, key: KEY }),
    ).toMatchObject({ ok: false, reason: 'not-found' });
    expect(await store.removeConnection(connectionId)).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await secretFile()).toBe('');
    expect(clearOriginData).not.toHaveBeenCalled();
  });

  it('does not use a key that is not protected', async () => {
    const { store, secrets, add } = await setup();
    const { id } = await add();
    await secrets.store(spaceKeySlot(id), KEY);
    expect(await store.readKey(id)).toBeUndefined();
    expect((await store.listConnections())[0].keyState).toBe('missing');
  });

  it('removes key, record, manifests, last paths and origin data', async () => {
    const { store, state, add, clearOriginData, secretFile } = await setup();
    const gone = await add(KEY);
    const kept = await add(NEW_KEY);
    for (const { id } of [gone, kept]) {
      await state.update(spaceManifestKey(`${id}:open`), { version: 1 });
      await state.update(spaceLastPathKey(`${id}:open`), '/tasks');
      await state.update(spaceLastPathKey(`${id}:board`), '/board');
    }

    expect(await store.removeConnection(gone.id)).toEqual({
      ok: true,
      warning: null,
    });

    expect((await store.listConnections()).map((c) => c.id)).toEqual([kept.id]);
    expect(await store.readKey(gone.id)).toBeUndefined();
    expect(JSON.stringify([...state.__state.entries])).not.toContain(gone.id);
    expect(await secretFile()).not.toContain(gone.id);
    expect(clearOriginData.mock.calls).toEqual([
      [spaceConnectionHost(gone.id, URL_A)],
    ]);
    expect(await store.readKey(kept.id)).toBe(NEW_KEY);
    expect(state.get(spaceLastPathKey(`${kept.id}:open`))).toBe('/tasks');
    expect(state.get(spaceManifestKey(`${kept.id}:open`))).toBeDefined();
  });

  it('removes the record and warns when the origin data stays', async () => {
    const { store, logger, add } = await setup(
      undefined,
      undefined,
      jest.fn().mockRejectedValue(new Error('storage busy')),
    );
    const { id } = await add(KEY);
    expect(await store.removeConnection(id)).toEqual({
      ok: true,
      warning: 'Ptah could not delete the stored data of this app.',
    });
    expect(await store.listConnections()).toEqual([]);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('keeps the record when the key cannot be deleted', async () => {
    const { store, secrets, add } = await setup();
    const { id } = await add(KEY);
    jest.spyOn(secrets, 'delete').mockRejectedValueOnce(new Error('disk full'));
    await expect(store.removeConnection(id)).rejects.toThrow('disk full');
    expect(await store.listConnections()).toHaveLength(1);
    expect(await store.removeConnection(id)).toMatchObject({ ok: true });
  });

  it('preserves unreadable rows across creation, rename and removal', async () => {
    const { store, state, add } = await setup();
    const { id } = await add(KEY);
    const unreadable = { id, futureVersion: 2 };
    await state.update('spaces.connections', [null, unreadable]);
    const pathKey = spaceLastPathKey(`${id}:open`);
    await state.update(pathKey, '/tasks');
    const other = await add();
    expect(await store.listConnections()).toEqual([other]);
    await store.saveConnection({ connectionId: other.id, name: 'Desk 2' });
    expect(state.get('spaces.connections')).toEqual([
      null,
      unreadable,
      expect.objectContaining({ id: other.id, name: 'Desk 2' }),
    ]);
    await store.removeConnection(other.id);
    expect(state.get('spaces.connections')).toEqual([null, unreadable]);
    expect(state.get(pathKey)).toBe('/tasks');
    expect(await store.readKey(id)).toBe(KEY);
  });

  it('ignores a stored record that is not valid', async () => {
    const { store, state, logger, add } = await setup();
    const { id } = await add();
    const [record] = state.get<unknown[]>('spaces.connections') ?? [];
    state.__state.seed('spaces.connections', [
      record,
      { ...(record as object), serverUrl: 'http://app.example.com/' },
      null,
    ]);
    expect((await store.listConnections()).map((c) => c.id)).toEqual([id]);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('runs removal steps 1 -> 2 -> 3 -> 4 in strict order even when step 3 fails', async () => {
    const order: string[] = [];
    const clearOriginData = jest.fn(async (host: string) => {
      order.push(`step3:${host}`);
      throw new Error('storage busy');
    });
    const { store, secrets, add } = await setup(
      undefined,
      undefined,
      clearOriginData,
      {
        onBeforeRemove: (id, host) => {
          order.push(`step1:${id}:${host}`);
        },
        onAfterRemove: (host) => {
          order.push(`step4:${host}`);
        },
      },
    );
    const { id, serverUrl } = await add(KEY);
    const host = spaceConnectionHost(id, serverUrl);
    const origDelete = secrets.delete.bind(secrets);
    jest.spyOn(secrets, 'delete').mockImplementation(async (slot) => {
      order.push(`step2:${slot}`);
      return origDelete(slot);
    });

    expect(await store.removeConnection(id)).toEqual({
      ok: true,
      warning: 'Ptah could not delete the stored data of this app.',
    });
    expect(order).toEqual([
      `step1:${id}:${host}`,
      `step2:${spaceKeySlot(id)}`,
      `step3:${host}`,
      `step4:${host}`,
    ]);
  });

  it('hides connection from listConnections and readKey while removal is in-flight', async () => {
    let releaseBeforeRemove!: () => void;
    let notifyBeforeRemove!: () => void;
    const enteredBeforeRemove = new Promise<void>((resolve) => {
      notifyBeforeRemove = resolve;
    });

    const { store, secrets, add } = await setup(
      undefined,
      undefined,
      jest.fn(async (_host: string) => undefined),
      {
        onBeforeRemove: async () => {
          notifyBeforeRemove();
          await new Promise<void>((resolve) => {
            releaseBeforeRemove = resolve;
          });
        },
      },
    );
    const { id } = await add(KEY);

    // Also test a readKey started right before removal with a deferred secrets.get.
    let releaseGet!: (v: string | undefined) => void;
    const origGet = secrets.get.bind(secrets);
    jest.spyOn(secrets, 'get').mockImplementationOnce(
      () =>
        new Promise<string | undefined>((resolve) => {
          releaseGet = resolve;
        }),
    );
    const pendingKeyRead = store.readKey(id);

    const removePromise = store.removeConnection(id);
    await enteredBeforeRemove;

    expect(store.isRemoving(id)).toBe(true);
    expect(await store.listConnections()).toEqual([]);
    expect(await store.readKey(id)).toBeUndefined();

    releaseGet(KEY);
    expect(await pendingKeyRead).toBeUndefined();

    releaseBeforeRemove();
    expect(await removePromise).toEqual({ ok: true, warning: null });
    expect(store.isRemoving(id)).toBe(false);
    jest.spyOn(secrets, 'get').mockImplementation(origGet);
  });

  it('tracks hasConnection and removal generation across removeConnection lifecycle', async () => {
    let releaseBeforeRemove!: () => void;
    let notifyBeforeRemove!: () => void;
    const enteredBeforeRemove = new Promise<void>((resolve) => {
      notifyBeforeRemove = resolve;
    });

    const { store, add } = await setup(
      undefined,
      undefined,
      jest.fn(async (_host: string) => undefined),
      {
        onBeforeRemove: async () => {
          notifyBeforeRemove();
          await new Promise<void>((resolve) => {
            releaseBeforeRemove = resolve;
          });
        },
      },
    );
    const { id } = await add(KEY);
    expect(store.hasConnection(id)).toBe(true);
    const genBefore = store.getRemovalGeneration(id);

    const removePromise = store.removeConnection(id);
    expect(store.getRemovalGeneration(id)).toBeGreaterThan(genBefore);
    expect(store.hasConnection(id)).toBe(false);

    await enteredBeforeRemove;
    expect(store.hasConnection(id)).toBe(false);

    releaseBeforeRemove();
    await removePromise;
    expect(store.hasConnection(id)).toBe(false);
  });
});
