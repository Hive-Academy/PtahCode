// Tests for the error reporting guard (scripts/check-no-error-reporting.mjs).
//
//   node scripts/verify.mjs --exec --task no-error-reporting-test -- node --test scripts/check-no-error-reporting.test.mjs
//
// Every sample is invented and built from parts so this file never matches
// the guard itself.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  checkFiles,
  findViolations,
  isAllowed,
} from './check-no-error-reporting.mjs';

const V = 'sen' + 'try';
const SCOPE = '@' + V + '/';
const RAVEN = 'ra' + 'ven';
const EXPORTER = '@opentelemetry/' + 'exporter-trace-otlp-http';
const DEFINE = '__' + V.toUpperCase() + '_DSN__';
const INGEST = `https://k@o1.${'ingest.'}us.${V}.io/2`;
const DSN = `https://${'a1'.repeat(16)}@o1.example.invalid/2`;
const Q = "'";

const FIXTURES =
  'libs/frontend/webview-e2e-harness/src/lib/scenarios/marketplace/marketplace.fixtures.ts';

const rules = (hits) => hits.map((h) => h.rule);

test('dependency: flags every reporting package in every dependency field', () => {
  for (const field of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ]) {
    for (const name of [`${SCOPE}node`, RAVEN, `${RAVEN}-js`, EXPORTER]) {
      const text = JSON.stringify({ [field]: { [name]: '1.0.0' } }, null, 2);
      const hits = findViolations('package.json', text);
      assert.deepEqual(rules(hits), ['dependency'], `${field} ${name}`);
      assert.equal(hits[0].line, 3, `${field} ${name}`);
    }
  }
});

test('dependency: ignores other packages, other fields and broken JSON', () => {
  const clean = JSON.stringify({
    name: 'x',
    dependencies: {
      '@opentelemetry/api': '1',
      [`${RAVEN}ous`]: '1',
      zod: '1',
    },
    keywords: [`${SCOPE}node`],
  });
  assert.deepEqual(findViolations('libs/x/package.json', clean), []);
  assert.deepEqual(findViolations('package.json', '{ not json'), []);
  // Only files named package.json carry dependencies.
  const listed = JSON.stringify({ dependencies: { [`${SCOPE}node`]: '1' } });
  assert.deepEqual(findViolations('tsconfig.json', listed), []);
});

test('lock: flags top-level, nested and exporter entries in package-lock.json', () => {
  const lock = [
    '{',
    '  "packages": {',
    '    "node_modules/@opentelemetry/api": {',
    `    "node_modules/${SCOPE}core": {`,
    `    "node_modules/a/node_modules/${SCOPE}utils": {`,
    `    "node_modules/${EXPORTER}": {`,
    `      "resolved": "https://registry.example.invalid/${SCOPE}core.tgz"`,
    '  }',
    '}',
  ].join('\n');
  const hits = findViolations('package-lock.json', lock);
  assert.deepEqual(rules(hits), ['lock', 'lock', 'lock']);
  assert.deepEqual(
    hits.map((h) => h.line),
    [4, 5, 6],
  );
  assert.deepEqual(findViolations('other-lock.json', lock), []);
});

test('lock: flags legacy reporting packages, not names that only start with them', () => {
  const lock = [
    '{',
    '  "packages": {',
    `    "node_modules/${RAVEN}": {`,
    `    "node_modules/a/node_modules/${RAVEN}-js": {`,
    `    "node_modules/${RAVEN}ous": {`,
    `    "node_modules/${RAVEN}-js-extra": {`,
    '  }',
    '}',
  ].join('\n');
  const hits = findViolations('package-lock.json', lock);
  assert.deepEqual(rules(hits), ['lock', 'lock']);
  assert.deepEqual(
    hits.map((h) => h.line),
    [3, 4],
  );
});

test('import: flags import, require, dynamic import and jest mocks anywhere', () => {
  const lines = [
    `import * as X from ${Q}${SCOPE}node${Q};`,
    `import ${Q}${SCOPE}node${Q};`,
    `export { a } from ${Q}${SCOPE}core${Q};`,
    `} from "${SCOPE}node";`,
    'const X = await import(`' + SCOPE + 'node`);',
    `const X = require(${Q}${SCOPE}node${Q});`,
    `const p = require.resolve(${Q}${SCOPE}node${Q});`,
    `const R = require(${Q}${RAVEN}${Q});`,
    `import R from ${Q}${RAVEN}-js${Q};`,
    `import T from ${Q}${RAVEN}/transports${Q};`,
    `jest.mock(${Q}${SCOPE}node${Q}, () => ({}));`,
    `jest.doMock(${Q}${SCOPE}node${Q});`,
    `jest.requireActual(${Q}${SCOPE}node${Q});`,
  ];
  for (const file of [
    'apps/a/src/x.ts',
    'libs/b/src/x.tsx',
    'tools/c/x.js',
    'scripts/x.mjs',
    'plugins/p/x.cjs',
  ]) {
    for (const line of lines) {
      assert.deepEqual(
        rules(findViolations(file, line)),
        ['import'],
        `${file}: ${line}`,
      );
    }
  }
});

test('import: ignores plain strings, look-alike names and non-source files', () => {
  for (const line of [
    `const id = ${Q}${SCOPE}mcp-server${Q};`,
    `import W from ${Q}${RAVEN}wood${Q};`,
    `const r = require(${Q}@acme/${V}-like${Q});`,
    `// see ${SCOPE}node for details`,
  ]) {
    assert.deepEqual(findViolations('libs/x/src/a.ts', line), [], line);
  }
  const imp = `import * as X from ${Q}${SCOPE}node${Q};`;
  assert.deepEqual(findViolations('docs/readme.md', imp), []);
  assert.deepEqual(findViolations('apps/a/config.json', imp), []);
});

test('text: flags the DSN define, an ingest URL and a DSN-shaped URL', () => {
  for (const [file, line, reason] of [
    [
      'apps/a/esbuild.config.cjs',
      `${DEFINE}: ${Q}${Q},`,
      'build-time DSN define',
    ],
    ['.github/workflows/x.yml', `url: ${INGEST}`, 'reporting ingest URL'],
    ['libs/x/src/a.ts', `const dsn = ${Q}${DSN}${Q};`, 'DSN-shaped URL'],
    [
      'apps/a/project.json',
      `"dsn": "${DSN.replace('https', 'http')}"`,
      'DSN-shaped URL',
    ],
    ['deploy/Dockerfile', `ENV DSN=${DSN}`, 'DSN-shaped URL'],
    ['scripts/x.sh', `export X=${INGEST}`, 'reporting ingest URL'],
  ]) {
    const hits = findViolations(file, line);
    assert.deepEqual(
      hits.map((h) => [h.rule, h.line, h.reason]),
      [['text', 1, reason]],
      `${file}: ${line}`,
    );
  }
});

test('env, .mts and .cts files: text rule, and the import rule for sources', () => {
  for (const file of [
    '.env',
    'apps/a/.env.local',
    'apps/a/.env.production',
    'x.env',
  ]) {
    assert.deepEqual(rules(findViolations(file, `DSN=${DSN}`)), ['text'], file);
  }
  assert.deepEqual(rules(findViolations('apps/a/env.local', `DSN=${DSN}`)), []);
  assert.deepEqual(rules(findViolations('docs/.env.md', `DSN=${DSN}`)), []);
  const imp = `import * as X from ${Q}${SCOPE}node${Q};`;
  for (const file of ['libs/x/src/a.mts', 'libs/x/src/b.cts']) {
    assert.deepEqual(rules(findViolations(file, imp)), ['import'], file);
    assert.deepEqual(rules(findViolations(file, DSN)), ['text'], file);
  }
  const read = () => `DSN=${DSN}`;
  assert.deepEqual(
    checkFiles(['apps/a/.env.local', 'libs/x/src/a.mts'], read).map(
      (f) => f.file,
    ),
    ['apps/a/.env.local', 'libs/x/src/a.mts'],
  );
});

test('text: ignores loopback, short keys and Markdown', () => {
  assert.deepEqual(
    findViolations('a.ts', `${Q}http://public@127.0.0.1:9/1${Q}`),
    [],
  );
  assert.deepEqual(
    findViolations('a.ts', `https://${'a'.repeat(31)}@o1.example.invalid/2`),
    [],
  );
  assert.deepEqual(
    findViolations('docs/x.md', `${DEFINE} ${INGEST} ${DSN}`),
    [],
  );
});

test('allowances: exact path and exact prefix, all rules', () => {
  for (const rule of ['dependency', 'lock', 'import', 'text']) {
    assert.equal(isAllowed(FIXTURES, rule), true, rule);
    assert.equal(
      isAllowed('tools/mcp-bench/questions/q.json', rule),
      true,
      rule,
    );
  }
  assert.equal(isAllowed(FIXTURES.replace('.ts', '.spec.ts'), 'import'), false);
  assert.equal(isAllowed(`x/${FIXTURES}`, 'text'), false);
  assert.equal(isAllowed('tools/mcp-bench-x/q.json', 'text'), false);
  assert.equal(isAllowed('tools/other/q.json', 'text'), false);
});

test('allowances: the legal pages are exempt from the text rule only', () => {
  const page = 'libs/web/legal/src/lib/privacy-page.component.ts';
  assert.equal(isAllowed(page, 'text'), true);
  assert.equal(isAllowed(page, 'import'), false);
  assert.equal(isAllowed('libs/web/legal/package.json', 'dependency'), false);
  assert.equal(isAllowed(`x${page}`, 'text'), false);
});

test('checkFiles applies the allowances and skips unread files', () => {
  const imp = `import * as X from ${Q}${SCOPE}node${Q};`;
  const files = {
    'libs/x/src/a.ts': imp,
    [FIXTURES]: `${imp}\n${DSN}`,
    'tools/mcp-bench/src/b.ts': imp,
    'libs/web/legal/src/c.ts': `${imp}\n${INGEST}`,
    'libs/web/legal/package.json': JSON.stringify({
      dependencies: { [`${SCOPE}node`]: '1' },
    }),
    'docs/d.md': imp,
    'apps/missing.ts': null,
  };
  const read = (file) => {
    assert.notEqual(file, 'docs/d.md', 'Markdown is never read');
    return files[file] ?? null;
  };
  const failures = checkFiles(Object.keys(files), read);
  assert.deepEqual(
    failures.map((f) => `${f.file}:${f.line}:${f.rule}`),
    [
      'libs/x/src/a.ts:1:import',
      'libs/web/legal/src/c.ts:1:import',
      'libs/web/legal/package.json:1:dependency',
    ],
  );
});

test('the CLI prints file:line: reason and exits 1, 0 when clean, 2 on arguments', () => {
  const script = fileURLToPath(
    new URL('./check-no-error-reporting.mjs', import.meta.url),
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-error-reporting-'));
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  try {
    git('init', '-q');
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'ok.ts'), 'export const a = 1;\n');
    git('add', '.');
    const clean = spawnSync(process.execPath, [script], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(clean.status, 0, clean.stderr);

    fs.writeFileSync(
      path.join(dir, 'src', 'bad.ts'),
      `// invented\nimport * as X from ${Q}${SCOPE}node${Q};\n`,
    );
    git('add', '.');
    const dirty = spawnSync(process.execPath, [script], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(dirty.status, 1);
    assert.match(dirty.stderr, /^src\/bad\.ts:2: imports a reporting SDK$/m);

    const withArg = spawnSync(process.execPath, [script, '--all'], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(withArg.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
