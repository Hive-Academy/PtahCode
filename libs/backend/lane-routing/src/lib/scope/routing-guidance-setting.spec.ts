import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import { RoutingGuidanceSetting } from './routing-guidance-setting';
import { BurnRatePenaltySetting, LaneHealthBreakerSetting } from './routing-toggle-settings';

const logger: LaneRoutingLogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};

function workspace(values: Record<string, unknown>): IWorkspaceProvider {
  return {
    getConfiguration: jest.fn((_section: string, key: string) => values[key]),
    getWorkspaceRoot: jest.fn(() => '/repo'),
  } as unknown as IWorkspaceProvider;
}

const overlay = (overrides: unknown) => ({
  read: jest.fn().mockResolvedValue({ overrides, diagnostics: [] }),
});

describe('RoutingGuidanceSetting', () => {
  it('returns sanitised global guidance', async () => {
    const setting = new RoutingGuidanceSetting(
      workspace({ 'agentOrchestration.routingGuidance': 'prefer\u0000 cheap\nlanes' }),
      logger,
    );
    expect(await setting.read()).toBe('prefer cheap lanes');
  });

  it('lets the workspace value replace the global one', async () => {
    const setting = new RoutingGuidanceSetting(
      workspace({ 'agentOrchestration.routingGuidance': 'global' }),
      logger,
      overlay({ version: 1, routingGuidance: 'workspace' }),
    );
    expect(await setting.read()).toBe('workspace');
  });

  it('returns an empty string for a non-string setting or a throwing read', async () => {
    expect(await new RoutingGuidanceSetting(workspace({ 'agentOrchestration.routingGuidance': 5 }), logger).read()).toBe('');
    const throwing = {
      getConfiguration: () => { throw new TypeError('x'); },
      getWorkspaceRoot: () => '/repo',
    } as unknown as IWorkspaceProvider;
    expect(await new RoutingGuidanceSetting(throwing, logger).read()).toBe('');
  });
});

describe('BurnRatePenaltySetting', () => {
  it('defaults on and reads the global value', async () => {
    expect(await new BurnRatePenaltySetting(workspace({}), logger).isEnabled()).toBe(true);
    expect(
      await new BurnRatePenaltySetting(workspace({ 'agentOrchestration.burnRatePenalty': false }), logger).isEnabled(),
    ).toBe(false);
  });

  it('lets the workspace overlay win over the global value', async () => {
    const setting = new BurnRatePenaltySetting(
      workspace({ 'agentOrchestration.burnRatePenalty': true }),
      logger,
      overlay({ version: 1, burnRatePenalty: false }),
    );
    expect(await setting.isEnabled()).toBe(false);
  });

  it('falls back to the global value when the overlay has no key or the reader throws', async () => {
    const ws = workspace({ 'agentOrchestration.burnRatePenalty': false });
    expect(await new BurnRatePenaltySetting(ws, logger, overlay({ version: 1 })).isEnabled()).toBe(false);
    const failing = { read: jest.fn().mockRejectedValue(new Error('x')) };
    expect(await new BurnRatePenaltySetting(ws, logger, failing).isEnabled()).toBe(false);
  });
});

describe('LaneHealthBreakerSetting', () => {
  it('defaults on and is off only when explicitly false', () => {
    expect(new LaneHealthBreakerSetting(workspace({}), logger).isEnabled()).toBe(true);
    expect(
      new LaneHealthBreakerSetting(workspace({ 'agentOrchestration.laneHealthBreaker': false }), logger).isEnabled(),
    ).toBe(false);
  });
});
