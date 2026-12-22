/** Files, hashes, the manifest and the approval gate (contract sections 5 and 6). */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  canonicalJson,
    isGenuine,
  isKeyedId,

  LEARNING_SET_SCHEMA_VERSION,
  sha256,
  type BuildOptions,
  type BuildResult,
  type LearningRow,
  type PriorBuilds,
  type RowRecord,
} from './build-rows';
import { MAX_ROW_TOKENS, renderMessages } from './render';
import { scanForPrivateData, type LocalIdentity } from './scan';
import { assertDisjoint } from './split';

export const SET_NAME = 'routing-outcome';
/** Below this many held-out groups, a comparison says nothing (judgment). */
export const MIN_HELDOUT_GROUPS = 30;
const DATA_FILES = ['train.jsonl', 'heldout.jsonl', 'records.jsonl', 'rejected.jsonl', 'reserved.jsonl'] as const;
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
    pass_rate:
      rows.length === 0
        ? null
        : Number(
            (rows.filter((row) => row.record.first_ci === 'pass').length / rows.length).toFixed(3),
          ),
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
  if (!isGenuine(built)) throw new ExportError('Not a result of this exporter.');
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
    ['reserved.jsonl', jsonl(built.reservedIds.map((id) => ({ group_id: id })))],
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
    group_key_id: built.groupKeyId,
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

/**
 * What all earlier builds fixed: the next number, the cut-off, and every ID that
 * was held out. A held-out pull request or task must never reach training.
 */
export function priorBuilds(
  setFolder: string,
  keyId: string,
): (PriorBuilds & { last: number }) | undefined {
  if (!fs.existsSync(setFolder)) return undefined;
  const prefix = `${SET_NAME}-v${LEARNING_SET_SCHEMA_VERSION}.`;
  const builds = fs
    .readdirSync(setFolder)
    .filter((name) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
    .map((name) => ({ name, build: Number(name.slice(prefix.length)) }))
    .sort((a, b) => a.build - b.build)
    .map((item) => ({ ...item, ...readVerified(path.join(setFolder, item.name)) }));
  const last = builds.at(-1);
  if (!last) return undefined;
  if (builds.some((item) => item.keyId !== keyId))
    throw new ExportError('The group key is missing or is not the key of the earlier builds.');
  if (builds.some((item) => item.manifestName !== item.name || item.cutoff !== last.cutoff))
    throw new ExportError('The earlier builds do not agree with each other.');
  return {
    last: last.build,
    cutoff: last.cutoff,
    reservations: { groupKeyId: keyId, ids: new Set(builds.flatMap((item) => item.reservedIds)) },
  };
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

type StoredRecord = RowRecord & { readonly row_hash: string; readonly part: 'train' | 'heldout' };

/** Checks hashes, and that records, messages and counts describe one set. */
function readVerified(folder: string) {
  const expected: readonly string[] = [...DATA_FILES, MANIFEST].sort();
  if (canonicalJson(fs.readdirSync(folder).sort()) !== canonicalJson(expected))
    throw new ExportError('The folder does not hold exactly the files of a build.');
  const manifestBytes = fs.readFileSync(path.join(folder, MANIFEST));
  const data = Object.fromEntries(
    DATA_FILES.map((name) => [name, fs.readFileSync(path.join(folder, name))]),
  );
  const parse = <T>(text: string): T => {
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ExportError('A file of the build is not valid JSON.');
    }
  };
  const manifest = parse<{
    name?: unknown;
    set?: unknown;
    profile?: unknown;
    schema_version?: unknown;
    cutoff?: unknown;
    group_key_id?: unknown;
    files?: Record<string, unknown>;
    counts?: { cutoff?: unknown; train?: { rows?: unknown }; heldout?: { rows?: unknown } };
  } | null>(manifestBytes.toString('utf8'));
  const { name: manifestName, cutoff, counts } = manifest ?? {};
  if (
    manifest?.set !== SET_NAME ||
    manifest.profile !== 'strict' ||
    manifest.schema_version !== LEARNING_SET_SCHEMA_VERSION ||
    typeof manifestName !== 'string' ||
    typeof cutoff !== 'number' ||
    counts?.cutoff !== cutoff
  )
    throw new ExportError('The manifest is not from this exporter, or it contradicts itself.');
  for (const name of DATA_FILES)
    if (canonicalJson(manifest.files?.[name] ?? null) !== canonicalJson(describe(data[name])))
      throw new ExportError(`${name} does not match the manifest.`);

  const linesOf = <T>(name: (typeof DATA_FILES)[number]): T[] =>
    data[name]
      .toString('utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => parse<T>(line));
  const records = linesOf<StoredRecord>('records.jsonl');
  const reserved = new Set(linesOf<{ group_id: string }>('reserved.jsonl').map((row) => row.group_id));
    if (![...reserved].every(isKeyedId))
    throw new ExportError('A reserved ID is not a keyed ID.');
  const parts = (['train', 'heldout'] as const).map((part) => {
    const own = records.filter((record) => record.part === part);
    const messages = jsonl(
      own.map(({ input, first_ci }) => ({ messages: renderMessages(input, first_ci) })),
    );
    if (
      own.length === 0 ||
      own.length !== counts[part]?.rows ||
      messages !== data[`${part}.jsonl`].toString('utf8')
    )
      throw new ExportError(`${part}.jsonl does not match the records.`);
    return own.sort((a, b) => (a.row_hash < b.row_hash ? -1 : 1));
  });
  if (canonicalJson(parts.flat()) !== canonicalJson(records))
    throw new ExportError('The records are not in their fixed order.');
  for (const { row_hash, part, ...record } of records) {
    if (sha256(canonicalJson(record)) !== row_hash)
      throw new ExportError('A record does not match its row hash.');
    const ids = [record.group_id, record.task_group_id].filter((id) => id !== null);
    if (ids.some((id) => reserved.has(id) !== (part === 'heldout')))
      throw new ExportError('A record is in the wrong part.');
  }
  return {
    manifestName,
    cutoff,
    keyId: manifest.group_key_id,
    hash: sha256(manifestBytes),
    reservedIds: [...reserved],
  };
}

/** Run before and after training. Returns the manifest hash to store with the adapter. */
export const verifyExport = (folder: string): string => readVerified(folder).hash;
