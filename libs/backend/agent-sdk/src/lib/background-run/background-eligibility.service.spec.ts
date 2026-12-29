import {
  BACKGROUND_ROLE_CELLS,
  PROVIDER_SESSION_PROVIDER_IDS,
  TEST_BACKGROUND_ADMISSION_AGREEMENT,
  decideBackgroundAdmission,
  decideRoleAdmission,
  providerRuntimeFor,
  type BackgroundHostFacts,
  type BackgroundRole,
  type BackgroundRoleMatrix,
  type NormalizedProviderFacts,
} from '@ptah-extension/shared';
import {
  BackgroundEligibilityService,
  type BackgroundEligibilityFactsPort,
  type BackgroundEligibilityTargetPort,
  type BackgroundProviderFactsInput,
} from './background-eligibility.service';
import { BackgroundNativeRunnerRegistry } from './background-native-runner-registry';
import type {
  BackgroundNativeRunnerAvailability,
  BackgroundNativeRunnerKind,
} from './background-run.types';

const agreement = TEST_BACKGROUND_ADMISSION_AGREEMENT;
const ready: BackgroundProviderFactsInput = {
  connection: 'connected',
  authenticated: true,
  stale: false,
};

function harness(matrix?: BackgroundRoleMatrix) {
  const registry = new BackgroundNativeRunnerRegistry({ warn: jest.fn() });
  const readProviderFacts = jest.fn<
    ReturnType<BackgroundEligibilityFactsPort['readProviderFacts']>,
    Parameters<BackgroundEligibilityFactsPort['readProviderFacts']>
  >(async ids => new Map(ids.map(id => [id, ready])));
  const resolveInheritedTarget = jest.fn<
    ReturnType<BackgroundEligibilityTargetPort['resolveInheritedTarget']>,
    Parameters<BackgroundEligibilityTargetPort['resolveInheritedTarget']>
  >(async () => ({
    providerId: 'openai-codex',
    model: 'example-model',
    modelSource: 'workspace',
  }));
  const service = new BackgroundEligibilityService(
    registry, { readProviderFacts }, { resolveInheritedTarget }, matrix,
  );
  return { registry, readProviderFacts, resolveInheritedTarget, service };
}

function nativeRunner(kind: BackgroundNativeRunnerKind, availability: BackgroundNativeRunnerAvailability) {
  return {
    kind,
    availability: jest.fn<BackgroundNativeRunnerAvailability, [string]>(() => availability),
    run: jest.fn(),
    shutdown: jest.fn(),
  };
}

describe('BackgroundEligibilityService', () => {
  it('reads live registry presence and availability across calls, including late registration', async () => {
    const { service, registry } = harness();
    const providerId = agreement.providers.codex;
    expect(await service.decideCell('setup-tools', providerId)).toMatchObject({
      dispatchable: false,
      cause: 'unsupported-on-host',
    });
    expect(await service.decideCell('setup-tools', agreement.providers.sdk)).toMatchObject({
      dispatchable: true,
    });
    expect((await service.getEligibility()).cells['setup-tools'][providerId]?.host).toEqual({
      runner: 'absent', availability: 'not-admitted',
    });

    const runner = nativeRunner('codex-app-server', 'not-installed');
    registry.register(runner);
    expect(await service.decideCell('setup-tools', providerId)).toMatchObject({
      dispatchable: false,
      cause: 'not-installed',
    });
    runner.availability.mockReturnValue('available');
    expect(await service.decideCell('setup-tools', providerId)).toMatchObject({ dispatchable: true });
    expect((await service.getEligibility()).cells['setup-tools'][providerId]?.host).toEqual({
      runner: 'present', availability: 'available',
    });
    registry.unregister(runner.kind);
    expect(await service.decideRole('setup', providerId)).toMatchObject({
      saveable: false,
      cause: 'unsupported-on-host',
    });
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('requires fresh-check evidence for authenticated Kimi and preserves the input report', async () => {
    const { registry, service, readProviderFacts } = harness();
    registry.register(nativeRunner('provider-session', 'available'));
    const kimi = agreement.providers.kimi;
    const copilot = agreement.providers.copilot;
    const optimistic = Object.freeze({ ...ready });
    readProviderFacts.mockResolvedValue(new Map([[kimi, optimistic], [copilot, ready]]));
    expect((await service.getEligibility()).facts).toMatchObject({
      [kimi]: { auth: 'checked-on-open' },
      [copilot]: { auth: 'authenticated' },
    });
    expect((await service.decideCell('setup-tools', kimi)).disclosures).toContain('checked-on-open');
    expect((await service.decideRole('setup', kimi)).disclosures).toContain('checked-on-open');
    expect(optimistic).toEqual(ready);

    readProviderFacts.mockResolvedValueOnce(new Map([
      [kimi, { ...ready, freshnessConfirmed: true }],
    ]));
    expect((await service.getEligibility()).facts[kimi]?.auth).toBe('authenticated');
    readProviderFacts.mockResolvedValueOnce(new Map([
      [kimi, { ...ready, authenticated: false, freshnessConfirmed: false }],
    ]));
    expect((await service.getEligibility()).facts[kimi]?.auth).toBe('signed-out');
  });

  it('reports live ACP availability for deferred providers while the matrix refuses them', async () => {
    const { service, registry } = harness();
    registry.register(nativeRunner('provider-session', 'available'));
    const { cells } = await service.getEligibility();
    for (const id of [agreement.providers.grok, agreement.providers.opencode]) {
      expect(cells['setup-tools'][id]?.host).toEqual({ runner: 'present', availability: 'available' });
      expect(await service.decideCell('setup-tools', id)).toMatchObject({
        dispatchable: false,
        cause: 'deferred-provider',
      });
    }
  });

  it('collects one set of facts per provider and projects inherited targets for the RPC', async () => {
    const { registry, service, readProviderFacts, resolveInheritedTarget } = harness();
    const runner = nativeRunner('provider-session', 'available');
    registry.register(runner);
    resolveInheritedTarget.mockResolvedValueOnce({
      providerId: 'openai-codex', model: '', modelSource: 'runtime-default',
    });
    resolveInheritedTarget.mockResolvedValueOnce(null);
    const signal = new AbortController().signal;
    const workspaceRoot = '/workspace';
    const { cells, facts, roleCells, inherited } = await service.getEligibility(workspaceRoot, signal);

    expect(Object.keys(facts)).toEqual(expect.arrayContaining(['anthropic', 'claude-cli']));
    for (const cell of Object.values(roleCells).flat()) {
      expect(cells[cell]['claude-cli']).toBeDefined();
      expect(cells[cell]['anthropic']).toEqual(cells[cell]['claude-cli']);
    }
    expect(roleCells).toEqual(BACKGROUND_ROLE_CELLS);
    expect(Object.keys(cells)).toEqual(Object.values(roleCells).flat());
    expect(readProviderFacts).toHaveBeenCalledTimes(1);
    expect(readProviderFacts).toHaveBeenCalledWith(Object.keys(facts), workspaceRoot, signal);
    expect(runner.availability.mock.calls.filter(([id]) => id === agreement.providers.kimi)).toHaveLength(1);
    for (const role of Object.keys(roleCells)) {
      expect(resolveInheritedTarget).toHaveBeenCalledWith(role, workspaceRoot, signal);
    }
    const inheritedTarget = { providerId: 'openai-codex', model: 'example-model', modelSource: 'workspace' };
    expect(inherited).toEqual({
      setup: { providerId: 'openai-codex', model: null, modelSource: 'runtime-default' },
      'memory-curator': null,
      enhancement: inheritedTarget,
      intern: inheritedTarget,
      'voice-refiner': inheritedTarget,
    });
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('fails closed when host reads fail and returns only safe status data', async () => {
    const { registry, service, readProviderFacts, resolveInheritedTarget } = harness();
    const runner = nativeRunner('codex-app-server', 'available');
    registry.register(runner);
    readProviderFacts.mockRejectedValue(new Error('private details'));
    resolveInheritedTarget.mockRejectedValue(new Error('private details'));
    const result = await service.getEligibility();
    expect(result.facts['openai-codex']).toEqual({
      connection: 'disconnected', auth: 'signed-out', stale: false,
    });
    expect(await service.decideCell('memory-curator', 'claude-cli')).toMatchObject({
      dispatchable: false, cause: 'disconnected',
    });
    expect(result.inherited).toEqual({
      setup: null, 'memory-curator': null, enhancement: null, intern: null, 'voice-refiner': null,
    });
    expect(await service.decideCell('setup-tools', 'openai-codex')).toMatchObject({
      cause: 'disconnected',
    });

    runner.availability.mockImplementation(() => { throw new Error('private details'); });
    expect(await service.decideCell('setup-tools', 'openai-codex')).toMatchObject({
      cause: 'unsupported-on-host',
    });
  });

  it('checks both Setup cells for a pin and only the requested cell for dispatch', async () => {
    const kimi = agreement.providers.kimi;
    const { registry, service, readProviderFacts } = harness(agreement.mixedSetupMatrix);
    registry.register(nativeRunner('provider-session', 'available'));
    expect(await service.decideRole('setup', kimi)).toMatchObject({
      saveable: false, selectable: false, cause: 'approved-exception', blockingCell: 'setup-tools-off',
    });
    expect(readProviderFacts).toHaveBeenCalledTimes(1);
    expect(await service.decideCell('setup-tools', kimi)).toMatchObject({ dispatchable: true });
    expect(await service.decideCell('setup-tools-off', kimi)).toMatchObject({
      dispatchable: false, cause: 'approved-exception',
    });
  });

  it.each(Object.values(agreement.providers))('agrees with the shared decisions for %s', async providerId => {
    const matrix: BackgroundRoleMatrix = agreement.mixedRoleMatrix;
    const reservedAcpIds: readonly string[] = PROVIDER_SESSION_PROVIDER_IDS;
    const runtime = reservedAcpIds.includes(providerId) ? 'provider-session' : providerRuntimeFor(providerId);
    const { registry, service, readProviderFacts } = harness(matrix);
    const sdkHost = agreement.hosts[0];
    // An absent runner cannot report availability, and the SDK host is intrinsic.
    const hostCases: readonly BackgroundHostFacts[] = runtime === 'claude-sdk'
      ? [sdkHost]
      : agreement.hosts.filter(host => host.runner === 'present' || host.availability === 'not-admitted');

    for (const host of hostCases) {
      if (runtime !== 'claude-sdk') {
        registry.unregister(runtime);
        if (host.runner === 'present') registry.register(nativeRunner(runtime, host.availability));
      }
      for (const auth of agreement.authStates) {
        for (const connection of agreement.connections) {
          for (const stale of agreement.staleStates) {
            const facts: NormalizedProviderFacts = { connection, auth, stale };
            readProviderFacts.mockResolvedValue(new Map([[providerId, {
              connection,
              stale,
              authenticated: auth === 'authenticated',
              freshnessConfirmed: auth === 'authenticated',
              authenticationCheckedOnOpen: auth === 'checked-on-open',
            }]]));
            for (const isSavedPin of agreement.savedPinStates) {
              for (const role of Object.keys(BACKGROUND_ROLE_CELLS) as BackgroundRole[]) {
                const cells = BACKGROUND_ROLE_CELLS[role];
                const roleMatrix = Object.fromEntries(cells.map(cell => [cell, matrix[cell][providerId]]));
                const roleHosts = Object.fromEntries(cells.map(cell => [cell, host]));
                expect(await service.decideRole(role, providerId, { isSavedPin })).toEqual(
                  decideRoleAdmission(role, providerId, roleMatrix, facts, roleHosts, isSavedPin),
                );
                for (const cell of cells) {
                  expect(await service.decideCell(cell, providerId, { isSavedPin })).toEqual(
                    decideBackgroundAdmission({
                      role: cell, providerId, cell: matrix[cell][providerId], host, facts, isSavedPin,
                    }),
                  );
                }
              }
            }
          }
        }
      }
    }
  });
});
