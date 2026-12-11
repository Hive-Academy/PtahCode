/** A drive-letter (`C:`) or UNC (`\\host`) prefix marks a Windows path. */
const WINDOWS_PATH_PREFIX = /^(?:[A-Za-z]:|\\\\)/;

/**
 * Identity of a worktree path. A Windows path folds `\` to `/` and its case
 * to lower case; every path loses its trailing `/` (a path made only of `/`
 * keeps it). POSIX paths keep their case, so `/a/Repo` and `/a/repo` stay
 * distinct. `worktreePathKeySql` applies the same rule in SQL.
 */
export function worktreePathKey(path: string): string {
  const folded = WINDOWS_PATH_PREFIX.test(path) ? path.replace(/\\/g, '/').toLowerCase() : path;
  const trimmed = folded.replace(/\/+$/, '');
  return trimmed.length > 0 ? trimmed : folded;
}

/**
 * `worktreePathKey` as a SQL expression over a caller-supplied column
 * reference (a fixed identifier from the query, never user input).
 * SQLite `lower()` folds ASCII letters only, so a non-ASCII Windows path can
 * key differently from the TS helper; repository paths are ASCII in practice.
 */
export function worktreePathKeySql(column: string): string {
  // SQL string literals keep backslashes verbatim: '\\*' is two backslashes then any text.
  const folded = `CASE WHEN ${column} GLOB '[A-Za-z]:*' OR ${column} GLOB '\\\\*'
    THEN lower(replace(${column}, '\\', '/')) ELSE ${column} END`;
  return `COALESCE(NULLIF(rtrim(${folded}, '/'), ''), ${folded})`;
}
