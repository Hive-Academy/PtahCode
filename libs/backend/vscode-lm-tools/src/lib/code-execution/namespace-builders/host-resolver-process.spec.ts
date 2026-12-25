import { spawn, type ChildProcess } from 'node:child_process';
import {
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
        Array.from({ length: 60 }, (_, index) => cached(`h${index}.example`, ALL)),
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
