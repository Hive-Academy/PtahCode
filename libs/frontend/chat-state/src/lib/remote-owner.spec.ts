/**
 * Tabs that are not local chats, with the real TabManagerService and partition
 * service: ownership, partitions, restore and close. Production code creates no
 * such tab yet, so each test moves a fresh local tab with `replaceTabOwner`.
 */

import { TestBed } from '@angular/core/testing';
import type { Binding, TabState, Target } from '@ptah-extension/chat-types';
import { SessionId } from '@ptah-extension/shared';
import { ConfirmationDialogService } from './confirmation-dialog.service';
import { MODEL_REFRESH_CONTROL } from './model-refresh-control';
import {
  TabManagerService,
  type ClosedTabEvent,
  type RemoteTabClose,
} from './tab-manager.service';
import type { TabOwner } from './tab-owner';

const WS_A = '/ws/a';
const WS_B = '/ws/b';
const SESSION = SessionId.from('11111111-1111-4111-8111-111111111111');
const place = {
  machineId: 'machine-1',
  workerId: 'worker-1',
  label: 'Box',
  workspaceId: 'workspace-1',
  workspaceLabel: 'Project',
};
const work = { workspaceId: 'workspace-1', workId: 'work-1', generation: 1 };

function remote(binding: Binding, over: Partial<typeof place> = {}): Target {
  return { kind: 'remote', location: { ...place, ...over }, binding };
}
const DRAFT = remote({ phase: 'draft' });
const STARTING = remote({ phase: 'starting', operationId: 'op-1' });
const UNBOUND = remote({ phase: 'unbound', work });
const BOUND = remote({ phase: 'bound', sessionId: SESSION });

describe('tabs that are not local chats', () => {
  let tabs: TabManagerService;
  let confirm: jest.Mock;
  let closed: ClosedTabEvent[];

  /** A new injector over the same localStorage, as after an app restart. */
  function restart(): void {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: ConfirmationDialogService, useValue: { confirm } },
        {
          provide: MODEL_REFRESH_CONTROL,
          useValue: { refreshModels: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    });
    tabs = TestBed.inject(TabManagerService);
    closed = [];
    tabs.onTabClosed((event) => closed.push(event));
  }

  function ownerOf(tabId: string): TabOwner {
    const owner = tabs.resolveTabOwner(tabId);
    if (!owner) throw new Error(`Tab ${tabId} has no owner.`);
    return owner;
  }

  function move(tabId: string, ...targets: Target[]): TabOwner {
    for (const target of targets) {
      if (!tabs.replaceTabOwner(ownerOf(tabId), target))
        throw new Error(`Refused: ${JSON.stringify(target)}`);
    }
    return ownerOf(tabId);
  }

  function find(tabId: string): TabState | undefined {
    return tabs.findTabByIdAcrossWorkspaces(tabId)?.tab;
  }

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    confirm = jest.fn().mockResolvedValue(true);
    restart();
    tabs.switchWorkspace(WS_A);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.restoreAllMocks();
    jest.useRealTimers();
    localStorage.clear();
  });

  describe('owner', () => {
    it('keeps one snapshot until the identity of the tab changes', () => {
      const id = tabs.createTab('Local');
      const first = ownerOf(id);

      tabs.renameTab(id, 'Renamed');
      expect(tabs.resolveTabOwner(id)).toBe(first);

      tabs.attachSession(id, SESSION);
      tabs.detachSessionAndMarkLoaded(id);
      expect(ownerOf(id).ownerId).toBe(first.ownerId);
      expect(ownerOf(id).revision).toBeGreaterThanOrEqual(1);
      expect(tabs.replaceTabOwner(first, DRAFT)).toBeNull();
    });

    it('advances the revision for each session change that nobody read', () => {
      const id = tabs.createTab('Local');
      const first = ownerOf(id);
      tabs.attachSession(id, SESSION);
      tabs.applyNewConversationDraft(id, 'again');

      expect(ownerOf(id).target).toEqual(first.target);
      expect(ownerOf(id).revision).toBe(2);
    });

    it('returns null for an unknown tab and never another one', () => {
      tabs.createTab('Local');
      expect(tabs.resolveTabOwner('missing')).toBeNull();
    });

    it('walks a chat from its draft to one bound session', () => {
      const id = tabs.createTab('Chat');
      const bound = move(id, DRAFT, STARTING, UNBOUND, BOUND);

      expect(bound.revision).toBe(4);
      expect(find(id)).toMatchObject({ target: BOUND, claudeSessionId: null });
      expect(tabs.findTabBySessionId(SESSION)).toBeNull();
      expect(tabs.activeTabId()).toBe(id);
    });

    it('refuses a stale owner', () => {
      const id = tabs.createTab('Chat');
      const stale = ownerOf(id);
      move(id, DRAFT);
      expect(tabs.replaceTabOwner(stale, DRAFT)).toBeNull();
      expect(find(id)?.target).toEqual(DRAFT);
    });

    it('lets a draft, and a refused start, change the destination', () => {
      const other = remote({ phase: 'draft' }, { workspaceId: 'workspace-2' });
      const id = tabs.createTab('Chat');
      move(id, DRAFT, other, DRAFT, STARTING, DRAFT, {
        kind: 'choosing',
        machine: { machineId: 'm', workerId: 'w', label: 'Other' },
      });
      move(id, { kind: 'local', workspaceKey: WS_A, sessionId: null });

      expect(find(id)?.target).toBeUndefined();
    });

    it.each<[string, Target[], Target]>([
      ['a place change after start', [DRAFT, STARTING], draftOn('machine-2')],
      [
        'another operation',
        [DRAFT, STARTING],
        remote({ phase: 'starting', operationId: 'op-2' }),
      ],
      ['local after start', [DRAFT, STARTING], localTarget(WS_A)],
      ['a new draft of admitted work', [DRAFT, STARTING, UNBOUND], DRAFT],
      [
        'another work generation',
        [DRAFT, STARTING, UNBOUND],
        remote({ phase: 'unbound', work: { ...work, generation: 2 } }),
      ],
      [
        'a second session',
        [DRAFT, STARTING, BOUND],
        remote({ phase: 'bound', sessionId: 'session-2' }),
      ],
      ['a start without a draft', [], STARTING],
      ['a session without a start', [DRAFT], BOUND],
      ['another local folder', [DRAFT], localTarget(WS_B)],
    ])('refuses %s', (_name, path, target) => {
      const id = tabs.createTab('Chat');
      const owner = path.length ? move(id, ...path) : ownerOf(id);
      expect(tabs.replaceTabOwner(owner, target)).toBeNull();
      expect(tabs.resolveTabOwner(id)).toBe(owner);
    });

    it('refuses to move a local chat that has sent, or is sending', () => {
      const sent = tabs.createTab('Sent');
      tabs.applyNewConversationDraft(sent, 'hello');
      expect(tabs.replaceTabOwner(ownerOf(sent), DRAFT)).toBeNull();

      const sending = tabs.createTab('Sending');
      tabs.createAbortController(sending);
      expect(tabs.replaceTabOwner(ownerOf(sending), DRAFT)).toBeNull();
    });

    it('accepts new labels after a pairing refresh on the same worker only', () => {
      const id = tabs.createTab('Chat');
      const before = move(id, DRAFT, STARTING, BOUND);
      const binding: Binding = { phase: 'bound', sessionId: SESSION };

      expect(
        tabs.replaceTabOwner(before, remote(binding, { workerId: 'worker-2' })),
      ).toBeNull();
      expect(
        tabs.replaceTabOwner(
          before,
          remote(binding, { machineId: 'machine-2' }),
        ),
      ).toBeNull();

      const after = move(id, remote(binding, { label: 'Renamed box' }));
      expect(after.ownerId).toBe(before.ownerId);
      expect(after.revision).toBe(before.revision + 1);
      expect(tabs.replaceTabOwner(before, BOUND)).toBeNull();
    });

    it('drops the owner with its tab', async () => {
      const id = tabs.createTab('Chat');
      const owner = move(id, DRAFT);
      tabs.registerRemoteTabClose(() => Promise.resolve(true));
      await tabs.closeTab(id);

      expect(tabs.resolveTabOwner(id)).toBeNull();
      expect(tabs.replaceTabOwner(owner, STARTING)).toBeNull();
    });
  });

  describe('local writes', () => {
    it('refuses a local session id and a direct target write', () => {
      const id = tabs.createTab('Chat');
      move(id, DRAFT, STARTING);

      tabs.attachSession(id, SESSION);
      tabs.rebindTabSession(id, SESSION, 'Other');
      expect(find(id)).toMatchObject({ claudeSessionId: null, title: 'Chat' });
      expect(tabs.findTabBySessionId(SESSION)).toBeNull();

      tabs.switchWorkspace(WS_B);
      expect(tabs.updateBackgroundTab(id, { claudeSessionId: SESSION })).toBe(
        false,
      );
      expect(tabs.updateBackgroundTab(id, { target: undefined })).toBe(false);
      expect(find(id)?.target).toEqual(STARTING);
    });

    it('ignores a reset, a transfer and a hand-off close', async () => {
      const id = tabs.createTab('Chat');
      move(id, DRAFT, STARTING);

      tabs.resetTabToFresh(id);
      tabs.forceCloseTab(id);
      expect(await tabs.closeHandoffPredecessor(id, null)).toBe(false);

      expect(find(id)?.target).toEqual(STARTING);
      expect(closed).toEqual([]);
    });
  });

  describe('partitions and restart', () => {
    it('advances a background tab without a focus change', () => {
      const id = tabs.createTab('Chat');
      move(id, DRAFT, STARTING);
      tabs.switchWorkspace(WS_B);
      const other = tabs.createTab('Other');

      move(id, BOUND);
      expect(tabs.activeTabId()).toBe(other);

      restart();
      tabs.switchWorkspace(WS_A);
      expect(find(id)?.target).toEqual(BOUND);
    });

    it('gives a restored tab a new owner', () => {
      const id = tabs.createTab('Chat');
      const before = move(id, DRAFT, STARTING);
      restart();
      tabs.switchWorkspace(WS_A);

      const after = ownerOf(id);
      expect(after.target).toEqual(before.target);
      expect(after.ownerId).not.toBe(before.ownerId);
      expect(tabs.replaceTabOwner(before, BOUND)).toBeNull();
    });

    it('does not let an old background save overwrite a newer target', () => {
      const id = tabs.createTab('Chat');
      move(id, DRAFT, STARTING);
      tabs.switchWorkspace(WS_B);
      tabs.setNameAndTitle(id, 'Renamed', 'Renamed');
      tabs.switchWorkspace(WS_A);
      move(id, BOUND);
      jest.advanceTimersByTime(10_000);

      restart();
      tabs.switchWorkspace(WS_A);
      expect(find(id)).toMatchObject({ target: BOUND, title: 'Renamed' });
    });

    it('keeps a chat that was opened without a folder', () => {
      restart();
      const local = tabs.createTab('Local');
      const id = tabs.createTab('Chat');
      const owner = move(id, DRAFT, STARTING);

      tabs.switchWorkspace(WS_A);
      expect(tabs.tabs()).toEqual([]);
      expect(tabs.resolveTabOwner(id)).toBe(owner);
      move(id, BOUND);

      restart();
      expect(tabs.tabs().map((tab) => tab.id)).toEqual([local, id]);
      expect(find(id)?.target).toEqual(BOUND);
    });

    it('keeps the chats of a removed folder, open or not, and drops its local tabs', () => {
      const local = tabs.createTab('Local');
      const id = tabs.createTab('Chat');
      const owner = move(id, DRAFT, STARTING);

      tabs.removeWorkspaceState(WS_A);
      expect(tabs.tabs().map((tab) => tab.id)).toEqual([id]);
      expect(tabs.activeTabId()).toBeNull();
      expect(tabs.resolveTabOwner(id)).toBe(owner);
      expect(find(local)).toBeUndefined();

      tabs.switchWorkspace(WS_B);
      const second = tabs.createTab('Second');
      move(second, DRAFT);
      restart();
      tabs.removeWorkspaceState(WS_B);
      expect(tabs.tabs().map((tab) => tab.id)).toEqual([id, second]);

      restart();
      expect(tabs.tabs().map((tab) => tab.id)).toEqual([id, second]);
    });
  });

  describe('close', () => {
    it('stays open without a close decision', async () => {
      const id = tabs.createTab('Chat');
      move(id, DRAFT, STARTING);
      await tabs.closeTab(id);

      expect(find(id)).toBeDefined();
      expect(closed).toEqual([]);
      expect(confirm).not.toHaveBeenCalled();
    });

    it.each<[string, RemoteTabClose]>([
      ['says no', () => Promise.resolve(false)],
      ['fails', () => Promise.reject(new Error('offline'))],
    ])('stays open when the decision %s', async (_name, decide) => {
      const id = tabs.createTab('Chat');
      move(id, DRAFT, STARTING);
      tabs.registerRemoteTabClose(decide);
      await tabs.closeTab(id);

      expect(find(id)).toBeDefined();
      expect(closed).toEqual([]);
    });

    it('closes after a yes, without an abort or a new focus', async () => {
      tabs.createTab('Neighbor');
      const id = tabs.createTab('Chat');
      const owner = move(id, DRAFT, STARTING);
      const abort = jest.spyOn(tabs, 'abortStreamingForTab');
      const decide = jest.fn().mockResolvedValue(true);
      tabs.registerRemoteTabClose(decide);
      await tabs.closeTab(id);

      expect(decide).toHaveBeenCalledWith(owner);
      expect(closed).toEqual([
        { tabId: id, sessionId: null, kind: 'close', remoteOwner: owner },
      ]);
      expect(abort).not.toHaveBeenCalled();
      expect(tabs.activeTabId()).toBeNull();
    });

    it('closes an unreadable chat after a question, without a close decision', async () => {
      const id = tabs.createTab('Chat');
      move(id, DRAFT);
      const key = 'ptah.tabs.ws._2Fws_2Fa';
      const stored = JSON.parse(localStorage.getItem(key) ?? '{}');
      stored.tabs[0].target.kind = 'cloud';
      restart();
      localStorage.setItem(key, JSON.stringify(stored));
      tabs.switchWorkspace(WS_A);
      expect(ownerOf(id).target.kind).toBe('quarantined');
      expect(tabs.replaceTabOwner(ownerOf(id), DRAFT)).toBeNull();

      confirm.mockResolvedValueOnce(false);
      await tabs.closeTab(id);
      expect(find(id)).toBeDefined();

      await tabs.closeTab(id);
      expect(find(id)).toBeUndefined();
      expect(closed[0]).toMatchObject({ sessionId: null, kind: 'close' });
    });

    it('closes a background tab in its own partition', async () => {
      tabs.createTab('Neighbor');
      const id = tabs.createTab('Chat');
      move(id, DRAFT);
      tabs.switchWorkspace(WS_B);
      const active = tabs.createTab('Active');
      tabs.registerRemoteTabClose(() => Promise.resolve(true));
      await tabs.closeTab(id);

      expect(find(id)).toBeUndefined();
      expect(tabs.activeTabId()).toBe(active);
      tabs.switchWorkspace(WS_A);
      expect(tabs.activeTabId()).toBeNull();
    });

    it('stays open when the owner changed during the decision', async () => {
      const id = tabs.createTab('Chat');
      move(id, DRAFT, STARTING);
      tabs.registerRemoteTabClose(() => {
        move(id, BOUND);
        return Promise.resolve(true);
      });
      await tabs.closeTab(id);
      expect(find(id)?.target).toEqual(BOUND);
    });

    it('asks once for two closes and never for a programmatic one', async () => {
      const id = tabs.createTab('Chat');
      move(id, DRAFT);
      const decide = jest.fn().mockResolvedValue(false);
      const release = tabs.registerRemoteTabClose(decide);

      await tabs.closeTab(id, true);
      expect(decide).not.toHaveBeenCalled();
      await Promise.all([tabs.closeTab(id), tabs.closeTab(id)]);
      expect(decide).toHaveBeenCalledTimes(1);

      release();
      await tabs.closeTab(id);
      expect(decide).toHaveBeenCalledTimes(1);
      expect(find(id)).toBeDefined();
    });
  });
});

function draftOn(machineId: string): Target {
  return {
    kind: 'remote',
    location: { ...place, machineId },
    binding: { phase: 'draft' },
  };
}

function localTarget(workspaceKey: string): Target {
  return { kind: 'local', workspaceKey, sessionId: null };
}
