import { realpathSync, type BigIntStats } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rmdir,
  unlink,
} from 'node:fs/promises';
import {
  checkTargetAbsent,
  sameFolderIdentity,
  sameRealPath,
} from './clone-destination';
import { ghEnvironment } from './gh-environment';
import { pathRules } from './gh-paths';
import { confirmedEnd } from './gh-process';
import type {
  CloneProgress,
  FolderIdentity,
  GhProcessPort,
  GhResolverPort,
  GhUseLease,
  GhUseLockPort,
  OwnedProcess,
} from './github-ports';
import { canonicalRepositoryTarget } from './repository-target';

const OUTPUT_LIMIT = 65_536;
const STAGE_PREFIX = '.ptah-clone-';
const WINDOWS_RENAME_RETRIES = 6;
const WINDOWS_RENAME_DELAY_MS = 40;

export type CloneFailureCode =
  | 'invalid-target'
  | 'git-missing'
  | 'gh-missing'
  | 'destination-expired'
  | 'destination-not-writable'
  | 'target-exists'
  | 'path-too-long'
  | 'disk-full'
  | 'identity-changed'
  | 'clone-failed';

export interface CloneWorkspaceFsHooks {
  readonly mkdtemp?: typeof mkdtemp;
  readonly mkdir?: (path: string) => Promise<unknown>;
  readonly rename?: typeof rename;
  readonly rmdir?: typeof rmdir;
  readonly chmod?: typeof chmod;
  readonly lstat?: (
    path: string,
    opts: { readonly bigint: true },
  ) => Promise<BigIntStats>;
  readonly realpath?: (path: string) => string;
}

export interface PreparedStage {
  readonly staging: FolderIdentity;
  readonly enforcePrivateMode: boolean;
}

export type PrepareStageResult =
  | { readonly ok: true; readonly stage: PreparedStage }
  | {
      readonly ok: false;
      readonly code: CloneFailureCode;
      readonly staging?: FolderIdentity;
      readonly retainedPath?: string;
    };

export interface CloneRetryStopResult {
  readonly stop: 'confirmed' | 'unconfirmed';
  readonly retainedPath?: string;
}

export interface CloneWorkspaceOptions {
  readonly owner: string;
  readonly name: string;
  readonly parent: FolderIdentity;
  readonly childPath: string;
  readonly processes: GhProcessPort;
  readonly lock: GhUseLockPort;
  readonly gitResolver: GhResolverPort;
  readonly ghResolver: GhResolverPort;
  readonly signal: AbortSignal;
  readonly shouldDeleteIncompleteOnCancel?: () => boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly preparedStage?: PreparedStage;
  readonly onStagingCreated?: (staging: FolderIdentity) => void;
  readonly onProgress?: (progress: CloneProgress) => void;
  readonly fsHooks?: CloneWorkspaceFsHooks;
}

export type CloneWorkspaceResult =
  | {
      readonly kind: 'succeeded';
      readonly checkout: FolderIdentity;
      readonly empty: boolean;
    }
  | {
      readonly kind: 'cancelled';
      readonly staging?: FolderIdentity;
      readonly retainedPath?: string;
    }
  | {
      readonly kind: 'stop-failed';
      readonly staging: FolderIdentity;
      readonly retainedPath: string;
      readonly retryStop: () => Promise<CloneRetryStopResult>;
    }
  | {
      readonly kind: 'failed';
      readonly code: CloneFailureCode;
      readonly staging?: FolderIdentity;
      readonly retainedPath?: string;
      readonly childPath?: string;
    };

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined;
}

function mapFsError(
  error: unknown,
  fallback: CloneFailureCode,
): CloneFailureCode {
  const code = errorCode(error);
  if (code === 'EEXIST' || code === 'ENOTEMPTY') return 'target-exists';
  if (code === 'ENAMETOOLONG') return 'path-too-long';
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'disk-full';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return 'destination-not-writable';
  }
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'destination-expired';
  return fallback;
}

const PROGRESS_INTERVAL_MS = 300;
const PROGRESS_LINE =
  /(Receiving objects|Resolving deltas|Updating files|Checking out files):\s+(\d{1,3})%[^\r\n]*[\r\n]/g;

/** The last complete progress line in this text of `git clone --progress`. */
export function parseCloneProgress(text: string): CloneProgress | null {
  const last = [...text.matchAll(PROGRESS_LINE)].at(-1);
  if (!last) return null;
  const percent = Math.min(100, Number(last[2]));
  if (last[1] === 'Receiving objects') {
    const received = /, (\d+(?:\.\d+)? (?:bytes|[KMGT]iB))/.exec(last[0])?.[1];
    return { phase: 'receiving', percent, ...(received ? { received } : {}) };
  }
  return {
    phase: last[1] === 'Resolving deltas' ? 'resolving' : 'checkout',
    percent,
  };
}

/** Reports the progress of Git while the bytes go on to the reader. */
async function* withProgress(
  stream: AsyncIterable<Uint8Array>,
  report: (progress: CloneProgress) => void,
): AsyncGenerator<Uint8Array> {
  let tail = '';
  let shown = '';
  let next = 0;
  for await (const chunk of stream) {
    tail = (tail + Buffer.from(chunk).toString('latin1')).slice(-4096);
    const progress = parseCloneProgress(tail);
    const key = progress ? `${progress.phase}:${progress.percent}` : '';
    if (progress && key !== shown && performance.now() >= next) {
      shown = key;
      next = performance.now() + PROGRESS_INTERVAL_MS;
      report(progress);
    }
    yield chunk;
  }
}

async function collectBounded(
  stream: AsyncIterable<Uint8Array>,
  limit: number,
  keepTail = false,
): Promise<string> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    if (!keepTail) {
      const keep = Math.min(chunk.length, limit - length);
      if (keep > 0) {
        chunks.push(Buffer.from(chunk.subarray(0, keep)));
        length += keep;
      }
      continue;
    }
    if (chunk.length === 0) continue;
    if (chunk.length >= limit) {
      chunks.length = 0;
      chunks.push(Buffer.from(chunk.subarray(chunk.length - limit)));
      length = limit;
      continue;
    }
    chunks.push(Buffer.from(chunk));
    length += chunk.length;
    while (chunks.length > 1 && length - chunks[0].length >= limit) {
      length -= chunks[0].length;
      chunks.shift();
    }
  }
  const joined = Buffer.concat(chunks);
  const result =
    keepTail && joined.length > limit
      ? joined.subarray(joined.length - limit)
      : joined;
  return result.toString('utf8');
}

function classifyCloneStderr(stderr: string): CloneFailureCode {
  if (/filename too long/i.test(stderr)) return 'path-too-long';
  if (/no space left on device/i.test(stderr)) return 'disk-full';
  return 'clone-failed';
}

function shellQuoteForGit(executablePath: string): string {
  const slashPath = executablePath.replace(/\\/g, '/');
  return `'${slashPath.replace(/'/g, "'\\''")}'`;
}

export function buildGitClonePrefix(
  ghPath: string,
  cloneUrl: string,
): readonly string[] {
  return [
    '-c',
    'credential.helper=',
    '-c',
    'credential.https://github.com.helper=',
    '-c',
    `credential.https://github.com.helper=!${shellQuoteForGit(ghPath)} auth git-credential`,
    '-c',
    `url.${cloneUrl}.insteadOf=${cloneUrl}`,
    '-c',
    'http.followRedirects=false',
  ];
}

async function pathExists(
  targetPath: string,
  lstatFn: NonNullable<CloneWorkspaceFsHooks['lstat']> = lstat,
): Promise<boolean> {
  try {
    await lstatFn(targetPath, { bigint: true });
    return true;
  } catch (error) {
    const code = errorCode(error);
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}

async function verifyIdentityWithHooks(
  targetPath: string,
  expected: FolderIdentity,
  platform: NodeJS.Platform,
  lstatFn: NonNullable<CloneWorkspaceFsHooks['lstat']> = lstat,
  realpathFn: NonNullable<
    CloneWorkspaceFsHooks['realpath']
  > = realpathSync.native,
): Promise<boolean> {
  try {
    const stat = await lstatFn(targetPath, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    const realPath = realpathFn(targetPath);
    return sameFolderIdentity(
      { realPath, dev: stat.dev, ino: stat.ino },
      expected,
      platform,
    );
  } catch {
    // degradation-audit: reported - an unreadable folder fails the identity check; the
    // caller stops with destination-expired or identity-changed.
    return false;
  }
}

async function verifyPrivateStage(
  parent: FolderIdentity,
  staging: FolderIdentity,
  platform: NodeJS.Platform,
  lstatFn: NonNullable<CloneWorkspaceFsHooks['lstat']> = lstat,
  enforcePrivateMode = true,
  realpathFn: NonNullable<
    CloneWorkspaceFsHooks['realpath']
  > = realpathSync.native,
): Promise<boolean> {
  if (
    !(await verifyIdentityWithHooks(
      parent.realPath,
      parent,
      platform,
      lstatFn,
      realpathFn,
    ))
  ) {
    return false;
  }
  if (
    !(await verifyIdentityWithHooks(
      staging.realPath,
      staging,
      platform,
      lstatFn,
      realpathFn,
    ))
  ) {
    return false;
  }
  const rules = pathRules(platform);
  if (
    !sameRealPath(rules.dirname(staging.realPath), parent.realPath, platform)
  ) {
    return false;
  }
  if (!rules.basename(staging.realPath).startsWith(STAGE_PREFIX)) {
    return false;
  }
  if (platform !== 'win32') {
    try {
      const stat = await lstatFn(staging.realPath, { bigint: true });
      const uid = process.getuid?.();
      if (uid !== undefined && Number(stat.uid) !== uid) return false;
      if (enforcePrivateMode && (Number(stat.mode) & 0o077) !== 0) {
        return false;
      }
    } catch {
      // degradation-audit: reported - an unreadable stage is not proven private; the
      // caller stops with identity-changed and deletes nothing.
      return false;
    }
  }
  return true;
}

async function verifyGitDirectory(
  rootPath: string,
  platform: NodeJS.Platform,
  lstatFn: NonNullable<CloneWorkspaceFsHooks['lstat']> = lstat,
  realpathFn: (path: string) => string = realpathSync.native,
): Promise<boolean> {
  const gitDir = pathRules(platform).join(rootPath, '.git');
  try {
    const stat = await lstatFn(gitDir, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    const realGitDir = realpathFn(gitDir);
    return sameRealPath(realGitDir, gitDir, platform);
  } catch {
    // degradation-audit: reported - the caller stops with identity-changed and does not
    // open the folder.
    return false;
  }
}

async function removeTreeNoFollow(
  dirPath: string,
  platform: NodeJS.Platform,
): Promise<void> {
  const rules = pathRules(platform);
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = rules.join(dirPath, entry.name);
    const stat = await lstat(entryPath, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      await unlink(entryPath);
    } else {
      await removeTreeNoFollow(entryPath, platform);
    }
  }
  await rmdir(dirPath);
}

export async function removeEmptyStageSafely(
  parent: FolderIdentity,
  stagePath: string,
  platform: NodeJS.Platform = process.platform,
  fsHooks?: Pick<CloneWorkspaceFsHooks, 'lstat' | 'realpath' | 'rmdir'>,
  expectedIdentity?: Pick<FolderIdentity, 'dev' | 'ino'>,
): Promise<boolean> {
  const lstatFn = fsHooks?.lstat ?? lstat;
  const realpathFn = fsHooks?.realpath ?? realpathSync.native;
  const rmdirFn = fsHooks?.rmdir ?? rmdir;
  const rules = pathRules(platform);
  try {
    const stat = await lstatFn(stagePath, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    if (
      expectedIdentity &&
      (stat.dev !== expectedIdentity.dev || stat.ino !== expectedIdentity.ino)
    ) {
      return false;
    }
    const realStagePath = realpathFn(stagePath);
    if (
      !sameRealPath(rules.dirname(realStagePath), parent.realPath, platform) ||
      !rules.basename(realStagePath).startsWith(STAGE_PREFIX)
    ) {
      return false;
    }
    await rmdirFn(realStagePath);
    return true;
  } catch (error) {
    return errorCode(error) === 'ENOENT';
  }
}

export async function removePrivateStageSafely(
  parent: FolderIdentity,
  staging: FolderIdentity,
  platform: NodeJS.Platform = process.platform,
  enforcePrivateMode = true,
  fsHooks?: Pick<CloneWorkspaceFsHooks, 'lstat' | 'realpath'>,
): Promise<boolean> {
  if (
    !(await verifyPrivateStage(
      parent,
      staging,
      platform,
      fsHooks?.lstat,
      enforcePrivateMode,
      fsHooks?.realpath,
    ))
  ) {
    return false;
  }
  try {
    await removeTreeNoFollow(staging.realPath, platform);
    return true;
  } catch {
    // degradation-audit: reported - the caller reads the folder again and gives its
    // path to the user as retainedPath.
    return false;
  }
}

export async function preparePrivateStage(input: {
  readonly parent: FolderIdentity;
  readonly childPath: string;
  readonly platform?: NodeJS.Platform;
  readonly fsHooks?: CloneWorkspaceFsHooks;
}): Promise<PrepareStageResult> {
  const platform = input.platform ?? process.platform;
  const fsHooks: Required<CloneWorkspaceFsHooks> = {
    mkdtemp: input.fsHooks?.mkdtemp ?? mkdtemp,
    mkdir: input.fsHooks?.mkdir ?? mkdir,
    rename: input.fsHooks?.rename ?? rename,
    rmdir: input.fsHooks?.rmdir ?? rmdir,
    chmod: input.fsHooks?.chmod ?? chmod,
    lstat: input.fsHooks?.lstat ?? lstat,
    realpath: input.fsHooks?.realpath ?? realpathSync.native,
  };
  if (
    !(await verifyIdentityWithHooks(
      input.parent.realPath,
      input.parent,
      platform,
      fsHooks.lstat,
      fsHooks.realpath,
    ))
  ) {
    return { ok: false, code: 'destination-expired' };
  }
  const initialAbsent = await checkTargetAbsent(input.childPath);
  if (initialAbsent !== 'absent') {
    return {
      ok: false,
      code:
        initialAbsent === 'exists'
          ? 'target-exists'
          : initialAbsent === 'path-too-long'
            ? 'path-too-long'
            : 'destination-not-writable',
    };
  }
  const rules = pathRules(platform);
  let createdStagePath: string | undefined;
  let realStagePath: string | undefined;
  let expectedDevIno: Pick<FolderIdentity, 'dev' | 'ino'> | undefined;
  let provedStaging: FolderIdentity | undefined;
  const cleanupEmptyOnError = async (
    code: CloneFailureCode,
  ): Promise<PrepareStageResult> => {
    const target = realStagePath ?? createdStagePath;
    if (!target) return { ok: false, code };
    const removed = await removeEmptyStageSafely(
      input.parent,
      target,
      platform,
      fsHooks,
      expectedDevIno,
    );
    if (!removed && (await pathExists(target, fsHooks.lstat))) {
      return {
        ok: false,
        code,
        ...(provedStaging ? { staging: provedStaging } : {}),
        retainedPath: target,
      };
    }
    return { ok: false, code };
  };
  try {
    createdStagePath = await fsHooks.mkdtemp(
      rules.join(input.parent.realPath, STAGE_PREFIX),
    );
  } catch (error) {
    return {
      ok: false,
      code: mapFsError(error, 'destination-not-writable'),
    };
  }
  try {
    if (platform !== 'win32') {
      await fsHooks.chmod(createdStagePath, 0o700);
    }
    realStagePath = fsHooks.realpath(createdStagePath);
    const stat = await fsHooks.lstat(realStagePath, { bigint: true });
    expectedDevIno = { dev: stat.dev, ino: stat.ino };
    if (
      stat.isSymbolicLink() ||
      !stat.isDirectory() ||
      !sameRealPath(
        rules.dirname(realStagePath),
        input.parent.realPath,
        platform,
      ) ||
      !rules.basename(realStagePath).startsWith(STAGE_PREFIX)
    ) {
      return await cleanupEmptyOnError('identity-changed');
    }
    provedStaging = {
      realPath: realStagePath,
      dev: stat.dev,
      ino: stat.ino,
    };
    if (platform !== 'win32') {
      const uid = process.getuid?.();
      if (uid !== undefined && Number(stat.uid) !== uid) {
        return await cleanupEmptyOnError('destination-not-writable');
      }
    }
    const enforcePrivateMode =
      platform === 'win32' ? false : (Number(stat.mode) & 0o077) === 0;
    return {
      ok: true,
      stage: {
        staging: {
          realPath: realStagePath,
          dev: stat.dev,
          ino: stat.ino,
        },
        enforcePrivateMode,
      },
    };
  } catch (error) {
    return cleanupEmptyOnError(mapFsError(error, 'destination-not-writable'));
  }
}

type ChildRunResult =
  | {
      readonly kind: 'completed';
      readonly end: Awaited<OwnedProcess['end']>;
      readonly stdout: string;
      readonly stderr: string;
    }
  | { readonly kind: 'cancelled' }
  | {
      readonly kind: 'stop-failed';
      readonly retryStop: () => Promise<'confirmed' | 'unconfirmed'>;
    };

async function runOwnedChild(
  child: OwnedProcess,
  signal: AbortSignal,
  onProgress?: (progress: CloneProgress) => void,
): Promise<ChildRunResult> {
  const stdoutPromise = collectBounded(child.stdout, OUTPUT_LIMIT, false);
  const stderrPromise = collectBounded(
    onProgress ? withProgress(child.stderr, onProgress) : child.stderr,
    OUTPUT_LIMIT,
    true,
  );
  let aborted = signal.aborted;
  let stopPromise: Promise<'confirmed' | 'unconfirmed'> | undefined;

  const triggerStop = () => {
    aborted = true;
    stopPromise ??= child.stop();
    return stopPromise;
  };

  // A stopped clone does not use its output, but a late rejection needs a handler.
  const ignoreOutput = () => {
    // degradation-audit: reported - the result is the stop itself, cancelled or
    // stop-failed; the output of a killed process adds nothing to it.
    void Promise.all([stdoutPromise, stderrPromise]).catch(() => undefined);
  };

  let onAbort: (() => void) | undefined;
  const stopRace = new Promise<{
    readonly kind: 'stopped';
    readonly stop: 'confirmed' | 'unconfirmed';
  }>((resolve) => {
    onAbort = () => {
      void triggerStop().then((stop) => resolve({ kind: 'stopped', stop }));
    };
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });

  try {
    const raced = await Promise.race([
      confirmedEnd(child).then((end) => ({ kind: 'ended' as const, end })),
      stopRace,
    ]);

    if (raced.kind === 'stopped') {
      if (raced.stop === 'unconfirmed') {
        ignoreOutput();
        return {
          kind: 'stop-failed',
          retryStop: async () => {
            const result = await child.stop();
            if (result === 'confirmed') await confirmedEnd(child);
            return result;
          },
        };
      }
      await confirmedEnd(child);
      ignoreOutput();
      return { kind: 'cancelled' };
    }

    if (aborted) {
      const stop = await triggerStop();
      if (stop === 'unconfirmed') {
        ignoreOutput();
        return {
          kind: 'stop-failed',
          retryStop: async () => {
            const result = await child.stop();
            if (result === 'confirmed') await confirmedEnd(child);
            return result;
          },
        };
      }
      ignoreOutput();
      return { kind: 'cancelled' };
    }

    const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
    return { kind: 'completed', end: raced.end, stdout, stderr };
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function stripSingleLineEnding(output: string): string {
  return output.replace(/\r?\n$/, '');
}

export async function publishStage(input: {
  parent: FolderIdentity;
  staging: FolderIdentity;
  childPath: string;
  platform: NodeJS.Platform;
  enforcePrivateMode?: boolean;
  fsHooks?: CloneWorkspaceFsHooks;
}): Promise<
  | { readonly ok: true; readonly checkout: FolderIdentity }
  | {
      readonly ok: false;
      readonly code: CloneFailureCode;
      readonly childPath?: string;
      readonly staging?: FolderIdentity;
      readonly retainedPath?: string;
    }
> {
  const { parent, staging, childPath, platform } = input;
  const enforcePrivateMode = input.enforcePrivateMode ?? true;
  const fsHooks: Required<CloneWorkspaceFsHooks> = {
    mkdtemp: input.fsHooks?.mkdtemp ?? mkdtemp,
    mkdir: input.fsHooks?.mkdir ?? mkdir,
    rename: input.fsHooks?.rename ?? rename,
    rmdir: input.fsHooks?.rmdir ?? rmdir,
    chmod: input.fsHooks?.chmod ?? chmod,
    lstat: input.fsHooks?.lstat ?? lstat,
    realpath: input.fsHooks?.realpath ?? realpathSync.native,
  };
  const expectedPublished: FolderIdentity = {
    realPath: childPath,
    dev: staging.dev,
    ino: staging.ino,
  };

  if (
    !(await verifyPrivateStage(
      parent,
      staging,
      platform,
      fsHooks.lstat,
      enforcePrivateMode,
      fsHooks.realpath,
    ))
  ) {
    return { ok: false, code: 'identity-changed' };
  }

  const initialAbsent = await checkTargetAbsent(childPath);
  if (initialAbsent !== 'absent') {
    return {
      ok: false,
      code:
        initialAbsent === 'exists'
          ? 'target-exists'
          : initialAbsent === 'path-too-long'
            ? 'path-too-long'
            : 'destination-not-writable',
    };
  }

  if (platform !== 'win32') {
    try {
      await fsHooks.mkdir(childPath);
    } catch (error) {
      return { ok: false, code: mapFsError(error, 'destination-not-writable') };
    }

    let reservedMode: number;
    try {
      const reservedStat = await fsHooks.lstat(childPath, { bigint: true });
      if (reservedStat.isSymbolicLink() || !reservedStat.isDirectory()) {
        return { ok: false, code: 'target-exists', childPath };
      }
      reservedMode = Number(reservedStat.mode) & 0o777;
    } catch (error) {
      try {
        await fsHooks.rmdir(childPath);
      } catch {
        return { ok: false, code: 'target-exists', childPath };
      }
      return { ok: false, code: mapFsError(error, 'destination-not-writable') };
    }

    try {
      await fsHooks.chmod(staging.realPath, reservedMode);
      await fsHooks.rename(staging.realPath, childPath);
    } catch (error) {
      const failureCode = mapFsError(error, 'clone-failed');
      try {
        await fsHooks.rmdir(childPath);
        return { ok: false, code: failureCode };
      } catch {
        // Reservation could not be removed; report both final and staging paths.
        return { ok: false, code: 'target-exists', childPath };
      }
    }
  } else {
    let renamed = false;
    for (let attempt = 0; attempt <= WINDOWS_RENAME_RETRIES; attempt++) {
      const status = await checkTargetAbsent(childPath);
      if (status !== 'absent') {
        return {
          ok: false,
          code:
            status === 'exists'
              ? 'target-exists'
              : status === 'path-too-long'
                ? 'path-too-long'
                : 'destination-not-writable',
        };
      }
      if (
        !(await verifyPrivateStage(
          parent,
          staging,
          platform,
          fsHooks.lstat,
          enforcePrivateMode,
          fsHooks.realpath,
        ))
      ) {
        return { ok: false, code: 'identity-changed' };
      }
      try {
        // Windows refuses a directory here, but it can replace a file that
        // another program made after the check above. Node has no safer call.
        await fsHooks.rename(staging.realPath, childPath);
        renamed = true;
        break;
      } catch (error) {
        const code = errorCode(error);
        if (code === 'EEXIST' || code === 'ENOTEMPTY') {
          return { ok: false, code: 'target-exists' };
        }
        if (
          (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') &&
          attempt < WINDOWS_RENAME_RETRIES
        ) {
          await new Promise((resolve) =>
            setTimeout(resolve, WINDOWS_RENAME_DELAY_MS),
          );
          continue;
        }
        return { ok: false, code: mapFsError(error, 'clone-failed') };
      }
    }
    if (!renamed) {
      return { ok: false, code: 'destination-not-writable' };
    }
  }

  const publishedIdentityOk = await verifyIdentityWithHooks(
    childPath,
    expectedPublished,
    platform,
    fsHooks.lstat,
    fsHooks.realpath,
  );
  if (
    !publishedIdentityOk ||
    !(await verifyGitDirectory(
      childPath,
      platform,
      fsHooks.lstat,
      fsHooks.realpath,
    ))
  ) {
    return {
      ok: false,
      code: 'identity-changed',
      childPath,
      ...(publishedIdentityOk ? { staging: expectedPublished } : {}),
      retainedPath: childPath,
    };
  }

  return { ok: true, checkout: expectedPublished };
}

export async function cloneWorkspace(
  options: CloneWorkspaceOptions,
): Promise<CloneWorkspaceResult> {
  const platform = options.platform ?? process.platform;
  const fsHooks: Required<CloneWorkspaceFsHooks> = {
    mkdtemp: options.fsHooks?.mkdtemp ?? mkdtemp,
    mkdir: options.fsHooks?.mkdir ?? mkdir,
    rename: options.fsHooks?.rename ?? rename,
    rmdir: options.fsHooks?.rmdir ?? rmdir,
    chmod: options.fsHooks?.chmod ?? chmod,
    lstat: options.fsHooks?.lstat ?? lstat,
    realpath: options.fsHooks?.realpath ?? realpathSync.native,
  };

  const target = canonicalRepositoryTarget(
    options.owner,
    options.name,
    platform,
  );
  if (!target) {
    return { kind: 'failed', code: 'invalid-target' };
  }

  if (options.signal.aborted) {
    return { kind: 'cancelled' };
  }

  let staging: FolderIdentity;
  let enforcePrivateMode: boolean;
  if (options.preparedStage) {
    staging = options.preparedStage.staging;
    enforcePrivateMode = options.preparedStage.enforcePrivateMode;
    if (
      !(await verifyPrivateStage(
        options.parent,
        staging,
        platform,
        fsHooks.lstat,
        enforcePrivateMode,
        fsHooks.realpath,
      ))
    ) {
      const exists = await pathExists(staging.realPath, fsHooks.lstat);
      return {
        kind: 'failed',
        code: 'identity-changed',
        ...(exists ? { staging, retainedPath: staging.realPath } : {}),
      };
    }
  } else {
    const prepared = await preparePrivateStage({
      parent: options.parent,
      childPath: options.childPath,
      platform,
      fsHooks,
    });
    if (!prepared.ok) {
      return {
        kind: 'failed',
        code: prepared.code,
        ...(prepared.staging ? { staging: prepared.staging } : {}),
        ...(prepared.retainedPath
          ? { retainedPath: prepared.retainedPath }
          : {}),
      };
    }
    staging = prepared.stage.staging;
    enforcePrivateMode = prepared.stage.enforcePrivateMode;
    options.onStagingCreated?.(staging);
  }

  const shouldDeleteIncomplete = () =>
    options.shouldDeleteIncompleteOnCancel?.() ?? true;

  let lease: GhUseLease | undefined;
  let cloneCompleted = false;

  const cleanupIncompleteAndReturn = async (
    result: CloneWorkspaceResult,
  ): Promise<CloneWorkspaceResult> => {
    lease?.release();
    lease = undefined;
    if (!cloneCompleted && result.kind !== 'stop-failed') {
      if (result.kind !== 'cancelled' || shouldDeleteIncomplete()) {
        const removed = await removePrivateStageSafely(
          options.parent,
          staging,
          platform,
          enforcePrivateMode,
          fsHooks,
        );
        if (!removed && (await pathExists(staging.realPath, fsHooks.lstat))) {
          if (result.kind === 'cancelled') {
            return {
              kind: 'cancelled',
              staging,
              retainedPath: staging.realPath,
            };
          }
          if (result.kind === 'failed') {
            return {
              ...result,
              staging,
              retainedPath: staging.realPath,
            };
          }
        }
        return result;
      }
      if (await pathExists(staging.realPath, fsHooks.lstat)) {
        return {
          kind: 'cancelled',
          staging,
          retainedPath: staging.realPath,
        };
      }
    }
    return result;
  };

  try {
    try {
      lease = await options.lock.acquireShared(options.signal);
    } catch {
      return await cleanupIncompleteAndReturn({ kind: 'cancelled' });
    }

    const resolveTools = async (): Promise<
      | {
          readonly ok: true;
          readonly gitPath: string;
          readonly gitGuard: Extract<
            Awaited<ReturnType<GhResolverPort['resolve']>>,
            { kind: 'ready' }
          >['guard'];
          readonly ghPath: string;
        }
      | { readonly ok: false; readonly result: CloneWorkspaceResult }
    > => {
      if (options.signal.aborted) {
        return { ok: false, result: { kind: 'cancelled' } };
      }
      let gitRes: Awaited<ReturnType<GhResolverPort['resolve']>>;
      let ghRes: Awaited<ReturnType<GhResolverPort['resolve']>>;
      try {
        gitRes = await options.gitResolver.resolve({ signal: options.signal });
        ghRes = await options.ghResolver.resolve({ signal: options.signal });
      } catch {
        return {
          ok: false,
          result: options.signal.aborted
            ? { kind: 'cancelled' }
            : { kind: 'failed', code: 'git-missing' },
        };
      }
      if (options.signal.aborted) {
        return { ok: false, result: { kind: 'cancelled' } };
      }
      if (gitRes.kind !== 'ready') {
        return { ok: false, result: { kind: 'failed', code: 'git-missing' } };
      }
      if (ghRes.kind !== 'ready') {
        return { ok: false, result: { kind: 'failed', code: 'gh-missing' } };
      }
      return {
        ok: true,
        gitPath: gitRes.path,
        gitGuard: gitRes.guard,
        ghPath: ghRes.path,
      };
    };

    const runGit = async (
      gitArgs: readonly string[],
      allowGuardRetry: boolean,
    ): Promise<
      | { readonly kind: 'ok'; readonly stdout: string }
      | { readonly kind: 'exit-error'; readonly stderr: string }
      | { readonly kind: 'terminated'; readonly result: CloneWorkspaceResult }
    > => {
      for (let attempt = 0; attempt < (allowGuardRetry ? 2 : 1); attempt++) {
        if (options.signal.aborted) {
          return { kind: 'terminated', result: { kind: 'cancelled' } };
        }
        if (
          !(await verifyPrivateStage(
            options.parent,
            staging,
            platform,
            fsHooks.lstat,
            enforcePrivateMode,
            fsHooks.realpath,
          ))
        ) {
          return {
            kind: 'terminated',
            result: {
              kind: 'failed',
              code: 'identity-changed',
              ...(cloneCompleted &&
              (await pathExists(staging.realPath, fsHooks.lstat))
                ? { staging, retainedPath: staging.realPath }
                : {}),
            },
          };
        }
        const tools = await resolveTools();
        if (!tools.ok) {
          return { kind: 'terminated', result: tools.result };
        }

        const prefixArgs = buildGitClonePrefix(tools.ghPath, target.cloneUrl);
        const childEnv: Record<string, string> = {
          ...ghEnvironment(options.env, platform),
          GIT_ALLOW_PROTOCOL: 'https',
          GIT_CEILING_DIRECTORIES: options.parent.realPath,
        };
        const child = options.processes.start({
          path: tools.gitPath,
          guard: tools.gitGuard,
          args: [...prefixArgs, ...gitArgs],
          cwd: staging.realPath,
          env: childEnv,
          signal: options.signal,
        });

        const run = await runOwnedChild(
          child,
          options.signal,
          gitArgs[0] === 'clone' ? options.onProgress : undefined,
        );
        if (run.kind === 'stop-failed') {
          const activeLease = lease;
          lease = undefined;
          return {
            kind: 'terminated',
            result: {
              kind: 'stop-failed',
              staging,
              retainedPath: staging.realPath,
              retryStop: async () => {
                const stopResult = await run.retryStop();
                if (stopResult === 'confirmed') {
                  activeLease?.release();
                  if (!cloneCompleted && shouldDeleteIncomplete()) {
                    const removed = await removePrivateStageSafely(
                      options.parent,
                      staging,
                      platform,
                      enforcePrivateMode,
                      fsHooks,
                    );
                    if (
                      removed ||
                      !(await pathExists(staging.realPath, fsHooks.lstat))
                    ) {
                      return { stop: 'confirmed' };
                    }
                  }
                  return {
                    stop: 'confirmed',
                    ...((await pathExists(staging.realPath, fsHooks.lstat))
                      ? { retainedPath: staging.realPath }
                      : {}),
                  };
                }
                return {
                  stop: 'unconfirmed',
                  retainedPath: staging.realPath,
                };
              },
            },
          };
        }
        if (run.kind === 'cancelled') {
          return { kind: 'terminated', result: { kind: 'cancelled' } };
        }
        if (
          run.end.kind === 'not-started' &&
          run.end.errorCode === 'ELAUNCHGUARD' &&
          allowGuardRetry &&
          attempt === 0
        ) {
          options.gitResolver.invalidate();
          options.ghResolver.invalidate();
          continue;
        }
        if (run.end.kind !== 'closed') {
          return {
            kind: 'terminated',
            result: { kind: 'failed', code: 'git-missing' },
          };
        }
        if (run.end.code !== 0) {
          return { kind: 'exit-error', stderr: run.stderr };
        }
        return { kind: 'ok', stdout: run.stdout };
      }
      return {
        kind: 'terminated',
        result: { kind: 'failed', code: 'git-missing' },
      };
    };

    // Preflight effective fetch address offline before any network contact.
    const preflight = await runGit(
      ['ls-remote', '--get-url', '--', target.cloneUrl],
      true,
    );
    if (preflight.kind === 'terminated') {
      return cleanupIncompleteAndReturn(preflight.result);
    }
    if (preflight.kind === 'exit-error') {
      return cleanupIncompleteAndReturn({
        kind: 'failed',
        code: 'clone-failed',
      });
    }
    const preflightUrl = stripSingleLineEnding(preflight.stdout);
    if (
      preflightUrl !== target.cloneUrl ||
      preflightUrl.includes('\n') ||
      preflightUrl.includes('\r')
    ) {
      return cleanupIncompleteAndReturn({
        kind: 'failed',
        code: 'clone-failed',
      });
    }

    // Clone into empty private staging.
    const cloneRun = await runGit(
      ['clone', '--progress', '--origin', 'origin', '--', target.cloneUrl, '.'],
      true,
    );
    if (cloneRun.kind === 'terminated') {
      return cleanupIncompleteAndReturn(cloneRun.result);
    }
    if (cloneRun.kind === 'exit-error') {
      return cleanupIncompleteAndReturn({
        kind: 'failed',
        code: classifyCloneStderr(cloneRun.stderr),
      });
    }

    cloneCompleted = true;

    if (options.signal.aborted) {
      lease.release();
      lease = undefined;
      return {
        kind: 'cancelled',
        staging,
        retainedPath: staging.realPath,
      };
    }

    if (
      !(await verifyPrivateStage(
        options.parent,
        staging,
        platform,
        fsHooks.lstat,
        enforcePrivateMode,
        fsHooks.realpath,
      ))
    ) {
      lease.release();
      lease = undefined;
      return {
        kind: 'failed',
        code: 'identity-changed',
        staging,
        retainedPath: staging.realPath,
      };
    }

    if (
      !(await verifyGitDirectory(
        staging.realPath,
        platform,
        fsHooks.lstat,
        fsHooks.realpath,
      ))
    ) {
      lease.release();
      lease = undefined;
      return {
        kind: 'failed',
        code: 'clone-failed',
        staging,
        retainedPath: staging.realPath,
      };
    }

    const finishPostCloneFailure = (
      runResult:
        | { readonly kind: 'exit-error'; readonly stderr: string }
        | {
            readonly kind: 'terminated';
            readonly result: CloneWorkspaceResult;
          },
    ): CloneWorkspaceResult => {
      if (
        runResult.kind === 'terminated' &&
        runResult.result.kind === 'stop-failed'
      ) {
        return runResult.result;
      }
      lease?.release();
      lease = undefined;
      if (runResult.kind === 'terminated') {
        if (runResult.result.kind === 'cancelled') {
          return { kind: 'cancelled', staging, retainedPath: staging.realPath };
        }
        if (runResult.result.kind === 'failed') {
          return {
            kind: 'failed',
            code: runResult.result.code,
            staging,
            retainedPath: staging.realPath,
          };
        }
      }
      return {
        kind: 'failed',
        code: 'clone-failed',
        staging,
        retainedPath: staging.realPath,
      };
    };

    const topLevel = await runGit(['rev-parse', '--show-toplevel'], false);
    if (topLevel.kind !== 'ok') return finishPostCloneFailure(topLevel);
    if (
      !sameRealPath(
        stripSingleLineEnding(topLevel.stdout),
        staging.realPath,
        platform,
      )
    ) {
      lease.release();
      lease = undefined;
      return {
        kind: 'failed',
        code: 'identity-changed',
        staging,
        retainedPath: staging.realPath,
      };
    }

    const rawOrigin = await runGit(
      ['config', '--local', '--null', '--get-all', 'remote.origin.url'],
      false,
    );
    if (rawOrigin.kind !== 'ok') return finishPostCloneFailure(rawOrigin);
    const rawUrls = rawOrigin.stdout.split('\0').filter((v) => v.length > 0);
    if (rawUrls.length !== 1 || rawUrls[0] !== target.cloneUrl) {
      lease.release();
      lease = undefined;
      return {
        kind: 'failed',
        code: 'clone-failed',
        staging,
        retainedPath: staging.realPath,
      };
    }

    const effectiveFetch = await runGit(
      ['ls-remote', '--get-url', '--', 'origin'],
      false,
    );
    if (effectiveFetch.kind !== 'ok') {
      return finishPostCloneFailure(effectiveFetch);
    }
    const fetchUrl = stripSingleLineEnding(effectiveFetch.stdout);
    if (
      fetchUrl !== target.cloneUrl ||
      fetchUrl.includes('\n') ||
      fetchUrl.includes('\r')
    ) {
      lease.release();
      lease = undefined;
      return {
        kind: 'failed',
        code: 'clone-failed',
        staging,
        retainedPath: staging.realPath,
      };
    }

    const refs = await runGit(
      ['for-each-ref', '--count=1', '--format=%(refname)'],
      false,
    );
    if (refs.kind !== 'ok') return finishPostCloneFailure(refs);
    const empty = refs.stdout.trim().length === 0;

    lease.release();
    lease = undefined;

    if (options.signal.aborted) {
      return {
        kind: 'cancelled',
        staging,
        retainedPath: staging.realPath,
      };
    }

    const published = await publishStage({
      parent: options.parent,
      staging,
      childPath: options.childPath,
      platform,
      enforcePrivateMode,
      fsHooks,
    });
    if (!published.ok) {
      if (published.retainedPath) {
        return {
          kind: 'failed',
          code: published.code,
          ...(published.staging ? { staging: published.staging } : {}),
          retainedPath: published.retainedPath,
          childPath: published.childPath,
        };
      }
      const stageStillExists = await pathExists(
        staging.realPath,
        fsHooks.lstat,
      );
      return {
        kind: 'failed',
        code: published.code,
        ...(stageStillExists
          ? { staging, retainedPath: staging.realPath }
          : {}),
        childPath: published.childPath,
      };
    }

    return {
      kind: 'succeeded',
      checkout: published.checkout,
      empty,
    };
  } catch {
    if (cloneCompleted) {
      const stageStillExists = await pathExists(
        staging.realPath,
        fsHooks.lstat,
      );
      return {
        kind: 'failed',
        code: 'clone-failed',
        ...(stageStillExists
          ? { staging, retainedPath: staging.realPath }
          : {}),
      };
    }
    return await cleanupIncompleteAndReturn({
      kind: 'failed',
      code: 'clone-failed',
    });
  } finally {
    lease?.release();
    lease = undefined;
  }
}
