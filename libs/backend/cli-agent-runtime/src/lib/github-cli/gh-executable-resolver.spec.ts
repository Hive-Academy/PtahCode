import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  appendFileSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { GhExecutableResolver, GhUseLock } from './gh-executable-resolver';
import type { GhProcessPort, OwnedProcess } from './github-ports';

const signal = new AbortController().signal;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ptah-resolver-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function binary(name: string) {
  const file = join(
    dir,
    process.platform === 'win32' && !name.endsWith('.cmd')
      ? name + '.exe'
      : name,
  );
  writeFileSync(
    file,
    Buffer.from(
      process.platform === 'win32'
        ? '4d5a0000'
        : process.platform === 'darwin'
          ? 'cffaedfe'
          : '7f454c46',
      'hex',
    ),
  );
  chmodSync(file, 0o700);
  return file;
}

function output(version: string): OwnedProcess {
  async function* stream() {
    yield Buffer.from('gh version ' + version + ' (fixture)\n');
  }
  return {
    stdout: stream(),
    stderr: stream(),
    end: Promise.resolve({ kind: 'closed', code: 0 }),
    stop: async () => 'confirmed',
  };
}

function fixture() {
  const start = jest.fn<OwnedProcess, [Parameters<GhProcessPort['start']>[0]]>(
    () => output('2.63.0'),
  );
  const lock = new GhUseLock();
  const managed = join(
    dir,
    process.platform === 'win32' ? 'managed.exe' : 'managed',
  );
  const resolver = new GhExecutableResolver({
    processes: {
      start,
      terminateAll: async () => 'confirmed',
      retryFenced: async () => 'confirmed',
    },
    lock,
    managedPath: managed,
    cwd: dir,
    env: {
      PATH: ['.', '', dir].join(delimiter),
      GH_TOKEN: 'synthetic-reader-value',
      GH_DEBUG: '1',
    },
    timeoutMs: 20,
  });
  return { start, lock, resolver, managed };
}

describe('GhExecutableResolver', () => {
  it('rejects wrappers and ignores a poisoned PATH', async () => {
    const f = fixture();
    binary('gh.cmd');
    expect(await f.resolver.resolve({ signal })).toEqual({ kind: 'missing' });
    writeFileSync(
      join(dir, process.platform === 'win32' ? 'gh.exe' : 'gh'),
      '#!/bin/sh',
      { mode: 0o700 },
    );
    f.resolver.invalidate();
    expect((await f.resolver.resolve({ signal })).kind).toBe('failed');
    expect(f.start).not.toHaveBeenCalled();
  });
  it('uses a ready managed binary after an old user gh and preserves old evidence', async () => {
    const f = fixture();
    binary('gh');
    binary('managed');
    f.start.mockImplementation(({ path }) =>
      output(path === f.managed ? '2.63.0' : '2.62.9'),
    );
    expect(await f.resolver.resolve({ signal })).toMatchObject({
      kind: 'ready',
      origin: 'ptah',
    });
    f.resolver.setManagedBlocked(true);
    expect(await f.resolver.resolve({ signal, acceptOld: true })).toMatchObject(
      { kind: 'too-old', version: '2.62.9' },
    );
    const reader = await f.resolver.resolveForPr(signal);
    expect(reader?.env).toMatchObject({
      GH_TOKEN: 'synthetic-reader-value',
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GH_PAGER: 'cat',
      NO_COLOR: '1',
      GIT_TERMINAL_PROMPT: '0',
    });
    expect(f.start.mock.calls[0][0].env).not.toHaveProperty('GH_TOKEN');
    reader?.release();
  });
  it('caches until identity changes and retries a guard refusal once', async () => {
    const f = fixture();
    const file = binary('gh');
    await f.resolver.resolve({ signal });
    await f.resolver.resolve({ signal });
    expect(f.start).toHaveBeenCalledTimes(1);
    appendFileSync(file, 'changed');
    f.start.mockReturnValueOnce({
      ...output(''),
      end: Promise.resolve({ kind: 'not-started', errorCode: 'ELAUNCHGUARD' }),
    });
    expect(await f.resolver.resolve({ signal })).toMatchObject({
      kind: 'ready',
    });
    expect(f.start).toHaveBeenCalledTimes(3);
    expect(f.start.mock.calls[0][0].guard).not.toEqual(
      f.start.mock.calls[1][0].guard,
    );
  });
  it('holds a probe lease through timeout until the child is safe', async () => {
    const f = fixture();
    binary('gh');
    let finish!: (value: Awaited<OwnedProcess['end']>) => void;
    const child = {
      ...output('2.63.0'),
      stop: jest.fn(async () => 'unconfirmed' as const),
      end: new Promise<Awaited<OwnedProcess['end']>>((r) => {
        finish = r;
      }),
    };
    f.start.mockReturnValue(child);
    expect(await f.resolver.resolve({ signal })).toEqual({
      kind: 'failed',
      reason: 'timeout',
    });
    expect(child.stop).toHaveBeenCalled();
    const update = jest.fn();
    const waiting = f.lock.acquireExclusive(signal).then(update);
    await Promise.resolve();
    expect(update).not.toHaveBeenCalled();
    finish({ kind: 'closed', code: 0 });
    await waiting;
    expect(update).toHaveBeenCalledTimes(1);
  });
  it('waits for all readers and cancels queued waiters', async () => {
    const lock = new GhUseLock();
    const a = await lock.acquireShared(signal),
      b = await lock.acquireShared(signal);
    const acquired = jest.fn();
    const writer = lock.acquireExclusive(signal).then((l) => {
      acquired();
      return l;
    });
    const controller = new AbortController();
    const next = lock.acquireShared(controller.signal);
    controller.abort();
    await expect(next).rejects.toBeDefined();
    a.release();
    a.release();
    await Promise.resolve();
    expect(acquired).not.toHaveBeenCalled();
    b.release();
    (await writer).release();
    (await lock.acquireShared(signal)).release();
  });
  it('does not cache transient failed resolutions (M1)', async () => {
    const f = fixture();
    binary('gh');
    f.start
      .mockReturnValueOnce({
        stdout: (async function* () {
          // empty
        })(),
        stderr: (async function* () {
          // empty
        })(),
        end: Promise.resolve({ kind: 'not-started', errorCode: 'ECANCELED' }),
        stop: async () => 'confirmed',
      })
      .mockReturnValueOnce(output('2.63.0'));

    expect(await f.resolver.resolve({ signal })).toEqual({
      kind: 'failed',
      reason: 'spawn-failed',
    });
    expect(await f.resolver.resolve({ signal })).toMatchObject({
      kind: 'ready',
      version: '2.63.0',
    });
    expect(f.start).toHaveBeenCalledTimes(2);
  });
});
