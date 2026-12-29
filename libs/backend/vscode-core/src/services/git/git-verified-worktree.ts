import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type { Logger } from '../../logging';
import type { ExecGitResult } from '../../utils/exec-git';
import type { GitWriteRunner } from './git-write-lock';

/** File content that the caller read and checked; null when there is no file. */
export interface VerifiedWorktreeFile {
  /** Relative to the folder git runs in. */
  readonly path: string;
  readonly bytes: Buffer | null;
  /**
   * Entry kind observed when the caller read `bytes`. When provided,
   * `'link'` and a later transition to a symbolic link are refused so a
   * remote diff never exposes a link target.
   */
  readonly kind?: 'file' | 'link';
}

/** What git sees at a name. Only metadata, never file content. */
type WorktreeEntry =
  | { readonly kind: 'file'; readonly executable: boolean }
  | { readonly kind: 'link'; readonly target: Buffer }
  | { readonly kind: 'absent' };

const TEMP_PREFIX = 'ptah-diff-';
/** The prefix and the six characters that `mkdtemp` adds. */
const TEMP_NAME = new RegExp(`^${TEMP_PREFIX}[A-Za-z0-9]{6}$`);
const STALE_AFTER_MS = 60 * 60 * 1000;
/** On Windows another process can hold a new file open for a short time. */
const REMOVE_OPTIONS = {
  recursive: true,
  force: true,
  maxRetries: 5,
  retryDelay: 100,
} as const;

/** Settings with a file name that git resolves from the worktree's top. */
const FILE_SETTINGS = ['diff.orderFile', 'core.attributesFile'];

/** Whether this process has looked for folders of earlier processes. */
let staleRemoved = false;

/**
 * `git diff` of the index against `verified` instead of the real worktree.
 *
 * git gets a private worktree in the temp folder that holds only the given
 * bytes, so a file replaced after the caller's check cannot reach the patch.
 * The repository, its config and a copy of the index stay in use, so names,
 * modes, line endings and attributes give the same patch as the real worktree.
 * Clean filters are switched off: such a file is compared unfiltered.
 */
export async function diffVerifiedWorktree(
  exec: GitWriteRunner,
  cwd: string,
  verified: readonly VerifiedWorktreeFile[],
  diff: {
    readonly config: readonly string[];
    readonly flags: readonly string[];
  },
  logger: Pick<Logger, 'warn'>,
): Promise<ExecGitResult> {
  const files = verified.map((file) => ({
    path:
      process.platform === 'win32' ? file.path.replace(/\\/g, '/') : file.path,
    bytes: file.bytes,
    kind: file.kind,
  }));
  refuseNestedPaths(files.map((file) => file.path));
  if (files.some((file) => file.kind === 'link'))
    throw new Error('Verified worktree entry cannot be a symbolic link.');
  const located = await exec(
    [
      'rev-parse',
      '--absolute-git-dir',
      '--show-prefix',
      '--show-cdup',
      '--git-path',
      'index',
    ],
    cwd,
  );
  const lines = located.stdout.split(/\r?\n/);
  // A repository path with a line break gives more lines and is refused.
  if (located.exitCode !== 0 || lines.length !== 5 || !lines[0])
    throw new Error('Git could not locate the repository.');
  const [gitDir, prefix, cdup, index] = lines;
  const topLevel = path.resolve(cwd, cdup);
  const fileSettings = await absoluteFileSettings(exec, cwd, topLevel);

  if (!staleRemoved) {
    staleRemoved = true;
    await removeStaleFolders(logger);
  }
  const temp = await fs.realpath(
    await fs.mkdtemp(path.join(tmpdir(), TEMP_PREFIX)),
  );
  try {
    const worktree = path.join(temp, 'worktree');
    const workdir = path.join(worktree, prefix);
    const indexCopy = path.join(temp, 'index');
    await fs.mkdir(workdir, { recursive: true });
    await copyIndex(path.resolve(cwd, index), indexCopy);
    // git skips its automatic index refresh while this lock exists. A refresh
    // would look for every tracked file in the private worktree.
    await fs.writeFile(`${indexCopy}.lock`, '');

    await copyAttributes(
      topLevel,
      worktree,
      files.map((file) => prefix + file.path),
    );
    for (const file of files) {
      const target = path.join(workdir, file.path);
      await fs.rm(target, { force: true });
      if (file.bytes === null) continue;
      const entry = await readEntry(cwd, file.path);
      if (entry.kind === 'absent') continue;
      if (entry.kind === 'link' && file.kind === 'file')
        throw new Error('Worktree entry changed to a symbolic link.');
      await fs.mkdir(path.dirname(target), { recursive: true });
      if (entry.kind === 'link') {
        await fs.symlink(entry.target, target);
      } else {
        await fs.writeFile(target, file.bytes);
        await fs.chmod(target, entry.executable ? 0o700 : 0o600);
      }
    }

    const env = {
      GIT_DIR: gitDir,
      GIT_WORK_TREE: worktree,
      GIT_INDEX_FILE: indexCopy,
    };
    const paths = files.map((file) => file.path);
    const attributes = await exec(
      [
        ...asConfig('core.fsmonitor=false'),
        ...fileSettings,
        'check-attr',
        '-z',
        'filter',
        '--',
        ...paths,
      ],
      workdir,
      { env },
    );
    if (attributes.exitCode !== 0)
      throw new Error('Git could not read the file attributes.');
    return await exec(
      [
        ...diff.config,
        ...fileSettings,
        ...filterOverrides(attributes.stdout),
        // The copied index holds the real file's stat data. Full comparison
        // keeps git from taking the private file for that unchanged file.
        ...[
          'core.fsmonitor=false',
          'core.checkStat=default',
          'core.trustctime=true',
        ].flatMap(asConfig),
        'diff',
        ...diff.flags,
        '--',
        ...paths,
      ],
      workdir,
      { env },
    );
  } finally {
    await removeFolder(temp, logger);
  }
}

/**
 * Refuse a path that is a parent folder of another one. If the first path is a
 * link, the second file would be written through it, out of the temp folder.
 */
function refuseNestedPaths(paths: readonly string[]): void {
  const ignoresCase =
    process.platform === 'win32' || process.platform === 'darwin';
  const folders = paths.map((name) => {
    const normalized = path.posix.normalize(name);
    return `${ignoresCase ? normalized.normalize('NFC').toLowerCase() : normalized}/`;
  });
  if (
    folders.some((folder) =>
      folders.some((other) => other !== folder && other.startsWith(folder)),
    )
  )
    throw new Error('One requested path is inside the other one.');
}

/**
 * `-c` arguments that make the relative file names in {@link FILE_SETTINGS}
 * absolute. git would look for them in the private worktree.
 */
async function absoluteFileSettings(
  exec: GitWriteRunner,
  cwd: string,
  topLevel: string,
): Promise<string[]> {
  const pattern = FILE_SETTINGS.map((name) =>
    name.toLowerCase().replace('.', '\\.'),
  ).join('|');
  const { stdout, exitCode } = await exec(
    ['config', '-z', '--type=path', '--get-regexp', `^(${pattern})$`],
    cwd,
  );
  // 1 means that there is no such setting.
  if (exitCode !== 0 && exitCode !== 1)
    throw new Error('Git could not read the settings.');
  // All values are given, in order: the last one of a setting wins.
  return stdout.split('\0').flatMap((entry) => {
    const end = entry.indexOf('\n');
    if (end < 0) return [];
    const value = entry.slice(end + 1);
    return asConfig(
      `${entry.slice(0, end)}=${value && path.resolve(topLevel, value)}`,
    );
  });
}

/** A failure is logged: it must not replace the patch or the first error. */
async function removeFolder(
  folder: string,
  logger: Pick<Logger, 'warn'>,
): Promise<void> {
  try {
    await fs.rm(folder, REMOVE_OPTIONS);
  } catch (error: unknown) {
    // degradation-audit: reported - logged here; a later process removes it.
    logger.warn('[GitVerifiedWorktree] a temp folder could not be removed', {
      code: (error as NodeJS.ErrnoException | null)?.code,
    });
  }
}

/**
 * Remove the folders that an earlier process left when it ended too early. Only
 * a real folder with the exact name form, of this user and older than one hour.
 */
async function removeStaleFolders(logger: Pick<Logger, 'warn'>): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(tmpdir());
  } catch (error: unknown) {
    // degradation-audit: reported - logged here; the patch does not need it.
    logger.warn('[GitVerifiedWorktree] the temp folder could not be listed', {
      code: (error as NodeJS.ErrnoException | null)?.code,
    });
    return;
  }
  for (const name of names) {
    if (!TEMP_NAME.test(name)) continue;
    const folder = path.join(tmpdir(), name);
    if (await isStaleFolder(folder)) await removeFolder(folder, logger);
  }
}

async function isStaleFolder(folder: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(folder);
    // Windows has no user id; its temp folder belongs to one user.
    const user = process.getuid?.();
    return (
      stat.isDirectory() &&
      (user === undefined || stat.uid === user) &&
      Date.now() - stat.mtimeMs > STALE_AFTER_MS
    );
  } catch {
    // degradation-audit: reported - another process can remove it first; the
    // folder is then left alone.
    return false;
  }
}

function asConfig(setting: string): string[] {
  return ['-c', setting];
}

/** Settings that switch off each filter named in `check-attr -z` output. */
function filterOverrides(output: string): string[] {
  const fields = output.split('\0');
  const names = new Set(fields.filter((_, position) => position % 3 === 2));
  return [...names].flatMap((name) => {
    // `-c` ends the setting name at the first `=`.
    if (name.includes('='))
      throw new Error('This filter name is not supported.');
    return ['clean=', 'process=', 'required=false'].flatMap((setting) =>
      asConfig(`filter.${name}.${setting}`),
    );
  });
}

/** A repository without an index file has nothing staged. */
async function copyIndex(source: string, target: string): Promise<void> {
  try {
    await fs.copyFile(source, target, constants.COPYFILE_FICLONE);
  } catch (error: unknown) {
    if (!isAbsent(error)) throw error;
  }
}

/**
 * Copy the `.gitattributes` files that apply to `names`. They select the line
 * ending, encoding and diff driver; git does not print their text in a patch.
 */
async function copyAttributes(
  topLevel: string,
  worktree: string,
  names: readonly string[],
): Promise<void> {
  const folders = new Set<string>(['']);
  for (const name of names) {
    const segments = name.split('/').slice(0, -1);
    segments.forEach((_, position) =>
      folders.add(segments.slice(0, position + 1).join('/')),
    );
  }
  for (const folder of folders) {
    const text = await readAttributes(
      path.join(topLevel, folder, '.gitattributes'),
    );
    if (text === null) continue;
    await fs.mkdir(path.join(worktree, folder), { recursive: true });
    await fs.writeFile(path.join(worktree, folder, '.gitattributes'), text);
  }
}

/** git also ignores an attributes file that is a link or not a file. */
async function readAttributes(file: string): Promise<Buffer | null> {
  let handle: fs.FileHandle;
  try {
    if (!(await fs.lstat(file)).isFile()) return null;
    handle = await fs.open(
      file,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
  } catch (error: unknown) {
    if (isAbsent(error)) return null;
    throw error;
  }
  try {
    return (await handle.stat()).isFile() ? await handle.readFile() : null;
  } finally {
    await handle.close();
  }
}

/** git compares a link as its own text and sees no file below a linked folder. */
async function readEntry(cwd: string, name: string): Promise<WorktreeEntry> {
  const segments = name.split('/');
  let current = cwd;
  try {
    for (const segment of segments.slice(0, -1)) {
      current = path.join(current, segment);
      if ((await fs.lstat(current)).isSymbolicLink()) return { kind: 'absent' };
    }
    current = path.join(cwd, name);
    const stat = await fs.lstat(current);
    return stat.isSymbolicLink()
      ? {
          kind: 'link',
          target: await fs.readlink(current, { encoding: 'buffer' }),
        }
      : { kind: 'file', executable: (stat.mode & 0o100) !== 0 };
  } catch (error: unknown) {
    if (isAbsent(error)) return { kind: 'absent' };
    throw error;
  }
}

function isAbsent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}
