import 'reflect-metadata';
import type { IProviderEnvResolver } from '../auth/provider-env-resolver.port';
import { fakeClaudeProviderEnvResolver, fakeProviderEnvResolver } from '../auth/testing/fake-provider-env-resolver';
import type { IAuthEnvProvider } from '../auth-env.port';

import { spawnSync } from 'node:child_process';
import * as os from 'os';

import type { Logger } from '@ptah-extension/vscode-core';
import type { IPlatformInfo } from '@ptah-extension/platform-core';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  claudeConnectionProviderId,
  CODEX_PROXY_TOKEN_PLACEHOLDER,
  OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
  providerSessionNativeRuntimeRequiredMessage,
  type AuthEnv,
  type EffectiveCapabilitySet,
  type ICapabilityResolver,
  type ModelPair,
} from '@ptah-extension/shared';
import {
  createMockLogger,
  createFakeAsyncGenerator,
  type MockLogger,
} from '@ptah-extension/shared/testing';

import type {
  ModelDispatchProvenanceTap,
  ModelDispatchRoute,
} from '../curator-llm-adapter/model-dispatch-provenance';
import {
  authEnvProviderId,
  getActiveProviderId,
} from './sdk-query-options-builder';
import {
  SdkQueryRunner,
  type OneShotRunInput,
} from './sdk-query-runner.service';
import type { OffThreadProcessSpawner } from './off-thread-process-spawner';
import { SdkError } from '../errors';
import { McpServersDeliveryRefusal } from './mcp-servers-delivery';
import { PTAH_CORE_SYSTEM_PROMPT } from '../prompt-harness';
import type { SdkRuntimeStateService } from './sdk-runtime-state.service';
import type { SdkModuleLoader } from './sdk-module-loader';
import type { SubagentHookHandler } from './subagent-hook-handler';
import type { CompactionConfigProvider } from './compaction-config-provider';
import type { SdkModelService } from './sdk-model-service';
import type { Query } from './session-lifecycle-manager';
import { EventEmitter } from 'node:events';
import type {
  Options as SdkQueryOptions,
  QueryFunction,
  SDKMessage,
  SDKUserMessage,
  SpawnOptions,
  SpawnedProcess,
} from '../types/sdk-types/claude-sdk.types';

function asLogger(mock: MockLogger): Logger {
  return mock as unknown as Logger;
}

/**
 * The interactive path takes an iterable prompt and never a string — a string
 * is what makes the SDK mark the query single-turn and close its input on the
 * first `result` (TASK_2026_472). These specs care about the runner's launch
 * seam, not about the prompt's contents, so an empty iterable is enough.
 */
function emptyPrompt(): AsyncIterable<SDKUserMessage> {
  return {
    async *[Symbol.asyncIterator]() {
      // yields nothing
    },
  };
}

function createFakeQuery(tag = 'fake'): Query & { close: jest.Mock } {
  const gen = createFakeAsyncGenerator<SDKMessage>([]);
  return {
    [Symbol.asyncIterator]: () =>
      gen as unknown as AsyncIterator<SDKMessage, void>,
    next: () => gen.next(),
    return: (value?: void) => gen.return(value as unknown as SDKMessage),
    throw: (e?: unknown) => gen.throw(e),
    interrupt: jest.fn().mockResolvedValue(undefined),
    setPermissionMode: jest.fn().mockResolvedValue(undefined),
    setModel: jest.fn().mockResolvedValue(undefined),
    streamInput: jest.fn().mockResolvedValue(undefined),
    close: jest.fn(),
    _tag: tag,
  } as unknown as Query & { close: jest.Mock };
}

function createRuntimeState(
  opts: {
    status?: 'available' | 'error';
    cliJsPath?: string | null;
    cliVersion?: string;
    initialized?: boolean;
  } = {},
): jest.Mocked<
  Pick<
    SdkRuntimeStateService,
    'getHealth' | 'getCliJsPath' | 'getCliVersion' | 'hasInitialized'
  >
> {
  return {
    getHealth: jest.fn().mockReturnValue({
      status: opts.status ?? 'available',
      lastCheck: Date.now(),
    }),
    getCliJsPath: jest.fn().mockReturnValue(opts.cliJsPath ?? null),
    getCliVersion: jest.fn().mockReturnValue(opts.cliVersion),
    hasInitialized: jest.fn().mockReturnValue(opts.initialized ?? true),
  };
}

function createModuleLoader(): jest.Mocked<
  Pick<
    SdkModuleLoader,
    'getQueryFunction' | 'getCliJsPath' | 'cachedCliVersionFor'
  >
> {
  return {
    getQueryFunction: jest.fn(),
    getCliJsPath: jest.fn().mockResolvedValue(null),
    cachedCliVersionFor: jest.fn().mockReturnValue(undefined),
  };
}

/**
 * A stand-in for `OffThreadProcessSpawner`. The real one is covered by
 * `off-thread-process-spawner.spec.ts` against real child processes; what these
 * specs pin is only that the runner HANDS the SDK a spawner at all.
 */
function createProcessSpawner(): { spawn: jest.Mock } {
  return { spawn: jest.fn() };
}

interface RunnerHarness {
  runner: SdkQueryRunner;
  logger: MockLogger;
  runtimeState: ReturnType<typeof createRuntimeState>;
  moduleLoader: ReturnType<typeof createModuleLoader>;
  queryFn: jest.Mock;
  subagentHooks: { createHooks: jest.Mock };
  processSpawner: ReturnType<typeof createProcessSpawner>;
  credentials: { issue: jest.Mock; revokeSubject: jest.Mock };
}

function makeRunner(
  opts: {
    runtimeState?: Parameters<typeof createRuntimeState>[0];
    queryFnImpl?: (params: {
      prompt: string | AsyncIterable<SDKUserMessage>;
      options: SdkQueryOptions;
    }) => Query;
    authEnv?: AuthEnv;
    extensionPath?: string;
    capabilityResolver?: ICapabilityResolver;
    provenanceTap?: ModelDispatchProvenanceTap | null;
    resolveModelId?: (model: string, envOverride?: AuthEnv) => string;
    providerEnvResolver?: IProviderEnvResolver;
    authEnvProvider?: Pick<IAuthEnvProvider, 'resolveActiveAuth'>;
  } = {},
): RunnerHarness {
  const logger = createMockLogger();
  const runtimeState = createRuntimeState(opts.runtimeState);
  const moduleLoader = createModuleLoader();
  const subagentHooks = {
    createHooks: jest.fn().mockReturnValue({}),
  };
  const compactionConfig = {
    getConfig: jest
      .fn()
      .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
  } as unknown as CompactionConfigProvider;
  const authEnv: AuthEnv = opts.authEnv ?? ({} as AuthEnv);
  // Mirrors the one branch of ModelResolver.resolve() these specs exercise: a
  // `claude-<tier>-*` id is remapped to the tier's env override when the
  // effective env defines one. Identity otherwise. The tier remap matters
  // because the identity clarification now names the RESOLVED model, so a
  // pass-through stub would hide whether the override env reached resolution.
  const resolveModelId =
    opts.resolveModelId ??
    ((m: string, envOverride?: AuthEnv): string => {
      const env = envOverride ?? authEnv;
      const tierVar = m.startsWith('claude-sonnet-')
        ? env.ANTHROPIC_DEFAULT_SONNET_MODEL
        : m.startsWith('claude-opus-')
          ? env.ANTHROPIC_DEFAULT_OPUS_MODEL
          : m.startsWith('claude-haiku-')
            ? env.ANTHROPIC_DEFAULT_HAIKU_MODEL
            : undefined;
      return tierVar && tierVar !== m ? tierVar : m;
    });
  const modelService = {
    resolveModelId: jest.fn(resolveModelId),
  } as unknown as SdkModelService;

  const defaultImpl = () => createFakeQuery('fresh');
  const queryFn = jest.fn(opts.queryFnImpl ?? defaultImpl);
  moduleLoader.getQueryFunction.mockResolvedValue(
    queryFn as unknown as QueryFunction,
  );

  const platformInfo = {
    extensionPath: opts.extensionPath ?? '/opt/ptah/resources/app.asar',
    globalStoragePath: '/opt/ptah-storage',
  };

  const processSpawner = createProcessSpawner();
  const credentials = {
    issue: jest.fn().mockReturnValue('test-token'),
    revokeSubject: jest.fn(),
  };

  // Stands in for the real per-scope resolver: a one-shot resolves to the
  // env of the provider it names, which in these specs is the caller's own
  // `input.auth.env` when it passes one, else the harness's ambient env read
  // at resolve time. The resolution names the provider that env belongs to.
  let currentOverride: AuthEnv | undefined;
  const defaultResolver = fakeProviderEnvResolver((scope) => {
    const vars = { ...(currentOverride ?? authEnv) };
    return {
      providerId: currentOverride ? scope.providerId : authEnvProviderId(vars),
      scopeKind: scope.kind,
      vars: vars as Readonly<Record<string, string>>,
    };
  });

  const runner = new SdkQueryRunner(
    asLogger(logger),
    runtimeState as unknown as SdkRuntimeStateService,
    moduleLoader as unknown as SdkModuleLoader,
    subagentHooks as unknown as SubagentHookHandler,
    compactionConfig,
    opts.providerEnvResolver ?? defaultResolver,
    modelService,
    platformInfo as unknown as IPlatformInfo,
    processSpawner as unknown as OffThreadProcessSpawner,
    opts.capabilityResolver ?? null,
    opts.provenanceTap ?? null,
    null,
    null,
    credentials,
    undefined,
    undefined,
    opts.authEnvProvider as IAuthEnvProvider | undefined,
  );

  const runOneShot = runner.runOneShot.bind(runner);
  runner.runOneShot = (input) => {
    currentOverride = input.auth?.env;
    return runOneShot(input);
  };

  return {
    runner,
    logger,
    runtimeState,
    moduleLoader,
    queryFn,
    subagentHooks,
    processSpawner,
    credentials,
  };
}

describe('SdkQueryRunner', () => {
  it('refuses a stale pinned ambient route before invoking the SDK', async () => {
    const h = makeRunner();
    const failure = new Error('Active provider changed.');
    let providerChanged = false;
    h.moduleLoader.getQueryFunction.mockImplementationOnce(async () => {
      providerChanged = true;
      return h.queryFn as unknown as QueryFunction;
    });
    const onProviderSubmit = jest.fn();
    const result = h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work/project',
      model: 'claude-sonnet-4-20250514',
      prompt: 'hi',
      mcpServerRunning: true,
      assertAmbientProviderCurrent: () => {
        if (providerChanged) throw failure;
      },
      onProviderSubmit,
    });
    await expect(result).rejects.toBe(failure);
    expect(onProviderSubmit).not.toHaveBeenCalled();
    expect(h.queryFn).not.toHaveBeenCalled();
  });

  it('issues and revokes an internal-query credential after close', async () => {
    const h = makeRunner();
    const result = await h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work/project',
      model: 'claude-sonnet-4-20250514',
      prompt: 'hi',
      mcpServerRunning: true,
    });
    const options = (
      h.queryFn.mock.calls[0] as [{ options: SdkQueryOptions }]
    )[0].options;
    expect(options.mcpServers?.['ptah']).toEqual(
      expect.objectContaining({
        headers: { Authorization: 'Bearer test-token' },
      }),
    );
    expect(h.credentials.issue).toHaveBeenCalledWith(
      {
        kind: 'internal-query',
        workspaceRoot: '/work/project',
        capability: 'privileged',
      },
      expect.stringMatching(/^claude-internal-query:/),
      15 * 60 * 1000,
    );
    const subject = h.credentials.issue.mock.calls[0][1] as string;
    result.close();
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(subject);
  });
  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('runOneShot — health gating', () => {
    it('throws SdkError when runtime health is not "available"', async () => {
      const h = makeRunner({ runtimeState: { status: 'error' } });

      await expect(
        h.runner.runOneShot({
          mode: 'oneShot',
          cwd: '/work',
          model: 'claude-sonnet-4-20250514',
          prompt: 'hi',
          mcpServerRunning: false,
        }),
      ).rejects.toBeInstanceOf(SdkError);

      expect(h.queryFn).not.toHaveBeenCalled();
    });

    it('invokes queryFn with bypassPermissions when health is available', async () => {
      const h = makeRunner();

      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: false,
      });

      expect(h.queryFn).toHaveBeenCalledTimes(1);
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      expect(params.prompt).toBe('hi');
      expect(params.options.permissionMode).toBe('bypassPermissions');
      expect(params.options.persistSession).toBe(false);
    });
  });

  /**
   * TASK_2026_853 (C AC7): the internal one-shot query keeps the claude_code
   * preset and still appends the full PTAH_CORE_SYSTEM_PROMPT after the core
   * prompt was trimmed, whatever tool access the caller requests.
   */
  describe('runOneShot — core prompt is still appended', () => {
    async function capturedSystemPrompt(
      extra: {
        toolAccess?: 'claude-code' | 'none';
        systemPromptAppend?: string;
      } = {},
    ): Promise<{ type?: string; preset?: string; append?: string }> {
      const h = makeRunner();
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work/project',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: false,
        ...extra,
      });
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      return params.options.systemPrompt as {
        type?: string;
        preset?: string;
        append?: string;
      };
    }

    it('appends PTAH_CORE_SYSTEM_PROMPT to the claude_code preset', async () => {
      const systemPrompt = await capturedSystemPrompt();
      expect(systemPrompt.type).toBe('preset');
      expect(systemPrompt.preset).toBe('claude_code');
      expect(systemPrompt.append).toContain(PTAH_CORE_SYSTEM_PROMPT);
    });

    it("still appends it when toolAccess is 'none'", async () => {
      const systemPrompt = await capturedSystemPrompt({ toolAccess: 'none' });
      expect(systemPrompt.append).toContain(PTAH_CORE_SYSTEM_PROMPT);
    });

    it('places a caller append after the core prompt', async () => {
      const systemPrompt = await capturedSystemPrompt({
        systemPromptAppend: 'CALLER-APPEND-MARKER',
      });
      const append = systemPrompt.append ?? '';
      expect(append.indexOf(PTAH_CORE_SYSTEM_PROMPT)).toBeGreaterThanOrEqual(0);
      expect(append.indexOf('CALLER-APPEND-MARKER')).toBeGreaterThan(
        append.indexOf(PTAH_CORE_SYSTEM_PROMPT),
      );
    });
  });

  /**
   * TASK_2026_576 (Batch 47): a one-shot whose prompt carries untrusted
   * repository text (the commit-message generator's staged diff) must not be
   * able to run any tool, whatever the prompt asks for.
   */
  describe('runOneShot — toolAccess', () => {
    async function capturedOptions(
      toolAccess: 'claude-code' | 'none' | undefined,
    ): Promise<SdkQueryOptions> {
      const h = makeRunner();
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work/project',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: true,
        mcpPort: 51820,
        toolAccess,
      });
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      return params.options;
    }

    it("'none' removes every built-in tool, every MCP server and skill", async () => {
      const options = await capturedOptions('none');
      expect(options.tools).toEqual([]);
      expect(options.mcpServers).toEqual({});
      expect(options.strictMcpConfig).toBe(true);
      expect(options.skills).toEqual([]);
    });

    it("'none' runs without bypassPermissions and pre-approves nothing", async () => {
      const options = await capturedOptions('none');
      expect(options.permissionMode).toBe('dontAsk');
      expect(options.allowDangerouslySkipPermissions).toBe(false);
      expect(options.allowedTools).toEqual([]);
    });

    it("'none' denies any tool the CLI still asks about", async () => {
      const options = await capturedOptions('none');
      const canUseTool = options.canUseTool;
      expect(canUseTool).toBeDefined();
      for (const tool of ['Bash', 'Read', 'Write', 'WebFetch', 'mcp__x__y']) {
        await expect(
          canUseTool?.(
            tool,
            {},
            {
              signal: new AbortController().signal,
              toolUseID: 't',
              requestId: 'r',
            },
          ),
        ).resolves.toEqual(expect.objectContaining({ behavior: 'deny' }));
      }
    });

    it.each([undefined, 'claude-code' as const])(
      'leaves the default (%s) on the Claude Code preset with bypassPermissions',
      async (toolAccess) => {
        const options = await capturedOptions(toolAccess);
        expect(options.tools).toEqual({
          type: 'preset',
          preset: 'claude_code',
        });
        expect(options.permissionMode).toBe('bypassPermissions');
        expect(options.allowDangerouslySkipPermissions).toBe(true);
        expect(options.canUseTool).toBeUndefined();
        expect(options.allowedTools).toBeUndefined();
        expect(Object.keys(options.mcpServers ?? {})).toContain('ptah');
      },
    );
  });

  describe('isInitialized — the pre-check headless callers need', () => {
    it('is false on a host that never initialized the SDK', () => {
      // `withEngine({ requireSdk: false })`. `runOneShot` would throw SdkError
      // here on every call, and a caller that cannot import SdkError
      // (`skill-synthesis` keeps zero SDK imports) can only read that as a
      // transport fault and retry it against a host that has no LLM at all.
      const h = makeRunner({
        runtimeState: { status: 'error', initialized: false },
      });
      expect(h.runner.isInitialized()).toBe(false);
    });

    it('is true for an initialized SDK even when its health is "error"', () => {
      // Deliberately NOT a health check: an errored SDK owns a retryable fault,
      // and answering false here would let a caller drop the work instead.
      const h = makeRunner({
        runtimeState: { status: 'error', initialized: true },
      });
      expect(h.runner.isInitialized()).toBe(true);
    });
  });

  describe('runOneShot — unsafe cwd is rewritten at the chokepoint', () => {
    async function capturedCwd(installCwd: string): Promise<string> {
      const h = makeRunner({
        extensionPath: `${installCwd}/resources/app.asar`,
      });
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: installCwd,
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: false,
      });
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      return params.options.cwd as string;
    }

    it('rewrites the app install dir to the user home so it never reaches the SDK', async () => {
      const installDir = '/home/dev/.local/programs/ptah';
      const cwd = await capturedCwd(installDir);
      expect(cwd).toBe(os.homedir());
      expect(cwd).not.toBe(installDir);
    });

    it('passes a real workspace cwd through untouched', async () => {
      const h = makeRunner();
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work/project',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: false,
      });
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      expect(params.options.cwd).toBe('/work/project');
    });

    it('rewrites an empty cwd to a safe directory', async () => {
      const h = makeRunner();
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: false,
      });
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      expect(params.options.cwd).toBe(os.homedir());
    });

    it('warns once per unsafe cwd while keeping every rewrite', async () => {
      const h = makeRunner({
        extensionPath: '/home/dev/.local/programs/ptah/resources/app.asar',
      });
      for (const cwd of ['', '', '/home/dev/.local/programs/ptah']) {
        await h.runner.runOneShot({
          mode: 'oneShot',
          cwd,
          model: 'claude-sonnet-4-20250514',
          prompt: 'hi',
          mcpServerRunning: false,
        });
      }
      expect(
        h.logger.warn.mock.calls.filter(([message]) =>
          String(message).includes('Unsafe one-shot cwd rewritten'),
        ),
      ).toHaveLength(2);
    });
  });

  /**
   * TASK_2026_364 blocker B3 — the one-shot query was the last anonymous Ptah
   * MCP consumer.
   *
   * A bare `http://localhost:{port}` cannot say which folder the caller belongs
   * to, so its path-resolving tool calls landed on whichever workspace was most
   * recently activated. Worse, `McpCallerWorkspaceResolver` now REFUSES an
   * anonymous caller outright when more than one folder is open, so every
   * `ptah_agent_*` call from a one-shot hard-failed in a two-folder window —
   * this query runs `bypassPermissions` and its system prompt tells the model
   * to spawn CLI agents.
   */
  describe('runOneShot — the MCP URL declares the query workspace', () => {
    async function capturedPtahMcpUrl(cwd: string): Promise<string> {
      const h = makeRunner();
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd,
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: true,
        mcpPort: 51820,
      });
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      const servers = params.options.mcpServers as Record<
        string,
        { url?: string }
      >;
      return servers['ptah'].url as string;
    }

    it('carries the /workspace/{encoded cwd} segment, never the bare origin', async () => {
      await expect(capturedPtahMcpUrl('/work/project')).resolves.toBe(
        'http://localhost:51820/workspace/%2Fwork%2Fproject',
      );
    });

    it('percent-encodes a Windows root, so no separator survives as a path segment', async () => {
      const url = await capturedPtahMcpUrl('D:\\projects\\ptah-extension');
      expect(url).toBe(
        'http://localhost:51820/workspace/D%3A%5Cprojects%5Cptah-extension',
      );
      // `harness-sync`'s `inferTransportType` reads a literal `/sse` anywhere in
      // a URL as an SSE endpoint. Encoding every separator is what makes that
      // impossible for a scoped URL, whatever the directory is called.
      expect(url.slice('http://localhost:51820/workspace/'.length)).not.toMatch(
        /[/\\]/,
      );
    });

    it('declares the SANITIZED cwd — the same directory the SDK is given', async () => {
      // An empty cwd is rewritten to the home directory before the SDK sees it;
      // the URL must name that directory too, not an anonymous origin.
      const url = await capturedPtahMcpUrl('');
      expect(url).toBe(
        `http://localhost:51820/workspace/${encodeURIComponent(os.homedir())}`,
      );
    });
  });

  /**
   * TASK_2026_560 (C5): one-shots carry the same capability flags as an
   * interactive session, or run strict MCP with ptah only and no skills when
   * the policy is unverified, the resolver is missing, or it throws (R8).
   */
  describe('runOneShot — capability policy', () => {
    function policy(
      overrides: Partial<EffectiveCapabilitySet> = {},
    ): EffectiveCapabilitySet {
      return {
        physicalRoot: '/work/project',
        policyKey: '/work/project',
        status: 'verified',
        reasons: [],
        ptahEnabled: true,
        deniedMcpServers: ['firecrawl'],
        approvedProjectMcpServers: ['repo-server'],
        deniedSkillNames: ['off-skill', 'plug:off-skill'],
        disabledPluginIds: ['plug'],
        harnessFingerprint: 'fp',
        ...overrides,
      };
    }

    async function oneShotOptions(
      capabilityResolver?: ICapabilityResolver,
    ): Promise<SdkQueryOptions> {
      const h = makeRunner({ capabilityResolver });
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work/project',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: true,
        mcpPort: 51820,
      });
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      return params.options;
    }

    function resolverFor(set: EffectiveCapabilitySet): {
      resolver: ICapabilityResolver;
      resolve: jest.Mock;
    } {
      const resolve = jest.fn().mockResolvedValue(set);
      return {
        resolver: { resolve } as unknown as ICapabilityResolver,
        resolve,
      };
    }

    it('resolves the policy for the one-shot cwd and applies the flag-tier lists', async () => {
      const { resolver, resolve } = resolverFor(policy());
      const options = await oneShotOptions(resolver);

      expect(resolve).toHaveBeenCalledWith('/work/project');
      expect(options.settings).toMatchObject({
        deniedMcpServers: [{ serverName: 'firecrawl' }],
        disabledMcpjsonServers: ['firecrawl'],
        enabledMcpjsonServers: ['repo-server'],
        skillOverrides: { 'off-skill': 'off', 'plug:off-skill': 'off' },
      });
      expect(options.strictMcpConfig).toBeUndefined();
      expect(options.skills).toBeUndefined();
      expect(Object.keys(options.mcpServers ?? {})).toEqual(['ptah']);
    });

    it('drops ptah when the verified policy turned it OFF', async () => {
      const { resolver } = resolverFor(policy({ ptahEnabled: false }));
      const options = await oneShotOptions(resolver);

      expect(options.mcpServers).toEqual({});
    });

    it('runs strict MCP with ptah only and no skills under an unverified policy', async () => {
      const { resolver } = resolverFor(
        policy({
          status: 'unverified',
          reasons: [{ path: '/x/imported.json', error: 'invalid JSON' }],
        }),
      );
      const options = await oneShotOptions(resolver);

      expect(options.strictMcpConfig).toBe(true);
      expect(options.skills).toEqual([]);
      expect(Object.keys(options.mcpServers ?? {})).toEqual(['ptah']);
      // Nothing from an unreadable policy reaches the flag tier.
      expect(options.settings).not.toHaveProperty('skillOverrides');
      expect(options.settings).not.toHaveProperty('enabledMcpjsonServers');
    });

    it('fails closed when no resolver is registered', async () => {
      const options = await oneShotOptions(undefined);

      expect(options.strictMcpConfig).toBe(true);
      expect(options.skills).toEqual([]);
      expect(Object.keys(options.mcpServers ?? {})).toEqual(['ptah']);
    });

    it('fails closed when the resolver throws', async () => {
      const resolver = {
        resolve: jest.fn().mockRejectedValue(new Error('boom')),
      } as unknown as ICapabilityResolver;
      const options = await oneShotOptions(resolver);

      expect(options.strictMcpConfig).toBe(true);
      expect(options.skills).toEqual([]);
    });
  });

  describe('MCP bearer stays off argv at the interactive funnels (TASK_2026_2392)', () => {
    const TOKEN = 'runner-sentinel-token';
    const withPtah = (path: string, env?: Record<string, string>): SdkQueryOptions => ({
      pathToClaudeCodeExecutable: path,
      ...(env ? { env } : {}),
      mcpServers: {
        ptah: {
          type: 'http',
          url: 'http://localhost:51820/session/s/workspace/w',
          headers: { Authorization: `Bearer ${TOKEN}` },
        },
      },
    });

    it('sends the servers over stdin to the detected Claude Code when its version reads them', () => {
      const h = makeRunner({
        runtimeState: { cliJsPath: '/opt/claude/cli.js', cliVersion: '2.1.333' },
      });
      h.queryFn.mockReturnValueOnce(createFakeQuery('fresh'));
      const options = withPtah('/opt/claude/cli.js');
      h.runner.invokeWithLoadedQuery(
        h.queryFn as unknown as QueryFunction,
        emptyPrompt(),
        options,
      );
      expect(options.mcpServersDelivery).toBe('initialize');
    });

    it('moves the bearer into the env for a Claude Code of unknown version', () => {
      const h = makeRunner({ runtimeState: { cliJsPath: '/opt/claude/cli.js' } });
      h.queryFn.mockReturnValueOnce(createFakeQuery('fresh'));
      const options = withPtah('/other/claude', {});
      h.runner.invokeWithLoadedQuery(
        h.queryFn as unknown as QueryFunction,
        emptyPrompt(),
        options,
      );
      expect(options.mcpServersDelivery).toBe('argv');
      expect(JSON.stringify(options.mcpServers)).not.toContain(TOKEN);
      expect(options.env?.['PTAH_MCP_HEADER_0'] === `Bearer ${TOKEN}`).toBe(true);
    });

    it('refuses a named launch that would need the env fallback, before any spawn', () => {
      const h = makeRunner();
      const env = { CERTIFIED: '1' };
      const options = withPtah('/certified/claude', env);
      expect(() =>
        h.runner.invokeNamedQuery(
          h.queryFn as unknown as QueryFunction,
          emptyPrompt(),
          options,
        ),
      ).toThrow(McpServersDeliveryRefusal);
      expect(h.queryFn).not.toHaveBeenCalled();
      expect(options.env).toEqual(env);
    });

    it('lets a named launch with stdin delivery through with its env intact', () => {
      const h = makeRunner();
      h.queryFn.mockReturnValueOnce(createFakeQuery('fresh'));
      const env = { CERTIFIED: '1' };
      const options: SdkQueryOptions = {
        ...withPtah('/certified/claude', env),
        mcpServersDelivery: 'initialize',
      };
      h.runner.invokeNamedQuery(
        h.queryFn as unknown as QueryFunction,
        emptyPrompt(),
        options,
      );
      expect(h.queryFn).toHaveBeenCalledTimes(1);
      expect(options.env).toEqual(env);
    });
  });

  describe('invokeNamedQuery — termination proof', () => {
    /** Spawns `child` through the observed seam and reports whether `terminated` settled. */
    async function terminatedAfter(
      child: EventEmitter,
      exit: readonly [number | null, NodeJS.Signals | null],
    ): Promise<boolean> {
      const h = makeRunner({
        queryFnImpl: ({ options }) => {
          options.spawnClaudeCodeProcess?.({
            command: 'claude',
            args: [],
            env: {},
            signal: new AbortController().signal,
          } as SpawnOptions);
          return createFakeQuery('fresh');
        },
      });
      h.processSpawner.spawn.mockReturnValue(child);
      const handle = h.runner.invokeNamedQuery(
        h.queryFn as unknown as QueryFunction,
        emptyPrompt(),
        {} as SdkQueryOptions,
      );
      child.emit('exit', ...exit);
      return Promise.race([
        handle.terminated.then(() => true),
        new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
      ]);
    }

    it('settles on a numeric exit status', async () => {
      await expect(
        terminatedAfter(new EventEmitter(), [1, null]),
      ).resolves.toBe(true);
    });

    it('settles on a signal death the spawner observed (the SDK close/abort path)', async () => {
      const child = Object.assign(new EventEmitter(), { exitObserved: true });
      await expect(terminatedAfter(child, [null, 'SIGTERM'])).resolves.toBe(
        true,
      );
    });

    it('reports the spawned child pid from the spawner', async () => {
      const child = Object.assign(new EventEmitter(), {
        whenSpawned: Promise.resolve(4321),
      });
      const h = makeRunner({
        queryFnImpl: ({ options }) => {
          options.spawnClaudeCodeProcess?.({
            command: 'claude',
            args: [],
            env: {},
            signal: new AbortController().signal,
          } as SpawnOptions);
          return createFakeQuery('fresh');
        },
      });
      h.processSpawner.spawn.mockReturnValue(child);
      const handle = h.runner.invokeNamedQuery(
        h.queryFn as unknown as QueryFunction,
        emptyPrompt(),
        {} as SdkQueryOptions,
      );
      await expect(handle.childPid).resolves.toBe(4321);
    });

    it('stays unsettled on a synthesized signal-only exit', async () => {
      const child = Object.assign(new EventEmitter(), { exitObserved: false });
      await expect(terminatedAfter(child, [null, 'SIGTERM'])).resolves.toBe(
        false,
      );
    });
  });

  describe('invokeWithLoadedQuery', () => {
    it('refuses stale Codex auth on the interactive launch path', () => {
      const h = makeRunner();
      const queryFn: QueryFunction = () => {
        throw new Error('query should not run');
      };
      expect(() =>
        h.runner.invokeWithLoadedQuery(queryFn, emptyPrompt(), {
          env: { ANTHROPIC_AUTH_TOKEN: CODEX_PROXY_TOKEN_PLACEHOLDER },
        } as SdkQueryOptions),
      ).toThrow('Codex chat requires a host with the native Codex runtime.');
    });

    it('invokes the loaded queryFn with the prompt + options and returns its query', () => {
      const h = makeRunner();
      const freshQuery = createFakeQuery('fresh');
      h.queryFn.mockReturnValueOnce(freshQuery);

      const result = h.runner.invokeWithLoadedQuery(
        h.queryFn as unknown as QueryFunction,
        emptyPrompt(),
        {} as SdkQueryOptions,
      );

      expect(result.sdkQuery).toBe(freshQuery);
      expect(h.queryFn).toHaveBeenCalledTimes(1);
    });
  });

  describe('runOneShot — does not wire memory-observation hooks', () => {
    it('wires subagent hooks for the one-shot query', async () => {
      const h = makeRunner();

      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: false,
      });

      // TASK_2026_295: the subagent handler gates registration on a parent
      // session id. Passing only cwd left every subagent of a one-shot query
      // unregistered — no steering, no stop, no resumption.
      expect(h.subagentHooks.createHooks).toHaveBeenCalledWith(
        '/work',
        expect.stringMatching(/^internal-query-\d+$/),
      );
    });

    it('omits PostToolUse and UserPromptSubmit hooks so internal queries never feed the curators', async () => {
      const h = makeRunner();
      h.subagentHooks.createHooks.mockReturnValue({});

      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: false,
      });

      expect(h.queryFn).toHaveBeenCalledTimes(1);
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      const hooks = (params.options.hooks ?? {}) as Record<string, unknown[]>;
      expect(hooks).not.toHaveProperty('PostToolUse');
      expect(hooks).not.toHaveProperty('UserPromptSubmit');
    });
  });

  describe('runOneShot — provider admission', () => {
    const codexError =
      'Codex chat requires a host with the native Codex runtime.';
    const input = {
      mode: 'oneShot',
      cwd: '/work',
      model: 'claude-sonnet-4-20250514',
      prompt: 'Analyze setup',
      mcpServerRunning: false,
    } as const;
    const auth = {
      providerId: ANTHROPIC_DIRECT_PROVIDER_ID,
      env: { ANTHROPIC_AUTH_TOKEN: 'setup-subscription-token' },
    };

    function withHealthError(error = codexError): RunnerHarness {
      const h = makeRunner({
        authEnv: {
          ANTHROPIC_API_KEY: 'main-chat-key',
          ANTHROPIC_AUTH_TOKEN: CODEX_PROXY_TOKEN_PLACEHOLDER,
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:4141',
        },
      });
      h.runtimeState.getHealth.mockReturnValue({
        status: 'error',
        errorMessage: error,
        lastCheck: 0,
      });
      return h;
    }

    it('launches explicit Anthropic Setup auth despite the shared Codex health error', async () => {
      const h = withHealthError();
      const onProviderSubmit = jest.fn();

      await h.runner.runOneShot({ ...input, auth, onProviderSubmit });

      expect(h.queryFn).toHaveBeenCalledTimes(1);
      const [{ options }] = h.queryFn.mock.calls[0] as [
        { options: SdkQueryOptions },
      ];
      expect(options.env?.['ANTHROPIC_AUTH_TOKEN']).toBe(
        'setup-subscription-token',
      );
      expect(options.env?.['ANTHROPIC_API_KEY']).toBeUndefined();
      expect(options.env?.['ANTHROPIC_BASE_URL']).toBeUndefined();
      expect(onProviderSubmit).toHaveBeenCalledTimes(1);
      expect(onProviderSubmit).toHaveBeenCalledWith({
        provider: ANTHROPIC_DIRECT_PROVIDER_ID,
        model: input.model,
      });
    });

    it('rejects an implicit one-shot when shared Codex health is in error', async () => {
      const h = withHealthError();

      await expect(h.runner.runOneShot(input)).rejects.toThrow(codexError);

      expect(h.runtimeState.getCliJsPath).not.toHaveBeenCalled();
      expect(h.moduleLoader.getCliJsPath).not.toHaveBeenCalled();
      expect(h.moduleLoader.getQueryFunction).not.toHaveBeenCalled();
    });

    it('dispatches a pinned background route while the main selection is Codex-only (#1596)', async () => {
      // The reported shape: native Codex is the main chat, so the adapter's
      // health verdict is the Codex refusal, while the job pins a
      // background-compatible provider and carries that provider's own
      // credentials. The pin, not the main selection, decides readiness.
      const h = withHealthError();

      await h.runner.runOneShot({
        ...input,
        auth: { env: { ANTHROPIC_AUTH_TOKEN: 'pinned-key' } },
      });

      expect(h.queryFn).toHaveBeenCalledTimes(1);
      const [{ options }] = h.queryFn.mock.calls[0] as [
        { options: SdkQueryOptions },
      ];
      expect(options.env?.['ANTHROPIC_AUTH_TOKEN']).toBe('pinned-key');
      expect(options.env?.['ANTHROPIC_BASE_URL']).toBeUndefined();
    });

    it('does not inherit a main-selection health error when the pin supplies its own auth', async () => {
      // Not only the Codex refusal: any error verdict describes the MAIN
      // selection. A pin that resolves its own credentials is dispatched, and
      // its own provider resolution decides whether it can run.
      const h = withHealthError('missing api key');

      await h.runner.runOneShot({
        ...input,
        auth: { env: { ANTHROPIC_AUTH_TOKEN: 'pinned-key' } },
      });

      expect(h.queryFn).toHaveBeenCalledTimes(1);
    });

    it('names the pinned provider when the pin itself has no SDK route', async () => {
      // The main selection's error must not mask the pin's own refusal: the
      // user needs to read which provider actually cannot run.
      const h = withHealthError('missing api key');

      await expect(
        h.runner.runOneShot({
          ...input,
          auth: { providerId: 'antigravity-cli', env: {} },
        }),
      ).rejects.toThrow(/Antigravity \(subscription\) runs only as a chat/);

      expect(h.queryFn).not.toHaveBeenCalled();
    });

    it('surfaces a module load failure after explicit auth admission', async () => {
      const h = withHealthError();
      const failure = new Error('SDK module failed to load');
      h.moduleLoader.getQueryFunction.mockRejectedValueOnce(failure);

      await expect(h.runner.runOneShot({ ...input, auth })).rejects.toBe(
        failure,
      );
      expect(h.queryFn).not.toHaveBeenCalled();
    });

    it('surfaces a CLI launch failure after explicit auth admission', async () => {
      const h = withHealthError();
      const failure = new Error('Claude CLI executable not found');
      h.queryFn.mockImplementationOnce(() => {
        throw failure;
      });

      await expect(h.runner.runOneShot({ ...input, auth })).rejects.toThrow(
        failure.message,
      );
      expect(h.queryFn).toHaveBeenCalledTimes(1);
    });

    it('refuses Gemini API before resolving a one-shot environment', async () => {
      const resolver = fakeProviderEnvResolver(() => {
        throw new Error('Unexpected SDK environment resolution');
      });
      const h = makeRunner({ providerEnvResolver: resolver });

      await expect(
        h.runner.runOneShot({
          ...input,
          auth: { providerId: 'gemini-api', env: {} },
        }),
      ).rejects.toMatchObject({
        name: 'AuthRequiredError',
        providerId: 'gemini-api',
        message: providerSessionNativeRuntimeRequiredMessage('gemini-api'),
      });
      expect(resolver.scopes).toEqual([]);
      expect(h.queryFn).not.toHaveBeenCalled();
    });

    it('refuses explicit stale Codex auth before provider submission', async () => {
      const h = withHealthError();
      const onProviderSubmit = jest.fn();

      await expect(
        h.runner.runOneShot({
          ...input,
          auth: {
            env: { ANTHROPIC_AUTH_TOKEN: CODEX_PROXY_TOKEN_PLACEHOLDER },
          },
          onProviderSubmit,
        }),
      ).rejects.toMatchObject({
        name: 'AuthRequiredError',
        providerId: 'openai-codex',
        message: codexError,
      });
      expect(h.queryFn).not.toHaveBeenCalled();
      expect(onProviderSubmit).not.toHaveBeenCalled();
    });
  });

  describe('runOneShot — compaction hooks never wired (TASK_2026_376 finding 4)', () => {
    // `maxTurns` was the wrong axis (B6). The one-shot session id is
    // synthetic BY CONSTRUCTION for every caller, whatever its turn budget,
    // so it can never be resolved to a real transcript. A PreCompact firing
    // on a multi-turn one-shot query (e.g. the memory curator's own
    // CURATOR_MAX_TURNS = 6 run) would fan that synthetic id to
    // CompactionCallbackRegistry, whose one subscriber (the memory curator)
    // reads it as a real session id — TASK_2026_293's defect class. No hooks
    // object carries a `PreCompact`/`PostCompact` matcher on this path at all.
    it.each([
      ['maxTurns: 1', { maxTurns: 1 }],
      ['maxTurns: 6 (the curator budget)', { maxTurns: 6 }],
      ['no maxTurns given (default 25)', {}],
    ])('wires no compaction hooks — %s', async (_label, extra) => {
      const h = makeRunner();

      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: false,
        ...extra,
      });

      expect(h.queryFn).toHaveBeenCalledTimes(1);
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      const hooks = (params.options.hooks ?? {}) as Record<string, unknown[]>;
      expect(hooks).not.toHaveProperty('PreCompact');
      expect(hooks).not.toHaveProperty('PostCompact');
      // The subagent hook stays wired — TASK_2026_295 needs the parent id
      // regardless of turn budget.
      expect(h.subagentHooks.createHooks).toHaveBeenCalledTimes(1);
    });
  });

  describe('runInteractive — delegates to invokeWithLoadedQuery', () => {
    it('loads queryFn from moduleLoader then invokes it', async () => {
      const h = makeRunner();
      const freshQuery = createFakeQuery('fresh');
      h.queryFn.mockReturnValueOnce(freshQuery);

      const result = await h.runner.runInteractive({
        mode: 'interactive',
        prompt: emptyPrompt(),
        options: {} as SdkQueryOptions,
      });

      expect(h.moduleLoader.getQueryFunction).toHaveBeenCalledTimes(1);
      expect(result.sdkQuery).toBe(freshQuery);
    });
  });

  describe('runOneShot — one-shot auth override (input.auth)', () => {
    async function capturedOptions(
      h: RunnerHarness,
      auth?: { env: AuthEnv; baseUrl?: string },
    ): Promise<SdkQueryOptions> {
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: false,
        auth,
      });
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      return params.options;
    }

    it('derives env / settingSources / beta flag from the override, not this.authEnv', async () => {
      const chatEnv: AuthEnv = {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:9001',
        ANTHROPIC_AUTH_TOKEN: 'chat-token',
      } as AuthEnv;
      const overrideEnv: AuthEnv = {
        ANTHROPIC_BASE_URL: 'https://api.kimi.ai/coding/',
        ANTHROPIC_API_KEY: 'curator-key',
      } as AuthEnv;
      const h = makeRunner({ authEnv: chatEnv });

      const options = await capturedOptions(h, { env: overrideEnv });
      const env = options.env as Record<string, string | undefined>;

      expect(env['ANTHROPIC_BASE_URL']).toBe('https://api.kimi.ai/coding/');
      expect(env['ANTHROPIC_API_KEY']).toBe('curator-key');
      expect(env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
      expect(options.settingSources).toEqual(['user', 'project', 'local']);
      expect(env['CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS']).toBe('1');
    });

    it('does not leak an ambient chat-session token into an API-key override', async () => {
      // `options.env` starts from `process.env`, and OAuthProxyStrategy writes
      // ANTHROPIC_AUTH_TOKEN there for the ACTIVE chat provider. A one-shot
      // that overrides to an API-key provider must not inherit it — the SDK
      // would otherwise hold credentials for two different backends at once.
      const previous = process.env['ANTHROPIC_AUTH_TOKEN'];
      process.env['ANTHROPIC_AUTH_TOKEN'] = 'codex-proxy-managed';
      try {
        const h = makeRunner({ authEnv: {} as AuthEnv });

        const options = await capturedOptions(h, {
          env: {
            ANTHROPIC_BASE_URL: 'https://api.kimi.ai/coding/',
            ANTHROPIC_API_KEY: 'curator-key',
          } as AuthEnv,
        });
        const env = options.env as Record<string, string | undefined>;

        expect(env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
        expect(env['ANTHROPIC_API_KEY']).toBe('curator-key');
      } finally {
        if (previous === undefined) {
          delete process.env['ANTHROPIC_AUTH_TOKEN'];
        } else {
          process.env['ANTHROPIC_AUTH_TOKEN'] = previous;
        }
      }
    });

    it('never reads a value written directly to process.env after startup (#1715, D-016/R-G1)', async () => {
      // Superseded test: this used to assert that a value set directly on
      // live `process.env` (simulating `OAuthProxyStrategy` writing a
      // credential there) flowed through to a one-shot child with no
      // override. That was exactly the ambient-contamination bug #1715
      // removes — step 2 of the composition now reads ONLY the captured
      // ambient seed, never live `process.env`, so a value that appears on
      // `process.env` after startup (this test harness has no real seed
      // registered, so the seed is empty) must NOT reach the child.
      const previous = process.env['ANTHROPIC_AUTH_TOKEN'];
      process.env['ANTHROPIC_AUTH_TOKEN'] = 'ambient-claude-token';
      try {
        const h = makeRunner({ authEnv: {} as AuthEnv });

        const options = await capturedOptions(h);
        const env = options.env as Record<string, string | undefined>;

        expect(env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
      } finally {
        if (previous === undefined) {
          delete process.env['ANTHROPIC_AUTH_TOKEN'];
        } else {
          process.env['ANTHROPIC_AUTH_TOKEN'] = previous;
        }
      }
    });

    it('honours an explicit override baseUrl for the derived decisions', async () => {
      const chatEnv: AuthEnv = {
        ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      } as AuthEnv;
      const overrideEnv: AuthEnv = {
        ANTHROPIC_AUTH_TOKEN: 'curator-proxy-token',
      } as AuthEnv;
      const h = makeRunner({ authEnv: chatEnv });

      const options = await capturedOptions(h, {
        env: overrideEnv,
        baseUrl: 'http://127.0.0.1:51999',
      });
      const env = options.env as Record<string, string | undefined>;

      expect(options.settingSources).toEqual(['project', 'local']);
      expect(env['CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS']).toBe('1');
    });

    it('builds the override identity prompt from the override env (not this.authEnv)', async () => {
      const overrideEnv: AuthEnv = {
        ANTHROPIC_BASE_URL: 'https://api.z.ai/api/paas/v4/',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.2-curator',
      } as AuthEnv;
      const h = makeRunner({ authEnv: {} as AuthEnv });

      const options = await capturedOptions(h, { env: overrideEnv });
      const append = (options.systemPrompt as { append?: string } | undefined)
        ?.append;

      expect(append).toContain('glm-5.2-curator');
    });

    it('is byte-identical to today when input.auth is undefined (env keys + derived values)', async () => {
      const chatEnv: AuthEnv = {
        ANTHROPIC_BASE_URL: 'https://api.kimi.ai/coding/',
        ANTHROPIC_API_KEY: 'chat-key',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'kimi-chat',
      } as AuthEnv;

      const withoutAuth = await capturedOptions(
        makeRunner({ authEnv: chatEnv }),
      );
      const withoutEnv = withoutAuth.env as Record<string, string | undefined>;

      const equivalentOverride = await capturedOptions(
        makeRunner({ authEnv: {} as AuthEnv }),
        { env: chatEnv },
      );
      const equivalentEnv = equivalentOverride.env as Record<
        string,
        string | undefined
      >;

      expect(Object.keys(withoutEnv)).toEqual(Object.keys(equivalentEnv));
      expect(withoutEnv['ANTHROPIC_BASE_URL']).toBe(
        equivalentEnv['ANTHROPIC_BASE_URL'],
      );
      expect(withoutEnv['ANTHROPIC_API_KEY']).toBe(
        equivalentEnv['ANTHROPIC_API_KEY'],
      );
      expect(withoutEnv['CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS']).toBe(
        equivalentEnv['CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS'],
      );
      expect(withoutAuth.settingSources).toEqual(
        equivalentOverride.settingSources,
      );
      expect(
        (withoutAuth.systemPrompt as { append?: string } | undefined)?.append,
      ).toBe(
        (equivalentOverride.systemPrompt as { append?: string } | undefined)
          ?.append,
      );
    });
  });

  describe('runOneShot — lane env strip at the subprocess boundary (S-2)', () => {
    const CHAT_AUTH_KEYS = [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_BASE_URL',
    ] as const;

    function buildLaneEnvLike(laneValues: AuthEnv): AuthEnv {
      const base: Record<string, string | undefined> = { ...process.env };
      for (const key of CHAT_AUTH_KEYS) {
        base[key] = undefined;
      }
      return { ...base, ...laneValues } as AuthEnv;
    }

    async function capturedEnv(
      h: RunnerHarness,
      auth: { env: AuthEnv; baseUrl?: string },
    ): Promise<Record<string, string | undefined>> {
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: false,
        auth,
      });
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      return params.options.env as Record<string, string | undefined>;
    }

    it('keeps the 3 chat auth keys out of the child and preserves PATH through the full chain', async () => {
      const saved = {
        ANTHROPIC_API_KEY: process.env['ANTHROPIC_API_KEY'],
        ANTHROPIC_AUTH_TOKEN: process.env['ANTHROPIC_AUTH_TOKEN'],
        ANTHROPIC_BASE_URL: process.env['ANTHROPIC_BASE_URL'],
      };
      process.env['ANTHROPIC_API_KEY'] = 'chat-real-key';
      process.env['ANTHROPIC_AUTH_TOKEN'] = 'chat-real-token';
      process.env['ANTHROPIC_BASE_URL'] = 'https://chat.example.test';
      try {
        const h = makeRunner({ authEnv: {} as AuthEnv });
        const env = await capturedEnv(h, {
          env: buildLaneEnvLike({} as AuthEnv),
        });

        // The host's own values must not reach the child. A blank override
        // slot is dropped rather than carried as a present-undefined key: a
        // resolved env is positive only, and the host values are stripped
        // by composeChildEnv.
        for (const key of CHAT_AUTH_KEYS) {
          expect(env[key]).toBeUndefined();
        }
        expect(env['PATH'] ?? env['Path']).toBeDefined();
      } finally {
        process.env['ANTHROPIC_API_KEY'] = saved.ANTHROPIC_API_KEY;
        process.env['ANTHROPIC_AUTH_TOKEN'] = saved.ANTHROPIC_AUTH_TOKEN;
        process.env['ANTHROPIC_BASE_URL'] = saved.ANTHROPIC_BASE_URL;
        if (saved.ANTHROPIC_API_KEY === undefined)
          delete process.env['ANTHROPIC_API_KEY'];
        if (saved.ANTHROPIC_AUTH_TOKEN === undefined)
          delete process.env['ANTHROPIC_AUTH_TOKEN'];
        if (saved.ANTHROPIC_BASE_URL === undefined)
          delete process.env['ANTHROPIC_BASE_URL'];
      }
    });

    it('omits the undefined keys from a spawned child while PATH survives (Node boundary)', async () => {
      const saved = process.env['ANTHROPIC_API_KEY'];
      process.env['ANTHROPIC_API_KEY'] = 'chat-real-key';
      try {
        const h = makeRunner({ authEnv: {} as AuthEnv });
        const env = await capturedEnv(h, {
          env: buildLaneEnvLike({} as AuthEnv),
        });

        const child = spawnSync(
          process.execPath,
          [
            '-e',
            "process.stdout.write(JSON.stringify({hasKey:'ANTHROPIC_API_KEY' in process.env,hasPath:Boolean(process.env.PATH||process.env.Path)}))",
          ],
          { env, encoding: 'utf8' },
        );

        expect(child.status).toBe(0);
        const report = JSON.parse(child.stdout) as {
          hasKey: boolean;
          hasPath: boolean;
        };
        expect(report.hasKey).toBe(false);
        expect(report.hasPath).toBe(true);
      } finally {
        if (saved === undefined) delete process.env['ANTHROPIC_API_KEY'];
        else process.env['ANTHROPIC_API_KEY'] = saved;
      }
    });
  });

  describe('the SDK spawn is routed off this thread (TASK_2026_341)', () => {
    const BLOCK_WARN = '[SdkQueryRunner] query() blocked the event loop';

    function makeSpawnOptions(): SpawnOptions {
      return {
        command: '/opt/claude',
        args: ['--version'],
        cwd: '/work/project',
        env: {},
        signal: new AbortController().signal,
      };
    }

    async function oneShotOptions(h: RunnerHarness): Promise<SdkQueryOptions> {
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work/project',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: false,
      });
      const [params] = h.queryFn.mock.calls[0] as [
        { prompt: unknown; options: SdkQueryOptions },
      ];
      return params.options;
    }

    it('gives the one-shot query a spawner backed by OffThreadProcessSpawner', async () => {
      const h = makeRunner();
      const handle = {} as SpawnedProcess;
      h.processSpawner.spawn.mockReturnValue(handle);

      const options = await oneShotOptions(h);
      expect(options.spawnClaudeCodeProcess).toBeDefined();

      const spawnOptions = makeSpawnOptions();
      const returned = options.spawnClaudeCodeProcess?.(spawnOptions);

      expect(returned).toBe(handle);
      expect(h.processSpawner.spawn).toHaveBeenCalledWith(
        spawnOptions,
        // `options.stderr` is handed down because the SDK only wires stderr
        // inside its own spawnLocalProcess, which a custom spawner replaces.
        expect.objectContaining({ onStderr: options.stderr }),
      );
    });

    it('gives the interactive query the same spawner', () => {
      const h = makeRunner();
      const handle = {} as SpawnedProcess;
      h.processSpawner.spawn.mockReturnValue(handle);
      const options = {} as SdkQueryOptions;

      h.runner.invokeWithLoadedQuery(
        h.queryFn as unknown as QueryFunction,
        emptyPrompt(),
        options,
      );

      expect(options.spawnClaudeCodeProcess).toBeDefined();
      const spawnOptions = makeSpawnOptions();
      expect(options.spawnClaudeCodeProcess?.(spawnOptions)).toBe(handle);
      expect(h.processSpawner.spawn).toHaveBeenCalledTimes(1);
    });

    it('never replaces a caller-supplied spawnClaudeCodeProcess', () => {
      // A host running the CLI in a VM or container has already answered this
      // question; overriding it would silently move the process back local.
      const h = makeRunner();
      const callerHandle = {} as SpawnedProcess;
      const callerSpawner = jest.fn().mockReturnValue(callerHandle);
      const options = {
        spawnClaudeCodeProcess: callerSpawner,
      } as unknown as SdkQueryOptions;

      h.runner.invokeWithLoadedQuery(
        h.queryFn as unknown as QueryFunction,
        emptyPrompt(),
        options,
      );

      expect(options.spawnClaudeCodeProcess).toBe(callerSpawner);
      expect(options.spawnClaudeCodeProcess?.(makeSpawnOptions())).toBe(
        callerHandle,
      );
      expect(h.processSpawner.spawn).not.toHaveBeenCalled();
    });

    it('warns when the synchronous part of query() stalls the loop', () => {
      const h = makeRunner({
        queryFnImpl: () => {
          const until = Date.now() + 150;
          while (Date.now() < until) {
            // Busy-wait: this is exactly the shape of a blocking spawn — no
            // yield point for anything else on the loop.
          }
          return createFakeQuery('slow');
        },
      });

      h.runner.invokeWithLoadedQuery(
        h.queryFn as unknown as QueryFunction,
        emptyPrompt(),
        {} as SdkQueryOptions,
      );

      expect(h.logger.warn).toHaveBeenCalledWith(
        BLOCK_WARN,
        expect.objectContaining({ mode: 'interactive' }),
      );
    });

    it('stays quiet when the launch returns promptly', async () => {
      const h = makeRunner();
      await oneShotOptions(h);

      expect(h.logger.warn).not.toHaveBeenCalledWith(
        BLOCK_WARN,
        expect.anything(),
      );
    });
  });
});

describe('SdkQueryRunner — one-shot provider submission', () => {
  const input: OneShotRunInput = {
    mode: 'oneShot',
    cwd: '/work',
    model: 'haiku',
    prompt: 'judge',
    mcpServerRunning: false,
    auth: {
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:4141',
        ANTHROPIC_AUTH_TOKEN: OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'openai/gpt-5-mini',
      },
    },
  };

  it('reports the effective resolved model immediately before queryFn', async () => {
    const h = makeRunner({
      resolveModelId: (model, env) =>
        env?.ANTHROPIC_DEFAULT_HAIKU_MODEL ?? model,
    });
    const onProviderSubmit = jest.fn(() => {
      expect(h.queryFn).not.toHaveBeenCalled();
    });

    const handle = await h.runner.runOneShot({ ...input, onProviderSubmit });

    expect(onProviderSubmit).toHaveBeenCalledTimes(1);
    expect(onProviderSubmit).toHaveBeenCalledWith({
      provider: 'openrouter',
      model: 'openai/gpt-5-mini',
    });
    expect(h.queryFn).toHaveBeenCalledTimes(1);
    expect(h.queryFn).toHaveBeenCalledWith({
      prompt: input.prompt,
      options: expect.objectContaining({ model: 'openai/gpt-5-mini' }),
    });
    handle.close();
  });

  it.each([
    ['ollama-cloud', 'http://127.0.0.1:11434'],
    ['ollama-cloud', 'https://ollama.com'],
    ['z-ai', 'https://custom-models.example.test'],
  ])('reports %s from the auth override at %s', async (providerId, baseUrl) => {
    const h = makeRunner();
    const model = 'configured-model';
    const onProviderSubmit = jest.fn();
    const handle = await h.runner.runOneShot({
      ...input,
      model,
      auth: { providerId, env: { ANTHROPIC_BASE_URL: baseUrl } },
      onProviderSubmit,
    });

    expect(onProviderSubmit).toHaveBeenCalledTimes(1);
    expect(onProviderSubmit).toHaveBeenCalledWith({
      provider: providerId,
      model,
    });
    expect(h.queryFn).toHaveBeenCalledWith({
      prompt: input.prompt,
      options: expect.objectContaining({
        model,
        env: expect.objectContaining({ ANTHROPIC_BASE_URL: baseUrl }),
      }),
    });
    handle.close();
  });

  it('submits a concrete model unchanged and keeps the pair after a caller timeout', async () => {
    const h = makeRunner();
    const model = 'openai/gpt-5-mini';
    const abortController = new AbortController();
    const trace: { pairAttempted?: ModelPair } = {};
    const handle = await h.runner.runOneShot({
      ...input,
      model,
      abortController,
      onProviderSubmit: (submitted) => {
        trace.pairAttempted = submitted;
      },
    });
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        abortController.abort();
        resolve();
      }, 0);
    });

    expect(h.queryFn).toHaveBeenCalledWith({
      prompt: input.prompt,
      options: expect.objectContaining({ model }),
    });
    expect(trace.pairAttempted).toEqual({ provider: 'openrouter', model });
    handle.close();
  });

  it('does not mark submission if buildOneShotOptions fails', async () => {
    const failure = new Error('Model options could not be resolved');
    const h = makeRunner({
      resolveModelId: () => {
        throw failure;
      },
    });
    const onProviderSubmit = jest.fn();

    await expect(
      h.runner.runOneShot({ ...input, onProviderSubmit }),
    ).rejects.toBe(failure);
    expect(onProviderSubmit).not.toHaveBeenCalled();
    expect(h.queryFn).not.toHaveBeenCalled();
  });

  it('suppresses queryFn and onProviderSubmit when aborted before launch', async () => {
    const abortController = new AbortController();
    const h = makeRunner({
      resolveModelId: (model) => {
        abortController.abort();
        return model;
      },
    });
    const onProviderSubmit = jest.fn();

    await expect(
      h.runner.runOneShot({ ...input, abortController, onProviderSubmit }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(onProviderSubmit).not.toHaveBeenCalled();
    expect(h.queryFn).not.toHaveBeenCalled();
  });
});

describe('SdkQueryRunner — concrete dispatch provenance', () => {
  const order: string[] = [];
  const tap: ModelDispatchProvenanceTap & { onModelDispatched: jest.Mock } = {
    onModelDispatched: jest.fn(() => {
      order.push('tap');
    }),
  };
  const ride = (
    component: ModelDispatchRoute['component'],
    laneId: string,
  ): ModelDispatchRoute => ({
    providerSource: 'ride-active',
    component,
    laneId,
  });

  function providerOf(env: AuthEnv | undefined): string {
    return getActiveProviderId(env ?? {}) ?? ANTHROPIC_DIRECT_PROVIDER_ID;
  }

  function mappedRunner(
    onTap?: ModelDispatchProvenanceTap['onModelDispatched'],
    authEnv: AuthEnv = { ANTHROPIC_AUTH_TOKEN: 'anthropic-token' } as AuthEnv,
  ) {
    return makeRunner({
      authEnv,
      provenanceTap: onTap ? { onModelDispatched: onTap } : tap,
      resolveModelId: (model, envOverride) => {
        const env = envOverride ?? authEnv;
        if (model !== 'haiku') return model;
        if (env.ANTHROPIC_AUTH_TOKEN === 'codex-token') return 'gpt-5.6-terra';
        if (env.ANTHROPIC_AUTH_TOKEN === 'router-token') return 'gpt-router-1';
        return 'claude-haiku-4-5';
      },
    });
  }

  beforeEach(() => {
    order.length = 0;
    tap.onModelDispatched.mockImplementation(() => {
      order.push('tap');
    });
  });

  it("reports the resolution's own provider for a loopback translation proxy (B14b, Moderate #1)", async () => {
    // A Sakana-style binding: the child talks to a local proxy socket that no
    // hostname heuristic maps back to the provider, so a base-URL guess would
    // report `anthropic`. Provenance must name the provider the one-shot was
    // resolved for.
    const seen: string[] = [];
    const resolver = fakeProviderEnvResolver(() => ({
      providerId: 'sakana',
      scopeKind: 'one-shot',
      vars: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:45123',
        ANTHROPIC_AUTH_TOKEN: 'local-proxy-token',
      },
    }));
    const h = makeRunner({
      provenanceTap: {
        onModelDispatched: (provenance) => {
          seen.push(provenance.resolvedProviderId);
        },
      },
      providerEnvResolver: resolver,
    });

    await h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work/project',
      model: 'claude-sonnet-4-20250514',
      prompt: 'hi',
      mcpServerRunning: true,
      dispatch: ride('memory-curator', 'curator'),
    });
    await Promise.resolve();

    expect(seen).toEqual(['sakana']);
    expect(resolver.scopes).toEqual([{ kind: 'one-shot', providerId: 'claude-cli' }]);
  });

  function activeReader(method: string) {
    // agent-sdk must not import auth-providers (module boundary), so this reader
    // mirrors `ActiveProviderResolver.toActiveAuth` with the shared connection-id helper.
    return {
      resolveActiveAuth: () => ({
        authMethod: method,
        providerId:
          method === 'apiKey' || method === 'claudeCli'
            ? claudeConnectionProviderId(method)
            : 'sakana',
      }),
    };
  }

  it.each([
    ['claudeCli', undefined, 'claude-cli'],
    ['apiKey', undefined, 'anthropic'],
    ['apiKey', { providerId: 'claude-cli', env: {} }, 'claude-cli'],
    ['claudeCli', { providerId: 'anthropic', env: { ANTHROPIC_API_KEY: 'stored-key' } }, 'anthropic'],
    ['claudeCli', { providerId: 'anthropic', env: {} }, 'anthropic'],
  ] as const)('routes active %s with snapshot %j to %s', async (method, auth, expected) => {
    const readKey = jest.fn(() => 'stored-key');
    const resolver = fakeClaudeProviderEnvResolver(readKey);
    const onProviderSubmit = jest.fn();
    const onModelDispatched = jest.fn();
    const h = makeRunner({
      providerEnvResolver: resolver,
      authEnvProvider: activeReader(method),
      provenanceTap: { onModelDispatched },
    });
    await h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work/project',
      model: 'claude-sonnet-4-20250514',
      prompt: 'hi',
      mcpServerRunning: true,
      auth,
      onProviderSubmit,
      dispatch: ride('memory-curator', 'curator'),
    });

    expect(resolver.scopes).toEqual([{ kind: 'one-shot', providerId: expected }]);
    const env = h.queryFn.mock.calls[0][0].options.env;
    expect(readKey).toHaveBeenCalledTimes(expected === 'anthropic' ? 1 : 0);
    expect(env?.['ANTHROPIC_API_KEY']).toBe(expected === 'anthropic' ? 'stored-key' : undefined);
    expect(env?.['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
    expect(onProviderSubmit).toHaveBeenCalledWith(expect.objectContaining({ provider: expected }));
    expect(onModelDispatched).toHaveBeenCalledWith(expect.objectContaining({ resolvedProviderId: expected }));
  });

  // An override that names no provider is self-contained: its env is what the
  // child must run with. The stand-in resolver here behaves like the real
  // one, which never sees the override and answers from the STORED
  // credentials of the provider id it is asked for.
  describe('an override that names no provider', () => {
    const storedOnly = () =>
      fakeProviderEnvResolver((scope) => ({
        providerId: scope.providerId,
        scopeKind: scope.kind,
        vars: { ANTHROPIC_API_KEY: 'stored-key' },
      }));
    const childEnv = async (
      env: Record<string, string>,
      authMethod: string,
    ): Promise<{ env: Record<string, string | undefined>; scopes: number }> => {
      const resolver = storedOnly();
      const h = makeRunner({
        providerEnvResolver: resolver,
        authEnvProvider: activeReader(authMethod),
      });
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work/project',
        model: 'claude-sonnet-4-20250514',
        prompt: 'hi',
        mcpServerRunning: true,
        auth: { env: env as AuthEnv },
        dispatch: ride('memory-curator', 'curator'),
      });
      const options = h.queryFn.mock.calls[0][0].options;
      return {
        env: options.env as Record<string, string | undefined>,
        scopes: resolver.scopes.length,
      };
    };

    it.each(['claudeCli', 'apiKey'])(
      'runs a draft key probe with the draft key, not the stored one (active: %s)',
      async (authMethod) => {
        const child = await childEnv({ ANTHROPIC_API_KEY: 'draft-key' }, authMethod);
        expect(child.env['ANTHROPIC_API_KEY']).toBe('draft-key');
        expect(child.scopes).toBe(0);
      },
    );

    it('runs a draft endpoint with its own base URL and token', async () => {
      const child = await childEnv(
        {
          ANTHROPIC_BASE_URL: 'https://draft.example/v1',
          ANTHROPIC_AUTH_TOKEN: 'draft-token',
          ANTHROPIC_API_KEY: '',
        },
        'apiKey',
      );
      expect(child.env['ANTHROPIC_BASE_URL']).toBe('https://draft.example/v1');
      expect(child.env['ANTHROPIC_AUTH_TOKEN']).toBe('draft-token');
      expect(child.env['ANTHROPIC_API_KEY']).not.toBe('stored-key');
    });

    it('takes only provider variables from an override that copies the host env', async () => {
      const child = await childEnv(
        {
          ANTHROPIC_API_KEY: 'draft-key',
          PTAH_SPEC_STALE_HOST_VALUE: 'from-the-override-copy',
        },
        'apiKey',
      );
      expect(child.env['ANTHROPIC_API_KEY']).toBe('draft-key');
      expect(child.env['PTAH_SPEC_STALE_HOST_VALUE']).toBeUndefined();
    });

    it('runs a blank (Claude CLI) override without the stored key', async () => {
      const child = await childEnv({ ANTHROPIC_API_KEY: '' }, 'apiKey');
      expect(child.env['ANTHROPIC_API_KEY']).not.toBe('stored-key');
      expect(child.scopes).toBe(0);
    });
  });

  it("resolves the model against the one-shot's own resolution, not the global carrier (review #4)", async () => {
    const resolver = fakeProviderEnvResolver(() => ({
      providerId: 'openrouter',
      scopeKind: 'one-shot',
      vars: {
        ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
        ANTHROPIC_AUTH_TOKEN: 'router-token',
      },
    }));
    const envs: (AuthEnv | undefined)[] = [];
    const h = makeRunner({
      providerEnvResolver: resolver,
      resolveModelId: (model, envOverride) => {
        envs.push(envOverride);
        if (model !== 'haiku') return model;
        return envOverride?.ANTHROPIC_AUTH_TOKEN === 'router-token'
          ? 'gpt-router-1'
          : 'claude-haiku-4-5';
      },
    });

    await h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work',
      model: 'haiku',
      prompt: 'hi',
      mcpServerRunning: false,
    });

    expect(envs).toHaveLength(1);
    expect(envs[0]?.ANTHROPIC_AUTH_TOKEN).toBe('router-token');
    expect(h.queryFn.mock.calls[0]?.[0].options.model).toBe('gpt-router-1');
  });

  it('reports the concrete model for the curator override and the lane ride-active path', async () => {
    const seen: string[] = [];
    const h = makeRunner({
      authEnv: { ANTHROPIC_AUTH_TOKEN: 'anthropic-token' } as AuthEnv,
      provenanceTap: {
        onModelDispatched: (provenance) => {
          seen.push(
            `${provenance.component}:${provenance.resolvedProviderId}:${provenance.resolvedModelId}`,
          );
        },
      },
      queryFnImpl: (params) => {
        seen.push(`sdk:${String(params.options.model)}`);
        return createFakeQuery('fresh');
      },
      resolveModelId: (model, envOverride) => {
        const token = envOverride?.ANTHROPIC_AUTH_TOKEN ?? 'anthropic-token';
        if (model !== 'haiku') return model;
        return token === 'codex-token' ? 'gpt-5.6-terra' : 'claude-haiku-4-5';
      },
    });

    await h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work',
      model: 'haiku',
      prompt: 'curate',
      mcpServerRunning: false,
      auth: { env: { ANTHROPIC_AUTH_TOKEN: 'codex-token' } },
      dispatch: {
        providerSource: 'override',
        overrideProviderId: 'openai-codex',
        component: 'memory-curator',
        laneId: 'memory-curator',
      },
    });
    await h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work',
      model: 'haiku',
      prompt: 'judge',
      mcpServerRunning: false,
      dispatch: ride('skill-lane', 'judge'),
    });

    expect(seen).toEqual([
      'sdk:gpt-5.6-terra',
      'memory-curator:openai-codex:gpt-5.6-terra',
      'sdk:claude-haiku-4-5',
      'skill-lane:anthropic:claude-haiku-4-5',
    ]);
  });

  it('does not call resolveActiveAuth when no tap is registered', async () => {
    const resolveActiveAuth = jest.fn(() => ({ providerId: 'openai-codex' }));
    const h = makeRunner();
    for (const dispatch of [
      ride('memory-curator', 'memory-curator'),
      ride('skill-lane', 'judge'),
    ]) {
      await h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work',
        model: 'haiku',
        prompt: 'hi',
        mcpServerRunning: false,
        dispatch,
      });
    }
    expect(resolveActiveAuth).not.toHaveBeenCalled();
    expect(h.queryFn).toHaveBeenCalledTimes(2);
    expect(h.logger.warn).not.toHaveBeenCalledWith(
      '[model-dispatch] provenance tap failed',
      expect.anything(),
    );
  });

  it('classifies stale Codex auth but refuses it at the query launch gate', async () => {
    const authEnv = {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:4141',
      ANTHROPIC_AUTH_TOKEN: CODEX_PROXY_TOKEN_PLACEHOLDER,
    } as AuthEnv;
    const seen: { provider: string; model: string; envProvider: string }[] = [];
    const h = mappedRunner((provenance) => {
      const call = h.queryFn.mock.calls.at(-1)?.[0] as
        { options: SdkQueryOptions } | undefined;
      const env = (call?.options.env ?? {}) as AuthEnv;
      seen.push({
        provider: provenance.resolvedProviderId,
        model: provenance.resolvedModelId,
        envProvider: providerOf(env),
      });
    }, authEnv);

    const onProviderSubmit = jest.fn();
    expect(providerOf(authEnv)).toBe('openai-codex');
    await expect(
      h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work',
        model: 'haiku',
        prompt: 'curate',
        mcpServerRunning: false,
        dispatch: ride('memory-curator', 'memory-curator'),
        onProviderSubmit,
      }),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'openai-codex',
      message: 'Codex chat requires a host with the native Codex runtime.',
    });
    await Promise.resolve();
    expect(h.queryFn).not.toHaveBeenCalled();
    expect(onProviderSubmit).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it('reports the provider used after async setup, not the earlier one', async () => {
    const authEnv = {
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      ANTHROPIC_AUTH_TOKEN: 'user-key',
    } as AuthEnv;
    const later = [
      CODEX_PROXY_TOKEN_PLACEHOLDER,
      OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
    ];
    let call = 0;
    const seen: string[] = [];
    const h = mappedRunner((provenance) => {
      seen.push(`${provenance.component}:${provenance.resolvedProviderId}`);
    }, authEnv);
    h.moduleLoader.getQueryFunction.mockImplementation(async () => {
      authEnv.ANTHROPIC_BASE_URL = 'http://127.0.0.1:4141';
      authEnv.ANTHROPIC_AUTH_TOKEN = later[call] ?? later[0];
      call += 1;
      return h.queryFn as unknown as QueryFunction;
    });

    expect(providerOf({ ...authEnv })).toBe(ANTHROPIC_DIRECT_PROVIDER_ID);

    await expect(
      h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work',
        model: 'haiku',
        prompt: 'curate',
        mcpServerRunning: false,
        dispatch: ride('memory-curator', 'memory-curator'),
      }),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'openai-codex',
    });
    await h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work',
      model: 'haiku',
      prompt: 'judge',
      mcpServerRunning: false,
      dispatch: ride('skill-lane', 'judge'),
    });

    expect(seen).toEqual(['skill-lane:openrouter']);
    const tokens = h.queryFn.mock.calls.map(
      (args) =>
        (args[0] as { options: SdkQueryOptions }).options.env?.[
          'ANTHROPIC_AUTH_TOKEN'
        ],
    );
    expect(tokens).toEqual([OPENROUTER_PROXY_TOKEN_PLACEHOLDER]);
  });

  it('reports the override provider and the concrete model', async () => {
    const resolveActiveAuth = jest.fn();
    const authEnv = {
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      ANTHROPIC_AUTH_TOKEN: 'user-key',
    } as AuthEnv;
    const seen: string[] = [];
    const h = mappedRunner((provenance) => {
      seen.push(
        `${provenance.component}:${provenance.resolvedProviderId}:${provenance.resolvedModelId}`,
      );
    }, authEnv);
    h.moduleLoader.getQueryFunction.mockImplementation(async () => {
      authEnv.ANTHROPIC_BASE_URL = 'http://127.0.0.1:4141';
      authEnv.ANTHROPIC_AUTH_TOKEN = OPENROUTER_PROXY_TOKEN_PLACEHOLDER;
      return h.queryFn as unknown as QueryFunction;
    });

    await h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work',
      model: 'haiku',
      prompt: 'curate',
      mcpServerRunning: false,
      auth: { env: { ANTHROPIC_AUTH_TOKEN: 'codex-token' } },
      dispatch: {
        providerSource: 'override',
        overrideProviderId: 'openai-codex',
        component: 'memory-curator',
        laneId: 'memory-curator',
      },
    });
    await h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work',
      model: 'haiku',
      prompt: 'judge',
      mcpServerRunning: false,
      auth: { env: { ANTHROPIC_AUTH_TOKEN: 'router-token' } },
      dispatch: {
        providerSource: 'override',
        overrideProviderId: 'openrouter',
        component: 'skill-lane',
        laneId: 'judge',
      },
    });

    expect(resolveActiveAuth).not.toHaveBeenCalled();
    expect(seen).toEqual([
      'memory-curator:openai-codex:gpt-5.6-terra',
      'skill-lane:openrouter:gpt-router-1',
    ]);
    const models = h.queryFn.mock.calls.map(
      (args) => (args[0] as { options: SdkQueryOptions }).options.model,
    );
    expect(models).toEqual(['gpt-5.6-terra', 'gpt-router-1']);
  });

  it('starts the SDK query before a blocked tap runs', async () => {
    const h = mappedRunner(() => {
      const until = Date.now() + 40;
      while (Date.now() < until) {
        // Deliberately blocks. It must not run before query().
      }
      order.push('tap');
    });
    h.queryFn.mockImplementation(() => {
      order.push('execute');
      return createFakeQuery('fresh');
    });

    await h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work',
      model: 'haiku',
      prompt: 'hi',
      mcpServerRunning: false,
      dispatch: ride('memory-curator', 'memory-curator'),
    });

    expect(order).toEqual(['execute', 'tap']);
  });

  it('logs a rejected async tap and does not reject the query', async () => {
    const h = mappedRunner(() => Promise.reject(new Error('async tap')));

    await expect(
      h.runner.runOneShot({
        mode: 'oneShot',
        cwd: '/work',
        model: 'haiku',
        prompt: 'hi',
        mcpServerRunning: false,
        dispatch: ride('skill-lane', 'judge'),
      }),
    ).resolves.toEqual(expect.objectContaining({ stream: expect.anything() }));
    await Promise.resolve();

    expect(h.queryFn).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[model-dispatch] provenance tap failed',
      { error: 'async tap' },
    );
  });

  it('does not notify when the caller did not attach a route', async () => {
    const h = mappedRunner();
    await h.runner.runOneShot({
      mode: 'oneShot',
      cwd: '/work',
      model: 'haiku',
      prompt: 'hi',
      mcpServerRunning: false,
    });
    await Promise.resolve();
    expect(tap.onModelDispatched).not.toHaveBeenCalled();
  });
});
