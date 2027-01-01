/** GitHub cuts a commit-status text here, and `ReviewStatusUpdateSchema` refuses a longer one. */
export const STATUS_DESCRIPTION_MAX = 140;

/**
 * Fits a status text into the GitHub limit. This is the only place that shortens it, and it runs
 * before the status record is stored, so the stored text is the text that is sent.
 *
 * The status text lists its parts by importance (severity, interruption, what ran, what was
 * posted, then the verification gaps), so cutting from the end drops the least important part
 * first. The cut falls on a word limit, never inside a surrogate pair, and ends with an ellipsis.
 * The full text can stay in the pull request comment.
 */
export function fitStatusDescription(
  description: string,
  max: number = STATUS_DESCRIPTION_MAX,
): string {
  const text = description.trim();
  if (text.length <= max) return text;
  let end = max - 1; // room for the ellipsis
  // Do not split a surrogate pair: keep the pair whole or drop it.
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  let cut = text.slice(0, end);
  const space = cut.lastIndexOf(' ');
  // Cut at a word limit, unless that would throw away most of the text.
  if (space > max / 2) cut = cut.slice(0, space);
  return `${cut.replace(/[\s;,:]+$/u, '')}…`;
}
