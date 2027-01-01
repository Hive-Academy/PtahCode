// Tests for the argument logic of scripts/verify.mjs.
//
//   node --test scripts/verify-args.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import path from 'node:path';

import {
  isDirectFile,
  parseVerifyArgs,
  planPhases,
  useLightPool,
} from './verify-args.mjs';

test('default run is nx affected for lint and typecheck, then test', () => {
  const phases = planPhases({ base: 'main' });
  assert.deepEqual(
    phases.map((phase) => phase.args),
    [
      ['affected', '-t', 'lint,typecheck', '--base=main', '--parallel=2'],
      ['affected', '-t', 'test', '--base=main', '--parallel=1'],
    ],
  );
});

test('projects use run-many and keep the extra arguments last', () => {
  const [phase] = planPhases(
    { base: 'main', projects: ['a,b'], targets: ['test'] },
    ['--testPathPatterns=foo'],
  );
  assert.deepEqual(phase.args, [
    'run-many',
    '-t',
    'test',
    '-p',
    'a,b',
    '--parallel=1',
    '--testPathPatterns=foo',
  ]);
});

test('--related runs only tests with --changedSince before extra arguments', () => {
  const phases = planPhases(
    { base: 'origin/main', projects: ['a'], related: true },
    ['--verbose'],
  );
  assert.equal(phases.length, 1);
  assert.deepEqual(phases[0].args, [
    'run-many',
    '-t',
    'test',
    '-p',
    'a',
    '--parallel=1',
    '--changedSince=origin/main',
    '--verbose',
  ]);
  assert.match(phases[0].label, /related to origin\/main/);
});

test('--related accepts an explicit test target', () => {
  const phases = planPhases({
    base: 'main',
    projects: ['a'],
    targets: ['test'],
    related: true,
  });
  assert.equal(phases[0].targetList, 'test');
});

test('--related without projects is an error', () => {
  assert.throws(
    () => planPhases({ base: 'main', related: true }),
    /--related needs projects/,
  );
});

test('--related with a target other than test is an error', () => {
  assert.throws(
    () =>
      planPhases({
        base: 'main',
        projects: ['a'],
        targets: ['lint,test'],
        related: true,
      }),
    /test target only/,
  );
});

test('affected keeps a custom base, the head and the lint parallel value', () => {
  const phases = planPhases(
    { base: 'origin/main', head: 'HEAD~1' },
    ['--skip-nx-cache'],
    4,
  );
  assert.deepEqual(
    phases.map((phase) => phase.args),
    [
      [
        'affected',
        '-t',
        'lint,typecheck',
        '--base=origin/main',
        '--head=HEAD~1',
        '--parallel=4',
        '--skip-nx-cache',
      ],
      [
        'affected',
        '-t',
        'test',
        '--base=origin/main',
        '--head=HEAD~1',
        '--parallel=1',
        '--skip-nx-cache',
      ],
    ],
  );
  assert.deepEqual(
    phases.map((phase) => `${phase.targetList} (${phase.label})`),
    [
      'lint,typecheck (affected vs origin/main)',
      'test (affected vs origin/main)',
    ],
  );
});

test('run-many ignores the head and labels the run with the projects', () => {
  const [phase] = planPhases({
    base: 'main',
    head: 'HEAD~1',
    projects: ['a', 'b'],
    targets: ['lint'],
  });
  assert.deepEqual(phase.args, [
    'run-many',
    '-t',
    'lint',
    '-p',
    'a,b',
    '--parallel=2',
  ]);
  assert.equal(phase.label, 'a,b');
});

test('--related with an explicit test target still adds --changedSince', () => {
  const [phase] = planPhases({
    base: 'main',
    projects: ['a'],
    targets: ['test'],
    related: true,
  });
  assert.ok(phase.args.includes('--changedSince=main'));
});

const lightExec = { exec: true, light: true };
const jest = (
  files = ['src/a.spec.ts'],
  config = 'apps/foo/jest.config.ts',
) => [
  'npx',
  'jest',
  '--config',
  config,
  '--runInBand',
  '--coverage=false',
  '--runTestsByPath',
  ...files,
];
const existing = new Set([
  'apps/foo/jest.config.ts',
  'apps/foo/jest.config.cjs',
  'apps/foo/tsconfig.json',
  './apps/foo/jest.config.ts',
  './apps/foo/tsconfig.spec.json',
  'apps/foo/tsconfig.spec.json',
  ...Array.from({ length: 9 }, (_, i) => `src/f${i}.ts`),
  'src/a.spec.ts',
  'src/b.test.tsx',
  'src/c.test.cjs',
  'src/d.spec.js',
  './src/a.spec.ts',
]);
const isFile = (file) => existing.has(file);

test('light accepts exact focused Jest, tsc and ESLint commands at their limits', () => {
  const commands = [
    jest(),
    jest(
      ['src/a.spec.ts', 'src/b.test.tsx', 'src/c.test.cjs', 'src/d.spec.js'],
      'apps/foo/jest.config.cjs',
    ),
    jest(['./src/a.spec.ts']),
    jest(['src/a.spec.ts'], './apps/foo/jest.config.ts'),
    ['npx', 'tsc', '--noEmit', '-p', './apps/foo/tsconfig.spec.json'],
    ['npx', 'tsc', '--noEmit', '--project', 'apps/foo/tsconfig.json'],
    ['npx', 'tsc', '--noEmit', '-p', 'apps/foo/tsconfig.spec.json'],
    ['npx', 'eslint', 'src/f0.ts'],
    ['npx', 'eslint', ...Array.from({ length: 8 }, (_, i) => `src/f${i}.ts`)],
  ];
  for (const argv of commands)
    assert.equal(useLightPool(lightExec, argv, isFile), true, argv.join(' '));
});

test('heavy remains the default, including unknown commands and arguments', () => {
  for (const argv of [
    jest(),
    ['sh', '-c', 'anything'],
    ['npx', 'eslint', '--unknown'],
  ]) {
    assert.equal(
      useLightPool({ exec: true }, argv, () => {
        throw Error('must not inspect');
      }),
      false,
    );
  }
  assert.equal(useLightPool({}, []), false);
  const parsed = parseVerifyArgs([
    '--exec',
    '--',
    'npx',
    'eslint',
    '--unknown',
  ]);
  assert.deepEqual(parsed.passthrough, ['npx', 'eslint', '--unknown']);
  assert.equal(parsed.values.light, false);
  assert.throws(() => parseVerifyArgs(['--unknown']), /Unknown option/);
});

test('light rejects wrapper misuse and preserves the command argv', () => {
  for (const flags of [
    [],
    ['--status'],
    ['--check-token'],
    ['--help'],
    ['--exec', '--status'],
    ['--exec', '--check-token'],
  ]) {
    assert.throws(
      () => parseVerifyArgs(['--light', ...flags]),
      /only supported with --exec/,
    );
  }
  assert.throws(
    () => useLightPool({ light: true }, jest(), isFile),
    /only supported with --exec/,
  );
  const parsed = parseVerifyArgs([
    '--light',
    '--exec',
    '--task',
    'focused',
    '--',
    ...jest(),
  ]);
  assert.equal(parsed.values.light, true);
  assert.deepEqual(parsed.passthrough, jest());
});

test('nonallowlisted light requests fall back to heavy without modifying argv', () => {
  const commands = [
    [],
    ['npx'],
    ['npx', 'nx', 'test'],
    ['npm', 'exec', 'jest'],
    ['sh', '-c', jest().join(' ')],
    ['npx.cmd', ...jest().slice(1)],
    jest([]),
    jest(Array(5).fill('src/a.spec.ts')),
    jest(['src/f0.ts']),
    jest(['src/a.spec.ts'], 'jest.config.js'),
    jest().filter((arg) => arg !== '--runInBand'),
    jest().map((arg) => (arg === '--coverage=false' ? '--coverage' : arg)),
    [...jest(), '--watch'],
    [...jest(), '--unknown'],
    [
      'npx',
      'jest',
      '--runInBand',
      '--config',
      'apps/foo/jest.config.ts',
      '--coverage=false',
      '--runTestsByPath',
      'src/a.spec.ts',
    ],
    ['npx', 'tsc', '--noEmit', '--project', 'apps/foo'],
    ['npx', 'tsc', '--noEmit', '-p', 'other.json'],
    ['npx', 'tsc', '--noEmit', '-p', 'tsconfig.json', '--watch'],
    ['npx', 'tsc', '--noEmit', '--project=tsconfig.json'],
    ['npx', 'eslint'],
    ['npx', 'eslint', ...Array(9).fill('src/f0.ts')],
    ['npx', 'eslint', 'src/f0.ts', '--fix'],
  ];
  for (const argv of commands) {
    const before = [...argv];
    assert.equal(useLightPool(lightExec, argv, isFile), false, argv.join(' '));
    assert.deepEqual(argv, before);
  }
});

test('unsafe paths cannot enter light even when a predicate claims they exist', () => {
  for (const file of [
    '../a.ts',
    'src/../a.ts',
    '/tmp/a.ts',
    'C:/a.ts',
    'src\\a.ts',
    'src/*.ts',
    'src/?.ts',
    'src/[a].ts',
    'src/{a,b}.ts',
    '-a.ts',
    'src/-a.ts',
    'src//a.ts',
    'src/./a.ts',
    'a b.ts',
    'a;echo.ts',
    '$(echo).ts',
    '`echo`.ts',
    'a|b.ts',
    'a&b.ts',
    'a>out.ts',
    'a\nb.ts',
    'src',
    '.',
  ]) {
    assert.equal(
      useLightPool(lightExec, ['npx', 'eslint', file], () => true),
      false,
      file,
    );
  }
});

test('all named files must exist and be files, including configuration files', () => {
  for (const argv of [
    jest(['missing.spec.ts']),
    jest(['src/a.spec.ts'], 'missing/jest.config.ts'),
    ['npx', 'tsc', '--noEmit', '-p', 'missing/tsconfig.json'],
    ['npx', 'eslint', 'src/f0.ts', 'missing.ts'],
  ]) {
    assert.equal(useLightPool(lightExec, argv, isFile), false);
  }
  for (const predicate of [
    () => false,
    () => {
      throw Error('unreadable');
    },
    () => ({ isFile: true }),
  ]) {
    assert.equal(useLightPool(lightExec, jest(), predicate), false);
  }
  assert.equal(useLightPool(lightExec, jest()), false);
});

test('light requires subdirectory project configs even when root files exist', () => {
  for (const prefix of ['', './']) {
    for (const config of [
      'tsconfig.json',
      'tsconfig.base.json',
      'tsconfig.spec.json',
    ]) {
      for (const flag of ['--project', '-p']) {
        const argv = ['npx', 'tsc', '--noEmit', flag, prefix + config];
        assert.equal(
          useLightPool(lightExec, argv, () => true),
          false,
          argv.join(' '),
        );
      }
    }
    for (const config of [
      'jest.config.ts',
      'jest.config.cjs',
      'jest.config.cts',
    ]) {
      const argv = jest(['src/a.spec.ts'], prefix + config);
      assert.equal(
        useLightPool(lightExec, argv, () => true),
        false,
        argv.join(' '),
      );
    }
  }
});

test('direct file predicate accepts normalized files relative to real cwd', () => {
  const realCwd = path.resolve('real-checkout');
  const cwdAlias = path.resolve('checkout-alias');
  const fs = {
    cwd: () => cwdAlias,
    realpath: (file) => (file === cwdAlias ? realCwd : file),
    stat: (file) => ({
      isFile: () => file === path.join(realCwd, 'apps/foo/tsconfig.json'),
    }),
  };
  assert.equal(isDirectFile('apps/foo/tsconfig.json', fs), true);
  assert.equal(isDirectFile('./apps/foo/tsconfig.json', fs), true);
  assert.equal(isDirectFile('apps/foo', fs), false);
});

test('light rejects symlinked configs, specs and source files, including ancestors', () => {
  const realCwd = path.resolve('real-checkout');
  const cases = [
    [
      ['npx', 'tsc', '--noEmit', '-p', 'apps/foo/tsconfig.base.json'],
      'apps/foo/tsconfig.base.json',
    ],
    [jest(), 'apps/foo/jest.config.ts'],
    [jest(), 'src/a.spec.ts'],
    [['npx', 'eslint', 'src/a.ts'], 'src/a.ts'],
  ];
  for (const [argv, linked] of cases) {
    for (const target of [path.basename(linked), `elsewhere/${linked}`]) {
      const fs = {
        cwd: () => realCwd,
        realpath: (file) =>
          file === path.resolve(realCwd, linked)
            ? path.resolve(realCwd, target)
            : file,
        stat: () => ({ isFile: () => true }),
      };
      assert.equal(
        useLightPool(lightExec, argv, (file) => isDirectFile(file, fs)),
        false,
        `${linked} -> ${target}`,
      );
    }
  }
});

test('cwd, realpath and stat errors all fall back to heavy', () => {
  const realCwd = path.resolve('real-checkout');
  const fail = () => {
    throw new Error('filesystem unavailable');
  };
  const base = {
    cwd: () => realCwd,
    realpath: (file) => file,
    stat: () => ({ isFile: () => true }),
  };
  for (const override of [
    { cwd: fail },
    { realpath: fail },
    { realpath: (file) => (file === realCwd ? file : fail()) },
    { stat: fail },
    { stat: () => ({ isFile: () => false }) },
  ]) {
    assert.equal(
      useLightPool(lightExec, jest(), (file) =>
        isDirectFile(file, { ...base, ...override }),
      ),
      false,
    );
  }
});

test('light accepts all four web cts configs with exact focused Jest arguments', () => {
  const configs = [
    'libs/web/core/jest.config.cts',
    'libs/web/landing/jest.config.cts',
    'libs/web/legal/jest.config.cts',
    'libs/web/ui/jest.config.cts',
  ];
  const files = new Set([...existing, ...configs]);
  for (const config of configs) {
    const argv = jest(['src/a.spec.ts'], config);
    const before = [...argv];
    assert.equal(
      useLightPool(lightExec, argv, (file) => files.has(file)),
      true,
    );
    assert.deepEqual(argv, before);
    assert.equal(
      useLightPool({ exec: true }, argv, (file) => files.has(file)),
      false,
    );
    assert.equal(
      useLightPool(lightExec, argv, isFile),
      false,
      'missing config',
    );
    assert.equal(
      useLightPool(lightExec, jest(['missing.spec.ts'], config), (file) =>
        files.has(file),
      ),
      false,
      'missing spec',
    );
  }
});

test('cts configs preserve root, unsafe path, broad run, worker and lookalike guards', () => {
  const config = 'libs/web/core/jest.config.cts';
  const commands = [
    ...[
      'jest.config.cts',
      './jest.config.cts',
      '../libs/web/core/jest.config.cts',
      'libs/web/../core/jest.config.cts',
      '/libs/web/core/jest.config.cts',
      'libs/web/*/jest.config.cts',
      'libs/web/core;echo/jest.config.cts',
      'libs/web/core/jest.config.mts',
      'libs/web/core/jest.config.js',
      'libs/web/core/jest.config.cts.bak',
      'libs/web/core/not-jest.config.cts',
    ].map((file) => jest(['src/a.spec.ts'], file)),
    jest([], config),
    jest(Array(5).fill('src/a.spec.ts'), config),
    jest(['src'], config),
    jest(['src/*.spec.ts'], config),
    jest(['../a.spec.ts'], config),
    jest(['src/a.spec.ts'], config).filter((arg) => arg !== '--runTestsByPath'),
    jest(['src/a.spec.ts'], config).filter((arg) => arg !== '--runInBand'),
    ...['--watch', '--unknown', '--maxWorkers=2', '--runInBand=false'].map(
      (flag) => [...jest(['src/a.spec.ts'], config), flag],
    ),
    ...['--maxWorkers=2', '--maxWorkers', '2'].map((flag) =>
      jest(['src/a.spec.ts'], config).map((arg) =>
        arg === '--runInBand' ? flag : arg,
      ),
    ),
  ];
  for (const argv of commands) {
    const before = [...argv];
    assert.equal(
      useLightPool(lightExec, argv, () => true),
      false,
      argv.join(' '),
    );
    assert.deepEqual(argv, before);
  }
});
