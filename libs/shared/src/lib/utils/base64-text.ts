/**
 * Base64 text check for untrusted input that can be several megabytes long
 * (image and avatar payloads). An anchored pattern such as
 * `/^[A-Za-z0-9+/]*={0,2}$/` needs about one regexp backtrack entry per
 * character, so V8 can throw `RangeError: Maximum call stack size exceeded`
 * on a string of a few million characters. This check reads each character
 * once, in O(n), and allocates nothing.
 *
 * Shared between backend (Node) and frontend (browser): no `Buffer`.
 */

export interface Base64TextOptions {
  /**
   * At least one alphabet character before the padding, like `+` instead of
   * `*` in the pattern: `''`, `'='` and `'=='` are refused.
   */
  readonly requireData?: boolean;
  /** The length is a whole number of 4-character quads. */
  readonly wholeQuads?: boolean;
}

const EQUALS = 0x3d;

/** `A-Z`, `a-z`, `0-9`, `+` and `/`: the standard alphabet, not the URL-safe one. */
function isAlphabetChar(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x2b ||
    code === 0x2f
  );
}

/**
 * True when `value` is base64 text: alphabet characters, then at most two
 * `=` at the very end. Without options it accepts exactly the strings that
 * `/^[A-Za-z0-9+/]*={0,2}$/` accepts (so `''` too). It checks characters
 * only, not canonical trailing bits or the decoded size: callers bound the
 * length before they call it.
 */
export function isBase64Text(
  value: string,
  options: Base64TextOptions = {},
): boolean {
  if (options.wholeQuads === true && value.length % 4 !== 0) return false;
  let dataEnd = value.length;
  if (dataEnd > 0 && value.charCodeAt(dataEnd - 1) === EQUALS) dataEnd--;
  if (dataEnd > 0 && value.charCodeAt(dataEnd - 1) === EQUALS) dataEnd--;
  if (options.requireData === true && dataEnd === 0) return false;
  for (let index = 0; index < dataEnd; index++) {
    if (!isAlphabetChar(value.charCodeAt(index))) return false;
  }
  return true;
}
