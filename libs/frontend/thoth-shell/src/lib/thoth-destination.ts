import type { ThothActiveTabId } from '@ptah-extension/core';

/** Tab identifiers for the Thoth hub, in rail order. */
export const THOTH_TAB_IDS = [
  'memory',
  'knowledge',
  'skills',
  'cron',
  'gateway',
] as const satisfies readonly ThothActiveTabId[];

/** Valid sub-views for `/thoth/memory/:view`. */
export const MEMORY_TAB_VIEWS = [
  'graph',
  'list',
  'timeline',
  'code',
  'health',
] as const;

export type MemoryTabView = (typeof MEMORY_TAB_VIEWS)[number];

/** Valid sub-views for `/thoth/knowledge/:view`. */
export const KNOWLEDGE_TAB_VIEWS = ['boards', 'library'] as const;

export type KnowledgeTabView = (typeof KNOWLEDGE_TAB_VIEWS)[number];

export type ThothTabView = MemoryTabView | KnowledgeTabView;

export interface ThothDestinationInput {
  readonly tab?: string | null;
  readonly view?: string | null;
}

export interface ThothDestinationContext {
  readonly isRemoteClient?: boolean;
  readonly rememberedTab?: ThothActiveTabId;
  readonly rememberedViews?: Partial<Record<ThothActiveTabId, string | null>>;
}

export interface ThothDestination {
  readonly tab: ThothActiveTabId;
  readonly view: ThothTabView | null;
  readonly commands:
    readonly [ThothActiveTabId] | readonly [ThothActiveTabId, ThothTabView];
  readonly path: string;
}

/** Whether `value` names a Thoth tab — the `/thoth/:tab` segment rule. */
export function isThothTabId(value: unknown): value is ThothActiveTabId {
  return (
    typeof value === 'string' &&
    (THOTH_TAB_IDS as readonly string[]).includes(value)
  );
}

/** Whether `value` names a valid Memory view. */
export function isMemoryTabView(value: unknown): value is MemoryTabView {
  return (
    typeof value === 'string' &&
    (MEMORY_TAB_VIEWS as readonly string[]).includes(value)
  );
}

/** Whether `value` names a valid Knowledge view. */
export function isKnowledgeTabView(value: unknown): value is KnowledgeTabView {
  return (
    typeof value === 'string' &&
    (KNOWLEDGE_TAB_VIEWS as readonly string[]).includes(value)
  );
}

/** Whether `(tab, view)` is an accepted `/thoth/:tab/:view` pair. */
export function isThothTabView(tab: unknown, view: unknown): boolean {
  if (tab === 'memory') return isMemoryTabView(view);
  if (tab === 'knowledge') return isKnowledgeTabView(view);
  return false;
}

/**
 * Pure destination resolver shared by Thoth links, redirects, and route
 * restore:
 * - Explicit tab/view wins over remembered state.
 * - Legacy Memory views `'boards'` and `'library'` map to `/thoth/knowledge/<view>`.
 * - `'library'` on a remote client collapses to `'boards'`.
 * - Unknown view falls back to the tab's default (`'graph'` / `'boards'`).
 * - Unknown non-empty tab falls back to `'memory'`.
 */
export function resolveThothDestination(
  input: ThothDestinationInput,
  ctx: ThothDestinationContext = {},
): ThothDestination {
  const isRemote = ctx.isRemoteClient === true;
  const rawTab = input.tab;
  const rawView = input.view;

  let tab: ThothActiveTabId;
  if (isThothTabId(rawTab)) {
    tab = rawTab;
  } else if (rawTab === undefined || rawTab === null || rawTab === '') {
    tab = isThothTabId(ctx.rememberedTab) ? ctx.rememberedTab : 'memory';
  } else {
    tab = 'memory';
  }

  const hasExplicitView =
    rawView !== undefined && rawView !== null && rawView !== '';

  let mappedLegacy = false;
  let effectiveView = rawView;
  if (tab === 'memory') {
    if (rawView === 'boards' || rawView === 'library') {
      tab = 'knowledge';
      mappedLegacy = true;
    } else if (!hasExplicitView) {
      const remembered = ctx.rememberedViews?.memory;
      if (remembered === 'boards' || remembered === 'library') {
        tab = 'knowledge';
        effectiveView = remembered;
        mappedLegacy = true;
      }
    }
  }

  if (tab === 'memory') {
    let view: MemoryTabView;
    let includeViewSegment = false;
    if (isMemoryTabView(rawView)) {
      view = rawView;
      includeViewSegment = true;
    } else if (hasExplicitView) {
      view = 'graph';
      includeViewSegment = true;
    } else {
      const remembered = ctx.rememberedViews?.memory;
      if (isMemoryTabView(remembered)) {
        view = remembered;
        includeViewSegment = true;
      } else {
        view = 'graph';
      }
    }
    const commands: ThothDestination['commands'] = includeViewSegment
      ? ['memory', view]
      : ['memory'];
    return {
      tab,
      view,
      commands,
      path: `/thoth/${commands.join('/')}`,
    };
  }

  if (tab === 'knowledge') {
    let view: KnowledgeTabView;
    let includeViewSegment = mappedLegacy;
    if (isKnowledgeTabView(effectiveView)) {
      view = effectiveView;
      includeViewSegment = true;
    } else if (hasExplicitView) {
      view = 'boards';
      includeViewSegment = true;
    } else {
      const remembered = ctx.rememberedViews?.knowledge;
      if (isKnowledgeTabView(remembered)) {
        view = remembered;
        includeViewSegment = true;
      } else {
        view = 'boards';
      }
    }

    if (isRemote && view === 'library') {
      view = 'boards';
      includeViewSegment = true;
    }

    const commands: ThothDestination['commands'] = includeViewSegment
      ? ['knowledge', view]
      : ['knowledge'];
    return {
      tab,
      view,
      commands,
      path: `/thoth/${commands.join('/')}`,
    };
  }

  return {
    tab,
    view: null,
    commands: [tab],
    path: `/thoth/${tab}`,
  };
}
