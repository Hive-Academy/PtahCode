import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  ChatStore, ChildTabCloseBlocker, SessionOrganizationCache, SessionOrganizerService, SessionRowActionsService, TabManagerService,
} from '@ptah-extension/chat';
import type { CompactRailState } from '@ptah-extension/chat-ui';
import type { TabState } from '@ptah-extension/chat-types';
import type { ChildTabCloseSkipReason } from '@ptah-extension/shared';
import { ATTENTION_ACTION_DISPATCHER, NotificationService, type AttentionItem } from '@ptah-extension/core';
import { CanvasDetailService } from '../canvas-detail/canvas-detail.service';
import { DEFAULT_TILE_WIDTH } from '../canvas-layout-intent';
import { CanvasStore } from '../canvas.store';
import { CanvasRailCardComponent } from './canvas-rail-card.component';
import { CanvasRailComponent } from './canvas-rail.component';
import { CanvasRailFactsSource } from './canvas-rail-facts.source';
import { CANVAS_RAIL_VIEW } from './canvas-rail-view';
// Exercise the real restore path without exporting this private helper from chat-state.
// eslint-disable-next-line @nx/enforce-module-boundaries
import { sanitizeRestoredTab } from '../../../../chat-state/src/lib/tab-persistence';

const workspacePath = '/board';
function tab(id: string, parent?: string, overrides?: Partial<TabState>): TabState {
  return {
    id, title: id, claudeSessionId: 'sdk-' + id, status: 'loaded', messages: [], streamingState: null,
    agentOrigin: parent ? {
      parentTabId: parent, parentSessionId: 'sdk-' + parent, label: id,
      branch: 'main', worktreePath: workspacePath, startedAt: 1,
    } : undefined,
    ...overrides,
  } as TabState;
}

function request(key: string, owner: { tabId?: string; sessionId?: string }): AttentionItem {
  return {
    key, workspacePath, generation: 1, kind: 'permission', source: 'chat',
    workspaceName: 'Board', severity: 'warning', actionable: true, soundEligible: false,
    sessionTitle: 'Child', title: 'Question', detail: 'Continue?',
    actions: [{ id: 'allow', label: 'Allow' }], ...owner,
  };
}

function mount(model: readonly TabState[], tiledIds: readonly string[] = model.map(({ id }) => id)) {
  const tabs = signal(model);
  const blockers = signal<ReadonlyMap<string, ChildTabCloseSkipReason>>(new Map());
  const organizations = signal(new Map<string, string>());
  const lookupAcrossWorkspaces = jest.fn((id: string) => {
    const found = tabs().find(item => item.id === id);
    return found ? { tab: found, workspacePath } : null;
  });
  const dispatch = jest.fn().mockResolvedValue({ kind: 'completed' });
  TestBed.configureTestingModule({
    imports: [CanvasRailComponent],
    providers: [
      { provide: ChildTabCloseBlocker, useValue: { blockerOf: (id: string) => blockers().get(id) ?? null } },
      { provide: TabManagerService, useValue: {
        backgroundTabsRevision: () => 0, getWorkspaceTabs: tabs,
        findTabByIdAcrossWorkspaces: lookupAcrossWorkspaces,
        findTabBySessionId: () => null, activeTabId: () => null,
      } },
      { provide: ChatStore, useValue: { sessions: () => [] } },
      { provide: SessionOrganizationCache, useValue: {
        organizationFor: (id: string) => computed(() => {
          const parentSessionId = organizations().get(id);
          return parentSessionId ? { parentSessionId } : null;
        }),
      } },
      { provide: CanvasStore, useValue: {} },
      { provide: CanvasDetailService, useValue: {} },
      { provide: SessionOrganizerService, useValue: {} },
      { provide: SessionRowActionsService, useValue: {} },
      { provide: ATTENTION_ACTION_DISPATCHER, useValue: { dispatchOutcome: dispatch } },
    ],
  }).overrideComponent(CanvasRailCardComponent, {
    set: {
      host: { 'data-rail-card': '', '[attr.data-tab-id]': 'tabId()' },
      imports: [],
      template: '<span [id]="nameId()">{{ tabId() }}</span>' +
        '<button type="button" class="rail-actions-trigger" [tabIndex]="tabStop() ? 0 : -1">Actions</button>',
    },
  });
  const facts = TestBed.inject(CanvasRailFactsSource);
  const original = facts.boardIndex(workspacePath);
  const factsReads = jest.fn((id: string) => original().factsFor(id));
  const index = computed(() => ({ ...original(), factsFor: factsReads }));
  jest.spyOn(facts, 'boardIndex').mockReturnValue(index);

  const fixture = TestBed.createComponent(CanvasRailComponent);
  const rail = fixture.componentInstance;
  const host: HTMLElement = fixture.nativeElement;
  const set = (name: string, value: unknown) => fixture.componentRef.setInput(name, value);
  const replaceTiles = (ids: readonly string[]) => set('tiles', ids.map((tabId, order) => ({
    tabId, order, width: DEFAULT_TILE_WIDTH, rowBreakBefore: false,
  })));
  const setStates = (states: Record<string, CompactRailState>) => set('states', new Map(Object.entries(states)));
  const render = () => fixture.detectChanges();
  const row = (id: string) => host.querySelector<HTMLElement>('[data-rail-row-id="' + id + '"]')!;
  const toggle = (key: string) => host.querySelector<HTMLButtonElement>('[data-rail-group-toggle="' + key + '"]')!;
  const key = (name: string, target: Element = document.activeElement!) => {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const card = (id: string) => fixture.debugElement.queryAll(By.directive(CanvasRailCardComponent))
    .map(debug => debug.injector.get(CanvasRailCardComponent)).find(component => component.tabId() === id)!;
  const twist = (id: string) => row(id).querySelector<HTMLElement>('[data-rail-twisty]')!.click();
  const reveal = (tabId: string, revision: number, path = workspacePath) => {
    set('revealRequest', { workspacePath: path, tabId, revision });
    render();
  };
  set('workspacePath', workspacePath);
  replaceTiles(tiledIds);
  render();
  return { fixture, rail, host, set, replaceTiles, setStates, render, row, card, toggle, key, twist, reveal,
    tabs, organizations, factsReads, lookupAcrossWorkspaces, dispatch, blockers };
}

describe('Canvas rail tree', () => {
  it('renders named trees, nested restored and late-adopted rows, and only tiled tabs', () => {
    const { fixture, rail, host, row, set, setStates, organizations, render } = mount([
      sanitizeRestoredTab(tab('Parent')), sanitizeRestoredTab(tab('Restored', 'Parent')),
      tab('Late', 'Parent'), tab('Organized'), tab('Only open'),
    ], ['Parent', 'Restored', 'Late', 'Organized']);
    setStates({ Parent: 'running', Restored: 'done', Late: 'background' });
    set('focusedTabId', 'Restored');
    render();
    expect(fixture.debugElement.injector.get(CANVAS_RAIL_VIEW)).toBe(rail);
    expect(row('Only open')).toBeNull();
    expect(row('Parent').querySelector('[role=group]')?.children.length).toBe(2);
    expect(row('Restored').getAttribute('aria-current')).toBe('true');
    expect(row('Parent').hasAttribute('aria-current')).toBe(false);
    expect(row('Restored').getAttribute('aria-level')).toBe('2');
    expect(row('Restored').getAttribute('aria-posinset')).toBe('1');
    expect(row('Late').getAttribute('aria-setsize')).toBe('2');
    expect(row('Late').hasAttribute('aria-expanded')).toBe(false);
    expect(document.getElementById(row('Late').getAttribute('aria-describedby')!)?.textContent).toBe('Child of Parent');
    expect(host.querySelectorAll('[role=tree]')).toHaveLength(2);
    for (const tree of host.querySelectorAll('[role=tree]')) {
      const header = tree.previousElementSibling?.querySelector('button');
      expect(header?.getAttribute('aria-controls')).toBe(tree.id);
      expect(document.getElementById(tree.getAttribute('aria-labelledby')!)?.closest('h2')).toBe(tree.previousElementSibling);
    }
    organizations.set(new Map([['sdk-Organized', 'sdk-Parent']]));
    render();
    expect(row('Organized').parentElement?.parentElement).toBe(row('Parent'));
    expect(rail.consumedTileIds()).toEqual(new Set(['Parent', 'Restored', 'Late', 'Organized']));
    for (const collapsed of [false, true]) {
      set('collapsed', collapsed);
      render();
      expect(document.getElementById(row('Late').getAttribute('aria-labelledby')!)?.textContent).toBe('Late');
      if (collapsed) expect(host.querySelector('[role=tree]')?.getAttribute('aria-label')).toBe('Running');
    }
  });

  it('restores an A to B to C handoff and nests the original child under C', () => {
    const { row } = mount([
      sanitizeRestoredTab(tab('C', undefined, {
        handoffFrom: [
          { tabId: 'B', aliasId: null, sessionId: 'sdk-B' },
          { tabId: 'A', aliasId: null, sessionId: 'sdk-A' },
        ],
      })),
      sanitizeRestoredTab(tab('Child', 'A')),
    ]);
    expect(row('Child').parentElement?.parentElement).toBe(row('C'));
  });

  it('keeps the Finished default open with three Finished rows and a Done child in Running', () => {
    const { rail, setStates, render, toggle } = mount([
      tab('Parent'), tab('Child', 'Parent'), tab('One'), tab('Two'), tab('Three'),
    ]);
    setStates({ Parent: 'running', Child: 'done', One: 'done', Two: 'done', Three: 'done' });
    render();
    expect(rail.count('done')).toBe(4);
    expect(toggle('finished').getAttribute('aria-expanded')).toBe('true');
    expect(toggle('running').textContent).toContain('2');
  });

  it('walks across groups, folds and enters a family, selects explicitly and escapes from inner controls', () => {
    const { rail, host, row, toggle, setStates, render, key } = mount([
      tab('Parent'), tab('Child', 'Parent'), tab('Leaf'),
    ]);
    setStates({ Parent: 'running', Child: 'done' }); render();
    const messages = jest.fn();
    const selected = jest.fn();
    rail.announced.subscribe(messages);
    rail.focusRequested.subscribe(selected);
    const child = row('Child');
    toggle('running').focus();
    expect(key('ArrowDown')).toBe(true);
    expect(document.activeElement).toBe(row('Parent'));
    key('ArrowLeft'); render();
    expect(child.closest('[hidden]')).not.toBeNull();
    expect(row('Child')).toBe(child);
    key('ArrowRight'); render();
    key('ArrowRight'); render();
    expect(document.activeElement).toBe(child);
    expect(key('ArrowRight')).toBe(false);
    key('Enter');
    key(' ');
    expect(selected.mock.calls).toEqual([['Child'], ['Child']]);
    expect(messages.mock.calls).toEqual([['Parent collapsed'], ['Parent expanded']]);
    key('ArrowLeft');
    key('End');
    expect(document.activeElement).toBe(row('Leaf'));
    key('Home');
    expect(document.activeElement).toBe(row('Parent'));
    row('Parent').querySelector('button')!.focus();
    expect(key('Escape')).toBe(true);
    expect(document.activeElement).toBe(row('Parent'));
    expect(host.querySelectorAll('[role=treeitem][tabindex="0"]')).toHaveLength(1);
  });

  it('preserves passive folds and reveals the actual group once per explicit request', () => {
    const { rail, row, toggle, set, setStates, render, twist, reveal } = mount([tab('Parent'), tab('Child', 'Parent')]);
    setStates({ Parent: 'running', Child: 'done' }); render();
    const messages = jest.fn();
    const selected = jest.fn();
    rail.announced.subscribe(messages);
    rail.focusRequested.subscribe(selected);
    twist('Parent'); render();
    toggle('running').click(); render();
    expect(selected).not.toHaveBeenCalled();
    reveal('Child', 1, '/foreign');
    expect(rail.visibleIds()).toEqual([]);
    expect(rail.focusEscapeTarget()).toBe(true);
    expect(document.activeElement).toBe(toggle('running'));
    reveal('Child', 2);
    expect(messages.mock.calls).toEqual([['Child shown: opened Running and Parent']]);
    expect(document.activeElement).toBe(row('Child'));
    twist('Parent'); render();
    reveal('Child', 3);
    expect(messages.mock.calls[1]).toEqual(['Child shown: opened Parent']);
    twist('Parent'); render();
    setStates({ Parent: 'idle', Child: 'done' }); render();
    expect(rail.visibleIds()).toEqual(['Parent']);
    set('collapsed', true); render();
    expect(rail.visibleIds()).toEqual(['Parent', 'Child']);
    expect(row('Parent').getAttribute('aria-expanded')).toBe('true');
    set('collapsed', false); render();
    expect(rail.visibleIds()).toEqual(['Parent']);
    set('collapsed', true); render();
    reveal('Parent', 4);
    reveal('Child', 5);
    expect(messages).toHaveBeenCalledTimes(2);
    const composer = document.createElement('textarea');
    document.body.append(composer);
    try {
      composer.focus();
      set('collapsed', false); render();
      expect(document.activeElement).toBe(composer);
      expect(rail.keyboardRow()).toBe('Child');
      expect(messages.mock.calls).toEqual([
        ['Child shown: opened Running and Parent'], ['Child shown: opened Parent'], ['Child shown: opened Parent'],
      ]);
    } finally {
      composer.remove();
    }
  });

  it('prunes removed fold ids from the layout while keeping live manual folds', () => {
    const { rail, replaceTiles, render, twist } = mount([
      tab('Removed'), tab('A', 'Removed'), tab('Retained'), tab('B', 'Retained'),
    ]);
    twist('Removed');
    twist('Retained');
    render();
    replaceTiles(['Retained', 'B']);
    render();
    expect([...rail.foldedRoots()]).toEqual(['Retained']);
    expect(rail.layoutKey()).not.toContain('Removed');
    expect(rail.visibleIds()).toEqual(['Retained']);
  });

  it('retains folded child identity and fresh chips and deduplicates attention indicators', () => {
    const { rail, host, row, card, set, setStates, render, twist, toggle } = mount([tab('Parent'), tab('Child', 'Parent')]);
    const notifications = TestBed.inject(NotificationService);
    notifications.upsert(request('one', { tabId: 'Child' }));
    notifications.upsert(request('two', { tabId: 'Child' }));
    render();
    const child = row('Child');
    const tree = rail.tree();
    const childState = jest.fn();
    rail.railState.subscribe(childState);
    set('holdTabId', 'Child'); render();
    expect(card('Child').holdText()).toBe(true);
    twist('Parent'); render();
    expect(row('Child')).toBe(child);
    expect(card('Child').holdText()).toBe(true);
    card('Child').railState.emit('needs');
    expect(childState).toHaveBeenCalledWith({ tabId: 'Child', state: 'needs' });
    expect(rail.summaries().get('Parent')?.attentionChildren).toBe(1);
    expect(host.querySelector('[data-rail-parent-attention]')?.textContent).toBe('●1');
    expect(host.querySelector('[data-rail-parent-attention]')?.getAttribute('title')).toBe('1 child needs input');
    expect(notifications.snackbars()).toHaveLength(2);
    const layout = rail.layoutKey();
    setStates({ Child: 'needs' }); render();
    expect(rail.tree()).toBe(tree);
    expect(rail.layoutKey()).toBe(layout);
    expect(rail.count('needs')).toBe(1);
    toggle('waiting').click(); render();
    expect(host.querySelector('[data-testid=rail-group-attention]')?.textContent).toContain('● 1');
  });

  it('keeps orphan and parent relations independent in both densities and checks live finished candidates', () => {
    const { rail, row, card, set, tabs, setStates, render, replaceTiles, blockers } = mount([
      tab('X', 'Missing'), tab('Y', 'X'), tab('Z', 'X'), tab('Leaf'), tab('Orphan', 'Missing'),
    ]);
    setStates({ Y: 'done' });
    render();
    for (const density of ['comfortable', 'dense']) {
      set('density', density); render();
      expect(rail.relations().get('X')).toMatchObject({
        level: 1, missingParentLabel: 'agent session', total: 2, board: { boardCount: 2 },
      });
      expect(rail.relations().get('Y')).toMatchObject({ level: 2, missingParentLabel: null, parentTitle: 'X' });
    }
    const view = rail.clearFinishedView('X')!;
    expect(view).toEqual({ parentId: 'X', parentTitle: 'X', candidates: [{ tabId: 'Y', sessionId: 'sdk-Y' }] });
    expect(rail.clearFinishedCounts().get('X')).toBe(view.candidates.length);
    expect(card('X').clearFinishedCount()).toBe(view.candidates.length);
    for (const id of ['Y', 'Leaf', 'Orphan']) expect(card(id).clearFinishedCount()).toBe(0);
    const cleared = jest.fn();
    rail.clearFinishedRequested.subscribe(cleared);
    card('X').clearFinishedRequested.emit('X');
    expect(cleared).toHaveBeenCalledWith('X');
    for (const id of ['Y', 'Leaf', 'Orphan']) expect(rail.clearFinishedView(id)).toBeNull();
    expect(rail.focusClearFinishedTrigger('X')).toBe(true);
    expect(document.activeElement).toBe(row('X').querySelector('.rail-actions-trigger'));
    setStates({ Y: 'done', Z: 'done' }); render();
    expect(rail.clearFinishedView('X')?.candidates.map(candidate => candidate.tabId)).toEqual(['Y', 'Z']);
    blockers.set(new Map([['Y', 'unsent-input']]));
    render();
    expect(card('X').clearFinishedCount()).toBe(1);
    expect(rail.clearFinishedView('X')?.candidates.map(candidate => candidate.tabId)).toEqual(['Z']);
    expect(rail.clearFinishedCheck('X', view.candidates[0])).toEqual({ blocked: 'unsent-input' });
    blockers.set(new Map());
    tabs.update(list => list.map(item => item.id === 'Y' ? { ...item, claudeSessionId: 'rebound' as TabState['claudeSessionId'] } : item));
    expect(rail.clearFinishedCheck('X', view.candidates[0])).toBe('session changed');
    tabs.update(list => list.map(item => item.id === 'Y' ? { ...item, status: 'sleeping' } : item));
    expect(rail.clearFinishedCheck('X', { tabId: 'Y', sessionId: 'rebound' })).toBe('no longer finished');
    setStates({ Y: 'idle', Z: 'idle' }); render();
    expect(rail.clearFinishedCounts().get('X')).toBe(0);
    replaceTiles(['Leaf']); render();
    expect(rail.focusClearFinishedTrigger('X')).toBe(false);
  });

  it('flattens grandchildren, breaks cycles and ignores self-links in the rendered tree', () => {
    const { rail, row, host } = mount([
      tab('Root'), tab('Child', 'Root'), tab('Grandchild', 'Child'),
      tab('Cycle A', 'Cycle B'), tab('Cycle B', 'Cycle A'), tab('Self', 'Self'),
    ]);
    expect(row('Grandchild').parentElement?.parentElement).toBe(row('Root'));
    for (const id of ['Cycle A', 'Cycle B', 'Self']) {
      expect(row(id).getAttribute('aria-level')).toBe('1');
      expect(row(id).hasAttribute('aria-expanded')).toBe(false);
    }
    expect(host.querySelectorAll('[role="treeitem"]')).toHaveLength(6);
    expect(new Set(rail.tree().completeOrder).size).toBe(6);
  });

  it('holds passive focus repair through removal and selects a folded parent without toggling it', () => {
    const { rail, row, set, replaceTiles, render, twist } = mount([
      tab('Parent'), tab('Child', 'Parent'), tab('Leaf'),
    ]);
    const selected = jest.fn();
    rail.focusRequested.subscribe(selected);
    twist('Parent'); render();
    row('Parent').click();
    expect(selected).toHaveBeenCalledWith('Parent');
    expect(row('Parent').getAttribute('aria-expanded')).toBe('false');
    set('repairHold', true);
    replaceTiles(['Child', 'Leaf']);
    render();
    expect(document.activeElement).toBe(document.body);
    set('repairHold', false);
    render();
    expect(document.activeElement).toBe(row('Leaf'));
  });

  it('keeps a folded child dispatch in flight, recovers lost action focus, and releases snackbar suppression on teardown', async () => {
    const { fixture, rail, row, card, twist, render, dispatch } = mount([tab('Parent'), tab('Child', 'Parent')]);
    const notifications = TestBed.inject(NotificationService);
    const item = request('permission:child', { tabId: 'Child' });
    notifications.upsert(item);
    render();
    expect(notifications.snackbars()).toHaveLength(0);

    let finish!: (outcome: { kind: 'completed' }) => void;
    dispatch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const pending = rail.activate(item, 'allow');
    twist('Parent'); render();
    await rail.activate(item, 'allow');
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(card('Child').submittingKeys().has(item.key)).toBe(true);
    expect(notifications.snackbars()).toHaveLength(1);
    twist('Parent'); render();
    const action = row('Child').querySelector('button')!;
    action.focus();
    action.remove();
    finish({ kind: 'completed' });
    await pending;
    notifications.resolve(item.key, item.generation, item.source);
    render();
    expect(document.activeElement).toBe(row('Child'));

    notifications.upsert({ ...item, generation: 2 });
    render();
    expect(notifications.snackbars()).toHaveLength(0);
    fixture.destroy();
    expect(notifications.snackbars()).toHaveLength(1);
  });

  it('indexes 50 tiles once for needs, summaries and finished counts through the production facts source', async () => {
    const ids = Array.from({ length: 49 }, (_, i) => 'Child ' + i);
    const { rail, factsReads, lookupAcrossWorkspaces, setStates, render, dispatch } = mount([
      tab('Parent'), ...ids.map((id, i) => tab(id, 'Parent', i < 2 ? { claudeSessionId: 'duplicate' as TabState['claudeSessionId'] } : undefined)),
    ]);
    TestBed.inject(NotificationService).upsert(request('session-only', { sessionId: 'duplicate' }));
    setStates(Object.fromEntries(ids.map(id => [id, 'done'])));
    render();
    expect(rail.tree().completeOrder).toHaveLength(50);
    expect(rail.summaries().get('Parent')?.attentionChildren).toBe(1);
    expect(rail.clearFinishedCounts().get('Parent')).toBe(48);
    expect(rail.needsFor(rail.orderedTiles()[1]).map(entry => entry.key)).toEqual(['session-only']);
    expect(rail.needsFor(rail.orderedTiles()[2])).toEqual([]);
    expect(factsReads).toHaveBeenCalledTimes(50);
    expect(lookupAcrossWorkspaces).not.toHaveBeenCalled();
    await rail.activate(rail.localNeedsYou()[0], 'allow');
    expect(dispatch).toHaveBeenCalledWith('session-only', expect.any(Number), 'allow');
  });
});
