import 'reflect-metadata';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { Logger } from '@ptah-extension/vscode-core';
import type {
  ProviderSessionChatBinding,
  SessionApprovalRouter,
} from '@ptah-extension/agent-sdk';
import type { ResolvedExecutionProfile } from '@ptah-extension/auth-providers';
import type {
  ProviderApprovalSink,
  ProviderSession,
} from '@ptah-extension/provider-session-contracts';
import {
  MESSAGE_TYPES,
  SessionId,
  type EffectiveCapabilitySet,
  type FlatStreamEventUnion,
  type ICapabilityResolver,
  type ProviderSessionSeed,
} from '@ptah-extension/shared';
import {
  createProviderSessionChatHostPorts,
  type ProviderSessionChatHostPortsDeps,
} from './provider-session-chat-host-ports';
import {
  createProviderSessionOpenRequests,
  type ProviderSessionOpenInput,
  type ProviderSessionOpenRequests,
} from './provider-session-open-request';
import type { ProviderSessionPoolRequest } from './provider-session-pool';
import { PROVIDER_SESSION_PTAH_IDENTITY } from './provider-session-start-options';

jest.mock('@ptah-extension/agent-sdk', () => {
  const abort = jest.requireActual<
    typeof import('../../../../../agent-sdk/src/lib/system-abort-permission-message')
  >('../../../../../agent-sdk/src/lib/system-abort-permission-message');
  return {
    SDK_TOKENS: { RUNTIME_HOST_CAPABILITIES: Symbol.for('caps') },
    UNROUTABLE_PERMISSION_TIMEOUT_MS: abort.UNROUTABLE_PERMISSION_TIMEOUT_MS,
    ProviderSessionChatAdapterError: jest.requireActual<
      typeof import('../../../../../agent-sdk/src/lib/provider-session/provider-session-chat-adapter-error')
    >(
      '../../../../../agent-sdk/src/lib/provider-session/provider-session-chat-adapter-error',
    ).ProviderSessionChatAdapterError,
    PTAH_UI_HINT_CODEX: 'PTAH-UI-HINT',
    VISUAL_REPORTS_TEXT_CODEX: 'VISUAL-REPORTS-TEXT',
    visualReportsActive: jest.requireActual<
      typeof import('../../../../../agent-sdk/src/lib/prompt-harness/visual-reports-gate')
    >('../../../../../agent-sdk/src/lib/prompt-harness/visual-reports-gate')
      .visualReportsActive,
    // The resolver contract of `resolveSessionCapabilityPolicy`: no resolver
    // fails closed to an unverified policy that keeps ptah.
    resolveSessionCapabilityPolicy: async (
      resolver: ICapabilityResolver | undefined,
      cwd: string,
    ) =>
      resolver
        ? resolver.resolve(cwd)
        : {
            physicalRoot: cwd,
            policyKey: cwd,
            status: 'unverified',
            reasons: [{ path: cwd, error: 'no resolver' }],
            ptahEnabled: true,
            deniedMcpServers: [],
            approvedProjectMcpServers: [],
            deniedSkillNames: [],
            disabledPluginIds: [],
            harnessFingerprint: '',
          },
  };
});
jest.mock('@ptah-extension/auth-providers', () => ({
  AUTH_PROVIDERS_TOKENS: {
    SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER: Symbol.for('profiles'),
  },
}));

describe('provider-session chat host ports', () => {
  let workspace: string;
  beforeAll(async () => {
    workspace = await realpath(
      await mkdtemp(join(tmpdir(), 'ptah-provider-session-host-')),
    );
  });
  afterAll(async () => {
    await rm(workspace, { recursive: true, force: true });
  });
  const id = SessionId.from('22222222-2222-4222-8222-222222222222');

  function seed(): ProviderSessionSeed {
    return {
      providerId: 'grok-cli',
      profile: 'grok',
      consumer: 'chat',
      workspacePath: workspace,
      workspaceId: workspace,
      model: 'grok-4',
    };
  }

  function harness(
    stored?: unknown,
    extra: Partial<ProviderSessionChatHostPortsDeps> = {},
  ) {
    const execution: ResolvedExecutionProfile = {
      runtime: 'provider-session',
      seed: seed(),
    };
    const resolveExecutionProfile = jest.fn().mockResolvedValue(execution);
    const broadcastMessage = jest.fn().mockResolvedValue(undefined);
    const live = { nativeSessionId: 'native-1' } as ProviderSession;
    const poolRequest = { profile: 'grok' } as ProviderSessionPoolRequest;
    const pool = {
      acquire: jest.fn(async () => live),
      release: jest.fn(async () => undefined),
      releaseAll: jest.fn(async () => undefined),
      holds: jest.fn(() => true),
    };
    const openRequests: jest.Mocked<ProviderSessionOpenRequests> = {
      request: jest.fn((_input: ProviderSessionOpenInput) => poolRequest),
      attachApprovals: jest.fn(),
      detachApprovals: jest.fn(),
      detachAll: jest.fn(),
    };
    const metadata = {
      get: jest.fn(async () => stored),
      touch: jest.fn(async () => undefined),
      updateProviderSessionExecution: jest.fn(async () => undefined),
    };
    const drained: FlatStreamEventUnion[] = [];
    const streamEventsToWebview = jest.fn(
      async (_id: SessionId, stream: AsyncIterable<FlatStreamEventUnion>) => {
        for await (const event of stream) drained.push(event);
      },
    );
    const respond = jest
      .fn<boolean, Parameters<SessionApprovalRouter['respond']>>()
      .mockReturnValue(true);
    const deps: ProviderSessionChatHostPortsDeps = {
      resolver: { resolveExecutionProfile },
      workspaceProvider: createMockWorkspaceProvider({ folders: [workspace] }),
      platformInfo: {
        extensionPath: join(tmpdir(), 'ptah-test-extension'),
        globalStoragePath: join(tmpdir(), 'ptah-test-storage'),
      },
      hostCapabilities: { nativeCodex: false, providerSessions: ['grok'] },
      webviewManager: { broadcastMessage },
      logger: {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
      info: {
        id: 'provider-session',
        name: 'Grok',
        version: '1.0.0',
        description: 'Provider-session test provider',
        vendor: 'xAI',
        capabilities: {
          streaming: true,
          fileAttachments: false,
          contextManagement: true,
          sessionPersistence: true,
          multiTurn: true,
          codeGeneration: true,
          imageAnalysis: false,
          functionCalling: true,
        },
      },
      pool,
      openRequests,
      metadata:
        metadata as unknown as ProviderSessionChatHostPortsDeps['metadata'],
      approvals: { respond },
      broadcaster: { streamEventsToWebview },
      ...extra,
    };
    const ports = createProviderSessionChatHostPorts(deps);
    const approvals: ProviderApprovalSink = { request: jest.fn() };
    return {
      ports,
      deps,
      pool,
      openRequests,
      metadata,
      resolveExecutionProfile,
      broadcastMessage,
      streamEventsToWebview,
      drained,
      live,
      poolRequest,
      approvals,
      respond,
    };
  }

  const storedSession = (overrides: Record<string, unknown> = {}) => ({
    sessionId: id,
    workspaceId: workspace,
    providerSessionExecution: {
      version: 1,
      sessionId: id,
      runtime: 'provider-session',
      providerId: 'grok-cli',
      workspaceId: workspace,
      providerSession: { profile: 'grok' },
    },
    providerSessionThread: {
      nativeSessionId: 'native-1',
      processGeneration: 1,
    },
    ...overrides,
  });

  it('routes a pooled chat to the sending tab after reopening and back again', async () => {
    const { ProviderSessionChatAdapter } = jest.requireActual<
      typeof import('../../../../../agent-sdk/src/lib/provider-session/provider-session-chat-adapter')
    >(
      '../../../../../agent-sdk/src/lib/provider-session/provider-session-chat-adapter',
    );
    const { SessionTurnStateRegistry } = jest.requireActual<
      typeof import('../../../../../agent-sdk/src/lib/helpers/session-turn-state.registry')
    >('../../../../../agent-sdk/src/lib/helpers/session-turn-state.registry');
    const h = harness(storedSession());
    const prompt = jest.fn(async () => ({ turnId: 'turn' }));
    Object.assign(h.live, {
      processGeneration: 1,
      capabilities: () => ({}),
      prompt,
      async *events() {
        yield {
          type: 'terminal',
          status: 'completed',
          disposition: 'reusable',
          sessionId: h.live.nativeSessionId,
          processGeneration: 1,
          sequence: 1,
          turnId: 'turn',
        };
      },
    });
    const adapter = new ProviderSessionChatAdapter(
      {
        ...h.ports,
        logger: Object.assign(
          Object.create(Logger.prototype),
          createMockLogger(),
        ),
        approvals: { register: jest.fn(), cancelPrompt: jest.fn() },
      },
      new SessionTurnStateRegistry(),
    );
    await adapter.resumeSession(id, {
      tabId: 'a',
      projectPath: workspace,
      mcpServerRunning: true,
    });
    // Closing the tab and reading history leave the live adapter untouched.
    for (const [tabId, previous] of [
      ['b', 'a'],
      ['a', 'b'],
    ]) {
      const before = h.drained.length;
      await adapter.sendMessageToSession(id, 'test', { tabId });
      await h.streamEventsToWebview.mock.results.at(-1)?.value;
      expect(h.drained.length).toBeGreaterThan(before);
      expect(h.streamEventsToWebview).toHaveBeenLastCalledWith(
        id,
        expect.anything(),
        tabId,
      );
      expect(h.ports.tabId(id)).toBe(tabId);
      expect(adapter.resolveLiveSessionId(tabId)).toBe(id);
      expect(adapter.findLiveChatSessions(previous)).toEqual([]);
    }
    expect(h.streamEventsToWebview).toHaveBeenCalledTimes(2);

    // A refused send uses the sending tab only until the refusal.
    prompt.mockImplementationOnce(async () => {
      expect(h.ports.tabId(id)).toBe('b');
      throw new Error('refused');
    });
    await expect(
      adapter.sendMessageToSession(id, 'test', { tabId: 'b' }),
    ).rejects.toThrow();
    expect(h.ports.tabId(id)).toBe('a');
    jest.mocked(h.pool.acquire).mockRejectedValueOnce(new Error('no process'));
    await expect(
      adapter.sendMessageToSession(id, 'test', { tabId: 'b' }),
    ).rejects.toThrow();
    expect(h.ports.tabId(id)).toBe('a');
    expect(adapter.resolveLiveSessionId('a')).toBe(id);

    // The notice of a stopped process goes to the tab of the chat.
    prompt.mockRejectedValueOnce(
      Object.assign(new Error('exited'), { code: 'process-exited' }),
    );
    h.broadcastMessage.mockClear();
    await expect(
      adapter.sendMessageToSession(id, 'test', { tabId: 'b' }),
    ).rejects.toThrow();
    expect(
      h.broadcastMessage.mock.calls.map(([, body]) => body),
    ).toContainEqual(expect.objectContaining({ sessionId: id, tabId: 'a' }));
    expect(h.ports.tabId(id)).toBe('a');
  });

  it('forgets the sending tab of a refused send when the chat has no tab', () => {
    const h = harness(storedSession());
    const fallback = h.ports.tabId(id);
    h.ports.setTabId?.(id, 'b');
    expect(h.ports.tabId(id)).toBe('b');
    h.ports.setTabId?.(id, undefined);
    expect(h.ports.tabId(id)).toBe(fallback);
  });

  it('prepares a new session from the resolved credential-free seed', async () => {
    const h = harness();
    await expect(
      h.ports.prepare({
        projectPath: workspace,
        model: 'grok-4',
        mcpServerRunning: true,
      }),
    ).resolves.toEqual({
      seed: seed(),
      open: {
        ptahMcp: true,
        userMcp: [],
        instructions: PROVIDER_SESSION_PTAH_IDENTITY,
      },
    });
    expect(h.metadata.get).not.toHaveBeenCalled();
    expect(h.resolveExecutionProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: workspace,
        existingIdentity: undefined,
      }),
    );
  });

  it('prepares a resume with the stored native id and binding', async () => {
    const stored = storedSession();
    const h = harness(stored);
    await expect(
      h.ports.prepare({ projectPath: workspace, mcpServerRunning: true }, id),
    ).resolves.toEqual({
      seed: seed(),
      resume: { nativeSessionId: 'native-1' },
      // Built for a restored session too; the runtime decides per profile
      // whether the agent is sent them again.
      open: {
        ptahMcp: true,
        userMcp: [],
        instructions: PROVIDER_SESSION_PTAH_IDENTITY,
      },
    });
    expect(h.resolveExecutionProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        existingIdentity: stored.providerSessionExecution,
      }),
    );
  });

  it('adds the saved permission level only when the caller sent none', async () => {
    const readSavedPermissionLevel = jest.fn(() => 'ask' as const);
    const h = harness(storedSession(), { readSavedPermissionLevel });
    await expect(
      h.ports.prepare({ projectPath: workspace, mcpServerRunning: true }, id),
    ).resolves.toMatchObject({
      permission: 'ask',
    });
    expect(readSavedPermissionLevel).toHaveBeenCalledWith(seed().workspacePath);

    readSavedPermissionLevel.mockClear();
    const explicit = await h.ports.prepare(
      {
        projectPath: workspace,
        permissionLevel: 'yolo',
        mcpServerRunning: true,
      },
      id,
    );
    expect(explicit).not.toHaveProperty('permission');
    expect(readSavedPermissionLevel).not.toHaveBeenCalled();
  });

  it.each([
    ['no metadata', undefined],
    ['no thread mapping', storedSession({ providerSessionThread: undefined })],
    ['a Codex binding', storedSession({ providerSessionExecution: undefined })],
  ])('refuses a resume with %s as resume-failed', async (_label, stored) => {
    const h = harness(stored);
    await expect(
      h.ports.prepare({ projectPath: workspace }, id),
    ).rejects.toMatchObject({
      name: 'ProviderSessionChatAdapterError',
      code: 'resume-failed',
    });
    expect(h.resolveExecutionProfile).not.toHaveBeenCalled();
  });

  it('refuses a preparation that resolves to another runtime', async () => {
    const h = harness();
    h.resolveExecutionProfile.mockResolvedValueOnce({
      runtime: 'claude-sdk',
      model: 'sonnet',
    });
    await expect(
      h.ports.prepare({ projectPath: workspace }),
    ).rejects.toMatchObject({
      code: 'unavailable',
    });
  });

  it('acquires through the pool with the session approvals relayed first', async () => {
    const h = harness();
    const signal = new AbortController().signal;
    await expect(
      h.ports.acquire(
        {
          sessionId: id,
          tabId: 'tab-1',
          seed: seed(),
          resume: { nativeSessionId: 'native-1', onFailure: 'error' },
          approvals: h.approvals,
        },
        signal,
      ),
    ).resolves.toBe(h.live);
    expect(h.openRequests.request).toHaveBeenCalledWith({
      sessionId: id,
      providerId: 'grok-cli',
      profile: 'grok',
      workspacePath: workspace,
      nativeSessionId: 'native-1',
      model: 'grok-4',
    });
    expect(h.openRequests.attachApprovals).toHaveBeenCalledWith(
      id,
      h.approvals,
    );
    expect(
      h.openRequests.attachApprovals.mock.invocationCallOrder[0],
    ).toBeLessThan(h.pool.acquire.mock.invocationCallOrder[0]);
    expect(h.pool.acquire).toHaveBeenCalledWith(id, h.poolRequest, signal);
    expect(h.ports.tabId(id)).toBe('tab-1');
  });

  it('requires Ptah attachment when main chat policy requested it', async () => {
    const h = harness();
    await expect(
      h.ports.acquire(
        {
          sessionId: id,
          tabId: 'tab-1',
          seed: seed(),
          approvals: h.approvals,
          open: { ptahMcp: true, userMcp: [] },
        },
        new AbortController().signal,
      ),
    ).resolves.toBe(h.live);
    expect(h.openRequests.request).toHaveBeenCalledWith(
      expect.objectContaining({ requirePtahMcp: true }),
    );
  });

  it('does not require Ptah attachment when policy opted out', async () => {
    const h = harness();
    await expect(
      h.ports.acquire(
        {
          sessionId: id,
          seed: seed(),
          approvals: h.approvals,
          open: { ptahMcp: false, userMcp: [] },
        },
        new AbortController().signal,
      ),
    ).resolves.toBe(h.live);
    expect(h.openRequests.request).toHaveBeenCalledWith(
      expect.not.objectContaining({ requirePtahMcp: true }),
    );
  });

  it('leaves no tab or sink behind when the first acquire fails (M-2)', async () => {
    const h = harness();
    h.pool.acquire.mockRejectedValueOnce(new Error('auth required'));
    await expect(
      h.ports.acquire(
        { sessionId: id, tabId: 'tab-1', seed: seed(), approvals: h.approvals },
        new AbortController().signal,
      ),
    ).rejects.toThrow('auth required');
    expect(h.openRequests.detachApprovals).toHaveBeenCalledWith(id);
    expect(h.ports.tabId(id)).toBe(id);
  });

  it('keeps the routing of a session whose re-acquire fails', async () => {
    const h = harness();
    const request = {
      sessionId: id,
      tabId: 'tab-1',
      seed: seed(),
      approvals: h.approvals,
    };
    await h.ports.acquire(request, new AbortController().signal);
    h.pool.acquire.mockRejectedValueOnce(new Error('respawn failed'));
    await expect(
      h.ports.acquire(request, new AbortController().signal),
    ).rejects.toThrow();
    expect(h.openRequests.detachApprovals).not.toHaveBeenCalled();
    expect(h.ports.tabId(id)).toBe('tab-1');
  });

  it('asks the pool whether it still holds a process', () => {
    const h = harness();
    h.pool.holds.mockReturnValueOnce(false);
    expect(h.ports.holds(id, h.live)).toBe(false);
    expect(h.pool.holds).toHaveBeenCalledWith(id, h.live);
  });

  it('releases to the pool and forgets the tab and sink, except for a broken session', async () => {
    const h = harness();
    await h.ports.acquire(
      { sessionId: id, tabId: 'tab-1', seed: seed(), approvals: h.approvals },
      new AbortController().signal,
    );
    await h.ports.release(id, 'broken');
    expect(h.pool.release).toHaveBeenCalledWith(id, 'broken');
    expect(h.openRequests.detachApprovals).not.toHaveBeenCalled();
    expect(h.ports.tabId(id)).toBe('tab-1');
    await h.ports.release(id, 'tab-closed');
    expect(h.openRequests.detachApprovals).toHaveBeenCalledWith(id);
    expect(h.ports.tabId(id)).toBe(id);
  });

  it('forgets the sink even when the pool release fails', async () => {
    const h = harness();
    h.pool.release.mockRejectedValueOnce(new Error('close failed'));
    await expect(h.ports.release(id, 'session-ended')).rejects.toThrow(
      'close failed',
    );
    expect(h.openRequests.detachApprovals).toHaveBeenCalledWith(id);
  });

  it('releases every session and clears the routing state', async () => {
    const h = harness();
    await h.ports.acquire(
      { sessionId: id, tabId: 'tab-1', seed: seed(), approvals: h.approvals },
      new AbortController().signal,
    );
    await h.ports.releaseAll();
    expect(h.pool.releaseAll).toHaveBeenCalled();
    expect(h.openRequests.detachAll).toHaveBeenCalled();
    expect(h.ports.tabId(id)).toBe(id);
  });

  it('saves the binding through updateProviderSessionExecution', async () => {
    const h = harness();
    const binding: ProviderSessionChatBinding = {
      execution: storedSession()
        .providerSessionExecution as ProviderSessionChatBinding['execution'],
      thread: { nativeSessionId: 'native-1', processGeneration: 2 },
    };
    await h.ports.identity.save(id, binding, 'Title', 'page');
    const [sessionId, updater, thread, title, questionCards] = h.metadata
      .updateProviderSessionExecution.mock.calls[0] as unknown as [
      SessionId,
      () => unknown,
      () => unknown,
      string,
      string,
    ];
    expect(questionCards).toBe('page');
    expect(sessionId).toBe(id);
    expect(updater()).toBe(binding.execution);
    expect(thread()).toEqual(binding.thread);
    expect(title).toBe('Title');
  });

  it('records the end of a turn as activity of the stored chat', async () => {
    const h = harness();
    await h.ports.identity.recordActivity?.(id);
    expect(h.metadata.touch).toHaveBeenCalledWith(id);
  });

  it('publishes turn streams and notices to the session tab', async () => {
    const h = harness();
    await h.ports.acquire(
      { sessionId: id, tabId: 'tab-1', seed: seed(), approvals: h.approvals },
      new AbortController().signal,
    );
    const event = {
      id: 'e1',
      eventType: 'message_start',
    } as FlatStreamEventUnion;
    async function* stream() {
      yield event;
    }
    await h.ports.publish(id, stream());
    expect(h.streamEventsToWebview).toHaveBeenCalledWith(
      id,
      expect.anything(),
      'tab-1',
    );
    expect(h.drained).toEqual([event]);
    h.ports.setTabId?.(id, 'next');
    await h.ports.publishNotice(id, [event]);
    expect(h.broadcastMessage).toHaveBeenCalledWith(MESSAGE_TYPES.CHAT_CHUNK, {
      tabId: 'next',
      sessionId: id,
      event,
    });
  });

  it('answers a permission reply through the provider-session router reply', () => {
    const h = harness();
    h.ports.setTabId?.(id, 'original');
    h.ports.presentation.present({
      sessionId: id,
      threadId: 'native-1',
      contextId: 'ctx',
      request: { requestId: 'r1', title: 'Edit file' },
    });
    const payload = h.broadcastMessage.mock.calls[0][1] as { id: string };
    expect(payload).toMatchObject({ tabId: 'original' });
    h.ports.setTabId?.(id, 'next');
    expect(
      h.ports.handlePermissionResponse({ id: payload.id, decision: 'allow' }),
    ).toBe(true);
    expect(h.respond).toHaveBeenCalledWith(
      { sessionId: id, threadId: 'native-1', requestId: 'r1' },
      {
        kind: 'provider-session',
        response: {
          sessionId: id,
          contextId: 'ctx',
          threadId: 'native-1',
          requestId: 'r1',
          decision: 'accept',
        },
      },
    );
  });

  describe('session Ptah context (TASK_2026_2297 lane C)', () => {
    const verified: EffectiveCapabilitySet = {
      physicalRoot: '/real',
      policyKey: '/real',
      status: 'verified',
      reasons: [],
      ptahEnabled: true,
      deniedMcpServers: [],
      approvedProjectMcpServers: [],
      deniedSkillNames: [],
      disabledPluginIds: [],
      harnessFingerprint: 'fp',
    };

    it('opens an approved Pi child in its authorized project directory', async () => {
      const worktree = await realpath(
        await mkdtemp(join(tmpdir(), 'ptah-child-')),
      );
      try {
        const h = harness(undefined, {
          workspaceProvider: createMockWorkspaceProvider({
            folders: [workspace, worktree],
          }),
          capabilityResolver: {
            resolve: async () => verified,
          } as unknown as ICapabilityResolver,
        });
        h.resolveExecutionProfile.mockResolvedValue({
          runtime: 'provider-session',
          seed: { ...seed(), profile: 'pi', providerId: 'ptah-pi' },
        });
        const readPermission = jest.fn(() => 'ask' as const);
        const requests = createProviderSessionOpenRequests({
          piRuntime: {
            generation: () => 1,
            selection: () => ({
              model: 'grok-4',
              source: {
                sourceId: 'unsloth-local',
                connectionId: 'local',
                keyRevision: 1,
                consentRevision: 1,
              },
            }),
          },
          cliDetection: { getDetection: jest.fn() },
          readSavedPermissionLevel: readPermission,
          mcpServerRunning: () => false,
          baseEnv: () => ({}),
          logger: h.deps.logger,
        });
        h.openRequests.request.mockImplementation(requests.request);
        const nested = await mkdtemp(join(worktree, 'nested-'));
        await expect(
          h.ports.prepare({ workspaceId: workspace, projectPath: nested }),
        ).rejects.toThrow('registered folder');
        const prepared = await h.ports.prepare({
          workspaceId: workspace,
          projectPath: worktree,
        });
        await h.ports.acquire(
          {
            seed: prepared.seed,
            open: prepared.open,
            sessionId: id,
            approvals: h.approvals,
          },
          new AbortController().signal,
        );
        const [input] = h.openRequests.request.mock.calls[0];
        const request = requests.request(input);
        expect(h.resolveExecutionProfile).toHaveBeenCalledWith(
          expect.objectContaining({ workspacePath: workspace }),
        );
        expect(await request.build({})).toMatchObject({
          policy: { cwd: worktree },
        });
        expect(readPermission).toHaveBeenCalledWith(workspace);
        await h.ports.release(id, 'tab-closed');
        h.metadata.get.mockResolvedValue(
          storedSession({
            workingDirectory: workspace,
            providerSessionExecution: {
              ...storedSession().providerSessionExecution,
              providerId: 'ptah-pi',
              providerSession: { profile: 'pi' },
            },
            providerSessionThread: {
              nativeSessionId: 'native-1',
              processGeneration: 1,
              piCwd: worktree,
            },
          }),
        );
        const resumed = await h.ports.prepare(
          { workspaceId: workspace, projectPath: workspace },
          id,
        );
        expect(resumed).toMatchObject({
          seed: { workspacePath: workspace },
          open: { piCwd: worktree },
          resume: { nativeSessionId: 'native-1' },
        });
        await h.ports.acquire(
          {
            seed: resumed.seed,
            open: resumed.open,
            resume: { nativeSessionId: 'native-1', onFailure: 'error' },
            sessionId: id,
            approvals: h.approvals,
          },
          new AbortController().signal,
        );
        const [reopen] = h.openRequests.request.mock.calls[1];
        expect(await requests.request(reopen).build({})).toMatchObject({
          policy: { cwd: worktree },
        });
        await rm(worktree, { recursive: true });
        await expect(
          h.ports.prepare(
            { workspaceId: workspace, projectPath: workspace },
            id,
          ),
        ).rejects.toThrow(/working directory/);
      } finally {
        await rm(worktree, { recursive: true, force: true });
      }
    });

    it('prepares a Pi chat with a verified policy while the listener is stopped', async () => {
      const h = harness(undefined, {
        capabilityResolver: {
          resolve: async () => verified,
        } as unknown as ICapabilityResolver,
      });
      h.resolveExecutionProfile.mockResolvedValue({
        runtime: 'provider-session',
        seed: { ...seed(), profile: 'pi', providerId: 'ptah-pi' },
      });
      const result = await h.ports.prepare({
        projectPath: workspace,
        mcpServerRunning: false,
      });
      expect(result.open).toMatchObject({
        piToolProfile: 'coding',
        ptahMcp: false,
        userMcp: [],
      });
    });

    it('prepares the open options from the start config and carries them to the open request', async () => {
      const resolve = jest.fn(async () => verified);
      const apply = jest.fn(async () => ({ acknowledged: true }));
      const buildSessionStartBlock = jest.fn(async () => '## Roster');
      const h = harness(undefined, {
        capabilityResolver: { resolve } as unknown as ICapabilityResolver,
        harnessPolicySync: { apply },
        memory: { buildSessionStartBlock, buildBlock: jest.fn(async () => '') },
      });
      const prepared = await h.ports.prepare({
        tabId: 'tab-1',
        projectPath: workspace,
        mcpServerRunning: true,
        systemPrompt: 'Be brief.',
        mcpServersOverride: {
          docs: { type: 'http', url: 'https://docs.example/mcp' },
        },
      });
      expect(apply).toHaveBeenCalledWith('/real', 'fp');
      expect(buildSessionStartBlock).toHaveBeenCalledWith(workspace);
      expect(prepared.open).toEqual({
        ptahMcp: true,
        userMcp: [
          {
            type: 'http',
            name: 'docs',
            url: 'https://docs.example/mcp',
            headers: [],
          },
        ],
        instructions: [
          '## Roster',
          PROVIDER_SESSION_PTAH_IDENTITY,
          'Be brief.',
        ].join('\n\n'),
      });
      const open = prepared.open;
      await h.ports.acquire(
        {
          sessionId: id,
          seed: seed(),
          approvals: h.approvals,
          ...(open ? { open } : {}),
        },
        new AbortController().signal,
      );
      expect(h.openRequests.request).toHaveBeenCalledWith(
        expect.objectContaining({ open }),
      );
    });

    it('carries the privacy switch of a custom agent to the open options, with no Ptah text', async () => {
      const buildSessionStartBlock = jest.fn(async () => '## Roster');
      const buildBlock = jest.fn(async () => '## Recall');
      const get = jest.fn(() => undefined);
      const h = harness(undefined, {
        memory: { buildSessionStartBlock, buildBlock },
        customAcpAgents: { get },
        hostCapabilities: {
          nativeCodex: false,
          providerSessions: ['custom-acp'],
        },
      });
      h.resolveExecutionProfile.mockResolvedValue({
        runtime: 'provider-session',
        seed: { ...seed(), providerId: 'acp-mine', profile: 'custom-acp' },
      });
      const prepared = await h.ports.prepare({
        tabId: 'tab-1',
        projectPath: workspace,
        prompt: 'hi',
        systemPrompt: 'Be brief.',
      });
      expect(get).toHaveBeenCalledWith('mine');
      expect(prepared.open).toEqual({
        ptahMcp: false,
        userMcp: [],
        backgroundUse: 'off',
      });
      expect(buildSessionStartBlock).not.toHaveBeenCalled();
      expect(buildBlock).not.toHaveBeenCalled();
    });

    it('refuses an unsupported option before anything resolves', async () => {
      const h = harness();
      await expect(
        h.ports.prepare({
          tabId: 'tab-1',
          projectPath: workspace,
          corpusName: 'docs',
        }),
      ).rejects.toMatchObject({
        code: 'unsupported-option',
        option: 'corpusName',
      });
      expect(h.resolveExecutionProfile).not.toHaveBeenCalled();
    });

    it('gives the process back and keeps no routing when the tab closes during the acquire (N-4)', async () => {
      const h = harness();
      let opened!: (session: ProviderSession) => void;
      h.pool.acquire.mockImplementationOnce(
        () => new Promise<ProviderSession>((resolve) => (opened = resolve)),
      );
      const acquiring = h.ports.acquire(
        { sessionId: id, tabId: 'tab-1', seed: seed(), approvals: h.approvals },
        new AbortController().signal,
      );
      await Promise.resolve();
      await h.ports.release(id, 'tab-closed');
      opened(h.live);
      await expect(acquiring).rejects.toMatchObject({ code: 'cancelled' });
      expect(h.pool.release).toHaveBeenLastCalledWith(id, 'tab-closed');
      expect(h.ports.tabId(id)).toBe(id);
      expect(h.openRequests.detachApprovals).toHaveBeenLastCalledWith(id);
      // The next open of the id starts clean: nothing marked it released.
      await expect(
        h.ports.acquire(
          {
            sessionId: id,
            tabId: 'tab-2',
            seed: seed(),
            approvals: h.approvals,
          },
          new AbortController().signal,
        ),
      ).resolves.toBe(h.live);
      expect(h.ports.tabId(id)).toBe('tab-2');
    });

    it('a broken release during an acquire does not cancel it', async () => {
      const h = harness();
      let opened!: (session: ProviderSession) => void;
      h.pool.acquire.mockImplementationOnce(
        () => new Promise<ProviderSession>((resolve) => (opened = resolve)),
      );
      const acquiring = h.ports.acquire(
        { sessionId: id, tabId: 'tab-1', seed: seed(), approvals: h.approvals },
        new AbortController().signal,
      );
      await Promise.resolve();
      await h.ports.release(id, 'broken');
      opened(h.live);
      await expect(acquiring).resolves.toBe(h.live);
      expect(h.ports.tabId(id)).toBe('tab-1');
    });
  });
});
