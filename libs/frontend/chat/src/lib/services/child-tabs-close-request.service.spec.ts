import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, LoggingService } from '@ptah-extension/core';
import {
  QueuedFollowUpStore,
  TabManagerService,
} from '@ptah-extension/chat-state';
import type { TabState } from '@ptah-extension/chat-types';
import { MessageDispatchService } from './chat-store/message-dispatch.service';
import { ChildTabsCloseRequestService } from './child-tabs-close-request.service';
import { ComposerDraftStore, type ComposerDraft } from './composer-draft.store';

const tab = (id: string, changes: Partial<TabState> = {}): TabState =>
  ({
    id,
    claudeSessionId: `sdk-${id}`,
    status: 'loaded',
    isDirty: false,
    pendingBackgroundTasks: [],
    commandCenterOrigin: undefined,
    ...changes,
  }) as TabState;

const target = (id: string) => ({ tabId: id, sessionId: `sdk-${id}` });

describe('ChildTabsCloseRequestService', () => {
  let open: Map<string, TabState>;
  let permission: boolean;
  let close: jest.Mock;
  let call: jest.Mock;
  let warn: jest.Mock;
  let service: ChildTabsCloseRequestService;

  beforeEach(() => {
    open = new Map([
      ['a', tab('a')],
      ['draft', tab('draft', { isDirty: true })],
      ['live', tab('live', { status: 'streaming' })],
    ]);
    permission = false;
    close = jest.fn(async (id: string) => {
      open.delete(id);
    });
    call = jest.fn().mockResolvedValue({ success: true });
    warn = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: TabManagerService,
          useValue: {
            closeTab: close,
            isTabStreaming: () => false,
            activeWorkspacePath: '/ws',
            findTabByIdAcrossWorkspaces: (id: string) => {
              const found = open.get(id);
              return found ? { tab: found, workspacePath: '/ws' } : null;
            },
            findTabBySessionId: () => null,
            onTabClosed: () => () => undefined,
          },
        },
        {
          provide: MessageDispatchService,
          useValue: { hasPendingPermissionForTab: () => permission },
        },
        { provide: QueuedFollowUpStore, useValue: { forTab: () => [] } },
        { provide: LoggingService, useValue: { warn } },
        { provide: ClaudeRpcService, useValue: { call } },
      ],
    });
    service = TestBed.inject(ChildTabsCloseRequestService);
  });
  afterEach(() => TestBed.resetTestingModule());

  it('checks safety without closing either tab', async () => {
    await service.closeTabs({
      requestId: 'probe',
      tabs: ['a', 'draft'].map((tabId) => ({
        tabId,
        checkSessionId: 'sdk-' + tabId,
      })),
    });
    expect(close).not.toHaveBeenCalled();
    expect(call.mock.calls[0][1].results).toEqual([
      { tabId: 'a', outcome: 'skipped', reason: 'safe-to-close' },
      { tabId: 'draft', outcome: 'skipped', reason: 'unsent-input' },
    ]);
  });
  it('closes safe tabs, keeps the others and replies once', async () => {
    await service.closeTabs({
      requestId: 'r1',
      tabs: ['a', 'draft', 'live', 'gone'].map(target),
    });
    expect(close.mock.calls).toEqual([['a', true]]);
    expect(call.mock.calls).toEqual([
      [
        'session:childTabsCloseResult',
        {
          requestId: 'r1',
          results: [
            { tabId: 'a', outcome: 'closed' },
            { tabId: 'draft', outcome: 'skipped', reason: 'unsent-input' },
            { tabId: 'live', outcome: 'skipped', reason: 'live-turn' },
            { tabId: 'gone', outcome: 'not-open' },
          ],
        },
      ],
    ]);
  });

  it('keeps a tab that has a pending permission prompt', async () => {
    permission = true;
    await service.closeTabs({ requestId: 'r1', tabs: [target('a')] });
    expect(close).not.toHaveBeenCalled();
    expect(call.mock.calls[0][1].results[0].reason).toBe('permission-prompt');
  });

  const draft = (changes: Partial<ComposerDraft>): ComposerDraft => ({
    text: '',
    files: [],
    images: [],
    ...changes,
  });

  it('does not defer a live tab with a draft', async () => {
    TestBed.inject(ComposerDraftStore).save('live', draft({ text: 'unsent' }));
    await service.closeTabs({
      requestId: 'live-probe',
      tabs: [{ tabId: 'live', checkSessionId: 'sdk-live' }],
    });
    expect(call.mock.calls[0][1].results[0].reason).toBe('unsent-input');
    expect(close).not.toHaveBeenCalled();
  });

  it.each([
    ['text', draft({ text: 'hello' })],
    ['whitespace text', draft({ text: '  ' })],
    ['files only', draft({ files: [{} as ComposerDraft['files'][number]] })],
    ['images only', draft({ images: [{} as ComposerDraft['images'][number]] })],
  ])('keeps a tab with a stored draft: %s', async (_name, stored) => {
    TestBed.inject(ComposerDraftStore).save('a', stored);
    await service.closeTabs({ requestId: 'r1', tabs: [target('a')] });
    expect(close).not.toHaveBeenCalled();
    expect(call.mock.calls[0][1].results).toEqual([
      { tabId: 'a', outcome: 'skipped', reason: 'unsent-input' },
    ]);
  });

  it('closes a tab whose stored draft is empty', async () => {
    TestBed.inject(ComposerDraftStore).save('a', draft({}));
    await service.closeTabs({ requestId: 'r1', tabs: [target('a')] });
    expect(close).toHaveBeenCalledWith('a', true);
  });

  it('ignores a repeated requestId, during and after processing', async () => {
    const request = { requestId: 'r1', tabs: [target('a')] };
    await Promise.all([service.closeTabs(request), service.closeTabs(request)]);
    await service.closeTabs(request);
    expect(close).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('answers every readable tab id of an invalid request', async () => {
    await service.closeTabs({
      requestId: 'r1',
      tabs: [{ tabId: 'a', sessionId: 5 }, { nope: true }],
    });
    expect(close).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    expect(call).toHaveBeenCalledWith('session:childTabsCloseResult', {
      requestId: 'r1',
      results: [{ tabId: 'a', outcome: 'skipped', reason: 'invalid-request' }],
    });
  });

  it('rejects more than 50 tabs without a close', async () => {
    await service.closeTabs({
      requestId: 'r1',
      tabs: Array.from({ length: 51 }, () => target('a')),
    });
    expect(close).not.toHaveBeenCalled();
    expect(call.mock.calls[0][1].results).toHaveLength(50);
  });

  it.each([undefined, 'nope', { tabs: [] }, { requestId: '' }])(
    'does not reply without a requestId: %j',
    async (payload) => {
      await service.closeTabs(payload);
      expect(call).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalled();
    },
  );

  it('does not throw when the reply fails', async () => {
    call.mockRejectedValue(new Error('down'));
    await expect(
      service.closeTabs({ requestId: 'r1', tabs: [] }),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });
});
