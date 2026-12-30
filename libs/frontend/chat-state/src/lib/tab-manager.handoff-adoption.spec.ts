/**
 * TabManagerService — handoff tab adoption (TASK_2026_655).
 *
 * Real TabManagerService + real TabWorkspacePartitionService, so partition
 * placement, persistence and the active-tab signal are the genuine ones.
 */

import { TestBed } from '@angular/core/testing';
import type { TabState } from '@ptah-extension/chat-types';
import type { SessionHandoffOpenedPayload } from '@ptah-extension/shared';
import { ConfirmationDialogService } from './confirmation-dialog.service';
import {
  MODEL_REFRESH_CONTROL,
  type ModelRefreshControl,
} from './model-refresh-control';
import { TabManagerService } from './tab-manager.service';
import { TabWorkspacePartitionService } from './tab-workspace-partition.service';
import { ConversationRegistry } from './conversation-registry.service';
import { TabSessionBinding } from './tab-session-binding.service';

const WS_A = '/ws/a';
const WS_B = '/ws/b';
const NEW_TAB = '11111111-1111-4111-8111-111111111111';
const SOURCE_SESSION = '44444444-4444-4444-8444-444444444444';
const NEXT_TAB = '22222222-2222-4222-8222-222222222222';
const NEXT_SESSION = '66666666-6666-4666-8666-666666666666';

function payload(
  fromTabId: string,
  overrides: Partial<SessionHandoffOpenedPayload> = {},
): SessionHandoffOpenedPayload {
  return {
    tabId: NEW_TAB,
    fromTabId,
    fromSessionId: null,
    workspaceRoot: WS_A,
    cwd: '/ws/a/packages/api',
    label: 'Continue: API migration',
    displayPrompt: 'Read /ws/a/HANDOFF.md first, then continue.',
    startedAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe('TabManagerService — handoff tab adoption (TASK_2026_655)', () => {
  let service: TabManagerService;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    const modelRefreshMock = {
      refreshModels: jest.fn().mockResolvedValue(undefined),
    } as jest.Mocked<ModelRefreshControl>;

    TestBed.configureTestingModule({
      providers: [
        TabManagerService,
        TabWorkspacePartitionService,
        ConversationRegistry,
        TabSessionBinding,
        ConfirmationDialogService,
        { provide: MODEL_REFRESH_CONTROL, useValue: modelRefreshMock },
      ],
    });
    service = TestBed.inject(TabManagerService);
  });

  afterEach(() => {
    jest.useRealTimers();
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  it('inserts an ordinary streaming tab directly after the source, with the prompt as the first user turn', () => {
    service.switchWorkspace(WS_A);
    const first = service.createTab('first');
    const source = service.createTab('source');
    const last = service.createTab('last');

    expect(service.adoptHandoffTab(payload(source))).toBe('adopted');

    expect(service.tabs().map((t) => t.id)).toEqual([
      first,
      source,
      NEW_TAB,
      last,
    ]);
    expect(service.tabs().map((t) => t.order)).toEqual([0, 1, 2, 3]);

    const tab = service.tabs()[2];
    expect(tab.status).toBe('streaming');
    expect(tab.hasLiveSession).toBe(true);
    expect(tab.claudeSessionId).toBeNull();
    expect(tab.name).toBe('Continue: API migration');
    expect(tab.title).toBe('Continue: API migration');
    expect(tab.titleOrigin).toBe('user');
    expect(tab.messages).toHaveLength(1);
    expect(tab.messages[0].role).toBe('user');
    expect(tab.messages[0].rawContent).toBe(
      'Read /ws/a/HANDOFF.md first, then continue.',
    );
    // A top-level session, not a child: no child banner, no parent link.
    expect(tab.agentOrigin).toBeUndefined();
  });

  it('carries the model of the handing-off session into the tab', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');

    service.adoptHandoffTab(payload(source, { model: 'claude-opus-4-7' }));

    expect(service.tabs()[1].sessionModel).toBe('claude-opus-4-7');
  });

  it('keeps the New Project wizard workflow on the successor tab', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    service.setWorkflow(source, 'harness-new-project');

    service.adoptHandoffTab(payload(source));

    expect(service.tabs()[1].workflow).toBe('harness-new-project');
  });

  it('gives an ordinary source no workflow on the successor tab', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');

    service.adoptHandoffTab(payload(source));

    expect(service.tabs()[1].workflow).toBeUndefined();
  });

  // TASK_2026_2470: the backend carries the session role to the successor, so
  // the successor tab must stay a Command Center tab. An ordinary tab shows no
  // Hands-on switch and omits `sessionRole` on its next turn, which the backend
  // reads as a switch to Hands-on and lifts the restriction with no user action.
  describe('Command Center origin', () => {
    function adopted(): TabState | undefined {
      return service.tabs().find((tab) => tab.id === NEW_TAB);
    }

    it('carries the origin of a Command Center source', () => {
      service.switchWorkspace(WS_A);
      const source = service.createCommandCenterTab('command center');
      const sourceOrigin = service
        .tabs()
        .find((tab) => tab.id === source)?.commandCenterOrigin;
      expect(sourceOrigin).toBeDefined();

      expect(service.adoptHandoffTab(payload(source))).toBe('adopted');

      expect(adopted()?.commandCenterOrigin).toEqual(sourceOrigin);
      expect(adopted()?.commandCenterHandsOn).toBeUndefined();
    });

    it('carries Hands-on from the source', () => {
      service.switchWorkspace(WS_A);
      const source = service.createCommandCenterTab('command center');
      service.setCommandCenterHandsOn(source, true);

      expect(service.adoptHandoffTab(payload(source))).toBe('adopted');

      expect(adopted()?.commandCenterHandsOn).toBe(true);
    });

    it('leaves an ordinary source without an origin', () => {
      service.switchWorkspace(WS_A);
      const source = service.createTab('source');

      expect(service.adoptHandoffTab(payload(source))).toBe('adopted');

      expect(adopted()?.commandCenterOrigin).toBeUndefined();
      expect(adopted()?.commandCenterHandsOn).toBeUndefined();
      expect(adopted()?.isChildSession).toBeUndefined();
    });
  });

  describe('child and delegate-first inheritance', () => {
    function adopted(tabId: string = NEW_TAB): TabState | undefined {
      return service.tabs().find((tab) => tab.id === tabId);
    }

    it('marks the successor of an agentOrigin child tab as isChildSession without delegateFirst or agentOrigin', () => {
      service.switchWorkspace(WS_A);
      const parent = service.createTab('parent');
      const childId = '77777777-7777-4777-8777-777777777777';
      expect(
        service.adoptAgentSessionTab(
          {
            tabId: childId,
            sessionId: null,
            parentTabId: parent,
            parentSessionId: null,
            workspaceRoot: WS_A,
            worktreePath: '/ws/a/.worktrees/child',
            branch: 'feat/child',
            label: 'Child worker',
            displayPrompt: 'Do work',
            startedAt: 1_700_000_000_000,
          },
          'live',
        ),
      ).toBe('adopted');

      expect(service.adoptHandoffTab(payload(childId))).toBe('adopted');

      const successor = adopted();
      expect(successor?.isChildSession).toBe(true);
      expect(successor?.delegateFirst).toBeUndefined();
      expect(successor?.agentOrigin).toBeUndefined();
    });

    it('marks the successor of an isChildSession tab as isChildSession without delegateFirst', () => {
      service.switchWorkspace(WS_A);
      const source = service.createTab('child');
      service.setChildSession(source, true);

      expect(service.adoptHandoffTab(payload(source))).toBe('adopted');

      const successor = adopted();
      expect(successor?.isChildSession).toBe(true);
      expect(successor?.delegateFirst).toBeUndefined();
      expect(successor?.agentOrigin).toBeUndefined();
    });

    it.each([true, false])(
      'keeps delegateFirst=%s on the successor of an ordinary chat tab without setting isChildSession',
      (enabled) => {
        service.switchWorkspace(WS_A);
        const source = service.createTab('source');
        service.setDelegateFirst(source, enabled);

        expect(service.adoptHandoffTab(payload(source))).toBe('adopted');

        const successor = adopted();
        expect(successor?.delegateFirst).toBe(enabled);
        expect(successor?.isChildSession).toBeUndefined();
      },
    );
  });

  it('focuses the new tab when the source is the active tab', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    expect(service.activeTabId()).toBe(source);

    service.adoptHandoffTab(payload(source));

    expect(service.activeTabId()).toBe(NEW_TAB);
  });

  it('does not steal focus when the source is not the active tab', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    const other = service.createTab('other');
    expect(service.activeTabId()).toBe(other);

    service.adoptHandoffTab(payload(source));

    expect(service.activeTabId()).toBe(other);
  });

  it('is idempotent: the same handoff twice is a no-op the second time', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    expect(service.adoptHandoffTab(payload(source))).toBe('adopted');
    const after = service.tabs();

    expect(service.adoptHandoffTab(payload(source, { label: 'renamed' }))).toBe(
      'exists',
    );
    expect(service.tabs()).toBe(after);
  });

  it('adopts nothing when this panel does not hold the source tab', () => {
    service.switchWorkspace(WS_A);
    const unrelated = service.createTab('unrelated');
    const before = service.tabs();

    expect(
      service.adoptHandoffTab(payload('33333333-3333-4333-8333-333333333333')),
    ).toBe('source-absent');
    expect(service.tabs()).toBe(before);
    expect(service.activeTabId()).toBe(unrelated);
    expect(service.findTabByIdAcrossWorkspaces(NEW_TAB)).toBeNull();
  });

  it('finds a resumed source by its session id', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    const last = service.createTab('last');
    service.attachSession(source, SOURCE_SESSION);

    expect(
      service.adoptHandoffTab(
        payload('55555555-5555-4555-8555-555555555555', {
          fromSessionId: SOURCE_SESSION,
        }),
      ),
    ).toBe('adopted');
    expect(service.tabs().map((t) => t.id)).toEqual([source, NEW_TAB, last]);
    expect(
      service.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab.handoffFrom,
    ).toEqual([
      {
        tabId: source,
        aliasId: '55555555-5555-4555-8555-555555555555',
        sessionId: SOURCE_SESSION,
      },
    ]);
  });

  it('records the pending source and carries both predecessors through A → B → C', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    const sourceLink = { tabId: source, aliasId: null, sessionId: null };

    expect(service.adoptHandoffTab(payload(source))).toBe('adopted');
    expect(service.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab).toMatchObject({
      claudeSessionId: null,
      handoffFrom: [sourceLink],
    });

    service.attachSession(NEW_TAB, SOURCE_SESSION);
    expect(
      service.adoptHandoffTab(
        payload(NEW_TAB, { tabId: NEXT_TAB, fromSessionId: SOURCE_SESSION }),
      ),
    ).toBe('adopted');
    expect(
      service.findTabByIdAcrossWorkspaces(NEXT_TAB)?.tab.handoffFrom,
    ).toEqual([
      { tabId: NEW_TAB, aliasId: null, sessionId: SOURCE_SESSION },
      sourceLink,
    ]);
  });

  it('keeps first-bind and same-id lineage, then clears it on lost-session detach and unrelated rebind', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    const getSuccessor = () =>
      service.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab;
    const handoffFrom = [{ tabId: source, aliasId: null, sessionId: null }];
    expect(service.adoptHandoffTab(payload(source))).toBe('adopted');
    expect(getSuccessor()?.handoffFrom).toEqual(handoffFrom);

    service.attachSession(NEW_TAB, SOURCE_SESSION);
    expect(getSuccessor()).toMatchObject({
      claudeSessionId: SOURCE_SESSION,
      handoffFrom,
    });
    service.attachSession(NEW_TAB, SOURCE_SESSION);
    expect(getSuccessor()).toMatchObject({
      claudeSessionId: SOURCE_SESSION,
      handoffFrom,
    });

    service.detachSessionAndMarkLoaded(NEW_TAB);
    expect(getSuccessor()).toMatchObject({
      claudeSessionId: null,
      status: 'loaded',
    });
    expect(getSuccessor()?.handoffFrom).toBeUndefined();

    service.attachSession(NEW_TAB, NEXT_SESSION);
    expect(getSuccessor()?.claudeSessionId).toBe(NEXT_SESSION);
    expect(getSuccessor()?.handoffFrom).toBeUndefined();
  });

  it('preserves a pending successor’s lineage when detaching with no bound session', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    expect(service.adoptHandoffTab(payload(source))).toBe('adopted');

    service.detachSessionAndMarkLoaded(NEW_TAB);

    expect(service.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab).toMatchObject({
      claudeSessionId: null,
      status: 'loaded',
      handoffFrom: [{ tabId: source, aliasId: null, sessionId: null }],
    });
  });

  it('clears lineage when attaching a different id over a bound successor', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    expect(service.adoptHandoffTab(payload(source))).toBe('adopted');
    service.attachSession(NEW_TAB, SOURCE_SESSION);
    expect(
      service.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab.handoffFrom,
    ).toBeDefined();

    service.attachSession(NEW_TAB, NEXT_SESSION);

    const successor = service.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab;
    expect(successor?.claudeSessionId).toBe(NEXT_SESSION);
    expect(successor?.handoffFrom).toBeUndefined();
  });

  it('clears a bound successor’s lineage when resetting the tab to fresh', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    expect(service.adoptHandoffTab(payload(source))).toBe('adopted');
    service.attachSession(NEW_TAB, SOURCE_SESSION);
    expect(
      service.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab.handoffFrom,
    ).toBeDefined();

    service.resetTabToFresh(NEW_TAB);

    const successor = service.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab;
    expect(successor).toMatchObject({ claudeSessionId: null, status: 'fresh' });
    expect(successor?.handoffFrom).toBeUndefined();
  });

  it('rejects a new tab id that is not a tab id', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');

    expect(service.adoptHandoffTab(payload(source, { tabId: 'nope' }))).toBe(
      'invalid',
    );
    expect(service.tabs().map((t) => t.id)).toEqual([source]);
  });

  it('adopts into the source background partition without changing focus', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    const sibling = service.createTab('sibling');
    service.switchWorkspace(WS_B);
    const activeB = service.createTab('b');

    expect(service.adoptHandoffTab(payload(source))).toBe('adopted');

    expect(service.tabs().map((t) => t.id)).toEqual([activeB]);
    expect(service.activeTabId()).toBe(activeB);
    expect(service.getWorkspaceTabs(WS_A).map((t) => t.id)).toEqual([
      source,
      NEW_TAB,
      sibling,
    ]);
  });

  it('works with no active workspace (single tab set)', () => {
    const source = service.createTab('source');

    expect(service.adoptHandoffTab(payload(source))).toBe('adopted');
    expect(service.tabs().map((t) => t.id)).toEqual([source, NEW_TAB]);
    expect(service.activeTabId()).toBe(NEW_TAB);
  });

  it('persists the new tab and the focus change', () => {
    service.switchWorkspace(WS_A);
    const source = service.createTab('source');
    service.adoptHandoffTab(payload(source));
    service.flushPendingSave();

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        TabManagerService,
        TabWorkspacePartitionService,
        ConversationRegistry,
        TabSessionBinding,
        ConfirmationDialogService,
        {
          provide: MODEL_REFRESH_CONTROL,
          useValue: { refreshModels: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    });
    const restored = TestBed.inject(TabManagerService);
    restored.switchWorkspace(WS_A);

    expect(restored.tabs().map((t) => t.id)).toEqual([source, NEW_TAB]);
    expect(restored.activeTabId()).toBe(NEW_TAB);
    expect(restored.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab).toMatchObject({
      claudeSessionId: null,
      handoffFrom: [{ tabId: source, aliasId: null, sessionId: null }],
    });
  });

  describe('announce, then a failed start (markSessionStartFailed)', () => {
    const REASON = 'Handoff session could not start: the SDK is not ready.';

    it('clears failed lineage through a late unrelated bind and records a bound retry from the source', () => {
      service.switchWorkspace(WS_A);
      const source = service.createTab('source');
      expect(service.adoptHandoffTab(payload(source))).toBe('adopted');
      expect(
        service.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab.handoffFrom,
      ).toBeDefined();

      expect(service.markSessionStartFailed(NEW_TAB, REASON)).toBe(true);
      expect(
        service.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab.handoffFrom,
      ).toBeUndefined();
      service.attachSession(NEW_TAB, SOURCE_SESSION);
      const failed = service.findTabByIdAcrossWorkspaces(NEW_TAB)?.tab;
      expect(failed?.claudeSessionId).toBe(SOURCE_SESSION);
      expect(failed?.handoffFrom).toBeUndefined();

      expect(
        service.adoptHandoffTab(payload(source, { tabId: NEXT_TAB })),
      ).toBe('adopted');
      service.attachSession(NEXT_TAB, NEXT_SESSION);
      expect(service.findTabByIdAcrossWorkspaces(NEXT_TAB)?.tab).toMatchObject({
        claudeSessionId: NEXT_SESSION,
        handoffFrom: [{ tabId: source, aliasId: null, sessionId: null }],
      });
    });

    it('turns the adopted tab idle and not live, with the reason in the transcript', () => {
      service.switchWorkspace(WS_A);
      const source = service.createTab('source');
      service.adoptHandoffTab(payload(source));
      expect(service.activeTabId()).toBe(NEW_TAB);

      expect(service.markSessionStartFailed(NEW_TAB, REASON)).toBe(true);

      const tab = service.tabs().find((t) => t.id === NEW_TAB);
      expect(tab?.status).toBe('loaded');
      expect(tab?.hasLiveSession).toBe(false);
      expect(tab?.claudeSessionId).toBeNull();
      expect(service.isTabStreaming(NEW_TAB)).toBe(false);
      expect(tab?.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
      expect(tab?.messages[1].rawContent).toBe(REASON);
      // The tab stays where it was, so the user sees why it is not running.
      expect(service.activeTabId()).toBe(NEW_TAB);
    });

    it('settles a tab adopted into a background partition', () => {
      service.switchWorkspace(WS_A);
      const source = service.createTab('source');
      service.switchWorkspace(WS_B);
      service.createTab('b');
      service.adoptHandoffTab(payload(source));

      expect(service.markSessionStartFailed(NEW_TAB, REASON)).toBe(true);

      const tab = service.getWorkspaceTabs(WS_A).find((t) => t.id === NEW_TAB);
      expect(tab?.status).toBe('loaded');
      expect(tab?.hasLiveSession).toBe(false);
      expect(tab?.messages.at(-1)?.rawContent).toBe(REASON);
    });

    it('leaves a tab whose session started alone', () => {
      service.switchWorkspace(WS_A);
      const source = service.createTab('source');
      service.adoptHandoffTab(payload(source));
      service.attachSession(NEW_TAB, SOURCE_SESSION);
      const before = service.tabs();

      expect(service.markSessionStartFailed(NEW_TAB, REASON)).toBe(false);
      expect(service.tabs()).toBe(before);
    });

    it('leaves an ordinary idle tab and an unknown tab id alone', () => {
      service.switchWorkspace(WS_A);
      const idle = service.createTab('idle');
      const before = service.tabs();

      expect(service.markSessionStartFailed(idle, REASON)).toBe(false);
      expect(service.markSessionStartFailed(NEW_TAB, REASON)).toBe(false);
      expect(service.tabs()).toBe(before);
    });
  });
});
