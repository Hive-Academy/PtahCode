/**
 * Git-ignored paths for the content-manifest and skill-mirror gates.
 *
 * Both gates walk the working tree. A clean CI checkout holds no git-ignored
 * file, but a developer machine does (`.DS_Store`, `Thumbs.db`, editor
 * leftovers), so the same commit would fail preflight and pass CI. The gates
 * leave out what git ignores and still see every other file, tracked or not.
 *
 * Two `git ls-files` calls per gate run. When git is missing or the folder is
 * not a repository, nothing is left out: the gates then behave as before.
 */
const { spawnSync } = require('node:child_process');

/**
 * OS files that are never content. The repository `.gitignore` lists them, but
 * a later re-include rule (`!.claude/skills/**`) wins over it for the paths
 * under that folder, so git alone does not report them there.
 */
const OS_FILES = new Set(['.DS_Store', 'Thumbs.db']);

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

  // A tracked OS file is content: the name rule below must not hide it.
  const listed = spawnSync('git', ['ls-files', '-z', '--', ...pathspecs], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const tracked = new Set(
    listed.error || listed.status !== 0 ? [] : listed.stdout.split('\0'),
  );

  // Fully ignored folders come back once with a trailing slash.
  const ignored = new Set(result.stdout.split('\0').filter(Boolean));
  return (relativePath) => {
    const path = relativePath.replace(/\\/g, '/');
    if (
      OS_FILES.has(path.slice(path.lastIndexOf('/') + 1)) &&
      !tracked.has(path)
    ) {
      return true;
    }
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
