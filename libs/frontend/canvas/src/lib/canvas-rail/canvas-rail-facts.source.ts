import { Injectable, computed, inject, type Signal } from '@angular/core';
import {
  ChatStore,
  SessionOrganizationCache,
  TabManagerService,
  isTabBusyGenerating,
  shortenParentLabel,
} from '@ptah-extension/chat';
import type { RailHandoffLink, RailParentIds, RailTabFacts } from './canvas-rail-parent-resolver';
import type { RailKnownChild } from './canvas-rail-tree';

export interface RailBoardIndex {
  readonly workspacePath: string;
  factsFor(tabId: string): RailTabFacts | null;
  organizationParent(sessionId: string): string | null;
  knownChildren(parentSessionId: string): readonly RailKnownChild[];
}

interface SuccessorLabel {
  readonly hops: number;
  readonly title: string;
}

interface BoardLabels {
  readonly titles: ReadonlyMap<string, string>;
  readonly successors: ReadonlyMap<string, SuccessorLabel>;
  readonly sessionNames: ReadonlyMap<string, string | null>;
}

function isRailHandoffLink(value: unknown): value is RailHandoffLink {
  if (typeof value !== 'object' || value === null) return false;
  const { tabId, aliasId, sessionId } = value as Partial<RailHandoffLink>;
  return typeof tabId === 'string' && tabId.trim().length > 0 &&
    (aliasId === null || (typeof aliasId === 'string' && aliasId.trim().length > 0)) &&
    (sessionId === null || (typeof sessionId === 'string' && sessionId.trim().length > 0));
}

function readRailHandoffLinks(tab: object): readonly RailHandoffLink[] {
  const { handoffFrom } = tab as { handoffFrom?: unknown };
  return Array.isArray(handoffFrom) ? handoffFrom.filter(isRailHandoffLink) : [];
}

function indexSuccessor(
  successors: Map<string, SuccessorLabel>,
  tabId: string,
  title: string,
  { sessionId, handoffFrom }: RailTabFacts,
): void {
  if (!sessionId || !title || !handoffFrom.length) return;
  const chain = new Set([tabId, ...handoffFrom.map(link => link.tabId)]);
  if (chain.size !== handoffFrom.length + 1) return;

  handoffFrom.forEach(({ tabId: sourceId, aliasId, sessionId: sourceSessionId }, i) => {
    const hops = i + 1;
    for (const id of [sourceId, aliasId, sourceSessionId]) {
      if (id && hops > (successors.get(id)?.hops ?? 0)) {
        successors.set(id, { hops, title });
      }
    }
  });
}

@Injectable({ providedIn: 'root' })
export class CanvasRailFactsSource {
  private readonly tabs = inject(TabManagerService);
  private readonly chatStore = inject(ChatStore);
  private readonly organization = inject(SessionOrganizationCache);
  private readonly indexes = new Map<string, Signal<RailBoardIndex>>();
  private readonly labels = new WeakMap<RailBoardIndex, BoardLabels>();

  boardIndex(workspacePath: string): Signal<RailBoardIndex> {
    let index = this.indexes.get(workspacePath);
    if (!index) {
      index = computed(() => this.buildIndex(workspacePath));
      this.indexes.set(workspacePath, index);
    }
    return index;
  }

  title(tabId: string, index: RailBoardIndex): string {
    return this.labels.get(index)?.titles.get(tabId) ?? '';
  }

  parentLabel({ parentTabId, parentSessionId, organizationParentId }: RailParentIds, index: RailBoardIndex): string {
    const labels = this.labels.get(index);
    let newest: SuccessorLabel | undefined;
    for (const id of [parentTabId, parentSessionId, organizationParentId]) {
      const successor = id ? labels?.successors.get(id) : undefined;
      if (successor && (!newest || successor.hops > newest.hops)) newest = successor;
    }
    if (newest) return shortenParentLabel(newest.title);

    const tabTitle = parentTabId
      ? this.tabs.findTabByIdAcrossWorkspaces(parentTabId)?.tab.title.trim()
      : undefined;
    if (tabTitle) return shortenParentLabel(tabTitle);

    const sessionIds = new Set([parentSessionId, organizationParentId]);
    for (const id of sessionIds) {
      const title = id ? this.tabs.findTabBySessionId(id)?.title.trim() : undefined;
      if (title) return shortenParentLabel(title);
    }
    for (const id of sessionIds) {
      const name = id ? labels?.sessionNames.get(id)?.trim() : undefined;
      if (name) return shortenParentLabel(name);
    }
    return shortenParentLabel(null);
  }

  private buildIndex(workspacePath: string): RailBoardIndex {
    this.tabs.backgroundTabsRevision();
    const tabs = this.tabs.getWorkspaceTabs(workspacePath);
    const facts = new Map<string, RailTabFacts>();
    const titles = new Map<string, string>();
    const successors = new Map<string, SuccessorLabel>();
    const sessionNames = new Map<string, string | null>();
    const organizationParents = new Map<string, string>();
    const childrenByParent = new Map<string, Map<string, RailKnownChild>>();
    const childrenWithParentTab: { parentTabId: string; sessionId: string; running: boolean }[] = [];

    const addChild = (parentId: string, sessionId: string, running: boolean) => {
      let children = childrenByParent.get(parentId);
      if (!children) {
        children = new Map();
        childrenByParent.set(parentId, children);
      }
      children.set(sessionId, { sessionId, running: running || (children.get(sessionId)?.running ?? false) });
    };

    for (const session of this.chatStore.sessions()) {
      sessionNames.set(session.id, session.name);
      const parentId = session.organization?.parentSessionId;
      if (parentId) {
        organizationParents.set(session.id, parentId);
        addChild(parentId, session.id, false);
      }
    }

    for (const tab of tabs) {
      const tabFacts: RailTabFacts = {
        sessionId: tab.claudeSessionId ?? null,
        lastActivityAt: tab.lastActivityAt,
        parentTabId: tab.agentOrigin?.parentTabId ?? null,
        parentSessionId: tab.agentOrigin?.parentSessionId ?? null,
        handoffFrom: readRailHandoffLinks(tab),
        status: tab.status,
        hasQueuedInput: !!tab.queuedContent,
        hasBackgroundWork: !!tab.pendingBackgroundTasks?.length,
      };
      facts.set(tab.id, tabFacts);
      titles.set(tab.id, tab.title);
      indexSuccessor(successors, tab.id, tab.title.trim(), tabFacts);

      const { sessionId, parentSessionId, parentTabId } = tabFacts;
      if (!sessionId) continue;
      const parentId = organizationParents.get(sessionId) ?? parentSessionId;
      if (!parentId && !parentTabId) continue;
      const running = isTabBusyGenerating({
        status: tab.status,
        streamingState: tab.streamingState,
        isStreamingTab: false,
      });
      if (parentId) addChild(parentId, sessionId, running);
      else if (parentTabId) childrenWithParentTab.push({ parentTabId, sessionId, running });
    }

    for (const { parentTabId, sessionId, running } of childrenWithParentTab) {
      const parentId = facts.get(parentTabId)?.sessionId;
      if (parentId) addChild(parentId, sessionId, running);
    }

    const known = new Map([...childrenByParent].map(([id, children]) => [id, [...children.values()]]));
    const index: RailBoardIndex = {
      workspacePath,
      factsFor: tabId => facts.get(tabId) ?? null,
      organizationParent: sessionId =>
        this.organization.organizationFor(sessionId)()?.parentSessionId ??
        organizationParents.get(sessionId) ?? null,
      knownChildren: parentId => known.get(parentId) ?? [],
    };
    this.labels.set(index, { titles, successors, sessionNames });
    return index;
  }
}
