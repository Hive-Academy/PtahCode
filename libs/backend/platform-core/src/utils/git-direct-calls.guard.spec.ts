/**
 * Guard: every host source file that starts git itself must use the shared
 * host options (`withGitHostOptions` or `gitHostOptionArgs`).
 *
 * A new direct call to git that skips them fails this spec. A file that must
 * not use them is listed in EXEMPT with the reason. The check is per file: it
 * finds a launch that no part of the file prepares, not a single launch that
 * misses the options in a file that has several. The specs of the callers
 * check the argument list of each launch. The spec fails too when
 * an EXEMPT entry no longer starts git, so the list cannot go stale.
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../../../../..');

/** Trees that hold host code. Frontend libraries run in the browser. */
const SCAN_ROOTS = ['libs/backend', 'apps'];

const SKIPPED_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.git',
  '.nx',
  '.angular',
  // Test support and scripts: they run on the developer's own checkout.
  'scripts',
  'testing',
  '__mocks__',
]);
const SKIPPED_PROJECT_DIRECTORIES = new Set(['ptah-electron-e2e']);
const SOURCE_FILE = /\.(?:ts|js|mjs|cjs)$/;
const NON_PRODUCTION_FILE =
  /\.(?:spec|test|stories|harness|d)\.(?:ts|js|mjs|cjs)$|\.test-support\.(?:ts|js)$/;

/** Ways in which source code starts git itself. */
const DIRECT_GIT_CALL: readonly RegExp[] = [
  // execFile('git', ...), spawn('git', ...), crossSpawn('git', ...), ...
  /(?:execFile|execFileSync|execFileAsync|spawn|spawnSync|crossSpawn|exec|execSync)\w*\(\s*['"`]git['"`]/,
  // A shell command string: execSync('git status'), exec(`git log ${ref}`)
  /(?:exec|execSync)\w*\(\s*['"`]git\s/,
  // promisify(execFile)('git', ...)
  /promisify\(\s*(?:execFile|execFileSync|spawn)\w*\s*\)\(\s*['"`]git['"`]/,
  // spawner.spawnProcess({ command: 'git', ... })
  /command:\s*['"`]git['"`]/,
  // A resolved binary that is later started by a variable name.
  /which(?:\.sync)?\(\s*['"`]git['"`]/,
  /\[\s*process\.platform === 'win32' \? ['"`]git\.exe['"`]/,
  /process\.platform === 'win32' \? \[['"`]git\.exe['"`]\]/,
];

const USES_HOST_OPTIONS = /\b(?:withGitHostOptions|gitHostOptionArgs)\(/;

/** Files that start git without the host options, with the reason. */
const EXEMPT: Readonly<Record<string, string>> = {
  'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/inspect.ts':
    'Open pull request 1974 deletes runGit here and routes the git call through its own safe-git module, with the same two options. Remove this entry after that merge, and give safe-git.ts an entry or a route through withGitHostOptions.',
  'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/grep-engine.ts':
    'Open pull request 1974 prefixes the git calls of this file with the same two options. Remove this entry after that merge.',
};

function listSourceFiles(directory: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (
        !SKIPPED_DIRECTORIES.has(entry.name) &&
        !SKIPPED_PROJECT_DIRECTORIES.has(entry.name)
      ) {
        listSourceFiles(full, found);
      }
    } else if (
      entry.isFile() &&
      SOURCE_FILE.test(entry.name) &&
      !NON_PRODUCTION_FILE.test(entry.name)
    ) {
      found.push(full);
    }
  }
  return found;
}

const posix = (file: string): string =>
  path.relative(ROOT, file).split(path.sep).join('/');

const filesThatStartGit: Array<{ file: string; source: string }> = [];
for (const scanRoot of SCAN_ROOTS) {
  for (const file of listSourceFiles(path.join(ROOT, scanRoot))) {
    const source = fs.readFileSync(file, 'utf8');
    if (DIRECT_GIT_CALL.some((pattern) => pattern.test(source))) {
      filesThatStartGit.push({ file: posix(file), source });
    }
  }
}

describe('host source files that start git', () => {
  it.each([
    "execFile('git', args)",
    "spawn('git', args)",
    "execSync('git status', { cwd })",
    'exec(`git log ${ref}`)',
    "promisify(execFile)('git', args)",
  ])('recognizes the launch %s', (source) => {
    expect(DIRECT_GIT_CALL.some((pattern) => pattern.test(source))).toBe(true);
  });

  it('finds the shared runner, so the scan is not empty', () => {
    expect(filesThatStartGit.map((entry) => entry.file)).toContain(
      'libs/backend/vscode-core/src/utils/exec-git.ts',
    );
  });

  it("finds the curried form promisify(execFile)('git', ...)", () => {
    expect(filesThatStartGit.map((entry) => entry.file)).toContain(
      'libs/backend/lane-outcomes/src/lib/worktree-change-tracker.ts',
    );
  });

  it('uses the host options in every file that is not exempt', () => {
    const missing = filesThatStartGit
      .filter(
        ({ file, source }) =>
          !USES_HOST_OPTIONS.test(source) &&
          !Object.prototype.hasOwnProperty.call(EXEMPT, file),
      )
      .map(({ file }) => file);

    expect(missing).toEqual([]);
  });

  it('lists only files that still start git without the host options', () => {
    const stale = Object.keys(EXEMPT).filter((exempt) => {
      const entry = filesThatStartGit.find(({ file }) => file === exempt);
      return entry === undefined || USES_HOST_OPTIONS.test(entry.source);
    });

    expect(stale).toEqual([]);
  });
});
