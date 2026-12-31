import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';

// ChatSessionService's CLI runtime import reaches a module using import.meta.url.
jest.mock('@ptah-extension/workspace-intelligence', () => ({
  ProjectType: {},
  Framework: {},
  MonorepoType: {},
  FileType: {},
}));

import {
  CHAT_DELEGATE_FIRST_PERSONA,
  type ChatContinueParams,
  type SessionId,
} from '@ptah-extension/shared';
import { ChatSessionService } from './chat-session.service';
import { ChatSlashCommandRouterService } from './chat-slash-command-router.service';

const sessionId = '11111111-1111-4111-8111-111111111111' as SessionId;
const tabId = '22222222-2222-4222-8222-222222222222';
const workspacePath = mkdtempSync(join(tmpdir(), 'ptah-slash-persona-'));
afterAll(() => rmSync(workspacePath, { recursive: true, force: true }));
const persona = 'Head of engineering persona';

function harness(live: boolean, stored?: { questionCards?: string }) {
  const executeSlashCommand = jest
    .fn()
    .mockResolvedValue((async function* () {})());
  const resumeSession = jest.fn();
  const interruptSession = jest.fn().mockResolvedValue(undefined);
  const sdkAdapter = {
    isSessionActive: jest.fn().mockReturnValue(live),
    executeSlashCommand,
    resumeSession,
    interruptSession,
  };
  const streamBroadcaster = {
    isStreaming: jest.fn().mockReturnValue(live),
    streamEventsToWebview: jest.fn(),
  };
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const sdkContext = {
    isMcpServerRunning: jest.fn().mockReturnValue(false),
    resolveEnhancedPromptsContent: jest.fn().mockResolvedValue(undefined),
  };
  const webviewManager = {
    broadcastMessage: jest.fn().mockResolvedValue(undefined),
  };
  const router = Object.assign(
    Object.create(ChatSlashCommandRouterService.prototype),
    {
      logger,
      webviewManager,
      modelSettings: {
        selectedModel: { get: jest.fn().mockReturnValue('default') },
      },
      sdkAdapter,
      metadata: { get: jest.fn().mockResolvedValue(stored) },
      slashCommandInterceptor: {
        intercept: jest.fn((prompt: string) =>
          prompt === '/clear'
            ? { action: 'native', commandName: 'clear' }
            : { action: 'new-query', rawCommand: prompt },
        ),
      },
      sdkContext,
      streamBroadcaster,
      workspaceProviderProfileResolver: {
        resolveStoredModel: jest.fn(
          (_path: string, model: string) => model || 'default',
        ),
        resolveProviderProfileForWorkspace: jest
          .fn()
          .mockResolvedValue(undefined),
      },
    },
  ) as ChatSlashCommandRouterService;
  const service = Object.assign(Object.create(ChatSessionService.prototype), {
    driverLock: createFakeDriverLockCoordinator(),
    activeLiveRestarts: new Set(),
    pendingLevelCaps: new Set(),
    logger,
    ptahCli: {
      handleContinue: jest
        .fn()
        .mockResolvedValue({ error: '__NOT_PTAH_CLI__' }),
    },
    historyRead: {
      resolveSessionFolder: jest.fn().mockResolvedValue(workspacePath),
    },
    sdkContext,
    sdkAdapter,
    streamBroadcaster,
    slashCommandRouter: router,
    // Ambient host (no account service): the gate reads local metadata only,
    // and a session without an account binding is admitted.
    sessionMetadataStore: { get: jest.fn().mockResolvedValue(undefined) },
    workspaceProvider: createMockWorkspaceProvider({
      folders: [workspacePath],
    }),
    platformInfo: {
      type: 'cli',
      extensionPath: '/tmp/ptah-app',
      globalStoragePath: '/tmp/ptah-storage',
      workspaceStoragePath: '/tmp/ptah-workspace-storage',
    },
    sentryService: { captureException: jest.fn() },
  }) as ChatSessionService;
  return {
    service,
    router,
    executeSlashCommand,
    resumeSession,
    interruptSession,
  };
}

function params(prompt: string, systemPrompt?: string): ChatContinueParams {
  return {
    sessionId,
    tabId,
    workspacePath,
    prompt,
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
  };
}

describe('slash command persona on chat:continue', () => {
  it.each([
    ['inactive session', false],
    ['active session', true],
  ])('keeps the exact persona for an %s', async (_state, live) => {
    const h = harness(live);
    expect(
      await h.service.continueSession(params('/compact', persona)),
    ).toEqual({ success: true, sessionId });
    expect(h.executeSlashCommand).toHaveBeenCalledTimes(1);
    expect(
      h.executeSlashCommand.mock.calls[0][2].sessionConfig.systemPrompt,
    ).toBe(persona);
    expect(h.resumeSession).not.toHaveBeenCalled();
    expect(h.interruptSession).not.toHaveBeenCalled();
  });

  it.each([
    ['absent', undefined],
    ['empty', ''],
  ])(
    'omits the systemPrompt key when it is %s',
    async (_state, systemPrompt) => {
      const h = harness(false);
      await h.service.continueSession(params('/compact', systemPrompt));
      expect(h.executeSlashCommand).toHaveBeenCalledTimes(1);
      expect(
        h.executeSlashCommand.mock.calls[0][2].sessionConfig,
      ).not.toHaveProperty('systemPrompt');
    },
  );

  it.each([
    [
      'the stored mode when the tab sends none',
      { questionCards: 'page' },
      undefined,
      'page',
    ],
    ['no mode for a normal chat', undefined, undefined, undefined],
    [
      'a damaged stored value as none',
      { questionCards: 'sidebar' },
      undefined,
      undefined,
    ],
    ['the mode the tab sends', undefined, 'page' as const, 'page'],
    [
      'an explicit cards over the stored page',
      { questionCards: 'page' },
      'cards' as const,
      'cards',
    ],
  ])('a slash command carries %s', async (_name, stored, sent, expected) => {
    const h = harness(false, stored);
    await h.service.continueSession({
      ...params('/compact'),
      ...(sent ? { questionCards: sent } : {}),
    });
    const config = h.executeSlashCommand.mock.calls[0][2].sessionConfig;
    if (expected) expect(config.questionCards).toBe(expected);
    else expect(config).not.toHaveProperty('questionCards');
  });

  it('keeps /clear native and never relaunches a query', async () => {
    const h = harness(false);
    expect(await h.service.continueSession(params('/clear', persona))).toEqual({
      success: true,
      sessionId,
    });
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
    expect(h.resumeSession).not.toHaveBeenCalled();
  });

  it('forwards derived delegate-first persona on a follow-up slash command when neither systemPrompt nor delegateFirst is sent', async () => {
    const h = harness(false);
    Object.assign(h.service, {
      delegateFirst: {
        sessionState: jest.fn().mockReturnValue({
          kind: 'chat',
          mode: 'delegate-first',
        }),
      },
    });
    expect(await h.service.continueSession(params('/compact'))).toEqual({
      success: true,
      sessionId,
    });
    expect(h.executeSlashCommand).toHaveBeenCalledTimes(1);
    expect(
      h.executeSlashCommand.mock.calls[0][2].sessionConfig.systemPrompt,
    ).toBe(CHAT_DELEGATE_FIRST_PERSONA);
  });

  it('marks knownSessionChild via isDelegateFirstChildSession and omits delegate-first persona on slash command restarts', async () => {
    const h = harness(false);
    Object.assign(h.service, {
      delegateFirst: {
        sessionState: jest.fn().mockReturnValue({
          kind: 'child',
        }),
      },
    });
    expect(await h.service.continueSession(params('/compact'))).toEqual({
      success: true,
      sessionId,
    });
    expect(h.executeSlashCommand).toHaveBeenCalledTimes(1);
    const callOptions = h.executeSlashCommand.mock.calls[0][2];
    expect(callOptions.knownSessionChild).toBe(true);
    expect(callOptions.continuationRedelivery).toBeUndefined();
    expect(callOptions.sessionConfig).not.toHaveProperty('systemPrompt');
  });

  it('hands the live level of the chat to the relaunch', async () => {
    const h = harness(true);
    const record = { tabId, permissionLevel: 'ask' };
    Object.assign(h.service, {
      handoffLifecycle: { find: () => record },
      globalPermissions: { getPermissionLevel: () => 'yolo' },
    });
    let level: string | undefined;
    h.executeSlashCommand.mockImplementationOnce(
      async (_id, _command, config) => {
        level = config.resolvePermissionLevel?.();
        return (async function* () {})();
      },
    );
    await h.service.continueSession(params('/compact'));
    expect(level).toBe('ask');
  });
});
