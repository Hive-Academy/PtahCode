import type { Logger } from '@ptah-extension/vscode-core';
import {
  GROK_PLAN_USAGE_SUCCESS_TTL_MS,
  GROK_PLAN_USAGE_TIMEOUT_MS,
  createGrokPlanUsageReader,
} from './grok-plan-usage.reader';
import { disposeFallbackRuns, type FallbackExecutor } from './fallback-usage.runner';

const logger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn() } as unknown as Logger;
const NOW = Date.parse('2026-12-26T19:00:00Z');

let keySeq = 0;
/** A fresh owner per test: the shared runner caches by owner key across tests. */
const newTarget = () => ({
  providerId: 'grok',
  ownerRef: { providerId: 'grok', key: `grok-test-${++keySeq}` },
}) as never;

type Step = { output: string } | { error: Error & { code?: unknown; stderr?: string } } | 'hang';

/** A fake process executor: each start runs the next scripted step. */
function fakeExecutor(steps: () => Step) {
  const starts: string[][] = [];
  const kills: jest.Mock[] = [];
  const executor: FallbackExecutor = {
    start(executable, args) {
      starts.push([executable, ...args]);
      const step = steps();
      let settle!: (output: string) => void;
      let fail!: (error: unknown) => void;
      const result = new Promise<string>((resolve, reject) => {
        settle = resolve;
        fail = reject;
      });
      const kill = jest.fn(() => fail(Object.assign(new Error('killed'), { code: 'SIGKILL' })));
      kills.push(kill);
      if (step !== 'hang' && 'output' in step) settle(step.output);
      if (step !== 'hang' && 'error' in step) fail(step.error);
      return { result, closed: result.then(() => undefined, () => undefined), kill: () => kill() };
    },
  };
  return { executor, starts, kills };
}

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

/** One reading for one owner, from a single scripted output. */
async function readOnce(output: Step) {
  const { executor, starts } = fakeExecutor(() => output);
  const reader = createGrokPlanUsageReader(logger, () => NOW, executor);
  const reading = await reader({ target: newTarget(), refresh: true });
  return { reading, starts };
}

describe('createGrokPlanUsageReader', () => {
  it('maps grok usage --json to one weekly percent window', async () => {
    const { reading, starts } = await readOnce({ output: okPayload() });

    expect(starts).toHaveLength(1);
    expect(starts[0]?.slice(-2)).toEqual(['usage', '--json']);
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
    const { reading } = await readOnce({ output: okPayload({ usedPercent: 100 }) });
    const [window] = reading.windows;
    expect(window).toMatchObject({ used: { kind: 'percent', percent: 100 }, overageAllowed: true });
  });

  it('treats an absent mode as not blocking (overageAllowed is set)', async () => {
    const { reading } = await readOnce({ output: okPayload({ usedPercent: 100, payAsYouGo: undefined }) });
    expect(reading.windows[0]?.overageAllowed).toBe(true);
  });

  it('accepts a null payAsYouGo without rejecting the reading', async () => {
    const { reading } = await readOnce({ output: okPayload({ payAsYouGo: null }) });
    expect(reading.status).toBe('available');
    expect(reading.windows[0]?.overageAllowed).toBe(true);
  });

  it('keeps a past reset as a past reset', async () => {
    const { reading } = await readOnce({ output: okPayload({ resetsAt: '2026-12-01T00:00:00Z' }) });
    expect(reading.windows[0]?.resetsAt).toBe(Date.parse('2026-12-01T00:00:00Z'));
    expect(reading.windows[0]?.resetsAt).toBeLessThan(NOW);
  });

  it('rejects a negative percent instead of showing it as free room', async () => {
    const { reading } = await readOnce({ output: okPayload({ usedPercent: -5 }) });
    expect(reading).toMatchObject({ statusReason: 'cli-parse-failed', windows: [] });
  });

  it('rejects an unknown period instead of labelling it weekly', async () => {
    const { reading } = await readOnce({
      output: JSON.stringify({ status: 'ok', period: 'daily', usedPercent: 10 }),
    });
    expect(reading).toMatchObject({ statusReason: 'cli-parse-failed', windows: [] });
  });

  it('reports cli-parse-failed on output that is not JSON', async () => {
    const { reading } = await readOnce({ output: 'not json' });
    expect(reading).toMatchObject({ status: 'service-unavailable', statusReason: 'cli-parse-failed' });
  });

  it('maps a logged-out status to cli-not-signed-in', async () => {
    const { reading } = await readOnce({ output: JSON.stringify({ status: 'not_authenticated' }) });
    expect(reading).toMatchObject({ statusReason: 'cli-not-signed-in' });
  });

  it('reports cli-exit-error for a non-ok status even without the usage fields', async () => {
    const { reading } = await readOnce({ output: JSON.stringify({ status: 'error' }) });
    expect(reading).toMatchObject({ statusReason: 'cli-exit-error' });
  });

  it('maps a missing binary (ENOENT) to cli-not-found', async () => {
    const { reading } = await readOnce({ error: Object.assign(new Error('spawn grok ENOENT'), { code: 'ENOENT' }) });
    expect(reading).toMatchObject({ status: 'service-unavailable', statusReason: 'cli-not-found', windows: [] });
  });

  it('maps a non-zero exit to cli-exit-error', async () => {
    const { reading } = await readOnce({ error: Object.assign(new Error('exit 1'), { code: 1 }) });
    expect(reading).toMatchObject({ statusReason: 'cli-exit-error' });
  });

  it('shares one run between two sessions while the success is cached', async () => {
    const { executor, starts } = fakeExecutor(() => ({ output: okPayload() }));
    const reader = createGrokPlanUsageReader(logger, () => NOW, executor);
    const target = newTarget();

    await reader({ target, refresh: true });
    await reader({ target: { ...(target as object), cliSessionId: 'session1' } as never, refresh: false });

    expect(starts).toHaveLength(1);
  });

  it('shares one in-flight run between concurrent callers', async () => {
    const { executor, starts } = fakeExecutor(() => ({ output: okPayload() }));
    const reader = createGrokPlanUsageReader(logger, () => NOW, executor);
    const target = newTarget();

    await Promise.all([reader({ target, refresh: true }), reader({ target, refresh: true })]);

    expect(starts).toHaveLength(1);
  });

  it('runs the command again once the success TTL has passed', async () => {
    let at = NOW;
    const { executor, starts } = fakeExecutor(() => ({ output: okPayload() }));
    const reader = createGrokPlanUsageReader(logger, () => at, executor);
    const target = newTarget();

    await reader({ target, refresh: true });
    at += GROK_PLAN_USAGE_SUCCESS_TTL_MS + 1;
    await reader({ target, refresh: true });

    expect(starts).toHaveLength(2);
  });

  it('does not start the command again at once after a failure', async () => {
    const { executor, starts } = fakeExecutor(() => ({
      error: Object.assign(new Error('exit 1'), { code: 1 }),
    }));
    const reader = createGrokPlanUsageReader(logger, () => NOW, executor);
    const target = newTarget();

    await reader({ target, refresh: true });
    await reader({ target, refresh: true });

    expect(starts).toHaveLength(1);
  });

  it('maps a timeout to cli-timeout and kills the run', async () => {
    jest.useFakeTimers();
    try {
      const { executor, kills } = fakeExecutor(() => 'hang');
      const reader = createGrokPlanUsageReader(logger, () => NOW, executor);
      const pending = reader({ target: newTarget(), refresh: true });
      await jest.advanceTimersByTimeAsync(GROK_PLAN_USAGE_TIMEOUT_MS + 1);

      await expect(pending).resolves.toMatchObject({
        status: 'service-unavailable',
        statusReason: 'cli-timeout',
        windows: [],
      });
      expect(kills[0]).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('kills a hung run when the provider is disposed', async () => {
    const { executor, kills } = fakeExecutor(() => 'hang');
    const reader = createGrokPlanUsageReader(logger, () => NOW, executor);
    const pending = reader({ target: newTarget(), refresh: true });
    await new Promise((resolve) => setImmediate(resolve));

    await disposeFallbackRuns();

    expect(kills[0]).toHaveBeenCalled();
    await expect(pending).resolves.toMatchObject({ status: 'service-unavailable', windows: [] });
  });

  it('rejects a call whose signal is already aborted, without starting the command', async () => {
    const { executor, starts } = fakeExecutor(() => ({ output: okPayload() }));
    const reader = createGrokPlanUsageReader(logger, () => NOW, executor);
    const controller = new AbortController();
    controller.abort();

    await expect(
      reader({ target: newTarget(), refresh: true, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(starts).toHaveLength(0);
  });
});
