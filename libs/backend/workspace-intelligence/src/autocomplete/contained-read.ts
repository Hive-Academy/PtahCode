/**
 * Project discovery uses the exact comparison from
 * apps/ptah-electron/src/remote-access/remote-workspace-admission.ts.
 * Windows can have case-sensitive directories. Only normalize the drive and separators.
 */
import { constants, open, realpath } from 'node:fs/promises';
import * as path from 'node:path';

export interface ContainmentDeps {
  platform: NodeJS.Platform;
  realpath(target: string): Promise<string>;
}

const nodeDeps: ContainmentDeps = {
  platform: process.platform,
  realpath: (target) => realpath(target),
};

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
    return null;
  }
}

export async function readContainedText(realPath: string): Promise<string> {
  const handle = await open(
    realPath,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    if (!(await handle.stat()).isFile()) {
      throw new Error('Expected a regular file');
    }
    return await handle.readFile('utf-8');
  } finally {
    await handle.close();
  }
}
