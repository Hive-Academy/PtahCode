export const QUIET_AFTER_REPORT_MAX_MS = 600_000;

export interface ChildNoticeFacts {
  readonly status: string;
  readonly verdict: string;
  readonly deliverableSignature: string;
}

export interface ChildReportRecord {
  readonly text: string;
  readonly atMs: number;
  /** The child turn the report was written in. */
  readonly turn: number;
}

export interface ChildNoticeSnapshot {
  readonly lastToldText?: string;
  readonly lastToldAtMs?: number;
  readonly lastSeenFacts?: ChildNoticeFacts;
  /** The latest report of each turn whose completion is not recorded yet. */
  readonly openReports?: readonly ChildReportRecord[];
  readonly lastParentMessageAtMs?: number;
  readonly toldTexts?: readonly string[];
}

export interface CompletionWakeInput {
  /** The settled turn this completion reports. */
  readonly turn: number;
  readonly status: string;
  readonly verdict: string;
  readonly correction: boolean;
  readonly stopped: boolean;
  readonly neverStarted: boolean;
  readonly handedOff: boolean;
  readonly hasNotice: boolean;
  readonly pendingInput: boolean;
  readonly rollbackFailed: boolean;
  /** A deliverable was found only outside the task folder: the parent must check it by hand. */
  readonly foundOutsideTaskFolder: boolean;
  readonly cause: string | undefined;
  readonly turnRecap: string | undefined;
  readonly facts: ChildNoticeFacts;
  readonly ledger: ChildNoticeSnapshot | undefined;
  readonly parentMessagedSinceLastTold: boolean;
  readonly nowMs: number;
  readonly settleMs: number;
}

export interface CompletionWakeDecision {
  readonly wake: boolean;
  readonly reason: string;
}

/** Normalize notice or recap text for safe equality and containment checks. */
export function normalizeNoticeText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').replace(/\.+$/, '').toLowerCase();
}

/**
 * True when `recap` is non-empty after normalization and appears at token
 * boundaries inside `report`. Never returns true on substring fragments inside
 * another word (such as `"verified"` inside `"unverified"`).
 */
export function isContainedIn(recap: string, report: string): boolean {
  const normRecap = normalizeNoticeText(recap);
  const normReport = normalizeNoticeText(report);
  if (normRecap.length === 0 || normReport.length === 0) return false;
  if (normRecap === normReport) return true;

  let index = normReport.indexOf(normRecap);
  while (index !== -1) {
    const beforeOk = index === 0 || !/\w/.test(normReport[index - 1]);
    const end = index + normRecap.length;
    const afterOk = end === normReport.length || !/\w/.test(normReport[end]);
    if (beforeOk && afterOk) return true;
    index = normReport.indexOf(normRecap, index + 1);
  }
  return false;
}

function formatClockHHMM(ms: number): string {
  const date = new Date(ms);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/**
 * Qualifier for a carried recap written before the parent's latest message
 * to the child; returns `undefined` when the recap is current or timestamps
 * are absent.
 */
export function staleRecapNote(
  recapAtMs: number | undefined,
  parentMessageAtMs: number | undefined,
): string | undefined {
  if (
    recapAtMs === undefined ||
    parentMessageAtMs === undefined ||
    !Number.isFinite(recapAtMs) ||
    !Number.isFinite(parentMessageAtMs)
  ) {
    return undefined;
  }
  if (recapAtMs >= parentMessageAtMs) return undefined;
  return `written before your last message to this child at ${formatClockHHMM(parentMessageAtMs)}`;
}

/**
 * Format the `Last message` line of a child completion envelope, qualifying a
 * carried recap when it predates the parent's latest message to that child.
 */
export function formatStaleRecapLine(
  recap: string,
  recapAtMs?: number,
  parentMessageAtMs?: number,
): string {
  const trimmed = recap.trim();
  if (!trimmed) return '';
  const note = staleRecapNote(recapAtMs, parentMessageAtMs);
  return note
    ? `Last message (${note}): ${trimmed}`
    : `Last message: ${trimmed}`;
}

function factsEqual(a: ChildNoticeFacts, b: ChildNoticeFacts): boolean {
  return (
    a.status === b.status &&
    a.verdict === b.verdict &&
    a.deliverableSignature === b.deliverableSignature
  );
}

/**
 * Pure completion-wake policy (Revision 3). Defaults to waking on any failure,
 * non-delivered/non-unverified verdict, pending input, parent intervention,
 * long gap after a report, or unseen recap/facts.
 */
export function decideCompletionWake(
  input: CompletionWakeInput,
): CompletionWakeDecision {
  if (input.status !== 'completed') {
    return { wake: true, reason: 'status-not-completed' };
  }
  if (input.verdict !== 'delivered' && input.verdict !== 'unverified') {
    return { wake: true, reason: 'verdict-requires-wake' };
  }
  if (input.handedOff) return { wake: true, reason: 'handed-off' };
  if (input.stopped) return { wake: true, reason: 'stopped' };
  if (input.neverStarted) return { wake: true, reason: 'never-started' };
  if (input.correction) return { wake: true, reason: 'correction' };
  if (input.hasNotice) return { wake: true, reason: 'notice' };
  if (input.rollbackFailed) return { wake: true, reason: 'rollback-failed' };
  if (input.cause?.trim()) return { wake: true, reason: 'cause' };
  if (input.pendingInput) return { wake: true, reason: 'pending-input' };

  const ledger = input.ledger;
  if (!ledger || ledger.lastToldAtMs === undefined) {
    return { wake: true, reason: 'nothing-told-before' };
  }
  if (
    input.parentMessagedSinceLastTold ||
    (ledger.lastParentMessageAtMs !== undefined &&
      ledger.lastParentMessageAtMs > ledger.lastToldAtMs)
  ) {
    return { wake: true, reason: 'parent-messaged-since' };
  }

  // Only a report of this same turn can stand in for its completion.
  const report = ledger.openReports?.find(({ turn }) => turn === input.turn);
  if (report) {
    const gapMs = Math.max(0, input.settleMs - report.atMs);
    // A report says nothing about where the host found a file, so it cannot
    // stand in for that warning until the parent has seen these facts.
    if (
      input.foundOutsideTaskFolder &&
      (!ledger.lastSeenFacts || !factsEqual(input.facts, ledger.lastSeenFacts))
    ) {
      return { wake: true, reason: 'found-outside-task-folder' };
    }
    if (gapMs <= QUIET_AFTER_REPORT_MAX_MS) {
      return { wake: false, reason: 'quiet-after-report' };
    }
    return { wake: true, reason: 'long-gap-after-report' };
  }

  if (
    ledger.lastSeenFacts === undefined ||
    !factsEqual(input.facts, ledger.lastSeenFacts)
  ) {
    return { wake: true, reason: 'new-recap-or-facts' };
  }

  const rawRecap = input.turnRecap ?? '';
  const normRecap = normalizeNoticeText(rawRecap);
  if (normRecap.length === 0) {
    return { wake: false, reason: 'quiet-duplicate-completion' };
  }

  const knownTexts =
    ledger.toldTexts ??
    (ledger.lastToldText !== undefined ? [ledger.lastToldText] : []);
  const matchesKnownText = knownTexts.some(
    (text) =>
      normalizeNoticeText(text) === normRecap || isContainedIn(rawRecap, text),
  );
  if (matchesKnownText) {
    return { wake: false, reason: 'quiet-duplicate-completion' };
  }

  return { wake: true, reason: 'new-recap-or-facts' };
}
