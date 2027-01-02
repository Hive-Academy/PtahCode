/**
 * ClosedTabSessionEnderService (TASK_2026_592, #1577) — closing an orphaned
 * tab ends its backend session with exactly one `chat:abort`; closing a tab
 * whose session is still shown elsewhere sends exactly one `chat:tab-closed`
 * instead, and nothing else does.
 *
 * Signal-driven fake TabManager (mirrors transcript-retention.service.spec.ts):
 * each test sets `closedTab` and flushes effects with `TestBed.tick()`.
 */

import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  ConfirmationDialogService,
  ConversationRegistry,
  MODEL_REFRESH_CONTROL,
  TabManagerService,
  TabSessionBinding,
  TabWorkspacePartitionService,
  type ClosedTabEvent,
  type ModelRefreshControl,
} from '@ptah-extension/chat-state';
import { SessionId } from '@ptah-extension/shared';
import type { Target } from '@ptah-extension/chat-types';
import {
  ComposerDraftStore,
  TARGET_DRAFTS_KEY_PREFIX,
} from './composer-draft.store';
import { ClosedTabSessionEnderService } from './closed-tab-session-ender.service';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';

interface Harness {
  closedTab: ReturnType<typeof signal<ClosedTabEvent | null>>;
  emitClosedTab: (event: ClosedTabEvent) => void;
  rpcCall: jest.Mock;
  findTabsBySessionId: jest.Mock;
  findContainingSession: jest.Mock;
  surfacesFor: jest.Mock;
}

function makeHarness(initial: ClosedTabEvent | null = null): Harness {
  const closedTab = signal<ClosedTabEvent | null>(initial);
  const listeners = new Set<(event: ClosedTabEvent) => void>();
  const rpcCall = jest.fn().mockResolvedValue({ success: true });
  // Default: the closed tab is gone and no other tab holds the session.
  const findTabsBySessionId = jest.fn().mockReturnValue([]);
  // Default: no conversation record (StreamRouter already removed it).
  const findContainingSession = jest.fn().mockReturnValue(null);
  const surfacesFor = jest.fn().mockReturnValue([]);

  TestBed.configureTestingModule({
    providers: [
      {
        provide: TabManagerService,
        useValue: {
          closedTab: closedTab.asReadonly(),
          onTabClosed: (listener: (event: ClosedTabEvent) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          sessionViewOnClose: TabManagerService.prototype.sessionViewOnClose,
          conversationRegistry: { findContainingSession },
          tabSessionBinding: { surfacesFor },
          findTabsBySessionId,
          tabs: () => [],
          findBackgroundTabsBySessionId: () => [],
        },
      },
      { provide: ClaudeRpcService, useValue: { call: rpcCall } },
    ],
  });
  TestBed.inject(ClosedTabSessionEnderService);
  TestBed.tick();

  return {
    closedTab,
    emitClosedTab: (event) => {
      closedTab.set(event);
      for (const listener of listeners) listener(event);
    },
    rpcCall,
    findTabsBySessionId,
    findContainingSession,
    surfacesFor,
  };
}

function close(
  h: Harness,
  evt: Partial<ClosedTabEvent> & Pick<ClosedTabEvent, 'tabId'>,
): void {
  h.emitClosedTab({ sessionId: SESSION_A, kind: 'close', ...evt });
  TestBed.tick();
}

/** Let the `.catch` of a rejected RPC promise run. */
const flushMicrotasks = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

describe('ClosedTabSessionEnderService', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
    TestBed.resetTestingModule();
  });

  it('sends nothing before any tab closes', () => {
    const h = makeHarness();
    expect(h.rpcCall).not.toHaveBeenCalled();
  });

  it('ignores a close event recorded before the service was created', () => {
    const h = makeHarness({
      tabId: 'old',
      sessionId: SESSION_A,
      kind: 'close',
    });

    expect(h.rpcCall).not.toHaveBeenCalled();

    close(h, { tabId: 't1', sessionId: SESSION_B });

    expect(h.rpcCall).toHaveBeenCalledTimes(1);
    expect(h.rpcCall).toHaveBeenCalledWith('chat:abort', {
      sessionId: SESSION_B,
      source: 'tab-close',
      tabId: 't1',
      stillDisplayed: false,
    });
  });

  it('idle close with a real session sends exactly one chat:abort for that session', () => {
    const h = makeHarness();

    close(h, { tabId: 't1' });

    expect(h.rpcCall).toHaveBeenCalledTimes(1);
    expect(h.rpcCall).toHaveBeenCalledWith('chat:abort', {
      sessionId: SESSION_A,
      source: 'tab-close',
      tabId: 't1',
      stillDisplayed: false,
    });
    expect(h.findTabsBySessionId).toHaveBeenCalledWith(SESSION_A);
  });

  it('handles two closes in the same tick exactly once each', () => {
    const h = makeHarness();

    h.emitClosedTab({ tabId: 't1', sessionId: SESSION_A, kind: 'close' });
    h.emitClosedTab({ tabId: 't2', sessionId: SESSION_B, kind: 'close' });

    expect(h.rpcCall).toHaveBeenCalledTimes(2);
    expect(h.rpcCall).toHaveBeenNthCalledWith(1, 'chat:abort', {
      sessionId: SESSION_A,
      source: 'tab-close',
      tabId: 't1',
      stillDisplayed: false,
    });
    expect(h.rpcCall).toHaveBeenNthCalledWith(2, 'chat:abort', {
      sessionId: SESSION_B,
      source: 'tab-close',
      tabId: 't2',
      stillDisplayed: false,
    });
  });

  it('streamAbortDispatched: true sends no RPC (the abort listener already did)', () => {
    const h = makeHarness();

    close(h, { tabId: 't1', streamAbortDispatched: true });

    expect(h.rpcCall).not.toHaveBeenCalled();
  });

  it('streamAbortDispatched: false still ends the session', () => {
    const h = makeHarness();

    close(h, { tabId: 't1', streamAbortDispatched: false });

    expect(h.rpcCall).toHaveBeenCalledTimes(1);
  });

  it('kind forceClose (pop-out transfer) sends no RPC', () => {
    const h = makeHarness();

    close(h, { tabId: 't1', kind: 'forceClose' });

    expect(h.rpcCall).not.toHaveBeenCalled();
  });

  it('kind reset (/clear) releases the previous binding without stopping the session', () => {
    const h = makeHarness();

    close(h, { tabId: 't1', kind: 'reset' });

    expect(h.rpcCall).toHaveBeenCalledWith('chat:tab-closed', {
      tabId: 't1',
      sessionId: SESSION_A,
    });
  });

  it('sessionId null sends no RPC', () => {
    const h = makeHarness();

    close(h, { tabId: 't1', sessionId: null });

    expect(h.rpcCall).not.toHaveBeenCalled();
  });

  it('empty sessionId sends no RPC', () => {
    const h = makeHarness();

    close(h, { tabId: 't1', sessionId: '' });

    expect(h.rpcCall).not.toHaveBeenCalled();
  });

  it('a session still held by another tab sends chat:tab-closed, not chat:abort', () => {
    const h = makeHarness();
    h.findTabsBySessionId.mockReturnValue([
      { id: 'tile-tab', claudeSessionId: SESSION_A },
    ]);

    close(h, { tabId: 't1' });

    expect(h.rpcCall).toHaveBeenCalledTimes(1);
    expect(h.rpcCall).toHaveBeenCalledWith('chat:tab-closed', {
      tabId: 't1',
      sessionId: SESSION_A,
    });
  });

  it('ends the session when its listener runs before the router unbinds the closing tab', () => {
    const h = makeHarness();
    // The closed tab remains in the binding lookup at notification time.
    h.findTabsBySessionId.mockReturnValue([
      { id: 't1', claudeSessionId: SESSION_A },
    ]);

    close(h, { tabId: 't1' });

    expect(h.rpcCall).toHaveBeenCalledWith('chat:abort', {
      sessionId: SESSION_A,
      source: 'tab-close',
      tabId: 't1',
      stillDisplayed: false,
    });
  });

  it('a session still bound to a non-tab surface sends chat:tab-closed, not chat:abort', () => {
    const h = makeHarness();
    h.findContainingSession.mockReturnValue({ id: 'conv-1' });
    h.surfacesFor.mockReturnValue(['surface-wizard']);

    close(h, { tabId: 't1' });

    expect(h.findContainingSession).toHaveBeenCalledWith(SESSION_A);
    expect(h.surfacesFor).toHaveBeenCalledWith('conv-1');
    expect(h.rpcCall).toHaveBeenCalledTimes(1);
    expect(h.rpcCall).toHaveBeenCalledWith('chat:tab-closed', {
      tabId: 't1',
      sessionId: SESSION_A,
    });
  });

  it('chat:tab-closed rejection is logged, never thrown, and the next close still sends', async () => {
    const h = makeHarness();
    h.findTabsBySessionId.mockReturnValue([
      { id: 'tile-tab', claudeSessionId: SESSION_A },
    ]);
    const failure = new Error('backend down');
    h.rpcCall.mockRejectedValueOnce(failure);

    expect(() => close(h, { tabId: 't1' })).not.toThrow();
    await flushMicrotasks();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[ClosedTabSessionEnder]'),
      { tabId: 't1', sessionId: SESSION_A, error: failure },
    );

    h.findTabsBySessionId.mockReturnValue([]);
    close(h, { tabId: 't2', sessionId: SESSION_B });

    expect(h.rpcCall).toHaveBeenCalledTimes(2);
    expect(h.rpcCall).toHaveBeenLastCalledWith('chat:abort', {
      sessionId: SESSION_B,
      source: 'tab-close',
      tabId: 't2',
      stillDisplayed: false,
    });
  });

  it('a conversation record with no surfaces left still ends the session', () => {
    const h = makeHarness();
    h.findContainingSession.mockReturnValue({ id: 'conv-1' });
    h.surfacesFor.mockReturnValue([]);

    close(h, { tabId: 't1' });

    expect(h.rpcCall).toHaveBeenCalledTimes(1);
  });

  it('an RPC rejection is logged, never thrown, and the next close still sends', async () => {
    const h = makeHarness();
    const failure = new Error('backend down');
    h.rpcCall.mockRejectedValueOnce(failure);

    expect(() => close(h, { tabId: 't1' })).not.toThrow();
    await flushMicrotasks();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[ClosedTabSessionEnder]'),
      { tabId: 't1', sessionId: SESSION_A, error: failure },
    );

    close(h, { tabId: 't2', sessionId: SESSION_B });

    expect(h.rpcCall).toHaveBeenCalledTimes(2);
    expect(h.rpcCall).toHaveBeenLastCalledWith('chat:abort', {
      sessionId: SESSION_B,
      source: 'tab-close',
      tabId: 't2',
      stillDisplayed: false,
    });
  });

  it('a synchronous RPC throw is logged, never thrown, and the next close still sends', () => {
    const h = makeHarness();
    const failure = new Error('transport not ready');
    h.rpcCall.mockImplementationOnce(() => {
      throw failure;
    });

    expect(() => close(h, { tabId: 't1' })).not.toThrow();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[ClosedTabSessionEnder]'),
      { tabId: 't1', sessionId: SESSION_A, error: failure },
    );

    close(h, { tabId: 't2', sessionId: SESSION_B });

    expect(h.rpcCall).toHaveBeenCalledTimes(2);
    expect(h.rpcCall).toHaveBeenLastCalledWith('chat:abort', {
      sessionId: SESSION_B,
      source: 'tab-close',
      tabId: 't2',
      stillDisplayed: false,
    });
  });

  it('two sequential closes send two RPCs, one per session', () => {
    const h = makeHarness();

    close(h, { tabId: 't1', sessionId: SESSION_A });
    close(h, { tabId: 't2', sessionId: SESSION_B });

    expect(h.rpcCall).toHaveBeenCalledTimes(2);
    expect(h.rpcCall.mock.calls.map((c) => c[1].sessionId)).toEqual([
      SESSION_A,
      SESSION_B,
    ]);
  });
});

/**
 * Switch safety with the REAL TabManagerService and partition service: only
 * ClaudeRpcService is mocked. A workspace switch must never end a session;
 * closing an idle tab ends exactly its own.
 */
describe('ClosedTabSessionEnderService with the real TabManagerService', () => {
  const WS_A = '/ws/a';
  const WS_B = '/ws/b';
  let rpcCall: jest.Mock;
  let tabManager: TabManagerService;

  beforeEach(() => {
    localStorage.clear();
    rpcCall = jest.fn().mockResolvedValue({ success: true });
    const modelRefresh: jest.Mocked<ModelRefreshControl> = {
      refreshModels: jest.fn().mockResolvedValue(undefined),
    } as jest.Mocked<ModelRefreshControl>;
    TestBed.configureTestingModule({
      providers: [
        TabManagerService,
        TabWorkspacePartitionService,
        ConversationRegistry,
        TabSessionBinding,
        ConfirmationDialogService,
        { provide: MODEL_REFRESH_CONTROL, useValue: modelRefresh },
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
      ],
    });
    tabManager = TestBed.inject(TabManagerService);
    TestBed.inject(ClosedTabSessionEnderService);
    TestBed.tick();
  });

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  it('switching workspaces sends no chat:abort; closing an idle tab sends exactly one', async () => {
    const sessKeep = SessionId.create();
    const sessClose = SessionId.create();
    const sessB = SessionId.create();

    tabManager.switchWorkspace(WS_A);
    const keepTab = tabManager.createTab('keep');
    tabManager.attachSession(keepTab, sessKeep);
    const closeTab = tabManager.createTab('close');
    tabManager.attachSession(closeTab, sessClose);
    TestBed.tick();

    tabManager.switchWorkspace(WS_B);
    const bTab = tabManager.createTab('b');
    tabManager.attachSession(bTab, sessB);
    TestBed.tick();
    tabManager.switchWorkspace(WS_A);
    TestBed.tick();

    expect(rpcCall).not.toHaveBeenCalled();

    await tabManager.closeTab(closeTab);
    TestBed.tick();

    expect(rpcCall).toHaveBeenCalledTimes(1);
    expect(rpcCall).toHaveBeenCalledWith('chat:abort', {
      sessionId: sessClose,
      source: 'tab-close',
      tabId: closeTab,
      stillDisplayed: false,
    });
    expect(tabManager.tabs().map((t) => t.id)).toEqual([keepTab]);
  });

  describe('a tab that is not a local chat', () => {
    const location = {
      machineId: 'machine-1',
      workerId: 'worker-1',
      label: 'Box',
      workspaceId: 'workspace-1',
      workspaceLabel: 'Project',
    };
    const DRAFT: Target = {
      kind: 'remote',
      location,
      binding: { phase: 'draft' },
    };

    function move(tabId: string, ...targets: Target[]): void {
      for (const target of targets) {
        const owner = tabManager.resolveTabOwner(tabId);
        expect(owner && tabManager.replaceTabOwner(owner, target)).toBeTruthy();
      }
    }

    /** Close and create the injector again over the same localStorage. */
    function restart(): void {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          {
            provide: MODEL_REFRESH_CONTROL,
            useValue: { refreshModels: jest.fn().mockResolvedValue(undefined) },
          },
          { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        ],
      });
      tabManager = TestBed.inject(TabManagerService);
      TestBed.inject(ClosedTabSessionEnderService);
      tabManager.switchWorkspace(WS_A);
    }

    const text = (value: string) => ({ text: value, files: [], images: [] });

    it('sends nothing on close, while a local tab shows the same session id', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation();
      tabManager.switchWorkspace(WS_A);
      const local = tabManager.createTab('local');
      tabManager.attachSession(local, SESSION_A);
      const signal = tabManager.createAbortController(local);
      const remote = tabManager.createTab('remote');
      move(
        remote,
        DRAFT,
        {
          kind: 'remote',
          location,
          binding: { phase: 'starting', operationId: 'op-1' },
        },
        {
          kind: 'remote',
          location,
          binding: { phase: 'bound', sessionId: SESSION_A },
        },
      );

      await tabManager.closeTab(remote);
      expect(tabManager.tabs()).toHaveLength(2);

      tabManager.registerRemoteTabClose(() => Promise.resolve(true));
      await tabManager.closeTab(remote);
      TestBed.tick();

      expect(tabManager.tabs().map((tab) => tab.id)).toEqual([local]);
      expect(signal.aborted).toBe(false);
      expect(rpcCall).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('sends nothing for a remote close event that carries a session id', () => {
      TestBed.resetTestingModule();
      const h = makeHarness();
      const target = DRAFT;
      close(h, {
        tabId: 't1',
        remoteOwner: { tabId: 't1', ownerId: 'o', revision: 0, target },
      });
      expect(h.rpcCall).not.toHaveBeenCalled();
    });

    it('keeps the draft over a workspace switch and a restart, and a local draft in memory only', () => {
      tabManager.switchWorkspace(WS_A);
      const local = tabManager.createTab('local');
      const remote = tabManager.createTab('remote');
      let drafts = TestBed.inject(ComposerDraftStore);
      drafts.save(local, text('local text'));
      drafts.save(remote, text('typed before the machine was chosen'));
      move(remote, DRAFT);
      expect(drafts.protect(remote)).toBe(true);
      tabManager.switchWorkspace(WS_B);
      drafts.save(remote, text('typed after'));
      const { revision } = drafts.draftRef(remote);

      restart();
      drafts = TestBed.inject(ComposerDraftStore);
      expect(drafts.get(remote)?.text).toBe('typed after');
      expect(drafts.draftRef(remote)).toEqual({
        tabId: remote,
        revision,
        dirty: true,
      });
      expect(drafts.get(local)).toBeUndefined();
    });

    it('clears only the submitted revision, also after a restart', () => {
      tabManager.switchWorkspace(WS_A);
      const id = tabManager.createTab('remote');
      move(id, DRAFT);
      let drafts = TestBed.inject(ComposerDraftStore);
      drafts.save(id, text('first'));
      const first = drafts.draftRef(id);
      drafts.save(id, text('first'));
      expect(drafts.draftRef(id)).toEqual(first);
      drafts.clear(id);

      restart();
      drafts = TestBed.inject(ComposerDraftStore);
      drafts.save(id, text('second'));
      expect(drafts.clearSubmitted(first)).toBe(false);
      expect(drafts.get(id)?.text).toBe('second');
      expect(drafts.clearSubmitted(drafts.draftRef(id))).toBe(true);
      expect(drafts.get(id)).toBeUndefined();
    });

    it('removes the stored draft when the tab closes or becomes local', async () => {
      tabManager.switchWorkspace(WS_A);
      const drafts = TestBed.inject(ComposerDraftStore);
      const stored = () =>
        Object.keys(localStorage).filter((key) => key.includes('draft'));
      const closing = tabManager.createTab('closing');
      const back = tabManager.createTab('back');
      for (const id of [closing, back]) {
        move(id, DRAFT);
        drafts.save(id, text('text'));
      }
      expect(stored()).toHaveLength(2);

      move(back, { kind: 'local', workspaceKey: WS_A, sessionId: null });
      drafts.protect(back);
      expect(drafts.get(back)?.text).toBe('text');
      tabManager.registerRemoteTabClose(() => Promise.resolve(true));
      await tabManager.closeTab(closing);
      expect(stored()).toEqual([]);
    });

    it('reports a draft that storage refused, and skips an unreadable one', () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation();
      localStorage.setItem(`${TARGET_DRAFTS_KEY_PREFIX}bad`, '{');
      localStorage.setItem(`${TARGET_DRAFTS_KEY_PREFIX}old`, '{"version":0}');
      tabManager.switchWorkspace(WS_A);
      const id = tabManager.createTab('remote');
      move(id, DRAFT);
      const drafts = TestBed.inject(ComposerDraftStore);
      expect(drafts.get('bad')).toBeUndefined();

      const setItem = jest
        .spyOn(Storage.prototype, 'setItem')
        .mockImplementation(() => {
          throw new Error('quota');
        });
      drafts.save(id, text('text'));
      expect(drafts.protect(id)).toBe(false);
      setItem.mockRestore();
      expect(drafts.get(id)?.text).toBe('text');
      expect(drafts.protect(id)).toBe(true);
      warn.mockRestore();
    });
  });
});
