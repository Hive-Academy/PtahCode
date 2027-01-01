import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { createIgnoredPredicate } = createRequire(import.meta.url)('./git-ignored.cjs');

// Git-ignored files (.DS_Store, Thumbs.db) are not in a clean checkout, so the
// gate leaves them out. A new file that git does not ignore is still checked.
const isIgnored = createIgnoredPredicate(process.cwd(), ['plugins', '.claude']);

// Drift in agent-lanes/SKILL.md, session-handoff/SKILL.md and
// ptah-surface-authoring/references/ptah-ui.md predates TASK_2026_2576.
// Reconciling these files is a separate task. Only byte differences are allowed.
const ALLOWLIST = new Set([
  'plugins/ptah-core/skills/agent-lanes/SKILL.md',
  'plugins/ptah-core/skills/session-handoff/SKILL.md',
  'plugins/ptah-core/skills/ptah-surface-authoring/references/ptah-ui.md',
]);

const unvisited = new Set(ALLOWLIST);

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

// Never follow links, even at a mirror root or in an unpaired skill.
function isDirectory(path, required = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isDirectory()) return true;
  if (stat?.isSymbolicLink()) fail(`Symlink not allowed: ${path}`);
  else if (stat) fail(`Expected directory: ${path}`);
  else if (required) fail(`Cannot find "${path}". Run this from the repository root.`);
  return false;
}

function entries(root) {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => {
      if (isIgnored(`${root}/${entry.name}`)) return false;
      if (entry.isFile() || entry.isDirectory()) return true;
      const reason = entry.isSymbolicLink() ? 'Symlink not allowed' : 'Unsupported entry';
      fail(`${reason}: ${root}/${entry.name}`);
      return false;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function skillTree(root, prefix = '', result = new Set()) {
  for (const entry of entries(root)) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) {
      result.add(path + '/');
      skillTree(root + '/' + entry.name, path + '/', result);
    } else result.add(path);
  }
  return result;
}

function compareFile(path, copy, label) {
  unvisited.delete(path);
  if (!readFileSync(path).equals(readFileSync(copy))) {
    if (ALLOWLIST.has(path)) console.log(`Known drift: ${path}`);
    else fail(`${label} bytes differ: ${path}`);
  } else if (ALLOWLIST.has(path)) {
    fail(`Files now match. Delete the allowlist entry for ${path}`);
  }
}

function compareSkill(source, mirror, shipped, local) {
  for (const path of [...new Set([...shipped, ...local])].sort()) {
    const copy = `${mirror}/${path}`;
    const directory = path.endsWith('/');
    const kind = directory ? 'directory' : 'file';
    if (!shipped.has(path)) fail(`Extra mirror ${kind}: ${copy}`);
    else if (!local.has(path)) fail(`Missing mirror ${kind}: ${copy}`);
    else if (!directory) compareFile(`${source}/${path}`, copy, 'Skill');
  }
}

function inventory(root, kind, required = false) {
  const items = new Map();
  if (!isDirectory(root, required)) return items;
  for (const entry of entries(root)) {
    const path = `${root}/${entry.name}`;
    if (kind === 'skills') {
      if (entry.isDirectory()) items.set(entry.name, skillTree(path));
      else fail(`Loose file in skills root: ${path}`);
    } else if (entry.name.endsWith('.md')) {
      if (entry.isFile()) items.set(entry.name, path);
      else fail(`Expected command file: ${path}`);
    }
  }
  return items;
}

function checkMirrors(plugins, kind) {
  const localRoot = `.claude/${kind}`;
  const mirrors = inventory(localRoot, kind, true);
  const shippedNames = new Set();
  let checked = 0;
  for (const plugin of plugins) {
    const root = `plugins/${plugin.name}/${kind}`;
    for (const [name, item] of inventory(root, kind)) {
      shippedNames.add(name);
      const source = `${root}/${name}`;
      if (!mirrors.has(name)) {
        console.log(`Plugin only: ${source}`);
        continue;
      }
      if (kind === 'skills') compareSkill(source, `${localRoot}/${name}`, item, mirrors.get(name));
      else compareFile(item, mirrors.get(name), 'Command');
      checked++;
    }
  }
  for (const name of mirrors.keys()) {
    if (!shippedNames.has(name)) console.log(`Local only: ${localRoot}/${name}`);
  }
  return checked;
}

if (isDirectory('plugins', true) && isDirectory('.claude', true)) {
  const plugins = entries('plugins').filter((entry) => entry.isDirectory());
  const skills = checkMirrors(plugins, 'skills');
  const commands = checkMirrors(plugins, 'commands');
  for (const path of unvisited) fail(`Remove stale allowlist entry: ${path}`);
  console.log(`Checked ${skills} skill mirrors and ${commands} command mirrors.`);
}
