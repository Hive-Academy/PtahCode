/**
 * `refreshBuildPathSuggestion` with the needs of the state's own blueprint:
 * the one call the host makes for every project. A state with no blueprint, or
 * with a blueprint id this build does not know, refreshes with no needs.
 * Exported through `@ptah-extension/shared/schemas` only, because it reads the
 * blueprint registry.
 */

import type { ProjectState } from '../types/project-state.types';
import { getBlueprint } from './blueprint.registry';
import { refreshBuildPathSuggestion } from './build-path.refresh';

export function refreshBuildPathSuggestionForState(
  state: ProjectState,
  optionsChanged = false,
): ProjectState {
  const needs =
    state.blueprint === undefined
      ? undefined
      : getBlueprint(state.blueprint.id)?.needs;
  return refreshBuildPathSuggestion(state, needs, optionsChanged);
}
