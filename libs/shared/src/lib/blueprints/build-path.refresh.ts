/**
 * Keeps the build-path suggestion of a project state in line with its facts.
 * Pure and zod-free, so the renderer and the host may both use it. The same
 * rule (`suggestBuildPath`) serves a project that started from the user's own
 * text and one that started from a blueprint: only the needs differ.
 *
 * It never answers the decision and never changes a fact. It acts only on an
 * open `build-path` decision that the user has not touched, and it creates
 * nothing: no decision, no suggestion.
 */

import type {
  ProjectDecision,
  ProjectFact,
  ProjectState,
} from '../types/project-state.types';
import { PROJECT_BUILD_PATHS } from '../types/project-state.types';
import type { BuildPathNeeds } from './blueprint.types';
import {
  applyNamedPlatform,
  buildPlatformPreferences,
} from './build-path.named';
import {
  describeBuildPathSuggestion,
  markSuggestedOption,
  suggestBuildPath,
} from './build-path.suggestion';

/**
 * A question with this id that the user answered counts as a fact when the
 * facts hold none. The blueprint seed does the same with its scale gap.
 */
const SCALE_QUESTION_ID = 'scale';

export function isRefreshableBuildPath(decision: ProjectDecision): boolean {
  return (
    decision.kind === 'build-path' &&
    decision.status === 'open' &&
    decision.answer === undefined &&
    decision.source !== 'user'
  );
}

/** The facts the rule reads: the state's facts plus an answered scale question. */
function factsOf(state: ProjectState): ProjectFact[] {
  const scaleKnown = state.facts.some(
    (fact) =>
      fact.id === SCALE_QUESTION_ID &&
      fact.source !== 'unknown' &&
      (fact.value ?? '').trim() !== '',
  );
  const question = state.questions.find(
    (item) => item.id === SCALE_QUESTION_ID,
  );
  if (
    scaleKnown ||
    question === undefined ||
    question.answer === null ||
    question.answer.trim() === '' ||
    question.source === 'blueprint' ||
    question.source === 'unknown'
  ) {
    return state.facts;
  }
  return [
    ...state.facts,
    {
      id: SCALE_QUESTION_ID,
      label: question.label,
      value: question.answer,
      source: question.source,
    },
  ];
}

/** The options and Simple text from the rule: one option marked, or none. */
function suggestedOptions(
  decision: ProjectDecision,
  facts: ProjectFact[],
  needs: Partial<BuildPathNeeds>,
  preferences: ReturnType<typeof buildPlatformPreferences>,
): { options: ProjectDecision['options']; why: string } {
  const suggestion = suggestBuildPath(
    {
      facts,
      needs,
      excludedPaths: PROJECT_BUILD_PATHS.filter(
        (path) => !decision.options.some((option) => option.id === path),
      ),
    },
    preferences,
  );
  return {
    options: markSuggestedOption(decision.options, suggestion),
    why: describeBuildPathSuggestion(suggestion),
  };
}

/**
 * The state with the build-path suggestion computed from its facts, or the
 * same object when there is nothing to change. `needs` are the blueprint's
 * product-kind needs; an own-text project passes none.
 *
 * Sets `recommended` on exactly one option and writes the reasons into the
 * decision's Simple text, or marks no option and writes the "Not enough facts
 * yet" note. Repeating the call gives the same result. A platform the user
 * named is not scored: no other option stays recommended.
 */
export function refreshBuildPathSuggestion(
  state: ProjectState,
  needs: Partial<BuildPathNeeds> = {},
  optionsChanged = false,
): ProjectState {
  const index = state.decisions.findIndex(isRefreshableBuildPath);
  if (index < 0) return state;
  const decision = state.decisions[index];
  // A named platform is the user's choice, not a score. Nothing else stays
  // recommended next to it, and an earlier suggestion for another path goes.
  const preferences = buildPlatformPreferences(state.facts);
  const { options, why } =
    preferences.named.length > 0
      ? applyNamedPlatform(
          decision.options,
          optionsChanged ? undefined : decision.simple?.why,
          preferences.named,
        )
      : suggestedOptions(decision, factsOf(state), needs, preferences);
  const explain = optionsChanged ? why : decision.explain;
  const simple = {
    what: decision.title,
    meaning: explain,
    ...decision.simple,
    ...(optionsChanged && decision.simple?.meaning === decision.explain
      ? { meaning: explain }
      : {}),
    why,
  };
  const next: ProjectDecision = { ...decision, explain, options, simple };
  if (JSON.stringify(next) === JSON.stringify(decision)) return state;
  const decisions = [...state.decisions];
  decisions[index] = next;
  return { ...state, decisions };
}
