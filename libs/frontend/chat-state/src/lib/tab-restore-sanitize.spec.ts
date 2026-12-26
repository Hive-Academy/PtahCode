/**
 * One definition of "restored tab", proved on BOTH readers.
 *
 * There are two paths out of `localStorage` and they had drifted (TASK_2026_327
 * finding 2):
 *
 *   - `TabManagerService.loadTabState()` — the legacy / pre-workspace key.
 *   - `TabWorkspacePartitionService._loadWorkspaceTabsFromStorage()` — the
 *     per-workspace keys, reached through `switchWorkspace`.
 *
 * The workspace reader coerced only `streaming` and `awaiting-background`, so a
 * tab persisted mid-`resuming` or mid-`switching` came back showing a spinner
 * for an SDK query that died with the old page; and it never cleared
 * `queuedContent`/`queuedOptions`, so text the user typed during a turn was
 * auto-sent when the NEXT turn finished — possibly days later, into whatever
 * session the tab had by then.
 *
 * Both now go through `sanitizeRestoredTab`, so these cases are written once
 * and asserted against each reader.
 */

import { TestBed } from '@angular/core/testing';
import {
  TAB_HANDOFF_LINEAGE_MAX,
  type SessionStatus,
  type TabState,
} from '@ptah-extension/chat-types';
import type { SessionTurnState } from '@ptah-extension/shared';
import { ConfirmationDialogService } from './confirmation-dialog.service';
import { ConversationRegistry } from './conversation-registry.service';
import {
  MODEL_REFRESH_CONTROL,
  type ModelRefreshControl,
} from './model-refresh-control';
import { TabManagerService } from './tab-manager.service';
import { TabSessionBinding } from './tab-session-binding.service';
import { TabWorkspacePartitionService } from './tab-workspace-partition.service';
import {
  PERSISTED_TAB_STATE_VERSION,
  projectTabForPersist,
  sanitizeRestoredTab,
} from './tab-persistence';

const LEGACY_KEY = 'ptah.tabs';

it('persists and restores a workflow first-message preamble', () => {
  const workflow = storedTab('workflow', 'draft', {
    workflow: 'harness-new-project',
    firstMessagePreamble: 'NEW PROJECT SEED',
  }) as TabState;
  const persisted = projectTabForPersist(workflow);
  expect(persisted.firstMessagePreamble).toBe('NEW PROJECT SEED');
  expect(sanitizeRestoredTab(persisted).firstMessagePreamble).toBe(
    'NEW PROJECT SEED',
  );
  expect(
    sanitizeRestoredTab(storedTab('legacy', 'draft') as TabState)
      .firstMessagePreamble,
  ).toBeNull();
});
const WORKSPACE_PATH = '/ws/restore';

/** Every status that names work in flight, and therefore cannot be restored. */
const IN_FLIGHT_STATUSES: readonly SessionStatus[] = [
  'streaming',
  'resuming',
  'switching',
  'awaiting-background',
  'sleeping',
];

/** Statuses that describe a settled tab and must survive a reload untouched. */
const SETTLED_STATUSES: readonly SessionStatus[] = ['fresh', 'draft', 'loaded'];

function storedTab(
  id: string,
  status: SessionStatus,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    name: id,
    title: id,
    order: 0,
    status,
    isDirty: false,
    lastActivityAt: 0,
    claudeSessionId: `sess-${id}`,
    messages: [],
    currentMessageId: null,
    // Everything below is what a tab persisted MID-TURN carries.
    streamingState: { currentMessageId: 'msg-1', messageEventIds: ['msg-1'] },
    queuedContent: 'a message the user typed during the turn',
    queuedOptions: { files: ['/a.ts'], effort: 'high' },
    attachedBinding: { bindingId: 'b-1', platform: 'telegram' },
    lastTurnStateRevision: 12,
    lastTurnStateSessionId: 'sess-old-process',
    ...extra,
  };
}

function writeEnvelope(key: string, tabs: Record<string, unknown>[]): void {
  localStorage.setItem(
    key,
    JSON.stringify({
      version: PERSISTED_TAB_STATE_VERSION,
      activeTabId: tabs[0]?.['id'] ?? null,
      tabs,
    }),
  );
}

describe('restored tabs — one sanitize, both readers', () => {
  let tabManager: TabManagerService;
  let partition: TabWorkspacePartitionService;

  beforeEach(() => {
    localStorage.clear();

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
      ],
    });

    tabManager = TestBed.inject(TabManagerService);
    partition = TestBed.inject(TabWorkspacePartitionService);
  });

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  /**
   * The two readers, behind one signature. Each writes the envelope to the key
   * that reader owns, runs it, and returns the tabs the app ended up with.
   */
  const readers: ReadonlyArray<{
    readonly name: string;
    readonly restore: (tabs: Record<string, unknown>[]) => readonly TabState[];
  }> = [
    {
      name: 'TabManagerService.loadTabState (legacy key)',
      restore: (tabs) => {
        writeEnvelope(LEGACY_KEY, tabs);
        tabManager.loadTabState();
        return tabManager.tabs();
      },
    },
    {
      name: 'TabWorkspacePartitionService (workspace key)',
      restore: (tabs) => {
        writeEnvelope(
          partition.getStorageKeyForWorkspace(WORKSPACE_PATH),
          tabs,
        );
        tabManager.switchWorkspace(WORKSPACE_PATH);
        return tabManager.tabs();
      },
    },
  ];

  it('clears the global active ID when its legacy Setup tab is dropped', () => {
    writeEnvelope(LEGACY_KEY, [
      storedTab('setup-1', 'loaded', { workflow: 'setup-project-prompt' }),
      storedTab('chat-1', 'loaded'),
    ]);

    tabManager.loadTabState();

    expect(tabManager.tabs().map((tab) => tab.id)).toEqual(['chat-1']);
    expect(tabManager.activeTabId()).toBeNull();
  });

  describe.each(readers)('$name', ({ restore }) => {
    const sourceLink = { tabId: 'source', aliasId: 'source-alias', sessionId: 'source-sdk' };

    it('keeps valid handoff lineage on confirmed and pending successors', () => {
      const handoffFrom = [sourceLink];
      const [confirmed, pending] = restore([
        storedTab('confirmed', 'loaded', { handoffFrom }),
        storedTab('pending', 'streaming', { handoffFrom, claudeSessionId: null }),
      ]);

      expect(confirmed.handoffFrom).toEqual(handoffFrom);
      expect(pending.handoffFrom).toEqual(handoffFrom);
      expect(pending.claudeSessionId).toBeNull();
    });

    it.each([
      { name: 'malformed', raw: [sourceLink, { ...sourceLink, tabId: '' }] },
      { name: 'empty', raw: [] },
    ])('drops $name handoff lineage', ({ raw }) => {
      const [tab] = restore([storedTab('tab-1', 'loaded', { handoffFrom: raw })]);
      expect(tab.handoffFrom).toBeUndefined();
    });

    it('keeps the newest eight links of a longer stored lineage', () => {
      const handoffFrom = Array.from(
        { length: TAB_HANDOFF_LINEAGE_MAX + 2 },
        (_, index) => ({ ...sourceLink, tabId: `source-${index}` }),
      );
      const [tab] = restore([storedTab('tab-1', 'loaded', { handoffFrom })]);

      expect(tab.handoffFrom).toEqual(handoffFrom.slice(0, TAB_HANDOFF_LINEAGE_MAX));
    });

    it.each(IN_FLIGHT_STATUSES)(
      'coerces "%s" to loaded — the process that owned it is gone',
      (status) => {
        const [tab] = restore([storedTab('tab-1', status)]);
        expect(tab.status).toBe('loaded');
      },
    );

    it.each(SETTLED_STATUSES)('leaves "%s" alone', (status) => {
      const [tab] = restore([storedTab('tab-1', status)]);
      expect(tab.status).toBe(status);
    });

    it('nulls streamingState — the live event model died with the old page', () => {
      const [tab] = restore([storedTab('tab-1', 'streaming')]);
      expect(tab.streamingState).toBeNull();
    });

    it('nulls attachedBinding — a restored tab is never attached to a gateway', () => {
      const [tab] = restore([storedTab('tab-1', 'streaming')]);
      expect(tab.attachedBinding).toBeNull();
    });

    it('drops queuedContent and queuedOptions — there is no turn left to flush them after', () => {
      const [tab] = restore([storedTab('tab-1', 'streaming')]);
      expect(tab.queuedContent).toBeNull();
      expect(tab.queuedOptions).toBeNull();
    });

    it('drops lastTurnStateRevision — the backend counter belongs to the old process (TASK_2026_360)', () => {
      const [tab] = restore([storedTab('tab-1', 'sleeping')]);
      expect(tab.lastTurnStateRevision).toBeUndefined();
    });

    it('drops lastTurnStateSessionId with the revision it qualifies (TASK_2026_360 review F1)', () => {
      const [tab] = restore([storedTab('tab-1', 'sleeping')]);
      expect(tab.lastTurnStateSessionId).toBeUndefined();
    });

    it.each(['awaiting-background', 'loaded'] as const)(
      'drops the background tasks of a "%s" tab - they died with the old process',
      (status) => {
        const [tab] = restore([
          storedTab('tab-1', status, {
            pendingBackgroundTasks: [{ id: 'bg-1', type: 'subagent' }],
          }),
        ]);
        expect(tab.pendingBackgroundTasks).toEqual([]);
      },
    );

    it('takes the background tasks of a session the host still runs', () => {
      const [tab] = restore([
        storedTab('tab-1', 'awaiting-background', {
          pendingBackgroundTasks: [{ id: 'old', type: 'subagent' }],
        }),
      ]);
      const live = [{ id: 'live', type: 'subagent' }];
      tabManager.applyTurnState(
        tab.id,
        {
          phase: 'awaiting-background',
          revision: 1,
          backgroundTasks: live,
          sessionCrons: [],
          terminalReason: null,
        } as unknown as SessionTurnState,
        'sess-tab-1',
      );
      const updated = tabManager.tabs().find((t) => t.id === tab.id);
      expect(updated?.status).toBe('awaiting-background');
      expect(updated?.pendingBackgroundTasks).toEqual(live);
    });

    it('keeps everything else verbatim', () => {
      const [tab] = restore([
        storedTab('tab-1', 'streaming', {
          name: 'Refactor the parser',
          title: 'Refactor the parser',
          order: 3,
          messages: [{ id: 'm1', role: 'assistant' }],
        }),
      ]);

      expect(tab.id).toBe('tab-1');
      expect(tab.name).toBe('Refactor the parser');
      expect(tab.order).toBe(3);
      expect(tab.claudeSessionId).toBe('sess-tab-1');
      expect(tab.messages).toHaveLength(1);
    });

    it('migrates a legacy compact-tall tab to compact (TASK_2026_583)', () => {
      const [tab] = restore([
        storedTab('tab-1', 'loaded', { viewMode: 'compact-tall' }),
      ]);
      expect(tab.viewMode).toBe('compact');
    });

    it('preserves the stored view mode on compact and full tabs', () => {
      const tabs = restore([
        storedTab('tab-1', 'loaded', { viewMode: 'compact' }),
        storedTab('tab-2', 'loaded', { viewMode: 'full' }),
      ]);
      expect(tabs.map((tab) => tab.viewMode)).toEqual(['compact', 'full']);
    });

    it('old payload with compactHeightUnits loads and the field is dropped', () => {
      const tabs = restore([
        storedTab('tab-1', 'loaded', {
          viewMode: 'compact',
          compactHeightUnits: 4,
        }),
        storedTab('tab-2', 'loaded', {
          viewMode: 'full',
          compactHeightUnits: 5,
        }),
        storedTab('tab-3', 'loaded', {
          viewMode: 'compact-tall',
          compactHeightUnits: 5,
        }),
        // A garbage height value must not break the load either.
        storedTab('tab-4', 'loaded', {
          viewMode: 'compact',
          compactHeightUnits: '4',
        }),
      ]);

      // The load succeeds and every mode survives it (incl. the migration).
      expect(tabs.map((tab) => tab.viewMode)).toEqual([
        'compact',
        'full',
        'compact',
        'compact',
      ]);
      // The retired key is gone from the restored tabs, so the next save
      // cannot write it back either (code-logic-review-R9r.md Minor 2).
      expect(tabs.map((tab) => 'compactHeightUnits' in tab)).toEqual([
        false,
        false,
        false,
        false,
      ]);
      expect(
        tabs.map((tab) => 'compactHeightUnits' in projectTabForPersist(tab)),
      ).toEqual([false, false, false, false]);
    });

    it('leaves a tab with no view mode without a mode', () => {
      const [tab] = restore([storedTab('tab-1', 'loaded')]);
      expect(tab.viewMode).toBeUndefined();
    });

    it('sanitizes every tab in the set, not just the first', () => {
      const tabs = restore([
        storedTab('tab-1', 'loaded'),
        storedTab('tab-2', 'resuming'),
        storedTab('tab-3', 'switching'),
      ]);

      expect(tabs.map((tab) => tab.status)).toEqual([
        'loaded',
        'loaded',
        'loaded',
      ]);
      expect(tabs.every((tab) => tab.queuedContent === null)).toBe(true);
      expect(tabs.every((tab) => tab.attachedBinding === null)).toBe(true);
    });

    it('keeps valid child model, effort and sources on agentOrigin (TASK_2026_930_4e06)', () => {
      const maxLenModel = 'm'.repeat(200);
      const [tab] = restore([
        storedTab('tab-child', 'loaded', {
          agentOrigin: {
            parentTabId: 'parent-1',
            parentSessionId: 'sess-parent-1',
            label: 'Child session',
            branch: 'feat/child',
            worktreePath: '/ws/child',
            startedAt: 1_700_000_000_000,
            model: maxLenModel,
            effort: 'xhigh',
            modelSource: 'pin',
            effortSource: 'model',
          },
        }),
      ]);

      expect(tab.agentOrigin).toEqual({
        parentTabId: 'parent-1',
        parentSessionId: 'sess-parent-1',
        label: 'Child session',
        branch: 'feat/child',
        worktreePath: '/ws/child',
        startedAt: 1_700_000_000_000,
        model: maxLenModel,
        effort: 'xhigh',
        modelSource: 'pin',
        effortSource: 'model',
      });
    });

    it('drops invalid child model, effort and sources without dropping agentOrigin or the tab (TASK_2026_930_4e06)', () => {
      const tabs = restore([
        storedTab('tab-too-long-model', 'loaded', {
          agentOrigin: {
            parentTabId: 'parent-1',
            parentSessionId: null,
            label: 'Child 1',
            branch: 'feat/child-1',
            worktreePath: '/ws/child-1',
            startedAt: 1_700_000_000_000,
            model: 'm'.repeat(201),
            effort: 'turbo',
            modelSource: 'bogus',
            effortSource: 42,
          },
        }),
        storedTab('tab-empty-model', 'loaded', {
          agentOrigin: {
            parentTabId: 'parent-1',
            parentSessionId: null,
            label: 'Child 2',
            branch: 'feat/child-2',
            worktreePath: '/ws/child-2',
            startedAt: 1_700_000_000_000,
            model: '',
            effort: 'low',
            modelSource: 'ranking',
            effortSource: 'default',
          },
        }),
      ]);

      expect(tabs).toHaveLength(2);
      expect(tabs[0].agentOrigin).toEqual({
        parentTabId: 'parent-1',
        parentSessionId: null,
        label: 'Child 1',
        branch: 'feat/child-1',
        worktreePath: '/ws/child-1',
        startedAt: 1_700_000_000_000,
      });
      expect('model' in (tabs[0].agentOrigin ?? {})).toBe(false);
      expect('effort' in (tabs[0].agentOrigin ?? {})).toBe(false);
      expect('modelSource' in (tabs[0].agentOrigin ?? {})).toBe(false);
      expect('effortSource' in (tabs[0].agentOrigin ?? {})).toBe(false);

      expect(tabs[1].agentOrigin).toEqual({
        parentTabId: 'parent-1',
        parentSessionId: null,
        label: 'Child 2',
        branch: 'feat/child-2',
        worktreePath: '/ws/child-2',
        startedAt: 1_700_000_000_000,
        effort: 'low',
        modelSource: 'ranking',
        effortSource: 'default',
      });
      expect('model' in (tabs[1].agentOrigin ?? {})).toBe(false);
    });
  });

  // TASK_2026_627 Task 15.4: a live budget stage belongs to a turn that ended
  // with the old process; it is neither written nor restored.
  it('drops the live budget stage on the way out and on the way back in', () => {
    const stored = storedTab('tab-1', 'loaded', {
      liveBudgetStage: 'handoff',
    }) as unknown as TabState;

    expect(projectTabForPersist(stored).liveBudgetStage).toBeNull();
    expect(sanitizeRestoredTab(stored).liveBudgetStage).toBeNull();
    expect(stored.liveBudgetStage).toBe('handoff');
  });

  it('does not mutate the object it was handed', () => {
    const stored = storedTab('tab-1', 'streaming') as unknown as TabState;
    const sanitized = sanitizeRestoredTab(stored);

    expect(sanitized).not.toBe(stored);
    expect(stored.status).toBe('streaming');
    expect(stored.queuedContent).toBe(
      'a message the user typed during the turn',
    );
  });
});
