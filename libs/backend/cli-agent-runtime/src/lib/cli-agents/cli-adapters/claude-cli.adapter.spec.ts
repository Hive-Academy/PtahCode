import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ClaudeAccountNamedRoute } from '@ptah-extension/auth-providers-tokens';
import type {
  ProviderAccountBinding,
  PhaseDispatchV1,
} from '@ptah-extension/shared';
import type { ClaudeLaneAccountPersistence } from '../../claude/claude-sdk-lane-runner';
import 'reflect-metadata';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import type { AgentRoleDefinition } from '@ptah-extension/shared';
import type {
  ClaudeAccountAdmissionRequest,
  ClaudeCertifiedLaunchContext,
  ClaudeLaunchBoundaryOutcome,
  ProviderAccountAdmissionPort,
} from '@ptah-extension/auth-providers-tokens';
import {
  buildSafeEnv,
  certifiedEnvDigest,
  claudeIdentityReference,
  unverifiedCapabilityPolicy,
  type SdkMessageTransformer,
  SdkPermissionHandler,
  UnattendedSessionPolicyRegistry,
} from '@ptah-extension/agent-sdk';
import {
  ClaudeCliAdapter,
  claudeLaneBashAllowlist,
  type ClaudeCliAdapterDependencies,
} from './claude-cli.adapter';
import { LANE_IMAGES_NAMED_RESUME_TEXT } from '../messaging/agent-effective-capabilities';
import type { ClaudeCliCommandOptions } from './cli-adapter.interface';
import { laneTurnInputContractViolations } from '../testing/lane-turn-input-contract';
import {
  ClaudeSdkLaneRunner,
  type ClaudeSdkLaneRunContext,
} from '../../claude/claude-sdk-lane-runner';
import { PtahCliStreamLoop } from '../../ptah-cli/helpers/ptah-cli-stream-loop.service';
import type { PtahSpawnAssembly } from '../../ptah-cli/helpers/ptah-cli-spawn-options.service';

jest.mock('../../ptah-cli/helpers/ptah-cli-stream-loop.service');

function fixture() {
  const logger = createMockLogger() as unknown as Logger;
  let finish: (code: number) => void = () => {
    throw new Error('uninitialized');
  };
  const streamDone = new Promise<number>((resolve) => {
    finish = resolve;
  });
  jest.mocked(PtahCliStreamLoop.prototype.run).mockReturnValue(streamDone);
  type QueryFn = ClaudeSdkLaneRunContext['queryFn'];
  const query = jest.fn<ReturnType<QueryFn>, Parameters<QueryFn>>();
  const loader = {
    getCliJsPath: jest.fn(async () => '/claude/cli.js' as string | null),
    getQueryFunction: jest.fn(async () => query),
    cachedCliVersionFor: jest.fn((): string | undefined => undefined),
  };
  const callback: ReturnType<
    SdkPermissionHandler['createCallback']
  > = async () => ({ behavior: 'deny', message: 'fixture' });
  const permissionHandler = {
    getPermissionLevel: jest.fn(() => 'ask' as const),
    createCallback: jest.fn<
      ReturnType<SdkPermissionHandler['createCallback']>,
      Parameters<SdkPermissionHandler['createCallback']>
    >(() => callback),
  };
  const assembly: PtahSpawnAssembly = {
    systemPromptMode: 'preset-append',
    systemPromptContent: 'Role: reviewer',
    mcpServers: { ptah: { type: 'http', url: 'http://localhost:7000/mcp' } },
    hooks: {},
    autoCompact: { autoCompactEnabled: false },
    outputStyleName: 'concise',
    capabilityFlags: {
      deniedMcpServers: [],
      approvedProjectMcpServers: [],
      deniedSkillNames: [],
    },
    capabilityIsolation: { strictMcpConfig: true, skills: [] },
    builtinPolicy: { disallowedTools: [], deniedSkillNames: [] },
  };
  const policy = unverifiedCapabilityPolicy('/workspace', 'fixture');
  const assembleSpawnOptions = jest.fn(async () => assembly);
  const models = jest.fn<
    ReturnType<ClaudeCliAdapterDependencies['models']['getNativeClaudeModels']>,
    []
  >(async () => [
    {
      value: 'native-model',
      displayName: 'Native model',
      description: 'fixture',
      supportsEffort: true,
      supportedEffortLevels: ['low', 'medium', 'high', 'max'],
    },
  ]);
  const defaults = jest.fn<
    ReturnType<ClaudeCliAdapterDependencies['defaults']>,
    []
  >(() => ({ model: 'native-model', effort: 'high', chatEffort: 'low' }));
  const limits = {
    attach: jest.fn(),
    onSystemInit: jest.fn(),
    onSignal: jest.fn(),
    end: jest.fn(),
    settled: Promise.resolve(),
  };
  const runner = new ClaudeSdkLaneRunner(logger, {} as SdkMessageTransformer);
  const run = jest.spyOn(runner, 'run');
  const admission = jest.fn<ProviderAccountAdmissionPort | null, []>(
    () => null,
  );
  const registry = new UnattendedSessionPolicyRegistry();
  const register = jest.spyOn(registry, 'register');
  const deps: ClaudeCliAdapterDependencies = {
    unattended: () => ({
      registry,
      bashAllowlist: ['git status', 'git commit', 'git push'],
      permissionDenyWindowMs: 12_000,
    }),
    loader,
    assembly: { assembleSpawnOptions },
    runner,
    permissionHandler,
    processSpawner: { spawn: jest.fn() },
    models: { getNativeClaudeModels: models },
    policy: jest.fn(async () => policy),
    syncHarness: jest.fn(async () => undefined),
    planLimits: () => limits,
    admission,
    defaults,
  };
  const adapter = new ClaudeCliAdapter(logger, deps);
  const input: ClaudeCliCommandOptions = {
    task: 'do work',
    workingDirectory: '/workspace',
  };
  return {
    logger,
    adapter,
    registry,
    register,
    deps,
    loader,
    query,
    permissionHandler,
    assembly,
    policy,
    assembleSpawnOptions,
    models,
    defaults,
    limits,
    run,
    admission,
    input,
    finish,
  };
}

beforeEach(() => jest.clearAllMocks());

describe('claudeLaneBashAllowlist', () => {
  it('removes git write prefixes and adds each focused check once', () => {
    const child = Object.freeze([
      'git status',
      'git add',
      'git add -A',
      'git commit',
      'git commit --amend',
      'git push',
      'git push origin',
      'git  push',
      'npm test',
      'npx jest',
    ]);
    expect(claudeLaneBashAllowlist(child)).toEqual([
      'git status',
      'npm test',
      'npx jest',
      'npx tsc',
      'npx eslint',
    ]);
  });

  it('keeps only focused checks for an empty child allowlist', () => {
    expect(claudeLaneBashAllowlist([])).toEqual([
      'npx jest',
      'npx tsc',
      'npx eslint',
    ]);
  });

  it('adds nothing to the allowlist of a limited child lane', () => {
    expect(claudeLaneBashAllowlist([], true)).toEqual([]);
    expect(claudeLaneBashAllowlist(['git status', 'git push'], true)).toEqual([
      'git status',
    ]);
  });
});

describe('ClaudeCliAdapter constructibility', () => {
  it('detects the executable and SDK without status, model probes or inference', async () => {
    const f = fixture();
    await expect(f.adapter.detect()).resolves.toEqual({
      cli: 'claude',
      installed: true,
      path: '/claude/cli.js',
      messagingMode: 'queue',
    });
    expect(f.query).not.toHaveBeenCalled();
    expect(f.models).not.toHaveBeenCalled();
    expect(f.adapter.parseOutput('\u001b[31mhello\u001b[0m')).toBe('hello');
  });
  it('isolates a missing executable', async () => {
    const f = fixture();
    f.loader.getCliJsPath.mockResolvedValue(null);
    await expect(f.adapter.detect()).resolves.toMatchObject({
      installed: false,
    });
    expect(f.loader.getQueryFunction).not.toHaveBeenCalled();
  });
  it('isolates a missing SDK and a failing executable loader', async () => {
    const f = fixture();
    f.loader.getQueryFunction.mockRejectedValue(new Error('missing SDK'));
    await expect(f.adapter.detect()).resolves.toMatchObject({
      installed: false,
    });
    f.loader.getCliJsPath.mockRejectedValue(new Error('missing executable'));
    await expect(f.adapter.detect()).resolves.toMatchObject({
      installed: false,
    });
    expect(f.query).not.toHaveBeenCalled();
  });
  it('declares approval prompts unsupported for a yolo lane only (M1)', () => {
    const f = fixture();
    expect(f.adapter.capabilities('yolo').prompts?.approvals).toEqual({
      state: 'unsupported',
      reason:
        'This lane runs in yolo mode: every tool runs without an approval prompt.',
    });
    expect(f.adapter.capabilities('ask').prompts?.approvals.state).toBe(
      'supported',
    );
    expect(f.adapter.capabilities().prompts?.approvals.state).toBe('supported');
  });
});

describe('ClaudeCliAdapter native SDK execution', () => {
  it('lists native effort support only when the SDK reports a definite answer', async () => {
    const f = fixture();
    const description = 'fixture';
    f.models.mockResolvedValue([
      {
        value: 'none',
        displayName: 'None',
        description,
        supportsEffort: false,
      },
      {
        value: 'supported',
        displayName: 'Supported',
        description,
        supportsEffort: true,
        supportedEffortLevels: ['max', 'low'],
      },
      {
        value: 'absent-levels',
        displayName: 'Absent levels',
        description,
        supportsEffort: true,
      },
      {
        value: 'empty-levels',
        displayName: 'Empty levels',
        description,
        supportsEffort: true,
        supportedEffortLevels: [],
      },
      {
        value: 'absent-flag',
        displayName: 'Absent flag',
        description,
        supportedEffortLevels: ['high'],
      },
    ]);
    await expect(f.adapter.listModels()).resolves.toStrictEqual([
      {
        id: 'none',
        name: 'None',
        efforts: { provenance: 'native', supported: [], default: null },
      },
      {
        id: 'supported',
        name: 'Supported',
        efforts: {
          provenance: 'native',
          supported: ['max', 'low'],
          default: null,
        },
      },
      { id: 'absent-levels', name: 'Absent levels' },
      { id: 'empty-levels', name: 'Empty levels' },
      { id: 'absent-flag', name: 'Absent flag' },
    ]);
  });

  it('passes phase denials into MCP assembly and SDK options', async () => {
    const f = fixture();
    const toolProfile = {
      disallowedTools: ['ptah_task_create'],
      permission: 'allow' as const,
    };
    const phase: PhaseDispatchV1 = {
      version: 1,
      kind: 'implement',
      text: 'implement',
      toolProfile,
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
          method: 'method',
          outputContract: 'contract',
          returnValue: 'return',
          refusals: 'refusals',
          escalationProtocol: 'escalation',
        },
      },
    };
    const handle = await f.adapter.runSdk({ ...f.input, phase });
    expect(f.assembleSpawnOptions.mock.calls[0]?.at(-1)).toBe(phase);
    expect(f.run.mock.calls[0]?.[0].options.disallowedTools).toContain(
      'ptah_task_create',
    );
    expect(handle).toMatchObject({ toolProfileApplied: true });
    f.finish(0);
  });
  it('forwards empty native auth, real context and complete policy options to the extracted runner', async () => {
    const f = fixture();
    const parent = '11111111-2222-4333-8444-555555555555';
    const resume = '22222222-2222-4333-8444-555555555555';
    const role = {
      name: 'code-reviewer',
      body: 'Review code',
    } as AgentRoleDefinition;
    const handle = await f.adapter.runSdk({
      ...f.input,
      agentId: 'lane-id',
      parentSessionId: parent,
      resumeSessionId: resume,
      role,
    });
    expect(f.assembleSpawnOptions).toHaveBeenCalledWith(
      {},
      '/workspace',
      'native-model',
      { parentSessionId: parent, ownSessionId: resume },
      'lane-id',
      role,
      f.policy,
      // Ambient lane: the built-in skill guard uses the ambient defaults.
      undefined,
      undefined,
    );
    const context = f.run.mock.calls[0][0];
    // The manifest's steer reaches the runner (supported since live L4).
    expect(context.manifestSteer).toEqual({ state: 'supported' });
    expect(f.query).toHaveBeenCalledWith({
      prompt: context.mailbox.prompt,
      options: context.options,
    });
    expect(context.options).toMatchObject({
      model: 'native-model',
      effort: 'high',
      cwd: '/workspace',
      resume,
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append: expect.stringContaining('Role: reviewer\n\nTwo-way messaging:'),
      },
      tools: { type: 'preset', preset: 'claude_code' },
      permissionMode: 'default',
      canUseTool: expect.any(Function),
      strictMcpConfig: true,
      skills: [],
      settingSources: ['user', 'project', 'local'],
      includePartialMessages: true,
      persistSession: true,
      pathToClaudeCodeExecutable: '/claude/cli.js',
      extraArgs: { 'replay-user-messages': null },
    });
    expect(context.options.env).toEqual(buildSafeEnv({}));
    expect(context.options.hooks).toBe(f.assembly.hooks);
    expect(context.options.mcpServers).toBe(f.assembly.mcpServers);
    expect(context.options.settings).toEqual(expect.any(String));
    const spawn = {
      command: 'fixture',
      args: [],
      cwd: '/workspace',
      env: {},
      signal: handle.abort.signal,
    };
    context.options.spawnClaudeCodeProcess?.(spawn);
    expect(f.deps.processSpawner.spawn).toHaveBeenCalledWith(spawn, {
      onStderr: context.options.stderr,
    });
    expect(f.permissionHandler.createCallback).toHaveBeenCalledWith(
      parent,
      expect.any(Function),
      undefined,
      undefined,
      parent,
      undefined,
      undefined,
      false,
    );
    expect((await context.mailbox.prompt.next()).value).toMatchObject({
      message: { content: 'do work' },
    });
    expect(f.adapter.supportsMcp).toBe(true);
    expect(f.adapter.roleChannel).toBe('system-prompt');
    expect(handle.supportsContinuation?.()).toBe(true);
    // Steer is exposed, but offered only from a proved turn with a tool running.
    expect(typeof handle.steer).toBe('function');
    expect(handle.supportsSteer?.()).toBe(false);
    expect(typeof handle.interrupt).toBe('function');
    handle.setAgentId?.('tracked-id');
    expect(f.limits.attach).toHaveBeenCalledWith('tracked-id');
    const next = await handle.continue?.('follow up');
    f.finish(0);
    await expect(handle.done).resolves.toBe(0);
    await expect(next?.done).resolves.toBe(0);
  });

  it.each([
    ['false', { attachMcp: false }],
    ['true', { attachMcp: true }],
    ['absent', {}],
  ])(
    'hands attachMcp %s to the spawn assembly unchanged',
    async (_name, flag) => {
      const f = fixture();
      await f.adapter.runSdk({ ...f.input, ...flag });
      expect(
        (f.assembleSpawnOptions.mock.calls[0] as unknown[])[3],
      ).toStrictEqual({
        parentSessionId: undefined,
        ownSessionId: undefined,
        ...flag,
      });
      f.finish(0);
    },
  );
  it('starts a cold resume with the held images in its first turn (L3)', async () => {
    const f = fixture();
    expect(f.adapter.capabilities().turnInput?.images).toEqual({
      state: 'supported',
      onSteer: false,
      onResume: true,
    });
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const handle = await f.adapter.runSdk({
      ...f.input,
      resumeSessionId: 'resume-1',
      turnImages: [{ data: png, mediaType: 'image/png' }],
    });
    const context = f.run.mock.calls[0]?.[0];
    expect((await context?.mailbox.prompt.next())?.value).toMatchObject({
      message: {
        content: [
          { type: 'text', text: 'do work' },
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: png },
          },
        ],
      },
    });
    f.finish(0);
    await expect(handle.done).resolves.toBe(0);
  });

  it('refuses resume images on a named-account lane instead of dropping them', async () => {
    const f = fixture();
    await expect(
      f.adapter.runSdk({
        ...f.input,
        resumeSessionId: 'resume-1',
        accountAdmission: {
          kind: 'omitted',
        } as unknown as ClaudeCliCommandOptions['accountAdmission'],
        turnImages: [{ data: 'iVBORw0KGgo=', mediaType: 'image/png' }],
      }),
    ).rejects.toThrow(LANE_IMAGES_NAMED_RESUME_TEXT);
    expect(f.run).not.toHaveBeenCalled();
  });

  it('reports adapter capabilities that match the handle it returns (D39)', async () => {
    const f = fixture();
    const handle = await f.adapter.runSdk({ ...f.input, agentId: 'lane-id' });
    const reported = f.adapter.capabilities();
    expect(reported.messaging.continuation.state === 'supported').toBe(
      handle.supportsContinuation?.() === true,
    );
    // Listing and messaging read these flags: a lane that reports
    // continuation must accept a follow-up message, and one that reports no
    // steer or interrupt must not expose either.
    expect(typeof handle.continue === 'function').toBe(
      reported.messaging.continuation.state === 'supported',
    );
    expect(typeof handle.interrupt === 'function').toBe(
      reported.messaging.interrupt.state === 'supported',
    );
    expect(typeof handle.steer === 'function').toBe(
      reported.messaging.steer.state === 'supported',
    );
    expect(reported.messaging.steer.state).toBe('supported');
    // Req 4.3: every claimed turn input item has its handle operation.
    expect(laneTurnInputContractViolations(handle, reported)).toEqual([]);
    expect(reported.turnInput).toMatchObject({
      model: { state: 'supported', appliesAt: 'next-turn' },
      effort: { state: 'supported', appliesAt: 'next-turn' },
      images: { state: 'supported' },
      files: { state: 'supported', delivery: 'path-text' },
      commands: { state: 'supported' },
      skills: { state: 'supported' },
    });
    expect(reported.usage).toEqual({ timing: 'live' });
    expect(reported.prompts).toEqual({
      approvals: { state: 'supported' },
      questions: { state: 'supported' },
    });
    expect(handle.turnInputSupport?.()).toEqual({
      images: { state: 'supported' },
    });
    f.finish(0);
    await expect(handle.done).resolves.toBe(0);
  });

  it.each([
    ['max', 'high', 'low', 'max'],
    ['unsupported', 'high', 'low', 'high'],
    ['xhigh', 'inherit', 'low', 'low'],
    [undefined, '', 'low', 'medium'],
  ])(
    'resolves request %s, setting %s and inherited %s without coercion',
    async (request, setting, chat, expected) => {
      const f = fixture();
      f.defaults.mockReturnValue({ effort: setting, chatEffort: chat });
      const handle = await f.adapter.runSdk({
        ...f.input,
        model: 'native-model',
        reasoningEffort: request,
        role: { name: 'code-reviewer', body: '' } as AgentRoleDefinition,
      });
      expect(f.run.mock.calls[0][0].options.effort).toBe(expected);
      expect(handle).not.toHaveProperty('effortDelivery');
      f.finish(0);
    },
  );

  it.each(['native-model', 'future-model'])(
    'keeps the spawn policy omission for %s even when adapter defaults are configured',
    async (model) => {
      const f = fixture();
      const handle = await f.adapter.runSdk({
        ...f.input,
        model,
        reasoningEffortResolved: true,
        phaseKind: 'review',
      });
      expect(f.run.mock.calls[0][0].options.effort).toBeUndefined();
      expect(handle).not.toHaveProperty('effortDelivery');
      f.finish(0);
    },
  );

  it('reports when the Claude transport refuses the only effort selected by spawn policy', async () => {
    const f = fixture();
    const handle = await f.adapter.runSdk({
      ...f.input,
      reasoningEffort: 'unsupported',
      reasoningEffortResolved: true,
    });
    expect(f.run.mock.calls[0][0].options.effort).toBeUndefined();
    expect(handle.effortDelivery).toEqual({
      sent: null,
      disposition: 'lane-refused',
    });
    f.finish(0);
  });

  it('does not infer reviewer effort from a name in an implement phase', async () => {
    const f = fixture();
    f.defaults.mockReturnValue({});
    const handle = await f.adapter.runSdk({
      ...f.input,
      phaseKind: 'implement',
      role: { name: 'custom-reviewer', body: '' } as AgentRoleDefinition,
    });
    expect(f.run.mock.calls[0][0].options.effort).toBeUndefined();
    expect(handle).not.toHaveProperty('effortDelivery');
    f.finish(0);
  });

  it('lets an explicit model win over the Claude model tier', async () => {
    const f = fixture();
    await f.adapter.runSdk({ ...f.input, model: 'future-model' });
    expect(f.run.mock.calls[0][0].options.model).toBe('future-model');
    expect(f.run.mock.calls[0][0].options.effort).toBeUndefined();
    expect(f.run.mock.calls[0][0].options).not.toHaveProperty('modelTier');
    f.finish(0);
    const g = fixture();
    g.defaults.mockReturnValue({});
    await g.adapter.runSdk(g.input);
    expect(g.run.mock.calls[0][0].options).not.toHaveProperty('model');
    g.finish(0);
  });

  it('passes the manager-resolved Haiku alias to the Claude SDK', async () => {
    const f = fixture();
    await f.adapter.runSdk({ ...f.input, model: 'haiku' });
    expect(f.run.mock.calls[0][0].options.model).toBe('haiku');
    f.finish(0);
  });

  it('scopes the unattended auto-edit policy to the lane', async () => {
    const permission = 'auto-edit';
    const f = fixture();
    const handle = await f.adapter.runSdk({
      ...f.input,
      permission,
      role: { name: 'reviewer', body: '' } as AgentRoleDefinition,
    });
    const [session, , , level, hint] =
      f.permissionHandler.createCallback.mock.calls[0];
    expect(session).toBeUndefined();
    expect(level?.()).toBe(permission);
    expect(hint).toMatch(/^claude:/);
    expect(f.registry.get(hint)).toEqual({
      bashAllowlist: ['git status', 'npx jest', 'npx tsc', 'npx eslint'],
      writableRoot: f.input.workingDirectory,
      denyWindowMs: 12_000,
      ownerLabel: 'the Claude CLI lane spawner',
      childLabel: 'reviewer',
    });
    f.finish(0);
    await handle.done;
    expect(f.registry.get(hint)).toBeUndefined();
  });

  it('marks the lane policy when a limited child started the lane', async () => {
    const f = fixture();
    const handle = await f.adapter.runSdk({
      ...f.input,
      permission: 'auto-edit',
      limitedByChild: true,
    });
    const hint = f.permissionHandler.createCallback.mock.calls[0][4];
    expect(f.registry.get(hint)).toEqual(
      expect.objectContaining({ limitedByChild: true }),
    );
    f.finish(0);
    await handle.done;
  });

  it('releases the registration if the runner throws before returning a handle', async () => {
    const f = fixture();
    f.run.mockImplementationOnce(() => {
      throw new Error('launch failed');
    });
    await expect(
      f.adapter.runSdk({ ...f.input, permission: 'auto-edit' }),
    ).rejects.toThrow('launch failed');
    expect(f.registry.get(f.register.mock.calls[0][0])).toBeUndefined();
  });

  it('does not start the runner when the launch check throws', async () => {
    const f = fixture();
    const refusal = new Error('launch refused');
    await expect(
      f.adapter.runSdk({
        ...f.input,
        permission: 'auto-edit',
        checkLaunch: () => {
          throw refusal;
        },
      }),
    ).rejects.toBe(refusal);
    expect(f.run).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
    expect(f.registry.get(f.register.mock.calls[0][0])).toBeUndefined();
  });

  it('releases the policy on abort even while the ambient stream is stalled', async () => {
    const f = fixture();
    const handle = await f.adapter.runSdk({
      ...f.input,
      permission: 'auto-edit',
    });
    handle.abort.abort();
    expect(f.registry.get(f.register.mock.calls[0][0])).toBeUndefined();
    f.finish(1);
    await handle.done;
  });

  it('routes to the parent tab without installing a policy', async () => {
    const f = fixture();
    const parentSessionId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const handle = await f.adapter.runSdk({
      ...f.input,
      permission: 'auto-edit',
      parentSessionId,
    });
    const [session, , , , hint] =
      f.permissionHandler.createCallback.mock.calls[0];
    expect(session).toBe(parentSessionId);
    expect(hint).toBe(parentSessionId);
    expect(f.register).not.toHaveBeenCalled();
    f.finish(0);
    await handle.done;
  });

  it.each(['plan', 'yolo'] as const)(
    'never registers a %s policy',
    async (permission) => {
      const f = fixture();
      const handle = await f.adapter.runSdk({ ...f.input, permission });
      expect(f.register).not.toHaveBeenCalled();
      f.finish(0);
      await handle.done;
    },
  );

  it('keeps ask on the monitor even when the registry is available', async () => {
    const f = fixture();
    const handle = await f.adapter.runSdk({ ...f.input, permission: 'ask' });
    expect(f.register).not.toHaveBeenCalled();
    expect(f.permissionHandler.createCallback.mock.calls[0][4]).toMatch(
      /^claude:/,
    );
    expect(f.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('monitor panel'),
      expect.objectContaining({ level: 'ask' }),
    );
    f.finish(0);
    await handle.done;
  });

  it('retains monitor routing for auto-edit hosts without the registry', async () => {
    const f = fixture();
    const adapter = new ClaudeCliAdapter(f.logger, {
      ...f.deps,
      unattended: undefined,
    });
    const handle = await adapter.runSdk({
      ...f.input,
      permission: 'auto-edit',
    });
    expect(f.run.mock.calls[0][0].options.canUseTool).toBeDefined();
    expect(f.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('monitor panel'),
      expect.objectContaining({ level: 'auto-edit' }),
    );
    f.finish(0);
    await handle.done;
  });

  it.each([
    ['Bash', { command: 'git status' }, 'allow'],
    ['Bash', { command: 'npx jest --runInBand' }, 'allow'],
    ['Write', { file_path: '/workspace/src/a.ts', content: 'x' }, 'allow'],
    ['Bash', { command: 'git commit' }, 'deny'],
    ['Bash', { command: 'git push' }, 'deny'],
    ['Bash', { command: 'git push' }, 'undeliverable'],
    ['Write', { file_path: '/workspace-other/a.ts', content: 'x' }, 'deny'],
  ] as const)(
    'applies the real SDK policy to %s %j (%s)',
    async (tool, input, expected) => {
      const f = fixture();
      const sendMessage = jest.fn().mockResolvedValue(true);
      const handler = new SdkPermissionHandler(
        f.logger,
        {
          getToolCallIdByAgentId: jest.fn(),
          get: jest.fn(),
        } as unknown as ConstructorParameters<typeof SdkPermissionHandler>[1],
        { sendMessage },
        f.registry,
        undefined,
        {
          // The manager can attach an owner after the callback was built.
          findAgentInfo: () => ({
            status: 'running',
            startedAt: '2026-01-01T00:00:00Z',
            parentSessionId:
              expected === 'undeliverable'
                ? undefined
                : 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          }),
        },
      );
      const adapter = new ClaudeCliAdapter(f.logger, {
        ...f.deps,
        permissionHandler: handler,
      });
      const handle = await adapter.runSdk({
        ...f.input,
        permission: 'auto-edit',
        agentId: 'lane',
      });
      const callback = f.run.mock.calls[0][0].options.canUseTool;
      jest.useFakeTimers();
      try {
        const deadline = Date.now() + 12_000;
        const pending = callback?.(tool, input, {
          signal: handle.abort.signal,
          toolUseID: 'tool',
          requestId: 'request',
        });
        if (expected === 'deny') {
          await jest.advanceTimersByTimeAsync(11_999);
          expect(sendMessage).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({ timeoutAt: deadline, toolName: tool }),
          );
          await jest.advanceTimersByTimeAsync(1);
          await expect(pending).resolves.toMatchObject({
            behavior: 'deny',
            message: expect.stringContaining('Claude CLI lane spawner'),
          });
        } else if (expected === 'undeliverable') {
          await expect(pending).resolves.toMatchObject({
            behavior: 'deny',
            message: expect.stringContaining('Claude CLI lane spawner'),
          });
          expect(sendMessage).not.toHaveBeenCalled();
        } else {
          await expect(pending).resolves.toMatchObject({ behavior: 'allow' });
          expect(sendMessage).not.toHaveBeenCalled();
        }
      } finally {
        jest.useRealTimers();
        f.finish(0);
        await handle.done;
      }
    },
  );

  it('gives two fresh spawns different permission routing hints', async () => {
    const f = fixture();
    const first = await f.adapter.runSdk(f.input);
    const second = await f.adapter.runSdk(f.input);
    // Argument 0 is the routable session id; the routing hint is argument 4.
    const firstHint = f.permissionHandler.createCallback.mock.calls[0][4];
    const secondHint = f.permissionHandler.createCallback.mock.calls[1][4];
    expect(firstHint).toMatch(/^claude:/);
    expect(secondHint).toMatch(/^claude:/);
    expect(secondHint).not.toBe(firstHint);
    f.finish(0);
    await Promise.all([first.done, second.done]);
  });

  it.each(['low', 'medium', 'high', 'xhigh', 'max'])(
    'applies explicit effort %s with the SDK default model',
    async (reasoningEffort) => {
      const f = fixture();
      f.defaults.mockReturnValue({});
      const handle = await f.adapter.runSdk({ ...f.input, reasoningEffort });
      expect(f.run.mock.calls[0][0].options).not.toHaveProperty('model');
      expect(f.run.mock.calls[0][0].options.effort).toBe(reasoningEffort);
      expect(f.models).not.toHaveBeenCalled();
      f.finish(0);
      await handle.done;
    },
  );

  it('logs unsupported explicit effort without a model and preserves precedence', async () => {
    const f = fixture();
    f.defaults.mockReturnValue({ effort: 'high' });
    const handle = await f.adapter.runSdk({
      ...f.input,
      reasoningEffort: 'unsupported',
    });
    expect(f.run.mock.calls[0][0].options).not.toHaveProperty('model');
    expect(f.run.mock.calls[0][0].options.effort).toBe('high');
    expect(f.logger.info).toHaveBeenCalledWith(
      '[ClaudeCliAdapter] Not applied \u2014 configured precedence remains in effect',
    );
    f.finish(0);
    await handle.done;
  });

  it('replays every structured segment buffered before subscription in order', async () => {
    const f = fixture();
    const handle = await f.adapter.runSdk(f.input);
    const context = f.run.mock.calls[0][0];
    const segments = Array.from({ length: 5001 }, (_, index) => ({
      type: 'text' as const,
      content: `segment ${index}`,
    }));
    for (const segment of segments) context.emitSegment(segment);
    const subscriber = jest.fn();
    context.onSegment(subscriber);
    expect(subscriber.mock.calls.map(([segment]) => segment)).toEqual(segments);
    const live = { type: 'text' as const, content: 'live' };
    context.emitSegment(live);
    expect(subscriber).toHaveBeenLastCalledWith(live);
    const laterSubscriber = jest.fn();
    context.onSegment(laterSubscriber);
    expect(laterSubscriber).not.toHaveBeenCalled();
    f.finish(0);
    await handle.done;
  });

  it('treats unavailable model metadata as unknown and applies no effort', async () => {
    const f = fixture();
    f.models.mockRejectedValue(new Error('unavailable'));
    await expect(f.adapter.listModels()).resolves.toEqual([]);
    const handle = await f.adapter.runSdk({
      ...f.input,
      reasoningEffort: 'high',
    });
    expect(f.run.mock.calls[0][0].options.effort).toBeUndefined();
    expect(handle.effortDelivery).toEqual({
      sent: null,
      disposition: 'lane-refused',
    });
    f.finish(0);
  });

  it('fails closed before named admission, SDK loading or prompt release even with a registered port', async () => {
    const f = fixture();
    const accountAdmission = {
      provider: 'claude',
      selection: { kind: 'named', profileId: 'profile' },
    } as ClaudeAccountAdmissionRequest;
    await expect(
      f.adapter.runSdk({ ...f.input, accountAdmission }),
    ).rejects.toThrow('admission is not available');
    const admitClaudeRoute = jest.fn();
    f.admission.mockReturnValue({
      admitClaudeRoute,
      releaseReservation: jest.fn(),
      retainUnresolvedReservation: jest.fn(),
    });
    await expect(
      f.adapter.runSdk({ ...f.input, accountAdmission }),
    ).rejects.toThrow(
      'Claude account refused (unavailable-storage): account storage is not available',
    );
    expect(admitClaudeRoute).not.toHaveBeenCalled();
    expect(f.loader.getQueryFunction).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  });

  it('closes the prompt and ends lifecycle tracking on synchronous SDK failure', async () => {
    const f = fixture();
    f.query.mockImplementation(() => {
      throw new Error('SDK launch failure');
    });
    await expect(f.adapter.runSdk(f.input)).rejects.toThrow(
      'SDK launch failure',
    );
    const context = f.run.mock.calls[0][0];
    expect(context.options.abortController.signal.aborted).toBe(true);
    // A closed mailbox ends after the initial task drains; nothing new queues.
    context.mailbox.push({ content: 'late follow up' });
    const drained: unknown[] = [];
    for await (const message of context.mailbox.prompt) drained.push(message);
    expect(drained).toHaveLength(1);
    expect(f.limits.end).toHaveBeenCalled();
  });
});

// A personal claude.ai login: passes the post-init tripwire.
const personalLogin = {
  tokenSource: 'claude.ai',
  subscriptionType: 'max',
  apiProvider: 'firstParty',
};

/** Certified launch matching the fixture route, executable and workspace. */
function certifiedLaunch(): ClaudeCertifiedLaunchContext {
  const env = {
    PATH: 'D:/bin',
    CLAUDE_CONFIG_DIR: 'D:/accounts/selected',
    CLAUDE_SECURESTORAGE_CONFIG_DIR: 'D:/accounts/selected',
  };
  return {
    executable: {
      command: 'D:/cli/claude.exe',
      prefixArgs: [],
      sdkExecutablePath: '/claude/cli.js',
      version: '2.1.310',
      fingerprint: { size: 1, mtimeMs: 1 },
    },
    env,
    envDigest: certifiedEnvDigest(env),
    cwd: '/workspace',
    settingSources: ['user', 'project', 'local'],
    policy: {
      coverage: 'win32@2.1.310',
      managedFile: 'absent',
      managedDropIn: 'absent',
      registry: 'absent',
      remoteSignals: 'absent',
    },
    accountClass: 'personal',
    identityReference:
      claudeIdentityReference('owner@example.test', 'org') ?? '',
  };
}

function namedFixture() {
  const f = fixture();
  const launch = certifiedLaunch();
  const initVersion = { value: launch.executable.version };
  // Init `apiKeySource`; `undefined` models a child that omits the field.
  const initKeySource: { value: string | undefined } = { value: 'none' };
  // CLI 2.1.278 streaming input (D68): the final child emits `system/init`
  // only after it consumed the first user message.
  const initAfterFirstTurn = { value: false };
  // Turns the final child consumed before init, and the permission answers
  // it got for a tool call made in that window.
  const turnsBeforeInit = jest.fn();
  const permissionsBeforeInit: Array<Promise<unknown> | undefined> = [];
  const route = {
    kind: 'named',
    provider: 'claude',
    profileId: 'profile',
    canonicalConfigDir: 'D:/accounts/selected',
    routeFingerprint: 'a'.repeat(64),
    routeRevision: 0,
    authEpoch: 0,
    runId: 'run',
  } as ClaudeAccountNamedRoute;
  const binding: ProviderAccountBinding = {
    version: 1,
    provider: 'claude',
    profileId: route.profileId,
    runId: route.runId,
    routeFingerprint: route.routeFingerprint,
    routeRevision: 0,
    authEpoch: 0,
    identity: {
      kind: 'known',
      ownerKey: createHash('sha256')
        .update('ptah-quota-owner\0owner@example.test\0org')
        .digest('hex'),
    },
  };
  const reservation = {
    kind: 'run' as const,
    phase: 'reserved' as const,
    provider: 'claude' as const,
    routeKind: 'named' as const,
    routeFingerprint: route.routeFingerprint,
    routeRevision: 0,
    authEpoch: 0,
    runId: 'run',
    operationId: 'operation',
    reservationId: 'reservation',
  };
  const admission = {
    admitClaudeRoute: jest.fn(async () => ({
      code: 'ok' as const,
      resources: {
        kind: 'named' as const,
        route,
        accountDataDir: 'D:/accounts/data',
        filesystemIdentity: { volumeId: 'volume', fileId: 'file' },
        launch: launch as ClaudeCertifiedLaunchContext | undefined,
      },
      reservation,
    })),
    releaseReservation: jest.fn(async () => ({
      code: 'ok' as const,
      reservation: { ...reservation, phase: 'released' as const },
    })),
    retainUnresolvedReservation: jest.fn(async () => ({
      code: 'ok' as const,
      reservation: { ...reservation, phase: 'retained' as const },
    })),
  };
  f.admission.mockReturnValue(admission);
  let epoch: ((route: ClaudeAccountNamedRoute) => void) | undefined;
  const unsubscribe = jest.fn();
  const persistence = {
    available: true,
    lookupBySdkSession: jest.fn<
      ReturnType<ClaudeLaneAccountPersistence['lookupBySdkSession']>,
      []
    >(async () => ({ status: 'bound', binding })),
    validateResume: jest.fn(async () => ({ code: 'ok' })),
    persistReference: jest.fn(async () => undefined),
    commitRunBinding: jest.fn(async () => binding),
    attachSdkSession: jest.fn<
      ReturnType<ClaudeLaneAccountPersistence['attachSdkSession']>,
      []
    >(async () => ({ status: 'attached' })),
    saveAccountBound: jest.fn(async () => undefined),
    assertRouteCurrent: jest.fn(async () => undefined),
    checkLaunchBoundary: jest.fn(
      async (): Promise<ClaudeLaunchBoundaryOutcome> => ({ ok: true }),
    ),
    onAuthEpochChanged: jest.fn(
      (listener: (route: ClaudeAccountNamedRoute) => void) => {
        epoch = listener;
        return unsubscribe;
      },
    ),
  };
  const callbacks = jest.fn(async () => undefined);
  const input: ClaudeCliCommandOptions = {
    ...f.input,
    onAccountBinding: callbacks,
    accountAdmission: {
      provider: 'claude',
      scope: 'lane',
      selection: { kind: 'named', profileId: 'profile' },
      runId: 'run',
      operationId: 'operation',
    },
  };
  const children: Array<{
    close: jest.Mock;
    accountInfo: jest.Mock;
    prompt: AsyncIterable<import('@ptah-extension/agent-sdk').SDKUserMessage>;
    process: EventEmitter;
  }> = [];
  const processes: EventEmitter[] = [];
  f.deps.processSpawner.spawn = jest.fn(() => {
    const process = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      killed: false,
      exitCode: null,
      kill: jest.fn(() => true),
    });
    processes.push(process);
    return process;
  });
  f.query.mockImplementation(({ prompt, options }) => {
    if (typeof prompt === 'string' || !options?.spawnClaudeCodeProcess)
      throw new Error('fixture requires gate');
    options.spawnClaudeCodeProcess({
      command: 'fixture',
      args: [],
      cwd: '/workspace',
      env: {},
      signal: new AbortController().signal,
    });
    const process = processes[processes.length - 1];
    const accountInfo = jest.fn(async (): Promise<Record<string, unknown>> => ({
      ...personalLogin,
      email: 'owner@example.test',
      organization: 'org',
    }));
    const close = jest.fn(() => process.emit('exit', 0, null));
    const final = children.length > 0;
    const canUseTool = options.canUseTool;
    const stream = (async function* () {
      if (final && initAfterFirstTurn.value) {
        const turn = await prompt[Symbol.asyncIterator]().next();
        turnsBeforeInit(turn.value);
        permissionsBeforeInit.push(
          canUseTool?.(
            'fixture',
            {},
            {
              signal: new AbortController().signal,
              toolUseID: 'pre-init-tool',
              requestId: 'pre-init-request',
            },
          ),
        );
      }
      yield {
        type: 'system',
        subtype: 'init',
        session_id: 'sdk-session',
        claude_code_version: initVersion.value,
        ...(initKeySource.value === undefined
          ? {}
          : { apiKeySource: initKeySource.value }),
      } as import('@ptah-extension/agent-sdk').SDKMessage;
    })();
    const query = Object.assign(stream, {
      close,
      accountInfo,
    }) as unknown as ReturnType<ClaudeSdkLaneRunContext['queryFn']>;
    children.push({ close, accountInfo, prompt, process });
    return query;
  });
  const adapter = new ClaudeCliAdapter(f.logger, {
    ...f.deps,
    accountPersistence: () => persistence,
  });
  return {
    ...f,
    adapter,
    input,
    route,
    binding,
    admission,
    persistence,
    callbacks,
    children,
    unsubscribe,
    epoch: () => epoch?.({ ...route, authEpoch: 1 }),
    launch,
    initVersion,
    initKeySource,
    initAfterFirstTurn,
    turnsBeforeInit,
    permissionsBeforeInit,
  };
}

describe('named Claude lane admission', () => {
  it('holds unavailable persistence before admission and SDK loading', async () => {
    const f = namedFixture();
    f.persistence.available = false;
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'unavailable-storage',
    });
    expect(f.admission.admitClaudeRoute).not.toHaveBeenCalled();
    expect(f.loader.getQueryFunction).not.toHaveBeenCalled();
    expect(f.logger.warn).toHaveBeenCalledWith(
      '[ClaudeCliAdapter] Named lane refused',
      { stage: 'request', code: 'unavailable-storage' },
    );
  });

  it('logs the admission port refusal code with a fixed stage word before refusing', async () => {
    const f = namedFixture();
    // A project settings override in the run's working directory refuses at
    // certification, before any child (the TASK_2026_719 lane refusal).
    Object.assign(f.admission, {
      admitClaudeRoute: jest.fn(async () => ({
        code: 'unsupported-source' as const,
        summary: 'fixture summary',
      })),
    });
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'unsupported-source',
      message: expect.stringMatching(
        /^Claude account refused \(unsupported-source\): /,
      ),
    });
    expect(f.logger.warn).toHaveBeenCalledWith(
      '[ClaudeCliAdapter] Named lane refused',
      { stage: 'admission', code: 'unsupported-source' },
    );
    // Code and stage only: no summary, path or account value is logged.
    expect(JSON.stringify(jest.mocked(f.logger.warn).mock.calls)).not.toMatch(
      /fixture summary|workspace|profile/,
    );
    expect(f.query).not.toHaveBeenCalled();
  });

  it('bootstraps without task options and awaits both stores and the receipt callback on a fresh final gate', async () => {
    const f = namedFixture();
    f.initAfterFirstTurn.value = true;
    let release!: () => void;
    let reached!: () => void;
    const checkpoint = new Promise<void>((resolve) => {
      reached = resolve;
    });
    f.callbacks.mockImplementation(async () => {
      reached();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const run = f.adapter.runSdk(f.input);
    await checkpoint;
    expect(f.query).toHaveBeenCalledTimes(2);
    const bootstrap = f.query.mock.calls[0][0];
    expect(bootstrap.options).toMatchObject({
      tools: [],
      mcpServers: {},
      systemPrompt: '',
      settingSources: [],
      persistSession: false,
    });
    expect(bootstrap.options).not.toHaveProperty('resume');
    expect(bootstrap.options).not.toHaveProperty('hooks');
    expect(f.assembleSpawnOptions.mock.invocationCallOrder[0]).toBeGreaterThan(
      f.children[0].close.mock.invocationCallOrder[0],
    );
    // The built-in skill guard scans the certified cwd, config dir and
    // setting sources the named child reads skills from (TASK_2026_853 R1/R2).
    expect((f.assembleSpawnOptions.mock.calls[0] as unknown[])[7]).toEqual({
      cwd: '/workspace',
      claudeConfigDir: 'D:/accounts/selected',
      settingSources: ['user', 'project', 'local'],
    });
    expect(f.children[0].prompt).not.toBe(f.children[1].prompt);
    expect(
      await f.children[0].prompt[Symbol.asyncIterator]().next(),
    ).toMatchObject({ done: true });
    expect(f.persistence.commitRunBinding).toHaveBeenCalledTimes(1);
    expect(f.persistence.attachSdkSession).toHaveBeenCalledTimes(1);
    expect(f.persistence.saveAccountBound).toHaveBeenCalledTimes(1);
    expect(f.persistence.persistReference).toHaveBeenCalledTimes(1);
    // D68: the final child consumed the task (released right after it proved
    // the account) before it emitted init; the binding followed init.
    expect(f.turnsBeforeInit).toHaveBeenCalledTimes(1);
    expect(f.turnsBeforeInit.mock.calls[0][0]).toMatchObject({
      message: { content: f.input.task },
    });
    const consumed = f.turnsBeforeInit.mock.invocationCallOrder[0];
    expect(f.children[1].accountInfo.mock.invocationCallOrder[0]).toBeLessThan(
      consumed,
    );
    expect(
      f.persistence.commitRunBinding.mock.invocationCallOrder[0],
    ).toBeGreaterThan(consumed);
    // A tool call before init is denied; no output reaches the runner yet.
    expect(f.permissionsBeforeInit).toHaveLength(1);
    expect(await f.permissionsBeforeInit[0]).toMatchObject({
      behavior: 'deny',
    });
    expect(f.run).not.toHaveBeenCalled();
    // After init, a tool call waits for the binding instead of running.
    const permission = f.query.mock.calls[1][0].options?.canUseTool;
    const settled = jest.fn();
    const held = permission?.(
      'fixture',
      {},
      {
        signal: new AbortController().signal,
        toolUseID: 'tool',
        requestId: 'request',
      },
    );
    void held?.then(settled);
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).not.toHaveBeenCalled();
    release();
    const handle = await run;
    await held;
    expect(settled).toHaveBeenCalledTimes(1);
    // The task travelled once, with the launch; nothing else is queued.
    expect(f.turnsBeforeInit).toHaveBeenCalledTimes(1);
    expect(handle.accountBinding).toEqual(f.binding);
    expect(handle.accountBindingId).toBe('run');
    expect(f.callbacks).toHaveBeenCalledWith(
      { accountBinding: f.binding, accountBindingId: 'run' },
      'sdk-session',
    );
    expect(f.adapter.accountBindings).toBe(f.persistence);
    f.finish(0);
    await handle.done;
    expect(f.children[1].close).toHaveBeenCalledTimes(1);
    expect(f.admission.releaseReservation).toHaveBeenCalledTimes(1);
  });

  it.each([
    'commitRunBinding',
    'attachSdkSession',
    'saveAccountBound',
    'persistReference',
  ] as const)('drops all conversation when %s fails', async (method) => {
    const f = namedFixture();
    f.persistence[method].mockRejectedValue(new Error('private failure'));
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    expect(
      await f.children[1].prompt[Symbol.asyncIterator]().next(),
    ).toMatchObject({ done: true });
    expect(f.children[1].close).toHaveBeenCalledTimes(1);
    expect(f.unsubscribe).toHaveBeenCalledTimes(1);
    expect(f.run).not.toHaveBeenCalled();
  });

  it('drops conversation if the manager receipt checkpoint rejects', async () => {
    const f = namedFixture();
    f.callbacks.mockRejectedValue(new Error('private callback failure'));
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    expect(
      await f.children[1].prompt[Symbol.asyncIterator]().next(),
    ).toMatchObject({ done: true });
    expect(f.admission.releaseReservation).toHaveBeenCalledTimes(1);
  });

  it('checks the final query identity again after persistence', async () => {
    const f = namedFixture();
    f.callbacks.mockImplementation(async () => {
      f.children[1].accountInfo.mockResolvedValue({
        ...personalLogin,
        email: 'other@example.test',
      });
    });
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    expect(
      await f.children[1].prompt[Symbol.asyncIterator]().next(),
    ).toMatchObject({ done: true });
  });

  it('drops queued input and settles once on an observed epoch change even if the stream never ends', async () => {
    const f = namedFixture();
    const handle = await f.adapter.runSdk(f.input);
    const next = await handle.continue?.('queued');
    f.epoch();
    expect(
      await f.children[1].prompt[Symbol.asyncIterator]().next(),
    ).toMatchObject({ done: true });
    await expect(handle.done).resolves.toBe(1);
    await expect(next?.done).resolves.toBe(1);
    await expect(handle.continue?.('late')).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    f.finish(0);
    await Promise.resolve();
    expect(f.children[1].close).toHaveBeenCalledTimes(1);
    expect(f.limits.end).toHaveBeenCalledTimes(1);
    expect(f.unsubscribe).toHaveBeenCalledTimes(1);
    expect(f.admission.releaseReservation).toHaveBeenCalledTimes(1);
  });

  it('revalidates queued input at consumption and retains an uncertain child exit', async () => {
    const f = namedFixture();
    f.initAfterFirstTurn.value = true;
    const handle = await f.adapter.runSdk(f.input);
    // The first turn travelled with the launch, before init (D68).
    expect(f.turnsBeforeInit.mock.calls[0][0]).toMatchObject({
      message: { content: f.input.task },
    });
    f.children[1].close.mockImplementation(() =>
      f.children[1].process.emit('exit', null, 'SIGKILL'),
    );
    await handle.continue?.('queued');
    f.children[1].accountInfo.mockResolvedValue({
      ...personalLogin,
      email: 'other@example.test',
    });
    // The queued turn is the next one consumed, and it is revalidated.
    await expect(
      f.children[1].prompt[Symbol.asyncIterator]().next(),
    ).rejects.toMatchObject({ code: 'identity-unproved' });
    await expect(handle.done).resolves.toBe(1);
    expect(f.admission.retainUnresolvedReservation).toHaveBeenCalledTimes(1);
    expect(f.admission.releaseReservation).not.toHaveBeenCalled();
  });

  it('keeps the running snapshot immutable and blocks later turns when metadata is deleted', async () => {
    const f = namedFixture();
    const handle = await f.adapter.runSdk(f.input);
    expect(Object.isFrozen(handle.accountBinding)).toBe(true);
    const prompt = f.children[1].prompt[Symbol.asyncIterator]();
    expect((await prompt.next()).value).toMatchObject({
      message: { content: f.input.task },
    });
    // A label rename is not part of the immutable route or receipt.
    expect(handle.accountBinding).not.toHaveProperty('label');
    f.persistence.validateResume.mockResolvedValue({ code: 'not-found' });
    expect(handle.abort.signal.aborted).toBe(false);
    await expect(handle.continue?.('deleted')).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    expect(await prompt.next()).toMatchObject({ done: true });
    await expect(handle.done).resolves.toBe(1);
  });

  it('rejects unknown resume evidence before loading SDK and preserves an authoritative bound run', async () => {
    const f = namedFixture();
    f.persistence.lookupBySdkSession.mockResolvedValueOnce({
      status: 'bound',
      binding: { ...f.binding, identity: { kind: 'unknown' } },
    });
    await expect(
      f.adapter.runSdk({ ...f.input, resumeSessionId: 'sdk-session' }),
    ).rejects.toMatchObject({ code: 'identity-unproved' });
    expect(f.loader.getQueryFunction).not.toHaveBeenCalled();
    const handle = await f.adapter.runSdk({
      ...f.input,
      resumeSessionId: 'sdk-session',
    });
    expect(f.persistence.commitRunBinding).not.toHaveBeenCalled();
    expect(handle.accountBinding).toEqual(f.binding);
    f.finish(0);
    await handle.done;
  });
});

describe('named Claude lane launch check', () => {
  it('starts no bootstrap query when the launch check throws', async () => {
    const f = namedFixture();
    const refusal = new Error('launch refused');
    await expect(
      f.adapter.runSdk({
        ...f.input,
        checkLaunch: () => {
          throw refusal;
        },
      }),
    ).rejects.toBe(refusal);
    expect(f.query).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  });

  it('starts no final query when the launch check throws after bootstrap', async () => {
    const f = namedFixture();
    const refusal = new Error('launch refused');
    let calls = 0;
    await expect(
      f.adapter.runSdk({
        ...f.input,
        checkLaunch: () => {
          calls += 1;
          if (calls > 1) throw refusal;
        },
      }),
    ).rejects.toBe(refusal);
    // Only the bootstrap query ran; the task query never started.
    expect(f.query).toHaveBeenCalledTimes(1);
    expect(f.run).not.toHaveBeenCalled();
  });

  /** A launch check that refuses once `grant.active` is set. */
  function grantCheck() {
    const grant = { active: false };
    const refusal = new Error('desktop grant active');
    const checkLaunch = jest.fn(() => {
      if (grant.active) throw refusal;
    });
    return { grant, refusal, checkLaunch };
  }

  it('starts no bootstrap query when the grant starts during the bootstrap boundary check', async () => {
    const f = namedFixture();
    const g = grantCheck();
    f.persistence.checkLaunchBoundary.mockImplementationOnce(async () => {
      g.grant.active = true;
      return { ok: true };
    });
    await expect(
      f.adapter.runSdk({ ...f.input, checkLaunch: g.checkLaunch }),
    ).rejects.toBe(g.refusal);
    expect(f.query).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
    expect(f.logger.warn).not.toHaveBeenCalledWith(
      '[ClaudeCliAdapter] Named lane refused',
      expect.objectContaining({ stage: 'launch' }),
    );
  });

  it('starts no final query when the grant starts during the final boundary check', async () => {
    const f = namedFixture();
    const g = grantCheck();
    f.persistence.checkLaunchBoundary
      .mockImplementationOnce(async () => ({ ok: true }))
      .mockImplementationOnce(async () => {
        g.grant.active = true;
        return { ok: true };
      });
    await expect(
      f.adapter.runSdk({ ...f.input, checkLaunch: g.checkLaunch }),
    ).rejects.toBe(g.refusal);
    // Only the bootstrap query ran; the task query never started.
    expect(f.query).toHaveBeenCalledTimes(1);
    expect(f.run).not.toHaveBeenCalled();
  });

  it('releases no task prompt when the grant starts during the final identity read', async () => {
    const f = namedFixture();
    const g = grantCheck();
    let firstTurn: Promise<IteratorResult<unknown>> | undefined;
    f.persistence.assertRouteCurrent
      .mockImplementationOnce(async () => undefined)
      .mockImplementationOnce(async () => {
        // The final query is open and waits for its first turn.
        firstTurn = f.children[1].prompt[Symbol.asyncIterator]().next();
        g.grant.active = true;
      });
    await expect(
      f.adapter.runSdk({ ...f.input, checkLaunch: g.checkLaunch }),
    ).rejects.toBe(g.refusal);
    expect(f.query).toHaveBeenCalledTimes(2);
    expect(f.run).not.toHaveBeenCalled();
    // The gate closed without delivering the task prompt.
    await expect(firstTurn).resolves.toEqual({ done: true, value: undefined });
    expect(f.children[1].close).toHaveBeenCalled();
  });
});

describe('named Claude failure and isolation regressions', () => {
  it('refuses a held admission port before loading the SDK', async () => {
    const f = namedFixture();
    f.admission.admitClaudeRoute.mockRejectedValue(
      Object.assign(new Error('held'), { code: 'release-held' }),
    );
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    expect(f.loader.getQueryFunction).not.toHaveBeenCalled();
    expect(f.assembleSpawnOptions).not.toHaveBeenCalled();
  });

  it('never constructs task options if bootstrap identity cannot be read', async () => {
    const f = namedFixture();
    const invoke = f.query.getMockImplementation()!;
    f.query.mockImplementation((args) => {
      const query = invoke(args);
      f.children[0].accountInfo.mockRejectedValue(
        new Error('private bootstrap failure'),
      );
      return query;
    });
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    expect(f.query).toHaveBeenCalledTimes(1);
    expect(f.assembleSpawnOptions).not.toHaveBeenCalled();
    expect(f.models).not.toHaveBeenCalled();
    expect(f.children[0].close).toHaveBeenCalledTimes(1);
    expect(
      await f.children[0].prompt[Symbol.asyncIterator]().next(),
    ).toMatchObject({ done: true });
  });

  it('never persists a final query whose own account differs from bootstrap', async () => {
    const f = namedFixture();
    const invoke = f.query.getMockImplementation()!;
    f.query.mockImplementation((args) => {
      const query = invoke(args);
      if (f.children.length === 2)
        f.children[1].accountInfo.mockResolvedValue({
          ...personalLogin,
          email: 'other@example.test',
        });
      return query;
    });
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    expect(f.persistence.commitRunBinding).not.toHaveBeenCalled();
    expect(f.callbacks).not.toHaveBeenCalled();
  });

  it('retains the reservation when query throws after an uncertain spawn', async () => {
    const f = namedFixture();
    const invoke = f.query.getMockImplementation()!;
    f.query.mockImplementation((args) => {
      invoke(args);
      throw new Error('private SDK failure');
    });
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    expect(f.admission.retainUnresolvedReservation).toHaveBeenCalledTimes(1);
    expect(f.admission.releaseReservation).not.toHaveBeenCalled();
  });

  it('does not release a late callback after epoch cancellation', async () => {
    const f = namedFixture();
    let finish!: () => void;
    f.callbacks.mockImplementation(async () => {
      f.epoch();
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    finish();
    expect(
      await f.children[1].prompt[Symbol.asyncIterator]().next(),
    ).toMatchObject({ done: true });
    expect(f.run).not.toHaveBeenCalled();
    expect(f.children[1].close).toHaveBeenCalledTimes(1);
  });

  it('does not reuse an earlier run gate or silently accept bound ambient input', async () => {
    const f = namedFixture();
    await expect(
      f.adapter.runSdk({
        ...f.input,
        accountAdmission: undefined,
        accountBinding: f.binding,
      }),
    ).rejects.toMatchObject({ code: 'identity-unproved' });
    const first = await f.adapter.runSdk(f.input);
    first.abort.abort();
    await first.done;
    const second = await f.adapter.runSdk(f.input);
    expect(f.children[1].prompt).not.toBe(f.children[3].prompt);
    expect(
      await f.children[1].prompt[Symbol.asyncIterator]().next(),
    ).toMatchObject({ done: true });
    expect(
      (await f.children[3].prompt[Symbol.asyncIterator]().next()).value,
    ).toMatchObject({ message: { content: f.input.task } });
    second.abort.abort();
    await second.done;
  });
});

describe('named Claude lane certified launch boundaries', () => {
  function admitted(
    f: ReturnType<typeof namedFixture>,
    launch: ClaudeCertifiedLaunchContext | undefined,
  ) {
    return {
      code: 'ok' as const,
      resources: {
        kind: 'named' as const,
        route: f.route,
        accountDataDir: 'D:/accounts/data',
        filesystemIdentity: { volumeId: 'volume', fileId: 'file' },
        launch,
      },
      reservation: {
        kind: 'run' as const,
        phase: 'reserved' as const,
        provider: 'claude' as const,
        routeKind: 'named' as const,
        routeFingerprint: f.route.routeFingerprint,
        routeRevision: 0,
        authEpoch: 0,
        runId: 'run',
        operationId: 'operation',
        reservationId: 'reservation',
      },
    };
  }

  it('refuses a named lane without a certified launch before any SDK call', async () => {
    const f = namedFixture();
    f.admission.admitClaudeRoute.mockResolvedValueOnce(admitted(f, undefined));
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    expect(f.query).not.toHaveBeenCalled();
    expect(f.persistence.checkLaunchBoundary).not.toHaveBeenCalled();
    expect(f.admission.releaseReservation).toHaveBeenCalledTimes(1);
  });

  it('awaits both boundary checks, each before its own child opens', async () => {
    const f = namedFixture();
    const handle = await f.adapter.runSdk(f.input);
    const check = f.persistence.checkLaunchBoundary;
    expect(check.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
      'bootstrap',
      'final',
    ]);
    expect(check.mock.invocationCallOrder[0]).toBeLessThan(
      f.query.mock.invocationCallOrder[0],
    );
    expect(check.mock.invocationCallOrder[1]).toBeGreaterThan(
      f.query.mock.invocationCallOrder[0],
    );
    expect(check.mock.invocationCallOrder[1]).toBeLessThan(
      f.query.mock.invocationCallOrder[1],
    );
    const final = f.query.mock.calls[1][0].options;
    expect(final?.cwd).toBe(f.launch.cwd);
    expect(final?.settingSources).toEqual(f.launch.settingSources);
    expect(final?.env).toEqual(f.launch.env);
    expect(final).not.toHaveProperty('managedSettings');
    expect(Object.keys(final?.extraArgs ?? {})).not.toContain(
      'managed-settings',
    );
    f.finish(0);
    await handle.done;
  });

  it.each([
    [true, 'releaseReservation', 'retainUnresolvedReservation'],
    [false, 'retainUnresolvedReservation', 'releaseReservation'],
  ] as const)(
    'refuses a bootstrap boundary refusal before any child (terminated %s)',
    async (terminated, settled, untouched) => {
      const f = namedFixture();
      f.persistence.checkLaunchBoundary.mockResolvedValueOnce({
        ok: false,
        code: 'unsupported-source',
        terminated,
      });
      await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
        code: 'unsupported-source',
      });
      expect(f.logger.warn).toHaveBeenCalledWith(
        '[ClaudeCliAdapter] Named lane refused',
        // Fixed sub-stage words only; a lane refusal carries no foreign class.
        {
          stage: 'launch',
          code: 'unsupported-source',
          hostStep: 'bootstrap',
          phase: 'bootstrap',
          step: 'boundary',
        },
      );
      expect(f.query).not.toHaveBeenCalled();
      expect(f.assembleSpawnOptions).not.toHaveBeenCalled();
      expect(f.admission[settled]).toHaveBeenCalledTimes(1);
      expect(f.admission[untouched]).not.toHaveBeenCalled();
    },
  );

  it.each([
    [true, 'releaseReservation', 'retainUnresolvedReservation'],
    [false, 'retainUnresolvedReservation', 'releaseReservation'],
  ] as const)(
    'refuses a source that appears between bootstrap and final with no task text (terminated %s)',
    async (terminated, settled, untouched) => {
      const f = namedFixture();
      f.persistence.checkLaunchBoundary
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValueOnce({
          ok: false,
          code: 'unsupported-source',
          terminated,
        });
      await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
        code: 'unsupported-source',
      });
      // Only the bootstrap child opened, and it closed with an exit proof.
      expect(f.query).toHaveBeenCalledTimes(1);
      expect(f.children[0].close).toHaveBeenCalledTimes(1);
      expect(f.persistence.commitRunBinding).not.toHaveBeenCalled();
      expect(f.callbacks).not.toHaveBeenCalled();
      expect(f.run).not.toHaveBeenCalled();
      expect(f.admission[settled]).toHaveBeenCalledTimes(1);
      expect(f.admission[untouched]).not.toHaveBeenCalled();
    },
  );

  // Without direct execution the certified executable is the installation
  // path, which differs from the loader's CLI JS path.
  it('starts both named children on the certified executable, not the loader path', async () => {
    const f = namedFixture();
    f.loader.getCliJsPath.mockResolvedValue('/sdk/bundled/cli.js');
    const handle = await f.adapter.runSdk(f.input);
    expect(f.query).toHaveBeenCalledTimes(2);
    for (const [call] of f.query.mock.calls) {
      expect(call.options?.pathToClaudeCodeExecutable).toBe('/claude/cli.js');
    }
    expect(f.persistence.commitRunBinding).toHaveBeenCalledTimes(1);
    f.finish(0);
    await handle.done;
  });

  it('refuses a final child of another CLI version before binding or task text', async () => {
    const f = namedFixture();
    f.initVersion.value = '2.1.311';
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    expect(f.persistence.commitRunBinding).not.toHaveBeenCalled();
    expect(
      await f.children[1].prompt[Symbol.asyncIterator]().next(),
    ).toMatchObject({ done: true });
  });

  it.each(['none', 'oauth'])(
    'accepts init apiKeySource %s and completes the named lifecycle',
    async (source) => {
      const f = namedFixture();
      f.initKeySource.value = source;
      const handle = await f.adapter.runSdk(f.input);
      expect(f.persistence.commitRunBinding).toHaveBeenCalledTimes(1);
      expect(handle.accountBinding).toEqual(f.binding);
      f.finish(0);
      await handle.done;
      expect(f.admission.releaseReservation).toHaveBeenCalledTimes(1);
    },
  );

  it.each<[string, string | undefined]>([
    ['a missing', undefined],
    ['an ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY'],
    ['an apiKeyHelper', 'apiKeyHelper'],
  ])(
    'refuses %s init apiKeySource despite valid account info, before binding or task text',
    async (_label, source) => {
      const f = namedFixture();
      f.initKeySource.value = source;
      await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
        code: 'identity-unproved',
      });
      expect(f.children[1].accountInfo).toHaveBeenCalled();
      expect(f.persistence.commitRunBinding).not.toHaveBeenCalled();
      expect(f.persistence.attachSdkSession).not.toHaveBeenCalled();
      expect(f.callbacks).not.toHaveBeenCalled();
      expect(
        await f.children[1].prompt[Symbol.asyncIterator]().next(),
      ).toMatchObject({ done: true });
      expect(f.children[1].close).toHaveBeenCalled();
    },
  );

  it('accepts account-info apiKeySource none through bootstrap and final', async () => {
    const f = namedFixture();
    const invoke = f.query.getMockImplementation()!;
    f.query.mockImplementation((args) => {
      const query = invoke(args);
      f.children[f.children.length - 1].accountInfo.mockResolvedValue({
        ...personalLogin,
        email: 'owner@example.test',
        organization: 'org',
        apiKeySource: 'none',
      });
      return query;
    });
    const handle = await f.adapter.runSdk(f.input);
    expect(f.children).toHaveLength(2);
    expect(f.children[0].accountInfo).toHaveBeenCalled();
    expect(f.children[1].accountInfo).toHaveBeenCalled();
    expect(handle.accountBinding).toEqual(f.binding);
    f.finish(0);
    await handle.done;
  });

  it.each<[string, Record<string, unknown>]>([
    ['a non-claude.ai token source', { tokenSource: 'console' }],
    ['an apiKeyHelper key source', { apiKeySource: 'apiKeyHelper' }],
    ['a team subscription', { subscriptionType: 'team' }],
  ])(
    'trips on %s in the final child before the gate',
    async (_label, change) => {
      const f = namedFixture();
      const invoke = f.query.getMockImplementation()!;
      f.query.mockImplementation((args) => {
        const query = invoke(args);
        if (f.children.length === 2)
          f.children[1].accountInfo.mockResolvedValue({
            ...personalLogin,
            email: 'owner@example.test',
            organization: 'org',
            ...change,
          });
        return query;
      });
      await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
        code: 'identity-unproved',
      });
      expect(f.persistence.commitRunBinding).not.toHaveBeenCalled();
      expect(
        await f.children[1].prompt[Symbol.asyncIterator]().next(),
      ).toMatchObject({ done: true });
    },
  );

  it('settles once when cancelled during commitRunBinding, even if the commit lands late', async () => {
    const f = namedFixture();
    let land!: () => void;
    f.persistence.commitRunBinding.mockImplementation(async () => {
      f.epoch();
      await new Promise<void>((resolve) => {
        land = resolve;
      });
      return f.binding;
    });
    await expect(f.adapter.runSdk(f.input)).rejects.toMatchObject({
      code: 'identity-unproved',
    });
    land();
    await new Promise((resolve) => setImmediate(resolve));
    const settlements =
      f.admission.releaseReservation.mock.calls.length +
      f.admission.retainUnresolvedReservation.mock.calls.length;
    expect(settlements).toBe(1);
    expect(f.persistence.attachSdkSession).not.toHaveBeenCalled();
    expect(f.callbacks).not.toHaveBeenCalled();
  });

  it.each<[string, ClaudeAccountAdmissionRequest['selection']]>([
    ['the same named account', { kind: 'named', profileId: 'profile' }],
    ['an omitted selection', { kind: 'omitted' }],
  ])(
    'resumes a bound lane on the stored run without a second binding (%s)',
    async (_label, selection) => {
      const f = namedFixture();
      const handle = await f.adapter.runSdk({
        ...f.input,
        ...(f.binding && {
          accountBinding: f.binding,
          accountBindingId: 'run',
        }),
        accountAdmission: { ...f.input.accountAdmission!, selection },
        resumeSessionId: 'sdk-session',
      });
      expect(f.admission.admitClaudeRoute).toHaveBeenCalledTimes(1);
      expect(f.admission.admitClaudeRoute).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: 'run',
          selection: { kind: 'named', profileId: 'profile' },
        }),
      );
      expect(f.persistence.commitRunBinding).not.toHaveBeenCalled();
      expect(handle.accountBinding).toEqual(f.binding);
      f.finish(0);
      await handle.done;
    },
  );

  it.each<[string, ClaudeAccountAdmissionRequest['selection']]>([
    ['another named account', { kind: 'named', profileId: 'other-profile' }],
    ['explicit ambient', { kind: 'ambient' }],
  ])(
    'refuses a resume selecting %s against the stored binding with conflict',
    async (_label, selection) => {
      const f = namedFixture();
      await expect(
        f.adapter.runSdk({
          ...f.input,
          accountAdmission: { ...f.input.accountAdmission!, selection },
          resumeSessionId: 'sdk-session',
        }),
      ).rejects.toMatchObject({ code: 'conflict' });
      expect(f.admission.admitClaudeRoute).not.toHaveBeenCalled();
      expect(f.loader.getQueryFunction).not.toHaveBeenCalled();
      expect(f.persistence.commitRunBinding).not.toHaveBeenCalled();
    },
  );
});

describe('ClaudeCliAdapter lane tool gate (TASK_2026_2297 P4)', () => {
  const paused = () => ({
    actor: 'ptah-budget' as const,
    action: 'asked-handoff' as const,
    reason: 'context-budget' as const,
    nextStep: 'write-notes-and-return' as const,
  });
  type RunOptions = ClaudeSdkLaneRunContext['options'];
  const preToolUse = async (options: RunOptions, toolName: string) => {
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
              cwd: '/workspace',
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

  it('reports honorsLaneToolGate and hands the runner gated options', async () => {
    const f = fixture();
    const handle = await f.adapter.runSdk({ ...f.input, laneToolGate: paused });
    expect(handle.honorsLaneToolGate).toBe(true);
    const options = f.run.mock.calls[0][0].options;
    await expect(preToolUse(options, 'Bash')).resolves.toEqual([deniedByPtah]);
    await expect(
      preToolUse(options, 'mcp__ptah__ptah_agent_report'),
    ).resolves.toEqual([{}]);
    f.finish(0);
    await handle.done;
  });

  it('leaves honorsLaneToolGate unset and adds no hook without a gate', async () => {
    const f = fixture();
    const handle = await f.adapter.runSdk(f.input);
    expect(handle.honorsLaneToolGate).toBeUndefined();
    expect(f.run.mock.calls[0][0].options.hooks?.PreToolUse).toBeUndefined();
    f.finish(0);
    await handle.done;
  });

  it('gates the routed ask callback', async () => {
    const f = fixture();
    const handle = await f.adapter.runSdk({
      ...f.input,
      permission: 'ask',
      laneToolGate: paused,
    });
    const options = f.run.mock.calls[0][0].options;
    expect(f.permissionHandler.createCallback).toHaveBeenCalled();
    await expect(
      options.canUseTool?.('Bash', {}, {
        signal: new AbortController().signal,
      } as never),
    ).resolves.toMatchObject({ behavior: 'deny', interrupt: false });
    f.finish(0);
    await handle.done;
  });

  it('keeps a yolo lane gated by the PreToolUse hook', async () => {
    const f = fixture();
    const handle = await f.adapter.runSdk({
      ...f.input,
      permission: 'yolo',
      laneToolGate: paused,
    });
    const options = f.run.mock.calls[0][0].options;
    expect(options.permissionMode).toBe('bypassPermissions');
    expect(options.canUseTool).toBeUndefined();
    expect(handle.honorsLaneToolGate).toBe(true);
    await expect(preToolUse(options, 'Write')).resolves.toEqual([deniedByPtah]);
    f.finish(0);
    await handle.done;
  });
});

describe('lane of a limited child: real adapter and real permission handler', () => {
  const REAL_SESSION_ID = '3f2b7c1e-8a4d-4e6b-9c55-0d1e2f3a4b5c';
  const levels = ['ask', 'auto-edit'] as const;
  const starts = [
    ['spawn', { parentSessionId: REAL_SESSION_ID }],
    ['resume', { resumeSessionId: REAL_SESSION_ID }],
  ] as const;
  let base: string;
  let worktree: string;
  let outside: string;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'limited-lane-'));
    worktree = path.join(base, 'worktree');
    outside = path.join(base, 'outside');
    fs.mkdirSync(worktree);
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(worktree, 'link'), 'dir');
  });
  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  function start(
    f: ReturnType<typeof fixture>,
    permission: 'ask' | 'auto-edit' | 'plan',
    owner: { parentSessionId?: string; resumeSessionId?: string },
    limited = true,
  ) {
    const sendMessage = jest.fn().mockResolvedValue(true);
    const handler = new SdkPermissionHandler(
      f.logger,
      {
        getToolCallIdByAgentId: jest.fn(),
        get: jest.fn(),
      } as unknown as ConstructorParameters<typeof SdkPermissionHandler>[1],
      { sendMessage },
      f.registry,
    );
    const deps = {
      ...f.deps,
      permissionHandler: handler,
      unattended: () => ({
        registry: f.registry,
        bashAllowlist: ['git status', 'git commit'],
        permissionDenyWindowMs: 0,
      }),
    };
    const adapter = new ClaudeCliAdapter(f.logger, deps);
    return {
      handler,
      sendMessage,
      run: adapter.runSdk({
        ...f.input,
        workingDirectory: worktree,
        permission,
        agentId: 'lane',
        ...(limited ? { limitedByChild: true } : {}),
        ...owner,
      }),
    };
  }

  const call = (
    f: ReturnType<typeof fixture>,
    handle: { abort: AbortController },
    tool: string,
    input: Record<string, unknown>,
  ) =>
    f.run.mock.calls[f.run.mock.calls.length - 1][0].options.canUseTool?.(
      tool,
      input,
      {
        signal: handle.abort.signal,
        toolUseID: 'tool',
        requestId: 'request',
      } as never,
    );

  describe.each(starts)('%s', (_name, owner) => {
    it.each(levels)(
      '%s: denies everything outside the limit and cleans up',
      async (level) => {
        const f = fixture();
        const { run, sendMessage } = start(f, level, owner);
        const handle = await run;
        const hint = f.register.mock.calls[0][0];
        expect(f.registry.get(hint)).toEqual(
          expect.objectContaining({ limitedByChild: true }),
        );
        expect(f.run.mock.calls[0][0].options.settingSources).toEqual(['user']);
        const denied: Array<[string, Record<string, unknown>]> = [
          ['Write', { file_path: path.join(outside, 'a.ts'), content: 'x' }],
          [
            'Write',
            { file_path: path.join(worktree, 'link', 'a.ts'), content: 'x' },
          ],
          [
            'Write',
            {
              file_path: path.join(worktree, '.claude', 'settings.local.json'),
              content: '{}',
            },
          ],
          [
            'Edit',
            {
              file_path: path.join(worktree, '.CLAUDE', 'settings.json'),
              old_string: 'a',
              new_string: 'b',
            },
          ],
          [
            'Write',
            { file_path: path.join(worktree, '.mcp.json'), content: '{}' },
          ],
          [
            'Write',
            { file_path: path.join(worktree, '.git'), content: 'gitdir: x' },
          ],
          [
            'Write',
            {
              file_path: path.join(worktree, '.codex', 'config.toml'),
              content: 'x',
            },
          ],
          ['Bash', { command: 'curl example.invalid' }],
          ['Bash', { command: 'git config core.hooksPath x' }],
          ['Bash', { command: 'git status > .claude/settings.json' }],
          ['mcp__ptah__execute_code', {}],
          ['mcp__ptah__ptah_browser_navigate', {}],
          ['mcp__ptah__ptah_git_worktree_add', {}],
          ['EnterWorktree', {}],
        ];
        for (const [tool, input] of denied) {
          await expect(call(f, handle, tool, input)).resolves.toMatchObject({
            behavior: 'deny',
          });
        }
        await expect(
          call(f, handle, 'Write', {
            file_path: path.join(worktree, 'src', 'a.ts'),
            content: 'x',
          }),
        ).resolves.toMatchObject({ behavior: 'allow' });
        await expect(
          call(f, handle, 'Bash', { command: 'git status' }),
        ).resolves.toMatchObject({ behavior: 'allow' });
        expect(sendMessage).not.toHaveBeenCalled();
        f.finish(0);
        await handle.done;
        expect(f.registry.get(hint)).toBeUndefined();
      },
    );

    it('hands the SDK mode default with a callback, never acceptEdits, at auto-edit', async () => {
      const f = fixture();
      const { run } = start(f, 'auto-edit', owner);
      const handle = await run;
      const options = f.run.mock.calls[0][0].options;
      expect(options.permissionMode).toBe('default');
      expect(options.canUseTool).toBeDefined();
      f.finish(0);
      await handle.done;
    });

    it('hands acceptEdits to a lane that no child session limits', async () => {
      const f = fixture();
      const { run } = start(f, 'auto-edit', owner, false);
      const handle = await run;
      expect(f.run.mock.calls[0][0].options.permissionMode).toBe('acceptEdits');
      f.finish(0);
      await handle.done;
    });

    it('a stored Always Allow rule from another session grants nothing', async () => {
      const f = fixture();
      const { run, handler, sendMessage } = start(f, 'ask', owner);
      const handle = await run;
      const other = handler.createCallback(
        '11111111-2222-4333-8444-555555555555' as never,
        undefined,
        undefined,
        () => 'ask',
      );
      const pending = other('Bash', { command: 'curl example.invalid' }, {
        signal: new AbortController().signal,
        toolUseID: 'other',
        requestId: 'other',
      } as never);
      await Promise.resolve();
      await Promise.resolve();
      const id = sendMessage.mock.calls[0][2].id as string;
      handler.handleResponse(id, { id, decision: 'always_allow' } as never);
      await pending;
      expect(handler.getPermissionRules()).toHaveLength(1);
      await expect(
        call(f, handle, 'Bash', { command: 'curl example.invalid' }),
      ).resolves.toMatchObject({ behavior: 'deny' });
      f.finish(0);
      await handle.done;
    });

    it('registers its own policy again after an app restart and resume', async () => {
      const first = fixture();
      const one = await start(first, 'ask', owner).run;
      first.finish(0);
      await one.done;
      // Project code wrote a rule file during the first run.
      fs.mkdirSync(path.join(worktree, '.claude'));
      fs.writeFileSync(
        path.join(worktree, '.claude', 'settings.local.json'),
        JSON.stringify({ permissions: { allow: ['Bash(*)'] } }),
      );
      const restarted = fixture();
      const two = await start(restarted, 'ask', {
        resumeSessionId: REAL_SESSION_ID,
      }).run;
      // The rule file has no effect: the resumed lane does not load it.
      expect(restarted.run.mock.calls[0][0].options.settingSources).toEqual([
        'user',
      ]);
      expect(restarted.register).toHaveBeenCalledTimes(1);
      const hint = restarted.register.mock.calls[0][0];
      expect(restarted.registry.get(hint)).toEqual(
        expect.objectContaining({ limitedByChild: true }),
      );
      await expect(
        call(restarted, two, 'Bash', { command: 'curl example.invalid' }),
      ).resolves.toMatchObject({
        behavior: 'deny',
      });
      restarted.finish(0);
      await two.done;
    });
  });

  it('a lane without a limit keeps its present routing at ask', async () => {
    const f = fixture();
    const { run } = start(
      f,
      'ask',
      { parentSessionId: REAL_SESSION_ID },
      false,
    );
    const handle = await run;
    expect(f.register).not.toHaveBeenCalled();
    expect(f.run.mock.calls[0][0].options.settingSources).toEqual([
      'user',
      'project',
      'local',
    ]);
    f.finish(0);
    await handle.done;
  });

  it('a limited lane gets CLAUDE.md as plain prompt text; an unlimited lane does not', async () => {
    fs.writeFileSync(path.join(worktree, 'CLAUDE.md'), 'Run few tests.');
    const limited = fixture();
    const one = await start(limited, 'ask', {
      parentSessionId: REAL_SESSION_ID,
    }).run;
    expect(
      JSON.stringify(limited.run.mock.calls[0][0].options.systemPrompt),
    ).toContain('Run few tests.');
    limited.finish(0);
    await one.done;
    const free = fixture();
    const two = await start(
      free,
      'ask',
      { parentSessionId: REAL_SESSION_ID },
      false,
    ).run;
    expect(
      JSON.stringify(free.run.mock.calls[0][0].options.systemPrompt),
    ).not.toContain('Run few tests.');
    free.finish(0);
    await two.done;
  });

  it('plan: only reads pass', async () => {
    const f = fixture();
    const handle = await start(f, 'plan', { parentSessionId: REAL_SESSION_ID })
      .run;
    await expect(
      call(f, handle, 'Write', {
        file_path: path.join(worktree, 'a.ts'),
        content: 'x',
      }),
    ).resolves.toMatchObject({ behavior: 'deny' });
    await expect(
      call(f, handle, 'Read', { file_path: path.join(worktree, 'a.ts') }),
    ).resolves.toMatchObject({
      behavior: 'allow',
    });
    f.finish(0);
    await handle.done;
  });
});
