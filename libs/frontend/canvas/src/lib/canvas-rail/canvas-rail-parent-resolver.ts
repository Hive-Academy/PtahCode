/** The tile fields the rail tree reads. */
export interface RailTreeTile {
  readonly tabId: string;
  readonly order: number;
}

/** Structural twin of the session handoff link. */
export interface RailHandoffLink {
  readonly tabId: string;
  readonly aliasId: string | null;
  readonly sessionId: string | null;
}

export interface RailTabFacts {
  readonly sessionId: string | null;
  readonly lastActivityAt: number | undefined;
  readonly parentTabId: string | null;
  readonly parentSessionId: string | null;
  readonly handoffFrom: readonly RailHandoffLink[];
  readonly status: string;
  readonly hasQueuedInput: boolean;
  readonly hasBackgroundWork: boolean;
}

export interface RailParentIds {
  readonly parentTabId: string | null;
  readonly parentSessionId: string | null;
  readonly organizationParentId: string | null;
}

export type RailParentStep =
  | 'tab-id'
  | 'sdk-via-tab-id'
  | 'sdk-via-session-id'
  | 'organization'
  | 'handoff';

export type RailParentResolution =
  | { readonly kind: 'child'; readonly rootTabId: string; readonly step: RailParentStep; readonly ids: RailParentIds }
  | { readonly kind: 'orphan'; readonly ids: RailParentIds }
  | { readonly kind: 'root' };

export interface RailResolverInput<T extends RailTreeTile> {
  readonly tiles: readonly T[];
  /** Null or missing facts exclude a tile from parent matching. */
  readonly facts: ReadonlyMap<string, RailTabFacts | null>;
  readonly organizationParent: (sessionId: string) => string | null;
}

interface Successor extends RailTreeTile {
  readonly hops: number;
}

type ParentMatch = { readonly tabId: string; readonly step: RailParentStep };

function compareSuccessors(a: Successor, b: Successor): number {
  return b.hops - a.hops || a.order - b.order;
}

function indexSuccessor(
  index: Map<string, Successor[]>,
  tile: RailTreeTile,
  facts: RailTabFacts,
): void {
  if (!facts.sessionId || facts.handoffFrom.length === 0) return;
  const seen = new Set([tile.tabId]);
  for (const link of facts.handoffFrom) {
    if (seen.has(link.tabId)) return;
    seen.add(link.tabId);
  }

  // Offer the deepest link first so repeated aliases from this tile keep its best rank.
  for (let i = facts.handoffFrom.length - 1; i >= 0; i--) {
    const { tabId, aliasId, sessionId } = facts.handoffFrom[i];
    const candidate = { tabId: tile.tabId, hops: i + 1, order: tile.order };
    for (const id of [tabId, aliasId, sessionId]) {
      if (!id) continue;
      const best = index.get(id) ?? [];
      if (best.some(entry => entry.tabId === tile.tabId)) continue;
      best.push(candidate);
      best.sort(compareSuccessors);
      if (best.length > 2) best.pop();
      index.set(id, best);
    }
  }
}

function matchParent(
  tabId: string,
  ids: RailParentIds,
  byTab: ReadonlySet<string>,
  bySession: ReadonlyMap<string, string>,
  successors: ReadonlyMap<string, readonly Successor[]>,
): ParentMatch | undefined {
  const { parentTabId, parentSessionId, organizationParentId } = ids;
  if (parentTabId && parentTabId !== tabId && byTab.has(parentTabId)) {
    return { tabId: parentTabId, step: 'tab-id' };
  }

  const sdkSources: readonly [string | null, RailParentStep][] = [
    [parentTabId, 'sdk-via-tab-id'],
    [parentSessionId, 'sdk-via-session-id'],
    [organizationParentId, 'organization'],
  ];
  for (const [id, step] of sdkSources) {
    const parent = id ? bySession.get(id) : undefined;
    if (parent !== undefined && parent !== tabId) return { tabId: parent, step };
  }

  let best: Successor | undefined;
  for (const [id] of sdkSources) {
    const candidate = id ? successors.get(id)?.find(entry => entry.tabId !== tabId) : undefined;
    if (candidate && (!best || compareSuccessors(candidate, best) < 0)) best = candidate;
  }
  return best && { tabId: best.tabId, step: 'handoff' };
}

function removeCycles(matches: Map<string, ParentMatch>): void {
  const visited = new Set<string>();
  for (const start of matches.keys()) {
    const path = new Map<string, number>();
    let current: string | undefined = start;
    while (current !== undefined && !visited.has(current)) {
      visited.add(current);
      path.set(current, path.size);
      current = matches.get(current)?.tabId;
    }
    const cycleStart = current === undefined ? undefined : path.get(current);
    if (cycleStart === undefined) continue;
    for (const [tabId, index] of path) {
      if (index >= cycleStart) matches.delete(tabId);
    }
  }
}

export function resolveRailParents<T extends RailTreeTile>(
  input: RailResolverInput<T>,
): ReadonlyMap<string, RailParentResolution> {
  const tiles = [...input.tiles].sort((a, b) => a.order - b.order);
  const byTab = new Set<string>();
  const bySession = new Map<string, string>();
  const successors = new Map<string, Successor[]>();
  for (const tile of tiles) {
    const facts = input.facts.get(tile.tabId);
    if (!facts) continue;
    byTab.add(tile.tabId);
    if (facts.sessionId && !bySession.has(facts.sessionId)) {
      bySession.set(facts.sessionId, tile.tabId);
    }
    indexSuccessor(successors, tile, facts);
  }

  const matches = new Map<string, ParentMatch>();
  const idsByTab = new Map<string, RailParentIds>();
  for (const { tabId } of tiles) {
    const facts = input.facts.get(tabId);
    const ids: RailParentIds = {
      parentTabId: facts?.parentTabId || null,
      parentSessionId: facts?.parentSessionId || null,
      organizationParentId: (facts?.sessionId && input.organizationParent(facts.sessionId)) || null,
    };
    idsByTab.set(tabId, ids);
    const match = matchParent(tabId, ids, byTab, bySession, successors);
    if (match) matches.set(tabId, match);
  }

  removeCycles(matches);
  const result = new Map<string, RailParentResolution>();
  const roots = new Map<string, string>();
  for (const [tabId, ids] of idsByTab) {
    const match = matches.get(tabId);
    if (!match) {
      const hasSource = ids.parentTabId || ids.parentSessionId || ids.organizationParentId;
      result.set(tabId, hasSource ? { kind: 'orphan', ids } : { kind: 'root' });
      continue;
    }

    const path: string[] = [];
    let current = tabId;
    while (!roots.has(current)) {
      const edge = matches.get(current);
      if (!edge) break;
      path.push(current);
      current = edge.tabId;
    }
    const rootTabId = roots.get(current) ?? current;
    for (const id of path) roots.set(id, rootTabId);
    result.set(tabId, { kind: 'child', rootTabId, step: match.step, ids });
  }
  return result;
}
