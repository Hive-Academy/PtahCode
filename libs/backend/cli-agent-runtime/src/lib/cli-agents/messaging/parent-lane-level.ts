import type { LanePermissionMode } from '@ptah-extension/shared';

/**
 * The rule behind {@link LimitedParent}. A parent that is no child session
 * never limits. A known level decides. An unknown level (app restart) limits
 * unless the lane record stores the unrestricted mark. A missing or unreadable
 * record has no mark, so it stays limited.
 */
export function isLimitedParent(
  parentIsChild: boolean,
  level: LanePermissionMode | undefined,
  unrestrictedStored: boolean | undefined,
): boolean {
  if (!parentIsChild) return false;
  return level === undefined ? unrestrictedStored !== true : level !== 'yolo';
}

/** Reads the current host session state, never a lane's stored policy. */
/**
 * True when the parent is a child session below yolo. A level that is not
 * known counts as limited, unless the lane record stored that the child ran at
 * yolo when it started the lane. A lane then never resumes with more rights.
 */
export type LimitedParent = (
  parentSessionId: string | undefined,
  unrestrictedStored?: boolean,
) => boolean;

export type ParentLaneLevel = (parentSessionId: string | undefined) => LanePermissionMode | undefined;
