/**
 * The project-page question mode (`questionCards: 'page'`) is stored in the
 * session metadata, so every path that rebuilds a session keeps it: the
 * watchdog recovery, the cancelled-continuation recovery, rewind activation,
 * a handoff launch and an app restart. A normal chat stores nothing and keeps
 * its question cards.
 */
import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

jest.mock('@ptah-extension/workspace-intelligence', () => ({
  ProjectType: {},
  Framework: {},
  MonorepoType: {},
  FileType: {},
}));

import type { SessionId } from '@ptah-extension/shared';
import { ChatSessionService } from './chat-session.service';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';

const sessionId = '11111111-1111-4111-8111-111111111111' as SessionId;
const tabId = '22222222-2222-4222-8222-222222222222';
const workspacePath = mkdtempSync(join(tmpdir(), 'ptah-question-cards-'));
afterAll(() => rmSync(workspacePath, { recursive: true, force: true }));

/** What the store holds for the session: a wizard record, a normal one, a damaged one. */
type Stored = Record<string, unknown> | undefined;

function service(stored: Stored) {
  const resumeSession = jest.fn().mockResolvedValue({});
  const startChatSession = jest.fn().mockResolvedValue({});
  const sendMessageToSession = jest.fn().mockResolvedValue(undefined);
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const subject = Object.assign(Object.create(ChatSessionService.prototype), {
    driverLock: createFakeDriverLockCoordinator(),
    sdkAdapter: {
      isSessionActive: jest.fn().mockReturnValue(false),
      resumeSession,
      startChatSession,
      sendMessageToSession,
    },
    streamBroadcaster: {
      isStreaming: jest.fn().mockReturnValue(false),
      streamEventsToWebview: jest.fn(),
    },
    historyRead: {
      resolveSessionFolder: jest.fn().mockResolvedValue(workspacePath),
    },
    sdkContext: {
      isMcpServerRunning: jest.fn().mockReturnValue(false),
      resolveEnhancedPromptsContent: jest.fn().mockResolvedValue(undefined),
    },
    codeExecutionMcp: { getPort: jest.fn().mockReturnValue(0) },
    modelSettings: {
      selectedModel: { get: jest.fn().mockReturnValue('default') },
    },
    workspaceProviderProfileResolver: {
      resolveStoredModel: jest.fn(
        (_path: string, model: string) => model || 'default',
      ),
      resolveProviderProfileForWorkspace: jest
        .fn()
        .mockResolvedValue(undefined),
    },
    outputStyleActivation: {
      resolveSessionFields: jest.fn().mockResolvedValue({}),
      resolveVisualReports: () => ({ enabled: false, selectedStyleName: null }),
    },
    resolveWorkflowsDisabled: jest.fn().mockReturnValue(false),
    sessionMetadataStore: {
      get: jest.fn().mockResolvedValue(stored),
      getAll: jest.fn().mockResolvedValue([]),
    },
    workspaceProvider: createMockWorkspaceProvider({
      folders: [workspacePath],
    }),
    platformInfo: {
      type: 'cli',
      extensionPath: join(tmpdir(), 'ptah-app'),
      globalStoragePath: join(tmpdir(), 'ptah-storage'),
    },
    logger,
  }) as ChatSessionService;
  return { subject, resumeSession, startChatSession, sendMessageToSession };
}

const WIZARD: Stored = { sessionId, questionCards: 'page' };
const NORMAL: Stored = { sessionId };
const DAMAGED: Stored = { sessionId, questionCards: 'sidebar' };

describe('stored project-page question mode', () => {
  const recoveryInput = {
    sessionId: sessionId as string,
    tabId,
    prompt: 'Ptah recovery: continue',
    endedAt: 1_000,
  };

  it('keeps it through a watchdog recovery', async () => {
    const { subject, resumeSession } = service(WIZARD);
    const result = await subject.recoverAfterWatchdogStop({
      ...recoveryInput,
      senderName: 'Ptah recovery',
    });
    expect(result).toEqual({ recovered: true });
    expect(resumeSession.mock.calls[0][1].questionCards).toBe('page');
  });

  it('keeps it through a cancelled-continuation recovery', async () => {
    const { subject, resumeSession } = service(WIZARD);
    const result = await subject.recoverCancelledContinuation(recoveryInput);
    expect(result).toEqual({ recovered: true });
    expect(resumeSession.mock.calls[0][1].questionCards).toBe('page');
  });

  it('keeps it through rewind activation, which sends no questionCards', async () => {
    const { subject, resumeSession } = service(WIZARD);
    await subject.ensureSessionActiveForRewind(sessionId, tabId, workspacePath);
    expect(resumeSession.mock.calls[0][1].questionCards).toBe('page');
  });

  it('keeps it after an app restart: a new service reads the stored record', async () => {
    // A fresh instance carries nothing in memory; the record is the only source.
    const { subject, resumeSession } = service(WIZARD);
    await subject['autoResumeIfInactive'](sessionId, tabId, 'continue', {
      sessionId,
      tabId,
      workspacePath,
    });
    expect(resumeSession.mock.calls[0][1].questionCards).toBe('page');
  });

  it('lets the request value win when the client does send it', async () => {
    const { subject, resumeSession } = service(NORMAL);
    await subject['autoResumeIfInactive'](sessionId, tabId, 'continue', {
      sessionId,
      tabId,
      workspacePath,
      questionCards: 'page',
    });
    expect(resumeSession.mock.calls[0][1].questionCards).toBe('page');
  });

  it('lets an explicit cards win over the stored page for that turn only', async () => {
    const { subject, resumeSession } = service(WIZARD);
    const turn = { sessionId, tabId, workspacePath };
    await subject['autoResumeIfInactive'](sessionId, tabId, 'remote', {
      ...turn,
      questionCards: 'cards',
    });
    await subject['autoResumeIfInactive'](sessionId, tabId, 'desktop', turn);
    expect(resumeSession.mock.calls[0][1].questionCards).toBe('cards');
    expect(resumeSession.mock.calls[1][1].questionCards).toBe('page');
  });

  it.each([
    ['a normal chat', NORMAL],
    ['a record with an unknown value', DAMAGED],
    ['a session without a record', undefined],
  ])('leaves question cards on for %s', async (_label, stored) => {
    const { subject, resumeSession } = service(stored);
    await subject.ensureSessionActiveForRewind(sessionId, tabId, workspacePath);
    expect(resumeSession.mock.calls[0][1]).not.toHaveProperty('questionCards');
  });

  describe('handoff launch', () => {
    const handoff = {
      sourceSessionId: sessionId,
      tabId: '33333333-3333-4333-8333-333333333333',
      workspaceRoot: workspacePath,
      cwd: workspacePath,
      prompt: 'Continue the work',
      sessionName: 'Handoff',
    };

    function launching(stored: Stored) {
      const h = service(stored);
      Object.assign(h.subject, {
        gateAccount: jest.fn().mockResolvedValue(undefined),
        captureLineage: jest.fn().mockResolvedValue(undefined),
        launchSdkSession: jest.fn().mockResolvedValue(undefined),
      });
      return h;
    }

    it('starts the successor with the source session mode', async () => {
      const h = launching(WIZARD);
      const result = await h.subject.startHandoffSession(handoff);
      expect(result).toEqual({ success: true });
      expect(h.subject['launchSdkSession']).toHaveBeenCalledWith(
        expect.objectContaining({ questionCards: 'page' }),
      );
    });

    it.each([
      ['a normal source', NORMAL],
      ['a source with an unknown value', DAMAGED],
    ])('does not add it for %s', async (_label, stored) => {
      const h = launching(stored);
      await h.subject.startHandoffSession(handoff);
      expect(h.subject['launchSdkSession']).toHaveBeenCalledWith(
        expect.not.objectContaining({ questionCards: expect.anything() }),
      );
    });
  });
});
