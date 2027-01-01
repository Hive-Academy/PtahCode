// node scripts/check-task-phase-status.mjs [base-ref] [head-ref]
// A changed task.md that says `in_review` must have every phase closed. Only
// the task folders whose task.md or context.md changed between the merge base
// and the head are checked.
//
// The phase table has one canonical form, written in context.md at column 0:
//
//   | Phase | PR | State | Batches |
//   |---|---|---|---|
//   | PR 1 | #12 | merged | 3 |
//
// A row is closed when its State is `merged`, `cancelled` or `dropped`
// (emphasis marks, links and case are ignored). This is not a Markdown parser
// and it does not know code fences. A phase table is a line with pipes whose
// next line is a table separator row, with a column that has the word phase and
// a column that starts with PR or pull request. Prose has no separator row, so
// it cannot match. The header of a phase table must be the canonical one, at
// column 0 (not in a quote or a list), with its separator, and every row needs
// four cells, a blank line must follow the table. Anything else fails closed.
// A phase table inside a code fence counts too, so do not put an example phase
// table in context.md: link to the skill instead. A PR and State table with no
// phase column is not a phase table.
//
// `status:` is read with parseTaskFile, the reader of the task carrier gate.
// A gated task with no context.md gives a warning (a one-PR task needs none).
//
// Git: ls-tree proves that a file is absent. Every other read error, a ref that
// does not resolve and a failed merge-base end with exit code 1.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseTaskFile } from './check-task-carrier-pr-gate.mjs';

const FORM = [
  '| Phase | PR | State | Batches |',
  '|---|---|---|---|',
  '| PR 1 | #12 | merged | 3 |',
].join('\n');
const HEADER = ['phase', 'pr', 'state', 'batches'];
const CLOSED = new Set(['merged', 'cancelled', 'dropped']);

const cells = (line) =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());

// Emphasis marks, links and case do not matter.
const plain = (cell) =>
  cell
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .trim()
    .toLowerCase();

// A line that starts a phase table in any shape: it has pipes, the next line is
// a table separator row (a quote or list prefix is ignored on both), and it has
// a column with the word phase and a column that starts with PR or pull request.
const PREFIX = /^(?:\s*>)*\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)?/;
const isSeparatorRow = (line) =>
  line.includes('|') && /^[\s|:-]*-[\s|:-]*$/.test(line.replace(PREFIX, ''));

function looksLikeHeader(line, next) {
  const bare = line.replace(PREFIX, '');
  if (!bare.includes('|') || !isSeparatorRow(next ?? '')) return false;
  const names = cells(bare).map(plain);
  return (
    names.some((name) => /\bphases?\b/.test(name)) &&
    names.some((name) => /^(prs?|pull requests?)\b/.test(name))
  );
}

const isCanonicalHeader = (line) =>
  /^\|.*\|\s*$/.test(line) &&
  cells(line).map(plain).join('|') === HEADER.join('|');

const isSeparator = (line) => /^\|(\s*:?-+:?\s*\|){4}\s*$/.test(line);

/** What is wrong with the phase tables of a context.md: a list of messages. */
export function phaseProblems(contextMd) {
  const lines = contextMd.replace(/^\uFEFF/, '').split(/\r?\n/);
  const problems = [];
  for (let i = 0; i < lines.length; i++) {
    const named = looksLikeHeader(lines[i], lines[i + 1]);
    if (!named && !isCanonicalHeader(lines[i])) continue;
    const at = `line ${i + 1}`;
    if (!isCanonicalHeader(lines[i])) {
      problems.push(
        `${at}: this looks like a phase table but is not in the canonical form`,
      );
      continue;
    }
    if (!isSeparator(lines[i + 1] ?? '')) {
      problems.push(`${at}: the header needs the separator line below it`);
      continue;
    }
    let j = i + 2;
    for (; j < lines.length && lines[j].startsWith('|'); j++) {
      const row = cells(lines[j]);
      if (!/(?<!\\)\|\s*$/.test(lines[j])) {
        problems.push(`line ${j + 1}: a row must start and end with a pipe`);
      } else if (row.length !== HEADER.length) {
        problems.push(`line ${j + 1}: a row must have ${HEADER.length} cells`);
      } else if (!CLOSED.has(plain(row[2]))) {
        problems.push(
          `line ${j + 1}: "${plain(row[0])}" is ${row[2] || 'empty'}`,
        );
      }
    }
    if (j === i + 2) problems.push(`${at}: the table has no rows`);
    if (j < lines.length && lines[j].trim()) {
      problems.push(`line ${j + 1}: a blank line must follow the table`);
    }
    i = j - 1;
  }
  return problems;
}

const isInReview = (taskMd) => {
  const parsed = parseTaskFile('task', taskMd);
  return parsed.kind === 'task' && parsed.task.status === 'in_review';
};

/** The problem with one task, or null. */
export function taskProblem(taskMd, contextMd) {
  if (contextMd == null || !isInReview(taskMd)) return null;
  const problems = phaseProblems(contextMd);
  if (!problems.length) return null;
  return `status is in_review but ${problems.join('; ')}. Set status to in_progress until every row is merged, cancelled or dropped. Phase table form:\n${FORM}\nDo not put an example phase table in context.md; link to the skill instead.`;
}

/** A warning for a gated task with no context.md, or null. */
export function taskWarning(taskMd, contextMd) {
  return contextMd == null && isInReview(taskMd)
    ? 'status is in_review and there is no context.md, so no phase table was checked'
    : null;
}

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** A file at a ref, or null when ls-tree shows that it is absent. */
export function blobAt(cwd, ref, file) {
  const entry = git(cwd, 'ls-tree', '-z', ref, '--', file);
  if (!entry) return null;
  const [mode, type, oid] = entry.split('\t')[0].split(' ');
  if (type !== 'blob' || !mode.startsWith('100')) {
    throw new Error(`${file} at ${ref} is not a regular file`);
  }
  return git(cwd, 'cat-file', 'blob', oid);
}

/** Task folder IDs whose task.md or context.md differs between two commits. */
export function changedTaskIds(cwd, base, head) {
  const names = git(
    cwd,
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    base,
    head,
    '--',
    '.ptah/specs/',
  );
  const ids = new Set();
  for (const name of names.split('\0').filter(Boolean)) {
    const match = /^\.ptah\/specs\/([^/]+)\/(?:task|context)\.md$/.exec(name);
    if (match) ids.add(match[1]);
  }
  return [...ids].sort();
}

/** Check the changed task folders at `head`. */
export function checkRefs(cwd, base, head) {
  const failures = [];
  const warnings = [];
  let checked = 0;
  for (const id of changedTaskIds(cwd, base, head)) {
    const dir = `.ptah/specs/${id}`;
    const taskMd = blobAt(cwd, head, `${dir}/task.md`);
    if (taskMd == null) continue; // the folder was deleted or has no carrier
    checked++;
    const contextMd = blobAt(cwd, head, `${dir}/context.md`);
    const problem = taskProblem(taskMd, contextMd);
    if (problem) failures.push(`${dir}/task.md ${problem}`);
    const warning = taskWarning(taskMd, contextMd);
    if (warning) warnings.push(`${dir}/task.md ${warning}`);
  }
  return { checked, failures, warnings };
}

/** Run the check between two refs. Returns the exit code. */
export function run(cwd, base, head) {
  try {
    const commit = (ref) =>
      git(
        cwd,
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${ref}^{commit}`,
      ).trim();
    const tip = commit(head);
    const ancestor = git(cwd, 'merge-base', commit(base), tip).trim();
    const { checked, failures, warnings } = checkRefs(cwd, ancestor, tip);
    for (const warning of warnings) {
      console.warn('WARNING', warning);
      if (process.env.GITHUB_ACTIONS === 'true') {
        console.log(`::warning::${warning}`);
      }
    }
    for (const failure of failures) console.error('FAIL', failure);
    console.log(
      `Task phase status: ${checked} checked, ${failures.length} failures, ${warnings.length} warnings`,
    );
    return failures.length ? 1 : 0;
  } catch (error) {
    const reason = String(error.message).split('\n')[0];
    console.error('FAIL', `the check could not run: ${reason}`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [
    base = `origin/${process.env.GITHUB_BASE_REF || 'main'}`,
    head = 'HEAD',
  ] = process.argv.slice(2);
  process.exitCode = run(process.cwd(), base, head);
}
