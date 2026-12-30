/**
 * Bot memory curation and observation fail closed on attached files by
 * exclusion (TASK_2026_2696 A6).
 *
 * Rule: a unit that holds the attachment opening text `<file path="` in any
 * state (closed, unclosed, cut, legacy, with U+FFFD or not) is excluded from
 * bot curation and observation. It is never parsed and stripped. A unit is a
 * user prompt, an observation row, or a transcript turn.
 *
 * The check is a plain substring test on the raw text, made before any
 * truncation or decoding, so a size attribute, a closing tag or a line inside
 * the file never decides what is kept. `stripEmbeddedAttachments` still runs
 * on what remains, as defense in depth only.
 */

import { UNIT_BOUNDARY } from './strip-attachment-content';

/** The opening text the chat message factory writes for an embedded file. */
export const ATTACHMENT_OPENING = '<file path="';

export function holdsAttachmentOpening(
  text: string | null | undefined,
): boolean {
  return typeof text === 'string' && text.includes(ATTACHMENT_OPENING);
}

/** The text fields of an observation row, captured or drained. */
interface ObservationText {
  readonly userPrompt?: string | null;
  readonly assistantMessage?: string | null;
  readonly toolInputJson?: string | null;
  readonly toolResponseText?: string | null;
  readonly filePath?: string | null;
}

/** True when any text field of the row holds the attachment opening. */
export function observationHoldsAttachment(row: ObservationText): boolean {
  return (
    holdsAttachmentOpening(row.userPrompt) ||
    holdsAttachmentOpening(row.assistantMessage) ||
    holdsAttachmentOpening(row.toolInputJson) ||
    holdsAttachmentOpening(row.toolResponseText) ||
    holdsAttachmentOpening(row.filePath)
  );
}

/**
 * The transcript up to the turn that holds the first attachment opening.
 *
 * The turns before that turn are kept: text before the opening is never file
 * content. That turn and every turn after it are excluded, because the turn
 * boundaries after an opening are not trustworthy: a file body can hold
 * `\n\nASSISTANT: `, a `# ` heading or a row line itself, so no split after
 * the opening is safe. A turn starts at the last message, row or section
 * boundary (`UNIT_BOUNDARY`) before the opening; without one the whole
 * transcript is excluded.
 */
export function withoutAttachmentTurns(transcript: string): string {
  const opening = transcript.indexOf(ATTACHMENT_OPENING);
  if (opening === -1) return transcript;
  let turnStart = 0;
  for (const boundary of transcript.slice(0, opening).matchAll(UNIT_BOUNDARY)) {
    turnStart = boundary.index ?? turnStart;
  }
  return transcript.slice(0, turnStart);
}
