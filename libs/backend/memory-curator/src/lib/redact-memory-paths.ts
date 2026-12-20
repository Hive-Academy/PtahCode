/**
 * Privacy guard for {@link MemoryStore.buildInsertRow} (TASK_2026_2561,
 * finding D): no redaction stood between a curated draft and a stored
 * memory, so a home-directory path outside the project reached `content`
 * and `files_json` verbatim.
 */
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * `content` with every occurrence of the current user's home directory
 * replaced by `~`. A path still under the home directory — most workspaces
 * are — stays legible and useful; only the account-identifying prefix is
 * masked.
 *
 * Masks only an absolute path with at least one real folder name beyond its
 * root. A relative or empty `homeDir`, or a bare filesystem root (`/`, or a
 * drive root such as `C:\`), is not a usable home directory prefix, and
 * splitting on it would turn every path separator in `content` into `~`
 * instead of masking anything (TASK_2026_2561 review).
 */
export function maskHomeDirectory(
  content: string,
  homeDir: string = os.homedir(),
): string {
  if (
    !homeDir ||
    !path.isAbsolute(homeDir) ||
    path.dirname(homeDir) === homeDir
  ) {
    return content;
  }
  return content.split(homeDir).join('~');
}

/**
 * `files` filtered and rewritten for the write boundary: a path already
 * relative is kept unchanged; an absolute path inside `root` becomes
 * repository-relative; any other absolute path — outside the project, or
 * `root` unknown — is dropped rather than redacted, because a bare path
 * can still name a real file outside the project even with its home
 * segment masked.
 */
export function sanitizeMemoryFiles(
  files: readonly string[],
  root: string | null,
): readonly string[] {
  const out: string[] = [];
  for (const file of files) {
    if (!path.isAbsolute(file)) {
      const normalized = path.normalize(file);
      if (normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
        // Escapes the project via a relative traversal: drop it, same as an
        // absolute path outside the project.
        continue;
      }
      out.push(normalized.split(path.sep).join('/'));
      continue;
    }
    if (root && path.isAbsolute(root)) {
      const relative = path.relative(root, file);
      if (
        relative !== '' &&
        !relative.startsWith('..') &&
        !path.isAbsolute(relative)
      ) {
        out.push(relative.split(path.sep).join('/'));
        continue;
      }
    }
    // Outside the project, or no root to judge against: drop it.
  }
  return out;
}
