/**
 * One-time cleanup of the data the retired Smithery integration left on disk
 * and in the encrypted secret store (TASK_2026_2394 decision 7).
 *
 * What the integration wrote, and what this removes:
 * - Provider-key slot `smithery.apiKey`: the user's Smithery API key.
 * - Provider-key slot `smithery.config.<serverKey>` per install: the encrypted
 *   per-server config blob.
 * - `~/.ptah/smithery-installed.json`: non-secret manifest, `servers` keyed by
 *   the server key of every Smithery install.
 *
 * Every host has its own secret store (Electron, Electron dev and each CLI
 * config directory), but they all share the one manifest in `~/.ptah`. So the
 * slots are not found through the manifest: each host deletes every stored
 * entry under {@link LEGACY_SMITHERY_SECRET_KEY_PREFIX} in its own store, by
 * key only (`ISecretStorage.deleteKeysWithPrefix`). No value is read or
 * decrypted, so an entry that a locked keyring cannot decrypt goes too, and
 * a host that deletes the manifest first strands nothing in another store.
 *
 * Local only: no network call, so a remote connection the user made in the
 * Smithery dashboard stays there. Idempotent by state, so it runs on every
 * startup with no marker file: once nothing is left it writes nothing. It
 * never rejects and logs only at debug level, with counts or a fixed failure
 * category: never a key, a server key, a secret value or error text.
 *
 * The slot ids are dotted connector ids, so a delete is never an SDK auth
 * change (`isSdkAuthSecretKey` in `@ptah-extension/platform-core`) and ends no
 * chat session.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DependencyContainer } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type ISecretStorage,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';

/** Path the retired manifest store wrote to. */
export const LEGACY_SMITHERY_MANIFEST_PATH = path.join(
  os.homedir(),
  '.ptah',
  'smithery-installed.json',
);

/**
 * Secret-store key prefix of every legacy Smithery slot. `AuthSecretsService`
 * stores provider-key slot `<id>` under `ptah.auth.provider.<id>`, and every
 * Smithery slot id started with `smithery.`.
 */
export const LEGACY_SMITHERY_SECRET_KEY_PREFIX = 'ptah.auth.provider.smithery.';

/** Store key of the Smithery API key (slot `smithery.apiKey`). */
export const LEGACY_SMITHERY_API_KEY_SECRET_KEY = `${LEGACY_SMITHERY_SECRET_KEY_PREFIX}apiKey`;

/** Store key prefix of the per-server config blobs (`smithery.config.<k>`). */
export const LEGACY_SMITHERY_CONFIG_SECRET_KEY_PREFIX = `${LEGACY_SMITHERY_SECRET_KEY_PREFIX}config.`;

export interface LegacySmitheryCleanupDeps {
  /**
   * The host's secret store. `deleteKeysWithPrefix` is the normal path; a
   * store without it gets exact-key deletes of the slots the manifest lists.
   */
  readonly storage: Pick<ISecretStorage, 'delete' | 'deleteKeysWithPrefix'>;
  readonly logger: Pick<Logger, 'debug'>;
  /** Manifest location; defaults to {@link LEGACY_SMITHERY_MANIFEST_PATH}. */
  readonly manifestPath?: string;
}

/** What one run removed. Counts only: never a key or a secret value. */
export interface LegacySmitheryCleanupResult {
  /** Store entries removed by the prefix purge; deletes sent without it. */
  readonly secretEntriesRemoved: number;
  readonly manifestRemoved: boolean;
}

export interface LegacySmitheryCleanupRunOptions {
  /** Manifest location; defaults to {@link LEGACY_SMITHERY_MANIFEST_PATH}. */
  readonly manifestPath?: string;
}

const LOG_PREFIX = '[LegacySmitheryCleanup]';

/**
 * Runs the cleanup from a host's startup path (Electron activation, the CLI
 * engine boot). Not part of any DI registration: registration functions run
 * in many specs, and this touches the real `~/.ptah` and the secret store.
 *
 * The secret store is resolved before the first `await`, so a caller that
 * awaits this before it disposes the container never races the teardown. A
 * host without a secret store runs nothing. Never rejects.
 */
export async function runLegacySmitheryCleanup(
  container: DependencyContainer,
  logger: Pick<Logger, 'debug'>,
  options: LegacySmitheryCleanupRunOptions = {},
): Promise<void> {
  let storage: ISecretStorage;
  try {
    if (!container.isRegistered(PLATFORM_TOKENS.SECRET_STORAGE, true)) return;
    storage = container.resolve<ISecretStorage>(PLATFORM_TOKENS.SECRET_STORAGE);
  } catch {
    // degradation-audit: reported - debug log with a fixed category; the
    // next startup tries again.
    logger.debug(`${LOG_PREFIX} Skipped: secret storage unavailable`);
    return;
  }
  await cleanUpLegacySmitheryData({
    storage,
    logger,
    manifestPath: options.manifestPath,
  });
}

type ManifestRead =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'corrupt' }
  | { readonly kind: 'ok'; readonly serverKeys: readonly string[] };

/**
 * Removes the legacy Smithery secret entries and manifest. See the module
 * doc. The manifest is deleted (also when it is not valid JSON or has the
 * wrong shape: no writer exists any more) only after this store's entries
 * are gone. A manifest that cannot be read is kept for the next startup.
 */
export async function cleanUpLegacySmitheryData(
  deps: LegacySmitheryCleanupDeps,
): Promise<LegacySmitheryCleanupResult> {
  const manifestPath = deps.manifestPath ?? LEGACY_SMITHERY_MANIFEST_PATH;
  const manifest = readManifest(manifestPath, deps.logger);

  const secrets =
    typeof deps.storage.deleteKeysWithPrefix === 'function'
      ? await purgeByPrefix(deps)
      : await deleteListedKeys(deps, manifest);

  const manifestRemoved =
    secrets.complete &&
    (manifest.kind === 'ok' || manifest.kind === 'corrupt') &&
    removeManifest(manifestPath, deps.logger);

  if (secrets.removed > 0 || manifestRemoved) {
    deps.logger.debug(`${LOG_PREFIX} Removed legacy Smithery data`, {
      secretEntriesRemoved: secrets.removed,
      manifestRemoved,
    });
  }
  return { secretEntriesRemoved: secrets.removed, manifestRemoved };
}

interface SecretsOutcome {
  readonly removed: number;
  /** False when a delete failed: the manifest is kept for the next start. */
  readonly complete: boolean;
}

async function purgeByPrefix(
  deps: LegacySmitheryCleanupDeps,
): Promise<SecretsOutcome> {
  try {
    const removed =
      (await deps.storage.deleteKeysWithPrefix?.(
        LEGACY_SMITHERY_SECRET_KEY_PREFIX,
      )) ?? 0;
    return { removed, complete: true };
  } catch {
    // degradation-audit: reported - debug log with a fixed category; the
    // manifest is kept and the next startup retries the purge.
    deps.logger.debug(`${LOG_PREFIX} Secret purge failed; retried next start`);
    return { removed: 0, complete: false };
  }
}

/**
 * Fallback for a store that cannot list its keys: deletes, by exact key and
 * without a read, the API key and the config slot of each server key the
 * manifest lists. A corrupt or unreadable manifest lists no server key.
 */
async function deleteListedKeys(
  deps: LegacySmitheryCleanupDeps,
  manifest: ManifestRead,
): Promise<SecretsOutcome> {
  const keys = [
    LEGACY_SMITHERY_API_KEY_SECRET_KEY,
    ...(manifest.kind === 'ok'
      ? manifest.serverKeys.map(
          (serverKey) =>
            `${LEGACY_SMITHERY_CONFIG_SECRET_KEY_PREFIX}${serverKey}`,
        )
      : []),
  ];
  let removed = 0;
  let complete = true;
  for (const key of keys) {
    try {
      await deps.storage.delete(key);
      removed += 1;
    } catch {
      // degradation-audit: reported - counted below; the manifest is kept
      // and the next startup retries this key.
      complete = false;
    }
  }
  if (!complete) {
    deps.logger.debug(`${LOG_PREFIX} Secret delete failed; retried next start`);
  }
  return { removed, complete };
}

function readManifest(
  manifestPath: string,
  logger: Pick<Logger, 'debug'>,
): ManifestRead {
  let raw: string;
  try {
    raw = fs.readFileSync(manifestPath, 'utf8');
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return { kind: 'absent' };
    // degradation-audit: reported - debug log with a fixed category; the
    // file is kept for the next startup.
    logger.debug(`${LOG_PREFIX} Manifest unreadable; kept for the next start`);
    return { kind: 'unreadable' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Not JSON: reported as corrupt, which deletes the file (see the caller).
    parsed = undefined;
  }
  const serverKeys = serverKeysOf(parsed);
  return serverKeys === null ? { kind: 'corrupt' } : { kind: 'ok', serverKeys };
}

/**
 * Server keys of a `{ servers: { [serverKey]: { serverKey } } }` manifest:
 * every map key plus every record's own string `serverKey`, so a record whose
 * two disagree loses both slots. Null when the shape is wrong.
 */
function serverKeysOf(parsed: unknown): readonly string[] | null {
  if (!isRecord(parsed) || !isRecord(parsed['servers'])) return null;
  const keys = new Set<string>();
  for (const [key, record] of Object.entries(parsed['servers'])) {
    if (key !== '') keys.add(key);
    if (isRecord(record)) {
      const own = record['serverKey'];
      if (typeof own === 'string' && own !== '') keys.add(own);
    }
  }
  return [...keys];
}

function removeManifest(
  manifestPath: string,
  logger: Pick<Logger, 'debug'>,
): boolean {
  try {
    fs.unlinkSync(manifestPath);
    return true;
  } catch {
    // degradation-audit: reported - debug log with a fixed category; the
    // next startup finds the file again and retries the delete.
    logger.debug(`${LOG_PREFIX} Manifest delete failed; retried next start`);
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Structural, not `instanceof`: Node's fs errors can come from another realm. */
function isErrnoCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}
