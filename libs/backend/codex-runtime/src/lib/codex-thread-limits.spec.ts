import { CodexUnsupportedMethodError } from './codex-app-server-process';
import { RuntimeContext, type CodexRuntimeOptions } from './codex-context';
import { mergeCodexApiProviderConfig } from './codex-mcp-config';
import { CodexRuntime } from './codex-runtime';
import type {
  CodexExecutionProfile,
  CodexThreadIdentity,
} from './codex-runtime.types';
import {
  applyCodexThreadLimits,
  type CodexThreadLimits,
} from './codex-thread-limits';

describe('applyCodexThreadLimits', () => {
  const base = { 'mcp_servers.ptah.url': 'http://127.0.0.1:1/mcp' };

  it('adds each limit next to the consumer config', () => {
    expect(
      applyCodexThreadLimits(base, 'chat', {
        autoCompactTokens: 127_500,
        toolOutputTokens: 2_500,
        nativeSubagents: false,
      }),
    ).toEqual({
      ...base,
      agents: { enabled: false },
      model_auto_compact_token_limit: 127_500,
      tool_output_token_limit: 2_500,
    });
  });

  it.each([undefined, {}, { nativeSubagents: true }])(
    'sends no key for an absent limit (%p)',
    (limits) => {
      expect(applyCodexThreadLimits(base, 'gateway', limits)).toEqual(base);
    },
  );

  it('keeps the limits next to the provider of a codex-api thread', () => {
    const { config } = mergeCodexApiProviderConfig(
      applyCodexThreadLimits(base, 'gateway', { autoCompactTokens: 127_500 }),
      {
        id: 'ptah-api',
        baseUrl: 'https://api.openai.com/v1',
        envKey: 'PTAH_CODEX_API_KEY',
      },
    );
    expect(config).toMatchObject({
      model_auto_compact_token_limit: 127_500,
      model_providers: { 'ptah-api': expect.anything() },
    });
  });

  it.each<CodexThreadLimits>([
    { autoCompactTokens: 0 },
    { autoCompactTokens: 1.5 },
    { toolOutputTokens: -1 },
    { toolOutputTokens: Number.NaN },
  ])('refuses an invalid limit (%p)', (limits) => {
    expect(() => applyCodexThreadLimits(base, 'chat', limits)).toThrow(
      'Invalid Codex thread limits',
    );
  });

  it.each(['lane', 'background'] as const)(
    'refuses limits for a %s, which has its own',
    (consumer) => {
      expect(applyCodexThreadLimits(base, consumer, undefined)).toBe(base);
      expect(() => applyCodexThreadLimits(base, consumer, {})).toThrow(
        'require a chat or gateway consumer',
      );
    },
  );
});

describe('CodexRuntime thread limits', () => {
  const threadLimits = {
    autoCompactTokens: 127_500,
    toolOutputTokens: 2_500,
    nativeSubagents: false,
  };
  const limited = {
    agents: { enabled: false },
    model_auto_compact_token_limit: 127_500,
    tool_output_token_limit: 2_500,
  };
  const profile: CodexExecutionProfile = {
    contextId: 'chat',
    consumer: 'chat',
    normalizedHome: '/home/codex',
    providerId: 'codex',
    workspaceId: 'workspace',
    cwd: '/work',
    permissionLevel: 'ask',
    codexSandboxMode: 'workspace-write-no-network',
    approvalPolicy: 'untrusted',
    sandboxPolicy: {
      mode: 'workspace-write',
      networkAccess: false,
      writableRoots: ['/work'],
    },
    instructionSources: [],
    mcpServers: [],
    attachments: [],
    profileFingerprint: 'fingerprint',
  };
  const installed = {
    path: '/fixture/codex',
    version: '0.180.0',
    source: 'installed' as const,
    reason: 'Using installed Codex.',
  };
  const bundled = { ...installed, source: 'bundled' as const };
  let runtime: CodexRuntime;
  let sent: { config: unknown; resume?: CodexThreadIdentity }[];

  beforeEach(() => {
    sent = [];
    jest
      .spyOn(RuntimeContext.prototype, 'open')
      .mockImplementation(async function (this: RuntimeContext, resume) {
        const { threadConfig } = this as unknown as { threadConfig: unknown };
        sent.push({ config: threadConfig, resume });
      });
    jest.spyOn(RuntimeContext.prototype, 'listModels').mockResolvedValue([]);
    const log = jest.fn();
    runtime = new CodexRuntime({
      spawner: {
        spawnProcess: () => {
          throw new Error('Unexpected spawn');
        },
      },
      store: {
        persist: async () => undefined,
        markInactive: async () => undefined,
        read: async () => undefined,
      },
      sink: { request: async () => 'decline' },
      clock: {
        now: () => 0,
        setTimeout: () => ({ dispose: () => undefined }),
      },
      logger: { debug: log, info: log, warn: log, error: log },
      selectionSnapshot: {
        selectForOpen: async () => ({
          selected: installed,
          bundledFallback: bundled,
        }),
        current: () => bundled,
        markUnsupported: jest.fn(),
        activateFallback: async () => bundled,
      },
    } as unknown as CodexRuntimeOptions);
  });
  afterEach(async () => {
    await runtime.close();
    jest.restoreAllMocks();
  });

  it('keeps the limits when the first turn moves to the bundled executable', async () => {
    const context = await runtime.open(
      profile,
      undefined,
      undefined,
      undefined,
      { threadLimits },
    );
    await runtime.retryFirstTurnOnBundle(
      context,
      profile,
      undefined,
      'turn/start',
    );
    expect(sent.map(({ config }) => config)).toEqual([limited, limited]);
  });

  it('keeps the limits when the open itself moves to the bundled executable', async () => {
    const record = jest.mocked(RuntimeContext.prototype.open);
    const implementation = record.getMockImplementation();
    record.mockImplementationOnce(async function (
      this: RuntimeContext,
      ...args
    ) {
      await implementation?.apply(this, args);
      throw new CodexUnsupportedMethodError(
        'thread/start',
        installed.version,
        'installed',
      );
    });
    await runtime.open(profile, undefined, undefined, undefined, {
      threadLimits,
    });
    expect(sent.map(({ config }) => config)).toEqual([limited, limited]);
  });

  it('resumes a thread that was created before the limits', async () => {
    const resume: CodexThreadIdentity = {
      threadId: 'thread-1',
      contextId: profile.contextId,
      processGeneration: 1,
      normalizedHome: profile.normalizedHome,
      workspaceId: profile.workspaceId,
      providerId: profile.providerId,
      profileFingerprint: profile.profileFingerprint,
    };
    await runtime.open(profile, resume, undefined, undefined, {
      threadLimits,
    });
    expect(sent).toEqual([{ config: limited, resume }]);
  });
});
