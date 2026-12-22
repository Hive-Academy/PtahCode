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
import type { BuildPathNeeds } from './blueprint.types';
import {
  describeBuildPathSuggestion,
  markSuggestedOption,
  suggestBuildPath,
} from './build-path.suggestion';

/** The decision this module may touch. */
const BUILD_PATH_DECISION_ID = 'build-path';
/**
 * A question with this id that the user answered counts as a fact when the
 * facts hold none. The blueprint seed does the same with its scale gap.
 */
const SCALE_QUESTION_ID = 'scale';

/** A platform that the user named in their own words. The agent follows that, and so does the page. */
const NAMED_PLATFORM = /\b(supabase|convex)\b/i;

function userNamedAPlatform(facts: readonly ProjectFact[]): boolean {
  return facts.some(
    (fact) =>
      (fact.source === 'text' || fact.source === 'user') &&
      NAMED_PLATFORM.test(`${fact.value ?? ''} ${fact.quote ?? ''}`),
  );
}

function isRefreshable(decision: ProjectDecision): boolean {
  return (
    decision.id === BUILD_PATH_DECISION_ID &&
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

/**
 * The state with the build-path suggestion computed from its facts, or the
 * same object when there is nothing to change. `needs` are the blueprint's
 * product-kind needs; an own-text project passes none.
 *
 * Sets `recommended` on exactly one option and writes the reasons into the
 * decision's Simple text, or marks no option and writes the "Not enough facts
 * yet" note. Repeating the call gives the same result.
 */
export function refreshBuildPathSuggestion(
  state: ProjectState,
  needs: Partial<BuildPathNeeds> = {},
): ProjectState {
  const index = state.decisions.findIndex(isRefreshable);
  if (index < 0) return state;
  // A named platform is the user's choice to suggest, not a score: the agent
  // recommends it and says that the user named it. The rule leaves that alone.
  if (userNamedAPlatform(state.facts)) return state;
  const decision = state.decisions[index];
  const suggestion = suggestBuildPath({
    facts: factsOf(state),
    needs,
  });
  const why = describeBuildPathSuggestion(suggestion);
  const options = markSuggestedOption(decision.options, suggestion);
  const simple = {
    what: decision.title,
    meaning: decision.explain,
    ...decision.simple,
    why,
  };
  const next: ProjectDecision = { ...decision, options, simple };
  if (JSON.stringify(next) === JSON.stringify(decision)) return state;
  const decisions = [...state.decisions];
  decisions[index] = next;
  return { ...state, decisions };
}
