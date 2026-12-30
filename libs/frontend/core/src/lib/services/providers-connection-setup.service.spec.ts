import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  AuthVerifyDraftConnectionResult,
  CodexLoginState,
  ConfigGetScopesResult,
  RpcMethodName,
  SettingScope,
} from '@ptah-extension/shared';
import { AuthStateService } from './auth-state.service';
import { CodexSignInService } from './codex-sign-in.service';
import { ClaudeRpcService, RpcResult } from './claude-rpc.service';
import { EffortStateService } from './effort-state.service';
import { ModelStateService } from './model-state.service';
import { ProvidersCommitService } from './providers-commit.service';
import {
  ProvidersConnectionSetupService,
  type ProvidersConnectionSetupHooks,
} from './providers-connection-setup.service';
import type {
  ProvidersConnection,
  ProvidersConnectionDraft,
  ProvidersEditContext,
  ProvidersEffectiveRoute,
  ProvidersSettingsSection,
} from './providers-settings.types';
import { VSCodeService } from './vscode.service';
import { WorkspaceScopeService } from './workspace-scope.service';

const success = <T>(data: T) => new RpcResult(true, data);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}
function probe(
  probeId: string,
  outcome: AuthVerifyDraftConnectionResult['outcome'] = 'verified',
): AuthVerifyDraftConnectionResult {
  return {
    probeId,
    outcome,
    reason: null,
    detail: null,
    latencyMs: 10,
    modelUsed: 'm',
    checkedAt: '2026-09-29T00:00:00Z',
  };
}
const openrouter: ProvidersConnection = {
  id: 'openrouter',
  name: 'OpenRouter',
  hasKey: false,
  configured: false,
  custom: false,
  defaultsResolvable: true,
  authMode: 'apiKey',
  accountLabel: null,
  tokenStale: false,
};

describe('ProvidersConnectionSetupService', () => {
  let service: ProvidersConnectionSetupService;
  let commits: ProvidersCommitService;
  let context: ProvidersEditContext;
  let handlers: Map<
    RpcMethodName,
    (params: unknown) => Promise<RpcResult<unknown>>
  >;
  let call: jest.Mock<
    Promise<RpcResult<unknown>>,
    [RpcMethodName, unknown, unknown?]
  >;
  let connections: ReturnType<
    typeof signal<ProvidersSettingsSection<readonly ProvidersConnection[]>>
  >;
  let targets: readonly SettingScope[];
  let events: string[];
  let hooks: ProvidersConnectionSetupHooks;
  let route: ProvidersSettingsSection<ProvidersEffectiveRoute>;
  let refreshSharedAuth: jest.Mock<Promise<void>, []>;
  const persistedAuthMethod = signal<'apiKey' | 'claudeCli'>('claudeCli');
  const codexStart = jest.fn<Promise<void>, []>(async () => undefined);
  const codexCancel = jest.fn<Promise<void>, []>(async () => undefined);
  const codexState = signal<CodexLoginState | null>(null);

  const methods = () => call.mock.calls.map(([method]) => method);
  const draft = (
    overrides: Partial<ProvidersConnectionDraft> = {},
  ): ProvidersConnectionDraft => ({
    providerId: 'openrouter',
    displayName: 'OpenRouter',
    authMode: 'apiKey',
    customName: null,
    customProtocol: null,
    credential: { kind: 'apiKey', value: 'private-key' },
    baseUrl: null,
    verified: { probeId: 'p1' },
    tiers: { everyday: 'one', complex: 'two', fast: 'three' },
    tierSnapshot: { everyday: 'one', complex: 'two', fast: 'three' },
    editedTiers: [],
    saveTo: 'global',
    activation: 'connect-only',
    ...overrides,
  });

  beforeEach(() => {
    persistedAuthMethod.set('claudeCli');
    events = [];
    targets = ['global', 'app'];
    handlers = new Map<
      RpcMethodName,
      (params: unknown) => Promise<RpcResult<unknown>>
    >([
      [
        'auth:verifyDraftConnection',
        async (params) =>
          success(probe((params as { probeId: string }).probeId)),
      ],
      [
        'auth:cancelDraftVerification',
        async () => success({ cancelled: true }),
      ],
      ['auth:setApiKey', async () => success({ success: true })],
      ['auth:setDirectAnthropicApiKey', async () => success({ success: true })],
      ['auth:saveSettings', async () => success({ success: true })],
    ]);
    call = jest.fn(async (method, params) => {
      const handler = handlers.get(method);
      if (!handler) throw new Error(`Unexpected RPC: ${method}`);
      return handler(params);
    });
    refreshSharedAuth = jest.fn(
      async () => void events.push('refreshAuthStatus'),
    );
    codexStart.mockClear();
    codexCancel.mockClear();
    codexState.set(null);
    TestBed.configureTestingModule({
      providers: [
        WorkspaceScopeService,
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: CodexSignInService,
          useValue: {
            start: codexStart,
            cancel: codexCancel,
            state: codexState.asReadonly(),
          },
        },
        {
          provide: AuthStateService,
          useValue: {
            refreshAuthStatus: refreshSharedAuth,
            persistedAuthMethod: persistedAuthMethod.asReadonly(),
          },
        },
        {
          provide: ModelStateService,
          useValue: { refreshModels: jest.fn(async () => undefined) },
        },
        {
          provide: EffortStateService,
          useValue: { refreshEffort: jest.fn(async () => undefined) },
        },
      ],
    });
    const workspace = TestBed.inject(WorkspaceScopeService);
    workspace.switchTo('/workspace');
    service = TestBed.inject(ProvidersConnectionSetupService);
    commits = TestBed.inject(ProvidersCommitService);
    context = { scopeKey: workspace.scopeKey(), activePath: '/workspace' };
    connections = signal({ status: 'ready', data: [openrouter], error: null });
    route = {
      status: 'ready',
      error: null,
      data: {
        route: 'api-key',
        ready: true,
        blockers: [],
        driverProviderId: 'first',
        resolvedAuthModality: 'api-key',
        resolvedModel: null,
        storedAuthMethodScope: 'global',
        providers: [],
        lastSuccessfulProbeAt: null,
        lastFailedProbeAt: null,
        probedAt: null,
        fromCache: false,
      } as unknown as ProvidersEffectiveRoute,
    };
    const scopes: ProvidersSettingsSection<ConfigGetScopesResult> = {
      status: 'ready',
      data: { activePath: '/workspace', entries: [] },
      error: null,
    };
    hooks = {
      connections: () => connections(),
      writeScopes: () => targets,
      commit: {
        refreshScopes: async () => void events.push('refreshScopes'),
        refresh: async () => void events.push('refresh'),
        scopes: () => scopes,
        sectionsReady: () => true,
      },
      refreshConnections: async () => void events.push('refreshConnections'),
      refreshRoute: async () => void events.push('refreshRoute'),
      route: () => route,
      refreshAuthStatus: jest.fn(),
    };
  });
  afterEach(() => TestBed.resetTestingModule());

  describe('draft verification (one generation for verify, cancel and abort)', () => {
    it('publishes a verified probe for the requested id with the probe timeout', async () => {
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'openrouter',
        authMode: 'apiKey',
        timeoutMs: 60000,
      });
      expect(service.verification()).toMatchObject({
        status: 'ready',
        data: { probeId: 'p1', outcome: 'verified' },
      });
      expect(call).toHaveBeenCalledWith(
        'auth:verifyDraftConnection',
        expect.anything(),
        { timeout: 65000 },
      );
    });

    it('aborts the previous probe on the host and never publishes its late result', async () => {
      const old = deferred<RpcResult<unknown>>();
      handlers.set('auth:verifyDraftConnection', (params) => {
        const id = (params as { probeId: string }).probeId;
        return id === 'old' ? old.promise : Promise.resolve(success(probe(id)));
      });
      const first = service.verifyDraft({
        probeId: 'old',
        providerId: 'a',
        authMode: 'apiKey',
      });
      await service.verifyDraft({
        probeId: 'new',
        providerId: 'b',
        authMode: 'apiKey',
      });
      old.resolve(success(probe('old')));
      await first;
      expect(service.verification().data?.probeId).toBe('new');
      expect(methods()).toEqual([
        'auth:verifyDraftConnection',
        'auth:cancelDraftVerification',
        'auth:verifyDraftConnection',
      ]);
    });

    it('cancels the pending probe first, then ignores its eventual success', async () => {
      const pending = deferred<RpcResult<unknown>>();
      handlers.set('auth:verifyDraftConnection', () => pending.promise);
      const checking = service.verifyDraft({
        probeId: 'c',
        providerId: 'a',
        authMode: 'apiKey',
      });
      await expect(service.cancelVerification()).resolves.toEqual({
        cancelled: true,
      });
      expect(service.verification().status).toBe('unloaded');
      pending.resolve(success(probe('c')));
      await checking;
      expect(service.verification().data).toBeNull();
      expect(call).toHaveBeenCalledWith(
        'auth:cancelDraftVerification',
        { probeId: 'c' },
        undefined,
      );
    });

    it('forwards a cancel for another probe without touching the current one', async () => {
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'openrouter',
        authMode: 'apiKey',
      });
      await service.cancelVerification({ probeId: 'someone-else' });
      expect(service.verification().data?.probeId).toBe('p1');
    });

    it('turns a failed cancel into a section error and a fixed message with no cause', async () => {
      const pending = deferred<RpcResult<unknown>>();
      handlers.set('auth:verifyDraftConnection', () => pending.promise);
      void service.verifyDraft({
        probeId: 'c',
        providerId: 'a',
        authMode: 'apiKey',
      });
      handlers.set('auth:cancelDraftVerification', async () => {
        throw new Error('raw host text sk-secret');
      });
      const error = await service
        .cancelVerification()
        .catch((caught: unknown) => caught);
      expect(error).toEqual(new Error('Could not cancel this check.'));
      expect((error as Error).cause).toBeUndefined();
      expect(service.verification()).toMatchObject({
        status: 'error',
        data: null,
      });
      pending.resolve(success(probe('c')));
    });
  });

  describe('connectProvider', () => {
    it('stores a Claude API connection without changing the main route', async () => {
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'anthropic',
        authMode: 'apiKey',
      });
      call.mockClear();
      await service.connectProvider(
        draft({ providerId: 'anthropic' }),
        context,
        hooks,
      );
      expect(methods()).toEqual(['auth:setDirectAnthropicApiKey']);
      expect(call).toHaveBeenCalledWith(
        'auth:setDirectAnthropicApiKey',
        { apiKey: 'private-key' },
        undefined,
      );
      expect(JSON.stringify(call.mock.calls)).not.toContain('authMethod');
    });

    it('reuses the stored Claude API key without writing it', async () => {
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'anthropic',
        authMode: 'apiKey',
      });
      call.mockClear();
      await service.connectProvider(
        draft({ providerId: 'anthropic', credential: null }),
        context,
        hooks,
      );
      expect(methods()).not.toContain('auth:setDirectAnthropicApiKey');
      expect(methods()).not.toContain('auth:saveSettings');
    });

    it('surfaces a Claude API key write failure without the key', async () => {
      handlers.set('auth:setDirectAnthropicApiKey', async () =>
        success({ success: false, error: 'private-key' }),
      );
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'anthropic',
        authMode: 'apiKey',
      });
      call.mockClear();
      await service.connectProvider(
        draft({ providerId: 'anthropic' }),
        context,
        hooks,
      );
      expect(commits.commit().status).not.toBe('saved');
      expect(JSON.stringify(commits.commit())).not.toContain('private-key');
      expect(methods()).not.toContain('auth:saveSettings');
    });

    it('activates Claude API only after explicit use for main agent', async () => {
      persistedAuthMethod.set('apiKey');
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'anthropic',
        authMode: 'apiKey',
      });
      call.mockClear();
      await service.connectProvider(
        draft({ providerId: 'anthropic', activation: 'use-main-agent' }),
        context,
        hooks,
      );
      expect(methods()).toEqual(['auth:saveSettings']);
      expect(call).toHaveBeenCalledWith(
        'auth:saveSettings',
        expect.objectContaining({ authMethod: 'apiKey' }),
        undefined,
      );
    });
    it('refreshes the active Claude API route when a connect-only draft replaces its key', async () => {
      persistedAuthMethod.set('apiKey');
      if (route.data)
        route = {
          ...route,
          data: { ...route.data, driverProviderId: 'anthropic' },
        };
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'anthropic',
        authMode: 'apiKey',
      });
      call.mockClear();
      await service.connectProvider(
        draft({ providerId: 'anthropic', activation: 'connect-only' }),
        context,
        hooks,
      );
      expect(methods()).toContain('auth:setDirectAnthropicApiKey');
      expect(methods()).not.toContain('auth:saveSettings');
    });

    it('blocks connect-only replacement when the effective route is unavailable', async () => {
      route = {
        status: 'error',
        data: null,
        error: 'Could not load this section. Retry.',
      };
      persistedAuthMethod.set('apiKey');
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'anthropic',
        authMode: 'apiKey',
      });
      call.mockClear();
      await service.connectProvider(
        draft({ providerId: 'anthropic' }),
        context,
        hooks,
      );
      expect(methods()).toEqual([]);
      expect(commits.commit().status).toBe('blocked');
    });

    it('saves a first Claude API key when the loaded main route is genuinely unset', async () => {
      if (route.data)
        route = {
          ...route,
          data: {
            ...route.data,
            route: 'unresolved',
            driverProviderId: null,
            authMethodIsUnset: true,
          },
        };
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'anthropic',
        authMode: 'apiKey',
      });
      call.mockClear();
      await service.connectProvider(
        draft({ providerId: 'anthropic' }),
        context,
        hooks,
      );
      expect(methods()).toEqual(['auth:setDirectAnthropicApiKey']);
      expect(methods()).not.toContain('auth:saveSettings');
      expect(commits.commit().status).toBe('saved');
    });

    it('blocks connect-only replacement when the route is unresolved', async () => {
      if (route.data)
        route = {
          ...route,
          data: { ...route.data, route: 'unresolved', driverProviderId: null },
        };
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'anthropic',
        authMode: 'apiKey',
      });
      call.mockClear();
      await service.connectProvider(
        draft({ providerId: 'anthropic' }),
        context,
        hooks,
      );
      expect(methods()).toEqual([]);
      expect(commits.commit().status).toBe('blocked');
    });

    it('blocks an unverified draft without writing', async () => {
      await expect(
        service.connectProvider(draft(), context, hooks),
      ).resolves.toBe(true);
      expect(commits.commit()).toMatchObject({
        status: 'blocked',
        unsaved: ['Connection'],
      });
      expect(methods()).toEqual([]);
    });

    it('writes the credential through the commit hooks for a verified draft of the same provider', async () => {
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'openrouter',
        authMode: 'apiKey',
      });
      call.mockClear();
      await expect(
        service.connectProvider(
          draft({ activation: 'use-main-agent' }),
          context,
          hooks,
        ),
      ).resolves.toBe(true);
      expect(methods()).toEqual(['auth:setApiKey', 'auth:saveSettings']);
      expect(events).toEqual(['refreshScopes', 'refresh']);
      expect(hooks.refreshAuthStatus).toHaveBeenCalledTimes(1);
      expect(commits.commit()).toMatchObject({
        status: 'saved',
      });
      expect(JSON.stringify(commits.commit())).not.toContain('private-key');
    });

    it('does not accept a probe verified for another provider', async () => {
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'requesty',
        authMode: 'apiKey',
      });
      await service.connectProvider(draft(), context, hooks);
      expect(commits.commit().status).toBe('blocked');
    });

    it('blocks activation when the host cannot write the provider to the chosen target', async () => {
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'openrouter',
        authMode: 'apiKey',
      });
      targets = ['app'];
      call.mockClear();
      await service.connectProvider(
        draft({ activation: 'use-main-agent' }),
        context,
        hooks,
      );
      expect(commits.commit()).toMatchObject({ status: 'blocked' });
      expect(methods()).toEqual([]);
    });
  });

  describe('Claude API key deletion', () => {
    it('blocks deletion while Claude API is the active route without RPCs', async () => {
      persistedAuthMethod.set('apiKey');
      if (route.data)
        route = {
          ...route,
          data: { ...route.data, driverProviderId: 'anthropic' },
        };
      await service.deleteStoredKey('anthropic', context, hooks);
      expect(methods()).toEqual([]);
      expect(commits.commit()).toMatchObject({
        status: 'blocked',
        message:
          'Claude (API) is the main-agent route. Select another main-agent route before you delete this key.',
      });
    });

    it('blocks deletion when the effective route is unavailable', async () => {
      route = {
        status: 'error',
        data: null,
        error: 'Could not load this section. Retry.',
      };
      await service.deleteStoredKey('anthropic', context, hooks);
      expect(methods()).toEqual([]);
      expect(commits.commit().status).toBe('blocked');
    });

    it('deletes through the secret-only RPC on the subscription route', async () => {
      handlers.set('auth:getAuthStatus', async () =>
        success({ hasApiKey: false }),
      );
      await service.deleteStoredKey('anthropic', context, hooks);
      expect(call).toHaveBeenCalledWith(
        'auth:setDirectAnthropicApiKey',
        { apiKey: null },
        undefined,
      );
      expect(methods()).not.toContain('auth:saveSettings');
    });
  });

  describe('activateConnection', () => {
    it.each([
      [
        'openrouter',
        {
          authMethod: 'thirdParty',
          anthropicProviderId: 'openrouter',
          applyTo: 'global',
        },
      ],
      ['anthropic', { authMethod: 'apiKey', applyTo: 'global' }],
      ['claude-cli', { authMethod: 'claudeCli', applyTo: 'global' }],
      // Live test of PR #1462: a provider-session 'cli' entry is routed by
      // id like Codex, never saved as Claude CLI.
      [
        'antigravity-cli',
        {
          authMethod: 'thirdParty',
          anthropicProviderId: 'antigravity-cli',
          applyTo: 'global',
        },
      ],
    ])(
      'activates %s with the native-auth rule',
      async (providerId, expected) => {
        connections.set({
          status: 'ready',
          error: null,
          data: [
            openrouter,
            { ...openrouter, id: 'anthropic' },
            { ...openrouter, id: 'claude-cli', authMode: 'cli' },
            { ...openrouter, id: 'antigravity-cli', authMode: 'cli' },
          ],
        });
        (hooks.refreshAuthStatus as jest.Mock).mockResolvedValueOnce(true);
        await expect(
          service.activateConnection(providerId, 'global', context, hooks),
        ).resolves.toEqual({ started: true, selectionReread: 'ok' });
        expect(call).toHaveBeenCalledWith(
          'auth:saveSettings',
          expected,
          undefined,
        );
        expect(commits.commit().status).toBe('saved');
        expect(hooks.refreshAuthStatus).toHaveBeenCalledTimes(1);
      },
    );

    it('blocks a connection that is not in the loaded catalogue', async () => {
      await expect(
        service.activateConnection('unknown', 'global', context, hooks),
      ).resolves.toEqual({ started: true, selectionReread: 'not-run' });
      expect(commits.commit()).toMatchObject({
        status: 'blocked',
        unsaved: ['Main agent connection'],
      });
      expect(methods()).toEqual([]);
    });

    it('reports a failed auth selection reread after a saved activation', async () => {
      (hooks.refreshAuthStatus as jest.Mock).mockResolvedValueOnce(false);
      await expect(
        service.activateConnection('openrouter', 'global', context, hooks),
      ).resolves.toEqual({ started: true, selectionReread: 'failed' });
      expect(commits.commit().status).toBe('saved');
    });
  });

  describe('performExternalAuth', () => {
    it('delegates Codex sign-in and cancellation to the sign-in service', async () => {
      handlers.set('auth:getAuthStatus', async () =>
        success({ codexAuthenticated: false }),
      );
      await service.performExternalAuth('openai-codex', 'sign-in', hooks);
      expect(codexStart).toHaveBeenCalledTimes(1);
      expect(methods()).toEqual([]);
      expect(service.externalAuth().data?.signInState).toBe('in-flight');
      await service.performExternalAuth(
        'openai-codex',
        'sign-in-cancel',
        hooks,
      );
      expect(codexCancel).toHaveBeenCalledTimes(1);
      expect(service.externalAuth().data?.signInState).toBe('idle');
      expect(methods()).toEqual([]);
    });
    it.each([
      ['succeeded', 'signed-in'],
      ['failed', 'failed'],
      ['cancelled', 'idle'],
    ] as const)(
      'settles Codex %s and rereads after the final state',
      async (status, expected) => {
        await service.performExternalAuth('openai-codex', 'sign-in', hooks);
        expect(events).toEqual([]);
        codexState.set({ attemptId: 'one', mode: 'browser', status });
        TestBed.tick();
        expect(service.externalAuth().data?.signInState).toBe(expected);
        expect(events).toContain('refreshConnections');
        expect(events).toContain('refreshRoute');
      },
    );
    it('maps Codex timeout to failed and ignores a late final after cancel', async () => {
      await service.performExternalAuth('openai-codex', 'sign-in', hooks);
      codexState.set({
        attemptId: 'one',
        mode: 'browser',
        status: 'failed',
        errorCode: 'timeout',
      });
      TestBed.tick();
      expect(service.externalAuth().data?.signInState).toBe('failed');
      await service.performExternalAuth(
        'openai-codex',
        'sign-in-cancel',
        hooks,
      );
      codexState.set({
        attemptId: 'two',
        mode: 'browser',
        status: 'succeeded',
      });
      TestBed.tick();
      expect(service.externalAuth().data?.signInState).toBe('idle');
    });
    it('verifies a Copilot draft through the native status check', async () => {
      const checkedAt = '2026-11-29T00:00:00.000Z';
      handlers.set('auth:checkConnection', async () =>
        success({
          status: 'verified',
          reason: null,
          checkedAt,
          latencyMs: null,
        }),
      );
      await service.verifyDraft({
        providerId: 'copilot-cli',
        authMode: 'cli',
        probeId: 'copilot-check',
      });
      expect(methods()).toEqual(['auth:checkConnection']);
      expect(service.verification().data).toMatchObject({
        probeId: 'copilot-check',
        outcome: 'verified',
        checkedAt,
        modelUsed: null,
      });
    });

    it('lets a deferred ACP sign-in pass setup while it stays Not verified', async () => {
      const checkedAt = '2026-11-29T00:00:00.000Z';
      handlers.set('auth:checkConnection', async () =>
        success({
          status: 'failed',
          reason: 'authentication-deferred',
          checkedAt,
          latencyMs: null,
        }),
      );
      await service.verifyDraft({
        providerId: 'antigravity-cli',
        authMode: 'cli',
        probeId: 'agy-check',
      });
      expect(service.verification().data).toMatchObject({
        probeId: 'agy-check',
        outcome: 'verified',
        authenticationCheckedOnOpen: true,
        reason: null,
        detail: 'Not verified. ACP checks sign-in when a session opens.',
      });
    });

    it.each([
      ['signed-out', 'credential-rejected'],
      ['not-installed', 'unclassified'],
    ] as const)(
      'keeps a %s provider-session check failed',
      async (reason, expected) => {
        handlers.set('auth:checkConnection', async () =>
          success({
            status: 'failed',
            reason,
            checkedAt: '2026-11-29T00:00:00.000Z',
            latencyMs: null,
          }),
        );
        await service.verifyDraft({
          providerId: 'antigravity-cli',
          authMode: 'cli',
          probeId: 'agy-fail',
        });
        const data = service.verification().data;
        expect(data).toMatchObject({ outcome: 'failed', reason: expected });
        expect(data?.authenticationCheckedOnOpen).toBeUndefined();
      },
    );

    it('refreshes Copilot through the host before reading sign-in on Check again', async () => {
      let terminalSignedIn = false;
      let cachedSignedIn = false;
      handlers.set('auth:checkConnection', async () => {
        cachedSignedIn = terminalSignedIn;
        return success({
          status: cachedSignedIn ? 'verified' : 'failed',
          reason: cachedSignedIn ? null : 'signed-out',
          checkedAt: '2026-11-29T00:00:00.000Z',
          latencyMs: null,
        });
      });
      handlers.set('auth:getAuthStatus', async () =>
        success({
          providerSessionStatus: {
            copilot: {
              installed: true,
              authenticated: cachedSignedIn,
              signInHint: 'Run copilot then /login.',
            },
          },
        }),
      );

      terminalSignedIn = true;
      await service.performExternalAuth('copilot-cli', 'cli-check', hooks);
      expect(service.externalAuth().data?.signInState).toBe('signed-in');

      terminalSignedIn = false;
      await service.performExternalAuth('copilot-cli', 'cli-check', hooks);
      expect(service.externalAuth().data?.signInState).toBe('idle');
      expect(methods()).toEqual([
        'auth:checkConnection',
        'auth:getAuthStatus',
        'auth:checkConnection',
        'auth:getAuthStatus',
      ]);
    });

    it('a silent Check again never shows loading and refreshes only once signed in; a user check does', async () => {
      let authenticated = false;
      let release!: () => void;
      handlers.set(
        'auth:getAuthStatus',
        () =>
          new Promise((resolve) => {
            release = () =>
              resolve(
                success({
                  providerSessionStatus: {
                    kimi: {
                      installed: true,
                      authenticated,
                      signInHint: 'Run kimi.',
                    },
                  },
                }),
              );
          }),
      );

      const user = service.performExternalAuth('kimi-cli', 'cli-check', hooks);
      expect(service.externalAuth().status).toBe('loading');
      release();
      await user;
      events.length = 0;

      const silentOut = service.performExternalAuth(
        'kimi-cli',
        'cli-check',
        hooks,
        { silent: true },
      );
      expect(service.externalAuth().status).toBe('ready');
      release();
      await silentOut;
      expect(service.externalAuth().status).toBe('ready');
      expect(service.externalAuth().data?.signInState).toBe('idle');
      expect(events).toEqual([]);

      authenticated = true;
      const silentIn = service.performExternalAuth(
        'kimi-cli',
        'cli-check',
        hooks,
        { silent: true },
      );
      expect(service.externalAuth().status).toBe('ready');
      release();
      await silentIn;
      expect(service.externalAuth().data?.signInState).toBe('signed-in');
      expect(events).toEqual(['refreshConnections', 'refreshRoute']);
    });

    it('a silent poll never supersedes a visible check, before or during it', async () => {
      const releases: Array<() => void> = [];
      handlers.set(
        'auth:getAuthStatus',
        () =>
          new Promise((resolve) => {
            releases.push(() =>
              resolve(
                success({
                  providerSessionStatus: {
                    kimi: {
                      installed: true,
                      authenticated: true,
                      signInHint: 'Run kimi.',
                    },
                  },
                }),
              ),
            );
          }),
      );

      // Silent poll during a visible check joins it: no second host read.
      const visible = service.performExternalAuth(
        'kimi-cli',
        'cli-check',
        hooks,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      await service.performExternalAuth('kimi-cli', 'cli-check', hooks, {
        silent: true,
      });
      expect(releases).toHaveLength(1);
      releases[0]();
      await visible;
      expect(service.externalAuth().status).toBe('ready');
      expect(service.externalAuth().data?.signInState).toBe('signed-in');

      // A visible check started after a silent poll still owns its result when
      // the silent read settles first.
      const silent = service.performExternalAuth(
        'kimi-cli',
        'cli-check',
        hooks,
        { silent: true },
      );
      const later = service.performExternalAuth('kimi-cli', 'cli-check', hooks);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(releases).toHaveLength(3);
      releases[1]();
      await silent;
      releases[2]();
      await later;
      expect(service.externalAuth().status).toBe('ready');
      expect(service.externalAuth().error).toBeNull();
      expect(service.externalAuth().data?.signInState).toBe('signed-in');
    });

    it('explains unsupported actions without calling the host', async () => {
      await service.performExternalAuth('copilot-cli', 'sign-in-cancel', hooks);
      expect(service.externalAuth().data?.message).toContain(
        'cannot cancel external sign-in',
      );
      expect(methods()).toEqual([]);
      expect(events).toEqual([]);
    });

    it('confirms a sign-in from the auth status, then re-reads connections and route', async () => {
      handlers.set('auth:getAuthStatus', async () =>
        success({
          providerSessionStatus: {
            copilot: {
              installed: true,
              authenticated: true,
              signInHint: 'Run copilot then /login.',
            },
          },
        }),
      );
      await service.performExternalAuth('copilot-cli', 'sign-in', hooks);
      expect(methods()).toEqual(['auth:getAuthStatus']);
      expect(service.externalAuth().data).toMatchObject({
        providerId: 'copilot-cli',
        signInState: 'signed-in',
      });
      expect(events).toEqual(['refreshConnections', 'refreshRoute']);
    });

    it.each([
      [
        { installed: true, authenticated: false },
        'idle',
        'Run `agy` once to sign in.',
      ],
      [
        { installed: true, authenticated: true },
        'signed-in',
        'Sign-in detected',
      ],
    ] as const)(
      'checks an Antigravity sign-in from its status row %#, never starting a login',
      async (row, signInState, message) => {
        handlers.set('auth:getAuthStatus', async () =>
          success({
            providerSessionStatus: {
              antigravity: { ...row, signInHint: 'Run `agy` once to sign in.' },
            },
          }),
        );
        await service.performExternalAuth('antigravity-cli', 'sign-in', hooks);
        expect(codexStart).not.toHaveBeenCalled();
        expect(methods()).toEqual(['auth:getAuthStatus']);
        expect(service.externalAuth().data).toMatchObject({
          providerId: 'antigravity-cli',
          signInState,
          cliInstalled: true,
        });
        expect(service.externalAuth().data?.message).toContain(message);
        expect(events).toEqual(['refreshConnections', 'refreshRoute']);
      },
    );

    it('points a Claude CLI login at the native installer, not npm, and runs no RPC', async () => {
      await service.performExternalAuth('claude-cli', 'cli-login', hooks);
      const message = service.externalAuth().data?.message ?? '';
      expect(message).toContain('Run claude in your terminal');
      expect(message).toContain('Install for me');
      expect(message).toContain('native installer');
      expect(message).not.toContain('npm');
      expect(methods()).toEqual([]);
      expect(events).toEqual([]);
    });
  });

  describe('writes for the redesigned surface (Component 7)', () => {
    const endpointEntry = {
      id: 'my-endpoint',
      name: 'Mine',
      baseUrl: 'https://new.example.test',
      lane: 'openai',
      authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
      keyPrefix: '',
      helpUrl: 'https://help.example.test',
      modelsEndpoint: '/v1/models',
      pricing: { inputPerMillion: 1, outputPerMillion: 2 },
    };
    const verified = async (providerId: string, probeId = 'p1') => {
      await service.verifyDraft({ probeId, providerId, authMode: 'apiKey' });
      call.mockClear();
    };
    interface WriteCase {
      readonly name: string;
      readonly setup?: () => Promise<void>;
      readonly run: () => Promise<boolean>;
      readonly write: RpcMethodName;
      readonly ok: unknown;
      readonly rejected: unknown;
      readonly readBack: RpcMethodName;
      readonly matches: unknown;
      readonly mismatches: unknown;
    }
    const cases: WriteCase[] = [
      {
        name: 'deleteStoredKey (provider slot)',
        run: () => service.deleteStoredKey('openrouter', context, hooks),
        write: 'auth:deleteStoredKey',
        ok: { success: true },
        rejected: { success: false, error: 'Could not delete the stored key.' },
        readBack: 'auth:getApiKeyStatus',
        matches: { providers: [{ provider: 'openrouter', hasApiKey: false }] },
        mismatches: {
          providers: [{ provider: 'openrouter', hasApiKey: true }],
        },
      },
      {
        name: 'deleteStoredKey (Anthropic slot)',
        run: () => service.deleteStoredKey('anthropic', context, hooks),
        write: 'auth:setDirectAnthropicApiKey',
        ok: { success: true },
        rejected: { success: false },
        readBack: 'auth:getAuthStatus',
        matches: { hasApiKey: false },
        mismatches: { hasApiKey: true },
      },
      {
        name: 'removeCustomEntry',
        run: () => service.removeCustomEntry('my-endpoint', context, hooks),
        write: 'provider:removeCustomEntry',
        ok: { removed: true },
        rejected: { removed: false },
        readBack: 'provider:listCustomEntries',
        matches: { entries: [] },
        mismatches: { entries: [endpointEntry] },
      },
      {
        name: 'updateCustomEntryFields',
        run: () =>
          service.updateCustomEntryFields(
            'my-endpoint',
            {
              helpUrl: 'https://help.example.test',
              pricing: { inputPerMillion: 1, outputPerMillion: 2 },
            },
            context,
            hooks,
          ),
        write: 'provider:updateCustomEntry',
        ok: { entry: endpointEntry },
        rejected: {},
        readBack: 'provider:listCustomEntries',
        matches: { entries: [endpointEntry] },
        mismatches: {
          entries: [
            {
              ...endpointEntry,
              pricing: { inputPerMillion: 1, outputPerMillion: 3 },
            },
          ],
        },
      },
      {
        name: 'updateCustomEntryEndpoint',
        setup: () => verified('my-endpoint'),
        run: () =>
          service.updateCustomEntryEndpoint(
            'my-endpoint',
            {
              baseUrl: 'https://new.example.test',
              modelsEndpoint: '/v1/models',
            },
            'p1',
            context,
            hooks,
          ),
        write: 'provider:updateCustomEntry',
        ok: { entry: endpointEntry },
        rejected: {},
        readBack: 'provider:listCustomEntries',
        matches: { entries: [endpointEntry] },
        mismatches: { entries: [{ ...endpointEntry, modelsEndpoint: null }] },
      },
      {
        name: 'updateLocalBaseUrl',
        setup: () => verified('ollama'),
        run: () =>
          service.updateLocalBaseUrl(
            'ollama',
            'http://localhost:11434',
            'p1',
            context,
            hooks,
          ),
        write: 'llm:setProviderBaseUrl',
        ok: { success: true },
        rejected: { success: false },
        readBack: 'llm:getProviderBaseUrl',
        matches: { baseUrl: 'http://localhost:11434', defaultBaseUrl: null },
        mismatches: { baseUrl: null, defaultBaseUrl: 'http://localhost:11434' },
      },
    ];
    const outcome = async (
      item: WriteCase,
      write: () => Promise<RpcResult<unknown>>,
      readBack: unknown,
    ) => {
      await item.setup?.();
      handlers.set(item.write, write);
      handlers.set(item.readBack, async () => success(readBack));
      call.mockClear();
      await expect(item.run()).resolves.toBe(true);
      return commits.commit();
    };

    it.each([
      [
        'cleared tier keeps the stored default',
        { sonnet: 'stored-one', opus: 'stored-two', haiku: 'stored-three' },
        '',
        { sonnet: 'stored-one', opus: 'stored-two', haiku: 'stored-three' },
      ],
      [
        'missing defaults come from the draft',
        undefined,
        'edited-one',
        { sonnet: 'edited-one', opus: 'two', haiku: 'three' },
      ],
    ])('%s', async (_label, defaultTiers, everyday, expected) => {
      handlers.set('provider:listCustomEntries', async () =>
        success({ entries: [{ id: 'my-endpoint', defaultTiers }] }),
      );
      handlers.set('provider:updateCustomEntry', async () =>
        success({ entry: {} }),
      );
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'my-endpoint',
        authMode: 'custom',
      });
      await service.connectProvider(
        draft({
          providerId: 'my-endpoint',
          authMode: 'custom',
          customIntent: 'edit',
          customName: 'Renamed',
          customProtocol: 'openai',
          tiers: {
            everyday: everyday as string,
            complex: 'two',
            fast: 'three',
          },
          editedTiers: ['everyday'],
        }),
        context,
        hooks,
      );
      expect(call).toHaveBeenCalledWith(
        'provider:updateCustomEntry',
        {
          id: 'my-endpoint',
          changes: {
            id: 'my-endpoint',
            name: 'Renamed',
            lane: 'openai',
            defaultTiers: expected,
          },
          apiKey: 'private-key',
        },
        undefined,
      );
      expect(commits.commit().status).toBe('saved');
    });

    it('blocks an incomplete tier map with a useful message before any write', async () => {
      handlers.set('provider:listCustomEntries', async () =>
        success({ entries: [{ id: 'my-endpoint' }] }),
      );
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'my-endpoint',
        authMode: 'custom',
      });
      call.mockClear();
      await service.connectProvider(
        draft({
          providerId: 'my-endpoint',
          authMode: 'custom',
          customIntent: 'edit',
          customName: 'Renamed',
          customProtocol: 'openai',
          tiers: { everyday: 'one', complex: '', fast: '' },
          editedTiers: ['everyday'],
        }),
        context,
        hooks,
      );
      expect(commits.commit()).toMatchObject({
        status: 'blocked',
        message:
          'Choose explicit models for all three tiers before saving this custom connection.',
      });
      expect(methods()).toEqual(['provider:listCustomEntries']);
    });

    describe('custom creation ownership', () => {
      const providerId = 'my-endpoint';
      const baseUrl = 'https://custom.example.test';
      const token = Symbol();
      const custom = {
        ...draft(),
        verified: { probeId: 'p1' },
        providerId,
        authMode: 'custom',
        customIntent: 'create',
        customDraftToken: token,
        customName: 'My endpoint',
        customProtocol: 'openai',
        baseUrl,
        credential: { kind: 'apiKey', value: 'invented-key' },
      } satisfies ProvidersConnectionDraft;
      async function verifyAndSave(current: typeof custom) {
        await service.verifyDraft({
          probeId: current.verified.probeId,
          providerId,
          authMode: 'custom',
          baseUrl: current.baseUrl,
          credential: current.credential,
        });
        await service.connectProvider(current, context, hooks);
      }

      beforeEach(() => {
        handlers.set(
          'provider:addCustomEntry',
          async () =>
            new RpcResult(
              false,
              undefined,
              'Key not saved',
              'PERSISTENCE_UNAVAILABLE',
            ),
        );
        handlers.set('provider:updateCustomEntry', async () =>
          success({ entry: {} }),
        );
      });

      it.each([
        ['key', 'invented-replacement', baseUrl],
        ['address', 'invented-key', 'https://corrected.example.test'],
      ])(
        'updates the same entry after correcting the %s and verifying again',
        async (_, value, address) => {
          await verifyAndSave(custom);
          connections.set({
            status: 'ready',
            error: null,
            data: [
              {
                ...openrouter,
                id: providerId,
                custom: true,
                configured: false,
              },
            ],
          });
          await verifyAndSave({
            ...custom,
            verified: { probeId: 'p2' },
            credential: { kind: 'apiKey', value },
            baseUrl: address,
          });
          expect(
            methods().filter((method) => method === 'provider:addCustomEntry'),
          ).toHaveLength(1);
          expect(
            call.mock.calls.filter(
              ([method]) => method === 'provider:updateCustomEntry',
            ),
          ).toEqual([
            [
              'provider:updateCustomEntry',
              expect.objectContaining({
                id: providerId,
                apiKey: value,
                changes: expect.objectContaining({ baseUrl: address }),
              }),
              undefined,
            ],
          ]);
          expect(commits.commit().status).toBe('saved');
        },
      );

      it('does not transfer ownership to another draft even using the same probe', async () => {
        await verifyAndSave(custom);
        handlers.set(
          'provider:addCustomEntry',
          async () => new RpcResult(false, undefined, 'Duplicate'),
        );
        call.mockClear();
        await service.connectProvider(
          { ...custom, customDraftToken: Symbol() },
          context,
          hooks,
        );
        expect(methods()).toContain('provider:addCustomEntry');
        expect(methods()).not.toContain('provider:updateCustomEntry');
      });

      it('only exposes a successful create in its original workspace scope', async () => {
        handlers.set('provider:addCustomEntry', async () =>
          success({ entry: { id: providerId } }),
        );
        await verifyAndSave(custom);
        expect(service.createdCustomId(token)).toBe(providerId);
        TestBed.inject(WorkspaceScopeService).switchTo('/other');
        expect(service.createdCustomId(token)).toBeNull();
      });

      it('does not adopt an entry after a collision on the same draft', async () => {
        handlers.set(
          'provider:addCustomEntry',
          async () => new RpcResult(false, undefined, 'Duplicate'),
        );
        await verifyAndSave(custom);
        expect(service.createdCustomId(token)).toBeNull();
        await service.connectProvider(custom, context, hooks);
        expect(methods()).not.toContain('provider:updateCustomEntry');
      });
    });

    it.each([
      ['a paired device', true, { apiKey: 'new-key' }],
      ['the desktop', false, {}],
    ] as const)(
      'handles the key for a new address from %s',
      async (_name, isRemote, sent) => {
        jest
          .spyOn(TestBed.inject(VSCodeService), 'isRemoteClient', 'get')
          .mockReturnValue(isRemote);
        await verified('my-endpoint');
        handlers.set('provider:updateCustomEntry', async () =>
          success({ entry: endpointEntry }),
        );
        handlers.set('provider:listCustomEntries', async () =>
          success({ entries: [endpointEntry] }),
        );
        call.mockClear();
        const changes = { baseUrl: endpointEntry.baseUrl };
        await service.updateCustomEntryEndpoint(
          'my-endpoint',
          changes,
          'p1',
          context,
          hooks,
          ' new-key ',
        );
        expect(call.mock.calls[0].slice(0, 2)).toEqual([
          'provider:updateCustomEntry',
          { id: 'my-endpoint', changes, ...sent },
        ]);
      },
    );

    it.each([
      ['no path', true, 'https://h.test', 'https://h.test/', 'saved'],
      [
        'port',
        true,
        'https://H.test:443/@a/v1',
        'https://h.test/@a/v1',
        'saved',
      ],
      ['query', true, 'https://h.test/m?v=2', 'https://h.test/m', 'saved'],
      ['other host', true, 'https://h.test', 'https://x.test/', 'failed'],
      ['old path', true, 'https://h.test/v2', 'https://h.test/v1', 'failed'],
      ['hidden', true, 'https://h.test', '(hidden)', 'failed'],
      ['desktop', false, 'https://h.test/m?v=2', 'https://h.test/m', 'failed'],
    ] as const)(
      'compares a saved address with the address that the host shows: %s',
      async (_name, isRemote, typed, shown, status) => {
        jest
          .spyOn(TestBed.inject(VSCodeService), 'isRemoteClient', 'get')
          .mockReturnValue(isRemote);
        handlers.set('provider:updateCustomEntry', async () =>
          success({ entry: endpointEntry }),
        );
        handlers.set('provider:listCustomEntries', async () =>
          success({
            entries: [
              { ...endpointEntry, baseUrl: shown, modelsEndpoint: shown },
            ],
          }),
        );
        await verified('my-endpoint');
        await service.updateCustomEntryEndpoint(
          'my-endpoint',
          { baseUrl: typed, modelsEndpoint: typed },
          'p1',
          context,
          hooks,
          'new-key',
        );
        expect(commits.commit().status).toBe(status);

        handlers.set('llm:setProviderBaseUrl', async () =>
          success({ success: true }),
        );
        handlers.set('llm:getProviderBaseUrl', async () =>
          success({ baseUrl: shown, defaultBaseUrl: null }),
        );
        await verified('ollama');
        await service.updateLocalBaseUrl('ollama', typed, 'p1', context, hooks);
        expect(commits.commit().status).toBe(status);
      },
    );

    describe.each(cases)('$name', (item) => {
      it('is saved when acknowledged and read back', async () => {
        const commit = await outcome(
          item,
          async () => success(item.ok),
          item.matches,
        );
        expect(commit.status).toBe('saved');
        expect(call.mock.calls.map(([method]) => method)).toEqual([
          item.write,
          item.readBack,
        ]);
        expect(events).toEqual(['refreshScopes', 'refresh']);
      });
      it('is not saved, and not read back, when the host rejects it', async () => {
        const commit = await outcome(
          item,
          async () => success(item.rejected),
          item.matches,
        );
        expect(commit).toMatchObject({
          status: 'failed',
          saved: [],
          unconfirmed: [],
        });
        expect(call.mock.calls.map(([method]) => method)).toEqual([item.write]);
        expect(JSON.stringify(commit)).not.toContain('Could not delete');
      });
      it('is unconfirmed, with no host text, when the call fails', async () => {
        const commit = await outcome(
          item,
          async () => new RpcResult(false, undefined, 'raw sk-secret'),
          item.matches,
        );
        expect(commit).toMatchObject({ status: 'unconfirmed', saved: [] });
        expect(JSON.stringify(commit)).not.toContain('sk-secret');
      });
      it('is not saved when the read-back disagrees', async () => {
        const commit = await outcome(
          item,
          async () => success(item.ok),
          item.mismatches,
        );
        expect(commit).toMatchObject({ status: 'failed', saved: [] });
      });
    });

    it('refuses every write while another save is in flight', async () => {
      let release!: () => void;
      const gate = new Promise<void>((done) => (release = done));
      const first = commits.run(
        [
          {
            fields: ['slow'],
            write: async () => {
              await gate;
              return true;
            },
          },
        ],
        context,
        hooks.commit,
      );
      await Promise.resolve();
      await verified('ollama');
      const refused = await Promise.all([
        service.deleteStoredKey('openrouter', context, hooks),
        service.removeCustomEntry('first', context, hooks),
        service.updateCustomEntryFields('x', { helpUrl: '' }, context, hooks),
        service.updateCustomEntryEndpoint(
          'ollama',
          { baseUrl: 'https://x.test' },
          'p1',
          context,
          hooks,
        ),
        service.updateLocalBaseUrl(
          'ollama',
          'http://localhost:1',
          'p1',
          context,
          hooks,
        ),
      ]);
      expect(refused).toEqual([false, false, false, false, false]);
      expect(commits.commit().status).toBe('saving');
      expect(methods()).toEqual([]);
      release();
      await first;
    });

    it('blocks removing the connection that drives the main agent, or when the route is not loaded', async () => {
      await service.removeCustomEntry('first', context, hooks);
      expect(commits.commit()).toMatchObject({
        status: 'blocked',
        message: 'Switch the main agent first.',
        unsaved: ['Custom connection'],
      });
      route = {
        status: 'error',
        data: null,
        error: 'Could not load this section. Retry.',
      };
      await service.removeCustomEntry('my-endpoint', context, hooks);
      expect(commits.commit().status).toBe('blocked');
      expect(methods()).toEqual([]);
    });

    it('maps the host refusal CONNECTION_IN_USE to "Switch the main agent first.", removes nothing and shows no host text (final review M-5)', async () => {
      // The route snapshot names another driver ('first'), so only the host knows this entry runs the main agent.
      handlers.set(
        'provider:removeCustomEntry',
        async () =>
          new RpcResult(
            false,
            undefined,
            'This connection runs the main agent. host-only text',
            'CONNECTION_IN_USE',
          ),
      );
      handlers.set('provider:listCustomEntries', async () =>
        success({ entries: [endpointEntry] }),
      );
      await expect(
        service.removeCustomEntry('my-endpoint', context, hooks),
      ).resolves.toBe(true);
      const commit = commits.commit();
      expect(commit).toMatchObject({
        status: 'blocked',
        message: 'Switch the main agent first.',
        unsaved: ['Custom connection'],
        saved: [],
        unconfirmed: [],
      });
      expect(commit.status).not.toBe('saved');
      // Not removed: no read-back claims it is gone, and the connections are re-read so the entry stays listed.
      expect(methods()).toEqual(['provider:removeCustomEntry']);
      expect(events).toEqual(['refreshScopes', 'refresh']);
      expect(JSON.stringify(commit)).not.toContain('runs the main agent');
      expect(JSON.stringify(commit)).not.toContain('host-only text');
    });

    it('another host error code on remove stays a generic unconfirmed result, not the main-agent block (M-5)', async () => {
      handlers.set(
        'provider:removeCustomEntry',
        async () =>
          new RpcResult(
            false,
            undefined,
            'raw host text',
            'PERSISTENCE_UNAVAILABLE',
          ),
      );
      await service.removeCustomEntry('my-endpoint', context, hooks);
      expect(commits.commit()).toMatchObject({
        status: 'unconfirmed',
        message: null,
      });
      expect(JSON.stringify(commits.commit())).not.toContain('raw host text');
    });

    it('deleteStoredKey: a row the host could not read after the delete is not proof of deletion (final review M-6)', async () => {
      handlers.set('auth:deleteStoredKey', async () =>
        success({ success: true }),
      );
      handlers.set('auth:getApiKeyStatus', async () =>
        success({
          providers: [
            {
              provider: 'openrouter',
              displayName: 'OpenRouter',
              isDefault: false,
              hasApiKey: false,
              keyUnreadable: true,
            },
          ],
        }),
      );
      await service.deleteStoredKey('openrouter', context, hooks);
      expect(commits.commit()).toMatchObject({
        status: 'failed',
        saved: [],
        unsaved: ['Stored key'],
      });
    });

    describe.each([
      [
        'updateLocalBaseUrl',
        (probeId: string) =>
          service.updateLocalBaseUrl(
            'ollama',
            'http://localhost:1',
            probeId,
            context,
            hooks,
          ),
      ],
      [
        'updateCustomEntryEndpoint',
        (probeId: string) =>
          service.updateCustomEntryEndpoint(
            'ollama',
            { modelsEndpoint: '/v1/models' },
            probeId,
            context,
            hooks,
          ),
      ],
    ] as const)('%s verify gate (#27)', (_name, save) => {
      it.each([
        ['no check has run', async () => undefined, 'p1'],
        [
          'the check is for another probe',
          () => verified('ollama', 'other'),
          'p1',
        ],
        [
          'the check verified another connection',
          () => verified('openrouter'),
          'p1',
        ],
        [
          'the check failed',
          async () => {
            handlers.set('auth:verifyDraftConnection', async () =>
              success(probe('p1', 'failed')),
            );
            await verified('ollama');
          },
          'p1',
        ],
      ])('refuses to save when %s', async (_label, arrange, probeId) => {
        await arrange();
        call.mockClear();
        await expect(save(probeId)).resolves.toBe(true);
        expect(commits.commit()).toMatchObject({
          status: 'blocked',
          message: 'Verify this connection before saving its endpoint.',
        });
        expect(methods()).toEqual([]);
      });
    });

    it('blocks invalid or empty metadata and endpoint changes without writing', async () => {
      await service.updateCustomEntryFields(
        'my-endpoint',
        { pricing: { inputPerMillion: -1, outputPerMillion: 1 } },
        context,
        hooks,
      );
      expect(commits.commit().status).toBe('blocked');
      await service.updateCustomEntryFields('my-endpoint', {}, context, hooks);
      expect(commits.commit().status).toBe('blocked');
      await verified('my-endpoint');
      await service.updateCustomEntryEndpoint(
        'my-endpoint',
        { baseUrl: 'ftp://nope' },
        'p1',
        context,
        hooks,
      );
      expect(commits.commit()).toMatchObject({
        status: 'blocked',
        message: 'Use an http:// or https:// base URL.',
      });
      expect(methods()).toEqual([]);
    });
  });

  describe('drawer "Check connection" (Batch 28d, auth:checkConnection)', () => {
    const record = {
      status: 'verified',
      reason: null,
      latencyMs: 92,
      checkedAt: '2026-10-01T12:00:00.000Z',
    };
    beforeEach(() =>
      handlers.set('auth:checkConnection', async () => success(record)),
    );

    it.each([
      ['a built-in API-key connection', 'requesty'],
      ['the Claude API key', 'anthropic'],
      ['the Claude CLI', 'claude-cli'],
      ['GitHub Copilot', 'copilot-cli'],
      ['Codex (subscription)', 'openai-codex'],
    ])(
      'checks %s on the host, then re-reads the route that carries the record',
      async (_name, providerId) => {
        const order: string[] = [];
        handlers.set('auth:checkConnection', async () => {
          order.push('check');
          return success(record);
        });
        hooks = {
          ...hooks,
          refreshRoute: jest.fn(async () => void order.push('refreshRoute')),
        };
        await service.checkConnection(providerId, hooks);
        expect(call).toHaveBeenCalledWith(
          'auth:checkConnection',
          { providerId },
          { timeout: 35000 },
        );
        expect(order).toEqual(['check', 'refreshRoute']);
        expect(hooks.refreshRoute).toHaveBeenCalledWith(
          ...(providerId === 'claude-cli' ? [false] : []),
        );
        expect(service.connectionCheck()).toEqual({
          providerId,
          status: 'done',
        });
      },
    );

    it('keeps create intent on a failed-row collision and leaves its address and key intact', async () => {
      const original = {
        address: 'https://first.test',
        key: 'invented-first-key',
      };
      const stored = { ...original };
      connections.set({
        status: 'ready',
        error: null,
        data: [
          { ...openrouter, id: 'cursor-2', custom: true, configured: false },
        ],
      });
      handlers.set('provider:addCustomEntry', async () => {
        throw new Error('A custom provider with this id already exists.');
      });
      handlers.set('provider:updateCustomEntry', async () => {
        stored.address = 'https://second.test';
        stored.key = 'invented-second-key';
        return success({ entry: {} });
      });
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'cursor-2',
        authMode: 'custom',
      });
      await service.connectProvider(
        draft({
          providerId: 'cursor-2',
          authMode: 'custom',
          customIntent: 'create',
          customName: 'Cursor',
          customProtocol: 'openai',
          baseUrl: 'https://second.test',
          credential: { kind: 'apiKey', value: 'invented-second-key' },
        }),
        context,
        hooks,
      );
      expect(methods()).toContain('provider:addCustomEntry');
      expect(methods()).not.toContain('provider:updateCustomEntry');
      expect(stored).toEqual(original);
      expect(commits.commit().status).not.toBe('saved');
    });

    it.each([
      ['keeps the address and the other fields', null],
      ['sends an edited address', 'https://new.example.test'],
    ])('saves an existing custom entry once: %s', async (_name, baseUrl) => {
      connections.set({
        status: 'ready',
        error: null,
        data: [{ ...openrouter, id: 'my-endpoint', custom: true }],
      });
      handlers.set('provider:updateCustomEntry', async () =>
        success({ entry: {} }),
      );
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'my-endpoint',
        authMode: 'custom',
      });
      await service.connectProvider(
        draft({
          providerId: 'my-endpoint',
          authMode: 'custom',
          customName: 'Renamed',
          customIntent: 'edit',
          customProtocol: 'openai',
          baseUrl,
        }),
        context,
        hooks,
      );
      const writes = call.mock.calls.filter(
        ([method]) => method === 'provider:updateCustomEntry',
      );
      expect(writes).toHaveLength(1);
      expect(writes[0][1]).toEqual({
        id: 'my-endpoint',
        changes: {
          id: 'my-endpoint',
          name: 'Renamed',
          lane: 'openai',
          ...(baseUrl ? { baseUrl } : {}),
        },
        apiKey: 'private-key',
      });
      expect(methods()).not.toContain('auth:setApiKey');
    });

    it.each([
      ['a paired device', true, ['llm:setProviderBaseUrl']],
      ['the desktop', false, ['auth:setApiKey', 'llm:setProviderBaseUrl']],
    ])('writes the key of a new address from %s', async (_n, remote, wrote) => {
      jest
        .spyOn(TestBed.inject(VSCodeService), 'isRemoteClient', 'get')
        .mockReturnValue(remote);
      handlers.set('llm:setProviderBaseUrl', async () =>
        success({ success: true }),
      );
      await service.verifyDraft({
        probeId: 'p1',
        providerId: 'openrouter',
        authMode: 'apiKey',
      });
      call.mockClear();
      await service.connectProvider(
        draft({ baseUrl: 'https://new.example.test' }),
        context,
        hooks,
      );
      expect(methods()).toEqual(wrote);
      expect(call.mock.calls.at(-1)?.[1]).toEqual({
        provider: 'openrouter',
        baseUrl: 'https://new.example.test',
        ...(remote ? { apiKey: 'private-key' } : {}),
      });
    });

    it('checks a custom entry on the host', async () => {
      connections.set({
        status: 'ready',
        error: null,
        data: [
          {
            ...openrouter,
            id: 'my-endpoint',
            name: 'My endpoint',
            custom: true,
          },
        ],
      });
      await service.checkConnection('my-endpoint', hooks);
      expect(methods()).toEqual(['auth:checkConnection']);
    });

    it.each([
      ['Ollama', 'ollama'],
      ['LM Studio', 'lm-studio'],
      ['Ollama Cloud (key-optional)', 'ollama-cloud'],
      ['an unknown id', 'nope'],
    ])(
      '%s keeps the route re-read alone: no host check, never auth:testConnection',
      async (_name, providerId) => {
        await service.checkConnection(providerId, hooks);
        expect(methods()).toEqual([]);
        expect(events).toEqual(['refreshRoute']);
        expect(service.connectionCheck()).toBeNull();
      },
    );

    it('reads "checking" until the route re-read finished', async () => {
      const reread = deferred<void>();
      hooks = { ...hooks, refreshRoute: () => reread.promise };
      const running = service.checkConnection('requesty', hooks);
      await Promise.resolve();
      expect(service.connectionCheck()).toEqual({
        providerId: 'requesty',
        status: 'checking',
      });
      await new Promise((done) => setTimeout(done, 0));
      expect(service.connectionCheck()?.status).toBe('checking');
      reread.resolve();
      await running;
      expect(service.connectionCheck()?.status).toBe('done');
    });

    it('a failed check request publishes "failed" only, never the host text, and still re-reads the route', async () => {
      handlers.set(
        'auth:checkConnection',
        async () =>
          new RpcResult(false, undefined, 'raw host error sk-secret-123'),
      );
      await service.checkConnection('requesty', hooks);
      expect(service.connectionCheck()).toEqual({
        providerId: 'requesty',
        status: 'failed',
      });
      expect(JSON.stringify(service.connectionCheck())).not.toContain(
        'raw host error',
      );
      expect(events).toEqual(['refreshRoute']);
    });

    it('the latest check wins: an earlier one that settles late publishes nothing', async () => {
      const slow = deferred<RpcResult<unknown>>();
      handlers.set('auth:checkConnection', (params) =>
        (params as { providerId: string }).providerId === 'requesty'
          ? slow.promise
          : Promise.resolve(success(record)),
      );
      const first = service.checkConnection('requesty', hooks);
      await service.checkConnection('z-ai', hooks);
      slow.resolve(new RpcResult(false, undefined, 'late failure'));
      await first;
      expect(service.connectionCheck()).toEqual({
        providerId: 'z-ai',
        status: 'done',
      });
    });
  });
});
