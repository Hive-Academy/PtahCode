export interface RequestTarget {
  rawPath: string;
  segments: string[];
}
export function parseRequestTarget(rawUrl: string): RequestTarget | null {
  if (Buffer.byteLength(rawUrl) > 2048) return null;
  const [rawPath] = rawUrl.split('?', 1);
  if (rawPath === '/') return { rawPath, segments: [] };
  if (
    !rawPath.startsWith('/') ||
    rawPath.endsWith('/') ||
    rawPath.includes('//') ||
    /[\\\s\x7f]/.test(rawPath)
  )
    return null;
  for (const char of rawPath) if (char.charCodeAt(0) < 33) return null;
  for (const match of rawPath.matchAll(/%([a-f0-9]{2})/gi)) {
    const byte = parseInt(match[1], 16);
    if (
      byte < 32 ||
      byte === 127 ||
      /[A-Za-z0-9._~\\/-]/.test(String.fromCharCode(byte))
    )
      return null;
  }
  try {
    const segments = rawPath.slice(1).split('/').map(decodeURIComponent);
    return segments.some((s) => s === '.' || s === '..')
      ? null
      : { rawPath, segments };
  } catch {
    // degradation-audit: reported - a malformed percent-encoding is a null target and gets an HTTP error.
    return null;
  }
}
