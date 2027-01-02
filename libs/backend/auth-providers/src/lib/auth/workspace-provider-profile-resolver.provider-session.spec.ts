/**
 * WorkspaceProviderProfileResolver — the provider-session runtime branch.
 *
 * Exercise two credential choices sharing the same Antigravity profile.
 */
jest.mock('@ptah-extension/shared', () => {
  const actual = jest.requireActual('@ptah-extension/shared');
  const profiles: Record<string, string> = {
    'antigravity-cli': 'antigravity',
    'gemini-api': 'antigravity',
    'grok-cli': 'grok',
    'ptah-pi': 'pi',
  };
  return {
    ...actual,
    getProviderSessionProfile: (id: string) => profiles[id],
    isProviderSessionProviderId: (id: string) => id in profiles,
  };
});

import 'reflect-metadata';
import { resolve } from 'node:path';
import { AuthRequiredError } from '@ptah-extension/agent-sdk';
import { normalizeCodexWorkspaceKey } from '@ptah-extension/codex-runtime';
import {
  SessionId,
  type RuntimeHostCapabilities,
  type SessionRuntimeIdentity,
} from '@ptah-extension/shared';
import type {
  ConfigManager,
  IAuthSecretsService,
  Logger,
} from '@ptah-extension/vscode-core';
import { WorkspaceProviderProfileResolver } from './workspace-provider-profile-resolver';
import type {
  ActiveAuth,
  ActiveProviderResolver,
} from './active-provider-resolver';
import type { AuthManager } from './auth-manager';
import type { ModelResolver } from './model-resolver';
import type { ProviderProxyPool } from './provider-proxy-pool';
import type { ProviderModelsService } from '../provider-models.service';
import type { CodexHomeResolver } from '../providers/codex/codex-home-resolver';

const WORKSPACE = resolve('/projects/provider-session-ws');
const SESSION = SessionId.from('12345678-1234-4234-8234-123456789abc');
function key(path: string): string {
  return normalizeCodexWorkspaceKey(path, process.platform);
}

const ADMITTED: RuntimeHostCapabilities = {
  nativeCodex: true,
  providerSessions: ['antigravity', 'grok'],
};

function harness(
  activeProviderId: string,
  catalog: readonly string[] | null = null,
  storedProviderKeys: Readonly<Record<string, string>> = {},
) {
  const active: ActiveAuth = {
    authMethod: 'thirdParty',
    providerId: activeProviderId,
  } as ActiveAuth;
  const acquire = jest.fn();
  const activeProviderResolver = {
    resolveActiveAuthForPath: jest.fn(() => active),
    resolveActiveAuthWithDefault: jest.fn(async () => active),
  } as unknown as ActiveProviderResolver;
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
  };
  const getProviderKey = jest.fn(async (id: string) => storedProviderKeys[id]);
  const resolver = new WorkspaceProviderProfileResolver(
    logger as unknown as Logger,
    { get: jest.fn() } as unknown as ConfigManager,
    {
      getCredential: jest.fn(),
      getProviderKey,
    } as unknown as IAuthSecretsService,
    {
      getCachedModelIds: jest.fn(() => catalog),
    } as unknown as ProviderModelsService,
    {} as ModelResolver,
    activeProviderResolver,
    { getConfiguredAuth: () => null } as unknown as AuthManager,
    { acquire } as unknown as ProviderProxyPool,
    { path: resolve('/codex-home') } as CodexHomeResolver,
    { read: jest.fn() },
  );
  return { resolver, acquire, getProviderKey, logger };
}

function storedIdentity(
  overrides: Partial<
    Extract<SessionRuntimeIdentity, { runtime: 'provider-session' }>
  > = {},
): SessionRuntimeIdentity {
  return {
    version: 1,
    sessionId: SESSION,
    providerId: 'antigravity-cli',
    workspaceId: key(WORKSPACE),
    runtime: 'provider-session',
    providerSession: { profile: 'antigravity' },
    ...overrides,
  };
}

describe('WorkspaceProviderProfileResolver provider-session branch', () => {
  it('starts a provider session when the active provider has a profile', async () => {
    const { resolver, acquire } = harness('antigravity-cli');

    const resolved = await resolver.resolveExecutionProfile({
      workspacePath: WORKSPACE,
      requestedModel: 'gemini-3-pro',
      consumer: 'chat',
      hostCapabilities: ADMITTED,
    });

    expect(resolved).toEqual({
      runtime: 'provider-session',
      seed: {
        providerId: 'antigravity-cli',
        profile: 'antigravity',
        consumer: 'chat',
        workspacePath: WORKSPACE,
        workspaceId: key(WORKSPACE),
        model: 'gemini-3-pro',
        credentialKind: 'cli-sign-in',
      },
    });
    expect(acquire).not.toHaveBeenCalled();
  });

  const sentinel = 'sentinel-gemini-secret';
  const request = {
    workspacePath: WORKSPACE,
    requestedModel: 'default',
    consumer: 'chat' as const,
    hostCapabilities: ADMITTED,
  };

  it('bills Gemini API by key without exposing the credential', async () => {
    const { resolver, getProviderKey, logger } = harness('gemini-api', null, {
      antigravity: sentinel,
    });
    const resolved = await resolver.resolveExecutionProfile(request);
    expect(getProviderKey.mock.calls).toEqual([['antigravity']]);
    expect(resolved).toMatchObject({
      runtime: 'provider-session',
      seed: {
        providerId: 'gemini-api',
        profile: 'antigravity',
        billingBasis: 'api-key',
      },
    });
    expect(JSON.stringify(resolved)).not.toContain(sentinel);
    expect(
      JSON.stringify(Object.values(logger).map((fn) => fn.mock.calls)),
    ).not.toContain(sentinel);
  });

  it.each(['missing', 'unreadable'])(
    'refuses a %s Gemini key on resume',
    async (state) => {
      const { resolver, getProviderKey, logger } = harness('antigravity-cli');
      if (state === 'unreadable')
        getProviderKey.mockRejectedValueOnce(new Error(sentinel));
      const attempt = resolver.resolveExecutionProfile({
        ...request,
        existingIdentity: storedIdentity({ providerId: 'gemini-api' }),
      });
      await expect(attempt).rejects.toMatchObject({
        name: 'AuthRequiredError',
        providerId: 'gemini-api',
        message: 'Antigravity (API) requires a saved API key.',
      });
      expect(
        JSON.stringify(await attempt.catch((error) => error)),
      ).not.toContain(sentinel);
      expect(
        JSON.stringify(Object.values(logger).map((fn) => fn.mock.calls)),
      ).not.toContain(sentinel);
    },
  );

  it.each([
    ['a saved Gemini key', 'antigravity-cli', { antigravity: sentinel }],
    ['a blank Antigravity key', 'antigravity-cli', { antigravity: '   ' }],
    [
      'another profile with an antigravity key',
      'grok-cli',
      { antigravity: sentinel },
    ],
  ] as const)(
    'leaves billingBasis unset for %s',
    async (_label, provider, keys) => {
      const { resolver, getProviderKey } = harness(provider, null, keys);
      const resolved = await resolver.resolveExecutionProfile(request);
      expect(getProviderKey).not.toHaveBeenCalled();
      expect(JSON.stringify(resolved)).not.toContain(sentinel);
      expect(resolved.runtime).toBe('provider-session');
      if (resolved.runtime !== 'provider-session') return;
      expect(resolved.seed).not.toHaveProperty('billingBasis');
    },
  );

  it.each([
    'default',
    '',
    'opus',
    'Sonnet',
    'haiku',
    'opusplan',
    'claude-sonnet-4-5',
    'opus[1m]',
  ])(
    'maps Claude alias, id or default %p to the provider default',
    async (requestedModel) => {
      const { resolver } = harness('antigravity-cli');
      const resolved = await resolver.resolveExecutionProfile({
        workspacePath: WORKSPACE,
        requestedModel,
        consumer: 'chat',
        hostCapabilities: ADMITTED,
      });
      expect(resolved.runtime).toBe('provider-session');
      if (resolved.runtime !== 'provider-session') return;
      expect(resolved.seed).not.toHaveProperty('model');
    },
  );

  it.each([
    ['no providerSessions', { nativeCodex: true }],
    ['another profile only', { nativeCodex: true, providerSessions: ['grok'] }],
  ] as const)(
    'refuses a host with %s',
    async (_label, hostCapabilities: RuntimeHostCapabilities) => {
      const { resolver } = harness('antigravity-cli');
      const attempt = resolver.resolveExecutionProfile({
        workspacePath: WORKSPACE,
        requestedModel: 'default',
        consumer: 'chat',
        hostCapabilities,
      });
      await expect(attempt).rejects.toBeInstanceOf(AuthRequiredError);
      await expect(attempt).rejects.toMatchObject({
        providerId: 'antigravity-cli',
        message:
          'This session requires a host with Antigravity (subscription) support.',
      });
    },
  );

  it('asks for a model when the host does not list Pi', async () => {
    const { resolver } = harness('ptah-pi');
    await expect(
      resolver.resolveExecutionProfile({
        workspacePath: WORKSPACE,
        requestedModel: 'default',
        consumer: 'chat',
        hostCapabilities: ADMITTED,
      }),
    ).rejects.toMatchObject({
      providerId: 'ptah-pi',
      message:
        'Pi is not ready. In the Ptah desktop app, check that a model is selected for Pi.',
      recoveryHint:
        'Open the Pi settings in the Ptah desktop app and check its model.',
    });
  });

  it.each(['gateway', 'lane'] as const)(
    'refuses consumer %s with AuthRequiredError (A9)',
    async (consumer) => {
      const { resolver } = harness('antigravity-cli');
      const attempt = resolver.resolveExecutionProfile({
        workspacePath: WORKSPACE,
        requestedModel: 'default',
        consumer,
        hostCapabilities: ADMITTED,
      });
      await expect(attempt).rejects.toBeInstanceOf(AuthRequiredError);
      await expect(attempt).rejects.toMatchObject({
        providerId: 'antigravity-cli',
      });
    },
  );

  it('resumes a stored binding with the same profile and workspace', async () => {
    const { resolver } = harness('openrouter');
    const existingIdentity = storedIdentity();

    const resolved = await resolver.resolveExecutionProfile({
      workspacePath: WORKSPACE,
      requestedModel: 'default',
      existingIdentity,
      consumer: 'chat',
      hostCapabilities: ADMITTED,
    });

    expect(resolved).toEqual({
      runtime: 'provider-session',
      seed: {
        providerId: 'antigravity-cli',
        profile: 'antigravity',
        consumer: 'chat',
        workspacePath: WORKSPACE,
        workspaceId: key(WORKSPACE),
        existingIdentity,
      },
    });
  });

  it('refuses a resume whose stored profile no longer matches the provider', async () => {
    const { resolver } = harness('openrouter');
    const attempt = resolver.resolveExecutionProfile({
      workspacePath: WORKSPACE,
      requestedModel: 'default',
      existingIdentity: storedIdentity({
        providerSession: { profile: 'grok' },
      }),
      consumer: 'chat',
      hostCapabilities: ADMITTED,
    });
    await expect(attempt).rejects.toThrow(
      new AuthRequiredError(
        'Cannot resume Antigravity (subscription) session: profile changed.',
      ),
    );
    // Not a sign-in problem: no providerId for the UI to route to a banner.
    await expect(attempt).rejects.toMatchObject({ providerId: null });
  });

  it('refuses a resume from another workspace', async () => {
    const { resolver } = harness('openrouter');
    const attempt = resolver.resolveExecutionProfile({
      workspacePath: WORKSPACE,
      requestedModel: 'default',
      existingIdentity: storedIdentity({
        workspaceId: resolve('/projects/other-ws'),
      }),
      consumer: 'chat',
      hostCapabilities: ADMITTED,
    });
    await expect(attempt).rejects.toThrow(
      'Cannot resume Antigravity (subscription) session: workspaceId changed.',
    );
  });

  it('refuses a resume whose provider is no longer a provider session', async () => {
    const { resolver } = harness('openrouter');
    const attempt = resolver.resolveExecutionProfile({
      workspacePath: WORKSPACE,
      requestedModel: 'default',
      existingIdentity: storedIdentity({ providerId: 'retired-cli' }),
      consumer: 'chat',
      hostCapabilities: ADMITTED,
    });
    await expect(attempt).rejects.toThrow(
      'Cannot resume retired-cli session: profile changed.',
    );
  });

  it.each(['relative/ws', '', '\\rooted-no-drive'])(
    'refuses workspace %p without a providerId',
    async (workspacePath) => {
      if (workspacePath.startsWith('\\') && process.platform !== 'win32') {
        return; // drive-less rooted paths exist only on win32
      }
      const { resolver } = harness('antigravity-cli');
      const attempt = resolver.resolveExecutionProfile({
        workspacePath,
        requestedModel: 'default',
        consumer: 'chat',
        hostCapabilities: ADMITTED,
      });
      await expect(attempt).rejects.toThrow(
        'Cannot use Antigravity (subscription) session: workspaceId is invalid.',
      );
      await expect(attempt).rejects.toMatchObject({
        name: 'AuthRequiredError',
        providerId: null,
        recoveryHint: null,
      });
    },
  );

  it('resumes when the folder is spelled with another case on win32', async () => {
    if (process.platform !== 'win32') return;
    const { resolver } = harness('openrouter');
    const resolved = await resolver.resolveExecutionProfile({
      workspacePath: WORKSPACE.toUpperCase(),
      requestedModel: 'default',
      existingIdentity: storedIdentity({
        workspaceId: WORKSPACE.toLowerCase(),
      }),
      consumer: 'chat',
      hostCapabilities: ADMITTED,
    });
    expect(resolved.runtime).toBe('provider-session');
  });

  it.each([
    [
      'explicit, catalog offers it',
      'gemini-3-pro',
      false,
      ['gemini-3-pro'],
      'gemini-3-pro',
    ],
    [
      'explicit, catalog lacks it',
      'gemini-9',
      false,
      ['gemini-3-pro'],
      undefined,
    ],
    ['explicit, no catalog yet', 'gemini-3-pro', false, null, 'gemini-3-pro'],
    [
      'stored, catalog offers it',
      'gemini-3-pro',
      true,
      ['gemini-3-pro'],
      'gemini-3-pro',
    ],
    [
      'stored, catalog lacks it',
      'gpt-6-luna',
      true,
      ['gemini-3-pro'],
      undefined,
    ],
    // M8 (documented regression): with no catalogue on hand no provider
    // claims the id, so it is kept and the vendor answers it.
    ['stored, no catalog yet', 'gpt-6-luna', true, null, 'gpt-6-luna'],
    // Live test: a resume right after a restart has no warmed catalog; the
    // model saved in the provider's own slot must still apply.
    [
      'stored own-slot model, no catalog yet',
      'gemini-4-hydrogen-low',
      true,
      null,
      'gemini-4-hydrogen-low',
    ],
    [
      'stored Claude id, no catalog yet',
      'claude-opus-5-5',
      true,
      null,
      undefined,
    ],
    [
      'explicit Claude id the catalog offers',
      'claude-opus-5-5',
      false,
      ['claude-opus-5-5'],
      'claude-opus-5-5',
    ],
  ] as const)(
    'model: %s',
    async (
      _label,
      requestedModel,
      requestedModelIsStored,
      catalog,
      expected,
    ) => {
      const { resolver } = harness('antigravity-cli', catalog);
      const resolved = await resolver.resolveExecutionProfile({
        workspacePath: WORKSPACE,
        requestedModel,
        requestedModelIsStored,
        consumer: 'chat',
        hostCapabilities: ADMITTED,
      });
      if (resolved.runtime !== 'provider-session') throw new Error('runtime');
      expect(resolved.seed.model).toBe(expected);
    },
  );

  it('refuses a stored model from another provider slot when a session resumes there', async () => {
    // The stored setting is read from the ACTIVE provider's slot; once the
    // workspace moved to Codex it is a Codex choice, not this session's.
    const { resolver } = harness('openai-codex');
    const resolved = await resolver.resolveExecutionProfile({
      workspacePath: WORKSPACE,
      requestedModel: 'gemini-4-hydrogen-low',
      requestedModelIsStored: true,
      existingIdentity: storedIdentity(),
      consumer: 'chat',
      hostCapabilities: ADMITTED,
    });
    if (resolved.runtime !== 'provider-session') throw new Error('runtime');
    expect(resolved.seed.model).toBeUndefined();
  });

  it('resumes a stored session on its saved model before the catalog is warm', async () => {
    const { resolver } = harness('antigravity-cli', null);
    const resolved = await resolver.resolveExecutionProfile({
      workspacePath: WORKSPACE,
      requestedModel: 'gemini-4-hydrogen-low',
      requestedModelIsStored: true,
      existingIdentity: storedIdentity(),
      consumer: 'chat',
      hostCapabilities: ADMITTED,
    });
    if (resolved.runtime !== 'provider-session') throw new Error('runtime');
    expect(resolved.seed.model).toBe('gemini-4-hydrogen-low');
  });

  it('keeps a stored Claude session on its own runtime, then refuses the SDK profile', async () => {
    const { resolver, acquire } = harness('antigravity-cli');
    const attempt = resolver.resolveExecutionProfile({
      workspacePath: WORKSPACE,
      requestedModel: 'default',
      existingIdentity: {
        version: 1,
        sessionId: SESSION,
        providerId: 'antigravity-cli',
        workspaceId: WORKSPACE,
        runtime: 'claude-sdk',
      },
      consumer: 'chat',
      hostCapabilities: ADMITTED,
    });
    await expect(attempt).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'antigravity-cli',
      message:
        "Antigravity (subscription) runs only as a chat or agent runtime; it cannot serve Ptah's internal model calls.",
    });
    expect(acquire).not.toHaveBeenCalled();
  });

  it('refuses a Claude SDK snapshot for a provider-session provider (strategy rejection)', async () => {
    const { resolver, acquire } = harness('grok-cli');
    await expect(
      resolver.buildProfileForPath(WORKSPACE, 'default'),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'grok-cli',
    });
    expect(acquire).not.toHaveBeenCalled();
  });

  it('leaves Codex starts on the Codex branch', async () => {
    const { resolver } = harness('openai-codex');
    const resolved = await resolver.resolveExecutionProfile({
      workspacePath: WORKSPACE,
      requestedModel: 'default',
      consumer: 'chat',
      hostCapabilities: ADMITTED,
    });
    expect(resolved.runtime).toBe('codex-app-server');
  });
});

describe('WorkspaceProviderProfileResolver.admitNativeRuntimeModel', () => {
  const claude = 'claude-opus-5-5';
  it.each<[string, readonly string[] | null, string, string]>([
    ['openai-codex', null, claude, 'not-offered'],
    ['openai-codex', null, 'gpt-live', 'admitted'],
    ['openai-codex', ['gpt-live'], 'gpt-live', 'admitted'],
    ['openai-codex', ['gpt-live'], 'gpt-other', 'not-offered'],
    ['antigravity-cli', null, claude, 'catalog-unavailable'],
    ['antigravity-cli', null, 'opus', 'catalog-unavailable'],
    ['antigravity-cli', null, 'gemini-3-pro', 'admitted'],
    ['antigravity-cli', [claude], claude, 'admitted'],
    ['antigravity-cli', ['gemini-3-pro'], claude, 'not-offered'],
    ['antigravity-cli', null, '  ', 'not-offered'],
    ['antigravity-cli', [''], '  ', 'not-offered'],
  ])('%s with catalog %j and model %p: %s', (id, catalog, model, outcome) => {
    const { resolver } = harness(id, catalog);
    expect(resolver.admitNativeRuntimeModel(id, model)).toEqual({
      model: model.trim(),
      catalog,
      ...(outcome === 'admitted'
        ? { admitted: true }
        : { admitted: false, reason: outcome }),
    });
  });
});
