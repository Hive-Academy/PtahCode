import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { PhaseKind } from '@ptah-extension/shared';

export interface WorktreeRegistration {
  overlapped: boolean | null;
  unregister(): void;
}

const unjoined: WorktreeRegistration = { overlapped: null, unregister: () => undefined };

/**
 * Walk up to the nearest `.git` entry (file or directory, so a linked
 * worktree's own `.git` file stops the walk at its own root and never at
 * the main checkout it lives under, e.g. under `.claude-worktrees/`) and
 * return the real path of the directory that holds it. Never spawns Git.
 * Null when no `.git` entry is found before the filesystem root.
 */
function gitRootRealPath(worktreePath: string): string | null {
  let dir = resolve(worktreePath);
  for (;;) {
    if (existsSync(join(dir, '.git'))) {
      try {
        const real = realpathSync(dir);
        return process.platform === 'win32' ? real.toLowerCase() : real;
      } catch {
        // degradation-audit: optional-capability — an unresolvable Git root makes overlap unobservable, never false.
        return null;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Reserve synchronously, before even resolving HEAD. Keep the handle through the final read. */
export class ActiveWorktreeRegistry {
  private readonly active = new Map<string, Map<string, WorktreeRegistration>>();

  register(worktreePath: string, agentId: string, phase: PhaseKind | null): WorktreeRegistration {
    // A review phase is deliberately never joined to the registry (it is
    // expected to run beside the lane it reviews), so its own coverage is
    // never checked: unknown, not the observed isolation that `false` means.
    if (phase === 'review' || phase?.endsWith('-review')) return unjoined;
    // Two lanes in different subdirectories of one worktree, or one lane
    // reached through a symlink, must key on the same real Git root to be
    // seen as sharing it. Without a resolvable root, isolation cannot be
    // observed either: unknown, not the false that would claim it was checked.
    const key = gitRootRealPath(worktreePath);
    if (key === null) return unjoined;
    const runs = this.active.get(key) ?? new Map<string, WorktreeRegistration>();
    const registration: WorktreeRegistration = {
      overlapped: false,
      unregister: () => {
        if (runs.get(agentId) !== registration) return;
        runs.delete(agentId);
        if (!runs.size) this.active.delete(key);
      },
    };
    const existing = runs.get(agentId);
    if (existing) return existing;
    for (const other of runs.values()) {
      other.overlapped = registration.overlapped = true;
    }
    runs.set(agentId, registration);
    this.active.set(key, runs);
    return registration;
  }
}
