/**
 * Git-ignored paths for the content-manifest and skill-mirror gates.
 *
 * Both gates walk the working tree. A clean CI checkout holds no git-ignored
 * file, but a developer machine does (`.DS_Store`, `Thumbs.db`, editor
 * leftovers), so the same commit would fail preflight and pass CI. The gates
 * leave out what git ignores and still see every other file, tracked or not.
 *
 * One `git ls-files` call per gate run. When git is missing or the folder is
 * not a repository, nothing is left out: the gates then behave as before.
 */
const { spawnSync } = require('node:child_process');

/**
 * @param {string} repoRoot folder to run git in
 * @param {string[]} pathspecs folders (relative to repoRoot) the gate walks
 * @returns {(relativePath: string) => boolean} true when git ignores the path
 */
function createIgnoredPredicate(repoRoot, pathspecs) {
  const result = spawnSync(
    'git',
    [
      'ls-files',
      '-z',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
      '--',
      ...pathspecs,
    ],
    { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error || result.status !== 0) return () => false;

  // Fully ignored folders come back once with a trailing slash.
  const ignored = new Set(result.stdout.split('\0').filter(Boolean));
  return (relativePath) => {
    const path = relativePath.replace(/\\/g, '/');
    if (ignored.has(path) || ignored.has(`${path}/`)) return true;
    for (
      let slash = path.indexOf('/');
      slash !== -1;
      slash = path.indexOf('/', slash + 1)
    ) {
      if (ignored.has(path.slice(0, slash + 1))) return true;
    }
    return false;
  };
}

module.exports = { createIgnoredPredicate };
