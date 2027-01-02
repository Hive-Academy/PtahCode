#!/usr/bin/env node
// Read-only check: which open work (worktrees, branches, in-progress tasks) has no owner and
// no recent change. Every fact is computed from git, the GitHub CLI and task files; nothing is
// typed by an agent and nothing is written. Network errors give "unknown", never "fine".
//
// Run: npm run open-work -- [--stale-days N] [--base main] [--json] [--show-paths] [--all] [--public]
//   --json        machine output (paths only with --show-paths)
//   --show-paths  print absolute worktree paths (private: do not paste them in public text)
//   --all         also list items that look owned, recent or merged
//   --public      counts only: no branch, task or folder names (safe to paste in public text);
//                 wins over --json, --show-paths and --all
import { execFile, spawn } from 'node:child_process';
import {
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const DAY_MS = 86_400_000;
const GIT_TIMEOUT_MS = 10_000;
const GH_TIMEOUT_MS = 15_000;
const CONCURRENCY = 8;
const MIN_LINE = 12;
const LIKELY_MERGED_SHARE = 0.9;
// A process in a worktree counts as an owner only while something changes there.
const OWNED_MAX_IDLE_DAYS = 7;
const PR_LIMIT = 3000;
// Closing comments of closed PRs are read only while the run is younger than this, so a slow
// network cannot push the run past 30 s.
const COMMENT_BUDGET_MS = 20_000;
const gitEnv = () => ({
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0',
  GH_PROMPT_DISABLED: '1',
});
// Every git call gets these options, so the user's config cannot change what we parse and no
// call writes: `diff.autoRefreshIndex=false` stops `git diff` against a work tree from
// rewriting that worktree's index (GIT_OPTIONAL_LOCKS does not cover it). `core.quotePath=false`
// keeps non-ASCII names unquoted; name lists use -z. Pathspecs are literal.
const GIT_SAFE = [
  '-c',
  'core.quotePath=false',
  '-c',
  'diff.autoRefreshIndex=false',
  '-c',
  'diff.noprefix=false',
  '-c',
  'diff.mnemonicPrefix=false',
  '-c',
  'diff.relative=false',
  '-c',
  'color.ui=never',
  '--literal-pathspecs',
];
// Options for every `git diff`: fixed prefixes, no renames (a rename is a delete plus an add),
// no external diff or text conversion.
const DIFF_SAFE = [
  '--no-renames',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '--src-prefix=a/',
  '--dst-prefix=b/',
];
// Path lists go to git in chunks, so a large dirty tree cannot overflow the command line.
const PATH_CHUNK = 200;

export function parseArgs(argv) {
  const opts = {
    staleDays: 2,
    base: 'main',
    json: false,
    showPaths: false,
    all: false,
    public: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--show-paths') opts.showPaths = true;
    else if (a === '--all') opts.all = true;
    else if (a === '--public') opts.public = true;
    else if (a === '--stale-days') opts.staleDays = Number(argv[++i]);
    else if (a === '--base') opts.base = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!Number.isFinite(opts.staleDays) || opts.staleDays < 0)
    throw new Error('--stale-days needs a number >= 0');
  if (!opts.base || !/^[A-Za-z0-9._/-]+$/.test(opts.base))
    throw new Error('--base needs a branch name');
  return opts;
}

/**
 * Parses `git worktree list --porcelain -z`: each attribute ends with NUL and each record with
 * one more NUL, so a path with a newline stays whole. The first record is the main worktree.
 */
export function parseWorktrees(text) {
  const out = [];
  let cur = null;
  for (const field of text.split('\0')) {
    if (field === '') cur = null;
    else if (field.startsWith('worktree ')) {
      cur = {
        path: field.slice(9),
        head: null,
        branch: null,
        detached: false,
        bare: false,
        prunable: false,
      };
      out.push(cur);
    } else if (!cur) continue;
    else if (field.startsWith('HEAD ')) cur.head = field.slice(5);
    else if (field.startsWith('branch '))
      cur.branch = field.slice(7).replace(/^refs\/heads\//, '');
    else if (field === 'detached') cur.detached = true;
    else if (field === 'bare') cur.bare = true;
    else if (field === 'prunable' || field.startsWith('prunable '))
      cur.prunable = true;
  }
  return out;
}

/**
 * Parses `git status --porcelain=v1 -z -uall` into { tracked, untracked, staged } path lists.
 * `staged` holds entries with a change in the index: the work tree alone cannot prove them
 * equal to the base (staged work, then the file restored or deleted on disk).
 */
export function parseStatus(text) {
  const tracked = [];
  const untracked = [];
  const staged = [];
  const parts = text.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    const code = p.slice(0, 2);
    const file = p.slice(3);
    if (code === '??') untracked.push(file);
    else tracked.push(file);
    if (code[0] !== ' ' && code[0] !== '?') staged.push(file);
    if (code[0] === 'R' || code[0] === 'C') i++; // skip the rename source
  }
  return { tracked, untracked, staged };
}

/** Maps every process cwd to the deepest worktree that holds it. Returns null when unknown. */
export function liveWorktrees(worktreePaths, cwds) {
  if (cwds === null) return null;
  const sorted = [...worktreePaths].sort((a, b) => b.length - a.length);
  const live = new Set();
  for (const cwd of cwds) {
    const hit = sorted.find((w) => cwd === w || cwd.startsWith(w + sep));
    if (hit) live.add(hit);
  }
  return live;
}

const statFields = (pid) => {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ');
};

/**
 * The pid of this process and of its parents (npm, the shell), and the members of its process
 * group (a pipe partner such as `| tee`): their cwd is the caller's, not an owner's.
 */
function callerPids() {
  const out = new Set([process.pid]);
  let group = null;
  try {
    group = statFields('self')[2];
  } catch {
    /* no /proc: processCwds reports unknown */
  }
  let pid = process.ppid;
  for (let n = 0; pid > 1 && n < 64; n++) {
    out.add(pid);
    try {
      pid = Number(statFields(pid)[1]);
    } catch {
      break;
    }
  }
  return { pids: out, group };
}

function processCwds() {
  try {
    const { pids, group } = callerPids();
    const cwds = [];
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid) || pids.has(Number(pid))) continue;
      try {
        if (group !== null && statFields(pid)[2] === group) continue;
        cwds.push(readlinkSync(`/proc/${pid}/cwd`));
      } catch {
        /* process gone or not ours */
      }
    }
    return cwds;
  } catch {
    return null;
  }
}

/**
 * Decides the state of one item. Order matters: proof of "done" first, then signs of an
 * owner, then the verdict "no owner".
 */
export function classify(item, now, staleDays) {
  if (item.refUnknown)
    return {
      state: 'unknown',
      reason: 'git could not read this item; check it by hand',
    };
  if (item.statusUnknown)
    return {
      state: 'unknown',
      reason:
        'git status failed, so uncommitted files are unknown; check it by hand',
    };
  if (item.upstreamMissing)
    return {
      state: 'unknown',
      reason: `${item.upstreamMissing} not found, so unpushed commits on the ${item.baseName ?? 'main'} checkout cannot be checked${item.dirty > 0 ? `; ${item.dirty} uncommitted files` : ''}; check it by hand`,
    };
  if (item.prunable && item.ahead > 0)
    return {
      state: 'unknown',
      reason: `the worktree folder is missing (prunable); ${item.ahead} commits are reachable only from it`,
    };
  if (item.ahead > 0 && !item.mergeBase)
    return {
      state: 'unknown',
      reason: `${item.ahead} commits, but no merge base with the base branch (shallow clone or unrelated history)`,
    };
  const open = item.ahead > 0 || item.dirty > 0;
  if (!open)
    return {
      state: 'nothing-open',
      reason: 'no unmerged commit, no uncommitted file',
    };
  if (
    item.ahead > 0 &&
    item.dirty === 0 &&
    item.filesChanged > 0 &&
    item.filesStillDifferent === 0
  )
    return {
      state: 'content-on-main',
      reason: `all ${item.filesChanged} changed files have the same content on main`,
    };
  if (
    item.dirty === 0 &&
    item.pr &&
    item.pr !== 'unknown' &&
    mergedInto(item.pr, item.baseName ?? 'main') &&
    item.commitsAfterMerge === false
  )
    return { state: 'merged-pr', reason: `PR #${item.pr.number} merged` };
  if (item.dirty > 0 && item.dirtyStillDifferent === 0 && item.ahead === 0)
    return {
      state: 'content-on-main',
      reason: `all ${item.dirty} uncommitted files have the same content on main`,
    };
  const idleDays = item.lastChangeMs
    ? (now - item.lastChangeMs) / DAY_MS
    : Infinity;
  if (item.live === true && idleDays < OWNED_MAX_IDLE_DAYS)
    return { state: 'owned', reason: 'a process runs in the worktree' };
  if (idleDays < staleDays)
    return { state: 'recent', reason: `changed ${formatAge(idleDays)} ago` };
  const why = [];
  if (item.ahead > 0) why.push(`${item.ahead} unmerged commits`);
  if (item.dirty > 0) why.push(`${item.dirty} uncommitted files`);
  if (item.pr === 'unknown') why.push('PR state unknown');
  else if (item.pr)
    why.push(`PR #${item.pr.number} ${item.pr.state.toLowerCase()}`);
  else why.push('no PR');
  if (item.live === null) why.push('owner unknown');
  if (item.live === true) why.push('a process runs there but changes nothing');
  return {
    state: 'no-owner',
    reason: `${why.join(', ')}; no change for ${formatAge(idleDays)}`,
  };
}

/** Reads the path of a `--- a/x` or `+++ b/x` patch header; null for /dev/null. */
export function headerPath(line, prefix) {
  let rest = line.slice(4);
  if (rest.startsWith('"')) {
    // git quotes a name with control characters, quotes or backslashes even with quotePath off.
    rest = rest
      .slice(1, rest.endsWith('"') ? -1 : undefined)
      .replace(/\\([0-7]{3}|.)/g, (_, c) =>
        c.length === 3
          ? String.fromCharCode(parseInt(c, 8))
          : ({ n: '\n', t: '\t', r: '\r' }[c] ?? c),
      );
  }
  if (rest.endsWith('\t')) rest = rest.slice(0, -1);
  return rest.startsWith(prefix) ? rest.slice(prefix.length) : null;
}

const countOf = (lines, text) =>
  !lines
    ? 0
    : lines instanceof Map
      ? (lines.get(text) ?? 0)
      : lines.has(text)
        ? 1
        : 0;

/**
 * Walks a patch made with DIFF_SAFE. `---`/`+++` are headers only between `diff --git` and the
 * first `@@` of a file: inside a hunk, a removed `-- x` line reads `--- x` and is a change.
 * Calls `onFile(side, path)` for headers and `onLine(sign, path, text)` for each changed code
 * line (trimmed, at least MIN_LINE characters, outside .ptah/).
 */
const ignore = () => undefined;

function walkPatch(patch, onLine, onFile = ignore) {
  let header = false;
  let oldFile = null;
  let file = null;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      header = true;
      oldFile = file = null;
      continue;
    }
    if (header) {
      if (line.startsWith('@@')) header = false;
      else if (line.startsWith('--- ')) {
        oldFile = headerPath(line, 'a/');
        if (oldFile) onFile('-', oldFile);
      } else if (line.startsWith('+++ ')) {
        file = headerPath(line, 'b/');
        if (file) onFile('+', file);
      }
      continue;
    }
    const sign = line[0];
    if (sign !== '+' && sign !== '-') continue;
    const target = sign === '+' ? file : oldFile;
    if (!target || target.startsWith('.ptah/')) continue;
    const text = line.slice(1).trim();
    if (text.length >= MIN_LINE) onLine(sign, target, text);
  }
}

/**
 * Counts changed code lines of a patch. `baseLines(file)` and `oldLines(file)` return the lines
 * of the file on the base and on the old side of the patch (a Map of line to count, or a Set), or
 * null when the file does not exist there.
 * - `added`/`present`: added lines, and how many of them the base has. A line is present only
 *   while the base has as many copies as the new side, so a second copy of an existing line is
 *   new work.
 * - `removedOnBase`: removed lines whose removal the base lacks (the base keeps more copies than
 *   the new side). A line removed and added back in the same file is a move, not a removal.
 * This proves "merged in another form" by content: patch ids (git cherry) miss reworked or
 * squashed changes.
 */
export function addedLineShare(patch, baseLines, oldLines = () => null) {
  const adds = new Map();
  const removes = new Map();
  const bump = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
  walkPatch(patch, (sign, target, text) =>
    bump(sign === '+' ? adds : removes, `${target}\0${text}`),
  );
  let added = 0;
  let present = 0;
  let removedOnBase = 0;
  const newFiles = new Set();
  for (const key of new Set([...adds.keys(), ...removes.keys()])) {
    const [target, text] = key.split('\0');
    const a = adds.get(key) ?? 0;
    const r = removes.get(key) ?? 0;
    const base = baseLines(target);
    if (a > 0 && base === null) newFiles.add(target);
    const old = oldLines(target);
    // Without the old side, the new side holds the added copies only.
    const newSide = old ? Math.max(0, countOf(old, text) + a - r) : a;
    const onBase = countOf(base, text);
    added += a;
    if (a > 0) present += Math.max(0, Math.min(a, a - (newSide - onBase)));
    const net = r - a;
    if (net > 0) removedOnBase += Math.min(net, Math.max(0, onBase - newSide));
  }
  return { added, present, removedOnBase, newFiles: newFiles.size };
}

/** The files a patch touches (both sides), for reading them on the base. */
export function patchFiles(patch) {
  const out = new Set();
  walkPatch(patch, ignore, (_side, f) => out.add(f));
  return [...out];
}

/** Files of a patch with at least one counted code line, so their change is proved by lines. */
export function countedFiles(patch) {
  const out = new Set();
  walkPatch(patch, (_sign, target) => out.add(target));
  return out;
}

/**
 * Name stem of a branch: drops one rework suffix (-2, -v2, -pr, -pr1, -final). Longer numbers
 * (issue or task numbers) are part of the name.
 */
export function branchStem(branch) {
  return (branch ?? '').replace(/-(v?\d{1,2}|pr\d{0,2}|final)$/, '');
}

// A live rework must touch the same task or file; a name alone is not enough.
const sharesWork = (a, b) =>
  (a.tasks ?? []).some((t) => (b.tasks ?? []).includes(t)) ||
  (a.files ?? []).some((f) => (b.files ?? []).includes(f));

const changedAfter = (when, item) =>
  Number.isFinite(when) && when > (item.lastChangeMs || Infinity);

/**
 * A branch with the same stem that merged into the base or is live, and changed after this
 * item, suggests a rework replaced it. Uncommitted work is never replaced by a name alone.
 */
export function replacementFor(item, others, prs, base = 'main') {
  if (item.state !== 'no-owner' || !item.branch || item.dirty > 0) return {};
  const stem = branchStem(item.branch);
  if (stem === base) return {};
  const live = others.find(
    (o) =>
      o.branch &&
      o.branch !== item.branch &&
      o.branch !== base &&
      branchStem(o.branch) === stem &&
      (o.state === 'owned' || o.state === 'recent') &&
      changedAfter(o.lastChangeMs, item) &&
      sharesWork(item, o),
  );
  const merged =
    prs === 'unknown'
      ? null
      : prs.find(
          (p) =>
            mergedInto(p, base) &&
            p.isCrossRepository !== true &&
            p.headRefName !== item.branch &&
            branchStem(p.headRefName) === stem &&
            changedAfter(Date.parse(p.mergedAt), item),
        );
  if (!live && !merged) return {};
  const by = merged
    ? `#${merged.number} (${merged.headRefName}) merged later`
    : `${live.branch} is ${live.state}`;
  return { state: 'likely-replaced', reason: `${by}; ${item.reason}` };
}

/**
 * Sharpens a "no-owner" verdict with the changed files and the line share: only task files,
 * likely merged, or real work. `item.codeFiles` counts changed paths outside .ptah/ (committed,
 * uncommitted and untracked), so a deletion, rename, binary or short-line change stays open.
 */
export function refineByLines(item, base) {
  if (item.state !== 'no-owner') return {};
  if (item.codeFiles === 0)
    return {
      state: 'no-code',
      reason: `${item.reason}; only task files (.ptah/) changed`,
    };
  if (!item.lines) return { reason: `${item.reason}; line share unknown` };
  const { added, present, removedOnBase } = item.lines;
  const unproved = item.lines.unproved ?? 0;
  const untracked = item.untrackedCode ?? 0;
  const pct = added ? Math.round((100 * present) / added) : 0;
  const newFiles = item.lines.newFiles ?? 0;
  const dirtyOk =
    !item.dirtyLines ||
    item.dirtyLines.added === 0 ||
    item.dirtyLines.present / item.dirtyLines.added >= LIKELY_MERGED_SHARE;
  const facts = [
    `${pct}% of ${added} added lines on ${base}`,
    added - present ? `${added - present} added lines are not on ${base}` : '',
    removedOnBase
      ? `${removedOnBase} removed lines that ${base} still has`
      : '',
    newFiles ? `${newFiles} files that ${base} does not have` : '',
    unproved ? `${unproved} changed files with no long line to compare` : '',
    untracked ? `${untracked} new untracked files` : '',
  ].filter(Boolean);
  if (
    added > 0 &&
    present / added >= LIKELY_MERGED_SHARE &&
    dirtyOk &&
    removedOnBase === 0 &&
    unproved === 0 &&
    untracked === 0 &&
    newFiles === 0
  )
    return {
      state: 'likely-merged',
      reason: `${facts.join(', ')}; ${item.reason}`,
    };
  return { reason: `${item.reason}; ${facts.join(', ')}` };
}

/**
 * Signs that the job of an unowned item is done elsewhere, computed from the source: its closed
 * PR names a merged replacement, or its committed head is inside a live branch that works on the
 * same task. Tasks that are done on the base only add a note: the item stays open, because
 * a task closed by the first of several PRs is the case to catch.
 */
export function doneElsewhere(item, taskStatus, containedIn, replacedByPr) {
  if (item.state !== 'no-owner') return {};
  const replaced = `its closed PR names #${replacedByPr} as the replacement, and #${replacedByPr} merged`;
  // Uncommitted files are in no PR, so a merged replacement cannot prove them done.
  if (replacedByPr && item.dirty > 0)
    return {
      reason: `${item.reason}; ${replaced}, but ${item.dirty} uncommitted files are not in it`,
    };
  if (replacedByPr)
    return { state: 'likely-replaced', reason: `${replaced}; ${item.reason}` };
  if (containedIn && item.dirty === 0 && item.ahead > 0)
    return {
      state: 'likely-replaced',
      reason: `its head is inside the live branch ${containedIn}; ${item.reason}`,
    };
  const ids = item.tasks.filter((t) => taskStatus.has(t));
  if (
    ids.length &&
    ids.length === item.tasks.length &&
    ids.every((t) => taskStatus.get(t) === 'done')
  )
    return {
      reason: `${item.reason}; its tasks are done on the base (${ids.slice(0, 3).join(', ')}), so the task may have closed too early`,
    };
  return {};
}

/** The PR number that a closing comment names as the replacement, or null. */
export function replacementInComment(text) {
  const m = /(?:replaced|superseded) by #(\d+)|in favou?r of #(\d+)/i.exec(
    text ?? '',
  );
  return m ? Number(m[1] ?? m[2]) : null;
}

export function formatAge(days) {
  if (!Number.isFinite(days)) return 'unknown time';
  if (days < 1) return `${Math.max(1, Math.round(days * 24))} h`;
  return `${Math.round(days)} d`;
}

/** True when a PR merged into the base branch (a PR merged into another branch is not on it). */
export function mergedInto(pr, base) {
  return pr.state === 'MERGED' && pr.baseRefName === base;
}

/** Picks the PR for a branch: an open one first, else the newest. PRs from forks are ignored. */
export function prForBranch(prs, branch) {
  if (prs === 'unknown') return 'unknown';
  const mine = prs.filter(
    (p) => p.headRefName === branch && p.isCrossRepository !== true,
  );
  if (mine.length === 0) return null;
  return (
    mine.find((p) => p.state === 'OPEN') ??
    mine.sort((a, b) => b.number - a.number)[0]
  );
}

/** Facts that limit the result; shown in every output form. No names or paths. */
export function notes(report) {
  const out = [];
  if (report.prs === 'cut')
    out.push(
      `PR list cut at ${PR_LIMIT} rows; branches of older PRs may show as open.`,
    );
  if (report.prs === 'unknown')
    out.push(
      'PR state: unknown (GitHub CLI failed); merged PRs are not excluded.',
    );
  if (report.commentsSkipped)
    out.push(
      `${report.commentsSkipped} closing comments were not read (time budget); those items may be replaced.`,
    );
  if (report.commentsFailed)
    out.push(
      `${report.commentsFailed} closing comments could not be read (GitHub CLI failed).`,
    );
  if (report.stashes === 'unknown')
    out.push('Stash list: unknown (git failed).');
  else if (report.stashes)
    out.push(`${report.stashes} stash entries exist; they are not checked.`);
  if (report.shallow === true)
    out.push('Shallow clone: items without a merge base are unknown.');
  if (report.live === null)
    out.push(
      'Owner check: unknown on this platform (no /proc); treat the list as a superset.',
    );
  if (report.staleTasks === 'unknown')
    out.push(
      'Task list: unknown (git could not read the task carriers on the base, or the carrier reader could not load).',
    );
  const unreadable = report.unreadableTasks?.length ?? 0;
  if (unreadable)
    out.push(
      `Task carriers on the base that cannot be read: ${unreadable} (status unknown, not in the task count).`,
    );
  return out;
}

const stateCounts = (report) => {
  const counts = {};
  for (const i of report.items) counts[i.state] = (counts[i.state] ?? 0) + 1;
  return counts;
};

const taskCount = (report) =>
  report.staleTasks === 'unknown' ? 'unknown' : report.staleTasks.length;

/** Counts only, for public text: no branch, task or folder names. */
export function renderPublic(report) {
  const counts = stateCounts(report);
  return [
    `Open work without an owner: ${counts['no-owner'] ?? 0} worktrees or branches, ${taskCount(report)} tasks; ${counts.unknown ?? 0} unknown.`,
    `Counts: ${
      Object.entries(counts)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ') || 'none'
    }.`,
    ...notes(report),
    `PR state: ${report.prs}. Checked ${report.checkedAt}. Read-only; nothing was changed.`,
  ].join('\n');
}

export function render(report, opts) {
  const lines = [];
  const flagged = report.items.filter((i) => i.state === 'no-owner');
  const likely = report.items.filter((i) => i.state === 'likely-merged');
  const noCode = report.items.filter((i) => i.state === 'no-code');
  const replaced = report.items.filter((i) => i.state === 'likely-replaced');
  const unknown = report.items.filter((i) => i.state === 'unknown');
  const tasks = report.staleTasks === 'unknown' ? [] : report.staleTasks;
  lines.push(
    `Open work without an owner: ${flagged.length} worktrees or branches, ${taskCount(report)} tasks ` +
      `(no change for ${opts.staleDays} d or more); ${unknown.length} unknown. ` +
      `${likely.length + replaced.length + noCode.length} more look merged, replaced or hold only task files: check them before any removal.`,
  );
  lines.push(...notes(report));
  lines.push('');
  const taskList = (t) =>
    t.length > 3
      ? `${t.slice(0, 3).join(', ')} and ${t.length - 3} more`
      : t.join(', ');
  const row = (i) =>
    `- ${i.label}${i.branch ? ` [${i.branch}]` : ''}: ${i.reason}${i.tasks.length ? `; tasks ${taskList(i.tasks)}` : ''}`;
  const group = (title, items) => {
    if (!items.length) return;
    lines.push(title);
    for (const i of items) lines.push(row(i));
    lines.push('');
  };
  group('Unknown: check by hand:', unknown);
  group('No owner, no recent change (oldest first):', flagged);
  group(
    `No owner, but likely merged in another form (check before any removal):`,
    likely,
  );
  group(
    'No owner, but a newer branch with the same name merged or is live:',
    replaced,
  );
  group('No owner, only task or scratch files changed:', noCode);
  if (tasks.length) {
    lines.push('Tasks in progress with no change and no live worktree:');
    for (const t of tasks)
      lines.push(`- ${t.id}: updated ${t.updated ?? 'unknown'}; ${t.title}`);
    lines.push('');
  }
  if (report.unreadableTasks?.length) {
    lines.push('Task carriers that cannot be read (status unknown):');
    for (const t of report.unreadableTasks)
      lines.push(`- ${t.id}: ${t.reason}`);
    lines.push('');
  }
  const counts = stateCounts(report);
  lines.push(
    `Counts: ${
      Object.entries(counts)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ') || 'none'
    }.`,
  );
  if (opts.all) {
    lines.push('');
    for (const i of report.items.filter(
      (x) =>
        ![
          'no-owner',
          'likely-merged',
          'likely-replaced',
          'no-code',
          'nothing-open',
        ].includes(x.state),
    ))
      lines.push(`${i.state}: ${row(i).slice(2)}`);
  }
  lines.push(
    `Checked ${report.checkedAt} in ${report.ms} ms. Read-only; nothing was changed.`,
  );
  return lines.join('\n');
}

function run(cmd, args, cwd, timeout = GIT_TIMEOUT_MS) {
  return new Promise((done) => {
    // GIT_OPTIONAL_LOCKS=0: `git status` must not refresh (write) another worktree's index.
    execFile(
      cmd,
      cmd === 'git' ? [...GIT_SAFE, ...args] : args,
      {
        cwd,
        env: gitEnv(),
        timeout,
        maxBuffer: 64 * 1024 * 1024,
        encoding: 'utf8',
      },
      (err, stdout) =>
        done(err ? { ok: false, out: '' } : { ok: true, out: stdout }),
    );
  });
}

async function pool(items, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
}

const lines = (s) => s.split('\n').filter(Boolean);
const nulList = (s) => s.split('\0').filter(Boolean);
const chunks = (list) => {
  const out = [];
  for (let i = 0; i < list.length; i += PATH_CHUNK)
    out.push(list.slice(i, i + PATH_CHUNK));
  return out;
};

async function filesStillDifferent(cwd, base, ref, files) {
  const out = [];
  for (const part of chunks(files)) {
    const r = await run(
      'git',
      ['diff', '--name-only', '-z', ...DIFF_SAFE, base, ref, '--', ...part],
      cwd,
    );
    out.push(...(r.ok ? nulList(r.out) : part));
  }
  return out;
}

/**
 * Work-tree files whose content or mode differs from the base, by content hash (`hash-object`
 * without -w and with --no-filters writes nothing, and no index is read or refreshed). A missing
 * file differs when the base still has it. A folder, a symlink or anything else that is not a
 * regular file always differs: it cannot be proved equal.
 */
async function workStillDifferent(cwd, base, files) {
  const out = [];
  for (const part of chunks(files)) {
    const kind = new Map();
    for (const f of part) {
      try {
        const st = lstatSync(join(cwd, f));
        kind.set(
          f,
          st.isFile() ? (st.mode & 0o111 ? '100755' : '100644') : 'other',
        );
      } catch (e) {
        kind.set(f, e?.code === 'ENOENT' ? 'missing' : 'other');
      }
    }
    const regular = part.filter((f) => kind.get(f).startsWith('100'));
    const [h, t] = await Promise.all([
      regular.length
        ? run('git', ['hash-object', '--no-filters', '--', ...regular], cwd)
        : { ok: true, out: '' },
      run('git', ['ls-tree', '-z', base, '--', ...part], cwd),
    ]);
    if (!h.ok || !t.ok) {
      out.push(...part);
      continue;
    }
    // ls-tree -z: "<mode> <type> <hash>\t<path>"
    const onBase = new Map(
      nulList(t.out).map((l) => {
        const tab = l.indexOf('\t');
        const [mode, , hash] = l.slice(0, tab).split(' ');
        return [l.slice(tab + 1), { mode, hash }];
      }),
    );
    const hashes = lines(h.out);
    const hash = new Map(regular.map((f, k) => [f, hashes[k]]));
    // Windows has no executable bit, so the mode is compared only elsewhere.
    const sameMode = (f) =>
      process.platform === 'win32' || onBase.get(f)?.mode === kind.get(f);
    out.push(
      ...part.filter((f) => {
        const k = kind.get(f);
        if (k === 'missing') return onBase.has(f);
        if (k === 'other') return true;
        return onBase.get(f)?.hash !== hash.get(f) || !sameMode(f);
      }),
    );
  }
  return out;
}

/**
 * Reads blobs `<rev>:<path>` with one `git cat-file --batch`. Returns a Map of spec to text, or
 * null for a missing object. Returns null when git failed or timed out.
 */
function catBlobs(root, specs) {
  const wanted = specs.filter((f) => !f.includes('\n'));
  if (wanted.length === 0) return Promise.resolve(new Map());
  return new Promise((done) => {
    const parts = [];
    const p = spawn('git', [...GIT_SAFE, 'cat-file', '--batch'], {
      cwd: root,
      env: gitEnv(),
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill();
    }, 2 * GIT_TIMEOUT_MS);
    p.stdout.on('data', (c) => parts.push(c));
    p.stdin.on('error', () => {
      /* git ended before it read all names; the result is incomplete */
    });
    p.on('error', () => {
      clearTimeout(timer);
      done(null);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut || code !== 0) return done(null);
      const buf = Buffer.concat(parts);
      const out = new Map();
      let pos = 0;
      for (const f of wanted) {
        const nl = buf.indexOf(10, pos);
        if (nl < 0) return done(null);
        const m = /^\S+ (\S+) (\d+)$/.exec(buf.toString('utf8', pos, nl));
        pos = nl + 1;
        if (!m) {
          out.set(f, null);
          continue;
        }
        const size = Number(m[2]);
        out.set(
          f,
          m[1] === 'blob' ? buf.toString('utf8', pos, pos + size) : null,
        );
        pos += size + 1;
      }
      done(out);
    });
    p.stdin.end(wanted.join('\n') + '\n');
  });
}

/** Caches line counts of files at a revision, keyed `<rev>:<path>`; null = not there. */
async function readRevFiles(root, rev, files, cache) {
  const specs = files.map((f) => `${rev}:${f}`).filter((k) => !cache.has(k));
  const blobs = await catBlobs(root, specs);
  if (!blobs) return false;
  for (const [k, text] of blobs) {
    if (text === null) {
      cache.set(k, null);
      continue;
    }
    const counts = new Map();
    for (const l of text.split('\n')) {
      const t = l.trim();
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    cache.set(k, counts);
  }
  return true;
}

async function lineShare(root, item, cache) {
  const base = item.baseRef;
  const read = async (args, cwd) => {
    const d = await run(
      'git',
      ['diff', '-U0', ...DIFF_SAFE, ...args],
      cwd,
      20_000,
    );
    return d.ok ? d.out : null;
  };
  // After a merged PR, only the commits after its head are open work.
  const from = item.shareFrom ?? item.mergeBase;
  const committed =
    item.ahead > 0 && from ? await read([from, item.ref], root) : '';
  const dirty =
    item.kind === 'worktree' && item.dirty > 0
      ? await read(['HEAD'], item.path)
      : '';
  if (committed === null || dirty === null) return null;
  const share = async (patch, oldRev) => {
    if (!patch) return null;
    const files = patchFiles(patch);
    const ok =
      (await readRevFiles(root, base, files, cache)) &&
      (await readRevFiles(root, oldRev, files, cache));
    if (!ok) return undefined;
    return addedLineShare(
      patch,
      (f) => cache.get(`${base}:${f}`) ?? null,
      (f) => cache.get(`${oldRev}:${f}`) ?? null,
    );
  };
  const a = await share(committed, from);
  const b = await share(dirty, item.ref);
  if (a === undefined || b === undefined) return null;
  // A changed code file that still differs from the base but has no counted line (binary, or
  // only short lines) is not proved merged by lines.
  const code = (f) => !f.startsWith('.ptah/');
  const provedC = countedFiles(committed);
  const provedD = countedFiles(dirty);
  const unproved = new Set([
    ...(item.differentFiles ?? []).filter((f) => code(f) && !provedC.has(f)),
    ...(item.dirtyDifferent ?? []).filter((f) => !provedD.has(f)),
  ]).size;
  const zero = { added: 0, present: 0, removedOnBase: 0, newFiles: 0 };
  const total = Object.fromEntries(
    Object.keys(zero).map((k) => [k, (a ?? zero)[k] + (b ?? zero)[k]]),
  );
  return { total: { ...total, unproved }, dirty: b };
}

async function inspectRef(root, base, ref, pr, baseName) {
  const [ahead, behind, mb, ct] = await Promise.all([
    run('git', ['rev-list', '--count', `${base}..${ref}`], root),
    run('git', ['rev-list', '--count', `${ref}..${base}`], root),
    run('git', ['merge-base', base, ref], root),
    run('git', ['log', '-1', '--format=%ct', ref], root),
  ]);
  const item = {
    ref,
    baseRef: base,
    baseName,
    refUnknown: !ahead.ok || !ct.ok,
    mergeBase: mb.ok ? mb.out.trim() : null,
    ahead: ahead.ok ? Number(ahead.out.trim()) : 0,
    behind: behind.ok ? Number(behind.out.trim()) : null,
    lastChangeMs: ct.ok ? Number(ct.out.trim()) * 1000 : 0,
    files: [],
    filesChanged: 0,
    filesStillDifferent: 0,
  };
  if (item.ahead > 0 && mb.ok) {
    const d = await run(
      'git',
      ['diff', '--name-only', '-z', ...DIFF_SAFE, mb.out.trim(), ref],
      root,
    );
    if (!d.ok) item.refUnknown = true;
    item.files = d.ok ? nulList(d.out) : [];
    item.filesChanged = item.files.length;
    item.differentFiles = await filesStillDifferent(
      root,
      base,
      ref,
      item.files,
    );
    item.filesStillDifferent = item.differentFiles.length;
  }
  if (pr && pr !== 'unknown' && mergedInto(pr, baseName)) {
    // Merged means the head is part of the merged PR head; a later commit is open work.
    const inPr = pr.headRefOid
      ? await run(
          'git',
          ['merge-base', '--is-ancestor', ref, pr.headRefOid],
          root,
        )
      : { ok: false };
    item.commitsAfterMerge = !inPr.ok;
    if (item.commitsAfterMerge && pr.headRefOid) {
      const after = await run(
        'git',
        ['merge-base', '--is-ancestor', pr.headRefOid, ref],
        root,
      );
      // A squash merge leaves the PR's lines in mergeBase..ref; count only what came later.
      if (after.ok) item.shareFrom = pr.headRefOid;
    }
  }
  return item;
}

const chomp = (s) => s.replace(/\r?\n$/, '');

/**
 * Lists the worktrees and finds the main checkout. git lists the main worktree first, but for a
 * separate git dir it prints the git dir, and for a bare repository the bare folder: neither is
 * a work tree. Then the main checkout is the current top level when the current worktree is the
 * main one (its git dir is the common dir); otherwise it is unknown (null) and a listed path that
 * is no work tree reads "unknown". `root` is where git runs and what labels are relative to.
 */
async function findWorktrees(cwd) {
  const [gitDir, commonDir, top, wt] = await Promise.all([
    run('git', ['rev-parse', '--path-format=absolute', '--git-dir'], cwd),
    run(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      cwd,
    ),
    run('git', ['rev-parse', '--show-toplevel'], cwd),
    run('git', ['worktree', 'list', '--porcelain', '-z'], cwd),
  ]);
  if (!gitDir.ok || !commonDir.ok)
    throw new Error('not inside a git repository');
  if (!wt.ok) throw new Error('git could not list worktrees');
  // resolve(): git prints C:/x on Windows, node gives C:\x; compare one form only.
  const all = parseWorktrees(wt.out).map((w) => ({
    ...w,
    path: resolve(w.path),
  }));
  const toplevel = top.ok ? resolve(chomp(top.out)) : null;
  const first = all[0];
  let mainCheckout = null;
  if (first && !first.bare) {
    const firstTop = await run(
      'git',
      ['rev-parse', '--show-toplevel'],
      first.path,
    );
    if (firstTop.ok && resolve(chomp(firstTop.out)) === first.path)
      mainCheckout = first.path;
    else if (
      toplevel &&
      resolve(chomp(gitDir.out)) === resolve(chomp(commonDir.out))
    ) {
      mainCheckout = toplevel;
      first.path = toplevel;
    }
  }
  return {
    root: mainCheckout ?? toplevel ?? resolve(chomp(commonDir.out)),
    mainCheckout,
    worktrees: all.filter((w) => !w.bare),
  };
}

export async function collect(opts, cwd = process.cwd()) {
  const started = Date.now();
  const { root, mainCheckout, worktrees } = await findWorktrees(cwd);
  // Full ref names: a tag or an ambiguous short name must never stand in for the base branch.
  const localBase = `refs/heads/${opts.base}`;
  const baseOk = await run(
    'git',
    ['rev-parse', '--verify', '--quiet', `${localBase}^{commit}`],
    root,
  );
  if (!baseOk.ok) throw new Error(`base branch "${opts.base}" not found`);
  const [branchOut, ghOut, stashOut, shallowOut, upstream] = await Promise.all([
    run(
      'git',
      ['for-each-ref', '--format=%(refname:short)', 'refs/heads'],
      root,
    ),
    run(
      'gh',
      [
        'pr',
        'list',
        '--state',
        'all',
        '--limit',
        String(PR_LIMIT),
        '--json',
        'number,headRefName,headRefOid,state,mergedAt,baseRefName,isCrossRepository',
      ],
      root,
      GH_TIMEOUT_MS,
    ),
    run('git', ['stash', 'list', '--format=%gd'], root),
    run('git', ['rev-parse', '--is-shallow-repository'], root),
    run(
      'git',
      [
        'rev-parse',
        '--verify',
        '--quiet',
        `refs/remotes/origin/${opts.base}^{commit}`,
      ],
      root,
    ),
  ]);
  if (!branchOut.ok) throw new Error('git could not list branches');
  let prs = 'unknown';
  if (ghOut.ok) {
    try {
      prs = JSON.parse(ghOut.out);
    } catch {
      prs = 'unknown';
    }
  }
  // The main checkout is checked too: uncommitted files there, or local commits that are not
  // on origin, are open work as well.
  const live = liveWorktrees(
    [root, ...worktrees.filter((w) => !w.prunable).map((w) => w.path)],
    processCwds(),
  );
  const label = (p) => {
    if (opts.showPaths) return p;
    if (p === mainCheckout) return '(main checkout)';
    const rel = relative(root, p);
    if (rel === '') return '(current worktree)';
    return rel.startsWith('..') || resolve(root, rel) !== p
      ? '(outside the repository)'
      : rel;
  };

  const wtItems = await pool(worktrees, async (w) => {
    const ref = w.head ?? 'HEAD';
    const isRoot = w.path === mainCheckout;
    const pr = w.branch && !isRoot ? prForBranch(prs, w.branch) : null;
    // The main checkout and a checkout of the base branch are compared with origin, so unpushed
    // commits on local main stay open. Without origin/<base> that cannot be checked: unknown.
    const onBase = isRoot || w.branch === opts.base;
    const itemBase =
      onBase && upstream.ok ? `refs/remotes/origin/${opts.base}` : localBase;
    const base = {
      ...(await inspectRef(root, itemBase, ref, pr, opts.base)),
      upstreamMissing: onBase && !upstream.ok ? `origin/${opts.base}` : null,
    };
    if (w.prunable)
      return {
        kind: 'worktree',
        path: w.path,
        label: label(w.path),
        branch: w.branch,
        ...base,
        prunable: true,
        dirty: 0,
        dirtyStillDifferent: 0,
        codeFiles: base.files.filter((f) => !f.startsWith('.ptah/')).length,
        pr,
        live: false,
        tasks: [],
      };
    const st = await run(
      'git',
      // --no-renames: a rename is a delete plus an add, so the old path stays visible.
      ['status', '--porcelain=v1', '-z', '-uall', '--no-renames'],
      w.path,
      20_000,
    );
    const { tracked, untracked, staged } = st.ok
      ? parseStatus(st.out)
      : { tracked: [], untracked: [], staged: [] };
    const dirtyFiles = [...tracked, ...untracked];
    let newest = base.lastChangeMs;
    for (const f of dirtyFiles.slice(0, 500)) {
      try {
        newest = Math.max(newest, statSync(join(w.path, f)).mtimeMs);
      } catch {
        /* deleted file */
      }
    }
    const [dt, du] = await Promise.all([
      workStillDifferent(w.path, itemBase, tracked),
      workStillDifferent(w.path, itemBase, untracked),
    ]);
    const untrackedCode = du.filter((f) => !f.startsWith('.ptah/')).length;
    const codeFiles = new Set(
      [...base.files, ...dirtyFiles].filter((f) => !f.startsWith('.ptah/')),
    ).size;
    const tasks = [
      ...new Set(
        dirtyFiles
          .concat(
            base.ahead > 0 ? await changedTaskFiles(root, itemBase, ref) : [],
          )
          .map(taskIdOf)
          .filter(Boolean),
      ),
    ];
    return {
      kind: 'worktree',
      path: w.path,
      label: label(w.path),
      branch: w.branch,
      ...base,
      dirty: st.ok ? dirtyFiles.length : 0,
      statusUnknown: !st.ok,
      dirtyStillDifferent: new Set([...dt, ...du, ...staged]).size,
      dirtyDifferent: [...new Set([...dt, ...staged])].filter(
        (f) => !f.startsWith('.ptah/'),
      ),
      untrackedCode,
      codeFiles,
      lastChangeMs: newest,
      pr,
      live: live === null ? null : live.has(w.path),
      tasks,
    };
  });

  const inWorktree = new Set(worktrees.map((w) => w.branch).filter(Boolean));
  // The local base branch is listed only when no worktree holds it: it is compared with
  // origin/<base> (unknown without it), so its unpushed commits show up somewhere.
  const branches = lines(branchOut.out).filter((b) => !inWorktree.has(b));
  const brItems = await pool(branches, async (b) => {
    const isBase = b === opts.base;
    const pr = isBase ? null : prForBranch(prs, b);
    const itemBase =
      isBase && upstream.ok ? `refs/remotes/origin/${opts.base}` : localBase;
    const base = {
      ...(await inspectRef(root, itemBase, `refs/heads/${b}`, pr, opts.base)),
      upstreamMissing: isBase && !upstream.ok ? `origin/${opts.base}` : null,
    };
    const tasks =
      base.ahead > 0
        ? [
            ...new Set(
              (await changedTaskFiles(root, itemBase, `refs/heads/${b}`))
                .map(taskIdOf)
                .filter(Boolean),
            ),
          ]
        : [];
    return {
      kind: 'branch',
      path: null,
      label: '(branch without worktree)',
      branch: b,
      ...base,
      dirty: 0,
      dirtyStillDifferent: 0,
      codeFiles: base.files.filter((f) => !f.startsWith('.ptah/')).length,
      pr,
      live: false,
      tasks,
    };
  });

  const now = Date.now();
  const items = [...wtItems, ...brItems].map((i) => ({
    ...i,
    ...classify(i, now, opts.staleDays),
  }));
  const cache = new Map();
  await pool(
    items.filter((i) => i.state === 'no-owner'),
    async (i) => {
      const share = i.codeFiles > 0 ? await lineShare(root, i, cache) : null;
      i.lines = share?.total ?? null;
      i.dirtyLines = share?.dirty ?? null;
      Object.assign(i, refineByLines(i, opts.base));
    },
  );
  for (const i of items)
    Object.assign(i, replacementFor(i, items, prs, opts.base));
  const tasksOnBase = await readTasks(root, localBase);
  const taskStatus = new Map((tasksOnBase ?? []).map((t) => [t.id, t.status]));
  let commentsSkipped = 0;
  let commentsFailed = 0;
  const liveItems = items.filter(
    (i) => (i.state === 'owned' || i.state === 'recent') && i.branch,
  );
  await pool(
    items.filter((i) => i.state === 'no-owner'),
    async (i) => {
      let containedIn = null;
      for (const o of liveItems.filter(
        (x) => x !== i && x.tasks.some((t) => i.tasks.includes(t)),
      )) {
        if (
          (
            await run(
              'git',
              ['merge-base', '--is-ancestor', i.ref, o.ref],
              root,
            )
          ).ok
        ) {
          containedIn = o.branch;
          break;
        }
      }
      let replacedByPr = null;
      if (
        i.pr &&
        i.pr !== 'unknown' &&
        i.pr.state === 'CLOSED' &&
        Date.now() - started > COMMENT_BUDGET_MS
      )
        commentsSkipped++;
      else if (i.pr && i.pr !== 'unknown' && i.pr.state === 'CLOSED') {
        const c = await run(
          'gh',
          [
            'pr',
            'view',
            String(i.pr.number),
            '--json',
            'comments',
            '--jq',
            '.comments[-1].body // ""',
          ],
          root,
          GH_TIMEOUT_MS,
        );
        if (!c.ok) commentsFailed++;
        const n = c.ok ? replacementInComment(c.out) : null;
        if (
          n &&
          prs !== 'unknown' &&
          prs.some((p) => p.number === n && mergedInto(p, opts.base))
        )
          replacedByPr = n;
      }
      Object.assign(i, doneElsewhere(i, taskStatus, containedIn, replacedByPr));
    },
  );
  items.sort((a, b) => (a.lastChangeMs || 0) - (b.lastChangeMs || 0));
  const activeTasks = new Set(
    items
      .filter((i) => i.state === 'owned' || i.state === 'recent')
      .flatMap((i) => i.tasks),
  );
  const staleTasks = tasksOnBase?.filter(
    (t) =>
      t.status === 'in_progress' &&
      !activeTasks.has(t.id) &&
      !(Date.parse(t.updated) > now - opts.staleDays * DAY_MS),
  );
  return {
    checkedAt: new Date(now).toISOString(),
    ms: Date.now() - started,
    prs: prs === 'unknown' ? 'unknown' : prs.length >= PR_LIMIT ? 'cut' : 'ok',
    stashes: stashOut.ok ? lines(stashOut.out).length : 'unknown',
    shallow: shallowOut.ok ? shallowOut.out.trim() === 'true' : 'unknown',
    commentsSkipped,
    commentsFailed,
    live: live === null ? null : 'ok',
    items,
    staleTasks: staleTasks ?? 'unknown',
    unreadableTasks: (tasksOnBase ?? []).filter((t) => t.status === 'unknown'),
  };
}

async function changedTaskFiles(root, base, ref) {
  const r = await run(
    'git',
    [
      'diff',
      '--name-only',
      '-z',
      ...DIFF_SAFE,
      `${base}...${ref}`,
      '--',
      '.ptah/specs',
    ],
    root,
  );
  return r.ok ? nulList(r.out) : [];
}

export function taskIdOf(file) {
  const m = /^\.ptah\/specs\/([^/]+)\//.exec(file.split(sep).join('/'));
  return m ? m[1] : null;
}

/**
 * The carrier reader of the task board and the carrier checks, loaded on first use (it loads
 * ts-node). Null when it cannot load: the task list is then unknown, never empty.
 */
async function loadCarrierReader() {
  try {
    return (await import('./check-task-carrier-pr-gate.mjs')).parseTaskFile;
  } catch {
    return null;
  }
}

/**
 * One task carrier as { id, status, updated, title }, read by the same rules as the board: a
 * leading BOM, the case of the status and a comment after it do not matter. A carrier that the
 * reader refuses (or a missing or empty file) keeps its place with the status 'unknown' and the
 * reason, so it is never left out.
 */
export function taskFromCarrier(folder, text, parseTaskFile) {
  let result = null;
  try {
    result = parseTaskFile(folder, text ?? '');
  } catch {
    // The board reader never throws; a failure here is reported as unreadable below.
  }
  if (result?.kind === 'task')
    return {
      id: folder,
      status: result.task.status,
      updated: result.task.updated ?? null,
      title: result.task.title ?? '',
    };
  return {
    id: folder,
    status: 'unknown',
    updated: null,
    title: '',
    reason: result?.excluded?.reason ?? 'unreadable',
  };
}

/** Task carriers as committed on the base branch; null when git cannot read them. */
async function readTasks(root, base) {
  const ls = await run(
    'git',
    ['ls-tree', '-r', '-z', '--name-only', base, '--', '.ptah/specs'],
    root,
    20_000,
  );
  if (!ls.ok) return null;
  const files = nulList(ls.out).filter((f) =>
    /^\.ptah\/specs\/[^/]+\/task\.md$/.test(f),
  );
  const blobs = await catBlobs(
    root,
    files.map((f) => `${base}:${f}`),
  );
  if (!blobs) return null;
  const parseTaskFile = await loadCarrierReader();
  if (!parseTaskFile) return null;
  return files.map((f) =>
    taskFromCarrier(taskIdOf(f), blobs.get(`${base}:${f}`), parseTaskFile),
  );
}

/** Counts and limits only, as JSON: no branch, task, folder or path. */
export function toPublicJson(report) {
  return JSON.stringify(
    {
      checkedAt: report.checkedAt,
      counts: stateCounts(report),
      tasks: taskCount(report),
      prs: report.prs,
      notes: notes(report),
    },
    null,
    2,
  );
}

/** The one place that picks the output form; --public wins over every other option. */
export function output(report, opts) {
  if (opts.public)
    return opts.json ? toPublicJson(report) : renderPublic(report);
  return opts.json ? toJson(report, opts) : render(report, opts);
}

export function toJson(report, opts) {
  const strip = ({ path, ...rest }) =>
    opts.showPaths ? { path, ...rest } : rest;
  return JSON.stringify({ ...report, items: report.items.map(strip) }, null, 2);
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(
      `${e.message}\nUsage: npm run open-work -- [--stale-days N] [--base main] [--json] [--show-paths] [--all] [--public]`,
    );
    process.exit(2);
  }
  const report = await collect(opts);
  console.log(output(report, opts));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((e) => {
    console.error(`open-work check failed: ${e.message}`);
    process.exit(1);
  });
}
