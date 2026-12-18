/** Manual wrap-up tracks its queued follow-up by identity and outcome. */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QueuedFollowUpStore } from '@ptah-extension/chat-state';
import type { SessionBudgetState } from '@ptah-extension/shared';
import { ActionBannerService } from './action-banner.service';
import { ChatStore } from './chat.store';
import { FollowUpQueueService, rememberPendingManualWrapUp } from './chat-store/follow-up-queue.service';
import { SessionAutoHandoffService } from './session-auto-handoff.service';
import { SessionBudgetActionsService } from './session-budget-actions.service';
import { SessionHandoffSkillService } from './session-handoff-skill.service';

const TAB = 'tab-1';
const SESSION = '11111111-1111-4111-8111-111111111111';
const BUDGET: SessionBudgetState = {
  sessionId: SESSION, stage: 'handoff', unit: 'tokens', measure: 'tokens',
  used: 41_200_000, limit: 50_000_000, percent: 82.4, lowerBound: false,
  revision: 9, compactions: 0, autoHandoff: false,
};

describe('SessionBudgetActionsService manual wrap-up', () => {
  let service: SessionBudgetActionsService;
  let autoHandoff: SessionAutoHandoffService;
  let store: QueuedFollowUpStore;
  let send: jest.Mock;
  let showError: jest.Mock;
  let withdraw: jest.Mock;

  beforeEach(() => {
    showError = jest.fn();
    send = jest.fn().mockReturnValue({ clientMessageId: 'advisory', tabId: TAB, sessionId: SESSION });
    withdraw = jest.fn(() => {
      send.mock.calls[0][0].onSettled('withdrawn');
      return true;
    });
    TestBed.configureTestingModule({ providers: [
      SessionBudgetActionsService, SessionAutoHandoffService, QueuedFollowUpStore,
      { provide: FollowUpQueueService, useValue: {
        enqueueBudgetAdvisory: send, budgetAdvisoryWait: () => null, withdrawManualBudgetAdvisory: withdraw,
      } },
      { provide: SessionHandoffSkillService, useValue: { probe: jest.fn().mockResolvedValue('available') } },
      { provide: ActionBannerService, useValue: { showError } },
      { provide: ChatStore, useValue: { isCompactingForTab: () => false } },
    ] });
    store = TestBed.inject(QueuedFollowUpStore);
    service = TestBed.inject(SessionBudgetActionsService);
    autoHandoff = TestBed.inject(SessionAutoHandoffService);
    service.connect({
      activeTab: signal({ sessionBudget: BUDGET, status: 'streaming' as const }),
      tabId: signal<string | null>(TAB), sessionId: signal<string | null>(SESSION),
      bannerVisible: signal(true),
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  it('shows the notice for a manual request lost on reload', () => {
    rememberPendingManualWrapUp(SESSION, true);
    TestBed.tick();
    expect(service.handoffNotice()).toBe('The wrap-up request was not sent before reload.');
    expect(service.wrapUpSent()).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('withdraws the pending manual request', async () => {
    await service.sendWrapUp();
    service.cancelManualWrapUp();
    expect(withdraw).toHaveBeenCalledWith(SESSION);
    expect(service.wrapUpSent()).toBe(false);
  });

  it('shows why the predecessor is still open after manual delivery', async () => {
    await service.sendWrapUp();
    send.mock.calls[0][0].onSettled('delivered');
    autoHandoff.transition(SESSION, 'recorded', false, {
      retirementDeferred: 'live-work', retirementWorkCount: 2,
    });
    expect(service.handoffNotice()).toBe('Previous session stays open until 2 tasks finish');
  });

  it('queues the advisory separately from existing text and marks the session', async () => {
    store.add({ clientMessageId: 'text-1', tabId: TAB, sessionId: SESSION,
      content: 'Please check tests', isCommand: false, phase: 'queued' });
    await service.sendWrapUp();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      tabId: TAB,
      content: expect.stringContaining(
        'Ptah budget monitor requested a handoff when this session reached 41.2M tokens (82.4% of its 50.0M-token budget).',
      ),
      automatic: false,
    }));
    expect(store.forView(TAB, SESSION).map((entry) => entry.content)).toEqual([
      'Please check tests',
    ]);
    expect(service.wrapUpSent()).toBe(true);
    expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(true);
    expect(showError).not.toHaveBeenCalled();
  });

  it('keeps a delivered queued wrap-up marked without another send', async () => {
    await service.sendWrapUp();
    send.mock.calls[0][0].onSettled('delivered');
    expect(store.forView(TAB, SESSION)).toEqual([]);
    expect(service.wrapUpSent()).toBe(true);
    await service.sendWrapUp();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(['withdrawn', 'failed'] as const)(
    're-enables the button when the queued wrap-up is %s', async (outcome) => {
      await service.sendWrapUp();
      send.mock.calls[0][0].onSettled(outcome);
      expect(service.wrapUpSent()).toBe(false);
      expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(outcome === 'failed');
      expect(showError).toHaveBeenCalledWith(
        outcome === 'failed'
          ? 'Could not confirm the wrap-up request. Check the transcript before retrying.'
          : 'The wrap-up request was withdrawn before it ran.',
        TAB,
      );
    },
  );

  it('clears the mark after a failed send so the automatic trigger may claim', async () => {
    send.mockReturnValueOnce(null);
    await service.sendWrapUp();
    expect(service.wrapUpSent()).toBe(false);
    expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(false);
    expect(autoHandoff.claim(SESSION)).toBe(true);
  });

  it('keeps a queued wrap-up marked', async () => {
    await service.sendWrapUp();
    expect(store.forView(TAB, SESSION)).toEqual([]);
    expect(service.wrapUpSent()).toBe(true);
    expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(true);
  });

  it('does not send into a different tab after the skill probe resolves', async () => {
    let finishProbe!: (value: 'available') => void;
    jest.spyOn(TestBed.inject(SessionHandoffSkillService), 'probe').mockImplementationOnce(
      () => new Promise((resolve) => { finishProbe = resolve; }),
    );
    const shownTabId = signal<string | null>(TAB);
    service.connect({ activeTab: signal({ sessionBudget: BUDGET, status: 'streaming' as const }),
      tabId: shownTabId, sessionId: signal<string | null>(SESSION), bannerVisible: signal(true) });
    const pending = service.sendWrapUp();
    shownTabId.set('another-tab');
    finishProbe('available');
    await pending;
    expect(send).not.toHaveBeenCalled();
    expect(service.wrapUpSent()).toBe(false);
    expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(false);
  });

  it('uses the inline prompt when the skill is unavailable', async () => {
    jest.spyOn(TestBed.inject(SessionHandoffSkillService), 'probe').mockResolvedValueOnce('missing');
    await service.sendWrapUp();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: TAB, content: expect.stringContaining('If the session-handoff skill is unavailable') }),
    );
    expect(store.forView(TAB, SESSION)).toEqual([]);
  });
});
