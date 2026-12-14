/**
 * Same rule as the host's own `ArtifactOpenLinkMessageSchema` refine
 * (`libs/shared/src/mcp-apps-contracts/artifact.schemas.ts`): only an
 * absolute `http:`/`https:` URL is safe to open directly. Used as a local
 * backstop before `window.open` wherever a remote client opens a link
 * without going through the host.
 */
export function isSafeExternalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // degradation-audit: optional-capability - an unparseable URL (including
    // a relative one, which has no absolute scheme) is never safe to open.
    return false;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:';
}
