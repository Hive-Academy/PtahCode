import { MAX_GROUPS, OTHER_GROUP_ID, type NodeGroup } from './group.types';

/** FNV-1a, 32 bit. Stable across runs and machines. */
export function hashId(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Color slot (0 to 7, the theme tokens `--graph-group-N`) per group id.
 *
 * A named group takes the slot of its id hash. When two groups collide, the one with the smaller
 * id keeps the slot and the other takes the next free one. Because only the set of ids decides,
 * one added memory does not repaint groups whose id did not change. "Other" always takes the last
 * slot, so named groups use slots 0 to `MAX_GROUPS - 2`.
 */
export function assignGroupColors(
  groups: readonly NodeGroup[],
): Map<string, number> {
  const namedSlots = MAX_GROUPS - 1;
  const slots = new Map<string, number>();
  const taken = new Set<number>();
  const named = groups
    .filter((group) => !group.other)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const group of named) {
    let slot = hashId(group.id) % namedSlots;
    for (let tries = 0; tries < namedSlots && taken.has(slot); tries += 1) {
      slot = (slot + 1) % namedSlots;
    }
    taken.add(slot);
    slots.set(group.id, slot);
  }
  for (const group of groups)
    if (group.other) slots.set(group.id, MAX_GROUPS - 1);
  if (!slots.has(OTHER_GROUP_ID)) slots.set(OTHER_GROUP_ID, MAX_GROUPS - 1);
  return slots;
}
