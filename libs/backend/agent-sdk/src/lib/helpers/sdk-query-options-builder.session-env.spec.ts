import 'reflect-metadata';
import { container } from 'tsyringe';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers-tokens';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { TOKENS } from '@ptah-extension/vscode-core';
import {
  claudeConnectionProviderId,
  type AISessionConfig,
  type AuthScope,
  type ResolvedProviderEnv,
} from '@ptah-extension/shared';
import { SDK_TOKENS } from '../di/tokens';
import {
  fakeClaudeProviderEnvResolver,
  fakeProviderEnvResolver,
} from '../auth/testing/fake-provider-env-resolver';
import type { IProviderEnvResolver } from '../auth/provider-env-resolver.port';
import type { IAuthEnvProvider } from '../auth-env.port';
import { SdkQueryOptionsBuilder } from './sdk-query-options-builder';
import { SdkQueryRunner } from './sdk-query-runner.service';

/**
 * #1715 B14b: every chat launch decision and the child env come from the
 * session's OWN resolution, and the resolver is a required collaborator.
 */

function makeBuilder(
  resolver: IProviderEnvResolver,
  authEnvProvider?: Pick<IAuthEnvProvider, 'resolveActiveAuthForPath'>,
): SdkQueryOptionsBuilder {
  const hooks = { createHooks: jest.fn().mockReturnValue({}) };
  const ctor = SdkQueryOptionsBuilder as unknown as new (
    ...args: unknown[]
  ) => SdkQueryOptionsBuilder;
  return new ctor(
    { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    {
      createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
    },
    hooks,
    {
      getConfig: jest
        .fn()
        .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
    },
    hooks,
    hooks,
    resolver,
    {
      resolveModelId: jest.fn((model: string) => model),
      hasCachedModels: jest.fn().mockReturnValue(false),
      getSupportedModels: jest.fn(),
    },
    {
      buildBlock: jest.fn().mockResolvedValue(''),
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue(''),
    },
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    undefined,
    undefined,
    undefined,
    undefined,
    'electron',
    {
      issue: jest.fn().mockReturnValue('test-token'),
      revokeSubject: jest.fn(),
    },
    undefined,
    undefined,
    undefined,
    authEnvProvider,
  );
}

const SESSION_ENVS: Record<string, ResolvedProviderEnv> = {
  'session-direct': {
    providerId: 'anthropic',
    scopeKind: 'chat-session',
    vars: { ANTHROPIC_API_KEY: 'key-direct-session' },
  },
  'session-proxy': {
    providerId: 'openrouter',
    scopeKind: 'chat-session',
    vars: {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:41800',
      ANTHROPIC_AUTH_TOKEN: 'token-proxy-session',
    },
  },
};

function buildFor(
  builder: SdkQueryOptionsBuilder,
  sessionId: string,
  folders: Partial<AISessionConfig> = {},
) {
  return builder.build({
    userMessageStream: (async function* () {
      // Intentionally empty.
    })(),
    abortController: new AbortController(),
    sessionId: sessionId as never,
    sessionConfig: {
      model: 'claude-sonnet-4',
      projectPath: 'D:/repo',
      tabId: `tab-${sessionId}`,
      ...folders,
    } as AISessionConfig,
  });
}

describe('SdkQueryOptionsBuilder — session-scoped env (B14b)', () => {
  it('keeps two concurrent builds on their own provider env', async () => {
    // Resolve the proxy session first and the direct one second, so the two
    // builds interleave across the await.
    const release: Array<() => void> = [];
    const resolver = fakeProviderEnvResolver(
      (scope: AuthScope) =>
        new Promise<ResolvedProviderEnv>((done) => {
          const id = scope.kind === 'chat-session' ? scope.sessionId : '';
          release.push(() => done(SESSION_ENVS[id]));
        }),
    );
    const builder = makeBuilder(resolver);

    const pending = Promise.all([
      buildFor(builder, 'session-direct'),
      buildFor(builder, 'session-proxy'),
    ]);
    while (release.length < 2) await Promise.resolve();
    release[1]();
    release[0]();
    const [direct, proxy] = await pending;

    expect(direct.options.env?.['ANTHROPIC_API_KEY']).toBe(
      'key-direct-session',
    );
    expect(direct.options.env?.['ANTHROPIC_BASE_URL']).toBeUndefined();
    expect(direct.options.env?.['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
    expect(direct.options.settingSources).toContain('user');

    expect(proxy.options.env?.['ANTHROPIC_BASE_URL']).toBe(
      'http://127.0.0.1:41800',
    );
    expect(proxy.options.env?.['ANTHROPIC_AUTH_TOKEN']).toBe(
      'token-proxy-session',
    );
    expect(proxy.options.env?.['ANTHROPIC_API_KEY']).not.toBe(
      'key-direct-session',
    );
    expect(proxy.options.settingSources).not.toContain('user');
    expect(proxy.options.betas).toBeUndefined();

    expect(resolver.scopes.map((s) => s.kind)).toEqual([
      'chat-session',
      'chat-session',
    ]);
  });
});

describe('required provider env resolver (B14b, Moderate #2)', () => {
  const BUILDER_REQUIRED = [
    TOKENS.LOGGER,
    SDK_TOKENS.SDK_PERMISSION_HANDLER,
    SDK_TOKENS.SDK_SUBAGENT_HOOK_HANDLER,
    SDK_TOKENS.SDK_COMPACTION_CONFIG_PROVIDER,
    SDK_TOKENS.SDK_COMPACTION_HOOK_HANDLER,
    SDK_TOKENS.SDK_WORKTREE_HOOK_HANDLER,
    SDK_TOKENS.SDK_MODEL_SERVICE,
    SDK_TOKENS.SDK_MEMORY_PROMPT_INJECTOR,
    SDK_TOKENS.SDK_POST_TOOL_USE_HOOK_HANDLER,
    SDK_TOKENS.SDK_USER_PROMPT_SUBMIT_HOOK_HANDLER,
    SDK_TOKENS.SDK_USER_PROMPT_EXPANSION_HOOK_HANDLER,
    SDK_TOKENS.SDK_STOP_HOOK_HANDLER,
    SDK_TOKENS.SDK_STOP_FAILURE_HOOK_HANDLER,
    SDK_TOKENS.SDK_SESSION_END_HOOK_HANDLER,
    SDK_TOKENS.SDK_TOOL_FAILURE_HOOK_HANDLER,
    SDK_TOKENS.SDK_SESSION_START_HOOK_HANDLER,
    SDK_TOKENS.SDK_SUBAGENT_STOP_HOOK_HANDLER,
    SDK_TOKENS.SDK_TEAMMATE_LIFECYCLE_HOOK_HANDLER,
  ];
  const RUNNER_REQUIRED = [
    TOKENS.LOGGER,
    SDK_TOKENS.SDK_RUNTIME_STATE,
    SDK_TOKENS.SDK_MODULE_LOADER,
    SDK_TOKENS.SDK_SUBAGENT_HOOK_HANDLER,
    SDK_TOKENS.SDK_COMPACTION_CONFIG_PROVIDER,
    SDK_TOKENS.SDK_MODEL_SERVICE,
    PLATFORM_TOKENS.PLATFORM_INFO,
    SDK_TOKENS.SDK_PROCESS_SPAWNER,
  ];

  function childWith(tokens: readonly symbol[], withResolver: boolean) {
    const child = container.createChildContainer();
    for (const token of tokens) child.registerInstance(token, {});
    if (withResolver) {
      child.registerInstance(
        AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER,
        fakeProviderEnvResolver(),
      );
    }
    return child;
  }

  it('SdkQueryOptionsBuilder fails DI resolution without the resolver and resolves with it', () => {
    expect(() =>
      childWith(BUILDER_REQUIRED, false).resolve(SdkQueryOptionsBuilder),
    ).toThrow();
    expect(
      childWith(BUILDER_REQUIRED, true).resolve(SdkQueryOptionsBuilder),
    ).toBeInstanceOf(SdkQueryOptionsBuilder);
  });

  it('SdkQueryRunner fails DI resolution without the resolver and resolves with it', () => {
    expect(() =>
      childWith(RUNNER_REQUIRED, false).resolve(SdkQueryRunner),
    ).toThrow();
    expect(
      childWith(RUNNER_REQUIRED, true).resolve(SdkQueryRunner),
    ).toBeInstanceOf(SdkQueryRunner);
  });
});

describe('SdkQueryOptionsBuilder — chat scope provider id', () => {
  it.each([
    ['claudeCli', 'claude-cli'],
    ['apiKey', 'anthropic'],
    ['thirdParty', 'sakana'],
  ])(
    'resolves %s for the session workspace as %s',
    async (method, expected) => {
      // agent-sdk must not import auth-providers (module boundary), so this reader
      // mirrors `ActiveProviderResolver.toActiveAuth` with the shared connection-id helper.
      const resolveActiveAuthForPath = jest.fn((_path: string) => ({
        authMethod: method,
        providerId:
          method === 'apiKey' || method === 'claudeCli'
            ? claudeConnectionProviderId(method)
            : 'sakana',
      }));
      const active = { resolveActiveAuthForPath };
      const readKey = jest.fn(() => 'stored-key');
      const resolver = fakeClaudeProviderEnvResolver(readKey);

      const { options } = await buildFor(
        makeBuilder(resolver, active),
        'session-auth',
      );

      expect(resolveActiveAuthForPath).toHaveBeenCalledWith('D:/repo');
      expect(resolver.scopes.map((scope) => scope.providerId)).toEqual([
        expected,
      ]);
      expect(readKey).toHaveBeenCalledTimes(method === 'apiKey' ? 1 : 0);
      expect(options.env?.['ANTHROPIC_API_KEY']).toBe(
        method === 'apiKey' ? 'stored-key' : undefined,
      );
      expect(options.env?.['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
    },
  );

  it('uses the provider of the workspace, not of the worktree the chat runs in', async () => {
    // A worktree has no provider setting: its path gives the global default.
    const resolveActiveAuthForPath = jest.fn((path: string) =>
      path === 'D:/repo'
        ? { authMethod: 'claudeCli', providerId: 'claude-cli' }
        : { authMethod: 'thirdParty', providerId: 'openai-codex' },
    );
    const resolver = fakeClaudeProviderEnvResolver(() => 'stored-key');
    const builder = makeBuilder(resolver, { resolveActiveAuthForPath });
    const worktree = 'D:/repo/.claude-worktrees/child';

    const { options } = await buildFor(builder, 'session-child', {
      workspaceId: 'D:/repo',
      projectPath: worktree,
    });

    expect(options.cwd).toBe(worktree);
    expect(resolver.scopes).toEqual([
      expect.objectContaining({
        workspacePath: 'D:/repo',
        providerId: 'claude-cli',
      }),
    ]);
    // Without a workspace the folder decides, as before.
    await expect(
      buildFor(builder, 'session-folder', { projectPath: worktree }),
    ).rejects.toThrow('native Codex runtime');
  });
});
