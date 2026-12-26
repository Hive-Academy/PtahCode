import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  GROK_PLAN_USAGE_FAILURE_TTL_MS,
  GROK_PLAN_USAGE_MAX_OUTPUT_BYTES,
  GROK_PLAN_USAGE_SUCCESS_TTL_MS,
  GROK_PLAN_USAGE_TIMEOUT_MS,
  createGrokPlanRunner,
  createGrokPlanUsageReader,
  disposeGrokPlanUsageRuns,
  grokCliEnv,
  grokExecutable,
  grokSpawnOptions,
  type GrokPlanRun,
  type GrokPlanRunner,
  type GrokPlanRunOptions,
} from './grok-plan-usage.reader';

const logger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn() } as unknown as Logger;
const target = { providerId: 'grok', ownerRef: { providerId: 'grok' } } as never;
const NOW = Date.parse('2026-12-26T19:00:00Z');
const noTreeKill = async (): Promise<void> => undefined;
const GROK = '/usr/local/bin/grok';

const okPayload = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    status: 'ok',
    plan: 'Plus',
    period: 'weekly',
    usedPercent: 67.1,
    resetsAt: '2026-12-31T20:04:10Z',
    payAsYouGo: { mode: 'unlimited', usedCents: 0 },
    partialFailure: null,
    ...extra,
  });

interface FakeRun {
  readonly pid: number;
  readonly kill: jest.Mock;
  readonly options: GrokPlanRunOptions;
  settle(stdout: string): void;
  fail(error: unknown): void;
}

/** A runner whose runs settle only when the test says so, like a slow CLI. A kill closes the run. */
function fakeRunner(): { runner: GrokPlanRunner; runs: FakeRun[] } {
  const runs: FakeRun[] = [];
  const runner: GrokPlanRunner = (_command, _args, options) => {
    let settle!: (stdout: string) => void;
    let fail!: (error: unknown) => void;
    const result = new Promise<string>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    let closeNow!: () => void;
    const closed = new Promise<void>((resolve) => {
      closeNow = resolve;
    });
    const kill = jest.fn(() => closeNow());
    const pid = 4000 + runs.length;
    const run: GrokPlanRun = { pid, result, closed, exited: () => false, kill };
    runs.push({
      pid,
      kill,
      options,
      settle: (stdout) => {
        settle(stdout);
        closeNow();
      },
      fail: (error) => {
        fail(error);
        closeNow();
      },
    });
    return run;
  };
  return { runner, runs };
}

/** A reader wired to the fake runner, with a fixed grok path and a real temporary folder. */
const readerWith = (runner: GrokPlanRunner, treeKill: (pid: number) => Promise<void> = noTreeKill, now = () => NOW) =>
  createGrokPlanUsageReader(logger, now, { runner, treeKill, resolveExecutable: () => GROK });

const exitError = (stderr: string, code = 1): Error =>
  Object.assign(new Error(`exit ${code}`), { code: 'EXIT', exitCode: code, stderr });

afterEach(async () => {
  await disposeGrokPlanUsageRuns();
  jest.useRealTimers();
});

describe('createGrokPlanUsageReader: reading', () => {
  it('maps grok usage --json to one weekly percent window', async () => {
    const { runner, runs } = fakeRunner();
    const reader = readerWith(runner);

    const pending = reader({ target, refresh: true });
    runs[0]?.settle(okPayload());
    const reading = await pending;

    expect(reading).toMatchObject({ status: 'available', windowSetEstablished: true, fetchedAt: NOW });
    expect(reading.windows).toEqual([
      expect.objectContaining({
        key: 'weekly',
        kind: 'weekly',
        durationMins: 10_080,
        used: { kind: 'percent', percent: 67.1 },
        resetsAt: Date.parse('2026-12-31T20:04:10Z'),
        observedAt: NOW,
      }),
    ]);
  });

  it('keeps 100% visible and marks paid overage as not blocking', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.settle(okPayload({ usedPercent: 100 }));
    const [window] = (await pending).windows;

    expect(window).toMatchObject({ used: { kind: 'percent', percent: 100 }, overageAllowed: true });
  });

  it('treats an absent payAsYouGo as not blocking', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.settle(okPayload({ usedPercent: 100, payAsYouGo: null }));
    const [window] = (await pending).windows;

    expect(window?.overageAllowed).toBe(true);
  });

  it('omits resetsAt when the reset time cannot be parsed', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.settle(okPayload({ resetsAt: 'not a date' }));
    const [window] = (await pending).windows;

    expect(window?.resetsAt).toBeUndefined();
  });

  it('rejects a negative percent as a parse failure', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.settle(okPayload({ usedPercent: -3 }));

    expect(await pending).toMatchObject({ status: 'service-unavailable', statusReason: 'cli-parse-failed' });
  });

  it('rejects an unknown period as a parse failure', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.settle(okPayload({ period: 'daily' }));

    expect(await pending).toMatchObject({ statusReason: 'cli-parse-failed' });
  });

  it('maps non-JSON output to a parse failure', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.settle('not json');

    expect(await pending).toMatchObject({ statusReason: 'cli-parse-failed' });
  });

  it('maps a signed-out status to no usage source with the cli-not-signed-in reason', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.settle(JSON.stringify({ status: 'login-required' }));

    expect(await pending).toMatchObject({
      status: 'no-usage-source',
      statusReason: 'cli-not-signed-in',
      windowSetEstablished: false,
      windows: [],
    });
  });

  it('maps the real signed-out exit (code 1, "Not signed in" on stderr) to no usage source', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.fail(
      Object.assign(new Error('exit 1'), {
        code: 'EXIT',
        exitCode: 1,
        stderr: 'Error: Not signed in. To authenticate without a browser, run:\n  grok login --device-code\n',
      }),
    );

    expect(await pending).toMatchObject({
      status: 'no-usage-source',
      statusReason: 'cli-not-signed-in',
    });
  });

  it('keeps a failed exit without the sign-in text as a service failure', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.fail(Object.assign(new Error('exit 1'), { code: 'EXIT', exitCode: 1, stderr: 'segfault' }));

    expect(await pending).toMatchObject({
      status: 'service-unavailable',
      statusReason: 'cli-exit-error',
    });
  });

  it('keeps a non-auth error status as a service failure', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.settle(JSON.stringify({ status: 'rate-limited' }));

    expect(await pending).toMatchObject({
      status: 'service-unavailable',
      statusReason: 'cli-exit-error',
    });
  });

  it('maps a non-ok status without a sign-in cause to cli-exit-error', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.settle(JSON.stringify({ status: 'error' }));

    expect(await pending).toMatchObject({ statusReason: 'cli-exit-error' });
  });

  it('maps a missing binary (ENOENT) to cli-not-found', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.fail(Object.assign(new Error('spawn grok ENOENT'), { code: 'ENOENT' }));

    expect(await pending).toMatchObject({ statusReason: 'cli-not-found' });
  });

  it('maps a missing binary whose stderr says so to cli-not-found', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.fail(exitError("'grok' is not recognized as an internal or external command"));

    expect(await pending).toMatchObject({ statusReason: 'cli-not-found' });
  });

  it('maps any other non-zero exit to cli-exit-error', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    runs[0]?.fail(exitError('network unreachable', 2));

    expect(await pending).toMatchObject({ statusReason: 'cli-exit-error' });
  });

  it('reports cli-not-found without starting a run when no grok is on PATH', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, { runner, resolveExecutable: () => undefined });

    expect(await reader({ target, refresh: true })).toMatchObject({ statusReason: 'cli-not-found' });
    expect(runs).toHaveLength(0);
  });
});

describe('createGrokPlanUsageReader: caching and sharing', () => {
  it('serves a success from cache for 60 s, then reads again', async () => {
    let clock = NOW;
    const { runner, runs } = fakeRunner();
    const reader = readerWith(runner, noTreeKill, () => clock);

    const first = reader({ target, refresh: true });
    runs[0]?.settle(okPayload());
    await first;
    expect(await reader({ target, refresh: true })).toMatchObject({ status: 'available' });
    expect(runs).toHaveLength(1);

    clock = NOW + GROK_PLAN_USAGE_SUCCESS_TTL_MS + 1;
    const second = reader({ target, refresh: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runs).toHaveLength(2);
    runs[1]?.settle(okPayload());
    await second;
  });

  it('serves a failure from cache for 15 s, then reads again', async () => {
    let clock = NOW;
    const { runner, runs } = fakeRunner();
    const reader = readerWith(runner, noTreeKill, () => clock);

    const first = reader({ target, refresh: true });
    runs[0]?.fail(exitError('login required'));
    await first;
    expect(await reader({ target, refresh: true })).toMatchObject({ statusReason: 'cli-exit-error' });
    expect(runs).toHaveLength(1);

    clock = NOW + GROK_PLAN_USAGE_FAILURE_TTL_MS + 1;
    const second = reader({ target, refresh: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runs).toHaveLength(2);
    runs[1]?.settle(okPayload());
    await second;
  });

  it('shares one run between concurrent callers', async () => {
    const { runner, runs } = fakeRunner();
    const reader = readerWith(runner);

    const a = reader({ target, refresh: true });
    const b = reader({ target, refresh: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runs).toHaveLength(1);
    runs[0]?.settle(okPayload());

    expect(await a).toMatchObject({ status: 'available' });
    expect(await b).toMatchObject({ status: 'available' });
  });

  it('one caller aborting ends only its own wait; the other still gets the result', async () => {
    const { runner, runs } = fakeRunner();
    const treeKill = jest.fn(noTreeKill);
    const reader = readerWith(runner, treeKill);
    const controller = new AbortController();

    const aborted = reader({ target, refresh: true, signal: controller.signal });
    const kept = reader({ target, refresh: true });
    controller.abort();

    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    expect(runs).toHaveLength(1);
    expect(treeKill).not.toHaveBeenCalled();
    expect(runs[0]?.kill).not.toHaveBeenCalled();

    runs[0]?.settle(okPayload());
    expect(await kept).toMatchObject({ status: 'available' });
  });

  it('throws without starting a run when the signal is already aborted', async () => {
    const { runner, runs } = fakeRunner();
    const controller = new AbortController();
    controller.abort();

    await expect(readerWith(runner)({ target, refresh: true, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(runs).toHaveLength(0);
  });
});

describe('createGrokPlanUsageReader: process ownership', () => {
  it('1. runs in a private temporary folder, never in the caller folder', async () => {
    const { runner, runs } = fakeRunner();
    const pending = readerWith(runner)({ target, refresh: true });
    const cwd = runs[0]?.options.cwd ?? '';

    expect(cwd).not.toBe(process.cwd());
    expect(cwd.startsWith(tmpdir())).toBe(true);
    expect(existsSync(cwd)).toBe(true);
    runs[0]?.settle(okPayload());
    await pending;
    for (let attempt = 0; attempt < 50 && existsSync(cwd); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(existsSync(cwd)).toBe(false);
  });

  it('1. resolves grok to an absolute grok.exe on Windows and ignores relative PATH entries and .cmd shims', () => {
    const exists = (path: string): boolean => path === 'C:\\tools\\grok.exe' || path === 'C:\\bin\\grok.cmd';

    expect(grokExecutable({ PATH: 'relative;C:\\tools' }, 'win32', exists)).toBe('C:\\tools\\grok.exe');
    expect(grokExecutable({ PATH: 'C:\\bin' }, 'win32', exists)).toBeUndefined();
  });

  it('2. passes only allowlisted names: no provider keys reach grok, the config home does', () => {
    const env = grokCliEnv({
      PATH: '/usr/bin',
      HOME: '/home/u',
      GROK_HOME: '/home/u/.grok',
      OPENAI_API_KEY: 'sk-openai',
      XAI_API_KEY: 'xai-key',
      ANTHROPIC_API_KEY: 'sk-ant',
    });

    expect(Object.keys(env).sort()).toEqual(['GROK_HOME', 'HOME', 'PATH']);
  });

  it('3. spawns in its own process group on POSIX and not detached on Windows, never through a shell', () => {
    const posix = grokSpawnOptions('/tmp/x', { PATH: '/usr/bin' }, 'linux');
    const windows = grokSpawnOptions('C:\\tmp\\x', { PATH: 'C:\\' }, 'win32');

    expect(posix).toMatchObject({ detached: true, shell: false, cwd: '/tmp/x' });
    expect(windows).toMatchObject({ detached: false, shell: false, windowsHide: true });
  });

  it('4. stops the run and its tree when stdout passes the 64 KB cap', async () => {
    const child = fakeChild(777);
    const treeKill = jest.fn(noTreeKill);
    const reader = createGrokPlanUsageReader(logger, () => NOW, {
      runner: createGrokPlanRunner(() => child as unknown as ChildProcess, 'linux'),
      treeKill,
      resolveExecutable: () => GROK,
    });

    const pending = reader({ target, refresh: true });
    child.stdout.write(Buffer.alloc(GROK_PLAN_USAGE_MAX_OUTPUT_BYTES + 1, 'a'));

    expect(await pending).toMatchObject({ status: 'service-unavailable', statusReason: 'cli-parse-failed' });
    expect(treeKill).toHaveBeenCalledWith(777);
    expect(child.kill).toHaveBeenCalled();
  });

  it('5. a timeout keeps the run registered until its kill completes, and dispose waits for that kill', async () => {
    jest.useFakeTimers();
    const { runner, runs } = fakeRunner();
    let finishKill!: () => void;
    const treeKill = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishKill = resolve;
        }),
    );
    const pending = readerWith(runner, treeKill)({ target, refresh: true });
    await jest.advanceTimersByTimeAsync(GROK_PLAN_USAGE_TIMEOUT_MS);

    expect(await pending).toMatchObject({ statusReason: 'cli-timeout' });
    expect(treeKill).toHaveBeenCalledWith(runs[0]?.pid);

    let disposed = false;
    const dispose = disposeGrokPlanUsageRuns().then(() => {
      disposed = true;
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(disposed).toBe(false);

    finishKill();
    await dispose;
    expect(disposed).toBe(true);
    expect(treeKill).toHaveBeenCalledTimes(1);
  });

  it('a dispose ends a blocked run and its process tree', async () => {
    const { runner, runs } = fakeRunner();
    const treeKill = jest.fn(noTreeKill);
    const pending = readerWith(runner, treeKill)({ target, refresh: true });
    await disposeGrokPlanUsageRuns();

    expect(await pending).toMatchObject({ status: 'service-unavailable', statusReason: 'cli-unavailable' });
    expect(treeKill).toHaveBeenCalledWith(runs[0]?.pid);
    expect(runs[0]?.kill).toHaveBeenCalled();
  });

  it('a finished run is no longer tracked for dispose', async () => {
    const { runner, runs } = fakeRunner();
    const treeKill = jest.fn(noTreeKill);
    const pending = readerWith(runner, treeKill)({ target, refresh: true });
    runs[0]?.settle(okPayload());
    await pending;
    await disposeGrokPlanUsageRuns();

    expect(treeKill).not.toHaveBeenCalled();
    expect(runs[0]?.kill).not.toHaveBeenCalled();
  });
});

/** A child process with real stream objects, for the runner's output handling. */
function fakeChild(pid: number): ChildProcess & { stdout: PassThrough; stderr: PassThrough; kill: jest.Mock } {
  return Object.assign(new EventEmitter(), {
    pid,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: jest.fn(),
  }) as unknown as ChildProcess & { stdout: PassThrough; stderr: PassThrough; kill: jest.Mock };
}
