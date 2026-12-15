/** An explicit selection request. Each selection gets its own revision. */
export interface RailRevealRequest {
  readonly workspacePath: string;
  readonly tabId: string;
  readonly revision: number;
}

export interface RailRevealPlan {
  readonly openGroup: string | null;
  readonly openParent: string | null;
  readonly message: string | null;
}

export function planRailReveal(
  tabId: string,
  tree: { readonly rootOf: ReadonlyMap<string, string>; readonly groupOf: ReadonlyMap<string, string> },
  isGroupOpen: (key: string) => boolean,
  isParentOpen: (rootId: string) => boolean,
  labels: { title(id: string): string; groupLabel(key: string): string },
): RailRevealPlan | null {
  const group = tree.groupOf.get(tabId);
  if (group === undefined) return null;

  const parent = tree.rootOf.get(tabId);
  const openGroup = isGroupOpen(group) ? null : group;
  const openParent = parent !== undefined && !isParentOpen(parent) ? parent : null;
  if (openGroup === null && openParent === null) return { openGroup, openParent, message: null };

  const opened: string[] = [];
  if (openGroup !== null) opened.push(labels.groupLabel(openGroup));
  if (openParent !== null) opened.push(labels.title(openParent));
  return { openGroup, openParent, message: `${labels.title(tabId)} shown: opened ${opened.join(' and ')}` };
}
