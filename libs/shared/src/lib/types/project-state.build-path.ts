/**
 * The build path the user chose, and the roadmap filtered by it. Pure and
 * zod-free, so the renderer can import it through the main barrel.
 */

import { PROJECT_BUILD_PATHS } from './project-state.types';
import type {
  ProjectBuildPath,
  ProjectDecision,
  ProjectRoadmapItem,
  ProjectState,
} from './project-state.types';

function isBuildPath(value: string | undefined): value is ProjectBuildPath {
  return (
    value !== undefined &&
    (PROJECT_BUILD_PATHS as readonly string[]).includes(value)
  );
}

/** The `answer` of the decided `build-path` decision; `null` while it is open or absent. */
export function selectBuildPath(
  state: Pick<ProjectState, 'decisions'>,
): ProjectBuildPath | null {
  const decision = state.decisions.find((item) => item.kind === 'build-path');
  if (decision?.status !== 'decided') return null;
  return isBuildPath(decision.answer) ? decision.answer : null;
}

/**
 * Roadmap items for the chosen path. An item without `paths` fits every path;
 * with no answer yet every item is returned.
 */
export function filterRoadmapByPath(
  state: Pick<ProjectState, 'decisions' | 'roadmap'>,
): ProjectRoadmapItem[] {
  const path = selectBuildPath(state);
  if (path === null) return state.roadmap;
  return state.roadmap.filter(
    (item) => item.paths === undefined || item.paths.includes(path),
  );
}

/** A decision that costs a lot to change later, so the page asks twice before it is made. */
export function isCostlyDecision(
  decision: Pick<ProjectDecision, 'expensive' | 'expensiveAfter'>,
): boolean {
  return decision.expensive === true || decision.expensiveAfter !== undefined;
}
