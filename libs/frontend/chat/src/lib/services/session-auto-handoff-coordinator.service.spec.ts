import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, LoggingService } from '@ptah-extension/core';
import {
  QueuedFollowUpStore,
  TabManagerService,
  TabWorkspacePartitionService,
  SessionTurnActivityStore,
} from '@ptah-extension/chat-state';
import type { TabState } from '@ptah-extension/chat-types';
import {
  SessionId,
  type SessionBudgetState,
  type SessionTurnState,
} from '@ptah-extension/shared';
import {
  type AdvisoryRestorer,
  BudgetAdvisoryRestorerSlot,
  FollowUpQueueService,
} from './chat-store/follow-up-queue.service';
import { MessageDispatchService } from './chat-store/message-dispatch.service';
import { ChatStore } from './chat.store';
import { SessionAutoHandoffService } from './session-auto-handoff.service';
import { SessionAutoHandoffCoordinatorService } from './session-auto-handoff-coordinator.service';
import {
  SessionHandoffSkillService,
  type HandoffSkillProbe,
} from './session-handoff-skill.service';

const TAB = 'tab-1';
const SESSION = '11111111-1111-4111-8111-111111111111';
const OTHER_SESSION = SessionId.from('22222222-2222-4222-8222-222222222222');
const ADVISORY =
  'Ptah budget monitor requested a handoff when this session reached 50.0M tokens (100% of its 50.0M-token budget).';
const BUDGET: SessionBudgetState = {
  sessionId: SESSION,
  stage: 'limit',
  unit: 'tokens',
  measure: 'tokens',
  used: 50_000_000,
  limit: 50_000_000,
  percent: 100,
  lowerBound: false,
  revision: 12,
  compactions: 0,
  autoHandoff: true,
};
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
function makeTab(id: string, overrides: Partial<TabState> = {}): TabState {
  return {
    id,
    title: id,
    status: 'loaded',
    messages: [],
    streamingState: null,
    currentMessageId: null,
    claudeSessionId: SESSION,
    sessionBudget: { ...BUDGET },
    ...overrides,
  } as unknown as TabState;
}

describe('SessionAutoHandoffCoordinatorService', () => {
  let active: WritableSignal<TabState[]>;
  let background: TabState[];
  let revision: WritableSignal<number>;
  let permission: WritableSignal<boolean>;
  let store: QueuedFollowUpStore;
  let handoff: SessionAutoHandoffService;
  let turnActivity: SessionTurnActivityStore;
  let send: jest.Mock;
  let probe: jest.Mock;
  let withdraw: jest.Mock;
  let statusCall: jest.Mock;
  let compacting: WritableSignal<boolean>;
  let info: jest.Mock;
  let debug: jest.Mock;
  let now: number;
  let probeGate: Promise<void> | null;
  let nextId: number;
  const tab = (id: string) =>
    [...active(), ...background].find((t) => t.id === id) as TabState;
  const recordStreaming = (item: TabState) => {
    if (item.status === 'streaming' && item.claudeSessionId) {
      turnActivity.recordTurnActivity(item.claudeSessionId);
    }
  };
  const patch = (id: string, update: Partial<TabState>) => {
    recordStreaming({ ...tab(id), ...update });
    active.update((tabs) =>
      tabs.map((t) => (t.id === id ? { ...t, ...update } : t)),
    );
    background = background.map((t) => (t.id === id ? { ...t, ...update } : t));
    revision.update((n) => n + 1);
  };
  const run = async () => {
    TestBed.tick();
    await settle();
    await settle();
  };
  const start = (tabs: TabState[] = [], parked: TabState[] = []) => {
    [...tabs, ...parked].forEach(recordStreaming);
    active.set(tabs);
    background = parked;
    revision.update((n) => n + 1);
  };
  // Existing scenarios begin after a turn recorded before the limit budget arrives.
  const startAfterTurn = (tabs: TabState[] = [], parked: TabState[] = []) => {
    for (const item of [...tabs, ...parked]) {
      if (item.claudeSessionId)
        turnActivity.recordTurnActivity(item.claudeSessionId);
    }
    start(tabs, parked);
  };
  let restore: AdvisoryRestorer;
  const queued = () => store.forTab(TAB)[0];
  const holdProbe = () => {
    let release!: () => void;
    probeGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  };

  beforeEach(() => {
    active = signal<TabState[]>([]);
    background = [];
    revision = signal(0);
    permission = signal(false);
    compacting = signal(false);
    statusCall = jest.fn(async () => ({
      success: true,
      data: { state: 'absent', successorSessionId: null },
    }));
    now = 1_000_000;
    nextId = 0;
    probeGate = null;
    info = jest.fn();
    debug = jest.fn();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    probe = jest.fn(async (): Promise<HandoffSkillProbe> => {
      if (probeGate) await probeGate;
      return 'available';
    });
    send = jest.fn(
      (
        request: Parameters<FollowUpQueueService['enqueueBudgetAdvisory']>[0],
      ) => {
        const clientMessageId = `queued-${++nextId}`;
        const { tabId, sessionId, content, onSettled } = request;
        const ref = { clientMessageId, tabId, sessionId };
        store.add({ ...ref, content, isCommand: false, phase: 'held' });
        store.onSettled(clientMessageId, (outcome) =>
          onSettled(outcome === 'steered' ? 'delivered' : outcome),
        );
        if (tab(tabId).status !== 'streaming') {
          void Promise.resolve().then(() =>
            store.settle(clientMessageId, 'delivered'),
          );
        }
        return ref;
      },
    );
    withdraw = jest.fn((ref: { clientMessageId: string }) => {
      store.settle(ref.clientMessageId, 'withdrawn');
      return true;
    });
    TestBed.configureTestingModule({
      providers: [
        SessionAutoHandoffCoordinatorService,
        SessionAutoHandoffService,
        QueuedFollowUpStore,
        {
          provide: TabManagerService,
          useValue: {
            tabs: () => active(),
            backgroundTabsRevision: () => revision(),
            findTabByIdAcrossWorkspaces: (id: string) => {
              const found = [...active(), ...background].find(
                (t) => t.id === id,
              );
              return found ? { tab: found, workspacePath: '/ws' } : null;
            },
          },
        },
        {
          provide: TabWorkspacePartitionService,
          useValue: {
            findBackgroundTabs: (predicate: (t: TabState) => boolean) =>
              background.filter(predicate),
          },
        },
        {
          provide: MessageDispatchService,
          useValue: {
            hasPendingPermissionForTab: () => permission(),
          },
        },
        {
          provide: SessionHandoffSkillService,
          useValue: { probe: () => probe() },
        },
        {
          provide: FollowUpQueueService,
          useValue: {
            enqueueBudgetAdvisory: send,
            withdrawBudgetAdvisory: withdraw,
          },
        },
        { provide: LoggingService, useValue: { debug, info, warn: jest.fn() } },
        { provide: ClaudeRpcService, useValue: { call: statusCall } },
        {
          provide: ChatStore,
          useValue: { isCompactingForTab: () => compacting() },
        },
      ],
    });
    turnActivity = TestBed.inject(SessionTurnActivityStore);
    store = TestBed.inject(QueuedFollowUpStore);
    handoff = TestBed.inject(SessionAutoHandoffService);
    TestBed.inject(SessionAutoHandoffCoordinatorService);
    const slot = TestBed.inject(BudgetAdvisoryRestorerSlot).restore;
    if (!slot) throw new Error('coordinator did not register its restorer');
    restore = slot;
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.restoreAllMocks();
  });

  it('reclaims a backend advisory on reload and suppresses another send', async () => {
    const ref = { sessionId: SESSION, tabId: TAB, clientMessageId: 'restored' };
    const callbacks = restore(ref);
    startAfterTurn([makeTab(TAB)]);
    await run();
    expect(handoff.entry(SESSION)).toMatchObject({
      state: 'pending',
      queued: ref,
    });
    const message = 'automatic hand-off skipped: already claimed';
    expect(debug).toHaveBeenCalledWith('[SessionAutoHandoff]', message, {
      sessionId: SESSION,
      tabId: TAB,
    });
    expect(info).not.toHaveBeenCalledWith(
      '[SessionAutoHandoff]',
      message,
      expect.anything(),
    );
    expect(send).not.toHaveBeenCalled();
    callbacks?.onSettled('stopped');
    expect(handoff.entry(SESSION)?.state).toBe('cancelled');
  });

  it('does not probe, claim or send for an idle reopened session at its limit', async () => {
    const claim = jest.spyOn(handoff, 'claim');
    start([makeTab(TAB)]);
    await run();
    patch(TAB, { sessionBudget: { ...BUDGET, revision: 13 } });
    await run();
    expect(probe).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      '[SessionAutoHandoff]',
      'automatic hand-off skipped: no turn in this page lifetime',
      {
        sessionId: SESSION,
        tabId: TAB,
      },
    );
  });

  describe('bot tabs', () => {
    const bot = {
      botId: 'bot-1',
      botName: 'Reviewer',
      workspaceRoot: '/ws',
      conversationId: 'conversation-1',
    };

    it.each(['active', 'background'] as const)(
      'submits nothing for a bot in the %s partition at the hand-off stage',
      async (partition) => {
        const tabs = [
          makeTab(TAB, { bot, sessionBudget: { ...BUDGET, stage: 'handoff' } }),
        ];
        if (partition === 'active') startAfterTurn(tabs);
        else startAfterTurn([], tabs);
        await run();
        patch(TAB, { sessionBudget: { ...BUDGET, revision: 13 } });
        await run();
        expect(probe).not.toHaveBeenCalled();
        expect(handoff.entry(SESSION)).toBeNull();
        expect(send).not.toHaveBeenCalled();
      },
    );

    it('submits nothing when the tab becomes a bot tab during the skill probe', async () => {
      const release = holdProbe();
      startAfterTurn([makeTab(TAB)]);
      await run();
      expect(probe).toHaveBeenCalledTimes(1);
      patch(TAB, { bot });
      release();
      await run();
      expect(handoff.entry(SESSION)).toBeNull();
      expect(send).not.toHaveBeenCalled();
    });
  });

  it.each([true, false])(
    'gates a hidden external turn by backend confirmation (%s)',
    async (turnRan) => {
      const claim = jest.spyOn(handoff, 'claim');
      start([], [makeTab(TAB)]);
      await run();
      const terminal: SessionTurnState = {
        phase: 'idle',
        revision: 2,
        timestamp: 1,
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: 'completed',
      };
      // Exercise the production hidden-status writer against this partition fixture.
      Reflect.apply(
        TabManagerService.prototype.applyHiddenTurnStateStatus,
        {
          findTabByIdAcrossWorkspaces: (id: string) => ({ tab: tab(id) }),
          canApplyTurnState: () => true,
          turnActivity,
          updateTabInternal: patch,
        },
        [TAB, terminal, SESSION, { turnRan }],
      );
      await run();
      patch(TAB, { sessionBudget: { ...BUDGET, revision: 13 } });
      await run();
      expect(tab(TAB).status).toBe('loaded');
      expect(probe).toHaveBeenCalledTimes(turnRan ? 1 : 0);
      expect(claim).toHaveBeenCalledTimes(turnRan ? 1 : 0);
      expect(send).toHaveBeenCalledTimes(turnRan ? 1 : 0);
    },
  );

  it('fires exactly once when the reopened session starts streaming', async () => {
    const claim = jest.spyOn(handoff, 'claim');
    start([makeTab(TAB)]);
    await run();
    expect(probe).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    patch(TAB, { status: 'streaming' });
    await run();
    patch(TAB, { sessionBudget: { ...BUDGET, revision: 13 } });
    await run();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(queued()?.content).toMatch(
      /^Ptah budget monitor requested a handoff/,
    );
  });

  it.each(['handoff', 'limit'] as const)(
    'fires when the %s stage arrives after the turn ends',
    async (stage) => {
      start([
        makeTab(TAB, {
          status: 'streaming',
          sessionBudget: { ...BUDGET, stage: 'tighten' },
        }),
      ]);
      await run();
      patch(TAB, { status: 'loaded' });
      await run();
      expect(probe).not.toHaveBeenCalled();
      patch(TAB, { sessionBudget: { ...BUDGET, stage, revision: 13 } });
      await run();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          tabId: TAB,
          content: expect.stringContaining(ADVISORY),
          automatic: true,
        }),
      );
    },
  );

  it('gates an idle background partition until its session streams', async () => {
    const claim = jest.spyOn(handoff, 'claim');
    start([], [makeTab(TAB)]);
    await run();
    expect(probe).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    patch(TAB, { status: 'streaming' });
    await run();
    patch(TAB, { sessionBudget: { ...BUDGET, revision: 13 } });
    await run();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(queued()?.content).toMatch(
      /^Ptah budget monitor requested a handoff/,
    );
  });

  it('fires after a background turn with no budget receives its first limit budget', async () => {
    start([], [makeTab(TAB, { sessionBudget: null })]);
    await run();
    patch(TAB, { status: 'streaming' });
    await run();
    patch(TAB, { status: 'loaded' });
    await run();
    expect(probe).not.toHaveBeenCalled();
    patch(TAB, { sessionBudget: { ...BUDGET } });
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: TAB,
        content: expect.stringContaining(ADVISORY),
        automatic: true,
      }),
    );
  });

  it('retains streaming and loaded writes in one tick before a limit update', async () => {
    start([makeTab(TAB, { sessionBudget: null })]);
    await run();
    patch(TAB, { status: 'streaming' });
    patch(TAB, { status: 'loaded' });
    patch(TAB, { sessionBudget: { ...BUDGET } });
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: TAB,
        content: expect.stringContaining(ADVISORY),
        automatic: true,
      }),
    );
  });

  it('tracks activity recorded after an idle limit candidate was evaluated', async () => {
    start([makeTab(TAB)]);
    await run();
    expect(send).not.toHaveBeenCalled();
    turnActivity.recordTurnActivity(SESSION);
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('fires once for a hidden tab at its limit', async () => {
    startAfterTurn([
      makeTab('shown', { claudeSessionId: OTHER_SESSION, sessionBudget: null }),
      makeTab(TAB),
    ]);
    await run();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: TAB,
        content: expect.stringContaining(ADVISORY),
        automatic: true,
      }),
    );
    expect(info).toHaveBeenCalledWith(
      '[SessionAutoHandoff]',
      'budget hand-off advisory delivered',
      { sessionId: SESSION, tabId: TAB },
    );
    statusCall.mockResolvedValue({
      success: true,
      data: { state: 'recorded', successorSessionId: null },
    });
    patch(TAB, { sessionBudget: { ...BUDGET, revision: 13 } });
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not send when the durable status is starting', async () => {
    statusCall.mockResolvedValue({
      success: true,
      data: { state: 'starting', successorSessionId: null },
    });
    startAfterTurn([makeTab(TAB)]);
    await run();
    expect(send).not.toHaveBeenCalled();
    expect(handoff.entry(SESSION)?.state).toBe('pending');
  });

  it('does not send to a tab rebound while the pre-send status is pending', async () => {
    let resolve!: (value: { success: true; data: { state: 'absent' } }) => void;
    statusCall.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    startAfterTurn([makeTab(TAB)]);
    TestBed.tick();
    await settle();
    patch(TAB, { claudeSessionId: OTHER_SESSION });
    resolve({ success: true, data: { state: 'absent' } });
    await run();
    expect(send).not.toHaveBeenCalled();
    expect(handoff.entry(SESSION)).toBeNull();
  });

  it('keeps a delivered entry when unavailable status finishes after delivery', async () => {
    startAfterTurn([makeTab(TAB)]);
    await run();
    let resolve!: (value: {
      success: true;
      data: { state: 'unavailable' };
    }) => void;
    statusCall.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const coordinator = TestBed.inject(SessionAutoHandoffCoordinatorService);
    const pending = coordinator['reconcile'](TAB, SESSION, 1);
    handoff.transition(SESSION, 'delivered');
    resolve({ success: true, data: { state: 'unavailable' } });
    await pending;
    expect(handoff.entry(SESSION)?.state).toBe('delivered');
  });

  it('keeps a delivered entry when a stale status request rejects', async () => {
    startAfterTurn([makeTab(TAB)]);
    handoff.claim(SESSION);
    handoff.recordQueued(SESSION, null);
    let reject!: (error: Error) => void;
    statusCall.mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    const pending = TestBed.inject(SessionAutoHandoffCoordinatorService)[
      'reconcile'
    ](TAB, SESSION, 1);
    handoff.transition(SESSION, 'delivered');
    reject(new Error('status unavailable'));
    await pending;
    expect(handoff.entry(SESSION)?.state).toBe('delivered');
  });

  it('does not release a delivered entry when streaming begins during status lookup', async () => {
    startAfterTurn([makeTab(TAB)]);
    handoff.claim(SESSION);
    handoff.recordQueued(SESSION, null);
    handoff.transition(SESSION, 'delivered');
    let resolve!: (value: { success: true; data: { state: 'absent' } }) => void;
    statusCall.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = TestBed.inject(SessionAutoHandoffCoordinatorService)[
      'reconcile'
    ](TAB, SESSION, 1);
    patch(TAB, { status: 'streaming' });
    resolve({ success: true, data: { state: 'absent' } });
    await pending;
    expect(handoff.entry(SESSION)?.state).toBe('delivered');
  });

  it('reconciles a delivered turn after polling expires and the stream settles', async () => {
    startAfterTurn([makeTab(TAB)]);
    await run();
    patch(TAB, { status: 'streaming' });
    await run();
    statusCall.mockResolvedValue({ success: true, data: { state: 'absent' } });
    await TestBed.inject(SessionAutoHandoffCoordinatorService)['reconcile'](
      TAB,
      SESSION,
      12,
    );
    const callsBeforeSettlement = statusCall.mock.calls.length;
    patch(TAB, { status: 'loaded' });
    await run();
    expect(statusCall.mock.calls.length).toBeGreaterThan(callsBeforeSettlement);
  });

  it('keeps a visible status error and does not send when status is unavailable', async () => {
    statusCall.mockResolvedValue({
      success: true,
      data: { state: 'unavailable', successorSessionId: null },
    });
    startAfterTurn([makeTab(TAB)]);
    await run();
    expect(send).not.toHaveBeenCalled();
    expect(handoff.entry(SESSION)?.state).toBe('pending');
    expect(handoff.entry(SESSION)?.statusError).toBe(true);
  });

  it('releases a never-sent claim after authoritative absent and retries', async () => {
    statusCall.mockResolvedValue({
      success: true,
      data: { state: 'unavailable' },
    });
    startAfterTurn([makeTab(TAB)]);
    await run();
    expect(handoff.entry(SESSION)?.attempts).toBe(0);
    statusCall.mockResolvedValue({ success: true, data: { state: 'absent' } });
    await TestBed.inject(SessionAutoHandoffCoordinatorService)['reconcile'](
      TAB,
      SESSION,
      1,
    );
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('cleans an unsent pending claim when the confirmed stage falls below handoff', async () => {
    statusCall.mockResolvedValue({
      success: true,
      data: { state: 'unavailable' },
    });
    startAfterTurn([makeTab(TAB)]);
    await run();
    patch(TAB, { sessionBudget: { ...BUDGET, stage: 'tighten' } });
    await run();
    expect(handoff.entry(SESSION)).toBeNull();
  });

  it('keeps one delivered advisory after streaming ends with authoritative absent', async () => {
    startAfterTurn([makeTab(TAB)]);
    await run();
    patch(TAB, { status: 'streaming' });
    await run();
    patch(TAB, { status: 'loaded' });
    await run();
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps one advisory when delivery has already settled and status is absent', async () => {
    startAfterTurn([makeTab(TAB)]);
    await run();
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(['direct', 'queued'] as const)(
    'sends once while a %s delivery has not started streaming, even after polling expires',
    async (delivery) => {
      jest.useFakeTimers();
      try {
        startAfterTurn([
          makeTab(TAB, {
            status: delivery === 'queued' ? 'streaming' : 'loaded',
          }),
        ]);
        const flush = async () => {
          TestBed.tick();
          await jest.advanceTimersByTimeAsync(1);
          TestBed.tick();
        };
        await flush();
        if (delivery === 'queued') {
          patch(TAB, { status: 'loaded' });
          store.settle(queued().clientMessageId, 'delivered');
          await flush();
        }
        for (let step = 0; step < 15; step++) {
          await jest.advanceTimersByTimeAsync(60_000);
          await flush();
        }
        expect(send).toHaveBeenCalledTimes(1);
        expect(handoff.entry(SESSION)?.state).toBe('delivered');
        // Starting late must still wake reconciliation when this turn ends.
        patch(TAB, { status: 'streaming' });
        await flush();
        statusCall.mockResolvedValue({
          success: true,
          data: { state: 'recorded' },
        });
        patch(TAB, { status: 'loaded' });
        await flush();
        await flush();
        expect(send).toHaveBeenCalledTimes(1);
        expect(handoff.entry(SESSION)?.state).toBe('recorded');
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('resumes a claimed deferral after compaction finishes', async () => {
    let resolveStatus!: (value: {
      success: true;
      data: { state: 'absent' };
    }) => void;
    statusCall.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve;
        }),
    );
    startAfterTurn([makeTab(TAB)]);
    TestBed.tick();
    await Promise.resolve();
    compacting.set(true);
    resolveStatus({ success: true, data: { state: 'absent' } });
    await run();
    expect(send).not.toHaveBeenCalled();
    compacting.set(false);
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(['recorded', 'closePending', 'closeCompleted'] as const)(
    'does not resend when status is %s',
    async (state) => {
      statusCall.mockResolvedValue({
        success: true,
        data: { state, successorSessionId: null },
      });
      startAfterTurn([makeTab(TAB)]);
      await run();
      expect(send).not.toHaveBeenCalled();
      expect(handoff.entry(SESSION)?.state).toBe(
        state === 'closeCompleted' ? 'completed' : 'recorded',
      );
    },
  );

  it('reconciles manual delivery and retains deferred status until the predecessor closes', async () => {
    jest.useFakeTimers();
    try {
      start([
        makeTab(TAB, { sessionBudget: { ...BUDGET, autoHandoff: false } }),
      ]);
      statusCall.mockResolvedValue({
        success: true,
        data: {
          state: 'closePending',
          retirementDeferred: 'live-work',
          retirementWorkCount: 2,
        },
      });
      handoff.recordManualDelivery(TAB, SESSION);
      TestBed.tick();
      await jest.advanceTimersByTimeAsync(0);
      expect(handoff.entry(SESSION)).toMatchObject({
        state: 'recorded',
        retirementDeferred: 'live-work',
        retirementWorkCount: 2,
      });

      await jest.advanceTimersByTimeAsync(15 * 60_000);
      statusCall.mockResolvedValue({
        success: true,
        data: { state: 'closeCompleted' },
      });
      await jest.advanceTimersByTimeAsync(60_000);
      expect(handoff.entry(SESSION)?.state).toBe('completed');
      expect(handoff.entry(SESSION)?.retirementDeferred).toBeUndefined();
      expect(send).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('defers until compaction ends', async () => {
    compacting.set(true);
    startAfterTurn([makeTab(TAB)]);
    await run();
    expect(send).not.toHaveBeenCalled();
    compacting.set(false);
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('fails a deferral that remains compacting after ten minutes', async () => {
    jest.useFakeTimers();
    compacting.set(true);
    startAfterTurn([makeTab(TAB)]);
    try {
      TestBed.tick();
      jest.advanceTimersByTime(600_000);
      expect(send).not.toHaveBeenCalled();
      expect(handoff.entry(SESSION)?.state).toBe('failed');
    } finally {
      jest.useRealTimers();
    }
  });

  it('drops a deferred intent when its tab changes session', () => {
    jest.useFakeTimers();
    try {
      compacting.set(true);
      startAfterTurn([makeTab(TAB)]);
      TestBed.tick();
      patch(TAB, { claudeSessionId: OTHER_SESSION, sessionBudget: null });
      TestBed.tick();
      jest.advanceTimersByTime(600_000);
      expect(send).not.toHaveBeenCalled();
      expect(handoff.entry(SESSION)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves one delivered advisory when repeated status checks find no handoff', async () => {
    startAfterTurn([makeTab(TAB)]);
    await run();
    const coordinator = TestBed.inject(SessionAutoHandoffCoordinatorService);
    for (let attempt = 0; attempt < 5; attempt++) {
      await coordinator['reconcile'](TAB, SESSION, 12);
    }
    expect(handoff.entry(SESSION)?.state).toBe('delivered');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('fires for a background workspace partition', async () => {
    startAfterTurn(
      [
        makeTab('shown', {
          claudeSessionId: OTHER_SESSION,
          sessionBudget: null,
        }),
      ],
      [makeTab(TAB)],
    );
    await run();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: TAB,
        content: expect.stringContaining(ADVISORY),
        automatic: true,
      }),
    );
  });

  it('transitions an automatic hand-off to delivered when the advisory settles', async () => {
    startAfterTurn([
      makeTab(TAB, {
        status: 'streaming',
        sessionBudget: { ...BUDGET },
        liveBudgetStage: 'limit',
      }),
    ]);
    await run();
    expect(queued()?.content).toMatch(
      /^Ptah budget monitor requested a handoff/,
    );
    expect(queued()?.phase).toBe('held');
    expect(queued()?.content).toContain(
      'Finish your current task or milestone',
    );
    expect(queued()?.content).toContain('Leave this session open');
    expect(handoff.entry(SESSION)?.queued?.clientMessageId).toBe(
      queued()?.clientMessageId,
    );
    expect(handoff.entry(SESSION)?.state).toBe('pending');
    store.settle(queued().clientMessageId, 'delivered');
    await run();
    expect(handoff.entry(SESSION)?.state).toBe('delivered');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('checks blockers and tracks delivery on the adopted tab', async () => {
    startAfterTurn([makeTab(TAB, { status: 'streaming' })]);
    await run();
    const request = send.mock.calls[0][0];
    request.onAdopted('reopened');
    expect(handoff.entry(SESSION)?.queued?.tabId).toBe('reopened');
    expect(handoff.entry(SESSION)?.attempts).toBe(1);
    const check = jest.spyOn(TestBed.inject(ChatStore), 'isCompactingForTab');
    expect(request.isBlocked()).toBe(false);
    expect(check).toHaveBeenCalledWith('reopened');
    request.onSettled('delivered');
    expect(info).toHaveBeenCalledWith(
      expect.anything(),
      'budget hand-off advisory delivered',
      {
        sessionId: SESSION,
        tabId: 'reopened',
      },
    );
  });

  it('keeps the session cancelled after Stop withdraws its advisory', async () => {
    startAfterTurn([makeTab(TAB, { status: 'streaming' })]);
    await run();
    expect(handoff.entry(SESSION)?.state).toBe('pending');

    send.mock.calls[0][0].onSettled('stopped');
    expect(handoff.entry(SESSION)?.state).toBe('cancelled');
    patch(TAB, {
      status: 'loaded',
      sessionBudget: { ...BUDGET, revision: 13 },
    });
    await run();

    expect(handoff.entry(SESSION)?.state).toBe('cancelled');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not queue a hand-off based only on a live estimate', async () => {
    startAfterTurn([
      makeTab(TAB, {
        status: 'streaming',
        sessionBudget: { ...BUDGET, stage: 'tighten', percent: 72 },
        liveBudgetStage: 'limit',
      }),
    ]);
    await run();
    expect(queued()).toBeUndefined();
    patch(TAB, {
      liveBudgetStage: null,
      sessionBudget: { ...BUDGET, stage: 'tighten', percent: 74, revision: 13 },
    });
    await run();
    expect(withdraw).not.toHaveBeenCalled();
    expect(queued()).toBeUndefined();
    expect(handoff.entry(SESSION)).toBeNull();
    patch(TAB, {
      status: 'loaded',
      sessionBudget: { ...BUDGET, stage: 'handoff', revision: 14 },
    });
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps the queued advisory at handoff and withdraws it below handoff', async () => {
    startAfterTurn([makeTab(TAB, { status: 'streaming' })]);
    await run();
    const ref = {
      tabId: TAB,
      sessionId: SESSION,
      clientMessageId: queued().clientMessageId,
    };

    patch(TAB, {
      sessionBudget: { ...BUDGET, stage: 'handoff', revision: 13 },
    });
    await run();
    expect(withdraw).not.toHaveBeenCalled();
    expect(queued()?.clientMessageId).toBe(ref.clientMessageId);

    patch(TAB, {
      sessionBudget: { ...BUDGET, stage: 'tighten', revision: 14 },
    });
    await run();
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(withdraw).toHaveBeenCalledWith(ref);
    expect(queued()).toBeUndefined();
    expect(handoff.entry(SESSION)).toBeNull();
  });

  it('releases a withdrawn claim so a qualifying session can queue again', async () => {
    startAfterTurn([makeTab(TAB, { status: 'streaming' })]);
    await run();
    store.settle(queued().clientMessageId, 'withdrawn');
    expect(handoff.entry(SESSION)).toBeNull();
    patch(TAB, { sessionBudget: { ...BUDGET, revision: 13 } });
    await run();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps a cancelled claim after withdrawal', async () => {
    startAfterTurn([makeTab(TAB, { status: 'streaming' })]);
    await run();
    handoff.cancel(SESSION);
    store.settle(queued().clientMessageId, 'withdrawn');
    now += 5_001;
    patch(TAB, { sessionBudget: { ...BUDGET, revision: 13 } });
    await run();
    expect(handoff.entry(SESSION)?.state).toBe('cancelled');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('waits for resume and pending permission, then fires', async () => {
    permission.set(true);
    startAfterTurn([makeTab(TAB, { status: 'resuming' })]);
    await run();
    expect(send).not.toHaveBeenCalled();
    patch(TAB, { status: 'loaded' });
    await run();
    expect(send).not.toHaveBeenCalled();
    permission.set(false);
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['setting off', { ...BUDGET, autoHandoff: false }],
    ['tighten', { ...BUDGET, stage: 'tighten' as const, percent: 72 }],
    ['normal', { ...BUDGET, stage: 'normal' as const, percent: 50 }],
  ])('does not fire with %s', async (_label, budget) => {
    startAfterTurn([makeTab(TAB, { sessionBudget: budget })]);
    await run();
    expect(send).not.toHaveBeenCalled();
  });

  it('logs each limit skip reason once per session across evaluations', async () => {
    startAfterTurn([
      makeTab(TAB, { sessionBudget: { ...BUDGET, autoHandoff: false } }),
    ]);
    await run();
    patch(TAB, {
      sessionBudget: { ...BUDGET, autoHandoff: false, revision: 13 },
    });
    await run();
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(
      '[SessionAutoHandoff]',
      'automatic hand-off skipped: auto handoff off',
      { sessionId: SESSION, tabId: TAB },
    );
    patch(TAB, { status: 'resuming', sessionBudget: { ...BUDGET } });
    await run();
    patch(TAB, { sessionBudget: { ...BUDGET, revision: 14 } });
    await run();
    expect(info).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenCalledWith(
      '[SessionAutoHandoff]',
      'automatic hand-off skipped: pending resume',
      { sessionId: SESSION, tabId: TAB },
    );
  });

  it('does not retry a confirmed missing skill', async () => {
    probe.mockResolvedValue('missing');
    startAfterTurn([makeTab(TAB)]);
    await run();
    patch(TAB, { sessionBudget: { ...BUDGET, revision: 13 } });
    await run();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('retries a transient probe failure after its gate', async () => {
    probe.mockResolvedValueOnce('transient');
    startAfterTurn([makeTab(TAB)]);
    await run();
    now += 5_001;
    patch(TAB, { sessionBudget: { ...BUDGET, revision: 13 } });
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed submission available for explicit retry without sending twice', async () => {
    startAfterTurn([makeTab(TAB, { status: 'streaming' })]);
    await run();
    store.settle(queued().clientMessageId, 'failed');
    expect(handoff.entry(SESSION)?.state).toBe('failed');
    now += 5_001;
    patch(TAB, { sessionBudget: { ...BUDGET, revision: 13 } });
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not send into a replaced session after an in-flight probe', async () => {
    const release = holdProbe();
    startAfterTurn([makeTab(TAB)]);
    await run();
    patch(TAB, { claudeSessionId: OTHER_SESSION });
    release();
    await run();
    expect(send).not.toHaveBeenCalled();
    expect(handoff.entry(SESSION)).toBeNull();
  });

  it('still sends if another tab becomes visible during the probe', async () => {
    const release = holdProbe();
    const other = makeTab('shown', {
      claudeSessionId: OTHER_SESSION,
      sessionBudget: null,
    });
    startAfterTurn([other, makeTab(TAB)]);
    await run();
    active.set([makeTab(TAB), other]);
    release();
    await run();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: TAB,
        content: expect.stringContaining(ADVISORY),
        automatic: true,
      }),
    );
  });

  it('does not add a second hand-off after manual wrap-up', async () => {
    handoff.markManualWrapUp(SESSION);
    startAfterTurn([makeTab(TAB)]);
    await run();
    expect(send).not.toHaveBeenCalled();
  });
});
