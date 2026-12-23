import {
  isCostlyDecision,
  type ProjectDecision,
  type ProjectDecisionOption,
  type ProjectPart,
  type ProjectQuestion,
  type ProjectState,
} from '@ptah-extension/shared';

/**
 * Pure outbox logic: the local record of answers the user has put on the
 * page, how it is cleaned against the file, and the view the page renders
 * (file plus local overlay). No Angular, no storage, no clock.
 *
 * The page never speaks as the user: an entry is only text that goes to the
 * chat box, and the file records a decision only after the agent has written
 * it (decision D18 of the plan).
 */

export type OutboxEntryKind = 'decision' | 'question' | 'part-removal';

/**
 * `drafted`: on the page only. `in-composer`: put in the chat box, not yet
 * sent. `sent-seen`: the renderer saw a user message with the text.
 */
export type OutboxPhase = 'drafted' | 'in-composer' | 'sent-seen';

export interface OutboxEntry {
  id: string;
  kind: OutboxEntryKind;
  /** Decision, question or part id. */
  targetId: string;
  /** Option id (decision), answer text (question) or `remove` (part). */
  value: string;
  /** Decision and option wording at selection. Absent on older entries. */
  fingerprint?: string;
  /** The sentence the user sends. Plain text. */
  text: string;
  phase: OutboxPhase;
  createdAt: number;
  /** Epoch ms the text was put in the chat box. Earlier user messages never count as sent. */
  composedAt?: number;
  /** Tab whose composer received the text. Absent from older records. */
  tabId?: string;
}

/** What `localStorage` holds for one workspace. Includes the wording of choices the user confirmed. */
export interface OutboxRecord {
  /** The `stateId` of the file these answers belong to; `''` before any file was seen. */
  stateId: string;
  entries: OutboxEntry[];
  /** Decision id to the option id the user said in chat. */
  confirmations: Record<string, string>;
  confirmationFingerprints?: Record<string, string>;
  /** Decision ids the user chose to decide later. */
  deferred: string[];
}

export function emptyOutboxRecord(stateId = ''): OutboxRecord {
  return { stateId, entries: [], confirmations: {}, deferred: [] };
}

/** Up to 120 decisions, 120 questions and 120 parts, one entry each. */
const MAX_ENTRIES = 400;
const MAX_TEXT = 1_500;

/**
 * The one bound for an entry's `text` and `value`. The writer clamps with it
 * and the reader rejects what is longer, so an entry the page wrote is always
 * read back.
 */
export function clampEntryText(text: string): string {
  return text.slice(0, MAX_TEXT);
}
const PHASES: readonly OutboxPhase[] = ['drafted', 'in-composer', 'sent-seen'];
const KINDS: readonly OutboxEntryKind[] = [
  'decision',
  'question',
  'part-removal',
];

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEntry(value: unknown): OutboxEntry | null {
  if (!isRecordObject(value)) return null;
  const { id, kind, targetId, value: entryValue, text, phase } = value;
  const { createdAt, composedAt, tabId, fingerprint } = value;
  if (
    typeof id !== 'string' ||
    typeof targetId !== 'string' ||
    typeof entryValue !== 'string' ||
    typeof text !== 'string' ||
    text.length > MAX_TEXT ||
    entryValue.length > MAX_TEXT ||
    (fingerprint !== undefined && typeof fingerprint !== 'string') ||
    typeof createdAt !== 'number' ||
    !KINDS.includes(kind as OutboxEntryKind) ||
    !PHASES.includes(phase as OutboxPhase)
  ) {
    return null;
  }
  const entry: OutboxEntry = {
    id,
    kind: kind as OutboxEntryKind,
    targetId,
    value: entryValue,
    text,
    phase: phase as OutboxPhase,
    createdAt,
  };
  if (typeof fingerprint === 'string') entry.fingerprint = fingerprint;
  if (typeof composedAt === 'number') entry.composedAt = composedAt;
  if (typeof tabId === 'string') entry.tabId = tabId;
  return entry;
}

/** Reads what storage returned. `null` when the text is not a well-formed record. */
export function parseOutboxRecord(raw: string): OutboxRecord | null {
  return parseOutboxRecordCounting(raw)?.record ?? null;
}

/**
 * Like `parseOutboxRecord`, and an entry that cannot be read is left out
 * (and counted in `dropped`) instead of discarding the whole record.
 */
export function parseOutboxRecordCounting(
  raw: string,
): { record: OutboxRecord; dropped: number } | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    // degradation-audit: reported - a corrupt record is discarded by the caller.
    return null;
  }
  if (!isRecordObject(data)) return null;
  const { stateId, entries, confirmations, deferred } = data;
  if (
    typeof stateId !== 'string' ||
    !Array.isArray(entries) ||
    entries.length > MAX_ENTRIES ||
    !isRecordObject(confirmations) ||
    !Array.isArray(deferred) ||
    deferred.length > MAX_ENTRIES
  ) {
    return null;
  }
  const parsedEntries: OutboxEntry[] = [];
  let dropped = 0;
  for (const candidate of entries) {
    const entry = parseEntry(candidate);
    if (entry) parsedEntries.push(entry);
    else dropped += 1;
  }
  const pairs = Object.entries(confirmations);
  if (
    pairs.length > MAX_ENTRIES ||
    pairs.some(([, option]) => typeof option !== 'string')
  ) {
    return null;
  }
  const { confirmationFingerprints: fingerprints } = data;
  if (fingerprints !== undefined && (
    !isRecordObject(fingerprints) ||
    Object.entries(fingerprints).some(([id, value]) =>
      !Object.hasOwn(confirmations, id) || typeof value !== 'string')
  )) return null;
  if (deferred.some((id) => typeof id !== 'string')) return null;
  return {
    record: {
      stateId,
      entries: parsedEntries,
      // `fromEntries` defines own properties, so a `__proto__` key stays data.
      confirmations: Object.fromEntries(pairs) as Record<string, string>,
      ...(fingerprints && { confirmationFingerprints: fingerprints as Record<string, string> }),
      deferred: deferred as string[],
    },
    dropped,
  };
}

/** The option the user confirmed for a decision, or `undefined`. */
export function confirmedOption(
  record: OutboxRecord,
  decisionId: string,
): string | undefined {
  return Object.hasOwn(record.confirmations, decisionId)
    ? record.confirmations[decisionId]
    : undefined;
}

/** Only the chosen option and question wording matter, in either reading depth. */
export function choiceFingerprint(
  decision: Pick<ProjectDecision, 'title' | 'explain' | 'simple'>,
  option: ProjectDecisionOption,
): string {
  return JSON.stringify([
    decision.title,
    decision.explain,
    decision.simple?.what,
    decision.simple?.meaning,
    option.label,
    option.description,
    option.simple?.label,
    option.simple?.meaning,
  ]);
}

function storedFingerprint(record: OutboxRecord, id: string): string | undefined {
  const fingerprints = record.confirmationFingerprints;
  return fingerprints && Object.hasOwn(fingerprints, id) ? fingerprints[id] : undefined;
}

export function matchesChoice(
  decision: ProjectDecision,
  optionId: string,
  fingerprint?: string,
): boolean {
  const option = decision.options.find((item) => item.id === optionId);
  return !!option && (fingerprint === undefined || choiceFingerprint(decision, option) === fingerprint);
}

function stripQuestionMark(label: string): string {
  return label.trim().replace(/\?+$/, '');
}

/** "<decision title>: <option label>." */
export function decisionAnswerText(
  decision: Pick<ProjectDecision, 'title'>,
  optionLabel: string,
): string {
  return clampEntryText(
    `${stripQuestionMark(decision.title)}: ${optionLabel}.`,
  );
}

export function questionAnswerText(
  question: Pick<ProjectQuestion, 'label'>,
  answer: string,
): string {
  const trimmed = clampEntryText(answer.trim());
  return clampEntryText(
    `${stripQuestionMark(question.label)}: ${trimmed}${/[.!?]$/.test(trimmed) ? '' : '.'}`,
  );
}

export function partRemovalText(part: Pick<ProjectPart, 'name'>): string {
  return clampEntryText(`Remove the part "${part.name}" from the project.`);
}

/**
 * Cleans a record against the file. A new `stateId` empties it. An entry
 * goes once the file shows it recorded; a different answer in the file
 * drops the entry, because the file wins. A confirmation is kept only while
 * its decision and option exist and the file does not hold another answer.
 */
export function reconcileOutbox(
  record: OutboxRecord,
  state: ProjectState,
): OutboxRecord {
  return reconcileOutboxResult(record, state).record;
}

export function reconcileOutboxResult(
  record: OutboxRecord,
  state: ProjectState,
): { record: OutboxRecord; choiceChanged: boolean } {
  let choiceChanged = false;
  if (record.stateId !== '' && record.stateId !== state.stateId) {
    return { record: emptyOutboxRecord(state.stateId), choiceChanged };
  }
  const decisions = new Map(state.decisions.map((d) => [d.id, d]));
  const questions = new Map(state.questions.map((q) => [q.id, q]));
  const parts = new Map(state.parts.map((p) => [p.id, p]));

  const entries = record.entries.filter((entry) => {
    if (entry.kind === 'decision') {
      const decision = decisions.get(entry.targetId);
      if (
        decision && entry.fingerprint !== undefined &&
        !matchesChoice(decision, entry.value, entry.fingerprint)
      ) {
        choiceChanged = true;
        return false;
      }
      return !!decision && decision.status !== 'decided';
    }
    if (entry.kind === 'question') {
      const question = questions.get(entry.targetId);
      return !!question && question.answer === null;
    }
    const part = parts.get(entry.targetId);
    return !!part && part.included;
  });

  const kept: [string, string][] = [];
  const fingerprints: [string, string][] = [];
  for (const [decisionId, optionId] of Object.entries(record.confirmations)) {
    const decision = decisions.get(decisionId);
    if (!decision) continue;
    const fingerprint = storedFingerprint(record, decisionId);
    if (!matchesChoice(decision, optionId, fingerprint)) {
      if (fingerprint !== undefined) choiceChanged = true;
      continue;
    }
    if (decision.status === 'decided' && decision.answer !== optionId) continue;
    kept.push([decisionId, optionId]);
    if (fingerprint !== undefined) fingerprints.push([decisionId, fingerprint]);
  }

  const deferred = record.deferred.filter((id) => {
    const decision = decisions.get(id);
    return !!decision && decision.status !== 'decided';
  });

  const unchanged =
    record.stateId === state.stateId &&
    entries.length === record.entries.length &&
    deferred.length === record.deferred.length &&
    kept.length === Object.keys(record.confirmations).length;
  return {
    record: unchanged ? record : {
      stateId: state.stateId, entries, deferred,
      confirmations: Object.fromEntries(kept),
      ...(fingerprints.length > 0 && { confirmationFingerprints: Object.fromEntries(fingerprints) }),
    },
    choiceChanged,
  };
}

/**
 * Where a decision stands on the page. `decided` is the file's word;
 * `drafted`, `in-composer` and `sent-seen` are the user's local answer on
 * the way to the agent.
 */
export type DecisionStanding =
  'open' | 'deferred' | 'drafted' | 'in-composer' | 'sent-seen' | 'decided';

export interface DecisionView {
  decision: ProjectDecision;
  standing: DecisionStanding;
  /** The local entry for this decision, while there is one. */
  entry: OutboxEntry | null;
  /** The option the user picked on the page and has not seen recorded. */
  pendingOptionId: string | null;
  /** The user said this option in chat, or pressed "Yes, this is my choice". */
  confirmedOptionId: string | null;
  /** True when the file holds `decided` and the user confirmed the same option. */
  confirmed: boolean;
  /** The file says `decided` on a costly decision the user has not confirmed. */
  needsConfirmation: boolean;
  /** Shown in "Waiting for you": not decided, or decided without the user's word. */
  waiting: boolean;
  /** Costly and not yet decided and confirmed. */
  blocksCreate: boolean;
}

export interface QuestionView {
  question: ProjectQuestion;
  entry: OutboxEntry | null;
  /** The answer the user typed and has not seen recorded. */
  pendingAnswer: string | null;
}

export interface PartView {
  part: ProjectPart;
  /** Set while "Remove part" waits to reach the agent. */
  removalEntry: OutboxEntry | null;
}

export interface ProjectView {
  state: ProjectState;
  /** Costly decisions first; the order of the file inside each group. */
  decisions: DecisionView[];
  questions: QuestionView[];
  parts: PartView[];
  /** Ids of costly decisions that block Create. */
  createBlockers: string[];
  /**
   * A blueprint project without its `build-path` decision. The file is
   * untrusted: with no such decision no costly step would be asked, so Create
   * stays blocked until the agent records it.
   */
  buildPathMissing: boolean;
  /** Entries on the page the agent has not recorded yet. */
  unsentCount: number;
  canCreate: boolean;
}

function standingOf(
  decision: ProjectDecision,
  entry: OutboxEntry | null,
  deferredLocally: boolean,
): DecisionStanding {
  if (decision.status === 'decided') return 'decided';
  if (entry) return entry.phase;
  return deferredLocally || decision.status === 'deferred'
    ? 'deferred'
    : 'open';
}

function entryFor(
  record: OutboxRecord,
  kind: OutboxEntryKind,
  targetId: string,
): OutboxEntry | null {
  return (
    record.entries.find((e) => e.kind === kind && e.targetId === targetId) ??
    null
  );
}

/**
 * The page's view: the file plus the local overlay. A costly decision the
 * file holds as `decided` is not confirmed until the user said the same
 * option; a changed answer in the file drops the match. Pure.
 */
export function applyOutbox(
  state: ProjectState,
  record: OutboxRecord,
): ProjectView {
  const scoped =
    record.stateId === '' || record.stateId === state.stateId
      ? record
      : emptyOutboxRecord(state.stateId);

  const decisionViews = state.decisions.map((decision): DecisionView => {
    const entry = entryFor(scoped, 'decision', decision.id);
    const deferredLocally = scoped.deferred.includes(decision.id);
    const standing = standingOf(decision, entry, deferredLocally);
    const said = confirmedOption(scoped, decision.id);
    const decided = decision.status === 'decided';
    const confirmedOptionId =
      said !== undefined && matchesChoice(decision, said, storedFingerprint(scoped, decision.id))
        ? said
        : null;
    const costly = isCostlyDecision(decision);
    const confirmed =
      decided &&
      (!costly ||
        (confirmedOptionId !== null && confirmedOptionId === decision.answer));
    const needsConfirmation = decided && costly && !confirmed;
    return {
      decision,
      standing,
      entry,
      pendingOptionId: !decided && entry ? entry.value : null,
      confirmedOptionId,
      confirmed,
      needsConfirmation,
      waiting: !decided || needsConfirmation,
      blocksCreate: costly && !confirmed,
    };
  });
  const costlyFirst = [
    ...decisionViews.filter((v) => isCostlyDecision(v.decision)),
    ...decisionViews.filter((v) => !isCostlyDecision(v.decision)),
  ];

  const questions = state.questions.map((question): QuestionView => {
    const entry = entryFor(scoped, 'question', question.id);
    return {
      question,
      entry,
      pendingAnswer: question.answer === null && entry ? entry.value : null,
    };
  });
  const parts = state.parts.map((part): PartView => ({
    part,
    removalEntry: part.included
      ? entryFor(scoped, 'part-removal', part.id)
      : null,
  }));

  const createBlockers = costlyFirst
    .filter((v) => v.blocksCreate)
    .map((v) => v.decision.id);
  const buildPathMissing =
    state.blueprint !== undefined &&
    !state.decisions.some((decision) => decision.kind === 'build-path');
  return {
    state,
    decisions: costlyFirst,
    questions,
    parts,
    createBlockers,
    buildPathMissing,
    unsentCount: scoped.entries.length,
    canCreate:
      state.gate.briefConfirmed &&
      !state.gate.created &&
      createBlockers.length === 0 &&
      !buildPathMissing,
  };
}
