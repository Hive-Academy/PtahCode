/**
 * SessionLoaderService specs — focuses on the pieces that can be tested as a
 * unit without the full RPC/state orchestration:
 *
 *   - removeSessionFromList: drops a session by id and decrements the counter
 *   - updateSessionName: renames the entry in-place
 *   - clearResumableSubagents / removeResumableSubagent /
 *     dismissResumableSubagents
 *   - switchWorkspace: cache-miss clears signals + kicks off a backend load,
 *     cache-hit restores prior counts instantly without an RPC call
 *   - removeWorkspaceCache: drops the cache entry
 *   - loadSessions debouncing: rapid calls coalesce into a single RPC
 *
 *   - switchSession history replay: events are the only transcript (INV-9),
 *     replayed in chunks of 250 with a MessageChannel yield, cancelled when a
 *     newer resume claims the tab or the tab closes (TASK_2026_437 C15)
 *
 * The heavyweight loadMoreSessions / restoreCliSessions paths are covered by
 * the chat flow integration tests; they wire in the streaming handler, agent
 * monitor store, and session-id resolution machinery which aren't worth
 * duplicating in a unit spec.
 */

import { provideSurfaceActiveTesting } from '@ptah-extension/core/testing';
import { TestBed } from '@angular/core/testing';
import { signal, computed } from '@angular/core';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import { sessionContextCue } from '@ptah-extension/chat-ui';
import { SessionLoaderService } from './session-loader.service';
import { mapChatSendFailureText } from '../message-sender.service';
import { SessionHistoryReplayer } from './session-history-replayer.service';
import { SessionLivenessReconcilerService } from './session-liveness-reconciler.service';
import { StreamViewportController } from '../stream-viewport-controller.service';
import { HistoryPagingService } from './history-paging.service';
import {
  TabManagerService,
  type LiveModelStatsPayload,
} from '@ptah-extension/chat-state';
import {
  BatchedUpdateService,
  BackgroundAgentStore,
  EventDeduplicationService,
  ExecutionTreeBuilderService,
  HistoryMessageBuilder,
  MessageFinalizationService,
  SessionManager,
  StreamingAccumulatorCore,
  StreamingHandlerService,
  AgentMonitorStore,
  TurnStateApplier,
} from '@ptah-extension/chat-streaming';
import {
  ConfirmationDialogService,
  ConversationRegistry,
  MODEL_REFRESH_CONTROL,
  TabSessionBinding,
  TabWorkspacePartitionService,
  type ModelRefreshControl,
} from '@ptah-extension/chat-state';
import {
  createEmptyStreamingState,
  type BotTabBinding,
  type StreamingState,
} from '@ptah-extension/chat-types';
import {
  SessionId,
  TabId,
  createExecutionChatMessage,
  createExecutionNode,
  type ChatSessionSummary,
  type ExecutionNode,
  type FlatStreamEventUnion,
  type SessionBudgetState,
  type SubagentRecord,
} from '@ptah-extension/shared';

/** A resume reply's budget (TASK_2026_597 N7), keyed to `sessionId`. */
function makeBudget(sessionId: string): SessionBudgetState {
  return {
    sessionId,
    stage: 'handoff',
    unit: 'tokens',
    measure: 'tokens',
    used: 41_000_000,
    limit: 50_000_000,
    percent: 82,
    lowerBound: false,
    revision: null,
    compactions: 1,
    autoHandoff: false,
  };
}

const historyPagingMock = {
  tailRequest: jest.fn(() => ({ maxEvents: 250 })),
  recordTail: jest.fn(),
};
const requestStreamResyncMock = jest.fn().mockResolvedValue(undefined);
const reconcileTabMock = jest.fn().mockResolvedValue(undefined);

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeSummary(
  overrides: Partial<ChatSessionSummary> = {},
): ChatSessionSummary {
  return {
    id: 'sess-1',
    name: 'A session',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messageCount: 0,
    workspacePath: 'D:/repo',
    ...overrides,
  } as ChatSessionSummary;
}

function priorContextReading(
  model: string,
  source: 'sdk-native' | 'provider-catalog' = 'sdk-native',
): LiveModelStatsPayload {
  const trusted = source === 'sdk-native';
  return {
    model,
    contextKnown: true,
    contextCapacity: {
      tokens: 200_000,
      source,
      providerId: null,
      model,
    },
    contextUsed: 30_000,
    contextWindow: trusted ? 200_000 : 0,
    contextPercent: trusted ? 15 : 0,
  };
}

describe('SessionLoaderService', () => {
  let service: SessionLoaderService;
  let rpcCall: jest.Mock;
  let loadCliSessions: jest.Mock;
  let appendCliOutputPage: jest.Mock;
  let cliOutputProgress: jest.Mock;
  let resetCliOutputHistory: jest.Mock;
  let cliOutputDemandSignal: ReturnType<
    typeof signal<readonly { sessionId: string; agentId: string }[]>
  >;
  let tabBindingsSignal: ReturnType<
    typeof signal<readonly { id: string; claudeSessionId: string | null }[]>
  >;
  let pendingSessionLoadSignal: ReturnType<typeof signal<string | null>>;
  let activeTabSessionIdSignal: ReturnType<typeof signal<string | null>>;
  let activeTabStatusSignal: ReturnType<typeof signal<string | null>>;
  let activeTabIdSignal: ReturnType<typeof signal<string | null>>;
  let visibleTabIdsSignal: ReturnType<typeof signal<ReadonlySet<string>>>;
  const streamingTabIds = new Set<string>();
  let applyLoadedSessionStats: jest.Mock;
  let setLiveModelStats: jest.Mock;
  let priorLiveModelStats: LiveModelStatsPayload | null;
  let priorTabSessionId: string | null | undefined;
  let priorTabLookupCount: number;
  let consoleError: jest.SpyInstance;
  let consoleWarn: jest.SpyInstance;
  let consoleLog: jest.SpyInstance;

  beforeEach(() => {
    rpcCall = jest.fn().mockResolvedValue({
      success: true,
      data: { sessions: [], total: 0, hasMore: false },
    });

    pendingSessionLoadSignal = signal<string | null>(null);
    activeTabSessionIdSignal = signal<string | null>(null);
    activeTabStatusSignal = signal<string | null>(null);
    activeTabIdSignal = signal<string | null>(null);
    visibleTabIdsSignal = signal<ReadonlySet<string>>(new Set());
    streamingTabIds.clear();
    tabBindingsSignal = signal<
      readonly { id: string; claudeSessionId: string | null }[]
    >([]);
    applyLoadedSessionStats = jest.fn();
    setLiveModelStats = jest.fn();
    priorLiveModelStats = null;
    priorTabSessionId = undefined;
    priorTabLookupCount = 0;
    historyPagingMock.tailRequest.mockClear();
    historyPagingMock.recordTail.mockClear();

    const tabManagerMock = {
      pendingSessionLoad: computed(() => pendingSessionLoadSignal()),
      clearPendingSessionLoad: jest.fn(),
      activeTabSessionId: computed(() => activeTabSessionIdSignal()),
      activeTabStatus: computed(() => activeTabStatusSignal()),
      activeTabId: computed(() => activeTabIdSignal()),
      tabs: computed(() => tabBindingsSignal()),
      visibleTabIds: computed(() => visibleTabIdsSignal()),
      isTabStreaming: jest.fn((tabId: string) => streamingTabIds.has(tabId)),
      findTabByIdAcrossWorkspaces: jest.fn((tabId: string) => {
        const sessionId =
          priorTabSessionId !== undefined && priorTabLookupCount++ > 0
            ? priorTabSessionId
            : activeTabSessionIdSignal();
        return sessionId
          ? {
              tab: {
                id: tabId,
                claudeSessionId: sessionId,
                liveModelStats: priorLiveModelStats,
              },
              workspacePath: 'D:/repo',
            }
          : null;
      }),
      applyLoadedSessionStats,
      setLiveModelStats,
    } as unknown as TabManagerService;

    const sessionManagerMock = {
      setStatus: jest.fn(),
      setSessionId: jest.fn(),
      clearNodeMaps: jest.fn(),
    } as unknown as SessionManager;

    const streamingHandlerMock = {
      finalizeSessionHistory: jest.fn(),
      startStreamingForResumedSession: jest.fn(),
    } as unknown as StreamingHandlerService;

    loadCliSessions = jest.fn();
    appendCliOutputPage = jest.fn();
    cliOutputProgress = jest.fn(() => null);
    resetCliOutputHistory = jest.fn();
    cliOutputDemandSignal = signal<
      readonly { sessionId: string; agentId: string }[]
    >([]);
    const agentMonitorStoreMock = {
      pendingHistoryCandidates: signal<
        ReturnType<AgentMonitorStore['pendingHistoryCandidates']>
      >([]).asReadonly(),
      registerHistoryCandidates: jest.fn(),
      clearAgents: jest.fn(),
      loadCliSessions,
      appendCliOutputPage,
      cliOutputProgress,
      resetCliOutputHistory,
      cliOutputDemand: cliOutputDemandSignal.asReadonly(),
    } as unknown as AgentMonitorStore;

    const vscodeMock = {
      config: jest.fn(() => ({ workspaceRoot: 'D:/repo' })),
    } as unknown as VSCodeService;

    consoleError = jest.spyOn(console, 'error').mockImplementation();
    consoleWarn = jest.spyOn(console, 'warn').mockImplementation();
    consoleLog = jest.spyOn(console, 'log').mockImplementation();

    TestBed.configureTestingModule({
      providers: [
        provideSurfaceActiveTesting(),
        SessionLoaderService,
        {
          provide: StreamViewportController,
          useValue: { requestStreamResync: requestStreamResyncMock },
        },
        {
          provide: SessionLivenessReconcilerService,
          useValue: { reconcileTab: reconcileTabMock },
        },
        { provide: HistoryMessageBuilder, useValue: {} },
        { provide: HistoryPagingService, useValue: historyPagingMock },
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        { provide: VSCodeService, useValue: vscodeMock },
        { provide: TabManagerService, useValue: tabManagerMock },
        { provide: SessionManager, useValue: sessionManagerMock },
        { provide: StreamingHandlerService, useValue: streamingHandlerMock },
        { provide: AgentMonitorStore, useValue: agentMonitorStoreMock },
      ],
    });
    service = TestBed.inject(SessionLoaderService);
  });

  afterEach(() => {
    consoleError.mockRestore();
    consoleWarn.mockRestore();
    consoleLog.mockRestore();
    TestBed.resetTestingModule();
  });

  describe('restoreCliSessionsForSession', () => {
    const SESSION = 'sess-tribunal' as SessionId;
    const refs = [{ agentId: 'a1', cli: 'ptah-cli' }];

    beforeEach(() => {
      rpcCall.mockImplementation(async (method: string) =>
        method === 'session:cli-sessions'
          ? { success: true, data: { cliSessions: refs } }
          : { success: true, data: {} },
      );
    });

    const cliSessionCalls = (): unknown[][] =>
      rpcCall.mock.calls.filter(([m]) => m === 'session:cli-sessions');

    it('loads the fetched references into the agent monitor for that session', async () => {
      await service.restoreCliSessionsForSession(SESSION);

      expect(loadCliSessions).toHaveBeenCalledWith(refs, SESSION);
    });

    it('fetches once per session — a sibling surface asking again is a no-op', async () => {
      await service.restoreCliSessionsForSession(SESSION);
      await service.restoreCliSessionsForSession(SESSION);

      expect(cliSessionCalls()).toHaveLength(1);
      expect(loadCliSessions).toHaveBeenCalledTimes(1);
    });

    const outputPageCalls = (): unknown[][] =>
      rpcCall.mock.calls.filter(([m]) => m === 'session:cli-output-page');

    const settle = (): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, 0));

    function expand(...agentIds: string[]): void {
      cliOutputDemandSignal.set(
        agentIds.map((agentId) => ({ sessionId: SESSION, agentId })),
      );
      TestBed.tick();
    }

    function pagedOutput(
      pages: Record<string, unknown>,
    ): (
      method: string,
      params: { cursor?: string; agentId?: string },
    ) => Promise<unknown> {
      return (method, params) => {
        if (method === 'session:cli-sessions') {
          return Promise.resolve({
            success: true,
            data: { cliSessions: refs },
          });
        }
        if (method === 'session:cli-output-page') {
          return Promise.resolve(pages[params.cursor ?? 'start']);
        }
        return Promise.resolve({ success: true, data: {} });
      };
    }

    const firstPage = {
      success: true,
      data: {
        items: [{ tag: 'segment', value: { type: 'text', content: 'one' } }],
        nextCursor: '1',
        done: false,
      },
    };
    const lastPage = {
      success: true,
      data: {
        items: [{ tag: 'segment', value: { type: 'text', content: 'two' } }],
        nextCursor: null,
        done: true,
      },
    };

    it('requests no output page at restore until a card is expanded, then pages it once', async () => {
      tabBindingsSignal.set([{ id: 'tab-1', claudeSessionId: SESSION }]);
      TestBed.tick();
      rpcCall.mockImplementation(
        pagedOutput({ start: firstPage, '1': lastPage }),
      );

      await service.restoreCliSessionsForSession(SESSION);
      TestBed.tick();
      await settle();
      TestBed.tick();
      await settle();

      expect(loadCliSessions).toHaveBeenCalledWith(refs, SESSION);
      expect(outputPageCalls()).toHaveLength(0);

      expand('a1');
      await settle();
      TestBed.tick();
      await settle();
      TestBed.tick();
      await settle();

      expect(outputPageCalls().map(([, params]) => params)).toEqual([
        {
          sessionId: SESSION,
          agentId: 'a1',
          cursor: undefined,
          maxBytes: 128 * 1024,
        },
        {
          sessionId: SESSION,
          agentId: 'a1',
          cursor: '1',
          maxBytes: 128 * 1024,
        },
      ]);
      expect(appendCliOutputPage.mock.calls).toEqual([
        [
          SESSION,
          'a1',
          [{ tag: 'segment', value: { type: 'text', content: 'one' } }],
          { requestCursor: undefined, nextCursor: '1', done: false },
        ],
        [
          SESSION,
          'a1',
          [{ tag: 'segment', value: { type: 'text', content: 'two' } }],
          { requestCursor: '1', nextCursor: undefined, done: true },
        ],
      ]);
    });

    it('keeps at most one output load in flight per session and serves the next card after it', async () => {
      tabBindingsSignal.set([{ id: 'tab-1', claudeSessionId: SESSION }]);
      TestBed.tick();
      const first = deferred<unknown>();
      const requested: string[] = [];
      rpcCall.mockImplementation(
        (method: string, params: { agentId?: string }) => {
          if (method === 'session:cli-output-page') {
            requested.push(params.agentId ?? '');
            if (params.agentId === 'a1') return first.promise;
            return Promise.resolve({
              success: true,
              data: { items: [], nextCursor: null, done: true },
            });
          }
          return Promise.resolve({ success: true, data: {} });
        },
      );

      expand('a1', 'a2');
      expand('a1', 'a2');
      await settle();
      TestBed.tick();
      await settle();

      expect(requested).toEqual(['a1']);

      first.resolve({
        success: true,
        data: { items: [], nextCursor: null, done: true },
      });
      await settle();
      TestBed.tick();
      await settle();

      expect(requested).toEqual(['a1', 'a2']);
    });

    it('drops an output page that resolves after its tab closes or rebinds', async () => {
      tabBindingsSignal.set([{ id: 'tab-1', claudeSessionId: SESSION }]);
      TestBed.tick();
      const pending = deferred<{
        success: true;
        data: { items: readonly []; nextCursor: null; done: true };
      }>();
      rpcCall.mockImplementation((method: string) =>
        method === 'session:cli-output-page'
          ? pending.promise
          : Promise.resolve({ success: true, data: {} }),
      );

      expand('a1');
      tabBindingsSignal.set([{ id: 'tab-1', claudeSessionId: 'sess-other' }]);
      TestBed.tick();
      pending.resolve({
        success: true,
        data: { items: [], nextCursor: null, done: true },
      });
      await pending.promise;
      await Promise.resolve();

      expect(appendCliOutputPage).not.toHaveBeenCalled();
    });

    it('stops on a failed page, then continues from the last accepted cursor when the session is restored again', async () => {
      tabBindingsSignal.set([{ id: 'tab-1', claudeSessionId: SESSION }]);
      TestBed.tick();
      const requestedCursors: Array<string | undefined> = [];
      let outputAttempt = 0;
      rpcCall.mockImplementation(
        (method: string, params: { cursor?: string }) => {
          if (method === 'session:cli-sessions') {
            return Promise.resolve({
              success: true,
              data: { cliSessions: refs },
            });
          }
          if (method === 'session:cli-output-page') {
            requestedCursors.push(params.cursor);
            outputAttempt++;
            if (outputAttempt === 1) return Promise.resolve(firstPage);
            if (outputAttempt === 2) {
              return Promise.resolve({ success: false, error: 'temporary' });
            }
            return Promise.resolve(lastPage);
          }
          return Promise.resolve({ success: true, data: {} });
        },
      );

      await service.restoreCliSessionsForSession(SESSION);
      expand('a1');
      await settle();
      TestBed.tick();
      await settle();
      TestBed.tick();
      await settle();

      expect(requestedCursors).toEqual([undefined, '1']);
      expect(consoleWarn).toHaveBeenCalledWith(
        '[SessionLoaderService] Failed to page CLI output',
        expect.objectContaining({ sessionId: SESSION }),
      );

      await service.restoreCliSessionsForSession(SESSION);
      TestBed.tick();
      await settle();
      TestBed.tick();
      await settle();

      expect(requestedCursors).toEqual([undefined, '1', '1']);
      expect(appendCliOutputPage.mock.calls).toEqual([
        [
          SESSION,
          'a1',
          [{ tag: 'segment', value: { type: 'text', content: 'one' } }],
          { requestCursor: undefined, nextCursor: '1', done: false },
        ],
        [
          SESSION,
          'a1',
          [{ tag: 'segment', value: { type: 'text', content: 'two' } }],
          { requestCursor: '1', nextCursor: undefined, done: true },
        ],
      ]);
      expect(loadCliSessions).toHaveBeenCalledTimes(1);
    });

    it('resumes a load restarted by a binding change from the merged cursor, never re-appending output', async () => {
      const merged: string[] = [];
      let cardCursor: string | undefined;
      let cardDone = false;
      cliOutputProgress.mockImplementation(() => ({
        cursor: cardCursor,
        done: cardDone,
      }));
      appendCliOutputPage.mockImplementation(
        (
          _session: string,
          _agent: string,
          items: readonly { value: { content?: string; id?: string } }[],
          page: {
            requestCursor: string | undefined;
            nextCursor: string | undefined;
            done: boolean;
          },
        ) => {
          if (cardDone || page.requestCursor !== cardCursor) return;
          merged.push(...items.map((item) => item.value.content ?? ''));
          cardCursor = page.nextCursor;
          cardDone = page.done;
        },
      );
      tabBindingsSignal.set([{ id: 'tab-1', claudeSessionId: SESSION }]);
      TestBed.tick();
      const staleSecondPage = deferred<unknown>();
      const requestedCursors: Array<string | undefined> = [];
      rpcCall.mockImplementation(
        (method: string, params: { cursor?: string }) => {
          if (method === 'session:cli-output-page') {
            requestedCursors.push(params.cursor);
            if (params.cursor === undefined) return Promise.resolve(firstPage);
            return requestedCursors.length === 2
              ? staleSecondPage.promise
              : Promise.resolve(lastPage);
          }
          return Promise.resolve({ success: true, data: {} });
        },
      );

      expand('a1');
      await settle();
      expect(requestedCursors).toEqual([undefined, '1']);

      tabBindingsSignal.set([
        { id: 'tab-1', claudeSessionId: SESSION },
        { id: 'tab-2', claudeSessionId: SESSION },
      ]);
      TestBed.tick();
      staleSecondPage.resolve(lastPage);
      await settle();
      TestBed.tick();
      await settle();
      TestBed.tick();
      await settle();

      expect(requestedCursors).toEqual([undefined, '1', '1']);
      expect(merged).toEqual(['one', 'two']);
    });

    it('resets the card and restarts once from the first page on a stale cursor', async () => {
      tabBindingsSignal.set([{ id: 'tab-1', claudeSessionId: SESSION }]);
      TestBed.tick();
      const requestedCursors: Array<string | undefined> = [];
      rpcCall.mockImplementation(
        (method: string, params: { cursor?: string }) => {
          if (method === 'session:cli-output-page') {
            requestedCursors.push(params.cursor);
            if (requestedCursors.length === 2) {
              return Promise.resolve({
                success: false,
                error: 'Agent output changed',
                errorCode: 'OUTPUT_CURSOR_STALE',
              });
            }
            return Promise.resolve(
              params.cursor === undefined ? firstPage : lastPage,
            );
          }
          return Promise.resolve({ success: true, data: {} });
        },
      );

      expand('a1');
      await settle();
      TestBed.tick();
      await settle();

      expect(resetCliOutputHistory).toHaveBeenCalledTimes(1);
      expect(resetCliOutputHistory).toHaveBeenCalledWith(SESSION, 'a1');
      expect(requestedCursors).toEqual([undefined, '1', undefined, '1']);
      expect(consoleWarn).not.toHaveBeenCalled();
    });

    it('warns and stops when the cursor is stale again after the restart', async () => {
      tabBindingsSignal.set([{ id: 'tab-1', claudeSessionId: SESSION }]);
      TestBed.tick();
      rpcCall.mockImplementation((method: string) =>
        method === 'session:cli-output-page'
          ? Promise.resolve({
              success: false,
              error: 'Agent output changed',
              errorCode: 'OUTPUT_CURSOR_STALE',
            })
          : Promise.resolve({ success: true, data: {} }),
      );

      expand('a1');
      await settle();
      TestBed.tick();
      await settle();
      TestBed.tick();
      await settle();

      expect(outputPageCalls()).toHaveLength(2);
      expect(resetCliOutputHistory).toHaveBeenCalledTimes(1);
      expect(consoleWarn).toHaveBeenCalledWith(
        '[SessionLoaderService] CLI output cursor stayed stale after a restart',
        { sessionId: SESSION, agentId: 'a1' },
      );
      expect(appendCliOutputPage).not.toHaveBeenCalled();
    });

    it('releases the guard when the fetch throws so a later surface retries', async () => {
      rpcCall.mockRejectedValueOnce(new Error('rpc down'));

      await service.restoreCliSessionsForSession(SESSION);
      expect(loadCliSessions).not.toHaveBeenCalled();

      await service.restoreCliSessionsForSession(SESSION);
      expect(loadCliSessions).toHaveBeenCalledWith(refs, SESSION);
    });

    it('releases the guard when the fetch RESOLVES unsuccessfully', async () => {
      // A timeout or handler error resolves with `success: false` — it does not
      // throw — so the throw-only release left the session's agent cards
      // unrecoverable for the rest of the app run.
      rpcCall.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: session:cli-sessions',
      });

      await service.restoreCliSessionsForSession(SESSION);
      expect(loadCliSessions).not.toHaveBeenCalled();

      await service.restoreCliSessionsForSession(SESSION);
      expect(loadCliSessions).toHaveBeenCalledWith(refs, SESSION);
    });

    it('skips the fetch when the session was already hydrated by chat:resume', async () => {
      const restoredTabId = TabId.from('72f04290-94d6-497a-81b4-c096e7e7a2b4');
      activeTabSessionIdSignal.set(SESSION);
      activeTabIdSignal.set(restoredTabId);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? { success: true, data: { cliSessions: refs } }
          : { success: true, data: { cliSessions: [] } },
      );
      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();

      expect(loadCliSessions).toHaveBeenCalledWith(refs, SESSION);

      await service.restoreCliSessionsForSession(SESSION);

      expect(cliSessionCalls()).toHaveLength(0);
    });

    it('installs the resume snapshot as-is and derives only the context badge', async () => {
      const restoredTabId = TabId.from('15fe87b7-9888-456d-a125-74e31307780e');
      activeTabSessionIdSignal.set(SESSION);
      activeTabIdSignal.set(restoredTabId);
      const stats = {
        sessionId: SESSION,
        totalCost: 12,
        tokens: {
          input: 700_000,
          output: 20_000,
          cacheRead: 100_000,
          cacheCreation: 0,
        },
        messageCount: 90,
        model: 'claude-sonnet-4-5',
        modelUsageList: [
          {
            model: 'claude-sonnet-4-5',
            inputTokens: 700_000,
            outputTokens: 20_000,
            costUSD: 12,
          },
        ],
        contextSnapshot: {
          model: 'claude-opus-5',
          contextTokens: 11_016,
          contextCapacity: {
            tokens: 1_000_000,
            source: 'sdk-native' as const,
            providerId: null,
            model: 'claude-opus-5',
          },
        },
      };
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? { success: true, data: { stats } }
          : { success: true, data: {} },
      );

      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();

      expect(applyLoadedSessionStats).toHaveBeenCalledTimes(1);
      const [tabId, installed, model] = applyLoadedSessionStats.mock.calls[0];
      expect(tabId).toBe(restoredTabId);
      // The backend object itself: rows and totals are never rebuilt here.
      expect(installed).toBe(stats);
      expect(model).toBe(stats.model);
      expect(setLiveModelStats).toHaveBeenCalledWith(restoredTabId, {
        model: 'claude-opus-5',
        contextUsed: 11_016,
        contextKnown: true,
        contextCapacity: stats.contextSnapshot.contextCapacity,
        contextWindow: 1_000_000,
        contextPercent: 1.1,
      });
    });

    it('installs the resume budget together with the restored snapshot', async () => {
      const restoredTabId = TabId.from('6c3a1d2e-4b5f-4a6b-9c7d-8e9f0a1b2c3d');
      activeTabSessionIdSignal.set(SESSION);
      activeTabIdSignal.set(restoredTabId);
      const stats = {
        sessionId: SESSION,
        totalCost: 2,
        tokens: { input: 10, output: 5, cacheRead: 0, cacheCreation: 0 },
        messageCount: 4,
        model: 'claude-sonnet-4-5',
      };
      const budget = makeBudget(SESSION);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? { success: true, data: { stats, budget } }
          : { success: true, data: {} },
      );

      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();

      expect(applyLoadedSessionStats.mock.calls).toEqual([
        [restoredTabId, stats, stats.model, budget],
      ]);
    });

    it('preserves the existing budget when the resume response omits it', async () => {
      const restoredTabId = TabId.from('6c3a1d2e-4b5f-4a6b-9c7d-8e9f0a1b2c3d');
      activeTabSessionIdSignal.set(SESSION);
      activeTabIdSignal.set(restoredTabId);
      const stats = {
        sessionId: SESSION,
        totalCost: 2,
        tokens: { input: 10, output: 5, cacheRead: 0, cacheCreation: 0 },
        messageCount: 4,
        model: 'claude-sonnet-4-5',
      };
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? { success: true, data: { stats } }
          : { success: true, data: {} },
      );

      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();

      expect(applyLoadedSessionStats.mock.calls).toEqual([
        [restoredTabId, stats, stats.model, undefined],
      ]);
    });

    it('applyResumeStats uses snapshot.contextWindow (gpt-5.6-sol, 400000) instead of the name lookup', async () => {
      const restoredTabId = TabId.from('0b1f7f7e-5b8a-4c7e-9d1a-4f2d6a3b8c11');
      activeTabSessionIdSignal.set(SESSION);
      activeTabIdSignal.set(restoredTabId);
      const stats = {
        sessionId: SESSION,
        totalCost: null,
        tokens: {
          input: 40_000,
          output: 1_000,
          cacheRead: 0,
          cacheCreation: 0,
        },
        messageCount: 3,
        model: 'gpt-5.6-sol',
        modelUsageList: [
          {
            model: 'gpt-5.6-sol',
            inputTokens: 40_000,
            outputTokens: 1_000,
            costUSD: null,
            contextWindow: 400_000,
          },
        ],
        contextSnapshot: {
          model: 'gpt-5.6-sol',
          contextTokens: 40_000,
          contextCapacity: {
            tokens: 400_000,
            source: 'provider-catalog' as const,
            providerId: 'openai-codex',
            model: 'gpt-5.6-sol',
          },
          contextWindow: 400_000,
        },
      };
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? { success: true, data: { stats } }
          : { success: true, data: {} },
      );

      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();

      expect(setLiveModelStats).toHaveBeenCalledWith(restoredTabId, {
        model: 'gpt-5.6-sol',
        contextUsed: 40_000,
        contextKnown: true,
        contextCapacity: stats.contextSnapshot.contextCapacity,
        contextWindow: 400_000,
        contextPercent: 10,
      });
    });

    it.each([
      {
        priorModel: 'claude-opus-5',
        expectedWindow: 200_000,
        expectedPercent: 65,
      },
      { priorModel: 'claude-sonnet-4', expectedWindow: 0, expectedPercent: 0 },
      { priorModel: null, expectedWindow: 0, expectedPercent: 0 },
      {
        priorModel: 'Anthropic/claude-opus-5-20260101[1m]',
        expectedWindow: 200_000,
        expectedPercent: 65,
      },
    ])(
      'carries trusted snapshot context for prior model $priorModel',
      async ({ priorModel, expectedWindow, expectedPercent }) => {
        const restoredTabId = TabId.from(
          '316f183b-6a94-4c3c-99eb-3023d58cbadc',
        );
        activeTabSessionIdSignal.set(SESSION);
        activeTabIdSignal.set(restoredTabId);
        priorLiveModelStats = priorModel
          ? priorContextReading(priorModel)
          : null;
        const stats = {
          sessionId: SESSION,
          totalCost: 1,
          tokens: { input: 130_000, output: 2, cacheRead: 0, cacheCreation: 0 },
          messageCount: 1,
          model: 'claude-opus-5',
          contextSnapshot: {
            model: 'claude-opus-5',
            contextTokens: 130_000,
            contextWindow: 0,
          },
        };
        rpcCall.mockImplementation(async (method: string) =>
          method === 'chat:resume'
            ? { success: true, data: { stats } }
            : { success: true, data: {} },
        );

        activeTabStatusSignal.set('loaded');
        TestBed.tick();
        await Promise.resolve();
        await Promise.resolve();

        expect(setLiveModelStats).toHaveBeenLastCalledWith(
          restoredTabId,
          expect.objectContaining({
            contextUsed: 130_000,
            contextWindow: expectedWindow,
            contextPercent: expectedPercent,
          }),
        );
      },
    );

    it.each([
      {
        priorModel: 'claude-opus-5',
        source: 'sdk-native' as const,
        expectedWindow: 200_000,
        expectedPercent: 15,
      },
      {
        priorModel: 'claude-sonnet-4',
        source: 'sdk-native' as const,
        expectedWindow: 0,
        expectedPercent: 0,
      },
      {
        priorModel: 'claude-opus-5',
        source: 'provider-catalog' as const,
        expectedWindow: 0,
        expectedPercent: 0,
      },
      {
        priorModel: null,
        source: 'sdk-native' as const,
        expectedWindow: 0,
        expectedPercent: 0,
      },
      {
        priorModel: 'Anthropic/claude-opus-5-20260101[1m]',
        source: 'sdk-native' as const,
        expectedWindow: 200_000,
        expectedPercent: 15,
      },
    ])(
      'carries context across a compact boundary for prior model $priorModel and source $source',
      async ({ priorModel, source, expectedWindow, expectedPercent }) => {
        const restoredTabId = TabId.from(
          'acf18347-7818-4203-a09c-247f159a66fb',
        );
        activeTabSessionIdSignal.set(SESSION);
        activeTabIdSignal.set(restoredTabId);
        priorLiveModelStats = priorModel
          ? priorContextReading(priorModel, source)
          : null;
        const stats = {
          sessionId: SESSION,
          totalCost: 1,
          tokens: { input: 30_000, output: 2, cacheRead: 0, cacheCreation: 0 },
          messageCount: 1,
          model: 'claude-opus-5',
        };
        rpcCall.mockImplementation(async (method: string) =>
          method === 'chat:resume'
            ? { success: true, data: { stats } }
            : { success: true, data: {} },
        );

        activeTabStatusSignal.set('loaded');
        TestBed.tick();
        await Promise.resolve();
        await Promise.resolve();

        expect(setLiveModelStats).toHaveBeenLastCalledWith(
          restoredTabId,
          expect.objectContaining({
            contextKnown: expectedWindow > 0,
            contextWindow: expectedWindow,
            contextPercent: expectedPercent,
            contextUsed: expectedWindow > 0 ? 30_000 : 0,
          }),
        );
      },
    );

    it('does not carry a trusted prior from a different tab session', async () => {
      const restoredTabId = TabId.from('acf18347-7818-4203-a09c-247f159a66fb');
      activeTabSessionIdSignal.set(SESSION);
      activeTabIdSignal.set(restoredTabId);
      priorLiveModelStats = priorContextReading('claude-opus-5');
      priorTabSessionId = 'another-session';
      const stats = {
        sessionId: SESSION,
        totalCost: 1,
        tokens: { input: 30_000, output: 2, cacheRead: 0, cacheCreation: 0 },
        messageCount: 1,
        model: 'claude-opus-5',
      };
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? { success: true, data: { stats } }
          : { success: true, data: {} },
      );

      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();

      expect(setLiveModelStats).toHaveBeenLastCalledWith(restoredTabId, {
        model: 'claude-opus-5',
        contextKnown: false,
        contextUsed: 0,
        contextWindow: 0,
        contextPercent: 0,
      });
      expect(
        sessionContextCue(setLiveModelStats.mock.lastCall?.[1] ?? null).label,
      ).toBe('—');
    });

    it('leaves resume capacity unknown without provider evidence', async () => {
      const restoredTabId = TabId.from('3c9e2f4a-7d1b-4e6a-8b2c-5a9f0e1d7c22');
      activeTabSessionIdSignal.set(SESSION);
      activeTabIdSignal.set(restoredTabId);
      const stats = {
        sessionId: SESSION,
        totalCost: 1,
        tokens: { input: 10, output: 2, cacheRead: 0, cacheCreation: 0 },
        messageCount: 1,
        model: 'claude-opus-5',
        modelUsageList: [
          {
            model: 'claude-sonnet-4-5',
            inputTokens: 10,
            outputTokens: 2,
            costUSD: 1,
          },
        ],
        contextSnapshot: {
          model: 'claude-opus-5',
          contextTokens: 10_000,
          contextWindow: 0,
        },
      };
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? { success: true, data: { stats } }
          : { success: true, data: {} },
      );

      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();

      expect(setLiveModelStats).toHaveBeenCalledWith(
        restoredTabId,
        expect.objectContaining({
          contextWindow: 0,
          contextKnown: true,
          contextPercent: 0,
        }),
      );
    });

    it('rejects a malformed resume snapshot with one warning and installs nothing', async () => {
      const restoredTabId = TabId.from('9d1f2c3b-4a5e-4f60-8b7c-1d2e3f4a5b6c');
      activeTabSessionIdSignal.set(SESSION);
      activeTabIdSignal.set(restoredTabId);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                stats: {
                  sessionId: SESSION,
                  model: 'claude-opus-5',
                  totalCost: 1,
                  tokens: { input: '10', output: 2, cacheRead: 0 },
                  messageCount: 1,
                  status: 'ok',
                },
              },
            }
          : { success: true, data: {} },
      );

      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();

      expect(applyLoadedSessionStats).not.toHaveBeenCalled();
      expect(setLiveModelStats).not.toHaveBeenCalled();
      expect(consoleWarn).toHaveBeenCalledWith(
        '[SessionLoaderService] chat:resume returned a malformed session snapshot; keeping the current one',
        { sessionId: SESSION },
      );
    });

    it('rejects a resume snapshot with a malformed contextSnapshot and installs nothing', async () => {
      const restoredTabId = TabId.from('0b8e5a4c-2d1f-4e3a-9c7b-6a5d4e3f2a1b');
      activeTabSessionIdSignal.set(SESSION);
      activeTabIdSignal.set(restoredTabId);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                stats: {
                  sessionId: SESSION,
                  model: 'claude-opus-5',
                  totalCost: 1,
                  tokens: {
                    input: 10,
                    output: 2,
                    cacheRead: 0,
                    cacheCreation: 0,
                  },
                  messageCount: 1,
                  status: 'ok',
                  contextSnapshot: { model: 42, contextTokens: 'many' },
                },
              },
            }
          : { success: true, data: {} },
      );

      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();

      expect(applyLoadedSessionStats).not.toHaveBeenCalled();
      expect(setLiveModelStats).not.toHaveBeenCalled();
      expect(consoleWarn).toHaveBeenCalledWith(
        '[SessionLoaderService] chat:resume returned a malformed session snapshot; keeping the current one',
        { sessionId: SESSION },
      );
    });

    it('keeps the installed snapshot when a successful resume has no stats', async () => {
      const restoredTabId = TabId.from('c74b7af0-4c5c-4336-821c-e2fe28cd921d');
      activeTabSessionIdSignal.set(SESSION);
      activeTabIdSignal.set(restoredTabId);
      rpcCall.mockResolvedValue({ success: true, data: { stats: null } });

      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();

      // An empty resume payload never erases accepted accounting; only the
      // context badge, which has no fresh frame, is cleared.
      expect(setLiveModelStats).toHaveBeenCalledWith(restoredTabId, null);
      expect(applyLoadedSessionStats).not.toHaveBeenCalled();
    });

    it('does not apply an old resume response after the tab is rebound', async () => {
      const restoredTabId = TabId.from('6c7172a6-1f48-48c8-a3af-33e627e8bb55');
      let resolveResume!: (value: {
        success: true;
        data: { stats: typeof stats };
      }) => void;
      const stats = {
        sessionId: SESSION,
        totalCost: 1,
        tokens: { input: 10, output: 2, cacheRead: 0, cacheCreation: 0 },
        messageCount: 1,
        contextSnapshot: { model: 'claude-opus-5', contextTokens: 12 },
      };
      const resume = new Promise<{
        success: true;
        data: { stats: typeof stats };
      }>((resolve) => {
        resolveResume = resolve;
      });
      rpcCall.mockImplementation((method: string) =>
        method === 'chat:resume'
          ? resume
          : Promise.resolve({ success: true, data: {} }),
      );
      activeTabSessionIdSignal.set(SESSION);
      activeTabIdSignal.set(restoredTabId);
      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await Promise.resolve();

      activeTabSessionIdSignal.set('different-session');
      resolveResume({ success: true, data: { stats } });
      await Promise.resolve();
      await Promise.resolve();

      expect(applyLoadedSessionStats).not.toHaveBeenCalled();
      expect(setLiveModelStats).not.toHaveBeenCalled();
    });
  });

  describe('restored tab transcript check', () => {
    const TAB_A = TabId.from('a1b2c3d4-0000-4000-8000-000000000001');
    const TAB_B = TabId.from('a1b2c3d4-0000-4000-8000-000000000002');
    const toolStart = (toolCallId: string): FlatStreamEventUnion =>
      ({
        id: `evt-${toolCallId}`,
        eventType: 'tool_start',
        timestamp: 1,
        messageId: 'msg-1',
        toolCallId,
        toolName: 'Bash',
        isTaskTool: false,
      }) as FlatStreamEventUnion;
    const cachedMessages = [
      createExecutionChatMessage({
        id: 'cached-1',
        role: 'assistant',
        streamingState: createExecutionNode({
          id: 'root-1',
          type: 'message',
          children: [
            createExecutionNode({
              id: 'tool-1',
              type: 'tool',
              toolCallId: 'toolu_old',
            }),
            createExecutionNode({
              id: 'text-1',
              type: 'text',
              content: 'All tests\npass.',
            }),
          ],
        }),
      }),
      createExecutionChatMessage({
        id: 'cached-0',
        role: 'user',
        rawContent: 'Run the  tests',
        streamingState: null,
      }),
    ];
    const textEvents = (
      messageId: string,
      role: 'user' | 'assistant',
      ...blocks: string[]
    ): FlatStreamEventUnion[] => [
      {
        id: `${messageId}-s`,
        eventType: 'message_start',
        timestamp: 1,
        messageId,
        role,
      } as FlatStreamEventUnion,
      ...blocks.map(
        (delta, blockIndex) =>
          ({
            id: `${messageId}-${blockIndex}`,
            eventType: 'text_delta',
            timestamp: 1,
            messageId,
            delta,
            blockIndex,
          }) as FlatStreamEventUnion,
      ),
    ];
    let tabStatus: string;
    let switchSpy: jest.SpyInstance;
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    };
    const resumeTabIds = (): unknown[] =>
      rpcCall.mock.calls
        .filter(([method]) => method === 'chat:resume')
        .map(([, params]) => (params as { tabId: string }).tabId);

    beforeEach(() => {
      tabStatus = 'loaded';
      (
        TestBed.inject(TabManagerService)
          .findTabByIdAcrossWorkspaces as jest.Mock
      ).mockImplementation((tabId: string) => ({
        tab: {
          id: tabId,
          claudeSessionId: activeTabSessionIdSignal(),
          status: tabStatus,
          messages: cachedMessages,
        },
        workspacePath: 'D:/repo',
      }));
      switchSpy = jest
        .spyOn(service, 'switchSession')
        .mockResolvedValue({ staleSnapshot: false });
    });

    const resumeWith = (events: FlatStreamEventUnion[]): void => {
      rpcCall.mockImplementation((method: string) =>
        Promise.resolve(
          method === 'chat:resume'
            ? { success: true, data: { success: true, events } }
            : { success: true },
        ),
      );
    };
    const activate = (tabId: TabId, sessionId: string): void => {
      activeTabSessionIdSignal.set(sessionId);
      activeTabStatusSignal.set('loaded');
      activeTabIdSignal.set(tabId);
      TestBed.tick();
    };

    it('reloads a stale cached tab once, in place and without activate', async () => {
      resumeWith([toolStart('toolu_old'), toolStart('toolu_new')]);

      activate(TAB_A, 'sess-1');
      await flush();

      expect(switchSpy).toHaveBeenCalledTimes(1);
      expect(switchSpy).toHaveBeenCalledWith('sess-1', { targetTabId: TAB_A });
    });

    it('keeps an up-to-date cached tab as it is', async () => {
      resumeWith([toolStart('toolu_old')]);

      activate(TAB_A, 'sess-1');
      await flush();

      expect(resumeTabIds()).toEqual([TAB_A]);
      expect(switchSpy).not.toHaveBeenCalled();
    });

    it('reloads when a text-only turn after the last save is missing', async () => {
      resumeWith([
        ...textEvents('u-1', 'user', 'Run the tests'),
        ...textEvents('a-1', 'assistant', 'All tests pass.'),
        ...textEvents('u-2', 'user', 'Now update the changelog'),
        ...textEvents('a-2', 'assistant', 'Updated CHANGELOG.md.'),
      ]);

      activate(TAB_A, 'sess-1');
      await flush();

      expect(switchSpy).toHaveBeenCalledWith('sess-1', { targetTabId: TAB_A });
    });

    it('keeps a cached tab whose last prompt and reply match the tail text', async () => {
      resumeWith([
        ...textEvents('u-1', 'user', 'Run the tests'),
        ...textEvents('a-1', 'assistant', 'Running them.', 'All tests pass.'),
      ]);

      activate(TAB_A, 'sess-1');
      await flush();

      expect(switchSpy).not.toHaveBeenCalled();
    });

    it('does not reload for a slash-command or injected prompt that differs from the typed text', async () => {
      resumeWith([
        ...textEvents(
          'u-1',
          'user',
          '<command-name>/review</command-name> Run the tests',
        ),
        ...textEvents('a-1', 'assistant', 'All tests pass.'),
      ]);

      activate(TAB_A, 'sess-1');
      await flush();

      expect(switchSpy).not.toHaveBeenCalled();
    });

    it('does not reload when the cache has no prompt text to compare', async () => {
      const withoutPrompt = cachedMessages.map((message) =>
        message.role === 'user'
          ? { ...message, rawContent: undefined }
          : message,
      );
      (
        TestBed.inject(TabManagerService)
          .findTabByIdAcrossWorkspaces as jest.Mock
      ).mockImplementation((tabId: string) => ({
        tab: {
          id: tabId,
          claudeSessionId: 'sess-1',
          status: 'loaded',
          messages: withoutPrompt,
        },
        workspacePath: 'D:/repo',
      }));
      resumeWith(textEvents('u-2', 'user', 'A prompt the cache cannot show'));

      activate(TAB_A, 'sess-1');
      await flush();

      expect(switchSpy).not.toHaveBeenCalled();
    });

    it('checks a tab again after its check failed', async () => {
      rpcCall.mockImplementationOnce(() =>
        Promise.resolve({ success: false, error: 'busy' }),
      );
      resumeWith([toolStart('toolu_old')]);

      activate(TAB_A, 'sess-1');
      await flush();
      activate(TAB_B, 'sess-2');
      await flush();
      activate(TAB_A, 'sess-1');
      await flush();

      expect(resumeTabIds()).toEqual([TAB_A, TAB_B, TAB_A]);
    });

    it('defers the reload of a stale tab while another tab streams', async () => {
      resumeWith([toolStart('toolu_new')]);
      tabBindingsSignal.set([
        { id: TAB_B, claudeSessionId: 'sess-2' } as {
          id: string;
          claudeSessionId: string | null;
        },
      ]);
      streamingTabIds.add(TAB_B);

      activate(TAB_A, 'sess-1');
      await flush();

      expect(switchSpy).not.toHaveBeenCalled();
    });

    it('does not reload when the tail has no root tool call to compare', async () => {
      resumeWith([]);

      activate(TAB_A, 'sess-1');
      await flush();

      expect(switchSpy).not.toHaveBeenCalled();
    });

    it('checks a second restored tab when it becomes active, each only once', async () => {
      resumeWith([toolStart('toolu_old')]);

      activate(TAB_A, 'sess-1');
      await flush();
      activate(TAB_B, 'sess-2');
      await flush();
      activate(TAB_A, 'sess-1');
      await flush();

      expect(resumeTabIds()).toEqual([TAB_A, TAB_B]);
    });

    it('checks a restored tile that is only visible on the canvas', async () => {
      resumeWith([toolStart('toolu_old')]);
      tabBindingsSignal.set([
        { id: TAB_B, claudeSessionId: 'sess-2', status: 'loaded' } as {
          id: string;
          claudeSessionId: string | null;
        },
      ]);
      visibleTabIdsSignal.set(new Set([TAB_B]));
      TestBed.tick();
      await flush();

      expect(resumeTabIds()).toEqual([TAB_B]);
    });

    it('never reloads a tab that started streaming during the check', async () => {
      rpcCall.mockImplementation((method: string) => {
        if (method !== 'chat:resume') return Promise.resolve({ success: true });
        tabStatus = 'streaming';
        return Promise.resolve({
          success: true,
          data: { success: true, events: [toolStart('toolu_new')] },
        });
      });

      activate(TAB_A, 'sess-1');
      await flush();

      expect(resumeTabIds()).toEqual([TAB_A]);
      expect(switchSpy).not.toHaveBeenCalled();
    });

    it('does not check a tab first seen streaming on this page', async () => {
      activeTabSessionIdSignal.set('sess-1');
      activeTabStatusSignal.set('streaming');
      activeTabIdSignal.set(TAB_A);
      TestBed.tick();
      activeTabStatusSignal.set('loaded');
      TestBed.tick();
      await flush();

      expect(resumeTabIds()).toEqual([]);
    });
  });

  describe('removeSessionFromList', () => {
    it('drops the session and decrements total count', async () => {
      // Seed the signals by calling loadSessions with pre-configured RPC.
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: {
          sessions: [makeSummary({ id: 'a' }), makeSummary({ id: 'b' })],
          total: 2,
          hasMore: false,
        },
      });
      await service.loadSessions();
      expect(service.sessions().map((s) => s.id)).toEqual(['a', 'b']);
      expect(service.totalSessions()).toBe(2);

      service.removeSessionFromList('a' as SessionId);
      expect(service.sessions().map((s) => s.id)).toEqual(['b']);
      expect(service.totalSessions()).toBe(1);
    });

    it('does not underflow totalSessions below 0', () => {
      service.removeSessionFromList('missing' as SessionId);
      expect(service.totalSessions()).toBe(0);
    });
  });

  describe('updateSessionName', () => {
    it('renames the session matching the sessionId', async () => {
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: {
          sessions: [makeSummary({ id: 'x', name: 'old' })],
          total: 1,
          hasMore: false,
        },
      });
      await service.loadSessions();

      service.updateSessionName('x' as SessionId, 'new name');
      expect(service.sessions()[0].name).toBe('new name');
    });

    it('is a no-op when the sessionId is not in the list', async () => {
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: {
          sessions: [makeSummary({ id: 'x', name: 'keep' })],
          total: 1,
          hasMore: false,
        },
      });
      await service.loadSessions();

      service.updateSessionName('missing' as SessionId, 'ignored');
      expect(service.sessions()[0].name).toBe('keep');
    });
  });

  describe('upsertSessionSummary', () => {
    it('inserts a new summary at the head and increments total count', async () => {
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: {
          sessions: [makeSummary({ id: 'old' })],
          total: 1,
          hasMore: false,
        },
      });
      await service.loadSessions();

      service.upsertSessionSummary(makeSummary({ id: 'fork', name: 'forked' }));
      expect(service.sessions().map((s) => s.id)).toEqual(['fork', 'old']);
      expect(service.totalSessions()).toBe(2);
    });

    it('replaces an existing summary with the same id in place (no count bump)', async () => {
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: {
          sessions: [
            makeSummary({ id: 'fork', name: 'before' }),
            makeSummary({ id: 'other' }),
          ],
          total: 2,
          hasMore: false,
        },
      });
      await service.loadSessions();

      service.upsertSessionSummary(makeSummary({ id: 'fork', name: 'after' }));
      expect(service.sessions().map((s) => s.id)).toEqual(['fork', 'other']);
      expect(service.sessions()[0].name).toBe('after');
      expect(service.totalSessions()).toBe(2);
    });
  });

  describe('resumable subagent management', () => {
    it('passes a cached tab resume page to native child recovery', async () => {
      const events: FlatStreamEventUnion[] = [
        {
          id: JSON.stringify([
            'thread',
            'turn',
            'item',
            'agent_start',
            'item/started',
            0,
          ]),
          eventType: 'agent_start',
          source: 'history',
          timestamp: 1,
          sessionId: 'sess-1',
          messageId: 'parent',
          parentToolUseId: 'spawn-1',
          toolCallId: 'spawn-1',
          agentId: 'child-1',
          agentType: 'codex',
        },
        {
          id: 'child-answer',
          eventType: 'text_delta',
          source: 'history',
          timestamp: 2,
          sessionId: 'sess-1',
          messageId: 'child-message',
          parentToolUseId: 'spawn-1',
          blockIndex: 0,
          delta: 'PINEAPPLE',
        },
      ];
      const recovery = jest
        .spyOn(
          TestBed.inject(SessionHistoryReplayer),
          'restoreNativeCompletedChildren',
        )
        .mockImplementation();
      rpcCall.mockImplementation((method: string) =>
        Promise.resolve(
          method === 'chat:resume'
            ? { success: true, data: { events, providerId: 'openai-codex' } }
            : { success: true },
        ),
      );

      const tabId = TabId.from('61a250e8-805c-4f1c-823a-791e06784980');
      activeTabSessionIdSignal.set('sess-1');
      activeTabStatusSignal.set('loaded');
      activeTabIdSignal.set(tabId);
      TestBed.tick();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(recovery).toHaveBeenCalledWith(
        events,
        tabId,
        'sess-1',
        'openai-codex',
      );
    });

    it('clearResumableSubagents empties the signal', () => {
      // _resumableSubagents starts empty but we test the clear API is safe.
      service.clearResumableSubagents();
      expect(service.resumableSubagents()).toEqual([]);
    });

    it('removeResumableSubagent filters by toolCallId', async () => {
      // Seed the signal indirectly — simulate backend providing resumable
      // subagents through chat:resume.
      rpcCall.mockImplementation(
        (method: string): Promise<{ success: boolean; data?: unknown }> => {
          if (method === 'chat:resume') {
            return Promise.resolve({
              success: true,
              data: {
                resumableSubagents: [
                  { toolCallId: 'tc-1', agentType: 'general' },
                  { toolCallId: 'tc-2', agentType: 'general' },
                ] as SubagentRecord[],
              },
            });
          }
          return Promise.resolve({ success: true });
        },
      );

      // Trigger refreshResumableSubagentsForSession via restored-session effect.
      activeTabSessionIdSignal.set('sess-1');
      activeTabStatusSignal.set('loaded');
      activeTabIdSignal.set(TabId.from('61a250e8-805c-4f1c-823a-791e06784980'));
      TestBed.tick();
      // Flush the async refresh.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(rpcCall).toHaveBeenCalledWith(
        'chat:resume',
        expect.objectContaining({ historyPage: { maxEvents: 250 } }),
        expect.anything(),
      );

      // The restored tab's tail-page cursor must be recorded even though
      // this refresh path never replays events, or "load older history"
      // silently returns 'none' for the rest of the session.
      expect(historyPagingMock.recordTail).toHaveBeenCalledWith(
        TabId.from('61a250e8-805c-4f1c-823a-791e06784980'),
        expect.objectContaining({
          resumableSubagents: expect.any(Array),
        }),
      );

      service.removeResumableSubagent('tc-1');
      expect(
        service.resumableSubagents().map((a) => a.toolCallId),
      ).not.toContain('tc-1');
    });

    describe('dismissResumableSubagents', () => {
      const record = (
        toolCallId: string,
        parentSessionId?: string,
      ): SubagentRecord => ({ toolCallId, parentSessionId }) as SubagentRecord;
      const dismissCalls = (): unknown[][] =>
        rpcCall.mock.calls.filter(
          ([method]) => method === 'chat:dismiss-resumable-subagents',
        );

      it('hides the agents at once and tells the backend per owning session', async () => {
        service.setResumableSubagents(
          [
            record('tc-1', 'sess-a'),
            record('tc-2', 'sess-a'),
            record('tc-3', 'sess-b'),
            record('tc-keep', 'sess-a'),
          ],
          'sess-a',
        );
        rpcCall.mockResolvedValue({ success: true, data: { success: true } });

        const done = service.dismissResumableSubagents([
          record('tc-1', 'sess-a'),
          record('tc-2', 'sess-a'),
          record('tc-3', 'sess-b'),
        ]);
        // Optimistic: gone before the RPC settles.
        expect(service.resumableSubagents().map((a) => a.toolCallId)).toEqual([
          'tc-keep',
        ]);
        await done;

        expect(dismissCalls()).toHaveLength(2);
        expect(rpcCall).toHaveBeenCalledWith(
          'chat:dismiss-resumable-subagents',
          { sessionId: 'sess-a', toolCallIds: ['tc-1', 'tc-2'] },
        );
        expect(rpcCall).toHaveBeenCalledWith(
          'chat:dismiss-resumable-subagents',
          { sessionId: 'sess-b', toolCallIds: ['tc-3'] },
        );
      });

      it('hides an agent with no owning session without calling the backend', async () => {
        service.setResumableSubagents([record('tc-orphan')], 'sess-a');

        await service.dismissResumableSubagents([record('tc-orphan')]);

        expect(service.resumableSubagents()).toEqual([]);
        expect(dismissCalls()).toHaveLength(0);
      });

      it.each([
        ['a transport failure', { success: false, error: 'timeout' }],
        [
          'a handler failure',
          { success: true, data: { success: false, error: 'no registry' } },
        ],
      ])('logs %s and keeps the agents hidden', async (_label, reply) => {
        service.setResumableSubagents([record('tc-1', 'sess-a')], 'sess-a');
        rpcCall.mockResolvedValue(reply);

        await service.dismissResumableSubagents([record('tc-1', 'sess-a')]);

        expect(service.resumableSubagents()).toEqual([]);
        expect(consoleWarn).toHaveBeenCalledWith(
          expect.stringContaining('chat:dismiss-resumable-subagents failed'),
          expect.objectContaining({ sessionId: 'sess-a' }),
        );
      });

      it('logs a thrown RPC error and keeps the agents hidden', async () => {
        service.setResumableSubagents([record('tc-1', 'sess-a')], 'sess-a');
        rpcCall.mockRejectedValue(new Error('boom'));

        await service.dismissResumableSubagents([record('tc-1', 'sess-a')]);

        expect(service.resumableSubagents()).toEqual([]);
        expect(consoleWarn).toHaveBeenCalledWith(
          '[SessionLoaderService] Failed to dismiss resumable subagents:',
          expect.any(Error),
        );
      });

      it('drops dismissed agents from a stale list that arrives later', async () => {
        rpcCall.mockResolvedValue({ success: true, data: { success: true } });
        await service.dismissResumableSubagents([record('tc-1', 'sess-a')]);

        // A chat:resume reply that was in flight during the dismiss.
        service.setResumableSubagents(
          [record('tc-1', 'sess-a'), record('tc-2', 'sess-a')],
          'sess-a',
        );

        expect(service.resumableSubagents().map((a) => a.toolCallId)).toEqual([
          'tc-2',
        ]);
      });
    });
  });

  describe('switchWorkspace', () => {
    it('is a no-op when already on the target workspace', () => {
      service.switchWorkspace('D:/repo');
      const callsBefore = rpcCall.mock.calls.length;
      service.switchWorkspace('D:/repo');
      expect(rpcCall.mock.calls.length).toBe(callsBefore);
    });

    it('clears signals on cache miss and fetches from backend', async () => {
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: {
          sessions: [makeSummary({ id: 'a' })],
          total: 1,
          hasMore: false,
        },
      });

      service.switchWorkspace('D:/repo');
      // Allow async loadSessionsForWorkspace to run.
      await Promise.resolve();
      await Promise.resolve();

      // Cache-miss path clears the signals immediately.
      // The RPC call to load sessions should have been fired.
      expect(rpcCall.mock.calls.some((c) => c[0] === 'session:list')).toBe(
        true,
      );
    });

    it('restores from cache on a second visit without RPC', async () => {
      // First visit — populates the cache via loadSessionsForWorkspace.
      rpcCall.mockResolvedValue({
        success: true,
        data: {
          sessions: [makeSummary({ id: 'first' })],
          total: 1,
          hasMore: false,
        },
      });
      service.switchWorkspace('D:/repo-A');
      await Promise.resolve();
      await Promise.resolve();

      service.switchWorkspace('D:/repo-B');
      await Promise.resolve();
      await Promise.resolve();

      rpcCall.mockClear();

      // Second visit to repo-A should NOT issue any RPC.
      service.switchWorkspace('D:/repo-A');
      await Promise.resolve();

      expect(rpcCall).not.toHaveBeenCalled();
    });

    it('normalizes Windows backslash paths to forward-slash cache keys', () => {
      service.switchWorkspace('D:\\repo');
      // Switching to the forward-slash form should be a no-op (same key).
      const callsBefore = rpcCall.mock.calls.length;
      service.switchWorkspace('D:/repo');
      expect(rpcCall.mock.calls.length).toBe(callsBefore);
    });
  });

  describe('removeWorkspaceCache', () => {});

  describe('EH-001 — switchSession failure paths throw', () => {
    function makeRichService(): SessionLoaderService {
      const openSessionTabMock = jest.fn().mockReturnValue('tab-fresh');
      const applyResumingSessionMock = jest.fn();
      const applyResumeFailureMock = jest.fn();
      const setLiveModelStatsMock = jest.fn();
      const applyLoadedSessionStatsMock = jest.fn();

      const tabManagerMock = {
        pendingSessionLoad: computed(() => null),
        clearPendingSessionLoad: jest.fn(),
        activeTabSessionId: computed(() => null),
        activeTabStatus: computed(() => null),
        activeTabId: computed(() => null),
        visibleTabIds: signal<ReadonlySet<string>>(new Set()).asReadonly(),
        tabs: signal<Array<{ id: string }>>([]),
        findTabBySessionId: jest.fn().mockReturnValue(null),
        switchTab: jest.fn(),
        openSessionTab: openSessionTabMock,
        applyResumingSession: applyResumingSessionMock,
        applyResumeFailure: applyResumeFailureMock,
        applyLoadedSessionStats: applyLoadedSessionStatsMock,
        setLiveModelStats: setLiveModelStatsMock,
      } as unknown as TabManagerService;

      const sessionManagerMock = {
        setStatus: jest.fn(),
        setSessionId: jest.fn(),
        setNodeMaps: jest.fn(),
      } as unknown as SessionManager;

      const streamingHandlerMock = {
        cleanupSessionDeduplication: jest.fn(),
        processStreamEvent: jest.fn(),
        finalizeSessionHistory: jest.fn(),
      } as unknown as StreamingHandlerService;

      const agentMonitorStoreMock = {
        pendingHistoryCandidates: signal<
          ReturnType<AgentMonitorStore['pendingHistoryCandidates']>
        >([]).asReadonly(),
        registerHistoryCandidates: jest.fn(),
        loadCliSessions: jest.fn(),
        cliOutputDemand: signal([]),
      } as unknown as AgentMonitorStore;

      const vscodeMock = {
        config: jest.fn(() => ({ workspaceRoot: 'D:/repo' })),
      } as unknown as VSCodeService;

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideSurfaceActiveTesting(),
          SessionLoaderService,
          {
            provide: StreamViewportController,
            useValue: { requestStreamResync: requestStreamResyncMock },
          },
          {
            provide: SessionLivenessReconcilerService,
            useValue: { reconcileTab: reconcileTabMock },
          },
          { provide: HistoryMessageBuilder, useValue: {} },
          { provide: HistoryPagingService, useValue: historyPagingMock },
          { provide: ClaudeRpcService, useValue: { call: rpcCall } },
          { provide: VSCodeService, useValue: vscodeMock },
          { provide: TabManagerService, useValue: tabManagerMock },
          { provide: SessionManager, useValue: sessionManagerMock },
          { provide: StreamingHandlerService, useValue: streamingHandlerMock },
          { provide: AgentMonitorStore, useValue: agentMonitorStoreMock },
        ],
      });
      return TestBed.inject(SessionLoaderService);
    }

    it('throws when workspacePath is missing', async () => {
      const localService = makeRichService();
      (
        localService as unknown as {
          vscodeService: { config: () => { workspaceRoot: string | null } };
        }
      ).vscodeService = {
        config: () => ({ workspaceRoot: null }),
      };

      await expect(
        localService.switchSession('sess-noworkspace' as SessionId),
      ).rejects.toThrow(/workspace path/i);
    });

    it('throws when session:load returns success=false', async () => {
      const localService = makeRichService();
      rpcCall.mockImplementation((method: string) => {
        if (method === 'session:load') {
          return Promise.resolve({ success: false, error: 'not found' });
        }
        return Promise.resolve({ success: true, data: {} });
      });

      await expect(
        localService.switchSession('sess-missing' as SessionId),
      ).rejects.toThrow(/session:load failed/i);
    });

    it('settles a cancelled resume before the missing-events error', async () => {
      const localService = makeRichService();
      const tabs = TestBed.inject(TabManagerService);
      tabs.markTabIdle = jest.fn();
      const log = jest.spyOn(console, 'error').mockImplementation();
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? { success: true, data: { success: false, cancelled: true } }
          : { success: true, data: {} },
      );
      try {
        await expect(
          localService.switchSession('sess-cancelled' as SessionId),
        ).resolves.toEqual({ staleSnapshot: false, replayed: false });
        expect(tabs.applyResumeFailure).toHaveBeenCalledWith('tab-fresh');
        expect(tabs.markTabIdle).toHaveBeenCalledWith('tab-fresh');
        expect(
          TestBed.inject(SessionManager).setStatus,
        ).toHaveBeenLastCalledWith('loaded');
        expect(historyPagingMock.recordTail).not.toHaveBeenCalled();
        expect(log).not.toHaveBeenCalled();
      } finally {
        log.mockRestore();
      }
    });

    it('throws when chat:resume has no events', async () => {
      const localService = makeRichService();
      rpcCall.mockImplementation((method: string) => {
        if (method === 'session:load') {
          return Promise.resolve({ success: true, data: {} });
        }
        if (method === 'chat:resume') {
          return Promise.resolve({
            success: true,
            data: { events: [], stats: null },
          });
        }
        return Promise.resolve({ success: true, data: {} });
      });

      await expect(
        localService.switchSession('sess-empty' as SessionId),
      ).rejects.toThrow(/chat:resume failed/i);
      expect(historyPagingMock.recordTail).not.toHaveBeenCalled();
    });
  });

  describe('UICS-010 — chat:resume omits stats', () => {
    it('clears only the context badge and never erases the session snapshot when stats is null', async () => {
      const setLiveModelStatsMock = jest.fn();
      const applyLoadedSessionStatsMock = jest.fn();
      const openSessionTabMock = jest.fn().mockReturnValue('tab-x');

      const tabManagerMock = {
        pendingSessionLoad: computed(() => null),
        clearPendingSessionLoad: jest.fn(),
        activeTabSessionId: computed(() => null),
        activeTabStatus: computed(() => null),
        activeTabId: computed(() => null),
        visibleTabIds: signal<ReadonlySet<string>>(new Set()).asReadonly(),
        tabs: signal<Array<{ id: string }>>([]),
        findTabBySessionId: jest.fn().mockReturnValue(null),
        switchTab: jest.fn(),
        openSessionTab: openSessionTabMock,
        applyResumingSession: jest.fn(),
        applyResumeFailure: jest.fn(),
        applyLoadedSessionStats: applyLoadedSessionStatsMock,
        setLiveModelStats: setLiveModelStatsMock,
      } as unknown as TabManagerService;

      const sessionManagerMock = {
        setStatus: jest.fn(),
        setSessionId: jest.fn(),
        setNodeMaps: jest.fn(),
      } as unknown as SessionManager;

      const streamingHandlerMock = {
        cleanupSessionDeduplication: jest.fn(),
        processStreamEvent: jest.fn(),
        finalizeSessionHistory: jest.fn(),
      } as unknown as StreamingHandlerService;

      const agentMonitorStoreMock = {
        pendingHistoryCandidates: signal<
          ReturnType<AgentMonitorStore['pendingHistoryCandidates']>
        >([]).asReadonly(),
        registerHistoryCandidates: jest.fn(),
        loadCliSessions: jest.fn(),
        cliOutputDemand: signal([]),
      } as unknown as AgentMonitorStore;

      const vscodeMock = {
        config: jest.fn(() => ({ workspaceRoot: 'D:/repo' })),
      } as unknown as VSCodeService;

      rpcCall.mockImplementation((method: string) => {
        if (method === 'session:load') {
          return Promise.resolve({ success: true, data: {} });
        }
        if (method === 'chat:resume') {
          return Promise.resolve({
            success: true,
            data: {
              events: [{ type: 'noop' }],
              stats: null,
            },
          });
        }
        return Promise.resolve({ success: true, data: {} });
      });

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideSurfaceActiveTesting(),
          SessionLoaderService,
          {
            provide: StreamViewportController,
            useValue: { requestStreamResync: requestStreamResyncMock },
          },
          {
            provide: SessionLivenessReconcilerService,
            useValue: { reconcileTab: reconcileTabMock },
          },
          { provide: HistoryMessageBuilder, useValue: {} },
          { provide: HistoryPagingService, useValue: historyPagingMock },
          { provide: ClaudeRpcService, useValue: { call: rpcCall } },
          { provide: VSCodeService, useValue: vscodeMock },
          { provide: TabManagerService, useValue: tabManagerMock },
          { provide: SessionManager, useValue: sessionManagerMock },
          { provide: StreamingHandlerService, useValue: streamingHandlerMock },
          { provide: AgentMonitorStore, useValue: agentMonitorStoreMock },
        ],
      });
      const localService = TestBed.inject(SessionLoaderService);

      await localService.switchSession('sess-null-stats' as SessionId);

      expect(setLiveModelStatsMock).toHaveBeenCalledWith('tab-x', null);
      expect(applyLoadedSessionStatsMock).not.toHaveBeenCalled();
    });
  });

  describe('switchSession hasLiveSession guard', () => {
    function makeGuardService(args: {
      existingTab: {
        id: string;
        hasLiveSession: boolean;
        claudeSessionId: string;
      } | null;
      activeWorkspaceTabs: Array<{ id: string }>;
    }): {
      service: SessionLoaderService;
      switchTabMock: jest.Mock;
      findTabBySessionIdMock: jest.Mock;
    } {
      const switchTabMock = jest.fn();
      const findTabBySessionIdMock = jest
        .fn()
        .mockReturnValue(args.existingTab);

      const tabManagerMock = {
        pendingSessionLoad: computed(() => null),
        clearPendingSessionLoad: jest.fn(),
        activeTabSessionId: computed(() => null),
        activeTabStatus: computed(() => null),
        activeTabId: computed(() => null),
        visibleTabIds: signal<ReadonlySet<string>>(new Set()).asReadonly(),
        tabs: signal(args.activeWorkspaceTabs),
        findTabBySessionId: findTabBySessionIdMock,
        switchTab: switchTabMock,
        openSessionTab: jest.fn().mockReturnValue('tab-new'),
        applyResumingSession: jest.fn(),
        applyResumeFailure: jest.fn(),
        applyLoadedSessionStats: jest.fn(),
        setLiveModelStats: jest.fn(),
      } as unknown as TabManagerService;

      const sessionManagerMock = {
        setStatus: jest.fn(),
        setSessionId: jest.fn(),
        setNodeMaps: jest.fn(),
      } as unknown as SessionManager;

      const streamingHandlerMock = {
        cleanupSessionDeduplication: jest.fn(),
        processStreamEvent: jest.fn(),
        finalizeSessionHistory: jest.fn(),
      } as unknown as StreamingHandlerService;

      const agentMonitorStoreMock = {
        pendingHistoryCandidates: signal<
          ReturnType<AgentMonitorStore['pendingHistoryCandidates']>
        >([]).asReadonly(),
        registerHistoryCandidates: jest.fn(),
        loadCliSessions: jest.fn(),
        cliOutputDemand: signal([]),
      } as unknown as AgentMonitorStore;

      const vscodeMock = {
        config: jest.fn(() => ({ workspaceRoot: 'D:/repo' })),
      } as unknown as VSCodeService;

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideSurfaceActiveTesting(),
          SessionLoaderService,
          {
            provide: StreamViewportController,
            useValue: { requestStreamResync: requestStreamResyncMock },
          },
          {
            provide: SessionLivenessReconcilerService,
            useValue: { reconcileTab: reconcileTabMock },
          },
          { provide: HistoryMessageBuilder, useValue: {} },
          { provide: HistoryPagingService, useValue: historyPagingMock },
          { provide: ClaudeRpcService, useValue: { call: rpcCall } },
          { provide: VSCodeService, useValue: vscodeMock },
          { provide: TabManagerService, useValue: tabManagerMock },
          { provide: SessionManager, useValue: sessionManagerMock },
          { provide: StreamingHandlerService, useValue: streamingHandlerMock },
          { provide: AgentMonitorStore, useValue: agentMonitorStoreMock },
        ],
      });
      return {
        service: TestBed.inject(SessionLoaderService),
        switchTabMock,
        findTabBySessionIdMock,
      };
    }

    it('switches to existing tab without RPC when active-workspace tab has hasLiveSession=true', async () => {
      const { service, switchTabMock } = makeGuardService({
        existingTab: {
          id: 'tab-live',
          hasLiveSession: true,
          claudeSessionId: 'sess-x',
        },
        activeWorkspaceTabs: [{ id: 'tab-live' }],
      });
      rpcCall.mockClear();

      await service.switchSession('sess-x' as SessionId);

      expect(switchTabMock).toHaveBeenCalledWith('tab-live');
      expect(rpcCall).not.toHaveBeenCalled();
    });

    it('bypasses the hasLiveSession short-circuit when reason=compaction', async () => {
      const { service, switchTabMock } = makeGuardService({
        existingTab: {
          id: 'tab-live',
          hasLiveSession: true,
          claudeSessionId: 'sess-x',
        },
        activeWorkspaceTabs: [{ id: 'tab-live' }],
      });
      rpcCall.mockResolvedValue({
        success: true,
        data: { events: [{ type: 'noop' }] },
      });

      await service.switchSession('sess-x' as SessionId, {
        reason: 'compaction',
      });

      expect(switchTabMock).not.toHaveBeenCalled();
      expect(rpcCall.mock.calls.some((c) => c[0] === 'session:load')).toBe(
        true,
      );
    });

    it('still short-circuits on the default call (no opts) for a live active-workspace tab', async () => {
      const { service, switchTabMock } = makeGuardService({
        existingTab: {
          id: 'tab-live',
          hasLiveSession: true,
          claudeSessionId: 'sess-x',
        },
        activeWorkspaceTabs: [{ id: 'tab-live' }],
      });
      rpcCall.mockClear();

      await service.switchSession('sess-x' as SessionId);

      expect(switchTabMock).toHaveBeenCalledWith('tab-live');
      expect(rpcCall).not.toHaveBeenCalled();
    });

    it('falls through to normal resume when existing tab has hasLiveSession=false', async () => {
      const { service, switchTabMock } = makeGuardService({
        existingTab: {
          id: 'tab-cold',
          hasLiveSession: false,
          claudeSessionId: 'sess-cold',
        },
        activeWorkspaceTabs: [{ id: 'tab-cold' }],
      });
      rpcCall.mockResolvedValue({
        success: true,
        data: { events: [{ type: 'noop' }] },
      });

      await service.switchSession('sess-cold' as SessionId);

      expect(switchTabMock).not.toHaveBeenCalled();
      expect(rpcCall.mock.calls.some((c) => c[0] === 'session:load')).toBe(
        true,
      );
    });

    it('falls through to normal resume when there is no existing tab', async () => {
      const { service, switchTabMock } = makeGuardService({
        existingTab: null,
        activeWorkspaceTabs: [],
      });
      rpcCall.mockResolvedValue({
        success: true,
        data: { events: [{ type: 'noop' }] },
      });

      await service.switchSession('sess-none' as SessionId);

      expect(switchTabMock).not.toHaveBeenCalled();
      expect(rpcCall.mock.calls.some((c) => c[0] === 'session:load')).toBe(
        true,
      );
    });

    it('falls through to normal resume when live tab is in a background workspace', async () => {
      const { service, switchTabMock } = makeGuardService({
        existingTab: {
          id: 'tab-bg',
          hasLiveSession: true,
          claudeSessionId: 'sess-bg',
        },
        activeWorkspaceTabs: [{ id: 'tab-other' }],
      });
      rpcCall.mockResolvedValue({
        success: true,
        data: { events: [{ type: 'noop' }] },
      });

      await service.switchSession('sess-bg' as SessionId);

      expect(switchTabMock).not.toHaveBeenCalled();
      expect(rpcCall.mock.calls.some((c) => c[0] === 'session:load')).toBe(
        true,
      );
    });
  });

  describe('tab-targeted compaction reload', () => {
    const SESSION = 'session-targeted' as SessionId;
    const TAB_A = 'tab-target-a' as TabId;
    const TAB_B = 'tab-target-b' as TabId;

    function makeTargetedService(
      initialTabs = [
        { id: TAB_A, claudeSessionId: SESSION, name: 'A' },
        { id: TAB_B, claudeSessionId: SESSION, name: 'B' },
      ],
    ) {
      let tabs = initialTabs;
      const openSessionTab = jest.fn().mockReturnValue(TAB_A);
      const applyResumingSession = jest.fn();
      const applyLoadedSessionStats = jest.fn();
      const processStreamEvent = jest.fn();
      const finalizeSessionHistory = jest.fn();
      const clearPendingUpdates = jest.fn();
      const markSessionActive = jest.fn();
      const setLiveModelStats = jest.fn();
      const setSessionProvider = jest.fn();
      const applyResumeFailure = jest.fn();
      const markTabIdle = jest.fn();

      const tabManagerMock = {
        pendingSessionLoad: computed(() => null),
        clearPendingSessionLoad: jest.fn(),
        activeTabSessionId: computed(() => null),
        activeTabStatus: computed(() => null),
        activeTabId: computed(() => null),
        visibleTabIds: signal<ReadonlySet<string>>(new Set()).asReadonly(),
        tabs: () => tabs,
        findTabByIdAcrossWorkspaces: jest.fn((tabId: TabId) => {
          const tab = tabs.find((candidate) => candidate.id === tabId);
          return tab ? { tab, workspacePath: 'D:/repo' } : null;
        }),
        findTabBySessionId: jest.fn(),
        switchTab: jest.fn(),
        openSessionTab,
        applyResumingSession,
        applyResumeFailure,
        markTabIdle,
        applyLoadedSessionStats,
        setLiveModelStats,
        setSessionProvider,
        markSessionActive,
      } as unknown as TabManagerService;
      const sessionManagerMock = {
        setStatus: jest.fn(),
        setSessionId: jest.fn(),
        setNodeMaps: jest.fn(),
      } as unknown as SessionManager;
      const streamingHandlerMock = {
        cleanupSessionDeduplication: jest.fn(),
        clearPendingUpdates,
        processStreamEvent,
        finalizeSessionHistory,
      } as unknown as StreamingHandlerService;

      TestBed.resetTestingModule();
      historyPagingMock.tailRequest.mockClear();
      historyPagingMock.recordTail.mockClear();
      TestBed.configureTestingModule({
        providers: [
          provideSurfaceActiveTesting(),
          SessionLoaderService,
          {
            provide: StreamViewportController,
            useValue: { requestStreamResync: requestStreamResyncMock },
          },
          {
            provide: SessionLivenessReconcilerService,
            useValue: { reconcileTab: reconcileTabMock },
          },
          { provide: HistoryMessageBuilder, useValue: {} },
          { provide: HistoryPagingService, useValue: historyPagingMock },
          { provide: ClaudeRpcService, useValue: { call: rpcCall } },
          {
            provide: VSCodeService,
            useValue: { config: () => ({ workspaceRoot: 'D:/repo' }) },
          },
          { provide: TabManagerService, useValue: tabManagerMock },
          { provide: SessionManager, useValue: sessionManagerMock },
          { provide: StreamingHandlerService, useValue: streamingHandlerMock },
          {
            provide: AgentMonitorStore,
            useValue: {
              loadCliSessions: jest.fn(),
              cliOutputDemand: signal([]),
            },
          },
        ],
      });
      return {
        service: TestBed.inject(SessionLoaderService),
        setTabs: (next: typeof tabs) => {
          tabs = next;
        },
        openSessionTab,
        applyResumingSession,
        applyLoadedSessionStats,
        processStreamEvent,
        finalizeSessionHistory,
        clearPendingUpdates,
        markSessionActive,
        setLiveModelStats,
        setSessionProvider,
        applyResumeFailure,
        markTabIdle,
        sessionManagerMock,
      };
    }

    it('installs the resume budget together with the snapshot on a session switch', async () => {
      const harness = makeTargetedService();
      const stats = {
        sessionId: SESSION,
        totalCost: 1,
        tokens: { input: 10, output: 5, cacheRead: 0, cacheCreation: 0 },
        messageCount: 2,
        model: 'claude-sonnet-4-5',
      };
      const budget = makeBudget(SESSION);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: { events: [{ type: 'noop' }], stats, budget },
            }
          : { success: true, data: {} },
      );

      await harness.service.switchSession(SESSION, {
        reason: 'compaction',
        activate: true,
        targetTabId: TAB_B,
      });

      expect(harness.applyLoadedSessionStats.mock.calls).toEqual([
        [TAB_B, stats, stats.model, budget],
      ]);
    });

    it('applies the accepted provider even without stats', async () => {
      const harness = makeTargetedService();
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                success: true,
                providerId: 'openrouter',
                events: [{ type: 'noop' }],
              },
            }
          : { success: true, data: {} },
      );
      await harness.service.switchSession(SESSION);
      expect(harness.setSessionProvider).toHaveBeenCalledWith(
        TAB_A,
        SESSION,
        'openrouter',
      );
    });

    it('restores history and stats to the second matching tab without opening or activating another tab', async () => {
      const harness = makeTargetedService();
      const stats = {
        sessionId: SESSION,
        totalCost: 4.2,
        tokens: { input: 10, output: 5, cacheRead: 2, cacheCreation: 1 },
        messageCount: 3,
        model: 'claude-sonnet-4-5',
      };
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                events: [{ type: 'noop' }],
                stats,
                historyPage: { olderCursor: 'older-cursor' },
              },
            }
          : { success: true, data: {} },
      );

      await harness.service.switchSession(SESSION, {
        reason: 'compaction',
        activate: true,
        targetTabId: TAB_B,
      });

      expect(harness.openSessionTab).not.toHaveBeenCalled();
      expect(harness.markSessionActive).not.toHaveBeenCalled();
      expect(rpcCall).toHaveBeenCalledWith(
        'chat:resume',
        expect.objectContaining({ sessionId: SESSION, tabId: TAB_B }),
        expect.anything(),
      );
      const resumePayload = rpcCall.mock.calls.find(
        ([method]) => method === 'chat:resume',
      )?.[1] as { activate?: boolean; historyPage?: { maxEvents: number } };
      expect(resumePayload.activate).toBeUndefined();
      expect(resumePayload.historyPage).toEqual({ maxEvents: 250 });
      expect(historyPagingMock.recordTail).toHaveBeenCalledWith(
        TAB_B,
        expect.objectContaining({
          historyPage: { olderCursor: 'older-cursor' },
        }),
      );
      expect(harness.applyResumingSession).toHaveBeenCalledWith(
        TAB_B,
        expect.anything(),
      );
      expect(harness.applyLoadedSessionStats).toHaveBeenCalledWith(
        TAB_B,
        stats,
        stats.model,
        undefined,
      );
      expect(harness.setLiveModelStats).toHaveBeenCalledWith(
        TAB_B,
        expect.objectContaining({
          model: stats.model,
          contextKnown: false,
          contextWindow: 0,
        }),
      );
      expect(harness.processStreamEvent).toHaveBeenCalledWith(
        expect.anything(),
        TAB_B,
        SESSION,
        { isReplay: true, fanOut: false },
      );
      expect(harness.finalizeSessionHistory).toHaveBeenCalledWith(
        TAB_B,
        undefined,
      );
    });

    it.each([
      ['absent', undefined],
      ['zero', { model: 'claude-sonnet-4-5', contextTokens: 0 }],
      ['historical', { model: 'claude-sonnet-4-5', contextTokens: 85_000 }],
    ])(
      'preserves a fresh compaction context seed over %s history context stats',
      async (_historyKind, contextSnapshot) => {
        const seededLiveStats = {
          model: 'claude-opus-5',
          contextUsed: 1200,
          contextWindow: 1_000_000,
          contextPercent: 0.1,
        };
        const harness = makeTargetedService([
          { id: TAB_A, claudeSessionId: SESSION, name: 'A' },
          {
            id: TAB_B,
            claudeSessionId: SESSION,
            name: 'B',
            liveModelStats: seededLiveStats,
          },
        ]);
        rpcCall.mockImplementation(async (method: string) =>
          method === 'chat:resume'
            ? {
                success: true,
                data: {
                  events: [{ type: 'noop' }],
                  stats: {
                    sessionId: SESSION,
                    totalCost: 4.2,
                    tokens: {
                      input: 10,
                      output: 5,
                      cacheRead: 2,
                      cacheCreation: 1,
                    },
                    messageCount: 3,
                    model: 'claude-sonnet-4-5',
                    ...(contextSnapshot ? { contextSnapshot } : {}),
                  },
                },
              }
            : { success: true, data: {} },
        );

        await harness.service.switchSession(SESSION, {
          reason: 'compaction',
          targetTabId: TAB_B,
        });

        expect(harness.setLiveModelStats).toHaveBeenLastCalledWith(
          TAB_B,
          seededLiveStats,
        );
      },
    );

    it('uses the dedicated context snapshot model instead of aggregate resume stats for the gauge', async () => {
      const harness = makeTargetedService();
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                events: [{ type: 'noop' }],
                stats: {
                  sessionId: SESSION,
                  totalCost: 35.668,
                  tokens: {
                    input: 896_000,
                    output: 300,
                    cacheRead: 0,
                    cacheCreation: 0,
                  },
                  messageCount: 250,
                  model: 'claude-sonnet-4-5',
                  modelUsageList: [
                    {
                      model: 'claude-sonnet-4-5',
                      inputTokens: 896_000,
                      outputTokens: 300,
                      costUSD: 35.668,
                    },
                  ],
                  contextSnapshot: {
                    model: 'claude-opus-5',
                    contextTokens: 11_016,
                  },
                },
              },
            }
          : { success: true, data: {} },
      );

      await harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB_B,
      });

      expect(harness.setLiveModelStats).toHaveBeenCalledWith(TAB_B, {
        model: 'claude-opus-5',
        contextUsed: 11_016,
        contextKnown: true,
        contextWindow: 0,
        contextPercent: 0,
      });
    });

    // TASK_2026_437 C15 / INV-9: `events` is the one transcript. A reply that
    // still carries only a text `messages` array (the deleted legacy shape)
    // is a reply with no history — it never renders as a second transcript.
    it('replays events into the explicit target and never installs a legacy messages transcript', async () => {
      const harness = makeTargetedService();
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? { success: true, data: { events: [{ type: 'noop' }] } }
          : { success: true, data: {} },
      );

      await harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB_B,
      });

      expect(harness.processStreamEvent).toHaveBeenCalledWith(
        { type: 'noop' },
        TAB_B,
        SESSION,
        { isReplay: true, fanOut: false },
      );
      expect(harness.finalizeSessionHistory).toHaveBeenCalledWith(
        TAB_B,
        undefined,
      );
    });

    it('treats a reply with only a legacy messages array as no history (INV-9)', async () => {
      const harness = makeTargetedService();
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                messages: [
                  {
                    id: 'm1',
                    role: 'assistant',
                    timestamp: 1,
                    content: 'restored',
                  },
                ],
              },
            }
          : { success: true, data: {} },
      );

      await expect(
        harness.service.switchSession(SESSION, {
          reason: 'compaction',
          targetTabId: TAB_B,
        }),
      ).rejects.toThrow(/chat:resume failed/);

      expect(harness.processStreamEvent).not.toHaveBeenCalled();
      expect(harness.applyResumeFailure).toHaveBeenCalledWith(TAB_B);
    });

    it('contains a stale targeted compaction snapshot and settles the tab idle', async () => {
      const harness = makeTargetedService();
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                staleSnapshot: true as const,
                success: true,
                providerId: 'openrouter',
                events: [{ type: 'stale-event' }],
                stats: { totalCost: 99 },
                cliSessions: [{ agentId: 'stale-agent' }],
                resumableSubagents: [{ toolCallId: 'stale-subagent' }],
              },
            }
          : { success: true, data: {} },
      );

      await expect(
        harness.service.switchSession(SESSION, {
          reason: 'compaction',
          targetTabId: TAB_B,
        }),
      ).resolves.toEqual({ staleSnapshot: true, replayed: false });

      expect(harness.applyResumeFailure).toHaveBeenCalledWith(TAB_B);
      expect(harness.markTabIdle).toHaveBeenCalledWith(TAB_B);
      expect(harness.sessionManagerMock.setStatus).toHaveBeenLastCalledWith(
        'loaded',
      );
      expect(harness.applyLoadedSessionStats).not.toHaveBeenCalled();
      expect(harness.processStreamEvent).not.toHaveBeenCalled();
      expect(harness.finalizeSessionHistory).not.toHaveBeenCalled();
      expect(harness.setSessionProvider).not.toHaveBeenCalled();
    });

    it('switchSession resolves { staleSnapshot: false } for a verified compaction reload and a normal resume', async () => {
      const harness = makeTargetedService();
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                events: [{ type: 'noop' }],
              },
            }
          : { success: true, data: {} },
      );

      await expect(
        harness.service.switchSession(SESSION, {
          reason: 'compaction',
          targetTabId: TAB_B,
        }),
      ).resolves.toEqual({ staleSnapshot: false, replayed: true });
      await expect(harness.service.switchSession(SESSION)).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });
    });

    it('applies a staleSnapshot response on a normal resume', async () => {
      const harness = makeTargetedService();
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                staleSnapshot: true as const,
                events: [{ type: 'normal resume still applies' }],
              },
            }
          : { success: true, data: {} },
      );

      await harness.service.switchSession(SESSION);

      expect(harness.processStreamEvent).toHaveBeenCalledWith(
        { type: 'normal resume still applies' },
        TAB_A,
        SESSION,
        { isReplay: true, fanOut: false },
      );
      expect(harness.finalizeSessionHistory).toHaveBeenCalledWith(
        TAB_A,
        undefined,
      );
      expect(harness.applyResumeFailure).not.toHaveBeenCalled();
    });

    it('adopts a null-owned target for a compaction reload', async () => {
      const harness = makeTargetedService([
        {
          id: TAB_A,
          claudeSessionId: null as unknown as SessionId,
          name: 'adoptable',
        },
      ]);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                events: [{ type: 'noop' }],
              },
            }
          : { success: true, data: {} },
      );

      await harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB_A,
      });

      expect(harness.applyResumingSession).toHaveBeenCalledWith(
        TAB_A,
        expect.objectContaining({ sessionId: SESSION }),
      );
      expect(harness.finalizeSessionHistory).toHaveBeenCalledWith(
        TAB_A,
        undefined,
      );
    });

    it('fails loudly when the target does not own the requested session', async () => {
      const harness = makeTargetedService([
        {
          id: TAB_A,
          claudeSessionId: 'another-session' as SessionId,
          name: 'A',
        },
      ]);

      await expect(
        harness.service.switchSession(SESSION, {
          reason: 'compaction',
          targetTabId: TAB_A,
        }),
      ).rejects.toThrow(/no longer owns session/i);
      expect(rpcCall).not.toHaveBeenCalled();
    });

    it('fails before writing when the target disappears during session load', async () => {
      let resolveLoad!: (value: { success: true; data: object }) => void;
      const load = new Promise<{ success: true; data: object }>((resolve) => {
        resolveLoad = resolve;
      });
      const harness = makeTargetedService();
      rpcCall.mockImplementation((method: string) =>
        method === 'session:load'
          ? load
          : Promise.resolve({
              success: true,
              data: { events: [{ type: 'noop' }] },
            }),
      );

      const pending = harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB_B,
      });
      await Promise.resolve();
      harness.setTabs([]);
      resolveLoad({ success: true, data: {} });

      await expect(pending).rejects.toThrow(/no longer owns session/i);
      expect(harness.applyResumingSession).not.toHaveBeenCalled();
    });

    it('stops downstream writes when the target disappears during chat resume', async () => {
      let resolveResume!: (value: {
        success: true;
        data: { events: Array<{ type: string }>; stats: object };
      }) => void;
      const resume = new Promise<{
        success: true;
        data: { events: Array<{ type: string }>; stats: object };
      }>((resolve) => {
        resolveResume = resolve;
      });
      const harness = makeTargetedService();
      rpcCall.mockImplementation((method: string) =>
        method === 'chat:resume'
          ? resume
          : Promise.resolve({ success: true, data: {} }),
      );

      const pending = harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB_B,
      });
      await Promise.resolve();
      await Promise.resolve();
      harness.setTabs([]);
      resolveResume({
        success: true,
        data: { events: [{ type: 'noop' }], stats: {} },
      });

      await expect(pending).rejects.toThrow(/no longer owns session/i);
      expect(harness.applyLoadedSessionStats).not.toHaveBeenCalled();
      expect(harness.processStreamEvent).not.toHaveBeenCalled();
      expect(harness.finalizeSessionHistory).not.toHaveBeenCalled();
    });

    it('deduplicates concurrent compaction reloads for the same target tab', async () => {
      let resolveLoad!: (value: { success: true; data: object }) => void;
      const load = new Promise<{ success: true; data: object }>((resolve) => {
        resolveLoad = resolve;
      });
      const harness = makeTargetedService();
      rpcCall.mockImplementation((method: string) =>
        method === 'session:load'
          ? load
          : Promise.resolve({
              success: true,
              data: {
                events: [{ type: 'noop' }],
              },
            }),
      );

      const first = harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB_A,
      });
      const duplicate = harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB_A,
      });

      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'session:load'),
      ).toHaveLength(1);
      resolveLoad({ success: true, data: {} });
      await Promise.all([first, duplicate]);
      expect(harness.finalizeSessionHistory).toHaveBeenCalledTimes(1);
    });

    it('keys in-flight targeted loads by both session and tab', async () => {
      let resolveLoad!: (value: { success: true; data: object }) => void;
      const load = new Promise<{ success: true; data: object }>((resolve) => {
        resolveLoad = resolve;
      });
      const harness = makeTargetedService();
      rpcCall.mockImplementation((method: string) =>
        method === 'session:load'
          ? load
          : Promise.resolve({
              success: true,
              data: {
                events: [{ type: 'noop' }],
              },
            }),
      );

      const first = harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB_A,
      });
      const second = harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB_B,
      });
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'session:load'),
      ).toHaveLength(2);

      resolveLoad({ success: true, data: {} });
      await Promise.all([first, second]);
      expect(harness.finalizeSessionHistory).toHaveBeenCalledWith(
        TAB_A,
        undefined,
      );
      expect(harness.finalizeSessionHistory).toHaveBeenCalledWith(
        TAB_B,
        undefined,
      );
    });
  });

  // Chunk sizes, yield counts, stop conditions and the live-event fence are
  // pinned in `session-history-replayer.service.spec.ts`. These cases pin how
  // `switchSession` drives the replayer.
  describe('chunked history replay through switchSession (TASK_2026_437 C15)', () => {
    const SESSION = 'session-chunked' as SessionId;
    const TAB = 'tab-chunked' as TabId;
    const originalMessageChannel = globalThis.MessageChannel;

    let yields: number;
    let holdYields: boolean;
    let heldDeliveries: Array<() => void>;
    let onYield: (() => void) | null;
    /** 1-based post that throws, or `null` for none. */
    let failPostAt: number | null;
    const postFailure = new Error('postMessage failed');

    beforeEach(() => {
      yields = 0;
      holdYields = false;
      heldDeliveries = [];
      onYield = null;
      failPostAt = null;
      // jsdom has no MessageChannel. This one counts yields and can hold a
      // delivery so a spec can act between two chunks.
      class ControlledMessageChannel {
        readonly port1: { onmessage: (() => void) | null; close: () => void } =
          { onmessage: null, close: () => undefined };
        readonly port2 = {
          postMessage: () => {
            yields++;
            onYield?.();
            if (failPostAt === yields) throw postFailure;
            const deliver = () => this.port1.onmessage?.();
            if (holdYields) {
              heldDeliveries.push(deliver);
            } else {
              void Promise.resolve().then(deliver);
            }
          },
          close: () => undefined,
        };
      }
      globalThis.MessageChannel =
        ControlledMessageChannel as unknown as typeof MessageChannel;
    });

    afterEach(() => {
      globalThis.MessageChannel = originalMessageChannel;
    });

    function historyEvents(
      count: number,
      prefix = 'e',
    ): FlatStreamEventUnion[] {
      return Array.from(
        { length: count },
        (_, index) =>
          ({
            id: `${prefix}${index}`,
            eventType: 'text_delta',
            timestamp: index,
          }) as unknown as FlatStreamEventUnion,
      );
    }

    async function until(condition: () => boolean): Promise<void> {
      for (let turn = 0; turn < 200 && !condition(); turn++) {
        await Promise.resolve();
      }
      expect(condition()).toBe(true);
    }

    function makeChunkedService() {
      let tabs: Array<{
        id: string;
        claudeSessionId: string | null;
        bot?: BotTabBinding;
      }> = [{ id: TAB, claudeSessionId: SESSION }];
      const tabsVersion = signal(0);
      const processStreamEvent = jest.fn();
      const finalizeSessionHistory = jest.fn();
      const clearPendingUpdates = jest.fn();
      const applyResumeFailure = jest.fn();
      const applyResumingSession = jest.fn();
      const setStreamingState = jest.fn();
      const setStatus = jest.fn();
      const tabManagerMock = {
        pendingSessionLoad: computed(() => null),
        clearPendingSessionLoad: jest.fn(),
        activeTabSessionId: computed(() => null),
        activeTabStatus: computed(() => null),
        activeTabId: computed(() => null),
        visibleTabIds: signal<ReadonlySet<string>>(new Set()).asReadonly(),
        tabs: () => {
          tabsVersion();
          return tabs;
        },
        findTabByIdAcrossWorkspaces: jest.fn((tabId: string) => {
          const tab = tabs.find((candidate) => candidate.id === tabId);
          return tab ? { tab, workspacePath: 'D:/repo' } : null;
        }),
        findTabBySessionId: jest.fn().mockReturnValue(null),
        switchTab: jest.fn(),
        openSessionTab: jest.fn().mockReturnValue(TAB),
        applyResumingSession,
        applyResumeFailure,
        setStreamingState,
        markTabIdle: jest.fn(),
        applyLoadedSessionStats: jest.fn(),
        setLiveModelStats: jest.fn(),
        setSessionProvider: jest.fn(),
        markSessionActive: jest.fn(),
      } as unknown as TabManagerService;

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideSurfaceActiveTesting(),
          SessionLoaderService,
          {
            provide: StreamViewportController,
            useValue: { requestStreamResync: requestStreamResyncMock },
          },
          {
            provide: SessionLivenessReconcilerService,
            useValue: { reconcileTab: reconcileTabMock },
          },
          { provide: HistoryMessageBuilder, useValue: {} },
          { provide: HistoryPagingService, useValue: historyPagingMock },
          { provide: ClaudeRpcService, useValue: { call: rpcCall } },
          {
            provide: VSCodeService,
            useValue: { config: () => ({ workspaceRoot: 'D:/repo' }) },
          },
          { provide: TabManagerService, useValue: tabManagerMock },
          {
            provide: SessionManager,
            useValue: {
              setStatus,
              status: () => 'resuming',
              sessionId: () => SESSION,
              setSessionId: jest.fn(),
              setNodeMaps: jest.fn(),
            },
          },
          {
            provide: StreamingHandlerService,
            useValue: {
              cleanupSessionDeduplication: jest.fn(),
              clearPendingUpdates,
              processStreamEvent,
              finalizeSessionHistory,
            },
          },
          {
            provide: AgentMonitorStore,
            useValue: {
              loadCliSessions: jest.fn(),
              cliOutputDemand: signal([]),
            },
          },
        ],
      });
      return {
        service: TestBed.inject(SessionLoaderService),
        setTabs: (next: typeof tabs) => {
          tabs = next;
          tabsVersion.update((version) => version + 1);
        },
        processStreamEvent,
        finalizeSessionHistory,
        clearPendingUpdates,
        applyResumeFailure,
        applyResumingSession,
        setStreamingState,
        setStatus,
      };
    }

    function resumeWith(...replies: FlatStreamEventUnion[][]): void {
      let call = 0;
      rpcCall.mockImplementation(async (method: string) => {
        if (method !== 'chat:resume') return { success: true, data: {} };
        const events = replies[Math.min(call, replies.length - 1)];
        call++;
        return { success: true, data: { events, stats: null } };
      });
    }

    it('shows the shell while resume is pending and replays only its events', async () => {
      const harness = makeChunkedService();
      let finishResume!: (value: unknown) => void;
      const resume = new Promise<unknown>((resolve) => {
        finishResume = resolve;
      });
      rpcCall.mockImplementation((method: string) =>
        method === 'chat:resume'
          ? resume
          : Promise.resolve({ success: true, data: {} }),
      );

      const pending = harness.service.switchSession(SESSION);
      await until(() =>
        rpcCall.mock.calls.some(([method]) => method === 'chat:resume'),
      );
      expect(harness.applyResumingSession).toHaveBeenCalledWith(
        TAB,
        expect.objectContaining({
          sessionId: SESSION,
          streamingState: expect.objectContaining({ events: new Map() }),
        }),
      );
      expect(harness.setStatus).toHaveBeenLastCalledWith('resuming');
      expect(harness.processStreamEvent).not.toHaveBeenCalled();

      finishResume({ success: true, data: { events: historyEvents(2) } });
      await pending;
      expect(harness.processStreamEvent).toHaveBeenCalledTimes(2);
      expect(harness.setStatus).toHaveBeenLastCalledWith('loaded');
    });

    it('finishes the older tab from its JSONL events after a different cold session is selected', async () => {
      const harness = makeChunkedService();
      const nextSession = 'session-next' as SessionId;
      const nextTab = 'tab-next' as TabId;
      const tabs = TestBed.inject(TabManagerService);
      (tabs.openSessionTab as jest.Mock).mockImplementation((id: SessionId) =>
        id === SESSION ? TAB : nextTab,
      );
      const oldTab = { status: 'loaded', transcript: [] as string[] };
      harness.applyResumingSession.mockImplementation((tabId: string) => {
        if (tabId === TAB) {
          oldTab.status = 'resuming';
          oldTab.transcript = [];
        }
      });
      harness.processStreamEvent.mockImplementation(
        (event: { id: string }, tabId: string) => {
          if (tabId === TAB) oldTab.transcript.push(event.id);
        },
      );
      harness.finalizeSessionHistory.mockImplementation((tabId: string) => {
        if (tabId === TAB) oldTab.status = 'loaded';
      });
      let finishOld!: (value: unknown) => void;
      const oldResume = new Promise<unknown>((resolve) => {
        finishOld = resolve;
      });
      rpcCall.mockImplementation(
        (method: string, args: { sessionId: SessionId }) => {
          if (method !== 'chat:resume')
            return Promise.resolve({ success: true, data: {} });
          return args.sessionId === SESSION
            ? oldResume
            : Promise.resolve({
                success: true,
                data: { events: historyEvents(1, 'new-') },
              });
        },
      );

      const older = harness.service.switchSession(SESSION);
      await until(() =>
        rpcCall.mock.calls.some(([method]) => method === 'chat:resume'),
      );
      expect(harness.applyResumingSession).toHaveBeenCalledWith(
        TAB,
        expect.objectContaining({
          streamingState: expect.objectContaining({ events: new Map() }),
        }),
      );
      await harness.service.switchSession(nextSession);
      finishOld({ success: true, data: { events: historyEvents(1, 'old-') } });
      await older;
      expect(
        harness.processStreamEvent.mock.calls.map(([event]) => event.id),
      ).toEqual(['new-0', 'old-0']);
      expect(harness.finalizeSessionHistory).toHaveBeenCalledWith(
        TAB,
        undefined,
      );
      expect(harness.applyResumeFailure).not.toHaveBeenCalledWith(TAB);
      expect(oldTab).toEqual({ status: 'loaded', transcript: ['old-0'] });
      expect(harness.setStatus).toHaveBeenLastCalledWith('loaded');
    });

    it('settles and reports an older tab when its resume rejects after another cold switch', async () => {
      const harness = makeChunkedService();
      const nextSession = 'session-next' as SessionId;
      const nextTab = 'tab-next' as TabId;
      const tabs = TestBed.inject(TabManagerService);
      (tabs.openSessionTab as jest.Mock).mockImplementation((id: SessionId) =>
        id === SESSION ? TAB : nextTab,
      );
      const oldTab = { status: 'loaded', transcript: [] as string[] };
      harness.applyResumingSession.mockImplementation((tabId: string) => {
        if (tabId === TAB) {
          oldTab.status = 'resuming';
          oldTab.transcript = [];
        }
      });
      harness.applyResumeFailure.mockImplementation((tabId: string) => {
        if (tabId === TAB) oldTab.status = 'loaded';
      });
      let rejectOld!: (error: Error) => void;
      const oldResume = new Promise<unknown>((_resolve, reject) => {
        rejectOld = reject;
      });
      rpcCall.mockImplementation(
        (method: string, args: { sessionId: SessionId }) => {
          if (method !== 'chat:resume')
            return Promise.resolve({ success: true, data: {} });
          return args.sessionId === SESSION
            ? oldResume
            : Promise.resolve({
                success: true,
                data: { events: historyEvents(1, 'new-') },
              });
        },
      );

      const older = harness.service.switchSession(SESSION);
      const oldFailure = expect(older).rejects.toThrow('older resume failed');
      await until(() =>
        rpcCall.mock.calls.some(([method]) => method === 'chat:resume'),
      );
      await harness.service.switchSession(nextSession);
      rejectOld(new Error('older resume failed'));
      await oldFailure;
      expect(harness.applyResumeFailure).toHaveBeenCalledWith(TAB);
      expect(oldTab).toEqual({ status: 'loaded', transcript: [] });
      expect(harness.setStatus).toHaveBeenLastCalledWith('loaded');
    });

    it('keeps delivered history when Codex activation fails', async () => {
      const harness = makeChunkedService();
      const tabs = TestBed.inject(TabManagerService);
      tabs.setSessionProvider = jest.fn();
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                success: true,
                events: historyEvents(1),
                activated: false,
                activationErrorCode: 'CODEX_RUNTIME_FAILED',
              },
            }
          : { success: true, data: {} },
      );

      await expect(
        harness.service.switchSession(SESSION, { activate: true }),
      ).resolves.toEqual({ staleSnapshot: false, replayed: true });
      expect(harness.processStreamEvent).toHaveBeenCalledTimes(1);
      expect(harness.applyResumeFailure).not.toHaveBeenCalled();
      expect(tabs.markSessionActive).not.toHaveBeenCalled();
      expect(harness.setStatus).toHaveBeenLastCalledWith('loaded');
    });

    it('marks a missing working directory unavailable and does not retry resume', async () => {
      const harness = makeChunkedService();
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: { success: false, errorCode: 'SESSION_FOLDER_UNAVAILABLE' },
            }
          : { success: true, data: {} },
      );
      await expect(harness.service.switchSession(SESSION)).resolves.toEqual({
        staleSnapshot: false,
        replayed: false,
      });
      expect(harness.service.unavailableSessions().has(SESSION)).toBe(true);
      await harness.service.switchSession(SESSION);
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:resume'),
      ).toHaveLength(1);
      expect(harness.applyResumeFailure).toHaveBeenCalledTimes(1);
    });

    it('delivers the live snapshot when unavailable history skips a resync', async () => {
      const harness = makeChunkedService();
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: { success: false, errorCode: 'SESSION_FOLDER_UNAVAILABLE' },
            }
          : { success: true, data: {} },
      );
      await harness.service.switchSession(SESSION);
      const apply = jest.fn();
      const events = historyEvents(1);
      await harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
        liveSeed: { events, apply },
      });
      expect(apply).toHaveBeenCalledWith(events);
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:resume'),
      ).toHaveLength(1);
    });

    it('ignores an unavailable reply from an older overlapping resync', async () => {
      const harness = makeChunkedService();
      let finishOld: ((value: unknown) => void) | undefined;
      let resumes = 0;
      rpcCall.mockImplementation((method: string) => {
        if (method === 'session:load')
          return Promise.resolve({ success: true, data: {} });
        resumes++;
        return resumes === 1
          ? new Promise<unknown>((resolve) => {
              finishOld = resolve;
            })
          : Promise.resolve({
              success: true,
              data: { events: historyEvents(1), stats: null },
            });
      });
      const old = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
      });
      await until(() => finishOld !== undefined);
      const current = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
      });
      await expect(current).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });
      finishOld?.({
        success: true,
        data: { success: false, errorCode: 'SESSION_FOLDER_UNAVAILABLE' },
      });
      await expect(old).resolves.toEqual({
        staleSnapshot: false,
        replayed: false,
      });
      expect(harness.service.unavailableSessions().has(SESSION)).toBe(false);
      expect(harness.applyResumeFailure).not.toHaveBeenCalled();
    });

    it('suppresses background resync and rechecks an explicit open after cooldown', async () => {
      jest.useFakeTimers();
      try {
        const harness = makeChunkedService();
        let missing = true;
        rpcCall.mockImplementation(async (method: string) =>
          method === 'chat:resume'
            ? missing
              ? {
                  success: true,
                  data: {
                    success: false,
                    errorCode: 'SESSION_FOLDER_UNAVAILABLE',
                  },
                }
              : {
                  success: true,
                  data: {
                    success: true,
                    events: historyEvents(1),
                    stats: null,
                  },
                }
            : { success: true, data: {} },
        );
        const resumes = () =>
          rpcCall.mock.calls.filter(([method]) => method === 'chat:resume');
        await harness.service.switchSession(SESSION);
        await harness.service.switchSession(SESSION, { reason: 'resync' });
        await harness.service.switchSession(SESSION);
        expect(resumes()).toHaveLength(1);
        await jest.advanceTimersByTimeAsync(
          SessionLoaderService.UNAVAILABLE_SESSION_RECHECK_MS,
        );
        await harness.service.switchSession(SESSION, { reason: 'resync' });
        expect(resumes()).toHaveLength(1);
        missing = false;
        await harness.service.switchSession(SESSION);
        expect(resumes()).toHaveLength(2);
        expect(harness.service.unavailableSessions().has(SESSION)).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    function activationSurface(harness: ReturnType<typeof makeChunkedService>) {
      const tabs = TestBed.inject(TabManagerService);
      const historyMessage = {
        id: 'hist-1',
        role: 'user' as const,
        rawContent: 'kept history',
      };
      const setMessages = jest.fn();
      Object.defineProperty(tabs, 'setSessionProvider', { value: jest.fn() });
      Object.defineProperty(tabs, 'setMessages', { value: setMessages });
      Object.defineProperty(tabs, 'findTabByIdAcrossWorkspaces', {
        value: jest.fn((tabId: string) => ({
          tab: {
            id: tabId,
            claudeSessionId: SESSION,
            messages: [historyMessage],
          },
          workspacePath: 'D:/repo',
        })),
      });
      return { tabs, historyMessage, setMessages, service: harness.service };
    }

    function resumeActivation(data: {
      activated?: boolean;
      activationError?: string;
      activationErrorCode?: 'CODEX_RUNTIME_FAILED';
    }): void {
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                success: true,
                events: historyEvents(1),
                ...data,
              },
            }
          : { success: true, data: {} },
      );
    }

    it('appends activationError once after the loaded history', async () => {
      const harness = makeChunkedService();
      const surface = activationSurface(harness);
      const activationError =
        'Codex cannot resume this chat because its execution profile has changed. Start a new chat to use the current permission policy.';
      resumeActivation({ activated: false, activationError });

      await expect(
        surface.service.switchSession(SESSION, { activate: true }),
      ).resolves.toEqual({ staleSnapshot: false, replayed: true });

      expect(harness.processStreamEvent).toHaveBeenCalledTimes(1);
      expect(harness.applyResumeFailure).not.toHaveBeenCalled();
      expect(surface.setMessages).toHaveBeenCalledTimes(1);
      expect(
        harness.processStreamEvent.mock.invocationCallOrder[0],
      ).toBeLessThan(surface.setMessages.mock.invocationCallOrder[0]);
      const call = surface.setMessages.mock.calls[0];
      expect(call?.[0]).toBe(TAB);
      const messages = call?.[1] as Array<{ rawContent?: string }>;
      expect(messages).toHaveLength(2);
      expect(messages[0]).toBe(surface.historyMessage);
      expect(messages[1]?.rawContent).toBe(
        `Message delivery failed. ${activationError}`,
      );
    });

    it('does not append an error when activation succeeded', async () => {
      const harness = makeChunkedService();
      const surface = activationSurface(harness);
      resumeActivation({
        activated: true,
        activationError: 'must stay hidden',
      });

      await expect(
        surface.service.switchSession(SESSION, { activate: true }),
      ).resolves.toEqual({ staleSnapshot: false, replayed: true });

      expect(harness.processStreamEvent).toHaveBeenCalledTimes(1);
      expect(surface.setMessages).not.toHaveBeenCalled();
      expect(surface.tabs.markSessionActive).toHaveBeenCalledTimes(1);
    });

    it('does not append an error when activationError is absent', async () => {
      const harness = makeChunkedService();
      const surface = activationSurface(harness);
      resumeActivation({ activated: false });

      await expect(
        surface.service.switchSession(SESSION, { activate: true }),
      ).resolves.toEqual({ staleSnapshot: false, replayed: true });

      expect(harness.processStreamEvent).toHaveBeenCalledTimes(1);
      expect(surface.setMessages).not.toHaveBeenCalled();
      expect(surface.tabs.markSessionActive).not.toHaveBeenCalled();
    });

    it('does not append an error when the resume did not ask to activate', async () => {
      const harness = makeChunkedService();
      const surface = activationSurface(harness);
      resumeActivation({
        activated: false,
        activationError: 'must stay hidden',
      });

      await expect(surface.service.switchSession(SESSION)).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });

      expect(harness.processStreamEvent).toHaveBeenCalledTimes(1);
      expect(surface.setMessages).not.toHaveBeenCalled();
    });

    it('maps a coded activation failure with the start and continue text', async () => {
      const harness = makeChunkedService();
      const surface = activationSurface(harness);
      const activationError = 'runtime exploded';
      resumeActivation({
        activated: false,
        activationError,
        activationErrorCode: 'CODEX_RUNTIME_FAILED',
      });

      await expect(
        surface.service.switchSession(SESSION, { activate: true }),
      ).resolves.toEqual({ staleSnapshot: false, replayed: true });

      expect(harness.processStreamEvent).toHaveBeenCalledTimes(1);
      expect(surface.setMessages).toHaveBeenCalledTimes(1);
      const messages = surface.setMessages.mock.calls[0]?.[1] as Array<{
        rawContent?: string;
      }>;
      expect(messages[0]).toBe(surface.historyMessage);
      expect(messages[1]?.rawContent).toBe(
        `Message delivery failed. ${mapChatSendFailureText(
          'CODEX_RUNTIME_FAILED',
          activationError,
          activationError,
        )}`,
      );
    });

    describe('targeted bot history', () => {
      function loadBot(waitFor: 'session:load' | 'chat:resume') {
        const harness = makeChunkedService();
        harness.setTabs([
          {
            id: TAB,
            claudeSessionId: SESSION,
            bot: {
              botId: 'helper',
              botName: 'Helper',
              workspaceRoot: 'D:/repo',
              conversationId: 'conversation-1',
            },
          },
        ]);
        const replayer = TestBed.inject(SessionHistoryReplayer);
        const order: string[] = [];
        let finish: (() => void) | undefined;
        rpcCall.mockImplementation((method: string) => {
          const reply = {
            success: true,
            data: method === 'chat:resume' ? { events: historyEvents(1) } : {},
          };
          if (method !== waitFor) return Promise.resolve(reply);
          return new Promise((resolve) => {
            finish = () => resolve(reply);
          });
        });
        harness.processStreamEvent.mockImplementation((event: { id: string }) =>
          order.push(event.id),
        );
        const pending = harness.service.switchSession(SESSION, {
          targetTabId: TAB,
        });
        const resume = async () => {
          await until(() => finish !== undefined);
          finish?.();
          return pending;
        };
        return {
          harness,
          replayer,
          order,
          resume,
          waiting: () => finish !== undefined,
        };
      }

      it('delivers the first live reply after history even if it arrives during session:load', async () => {
        const { replayer, order, resume } = loadBot('session:load');
        const reply = {
          sessionId: SESSION,
          messageId: 'live',
          source: 'stream',
        } as const;
        const events: FlatStreamEventUnion[] = [
          {
            ...reply,
            id: 'start',
            eventType: 'message_start',
            timestamp: 1,
            role: 'assistant',
          },
          {
            ...reply,
            id: 'text',
            eventType: 'text_delta',
            timestamp: 2,
            blockIndex: 0,
            delta: 'The draft is ready.',
          },
          { ...reply, id: 'end', eventType: 'message_complete', timestamp: 3 },
        ];
        for (const event of events) {
          expect(
            replayer.deferLiveEvent(event, TAB, SESSION, () =>
              order.push(event.eventType),
            ),
          ).toBe(true);
        }
        expect(order).toEqual([]);
        await expect(resume()).resolves.toMatchObject({ replayed: true });
        expect(order).toEqual([
          'e0',
          'message_start',
          'text_delta',
          'message_complete',
        ]);
      });

      it.each(['session:load', 'chat:resume'] as const)(
        'preserves live chunks and requests one resync on overflow during %s',
        async (method) => {
          requestStreamResyncMock.mockClear();
          const { harness, replayer, resume, waiting } = loadBot(method);
          await until(waiting);
          const overflow = jest
            .spyOn(replayer, 'overflowedDuring')
            .mockReturnValue(true);
          try {
            await expect(resume()).resolves.toMatchObject({ replayed: false });
            if (method === 'session:load') {
              expect(harness.applyResumingSession).not.toHaveBeenCalled();
            }
            expect(harness.applyResumeFailure).not.toHaveBeenCalled();
            expect(harness.processStreamEvent).not.toHaveBeenCalled();
            expect(requestStreamResyncMock).toHaveBeenCalledTimes(1);
            expect(requestStreamResyncMock).toHaveBeenCalledWith(TAB);
          } finally {
            overflow.mockRestore();
          }
        },
      );

      it('does not wipe a tab that changed ownership during session:load', async () => {
        const { harness, resume } = loadBot('session:load');
        harness.setTabs([{ id: TAB, claudeSessionId: 'another-session' }]);
        await expect(resume()).resolves.toMatchObject({ replayed: false });
        expect(harness.applyResumingSession).not.toHaveBeenCalled();
        expect(harness.processStreamEvent).not.toHaveBeenCalled();
      });
    });

    it('claims a resync before session:load and releases history, seed, then buffered live events', async () => {
      const harness = makeChunkedService();
      const replayer = TestBed.inject(SessionHistoryReplayer);
      const order: string[] = [];
      let finishLoad: ((value: unknown) => void) | undefined;
      rpcCall.mockImplementation((method: string) =>
        method === 'session:load'
          ? new Promise<unknown>((resolve) => {
              finishLoad = resolve;
            })
          : Promise.resolve({
              success: true,
              data: { events: historyEvents(1) },
            }),
      );
      harness.processStreamEvent.mockImplementation((event: { id: string }) =>
        order.push(event.id),
      );
      const seedEvent = {
        id: 'seed',
        eventType: 'message_start',
        sessionId: SESSION,
      } as FlatStreamEventUnion;
      const pending = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
        liveSeed: {
          events: [seedEvent],
          apply: (events) => {
            for (const event of events) order.push(event.id);
          },
        },
      });
      expect(
        replayer.deferLiveEvent(
          { id: 'live', sessionId: SESSION } as FlatStreamEventUnion,
          TAB,
          SESSION,
          () => order.push('live'),
        ),
      ).toBe(true);
      finishLoad?.({ success: true, data: {} });
      await expect(pending).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });
      expect(order).toEqual(['e0', 'seed', 'live']);
      expect(rpcCall).toHaveBeenCalledWith(
        'chat:resume',
        expect.objectContaining({ historyBlockOwners: true }),
        expect.anything(),
      );
    });

    it('starts a second compaction reload drained by release after a failed load', async () => {
      const harness = makeChunkedService();
      const replayer = TestBed.inject(SessionHistoryReplayer);
      let finishLoad: ((value: unknown) => void) | undefined;
      let loads = 0;
      rpcCall.mockImplementation((method: string) => {
        if (method === 'session:load') {
          loads++;
          return loads === 1
            ? new Promise<unknown>((resolve) => {
                finishLoad = resolve;
              })
            : Promise.resolve({ success: true, data: {} });
        }
        return Promise.resolve({
          success: true,
          data: { events: historyEvents(1) },
        });
      });
      const first = harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB,
      });
      const secondCalls: Array<Promise<unknown>> = [];
      replayer.deferLiveEvent(
        {
          id: 'compaction',
          eventType: 'compaction_complete',
          sessionId: SESSION,
        } as FlatStreamEventUnion,
        TAB,
        SESSION,
        () => {
          secondCalls.push(
            harness.service.switchSession(SESSION, {
              reason: 'compaction',
              targetTabId: TAB,
            }),
          );
        },
      );
      finishLoad?.({ success: false, error: 'offline' });
      await expect(first).rejects.toThrow('session:load failed');
      expect(loads).toBe(2);
      await expect(secondCalls[0]).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });
    });

    it('resets streaming state without clearing messages before applying a non-empty seed after session:load fails', async () => {
      const harness = makeChunkedService();
      const replayer = TestBed.inject(SessionHistoryReplayer);
      let finishLoad: ((value: unknown) => void) | undefined;
      rpcCall.mockImplementation((method: string) =>
        method === 'session:load'
          ? new Promise<unknown>((resolve) => {
              finishLoad = resolve;
            })
          : Promise.resolve({
              success: true,
              data: { events: historyEvents(1) },
            }),
      );
      const order: string[] = [];
      harness.setStreamingState.mockImplementation(() => order.push('reset'));
      const pending = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
        liveSeed: {
          events: historyEvents(1, 'seed-'),
          apply: () => order.push('seed'),
        },
      });
      replayer.deferLiveEvent(
        {
          id: 'live',
          eventType: 'agent_progress',
          sessionId: SESSION,
        } as unknown as FlatStreamEventUnion,
        TAB,
        SESSION,
        () => order.push('live'),
      );
      finishLoad?.({ success: false, error: 'offline' });
      await expect(pending).rejects.toThrow('session:load failed');
      expect(order).toEqual(['reset', 'seed', 'live']);
      expect(harness.applyResumingSession).not.toHaveBeenCalled();
    });

    it('reports replayed: false when a resync is cancelled, unavailable, or overflows', async () => {
      const harness = makeChunkedService();
      const replayer = TestBed.inject(SessionHistoryReplayer);

      rpcCall.mockImplementation((method: string) =>
        method === 'chat:resume'
          ? Promise.resolve({ success: true, data: { cancelled: true } })
          : Promise.resolve({ success: true, data: {} }),
      );
      await expect(
        harness.service.switchSession(SESSION, {
          reason: 'resync',
          targetTabId: TAB,
        }),
      ).resolves.toEqual({ staleSnapshot: false, replayed: false });

      const overflowSpy = jest
        .spyOn(replayer, 'overflowedDuring')
        .mockReturnValue(true);
      rpcCall.mockImplementation((method: string) =>
        method === 'chat:resume'
          ? Promise.resolve({
              success: true,
              data: { events: historyEvents(1) },
            })
          : Promise.resolve({ success: true, data: {} }),
      );
      await expect(
        harness.service.switchSession(SESSION, {
          reason: 'resync',
          targetTabId: TAB,
        }),
      ).resolves.toEqual({ staleSnapshot: false, replayed: false });
      overflowSpy.mockRestore();

      rpcCall.mockImplementation((method: string) =>
        method === 'chat:resume'
          ? Promise.resolve({
              success: true,
              data: {
                success: false,
                errorCode: 'SESSION_FOLDER_UNAVAILABLE',
              },
            })
          : Promise.resolve({ success: true, data: {} }),
      );
      await expect(
        harness.service.switchSession(SESSION, {
          reason: 'resync',
          targetTabId: TAB,
        }),
      ).resolves.toEqual({ staleSnapshot: false, replayed: false });
    });

    it('resets streaming state before non-empty liveSeed on cancelled and SESSION_FOLDER_UNAVAILABLE resyncs, and keeps it when liveSeed is empty', async () => {
      const harness = makeChunkedService();
      const replayer = TestBed.inject(SessionHistoryReplayer);

      // 1. cancelled + non-empty liveSeed resets streamingState before seed + live.
      let finishResume: ((value: unknown) => void) | undefined;
      rpcCall.mockImplementation((method: string) =>
        method === 'chat:resume'
          ? new Promise<unknown>((resolve) => {
              finishResume = resolve;
            })
          : Promise.resolve({ success: true, data: {} }),
      );
      const cancelOrder: string[] = [];
      harness.setStreamingState.mockImplementation(() =>
        cancelOrder.push('reset'),
      );
      const cancelPending = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
        liveSeed: {
          events: historyEvents(1, 'seed-cancel-'),
          apply: () => cancelOrder.push('seed'),
        },
      });
      await until(() => finishResume !== undefined);
      replayer.deferLiveEvent(
        {
          id: 'live-cancel',
          eventType: 'agent_progress',
          sessionId: SESSION,
        } as unknown as FlatStreamEventUnion,
        TAB,
        SESSION,
        () => cancelOrder.push('live'),
      );
      finishResume?.({ success: true, data: { cancelled: true } });
      await expect(cancelPending).resolves.toEqual({
        staleSnapshot: false,
        replayed: false,
      });
      expect(cancelOrder).toEqual(['reset', 'seed', 'live']);

      // 2. cancelled + empty liveSeed does NOT reset streamingState.
      harness.setStreamingState.mockClear();
      rpcCall.mockImplementation((method: string) =>
        method === 'chat:resume'
          ? Promise.resolve({ success: true, data: { cancelled: true } })
          : Promise.resolve({ success: true, data: {} }),
      );
      await expect(
        harness.service.switchSession(SESSION, {
          reason: 'resync',
          targetTabId: TAB,
          liveSeed: { events: [], apply: jest.fn() },
        }),
      ).resolves.toEqual({ staleSnapshot: false, replayed: false });
      expect(harness.setStreamingState).not.toHaveBeenCalled();

      // 3. SESSION_FOLDER_UNAVAILABLE + non-empty liveSeed resets streamingState before seed + live.
      finishResume = undefined;
      rpcCall.mockImplementation((method: string) =>
        method === 'chat:resume'
          ? new Promise<unknown>((resolve) => {
              finishResume = resolve;
            })
          : Promise.resolve({ success: true, data: {} }),
      );
      const unavailOrder: string[] = [];
      harness.setStreamingState.mockImplementation(() =>
        unavailOrder.push('reset'),
      );
      const unavailPending = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
        liveSeed: {
          events: historyEvents(1, 'seed-unavail-'),
          apply: () => unavailOrder.push('seed'),
        },
      });
      await until(() => finishResume !== undefined);
      replayer.deferLiveEvent(
        {
          id: 'live-unavail',
          eventType: 'agent_progress',
          sessionId: SESSION,
        } as unknown as FlatStreamEventUnion,
        TAB,
        SESSION,
        () => unavailOrder.push('live'),
      );
      finishResume?.({
        success: true,
        data: { success: false, errorCode: 'SESSION_FOLDER_UNAVAILABLE' },
      });
      await expect(unavailPending).resolves.toEqual({
        staleSnapshot: false,
        replayed: false,
      });
      expect(unavailOrder).toEqual(['reset', 'seed', 'live']);
    });

    it('keeps existing messages and status when a resync fails on session:load or chat:resume', async () => {
      const harness = makeChunkedService();
      rpcCall.mockImplementation((method: string) =>
        method === 'session:load'
          ? Promise.resolve({ success: false, error: 'Remote connection lost' })
          : Promise.resolve({
              success: true,
              data: { events: historyEvents(1) },
            }),
      );
      await expect(
        harness.service.switchSession(SESSION, {
          reason: 'resync',
          targetTabId: TAB,
        }),
      ).rejects.toThrow('session:load failed');
      expect(harness.applyResumingSession).not.toHaveBeenCalled();
      expect(harness.applyResumeFailure).not.toHaveBeenCalled();
      expect(harness.setStreamingState).not.toHaveBeenCalled();

      rpcCall.mockImplementation((method: string) =>
        method === 'session:load'
          ? Promise.resolve({ success: true, data: {} })
          : Promise.resolve({
              success: false,
              error: 'Remote connection lost',
            }),
      );
      await expect(
        harness.service.switchSession(SESSION, {
          reason: 'resync',
          targetTabId: TAB,
        }),
      ).rejects.toThrow('chat:resume failed');
      expect(harness.applyResumingSession).not.toHaveBeenCalled();
      expect(harness.applyResumeFailure).not.toHaveBeenCalled();
      expect(harness.setStreamingState).not.toHaveBeenCalled();
    });

    it('resets streaming state on an overflowed resync before seed and buffered live release', async () => {
      requestStreamResyncMock.mockClear();
      const harness = makeChunkedService();
      const replayer = TestBed.inject(SessionHistoryReplayer);
      let finishLoad: ((value: unknown) => void) | undefined;
      rpcCall.mockImplementation((method: string) =>
        method === 'session:load'
          ? new Promise<unknown>((resolve) => {
              finishLoad = resolve;
            })
          : Promise.resolve({
              success: true,
              data: { events: historyEvents(1) },
            }),
      );
      const order: string[] = [];
      let visible = 'old content';
      harness.setStreamingState.mockImplementation(() => {
        order.push('reset');
        visible = '';
      });
      const pending = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
        liveSeed: {
          events: historyEvents(1, 'seed-'),
          apply: () => {
            order.push('seed');
            visible += 'seed';
          },
        },
      });
      replayer.deferLiveEvent(
        {
          id: 'live',
          eventType: 'agent_progress',
          sessionId: SESSION,
        } as unknown as FlatStreamEventUnion,
        TAB,
        SESSION,
        () => {
          order.push('live');
          visible += 'live';
        },
      );
      jest.spyOn(replayer, 'overflowedDuring').mockReturnValue(true);
      finishLoad?.({ success: true, data: {} });
      await expect(pending).resolves.toEqual({
        staleSnapshot: false,
        replayed: false,
      });
      expect(order).toEqual(['reset', 'seed', 'live']);
      expect(visible).toBe('seedlive');
      expect(harness.applyResumingSession).not.toHaveBeenCalled();
      expect(requestStreamResyncMock).toHaveBeenCalledWith(TAB);
    });

    it('preserves the compaction gauge for a resync that arrived before the delayed compaction completed', async () => {
      const harness = makeChunkedService();
      let finishLoad: ((value: unknown) => void) | undefined;
      let loads = 0;
      rpcCall.mockImplementation((method: string) => {
        if (method === 'session:load') {
          loads++;
          return loads === 1
            ? new Promise<unknown>((resolve) => {
                finishLoad = resolve;
              })
            : Promise.resolve({ success: true, data: {} });
        }
        return Promise.resolve({
          success: true,
          data: { events: historyEvents(1), stats: {} },
        });
      });
      const stats = jest
        .spyOn(
          harness.service as unknown as {
            applyResumeStats: (
              tabId: string,
              sessionId: string,
              snapshot: unknown,
              options: { preserveCompactionContextSeed: boolean },
            ) => void;
          },
          'applyResumeStats',
        )
        .mockImplementation(() => undefined);
      const compaction = harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB,
        compactionDelayed: true,
      });
      const waiting = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
      });
      finishLoad?.({ success: true, data: {} });
      await compaction;
      await waiting;
      expect(stats.mock.calls.at(-1)?.[3].preserveCompactionContextSeed).toBe(
        true,
      );
      await harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
      });
      expect(stats.mock.calls.at(-1)?.[3].preserveCompactionContextSeed).toBe(
        false,
      );
    });

    it('carries the compaction gauge seed through a resync overflow into the next resync', async () => {
      requestStreamResyncMock.mockClear();
      const harness = makeChunkedService();
      const replayer = TestBed.inject(SessionHistoryReplayer);
      let resumes = 0;
      rpcCall.mockImplementation((method: string) => {
        if (method !== 'chat:resume')
          return Promise.resolve({ success: true, data: {} });
        resumes++;
        return Promise.resolve({
          success: true,
          data: {
            events: historyEvents(resumes === 2 ? 251 : 1),
            stats: {},
          },
        });
      });
      const stats = jest
        .spyOn(
          harness.service as unknown as {
            applyResumeStats: (
              tabId: string,
              sessionId: string,
              snapshot: unknown,
              options: { preserveCompactionContextSeed: boolean },
            ) => void;
          },
          'applyResumeStats',
        )
        .mockImplementation(() => undefined);
      await harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB,
        compactionDelayed: true,
      });
      let overflowed = false;
      onYield = () => {
        if (overflowed) return;
        overflowed = true;
        for (let i = 0; i < 2001; i++) {
          replayer.deferLiveEvent(
            {
              id: `live-${i}`,
              eventType: 'agent_progress',
              sessionId: SESSION,
            } as FlatStreamEventUnion,
            TAB,
            SESSION,
            () => undefined,
          );
        }
      };
      await harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
      });
      expect(requestStreamResyncMock).toHaveBeenCalledTimes(2);
      onYield = null;
      await harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
      });
      expect(
        stats.mock.calls
          .slice(-2)
          .map((call) => call[3].preserveCompactionContextSeed),
      ).toEqual([true, true]);
    });

    it('retires a persisted filter as soon as its tab is closed', async () => {
      const harness = makeChunkedService();
      const replayer = TestBed.inject(SessionHistoryReplayer);
      const retire = jest.spyOn(replayer, 'retirePersistedFilter');
      TestBed.flushEffects();
      harness.setTabs([]);
      TestBed.flushEffects();
      expect(retire).toHaveBeenCalledWith(TAB);
    });

    it('lets a newer resync finish first without an older session:load wiping it', async () => {
      const harness = makeChunkedService();
      const seeds: string[] = [];
      let finishFirstLoad: ((value: unknown) => void) | undefined;
      let loads = 0;
      rpcCall.mockImplementation((method: string) => {
        if (method === 'session:load') {
          loads++;
          return loads === 1
            ? new Promise<unknown>((resolve) => {
                finishFirstLoad = resolve;
              })
            : Promise.resolve({ success: true, data: {} });
        }
        return Promise.resolve({
          success: true,
          data: { events: historyEvents(1, 'new-') },
        });
      });
      const first = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
        liveSeed: { events: [], apply: () => seeds.push('old') },
      });
      const second = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
        liveSeed: { events: [], apply: () => seeds.push('new') },
      });
      await expect(second).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });
      finishFirstLoad?.({ success: true, data: {} });
      await expect(first).resolves.toEqual({
        staleSnapshot: false,
        replayed: false,
      });
      expect(seeds).toEqual(['new']);
      expect(harness.processStreamEvent).toHaveBeenCalledTimes(1);
      expect(harness.processStreamEvent.mock.calls[0][0].id).toBe('new-0');
    });

    it('keeps only the newest waiting resync behind a compaction load', async () => {
      const harness = makeChunkedService();
      const seeds: string[] = [];
      let finishCompactionLoad: ((value: unknown) => void) | undefined;
      let loads = 0;
      rpcCall.mockImplementation((method: string) => {
        if (method === 'session:load') {
          loads++;
          return loads === 1
            ? new Promise<unknown>((resolve) => {
                finishCompactionLoad = resolve;
              })
            : Promise.resolve({ success: true, data: {} });
        }
        return Promise.resolve({
          success: true,
          data: { events: historyEvents(1) },
        });
      });
      const compaction = harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB,
      });
      const oldResync = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
        liveSeed: { events: [], apply: () => seeds.push('old') },
      });
      const newResync = harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
        liveSeed: { events: [], apply: () => seeds.push('new') },
      });
      expect(loads).toBe(1);
      finishCompactionLoad?.({ success: true, data: {} });
      await expect(compaction).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });
      await expect(oldResync).resolves.toEqual({
        staleSnapshot: false,
        replayed: false,
      });
      await expect(newResync).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });
      expect(loads).toBe(2);
      expect(seeds).toEqual(['new']);
    });

    it('requests one fresh resync after a compaction fence overflows', async () => {
      requestStreamResyncMock.mockClear();
      reconcileTabMock.mockClear();
      const harness = makeChunkedService();
      const replayer = TestBed.inject(SessionHistoryReplayer);
      let finishResume: ((value: unknown) => void) | undefined;
      rpcCall.mockImplementation((method: string) =>
        method === 'chat:resume'
          ? new Promise<unknown>((resolve) => {
              finishResume = resolve;
            })
          : Promise.resolve({ success: true, data: {} }),
      );
      const pending = harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB,
      });
      await until(() => finishResume !== undefined);
      for (let index = 0; index < 2001; index++) {
        replayer.deferLiveEvent(
          { id: `live-${index}`, sessionId: SESSION } as FlatStreamEventUnion,
          TAB,
          SESSION,
          () => undefined,
        );
      }
      finishResume?.({ success: true, data: { events: historyEvents(1) } });
      await pending;
      expect(requestStreamResyncMock).toHaveBeenCalledTimes(1);
      expect(requestStreamResyncMock).toHaveBeenCalledWith(TAB);
      expect(reconcileTabMock).toHaveBeenCalledWith(TAB, SESSION);
    });

    it('discards malformed ownership and synthetic indexes before resync replay', async () => {
      const harness = makeChunkedService();
      const replayer = TestBed.inject(SessionHistoryReplayer);
      const setInputs = jest.spyOn(replayer, 'setPersistedFilterInputs');
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const history = historyEvents(1);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                events: history,
                historyBlockOwners: { '1': 'message' },
                historySyntheticToolResults: [0],
              },
            }
          : { success: true, data: {} },
      );
      try {
        await harness.service.switchSession(SESSION, {
          reason: 'resync',
          targetTabId: TAB,
          liveSeed: { events: [], apply: () => undefined },
        });
        expect(setInputs).toHaveBeenCalledWith(expect.anything(), {
          ownerByEvent: null,
          syntheticResults: null,
          prefixMark: expect.any(Number),
        });
        expect(warn).toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });

    it('maps verified history ownership to the exact replay event objects', async () => {
      const harness = makeChunkedService();
      const replayer = TestBed.inject(SessionHistoryReplayer);
      const setInputs = jest.spyOn(replayer, 'setPersistedFilterInputs');
      const history = historyEvents(1);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'chat:resume'
          ? {
              success: true,
              data: {
                events: history,
                historyBlockOwners: { '0': 'message-id' },
                historySyntheticToolResults: [],
              },
            }
          : { success: true, data: {} },
      );
      await harness.service.switchSession(SESSION, {
        reason: 'resync',
        targetTabId: TAB,
        liveSeed: { events: [], apply: () => undefined },
      });
      const inputs = setInputs.mock.calls[0][1];
      expect(inputs.ownerByEvent?.get(history[0])).toBe('message-id');
      expect(inputs.syntheticResults).toEqual(new Set());
      expect(inputs.prefixMark).toEqual(expect.any(Number));
    });

    it('keeps the tab resuming until the last chunk has replayed', async () => {
      const harness = makeChunkedService();
      resumeWith(historyEvents(1000));
      const atYield: Array<{ finalized: number; lastStatus: unknown }> = [];
      onYield = () => {
        atYield.push({
          finalized: harness.finalizeSessionHistory.mock.calls.length,
          lastStatus:
            harness.setStatus.mock.calls[
              harness.setStatus.mock.calls.length - 1
            ]?.[0],
        });
      };

      await harness.service.switchSession(SESSION);

      expect(atYield).toEqual(
        Array(4).fill({ finalized: 0, lastStatus: 'resuming' }),
      );
      expect(harness.finalizeSessionHistory).toHaveBeenCalledTimes(1);
      expect(harness.setStatus).toHaveBeenLastCalledWith('loaded');
    });

    it('runs the failure branch when a chunk throws, leaving no half-rendered tab that looks complete', async () => {
      const harness = makeChunkedService();
      resumeWith(historyEvents(1000));
      harness.processStreamEvent.mockImplementation((event: { id: string }) => {
        if (event.id === 'e600') throw new Error('chunk exploded');
      });

      await expect(harness.service.switchSession(SESSION)).rejects.toThrow(
        'chunk exploded',
      );

      expect(yields).toBe(2);
      expect(harness.clearPendingUpdates).toHaveBeenCalledWith(TAB);
      expect(harness.applyResumeFailure).toHaveBeenCalledWith(TAB);
      expect(harness.finalizeSessionHistory).not.toHaveBeenCalled();
      expect(harness.setStatus).toHaveBeenLastCalledWith('loaded');
      expect(harness.service.resumableSubagents()).toEqual([]);
    });

    it('keeps a completed replay successful when the handoff failure is reported on the next tab', async () => {
      const tabB = 'tab-handoff-waiter' as TabId;
      const sessionB = 'session-handoff-waiter' as SessionId;
      const harness = makeChunkedService();
      harness.setTabs([
        { id: TAB, claudeSessionId: SESSION },
        { id: tabB, claudeSessionId: sessionB },
      ]);
      resumeWith(historyEvents(251, 'a-'), historyEvents(1, 'b-'));
      holdYields = true;

      const replayA = harness.service.switchSession(SESSION, {
        targetTabId: TAB,
      });
      await until(() => yields === 1);
      const replayB = harness.service.switchSession(sessionB, {
        targetTabId: tabB,
      });
      const replayBFailure = expect(replayB).rejects.toThrow(
        `Replay admission handoff failed for tab ${tabB}`,
      );

      failPostAt = 3;
      holdYields = false;
      heldDeliveries.forEach((deliver) => deliver());

      await expect(replayA).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });
      await replayBFailure;
      expect(harness.finalizeSessionHistory).toHaveBeenCalledTimes(1);
      expect(harness.finalizeSessionHistory).toHaveBeenCalledWith(
        TAB,
        undefined,
      );
      expect(harness.applyResumeFailure).not.toHaveBeenCalledWith(TAB);
      expect(harness.applyResumeFailure).toHaveBeenCalledWith(tabB);
      expect(harness.clearPendingUpdates).toHaveBeenCalledWith(tabB);
    });

    it('cancels a stale replay when a newer resume claims the same tab', async () => {
      const harness = makeChunkedService();
      resumeWith(historyEvents(1000, 'old-'), historyEvents(10, 'new-'));
      holdYields = true;

      const older = harness.service.switchSession(SESSION);
      await until(() => yields === 1);

      // A targeted load has a different in-flight key, so it is not
      // deduplicated against the older one — but it claims the same tab.
      holdYields = false;
      const newer = harness.service.switchSession(SESSION, {
        targetTabId: TAB,
      });

      heldDeliveries.forEach((deliver) => deliver());
      await expect(older).resolves.toEqual({
        staleSnapshot: false,
        replayed: false,
      });
      await expect(newer).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });

      const replayedIds = harness.processStreamEvent.mock.calls.map(
        ([event]) => (event as { id: string }).id,
      );
      expect(replayedIds.filter((id) => id.startsWith('old-'))).toHaveLength(
        250,
      );
      expect(replayedIds.filter((id) => id.startsWith('new-'))).toHaveLength(
        10,
      );
      expect(harness.finalizeSessionHistory).toHaveBeenCalledTimes(1);
      expect(harness.applyResumeFailure).not.toHaveBeenCalled();
      expect(yields).toBe(1);
    });

    it('B3 — compaction reload supersedes an in-flight replay without stale writes and wins the fence', async () => {
      const harness = makeChunkedService();
      resumeWith(historyEvents(600, 'old-'), historyEvents(10, 'compact-'));
      holdYields = true;
      const order: string[] = [];
      harness.clearPendingUpdates.mockImplementation(() => order.push('clear'));
      harness.processStreamEvent.mockImplementation((event: { id: string }) =>
        order.push(`event:${event.id}`),
      );
      harness.finalizeSessionHistory.mockImplementation(() =>
        order.push('finalize'),
      );
      const replayer = TestBed.inject(SessionHistoryReplayer);

      const older = harness.service.switchSession(SESSION);
      await until(() => yields === 1);
      expect(
        replayer.deferLiveEvent(
          { id: 'live-1', sessionId: SESSION } as FlatStreamEventUnion,
          TAB,
          SESSION,
          () => order.push('live-1'),
        ),
      ).toBe(true);
      expect(
        replayer.deferLiveEvent(
          { id: 'live-2', sessionId: SESSION } as FlatStreamEventUnion,
          TAB,
          SESSION,
          () => order.push('live-2'),
        ),
      ).toBe(true);

      holdYields = false;
      const compaction = harness.service.switchSession(SESSION, {
        reason: 'compaction',
        targetTabId: TAB,
      });
      heldDeliveries.splice(0).forEach((deliver) => deliver());

      await expect(older).resolves.toEqual({
        staleSnapshot: false,
        replayed: false,
      });
      await expect(compaction).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });

      const oldEvents = order.filter((entry) => entry.startsWith('event:old-'));
      const compactEvents = order.filter((entry) =>
        entry.startsWith('event:compact-'),
      );
      expect(oldEvents).toHaveLength(250);
      expect(compactEvents).toHaveLength(10);
      expect(new Set(compactEvents).size).toBe(10);
      expect(order.indexOf('clear')).toBeLessThan(order.indexOf('finalize'));
      expect(order.slice(order.indexOf('finalize'))).toEqual([
        'finalize',
        'live-1',
        'live-2',
      ]);
      expect(harness.finalizeSessionHistory).toHaveBeenCalledTimes(1);
      expect(harness.applyResumeFailure).not.toHaveBeenCalled();
      expect(harness.setStatus).toHaveBeenLastCalledWith('loaded');
    });

    it('B4 — throw mid-replay exposes no loaded partial transcript before failure settles and releases once', async () => {
      const harness = makeChunkedService();
      resumeWith(historyEvents(600), historyEvents(1, 'after-'));
      const replayer = TestBed.inject(SessionHistoryReplayer);
      const transitions: Array<{
        point: string;
        status: string;
        replaying: boolean;
        messages: number;
      }> = [];
      let status = 'resuming';
      let messages = 0;
      const snapshot = (point: string): void => {
        transitions.push({
          point,
          status,
          replaying: replayer.isReplaying(TAB),
          messages,
        });
      };
      harness.processStreamEvent.mockImplementation((event: { id: string }) => {
        if (event.id === 'e300') {
          snapshot('throw');
          throw new Error('mid-replay failure');
        }
      });
      harness.finalizeSessionHistory.mockImplementation(() => {
        messages = 1;
        snapshot('finalize');
      });
      harness.applyResumeFailure.mockImplementation(() => {
        snapshot('before-failure');
        status = 'loaded';
        messages = 0;
        snapshot('failure');
      });
      harness.setStatus.mockImplementation((next: string) => {
        status = next;
        snapshot(`status:${next}`);
      });
      let liveDeliveries = 0;
      onYield = () => {
        if (yields === 1) {
          replayer.deferLiveEvent(
            { id: 'live', sessionId: SESSION } as FlatStreamEventUnion,
            TAB,
            SESSION,
            () => liveDeliveries++,
          );
        }
      };

      await expect(harness.service.switchSession(SESSION)).rejects.toThrow(
        'mid-replay failure',
      );

      expect(transitions).toContainEqual({
        point: 'throw',
        status: 'resuming',
        replaying: true,
        messages: 0,
      });
      expect(transitions).toContainEqual({
        point: 'before-failure',
        status: 'resuming',
        replaying: false,
        messages: 0,
      });
      expect(transitions).not.toContainEqual(
        expect.objectContaining({
          point: expect.not.stringContaining('failure'),
          status: 'loaded',
          replaying: false,
          messages: 1,
        }),
      );
      expect(
        transitions.findIndex((entry) => entry.point === 'failure'),
      ).toBeLessThan(
        transitions.findIndex((entry) => entry.point === 'status:loaded'),
      );
      expect(harness.finalizeSessionHistory).not.toHaveBeenCalled();
      expect(harness.clearPendingUpdates).toHaveBeenCalledWith(TAB);
      expect(liveDeliveries).toBe(1);
      expect(replayer.isReplaying(TAB)).toBe(false);

      await expect(harness.service.switchSession(SESSION)).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });
      expect(harness.processStreamEvent).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: 'after-0' }),
        TAB,
        SESSION,
        { isReplay: true, fanOut: false },
      );
    });

    it('applies a live event that arrives between two chunks after the history and before loaded', async () => {
      const harness = makeChunkedService();
      resumeWith(historyEvents(600));
      holdYields = true;
      const order: string[] = [];
      harness.processStreamEvent.mockImplementation((event: { id: string }) => {
        if (event.id === 'e0' || event.id === 'e599') order.push(event.id);
      });
      harness.finalizeSessionHistory.mockImplementation(() =>
        order.push('finalize'),
      );
      harness.setStatus.mockImplementation((status: string) =>
        order.push(`status:${status}`),
      );
      const replayer = TestBed.inject(SessionHistoryReplayer);

      const pending = harness.service.switchSession(SESSION);
      await until(() => yields === 1);
      expect(
        replayer.deferLiveEvent(
          { id: 'live', sessionId: SESSION } as FlatStreamEventUnion,
          TAB,
          SESSION,
          () => order.push('live'),
        ),
      ).toBe(true);

      holdYields = false;
      heldDeliveries.splice(0).forEach((deliver) => deliver());
      await pending;

      expect(order.indexOf('status:resuming')).toBeLessThan(
        order.indexOf('e0'),
      );
      expect(order.slice(order.indexOf('e0'))).toEqual([
        'e0',
        'e599',
        'finalize',
        'live',
        'status:loaded',
      ]);
    });

    describe('while the chat:resume RPC is pending', () => {
      function pendingResume(): {
        reply: (value: unknown) => void;
        sent: () => boolean;
      } {
        let reply: (value: unknown) => void = () => undefined;
        let sent = false;
        rpcCall.mockImplementation((method: string) => {
          if (method !== 'chat:resume') {
            return Promise.resolve({ success: true, data: {} });
          }
          sent = true;
          return new Promise((resolve) => {
            reply = resolve;
          });
        });
        return { reply: (value) => reply(value), sent: () => sent };
      }

      const liveChunk = {
        id: 'live',
        sessionId: SESSION,
      } as FlatStreamEventUnion;

      it('applies a live chunk that arrives during the round trip after the replayed history', async () => {
        const harness = makeChunkedService();
        const rpc = pendingResume();
        const order: string[] = [];
        harness.processStreamEvent.mockImplementation(
          (event: { id: string }) => {
            if (event.id === 'e0' || event.id === 'e599') order.push(event.id);
          },
        );
        harness.finalizeSessionHistory.mockImplementation(() =>
          order.push('finalize'),
        );
        harness.setStatus.mockImplementation((status: string) =>
          order.push(`status:${status}`),
        );
        const replayer = TestBed.inject(SessionHistoryReplayer);

        const pending = harness.service.switchSession(SESSION, {
          activate: true,
        });
        await until(() => rpc.sent());
        expect(
          replayer.deferLiveEvent(liveChunk, TAB, SESSION, () =>
            order.push('live'),
          ),
        ).toBe(true);

        rpc.reply({
          success: true,
          data: { events: historyEvents(600), stats: null },
        });
        await pending;

        expect(order.slice(order.indexOf('e0'))).toEqual([
          'e0',
          'e599',
          'finalize',
          'live',
          'status:loaded',
        ]);
        expect(order.filter((entry) => entry === 'live')).toHaveLength(1);
      });

      it.each([
        ['fails', { success: false, error: 'backend exploded' }],
        ['times out', { success: false, error: 'RPC timeout' }],
        ['returns no events', { success: true, data: { events: [] } }],
      ])(
        'delivers the round-trip live chunk once, after the failure branch, when chat:resume %s',
        async (_label, reply) => {
          const harness = makeChunkedService();
          const rpc = pendingResume();
          const order: string[] = [];
          harness.applyResumeFailure.mockImplementation(() =>
            order.push('failure'),
          );
          const replayer = TestBed.inject(SessionHistoryReplayer);

          const pending = harness.service.switchSession(SESSION);
          await until(() => rpc.sent());
          replayer.deferLiveEvent(liveChunk, TAB, SESSION, () =>
            order.push('live'),
          );

          rpc.reply(reply);
          await expect(pending).rejects.toThrow(/chat:resume failed/);

          expect(order).toEqual(['failure', 'live']);
          expect(harness.processStreamEvent).not.toHaveBeenCalled();
          expect(
            replayer.deferLiveEvent(liveChunk, TAB, SESSION, jest.fn()),
          ).toBe(false);
        },
      );

      it('delivers the round-trip live chunk once when a newer resume superseded this one before its replay', async () => {
        const harness = makeChunkedService();
        const replies: Array<(value: unknown) => void> = [];
        rpcCall.mockImplementation((method: string) => {
          if (method !== 'chat:resume') {
            return Promise.resolve({ success: true, data: {} });
          }
          return new Promise((resolve) => replies.push(resolve));
        });
        const delivered: string[] = [];
        const replayer = TestBed.inject(SessionHistoryReplayer);

        const older = harness.service.switchSession(SESSION);
        await until(() => replies.length === 1);
        replayer.deferLiveEvent(liveChunk, TAB, SESSION, () =>
          delivered.push('live'),
        );
        const newer = harness.service.switchSession(SESSION, {
          targetTabId: TAB,
        });
        await until(() => replies.length === 2);

        replies[0]({ success: true, data: { events: historyEvents(10) } });
        await expect(older).resolves.toEqual({
          staleSnapshot: false,
          replayed: false,
        });
        // The newer resume of the same session still holds the fence.
        expect(delivered).toEqual([]);

        replies[1]({ success: true, data: { events: historyEvents(10) } });
        await expect(newer).resolves.toEqual({
          staleSnapshot: false,
          replayed: true,
        });
        expect(delivered).toEqual(['live']);
        expect(harness.finalizeSessionHistory).toHaveBeenCalledTimes(1);
      });

      it('releases the fence when switchSession throws between the claim and the RPC', async () => {
        const harness = makeChunkedService();
        const rpc = pendingResume();
        const replayer = TestBed.inject(SessionHistoryReplayer);
        const tabManager = TestBed.inject(TabManagerService) as unknown as {
          applyResumingSession: jest.Mock;
        };
        const delivered: string[] = [];
        tabManager.applyResumingSession.mockImplementation(() => {
          expect(
            replayer.deferLiveEvent(liveChunk, TAB, SESSION, () =>
              delivered.push('live'),
            ),
          ).toBe(true);
          throw new Error('resuming state rejected');
        });

        await expect(harness.service.switchSession(SESSION)).rejects.toThrow(
          'resuming state rejected',
        );

        expect(rpc.sent()).toBe(false);
        expect(delivered).toEqual(['live']);
        expect(
          replayer.deferLiveEvent(liveChunk, TAB, SESSION, jest.fn()),
        ).toBe(false);
      });
    });

    it('runs the failure branch when a yield post fails, then delivers the fenced live event once', async () => {
      const harness = makeChunkedService();
      resumeWith(historyEvents(1000));
      failPostAt = 2;
      const order: string[] = [];
      harness.applyResumeFailure.mockImplementation(() =>
        order.push('failure'),
      );
      const replayer = TestBed.inject(SessionHistoryReplayer);
      onYield = () => {
        if (yields === 1) {
          replayer.deferLiveEvent(
            { id: 'live', sessionId: SESSION } as FlatStreamEventUnion,
            TAB,
            SESSION,
            () => order.push('live'),
          );
        }
      };

      await expect(harness.service.switchSession(SESSION)).rejects.toBe(
        postFailure,
      );

      expect(harness.clearPendingUpdates).toHaveBeenCalledWith(TAB);
      expect(harness.finalizeSessionHistory).not.toHaveBeenCalled();
      expect(harness.setStatus).toHaveBeenLastCalledWith('loaded');
      expect(order).toEqual(['failure', 'live']);
      // The fence is gone: a later live event is delivered by the caller.
      expect(
        replayer.deferLiveEvent(
          { id: 'later', sessionId: SESSION } as FlatStreamEventUnion,
          TAB,
          SESSION,
          jest.fn(),
        ),
      ).toBe(false);
    });

    it('completes a chunked resume on a host without MessageChannel', async () => {
      Reflect.deleteProperty(globalThis, 'MessageChannel');
      const harness = makeChunkedService();
      resumeWith(historyEvents(600));

      await expect(harness.service.switchSession(SESSION)).resolves.toEqual({
        staleSnapshot: false,
        replayed: true,
      });

      expect(harness.processStreamEvent).toHaveBeenCalledTimes(600);
      expect(harness.finalizeSessionHistory).toHaveBeenCalledTimes(1);
      expect(harness.applyResumeFailure).not.toHaveBeenCalled();
      expect(harness.setStatus).toHaveBeenLastCalledWith('loaded');
      expect(yields).toBe(0);
    });
  });

  describe('loadSessions debouncing', () => {});

  describe('loadSessions single-flight (TASK_2026_383 Batch 10.3)', () => {
    it('re-reads once for callers whose debounce fires while a read is in flight', async () => {
      // A child session started by ptah_session_start is persisted while an
      // earlier session:list is in flight. A caller that only joined that
      // read got the old list, so the child stayed out of the sidebar.
      jest.useFakeTimers();
      let release: (() => void) | null = null;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const child = {
        id: 'child-session',
        name: 'child',
        createdAt: 1,
        lastActivityAt: 2,
        messageCount: 0,
      };
      let listCount = 0;

      rpcCall.mockClear();
      rpcCall.mockImplementation(async (method: string) => {
        if (method === 'session:list') {
          listCount++;
          if (listCount === 1) {
            await gate;
            return {
              success: true,
              data: { sessions: [], total: 0, hasMore: false },
            };
          }
          return {
            success: true,
            data: { sessions: [child], total: 1, hasMore: false },
          };
        }
        return {
          success: true,
          data: { sessions: [], total: 0, hasMore: false },
        };
      });

      const first = service.loadSessions();
      // Debounce elapses -> the RPC starts and is now in flight.
      jest.advanceTimersByTime(300);

      // Two independent callers arrive mid-flight; they share ONE fresh read.
      const second = service.loadSessions();
      jest.advanceTimersByTime(300);
      const third = service.loadSessions();
      jest.advanceTimersByTime(300);

      // The fresh read waits for the read in flight; reads never overlap.
      expect(listCount).toBe(1);

      jest.useRealTimers();
      release?.();
      await Promise.all([first, second, third]);

      const loadCalls = rpcCall.mock.calls.filter(
        (c) => c[0] === 'session:list',
      );
      expect(loadCalls.length).toBe(2);
      expect(service.sessions().map((s) => s.id)).toEqual(['child-session']);
    }, 10000);

    it('drops a workspace-switch reply that arrives after a newer read', async () => {
      // The switch read runs beside the single-flighted reads. Its reply,
      // taken before a child session existed, must not replace newer rows.
      let release: (() => void) | null = null;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let listCount = 0;

      rpcCall.mockClear();
      rpcCall.mockImplementation(async (method: string) => {
        if (method === 'session:list') {
          listCount++;
          if (listCount === 1) {
            await gate;
            return {
              success: true,
              data: { sessions: [], total: 0, hasMore: false },
            };
          }
          return {
            success: true,
            data: {
              sessions: [makeSummary({ id: 'child-session' })],
              total: 1,
              hasMore: false,
            },
          };
        }
        return {
          success: true,
          data: { sessions: [], total: 0, hasMore: false },
        };
      });

      // Cache miss -> the switch read starts and stays pending.
      service.switchWorkspace('D:/switch-race');
      await Promise.resolve();
      expect(listCount).toBe(1);

      await service.loadSessions();
      expect(service.sessions().map((s) => s.id)).toEqual(['child-session']);

      release?.();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(listCount).toBe(2);
      expect(service.sessions().map((s) => s.id)).toEqual(['child-session']);
    }, 10000);

    it('drops an old reply after a switch away and back, and keeps the newest one', async () => {
      const releases: (() => void)[] = [];
      let listCount = 0;

      rpcCall.mockClear();
      rpcCall.mockImplementation(async (method: string) => {
        if (method !== 'session:list') {
          return {
            success: true,
            data: { sessions: [], total: 0, hasMore: false },
          };
        }
        const call = ++listCount;
        // Reads 1 and 3 (both for workspace A) stay pending until released.
        if (call === 1 || call === 3) {
          await new Promise<void>((resolve) => releases.push(resolve));
        }
        const id = call === 1 ? 'old-a' : call === 3 ? 'new-a' : 'b';
        return {
          success: true,
          data: { sessions: [makeSummary({ id })], total: 1, hasMore: false },
        };
      });

      const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

      service.switchWorkspace('D:/order-A'); // read 1, pending
      await Promise.resolve();
      service.switchWorkspace('D:/order-B'); // read 2, shown
      await settle();
      expect(service.sessions().map((s) => s.id)).toEqual(['b']);

      // Leaving A cached its (empty) rows; drop them so the return reads again.
      service.removeWorkspaceCache('D:/order-A');
      service.switchWorkspace('D:/order-A'); // read 3, pending
      await Promise.resolve();
      expect(listCount).toBe(3);

      // The newest A read answers first, then the old A read.
      releases[1]();
      await settle();
      expect(service.sessions().map((s) => s.id)).toEqual(['new-a']);
      releases[0]();
      await settle();
      expect(service.sessions().map((s) => s.id)).toEqual(['new-a']);
    }, 10000);

    it('issues a fresh read for a caller that arrives after the previous one settled', async () => {
      rpcCall.mockClear();

      await service.loadSessions();
      await service.loadSessions();

      const loadCalls = rpcCall.mock.calls.filter(
        (c) => c[0] === 'session:list',
      );
      expect(loadCalls.length).toBe(2);
    }, 10000);
  });

  describe('organization list query (TASK_2026_580)', () => {
    const FILTERED = {
      status: ['waiting' as const],
      priority: ['urgent' as const, 'high' as const],
      text: 'auth',
      sort: 'priority' as const,
      groupBy: 'status' as const,
    };

    function listCalls(): Record<string, unknown>[] {
      return rpcCall.mock.calls
        .filter((c) => c[0] === 'session:list')
        .map((c) => c[1] as Record<string, unknown>);
    }

    function listResult(
      ids: string[],
      extra: Record<string, unknown> = {},
    ): unknown {
      return {
        success: true,
        data: {
          sessions: ids.map((id) => makeSummary({ id })),
          total: ids.length,
          hasMore: false,
          ...extra,
        },
      };
    }

    /** Let a fire-and-forget read settle. */
    async function drain(): Promise<void> {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }

    /** One read that reports organization as available. */
    async function becomeAvailable(): Promise<void> {
      rpcCall.mockResolvedValueOnce(
        listResult(['seed'], { organizationAvailable: true }),
      );
      await service.loadSessions();
      expect(service.organizationAvailable()).toBe(true);
    }

    it('rejects a deferred session:list reply after worktree removal', async () => {
      const old = deferred<unknown>();
      rpcCall.mockReturnValueOnce(old.promise);
      service.switchWorkspace('D:/deferred');
      service.invalidateTaskLinkRows(new Set());
      old.resolve(listResult(['removed-worktree-row']));
      await drain();
      expect(service.sessions()).toEqual([]);
    });

    it('reloads an inactive workspace page across a worktree removal', async () => {
      rpcCall.mockResolvedValueOnce(listResult(['removed-worktree-row']));
      service.switchWorkspace('D:/cached');
      await drain();
      expect(service.sessions()[0]?.id).toBe('removed-worktree-row');
      service.switchWorkspace('D:/other');
      await drain();
      service.invalidateTaskLinkRows(new Set());
      rpcCall.mockResolvedValueOnce(listResult(['open-root-row']));
      service.switchWorkspace('D:/cached');
      expect(service.sessions()).toEqual([]);
      await drain();
      expect(service.sessions()[0]?.id).toBe('open-root-row');
    });

    it('sends only sort lastActive while organization is unavailable (VS Code shape)', async () => {
      rpcCall.mockClear();
      await service.loadSessions();

      expect(listCalls()).toEqual([
        { workspacePath: 'D:/repo', limit: 30, offset: 0, sort: 'lastActive' },
      ]);
      expect(service.organizationAvailable()).toBe(false);
    }, 10000);

    it('keeps the filters off the wire when the host does not serve organization', async () => {
      service.setListQuery(FILTERED);
      await drain();

      const call = listCalls().at(-1);
      expect(call).toEqual({
        workspacePath: 'D:/repo',
        limit: 30,
        offset: 0,
        sort: 'lastActive',
      });
    });

    it('reads availability as true only for an explicit true (R-TL2)', async () => {
      await becomeAvailable();

      rpcCall.mockResolvedValueOnce(listResult(['a']));
      await service.loadSessions();
      expect(service.organizationAvailable()).toBe(false);
    }, 10000);

    it('sends the full query once organization is available', async () => {
      await becomeAvailable();
      rpcCall.mockClear();

      service.setListQuery(FILTERED);
      await drain();

      expect(listCalls()).toEqual([
        { workspacePath: 'D:/repo', limit: 30, offset: 0, ...FILTERED },
      ]);
      expect(service.listQuery()).toEqual(FILTERED);
    }, 10000);

    it('defaults sort to lastActive when the query leaves it out', async () => {
      await becomeAvailable();
      rpcCall.mockClear();

      service.setListQuery({ pinned: true });
      await drain();

      expect(listCalls().at(-1)).toMatchObject({
        pinned: true,
        sort: 'lastActive',
      });
    }, 10000);

    it('resets the offset to the first page when the query changes', async () => {
      await becomeAvailable();
      // Grow the offset to 60 through two loaded pages.
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: {
          sessions: Array.from({ length: 30 }, (_, i) =>
            makeSummary({ id: `p1-${i}` }),
          ),
          total: 90,
          hasMore: true,
          organizationAvailable: true,
        },
      });
      await service.loadSessions();
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: {
          sessions: Array.from({ length: 30 }, (_, i) =>
            makeSummary({ id: `p2-${i}` }),
          ),
          total: 90,
          hasMore: true,
          organizationAvailable: true,
        },
      });
      await service.loadMoreSessions();
      expect(listCalls().at(-1)).toMatchObject({ offset: 30 });

      rpcCall.mockClear();
      rpcCall.mockResolvedValueOnce(
        listResult(['match'], { organizationAvailable: true }),
      );
      service.setListQuery({ text: 'match' });
      await drain();

      // Before the change a reload asked for every loaded row (limit 60).
      expect(listCalls()).toEqual([
        {
          workspacePath: 'D:/repo',
          limit: 30,
          offset: 0,
          text: 'match',
          sort: 'lastActive',
        },
      ]);
      expect(service.sessions().map((s) => s.id)).toEqual(['match']);
      expect(service.hasMoreSessions()).toBe(false);
    }, 10000);

    it('ignores a query equal to the current one', async () => {
      await becomeAvailable();
      service.setListQuery({ ...FILTERED });
      await drain();
      rpcCall.mockClear();

      service.setListQuery({
        ...FILTERED,
        priority: ['high', 'urgent'],
      });
      await drain();

      expect(listCalls()).toEqual([]);
    }, 10000);

    it('discards a read that started under the previous query', async () => {
      await becomeAvailable();
      let releaseOld: ((value: unknown) => void) | null = null;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseOld = resolve;
          }),
      );
      jest.useFakeTimers();
      const oldRead = service.loadSessions();
      jest.advanceTimersByTime(300);
      jest.useRealTimers();

      rpcCall.mockResolvedValueOnce(
        listResult(['new'], { organizationAvailable: true }),
      );
      service.setListQuery({ text: 'new' });
      await drain();
      expect(service.sessions().map((s) => s.id)).toEqual(['new']);

      // The old read lands last; its rows answer a query nobody shows.
      releaseOld?.(listResult(['old'], { organizationAvailable: true }));
      await oldRead;
      expect(service.sessions().map((s) => s.id)).toEqual(['new']);
    }, 10000);

    it('does not append a page of the previous query to the new rows', async () => {
      await becomeAvailable();
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: {
          sessions: [makeSummary({ id: 'first' })],
          total: 2,
          hasMore: true,
          organizationAvailable: true,
        },
      });
      await service.loadSessions();

      let releasePage: ((value: unknown) => void) | null = null;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releasePage = resolve;
          }),
      );
      const page = service.loadMoreSessions();

      rpcCall.mockResolvedValueOnce(
        listResult(['filtered'], { organizationAvailable: true }),
      );
      service.setListQuery({ pinned: true });
      await drain();

      releasePage?.(
        listResult(['stale-page'], { organizationAvailable: true }),
      );
      await page;
      expect(service.sessions().map((s) => s.id)).toEqual(['filtered']);
    }, 10000);

    describe('a success reply without rows (E2E harness shape)', () => {
      it('leaves an empty list after the immediate load', async () => {
        rpcCall.mockResolvedValueOnce({ success: true, data: {} });
        await expect(service.loadSessions()).resolves.toBeUndefined();

        expect(service.sessions()).toEqual([]);
        expect(service.totalSessions()).toBe(0);
        expect(service.hasMoreSessions()).toBe(false);
        expect(service.organizationAvailable()).toBe(false);
      }, 10000);

      it('appends nothing on a load-more page', async () => {
        rpcCall.mockResolvedValueOnce({
          success: true,
          data: {
            sessions: [makeSummary({ id: 'first' })],
            total: 2,
            hasMore: true,
          },
        });
        await service.loadSessions();

        rpcCall.mockResolvedValueOnce({ success: true, data: {} });
        await expect(service.loadMoreSessions()).resolves.toBeUndefined();

        expect(service.sessions().map((s) => s.id)).toEqual(['first']);
        expect(service.totalSessions()).toBe(1);
        expect(service.hasMoreSessions()).toBe(false);
      }, 10000);

      it('leaves an empty list after the workspace-switch read', async () => {
        rpcCall.mockResolvedValue({ success: true, data: {} });
        service.switchWorkspace('D:/repo-empty');
        await drain();

        expect(service.sessions()).toEqual([]);
        expect(service.totalSessions()).toBe(0);
        expect(service.hasMoreSessions()).toBe(false);
      });
    });

    it('sends the query on the workspace-switch read and skips a cache filled under another query', async () => {
      rpcCall.mockResolvedValue(
        listResult(['row'], { organizationAvailable: true }),
      );
      await becomeAvailable();
      service.setListQuery({ text: 'x' });
      await drain();

      rpcCall.mockClear();
      service.switchWorkspace('D:/repo-B');
      await drain();
      expect(listCalls().at(-1)).toMatchObject({
        workspacePath: 'D:/repo-B',
        text: 'x',
        sort: 'lastActive',
      });

      // Back to D:/repo: its cache was filled under the same query -> no read.
      service.switchWorkspace('D:/repo');
      await drain();
      // Change the query, then revisit D:/repo-B: its cache is stale -> read.
      service.setListQuery({ text: 'y' });
      await drain();
      rpcCall.mockClear();
      service.switchWorkspace('D:/repo-B');
      await drain();
      expect(listCalls()).toHaveLength(1);
      expect(listCalls()[0]).toMatchObject({ text: 'y' });
    }, 10000);
  });
});

describe('SessionLoaderService targeted replay with the real streaming state pipeline', () => {
  const restoredText = 'Restored assistant content after compaction';
  let visibilityDescriptor: PropertyDescriptor | undefined;
  let requestAnimationFrameSpy: jest.SpyInstance;
  let cancelAnimationFrameSpy: jest.SpyInstance;

  function event(
    sessionId: SessionId,
    id: string,
    eventType: 'message_start' | 'text_delta' | 'message_complete',
    messageId: string,
    details: Record<string, unknown> = {},
  ): FlatStreamEventUnion {
    return {
      id,
      eventType,
      timestamp: Date.now(),
      sessionId,
      messageId,
      source: 'stream',
      ...details,
    } as FlatStreamEventUnion;
  }

  function configureRealPipeline(rpcCall: jest.Mock) {
    historyPagingMock.tailRequest.mockClear();
    historyPagingMock.recordTail.mockClear();
    const modelRefreshMock: jest.Mocked<ModelRefreshControl> = {
      refreshModels: jest.fn().mockResolvedValue(undefined),
    } as jest.Mocked<ModelRefreshControl>;
    const treeBuilder = {
      buildTree: jest.fn(
        (state: StreamingState): ExecutionNode[] =>
          [...state.events.values()]
            .filter(
              (candidate) =>
                candidate.eventType === 'message_start' &&
                candidate.role === 'assistant',
            )
            .map((start) => ({
              id: start.id,
              type: 'text',
              status: 'complete',
              content: [...state.textAccumulators.entries()]
                .filter(([key]) => key.startsWith(`${start.messageId}-`))
                .map(([, text]) => text)
                .join(''),
              children: [],
            })) as ExecutionNode[],
      ),
      clearForTab: jest.fn(),
    };
    const agentMonitorStore = {
      clearAgents: jest.fn(),
      loadCliSessions: jest.fn(),
      markAgentNodesResumed: jest.fn(),
      registerHistoryCandidates: jest.fn(),
      cliOutputDemand: signal([]),
    };

    TestBed.configureTestingModule({
      providers: [
        provideSurfaceActiveTesting(),
        SessionLoaderService,
        {
          provide: StreamViewportController,
          useValue: { requestStreamResync: requestStreamResyncMock },
        },
        {
          provide: SessionLivenessReconcilerService,
          useValue: { reconcileTab: reconcileTabMock },
        },
        { provide: HistoryPagingService, useValue: historyPagingMock },
        TabManagerService,
        TabWorkspacePartitionService,
        ConversationRegistry,
        TabSessionBinding,
        BatchedUpdateService,
        StreamingHandlerService,
        StreamingAccumulatorCore,
        EventDeduplicationService,
        MessageFinalizationService,
        SessionManager,
        BackgroundAgentStore,
        {
          provide: ConfirmationDialogService,
          useValue: { confirm: jest.fn().mockResolvedValue(true) },
        },
        { provide: MODEL_REFRESH_CONTROL, useValue: modelRefreshMock },
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        {
          provide: VSCodeService,
          useValue: { config: () => ({ workspaceRoot: 'D:/repo' }) },
        },
        { provide: ExecutionTreeBuilderService, useValue: treeBuilder },
        { provide: AgentMonitorStore, useValue: agentMonitorStore },
        { provide: TurnStateApplier, useValue: { apply: jest.fn() } },
      ],
    });

    return {
      loader: TestBed.inject(SessionLoaderService),
      tabManager: TestBed.inject(TabManagerService),
      streamingHandler: TestBed.inject(StreamingHandlerService),
      batchedUpdate: TestBed.inject(BatchedUpdateService),
      sessionManager: TestBed.inject(SessionManager),
    };
  }

  beforeEach(() => {
    localStorage.clear();
    visibilityDescriptor = Object.getOwnPropertyDescriptor(
      document,
      'visibilityState',
    );
    requestAnimationFrameSpy = jest
      .spyOn(globalThis, 'requestAnimationFrame')
      .mockImplementation(() => 17);
    cancelAnimationFrameSpy = jest
      .spyOn(globalThis, 'cancelAnimationFrame')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    requestAnimationFrameSpy.mockRestore();
    cancelAnimationFrameSpy.mockRestore();
    if (visibilityDescriptor) {
      Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
    } else {
      delete (
        document as Document & { visibilityState?: DocumentVisibilityState }
      ).visibilityState;
    }
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  it('appends a running provider turn to the replayed prefix exactly once on a cold switch', async () => {
    reconcileTabMock.mockClear();
    const sessionId = SessionId.create();
    const prompt = `provider-session-user:${sessionId}:t`;
    const first = event(sessionId, 't:1:1:text', 'text_delta', 't:assistant', {
      blockIndex: 0,
      delta: 'same',
    });
    const history = [
      event(sessionId, prompt, 'message_start', 'user', {
        source: 'history',
        role: 'user',
      }),
      event(sessionId, prompt + ':text', 'text_delta', 'user', {
        source: 'history',
        blockIndex: 0,
        delta: 'question',
      }),
      event(sessionId, prompt + ':complete', 'message_complete', 'user', {
        source: 'history',
      }),
      event(sessionId, 't:1:1:start', 'message_start', 't:assistant', {
        role: 'assistant',
      }),
      first,
    ];
    const rpcCall = jest.fn(async (method: string) =>
      method === 'chat:resume'
        ? {
            success: true,
            data: { providerId: 'antigravity-cli', events: history },
          }
        : { success: true, data: {} },
    );
    const { loader, tabManager, streamingHandler } =
      configureRealPipeline(rpcCall);
    tabManager.switchWorkspace('D:/repo');
    await loader.switchSession(sessionId);
    const tabId = tabManager.findTabBySessionId(sessionId)?.id;
    if (!tabId) throw new Error('Missing resumed tab');
    const replayer = TestBed.inject(SessionHistoryReplayer);
    for (const chunk of [first, { ...first, id: 't:1:2:text' }]) {
      const deliver = (excluded?: ReadonlySet<string>) => {
        if (!excluded?.has(tabId))
          streamingHandler.processStreamEvent(chunk, tabId, sessionId);
      };
      if (!replayer.deferLiveEvent(chunk, 'owner', sessionId, deliver))
        deliver();
    }
    const tab = tabManager.findTabBySessionId(sessionId);
    if (!tab?.streamingState) throw new Error('Missing streaming state');
    expect(JSON.stringify(tab.messages)).toContain('question');
    expect([...tab.streamingState.textAccumulators.values()]).toEqual([
      'samesame',
    ]);
    expect(reconcileTabMock).toHaveBeenCalledWith(tabId, sessionId);
  });

  describe('a tab restored from storage during a provider turn', () => {
    const sessionId = SessionId.create();
    const prompt = `provider-session-user:${sessionId}:t`;
    const userRows = [
      event(sessionId, prompt, 'message_start', 'user', {
        source: 'history',
        role: 'user',
      }),
      event(sessionId, prompt + ':text', 'text_delta', 'user', {
        source: 'history',
        blockIndex: 0,
        delta: 'question',
      }),
      event(sessionId, prompt + ':complete', 'message_complete', 'user', {
        source: 'history',
      }),
    ];
    const start = event(
      sessionId,
      't:1:1:start',
      'message_start',
      't:assistant',
      {
        role: 'assistant',
      },
    );
    const text = (id: string, delta: string) =>
      event(sessionId, id, 'text_delta', 't:assistant', {
        blockIndex: 0,
        delta,
      });
    const generating = {
      phase: 'generating',
      revision: 1,
      backgroundTasks: [],
      sessionCrons: [],
    } as unknown as Parameters<TabManagerService['applyTurnState']>[1];

    const restore = async (
      events: FlatStreamEventUnion[],
      messages: ReturnType<typeof createExecutionChatMessage>[] = [],
      order: 'probe-first' | 'check-first' = 'check-first',
      options: {
        providerId?: string;
        unknownProvider?: boolean;
        respond?: (
          method: string,
          call: number,
        ) => Promise<unknown> | undefined;
      } = {},
    ) => {
      const providerId = options.providerId ?? 'antigravity-cli';
      const counts = new Map<string, number>();
      const rpcCall = jest.fn(async (method: string) => {
        const call = (counts.get(method) ?? 0) + 1;
        counts.set(method, call);
        return (
          (await options.respond?.(method, call)) ??
          (method === 'chat:resume'
            ? { success: true, data: { success: true, providerId, events } }
            : { success: true, data: {} })
        );
      });
      const bed = configureRealPipeline(rpcCall);
      bed.tabManager.switchWorkspace('D:/repo');
      const tabId = bed.tabManager.openSessionTab(
        sessionId,
        'restored',
      ) as TabId;
      const cached = [
        createExecutionChatMessage({
          id: 'client',
          role: 'user',
          rawContent: 'question',
          streamingState: null,
        }),
        ...messages,
      ];
      bed.tabManager.applyFinalizedHistory(tabId, cached);
      if (!options.unknownProvider)
        bed.tabManager.setSessionProvider(tabId, sessionId, providerId);
      if (order === 'probe-first') {
        // The tab is hidden at first. The probe answers before it is shown.
        const other = bed.tabManager.createTab('other');
        bed.tabManager.switchTab(other);
        TestBed.tick();
        bed.tabManager.applyTurnState(tabId, generating, sessionId);
        bed.tabManager.switchTab(tabId);
        TestBed.tick();
      } else {
        TestBed.tick();
        bed.tabManager.applyTurnState(tabId, generating, sessionId);
      }
      for (let i = 0; i < 60; i++) await Promise.resolve();
      const replayer = TestBed.inject(SessionHistoryReplayer);
      const live = (chunk: FlatStreamEventUnion) => {
        const deliver = (excluded?: ReadonlySet<string>) => {
          if (!excluded?.has(tabId))
            bed.streamingHandler.processStreamEvent(chunk, tabId, sessionId);
        };
        if (!replayer.deferLiveEvent(chunk, tabId, sessionId, deliver))
          deliver();
      };
      const calls = (name: string) =>
        rpcCall.mock.calls.filter(([method]) => method === name).length;
      const loads = () => calls('session:load');
      const settle = async () => {
        for (let i = 0; i < 60; i++) await Promise.resolve();
      };
      return { ...bed, tabId, live, loads, calls, settle };
    };

    it.each(['check-first', 'probe-first'] as const)(
      'replays the open reply so later chunks and the final answer show (%s)',
      async (order) => {
        const { streamingHandler, tabManager, tabId, live, loads } =
          await restore(
            [...userRows, start, text('t:1:2:text', 'first ')],
            [],
            order,
          );
        live(text('t:1:2:text', 'first '));
        live(text('t:1:3:text', 'last'));
        const state = tabManager
          .tabs()
          .find((tab) => tab.id === tabId)?.streamingState;
        expect([...(state?.textAccumulators.values() ?? [])]).toEqual([
          'first last',
        ]);

        streamingHandler.finalizeCurrentMessage(tabId);
        const messages =
          tabManager.tabs().find((tab) => tab.id === tabId)?.messages ?? [];
        expect(messages.map((message) => message.role)).toEqual([
          'user',
          'assistant',
        ]);
        expect(JSON.stringify(messages)).toContain('first last');
        expect(loads()).toBe(1);
      },
    );

    it('loads a short reply that finished before the check', async () => {
      const { tabManager, tabId } = await restore([
        ...userRows,
        start,
        text('t:1:2:text', 'ok'),
        event(sessionId, 't:1:3:complete', 'message_complete', 't:assistant'),
      ]);
      const messages =
        tabManager.tabs().find((tab) => tab.id === tabId)?.messages ?? [];
      expect(messages.map((message) => message.role)).toEqual([
        'user',
        'assistant',
      ]);
    });

    it('buffers chunks that arrive while the reload reads the journal', async () => {
      let finish: (value: unknown) => void = () => undefined;
      const events = [...userRows, start, text('t:1:2:text', 'first ')];
      const { tabManager, tabId, live, calls, settle } = await restore(
        events,
        [],
        'check-first',
        {
          respond: (method, call) =>
            method === 'chat:resume' && call === 2
              ? new Promise((resolve) => {
                  finish = resolve;
                })
              : undefined,
        },
      );
      expect(calls('chat:resume')).toBe(2);
      live(text('t:1:2:text', 'first '));
      live(text('t:1:3:text', 'last'));
      finish({
        success: true,
        data: { success: true, providerId: 'antigravity-cli', events },
      });
      await settle();
      const state = tabManager
        .tabs()
        .find((tab) => tab.id === tabId)?.streamingState;
      expect([...(state?.textAccumulators.values() ?? [])]).toEqual([
        'first last',
      ]);
    });

    it('keeps the cached messages when the reload fails', async () => {
      reconcileTabMock.mockClear();
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const { tabManager, tabId, loads } = await restore(
        [...userRows, start],
        [],
        'check-first',
        {
          respond: (method) =>
            method === 'session:load'
              ? Promise.resolve({ success: false, error: 'busy' })
              : undefined,
        },
      );
      const restored = tabManager.tabs().find((tab) => tab.id === tabId);
      expect((restored?.messages ?? []).map((message) => message.id)).toEqual([
        'client',
      ]);
      expect(restored?.status).toBe('streaming');
      expect(reconcileTabMock).toHaveBeenCalledWith(tabId, sessionId);
      expect(loads()).toBe(1);
      warn.mockRestore();
    });

    it('keeps streaming status and the live reply and reconciles when session:load fails on a restored live tab', async () => {
      reconcileTabMock.mockClear();
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      let finishLoad: ((value: unknown) => void) | undefined;
      const { tabManager, tabId, live, loads, settle } = await restore(
        [...userRows, start],
        [],
        'check-first',
        {
          respond: (method, call) =>
            method === 'session:load' && call === 1
              ? new Promise((resolve) => {
                  finishLoad = resolve;
                })
              : undefined,
        },
      );
      expect(loads()).toBe(1);
      live(start);
      live(text('t:1:2:text', 'live reply'));
      finishLoad?.({ success: false, error: 'busy' });
      await settle();

      const restored = tabManager.tabs().find((tab) => tab.id === tabId);
      expect(restored?.status).toBe('streaming');
      expect((restored?.messages ?? []).map((message) => message.id)).toEqual([
        'client',
      ]);
      expect([
        ...(restored?.streamingState?.textAccumulators.values() ?? []),
      ]).toEqual(['live reply']);
      expect(reconcileTabMock).toHaveBeenCalledWith(tabId, sessionId);
      warn.mockRestore();
    });

    it('checks again on return when the workspace changed during the reload', async () => {
      let finish: (value: unknown) => void = () => undefined;
      const { tabManager, tabId, loads, settle } = await restore(
        [...userRows, start, text('t:1:2:text', 'first ')],
        [],
        'check-first',
        {
          respond: (method, call) =>
            method === 'session:load' && call === 1
              ? new Promise((resolve) => {
                  finish = resolve;
                })
              : undefined,
        },
      );
      tabManager.switchWorkspace('D:/other');
      TestBed.tick();
      finish({ success: true, data: {} });
      await settle();
      const away = tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
      expect(away?.messages.map((message) => message.id)).toEqual(['client']);

      tabManager.switchWorkspace('D:/repo');
      TestBed.tick();
      await settle();
      expect(loads()).toBe(2);
      const state = tabManager
        .tabs()
        .find((tab) => tab.id === tabId)?.streamingState;
      expect([...(state?.textAccumulators.values() ?? [])]).toEqual(['first ']);
    });

    it('decides at turn end when the provider was unknown at first', async () => {
      const { tabManager, tabId, calls, settle } = await restore(
        [
          ...userRows,
          start,
          text('t:1:2:text', 'ok'),
          event(sessionId, 't:1:3:complete', 'message_complete', 't:assistant'),
        ],
        [],
        'probe-first',
        { unknownProvider: true },
      );
      expect(calls('chat:resume')).toBe(0);
      tabManager.setSessionProvider(tabId, sessionId, 'antigravity-cli');
      tabManager.applyTurnState(
        tabId,
        { ...generating, phase: 'idle', revision: 2 },
        sessionId,
      );
      TestBed.tick();
      await settle();
      const messages =
        tabManager.tabs().find((tab) => tab.id === tabId)?.messages ?? [];
      expect(messages.map((message) => message.role)).toEqual([
        'user',
        'assistant',
      ]);
    });

    it('does not check a hidden JSONL tab that is already streaming when shown', async () => {
      const { calls } = await restore(
        [
          event(sessionId, 'tool', 'tool_start' as 'text_delta', 'a', {
            toolCallId: 'new',
          }),
        ],
        [],
        'probe-first',
        { providerId: 'claude-cli' },
      );
      expect(calls('chat:resume')).toBe(0);
      expect(calls('session:load')).toBe(0);
    });

    it('does not reload when the cache holds the last reply', async () => {
      const { loads } = await restore(
        [
          ...userRows,
          start,
          text('t:1:2:text', 'ok'),
          event(sessionId, 't:1:3:complete', 'message_complete', 't:assistant'),
        ],
        [
          createExecutionChatMessage({
            id: start.id,
            role: 'assistant',
            streamingState: null,
          }),
        ],
      );
      expect(loads()).toBe(0);
    });
  });

  it('R-A1 keeps a live message started during compaction session:load through the reset', async () => {
    const sessionId = SessionId.create();
    let finishLoad: ((value: unknown) => void) | undefined;
    const load = new Promise<unknown>((resolve) => {
      finishLoad = resolve;
    });
    const history = [
      event(sessionId, 'h-start', 'message_start', 'H', { role: 'assistant' }),
      event(sessionId, 'h-text', 'text_delta', 'H', {
        blockIndex: 0,
        delta: restoredText,
      }),
      event(sessionId, 'h-end', 'message_complete', 'H', {
        stopReason: 'end_turn',
      }),
    ];
    const rpcCall = jest.fn((method: string) =>
      method === 'session:load'
        ? load
        : Promise.resolve({ success: true, data: { events: history } }),
    );
    const { loader, tabManager, streamingHandler } =
      configureRealPipeline(rpcCall);
    tabManager.switchWorkspace('D:/repo');
    const tabId = tabManager.openSessionTab(sessionId, 'compacted') as TabId;
    const replayer = TestBed.inject(SessionHistoryReplayer);
    const live = (streamEvent: FlatStreamEventUnion): void => {
      const deliver = (): void => {
        streamingHandler.processStreamEvent(streamEvent, tabId, sessionId);
      };
      if (!replayer.deferLiveEvent(streamEvent, tabId, sessionId, deliver))
        deliver();
    };
    const pending = loader.switchSession(sessionId, {
      reason: 'compaction',
      targetTabId: tabId,
    });
    live(
      event(sessionId, 'l-start', 'message_start', 'L', { role: 'assistant' }),
    );
    live(
      event(sessionId, 'l-one', 'text_delta', 'L', {
        blockIndex: 0,
        delta: 'live-1',
      }),
    );
    finishLoad?.({ success: true, data: {} });
    for (
      let i = 0;
      i < 20 &&
      !rpcCall.mock.calls.some(([method]) => method === 'chat:resume');
      i++
    ) {
      await Promise.resolve();
    }
    expect(rpcCall).toHaveBeenCalledWith(
      'chat:resume',
      expect.anything(),
      expect.anything(),
    );
    live(
      event(sessionId, 'l-two', 'text_delta', 'L', {
        blockIndex: 0,
        delta: 'live-2',
      }),
    );
    await expect(pending).resolves.toEqual({
      staleSnapshot: false,
      replayed: true,
    });
    const tab = tabManager.tabs().find((candidate) => candidate.id === tabId);
    expect(
      [...tab!.streamingState!.events.values()].some(
        (candidate) => candidate.id === 'l-start',
      ),
    ).toBe(true);
    expect(
      [...tab!.streamingState!.textAccumulators.entries()]
        .filter(([key]) => key.startsWith('L-'))
        .map(([, text]) => text)
        .join(''),
    ).toBe('live-1live-2');
    expect(JSON.stringify(tab!.messages)).toContain(restoredText);
  });

  it('R-A2 requests one resync after a delayed compaction and restores the gap once', async () => {
    requestStreamResyncMock.mockClear();
    const sessionId = SessionId.create();
    const history = [
      event(sessionId, 'h-start', 'message_start', 'H', { role: 'assistant' }),
      event(sessionId, 'h-text', 'text_delta', 'H', {
        blockIndex: 0,
        delta: restoredText,
      }),
      event(sessionId, 'h-end', 'message_complete', 'H', {
        stopReason: 'end_turn',
      }),
    ];
    let finishResyncResume: ((value: unknown) => void) | undefined;
    const resyncResume = new Promise<unknown>((resolve) => {
      finishResyncResume = resolve;
    });
    let resumes = 0;
    const rpcCall = jest.fn((method: string) => {
      if (method !== 'chat:resume')
        return Promise.resolve({ success: true, data: {} });
      resumes++;
      return resumes === 1
        ? Promise.resolve({ success: true, data: { events: history } })
        : resyncResume;
    });
    const { loader, tabManager, streamingHandler } =
      configureRealPipeline(rpcCall);
    tabManager.switchWorkspace('D:/repo');
    const tabId = tabManager.openSessionTab(sessionId, 'compacted') as TabId;
    const replayer = TestBed.inject(SessionHistoryReplayer);
    const live = (streamEvent: FlatStreamEventUnion): void => {
      const deliver = (): void => {
        streamingHandler.processStreamEvent(streamEvent, tabId, sessionId);
      };
      if (!replayer.deferLiveEvent(streamEvent, tabId, sessionId, deliver))
        deliver();
    };
    const start = event(sessionId, 'l-start', 'message_start', 'L', {
      role: 'assistant',
    });
    live(start);
    live(
      event(sessionId, 'l-gap', 'text_delta', 'L', {
        blockIndex: 0,
        delta: 'gap',
      }),
    );
    const delayed = loader.switchSession(sessionId, {
      reason: 'compaction',
      targetTabId: tabId,
      compactionDelayed: true,
    });
    live(
      event(sessionId, 'l-buffered', 'text_delta', 'L', {
        blockIndex: 0,
        delta: '-buffered',
      }),
    );
    await delayed;
    expect(requestStreamResyncMock).toHaveBeenCalledTimes(1);
    expect(requestStreamResyncMock).toHaveBeenCalledWith(tabId);
    const seedText = event(sessionId, 'l-seed', 'text_delta', 'L', {
      blockIndex: 0,
      delta: 'gap-buffered',
    });
    const resync = loader.switchSession(sessionId, {
      reason: 'resync',
      targetTabId: tabId,
      liveSeed: {
        events: [start, seedText],
        apply: (events) => {
          for (const e of events)
            streamingHandler.processStreamEvent(e, tabId, sessionId, {
              fanOut: false,
            });
        },
      },
    });
    for (let i = 0; i < 20 && resumes < 2; i++) await Promise.resolve();
    expect(resumes).toBe(2);
    live(
      event(sessionId, 'l-after', 'text_delta', 'L', {
        blockIndex: 0,
        delta: '-after',
      }),
    );
    finishResyncResume?.({ success: true, data: { events: history } });
    await resync;
    const tab = tabManager.tabs().find((candidate) => candidate.id === tabId);
    expect(
      [...tab!.streamingState!.events.values()].some(
        (candidate) => candidate.id === 'l-start',
      ),
    ).toBe(true);
    expect(
      [...tab!.streamingState!.textAccumulators.entries()]
        .filter(([key]) => key.startsWith('L-'))
        .map(([, text]) => text)
        .join(''),
    ).toBe('gap-buffered-after');
    expect(JSON.stringify(tab!.messages)).toContain(restoredText);
    expect(requestStreamResyncMock).toHaveBeenCalledTimes(1);
  });

  it('discards a deferred live compaction state before replaying assistant history into that exact tab', async () => {
    const sessionId = SessionId.create();

    const replayEvents: FlatStreamEventUnion[] = [
      event(sessionId, 'replay-user-start', 'message_start', 'replay-user', {
        role: 'user',
      }),
      event(sessionId, 'replay-user-text', 'text_delta', 'replay-user', {
        blockIndex: 0,
        delta: 'original user prompt',
      }),
      event(
        sessionId,
        'replay-assistant-start',
        'message_start',
        'replay-assistant',
        { role: 'assistant' },
      ),
      event(
        sessionId,
        'replay-assistant-text',
        'text_delta',
        'replay-assistant',
        { blockIndex: 0, delta: restoredText },
      ),
      event(
        sessionId,
        'replay-assistant-complete',
        'message_complete',
        'replay-assistant',
        {
          stopReason: 'end_turn',
          tokenUsage: { input: 10, output: 20 },
        },
      ),
    ];
    const rpcCall = jest.fn(async (method: string) =>
      method === 'chat:resume'
        ? { success: true, data: { events: replayEvents } }
        : { success: true, data: {} },
    );
    const { loader, tabManager, streamingHandler, batchedUpdate } =
      configureRealPipeline(rpcCall);
    tabManager.switchWorkspace('D:/repo');
    const targetTabId = tabManager.openSessionTab(
      sessionId,
      'compacted session',
    ) as TabId;

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    const staleEvents: FlatStreamEventUnion[] = [
      event(sessionId, 'stale-user-1-start', 'message_start', 'stale-user-1', {
        role: 'user',
      }),
      event(sessionId, 'stale-user-1-text', 'text_delta', 'stale-user-1', {
        blockIndex: 0,
        delta: 'Continued from previous conversation (compacted)',
      }),
      event(sessionId, 'stale-user-2-start', 'message_start', 'stale-user-2', {
        role: 'user',
      }),
      event(sessionId, 'stale-user-2-text', 'text_delta', 'stale-user-2', {
        blockIndex: 0,
        delta: '/compact compact',
      }),
    ];
    for (const staleEvent of staleEvents) {
      streamingHandler.processStreamEvent(staleEvent, targetTabId, sessionId, {
        fanOut: false,
      });
    }
    expect(batchedUpdate.hasPendingUpdates(targetTabId)).toBe(true);

    // The window becomes visible before resume, but no visibility event has
    // drained the old live-state entry yet. Replay now queues a newer state;
    // the finalization flush exposes whether the older deferred entry wins.
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    await loader.switchSession(sessionId, {
      reason: 'compaction',
      targetTabId,
    });

    const target = tabManager.tabs().find((tab) => tab.id === targetTabId);
    expect(target?.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(JSON.stringify(target?.messages)).toContain(restoredText);
    expect(JSON.stringify(target?.messages)).not.toContain(
      'Continued from previous conversation (compacted)',
    );
    expect(JSON.stringify(target?.messages)).not.toContain('/compact compact');
  });

  // TASK_2026_584 B7 visual review, finding 1: a host that never activates a
  // workspace partition (the VS Code panel) holds its tabs only in the active
  // set. A targeted history load into an empty agent tab must still find it.
  it('loads history into a targeted tab when no workspace partition is active', async () => {
    const sessionId = SessionId.create();
    const rpcCall = jest.fn(async (method: string) =>
      method === 'chat:resume'
        ? {
            success: true,
            data: {
              events: [
                event(sessionId, 'a-start', 'message_start', 'a', {
                  role: 'assistant',
                }),
                event(sessionId, 'a-text', 'text_delta', 'a', {
                  blockIndex: 0,
                  delta: restoredText,
                }),
                event(sessionId, 'a-complete', 'message_complete', 'a', {
                  stopReason: 'end_turn',
                }),
              ],
            },
          }
        : { success: true, data: {} },
    );
    const { loader, tabManager } = configureRealPipeline(rpcCall);
    expect(tabManager.activeWorkspacePath).toBeNull();
    const targetTabId = tabManager.createTab('agent child') as TabId;

    await loader.switchSession(sessionId, { targetTabId });

    expect(rpcCall).toHaveBeenCalledWith(
      'chat:resume',
      expect.objectContaining({ sessionId, tabId: targetTabId }),
      expect.anything(),
    );
    const target = tabManager.tabs().find((tab) => tab.id === targetTabId);
    expect(target?.claudeSessionId).toBe(sessionId);
    expect(JSON.stringify(target?.messages)).toContain(restoredText);
  });

  // TASK_2026_437 C15 equivalence oracle: chunking changes WHEN the renderer
  // gets a turn, never WHAT the tab ends up holding.
  it('replays 2,000 history events with 8 yields into the same final tab state as a single pass', async () => {
    const sessionId = SessionId.create();
    const history: FlatStreamEventUnion[] = [];
    for (let turn = 0; turn < 400; turn++) {
      history.push(
        event(sessionId, `u${turn}-start`, 'message_start', `u${turn}`, {
          role: 'user',
        }),
        event(sessionId, `u${turn}-text`, 'text_delta', `u${turn}`, {
          blockIndex: 0,
          delta: `prompt ${turn}`,
        }),
        event(sessionId, `a${turn}-start`, 'message_start', `a${turn}`, {
          role: 'assistant',
        }),
        event(sessionId, `a${turn}-text`, 'text_delta', `a${turn}`, {
          blockIndex: 0,
          delta: `answer ${turn}`,
        }),
        event(sessionId, `a${turn}-complete`, 'message_complete', `a${turn}`, {
          stopReason: 'end_turn',
          tokenUsage: { input: 1, output: 1 },
        }),
      );
    }
    expect(history).toHaveLength(2000);

    const finalTabState = (
      tabManager: TabManagerService,
      tabId: string,
    ): unknown => {
      const tab = tabManager.tabs().find((candidate) => candidate.id === tabId);
      return JSON.parse(
        JSON.stringify({
          status: tab?.status,
          claudeSessionId: tab?.claudeSessionId,
          streamingState: tab?.streamingState,
          messages: tab?.messages,
        })
          .split(tabId)
          .join('<tab>'),
      );
    };

    // Chunked: the real loader over the real streaming pipeline.
    const originalMessageChannel = globalThis.MessageChannel;
    let yields = 0;
    class CountingMessageChannel {
      readonly port1: { onmessage: (() => void) | null; close: () => void } = {
        onmessage: null,
        close: () => undefined,
      };
      readonly port2 = {
        postMessage: () => {
          yields++;
          void Promise.resolve().then(() => this.port1.onmessage?.());
        },
        close: () => undefined,
      };
    }
    globalThis.MessageChannel =
      CountingMessageChannel as unknown as typeof MessageChannel;
    let chunked: unknown;
    try {
      const chunkedBed = configureRealPipeline(
        jest.fn(async (method: string) =>
          method === 'chat:resume'
            ? { success: true, data: { events: history } }
            : { success: true, data: {} },
        ),
      );
      chunkedBed.tabManager.switchWorkspace('D:/repo');
      await chunkedBed.loader.switchSession(sessionId);
      const chunkedTabId = chunkedBed.tabManager.findTabBySessionId(sessionId)
        ?.id as string;
      chunked = finalTabState(chunkedBed.tabManager, chunkedTabId);
    } finally {
      globalThis.MessageChannel = originalMessageChannel;
    }
    expect(yields).toBe(8);

    // Single pass: the same writes the loader makes, with no yield at all.
    TestBed.resetTestingModule();
    const singleBed = configureRealPipeline(jest.fn());
    singleBed.tabManager.switchWorkspace('D:/repo');
    const title = sessionId.substring(0, 50);
    const singleTabId = singleBed.tabManager.openSessionTab(sessionId, title);
    singleBed.tabManager.applyResumingSession(singleTabId, {
      sessionId,
      name: title,
      title,
      streamingState: createEmptyStreamingState(),
    });
    singleBed.sessionManager.setNodeMaps(
      { agents: new Map(), tools: new Map() },
      sessionId,
    );
    singleBed.sessionManager.setSessionId(sessionId);
    singleBed.sessionManager.setStatus('resuming');
    singleBed.streamingHandler.cleanupSessionDeduplication(sessionId);
    for (const historyEvent of history) {
      singleBed.streamingHandler.processStreamEvent(
        historyEvent,
        singleTabId,
        sessionId,
        { isReplay: true, fanOut: false },
      );
    }
    singleBed.streamingHandler.finalizeSessionHistory(singleTabId, undefined);
    const single = finalTabState(singleBed.tabManager, singleTabId);

    expect(chunked).toEqual(single);
    expect((single as { messages: unknown[] }).messages.length).toBeGreaterThan(
      0,
    );
  });
});
