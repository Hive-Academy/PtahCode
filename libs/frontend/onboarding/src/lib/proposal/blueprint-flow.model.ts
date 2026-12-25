import {
  isCostlyDecision,
  type Blueprint,
  type BlueprintDecision,
  type BlueprintFeature,
  type BlueprintGap,
  type NewProjectBlueprintInput,
  type NewProjectIntake,
  type ProjectPartClass,
} from '@ptah-extension/shared';

/** Gap ids the fill-in step treats in a fixed way. Other gaps follow their `kind`. */
export const NAME_GAP_ID = 'name';
export const DEADLINE_GAP_ID = 'deadline';

export const NAME_MAX_CHARS = 120;
export const ITEM_MAX_CHARS = 120;
export const ANSWER_MAX_CHARS = 600;
export const DEADLINE_MAX_WEEKS = 520;
export const LIST_MAX_ITEMS = 30;

/** One entry of a list gap. `origin` is the blueprint's own text, or null for an entry the user added. */
export interface ListItem {
  id: string;
  text: string;
  origin: string | null;
}

/** Everything the user typed or toggled on the preview and gaps screens. */
export interface BlueprintDraft {
  name: string;
  /** List gap id to its entries. */
  lists: Record<string, ListItem[]>;
  /** Text gap id to the answer. A blank answer is unknown. */
  texts: Record<string, string>;
  /** Optional feature id to on or off. Every optional feature starts off. */
  features: Record<string, boolean>;
  /** Weeks as typed. Read only while `deadlineUnknown` is false. */
  deadlineWeeks: string;
  /** True until the user gives a number: the deadline is not defaulted. */
  deadlineUnknown: boolean;
}

export type ListItemSource = 'blueprint' | 'edited' | 'added';

export interface BlueprintDraftErrors {
  name: string | null;
  deadline: string | null;
}

/** Optional features first, in blueprint order. Core features are always on. */
export function optionalFeatures(blueprint: Blueprint): BlueprintFeature[] {
  return blueprint.features.filter((feature) => feature.kind === 'optional');
}

/** The user's costly decisions, in blueprint order. */
export function costlyDecisions(blueprint: Blueprint): BlueprintDecision[] {
  return blueprint.decisions.filter(isCostlyDecision);
}

/** The gaps the generic loop renders: the fixed ones have their own field. */
export function genericGaps(blueprint: Blueprint): BlueprintGap[] {
  return blueprint.gaps.filter(
    (gap) =>
      gap.id !== NAME_GAP_ID &&
      gap.id !== DEADLINE_GAP_ID &&
      gap.kind !== 'features',
  );
}

function listItems(gapId: string, prefill: readonly string[]): ListItem[] {
  return prefill.map((text, index) => ({
    id: `${gapId}-${index + 1}`,
    text,
    origin: text,
  }));
}

/** A fresh draft: prefilled lists, every optional feature off, everything else unknown. */
export function emptyDraft(blueprint: Blueprint): BlueprintDraft {
  const lists: Record<string, ListItem[]> = {};
  const texts: Record<string, string> = {};
  for (const gap of genericGaps(blueprint)) {
    if (gap.kind === 'list') {
      lists[gap.id] = listItems(gap.id, gap.prefill ?? []);
    } else {
      texts[gap.id] = '';
    }
  }
  const features: Record<string, boolean> = {};
  for (const feature of optionalFeatures(blueprint)) {
    features[feature.id] = false;
  }
  return {
    name: '',
    lists,
    texts,
    features,
    deadlineWeeks: '',
    deadlineUnknown: true,
  };
}

export function listItemSource(item: ListItem): ListItemSource {
  if (item.origin === null) return 'added';
  return item.text.trim() === item.origin.trim() ? 'blueprint' : 'edited';
}

/** The weeks as a whole number, or null when the text is not one. */
export function parseWeeks(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const weeks = Number(trimmed);
  return weeks >= 1 && weeks <= DEADLINE_MAX_WEEKS ? weeks : null;
}

/** Name is required. A deadline is optional but, once entered, must be a number of weeks. */
export function validateDraft(draft: BlueprintDraft): BlueprintDraftErrors {
  return {
    name: draft.name.trim() ? null : 'Enter a project name to continue.',
    deadline:
      draft.deadlineUnknown || parseWeeks(draft.deadlineWeeks) !== null
        ? null
        : `Enter a whole number of weeks from 1 to ${DEADLINE_MAX_WEEKS}, or tick "I don't know yet".`,
  };
}

export function isDraftValid(draft: BlueprintDraft): boolean {
  const errors = validateDraft(draft);
  return errors.name === null && errors.deadline === null;
}

/** Entries the user left blank are dropped; the rest are trimmed. */
function cleanList(items: readonly ListItem[]): string[] {
  return items.map((item) => item.text.trim()).filter((text) => text !== '');
}

/** The part ids of every optional feature, to mark a part "Optional". */
export function optionalPartIds(blueprint: Blueprint): Set<string> {
  return new Set(
    optionalFeatures(blueprint).flatMap((feature) => feature.partIds),
  );
}

export interface PartCounts {
  build: number;
  adopt: number;
  outside: number;
  total: number;
}

/** Parts in the first version by class. An optional part counts only while its feature is on. */
export function countParts(
  blueprint: Blueprint,
  features: Readonly<Record<string, boolean>>,
): PartCounts {
  const optional = new Set<string>();
  const on = new Set<string>();
  for (const feature of optionalFeatures(blueprint)) {
    for (const id of feature.partIds) {
      optional.add(id);
      if (features[feature.id] === true) on.add(id);
    }
  }
  const counts: PartCounts = { build: 0, adopt: 0, outside: 0, total: 0 };
  for (const part of blueprint.parts) {
    if (optional.has(part.id) && !on.has(part.id)) continue;
    counts[part.class] += 1;
    counts.total += 1;
  }
  return counts;
}

export const PART_CLASS_LABELS: Readonly<Record<ProjectPartClass, string>> = {
  build: 'Built for you',
  adopt: 'Ready-made',
  outside: 'Outside',
};

export const PART_CLASS_MEANINGS: Readonly<Record<ProjectPartClass, string>> = {
  build: 'Ptah and your team write it. This is your own product.',
  adopt: 'A ready-made service you plug in instead of writing it.',
  outside: 'Run by another company. You connect to it.',
};

/** Weeks the chosen optional features add; features without an estimate add nothing to the sum. */
export function addedWeeks(
  blueprint: Blueprint,
  features: Readonly<Record<string, boolean>>,
): number {
  return optionalFeatures(blueprint)
    .filter((feature) => features[feature.id] === true)
    .reduce((sum, feature) => sum + (feature.weeksAdded ?? 0), 0);
}

/** "Costly" words for a decision: the plain reason it needs care. */
export function costlyReason(decision: BlueprintDecision): string {
  if (decision.expensive) return 'Costly to change once you start building';
  if (decision.expensiveAfter !== undefined) {
    return `Costly to change after ${decision.expensiveAfter.replace(/-/g, ' ')}`;
  }
  return '';
}

/** Blueprint input for the host. Unknown stays unknown: blank answers are left out. */
export function buildBlueprintInput(
  blueprint: Blueprint,
  draft: BlueprintDraft,
): NewProjectBlueprintInput {
  const gapAnswers: Record<string, string | string[]> = {};
  let groups: string[] | undefined;
  for (const gap of genericGaps(blueprint)) {
    if (gap.kind === 'list') {
      const entries = cleanList(draft.lists[gap.id] ?? []);
      if (gap.id === 'groups') groups = entries;
      else if (entries.length > 0) gapAnswers[gap.id] = entries;
    } else {
      const answer = (draft.texts[gap.id] ?? '').trim();
      if (answer) gapAnswers[gap.id] = answer;
    }
  }
  // The `groups` list is its own field. A blueprint without that gap keeps its own groups.
  const featureChoices: Record<string, boolean> = {};
  for (const feature of optionalFeatures(blueprint)) {
    featureChoices[feature.id] = draft.features[feature.id] === true;
  }
  const weeks = draft.deadlineUnknown ? null : parseWeeks(draft.deadlineWeeks);
  return {
    name: draft.name.trim(),
    ...(groups !== undefined ? { groups } : {}),
    featureChoices,
    ...(Object.keys(gapAnswers).length > 0 ? { gapAnswers } : {}),
    ...(weeks !== null ? { deadlineWeeks: weeks } : {}),
  };
}

/** The intake a blueprint start sends: the blueprint reference and the user's inputs. */
export function buildBlueprintIntake(
  blueprint: Blueprint,
  draft: BlueprintDraft,
): NewProjectIntake {
  const name = draft.name.trim();
  return {
    what: `${name}: ${blueprint.title}`,
    blueprint: {
      id: blueprint.id,
      version: blueprint.version,
      status: blueprint.provenance.status,
      estimateNote: blueprint.provenance.estimateNote,
    },
    blueprintInput: buildBlueprintInput(blueprint, draft),
  };
}
