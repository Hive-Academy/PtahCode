// node scripts/check-task-carrier-pr-gate.mjs [base-ref] [head-ref]
// Compare committed snapshots at the PR merge base and head, independent of
// the checkout (which can be GitHub's synthetic merge commit).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The @ptah-extension/task-specs barrel also loads VS Code services. Load
// its pure parser directly and resolve its shared imports via workspace paths.
const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const { options } = require('ts-node').register({
  project: root + 'tsconfig.base.json',
  swc: true,
  compilerOptions: { module: 'CommonJS', moduleResolution: 'node' },
}).config;
require('tsconfig-paths').register({ baseUrl: root, paths: options.paths });
const {
  parseTaskFile,
} = require('../libs/backend/task-specs/src/lib/task-frontmatter.ts');

// The carrier reader, shared with check-task-phase-status.mjs.
export { parseTaskFile };

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

// Tree IDs include every tracked descendant, including dotfiles. Comparing
// IDs catches renames and deletions even when another file replaces task.md.
// A fully removed folder has no head tree and needs no carrier.
function folders(cwd, ref) {
  const entries = git(cwd, 'ls-tree', '-z', '-d', ref, '--', '.ptah/specs/');
  const result = new Map();
  for (const entry of entries.split('\0').filter(Boolean)) {
    const [metadata, path] = splitEntry(entry);
    result.set(path.slice('.ptah/specs/'.length), metadata.split(' ')[2]);
  }
  return result;
}

function splitEntry(entry) {
  const tab = entry.indexOf('\t');
  return [entry.slice(0, tab), entry.slice(tab + 1)];
}

function carrier(cwd, tree) {
  const entry = git(cwd, 'ls-tree', '-z', tree, '--', 'task.md');
  return entry ? splitEntry(entry)[0] : null;
}

export function checkTrees(cwd, base, head) {
  const before = folders(cwd, base);
  const after = folders(cwd, head);
  const failures = [];
  const warnings = [];
  let checked = 0;
  for (const [id, tree] of after) {
    const oldTree = before.get(id);
    if (tree === oldTree) continue;
    checked++;
    const file = carrier(cwd, tree);
    const path = JSON.stringify(`.ptah/specs/${id}/task.md`);
    let reason = file ? 'expected a regular file' : 'missing task.md';
    if (file?.startsWith('100')) {
      const raw = git(cwd, 'cat-file', 'blob', file.split(' ')[2]);
      const result = parseTaskFile(id, raw, { knownFolders: after.keys() });
      if (result.kind === 'task') {
        for (const issue of result.task.validationIssues) {
          warnings.push(`${path} ${issue.code}`);
        }
        continue;
      }
      reason = result.excluded.reason;
    }
    // Same mode and object ID (or absent in both) proves the same exclusion
    // on the base. Only optional link warnings depend on other folders.
    if (oldTree && carrier(cwd, oldTree) === file) {
      warnings.push(`${path} ${reason} (pre-existing, task.md untouched)`);
    } else {
      failures.push(`${path} ${reason}`);
    }
  }
  return { checked, failures, warnings };
}

export function runGate(cwd, base, head) {
  const { checked, failures, warnings } = checkTrees(cwd, base, head);
  for (const warning of warnings) console.warn('WARNING', warning);
  for (const failure of failures) console.error('FAIL', failure);
  console.log(
    `Task carriers: ${checked} checked, ${failures.length} failures, ${warnings.length} warnings`,
  );
  return failures.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [
    base = `origin/${process.env.GITHUB_BASE_REF || 'main'}`,
    head = 'HEAD',
  ] = process.argv.slice(2);
  const cwd = process.cwd();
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
  process.exitCode = runGate(cwd, ancestor, tip);
}
