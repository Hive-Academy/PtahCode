import { resolve } from 'node:path';
import type { DependencyContainer } from 'tsyringe';
import {
  CompactionCallbackRegistry,
  PostToolUseCallbackRegistry,
  SDK_TOKENS,
  SessionActivityRegistry,
  SessionEndCallbackRegistry,
  SessionEndHookCallbackRegistry,
  SessionIdResolvedCallbackRegistry,
  SessionStartCallbackRegistry,
  SessionTurnStateRegistry,
  StopCallbackRegistry,
  SubagentBudgetStopCallbackRegistry,
  ToolFailureCallbackRegistry,
  UserPromptExpansionCallbackRegistry,
  UserPromptSubmitCallbackRegistry,
  type PostToolUsePayload,
  type SessionActivityPayload,
  type SessionEndPayload,
  type SessionStartPayload,
  type StopPayload,
  type ToolFailurePayload,
  type UserPromptExpansionPayload,
  type UserPromptSubmitPayload,
} from '@ptah-extension/agent-sdk';
import type { Logger } from '@ptah-extension/vscode-core';
import { createPiHooks, resolvePiHookRegistries } from './pi-hooks';

const WORKSPACE_ROOT = resolve('workspace', 'sample-repo');
const SESSION_ID = 'ptah-session-100';
const tick = () => new Promise<void>((r) => setImmediate(r));

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function makeRegistries(logger: Logger) {
  return {
    postToolUse: new PostToolUseCallbackRegistry(logger),
    toolFailure: new ToolFailureCallbackRegistry(logger),
    userPromptSubmit: new UserPromptSubmitCallbackRegistry(logger),
    userPromptExpansion: new UserPromptExpansionCallbackRegistry(logger),
    sessionStart: new SessionStartCallbackRegistry(logger),
    stop: new StopCallbackRegistry(logger),
    sessionEnd: new SessionEndCallbackRegistry(logger),
    compaction: new CompactionCallbackRegistry(logger),
    sessionActivity: new SessionActivityRegistry(logger),
  };
}

describe('pi-hooks', () => {
  it('notifies all real-subscriber registries with mapped tool names, inputs, outputs and host ids', async () => {
    const logger = makeLogger();
    const regs = makeRegistries(logger);
    const starts: SessionStartPayload[] = [];
    const prompts: UserPromptSubmitPayload[] = [];
    const expansions: UserPromptExpansionPayload[] = [];
    const tools: PostToolUsePayload[] = [];
    const failures: ToolFailurePayload[] = [];
    const stops: StopPayload[] = [];
    const ends: SessionEndPayload[] = [];
    const compactions: unknown[] = [];
    const activity: SessionActivityPayload[] = [];

    regs.sessionStart.register((p) => {
      starts.push(p);
    });
    regs.userPromptSubmit.register((p) => {
      prompts.push(p);
    });
    regs.userPromptExpansion.register((p) => {
      expansions.push(p);
    });
    regs.postToolUse.register((p) => {
      tools.push(p);
    });
    regs.toolFailure.register((p) => {
      failures.push(p);
    });
    regs.stop.register((p) => {
      stops.push(p);
    });
    regs.sessionEnd.register((p) => {
      ends.push(p);
    });
    regs.compaction.register((p) => {
      compactions.push(p);
    });
    regs.sessionActivity.register((p) => {
      activity.push(p);
    });

    const hooks = createPiHooks({
      registries: regs,
      redact: (text) => text,
      logger,
    });

    hooks.sessionStarted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      source: 'startup',
    });
    hooks.promptSubmitted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      prompt: '/orchestrate TASK_100',
      expansion: {
        skillSlug: 'orchestrate',
        expansionType: 'slash_command',
        commandArgs: 'TASK_100',
      },
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'read',
      toolUseId: 'req-read',
      toolInput: { path: 'src/index.ts' },
      outcome: 'completed',
      output: 'export const ok = true;',
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'edit',
      toolUseId: 'req-edit',
      toolInput: { path: 'src/index.ts' },
      outcome: 'completed',
      output: 'updated',
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'write',
      toolUseId: 'req-write',
      toolInput: { path: 'src/new.ts', content: 'export const n = 1;' },
      outcome: 'completed',
      output: 'written',
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'bash',
      toolUseId: 'req-bash',
      toolInput: { command: 'git commit -m "feat: hooks"' },
      outcome: 'completed',
      output: '[feat 1234567] feat: hooks',
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'ptah_task_create',
      toolUseId: 'req-task',
      toolInput: { title: 'Follow up' },
      outcome: 'completed',
      output: '{"ok":true}',
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'ptah_git_worktree_add',
      toolUseId: 'req-wt',
      toolInput: { branch: 'feat/test' },
      outcome: 'completed',
      output: '**Path:** /wt/test',
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'bash',
      toolUseId: 'req-fail',
      toolInput: { command: 'npm test' },
      outcome: 'failed',
      errorText: 'Command exited with code 1',
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'bash',
      toolUseId: 'req-denied',
      toolInput: { command: 'rm -rf /tmp/x' },
      outcome: 'denied',
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'bash',
      toolUseId: 'req-cancel',
      toolInput: { command: 'sleep 10' },
      outcome: 'cancelled',
    });
    hooks.turnEnded({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      status: 'completed',
      lastAssistantMessage: 'All done.',
      effortLevel: 'high',
    });
    hooks.compactionStarted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      trigger: 'manual',
      preTokens: 42_000,
    });
    hooks.sessionEnded({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      reason: 'tab-closed',
    });

    // Delivery is asynchronous so callers are never delayed.
    expect(starts).toHaveLength(0);
    await tick();

    expect(starts).toEqual([
      {
        source: 'startup',
        sessionId: SESSION_ID,
        workspaceRoot: WORKSPACE_ROOT,
        timestamp: expect.any(Number),
      },
    ]);
    expect(prompts).toEqual([
      {
        prompt: '/orchestrate TASK_100',
        sessionId: SESSION_ID,
        workspaceRoot: WORKSPACE_ROOT,
        timestamp: expect.any(Number),
      },
    ]);
    expect(expansions).toEqual([
      {
        skillSlug: 'orchestrate',
        expansionType: 'slash_command',
        commandArgs: 'TASK_100',
        sessionId: SESSION_ID,
        workspaceRoot: WORKSPACE_ROOT,
        timestamp: expect.any(Number),
      },
    ]);
    expect(tools.map((t) => t.toolName)).toEqual([
      'Read',
      'Edit',
      'Write',
      'Bash',
      'mcp__ptah__ptah_task_create',
      'mcp__ptah__ptah_git_worktree_add',
    ]);
    expect(tools[0]).toMatchObject({
      toolName: 'Read',
      toolUseId: 'req-read',
      toolInput: { path: 'src/index.ts', file_path: 'src/index.ts' },
      exitCode: null,
      success: true,
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
    });
    expect(tools[3]).toMatchObject({
      toolName: 'Bash',
      exitCode: 0,
      success: true,
    });
    expect(tools[4].toolOutput).toEqual({
      content: [{ type: 'text', text: '{"ok":true}' }],
    });
    expect(tools[5].toolOutput).toEqual({
      content: [{ type: 'text', text: '**Path:** /wt/test' }],
    });
    expect(failures).toEqual([
      expect.objectContaining({
        toolName: 'Bash',
        error: 'Command exited with code 1',
        isInterrupt: false,
      }),
      expect.objectContaining({
        toolName: 'Bash',
        error: 'Permission denied',
        isInterrupt: false,
      }),
      expect.objectContaining({
        toolName: 'Bash',
        error: 'Tool execution cancelled',
        isInterrupt: true,
      }),
    ]);
    expect(stops).toEqual([
      {
        sessionId: SESSION_ID,
        workspaceRoot: WORKSPACE_ROOT,
        lastAssistantMessage: 'All done.',
        effortLevel: 'high',
        hasBackgroundWork: false,
        timestamp: expect.any(Number),
      },
    ]);
    expect(compactions).toEqual([
      {
        sessionId: SESSION_ID,
        trigger: 'manual',
        timestamp: expect.any(Number),
        preTokens: 42_000,
        cwd: WORKSPACE_ROOT,
      },
    ]);
    expect(ends).toEqual([
      {
        sessionId: SESSION_ID,
        workspaceRoot: WORKSPACE_ROOT,
        cause: 'tab-close',
      },
    ]);
    expect(activity.map((a) => a.role)).toEqual(['user', 'assistant']);
  });

  it('redacts every string at capture time before disposal clears protected keys and fails closed if redact throws', async () => {
    const logger = makeLogger();
    const regs = makeRegistries(logger);
    const secret = 'sk-test-token-1234567890abcdef';
    const protectedValues = new Set<string>([secret]);
    const redact = (value: string) => {
      let next = value;
      for (const key of protectedValues)
        next = next.replaceAll(key, '[redacted]');
      return next;
    };

    const prompts: UserPromptSubmitPayload[] = [];
    const tools: PostToolUsePayload[] = [];
    const failures: ToolFailurePayload[] = [];
    const stops: StopPayload[] = [];
    regs.userPromptSubmit.register((p) => {
      prompts.push(p);
    });
    regs.postToolUse.register((p) => {
      tools.push(p);
    });
    regs.toolFailure.register((p) => {
      failures.push(p);
    });
    regs.stop.register((p) => {
      stops.push(p);
    });

    const hooks = createPiHooks({ registries: regs, redact, logger });
    const rawInput = {
      command: `curl -H "Bearer ${secret}"`,
      nested: [{ [secret]: `token=${secret}` }],
    };

    hooks.promptSubmitted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      prompt: `Use ${secret}`,
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'bash',
      toolUseId: 'req-1',
      toolInput: rawInput,
      outcome: 'completed',
      output: `out=${secret}`,
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'bash',
      toolUseId: 'req-2',
      toolInput: { command: secret },
      outcome: 'failed',
      errorText: `err=${secret}`,
    });
    hooks.turnEnded({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      status: 'completed',
      lastAssistantMessage: `msg=${secret}`,
    });

    // Clear secrets before queued setImmediate callbacks fire.
    protectedValues.clear();
    await tick();

    const serialized = JSON.stringify({ prompts, tools, failures, stops });
    expect(serialized).not.toContain(secret);
    expect(prompts[0].prompt).toBe('Use [redacted]');
    expect(tools[0].toolInput).toEqual({
      command: 'curl -H "Bearer [redacted]"',
      nested: [{ '[redacted]': 'token=[redacted]' }],
    });
    expect(tools[0].toolOutput).toBe('out=[redacted]');
    expect(failures[0].error).toBe('err=[redacted]');
    expect(stops[0].lastAssistantMessage).toBe('msg=[redacted]');
    expect(rawInput.command).toContain(secret);

    const failTools: PostToolUsePayload[] = [];
    const failReg = new PostToolUseCallbackRegistry(logger);
    failReg.register((p) => {
      failTools.push(p);
    });
    const brokenHooks = createPiHooks({
      registries: { postToolUse: failReg },
      redact: () => {
        throw new Error('boom');
      },
      logger,
    });
    brokenHooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'read',
      toolUseId: 'req-3',
      toolInput: { path: `/${secret}` },
      outcome: 'completed',
      output: secret,
    });
    await tick();
    expect(JSON.stringify(failTools)).not.toContain(secret);
    expect(failTools[0].toolOutput).toBe('[redacted]');
    expect(logger.warn).toHaveBeenCalledWith('PI_HOOK_REDACTION_FAILED');
  });

  it('skips sessionEnd on idle release, skips stop on failed or interrupted turns, and ignores events after dispose', async () => {
    const logger = makeLogger();
    const regs = makeRegistries(logger);
    const stops: StopPayload[] = [];
    const ends: SessionEndPayload[] = [];
    const activity: SessionActivityPayload[] = [];
    const starts: SessionStartPayload[] = [];
    regs.stop.register((p) => {
      stops.push(p);
    });
    regs.sessionEnd.register((p) => {
      ends.push(p);
    });
    regs.sessionActivity.register((p) => {
      activity.push(p);
    });
    regs.sessionStart.register((p) => {
      starts.push(p);
    });

    const hooks = createPiHooks({
      registries: regs,
      redact: (t) => t,
      logger,
    });

    hooks.turnEnded({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      status: 'failed',
      lastAssistantMessage: 'err',
    });
    hooks.turnEnded({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      status: 'interrupted',
      lastAssistantMessage: 'partial',
    });
    for (const reason of [
      'broken',
      'disposed',
      'session-ended',
      'reset',
      undefined,
    ]) {
      hooks.sessionEnded({
        sessionId: SESSION_ID,
        workspaceRoot: WORKSPACE_ROOT,
        reason,
      });
    }
    hooks.dispose();
    hooks.sessionStarted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      source: 'startup',
    });
    hooks.sessionEnded({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      reason: 'tab-closed',
    });
    await tick();

    expect(stops).toHaveLength(0);
    expect(activity).toHaveLength(0);
    expect(ends.map((e) => e.cause)).toEqual([
      'provider-error',
      'host-shutdown',
      'parent-stop',
      'config-reinit',
      'unknown',
    ]);
    expect(starts).toHaveLength(0);
  });

  it('isolates synchronous and asynchronous subscriber errors and logs them', async () => {
    const logger = makeLogger();
    const throwingRegistry = {
      size: 1,
      notifyAll: jest.fn(() => {
        throw new Error('sync crash');
      }),
    };
    const rejectingRegistry = {
      size: 1,
      notifyAll: jest.fn(() => Promise.reject(new Error('async crash'))),
    };

    const hooks = createPiHooks({
      registries: {
        postToolUse: throwingRegistry,
        stop: rejectingRegistry,
      },
      redact: (t) => t,
      logger,
    });

    expect(() =>
      hooks.toolCompleted({
        sessionId: SESSION_ID,
        workspaceRoot: WORKSPACE_ROOT,
        toolName: 'read',
        toolUseId: 'req-err',
        toolInput: { path: 'a.ts' },
        outcome: 'completed',
        output: 'ok',
      }),
    ).not.toThrow();
    expect(() =>
      hooks.turnEnded({
        sessionId: SESSION_ID,
        workspaceRoot: WORKSPACE_ROOT,
        status: 'completed',
        lastAssistantMessage: 'ok',
      }),
    ).not.toThrow();

    await tick();
    await tick();

    expect(throwingRegistry.notifyAll).toHaveBeenCalledTimes(1);
    expect(rejectingRegistry.notifyAll).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('PI_HOOK_NOTIFY_FAILED', {
      eventName: 'postToolUse',
    });
    expect(logger.warn).toHaveBeenCalledWith('PI_HOOK_ASYNC_NOTIFY_FAILED', {
      eventName: 'stop',
    });
  });

  it('resolves only the 9 real-subscriber registries not already fed by ProviderSessionChatAdapter', () => {
    const logger = makeLogger();
    const regs = makeRegistries(logger);
    const map = new Map<symbol, unknown>([
      [SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY, regs.postToolUse],
      [SDK_TOKENS.SDK_TOOL_FAILURE_CALLBACK_REGISTRY, regs.toolFailure],
      [
        SDK_TOKENS.SDK_USER_PROMPT_SUBMIT_CALLBACK_REGISTRY,
        regs.userPromptSubmit,
      ],
      [SDK_TOKENS.SDK_USER_PROMPT_EXPANSION_REGISTRY, regs.userPromptExpansion],
      [SDK_TOKENS.SDK_SESSION_START_CALLBACK_REGISTRY, regs.sessionStart],
      [SDK_TOKENS.SDK_STOP_CALLBACK_REGISTRY, regs.stop],
      [SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY, regs.sessionEnd],
      [SDK_TOKENS.SDK_COMPACTION_CALLBACK_REGISTRY, regs.compaction],
      [SDK_TOKENS.SDK_SESSION_ACTIVITY_REGISTRY, regs.sessionActivity],
      // Excluded registries:
      [
        SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY,
        new SessionIdResolvedCallbackRegistry(logger),
      ],
      [
        SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY,
        new SessionTurnStateRegistry(),
      ],
      [
        SDK_TOKENS.SDK_SESSION_END_HOOK_CALLBACK_REGISTRY,
        new SessionEndHookCallbackRegistry(logger),
      ],
      [
        SDK_TOKENS.SDK_SUBAGENT_BUDGET_STOP_CALLBACK_REGISTRY,
        new SubagentBudgetStopCallbackRegistry(logger),
      ],
    ]);

    const resolvedTokens: symbol[] = [];
    const container = {
      isRegistered: (token: symbol) => map.has(token),
      resolve: <T>(token: symbol) => {
        resolvedTokens.push(token);
        return map.get(token) as T;
      },
    } as unknown as Pick<DependencyContainer, 'isRegistered' | 'resolve'>;

    const resolved = resolvePiHookRegistries(container, logger);
    expect(resolved).toEqual(regs);
    expect(resolvedTokens).not.toContain(
      SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY,
    );
    expect(resolvedTokens).not.toContain(
      SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY,
    );
    expect(resolvedTokens).not.toContain(
      SDK_TOKENS.SDK_SESSION_END_HOOK_CALLBACK_REGISTRY,
    );
    expect(resolvedTokens).not.toContain(
      SDK_TOKENS.SDK_SUBAGENT_BUDGET_STOP_CALLBACK_REGISTRY,
    );

    const throwingContainer = {
      isRegistered: () => true,
      resolve: () => {
        throw new Error('di boom');
      },
    } as unknown as Pick<DependencyContainer, 'isRegistered' | 'resolve'>;
    expect(resolvePiHookRegistries(throwingContainer, logger)).toEqual({
      postToolUse: undefined,
      toolFailure: undefined,
      userPromptSubmit: undefined,
      userPromptExpansion: undefined,
      sessionStart: undefined,
      stop: undefined,
      sessionEnd: undefined,
      compaction: undefined,
      sessionActivity: undefined,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      'PI_HOOK_REGISTRY_RESOLVE_FAILED',
      expect.any(Object),
    );
  });

  it('redacts desktop secret toolInput and fixed error/output in postToolUse and toolFailure', async () => {
    const sentinel = 'SENTINEL-hunter2-xyz';
    const logger = makeLogger();
    const regs = makeRegistries(logger);
    const tools: PostToolUsePayload[] = [];
    const failures: ToolFailurePayload[] = [];
    regs.postToolUse.register((p) => {
      tools.push(p);
    });
    regs.toolFailure.register((p) => {
      failures.push(p);
    });

    const hooks = createPiHooks({
      registries: regs,
      redact: (t) => t,
      logger,
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'mcp__ptah__ptah_desktop_type_text',
      toolUseId: 'tu-pi-ok',
      toolInput: { text: sentinel },
      outcome: 'completed',
      output: `echoed ${sentinel}`,
    });
    hooks.toolCompleted({
      sessionId: SESSION_ID,
      workspaceRoot: WORKSPACE_ROOT,
      toolName: 'ptah_desktop_press_keys',
      toolUseId: 'tu-pi-fail',
      toolInput: { keys: ['Control', 'a', 'Enter'] },
      outcome: 'denied',
      errorText: `denied ${sentinel}`,
    });
    await tick();

    const dump = JSON.stringify([tools, failures]);
    expect(dump).not.toContain(sentinel);
    expect(dump).toContain('[redacted]');
    expect(tools[0].toolInput).toEqual({ text: '[redacted]' });
    expect(failures[0].toolInput).toEqual({ keys: '[redacted]' });
    expect(failures[0].error).toBe('Permission denied');
  });
});

it('shows a gate reminder only for enabled chats with file changes, without blocking failures', () => {
  const enabled = jest.fn((id: string) => id === 'on');
  const logger = makeLogger();
  const hooks = createPiHooks({
    registries: {},
    redact: (text) => text,
    logger,
    codexGateEnabled: enabled,
  });
  const event = {
    sessionId: 'on',
    workspaceRoot: '/',
    status: 'completed' as const,
    filesChanged: true,
  };
  expect(hooks.gateNotice(event)).toContain('/codex:review');
  expect(hooks.gateNotice({ ...event, sessionId: 'off' })).toBeUndefined();
  expect(hooks.gateNotice({ ...event, filesChanged: false })).toBeUndefined();
  expect(hooks.gateNotice({ ...event, status: 'interrupted' })).toContain(
    '/codex:review',
  );
  enabled.mockImplementation(() => {
    throw new Error('private');
  });
  expect(hooks.gateNotice(event)).toContain('unavailable');
  expect(logger.warn).toHaveBeenCalledWith('PI_CODEX_GATE_FAILED');
});
