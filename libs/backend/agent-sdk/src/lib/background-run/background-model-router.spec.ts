import 'reflect-metadata';
import {
  TEST_BACKGROUND_ADMISSION_AGREEMENT,
  type BackgroundAdmissionCause,
  type BackgroundRoleMatrix,
} from '@ptah-extension/shared';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { container } from 'tsyringe';
import type { IBackgroundTargetResolver } from '../auth/background-target-resolver.port';
import { registerSdkServices } from '../di/register';
import { SDK_TOKENS } from '../di/tokens';
import { InternalQueryQueueTimeoutError } from '../errors/internal-query-queue-timeout.error';
import { BackgroundEligibilityService } from './background-eligibility.service';
import { BackgroundEligibilityFactsBinding, BackgroundModelRouter } from './background-model-router';
import { BackgroundNativeRunnerRegistry } from './background-native-runner-registry';
import type { BackgroundRunFailure } from './background-run.errors';
import {
  toBackgroundRunResultTarget,
  type BackgroundNativeRunnerAvailability,
  type BackgroundRunRequest,
  type BackgroundRunTarget,
  type IBackgroundModelRunner,
  type IBackgroundNativeRunner,
} from './background-run.types';
import { SdkBackgroundRunner } from './sdk-background-runner';

const agreement = TEST_BACKGROUND_ADMISSION_AGREEMENT;

function request(overrides: Partial<BackgroundRunRequest> = {}): BackgroundRunRequest {
  return {
    role: 'setup',
    providerId: '',
    model: '',
    scope: 'mainAgent',
    workspaceRoot: '/workspace',
    cwd: '/workspace',
    prompt: 'Analyze the workspace.',
    maxCorrections: 0,
    maxToolEvents: 10,
    maxTurns: 2,
    timeoutMs: 10_000,
    signal: new AbortController().signal,
    ...overrides,
    toolPolicy: overrides.toolPolicy ?? 'default',
    ptahMcp: 'off',
  };
}

function target(
  runtime: BackgroundRunTarget['runtime'] = 'codex-app-server',
  providerId: string = agreement.providers.codex,
): BackgroundRunTarget {
  return Object.freeze({
    runtime, providerId, model: 'requested', modelSource: 'workspace',
    authSource: 'inherited-workspace', scope: 'mainAgent',
  });
}

function harness(resolved = target(), matrix?: BackgroundRoleMatrix) {
  const registry = new BackgroundNativeRunnerRegistry({ warn: jest.fn() });
  const resolver: jest.Mocked<IBackgroundTargetResolver> = {
    resolveTarget: jest.fn().mockResolvedValue(resolved),
    resolveSetupTarget: jest.fn(),
    resolveFallbackTarget: jest.fn(),
    resolveWorkspaceTarget: jest.fn(),
    assertTargetDispatchable: jest.fn().mockResolvedValue(undefined),
  };
  const readProviderFacts = jest.fn(async (ids: readonly string[]) => new Map(ids.map(id => [id, {
    connection: 'connected' as const, authenticated: true, stale: false, freshnessConfirmed: true,
  }])));
  const eligibility = new BackgroundEligibilityService(registry, { readProviderFacts }, {
    resolveInheritedTarget: jest.fn().mockResolvedValue(null),
  }, matrix);
  const sdk = makeRunner('claude-sdk');
  const router = new BackgroundModelRouter(registry, resolver, eligibility, sdk);
  return { registry, router, resolver, eligibility, sdk, readProviderFacts };
}

function makeRunner<K extends BackgroundRunTarget['runtime']>(kind: K) {
  return {
    kind,
    availability: jest.fn<BackgroundNativeRunnerAvailability, [string]>()
      .mockReturnValue('available'),
    shutdown: jest.fn().mockResolvedValue(undefined),
    run: jest.fn<ReturnType<IBackgroundNativeRunner['run']>, Parameters<IBackgroundNativeRunner['run']>>(
      async (_request, resolved, owner) => ({
        jobId: owner.jobId, runtime: resolved.runtime, text: 'answer',
        target: toBackgroundRunResultTarget(resolved), providerId: 'confirmed-provider',
        model: 'confirmed-model', modelConfirmation: 'base-only', toolCalls: [],
      }),
    ),
  };
}

const runtimes = [
  ['claude-sdk', 'anthropic'],
  ['codex-app-server', agreement.providers.codex],
  ['provider-session', agreement.providers.kimi],
] as const;

describe('BackgroundModelRouter', () => {
  it.each(runtimes)('dispatches %s with the frozen target and one owner', async (runtime, providerId) => {
    const resolved = target(runtime, providerId);
    const { registry, router, resolver, readProviderFacts, sdk } = harness(resolved);
    const native = runtime === 'claude-sdk' ? undefined : makeRunner(runtime);
    if (native) registry.register(native);
    const input = request();
    const result = await router.run(input);
    const runner = native ?? sdk;
    const [dispatched, frozen, owner] = runner.run.mock.calls[0];
    expect(dispatched).toBe(input);
    expect(frozen).toBe(resolved);
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(resolver.resolveTarget).toHaveBeenCalledTimes(1);
    expect(resolver.resolveTarget).toHaveBeenCalledWith(input, owner.signal);
    expect(owner.signal).not.toBe(input.signal);
    expect(resolver.assertTargetDispatchable.mock.calls[0][0]).toBe(frozen);
    expect(readProviderFacts).toHaveBeenCalledWith(
      [runtime === 'claude-sdk' ? agreement.providers.sdk : providerId], input.workspaceRoot, owner.signal,
    );
    expect(result).toMatchObject({
      jobId: owner.jobId, providerId: 'confirmed-provider', model: 'confirmed-model',
      modelConfirmation: 'base-only', target: { providerId, model: 'requested' },
    });
    await expect(owner.settled).resolves.toBeUndefined();
  });

  it('uses the live registry and never re-resolves a supplied target', async () => {
    const { router, registry, resolver } = harness();
    const resolved = target();
    await expect(router.runResolved(request(), resolved)).rejects.toMatchObject({ cause: 'unsupported-on-host' });
    const runner = makeRunner('codex-app-server');
    registry.register(runner);
    await router.runResolved(request(), resolved);
    expect(runner.run.mock.calls[0][1]).toBe(resolved);
    expect(resolver.resolveTarget).not.toHaveBeenCalled();
  });

  it('preserves the SDK queue-slot timeout code through owner settlement', async () => {
    const resolved = target('claude-sdk', 'anthropic');
    const { registry, resolver, eligibility } = harness(resolved);
    const execute = jest.fn().mockRejectedValue(new InternalQueryQueueTimeoutError(60_000));
    const router = new BackgroundModelRouter(registry, resolver, eligibility, new SdkBackgroundRunner({ execute }));
    await expect(router.runResolved(request({ role: 'memory-curator' }), resolved)).rejects.toMatchObject({
      cause: 'timeout', code: 'queue-slot-timeout', stage: 'start', providerId: 'anthropic',
    });
  });

  it('refuses fallback if authentication drops to checked-on-open on the final facts read', async () => {
    const kimi = agreement.providers.kimi;
    const { registry, router, readProviderFacts, eligibility } = harness();
    const runner = makeRunner('provider-session');
    registry.register(runner);
    const fallback = { ...target('provider-session', kimi), authSource: 'fallback-active' } as const;
    readProviderFacts
      .mockImplementationOnce(async () => new Map([[kimi, {
        connection: 'connected', authenticated: true, stale: false, freshnessConfirmed: true,
      }]]))
      .mockImplementationOnce(async () => new Map([[kimi, {
        connection: 'connected', authenticated: true, stale: false, freshnessConfirmed: false,
      }]]));
    const input = request({ role: 'memory-curator' });
    await expect(router.runWithResolution(input, async signal => {
      const initial = await eligibility.decideCell('memory-curator', kimi, {
        workspaceRoot: input.workspaceRoot, signal,
      });
      expect(initial.dispatchable).toBe(true);
      expect(initial.disclosures).not.toContain('checked-on-open');
      return fallback;
    })).rejects.toMatchObject({ cause: 'auth', providerId: kimi });
    expect(readProviderFacts).toHaveBeenCalledTimes(2);
    expect(readProviderFacts.mock.calls[1]).toEqual(readProviderFacts.mock.calls[0]);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('dispatches an authenticated fallback on one facts read', async () => {
    const { router, sdk, readProviderFacts } = harness();
    const fallback = { ...target('claude-sdk', 'anthropic'), authSource: 'fallback-active' } as const;
    await router.runResolved(request({ role: 'memory-curator' }), fallback);
    expect(readProviderFacts).toHaveBeenCalledTimes(1);
    expect(sdk.run.mock.calls[0][1]).toBe(fallback);
  });

  it('checks quota on the frozen provider before reading admission facts', async () => {
    const { router, resolver, readProviderFacts } = harness();
    const error = Object.assign(new Error('private upstream detail'), {
      name: 'ProviderQuotaError', retryAfterMs: 500,
    });
    resolver.assertTargetDispatchable.mockRejectedValueOnce(error);
    const resolved = target();
    await expect(router.runResolved(request({ providerId: 'different-provider' }), resolved)).rejects.toMatchObject({
      name: 'BackgroundRunError', cause: 'quota', providerId: resolved.providerId, retryAfterMs: 500,
      message: 'Background run provider quota is unavailable.', jobId: expect.any(String),
    });
    expect(resolver.assertTargetDispatchable.mock.calls[0][0]).toBe(resolved);
    expect(readProviderFacts).not.toHaveBeenCalled();
  });

  it('converts resolver auth failures to safe typed errors and settles', async () => {
    const { router, resolver, registry } = harness();
    const open = jest.spyOn(registry, 'openJob');
    resolver.resolveTarget.mockRejectedValueOnce(Object.assign(new Error('private detail'), {
      name: 'ProviderAuthError', providerId: agreement.providers.codex,
    }));
    await expect(router.run(request())).rejects.toMatchObject({
      cause: 'auth', message: 'Background run authentication is unavailable.', jobId: expect.any(String),
      providerId: agreement.providers.codex,
    });
    await expect(open.mock.results[0].value.settled).resolves.toBeUndefined();
  });

  const refusals = {
    'phase-not-shipped': { cause: 'phase-not-shipped' },
    'deferred-provider': { cause: 'deferred-provider' },
    'approved-exception': { cause: 'role-exception' },
    'unsupported-on-host': { cause: 'unsupported-on-host' },
    'not-installed': { cause: 'not-installed' },
    'disconnected': { cause: 'unreachable', code: 'disconnected' },
    'signed-out': { cause: 'auth', code: 'signed-out' },
    'stale-credentials': { cause: 'auth', code: 'stale-credentials' },
  } as const satisfies Record<BackgroundAdmissionCause, Pick<BackgroundRunFailure, 'cause' | 'code'>>;
  const causes = Object.keys(refusals) as BackgroundAdmissionCause[];
  it.each(causes)('preserves the %s refusal', async (cause) => {
    const { router, registry, eligibility } = harness();
    const runner = makeRunner('codex-app-server');
    registry.register(runner);
    jest.spyOn(eligibility, 'decideCell').mockResolvedValueOnce({
      selectable: false, saveable: false, dispatchable: false, cause, reasonKey: cause, disclosures: [],
    });
    await expect(router.run(request())).rejects.toMatchObject(refusals[cause]);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('opens before the resolution callback and cancels a lookup still pending during shutdown', async () => {
    const { registry, router, resolver } = harness();
    const runner = makeRunner('codex-app-server');
    registry.register(runner);
    const open = jest.spyOn(registry, 'openJob');
    let finish!: (resolved: BackgroundRunTarget) => void;
    const lateTarget = new Promise<BackgroundRunTarget>(resolve => { finish = resolve; });
    let entered!: () => void;
    const resolving = new Promise<void>(resolve => { entered = resolve; });
    const input = request();
    const pending = router.runWithResolution(input, signal => {
      expect(open).toHaveBeenCalledTimes(1);
      expect(signal).toBe(open.mock.results[0].value.signal);
      entered();
      return lateTarget;
    });
    await resolving;
    const rejection = expect(pending).rejects.toMatchObject({ cause: 'cancelled', code: 'host-shutting-down' });
    await registry.shutdownAll(1000);
    await rejection;
    finish(target());
    expect(resolver.assertTargetDispatchable).not.toHaveBeenCalled();
    expect(runner.run).not.toHaveBeenCalled();
    await expect(router.run(input)).rejects.toMatchObject({ cause: 'cancelled', code: 'host-shutting-down' });
  });

  it('does no work for a pre-aborted request', async () => {
    const { registry, router, resolver } = harness();
    const open = jest.spyOn(registry, 'openJob');
    await expect(router.run(request({ signal: AbortSignal.abort() }))).rejects.toMatchObject({ cause: 'cancelled' });
    expect(open).not.toHaveBeenCalled();
    expect(resolver.resolveTarget).not.toHaveBeenCalled();
  });

  it('rechecks the requested role even when another role admits the same provider', async () => {
    const { router, registry } = harness(target('provider-session', agreement.providers.kimi), agreement.mixedRoleMatrix);
    const runner = makeRunner('provider-session');
    registry.register(runner);
    await expect(router.run(request({ role: 'setup' }))).resolves.toMatchObject({ text: 'answer' });
    await expect(router.run(request({ role: 'enhancement' }))).rejects.toMatchObject({ cause: 'role-exception' });
    expect(runner.run).toHaveBeenCalledTimes(1);
  });

  it('uses only setup-tools-off on a tools-off Setup step', async () => {
    const { router, registry, eligibility } = harness(
      target('provider-session', agreement.providers.kimi), agreement.mixedSetupMatrix,
    );
    const decide = jest.spyOn(eligibility, 'decideCell');
    const runner = makeRunner('provider-session');
    registry.register(runner);
    await expect(router.run(request())).resolves.toMatchObject({ text: 'answer' });
    decide.mockClear();
    await expect(router.run(request({ toolPolicy: 'none' }))).rejects.toMatchObject({ cause: 'role-exception' });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith('setup-tools-off', agreement.providers.kimi, expect.any(Object));
    expect(runner.run).toHaveBeenCalledTimes(1);
  });

  it('resolves the router before host facts are bound and shares the eligibility service', async () => {
    const child = container.createChildContainer();
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as Logger;
    const { resolver, readProviderFacts } = harness(target('claude-sdk', 'anthropic'));
    child.registerInstance(TOKENS.LOGGER, logger);
    child.registerInstance(TOKENS.CONFIG_MANAGER, { watch: () => ({ dispose: jest.fn() }) });
    child.registerInstance(PLATFORM_TOKENS.SECRET_STORAGE, { onDidChange: () => ({ dispose: jest.fn() }) });
    registerSdkServices(child, logger);
    child.registerInstance(SDK_TOKENS.SDK_BACKGROUND_TARGET_RESOLVER, resolver);
    const execute = jest.fn().mockResolvedValue({
      stream: [], close: jest.fn(),
    });
    child.registerInstance(SDK_TOKENS.SDK_INTERNAL_QUERY_SERVICE, { execute });
    const router = child.resolve<IBackgroundModelRunner>(SDK_TOKENS.SDK_BACKGROUND_MODEL_RUNNER);
    const service = child.resolve(BackgroundEligibilityService);
    const checked = jest.spyOn(service, 'decideCell');
    await expect(router.run(request())).rejects.toMatchObject({ cause: 'unreachable', code: 'disconnected' });

    child.registerInstance(BackgroundEligibilityFactsBinding, new BackgroundEligibilityFactsBinding({ readProviderFacts }));
    await expect(service.decideRole('setup', agreement.providers.sdk)).resolves.toMatchObject({ saveable: true });
    await expect(router.run(request())).resolves.toMatchObject({ runtime: 'claude-sdk' });
    expect(checked).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(child.resolve(BackgroundEligibilityService)).toBe(service);
    expect(readProviderFacts).toHaveBeenCalledWith([agreement.providers.sdk], undefined, undefined);
  });
});
