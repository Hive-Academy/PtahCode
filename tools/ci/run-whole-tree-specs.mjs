#!/usr/bin/env node
// Runs every whole-tree guard spec, without the Nx cache and also when its
// project is not affected. One Jest run for each project.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { jestRunResult, skipLine } from '../../scripts/preflight.mjs';
import { WHOLE_TREE_SPECS } from './whole-tree-specs.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

export function jestConfig(spec, exists) {
  let dir = path.posix.dirname(spec);
  while (dir !== '.') {
    for (const name of [
      'jest.config.ts',
      'jest.config.cts',
      'jest.config.cjs',
    ]) {
      if (exists(`${dir}/${name}`)) return `${dir}/${name}`;
    }
    dir = path.posix.dirname(dir);
  }
  throw new Error(`no Jest config for ${spec}`);
}

/** The specs by Jest config. scripts/ has its own uncached CI step. */
export function groupSpecs(specs, exists) {
  const groups = new Map();
  for (const spec of specs.filter((s) => !s.startsWith('scripts/'))) {
    if (!exists(spec)) throw new Error(`listed spec does not exist: ${spec}`);
    const config = jestConfig(spec, exists);
    groups.set(config, [...(groups.get(config) ?? []), spec]);
  }
  return groups;
}

/**
 * Runs each group and returns one message for each failed group.
 * `run(args, cwd, capture)` runs Jest and returns `{ status, stdout }`.
 * A spec that the config ignores (`testMatch`, `testPathIgnorePatterns`) is
 * silently left out of a run, so each spec must first show in `--listTests`.
 * A test that did not run fails the group, with the rule of preflight.
 */
export function runGroups(groups, run, root) {
  const failed = [];
  for (const [config, specs] of groups) {
    console.log(`\n== ${config}: ${specs.length} guard spec(s)`);
    // As Nx runs a test target: the project is the working folder.
    const cwd = path.join(root, path.dirname(config));
    const args = [
      `--config=${path.join(root, config)}`,
      '--coverage=false',
      '--maxWorkers=2',
      '--passWithNoTests=false',
      '--runTestsByPath',
      ...specs.map((spec) => path.join(root, spec)),
    ];
    const list = run([...args, '--listTests', '--json'], cwd, true);
    if (list.status !== 0) {
      failed.push(`${config}: jest --listTests failed`);
      continue;
    }
    // The config can print before the list: the list is the last JSON line.
    const json = list.stdout.split('\n').findLast((l) => l.startsWith('['));
    const listed = new Set(
      JSON.parse(json ?? '[]').map((file) => path.resolve(file)),
    );
    const missing = specs.filter(
      (spec) => !listed.has(path.resolve(root, spec)),
    );
    if (missing.length) {
      failed.push(`${config}: Jest does not run ${missing.join(', ')}`);
      continue;
    }
    const dir = mkdtempSync(path.join(os.tmpdir(), 'whole-tree-specs-'));
    const report = path.join(dir, 'report.json');
    const { status } = run(
      [...args, '--json', `--outputFile=${report}`],
      cwd,
      false,
    );
    const { problem, skips } = jestRunResult(
      existsSync(report) ? readFileSync(report, 'utf8') : null,
      '',
      specs,
      undefined,
      root,
    );
    rmSync(dir, { recursive: true, force: true });
    for (const skip of skips) console.log(skipLine(skip));
    if (status !== 0 || problem)
      failed.push(`${config}: ${problem ?? 'specs failed'}`);
  }
  return failed;
}

function main() {
  const jest = createRequire(import.meta.url).resolve('jest/bin/jest');
  const groups = groupSpecs(WHOLE_TREE_SPECS, (file) =>
    existsSync(path.join(ROOT, file)),
  );
  const failed = runGroups(
    groups,
    (args, cwd, capture) =>
      spawnSync(process.execPath, [jest, ...args], {
        cwd,
        encoding: 'utf8',
        stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
      }),
    ROOT,
  );
  if (failed.length) {
    console.error(`\nWhole-tree guard specs failed:\n${failed.join('\n')}`);
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
