import { hashId } from './group-color';
import type { GroupAssignment } from './group.types';

export interface SeedPoint {
  readonly x: number;
  readonly y: number;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** Distance between two nodes of one group, in layout units (the layout rescales). */
const NODE_SPACING = 1;
/** Empty space between two groups, as a share of the largest group radius. */
const GROUP_GAP = 1.4;

function unit(id: string, salt: number): number {
  return (hashId(`${salt}:${id}`) % 10007) / 10007;
}

/**
 * Start positions that separate the groups before the force layout runs.
 *
 * Group centres lie on a sunflower spiral, far enough apart that the discs of the groups do not
 * overlap; the members of one group lie on a small sunflower around their centre, with a jitter
 * that comes from the id. The result depends only on the assignment, never on random state.
 */
export function groupSeedPositions(
  assignment: GroupAssignment,
): Map<string, SeedPoint> {
  const seeds = new Map<string, SeedPoint>();
  const groups = assignment.groups;
  if (groups.length === 0) return seeds;
  const radiusOf = (count: number): number =>
    NODE_SPACING * Math.sqrt(Math.max(count, 1));
  const largest = Math.max(...groups.map((group) => radiusOf(group.count)));
  const spacing = largest * (2 + GROUP_GAP);

  groups.forEach((group, index) => {
    const centreRadius =
      groups.length === 1 ? 0 : spacing * Math.sqrt(index + 0.5);
    const centreAngle = index * GOLDEN_ANGLE;
    const cx = centreRadius * Math.cos(centreAngle);
    const cy = centreRadius * Math.sin(centreAngle);
    const radius = radiusOf(group.count);
    group.nodeIds.forEach((id, member) => {
      const r = radius * Math.sqrt((member + 0.5) / group.count);
      const angle = member * GOLDEN_ANGLE;
      const jitter = NODE_SPACING * 0.25;
      seeds.set(id, {
        x: cx + r * Math.cos(angle) + (unit(id, 1) - 0.5) * jitter,
        y: cy + r * Math.sin(angle) + (unit(id, 2) - 0.5) * jitter,
      });
    });
  });
  return seeds;
}
