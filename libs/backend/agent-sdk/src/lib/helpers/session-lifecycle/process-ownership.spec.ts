import 'reflect-metadata';

import { spawn, type ChildProcess } from 'node:child_process';
import type { Logger } from '@ptah-extension/vscode-core';
import { OffThreadProcessSpawner } from '../off-thread-process-spawner';
import {
  createProcessHost,
  createProcessOwnership,
  linuxStartIdentity,
  parseLinuxStat,
  parsePsLine,
  recoverProcessOwnership,
  type OwnedChild,
  type OwnershipItem,
  type ProcessHost,
  type ProcessRow,
  type ScopeManager,
  type StopSignal,
} from './process-ownership';

const UNIT = 'ptah-work-a-g0-abc.scope';
type Table = Map<number, ProcessRow>;

function setup(options: { scopes?: Partial<ScopeManager> } = {}) {
  const table: Table = new Map();
  const signals: [number, StopSignal][] = [];
  const items: OwnershipItem[] = [];
  const errors: unknown[] = [];
  const immortal = new Set<number>();
  let unitState: 'active' | 'gone' = 'active';
  const scopes: ScopeManager | null = options.scopes
    ? {
        available: async () => true,
        wrap: (launch, unit) => ({ ...launch, args: [unit, ...launch.args] }),
        state: async () => unitState,
        signal: async (_unit, signal) => {
          if (signal === 'SIGKILL') unitState = 'gone';
        },
        ...options.scopes,
      }
    : null;
  const host: ProcessHost = {
    processes: jest.fn(async () => [...table.values()]),
    signal: (pid, signal) => {
      signals.push([pid, signal]);
      if (!immortal.has(pid)) table.delete(pid);
    },
    wait: async () => undefined,
    scopes,
  };
  const sync = jest.fn(async (item: OwnershipItem) => {
    items.push(item);
  });
  const ownership = createProcessOwnership({
    containerName: UNIT,
    host,
    sync,
    onError: (error) => errors.push(error),
  });
  const put = (pid: number, parentPid: number, startedAt: number | null) =>
    table.set(pid, { pid, parentPid, startedAt });
  const child = (over: Partial<OwnedChild> = {}) =>
    ({
      pid: 10,
      exitObserved: false,
      windowsJob: 'none',
      kill: jest.fn(() => true),
      ...over,
    }) as OwnedChild & { pid: number };
  return {
    ownership,
    host,
    table,
    signals,
    items,
    errors,
    immortal,
    sync,
    put,
    child,
    setUnit: (state: 'active' | 'gone') => (unitState = state),
  };
}

describe('recorded tree', () => {
  it('syncs the form, then the tree, and proves the end of every record', async () => {
    const h = setup();
    h.put(1, 0, 1);
    h.put(10, 1, 100);
    h.put(11, 10, 110);
    h.put(12, 11, 120);
    h.put(99, 1, 130);
    await h.ownership.prepare();
    await h.ownership.assign(h.child());
    expect(h.items).toEqual([
      { kind: 'ownership', form: 'tree' },
      {
        kind: 'processes',
        records: [
          { pid: 10, startedAt: 100 },
          { pid: 11, startedAt: 110 },
          { pid: 12, startedAt: 120 },
        ],
      },
    ]);
    expect(await h.ownership.terminate()).toBe('ended');
    expect(h.signals.map(([pid]) => pid)).toEqual([10, 11, 12]);
    expect(h.table.has(99)).toBe(true);
  });

  it('keeps a recorded child that left its parent and never signals a reused PID', async () => {
    const h = setup();
    h.put(10, 1, 100);
    h.put(11, 10, 110);
    h.put(12, 10, 110);
    await h.ownership.assign(h.child());
    h.table.delete(10);
    h.put(11, 1, 110); // reparented
    h.put(12, 1, 500); // another process took the PID
    expect(await h.ownership.terminate()).toBe('ended');
    expect(h.signals).toEqual([[11, 'SIGTERM']]);
    expect(h.table.has(12)).toBe(true);
  });

  it('never adopts a reused PID after the first read failed', async () => {
    const h = setup();
    const child = h.child();
    h.put(10, 1, 100);
    jest.mocked(h.host.processes).mockRejectedValueOnce(new Error('busy'));
    await expect(h.ownership.assign(child)).rejects.toThrow('busy');
    Object.assign(child, { exitObserved: true });
    h.put(10, 1, 900); // another process took the PID
    h.put(11, 10, 910);
    await expect(h.ownership.record()).rejects.toThrow('no proven identity');
    expect(await h.ownership.terminate()).toBe('unknown');
    expect(h.signals).toEqual([]);
    expect(h.items).toEqual([]);
    expect([...h.table.keys()]).toEqual([10, 11]);
  });

  it('never adopts a PID whose start time was unreadable at first', async () => {
    const h = setup();
    h.put(10, 1, null);
    await expect(h.ownership.assign(h.child())).rejects.toThrow(
      'no readable start time',
    );
    h.put(10, 1, 900);
    expect(await h.ownership.terminate()).toBe('unknown');
    expect(h.signals).toEqual([]);
  });

  it('does not adopt the PID of a child that exits during the first read', async () => {
    const h = setup();
    const child = h.child();
    jest.mocked(h.host.processes).mockImplementationOnce(async () => {
      Object.assign(child, { exitObserved: true });
      h.put(10, 1, 900); // another process took the PID
      return [...h.table.values()];
    });
    await expect(h.ownership.assign(child)).rejects.toThrow(
      'no proven identity',
    );
    expect(await h.ownership.terminate()).toBe('unknown');
    expect(h.signals).toEqual([]);
    expect(h.items).toEqual([{ kind: 'ownership', form: 'tree' }]);
  });

  it('does not own an older process whose parent PID was reused', async () => {
    const h = setup();
    h.put(10, 1, 100);
    h.put(11, 10, 50);
    await h.ownership.assign(h.child());
    expect(h.items[1]).toEqual({
      kind: 'processes',
      records: [{ pid: 10, startedAt: 100 }],
    });
  });

  it('escalates and returns unknown when a recorded process survives', async () => {
    const h = setup();
    h.put(10, 1, 100);
    h.immortal.add(10);
    await h.ownership.assign(h.child());
    expect(await h.ownership.terminate()).toBe('unknown');
    expect(h.signals).toEqual([
      [10, 'SIGTERM'],
      [10, 'SIGKILL'],
    ]);
  });

  it('still ends the processes after a rejected sync, then returns unknown for good', async () => {
    const h = setup();
    h.put(10, 1, 100);
    await h.ownership.assign(h.child());
    h.sync.mockRejectedValueOnce(new Error('disk full'));
    await expect(h.ownership.record()).rejects.toThrow('disk full');
    await h.ownership.record();
    expect(await h.ownership.terminate()).toBe('unknown');
    expect(h.table.has(10)).toBe(false);
  });

  it('returns unknown when the process table or a start time is unreadable', async () => {
    const h = setup();
    h.put(10, 1, 100);
    await h.ownership.assign(h.child());
    h.put(10, 1, null);
    expect(await h.ownership.terminate()).toBe('unknown');
    expect(h.errors.length).toBeGreaterThan(0);
    expect(h.signals).toEqual([]);
  });

  it('returns ended before any launch and unknown for a launch with no PID', async () => {
    const h = setup();
    expect(await h.ownership.terminate()).toBe('ended');
    await expect(
      h.ownership.assign(h.child({ pid: undefined } as Partial<OwnedChild>)),
    ).rejects.toThrow('did not start');
    expect(await h.ownership.terminate()).toBe('unknown');
  });
});

describe('containers', () => {
  it('wraps the launch, records the scope and proves it empty', async () => {
    const h = setup({ scopes: {} });
    h.put(10, 1, 100);
    await h.ownership.prepare();
    const launch = {
      command: 'claude',
      args: ['-p'],
      env: {},
      signal: new AbortController().signal,
    };
    expect(h.ownership.wrap(launch).args).toEqual([UNIT, '-p']);
    await h.ownership.assign(h.child());
    expect(h.items[0]).toEqual({ kind: 'ownership', form: 'systemd' });
    // Every recorded process ended, but the unit still holds another one.
    h.table.clear();
    expect(await h.ownership.terminate()).toBe('ended');
    expect(h.signals).toEqual([]);
  });

  it('returns unknown when the scope state cannot be read', async () => {
    const state = jest.fn(async (): Promise<'active' | 'gone'> => 'active');
    const h = setup({ scopes: { state } });
    h.put(10, 1, 100);
    await h.ownership.prepare();
    await h.ownership.assign(h.child());
    state.mockRejectedValue(new Error('no bus'));
    expect(await h.ownership.terminate()).toBe('unknown');
  });

  it('falls back to the recorded tree when the scope never starts', async () => {
    const h = setup({ scopes: {} });
    h.setUnit('gone');
    h.put(10, 1, 100);
    await h.ownership.prepare();
    await h.ownership.assign(h.child());
    expect(h.items[0]).toEqual({ kind: 'ownership', form: 'tree' });
    expect(await h.ownership.terminate()).toBe('ended');
    expect(h.signals).toEqual([[10, 'SIGTERM']]);
  });

  it.each([
    ['closed', 'ended'],
    ['failed', 'unknown'],
    ['assigned', 'unknown'],
  ] as const)('maps a %s Windows job to %s', async (state, proof) => {
    const h = setup();
    h.put(10, 1, 100);
    let windowsJob: OwnedChild['windowsJob'] = 'assigned';
    const child = h.child();
    Object.defineProperty(child, 'windowsJob', { get: () => windowsJob });
    await h.ownership.assign(child);
    expect(h.items[0]).toEqual({ kind: 'ownership', form: 'windows-job' });
    windowsJob = state;
    expect(await h.ownership.terminate()).toBe(proof);
  });

  it('drains a recorded descendant that the closed Windows job left behind', async () => {
    const h = setup();
    h.put(10, 1, 100);
    h.put(11, 10, 110);
    let windowsJob: OwnedChild['windowsJob'] = 'assigned';
    const child = h.child();
    Object.defineProperty(child, 'windowsJob', { get: () => windowsJob });
    await h.ownership.assign(child);
    windowsJob = 'closed';
    // The job ended the root only; the descendant was created before the assignment.
    h.table.delete(10);
    h.immortal.add(11);
    expect(await h.ownership.terminate()).toBe('unknown');
    expect(h.signals.map(([pid]) => pid)).toContain(11);
  });

  it('proves the end once the closed job and the recorded tree are both empty', async () => {
    const h = setup();
    h.put(10, 1, 100);
    h.put(11, 10, 110);
    let windowsJob: OwnedChild['windowsJob'] = 'assigned';
    const child = h.child();
    Object.defineProperty(child, 'windowsJob', { get: () => windowsJob });
    await h.ownership.assign(child);
    windowsJob = 'closed';
    h.table.delete(10);
    expect(await h.ownership.terminate()).toBe('ended');
    expect(h.signals).toEqual([[11, 'SIGTERM']]);
  });

  it('signals a recorded descendant even when the Windows job failed', async () => {
    const h = setup();
    h.put(10, 1, 100);
    h.put(11, 10, 110);
    let windowsJob: OwnedChild['windowsJob'] = 'assigned';
    const child = h.child();
    Object.defineProperty(child, 'windowsJob', { get: () => windowsJob });
    await h.ownership.assign(child);
    windowsJob = 'failed';
    h.table.delete(10);
    expect(await h.ownership.terminate()).toBe('unknown');
    expect(h.signals).toContainEqual([11, 'SIGTERM']);
  });
});

describe('systemd scope launch', () => {
  const NO_EXPANSION = '--expand-environment=no';
  afterEach(() => jest.restoreAllMocks());

  /** The launch on a Linux host whose `systemd-run` reports this version. */
  async function launchOn(version: string) {
    jest
      .spyOn(
        jest.requireActual<{ execFile: (...args: unknown[]) => unknown }>(
          'node:child_process',
        ),
        'execFile',
      )
      .mockImplementation((...args) => {
        const done = args.at(-1) as (error: null, result: object) => void;
        done(null, { stdout: `${version}\n+PAM +AUDIT\n`, stderr: '' });
      });
    const ownership = createProcessOwnership({
      containerName: UNIT,
      host: createProcessHost('linux'),
      sync: async () => undefined,
      onError: () => undefined,
    });
    await ownership.prepare();
    return ownership.wrap({
      command: 'claude',
      args: ['--header', '${PTAH_TEST_VALUE}'],
      env: {},
      signal: new AbortController().signal,
    });
  }

  it.each(['systemd 254 (254.5-1)', 'systemd 259 (259.9-0ubuntu0.1)'])(
    'keeps variable names in the arguments on %s',
    async (version) => {
      const { command, args } = await launchOn(version);
      expect(command).toBe('systemd-run');
      const end = args.indexOf('--');
      expect(args.slice(0, end)).toContain(NO_EXPANSION);
      expect(args.slice(end + 1)).toEqual([
        'claude',
        '--header',
        '${PTAH_TEST_VALUE}',
      ]);
    },
  );

  it('gives the unit a description without the command line', async () => {
    const { args } = await launchOn('systemd 253 (253.5-1)');
    const options = args.slice(0, args.indexOf('--'));
    expect(
      options.filter((option) => option.startsWith('--description=')),
    ).toEqual(['--description=Ptah remote chat']);
  });

  it('omits the option on a version that refuses it', async () => {
    const { command, args } = await launchOn('systemd 253 (253.5-1)');
    expect(command).toBe('systemd-run');
    expect(args).not.toContain(NO_EXPANSION);
  });

  it('launches without a scope when the version is unreadable', async () => {
    expect((await launchOn('unknown')).command).toBe('claude');
  });
});

describe('recoverProcessOwnership', () => {
  const recover = (
    h: ReturnType<typeof setup>,
    form: 'systemd' | 'windows-job' | 'tree' | null,
    records: { pid: number; startedAt: number }[] = [],
  ) =>
    recoverProcessOwnership(
      { containerName: UNIT, form, records },
      h.host,
      (error) => h.errors.push(error),
    );

  it('ends a recorded tree with its live descendants', async () => {
    const h = setup();
    h.put(11, 1, 110);
    h.put(12, 11, 120);
    expect(
      await recover(h, 'tree', [
        { pid: 10, startedAt: 100 },
        { pid: 11, startedAt: 110 },
      ]),
    ).toBe('ended');
    expect(h.table.size).toBe(0);
  });

  it('never proves an end without a form or without records', async () => {
    const h = setup({ scopes: {} });
    expect(await recover(h, 'tree')).toBe('unknown');
    // It still ends an orphan that it finds by the persisted name.
    expect(await recover(h, null)).toBe('unknown');
    expect(await h.host.scopes?.state(UNIT)).toBe('gone');
    expect(await recover(h, 'systemd')).toBe('ended');
    expect(await recover(setup(), 'systemd')).toBe('unknown');
    expect(await recover(h, 'windows-job')).toBe('unknown');
  });
});

describe('process identities', () => {
  const stat = (state: string, ticks: string) =>
    `42 (a ) b) ${state} 7 ${Array(17).fill('0').join(' ')} ${ticks} 0 0`;

  it('reads Linux entries with any command name and drops zombies', () => {
    expect(parseLinuxStat(42, stat('S', '900'), 'boot-a')).toEqual({
      pid: 42,
      parentPid: 7,
      startedAt: linuxStartIdentity('boot-a', 900),
    });
    expect(parseLinuxStat(42, stat('Z', '900'), 'boot-a')).toBeNull();
    expect(() => parseLinuxStat(42, stat('S', 'x'), 'boot-a')).toThrow();
  });

  it('separates two boots and stays a safe integer', () => {
    const a = linuxStartIdentity('boot-a', 2 ** 33 - 1);
    expect(Number.isSafeInteger(a)).toBe(true);
    expect(linuxStartIdentity('boot-b', 2 ** 33 - 1)).not.toBe(a);
  });

  it('reads ps lines', () => {
    expect(parsePsLine('  42     7 Ss   Fri Sep 12 12:20:46 2025')).toEqual({
      pid: 42,
      parentPid: 7,
      startedAt: Date.UTC(2025, 8, 12, 12, 20, 46),
    });
    expect(parsePsLine('42 7 Z+ Fri Sep 12 12:20:46 2025')).toBeNull();
  });
});

(process.platform === 'win32' ? describe.skip : describe)(
  'with real processes and the off-thread spawner',
  () => {
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as unknown as Logger;
    let spawner: OffThreadProcessSpawner;
    let unrelated: ChildProcess;
    beforeEach(() => {
      spawner = new OffThreadProcessSpawner(logger);
      unrelated = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e3)']);
    });
    afterEach(async () => {
      unrelated.kill('SIGKILL');
      await spawner.dispose();
    });

    it('ends a detached child that was recorded before the root died', async () => {
      const items: OwnershipItem[] = [];
      const ownership = createProcessOwnership({
        containerName: UNIT,
        host: { ...createProcessHost(), scopes: null },
        sync: async (item) => void items.push(item),
        onError: () => undefined,
      });
      await ownership.prepare();
      // A failed test must not leave the detached process running indefinitely.
      // Write the PID as plain text even when Nx forces color on numeric logs.
      const script = `
        const c = require('node:child_process').spawn(process.execPath,
          ['-e', 'setTimeout(()=>{},60000)'], { detached: true, stdio: 'ignore' });
        process.stdout.write(String(c.pid) + '\\n');`;
      const child = spawner.spawn(
        ownership.wrap({
          command: process.execPath,
          args: ['-e', script],
          env: { ...process.env, FORCE_COLOR: 'true' },
          signal: new AbortController().signal,
        }),
      );
      // The first chunk is not always the whole line, nor the only output:
      // wait for a complete line that is only digits.
      const grandchild = await new Promise<number>((resolve, reject) => {
        let text = '';
        const onEnd = () => onError(new Error('No detached child PID'));
        const timer = setTimeout(onEnd, 10_000);
        const cleanup = () => {
          clearTimeout(timer);
          child.stdout.off('data', onData);
          child.stdout.off('end', onEnd);
          child.stdout.off('error', onError);
        };
        const onError = (error: Error) => {
          cleanup();
          reject(error);
        };
        const onData = (data: unknown): void => {
          text += String(data);
          const line = /^(\d+)\r?\n/m.exec(text);
          if (line) {
            cleanup();
            resolve(Number(line[1]));
          }
        };
        child.stdout.once('end', onEnd);
        child.stdout.once('error', onError);
        child.stdout.on('data', onData);
      });
      await ownership.assign(child);
      const last = items.at(-1);
      expect(
        last?.kind === 'processes' && last.records.map(({ pid }) => pid),
      ).toContain(grandchild);
      child.kill('SIGKILL');
      expect(await ownership.terminate()).toBe('ended');
      expect(() => process.kill(grandchild, 0)).toThrow();
      expect(unrelated.exitCode).toBeNull();
    }, 30_000);
  },
);
