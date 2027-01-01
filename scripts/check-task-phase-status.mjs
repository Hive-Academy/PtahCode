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
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseTaskFile } from './check-task-carrier-pr-gate.mjs';
// One implementation of the phase table rule, shared with the close-out scan and
// the task board: libs/shared/src/lib/task-phase/task-phase-table.ts. Node 24
// cannot load that file directly (libs/shared is a CommonJS package and the file
// uses `export`), so the script compiles it with the repository's own TypeScript
// when it starts. The file has no import, so nothing else is needed.
const { phaseTableProblems } = loadTypeScript(
  '../libs/shared/src/lib/task-phase/task-phase-table.ts',
);

/** Compile one import-free TypeScript file to CommonJS and return its exports. */
function loadTypeScript(relativePath) {
  let ts;
  try {
    ts = createRequire(import.meta.url)('typescript');
  } catch (error) {
    // Never read a missing package as "no phase table": stop with a message.
    throw new Error(
      `the check could not run: the typescript package is missing (run npm ci): ${String(error.message).split('\n')[0]}`,
    );
  }
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const module = { exports: {} };
  new Function('module', 'exports', outputText)(module, module.exports);
  return module.exports;
}

const FORM = [
  '| Phase | PR | State | Batches |',
  '|---|---|---|---|',
  '| PR 1 | #12 | merged | 3 |',
].join('\n');
/** What is wrong with the phase tables of a context.md: a list of messages. */
export const phaseProblems = phaseTableProblems;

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
