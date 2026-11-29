import 'reflect-metadata';
import { resolve } from 'node:path';
import type { Logger } from '@ptah-extension/vscode-core';
import type { AccountInfo, Query, QueryFunction, SDKUserMessage } from '../../types/sdk-types/claude-sdk.types';
import type { SdkModuleLoader } from '../sdk-module-loader';
import {
  CLAUDE_IDLE_USAGE_PROBE_TIMEOUT_MS,
  ClaudeIdleUsageProbeService,
} from './claude-idle-usage-probe.service';

function makeLogger(): jest.Mocked<Logger> {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as jest.Mocked<Logger>;
}

const ACCOUNT: AccountInfo = { email: 'person@example.test', organization: 'Example' };
const RESULT = { type: 'result', subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0 };
const ALWAYS_VERIFY = () => true;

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
  const startQuery = jest.fn((params: Parameters<QueryFunction>[0]): Query => {
    const input = (params.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();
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
    } as unknown as Query;
  });
  const getQueryFunction = jest.fn().mockResolvedValue(startQuery);
  const moduleLoader = { getQueryFunction } as unknown as SdkModuleLoader;
  const service = new ClaudeIdleUsageProbeService(makeLogger(), moduleLoader);
  return { service, getQueryFunction, startQuery, accountInfo, supportedCommands, usage, message, close, result };
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('ClaudeIdleUsageProbeService', () => {
  it('returns the raw usage after a verified zero-turn command', async () => {
    const h = harness();
    await expect(h.service.probe({ verifyAccount: ALWAYS_VERIFY })).resolves.toMatchObject({
      status: 'available',
      usage: { subscription_type: 'max' },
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
    { total_cost_usd: undefined },
  ])('rejects a result without zero-turn and zero-cost proof (%p), and disables the probe', async (fields) => {
    const h = harness();
    h.result.mockResolvedValue({ ...RESULT, ...fields });
    await expect(h.service.probe({ verifyAccount: ALWAYS_VERIFY })).resolves.toMatchObject({
      status: 'unavailable', reason: 'cli-unavailable',
    });
    expect(h.usage).not.toHaveBeenCalled();
    expect(h.close).toHaveBeenCalledTimes(1);
    // A value that is not provably zero — including a missing field — disables the
    // probe for the service's lifetime, the same as a confirmed billed turn.
    await expect(h.service.probe({ verifyAccount: ALWAYS_VERIFY })).resolves.toMatchObject({
      status: 'unavailable', reason: 'cli-unavailable',
    });
    expect(h.startQuery).toHaveBeenCalledTimes(1);
  });

  it('refuses a /usage command that the SDK does not identify as built-in', async () => {
    const h = harness();
    h.supportedCommands.mockResolvedValue([{ name: 'usage' }]);
    await expect(h.service.probe({ verifyAccount: ALWAYS_VERIFY })).resolves.toMatchObject({
      status: 'unavailable', reason: 'cli-unavailable',
    });
    expect(h.message).not.toHaveBeenCalled();
    expect(h.usage).not.toHaveBeenCalled();
  });

  it('never admits /usage before verifyAccount approves the reported account', async () => {
    const h = harness();
    const verifyAccount = jest.fn().mockReturnValue(false);
    await expect(h.service.probe({ verifyAccount })).resolves.toMatchObject({
      status: 'unavailable', reason: 'account-unverified',
    });
    expect(verifyAccount).toHaveBeenCalledWith(ACCOUNT);
    expect(h.message).not.toHaveBeenCalled();
  });

  it('closes the subprocess when it exceeds the deadline', async () => {
    jest.useFakeTimers();
    const h = harness();
    h.usage.mockReturnValue(new Promise(() => undefined));
    const pending = h.service.probe({ verifyAccount: ALWAYS_VERIFY });
    await jest.advanceTimersByTimeAsync(CLAUDE_IDLE_USAGE_PROBE_TIMEOUT_MS);
    await expect(pending).resolves.toMatchObject({ status: 'unavailable', reason: 'cli-timeout' });
    expect(h.usage).toHaveBeenCalledTimes(1);
    expect(h.close).toHaveBeenCalledTimes(1);
    expect(h.startQuery.mock.calls[0]?.[0].options?.abortController?.signal.aborted).toBe(true);
  });

  it('does not spawn after the SDK load exceeds the deadline', async () => {
    jest.useFakeTimers();
    const h = harness();
    h.getQueryFunction.mockImplementation(() => new Promise((done) => {
      setTimeout(() => done(h.startQuery), CLAUDE_IDLE_USAGE_PROBE_TIMEOUT_MS + 1);
    }));
    const pending = h.service.probe({ verifyAccount: ALWAYS_VERIFY });
    await jest.advanceTimersByTimeAsync(CLAUDE_IDLE_USAGE_PROBE_TIMEOUT_MS + 1);
    await expect(pending).resolves.toMatchObject({ status: 'unavailable', reason: 'cli-timeout' });
    expect(h.startQuery).not.toHaveBeenCalled();
  });

  it('builds the certified env for a named directory, setting both config-dir keys', async () => {
    const h = harness();
    const configDir = resolve('named-claude');
    await h.service.probe({ configDir, verifyAccount: ALWAYS_VERIFY });
    const env = h.startQuery.mock.calls[0]?.[0].options?.env as Record<string, string>;
    expect(env['CLAUDE_CONFIG_DIR']).toBe(configDir);
    expect(env['CLAUDE_SECURESTORAGE_CONFIG_DIR']).toBe(configDir);
  });

  it('builds the certified env from the ambient login when no directory is given', async () => {
    const h = harness();
    const ambient = resolve('ambient-claude');
    jest.replaceProperty(process, 'env', {
      PATH: process.env['PATH'],
      CLAUDE_CONFIG_DIR: ambient,
      ANTHROPIC_API_KEY: 'fixture-key',
      CLAUDE_CODE_OAUTH_TOKEN: 'fixture-token',
    });
    await h.service.probe({ verifyAccount: ALWAYS_VERIFY });
    const env = h.startQuery.mock.calls[0]?.[0].options?.env as Record<string, string>;
    expect(env['CLAUDE_CONFIG_DIR']).toBe(ambient);
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
  });

  describe('experimental usage control request (may change or disappear across SDK releases)', () => {
    it('degrades cleanly when the SDK build has no usage control method', async () => {
      const h = harness();
      h.startQuery.mockImplementationOnce((params) => {
        const { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: _omitted, ...rest } =
          h.startQuery.getMockImplementation()!(params);
        return rest as Query;
      });
      await expect(h.service.probe({ verifyAccount: ALWAYS_VERIFY })).resolves.toMatchObject({
        status: 'unavailable', reason: 'cli-unavailable',
      });
      expect(h.message).not.toHaveBeenCalled();
      expect(h.close).toHaveBeenCalledTimes(1);
    });

    it('degrades cleanly when the usage control request rejects', async () => {
      const h = harness();
      h.usage.mockRejectedValue(new Error('control request removed'));
      await expect(h.service.probe({ verifyAccount: ALWAYS_VERIFY })).resolves.toMatchObject({
        status: 'unavailable', reason: 'cli-unavailable',
      });
      expect(h.close).toHaveBeenCalledTimes(1);
    });
  });
});
