import { lstatSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

/** Resolve on each use because the sessions entry can be retargeted independently of its home. */
export function codexSessionsRootFor(canonicalHome: string): string | undefined {
  const home = realpathSync.native(canonicalHome);
  const sessions = join(home, 'sessions');
  try {
    lstatSync(sessions);
  } catch (error) {
    // Before the first rollout a home can have no sessions entry and nothing to import.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const root = realpathSync.native(sessions);
  const prefix = home.endsWith(sep) ? home : home + sep;
  if (root === home || !root.startsWith(prefix)) {
    throw new Error('Codex sessions must be strictly inside their home.');
  }
  // The rollout reader treats ENOTDIR as an empty scan, which would falsely imply complete coverage.
  if (!statSync(root).isDirectory()) throw new Error('Codex sessions must be a directory.');
  return root;
}
