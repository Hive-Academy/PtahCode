/** Banner projection and cancellation of a queued automatic hand-off. */
import { Injector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QueuedFollowUpStore } from '@ptah-extension/chat-state';
import type { SessionBudgetState } from '@ptah-extension/shared';
import { ActionBannerService } from './action-banner.service';
import { ChatStore } from './chat.store';
import { FollowUpQueueService } from './chat-store/follow-up-queue.service';
import { SessionAutoHandoffService } from './session-auto-handoff.service';
import { SessionBudgetActionsService } from './session-budget-actions.service';
import { SessionHandoffSkillService } from './session-handoff-skill.service';

const TAB = 'tab-1';
const SESSION = '11111111-1111-4111-8111-111111111111';
const COMMAND =
  '/session-handoff Ptah budget monitor requested a handoff when this session reached 50.0M tokens (100% of its 50.0M-token budget).';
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

describe('SessionBudgetActionsService automatic hand-off', () => {
  let service: SessionBudgetActionsService;
  let autoHandoff: SessionAutoHandoffService;
  let store: QueuedFollowUpStore;
  let withdraw: jest.Mock;
  let enqueue: jest.Mock;
  const ref = { clientMessageId: 'auto-1', tabId: TAB, sessionId: SESSION };

  const connect = (target: SessionBudgetActionsService) =>
    target.connect({
      activeTab: signal({
        sessionBudget: BUDGET,
        status: 'streaming' as const,
      }),
      tabId: signal<string | null>(TAB),
      sessionId: signal<string | null>(SESSION),
      bannerVisible: signal(true),
    });
  const queue = (id = ref.clientMessageId, content = COMMAND) => {
    store.add({
      clientMessageId: id,
      tabId: TAB,
      sessionId: SESSION,
      content,
      isCommand: content.startsWith('/'),
      phase: 'held',
    });
    return { clientMessageId: id, tabId: TAB, sessionId: SESSION };
  };
  const seed = () => {
    expect(autoHandoff.claim(SESSION)).toBe(true);
    autoHandoff.recordQueued(SESSION, queue());
  };

  beforeEach(() => {
    withdraw = jest
      .fn()
      .mockImplementation((queued, onWithdrawn: () => void) => {
        if (!store.get(queued.clientMessageId)) return false;
        onWithdrawn();
        store.settle(queued.clientMessageId, 'withdrawn');
        return true;
      });
    enqueue = jest.fn().mockReturnValue(ref);
    TestBed.configureTestingModule({
      providers: [
        SessionBudgetActionsService,
        SessionAutoHandoffService,
        QueuedFollowUpStore,
        {
          provide: FollowUpQueueService,
          useValue: {
            prepareBudgetAdvisoryRetry: jest.fn(),
            withdrawBudgetAdvisory: withdraw,
            enqueueBudgetAdvisory: enqueue,
            budgetAdvisoryWait: () => null,
          },
        },
        { provide: ChatStore, useValue: { isCompactingForTab: () => false } },
        { provide: SessionHandoffSkillService, useValue: { probe: jest.fn() } },
        { provide: ActionBannerService, useValue: { showError: jest.fn() } },
      ],
    });
    service = TestBed.inject(SessionBudgetActionsService);
    autoHandoff = TestBed.inject(SessionAutoHandoffService);
    store = TestBed.inject(QueuedFollowUpStore);
    connect(service);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('keeps the failed claim until Retry confirms the original advisory is clear', async () => {
    seed();
    autoHandoff.adoptQueued(SESSION, 'original-owner');
    autoHandoff.transition(SESSION, 'failed');
    const prepare = TestBed.inject(FollowUpQueueService)
      .prepareBudgetAdvisoryRetry as jest.Mock;
    prepare.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await service.retryHandoff();
    expect(prepare).toHaveBeenCalledWith(
      SESSION,
      'original-owner',
      ref.clientMessageId,
    );
    expect(autoHandoff.entry(SESSION)?.state).toBe('failed');
    expect(enqueue).not.toHaveBeenCalled();
    await service.retryHandoff();
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('projects one pending hand-off in every view and clears on delivery', () => {
    const second = Injector.create({
      providers: [SessionBudgetActionsService],
      parent: TestBed.inject(Injector),
    }).get(SessionBudgetActionsService);
    connect(second);
    seed();
    expect(store.forView(TAB, SESSION).map((entry) => entry.content)).toEqual([
      COMMAND,
    ]);
    expect(service.autoHandoffQueued()).toBe(true);
    expect(second.autoHandoffQueued()).toBe(true);
    expect(service.wrapUpSent()).toBe(true);
    store.settle(ref.clientMessageId, 'delivered');
    autoHandoff.transition(SESSION, 'delivered');
    expect(service.autoHandoffQueued()).toBe(false);
    expect(second.autoHandoffQueued()).toBe(false);
    expect(service.wrapUpSent()).toBe(true);
    expect(autoHandoff.claim(SESSION)).toBe(false);
  });

  it('keeps wrap-up disabled after a direct automatic hand-off', () => {
    expect(autoHandoff.claim(SESSION)).toBe(true);
    autoHandoff.recordQueued(SESSION, null);
    expect(service.autoHandoffQueued()).toBe(false);
    expect(service.wrapUpSent()).toBe(true);
  });

  it('allows manual wrap-up after an unsent unavailable automatic claim', async () => {
    expect(autoHandoff.claim(SESSION)).toBe(true);
    autoHandoff.transition(SESSION, 'pending', true);
    expect(service.wrapUpSent()).toBe(false);
    const probe = TestBed.inject(SessionHandoffSkillService).probe as jest.Mock;
    probe.mockResolvedValue('available');
    await service.sendWrapUp();
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ automatic: false, tabId: TAB }),
    );
    expect(enqueue.mock.calls[0][0].content).toMatch(/^Ptah budget monitor/);
    expect(enqueue.mock.calls[0][0].content).toContain(
      'Finish your current task or milestone',
    );
    expect(autoHandoff.entry(SESSION)).toBeNull();
    expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(true);
  });

  it('Cancel withdraws only the automatic item without restoring it', async () => {
    seed();
    const user = queue('user-1', COMMAND);
    const onSettled = jest.fn(() => {
      autoHandoff.release(SESSION);
      expect(autoHandoff.claim(SESSION)).toBe(false);
    });
    store.onSettled(ref.clientMessageId, onSettled);
    await service.cancelAutoHandoff();
    expect(withdraw).toHaveBeenCalledWith(ref, expect.any(Function));
    expect(onSettled).toHaveBeenCalledWith('withdrawn', 'never-admitted');
    expect(store.get(ref.clientMessageId)).toBeNull();
    expect(store.get(user.clientMessageId)?.content).toBe(COMMAND);
    expect(service.autoHandoffQueued()).toBe(false);
    expect(service.wrapUpSent()).toBe(false);
    expect(autoHandoff.entry(SESSION)?.state).toBe('cancelled');
    expect(autoHandoff.claim(SESSION)).toBe(false);
  });

  it('Cancel keeps unrelated queued text and shows no error', async () => {
    seed();
    queue('text-1', 'also check tests');
    await service.cancelAutoHandoff();
    expect(store.forView(TAB, SESSION).map((entry) => entry.content)).toEqual([
      'also check tests',
    ]);
    expect(
      TestBed.inject(ActionBannerService).showError,
    ).not.toHaveBeenCalled();
  });

  it('keeps the pending state when cancellation races submission', async () => {
    seed();
    withdraw.mockReturnValueOnce(false);
    await service.cancelAutoHandoff();
    expect(autoHandoff.entry(SESSION)?.state).toBe('pending');
    expect(service.autoHandoffQueued()).toBe(true);
    expect(service.wrapUpSent()).toBe(true);
  });

  it('keeps Cancel visible until the backend confirms the queued withdrawal', async () => {
    seed();
    let confirm!: (withdrawn: boolean) => void;
    withdraw.mockImplementationOnce(
      (_queued, onWithdrawn: () => void) =>
        new Promise<boolean>((resolve) => {
          confirm = (withdrawn) => {
            if (withdrawn) onWithdrawn();
            resolve(withdrawn);
          };
        }),
    );

    const cancellation = service.cancelAutoHandoff();
    expect(service.autoHandoffQueued()).toBe(true);
    confirm(true);
    await cancellation;
    expect(autoHandoff.entry(SESSION)?.state).toBe('cancelled');
    expect(service.autoHandoffQueued()).toBe(false);
  });

  // The callers (coordinator, source closer) gate the automatic trigger on
  // isManuallyWrappedUp; claim() itself only tracks the fired entry.
  it('a manual wrap-up marks the session until its failure clears the mark', () => {
    autoHandoff.markManualWrapUp(SESSION);
    expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(true);
    autoHandoff.clearManualWrapUp(SESSION);
    expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(false);
    expect(autoHandoff.claim(SESSION)).toBe(true);
  });
});
