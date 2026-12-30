// Low-disk warning for scripts/verify.mjs. It only reports: it never fails,
// blocks or deletes. Above the threshold it reads the free space only. Below it,
// it lists the largest known caches without walking any directory.
//
// Only below the threshold, the Nx cache database is opened with SQLite in
// read-only mode. The database uses WAL mode, so this open can still create
// `-shm` and `-wal` sidecar files next to it.
//
//   PTAH_VERIFY_MIN_FREE_DISK_GB    warning threshold (default 10)
//   PTAH_VERIFY_FAKE_FREE_DISK_GB   fake free space, for tests

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import jestCache from './jest-cache.cjs';
import { formatGb } from './verify-lock.mjs';

const require = createRequire(import.meta.url);
const GB = 1024 ** 3;
const DEFAULT_MIN_FREE_DISK_GB = 10;
const ATTEMPT_BYTES = 2.8 * GB;

function envGb(env, name) {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value * GB : null;
}

/** Lowest free space at the home, repository and Jest cache folders. */
export function freeDisk({
  env = process.env,
  repoRoot,
  home,
  statfs = fs.statfsSync,
}) {
  const fake = envGb(env, 'PTAH_VERIFY_FAKE_FREE_DISK_GB');
  if (fake !== null) return fake;
  const free = [];
  for (const folder of [
    () => home ?? os.homedir(),
    () => repoRoot,
    () => jestCache.cacheRoot(env),
  ]) {
    try {
      const { bavail, bsize } = statfs(folder());
      if (Number.isFinite(bavail * bsize)) free.push(bavail * bsize);
    } catch {
      continue;
    }
  }
  return free.length ? Math.min(...free) : undefined;
}

export function jestSize({ env = process.env } = {}) {
  const { bytes, unmeasured } = jestCache.recordedSize(
    jestCache.cacheRoot(env),
  );
  if (bytes === undefined) return {};
  const missing = unmeasured
    ? `, ${unmeasured} generation(s) without a size`
    : '';
  return { bytes, how: `at last scan${missing}` };
}

// The shared Nx data folder, resolved as Nx does it. Nx's own resolver creates
// and probes directories when it loads, so only its identity function is used.
function nxDatabaseFolder(env, repoRoot, home) {
  if (
    env.NX_CACHE_DIRECTORY ||
    env.NX_WORKSPACE_DATA_DIRECTORY ||
    env.NX_PROJECT_GRAPH_CACHE_DIRECTORY
  )
    return undefined;
  const nxJson = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'nx.json'), 'utf8'),
  );
  if (
    nxJson.cacheDirectory ||
    nxJson.tasksRunnerOptions?.default?.options?.cacheDirectory
  )
    return undefined;
  const { generateWorkspaceId } = require(
    path.join(
      path.dirname(require.resolve('nx/package.json')),
      'dist/src/utils/workspace-id.js',
    ),
  );
  const id = generateWorkspaceId(repoRoot, nxJson);
  if (!id) return undefined;
  const name = createHash('sha256').update(id).digest('hex').slice(0, 16);
  return path.join(home ?? os.homedir(), '.nx', name, 'databases');
}

/** Sum of the sizes Nx recorded in its newest cache database. Read-only. */
export function nxSize({ env = process.env, repoRoot, home, databaseFolder }) {
  const folder = databaseFolder ?? nxDatabaseFolder(env, repoRoot, home);
  if (!folder) return {};
  const newest = fs
    .readdirSync(folder)
    .filter((name) => name.endsWith('.db'))
    .map((name) => path.join(folder, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  if (!newest) return {};
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(newest, { readOnly: true });
  try {
    const { bytes } = db
      .prepare('SELECT COALESCE(SUM(size), 0) AS bytes FROM cache_outputs')
      .get();
    return { bytes: Number(bytes), how: 'recorded in the Nx cache database' };
  } finally {
    db.close();
  }
}

/** Counts PtahCode Review attempt worktrees from their paths only. */
export function attemptsSize({ repoRoot, run = execFileSync }) {
  const output = run('git', ['worktree', 'list', '--porcelain'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 10_000,
  });
  const count = output.split(/\r?\n\r?\n/).filter((block) => {
    const worktree = /^worktree (.*)$/m.exec(block)?.[1].replaceAll('\\', '/');
    return worktree?.includes('/review/attempts/') && !/^prunable/m.test(block);
  }).length;
  return {
    bytes: count * ATTEMPT_BYTES,
    how: `estimate: ${count} x ${formatGb(ATTEMPT_BYTES)}`,
  };
}

const SOURCES = [
  ['Jest cache', jestSize],
  ['Nx cache', nxSize],
  ['PtahCode Review attempt copies', attemptsSize],
];

function cacheLines(options, sources) {
  return sources
    .map(([name, measure]) => {
      try {
        return { name, ...measure(options) };
      } catch {
        return { name };
      }
    })
    .sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1))
    .map(({ name, bytes, how }) =>
      bytes === undefined
        ? `  - ${name}: unknown`
        : `  - ${name}: ${formatGb(bytes)} (${how})`,
    );
}

function warningLines(free, options) {
  const { env = process.env, sources = SOURCES } = options;
  const minimum =
    envGb(env, 'PTAH_VERIFY_MIN_FREE_DISK_GB') ?? DEFAULT_MIN_FREE_DISK_GB * GB;
  if (free === undefined || free >= minimum) return [];
  return [
    `WARNING: low disk space, ${formatGb(free)} free (below ${formatGb(minimum)}, PTAH_VERIFY_MIN_FREE_DISK_GB). Largest known caches:`,
    ...cacheLines(options, sources),
  ];
}

/** The warning, or no lines when there is enough space. Never throws. */
export function lowDiskWarning(options) {
  try {
    return warningLines(freeDisk(options), options);
  } catch {
    return [];
  }
}

/** Free space for --status, followed by the warning when it applies. */
export function diskStatus(options) {
  try {
    const free = freeDisk(options);
    return [
      `free disk: ${free === undefined ? 'unknown' : formatGb(free)}`,
      ...warningLines(free, options),
    ];
  } catch {
    return ['free disk: unknown'];
  }
}
