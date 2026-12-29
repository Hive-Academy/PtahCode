import crossSpawn from 'cross-spawn';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';

// Same non-interactive, bounded gh invocation as GitHubPrStatusReader. Never
// use the live check rollup here: a successful retry can hide the first failure.
export type GithubApi = (endpoint: string) => Promise<unknown>;

export function githubApi(cwd: string, repo: string): GithubApi {
  return (endpoint) =>
    new Promise((resolve, reject) => {
      const child = crossSpawn(
        'gh',
        ['api', '--hostname', 'github.com', `repos/${repo}/${endpoint}`],
        {
          cwd,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: {
            ...process.env,
            GH_PROMPT_DISABLED: '1',
            GH_NO_UPDATE_NOTIFIER: '1',
            NO_COLOR: '1',
            GIT_TERMINAL_PROMPT: '0',
            GH_PAGER: 'cat',
          },
        },
      );
      const chunks: Buffer[] = [];
      let size = 0;
      const abort = () => {
        child.kill('SIGKILL');
        reject(new Error('gh api exceeded time or output limit'));
      };
      const timer = setTimeout(abort, 15_000);
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.stdout?.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) abort();
        else chunks.push(chunk);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) return reject(new Error('gh api failed'));
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (error) {
          reject(error);
        }
      });
    });
}

const count = z.number().int().nonnegative();
const timestamp = z
  .string()
  .transform((value) => Date.parse(value))
  .pipe(count);
const workflow = z.object({
  id: count,
  head_sha: z.string().min(1),
  run_attempt: count.min(1),
  run_started_at: timestamp.nullable(),
  created_at: timestamp,
  name: z.string().nullable(),
  event: z.string(),
  pull_requests: z.array(z.object({ number: count })),
});
const attempt = workflow
  .pick({ id: true, head_sha: true, run_attempt: true, run_started_at: true })
  .extend({
    status: z.string(),
    conclusion: z.string().nullable(),
    updated_at: timestamp.nullable(),
  });
const emptyCi = {
  firstCiCommit: null,
  firstCiResult: null,
  firstCiStartedAt: null,
  firstCiCompletedAt: null,
  firstCiContradictedAt: null,
};
type Run = z.infer<typeof workflow>;
type Attempt = z.infer<typeof attempt>;
function resultOf(value: Attempt) {
  if (value.status !== 'completed') return 'unknown';
  switch (value.conclusion) {
    case 'success':
      return 'pass';
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
    case 'action_required':
      return 'fail';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'unknown';
  }
}

async function readAttempt(api: GithubApi, run: Run, n: number) {
  const data = attempt.parse(await api(`actions/runs/${run.id}/attempts/${n}`));
  if (
    data.id !== run.id ||
    data.head_sha !== run.head_sha ||
    data.run_attempt !== n
  )
    throw new Error('Mismatched workflow attempt');
  return data;
}

export async function collectFirstCiResult(
  api: GithubApi,
  pr: number,
  branch: string,
) {
  const candidates: Run[] = [];
  const seen = new Set<number>();
  for (let page = 1; ; page++) {
    const data = z
      .object({ total_count: count, workflow_runs: z.array(workflow) })
      .parse(
        await api(
          `actions/runs?event=pull_request&branch=${encodeURIComponent(branch)}&per_page=100&page=${page}`,
        ),
      );
    for (const run of data.workflow_runs) {
      seen.add(run.id);
      if (run.name !== 'CI' || run.event !== 'pull_request') continue;
      // Accept a run only on GitHub's own explicit PR linkage. A branch name
      // can be reused across PRs (delete and recreate, or a new PR off the
      // same commits), so a run with no linkage that merely shares a head SHA
      // with one of this PR's own commits is not surely this PR's own run:
      // matching it that way risks attributing a different PR's CI result.
      // Unknown is acceptable here; a wrong attribution is not.
      if (run.pull_requests.some((p) => p.number === pr)) candidates.push(run);
    }
    if (seen.size === data.total_count) break;
    if (page >= 10 || data.workflow_runs.length < 100)
      throw new Error('Incomplete workflow history');
  }
  // The listing can reflect a rerun's start time. Compare original starts.
  const original = new Map<number, Attempt>();
  for (const run of candidates) {
    if (run.run_attempt > 1)
      original.set(run.id, await readAttempt(api, run, 1));
  }
  const start = (r: Run) =>
    (original.get(r.id) ?? r).run_started_at ?? r.created_at;
  const run = candidates.sort((a, b) => start(a) - start(b) || a.id - b.id)[0];
  if (!run) return emptyCi;
  const first = original.get(run.id) ?? (await readAttempt(api, run, 1));
  let contradicted: number | null = null;
  if (first.status === 'completed' && first.conclusion) {
    for (let n = 2; n <= run.run_attempt; n++) {
      const next = await readAttempt(api, run, n);
      if (
        next.status === 'completed' &&
        next.conclusion &&
        next.conclusion !== first.conclusion
      ) {
        contradicted = next.updated_at;
        break;
      }
    }
  }
  return {
    firstCiCommit: first.head_sha,
    firstCiResult: resultOf(first),
    firstCiStartedAt: first.run_started_at,
    firstCiCompletedAt: first.status === 'completed' ? first.updated_at : null,
    firstCiContradictedAt: contradicted,
  };
}

const file = z.object({
  filename: z.string().min(1),
  additions: count,
  deletions: count,
});
type FileChange = z.infer<typeof file>;
async function listPages<T>(
  api: GithubApi,
  endpoint: string,
  expected: number,
  schema: z.ZodType<T>,
) {
  const rows: T[] = [];
  for (let page = 1; rows.length < expected; page++) {
    const batch = z
      .array(schema)
      .parse(await api(`${endpoint}?per_page=100&page=${page}`));
    rows.push(...batch);
    if (batch.length < 100) break;
  }
  if (rows.length !== expected)
    throw new Error('Incomplete pull request history');
  return rows;
}

export async function collectPrFacts(
  api: GithubApi,
  pr: number,
  branch: string,
) {
  const path = `pulls/${pr}`;
  const metadata = z
    .object({
      merged: z.literal(true),
      number: z.literal(pr),
      head: z.object({ ref: z.literal(branch), sha: z.string() }),
      changed_files: count,
      commits: count,
    })
    .parse(await api(path));
  // degradation-audit: optional-capability — the exact changed-files list from GitHub is best-effort evidence; a failed or inconsistent page fetch leaves it unknown, never guessed.
  const files =
    metadata.changed_files > 3000
      ? null
      : await listPages(api, `${path}/files`, metadata.changed_files, file)
          .then((rows) =>
            new Set(rows.map((f) => f.filename)).size === rows.length
              ? rows
              : null,
          )
          .catch(() => null);
  const ci = await (async () => {
    // GitHub's "list commits on a pull request" endpoint returns at most 250 commits no
    // matter how it is paged, so a merged PR past that can never pass the exact-count check
    // below. Skip the pager for it: collectFirstCiResult matches only on GitHub's own
    // explicit `pull_requests` linkage, which needs no commit history.
    if (metadata.commits > 250) return collectFirstCiResult(api, pr, branch);
    const commits = await listPages(
      api,
      `${path}/commits`,
      metadata.commits,
      z.object({ sha: z.string() }),
    );
    const heads = new Set(commits.map((c) => c.sha));
    if (heads.size !== metadata.commits || !heads.has(metadata.head.sha))
      return emptyCi;
    return collectFirstCiResult(api, pr, branch);
  })().catch(() => emptyCi);
  return { files, ci };
}

const codeExtension =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|cs|java|kt|rs|php|rb|cpp|c|h|hpp|scss|css|html|sh|sql|json|yml|yaml)$/i;
const excluded =
  /(?:^|\/)(?:(?:node_modules|dist|build|\.nx|coverage|\.ptah)\/|(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$)/;

type RunFiles = {
  started: number | null;
  ended: number;
  paths: readonly string[] | null;
  overlapped: boolean | null;
};
export function changeFacts(files: FileChange[] | null, runs: RunFiles[]) {
  const touched = new Map<string, RunFiles[]>();
  // A run whose own worktree overlapped another lane's (or might have,
  // overlapped unknown) can report paths touched by that other run. Any
  // conclusion drawn by comparing paths across runs, including rework, is
  // then unreliable too.
  let uncertain =
    !runs.length || runs.some((r) => r.paths === null || r.overlapped !== false);
  let repeated = false;
  for (const run of runs) {
    for (const path of new Set(run.paths)) {
      const prior = touched.get(path) ?? [];
      for (const other of prior) {
        // A shared path can come from another lane's overlapping worktree,
        // not from this lane revisiting its own work. Only a pair of runs
        // that are each known clean (overlapped === false) can establish a
        // real repeat; the global `uncertain` check above already covers
        // every other case.
        if (run.overlapped !== false || other.overlapped !== false) continue;
        if (
          (run.started !== null && other.ended < run.started) ||
          (other.started !== null && run.ended < other.started)
        )
          repeated = true;
        else uncertain = true;
      }
      prior.push(run);
      touched.set(path, prior);
    }
  }
  const code = files?.filter(
    (f) => codeExtension.test(f.filename) && !excluded.test(f.filename),
  );
  return {
    filesChanged: files?.length ?? null,
    linesChanged:
      files?.reduce((sum, f) => sum + f.additions + f.deletions, 0) ?? null,
    unclaimedShare:
      code?.length &&
      runs.length &&
      runs.every((r) => r.paths !== null && r.overlapped === false)
        ? code.filter((f) => !touched.has(f.filename)).length / code.length
        : null,
    // Analysis only. Even an entirely normal sequential batch can trigger
    // rework. Revisiting a file is not by itself a sign of a mistake.
    rework: repeated ? 1 : uncertain ? null : 0,
  };
}

export interface PrScope {
  taskId: string;
  mainRoot: string;
  worktreePath: string;
  sessionIds: readonly string[];
  prKey: string;
}

type Outcome = {
  run_id: string;
  task_id: string | null;
  workspace_root: string | null;
  parent_session_id: string | null;
  subagent_session_id: string | null;
  phase_kind: string | null;
  pr_key: string | null;
  started_at: number | null;
  ended_at: number;
  first_ci_result: string | null;
  first_ci_commit: string | null;
  first_ci_started_at: number | null;
  first_ci_completed_at: number | null;
  first_ci_contradicted_at: number | null;
  overlapped: number | null;
};

function normalized(path: string) {
  const value = path.replaceAll('\\', '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function scopedRuns(db: SqliteDatabase, scope: PrScope) {
  const root = normalized(scope.worktreePath);
  const main = normalized(scope.mainRoot);
  if (!root || !main || root === main) return [];
  const sessions = new Set(scope.sessionIds);
  const rows = db
    .prepare(
      `SELECT run_id, task_id, workspace_root, parent_session_id,
    subagent_session_id, phase_kind, pr_key, started_at, ended_at, first_ci_result,
    first_ci_commit, first_ci_started_at, first_ci_completed_at, first_ci_contradicted_at,
    overlapped
    FROM lane_outcome_records
    WHERE pr_key = ? OR task_id = ?
      OR parent_session_id IN (SELECT value FROM json_each(?))
      OR subagent_session_id IN (SELECT value FROM json_each(?))
      OR lower(replace(workspace_root, char(92), '/')) = lower(?)
      OR instr(lower(replace(workspace_root, char(92), '/')), lower(?)) = 1`,
    )
    .all(
      scope.prKey,
      scope.taskId,
      JSON.stringify(scope.sessionIds),
      JSON.stringify(scope.sessionIds),
      root,
      // A bare prefix would match "/work/task-2" against root "/work/task": require
      // the path separator boundary the JS `inside` check below already enforces.
      `${root}/`,
    ) as Outcome[];
  const selected: Outcome[] = [];
  for (const row of rows) {
    const path = normalized(row.workspace_root ?? '');
    const inside = path === root || path.startsWith(root + '/');
    // normalized() never resolves `.`/`..`: a stored root like `${root}/../x`
    // would lexically pass as inside while actually escaping it. Treat the
    // whole scope as unknown rather than trust an unresolved path.
    if (inside && path.split('/').some((segment) => segment === '.' || segment === '..')) {
      return [];
    }
    const session =
      sessions.has(row.parent_session_id ?? '') ||
      sessions.has(row.subagent_session_id ?? '');
    const task = row.task_id === scope.taskId;
    if (row.pr_key === scope.prKey) {
      selected.push(row);
      continue;
    }
    if (!inside) {
      // A basename match in another repository is unrelated. A sibling
      // in this repository without a verified worktree is ambiguous.
      if (
        session ||
        (task && (!path || path === main || path.startsWith(main + '/')))
      )
        return [];
      continue;
    }
    if (
      row.pr_key !== null ||
      (row.task_id !== null && !task) ||
      (!task && !session)
    )
      return [];
    selected.push(row);
  }
  return selected;
}

export function scopedRunIds(db: SqliteDatabase, scope: PrScope) {
  return scopedRuns(db, scope).map((row) => row.run_id);
}

// Batch C's saveChanges publishes by atomic rename. Read outside SQLite's
// transaction and check the embedded ID as well as the SHA-256 filename.
export async function readRunPaths(storage: string, runId: string) {
  const key = createHash('sha256').update(runId).digest('hex');
  try {
    const raw = await readFile(
      join(storage, 'lane-run-changes', key + '.json'),
      'utf8',
    );
    const changes = z
      .object({
        runId: z.literal(runId),
        source: z.literal('git'),
        paths: z.array(z.string().min(1)),
        filesChanged: count,
        // A real Git capture can still have an unknown line count (binary, oversized, or an
        // edit-distance product too large to bound). That must not discard the known path list.
        linesChanged: count.nullable(),
      })
      .parse(JSON.parse(raw));
    return changes.paths.length === changes.filesChanged ? changes.paths : null;
  } catch {
    // degradation-audit: optional-capability — absent, malformed and non-Git evidence are all unknown, never empty.
    return null;
  }
}

type PrFacts = Awaited<ReturnType<typeof collectPrFacts>>;
export function writePrFacts(
  db: SqliteDatabase,
  scope: PrScope,
  facts: PrFacts,
  readPaths: (runId: string) => readonly string[] | null,
  expectedIds?: ReadonlySet<string>,
) {
  // Re-enumerate without the recent-query cap under the same transaction
  // as the writes. Reconciliation may discover late inserts after a retry.
  return db.transaction(() => {
    const rows = scopedRuns(db, scope);
    if (!rows.length) return false;
    if (
      expectedIds &&
      (rows.length !== expectedIds.size ||
        rows.some((row) => !expectedIds.has(row.run_id)))
    )
      return false;
    const implementing = rows.filter((row) => row.phase_kind === 'implement');
    const changes = changeFacts(
      facts.files,
      implementing.map((row) => ({
        started: row.started_at,
        ended: row.ended_at,
        paths: readPaths(row.run_id),
        overlapped: row.overlapped === 1 ? true : row.overlapped === 0 ? false : null,
      })),
    );
    // Preserve a previously frozen observation on retries, including an
    // unfinished attempt, and copy it to any late siblings.
    const existing = rows.find((row) => row.first_ci_result !== null);
    const ci = existing
      ? [
          existing.first_ci_commit,
          existing.first_ci_result,
          existing.first_ci_started_at,
          existing.first_ci_completed_at,
          existing.first_ci_contradicted_at,
        ]
      : [
          facts.ci.firstCiCommit,
          facts.ci.firstCiResult,
          facts.ci.firstCiStartedAt,
          facts.ci.firstCiCompletedAt,
          facts.ci.firstCiContradictedAt,
        ];
    for (const row of rows) {
      const prior = [
        row.first_ci_commit,
        row.first_ci_result,
        row.first_ci_started_at,
        row.first_ci_completed_at,
        row.first_ci_contradicted_at,
      ];
      if (prior.some((v) => v !== null) && prior.some((v, i) => v !== ci[i]))
        return false;
    }
    const write =
      db.prepare(`UPDATE lane_outcome_records SET pr_key=?, unclaimed_share=?,
      files_changed=?, lines_changed=?, rework=?, updated_at=? WHERE run_id=?`);
    const freeze =
      db.prepare(`UPDATE lane_outcome_records SET first_ci_commit=?,first_ci_result=?,
      first_ci_started_at=?,first_ci_completed_at=?,first_ci_contradicted_at=?
      WHERE run_id=? AND first_ci_result IS NULL AND first_ci_commit IS NULL
        AND first_ci_started_at IS NULL AND first_ci_completed_at IS NULL AND first_ci_contradicted_at IS NULL`);
    const now = Date.now();
    for (const row of rows) {
      if (
        write.run(
          scope.prKey,
          changes.unclaimedShare,
          changes.filesChanged,
          changes.linesChanged,
          changes.rework,
          now,
          row.run_id,
        ).changes !== 1
      )
        throw new Error('Missing outcome');
      if (
        ci[1] !== null &&
        row.first_ci_result === null &&
        freeze.run(...ci, row.run_id).changes !== 1
      )
        throw new Error('CI already recorded');
    }
    return true;
  })();
}

/** Enrich a linked, merged PR after draining pending lane captures and writes. */
export async function backfillPrFacts(
  db: SqliteDatabase,
  storage: string,
  scope: PrScope & { repo: string; prNumber: number; branch: string },
  drain: () => Promise<boolean>,
  api: GithubApi = githubApi(scope.mainRoot, scope.repo),
  log: (reason: string) => void = () => undefined,
) {
  if (!(await drain())) return log('lane writes did not drain in time');
  if (!scopedRunIds(db, scope).length) return log('no lane run is linked to this PR yet');
  const facts = await collectPrFacts(api, scope.prNumber, scope.branch);
  if (!(await drain())) return log('lane writes did not drain after reading GitHub facts');
  const ids = scopedRunIds(db, scope);
  const paths = new Map(
    await Promise.all(
      ids.map(async (id) => [id, await readRunPaths(storage, id)] as const),
    ),
  );
  if (!(await drain())) return log('lane writes did not drain after reading changed-file paths');
  if (!writePrFacts(db, scope, facts, (id) => paths.get(id) ?? null, new Set(ids)))
    return log('the run set changed while evidence was being read');
}
