import { TestBed } from '@angular/core/testing';
import {
  createExecutionChatMessage,
  createExecutionNode,
  type ExecutionChatMessage,
  type SessionId,
  type TabId,
} from '@ptah-extension/shared';
import {
  UsageLimitNoticeStore,
  isUsageLimitFailure,
  turnFailureText,
} from './usage-limit-notice.store';

const SESSION = '11111111-1111-4111-8111-111111111111' as SessionId;
const CLAUDE = 'claude-cli';
const OTHER = '22222222-2222-4222-8222-222222222222' as SessionId;

function user(id: string): ExecutionChatMessage {
  return createExecutionChatMessage({ id, role: 'user', rawContent: id });
}

function answer(content: string, sessionId = SESSION): ExecutionChatMessage {
  return createExecutionChatMessage({
    id: 'a',
    role: 'assistant',
    sessionId,
    streamingState: createExecutionNode({
      id: 'm',
      type: 'message',
      children: [createExecutionNode({ id: 't', type: 'text', content })],
    }),
  });
}

function tab(messages: ExecutionChatMessage[], sessionId = SESSION) {
  return { id: 'tab-1' as TabId, claudeSessionId: sessionId, messages };
}

describe('isUsageLimitFailure', () => {
  it.each([
    // Claude: "You've hit your " + limit + " · resets " + time.
    "You've hit your session limit \u00b7 resets 3pm",
    "You've hit your weekly limit \u00b7 resets Oct 3 at 9am",
    "You've hit your Opus limit",
    "You've hit your monthly spend limit \u00b7 /usage-credits to raise it",
    "You're out of usage credits. Switch to another model to continue.",
    "You're out of extra usage",
    // Codex, written by codex-chat-events.ts.
    'Usage limit reached. Try again after 2026-11-02T13:00:00.000Z.',
    'Usage limit reached. Check your plan limits before trying again.',
    'Grok is rate limited: Weekly usage limit reached',
    "429 You've reached your 5-hour usage limit",
    'Error: You exceeded your current quota, please check your plan',
    // Antigravity and Gemini.
    'Error 429 RESOURCE_EXHAUSTED: quota exceeded, reset after 144h24m50s.',
    'Error 429 RESOURCE_EXHAUSTED: quota exceeded, reset after 1h.',
    'Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 123h26m56s.',
    'You exceeded your current quota. quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier. Please retry in 23.5s.',
    'Grok is rate limited: Weekly usage limit reached. It resets in 1 day.',
    'You have exhausted your capacity on this model. Your quota will reset after 18h31m10s.',
    'insufficient_quota',
    'Your credit balance is too low',
  ])('accepts %p', (text) => expect(isUsageLimitFailure(text)).toBe(true));

  it.each([
    'Connection lost',
    'API Error: Request rejected (429) \u00b7 this may be a temporary capacity issue.',
    'API Error: Server is temporarily limiting requests (not your usage limit)',
    "429 This request would exceed your organization's rate limit of 30,000 input tokens per minute",
    'Context limit reached for this model',
    '429 RESOURCE_EXHAUSTED',
    'RESOURCE_EXHAUSTED: Resource has been exhausted (e.g. check quota).',
    'Error 429 RESOURCE_EXHAUSTED: quota exceeded, reset after 30s.',
    'You exceeded your current quota. Please retry in 12.5s.',
    "Quota exceeded for metric 'Requests' and limit 'Requests per minute'",
    'Quota exceeded. quotaId: GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
    'RESOURCE_EXHAUSTED: quota exceeded, "retryDelay": "34s"',
    'Quota exceeded. Retry-After: 30',
    'You have exhausted your capacity on this model. Your quota will reset after 31s.',
    'RESOURCE_EXHAUSTED: MODEL_CAPACITY_EXHAUSTED',
    '',
    null,
  ])('refuses %p', (text) => expect(isUsageLimitFailure(text)).toBe(false));

  it('accepts only the billing code without a text', () => {
    expect(isUsageLimitFailure(null, 'rate_limit')).toBe(false);
    expect(isUsageLimitFailure(null, 'billing_error')).toBe(true);
    expect(isUsageLimitFailure(null, 'server_error')).toBe(false);
  });
});

describe('turnFailureText', () => {
  it("adds Claude's message for a rate limit only", () => {
    const parts = {
      errorDetails: '429 raw',
      lastAssistantMessage: "You've hit your session limit",
    };
    expect(turnFailureText({ ...parts, error: 'rate_limit' })).toBe(
      "429 raw\nYou've hit your session limit",
    );
    expect(turnFailureText({ ...parts, error: 'server_error' })).toBe(
      '429 raw',
    );
  });
});

describe('UsageLimitNoticeStore', () => {
  let store: UsageLimitNoticeStore;

  beforeEach(() => {
    TestBed.resetTestingModule();
    store = TestBed.inject(UsageLimitNoticeStore);
  });

  it('keeps a recorded limit until the next prompt', () => {
    store.recordFailure(tab([user('u1')]), 'Usage limit reached');
    const key = store.noticeKey(tab([user('u1')]), CLAUDE);
    expect(key).not.toBeNull();
    expect(store.noticeKey(tab([user('u1'), user('u2')]), CLAUDE)).toBeNull();
  });

  it('gives a new key for a limit on a later prompt', () => {
    store.recordFailure(tab([user('u1')]), 'Usage limit reached');
    const first = store.noticeKey(tab([user('u1')]), CLAUDE);
    store.recordFailure(tab([user('u1'), user('u2')]), 'Usage limit reached');
    expect(store.noticeKey(tab([user('u1'), user('u2')]), CLAUDE)).not.toBe(
      first,
    );
  });

  it('does not apply to another chat in the same tab', () => {
    store.recordFailure(tab([user('u1')]), 'Usage limit reached');
    expect(store.noticeKey(tab([user('u1')], OTHER), CLAUDE)).toBeNull();
  });

  it('reads the failure block of a provider session only', () => {
    const failed = tab([user('u1'), answer('Error: Quota exceeded')]);
    for (const id of [
      'antigravity-cli',
      'gemini-api',
      'kimi-cli',
      'copilot-cli',
    ]) {
      expect(store.noticeKey(failed, id)).not.toBeNull();
    }
    for (const id of [CLAUDE, 'anthropic', 'openai-codex', 'codex-api', null]) {
      expect(store.noticeKey(failed, id)).toBeNull();
    }
  });

  it('does not read the old error that a new chat keeps on the tab', () => {
    const messages = [user('u1'), answer('Error: Quota exceeded')];
    expect(store.noticeKey(tab(messages), 'kimi-cli')).not.toBeNull();
    expect(store.noticeKey(tab(messages, OTHER), 'kimi-cli')).toBeNull();
  });

  it('never reads model prose as a limit', () => {
    expect(
      store.noticeKey(
        tab([user('u1'), answer('Your usage limit reached means ...')]),
        'antigravity-cli',
      ),
    ).toBeNull();
  });
});
