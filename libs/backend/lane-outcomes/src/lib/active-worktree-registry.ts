import { resolve } from 'node:path';
import type { PhaseKind } from '@ptah-extension/shared';

export interface WorktreeRegistration {
  overlapped: boolean;
  unregister(): void;
}

/** Reserve synchronously, before even resolving HEAD. Keep the handle through the final read. */
export class ActiveWorktreeRegistry {
  private readonly active = new Map<string, Map<string, WorktreeRegistration>>();

  register(worktreePath: string, agentId: string, phase: PhaseKind | null): WorktreeRegistration {
    const key = process.platform === 'win32' ? resolve(worktreePath).toLowerCase() : resolve(worktreePath);
    const runs = this.active.get(key) ?? new Map<string, WorktreeRegistration>();
    const registration: WorktreeRegistration = {
      overlapped: false,
      unregister: () => {
        if (runs.get(agentId) !== registration) return;
        runs.delete(agentId);
        if (!runs.size) this.active.delete(key);
      },
    };
    if (phase === 'review' || phase?.endsWith('-review')) return registration;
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
