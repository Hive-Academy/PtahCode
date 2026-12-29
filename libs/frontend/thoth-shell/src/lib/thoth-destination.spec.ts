import {
  KNOWLEDGE_TAB_VIEWS,
  MEMORY_TAB_VIEWS,
  THOTH_TAB_IDS,
  isKnowledgeTabView,
  isMemoryTabView,
  isThothTabId,
  isThothTabView,
  resolveThothDestination,
} from './thoth-destination';

describe('resolveThothDestination', () => {
  it('uses remembered tab when no explicit tab is given', () => {
    expect(resolveThothDestination({}, { rememberedTab: 'cron' })).toEqual({
      tab: 'cron',
      view: null,
      commands: ['cron'],
      path: '/thoth/cron',
    });

    expect(resolveThothDestination({}, { rememberedTab: 'memory' })).toEqual({
      tab: 'memory',
      view: 'graph',
      commands: ['memory'],
      path: '/thoth/memory',
    });
  });

  it('explicit destination wins over remembered tab and remembered views', () => {
    expect(
      resolveThothDestination(
        { tab: 'memory', view: 'list' },
        {
          rememberedTab: 'cron',
          rememberedViews: { memory: 'timeline', knowledge: 'library' },
        },
      ),
    ).toEqual({
      tab: 'memory',
      view: 'list',
      commands: ['memory', 'list'],
      path: '/thoth/memory/list',
    });
  });

  it('maps legacy Memory views boards and library to /thoth/knowledge/<view>', () => {
    expect(resolveThothDestination({ tab: 'memory', view: 'boards' })).toEqual({
      tab: 'knowledge',
      view: 'boards',
      commands: ['knowledge', 'boards'],
      path: '/thoth/knowledge/boards',
    });
    expect(resolveThothDestination({ tab: 'memory', view: 'library' })).toEqual(
      {
        tab: 'knowledge',
        view: 'library',
        commands: ['knowledge', 'library'],
        path: '/thoth/knowledge/library',
      },
    );
  });

  it('collapses library to boards on a remote client for both knowledge and legacy memory links', () => {
    expect(
      resolveThothDestination(
        { tab: 'knowledge', view: 'library' },
        { isRemoteClient: true },
      ),
    ).toEqual({
      tab: 'knowledge',
      view: 'boards',
      commands: ['knowledge', 'boards'],
      path: '/thoth/knowledge/boards',
    });

    expect(
      resolveThothDestination(
        { tab: 'memory', view: 'library' },
        { isRemoteClient: true },
      ),
    ).toEqual({
      tab: 'knowledge',
      view: 'boards',
      commands: ['knowledge', 'boards'],
      path: '/thoth/knowledge/boards',
    });

    expect(
      resolveThothDestination(
        { tab: 'knowledge' },
        {
          isRemoteClient: true,
          rememberedViews: { knowledge: 'library' },
        },
      ),
    ).toEqual({
      tab: 'knowledge',
      view: 'boards',
      commands: ['knowledge', 'boards'],
      path: '/thoth/knowledge/boards',
    });
  });

  it('falls back to tab default on unknown view and to memory on unknown tab', () => {
    expect(
      resolveThothDestination(
        { tab: 'memory', view: 'bogus' },
        { rememberedViews: { memory: 'health' } },
      ),
    ).toEqual({
      tab: 'memory',
      view: 'graph',
      commands: ['memory', 'graph'],
      path: '/thoth/memory/graph',
    });

    expect(
      resolveThothDestination({ tab: 'knowledge', view: 'bogus' }),
    ).toEqual({
      tab: 'knowledge',
      view: 'boards',
      commands: ['knowledge', 'boards'],
      path: '/thoth/knowledge/boards',
    });

    expect(
      resolveThothDestination({ tab: 'bogus' }, { rememberedTab: 'cron' }),
    ).toEqual({
      tab: 'memory',
      view: 'graph',
      commands: ['memory'],
      path: '/thoth/memory',
    });
  });

  it('restores remembered view per tab when no explicit view is passed', () => {
    expect(
      resolveThothDestination(
        { tab: 'memory' },
        { rememberedViews: { memory: 'timeline' } },
      ),
    ).toEqual({
      tab: 'memory',
      view: 'timeline',
      commands: ['memory', 'timeline'],
      path: '/thoth/memory/timeline',
    });
  });

  it('normalizes legacy remembered Memory views boards and library when no explicit view wins', () => {
    expect(
      resolveThothDestination(
        {},
        {
          rememberedTab: 'memory',
          rememberedViews: { memory: 'boards' },
        },
      ),
    ).toEqual({
      tab: 'knowledge',
      view: 'boards',
      commands: ['knowledge', 'boards'],
      path: '/thoth/knowledge/boards',
    });

    expect(
      resolveThothDestination(
        { tab: 'memory' },
        { rememberedViews: { memory: 'library' } },
      ),
    ).toEqual({
      tab: 'knowledge',
      view: 'library',
      commands: ['knowledge', 'library'],
      path: '/thoth/knowledge/library',
    });

    expect(
      resolveThothDestination(
        {},
        {
          isRemoteClient: true,
          rememberedTab: 'memory',
          rememberedViews: { memory: 'library' },
        },
      ),
    ).toEqual({
      tab: 'knowledge',
      view: 'boards',
      commands: ['knowledge', 'boards'],
      path: '/thoth/knowledge/boards',
    });

    expect(
      resolveThothDestination(
        { tab: 'memory', view: 'graph' },
        { rememberedViews: { memory: 'boards' } },
      ),
    ).toEqual({
      tab: 'memory',
      view: 'graph',
      commands: ['memory', 'graph'],
      path: '/thoth/memory/graph',
    });
  });
});

describe('tab & view guards', () => {
  it.each(THOTH_TAB_IDS)('isThothTabId accepts %s', (tab) => {
    expect(isThothTabId(tab)).toBe(true);
  });

  it.each(MEMORY_TAB_VIEWS)('accepts memory view %s', (view) => {
    expect(isMemoryTabView(view)).toBe(true);
    expect(isThothTabView('memory', view)).toBe(true);
    expect(isThothTabView('knowledge', view)).toBe(false);
  });

  it.each(KNOWLEDGE_TAB_VIEWS)('accepts knowledge view %s', (view) => {
    expect(isKnowledgeTabView(view)).toBe(true);
    expect(isThothTabView('knowledge', view)).toBe(true);
    expect(isThothTabView('memory', view)).toBe(false);
  });

  it('rejects cross-tab or unknown views', () => {
    expect(isThothTabView('skills', 'graph')).toBe(false);
    expect(isThothTabView('memory', 'boards')).toBe(false);
    expect(isThothTabView('memory', 'library')).toBe(false);
    expect(isThothTabView('knowledge', 'health')).toBe(false);
  });
});
