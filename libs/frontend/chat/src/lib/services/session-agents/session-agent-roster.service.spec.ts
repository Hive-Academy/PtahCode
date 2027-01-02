import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BotTabStateStore,
  TabId,
  TabManagerService,
} from '@ptah-extension/chat-state';
import {
  AgentMonitorStore,
  BackgroundAgentStore,
  PermissionHandlerService,
} from '@ptah-extension/chat-streaming';
import type { BotTabBinding, TabState } from '@ptah-extension/chat-types';
import type { BotConversation } from '@ptah-extension/shared';
import { SessionAgentRosterService } from './session-agent-roster.service';

const TAB_ID = TabId.create();
const BOT: BotTabBinding = {
  botId: 'bot-1',
  botName: 'Reviewer',
  workspaceRoot: '/ws',
  conversationId: 'conversation-1',
};

describe('SessionAgentRosterService main agent name', () => {
  let tab: Partial<TabState>;
  let service: SessionAgentRosterService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: TabManagerService,
          useValue: { findTabByIdAcrossWorkspaces: () => ({ tab }) },
        },
        {
          provide: AgentMonitorStore,
          useValue: { subagents: signal(new Map()), agents: signal([]) },
        },
        { provide: BackgroundAgentStore, useValue: { agents: signal([]) } },
        {
          provide: PermissionHandlerService,
          useValue: {
            routingTargetRevision: signal(0),
            permissionRequests: signal([]),
            questionRequests: signal([]),
          },
        },
      ],
    });
    service = TestBed.inject(SessionAgentRosterService);
  });

  const main = () => service.roster(TAB_ID)[0];

  it('is the orchestrator on an ordinary tab', () => {
    tab = { id: TAB_ID, status: 'loaded' };
    expect(main()).toMatchObject({ name: 'Orchestrator', status: null });
  });

  it.each<[string, Partial<TabState>, string | null]>([
    ['without a session', {}, null],
    ['after a failed start', { lastTerminalReason: 'api_error' }, 'failed'],
  ])('is the bot on a bot tab %s', (_label, over, status) => {
    tab = { id: TAB_ID, status: 'loaded', bot: BOT, ...over };
    expect(main()).toMatchObject({
      key: 'orchestrator',
      name: 'Reviewer',
      status,
    });
  });

  it('follows a rename of the bot', () => {
    tab = { id: TAB_ID, status: 'streaming', bot: BOT };
    TestBed.inject(BotTabStateStore).set({
      id: BOT.conversationId,
      botName: 'Auditor',
    } as BotConversation);
    expect(main().name).toBe('Auditor');
  });
});
