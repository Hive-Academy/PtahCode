import { TestBed } from '@angular/core/testing';
import type { TabState } from '@ptah-extension/chat-types';
import { SessionId } from '@ptah-extension/shared';
import { ChildTabCloseService } from './child-tab-close.service';
import { ConfirmationDialogService } from './confirmation-dialog.service';
import { ConversationRegistry } from './conversation-registry.service';
import {
  MODEL_REFRESH_CONTROL,
  type ModelRefreshControl,
} from './model-refresh-control';
import { QueuedFollowUpStore } from './queued-follow-up.store';
import { TabManagerService } from './tab-manager.service';
import { TabSessionBinding } from './tab-session-binding.service';
import { TabWorkspacePartitionService } from './tab-workspace-partition.service';

const WS_A = '/ws/a';
const WS_B = '/ws/b';

describe('ChildTabCloseService (TASK_2026_2450)', () => {
  let service: ChildTabCloseService;
  let tabs: TabManagerService;
  let queued: boolean;
  let confirm: jest.SpyInstance;

  beforeEach(() => {
    localStorage.clear();
    queued = false;
    const modelRefresh: jest.Mocked<ModelRefreshControl> = {
      refreshModels: jest.fn().mockResolvedValue(undefined),
    } as jest.Mocked<ModelRefreshControl>;
    TestBed.configureTestingModule({
      providers: [
        ChildTabCloseService,
        TabManagerService,
        TabWorkspacePartitionService,
        ConversationRegistry,
        TabSessionBinding,
        ConfirmationDialogService,
        { provide: MODEL_REFRESH_CONTROL, useValue: modelRefresh },
        {
          provide: QueuedFollowUpStore,
          useValue: { forTab: () => (queued ? [{}] : []) },
        },
      ],
    });
    tabs = TestBed.inject(TabManagerService);
    service = TestBed.inject(ChildTabCloseService);
    confirm = jest.spyOn(TestBed.inject(ConfirmationDialogService), 'confirm');
    tabs.switchWorkspace(WS_A);
  });

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  function loadedTab(): { tabId: string; sdkId: SessionId } {
    const tabId = tabs.createTab('child');
    const sdkId = SessionId.create();
    tabs.attachSession(tabId, sdkId);
    patch(tabId, { status: 'loaded' });
    return { tabId, sdkId };
  }

  /** Sets tab state directly; the public mutators cover only some states. */
  const patch = (tabId: string, changes: Partial<TabState>): void =>
    (
      tabs as unknown as {
        updateTabInternal(id: string, updates: Partial<TabState>): void;
      }
    ).updateTabInternal(tabId, changes);

  const isOpen = (tabId: string): boolean =>
    tabs.findTabByIdAcrossWorkspaces(tabId) !== null;

  it('closes a loaded tab', async () => {
    const { tabId, sdkId } = loadedTab();
    expect(await service.closeIfSafe(tabId, sdkId)).toEqual({
      tabId,
      outcome: 'closed',
    });
    expect(isOpen(tabId)).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([
    ['unsent-input', { isDirty: true }],
    ['live-turn', { status: 'streaming' as const }],
    ['live-turn', { status: 'switching' as const }],
    ['background-work', { status: 'sleeping' as const }],
    ['background-work', { status: 'awaiting-background' as const }],
    ['other-status', { status: 'draft' as const }],
  ])('keeps the tab open with %s for %j', async (reason, changes) => {
    const { tabId, sdkId } = loadedTab();
    patch(tabId, changes);
    expect(await service.closeIfSafe(tabId, sdkId)).toEqual({
      tabId,
      outcome: 'skipped',
      reason,
    });
    expect(isOpen(tabId)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  const tree = (currentMessageId: string | null) =>
    ({ currentMessageId }) as TabState['streamingState'];

  it('keeps a loaded tab with an unsettled message tree', async () => {
    const { tabId, sdkId } = loadedTab();
    patch(tabId, { streamingState: tree('msg-1') });
    const close = jest.spyOn(tabs, 'closeTab');
    expect(await service.closeIfSafe(tabId, sdkId)).toMatchObject({
      reason: 'live-turn',
    });
    expect(close).not.toHaveBeenCalled();
  });

  it('closes a loaded tab whose tree has no current message', async () => {
    const { tabId, sdkId } = loadedTab();
    patch(tabId, { streamingState: tree(null) });
    expect(await service.closeIfSafe(tabId, sdkId)).toMatchObject({
      outcome: 'closed',
    });
  });

  it('reports background-work for awaiting-background with a tree', async () => {
    const { tabId, sdkId } = loadedTab();
    patch(tabId, {
      status: 'awaiting-background',
      streamingState: tree('msg-1'),
    });
    expect(await service.closeIfSafe(tabId, sdkId)).toMatchObject({
      reason: 'background-work',
    });
  });

  it('keeps a tab with a queued follow-up', async () => {
    const { tabId, sdkId } = loadedTab();
    queued = true;
    expect(await service.closeIfSafe(tabId, sdkId)).toMatchObject({
      reason: 'queued-message',
    });
    expect(isOpen(tabId)).toBe(true);
  });

  it('keeps a tab bound to another session', async () => {
    const { tabId } = loadedTab();
    expect(await service.closeIfSafe(tabId, 'other')).toMatchObject({
      reason: 'session-mismatch',
    });
    expect(isOpen(tabId)).toBe(true);
  });

  it('keeps a bound tab when no session is expected', async () => {
    const { tabId } = loadedTab();
    expect(await service.closeIfSafe(tabId, null)).toMatchObject({
      reason: 'session-mismatch',
    });
    expect(isOpen(tabId)).toBe(true);
  });

  it.each([null, ''])(
    'keeps a detached tab (session id %j) when a session is expected',
    async (claudeSessionId) => {
      const { tabId, sdkId } = loadedTab();
      patch(tabId, { claudeSessionId: claudeSessionId as SessionId | null });
      expect(await service.closeIfSafe(tabId, sdkId)).toMatchObject({
        reason: 'session-mismatch',
      });
      expect(isOpen(tabId)).toBe(true);
    },
  );

  it('applies the extra blocker after its own checks', async () => {
    const { tabId, sdkId } = loadedTab();
    expect(
      await service.closeIfSafe(tabId, sdkId, {
        extraBlocker: () => 'permission-prompt',
      }),
    ).toMatchObject({ reason: 'permission-prompt' });
    expect(isOpen(tabId)).toBe(true);
  });

  it('reports not-open for an unknown id', async () => {
    expect(await service.closeIfSafe('missing', null)).toEqual({
      tabId: 'missing',
      outcome: 'not-open',
    });
  });

  it('finds the tab by the expected session id and keeps the requested id', async () => {
    const { tabId, sdkId } = loadedTab();
    expect(await service.closeIfSafe('stale', sdkId)).toEqual({
      tabId: 'stale',
      outcome: 'closed',
    });
    expect(isOpen(tabId)).toBe(false);
  });

  it('closes a tab parked in a background workspace', async () => {
    const { tabId, sdkId } = loadedTab();
    tabs.switchWorkspace(WS_B);
    expect(await service.closeIfSafe(tabId, sdkId)).toMatchObject({
      outcome: 'closed',
    });
    expect(isOpen(tabId)).toBe(false);
  });

  it('closes an unbound tab of the active workspace', async () => {
    const tabId = tabs.createTab('child');
    patch(tabId, { status: 'loaded' });
    expect(await service.closeIfSafe(tabId, null)).toMatchObject({
      outcome: 'closed',
    });
    expect(isOpen(tabId)).toBe(false);
  });

  it('keeps an unbound tab of a background workspace', async () => {
    const tabId = tabs.createTab('child');
    patch(tabId, { status: 'loaded' });
    tabs.switchWorkspace(WS_B);
    expect(await service.closeIfSafe(tabId, null)).toMatchObject({
      reason: 'close-rejected',
    });
    expect(isOpen(tabId)).toBe(true);
  });

  it('reports close-rejected when the close leaves the tab present', async () => {
    const { tabId, sdkId } = loadedTab();
    const close = jest.spyOn(tabs, 'closeTab').mockResolvedValue(undefined);
    expect(await service.closeIfSafe(tabId, sdkId)).toMatchObject({
      reason: 'close-rejected',
    });
    expect(close).toHaveBeenCalledWith(tabId, true);
    expect(isOpen(tabId)).toBe(true);
  });

  it('reports close-rejected when a background close is refused', async () => {
    const { tabId, sdkId } = loadedTab();
    tabs.switchWorkspace(WS_B);
    const close = jest
      .spyOn(tabs, 'closeTabAcrossWorkspaces')
      .mockReturnValue(false);
    expect(await service.closeIfSafe(tabId, sdkId)).toMatchObject({
      reason: 'close-rejected',
    });
    expect(close).toHaveBeenCalledWith(tabId, sdkId);
    expect(isOpen(tabId)).toBe(true);
  });

  it('reports close-error when the close path throws', async () => {
    const { tabId, sdkId } = loadedTab();
    jest.spyOn(tabs, 'closeTab').mockRejectedValue(new Error('boom'));
    expect(await service.closeIfSafe(tabId, sdkId)).toMatchObject({
      reason: 'close-error',
    });
  });

  it('reports not-open when the tab leaves before the close', async () => {
    const { tabId, sdkId } = loadedTab();
    const close = jest.spyOn(tabs, 'closeTab');
    expect(
      await service.closeIfSafe(tabId, sdkId, {
        extraBlocker: () => {
          tabs.forceCloseTab(tabId);
          return null;
        },
      }),
    ).toEqual({ tabId, outcome: 'not-open' });
    expect(close).not.toHaveBeenCalled();
  });
});
