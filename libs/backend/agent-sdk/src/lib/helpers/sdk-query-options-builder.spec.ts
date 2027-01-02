/**
 * Unit specs for `SdkQueryOptionsBuilder.mergeMcpOverride` —
 *
 * Scope: only the private `mergeMcpOverride(base, override)` helper. The full
 * `build()` flow is exercised by integration tests in this same suite path
 * (`session-lifecycle-manager.spec.ts`, etc.) and by other layers higher in
 * the chain (`sdk-agent-adapter.spec.ts`, `chat-rpc.handlers.spec.ts`).
 *
 * The helper itself is `this`-free — the implementation only branches on
 * `override` and returns either the original `base` reference or a new
 * shallow-merged record. We invoke it via index access on a freshly
 * constructed builder; no DI container is needed because the helper does not
 * touch any injected collaborator.
 *
 * Test names mirror the plan's § 2 T2 Test Plan verbatim.
 */

import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  UnattendedSessionPolicyRegistry,
  type UnattendedSessionPolicy,
} from '../permission/unattended-session-policy.registry';
import { fakeProviderEnvResolver } from '../auth/testing/fake-provider-env-resolver';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
const fsModule: typeof import('node:fs') = require('node:fs');
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OutputStyleDiscoveryService,
  type OutputStyleSessionActivationService,
} from '@ptah-extension/output-styles';
import {
  createMockFileSystemProvider,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import type { Logger } from '@ptah-extension/vscode-core';

import {
  DEFAULT_SESSION_MAX_TURNS,
  SdkQueryOptionsBuilder,
  withPhaseDelivery,
  getActiveProviderId,
  namedActualLaunch,
  type QueryOptionsInput,
  type SdkQueryOptions,
} from './sdk-query-options-builder';
import { SkillPathRefusalError } from './skill-path-refusal.error';
import { PTAH_CORE_SYSTEM_PROMPT, PTAH_UI_HINT } from '../prompt-harness';
import {
  buildPtahFullPrompt,
  SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
} from '../prompt-harness/ptah-full-prompt';

/** A complete, typed phase dispatch; no cast to `PhaseDispatchV1`. */
function phaseFixture(
  disallowedTools: readonly string[] = [],
): PhaseDispatchV1 {
  const toolProfile = { disallowedTools, permission: 'allow' as const };
  return {
    version: 1,
    kind: 'implement',
    text: 'Implement the change',
    definition: {
      version: 1,
      kind: 'implement',
      input: [],
      deliverable: [],
      verdict: [],
      acceptanceStep: [],
      requiredCapabilities: [],
      machineCapabilities: [],
      toolProfile,
      discipline: {
        method: '',
        outputContract: '',
        returnValue: '',
        refusals: '',
        escalationProtocol: '',
      },
    },
    toolProfile,
  };
}

describe('SDK phase delivery', () => {
  it('keeps legacy prompts and appends resolved skill text', () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'test-'));
    try {
      const prompt = {
        type: 'preset' as const,
        preset: 'claude_code' as const,
        append: 'Existing',
      };
      expect(withPhaseDelivery(prompt, tmpRoot)).toBe(prompt);
      expect(
        withPhaseDelivery(prompt, tmpRoot, undefined, [
          { name: 'checks', text: 'Verify output' },
        ]),
      ).toEqual({
        ...prompt,
        append: 'Existing\n\nSkill checks: Verify output',
      });
    } finally {
      rmSync(tmpRoot, { recursive: true });
    }
  });

  it('reads in-workspace relative path skill correctly', () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'test-'));
    try {
      writeFileSync(join(tmpRoot, 'skill.txt'), 'Skill content here');
      const prompt = {
        type: 'preset' as const,
        preset: 'claude_code' as const,
        append: '',
      };
      const result = withPhaseDelivery(prompt, tmpRoot, undefined, [
        { name: 'custom', path: 'skill.txt' },
      ]);
      expect(
        result &&
          typeof result === 'object' &&
          'append' in result &&
          result.append,
      ).toContain('Skill custom: Skill content here');
    } finally {
      rmSync(tmpRoot, { recursive: true });
    }
  });

  it('rejects outside-workspace paths with traversal attempts', () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'test-'));
    try {
      const prompt = {
        type: 'preset' as const,
        preset: 'claude_code' as const,
        append: '',
      };
      expect(() =>
        withPhaseDelivery(prompt, tmpRoot, undefined, [
          { name: 'escape', path: '../outside.txt' },
        ]),
      ).toThrow(SkillPathRefusalError);
      expect(() =>
        withPhaseDelivery(prompt, tmpRoot, undefined, [
          { name: 'abs', path: '/' },
        ]),
      ).toThrow(SkillPathRefusalError);
    } finally {
      rmSync(tmpRoot, { recursive: true });
    }
  });

  it('skips missing in-workspace paths without crashing', () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'test-'));
    try {
      const prompt = {
        type: 'preset' as const,
        preset: 'claude_code' as const,
        append: 'Base',
      };
      const result = withPhaseDelivery(prompt, tmpRoot, undefined, [
        { name: 'missing', path: 'nonexistent.txt' },
      ]);
      expect(
        result &&
          typeof result === 'object' &&
          'append' in result &&
          result.append,
      ).toBe('Base');
    } finally {
      rmSync(tmpRoot, { recursive: true });
    }
  });
  it('refuses a directory link that escapes the workspace without reading its content', () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'test-'));
    const outside = mkdtempSync(join(tmpdir(), 'outside-'));
    try {
      writeFileSync(join(outside, 'skill.txt'), 'Outside secret content');
      symlinkSync(outside, join(tmpRoot, 'linked'), 'junction');
      const read = jest.spyOn(fsModule, 'readFileSync');
      try {
        const prompt = {
          type: 'preset' as const,
          preset: 'claude_code' as const,
          append: 'Base',
        };
        expect(() =>
          withPhaseDelivery(prompt, tmpRoot, undefined, [
            { name: 'escape', path: 'linked/skill.txt' },
          ]),
        ).toThrow(SkillPathRefusalError);
        expect(read).not.toHaveBeenCalledWith(
          join(outside, 'skill.txt'),
          'utf8',
        );
        expect(prompt.append).not.toContain('Outside secret content');
      } finally {
        read.mockRestore();
      }
    } finally {
      rmSync(tmpRoot, { recursive: true });
      rmSync(outside, { recursive: true });
    }
  });

  it('skips an unreadable skill and still appends phase text', () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'test-'));
    const path = join(tmpRoot, 'skill.txt');
    writeFileSync(path, 'Unreadable content');
    const originalRead = fsModule.readFileSync;
    const read = jest
      .spyOn(fsModule, 'readFileSync')
      .mockImplementation((file, ...args) => {
        if (file === path) throw new Error('Access denied');
        return originalRead(file, ...args);
      });
    try {
      const result = withPhaseDelivery(
        { type: 'preset', preset: 'claude_code', append: 'Base' },
        tmpRoot,
        phaseFixture(),
        [{ name: 'unreadable', path: 'skill.txt' }],
      );
      expect(
        result &&
          typeof result === 'object' &&
          'append' in result &&
          result.append,
      ).toBe('Base\n\nImplement the change');
    } finally {
      read.mockRestore();
      rmSync(tmpRoot, { recursive: true });
    }
  });
});
import {
  CLAUDE_CERTIFIED_ENV_KEYS,
  assertCertifiedLaunch,
  certifiedEnvDigest,
} from './claude-certified-launch';
import { CLAUDE_BUILTIN_SETTING_KEYS } from './claude-builtin-catalog';
import { clearSyncedClaudeSkillsCache } from './synced-claude-skills.reader';
import type {
  ClaudeAccountNamedRoute,
  ClaudeCertifiedLaunchContext,
} from '@ptah-extension/auth-providers-tokens';
import {
  INTERACTIVE_MCP_CREDENTIAL_MAX_AGE_MS,
  type IWorkspaceProvider,
  type McpCallerBinding,
} from '@ptah-extension/platform-core';
import { CODEX_PROXY_TOKEN_PLACEHOLDER } from '@ptah-extension/shared';
import { ModelNotAvailableError, SdkError } from '../errors';
import { PTAH_DISABLE_SDK_AUTO_MEMORY } from '../constants';
import type {
  McpHttpServerConfig,
  HookEvent,
  HookCallbackMatcher,
} from '../types/sdk-types/claude-sdk.types';
import type {
  AISessionConfig,
  AuthEnv,
  EffectiveCapabilitySet,
  McpHttpServerOverride,
  McpToolProfile,
  PermissionLevel,
  PhaseDispatchV1,
} from '@ptah-extension/shared';
import {
  DESKTOP_SUBAGENT_DENY_MESSAGE,
  DESKTOP_SUBAGENT_HOOK_MATCHER,
} from '../permission/desktop-subagent-gate';

// ---------------------------------------------------------------------------
// Test harness — minimal builder instance with all collaborators stubbed.
// `mergeMcpOverride` does not touch `this`, so passing `null`-ish stubs is
// safe for THIS spec only. Do NOT copy this harness for tests that exercise
// `build()` — those need the full DI graph.
// ---------------------------------------------------------------------------

interface BuilderWithMerge {
  mergeMcpOverride(
    base: Record<string, McpHttpServerConfig>,
    override: Record<string, McpHttpServerOverride> | undefined,
  ): Record<string, McpHttpServerConfig>;
}

function makeBuilder(): BuilderWithMerge {
  // The constructor signature is irrelevant for this helper — the method is
  // `this`-free. Bypass DI entirely with a constructed instance whose
  // collaborator slots are unused.
  const ctor = SdkQueryOptionsBuilder as unknown as new (
    ...args: unknown[]
  ) => SdkQueryOptionsBuilder;
  const instance = new ctor(
    /* logger              */ undefined,
    /* permissionHandler   */ undefined,
    /* subagentHookHandler */ undefined,
    /* compactionConfig    */ undefined,
    /* compactionHooks     */ undefined,
    /* worktreeHooks       */ undefined,
    /* providerEnvResolver */ undefined,
    /* modelService        */ undefined,
  );
  return instance as unknown as BuilderWithMerge;
}

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

describe('SdkQueryOptionsBuilder.mergeMcpOverride', () => {
  it('returns base unchanged (toBe identity) when override is undefined', () => {
    const builder = makeBuilder();
    const base: Record<string, McpHttpServerConfig> = {
      ptah: { type: 'http', url: 'http://localhost:1/foo' },
    };
    const result = builder.mergeMcpOverride(base, undefined);
    // Reference identity matters — the existing chat path must remain a
    // strict no-op when no override is supplied.
    expect(result).toBe(base);
  });

  it('returns base unchanged when override is empty object', () => {
    const builder = makeBuilder();
    const base: Record<string, McpHttpServerConfig> = {
      ptah: { type: 'http', url: 'http://localhost:1/foo' },
    };
    const result = builder.mergeMcpOverride(base, {});
    expect(result).toBe(base);
  });

  it('preserves the session-scoped Ptah URL on an override collision', () => {
    const builder = makeBuilder();
    const base: Record<string, McpHttpServerConfig> = {
      ptah: { type: 'http', url: 'http://localhost:1/registry' },
    };
    const override: Record<string, McpHttpServerOverride> = {
      ptah: { type: 'http', url: 'http://override.example/proxy' },
    };
    const result = builder.mergeMcpOverride(base, override);
    expect(result).not.toBe(base); // a new object is produced
    expect(result['ptah']).toEqual({
      type: 'http',
      url: 'http://localhost:1/registry',
    });
  });

  it('preserves base entries that are not overridden', () => {
    const builder = makeBuilder();
    const base: Record<string, McpHttpServerConfig> = {
      ptah: { type: 'http', url: 'http://localhost:1/registry' },
      other: { type: 'http', url: 'http://localhost:2/other' },
    };
    const override: Record<string, McpHttpServerOverride> = {
      added: {
        type: 'http',
        url: 'http://override.example/added',
        headers: { 'X-Trace': 'on' },
      },
    };
    const result = builder.mergeMcpOverride(base, override);
    expect(result['ptah']).toEqual({
      type: 'http',
      url: 'http://localhost:1/registry',
    });
    expect(result['other']).toEqual({
      type: 'http',
      url: 'http://localhost:2/other',
    });
    expect(result['added']).toEqual({
      type: 'http',
      url: 'http://override.example/added',
      headers: { 'X-Trace': 'on' },
    });
  });

  it('lets a caller override an existing non-ptah server key', () => {
    const builder = makeBuilder();
    const base: Record<string, McpHttpServerConfig> = {
      ptah: { type: 'http', url: 'http://localhost:1/session/owner' },
      other: { type: 'http', url: 'http://localhost:2/original' },
    };
    const override: Record<string, McpHttpServerOverride> = {
      other: { type: 'http', url: 'http://override.example/other' },
    };

    const result = builder.mergeMcpOverride(base, override);
    expect(result['ptah']).toEqual(base['ptah']);
    expect(result['other']).toEqual(override['other']);
  });
});

// ---------------------------------------------------------------------------
// build() — file checkpointing + agentProgressSummaries wiring
// ---------------------------------------------------------------------------
//
// Asserts the wiring contract for file checkpointing and subagent options:
//   - When `enableFileCheckpointing` is on (default), the SDK CLI flag
//     `--replay-user-messages` is forwarded via `extraArgs` so the SDK emits
//     `checkpointUuid` on user-message stream events. Without that flag,
//     `Query.rewindFiles()` silently no-ops because there is no UUID.
//   - When the caller opts out (`enableFileCheckpointing: false`), `extraArgs`
//     is absent (the conditional spread emits no key).
//   - `agentProgressSummaries` is NOT set (defaults false): it only adds the
//     periodic ~30s forked summary blurbs on `task_progress.summary`, not the
//     subagent execution tree. Tree visibility (task_started/SubagentStart +
//     subagent-text forwarding) is gated by the CLI experimental betas, which
//     `experimentalBetaEnv` keeps on for Anthropic-direct and local proxies.

describe('SdkQueryOptionsBuilder.build — file checkpointing wiring', () => {
  type SpecLogger = {
    info: jest.Mock;
    warn: jest.Mock;
    error: jest.Mock;
    debug: jest.Mock;
  };

  function makeSpecLogger(): SpecLogger {
    return {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    };
  }

  function makeFullBuilder(
    injectedLogger?: SpecLogger,
  ): SdkQueryOptionsBuilder {
    const logger = injectedLogger ?? makeSpecLogger();

    const permissionHandler = {
      createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
      budgetSendMessageRefusal: jest.fn((target: string) => {
        if (target === 'boom') throw new Error('budget lookup failed');
        return target === 'stopped' || target === 'warned'
          ? 'Start a fresh agent.'
          : undefined;
      }),
      budgetToolDenial: jest.fn(async (toolName: string) => {
        if (toolName === 'boom_tool') throw new Error('pause lookup failed');
        return toolName === 'Bash'
          ? 'Ptah budget monitor paused new work tools.'
          : undefined;
      }),
      logBudgetSendMessageHookDenial: jest.fn(
        (_sessionId: string, _tabId: unknown, toolUseID: string) =>
          logger.debug('[SdkPermissionHandler] Permission decision', {
            toolName: 'SendMessage',
            toolUseID,
            route: 'deny',
            decisionSource: 'subagent-budget',
          }),
      ),
    };

    const subagentHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };

    const compactionConfigProvider = {
      getConfig: jest
        .fn()
        .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
    };

    const compactionHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };

    const worktreeHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };

    // Empty AuthEnv → triggers Anthropic-direct path (no provider validation).
    const authEnv: AuthEnv = {} as AuthEnv;

    const modelService = {
      resolveModelId: jest
        .fn()
        .mockImplementation((m: string) => m || 'claude-sonnet-4'),
    };

    const memoryPromptInjector = {
      buildBlock: jest.fn().mockResolvedValue(''),
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue(''),
    };

    const postToolUseHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };

    const userPromptSubmitHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };

    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    return Object.assign(
      new ctor(
        logger,
        permissionHandler,
        subagentHookHandler,
        compactionConfigProvider,
        compactionHookHandler,
        worktreeHookHandler,
        fakeProviderEnvResolver(authEnv),
        modelService,
        memoryPromptInjector,
        postToolUseHookHandler,
        userPromptSubmitHookHandler,
        { createHooks: jest.fn().mockReturnValue({}) },
        { createHooks: jest.fn().mockReturnValue({}) },
        { createHooks: jest.fn().mockReturnValue({}) },
        { createHooks: jest.fn().mockReturnValue({}) },
        { createHooks: jest.fn().mockReturnValue({}) },
        { createHooks: jest.fn().mockReturnValue({}) },
        { createHooks: jest.fn().mockReturnValue({}) },
        { createHooks: jest.fn().mockReturnValue({}) },
        { createHooks: jest.fn().mockReturnValue({}) },
        { createHooks: jest.fn().mockReturnValue({}) },
      ),
      {
        mcpCallerCredentials: {
          issue: jest.fn().mockReturnValue('test-token'),
          revokeSubject: jest.fn(),
        },
      },
    );
  }

  interface BuildOverrides {
    phase?: PhaseDispatchV1;
    skills?: readonly import('@ptah-extension/shared').PhaseSkillV1[];
    sessionId?: string;
    mcpToolProfile?: McpToolProfile;
    enableFileCheckpointing?: boolean;
    permissionMode?: SdkQueryOptions['permissionMode'];
    forwardSubagentText?: boolean;
    /** The name the user gave the session (TASK_2026_402 Req 9). */
    sessionName?: string;
    /** Raw SDK title; absent for an adapter-generated fallback name. */
    sessionTitle?: string;
    resumeSessionId?: string;
  }

  /**
   * Build once and hand back the logger too, so a test can assert the `warn`
   * that a naming fallback emits.
   */
  async function buildWithLogger(overrides: BuildOverrides = {}) {
    const {
      sessionName,
      sessionTitle,
      resumeSessionId,
      mcpToolProfile,
      ...inputOverrides
    } = overrides;
    const logger = makeSpecLogger();
    const builder = makeFullBuilder(logger);
    const sessionConfig: AISessionConfig = {
      model: 'claude-sonnet-4',
      projectPath: 'D:/tmp/ws',
      // Every real interactive session carries a tabId; it is the routing id
      // the MCP `/session/{id}` segment is built from (TASK_2026_295).
      tabId: 'tab-fixture',
      ...(mcpToolProfile ? { mcpToolProfile } : {}),
      ...(sessionName === undefined ? {} : { sessionName }),
      ...(sessionTitle === undefined ? {} : { sessionTitle }),
    } as AISessionConfig;
    // Empty async iterable — `build()` does not iterate it, just attaches.
    const userMessageStream = (async function* () {
      // Intentionally empty.
    })();
    const cfg = await builder.build({
      userMessageStream,
      abortController: new AbortController(),
      sessionConfig,
      ...(resumeSessionId ? { resumeSessionId } : {}),
      ...inputOverrides,
    });
    return { options: cfg.options, logger };
  }

  it('includes the supplied phase definition and skills in built SDK query options', async () => {
    const phase = phaseFixture();
    const skills = [{ name: 'checks', text: 'Verify output' }];
    const { options } = await buildWithLogger({ phase, skills });
    expect(options.systemPrompt).toEqual(
      expect.objectContaining({
        append: expect.stringContaining(
          'Implement the change\n\nSkill checks: Verify output',
        ),
      }),
    );
  });

  it('routes SDK SendMessage through PreToolUse before an auto-allow skips canUseTool', async () => {
    const { options, logger } = await buildWithLogger({
      sessionId: 'session-1',
    });
    const gate = options.hooks?.PreToolUse?.[0];
    expect(gate?.matcher).toBe('SendMessage');
    const hook = gate?.hooks[0];
    expect(hook).toBeDefined();
    const base = {
      hook_event_name: 'PreToolUse' as const,
      session_id: 'session-1',
      transcript_path: '',
      cwd: 'D:/tmp/ws',
      tool_name: 'SendMessage',
      tool_use_id: 'send-1',
    };
    const context = { signal: new AbortController().signal };
    const denied = await hook?.(
      { ...base, tool_input: { to: 'stopped' } },
      'send-1',
      context,
    );
    expect(denied).toEqual(
      expect.objectContaining({
        hookSpecificOutput: expect.objectContaining({
          permissionDecision: 'deny',
          permissionDecisionReason: 'Start a fresh agent.',
        }),
      }),
    );
    expect(
      await hook?.(
        { ...base, tool_input: { to: 'warned' } },
        'send-2',
        context,
      ),
    ).toEqual(
      expect.objectContaining({
        hookSpecificOutput: expect.objectContaining({
          permissionDecision: 'deny',
        }),
      }),
    );
    expect(logger.debug).toHaveBeenCalledWith(
      '[SdkPermissionHandler] Permission decision',
      expect.objectContaining({
        toolName: 'SendMessage',
        route: 'deny',
        decisionSource: 'subagent-budget',
      }),
    );
    expect(
      await hook?.(
        { ...base, tool_input: { to: 'running' } },
        'send-1',
        context,
      ),
    ).toEqual({});
  });

  it('fails open with a warning when the SendMessage budget gate throws', async () => {
    const { options, logger } = await buildWithLogger({
      sessionId: 'session-1',
    });
    const hook = options.hooks?.PreToolUse?.[0]?.hooks[0];
    const input = {
      hook_event_name: 'PreToolUse' as const,
      session_id: 'session-1',
      transcript_path: '',
      cwd: 'D:/tmp/ws',
      tool_name: 'SendMessage',
      tool_use_id: 'send-2',
      tool_input: { to: 'boom' },
    };
    const result = await hook?.(input, 'send-2', {
      signal: new AbortController().signal,
    });
    expect(result).toEqual({});
    expect(logger.warn).toHaveBeenCalledWith(
      '[SdkQueryOptionsBuilder] SendMessage budget gate failed; allowing the call',
      expect.objectContaining({
        toolUseId: 'send-2',
        error: 'budget lookup failed',
      }),
    );
  });

  it('denies a tool in the matcher-less paused-tool hook and allows the rest', async () => {
    const { options } = await buildWithLogger({ sessionId: 'session-1' });
    const gate = options.hooks?.PreToolUse?.[1];
    expect(gate?.matcher).toBeUndefined();
    const base = {
      hook_event_name: 'PreToolUse' as const,
      session_id: 'session-1',
      transcript_path: '',
      cwd: 'D:/tmp/ws',
      tool_use_id: 'pause-1',
      tool_input: {},
    };
    const context = { signal: new AbortController().signal };
    expect(
      await gate?.hooks[0]({ ...base, tool_name: 'Bash' }, 'pause-1', context),
    ).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Ptah budget monitor paused new work tools.',
      },
    });
    expect(
      await gate?.hooks[0]({ ...base, tool_name: 'Read' }, 'pause-2', context),
    ).toEqual({});
  });

  it('fails open with a warning when the paused-tool hook throws', async () => {
    const { options, logger } = await buildWithLogger({
      sessionId: 'session-1',
    });
    const hook = options.hooks?.PreToolUse?.[1]?.hooks[0];
    const result = await hook?.(
      {
        hook_event_name: 'PreToolUse',
        session_id: 'session-1',
        transcript_path: '',
        cwd: 'D:/tmp/ws',
        tool_name: 'boom_tool',
        tool_use_id: 'pause-3',
        tool_input: {},
      },
      'pause-3',
      { signal: new AbortController().signal },
    );
    expect(result).toEqual({});
    expect(logger.warn).toHaveBeenCalledWith(
      '[SdkQueryOptionsBuilder] Paused-tool gate failed; allowing the call',
      expect.objectContaining({
        toolUseId: 'pause-3',
        error: 'pause lookup failed',
      }),
    );
  });

  it('warns when SendMessage has no resolvable session id', async () => {
    const { options, logger } = await buildWithLogger();
    const hook = options.hooks?.PreToolUse?.[0]?.hooks[0];
    expect(
      await hook?.(
        {
          hook_event_name: 'PreToolUse',
          session_id: '',
          transcript_path: '',
          cwd: 'D:/tmp/ws',
          tool_name: 'SendMessage',
          tool_use_id: 'send-no-session',
          tool_input: { to: 'stopped' },
        },
        'send-no-session',
        { signal: new AbortController().signal },
      ),
    ).toEqual({});
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('missing session id'),
      expect.objectContaining({
        hasSessionId: false,
        eventName: 'PreToolUse',
        agentId: 'stopped',
        toolName: 'SendMessage',
      }),
    );
  });

  it('builds the Apps MCP URL from sessionConfig', async () => {
    const options = await buildWith({ mcpToolProfile: 'apps' });
    expect(options.mcpServers?.['ptah']).toEqual(
      expect.objectContaining({
        url: expect.stringMatching(
          /\/session\/tab-fixture\/workspace\/D%3A%2Ftmp%2Fws\/profile\/apps$/,
        ),
      }),
    );
  });

  async function buildWith(overrides: BuildOverrides = {}) {
    const { options } = await buildWithLogger(overrides);
    return options;
  }

  it("sets extraArgs['replay-user-messages'] = null when checkpointing is on by default", async () => {
    const opts = await buildWith();
    expect(opts.enableFileCheckpointing).toBe(true);
    expect(opts.extraArgs?.['replay-user-messages']).toBeNull();
  });

  it('keeps the session name when checkpointing is explicitly disabled', async () => {
    // The two flags share one extraArgs object but not one condition. They did
    // share a conditional spread once, which made disabling checkpointing
    // silently take the session name with it.
    const opts = await buildWith({ enableFileCheckpointing: false });
    expect(opts.enableFileCheckpointing).toBe(false);
    expect(opts.extraArgs).not.toHaveProperty('replay-user-messages');
    expect(opts.extraArgs?.['name']).toEqual(expect.any(String));
  });

  it('names the session deliberately rather than letting the CLI derive one', async () => {
    const opts = await buildWith();
    expect(opts.extraArgs?.['name']).toMatch(/^ptah-[a-z0-9-]+$/);
  });

  // ---------------------------------------------------------------------
  // The user's session name on the TWO name surfaces (TASK_2026_402 Req 9).
  // `extraArgs['name']` is the REGISTRY name a peer reads — slugified.
  // `options.title` is the session TITLE a human reads — raw.
  // ---------------------------------------------------------------------

  it('slugifies a name with spaces and punctuation into the registry name', async () => {
    const opts = await buildWith({ sessionName: 'Fix the Billing Bug!' });
    // The suffix is LAST and is `tab-fixture`.slice(0, 6) plus the allocation
    // id — the process id and a monotonic counter, both base 36. The routing
    // id alone repeats across a restart of the same tab.
    expect(opts.extraArgs?.['name']).toMatch(
      /^ptah-ws-fix-the-billing-bug-tab-fi[0-9a-z]{8,}$/,
    );
  });

  it('falls back to the default role — and warns — when the name slugifies to nothing', async () => {
    // An emoji- or punctuation-only name leaves nothing of `[a-z0-9-]`.
    // Dropping `--name` here would hand the session back to the CLI's derived
    // naming, so the fallback keeps the deliberate name instead.
    const { options, logger } = await buildWithLogger({
      sessionName: '!!! ***',
    });

    expect(options.extraArgs?.['name']).toMatch(
      /^ptah-ws-chat-tab-fi[0-9a-z]{8,}$/,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('did not survive'),
      expect.objectContaining({ sessionNameLength: 7 }),
    );
  });

  it('truncates the HEAD of an over-long name and leaves the uniqueness suffix intact', async () => {
    // Trimming the tail would trade a long name for a colliding one.
    const opts = await buildWith({ sessionName: 'a'.repeat(120) });

    const name = opts.extraArgs?.['name'] as string;
    expect(name).toMatch(/-tab-fi[0-9a-z]{8,}$/);
    expect(name.length).toBeLessThanOrEqual(64);
    expect(name.startsWith('ptah-ws-aaa')).toBe(true);
  });

  it('gives two spawns of the SAME tab different registry names', async () => {
    // Defect 2 of TASK_2026_466: pids 2368 and 17564 both registered
    // `ptah-ptah-extension-…-03497c` because the suffix was the tab id alone.
    // A peer addressing that name could not know which process it reached.
    const first = await buildWith({ sessionName: 'Fix the Billing Bug!' });
    const second = await buildWith({ sessionName: 'Fix the Billing Bug!' });

    const firstName = first.extraArgs?.['name'] as string;
    const secondName = second.extraArgs?.['name'] as string;
    expect(firstName).not.toBe(secondName);
    // Same head, so a person still reads the same session in a log.
    const head = 'ptah-ws-fix-the-billing-bug-tab-fi';
    expect(firstName.startsWith(head)).toBe(true);
    expect(secondName.startsWith(head)).toBe(true);
  });

  it('gives EVERY allocation a different name, because the suffix is derived and not drawn', async () => {
    // Review finding 2 of the batch-2 rejection: four hex characters made a
    // collision unlikely, not impossible, and nothing downstream detects one.
    // The allocation id is `<pid base 36><monotonic counter base 36>`, so two
    // sessions of one host process differ by counter and two host processes
    // differ by pid. Uniqueness among LIVE sessions holds by construction, and
    // this spec cannot pass by luck.
    const names = new Set<string>();
    for (let index = 0; index < 500; index += 1) {
      const opts = await buildWith({ sessionName: 'Fix the Billing Bug!' });
      names.add(opts.extraArgs?.['name'] as string);
    }
    expect(names.size).toBe(500);
  });

  it('carries the RAW name as the session title for a new session', async () => {
    const opts = await buildWith({
      sessionName: 'Fix the Billing Bug!',
      sessionTitle: 'Fix the Billing Bug!',
    });
    expect(opts.title).toBe('Fix the Billing Bug!');
  });

  it('builds --name from a fallback without suppressing SDK auto-title generation', async () => {
    const fallbackName = 'Session 9/15/2026';
    const opts = await buildWith({ sessionName: fallbackName });

    expect(opts.title).toBeUndefined();
    expect(opts.extraArgs?.['name']).toMatch(
      /^ptah-ws-session-9-15-2026-tab-fi[0-9a-z]{8,}$/,
    );
  });

  it('sets no title when the user has not named the session', async () => {
    const opts = await buildWith();
    expect(opts.title).toBeUndefined();
  });

  it('sets no title on a RESUME, where the persisted title wins anyway', async () => {
    // `Options.title` documents that a resumed session's persisted title takes
    // precedence, so writing one here would be a silent no-op.
    const opts = await buildWith({
      sessionName: 'Renamed by the user',
      resumeSessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000009',
    });
    expect(opts.title).toBeUndefined();
    // The registry name still rides along — a resume is a NEW process, so it
    // gets a NEW registry record and `--name` applies to it.
    expect(opts.extraArgs?.['name']).toMatch(
      /^ptah-ws-renamed-by-the-user-tab-fi[0-9a-z]{8,}$/,
    );
  });

  it('disables the SDK built-in auto-memory subsystem (Ptah uses its own indexed memory)', async () => {
    const opts = await buildWith();
    // Serialized, because `crossSessionInbound` is a key the installed
    // `Settings` interface does not model. See `buildFlagSettingsArg`.
    // `subagentPromptCacheTtl: '1h'` is the `auto` default for a session that
    // can spawn subagents (TASK_2026_597 N1).
    expect(JSON.parse(opts.settings as string)).toEqual({
      autoMemoryEnabled: false,
      autoDreamEnabled: false,
      disableBundledSkills: true,
      skillListingMaxDescChars: 200,
      crossSessionInbound: 'accept',
      subagentPromptCacheTtl: '1h',
    });
  });

  it('does not set agentProgressSummaries (defaults to false — no periodic forked summaries)', async () => {
    const opts = await buildWith();
    expect(opts.agentProgressSummaries).toBeUndefined();

    const optsOff = await buildWith({ enableFileCheckpointing: false });
    expect(optsOff.agentProgressSummaries).toBeUndefined();
  });

  it('defaults forwardSubagentText to true when the caller does not specify it', async () => {
    const opts = await buildWith();
    expect(opts.forwardSubagentText).toBe(true);
  });

  it('honors forwardSubagentText: false (the chatty-subagent killswitch)', async () => {
    const opts = await buildWith({ forwardSubagentText: false });
    expect(opts.forwardSubagentText).toBe(false);
  });

  it('pairs allowDangerouslySkipPermissions with bypassPermissions (YOLO) so MCP tool calls do not self-deny', async () => {
    const opts = await buildWith({ permissionMode: 'bypassPermissions' });
    expect(opts.permissionMode).toBe('bypassPermissions');
    expect(opts.allowDangerouslySkipPermissions).toBe(true);
  });

  it('does NOT set allowDangerouslySkipPermissions outside bypassPermissions', async () => {
    const optsDefault = await buildWith({ permissionMode: 'default' });
    expect(optsDefault.allowDangerouslySkipPermissions).toBe(false);

    const optsAcceptEdits = await buildWith({ permissionMode: 'acceptEdits' });
    expect(optsAcceptEdits.allowDangerouslySkipPermissions).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// build() — activityHold reaches the subagent hooks (TASK_2026_363).
// The subagent hooks hold the watchdog for every registered subagent; the
// builder is the only place that can hand the hold to them.
// ---------------------------------------------------------------------------

describe('SdkQueryOptionsBuilder.build — activityHold forwarded to subagent hooks (TASK_2026_363)', () => {
  function makeBuilderWithSubagentSpy(): {
    builder: SdkQueryOptionsBuilder;
    createHooksSpy: jest.Mock;
  } {
    const noopHooks = () => ({ createHooks: jest.fn().mockReturnValue({}) });
    const createHooksSpy = jest
      .fn()
      .mockReturnValue({} as Partial<Record<HookEvent, HookCallbackMatcher[]>>);
    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    const builder = new ctor(
      { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
      {
        createCallback: jest
          .fn()
          .mockReturnValue(() => ({ behavior: 'allow' })),
      },
      { createHooks: createHooksSpy },
      {
        getConfig: jest
          .fn()
          .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
      },
      noopHooks(),
      noopHooks(),
      fakeProviderEnvResolver({} as AuthEnv),
      {
        resolveModelId: jest
          .fn()
          .mockImplementation((m: string) => m || 'claude-sonnet-4'),
      },
      {
        buildBlock: jest.fn().mockResolvedValue(''),
        buildSessionStartBlock: jest.fn().mockResolvedValue(''),
        buildCorpusBlock: jest.fn().mockResolvedValue(''),
      },
      noopHooks(),
      noopHooks(),
      noopHooks(),
      noopHooks(),
      noopHooks(),
      noopHooks(),
      noopHooks(),
      noopHooks(),
      noopHooks(),
      noopHooks(),
      noopHooks(),
      noopHooks(),
      undefined,
      undefined,
      undefined,
      {
        issue: jest.fn().mockReturnValue('test-token'),
        revokeSubject: jest.fn(),
      },
    );
    return { builder, createHooksSpy };
  }

  async function buildWithHold(
    activityHold?: {
      hold: jest.Mock;
      release: jest.Mock;
    },
    phase?: PhaseDispatchV1,
  ): Promise<jest.Mock> {
    const { builder, createHooksSpy } = makeBuilderWithSubagentSpy();
    const userMessageStream = (async function* () {
      // Intentionally empty.
    })();
    await builder.build({
      phase,
      userMessageStream,
      abortController: new AbortController(),
      sessionConfig: {
        model: 'claude-sonnet-4',
        projectPath: 'D:/tmp/ws',
        tabId: 'tab-fixture',
      } as AISessionConfig,
      sessionId: 'sess-1',
      activityHold,
    });
    return createHooksSpy;
  }

  it('does not give child registration ownership of the parent watchdog', async () => {
    const activityHold = { hold: jest.fn(), release: jest.fn() };

    const createHooksSpy = await buildWithHold(activityHold);

    expect(createHooksSpy).toHaveBeenCalledTimes(1);
    expect(createHooksSpy).toHaveBeenCalledWith(
      'D:/tmp/ws',
      'sess-1',
      undefined,
      { memoryContext: true },
    );
  });

  it('passes undefined when the caller has no watchdog', async () => {
    const createHooksSpy = await buildWithHold(undefined);

    expect(createHooksSpy).toHaveBeenCalledWith(
      'D:/tmp/ws',
      'sess-1',
      undefined,
      { memoryContext: true },
    );
  });

  it('passes the session phase kind to the subagent hook handler', async () => {
    const createHooksSpy = await buildWithHold(undefined, phaseFixture());
    expect(createHooksSpy).toHaveBeenCalledWith(
      'D:/tmp/ws',
      'sess-1',
      'implement',
      { memoryContext: true },
    );
  });
});

// ---------------------------------------------------------------------------
// build() — auto-compact control (TASK_2026_414 / TASK_2026_411 B8).
// Compaction settings reach the runtime ONLY through the flag-tier settings
// object. The old CLAUDE_CODE_MAX_CONTEXT_TOKENS override is gone: the pinned
// CLI reads that variable only when DISABLE_COMPACT is also set.
// ---------------------------------------------------------------------------

describe('SdkQueryOptionsBuilder.build — auto-compact control', () => {
  function makeBuilder(
    baseUrl: string | undefined,
    compactionConfig: {
      enabled: boolean;
      contextTokenThreshold: number | null;
    } = { enabled: true, contextTokenThreshold: null },
  ): SdkQueryOptionsBuilder {
    const noopHooks = { createHooks: jest.fn().mockReturnValue({}) };
    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    return new ctor(
      { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
      {
        createCallback: jest
          .fn()
          .mockReturnValue(() => ({ behavior: 'allow' })),
      },
      noopHooks,
      { getConfig: jest.fn().mockReturnValue(compactionConfig) },
      noopHooks,
      noopHooks,
      fakeProviderEnvResolver(
        (baseUrl ? { ANTHROPIC_BASE_URL: baseUrl } : {}) as AuthEnv,
      ),
      {
        resolveModelId: jest.fn().mockImplementation((m: string) => m),
        hasCachedModels: jest.fn().mockReturnValue(false),
        getSupportedModels: jest.fn(),
      },
      {
        buildBlock: jest.fn().mockResolvedValue(''),
        buildSessionStartBlock: jest.fn().mockResolvedValue(''),
        buildCorpusBlock: jest.fn().mockResolvedValue(''),
      },
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      undefined,
      undefined,
      undefined,
      {
        issue: jest.fn().mockReturnValue('test-token'),
        revokeSubject: jest.fn(),
      },
    );
  }

  async function buildOptions(
    baseUrl: string | undefined,
    model: string,
    compactionConfig?: {
      enabled: boolean;
      contextTokenThreshold: number | null;
    },
    outputStyleName?: string,
  ): Promise<Awaited<ReturnType<SdkQueryOptionsBuilder['build']>>['options']> {
    const userMessageStream = (async function* () {
      // Intentionally empty.
    })();
    const cfg = await makeBuilder(baseUrl, compactionConfig).build({
      userMessageStream,
      abortController: new AbortController(),
      sessionConfig: {
        model,
        projectPath: 'D:/tmp/ws',
        tabId: 'tab-fixture',
        ...(outputStyleName ? { outputStyleName } : {}),
      } as AISessionConfig,
    });
    return cfg.options;
  }

  /**
   * `options.settings` is a STRING on the interactive path.
   *
   * `buildFlagSettingsArg` serializes the flag tier so `crossSessionInbound`
   * can ride it — the installed `Settings` interface does not model that key.
   * So these assertions parse the value instead of reading properties off it.
   */
  function parsedSettings(
    options: Awaited<ReturnType<SdkQueryOptionsBuilder['build']>>['options'],
  ): Record<string, unknown> {
    expect(typeof options.settings).toBe('string');
    return JSON.parse(options.settings as string) as Record<string, unknown>;
  }

  /**
   * The keys every interactive session carries, whatever compaction says.
   * `subagentPromptCacheTtl: '1h'` is the `auto` default for a session that
   * can spawn subagents (TASK_2026_597 N1).
   */
  const ALWAYS = {
    autoMemoryEnabled: false,
    autoDreamEnabled: false,
    disableBundledSkills: true,
    skillListingMaxDescChars: 200,
    crossSessionInbound: 'accept',
    subagentPromptCacheTtl: '1h',
  } as const;

  it('never emits CLAUDE_CODE_MAX_CONTEXT_TOKENS, even for a proxied model with a known window', async () => {
    const saved = process.env['CLAUDE_CODE_MAX_CONTEXT_TOKENS'];
    delete process.env['CLAUDE_CODE_MAX_CONTEXT_TOKENS'];
    try {
      const opts = await buildOptions(
        'http://127.0.0.1:4000',
        'claude-sonnet-4-5',
      );
      const env = opts.env as Record<string, string | undefined>;
      expect(env['CLAUDE_CODE_MAX_CONTEXT_TOKENS']).toBeUndefined();
    } finally {
      if (saved !== undefined) {
        process.env['CLAUDE_CODE_MAX_CONTEXT_TOKENS'] = saved;
      }
    }
  });

  it('explicit threshold sets settings.autoCompactWindow', async () => {
    const opts = await buildOptions(undefined, 'claude-sonnet-4-5', {
      enabled: true,
      contextTokenThreshold: 150_000,
    });
    expect(parsedSettings(opts)).toEqual({
      ...ALWAYS,
      autoCompactWindow: 150_000,
    });
  });

  it('compaction disabled sets settings.autoCompactEnabled false and no window', async () => {
    const opts = await buildOptions(undefined, 'claude-sonnet-4-5', {
      enabled: false,
      contextTokenThreshold: 150_000,
    });
    expect(parsedSettings(opts)).toEqual({
      ...ALWAYS,
      autoCompactEnabled: false,
    });
  });

  it('outputStyleName and autoCompactWindow coexist and PTAH_DISABLE_SDK_AUTO_MEMORY is not mutated', async () => {
    const snapshot = { ...PTAH_DISABLE_SDK_AUTO_MEMORY };
    const opts = await buildOptions(
      undefined,
      'claude-sonnet-4-5',
      { enabled: true, contextTokenThreshold: 1_000_000 },
      'Explanatory',
    );
    expect(parsedSettings(opts)).toEqual({
      ...ALWAYS,
      outputStyle: 'Explanatory',
      autoCompactWindow: 1_000_000,
    });
    expect(PTAH_DISABLE_SDK_AUTO_MEMORY).toEqual(snapshot);
  });

  it('first-party with defaults delegates the auto-compact window to the runtime', async () => {
    const snapshot = { ...PTAH_DISABLE_SDK_AUTO_MEMORY };
    const opts = await buildOptions(
      'https://api.anthropic.com',
      'claude-sonnet-4-5',
    );
    expect(parsedSettings(opts)).toEqual({
      ...ALWAYS,
    });
    expect(PTAH_DISABLE_SDK_AUTO_MEMORY).toEqual(snapshot);
  });
});

// ---------------------------------------------------------------------------
// build() — disclosure of dropped user-tier settings (TASK_2026_408)
// ---------------------------------------------------------------------------
//
// A localhost base URL drops the `user` setting source. The builder says so
// once, in an info line, and `settingSources` itself is unchanged.

describe('SdkQueryOptionsBuilder.build — dropped user-tier disclosure', () => {
  const DISCLOSURE_PREFIX =
    '[SdkQueryOptionsBuilder] Localhost ANTHROPIC_BASE_URL session (translation proxy or local provider): user-tier settings';

  interface LoggerStub {
    info: jest.Mock;
    warn: jest.Mock;
    error: jest.Mock;
    debug: jest.Mock;
  }

  function makeBuilder(
    logger: LoggerStub,
    baseUrl: string | undefined,
    unattended?: UnattendedSessionPolicyRegistry,
  ): SdkQueryOptionsBuilder {
    const noopHooks = { createHooks: jest.fn().mockReturnValue({}) };
    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    return new ctor(
      logger,
      {
        createCallback: jest
          .fn()
          .mockReturnValue(() => ({ behavior: 'allow' })),
      },
      noopHooks,
      {
        getConfig: jest
          .fn()
          .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
      },
      noopHooks,
      noopHooks,
      fakeProviderEnvResolver(
        (baseUrl ? { ANTHROPIC_BASE_URL: baseUrl } : {}) as AuthEnv,
      ),
      {
        resolveModelId: jest.fn().mockImplementation((m: string) => m),
        hasCachedModels: jest.fn().mockReturnValue(false),
        getSupportedModels: jest.fn(),
      },
      {
        buildBlock: jest.fn().mockResolvedValue(''),
        buildSessionStartBlock: jest.fn().mockResolvedValue(''),
        buildCorpusBlock: jest.fn().mockResolvedValue(''),
      },
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      undefined,
      undefined,
      undefined,
      {
        issue: jest.fn().mockReturnValue('test-token'),
        revokeSubject: jest.fn(),
      },
      // Optional ports up to the last one, which is the child policy registry.
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      unattended,
    );
  }

  function makeLogger(): LoggerStub {
    return {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    };
  }

  async function buildWith(
    logger: LoggerStub,
    builderBaseUrl: string | undefined,
    authEnvOverride?: AuthEnv,
    child?: {
      registry: UnattendedSessionPolicyRegistry;
      level?: 'ask' | 'auto-edit' | 'plan' | 'yolo';
      permissionMode?: 'acceptEdits' | 'default';
    },
  ): Promise<Awaited<ReturnType<SdkQueryOptionsBuilder['build']>>['options']> {
    const userMessageStream = (async function* () {
      // Intentionally empty.
    })();
    const cfg = await makeBuilder(
      logger,
      builderBaseUrl,
      child?.registry,
    ).build({
      userMessageStream,
      ...(child?.level ? { permissionLevelResolver: () => child.level! } : {}),
      ...(child?.permissionMode
        ? { permissionMode: child.permissionMode }
        : {}),
      abortController: new AbortController(),
      sessionConfig: {
        model: 'claude-sonnet-4-5',
        projectPath: 'D:/tmp/ws',
        tabId: 'tab-fixture',
      } as AISessionConfig,
      ...(authEnvOverride ? { authEnvOverride } : {}),
    });
    return cfg.options;
  }

  function disclosureCalls(logger: LoggerStub): unknown[][] {
    return logger.info.mock.calls.filter(
      (call: unknown[]) =>
        typeof call[0] === 'string' && call[0].startsWith(DISCLOSURE_PREFIX),
    );
  }

  it.each(['http://127.0.0.1:4000', 'http://localhost:8080/v1'])(
    'localhost base URL %s logs the disclosure once and drops the user tier',
    async (baseUrl) => {
      const logger = makeLogger();
      const opts = await buildWith(logger, baseUrl);

      const calls = disclosureCalls(logger);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toEqual([
        '[SdkQueryOptionsBuilder] Localhost ANTHROPIC_BASE_URL session (translation proxy or local provider): user-tier settings (~/.claude skills, commands, agents, hooks, output styles, settings.json) are not loaded; project (.claude/) and local tiers are. See TASK_2026_408 ownership.md.',
      ]);
      expect(opts.settingSources).toEqual(['project', 'local']);
    },
  );

  it.each([
    ['direct Anthropic', 'https://api.anthropic.com'],
    ['a non-localhost custom provider', 'https://api.kimi.ai/coding/'],
    ['an absent base URL', undefined],
  ])(
    '%s logs no disclosure and keeps the user tier',
    async (_label, baseUrl) => {
      const logger = makeLogger();
      const opts = await buildWith(logger, baseUrl);

      expect(disclosureCalls(logger)).toHaveLength(0);
      expect(opts.settingSources).toEqual(['user', 'project', 'local']);
    },
  );

  describe('child session below yolo', () => {
    const policy = (
      extra: Partial<UnattendedSessionPolicy> = {},
    ): UnattendedSessionPolicy => ({
      bashAllowlist: [],
      writableRoot: '/tmp/child',
      denyWindowMs: 0,
      ownerLabel: 'owner',
      childLabel: 'child',
      parentRoutingId: 'parent-tab',
      ...extra,
    });

    it.each(['ask', 'auto-edit', 'plan'] as const)(
      '%s: loads only user settings, on every build of the same tab (resume, successor)',
      async (level) => {
        const registry = new UnattendedSessionPolicyRegistry();
        registry.register('tab-fixture', policy());
        for (let build = 0; build < 2; build++) {
          const opts = await buildWith(
            makeLogger(),
            'https://api.anthropic.com',
            undefined,
            { registry, level },
          );
          expect(opts.settingSources).toEqual(['user']);
        }
      },
    );

    it('a limited auto-edit child never gets acceptEdits, so canUseTool runs first', async () => {
      const registry = new UnattendedSessionPolicyRegistry();
      registry.register('tab-fixture', policy());
      const opts = await buildWith(
        makeLogger(),
        'https://api.anthropic.com',
        undefined,
        {
          registry,
          level: 'auto-edit',
          permissionMode: 'acceptEdits',
        },
      );
      expect(opts.permissionMode).toBe('default');
      expect(opts.canUseTool).toBeDefined();
    });

    it('an auto-edit session that is not limited keeps acceptEdits', async () => {
      const registry = new UnattendedSessionPolicyRegistry();
      const opts = await buildWith(
        makeLogger(),
        'https://api.anthropic.com',
        undefined,
        {
          registry,
          level: 'auto-edit',
          permissionMode: 'acceptEdits',
        },
      );
      expect(opts.permissionMode).toBe('acceptEdits');
    });

    it('a child with an unreadable level counts as limited', async () => {
      const registry = new UnattendedSessionPolicyRegistry();
      registry.register('tab-fixture', policy());
      const opts = await buildWith(
        makeLogger(),
        'https://api.anthropic.com',
        undefined,
        { registry },
      );
      expect(opts.settingSources).toEqual(['user']);
    });

    it('a child at yolo and a normal session keep all sources', async () => {
      const registry = new UnattendedSessionPolicyRegistry();
      registry.register('tab-fixture', policy());
      const yolo = await buildWith(
        makeLogger(),
        'https://api.anthropic.com',
        undefined,
        { registry, level: 'yolo' },
      );
      expect(yolo.settingSources).toEqual(['user', 'project', 'local']);
      const other = await buildWith(
        makeLogger(),
        'https://api.anthropic.com',
        undefined,
        {
          registry: new UnattendedSessionPolicyRegistry(),
          level: 'ask',
        },
      );
      expect(other.settingSources).toEqual(['user', 'project', 'local']);
    });

    it('a limited child gets CLAUDE.md as prompt text, and a normal session does not', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-instr-'));
      fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'Run few tests.');
      const registry = new UnattendedSessionPolicyRegistry();
      registry.register('tab-fixture', policy());
      const run = async (reg: UnattendedSessionPolicyRegistry) => {
        const cfg = await makeBuilder(
          makeLogger(),
          'https://api.anthropic.com',
          reg,
        ).build({
          userMessageStream: (async function* () {
            /* empty */
          })(),
          abortController: new AbortController(),
          permissionLevelResolver: () => 'ask',
          sessionConfig: {
            model: 'claude-sonnet-4-5',
            projectPath: dir,
            tabId: 'tab-fixture',
          } as AISessionConfig,
        });
        return JSON.stringify(cfg.options.systemPrompt);
      };
      expect(await run(registry)).toContain('Run few tests.');
      expect(await run(new UnattendedSessionPolicyRegistry())).not.toContain(
        'Run few tests.',
      );
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('a localhost provider keeps no user tier for a limited child', async () => {
      const registry = new UnattendedSessionPolicyRegistry();
      registry.register('tab-fixture', policy());
      const opts = await buildWith(
        makeLogger(),
        'http://127.0.0.1:4000',
        undefined,
        { registry, level: 'ask' },
      );
      expect(opts.settingSources).toEqual([]);
    });
  });

  it('follows authEnvOverride, the same env settingSources is derived from', async () => {
    const logger = makeLogger();
    const opts = await buildWith(logger, 'https://api.anthropic.com', {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000',
    } as AuthEnv);

    expect(disclosureCalls(logger)).toHaveLength(1);
    expect(opts.settingSources).toEqual(['project', 'local']);
  });
});

// ---------------------------------------------------------------------------
// build() — system prompt prepend order: sessionStart → corpusPrime → memoryRecall → preset
// ---------------------------------------------------------------------------
//
// Verifies the chokepoint composition rule from TASK_2026_136 Batch D.
// The corpus slot is intentionally empty in Batch D — it is wired by Batch C1.

describe('SdkQueryOptionsBuilder.buildSystemPrompt — prepend order', () => {
  interface InjectorStub {
    buildBlock: jest.Mock<Promise<string>, [string, string?]>;
    buildSessionStartBlock: jest.Mock<Promise<string>, [string?]>;
    buildCorpusBlock: jest.Mock<Promise<string>, [string, number?]>;
  }

  function makeBuilderForPrepend(
    injector: InjectorStub,
    authEnv: AuthEnv = {},
    styleActivation: { resolveSessionFields: jest.Mock } | null = {
      resolveSessionFields: jest
        .fn()
        .mockResolvedValue({ outputStyleBody: 'STYLE' }),
    },
    symbolInjector = {
      buildBlock: jest.fn(async (query: string) => `SYMBOLS for ${query}`),
    },
  ): SdkQueryOptionsBuilder {
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as const;
    const permissionHandler = {
      createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
    };
    const subagentHookHandler = {
      createHooks: jest.fn().mockReturnValue({}),
    };
    const compactionConfigProvider = {
      getConfig: jest.fn().mockReturnValue({
        enabled: true,
        contextTokenThreshold: null,
      }),
    };
    const compactionHookHandler = {
      createHooks: jest.fn().mockReturnValue({}),
    };
    const worktreeHookHandler = {
      createHooks: jest.fn().mockReturnValue({}),
    };
    const modelService = {
      resolveModelId: jest
        .fn()
        .mockImplementation((m: string) => m || 'claude-sonnet-4'),
      hasCachedModels: jest.fn().mockReturnValue(false),
      getSupportedModels: jest.fn(),
    };
    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    return new ctor(
      logger,
      permissionHandler,
      subagentHookHandler,
      compactionConfigProvider,
      compactionHookHandler,
      worktreeHookHandler,
      fakeProviderEnvResolver(authEnv),
      modelService,
      injector,
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      symbolInjector,
      undefined,
      undefined,
      undefined,
      'electron',
      {
        issue: jest.fn().mockReturnValue('test-token'),
        revokeSubject: jest.fn(),
      },
      undefined,
      styleActivation ?? undefined,
    );
  }

  const fullPromptInput = (): QueryOptionsInput => ({
    userMessageStream: (async function* () {
      /* empty */
    })(),
    abortController: new AbortController(),
    sessionConfig: {
      tabId: 'tab-fixture',
      model: 'claude-sonnet-4',
      projectPath: tmpdir(),
      preset: 'enhanced',
    },
    enhancedPromptsContent: 'GUIDANCE',
  });
  const emptyInjector = (): InjectorStub => ({
    buildSessionStartBlock: jest.fn().mockResolvedValue(''),
    buildCorpusBlock: jest.fn().mockResolvedValue(''),
    buildBlock: jest.fn().mockResolvedValue(''),
  });

  it('keeps the style flag when full-prompt activation is not installed', async () => {
    const input = fullPromptInput();
    const { options } = await makeBuilderForPrepend(
      emptyInjector(),
      {},
      null,
    ).build({
      ...input,
      sessionConfig: { ...input.sessionConfig, outputStyleName: 'Example' },
    });
    expect(Array.isArray(options.systemPrompt)).toBe(true);
    expect(options.settings).toContain('"outputStyle":"Example"');
  });

  it('rejects dual activation on the full-prompt route', async () => {
    const input = fullPromptInput();
    await expect(
      makeBuilderForPrepend(emptyInjector()).build({
        ...input,
        sessionConfig: {
          ...input.sessionConfig,
          outputStyleName: 'Example',
          outputStyleBody: 'STYLE',
        },
      }),
    ).rejects.toThrow('Output style activation is ambiguous');
  });

  it('retains a pre-resolved global style on the localhost preset route', async () => {
    const input = fullPromptInput();
    const builder = makeBuilderForPrepend(emptyInjector(), {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:3456',
    });
    const { options } = await builder.build({
      ...input,
      sessionConfig: {
        ...input.sessionConfig,
        outputStyleBody: 'GLOBAL STYLE',
      },
    });
    expect(options.systemPrompt).toMatchObject({
      type: 'preset',
      preset: 'claude_code',
      append: expect.stringContaining('GLOBAL STYLE'),
    });
    expect(options.settings).not.toContain('outputStyle');
  });

  it('includes a pre-resolved workspace style exactly once', async () => {
    const input = fullPromptInput();
    const { options } = await makeBuilderForPrepend(emptyInjector()).build({
      ...input,
      sessionConfig: {
        ...input.sessionConfig,
        outputStyleBody: 'WORKSPACE STYLE',
      },
    });
    expect(options.systemPrompt).toContain('WORKSPACE STYLE');
    expect(options.settings).not.toContain('outputStyle');
  });

  // TASK_2026_2378 D1: the turn cap is its own setting; maxTokens never feeds it.
  it.each([
    [{}, DEFAULT_SESSION_MAX_TURNS],
    [{ maxTokens: 200_000 }, DEFAULT_SESSION_MAX_TURNS],
    [{ maxTurns: 42, maxTokens: 200_000 }, 42],
  ])(
    'caps turns from maxTurns, not maxTokens (%#)',
    async (extra, expected) => {
      const input = fullPromptInput();
      const { options } = await makeBuilderForPrepend(emptyInjector()).build({
        ...input,
        sessionConfig: { ...input.sessionConfig, ...extra },
      });
      expect(options.maxTurns).toBe(expected);
    },
  );

  it.each([
    { phase: phaseFixture() },
    { skills: [{ name: 'checks', text: 'Verify output' }] },
  ])(
    'preserves the preset route when phase delivery is requested (%#)',
    async (delivery) => {
      const { options } = await makeBuilderForPrepend(emptyInjector()).build({
        ...fullPromptInput(),
        ...delivery,
      });
      expect(options.systemPrompt).toMatchObject({
        type: 'preset',
        preset: 'claude_code',
      });
    },
  );

  it('keeps the static prefix and uses only the date as Ptah environment context', async () => {
    const injector: InjectorStub = {
      buildSessionStartBlock: jest.fn().mockResolvedValue('SNAPSHOT'),
      buildCorpusBlock: jest.fn().mockResolvedValue('CORPUS'),
      buildBlock: jest.fn().mockResolvedValue('RECALL'),
    };
    const { options } = await makeBuilderForPrepend(injector).build({
      userMessageStream: (async function* () {
        /* empty */
      })(),
      abortController: new AbortController(),
      sessionConfig: {
        model: 'claude-sonnet-4',
        projectPath: tmpdir(),
        tabId: 'tab-fixture',
        corpusName: 'corpus-A',
        ptahUiFence: true,
        preset: 'enhanced',
        systemPrompt: 'USER',
        outputStyleName: 'Example',
      },
      initialUserQuery: 'query',
      enhancedPromptsContent: 'GUIDANCE',
    });
    expect(options.systemPrompt).toEqual([
      buildPtahFullPrompt(),
      PTAH_UI_HINT,
      'USER',
      'STYLE',
      'GUIDANCE',
      SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
      expect.stringMatching(/^Today's date: \d{4}-\d{2}-\d{2}$/),
      'SNAPSHOT',
      'CORPUS',
    ]);
    expect(options.settings).not.toContain('outputStyle');
  });

  it.each<{
    preset?: AISessionConfig['preset'];
    content?: string;
    authEnv?: AuthEnv;
  }>([
    {},
    { preset: 'enhanced', content: '  ' },
    { content: 'GUIDANCE' },
    {
      preset: 'enhanced',
      content: 'GUIDANCE',
      authEnv: { ANTHROPIC_BASE_URL: 'https://proxy.example.test' },
    },
  ])(
    'keeps the preset append byte-for-byte for fallback case %#',
    async ({ preset, content, authEnv }) => {
      const injector: InjectorStub = {
        buildSessionStartBlock: jest.fn().mockResolvedValue('SNAPSHOT'),
        buildCorpusBlock: jest.fn().mockResolvedValue('CORPUS'),
        buildBlock: jest.fn().mockResolvedValue('RECALL'),
      };
      const input: QueryOptionsInput = {
        userMessageStream: (async function* () {
          /* empty */
        })(),
        abortController: new AbortController(),
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: tmpdir(),
          tabId: 'tab-fixture',
          corpusName: 'corpus-A',
          ptahUiFence: true,
          preset,
          systemPrompt: 'USER',
          outputStyleBody: 'STYLE',
        },
        initialUserQuery: 'query',
        enhancedPromptsContent: content,
      };
      const { options } = await makeBuilderForPrepend(injector, authEnv).build(
        input,
      );
      expect(options.systemPrompt).toEqual({
        type: 'preset',
        preset: 'claude_code',
        append: [
          PTAH_CORE_SYSTEM_PROMPT,
          PTAH_UI_HINT,
          'USER',
          'STYLE',
          ...(content?.trim() ? [content] : []),
          'SNAPSHOT',
          'CORPUS',
        ].join('\n\n'),
      });
    },
  );

  async function buildSystemPromptWith(
    injector: InjectorStub,
    initialQuery: string,
    extra: { corpusName?: string } = {},
  ) {
    const builder = makeBuilderForPrepend(injector);
    const sessionConfig: AISessionConfig = {
      model: 'claude-sonnet-4',
      projectPath: 'D:/tmp/ws',
      tabId: 'tab-fixture',
      ...(extra.corpusName ? { corpusName: extra.corpusName } : {}),
    } as AISessionConfig;
    const userMessageStream = (async function* () {
      // Intentionally empty.
    })();
    const cfg = await builder.build({
      userMessageStream,
      abortController: new AbortController(),
      sessionConfig,
      initialUserQuery: initialQuery,
    });
    return cfg.options.systemPrompt;
  }

  it.each(['full', 'preset'] as const)(
    'keeps the %s system prompt identical across queries and enriches only the first user message',
    async (mode) => {
      const injector = emptyInjector();
      injector.buildBlock.mockImplementation(
        async (query) => `RECALL for ${query}`,
      );
      const builder = makeBuilderForPrepend(injector);

      async function buildFor(query: string) {
        const input = fullPromptInput();
        const initial = {
          type: 'user' as const,
          session_id: '',
          parent_tool_use_id: null,
          message: {
            role: 'user' as const,
            content: [
              { type: 'text' as const, text: query },
              {
                type: 'image' as const,
                source: {
                  type: 'base64' as const,
                  media_type: 'image/png' as const,
                  data: 'aW1hZ2U=',
                },
              },
            ],
          },
        };
        const followUp = {
          ...initial,
          message: { role: 'user' as const, content: 'Follow up' },
        };
        const synthetic = {
          ...followUp,
          isSynthetic: true,
          shouldQuery: false,
        };
        const subagent = { ...followUp, parent_tool_use_id: 'tool-use-id' };
        const { options, prompt } = await builder.build({
          ...input,
          enhancedPromptsContent:
            mode === 'full' ? input.enhancedPromptsContent : undefined,
          initialUserQuery: query,
          userMessageStream: (async function* () {
            yield synthetic;
            yield subagent;
            yield initial;
            yield followUp;
          })(),
        });
        const turns = [];
        for await (const turn of prompt) turns.push(turn);
        expect(turns).toEqual([
          synthetic,
          subagent,
          {
            ...initial,
            message: {
              ...initial.message,
              content: [
                {
                  type: 'text',
                  text: `<system-reminder>\nRECALL for ${query}\n\nSYMBOLS for ${query}\n</system-reminder>`,
                },
                ...initial.message.content,
              ],
            },
          },
          followUp,
        ]);
        return options.systemPrompt;
      }

      const first = await buildFor('first question');
      const second = await buildFor('second question');
      expect(Array.isArray(first)).toBe(mode === 'full');
      expect(JSON.stringify(first)).toBe(JSON.stringify(second));
      expect(JSON.stringify(first)).not.toMatch(/RECALL for|SYMBOLS for/);
    },
  );

  it.each(['/compact', '  /compact'])(
    'passes %j through without searching for context',
    async (content) => {
      const injector = emptyInjector();
      const symbols = {
        buildBlock: jest.fn(async (query: string) => `SYMBOLS for ${query}`),
      };
      const command = {
        type: 'user' as const,
        session_id: '',
        parent_tool_use_id: null,
        message: { role: 'user' as const, content },
      };
      const userMessageStream = (async function* () {
        yield command;
      })();
      const { prompt } = await makeBuilderForPrepend(
        injector,
        {},
        undefined,
        symbols,
      ).build({
        ...fullPromptInput(),
        initialUserQuery: command.message.content,
        userMessageStream,
      });
      const turns = [];
      for await (const turn of prompt) turns.push(turn);
      expect(injector.buildBlock).not.toHaveBeenCalled();
      expect(symbols.buildBlock).not.toHaveBeenCalled();
      expect(prompt).toBe(userMessageStream);
      expect(turns).toEqual([command]);
    },
  );

  it('leaves the corpus slot empty when sessionConfig.corpusName is not set', async () => {
    const injector: InjectorStub = {
      buildSessionStartBlock: jest
        .fn()
        .mockResolvedValue('SESSION_START_TOKEN'),
      buildCorpusBlock: jest.fn().mockResolvedValue('CORPUS_PRIME_TOKEN'),
      buildBlock: jest.fn().mockResolvedValue('MEMORY_RECALL_TOKEN'),
    };
    const sp = await buildSystemPromptWith(
      injector,
      'a long enough query string',
    );
    const append = (sp as { append?: string }).append ?? '';
    expect(append).not.toContain('CORPUS_PRIME_TOKEN');
    expect(injector.buildCorpusBlock).not.toHaveBeenCalled();
  });

  it('omits sessionStart block entirely when injector returns empty', async () => {
    const injector: InjectorStub = {
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue(''),
      buildBlock: jest.fn().mockResolvedValue('MEMORY_RECALL_TOKEN'),
    };
    const sp = await buildSystemPromptWith(
      injector,
      'a long enough query string',
    );
    const append = (sp as { append?: string }).append ?? '';
    expect(append).toBe(PTAH_CORE_SYSTEM_PROMPT);
  });

  it('passes cwd as workspaceRoot to buildSessionStartBlock', async () => {
    const injector: InjectorStub = {
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue(''),
      buildBlock: jest.fn().mockResolvedValue(''),
    };
    await buildSystemPromptWith(injector, 'a long enough query string');
    expect(injector.buildSessionStartBlock).toHaveBeenCalledWith('D:/tmp/ws');
  });

  it('forwards corpusName to buildCorpusBlock when set on sessionConfig', async () => {
    const injector: InjectorStub = {
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue('CORPUS_PRIME_TOKEN'),
      buildBlock: jest.fn().mockResolvedValue(''),
    };
    await buildSystemPromptWith(injector, 'a long enough query string', {
      corpusName: 'corpus-XYZ',
    });
    expect(injector.buildCorpusBlock).toHaveBeenCalledWith('corpus-XYZ');
  });
});

// ---------------------------------------------------------------------------
// SdkQueryOptionsBuilder.validateModelAvailability (Fix: NODE-NESTJS-3B/2W)
//
// Pre-flight model existence check executed inside build() for third-party
// providers (non-Anthropic base URL) when models are already cached.
//
// The helper is private, so we drive it through the public build() API,
// injecting tailored modelService stubs into the builder constructor.
// ---------------------------------------------------------------------------

describe('SdkQueryOptionsBuilder.validateModelAvailability (pre-flight, via build)', () => {
  /** Build a full SdkQueryOptionsBuilder whose modelService is controlled by the caller. */
  function makeBuilderWithModelService(modelService: {
    resolveModelId: jest.Mock;
    hasCachedModels?: jest.Mock;
    getSupportedModels?: jest.Mock;
  }): SdkQueryOptionsBuilder {
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as const;

    const permissionHandler = {
      createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
    };
    const subagentHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };
    const compactionConfigProvider = {
      getConfig: jest
        .fn()
        .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
    };
    const compactionHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };
    const worktreeHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };

    const memoryPromptInjector = {
      buildBlock: jest.fn().mockResolvedValue(''),
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue(''),
    };
    const postToolUseHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };
    const userPromptSubmitHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };

    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    return new ctor(
      logger,
      permissionHandler,
      subagentHookHandler,
      compactionConfigProvider,
      compactionHookHandler,
      worktreeHookHandler,
      // Third-party provider: non-Anthropic base URL triggers model validation.
      fakeProviderEnvResolver({
        ANTHROPIC_BASE_URL: 'https://api.kimi.ai/coding/',
      } as AuthEnv),
      modelService,
      memoryPromptInjector,
      postToolUseHookHandler,
      userPromptSubmitHookHandler,
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      undefined,
      undefined,
      undefined,
      undefined,
      {
        issue: jest.fn().mockReturnValue('test-token'),
        revokeSubject: jest.fn(),
      },
    );
  }

  async function buildWithModel(
    builder: SdkQueryOptionsBuilder,
    model: string,
  ): Promise<void> {
    const sessionConfig = {
      model,
      projectPath: 'D:/tmp/ws',
      tabId: 'tab-fixture',
    } as AISessionConfig;
    const userMessageStream = (async function* () {
      // Intentionally empty.
    })();
    await builder.build({
      userMessageStream,
      abortController: new AbortController(),
      sessionConfig,
    });
  }

  it('skips validation and succeeds when no models are cached yet (hasCachedModels = false)', async () => {
    const modelService = {
      resolveModelId: jest
        .fn()
        .mockImplementation((m: string) => m || 'kimi-k2.6'),
      hasCachedModels: jest.fn().mockReturnValue(false),
      getSupportedModels: jest.fn(),
    };
    const builder = makeBuilderWithModelService(modelService);

    // Should NOT throw — cache miss is always a skip, not a failure.
    await expect(buildWithModel(builder, 'kimi-k2.6')).resolves.not.toThrow();
    expect(modelService.getSupportedModels).not.toHaveBeenCalled();
  });

  it('passes through when the model IS in the cached list', async () => {
    const modelService = {
      resolveModelId: jest
        .fn()
        .mockImplementation((m: string) => m || 'kimi-k2.6'),
      hasCachedModels: jest.fn().mockReturnValue(true),
      getSupportedModels: jest
        .fn()
        .mockResolvedValue([
          { value: 'kimi-k2.6' },
          { value: 'kimi-for-coding' },
        ]),
    };
    const builder = makeBuilderWithModelService(modelService);

    await expect(buildWithModel(builder, 'kimi-k2.6')).resolves.not.toThrow();
  });

  it('throws ModelNotAvailableError when the model is NOT in the cached list', async () => {
    const modelService = {
      resolveModelId: jest
        .fn()
        .mockImplementation((m: string) => m || 'devstral'),
      hasCachedModels: jest.fn().mockReturnValue(true),
      getSupportedModels: jest
        .fn()
        .mockResolvedValue([{ value: 'kimi-for-coding' }, { value: 'k3' }]),
    };
    const builder = makeBuilderWithModelService(modelService);

    await expect(buildWithModel(builder, 'devstral')).rejects.toBeInstanceOf(
      ModelNotAvailableError,
    );
  });

  it('asks for the catalog of the SESSION env and does not reject when none applies', async () => {
    // Global catalog belongs to another provider: hasCachedModels(sessionEnv)
    // answers false, so a model absent from that catalog must not block start.
    const modelService = {
      resolveModelId: jest
        .fn()
        .mockImplementation((m: string) => m || 'glm-4.6'),
      hasCachedModels: jest.fn().mockReturnValue(false),
      getSupportedModels: jest
        .fn()
        .mockResolvedValue([{ value: 'claude-sonnet-4-5' }]),
    };
    const builder = makeBuilderWithModelService(modelService);

    await expect(buildWithModel(builder, 'glm-4.6')).resolves.not.toThrow();
    expect(modelService.hasCachedModels).toHaveBeenCalledWith(
      expect.objectContaining({
        ANTHROPIC_BASE_URL: 'https://api.kimi.ai/coding/',
      }),
    );
    expect(modelService.getSupportedModels).not.toHaveBeenCalled();
  });

  it('falls through gracefully when getSupportedModels() throws (never blocks the query)', async () => {
    const modelService = {
      resolveModelId: jest
        .fn()
        .mockImplementation((m: string) => m || 'kimi-k2.6'),
      hasCachedModels: jest.fn().mockReturnValue(true),
      getSupportedModels: jest
        .fn()
        .mockRejectedValue(new Error('network error')),
    };
    const builder = makeBuilderWithModelService(modelService);

    // An error in getSupportedModels must NOT block the build — the SDK will
    // surface any real model error when the subprocess starts.
    await expect(buildWithModel(builder, 'kimi-k2.6')).resolves.not.toThrow();
  });

  it('skips validation for direct Anthropic base URL (authoritative — never validate)', async () => {
    // Rebuild builder with direct Anthropic URL.
    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as const;
    const permissionHandler = {
      createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
    };
    const subagentHookHandler = {
      createHooks: jest.fn().mockReturnValue({}),
    };
    const compactionConfigProvider = {
      getConfig: jest
        .fn()
        .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
    };
    const compactionHookHandler = {
      createHooks: jest.fn().mockReturnValue({}),
    };
    const worktreeHookHandler = { createHooks: jest.fn().mockReturnValue({}) };
    const modelService = {
      resolveModelId: jest
        .fn()
        .mockImplementation((m: string) => m || 'claude-3-opus-20240229'),
      hasCachedModels: jest.fn().mockReturnValue(true),
      getSupportedModels: jest
        .fn()
        .mockResolvedValue([{ value: 'claude-3-5-sonnet-20241022' }]),
    };
    const memoryPromptInjector = {
      buildBlock: jest.fn().mockResolvedValue(''),
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue(''),
    };
    const postToolUseHookHandler = {
      createHooks: jest.fn().mockReturnValue({}),
    };
    const userPromptSubmitHookHandler = {
      createHooks: jest.fn().mockReturnValue({}),
    };
    const builder = new ctor(
      logger,
      permissionHandler,
      subagentHookHandler,
      compactionConfigProvider,
      compactionHookHandler,
      worktreeHookHandler,
      fakeProviderEnvResolver({
        ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      } as AuthEnv),
      modelService,
      memoryPromptInjector,
      postToolUseHookHandler,
      userPromptSubmitHookHandler,
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      undefined,
      undefined,
      undefined,
      undefined,
      {
        issue: jest.fn().mockReturnValue('test-token'),
        revokeSubject: jest.fn(),
      },
    );

    const sessionConfig = {
      model: 'claude-3-opus-20240229',
      projectPath: 'D:/tmp/ws',
      tabId: 'tab-fixture',
    } as AISessionConfig;
    const userMessageStream = (async function* (): AsyncGenerator<
      never,
      void,
      unknown
    > {
      // empty stream — build-only test, no user messages required
      if (false as boolean) yield undefined as never;
    })();
    // claude-3-opus-20240229 is NOT in the cached list, but Anthropic is
    // direct — validation must be skipped entirely.
    await expect(
      builder.build({
        userMessageStream,
        abortController: new AbortController(),
        sessionConfig,
      }),
    ).resolves.not.toThrow();

    // hasCachedModels / getSupportedModels must NOT be consulted.
    expect(modelService.hasCachedModels).not.toHaveBeenCalled();
    expect(modelService.getSupportedModels).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// SdkQueryOptionsBuilder.build — permission routing safeParse fallback
//
// NODE-NESTJS-3Y hardening: previously `build()` called `SessionId.from(...)`
// / `TabId.from(...)` on the routing args, which THROW on a non-UUID input
// and crashed the adapter (see Sentry issue from v0.2.32). The chat RPC
// schema now blocks malformed ids at the boundary, but defense-in-depth in
// this layer keeps any other caller (CLI, MCP proxy, IPC) from crashing.
// We safeParse instead and emit a warn-level log on the malformed id.
// ---------------------------------------------------------------------------

describe('SdkQueryOptionsBuilder.build — permission routing safeParse fallback', () => {
  function makeBuilderWithPermissionSpy(): {
    builder: SdkQueryOptionsBuilder;
    logger: {
      info: jest.Mock;
      warn: jest.Mock;
      error: jest.Mock;
      debug: jest.Mock;
    };
    permissionHandler: { createCallback: jest.Mock };
  } {
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    };
    const permissionHandler = {
      createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
    };
    const subagentHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };
    const compactionConfigProvider = {
      getConfig: jest
        .fn()
        .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
    };
    const compactionHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };
    const worktreeHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };
    const authEnv: AuthEnv = {} as AuthEnv;
    const modelService = {
      resolveModelId: jest
        .fn()
        .mockImplementation((m: string) => m || 'claude-sonnet-4'),
    };
    const memoryPromptInjector = {
      buildBlock: jest.fn().mockResolvedValue(''),
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue(''),
    };
    const postToolUseHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };
    const userPromptSubmitHookHandler = {
      createHooks: jest
        .fn()
        .mockReturnValue(
          {} as Partial<Record<HookEvent, HookCallbackMatcher[]>>,
        ),
    };
    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    const builder = new ctor(
      logger,
      permissionHandler,
      subagentHookHandler,
      compactionConfigProvider,
      compactionHookHandler,
      worktreeHookHandler,
      fakeProviderEnvResolver(authEnv),
      modelService,
      memoryPromptInjector,
      postToolUseHookHandler,
      userPromptSubmitHookHandler,
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      undefined,
      undefined,
      undefined,
      undefined,
      {
        issue: jest.fn().mockReturnValue('test-token'),
        revokeSubject: jest.fn(),
      },
    );
    return { builder, logger, permissionHandler };
  }

  async function runBuild(
    builder: SdkQueryOptionsBuilder,
    sessionConfig: AISessionConfig,
  ): Promise<void> {
    const userMessageStream = (async function* () {
      // Intentionally empty.
    })();
    await builder.build({
      userMessageStream,
      abortController: new AbortController(),
      sessionConfig,
    });
  }

  const VALID_SESSION_UUID = '66666666-7777-4888-8999-aaaaaaaaaaaa';
  const VALID_TAB_UUID = '11111111-2222-4333-8444-555555555555';
  const LEGACY_TAB_ID = 'tab_1778939573732_w43e75q';

  it('passes the parsed branded ids to createCallback when both are valid UUIDs', async () => {
    const { builder, permissionHandler } = makeBuilderWithPermissionSpy();
    const sessionConfig = {
      model: 'claude-sonnet-4',
      projectPath: 'D:/tmp/ws',
      tabId: VALID_TAB_UUID,
      sessionId: VALID_SESSION_UUID,
    } as AISessionConfig;

    await runBuild(builder, sessionConfig);

    // First arg is the routingId (tabId here for a new session); third arg
    // is the explicit TabId stamp. Both must be the original strings.
    expect(permissionHandler.createCallback).toHaveBeenCalledWith(
      VALID_TAB_UUID,
      undefined,
      VALID_TAB_UUID,
      undefined,
      VALID_TAB_UUID,
      undefined,
    );
  });

  it('falls back to undefined when sessionConfig.tabId is not a UUID (no SessionId.from throw)', async () => {
    const { builder, logger, permissionHandler } =
      makeBuilderWithPermissionSpy();
    const sessionConfig = {
      model: 'claude-sonnet-4',
      projectPath: 'D:/tmp/ws',
      tabId: LEGACY_TAB_ID, // the original NODE-NESTJS-3Y payload
    } as AISessionConfig;

    // Before the hardening this build() call threw a TypeError. After the
    // fix it must resolve cleanly.
    await expect(runBuild(builder, sessionConfig)).resolves.not.toThrow();

    // Both routing args degrade to undefined when the id is malformed; the raw
    // id still travels as the routing hint for out-of-band prompt observers.
    expect(permissionHandler.createCallback).toHaveBeenCalledWith(
      undefined,
      undefined,
      undefined,
      undefined,
      LEGACY_TAB_ID,
      undefined,
    );

    // The malformed id is logged at warn-level for observability.
    const warnMessages = logger.warn.mock.calls.map(([msg]) => msg as string);
    const warnedAboutRouting = warnMessages.some((m) =>
      m.includes('Permission routing id is not a UUID'),
    );
    const warnedAboutTabId = warnMessages.some((m) =>
      m.includes('Permission tabId is not a UUID'),
    );
    expect(warnedAboutRouting).toBe(true);
    expect(warnedAboutTabId).toBe(true);
  });

  it('passes the session-id resolver through to createCallback', async () => {
    const { builder, permissionHandler } = makeBuilderWithPermissionSpy();
    const sessionIdResolver = () => VALID_SESSION_UUID;

    await builder.build({
      userMessageStream: (async function* () {
        // Intentionally empty.
      })(),
      abortController: new AbortController(),
      sessionConfig: {
        model: 'claude-sonnet-4',
        projectPath: 'D:/tmp/ws',
        tabId: VALID_TAB_UUID,
      } as AISessionConfig,
      sessionIdResolver,
    });

    expect(permissionHandler.createCallback).toHaveBeenCalledWith(
      VALID_TAB_UUID,
      undefined,
      VALID_TAB_UUID,
      undefined,
      VALID_TAB_UUID,
      sessionIdResolver,
    );
  });

  // A turn parked on `canUseTool` emits zero SDK messages, so the no-activity
  // watchdog read a user reading an AskUserQuestion card as a wedged provider
  // and aborted the session at 180s — inside the 5-minute window the prompt
  // itself advertises. Wrapping the gate in hold/release is what stops the
  // user's own deliberation being charged to the provider (TASK_2026_317).
  describe('activityHold wrapping of canUseTool', () => {
    function makeHoldSpy(): {
      hold: jest.Mock;
      release: jest.Mock;
      order: string[];
    } {
      const order: string[] = [];
      return {
        hold: jest.fn(() => void order.push('hold')),
        release: jest.fn(() => void order.push('release')),
        order,
      };
    }

    async function buildWithHold(
      activityHold: { hold: jest.Mock; release: jest.Mock },
      gate: jest.Mock,
    ) {
      const { builder, permissionHandler } = makeBuilderWithPermissionSpy();
      permissionHandler.createCallback.mockReturnValue(gate);
      return builder.build({
        userMessageStream: (async function* () {
          // Intentionally empty.
        })(),
        abortController: new AbortController(),
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: 'D:/tmp/ws',
          tabId: VALID_TAB_UUID,
        } as AISessionConfig,
        activityHold,
      });
    }

    it('holds for the whole tool call and releases once it settles', async () => {
      const activityHold = makeHoldSpy();
      let unblock: (() => void) | undefined;
      const gate = jest.fn(
        async () =>
          new Promise((resolve) => {
            unblock = () => resolve({ behavior: 'allow' });
          }),
      );

      const config = await buildWithHold(activityHold, gate);
      const inFlight = (
        config.options.canUseTool as unknown as (
          ...a: unknown[]
        ) => Promise<unknown>
      )('AskUserQuestion', {}, { toolUseID: 't1' });

      await Promise.resolve();
      expect(activityHold.hold).toHaveBeenCalledTimes(1);
      expect(activityHold.release).not.toHaveBeenCalled();

      unblock?.();
      await inFlight;
      expect(activityHold.release).toHaveBeenCalledTimes(1);
      expect(activityHold.order).toEqual(['hold', 'release']);
    });

    it('releases even when the gate rejects, so a throwing prompt cannot wedge the watchdog off', async () => {
      const activityHold = makeHoldSpy();
      const gate = jest.fn(async () => {
        throw new Error('gate exploded');
      });

      const config = await buildWithHold(activityHold, gate);
      await expect(
        (
          config.options.canUseTool as unknown as (
            ...a: unknown[]
          ) => Promise<unknown>
        )('Bash', {}, { toolUseID: 't2' }),
      ).rejects.toThrow('gate exploded');

      expect(activityHold.hold).toHaveBeenCalledTimes(1);
      expect(activityHold.release).toHaveBeenCalledTimes(1);
    });

    it('calls the callback with no hold when no hold is supplied', async () => {
      const gate = jest.fn(async () => ({ behavior: 'allow' }));
      const { builder, permissionHandler } = makeBuilderWithPermissionSpy();
      permissionHandler.createCallback.mockReturnValue(gate);

      const config = await builder.build({
        userMessageStream: (async function* () {
          // Intentionally empty.
        })(),
        abortController: new AbortController(),
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: 'D:/tmp/ws',
          tabId: VALID_TAB_UUID,
        } as AISessionConfig,
      });

      const context = {
        signal: new AbortController().signal,
        toolUseID: 'tu-1',
        requestId: 'req-1',
      };
      await expect(
        config.options.canUseTool?.('Bash', { command: 'ls' }, context),
      ).resolves.toEqual({ behavior: 'allow' });
      expect(gate).toHaveBeenCalledWith('Bash', { command: 'ls' }, context);
    });

    it('asks for a cron write in PreToolUse, ahead of SDK allow rules', async () => {
      const gate = jest.fn(async () => ({
        behavior: 'deny',
        message: 'User said no.',
      }));
      const { builder, permissionHandler } = makeBuilderWithPermissionSpy();
      permissionHandler.createCallback.mockReturnValue(gate);

      const config = await builder.build({
        userMessageStream: (async function* () {
          // Intentionally empty.
        })(),
        abortController: new AbortController(),
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: 'D:/tmp/ws',
          tabId: VALID_TAB_UUID,
        } as AISessionConfig,
      });

      const matcher = config.options.hooks?.PreToolUse?.find(
        (entry) => entry.matcher === 'mcp__ptah__ptah_cron_.*',
      );
      const output = await matcher?.hooks[0](
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'mcp__ptah__ptah_cron_create',
          tool_input: { name: 'Nightly' },
          tool_use_id: 'tu-9',
        } as never,
        'tu-9',
        { signal: new AbortController().signal },
      );
      expect(gate).toHaveBeenCalledTimes(1);
      expect(output).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: 'User said no.',
        },
      });
    });
  });
});

// ---------------------------------------------------------------------------
// build() — workflows.disabled kill switch → CLAUDE_CODE_DISABLE_WORKFLOWS env
//
// The persisted `workflows.disabled` ptah config is resolved at the session
// origination point (chat-session.service) and threaded onto AISessionConfig as
// `workflowsDisabled`. build() injects `CLAUDE_CODE_DISABLE_WORKFLOWS=1` into the
// query env ONLY when that flag is true; absent/false leaves the env untouched so
// the SDK's built-in workflows (ultracode/workflow keyword) stay ON.
// ---------------------------------------------------------------------------

describe('SdkQueryOptionsBuilder.build — workflows.disabled env injection', () => {
  function makeBuilder(): SdkQueryOptionsBuilder {
    const noopHooks = { createHooks: jest.fn().mockReturnValue({}) };
    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    return new ctor(
      { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
      {
        createCallback: jest
          .fn()
          .mockReturnValue(() => ({ behavior: 'allow' })),
      },
      noopHooks,
      {
        getConfig: jest
          .fn()
          .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
      },
      noopHooks,
      noopHooks,
      fakeProviderEnvResolver({} as AuthEnv), // empty → Anthropic-direct, no model validation
      { resolveModelId: jest.fn().mockImplementation((m: string) => m) },
      {
        buildBlock: jest.fn().mockResolvedValue(''),
        buildSessionStartBlock: jest.fn().mockResolvedValue(''),
        buildCorpusBlock: jest.fn().mockResolvedValue(''),
      },
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        issue: jest.fn().mockReturnValue('test-token'),
        revokeSubject: jest.fn(),
      },
    );
  }

  async function buildEnv(
    workflowsDisabled?: boolean,
  ): Promise<Record<string, string | undefined>> {
    const userMessageStream = (async function* () {
      // Intentionally empty.
    })();
    const sessionConfig = {
      model: 'claude-sonnet-4',
      projectPath: 'D:/tmp/ws',
      tabId: 'tab-fixture',
      ...(workflowsDisabled === undefined ? {} : { workflowsDisabled }),
    } as AISessionConfig;
    const cfg = await makeBuilder().build({
      userMessageStream,
      abortController: new AbortController(),
      sessionConfig,
    });
    return cfg.options.env as Record<string, string | undefined>;
  }

  // The builder spreads `...process.env`; isolate from any ambient
  // CLAUDE_CODE_DISABLE_WORKFLOWS so the injection is the only source.
  const savedFlag = process.env['CLAUDE_CODE_DISABLE_WORKFLOWS'];
  beforeEach(() => {
    delete process.env['CLAUDE_CODE_DISABLE_WORKFLOWS'];
  });
  afterEach(() => {
    if (savedFlag === undefined) {
      delete process.env['CLAUDE_CODE_DISABLE_WORKFLOWS'];
    } else {
      process.env['CLAUDE_CODE_DISABLE_WORKFLOWS'] = savedFlag;
    }
  });

  it('injects CLAUDE_CODE_DISABLE_WORKFLOWS=1 when workflowsDisabled is true', async () => {
    const env = await buildEnv(true);
    expect(env['CLAUDE_CODE_DISABLE_WORKFLOWS']).toBe('1');
  });

  it('leaves the env untouched when workflowsDisabled is false', async () => {
    const env = await buildEnv(false);
    expect(env['CLAUDE_CODE_DISABLE_WORKFLOWS']).toBeUndefined();
  });

  it('leaves the env untouched when workflowsDisabled is absent (default ON)', async () => {
    const env = await buildEnv(undefined);
    expect(env['CLAUDE_CODE_DISABLE_WORKFLOWS']).toBeUndefined();
  });
});

describe('SdkQueryOptionsBuilder.createHooks — PostToolUse + UserPromptSubmit merger', () => {
  interface BuilderWithCreateHooks {
    createHooks(
      cwd: string,
      sessionId?: string,
    ): Partial<Record<HookEvent, HookCallbackMatcher[]>>;
  }

  function makeBuilderWithSpies(): {
    builder: BuilderWithCreateHooks;
    postToolUseHookHandler: { createHooks: jest.Mock };
    userPromptSubmitHookHandler: { createHooks: jest.Mock };
    subagentHookHandler: { createHooks: jest.Mock };
    compactionHookHandler: { createHooks: jest.Mock };
    worktreeHookHandler: { createHooks: jest.Mock };
  } {
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    };
    const permissionHandler = {
      createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
    };
    const subagentMatcher: HookCallbackMatcher = {
      hooks: [jest.fn().mockResolvedValue({ continue: true })],
    };
    const compactionMatcher: HookCallbackMatcher = {
      hooks: [jest.fn().mockResolvedValue({ continue: true })],
    };
    const worktreeMatcher: HookCallbackMatcher = {
      hooks: [jest.fn().mockResolvedValue({ continue: true })],
    };
    const postToolUseMatcher: HookCallbackMatcher = {
      hooks: [jest.fn().mockResolvedValue({ continue: true })],
    };
    const userPromptSubmitMatcher: HookCallbackMatcher = {
      hooks: [jest.fn().mockResolvedValue({ continue: true })],
    };
    const subagentHookHandler = {
      createHooks: jest.fn().mockReturnValue({
        SubagentStop: [subagentMatcher],
      } as Partial<Record<HookEvent, HookCallbackMatcher[]>>),
    };
    const compactionConfigProvider = {
      getConfig: jest
        .fn()
        .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
    };
    const compactionHookHandler = {
      createHooks: jest.fn().mockReturnValue({
        PreCompact: [compactionMatcher],
      } as Partial<Record<HookEvent, HookCallbackMatcher[]>>),
    };
    const worktreeHookHandler = {
      createHooks: jest.fn().mockReturnValue({
        WorktreeCreate: [worktreeMatcher],
      } as Partial<Record<HookEvent, HookCallbackMatcher[]>>),
    };
    const authEnv: AuthEnv = {} as AuthEnv;
    const modelService = {
      resolveModelId: jest
        .fn()
        .mockImplementation((m: string) => m || 'claude-sonnet-4'),
    };
    const memoryPromptInjector = {
      buildBlock: jest.fn().mockResolvedValue(''),
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue(''),
    };
    const postToolUseHookHandler = {
      createHooks: jest.fn().mockReturnValue({
        PostToolUse: [postToolUseMatcher],
      } as Partial<Record<HookEvent, HookCallbackMatcher[]>>),
    };
    const userPromptSubmitHookHandler = {
      createHooks: jest.fn().mockReturnValue({
        UserPromptSubmit: [userPromptSubmitMatcher],
      } as Partial<Record<HookEvent, HookCallbackMatcher[]>>),
    };

    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    const builder = new ctor(
      logger,
      permissionHandler,
      subagentHookHandler,
      compactionConfigProvider,
      compactionHookHandler,
      worktreeHookHandler,
      fakeProviderEnvResolver(authEnv),
      modelService,
      memoryPromptInjector,
      postToolUseHookHandler,
      userPromptSubmitHookHandler,
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
      { createHooks: jest.fn().mockReturnValue({}) },
    );
    return {
      builder: builder as unknown as BuilderWithCreateHooks,
      postToolUseHookHandler,
      userPromptSubmitHookHandler,
      subagentHookHandler,
      compactionHookHandler,
      worktreeHookHandler,
    };
  }

  it('invokes PostToolUseHookHandler.createHooks with (sessionId, cwd)', () => {
    const { builder, postToolUseHookHandler } = makeBuilderWithSpies();
    builder.createHooks('D:/tmp/ws', 'sess-abc');
    expect(postToolUseHookHandler.createHooks).toHaveBeenCalledWith(
      'sess-abc',
      'D:/tmp/ws',
    );
  });

  it('invokes UserPromptSubmitHookHandler.createHooks with the UI hint disabled by default', () => {
    const { builder, userPromptSubmitHookHandler } = makeBuilderWithSpies();
    builder.createHooks('D:/tmp/ws', 'sess-abc');
    expect(userPromptSubmitHookHandler.createHooks).toHaveBeenCalledWith(
      'sess-abc',
      'D:/tmp/ws',
      false,
    );
  });

  it('merged hooks output includes PostToolUse and UserPromptSubmit alongside existing keys', () => {
    const { builder } = makeBuilderWithSpies();
    const merged = builder.createHooks('D:/tmp/ws', 'sess-abc');
    const keys = Object.keys(merged);
    expect(keys).toEqual(
      expect.arrayContaining([
        'SubagentStop',
        'PreCompact',
        'WorktreeCreate',
        'PostToolUse',
        'UserPromptSubmit',
      ]),
    );
    expect(merged.PostToolUse).toHaveLength(1);
    expect(merged.UserPromptSubmit).toHaveLength(1);
  });

  it('omits PreToolUse from the merged hook list', () => {
    const { builder } = makeBuilderWithSpies();
    const merged = builder.createHooks('D:/tmp/ws', 'sess-abc');

    expect(merged).not.toHaveProperty('PreToolUse');
  });

  it('passes an absent sessionId through untouched — it does not invent an empty string', () => {
    const { builder, postToolUseHookHandler, userPromptSubmitHookHandler } =
      makeBuilderWithSpies();
    builder.createHooks('D:/tmp/ws');
    // Every handler resolves its id through `resolveHookSessionId`, which
    // treats `undefined` and `''` identically, so the old `sessionId ?? ''`
    // coercion protected nothing and only disguised "not known" as a value.
    expect(postToolUseHookHandler.createHooks).toHaveBeenCalledWith(
      undefined,
      'D:/tmp/ws',
    );
    expect(userPromptSubmitHookHandler.createHooks).toHaveBeenCalledWith(
      undefined,
      'D:/tmp/ws',
      false,
    );
  });
});

/**
 * TASK_2026_295 — the `/session/{id}` segment is the ONLY thing that tells an
 * MCP tool call which session made it. `extractCallerSessionId`
 * (vscode-lm-tools `http-server.handler.ts:145`) parses it back off the URL
 * onto `request._callerSessionId`; `protocol-dispatcher.ts:654` forwards that
 * as `ptah_agent_spawn`'s `parentSessionId`; and when it is absent
 * `agent-namespace.builder.ts:138` falls back to `getActiveSessionId()` —
 * `getActiveSessionIds()[0]`, the most-recently-active session.
 *
 * So dropping the segment did not disable attribution, it MIS-attributed it:
 * with two sessions open, session B's spawn was recorded under session A's
 * parentSessionId, and A's `markAllInterrupted` could later mis-handle B's
 * agent. The consumer-side fallback is deliberate (stdio/CLI/internal callers
 * legitimately have no caller id), so the producer is the place to fix.
 */
describe('SdkQueryOptionsBuilder.buildMcpServers — caller session segment (TASK_2026_295)', () => {
  interface BuilderWithMcp {
    buildMcpServers(
      mcpServerRunning?: boolean,
      routingSessionId?: string,
      toolProfile?: McpToolProfile,
      cwd?: string,
      signal?: AbortSignal,
    ): Record<string, McpHttpServerConfig>;
  }

  it('issues no credential after teardown aborted the session', () => {
    const issue = jest.fn().mockReturnValue('late-token');
    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    const builder = Object.assign(new ctor({ info: jest.fn() }), {
      mcpCallerCredentials: { issue, revokeSubject: jest.fn() },
    }) as unknown as BuilderWithMcp;
    const controller = new AbortController();
    controller.abort();
    expect(() =>
      builder.buildMcpServers(
        true,
        'tab-abc',
        undefined,
        '/work',
        controller.signal,
      ),
    ).toThrow('Session ended before its Ptah MCP credential was issued.');
    expect(issue).not.toHaveBeenCalled();
  });

  function makeMcpBuilder(): BuilderWithMcp {
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    const builder = Object.assign(new ctor(logger), {
      mcpCallerCredentials: {
        issue: jest.fn().mockReturnValue('test-token'),
        revokeSubject: jest.fn(),
      },
    }) as unknown as BuilderWithMcp;
    return {
      buildMcpServers: (running, id, profile, cwd) =>
        builder.buildMcpServers(running, id, profile, cwd ?? '/work'),
    };
  }

  it('appends the apps profile after the routing id', () => {
    expect(
      makeMcpBuilder().buildMcpServers(true, 'tab-abc', 'apps')['ptah'].url,
    ).toMatch(/\/session\/tab-abc\/workspace\/%2Fwork\/profile\/apps$/);
  });

  it.each(['/projects/x y/', 'D:\\projects\\x y'])(
    'issues a credential bound to the workspace encoded in its URL: %s',
    (workspaceRoot) => {
      const issue = jest.fn().mockReturnValue('in-memory-token');
      const revokeSubject = jest.fn();
      const ctor = SdkQueryOptionsBuilder as unknown as new (
        ...args: unknown[]
      ) => SdkQueryOptionsBuilder;
      const builder = Object.assign(new ctor({ info: jest.fn() }), {
        mcpCallerCredentials: { issue, revokeSubject },
      }) as unknown as BuilderWithMcp &
        Pick<SdkQueryOptionsBuilder, 'revokeMcpSubject'>;
      const config = builder.buildMcpServers(
        true,
        'tab-abc',
        'apps',
        workspaceRoot,
      );
      expect(config['ptah']).toEqual(
        expect.objectContaining({
          headers: { Authorization: 'Bearer in-memory-token' },
        }),
      );
      expect(new URL(config['ptah'].url).pathname).toBe(
        `/session/tab-abc/workspace/${encodeURIComponent(workspaceRoot)}/profile/apps`,
      );
      // Longer than the 5 minutes that a browser approval card waits.
      expect(config['ptah'].timeout).toBeGreaterThan(300_000);
      expect(issue).toHaveBeenCalledWith(
        {
          kind: 'session',
          sessionId: 'tab-abc',
          workspaceRoot,
          toolProfile: 'apps',
          capability: 'privileged',
          cronWriteApproval: true,
          browserApproval: true,
        },
        expect.stringMatching(/^claude-interactive:tab-abc:/),
        INTERACTIVE_MCP_CREDENTIAL_MAX_AGE_MS,
      );
      const subject = issue.mock.calls[0][1] as string;
      builder.revokeMcpSubject('tab-abc');
      expect(revokeSubject).toHaveBeenCalledWith(subject);
    },
  );

  it('revokes a displaced session token and keeps the replacement token', () => {
    const issue = jest.fn().mockReturnValue('token');
    const revokeSubject = jest.fn();
    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    const builder = Object.assign(new ctor({ info: jest.fn() }), {
      mcpCallerCredentials: { issue, revokeSubject },
    }) as unknown as BuilderWithMcp &
      Pick<SdkQueryOptionsBuilder, 'revokeMcpSubject'>;
    const oldSession = new AbortController();
    const newSession = new AbortController();
    builder.buildMcpServers(
      true,
      'tab-abc',
      undefined,
      '/w',
      oldSession.signal,
    );
    builder.buildMcpServers(
      true,
      'tab-abc',
      undefined,
      '/w',
      newSession.signal,
    );
    const [oldSubject, newSubject] = issue.mock.calls.map(
      (call) => call[1] as string,
    );
    expect(oldSubject).not.toBe(newSubject);

    oldSession.abort();
    expect(revokeSubject).toHaveBeenCalledTimes(1);
    expect(revokeSubject).toHaveBeenCalledWith(oldSubject);

    builder.revokeMcpSubject('tab-abc');
    expect(revokeSubject).toHaveBeenCalledTimes(2);
    expect(revokeSubject).toHaveBeenLastCalledWith(newSubject);
  });

  it.each(['coding', undefined] as const)(
    'preserves the exact default URL for %s',
    (profile) => {
      const builder = makeMcpBuilder();
      expect(builder.buildMcpServers(true, 'tab-abc', profile)).toEqual(
        builder.buildMcpServers(true, 'tab-abc'),
      );
      expect(
        builder.buildMcpServers(true, 'tab-abc', profile)['ptah'].url,
      ).toMatch(/\/session\/tab-abc\/workspace\/%2Fwork$/);
    },
  );

  it('returns no MCP servers for apps when the server is stopped', () => {
    expect(makeMcpBuilder().buildMcpServers(false, 'tab-abc', 'apps')).toEqual(
      {},
    );
  });

  it('encodes the routing id as a /session/{id} segment', () => {
    const config = makeMcpBuilder().buildMcpServers(true, 'tab-abc');
    expect(config['ptah'].url).toMatch(
      /\/session\/tab-abc\/workspace\/%2Fwork$/,
    );
  });

  it('percent-encodes an id that is not URL-safe so the consumer decodes it back intact', () => {
    const config = makeMcpBuilder().buildMcpServers(true, 'tab one/two');
    expect(config['ptah'].url).toMatch(
      /\/session\/tab%20one%2Ftwo\/workspace\/%2Fwork$/,
    );
    // Round-trips through the consumer's decodeURIComponent.
    const segment = config['ptah'].url
      .split('/session/')[1]
      .split('/workspace/')[0];
    expect(decodeURIComponent(segment)).toBe('tab one/two');
  });

  it.each([
    ['undefined', undefined],
    ['empty', ''],
    ['whitespace-only', '   '],
  ])(
    'throws rather than silently emitting a session-less URL for an %s routing id',
    (_label, id) => {
      // The old behaviour returned `http://localhost:{port}` with no segment —
      // a perfectly working endpoint whose calls arrive anonymous. Nothing
      // downstream can tell that apart from a legitimate stdio caller, which
      // is why this has to fail here instead.
      expect(() => makeMcpBuilder().buildMcpServers(true, id)).toThrow(
        SdkError,
      );
      expect(() => makeMcpBuilder().buildMcpServers(true, id)).toThrow(
        /session routing id/i,
      );
    },
  );

  it('still returns {} without throwing when the MCP server is not running', () => {
    // No server means no URL to build, so a missing id is not a defect here.
    expect(makeMcpBuilder().buildMcpServers(false, undefined)).toEqual({});
  });
});

describe('getActiveProviderId — retired Codex proxy', () => {
  it('classifies a stale Codex proxy token without launching a query', () => {
    expect(
      getActiveProviderId({
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:4242',
        ANTHROPIC_AUTH_TOKEN: CODEX_PROXY_TOKEN_PLACEHOLDER,
      }),
    ).toBe('openai-codex');
  });

  it.each([
    ['http://127.0.0.1:8888', 'unsloth-studio'],
    ['http://127.0.0.1:11434', 'ollama'],
  ])('tells local servers on one host apart (%s)', (baseUrl, id) => {
    expect(
      getActiveProviderId({
        ANTHROPIC_BASE_URL: baseUrl,
        ANTHROPIC_AUTH_TOKEN: 'fixture',
      }),
    ).toBe(id);
  });
});

// ---------------------------------------------------------------------------
// TASK_2026_853 A-2 — Claude built-ins off by default on every main launch.
// ---------------------------------------------------------------------------

describe('SdkQueryOptionsBuilder.build — Claude built-in policy (TASK_2026_853)', () => {
  const PROJECT = 'D:/tmp/ws';
  const DEFAULT_TOOLS = [
    'DesignSync',
    'EnterWorktree',
    'ExitWorktree',
    'PushNotification',
    'ReportFindings',
    'Workflow',
  ];
  const DEFAULT_SKILLS = [
    'code-review',
    'fewer-permission-prompts',
    'init',
    'keybindings-help',
    'plugin-authoring',
    'update-config',
    'workflow-authoring',
  ];
  const NAMED_ROUTE = {
    kind: 'named',
    provider: 'claude',
    profileId: 'profile-a',
    canonicalConfigDir: '/isolated-account',
    routeFingerprint: 'a'.repeat(64),
    routeRevision: 0,
    authEpoch: 0,
    runId: 'run-a',
  } as ClaudeAccountNamedRoute;
  const NAMED_ENV: Record<string, string> = {
    [CLAUDE_CERTIFIED_ENV_KEYS[0]]: 'certified-value',
    CLAUDE_CONFIG_DIR: NAMED_ROUTE.canonicalConfigDir,
    CLAUDE_SECURESTORAGE_CONFIG_DIR: NAMED_ROUTE.canonicalConfigDir,
  };
  const NAMED_LAUNCH: ClaudeCertifiedLaunchContext = {
    executable: {
      command: 'claude-fixture',
      prefixArgs: [],
      sdkExecutablePath: '/certified/claude',
      version: '2.1.310',
      fingerprint: { size: 1, mtimeMs: 1 },
    },
    env: NAMED_ENV,
    envDigest: certifiedEnvDigest(NAMED_ENV),
    cwd: PROJECT,
    settingSources: ['user', 'project', 'local'],
    policy: {
      coverage: 'win32@2.1.310',
      managedFile: 'absent',
      managedDropIn: 'absent',
      registry: 'absent',
      remoteSignals: 'absent',
    },
    accountClass: 'personal',
    identityReference: 'b'.repeat(64),
  };

  function verifiedPolicy(
    overrides: Partial<EffectiveCapabilitySet> = {},
  ): EffectiveCapabilitySet {
    return {
      physicalRoot: PROJECT,
      policyKey: PROJECT,
      status: 'verified',
      reasons: [],
      ptahEnabled: true,
      deniedMcpServers: [],
      approvedProjectMcpServers: [],
      deniedSkillNames: [],
      disabledPluginIds: [],
      harnessFingerprint: 'fp',
      ...overrides,
    };
  }

  /** Global file settings as the workspace provider serves them. */
  function settingsWorkspace(
    values: Record<string, unknown>,
  ): Pick<IWorkspaceProvider, 'getConfiguration'> {
    return {
      getConfiguration: <T>(
        _section: string,
        key: string,
        defaultValue?: T,
      ): T | undefined => (key in values ? (values[key] as T) : defaultValue),
    };
  }

  interface BuiltinBuildInput {
    tabId?: string;
    sessionRole?: 'command-center';
    questionCards?: 'page' | 'cards';
    /** Builds a resume of this SDK session instead of a new session. */
    resumeSessionId?: string;
    abortController?: AbortController;
    holdPageQuestions?: jest.Mock;
    phase?: PhaseDispatchV1;
    issue?: jest.Mock;
    settings?: Record<string, unknown>;
    capabilityPolicy?: EffectiveCapabilitySet;
    authEnv?: AuthEnv;
    permissionLevelResolver?: () => PermissionLevel;
    unattendedPolicies?: UnattendedSessionPolicyRegistry;
    /** `true` for the shared fixture route, or a route/launch pair. */
    named?:
      | boolean
      | {
          route: ClaudeAccountNamedRoute;
          launch: ClaudeCertifiedLaunchContext;
        };
    projectPath?: string;
    fullPromptStyleResources?:
      'matching' | 'missing' | 'mismatched' | 'ambient';
    styleDiscovery?: OutputStyleSessionActivationService['resolveSessionFields'];
  }

  it.each([
    ['2.1.333', 'initialize'],
    ['2.1.310', undefined],
  ] as const)(
    'named launch on Claude Code %s: MCP delivery %s (TASK_2026_2392)',
    async (version, delivery) => {
      const { options } = await buildWith({
        named: {
          route: NAMED_ROUTE,
          launch: {
            ...NAMED_LAUNCH,
            executable: { ...NAMED_LAUNCH.executable, version },
          },
        },
      });
      expect(options.mcpServersDelivery).toBe(delivery);
      expect(options.env).toEqual(NAMED_ENV);
    },
  );

  it.each(['matching', 'missing', 'mismatched'] as const)(
    'injects only through matching admitted resources (%s)',
    async (fullPromptStyleResources) => {
      const { options, settings, resolveSessionFields, warn } = await buildWith(
        {
          named: true,
          fullPromptStyleResources,
        },
      );
      expect(Array.isArray(options.systemPrompt)).toBe(true);
      if (fullPromptStyleResources === 'matching') {
        expect(resolveSessionFields).toHaveBeenCalledWith(
          expect.objectContaining({
            selectedStyleName: 'Example',
            selectionWorkspacePath: PROJECT,
            injectIntoSystemPrompt: true,
          }),
          expect.objectContaining({ route: NAMED_ROUTE }),
        );
        expect(options.systemPrompt).toContain('NAMED STYLE');
        expect(settings).not.toHaveProperty('outputStyle');
      } else {
        expect(resolveSessionFields).not.toHaveBeenCalled();
        expect(settings).not.toHaveProperty('outputStyle');
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('Skipping named-account output style'),
        );
      }
    },
  );

  it('passes the Claude child config directory to ambient enhanced style discovery', async () => {
    const configDir = join(fixtureRoot, 'override');
    process.env['CLAUDE_CONFIG_DIR'] = configDir;
    const { options, settings, resolveSessionFields } = await buildWith({
      fullPromptStyleResources: 'ambient',
    });
    expect(options.env?.['CLAUDE_CONFIG_DIR']).toBe(configDir);
    expect(resolveSessionFields).toHaveBeenCalledWith(
      expect.objectContaining({ ambientConfigDir: configDir }),
      undefined,
    );
    expect(options.systemPrompt).toContain('NAMED STYLE');
    expect(settings).not.toHaveProperty('outputStyle');
  });

  it('starts an enhanced named session without a style when the account style junction dangles', async () => {
    const account = join(fixtureRoot, 'account');
    const target = join(account, 'styles');
    mkdirSync(target, { recursive: true });
    symlinkSync(target, join(account, 'output-styles'), 'junction');
    rmSync(target, { recursive: true });
    const env = {
      ...NAMED_ENV,
      CLAUDE_CONFIG_DIR: account,
      CLAUDE_SECURESTORAGE_CONFIG_DIR: account,
    };
    const files = createMockFileSystemProvider();
    const discovery = new OutputStyleDiscoveryService(
      files,
      createMockWorkspaceProvider(),
      { debug: jest.fn(), warn: jest.fn() } as Pick<
        Logger,
        'debug' | 'warn'
      > as Logger,
    );
    const { options, settings, warn, resolveSessionFields } = await buildWith({
      named: {
        route: { ...NAMED_ROUTE, canonicalConfigDir: account },
        launch: { ...NAMED_LAUNCH, env, envDigest: certifiedEnvDigest(env) },
      },
      fullPromptStyleResources: 'matching',
      styleDiscovery: async (_options, context) => {
        await discovery.discover({}, context);
        return { outputStyleBody: 'NAMED STYLE' };
      },
    });
    expect(resolveSessionFields).toHaveBeenCalledTimes(1);
    expect(files.readDirectory).not.toHaveBeenCalled();
    expect(Array.isArray(options.systemPrompt)).toBe(true);
    expect(options.systemPrompt).not.toContain('NAMED STYLE');
    expect(settings).not.toHaveProperty('outputStyle');
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Named-account output style discovery failed'),
      expect.objectContaining({ reason: 'account output style unavailable' }),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(account);
  });

  // The same-name skill guard (R1) reads the account config dir; point it at
  // an empty fixture so the developer's own `~/.claude` never leaks in.
  let fixtureRoot: string;
  let previousConfigDir: string | undefined;
  beforeEach(() => {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'ptah-builder-builtins-'));
    clearSyncedClaudeSkillsCache();
    previousConfigDir = process.env['CLAUDE_CONFIG_DIR'];
    process.env['CLAUDE_CONFIG_DIR'] = join(fixtureRoot, 'account');
  });
  afterEach(() => {
    if (previousConfigDir === undefined)
      delete process.env['CLAUDE_CONFIG_DIR'];
    else process.env['CLAUDE_CONFIG_DIR'] = previousConfigDir;
    rmSync(fixtureRoot, { recursive: true, force: true });
  });

  async function buildWith(input: BuiltinBuildInput = {}): Promise<{
    options: SdkQueryOptions;
    toolProfileApplied?: true;
    settings: Record<string, unknown>;
    credentialBinding: McpCallerBinding;
    issuedBindings: readonly McpCallerBinding[];
    rebuild: () => Promise<void>;
    resolveSessionFields: jest.Mock;
    warn: jest.Mock;
  }> {
    const issuedBindings: McpCallerBinding[] = [];
    const warn = jest.fn();
    const resolveSessionFields = jest
      .fn()
      .mockResolvedValue({ outputStyleBody: 'NAMED STYLE' });
    if (input.styleDiscovery)
      resolveSessionFields.mockImplementationOnce(input.styleDiscovery);
    const styleResources = input.fullPromptStyleResources;
    const named =
      typeof input.named === 'object'
        ? input.named
        : { route: NAMED_ROUTE, launch: NAMED_LAUNCH };
    const accountResources =
      styleResources === 'matching' || styleResources === 'mismatched'
        ? {
            kind: 'named' as const,
            route:
              styleResources === 'matching'
                ? named.route
                : { ...named.route, authEpoch: 1 },
            accountDataDir: '/metadata',
            filesystemIdentity: { volumeId: 'v', fileId: 'f' },
            launch: named.launch,
          }
        : undefined;
    const noopHooks = { createHooks: jest.fn().mockReturnValue({}) };
    const ctor = SdkQueryOptionsBuilder as unknown as new (
      ...args: unknown[]
    ) => SdkQueryOptionsBuilder;
    const builder = new ctor(
      { info: jest.fn(), warn, error: jest.fn(), debug: jest.fn() },
      {
        createCallback: jest
          .fn()
          .mockReturnValue(() => ({ behavior: 'allow' })),
        holdPageQuestions: input.holdPageQuestions ?? jest.fn(() => jest.fn()),
      },
      noopHooks,
      {
        getConfig: jest
          .fn()
          .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
      },
      noopHooks,
      noopHooks,
      fakeProviderEnvResolver({}),
      {
        resolveModelId: jest.fn().mockImplementation((m: string) => m),
        hasCachedModels: jest.fn().mockReturnValue(false),
        getSupportedModels: jest.fn().mockResolvedValue([]),
      },
      {
        buildBlock: jest.fn().mockResolvedValue(''),
        buildSessionStartBlock: jest.fn().mockResolvedValue(''),
        buildCorpusBlock: jest.fn().mockResolvedValue(''),
      },
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      noopHooks,
      undefined, // codeSymbolPromptInjector
      undefined, // mcpStatus
      undefined, // mcpBackoffService
      settingsWorkspace(input.settings ?? {}),
      undefined, // hostKind
      {
        issue:
          input.issue ??
          jest.fn((binding: McpCallerBinding) => {
            issuedBindings.push(binding);
            return 'test-token';
          }),
        revokeSubject: jest.fn(),
      },
      undefined, // mcpGateway
      { resolveSessionFields },
      undefined, // ambientEnvSeed
      undefined, // authEnvProvider
      undefined, // knowledgePromptInjector
      undefined, // knowledgeDecisions
      input.unattendedPolicies,
    );
    const buildInput = (): QueryOptionsInput => ({
      phase: input.phase,
      ...(styleResources
        ? { enhancedPromptsContent: 'GUIDANCE', accountResources }
        : {}),
      userMessageStream: (async function* () {
        // Intentionally empty — build() attaches the stream, it does not iterate.
      })(),
      abortController: input.abortController ?? new AbortController(),
      ...(input.resumeSessionId
        ? { resumeSessionId: input.resumeSessionId as never }
        : {}),
      ...(input.permissionLevelResolver
        ? { permissionLevelResolver: input.permissionLevelResolver }
        : {}),
      sessionConfig: {
        model: 'claude-sonnet-4-5',
        projectPath: input.projectPath ?? PROJECT,
        ...(input.sessionRole ? { sessionRole: input.sessionRole } : {}),
        ...(input.questionCards ? { questionCards: input.questionCards } : {}),
        tabId: input.tabId ?? 'tab-fixture',
        ...(styleResources
          ? { preset: 'enhanced', outputStyleName: 'Example' }
          : {}),
      } as AISessionConfig,
      authEnvOverride: input.authEnv ?? {},
      capabilityPolicy: input.capabilityPolicy ?? verifiedPolicy(),
      ...(input.named
        ? input.named === true
          ? { accountRoute: NAMED_ROUTE, accountLaunch: NAMED_LAUNCH }
          : {
              accountRoute: input.named.route,
              accountLaunch: input.named.launch,
            }
        : {}),
    });
    const cfg = await builder.build(buildInput());
    return {
      options: cfg.options,
      ...(cfg.toolProfileApplied
        ? { toolProfileApplied: cfg.toolProfileApplied }
        : {}),
      credentialBinding: issuedBindings[0],
      issuedBindings,
      rebuild: async () => {
        await builder.build(buildInput());
      },
      resolveSessionFields,
      warn,
      settings: JSON.parse(cfg.options.settings as string) as Record<
        string,
        unknown
      >,
    };
  }

  it('adds Command Center restrictions and hooks only for the role', async () => {
    const normal = await buildWith();
    const role = await buildWith({ sessionRole: 'command-center' });
    expect(normal.options.disallowedTools).toEqual(DEFAULT_TOOLS);
    expect(role.toolProfileApplied).toBe(true);
    expect(role.options.disallowedTools).toEqual(
      expect.arrayContaining([
        ...DEFAULT_TOOLS,
        'Edit',
        'Write',
        'NotebookEdit',
        'MultiEdit',
        'Bash',
        'Monitor',
        'mcp__ptah__ptah_run_check',
        'mcp__ptah__ptah_browser_evaluate',
        'mcp__ptah__execute_code',
      ]),
    );
    for (const tool of [
      'Read',
      'Glob',
      'Grep',
      'Agent',
      'Task',
      'Skill',
      'SendMessage',
      'TodoWrite',
      'AskUserQuestion',
      'WebSearch',
      'mcp__ptah__ptah_session_start',
      'mcp__ptah__ptah_artifact_publish',
      'mcp__ptah__ptah_agent_spawn',
      'mcp__ptah__ptah_grep',
      'mcp__ptah__ptah_task_create',
    ]) {
      expect(role.options.disallowedTools).not.toContain(tool);
    }
    for (const event of ['PreToolUse', 'UserPromptSubmit'] as const) {
      expect(role.options.hooks?.[event]).toHaveLength(
        (normal.options.hooks?.[event]?.length ?? 0) + 1,
      );
    }
    const merged = await buildWith({
      sessionRole: 'command-center',
      phase: phaseFixture(['mcp__firecrawl', 'Edit']),
    });
    expect(merged.options.disallowedTools).toEqual(
      expect.arrayContaining([
        ...(role.options.disallowedTools ?? []),
        'mcp__firecrawl',
      ]),
    );
    expect(
      merged.options.disallowedTools?.filter((name) => name === 'Edit'),
    ).toHaveLength(1);
  });

  describe('page questions', () => {
    it('removes AskUserQuestion only with the flag, on a start and on a resume', async () => {
      const normal = await buildWith();
      const start = await buildWith({ questionCards: 'page' });
      const resume = await buildWith({
        questionCards: 'page',
        resumeSessionId: '11111111-1111-4111-8111-111111111111',
      });
      const plainResume = await buildWith({
        resumeSessionId: '11111111-1111-4111-8111-111111111111',
      });
      expect(normal.options.disallowedTools).not.toContain('AskUserQuestion');
      expect(plainResume.options.disallowedTools).not.toContain(
        'AskUserQuestion',
      );
      for (const built of [start, resume]) {
        expect(built.options.disallowedTools).toEqual([
          ...DEFAULT_TOOLS,
          'AskUserQuestion',
        ]);
      }
      expect(resume.options.resume).toBe(
        '11111111-1111-4111-8111-111111111111',
      );
    });

    it('merges with the other denials without a duplicate', async () => {
      const merged = await buildWith({
        questionCards: 'page',
        sessionRole: 'command-center',
        phase: phaseFixture(['AskUserQuestion', 'mcp__firecrawl']),
      });
      expect(
        merged.options.disallowedTools?.filter(
          (name) => name === 'AskUserQuestion',
        ),
      ).toHaveLength(1);
      expect(merged.options.disallowedTools).toEqual(
        expect.arrayContaining(['Edit', 'mcp__firecrawl', ...DEFAULT_TOOLS]),
      );
    });

    it('registers the tab with the permission handler until the query aborts', async () => {
      const release = jest.fn();
      const hold = jest.fn(() => release);
      const controller = new AbortController();
      await buildWith({
        questionCards: 'page',
        tabId: 'tab-page',
        holdPageQuestions: hold,
        abortController: controller,
      });
      expect(hold).toHaveBeenCalledWith('tab-page');
      expect(release).not.toHaveBeenCalled();
      controller.abort();
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('keeps AskUserQuestion and registers no tab without the flag or with cards', async () => {
      const hold = jest.fn(() => jest.fn());
      await buildWith({ holdPageQuestions: hold });
      const cards = await buildWith({
        questionCards: 'cards',
        tabId: 'tab-page',
        holdPageQuestions: hold,
        resumeSessionId: '11111111-1111-4111-8111-111111111111',
      });
      expect(cards.options.disallowedTools).toEqual(DEFAULT_TOOLS);
      expect(hold).not.toHaveBeenCalled();
    });
  });

  it('denies the six tools and hides the seven terminal skills by default', async () => {
    const built = await buildWith();
    expect(built.options.disallowedTools).toEqual(DEFAULT_TOOLS);
    expect(built.options).not.toHaveProperty('disableBundledSkills');
    expect(built.settings['disableBundledSkills']).toBe(true);
    expect(built.settings['skillOverrides']).toEqual(
      Object.fromEntries(DEFAULT_SKILLS.map((name) => [name, 'off'])),
    );
    expect(built.settings['skillListingMaxDescChars']).toBe(200);
  });

  it('keeps an opted-in bundled skill and overrides the other bundled skills', async () => {
    const built = await buildWith({
      settings: {
        'agentOrchestration.enabledClaudeBuiltinSkills': ['dataviz'],
      },
    });
    expect(built.options).not.toHaveProperty('disableBundledSkills');
    expect(built.settings['disableBundledSkills']).toBeUndefined();
    expect(built.settings['skillOverrides']).toEqual(
      expect.objectContaining({
        'claude-api': 'off',
        'claude-approvals': 'off',
        schedule: 'off',
        loop: 'off',
        run: 'off',
        simplify: 'off',
        'security-review': 'off',
      }),
    );
    expect(built.settings['skillOverrides']).not.toHaveProperty('dataviz');
  });

  it('merges phase denials with Claude preset denials without duplicates', async () => {
    const phase = phaseFixture([
      'mcp__firecrawl',
      'Workflow',
      'mcp__firecrawl',
    ]);
    const built = await buildWith({ phase });
    expect(built.options.disallowedTools).toEqual([
      ...DEFAULT_TOOLS,
      'mcp__firecrawl',
    ]);
    expect(built.credentialBinding).toEqual(
      expect.objectContaining({
        phaseKind: 'implement',
        disallowedTools: ['mcp__firecrawl', 'Workflow'],
      }),
    );
  });

  it('refuses a phase missing its tool profile before issuing a credential', async () => {
    const issue = jest.fn();
    const phase = Object.assign(phaseFixture(), { toolProfile: undefined });
    await expect(buildWith({ phase, issue })).rejects.toThrow(
      'Phase tool profile requires a disallowedTools array.',
    );
    expect(issue).not.toHaveBeenCalled();
  });

  it('keeps credential denials independent of later phase mutations', async () => {
    const denials = ['mcp__firecrawl'];
    const phase = phaseFixture(denials);
    const built = await buildWith({ phase });
    denials.push('mcp__later');
    expect(built.credentialBinding.disallowedTools).toEqual(['mcp__firecrawl']);
  });

  it('applies phase denials to a named account launch', async () => {
    const phase = phaseFixture(['mcp__firecrawl']);
    const built = await buildWith({ named: true, phase });
    expect(built.options.disallowedTools).toEqual([
      ...DEFAULT_TOOLS,
      'mcp__firecrawl',
    ]);
    expect(built.toolProfileApplied).toBe(true);
  });

  it('keeps preset denials when phase denials are empty or absent', async () => {
    const phase = phaseFixture();
    expect((await buildWith({ phase })).options.disallowedTools).toEqual(
      DEFAULT_TOOLS,
    );
    const withoutPhase = await buildWith();
    expect(withoutPhase.options.disallowedTools).toEqual(DEFAULT_TOOLS);
    expect(withoutPhase.toolProfileApplied).toBeUndefined();
    expect(withoutPhase.credentialBinding).toEqual({
      kind: 'session',
      sessionId: 'tab-fixture',
      workspaceRoot: PROJECT,
      capability: 'privileged',
      cronWriteApproval: true,
      browserApproval: true,
    });
  });

  it('gives a messaging gateway turn no browser approval', async () => {
    const built = await buildWith({ tabId: 'gw-42' });
    expect(built.credentialBinding).toMatchObject({
      sessionId: 'gw-42',
      browserApproval: false,
    });
  });

  describe('desktop control P1 guardrails (TASK_2026_2506)', () => {
    function assertNoDesktopControlFlag(binding: McpCallerBinding): void {
      expect(binding.desktopControl).toBeUndefined();
      expect('desktopControl' in binding).toBe(false);
    }

    it('never sets desktopControl on a main tab, even when desktopControl.enabled is true', async () => {
      const defaultTab = await buildWith();
      const optedInTab = await buildWith({
        settings: { 'desktopControl.enabled': true },
      });
      assertNoDesktopControlFlag(defaultTab.credentialBinding);
      assertNoDesktopControlFlag(optedInTab.credentialBinding);
    });

    it('never sets desktopControl on a messaging gateway tab', async () => {
      const gatewayTab = await buildWith({
        tabId: 'gw-42',
        settings: { 'desktopControl.enabled': true },
      });
      assertNoDesktopControlFlag(gatewayTab.credentialBinding);
    });

    it.each(['ask', 'auto-edit', 'plan'] as const)(
      'never sets desktopControl on a limited child (%s)',
      async (level) => {
        const unattendedPolicies = new UnattendedSessionPolicyRegistry();
        unattendedPolicies.register('tab-fixture', {
          bashAllowlist: [],
          writableRoot: '/tmp/child',
          denyWindowMs: 0,
          ownerLabel: 'owner',
          childLabel: 'child',
          parentRoutingId: 'parent-tab',
        });
        const built = await buildWith({
          unattendedPolicies,
          permissionLevelResolver: () => level,
          settings: { 'desktopControl.enabled': true },
        });
        assertNoDesktopControlFlag(built.credentialBinding);
      },
    );

    it('never sets desktopControl on a yolo child with no policy', async () => {
      const built = await buildWith({
        unattendedPolicies: new UnattendedSessionPolicyRegistry(),
        permissionLevelResolver: () => 'yolo',
        settings: { 'desktopControl.enabled': true },
      });
      assertNoDesktopControlFlag(built.credentialBinding);
    });

    it('never sets desktopControl after a permission level change on the same tab', async () => {
      let level: PermissionLevel = 'ask';
      const built = await buildWith({
        unattendedPolicies: new UnattendedSessionPolicyRegistry(),
        permissionLevelResolver: () => level,
        settings: { 'desktopControl.enabled': true },
      });
      level = 'yolo';
      await built.rebuild();
      expect(built.issuedBindings).toHaveLength(2);
      for (const binding of built.issuedBindings) {
        assertNoDesktopControlFlag(binding);
      }
    });

    it('installs the desktop subagent PreToolUse gate, denies subagents, and lets missing agent_id pass', async () => {
      const built = await buildWith();
      const matchers = built.options.hooks?.PreToolUse ?? [];
      const desktopIndex = matchers.findIndex(
        (m) => m.matcher === DESKTOP_SUBAGENT_HOOK_MATCHER,
      );
      const cronIndex = matchers.findIndex(
        (m) => m.matcher === 'mcp__ptah__ptah_cron_.*',
      );
      expect(desktopIndex).toBeGreaterThanOrEqual(0);
      expect(desktopIndex).toBeLessThan(cronIndex);

      const hook = matchers[desktopIndex].hooks[0];
      const signal = new AbortController().signal;
      const base = {
        hook_event_name: 'PreToolUse' as const,
        session_id: 'tab-fixture',
        transcript_path: '',
        cwd: PROJECT,
        tool_name: 'mcp__ptah__ptah_desktop_click',
        tool_input: { button: 'left' },
        tool_use_id: 'tu-desktop-1',
      };
      await expect(
        hook({ ...base, agent_id: 'subagent-1' }, 'tu-desktop-1', { signal }),
      ).resolves.toEqual({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: DESKTOP_SUBAGENT_DENY_MESSAGE,
        },
      });
      // Defense in depth only: a missing agent_id passes the hook.
      await expect(hook(base, 'tu-desktop-1', { signal })).resolves.toEqual({});
    });
  });

  it('keeps the protected tools and subagent spawning available', async () => {
    const built = await buildWith();
    for (const tool of [
      'Agent',
      'Task',
      'AskUserQuestion',
      'Bash',
      'Skill',
      'ScheduleWakeup',
      'CronCreate',
      'RemoteTrigger',
    ]) {
      expect(built.options.disallowedTools).not.toContain(tool);
    }
    expect(built.options.tools).toEqual({
      type: 'preset',
      preset: 'claude_code',
    });
  });

  it('merges the built-in skill denials with the policy denials', async () => {
    const built = await buildWith({
      capabilityPolicy: verifiedPolicy({ deniedSkillNames: ['orchestration'] }),
    });
    const overrides = built.settings['skillOverrides'] as Record<
      string,
      string
    >;
    expect(overrides['orchestration']).toBe('off');
    expect(overrides['code-review']).toBe('off');
  });

  it('leaves an enabled tool out of disallowedTools and shows a skill once it and its tool are on', async () => {
    const built = await buildWith({
      settings: {
        [CLAUDE_BUILTIN_SETTING_KEYS.tools]: ['Workflow', 'ReportFindings'],
        [CLAUDE_BUILTIN_SETTING_KEYS.skills]: ['code-review'],
      },
    });
    expect(built.options.disallowedTools).not.toContain('Workflow');
    expect(built.options.disallowedTools).not.toContain('ReportFindings');
    const overrides = built.settings['skillOverrides'] as Record<
      string,
      string
    >;
    expect(overrides['code-review']).toBeUndefined();
    expect(overrides['workflow-authoring']).toBe('off');
  });

  it('treats a malformed setting as no opt-ins', async () => {
    const built = await buildWith({
      settings: { [CLAUDE_BUILTIN_SETTING_KEYS.tools]: 'Workflow' },
    });
    expect(built.options.disallowedTools).toEqual(DEFAULT_TOOLS);
  });

  it('unverified policy: tools still denied, skills isolated, flag list unchanged', async () => {
    const built = await buildWith({
      capabilityPolicy: verifiedPolicy({
        status: 'unverified',
        reasons: [{ path: PROJECT, error: 'unreadable' }],
      }),
    });
    expect(built.options.disallowedTools).toEqual(DEFAULT_TOOLS);
    expect(built.options.skills).toEqual([]);
    expect(built.options.strictMcpConfig).toBe(true);
    expect(built.settings['skillOverrides']).toBeUndefined();
  });

  it('proxied base URL: project/local sources with the same denials', async () => {
    const built = await buildWith({
      authEnv: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080',
        ANTHROPIC_AUTH_TOKEN: 'proxy-token',
      },
    });
    expect(built.options.settingSources).toEqual(['project', 'local']);
    expect(built.options.disallowedTools).toEqual(DEFAULT_TOOLS);
    expect(
      Object.keys(built.settings['skillOverrides'] as Record<string, string>),
    ).toEqual(expect.arrayContaining(DEFAULT_SKILLS));
  });

  describe('same-name skill guard (R1)', () => {
    function skillAt(skillsDir: string, name: string): void {
      mkdirSync(join(skillsDir, name), { recursive: true });
      writeFileSync(
        join(skillsDir, name, 'SKILL.md'),
        `---\nname: ${name}\n---\n`,
      );
    }
    function workspaceDir(): string {
      const dir = join(fixtureRoot, 'ws');
      mkdirSync(dir, { recursive: true });
      return dir;
    }
    const sources: Record<string, (name: string) => void> = {
      workspace: (name) =>
        skillAt(join(fixtureRoot, 'ws', '.claude', 'skills'), name),
      user: (name) => skillAt(join(fixtureRoot, 'account', 'skills'), name),
      plugin: (name) => {
        const plugin = join(fixtureRoot, 'plugin');
        skillAt(join(plugin, 'skills'), name);
        mkdirSync(join(fixtureRoot, 'account', 'plugins'), { recursive: true });
        writeFileSync(
          join(fixtureRoot, 'account', 'plugins', 'installed_plugins.json'),
          JSON.stringify({ plugins: { 'p@m': [{ installPath: plugin }] } }),
        );
        // Only an enabled plugin loads its skills (R2b N4).
        writeFileSync(
          join(fixtureRoot, 'account', 'settings.json'),
          JSON.stringify({ enabledPlugins: { 'p@m': true } }),
        );
      },
    };

    it.each([
      ['init', 'workspace'],
      ['init', 'user'],
      ['init', 'plugin'],
      ['code-review', 'workspace'],
      ['code-review', 'user'],
      ['code-review', 'plugin'],
    ])('does not hide a %s %s skill', async (name, source) => {
      const projectPath = workspaceDir();
      sources[source](name);
      const built = await buildWith({ projectPath });
      const overrides = built.settings['skillOverrides'] as Record<
        string,
        string
      >;
      expect(overrides[name]).toBeUndefined();
      expect(Object.keys(overrides).sort()).toEqual(
        DEFAULT_SKILLS.filter((entry) => entry !== name),
      );
    });

    it('still denies every catalog skill when nothing collides', async () => {
      const built = await buildWith({ projectPath: workspaceDir() });
      expect(built.settings['skillOverrides']).toEqual(
        Object.fromEntries(DEFAULT_SKILLS.map((name) => [name, 'off'])),
      );
    });

    it('keeps a capability-policy denial of the same name', async () => {
      const projectPath = workspaceDir();
      sources['workspace']('init');
      const built = await buildWith({
        projectPath,
        capabilityPolicy: verifiedPolicy({
          physicalRoot: projectPath,
          policyKey: projectPath,
          deniedSkillNames: ['init'],
        }),
      });
      // The user turned their own `init` off: that denial is not a catalog
      // one and is emitted as before.
      expect(
        (built.settings['skillOverrides'] as Record<string, string>)['init'],
      ).toBe('off');
    });

    const proxyEnv: AuthEnv = {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080',
      ANTHROPIC_AUTH_TOKEN: 'proxy-token',
    };

    it('proxy route: a user-only same-name skill is not loaded, so the denial stays (R2)', async () => {
      const projectPath = workspaceDir();
      sources['user']('init');
      const built = await buildWith({ projectPath, authEnv: proxyEnv });
      expect(built.options.settingSources).toEqual(['project', 'local']);
      expect(built.settings['skillOverrides']).toEqual(
        Object.fromEntries(DEFAULT_SKILLS.map((name) => [name, 'off'])),
      );
    });

    it('proxy route: a workspace same-name skill still drops the denial (R2)', async () => {
      const projectPath = workspaceDir();
      sources['workspace']('init');
      const built = await buildWith({ projectPath, authEnv: proxyEnv });
      expect(
        (built.settings['skillOverrides'] as Record<string, string>)['init'],
      ).toBeUndefined();
    });
  });

  // TASK_2026_853 Phase B (Batch 10): claude.ai account-synced skills.
  describe('account-synced skills (Phase B)', () => {
    const ACCOUNT =
      '09058677-0000-4000-8000-000000000001_6563c852-0000-4000-8000-000000000001';
    const SYNCED = ['anthropic-skills:docs', 'anthropic-skills:pdf'];

    function syncedAt(configDir: string, names: readonly string[]): void {
      const dir = join(configDir, 'skills', 'synced', ACCOUNT);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          lastUpdated: 1,
          skills: names.map((name) => ({
            skillId: name,
            name,
            description: `${name} skill`,
            source: 'anthropic',
          })),
        }),
      );
    }
    function overridesOf(built: {
      settings: Record<string, unknown>;
    }): Record<string, string> {
      return built.settings['skillOverrides'] as Record<string, string>;
    }
    /** A named route and certified launch whose config dir is `dir`. */
    function namedAt(dir: string): {
      route: ClaudeAccountNamedRoute;
      launch: ClaudeCertifiedLaunchContext;
    } {
      const env: Record<string, string> = {
        ...NAMED_ENV,
        CLAUDE_CONFIG_DIR: dir,
        CLAUDE_SECURESTORAGE_CONFIG_DIR: dir,
      };
      return {
        route: { ...NAMED_ROUTE, canonicalConfigDir: dir },
        launch: { ...NAMED_LAUNCH, env, envDigest: certifiedEnvDigest(env) },
      };
    }

    it('hides every synced skill by its qualified key by default', async () => {
      syncedAt(join(fixtureRoot, 'account'), ['docs', 'pdf']);
      const built = await buildWith();
      expect(built.options.disallowedTools).toEqual(DEFAULT_TOOLS);
      expect(overridesOf(built)).toEqual(
        Object.fromEntries(
          [...DEFAULT_SKILLS, ...SYNCED].map((name) => [name, 'off']),
        ),
      );
      expect(overridesOf(built)['docs']).toBeUndefined();
      expect(overridesOf(built)['pdf']).toBeUndefined();
    });

    it('shows a synced skill the user opted in to', async () => {
      syncedAt(join(fixtureRoot, 'account'), ['docs', 'pdf']);
      const built = await buildWith({
        settings: {
          [CLAUDE_BUILTIN_SETTING_KEYS.skills]: ['anthropic-skills:pdf'],
        },
      });
      expect(overridesOf(built)['anthropic-skills:pdf']).toBeUndefined();
      expect(overridesOf(built)['anthropic-skills:docs']).toBe('off');
      expect(built.options.disallowedTools).toEqual(DEFAULT_TOOLS);
    });

    it('keeps a same-name workspace skill visible', async () => {
      syncedAt(join(fixtureRoot, 'account'), ['docs', 'init']);
      const projectPath = join(fixtureRoot, 'ws');
      for (const name of ['docs', 'init']) {
        mkdirSync(join(projectPath, '.claude', 'skills', name), {
          recursive: true,
        });
        writeFileSync(
          join(projectPath, '.claude', 'skills', name, 'SKILL.md'),
          `---\nname: ${name}\n---\n`,
        );
      }
      const built = await buildWith({ projectPath });
      const overrides = overridesOf(built);
      // Qualified keys only: the synced copies are hidden...
      expect(overrides['anthropic-skills:docs']).toBe('off');
      expect(overrides['anthropic-skills:init']).toBe('off');
      // ...and no bare key hides the workspace `docs` or `init`.
      expect(overrides['docs']).toBeUndefined();
      expect(overrides['init']).toBeUndefined();
    });

    it('unverified policy: isolation unchanged, no synced keys', async () => {
      syncedAt(join(fixtureRoot, 'account'), ['docs', 'pdf']);
      const built = await buildWith({
        capabilityPolicy: verifiedPolicy({
          status: 'unverified',
          reasons: [{ path: PROJECT, error: 'unreadable' }],
        }),
      });
      expect(built.options.skills).toEqual([]);
      expect(built.options.strictMcpConfig).toBe(true);
      expect(built.settings['skillOverrides']).toBeUndefined();
      expect(built.options.disallowedTools).toEqual(DEFAULT_TOOLS);
    });

    it('proxied base URL: the qualified keys ride along and the session builds', async () => {
      syncedAt(join(fixtureRoot, 'account'), ['docs', 'pdf']);
      const built = await buildWith({
        authEnv: {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080',
          ANTHROPIC_AUTH_TOKEN: 'proxy-token',
        },
      });
      expect(built.options.settingSources).toEqual(['project', 'local']);
      expect(built.options.disallowedTools).toEqual(DEFAULT_TOOLS);
      expect(Object.keys(overridesOf(built))).toEqual(
        expect.arrayContaining(SYNCED),
      );
    });

    it('a malformed manifest is not fatal: Phase A denials only', async () => {
      const dir = join(fixtureRoot, 'account', 'skills', 'synced', ACCOUNT);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'manifest.json'), '{ not json');
      const built = await buildWith();
      expect(overridesOf(built)).toEqual(
        Object.fromEntries(DEFAULT_SKILLS.map((name) => [name, 'off'])),
      );
    });

    it('named run: reads the certified launch config dir, not the host one', async () => {
      syncedAt(join(fixtureRoot, 'account'), ['pdf']);
      const namedDir = join(fixtureRoot, 'named');
      syncedAt(namedDir, ['docs']);
      const named = namedAt(namedDir);
      const built = await buildWith({ named });
      expect(overridesOf(built)['anthropic-skills:docs']).toBe('off');
      expect(overridesOf(built)['anthropic-skills:pdf']).toBeUndefined();
      expect(() =>
        assertCertifiedLaunch(
          named.launch,
          namedActualLaunch(built.options),
          'final',
        ),
      ).not.toThrow();
    });

    it('auth env CLAUDE_CONFIG_DIR wins over the host env', async () => {
      syncedAt(join(fixtureRoot, 'account'), ['pdf']);
      const authDir = join(fixtureRoot, 'auth-account');
      syncedAt(authDir, ['docs']);
      const built = await buildWith({
        // Not part of the AuthEnv type; the child still inherits it at runtime.
        authEnv: Object.assign<AuthEnv, Record<string, string>>(
          {},
          { CLAUDE_CONFIG_DIR: authDir },
        ),
      });
      expect(overridesOf(built)['anthropic-skills:docs']).toBe('off');
      expect(overridesOf(built)['anthropic-skills:pdf']).toBeUndefined();
    });
  });

  it('named run: the certified launch still passes with the new keys', async () => {
    const built = await buildWith({ named: true });
    expect(built.options.settingSources).toEqual(['user', 'project', 'local']);
    expect(built.options.disallowedTools).toEqual(DEFAULT_TOOLS);
    expect(() =>
      assertCertifiedLaunch(
        NAMED_LAUNCH,
        namedActualLaunch(built.options),
        'final',
      ),
    ).not.toThrow();
  });
});
