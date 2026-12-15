import { createHash } from 'node:crypto';
import { normalizeCodexHomeKey } from '@ptah-extension/codex-runtime';
import type { IStateStorage } from '@ptah-extension/platform-core';

const KEY = 'codex.connectionActivation.v1';
type Marker =
  | { ptahActivated: true; activeAccountConfirmed: false }
  | { ptahActivated: false; activeAccountConfirmed: true };

interface ActivationData {
  slotGeneration: number;
  homes: Record<string, Marker>;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function valid(value: unknown): value is ActivationData {
  if (!record(value) || Object.keys(value).length !== 2 ||
      typeof value['slotGeneration'] !== 'number' ||
      !Number.isSafeInteger(value['slotGeneration']) || value['slotGeneration'] < 0 ||
      !record(value['homes'])) return false;
  return Object.entries(value['homes']).every(([digest, marker]) =>
    /^[a-f0-9]{64}$/.test(digest) && record(marker) &&
    Object.keys(marker).length === 2 &&
    typeof marker['ptahActivated'] === 'boolean' &&
    typeof marker['activeAccountConfirmed'] === 'boolean' &&
    marker['ptahActivated'] !== marker['activeAccountConfirmed'],
  );
}

export function codexHomeDigest(home: string): string {
  return createHash('sha256')
    .update(normalizeCodexHomeKey(home, process.platform))
    .digest('hex');
}

// A failed durable update can leave a speculative value visible through get().
const failed = new WeakSet<IStateStorage>();

/** Global state shared by every home. The host serializes transitions. */
export class CodexActivationState {
  constructor(private readonly storage?: IStateStorage) {}

  read(home: string) {
    const data = this.load();
    if (!data) return undefined;
    const marker = data.homes[codexHomeDigest(home)];
    return {
      slotGeneration: data.slotGeneration,
      ptahActivated: marker?.ptahActivated === true,
      activeAccountConfirmed: marker?.activeAccountConfirmed === true,
    };
  }

  async set(home: string, owner: 'ptah' | 'external' | undefined, force = false): Promise<boolean> {
    const data = this.load();
    if (!data) return false;
    const digest = codexHomeDigest(home);
    const homes = { ...data.homes };
    if (owner === undefined) {
      if (!force && !homes[digest]) return true;
      delete homes[digest];
    } else {
      homes[digest] = owner === 'ptah'
        ? { ptahActivated: true, activeAccountConfirmed: false }
        : { ptahActivated: false, activeAccountConfirmed: true };
    }
    return this.persist({ slotGeneration: data.slotGeneration, homes });
  }

  /** Must succeed before replacing or deleting the shared slot. */
  async invalidateSlot(): Promise<boolean> {
    const data = this.load();
    if (!data) return false;
    return this.persist({ slotGeneration: data.slotGeneration + 1, homes: {} });
  }

  private load(): ActivationData | undefined {
    if (!this.storage || failed.has(this.storage)) return undefined;
    try {
      const data = this.storage.get<unknown>(KEY);
      if (data === undefined) return { slotGeneration: 0, homes: {} };
      if (valid(data)) return data;
    } catch {
      // degradation-audit: reported - no trustworthy ownership or consent.
    }
    failed.add(this.storage);
    return undefined;
  }

  private async persist(data: ActivationData): Promise<boolean> {
    if (!this.storage || !valid(data)) return false;
    try {
      await this.storage.update(KEY, data);
      const stored = this.load();
      if (stored && stored.slotGeneration === data.slotGeneration &&
          JSON.stringify(stored.homes) === JSON.stringify(data.homes)) return true;
    } catch {
      // degradation-audit: reported - never expose storage error payloads.
    }
    failed.add(this.storage);
    return false;
  }
}
