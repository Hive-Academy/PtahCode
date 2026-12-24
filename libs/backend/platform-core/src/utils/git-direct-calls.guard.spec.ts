/**
 * Guard: every host source file that starts git itself must use the shared
 * host options (`withGitHostOptions` or `gitHostOptionArgs`).
 *
 * A new direct call to git that skips them fails this spec. Two lists name
 * the files that do not use them in full, each with the reason:
 *
 * - EXEMPT: a file that starts git without any host option.
 * - BASE_OPTION_ONLY: a file that gives git only the file monitor option
 *   (`GIT_HOST_BASE_OPTION_ARGS`), not the bare repository option. The spec
 *   checks that such a file still starts git and still spreads the constant.
 *
 * The check is per file: it finds a launch that no part of the file prepares,
 * not a single launch that misses the options in a file that has several. The
 * specs of the callers check the argument list of each launch. The spec fails
 * too when an entry of either list is stale, so the lists cannot go stale.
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

/** The base option constant, spread into the argument list of a launch. */
const USES_BASE_OPTION = /\.\.\.GIT_HOST_BASE_OPTION_ARGS\b/;

/** Files that start git without the host options, with the reason. */
const EXEMPT: Readonly<Record<string, string>> = {};

/** Files that give git only the file monitor option, with the reason. */
const BASE_OPTION_ONLY: Readonly<Record<string, string>> = {
  'libs/backend/harness-sync/src/lib/targets/retirement-proof.ts':
    'An "unverifiable" answer of this probe can lead to a deletion in a workspace without a .git entry. A Git directory with core.worktree as the workspace root is refused by the bare repository option. retirement-proof.git-layout.spec.ts runs that layout with real git.',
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

  it('uses the host options in every file that is not listed', () => {
    const missing = filesThatStartGit
      .filter(
        ({ file, source }) =>
          !USES_HOST_OPTIONS.test(source) &&
          !Object.prototype.hasOwnProperty.call(EXEMPT, file) &&
          !Object.prototype.hasOwnProperty.call(BASE_OPTION_ONLY, file),
      )
      .map(({ file }) => file);

    expect(missing).toEqual([]);
  });

  it('keeps every base-option-only file starting git with the base option', () => {
    const broken = Object.keys(BASE_OPTION_ONLY).filter((listed) => {
      const entry = filesThatStartGit.find(({ file }) => file === listed);
      return entry === undefined || !USES_BASE_OPTION.test(entry.source);
    });

    expect(broken).toEqual([]);
  });

  it('lists a base-option-only file only while it does not use the full options', () => {
    const stale = Object.keys(BASE_OPTION_ONLY).filter((listed) => {
      const entry = filesThatStartGit.find(({ file }) => file === listed);
      return entry !== undefined && USES_HOST_OPTIONS.test(entry.source);
    });

    expect(stale).toEqual([]);
  });

  it.each([
    ['a call', 'withGitHostOptions(args)', true],
    ['a call of the other helper', 'gitHostOptionArgs(args)', true],
    ['an import only', "import { withGitHostOptions } from 'x';", false],
    ['a comment only', '// uses GIT_HOST_BASE_OPTION_ARGS', false],
  ])('the strict pattern for %s', (_name, source, expected) => {
    expect(USES_HOST_OPTIONS.test(source)).toBe(expected);
  });

  it.each([
    ['a spread', '[...GIT_HOST_BASE_OPTION_ARGS, ...args]', true],
    ['a comment only', '// uses GIT_HOST_BASE_OPTION_ARGS', false],
    ['an import only', "import { GIT_HOST_BASE_OPTION_ARGS } from 'x';", false],
  ])('the base option pattern for %s', (_name, source, expected) => {
    expect(USES_BASE_OPTION.test(source)).toBe(expected);
  });

  it('lists only files that still start git without the host options', () => {
    const stale = Object.keys(EXEMPT).filter((exempt) => {
      const entry = filesThatStartGit.find(({ file }) => file === exempt);
      return entry === undefined || USES_HOST_OPTIONS.test(entry.source);
    });

    expect(stale).toEqual([]);
  });
});
