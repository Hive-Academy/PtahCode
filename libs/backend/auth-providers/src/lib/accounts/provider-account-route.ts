import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, lstatSync, mkdirSync, realpathSync, rmdirSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { ClaudeAccountFilesystemIdentity } from '@ptah-extension/auth-providers-tokens';
import { PROVIDER_ACCOUNT_DUPLICATE_ROUTE_SUMMARY, type ProviderAccountResultCode } from '@ptah-extension/shared';

/**
 * Node and SQLite errors can come from another realm (Jest VM, native addon),
 * so `instanceof Error` is unreliable. Read the code structurally.
 */
export function providerAccountErrorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
}

/** Safe failures only: never attach filesystem or SQLite error messages. */
export class ProviderAccountStoreError extends Error {
  constructor(readonly code: Exclude<ProviderAccountResultCode, 'ok'>,
    summary = 'The local account operation could not be completed.') {
    super(summary);
    this.name = 'ProviderAccountStoreError';
  }
}

/** Backend metadata, not an admission certificate or a public routing request. */
export interface CanonicalProviderAccountRoute {
  readonly requestedPath: string;
  readonly canonicalPath: string;
  readonly filesystemIdentity: ClaudeAccountFilesystemIdentity;
  readonly fingerprint: string;
}

export function resolveProviderAccountRoute(directory: string): CanonicalProviderAccountRoute {
  try {
    if (!isAbsolute(directory)) throw new ProviderAccountStoreError('unsupported-source');
    const canonicalPath = realpathSync.native(directory);
    const stat = statSync(canonicalPath, { bigint: true });
    if (!stat.isDirectory() || stat.ino === 0n) {
      throw new ProviderAccountStoreError('unsupported-store');
    }
    const filesystemIdentity = Object.freeze({ volumeId: String(stat.dev), fileId: String(stat.ino) });
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([filesystemIdentity.volumeId, filesystemIdentity.fileId, String(stat.birthtimeNs)])).digest('hex');
    return Object.freeze({ requestedPath: directory, canonicalPath, filesystemIdentity, fingerprint });
  } catch (error: unknown) {
    if (error instanceof ProviderAccountStoreError) throw error;
    throw new ProviderAccountStoreError('unsupported-store');
  }
}

/** Call again immediately before the eventual child launch/action. */
export function revalidateProviderAccountRoute(route: CanonicalProviderAccountRoute): void {
  try {
    const current = resolveProviderAccountRoute(route.requestedPath);
    if (current.canonicalPath !== route.canonicalPath || current.fingerprint !== route.fingerprint ||
      current.filesystemIdentity.volumeId !== route.filesystemIdentity.volumeId ||
      current.filesystemIdentity.fileId !== route.filesystemIdentity.fileId) {
      throw new ProviderAccountStoreError('route-changed');
    }
  } catch {
    throw new ProviderAccountStoreError('route-changed');
  }
}

type DirectoryCommit<T> = (route: CanonicalProviderAccountRoute, validateOwned: () => void) =>
  T extends PromiseLike<unknown> ? never : T;

// Node has no mkdirat. On Linux, pin each parent with O_NOFOLLOW and
// create its child relative to the open descriptor through procfs.
export function withManagedAccountDirectory<T>(storageRoot: string, provider: string, profileId: string,
  commit: DirectoryCommit<T>): T {
  const descriptors: number[] = [];
  const checks: (() => void)[] = [];
  const pin = (directory: string, expected: string): string => {
    const owned = lstatSync(directory, { bigint: true });
    const verify = () => {
      const current = lstatSync(expected, { bigint: true });
      if (!owned.isDirectory() || owned.isSymbolicLink() || !current.isDirectory() || current.isSymbolicLink() ||
        current.dev !== owned.dev || current.ino !== owned.ino || realpathSync.native(expected) !== expected) {
        throw new ProviderAccountStoreError('unsupported-store');
      }
    };
    verify();
    checks.push(verify);
    if (process.platform === 'win32') return expected;
    const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    descriptors.push(fd);
    const pinned = fstatSync(fd, { bigint: true });
    if (pinned.dev !== owned.dev || pinned.ino !== owned.ino) throw new ProviderAccountStoreError('unsupported-store');
    return process.platform === 'linux' ? `/proc/self/fd/${fd}` : expected;
  };
  try {
    let expected = realpathSync.native(storageRoot);
    let parent = pin(expected, expected);
    for (const segment of ['provider-accounts', provider]) {
      const child = join(parent, segment);
      try { mkdirSync(child, { mode: 0o700 }); }
      catch (error) {
        if (providerAccountErrorCode(error) !== 'EEXIST') throw error;
      }
      expected = join(expected, segment);
      parent = pin(child, expected);
    }
    const leaf = join(expected, profileId);
    const verifyParents = () => checks.forEach(check => check());
    verifyParents();
    return withNewProviderAccountDirectory(join(parent, profileId), commit, { leaf, verifyParents });
  } finally {
    for (const fd of descriptors.reverse()) closeSync(fd);
  }
}

/** Creates only the final directory. Existing directories are never adopted.
 * The synchronous callback commits metadata; it must not return a Promise.
 */
export function withNewProviderAccountDirectory<T>(directory: string,
  commit: DirectoryCommit<T>, managed?: { leaf: string; verifyParents(): void }): T {
  if (!isAbsolute(directory)) throw new ProviderAccountStoreError('unsupported-source');
  try { mkdirSync(directory, { mode: 0o700 }); }
  catch (error: unknown) {
    if (providerAccountErrorCode(error) === 'EEXIST') {
      throw new ProviderAccountStoreError('conflict', PROVIDER_ACCOUNT_DUPLICATE_ROUTE_SUMMARY);
    }
    throw new ProviderAccountStoreError('unsupported-store');
  }
  const owned = lstatSync(directory, { bigint: true });
  try {
    managed?.verifyParents();
    const route = resolveProviderAccountRoute(managed?.leaf ?? directory);
    if (managed && route.canonicalPath !== managed.leaf) throw new ProviderAccountStoreError('route-changed');
    const validateOwned = (): void => {
      try {
        managed?.verifyParents();
        const current = lstatSync(directory, { bigint: true });
        const canonical = statSync(realpathSync.native(directory), { bigint: true });
        if (!owned.isDirectory() || owned.isSymbolicLink() || !current.isDirectory() || current.isSymbolicLink() ||
          route.filesystemIdentity.volumeId !== String(owned.dev) || route.filesystemIdentity.fileId !== String(owned.ino) ||
          current.dev !== owned.dev || current.ino !== owned.ino || current.birthtimeNs !== owned.birthtimeNs ||
          !canonical.isDirectory() || canonical.dev !== owned.dev || canonical.ino !== owned.ino) {
          throw new ProviderAccountStoreError('route-changed');
        }
        revalidateProviderAccountRoute(route);
      } catch {
        throw new ProviderAccountStoreError('route-changed');
      }
    };
    validateOwned();
    return commit(route, validateOwned);
  } catch (error: unknown) {
    try {
      const current = lstatSync(directory, { bigint: true });
      // Non-recursive removal also refuses any content written after creation.
      if (!current.isSymbolicLink() && current.dev === owned.dev && current.ino === owned.ino &&
        current.birthtimeNs === owned.birthtimeNs) rmdirSync(directory);
    } catch {
      // degradation-audit: optional-capability — cleanup is best effort; nonempty, replaced or inaccessible directories are preserved and the original error is rethrown
    }
    throw error;
  }
}
