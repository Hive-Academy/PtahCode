import * as path from 'node:path';
import { readFile, realpath, stat } from 'node:fs/promises';
import { worktreePathKey } from './worktree-mutation';
import type { GitWorktreeInfo } from '@ptah-extension/shared';

// Remember where to ask Git even if an open linked checkout loses its .git
// file. A listing is provenance only. It never authorizes a later task read.
const owners = new Map<string, string>();
const removing = new Set<string>();
let removalEpoch = 0;

async function actualPath(root: string): Promise<string> {
  return realpath(root).catch(() => root);
}

export async function rememberWorktreeListing(
  rows: readonly GitWorktreeInfo[], canonicalKeys?: readonly string[],
): Promise<void> {
  const main = rows.find(row => row.isMain);
  if (!main || rows.length < 2) return;
  const owner = await actualPath(main.path);
  await Promise.all(rows.map(async (row, index) => {
    if (row.isMain) return;
    owners.set(canonicalKeys?.[index] ?? worktreePathKey(await actualPath(row.path)), owner);
    owners.set(worktreePathKey(row.path), owner);
  }));
}

/** Capture the identity before the host publishes a workspace selected outside the Git panel. */
export async function rememberOpenedTaskWorktree(folder: string): Promise<void> {
  try {
    const root = await realpath(folder);
    const marker = path.join(root, '.git');
    if (!(await stat(marker)).isFile()) return;
    const pointer = /^gitdir: ([^\r\n]+)/.exec(await readFile(marker, 'utf8'))?.[1];
    if (!pointer || path.basename(path.dirname(path.resolve(root, pointer))) !== 'worktrees') return;
    const owner = knownWorktreeOwner(root) ?? root;
    owners.set(worktreePathKey(folder), owner);
    owners.set(worktreePathKey(root), owner);
  } catch {
    // Ordinary folders have no Git metadata.
  }
}

export function rememberRemovedTaskWorktree(folder: string): void {
  const key = worktreePathKey(folder);
  if (!owners.has(key)) owners.set(key, folder);
  removalEpoch++;
}

export function knownWorktreeOwner(canonicalCandidate: string): string | undefined {
  return owners.get(worktreePathKey(canonicalCandidate));
}

export function worktreeRemovalEpoch(): number {
  return removalEpoch;
}

export function isWorktreeBeingRemoved(canonicalCandidate: string): boolean {
  return removing.has(worktreePathKey(canonicalCandidate));
}

/** Called under the repository mutation lease, immediately around Git remove. */
export function beginWorktreeRemoval(canonicalRoot: string, owner: string): () => void {
  const key = worktreePathKey(canonicalRoot);
  owners.set(key, owner);
  removing.add(key);
  removalEpoch++;
  return () => {
    removing.delete(key);
    removalEpoch++;
  };
}
