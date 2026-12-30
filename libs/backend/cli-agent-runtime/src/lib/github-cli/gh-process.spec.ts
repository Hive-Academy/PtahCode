import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { SpawnedProcessHandle } from '@ptah-extension/platform-core';
import * as paths from './gh-paths';
import { confirmedEnd, GhProcess } from './gh-process';

/** `stopMs` is short so the timeout tests run fast; a test that never waits for it passes a wide one. */
function fixture(platform = process.platform, stopMs = 20) {
  const events = new EventEmitter();
  let spawned!: (pid: number | null) => void;
  const child = Object.assign(events, {
    whenSpawned: new Promise<number | null>((resolve) => {
      spawned = resolve;
    }),
    pid: undefined,
    killed: false,
    exitCode: null,
    kill: () => false,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  }) satisfies SpawnedProcessHandle;
  const kill = jest
    .fn<
      Promise<void>,
      [
        number,
        NodeJS.Signals?,
        ((error: unknown) => void)?,
        { groupOnly?: boolean }?,
      ]
    >()
    .mockResolvedValue(undefined);
  const group = jest.fn(() => true);
  const spawner = { spawnProcess: jest.fn(() => child) };
  const processes = new GhProcess(spawner, {
    platform,
    lock: { retain: () => ({ release: jest.fn() }) },
    killTree: kill,
    groupAbsent: group,
    stopMs,
  });
  const input = {
    path: process.execPath,
    cwd: process.cwd(),
    env: {},
    args: [],
    signal: new AbortController().signal,
  };
  return { child, spawned, kill, group, spawner, processes, input };
}

describe('GhProcess', () => {
  afterEach(() => jest.restoreAllMocks());
  it('refuses a changed binary before dispatch', async () => {
    const f = fixture();
    const identity = paths.executableGuard(f.input.path).fileIdentities?.[0];
    if (!identity) throw new Error('Missing identity fixture');
    const child = f.processes.start({
      ...f.input,
      guard: { fileIdentities: [{ ...identity, size: -1 }] },
    });
    expect(await child.end).toEqual({
      kind: 'not-started',
      errorCode: 'ELAUNCHGUARD',
    });
    expect(f.spawner.spawnProcess).not.toHaveBeenCalled();
  });
  it.each([
    ['git', '/work/parent', '/work/parent'],
    ['git', 'relative/parent', undefined],
    ['gh', '/work/parent', undefined],
  ])('gives %s with ceiling %s the ceiling %s', (tool, ceiling, expected) => {
    const f = fixture('linux');
    jest.spyOn(paths, 'executableGuard').mockReturnValue({});
    f.processes.start({
      ...f.input,
      path: '/usr/bin/' + tool,
      env: { GIT_CEILING_DIRECTORIES: ceiling, GIT_DIR: '/foreign' },
    });
    const calls: unknown[][] = f.spawner.spawnProcess.mock.calls;
    const { env } = calls[0][0] as { env: Record<string, string> };
    expect(env['GIT_CEILING_DIRECTORIES']).toBe(expected);
    expect(env['GIT_DIR']).toBeUndefined();
  });
  it('refuses relative executables and command wrappers before spawn', async () => {
    const f = fixture();
    for (const path of ['gh', process.cwd() + '/gh.cmd'])
      expect(await f.processes.start({ ...f.input, path }).end).toMatchObject({
        kind: 'not-started',
      });
    expect(f.spawner.spawnProcess).not.toHaveBeenCalled();
  });
  it('waits for a late PID and close, and fences all subsequent starts on shutdown', async () => {
    const f = fixture(process.platform, 30_000);
    const other = fixture();
    f.spawner.spawnProcess
      .mockReturnValueOnce(f.child)
      .mockReturnValueOnce(other.child);
    const first = f.processes.start({ ...f.input, stdin: 'payload' });
    expect(f.child.stdin.read().toString()).toBe('payload');
    expect(f.child.stdin.writableEnded).toBe(true);
    const second = f.processes.start(f.input);
    const done = f.processes.terminateAll();
    expect(await f.processes.start(f.input).end).toMatchObject({
      kind: 'not-started',
    });
    expect(f.kill).not.toHaveBeenCalled();
    f.spawned(42);
    other.spawned(43);
    await Promise.resolve();
    expect(f.kill).toHaveBeenCalledTimes(2);
    other.child.emit('close', 0);
    f.child.emit('close', 0);
    await expect(done).resolves.toBe('confirmed');
    await expect(first.end).resolves.toEqual({
      kind: 'closed',
      code: 0,
      hostStopped: true,
    });
    await expect(second.stop()).resolves.toBe('confirmed');
  });
  it('keeps output and the fence after timeout and late close until full confirmation', async () => {
    const f = fixture('linux');
    jest.spyOn(paths, 'executableGuard').mockReturnValue({});
    f.input.cwd = '/private-run';
    f.input.path = '/tools/gh';
    f.group.mockReturnValue(false);
    const child = f.processes.start(f.input);
    f.spawned(42);
    const ended = jest.fn();
    void confirmedEnd(child).then(ended);
    expect(await child.stop()).toBe('unconfirmed');
    f.child.stdout.end(Buffer.from('late bytes'));
    const data = [];
    for await (const chunk of child.stdout) data.push(chunk);
    expect(Buffer.concat(data).toString()).toBe('late bytes');
    f.child.emit('close', 0);
    expect(await child.stop()).toBe('unconfirmed');
    expect(await f.processes.start(f.input).end).toMatchObject({
      kind: 'not-started',
    });
    expect(await child.end).toMatchObject({ kind: 'closed', code: 0 });
    expect(ended).not.toHaveBeenCalled();
    f.group.mockReturnValue(true);
    expect(await child.stop()).toBe('confirmed');
    expect(ended).toHaveBeenCalledTimes(1);
  });
  it.each(['linux', 'win32'] as const)(
    'marks an end only when the host asked for the stop before the exit on %s',
    async (platform) => {
      jest.spyOn(paths, 'executableGuard').mockReturnValue({});
      const setup = () => {
        const f = fixture(platform);
        f.input.cwd = platform === 'win32' ? 'C:\\\\work' : '/work';
        const child = f.processes.start(f.input);
        f.spawned(42);
        return { ...f, owned: child };
      };
      const stopped = setup();
      stopped.kill.mockImplementation(async () => {
        stopped.child.emit('exit', 1);
        stopped.child.emit('close', 1);
      });
      expect(await stopped.processes.terminateAll()).toBe('confirmed');
      expect(await stopped.owned.end).toEqual({
        kind: 'closed',
        code: 1,
        hostStopped: true,
      });

      // The program ended by itself. The later stop only confirms it.
      const exited = setup();
      exited.child.emit('exit', 1);
      const done = exited.processes.terminateAll();
      exited.child.emit('close', 1);
      expect(await done).toBe('confirmed');
      expect(await exited.owned.end).toEqual({ kind: 'closed', code: 1 });
    },
  );
  it('retains a kill error until close and absent group confirm stop (POSIX M9)', async () => {
    const f = fixture('linux');
    jest.spyOn(paths, 'executableGuard').mockReturnValue({});
    f.group.mockReturnValue(false);
    f.kill.mockImplementation(async (_pid, _signal, error) =>
      error?.(new Error('failed')),
    );
    const child = f.processes.start(f.input);
    f.spawned(42);
    expect(await child.stop()).toBe('unconfirmed');
    expect(await f.processes.start(f.input).end).toMatchObject({
      kind: 'not-started',
    });
    f.child.emit('close', 0);
    await Promise.resolve();
    expect(await child.stop()).toBe('unconfirmed');
    f.group.mockReturnValue(true);
    expect(await child.stop()).toBe('confirmed');
    expect(f.kill).toHaveBeenCalledTimes(1);
    const prevSpawns = f.spawner.spawnProcess.mock.calls.length;
    f.processes.start(f.input);
    expect(f.spawner.spawnProcess).toHaveBeenCalledTimes(prevSpawns + 1);
  });
  it.each([true, false])(
    'uses Windows observed close after kill error and between exit and close (success=%s)',
    async (success) => {
      const f = fixture('win32');
      const guard = jest.spyOn(paths, 'executableGuard').mockReturnValue({});
      try {
        const child = f.processes.start({
          ...f.input,
          path: 'C:/tools/gh.exe',
          cwd: 'C:/tools',
        });
        f.spawned(42);
        await Promise.resolve();
        if (!success)
          f.kill.mockImplementation(async (_pid, _sig, onError) =>
            onError?.(new Error('tree kill failed')),
          );
        const stopped = child.stop();
        expect(f.kill).toHaveBeenCalledTimes(1);
        expect(f.kill.mock.calls[0][3]).toEqual({ groupOnly: false });
        if (!success) {
          expect(await stopped).toBe('unconfirmed');
          expect(await f.processes.start(f.input).end).toMatchObject({
            kind: 'not-started',
          });
          f.child.emit('close', 0);
          expect(await child.stop()).toBe('confirmed');
          expect(f.kill).toHaveBeenCalledTimes(1);
        } else {
          f.child.emit('close', 0);
          expect(await stopped).toBe('confirmed');
        }
        expect(f.group).not.toHaveBeenCalled();
      } finally {
        guard.mockRestore();
      }
    },
  );
  it('confirms Windows stop started between exit and close once observed close arrives', async () => {
    const f = fixture('win32');
    const guard = jest.spyOn(paths, 'executableGuard').mockReturnValue({});
    try {
      const child = f.processes.start({
        ...f.input,
        path: 'C:/tools/gh.exe',
        cwd: 'C:/tools',
      });
      f.spawned(42);
      await Promise.resolve();
      f.child.emit('exit', 0);
      const stopped = child.stop();
      expect(f.kill).not.toHaveBeenCalled();
      f.child.emit('close', 0);
      expect(await stopped).toBe('confirmed');
    } finally {
      guard.mockRestore();
    }
  });
  it('retains ownership when worker loss synthesizes a close', async () => {
    const f = fixture();
    Object.assign(f.child, { exitObserved: false, killed: true });
    const child = f.processes.start(f.input);
    f.spawned(null);
    f.child.emit('close', null);
    expect(await child.stop()).toBe('unconfirmed');
    expect(await f.processes.start(f.input).end).toMatchObject({
      kind: 'not-started',
    });
    expect(f.kill).not.toHaveBeenCalled();
  });
  it('never signals an invalid process ID', async () => {
    const f = fixture();
    const child = f.processes.start(f.input);
    f.spawned(0);
    f.child.emit('close', 1);
    expect(await child.stop()).toBe('unconfirmed');
    expect(f.kill).not.toHaveBeenCalled();
    expect(f.group).not.toHaveBeenCalled();
  });
  it('preserves the guard refusal on definite non-start', async () => {
    const f = fixture();
    const child = f.processes.start(f.input);
    f.spawned(null);
    f.child.emit('error', Object.assign(new Error(), { code: 'ELAUNCHGUARD' }));
    expect(await child.end).toEqual({
      kind: 'not-started',
      errorCode: 'ELAUNCHGUARD',
    });
    expect(await child.stop()).toBe('confirmed');
  });
  it('retryFenced() returns confirmed when empty, retries all fenced handles in one turn, and lifts the fence on confirmation', async () => {
    const f1 = fixture('linux');
    const f2 = fixture('linux');
    jest.spyOn(paths, 'executableGuard').mockReturnValue({});
    let groupGone = false;
    const f = new GhProcess(
      {
        spawnProcess: jest
          .fn()
          .mockReturnValueOnce(f1.child)
          .mockReturnValueOnce(f2.child),
      },
      {
        platform: 'linux',
        lock: { retain: () => ({ release: jest.fn() }) },
        killTree: jest.fn(async (_pid, _sig, onError) => {
          onError?.(new Error('kill error'));
        }),
        groupAbsent: () => groupGone,
        // No step below waits for this limit: a failed kill ends a stop at once and a
        // closed child confirms at once. A short real-time limit only made the last
        // confirmation depend on runner speed, so it is wide on purpose.
        stopMs: 30_000,
      },
    );

    expect(await f.retryFenced()).toBe('confirmed');
    expect(f.hasFenced()).toBe(false);

    const p1 = f.start(f1.input);
    const p2 = f.start(f2.input);
    f1.spawned(101);
    f2.spawned(102);
    await Promise.resolve();

    expect(await Promise.all([p1.stop(), p2.stop()])).toEqual([
      'unconfirmed',
      'unconfirmed',
    ]);
    expect(f.hasFenced()).toBe(true);
    expect(await f.retryFenced()).toBe('unconfirmed');
    expect(await f.start(f1.input).end).toMatchObject({ kind: 'not-started' });

    f1.child.emit('close', 0);
    f2.child.emit('close', 0);
    groupGone = true;

    const p1StopSpy = jest.spyOn(p1, 'stop');
    const p2StopSpy = jest.spyOn(p2, 'stop');
    const retried = f.retryFenced();
    expect(p1StopSpy).toHaveBeenCalledTimes(1);
    expect(p2StopSpy).toHaveBeenCalledTimes(1);
    expect(await retried).toBe('confirmed');
    expect(f.hasFenced()).toBe(false);
  });
  it('lifts the fence without a new signal when the child ends after a failed stop, and reports both changes', async () => {
    const f = fixture('linux');
    jest.spyOn(paths, 'executableGuard').mockReturnValue({});
    f.kill.mockImplementation(async (_pid, _signal, error) =>
      error?.(new Error('failed')),
    );
    const fenced: boolean[] = [];
    const unsubscribe = f.processes.onFenceChange(() =>
      fenced.push(f.processes.hasFenced()),
    );
    const child = f.processes.start(f.input);
    f.spawned(42);
    expect(await child.stop()).toBe('unconfirmed');
    expect(fenced).toEqual([true]);
    f.child.emit('close', 0);
    await confirmedEnd(child);
    expect(fenced).toEqual([true, false]);
    expect(f.kill).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
