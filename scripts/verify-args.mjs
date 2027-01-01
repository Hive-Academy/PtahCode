// Argument logic and file eligibility for scripts/verify.mjs. No import-time side effects, so
// scripts/verify-args.test.mjs can import it without starting a run.

import { parseArgs } from 'node:util';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export function splitList(values) {
  return (values ?? [])
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter(Boolean);
}

// Returns one entry per Nx run: { targetList, label, args }. `args` are the
// arguments after the nx binary. Mixed runs give lint/typecheck first, then
// tests. `--related` gives one test run that Jest limits to the tests related
// to the files changed since the base (`--changedSince`).
export function planPhases(values, passthrough = [], lintParallel = 2) {
  const targets = splitList(values.targets);
  const projects = splitList(values.projects);
  const base = values.base ?? 'main';
  if (values.related) {
    if (!projects.length) throw new Error('--related needs projects: -p a,b');
    if (targets.some((target) => target !== 'test'))
      throw new Error('--related runs the test target only: remove -t');
  }
  const requested = values.related
    ? ['test']
    : targets.length
      ? targets
      : ['lint', 'test', 'typecheck'];
  const nonTest = requested.filter((target) => target !== 'test');
  const phases =
    requested.includes('test') && nonTest.length
      ? [nonTest, ['test']]
      : [requested];
  const label = projects.length ? projects.join(',') : `affected vs ${base}`;
  return phases.map((phase) => {
    const targetList = phase.join(',');
    const args = projects.length
      ? ['run-many', '-t', targetList, '-p', projects.join(',')]
      : ['affected', '-t', targetList, `--base=${base}`];
    if (!projects.length && values.head) args.push(`--head=${values.head}`);
    args.push(`--parallel=${phase.includes('test') ? 1 : lintParallel}`);
    if (values.related) args.push(`--changedSince=${base}`);
    args.push(...passthrough);
    return {
      targetList,
      label: values.related ? `${label}, related to ${base}` : label,
      args,
    };
  });
}

export function parseVerifyArgs(argv) {
  const separator = argv.indexOf('--');
  const own = separator === -1 ? argv : argv.slice(0, separator);
  const passthrough = separator === -1 ? [] : argv.slice(separator + 1);
  const { values } = parseArgs({
    args: own,
    options: {
      projects: { type: 'string', short: 'p', multiple: true },
      targets: { type: 'string', short: 't', multiple: true },
      base: { type: 'string', default: 'main' },
      head: { type: 'string' },
      related: { type: 'boolean', default: false },
      task: { type: 'string' },
      exec: { type: 'boolean', default: false },
      light: { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
      'check-token': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (
    values.light &&
    (!values.exec || values.status || values['check-token'] || values.help)
  )
    throw new Error('--light is only supported with --exec');
  return { values, passthrough };
}

// Deliberately narrow: no shell syntax, globbing, option-like path segments,
// absolute paths or traversal. The predicate must confirm each actual file.
function namedFile(file, pattern, isFile, requireSubdirectory = false) {
  if (typeof file !== 'string') return false;
  const relative = file.startsWith('./') ? file.slice(2) : file;
  const segments = relative.split('/');
  if (requireSubdirectory && segments.length < 2) return false;
  if (
    !segments.every(
      (part) => /^[\w.][\w.-]*$/.test(part) && part !== '.' && part !== '..',
    )
  )
    return false;
  if (!pattern.test(segments.at(-1))) return false;
  try {
    return isFile(file) === true;
  } catch {
    return false;
  }
}

export function useLightPool(values, argv, isFile = () => false) {
  if (!values.light) return false;
  if (!values.exec || values.status || values['check-token'] || values.help)
    throw new Error('--light is only supported with --exec');
  if (argv[0] !== 'npx') return false;
  const source = /\.(?:[cm]?[jt]s|[jt]sx)$/;
  if (argv[1] === 'jest') {
    const files = argv.slice(7);
    return (
      argv[2] === '--config' &&
      namedFile(argv[3], /^jest\.config\.(?:ts|cjs|cts)$/, isFile, true) &&
      argv[4] === '--runInBand' &&
      argv[5] === '--coverage=false' &&
      argv[6] === '--runTestsByPath' &&
      files.length >= 1 &&
      files.length <= 4 &&
      files.every((file) =>
        namedFile(file, /\.(?:spec|test)\.(?:[cm]?[jt]s|[jt]sx)$/, isFile),
      )
    );
  }
  if (argv[1] === 'tsc')
    return (
      argv.length === 5 &&
      argv[2] === '--noEmit' &&
      ['--project', '-p'].includes(argv[3]) &&
      namedFile(argv[4], /^tsconfig(?:\.[\w-]+)*\.json$/, isFile, true)
    );
  if (argv[1] === 'eslint') {
    const files = argv.slice(2);
    return (
      files.length >= 1 &&
      files.length <= 8 &&
      files.every((file) => namedFile(file, source, isFile))
    );
  }
  return false;
}

// Resolve cwd first so a symlinked checkout path is fine, but require every
// named file to retain its lexical path within that real cwd. This rejects
// both a symlink file and a symlink in any of its relative ancestors.
export function isDirectFile(
  file,
  { cwd = process.cwd, realpath = realpathSync, stat = statSync } = {},
) {
  try {
    const expected = path.resolve(realpath(cwd()), file);
    return realpath(expected) === expected && stat(expected).isFile();
  } catch {
    return false;
  }
}
