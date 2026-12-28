/**
 * Spaces (issue 2016): the server URL rule of an app connection
 * (`implementation-plan.md` 4.1).
 */
import { classifySpaceServer } from './space-csp';

export const SPACE_SERVER_URL_MAX_LENGTH = 2048;

/**
 * Gives the normalized URL, or `null` when the URL is not allowed: it must be
 * `https:`, or `http:` with a loopback host, with no credentials and no
 * fragment.
 */
export function parseSpaceServerUrl(raw: string): string | null {
  if (raw.length > SPACE_SERVER_URL_MAX_LENGTH || raw.includes('#'))
    return null;
  const serverClass = classifySpaceServer(raw);
  if (serverClass === null) return null;
  const url = new URL(raw);
  if (url.username || url.password) return null;
  if (url.protocol !== 'https:' && serverClass !== 'development') return null;
  return url.href.length > SPACE_SERVER_URL_MAX_LENGTH ? null : url.href;
}
