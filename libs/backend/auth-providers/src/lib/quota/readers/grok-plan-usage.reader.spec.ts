import type { Logger } from '@ptah-extension/vscode-core';
import { createGrokPlanUsageReader } from './grok-plan-usage.reader';

const logger = { warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn() } as unknown as Logger;
const target = { providerId: 'grok', ownerRef: { providerId: 'grok' } } as never;

const NOW = Date.parse('2026-12-26T19:00:00Z');

describe('createGrokPlanUsageReader', () => {
  it('maps grok usage --json to one weekly percent window', async () => {
    const run = jest.fn(async () =>
      JSON.stringify({
        status: 'ok',
        plan: 'Plus',
        period: 'weekly',
        usedPercent: 67.1,
        resetsAt: '2026-12-31T20:04:10Z',
        payAsYouGo: { mode: 'unlimited', usedCents: 0 },
        partialFailure: null,
      }),
    );
    const reader = createGrokPlanUsageReader(logger, () => NOW, run);

    const reading = await reader({ target, refresh: true });

    expect(run).toHaveBeenCalledWith('grok', ['usage', '--json'], expect.any(AbortSignal));
    expect(reading).toMatchObject({
      status: 'available',
      windowSetEstablished: true,
      fetchedAt: NOW,
    });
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

  it('maps a missing binary to cli-not-found', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () => {
      throw Object.assign(new Error('spawn grok ENOENT'), { code: 'ENOENT' });
    });

    await expect(reader({ target, refresh: true })).resolves.toMatchObject({
      status: 'service-unavailable',
      statusReason: 'cli-not-found',
      windows: [],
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

  it('reports cli-exit-error when the account status is not ok', async () => {
    const reader = createGrokPlanUsageReader(logger, () => NOW, async () =>
      JSON.stringify({ status: 'error', period: 'weekly', usedPercent: 0 }),
    );

    await expect(reader({ target, refresh: true })).resolves.toMatchObject({
      status: 'service-unavailable',
      statusReason: 'cli-exit-error',
    });
  });
});
