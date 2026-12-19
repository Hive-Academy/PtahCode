import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { main, type CliDeps } from './export-learning-set';
import { buildRows } from './learning-set/build-rows';
import { attempt, HOUR, OPTIONS, pull, run, T0, toSource } from './learning-set/fixtures.test-support';
import { scanForPrivateData } from './learning-set/scan';
import { parseSource } from './learning-set/source-schema';
import { assertDisjoint, LeakError, splitRows } from './learning-set/split';
import { planExport, verifyExport, writeExport } from './learning-set/write-export';

const IDENTITY = { username: 'sampleuser', homedir: '/srv/sampleuser' };
const many = (count: number, change: (n: number) => object = () => ({})) =>
  Array.from({ length: count }, (_, i) => [run(i + 1, change(i + 1)), pull(i + 1)]).flat();
const rowsOf = (records: readonly unknown[]) => buildRows(parseSource(toSource(records)), OPTIONS);

describe('split', () => {
  it('holds out the newest 20% and reports the cut-off', () => {
    const split = splitRows(rowsOf(many(10)).rows);
    expect(split.heldout.map((row) => row.record.decided_at).sort())
      .toEqual([T0 + 9 * HOUR, T0 + 10 * HOUR]);
    expect(split.cutoff).toBe(T0 + 9 * HOUR);
    expect(split.train).toHaveLength(8);
  });

  it('never divides a task, also when a rejected pull request joins two', () => {
    const records = many(10, (n) => (n === 1 ? { task_id: 'x' } : n === 10 ? { task_id: 'y' } : {}));
    const bridge = [
      run(50, { task_id: 'x', decision: null }),
      run(50, { run_id: 'run-50b', task_id: 'y' }), pull(50),
    ];
    const split = splitRows(rowsOf([...records, ...bridge]).rows);
    const heldout = split.heldout.map((row) => row.record.decided_at);
    expect(heldout).toContain(T0 + 10 * HOUR);
    expect(heldout).toContain(T0 + HOUR);
  });

  it('drops a training row whose result came after the cut-off', () => {
    const records = many(10);
    records[1] = pull(1, { ci_attempts: [attempt(1, { completed_at: T0 + 20 * HOUR })] });
    const split = splitRows(rowsOf(records).rows);
    expect(split.droppedLateLabels).toBe(1);
    expect(split.train).toHaveLength(7);
  });

  it('keeps a stored cut-off when newer rows arrive', () => {
    expect(splitRows(rowsOf(many(20)).rows, T0 + 9 * HOUR).heldout).toHaveLength(12);
  });

  it('fails when a row, pull request or task is in both parts', () => {
    const [a, b] = rowsOf(many(2)).rows;
    expect(() => assertDisjoint({ train: [a], heldout: [b] })).not.toThrow();
    expect(() => assertDisjoint({ train: [a], heldout: [a] })).toThrow(LeakError);
    for (const name of ['group_id', 'task_group_id'] as const) {
      const leaked = { ...b, record: { ...b.record, [name]: a.record[name] } };
      expect(() => assertDisjoint({ train: [a], heldout: [leaked] })).toThrow(LeakError);
    }
  });
});

describe('Q11 scan', () => {
  it.each([
    ['email', 'a person@example.com b'],
    ['home path', '"/home/dev/x"'],
    ['IP address', '10.1.2.3'],
    ['phone number', '+201234567890'],
    ['secret', `ghp_${'a1'.repeat(15)}`],
    ['secret', `{"note":"${'0a'.repeat(32)}"}`],
    ['user name', '"lane":"SampleUser-lane"'],
    ['home folder', 'x/srv/sampleuser/y'],
  ])('finds %s', (name, text) => {
    expect(scanForPrivateData(text, IDENTITY)).toContain(name);
  });

  it('accepts its own digests only under their own names', () => {
    const hex = '0a'.repeat(32);
    expect(scanForPrivateData(`{"row_hash":"${hex}","tokens":5}`, IDENTITY)).toEqual([]);
    expect(scanForPrivateData(`{"lane":"${hex}"}`, IDENTITY)).toContain('secret');
  });

  it('stops the whole export on one finding', () => {
    const built = rowsOf(many(10, (n) => (n === 3 ? {
      lane: 'sampleuser',
      decision: { ...run(3).decision, candidates: [{ ...run(3).decision?.candidates[0], lane: 'sampleuser' }] },
    } : {})));
    expect(built.rows).toHaveLength(10);
    expect(() => planExport(built, splitRows(built.rows), OPTIONS,
      { exporterCommit: 'c'.repeat(40), sourceSha256: 'd'.repeat(64), sourceAsOf: T0 }, 1, IDENTITY,
    )).toThrow(/Q11/);
  });
});

describe('command', () => {
  let folder: string;
  let source: string;
  let printed: string[];
  let asked: string[];

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-learning-set-'));
    source = path.join(folder, 'source.jsonl');
    fs.writeFileSync(source, toSource(many(10)));
    printed = [];
    asked = [];
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  const root = (): string => path.join(folder, 'out');
  const start = (extra: readonly string[], over: Partial<CliDeps> = {}): Promise<void> =>
    main(['--source', source, '--min-host-version', '2.2.0', '--root', root(), ...extra], {
      print: (line) => printed.push(line),
      confirm: async (version) => { asked.push(version); return true; },
      exporterCommit: () => 'c'.repeat(40),
      ...IDENTITY, ...over,
    });

  it('audits by default, asks nothing and writes nothing', async () => {
    await start([]);
    expect(asked).toEqual([]);
    expect(fs.existsSync(root())).toBe(false);
    expect(JSON.parse(printed[0])).toMatchObject({ units: 10, accepted: 10, train: { rows: 8 } });
    expect(printed.join()).not.toMatch(/repo#|task-|run-/);
  });

  it('starts as a real process: audits, and refuses an export from a pipe', () => {
    const repository = path.join(__dirname, '..');
    const command = (...extra: string[]) => spawnSync(process.execPath, [
      require.resolve('ts-node/dist/bin.js'), '--transpile-only',
      '--project', path.join(__dirname, 'learning-set/tsconfig.json'), path.join(__dirname, 'export-learning-set.ts'),
      '--source', source, '--min-host-version', '2.2.0', '--root', root(), ...extra,
    ], { cwd: repository, encoding: 'utf8' });
    const audit = command();
    expect(audit.stderr).toBe('');
    expect(JSON.parse(audit.stdout.split('\n')[0])).toMatchObject({ accepted: 10 });
    const refused = command('--export');
    expect(refused.status).toBe(1);
    expect(fs.existsSync(path.join(root(), 'routing-outcome'))).toBe(false);
  });

  it('refuses an export without an interactive terminal', async () => {
    const tty = [process.stdin.isTTY, process.stdout.isTTY];
    process.stdin.isTTY = false;
    try {
      await expect(main(
        ['--source', source, '--min-host-version', '2.2.0', '--root', root(), '--export'],
        { print: () => undefined, exporterCommit: () => 'c'.repeat(40), ...IDENTITY },
      )).rejects.toThrow(/interactive terminal/);
    } finally {
      [process.stdin.isTTY, process.stdout.isTTY] = tty;
    }
    expect(fs.existsSync(path.join(root(), 'routing-outcome'))).toBe(false);
  });

  it('exports nothing when the person does not confirm', async () => {
    await start(['--export'], { confirm: async () => false });
    expect(fs.existsSync(path.join(root(), 'routing-outcome'))).toBe(false);
  });

  it('writes private, verifiable files and gives the same bytes again', async () => {
    await start(['--export']);
    await start(['--export']);
    expect(asked).toEqual(['routing-outcome-v1.1', 'routing-outcome-v1.2']);
    const [one, two] = asked.map((name) => path.join(root(), 'routing-outcome', name));
    for (const name of ['train.jsonl', 'heldout.jsonl', 'records.jsonl', 'rejected.jsonl'])
      expect(fs.readFileSync(path.join(two, name))).toEqual(fs.readFileSync(path.join(one, name)));
    const train = fs.readFileSync(path.join(one, 'train.jsonl'), 'utf8').trim().split('\n');
    expect(train).toHaveLength(8);
    for (const line of train) {
      const row = JSON.parse(line);
      expect(Object.keys(row)).toEqual(['messages']);
      expect(row.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
      expect(['pass', 'fail']).toContain(row.messages[1].content);
    }
    if (process.platform !== 'win32') {
      expect(fs.statSync(one).mode & 0o777).toBe(0o700);
      expect(fs.statSync(path.join(one, 'train.jsonl')).mode & 0o777).toBe(0o400);
    }
    expect(verifyExport(one)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('verify finds a changed file and an added file', async () => {
    await start(['--export']);
    const build = path.join(root(), 'routing-outcome', 'routing-outcome-v1.1');
    fs.writeFileSync(path.join(build, 'extra.jsonl'), '');
    expect(() => verifyExport(build)).toThrow(/exactly the files/);
    fs.unlinkSync(path.join(build, 'extra.jsonl'));
    fs.chmodSync(path.join(build, 'train.jsonl'), 0o600);
    fs.appendFileSync(path.join(build, 'train.jsonl'), '{}\n');
    expect(() => verifyExport(build)).toThrow(/does not match/);
  });

  it('never overwrites a build', () => {
    const plan = { version: 'routing-outcome-v1.1', files: new Map([['manifest.json', '{"files":{}}']]) };
    writeExport(root(), plan);
    expect(() => writeExport(root(), plan)).toThrow(/never changes/);
  });

  it('refuses a folder inside a repository', async () => {
    fs.mkdirSync(path.join(folder, '.git'));
    await expect(start(['--export'])).rejects.toThrow(/inside a Git repository/);
    expect(fs.existsSync(root())).toBe(false);
  });

  it('refuses a blocked set before it reads the source', async () => {
    fs.unlinkSync(source);
    await expect(start(['--profile', 'full'])).rejects.toThrow(/Set blocked/);
  });

  it('refuses an export with an empty part, and a missing pin release', async () => {
    fs.writeFileSync(source, toSource(many(1)));
    await expect(start(['--export'])).rejects.toThrow(/Nothing to export/);
    await expect(main(['--source', source])).rejects.toThrow(/min-host-version/);
  });
});
