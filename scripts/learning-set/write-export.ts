/** Files, hashes, the manifest and the approval gate (contract sections 5 and 6). */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline/promises';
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
import { assertDisjoint } from './split';

export const SET_NAME = 'routing-outcome';
/** Below this many held-out groups, a comparison says nothing (judgment). */
export const MIN_HELDOUT_GROUPS = 30;
const DATA_FILES = ['train.jsonl', 'heldout.jsonl', 'records.jsonl', 'rejected.jsonl'] as const;
const MANIFEST = 'manifest.json';

/** Its message is safe to print: fixed text, no path and no source value. */
export class ExportError extends Error {}

export interface Provenance {
  readonly exporterCommit: string;
  readonly sourceSha256: string;
  readonly sourceAsOf: number;
}

export interface ExportPlan {
  readonly version: string;
}

/** The bytes of each plan. Private, so only scanned bytes can be published. */
const plannedFiles = new WeakMap<ExportPlan, ReadonlyMap<string, string>>();

/** A copy, for inspection. Changing it does not change the plan. */
export const filesOf = (plan: ExportPlan): Map<string, string> => new Map(plannedFiles.get(plan));

const jsonl = (items: readonly unknown[]): string =>
  items.map((item) => `${canonicalJson(item)}\n`).join('');

function summarizePart(rows: readonly LearningRow[]) {
  const byLane = new Map<string, { lane: string; model: string; pass: number; fail: number }>();
  for (const { record } of rows) {
    const key = canonicalJson([record.lane, record.model]);
    const entry = byLane.get(key) ?? { lane: record.lane, model: record.model, pass: 0, fail: 0 };
    entry[record.first_ci] += 1;
    byLane.set(key, entry);
  }
  return {
    rows: rows.length,
    groups: new Set(rows.map((row) => row.splitGroup)).size,
    skills_unknown: rows.filter((row) => row.record.skill_count === null).length,
    by_lane: [...byLane].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, entry]) => entry),
  };
}

export function summarize(built: BuildResult) {
  const heldout = summarizePart(built.heldout);
  return {
    ...built.counts,
    cutoff: built.cutoff,
    train: summarizePart(built.train),
    heldout: {
      ...heldout,
      enough_for_a_comparison:
        heldout.groups >= MIN_HELDOUT_GROUPS &&
        (['pass', 'fail'] as const).every((result) =>
          built.heldout.some((row) => row.record.first_ci === result),
        ),
    },
  };
}

/** One JSON line for the terminal. Throws instead of showing private data. */
export function printableSummary(built: BuildResult, identity: LocalIdentity): string {
  const text = canonicalJson(summarize(built));
  const found = scanForPrivateData(text, identity);
  if (found.length > 0) throw new ExportError(`Q11: the counts hold private data (${found.join(', ')}).`);
  return text;
}

/** Builds every byte in memory and scans it. Writes nothing. */
export function planExport(
  built: BuildResult,
  options: BuildOptions,
  provenance: Provenance,
  build: number,
  identity: LocalIdentity,
): ExportPlan {
  if (built.train.length === 0 || built.heldout.length === 0)
    throw new ExportError('Nothing to export: the training or the held-out part has no rows.');
  assertDisjoint(built);
  const version = `${SET_NAME}-v${LEARNING_SET_SCHEMA_VERSION}.${build}`;
  const messages = (rows: readonly LearningRow[]): string =>
    jsonl(rows.map((row) => ({ messages: row.messages })));
  const records = (['train', 'heldout'] as const).flatMap((part) =>
    built[part].map((row) => ({ row_hash: row.hash, part, ...row.record })),
  );
  const files = new Map<string, string>([
    ['train.jsonl', messages(built.train)],
    ['heldout.jsonl', messages(built.heldout)],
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
    cutoff: built.cutoff,
    min_host_version: options.minHostVersion,
    host_versions: [...new Set(records.map((record) => record.host_version))].sort(),
    student_models: options.studentModels,
    student_lanes: options.studentLanes,
    length_check: { method: 'utf8-byte-upper-bound', limit: MAX_ROW_TOKENS },
    private_data_scan: 'passed',
    counts: summarize(built),
    files: Object.fromEntries([...files].map(([name, text]) => [name, describe(Buffer.from(text))])),
  };
  files.set(MANIFEST, `${canonicalJson(manifest)}\n`);
  for (const [name, text] of files) {
    const found = scanForPrivateData(text, identity);
    if (found.length > 0)
      throw new ExportError(`Q11: ${name} holds private data (${found.join(', ')}). Nothing written.`);
  }
  const plan: ExportPlan = Object.freeze({ version });
  plannedFiles.set(plan, files);
  return plan;
}

const describe = (data: Buffer) => ({
  sha256: sha256(data),
  bytes: data.length,
  rows: data.toString('utf8').split('\n').length - 1,
});

/** The set holds private history, so it must never land in a repository. */
export function assertOutsideRepository(folder: string): void {
  const parents = (start: string): string[] => {
    const up = path.dirname(start);
    return up === start ? [start] : [start, ...parents(up)];
  };
  const existing = parents(path.resolve(folder)).find((part) => fs.existsSync(part));
  if (existing === undefined) throw new ExportError('The output drive does not exist.');
  if (parents(fs.realpathSync(existing)).some((part) => fs.existsSync(path.join(part, '.git'))))
    throw new ExportError('The output folder is inside a Git repository.');
}

/** Newest published build: its number, and the cut-off that all later ones keep. */
export function lastBuild(setFolder: string): { build: number; cutoff: number } | undefined {
  if (!fs.existsSync(setFolder)) return undefined;
  const pattern = new RegExp(`^${SET_NAME}-v${LEARNING_SET_SCHEMA_VERSION}\\.(\\d+)$`);
  const builds = fs.readdirSync(setFolder).flatMap((name) => pattern.exec(name)?.[1] ?? []).map(Number);
  if (builds.length === 0) return undefined;
  const build = Math.max(...builds);
  const { cutoff } = readVerified(
    path.join(setFolder, `${SET_NAME}-v${LEARNING_SET_SCHEMA_VERSION}.${build}`),
  );
  return { build, cutoff };
}

export function assertPerson(): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new ExportError('--export needs a person at an interactive terminal.');
}

async function typedByAPerson(version: string): Promise<boolean> {
  assertPerson();
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await terminal.question(`Type ${version} to write this set: `)).trim() === version;
  } finally {
    terminal.close();
  }
}

/**
 * The only function that writes a set. It asks the question itself, so a caller
 * cannot pass an answer. This prevents an unattended or accidental export. It is
 * no defence against code that fakes the terminal: such code could write files
 * without this function too.
 */
export async function publish(
  setFolder: string,
  plan: ExportPlan,
  onApproved: () => void,
): Promise<string | undefined> {
  const files = plannedFiles.get(plan);
  if (!files) throw new ExportError('Not a plan of this exporter.');
  // File modes do not restrict access there, so "owner only" would be untrue.
  if (process.platform === 'win32') throw new ExportError('Export is not supported on Windows.');
  assertOutsideRepository(setFolder);
  if (!(await typedByAPerson(plan.version))) return undefined;
  fs.mkdirSync(setFolder, { recursive: true, mode: 0o700 });
  fs.chmodSync(setFolder, 0o700);
  onApproved();
  const target = path.join(setFolder, plan.version);
  if (fs.existsSync(target)) throw new ExportError('This build exists. A build never changes.');
  // All or nothing: a hidden folder is filled first and then renamed.
  const staging = fs.mkdtempSync(path.join(setFolder, '.partial-'));
  try {
    for (const [name, text] of files)
      fs.writeFileSync(path.join(staging, name), text, { mode: 0o400, flag: 'wx' });
    const hash = verifyExport(staging);
    fs.renameSync(staging, target);
    return hash;
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

function readVerified(folder: string): { cutoff: number; hash: string } {
  const expected: readonly string[] = [...DATA_FILES, MANIFEST].sort();
  if (canonicalJson(fs.readdirSync(folder).sort()) !== canonicalJson(expected))
    throw new ExportError('The folder does not hold exactly the files of a build.');
  const manifestBytes = fs.readFileSync(path.join(folder, MANIFEST));
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new ExportError('The manifest is not valid JSON.');
  }
  const { cutoff } = manifest;
  if (manifest['set'] !== SET_NAME || manifest['profile'] !== 'strict' || typeof cutoff !== 'number')
    throw new ExportError('The manifest is not from this exporter.');
  const actual = Object.fromEntries(
    DATA_FILES.map((name) => [name, describe(fs.readFileSync(path.join(folder, name)))]),
  );
  for (const name of DATA_FILES)
    if (
      canonicalJson((manifest['files'] as Record<string, unknown> | undefined)?.[name] ?? null) !==
      canonicalJson(actual[name])
    )
      throw new ExportError(`${name} does not match the manifest.`);
  return { cutoff, hash: sha256(manifestBytes) };
}

/** Run before and after training. Returns the manifest hash to store with the adapter. */
export const verifyExport = (folder: string): string => readVerified(folder).hash;
