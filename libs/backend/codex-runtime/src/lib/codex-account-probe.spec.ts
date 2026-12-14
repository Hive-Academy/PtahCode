// Module namespace properties are not configurable on every platform, so
// jest.spyOn(fs, 'statSync') throws on Linux CI. Mock with a pass-through instead.
jest.mock('node:fs', () => {
  const actual = jest.requireActual<typeof import('node:fs')>('node:fs');
  return {
    ...actual,
    statSync: jest.fn(actual.statSync),
    lstatSync: jest.fn(actual.lstatSync),
  };
});
import { lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { CodexExecutableUnavailableError } from './select-codex-executable';
import {
  CodexAccountProbe,
  codexQuotaExhausted,
  type CodexAccountProbeProcess,
} from './codex-account-probe';
import {
  CodexHomeMismatchError,
  CodexProcessFailureError,
  type CodexAppServerHandlers,
} from './codex-app-server-process';

const home = resolve('probe-home');

interface FakeOptions {
  account?: unknown;
  accountError?: boolean;
  limits?: unknown;
  limitsError?: boolean;
  startError?: Error;
  verifiedHome?: string | null;
  hangStart?: boolean;
}

function fakeProcess(options: FakeOptions = {}, onAccountRead?: () => void) {
  const requests: string[] = [];
  let started = false;
  const close = jest.fn<Promise<void>, []>(async () => undefined);
  const process: CodexAccountProbeProcess = {
    get verifiedCodexHome() {
      if (!started) return undefined;
      return options.verifiedHome === null
        ? undefined
        : (options.verifiedHome ?? home);
    },
    start: jest.fn(async () => {
      if (options.hangStart) await new Promise<never>(() => undefined);
      if (options.startError) throw options.startError;
      started = true;
    }),
    close,
    request: jest.fn(async (method: string) => {
      requests.push(method);
      if (method === 'account/read') {
        onAccountRead?.();
        if (options.accountError) throw new Error('rejected');
        return (
          options.account ?? {
            account: { type: 'chatgpt', email: 'a@b.c', planType: 'pro' },
          }
        );
      }
      if (options.limitsError) throw new Error('rejected');
      return options.limits ?? { rateLimits: {}, ordinaryUsageAllowed: true };
    }) as CodexAccountProbeProcess['request'],
  };
  return { process, requests, close };
}

function harness(
  options: FakeOptions = {},
  timeoutMs = 1_000,
  notifyOnRead = false,
) {
  let now = 1_000;
  const created: ReturnType<typeof fakeProcess>[] = [];
  const handlers: CodexAppServerHandlers[] = [];
  const logger = { warn: jest.fn() };
  const probe = new CodexAccountProbe(
    (_home, h) => {
      handlers.push(h);
      const fake = fakeProcess(options, () => {
        if (notifyOnRead) {
          h.onNotification({
            method: 'account/updated',
            params: { authMode: null, planType: null },
          });
        }
      });
      created.push(fake);
      return fake.process;
    },
    () => now,
    timeoutMs,
    undefined,
    logger,
  );
  return {
    probe,
    created,
    handlers,
    logger,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('CodexAccountProbe', () => {
  it.each(['apiKey', 'unrecognized'])('never requests quota for %s', async (type) => {
    const h = harness({ account: { account: { type } } });
    const result = await h.probe.probe(home, { refresh: true, includeQuota: true });
    expect(result).toMatchObject(type === 'apiKey'
      ? { status: 'signed-in', account: { type } }
      : { status: 'unavailable', stage: 'request' });
    expect(h.created[0].requests).toEqual(['account/read']);
    expect(h.created[0].process.request).toHaveBeenCalledWith(
      'account/read', { refreshToken: false }, 1000,
    );
  });

  it('distinguishes a missing executable without returning selection errors', async () => {
    const probe = new CodexAccountProbe(jest.fn(), Date.now, 1000, async () => {
      throw new CodexExecutableUnavailableError('SENTINEL');
    });
    const result = await probe.probe(home);
    expect(result).toMatchObject({ status: 'unavailable', stage: 'start', missingExecutable: true });
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
  });

  it('reports a signed-in account without its email and skips quota by default', async () => {
    const h = harness();
    const result = await h.probe.probe(home);

    expect(result).toEqual({
      source: 'provider-cli',
      checkedAt: 1_000,
      status: 'signed-in',
      account: { type: 'chatgpt', planType: 'pro' },
    });
    expect(JSON.stringify(result)).not.toContain('a@b.c');
    expect(h.created[0].requests).toEqual(['account/read']);
    expect(h.created[0].close).toHaveBeenCalledTimes(1);
  });

  it('invalidates only the notified home on account/updated', async () => {
    const h = harness();
    const listener = jest.fn();
    const otherListener = jest.fn();
    const subscription = h.probe.watch(home, listener);
    h.probe.watch(resolve('other-home'), otherListener);
    await h.probe.probe(home);
    h.probe.accountUpdated(home);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(otherListener).not.toHaveBeenCalled();
    await h.probe.probe(home);
    expect(h.created).toHaveLength(2);
    subscription.dispose();
    h.probe.accountUpdated(home);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps notifying watchers after a listener throws', () => {
    const h = harness();
    const listener = jest.fn();
    h.probe.watch(home, () => {
      throw new Error('private listener data');
    });
    h.probe.watch(home, listener);

    h.probe.accountUpdated(home);

    expect(h.logger.warn.mock.calls).toEqual([
      ['Codex account update listener failed'],
    ]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('ignores account updates from its own child and caches the read', async () => {
    const h = harness({}, 1_000, true);
    const refresh = jest.fn().mockImplementationOnce(() =>
      h.probe.probe(home, { refresh: true }),
    );
    h.probe.watch(home, refresh);

    const result = await h.probe.probe(home);

    expect(refresh).not.toHaveBeenCalled();
    await expect(h.probe.probe(home)).resolves.toBe(result);
    expect(h.created).toHaveLength(1);
  });

  it('reports a null account as usable without OpenAI authentication', async () => {
    const h = harness({
      account: { account: null, requiresOpenaiAuth: false },
    });
    await expect(h.probe.probe(home, { includeQuota: true })).resolves.toEqual({
      source: 'provider-cli',
      checkedAt: 1_000,
      status: 'signed-in',
    });
    expect(h.created[0].requests).toEqual(['account/read']);
    await h.probe.probe(home, { includeQuota: true });
    expect(h.created).toHaveLength(1);
  });

  it.each([true, undefined])('reports a null account as signed-out when requiresOpenaiAuth is %s', async (requiresOpenaiAuth) => {
    const h = harness({ account: { account: null, requiresOpenaiAuth } });
    await expect(
      h.probe.probe(home, { includeQuota: true }),
    ).resolves.toMatchObject({ status: 'signed-out' });
    expect(h.created[0].requests).toEqual(['account/read']);
  });

  it('reads quota after the account when asked', async () => {
    const h = harness({
      limits: { rateLimits: {}, ordinaryUsageAllowed: false },
    });
    const result = await h.probe.probe(home, { includeQuota: true });

    expect(h.created[0].requests).toEqual([
      'account/read',
      'account/rateLimits/read',
    ]);
    expect(result.status).toBe('signed-in');
    expect(
      codexQuotaExhausted(
        result.status === 'signed-in' ? result.quota : undefined,
      ),
    ).toBe(true);
  });

  it('retries quota after a failed read and reports the exhausted allowance', async () => {
    const options: FakeOptions = { limitsError: true };
    const h = harness(options);
    const result = await h.probe.probe(home, { includeQuota: true });
    expect(result).toMatchObject({ status: 'signed-in' });
    expect(result).not.toHaveProperty('quota');
    expect(await h.probe.probe(home)).toBe(result);

    options.limitsError = false;
    options.limits = { rateLimits: {}, ordinaryUsageAllowed: false };
    await expect(
      h.probe.probe(home, { includeQuota: true }),
    ).resolves.toMatchObject({
      status: 'signed-in',
      quota: { ordinaryUsageAllowed: false },
    });
    expect(h.created[1].requests).toEqual([
      'account/read',
      'account/rateLimits/read',
    ]);
  });

  it.each([
    [new CodexProcessFailureError('spawn failed', 'initialize'), 'start'],
    [new CodexHomeMismatchError(), 'home'],
  ] as const)('maps a start failure to its stage', async (error, stage) => {
    const h = harness({ startError: error });
    await expect(h.probe.probe(home)).resolves.toMatchObject({
      status: 'unavailable',
      stage,
    });
    expect(h.created[0].close).toHaveBeenCalledTimes(1);
  });

  it('flags a home mismatch thrown by start() itself as homeMissing when the home genuinely does not exist', async () => {
    const missingHome = resolve('never-configured-probe-home');
    const h = harness({ startError: new CodexHomeMismatchError() });
    await expect(h.probe.probe(missingHome)).resolves.toMatchObject({
      status: 'unavailable',
      stage: 'home',
      homeMissing: true,
    });
  });

  it('does not flag a home mismatch thrown by start() as homeMissing when the home exists but is corrupt', async () => {
    const existingHome = resolve(__dirname);
    const h = harness({ startError: new CodexHomeMismatchError() });
    const result = await h.probe.probe(existingHome);
    expect(result).toMatchObject({ status: 'unavailable', stage: 'home' });
    expect(result).not.toHaveProperty('homeMissing');
  });

  it('does not flag a home as missing when its existence check fails for another reason', async () => {
    const unknownHome = resolve('permission-denied-probe-home');
    jest.mocked(lstatSync).mockImplementationOnce(() => {
      const error = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
      error.code = 'EACCES';
      throw error;
    });
    const h = harness({ startError: new CodexHomeMismatchError() });
    const result = await h.probe.probe(unknownHome);
    expect(result).toMatchObject({ status: 'unavailable', stage: 'home' });
    expect(result).not.toHaveProperty('homeMissing');
  });

  it('does not flag a home as missing when it is a dangling symlink (something is present, even if its target is not)', async () => {
    const danglingLinkHome = resolve('dangling-symlink-probe-home');
    jest.mocked(lstatSync).mockImplementationOnce(
      () => ({ isSymbolicLink: () => true }) as ReturnType<typeof lstatSync>,
    );
    const h = harness({ startError: new CodexHomeMismatchError() });
    const result = await h.probe.probe(danglingLinkHome);
    expect(result).toMatchObject({ status: 'unavailable', stage: 'home' });
    expect(result).not.toHaveProperty('homeMissing');
  });

  // review follow-up: `lstat` only skips the final path component — a dangling
  // symlink higher up the chain also makes the leaf unreachable (ENOENT), which
  // would otherwise look identical to a genuinely missing leaf. The parent
  // directory being unreachable too (second ENOENT) is what tells them apart.
  it('does not flag a home as missing when an ancestor directory is a dangling symlink', async () => {
    const brokenAncestorHome = resolve('broken-ancestor-probe-home/nested/.codex');
    const enoent = () => {
      const error = new Error('ENOENT: no such file or directory') as NodeJS.ErrnoException;
      error.code = 'ENOENT';
      throw error;
    };
    jest.mocked(lstatSync).mockImplementationOnce(enoent).mockImplementationOnce(enoent);
    const h = harness({ startError: new CodexHomeMismatchError() });
    const result = await h.probe.probe(brokenAncestorHome);
    expect(result).toMatchObject({ status: 'unavailable', stage: 'home' });
    expect(result).not.toHaveProperty('homeMissing');
  });

  it('refuses a child whose verified home differs', async () => {
    const h = harness({ verifiedHome: resolve('other-home') });
    await expect(h.probe.probe(home)).resolves.toMatchObject({
      status: 'unavailable',
      stage: 'home',
    });
  });

  it('maps a failed account read to the request stage and does not cache it', async () => {
    const h = harness({ accountError: true });
    await expect(h.probe.probe(home)).resolves.toMatchObject({
      status: 'unavailable',
      stage: 'request',
    });
    await h.probe.probe(home);
    expect(h.created).toHaveLength(2);
  });

  it('times out, closes the child once and caches nothing', async () => {
    const h = harness({ hangStart: true }, 20);
    await expect(h.probe.probe(home)).resolves.toMatchObject({
      status: 'timeout',
    });
    expect(h.created[0].close).toHaveBeenCalledTimes(1);
    await h.probe.probe(home);
    expect(h.created).toHaveLength(2);
  });

  it('caches signed-in answers per home until refresh, expiry or clear', async () => {
    const h = harness();
    await h.probe.probe(home);
    await h.probe.probe(home);
    expect(h.created).toHaveLength(1);

    await h.probe.probe(home, { refresh: true });
    expect(h.created).toHaveLength(2);

    h.advance(30_000);
    await h.probe.probe(home);
    expect(h.created).toHaveLength(3);

    h.probe.clearCache(home);
    await h.probe.probe(home);
    expect(h.created).toHaveLength(4);
  });

  it('does not reuse a quota-less answer for a quota request', async () => {
    const h = harness();
    await h.probe.probe(home);
    const withQuota = await h.probe.probe(home, { includeQuota: true });
    expect(h.created).toHaveLength(2);
    expect(withQuota).toHaveProperty('quota');

    await h.probe.probe(home);
    expect(h.created).toHaveLength(2);
  });

  it('joins concurrent calls into one in-flight read when it covers quota', async () => {
    const h = harness();
    const [a, b] = await Promise.all([
      h.probe.probe(home, { includeQuota: true }),
      h.probe.probe(home),
    ]);
    expect(a).toBe(b);
    expect(h.created).toHaveLength(1);
  });

  it('starts a second read when the in-flight one lacks quota', async () => {
    const h = harness();
    await Promise.all([
      h.probe.probe(home),
      h.probe.probe(home, { includeQuota: true }),
    ]);
    expect(h.created).toHaveLength(2);
  });

  it('reuses reads only for the same executable path', async () => {
    const installed = {
      path: resolve('installed-codex'),
      version: '0.165.0',
      source: 'installed',
      reason: 'spec',
    } as const;
    const bundled = {
      ...installed,
      source: 'bundled',
      path: resolve('bundled-codex'),
    } as const;
    const create = jest.fn(() => fakeProcess().process);
    const probe = new CodexAccountProbe(create);
    const [first, joined, second] = await Promise.all([
      probe.probe(home, { executable: installed }),
      probe.probe(home, { executable: { ...installed } }),
      probe.probe(home, { executable: bundled }),
    ]);

    expect(joined).toBe(first);
    expect(second).not.toBe(first);
    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenNthCalledWith(
      1,
      home,
      expect.anything(),
      installed,
    );
    expect(create).toHaveBeenNthCalledWith(2, home, expect.anything(), bundled);
    expect(await probe.probe(home, { executable: bundled })).toBe(second);
    expect(await probe.probe(home, { executable: installed })).not.toBe(second);
  });

  it('keys default reads by the path returned by the current selection', async () => {
    const installed = {
      path: resolve('installed-codex'),
      version: '0.165.0',
      source: 'installed',
      reason: 'spec',
    } as const;
    const updated = { ...installed, path: resolve('updated-codex') };
    const selectExecutable = jest
      .fn(async () => updated)
      .mockResolvedValueOnce(installed);
    const create = jest.fn(() => fakeProcess().process);
    const probe = new CodexAccountProbe(
      create,
      Date.now,
      1_000,
      selectExecutable,
    );

    const first = await probe.probe(home);
    expect(await probe.probe(home, { executable: installed })).toBe(first);
    const second = await probe.probe(home);
    expect(second).not.toBe(first);
    expect(await probe.probe(home)).toBe(second);
    expect(create.mock.calls).toHaveLength(2);
    expect(create).toHaveBeenLastCalledWith(home, expect.anything(), updated);
  });

  it.each(['refresh', 'invalidate', 'quota'] as const)(
    'keeps the newer %s result after an older flight finishes',
    async (mode) => {
      const older = fakeProcess();
      const newer = fakeProcess();
      let finishOlder!: () => void;
      const olderRead = new Promise((resolve) => {
        finishOlder = () =>
          resolve({ account: null, requiresOpenaiAuth: true });
      });
      jest
        .mocked(older.process.request)
        .mockImplementation(
          (() => olderRead) as CodexAccountProbeProcess['request'],
        );
      const create = jest
        .fn(() => newer.process)
        .mockReturnValueOnce(older.process);
      const probe = new CodexAccountProbe(create);

      const first = probe.probe(home);
      if (mode === 'invalidate') probe.clearCache(home);
      const includeQuota = mode === 'quota';
      const second = await probe.probe(home, {
        includeQuota,
        refresh: mode === 'refresh',
      });
      finishOlder();

      await expect(first).resolves.toMatchObject({ status: 'signed-out' });
      expect(second).toMatchObject({
        status: 'signed-in',
        ...(includeQuota ? { quota: expect.anything() } : {}),
      });
      expect(await probe.probe(home, { includeQuota })).toBe(second);
      expect(create).toHaveBeenCalledTimes(2);
    },
  );

  it('publishes during teardown and starts a new read on refresh', async () => {
    const older = fakeProcess({
      account: { account: null, requiresOpenaiAuth: true },
    });
    const newer = fakeProcess();
    let finishTeardown!: () => void;
    const closing = new Promise<void>((resolve) => {
      finishTeardown = resolve;
    });
    const teardownStarted = new Promise<void>((resolve) => {
      older.close.mockImplementationOnce(() => {
        resolve();
        return closing;
      });
    });
    const create = jest
      .fn(() => newer.process)
      .mockReturnValueOnce(older.process);
    const probe = new CodexAccountProbe(create);
    const first = probe.probe(home);
    await teardownStarted;
    try {
      const cached = await Promise.race([
        probe.probe(home),
        Promise.resolve(undefined),
      ]);
      expect(cached).toMatchObject({ status: 'signed-out' });
      const refreshed = probe.probe(home, { refresh: true });
      await Promise.resolve();
      expect(create).toHaveBeenCalledTimes(2);
      const latest = await refreshed;
      expect(latest.status).toBe('signed-in');
      expect(await probe.probe(home)).toBe(latest);
    } finally {
      finishTeardown();
      await first;
    }
  });

  it('ignores notifications and rejects server requests', async () => {
    const h = harness();
    await h.probe.probe(home);
    const handlers = h.handlers[0];
    expect(() =>
      handlers.onNotification({ method: 'anything', params: {} } as never),
    ).not.toThrow();
    await expect(
      handlers.onRequest(
        { method: 'x', id: 1 } as never,
        new AbortController().signal,
      ),
    ).rejects.toThrow('Unexpected Codex account probe server request');
  });

  it('answers unavailable after close', async () => {
    const h = harness();
    await h.probe.close();
    await expect(h.probe.probe(home)).resolves.toMatchObject({
      status: 'unavailable',
      stage: 'start',
    });
    expect(h.created).toHaveLength(0);
  });
});
