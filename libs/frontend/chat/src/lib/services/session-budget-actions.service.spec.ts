import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QueuedFollowUpStore } from '@ptah-extension/chat-state';
import type { SessionStatus } from '@ptah-extension/chat-types';
import type { SessionBudgetState } from '@ptah-extension/shared';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import { ActionBannerService } from './action-banner.service';
import { ChatStore } from './chat.store';
import { SessionBudgetActionsService } from './session-budget-actions.service';
import { FollowUpQueueService } from './chat-store/follow-up-queue.service';
import { SessionAutoHandoffService } from './session-auto-handoff.service';
import {
  SESSION_HANDOFF_COMMAND,
  buildHandoffAdvisory,
  buildWrapUpPrompt,
} from './session-handoff-prompts';

/** `autocomplete:commands` result listing the given command names. */
function commandsResult(...names: string[]) {
  return {
    success: true,
    data: {
      commands: names.map((name) => ({
        name,
        description: '',
        scope: 'project',
      })),
    },
  };
}

const SESSION = '11111111-1111-4111-8111-111111111111';
const BUDGET: SessionBudgetState = {
  sessionId: SESSION,
  stage: 'handoff',
  unit: 'tokens',
  measure: 'tokens',
  used: 41_200_000,
  limit: 50_000_000,
  percent: 82.4,
  lowerBound: false,
  revision: 9,
  compactions: 0,
  autoHandoff: false,
};

describe('SessionBudgetActionsService', () => {
  function setup(budget: SessionBudgetState | null = BUDGET) {
    const enqueueAdvisoryMock = jest
      .fn()
      .mockReturnValue({ clientMessageId: 'advisory', tabId: 'tab-abc', sessionId: SESSION });
    const showErrorMock = jest.fn();
    const tab = signal<{
      sessionBudget: SessionBudgetState | null;
      status?: SessionStatus;
      liveBudgetStage?: 'handoff' | 'limit' | null;
    }>({ sessionBudget: budget, status: 'loaded' });
    const tabId = signal<string | null>('tab-abc');
    const compacting = signal(false);
    // Default: the workspace has no `session-handoff` skill.
    const rpcCallMock = jest.fn().mockResolvedValue(commandsResult());
  const withdrawMock = jest.fn().mockImplementation((_queued, onWithdrawn: () => void) => {
    onWithdrawn();
    return true;
  });

    TestBed.configureTestingModule({
      providers: [
        SessionBudgetActionsService,
        { provide: FollowUpQueueService, useValue: {
          withdrawBudgetAdvisory: withdrawMock, enqueueBudgetAdvisory: enqueueAdvisoryMock,
          budgetAdvisoryWait: () => null,
        } },
        {
          provide: ActionBannerService,
          useValue: { showError: showErrorMock },
        },
        {
          provide: ChatStore,
          useValue: { isCompactingForTab: () => compacting() },
        },
        { provide: ClaudeRpcService, useValue: { call: rpcCallMock } },
        {
          provide: VSCodeService,
          useValue: { config: () => ({ workspaceRoot: '/ws/a' }) },
        },
      ],
    });
    const service = TestBed.inject(SessionBudgetActionsService);
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    const autoHandoff = TestBed.inject(SessionAutoHandoffService);
    service.connect({
      activeTab: tab,
      tabId,
      sessionId: signal<string | null>(SESSION),
      bannerVisible: signal(true),
    });
    return {
      service,
      tab,
      tabId,
      compacting,
      enqueueAdvisoryMock,
      showErrorMock,
      rpcCallMock,
      withdrawMock,
      followUpStore,
      autoHandoff,
    };
  }

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('clears a dropped manual compaction intent when the target changes', async () => {
    const { service, tabId, compacting, autoHandoff, enqueueAdvisoryMock } = setup();
    compacting.set(true);
    await service.sendWrapUp();
    expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(true);
    tabId.set(null);
    TestBed.tick();
    expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(false);
    expect(service.wrapUpSent()).toBe(false);
    expect(enqueueAdvisoryMock).not.toHaveBeenCalled();
  });

  it('releases an unsent manual mark on destroy during compaction', async () => {
    const { service, compacting, autoHandoff, enqueueAdvisoryMock } = setup();
    compacting.set(true);
    await service.sendWrapUp();
    expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(true);
    TestBed.resetTestingModule();
    expect(autoHandoff.isManuallyWrappedUp(SESSION)).toBe(false);
    expect(enqueueAdvisoryMock).not.toHaveBeenCalled();
  });

  describe('display stage', () => {
    it('is the authoritative stage while idle', () => {
      const { service } = setup();
      expect(service.displayStage()).toBe('handoff');
    });

    it('takes the higher live stage only while the turn streams', () => {
      const { service, tab } = setup({ ...BUDGET, stage: 'tighten' });
      tab.set({
        sessionBudget: { ...BUDGET, stage: 'tighten' },
        status: 'streaming',
        liveBudgetStage: 'limit',
      });
      expect(service.displayStage()).toBe('limit');

      tab.update((current) => ({ ...current, status: 'loaded' }));
      expect(service.displayStage()).toBe('tighten');
    });

    it('is null without a budget', () => {
      const { service } = setup(null);
      expect(service.displayStage()).toBeNull();
    });
  });

  describe('dismiss', () => {
    it('records the shown stage for the session; a new stage is not dismissed', () => {
      const { service, tab } = setup();
      service.dismiss();
      expect(service.dismissedStage()).toBe('handoff');

      tab.set({
        sessionBudget: { ...BUDGET, stage: 'limit' },
        status: 'loaded',
      });
      expect(service.dismissedStage()).toBe('handoff');
      expect(service.displayStage()).toBe('limit');
    });

    it('is per session', () => {
      const { service, tab } = setup();
      service.dismiss();
      tab.set({
        sessionBudget: { ...BUDGET, sessionId: 'other-session' },
        status: 'loaded',
      });
      expect(service.dismissedStage()).toBeNull();
    });
  });

  describe('automatic hand-off cancellation', () => {
    it('withdraws only its queued follow-up and keeps the session cancelled', async () => {
      const { service, followUpStore, autoHandoff, withdrawMock } = setup();
      const queued = { clientMessageId: 'handoff-1', tabId: 'tab-abc', sessionId: SESSION };
      followUpStore.add({ ...queued, content: '/session-handoff', isCommand: true, phase: 'held' });
      autoHandoff.claim(SESSION);
      autoHandoff.recordQueued(SESSION, queued);

      expect(service.autoHandoffQueued()).toBe(true);
      await service.cancelAutoHandoff();

      expect(withdrawMock).toHaveBeenCalledWith(queued, expect.any(Function));
      expect(autoHandoff.entry(SESSION)?.state).toBe('cancelled');
      expect(service.wrapUpSent()).toBe(false);
    });

    it('allows a manual wrap-up after cancelling the automatic queue', async () => {
      const { service, followUpStore, autoHandoff, enqueueAdvisoryMock } = setup();
      const queued = { clientMessageId: 'handoff-manual', tabId: 'tab-abc', sessionId: SESSION };
      followUpStore.add({ ...queued, content: '/session-handoff', isCommand: true, phase: 'held' });
      autoHandoff.claim(SESSION);
      autoHandoff.recordQueued(SESSION, queued);
      await service.cancelAutoHandoff();
      await service.sendWrapUp();
      expect(enqueueAdvisoryMock).toHaveBeenCalledTimes(1);
      expect(autoHandoff.entry(SESSION)?.state).toBe('cancelled');
    });

    it('preserves delivery when a turn claims the follow-up during Cancel', async () => {
      const { service, followUpStore, autoHandoff, withdrawMock } = setup();
      const queued = { clientMessageId: 'handoff-2', tabId: 'tab-abc', sessionId: SESSION };
      followUpStore.add({ ...queued, content: '/session-handoff', isCommand: true, phase: 'queued' });
      autoHandoff.claim(SESSION);
      autoHandoff.recordQueued(SESSION, queued);
      withdrawMock.mockImplementationOnce(() => {
        autoHandoff.transition(SESSION, 'delivered');
        return false;
      });

      await service.cancelAutoHandoff();

      expect(autoHandoff.entry(SESSION)?.state).toBe('delivered');
      expect(service.autoHandoffQueued()).toBe(false);
      expect(service.wrapUpSent()).toBe(true);
    });
  });

  describe('sendWrapUp', () => {
    it('keeps the button disabled while a queued wrap-up waits, then re-enables it if withdrawn', async () => {
      const { service, enqueueAdvisoryMock, showErrorMock } = setup();
      await service.sendWrapUp();
      expect(service.wrapUpSent()).toBe(true);
      enqueueAdvisoryMock.mock.calls[0][0].onSettled('withdrawn');
      expect(service.wrapUpSent()).toBe(false);
      expect(showErrorMock).toHaveBeenCalledWith(
        'The wrap-up request was withdrawn before it ran.',
        'tab-abc',
      );
    });

    it('sends the wrap-up prompt through the budget advisory queue, once', async () => {
      const { service, enqueueAdvisoryMock } = setup();

      await service.sendWrapUp();
      await service.sendWrapUp();

      expect(enqueueAdvisoryMock).toHaveBeenCalledTimes(1);
      expect(enqueueAdvisoryMock).toHaveBeenCalledWith(
        expect.objectContaining({ content: buildWrapUpPrompt(BUDGET), tabId: 'tab-abc', automatic: false }),
      );
      expect(service.wrapUpSent()).toBe(true);
    });

    it('fills in the formatted usage figure', () => {
      const prompt = buildWrapUpPrompt(BUDGET);
      expect(prompt.split('\n')[0]).toBe(
        'Ptah budget monitor requested a handoff when this session reached 41.2M tokens (82.4% of its 50.0M-token budget).',
      );
      expect(prompt).toContain('`HANDOFF.md`');
      expect(prompt).not.toContain('{used}');
    });

    it('waits for SDK work and records transferable work and wakeups', () => {
      const prompt = buildWrapUpPrompt(BUDGET);
      expect(prompt).toContain('Let foreground and background subagents and shell tasks finish');
      expect(prompt).toContain('Record running CLI lanes and child sessions with their IDs');
      expect(prompt).toContain('Record any scheduled wakeup');
      expect(prompt).toContain('Leave this session open if the transfer of running work cannot be verified');
    });

    it('reads a cost budget as an amount', () => {
      const prompt = buildWrapUpPrompt({
        ...BUDGET,
        unit: 'cost',
        measure: 'cost',
        used: 8.96,
        limit: 10,
        percent: 89.6,
      });
      expect(prompt.split('\n')[0]).toBe(
        'Ptah budget monitor requested a handoff when this session reached $8.96 (89.6% of its $10 budget).',
      );
    });

    it('re-enables the button when the send is not accepted', async () => {
      const { service, enqueueAdvisoryMock, showErrorMock } = setup();
      enqueueAdvisoryMock.mockReturnValueOnce(null);

      await service.sendWrapUp();

      expect(service.wrapUpSent()).toBe(false);
      // The send path already reports its own failure in the transcript.
      expect(showErrorMock).not.toHaveBeenCalled();
    });

    it('re-enables the button and reports a thrown send', async () => {
      const { service, enqueueAdvisoryMock, showErrorMock } = setup();
      enqueueAdvisoryMock.mockImplementationOnce(() => { throw new Error('boom'); });

      await service.sendWrapUp();

      expect(service.wrapUpSent()).toBe(false);
      expect(showErrorMock).toHaveBeenCalledWith(
        'Could not send the wrap-up request: boom',
        'tab-abc',
      );
    });

    it('sends nothing without a tab or a budget', async () => {
      const { service, tabId, enqueueAdvisoryMock } = setup();
      tabId.set(null);
      await service.sendWrapUp();
      expect(enqueueAdvisoryMock).not.toHaveBeenCalled();
    });
  });

  describe('sendWrapUp with the session-handoff skill (TASK_2026_655)', () => {
    it('builds an ordinary advisory with the usage figure', () => {
      expect(SESSION_HANDOFF_COMMAND).toBe('/session-handoff');
      expect(buildHandoffAdvisory(BUDGET).split('\n')[0]).toBe(
        'Ptah budget monitor requested a handoff when this session reached 41.2M tokens (82.4% of its 50.0M-token budget).',
      );
    });

    it('probes the workspace commands and queues the advisory once when the skill exists', async () => {
      const { service, enqueueAdvisoryMock, rpcCallMock } = setup();
      rpcCallMock.mockResolvedValue(
        commandsResult('session-handoff-notes', 'session-handoff'),
      );

      await service.sendWrapUp();
      await service.sendWrapUp();

      expect(rpcCallMock).toHaveBeenCalledTimes(1);
      expect(rpcCallMock).toHaveBeenCalledWith('autocomplete:commands', {
        query: 'session-handoff',
        maxResults: 10,
        workspaceRoot: '/ws/a',
      });
      expect(enqueueAdvisoryMock).toHaveBeenCalledTimes(1);
      expect(enqueueAdvisoryMock).toHaveBeenCalledWith(
        expect.objectContaining({ content: buildHandoffAdvisory(BUDGET), tabId: 'tab-abc', automatic: false }),
      );
      expect(service.wrapUpSent()).toBe(true);
    });

    it('sends the inline prompt when only a similarly named command exists', async () => {
      const { service, enqueueAdvisoryMock, rpcCallMock } = setup();
      rpcCallMock.mockResolvedValue(commandsResult('session-handoff-notes'));

      await service.sendWrapUp();

      expect(enqueueAdvisoryMock).toHaveBeenCalledWith(
        expect.objectContaining({ content: buildWrapUpPrompt(BUDGET), tabId: 'tab-abc', automatic: false }),
      );
    });

    it('sends the inline prompt when the probe fails', async () => {
      const { service, enqueueAdvisoryMock, rpcCallMock } = setup();
      rpcCallMock.mockResolvedValue({ success: false, error: 'nope' });

      await service.sendWrapUp();

      expect(enqueueAdvisoryMock).toHaveBeenCalledWith(
        expect.objectContaining({ content: buildWrapUpPrompt(BUDGET), tabId: 'tab-abc', automatic: false }),
      );
    });

    it('sends the inline prompt when the probe throws, without an error banner', async () => {
      const { service, enqueueAdvisoryMock, rpcCallMock, showErrorMock } =
        setup();
      rpcCallMock.mockRejectedValue(new Error('timeout'));

      await service.sendWrapUp();

      expect(enqueueAdvisoryMock).toHaveBeenCalledTimes(1);
      expect(enqueueAdvisoryMock).toHaveBeenCalledWith(
        expect.objectContaining({ content: buildWrapUpPrompt(BUDGET), tabId: 'tab-abc', automatic: false }),
      );
      expect(showErrorMock).not.toHaveBeenCalled();
      expect(service.wrapUpSent()).toBe(true);
    });

    it('a second click while the probe is in flight sends nothing more', async () => {
      const { service, enqueueAdvisoryMock, rpcCallMock } = setup();
      let resolveProbe!: (value: unknown) => void;
      rpcCallMock.mockReturnValue(
        new Promise((resolve) => {
          resolveProbe = resolve;
        }),
      );

      const first = service.sendWrapUp();
      // The button is already disabled while the probe runs.
      expect(service.wrapUpSent()).toBe(true);
      await service.sendWrapUp();
      resolveProbe(commandsResult('session-handoff'));
      await first;

      expect(rpcCallMock).toHaveBeenCalledTimes(1);
      expect(enqueueAdvisoryMock).toHaveBeenCalledTimes(1);
      expect(enqueueAdvisoryMock).toHaveBeenCalledWith(
        expect.objectContaining({ content: buildHandoffAdvisory(BUDGET), tabId: 'tab-abc', automatic: false }),
      );
    });

    it('re-enables the button when the advisory is not accepted', async () => {
      const { service, enqueueAdvisoryMock, rpcCallMock } = setup();
      rpcCallMock.mockResolvedValue(commandsResult('session-handoff'));
      enqueueAdvisoryMock.mockReturnValueOnce(null);

      await service.sendWrapUp();

      expect(service.wrapUpSent()).toBe(false);
    });
  });
});
