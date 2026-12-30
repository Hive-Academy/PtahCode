import type { GroupAssignment } from '../grouping/group.types';
import type { GraphModel } from './graph.types';

/** The ids of the members of every bubble of the model, by bubble id. */
function bubbleMembers(
  model: GraphModel,
  assignment: GroupAssignment | null,
): ReadonlyMap<string, readonly string[]> {
  const members = new Map<string, readonly string[]>();
  if (!assignment) return members;
  for (const node of model.nodes) {
    if (!node.bubble) continue;
    const group = assignment.groups.find(
      (item) => item.id === node.bubble?.groupId,
    );
    if (group) members.set(node.id, group.nodeIds);
  }
  return members;
}

/**
 * A closed group is one bubble, so its memories are not on the canvas. The bubble takes part in
 * a focus or a search when any memory inside it does, so that it is not dimmed by mistake.
 */
export function withBubbleIds(
  ids: ReadonlySet<string> | null,
  model: GraphModel,
  assignment: GroupAssignment | null,
): ReadonlySet<string> | null {
  if (!ids) return null;
  const bubbles = bubbleMembers(model, assignment);
  if (bubbles.size === 0) return ids;
  const next = new Set(ids);
  for (const [bubbleId, members] of bubbles) {
    if (members.some((id) => ids.has(id))) next.add(bubbleId);
  }
  return next;
}

/** Same as `withBubbleIds` for a focus map: a bubble gets the smallest distance of its members. */
export function withBubbleDistances(
  distances: ReadonlyMap<string, number> | null,
  model: GraphModel,
  assignment: GroupAssignment | null,
): ReadonlyMap<string, number> | null {
  if (!distances) return null;
  const bubbles = bubbleMembers(model, assignment);
  if (bubbles.size === 0) return distances;
  const next = new Map(distances);
  for (const [bubbleId, members] of bubbles) {
    let best = Infinity;
    for (const id of members)
      best = Math.min(best, distances.get(id) ?? Infinity);
    if (best !== Infinity) next.set(bubbleId, best);
  }
  return next;
}
