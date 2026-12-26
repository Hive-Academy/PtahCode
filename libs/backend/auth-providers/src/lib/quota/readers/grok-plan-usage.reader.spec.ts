import type { Logger } from '@ptah-extension/vscode-core';
import {
  GROK_PLAN_USAGE_FAILURE_TTL_MS,
  GROK_PLAN_USAGE_SUCCESS_TTL_MS,
  GROK_PLAN_USAGE_TIMEOUT_MS,
  createGrokPlanUsageReader,
  disposeGrokPlanUsageRuns,
  type GrokPlanRun,
  type GrokPlanRunner,
} from './grok-plan-usage.reader';

const logger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn() } as unknown as Logger;
const target = { providerId: 'grok', ownerRef: { providerId: 'grok' } } as never;
const NOW = Date.parse('2026-12-26T19:00:00Z');
const noTreeKill = async (): Promise<void> => undefined;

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
  settle(stdout: string): void;
  fail(error: unknown): void;
}

/** A runner whose runs settle only when the test says so, like a slow CLI. */
function fakeRunner(): { runner: GrokPlanRunner; runs: FakeRun[] } {
  const runs: FakeRun[] = [];
  const runner: GrokPlanRunner = () => {
    let settle!: (stdout: string) => void;
    let fail!: (error: unknown) => void;
    const result = new Promise<string>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    const kill = jest.fn();
    const pid = 4000 + runs.length;
    const run: GrokPlanRun = { pid, result, kill };
    runs.push({ pid, kill, settle, fail });
    return run;
  };
  return { runner, runs };
}

const exitError = (stderr: string, code = 1): Error =>
  Object.assign(new Error(`exit ${code}`), { code: 'EXIT', exitCode: code, stderr });

afterEach(async () => {
  await disposeGrokPlanUsageRuns();
  jest.useRealTimers();
});

describe('createGrokPlanUsageReader: reading', () => {
  it('maps grok usage --json to one weekly percent window', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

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
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.settle(okPayload({ usedPercent: 100 }));
    const [window] = (await pending).windows;

    expect(window).toMatchObject({ used: { kind: 'percent', percent: 100 }, overageAllowed: true });
  });

  it('treats an absent payAsYouGo as not blocking', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.settle(okPayload({ usedPercent: 100, payAsYouGo: null }));
    const [window] = (await pending).windows;

    expect(window?.overageAllowed).toBe(true);
  });

  it('omits resetsAt when the reset time cannot be parsed', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.settle(okPayload({ resetsAt: 'not a date' }));
    const [window] = (await pending).windows;

    expect(window?.resetsAt).toBeUndefined();
  });

  it('rejects a negative percent as a parse failure', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.settle(okPayload({ usedPercent: -3 }));

    expect(await pending).toMatchObject({ status: 'service-unavailable', statusReason: 'cli-parse-failed' });
  });

  it('rejects an unknown period as a parse failure', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.settle(okPayload({ period: 'daily' }));

    expect(await pending).toMatchObject({ statusReason: 'cli-parse-failed' });
  });

  it('maps non-JSON output to a parse failure', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.settle('not json');

    expect(await pending).toMatchObject({ statusReason: 'cli-parse-failed' });
  });

  it('maps a signed-out status to cli-not-signed-in', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.settle(JSON.stringify({ status: 'login-required' }));

    expect(await pending).toMatchObject({ statusReason: 'cli-not-signed-in' });
  });

  it('maps a non-ok status without a sign-in cause to cli-exit-error', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.settle(JSON.stringify({ status: 'error' }));

    expect(await pending).toMatchObject({ statusReason: 'cli-exit-error' });
  });

  it('maps a missing binary (ENOENT) to cli-not-found', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.fail(Object.assign(new Error('spawn grok ENOENT'), { code: 'ENOENT' }));

    expect(await pending).toMatchObject({ statusReason: 'cli-not-found' });
  });

  it('maps a Windows missing binary, which exits through cmd.exe, to cli-not-found', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.fail(
      exitError("'grok' is not recognized as an internal or external command,\r\noperable program or batch file."),
    );

    expect(await pending).toMatchObject({ statusReason: 'cli-not-found' });
  });

  it('maps any other non-zero exit to cli-exit-error', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.fail(exitError('network unreachable', 2));

    expect(await pending).toMatchObject({ statusReason: 'cli-exit-error' });
  });
});

describe('createGrokPlanUsageReader: caching and sharing', () => {
  it('serves a success from cache for 60 s, then reads again', async () => {
    let clock = NOW;
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => clock, runner, noTreeKill);

    const first = reader({ target, refresh: true });
    runs[0]?.settle(okPayload());
    await first;
    expect(await reader({ target, refresh: true })).toMatchObject({ status: 'available' });
    expect(runs).toHaveLength(1);

    clock = NOW + GROK_PLAN_USAGE_SUCCESS_TTL_MS + 1;
    const second = reader({ target, refresh: true });
    expect(runs).toHaveLength(2);
    runs[1]?.settle(okPayload());
    await second;
  });

  it('serves a failure from cache for 15 s, then reads again', async () => {
    let clock = NOW;
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => clock, runner, noTreeKill);

    const first = reader({ target, refresh: true });
    runs[0]?.fail(exitError('login required'));
    await first;
    expect(await reader({ target, refresh: true })).toMatchObject({ statusReason: 'cli-exit-error' });
    expect(runs).toHaveLength(1);

    clock = NOW + GROK_PLAN_USAGE_FAILURE_TTL_MS + 1;
    const second = reader({ target, refresh: true });
    expect(runs).toHaveLength(2);
    runs[1]?.settle(okPayload());
    await second;
  });

  it('shares one run between concurrent callers', async () => {
    const { runner, runs } = fakeRunner();
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);

    const a = reader({ target, refresh: true });
    const b = reader({ target, refresh: true });
    expect(runs).toHaveLength(1);
    runs[0]?.settle(okPayload());

    expect(await a).toMatchObject({ status: 'available' });
    expect(await b).toMatchObject({ status: 'available' });
  });

  it('one caller aborting ends only its own wait; the other still gets the result', async () => {
    const { runner, runs } = fakeRunner();
    const treeKill = jest.fn(noTreeKill);
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, treeKill);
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
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, noTreeKill);
    const controller = new AbortController();
    controller.abort();

    await expect(reader({ target, refresh: true, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(runs).toHaveLength(0);
  });
});

describe('createGrokPlanUsageReader: process ownership', () => {
  it('a timeout kills the whole process tree and reports cli-timeout', async () => {
    jest.useFakeTimers();
    const { runner, runs } = fakeRunner();
    const treeKill = jest.fn(noTreeKill);
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, treeKill);

    const pending = reader({ target, refresh: true });
    await jest.advanceTimersByTimeAsync(GROK_PLAN_USAGE_TIMEOUT_MS);

    expect(await pending).toMatchObject({ status: 'service-unavailable', statusReason: 'cli-timeout' });
    expect(treeKill).toHaveBeenCalledWith(runs[0]?.pid);
    expect(runs[0]?.kill).toHaveBeenCalled();
  });

  it('dispose ends a blocked run and its process tree', async () => {
    const { runner, runs } = fakeRunner();
    const treeKill = jest.fn(noTreeKill);
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, treeKill);

    const pending = reader({ target, refresh: true });
    await disposeGrokPlanUsageRuns();

    expect(await pending).toMatchObject({ status: 'service-unavailable', statusReason: 'cli-unavailable' });
    expect(treeKill).toHaveBeenCalledWith(runs[0]?.pid);
    expect(runs[0]?.kill).toHaveBeenCalled();
  });

  it('a finished run is no longer tracked for dispose', async () => {
    const { runner, runs } = fakeRunner();
    const treeKill = jest.fn(noTreeKill);
    const reader = createGrokPlanUsageReader(logger, () => NOW, runner, treeKill);

    const pending = reader({ target, refresh: true });
    runs[0]?.settle(okPayload());
    await pending;
    await disposeGrokPlanUsageRuns();

    expect(treeKill).not.toHaveBeenCalled();
    expect(runs[0]?.kill).not.toHaveBeenCalled();
  });
});
