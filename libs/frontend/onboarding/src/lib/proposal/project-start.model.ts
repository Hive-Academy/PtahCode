import type {
  NewProjectIntake,
  NewProjectUnknownFact,
  ProjectFact,
  ProjectGroup,
} from '@ptah-extension/shared';

/** Longest description the host reads (`harness:extract-facts` refuses more). */
export const START_TEXT_MAX_CHARS = 4_000;
/** Longest fact value or label the project state accepts. */
export const FACT_TEXT_MAX_CHARS = 1_500;
/** Longest id the project state accepts. */
const FACT_ID_MAX_CHARS = 48;
const FACT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
/** The fact that always carries the user's own description. */
export const WHAT_FACT_ID = 'what';
export const WHAT_FACT_LABEL = 'What you are building';

export interface StartExample {
  readonly id: string;
  readonly label: string;
  readonly text: string;
}

/** Sample descriptions the user can load into an empty box. They are examples, not defaults. */
export const START_EXAMPLES: readonly StartExample[] = [
  {
    id: 'community',
    label: 'Paid community',
    text: 'A paid community where creators run their own spaces and members subscribe. We want to launch in three months.',
  },
  {
    id: 'logistics',
    label: 'Internal logistics tool',
    text: 'An internal tool for our warehouse team to track parcels, plan routes and see late deliveries.',
  },
  {
    id: 'clinic',
    label: 'Clinic booking site',
    text: 'A booking site for a small clinic where patients choose a doctor and a time, and staff manage the calendar.',
  },
];

/** True when the box is empty or still holds one of the sample texts. */
export function isSampleOrEmpty(text: string): boolean {
  const trimmed = text.trim();
  return !trimmed || START_EXAMPLES.some((example) => example.text === trimmed);
}

export type FactBadgeTone = 'info' | 'accent' | 'warn';

export interface FactBadge {
  readonly label: string;
  readonly tone: FactBadgeTone;
}

/**
 * One editable line on the "understood facts" screen. `extractedValue` is what
 * Ptah read from the text and never changes, so the badge can follow every
 * edit: it is `null` for a fact the text did not state and for a fact the user
 * adds.
 */
export interface FactRow {
  readonly id: string;
  readonly label: string;
  /** The text in the editor. An empty or blank value means the fact is unknown. */
  readonly value: string;
  readonly extractedValue: string | null;
  readonly quote?: string;
  readonly why?: string;
  /** True for a row the user created with "Add a fact". */
  readonly addedByUser: boolean;
}

export type FactRowState = 'text' | 'edited' | 'added' | 'unknown';

/** The state of a row. An empty value is always unknown, whatever its origin. */
export function factRowState(row: FactRow): FactRowState {
  const value = row.value.trim();
  if (!value) return 'unknown';
  if (row.addedByUser || row.extractedValue === null) return 'added';
  return value === row.extractedValue.trim() ? 'text' : 'edited';
}

const BADGES: Readonly<Record<FactRowState, FactBadge>> = {
  text: { label: 'From your text', tone: 'info' },
  edited: { label: 'You edited', tone: 'accent' },
  added: { label: 'You added', tone: 'accent' },
  unknown: { label: 'Unknown', tone: 'warn' },
};

/** The source badge of a row. Its words carry the meaning; the tone only supports them. */
export function factBadge(row: FactRow): FactBadge {
  return BADGES[factRowState(row)];
}

/** A row for each fact the host extracted. A fact without a value starts as unknown. */
export function rowsFromExtraction(facts: readonly ProjectFact[]): FactRow[] {
  const used = new Set<string>();
  return facts.map((fact, index) => {
    const value = fact.value?.trim() ? fact.value : null;
    return {
      id: uniqueId(fact.id, `fact-${index + 1}`, used),
      label: fact.label,
      value: value ?? '',
      extractedValue: value,
      ...(fact.quote ? { quote: fact.quote } : {}),
      ...(fact.why ? { why: fact.why } : {}),
      addedByUser: false,
    };
  });
}

/** The single row the "Continue with my text only" path starts from: the user's own words. */
export function rowsFromText(text: string): FactRow[] {
  const value = clampText(text.trim());
  return [
    {
      id: WHAT_FACT_ID,
      label: WHAT_FACT_LABEL,
      value,
      extractedValue: value,
      addedByUser: false,
    },
  ];
}

export function groupsFromExtraction(
  groups: readonly ProjectGroup[],
): ProjectGroup[] {
  const used = new Set<string>();
  return groups.map((group, index) => ({
    ...group,
    id: uniqueId(group.id, `group-${index + 1}`, used),
  }));
}

/** A row the user adds. The id is chosen so it cannot collide with another row. */
export function newUserRow(
  label: string,
  value: string,
  existingIds: Iterable<string>,
): FactRow {
  const used = new Set(existingIds);
  return {
    id: uniqueId('', 'fact', used, true),
    label: clampText(label.trim()),
    value: clampText(value.trim()),
    extractedValue: null,
    addedByUser: true,
  };
}

export function newUserGroup(
  label: string,
  existingIds: Iterable<string>,
): ProjectGroup {
  const used = new Set(existingIds);
  return {
    id: uniqueId('', 'group', used, true),
    label: clampText(label.trim()),
    source: 'user',
  };
}

export function unknownRowCount(rows: readonly FactRow[]): number {
  return rows.filter((row) => factRowState(row) === 'unknown').length;
}

/**
 * The intake for `harness:start-new-project` from what the user confirmed.
 *
 * Nothing is defaulted. A row with no value goes to `unknown`, not to `facts`.
 * `audience`, `stack` and `platform` are never set here: the start screen does
 * not ask for them, so they stay absent.
 */
export function buildIntakeFromFacts(
  text: string,
  rows: readonly FactRow[],
  groups: readonly ProjectGroup[],
): NewProjectIntake {
  const what = text.trim();
  const facts: ProjectFact[] = [];
  const unknown: NewProjectUnknownFact[] = [];
  for (const row of rows) {
    const state = factRowState(row);
    if (state === 'unknown') {
      unknown.push({
        id: row.id,
        label: row.label,
        ...(row.why ? { why: row.why } : {}),
      });
      continue;
    }
    const value = row.value.trim();
    if (state === 'text') {
      facts.push({
        id: row.id,
        label: row.label,
        value,
        source: 'text',
        ...(row.quote ? { quote: row.quote } : {}),
        ...(row.why ? { why: row.why } : {}),
      });
    } else {
      facts.push({
        id: row.id,
        label: row.label,
        value,
        source: 'user',
        ...(state === 'edited' && row.extractedValue !== null
          ? { editedFrom: row.extractedValue }
          : {}),
        ...(row.why ? { why: row.why } : {}),
      });
    }
  }
  // The description itself is always a fact, so the project keeps the user's words.
  // A `what` row left unknown (no value from the host, or cleared by the user) is
  // replaced by the description, so the stored fact matches what the user wrote.
  if (!facts.some((item) => item.id === WHAT_FACT_ID)) {
    const asUnknown = unknown.findIndex((item) => item.id === WHAT_FACT_ID);
    if (asUnknown >= 0) unknown.splice(asUnknown, 1);
    facts.unshift({
      id: WHAT_FACT_ID,
      label: WHAT_FACT_LABEL,
      value: clampText(what),
      source: 'text',
    });
  }
  return {
    what,
    facts,
    groups: [...groups],
    unknown,
  };
}

function clampText(text: string): string {
  return text.length <= FACT_TEXT_MAX_CHARS
    ? text
    : text.slice(0, FACT_TEXT_MAX_CHARS);
}

/**
 * Keep a valid, unused id. An id the project state would refuse, or one that
 * repeats, is replaced; `generate` forces a fresh id with a counter.
 */
function uniqueId(
  id: string,
  fallback: string,
  used: Set<string>,
  generate = false,
): string {
  if (
    !generate &&
    id.length <= FACT_ID_MAX_CHARS &&
    FACT_ID_PATTERN.test(id) &&
    !used.has(id)
  ) {
    used.add(id);
    return id;
  }
  let counter = generate ? 1 : 2;
  let candidate = generate ? `${fallback}-${counter}` : fallback;
  while (used.has(candidate)) {
    counter += 1;
    candidate = `${fallback}-${counter}`;
  }
  used.add(candidate);
  return candidate;
}
