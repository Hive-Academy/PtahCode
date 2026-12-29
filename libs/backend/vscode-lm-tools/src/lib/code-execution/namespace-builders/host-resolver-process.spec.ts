import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import {
  buildResolverHelperEnv,
  buildResolverHelperSpawnOptions,
  createResolverProcessLookup,
  limitConcurrency,
  RESOLVER_HELPER_SOURCE,
} from './host-resolver-process';
import { createCachedLookup, type HostLookup } from './private-network';

const ALL = { all: true } as const;

/**
 * A helper with the real message protocol and a fake resolver: names that
 * start with "dead" never answer, "missing.example" does not exist,
 * "crash.example" stops the helper, and other names answer after 75 ms with
 * an address that counts the questions.
 */
const FAKE_HELPER_SOURCE = `
let asked = 0;
process.on('disconnect', () => process.exit(0));
process.on('message', ({ id, host }) => {
  asked++;
  if (host.startsWith('dead')) return;
  if (host === 'crash.example') process.exit(3);
  if (host === 'missing.example') {
    process.send({ id, code: 'ENOTFOUND' });
    return;
  }
  const n = asked;
  setTimeout(() => process.send({ id, addresses: ['10.0.0.' + n] }), 75);
});
`;

/** A helper process whose answers and exit the spec controls. */
class FakeHelper extends EventEmitter {
  connected = true;
  killed = false;
  readonly channel = null;
  readonly sent: Array<{ id: number; host: string }> = [];

  constructor(private readonly mode: 'answer' | 'crash' | 'hold') {
    super();
  }

  send(
    message: { id: number; host: string },
    done?: (error: Error | null) => void,
  ): boolean {
    this.sent.push(message);
    if (this.killed) {
      return true; // a stopping helper answers nothing
    }
    done?.(null);
    if (this.mode === 'answer') {
      setImmediate(() => this.answer(this.sent.length - 1));
    } else if (this.mode === 'crash') {
      setImmediate(() => this.exit());
    }
    return true;
  }

  answer(index: number): void {
    this.emit('message', {
      id: this.sent[index].id,
      addresses: ['93.184.216.34'],
    });
  }

  kill(): boolean {
    this.killed = true; // the exit event comes later, from exit()
    return true;
  }

  refs = 0;

  ref(): void {
    this.refs++;
  }

  unref(): void {
    this.refs = 0;
  }

  disconnect(): void {
    this.connected = false;
    this.emit('disconnect');
  }

  exit(): void {
    this.connected = false;
    this.emit('exit', 1, null);
  }
}

function fakeSpawner(...modes: Array<'answer' | 'crash' | 'hold'>): {
  spawnHelper: jest.Mock<ChildProcess, []>;
  helpers: FakeHelper[];
} {
  const helpers: FakeHelper[] = [];
  const spawnHelper = jest.fn((): ChildProcess => {
    const helper = new FakeHelper(modes[helpers.length] ?? 'answer');
    helpers.push(helper);
    return helper as unknown as ChildProcess;
  });
  return { spawnHelper, helpers };
}

describe('buildResolverHelperEnv', () => {
  const source = {
    PTAH_TOKEN: 'secret',
    GITHUB_TOKEN: 'secret',
    NODE_OPTIONS: '--require /tmp/x.js',
    PATH: '/usr/bin',
    HOME: '/home/user',
    RES_OPTIONS: 'ndots:2',
    LOCALDOMAIN: 'corp.example',
    HOSTALIASES: '/etc/host.aliases',
    SystemRoot: 'C:\\Windows',
  };

  it('passes only Node mode, the pool size and the resolver variables on Linux', () => {
    expect(buildResolverHelperEnv('linux', source)).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      UV_THREADPOOL_SIZE: '128',
      RES_OPTIONS: 'ndots:2',
      LOCALDOMAIN: 'corp.example',
      HOSTALIASES: '/etc/host.aliases',
    });
  });

  it('adds SystemRoot on Windows and skips empty resolver variables', () => {
    expect(
      buildResolverHelperEnv('win32', {
        ...source,
        RES_OPTIONS: '',
        LOCALDOMAIN: undefined,
        HOSTALIASES: undefined,
      }),
    ).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      UV_THREADPOOL_SIZE: '128',
      SystemRoot: 'C:\\Windows',
    });
  });
});

describe('buildResolverHelperSpawnOptions', () => {
  it('starts in the temporary folder, without a shell, hidden, with IPC', () => {
    expect(buildResolverHelperSpawnOptions()).toEqual({
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: buildResolverHelperEnv(),
      cwd: tmpdir(),
      shell: false,
      windowsHide: true,
    });
  });
});

describe('createResolverProcessLookup', () => {
  const children: ChildProcess[] = [];
  const spawnWith = (source: string) => (): ChildProcess => {
    const child = spawn(process.execPath, ['-e', source], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    children.push(child);
    return child;
  };

  afterEach(() => {
    for (const child of children.splice(0)) {
      child.kill();
    }
  });

  it('resolves localhost with the real helper, from the system hosts file', async () => {
    const lookup = createResolverProcessLookup({
      spawnHelper: spawnWith(RESOLVER_HELPER_SOURCE),
    });
    const addresses = await lookup('localhost', ALL);
    expect(addresses.map(({ address }) => address)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^(127\.0\.0\.1|::1)$/)]),
    );
  });

  it.each([2, 4])(
    'resolves 60 healthy names while %i names hang, through the cache',
    async (hanging) => {
      const cached = createCachedLookup({
        lookup: createResolverProcessLookup({
          spawnHelper: spawnWith(FAKE_HELPER_SOURCE),
        }),
      });
      for (let index = 0; index < hanging; index++) {
        cached(`dead${index}.example`, ALL).catch(() => undefined);
      }
      const started = Date.now();
      const results = await Promise.allSettled(
        Array.from({ length: 60 }, (_, index) =>
          cached(`h${index}.example`, ALL),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(60);
      expect(Date.now() - started).toBeLessThan(3_000);
    },
  );

  it('asks once for a name that is still open', async () => {
    const lookup = createResolverProcessLookup({
      spawnHelper: spawnWith(FAKE_HELPER_SOURCE),
    });
    const [first, second] = await Promise.all([
      lookup('one.example', ALL),
      lookup('one.example', ALL),
    ]);
    expect(first).toBe(second);
    expect(first).toEqual([{ address: '10.0.0.1' }]);
    await expect(lookup('one.example', ALL)).resolves.toEqual([
      { address: '10.0.0.2' },
    ]);
  });

  it('passes the error code of a failed lookup', async () => {
    const lookup = createResolverProcessLookup({
      spawnHelper: spawnWith(FAKE_HELPER_SOURCE),
    });
    await expect(lookup('missing.example', ALL)).rejects.toMatchObject({
      code: 'ENOTFOUND',
    });
  });

  it('fails open questions when the helper stops, and starts a new helper', async () => {
    const lookup = createResolverProcessLookup({
      spawnHelper: spawnWith(FAKE_HELPER_SOURCE),
    });
    await lookup('warm.example', ALL);
    const hung = lookup('dead.example', ALL);
    await expect(lookup('crash.example', ALL)).rejects.toThrow(/stopped/);
    await expect(hung).rejects.toThrow(/stopped/);
    await expect(lookup('again.example', ALL)).resolves.toHaveLength(1);
    expect(children).toHaveLength(2);
  });

  it('uses the fallback when the helper cannot start', async () => {
    const fallback = jest.fn<ReturnType<HostLookup>, Parameters<HostLookup>>(
      async () => [{ address: '93.184.216.34' }],
    );
    const spawnHelper = jest.fn((): ChildProcess => {
      throw new Error('no executable');
    });
    const lookup = createResolverProcessLookup({ spawnHelper, fallback });
    for (let index = 0; index < 5; index++) {
      await expect(lookup(`f${index}.example`, ALL)).resolves.toHaveLength(1);
    }
    expect(fallback).toHaveBeenCalledTimes(5);
    expect(spawnHelper).toHaveBeenCalledTimes(3);
  });

  it('uses the fallback when the spawn gives a child without a channel', async () => {
    // Node does this for EMFILE and ENFILE: no send method, a late error.
    const spawnHelper = jest.fn((): ChildProcess => {
      const child = new EventEmitter();
      setImmediate(() => child.emit('error', new Error('spawn EMFILE')));
      return child as ChildProcess;
    });
    const fallback = jest.fn(async () => [{ address: '93.184.216.34' }]);
    const lookup = createResolverProcessLookup({ spawnHelper, fallback });

    for (const host of ['a.example', 'b.example', 'c.example', 'd.example']) {
      await expect(lookup(host, { all: true })).resolves.toEqual([
        { address: '93.184.216.34' },
      ]);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(spawnHelper).toHaveBeenCalledTimes(3);
  });

  it('starts the default helper with the minimal environment', async () => {
    const lookup = createResolverProcessLookup({ idleStopMs: 20 });
    const addresses = await lookup('localhost', ALL);
    expect(addresses.length).toBeGreaterThan(0);
  });

  it('sends a lookup after an idle stop to a new helper, and the late exit fails nothing', async () => {
    const { spawnHelper, helpers } = fakeSpawner('answer', 'hold');
    const lookup = createResolverProcessLookup({ spawnHelper, idleStopMs: 10 });
    await lookup('a.example', ALL);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(helpers[0].killed).toBe(true);
    expect(helpers[0].connected).toBe(true); // no exit event yet
    const next = lookup('b.example', ALL);
    expect(spawnHelper).toHaveBeenCalledTimes(2);
    helpers[0].exit();
    await new Promise((resolve) => setImmediate(resolve));
    helpers[1].answer(0);
    await expect(next).resolves.toEqual([{ address: '93.184.216.34' }]);
  });

  it('counts failed starts again after an answer', async () => {
    const fallback = jest.fn<ReturnType<HostLookup>, Parameters<HostLookup>>(
      async () => [{ address: '93.184.216.34' }],
    );
    const { spawnHelper, helpers } = fakeSpawner(
      'crash',
      'crash',
      'answer',
      'crash',
      'crash',
      'answer',
    );
    const lookup = createResolverProcessLookup({ spawnHelper, fallback });
    // A helper that never answered hands its question to the fallback.
    await expect(lookup('c1.example', ALL)).resolves.toHaveLength(1);
    await expect(lookup('c2.example', ALL)).resolves.toHaveLength(1);
    await expect(lookup('ok1.example', ALL)).resolves.toHaveLength(1);
    helpers[2].exit();
    await expect(lookup('c3.example', ALL)).resolves.toHaveLength(1);
    await expect(lookup('c4.example', ALL)).resolves.toHaveLength(1);
    await expect(lookup('ok2.example', ALL)).resolves.toHaveLength(1);
    expect(spawnHelper).toHaveBeenCalledTimes(6);
    expect(fallback).toHaveBeenCalledTimes(4);
  });

  it('answers after a host that the system resolver refuses, with the same helper', async () => {
    const lookup = createResolverProcessLookup({
      spawnHelper: spawnWith(RESOLVER_HELPER_SOURCE),
    });
    await expect(lookup('bad\u0000host', ALL)).rejects.toThrow();
    await expect(lookup('localhost', ALL)).resolves.not.toHaveLength(0);
    expect(children).toHaveLength(1);
  });

  it('tries the helper again after the pause that follows failed starts', async () => {
    let time = 0;
    const fallback = jest.fn<ReturnType<HostLookup>, Parameters<HostLookup>>(
      async () => [{ address: '93.184.216.34' }],
    );
    let fail = true;
    const { spawnHelper: answering } = fakeSpawner('answer');
    const spawnHelper = jest.fn((): ChildProcess => {
      if (fail) {
        throw new Error('busy');
      }
      return answering();
    });
    const lookup = createResolverProcessLookup({
      spawnHelper,
      fallback,
      retryAfterMs: 60_000,
      now: () => time,
    });
    for (let index = 0; index < 4; index++) {
      await lookup(`p${index}.example`, ALL);
    }
    expect(spawnHelper).toHaveBeenCalledTimes(3);
    fail = false;
    time += 59_999;
    await lookup('p4.example', ALL);
    expect(spawnHelper).toHaveBeenCalledTimes(3);
    time += 1;
    await lookup('p5.example', ALL);
    expect(spawnHelper).toHaveBeenCalledTimes(4);
    expect(fallback).toHaveBeenCalledTimes(5);
  });

  it('fails open questions and starts a new helper when the channel closes before the exit', async () => {
    const { spawnHelper, helpers } = fakeSpawner('hold', 'answer');
    const lookup = createResolverProcessLookup({ spawnHelper });
    const warm = lookup('w.example', ALL);
    helpers[0].answer(0);
    await warm;
    const open = lookup('x.example', ALL);
    helpers[0].disconnect();
    await expect(open).rejects.toThrow(/stopped/);
    expect(helpers[0].killed).toBe(true);
    await expect(lookup('y.example', ALL)).resolves.toHaveLength(1);
    expect(spawnHelper).toHaveBeenCalledTimes(2);
  });

  it('sends the questions of a helper that reports a start error to the fallback', async () => {
    const fallback = jest.fn<ReturnType<HostLookup>, Parameters<HostLookup>>(
      async () => [{ address: '93.184.216.34' }],
    );
    const { spawnHelper, helpers } = fakeSpawner('hold');
    const lookup = createResolverProcessLookup({ spawnHelper, fallback });
    const open = lookup('e.example', ALL);
    helpers[0].emit('error', new Error('spawn ENOENT'));
    await expect(open).resolves.toEqual([{ address: '93.184.216.34' }]);
    expect(fallback).toHaveBeenCalledWith('e.example', ALL);
  });

  it('holds the event loop only while a question is open', async () => {
    const { spawnHelper, helpers } = fakeSpawner('hold');
    const lookup = createResolverProcessLookup({ spawnHelper });
    const open = lookup('z.example', ALL);
    expect(helpers[0].refs).toBe(1);
    helpers[0].answer(0);
    await open;
    expect(helpers[0].refs).toBe(0);
  });

  it('shares one fallback lookup per open name', async () => {
    let release: (() => void) | undefined;
    const fallback = jest.fn<ReturnType<HostLookup>, Parameters<HostLookup>>(
      () =>
        new Promise((resolve) => {
          release = () => resolve([{ address: '93.184.216.34' }]);
        }),
    );
    const lookup = createResolverProcessLookup({
      spawnHelper: () => {
        throw new Error('no executable');
      },
      fallback,
    });
    const both = Promise.all([
      lookup('s.example', ALL),
      lookup('s.example', ALL),
    ]);
    release?.();
    await both;
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('stops the helper after the idle time', async () => {
    const lookup = createResolverProcessLookup({
      spawnHelper: spawnWith(FAKE_HELPER_SOURCE),
      idleStopMs: 20,
    });
    await lookup('idle.example', ALL);
    const [child] = children;
    await new Promise<void>((resolve) => child.once('exit', () => resolve()));
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  });
});

describe('limitConcurrency', () => {
  it('fails a queued lookup that waited longer than maxWaitMs, without a run', async () => {
    let time = 0;
    const pending: Array<() => void> = [];
    const lookup = jest.fn<ReturnType<HostLookup>, Parameters<HostLookup>>(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve([{ address: '93.184.216.34' }]));
        }),
    );
    const limited = limitConcurrency(lookup, 1, 4, 5_000, () => time);
    const first = limited('a.example', ALL);
    const late = limited('b.example', ALL);
    await new Promise((resolve) => setImmediate(resolve));
    time += 5_000;
    pending[0]();
    await first;
    await expect(late).rejects.toThrow(/timed out/);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('runs at most maxConcurrent lookups and fails above the queue limit', async () => {
    const pending: Array<() => void> = [];
    const lookup = jest.fn<ReturnType<HostLookup>, Parameters<HostLookup>>(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve([{ address: '93.184.216.34' }]));
        }),
    );
    const limited = limitConcurrency(lookup, 2, 1);
    const a = limited('a.example', ALL);
    const b = limited('b.example', ALL);
    const c = limited('c.example', ALL);
    await expect(limited('d.example', ALL)).rejects.toThrow(/Too many/);
    await new Promise((resolve) => setImmediate(resolve));
    expect(lookup).toHaveBeenCalledTimes(2);
    pending[0]();
    await a;
    await new Promise((resolve) => setImmediate(resolve));
    expect(lookup).toHaveBeenCalledTimes(3);
    pending[1]();
    pending[2]();
    await expect(Promise.all([b, c])).resolves.toHaveLength(2);
  });
});
