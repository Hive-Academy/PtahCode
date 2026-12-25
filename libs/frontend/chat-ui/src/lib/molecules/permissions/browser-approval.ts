/** The tools of the Ptah browser approval (`ptah_browser_click`, `_type`, `_evaluate`). */
const BROWSER_APPROVAL_PREFIX = 'ptah_browser_';

/**
 * True for a request that a person may allow only after reading its full text. Each surface that
 * shows a short form of a request must send the person to the full card instead of offering Allow.
 */
export function needsFullApprovalText(toolName: unknown): boolean {
  return (
    typeof toolName === 'string' && toolName.startsWith(BROWSER_APPROVAL_PREFIX)
  );
}

/** The Pi host adds the chat mode to each approval. Cards of other providers do not change. */
export function isPiInput(input: unknown): input is Record<string, unknown> {
  return (
    typeof input === 'object' &&
    input !== null &&
    'chatMode' in input &&
    typeof input.chatMode === 'string'
  );
}

export function needsFullApprovalCard(request: {
  readonly toolName: string;
  readonly toolInput: unknown;
}): boolean {
  return (
    needsFullApprovalText(request.toolName) || isPiInput(request.toolInput)
  );
}

/** A piece of the approval text. A marker stands for characters that the text itself does not show. */
export interface ApprovalTextPart {
  readonly text: string;
  readonly marker: boolean;
}

/**
 * Characters that draw nothing or change the order of the text: control, format (bidirectional and
 * zero-width included), line separators, lone surrogates, and every other character that Unicode
 * lets a font ignore. Some of them are valid in a JavaScript name. Line feed and tab stay.
 */
const HIDDEN_RUN =
  /(?![\n\t])([\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}])\1*/gu;

function codePointName(char: string): string {
  return `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
}

/**
 * Splits text that a page can influence into plain parts and visible markers, for example `U+202E`
 * or `U+200B ×12` for a run of the same character. Nothing is dropped.
 */
export function approvalTextParts(
  value: string,
  options: { readonly keepCarriageReturn?: boolean } = {},
): readonly ApprovalTextPart[] {
  // A Pi write can change only line endings, so its card keeps each carriage return as a marker.
  const text = options.keepCarriageReturn
    ? value
    : value.replace(/\r\n/g, '\n');
  const parts: ApprovalTextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(HIDDEN_RUN)) {
    const char = match[1];
    if (match.index > end)
      parts.push({ text: text.slice(end, match.index), marker: false });
    const count = match[0].length / char.length;
    parts.push({
      text:
        count > 1 ? `${codePointName(char)} ×${count}` : codePointName(char),
      marker: true,
    });
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push({ text: text.slice(end), marker: false });
  return parts;
}
