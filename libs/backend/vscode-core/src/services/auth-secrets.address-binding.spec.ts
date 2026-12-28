/**
 * The saved key of Unsloth goes only to the address it was saved for.
 * The settings map stands for `~/.ptah/settings.json`, which another program
 * can edit at any time.
 */
import 'reflect-metadata';
import type * as vscode from 'vscode';
import type { ConfigManager } from '../config/config-manager';
import type { Logger } from '../logging';
import { AuthSecretsService } from './auth-secrets.service';

const ID = 'unsloth-studio';
const URL_KEY = `provider.${ID}.baseUrl`;
const ENTRIES_KEY = 'provider.custom.entries';
const KEY_SLOT = `ptah.auth.provider.${ID}`;
const HOME = 'http://127.0.0.1:8888';
const OTHER = 'http://127.0.0.1:9999';
const FAKE = 'fake words only';

function setup(settings: Record<string, unknown> = {}, saved?: string) {
  const stored = new Map<string, string>();
  if (saved !== undefined) stored.set(KEY_SLOT, saved);
  const secrets = {
    get: jest.fn(async (key: string) => stored.get(key)),
    store: jest.fn(async (key: string, value: string) => {
      stored.set(key, value);
    }),
    delete: jest.fn(async (key: string) => {
      stored.delete(key);
    }),
    isStored: jest.fn((key: string) => stored.has(key)),
  };
  const logger = {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const get = jest.fn((key: string): unknown => settings[key]);
  const open = () =>
    new AuthSecretsService(
      { secrets } as unknown as vscode.ExtensionContext,
      logger as unknown as Logger,
      { get } as unknown as ConfigManager,
    );
  const bindingWrites = () =>
    secrets.store.mock.calls.filter(([key]) => key !== KEY_SLOT);
  return {
    settings,
    stored,
    secrets,
    logger,
    get,
    open,
    auth: open(),
    bindingWrites,
  };
}

describe('AuthSecretsService: the Unsloth key and its address', () => {
  it('does not return the key after the address changed', async () => {
    const h = setup({ [URL_KEY]: HOME });
    await h.auth.setProviderKey(ID, FAKE);
    expect(await h.auth.getProviderKey(ID)).toBe(FAKE);

    h.settings[URL_KEY] = OTHER;
    expect(await h.auth.getProviderKey(ID)).toBeUndefined();
    expect(await h.auth.hasProviderKey(ID)).toBe(false);
    expect(await h.open().getProviderKey(ID)).toBeUndefined();
  });

  it('tells a refused key from a missing one', async () => {
    const h = setup();
    expect(await h.auth.providerKeyNeedsReentry(ID)).toBe(false);
    await h.auth.setProviderKey(ID, FAKE);
    expect(await h.auth.providerKeyNeedsReentry(ID)).toBe(false);
    h.settings[URL_KEY] = OTHER;
    expect(await h.auth.providerKeyNeedsReentry(ID)).toBe(true);
    await h.auth.setProviderKey('openrouter', FAKE);
    expect(await h.auth.providerKeyNeedsReentry('openrouter')).toBe(false);
  });

  it('checks the address when the read ends, not when it starts', async () => {
    const h = setup({ [URL_KEY]: HOME });
    await h.auth.setProviderKey(ID, FAKE);
    const read = h.auth.getProviderKey(ID);
    h.settings[URL_KEY] = OTHER;
    expect(await read).toBeUndefined();
  });

  it('returns the key for the new address after the user enters it again', async () => {
    const h = setup();
    await h.auth.setProviderKey(ID, FAKE);
    h.settings[URL_KEY] = OTHER;
    await h.auth.setProviderKey(ID, FAKE);
    expect(await h.auth.getProviderKey(ID)).toBe(FAKE);

    h.settings[URL_KEY] = HOME;
    expect(await h.auth.getProviderKey(ID)).toBeUndefined();
  });

  it.each([HOME + '/', HOME + '/v1', HOME + '/v1/', '  '])(
    'treats %p as the default address',
    async (spelling) => {
      const h = setup();
      await h.auth.setProviderKey(ID, FAKE);
      h.settings[URL_KEY] = spelling;
      expect(await h.auth.getProviderKey(ID)).toBe(FAKE);
    },
  );

  it('binds a key from an earlier version once', async () => {
    const h = setup({ [URL_KEY]: OTHER }, FAKE);
    expect(
      await Promise.all([h.auth.getProviderKey(ID), h.auth.getProviderKey(ID)]),
    ).toEqual([FAKE, FAKE]);
    expect(h.bindingWrites()).toHaveLength(1);

    h.settings[URL_KEY] = HOME;
    expect(await h.auth.getProviderKey(ID)).toBeUndefined();
    expect(await h.open().getProviderKey(ID)).toBeUndefined();
    expect(h.bindingWrites()).toHaveLength(1);

    h.settings[URL_KEY] = OTHER;
    expect(await h.auth.getProviderKey(ID)).toBe(FAKE);
  });

  it('binds an earlier key to the custom entry that owned the id', async () => {
    const entry = { id: ID, name: 'Mine', baseUrl: 'http://10.0.0.5:1234/v1' };
    const h = setup({ [ENTRIES_KEY]: [null, entry] }, FAKE);
    expect(await h.auth.getProviderKey(ID)).toBeUndefined();

    // Neither the saved address nor a later drop of the entry rebinds it.
    h.settings[URL_KEY] = OTHER;
    expect(await h.auth.getProviderKey(ID)).toBeUndefined();
    h.settings[ENTRIES_KEY] = [];
    expect(await h.auth.getProviderKey(ID)).toBeUndefined();

    h.settings[URL_KEY] = 'http://10.0.0.5:1234';
    expect(await h.auth.getProviderKey(ID)).toBe(FAKE);
  });

  it.each([{ [ENTRIES_KEY]: [{ id: ID }] }, { [ENTRIES_KEY]: 'broken' }])(
    'refuses an earlier key when its owner is not readable: %j',
    async (settings) => {
      const h = setup(settings, FAKE);
      expect(await h.auth.getProviderKey(ID)).toBeUndefined();
      expect(h.bindingWrites()).toHaveLength(0);
    },
  );

  it('fails closed when the binding cannot be read or written', async () => {
    const h = setup({}, FAKE);
    h.secrets.store.mockRejectedValueOnce(new Error(`cannot store ${FAKE}`));
    expect(await h.auth.getProviderKey(ID)).toBeUndefined();
    expect(await h.auth.getProviderKey(ID)).toBe(FAKE);

    h.secrets.get.mockImplementation(async (key) => {
      if (key !== KEY_SLOT) throw new Error('unreadable');
      return h.stored.get(key);
    });
    expect(await h.auth.getProviderKey(ID)).toBeUndefined();

    // Stored, but the store cannot decrypt it: not a key of an earlier version.
    h.secrets.get.mockImplementation(async (key) =>
      key === KEY_SLOT ? h.stored.get(key) : undefined,
    );
    h.settings[URL_KEY] = OTHER;
    expect(await h.auth.getProviderKey(ID)).toBeUndefined();

    h.get.mockImplementation(() => {
      throw new Error('settings are unreadable');
    });
    expect(await h.auth.getProviderKey(ID)).toBeUndefined();
    const logged = JSON.stringify(
      Object.values(h.logger).flatMap((fn) => fn.mock.calls),
    );
    expect(logged).not.toContain(FAKE);
  });

  it('keeps the old key refused when saving a new one fails halfway', async () => {
    const h = setup();
    await h.auth.setProviderKey(ID, FAKE);
    h.settings[URL_KEY] = OTHER;
    h.secrets.store.mockImplementation(async (key, value) => {
      if (key === KEY_SLOT) throw new Error('disk full');
      h.stored.set(key, value);
    });
    await expect(h.auth.setProviderKey(ID, 'new fake words')).rejects.toThrow();
    expect(h.stored.get(KEY_SLOT)).toBe(FAKE);
    expect(await h.auth.getProviderKey(ID)).toBeUndefined();
  });

  it('writes no key when the binding cannot be saved', async () => {
    const h = setup();
    h.secrets.store.mockRejectedValueOnce(new Error('disk full'));
    await expect(h.auth.setProviderKey(ID, FAKE)).rejects.toThrow();
    expect(h.stored.has(KEY_SLOT)).toBe(false);
  });

  it('leaves nothing behind after the key is deleted', async () => {
    const h = setup();
    await h.auth.setProviderKey(ID, FAKE);
    await h.auth.deleteProviderKey(ID);
    expect(h.stored.size).toBe(0);
  });

  it.each(['openrouter', 'z-ai', 'my-custom', 'cursor'])(
    'does not bind the key of %s',
    async (id) => {
      const h = setup({ [`provider.${id}.baseUrl`]: HOME });
      await h.auth.setProviderKey(id, FAKE);
      h.settings[`provider.${id}.baseUrl`] = OTHER;
      expect(await h.auth.getProviderKey(id)).toBe(FAKE);
      expect([...h.stored.keys()]).toEqual([`ptah.auth.provider.${id}`]);
      expect(h.get).not.toHaveBeenCalled();
    },
  );
});
