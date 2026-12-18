/**
 * Project discovery uses the exact comparison from
 * apps/ptah-electron/src/remote-access/remote-workspace-admission.ts.
 * Windows can have case-sensitive directories. Only normalize the drive and separators.
 */
import { constants, open, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';

export interface ContainmentDeps {
  platform: NodeJS.Platform;
  realpath(target: string): Promise<string>;
  stat(target: string): Promise<{ dev: number; ino: number; isFile(): boolean }>;
}

const nodeDeps: ContainmentDeps = {
  platform: process.platform,
  realpath: (target) => realpath(target),
  stat: (target) => stat(target),
};

/**
 * A path admitted inside the workspace root, with the device/inode pair
 * `stat` reported at that instant. `readContainedText` re-checks the opened
 * file against this pair so a parent directory replaced after validation
 * (a race `O_NOFOLLOW` alone cannot catch, since it only guards the final
 * path component) is refused rather than silently read.
 */
export interface ContainedFile {
  readonly realPath: string;
  readonly dev: number;
  readonly ino: number;
}

const canonicalRoot = Symbol('ContainedRoot');
export type ContainedRoot = { readonly [canonicalRoot]: string };

function comparable(value: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return value;
  const slashes = value.replace(/\//g, '\\');
  return /^[a-z]:/.test(slashes)
    ? slashes[0].toUpperCase() + slashes.slice(1)
    : slashes;
}

function isInside(
  root: string,
  candidate: string,
  platform: NodeJS.Platform,
): boolean {
  const api = platform === 'win32' ? path.win32 : path.posix;
  if (candidate === root) return true;
  const prefix = root.endsWith(api.sep) ? root : root + api.sep;
  return candidate.startsWith(prefix);
}

export async function resolveProjectRoot(
  workspaceRoot: string,
  deps: ContainmentDeps = nodeDeps,
): Promise<ContainedRoot | null> {
  try {
    const real = await deps.realpath(workspaceRoot);
    return { [canonicalRoot]: comparable(real, deps.platform) };
  } catch {
    // degradation-audit: optional-capability - a workspace root that cannot
    // be realpath'd (ENOENT, ELOOP, EACCES, ...) is not a usable containment
    // boundary; every caller already treats a null root as "cannot admit
    // anything here," which is the correct fail-closed response to any of
    // these errors, not a swallowed bug.
    return null;
  }
}

export async function realpathWithin(
  candidate: string,
  root: ContainedRoot,
  deps: ContainmentDeps = nodeDeps,
): Promise<string | null> {
  try {
    const real = comparable(await deps.realpath(candidate), deps.platform);
    return isInside(root[canonicalRoot], real, deps.platform) ? real : null;
  } catch {
    // degradation-audit: optional-capability - same fail-closed posture as
    // resolveProjectRoot above: a candidate that cannot be realpath'd is
    // refused the same as one that resolves outside the root, and every
    // caller already handles null as "not admitted."
    return null;
  }
}

/**
 * Like {@link realpathWithin}, but for a path whose content a caller is
 * about to read. Captures the device/inode pair at validation time so
 * {@link readContainedText} can refuse to read a different object than the
 * one it validated, even if a parent directory is replaced afterward.
 */
export async function containedFile(
  candidate: string,
  root: ContainedRoot,
  deps: ContainmentDeps = nodeDeps,
): Promise<ContainedFile | null> {
  try {
    const real = comparable(await deps.realpath(candidate), deps.platform);
    if (!isInside(root[canonicalRoot], real, deps.platform)) return null;
    const info = await deps.stat(real);
    // `stat` never blocks on a FIFO even with no writer connected, unlike
    // `open`. Rejecting a non-regular target here means a symlink to a
    // named pipe is refused before readContainedText ever reaches `open`,
    // instead of hanging the caller indefinitely.
    if (!info.isFile()) return null;
    return { realPath: real, dev: info.dev, ino: info.ino };
  } catch {
    // degradation-audit: optional-capability - same fail-closed posture as
    // realpathWithin above: a candidate whose realpath or stat call fails is
    // refused, never admitted, and every caller already treats null as "not
    // admitted."
    return null;
  }
}

export async function readContainedText(
  file: ContainedFile,
  root: ContainedRoot,
  deps: ContainmentDeps = nodeDeps,
): Promise<string> {
  // `containedFile` may have validated this path a scan or more ago. A
  // parent directory can be swapped back to something legitimate-looking
  // after an earlier, narrower race (see the dev/ino check below) already
  // got past that validation. Re-resolving right here, immediately before
  // the open, shrinks the still-exploitable window down to the two syscalls
  // that follow with no application code between them.
  const recheck = comparable(await deps.realpath(file.realPath), deps.platform);
  if (!isInside(root[canonicalRoot], recheck, deps.platform)) {
    throw new Error(
      'Containment check invalidated: the path left the workspace root before it was read',
    );
  }
  const handle = await open(
    file.realPath,
    // O_NONBLOCK: a FIFO that passed containedFile's check can still be
    // swapped in before this open runs. Without it, opening a named pipe
    // with no writer connected blocks indefinitely; with it, the open
    // returns immediately and the isFile check below refuses it.
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) {
      throw new Error('Expected a regular file');
    }
    // The recheck above and this open are still two separate syscalls: a
    // parent directory swapped in the gap between them would make `open`
    // follow a different object than the one just re-validated. Comparing
    // device/inode catches that even though the path string is identical
    // either way.
    if (opened.dev !== file.dev || opened.ino !== file.ino) {
      throw new Error(
        'Containment check invalidated: the file changed after validation',
      );
    }
    return await handle.readFile('utf-8');
  } finally {
    await handle.close();
  }
}
