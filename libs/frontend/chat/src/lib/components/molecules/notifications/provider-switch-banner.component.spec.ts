import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  QueuedFollowUpStore,
  TabManagerService,
} from '@ptah-extension/chat-state';
import { BackgroundTaskStore } from '@ptah-extension/chat-streaming';
import type { TabState } from '@ptah-extension/chat-types';
import {
  AuthStateService,
  ClaudeRpcService,
  VSCodeService,
} from '@ptah-extension/core';
import { rpcError, rpcSuccess } from '@ptah-extension/core/testing';
import {
  createExecutionChatMessage,
  type SessionId,
} from '@ptah-extension/shared';
import { BACKGROUND_WORK_TEXT } from '../../../services/chat-store/background-work';
import { SessionLoaderService } from '../../../services/chat-store/session-loader.service';
import { ProviderCarryOverService } from '../../../services/provider-carry-over.service';
import {
  ProviderSwitchService,
  type ProviderSwitchFailure,
  type ProviderSwitchOptions,
  type ProviderSwitchRun,
} from '../../../services/provider-switch.service';
import { UsageLimitNoticeStore } from '../../../services/usage-limit-notice.store';
import {
  ProviderSwitchBannerComponent,
  QUEUED_FIRST_TEXT,
} from './provider-switch-banner.component';

const SESSION = '11111111-1111-4111-8111-111111111111' as SessionId;
const NAMES: Record<string, string> = {
  'openai-codex': 'Codex',
  moonshot: 'Kimi',
};

describe('ProviderSwitchBannerComponent', () => {
  let fixture: ComponentFixture<ProviderSwitchBannerComponent>;
  let limits: UsageLimitNoticeStore;
  const active = signal('claude-cli');
  const loaded = signal(true);
  const refusal = signal<unknown>(null);
  const rows = signal<{ id: string; providerId?: string }[]>([]);
  const queued = signal(false);
  const pending = signal(false);
  const run = signal<ProviderSwitchRun | null>(null);
  const failure = signal<ProviderSwitchFailure | null>(null);
  const dismissed = signal<ReadonlySet<string>>(new Set());
  const options = signal<ProviderSwitchOptions>({
    status: 'ready',
    targets: [],
    scope: 'workspace',
  });
  const call = jest.fn();
  const optionsFor = jest.fn((_current: string | null) => options());
  const switcher = {
    runFor: () => run(),
    failureFor: (_tab: unknown, offer: string) =>
      failure()?.offer === offer ? failure() : null,
    isDismissed: (key: string) => dismissed().has(key),
    dismiss: jest.fn((_tab: string, key: string) =>
      dismissed.update((set) => new Set([...set, key])),
    ),
    loadOptions: jest.fn().mockResolvedValue(undefined),
    optionsFor,
    continueOnActive: jest.fn().mockResolvedValue(undefined),
    changeProviderAndContinue: jest.fn().mockResolvedValue(undefined),
  };

  function tab(overrides: Partial<TabState> = {}): TabState {
    return {
      id: 'tab-1',
      name: 'Old chat',
      title: 'Old chat',
      status: 'loaded',
      claudeSessionId: SESSION,
      providerId: 'claude-cli',
      streamingState: null,
      currentMessageId: null,
      messages: [
        createExecutionChatMessage({
          id: 'u1',
          role: 'user',
          rawContent: 'question',
        }),
      ],
      ...overrides,
    } as TabState;
  }

  async function show(value: TabState | null = tab()): Promise<void> {
    fixture ??= TestBed.createComponent(ProviderSwitchBannerComponent);
    fixture.componentRef.setInput('tab', value);
    await settle();
  }

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const part = (id: string) =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      `[data-testid="${id}"]`,
    );
  const banner = () => part('provider-switch-banner');
  const text = (id: string) =>
    part(id)?.textContent?.replace(/\s+/g, ' ').trim();
  const button = (id: string) => part(id) as HTMLButtonElement;

  beforeEach(() => {
    active.set('claude-cli');
    loaded.set(true);
    refusal.set(null);
    rows.set([]);
    queued.set(false);
    pending.set(false);
    run.set(null);
    failure.set(null);
    dismissed.set(new Set());
    options.set({
      status: 'ready',
      scope: 'workspace',
      targets: [
        { providerId: 'openai-codex', providerName: 'Codex' },
        { providerId: 'moonshot', providerName: 'Kimi' },
      ],
    });
    jest.clearAllMocks();
    // Like the host: eligible only on another provider than the stored one.
    call.mockReset().mockImplementation(async () =>
      rpcSuccess(
        NAMES[active()]
          ? {
              eligible: true,
              providerId: active(),
              providerName: NAMES[active()],
            }
          : { eligible: false },
      ),
    );
    TestBed.configureTestingModule({
      imports: [ProviderSwitchBannerComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: AuthStateService,
          useValue: {
            isLoaded: loaded,
            activeProviderId: active,
            authRequiredBanner: refusal,
            availableProviders: () => [],
            customEntry: () => null,
          },
        },
        {
          provide: VSCodeService,
          useValue: { config: () => ({ workspaceRoot: '/root' }) },
        },
        {
          provide: TabManagerService,
          useValue: {
            activeWorkspacePath: '/w',
            findTabByIdAcrossWorkspaces: () => ({ workspacePath: '/w' }),
            isTabStreaming: () => false,
          },
        },
        { provide: SessionLoaderService, useValue: { sessions: rows } },
        {
          provide: QueuedFollowUpStore,
          useValue: { hasPendingForView: () => queued() },
        },
        {
          provide: ProviderCarryOverService,
          useValue: { isPending: () => pending(), isBusy: () => false },
        },
        { provide: ProviderSwitchService, useValue: switcher },
      ],
    });
    limits = TestBed.inject(UsageLimitNoticeStore);
  });

  afterEach(() => {
    fixture.destroy();
    fixture = undefined as unknown as typeof fixture;
    TestBed.resetTestingModule();
  });

  describe('provider changed', () => {
    it('shows nothing and asks nothing while the chat uses its own provider', async () => {
      await show();
      expect(call).not.toHaveBeenCalled();
      expect(banner()).toBeNull();
    });

    it('treats the two Claude logins as one provider', async () => {
      active.set('anthropic');
      await show();
      expect(call).not.toHaveBeenCalled();
    });

    it('offers the new provider when the host says yes, and continues on it', async () => {
      await show();
      active.set('openai-codex');
      await settle();
      expect(call).toHaveBeenCalledTimes(1);
      expect(call).toHaveBeenCalledWith(
        'chat:carry-over-check',
        { sessionId: SESSION, workspacePath: '/w' },
        { timeout: 5_000 },
      );
      expect(text('provider-switch-title')).toBe(
        'This chat used Claude (subscription). Continue with Codex?',
      );
      expect(document.activeElement).toBe(document.body);
      expect(text('provider-switch-continue')).toBe('Continue with Codex');
      button('provider-switch-continue').click();
      expect(switcher.continueOnActive).toHaveBeenCalledWith(
        {
          tabId: 'tab-1',
          sessionId: SESSION,
          workspacePath: '/w',
          name: 'Old chat',
        },
        { providerId: 'openai-codex', providerName: 'Codex' },
      );
      expect(switcher.changeProviderAndContinue).not.toHaveBeenCalled();
    });

    it('describes what is sent, and to whom', async () => {
      active.set('openai-codex');
      await show();
      const id = button('provider-switch-continue').getAttribute(
        'aria-describedby',
      );
      const described = (fixture.nativeElement as HTMLElement).querySelector(
        `#${id}`,
      )?.textContent;
      expect(described).toContain("Sends this conversation's text to Codex");
      expect(described).toContain('known secrets are redacted');
    });

    it('works for any stored provider and prefers the session list', async () => {
      rows.set([{ id: SESSION, providerId: 'antigravity-cli' }]);
      active.set('openai-codex');
      await show();
      expect(text('provider-switch-title')).not.toContain('Claude');
      expect(text('provider-switch-continue')).toBe('Continue with Codex');
    });

    it('asks the host when no provider is known for the chat', async () => {
      active.set('openai-codex');
      await show(tab({ providerId: undefined }));
      expect(text('provider-switch-title')).toBe(
        'This chat used another provider. Continue with Codex?',
      );
    });

    it('shows nothing when the host says no', async () => {
      active.set('ollama');
      await show();
      expect(call).toHaveBeenCalledTimes(1);
      expect(banner()).toBeNull();
    });

    it('shows nothing when the check fails', async () => {
      call.mockResolvedValue(rpcError('RPC timeout'));
      active.set('openai-codex');
      await show();
      expect(banner()).toBeNull();
    });

    it('drops a late answer for a provider that changed again', async () => {
      let answer!: (value: unknown) => void;
      call.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      active.set('openai-codex');
      await show();
      active.set('claude-cli');
      await settle();
      answer(
        rpcSuccess({
          eligible: true,
          providerId: 'openai-codex',
          providerName: 'Codex',
        }),
      );
      await settle();
      expect(banner()).toBeNull();
    });

    it('asks again after a turn, and not when only messages change', async () => {
      active.set('openai-codex');
      await show();
      await show(tab({ messages: [] }));
      expect(call).toHaveBeenCalledTimes(1);
      await show(tab({ lastTurnStateRevision: 7 }));
      expect(call).toHaveBeenCalledTimes(2);
    });

    it('waits for the auth state and for an idle chat', async () => {
      loaded.set(false);
      active.set('openai-codex');
      await show();
      expect(call).not.toHaveBeenCalled();
      loaded.set(true);
      await show(tab({ status: 'streaming' }));
      expect(call).not.toHaveBeenCalled();
      await show();
      expect(banner()).not.toBeNull();
    });

    it('stays away while the refusal banner covers this tab', async () => {
      active.set('openai-codex');
      await show();
      refusal.set({ origin: { tabId: 'tab-1' } });
      await settle();
      expect(banner()).toBeNull();
      refusal.set({ origin: { tabId: 'tab-2' } });
      await settle();
      expect(banner()).not.toBeNull();
    });

    it('is dismissed for one target and comes back for another', async () => {
      active.set('openai-codex');
      await show();
      button('provider-switch-dismiss').click();
      await settle();
      expect(banner()).toBeNull();
      active.set('moonshot');
      await settle();
      expect(text('provider-switch-continue')).toBe('Continue with Kimi');
      active.set('openai-codex');
      await settle();
      expect(banner()).toBeNull();
    });

    it('is blocked with a reason while a message is queued', async () => {
      queued.set(true);
      active.set('openai-codex');
      await show();
      expect(button('provider-switch-continue').disabled).toBe(true);
      expect(text('provider-switch-note')).toBe(QUEUED_FIRST_TEXT);
      queued.set(false);
      await settle();
      expect(button('provider-switch-continue').disabled).toBe(false);
    });

    it('is blocked with a reason while background agents run', async () => {
      const store = TestBed.inject(BackgroundTaskStore);
      const report = (tasks: unknown[]) =>
        store.replace({ sessionId: SESSION, tasks } as never);
      report([{ taskId: 't1', status: 'running' }]);
      active.set('openai-codex');
      // `loaded`, as after a refused send, though the agent still runs.
      await show();
      const go = button('provider-switch-continue');
      expect(go.disabled).toBe(true);
      expect(text('provider-switch-note')).toBe(BACKGROUND_WORK_TEXT);
      expect(go.getAttribute('aria-describedby')).toContain('-note');
      go.click();
      expect(switcher.continueOnActive).not.toHaveBeenCalled();
      report([]);
      await settle();
      expect(button('provider-switch-continue').disabled).toBe(false);
    });

    it('shows nothing while the chat waits for background agents', async () => {
      active.set('openai-codex');
      await show(tab({ status: 'awaiting-background' }));
      expect(call).not.toHaveBeenCalled();
      expect(banner()).toBeNull();
    });

    it('stays busy, keeps the focused button and ignores clicks until the bind', async () => {
      active.set('openai-codex');
      await show();
      const before = button('provider-switch-continue');
      before.focus();
      pending.set(true);
      await settle();
      expect(button('provider-switch-continue')).toBe(before);
      expect(text('provider-switch-title')).toBe(
        'Starting a new chat in this tab…',
      );
      before.click();
      expect(switcher.continueOnActive).not.toHaveBeenCalled();
      expect(button('provider-switch-dismiss').disabled).toBe(true);
    });

    it('shows a failure as an alert and allows a retry', async () => {
      active.set('openai-codex');
      failure.set({
        sessionId: SESSION,
        target: { providerId: 'openai-codex', providerName: 'Codex' },
        text: 'It failed.',
        offer: 'changed',
        promptId: 'u1',
      });
      await show();
      expect(part('provider-switch-failure')?.getAttribute('role')).toBe(
        'alert',
      );
      expect(text('provider-switch-failure')).toBe('It failed.');
      button('provider-switch-continue').click();
      expect(switcher.continueOnActive).toHaveBeenCalledTimes(1);
    });
  });

  describe('accessibility', () => {
    const limited = () => {
      limits.recordFailure(tab(), 'Usage limit reached');
      return show();
    };

    /** The banner beside a composer, as in the chat view. */
    function inChatView(): HTMLTextAreaElement {
      fixture = TestBed.createComponent(ProviderSwitchBannerComponent);
      const pane = document.createElement('ptah-chat-view');
      const input = document.createElement('ptah-chat-input');
      const textarea = document.createElement('textarea');
      input.append(textarea);
      pane.append(fixture.nativeElement as HTMLElement, input);
      document.body.append(pane);
      return textarea;
    }

    afterEach(() => document.querySelector('ptah-chat-view')?.remove());

    it('describes the button with the note about ended sessions', async () => {
      await limited();
      const ids = button('provider-switch-continue')
        .getAttribute('aria-describedby')
        ?.trim()
        .split(/\s+/);
      const described = ids?.map(
        (id) =>
          (fixture.nativeElement as HTMLElement).querySelector(`#${id}`)
            ?.textContent,
      );
      expect(described?.join(' ')).toContain('ends its running chat sessions');
      expect(described?.join(' ')).toContain('Sends this conversation');
    });

    it('keeps one status region and changes only its text', async () => {
      await show();
      const status = part('provider-switch-status');
      expect(banner()).toBeNull();
      expect(status?.getAttribute('role')).toBe('status');
      expect(text('provider-switch-status')).toBe('');
      active.set('openai-codex');
      await settle();
      expect(part('provider-switch-status')).toBe(status);
      expect(text('provider-switch-status')).toContain('Continue with Codex?');
      pending.set(true);
      await settle();
      expect(text('provider-switch-status')).toBe(
        'Starting a new chat in this tab\u2026',
      );
    });

    it('gives the focus to the composer when the banner goes away', async () => {
      const composer = inChatView();
      await limited();
      button('provider-switch-dismiss').focus();
      button('provider-switch-dismiss').click();
      await settle();
      expect(banner()).toBeNull();
      expect(document.activeElement).toBe(composer);
    });

    it('gives the focus to the composer when the view removes the banner', async () => {
      const composer = inChatView();
      await limited();
      button('provider-switch-continue').focus();
      const host = fixture.nativeElement as HTMLElement;
      fixture.destroy();
      host.remove();
      await Promise.resolve();
      expect(document.activeElement).toBe(composer);
    });

    it('leaves the focus alone when it is elsewhere', async () => {
      const composer = inChatView();
      await limited();
      button('provider-switch-continue').focus();
      button('provider-switch-continue').blur();
      await Promise.resolve();
      dismissed.set(new Set([`tab-1|limit|${SESSION}|u1`]));
      await settle();
      expect(document.activeElement).not.toBe(composer);
    });
  });

  describe('usage limit', () => {
    const limited = () => {
      limits.recordFailure(tab(), 'Usage limit reached');
      return show();
    };

    it('loads the providers once and offers them with the scope of the change', async () => {
      await limited();
      expect(switcher.loadOptions).toHaveBeenCalledTimes(1);
      expect(banner()?.getAttribute('data-mode')).toBe('limit');
      expect(text('provider-switch-title')).toBe(
        'Claude (subscription) reported a usage limit. Continue with another provider?',
      );
      expect(part('provider-switch-select')).not.toBeNull();
      expect(text('provider-switch-note')).toBe(
        'This changes the provider for this whole workspace and ends its running chat sessions.',
      );
      button('provider-switch-continue').click();
      expect(switcher.changeProviderAndContinue).toHaveBeenCalledWith(
        expect.objectContaining({ tabId: 'tab-1', sessionId: SESSION }),
        { providerId: 'openai-codex', providerName: 'Codex' },
        { providerId: 'claude-cli', providerName: 'Claude (subscription)' },
        `tab-1|limit|${SESSION}|u1`,
      );
      expect(switcher.continueOnActive).not.toHaveBeenCalled();
    });

    it('says when the change applies to every workspace', async () => {
      options.update((value) => ({ ...value, scope: 'everywhere' }));
      await limited();
      expect(text('provider-switch-note')).toContain('in every workspace');
    });

    it('needs no select for one provider', async () => {
      options.update((value) => ({
        ...value,
        targets: value.targets.slice(1),
      }));
      await limited();
      expect(part('provider-switch-select')).toBeNull();
      expect(text('provider-switch-continue')).toBe('Continue with Kimi');
    });

    it('says so when no other provider is connected', async () => {
      options.update((value) => ({ ...value, targets: [] }));
      await limited();
      expect(text('provider-switch-title')).toContain(
        'No other provider is connected.',
      );
      expect(part('provider-switch-continue')).toBeNull();
      expect(part('provider-switch-dismiss')).not.toBeNull();
    });

    it('can load the providers again after an error', async () => {
      options.update((value) => ({ ...value, status: 'error' }));
      await limited();
      expect(part('provider-switch-continue')).toBeNull();
      button('provider-switch-reload').click();
      expect(switcher.loadOptions).toHaveBeenCalledTimes(2);
    });

    it('offers a plain switch between the two Claude logins', async () => {
      options.update((value) => ({
        ...value,
        targets: [{ providerId: 'anthropic', providerName: 'Claude API' }],
      }));
      await limited();
      expect(text('provider-switch-continue')).toBe('Switch to Claude API');
    });

    it('after an in-place switch names the active login, and only for a new limit', async () => {
      await limited();
      // What the service does once `anthropic` is saved.
      active.set('anthropic');
      switcher.dismiss('tab-1', `tab-1|limit|${SESSION}|u1`);
      await settle();
      expect(banner()).toBeNull();

      const later = tab({
        messages: [
          ...tab().messages,
          createExecutionChatMessage({
            id: 'u2',
            role: 'user',
            rawContent: 'again',
          }),
        ],
      });
      limits.recordFailure(later, 'Usage limit reached');
      await show(later);
      expect(text('provider-switch-title')).toMatch(
        /^(?!Claude \(subscription\)).* reported a usage limit\./,
      );
      expect(optionsFor).toHaveBeenLastCalledWith('anthropic');
    });

    it('stays away while the current provider is not known', async () => {
      loaded.set(false);
      limits.recordFailure(tab(), 'Usage limit reached');
      await show(tab({ providerId: undefined }));
      expect(banner()).toBeNull();
      expect(switcher.loadOptions).not.toHaveBeenCalled();
      loaded.set(true);
      await settle();
      expect(banner()?.getAttribute('data-mode')).toBe('limit');
    });

    it('says that the chat is checked first', async () => {
      await limited();
      run.set({
        providerId: 'openai-codex',
        providerName: 'Codex',
        stage: 'checking',
      });
      await settle();
      expect(text('provider-switch-title')).toBe('Checking this chat\u2026');
    });

    it('keeps the offer with the error when the change fails', async () => {
      await limited();
      failure.set({
        sessionId: SESSION,
        target: { providerId: 'openai-codex', providerName: 'Codex' },
        text: 'Not changed.',
        offer: 'limit',
        promptId: 'u1',
      });
      await settle();
      expect(banner()?.getAttribute('data-mode')).toBe('limit');
      expect(text('provider-switch-failure')).toBe('Not changed.');
    });

    it('goes away with Dismiss and with the next prompt', async () => {
      await limited();
      button('provider-switch-dismiss').click();
      await settle();
      expect(banner()).toBeNull();
      dismissed.set(new Set());
      await settle();
      expect(banner()).not.toBeNull();
      await show(tab({ messages: [] }));
      expect(banner()).toBeNull();
    });

    it('does not show a failure of another offer', async () => {
      failure.set({
        sessionId: SESSION,
        target: { providerId: 'openai-codex', providerName: 'Codex' },
        text: 'The provider is now Codex.',
        offer: 'changed',
        promptId: 'u1',
      });
      await limited();
      expect(banner()).not.toBeNull();
      expect(part('provider-switch-failure')).toBeNull();
    });

    it('names the step while the provider changes', async () => {
      await limited();
      run.set({
        providerId: 'openai-codex',
        providerName: 'Codex',
        stage: 'changing',
      });
      await settle();
      expect(text('provider-switch-title')).toBe(
        'Changing the provider to Codex…',
      );
      expect(text('provider-switch-continue')).toBe('Continue with Codex');
    });
  });
});
