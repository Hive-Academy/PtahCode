#!/usr/bin/env node
// Guards the Nx test cache. A spec that reads a file which is not in the hash
// of its `test` task can replay a stale pass. Each such spec must be:
//   - listed in WHOLE_TREE_SPECS (CI always runs it, without the cache), or
//   - covered: the path is in the `test` inputs of its project, or is a
//     production file of a project that it depends on, or
//   - in EXEMPT, with the paths and the reason.
// The detector is static. It follows path expressions from `__dirname` and
// `process.cwd()`, and relative path strings that name a tracked file. In a
// Jest config it also follows `<rootDir>/../` and `../` strings. It scans
// specs, the setup files of each Jest config, fixtures, harnesses and test
// folders, but not other helper modules that a spec imports.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import ts from 'typescript';

import { EXEMPT } from './outside-read-exemptions.mjs';
import { WHOLE_TREE_SPECS } from './whole-tree-specs.mjs';

const P = path.posix;
// A virtual workspace root, so that the result does not depend on the checkout.
// No spec writes this name, so a fake absolute path (`/w/x`, `/workspace`) is
// not taken for a read of the repository.
const W = '/__outside_reads_root__';
export const ROOT_PATH = '.';

const SOURCE = /\.[cm]?[tj]sx?$/;
const TEST_FILE =
  /\.(spec|test)\.[cm]?[tj]sx?$|(^|\/)(testing|test-utils|test-helpers|__tests__)\/|(^|\/)__fixtures__\/|\.(spec|test)[-.]?(helpers?|utils?|harness)\.[cm]?tsx?$|\.(fixtures?|harness)\.[cm]?tsx?$/;
const ROOT_SEARCH =
  /\b(existsSync|statSync)\([^;]{0,80}['"](nx\.json|\.git)['"]|\b(function|const)\s+(find|locate)\w*(Workspace|Repo|Monorepo)Root\b/;

export function isTestFile(file) {
  return SOURCE.test(file) && TEST_FILE.test(file);
}

/**
 * The paths outside `projectRoot` that the source of `file` reaches.
 * `exists(path)` tells whether a workspace path is a tracked file or folder.
 * `.` is the workspace root; `root-search` is a walk up to find it.
 */
export function outsideReads(file, source, projectRoot, exists) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const here = P.join(W, P.dirname(file));
  const project = P.join(W, projectRoot);
  const names = new Map();
  const bases = new Set([here, project]);
  const relative = new Set();
  const found = new Set();

  const inRepo = (value) => value === W || value.startsWith(`${W}/`);
  const report = (value) => {
    if (!inRepo(value) || value === project) return;
    if (value.startsWith(`${project}/`) || value.includes('/node_modules'))
      return;
    const target = value.slice(W.length + 1).replace(/\/$/, '');
    if (!target) found.add(ROOT_PATH);
    else if (target.startsWith('dist/') || exists(target)) found.add(target);
  };

  const isPlus = (node) =>
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken;
  const isUrl = (node) =>
    ts.isNewExpression(node) && node.expression.getText(tree) === 'URL';

  const evaluate = (node) => {
    if (!node) return undefined;
    if (ts.isStringLiteralLike(node)) return node.text;
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node)
    )
      return evaluate(node.expression);
    if (ts.isIdentifier(node)) {
      if (node.text === '__dirname') return here;
      if (node.text === '__filename') return P.join(W, file);
      return names.get(node.text);
    }
    if (ts.isPropertyAccessExpression(node)) {
      const text = node.getText(tree);
      if (text === 'import.meta.dirname') return here;
      if (text === 'import.meta.url') return P.join(W, file);
      return node.name.text === 'pathname'
        ? evaluate(node.expression)
        : undefined;
    }
    if (isPlus(node)) {
      const left = evaluate(node.left);
      if (left === undefined) return undefined;
      const right = evaluate(node.right);
      // As for join: keep the known leading part of a path.
      if (right === undefined) return left.startsWith(W) ? left : undefined;
      const text = left + right;
      return text.startsWith(W) ? P.normalize(text) : text;
    }
    if (isUrl(node)) {
      const [target, base] = (node.arguments ?? []).map(evaluate);
      if (target === undefined || !base?.startsWith(W)) return undefined;
      // URL rules: a base that ends in `/` is a folder, any other a file.
      return decodeURIComponent(new URL(target, `file://${base}`).pathname);
    }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      for (const span of node.templateSpans) {
        const value = evaluate(span.expression);
        // As for join: keep the known leading part of a path.
        if (value === undefined)
          return text.startsWith(W) ? P.normalize(text) : undefined;
        text += value + span.literal.text;
      }
      return text.startsWith(W) ? P.normalize(text) : text;
    }
    if (!ts.isCallExpression(node)) return undefined;
    const callee = node.expression.getText(tree);
    if (callee === 'process.cwd') return project;
    if (callee === 'fileURLToPath') return evaluate(node.arguments[0]);
    const name = callee.split('.').pop();
    if (name === 'dirname') {
      const value = evaluate(node.arguments[0]);
      return value === undefined ? undefined : P.dirname(value);
    }
    if (name !== 'join' && name !== 'resolve') return undefined;
    // Keep the known leading parts: join(ROOT, 'libs', variable) reaches libs.
    const parts = [];
    for (const argument of node.arguments) {
      const value = evaluate(argument);
      if (value === undefined) break;
      parts.push(value);
    }
    if (!parts.some((part) => part.startsWith(W))) return undefined;
    return name === 'join' ? P.join(...parts) : P.resolve(...parts);
  };

  const onlyBuildsPath = (node) => {
    const { parent } = node;
    if (ts.isVariableDeclaration(parent)) return true;
    if (isPlus(parent) || isUrl(parent)) return true;
    if (ts.isPropertyAccessExpression(parent))
      return parent.name.text === 'pathname' && onlyBuildsPath(parent);
    if (!ts.isCallExpression(parent)) return false;
    const callee = parent.expression.getText(tree);
    if (callee === 'fileURLToPath') return onlyBuildsPath(parent);
    return /(^|\.)(join|resolve|dirname)$/.test(callee);
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const value = evaluate(node.initializer);
      if (value !== undefined) {
        names.set(node.name.text, value);
        if (inRepo(value)) bases.add(value);
      }
    }
    // A path that only builds another path is not a read: report its use.
    if (
      (ts.isCallExpression(node) ||
        ts.isTemplateExpression(node) ||
        isPlus(node) ||
        isUrl(node) ||
        (ts.isIdentifier(node) && names.has(node.text))) &&
      !onlyBuildsPath(node)
    ) {
      const value = evaluate(node);
      if (value !== undefined) report(value);
    }
    if (
      ts.isStringLiteralLike(node) &&
      /^(\.\/)?(\.\.\/)+(?!\.\.)[^/]/.test(node.text)
    ) {
      const call = ts.isCallExpression(node.parent) ? node.parent : undefined;
      const callee = call?.expression.getText(tree) ?? '';
      if (!/^(import|require)\b|^jest\./.test(callee)) relative.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);

  for (const text of relative) {
    for (const base of bases) {
      const value = P.join(base, text);
      if (value !== W) report(value);
    }
  }
  if (ROOT_SEARCH.test(source)) found.add('root-search');
  return [...found].sort();
}

/**
 * The paths outside `projectRoot` that a Jest config names with `<rootDir>/../`
 * or `../`. `rootDir` is the project folder. Output folders are not reads.
 */
export function configReads(file, source, projectRoot, exists) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found = new Set();
  const visit = (node) => {
    if (
      ts.isPropertyAssignment(node) &&
      /^['"]?(coverageDirectory|outputDirectory)\b/.test(
        node.name.getText(tree),
      )
    )
      return;
    if (ts.isStringLiteralLike(node)) {
      const text = node.text.replace(/^<rootDir>\//, './');
      if (/^(\.\/)?\.\.(\/|$)/.test(text)) {
        // Keep the leading part: a capture group or a glob reads its folder.
        const parts = text.split('/');
        const end = parts.findIndex((part) => /[$*(){}[\]|]/.test(part));
        const literal = parts.slice(0, end < 0 ? undefined : end).join('/');
        const value = P.join(W, projectRoot, literal).replace(/\/$/, '');
        const target = value.slice(W.length + 1) || ROOT_PATH;
        const inside =
          target === projectRoot || target.startsWith(`${projectRoot}/`);
        if (!inside && !target.includes('node_modules')) {
          // A module specifier can leave out its extension.
          const hit = ['', '.ts', '.js', '.cjs']
            .map((extension) => `${target}${extension}`)
            .find((name) => name === ROOT_PATH || exists(name));
          if (hit) found.add(hit);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return [...found].sort();
}

/** The files of the project that a Jest config names as setup files. */
export function setupFiles(file, source, projectRoot) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found = [];
  // A setup file outside the project is a read of the config itself.
  const add = (value) => {
    if (value.startsWith(`${projectRoot}/`)) found.push(value);
  };
  const collect = (node) => {
    if (ts.isStringLiteralLike(node)) {
      const local = /^(<rootDir>|\.)\//.exec(node.text)?.[0];
      if (local) add(P.join(projectRoot, node.text.slice(local.length)));
      return;
    }
    if (ts.isCallExpression(node)) {
      const [first, ...rest] = node.arguments;
      if (
        first?.getText(tree) === '__dirname' &&
        rest.every((part) => ts.isStringLiteralLike(part))
      ) {
        add(P.join(P.dirname(file), ...rest.map((part) => part.text)));
        return;
      }
    }
    ts.forEachChild(node, collect);
  };
  const visit = (node) => {
    if (
      ts.isPropertyAssignment(node) &&
      /^['"]?setupFiles(AfterEnv)?\b/.test(node.name.getText(tree))
    )
      collect(node.initializer);
    else ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

// A runtime input that prints the blob hash of each file that it names.
const HASH_OBJECT = /^git hash-object (.+)$/;

/** Tells whether `test` of `project` hashes the workspace path `target`. */
export function isCovered(target, project, graph, namedInputs, isFolder) {
  if (target === ROOT_PATH || target === 'root-search') return false;
  const folder = isFolder(target);
  // A folder is covered only when a pattern takes every file below it.
  const matches = (file, pattern) => {
    if (!folder) return path.matchesGlob(file, pattern);
    const base = /^(.*?)\/\*\*(\/\*)?$/.exec(pattern)?.[1];
    return Boolean(base) && (file === base || file.startsWith(`${base}/`));
  };
  const expand = (inputs) =>
    inputs.flatMap((input) =>
      typeof input === 'string' && namedInputs[input]
        ? expand(namedInputs[input])
        : [input],
    );
  const inputs = expand(graph.nodes[project].data.targets.test.inputs ?? []);
  const declared = inputs.some(
    (input) =>
      typeof input === 'string' &&
      input.startsWith('{workspaceRoot}/') &&
      matches(target, input.slice('{workspaceRoot}/'.length)),
  );
  const hashed = inputs.some((input) =>
    HASH_OBJECT.exec(input.runtime ?? '')?.[1]
      .split(' ')
      .includes(target),
  );
  if (declared || hashed) return true;
  // `production` hashes only a part of a dependency folder.
  const all = inputs.includes('^default');
  if (!all && (folder || !inputs.includes('^production'))) return false;
  const seen = new Set();
  const queue = [project];
  while (queue.length) {
    for (const edge of graph.dependencies[queue.pop()] ?? []) {
      if (seen.has(edge.target) || !graph.nodes[edge.target]) continue;
      seen.add(edge.target);
      queue.push(edge.target);
    }
  }
  seen.delete(project);
  // `production` leaves out the specs and test configuration of a dependency.
  const testOnly =
    /\.(spec|test)\.[cm]?[tj]sx?(\.snap)?$|(^|\/)(jest\.config\.[cm]?[tj]s|tsconfig\.spec\.json|test-setup\.[tj]s|eslint\.config\.mjs|\.eslintrc\.json)$/;
  return (
    (all || !testOnly.test(target)) &&
    [...seen].some((name) => {
      const { root } = graph.nodes[name].data;
      return target === root || target.startsWith(`${root}/`);
    })
  );
}

/** Problems for a set of specs with their outside reads. */
export function problems(reads, listed, exempt, covered) {
  const out = [];
  for (const { file, project, targets } of reads) {
    if (listed.includes(file)) continue;
    const open = targets.filter(
      (target) =>
        !covered(target, project) && !exempt[file]?.paths.includes(target),
    );
    if (open.length)
      out.push(`${file} reads outside ${project}: ${open.join(', ')}`);
  }
  return out;
}

async function main() {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { createProjectGraphAsync } = await import('@nx/devkit');
  const graph = await createProjectGraphAsync();
  const nxJson = JSON.parse(readFileSync(path.join(root, 'nx.json'), 'utf8'));
  const namedInputs = nxJson.namedInputs ?? {};
  const files = execFileSync('git', ['ls-files'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 27,
  })
    .split('\n')
    .filter(Boolean);
  const folders = new Set();
  for (const file of files) {
    for (let dir = P.dirname(file); dir !== '.'; dir = P.dirname(dir))
      folders.add(dir);
  }
  const tracked = new Set([...files, ...folders]);
  const projects = Object.values(graph.nodes)
    .filter((node) => node.data.targets?.test)
    .sort((a, b) => b.data.root.length - a.data.root.length);

  const isJestConfig = (file) => /(^|\/)jest\.config\.[cm]?[tj]s$/.test(file);
  const ownerOf = (file) =>
    projects.find((n) => file.startsWith(`${n.data.root}/`));
  const read = (file) => readFileSync(path.join(root, file), 'utf8');
  const scanned = new Set(
    files.filter((f) => isTestFile(f) || isJestConfig(f)),
  );
  for (const config of files.filter(isJestConfig)) {
    const owner = ownerOf(config);
    if (!owner) continue;
    for (const file of setupFiles(config, read(config), owner.data.root)) {
      if (tracked.has(file)) scanned.add(file);
    }
  }

  const reads = [];
  for (const file of scanned) {
    const owner = ownerOf(file);
    if (!owner || !existsSync(path.join(root, file))) continue;
    const detect = isJestConfig(file) ? configReads : outsideReads;
    const targets = detect(file, read(file), owner.data.root, (target) =>
      tracked.has(target),
    );
    if (targets.length) reads.push({ file, project: owner.name, targets });
  }

  const found = problems(reads, WHOLE_TREE_SPECS, EXEMPT, (target, project) =>
    isCovered(target, project, graph, namedInputs, (t) => folders.has(t)),
  );
  for (const file of [...WHOLE_TREE_SPECS, ...Object.keys(EXEMPT)]) {
    if (!tracked.has(file)) found.push(`${file} is listed but does not exist`);
  }
  if (found.length) {
    console.error(found.join('\n'));
    console.error(
      `\n${found.length} problem(s). A cached test task cannot see these files. ` +
        'Add the spec to tools/ci/whole-tree-specs.mjs, or add the path to the ' +
        'project `test` inputs, or add an exemption with its reason to ' +
        'tools/ci/outside-read-exemptions.mjs.',
    );
    process.exit(1);
  }
  console.log(
    `Outside reads: ${reads.length} test files, helpers and Jest configs read outside their project; all are listed, hashed or exempt.`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
