import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('assign-test-shard.mjs', import.meta.url));
const weights = JSON.parse(
  readFileSync(
    new URL('../../.github/ci/test-weights.json', import.meta.url),
    'utf8',
  ),
);
const workflow = readFileSync(
  new URL('../../.github/workflows/ci.yml', import.meta.url),
  'utf8',
);

const run = (affected, args) =>
  spawnSync(process.execPath, [script, ...args.map(String)], {
    encoding: 'utf8',
    env: { ...process.env, AFFECTED_PROJECTS: affected },
  });

function shards(projects, count, kind) {
  return Array.from({ length: count }, (_, index) => {
    const result = run(JSON.stringify(projects), [index + 1, count, kind]);
    assert.equal(result.status, 0, result.stderr);
    const output = /^projects=(.*)$/m.exec(result.stdout);
    assert.ok(output, result.stdout);
    return output[1] ? output[1].split(',') : [];
  });
}

for (const [kind, count, known] of [
  ['test', 4, Object.keys(weights.projects)],
  ['typecheck', 2, Object.keys(weights.typecheck.projects)],
]) {
  const affectedSets = {
    'every weighted project and two without a weight': [
      ...known,
      'no-weight',
      '@scope/no-weight',
    ],
    'a part of the projects in reverse order': known.slice(0, 7).reverse(),
    'one project': ['no-weight'],
    'no project': [],
  };
  for (const [name, affected] of Object.entries(affectedSets)) {
    test(`the ${kind} shards hold ${name} exactly once`, () => {
      const assigned = shards(affected, count, kind).flat();
      assert.deepEqual(assigned.sort(), [...affected].sort());
    });
  }
}

test('each shard job gets the same split for any input order', () => {
  const projects = Object.keys(weights.typecheck.projects);
  assert.deepEqual(
    shards(projects, 2, 'typecheck'),
    shards([...projects].reverse(), 2, 'typecheck'),
  );
});

test('bad input fails and prints no project list', () => {
  const cases = [
    ['', [1, 2, 'typecheck']],
    ['{}', [1, 2, 'typecheck']],
    ['["a b"]', [1, 2, 'typecheck']],
    ['["a"]', [3, 2, 'typecheck']],
    ['["a"]', [1, 2, 'lint']],
  ];
  for (const [affected, args] of cases) {
    const result = run(affected, args);
    assert.notEqual(result.status, 0, `${affected} ${args}`);
    assert.equal(result.stdout, '');
  }
});

test('the typecheck job runs both targets over every shard of the split', () => {
  const job = workflow.slice(
    workflow.indexOf('\n  typecheck:\n'),
    workflow.indexOf('\n  test-shard:\n'),
  );
  assert.match(job, /shard: \[1, 2\]\n/);
  assert.match(
    job,
    /show projects --affected -t typecheck typecheck-spec --json/,
  );
  assert.match(
    job,
    /assign-test-shard\.mjs "\$\{\{ matrix\.shard \}\}" 2 typecheck /,
  );
  assert.match(job, /run-many -t typecheck typecheck-spec -p /);
});
