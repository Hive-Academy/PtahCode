/**
 * `readInotifyWatchBudget` — how many inotify watches THIS process holds, and
 * how many the kernel allows (TASK_2026_2502 F4).
 *
 * ## Why this exists
 *
 * On Linux every watched directory costs one inotify watch, and the per-user
 * ceiling (`fs.inotify.max_user_watches`, 65,536 on a stock Ubuntu) is shared by
 * every process of the user. When Ptah crosses it, the failure surfaces far from
 * its cause: an unrelated test run or a build dies with `ENOSPC` from
 * `inotify_add_watch`, with nothing naming the watcher that spent the budget.
 * TASK_2026_2502 measured 51,835 watches held by one desktop session.
 *
 * So the watcher reports its own cost: the count after a root is subscribed, the
 * delta that root added, and a warning before the budget runs out.
 *
 * ## How it counts
 *
 * `/proc/<pid>/fdinfo/<fd>` lists one `inotify wd:` line per watch of an inotify
 * descriptor. Counting those lines over `/proc/self/fdinfo` is the only way to
 * learn the number: Node and libuv do not expose it, and libuv shares ONE
 * inotify descriptor per event loop, so a per-watcher tally would miss it.
 *
 * Cost: one read per open descriptor, and one line per watch. A process holding
 * 40,000 watches reads about 2 MB. That is affordable per SUBSCRIPTION — the
 * caller must never put it on an event path.
 *
 * Returns `null`, never throws, on any non-Linux platform and on any unreadable
 * `/proc` (a container with `hidepid`, a sandbox, a kernel without inotify).
 */

import * as fs from 'fs';

/** One measurement of the current process's inotify use. */
export interface WatchBudgetSnapshot {
  /** Watches held by this process, over every inotify descriptor it owns. */
  readonly watches: number;
  /** `fs.inotify.max_user_watches` — the ceiling for the whole user. */
  readonly limit: number;
  /** `watches / limit`, clamped to 0 when the limit cannot be read. */
  readonly usedFraction: number;
}

/** Test seams. Every one defaults to the real `/proc`. */
export interface WatchBudgetProbeOptions {
  /** Defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /** Defaults to `fs.readFileSync(path, 'utf8')`. */
  readonly readTextFile?: (filePath: string) => string;
  /** Defaults to `fs.readdirSync('/proc/self/fdinfo')`. */
  readonly listDescriptors?: () => readonly string[];
}

/**
 * Report the budget as spent at or above this fraction. 0.8 leaves a session
 * room to open one more large root before anything fails.
 */
export const WATCH_BUDGET_WARN_FRACTION = 0.8;

const LIMIT_FILE = '/proc/sys/fs/inotify/max_user_watches';
const FDINFO_DIR = '/proc/self/fdinfo';
/** One line per watch, as `inotify wd:<n> ino:<hex> sdev:<hex> …`. */
const WATCH_MARKER = 'inotify wd:';

export function readInotifyWatchBudget(
  options?: WatchBudgetProbeOptions,
): WatchBudgetSnapshot | null {
  const platform = options?.platform ?? process.platform;
  if (platform !== 'linux') return null;

  const readTextFile =
    options?.readTextFile ??
    ((filePath: string): string => fs.readFileSync(filePath, 'utf8'));
  const listDescriptors =
    options?.listDescriptors ?? ((): readonly string[] => fs.readdirSync(FDINFO_DIR));

  let descriptors: readonly string[];
  try {
    descriptors = listDescriptors();
  } catch {
    // degradation-audit: optional-capability — no `/proc` means no budget
    // report. The watcher itself is unaffected.
    return null;
  }

  let watches = 0;
  for (const descriptor of descriptors) {
    let content: string;
    try {
      content = readTextFile(`${FDINFO_DIR}/${descriptor}`);
    } catch {
      // The descriptor was closed between the listing and the read, or it is
      // not readable. Either way it contributes nothing we can count.
      continue;
    }
    watches += countWatches(content);
  }

  const limit = readLimit(readTextFile);
  return {
    watches,
    limit,
    usedFraction: limit > 0 ? watches / limit : 0,
  };
}

/**
 * Format one snapshot for a log line, with the watches one root added.
 *
 * `rootWatches` is the process delta measured around that root's subscribe. It
 * is an attribution, not an exact cost: two roots whose trees overlap share the
 * kernel's watch of a directory, and other activity in the process counts too.
 */
export function describeWatchBudget(
  snapshot: WatchBudgetSnapshot,
  rootWatches?: number,
): string {
  const root =
    rootWatches === undefined ? '' : `${rootWatches} watches added by this root; `;
  if (snapshot.limit <= 0) {
    return `${root}${snapshot.watches} held by this process of an unknown ceiling`;
  }
  const percent = Math.round(snapshot.usedFraction * 1000) / 10;
  return `${root}${snapshot.watches} held by this process of ${snapshot.limit} allowed (${percent}%)`;
}

function countWatches(content: string): number {
  if (!content.includes(WATCH_MARKER)) return 0;
  let count = 0;
  let index = content.indexOf(WATCH_MARKER);
  while (index !== -1) {
    count += 1;
    index = content.indexOf(WATCH_MARKER, index + WATCH_MARKER.length);
  }
  return count;
}

function readLimit(readTextFile: (filePath: string) => string): number {
  try {
    const parsed = Number.parseInt(readTextFile(LIMIT_FILE).trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    // degradation-audit: optional-capability — an unreadable ceiling leaves the
    // count reportable and the fraction unknown (0), never a thrown error.
    return 0;
  }
}
