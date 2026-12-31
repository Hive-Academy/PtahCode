/**
 * TASK_2026_853 A-3 — Claude built-ins on a Claude lane.
 *
 * The assembly carries the built-in policy; `buildClaudeSdkLaneOptions` turns
 * it into `disallowedTools` on every route, and the skill denials ride the
 * flag tier on the verified path only. The assemblies here are built with the
 * real agent-sdk rules, not hand-written lists.
 */

import 'reflect-metadata';
import { resolveClaudeLanePermissionOptions } from './claude-sdk-lane-options';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  ClaudeAccountNamedRoute,
  ClaudeCertifiedLaunchContext,
} from '@ptah-extension/auth-providers-tokens';
import type {
  AuthEnv,
  CliAdapterManifest,
  EffectiveCapabilitySet,
} from '@ptah-extension/shared';
import { PTAH_CLI_PERMISSION_CAPABILITIES } from '@ptah-extension/shared';
import {
  assertCertifiedLaunch,
  capabilityFlagsFor,
  capabilityIsolationOptions,
  certifiedEnvDigest,
  McpServersDeliveryRefusal,
  resolveClaudeBuiltinPolicy,
  unverifiedCapabilityPolicy,
  withClaudeBuiltinSkillDenials,
  VISUAL_REPORTS_TEXT,
  VISUAL_REPORTS_TEXT_CODEX,
  type SdkPermissionHandler,
} from '@ptah-extension/agent-sdk';
import type { PtahSpawnAssembly } from '../ptah-cli/helpers/ptah-cli-spawn-options.service';
import { resolveCliLanePolicy } from '../cli-agents/cli-lane-policy-resolver';
import { translateLaneSpawnPolicy } from '../cli-agents/lane-spawn-policy';
import {
  buildClaudeSdkLaneOptions,
  claudeActualLaunch,
  type ClaudeSdkLaneOptionsInput,
} from './claude-sdk-lane-options';

const CWD = 'D:/workspace';
const DEFAULT_TOOLS = [
  'DesignSync',
  'EnterWorktree',
  'ExitWorktree',
  'PushNotification',
  'ReportFindings',
  'Workflow',
];

function verifiedPolicy(): EffectiveCapabilitySet {
  return {
    physicalRoot: CWD,
    policyKey: CWD,
    status: 'verified',
    reasons: [],
    ptahEnabled: true,
    deniedMcpServers: [],
    approvedProjectMcpServers: [],
    deniedSkillNames: ['orchestration'],
    disabledPluginIds: [],
    harnessFingerprint: 'fp',
  };
}

/** The assembly `PtahCliSpawnOptions` produces for `policy` and the opt-ins. */
function assemblyFor(
  policy: EffectiveCapabilitySet,
  enabledTools: string[] = [],
  enabledSkills: string[] = [],
  syncedSkillIds: string[] = [],
  servedByGateway = false,
): PtahSpawnAssembly {
  const builtinPolicy = resolveClaudeBuiltinPolicy({
    enabledTools,
    enabledSkills,
    syncedSkillIds,
  });
  return {
    systemPromptMode: 'preset-append',
    systemPromptContent: 'Role: reviewer',
    mcpServers: {},
    hooks: {},
    autoCompact: {},
    outputStyleName: undefined,
    capabilityFlags: withClaudeBuiltinSkillDenials(
      capabilityFlagsFor(policy, []),
      policy,
      builtinPolicy,
    ),
    capabilityIsolation: capabilityIsolationOptions(policy, servedByGateway),
    builtinPolicy,
  };
}

function laneInput(
  assembly: PtahSpawnAssembly,
  authEnv: AuthEnv = {},
): ClaudeSdkLaneOptionsInput {
  const callback: ReturnType<
    SdkPermissionHandler['createCallback']
  > = async () => ({ behavior: 'deny', message: 'fixture' });
  return {
    assembly,
    authEnv,
    abortController: new AbortController(),
    model: 'sonnet',
    cwd: CWD,
    agentName: 'Reviewer',
    agentId: 'abcdef-run',
    routingId: 'ptah-cli:fixture',
    permissionHandler: {
      getPermissionLevel: jest.fn(() => 'ask' as const),
      createCallback: jest.fn(() => callback),
    },
    logger: createMockLogger() as unknown as Logger,
    processSpawner: { spawn: jest.fn() },
    executable: 'D:/cli/cli.js',
  };
}

function skillOverrides(settings: unknown): Record<string, string> | undefined {
  const parsed = JSON.parse(String(settings)) as {
    skillOverrides?: Record<string, string>;
  };
  return parsed.skillOverrides;
}

function certifiedLaunch(): ClaudeCertifiedLaunchContext {
  const dir = 'D:/accounts/selected';
  const env = {
    PATH: 'D:/bin',
    CLAUDE_CONFIG_DIR: dir,
    CLAUDE_SECURESTORAGE_CONFIG_DIR: dir,
  };
  return {
    executable: {
      command: 'D:/cli/claude.exe',
      prefixArgs: [],
      sdkExecutablePath: 'D:/cli/cli.js',
      version: '2.1.310',
      fingerprint: { size: 1, mtimeMs: 1 },
    },
    env,
    envDigest: certifiedEnvDigest(env),
    cwd: CWD,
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
}

const NAMED_ROUTE = {
  kind: 'named',
  provider: 'claude',
  profileId: 'profile',
  canonicalConfigDir: 'D:/accounts/selected',
  routeFingerprint: 'fingerprint',
  routeRevision: 0,
  authEpoch: 0,
  runId: 'run',
} as ClaudeAccountNamedRoute;

describe('buildClaudeSdkLaneOptions — strict MCP from the gateway (C11)', () => {
  it('runs strict when the assembly says the gateway serves the lane', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(assemblyFor(verifiedPolicy(), [], [], [], true)),
    );
    expect(options.strictMcpConfig).toBe(true);
    expect(options.skills).toBeUndefined();
  });

  it('keeps the lane MCP sources when the gateway does not serve it', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(assemblyFor(verifiedPolicy())),
    );
    expect(options.strictMcpConfig).toBeUndefined();
  });
});

describe('buildClaudeSdkLaneOptions — phase tool profile', () => {
  it('appends phase denials after the preset and drops duplicates and blanks', () => {
    const options = buildClaudeSdkLaneOptions({
      ...laneInput(assemblyFor(verifiedPolicy())),
      phase: {
        toolProfile: {
          disallowedTools: ['Workflow', 'Bash', 'Workflow', '  ', 'Bash'],
        },
      },
    });
    expect(options.disallowedTools).toEqual([...DEFAULT_TOOLS, 'Bash']);
  });

  it('keeps the preset list when the phase denies nothing', () => {
    const bare = buildClaudeSdkLaneOptions(
      laneInput(assemblyFor(verifiedPolicy())),
    );
    const empty = buildClaudeSdkLaneOptions({
      ...laneInput(assemblyFor(verifiedPolicy())),
      phase: { toolProfile: { disallowedTools: [] } },
    });
    expect(empty.disallowedTools).toEqual(bare.disallowedTools);
    expect(empty.disallowedTools).toEqual(DEFAULT_TOOLS);
  });
});

describe('buildClaudeSdkLaneOptions — Claude built-in policy (TASK_2026_853)', () => {
  it('ambient lane: denies the default tools and hides the terminal skills', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(assemblyFor(verifiedPolicy())),
    );
    expect(options.disallowedTools).toEqual(DEFAULT_TOOLS);
    const overrides = skillOverrides(options.settings);
    expect(overrides?.['code-review']).toBe('off');
    expect(overrides?.['keybindings-help']).toBe('off');
    expect(overrides?.['orchestration']).toBe('off');
    expect(options.tools).toEqual({ type: 'preset', preset: 'claude_code' });
  });

  it('carries the user opt-ins: an enabled tool and skill pair loads', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(
        assemblyFor(verifiedPolicy(), ['ReportFindings'], ['code-review']),
      ),
    );
    expect(options.disallowedTools).not.toContain('ReportFindings');
    expect(skillOverrides(options.settings)?.['code-review']).toBeUndefined();
  });

  it('proxied lane: the same tool and skill denials', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(assemblyFor(verifiedPolicy()), {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080',
        ANTHROPIC_AUTH_TOKEN: 'proxy-token',
      }),
    );
    expect(options.disallowedTools).toEqual(DEFAULT_TOOLS);
    expect(skillOverrides(options.settings)?.['init']).toBe('off');
  });

  it('unverified policy: tools denied, skills isolated, no skill override added', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(assemblyFor(unverifiedCapabilityPolicy(CWD, 'fixture'))),
    );
    expect(options.disallowedTools).toEqual(DEFAULT_TOOLS);
    expect(options.skills).toEqual([]);
    expect(options.strictMcpConfig).toBe(true);
    expect(skillOverrides(options.settings)).toBeUndefined();
  });

  it('named lane: certified launch passes with the policy and no credential reaches the settings', () => {
    const launch = certifiedLaunch();
    const input = laneInput(assemblyFor(verifiedPolicy()));
    input.accountRoute = {
      kind: 'named',
      provider: 'claude',
      profileId: 'profile',
      canonicalConfigDir: 'D:/accounts/selected',
      routeFingerprint: 'fingerprint',
      routeRevision: 0,
      authEpoch: 0,
      runId: 'run',
    } as ClaudeAccountNamedRoute;
    input.launch = launch;
    const options = buildClaudeSdkLaneOptions(input);
    expect(options.disallowedTools).toEqual(DEFAULT_TOOLS);
    expect(options.env).toEqual(launch.env);
    expect(String(options.settings)).not.toContain('accounts/selected');
    expect(() =>
      assertCertifiedLaunch(launch, claudeActualLaunch(options), 'final'),
    ).not.toThrow();
  });
});

describe('buildClaudeSdkLaneOptions — account-synced skills (TASK_2026_853 Phase B)', () => {
  const SYNCED = ['anthropic-skills:docs', 'anthropic-skills:pdf'];

  it('ambient lane: qualified synced keys ride the flag tier next to the Phase A denials', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(assemblyFor(verifiedPolicy(), [], [], SYNCED)),
    );
    const overrides = skillOverrides(options.settings);
    for (const id of SYNCED) expect(overrides?.[id]).toBe('off');
    expect(overrides?.['docs']).toBeUndefined();
    expect(overrides?.['pdf']).toBeUndefined();
    expect(overrides?.['code-review']).toBe('off');
    expect(options.disallowedTools).toEqual(DEFAULT_TOOLS);
  });

  it('an opted-in synced skill gets no override', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(
        assemblyFor(verifiedPolicy(), [], ['anthropic-skills:pdf'], SYNCED),
      ),
    );
    const overrides = skillOverrides(options.settings);
    expect(overrides?.['anthropic-skills:pdf']).toBeUndefined();
    expect(overrides?.['anthropic-skills:docs']).toBe('off');
  });

  it('proxied lane: the qualified keys are carried (an unloaded key is ignored)', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(assemblyFor(verifiedPolicy(), [], [], SYNCED), {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080',
        ANTHROPIC_AUTH_TOKEN: 'proxy-token',
      }),
    );
    const overrides = skillOverrides(options.settings);
    for (const id of SYNCED) expect(overrides?.[id]).toBe('off');
    expect(options.disallowedTools).toEqual(DEFAULT_TOOLS);
  });

  it('unverified policy: no synced key, skills isolated', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(
        assemblyFor(unverifiedCapabilityPolicy(CWD, 'fixture'), [], [], SYNCED),
      ),
    );
    expect(options.skills).toEqual([]);
    expect(options.strictMcpConfig).toBe(true);
    expect(skillOverrides(options.settings)).toBeUndefined();
  });

  it('named lane: certified launch still passes with synced denials', () => {
    const launch = certifiedLaunch();
    const input = laneInput(assemblyFor(verifiedPolicy(), [], [], SYNCED));
    input.accountRoute = NAMED_ROUTE;
    input.launch = launch;
    const options = buildClaudeSdkLaneOptions(input);
    for (const id of SYNCED) {
      expect(skillOverrides(options.settings)?.[id]).toBe('off');
    }
    expect(options.env).toEqual(launch.env);
    expect(String(options.settings)).not.toContain('accounts/selected');
    expect(() =>
      assertCertifiedLaunch(launch, claudeActualLaunch(options), 'final'),
    ).not.toThrow();
  });
});

describe('buildClaudeSdkLaneOptions — MCP bearer stays off argv (TASK_2026_2392)', () => {
  const TOKEN = 'lane-sentinel-token';
  const withPtah = (): PtahSpawnAssembly => ({
    ...assemblyFor(verifiedPolicy()),
    mcpServers: {
      ptah: {
        type: 'http',
        url: 'http://localhost:51821/agent/abcdef-run/workspace/w',
        headers: { Authorization: `Bearer ${TOKEN}` },
      },
    },
  });
  const certifiedAt = (version: string): ClaudeCertifiedLaunchContext => {
    const launch = certifiedLaunch();
    return { ...launch, executable: { ...launch.executable, version } };
  };

  it('ambient lane on a supported Claude Code: stdin delivery', () => {
    const input = laneInput(withPtah());
    input.executableVersion = '2.1.333';
    const options = buildClaudeSdkLaneOptions(input);
    expect(options.mcpServersDelivery).toBe('initialize');
    expect(options.env?.['PTAH_MCP_HEADER_0']).toBeUndefined();
  });

  it('ambient lane on an unknown Claude Code: env reference on argv', () => {
    const options = buildClaudeSdkLaneOptions(laneInput(withPtah()));
    expect(options.mcpServersDelivery).toBe('argv');
    expect(JSON.stringify(options.mcpServers)).not.toContain(TOKEN);
    expect(options.env?.['PTAH_MCP_HEADER_0'] === `Bearer ${TOKEN}`).toBe(true);
  });

  it('named lane on a supported Claude Code: stdin delivery, certified env intact', () => {
    const launch = certifiedAt('2.1.333');
    const input = laneInput(withPtah());
    input.accountRoute = NAMED_ROUTE;
    input.launch = launch;
    const options = buildClaudeSdkLaneOptions(input);
    expect(options.mcpServersDelivery).toBe('initialize');
    expect(options.env).toEqual(launch.env);
    expect(() =>
      assertCertifiedLaunch(launch, claudeActualLaunch(options), 'final'),
    ).not.toThrow();
  });

  it('named lane on an older Claude Code: refused, never on argv', () => {
    const input = laneInput(withPtah());
    input.accountRoute = NAMED_ROUTE;
    input.launch = certifiedAt('2.1.310');
    expect(() => buildClaudeSdkLaneOptions(input)).toThrow(
      McpServersDeliveryRefusal,
    );
  });
});

describe('Claude lane permission level binding', () => {
  it.each(['ask', 'yolo', 'plan'] as const)(
    'uses effective auto-edit under global %s',
    (globalLevel) => {
      const createCallback = jest.fn(
        (..._args: Parameters<SdkPermissionHandler['createCallback']>) =>
          async () => ({ behavior: 'allow' as const }),
      );
      const options = resolveClaudeLanePermissionOptions(
        { getPermissionLevel: () => globalLevel, createCallback },
        laneInput(assemblyFor(verifiedPolicy())).logger,
        'ptah-cli:fixture',
        undefined,
        'auto-edit',
      );
      expect(options.permissionMode).toBe('acceptEdits');
      expect(options.allowDangerouslySkipPermissions).toBeUndefined();
      expect(options.canUseTool).toBeDefined();
      expect(createCallback.mock.calls[0]?.[3]?.()).toBe('auto-edit');
    },
  );

  it('a limited auto-edit lane gets default, a plain auto-edit lane keeps acceptEdits', () => {
    const createCallback = jest.fn(
      (..._args: Parameters<SdkPermissionHandler['createCallback']>) =>
        async () => ({ behavior: 'allow' as const }),
    );
    const registerUnattended = jest.fn(() => ({
      routingId: 'claude:own-key',
      denyWindowMs: 0,
    }));
    const resolve = (limited: boolean) =>
      resolveClaudeLanePermissionOptions(
        { getPermissionLevel: () => 'ask', createCallback },
        laneInput(assemblyFor(verifiedPolicy())).logger,
        'ptah-cli:fixture',
        undefined,
        'auto-edit',
        registerUnattended,
        limited,
      );
    expect(resolve(true).permissionMode).toBe('default');
    expect(resolve(true).canUseTool).toBeDefined();
    expect(resolve(false).permissionMode).toBe('acceptEdits');
  });

  it('freezes the level read at start for a limited lane with no lane level', () => {
    let globalLevel: 'ask' | 'yolo' = 'ask';
    const createCallback = jest.fn(
      (..._args: Parameters<SdkPermissionHandler['createCallback']>) =>
        async () => ({ behavior: 'allow' as const }),
    );
    const registerUnattended = jest.fn(() => ({
      routingId: 'claude:own-key',
      denyWindowMs: 0,
    }));
    resolveClaudeLanePermissionOptions(
      { getPermissionLevel: () => globalLevel, createCallback },
      laneInput(assemblyFor(verifiedPolicy())).logger,
      'ptah-cli:fixture',
      undefined,
      undefined,
      registerUnattended,
      true,
    );
    const resolver = createCallback.mock.calls[0]?.[3];
    expect(typeof resolver).toBe('function');
    expect(resolver?.()).toBe('ask');
    globalLevel = 'yolo';
    expect(resolver?.()).toBe('ask');
  });

  it('passes no level resolver for a non-limited lane with no lane level', () => {
    const createCallback = jest.fn(
      (..._args: Parameters<SdkPermissionHandler['createCallback']>) =>
        async () => ({ behavior: 'allow' as const }),
    );
    resolveClaudeLanePermissionOptions(
      { getPermissionLevel: () => 'ask', createCallback },
      laneInput(assemblyFor(verifiedPolicy())).logger,
      'ptah-cli:fixture',
    );
    expect(createCallback.mock.calls[0]?.[3]).toBeUndefined();
  });

  it('uses the unique policy hint for an invalid session without a monitor warning', () => {
    const input = laneInput(assemblyFor(verifiedPolicy()));
    const createCallback = jest.fn(() => async () => ({
      behavior: 'allow' as const,
    }));
    buildClaudeSdkLaneOptions({
      ...input,
      permissionHandler: {
        getPermissionLevel: () => 'auto-edit',
        createCallback,
      },
      parentSessionId: 'invalid',
      resumeSessionId: ' ',
      registerUnattended: () => ({
        routingId: 'claude:unique',
        denyWindowMs: 60_000,
      }),
    });
    expect(createCallback).toHaveBeenCalledWith(
      undefined,
      input.cliAgentResolver,
      undefined,
      undefined,
      'claude:unique',
      undefined,
      undefined,
      false,
    );
    expect(input.logger.info).toHaveBeenCalledWith(
      expect.stringContaining(
        'prompt for up to 60000 ms, then deny without approval (deny earlier if delivery fails)',
      ),
      expect.objectContaining({
        routingHint: 'claude:unique',
        denyWindowMs: 60_000,
      }),
    );
    expect(input.logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('monitor panel'),
      expect.anything(),
    );
  });

  it('registers the certified SDK cwd even when the requested cwd differs', () => {
    const launch = certifiedLaunch();
    const registerUnattended = jest.fn(() => ({
      routingId: 'claude:named',
      denyWindowMs: 60_000,
    }));
    const options = buildClaudeSdkLaneOptions({
      ...laneInput(assemblyFor(verifiedPolicy())),
      accountRoute: NAMED_ROUTE,
      launch,
      cwd: '/requested',
      lanePermissionLevel: 'auto-edit',
      registerUnattended,
    });
    expect(options.cwd).toBe(launch.cwd);
    expect(registerUnattended).toHaveBeenCalledWith(options.cwd);
  });

  it('keeps global behavior when no lane policy is supplied', () => {
    const createCallback = jest.fn(
      (..._args: Parameters<SdkPermissionHandler['createCallback']>) =>
        async () => ({ behavior: 'allow' as const }),
    );
    const options = resolveClaudeLanePermissionOptions(
      { getPermissionLevel: () => 'yolo', createCallback },
      laneInput(assemblyFor(verifiedPolicy())).logger,
      'ptah-cli:fixture',
    );
    expect(options.permissionMode).toBe('bypassPermissions');
    expect(options.allowDangerouslySkipPermissions).toBe(true);
    expect(createCallback).not.toHaveBeenCalled();
  });
});

describe('limited child lane: own policy under its own key', () => {
  const REAL_SESSION_ID = '3f2b7c1e-8a4d-4e6b-9c55-0d1e2f3a4b5c';
  type Level = 'ask' | 'auto-edit' | 'plan';

  function build(
    level: Level,
    owner: { parentSessionId?: string; resumeSessionId?: string },
    extra: Partial<ClaudeSdkLaneOptionsInput> = {},
  ) {
    const input = laneInput(assemblyFor(verifiedPolicy()));
    const createCallback = jest.fn(
      (..._args: Parameters<SdkPermissionHandler['createCallback']>) =>
        async () => ({ behavior: 'allow' as const }),
    );
    const registerUnattended = jest.fn((_cwd: string) => ({
      routingId: 'claude:own-key',
      denyWindowMs: 0,
    }));
    const options = buildClaudeSdkLaneOptions({
      ...input,
      permissionHandler: { getPermissionLevel: () => 'yolo', createCallback },
      lanePermissionLevel: level,
      registerUnattended,
      limitedByChild: true,
      ...owner,
      ...extra,
    });
    return { options, createCallback, registerUnattended };
  }

  it.each(['ask', 'auto-edit', 'plan'] as const)(
    '%s: a spawn with a real parent session id registers and uses its own key',
    (level) => {
      const { options, createCallback, registerUnattended } = build(level, {
        parentSessionId: REAL_SESSION_ID,
      });
      expect(registerUnattended).toHaveBeenCalledTimes(1);
      expect(createCallback.mock.calls[0]?.[0]).toBe(REAL_SESSION_ID);
      expect(createCallback.mock.calls[0]?.[4]).toBe('claude:own-key');
      expect(options.canUseTool).toBeDefined();
      expect(options.settingSources).toEqual(['user']);
    },
  );

  it.each(['ask', 'auto-edit', 'plan'] as const)(
    '%s: a resume with a real session id registers and uses its own key',
    (level) => {
      const { createCallback, registerUnattended } = build(level, {
        resumeSessionId: REAL_SESSION_ID,
      });
      expect(registerUnattended).toHaveBeenCalledTimes(1);
      expect(createCallback.mock.calls[0]?.[4]).toBe('claude:own-key');
    },
  );

  it('a localhost provider keeps no user tier for a limited lane', () => {
    const input = laneInput(assemblyFor(verifiedPolicy()), {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000',
    } as AuthEnv);
    const { options } = build(
      'ask',
      { parentSessionId: REAL_SESSION_ID },
      { authEnv: input.authEnv },
    );
    expect(options.settingSources).toEqual([]);
  });

  it('refuses to start when no policy can be registered', () => {
    expect(() =>
      build(
        'ask',
        { parentSessionId: REAL_SESSION_ID },
        { registerUnattended: undefined },
      ),
    ).toThrow(/own permission policy/);
  });

  it('refuses a lane at yolo and a named account route', () => {
    expect(() => build('ask', {}, { lanePermissionLevel: 'yolo' })).toThrow(
      /own permission policy/,
    );
    expect(() =>
      build(
        'ask',
        {},
        { accountRoute: NAMED_ROUTE, launch: certifiedLaunch() },
      ),
    ).toThrow(/named account route/);
  });

  it('a lane without a limit keeps its present routing and setting sources', () => {
    const input = laneInput(assemblyFor(verifiedPolicy()));
    const createCallback = jest.fn(
      (..._args: Parameters<SdkPermissionHandler['createCallback']>) =>
        async () => ({ behavior: 'allow' as const }),
    );
    const registerUnattended = jest.fn((_cwd: string) => ({
      routingId: 'claude:own-key',
      denyWindowMs: 0,
    }));
    const options = buildClaudeSdkLaneOptions({
      ...input,
      permissionHandler: { getPermissionLevel: () => 'ask', createCallback },
      lanePermissionLevel: 'ask',
      registerUnattended,
      parentSessionId: REAL_SESSION_ID,
    });
    expect(registerUnattended).not.toHaveBeenCalled();
    expect(createCallback.mock.calls[0]?.[4]).toBe(REAL_SESSION_ID);
    expect(options.settingSources).toEqual(['user', 'project', 'local']);
  });
});

const supported = { state: 'supported' as const };
const laneManifest: CliAdapterManifest = {
  messaging: {
    steer: supported,
    interrupt: supported,
    continuation: supported,
    resume: supported,
  },
  roleChannel: 'task-prompt',
  ...PTAH_CLI_PERMISSION_CAPABILITIES,
  limitReader: { state: 'no-reliable-source' },
  mcp: { state: 'unsupported', reason: 'fixture' },
};

describe('Claude lane approval routing and policy translation', () => {
  const owner = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const resume = '11111111-2222-4333-8444-555555555555';

  it.each([
    [resume, owner, owner],
    [resume, undefined, resume],
    [resume, '  ', resume],
    [undefined, owner, owner],
    [undefined, undefined, undefined],
  ])(
    'routes prompts for resume %s and parent %s to %s',
    (resumeSessionId, parentSessionId, expected) => {
      const input = laneInput(assemblyFor(verifiedPolicy()));
      const options = buildClaudeSdkLaneOptions({
        ...input,
        resumeSessionId,
        parentSessionId,
      });
      expect(input.permissionHandler.createCallback).toHaveBeenCalledWith(
        expected,
        undefined,
        undefined,
        undefined,
        expected ?? input.routingId,
        undefined,
        undefined,
        false,
      );
      expect(options.resume).toBe(resumeSessionId);
      expect(options.permissionMode).toBe('default');
    },
  );

  it('skips the callback for a yolo lane with a routable owner', () => {
    const input = laneInput(assemblyFor(verifiedPolicy()));
    const options = buildClaudeSdkLaneOptions({
      ...input,
      parentSessionId: owner,
      resumeSessionId: resume,
      lanePermissionLevel: 'yolo',
    });
    expect(options.permissionMode).toBe('bypassPermissions');
    expect(options.canUseTool).toBeUndefined();
    expect(input.permissionHandler.createCallback).not.toHaveBeenCalled();
  });

  it('applies the parent plan cap through translation to SDK mode and callback level', () => {
    const resolved = resolveCliLanePolicy({
      cli: 'ptah-cli',
      manifest: laneManifest,
      request: { permission: 'auto-edit' },
      saved: {},
      parentLevel: 'plan',
    });
    const translated = translateLaneSpawnPolicy(
      'ptah-cli',
      laneManifest,
      resolved,
    );
    const input = laneInput(assemblyFor(verifiedPolicy()));
    input.permissionHandler.getPermissionLevel = jest.fn(() => 'yolo');
    input.lanePermissionLevel = translated.requested.permission;
    const options = buildClaudeSdkLaneOptions(input);
    expect(resolved.permission).toBe('plan');
    expect(options.permissionMode).toBe('plan');
    expect(options.allowDangerouslySkipPermissions).not.toBe(true);
    expect(input.permissionHandler.createCallback).toHaveBeenCalledWith(
      undefined,
      undefined,
      undefined,
      expect.any(Function),
      'ptah-cli:fixture',
      undefined,
      undefined,
      false,
    );
    const resolver = jest.mocked(input.permissionHandler.createCallback).mock
      .calls[0]?.[3];
    expect(resolver?.()).toBe('plan');
  });

  it('uses the global handler level when no lane level is provided', () => {
    const input = laneInput(assemblyFor(verifiedPolicy()));
    input.permissionHandler.getPermissionLevel = jest.fn(() => 'auto-edit');
    const options = buildClaudeSdkLaneOptions(input);
    expect(options.permissionMode).toBe('acceptEdits');
    expect(input.permissionHandler.createCallback).toHaveBeenCalledWith(
      undefined,
      undefined,
      undefined,
      undefined,
      'ptah-cli:fixture',
      undefined,
      undefined,
      false,
    );
  });

  it('marks lane callbacks as non-bot (isBotSession=false) so a policy store outage does not deny lane calls', () => {
    const input = laneInput(assemblyFor(verifiedPolicy()));
    buildClaudeSdkLaneOptions(input);
    expect(
      jest.mocked(input.permissionHandler.createCallback).mock.calls[0]?.[7],
    ).toBe(false);
  });

  it.each(['plan', 'ask', 'auto-edit'] as const)(
    'keeps translated %s lane below global yolo',
    (permission) => {
      const resolved = resolveCliLanePolicy({
        cli: 'ptah-cli',
        manifest: laneManifest,
        request: { permission },
        saved: {},
      });
      const translated = translateLaneSpawnPolicy(
        'ptah-cli',
        laneManifest,
        resolved,
      );
      const input = laneInput(assemblyFor(verifiedPolicy()));
      input.permissionHandler.getPermissionLevel = jest.fn(() => 'yolo');
      input.lanePermissionLevel = translated.requested.permission;
      const options = buildClaudeSdkLaneOptions(input);
      expect('permissionMode' in translated).toBe(true);
      const expectedMode =
        'permissionMode' in translated ? translated.permissionMode : undefined;
      expect(options.permissionMode).toBe(expectedMode);
      expect(options.permissionMode).not.toBe('bypassPermissions');
      expect(options.allowDangerouslySkipPermissions).not.toBe(true);
    },
  );
});

describe('buildClaudeSdkLaneOptions — lane tool gate (TASK_2026_2297 P4)', () => {
  const paused = () => ({
    actor: 'ptah-budget' as const,
    action: 'asked-handoff' as const,
    reason: 'context-budget' as const,
    nextStep: 'write-notes-and-return' as const,
  });
  const preToolUse = async (
    options: ReturnType<typeof buildClaudeSdkLaneOptions>,
    toolName: string,
  ): Promise<unknown[]> => {
    const results: unknown[] = [];
    for (const matcher of options.hooks?.PreToolUse ?? []) {
      for (const hook of matcher.hooks) {
        results.push(
          await hook(
            {
              hook_event_name: 'PreToolUse',
              tool_name: toolName,
              tool_input: {},
              tool_use_id: 't',
              session_id: 's',
              transcript_path: '/t',
              cwd: CWD,
            } as never,
            't',
            { signal: new AbortController().signal },
          ),
        );
      }
    }
    return results;
  };
  const deniedByPtah = expect.objectContaining({
    hookSpecificOutput: expect.objectContaining({
      permissionDecision: 'deny',
      permissionDecisionReason: expect.stringMatching(
        /^Ptah budget monitor paused new work tools/,
      ),
    }),
  });

  it('adds no hook without a gate', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(assemblyFor(verifiedPolicy())),
    );
    expect(options.hooks?.PreToolUse).toBeUndefined();
  });

  it('ambient ask lane: hook and canUseTool deny new work while paused', async () => {
    const input = laneInput(assemblyFor(verifiedPolicy()));
    input.laneToolGate = paused;
    const options = buildClaudeSdkLaneOptions(input);
    await expect(preToolUse(options, 'Bash')).resolves.toEqual([deniedByPtah]);
    await expect(preToolUse(options, 'Read')).resolves.toEqual([{}]);
    await expect(
      options.canUseTool?.('Bash', {}, {
        signal: new AbortController().signal,
      } as never),
    ).resolves.toMatchObject({ behavior: 'deny', interrupt: false });
  });

  it('yolo lane: bypassPermissions has no canUseTool and the hook still denies', async () => {
    const input = laneInput(assemblyFor(verifiedPolicy()));
    input.permissionHandler.getPermissionLevel = jest.fn(() => 'yolo');
    input.laneToolGate = paused;
    const options = buildClaudeSdkLaneOptions(input);
    expect(options.permissionMode).toBe('bypassPermissions');
    expect(options.canUseTool).toBeUndefined();
    await expect(preToolUse(options, 'Write')).resolves.toEqual([deniedByPtah]);
  });

  it('named lane: the gate does not change the certified launch', async () => {
    const launch = certifiedLaunch();
    const input = laneInput(assemblyFor(verifiedPolicy()));
    input.accountRoute = {
      kind: 'named',
      provider: 'claude',
      profileId: 'profile',
      canonicalConfigDir: 'D:/accounts/selected',
      routeFingerprint: 'fingerprint',
      routeRevision: 0,
      authEpoch: 0,
      runId: 'run',
    } as ClaudeAccountNamedRoute;
    input.launch = launch;
    input.laneToolGate = paused;
    const options = buildClaudeSdkLaneOptions(input);
    expect(() =>
      assertCertifiedLaunch(launch, claudeActualLaunch(options), 'final'),
    ).not.toThrow();
    await expect(preToolUse(options, 'Bash')).resolves.toEqual([deniedByPtah]);
  });
});

describe('buildClaudeSdkLaneOptions — visual reports switch (TASK_2026_2652)', () => {
  it('appends only the assembly prompt, so the switch text never reaches a lane', () => {
    const options = buildClaudeSdkLaneOptions(
      laneInput(assemblyFor(verifiedPolicy())),
    );
    expect(options.systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
      append: 'Role: reviewer',
    });
    const serialized = JSON.stringify(options);
    expect(serialized).not.toContain(
      JSON.stringify(VISUAL_REPORTS_TEXT).slice(1, 60),
    );
    expect(serialized).not.toContain(
      JSON.stringify(VISUAL_REPORTS_TEXT_CODEX).slice(1, 60),
    );
    expect(serialized).not.toContain('# Visual reports');
  });
});
