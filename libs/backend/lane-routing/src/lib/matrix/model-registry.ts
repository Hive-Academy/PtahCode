import type { Effort } from '@ptah-extension/shared';
import type { StrengthProfile } from './matrix.types';

interface ModelAlias {
  readonly family: string;
  readonly nativeId: string;
  readonly fixedEffort?: Effort;
}

export interface ModelRecord {
  readonly id: string;
  readonly lineage: string;
  readonly series: string;
  readonly aliases: readonly ModelAlias[];
  readonly predecessorId?: string;
}

interface IdentityTier {
  readonly match: StrengthProfile['match'];
  readonly ids: readonly string[];
}

/** Reviewed aliases only. Never infer a canonical id from a provider string. */
export class ModelRegistry {
  private readonly records = new Map<string, ModelRecord>();
  private readonly aliases = new Map<
    string,
    { record: ModelRecord; fixedEffort?: Effort }
  >();

  constructor(records: readonly ModelRecord[]) {
    for (const record of records) {
      if (this.records.has(record.id))
        throw new Error('Duplicate model identity');
      this.records.set(record.id, record);
      for (const { family, nativeId, fixedEffort } of record.aliases) {
        const key = JSON.stringify([family, nativeId]);
        if (this.aliases.has(key)) throw new Error('Duplicate model alias');
        this.aliases.set(key, { record, fixedEffort });
      }
    }
    for (const record of records) this.ancestors(record);
  }

  has(id: string): boolean {
    return this.records.has(id);
  }

  modelAliases(): readonly ModelAlias[] {
    return [...this.records.values()].flatMap((record) => record.aliases);
  }

  lookup(family: string, nativeId: string) {
    return this.aliases.get(JSON.stringify([family, nativeId]));
  }

  tiers(id: string): IdentityTier[] {
    const record = this.records.get(id);
    if (!record) return [];
    const ancestors = this.ancestors(record);
    const peers = [...this.records.values()].filter(
      (other) =>
        other.series === record.series &&
        other.id !== id &&
        !ancestors.includes(other.id),
    );
    return [
      { match: 'exact', ids: [id] },
      ...ancestors.map((parent) => ({
        match: 'lineage' as const,
        ids: [parent],
      })),
      { match: 'series', ids: peers.map((peer) => peer.id) },
    ];
  }

  private ancestors(record: ModelRecord): string[] {
    const seen = new Set([record.id]);
    let parentId = record.predecessorId;
    const result: string[] = [];
    while (parentId !== undefined) {
      if (seen.has(parentId)) throw new Error('Cyclic model ancestry');
      const parent = this.records.get(parentId);
      if (
        !parent ||
        parent.series !== record.series ||
        parent.lineage !== record.lineage
      )
        throw new Error('Invalid model predecessor');
      seen.add(parentId);
      result.push(parentId);
      parentId = parent.predecessorId;
    }
    return result;
  }
}

function codex(
  id: string,
  series: string,
  predecessorId?: string,
): ModelRecord {
  return {
    id,
    series,
    lineage: series,
    predecessorId,
    aliases: [{ family: 'codex', nativeId: id }],
  };
}

// Only combinations enumerated in the Antigravity adapter catalog fixture.
function antigravity(id: string, efforts: readonly Effort[]): ModelAlias[] {
  return efforts.map((fixedEffort) => ({
    family: 'antigravity',
    nativeId: id + '-' + fixedEffort,
    fixedEffort,
  }));
}
const standard = ['low', 'medium', 'high'] as const;
const extended = [...standard, 'xhigh'] as const;

// Seed catalog and R2 identity evidence. Keep separate GPT tiers isolated.
export const MODEL_REGISTRY = new ModelRegistry([
  codex('gpt-6-astra', 'gpt-6-astra'),
  codex('gpt-6.2-astra', 'gpt-6-astra', 'gpt-6-astra'),
  codex('gpt-6.3-astra', 'gpt-6-astra', 'gpt-6.2-astra'),
  codex('gpt-6-sol', 'gpt-6-sol'),
  codex('gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-sol'),
  codex('gpt-6.2-sol', 'gpt-6-sol', 'gpt-6.1-sol'),
  codex('gpt-6.1-terra', 'gpt-6-terra'),
  codex('gpt-6-luna', 'gpt-6-luna'),
  codex('gpt-5.6-terra', 'gpt-5-terra'),
  codex('gpt-5.6-sol', 'gpt-5-sol'),
  codex('gpt-5.6-luna', 'gpt-5-luna'),
  {
    id: 'gemini-4-hydrogen',
    series: 'gemini-4-pro',
    lineage: 'gemini-4-pro',
    aliases: antigravity('gemini-4-hydrogen', extended),
  },
  {
    id: 'gemini-4-neon',
    series: 'gemini-4-pro',
    lineage: 'gemini-4-pro',
    predecessorId: 'gemini-4-hydrogen',
    aliases: antigravity('gemini-4-neon', extended),
  },
  ...['claude-opus-5-5', 'claude-sonnet-5-5'].map((id) => ({
    id,
    series: id,
    lineage: id,
    aliases: [
      { family: 'claude-cli', nativeId: id },
      { family: 'claude', nativeId: id },
      ...antigravity(id, standard),
    ],
  })),
]);
