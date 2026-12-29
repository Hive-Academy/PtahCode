/**
 * Learning-set export for the local router model (TASK_2026_2544_9f40).
 *
 *   npx ts-node --transpile-only --project scripts/learning-set/tsconfig.json \
 *     scripts/export-learning-set.ts --source <records.jsonl> --min-host-version <x.y.z>          counts only
 *   ... --export      writes a new build, after a person types its name
 *   ... --verify <folder>   checks the hashes before and after training
 *
 * Nothing in the app calls this file. `--export` needs an interactive terminal
 * and has no flag that skips the question, so a hook, schedule or CI job cannot
 * start it by accident. Uses no network and only reads the source.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { assertSetAllowed, BlockedSetError, buildSet, groupKeyId, sha256 } from './learning-set/build-rows';
import { laneId, modelId, parseSource, SourceError } from './learning-set/source-schema';
import { LeakError } from './learning-set/split';
import {
  assertOutsideRepository, assertPerson, ExportError, priorBuilds, planExport, printableSummary,
  publish, SET_NAME, verifyExport,
} from './learning-set/write-export';

const DEFAULT_STUDENT_MODEL = 'Qwen4-35B-A3B';
const GROUP_KEY_FILE = '.group-key';

export interface CliDeps {
  readonly print: (line: string) => void;
  readonly exporterCommit: () => string;
  readonly homedir: string;
  readonly username: string;
}

/** The manifest names this commit, so uncommitted exporter code is refused. */
function cleanCommit(): string {
  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', __dirname, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  const sources = ['.', '../libs/shared/src', '../libs/backend/memory-curator/src/lib/triggers'];
  if (git('status', '--porcelain', '--', ...sources) !== '')
    throw new ExportError('Commit the exporter first: the manifest must name its exact code.');
  return git('rev-parse', 'HEAD');
}

/** Stable across builds, so the same source gives the same bytes. */
function groupKey(root: string): { key: string; save: () => void } {
  const file = path.join(root, GROUP_KEY_FILE);
  if (!fs.existsSync(file)) {
    const key = randomBytes(32).toString('hex');
    // `wx`: if another export saved a key meanwhile, this one fails.
    return { key, save: () => fs.writeFileSync(file, key, { mode: 0o600, flag: 'wx' }) };
  }
  if (process.platform !== 'win32') {
    const { mode, uid } = fs.statSync(file);
    if ((mode & 0o077) !== 0 || uid !== process.getuid?.())
      throw new ExportError('The group key file must be readable only by you.');
  }
  const key = fs.readFileSync(file, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new ExportError('The group key file is damaged.');
  return { key, save: () => undefined };
}

/** Milliseconds, or a full ISO time with an offset: a local time is ambiguous. */
function parseCutoff(text: string): number {
  const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/;
  const time = /^\d{13}$/.test(text) ? Number(text) : iso.test(text) ? Date.parse(text) : NaN;
  if (Number.isNaN(time)) throw new ExportError('--cutoff needs an ISO time with an offset.');
  return time;
}

/** Chosen once for a set version: a held-out row must never move to training. */
function cutoffFor(requested: string | undefined, stored: number | undefined): number | undefined {
  const wanted = requested === undefined ? undefined : parseCutoff(requested);
  if (stored !== undefined && wanted !== undefined && wanted !== stored)
    throw new ExportError('An earlier build of this set version fixed another cut-off.');
  return stored ?? wanted;
}

export async function runExportLearningSet(args: readonly string[], overrides: Partial<CliDeps> = {}): Promise<void> {
  const deps: CliDeps = {
    print: (line) => console.log(line),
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
  if (values.export) assertPerson();
  if (!values.source) throw new ExportError('--source is required.');
  const minHostVersion = values['min-host-version'];
  if (!minHostVersion || !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(minHostVersion))
    throw new ExportError('--min-host-version <x.y.z> is required: the first release with correct pins.');
  const studentModels = [DEFAULT_STUDENT_MODEL, ...(values['student-model'] ?? [])];
  const studentLanes = values['student-lane'] ?? [];
  if (
    !studentModels.every((name) => modelId.safeParse(name).success) ||
    !studentLanes.every((name) => laneId.safeParse(name).success)
  )
    throw new ExportError('A student model or lane is not a valid ID.');

  const root = path.resolve(values.root ?? path.join(deps.homedir, '.ptah', 'intern-datasets'));
  const setFolder = path.join(root, SET_NAME);
  if (values.export) assertOutsideRepository(root);
  const { key, save } = groupKey(root);
  const prior = priorBuilds(setFolder, groupKeyId(key));
  const cutoff = cutoffFor(values.cutoff, prior?.cutoff);
  const bytes = fs.readFileSync(values.source);
  const source = parseSource(bytes.toString('utf8'));
  const options = { minHostVersion, studentModels, studentLanes, groupKey: key };
  const built = buildSet(
    source,
    options,
    cutoff === undefined ? undefined : { cutoff, reservations: prior?.reservations },
  );
  const identity = { username: deps.username, homedir: deps.homedir };
  deps.print(printableSummary(built, identity));
  if (!values.export) {
    deps.print('Audit only. Nothing was written.');
    return;
  }
  const plan = planExport(
    built,
    options,
    { exporterCommit: deps.exporterCommit(), sourceSha256: sha256(bytes), sourceAsOf: source.asOf },
    (prior?.last ?? 0) + 1,
    identity,
  );
  const hash = await publish(setFolder, plan, save);
  deps.print(
    hash === undefined
      ? 'Not confirmed. Nothing was written.'
      : `wrote ${plan.version}, manifest sha256 ${hash}`,
  );
}

/** System messages can quote a path or an argument, so only their code is shown. */
export function safeMessage(error: unknown): string {
  if ([ExportError, SourceError, BlockedSetError, LeakError].some((type) => error instanceof type))
    return (error as Error).message;
  const code = (error as { code?: unknown } | null)?.code;
  return `Failed${typeof code === 'string' && /^[A-Z_0-9]+$/.test(code) ? ` (${code})` : ''}.`;
}

if (require.main === module) {
  runExportLearningSet(process.argv.slice(2)).catch((error: unknown) => {
    console.error(safeMessage(error));
    process.exitCode = 1;
  });
}
