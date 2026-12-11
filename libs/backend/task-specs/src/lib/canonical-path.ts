/**
 * Path identity for "is this the same checkout?" (TASK_2026_2412 S1).
 *
 * Two rules share one spelling so that the per-task read admission
 * (`tasks-rpc.handlers.ts`) and the task link resolver never disagree about
 * which worktree a path names:
 *
 * - {@link pathIdentity}: the normalised spelling — {@link normalizeWorkspaceRoot}
 *   (absolute, host separators, no trailing separator), lower-cased on Windows.
 *   No I/O.
 * - {@link canonicalPath}: the same, applied to `realpath(value)`, so a
 *   symlink, a junction or an 8.3 short name resolves to the directory it
 *   points at. `null` when the path cannot be resolved.
 */
import { realpath } from 'node:fs/promises';
import * as path from 'path';
import type { IFileSystemProvider } from '@ptah-extension/platform-core';
import { CARRIER_FILE } from '@ptah-extension/shared';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';

/** Normalised spelling of a path, case-insensitive on Windows. No I/O. */
export function pathIdentity(value: string): string {
  const normalized = normalizeWorkspaceRoot(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** Platform-appropriate comparison key for a resolved filesystem path. */
export function canonicalKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** True when `child` is strictly inside `parent` after canonical resolution. */
export function isStrictlyInside(parent: string, child: string): boolean {
  const relative = path.relative(canonicalKey(parent), canonicalKey(child));
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** Outcome of canonical carrier containment resolution. */
export type ContainedCarrierResolution =
  | { ok: true; carrier: string; lockKey: string }
  | { ok: false; reason: 'not_found' | 'escaped' | 'error'; error?: unknown };

/** True for an `ENOENT` error from the filesystem provider. */
function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

/**
 * Resolve `root`, `.ptah/specs`, the task folder, and `task.md` through
 * `fs.realpath`, verifying each step stays strictly inside its parent and
 * directly under that checkout's canonical `.ptah/specs` root.
 *
 * Returns the verified canonical carrier path so callers lock, read, or write
 * the exact destination that passed containment.
 */
export async function resolveContainedCarrierPath(
  fs: Pick<IFileSystemProvider, 'realpath'>,
  root: string,
  folderName: string,
): Promise<ContainedCarrierResolution> {
  const specsDir = path.join(root, '.ptah', 'specs');
  const folder = path.join(specsDir, folderName);
  const carrier = path.join(folder, CARRIER_FILE);

  const resolveOrFail = async (
    target: string,
  ): Promise<
    | { ok: true; value: string }
    | { ok: false; reason: 'not_found' | 'error'; error: unknown }
  > => {
    try {
      return { ok: true, value: await fs.realpath(target) };
    } catch (error: unknown) {
      return {
        ok: false,
        reason: isNotFound(error) ? 'not_found' : 'error',
        error,
      };
    }
  };

  const canonicalRoot = await resolveOrFail(root);
  if (!canonicalRoot.ok) return canonicalRoot;

  const canonicalSpecsDir = await resolveOrFail(specsDir);
  if (!canonicalSpecsDir.ok) return canonicalSpecsDir;
  if (!isStrictlyInside(canonicalRoot.value, canonicalSpecsDir.value)) {
    return { ok: false, reason: 'escaped' };
  }

  const canonicalFolder = await resolveOrFail(folder);
  if (!canonicalFolder.ok) return canonicalFolder;
  if (
    !isStrictlyInside(canonicalSpecsDir.value, canonicalFolder.value) ||
    canonicalKey(path.dirname(canonicalFolder.value)) !==
      canonicalKey(canonicalSpecsDir.value)
  ) {
    return { ok: false, reason: 'escaped' };
  }

  const canonicalCarrier = await resolveOrFail(carrier);
  if (!canonicalCarrier.ok) return canonicalCarrier;
  if (
    !isStrictlyInside(canonicalFolder.value, canonicalCarrier.value) ||
    canonicalKey(path.dirname(canonicalCarrier.value)) !==
      canonicalKey(canonicalFolder.value)
  ) {
    return { ok: false, reason: 'escaped' };
  }

  return {
    ok: true,
    carrier: canonicalCarrier.value,
    lockKey: canonicalKey(canonicalCarrier.value),
  };
}

/**
 * Identity of an existing path through `realpath`, or `null` when it cannot
 * be resolved (it does not exist, or cannot be read).
 */
export async function canonicalPath(value: string): Promise<string | null> {
  try {
    return pathIdentity(await realpath(value));
  } catch {
    // degradation-audit: optional-capability - an unresolvable path has no
    // canonical identity; each caller decides what that means (the admission
    // path refuses it, the link resolver falls back to its spelling).
    return null;
  }
}
