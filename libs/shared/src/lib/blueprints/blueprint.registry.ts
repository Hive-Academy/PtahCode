/**
 * The blueprints the app ships, and how to find one. The registry only
 * offers: `matchBlueprints` never selects a blueprint for the user. Exported
 * through `@ptah-extension/shared/schemas` only, because it holds the data.
 */

import { B2B_SAAS_WORKSPACE_BLUEPRINT } from './data/b2b-saas-workspace.blueprint';
import { ONLINE_STORE_BLUEPRINT } from './data/online-store.blueprint';
import { PAID_COMMUNITY_BLUEPRINT } from './data/paid-community.blueprint';
import type { Blueprint, BlueprintSummary } from './blueprint.types';

const BLUEPRINTS: readonly Blueprint[] = [
  PAID_COMMUNITY_BLUEPRINT,
  B2B_SAAS_WORKSPACE_BLUEPRINT,
  ONLINE_STORE_BLUEPRINT,
];

/** A blueprint the page may offer for a text, with the words that matched. */
export interface BlueprintMatch {
  id: string;
  /** The `matchHints` found in the text, in blueprint order. */
  hints: string[];
}

/** Summary rows for the registry screen; no blueprint content. */
export function listBlueprints(): BlueprintSummary[] {
  return BLUEPRINTS.map((blueprint) => ({
    id: blueprint.id,
    version: blueprint.version,
    title: blueprint.title,
    shortName: blueprint.shortName,
    summary: blueprint.summary,
    forWhom: [...blueprint.forWhom],
    notFor: blueprint.notFor.map((item) => ({ ...item })),
    status: blueprint.provenance.status,
  }));
}

/** The full blueprint, or `undefined` for an unknown id. */
export function getBlueprint(id: string): Blueprint | undefined {
  return BLUEPRINTS.find((blueprint) => blueprint.id === id);
}

/** Whole word or phrase, any case. */
function hintPattern(hint: string): RegExp {
  const body = hint
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'iu');
}

/**
 * Blueprints whose `matchHints` appear in `text`, most hints first. This is an
 * offer only: the caller shows it and the user picks. No hint, no match.
 */
export function matchBlueprints(text: string): BlueprintMatch[] {
  const matches: BlueprintMatch[] = [];
  for (const blueprint of BLUEPRINTS) {
    const hints = blueprint.matchHints.filter((hint) =>
      hintPattern(hint).test(text),
    );
    if (hints.length > 0) matches.push({ id: blueprint.id, hints });
  }
  return matches.sort((a, b) => b.hints.length - a.hints.length);
}
