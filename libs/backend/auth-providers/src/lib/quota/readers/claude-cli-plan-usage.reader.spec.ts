import 'reflect-metadata';
import { resolve } from 'node:path';
import type { query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk' with { 'resolution-mode': 'import' };
import type { Logger } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { claudeAccountOwnerKey, quotaOwnerRefFromKey } from '../provider-owner.resolver';
import { CLAUDE_CLI_USAGE_TIMEOUT_MS, createClaudeCliPlanUsageReader } from './claude-cli-plan-usage.reader';
import type { PlanOwnerTarget } from './plan-usage-reader.types';

const ACCOUNT = { email: 'person@example.test', organization: 'Example' };
const TARGET: PlanOwnerTarget = {
  providerId: 'anthropic',
  ownerRef: quotaOwnerRefFromKey(claudeAccountOwnerKey(ACCOUNT)!),
};
const NOW = Date.parse('2026-11-28T12:00:00Z');
const RESULT = { type: 'result', subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0 };

function harness() {
  const accountInfo = jest.fn().mockResolvedValue(ACCOUNT);
  const supportedCommands = jest.fn().mockResolvedValue([{ name: 'usage', builtin: true }]);
  const usage = jest.fn().mockResolvedValue({
    subscription_type: 'max',
    rate_limits_available: true,
    rate_limits: { five_hour: { utilization: 25, resets_at: '2026-11-28T15:00:00Z' } },
  });
  const message = jest.fn();
  const close = jest.fn();
  const result = jest.fn().mockResolvedValue(RESULT);
  const startQuery = jest.fn(({ prompt }: Parameters<typeof query>[0]): ReturnType<typeof query> => {
    const input = (prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();
    const first = input.next();
    void first.then(({ value, done }) => { if (!done) message(value.message.content); });
    return {
      accountInfo,
      supportedCommands,
      close,
      next: async () => {
        const { done } = await first;
        return done ? { done } : { done, value: await result() };
      },
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: usage,
    } as unknown as ReturnType<typeof query>;
  });
  const load = jest.fn().mockResolvedValue(startQuery);
  const reader = createClaudeCliPlanUsageReader(createMockLogger() as unknown as Logger, load, () => NOW);
  return { reader, load, startQuery, accountInfo, supportedCommands, usage, message, close, result };
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('Claude CLI plan usage reader', () => {
  it('maps SDK usage after a verified zero-turn command', async () => {
    const h = harness();
    await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
      source: 'provider-cli',
      status: 'available',
      fetchedAt: NOW,
      account: { planType: 'max' },
      windows: [{ key: 'five_hour', used: { kind: 'percent', percent: 25 } }],
    });
    expect(h.message.mock.calls).toEqual([['/usage']]);
    expect(h.startQuery.mock.calls[0]?.[0].options).toMatchObject({
      maxTurns: 0, persistSession: false, settingSources: [], strictMcpConfig: true,
    });
    expect(h.usage).toHaveBeenCalledWith({ skipBehaviors: true });
    expect(h.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    { num_turns: 1 },
    { num_turns: undefined },
    { total_cost_usd: 0.01 },
  ])('rejects a result without zero-turn and zero-cost proof (%p)', async (fields) => {
    const h = harness();
    h.result.mockResolvedValue({ ...RESULT, ...fields });
    await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
      status: 'service-unavailable', statusReason: 'cli-parse-failed', windows: [],
    });
    expect(h.usage).not.toHaveBeenCalled();
    expect(h.close).toHaveBeenCalledTimes(1);
    if (fields.num_turns !== undefined || fields.total_cost_usd) {
      await h.reader({ target: TARGET, refresh: true });
      expect(h.startQuery).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses a /usage command that the SDK does not identify as built-in', async () => {
    const h = harness();
    h.supportedCommands.mockResolvedValue([{ name: 'usage' }]);
    await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
      statusReason: 'cli-unavailable', windows: [],
    });
    expect(h.message).not.toHaveBeenCalled();
    expect(h.usage).not.toHaveBeenCalled();
  });

  it('verifies the SDK login before admitting a command', async () => {
    const h = harness();
    h.accountInfo.mockResolvedValue({ email: 'other@example.test' });
    await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
      statusReason: 'account-unverified', sourceInvalid: true, windows: [],
    });
    expect(h.message).not.toHaveBeenCalled();
  });

  it('closes the subprocess when it exceeds the deadline', async () => {
    jest.useFakeTimers();
    const h = harness();
    h.usage.mockReturnValue(new Promise(() => undefined));
    const pending = h.reader({ target: TARGET, refresh: false });
    await jest.advanceTimersByTimeAsync(CLAUDE_CLI_USAGE_TIMEOUT_MS);
    await expect(pending).resolves.toMatchObject({
      statusReason: 'cli-timeout', windows: [],
    });
    expect(h.usage).toHaveBeenCalledTimes(1);
    expect(h.close).toHaveBeenCalledTimes(1);
    expect(h.startQuery.mock.calls[0]?.[0].options?.abortController?.signal.aborted).toBe(true);
  });

  it('does not spawn after the SDK load exceeds the deadline', async () => {
    jest.useFakeTimers();
    const h = harness();
    h.load.mockImplementation(() => new Promise((done) => {
      setTimeout(() => done(h.startQuery), CLAUDE_CLI_USAGE_TIMEOUT_MS + 1);
    }));
    const pending = h.reader({ target: TARGET, refresh: false });
    await jest.advanceTimersByTimeAsync(CLAUDE_CLI_USAGE_TIMEOUT_MS + 1);
    await expect(pending).resolves.toMatchObject({ statusReason: 'cli-timeout' });
    expect(h.startQuery).not.toHaveBeenCalled();
  });

  it('passes each named and stored account directory to its subprocess', async () => {
    const h = harness();
    const ambient = resolve('ambient-claude');
    const named = resolve('named-claude');
    const stored = resolve('stored-claude');
    jest.replaceProperty(process, 'env', {
      PATH: process.env['PATH'],
      CLAUDE_CONFIG_DIR: ambient,
      ANTHROPIC_API_KEY: 'fixture-key',
      CLAUDE_CODE_OAUTH_TOKEN: 'fixture-token',
    });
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
    const envs = h.startQuery.mock.calls.map(([params]) => params.options?.env);
    expect(envs.map((env) => env?.['CLAUDE_CONFIG_DIR'])).toEqual([named, stored, ambient]);
    for (const env of envs) {
      expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
      expect(env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
    }
    expect(process.env['CLAUDE_CONFIG_DIR']).toBe(ambient);
  });

  it('rejects a missing named directory before launching Claude', async () => {
    const h = harness();
    const target = {
      ...TARGET,
      claudeRoute: { kind: 'named', canonicalConfigDir: '' } as PlanOwnerTarget['claudeRoute'],
    };
    await expect(h.reader({ target, refresh: false })).resolves.toMatchObject({
      statusReason: 'account-unverified', sourceInvalid: true,
    });
    expect(h.load).not.toHaveBeenCalled();
  });

  describe('experimental usage control request (may change or disappear across SDK releases)', () => {
    it('degrades cleanly when the SDK build has no usage control method', async () => {
      const h = harness();
      h.startQuery.mockImplementationOnce((params) => {
        const { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: _omitted, ...rest } =
          h.startQuery.getMockImplementation()!(params) as ReturnType<typeof query>;
        return rest as ReturnType<typeof query>;
      });
      await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
        status: 'service-unavailable', statusReason: 'cli-unavailable', windows: [],
      });
      expect(h.message).not.toHaveBeenCalled();
      expect(h.close).toHaveBeenCalledTimes(1);
    });

    it('degrades cleanly when the usage control request rejects', async () => {
      const h = harness();
      h.usage.mockRejectedValue(new Error('control request removed'));
      await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
        status: 'service-unavailable', statusReason: 'cli-unavailable', windows: [],
      });
      expect(h.close).toHaveBeenCalledTimes(1);
    });

    it('degrades cleanly when the usage control request returns an unexpected shape', async () => {
      const h = harness();
      h.usage.mockResolvedValue({ unexpected: 'shape' });
      await expect(h.reader({ target: TARGET, refresh: false })).resolves.toMatchObject({
        status: 'service-unavailable', statusReason: 'cli-parse-failed', windows: [],
      });
      expect(h.close).toHaveBeenCalledTimes(1);
    });
  });
});
