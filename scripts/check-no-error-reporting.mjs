// Repository guard: the app ships no error reporting SDK. Errors stay in the
// local log. This script scans every tracked file and fails when a reporting
// package, its build-time define, an ingest URL or a DSN comes back.
//
//   node scripts/check-no-error-reporting.mjs   check every tracked file
//
// CI runs it with its self-test (check-no-error-reporting.test.mjs) on every
// pull request. Rules:
//   dependency  a package.json names a reporting SDK in a dependency field
//   lock        package-lock.json installs a reporting SDK (also transitive)
//   import      a source file imports, requires or jest-mocks a reporting SDK
//   text        a scanned text file holds the DSN define, an ingest URL or a
//               DSN-shaped URL
//
// Every pattern is built from parts so this file never matches itself.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VENDOR = 'sen' + 'try';
const SCOPE = '@' + VENDOR + '/';
const LEGACY = ['ra' + 'ven', 'ra' + 'ven-js'];
const EXPORTER_PREFIX = '@opentelemetry/' + 'exporter-';
const DSN_DEFINE = '__' + VENDOR.toUpperCase() + '_DSN__';

const esc = (value) => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];

/** A module specifier of a reporting SDK, including its closing quote. */
const SPECIFIER = `(['"\`])(?:${esc(SCOPE)}[^'"\`\\s]*|ra${'ven'}(?:-js)?(?:/[^'"\`\\s]*)?)\\1`;
const IMPORT_PATTERNS = [
  new RegExp(`\\bfrom\\s*${SPECIFIER}`),
  new RegExp(`\\bimport\\s*${SPECIFIER}`),
  new RegExp(`\\bimport\\s*\\(\\s*${SPECIFIER}`),
  new RegExp(`\\brequire(?:\\.resolve)?\\s*\\(\\s*${SPECIFIER}`),
  new RegExp(
    `\\bjest\\s*\\.\\s*(?:mock|doMock|unmock|setMock|requireActual|requireMock)\\s*\\(\\s*${SPECIFIER}`,
  ),
];
const LOCK_ENTRY = new RegExp(
  `"(?:[^"]*/)?node_modules/(?:${esc(SCOPE)}[^"]*|${esc(EXPORTER_PREFIX)}[^"]*|(?:${LEGACY.map(esc).join('|')})(?:/[^"]*)?)"\\s*:`,
);
const TEXT_PATTERNS = [
  { re: new RegExp(esc(DSN_DEFINE)), reason: 'build-time DSN define' },
  {
    re: new RegExp(`ingest\\.[a-z0-9.-]*${esc(VENDOR + '.io')}`, 'i'),
    reason: 'reporting ingest URL',
  },
  { re: /https?:\/\/[0-9a-f]{32}@/i, reason: 'DSN-shaped URL' },
];

const SOURCE_EXT = /\.(?:ts|tsx|mts|cts|js|cjs|mjs)$/;
const TEXT_EXT =
  /\.(?:ts|tsx|mts|cts|js|cjs|mjs|json|ya?ml|html|toml|env|sh|ps1)$/;

/** Text files by extension, plus Dockerfile and env files such as `.env.local`. */
const isTextFile = (file, base) =>
  TEXT_EXT.test(file) ||
  base === 'Dockerfile' ||
  (base.startsWith('.env') && !base.endsWith('.md'));

const ALL_RULES = ['dependency', 'lock', 'import', 'text'];

/**
 * Test data and pages that name the vendor, by exact path or exact prefix.
 * Each entry holds files that a rule scans; docs that name the vendor only in
 * Markdown need no entry, because Markdown is not scanned.
 */
const ALLOWED = [
  // Marketplace test data lists the vendor's MCP server as an example.
  {
    path: 'libs/frontend/webview-e2e-harness/src/lib/scenarios/marketplace/marketplace.fixtures.ts',
    rules: ALL_RULES,
  },
  // Bench fixtures and snapshots record file and symbol names as test data.
  { prefix: 'tools/mcp-bench/', rules: ALL_RULES },
  // The privacy page may name the service in its text, never in code.
  { prefix: 'libs/web/legal/', rules: ['text'] },
];

export function isAllowed(file, rule) {
  return ALLOWED.some(
    (entry) =>
      entry.rules.includes(rule) &&
      (entry.path === file ||
        (entry.prefix !== undefined && file.startsWith(entry.prefix))),
  );
}

function isReportingPackage(name) {
  return (
    name.startsWith(SCOPE) ||
    LEGACY.includes(name) ||
    name.startsWith(EXPORTER_PREFIX)
  );
}

function lineOf(lines, needle) {
  const index = lines.findIndex((line) => line.includes(needle));
  return index === -1 ? 1 : index + 1;
}

function dependencyViolations(text, lines) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A template or broken file: the import and text rules still apply.
    return [];
  }
  if (parsed === null || typeof parsed !== 'object') return [];
  const found = [];
  for (const field of DEPENDENCY_FIELDS) {
    const deps = parsed[field];
    if (deps === null || typeof deps !== 'object') continue;
    for (const name of Object.keys(deps)) {
      if (!isReportingPackage(name)) continue;
      found.push({
        rule: 'dependency',
        line: lineOf(lines, `"${name}"`),
        reason: `${field} lists ${name}`,
      });
    }
  }
  return found;
}

/**
 * Returns `{ rule, line, reason }` for each violation in one tracked file.
 * `file` is repo-relative with `/` separators. Allowances are not applied.
 */
export function findViolations(file, text) {
  const base = path.posix.basename(file);
  const lines = text.split('\n');
  const found = [];
  if (base === 'package.json') found.push(...dependencyViolations(text, lines));
  const isLock = base === 'package-lock.json';
  const isSource = SOURCE_EXT.test(file);
  const isText = isTextFile(file, base);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isLock && LOCK_ENTRY.test(line)) {
      found.push({
        rule: 'lock',
        line: i + 1,
        reason: 'lock file installs a reporting SDK',
      });
    }
    if (isSource && IMPORT_PATTERNS.some((re) => re.test(line))) {
      found.push({
        rule: 'import',
        line: i + 1,
        reason: 'imports a reporting SDK',
      });
    }
    if (isText) {
      for (const { re, reason } of TEXT_PATTERNS) {
        if (re.test(line)) found.push({ rule: 'text', line: i + 1, reason });
      }
    }
  }
  return found;
}

const MAX_BYTES = 16 * 1024 * 1024;

function readTextFile(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null; // deleted in the working tree: nothing to check
  }
  if (!stat.isFile() || stat.size > MAX_BYTES) return null;
  const buffer = fs.readFileSync(file);
  return buffer.includes(0) ? null : buffer.toString('utf8'); // skip binary
}

/** Violations in `files`, read through `read`, after the allowances. */
export function checkFiles(files, read = readTextFile) {
  const failures = [];
  for (const file of files) {
    const base = path.posix.basename(file);
    if (
      base !== 'package.json' &&
      base !== 'package-lock.json' &&
      !isTextFile(file, base)
    ) {
      continue;
    }
    const text = read(file);
    if (text === null) continue;
    for (const hit of findViolations(file, text)) {
      if (!isAllowed(file, hit.rule)) failures.push({ file, ...hit });
    }
  }
  return failures;
}

function repoRoot() {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  }).trim();
}

function trackedFiles(root) {
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  return out.split('\0').filter(Boolean);
}

function main(argv) {
  if (argv.length > 0) {
    console.error('usage: check-no-error-reporting.mjs (no arguments)');
    return 2;
  }
  const root = repoRoot();
  const failures = checkFiles(trackedFiles(root), (file) =>
    readTextFile(path.join(root, file)),
  );
  for (const f of failures) console.error(`${f.file}:${f.line}: ${f.reason}`);
  if (failures.length > 0) {
    console.error(
      `\ncheck-no-error-reporting: ${failures.length} hit(s). The app ships no ` +
        'error reporting SDK; errors stay in the local log.',
    );
    return 1;
  }
  console.log('check-no-error-reporting: no hits.');
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv.slice(2)));
}
