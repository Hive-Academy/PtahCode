#!/usr/bin/env node
// Read-only check: which open work (worktrees, branches, in-progress tasks) has no owner and
// no recent change. Every fact is computed from git, the GitHub CLI and task files; nothing is
// typed by an agent and nothing is written. Network errors give "unknown", never "fine".
//
// Run: npm run open-work -- [--stale-days N] [--base main] [--json] [--show-paths] [--all] [--public]
//   --json        machine output (paths only with --show-paths)
//   --show-paths  print absolute worktree paths (private: do not paste them in public text)
//   --all         also list items that look owned, recent or merged
//   --public      counts only: no branch, task or folder names (safe to paste in public text)
import { execFile, spawn } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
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
const GIT_ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0',
  GH_PROMPT_DISABLED: '1',
};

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

/** Parses `git worktree list --porcelain`. */
export function parseWorktrees(text) {
  const out = [];
  let cur = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = {
        path: line.slice(9),
        head: null,
        branch: null,
        detached: false,
        prunable: false,
      };
      out.push(cur);
    } else if (!cur) continue;
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch '))
      cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === 'detached') cur.detached = true;
    else if (line.startsWith('prunable')) cur.prunable = true;
  }
  return out;
}

/** Parses `git status --porcelain=v1 -z -uall` into { tracked, untracked } path lists. */
export function parseStatus(text) {
  const tracked = [];
  const untracked = [];
  const parts = text.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    const code = p.slice(0, 2);
    const file = p.slice(3);
    if (code === '??') untracked.push(file);
    else tracked.push(file);
    if (code[0] === 'R' || code[0] === 'C') i++; // skip the rename source
  }
  return { tracked, untracked };
}

/** Reads `key: value` scalars from a YAML frontmatter block. */
export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (kv && kv[2] !== '' && !kv[2].startsWith('>'))
      out[kv[1]] = kv[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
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

function processCwds() {
  try {
    const cwds = [];
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
      try {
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
  const open = item.ahead > 0 || item.dirty > 0 || item.statusUnknown === true;
  if (!open)
    return {
      state: 'nothing-open',
      reason: 'no unmerged commit, no uncommitted file',
    };
  if (item.statusUnknown && item.live !== true)
    return {
      state: 'no-owner',
      reason: 'git status failed, so uncommitted files are unknown',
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
    item.pr.state === 'MERGED' &&
    !item.commitsAfterMerge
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

/**
 * Counts added code lines (trimmed, at least MIN_LINE characters, outside .ptah/) and how many
 * of them exist verbatim in the same file on the base branch. `baseLines(file)` returns a Set,
 * or null when the file does not exist there. This proves "merged in another form" by content:
 * patch ids (git cherry) miss reworked or squashed changes.
 */
export function addedLineShare(patch, baseLines) {
  let file = null;
  let added = 0;
  let present = 0;
  const newFiles = new Set();
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line.startsWith('+++ b/') ? line.slice(6) : null;
      continue;
    }
    if (!file || file.startsWith('.ptah/') || !line.startsWith('+')) continue;
    const text = line.slice(1).trim();
    if (text.length < MIN_LINE) continue;
    added++;
    const lines = baseLines(file);
    if (lines === null) newFiles.add(file);
    else if (lines.has(text)) present++;
  }
  return { added, present, newFiles: newFiles.size };
}

/** Name stem of a branch: drops a rework suffix such as -2, -v2, -pr, -pr1, -local or -main. */
export function branchStem(branch) {
  let b = branch ?? '';
  for (let prev = ''; prev !== b;) {
    prev = b;
    b = b.replace(/-(v?\d+|pr\d*|local|main|final)$/, '');
  }
  return b;
}

/** A newer branch with the same stem that merged or is live suggests a rework replaced this one. */
export function replacementFor(item, others, prs) {
  if (item.state !== 'no-owner' || !item.branch) return {};
  const stem = branchStem(item.branch);
  const live = others.find(
    (o) =>
      o.branch &&
      o.branch !== item.branch &&
      branchStem(o.branch) === stem &&
      (o.state === 'owned' || o.state === 'recent'),
  );
  const merged =
    prs === 'unknown'
      ? null
      : prs.find(
          (p) =>
            p.state === 'MERGED' &&
            p.headRefName !== item.branch &&
            branchStem(p.headRefName) === stem,
        );
  if (!live && !merged) return {};
  const by = merged
    ? `#${merged.number} (${merged.headRefName}) merged`
    : `${live.branch} is ${live.state}`;
  return { state: 'likely-replaced', reason: `${by}; ${item.reason}` };
}

/** Sharpens a "no-owner" verdict with the line share: likely merged, only task files, or real work. */
export function refineByLines(item, base) {
  if (item.state !== 'no-owner' || !item.lines) return {};
  const { added, present } = item.lines;
  const untracked = item.untrackedCode ?? 0;
  if (added === 0 && untracked === 0)
    return {
      state: 'no-code',
      reason: `${item.reason}; only task or scratch files changed`,
    };
  const pct = added ? Math.round((100 * present) / added) : 0;
  const newFiles = item.lines.newFiles ?? 0;
  if (
    added > 0 &&
    present / added >= LIKELY_MERGED_SHARE &&
    untracked === 0 &&
    newFiles === 0
  )
    return {
      state: 'likely-merged',
      reason: `${pct}% of ${added} added lines are already on ${base}; ${item.reason}`,
    };
  return {
    reason: `${item.reason}; ${pct}% of ${added} added lines on ${base}${newFiles ? `, ${newFiles} files that ${base} does not have` : ''}${untracked ? `, ${untracked} new untracked files` : ''}`,
  };
}

/**
 * Signs that the job of an unowned item is done elsewhere, computed from the source: every task
 * the item touches is `done` on the base, or the item's head is inside a live branch that
 * works on the same task.
 */
export function doneElsewhere(item, taskStatus, containedIn, replacedByPr) {
  if (item.state !== 'no-owner') return {};
  if (replacedByPr)
    return {
      state: 'likely-replaced',
      reason: `its closed PR names #${replacedByPr} as the replacement, and #${replacedByPr} merged; ${item.reason}`,
    };
  if (containedIn)
    return {
      state: 'likely-replaced',
      reason: `its head is inside the live branch ${containedIn}; ${item.reason}`,
    };
  // Files or lines that the base does not have keep the item open even when its tasks are done.
  if ((item.lines?.newFiles ?? 0) > 0 || (item.untrackedCode ?? 0) > 0)
    return {};
  const ids = item.tasks.filter((t) => taskStatus.has(t));
  if (
    ids.length &&
    ids.length === item.tasks.length &&
    ids.every((t) => taskStatus.get(t) === 'done')
  )
    return {
      state: 'likely-replaced',
      reason: `its tasks are done on the base (${ids.slice(0, 3).join(', ')}); ${item.reason}`,
    };
  return {};
}

/** The PR number that a closing comment names as the replacement, or null. */
export function replacementInComment(text) {
  const m =
    /(?:replaced|superseded) by #(\d+)|in favou?r of #(\d+)|(?:remov(?:e|ed)|retir(?:e|ed))[^.\n]{0,80}\(#(\d+)\)/i.exec(
      text ?? '',
    );
  return m ? Number(m[1] ?? m[2] ?? m[3]) : null;
}

export function formatAge(days) {
  if (!Number.isFinite(days)) return 'unknown time';
  if (days < 1) return `${Math.max(1, Math.round(days * 24))} h`;
  return `${Math.round(days)} d`;
}

/** Picks the PR for a branch: an open one first, else the newest. */
export function prForBranch(prs, branch) {
  if (prs === 'unknown') return 'unknown';
  const mine = prs.filter((p) => p.headRefName === branch);
  if (mine.length === 0) return null;
  return (
    mine.find((p) => p.state === 'OPEN') ??
    mine.sort((a, b) => b.number - a.number)[0]
  );
}

/** Counts only, for public text: no branch, task or folder names. */
export function renderPublic(report) {
  const counts = {};
  for (const i of report.items) counts[i.state] = (counts[i.state] ?? 0) + 1;
  return [
    `Open work without an owner: ${counts['no-owner'] ?? 0} worktrees or branches, ${report.staleTasks.length} tasks.`,
    `Counts: ${
      Object.entries(counts)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ') || 'none'
    }.`,
    `PR state: ${report.prs}. Checked ${report.checkedAt}. Read-only; nothing was changed.`,
  ].join('\n');
}

export function render(report, opts) {
  if (opts.public) return renderPublic(report);
  const lines = [];
  const flagged = report.items.filter((i) => i.state === 'no-owner');
  const likely = report.items.filter((i) => i.state === 'likely-merged');
  const noCode = report.items.filter((i) => i.state === 'no-code');
  const replaced = report.items.filter((i) => i.state === 'likely-replaced');
  const tasks = report.staleTasks;
  lines.push(
    `Open work without an owner: ${flagged.length} worktrees or branches, ${tasks.length} tasks ` +
      `(no change for ${opts.staleDays} d or more). ${likely.length + replaced.length + noCode.length} more look merged, replaced or hold only task files.`,
  );
  if (report.prs === 'cut')
    lines.push(
      `PR list cut at ${PR_LIMIT} rows; branches of older PRs may show as open.`,
    );
  if (report.commentsSkipped)
    lines.push(
      `${report.commentsSkipped} closing comments were not read (time budget); those items may be replaced.`,
    );
  if (report.stashes)
    lines.push(`${report.stashes} stash entries exist; they are not checked.`);
  if (report.prs === 'unknown')
    lines.push(
      'PR state: unknown (GitHub CLI failed); merged PRs are not excluded.',
    );
  if (report.live === null)
    lines.push(
      'Owner check: unknown on this platform (no /proc); treat the list as a superset.',
    );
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
  group(
    'Unknown: git failed, check by hand:',
    report.items.filter((i) => i.state === 'unknown'),
  );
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
  const counts = {};
  for (const i of report.items) counts[i.state] = (counts[i.state] ?? 0) + 1;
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
      args,
      {
        cwd,
        env: GIT_ENV,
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

async function filesStillDifferent(cwd, base, ref, files) {
  if (files.length === 0) return 0;
  const r = await run(
    'git',
    ['diff', '--name-only', base, ...(ref ? [ref] : []), '--', ...files],
    cwd,
  );
  return r.ok ? lines(r.out).length : files.length;
}

async function untrackedStillDifferent(cwd, base, files) {
  if (files.length === 0) return [];
  const [h, t] = await Promise.all([
    run('git', ['hash-object', '--', ...files], cwd),
    run('git', ['ls-tree', base, '--', ...files], cwd),
  ]);
  if (!h.ok || !t.ok) return files;
  const onBase = new Map(
    lines(t.out).map((l) => [l.split('\t')[1], l.split(' ')[2]]),
  );
  const hashes = lines(h.out);
  return files.filter((f, i) => onBase.get(f) !== hashes[i]);
}

/** Reads files of the base branch with one `git cat-file --batch`; null = not on the base. */
function readBaseFiles(root, base, files, cache) {
  const wanted = files.filter((f) => !cache.has(f) && !f.includes('\n'));
  if (wanted.length === 0) return Promise.resolve();
  return new Promise((done) => {
    const chunks = [];
    const p = spawn('git', ['cat-file', '--batch'], {
      cwd: root,
      env: GIT_ENV,
    });
    const timer = setTimeout(() => p.kill(), GIT_TIMEOUT_MS);
    p.stdout.on('data', (c) => chunks.push(c));
    p.stdin.on('error', () => {
      /* git ended before it read all names; the missing files stay unread */
    });
    p.on('error', () => {
      clearTimeout(timer);
      done();
    });
    p.on('close', () => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      let pos = 0;
      for (const f of wanted) {
        const nl = buf.indexOf(10, pos);
        if (nl < 0) break;
        const m = /^\S+ (\S+) (\d+)$/.exec(buf.toString('utf8', pos, nl));
        pos = nl + 1;
        if (!m) {
          cache.set(f, null);
          continue;
        }
        const size = Number(m[2]);
        cache.set(
          f,
          m[1] === 'blob'
            ? new Set(
                buf
                  .toString('utf8', pos, pos + size)
                  .split('\n')
                  .map((l) => l.trim()),
              )
            : null,
        );
        pos += size + 1;
      }
      done();
    });
    p.stdin.end(wanted.map((f) => `${base}:${f}`).join('\n') + '\n');
  });
}

const patchFiles = (patch) =>
  [...patch.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]);

async function lineShare(root, base, item, cache) {
  const patches = [];
  if (item.ahead > 0 && item.mergeBase) {
    const d = await run(
      'git',
      ['diff', '-U0', '--no-color', '--no-ext-diff', item.mergeBase, item.ref],
      root,
      20_000,
    );
    if (!d.ok) return null;
    patches.push(d.out);
  }
  if (item.kind === 'worktree' && item.dirty > 0) {
    const d = await run(
      'git',
      ['diff', '-U0', '--no-color', '--no-ext-diff', 'HEAD'],
      item.path,
      20_000,
    );
    if (!d.ok) return null;
    patches.push(d.out);
  }
  const all = patches.join('\n');
  await readBaseFiles(root, base, [...new Set(patchFiles(all))], cache);
  return addedLineShare(all, (f) => cache.get(f) ?? null);
}

async function inspectRef(root, base, ref, pr) {
  const [ahead, behind, mb, ct] = await Promise.all([
    run('git', ['rev-list', '--count', `${base}..${ref}`], root),
    run('git', ['rev-list', '--count', `${ref}..${base}`], root),
    run('git', ['merge-base', base, ref], root),
    run('git', ['log', '-1', '--format=%ct', ref], root),
  ]);
  const item = {
    ref,
    refUnknown: !ahead.ok || !ct.ok,
    mergeBase: mb.ok ? mb.out.trim() : null,
    ahead: ahead.ok ? Number(ahead.out.trim()) : 0,
    behind: behind.ok ? Number(behind.out.trim()) : null,
    lastChangeMs: ct.ok ? Number(ct.out.trim()) * 1000 : 0,
    filesChanged: 0,
    filesStillDifferent: 0,
  };
  if (item.ahead > 0 && mb.ok) {
    const d = await run(
      'git',
      ['diff', '--name-only', mb.out.trim(), ref],
      root,
    );
    const files = d.ok ? lines(d.out) : [];
    item.filesChanged = files.length;
    item.filesStillDifferent = await filesStillDifferent(
      root,
      base,
      ref,
      files,
    );
  }
  if (pr && pr !== 'unknown' && pr.state === 'MERGED') {
    // Merged means the head is part of the merged PR head; a later commit is open work.
    const inPr = pr.headRefOid
      ? await run(
          'git',
          ['merge-base', '--is-ancestor', ref, pr.headRefOid],
          root,
        )
      : { ok: false };
    item.commitsAfterMerge = !inPr.ok;
  }
  return item;
}

export async function collect(opts, cwd = process.cwd()) {
  const started = Date.now();
  const common = await run(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    cwd,
  );
  if (!common.ok) throw new Error('not inside a git repository');
  const root = resolve(common.out.trim(), '..');
  const baseOk = await run(
    'git',
    ['rev-parse', '--verify', '--quiet', `${opts.base}^{commit}`],
    root,
  );
  if (!baseOk.ok) throw new Error(`base branch "${opts.base}" not found`);
  const [wtOut, branchOut, ghOut, stashOut, upstream] = await Promise.all([
    run('git', ['worktree', 'list', '--porcelain'], root),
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
        'number,headRefName,headRefOid,state,mergedAt',
      ],
      root,
      GH_TIMEOUT_MS,
    ),
    run('git', ['stash', 'list', '--format=%gd'], root),
    run(
      'git',
      ['rev-parse', '--verify', '--quiet', `origin/${opts.base}^{commit}`],
      root,
    ),
  ]);
  if (!wtOut.ok || !branchOut.ok)
    throw new Error('git could not list worktrees or branches');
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
  const worktrees = parseWorktrees(wtOut.out).filter((w) => !w.prunable);
  const live = liveWorktrees(
    [root, ...worktrees.map((w) => w.path)],
    processCwds(),
  );
  const label = (p) => {
    if (opts.showPaths) return p;
    if (p === root) return '(main checkout)';
    const rel = relative(root, p);
    return rel.startsWith('..') || resolve(root, rel) !== p
      ? '(outside the repository)'
      : rel;
  };

  const wtItems = await pool(worktrees, async (w) => {
    const ref = w.head ?? 'HEAD';
    const isRoot = w.path === root;
    const pr = w.branch && !isRoot ? prForBranch(prs, w.branch) : null;
    const base = await inspectRef(
      root,
      isRoot && upstream.ok ? `origin/${opts.base}` : opts.base,
      ref,
      pr,
    );
    const st = await run(
      'git',
      ['status', '--porcelain=v1', '-z', '-uall'],
      w.path,
      20_000,
    );
    const { tracked, untracked } = st.ok
      ? parseStatus(st.out)
      : { tracked: [], untracked: [] };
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
      filesStillDifferent(w.path, opts.base, null, tracked),
      untrackedStillDifferent(w.path, opts.base, untracked),
    ]);
    const untrackedCode = du.filter((f) => !f.startsWith('.ptah/')).length;
    const tasks = [
      ...new Set(
        dirtyFiles
          .concat(
            base.ahead > 0 ? await changedTaskFiles(root, opts.base, ref) : [],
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
      dirtyStillDifferent: dt + du.length,
      untrackedCode,
      lastChangeMs: newest,
      pr,
      live: live === null ? null : live.has(w.path),
      tasks,
    };
  });

  const inWorktree = new Set(worktrees.map((w) => w.branch).filter(Boolean));
  const branches = lines(branchOut.out).filter(
    (b) => b !== opts.base && !inWorktree.has(b),
  );
  const brItems = await pool(branches, async (b) => {
    const pr = prForBranch(prs, b);
    const base = await inspectRef(root, opts.base, `refs/heads/${b}`, pr);
    const tasks =
      base.ahead > 0
        ? [
            ...new Set(
              (await changedTaskFiles(root, opts.base, `refs/heads/${b}`))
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
    items.filter((i) => i.state === 'no-owner' && !i.statusUnknown),
    async (i) => {
      i.lines = await lineShare(root, opts.base, i, cache);
      Object.assign(i, refineByLines(i, opts.base));
    },
  );
  for (const i of items) Object.assign(i, replacementFor(i, items, prs));
  const tasksOnBase = readTasks(root);
  const taskStatus = new Map(tasksOnBase.map((t) => [t.id, t.status]));
  let commentsSkipped = 0;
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
        const n = c.ok ? replacementInComment(c.out) : null;
        if (
          n &&
          prs !== 'unknown' &&
          prs.some((p) => p.number === n && p.state === 'MERGED')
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
  const staleTasks = tasksOnBase.filter(
    (t) =>
      t.status === 'in_progress' &&
      !activeTasks.has(t.id) &&
      !(Date.parse(t.updated) > now - opts.staleDays * DAY_MS),
  );
  return {
    checkedAt: new Date(now).toISOString(),
    ms: Date.now() - started,
    prs: prs === 'unknown' ? 'unknown' : prs.length >= PR_LIMIT ? 'cut' : 'ok',
    stashes: stashOut.ok ? lines(stashOut.out).length : null,
    commentsSkipped,
    live: live === null ? null : 'ok',
    items,
    staleTasks,
  };
}

async function changedTaskFiles(root, base, ref) {
  const r = await run(
    'git',
    ['diff', '--name-only', `${base}...${ref}`, '--', '.ptah/specs'],
    root,
  );
  return r.ok ? lines(r.out) : [];
}

export function taskIdOf(file) {
  const m = /^\.ptah\/specs\/([^/]+)\//.exec(file.split(sep).join('/'));
  return m ? m[1] : null;
}

function readTasks(root) {
  const dir = join(root, '.ptah', 'specs');
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    try {
      const fm = parseFrontmatter(
        readFileSync(join(dir, n, 'task.md'), 'utf8'),
      );
      out.push({
        id: fm.id ?? n,
        status: fm.status,
        updated: fm.updated ?? null,
        title: fm.title ?? '',
      });
    } catch {
      /* folder without task.md */
    }
  }
  return out;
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
  console.log(opts.json ? toJson(report, opts) : render(report, opts));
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
