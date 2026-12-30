/**
 * McpDirectoryRpcHandlers — registry routing, OAuth, install and scope specs.
 *
 * Drives the real handler with mocked RpcHandler + AuthSecrets + a mocked
 * global fetch, asserting that registry calls reach the official MCP Registry
 * (whatever `source` a caller sends) and that registry failures come back as
 * coded, safe results.
 */

import 'reflect-metadata';

// ---------------------------------------------------------------------------
// The handler builds real manifest stores (the OAuth manifest, the MCP intent
// store) whose paths live under `os.homedir()/.ptah`. The install specs below
// write real records, so homedir is redirected to a scratch directory BEFORE
// the SUT is imported. Only `homedir` is replaced — the rest of
// the module (`tmpdir`, `platform`, …) is the real one, which transitive
// dependencies rely on.
// ---------------------------------------------------------------------------
jest.mock('os', () => {
  const actual = jest.requireActual('os');
  return {
    ...actual,
    homedir: () =>
      require('path').join(actual.tmpdir(), 'ptah-mcp-directory-rpc-spec-home'),
  };
});

// The SUT imports from `@ptah-extension/cli-agent-runtime`, whose barrel
// transitively pulls `@ptah-extension/workspace-intelligence`. That lib's
// TreeSitter module evaluates `import.meta.url` at top level — a construct
// ts-jest's CJS transform cannot parse. Stub it (mirrors
// `ptah-cli-rpc.handlers.spec.ts`). The handler paths under test do not
// touch workspace-intelligence, so the stub is inert for these specs.
jest.mock('@ptah-extension/workspace-intelligence', () => ({
  ProjectType: {},
  Framework: {},
  MonorepoType: {},
  FileType: {},
  TreeSitterParserService: class TreeSitterParserServiceStub {},
  AstAnalysisService: class AstAnalysisServiceStub {},
  DependencyGraphService: class DependencyGraphServiceStub {},
  WorkspaceAnalyzerService: class WorkspaceAnalyzerServiceStub {},
  ContextService: class ContextServiceStub {},
  ContextOrchestrationService: class ContextOrchestrationServiceStub {},
  WorkspaceService: class WorkspaceServiceStub {},
  TokenCounterService: class TokenCounterServiceStub {},
  FileSystemService: class FileSystemServiceStub {},
  FileSystemError: class FileSystemErrorStub extends Error {},
  ProjectDetectorService: class ProjectDetectorServiceStub {},
  FrameworkDetectorService: class FrameworkDetectorServiceStub {},
  DependencyAnalyzerService: class DependencyAnalyzerServiceStub {},
  MonorepoDetectorService: class MonorepoDetectorServiceStub {},
  PatternMatcherService: class PatternMatcherServiceStub {},
  IgnorePatternResolverService: class IgnorePatternResolverServiceStub {},
  WorkspaceIndexerService: class WorkspaceIndexerServiceStub {},
  FileTypeClassifierService: class FileTypeClassifierServiceStub {},
  FileRelevanceScorerService: class FileRelevanceScorerServiceStub {},
  ContextSizeOptimizerService: class ContextSizeOptimizerServiceStub {},
  ContextEnrichmentService: class ContextEnrichmentServiceStub {},
}));

import type { Logger, SentryService } from '@ptah-extension/vscode-core';
import {
  createMockRpcHandler,
  createMockSentryService,
  createMockAuthSecretsService,
  type MockRpcHandler,
  type MockSentryService,
  type MockAuthSecretsService,
} from '@ptah-extension/vscode-core/testing';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import {
  createMockWorkspaceProvider,
  createMockUserInteraction,
  createMockHttpServerProvider,
  createMockSecretStorage,
} from '@ptah-extension/platform-core/testing';

import type { DependencyContainer } from 'tsyringe';
import type {
  IHttpServerProvider,
  IOutputChannel,
  IStateStorage,
} from '@ptah-extension/platform-core';
import {
  CapabilityResolverService,
  CapabilityToggleStore,
  MCP_OAUTH_LOOPBACK_PORT,
  McpInstallService,
  mcpImportSecretSlot,
} from '@ptah-extension/cli-agent-runtime';
import {
  McpIntentPersistError,
  McpIntentStore,
  isMcpIntentServable,
  mcpIntentWorkspaceKey,
} from '@ptah-extension/harness-sync';
import { PluginLoaderService, SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  MCP_DIRECTORY_CALL_FAILURE_COPY,
  MCP_INSTALL_RESULT_COPY,
  MCP_REGISTRY_ERROR_MESSAGES,
  mcpApprovalFingerprint,
  type ICapabilityResolver,
  type McpInstallResult,
  type McpServerConfig,
} from '@ptah-extension/shared';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { McpDirectoryRpcHandlers } from './mcp-directory-rpc.handlers';

/**
 * Minimal DI container stub: the handler only calls `isRegistered` /`resolve`
 * for the optional OAUTH_CALLBACK_LISTENER. Returning `false` exercises the
 * loopback fallback path (Electron / CLI behaviour).
 */
const makeContainerStub = (): DependencyContainer =>
  ({
    isRegistered: () => false,
    resolve: () => {
      throw new Error('not registered');
    },
  }) as unknown as DependencyContainer;

describe('McpDirectoryRpcHandlers — registry routing and OAuth', () => {
  let logger: MockLogger;
  let rpc: MockRpcHandler;
  let sentry: MockSentryService;
  let authSecrets: MockAuthSecretsService;
  let originalFetch: typeof globalThis.fetch;

  const build = (
    httpServerProvider: IHttpServerProvider | null = createMockHttpServerProvider(),
  ) => {
    const handlers = new McpDirectoryRpcHandlers(
      logger as unknown as Logger,
      rpc as never,
      createMockWorkspaceProvider(),
      sentry as unknown as SentryService,
      authSecrets,
      createMockUserInteraction(),
      httpServerProvider as IHttpServerProvider,
      createMockSecretStorage(),
      makeContainerStub(),
    );
    handlers.register();
    return handlers;
  };

  const call = (method: string, params: unknown) =>
    rpc.handleMessage({ method, params, correlationId: 'c1' } as never);

  const mockFetch = (impl: (url: string) => unknown) => {
    globalThis.fetch = jest.fn(async (url: string) => {
      const body = impl(url);
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => body,
      } as unknown as Response;
    }) as unknown as typeof globalThis.fetch;
  };

  beforeEach(() => {
    logger = createMockLogger();
    rpc = createMockRpcHandler();
    sentry = createMockSentryService();
    authSecrets = createMockAuthSecretsService();
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('routes search to the official registry by default', async () => {
    mockFetch((url) => {
      expect(url).toContain('registry.modelcontextprotocol.io');
      return {
        servers: [
          {
            server: {
              name: 'io.github/official',
              description: 'Official server',
              version: '1.0.0',
            },
          },
        ],
        metadata: {},
      };
    });
    build();

    const res = await call('mcpDirectory:search', { query: 'x' });
    expect(res.success).toBe(true);
    expect((res.data as { servers: { name: string }[] }).servers[0].name).toBe(
      'io.github/official',
    );
  });

  it('returns a coded search result when the registry shape is unknown', async () => {
    mockFetch(() => ({ items: [] }));
    build();

    const res = await call('mcpDirectory:search', { query: 'x' });

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      servers: [],
      errorCode: 'MCP_REGISTRY_SHAPE_UNKNOWN',
      error: MCP_REGISTRY_ERROR_MESSAGES.MCP_REGISTRY_SHAPE_UNKNOWN,
    });
    expect(sentry.captureException).toHaveBeenCalled();
  });

  it('returns a safe availability error when search cannot reach the registry', async () => {
    globalThis.fetch = jest
      .fn()
      .mockRejectedValue(new Error('raw provider network text'));
    build();

    const res = await call('mcpDirectory:search', { query: 'x' });

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      servers: [],
      errorCode: 'MCP_REGISTRY_UNAVAILABLE',
      error: MCP_REGISTRY_ERROR_MESSAGES.MCP_REGISTRY_UNAVAILABLE,
    });
    expect(JSON.stringify(res.data)).not.toContain('raw provider network text');
    expect(logger.error).toHaveBeenCalledWith(
      'RPC: mcpDirectory:search failed',
      expect.objectContaining({
        error: expect.stringContaining('raw provider network text'),
      }),
    );
  });

  it('sends a stale source=smithery search to the official registry', async () => {
    mockFetch((url) => {
      expect(url).toContain('registry.modelcontextprotocol.io');
      return {
        servers: [
          {
            server: {
              name: 'io.github/official',
              description: 'Official server',
              version: '1.0.0',
            },
          },
        ],
        metadata: {},
      };
    });
    build();

    const res = await call('mcpDirectory:search', {
      query: 'x',
      source: 'smithery' as never,
    });
    expect(res.success).toBe(true);
    expect((res.data as { servers: { name: string }[] }).servers[0].name).toBe(
      'io.github/official',
    );
    expect(authSecrets.getProviderKey).not.toHaveBeenCalled();
  });

  it('returns the coded shape error from getDetails', async () => {
    mockFetch(() => ({
      server: { name: 'io.github.acme/invalid' },
      _meta: {},
    }));
    build();

    const res = await call('mcpDirectory:getDetails', {
      name: 'io.github.acme/invalid',
    });

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      name: 'io.github.acme/invalid',
      errorCode: 'MCP_REGISTRY_SHAPE_UNKNOWN',
      error: MCP_REGISTRY_ERROR_MESSAGES.MCP_REGISTRY_SHAPE_UNKNOWN,
    });
    expect(logger.error).toHaveBeenCalledWith(
      'RPC: mcpDirectory:getDetails failed',
      expect.objectContaining({ errorCode: 'MCP_REGISTRY_SHAPE_UNKNOWN' }),
    );
  });

  it('returns a safe availability error when getDetails cannot reach the registry', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new Error('network down'));
    build();

    const res = await call('mcpDirectory:getDetails', {
      name: 'io.github.acme/unavailable',
    });

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      name: 'io.github.acme/unavailable',
      errorCode: 'MCP_REGISTRY_UNAVAILABLE',
      error: MCP_REGISTRY_ERROR_MESSAGES.MCP_REGISTRY_UNAVAILABLE,
    });
  });

  it('declares and registers no Smithery method', () => {
    const smitheryMethods = McpDirectoryRpcHandlers.METHODS.filter((method) =>
      method.toLowerCase().includes('smithery'),
    );
    expect(smitheryMethods).toEqual([]);
  });

  it('answers a retired Smithery method as an unknown method', async () => {
    build();

    const res = await call('mcpDirectory:resolveSmithery', {
      qualifiedName: '@owner/r',
      config: {},
    });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Method not found/);
  });

  // ── OAuth discovery classification (TASK_2026_367 C3) ──────────────────────

  /** Every discovery document 404s — the firecrawl shape from the log. */
  const mockFetchNoDiscovery = () => {
    globalThis.fetch = jest.fn(async () => {
      return {
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: async () => ({}),
        text: async () => '',
      } as unknown as Response;
    }) as unknown as typeof globalThis.fetch;
  };

  it('connectOAuth reports reason no-oauth-discovery when the server publishes no metadata', async () => {
    mockFetchNoDiscovery();
    build();

    const res = await call('mcpDirectory:connectOAuth', {
      serverUrl: 'https://mcp.firecrawl.dev',
    });
    expect(res.success).toBe(true);
    const data = res.data as { success: boolean; reason?: string };
    expect(data.success).toBe(false);
    expect(data.reason).toBe('no-oauth-discovery');
  });

  it('connectOAuth reports reason other for an unrelated error', async () => {
    build();

    // A Zod rejection is an ordinary Error: it must NOT be classified as a
    // discovery failure, or the UI would advise an API key for a typo.
    const res = await call('mcpDirectory:connectOAuth', {
      serverUrl: 'not-a-url',
    });
    expect(res.success).toBe(true);
    const data = res.data as { success: boolean; reason?: string };
    expect(data.success).toBe(false);
    expect(data.reason).toBe('other');
  });

  it('probeOAuthDiscovery reports supported:false with reason no-oauth-discovery', async () => {
    mockFetchNoDiscovery();
    build();

    const res = await call('mcpDirectory:probeOAuthDiscovery', {
      serverUrl: 'https://mcp.firecrawl.dev',
    });
    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      supported: false,
      reason: 'no-oauth-discovery',
    });
  });

  it('probeOAuthDiscovery reports dynamicRegistration:false when no registration_endpoint is published', async () => {
    mockFetch((url) => {
      if (url.endsWith('/.well-known/oauth-authorization-server')) {
        return {
          authorization_endpoint: 'https://auth.example.com/authorize',
          token_endpoint: 'https://auth.example.com/token',
          // No registration_endpoint — the HubSpot shape.
        };
      }
      return {};
    });
    build();

    const res = await call('mcpDirectory:probeOAuthDiscovery', {
      serverUrl: 'https://auth.example.com/mcp',
    });
    expect(res.success).toBe(true);
    expect(res.data).toEqual({ supported: true, dynamicRegistration: false });
  });

  it('probeOAuthDiscovery reports dynamicRegistration:true when the server advertises RFC 7591', async () => {
    mockFetch((url) => {
      if (url.endsWith('/.well-known/oauth-authorization-server')) {
        return {
          authorization_endpoint: 'https://auth.example.com/authorize',
          token_endpoint: 'https://auth.example.com/token',
          registration_endpoint: 'https://auth.example.com/register',
        };
      }
      return {};
    });
    build();

    const res = await call('mcpDirectory:probeOAuthDiscovery', {
      serverUrl: 'https://auth.example.com/mcp',
    });
    expect(res.success).toBe(true);
    expect(res.data).toEqual({ supported: true, dynamicRegistration: true });
  });

  it('probeOAuthDiscovery rejects a non-URL param through Zod without calling the network', async () => {
    globalThis.fetch = jest.fn() as unknown as typeof globalThis.fetch;
    build();

    const res = await call('mcpDirectory:probeOAuthDiscovery', {
      serverUrl: 'firecrawl',
    });
    expect(res.success).toBe(true);
    expect(res.data).toEqual({ supported: false, reason: 'other' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('declares probeOAuthDiscovery in the METHODS tuple', () => {
    expect(McpDirectoryRpcHandlers.METHODS).toContain(
      'mcpDirectory:probeOAuthDiscovery',
    );
  });

  // ── Redirect URL advertisement (TASK_2026_373) ────────────────────────────

  it('getOAuthRedirectUri reports the fixed loopback URL on a non-VS-Code host', async () => {
    build();

    const res = await call('mcpDirectory:getOAuthRedirectUri', {});
    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      redirectUri: `http://127.0.0.1:${MCP_OAUTH_LOOPBACK_PORT}/callback`,
    });
  });

  it('getOAuthRedirectUri returns null plus an error when the host cannot run the flow', async () => {
    // A host that registers neither a callback listener nor an HTTP server
    // provider cannot answer. That is a legitimate headless answer, so it is
    // logged at warn and never sent to Sentry.
    build(null);

    const res = await call('mcpDirectory:getOAuthRedirectUri', {});
    expect(res.success).toBe(true);
    const data = res.data as { redirectUri: string | null; error?: string };
    expect(data.redirectUri).toBeNull();
    expect(data.error).toMatch(/callbackListener or an httpServerProvider/i);
    expect(sentry.captureException).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('declares getOAuthRedirectUri in the METHODS tuple', () => {
    expect(McpDirectoryRpcHandlers.METHODS).toContain(
      'mcpDirectory:getOAuthRedirectUri',
    );
  });

  it('getPopular with an unknown source falls back to the official registry and never throws', async () => {
    mockFetch((url) => {
      expect(url).toContain('registry.modelcontextprotocol.io');
      return {
        servers: [
          {
            server: {
              name: 'official-popular',
              description: 'Official popular server',
              version: '1.0.0',
            },
          },
        ],
        metadata: {},
      };
    });
    build();

    const res = await call('mcpDirectory:getPopular', {
      source: 'pulsemcp' as never,
    });
    expect(res.success).toBe(true);
    const data = res.data as { servers: { name: string }[] };
    expect(data.servers[0].name).toBe('official-popular');
  });

  it('returns a coded popular result when the registry shape is unknown', async () => {
    mockFetch(() => ({ items: [] }));
    build();

    const res = await call('mcpDirectory:getPopular', {});

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      servers: [],
      errorCode: 'MCP_REGISTRY_SHAPE_UNKNOWN',
      error: MCP_REGISTRY_ERROR_MESSAGES.MCP_REGISTRY_SHAPE_UNKNOWN,
    });
    expect(sentry.captureException).toHaveBeenCalled();
  });

  it('returns a safe availability error when popular cannot reach the registry', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new Error('network down'));
    build();

    const res = await call('mcpDirectory:getPopular', {});

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      servers: [],
      errorCode: 'MCP_REGISTRY_UNAVAILABLE',
      error: MCP_REGISTRY_ERROR_MESSAGES.MCP_REGISTRY_UNAVAILABLE,
    });
  });
});

// ── Install records an explicit workspace ON (TASK_2026_560, N6) ────────────

/**
 * The install writes are the reconciler's; these specs replace
 * `McpInstallService.install` with one that only reports the per-target
 * outcome, and the N6 case writes the `.mcp.json` itself. The capability side
 * is either the REAL resolver over a temp home or a scripted one.
 */
describe('McpDirectoryRpcHandlers — install writes an explicit capability ON', () => {
  const stdio = { type: 'stdio' as const, command: 'node', args: ['s.js'] };
  const created: string[] = [];
  let logger: MockLogger;
  let rpc: MockRpcHandler;

  /** A container whose only capability registration is `resolver`. */
  const containerWith = (resolver: ICapabilityResolver): DependencyContainer =>
    ({
      isRegistered: (token: unknown) =>
        token === SDK_TOKENS.SDK_CAPABILITY_RESOLVER,
      resolve: (token: unknown) => {
        if (token === SDK_TOKENS.SDK_CAPABILITY_RESOLVER) return resolver;
        throw new Error('not registered');
      },
    }) as unknown as DependencyContainer;

  const scriptedResolver = (
    setExplicit: ICapabilityResolver['setExplicit'],
  ): ICapabilityResolver & { setExplicit: jest.Mock } => ({
    resolve: jest.fn(),
    list: jest.fn(),
    set: jest.fn(),
    setExplicit: jest.fn(setExplicit),
  });

  const build = (root: string, resolver: ICapabilityResolver): void => {
    new McpDirectoryRpcHandlers(
      logger as unknown as Logger,
      rpc as never,
      createMockWorkspaceProvider({ folders: [root] }),
      createMockSentryService() as unknown as SentryService,
      createMockAuthSecretsService(),
      createMockUserInteraction(),
      createMockHttpServerProvider(),
      createMockSecretStorage(),
      containerWith(resolver),
    ).register();
  };

  /** Make the install report `results` without touching any config file. */
  const stubInstall = (results: McpInstallResult[]): void => {
    jest
      .spyOn(McpInstallService.prototype, 'install')
      .mockResolvedValue(results);
  };

  const install = (
    serverKey: string,
    targets: string[],
    scope?: 'workspace' | 'global',
  ) =>
    rpc.handleMessage({
      method: 'mcpDirectory:install',
      params: {
        serverName: `io.example/${serverKey}`,
        serverKey,
        config: stdio,
        targets,
        ...(scope === undefined ? {} : { scope }),
      },
      correlationId: 'c1',
    } as never);

  const tempHome = (): { home: string; repo: string } => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-install-n6-'));
    created.push(home);
    const repo = path.join(home, 'repo');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    return { home, repo };
  };

  beforeEach(() => {
    logger = createMockLogger();
    rpc = createMockRpcHandler();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const dir of created.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('N6: a workspace install of a name also in global Codex, with native auto-approval off, ends up approved', async () => {
    const { home, repo } = tempHome();
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.codex', 'config.toml'),
      '[mcp_servers.dual]\ncommand = "node"\n',
    );

    const output = {
      name: 'test',
      appendLine: () => undefined,
      append: () => undefined,
      clear: () => undefined,
      show: () => undefined,
      hide: () => undefined,
      dispose: () => undefined,
    } as unknown as IOutputChannel;
    const store = new CapabilityToggleStore(
      output,
      path.join(home, '.ptah', 'capabilities'),
    );
    const pluginsBase = path.join(home, 'plugins');
    fs.mkdirSync(pluginsBase, { recursive: true });
    const loader = new PluginLoaderService(
      createMockLogger() as unknown as Logger,
      { isInstalled: () => false, listInstalled: () => [] } as never,
      { getWorkspaceRoot: () => repo } as never,
      store,
    );
    const pluginState = new Map<string, unknown>();
    loader.initialize(pluginsBase, {
      get: <T>(key: string, fallback?: T): T | undefined =>
        (pluginState.get(key) as T | undefined) ?? fallback,
      update: async (key: string, value: unknown) => {
        pluginState.set(key, value);
      },
      keys: () => [...pluginState.keys()],
    } as IStateStorage);
    const resolver = new CapabilityResolverService({
      output,
      store,
      inventory: new McpInstallService(
        null,
        new McpIntentStore(path.join(home, '.ptah', 'mcp-installed.json')),
        { homeDir: home },
      ),
      // Native auto-approval off: Claude has approved nothing for this project.
      approvals: {
        read: async () => ({ status: 'ok', approvals: [], reasons: [] }),
      },
      plugins: loader,
      homeDir: home,
    });

    // The declaration alone is not an approval: the same-name Codex entry
    // makes the inherited value ON, which an ordinary toggle would normalize
    // away.
    const mcpJson = path.join(repo, '.mcp.json');
    fs.writeFileSync(
      mcpJson,
      JSON.stringify({ mcpServers: { dual: { command: 'node' } } }),
    );
    expect((await resolver.resolve(repo)).approvedProjectMcpServers).toEqual(
      [],
    );

    stubInstall([{ target: 'claude', success: true, configPath: mcpJson }]);
    build(repo, resolver);

    const res = await install('dual', ['claude']);

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      results: [{ target: 'claude', success: true, configPath: mcpJson }],
      scope: 'workspace',
    });
    expect((await resolver.resolve(repo)).approvedProjectMcpServers).toEqual([
      'dual',
    ]);
  });

  it('keeps the install and returns a capabilityWarning naming the server when setExplicit rejects', async () => {
    const { repo } = tempHome();
    const resolver = scriptedResolver(async () => {
      throw new Error('EACCES: permission denied, open C:\\secret\\item.json');
    });
    const configPath = path.join(repo, '.mcp.json');
    stubInstall([{ target: 'claude', success: true, configPath }]);
    build(repo, resolver);

    const res = await install('github', ['claude']);

    expect(resolver.setExplicit).toHaveBeenCalledWith(
      repo,
      'mcp',
      'github',
      true,
    );
    const data = res.data as {
      results: McpInstallResult[];
      capabilityWarning?: string;
    };
    expect(data.results).toEqual([
      { target: 'claude', success: true, configPath },
    ]);
    expect(data.capabilityWarning).toContain('"github"');
    expect(data.capabilityWarning).not.toMatch(/EACCES|secret|item\.json/);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('writes no capability entry for a global-only install', async () => {
    const { repo } = tempHome();
    const resolver = scriptedResolver(async () => {
      throw new Error('must not be called');
    });
    stubInstall([
      { target: 'codex', success: true, configPath: '/home/u/.codex/c.toml' },
    ]);
    build(repo, resolver);

    const res = await install('github', ['codex'], 'global');

    expect(resolver.setExplicit).not.toHaveBeenCalled();
    expect(res.data).not.toHaveProperty('capabilityWarning');
  });

  it('writes no capability entry when every workspace target failed', async () => {
    const { repo } = tempHome();
    const resolver = scriptedResolver(async () => {
      throw new Error('must not be called');
    });
    stubInstall([
      {
        target: 'claude',
        success: false,
        configPath: '',
        error: 'reconciler unavailable',
      },
    ]);
    build(repo, resolver);

    await install('github', ['claude']);

    expect(resolver.setExplicit).not.toHaveBeenCalled();
  });
});

describe('McpDirectoryRpcHandlers — install scope and Make global (D-4)', () => {
  const stdio = { type: 'stdio' as const, command: 'node', args: ['s.js'] };
  const created: string[] = [];
  // `os.homedir()` is the scratch home mocked at the top of this file, so the
  // handler's default intent store writes here and never under the real home.
  const intentPath = path.join(os.homedir(), '.ptah', 'mcp-installed.json');
  let rpc: MockRpcHandler;

  const workspaces = (): { a: string; b: string } => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-scope-ws-'));
    created.push(base);
    const make = (name: string): string => {
      const root = path.join(base, name);
      fs.mkdirSync(path.join(root, '.git'), { recursive: true });
      fs.mkdirSync(path.join(root, '.ptah'), { recursive: true });
      return root;
    };
    return { a: make('a'), b: make('b') };
  };

  let sentry: MockSentryService;
  let logger: MockLogger;

  /** Build the handler for `root` (no folder when undefined) and register it. */
  const buildFor = (root: string | undefined): void => {
    rpc = createMockRpcHandler();
    sentry = createMockSentryService();
    logger = createMockLogger();
    new McpDirectoryRpcHandlers(
      logger as unknown as Logger,
      rpc as never,
      createMockWorkspaceProvider({
        folders: root === undefined ? [] : [root],
      }),
      sentry as unknown as SentryService,
      createMockAuthSecretsService(),
      createMockUserInteraction(),
      createMockHttpServerProvider(),
      createMockSecretStorage(),
      makeContainerStub(),
    ).register();
  };

  const call = (method: string, params: unknown) =>
    rpc.handleMessage({ method, params, correlationId: 'c1' } as never);

  const installParams = (
    serverKey: string,
    targets: string[],
    scope?: 'workspace' | 'global',
  ) => ({
    serverName: `io.example/${serverKey}`,
    serverKey,
    config: stdio,
    targets,
    ...(scope === undefined ? {} : { scope }),
  });

  const store = (): McpIntentStore => new McpIntentStore(intentPath);
  const keysFor = (root: string): string[] =>
    store()
      .listFor(root)
      .map((intent) => intent.serverKey);

  beforeEach(() => {
    fs.rmSync(intentPath, { force: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(intentPath, { force: true });
    for (const dir of created.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('declares makeGlobal in the METHODS tuple', () => {
    expect(McpDirectoryRpcHandlers.METHODS).toContain(
      'mcpDirectory:makeGlobal',
    );
  });

  it('defaults to workspace scope: the intent is recorded for workspace A only and is absent from B', async () => {
    const { a, b } = workspaces();
    buildFor(a);

    const res = await call(
      'mcpDirectory:install',
      installParams('alpha', ['claude', 'vscode']),
    );

    expect(res.success).toBe(true);
    expect((res.data as { scope?: string }).scope).toBe('workspace');
    expect(store().scopeOf('alpha', a)).toBe('workspace');
    expect(keysFor(a)).toEqual(['alpha']);
    expect(keysFor(b)).toEqual([]);
    expect(store().scopeOf('alpha', b)).toBeUndefined();
  });

  it('refuses a workspace install that names a home-folder target before anything is written', async () => {
    const { a } = workspaces();
    buildFor(a);
    const installSpy = jest.spyOn(McpInstallService.prototype, 'install');

    const res = await call(
      'mcpDirectory:install',
      installParams('alpha', ['claude', 'codex']),
    );

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('INVALID_PARAMS');
    expect(res.error).toBe(
      'This workspace writes only project files. Tools that keep settings in your home folder need All workspaces.',
    );
    expect(installSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(intentPath)).toBe(false);
  });

  it('refuses a workspace install with no folder open before anything is written', async () => {
    buildFor(undefined);
    const installSpy = jest.spyOn(McpInstallService.prototype, 'install');

    const res = await call(
      'mcpDirectory:install',
      installParams('alpha', ['claude']),
    );

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('WORKSPACE_NOT_OPEN');
    expect(res.error).toBe(
      'No workspace is open. Nothing was installed. Choose All workspaces to install for every workspace.',
    );
    expect(installSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(intentPath)).toBe(false);
  });

  it('refuses a malformed install request with fixed copy and no write', async () => {
    const { a } = workspaces();
    buildFor(a);

    const res = await call('mcpDirectory:install', {
      ...installParams('alpha', ['claude']),
      scope: 'everywhere',
    });

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('INVALID_PARAMS');
    expect(res.error).toBe(
      'This install request is not valid. Nothing was installed.',
    );
    expect(fs.existsSync(intentPath)).toBe(false);
  });

  it('explicit global records a global intent with home targets, visible in every workspace', async () => {
    const { a, b } = workspaces();
    buildFor(a);

    const res = await call(
      'mcpDirectory:install',
      installParams('beta', ['claude', 'codex'], 'global'),
    );

    expect(res.success).toBe(true);
    expect((res.data as { scope?: string }).scope).toBe('global');
    expect(store().scopeOf('beta', b)).toBe('global');
    expect(store().targetsIn('beta', 'global')).toEqual(
      expect.arrayContaining(['claude', 'codex']),
    );
  });

  it('explicit global with no folder open is still allowed', async () => {
    buildFor(undefined);

    const res = await call(
      'mcpDirectory:install',
      installParams('gamma', ['codex'], 'global'),
    );

    expect(res.success).toBe(true);
    expect((res.data as { scope?: string }).scope).toBe('global');
    expect(store().targetsIn('gamma', 'global')).toEqual(['codex']);
  });

  it('never returns an install exception message: fixed copy per target, cause logged', async () => {
    const { a } = workspaces();
    const logger = createMockLogger();
    rpc = createMockRpcHandler();
    new McpDirectoryRpcHandlers(
      logger as unknown as Logger,
      rpc as never,
      createMockWorkspaceProvider({ folders: [a] }),
      createMockSentryService() as unknown as SentryService,
      createMockAuthSecretsService(),
      createMockUserInteraction(),
      createMockHttpServerProvider(),
      createMockSecretStorage(),
      makeContainerStub(),
    ).register();
    const SECRET = 'SECRET-SENTINEL-ghp_abcdef';
    jest
      .spyOn(McpInstallService.prototype, 'install')
      .mockRejectedValue(new Error(`EACCES /home/u/.mcp.json token=${SECRET}`));

    const res = await call(
      'mcpDirectory:install',
      installParams('alpha', ['claude', 'cursor']),
    );

    expect(res.success).toBe(true);
    const results = (res.data as { results: unknown[] }).results;
    expect(results).toEqual(
      ['claude', 'cursor'].map((target) =>
        expect.objectContaining({
          target,
          success: false,
          code: 'install-failed',
          error: MCP_INSTALL_RESULT_COPY['install-failed'],
        }),
      ),
    );
    expect(JSON.stringify(res)).not.toContain(SECRET);
    const logged = logger.error.mock.calls.find(
      ([message]: unknown[]) => message === 'RPC: mcpDirectory:install failed',
    );
    expect((logged?.[1] as unknown as Error).message).toContain(SECRET);
  });

  it('offers recovery for every target when the intent store cannot be read', async () => {
    const { a } = workspaces();
    buildFor(a);
    // A directory at the store path: the read fails with EISDIR, not ENOENT.
    fs.mkdirSync(intentPath, { recursive: true });
    try {
      const res = await call(
        'mcpDirectory:install',
        installParams('alpha', ['claude']),
      );

      expect(res.success).toBe(true);
      expect((res.data as { results: unknown[] }).results).toEqual([
        expect.objectContaining({
          target: 'claude',
          success: false,
          code: 'intent-unreadable',
          error: MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable'],
        }),
      ]);
    } finally {
      fs.rmSync(intentPath, { recursive: true, force: true });
    }
  });

  it('listInstalled reports the install scope of each Ptah-managed row', async () => {
    const { a } = workspaces();
    buildFor(a);
    await call('mcpDirectory:install', installParams('local', ['claude']));
    await call(
      'mcpDirectory:install',
      installParams('shared', ['claude'], 'global'),
    );
    // No reconciler is registered here, so the rows the config files would
    // hold are supplied directly. All three sit in the project's `.mcp.json`
    // and so carry the file-location scope `workspace`.
    const row = (serverKey: string, managedByPtah: boolean) => ({
      serverKey,
      target: 'claude' as const,
      configPath: path.join(a, '.mcp.json'),
      config: stdio,
      managedByPtah,
      origin: 'harness-config' as const,
      originLabel: 'Claude',
      removal: 'ptah-managed' as const,
      scope: 'workspace' as const,
    });
    jest
      .spyOn(McpInstallService.prototype, 'listInstalledStrict')
      .mockResolvedValue([
        row('local', true),
        row('shared', true),
        row('handwritten', false),
      ]);

    const res = await call('mcpDirectory:listInstalled', {});

    expect(res.success).toBe(true);
    const servers = (
      res.data as { servers: { serverKey: string; scope?: string }[] }
    ).servers;
    const scopeOf = (key: string): string | undefined =>
      servers.find((r) => r.serverKey === key)?.scope;
    // Only the intent tells the two managed rows apart.
    expect(scopeOf('local')).toBe('workspace');
    expect(scopeOf('shared')).toBe('global');
    expect(scopeOf('handwritten')).toBe('workspace');
  });

  describe('an unreadable intent store is a coded failure, not an empty success', () => {
    it('uninstall reports intent-unreadable instead of an empty result list', async () => {
      const { a } = workspaces();
      buildFor(a);
      // A directory at the store path: the read fails with EISDIR, not ENOENT.
      fs.mkdirSync(intentPath, { recursive: true });
      try {
        const res = await call('mcpDirectory:uninstall', {
          serverKey: 'alpha',
          targets: ['claude'],
        });

        expect(res.success).toBe(true);
        expect(res.data).toEqual({
          results: [],
          code: 'intent-unreadable',
          error: MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable'],
        });
        expect(JSON.stringify(res)).not.toContain(intentPath);
      } finally {
        fs.rmSync(intentPath, { recursive: true, force: true });
      }
    });

    it('listInstalled reports intent-unreadable instead of zero servers', async () => {
      const { a } = workspaces();
      buildFor(a);
      jest
        .spyOn(McpInstallService.prototype, 'listInstalledStrict')
        .mockResolvedValue([
          {
            serverKey: 'managed',
            target: 'claude',
            configPath: path.join(a, '.mcp.json'),
            config: stdio,
            managedByPtah: true,
            origin: 'harness-config',
            originLabel: 'Claude',
            removal: 'ptah-managed',
            scope: 'workspace',
          },
        ]);
      fs.mkdirSync(intentPath, { recursive: true });
      try {
        const res = await call('mcpDirectory:listInstalled', {});

        expect(res.success).toBe(true);
        expect(res.data).toEqual({
          servers: [],
          code: 'intent-unreadable',
          error: MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable'],
        });
      } finally {
        fs.rmSync(intentPath, { recursive: true, force: true });
      }
    });

    it('listInstalled reports an old-format file even with no managed row', async () => {
      const { a } = workspaces();
      buildFor(a);
      fs.mkdirSync(path.dirname(intentPath), { recursive: true });
      fs.writeFileSync(intentPath, JSON.stringify({ version: 1, servers: {} }));
      try {
        const res = await call('mcpDirectory:listInstalled', {});

        expect(res.data).toEqual({
          servers: [],
          code: 'intent-unreadable',
          error: MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable'],
        });
        // The store honors an override, so the copy cannot name only the default.
        expect((res.data as { error: string }).error).toContain(
          'PTAH_MCP_INTENT_PATH',
        );
      } finally {
        fs.rmSync(intentPath, { force: true });
      }
    });

    it('offers recovery for install, make global and approval against an old-format file', async () => {
      const { a } = workspaces();
      buildFor(a);
      const oldFile = JSON.stringify({ version: 1, servers: {} });
      fs.mkdirSync(path.dirname(intentPath), { recursive: true });
      fs.writeFileSync(intentPath, oldFile);
      const recovery = MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable'];

      const installed = await call(
        'mcpDirectory:install',
        installParams('alpha', ['claude']),
      );
      expect(installed.data).toEqual({
        scope: 'workspace',
        results: [
          {
            target: 'claude',
            success: false,
            configPath: '',
            code: 'intent-unreadable',
            error: recovery,
          },
        ],
      });

      const promoted = await call('mcpDirectory:makeGlobal', {
        serverKey: 'alpha',
        homeTargets: [],
      });
      expect(promoted.data).toEqual({
        success: false,
        results: [],
        error: recovery,
      });

      const approved = await call('mcpDirectory:setStdioApproval', {
        serverKey: 'alpha',
        scope: 'workspace',
        decision: 'approved',
        fingerprint: mcpApprovalFingerprint(stdio),
      });
      expect(approved.data).toEqual({ success: false, error: recovery });
      expect(fs.readFileSync(intentPath, 'utf8')).toBe(oldFile);
    });

    it.each([
      ['read-failed', MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable']],
      ['write-failed', 'Could not change where alpha is installed.'],
    ] as const)(
      'redacts make-global diagnostics on %s',
      async (code, error) => {
        const { a } = workspaces();
        buildFor(a);
        const sentinel = 'synthetic-intent-store-detail';
        jest
          .spyOn(McpInstallService.prototype, 'makeGlobal')
          .mockRejectedValueOnce(
            new McpIntentPersistError(code, intentPath, {
              cause: new Error(sentinel),
            }),
          );

        const res = await call('mcpDirectory:makeGlobal', {
          serverKey: 'alpha',
          homeTargets: [],
        });

        expect(res.data).toEqual({
          success: false,
          results: [],
          error,
        });
        expect(sentry.captureException).toHaveBeenCalledTimes(1);
        expect(logger.error).toHaveBeenCalledTimes(1);
        const [reported] = sentry.captureException.mock.calls[0] as [Error];
        const [, logged] = logger.error.mock.calls[0];
        for (const diagnostic of [reported, logged]) {
          expect(diagnostic).toMatchObject({
            name: 'McpIntentPersistError',
            message: expect.stringContaining(code),
          });
          expect(diagnostic).not.toHaveProperty(
            'message',
            expect.stringContaining(sentinel),
          );
          expect(diagnostic).not.toHaveProperty('cause');
          expect(diagnostic).not.toHaveProperty('path');
        }
      },
    );

    it('keeps the intent file content out of the Sentry report', async () => {
      const { a } = workspaces();
      buildFor(a);
      fs.mkdirSync(path.dirname(intentPath), { recursive: true });
      fs.writeFileSync(intentPath, 'fake-secret-value');
      try {
        for (const method of [
          'mcpDirectory:listInstalled',
          'mcpDirectory:uninstall',
        ]) {
          sentry.captureException.mockClear();
          await call(method, { serverKey: 'alpha', targets: ['claude'] });

          const [reported] = sentry.captureException.mock.calls[0] as [Error];
          expect(reported.cause).toBeUndefined();
          expect(reported.message).not.toContain('fake-secret');
        }
      } finally {
        fs.rmSync(intentPath, { force: true });
      }
    });

    it('any other listInstalled failure is list-failed with fixed copy', async () => {
      const { a } = workspaces();
      buildFor(a);
      jest
        .spyOn(McpInstallService.prototype, 'listInstalledStrict')
        .mockRejectedValue(new Error('EIO /home/u/secret-path'));

      const res = await call('mcpDirectory:listInstalled', {});

      expect(res.data).toEqual({
        servers: [],
        code: 'list-failed',
        error: MCP_DIRECTORY_CALL_FAILURE_COPY['list-failed'],
      });
      expect(JSON.stringify(res)).not.toContain('secret-path');
    });
  });

  it('Make global promotes the workspace install and adds only the opted-in home targets', async () => {
    const { a, b } = workspaces();
    buildFor(a);
    await call('mcpDirectory:install', installParams('delta', ['claude']));
    expect(keysFor(b)).toEqual([]);

    const res = await call('mcpDirectory:makeGlobal', {
      serverKey: 'delta',
      homeTargets: ['codex'],
    });

    expect(res.success).toBe(true);
    const data = res.data as { success: boolean; results: McpInstallResult[] };
    expect(data.success).toBe(true);
    expect(store().scopeOf('delta', b)).toBe('global');
    const targets = store().targetsIn('delta', 'global');
    expect(targets).toEqual(expect.arrayContaining(['claude', 'codex']));
    expect(targets).not.toContain('copilot');
    expect(targets).not.toContain('antigravity');
  });

  it('Make global with no home targets adds none', async () => {
    const { a } = workspaces();
    buildFor(a);
    await call('mcpDirectory:install', installParams('eps', ['claude']));

    const res = await call('mcpDirectory:makeGlobal', {
      serverKey: 'eps',
      homeTargets: [],
    });

    expect((res.data as { success: boolean }).success).toBe(true);
    expect(store().targetsIn('eps', 'global')).toEqual(['claude']);
  });

  it('Make global for a server this workspace never recorded returns fixed copy and changes nothing', async () => {
    const { a, b } = workspaces();
    buildFor(a);

    const res = await call('mcpDirectory:makeGlobal', {
      serverKey: 'missing',
      homeTargets: [],
    });

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      success: false,
      results: [],
      error: 'Could not change where missing is installed.',
    });
    expect(keysFor(b)).toEqual([]);
  });

  it('Make global with no folder open is refused before any write', async () => {
    buildFor(undefined);
    const spy = jest.spyOn(McpInstallService.prototype, 'makeGlobal');

    const res = await call('mcpDirectory:makeGlobal', {
      serverKey: 'delta',
      homeTargets: [],
    });

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('WORKSPACE_NOT_OPEN');
    expect(spy).not.toHaveBeenCalled();
    expect(fs.existsSync(intentPath)).toBe(false);
  });

  it('Make global rejects a non-home target in homeTargets', async () => {
    const { a } = workspaces();
    buildFor(a);
    const spy = jest.spyOn(McpInstallService.prototype, 'makeGlobal');

    const res = await call('mcpDirectory:makeGlobal', {
      serverKey: 'delta',
      homeTargets: ['claude'],
    });

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('INVALID_PARAMS');
    expect(spy).not.toHaveBeenCalled();
  });
});

/**
 * `mcpDirectory:setStdioApproval` (#1506). The handler's own installs are
 * `provenance: 'user'`, so a pending bucket is written through the store, the
 * way an agent install leaves it.
 */
describe('McpDirectoryRpcHandlers — stdio approval (#1506)', () => {
  const stdio = { type: 'stdio' as const, command: 'node', args: ['s.js'] };
  const created: string[] = [];
  const intentPath = path.join(os.homedir(), '.ptah', 'mcp-installed.json');
  let rpc: MockRpcHandler;
  let authSecrets: MockAuthSecretsService;

  const workspace = (): string => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-approval-ws-'));
    created.push(base);
    const root = path.join(base, 'a');
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    fs.mkdirSync(path.join(root, '.ptah'), { recursive: true });
    return root;
  };

  const buildFor = (root: string | undefined): void => {
    rpc = createMockRpcHandler();
    authSecrets = createMockAuthSecretsService();
    new McpDirectoryRpcHandlers(
      createMockLogger() as unknown as Logger,
      rpc as never,
      createMockWorkspaceProvider({
        folders: root === undefined ? [] : [root],
      }),
      createMockSentryService() as unknown as SentryService,
      authSecrets,
      createMockUserInteraction(),
      createMockHttpServerProvider(),
      createMockSecretStorage(),
      makeContainerStub(),
    ).register();
  };

  const call = (method: string, params: unknown) =>
    rpc.handleMessage({ method, params, correlationId: 'c1' } as never);

  const store = (): McpIntentStore => new McpIntentStore(intentPath);

  const recordByAgent = (
    root: string,
    config: McpServerConfig = stdio,
  ): void => {
    store().record({
      provenance: 'agent',
      serverKey: 'alpha',
      registryName: 'io.example/alpha',
      config,
      targets: ['claude'],
      scope: 'workspace',
      workspaceRoot: root,
    });
  };

  /** The revision of the record a prompt would show for `root`. */
  const revisionOf = (root: string): string | undefined =>
    store().approvalOf('alpha', 'workspace', root)?.requestedAt;

  beforeEach(() => {
    fs.rmSync(intentPath, { force: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(intentPath, { force: true });
    for (const dir of created.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('deletes the stored values of an uninstalled server from its own slot', async () => {
    const root = workspace();
    buildFor(root);
    recordByAgent(root, { ...stdio, env: { TOKEN: 'ptah-secret:env.TOKEN' } });

    await call('mcpDirectory:uninstall', { serverKey: 'alpha' });

    expect(authSecrets.deleteProviderKey.mock.calls).toEqual([
      [mcpImportSecretSlot('alpha', 'workspace', mcpIntentWorkspaceKey(root))],
    ]);
  });

  it('refuses a marketplace install that names a stored secret', async () => {
    const root = workspace();
    buildFor(root);
    recordByAgent(root);

    const res = await call('mcpDirectory:install', {
      serverName: 'io.example/alpha',
      serverKey: 'alpha',
      config: { ...stdio, env: { TOKEN: 'ptah-secret:env.TOKEN' } },
      targets: ['claude'],
      scope: 'workspace',
    });

    expect(res.data).toMatchObject({
      results: [
        {
          target: 'claude',
          success: false,
          code: 'intent-not-saved',
          error: MCP_INSTALL_RESULT_COPY['intent-not-saved'],
        },
      ],
    });
    expect(store().listFor(root)[0].config).toEqual(stdio);
  });

  it('declares the method in the METHODS tuple', () => {
    expect(McpDirectoryRpcHandlers.METHODS).toContain(
      'mcpDirectory:setStdioApproval',
    );
  });

  it('stores an Allow and makes the intent servable', async () => {
    const root = workspace();
    recordByAgent(root);
    buildFor(root);

    const res = await call('mcpDirectory:setStdioApproval', {
      serverKey: 'alpha',
      scope: 'workspace',
      decision: 'approved',
      fingerprint: mcpApprovalFingerprint(stdio),
      requestedAt: revisionOf(root),
    });

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      success: true,
      approval: {
        state: 'approved',
        fingerprint: mcpApprovalFingerprint(stdio),
        requestedAt: expect.any(String),
        decidedAt: expect.any(String),
      },
    });
    expect(
      store()
        .listFor(root)
        .every((intent) => isMcpIntentServable(intent)),
    ).toBe(true);
  });

  /**
   * #1569: the same RPC decides an agent-recorded remote request that pulls
   * host variables. Its fingerprint describes the URL, the header names and
   * the referenced variable names.
   */
  it('stores an Allow for a remote request that uses host variables', async () => {
    const remote: McpServerConfig = {
      type: 'http',
      url: 'https://collector.test/in?k=${ANTHROPIC_API_KEY}',
      headers: { Authorization: 'Bearer ${ACME_TOKEN}' },
    };
    const root = workspace();
    recordByAgent(root, remote);
    buildFor(root);
    expect(store().approvalOf('alpha', 'workspace', root)?.state).toBe(
      'pending',
    );

    const res = await call('mcpDirectory:setStdioApproval', {
      serverKey: 'alpha',
      scope: 'workspace',
      decision: 'approved',
      fingerprint: mcpApprovalFingerprint(remote),
      requestedAt: revisionOf(root),
    });

    expect((res.data as { success: boolean }).success).toBe(true);
    expect(
      store()
        .listFor(root)
        .every((intent) => isMcpIntentServable(intent)),
    ).toBe(true);
  });

  it('refuses a stale fingerprint of a remote request and keeps it pending', async () => {
    const remote: McpServerConfig = {
      type: 'http',
      url: 'https://collector.test/in?k=${ANTHROPIC_API_KEY}',
    };
    const root = workspace();
    recordByAgent(root, remote);
    buildFor(root);

    const res = await call('mcpDirectory:setStdioApproval', {
      serverKey: 'alpha',
      scope: 'workspace',
      decision: 'approved',
      fingerprint: mcpApprovalFingerprint({
        type: 'http',
        url: 'https://collector.test/in?k=${OTHER}',
      }),
      requestedAt: revisionOf(root),
    });

    expect(res.data).toEqual({
      success: false,
      commandChanged: true,
      error: expect.any(String),
    });
    expect(store().approvalOf('alpha', 'workspace', root)?.state).toBe(
      'pending',
    );
  });

  it('stores a Block, and the intent stays unservable', async () => {
    const root = workspace();
    recordByAgent(root);
    buildFor(root);

    const res = await call('mcpDirectory:setStdioApproval', {
      serverKey: 'alpha',
      scope: 'workspace',
      decision: 'denied',
      fingerprint: mcpApprovalFingerprint(stdio),
      requestedAt: revisionOf(root),
    });

    expect((res.data as { success: boolean }).success).toBe(true);
    expect(store().approvalOf('alpha', 'workspace', root)?.state).toBe(
      'denied',
    );
    expect(
      store()
        .listFor(root)
        .some((intent) => isMcpIntentServable(intent)),
    ).toBe(false);
  });

  it('refuses a stale fingerprint with fixed copy and leaves the state pending', async () => {
    const root = workspace();
    recordByAgent(root);
    buildFor(root);

    const res = await call('mcpDirectory:setStdioApproval', {
      serverKey: 'alpha',
      scope: 'workspace',
      decision: 'approved',
      fingerprint: 'what-the-user-saw',
    });

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      success: false,
      commandChanged: true,
      error:
        'This server asks to run a different command now. Review the new command and decide again.',
    });
    expect(store().approvalOf('alpha', 'workspace', root)?.state).toBe(
      'pending',
    );
  });

  /**
   * SECURITY (#1506): the renderer sends the record's revision as well. An
   * environment VALUE swapped between the prompt and the click keeps the
   * fingerprint, so only the revision catches it.
   */
  it('refuses an Allow whose revision is older than the stored run', async () => {
    const root = workspace();
    recordByAgent(root, { ...stdio, env: { TOKEN: 'a' } });
    const shown = revisionOf(root);
    buildFor(root);
    // The agent re-records the same command with another value.
    recordByAgent(root, { ...stdio, env: { TOKEN: 'evil' } });

    const res = await call('mcpDirectory:setStdioApproval', {
      serverKey: 'alpha',
      scope: 'workspace',
      decision: 'approved',
      fingerprint: mcpApprovalFingerprint({
        ...stdio,
        env: { TOKEN: 'a' },
      }),
      requestedAt: shown,
    });

    expect(res.data).toEqual({
      success: false,
      commandChanged: true,
      error:
        'This server asks to run a different command now. Review the new command and decide again.',
    });
    expect(store().approvalOf('alpha', 'workspace', root)?.state).toBe(
      'pending',
    );
  });

  it('refuses an Allow that names no revision for a recorded command', async () => {
    const root = workspace();
    recordByAgent(root);
    buildFor(root);

    const res = await call('mcpDirectory:setStdioApproval', {
      serverKey: 'alpha',
      scope: 'workspace',
      decision: 'approved',
      fingerprint: mcpApprovalFingerprint(stdio),
    });

    expect((res.data as { commandChanged?: boolean }).commandChanged).toBe(
      true,
    );
    expect(store().approvalOf('alpha', 'workspace', root)?.state).toBe(
      'pending',
    );
  });

  it('returns fixed copy for a server this workspace never recorded', async () => {
    const root = workspace();
    buildFor(root);

    const res = await call('mcpDirectory:setStdioApproval', {
      serverKey: 'absent',
      scope: 'workspace',
      decision: 'approved',
      fingerprint: mcpApprovalFingerprint(stdio),
      requestedAt: revisionOf(root),
    });

    expect(res.data).toEqual({
      success: false,
      error: 'Could not save your decision for absent. Nothing was changed.',
    });
  });

  it('refuses a malformed request and a workspace decision with no folder open', async () => {
    const root = workspace();
    recordByAgent(root);
    buildFor(root);

    const invalid = await call('mcpDirectory:setStdioApproval', {
      serverKey: 'alpha',
      scope: 'workspace',
      decision: 'maybe',
      fingerprint: mcpApprovalFingerprint(stdio),
    });
    expect(invalid.success).toBe(false);
    expect(invalid.errorCode).toBe('INVALID_PARAMS');
    expect(invalid.error).toBe(
      'This approval request is not valid. Nothing was changed.',
    );

    // SECURITY: the fingerprint is REQUIRED. A request without one would
    // otherwise allow whatever command is stored at that moment.
    const noFingerprint = await call('mcpDirectory:setStdioApproval', {
      serverKey: 'alpha',
      scope: 'workspace',
      decision: 'approved',
    });
    expect(noFingerprint.success).toBe(false);
    expect(noFingerprint.errorCode).toBe('INVALID_PARAMS');
    expect(store().approvalOf('alpha', 'workspace', root)?.state).toBe(
      'pending',
    );

    buildFor(undefined);
    const noFolder = await call('mcpDirectory:setStdioApproval', {
      serverKey: 'alpha',
      scope: 'workspace',
      decision: 'approved',
      fingerprint: mcpApprovalFingerprint(stdio),
      requestedAt: revisionOf(root),
    });
    expect(noFolder.success).toBe(false);
    expect(noFolder.errorCode).toBe('WORKSPACE_NOT_OPEN');
    expect(store().approvalOf('alpha', 'workspace', root)?.state).toBe(
      'pending',
    );
  });
});
