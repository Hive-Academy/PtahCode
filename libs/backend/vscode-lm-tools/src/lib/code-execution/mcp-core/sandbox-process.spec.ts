import type { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import {
  MAX_NESTED_RUNS,
  MAX_PARALLEL_RUNS,
  MAX_QUEUE_WAIT_MS,
  SandboxUnavailableError,
  acquireSandboxSlot,
  buildSandboxEnv,
  buildSandboxFlags,
  liveSandboxProcessCount,
  nodeSupportsPermissionFlag,
  runAsSandboxCall,
  runInSandbox,
  sandboxSlotState,
  type SandboxProcess,
  type SandboxRunOptions,
} from './sandbox-process';
import { buildSandboxMainSource } from './sandbox-child-source';
import { SandboxProtocolError } from './sandbox-wire';

/** A process whose pipes the test drives by hand. */
class FakeProcess extends EventEmitter implements SandboxProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly signals: string[] = [];
  readonly written: string[] = [];

  constructor() {
    super();
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk: string) => this.written.push(chunk));
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.signals.push(signal);
    setImmediate(() => this.end(null, signal));
    return true;
  }

  /** The process ends: `exit` first, `close` once its pipes are done. */
  end(code: number | null, signal: string | null): void {
    this.emit('exit', code, signal);
    setImmediate(() => this.emit('close', code, signal));
  }

  /** Send lines from the process to the host. */
  send(...lines: string[]): void {
    this.stdout.write(lines.map((line) => `${line}\n`).join(''));
  }

  frames(): string[] {
    return this.written.join('').split('\n').filter(Boolean);
  }
}

const tick = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

async function until(check: () => boolean, label = 'condition'): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function setup(overrides: Partial<SandboxRunOptions> = {}): {
  child: FakeProcess;
  invoke: jest.Mock;
  logs: Array<[string, string]>;
  result: Promise<unknown>;
} {
  const child = new FakeProcess();
  const invoke = jest.fn(async (_path: string, _args: unknown[]) =>
    JSON.stringify({ ok: true, value: 'v' }),
  );
  const logs: Array<[string, string]> = [];
  const result = runInSandbox(
    {
      source: 'return 1',
      shapeJson: '{"files":{"read":1}}',
      scope: new Set(['files.read']),
      timeoutMs: 5000,
      timeoutMessage: 'timeout!',
      cancelledMessage: 'cancelled!',
      invoke,
      onLog: (level, message) => logs.push([level, message]),
      ...overrides,
    },
    () => child,
  );
  // Rejections are asserted by the test; keep an early handler quiet.
  result.catch(() => undefined);
  return { child, invoke, logs, result };
}

describe('runInSandbox', () => {
  it('sends one start frame with the code, the description and the timeout', async () => {
    const { child, result } = setup();
    child.send('D\t{"k":"u"}');
    await result;
    const [start] = child.frames();
    expect(start.startsWith('X\t')).toBe(true);
    expect(JSON.parse(start.slice(2))).toEqual({
      src: 'return 1',
      shape: '{"files":{"read":1}}',
      timeoutMs: 5000,
    });
  });

  it('answers a call of a method in scope and ends the process after the result', async () => {
    const { child, invoke, result } = setup();
    child.send('C\t1\tfiles.read\t{"n":2,"u":[],"a":["a.ts",{"n":1}]}');
    await until(() => child.frames().some((f) => f.startsWith('R\t1\t')));
    expect(invoke).toHaveBeenCalledWith('files.read', ['a.ts', { n: 1 }]);
    expect(child.frames()).toContain('R\t1\t{"ok":true,"value":"v"}');
    child.send('D\t{"k":"j","v":"42"}');
    await expect(result).resolves.toEqual({ k: 'j', v: '42' });
    expect(child.signals).toContain('SIGKILL');
  });

  it.each([
    'constructor',
    '__proto__',
    'files',
    'files.constructor',
    'files.read.call',
    'files.read.constructor',
    'toString',
    'files.write',
    'files.read ',
    ' files.read',
  ])(
    'answers a call of %p with a refusal and does not run it',
    async (path) => {
      const { child, invoke, result } = setup();
      child.send(`C\t1\t${path}\t{"n":0,"u":[],"a":[]}`);
      await until(() => child.frames().some((f) => f.startsWith('R\t1\t')));
      expect(invoke).not.toHaveBeenCalled();
      const reply = child.frames().find((f) => f.startsWith('R\t1\t')) ?? '';
      expect(JSON.parse(reply.slice(4))).toEqual({
        ok: false,
        error: `ptah.${path} is not a function`,
      });
      child.send('D\t{"k":"u"}');
      await result;
    },
  );

  it('refuses arguments that are not an argument envelope', async () => {
    const { child, invoke, result } = setup();
    child.send('C\t1\tfiles.read\t{"a":1}', 'C\t2\tfiles.read\t{not json');
    await until(() => child.frames().some((f) => f.startsWith('R\t2\t')));
    expect(invoke).not.toHaveBeenCalled();
    expect(child.frames().filter((f) => f.startsWith('R\t'))).toHaveLength(2);
    child.send('D\t{"k":"u"}');
    await result;
  });

  it('restores top-level undefined arguments and keeps count and order', async () => {
    const { child, invoke, result } = setup();
    child.send('C\t1\tfiles.read\t{"n":3,"u":[1],"a":["a",null,{"o":1}]}');
    await until(() => invoke.mock.calls.length > 0);
    const [[, args]] = invoke.mock.calls as Array<[string, unknown[]]>;
    expect(args).toHaveLength(3);
    expect(args[1]).toBeUndefined();
    expect(1 in args).toBe(true);
    expect(args).toEqual(['a', undefined, { o: 1 }]);
    child.send('D\t{"k":"u"}');
    await result;
  });

  it('keeps null different from undefined and ignores a marker spelled in a value', async () => {
    const { child, invoke, result } = setup();
    child.send(
      'C\t1\tfiles.read\t{"n":2,"u":[],"a":[null,{"undef":true,"u":[0],"n":9}]}',
    );
    await until(() => invoke.mock.calls.length > 0);
    const [[, args]] = invoke.mock.calls as Array<[string, unknown[]]>;
    expect(args[0]).toBeNull();
    expect(args[1]).toEqual({ undef: true, u: [0], n: 9 });
    child.send('D\t{"k":"u"}');
    await result;
  });

  it.each([
    ['a count that does not match', '{"n":2,"u":[],"a":[1]}'],
    ['a position out of range', '{"n":1,"u":[1],"a":[null]}'],
    ['a repeated position', '{"n":2,"u":[0,0],"a":[null,null]}'],
    ['a position that is not an integer', '{"n":1,"u":[0.5],"a":[null]}'],
    ['an array instead of the envelope', '[1]'],
  ])('refuses %s in the arguments', async (_name, text) => {
    const { child, invoke, result } = setup();
    child.send(`C\t1\tfiles.read\t${text}`);
    await until(() => child.frames().some((f) => f.startsWith('R\t1\t')));
    expect(invoke).not.toHaveBeenCalled();
    child.send('D\t{"k":"u"}');
    await result;
  });

  it('drops a __proto__ key from the arguments', async () => {
    const { child, invoke, result } = setup();
    child.send(
      'C\t1\tfiles.read\t{"n":1,"u":[],"a":[{"__proto__":{"x":1},"y":2}]}',
    );
    await until(() => invoke.mock.calls.length > 0);
    const [[, args]] = invoke.mock.calls as Array<[string, unknown[]]>;
    expect(args).toEqual([{ y: 2 }]);
    expect(Object.getPrototypeOf(args[0])).toBe(Object.prototype);
    child.send('D\t{"k":"u"}');
    await result;
  });

  it('replaces a reply that is too large', async () => {
    const huge = 'x'.repeat(64 * 1024 * 1024 + 1);
    const { child, result } = setup({
      invoke: async () => huge,
    });
    child.send('C\t1\tfiles.read\t{"n":0,"u":[],"a":[]}');
    await until(() => child.frames().some((f) => f.startsWith('R\t1\t')));
    const reply = child.frames().find((f) => f.startsWith('R\t1\t')) ?? '';
    expect(reply.length).toBeLessThan(200);
    expect(reply).toContain('too large');
    child.send('D\t{"k":"u"}');
    await result;
  });

  it.each([
    ['an unknown frame', 'Z\tx', /unknown frame/],
    ['a frame without a type', 'hello', /unknown frame/],
    ['a malformed call', 'C\t1\tfiles.read', /malformed call frame/],
    ['a result of the wrong shape', 'D\t{"k":"j"}', /invalid result frame/],
    ['a log line of the wrong shape', 'L\tlog\t1', /invalid log frame/],
  ])(
    'ends the run on %s and kills the process',
    async (_name, line, message) => {
      const { child, result } = setup();
      child.send(line);
      await expect(result).rejects.toThrow(message);
      await expect(result).rejects.toBeInstanceOf(SandboxProtocolError);
      expect(child.signals).toContain('SIGKILL');
    },
  );

  it('ends the run when a call id does not grow', async () => {
    const { child, result } = setup();
    child.send(
      'C\t2\tfiles.read\t{"n":0,"u":[],"a":[]}',
      'C\t2\tfiles.read\t{"n":0,"u":[],"a":[]}',
    );
    await expect(result).rejects.toThrow(/call id out of order/);
    expect(child.signals).toContain('SIGKILL');
  });

  it('counts the bytes of a complete line against the line limit', async () => {
    const { child, result } = setup({ limits: { maxLineBytes: 100 } });
    // 60 characters, 180 bytes: fewer characters than the limit, more bytes.
    child.send(`D\t${'\u20ac'.repeat(60)}`);
    await expect(result).rejects.toThrow(/line too long/);
    expect(child.signals).toContain('SIGKILL');
  });

  it('refuses a complete line over the limit that arrives in one chunk with its break', async () => {
    const { child, result } = setup({ limits: { maxLineBytes: 50 } });
    child.stdout.write(`D\t${'x'.repeat(100)}\n`);
    await expect(result).rejects.toThrow(/line too long/);
  });

  it('ends the run on a line that never ends', async () => {
    const { child, result } = setup({ limits: { maxLineBytes: 1000 } });
    child.stdout.write('x'.repeat(1001));
    await expect(result).rejects.toThrow(/line too long/);
    expect(child.signals).toContain('SIGKILL');
  });

  it('ends the run when the process sends too much in total', async () => {
    const { child, result } = setup({ limits: { maxTotalOutputBytes: 100 } });
    child.send('L\tlog\t"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"');
    child.send('L\tlog\t"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"');
    child.send('L\tlog\t"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"');
    await expect(result).rejects.toThrow(/too much output/);
    expect(child.signals).toContain('SIGKILL');
  });

  it('counts the bytes of a text chunk, not its characters', async () => {
    const { child, result } = setup({ limits: { maxTotalOutputBytes: 100 } });
    // 60 characters of 2 bytes each: 120 bytes.
    // A text chunk (not a Buffer) reaches the counting branch for text.
    child.stdout.setEncoding('utf8');
    child.stdout.write('é'.repeat(60));
    await expect(result).rejects.toThrow(/too much output/);
    expect(child.signals).toContain('SIGKILL');
  });

  it('runs at most the allowed number of calls at once and bounds the waiting calls', async () => {
    let running = 0;
    let peak = 0;
    const gates: Array<() => void> = [];
    const { child, result } = setup({
      limits: { maxActiveCalls: 2, maxQueuedCalls: 3 },
      invoke: () =>
        new Promise<string>((resolve) => {
          running++;
          peak = Math.max(peak, running);
          gates.push(() => {
            running--;
            resolve('{"ok":true,"value":null}');
          });
        }),
    });
    child.send(
      'C\t1\tfiles.read\t{"n":0,"u":[],"a":[]}',
      'C\t2\tfiles.read\t{"n":0,"u":[],"a":[]}',
      'C\t3\tfiles.read\t{"n":0,"u":[],"a":[]}',
      'C\t4\tfiles.read\t{"n":0,"u":[],"a":[]}',
      'C\t5\tfiles.read\t{"n":0,"u":[],"a":[]}',
    );
    await until(() => gates.length === 2);
    expect(peak).toBe(2);
    gates.shift()?.();
    await until(() => gates.length === 2);
    expect(peak).toBe(2);
    child.send(
      'C\t6\tfiles.read\t{"n":0,"u":[],"a":[]}',
      'C\t7\tfiles.read\t{"n":0,"u":[],"a":[]}',
      'C\t8\tfiles.read\t{"n":0,"u":[],"a":[]}',
    );
    await expect(result).rejects.toThrow(/too many pending calls/);
    expect(child.signals).toContain('SIGKILL');
  });

  it('bounds the bytes of waiting calls', async () => {
    const { child, result } = setup({
      limits: { maxActiveCalls: 1, maxQueuedBytes: 80 },
      invoke: () => new Promise<string>(() => undefined),
    });
    child.send('C\t1\tfiles.read\t{"n":0,"u":[],"a":[]}');
    await tick();
    child.send(`C\t2\tfiles.read\t{"n":1,"u":[],"a":["${'a'.repeat(30)}"]}`);
    await tick();
    expect(child.signals).not.toContain('SIGKILL');
    child.send(`C\t3\tfiles.read\t{"n":1,"u":[],"a":["${'a'.repeat(30)}"]}`);
    await expect(result).rejects.toThrow(/too many pending calls/);
  });

  it('reports a call that throws as a failure envelope', async () => {
    const { child, result } = setup({
      invoke: async () => {
        throw new Error('host broke');
      },
    });
    child.send('C\t1\tfiles.read\t{"n":0,"u":[],"a":[]}');
    await until(() => child.frames().some((f) => f.startsWith('R\t1\t')));
    expect(
      JSON.parse(
        (child.frames().find((f) => f.startsWith('R\t1\t')) ?? '').slice(4),
      ),
    ).toEqual({ ok: false, error: 'host broke' });
    child.send('D\t{"k":"u"}');
    await result;
  });

  it('keeps at most the allowed number of console lines', async () => {
    const { child, logs, result } = setup();
    const lines = Array.from(
      { length: 2100 },
      (_, i) => `L\tinfo\t"line ${i}"`,
    );
    child.send(...lines);
    child.send('D\t{"k":"u"}');
    await result;
    expect(logs).toHaveLength(2000);
    expect(logs[0]).toEqual(['info', 'line 0']);
  });

  it('ignores everything after the result', async () => {
    const { child, invoke, result } = setup();
    child.send(
      'D\t{"k":"s","v":"first"}',
      'C\t1\tfiles.read\t{"n":0,"u":[],"a":[]}',
      'Z\tjunk',
    );
    await expect(result).resolves.toEqual({ k: 's', v: 'first' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('tries the kill again when the kill call returns false', async () => {
    const { child, result } = setup();
    const kill = child.kill.bind(child);
    let failed = false;
    child.kill = (signal?: NodeJS.Signals): boolean => {
      if (!failed) {
        failed = true;
        child.signals.push(signal ?? 'SIGTERM');
        return false;
      }
      return kill(signal);
    };
    child.send('D\t{"k":"u"}');
    await result;
    await until(
      () => child.signals.filter((s) => s === 'SIGKILL').length === 2,
      'second kill',
    );
  });

  it('does not try the kill again after the process ended', async () => {
    const { child, result } = setup();
    child.kill = (signal?: NodeJS.Signals): boolean => {
      child.signals.push(signal ?? 'SIGTERM');
      child.end(null, 'SIGKILL');
      return false;
    };
    child.send('D\t{"k":"u"}');
    await result;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(child.signals.filter((s) => s === 'SIGKILL')).toHaveLength(1);
  });

  it('tries the kill again when the first kill call fails', async () => {
    const { child, result } = setup();
    const kill = child.kill.bind(child);
    let failed = false;
    child.kill = (signal?: NodeJS.Signals): boolean => {
      if (!failed) {
        failed = true;
        child.signals.push(signal ?? 'SIGTERM');
        throw new Error('signal failed');
      }
      return kill(signal);
    };
    child.send('D\t{"k":"u"}');
    await result;
    await until(
      () => child.signals.filter((s) => s === 'SIGKILL').length === 2,
      'second kill',
    );
  });

  it('kills the process and rejects at the timeout', async () => {
    const { child, result } = setup({ timeoutMs: 30 });
    await expect(result).rejects.toThrow('timeout!');
    expect(child.signals).toContain('SIGKILL');
  });

  it('rejects at once when the caller had already stopped waiting', async () => {
    const controller = new AbortController();
    controller.abort();
    const { child, result } = setup({ signal: controller.signal });
    await expect(result).rejects.toThrow('cancelled!');
    expect(child.signals).toContain('SIGKILL');
  });

  it('kills the process and rejects when the caller stops waiting', async () => {
    const controller = new AbortController();
    const { child, result } = setup({ signal: controller.signal });
    controller.abort();
    await expect(result).rejects.toThrow('cancelled!');
    expect(child.signals).toContain('SIGKILL');
  });

  it('rejects when the process ends before it reports a result', async () => {
    const { child, result } = setup();
    child.stderr.write('bad option: --permission');
    await tick();
    child.end(9, null);
    await expect(result).rejects.toThrow(/stopped unexpectedly \(code 9\)/);
  });

  it('still takes the outcome that arrives after the exit event', async () => {
    const { child, result } = setup();
    await tick();
    child.emit('exit', 0, null);
    child.send('D\t' + JSON.stringify({ k: 's', v: 'late' }));
    await tick();
    child.emit('close', 0, null);
    await expect(result).resolves.toEqual({ k: 's', v: 'late' });
  });

  it('passes what the process wrote to stderr to the diagnostic callback only', async () => {
    const onDiagnostic = jest.fn();
    const { child, result } = setup({ onDiagnostic });
    child.stderr.write('some start problem');
    await tick();
    child.end(1, null);
    const error = await result.catch((e: Error) => e);
    expect(onDiagnostic).toHaveBeenCalledWith('some start problem');
    expect((error as Error).message).not.toContain('some start problem');
  });

  it('still rejects when the diagnostic callback throws', async () => {
    const onDiagnostic = jest.fn(() => {
      throw new Error('logger failed');
    });
    const { child, result } = setup({ onDiagnostic });
    child.stderr.write('some start problem');
    await tick();
    child.end(1, null);
    const error = await result.catch((e: Error) => e);
    expect((error as Error).message).toContain('stopped unexpectedly');
  });

  it('fails closed when the process cannot start', async () => {
    const run = runInSandbox(
      {
        source: 'return 1',
        shapeJson: '{}',
        scope: new Set(),
        timeoutMs: 1000,
        timeoutMessage: 't',
        cancelledMessage: 'c',
        invoke: jest.fn(),
        onLog: jest.fn(),
      },
      () => {
        throw new SandboxUnavailableError('no process here');
      },
    );
    await expect(run).rejects.toThrow(
      'execute_code is unavailable: no process here',
    );
  });

  it('fails closed on a spawn error event', async () => {
    const { child, result } = setup();
    child.emit('error', new Error('spawn EACCES'));
    await expect(result).rejects.toBeInstanceOf(SandboxUnavailableError);
  });
});

describe('execution process environment and flags', () => {
  it('has one variable on Linux and macOS', () => {
    const source = {
      PATH: '/bin',
      HOME: '/home/u',
      PTAH_TOKEN: 'secret',
      SystemRoot: 'C:\\Windows',
    };
    expect(buildSandboxEnv('linux', source)).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
    });
    expect(buildSandboxEnv('darwin', source)).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
    });
  });

  it('adds only SystemRoot on Windows', () => {
    const source = {
      Path: 'C:\\x',
      USERPROFILE: 'C:\\Users\\u',
      PTAH_TOKEN: 'secret',
      SystemRoot: 'C:\\Windows',
    };
    expect(buildSandboxEnv('win32', source)).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      SystemRoot: 'C:\\Windows',
    });
    expect(buildSandboxEnv('win32', { SYSTEMROOT: 'D:\\W' })).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      SystemRoot: 'D:\\W',
    });
    expect(buildSandboxEnv('win32', {})).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
  });

  it('turns the permission model on and grants nothing but a worker thread', () => {
    const flags = buildSandboxFlags();
    expect(flags).toContain('--permission');
    expect(flags).toContain('--allow-worker');
    expect(flags.filter((flag) => flag.startsWith('--allow-'))).toEqual([
      '--allow-worker',
    ]);
  });

  it.each([
    ['24.21.0', true],
    ['23.5.0', true],
    ['23.4.9', false],
    ['22.12.0', false],
    ['20.19.0', false],
    ['26.15.0', true],
  ])('Node %s supports the permission flag: %s', (version, expected) => {
    expect(nodeSupportsPermissionFlag(version)).toBe(expected);
  });

  // The limit of a Windows command line is 32767 characters. Measured with the
  // quoting rules of Windows: the source is about 27900 characters and the flags
  // 92, so the line stays below 32767 even with a 260-character program path.
  // The cap below leaves a small margin: recalculate before you raise it.
  it('keeps the process source small enough for a Windows command line', () => {
    expect(buildSandboxMainSource().length).toBeLessThan(28_000);
  });
});

describe('a process that cannot start', () => {
  it('is not kept in the live set', async () => {
    const real = process.execPath;
    Object.defineProperty(process, 'execPath', {
      value: '/nonexistent/ptah-test-binary',
      configurable: true,
    });
    try {
      const { launchSandboxProcess } = await import('./sandbox-process');
      const child = launchSandboxProcess();
      await new Promise((resolve) => child.on('error', resolve));
      await until(() => liveSandboxProcessCount() === 0, 'live set');
    } finally {
      Object.defineProperty(process, 'execPath', {
        value: real,
        configurable: true,
      });
    }
  });
});

describe('run slots', () => {
  it('refuses a caller that had already stopped waiting', async () => {
    const controller = new AbortController();
    controller.abort();
    const attempt = acquireSandboxSlot(controller.signal, 'stopped waiting');
    attempt.then((release) => release()).catch(() => undefined);
    await expect(attempt).rejects.toThrow('stopped waiting');
    expect(sandboxSlotState().running).toBe(0);
  });

  const held: Array<() => void> = [];
  afterEach(() => {
    while (held.length > 0) held.pop()?.();
  });

  async function take(): Promise<() => void> {
    const release = await acquireSandboxSlot(undefined, 'cancelled');
    held.push(release);
    return release;
  }

  it('lets the allowed number of runs start at once', async () => {
    for (let i = 0; i < MAX_PARALLEL_RUNS; i++) await take();
    expect(sandboxSlotState()).toMatchObject({ running: MAX_PARALLEL_RUNS });
  });

  it('serves waiting runs in arrival order', async () => {
    const releases: Array<() => void> = [];
    for (let i = 0; i < MAX_PARALLEL_RUNS; i++) releases.push(await take());
    const order: number[] = [];
    const later = [1, 2, 3].map((n) =>
      acquireSandboxSlot(undefined, 'cancelled').then((release) => {
        order.push(n);
        held.push(release);
        return release;
      }),
    );
    await tick();
    expect(order).toEqual([]);
    expect(sandboxSlotState().waiting).toBe(3);
    releases[0]();
    await until(() => order.length === 1);
    releases[1]();
    await until(() => order.length === 2);
    releases[2]();
    await until(() => order.length === 3);
    expect(order).toEqual([1, 2, 3]);
    await Promise.all(later);
  });

  it('counts a release once', async () => {
    const release = await take();
    release();
    release();
    expect(sandboxSlotState().running).toBe(0);
    held.length = 0;
  });

  it('removes a waiting run that is cancelled', async () => {
    for (let i = 0; i < MAX_PARALLEL_RUNS; i++) await take();
    const controller = new AbortController();
    const waiting = acquireSandboxSlot(controller.signal, 'stopped waiting');
    await tick();
    expect(sandboxSlotState().waiting).toBe(1);
    controller.abort();
    await expect(waiting).rejects.toThrow('stopped waiting');
    expect(sandboxSlotState().waiting).toBe(0);
  });

  it('does not make a run that starts inside a call of another run wait (no deadlock)', async () => {
    for (let i = 0; i < MAX_PARALLEL_RUNS; i++) await take();
    // All slots are held; a nested run must still start at once.
    const nested = await runAsSandboxCall(() =>
      acquireSandboxSlot(undefined, 'cancelled'),
    );
    expect(sandboxSlotState().nested).toBe(1);
    nested();
    expect(sandboxSlotState().nested).toBe(0);
  });

  it('refuses nested runs over the nested limit', async () => {
    const nested: Array<() => void> = [];
    for (let i = 0; i < MAX_NESTED_RUNS; i++) {
      nested.push(
        await runAsSandboxCall(() => acquireSandboxSlot(undefined, 'c')),
      );
    }
    await expect(
      runAsSandboxCall(() => acquireSandboxSlot(undefined, 'c')),
    ).rejects.toThrow(/too many nested executions/);
    nested.forEach((release) => release());
  });

  describe('with fake timers', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('gives up waiting after the queue wait limit', async () => {
      for (let i = 0; i < MAX_PARALLEL_RUNS; i++) await take();
      const waiting = acquireSandboxSlot(undefined, 'cancelled');
      const outcome = waiting.catch((error: Error) => error);
      await jest.advanceTimersByTimeAsync(MAX_QUEUE_WAIT_MS + 1);
      expect(String(await outcome)).toMatch(/too many executions are running/);
      expect(sandboxSlotState().waiting).toBe(0);
    });
  });
});

describe('real execution process', () => {
  const realOptions = (
    source: string,
    overrides: Partial<SandboxRunOptions> = {},
  ): SandboxRunOptions => ({
    source,
    shapeJson: '{}',
    scope: new Set(),
    timeoutMs: 20_000,
    timeoutMessage: 'timeout!',
    cancelledMessage: 'cancelled!',
    invoke: async () => '{"ok":true,"value":null}',
    onLog: () => undefined,
    ...overrides,
  });

  it('runs code and reports its result', async () => {
    await expect(runInSandbox(realOptions('return 1 + 2'))).resolves.toEqual({
      k: 'j',
      v: '3',
    });
  });

  it('ends a loop that never returns at the timeout and leaves no process', async () => {
    const started = Date.now();
    await expect(
      runInSandbox(realOptions('while (true) {}', { timeoutMs: 400 })),
    ).rejects.toThrow('timeout!');
    expect(Date.now() - started).toBeLessThan(5000);
    await until(() => liveSandboxProcessCount() === 0, 'process exit');
  });

  it('ends memory growth with an error instead of taking the host down', async () => {
    const outcome = await runInSandbox(
      realOptions('var a = []; for (;;) a.push(new Array(1e6).fill(1));', {
        timeoutMs: 20_000,
      }),
    );
    expect(outcome).toMatchObject({ k: 'e' });
    expect((outcome as { m: string }).m).toMatch(/out of memory/);
    await until(() => liveSandboxProcessCount() === 0, 'process exit');
  });

  it('ends growth of memory outside the heap with an error', async () => {
    const started = Date.now();
    const outcome = await runInSandbox(
      realOptions(
        `var keep = []; for (;;) { var b = new Uint8Array(32 * 1024 * 1024); b.fill(1); keep.push(b); }`,
        { timeoutMs: 20_000 },
      ),
    );
    expect(outcome).toMatchObject({ k: 'e' });
    expect((outcome as { m: string }).m).toMatch(/out of memory/);
    expect(Date.now() - started).toBeLessThan(10_000);
    await until(() => liveSandboxProcessCount() === 0, 'process exit');
  });

  it('reads a large result in a short time and leaves no process', async () => {
    const started = Date.now();
    const outcome = await runInSandbox(
      realOptions(`return 'x'.repeat(48 * 1024 * 1024);`, {
        timeoutMs: 30_000,
      }),
    );
    expect(outcome).toMatchObject({ k: 's' });
    expect((outcome as { v: string }).v.length).toBe(48 * 1024 * 1024);
    expect(Date.now() - started).toBeLessThan(10_000);
    await until(() => liveSandboxProcessCount() === 0, 'process exit');
  });

  it('ends a process whose output nobody reads when its memory grows', async () => {
    const { launchSandboxProcess } = await import('./sandbox-process');
    const child = launchSandboxProcess();
    const exited = new Promise<string>((resolve) =>
      child.on('exit', () => resolve('ended')),
    );
    (child.stdout as unknown as Readable).pause();
    child.stdin?.write(
      `X\t${JSON.stringify({
        src: `var keep = [];
         function grow() { var b = new Uint8Array(64 * 1024 * 1024); b.fill(1); keep.push(b); setTimeout(grow, 0); }
         setTimeout(grow, 0);
         return 'x'.repeat(24 * 1024 * 1024);`,
        shape: '{}',
        timeoutMs: 600000,
      })}\n`,
    );
    let timer: NodeJS.Timeout | undefined;
    const state = await Promise.race([
      exited,
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve('still running'), 4000);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (state === 'still running') child.kill('SIGKILL');
    expect(state).toBe('ended');
  });

  it('keeps a result for a host that reads it late', async () => {
    const { launchSandboxProcess } = await import('./sandbox-process');
    const child = launchSandboxProcess();
    let out = '';
    (child.stdout as unknown as Readable).pause();
    child.stdin?.write(
      `X\t${JSON.stringify({
        src: `return 'x'.repeat(3 * 1024 * 1024);`,
        shape: '{}',
        timeoutMs: 30_000,
      })}\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const closed = new Promise((resolve) => child.on('close', resolve));
    child.stdout?.on(
      'data',
      (chunk: Buffer | string) => (out += chunk.toString()),
    );
    (child.stdout as unknown as Readable).resume();
    let lateTimer: NodeJS.Timeout | undefined;
    await Promise.race([
      closed,
      new Promise((resolve) => {
        lateTimer = setTimeout(resolve, 10_000);
      }),
    ]);
    if (lateTimer) clearTimeout(lateTimer);
    child.kill('SIGKILL');
    expect(out.startsWith('D\t{"k":"s"')).toBe(true);
    expect(out.length).toBeGreaterThan(3 * 1024 * 1024);
  });

  it('keeps a result that is queued when the memory passes the soft cap', async () => {
    const { launchSandboxProcess } = await import('./sandbox-process');
    const child = launchSandboxProcess();
    let out = '';
    (child.stdout as unknown as Readable).pause();
    child.stdin?.write(
      `X\t${JSON.stringify({
        src: `setTimeout(function () { var big = new Uint8Array(720 * 1024 * 1024); big.fill(1); }, 300);
         return 'x'.repeat(3 * 1024 * 1024);`,
        shape: '{}',
        timeoutMs: 30_000,
      })}\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 1800));
    const closed = new Promise((resolve) => child.on('close', resolve));
    child.stdout?.on(
      'data',
      (chunk: Buffer | string) => (out += chunk.toString()),
    );
    (child.stdout as unknown as Readable).resume();
    let lateTimer: NodeJS.Timeout | undefined;
    await Promise.race([
      closed,
      new Promise((resolve) => {
        lateTimer = setTimeout(resolve, 8000);
      }),
    ]);
    if (lateTimer) clearTimeout(lateTimer);
    child.kill('SIGKILL');
    expect(out.startsWith('D\t{"k":"s"')).toBe(true);
    expect(out.length).toBeGreaterThan(3 * 1024 * 1024);
  }, 20_000);

  it('ends a process that waits on a pipe nobody reads when its memory grows', async () => {
    const { spawn } = await import('node:child_process');
    const { buildSandboxEnv, buildSandboxFlags } =
      await import('./sandbox-process');
    // The output pipe blocks the writing thread, as on some systems.
    const child = spawn(
      process.execPath,
      [
        ...buildSandboxFlags(),
        '-e',
        'process.stdout._handle.setBlocking(true);' + buildSandboxMainSource(),
      ],
      { stdio: ['pipe', 'pipe', 'pipe'], env: buildSandboxEnv() },
    );
    (child.stdout as unknown as Readable).pause();
    const exited = new Promise<string>((resolve) =>
      child.on('exit', () => resolve('ended')),
    );
    child.stdin?.write(
      `X\t${JSON.stringify({
        src: `var keep = [];
         for (var i = 0; i < 2000; i++) console.log('z'.repeat(8000));
         function grow() { var b = new Uint8Array(64 * 1024 * 1024); b.fill(1); keep.push(b); setTimeout(grow, 0); }
         setTimeout(grow, 300);
         return 1;`,
        shape: '{}',
        timeoutMs: 600000,
      })}\n`,
    );
    let timer: NodeJS.Timeout | undefined;
    const state = await Promise.race([
      exited,
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve('still running'), 4000);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (state === 'still running') child.kill('SIGKILL');
    expect(state).toBe('ended');
  });

  it('ends itself when its input closes, even while the code loops', async () => {
    const { launchSandboxProcess } = await import('./sandbox-process');
    const child = launchSandboxProcess();
    const exited = new Promise<string>((resolve) =>
      child.on('exit', () => resolve('ended')),
    );
    child.stdin?.write(
      `X\t${JSON.stringify({ src: 'while (true) {}', shape: '{}', timeoutMs: 600000 })}\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    child.stdin?.end();
    let inputTimer: NodeJS.Timeout | undefined;
    const code = await Promise.race([
      exited,
      new Promise<string>((resolve) => {
        inputTimer = setTimeout(() => resolve('still running'), 5000);
      }),
    ]);
    if (inputTimer) clearTimeout(inputTimer);
    if (code === 'still running') child.kill('SIGKILL');
    expect(code).toBe('ended');
  });

  it('refuses to run code when the process limits are not in force', async () => {
    // Same source, started without the permission flag: the process must notice.
    const { spawn } = await import('node:child_process');
    const child = spawn(
      process.execPath,
      ['--no-warnings', '-e', buildSandboxMainSource()],
      { stdio: ['pipe', 'pipe', 'pipe'], env: { ELECTRON_RUN_AS_NODE: '1' } },
    );
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stdin.write(
      `X\t${JSON.stringify({ src: 'return 7', shape: '{}', timeoutMs: 20000 })}\n`,
    );
    await new Promise((resolve) => child.once('close', resolve));
    expect(out).toContain('"k":"e"');
    expect(out).toContain('not in force');
    expect(out).not.toContain('"v":"7"');
  });
});

describe('runInSandbox: failed start report', () => {
  function watch(overrides: Partial<SandboxRunOptions> = {}) {
    const onStartupFailure = jest.fn();
    const run = setup({ onStartupFailure, ...overrides });
    return { ...run, onStartupFailure };
  }

  it.each([
    ['a kill signal', null, 'SIGKILL'],
    ['an exit code 1', 1, null],
  ])(
    'does not report when the process ends with %s before the last data',
    async (_name, code, signal) => {
      const { child, result, onStartupFailure } = watch();
      // The order that a fast run can have: exit, then data, then close.
      child.emit('exit', code, signal);
      child.send('D\t{"k":"u"}');
      await expect(result).resolves.toEqual({ k: 'u' });
      child.emit('close', code, signal);
      await tick();
      expect(onStartupFailure).not.toHaveBeenCalled();
    },
  );

  /** Resolves when the host has stopped the process and `close` came. */
  const closed = (child: FakeProcess): Promise<void> =>
    new Promise((resolve) => child.once('close', () => resolve()));

  it('does not report when the host stops the run after a valid frame', async () => {
    const controller = new AbortController();
    const run = watch({ signal: controller.signal });
    const done = closed(run.child);
    run.child.send('L\tlog\t"hello"');
    await tick();
    controller.abort();
    await expect(run.result).rejects.toThrow('cancelled!');
    await done;
    await tick();
    expect(run.onStartupFailure).not.toHaveBeenCalled();
  });

  it('does not report when an abort stops the run before the first frame', async () => {
    const controller = new AbortController();
    const run = watch({ signal: controller.signal });
    const done = closed(run.child);
    controller.abort();
    await expect(run.result).rejects.toThrow('cancelled!');
    await done;
    await tick();
    expect(run.onStartupFailure).not.toHaveBeenCalled();
  });

  it('does not report when the time limit stops the run before the first frame', async () => {
    const run = watch({ timeoutMs: 20 });
    const done = closed(run.child);
    await expect(run.result).rejects.toThrow('timeout!');
    await done;
    await tick();
    expect(run.onStartupFailure).not.toHaveBeenCalled();
  });

  it('reports once when the launch throws', async () => {
    const onStartupFailure = jest.fn();
    await expect(
      runInSandbox(
        {
          source: 'return 1',
          shapeJson: '{}',
          scope: new Set(),
          timeoutMs: 1000,
          timeoutMessage: 't',
          cancelledMessage: 'c',
          invoke: async () => '',
          onLog: () => undefined,
          onStartupFailure,
        },
        () => {
          throw new Error('spawn failed');
        },
      ),
    ).rejects.toThrow('unavailable');
    expect(onStartupFailure).toHaveBeenCalledTimes(1);
  });

  it('reports an error event before the first frame', async () => {
    const { child, result, onStartupFailure } = watch();
    child.emit('error', new Error('ENOENT'));
    await expect(result).rejects.toThrow('could not start');
    expect(onStartupFailure).toHaveBeenCalledTimes(1);
  });

  it('does not report an error event after a valid frame', async () => {
    const { child, result, onStartupFailure } = watch();
    child.send('L\tlog\t"hello"');
    await tick();
    child.emit('error', new Error('late'));
    await expect(result).rejects.toThrow('could not start');
    expect(onStartupFailure).not.toHaveBeenCalled();
  });

  it.each([
    ['an exit with an error', 1, null],
    ['a kill signal', null, 'SIGKILL'],
    ['an exit code 0', 0, null],
  ])('reports an end without any frame (%s)', async (_name, code, signal) => {
    const { child, result, onStartupFailure } = watch();
    child.end(code, signal);
    await expect(result).rejects.toThrow('stopped unexpectedly');
    expect(onStartupFailure).toHaveBeenCalledTimes(1);
  });

  it('reports output that is not a frame, also when the process then exits', async () => {
    const { child, result, onStartupFailure } = watch();
    child.send('usage: node [options]');
    await expect(result).rejects.toThrow();
    child.end(1, null);
    await tick();
    expect(onStartupFailure).toHaveBeenCalledTimes(1);
  });

  it('does not report an end after a valid frame', async () => {
    const { child, result, onStartupFailure } = watch();
    child.send('L\tlog\t"hello"');
    await tick();
    child.end(null, 'SIGKILL');
    await expect(result).rejects.toThrow('stopped unexpectedly');
    expect(onStartupFailure).not.toHaveBeenCalled();
  });

  it('ignores a callback that throws', async () => {
    const { child, result } = watch({
      onStartupFailure: () => {
        throw new Error('callback failed');
      },
    });
    child.end(1, null);
    await expect(result).rejects.toThrow('stopped unexpectedly');
  });
});
