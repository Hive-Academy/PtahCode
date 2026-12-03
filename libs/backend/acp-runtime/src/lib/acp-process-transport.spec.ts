/**
 * AcpProcessTransport spec — drives REAL `node -e` children so the stdio
 * bridging, stderr line splitting and lifecycle are exercised against the
 * OS, not a fake. Only `killProcessTree` is mocked (tree-kill is a real
 * `taskkill` walk we must not fire in a unit test); the child itself exits
 * through the graceful stdin end.
 *
 * SDK import boundary: no runtime SDK import lives here — this module knows
 * nothing about ACP messages. `jest.requireActual` below is the Jest API,
 * not a bare `require` call.
 */
const mockKillProcessTree = jest.fn();

jest.mock('@ptah-extension/platform-core', () => {
  const actual = jest.requireActual<
    typeof import('@ptah-extension/platform-core')
  >('@ptah-extension/platform-core');
  return {
    ...actual,
    killProcessTree: (...args: unknown[]) => mockKillProcessTree(...args),
  };
});

import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { Writable } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import {
  ProcessTerminationError,
  type IProcessSpawner,
  type ProcessErrorListener,
  type ProcessExitListener,
  type SpawnedProcessHandle,
} from '@ptah-extension/platform-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { spawnAcpProcess } from './acp-process-transport';

/**
 * A spawner over a plain `child_process.spawn` that keeps the `ChildProcess`,
 * so a spec can emit events on the real child the transport listens to.
 */
function createRecordingSpawner(stdin?: Writable): {
  spawner: IProcessSpawner;
  child: () => ChildProcess | undefined;
} {
  let last: ChildProcess | undefined;
  const spawner: IProcessSpawner = {
    spawnProcess: (request) => {
      const real = spawn(request.command, [...request.args], {
        cwd: request.cwd,
        env: request.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      last = real;
      const handle: SpawnedProcessHandle = {
        stdin: stdin ?? real.stdin,
        stdout: real.stdout,
        stderr: real.stderr,
        whenSpawned: Promise.resolve(real.pid ?? null),
        get pid() {
          return real.pid;
        },
        get killed() {
          return real.killed;
        },
        get exitCode() {
          return real.exitCode;
        },
        kill: (signal) => real.kill(signal),
        on: (
          event: 'exit' | 'close' | 'error',
          listener: ProcessExitListener | ProcessErrorListener,
        ) => {
          real.on(event, listener);
        },
        once: (
          event: 'exit' | 'close' | 'error',
          listener: ProcessExitListener | ProcessErrorListener,
        ) => {
          real.once(event, listener);
        },
        off: (
          event: 'exit' | 'close' | 'error',
          listener: ProcessExitListener | ProcessErrorListener,
        ) => {
          real.off(event, listener);
        },
      };
      return handle;
    },
  };
  return { spawner, child: () => last };
}

/**
 * What every spec hands the transport: a plain recording spawner, the complete
 * inherited environment and no console. A spec that needs the child itself
 * passes its own `spawner` after this spread.
 */
const spawnDefaults = () => ({
  spawner: createRecordingSpawner().spawner,
  env: { ...process.env },
  needsConsole: false,
});

/** Collects the lines the transport hands to `onStderrLine`, in order. */
function recordStderr(): {
  lines: string[];
  onLine: (line: string) => void;
  waitFor: (line: string) => Promise<void>;
} {
  const lines: string[] = [];
  const waiters: Array<{ line: string; resolve: () => void }> = [];
  const onLine = (line: string): void => {
    lines.push(line);
    for (const waiter of [...waiters]) {
      if (waiter.line === line) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    }
  };
  const waitFor = (line: string): Promise<void> =>
    new Promise((resolve) => {
      // The line may already have been delivered before the caller waits.
      if (lines.includes(line)) {
        resolve();
        return;
      }
      waiters.push({ line, resolve });
    });
  return { lines, onLine, waitFor };
}

/** Drains the readable to a string. Resolves once the transport closes it. */
async function readAll(readable: ReadableStream<Uint8Array>): Promise<string> {
  const reader = readable.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * Echo child: writes the stderr fixtures up front (ANSI, empty, oversized,
 * plain), then echoes every stdin line back on stdout and exits 0 once stdin
 * ends. `\\n` inside this template is a two-character escape the CHILD's
 * parser evaluates, so the argv stays short.
 */
const ECHO_SCRIPT = [
  "process.stderr.write('\\x1b[31mred stderr line\\x1b[0m\\n');",
  "process.stderr.write('\\n');",
  "process.stderr.write('x'.repeat(70000) + '\\n');",
  "process.stderr.write('plain line\\n');",
  "process.stdin.setEncoding('utf8');",
  "let tail = '';",
  "process.stdin.on('data', (chunk) => {",
  '  tail += chunk;',
  "  let i = tail.indexOf('\\n');",
  '  while (i >= 0) {',
  '    const line = tail.slice(0, i);',
  '    tail = tail.slice(i + 1);',
  "    if (line.length > 0) process.stdout.write(line + '\\n');",
  "    i = tail.indexOf('\\n');",
  '  }',
  '});',
  "process.stdin.on('end', () => { process.exit(0); });",
].join('\n');

/** Kill-path child: announces itself on stderr, then waits for stdin to end. */
const WAIT_SCRIPT = [
  "process.stderr.write('ready\\n');",
  "process.stdin.on('end', () => { process.exit(0); });",
  'process.stdin.resume();',
].join('\n');

describe('spawnAcpProcess', () => {
  beforeEach(() => {
    mockKillProcessTree.mockReset();
  });

  it('round-trips NDJSON through stdin/stdout and delivers stderr lines', async () => {
    const stderr = recordStderr();
    const transport = spawnAcpProcess({
      command: process.execPath,
      args: ['-e', ECHO_SCRIPT],
      cwd: process.cwd(),
      ...spawnDefaults(),
      onStderrLine: stderr.onLine,
    });

    const writer = transport.stream.writable.getWriter();
    const encoder = new TextEncoder();
    await writer.write(encoder.encode('{"n":1}\n'));
    await writer.write(encoder.encode('{"n":2}\n'));

    // Both writes flushed, so the child is attached and alive.
    expect(transport.getPid()).toBeDefined();
    // The spawn report carries the same pid (a caller tracks it before setup).
    await expect(transport.spawned).resolves.toBe(transport.getPid());

    // Ends stdin -> the child echoes nothing more and exits 0.
    await writer.close();

    const stdout = await readAll(transport.stream.readable);
    expect(stdout).toBe('{"n":1}\n{"n":2}\n');

    const exit = await transport.exited;
    expect(exit).toEqual({ code: 0, signal: null });
    expect(transport.getPid()).toBeUndefined();

    // All four stderr lines were written at child start, so waiting for
    // the last one proves the collected array is complete.
    await stderr.waitFor('plain line');
    expect(stderr.lines).toEqual([
      'red stderr line',
      'x'.repeat(64 * 1024) + ' …[truncated]',
      'plain line',
    ]);
  }, 15000);

  /** Run `body` with `process.platform` reading `platform`. */
  async function onPlatform(platform: NodeJS.Platform, body: () => Promise<void>): Promise<void> {
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    try {
      await body();
    } finally {
      if (original) Object.defineProperty(process, 'platform', original);
    }
  }

  it('kill() after the child exited never signals its (reusable) bare pid', async () => {
    const transport = spawnAcpProcess({
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      cwd: process.cwd(),
      ...spawnDefaults(),
    });
    await transport.exited;
    await onPlatform('win32', async () => {
      transport.kill();
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    expect(mockKillProcessTree).not.toHaveBeenCalled();
  }, 15000);

  it('kill() after the leader exited on POSIX signals only its process group', async () => {
    const transport = spawnAcpProcess({
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      cwd: process.cwd(),
      ...spawnDefaults(),
    });
    await transport.exited;
    await onPlatform('linux', async () => {
      transport.kill();
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    expect(mockKillProcessTree).toHaveBeenCalledTimes(1);
    expect(mockKillProcessTree).toHaveBeenCalledWith(
      expect.any(Number),
      'SIGTERM',
      expect.any(Function),
      { groupOnly: true },
    );
  }, 15000);

  it('joins the Windows sweep when ending stdin exits before tree-kill dispatch', async () => {
    await onPlatform('win32', async () => {
      let finishSweep: () => void = () => undefined;
      const orphanCleanupDone = new Promise<void>((resolve) => { finishSweep = resolve; });
      const child = new EventEmitter();
      const stdin = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
      jest.spyOn(stdin, 'end').mockImplementation(() => {
        child.emit('exit', 0, null);
        child.emit('close', 0, null);
        return stdin;
      });
      const handle: SpawnedProcessHandle = Object.assign(child, {
        stdin, stdout: null, stderr: null, pid: 123, exitCode: null, killed: false,
        whenSpawned: Promise.resolve(123), kill: jest.fn(), orphanCleanupDone,
      });
      const transport = spawnAcpProcess({
        command: 'copilot', args: ['--acp'], cwd: process.cwd(), ...spawnDefaults(),
        spawner: { spawnProcess: () => handle },
      });
      await transport.spawned;
      transport.kill();
      await transport.exited;
      const completed = jest.fn();
      const stopped = transport.stopped?.then(completed);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(mockKillProcessTree).not.toHaveBeenCalled();
      expect(completed).not.toHaveBeenCalled();
      finishSweep();
      await stopped;
      expect(completed).toHaveBeenCalledTimes(1);
    });
  });

  it('reports failed tree termination and keeps observing the child after the fallback times out', async () => {
    jest.useFakeTimers();
    try {
      const child = new EventEmitter();
      const kill = jest.fn(() => true);
      const handle: SpawnedProcessHandle = Object.assign(child, {
        stdin: null, stdout: null, stderr: null, pid: 123, exitCode: null, killed: false,
        whenSpawned: Promise.resolve(123), kill,
      });
      const denial = new Error('tree kill denied');
      mockKillProcessTree.mockImplementation((_pid, _signal, onError: (error: Error) => void) => onError(denial));
      const logger = createMockLogger();
      const transport = spawnAcpProcess({
        command: 'copilot', args: ['--acp'], cwd: process.cwd(), ...spawnDefaults(), logger,
        spawner: { spawnProcess: () => handle },
      });
      await transport.spawned;
      transport.kill();
      const failed = expect(transport.stopped).rejects.toBeInstanceOf(ProcessTerminationError);
      await jest.advanceTimersByTimeAsync(4000);
      await failed;
      expect(kill).toHaveBeenCalledWith('SIGKILL');
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('termination failed'), { error: denial.message });
      expect(transport.getPid()).toBe(123);
      child.emit('exit', 0, null);
      child.emit('close', 0, null);
      await expect(transport.exited).resolves.toMatchObject({ code: 0 });
      expect(transport.getPid()).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('kill() while the command is being prepared settles at once and never spawns', async () => {
    const spawnProcess = jest.fn();
    let finishPreparing!: () => void;
    const prepareCommand = jest.fn(
      () =>
        new Promise<{ command: string; prefixArgs: string[] }>((resolve) => {
          finishPreparing = () => resolve({ command: 'grok', prefixArgs: [] });
        }),
    );
    const transport = spawnAcpProcess({
      command: 'grok',
      args: ['agent'],
      cwd: '.',
      env: {},
      needsConsole: false,
      spawner: { spawnProcess } as unknown as IProcessSpawner,
      prepareCommand,
    });
    const writer = transport.stream.writable.getWriter();
    const queued = writer.write(new TextEncoder().encode('{"queued":true}\n'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(prepareCommand).toHaveBeenCalledTimes(1);

    transport.kill();
    await expect(transport.exited).resolves.toEqual({ code: null, signal: 'error' });
    await expect(queued).resolves.toBeUndefined();

    finishPreparing();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(mockKillProcessTree).not.toHaveBeenCalled();
    expect(transport.getPid()).toBeUndefined();
  });

  it('kill() ends stdin, tree-kills once, and clears the pid', async () => {
    const stderr = recordStderr();
    const transport = spawnAcpProcess({
      command: process.execPath,
      args: ['-e', WAIT_SCRIPT],
      cwd: process.cwd(),
      ...spawnDefaults(),
      onStderrLine: stderr.onLine,
    });

    await stderr.waitFor('ready');
    const pid = transport.getPid();
    expect(pid).toBeDefined();

    transport.kill();
    transport.kill(); // second call must be a no-op

    const exit = await transport.exited;
    expect(exit).toEqual({ code: 0, signal: null });
    expect(mockKillProcessTree).toHaveBeenCalledTimes(1);
    expect(mockKillProcessTree).toHaveBeenCalledWith(pid, 'SIGTERM', expect.any(Function));
    expect(transport.getPid()).toBeUndefined();
  }, 15000);

  it('hands the child exactly the environment it was given', async () => {
    process.env['PTAH_ACP_SPEC_INHERITED'] = 'inherited';
    try {
      const transport = spawnAcpProcess({
        command: process.execPath,
        args: [
          '-e',
          'process.stdout.write(JSON.stringify({ lane: process.env.PTAH_ACP_SPEC_LANE, inherited: process.env.PTAH_ACP_SPEC_INHERITED }) + "\\n");',
        ],
        cwd: process.cwd(),
        ...spawnDefaults(),
        env: { ...process.env, PTAH_ACP_SPEC_LANE: 'lane-only' },
      });

      const stdout = await readAll(transport.stream.readable);
      expect(JSON.parse(stdout)).toEqual({
        lane: 'lane-only',
        inherited: 'inherited',
      });
      await expect(transport.exited).resolves.toEqual({
        code: 0,
        signal: null,
      });
    } finally {
      delete process.env['PTAH_ACP_SPEC_INHERITED'];
    }
  }, 15000);

  it('an error on a running child keeps its pid, so kill() still tree-kills it', async () => {
    const stderr = recordStderr();
    const logger = createMockLogger();
    const recording = createRecordingSpawner();
    const transport = spawnAcpProcess({
      command: process.execPath,
      args: ['-e', WAIT_SCRIPT],
      cwd: process.cwd(),
      ...spawnDefaults(),
      spawner: recording.spawner,
      onStderrLine: stderr.onLine,
      logger,
    });

    await stderr.waitFor('ready');
    const pid = transport.getPid();
    expect(pid).toBeDefined();

    // What Node emits when, for example, a signal cannot be delivered.
    recording.child()?.emit('error', new Error('kill EPERM'));

    expect(transport.getPid()).toBe(pid);
    const pending = Symbol('pending');
    await expect(
      Promise.race([transport.exited, Promise.resolve(pending)]),
    ).resolves.toBe(pending);
    expect(logger.warn).toHaveBeenCalledWith(
      '[AcpProcessTransport] error on a running agent process',
      { pid, error: 'kill EPERM' },
    );

    transport.kill();
    await expect(transport.exited).resolves.toEqual({ code: 0, signal: null });
    expect(mockKillProcessTree).toHaveBeenCalledWith(pid, 'SIGTERM', expect.any(Function));
  }, 15000);

  it('closes the readable shortly after exit when a descendant keeps stdout open', async () => {
    // The child hands its stdout pipe to a long-lived grandchild, prints the
    // grandchild pid and exits: 'exit' fires, 'close' does not. `detached`
    // keeps the grandchild out of the child's Windows job object, which would
    // otherwise kill it together with the child.
    const script = [
      "const { spawn } = require('child_process');",
      "const gc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: ['ignore', 'inherit', 'ignore'], detached: true });",
      "process.stdout.write('gc ' + gc.pid + '\\n', () => process.exit(0));",
    ].join('\n');
    const transport = spawnAcpProcess({
      command: process.execPath,
      args: ['-e', script],
      cwd: process.cwd(),
      ...spawnDefaults(),
    });

    // Without the exit grace this read hangs until the grandchild ends (20 s,
    // past the spec timeout), so the grandchild also cleans itself up.
    const stdout = await readAll(transport.stream.readable);
    const grandchildPid = Number(/^gc (\d+)$/m.exec(stdout)?.[1]);
    expect(grandchildPid).toBeGreaterThan(0);
    // Still alive and holding the pipe: proves 'close' could not have fired.
    expect(process.kill(grandchildPid)).toBe(true);
    await expect(transport.exited).resolves.toEqual({
      code: 0,
      signal: null,
    });
  }, 10000);

  it('a failed spawn settles exited with signal "error", closes the readable, and drops late writes', async () => {
    const stderr = recordStderr();
    const transport = spawnAcpProcess({
      command: 'ptah-no-such-binary-617',
      args: [],
      cwd: process.cwd(),
      ...spawnDefaults(),
      onStderrLine: stderr.onLine,
    });

    const exit = await transport.exited;
    expect(exit).toEqual({ code: null, signal: 'error' });
    expect(transport.getPid()).toBeUndefined();
    // A process that never started is never reported as spawned.
    await expect(transport.spawned).resolves.toBeUndefined();

    const first = await transport.stream.readable.getReader().read();
    expect(first.done).toBe(true);

    // A write made after the failure is dropped, not thrown into the SDK.
    const writer = transport.stream.writable.getWriter();
    await expect(
      writer.write(new TextEncoder().encode('{"late":true}\n')),
    ).resolves.toBeUndefined();
  }, 15000);

  it('spawns the prepared command through the spawner with the agent spawn options', async () => {
    const spawnProcess = jest.fn(() => {
      throw new Error('stop here');
    });
    const prepareCommand = jest.fn(async () => ({
      command: '/opt/node/bin/node',
      prefixArgs: ['/opt/npm/grok/cli.js'],
    }));
    const transport = spawnAcpProcess({
      command: '/opt/npm/grok.cmd',
      args: ['agent', '--no-leader', 'stdio'],
      cwd: '/work/repo',
      env: { LANE: '1' },
      needsConsole: true,
      spawner: { spawnProcess } as unknown as IProcessSpawner,
      prepareCommand,
    });

    await expect(transport.exited).resolves.toEqual({ code: null, signal: 'error' });
    expect(prepareCommand).toHaveBeenCalledWith('/opt/npm/grok.cmd', ['agent', '--no-leader', 'stdio']);
    expect(spawnProcess).toHaveBeenCalledWith({
      command: '/opt/node/bin/node',
      args: ['/opt/npm/grok/cli.js', 'agent', '--no-leader', 'stdio'],
      cwd: '/work/repo',
      env: { LANE: '1' },
      detached: process.platform !== 'win32',
      cleanupOrphanDescendants: true,
      windowsJobPolicy: 'no-job',
      needsConsole: true,
    });
  });

  it('settles as a failed spawn when no spawner was supplied, or the command is refused', async () => {
    const logger = createMockLogger();
    const missing = spawnAcpProcess({
      command: 'grok', args: [], cwd: '.', env: {}, needsConsole: false, logger,
    });
    await expect(missing.exited).resolves.toEqual({ code: null, signal: 'error' });
    await expect(missing.spawned).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      '[AcpProcessTransport] agent process was not spawned',
      { command: 'grok', error: 'no process spawner was supplied for the agent process' },
    );

    const refused = spawnAcpProcess({
      command: 'grok', args: [], cwd: '.', env: {}, needsConsole: false,
      spawner: createRecordingSpawner().spawner,
      prepareCommand: () => Promise.reject(new Error('command line too long')),
    });
    await expect(refused.exited).resolves.toEqual({ code: null, signal: 'error' });
  });

  describe('stdin backpressure', () => {
    /** A stdin whose buffer is full after one chunk until `release()` is called. */
    function createFullStdin(): { stdin: Writable; release: () => void } {
      let pending: (() => void) | undefined;
      const stdin = new Writable({
        highWaterMark: 1,
        write(_chunk, _encoding, callback) {
          pending = () => callback();
        },
      });
      return { stdin, release: () => pending?.() };
    }

    async function startWithFullStdin(full: { stdin: Writable }) {
      const stderr = recordStderr();
      const recording = createRecordingSpawner(full.stdin);
      const transport = spawnAcpProcess({
        command: process.execPath,
        args: ['-e', WAIT_SCRIPT],
        cwd: process.cwd(),
        ...spawnDefaults(),
        spawner: recording.spawner,
        onStderrLine: stderr.onLine,
      });
      await stderr.waitFor('ready');
      const writer = transport.stream.writable.getWriter();
      let settled = false;
      const write = writer
        .write(new TextEncoder().encode('{"n":1}\n'))
        .then(() => {
          settled = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const finish = async (): Promise<void> => {
        // The real child waits for its own stdin to end.
        recording.child()?.stdin?.end();
        await transport.exited;
      };
      return { write, isSettled: () => settled, finish };
    }

    it('holds a write until the full stdin drains', async () => {
      const full = createFullStdin();
      const run = await startWithFullStdin(full);

      expect(run.isSettled()).toBe(false);
      full.release();
      await run.write;
      expect(run.isSettled()).toBe(true);
      expect(full.stdin.listenerCount('drain')).toBe(0);
      expect(full.stdin.listenerCount('close')).toBe(0);

      await run.finish();
    }, 15000);

    it('drops a held write when the full stdin closes instead of draining', async () => {
      const full = createFullStdin();
      const run = await startWithFullStdin(full);

      expect(run.isSettled()).toBe(false);
      full.stdin.destroy();
      await run.write;
      expect(run.isSettled()).toBe(true);
      expect(full.stdin.listenerCount('drain')).toBe(0);

      await run.finish();
    }, 15000);
  });
});
