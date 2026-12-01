/** `Uint8Array.fromBase64` (ES2026); absent from older runtimes and TS libs. */
interface Uint8ArrayWithFromBase64 {
  fromBase64?: (base64: string) => Uint8Array<ArrayBuffer>;
}

function nativeFromBase64(): ((base64: string) => Uint8Array<ArrayBuffer>) | null {
  const fromBase64 = (Uint8Array as unknown as Uint8ArrayWithFromBase64)
    .fromBase64;
  return typeof fromBase64 === 'function'
    ? (base64) => fromBase64.call(Uint8Array, base64)
    : null;
}

/**
 * Decode a `file:viewBinary` payload without a per-byte callback.
 *
 * A video can be 50 MiB, so `Uint8Array.from(atob(b64), cb)` (about 50 million
 * callback calls) freezes the renderer. The native decoder is used when it
 * exists; otherwise a plain indexed loop fills a preallocated array.
 */
export function decodeBase64(
  base64: string,
  native: ((base64: string) => Uint8Array<ArrayBuffer>) | null = nativeFromBase64(),
): Uint8Array<ArrayBuffer> {
  if (native) return native(base64);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * A Content-Security-Policy that blocks every network load in an HTML preview.
 * The iframe sandbox already blocks scripts and same-origin access, but it
 * still lets remote images, styles and `<meta refresh>` fire requests (a
 * tracking pixel in agent-authored HTML). Inline styles and data:/blob: media
 * stay allowed so a self-contained page still renders.
 */
export const HTML_PREVIEW_CSP =
  "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; media-src data: blob:; font-src data:";

/**
 * A leading doctype, after an optional BOM and HTML whitespace only. `\s`
 * would also accept characters such as NBSP that HTML treats as content: the
 * CSP `<meta>` would then land outside `<head>` and be ignored.
 */
const LEADING_DOCTYPE = /^\uFEFF?[ \t\r\n\f]*<!doctype\b[^>]*>/i;

/**
 * Put the preview CSP before any document content. A `<meta>` CSP applies to
 * the content that follows it, so it must come first, except after a
 * leading doctype: content before the doctype puts the page in quirks mode,
 * so the doctype stays first and the CSP follows it directly.
 */
export function withHtmlPreviewCsp(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`;
  const doctype = LEADING_DOCTYPE.exec(html)?.[0];
  return doctype === undefined
    ? `${meta}${html}`
    : `${doctype}${meta}${html.slice(doctype.length)}`;
}
