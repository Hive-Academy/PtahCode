import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { OUTCOME_TASK_KINDS } from '@ptah-extension/shared';
import { SEED_LABEL_SCORE } from '../../routing-constants';
import { CapabilityMatrixSchema } from '../matrix.schema';
import type { PackagedPrior } from '../matrix.types';
import { MODEL_REGISTRY } from '../model-registry';
import { packagedMeasurements } from '../seed-layer';
import { CAPABILITY_SEED } from './capability-seed.asset';

const scripts = resolve(__dirname, '../../../../../../../scripts');
const refresh = join(scripts, 'refresh-capability-seed.mjs');
const canonicalManifest = join(scripts, 'capability-seed', 'manifest.json');
const fixedNow = Date.UTC(2026, 10, 29);
const version = { schemaVersion: 1 };

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function priorsOf(output: string): readonly PackagedPrior[] {
  const expression = output.split('export const CAPABILITY_SEED = ')[1].split(' as const')[0];
  const asset: { priors: PackagedPrior[] } = JSON.parse(expression);
  return asset.priors;
}

describe('offline capability seed refresh', () => {
  let dir: string;
  let manifest: string;
  let output: string;

  beforeEach(() => {
    dir = mkdtempSync(join(scripts, 'capability-seed', '.fixture-'));
    manifest = join(dir, 'manifest.json');
    output = join(dir, 'output.ts');
  });

  afterEach(() => rmSync(dir, { force: true, recursive: true }));

  function run(input = manifest) {
    return spawnSync(process.execPath, [refresh, input, output], { encoding: 'utf8' });
  }

  function writeManifest(value: unknown): void {
    writeFileSync(manifest, JSON.stringify(value));
  }

  function snapshot() {
    const rows = [
      { id: 'private row A', model: 'raw A', effort: 'high', metric: 27 },
      { id: 'private row B', model: 'raw B', effort: 'high', metric: 27 },
      { id: 'private row C', model: 'raw C', effort: 'high', metric: 82 },
    ];
    const bytes = JSON.stringify(rows);
    writeFileSync(join(dir, 'snapshot.json'), bytes);
    return {
      ...version,
      mode: 'derived',
      generatedAt: '2026-12-01',
      boards: [{
        board: 'fictional',
        revision: 'r1',
        reference: 'https://example.test/board',
        asOf: '2026-11-22',
        fetchedAt: '2026-11-25',
        taskKind: 'tests',
        taskEvidence: 'Fixture explicitly measures test quality.',
        path: 'snapshot.json',
        sha256: sha256(bytes),
        cohort: 'One fixture cohort using the same test harness.',
        metric: 'error',
        direction: 'lower',
        license: { id: 'CC0-1.0', reference: 'https://example.test/terms', evidence: 'Synthetic fixture.' },
        models: { 'raw A': 'gpt-6.2-astra', 'raw B': 'gpt-6.2-sol', 'raw C': 'gpt-6.1-sol' },
        tags: ['testing'],
      }],
    };
  }

  it('rebuilds the checked-in asset byte for byte twice and maps the legacy labels', () => {
    expect(run(canonicalManifest)).toMatchObject({ status: 0, stderr: '' });
    const first = readFileSync(output);
    expect(run(canonicalManifest)).toMatchObject({ status: 0, stderr: '' });
    expect(readFileSync(output)).toEqual(first);
    expect(first.equals(readFileSync(join(__dirname, 'capability-seed.asset.ts')))).toBe(true);
    const manifestData: {
      legacy: { rows: { modelId: string; label: keyof typeof SEED_LABEL_SCORE; effort: string; asOf: string }[] };
    } = JSON.parse(readFileSync(canonicalManifest, 'utf8'));
    expect(CAPABILITY_SEED.priors).toHaveLength(manifestData.legacy.rows.length);
    for (const row of manifestData.legacy.rows) {
      expect(CAPABILITY_SEED.priors).toContainEqual(expect.objectContaining({
        modelId: row.modelId, score: SEED_LABEL_SCORE[row.label], effort: row.effort, asOf: row.asOf,
      }));
    }
  });

  it('supports an empty manifest with all six task gaps', () => {
    writeManifest(version);
    expect(run()).toMatchObject({ status: 0, stderr: '' });
    const text = readFileSync(output, 'utf8');
    expect(priorsOf(text)).toEqual([]);
    for (const task of OUTCOME_TASK_KINDS) expect(text).toContain(JSON.stringify(task));
  });

  it.each([
    ['lower', [65, 65, 20]],
    ['higher', [35, 35, 80]],
  ])('uses mean ties with %s metrics and packages derived facts only', (direction, scores) => {
    const input = snapshot();
    input.boards[0].direction = direction;
    writeManifest(input);
    expect(run()).toMatchObject({ status: 0, stderr: '' });
    const text = readFileSync(output, 'utf8');
    const priors = priorsOf(text);
    expect(['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol']
      .map((id) => priors.find(({ modelId }) => id === modelId)?.score)).toEqual(scores);
    for (const row of priors) {
      expect(row).toMatchObject({ row: expect.stringMatching(/^[a-f0-9]{32}$/), taskKind: 'tests' });
    }
    expect(text).not.toMatch(/"rank"|"population"|"metric"|private row|raw [ABC]|snapshot\.json/);
    expect(text).toContain('https://example.test/terms');
    expect(run()).toMatchObject({ status: 0, stderr: '' });
    expect(readFileSync(output, 'utf8')).toBe(text);
  });

  it('rejects a wrong snapshot hash before replacing the previous output', () => {
    const input = snapshot();
    input.boards[0].sha256 = '0'.repeat(64);
    writeManifest(input);
    writeFileSync(output, 'previous artifact');
    expect(run()).toMatchObject({ status: 1, stderr: 'Snapshot SHA-256 mismatch\n' });
    expect(readFileSync(output, 'utf8')).toBe('previous artifact');
  });

  it('rejects a mirrored snapshot even with a different board or task mapping', () => {
    const input = snapshot();
    input.boards.push({ ...input.boards[0], board: 'mirror', taskKind: 'review' });
    writeManifest(input);
    expect(run()).toMatchObject({ status: 1, stderr: 'Duplicate board or mirror\n' });
  });

  it('compiles three independent boards across two tasks and three families', () => {
    const input = snapshot();
    const original = input.boards[0];
    for (const [family, modelIds] of [
      ['antigravity', ['gemini-4-hydrogen', 'gemini-4-neon']],
      ['claude', ['claude-opus-5-5', 'claude-sonnet-5-5']],
    ] as const) {
      const path = family + '.json';
      const rows = modelIds.map((model, i) => ({
        model, id: family + i, effort: 'high', metric: i + 1,
      }));
      const text = JSON.stringify(rows);
      writeFileSync(join(dir, path), text);
      input.boards.push({
        ...original, board: family, reference: original.reference + '/' + family,
        taskKind: 'review', tags: ['review'], taskEvidence: 'Fixture measures review quality.',
        path, sha256: sha256(text), models: { ...original.models, ...Object.fromEntries(modelIds.map((id) => [id, id])) },
      });
    }
    writeManifest(input);
    expect(run()).toMatchObject({ status: 0, stderr: '' });
    const result = priorsOf(readFileSync(output, 'utf8'));
    expect(result).toHaveLength(7);
    expect(new Set(result.map(({ board }) => board))).toEqual(new Set(['fictional', 'antigravity', 'claude']));
    expect(new Set(result.map(({ taskKind }) => taskKind))).toEqual(new Set(['tests', 'review']));
    expect(new Set(result.flatMap(({ modelId }) => MODEL_REGISTRY.modelAliases()
      .filter(({ family, nativeId }) => MODEL_REGISTRY.lookup(family, nativeId)?.record.id === modelId)
      .map(({ family }) => family)))).toEqual(new Set(['codex', 'antigravity', 'claude', 'claude-cli']));
  });

  it('compiles schema-valid, attributed measurements and flags stale evidence', () => {
    const { priors, gaps } = CAPABILITY_SEED;
    expect(gaps.missingTasks).toEqual(OUTCOME_TASK_KINDS.filter((task) =>
      !priors.some(({ taskKind }) => taskKind === task)));
    for (const row of priors) {
      expect(MODEL_REGISTRY.has(row.modelId)).toBe(true);
      expect(row.row).toMatch(/^[a-f0-9]{32}$/);
      expect(row).not.toHaveProperty('rank');
      expect(row).not.toHaveProperty('population');
      expect(row.reference).toMatch(/^https:\/\//);
    }
    const fresh = packagedMeasurements(fixedNow);
    expect(CapabilityMatrixSchema.safeParse(fresh).success).toBe(true);
    expect(fresh.profiles).toHaveLength(priors.length);
    expect(fresh.profiles.every(({ cells }) => cells.implement.kind === 'value' && !cells.implement.stale))
      .toBe(true);
    const aged = packagedMeasurements(Date.UTC(2026, 11, 24));
    for (const { model, cells } of aged.profiles) {
      expect(cells.implement).toMatchObject({ kind: 'value', stale: model.startsWith('gpt-5.6-') });
    }
  });
});
