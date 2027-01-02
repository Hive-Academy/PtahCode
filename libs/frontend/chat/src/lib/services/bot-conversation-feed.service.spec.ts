import { TestBed } from '@angular/core/testing';
import {
  BOTS_BOT_CHANGED_EVENT,
  BOTS_CONVERSATION_CHANGED_EVENT,
  type BotConversation,
} from '@ptah-extension/shared';
import { BotConversationFeed } from './bot-conversation-feed.service';
import { BotTabSyncService } from './bot-tab-sync.service';

const BOT_ID = '55555555-5555-4555-8555-555555555555';
const CONVERSATION: BotConversation = {
  id: '66666666-6666-4666-8666-666666666666',
  botId: BOT_ID,
  botName: 'Helper',
  workspaceRoot: '/ws/a',
  phase: 'idle',
  currentRevision: 1,
  activeRun: null,
  queued: [],
  activeLink: null,
  rolloverPrompt: null,
  lastRolloverFailure: null,
};

describe('BotConversationFeed', () => {
  const apply = jest.fn();
  const applyBotChange = jest.fn();
  let feed: BotConversationFeed;

  beforeEach(() => {
    jest.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        { provide: BotTabSyncService, useValue: { apply, applyBotChange } },
      ],
    });
    feed = TestBed.inject(BotConversationFeed);
  });

  it('passes on a valid conversation snapshot', () => {
    feed.handleMessage({
      type: BOTS_CONVERSATION_CHANGED_EVENT,
      payload: { conversation: CONVERSATION },
    });
    expect(apply).toHaveBeenCalledWith(CONVERSATION);
  });

  it('passes on a change of a bot record', () => {
    const payload = { botId: BOT_ID, state: 'deleted' };
    feed.handleMessage({ type: BOTS_BOT_CHANGED_EVENT, payload });
    expect(applyBotChange).toHaveBeenCalledWith(payload);
  });

  it.each([
    [BOTS_CONVERSATION_CHANGED_EVENT, undefined],
    [
      BOTS_CONVERSATION_CHANGED_EVENT,
      { conversation: { ...CONVERSATION, phase: 'unknown' } },
    ],
    [BOTS_BOT_CHANGED_EVENT, { botId: BOT_ID, state: 'unknown' }],
  ])('drops a malformed %s push', (type, payload) => {
    feed.handleMessage({ type, payload });
    expect(apply).not.toHaveBeenCalled();
    expect(applyBotChange).not.toHaveBeenCalled();
  });
});
