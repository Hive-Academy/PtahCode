/** Files, hashes and the manifest (contract sections 5 and 6). */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  canonicalJson,
  LEARNING_SET_SCHEMA_VERSION,
  sha256,
  type BuildOptions,
  type BuildResult,
  type LearningRow,
} from './build-rows';
import { MAX_ROW_TOKENS } from './render';
import { scanForPrivateData, type LocalIdentity } from './scan';
import { assertDisjoint, type Split } from './split';

export const SET_NAME = 'routing-outcome';
/** Below this many held-out groups, a comparison says nothing (judgment). */
export const MIN_HELDOUT_GROUPS = 30;

export class ExportError extends Error {}

export interface Provenance {
  readonly exporterCommit: string;
  readonly sourceSha256: string;
  readonly sourceAsOf: number;
}

export interface ExportPlan {
  readonly version: string;
  readonly files: ReadonlyMap<string, string>;
}

const jsonl = (items: readonly unknown[]): string =>
  items.map((item) => `${canonicalJson(item)}\n`).join('');

function tally(rows: readonly LearningRow[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const { record } of rows) {
    const lane = (out[`${record.lane}/${record.model}`] ??= { pass: 0, fail: 0 });
    lane[record.first_ci] += 1;
  }
  return out;
}

export function summarize(built: BuildResult, split: Split) {
  const heldoutGroups = new Set(split.heldout.map((row) => row.splitGroup)).size;
  return {
    ...built.counts,
    accepted: built.rows.length,
    droppedLateLabels: split.droppedLateLabels,
    train: { rows: split.train.length, byLane: tally(split.train) },
    heldout: {
      rows: split.heldout.length,
      groups: heldoutGroups,
      byLane: tally(split.heldout),
      enoughForAComparison: heldoutGroups >= MIN_HELDOUT_GROUPS,
    },
  };
}

/** Builds every byte in memory and scans it. Writes nothing. */
export function planExport(
  built: BuildResult,
  split: Split,
  options: BuildOptions,
  provenance: Provenance,
  build: number,
  identity: LocalIdentity,
): ExportPlan {
  if (split.train.length === 0 || split.heldout.length === 0)
    throw new ExportError('Nothing to export: the training or the held-out part has no rows.');
  assertDisjoint(split);
  const version = `${SET_NAME}-v${LEARNING_SET_SCHEMA_VERSION}.${build}`;
  const messages = (rows: readonly LearningRow[]): string =>
    jsonl(rows.map((row) => ({ messages: row.messages })));
  const records = (['train', 'heldout'] as const).flatMap((part) =>
    split[part].map((row) => ({ row_hash: row.hash, part, ...row.record })),
  );
  const files = new Map([
    ['train.jsonl', messages(split.train)],
    ['heldout.jsonl', messages(split.heldout)],
    ['records.jsonl', jsonl(records)],
    ['rejected.jsonl', jsonl(built.rejected.map(({ hash, rule }) => ({ row_hash: hash, rule })))],
  ]);
  const manifest = {
    name: version,
    set: SET_NAME,
    profile: 'strict',
    schema_version: LEARNING_SET_SCHEMA_VERSION,
    exporter_commit: provenance.exporterCommit,
    source_sha256: provenance.sourceSha256,
    source_as_of: provenance.sourceAsOf,
    cutoff: split.cutoff,
    min_host_version: options.minHostVersion,
    host_versions: [...new Set(built.rows.map((row) => row.record.host_version))].sort(),
    student_models: options.studentModels,
    length_check: { method: 'utf8-byte-upper-bound', limit: MAX_ROW_TOKENS },
    counts: summarize(built, split),
    files: Object.fromEntries(
      [...files].map(([name, text]) => [
        name,
        { sha256: sha256(text), bytes: Buffer.byteLength(text), rows: text.split('\n').length - 1 },
      ]),
    ),
  };
  files.set('manifest.json', `${canonicalJson(manifest)}\n`);
  for (const [name, text] of files) {
    const found = scanForPrivateData(text, identity);
    if (found.length > 0)
      throw new ExportError(`Q11: ${name} holds private data (${found.join(', ')}). Nothing written.`);
  }
  return { version, files };
}

/** The set holds private history, so it must never land in a repository. */
export function assertOutsideRepository(folder: string): void {
  let current = path.resolve(folder);
  while (!fs.existsSync(current)) current = path.dirname(current);
  current = fs.realpathSync(current);
  for (;;) {
    if (fs.existsSync(path.join(current, '.git')))
      throw new ExportError('The output folder is inside a Git repository.');
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

export function nextBuild(setFolder: string): number {
  if (!fs.existsSync(setFolder)) return 1;
  const pattern = new RegExp(`^${SET_NAME}-v${LEARNING_SET_SCHEMA_VERSION}\\.(\\d+)$`);
  const builds = fs.readdirSync(setFolder).map((name) => Number(pattern.exec(name)?.[1] ?? 0));
  return Math.max(0, ...builds) + 1;
}

/** All or nothing: a hidden folder is filled first and then renamed. */
export function writeExport(setFolder: string, plan: ExportPlan): string {
  assertOutsideRepository(setFolder);
  const target = path.join(setFolder, plan.version);
  fs.mkdirSync(setFolder, { recursive: true, mode: 0o700 });
  fs.chmodSync(setFolder, 0o700);
  if (fs.existsSync(target)) throw new ExportError('This build exists. A build never changes.');
  const staging = fs.mkdtempSync(path.join(setFolder, '.partial-'));
  try {
    for (const [name, text] of plan.files)
      fs.writeFileSync(path.join(staging, name), text, { mode: 0o400, flag: 'wx' });
    verifyExport(staging);
    fs.renameSync(staging, target);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return target;
}

/** Run before and after training. Returns the manifest hash to store with the adapter. */
export function verifyExport(folder: string): string {
  const manifestText = fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestText) as {
    files: Record<string, { sha256: string }>;
  };
  const listed = [...Object.keys(manifest.files), 'manifest.json'].sort();
  if (canonicalJson(fs.readdirSync(folder).sort()) !== canonicalJson(listed))
    throw new ExportError('The folder does not hold exactly the files in the manifest.');
  for (const [name, entry] of Object.entries(manifest.files))
    if (sha256(fs.readFileSync(path.join(folder, name))) !== entry.sha256)
      throw new ExportError(`${name} does not match its hash in the manifest.`);
  return sha256(manifestText);
}
