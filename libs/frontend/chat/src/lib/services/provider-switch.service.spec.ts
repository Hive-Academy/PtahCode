/**
 * ProviderSwitchService specs: the launch is a mocked `tryCompact`, because
 * `provider-carry-over.service.spec.ts` covers it. The provider change is a
 * stub of `ProvidersSettingsStateService`, the path Settings uses.
 */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  QueuedFollowUpStore,
  TabManagerService,
} from '@ptah-extension/chat-state';
import {
  ClaudeRpcService,
  ProvidersSettingsStateService,
} from '@ptah-extension/core';
import { rpcError, rpcSuccess } from '@ptah-extension/core/testing';
import {
  createExecutionChatMessage,
  type SessionId,
} from '@ptah-extension/shared';
import { ActionBannerService } from './action-banner.service';
import { BACKGROUND_WORK_TEXT } from './chat-store/background-work';
import { PromptDeliveryStore } from './prompt-delivery.store';
import {
  CARRY_OVER_BUSY_TEXT,
  CARRY_OVER_IN_FLIGHT_TEXT,
  CARRY_OVER_START_FAILED_TEXT,
  ProviderCarryOverService,
  type CarryOverCompactOrigin,
  type CarryOverCompactResult,
} from './provider-carry-over.service';
import {
  PROVIDER_SWITCH_CANNOT_MOVE_TEXT,
  PROVIDER_SWITCH_CHAT_BUSY_TEXT,
  PROVIDER_SWITCH_OTHER_WORKSPACE_TEXT,
  PROVIDER_SWITCH_SAVING_TEXT,
  PROVIDER_SWITCH_SOURCE_CHECK_FAILED_TEXT,
  ProviderSwitchService,
  providerChangeFailedText,
  providerChangeUnconfirmedText,
  providerChangedInPlaceText,
  providerChangedLaunchFailedText,
  providerSwitchCheckFailedText,
  providerSwitchNotEligibleText,
} from './provider-switch.service';

const OLD = '11111111-1111-4111-8111-111111111111' as SessionId;
const TAB = 'tab-1';
const CHAT = { tabId: TAB, sessionId: OLD, workspacePath: '/w', name: 'Old' };
const LIMIT_KEY = 'tab-1|limit|s|u1';
const CLAUDE = { providerId: 'anthropic', providerName: 'Claude API' };
const CODEX = { providerId: 'openai-codex', providerName: 'Codex' };

describe('ProviderSwitchService', () => {
  let service: ProviderSwitchService;
  let tab: Record<string, unknown> | null;
  let pending: boolean;
  let queued: boolean;
  let workspace: string | null;
  const switching = new Set<string>();
  const tryCompact = jest.fn<
    Promise<CarryOverCompactResult>,
    [CarryOverCompactOrigin]
  >();
  const activateConnection = jest.fn();
  const call = jest.fn();
  const showInfo = jest.fn();
  const commit = signal({ status: 'saved' });
  const settings = {
    connections: signal<unknown>({ status: 'ready', data: [] }),
    route: signal<unknown>({ status: 'ready', data: null }),
    scopes: signal({ status: 'ready' }),
    mainSources: signal({
      status: 'ready',
      data: {
        model: { key: 'model', scope: 'workspace' },
        effort: { key: 'effort' },
      },
    }),
    writeScopes: jest.fn(() => ['workspace', 'global']),
    reviewContext: jest.fn(() => ({ scopeKey: 'w', activePath: '/w' })),
    open: jest.fn().mockResolvedValue(undefined),
    activateConnection,
    commit,
  };

  beforeEach(() => {
    pending = false;
    queued = false;
    workspace = '/w';
    switching.clear();
    localStorage.clear();
    tab = {
      id: TAB,
      claudeSessionId: OLD,
      status: 'loaded',
      streamingState: null,
      messages: [
        createExecutionChatMessage({
          id: 'u1',
          role: 'user',
          rawContent: 'question',
        }),
      ],
    };
    tryCompact.mockReset().mockResolvedValue({ success: true });
    activateConnection
      .mockReset()
      .mockResolvedValue({ started: true, selectionReread: 'ok' });
    showInfo.mockReset();
    settings.open.mockReset().mockResolvedValue(undefined);
    call
      .mockReset()
      .mockResolvedValue(
        rpcSuccess({ eligible: true, providerId: 'x', providerName: 'X' }),
      );
    commit.set({ status: 'saved' });
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: ProviderCarryOverService,
          useValue: {
            tryCompact,
            isPending: () => pending,
            setSwitching: (id: string, active: boolean) =>
              active ? switching.add(id) : switching.delete(id),
          },
        },
        {
          provide: TabManagerService,
          useValue: {
            get activeWorkspacePath() {
              return workspace;
            },
            findTabByIdAcrossWorkspaces: (id: string) =>
              tab && id === TAB ? { tab, workspacePath: '/w' } : null,
            isTabStreaming: () => false,
          },
        },
        {
          provide: QueuedFollowUpStore,
          useValue: { hasPendingForView: () => queued },
        },
        { provide: ProvidersSettingsStateService, useValue: settings },
        { provide: ActionBannerService, useValue: { showInfo } },
      ],
    });
    service = TestBed.inject(ProviderSwitchService);
  });

  const failure = () => {
    const shown = (tab ?? { id: TAB, claudeSessionId: OLD }) as never;
    return (
      service.failureFor(shown, 'changed') ?? service.failureFor(shown, 'limit')
    );
  };
  const failureText = () => failure()?.text ?? null;

  describe('continueOnActive', () => {
    it('launches once through tryCompact, however often it is clicked', async () => {
      const first = service.continueOnActive(CHAT, CODEX);
      const second = service.continueOnActive(CHAT, CODEX);
      expect(service.runFor(TAB)?.stage).toBe('starting');
      await Promise.all([first, second]);
      expect(tryCompact).toHaveBeenCalledTimes(1);
      expect(tryCompact).toHaveBeenCalledWith(expect.objectContaining(CHAT));
      expect(activateConnection).not.toHaveBeenCalled();
      expect(service.runFor(TAB)).toBeNull();
      expect(failureText()).toBeNull();
    });

    it('refuses while a carry-over already holds the tab', async () => {
      pending = true;
      await service.continueOnActive(CHAT, CODEX);
      expect(tryCompact).not.toHaveBeenCalled();
    });

    it.each([
      ['a queued follow-up', () => (queued = true)],
      ['a running turn', () => (tab = { ...tab, status: 'streaming' })],
      [
        'a background agent',
        () =>
          (tab = {
            ...tab,
            pendingBackgroundTasks: [{ id: 't', type: 'subagent' }],
          }),
      ],
      [
        'another chat in the tab',
        () => (tab = { ...tab, claudeSessionId: 'x' }),
      ],
    ])('launches nothing with %s', async (_label, arrange) => {
      arrange();
      await service.continueOnActive(CHAT, CODEX);
      expect(tryCompact).not.toHaveBeenCalled();
      // A tab that shows another chat has nothing to explain.
      expect(failureText()).toBe(
        tab?.['claudeSessionId'] !== OLD
          ? null
          : tab['pendingBackgroundTasks']
            ? BACKGROUND_WORK_TEXT
            : PROVIDER_SWITCH_CHAT_BUSY_TEXT,
      );
    });

    it('withdraws when a message is queued during the check', async () => {
      tryCompact.mockImplementation(async (origin) => {
        queued = true;
        return origin.canLaunch?.() ? { success: true } : 'busy';
      });
      await service.continueOnActive(CHAT, CODEX);
      expect(failureText()).toBe(PROVIDER_SWITCH_CHAT_BUSY_TEXT);
    });

    it.each<[string, CarryOverCompactResult, string | null]>([
      ['busy', 'busy', CARRY_OVER_IN_FLIGHT_TEXT],
      ['check-failed', 'check-failed', providerSwitchCheckFailedText('Codex')],
      ['not-eligible', 'not-eligible', providerSwitchNotEligibleText('Codex')],
      ['host text', { success: false, error: 'host text' }, 'host text'],
      [
        'the /compact busy text',
        { success: false, error: CARRY_OVER_BUSY_TEXT },
        CARRY_OVER_IN_FLIGHT_TEXT,
      ],
      ['no text', { success: false }, CARRY_OVER_START_FAILED_TEXT],
      [
        'an error shown elsewhere',
        { success: false, errorAlreadyShown: true },
        null,
      ],
    ])(
      'shows the failure for %s and allows a retry',
      async (_l, result, text) => {
        tryCompact.mockResolvedValueOnce(result);
        await service.continueOnActive(CHAT, CODEX);
        expect(failureText()).toBe(text);
        await service.continueOnActive(CHAT, CODEX);
        expect(tryCompact).toHaveBeenCalledTimes(2);
        expect(failureText()).toBeNull();
      },
    );

    it('releases the tab when the launch throws', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation();
      tryCompact.mockRejectedValueOnce(new Error('transport'));
      await service.continueOnActive(CHAT, CODEX);
      expect(service.runFor(TAB)).toBeNull();
      expect(failureText()).toBe(CARRY_OVER_START_FAILED_TEXT);
      warn.mockRestore();
    });
  });

  describe('changeProviderAndContinue', () => {
    it('changes the provider first, then launches with the turns read before it', async () => {
      activateConnection.mockImplementation(async () => {
        expect(service.runFor(TAB)?.stage).toBe('changing');
        expect(tryCompact).not.toHaveBeenCalled();
        tab = { ...tab, messages: [] };
        return { started: true, selectionReread: 'ok' };
      });
      await service.changeProviderAndContinue(CHAT, CODEX, CLAUDE, LIMIT_KEY);
      expect(activateConnection).toHaveBeenCalledWith(
        'openai-codex',
        'workspace',
        { scopeKey: 'w', activePath: '/w' },
      );
      expect(tryCompact.mock.calls[0][0].visibleTurns).toEqual([
        { role: 'user', text: 'question' },
      ]);
    });

    it.each([
      ['failed', providerChangeFailedText('Codex')],
      ['blocked', providerChangeFailedText('Codex')],
      ['partial', providerChangeFailedText('Codex')],
      ['unconfirmed', providerChangeUnconfirmedText('Codex')],
    ])('launches nothing when the change is %s', async (status, text) => {
      commit.set({ status });
      await service.changeProviderAndContinue(CHAT, CODEX, CLAUDE, LIMIT_KEY);
      expect(tryCompact).not.toHaveBeenCalled();
      expect(failureText()).toBe(text);
      expect(service.runFor(TAB)).toBeNull();
    });

    it('launches nothing while another settings change is saved', async () => {
      activateConnection.mockResolvedValue({
        started: false,
        selectionReread: 'not-run',
      });
      await service.changeProviderAndContinue(CHAT, CODEX, CLAUDE, LIMIT_KEY);
      expect(tryCompact).not.toHaveBeenCalled();
      expect(failureText()).toBe(PROVIDER_SWITCH_SAVING_TEXT);
    });

    it('does not launch when a message was queued during the change', async () => {
      activateConnection.mockImplementation(async () => {
        queued = true;
        return { started: true, selectionReread: 'ok' };
      });
      await service.changeProviderAndContinue(CHAT, CODEX, CLAUDE, LIMIT_KEY);
      expect(tryCompact).not.toHaveBeenCalled();
      expect(failureText()).toBe(
        providerChangedLaunchFailedText(
          'Codex',
          'Claude API',
          PROVIDER_SWITCH_CHAT_BUSY_TEXT,
        ),
      );
    });

    const change = () =>
      service.changeProviderAndContinue(CHAT, CODEX, CLAUDE, LIMIT_KEY);

    it('asks about the old chat alone before it changes anything', async () => {
      call.mockImplementation(async () => {
        expect(service.runFor(TAB)?.stage).toBe('checking');
        expect(activateConnection).not.toHaveBeenCalled();
        return rpcSuccess({
          eligible: true,
          providerId: 'x',
          providerName: 'X',
        });
      });
      await change();
      expect(call).toHaveBeenCalledWith(
        'chat:carry-over-check',
        { sessionId: OLD, workspacePath: '/w', sourceOnly: true },
        { timeout: 5_000 },
      );
      expect(activateConnection).toHaveBeenCalledTimes(1);
      expect(service.isDismissed(LIMIT_KEY)).toBe(false);
    });

    it.each<[string, () => Promise<unknown>, string]>([
      [
        'is not eligible',
        async () => rpcSuccess({ eligible: false }),
        PROVIDER_SWITCH_CANNOT_MOVE_TEXT,
      ],
      [
        'cannot be checked',
        async () => rpcError('RPC timeout'),
        PROVIDER_SWITCH_SOURCE_CHECK_FAILED_TEXT,
      ],
      [
        'cannot be checked (throw)',
        () => Promise.reject(new Error('transport')),
        PROVIDER_SWITCH_SOURCE_CHECK_FAILED_TEXT,
      ],
    ])('changes nothing when the chat %s', async (_label, answer, text) => {
      const warn = jest.spyOn(console, 'warn').mockImplementation();
      call.mockImplementation(answer);
      await change();
      expect(activateConnection).not.toHaveBeenCalled();
      expect(tryCompact).not.toHaveBeenCalled();
      expect(failureText()).toBe(text);
      warn.mockRestore();
    });

    it('changes nothing when a message is queued during the check', async () => {
      call.mockImplementation(async () => {
        queued = true;
        return rpcSuccess({
          eligible: true,
          providerId: 'x',
          providerName: 'X',
        });
      });
      await change();
      expect(activateConnection).not.toHaveBeenCalled();
      expect(failureText()).toBe(PROVIDER_SWITCH_CHAT_BUSY_TEXT);
    });

    it.each<[string, () => Promise<CarryOverCompactResult>, string | null]>([
      ['a host text', async () => ({ success: false, error: 'No.' }), 'No.'],
      [
        'an error shown elsewhere',
        async () => ({ success: false, errorAlreadyShown: true }),
        null,
      ],
      ['a throw', () => Promise.reject(new Error('transport')), null],
    ])(
      'names the new provider and the old chat after a failed start: %s',
      async (_label, launch, reason) => {
        const warn = jest.spyOn(console, 'warn').mockImplementation();
        tryCompact.mockImplementation(launch);
        await change();
        expect(failureText()).toBe(
          providerChangedLaunchFailedText('Codex', 'Claude API', reason),
        );
        expect(failureText()).toContain(
          "The provider is now Codex, but the new chat didn't start. The old chat is still here.",
        );
        warn.mockRestore();
      },
    );

    const eligible = () =>
      rpcSuccess({ eligible: true, providerId: 'x', providerName: 'X' });

    it('changes nothing when the workspace changes during the check', async () => {
      call.mockImplementation(async () => {
        workspace = '/other';
        settings.reviewContext.mockReturnValue({
          scopeKey: 'other',
          activePath: '/other',
        });
        return eligible();
      });
      await change();
      settings.reviewContext.mockReturnValue({
        scopeKey: 'w',
        activePath: '/w',
      });
      expect(activateConnection).not.toHaveBeenCalled();
      expect(tryCompact).not.toHaveBeenCalled();
      expect(failureText()).toBe(PROVIDER_SWITCH_OTHER_WORKSPACE_TEXT);
    });

    it('writes with the context of the click, not a later one', async () => {
      call.mockImplementation(async () => {
        settings.reviewContext.mockReturnValue({
          scopeKey: 'later',
          activePath: '/w',
        });
        return eligible();
      });
      await change();
      settings.reviewContext.mockReturnValue({
        scopeKey: 'w',
        activePath: '/w',
      });
      expect(activateConnection).toHaveBeenCalledWith(
        'openai-codex',
        'workspace',
        { scopeKey: 'w', activePath: '/w' },
      );
    });

    it('refuses a chat of a workspace that is not active', async () => {
      workspace = '/other';
      await change();
      expect(call).not.toHaveBeenCalled();
      expect(activateConnection).not.toHaveBeenCalled();
      expect(failureText()).toBe(PROVIDER_SWITCH_OTHER_WORKSPACE_TEXT);
    });

    it('names the workspace when the save refuses it', async () => {
      activateConnection.mockImplementation(async () => {
        workspace = '/other';
        return { started: true, selectionReread: 'not-run' };
      });
      commit.set({ status: 'blocked' });
      await change();
      expect(tryCompact).not.toHaveBeenCalled();
      expect(failureText()).toBe(PROVIDER_SWITCH_OTHER_WORKSPACE_TEXT);
    });

    it('holds the sends of the tab from the click to the launch', async () => {
      const seen: boolean[] = [];
      const note = () => seen.push(switching.has(TAB));
      call.mockImplementation(async () => (note(), eligible()));
      activateConnection.mockImplementation(async () => {
        note();
        return { started: true, selectionReread: 'ok' };
      });
      tryCompact.mockImplementation(async () => (note(), { success: true }));
      const done = change();
      expect(switching.has(TAB)).toBe(true);
      await done;
      expect(seen).toEqual([true, true, true]);
      expect(switching.size).toBe(0);
    });

    it.each<[string, () => void]>([
      ['a refused check', () => call.mockResolvedValue(rpcError('no'))],
      [
        'a failed change',
        () => activateConnection.mockRejectedValue(new Error('transport')),
      ],
      [
        'a closed tab',
        () =>
          call.mockImplementation(async () => {
            tab = null;
            return eligible();
          }),
      ],
    ])('releases the sends after %s', async (_label, arrange) => {
      const warn = jest.spyOn(console, 'warn').mockImplementation();
      arrange();
      await change();
      expect(switching.size).toBe(0);
      expect(service.runFor(TAB)).toBeNull();
      warn.mockRestore();
    });

    it('reads the visible turns after the check, without refused prompts', async () => {
      const delivery = TestBed.inject(PromptDeliveryStore);
      delivery.markSending('refused');
      const add = (id: string, rawContent: string) =>
        (tab = {
          ...tab,
          messages: [
            ...((tab?.['messages'] as unknown[]) ?? []),
            createExecutionChatMessage({ id, role: 'user', rawContent }),
          ],
        });
      call.mockImplementation(async () => {
        add('late', 'arrived during the check');
        add('refused', 'never delivered');
        return eligible();
      });
      await change();
      expect(tryCompact.mock.calls[0][0].visibleTurns).toEqual([
        { role: 'user', text: 'question' },
        { role: 'user', text: 'arrived during the check' },
      ]);
    });

    it('keeps the way back in the text when the retry fails too', async () => {
      tryCompact.mockResolvedValue({ success: false, error: 'No.' });
      await change();
      expect(failure()?.offer).toBe('changed');
      await service.continueOnActive(CHAT, CODEX);
      expect(tryCompact).toHaveBeenCalledTimes(2);
      expect(failureText()).toContain(
        'To go back to Claude API, change the provider in Settings.',
      );
    });

    it('keeps the failure on the limit offer when the new provider is not shown', async () => {
      activateConnection.mockResolvedValue({
        started: true,
        selectionReread: 'failed',
      });
      tryCompact.mockResolvedValue({ success: false, error: 'No.' });
      await change();
      expect(failure()?.offer).toBe('limit');
    });

    it('drops a failure with the next prompt', async () => {
      commit.set({ status: 'failed' });
      await change();
      expect(failureText()).not.toBeNull();
      tab = {
        ...tab,
        messages: [
          createExecutionChatMessage({
            id: 'u2',
            role: 'user',
            rawContent: 'next',
          }),
        ],
      };
      expect(failureText()).toBeNull();
    });

    it('keeps the run on screen while the launch is pending', async () => {
      tryCompact.mockImplementation(async () => {
        pending = true;
        return { success: true };
      });
      await change();
      expect(service.runFor(TAB)?.stage).toBe('starting');
      pending = false;
      expect(service.runFor(TAB)).toBeNull();
    });

    it('keeps the chat between the two Claude logins', async () => {
      await service.changeProviderAndContinue(
        CHAT,
        { providerId: 'claude-cli', providerName: 'Claude (subscription)' },
        CLAUDE,
        LIMIT_KEY,
      );
      // The accepted limit is over; a later prompt's limit has its own key.
      expect(service.isDismissed(LIMIT_KEY)).toBe(true);
      expect(service.isDismissed('tab-1|limit|later')).toBe(false);
      expect(call).not.toHaveBeenCalled();
      expect(activateConnection).toHaveBeenCalledTimes(1);
      expect(tryCompact).not.toHaveBeenCalled();
      expect(showInfo).toHaveBeenCalledWith(
        providerChangedInPlaceText('Claude (subscription)'),
        TAB,
        expect.any(Number),
      );
    });
  });

  it('offers the connected providers except the current one', () => {
    settings.connections.set({
      status: 'ready',
      data: ['openai-codex', 'claude-cli', 'moonshot'].map((id) => ({
        id,
        name: id,
        authMode: 'cli',
        configured: id !== 'moonshot',
      })),
    });
    settings.route.set({
      status: 'ready',
      data: {
        route: 'direct',
        driverProviderId: 'claude-cli',
        providers: [
          { id: 'openai-codex', status: 'connected' },
          { id: 'claude-cli', status: 'connected' },
          { id: 'moonshot', status: 'connected' },
        ],
      },
    });
    const options = service.optionsFor('claude-cli');
    expect(options.status).toBe('ready');
    expect(options.scope).toBe('workspace');
    expect(options.targets.map((t) => t.providerId)).toEqual(['openai-codex']);
  });

  describe('loading the options', () => {
    const route = settings.route();

    afterEach(() => settings.route.set(route));

    it('reports the load state while there is no list', () => {
      settings.connections.set({ status: 'loading', data: null });
      expect(service.optionsFor(null).status).toBe('loading');
      settings.connections.set({ status: 'error', data: null });
      expect(service.optionsFor(null).status).toBe('error');
      settings.connections.set({ status: 'ready', data: [] });
    });

    it('reads nothing when the settings are ready', async () => {
      await service.loadOptions();
      expect(settings.open).not.toHaveBeenCalled();
    });

    it('shares a running read, and can read again after it', async () => {
      settings.route.set({ status: 'unloaded', data: null });
      let finish!: () => void;
      settings.open.mockReturnValueOnce(
        new Promise<void>((resolve) => (finish = resolve)),
      );
      const first = service.loadOptions();
      expect(service.loadOptions()).toBe(first);
      expect(settings.open).toHaveBeenCalledTimes(1);
      finish();
      await first;
      await service.loadOptions();
      expect(settings.open).toHaveBeenCalledTimes(2);
    });

    it('keeps the list and its scope while the settings reload', () => {
      const data = {
        route: 'direct',
        driverProviderId: 'claude-cli',
        providers: [{ id: 'openai-codex', status: 'connected' }],
      };
      settings.connections.set({
        status: 'ready',
        data: [
          {
            id: 'openai-codex',
            name: 'Codex',
            authMode: 'cli',
            configured: true,
          },
        ],
      });
      settings.route.set({ status: 'ready', data });
      const sources = settings.mainSources();
      expect(service.optionsFor('claude-cli').status).toBe('ready');
      settings.route.set({ status: 'loading', data });
      settings.mainSources.set({ ...sources, status: 'loading' });
      expect(service.optionsFor('claude-cli')).toEqual(
        expect.objectContaining({ status: 'ready', scope: 'workspace' }),
      );
      settings.mainSources.set(sources);
    });
  });

  it('remembers a dismissal by key and forgets those of closed tabs', () => {
    service.dismiss(TAB, 'a');
    expect(service.isDismissed('a')).toBe(true);
    expect(service.isDismissed('b')).toBe(false);
    tab = null;
    service.dismiss('tab-2', 'b');
    expect(service.isDismissed('a')).toBe(false);
  });
});
