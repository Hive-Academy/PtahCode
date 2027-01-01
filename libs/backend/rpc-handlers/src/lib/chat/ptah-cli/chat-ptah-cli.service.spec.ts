import 'reflect-metadata';
import { createPinFixture } from '../../../test-utils/user-lane-pin-fixture';

import * as path from 'path';

// `fs/promises` exports are non-configurable, so jest.spyOn cannot wrap them —
// the module has to be mocked outright.
jest.mock('fs/promises', () => ({
  readdir: jest.fn(),
  access: jest.fn(),
}));

import * as fs from 'fs/promises';

const mockReaddir = fs.readdir as unknown as jest.Mock;
const mockAccess = fs.access as unknown as jest.Mock;

function enoent(): Error {
  return Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
}

jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  CLI_AGENT_RUNTIME_TOKENS: {
    SDK_PTAH_CLI_REGISTRY: Symbol.for('PtahCliRegistry'),
  },
}));

import type { Logger } from '@ptah-extension/vscode-core';
import type { PtahCliRegistry } from '@ptah-extension/cli-agent-runtime';
import type { SdkAgentAdapter } from '@ptah-extension/agent-sdk';
import type { CodeExecutionMCP } from '@ptah-extension/vscode-lm-tools';
import { VOICE_AGENT_PREFERENCES_HEADING } from '@ptah-extension/shared';
import type {
  ChatStartParams,
  ChatContinueParams,
  ChatAbortParams,
  ProviderProfile,
  SessionId,
} from '@ptah-extension/shared';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';

import { ChatPtahCliService } from './chat-ptah-cli.service';
import type { ChatSdkContextService } from '../session/chat-sdk-context.service';

const TAB_UUID = '11111111-2222-4333-8444-555555555555';
const SESSION_UUID = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const AGENT_ID = 'pc-test-001';

interface Suite {
  service: ChatPtahCliService;
  logger: MockLogger;
  codeExecutionMcp: jest.Mocked<
    Pick<CodeExecutionMCP, 'ensureRegisteredForSubagents'>
  >;
  registry: jest.Mocked<
    Pick<
      PtahCliRegistry,
      'getProfile' | 'releaseProfile' | 'listAgents' | 'acceptsImageInput'
    >
  >;
  agentAdapter: jest.Mocked<
    Pick<
      SdkAgentAdapter,
      | 'startChatSession'
      | 'sendMessageToSession'
      | 'endSession'
      | 'isSessionActive'
    >
  >;
  sdkContext: jest.Mocked<
    Pick<
      ChatSdkContextService,
      | 'isMcpServerRunning'
      | 'resolveEnhancedPromptsContent'
      | 'resolvePluginPaths'
    >
  >;
  profile: ProviderProfile;
}

function makeSuite(pins?: ReturnType<typeof createPinFixture>): Suite {
  const logger = createMockLogger();

  const profile: ProviderProfile = {
    providerId: 'z-ai',
    authEnv: {
      ANTHROPIC_BASE_URL: 'https://api.kimi.ai/coding/',
      ANTHROPIC_AUTH_TOKEN: 'sk-test',
    },
    model: 'claude-sonnet-4-20250514',
    baseUrl: 'https://api.kimi.ai/coding/',
    cliJsPath: '/tmp/cli.js',
  };

  const codeExecutionMcp = {
    // Resolves with an outcome since TASK_2026_332 — `registered: false` is a
    // normal answer the caller must read, not an exception it can wait for.
    ensureRegisteredForSubagents: jest
      .fn()
      .mockResolvedValue({ registered: true }),
  } as jest.Mocked<Pick<CodeExecutionMCP, 'ensureRegisteredForSubagents'>>;

  const registry = {
    getProfile: jest.fn().mockResolvedValue(profile),
    releaseProfile: jest.fn().mockResolvedValue(undefined),
    acceptsImageInput: jest.fn().mockResolvedValue(true),
    listAgents: jest.fn().mockResolvedValue([
      {
        id: AGENT_ID,
        name: 'Test CLI Agent',
        providerName: 'Kimi Code',
        providerId: 'z-ai',
        hasApiKey: true,
        hasStoredKey: true,
        status: 'available',
        enabled: true,
        modelCount: 1,
      },
    ]),
  } as unknown as jest.Mocked<
    Pick<
      PtahCliRegistry,
      'getProfile' | 'releaseProfile' | 'listAgents' | 'acceptsImageInput'
    >
  >;

  const stream: AsyncIterable<unknown> = {
    [Symbol.asyncIterator]: () => ({
      next: () => Promise.resolve({ done: true, value: undefined }),
    }),
  };

  const agentAdapter = {
    startChatSession: jest.fn().mockResolvedValue(stream),
    sendMessageToSession: jest.fn().mockResolvedValue(undefined),
    endSession: jest.fn(),
    isSessionActive: jest.fn().mockReturnValue(true),
  } as unknown as jest.Mocked<
    Pick<
      SdkAgentAdapter,
      | 'startChatSession'
      | 'sendMessageToSession'
      | 'endSession'
      | 'isSessionActive'
    >
  >;

  const sdkContext = {
    isMcpServerRunning: jest.fn().mockReturnValue(false),
    resolveEnhancedPromptsContent: jest.fn().mockResolvedValue(undefined),
    resolvePluginPaths: jest.fn().mockReturnValue([]),
  } as jest.Mocked<
    Pick<
      ChatSdkContextService,
      | 'isMcpServerRunning'
      | 'resolveEnhancedPromptsContent'
      | 'resolvePluginPaths'
    >
  >;

  const service = new ChatPtahCliService(
    logger as unknown as Logger,
    codeExecutionMcp as unknown as CodeExecutionMCP,
    registry as unknown as PtahCliRegistry,
    agentAdapter as unknown as SdkAgentAdapter,
    sdkContext as unknown as ChatSdkContextService,
    pins?.recorder,
  );

  return {
    service,
    logger,
    codeExecutionMcp,
    registry,
    agentAdapter,
    sdkContext,
    profile,
  };
}

describe('ChatPtahCliService', () => {
  it('records before start, binds the resolved session and undoes a rejected continuation', async () => {
    const pins = createPinFixture();
    const s = makeSuite(pins);
    s.agentAdapter.startChatSession.mockImplementationOnce(async () => {
      expect(pins.verify(TAB_UUID, 'codex')).toBe('named');
      return {
        async *[Symbol.asyncIterator]() {
          /* empty stream */
        },
      };
    });
    await s.service.handleStart({
      tabId: TAB_UUID,
      workspacePath: '/tmp/ws',
      ptahCliId: AGENT_ID,
      prompt: 'use codex',
    });
    s.service.setSdkSessionId(TAB_UUID, SESSION_UUID);
    expect(pins.verify(SESSION_UUID, 'codex')).toBe('named');
    expect(pins.verify(AGENT_ID, 'codex')).toBe('not-named');
    s.agentAdapter.sendMessageToSession.mockImplementationOnce(async () => {
      expect(pins.verify(SESSION_UUID, 'antigravity')).toBe('named');
      throw new Error('rejected');
    });
    await expect(
      s.service.handleContinue({
        tabId: TAB_UUID,
        sessionId: SESSION_UUID as SessionId,
        prompt: 'use antigravity',
      }),
    ).rejects.toThrow('rejected');
    expect(pins.verify(SESSION_UUID, 'codex')).toBe('named');
  });
  it('redacts the startup preferences on failed spawn, lease cleanup and live send', async () => {
    const s = makeSuite();
    const start = {
      prompt: 'hi',
      tabId: TAB_UUID,
      workspacePath: '/tmp/ws',
      ptahCliId: AGENT_ID,
      options: {
        systemPrompt:
          'rules\n\n' + VOICE_AGENT_PREFERENCES_HEADING + '\nBe brief',
      },
    } as ChatStartParams;
    const rejection = new Error('Invalid Be brief');
    s.agentAdapter.startChatSession.mockRejectedValueOnce(rejection);
    s.registry.releaseProfile.mockRejectedValueOnce(
      new Error('release failed'),
    );
    const safe = 'The provider rejected the session instructions.';
    await expect(s.service.handleStart(start)).rejects.toThrow(safe);
    expect(JSON.stringify(s.logger.warn.mock.calls)).not.toContain('Be brief');
    await s.service.handleStart(start);
    s.service.setSdkSessionId(TAB_UUID, SESSION_UUID);
    s.agentAdapter.sendMessageToSession.mockRejectedValueOnce(rejection);
    await expect(
      s.service.handleContinue({
        prompt: 'more',
        tabId: TAB_UUID,
        sessionId: SESSION_UUID as SessionId,
      } as ChatContinueParams),
    ).rejects.toThrow(safe);
  });

  describe('handleStart', () => {
    it('resolves profile via registry and forwards to SdkAgentAdapter.startChatSession', async () => {
      const s = makeSuite();
      const params: ChatStartParams = {
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams;

      const out = await s.service.handleStart(params);

      // The tab id is the proxy lease key: each session holds its own lease
      // on the agent's proxy, so a later session cannot stop it (B10 proxy).
      expect(s.registry.getProfile).toHaveBeenCalledWith(AGENT_ID, TAB_UUID);
      expect(s.agentAdapter.startChatSession).toHaveBeenCalledWith(
        expect.objectContaining({
          tabId: TAB_UUID,
          providerProfile: s.profile,
          projectPath: '/tmp/ws',
          workspaceId: '/tmp/ws',
        }),
      );
      expect(out.result).toEqual({ success: true });
      expect(out.stream).toBeDefined();
      expect(out.tabId).toBe(TAB_UUID);
      expect(s.service.hasSession(TAB_UUID)).toBe(true);
      expect(s.service.getAgentId(TAB_UUID)).toBe(AGENT_ID);
      expect(s.service.getSessionName(TAB_UUID)).toMatch(/^Session /);
      expect(s.agentAdapter.startChatSession).toHaveBeenCalledWith(
        expect.objectContaining({
          name: undefined,
          sessionName: s.service.getSessionName(TAB_UUID),
        }),
      );
    });

    it('passes the inline images of the first turn to startChatSession', async () => {
      const s = makeSuite();
      const images = [{ data: 'aGk=', mediaType: 'image/png' }];

      await s.service.handleStart({
        prompt: 'describe this',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
        options: { images },
      } as ChatStartParams);

      expect(s.agentAdapter.startChatSession).toHaveBeenCalledWith(
        expect.objectContaining({ images }),
      );
    });

    it('refuses images for a provider that is not known to read them, before any lease', async () => {
      const s = makeSuite();
      s.registry.acceptsImageInput.mockResolvedValueOnce(false);

      const out = await s.service.handleStart({
        prompt: 'describe this',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
        options: { images: [{ data: 'aGk=', mediaType: 'image/png' }] },
      } as ChatStartParams);

      expect(out.result).toMatchObject({
        success: false,
        attachmentsNeverAdmitted: true,
        error: expect.stringContaining('does not report which of its models'),
      });
      expect(s.registry.getProfile).not.toHaveBeenCalled();
      expect(s.agentAdapter.startChatSession).not.toHaveBeenCalled();
    });

    it('retains the exact conversation name passed to startChatSession', async () => {
      const s = makeSuite();
      const conversationName = 'Review the billing flow';

      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
        name: conversationName,
      } as ChatStartParams);

      expect(s.agentAdapter.startChatSession).toHaveBeenCalledWith(
        expect.objectContaining({
          name: conversationName,
          sessionName: conversationName,
        }),
      );
      expect(s.service.getSessionName(TAB_UUID)).toBe(conversationName);
    });

    it('returns failure result when registry.getProfile returns undefined', async () => {
      const s = makeSuite();
      s.registry.getProfile.mockResolvedValueOnce(undefined);

      const out = await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);

      expect(out.result.success).toBe(false);
      expect(s.agentAdapter.startChatSession).not.toHaveBeenCalled();
    });

    // -----------------------------------------------------------------------
    // TASK_2026_326 — the lease taken by `getProfile` is only ever given back
    // through a session entry, and the entry is written AFTER the spawn. A
    // spawn that throws therefore used to strand the reference for the life of
    // the host: refCount never returned to zero, so the proxy's listening
    // socket stayed up and the next attempt on the same agent took a second
    // one. The release must happen exactly once, and it must not swallow or
    // replace the failure the caller is waiting to hear about.
    // -----------------------------------------------------------------------

    it('releases the proxy lease exactly once when startChatSession rejects, and rethrows', async () => {
      const s = makeSuite();
      const boom = new Error('cli spawn failed');
      s.agentAdapter.startChatSession.mockRejectedValueOnce(boom);

      await expect(
        s.service.handleStart({
          prompt: 'hi',
          tabId: TAB_UUID,
          workspacePath: '/tmp/ws',
          ptahCliId: AGENT_ID,
        } as ChatStartParams),
      ).rejects.toBe(boom);

      expect(s.registry.releaseProfile).toHaveBeenCalledTimes(1);
      expect(s.registry.releaseProfile).toHaveBeenCalledWith(TAB_UUID);
      // No entry was written, so nothing can release it a second time later.
      expect(s.service.hasSession(TAB_UUID)).toBe(false);
    });

    it('releases the proxy lease when a non-string name throws during resolution', async () => {
      // `ChatStartParamsSchema` is `.passthrough()` and does not validate
      // `name`, so a non-string value reaches `name?.trim()`. That throw must
      // land inside the lease guard, not before it.
      const s = makeSuite();

      await expect(
        s.service.handleStart({
          prompt: 'hi',
          tabId: TAB_UUID,
          workspacePath: '/tmp/ws',
          ptahCliId: AGENT_ID,
          name: 42 as unknown as string,
        } as ChatStartParams),
      ).rejects.toBeInstanceOf(TypeError);

      expect(s.registry.releaseProfile).toHaveBeenCalledTimes(1);
      expect(s.registry.releaseProfile).toHaveBeenCalledWith(TAB_UUID);
      expect(s.agentAdapter.startChatSession).not.toHaveBeenCalled();
      expect(s.service.hasSession(TAB_UUID)).toBe(false);
    });

    it('releases the proxy lease when the registry listing rejects before the spawn', async () => {
      const s = makeSuite();
      const boom = new Error('registry unreachable');
      s.registry.listAgents.mockRejectedValueOnce(boom);

      await expect(
        s.service.handleStart({
          prompt: 'hi',
          tabId: TAB_UUID,
          workspacePath: '/tmp/ws',
          ptahCliId: AGENT_ID,
        } as ChatStartParams),
      ).rejects.toBe(boom);

      expect(s.registry.releaseProfile).toHaveBeenCalledTimes(1);
      expect(s.registry.releaseProfile).toHaveBeenCalledWith(TAB_UUID);
      expect(s.agentAdapter.startChatSession).not.toHaveBeenCalled();
      expect(s.service.hasSession(TAB_UUID)).toBe(false);
    });

    it('releases the proxy lease when the pre-spawn MCP registration rejects', async () => {
      const s = makeSuite();
      s.sdkContext.isMcpServerRunning.mockReturnValue(true);
      const boom = new Error('could not write .mcp.json');
      s.codeExecutionMcp.ensureRegisteredForSubagents.mockRejectedValueOnce(
        boom,
      );

      await expect(
        s.service.handleStart({
          prompt: 'hi',
          tabId: TAB_UUID,
          workspacePath: '/tmp/ws',
          ptahCliId: AGENT_ID,
        } as ChatStartParams),
      ).rejects.toBe(boom);

      expect(s.registry.releaseProfile).toHaveBeenCalledWith(TAB_UUID);
      expect(s.agentAdapter.startChatSession).not.toHaveBeenCalled();
    });

    /**
     * TASK_2026_332, kept after TASK_2026_979 B19 made the call a readiness
     * answer: a server reported not ready (being torn down) must not be
     * advertised to the spawn as running.
     */
    it('spawns with mcpServerRunning FALSE when the server is not ready', async () => {
      const s = makeSuite();
      s.sdkContext.isMcpServerRunning.mockReturnValue(true);
      s.codeExecutionMcp.ensureRegisteredForSubagents.mockResolvedValue({
        registered: false,
        reason: 'not-started',
      });

      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);

      expect(s.agentAdapter.startChatSession).toHaveBeenCalledWith(
        expect.objectContaining({ mcpServerRunning: false }),
      );
      // The spawn still happens — an unready server must not cost the user
      // their turn, which is why this reports instead of rejecting.
      expect(s.registry.releaseProfile).not.toHaveBeenCalled();
    });

    it('spawns with mcpServerRunning TRUE once the server is ready', async () => {
      const s = makeSuite();
      s.sdkContext.isMcpServerRunning.mockReturnValue(true);
      s.codeExecutionMcp.ensureRegisteredForSubagents.mockResolvedValue({
        registered: true,
      });

      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);

      expect(s.agentAdapter.startChatSession).toHaveBeenCalledWith(
        expect.objectContaining({ mcpServerRunning: true }),
      );
    });

    it('still surfaces the original failure when the lease release itself fails', async () => {
      const s = makeSuite();
      const boom = new Error('cli spawn failed');
      s.agentAdapter.startChatSession.mockRejectedValueOnce(boom);
      s.registry.releaseProfile.mockRejectedValueOnce(
        new Error('proxy would not stop'),
      );

      await expect(
        s.service.handleStart({
          prompt: 'hi',
          tabId: TAB_UUID,
          workspacePath: '/tmp/ws',
          ptahCliId: AGENT_ID,
        } as ChatStartParams),
      ).rejects.toBe(boom);

      expect(s.logger.warn).toHaveBeenCalled();
    });

    it('does not release the lease on a successful start', async () => {
      const s = makeSuite();

      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);

      expect(s.registry.releaseProfile).not.toHaveBeenCalled();
    });
  });

  describe('handleContinue', () => {
    it('returns __NOT_PTAH_CLI__ when session is not mapped to a Ptah CLI agent', async () => {
      const s = makeSuite();

      const out = await s.service.handleContinue({
        prompt: 'more',
        sessionId: SESSION_UUID as SessionId,
        tabId: TAB_UUID,
      } as ChatContinueParams);

      expect(out).toEqual({ success: false, error: '__NOT_PTAH_CLI__' });
      expect(s.agentAdapter.sendMessageToSession).not.toHaveBeenCalled();
    });

    it('forwards the prompt with its reminder block when the session is a known Ptah CLI session', async () => {
      const s = makeSuite();
      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);
      s.service.setSdkSessionId(TAB_UUID, SESSION_UUID);

      const prompt = 'more\n\n<system-reminder>\nSpeak.\n</system-reminder>';
      const out = await s.service.handleContinue({
        prompt,
        sessionId: SESSION_UUID as SessionId,
        tabId: TAB_UUID,
      } as ChatContinueParams);

      expect(s.agentAdapter.sendMessageToSession).toHaveBeenCalledWith(
        SESSION_UUID,
        prompt,
        { files: [] },
      );
      expect(out.success).toBe(true);
      expect(out.sessionId).toBe(SESSION_UUID);
    });

    it('returns failure when SdkAgentAdapter reports the session not active', async () => {
      const s = makeSuite();
      s.agentAdapter.isSessionActive.mockReturnValueOnce(false);
      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);
      s.service.setSdkSessionId(TAB_UUID, SESSION_UUID);

      const out = await s.service.handleContinue({
        prompt: 'more',
        sessionId: SESSION_UUID as SessionId,
        tabId: TAB_UUID,
      } as ChatContinueParams);

      expect(out.success).toBe(false);
      expect(s.agentAdapter.sendMessageToSession).not.toHaveBeenCalled();
    });

    it('refuses a registered CLI tab continuing a session the tab does not own (recheck C)', async () => {
      const OTHER_SESSION = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
      const s = makeSuite();
      s.agentAdapter.isSessionActive.mockReturnValue(true);
      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);
      s.service.setSdkSessionId(TAB_UUID, SESSION_UUID);

      const out = await s.service.handleContinue({
        prompt: 'x',
        tabId: TAB_UUID,
        sessionId: OTHER_SESSION as SessionId,
        files: ['/up/a.txt'],
      } as ChatContinueParams);

      expect(out.success).toBe(false);
      expect(out.error).not.toBe('__NOT_PTAH_CLI__');
      expect(out.error).toContain(AGENT_ID);
      expect(s.agentAdapter.sendMessageToSession).not.toHaveBeenCalled();
    });

    it('refuses a tab fallback before the tab has a resolved SDK session', async () => {
      const s = makeSuite();
      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);

      const out = await s.service.handleContinue({
        prompt: 'x',
        tabId: TAB_UUID,
        sessionId: SESSION_UUID as SessionId,
        files: ['/up/a.txt'],
      } as ChatContinueParams);

      expect(out.success).toBe(false);
      expect(out.error).not.toBe('__NOT_PTAH_CLI__');
      expect(out.error).toContain(AGENT_ID);
      expect(s.agentAdapter.sendMessageToSession).not.toHaveBeenCalled();
    });

    it('dispatches by session key even without a resolved tab id', async () => {
      const s = makeSuite();
      s.service.registerResumedSession(SESSION_UUID, AGENT_ID, TAB_UUID, '/ws');

      const out = await s.service.handleContinue({
        prompt: 'more',
        tabId: TAB_UUID,
        sessionId: SESSION_UUID as SessionId,
      } as ChatContinueParams);

      expect(s.agentAdapter.sendMessageToSession).toHaveBeenCalledWith(
        SESSION_UUID,
        'more',
        { files: [] },
      );
      expect(out.success).toBe(true);
    });

    it('refuses a follow-up with images for a provider that is not known to read them', async () => {
      const s = makeSuite();
      s.service.registerResumedSession(SESSION_UUID, AGENT_ID, TAB_UUID, '/ws');
      s.registry.acceptsImageInput.mockResolvedValueOnce(false);

      const out = await s.service.handleContinue({
        prompt: 'and this one',
        tabId: TAB_UUID,
        sessionId: SESSION_UUID as SessionId,
        images: [{ data: 'aGk=', mediaType: 'image/png' }],
      } as ChatContinueParams);

      expect(out).toMatchObject({
        success: false,
        attachmentsNeverAdmitted: true,
        error: expect.stringContaining('does not report which of its models'),
      });
      expect(s.agentAdapter.sendMessageToSession).not.toHaveBeenCalled();
    });

    it('forwards inline images of a follow-up turn to the session', async () => {
      const s = makeSuite();
      s.service.registerResumedSession(SESSION_UUID, AGENT_ID, TAB_UUID, '/ws');
      const images = [{ data: 'aGk=', mediaType: 'image/png' }];

      const out = await s.service.handleContinue({
        prompt: 'and this one',
        tabId: TAB_UUID,
        sessionId: SESSION_UUID as SessionId,
        images,
      } as ChatContinueParams);

      expect(s.agentAdapter.sendMessageToSession).toHaveBeenCalledWith(
        SESSION_UUID,
        'and this one',
        { files: [], images },
      );
      expect(out.success).toBe(true);
    });
  });

  describe('handleAbort', () => {
    it('returns __NOT_PTAH_CLI__ when sessionId is not tracked', async () => {
      const s = makeSuite();

      const out = await s.service.handleAbort({
        sessionId: SESSION_UUID as SessionId,
      } as ChatAbortParams);

      expect(out).toEqual({ success: false, error: '__NOT_PTAH_CLI__' });
      expect(s.agentAdapter.endSession).not.toHaveBeenCalled();
    });

    it('ends the session on the adapter and forgets it', async () => {
      const s = makeSuite();
      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);
      s.service.trackSession(TAB_UUID, SESSION_UUID);

      const out = await s.service.handleAbort({
        sessionId: SESSION_UUID as SessionId,
        source: 'stop-button',
      } as ChatAbortParams);

      expect(s.agentAdapter.endSession).toHaveBeenCalledWith(
        SESSION_UUID,
        'user-stop',
      );
      expect(out).toEqual({ success: true });
      expect(s.service.hasSession(SESSION_UUID)).toBe(false);
      // The lease was taken under the tab id at start; abort arrives under
      // the real session id and must release that same lease.
      expect(s.registry.releaseProfile).toHaveBeenCalledWith(TAB_UUID);
    });

    it('ends an unspecified abort as internal-abort', async () => {
      const s = makeSuite();
      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);
      s.service.trackSession(TAB_UUID, SESSION_UUID);

      await s.service.handleAbort({ sessionId: SESSION_UUID as SessionId });

      expect(s.agentAdapter.endSession).toHaveBeenCalledWith(
        SESSION_UUID,
        'internal-abort',
      );
    });
  });

  describe('map probes', () => {
    it('trackSession maps real session UUID back to the same agent entry', async () => {
      const s = makeSuite();
      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);

      s.service.trackSession(TAB_UUID, SESSION_UUID);

      expect(s.service.hasSession(SESSION_UUID)).toBe(true);
      expect(s.service.getAgentId(SESSION_UUID)).toBe(AGENT_ID);
    });

    it('setSdkSessionId / getSdkSessionId roundtrip', () => {
      const s = makeSuite();
      s.service.setSdkSessionId(TAB_UUID, SESSION_UUID);
      expect(s.service.getSdkSessionId(TAB_UUID)).toBe(SESSION_UUID);
    });

    it('isPtahCliSession recognises keys and resolved SDK ids only', async () => {
      const s = makeSuite();
      await s.service.handleStart({
        prompt: 'hi',
        tabId: TAB_UUID,
        workspacePath: '/tmp/ws',
        ptahCliId: AGENT_ID,
      } as ChatStartParams);

      expect(s.service.isPtahCliSession(TAB_UUID)).toBe(true);
      expect(s.service.isPtahCliSession(SESSION_UUID)).toBe(false);

      s.service.setSdkSessionId(TAB_UUID, SESSION_UUID);

      expect(s.service.isPtahCliSession(SESSION_UUID)).toBe(true);
      expect(
        s.service.isPtahCliSession('77777777-8888-4999-8aaa-bbbbbbbbbbbb'),
      ).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // TASK_2026_295 — probeSubagentTranscript must not confuse "not there" with
  // "could not look".
  //
  // The transcript path is built with path.join(projectsDir, projectDir,
  // parentSessionId, 'subagents', `agent-${agentId}.jsonl`). path.join
  // SILENTLY COLLAPSES a zero-length segment, so an empty parentSessionId used
  // to probe `<projectsDir>/<projectDir>/subagents/agent-<id>.jsonl` — a path
  // that cannot exist — and report a confident "no transcript". The caller
  // then destroyed the resume record permanently.
  // -------------------------------------------------------------------------

  describe('probeSubagentTranscript', () => {
    beforeEach(() => {
      mockReaddir.mockReset();
      mockAccess.mockReset();
      // Default: the workspace resolves to a project dir and the transcript is
      // there. Each test narrows from this baseline.
      mockReaddir.mockResolvedValue(['-tmp-ws']);
      mockAccess.mockResolvedValue(undefined);
    });

    it('collapse guard: path.join really does swallow an empty segment', () => {
      // Pins the platform behaviour the guard exists for. If this ever stops
      // holding, the guard is still correct but its rationale changed.
      expect(path.join('a', 'b', '', 'subagents', 'agent-x.jsonl')).toBe(
        path.join('a', 'b', 'subagents', 'agent-x.jsonl'),
      );
    });

    it('returns "indeterminate" for an empty parentSessionId without touching the disk', async () => {
      const s = makeSuite();

      await expect(
        s.service.probeSubagentTranscript('/tmp/ws', '', 'abc1234'),
      ).resolves.toBe('indeterminate');

      expect(mockReaddir).not.toHaveBeenCalled();
      expect(mockAccess).not.toHaveBeenCalled();
    });

    it('returns "indeterminate" for an empty agentId', async () => {
      const s = makeSuite();

      await expect(
        s.service.probeSubagentTranscript('/tmp/ws', SESSION_UUID, ''),
      ).resolves.toBe('indeterminate');
    });

    it('returns "indeterminate" for a parentSessionId carrying a path separator', async () => {
      const s = makeSuite();

      await expect(
        s.service.probeSubagentTranscript('/tmp/ws', '../..', 'abc1234'),
      ).resolves.toBe('indeterminate');
      expect(mockAccess).not.toHaveBeenCalled();
    });

    it('returns "indeterminate" when the projects directory cannot be read', async () => {
      const s = makeSuite();
      mockReaddir.mockRejectedValue(enoent());

      await expect(
        s.service.probeSubagentTranscript('/tmp/ws', SESSION_UUID, 'abc1234'),
      ).resolves.toBe('indeterminate');
    });

    it('returns "indeterminate" when no project directory matches the workspace', async () => {
      const s = makeSuite();
      mockReaddir.mockResolvedValue(['-some-other-workspace']);

      await expect(
        s.service.probeSubagentTranscript('/tmp/ws', SESSION_UUID, 'abc1234'),
      ).resolves.toBe('indeterminate');
    });

    it('returns "absent" only when the resolved transcript path is genuinely missing', async () => {
      const s = makeSuite();
      mockAccess.mockRejectedValue(enoent());

      await expect(
        s.service.probeSubagentTranscript('/tmp/ws', SESSION_UUID, 'abc1234'),
      ).resolves.toBe('absent');

      // The probed path carries the session id as its own segment — this is
      // exactly what the collapsed empty segment used to erase.
      expect(String(mockAccess.mock.calls[0]?.[0])).toContain(SESSION_UUID);
    });

    it('returns "indeterminate" when access fails for a reason other than absence', async () => {
      const s = makeSuite();
      mockAccess.mockRejectedValue(
        Object.assign(new Error('EACCES'), { code: 'EACCES' }),
      );

      await expect(
        s.service.probeSubagentTranscript('/tmp/ws', SESSION_UUID, 'abc1234'),
      ).resolves.toBe('indeterminate');
    });

    it('returns "present" when the transcript is readable', async () => {
      const s = makeSuite();

      await expect(
        s.service.probeSubagentTranscript('/tmp/ws', SESSION_UUID, 'abc1234'),
      ).resolves.toBe('present');
    });
  });
});
