import { signal } from '@angular/core';
import {
  DeferBlockBehavior,
  DeferBlockState,
  TestBed,
} from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  BotTabStateStore,
  TabManagerService,
} from '@ptah-extension/chat-state';
import type { BotTabBinding } from '@ptah-extension/chat-types';
import { SetupStatusStore } from '@ptah-extension/chat-ui';
import { buildLaunchers } from '@ptah-extension/chat-ui/vitals';
import {
  AppStateManager,
  PluginCatalogService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  ChatVitalsStore,
  type ChatVitalsHost,
} from '../../../services/vitals/chat-vitals.store';
import { ChatEmptyStateComponent } from './chat-empty-state.component';
import { ChatEmptyStateViewComponent } from './chat-empty-state-screen.component';
import {
  SESSION_EMBED_CHROME,
  type SessionEmbedChrome,
} from '../../../tokens/session-embed-chrome.token';

describe('empty chat', () => {
  const BOT: BotTabBinding = {
    botId: 'bot-1',
    botName: 'Reviewer',
    workspaceRoot: '/workspace',
    conversationId: 'conversation-1',
  };
  let bot: BotTabBinding | undefined;
  const ready = signal(false);
  const resume = signal<{ id: string; name: string } | null>(null);
  const bind = jest.fn<void, [ChatVitalsHost]>();
  const retry = jest.fn();
  const launchWizard = jest.fn();
  const openMarketplace = jest.fn();
  const nextAction = signal<'open-library' | 'run-setup' | null>('run-setup');
  const setupError = signal<string | null>(null);
  const scanError = signal<string | null>(null);

  beforeEach(async () => {
    bot = undefined;
    ready.set(false);
    resume.set(null);
    nextAction.set('run-setup');
    setupError.set(null);
    scanError.set(null);
    jest.clearAllMocks();
    await TestBed.configureTestingModule({
      imports: [ChatEmptyStateComponent, ChatEmptyStateViewComponent],
      deferBlockBehavior: DeferBlockBehavior.Manual,
      providers: [
        {
          provide: TabManagerService,
          useValue: {
            activeWorkspacePath: '/workspace',
            findTabByIdAcrossWorkspaces: () => ({
              tab: { claudeSessionId: 'current', bot },
              workspacePath: '/other',
            }),
          },
        },
        { provide: AppStateManager, useValue: { openMarketplace } },
        { provide: PluginCatalogService, useValue: { error: signal(null) } },
        {
          provide: VSCodeService,
          useValue: { isElectron: true, getPtahIconUri: () => 'ptah.svg' },
        },
        {
          provide: SetupStatusStore,
          useValue: {
            allReady: ready,
            skillsReady: signal(true),
            scanReady: signal(false),
            nextAction,
            error: setupError,
            scanError,
            workspaceNotOpen: signal(false),
            launchError: signal(null),
            retry,
            launchWizard,
          },
        },
      ],
    })
      .overrideComponent(ChatEmptyStateViewComponent, {
        set: {
          providers: [
            {
              provide: ChatVitalsStore,
              useValue: {
                bind,
                planRing: signal({ status: 'empty' }),
                spend7: signal({ status: 'empty' }),
                resume,
              },
            },
          ],
        },
      })
      .compileComponents();
  });

  it('defers the screen and forwards prompts and resume without sending a message', async () => {
    const fixture = TestBed.createComponent(ChatEmptyStateComponent);
    const prompt = jest.fn();
    const resumed = jest.fn();
    fixture.componentInstance.promptSelected.subscribe(prompt);
    fixture.componentInstance.resumeRequested.subscribe(resumed);
    fixture.componentRef.setInput('showReadiness', true);
    resume.set({ id: 'previous', name: 'Fix auth refresh' });
    fixture.detectChanges();
    expect(bind).not.toHaveBeenCalled();
    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete);
    fixture.detectChanges();
    const buttons = fixture.debugElement.queryAll(By.css('[data-launcher]'));
    expect(buttons).toHaveLength(4);
    buttons.forEach((button) => button.triggerEventHandler('click'));
    expect(prompt.mock.calls.map((call) => call[0])).toEqual(
      buildLaunchers().map((launcher) => launcher.text),
    );
    fixture.debugElement
      .query(By.css('.empty-chat__resume'))
      .triggerEventHandler('click');
    expect(resumed).toHaveBeenCalledWith('previous');
    expect(
      fixture.debugElement.query(By.css('ptah-readiness-ring')),
    ).not.toBeNull();
  });

  it('does not render Resume in the VS Code webview even with a recent session', () => {
    TestBed.overrideProvider(VSCodeService, {
      useValue: { isElectron: false, getPtahIconUri: () => 'ptah.svg' },
    });
    resume.set({ id: 'previous', name: 'Fix auth refresh' });
    const fixture = TestBed.createComponent(ChatEmptyStateViewComponent);
    fixture.detectChanges();
    expect(
      fixture.debugElement.query(By.css('.empty-chat__resume')),
    ).toBeNull();
  });

  it('gates readiness, hides it when complete, and binds the correct tab workspace', () => {
    const fixture = TestBed.createComponent(ChatEmptyStateViewComponent);
    fixture.detectChanges();
    expect(
      fixture.debugElement.query(By.css('ptah-readiness-ring')),
    ).toBeNull();
    const host = bind.mock.calls[0][0];
    expect(host.workspacePath()).toBe('/workspace');
    expect(host.sessionId()).toBeNull();
    fixture.componentRef.setInput('tabId', 'tab-2');
    fixture.componentRef.setInput('showReadiness', true);
    fixture.detectChanges();
    expect(host.workspacePath()).toBe('/other');
    expect(host.sessionId()).toBe('current');
    expect(
      fixture.debugElement.query(By.css('ptah-readiness-ring')),
    ).not.toBeNull();
    ready.set(true);
    fixture.detectChanges();
    expect(
      fixture.debugElement.query(By.css('ptah-readiness-ring')),
    ).toBeNull();
  });

  it('offers real setup actions and a retry on unavailable readiness', () => {
    const fixture = TestBed.createComponent(ChatEmptyStateViewComponent);
    fixture.componentRef.setInput('showReadiness', true);
    fixture.detectChanges();
    const ring = fixture.debugElement.query(By.css('ptah-readiness-ring'));
    ring.triggerEventHandler('actionRequested', 'run-setup');
    ring.triggerEventHandler('actionRequested', 'open-library');
    expect(launchWizard).toHaveBeenCalledTimes(1);
    expect(ring.nativeElement.textContent).toContain('1/2');
    expect(openMarketplace).toHaveBeenCalledWith({
      page: 'skills',
      source: 'ptah-plugins',
    });
    setupError.set('private host error');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain(
      'private host error',
    );
    expect(fixture.nativeElement.textContent).not.toContain(
      'Readiness unavailable',
    );
    ready.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain(
      'Readiness unavailable',
    );
    ready.set(false);
    scanError.set('scan failed');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Readiness unavailable',
    );
    fixture.debugElement
      .query(By.css('.empty-chat__notice button'))
      .triggerEventHandler('click');
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('renders only Plan and Spend, zero spend and no resume', () => {
    const fixture = TestBed.createComponent(ChatEmptyStateViewComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Orchestrator ready');
    expect(fixture.nativeElement.textContent).toContain('$0.00');
    const labels = fixture.debugElement
      .queryAll(By.css('ptah-stat-cell'))
      .map((cell) => cell.componentInstance.label());
    expect(labels).toEqual(['Plan', 'Spend 7d']);
    expect(fixture.nativeElement.textContent).not.toContain('Context');
    expect(
      fixture.debugElement.query(By.css('.empty-chat__resume')),
    ).toBeNull();
    expect(
      fixture.debugElement.query(By.css('img')).attributes['aria-hidden'],
    ).toBe('true');
  });
  it('shows the bot instead of the orchestrator hero on a bot tab', async () => {
    bot = BOT;
    const fixture = TestBed.createComponent(ChatEmptyStateComponent);
    fixture.componentRef.setInput('tabId', 'tab-bot');
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.textContent).toContain('Reviewer');
    expect(host.textContent).toContain(
      'Type a message to start. Rules and memory of this bot apply.',
    );
    expect(await fixture.getDeferBlocks()).toHaveLength(0);
    expect(bind).not.toHaveBeenCalled();

    TestBed.inject(BotTabStateStore).markUnavailable(
      BOT.conversationId,
      'disabled',
    );
    fixture.detectChanges();
    expect(host.textContent).not.toContain('Type a message to start');
    expect(host.textContent).toContain('This bot is disabled.');
  });

  describe('session embed chrome', () => {
    const mountShell = (chrome: SessionEmbedChrome) => {
      TestBed.overrideProvider(SESSION_EMBED_CHROME, { useValue: chrome });
      const fixture = TestBed.createComponent(ChatEmptyStateComponent);
      fixture.detectChanges();
      return fixture;
    };

    it('renders one compact state panel in the rail, not the chat hero', async () => {
      const fixture = mountShell('rail');
      const host: HTMLElement = fixture.nativeElement;
      const panel = host.querySelector('ptah-state-panel[state="empty"]');
      expect(panel?.textContent?.trim()).toBe(
        'Start a command to see live agent output.',
      );
      expect(
        host
          .querySelector('[data-testid="rail-empty-state"] lucide-angular')
          ?.getAttribute('aria-hidden'),
      ).toBe('true');
      expect(await fixture.getDeferBlocks()).toHaveLength(0);
      expect(host.querySelector('ptah-chat-empty-state-view')).toBeNull();
      expect(host.querySelector('h1')).toBeNull();
      expect(host.textContent).not.toContain('Orchestrator ready');
      expect(host.textContent).not.toContain('Spend 7d');
      expect(bind).not.toHaveBeenCalled();
    });

    it.each<SessionEmbedChrome>(['full', 'bare'])(
      'keeps the chat hero for %s chrome',
      async (chrome) => {
        const fixture = mountShell(chrome);
        const host: HTMLElement = fixture.nativeElement;
        expect(host.querySelector('ptah-state-panel')).toBeNull();
        const [block] = await fixture.getDeferBlocks();
        await block.render(DeferBlockState.Complete);
        fixture.detectChanges();
        expect(host.textContent).toContain('Orchestrator ready');
        expect(
          fixture.debugElement.queryAll(By.css('[data-launcher]')),
        ).toHaveLength(4);
        expect(bind).toHaveBeenCalledTimes(1);
      },
    );
  });
});
