import { railNeighbourAfterRemoval } from './canvas-rail-tree';

export type RailFocusOwner =
  | { readonly kind: 'row'; readonly id: string }
  | { readonly kind: 'action'; readonly id: string }
  | { readonly kind: 'editor'; readonly id: string }
  | { readonly kind: 'header'; readonly key: string }
  | { readonly kind: 'outside' }
  | { readonly kind: 'none' };

export function railFocusOwnerOf(target: Element | null, host: HTMLElement): RailFocusOwner {
  if (!target) return { kind: 'none' };
  if (!host.contains(target)) return { kind: 'outside' };

  const row = target.closest<HTMLElement>('[data-rail-row-id]');
  const id = row?.dataset['railRowId'];
  if (id !== undefined && row && host.contains(row)) {
    if (target === row) return { kind: 'row', id };
    if (target.matches('input[aria-label="Session name"]')) return { kind: 'editor', id };
    return { kind: 'action', id };
  }

  const toggle = target.closest<HTMLElement>('[data-rail-group-toggle]');
  const key = toggle?.dataset['railGroupToggle'];
  return key !== undefined && toggle && host.contains(toggle) ? { kind: 'header', key } : { kind: 'none' };
}

export interface RailFocusRestoreContext {
  readonly visibleIds: readonly string[];
  readonly previousVisibleIds: readonly string[];
  readonly rootOf: ReadonlyMap<string, string>;
  readonly groupOf: ReadonlyMap<string, string>;
  isGroupOpen(key: string): boolean;
  isParentOpen(rootId: string): boolean;
}

export function railFocusRestoreTarget(
  owner: RailFocusOwner,
  ctx: RailFocusRestoreContext,
): { readonly kind: 'row'; readonly id: string } | { readonly kind: 'header'; readonly key: string } | null {
  if (!('id' in owner)) return null;
  const { id } = owner;
  if (ctx.visibleIds.includes(id)) return { kind: 'row', id };

  const parent = ctx.rootOf.get(id);
  if (parent !== undefined && !ctx.isParentOpen(parent) && ctx.visibleIds.includes(parent)) {
    return { kind: 'row', id: parent };
  }

  const group = ctx.groupOf.get(id);
  if (group !== undefined && !ctx.isGroupOpen(group)) return { kind: 'header', key: group };

  const neighbour = railNeighbourAfterRemoval(ctx.previousVisibleIds, ctx.visibleIds, id);
  if (neighbour !== null) return { kind: 'row', id: neighbour };
  // The tree inserts groupOf entries in display order.
  const firstGroup = ctx.groupOf.values().next().value;
  return firstGroup === undefined ? null : { kind: 'header', key: firstGroup };
}
