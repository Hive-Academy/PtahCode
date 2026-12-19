/**
 * Learning-set export for the local router model (TASK_2026_2544_9f40).
 *
 *   npx ts-node --transpile-only --project scripts/learning-set/tsconfig.json \
 *     scripts/export-learning-set.ts --source <records.jsonl> --min-host-version <x.y.z>          counts only
 *   ... --export      writes a new build, after a person types its name
 *   ... --verify <folder>   checks the hashes before and after training
 *
 * Nothing in the app calls this file. `--export` needs an interactive terminal
 * and has no flag that skips the question, so no hook, schedule or CI job can
 * start it. Uses no network and opens the source read-only.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { assertSetAllowed, buildRows, canonicalJson, sha256 } from './learning-set/build-rows';
import { parseSource } from './learning-set/source-schema';
import { splitRows } from './learning-set/split';
import {
  assertOutsideRepository, ExportError, nextBuild, planExport, SET_NAME, summarize, verifyExport,
  writeExport,
} from './learning-set/write-export';

const DEFAULT_STUDENT_MODEL = 'Qwen4-35B-A3B';
const GROUP_KEY_FILE = '.group-key';

export interface CliDeps {
  readonly print: (line: string) => void;
  /** True only when a person typed the version name. */
  readonly confirm: (version: string) => Promise<boolean>;
  readonly exporterCommit: () => string;
  readonly homedir: string;
  readonly username: string;
}

async function confirmInTerminal(version: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new ExportError('--export needs a person at an interactive terminal.');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const typed = await terminal.question(`Type ${version} to write this set: `);
    return typed.trim() === version;
  } finally {
    terminal.close();
  }
}

/** The manifest names this commit, so uncommitted exporter code is refused. */
function cleanCommit(): string {
  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', __dirname, ...args], { encoding: 'utf8' }).trim();
  if (git('status', '--porcelain', '--', '.', '../libs/shared/src', '../libs/backend/memory-curator/src/lib/triggers') !== '')
    throw new ExportError('Commit the exporter first: the manifest must name its exact code.');
  return git('rev-parse', 'HEAD');
}

/** Stable across builds, so the same source gives the same bytes. */
function groupKey(root: string): string {
  const file = path.join(root, GROUP_KEY_FILE);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  }
  const key = fs.readFileSync(file, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new ExportError('The group key file is damaged.');
  return key;
}

function parseCutoff(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const time = /^\d+$/.test(text) ? Number(text) : Date.parse(text);
  if (!Number.isSafeInteger(time) || time <= 0) throw new ExportError('--cutoff is not a time.');
  return time;
}

export async function main(args: readonly string[], overrides: Partial<CliDeps> = {}): Promise<void> {
  const deps: CliDeps = {
    print: (line) => console.log(line),
    confirm: confirmInTerminal,
    exporterCommit: cleanCommit,
    homedir: os.homedir(),
    username: os.userInfo().username,
    ...overrides,
  };
  const { values } = parseArgs({
    args: [...args],
    strict: true,
    options: {
      audit: { type: 'boolean' },
      export: { type: 'boolean' },
      verify: { type: 'string' },
      source: { type: 'string' },
      set: { type: 'string', default: SET_NAME },
      profile: { type: 'string', default: 'strict' },
      'min-host-version': { type: 'string' },
      'student-model': { type: 'string', multiple: true },
      'student-lane': { type: 'string', multiple: true },
      cutoff: { type: 'string' },
      root: { type: 'string' },
    },
  });
  if (values.verify !== undefined) {
    deps.print(`verified, manifest sha256 ${verifyExport(path.resolve(values.verify))}`);
    return;
  }
  // First, so that a blocked set is refused before any record is read.
  assertSetAllowed(values.set, values.profile);
  if (values.audit && values.export) throw new ExportError('Choose --audit or --export.');
  if (!values.source) throw new ExportError('--source is required.');
  const minHostVersion = values['min-host-version'];
  if (!minHostVersion || !/^\d+\.\d+\.\d+$/.test(minHostVersion))
    throw new ExportError('--min-host-version <x.y.z> is required: the first release with correct pins.');

  const root = path.resolve(values.root ?? path.join(deps.homedir, '.ptah', 'intern-datasets'));
  if (values.export) assertOutsideRepository(root);
  const bytes = fs.readFileSync(values.source);
  const source = parseSource(bytes.toString('utf8'));
  const commit = values.export ? deps.exporterCommit() : '';
  const options = {
    minHostVersion,
    studentModels: [DEFAULT_STUDENT_MODEL, ...(values['student-model'] ?? [])],
    studentLanes: values['student-lane'] ?? [],
    groupKey: values.export ? groupKey(root) : randomBytes(32).toString('hex'),
  };
  if ([...options.studentModels, ...options.studentLanes].some((name) => name.trim() === ''))
    throw new ExportError('A student model or lane name is empty.');
  const built = buildRows(source, options);
  const split = splitRows(built.rows, parseCutoff(values.cutoff));
  deps.print(canonicalJson(summarize(built, split)));
  if (!values.export) {
    deps.print('Audit only. Nothing was written.');
    return;
  }
  const setFolder = path.join(root, SET_NAME);
  const plan = planExport(
    built, split, options,
    { exporterCommit: commit, sourceSha256: sha256(bytes), sourceAsOf: source.asOf },
    nextBuild(setFolder),
    { username: deps.username, homedir: deps.homedir },
  );
  if (!(await deps.confirm(plan.version))) {
    deps.print('Not confirmed. Nothing was exported.');
    return;
  }
  const folder = writeExport(setFolder, plan);
  deps.print(`wrote ${plan.version}, manifest sha256 ${verifyExport(folder)}`);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'export failed');
    process.exitCode = 1;
  });
}
