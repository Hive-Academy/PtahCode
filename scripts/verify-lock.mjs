// Machine-wide FIFO counting lock for heavy and light checks (scripts/verify.mjs,
// .husky/pre-push).
//
// Several agent sessions and worktrees share one developer machine, and too
// many concurrent Nx/Jest runs exhaust its RAM. This lock replaces the old
// "is the slot free?" messages between sessions.
//
// Layout under <lockDir> (default: see below; PTAH_VERIFY_LOCK_DIR overrides
// it):
//   holder.json        slot 0. The path is the one the single-holder lock used,
//                      so a client that runs an older copy of this script still
//                      sees (and competes for) slot 0 only.
//   holder-<n>.json    slot n (1 .. slots-1).
//                      Slot files are created with link(), which is atomic and
//                      fails with EEXIST, so a reader never sees a half-written
//                      holder and two processes never own the same slot.
//   queue/<seq>.json   one ticket per waiter. Tickets sort by creation time.
//   queue/<seq>.json.passed
//                      marks that a later waiter went past that ticket.
//   light/             independent two-slot pool, with the same layout.
//   On POSIX the default folder is 0700 and the files are 0600: entries hold
//   task text and worktree paths.
//
// The default folder ignores TMPDIR: os.tmpdir() follows it, so a check run
// with a private TMPDIR used its own lock folder, which no other check saw, and
// more than the slot limit ran at once. The defaults:
//   macOS    <DARWIN_USER_TEMP_DIR>/ptah-verify-lock, the per-user temp folder
//            from getconf (os.tmpdir() if getconf gives nothing).
//   Windows  <os.tmpdir()>/ptah-verify-lock.
//   others   /tmp/ptah-verify-lock. All users share /tmp, so when that path is
//            a symlink, another user's or not writable, this user gets
//            /tmp/ptah-verify-lock-<uid> and a notice on stderr.
// A folder that cannot be used (also an explicit one) is an error, not a wait.
// Rollout: older copies used os.tmpdir(). On Linux that is /tmp, so they share
// the folder unless they had TMPDIR set; on macOS it is the same per-user
// folder as before.
//
// Admission (FIFO): a waiter has a limit, its own PTAH_VERIFY_SLOTS. It can
// take a slot only while fewer slots are held than that limit AND a slot below
// the limit is free. It takes it only when no ticket ahead of it can take a
// slot by the same rule, so a waiter that cannot start (e.g. a limit of 1 while
// one check runs) does not block those behind it. Tickets of the older
// single-holder client (no `format` field) can only take slot 0, and only from
// the head of the queue, so a newer waiter goes past an old ticket that cannot
// move.
//
// Drain (no starvation): later waiters with a higher limit could pass such a
// waiter for ever. A waiter that takes a slot writes a `.passed` marker next to
// the ticket of each older waiter with a lower limit. It never rewrites a ticket,
// so a ticket its owner removed stays removed; a marker without a ticket is
// deleted on the next queue read. Such a passed waiter, once it is
// queued for PTAH_VERIFY_MAX_WAIT_SEC (default 600) and its limit still stops
// it, drains the lock: the tickets behind it take no new slot until it starts.
// So waiters with the same limit never drain for each other, however long the
// queue is, and a waiter that nobody passed, or that only the memory or settle
// rule below holds, does not drain either. Neither do dead or silent tickets
// (removed from the queue), unreadable ones, or old-client ones. The waiter
// that asks applies its own PTAH_VERIFY_MAX_WAIT_SEC.
// During rollout, older multi-slot copies of this script neither write
// markers nor drain, so a pass by such a copy does not count.
//
// Memory gate: the default floor is 12 GiB, plus a reserve for each holder
// younger than 30 seconds (4 GiB heavy, 2 GiB light). Vacant slots in the
// opposite pool also reserve memory: their holders can start between our
// snapshot and publication. This deliberately includes slots with no ticket
// yet. Explicit PTAH_VERIFY_SETTLE_SEC applies only to heavy holders/admissions;
// the default is zero. When both pools are empty, the oldest eligible ticket
// starts even without free memory. Under pressure, the oldest overdue ticket
// across both pools that its own pool can start (so only memory holds it) stops
// newer opposite-pool starts until it can progress.
// Old clients ignore these gates, but retain their existing paths and format.
//
// Limit of the mixed-version period: an old client checks a nested call's
// token (PTAH_VERIFY_LOCK_TOKEN) against slot 0 only. If a new holder in slot 1
// runs the OLD verify.mjs of another worktree, that child queues for slot 0 as
// a separate run. The usual nesting (pre-push hook, `npm run verify` inside
// `--exec`) calls the script of the same worktree, so it does not occur there.
//
// A holder is stale when its PID is dead or it is older than the maximum age.
// Only one waiter may remove a stale holder, so two waiters never race to
// replace it: the queue head for slot 0 (old clients do the same), and the
// first new-format ticket for the other slots. A release or a takeover removes
// a slot file only while it still holds the entry it is meant for: it renames
// the file aside, checks it, and puts another holder's file back without
// replacing a newer one. If a newer one claimed the slot meanwhile, the moved
// holder goes to the next free slot file, so it stays counted; it releases by
// token, wherever its entry is. Waiters refresh their ticket
// every poll. A ticket whose PID is dead, or that has not been refreshed for
// TICKET_TTL_MS, is removed.

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const POLL_MS = 1000;
const TICKET_TTL_MS = 5 * 60_000;
const UNREADABLE_GRACE_MS = 30_000;
const DEFAULT_MAX_AGE_MIN = 120;
const DEFAULT_SLOTS = 3;
const LIGHT_SLOTS = 2;
const DEFAULT_MIN_FREE_GB = 12;
const DEFAULT_SETTLE_SEC = 0;
const RESERVE_MS = 30_000;
const DEFAULT_MAX_WAIT_SEC = 600;
const GB = 1024 ** 3;
// Marks tickets and holders of this (multi-slot) version. See the header.
const FORMAT = 2;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const SLOT_FILE = /^holder(?:-(\d+))?\.json$/;
const PASSED = '.passed';

export const TOKEN_ENV = 'PTAH_VERIFY_LOCK_TOKEN';

const darwinTempDir = () =>
  execFileSync('getconf', ['DARWIN_USER_TEMP_DIR'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 2000,
  });

/** The lock folder before any check of it. See the header. */
export function defaultLockDir({
  platform = process.platform,
  env = process.env,
  getconf = darwinTempDir,
  tmpdir = os.tmpdir(),
  notice = (message) => console.error(message),
} = {}) {
  if (env.PTAH_VERIFY_LOCK_DIR) return env.PTAH_VERIFY_LOCK_DIR;
  if (platform === 'win32') return path.join(tmpdir, 'ptah-verify-lock');
  if (platform !== 'darwin') return '/tmp/ptah-verify-lock';
  let userTemp = '';
  try {
    userTemp = getconf().trim();
  } catch {
    // Falls back to tmpdir.
  }
  if (!userTemp)
    notice(
      `[verify-lock] getconf gave no user temp folder; using os.tmpdir() (${tmpdir})`,
    );
  return path.posix.join(userTemp || tmpdir, 'ptah-verify-lock');
}

/**
 * Why `dir` cannot be the lock folder, or null. A missing folder is fine: it is
 * created later. With `uid`, the folder must belong to that user.
 */
function dirProblem(dir, { stat, access, uid }) {
  let info;
  try {
    info = stat(dir);
  } catch (error) {
    return error.code === 'ENOENT'
      ? null
      : `cannot be examined (${error.code})`;
  }
  if (!info.isDirectory()) return 'is not a real directory';
  if (uid !== undefined && info.uid !== uid) return 'belongs to another user';
  try {
    access(dir, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
  } catch {
    return 'is not writable for us';
  }
  return null;
}

/**
 * The lock folder to use. Throws when it cannot be used, so that no caller
 * waits for a folder that never works. With `create`, a default folder in the
 * shared /tmp is made now and checked again, since another user can make it
 * between the first check and the mkdir.
 */
export function resolveLockDir({
  platform = process.platform,
  env = process.env,
  getconf,
  tmpdir,
  uid = process.getuid?.(),
  lstat = fs.lstatSync,
  stat = fs.statSync,
  access = fs.accessSync,
  mkdir = fs.mkdirSync,
  create = false,
  notice = (message) => console.error(message),
} = {}) {
  const dir = defaultLockDir({ platform, env, getconf, tmpdir, notice });
  const fail = (folder, problem) => {
    throw new Error(
      `the verify lock folder ${folder} ${problem}. Remove it, or set PTAH_VERIFY_LOCK_DIR to a folder you can write.`,
    );
  };
  // Only the default in the shared /tmp is checked for its owner and for a
  // symlink (lstat), and has a second choice.
  const shared =
    !env.PTAH_VERIFY_LOCK_DIR && platform !== 'win32' && platform !== 'darwin';
  if (!shared) {
    const problem = dirProblem(dir, { stat, access });
    return problem ? fail(dir, problem) : dir;
  }
  const checks = { stat: lstat, access, uid };
  const claim = (folder, options) => {
    const before = dirProblem(folder, checks);
    if (before || !create) return before;
    try {
      mkdir(folder, options);
    } catch (error) {
      if (error.code !== 'EEXIST') return `cannot be created (${error.code})`;
    }
    return dirProblem(folder, checks);
  };
  // Owner-only: older copies of the same user still use it.
  const problem = claim(dir, { mode: 0o700 });
  if (!problem) return dir;
  const own = `${dir}-${uid}`;
  const ownProblem = claim(own, { mode: 0o700 });
  if (ownProblem) fail(own, ownProblem);
  notice(`[verify-lock] ${dir} ${problem}; using ${own}`);
  return own;
}

// Resolved once, so a process never changes folders and the notice prints once.
let resolvedDefault;

export function lockPaths({ create = false, light = false } = {}) {
  let dir;
  if (process.env.PTAH_VERIFY_LOCK_DIR) dir = resolveLockDir();
  else {
    if (create || !resolvedDefault)
      resolvedDefault = resolveLockDir({ create });
    dir = resolvedDefault;
  }
  if (light) dir = path.join(dir, 'light');
  return {
    dir,
    holder: path.join(dir, 'holder.json'),
    queue: path.join(dir, 'queue'),
  };
}

/**
 * Creates the lock folders for the owner only. With `tighten` (the default
 * folder, never one the user chose) an existing own folder loses its access for
 * others too. Windows has no such modes.
 */
export function prepareLockDir(
  { dir, queue },
  { tighten = !process.env.PTAH_VERIFY_LOCK_DIR } = {},
) {
  fs.mkdirSync(queue, { recursive: true, mode: DIR_MODE });
  if (!tighten) return;
  const info = fs.lstatSync(dir);
  if (info.isDirectory() && info.uid === process.getuid?.())
    fs.chmodSync(dir, DIR_MODE);
}

export function slotFile(slot, light = false) {
  const { dir, holder } = lockPaths({ light });
  return slot === 0 ? holder : path.join(dir, `holder-${slot}.json`);
}

/** A non-negative number from the environment, or null when unset/invalid. */
function envNumber(name) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Heavy slots: PTAH_VERIFY_SLOTS, an integer >= 1, default and hard cap 3. */
export function slotCount() {
  const value = envNumber('PTAH_VERIFY_SLOTS');
  return Number.isInteger(value) && value >= 1
    ? Math.min(value, DEFAULT_SLOTS)
    : DEFAULT_SLOTS;
}

/** Free memory a waiter needs for a slot while another slot is held. */
export function minFreeBytes() {
  return (envNumber('PTAH_VERIFY_MIN_FREE_GB') ?? DEFAULT_MIN_FREE_GB) * GB;
}

/** Free memory in bytes. PTAH_VERIFY_FAKE_FREE_GB overrides it for tests. */
export function freeMemory() {
  const fake = envNumber('PTAH_VERIFY_FAKE_FREE_GB');
  return fake === null ? os.freemem() : fake * GB;
}

/** PTAH_VERIFY_SETTLE_SEC: how long the newest run runs before a second run. */
function settleMs() {
  return (envNumber('PTAH_VERIFY_SETTLE_SEC') ?? DEFAULT_SETTLE_SEC) * 1000;
}

/** PTAH_VERIFY_MAX_WAIT_SEC: how long a passed waiter waits before a drain. */
function maxWaitMs() {
  return (envNumber('PTAH_VERIFY_MAX_WAIT_SEC') ?? DEFAULT_MAX_WAIT_SEC) * 1000;
}

export const formatGb = (bytes) => `${(bytes / GB).toFixed(1)} GB`;

function maxAgeMs() {
  const minutes = Number(process.env.PTAH_VERIFY_LOCK_MAX_AGE_MIN);
  return (
    (Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_MAX_AGE_MIN) *
    60_000
  );
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return error.code === 'EPERM';
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // Missing (released meanwhile) or unreadable: the caller treats it as absent.
    return null;
  }
}

/**
 * Reads a lock file and says why it failed. 'missing' means released;
 * 'read' (EBUSY/EPERM from AV or a sharing violation) is inconclusive;
 * 'corrupt' means the file exists and its content is not a lock entry.
 */
function inspect(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'missing' : 'read' };
  }
  try {
    const value = JSON.parse(text);
    if (value && typeof value.pid === 'number') return { status: 'ok', value };
  } catch {
    // Falls through to 'corrupt'.
  }
  return { status: 'corrupt' };
}

function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Publishes a complete file in one step, so readers never see it half written.
function writeAtomic(target, data) {
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data, { mode: FILE_MODE });
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, target);
      return true;
    } catch (error) {
      if (attempt >= 4) {
        unlinkQuiet(tmp);
        return false;
      }
      // A reader can hold the target open for a moment on Windows. Retry.
      pause(50);
    }
  }
}

function unlinkQuiet(file) {
  try {
    fs.unlinkSync(file);
  } catch {
    // Already gone: another process cleaned it up first.
  }
}

export function describe(entry) {
  if (!entry) return 'nobody';
  if (entry.unreadable) return `an unreadable lock file (${entry.reason})`;
  const started = new Date(entry.startedAt);
  const since = Number.isNaN(started.getTime())
    ? 'an unknown time'
    : started.toISOString();
  return `pid ${entry.pid} [${entry.task}] in ${entry.worktree} since ${since}`;
}

/**
 * Why the holder is stale, or null while it is valid.
 *
 * The holder is alive while its own PID or the PID of the command it runs
 * (`childPid`) is alive. On POSIX a hard kill (SIGKILL) of verify.mjs leaves
 * the command running, and the lock must stay until it ends too. On Windows
 * Node's kill-on-close job object ends the command with verify.mjs.
 */
export function staleReason(holder, now = Date.now()) {
  if (holder.unreadable) {
    // A read error (AV, sharing violation) says nothing about the holder, so
    // it never makes the lock stale. Corrupt content does: a live holder's
    // file always parses, because link() and rename() publish complete files.
    // The grace period covers the brief empty file of the 'wx' fallback.
    if (holder.reason !== 'corrupt') return null;
    const age = now - holder.mtimeMs;
    return age > UNREADABLE_GRACE_MS
      ? `holder file corrupt for ${Math.round(age / 1000)}s`
      : null;
  }
  const age = now - holder.startedAt;
  if (age > maxAgeMs())
    return `held for ${Math.round(age / 1000)}s, more than the max age`;
  if (isAlive(holder.pid)) return null;
  if (typeof holder.childPid === 'number' && isAlive(holder.childPid))
    return null;
  return `pid ${holder.pid} is not running`;
}

/** The holder of one slot, null when it is free. */
export function readHolder(slot = 0, light = false) {
  const file = slotFile(slot, light);
  for (let attempt = 0; ; attempt++) {
    const result = inspect(file);
    if (result.status === 'ok') return result.value;
    if (result.status === 'missing') return null;
    if (attempt === 2) {
      return {
        unreadable: true,
        reason: result.status,
        mtimeMs: mtimeOf(file) ?? Date.now(),
      };
    }
    pause(50);
  }
}

/**
 * Every held slot as `{ slot, holder }`, sorted by slot. Slots above this
 * client's slotCount() are included: a client with a larger
 * PTAH_VERIFY_SLOTS can hold them, and they still use memory.
 * Returns null when the lock directory exists but cannot be listed: an empty
 * list would wrongly admit a waiter past the memory gate.
 */
export function readHolders(light = false) {
  // Outside the try: an unusable folder must fail, not read as "wait".
  const { dir } = lockPaths({ light });
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    return error.code === 'ENOENT' ? [] : null;
  }
  const slots = names
    .map((name) => SLOT_FILE.exec(name))
    .filter(Boolean)
    .map((match) => Number(match[1] ?? 0))
    .sort((a, b) => a - b);
  const held = [];
  for (const slot of slots) {
    const holder = readHolder(slot, light);
    if (holder) held.push({ slot, holder });
  }
  return held;
}

/**
 * The slot file that holds `token`: `file`, or the one removeSlot() moved the
 * entry to. `file` when no slot file has it.
 */
function holderFile(file, token) {
  const holds = (candidate) => readJson(candidate)?.token === token;
  if (holds(file)) return file;
  const dir = path.dirname(file);
  try {
    const slots = fs.readdirSync(dir).filter((name) => SLOT_FILE.test(name));
    return slots.map((name) => path.join(dir, name)).find(holds) ?? file;
  } catch {
    return file;
  }
}

/** Records the PID of the command the holder runs. See staleReason(). */
export function recordChild(entry, childPid, slot = 0, light = false) {
  const file = holderFile(slotFile(slot, light), entry.token);
  const current = readJson(file);
  if (!current || current.token !== entry.token) return;
  writeAtomic(file, JSON.stringify({ ...current, childPid }, null, 2));
}

/**
 * Live tickets in FIFO order. Removes tickets of dead or silent waiters.
 * A ticket that cannot be read right now keeps its place in the queue.
 */
export function readQueue(now = Date.now(), light = false) {
  const { queue } = lockPaths({ light });
  let all;
  try {
    all = new Set(fs.readdirSync(queue));
  } catch {
    return [];
  }
  for (const name of all) {
    if (name.endsWith(PASSED) && !all.has(name.slice(0, -PASSED.length)))
      unlinkQuiet(path.join(queue, name));
  }
  const names = [...all].filter((n) => n.endsWith('.json')).sort();
  const live = [];
  for (const name of names) {
    const file = path.join(queue, name);
    const result = inspect(file);
    const mtime = mtimeOf(file);
    if (result.status === 'missing' || mtime === null) continue;
    const silent = now - mtime > TICKET_TTL_MS;
    if (result.status === 'ok') {
      if (!isAlive(result.value.pid) || silent) unlinkQuiet(file);
      else live.push({ name, ...result.value, passed: all.has(name + PASSED) });
      continue;
    }
    // Tickets are published with rename(), so 'corrupt' is real damage. Drop
    // it only once it is old. Until then, and for read errors, keep the slot.
    if (result.status === 'corrupt' && now - mtime > UNREADABLE_GRACE_MS) {
      unlinkQuiet(file);
      continue;
    }
    live.push({ name, unreadable: true, reason: result.status });
  }
  return live;
}

function writeExclusive(target, data) {
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data, { mode: FILE_MODE });
  try {
    fs.linkSync(tmp, target);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    // No hard links on this file system. An exclusive create is still atomic
    // for the "who wins" part. readHolder() retries a briefly empty file.
    try {
      fs.writeFileSync(target, data, { flag: 'wx', mode: FILE_MODE });
      return true;
    } catch (fallbackError) {
      if (fallbackError.code === 'EEXIST') return false;
      throw fallbackError;
    }
  } finally {
    unlinkQuiet(tmp);
  }
}

/**
 * Puts a holder that was moved aside by mistake back. rename() would replace a
 * holder that claimed the free path meanwhile, so this only creates: in `file`,
 * else in the first free slot file, where it still counts as a held run.
 */
function putBack(file, data) {
  if (writeExclusive(file, data)) return;
  let slot = 0;
  // Stay in the original pool, including when a race displaced a light holder.
  const candidate = () =>
    path.join(
      path.dirname(file),
      slot === 0 ? 'holder.json' : `holder-${slot}.json`,
    );
  while (!writeExclusive(candidate(), data)) slot++;
}

/**
 * Removes a slot file only while `isTarget` accepts its content (null when it
 * does not parse). The file is checked, renamed aside and checked again, so a
 * holder that replaced it between the two steps is put back, not deleted.
 */
function removeSlot(file, isTarget) {
  if (!isTarget(readJson(file))) return;
  const moved = `${file}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    fs.renameSync(file, moved);
  } catch {
    return;
  }
  if (!isTarget(readJson(moved))) {
    try {
      putBack(file, fs.readFileSync(moved, 'utf8'));
    } catch {
      // Keep the file aside rather than lose the only copy of the entry.
      return;
    }
  }
  unlinkQuiet(moved);
}

/**
 * Removes a slot file only if it still is the stale entry we inspected.
 * `expected === null` means we judged a corrupt file: if it parses now, a
 * holder replaced it meanwhile.
 */
export function breakStale(slot, expected, light = false) {
  removeSlot(slotFile(slot, light), (current) =>
    expected
      ? !current || current.token === expected.token
      : !(current && typeof current.pid === 'number'),
  );
}

// Tickets written by the single-holder client have no `format`. An unreadable
// ticket is treated as new: it may take any slot, so it keeps its place.
const isOldTicket = (ticket) => !ticket.unreadable && ticket.format !== FORMAT;

/**
 * Whether `ticket` at queue index `index` can take one of the `free` slots
 * now, while `held` slots are held. An old client takes only slot 0, and only
 * from the head of the queue. A new client starts only while fewer slots are
 * held than its own PTAH_VERIFY_SLOTS (`slots`) and a slot below it is free:
 * the same rule as its own admission().
 */
function canTakeNow(ticket, index, free, held) {
  if (isOldTicket(ticket)) return index === 0 && free.includes(0);
  const limit = typeof ticket.slots === 'number' ? ticket.slots : Infinity;
  return held < limit && free.some((slot) => slot < limit);
}

/**
 * The oldest of `tickets` (FIFO order) that a waiter with the limit `slots`
 * must drain the lock for, or undefined. See "Drain" in the header. An
 * unreadable or old-client ticket has no `slots`, so it never matches.
 */
export function drainingTicket({
  tickets,
  holders,
  slots = slotCount(),
  maxWait = maxWaitMs(),
  now = Date.now(),
}) {
  return tickets.find(
    (t) =>
      !isOldTicket(t) &&
      Boolean(t.passed) &&
      t.slots < slots &&
      holders.length >= t.slots &&
      now - t.startedAt >= maxWait,
  );
}

/**
 * Marks each older ticket with a lower limit than `slots` as passed, after the
 * ticket `ticketName` took a slot. Best effort. A marker for a ticket that is
 * gone meanwhile is deleted by the next readQueue().
 */
export function markPassed({ queue, ticketName, slots, light = false }) {
  const position = queue.findIndex((t) => t.name === ticketName);
  for (const ticket of queue.slice(0, Math.max(position, 0))) {
    if (!(ticket.slots < slots) || ticket.passed) continue;
    try {
      const marker = path.join(
        lockPaths({ light }).queue,
        ticket.name + PASSED,
      );
      fs.writeFileSync(marker, '', { mode: FILE_MODE });
    } catch {
      // The next run that passes this ticket marks it.
    }
  }
}

/** Why no slot is free for a waiter with the limit `slots`. */
function slotWait(holders, slots) {
  const busy = holders.map((h) => h.slot).sort((a, b) => a - b);
  // Report the requested pool limit (and displaced slots), not the default.
  // Retain the historical two-slot diagnostic for a one-slot waiter.
  const total = Math.max(2, slots, busy.at(-1) + 1);
  const alone =
    slots === 1 ? '; this check starts only when no other check runs' : '';
  return `waiting for a slot: ${busy.length > 1 ? 'slots' : 'slot'} ${busy.join(', ')} busy, ${holders.length} of ${total} slots held${alone}`;
}

const poolCap = (light) => (light ? LIGHT_SLOTS : DEFAULT_SLOTS);
const startReserve = (light) => (light ? 2 : 4) * GB;

function youngReserve(holders, light, now) {
  return (
    holders.filter(
      ({ holder }) =>
        holder.unreadable ||
        !Number.isFinite(holder.startedAt) ||
        now - holder.startedAt < RESERVE_MS,
    ).length * startReserve(light)
  );
}

// A total order shared by both pools, independent of the asking pool or locale.
// Heavy wins an exact timestamp/name tie. Never compare random holder tokens.
function ticketOrder(a, b) {
  return (
    a.startedAt - b.startedAt ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
    Number(a.light) - Number(b.light)
  );
}

/**
 * Whether only memory (or settle) can hold back the queued `ticket`: its own
 * pool has a slot it may take and no drain stops it. FIFO order is ignored: a
 * ticket behind a memory waiter waits for memory too.
 */
function fitsOwnPool({ ticket, queue, holders, light, maxWait, now }) {
  const cap = poolCap(light);
  if (holders.length >= cap) return false;
  const occupied = new Set(holders.map((h) => h.slot));
  const free = [...Array(cap).keys()].filter((slot) => !occupied.has(slot));
  const index = queue.findIndex((t) => t.name === ticket.name);
  return (
    canTakeNow(ticket, index, free, holders.length) &&
    !drainingTicket({
      tickets: queue.slice(0, index),
      holders,
      slots: Math.min(ticket.slots ?? cap, cap),
      maxWait: ticket.maxWait ?? maxWait,
      now,
    })
  );
}

/**
 * One admission decision for the ticket `ticketName`. Pure apart from its
 * inputs, so tests can drive it. Returns `{ take: slot }` or `{ wait: why }`.
 */
export function admission({
  ticketName,
  queue,
  holders,
  light = false,
  otherHolders = [],
  otherQueue = [],
  slots = light ? LIGHT_SLOTS : slotCount(),
  freeBytes = freeMemory(),
  minFree = minFreeBytes(),
  settle = settleMs(),
  maxWait = maxWaitMs(),
  now = Date.now(),
}) {
  slots = Math.min(slots, poolCap(light));
  if (!holders || !otherHolders)
    return { wait: 'waiting: the lock directory cannot be read' };
  const occupied = new Set(holders.map((h) => h.slot));
  const free = [];
  for (let slot = 0; slot < slots; slot++)
    if (!occupied.has(slot)) free.push(slot);
  const position = queue.findIndex((t) => t.name === ticketName);
  const heldBy = holders.map((h) => describe(h.holder)).join('; ');
  // Our ticket is missing from this read of the queue (a read error, or the
  // ticket is being restored), so the FIFO order is unknown.
  if (position < 0)
    return { wait: 'waiting until our queue ticket is visible' };

  if (holders.length >= slots || !free.length) {
    return {
      wait: `${slotWait(holders, slots)}; held by ${heldBy} (queue position ${position + 1})`,
    };
  }
  const before = queue.slice(0, position);
  const starved = drainingTicket({
    tickets: before,
    holders,
    slots,
    maxWait,
    now,
  });
  if (starved) {
    const minutes = Math.floor((now - starved.startedAt) / 60_000);
    return {
      wait: `waiting: the lock drains for ${describe(starved)}, which has waited ${minutes} min`,
    };
  }
  const ahead = before.find((t, i) => canTakeNow(t, i, free, holders.length));
  if (ahead) return { wait: `waiting on queued ${describe(ahead)}` };

  const allTickets = [
    ...queue.map((t) => ({ ...t, light })),
    ...otherQueue.map((t) => ({ ...t, light: !light })),
  ]
    .filter((t) => !t.unreadable && Number.isFinite(t.startedAt))
    .sort(ticketOrder);
  const ownTicket = { ...queue[position], light };
  const held = holders.length + otherHolders.length;
  if (!held) {
    // Serialize only the low-memory escape hatch. With enough headroom for
    // concurrent opposite starts, independent pools need not wait on each other.
    const oldest = allTickets[0];
    if (
      oldest &&
      oldest.light !== light &&
      ticketOrder(oldest, ownTicket) < 0
    ) {
      const otherMinFree =
        Number.isFinite(oldest.minFree) && oldest.minFree >= 0
          ? oldest.minFree
          : minFree;
      const needed = minFree + poolCap(!light) * startReserve(!light);
      const otherNeeded = otherMinFree + poolCap(light) * startReserve(light);
      if (freeBytes < Math.max(needed, otherNeeded))
        return {
          wait: `waiting on queued ${describe(oldest)} in the other pool`,
        };
    }
    return { take: free[0] };
  }

  const reserve =
    youngReserve(holders, light, now) + youngReserve(otherHolders, !light, now);
  const needed =
    minFree +
    reserve +
    Math.max(0, poolCap(!light) - otherHolders.length) * startReserve(!light);
  // A ticket that its own pool stops must not pause the other pool.
  const oldestOverdue = allTickets.find(
    (t) =>
      now - t.startedAt >=
        (Number.isFinite(t.maxWait)
          ? t.maxWait
          : DEFAULT_MAX_WAIT_SEC * 1000) &&
      fitsOwnPool({
        ticket: t,
        queue: t.light === light ? queue : otherQueue,
        holders: t.light === light ? holders : otherHolders,
        light: t.light,
        maxWait,
        now,
      }),
  );
  // Use the overdue waiter's floor: callers can have different environment
  // overrides. Legacy tickets lack this field, so retain our floor as fallback.
  const otherMinFree =
    Number.isFinite(oldestOverdue?.minFree) && oldestOverdue.minFree >= 0
      ? oldestOverdue.minFree
      : minFree;
  const otherNeeded =
    otherMinFree +
    reserve +
    Math.max(0, poolCap(light) - holders.length) * startReserve(light);
  if (
    freeBytes < Math.max(needed, otherNeeded) &&
    oldestOverdue &&
    oldestOverdue.light !== light &&
    ticketOrder(oldestOverdue, ownTicket) < 0
  ) {
    return {
      wait: `waiting: the lock drains for overdue ${describe(oldestOverdue)} in the other pool`,
    };
  }

  if (freeBytes < needed) {
    return {
      wait: `waiting for memory: ${formatGb(freeBytes)} free, another run needs ${formatGb(needed)} including startup reserves (held by ${heldBy})`,
    };
  }
  if (!light && holders.length) {
    const newest = Math.max(
      ...holders.map((h) => (h.holder.unreadable ? 0 : h.holder.startedAt)),
    );
    if (now - newest < settle) {
      return {
        wait: `waiting for the newest run to settle before memory is measured (held by ${heldBy})`,
      };
    }
  }
  return { take: free[0] };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Waits for a slot and takes it. Returns `{ entry, slot, release, reentrant }`.
 * `onWait(message)` receives progress lines for the user.
 * `light` selects the independent two-slot pool (default false). An inherited
 * heavy token covers either class; a light token covers light only and throws
 * for heavy work. A reentrant caller must not record a child or release its
 * parent's holder; its returned release is a no-op.
 */
export async function acquire({
  task,
  worktree,
  onWait = () => {},
  light = false,
}) {
  const paths = lockPaths({ create: true, light });
  const inherited = process.env[TOKEN_ENV];
  if (inherited) {
    // An unreadable directory or slot file may hide the parent's slot. Wait
    // until it reads, or this nested call would queue for a second slot.
    const inheritedHolder = async (pool) => {
      let holders = readHolders(pool);
      while (!holders || holders.some((h) => h.holder.reason === 'read')) {
        onWait('waiting: the lock files cannot be read to check our token');
        await sleep(POLL_MS);
        holders = readHolders(pool);
      }
      return holders.find((h) => h.holder.token === inherited);
    };
    // A heavy parent already budgets any nested check. A light parent cannot
    // authorize heavy work, and queuing it could wait on its own parent forever.
    let held = await inheritedHolder(false);
    if (!held) {
      held = await inheritedHolder(true);
      if (held && !light)
        throw new Error('a heavy check cannot run inside a light verify lock');
    }
    if (held) {
      // A parent (e.g. the pre-push hook) already holds a slot for us.
      return {
        entry: held.holder,
        slot: held.slot,
        release: () => {},
        reentrant: true,
      };
    }
  }

  prepareLockDir(paths);
  const entry = {
    pid: process.pid,
    task,
    worktree,
    token: randomBytes(12).toString('hex'),
    startedAt: Date.now(),
    format: FORMAT,
    slots: light ? LIGHT_SLOTS : slotCount(),
    maxWait: maxWaitMs(),
    minFree: minFreeBytes(),
  };
  const ticketName = `${String(Date.now()).padStart(15, '0')}-${String(process.pid).padStart(8, '0')}.json`;
  const ticketFile = path.join(paths.queue, ticketName);
  const ticketData = JSON.stringify(entry);
  const leaveQueue = () => {
    unlinkQuiet(ticketFile);
    unlinkQuiet(ticketFile + PASSED);
  };
  process.once('exit', leaveQueue);

  let lastMessage = '';
  let lastPrinted = 0;
  const report = (message) => {
    const now = Date.now();
    if (message !== lastMessage || now - lastPrinted > 60_000) {
      onWait(message);
      lastMessage = message;
      lastPrinted = now;
    }
  };

  for (;;) {
    // Refresh (or restore) our ticket so other waiters see we are alive.
    try {
      const now = new Date();
      fs.utimesSync(ticketFile, now, now);
    } catch {
      writeAtomic(ticketFile, ticketData);
    }

    const queue = readQueue(Date.now(), light);
    const holders = readHolders(light);
    if (!holders) {
      report('waiting: the lock directory cannot be read');
      await sleep(POLL_MS);
      continue;
    }
    const atHead = queue[0]?.name === ticketName;
    const firstNew = queue.find((t) => !isOldTicket(t))?.name === ticketName;

    const stale = holders
      .map((h) => ({ ...h, reason: staleReason(h.holder) }))
      .filter((h) => h.reason);
    const mine = stale.filter((h) => (h.slot === 0 ? atHead : firstNew));
    if (mine.length) {
      for (const h of mine) {
        report(
          `stale slot ${h.slot} (${h.reason}): ${describe(h.holder)}. Taking over.`,
        );
        breakStale(h.slot, h.holder.unreadable ? null : h.holder, light);
      }
      // If the rename failed, do not spin.
      await sleep(POLL_MS / 10);
      continue;
    }

    // The other pool owns stale takeover. Ignore stale entries for memory and
    // empty-lock progress, but never rename or remove them from this pool.
    // Read its queue first: a ticket disappearing during admission must be
    // followed by a holder read, not mistaken for an entirely empty pool.
    const otherQueue = readQueue(Date.now(), !light);
    const otherHolders =
      readHolders(!light)?.filter((h) => !staleReason(h.holder)) ?? null;
    const decision = admission({
      ticketName,
      queue,
      holders,
      light,
      otherQueue,
      otherHolders,
      minFree: entry.minFree,
    });
    if ('wait' in decision) {
      report(decision.wait);
      await sleep(POLL_MS);
      continue;
    }

    const slot = decision.take;
    entry.startedAt = Date.now();
    if (writeExclusive(slotFile(slot, light), JSON.stringify(entry, null, 2))) {
      const file = slotFile(slot, light);
      const release = () =>
        removeSlot(
          holderFile(file, entry.token),
          (current) => current?.token === entry.token,
        );
      process.once('exit', release);
      if (!holders.length && !otherHolders.length) {
        // The other pool can publish after our empty snapshot. Keep our ticket
        // until the escape hatch is validated; if both contenders roll back,
        // their intact tickets impose a deterministic order on the next poll.
        const currentQueue = readQueue(Date.now(), !light);
        const currentHolders =
          readHolders(!light)?.filter((h) => !staleReason(h.holder)) ?? null;
        const checked =
          !currentHolders || currentHolders.some((h) => h.holder.unreadable)
            ? { wait: 'waiting: the opposite lock files cannot be read' }
            : admission({
                ticketName,
                queue,
                holders,
                light,
                otherQueue: currentQueue,
                otherHolders: currentHolders,
                minFree: entry.minFree,
              });
        if ('wait' in checked) {
          release();
          process.removeListener('exit', release);
          report(checked.wait);
          await sleep(POLL_MS);
          continue;
        }
      }
      leaveQueue();
      process.removeListener('exit', leaveQueue);
      markPassed({ queue, ticketName, slots: entry.slots, light });
      return { entry, slot, release, reentrant: false };
    }
    // Another process took the slot first. Do not spin.
    await sleep(POLL_MS / 10);
  }
}
