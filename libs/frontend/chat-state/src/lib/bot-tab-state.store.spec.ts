import { TestBed } from '@angular/core/testing';
import type { BotConversation } from '@ptah-extension/shared';
import { BotTabStateStore } from './bot-tab-state.store';

function conversation(
  id: string,
  overrides: Partial<BotConversation> = {},
): BotConversation {
  return {
    id,
    botId: 'helper',
    botName: 'Helper',
    workspaceRoot: '/ws/a',
    phase: 'idle',
    currentRevision: 1,
    activeRun: null,
    queued: [],
    activeLink: null,
    rolloverPrompt: null,
    lastRolloverFailure: null,
    ...overrides,
  };
}

describe('BotTabStateStore', () => {
  let store: BotTabStateStore;

  beforeEach(() => {
    store = TestBed.inject(BotTabStateStore);
  });

  it('updates an accessor taken before the first snapshot', () => {
    const current = store.get('c-1');
    expect(current()).toBeNull();

    store.set(conversation('c-1'));
    expect(current()?.phase).toBe('idle');

    store.set(conversation('c-1', { phase: 'working' }));
    expect(current()?.phase).toBe('working');
  });

  it('clears one conversation and keeps the others', () => {
    store.set(conversation('c-1'));
    store.set(conversation('c-2'));

    store.clear('c-1');
    store.clear('unknown');

    expect(store.get('c-1')()).toBeNull();
    expect(store.get('c-2')()?.id).toBe('c-2');
  });

  it('does not let a late rollover release clear a newer request', () => {
    const finish = store.beginRollover('c-1');
    expect(store.isRolloverPending('c-1')).toBe(true);
    expect(store.isRolloverPending('c-2')).toBe(false);
    store.clear('c-1');
    expect(store.isRolloverPending('c-1')).toBe(false);

    const finishNext = store.beginRollover('c-1');
    finish();
    expect(store.isRolloverPending('c-1')).toBe(true);
    finishNext();
    expect(store.isRolloverPending('c-1')).toBe(false);
  });

  it('hands pending state to rollover pushes even if the reply is delayed', () => {
    const finish = store.beginRollover('c-1');
    store.set(conversation('c-1'));
    expect(store.isRolloverPending('c-1')).toBe(true);
    store.set(conversation('c-1', { phase: 'rolling-over' }));
    expect(store.isRolloverPending('c-1')).toBe(false);
    store.set(conversation('c-1'));
    expect(store.isRolloverPending('c-1')).toBe(false);
    finish();
  });

  const tab = {
    bot: {
      botId: 'helper',
      botName: 'Helper',
      workspaceRoot: '/ws/a',
      conversationId: 'c-1',
    },
  };

  it('drops a reply that is older than a push, and accepts a newer one', () => {
    const older = store.beginRequest();
    store.set(conversation('c-1', { phase: 'working' }));

    expect(store.setFromReply(conversation('c-1'), older)).toBe(false);
    expect(store.get('c-1')()?.phase).toBe('working');
    expect(store.isPushed('c-1')).toBe(true);

    expect(store.setFromReply(conversation('c-1'), store.beginRequest())).toBe(
      true,
    );
    expect(store.get('c-1')()?.phase).toBe('idle');
    expect(store.isPushed('c-1')).toBe(false);
  });

  it('drops the reply of an earlier request after that of a later one', () => {
    const first = store.beginRequest();
    const second = store.beginRequest();
    store.setFromReply(conversation('c-1', { phase: 'working' }), second);
    expect(store.setFromReply(conversation('c-1'), first)).toBe(false);
  });

  it('reads the unavailable state from the snapshot or the mark', () => {
    expect(store.unavailability(tab)).toBeNull();
    store.set(conversation('c-1', { botState: 'disabled' }));
    expect(store.unavailability(tab)).toBe('disabled');
    store.set(conversation('c-1', { botState: 'enabled' }));
    expect(store.unavailability(tab)).toBeNull();
  });

  it('keeps a deleted bot deleted until a newer reply shows it again', () => {
    const older = store.beginRequest();
    store.markUnavailable('c-1', 'deleted');
    store.set(conversation('c-1'));
    expect(store.unavailability(tab)).toBe('deleted');
    expect(store.setFromReply(conversation('c-1'), older)).toBe(false);

    store.setFromReply(conversation('c-1'), store.beginRequest());
    expect(store.unavailability(tab)).toBeNull();
  });

  it('forgets the move to a new session once that session runs', () => {
    store.set(conversation('c-1'));
    expect(store.isRebound('c-1')).toBe(false);
    store.markRebound('c-1');
    store.set(conversation('c-1'));
    expect(store.isRebound('c-1')).toBe(true);
    store.set(conversation('c-1', { phase: 'working' }));
    store.set(conversation('c-1'));
    expect(store.isRebound('c-1')).toBe(false);
  });

  it('matches a submitted draft by its list entries, not by its lists', () => {
    const file = { path: '/ws/a.ts' };
    const image = { id: 'img-1' };
    const draft = () => ({ text: 'hello', files: [file], images: [image] });
    const release = store.beginSubmit('tab-1', draft());

    expect(store.isSubmitting('tab-1', draft())).toBe(true);
    expect(store.isSubmitting('tab-2', draft())).toBe(false);
    expect(
      store.isSubmitting('tab-1', { ...draft(), files: [{ ...file }] }),
    ).toBe(false);
    expect(
      store.isSubmitting('tab-1', { ...draft(), images: [image, image] }),
    ).toBe(false);

    release();
    expect(store.isSubmitting('tab-1', draft())).toBe(false);
  });

  it('resolves the snapshot of a bot tab only', () => {
    const snapshot = conversation('c-1');
    store.set(snapshot);
    const bot = {
      botId: 'helper',
      botName: 'Helper',
      workspaceRoot: '/ws/a',
      conversationId: 'c-1',
    };

    expect(store.snapshotForTab({ bot })).toBe(snapshot);
    expect(
      store.snapshotForTab({ bot: { ...bot, conversationId: 'c-2' } }),
    ).toBeNull();
    expect(store.snapshotForTab({ bot: null })).toBeNull();
    expect(store.snapshotForTab(null)).toBeNull();
  });
});
