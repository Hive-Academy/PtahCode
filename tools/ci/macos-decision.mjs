// Decides whether the macOS leg of the `git-real-git` job in
// .github/workflows/ci.yml must run. Only a pull request can leave it out, and
// only when no changed file can behave differently on a Mac. Every doubt runs
// it: another event, an unreadable diff, or a file in an unknown place.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ALL_OS = ['ubuntu-latest', 'windows-latest', 'macos-latest'];

// What the macOS leg depends on, wherever it is.
const TRIGGER_PATHS = [
  // The workflow, its setup action, this decision and the install and build setup.
  /^\.github\/(workflows\/ci\.yml$|actions\/)/,
  /^tools\/ci\/macos-decision/,
  /^(package(-lock)?\.json|nx\.json|tsconfig[^/]*\.json|jest\.[^/]*|\.npmrc|\.nvmrc|\.gitattributes)$/,
  /^scripts\/copy-wasm\.js$/,
];

// Code that the macOS leg builds or tests. The rules below apply only here.
const CODE_AREAS =
  /^(apps\/ptah-electron|libs\/backend|libs\/shared|libs\/worker-protocol)\//;

// Inside the code areas, these need the leg whatever they hold.
const CODE_AREA_TRIGGERS = [
  // Build and test setup of a project.
  /\/(project\.json|package\.json|tsconfig[^/]*\.json|jest[^/]*\.config\.[cm]?[jt]s|esbuild[^/]*\.[cm]?js)$/,
  /^apps\/ptah-electron\/scripts\//,
  // The specs the leg runs, and the code areas they cover.
  /\.real(-git)?\.spec\.ts$/,
  /^apps\/ptah-electron\/src\/di\/pi\//,
  /^libs\/backend\/(platform-core|platform-electron|windows-job-native)\//,
  /^libs\/backend\/vscode-core\/src\/utils\//,
  /^libs\/backend\/vscode-lm-tools\/.*(browser-|host-resolver|private-network)/,
  // Native sources.
  /\.(node|c|cc|cpp|h|hpp|m|mm|gyp|sh)$/,
];

// Git, process and path code by the name of the file or folder. A spec that
// the leg does not run cannot behave differently there.
const NAMED_CODE =
  /[/._-](git|worktrees?|paths?|process|spawn|exec|shell|watch|watcher|pty)([/._-]|$)/;

// Any other code file needs the leg only when its text holds platform code.
const CODE_FILE = /\.[cm]?[jt]sx?$/;
const SPEC_FILE = /\.(spec|test)\.[cm]?[jt]sx?$/;
const PLATFORM_CODE =
  /child_process|cross-spawn|node-pty|better-sqlite3|chokidar|process\.platform|\bplatform\(\)|\bdarwin\b|\bwin32\b|path\.(sep|posix)\b|realpath|readlink|symlink|chmod|fs\.watch|tmpdir\(|homedir\(/;

// Places the macOS leg does not build or test.
const NOT_TESTED_ON_MAC = [
  /\.md$/,
  /^(docs|assets|plugins|scripts|tools|\.ptah|\.claude|\.codex|\.cursor|\.opencode|\.vscode|\.husky|\.semgrep|\.do|\.github)\//,
  /^libs\/(frontend|web)\//,
  /^apps\/(?!ptah-electron\/)/,
  /^(LICENSE[^/]*|\.editorconfig|\.gitignore|\.nxignore|\.lintstagedrc\.mjs|eslint[^/]*\.mjs|\.prettier[^/]*|\.markdownlint\.json|\.commitlintrc\.json|\.coderabbit\.yaml|\.sonarcloud\.properties|content-manifest\.json|agent-pack-manifest\.json)$/,
];

/**
 * Why `file` needs the macOS leg, or null when it does not. `readTexts` gives
 * the old and new text of the file and throws when it cannot.
 */
export function macReason(file, readTexts) {
  const matches = (patterns) => patterns.some((pattern) => pattern.test(file));
  if (matches(TRIGGER_PATHS)) return 'trigger path';
  if (!CODE_AREAS.test(file)) {
    return matches(NOT_TESTED_ON_MAC) ? null : 'unknown location';
  }
  if (matches(CODE_AREA_TRIGGERS)) return 'trigger path';
  if (SPEC_FILE.test(file)) return null;
  if (NAMED_CODE.test(file)) return 'git, process or path code';
  if (!CODE_FILE.test(file)) return null;
  return readTexts(file).some((text) => PLATFORM_CODE.test(text))
    ? 'platform-dependent code'
    : null;
}

export function decideMac({ eventName, listFiles, readTexts }) {
  const run = (reason) => ({ macos: true, reason });
  if (eventName !== 'pull_request') {
    return run(`event "${eventName}" always runs macOS`);
  }
  try {
    const files = listFiles();
    if (files.length === 0) return run('the diff lists no file');
    for (const file of files) {
      const reason = macReason(file, readTexts);
      if (reason) return run(`${reason}: ${file}`);
    }
    return {
      macos: false,
      reason: `none of ${files.length} changed files can behave differently on macOS`,
    };
  } catch (error) {
    return run(`the diff could not be read: ${error.message}`);
  }
}

// HEAD of a pull_request checkout is the merge of the pull request into its
// base, so HEAD^1..HEAD is what the pull request changes. It needs a checkout
// of depth 2.
export function gitSources(cwd, base = 'HEAD^1', head = 'HEAD') {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const status = new Map();
  return {
    listFiles() {
      // Fails when HEAD is not a merge commit.
      git('rev-parse', '--verify', '--quiet', 'HEAD^2');
      const parts = git(
        'diff',
        '--name-status',
        '--no-renames',
        '-z',
        base,
        head,
      ).split('\0');
      for (let i = 0; i + 1 < parts.length; i += 2) {
        status.set(parts[i + 1], parts[i]);
      }
      return [...status.keys()];
    },
    readTexts(file) {
      const texts = [];
      if (status.get(file) !== 'A') texts.push(git('show', `${base}:${file}`));
      if (status.get(file) !== 'D') texts.push(git('show', `${head}:${file}`));
      return texts;
    },
  };
}

function main() {
  const { macos, reason } = decideMac({
    eventName: process.env.GITHUB_EVENT_NAME,
    ...gitSources(process.cwd()),
  });
  console.log(`macOS ${macos ? 'runs' : 'is left out'}: ${reason}`);
  const os = macos ? ALL_OS : ALL_OS.filter((name) => name !== 'macos-latest');
  appendFileSync(process.env.GITHUB_OUTPUT, `os=${JSON.stringify(os)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
