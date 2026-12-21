import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { runExportLearningSet, safeMessage, type CliDeps } from './export-learning-set';
import { buildSet } from './learning-set/build-rows';
import { attempt, HOUR, OPTIONS, pull, run, T0, toSource } from './learning-set/fixtures.test-support';
import { scanForPrivateData } from './learning-set/scan';
import { parseSource, type RunRecord } from './learning-set/source-schema';
import { assertDisjoint, LeakError } from './learning-set/split';
import { filesOf, planExport, printableSummary, publish, verifyExport } from './learning-set/write-export';

const IDENTITY = { username: 'sampleuser', homedir: '/srv/sampleuser' };
const PROVENANCE = { exporterCommit: 'c'.repeat(40), sourceSha256: 'd'.repeat(64), sourceAsOf: T0 };
const many = (count: number, change: (n: number) => object = () => ({})) =>
  Array.from({ length: count }, (_, i) => [run(i + 1, change(i + 1)), pull(i + 1)]).flat();
const build = (records: readonly unknown[], prior?: Parameters<typeof buildSet>[2]) =>
  buildSet(parseSource(toSource(records)), OPTIONS, prior);
const hours = (rows: ReadonlyArray<{ record: { decided_at: number } }>) =>
  rows.map((row) => (row.record.decided_at - T0) / HOUR).sort((a, b) => a - b);
const withLane = (n: number, lane: string): Partial<RunRecord> => {
  const { decision } = run(n);
  return {
    lane,
    decision: decision && { ...decision, candidates: [{ ...decision.candidates[0], lane }] },
  };
};

describe('split', () => {
  it('holds out the newest 20% and reports the cut-off', () => {
    const built = build(many(10));
    expect(hours(built.heldout)).toEqual([9, 10]);
    expect(built.cutoff).toBe(T0 + 9 * HOUR + 1000);
    expect(built.train).toHaveLength(8);
  });

  const review = { phase_kind: { value: 'review', origin: 'host' } } as const;
  it.each([
    ['a rejected pull request',
      [run(50, { task_id: 'x', decision: null }), run(50, { run_id: 'b', task_id: 'y' }), pull(50)]],
    ['a pull request with reviews only',
      [run(50, { task_id: 'x', ...review }), run(50, { run_id: 'b', task_id: 'y', ...review })]],
    ['a malformed record',
      [run(50, { task_id: 'x' }), { ...run(50, { run_id: 'b', task_id: 'y' }), extra: 1 }, pull(50)]],
  ])('never divides tasks that are joined by %s', (_name, bridge) => {
    const records = many(10, (n) => (n === 1 ? { task_id: 'x' } : n === 10 ? { task_id: 'y' } : {}));
    expect(hours(build([...records, ...bridge]).heldout)).toEqual(expect.arrayContaining([1, 10]));
  });

  it('flipping a held-out result leaves every training byte unchanged', () => {
    const training = (result: 'pass' | 'fail') => {
      const records = many(10, (n) => (n === 1 || n === 10 ? { task_id: 'x' } : {}));
      records[1] = pull(1, { ci_attempts: [attempt(1, { result })] });
      const built = build(records);
      expect(hours(built.heldout)).toContain(1);
      return built.train;
    };
    expect(training('fail')).toEqual(training('pass'));
  });

  it.each([
    ['a failing retry', [], [attempt(9), attempt(9, {
      started_at: T0 + 11 * HOUR, completed_at: T0 + 12 * HOUR, result: 'fail',
    })]],
    ['a student review', [run(11, {
      pr_key: 'repo#9', task_id: 'task-9', lane: 'intern',
      phase_kind: { value: 'review', origin: 'host' },
    })], [attempt(9)]],
  ])('keeps a group held out after %s rejects its newest row', (_name, extra, ci_attempts) => {
    const records = many(10, (n) => (n === 1 ? { task_id: 'task-9' } : {}));
    const first = build(records);
    expect(hours(first.heldout)).toEqual([1, 9, 10]);
    records[17] = pull(9, { ci_attempts });
    const second = build([...records, ...extra], { cutoff: first.cutoff as number });
    expect(hours(second.heldout)).toEqual([1, 10]);
    expect(second.train).toEqual(first.train);
  });

  it('keeps a group held out when its newest records are gone', () => {
    const first = build(many(10, (n) => (n === 1 ? { task_id: 'task-9' } : {})));
    // Only the task of the removed pull request 9 connects the two builds.
    const ids = first.heldout.slice(0, 3).flatMap(({ record }) => record.task_group_id ?? []);
    const rest = many(10, (n) => (n === 1 ? { task_id: 'task-9' } : {})).slice(0, 16);
    const second = build(rest, { cutoff: first.cutoff as number, reservations: { groupKeyId: first.groupKeyId, ids: new Set(ids) } });
    expect(hours(second.heldout)).toEqual([1]);
  });

  it('a late result drops the group also when its own row is rejected', () => {
    const records = many(10, (n) => (n <= 2 ? { task_id: 'x' } : {}));
    records[2] = run(2, { task_id: 'x', failure_class: 'auth' });
    records[3] = pull(2, { ci_attempts: [attempt(2, { completed_at: T0 + 20 * HOUR })] });
    expect(build(records).counts).toMatchObject({ lateGroups: 1, lateRows: 1 });
  });

  it.each([
    ['two copies, late one last', [pull(2), 'late']],
    ['two copies, late one first', ['late', pull(2)]],
    ['a malformed late copy', [{ ...pull(2), ci_attempts: [
      attempt(2, { completed_at: T0 + 20 * HOUR })], extra: true }]],
    ['a malformed copy with an impossible early end', [{ ...pull(2), extra: true, ci_attempts: [
      attempt(2, { started_at: T0 + 20 * HOUR, completed_at: T0 + 3 * HOUR })] }]],
    ['attempts that cannot be read', [{ ...pull(2), ci_attempts: 'none' }]],
  ])('withholds the group for %s', (_name, pulls) => {
    const late = pull(2, { ci_attempts: [attempt(2, { completed_at: T0 + 20 * HOUR })] });
    const records: unknown[] = many(10, (n) => (n <= 2 ? { task_id: 'x' } : {}));
    records.splice(3, 1, ...pulls.map((item) => (item === 'late' ? late : item)));
    expect(hours(build(records).train)).toEqual([3, 4, 5, 6, 7, 8]);
  });

  it('reserves every task of a held-out pull request, also of a second run', () => {
    const second = run(9, {
      run_id: 'extra-run', task_id: 'extra-task',
      started_at: T0 + 9 * HOUR + 610_000, ended_at: T0 + 9 * HOUR + 630_000,
    });
    const first = build([...many(10), second]);
    const next = [...many(8), run(11, {
      pr_key: 'repo#8', run_id: 'later', task_id: 'extra-task',
      started_at: T0 + 8 * HOUR + 2000, ended_at: T0 + 8 * HOUR + 3000, decision: null,
    })];
    const again = build(next, {
      cutoff: first.cutoff as number, reservations: { groupKeyId: first.groupKeyId, ids: new Set(first.reservedIds) },
    });
    expect(hours(again.heldout)).toEqual([8]);
    expect(again.reservedIds).toEqual(expect.arrayContaining([...first.reservedIds]));
  });

  it('refuses reservations of another key and IDs that are not keyed', () => {
    const { groupKeyId } = build(many(10));
    const reserve = (keyId: string, id: string) => () =>
      build(many(10), { cutoff: T0, reservations: { groupKeyId: keyId, ids: new Set([id]) } });
    expect(reserve(groupKeyId, '0a'.repeat(32))).not.toThrow();
    expect(reserve('0a'.repeat(32), '0a'.repeat(32))).toThrow(/group key/);
    expect(reserve(groupKeyId, 'private client meeting notes')).toThrow(/group key/);
  });

  it('a row that cannot fit does not decide the cut-off', () => {
    const long = { value: Array(300).fill('browser'), origin: 'host' };
    const built = build(many(10, (n) => (n === 10 ? { machine_capabilities: long } : {})));
    expect(built.counts.rejectedByRule.Q10).toBe(1);
    expect(hours(built.heldout)).toEqual([8, 9]);
  });

  it('drops the whole group when one result came after the cut-off', () => {
    const records = many(10, (n) => (n <= 2 ? { task_id: 'x' } : {}));
    records[3] = pull(2, { ci_attempts: [attempt(2, { completed_at: T0 + 20 * HOUR })] });
    const built = build(records);
    expect(hours(built.train)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(built.counts).toMatchObject({ lateGroups: 1, lateRows: 2 });
  });

  it('fails when a row, pull request, task or group is in both parts', () => {
    const [a, b] = build(many(10)).train;
    expect(() => assertDisjoint({ train: [a], heldout: [b] })).not.toThrow();
    for (const leaked of [
      { ...b, hash: a.hash },
      { ...b, splitGroup: a.splitGroup },
      { ...b, record: { ...b.record, group_id: a.record.group_id } },
      { ...b, record: { ...b.record, task_group_id: a.record.task_group_id } },
    ])
      expect(() => assertDisjoint({ train: [a], heldout: [leaked] })).toThrow(LeakError);
  });
});

describe('Q11 scan', () => {
  const say = (value: string): string => JSON.stringify({ lane: value });
  it.each([
    ['email', say('a person@example.com b')],
    ['home path', say('/home/dev/x')],
    ['IP address', say('10.1.2.3')],
    ['phone number', say('+201234567890')],
    ['secret', say(`ghp_${'a1'.repeat(15)}`)],
    ['secret', say('0a'.repeat(32))],
    ['user name', say('SampleUser-lane')],
    ['home folder', say('x/srv/sampleuser/y')],
  ])('finds %s', (name, text) => {
    expect(scanForPrivateData(text, IDENTITY)).toContain(name);
  });

  it('accepts its own digests and the fixed chat roles', () => {
    expect(scanForPrivateData(`{"row_hash":"${'0a'.repeat(32)}","tokens":5}`, IDENTITY)).toEqual([]);
    const user = { ...IDENTITY, username: 'user' };
    expect(scanForPrivateData('{"role":"user"}', user)).toEqual([]);
    expect(scanForPrivateData(say('user-lane'), user)).toEqual(['user name']);
  });

  it('finds an account name with a dot, whole or inside', () => {
    const dotted = { ...IDENTITY, username: 'dev.test' };
    expect(scanForPrivateData(say('dev.test'), dotted)).toEqual(['user name']);
    expect(scanForPrivateData(say('lane-dev.test-2'), dotted)).toEqual(['user name']);
    expect(scanForPrivateData(say('devxtest'), dotted)).toEqual([]);
  });

  it('a plan takes only an unchanged result of the exporter', () => {
    const built = build(many(10));
    const forged = [{ ...built.train[0], messages: [{ role: 'user', content: 'other' }] }];
    const changed = { ...built, train: forged } as unknown as typeof built;
    expect(() => planExport(changed, OPTIONS, PROVENANCE, 1, IDENTITY)).toThrow(/Not a result/);
    expect(() => Object.assign(built.train[0].messages[0], { content: 'other' })).toThrow(TypeError);
  });

  it('one finding stops the export and is never printed', async () => {
    const records = many(10, (n) => (n === 3 ? withLane(3, 'sampleuser') : {}));
    const built = build(records);
    expect(built.train).toHaveLength(8);
    expect(() => planExport(built, OPTIONS, PROVENANCE, 1, IDENTITY)).toThrow(/Q11/);
    expect(() => printableSummary(built, IDENTITY)).toThrow(/Q11(?!.*sampleuser)/);
  });
});

describe('summary', () => {
  it('needs 30 held-out groups and both results for a comparison', () => {
    const enough = (count: number, result: 'pass' | 'fail') => {
      const records = many(count);
      records[records.length - 1] = pull(count, { ci_attempts: [attempt(count, { result })] });
      return JSON.parse(printableSummary(build(records), IDENTITY)).heldout.enough_for_a_comparison;
    };
    expect(enough(150, 'fail')).toBe(true);
    expect(enough(150, 'pass')).toBe(false);
    expect(enough(140, 'fail')).toBe(false);
  });
});

describe('command', () => {
  let folder: string;
  let source: string;
  let printed: string[];

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-learning-set-'));
    source = path.join(folder, 'source.jsonl');
    fs.writeFileSync(source, toSource(many(10)));
    printed = [];
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  const root = (): string => path.join(folder, 'out');
  const buildFolder = (n: number): string =>
    path.join(root(), 'routing-outcome', `routing-outcome-v1.${n}`);
  const start = (extra: readonly string[], over: Partial<CliDeps> = {}): Promise<void> =>
    runExportLearningSet(['--source', source, '--min-host-version', '2.2.0', '--root', root(), ...extra], {
      print: (line) => printed.push(line),
      exporterCommit: () => 'c'.repeat(40),
      ...IDENTITY, ...over,
    });

  /** Replaces the process terminal, because the code accepts no other answer. */
  const atTerminal = async (answer: string, action: () => Promise<void>, isTTY = true) => {
    const saved = (['stdin', 'stdout'] as const).map(
      (name) => [name, Object.getOwnPropertyDescriptor(process, name)] as const,
    );
    const stdin = Object.assign(new PassThrough(), { isTTY });
    const stdout = Object.assign(new PassThrough(), { isTTY });
    stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('Type ')) stdin.write(`${answer}\n`);
    });
    Object.defineProperty(process, 'stdin', { value: stdin, configurable: true });
    Object.defineProperty(process, 'stdout', { value: stdout, configurable: true });
    try {
      await action();
    } finally {
      for (const [name, descriptor] of saved)
        if (descriptor) Object.defineProperty(process, name, descriptor);
    }
  };
  const exportAs = (answer: string, extra: readonly string[] = []) =>
    atTerminal(answer, () => start(['--export', ...extra]));

  it('audits by default and writes nothing', async () => {
    await start([]);
    expect(fs.existsSync(root())).toBe(false);
    expect(JSON.parse(printed[0])).toMatchObject({ units: 10, train: { rows: 8 }, heldout: { rows: 2 } });
    expect(printed.join()).not.toMatch(/repo#|task-|run-/);
  });

  it('starts as a real process: audits, and refuses an export from a pipe', () => {
    const command = (...extra: string[]) => spawnSync(process.execPath, [
      require.resolve('ts-node/dist/bin.js'), '--transpile-only',
      '--project', path.join(__dirname, 'learning-set/tsconfig.json'),
      path.join(__dirname, 'export-learning-set.ts'),
      '--source', source, '--min-host-version', '2.2.0', '--root', root(), ...extra,
    ], { cwd: path.join(__dirname, '..'), encoding: 'utf8', input: 'routing-outcome-v1.1\n' });
    const audit = command();
    expect(audit.status).toBe(0);
    expect(JSON.parse(audit.stdout.split('\n')[0])).toMatchObject({ units: 10 });
    const refused = command('--export');
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('interactive terminal');
    expect(fs.existsSync(root())).toBe(false);
  });

  it('writes nothing, not even the key, without a terminal or the exact name', async () => {
    const right = 'routing-outcome-v1.1';
    await expect(atTerminal(right, () => start(['--export']), false)).rejects.toThrow(/interactive terminal/);
    if (process.platform !== 'win32') await exportAs('yes');
    expect(fs.existsSync(root())).toBe(false);
  });

  it('an importer cannot publish without the terminal or with its own plan', async () => {
    const plan = planExport(build(many(10)), OPTIONS, PROVENANCE, 1, IDENTITY);
    filesOf(plan).set('train.jsonl', 'changed');
    expect(filesOf(plan).get('train.jsonl')).not.toBe('changed');
    await expect(publish(root(), { version: 'routing-outcome-v1.1' }, () => undefined))
      .rejects.toThrow(/Not a plan/);
    await expect(atTerminal('routing-outcome-v1.1', async () => {
      await publish(root(), plan, () => undefined);
    }, false)).rejects.toThrow();
    expect(fs.existsSync(root())).toBe(false);
  });

  const onPosix = process.platform === 'win32' ? it.skip : it;

  onPosix('writes private, verifiable files and gives the same bytes again', async () => {
    await exportAs('routing-outcome-v1.1');
    await exportAs('routing-outcome-v1.2');
    const [one, two] = [buildFolder(1), buildFolder(2)];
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
    expect(fs.statSync(one).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(one, 'train.jsonl')).mode & 0o777).toBe(0o400);
    expect(fs.statSync(path.join(root(), '.group-key')).mode & 0o777).toBe(0o600);
    expect(verifyExport(one)).toMatch(/^[0-9a-f]{64}$/);
  });

  onPosix('a later build keeps the first cut-off', async () => {
    await exportAs('routing-outcome-v1.1');
    fs.writeFileSync(source, toSource(many(20)));
    await exportAs('routing-outcome-v1.2');
    const manifest = JSON.parse(fs.readFileSync(path.join(buildFolder(2), 'manifest.json'), 'utf8'));
    expect(manifest.cutoff).toBe(T0 + 9 * HOUR + 1000);
    expect(manifest.counts.heldout.rows).toBe(12);
    await expect(start(['--cutoff', '2030-01-01T20:00:00Z'])).rejects.toThrow(/another cut-off/);
  });

  onPosix('a later build remembers what an earlier one held out', async () => {
    const records = many(10, (n) => (n === 1 ? { task_id: 'task-9' } : {}));
    fs.writeFileSync(source, toSource(records));
    await exportAs('routing-outcome-v1.1');
    fs.writeFileSync(source, toSource(records.slice(0, 16)));
    printed = [];
    await start([]);
    expect(JSON.parse(printed[0])).toMatchObject({ train: { rows: 7 }, heldout: { rows: 1 } });
  });

  onPosix('verify finds changed, added, missing and misdescribed files', async () => {
    await exportAs('routing-outcome-v1.1');
    const target = buildFolder(1);
    const file = (name: string): string => path.join(target, name);
    fs.writeFileSync(file('extra.jsonl'), '');
    expect(() => verifyExport(target)).toThrow(/exactly the files/);
    fs.unlinkSync(file('extra.jsonl'));
    fs.chmodSync(file('train.jsonl'), 0o600);
    const train = fs.readFileSync(file('train.jsonl'));
    fs.appendFileSync(file('train.jsonl'), '{}\n');
    expect(() => verifyExport(target)).toThrow(/train.jsonl does not match/);
    fs.writeFileSync(file('train.jsonl'), train);
    const manifest = JSON.parse(fs.readFileSync(file('manifest.json'), 'utf8'));
    manifest.files['train.jsonl'].rows += 1;
    fs.chmodSync(file('manifest.json'), 0o600);
    fs.writeFileSync(file('manifest.json'), JSON.stringify(manifest));
    expect(() => verifyExport(target)).toThrow(/does not match/);
    fs.unlinkSync(file('train.jsonl'));
    expect(() => verifyExport(target)).toThrow(/exactly the files/);
  });

  onPosix('refuses a build that contradicts itself, and a key that others can read', async () => {
    await exportAs('routing-outcome-v1.1');
    const file = path.join(buildFolder(1), 'manifest.json');
    const original = fs.readFileSync(file, 'utf8');
    fs.chmodSync(file, 0o600);
    const change = (edit: (manifest: Record<string, unknown>) => void) => {
      const manifest = JSON.parse(original);
      edit(manifest);
      fs.writeFileSync(file, JSON.stringify(manifest));
    };
    change((manifest) => { manifest['cutoff'] = T0 + 10 * HOUR; });
    await expect(start([])).rejects.toThrow(/contradicts itself/);
    change((manifest) => { manifest['name'] = 'routing-outcome-v1.7'; });
    await expect(start([])).rejects.toThrow(/do not agree/);
    fs.writeFileSync(file, original);
    await start([]);
    const keyFile = path.join(root(), '.group-key');
    const groupKey = fs.readFileSync(keyFile, 'utf8');
    fs.writeFileSync(keyFile, 'd'.repeat(64));
    await expect(start([])).rejects.toThrow(/group key is missing/);
    fs.unlinkSync(keyFile);
    await expect(start([])).rejects.toThrow(/group key is missing/);
    fs.writeFileSync(keyFile, groupKey, { mode: 0o600 });
    await start([]);
    fs.chmodSync(path.join(root(), '.group-key'), 0o644);
    await expect(start([])).rejects.toThrow(/readable only by you/);
  });

  onPosix('verify finds records that do not belong to the messages', async () => {
    await exportAs('routing-outcome-v1.1');
    const target = buildFolder(1);
    const manifestFile = path.join(target, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const replace = (name: string, text: string): void => {
      for (const file of [path.join(target, name), manifestFile]) fs.chmodSync(file, 0o600);
      fs.writeFileSync(path.join(target, name), text);
      manifest.files[name] = {
        sha256: createHash('sha256').update(text).digest('hex'),
        bytes: Buffer.byteLength(text), rows: text.split('\n').length - 1,
      };
      fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    };
    const records = fs.readFileSync(path.join(target, 'records.jsonl'), 'utf8');
    replace('records.jsonl', records.replace('"implement_runs":1', '"implement_runs":2'));
    expect(() => verifyExport(target)).toThrow(/row hash/);
    replace('records.jsonl', records);
    expect(() => verifyExport(target)).not.toThrow();
    const lines = records.trim().split('\n');
    const heldoutFirst = [...lines.slice(8), ...lines.slice(0, 8)];
    replace('records.jsonl', `${heldoutFirst.join('\n')}\n`);
    expect(() => verifyExport(target)).toThrow(/fixed order/);
    const reserved = fs.readFileSync(path.join(target, 'reserved.jsonl'), 'utf8');
    replace('records.jsonl', records);
    replace('reserved.jsonl', '');
    expect(() => verifyExport(target)).toThrow(/wrong part/);
    replace('reserved.jsonl', `${reserved}{"group_id":"plain name"}\n`);
    expect(() => verifyExport(target)).toThrow(/not a keyed ID/);
    replace('reserved.jsonl', reserved);
    replace('train.jsonl', '');
    expect(() => verifyExport(target)).toThrow(/train.jsonl does not match the records/);
  });

  onPosix('refuses a folder inside a repository and a set with an empty part', async () => {
    fs.writeFileSync(source, toSource(many(1)));
    await expect(exportAs('routing-outcome-v1.1')).rejects.toThrow(/Nothing to export/);
    fs.mkdirSync(path.join(folder, '.git'));
    await expect(exportAs('routing-outcome-v1.1')).rejects.toThrow(/inside a Git repository/);
    expect(fs.existsSync(root())).toBe(false);
  });

  it('refuses a blocked set before it reads the source', async () => {
    fs.unlinkSync(source);
    await expect(start(['--profile', 'full'])).rejects.toThrow(/Set blocked/);
  });

  it('refuses unclear options', async () => {
    await expect(runExportLearningSet(['--source', source])).rejects.toThrow(/min-host-version/);
    await expect(start(['--cutoff', '2030-01-01T03:00:00'])).rejects.toThrow(/offset/);
    await expect(start(['--student-model', 'private meeting notes'])).rejects.toThrow(/valid ID/);
  });

  it('never shows a path or an argument in an error', async () => {
    const messageOf = (args: readonly string[]): Promise<string> =>
      start(args).then(() => 'no error', safeMessage);
    expect(await messageOf(['--source', path.join(folder, 'private-client.jsonl')])).toBe('Failed (ENOENT).');
    expect(await messageOf(['--private-client'])).not.toContain('private-client');
  });
});
