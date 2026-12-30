import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';

import {
  configReads,
  isCovered,
  outsideReads,
  problems,
  setupFiles,
} from './check-outside-reads.mjs';
import { groupSpecs, runGroups } from './run-whole-tree-specs.mjs';

const tracked = new Set(['libs', 'libs/b/src/x.ts', 'CLAUDE.md']);
const reads = (source) =>
  outsideReads('libs/a/src/a.spec.ts', source, 'libs/a', (p) => tracked.has(p));

test('finds a path that leaves the project', () => {
  assert.deepEqual(
    reads(`const root = resolve(__dirname, '../../..');
      readFileSync(join(root, 'libs/b/src/x.ts'));`),
    ['libs/b/src/x.ts'],
  );
  assert.deepEqual(reads(`const f = '../../b/src/x.ts'; read(f);`), [
    'libs/b/src/x.ts',
  ]);
  assert.deepEqual(
    reads(`const root = join(__dirname, '../../..'); readdirSync(root);`),
    ['.'],
  );
});

test('a fake absolute path of a spec is not a read', () => {
  assert.deepEqual(reads('const files = [`/w/${name}.ts`];'), []);
  assert.deepEqual(reads(`const root = '/workspace'; join(root, 'libs');`), []);
});

test('follows a string concatenation with __dirname', () => {
  assert.deepEqual(reads(`readFileSync(__dirname + '/../../../CLAUDE.md');`), [
    'CLAUDE.md',
  ]);
});

test('follows new URL with import.meta.url', () => {
  assert.deepEqual(
    reads(`readFileSync(new URL('../../../CLAUDE.md', import.meta.url));`),
    ['CLAUDE.md'],
  );
});

test('normalizes a template path and keeps its known leading part', () => {
  const claude = ['CLAUDE.md'];
  assert.deepEqual(
    reads('readFileSync(`${__dirname}/../../../CLAUDE.md`);'),
    claude,
  );
  assert.deepEqual(
    reads('const f = `${__dirname}/../../../CLAUDE.md`; readFileSync(f);'),
    claude,
  );
  assert.deepEqual(
    reads(
      'const R = join(__dirname, "../../.."); readFileSync(`${R}/${name}`);',
    ),
    ['.'],
  );
});

test('resolves a chained new URL with a folder base', () => {
  for (const up of ['../../../', '../../..']) {
    assert.deepEqual(
      reads(`const root = new URL('${up}', import.meta.url);
        readFileSync(new URL('CLAUDE.md', root));`),
      ['CLAUDE.md'],
    );
  }
});

test('follows fileURLToPath and pathname of a new URL', () => {
  const url = `new URL('../../../CLAUDE.md', import.meta.url)`;
  assert.deepEqual(reads(`readFileSync(fileURLToPath(${url}));`), [
    'CLAUDE.md',
  ]);
  assert.deepEqual(reads(`readFileSync(${url}.pathname);`), ['CLAUDE.md']);
});

test('follows __filename and a string that starts with ./..', () => {
  assert.deepEqual(
    reads(`readFileSync(join(__filename, '../../../../CLAUDE.md'));`),
    ['CLAUDE.md'],
  );
  assert.deepEqual(reads(`read('./../../../CLAUDE.md');`), ['CLAUDE.md']);
});

test('follows import.meta.dirname', () => {
  assert.deepEqual(
    reads(`readFileSync(join(import.meta.dirname, '../../..', 'CLAUDE.md'));`),
    ['CLAUDE.md'],
  );
});

test('follows a relative string into a dot folder', () => {
  const found = outsideReads(
    'libs/a/src/a.spec.ts',
    `read('../../../.github/ci.yml');`,
    'libs/a',
    (p) => p === '.github/ci.yml',
  );
  assert.deepEqual(found, ['.github/ci.yml']);
});

test('finds the setup files that a Jest config names', () => {
  assert.deepEqual(
    setupFiles(
      'libs/a/jest.config.ts',
      `export default {
        setupFiles: ['reflect-metadata', '<rootDir>/env.cjs'],
        setupFilesAfterEnv: ['<rootDir>/src/test-setup.ts', '<rootDir>/../b.ts'],
        roots: ['<rootDir>/src'],
      };
      const more = {
        setupFiles: ['./a.ts', join(__dirname, 'src', 'b.ts')],
      };`,
      'libs/a',
    ),
    [
      'libs/a/env.cjs',
      'libs/a/src/test-setup.ts',
      'libs/a/a.ts',
      'libs/a/src/b.ts',
    ],
  );
});

test('ignores paths inside the project and traversal test values', () => {
  assert.deepEqual(reads(`readFileSync(join(__dirname, 'x.json'));`), []);
  assert.deepEqual(reads(`expect(safe('../../..')).toBe(false);`), []);
});

test('limit: a path built by a helper in another file is not seen', () => {
  // A computed tail after a root that this file names is seen, as the root.
  assert.deepEqual(
    reads(`const root = join(__dirname, '../../..');
      readFileSync(join(root, process.env.NAME));`),
    ['.'],
  );
  // The detector reads one file at a time. Here `repoFile` of another file
  // joins the workspace root, and nothing is reported. Only the uncached run
  // of a spec that is listed by hand protects such a read.
  assert.deepEqual(
    reads(`import { repoFile } from './repo-file';
      readFileSync(repoFile('CLAUDE.md'));`),
    [],
  );
});

const graph = {
  nodes: {
    a: {
      data: {
        root: 'libs/a',
        targets: {
          test: { inputs: ['^production', '{workspaceRoot}/plugins/**/*'] },
        },
      },
    },
    b: { data: { root: 'libs/b', targets: {} } },
  },
  dependencies: { a: [{ target: 'b' }] },
};

const isFolder = (target) => !/\.\w+$/.test(target);
const covered = (
  target,
  testInputs = graph.nodes.a.data.targets.test.inputs,
  namedInputs = {},
) =>
  isCovered(
    target,
    'a',
    {
      ...graph,
      nodes: {
        ...graph.nodes,
        a: {
          data: { root: 'libs/a', targets: { test: { inputs: testInputs } } },
        },
      },
    },
    namedInputs,
    isFolder,
  );

test('covers declared inputs and dependency production files only', () => {
  assert.equal(covered('libs/b/src/x.ts'), true);
  assert.equal(covered('plugins'), true);
  assert.equal(covered('libs/b/src/x.spec.ts'), false);
  assert.equal(covered('CLAUDE.md'), false);
  assert.equal(covered('.'), false);
});

test('a git hash-object runtime input covers the files that it names', () => {
  const { namedInputs } = JSON.parse(
    readFileSync(new URL('../../nx.json', import.meta.url), 'utf8'),
  );
  for (const file of ['package.json', 'package-lock.json']) {
    assert.equal(covered(file, ['jestRuntime'], namedInputs), true);
    assert.equal(covered(file, ['rootPackageHash'], namedInputs), true);
    assert.equal(covered(file, [{ runtime: 'node -v' }]), false);
  }
  const inputs = [{ runtime: 'git hash-object package.json' }];
  assert.equal(covered('package.json', inputs), true);
  assert.equal(covered('package-lock.json', inputs), false);
  assert.equal(covered('libs/x/package.json', inputs), false);
});

test('covers a folder only when every file below it is hashed', () => {
  const inputs = (pattern) => [`{workspaceRoot}/${pattern}`];
  assert.equal(covered('plugins', inputs('plugins/**/*')), true);
  assert.equal(covered('plugins/x', inputs('plugins/**')), true);
  assert.equal(covered('plugins', inputs('plugins/*')), false);
  assert.equal(covered('plugins', inputs('plugins/**/*.md')), false);
  assert.equal(covered('plugins/x', inputs('plugins/*')), false);
  // `^production` leaves out the specs of a dependency folder.
  assert.equal(covered('libs/b', ['^production']), false);
  assert.equal(covered('libs/b/src', ['^production']), false);
  assert.equal(covered('libs/b', ['^default']), true);
  assert.equal(covered('libs/b/src/x.spec.ts', ['^default']), true);
  assert.equal(
    covered('libs/b', ['^production', '{workspaceRoot}/libs/b/**/*']),
    true,
  );
});

test('finds the paths of a Jest config that leave the project', () => {
  const files = new Set([
    'libs/ui/src/test-setup.ts',
    'libs/ui/src',
    'base.js',
  ]);
  assert.deepEqual(
    configReads(
      'libs/a/jest.config.ts',
      `export default {
        setupFilesAfterEnv: ['<rootDir>/../ui/src/test-setup.ts'],
        moduleNameMapper: { '^u/(.*)$': '<rootDir>/../ui/src/$1' },
        coverageDirectory: '../../coverage/libs/a',
        snapshotSerializers: ['<rootDir>/src/x.js'],
      };
      require('../../base');`,
      'libs/a',
      (p) => files.has(p),
    ),
    ['base.js', 'libs/ui/src', 'libs/ui/src/test-setup.ts'],
  );
});

test('fails an unlisted spec, and a new path of an exempt spec', () => {
  const found = [{ file: 's', project: 'a', targets: ['.', 'CLAUDE.md'] }];
  const never = () => false;
  assert.equal(problems(found, [], {}, never).length, 1);
  assert.equal(problems(found, ['s'], {}, never).length, 0);
  assert.match(
    problems(found, [], { s: { paths: ['.'] } }, never)[0],
    /: CLAUDE\.md$/,
  );
});

test('groups guard specs by Jest config and refuses a missing spec', () => {
  const files = new Set(['libs/a/src/a.spec.ts', 'libs/a/jest.config.ts']);
  assert.deepEqual(
    [
      ...groupSpecs(['libs/a/src/a.spec.ts', 'scripts/x.spec.ts'], (f) =>
        files.has(f),
      ),
    ],
    [['libs/a/jest.config.ts', ['libs/a/src/a.spec.ts']]],
  );
  assert.throws(() => groupSpecs(['libs/a/gone.spec.ts'], (f) => files.has(f)));
});

test('fails a listed spec that Jest does not run', () => {
  const groups = new Map([
    ['libs/a/jest.config.ts', ['libs/a/src/a.spec.ts', 'libs/a/src/b.spec.ts']],
  ]);
  const calls = [];
  const runner =
    (found, states = ['passed']) =>
    (args) => {
      const listing = args.includes('--listTests');
      calls.push(listing);
      if (!listing) writeReport(args, found, states);
      return { status: 0, stdout: `a warning\n${JSON.stringify(found)}\n` };
    };
  const failed = runGroups(groups, runner(['/w/libs/a/src/a.spec.ts']), '/w');
  assert.equal(failed.length, 1);
  assert.match(failed[0], /does not run libs\/a\/src\/b\.spec\.ts$/);
  assert.deepEqual(calls, [true]);

  calls.length = 0;
  const all = ['/w/libs/a/src/a.spec.ts', '/w/libs/a/src/b.spec.ts'];
  assert.deepEqual(runGroups(groups, runner(all), '/w'), []);
  assert.deepEqual(calls, [true, false]);

  const skipped = runGroups(groups, runner(all, ['pending']), '/w');
  assert.equal(skipped.length, 1);
  assert.match(
    skipped[0],
    /1 skipped or todo tests in libs\/a\/src\/a\.spec\.ts/,
  );
});

/** The Jest JSON report that a passed run writes, one test state per file. */
function writeReport(args, files, states) {
  const flag = '--outputFile=';
  const file = args.find((arg) => arg.startsWith(flag)).slice(flag.length);
  writeFileSync(
    file,
    JSON.stringify({
      success: true,
      numTotalTestSuites: files.length,
      numFailedTests: 0,
      numFailedTestSuites: 0,
      numRuntimeErrorTestSuites: 0,
      numPendingTests: states[0] === 'pending' ? files.length : 0,
      numTodoTests: 0,
      testResults: files.map((name) => ({
        name,
        assertionResults: states.map((status) => ({ status })),
      })),
    }),
  );
}
