import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  parseWorktreeList,
  type GitWorktreeInfo,
} from '@ptah-extension/shared';
import {
  DEFAULT_GIT_TIMEOUT_MS,
  execGit,
  warnThroughGitProcessGate,
  type ExecGitOptions,
} from './exec-git';
import type { GitWriteRunner } from '../services/git/git-write-lock';
import { readProcessScope, readProcessStartTime } from './process-start-time';

export function worktreePathKey(value: string): string {
  const normalized = path.resolve(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function isMissing(error: unknown): boolean {
  return hasErrorCode(error, 'ENOENT');
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}

export async function gitWorktreeCommonDir(
  root: string,
  run: GitWriteRunner,
): Promise<string> {
  const result = await run(['rev-parse', '--git-common-dir'], root, {
    timeoutMs: DEFAULT_GIT_TIMEOUT_MS,
  });
  if (result.exitCode !== 0 || !result.stdout.trim()) {
    throw new Error(
      result.stderr.trim() || 'Cannot resolve the Git common directory',
    );
  }
  return fs.realpath(path.resolve(root, result.stdout.trim()));
}

export async function readManagedWorktrees(
  root: string,
  run: GitWriteRunner,
): Promise<GitWorktreeInfo[]> {
  const result = await run(['worktree', 'list', '--porcelain', '-z'], root, {
    timeoutMs: DEFAULT_GIT_TIMEOUT_MS,
  });
  if (result.exitCode !== 0) {
    if (/unknown (?:switch|option)\s+['`"]-?z['`"]/i.test(result.stderr)) {
      throw new Error(
        'Git 2.36 or later is required to manage worktrees (worktree list --porcelain -z).',
      );
    }
    throw new Error(
      result.stderr.trim() || 'Cannot verify worktree registrations',
    );
  }
  const entries = parseWorktreeList(result.stdout);
  if (!entries.length)
    throw new Error('Git reported no worktree registrations');
  return entries;
}

function ownerIsDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return hasErrorCode(error, 'ESRCH');
  }
}

const ticketPattern = /^(choosing|\d+)-(\d+)-(\d+)-((?:([a-f0-9]{64})-)?[a-f0-9-]+)$/;
const processIdentityPrefix = '000';
/**
 * Age after which a lease from an unidentifiable host counts as abandoned.
 * Twice the 30-minute worktree git timeout, so a live mutation keeps its lease.
 */
const staleUnknownHostLeaseMs = 60 * 60_000;

function startTimeKey(startTime: string): string {
  const hash = createHash('sha256').update(startTime).digest('hex');
  return processIdentityPrefix + BigInt(`0x${hash}`).toString(10);
}

async function processScopeKey(): Promise<string | undefined> {
  const scope = await readProcessScope();
  return scope && createHash('sha256').update(scope).digest('hex');
}

async function queueEntries(
  queue: string,
  localIdentity: string,
  localScope: string | undefined,
) {
  const entries = await fs.readdir(queue);
  const live = [];
  for (const name of entries) {
    const match = ticketPattern.exec(name);
    if (!match) continue;
    const pid = Number(match[2]);
    // Legacy tickets and tickets from other PID namespaces stay in the queue.
    const local = localScope !== undefined && match[5] === localScope &&
      Number.isSafeInteger(pid) && pid > 0;
    const dead = local && ownerIsDead(pid);
    const startTime = local && !dead && match[3].startsWith(processIdentityPrefix)
      ? pid === process.pid ? localIdentity : await readProcessStartTime(pid)
      : undefined;
    const reused = startTime && startTimeKey(startTime) !== match[3];
    // A ticket whose host cannot be identified (no local scope, or a legacy
    // ticket without one) has no liveness evidence; reclaim it once stale.
    // A ticket from a known foreign host is never reclaimed here.
    const own = pid === process.pid && match[3] === startTimeKey(localIdentity);
    const unknownHost = (localScope === undefined || match[5] === undefined) && !own;
    let stale = false;
    if (!dead && !reused && unknownHost) {
      const age = await fs.stat(path.join(queue, name)).then(
        ({ mtimeMs }) => Date.now() - mtimeMs,
        (error: unknown) => {
          if (isMissing(error)) return undefined;
          throw error;
        },
      );
      if (age === undefined) continue; // released while this pass read the queue
      stale = age > staleUnknownHostLeaseMs;
      if (stale) {
        warnThroughGitProcessGate(
          `[worktree-lease] clearing lease ${path.join(queue, name)} from an ` +
            `unidentified host; age ${Math.round(age / 60_000)} min`,
        );
      }
    }
    if (dead || reused || stale) {
      await fs.unlink(path.join(queue, name)).catch((error: unknown) => {
        if (!isMissing(error)) throw error;
      });
    } else {
      live.push({
        name,
        ticket: match[1] === 'choosing' ? null : Number(match[1]),
        id: match[4],
      });
    }
  }
  return live;
}

/** Serialize managed mutations across hosts sharing a Git common directory. */
export async function withWorktreeMutationLease<T>(
  root: string,
  operation: (commonDir: string) => Promise<T>,
  run: GitWriteRunner = execGit,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const commonDir = await gitWorktreeCommonDir(root, run);
  const queue = path.join(commonDir, 'ptah-worktree.lock');
  await fs.mkdir(queue, { recursive: true });
  if (!(await fs.lstat(queue)).isDirectory()) {
    throw new Error(`Expected a directory for the worktree lease: ${queue}`);
  }
  const [startTime, localScope] = await Promise.all([
    readProcessStartTime(process.pid),
    processScopeKey(),
  ]);
  if (!startTime) throw new Error('Cannot establish worktree lease owner identity');
  const attempt = randomUUID();
  const id = localScope ? `${localScope}-${attempt}` : attempt;
  const identity = `${process.pid}-${startTimeKey(startTime)}-${id}`;
  let entry = path.join(queue, `choosing-${identity}`);
  await fs.writeFile(entry, '', { flag: 'wx' });
  try {
    const entries = await queueEntries(queue, startTime, localScope);
    // Publish intent before choosing a number. Other holders wait for that
    // choice, and a later arrival sees all already-published ticket numbers.
    const number =
      entries.reduce(
        (highest, { ticket }) => Math.max(highest, ticket ?? 0),
        0,
      ) + 1;
    const published = path.join(queue, `${number}-${identity}`);
    await fs.rename(entry, published);
    entry = published;
    while (true) {
      const waiting = await queueEntries(queue, startTime, localScope);
      signal?.throwIfAborted();
      if (
        !waiting.some(
          ({ ticket, id: other }) =>
            other !== id &&
            (ticket === null ||
              ticket < number ||
              (ticket === number && other < id)),
        )
      ) {
        return await operation(commonDir);
      }
      await delay(50, undefined, { signal });
    }
  } finally {
    await fs.unlink(entry);
  }
}

export interface ManagedCheckout {
  readonly root: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseSha: string;
  readonly childStartId?: string;
}

interface CheckoutJournal extends ManagedCheckout {
  readonly attempt?: string;
  readonly phase?: 'prepared' | 'spawning' | 'closed';
  readonly process?: { readonly pid: number; readonly startTime: string; readonly scope?: string };
}

function pendingCheckoutPath(commonDir: string, worktreePath: string): string {
  const key = createHash('sha256')
    .update(worktreePathKey(worktreePath))
    .digest('hex');
  return path.join(commonDir, 'ptah-worktree.lock', `checkout-${key}.json`);
}

export async function readPendingWorktreeCheckout(
  commonDir: string,
  worktreePath: string,
): Promise<CheckoutJournal | undefined> {
  try {
    const record: unknown = JSON.parse(
      await fs.readFile(pendingCheckoutPath(commonDir, worktreePath), 'utf8'),
    );
    if (
      typeof record === 'object' &&
      record !== null &&
      'root' in record &&
      typeof record.root === 'string' &&
      'worktreePath' in record &&
      typeof record.worktreePath === 'string' &&
      'branch' in record &&
      typeof record.branch === 'string' &&
      'baseSha' in record &&
      typeof record.baseSha === 'string' &&
      worktreePathKey(record.worktreePath) === worktreePathKey(worktreePath)
    ) {
      return {
        root: record.root,
        worktreePath: record.worktreePath,
        branch: record.branch,
        baseSha: record.baseSha,
        ...('childStartId' in record && typeof record.childStartId === 'string'
          ? { childStartId: record.childStartId } : {}),
        attempt: 'attempt' in record && typeof record.attempt === 'string' ? record.attempt : undefined,
        phase: 'phase' in record &&
          (record.phase === 'prepared' || record.phase === 'spawning' || record.phase === 'closed')
          ? record.phase : undefined,
        process: 'process' in record && record.process &&
          typeof record.process === 'object' &&
          'pid' in record.process && typeof record.process.pid === 'number' &&
          'startTime' in record.process && typeof record.process.startTime === 'string'
          ? {
              pid: record.process.pid,
              startTime: record.process.startTime,
              ...('scope' in record.process && typeof record.process.scope === 'string'
                ? { scope: record.process.scope } : {}),
            }
          : undefined,
      };
    }
    throw new Error(`Invalid pending checkout record for ${worktreePath}`);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** Persist intent before Git runs so timeouts and host restarts preserve ownership. */
export async function recordPendingWorktreeCheckout(
  commonDir: string,
  checkout: ManagedCheckout,
  run: GitWriteRunner = execGit,
): Promise<Pick<ExecGitOptions, 'beforeSpawn' | 'onSpawn' | 'onClose'>> {
  const directory = path.join(commonDir, 'ptah-worktree.lock');
  const destination = pendingCheckoutPath(commonDir, checkout.worktreePath);
  for (const name of await fs.readdir(directory)) {
    if (
      !/^checkout-[a-f0-9]{64}\.json$/.test(name) ||
      name === path.basename(destination)
    )
      continue;
    const candidate: unknown = JSON.parse(
      await fs.readFile(path.join(directory, name), 'utf8'),
    );
    if (
      typeof candidate !== 'object' ||
      candidate === null ||
      !('worktreePath' in candidate) ||
      typeof candidate.worktreePath !== 'string'
    ) {
      throw new Error(`Invalid checkout record: ${name}`);
    }
    const prior = await readPendingWorktreeCheckout(
      commonDir,
      candidate.worktreePath,
    );
    const outcome = prior && await reconcilePendingWorktreeCheckout(
      commonDir, checkout.root, candidate.worktreePath, run,
    );
    if (!outcome || (
      (outcome.kind === 'liveness-unknown' || outcome.kind === 'incomplete') &&
      prior?.branch === checkout.branch
    )) {
      throw new Error(
        `Another checkout requires reconciliation: ${candidate.worktreePath}`,
      );
    }
  }
  const scope = await processScopeKey();
  const attempt = randomUUID();
  const initial: CheckoutJournal = { ...checkout, attempt, phase: 'prepared' };
  const staging = `${destination}.${attempt}.prepared`;
  const file = await fs.open(staging, 'wx');
  try {
    try {
      await file.writeFile(JSON.stringify(initial));
    } finally {
      await file.close();
    }
    // Publish the complete file in one step and preserve any existing attempt.
    await fs.link(staging, destination).catch(async (error: unknown) => {
      if (hasErrorCode(error, 'EEXIST')) throw error;
      // No hard links here (FAT/exFAT, some network shares): an exclusive
      // create still preserves an existing attempt, at the cost of atomicity.
      await fs.writeFile(destination, JSON.stringify(initial), { flag: 'wx' });
    });
  } finally {
    await fs.unlink(staging);
  }
  let journal = initial;
  const update = (fields: Partial<CheckoutJournal>): void => {
    const current: unknown = JSON.parse(readFileSync(destination, 'utf8'));
    if (!current || typeof current !== 'object' ||
      !('attempt' in current) || current.attempt !== attempt) return;
    const next = { ...journal, ...fields };
    const temporary = `${destination}.${attempt}.tmp`;
    writeFileSync(temporary, JSON.stringify(next), { flag: 'wx' });
    try {
      renameSync(temporary, destination);
      journal = next;
    } catch (error) {
      unlinkSync(temporary);
      throw error;
    }
  };
  const observe = (fields: Partial<CheckoutJournal>): void => {
    try {
      update(fields);
    } catch {
      // An interrupted observation leaves the persisted spawn fence in place.
    }
  };
  return {
    beforeSpawn: () => update({ phase: 'spawning' }),
    onSpawn: async (pid) => {
      const startTime = await readProcessStartTime(pid);
      if (startTime) observe({ process: { pid, startTime, scope } });
    },
    onClose: () => observe({ phase: 'closed' }),
  };
}

export type ManagedCheckoutReconciliation =
  | { readonly kind: 'absent' }
  | { readonly kind: 'complete' | 'incomplete' | 'liveness-unknown'; readonly checkout: ManagedCheckout };

/** Inspect an intent while holding the repository mutation lease. */
export async function reconcilePendingWorktreeCheckout(
  commonDir: string,
  root: string,
  worktreePath: string,
  run: GitWriteRunner,
  childStartId?: string,
): Promise<ManagedCheckoutReconciliation> {
  const journal = await readPendingWorktreeCheckout(commonDir, worktreePath);
  if (!journal) return { kind: 'absent' };
  const checkout = { ...journal, root };
  if (journal.phase === 'prepared') {
    await clearPendingWorktreeCheckout(commonDir, worktreePath);
    return { kind: 'absent' };
  }
  if (journal.childStartId !== undefined && journal.childStartId !== childStartId) {
    return { kind: 'liveness-unknown', checkout };
  }
  if (journal.phase === 'spawning') {
    const owner = journal.process;
    if (!owner?.scope || await processScopeKey() !== owner.scope)
      return { kind: 'liveness-unknown', checkout };
    if (!ownerIsDead(owner.pid)) {
      const startTime = await readProcessStartTime(owner.pid);
      if (!startTime || startTime === owner.startTime)
        return { kind: 'liveness-unknown', checkout };
    }
    // A missing parent alone does not prove Git's checkout writers exited.
    // Completion additionally requires that Git released its initialization
    // lock and produced a verified index and working tree.
  }
  // degradation-audit: optional-capability — a failed completeness check
  // counts as not complete, so the checkout stays incomplete or unknown.
  if (await isManagedCheckoutComplete(checkout, run).catch(() => false)) {
    return { kind: 'complete', checkout };
  }
  return {
    kind: journal.phase === 'closed' ? 'incomplete' : 'liveness-unknown',
    checkout,
  };
}

export async function clearPendingWorktreeCheckout(
  commonDir: string,
  worktreePath: string,
): Promise<void> {
  await fs.unlink(pendingCheckoutPath(commonDir, worktreePath));
}

/** A locked or unprobeable checkout remains unresolved even when its HEAD matches. */
export async function isManagedCheckoutComplete(
  checkout: ManagedCheckout,
  run: GitWriteRunner,
): Promise<boolean> {
  const { root, worktreePath, branch, baseSha } = checkout;
  const entries = await readManagedWorktrees(root, run);
  const entry = entries
    .slice(1)
    .find(
      ({ path: registered }) =>
        worktreePathKey(registered) === worktreePathKey(worktreePath),
    );
  if (
    !entry ||
    entry.locked ||
    entry.branch !== branch ||
    entry.head !== baseSha.slice(0, 8)
  )
    return false;
  if (
    worktreePathKey(await fs.realpath(worktreePath)) !==
    worktreePathKey(worktreePath)
  )
    return false;
  const [expectedCommon, actualCommon] = await Promise.all([
    gitWorktreeCommonDir(root, run),
    gitWorktreeCommonDir(worktreePath, run),
  ]);
  if (worktreePathKey(expectedCommon) !== worktreePathKey(actualCommon))
    return false;
  const options = { timeoutMs: DEFAULT_GIT_TIMEOUT_MS };
  const ref = await run(
    ['symbolic-ref', '--quiet', 'HEAD'],
    worktreePath,
    options,
  );
  if (ref.exitCode !== 0 || ref.stdout.trim() !== `refs/heads/${branch}`)
    return false;
  const head = await run(
    ['rev-parse', '--verify', 'HEAD'],
    worktreePath,
    options,
  );
  if (head.exitCode !== 0 || head.stdout.trim() !== baseSha) return false;
  const admin = await run(
    ['rev-parse', '--absolute-git-dir'],
    worktreePath,
    options,
  );
  if (admin.exitCode !== 0 || !admin.stdout.trim()) return false;
  const indexPath = path.join(await fs.realpath(admin.stdout.trim()), 'index');
  const relative = path.relative(
    path.join(expectedCommon, 'worktrees'),
    indexPath,
  );
  if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    return false;
  if (!(await fs.lstat(indexPath)).isFile()) return false;
  const lockedIndex = await fs
    .lstat(`${indexPath}.lock`)
    .catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
  if (lockedIndex) return false;
  const index = await run(
    ['--no-optional-locks', 'diff', '--cached', '--quiet', baseSha, '--'],
    worktreePath,
    options,
  );
  if (index.exitCode !== 0) return false;
  const files = await run(
    [
      '--no-optional-locks',
      'diff-files',
      '--quiet',
      '--ignore-submodules',
      '--',
    ],
    worktreePath,
    options,
  );
  return files.exitCode === 0;
}
