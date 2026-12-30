// Decides whether the macOS leg of the `git-real-git` job in
// .github/workflows/ci.yml must run. Only a pull request can leave it out, and
// only when EVERY changed file is shown to be irrelevant to it: documentation,
// frontend and website code, or backend code that the specs of the leg do not
// import and that holds nothing that depends on the operating system. Every
// doubt runs it.
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ALL_OS = ['ubuntu-latest', 'windows-latest', 'macos-latest'];

// The specs the leg runs (keep in step with the `git-real-git` steps) and the
// entry points of the processes that they start.
export const SEED_DIRS = [
  ['libs/backend/vscode-core/src', /\.real-git\.spec\.ts$/],
  ['apps/ptah-electron/src', /\.real-git\.spec\.ts$/],
  ['apps/ptah-electron/src/di/pi', /(^|\/)pi-[^/]*\.spec\.ts$/],
  ['libs/backend/platform-electron/src', /editor-merge\.real[^/]*\.spec\.ts$/],
  [
    'libs/backend/vscode-lm-tools/src',
    /(host-resolver-process|browser-connection-proxy|browser-request-guard)\.real[^/]*\.spec\.ts$/,
  ],
];
export const SEED_FILES = [
  'apps/ptah-electron/src/di/pi/pi-worker.ts',
  'libs/backend/platform-electron/src/workspace-watch/workspace-watch-host.entry.ts',
];

// Documentation, task specs, frontend libs, the renderer and the websites.
const IRRELEVANT = [
  /\.md$/,
  /^(docs|\.ptah\/specs)\//,
  /^libs\/(frontend|web)\//,
  /^apps\/ptah-(extension-webview|landing-page|landing-page-e2e|docs)\//,
];

// Only a code file in these folders can otherwise be left out.
const CODE_AREAS =
  /^(apps\/ptah-electron\/src|libs\/(backend|shared|worker-protocol)\/(.*\/)?src)\//;
const CODE_FILE = /\.[cm]?[jt]sx?$/;
const BUILD_SETUP = /(^|\/)(jest|esbuild|webpack|vite)[^/]*\.[cm]?[jt]s$/;
const SPEC_FILE = /\.(spec|test)\.[cm]?[jt]sx?$/;

const SENSITIVE_NAME =
  /[/._-](git|worktrees?|paths?|pid|process|spawn|exec|shell|watch|watcher|pty|sync|sandbox|socket|chrome)([/._-]|$)/;
const SENSITIVE_TEXT = new RegExp(
  [
    // Processes, signals and the shell.
    'child_process|cross-spawn|node-pty|utilityProcess|worker_threads',
    'process\\.(platform|arch|kill|pid|env|execPath|getuid)|\\.kill\\(|\\bSIG[A-Z]{2,}|detached',
    'platform\\(\\)|\\bdarwin\\b|\\bwin32\\b',
    // Files: paths, links, modes, flushes and watches.
    'from [\'"](node:)?(fs|fs/promises|os|net|path)[\'"]',
    'path\\.(sep|posix)\\b|realpath|readlink|symlink|chmod|\\b0o[0-7]+',
    'fsync|fdatasync|\\.sync\\(\\)|watchFile|\\bwatch\\(|chokidar',
    'tmpdir\\(|homedir\\(',
    // Local sockets and native code.
    'socketPath|\\.sock\\b|createServer|better-sqlite3',
  ].join('|'),
);

// Imports and re-exports, without the ones that only name types.
const IMPORT =
  /^\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+|(?=['"]))['"]([^'"\n]+)['"]|\b(?:import|require)\(\s*['"]([^'"\n]+)['"]\s*\)/gm;

const listTree = (root, dir) =>
  readdirSync(path.join(root, dir), { recursive: true }).map(
    (name) => `${dir}/${String(name).replaceAll('\\', '/')}`,
  );

/** The specs and entry points of the leg. Throws when one is gone. */
export function seedFiles(root) {
  const seeds = SEED_DIRS.flatMap(([dir, pattern]) => {
    const found = listTree(root, dir).filter((file) => pattern.test(file));
    if (!found.length) throw new Error(`no spec matches ${pattern} in ${dir}`);
    return found;
  });
  for (const file of SEED_FILES) {
    if (!existsSync(path.join(root, file))) throw new Error(`no file ${file}`);
  }
  return [...seeds, ...SEED_FILES];
}

/**
 * Every repository file that the seeds import, directly or not. Throws on a
 * relative or workspace import that does not resolve.
 */
export function importClosure(root) {
  const { paths } = JSON.parse(
    readFileSync(path.join(root, 'tsconfig.base.json'), 'utf8'),
  ).compilerOptions;
  const isFile = (file) => {
    const full = path.join(root, file);
    return existsSync(full) && statSync(full).isFile();
  };
  const resolve = (from, specifier) => {
    let base;
    if (specifier.startsWith('.')) {
      base = path.posix.join(path.posix.dirname(from), specifier);
    } else if (paths[specifier]) {
      base = path.posix.normalize(paths[specifier][0]);
    } else if (specifier.startsWith('@ptah-extension/')) {
      throw new Error(`unknown workspace import ${specifier} in ${from}`);
    } else {
      return null; // a package
    }
    const found = [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      `${base}.js`,
      `${base}/index.ts`,
      base.replace(/\.js$/, '.ts'),
    ].find(isFile);
    // A spec may hold an import inside a string fixture. A real broken import
    // there fails on every system.
    if (!found && !SPEC_FILE.test(from)) {
      throw new Error(`cannot resolve ${specifier} in ${from}`);
    }
    return found ?? null;
  };
  const seen = new Set();
  const queue = seedFiles(root);
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!CODE_FILE.test(file)) continue;
    const text = readFileSync(path.join(root, file), 'utf8');
    for (const match of text.matchAll(IMPORT)) {
      if (match[1]) continue;
      const found = resolve(file, match[2] ?? match[3]);
      if (found) queue.push(found);
    }
  }
  return seen;
}

/**
 * Why `file` needs the macOS leg, or null when it does not. `readTexts` gives
 * the old and new text of the file and throws when it cannot.
 */
export function macReason(file, readTexts, closure) {
  if (closure.has(file)) return 'imported by the specs of the leg';
  if (IRRELEVANT.some((pattern) => pattern.test(file))) return null;
  if (
    !CODE_AREAS.test(file) ||
    !CODE_FILE.test(file) ||
    BUILD_SETUP.test(file)
  ) {
    return 'not shown to be irrelevant';
  }
  if (SPEC_FILE.test(file)) {
    return /\.real(-git)?\.spec\./.test(file) ? 'real spec' : null;
  }
  if (SENSITIVE_NAME.test(file)) return 'operating system code by name';
  return readTexts(file).some((text) => SENSITIVE_TEXT.test(text))
    ? 'operating system code'
    : null;
}

// A file name may hold a newline, and a line that starts with `::` is a
// workflow command, so control characters never reach the log as they are.
export function printable(text) {
  return String(text).replace(
    /[\p{Cc}\u2028\u2029]/gu,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

export function decideMac({ eventName, listFiles, readTexts, readClosure }) {
  const run = (reason) => ({ macos: true, reason });
  if (eventName !== 'pull_request') {
    return run(`event "${eventName}" always runs macOS`);
  }
  try {
    const files = listFiles();
    if (files.length === 0) return run('the diff lists no file');
    const closure = readClosure();
    for (const file of files) {
      const reason = macReason(file, readTexts, closure);
      if (reason) return run(`${reason}: ${file}`);
    }
    return {
      macos: false,
      reason: `none of ${files.length} changed files can behave differently on macOS`,
    };
  } catch (error) {
    return run(`the diff or the imports could not be read: ${error.message}`);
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
    readClosure: () => importClosure(cwd),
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
  console.log(`macOS ${macos ? 'runs' : 'is left out'}: ${printable(reason)}`);
  const os = macos ? ALL_OS : ALL_OS.filter((name) => name !== 'macos-latest');
  appendFileSync(process.env.GITHUB_OUTPUT, `os=${JSON.stringify(os)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
