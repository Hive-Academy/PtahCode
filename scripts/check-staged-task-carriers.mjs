import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

// Load just the parser, without the backend services exported by the package.
const require = createRequire(import.meta.url);
process.env.SWC_NODE_PROJECT = 'tsconfig.base.json';
require('@swc-node/register');
const {
  parseTaskFile,
} = require('../libs/backend/task-specs/src/lib/task-frontmatter.ts');

const specs = '.ptah/specs/';

function git(...args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8' });
  } catch (error) {
    console.warn(
      `Warning: cannot read staged specs. CI will check task.md files. ${error.message}`,
    );
    process.exit(process.exitCode ?? 0);
  }
}

// Include both sides of moves. A fully removed folder needs no carrier.
const changed = git(
  'diff',
  '--cached',
  '--no-renames',
  '--name-only',
  '-z',
  '--',
  specs,
);
const folders = new Set();
for (const path of changed.split('\0')) {
  const slash = path.indexOf('/', specs.length);
  if (slash !== -1) folders.add(path.slice(specs.length, slash));
}

const remaining = new Set();
const carriers = new Set();
for (const path of git('ls-files', '-z', '--', specs).split('\0')) {
  const slash = path.indexOf('/', specs.length);
  if (slash === -1) continue;
  const id = path.slice(specs.length, slash);
  remaining.add(id);
  if (path === `${specs}${id}/task.md`) carriers.add(id);
}

for (const id of folders) {
  if (!remaining.has(id)) continue;
  const path = `${specs}${id}/task.md`;
  let reason = 'missing from the index';
  if (carriers.has(id)) {
    const result = parseTaskFile(id, git('cat-file', 'blob', `:${path}`), {
      knownFolders: remaining,
    });
    if (result.kind === 'task' && result.task.frontmatterValid) continue;
    reason =
      result.kind === 'excluded'
        ? result.excluded.reason
        : result.task.validationIssues.map((issue) => issue.code).join(', ');
  }
  console.error(
    `Cannot commit: ${path} (${reason}). Stage a valid task.md and retry.`,
  );
  process.exitCode = 1;
}
