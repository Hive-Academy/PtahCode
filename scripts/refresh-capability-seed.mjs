import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const directory = new URL('./capability-seed/', import.meta.url);
const matrix = new URL('../libs/backend/lane-routing/src/lib/matrix/', import.meta.url);
const tasks = ['plan', 'implement', 'review', 'research', 'tests', 'docs'];
const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'unspecified'];
const tags = ['frontend', 'backend', 'reasoning', 'review', 'testing', 'research', 'writing'];
const legacyScores = { strong: 80, good: 65, weak: 35 };
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const order = (a, b) => (a < b ? -1 : Number(a > b));

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function object(value, keys, label) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key)), `Invalid ${label} fields`);
}

function name(value, label, max = 128) {
  requireValue(typeof value === 'string' && value.trim().length > 0 &&
    value.length <= max && !/[\r\n\t]/.test(value), `Invalid ${label}`);
}

function date(value, label) {
  requireValue(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value),
  `Invalid ${label} date`);
}

function https(value) {
  name(value, 'reference', 500);
  const url = URL.parse(value);
  requireValue(url?.protocol === 'https:' && !url.username && !url.password, 'Invalid HTTPS reference');
}

async function loadModels() {
  // The registry has type-only imports. Use the same reviewed identities as the runtime.
  const source = await readFile(new URL('model-registry.ts', matrix), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const { MODEL_REGISTRY } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
  return MODEL_REGISTRY;
}

function metadata(board, generatedAt) {
  name(board.board, 'board', 64);
  requireValue(/^[a-z0-9._-]+$/.test(board.board), 'Invalid board ID');
  name(board.revision, 'board revision');
  https(board.reference);
  date(board.fetchedAt, 'retrieval');
  requireValue(board.fetchedAt <= generatedAt, 'Retrieval must precede generation');
  requireValue(tasks.includes(board.taskKind), 'Unsupported task mapping');
}

function prior(board, input, score, licenseId, tagList, rowKey) {
  date(input.asOf, 'publication');
  requireValue(input.asOf <= board.fetchedAt, 'Publication must precede retrieval');
  return {
    board: board.board,
    revision: board.revision,
    reference: board.reference,
    row: sha256(JSON.stringify([board.board, board.revision, rowKey])).slice(0, 32),
    licenseId,
    asOf: input.asOf,
    fetchedAt: board.fetchedAt,
    modelId: input.modelId,
    effort: input.effort,
    taskKind: board.taskKind,
    score,
    tags: tagList,
  };
}

function pair(input, models, seen) {
  requireValue(models.has(input.modelId) && efforts.includes(input.effort), 'Unknown model or effort mapping');
  const key = JSON.stringify([input.modelId, input.effort]);
  requireValue(!seen.has(key), 'Duplicate model and effort in cohort');
  seen.add(key);
  return key;
}

function legacyPriors(board, generatedAt, models) {
  object(board, ['board', 'revision', 'reference', 'fetchedAt', 'taskKind', 'rows'], 'legacy board');
  metadata(board, generatedAt);
  requireValue(board.taskKind === 'implement' && Array.isArray(board.rows), 'Invalid legacy mapping');
  const seen = new Set();
  return board.rows.map((row) => {
    object(row, ['modelId', 'effort', 'asOf', 'label'], 'legacy row');
    requireValue(Object.hasOwn(legacyScores, row.label), 'Invalid legacy label');
    return prior(board, row, legacyScores[row.label], 'NOASSERTION', [], pair(row, models, seen));
  });
}

async function snapshotPriors(board, generatedAt, models, root, seen) {
  object(board, [
    'board', 'revision', 'reference', 'fetchedAt', 'asOf', 'taskKind', 'taskEvidence',
    'path', 'sha256', 'cohort', 'direction', 'metric', 'license', 'models', 'tags',
  ], 'snapshot board');
  metadata(board, generatedAt);
  for (const key of ['metric', 'cohort', 'taskEvidence']) name(board[key], key, 500);
  requireValue(['higher', 'lower'].includes(board.direction), 'Invalid metric direction');
  object(board.license, ['id', 'reference', 'evidence'], 'license');
  name(board.license.id, 'license ID', 64);
  requireValue(board.license.id.toUpperCase() !== 'NOASSERTION', 'Approved license required');
  https(board.license.reference);
  name(board.license.evidence, 'license evidence', 500);
  const tagList = board.tags ?? [];
  requireValue(Array.isArray(tagList) && new Set(tagList).size === tagList.length &&
    tagList.every((tag) => tags.includes(tag)), 'Unsupported task tag');
  // Broader quality results cannot be copied into review evidence.
  requireValue(!tagList.includes('review') || board.taskKind === 'review', 'Unsupported review mapping');
  name(board.path, 'snapshot path', 500);
  requireValue(!isAbsolute(board.path) && !board.path.includes(':') && !board.path.startsWith('\\'),
    'Snapshot must be a local relative path');
  const path = await realpath(resolve(root, board.path));
  const subpath = relative(root, path);
  requireValue(subpath && subpath !== '..' && !subpath.startsWith('..' + sep) && !isAbsolute(subpath),
    'Snapshot must be inside the manifest directory');
  const bytes = await readFile(path);
  requireValue(/^[a-f0-9]{64}$/.test(board.sha256) && sha256(bytes) === board.sha256, 'Snapshot SHA-256 mismatch');
  for (const key of ['board', 'reference', 'sha256']) {
    const id = JSON.stringify([key, board[key]]);
    requireValue(!seen.has(id), 'Duplicate board or mirror');
    seen.add(id);
  }
  const rows = json(bytes, 'snapshot');
  requireValue(Array.isArray(rows) && rows.length >= 2, 'Snapshot cohort requires at least two rows');
  requireValue(board.models && typeof board.models === 'object' && !Array.isArray(board.models),
    'Explicit model mapping required');
  const pairs = new Set();
  const rowIds = new Set();
  const cohort = rows.map((row) => {
    object(row, ['id', 'model', 'effort', 'metric'], 'snapshot row');
    name(row.id, 'row ID');
    name(row.model, 'snapshot model');
    requireValue(!rowIds.has(row.id) && Number.isFinite(row.metric) &&
      Object.hasOwn(board.models, row.model), 'Invalid or duplicate snapshot row');
    rowIds.add(row.id);
    const input = { modelId: board.models[row.model], effort: row.effort, asOf: board.asOf };
    pair(input, models, pairs);
    return { ...input, metric: row.metric, id: row.id };
  });
  // Formatting and row order do not distinguish mirrors of the same export.
  const contentId = sha256(JSON.stringify(cohort.map(({ id, modelId, effort, metric }) =>
    JSON.stringify([id, modelId, effort, metric])).sort()));
  requireValue(!seen.has(contentId), 'Duplicate board or mirror');
  seen.add(contentId);
  const direction = board.direction === 'higher' ? 1 : -1;
  cohort.sort((a, b) => direction * order(b.metric, a.metric));
  const result = [];
  for (let start = 0; start < cohort.length;) {
    let end = start + 1;
    while (cohort[end]?.metric === cohort[start].metric) end++;
    const rank = (start + 1 + end) / 2;
    const score = 20 + 60 * ((cohort.length - rank) / (cohort.length - 1));
    for (const row of cohort.slice(start, end)) {
      result.push(prior(board, row, score, board.license.id, [...tagList].sort(), row.id));
    }
    start = end;
  }
  return {
    priors: result,
    attribution: {
      board: board.board,
      revision: board.revision,
      licenseEvidence: board.license.reference,
    },
  };
}

function json(bytes, label) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error(`Invalid ${label} JSON`);
  }
}

function compileGaps(gaps, priors) {
  requireValue(Array.isArray(gaps), 'Invalid gaps');
  for (const gap of gaps) {
    object(gap, ['family', 'models', 'reason', 'checkedSources'], 'gap');
    name(gap.family, 'gap family', 200);
    name(gap.reason, 'gap reason', 500);
    for (const key of ['models', 'checkedSources']) {
      requireValue(Array.isArray(gap[key]), 'Invalid gap list');
      for (const entry of gap[key]) name(entry, 'gap entry', 200);
    }
  }
  const missingTasks = tasks.filter((task) => !priors.some((prior) => prior.taskKind === task));
  return {
    catalog: gaps,
    missingTasks,
  };
}

async function generate(manifestPath) {
  const manifest = json(await readFile(manifestPath), 'manifest');
  object(manifest, ['schemaVersion', 'mode', 'generatedAt', 'legacy', 'boards', 'gaps'], 'manifest');
  requireValue(manifest.schemaVersion === 1, 'Unsupported manifest version');
  const mode = manifest.mode ?? 'empty';
  requireValue(['empty', 'legacy', 'derived'].includes(mode), 'Unsupported manifest mode');
  requireValue(mode === 'derived' ? Array.isArray(manifest.boards) :
    manifest.boards === undefined || (Array.isArray(manifest.boards) && manifest.boards.length === 0),
    'Invalid snapshot list for manifest mode');
  requireValue((mode === 'legacy') === (manifest.legacy !== undefined), 'Invalid legacy entry for manifest mode');
  if (mode !== 'empty' || manifest.generatedAt !== undefined) date(manifest.generatedAt, 'generation');
  const models = await loadModels();
  const priors = [];
  const attribution = [];
  if (mode === 'legacy') priors.push(...legacyPriors(manifest.legacy, manifest.generatedAt, models));
  if (mode === 'derived') {
    const root = dirname(await realpath(manifestPath));
    const seen = new Set();
    for (const board of manifest.boards) {
      const result = await snapshotPriors(board, manifest.generatedAt, models, root, seen);
      priors.push(...result.priors);
      attribution.push(result.attribution);
    }
  }
  const key = (row) => JSON.stringify([row.board, row.revision, row.row]);
  // The legacy manifest preserves the original seed's catalog diagnostic order.
  if (mode === 'derived') priors.sort((a, b) => order(key(a), key(b)));
  attribution.sort((a, b) => order(key(a), key(b)));
  const gaps = compileGaps(manifest.gaps ?? [], priors);
  const asset = { mode, generatedAt: manifest.generatedAt, priors, attribution, gaps };
  return [
    '// Generated by scripts/refresh-capability-seed.mjs.',
    "import type { PackagedPrior } from '../matrix.types';",
    '',
    `export const CAPABILITY_SEED = ${JSON.stringify(asset, null, 2)} as const satisfies { readonly priors: readonly PackagedPrior[]; readonly [key: string]: unknown };`,
    '',
    '// Compatibility for v1 seed-document readers during the cutover.',
    'export const CAPABILITY_SEED_ASSET = { schemaVersion: 1, rows: [], aliases: [] } as const;',
    '',
  ].join('\n');
}

async function main() {
  const [manifestArg, outputArg, ...extra] = process.argv.slice(2);
  requireValue(!extra.length, 'Usage: refresh-capability-seed.mjs [manifest.json [output.ts]]');
  const manifest = manifestArg ?? fileURLToPath(new URL('manifest.json', directory));
  const output = outputArg ?? fileURLToPath(new URL('seed/capability-seed.asset.ts', matrix));
  const candidate = await generate(manifest);
  const temp = await mkdtemp(resolve(dirname(output), '.capability-seed-'));
  try {
    const file = resolve(temp, 'asset.ts');
    await writeFile(file, candidate, 'utf8');
    await rename(file, output);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error && !('code' in error) ? error.message : 'Unable to access a local seed file');
  process.exitCode = 1;
}
