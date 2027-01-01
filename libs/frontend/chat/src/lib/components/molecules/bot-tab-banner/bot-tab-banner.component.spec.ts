import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  ClaudeRpcService,
  RpcResult,
  SurfaceRouterService,
} from '@ptah-extension/core';
import { BotTabStateStore } from '@ptah-extension/chat-state';
import type { BotTabBinding } from '@ptah-extension/chat-types';
import type {
  BotConversation,
  BotRun,
  BotSessionLink,
  BotsRolloverResult,
} from '@ptah-extension/shared';
import { BotTabSyncService } from '../../../services/bot-tab-sync.service';
import { BotTabBannerComponent } from './bot-tab-banner.component';

const BOT: BotTabBinding = {
  botId: 'bot-1',
  botName: 'reviewer',
  workspaceRoot: '/ws',
  conversationId: 'conversation-1',
};

const LINK: BotSessionLink = {
  id: 'link-1',
  ordinal: 0,
  tabId: 'tab-1',
  sessionId: 'session-1',
  state: 'active',
  predecessorId: null,
  successorId: null,
  failure: null,
  createdAt: 1,
  endedAt: null,
};

function conversation(over: Partial<BotConversation> = {}): BotConversation {
  return {
    id: BOT.conversationId,
    botId: BOT.botId,
    botName: BOT.botName,
    workspaceRoot: BOT.workspaceRoot,
    phase: 'idle',
    currentRevision: 1,
    activeRun: null,
    queued: [],
    activeLink: LINK,
    rolloverPrompt: null,
    lastRolloverFailure: null,
    botState: 'enabled',
    ...over,
  };
}

const run = (
  mode: 'ask' | 'auto' | 'deny',
  memoryScope: object = { kind: 'private' },
): BotRun =>
  ({
    id: 'run-1',
    config: {
      model: 'model-x',
      policy: { mode },
      memoryScope,
    },
  }) as BotRun;

describe('BotTabBannerComponent', () => {
  const call = jest.fn();
  const apply = jest.fn();
  const navigateToSurface = jest.fn().mockResolvedValue('navigated');
  let fixture: ComponentFixture<BotTabBannerComponent>;
  let store: BotTabStateStore;

  beforeEach(() => {
    jest.clearAllMocks();
    apply.mockImplementation((next: BotConversation) => store.set(next));
    TestBed.configureTestingModule({
      imports: [BotTabBannerComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: BotTabSyncService, useValue: { apply } },
        { provide: SurfaceRouterService, useValue: { navigateToSurface } },
      ],
    });
    store = TestBed.inject(BotTabStateStore);
    fixture = TestBed.createComponent(BotTabBannerComponent);
    fixture.componentRef.setInput('bot', BOT);
    fixture.detectChanges();
  });

  const find = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    (fixture.nativeElement as HTMLElement).querySelector<T>(
      `[data-test="${id}"]`,
    );
  const text = (id: string) => find(id)?.textContent?.trim() ?? null;

  function show(over: Partial<BotConversation> = {}): void {
    store.set(conversation(over));
    fixture.detectChanges();
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }

  it('shows the name and the initial, but no memory label, without a snapshot', () => {
    expect(text('bot-tab-name')).toBe('reviewer');
    expect(text('bot-tab-avatar')).toBe('R');
    expect(find('bot-tab-memory')).toBeNull();
    expect(text('bot-tab-state')).toBe('');
    expect(find('bot-tab-approval')).toBeNull();
    expect(find('bot-tab-model')).toBeNull();
  });

  it.each<[string, Partial<BotConversation>]>([
    ['Idle', {}],
    ['Working', { phase: 'working' }],
    [
      'Working, 2 queued',
      { phase: 'working', queued: [run('ask'), run('ask')] },
    ],
    ['1 queued', { queued: [run('ask')] }],
    ['Rolling over', { phase: 'rolling-over' }],
    ['Disabled', { botState: 'disabled', phase: 'working' }],
    ['Archived', { botState: 'archived' }],
  ])('shows the state "%s"', (label, over) => {
    show(over);
    expect(text('bot-tab-state')).toBe(label);
  });

  it('calls a deleted bot deleted, and blocks a new session', () => {
    show();
    store.markUnavailable(BOT.conversationId, 'deleted');
    fixture.detectChanges();
    expect(text('bot-tab-state')).toBe('Deleted');
    expect(find<HTMLButtonElement>('bot-tab-new-session')?.disabled).toBe(true);
  });

  it('offers "Edit bot" for an archived bot, but not for a deleted one', () => {
    show({ botState: 'archived' });
    expect(find('bot-tab-edit')).not.toBeNull();
    store.markUnavailable(BOT.conversationId, 'deleted');
    fixture.detectChanges();
    expect(find('bot-tab-edit')).toBeNull();
  });

  it.each(['rolled-over', 'kept'] as const)(
    'applies the conversation of a "%s" reply',
    async (outcome) => {
      const next = conversation({ activeLink: { ...LINK, tabId: 'tab-2' } });
      call.mockResolvedValue(
        new RpcResult<BotsRolloverResult>(true, {
          conversation: next,
          outcome,
        }),
      );
      show();
      find('bot-tab-new-session')?.click();
      await settle();
      expect(apply).toHaveBeenCalledWith(next);
    },
  );

  it.each<[string, () => void, string]>([
    [
      'disabled by a push',
      () =>
        store.set(conversation({ botName: 'renamed', botState: 'disabled' })),
      'disabled',
    ],
    [
      'archived by a push',
      () =>
        store.set(conversation({ botName: 'renamed', botState: 'archived' })),
      'archived',
    ],
    [
      'archived by a change of the bot record',
      () => {
        store.set(conversation({ botName: 'renamed' }));
        store.markUnavailable(BOT.conversationId, 'archived');
      },
      'archived',
    ],
  ])(
    'keeps a bot %s, and its new name, when an older rollover reply arrives',
    async (_l, change, state) => {
      let resolve: (value: RpcResult<BotsRolloverResult>) => void = () =>
        undefined;
      call.mockReturnValue(new Promise((done) => (resolve = done)));
      show();
      find('bot-tab-new-session')?.click();
      show({ phase: 'rolling-over' });
      change();

      const next = { ...LINK, id: 'link-2', ordinal: 1, tabId: 'tab-2' };
      resolve(
        new RpcResult<BotsRolloverResult>(true, {
          conversation: conversation({ activeLink: next }),
          outcome: 'rolled-over',
        }),
      );
      await settle();

      // The composer of the tab reads the same value.
      expect(store.unavailability({ bot: BOT })).toBe(state);
      expect(text('bot-tab-name')).toBe('renamed');
      expect(store.snapshotForTab({ bot: BOT })).toMatchObject({
        phase: 'idle',
        activeLink: next,
      });
    },
  );

  it('ends the rollover with the reply when the final push is lost', async () => {
    let resolve: (value: RpcResult<BotsRolloverResult>) => void = () =>
      undefined;
    call.mockReturnValue(new Promise((done) => (resolve = done)));
    show();
    find('bot-tab-new-session')?.click();
    show({ phase: 'rolling-over' });
    resolve(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: conversation(),
        outcome: 'rolled-over',
      }),
    );
    await settle();
    expect(text('bot-tab-state')).toBe('Idle');
    expect(store.unavailability({ bot: BOT })).toBeNull();
  });

  it('shows approval mode and model of the active run', () => {
    show({ phase: 'working', activeRun: run('auto') });
    expect(text('bot-tab-approval')).toBe('Approval: Allow automatically');
    expect(text('bot-tab-model')).toBe('model-x');
    expect(text('bot-tab-memory')).toBe('Private bot memory');
    expect(find('bot-tab-memory')?.title).toBe('This bot keeps its own memory');
  });

  it('names the workspace memory of a bot that shares it', () => {
    show({
      phase: 'working',
      activeRun: run('ask', { kind: 'workspace', workspaceRoot: '/ws' }),
    });
    expect(text('bot-tab-memory')).toBe('Workspace memory');
    expect(find('bot-tab-memory')?.title).toBe(
      'This bot uses the memory of a workspace',
    );
  });

  it.each<[string, Partial<BotConversation>, string]>([
    [
      'rolls over',
      { phase: 'rolling-over' },
      'A new session is already being started.',
    ],
    [
      'is disabled',
      { botState: 'disabled' },
      'This bot is disabled. Enable it on the Bots page.',
    ],
    [
      'is archived',
      { botState: 'archived' },
      'This bot is archived. Restore it on the Bots page.',
    ],
    ['has no session yet', { activeLink: null }, 'Send a message first'],
  ])('blocks a new session while the bot %s, and says why', (_l, over, why) => {
    show(over);
    const button = find<HTMLButtonElement>('bot-tab-new-session');
    expect(button?.disabled).toBe(true);
    expect(button?.title).toBe(why);
  });

  it('lets the host refuse while the bot works, and keeps the answer until the session changes', async () => {
    call.mockResolvedValue(
      new RpcResult(false, undefined, 'raw', 'BOT_ACTIVE_WORK'),
    );
    show({ phase: 'working', activeRun: run('ask'), activeLink: null });
    const button = find<HTMLButtonElement>('bot-tab-new-session');
    expect(button?.disabled).toBe(false);
    expect(button?.title).toBe('');
    button?.click();
    await settle();
    expect(text('bot-tab-rollover-failure')).toBe(
      'The bot is still working. Wait for it to finish.',
    );
    show({ activeLink: null });
    expect(text('bot-tab-rollover-failure')).toBe(
      'The bot is still working. Wait for it to finish.',
    );
    show({ activeLink: { ...LINK, id: 'link-2', tabId: 'tab-2' } });
    expect(find('bot-tab-rollover-failure')).toBeNull();
  });

  it('keeps a failure when the first snapshot arrives, and drops it on a new attempt', async () => {
    call.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'raw', 'BOT_ACTIVE_WORK'),
    );
    find('bot-tab-new-session')?.click();
    await settle();
    show();
    expect(find('bot-tab-rollover-failure')).not.toBeNull();

    call.mockResolvedValueOnce(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: conversation(),
        outcome: 'rolled-over',
      }),
    );
    find('bot-tab-new-session')?.click();
    await settle();
    expect(find('bot-tab-rollover-failure')).toBeNull();
  });

  it('opens the bot editor on the Bots surface', () => {
    find('bot-tab-edit')?.click();
    expect(navigateToSurface).toHaveBeenCalledWith('bots', [], {
      queryParams: { botId: 'bot-1' },
    });
  });

  it('advises a new session at the token limit and starts it once', async () => {
    let resolve: (value: RpcResult<BotsRolloverResult>) => void = () =>
      undefined;
    call.mockReturnValue(new Promise((done) => (resolve = done)));
    show({ rolloverPrompt: { usedTokens: 1234, limitTokens: 5678 } });
    expect(text('bot-tab-rollover-advice')).toContain(
      `${(1234).toLocaleString()} of ${(5678).toLocaleString()} tokens`,
    );

    find('bot-tab-rollover-start')?.click();
    fixture.detectChanges();
    expect(text('bot-tab-state')).toBe('Rolling over');
    expect(store.isRolloverPending(BOT.conversationId)).toBe(true);
    find('bot-tab-new-session')?.click();
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(
      'bots:rollover',
      { botId: 'bot-1', workspaceRoot: '/ws' },
      { timeout: 210_000 },
    );

    resolve(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: conversation(),
        outcome: 'rolled-over',
      }),
    );
    await settle();
    expect(text('bot-tab-state')).toBe('Idle');
    expect(store.isRolloverPending(BOT.conversationId)).toBe(false);
    expect(find('bot-tab-rollover-failure')).toBeNull();
  });

  it('shows the reason when the host kept the session', async () => {
    call.mockResolvedValue(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: conversation(),
        outcome: 'kept',
        reason: 'The summary timed out.',
      }),
    );
    show();
    find('bot-tab-new-session')?.click();
    await settle();
    expect(text('bot-tab-rollover-failure')).toBe('The summary timed out.');
  });

  it.each<[string, () => Promise<unknown>, string]>([
    [
      'a refused request',
      async () => new RpcResult(false, undefined, 'raw', 'BOT_DISABLED'),
      'This bot is disabled. Enable it first.',
    ],
    [
      'a request that throws',
      async () => Promise.reject(new Error('raw')),
      'Could not start a new session. Try again.',
    ],
  ])(
    'shows plain text for %s and allows a retry',
    async (_l, reply, message) => {
      call.mockImplementation(reply);
      show();
      find('bot-tab-new-session')?.click();
      await settle();
      expect(text('bot-tab-rollover-failure')).toBe(message);
      expect(find<HTMLButtonElement>('bot-tab-new-session')?.disabled).toBe(
        false,
      );
    },
  );

  it('shows the last failure the host recorded', () => {
    show({ lastRolloverFailure: 'Stopped by user.' });
    expect(text('bot-tab-rollover-failure')).toBe('Stopped by user.');
  });

  it('does not carry a pending request or its failure to another bot', async () => {
    let reject: (error: Error) => void = () => undefined;
    call.mockReturnValue(new Promise((_, fail) => (reject = fail)));
    show();
    find('bot-tab-new-session')?.click();
    fixture.componentRef.setInput('bot', {
      ...BOT,
      botName: 'other',
      conversationId: 'conversation-2',
    });
    fixture.detectChanges();
    expect(text('bot-tab-state')).toBe('');

    reject(new Error('late'));
    await settle();
    expect(store.isRolloverPending(BOT.conversationId)).toBe(false);
    expect(find('bot-tab-rollover-failure')).toBeNull();
  });

  it('does not call a restored tab with an empty transcript a new session', () => {
    show({ activeLink: { ...LINK, predecessorId: 'link-0' } });
    fixture.componentRef.setInput('transcriptEmpty', true);
    fixture.detectChanges();
    expect(find('bot-tab-new-session-note')).toBeNull();
  });

  it('notes a new session only while its transcript is empty', () => {
    show({ activeLink: { ...LINK, sessionId: null, predecessorId: 'link-0' } });
    store.markRebound(BOT.conversationId);
    fixture.detectChanges();
    expect(find('bot-tab-new-session-note')).toBeNull();
    fixture.componentRef.setInput('transcriptEmpty', true);
    fixture.detectChanges();
    expect(text('bot-tab-new-session-note')).toBe('New session started.');
  });
});
