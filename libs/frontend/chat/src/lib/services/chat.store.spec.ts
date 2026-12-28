import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { VSCodeService } from '@ptah-extension/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import { SessionId, TabId } from '@ptah-extension/shared';
import {
  ExecutionTreeBuilderService,
  PermissionHandlerService,
  SessionManager,
  StreamingHandlerService,
} from '@ptah-extension/chat-streaming';
import { StreamRouter } from '@ptah-extension/chat-routing';
import { SessionLoaderService } from './chat-store/session-loader.service';
import { SessionHistoryReplayer } from './chat-store/session-history-replayer.service';
import { ConversationService } from './chat-store/conversation.service';
import { CompactionLifecycleService } from './chat-store/compaction-lifecycle.service';
import { MessageDispatchService } from './chat-store/message-dispatch.service';
import { SessionStatsAggregatorService } from './chat-store/session-stats-aggregator.service';
import { ChatLifecycleService } from './chat-store/chat-lifecycle.service';
import { TaskPromptBridgeService } from './chat-store/task-prompt-bridge.service';
import { SessionOpenBridgeService } from './chat-store/session-open-bridge.service';
import { TurnEndHandlerService } from './chat-store/turn-end-handler.service';
import { ChatStore } from './chat.store';

describe('ChatStore.resyncStream', () => {
  const empty = signal([]);
  const none = signal(null);
  let switchSession: jest.Mock;
  let store: ChatStore;

  beforeEach(() => {
    switchSession = jest.fn();
    const loader = {
      switchSession,
      sessions: empty,
      hasMoreSessions: none,
      totalSessions: none,
      isLoadingMoreSessions: none,
      listQuery: none,
      organizationAvailable: none,
      resumableSubagents: empty,
    };
    const tabs = {
      activeTabId: () => null,
      activeTab: none,
      activeTabSessionId: none,
      activeTabMessages: empty,
      activeTabStreamingState: none,
      activeTabStatus: none,
      activeTabHasLiveSession: none,
      activeTabSessionStats: none,
      activeTabLiveModelStats: none,
      activeTabCompactionCount: none,
      activeTabQueuedContent: none,
    };
    TestBed.configureTestingModule({
      providers: [
        ChatStore,
        { provide: VSCodeService, useValue: {} },
        { provide: SessionManager, useValue: {} },
        { provide: TabManagerService, useValue: tabs },
        { provide: StreamingHandlerService, useValue: {} },
        { provide: SessionLoaderService, useValue: loader },
        { provide: SessionHistoryReplayer, useValue: {} },
        {
          provide: ConversationService,
          useValue: { isStopping: none, queueRestoreSignal: none },
        },
        {
          provide: PermissionHandlerService,
          useValue: {
            permissionRequests: empty,
            unmatchedPermissions: empty,
            questionRequests: empty,
          },
        },
        { provide: ExecutionTreeBuilderService, useValue: {} },
        { provide: CompactionLifecycleService, useValue: {} },
        { provide: MessageDispatchService, useValue: {} },
        { provide: SessionStatsAggregatorService, useValue: {} },
        {
          provide: ChatLifecycleService,
          useValue: { bootstrap: jest.fn() },
        },
        { provide: TurnEndHandlerService, useValue: {} },
        { provide: StreamRouter, useValue: {} },
        { provide: TaskPromptBridgeService, useValue: {} },
        { provide: SessionOpenBridgeService, useValue: {} },
      ],
    });
    store = TestBed.inject(ChatStore);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('returns true only when switchSession reports replayed: true and false otherwise', async () => {
    const tabId = TabId.create();
    const sessionId = SessionId.create();

    switchSession.mockResolvedValueOnce({
      staleSnapshot: false,
      replayed: true,
    });
    await expect(store.resyncStream(tabId, sessionId)).resolves.toBe(true);

    switchSession.mockResolvedValueOnce({
      staleSnapshot: false,
      replayed: false,
    });
    await expect(store.resyncStream(tabId, sessionId)).resolves.toBe(false);

    switchSession.mockRejectedValueOnce(new Error('offline'));
    await expect(store.resyncStream(tabId, sessionId)).resolves.toBe(false);

    await expect(store.resyncStream('', sessionId)).resolves.toBe(false);
    await expect(store.resyncStream(tabId, '')).resolves.toBe(false);
  });
});
