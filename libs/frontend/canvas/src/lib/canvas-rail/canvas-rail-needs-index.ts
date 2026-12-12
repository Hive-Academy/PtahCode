import type { RailTabFacts } from './canvas-rail-parent-resolver';

export function buildRailNeedsIndex<I extends {
  key: string;
  workspacePath?: string;
  tabId?: string | null;
  sessionId?: string | null;
}>(
  items: readonly I[],
  workspacePath: string,
  orderedTileIds: readonly string[],
  factsFor: (tabId: string) => RailTabFacts | null,
): {
  readonly local: readonly I[];
  readonly byTile: ReadonlyMap<string, readonly I[]>;
  readonly tileOfKey: ReadonlyMap<string, string>;
} {
  const tiledIds = new Set(orderedTileIds);
  const firstBySession = new Map<string, string>();
  for (const tabId of orderedTileIds) {
    const sessionId = factsFor(tabId)?.sessionId;
    if (sessionId && !firstBySession.has(sessionId)) firstBySession.set(sessionId, tabId);
  }

  const local: I[] = [];
  const byTile = new Map<string, I[]>();
  const tileOfKey = new Map<string, string>();
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.workspacePath !== workspacePath) continue;
    const tabId = item.tabId && tiledIds.has(item.tabId) ? item.tabId
      : item.sessionId ? firstBySession.get(item.sessionId) : undefined;
    if (tabId === undefined) continue;
    const assigned = byTile.get(tabId) ?? [];
    assigned.push(item);
    byTile.set(tabId, assigned);
    tileOfKey.set(item.key, tabId);
    local.push(item);
  }
  return { local, byTile, tileOfKey };
}
