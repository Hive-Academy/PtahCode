import {
  MODEL_REGISTRY,
  ModelRegistry,
  type ModelRecord,
} from './model-registry';

const base: ModelRecord = {
  id: 'base',
  series: 'one',
  lineage: 'a',
  aliases: [{ family: 'codex', nativeId: 'base' }],
};
const next: ModelRecord = {
  ...base,
  id: 'next',
  aliases: [],
  predecessorId: 'base',
};

describe('model identity', () => {
  it('only resolves reviewed provider and native-id pairs', () => {
    expect(
      MODEL_REGISTRY.lookup('antigravity', 'gemini-4-neon-high'),
    ).toMatchObject({ record: { id: 'gemini-4-neon' }, fixedEffort: 'high' });
    expect(
      MODEL_REGISTRY.lookup('codex', 'gemini-4-neon-high'),
    ).toBeUndefined();
    expect(
      MODEL_REGISTRY.lookup('antigravity', 'gemini-4-neon-max'),
    ).toBeUndefined();
    expect(MODEL_REGISTRY.lookup('codex', 'GPT-6.3-ASTRA')).toBeUndefined();
    expect(MODEL_REGISTRY.lookup('claude', 'opus')).toBeUndefined();
    expect(MODEL_REGISTRY.lookup('claude', 'claude-opus-5-5')?.record).toBe(
      MODEL_REGISTRY.lookup('antigravity', 'claude-opus-5-5-medium')?.record,
    );
  });
  it('keeps explicit ancestors nearest first and unrelated tiers separate', () => {
    expect(MODEL_REGISTRY.tiers('gpt-6.3-astra')).toEqual([
      { match: 'exact', ids: ['gpt-6.3-astra'] },
      { match: 'lineage', ids: ['gpt-6.2-astra'] },
      { match: 'lineage', ids: ['gpt-6-astra'] },
      { match: 'series', ids: [] },
    ]);
    expect(MODEL_REGISTRY.tiers('gemini-4-neon')[1]).toEqual({
      match: 'lineage',
      ids: ['gemini-4-hydrogen'],
    });
    expect(MODEL_REGISTRY.tiers('gpt-6.4-astra')).toEqual([]);
  });
  it('does not treat a shared lineage label as an implicit predecessor', () => {
    const registry = new ModelRegistry([
      base,
      { ...next, predecessorId: undefined },
    ]);
    expect(registry.tiers('next')[1]).toEqual({
      match: 'series',
      ids: ['base'],
    });
  });
  it('rejects ambiguous ids, aliases, missing parents, cycles and invalid ancestry', () => {
    for (const records of [
      [base, base],
      [base, { ...next, aliases: base.aliases }],
      [next],
      [{ ...base, predecessorId: 'next' }, next],
      [base, { ...next, series: 'other' }],
      [base, { ...next, lineage: 'other' }],
    ]) {
      expect(() => new ModelRegistry(records)).toThrow();
    }
  });
});
