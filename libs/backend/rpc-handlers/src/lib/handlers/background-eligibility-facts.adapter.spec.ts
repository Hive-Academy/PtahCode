jest.mock('../../../../workspace-intelligence/src/ast/wasm-bundle-dir', () => ({
  BUNDLE_DIR: '',
  resolveWasmPath: (filename: string) => filename,
}));
import 'reflect-metadata';
import {
  BackgroundEligibilityService,
  BackgroundModelRouter,
  BackgroundNativeRunnerRegistry,
  resetSharedAmbientEnvSeedForTests,
  toBackgroundRunResultTarget,
  type BackgroundRunRequest,
  type BackgroundRunTarget,
  type IBackgroundNativeRunner,
  type IBackgroundTargetResolver,
} from '@ptah-extension/agent-sdk';
import { TEST_BACKGROUND_ADMISSION_AGREEMENT } from '@ptah-extension/shared';
import { createProviderSessionAuthStatusProbe } from '../chat/provider-session-host/provider-session-auth-status';
import { ConnectionCheckRecorder } from '../utils/connection-check-recorder';
import { BackgroundEligibilityFactsAdapter } from './background-eligibility-facts.adapter';
import { assertBackgroundPinSaveable } from './background-pin-save-guard';

const agreement = TEST_BACKGROUND_ADMISSION_AGREEMENT;

function makeHarness(freshness?: boolean) {
  const warn = jest.fn();
  const detect = jest.fn(async () => ({ installed: true }));
  const ensureTokensFresh = freshness === undefined ? undefined : jest.fn(async () => freshness);
  const probe = createProviderSessionAuthStatusProbe({
    logger: { warn },
    profiles: [{ profile: 'kimi', signInHint: 'Sign in', lane: { detect, ensureTokensFresh } }],
  });
  const checks = new ConnectionCheckRecorder();
  const secrets = {
    getCredential: jest.fn<Promise<string | undefined>, [string]>(async () => undefined),
    hasProviderKey: jest.fn<Promise<boolean>, [string]>(async () => false),
  };
  const adapter = new BackgroundEligibilityFactsAdapter({
    checks,
    secrets: () => secrets,
    readSession: profile => probe.readEligibility?.(profile),
  });
  const registry = new BackgroundNativeRunnerRegistry({ warn });
  const eligibility = new BackgroundEligibilityService(registry, adapter, {
    resolveInheritedTarget: async () => null,
  }, agreement.mixedSetupMatrix);
  const resolver: IBackgroundTargetResolver = {
    resolveTarget: jest.fn(),
    resolveSetupTarget: jest.fn(),
    resolveFallbackTarget: jest.fn(),
    resolveWorkspaceTarget: jest.fn(),
    assertTargetDispatchable: jest.fn(),
  };
  const run = jest.fn<ReturnType<IBackgroundNativeRunner['run']>, Parameters<IBackgroundNativeRunner['run']>>(
    async (_request, target, owner) => ({
      jobId: owner.jobId, runtime: target.runtime, target: toBackgroundRunResultTarget(target),
      text: 'completed', providerId: target.providerId, model: target.model,
      modelConfirmation: 'exact', toolCalls: [],
    }),
  );
  const router = new BackgroundModelRouter(registry, resolver, eligibility, { run });
  return { adapter, eligibility, registry, router, run, detect, ensureTokensFresh, probe, checks, secrets, warn };
}

function request(toolPolicy: 'default' | 'none' = 'default'): BackgroundRunRequest {
  return {
    role: 'setup', providerId: '', model: '', scope: 'mainAgent',
    workspaceRoot: '/workspace', cwd: '/workspace', prompt: 'Analyze the workspace.',
    maxCorrections: 0, maxToolEvents: 5, maxTurns: 1, timeoutMs: 10_000,
    signal: new AbortController().signal, toolPolicy, ptahMcp: 'off',
  };
}

function target(runtime: BackgroundRunTarget['runtime'], providerId: string): BackgroundRunTarget {
  return {
    runtime, providerId, model: 'selected-model', modelSource: 'workspace',
    authSource: 'inherited-workspace', scope: 'mainAgent',
  };
}

describe('BackgroundEligibilityFactsAdapter', () => {
  const originalKey = process.env['ANTHROPIC_API_KEY'];

  beforeEach(() => {
    delete process.env['ANTHROPIC_API_KEY'];
    resetSharedAmbientEnvSeedForTests();
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env['ANTHROPIC_API_KEY'];
    else process.env['ANTHROPIC_API_KEY'] = originalKey;
    resetSharedAmbientEnvSeedForTests();
  });

  it('admits an ambient-only API key from the startup seed through dispatch', async () => {
    process.env['ANTHROPIC_API_KEY'] = '  sk-ant-env  ';
    resetSharedAmbientEnvSeedForTests();
    const { adapter, router } = makeHarness();
    const facts = await adapter.readProviderFacts(['anthropic']);
    expect(facts.get('anthropic')).toMatchObject({ connection: 'connected', authenticated: true });
    delete process.env['ANTHROPIC_API_KEY'];
    await expect(router.runResolved(request(), target('claude-sdk', 'anthropic')))
      .resolves.toMatchObject({ providerId: 'anthropic' });
  });

  it.each([
    { key: false, cli: true },
    { key: true, cli: false },
    { key: false, cli: false },
    { key: true, cli: true },
  ])('keeps Claude evidence separate for key=$key, CLI=$cli', async ({ key, cli }) => {
    const { adapter, checks, secrets, eligibility } = makeHarness();
    secrets.getCredential.mockResolvedValue(key ? 'stored-key' : undefined);
    checks.complete(checks.begin('claude-cli'), {
      status: cli ? 'verified' : 'failed',
      reason: cli ? null : 'signed-out',
      checkedAt: new Date().toISOString(),
      latencyMs: null,
    });

    const facts = await adapter.readProviderFacts(['anthropic', 'claude-cli']);
    expect(facts.get('anthropic')).toMatchObject({
      connection: key ? 'connected' : 'disconnected', authenticated: key,
    });
    expect(facts.get('claude-cli')?.authenticated).toBe(cli);
    expect(secrets.getCredential).toHaveBeenCalledTimes(1);
    expect(secrets.getCredential).toHaveBeenCalledWith('apiKey');

    const result = await eligibility.getEligibility();
    expect(result.facts['anthropic']?.auth).toBe(key ? 'authenticated' : 'signed-out');
    expect(result.facts['claude-cli']?.auth).toBe(cli ? 'authenticated' : 'checked-on-open');
  });

  it('uses API evidence before consulting the shared Claude matrix at dispatch', async () => {
    const { secrets, checks, router, run } = makeHarness();
    checks.complete(checks.begin('claude-cli'), {
      status: 'verified', reason: null, checkedAt: new Date().toISOString(), latencyMs: null,
    });
    const api = target('claude-sdk', 'anthropic');
    await expect(router.runResolved(request(), api)).rejects.toBeDefined();
    expect(run).not.toHaveBeenCalled();

    secrets.getCredential.mockResolvedValue('stored-key');
    await expect(router.runResolved(request(), api)).resolves.toMatchObject({ providerId: 'anthropic' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('admits a connected Claude SDK target for dispatch and saving', async () => {
    const { checks, eligibility, router, run } = makeHarness();
    checks.complete(checks.begin('claude-cli'), {
      status: 'verified', reason: null, checkedAt: new Date().toISOString(), latencyMs: null,
    });

    const result = await eligibility.getEligibility();
    expect(result.facts[agreement.providers.sdk]).toEqual({
      connection: 'connected', auth: 'authenticated', stale: false,
    });
    await expect(assertBackgroundPinSaveable(eligibility, 'setup', 'claude-cli')).resolves.toBeUndefined();
    await expect(router.runResolved(request(), target('claude-sdk', 'claude-cli')))
      .resolves.toMatchObject({ runtime: 'claude-sdk', providerId: 'claude-cli' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('admits Codex once its native runner is registered', async () => {
    const { checks, eligibility, registry, router, run } = makeHarness();
    const codex = agreement.providers.codex;
    checks.complete(checks.begin(codex), {
      status: 'verified', reason: null, checkedAt: new Date().toISOString(), latencyMs: null,
    });
    const resolved = target('codex-app-server', codex);
    await expect(eligibility.decideRole('setup', codex)).resolves.toMatchObject({
      dispatchable: false, cause: 'unsupported-on-host',
    });
    await expect(router.runResolved(request(), resolved)).rejects.toMatchObject({ cause: 'unsupported-on-host' });
    expect(run).not.toHaveBeenCalled();

    registry.register({ kind: 'codex-app-server', availability: () => 'available', run, shutdown: jest.fn() });
    await expect(router.runResolved(request(), resolved)).resolves.toMatchObject({ runtime: 'codex-app-server' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps the legacy ambient Claude launch available after a historical signed-out check', async () => {
    const { adapter, checks, eligibility, router } = makeHarness();
    checks.complete(checks.begin('claude-cli'), {
      status: 'failed', reason: 'signed-out', checkedAt: new Date().toISOString(), latencyMs: null,
    });
    const facts = await adapter.readProviderFacts(['claude-cli']);
    expect(facts.get('claude-cli')).toMatchObject({
      connection: 'connected', authenticated: false, authenticationCheckedOnOpen: true,
    });
    await expect(assertBackgroundPinSaveable(eligibility, 'setup', 'claude-cli')).resolves.toBeUndefined();
    await expect(router.runResolved(request(), target('claude-sdk', 'claude-cli')))
      .resolves.toMatchObject({ runtime: 'claude-sdk', providerId: 'claude-cli' });
  });

  it.each([
    [undefined, 'checked-on-open'],
    [true, 'authenticated'],
    [false, 'signed-out'],
  ])('projects Kimi freshness %s as %s without probing on read', async (freshness, auth) => {
    const { adapter, eligibility, probe, detect, ensureTokensFresh, warn } = makeHarness(freshness);
    const kimi = agreement.providers.kimi;
    await expect(probe.probe()).resolves.toMatchObject({ kimi: { authenticated: freshness ?? true } });
    const raw = await adapter.readProviderFacts([kimi]);
    expect(raw.get(kimi)?.freshnessConfirmed).toBe(freshness === true ? true : undefined);
    const result = await eligibility.getEligibility();
    expect(result.facts[kimi]?.auth).toBe(auth);
    expect(detect).toHaveBeenCalledTimes(1);
    if (ensureTokensFresh) expect(ensureTokensFresh).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('uses both Setup cells for save admission and the requested cell for dispatch', async () => {
    const { eligibility, registry, router, run } = makeHarness();
    const kimi = agreement.providers.kimi;
    registry.register({ kind: 'provider-session', availability: () => 'available', run, shutdown: jest.fn() });
    await expect(assertBackgroundPinSaveable(eligibility, 'setup', kimi)).rejects.toMatchObject({
      cause: 'approved-exception', blockingCell: 'setup-tools-off',
    });
    const resolved = target('provider-session', kimi);
    await expect(router.runResolved(request(), resolved)).resolves.toMatchObject({ providerId: kimi });
    await expect(router.runResolved(request('none'), resolved)).rejects.toMatchObject({ cause: 'role-exception' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    { saved: false, connection: 'disconnected', checkedOnOpen: undefined },
    { saved: true, connection: 'connected', checkedOnOpen: true },
  ])('reads only the Gemini key slot for gemini-api, saved=$saved', async ({ saved, connection, checkedOnOpen }) => {
    const { adapter, secrets } = makeHarness();
    secrets.hasProviderKey.mockResolvedValue(saved);
    const facts = await adapter.readProviderFacts(['gemini-api']);
    expect(facts.get('gemini-api')).toMatchObject({ connection, authenticated: false });
    expect(facts.get('gemini-api')?.authenticationCheckedOnOpen).toBe(checkedOnOpen);
    expect(secrets.hasProviderKey.mock.calls).toEqual([['antigravity']]);
    expect(secrets.getCredential).not.toHaveBeenCalled();
  });

  it.each(['antigravity-cli', 'openai-codex'])('never reads a saved key for %s', async (providerId) => {
    const { adapter, secrets } = makeHarness();
    secrets.hasProviderKey.mockResolvedValue(true);
    await adapter.readProviderFacts([providerId]);
    expect(secrets.hasProviderKey).not.toHaveBeenCalled();
    expect(secrets.getCredential).not.toHaveBeenCalled();
  });

  it('isolates unreadable facts and reads keys for requested providers only', async () => {
    const { adapter, secrets, warn } = makeHarness();
    secrets.hasProviderKey.mockRejectedValueOnce(new Error('private provider failure'));
    const facts = await adapter.readProviderFacts(['requesty', 'requesty', agreement.providers.codex]);
    expect(secrets.hasProviderKey.mock.calls).toEqual([['requesty']]);
    expect(facts.get('requesty')).toEqual({ connection: 'disconnected', authenticated: false, stale: false });
    expect(facts.get(agreement.providers.codex)?.authenticationCheckedOnOpen).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });
});
