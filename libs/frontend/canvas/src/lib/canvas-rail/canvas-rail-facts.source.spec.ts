import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ChatStore, SessionOrganizationCache, TabManagerService } from '@ptah-extension/chat';
import { CanvasRailFactsSource } from './canvas-rail-facts.source';

const BOARD = '/board';
const OTHER = '/other';

function tab(id: string, overrides: Record<string, unknown> = {}) {
  return { id, title: id, status: 'loaded', streamingState: null, claudeSessionId: `sdk-${id}`, ...overrides };
}

function session(id: string, parentSessionId: string | null = null, name = id) {
  return { id, name, organization: { parentSessionId } };
}

function setup() {
  const tabs = signal([tab('local')]);
  const foreign = [tab('foreign', { title: 'Parent in another workspace' })];
  const sessions = signal([session('sdk-listed', 'sdk-parent', 'Listed parent')]);
  const revision = signal(0);
  const loadedOrganization = signal<{ parentSessionId: string } | null>(null);
  const organizationFor = jest.fn(() => loadedOrganization);
  const getWorkspaceTabs = jest.fn((path: string) => path === BOARD ? tabs() : foreign);
  const findTabByIdAcrossWorkspaces = jest.fn((id: string) =>
    id === 'foreign' ? { tab: foreign[0], workspacePath: OTHER } : null,
  );
  const findTabBySessionId = jest.fn((id: string) => id === 'sdk-bound' ? tab('Bound parent') : null);
  TestBed.configureTestingModule({
    providers: [
      { provide: ChatStore, useValue: { sessions } },
      { provide: SessionOrganizationCache, useValue: { organizationFor } },
      { provide: TabManagerService, useValue: {
        backgroundTabsRevision: revision,
        getWorkspaceTabs,
        findTabByIdAcrossWorkspaces,
        findTabBySessionId,
      } },
    ],
  });
  const source = TestBed.inject(CanvasRailFactsSource);
  return {
    source, tabs, sessions, revision, loadedOrganization, organizationFor, getWorkspaceTabs,
    findTabByIdAcrossWorkspaces, findTabBySessionId,
  };
}

describe('CanvasRailFactsSource', () => {
  it('indexes once per tab or session-list change and invalidates on background revision', () => {
    const { source, tabs, sessions, revision, getWorkspaceTabs } = setup();
    const cached = source.boardIndex(BOARD);
    expect(source.boardIndex(BOARD)).toBe(cached);
    const initial = cached();
    for (let i = 0; i < 3; i++) {
      expect(cached()).toBe(initial);
      expect(initial.factsFor('local')).toBe(initial.factsFor('local'));
      expect(initial.factsFor('foreign')).toBeNull();
      expect(source.title('foreign', initial)).toBe('');
    }
    expect(getWorkspaceTabs).toHaveBeenCalledTimes(1);

    tabs.set([tab('updated')]);
    expect(cached().factsFor('updated')).not.toBeNull();
    expect(cached().factsFor('local')).toBeNull();
    expect(getWorkspaceTabs).toHaveBeenCalledTimes(2);

    sessions.set([session('sdk-new', 'sdk-parent')]);
    expect(cached().knownChildren('sdk-parent')).toEqual([{ sessionId: 'sdk-new', running: false }]);
    expect(getWorkspaceTabs).toHaveBeenCalledTimes(3);

    const background = source.boardIndex(OTHER);
    const beforeRevision = background();
    expect(beforeRevision.factsFor('foreign')).not.toBeNull();
    revision.update(value => value + 1);
    expect(background()).not.toBe(beforeRevision);
    expect(getWorkspaceTabs.mock.calls).toEqual([[BOARD], [BOARD], [BOARD], [OTHER], [OTHER]]);
  });

  it('reads origin and activity facts from board tabs and drops malformed handoff links', () => {
    const { source, tabs } = setup();
    const valid = { tabId: 'source', aliasId: 'alias', sessionId: null };
    tabs.set([tab('local', {
      lastActivityAt: 42, agentOrigin: { parentTabId: 'parent', parentSessionId: 'sdk-parent' },
      handoffFrom: [null, {}, { tabId: false, aliasId: null, sessionId: null }, valid],
      queuedContent: 'queued', pendingBackgroundTasks: [{ id: 'work' }],
    }), tab('old', { handoffFrom: 'invalid' })]);
    const index = source.boardIndex(BOARD)();
    expect(index.factsFor('local')).toEqual({
      sessionId: 'sdk-local', lastActivityAt: 42, parentTabId: 'parent', parentSessionId: 'sdk-parent',
      handoffFrom: [valid], status: 'loaded', hasQueuedInput: true, hasBackgroundWork: true,
    });
    expect(index.factsFor('old')?.handoffFrom).toEqual([]);
  });

  it('indexes loaded organization rows once and reacts to a late organization record', () => {
    const { source, sessions, loadedOrganization, organizationFor, getWorkspaceTabs } = setup();
    const readParent = jest.fn(() => 'sdk-from-list');
    sessions.set([{
      id: 'sdk-local', name: 'Child',
      organization: { get parentSessionId() { return readParent(); } },
    }]);
    const index = source.boardIndex(BOARD);
    const parent = computed(() => index().organizationParent('sdk-local'));
    expect(parent()).toBe('sdk-from-list');
    expect(index().knownChildren('sdk-from-list')).toEqual([{ sessionId: 'sdk-local', running: false }]);
    loadedOrganization.set({ parentSessionId: 'sdk-from-cache' });
    expect(parent()).toBe('sdk-from-cache');
    expect(organizationFor.mock.calls.length).toBe(2);
    expect(readParent).toHaveBeenCalledTimes(1);
    expect(getWorkspaceTabs).toHaveBeenCalledTimes(1);
  });

  it('merges session-list and workspace children by SDK id, keeping running duplicates', () => {
    const { source, tabs, sessions, findTabByIdAcrossWorkspaces, findTabBySessionId } = setup();
    const agentOrigin = { parentTabId: 'parent', parentSessionId: 'sdk-parent' };
    sessions.set([session('sdk-duplicate', 'sdk-parent'), session('sdk-off-board', 'sdk-parent')]);
    tabs.set([
      tab('copy-a', { claudeSessionId: 'sdk-duplicate', status: 'streaming' }),
      tab('copy-b', { claudeSessionId: 'sdk-duplicate' }),
      tab('open', { agentOrigin }),
      tab('only-tab-id', { agentOrigin: { parentTabId: 'parent', parentSessionId: null } }),
      tab('parent'),
    ]);
    const index = source.boardIndex(BOARD)();
    expect(index.knownChildren('sdk-parent')).toEqual([
      { sessionId: 'sdk-duplicate', running: true },
      { sessionId: 'sdk-off-board', running: false },
      { sessionId: 'sdk-open', running: false },
      { sessionId: 'sdk-only-tab-id', running: false },
    ]);
    expect(index.knownChildren('missing')).toEqual([]);
    expect(source.title('open', index)).toBe('open');
    expect(findTabByIdAcrossWorkspaces).not.toHaveBeenCalled();
    expect(findTabBySessionId).not.toHaveBeenCalled();
  });

  it('labels the newest confirmed successor before any cross-partition lookup', () => {
    const { source, tabs, findTabByIdAcrossWorkspaces, findTabBySessionId } = setup();
    const link = (tabId: string) => ({ tabId, aliasId: null, sessionId: null });
    const title = 'The newest confirmed successor has an unusually long title';
    tabs.set([
      tab('first', { handoffFrom: [link('foreign')] }),
      tab('newest', { title, handoffFrom: [link('first'), link('foreign')] }),
      tab('pending', { claudeSessionId: null, handoffFrom: [link('newest'), link('first'), link('foreign')] }),
      tab('cyclic', { handoffFrom: [link('cyclic'), link('first'), link('foreign')] }),
    ]);
    const index = source.boardIndex(BOARD)();
    expect(source.parentLabel({ parentTabId: 'foreign', parentSessionId: 'sdk-bound', organizationParentId: null }, index))
      .toBe(`${title.slice(0, 31)}…`);
    expect(findTabByIdAcrossWorkspaces).not.toHaveBeenCalled();
    expect(findTabBySessionId).not.toHaveBeenCalled();
  });

  it('falls back through any-workspace parent, bound tab, session-list name and agent session', () => {
    const { source, findTabByIdAcrossWorkspaces, findTabBySessionId } = setup();
    const index = source.boardIndex(BOARD)();
    const ids = { parentTabId: 'foreign', parentSessionId: 'sdk-listed', organizationParentId: 'sdk-bound' };
    expect(source.parentLabel(ids, index)).toBe('Parent in another workspace');
    expect(findTabByIdAcrossWorkspaces).toHaveBeenCalledWith('foreign');
    expect(findTabBySessionId).not.toHaveBeenCalled();
    expect(source.parentLabel({ ...ids, parentTabId: 'missing' }, index)).toBe('Bound parent');
    expect(source.parentLabel({ ...ids, parentTabId: null, organizationParentId: null }, index)).toBe('Listed parent');
    expect(source.parentLabel({ parentTabId: null, parentSessionId: null, organizationParentId: 'missing' }, index))
      .toBe('agent session');
  });
});
