import 'reflect-metadata';
import { resolve } from 'node:path';
import type { ClaudeIdleUsageProbe, ClaudeIdleUsageProbeOptions } from '@ptah-extension/agent-sdk';
import type { Logger } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { claudeAccountOwnerKey, quotaOwnerRefFromKey } from '../provider-owner.resolver';
import { createClaudeCliPlanUsageReader } from './claude-cli-plan-usage.reader';
import type { PlanOwnerTarget } from './plan-usage-reader.types';

const ACCOUNT = { email: 'person@example.test', organization: 'Example' };
const TARGET: PlanOwnerTarget = {
  providerId: 'anthropic',
  ownerRef: quotaOwnerRefFromKey(claudeAccountOwnerKey(ACCOUNT)!),
};
const NOW = Date.parse('2026-11-28T12:00:00Z');
const USAGE = {
  subscription_type: 'max',
  rate_limits_available: true,
  rate_limits: { five_hour: { utilization: 25, resets_at: '2026-11-28T15:00:00Z' } },
};

function harness() {
  const probe = jest.fn<Promise<Awaited<ReturnType<ClaudeIdleUsageProbe['probe']>>>, [ClaudeIdleUsageProbeOptions]>(
    async ({ verifyAccount }) => {
      if (!verifyAccount(ACCOUNT as never)) return { status: 'unavailable', reason: 'account-unverified' };
      return { status: 'available', usage: USAGE as never };
    },
  );
  const reader = createClaudeCliPlanUsageReader(createMockLogger() as unknown as Logger, () => ({ probe }), () => NOW);
  return { reader, probe };
}

afterEach(() => jest.restoreAllMocks());

describe('Claude CLI plan usage reader', () => {
  it('maps the probe usage for a verified ambient account', async () => {
    const h = harness();
    await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
      source: 'provider-cli',
      status: 'available',
      fetchedAt: NOW,
      account: { planType: 'max' },
      windows: [{ key: 'five_hour', used: { kind: 'percent', percent: 25 } }],
    });
    expect(h.probe).toHaveBeenCalledWith(expect.objectContaining({ configDir: undefined }));
  });

  it('passes through the port\'s unavailable reason', async () => {
    const h = harness();
    h.probe.mockResolvedValueOnce({ status: 'unavailable', reason: 'cli-timeout' });
    await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
      status: 'service-unavailable', statusReason: 'cli-timeout', windows: [],
    });
  });

  it('marks the owner source invalid on an account mismatch', async () => {
    const h = harness();
    h.probe.mockResolvedValueOnce({ status: 'unavailable', reason: 'account-unverified' });
    await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
      statusReason: 'account-unverified', sourceInvalid: true, windows: [],
    });
  });

  it('degrades cleanly when the probe answers with an unexpected usage shape', async () => {
    const h = harness();
    h.probe.mockResolvedValueOnce({ status: 'available', usage: { unexpected: 'shape' } as never });
    await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
      status: 'service-unavailable', statusReason: 'cli-parse-failed', windows: [],
    });
  });

  it('degrades cleanly when the port throws', async () => {
    const h = harness();
    h.probe.mockRejectedValueOnce(new Error('probe crashed'));
    await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
      status: 'service-unavailable', statusReason: 'cli-unavailable', windows: [],
    });
  });

  it('passes each named and stored account directory to the probe', async () => {
    const h = harness();
    const named = resolve('named-claude');
    const stored = resolve('stored-claude');
    await h.reader({
      target: {
        ...TARGET,
        claudeRoute: { kind: 'named', profileId: 'named', canonicalConfigDir: named } as PlanOwnerTarget['claudeRoute'],
      },
      refresh: true,
    });
    await h.reader({
      target: {
        ...TARGET,
        claudeUsageDir: { kind: 'stored-profile-usage', profileId: 'stored', canonicalConfigDir: stored },
      },
      refresh: true,
    });
    await h.reader({ target: TARGET, refresh: true });
    const configDirs = h.probe.mock.calls.map(([options]) => options.configDir);
    expect(configDirs).toEqual([named, stored, undefined]);
  });

  it('rejects a missing named directory before calling the probe', async () => {
    const h = harness();
    const target = {
      ...TARGET,
      claudeRoute: { kind: 'named', canonicalConfigDir: '' } as PlanOwnerTarget['claudeRoute'],
    };
    await expect(h.reader({ target, refresh: false })).resolves.toMatchObject({
      statusReason: 'account-unverified', sourceInvalid: true,
    });
    expect(h.probe).not.toHaveBeenCalled();
  });

  it('rejects a named route and stored directory that disagree', async () => {
    const h = harness();
    const target: PlanOwnerTarget = {
      ...TARGET,
      claudeRoute: { kind: 'named', profileId: 'a', canonicalConfigDir: resolve('a') } as PlanOwnerTarget['claudeRoute'],
      claudeUsageDir: { kind: 'stored-profile-usage', profileId: 'b', canonicalConfigDir: resolve('b') },
    };
    await expect(h.reader({ target, refresh: false })).resolves.toMatchObject({
      statusReason: 'account-unverified', sourceInvalid: true,
    });
    expect(h.probe).not.toHaveBeenCalled();
  });
});
