import { OUTCOME_TASK_KINDS } from '@ptah-extension/shared';
import { CapabilityMatrixSchema } from '../matrix.schema';
import { parseSeedDocument } from '../seed-document';
import { CAPABILITY_SEED_ASSET as asset } from './capability-seed.asset';

const FIXED_NOW = Date.UTC(2026, 10, 29);
const file = 'capability-seed.asset';

describe('packaged capability seed', () => {
  it('accepts every row, alias and gap', () => {
    const parsed = parseSeedDocument(asset, file, FIXED_NOW);
    expect(asset.rows).toHaveLength(11);
    expect(parsed.whollyInvalid).toBe(false);
    expect(parsed.validRows).toBe(asset.rows.length);
    expect(parsed.invalidGaps).toBe(0);
    for (const count of Object.values(parsed.rejected)) expect(count).toBe(0);
  });

  it('ships cited rank labels for implementation work', () => {
    for (const row of asset.rows) {
      expect(row.licenseId).toBe('NOASSERTION');
      expect(row.sourceRef.trim()).toBeTruthy();
      expect(row.sourceRow.trim()).toBeTruthy();
      expect(row.taskKind).toBe('implement');
      expect(['strong', 'good', 'weak']).toContain(row.value.label);
    }
  });

  it('keeps measured effort as provenance and only constrains Gemini', () => {
    const targets = asset.aliases.flatMap(alias => [...alias.targets]);
    expect(targets.map(target => target.model).sort()).toEqual([
      'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.1-terra',
      'gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-6-luna',
      'gemini-4-hydrogen-high',
    ].sort());
    for (const alias of asset.aliases) {
      const row = asset.rows.find(candidate =>
        candidate.benchmarkModel === alias.benchmarkModel &&
        candidate.benchmarkEffort === alias.benchmarkEffort
      );
      expect(row).toBeDefined();
      for (const target of alias.targets) {
        if (target.family === 'codex') {
          expect(row?.benchmarkEffort).toBe('max');
          expect(target).not.toHaveProperty('effort');
        } else {
          expect(target).toHaveProperty('effort', 'high');
        }
        expect(target.family).toBe(target.model === 'gemini-4-hydrogen-high' ? 'antigravity' : 'codex');
      }
    }
  });

  it('compiles valid model profiles with unknown cells for unmeasured tasks', () => {
    const { matrix } = parseSeedDocument(asset, file, FIXED_NOW);
    expect(CapabilityMatrixSchema.safeParse(matrix).success).toBe(true);
    expect(matrix.profiles.length).toBeGreaterThan(0);
    for (const profile of matrix.profiles) {
      expect(asset.aliases.some(alias => alias.targets.some(target =>
        target.family === profile.family && target.model === profile.model
      ))).toBe(true);
      for (const kind of OUTCOME_TASK_KINDS) {
        if (kind !== 'implement') expect(profile.cells[kind]).toEqual({ kind: 'unknown' });
      }
    }
  });

  it('compiles model-wide Codex profiles', () => {
    const { profiles } = parseSeedDocument(asset, file, FIXED_NOW).matrix;
    for (const profile of profiles) {
      expect(profile.effort).toBe(profile.family === 'codex' ? undefined : 'high');
    }
  });

  it('records unmatched ids, provider and tier gaps, and unmeasured tasks', () => {
    const { gaps } = parseSeedDocument(asset, file, FIXED_NOW);
    expect(gaps.map(({ family, models }) => [family, models])).toEqual(expect.arrayContaining([
      ['antigravity', ['claude-opus-5-5-medium']],
      ['kimi-code', ['kimi-for-coding', 'kimi-for-coding-highspeed']],
      ['kimi-code', ['k3.1-pro', 'k3']],
      ['opencode', []],
      ['claude', ['opus', 'sonnet', 'haiku']],
      ['all families', ['review', 'tests', 'docs', 'research', 'plan']],
    ]));
  });

  it('marks only GPT-5.6 stale at the later date', () => {
    for (const now of [FIXED_NOW, Date.UTC(2026, 11, 24)]) {
      const { profiles } = parseSeedDocument(asset, file, now).matrix;
      expect(profiles).toHaveLength(asset.rows.length);
      for (const profile of profiles) {
        expect(profile.cells.implement).toMatchObject({
          kind: 'value',
          stale: now !== FIXED_NOW && profile.model.startsWith('gpt-5.6-'),
        });
      }
    }
  });
});
