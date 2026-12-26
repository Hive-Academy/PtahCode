import type { Logger } from '@ptah-extension/vscode-core';
import {
  GROK_PLAN_USAGE_FAILURE_TTL_MS,
  GROK_PLAN_USAGE_SUCCESS_TTL_MS,
  GROK_PLAN_USAGE_TIMEOUT_MS,
  createGrokPlanUsageReader,
} from './grok-plan-usage.reader';

const logger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn() } as unknown as Logger;
const target = { providerId: 'grok', ownerRef: { providerId: 'grok' } } as never;
const NOW = Date.parse('2026-12-26T19:00:00Z');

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

/** A run that never answers unless its signal aborts, like a hung CLI. */
const hangingRun = (_command: string, _args: readonly string[], signal: AbortSignal): Promise<string> =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () =>
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
    );
  });

describe('createGrokPlanUsageReader', () => {
  it('maps grok usage --json to one weekly percent window', async () => {
    const run = jest.fn(async () => okPayload());
    const reader = createGrokPlanUsageReader(logger, () => NOW, run);

    const reading = await reader({ target, refresh: true });

    expect(run).toHaveBeenCalledWith('grok', ['usage', '--json'], expect.any(AbortSignal));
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

  it('keeps 100% visible but marks paid overage as not blocking', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () =>
      okPayload({ usedPercent: 100 }),
    );

    const [window] = (await reader({ target, refresh: true })).windows;
    expect(window).toMatchObject({ used: { kind: 'percent', percent: 100 }, overageAllowed: true });
  });

  it('treats an absent mode as not blocking (overageAllowed is set)', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () =>
      okPayload({ usedPercent: 100, payAsYouGo: undefined }),
    );

    const [window] = (await reader({ target, refresh: true })).windows;
    expect(window?.overageAllowed).toBe(true);
  });

  it('keeps a past reset as a past reset (the window is not marked as blocking)', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () =>
      okPayload({ resetsAt: '2026-12-01T00:00:00Z' }),
    );

    const [window] = (await reader({ target, refresh: true })).windows;
    expect(window?.resetsAt).toBe(Date.parse('2026-12-01T00:00:00Z'));
    expect(window?.resetsAt).toBeLessThan(NOW);
  });

  it('caches a success per account, so two sessions run the command once', async () => {
    const run = jest.fn(async () => okPayload());
    const reader = createGrokPlanUsageReader(logger, () => NOW, run);

    await reader({ target, refresh: true });
    await reader({ target: { ...(target as object), cliSessionId: 'session1' } as never, refresh: false });

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('shares one in-flight command between concurrent callers', async () => {
    const run = jest.fn(async () => okPayload());
    const reader = createGrokPlanUsageReader(logger, () => NOW, run);

    await Promise.all([reader({ target, refresh: true }), reader({ target, refresh: true })]);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('expires a success after its TTL', async () => {
    let at = NOW;
    const run = jest.fn(async () => okPayload());
    const reader = createGrokPlanUsageReader(logger, () => at, run);

    await reader({ target, refresh: true });
    at += GROK_PLAN_USAGE_SUCCESS_TTL_MS + 1;
    await reader({ target, refresh: true });

    expect(run).toHaveBeenCalledTimes(2);
  });

  it('caches a failure briefly, then runs the command again', async () => {
    let at = NOW;
    const run = jest.fn(async () => {
      throw Object.assign(new Error('exit 1'), { code: 1 });
    });
    const reader = createGrokPlanUsageReader(logger, () => at, run);

    await reader({ target, refresh: true });
    await reader({ target, refresh: true });
    expect(run).toHaveBeenCalledTimes(1);

    at += GROK_PLAN_USAGE_FAILURE_TTL_MS + 1;
    await reader({ target, refresh: true });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('maps a timeout to cli-timeout', async () => {
    jest.useFakeTimers();
    try {
      const reader = createGrokPlanUsageReader(logger, () => NOW, hangingRun);
      const pending = reader({ target, refresh: true });
      await jest.advanceTimersByTimeAsync(GROK_PLAN_USAGE_TIMEOUT_MS + 1);

      await expect(pending).resolves.toMatchObject({
        status: 'service-unavailable',
        statusReason: 'cli-timeout',
        windows: [],
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects a call whose signal is already aborted', async () => {
    const run = jest.fn(async () => okPayload());
    const reader = createGrokPlanUsageReader(logger, () => NOW, run);
    const controller = new AbortController();
    controller.abort();

    await expect(reader({ target, refresh: true, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('maps a missing binary (ENOENT) to cli-not-found', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () => {
      throw Object.assign(new Error('spawn grok ENOENT'), { code: 'ENOENT' });
    });

    await expect(reader({ target, refresh: true })).resolves.toMatchObject({
      statusReason: 'cli-not-found',
    });
  });

  it('maps a Windows cmd.exe "not recognized" exit to cli-not-found', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () => {
      throw Object.assign(new Error('Command failed'), {
        code: 1,
        stderr: "'grok' is not recognized as an internal or external command",
      });
    });

    await expect(reader({ target, refresh: true })).resolves.toMatchObject({
      statusReason: 'cli-not-found',
    });
  });

  it('maps a logged-out status to cli-not-signed-in', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () =>
      JSON.stringify({ status: 'not_authenticated' }),
    );

    await expect(reader({ target, refresh: true })).resolves.toMatchObject({
      statusReason: 'cli-not-signed-in',
    });
  });

  it('maps a non-zero exit to cli-exit-error', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () => {
      throw Object.assign(new Error('exit 1'), { code: 1 });
    });

    await expect(reader({ target, refresh: true })).resolves.toMatchObject({
      statusReason: 'cli-exit-error',
    });
  });

  it('reports cli-exit-error for a non-ok status even without the usage fields', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () =>
      JSON.stringify({ status: 'error' }),
    );

    await expect(reader({ target, refresh: true })).resolves.toMatchObject({
      statusReason: 'cli-exit-error',
    });
  });

  it('rejects a negative percent instead of showing it as free room', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () =>
      okPayload({ usedPercent: -5 }),
    );

    await expect(reader({ target, refresh: true })).resolves.toMatchObject({
      statusReason: 'cli-parse-failed',
      windows: [],
    });
  });

  it('accepts a null payAsYouGo without rejecting the reading', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () =>
      okPayload({ payAsYouGo: null }),
    );

    const reading = await reader({ target, refresh: true });
    expect(reading.status).toBe('available');
    expect(reading.windows[0]?.overageAllowed).toBe(true);
  });

  it('rejects an unknown period instead of labelling it weekly', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () =>
      JSON.stringify({ status: 'ok', period: 'daily', usedPercent: 10 }),
    );

    await expect(reader({ target, refresh: true })).resolves.toMatchObject({
      statusReason: 'cli-parse-failed',
      windows: [],
    });
  });

  it('reports cli-parse-failed on output that is not JSON', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () => 'not json');

    await expect(reader({ target, refresh: true })).resolves.toMatchObject({
      status: 'service-unavailable',
      statusReason: 'cli-parse-failed',
    });
  });
});
