/**
 * File IO for `.ptah/project-state.json`.
 *
 * The host is the only writer: the MCP tool `ptah_project_state_update` and
 * the start-project seed both go through this module, on one write queue per
 * workspace root. Every write is a temp file plus a rename, so a crash leaves
 * at most a `.tmp` file and never a half-written state.
 *
 * The path is built here from the workspace root. No caller supplies a path.
 */

import { randomUUID } from 'crypto';
import * as path from 'path';

import { FileType } from '@ptah-extension/platform-core';
import type {
  FileStat,
  IFileSystemProvider,
} from '@ptah-extension/platform-core';
import {
  PROJECT_STATE_LIMITS,
  PROJECT_STATE_RELATIVE_PATH,
  normalizeProjectRoot,
} from '@ptah-extension/shared';
import type {
  ProjectState,
  ProjectStateReadResult,
} from '@ptah-extension/shared';
import {
  applyProjectStateUpdate,
  parseProjectStateFile,
} from '@ptah-extension/shared/schemas';
import type {
  ProjectStateUpdate,
  ProjectStateUpdateResult,
} from '@ptah-extension/shared/schemas';

const STATE_DIR = '.ptah';
const TMP_SUFFIX = '.tmp';
const PREVIOUS_FILE = 'project-state.previous.json';

/** Windows holds a file open for a moment after antivirus or an indexer touched it. */
const RENAME_RETRY_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY']);
export const PROJECT_STATE_RENAME_RETRIES = 3;
export const PROJECT_STATE_RENAME_RETRY_DELAY_MS = 50;

/** What `updateProjectState` returns: the shared merge result, or a host failure. */
export type ProjectStateIoUpdateResult =
  | ProjectStateUpdateResult
  /** The merge was fine but the file could not be read or written. Nothing was confirmed saved. */
  | { kind: 'io-error'; message: string };

export type ProjectStateSeedFileResult =
  | { kind: 'ok'; archivedPrevious: boolean }
  | { kind: 'io-error'; message: string };

/** Test seams: clock, id source and the retry delay. Production uses the defaults. */
export interface ProjectStateIoOptions {
  now?: () => string;
  newId?: () => string;
  sleep?: (ms: number) => Promise<void>;
  /** Random part of the temp file name. */
  tmpToken?: () => string;
}

export function projectStateFilePath(workspaceRoot: string): string {
  return path.join(workspaceRoot, PROJECT_STATE_RELATIVE_PATH);
}

// One queue per normalized root: the tool and the seed share it, and two
// spellings of one root (slashes, drive-letter case) share it too. An entry is
// removed once its chain is idle, so the map does not grow with the number of
// roots a process has seen.
const writeQueues = new Map<string, Promise<void>>();

function enqueue<T>(workspaceRoot: string, job: () => Promise<T>): Promise<T> {
  const key = normalizeProjectRoot(workspaceRoot);
  const previous = writeQueues.get(key) ?? Promise.resolve();
  const run = previous.then(job);
  // The chain outlives one failed job so the next writer still runs; the
  // failure itself reaches this job's caller through `run`.
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  writeQueues.set(key, tail);
  void tail.then(() => {
    if (writeQueues.get(key) === tail) writeQueues.delete(key);
  });
  return run;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const TOO_LARGE: ProjectStateReadResult = {
  kind: 'invalid',
  issues: [
    {
      path: '',
      message: `the file is larger than ${PROJECT_STATE_LIMITS.maxFileBytes} bytes`,
    },
  ],
};

const NOT_A_REGULAR_FILE: ProjectStateReadResult = {
  kind: 'invalid',
  issues: [
    {
      path: '',
      message:
        'the state file or the .ptah folder is a link or not a regular file and was not read',
    },
  ],
};

/**
 * Throws `UnsafeStatePathError` for a link or a non-regular file, so a writer
 * answers `io-error` (nothing for the agent to fix) while a plain read still
 * reports it as `invalid` for the page.
 */
async function readRaw(
  fs: IFileSystemProvider,
  workspaceRoot: string,
): Promise<ProjectStateReadResult> {
  const filePath = projectStateFilePath(workspaceRoot);
  // The `.ptah` folder gets the same check as the writes: a link there would
  // redirect the read to a folder outside the workspace.
  await requireRealStateDir(fs, path.join(workspaceRoot, STATE_DIR));
  // `lstat` does not follow a link: a committed link to a device or to a file
  // elsewhere must neither be read nor hang the root's write queue.
  const entry = await lstatIfPresent(fs, filePath);
  if (entry === undefined) return { kind: 'missing' };
  if (entry.type !== FileType.File) throw new UnsafeStatePathError();
  // The read itself is bounded and does not follow a link, so a swap after the
  // check above, or a file that grew since, cannot exceed the cap.
  let read: { bytes: Uint8Array; truncated: boolean };
  try {
    read = await fs.readFileBoundedNoFollow(
      filePath,
      PROJECT_STATE_LIMITS.maxFileBytes,
    );
  } catch (error: unknown) {
    // degradation-audit: optional-capability - the file vanished between the check and the read.
    if (errorCode(error) === 'ENOENT') return { kind: 'missing' };
    throw error;
  }
  if (
    read.truncated ||
    read.bytes.byteLength > PROJECT_STATE_LIMITS.maxFileBytes
  ) {
    return TOO_LARGE;
  }
  const text = Buffer.from(read.bytes).toString('utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // Not a failure of this module: a file that is not JSON is a corrupt state
    // and is reported to the caller as `invalid`. The text is never echoed.
    return {
      kind: 'invalid',
      issues: [{ path: '', message: 'the file is not valid JSON' }],
    };
  }
  return parseProjectStateFile(raw);
}

/**
 * Read and check the state file. Missing file: `missing`. Corrupt, too large or
 * from a newer Ptah: `invalid`. Throws only on an unexpected IO failure.
 */
export async function readProjectState(
  fs: IFileSystemProvider,
  workspaceRoot: string,
): Promise<ProjectStateReadResult> {
  try {
    return await readRaw(fs, workspaceRoot);
  } catch (error: unknown) {
    if (error instanceof UnsafeStatePathError) return NOT_A_REGULAR_FILE;
    throw error;
  }
}

async function renameWithRetry(
  fs: IFileSystemProvider,
  from: string,
  to: string,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await requireExistingStateDir(fs, path.dirname(from));
      await fs.rename(from, to);
      return;
    } catch (error: unknown) {
      const code = errorCode(error);
      const retryable = code !== undefined && RENAME_RETRY_CODES.has(code);
      if (!retryable || attempt >= PROJECT_STATE_RENAME_RETRIES) throw error;
      await sleep(PROJECT_STATE_RENAME_RETRY_DELAY_MS);
    }
  }
}

/** The state would not fit the file cap the reader enforces. Nothing was written. */
class StateTooLargeError extends Error {
  constructor() {
    super(
      `the state is larger than ${PROJECT_STATE_LIMITS.maxFileBytes} bytes once saved`,
    );
    this.name = 'StateTooLargeError';
  }
}

/**
 * Indented JSON for readability; compact JSON when that is what keeps the file
 * under the byte cap. The schema counts UTF-16 characters, the reader counts
 * bytes, so multi-byte text can pass the schema and still be refused on read.
 */
function serializeForFile(state: ProjectState): string {
  const indented = JSON.stringify(state, null, 2);
  if (
    Buffer.byteLength(indented, 'utf8') <= PROJECT_STATE_LIMITS.maxFileBytes
  ) {
    return indented;
  }
  const compact = JSON.stringify(state);
  if (Buffer.byteLength(compact, 'utf8') <= PROJECT_STATE_LIMITS.maxFileBytes) {
    return compact;
  }
  throw new StateTooLargeError();
}

/** A path the write needs is a link or not a directory. Nothing was written. */
class UnsafeStatePathError extends Error {
  readonly code = 'EUNSAFE_PATH';
  constructor() {
    super('the .ptah folder is a link or not a folder');
    this.name = 'UnsafeStatePathError';
  }
}

/** `lstat` that reports a missing path as `undefined` and rethrows anything else. */
async function lstatIfPresent(
  fs: IFileSystemProvider,
  target: string,
): Promise<FileStat | undefined> {
  try {
    return await fs.lstat(target);
  } catch (error: unknown) {
    if (errorCode(error) !== 'ENOENT') throw error;
    // A missing path is the normal first-write case.
    return undefined;
  }
}

/** Refuse a `.ptah` that exists as anything but a real directory (a link could redirect the write). */
async function requireRealStateDir(
  fs: IFileSystemProvider,
  stateDir: string,
): Promise<void> {
  const stat = await lstatIfPresent(fs, stateDir);
  if (stat && stat.type !== FileType.Directory)
    throw new UnsafeStatePathError();
}

// Without directory handles, a concurrent workspace writer can still swap the
// directory between the last lstat and the filesystem call.
async function requireExistingStateDir(
  fs: IFileSystemProvider,
  stateDir: string,
): Promise<void> {
  if ((await lstatIfPresent(fs, stateDir))?.type !== FileType.Directory)
    throw new UnsafeStatePathError();
}

/**
 * Temp file, then rename. The temp file has a random name and is created
 * exclusively, so a planted file or link at that path is never written
 * through. It is removed when the write fails.
 */
async function writeAtomic(
  fs: IFileSystemProvider,
  workspaceRoot: string,
  state: ProjectState,
  sleep: (ms: number) => Promise<void>,
  tmpToken: () => string,
): Promise<void> {
  const finalPath = projectStateFilePath(workspaceRoot);
  const stateDir = path.join(workspaceRoot, STATE_DIR);
  const tmpPath = path.join(
    stateDir,
    `${path.basename(finalPath)}.${tmpToken()}${TMP_SUFFIX}`,
  );
  // Checked before any file is touched: a too-large state must never replace a
  // file the reader can still open.
  const serialized = serializeForFile(state);
  // Checked before and after the create: the first stops `createDirectory`
  // from following a link, the second catches one planted in between.
  await requireRealStateDir(fs, stateDir);
  await fs.createDirectory(stateDir);
  await requireExistingStateDir(fs, stateDir);
  try {
    await fs.writeFileExclusive(tmpPath, serialized);
    await renameWithRetry(fs, tmpPath, finalPath, sleep);
  } catch (error: unknown) {
    // EEXIST: the path was not created by this write, so it is not removed.
    if (errorCode(error) !== 'EEXIST') {
      try {
        await requireExistingStateDir(fs, stateDir);
        await fs.delete(tmpPath);
      } catch {
        // degradation-audit: reported - the original write error is rethrown
        // below; a leftover `.tmp` has a random name and is harmless.
      }
    }
    throw error;
  }
}

/**
 * Apply one patch under the root's write queue: read, merge, check, write.
 * A rejected patch writes nothing. Never throws: an IO failure is an
 * `io-error` result whose message carries no file content.
 */
export function updateProjectState(
  fs: IFileSystemProvider,
  workspaceRoot: string,
  update: ProjectStateUpdate,
  options: ProjectStateIoOptions = {},
): Promise<ProjectStateIoUpdateResult> {
  const now = options.now ?? (() => new Date().toISOString());
  const newId = options.newId ?? randomUUID;
  const sleep = options.sleep ?? defaultSleep;
  const tmpToken = options.tmpToken ?? randomUUID;
  return enqueue(
    workspaceRoot,
    async (): Promise<ProjectStateIoUpdateResult> => {
      try {
        // The throwing read: a link is an io-error here, not a corrupt file.
        const current = await readRaw(fs, workspaceRoot);
        const result = applyProjectStateUpdate(current, update, now(), newId);
        if (result.kind === 'written') {
          await writeAtomic(fs, workspaceRoot, result.state, sleep, tmpToken);
        }
        return result;
      } catch (error: unknown) {
        if (error instanceof StateTooLargeError) {
          // The agent must see why: the patch is valid but the saved file would
          // be unreadable. Nothing was written.
          return {
            kind: 'rejected',
            issues: [
              {
                path: '',
                message: `${error.message}; shorten some text or remove items, then send the patch again`,
              },
            ],
          };
        }
        return {
          kind: 'io-error',
          message: `the project state file could not be read or written (${errorCode(error) ?? 'unknown error'})`,
        };
      }
    },
  );
}

/**
 * Write the first state of a new project. A file that is already there is moved
 * to `.ptah/project-state.previous.json` first, so a second start never mixes
 * two projects. Runs on the same queue as `updateProjectState`.
 */
export function seedProjectStateFile(
  fs: IFileSystemProvider,
  workspaceRoot: string,
  state: ProjectState,
  options: ProjectStateIoOptions = {},
): Promise<ProjectStateSeedFileResult> {
  const sleep = options.sleep ?? defaultSleep;
  const tmpToken = options.tmpToken ?? randomUUID;
  return enqueue(
    workspaceRoot,
    async (): Promise<ProjectStateSeedFileResult> => {
      try {
        const finalPath = projectStateFilePath(workspaceRoot);
        const stateDir = path.join(workspaceRoot, STATE_DIR);
        // Both checks run before the old file is archived, so a refused seed
        // never moves anything. If the new write fails after the archive, the
        // old state stays in the `.previous.json` file.
        serializeForFile(state);
        await requireRealStateDir(fs, stateDir);
        let archivedPrevious = false;
        const existing = await lstatIfPresent(fs, finalPath);
        if (existing !== undefined) {
          // `rename` moves a link itself and never its target.
          if (existing.type === FileType.Directory) {
            throw new UnsafeStatePathError();
          }
          await renameWithRetry(
            fs,
            finalPath,
            path.join(stateDir, PREVIOUS_FILE),
            sleep,
          );
          archivedPrevious = true;
        }
        await writeAtomic(fs, workspaceRoot, state, sleep, tmpToken);
        return { kind: 'ok', archivedPrevious };
      } catch (error: unknown) {
        if (error instanceof StateTooLargeError) {
          return { kind: 'io-error', message: error.message };
        }
        return {
          kind: 'io-error',
          message: `the project state file could not be written (${errorCode(error) ?? 'unknown error'})`,
        };
      }
    },
  );
}
