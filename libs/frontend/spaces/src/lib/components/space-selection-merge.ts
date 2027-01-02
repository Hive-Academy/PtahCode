import type { SpaceSharedSnapshot } from '@ptah-extension/shared';

export type SelectionItem = SpaceSharedSnapshot['selection'][number];

/**
 * Spaces (P6): the selection of the next turn is the app selection plus the
 * items that an app request put in the pending chip. Prompt items win on the
 * same `type` and `id`, and they stay inside the cap.
 */
function selectionKey(item: Pick<SelectionItem, 'type' | 'id'>): string {
  return JSON.stringify([item.type, item.id]);
}

export function mergeSelection(
  appItems: readonly SelectionItem[],
  promptItems: readonly SelectionItem[],
  limit: number,
): readonly SelectionItem[] {
  if (!promptItems.length) return appItems.slice(0, limit);
  const byKey = new Map<string, SelectionItem>();
  for (const item of promptItems) {
    byKey.set(selectionKey(item), item);
  }
  const promptKeys = new Set(byKey.keys());
  const seen = new Set<string>();
  const merged: SelectionItem[] = [];
  for (const item of appItems) {
    const key = selectionKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const winner = byKey.get(key);
    if (winner) {
      merged.push(winner);
      byKey.delete(key);
    } else {
      merged.push(item);
    }
  }
  const remaining = [...byKey.values()];
  if (merged.length + remaining.length <= limit) {
    return [...merged, ...remaining];
  }
  // Keep prompt items within the cap if app selection + prompt items exceed limit.
  const nonPromptBudget = Math.max(0, limit - promptKeys.size);
  let keptNonPrompt = 0;
  const capped: SelectionItem[] = [];
  for (const item of merged) {
    if (promptKeys.has(selectionKey(item))) {
      capped.push(item);
    } else if (keptNonPrompt < nonPromptBudget) {
      keptNonPrompt++;
      capped.push(item);
    }
  }
  return [...capped, ...remaining].slice(0, limit);
}
