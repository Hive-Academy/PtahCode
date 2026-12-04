import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container as tsyringeContainer } from 'tsyringe';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  LEGACY_SMITHERY_API_KEY_SECRET_KEY,
  LEGACY_SMITHERY_CONFIG_SECRET_KEY_PREFIX,
  cleanUpLegacySmitheryData,
  runLegacySmitheryCleanup,
  type LegacySmitheryCleanupDeps,
} from './legacy-smithery-cleanup';

const API_KEY = LEGACY_SMITHERY_API_KEY_SECRET_KEY;
const config = (serverKey: string) =>
  `${LEGACY_SMITHERY_CONFIG_SECRET_KEY_PREFIX}${serverKey}`;
const UNRELATED = 'ptah.auth.provider.mcp.oauth.unrelated';

/**
 * In-memory secret store keyed like the real ones. No `get`: the cleanup must
 * never read (decrypt) a value.
 */
function createStore(initial: readonly string[] = []) {
  const keys = new Set<string>(initial);
  return {
    keys,
    delete: jest.fn(async (key: string) => {
      keys.delete(key);
    }),
    deleteKeysWithPrefix: jest.fn(async (prefix: string) => {
      const matches = [...keys].filter((key) => key.startsWith(prefix));
      for (const key of matches) keys.delete(key);
      return matches.length;
    }),
  };
}

/** A store that cannot list its keys (exact-key fallback path). */
function createListlessStore(initial: readonly string[] = []) {
  const { keys, delete: del } = createStore(initial);
  return { keys, delete: del };
}

function createLogger() {
  return { debug: jest.fn() };
}

describe('cleanUpLegacySmitheryData', () => {
  let dir: string;
  let manifestPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-smithery-'));
    manifestPath = path.join(dir, 'smithery-installed.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function writeManifest(content: string): void {
    fs.writeFileSync(manifestPath, content, 'utf8');
  }

  const validManifest = (...serverKeys: string[]) =>
    JSON.stringify({
      version: 1,
      servers: Object.fromEntries(serverKeys.map((k) => [k, { serverKey: k }])),
    });

  function run(
    storage: LegacySmitheryCleanupDeps['storage'],
    logger: LegacySmitheryCleanupDeps['logger'] = createLogger(),
  ) {
    return cleanUpLegacySmitheryData({ storage, logger, manifestPath });
  }

  it('does nothing and logs nothing when no legacy data exists', async () => {
    const store = createStore([UNRELATED]);
    const logger = createLogger();

    const result = await run(store, logger);

    expect(result).toEqual({ secretEntriesRemoved: 0, manifestRemoved: false });
    expect([...store.keys]).toEqual([UNRELATED]);
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it('purges every legacy entry by prefix and removes the manifest', async () => {
    writeManifest(validManifest('github', 'no-slot'));
    const store = createStore([
      config('github'),
      config('brave-search'), // not in the manifest: still removed
      API_KEY,
      UNRELATED,
    ]);
    const logger = createLogger();

    const result = await run(store, logger);

    expect(result).toEqual({ secretEntriesRemoved: 3, manifestRemoved: true });
    expect([...store.keys]).toEqual([UNRELATED]);
    expect(store.delete).not.toHaveBeenCalled();
    expect(fs.existsSync(manifestPath)).toBe(false);
    expect(logger.debug).toHaveBeenCalledTimes(1);
    expect(logger.debug).toHaveBeenCalledWith(expect.any(String), {
      secretEntriesRemoved: 3,
      manifestRemoved: true,
    });
  });

  it('is a no-op on the second run', async () => {
    writeManifest(validManifest('github'));
    const store = createStore([config('github'), API_KEY]);
    const logger = createLogger();
    await run(store, logger);
    logger.debug.mockClear();

    const second = await run(store, logger);

    expect(second).toEqual({ secretEntriesRemoved: 0, manifestRemoved: false });
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it('strands nothing when another host (own store) deleted the manifest first', async () => {
    writeManifest(validManifest('github'));
    const cliStore = createStore([]); // the CLI profile never used Smithery
    const electronStore = createStore([config('github'), API_KEY, UNRELATED]);

    // The CLI starts first and retires the shared manifest.
    expect(await run(cliStore)).toEqual({
      secretEntriesRemoved: 0,
      manifestRemoved: true,
    });
    // Electron starts later with no manifest and still cleans its own store.
    expect(await run(electronStore)).toEqual({
      secretEntriesRemoved: 2,
      manifestRemoved: false,
    });
    expect([...electronStore.keys]).toEqual([UNRELATED]);
  });

  it.each([
    ['invalid JSON', '{ not json'],
    ['a wrong shape', JSON.stringify({ version: 1, servers: [] })],
  ])(
    'deletes a manifest holding %s and still removes every legacy entry',
    async (_label, content) => {
      writeManifest(content);
      const store = createStore([config('orphan'), API_KEY]);

      const result = await run(store);

      expect(result).toEqual({
        secretEntriesRemoved: 2,
        manifestRemoved: true,
      });
      expect(fs.existsSync(manifestPath)).toBe(false);
      expect(store.keys.size).toBe(0);
    },
  );

  it('keeps the manifest and never rejects when the purge fails', async () => {
    writeManifest(validManifest('github'));
    const store = createStore([config('github')]);
    store.deleteKeysWithPrefix.mockRejectedValueOnce(
      new Error('disk full: /secret/path'),
    );
    const logger = createLogger();

    const result = await run(store, logger);

    expect(result).toEqual({ secretEntriesRemoved: 0, manifestRemoved: false });
    expect(fs.existsSync(manifestPath)).toBe(true);
    // Fixed category only, never the error text.
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('disk full');
  });

  it('falls back to exact-key deletes on a store that cannot list its keys', async () => {
    writeManifest(validManifest('github'));
    const store = createListlessStore([config('github'), API_KEY, UNRELATED]);

    const result = await run(store);

    expect(store.delete).toHaveBeenCalledWith(API_KEY);
    expect(store.delete).toHaveBeenCalledWith(config('github'));
    expect(result.manifestRemoved).toBe(true);
    expect([...store.keys]).toEqual([UNRELATED]);
  });

  it('never logs a secret key or a server key', async () => {
    writeManifest(validManifest('private-server'));
    const store = createStore([config('private-server'), API_KEY]);
    const logger = createLogger();

    await run(store, logger);

    const logged = JSON.stringify(logger.debug.mock.calls);
    expect(logged).not.toContain('private-server');
    expect(logged).not.toContain('apiKey');
  });
});

describe('runLegacySmitheryCleanup', () => {
  let dir: string;
  let manifestPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-smithery-run-'));
    manifestPath = path.join(dir, 'smithery-installed.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('cleans the bound secret store and the injected manifest path', async () => {
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ version: 1, servers: { a: { serverKey: 'a' } } }),
      'utf8',
    );
    const store = createStore([config('a'), API_KEY]);
    const logger = createLogger();
    const container = tsyringeContainer.createChildContainer();
    container.registerInstance(PLATFORM_TOKENS.SECRET_STORAGE, store);

    await runLegacySmitheryCleanup(container, logger, { manifestPath });

    expect(store.keys.size).toBe(0);
    expect(fs.existsSync(manifestPath)).toBe(false);
    expect(logger.debug).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the host binds no secret store', async () => {
    fs.writeFileSync(manifestPath, 'not json', 'utf8');
    const logger = createLogger();
    const container = tsyringeContainer.createChildContainer();

    await runLegacySmitheryCleanup(container, logger, { manifestPath });

    expect(fs.existsSync(manifestPath)).toBe(true);
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it('resolves without throwing when the secret store cannot be resolved', async () => {
    const logger = createLogger();
    const container = tsyringeContainer.createChildContainer();
    container.register(PLATFORM_TOKENS.SECRET_STORAGE, {
      useFactory: () => {
        throw new Error('resolve failed');
      },
    });

    await expect(
      runLegacySmitheryCleanup(container, logger, { manifestPath }),
    ).resolves.toBeUndefined();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining('secret storage unavailable'),
    );
  });

  it('resolves without throwing on a disposed container', async () => {
    const logger = createLogger();
    const container = tsyringeContainer.createChildContainer();
    await container.dispose();

    await expect(
      runLegacySmitheryCleanup(container, logger, { manifestPath }),
    ).resolves.toBeUndefined();
  });
});
