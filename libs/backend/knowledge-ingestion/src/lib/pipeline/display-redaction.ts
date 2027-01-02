/**
 * Credential redaction for the short metadata strings around a document: its
 * path and its URL. The body goes through `scanSecrets` directly.
 */
import { scanSecrets } from './quality-gate';

/**
 * Redacts each path segment on its own.
 *
 * Segment by segment because the shared matcher counts `/` as a base64
 * character: over the whole string, an ordinary path such as
 * `Guides/v2/getting-started-with-paging` looks like one long mixed-case token
 * and would be replaced entirely.
 *
 * For display only. The stored `relative_path` is the upsert key, so redacting
 * it there could merge two files into one document.
 */
export function redactPath(path: string): string {
  return path
    .split('/')
    .map((segment) => scanSecrets(segment).text)
    .join('/');
}

/**
 * Reduces a source URL to scheme, host and path, then redacts the path.
 *
 * Query, fragment and userinfo are dropped, not pattern-matched: a signed link
 * carries its credential under any parameter name, which no matcher can list.
 * It works on the string because a front-matter `url` is untrusted text that
 * may not parse, and an unparseable value must not skip the redaction.
 */
export function redactUrl(url: string): string {
  const [bare] = url.trim().split(/[?#]/, 1);
  return redactPath(
    bare.replace(/^((?:[a-z][a-z0-9+.-]*:)?[\\/]*)[^\\/]*@/i, '$1'),
  );
}

/**
 * Replaces absolute local paths in short free text (a name, a title, a reason)
 * with `[path]`.
 *
 * Not for a document body: it would also replace a route such as `/api/users`
 * in a code sample.
 */
export function redactLocalPaths(text: string): string {
  return text.replace(
    /(^|[\s("'\x60=<>[{;,]|:(?!\/\/))(?:file:\/+|[a-z]:[\\/]|[\\/])\S*/gi,
    '$1[path]',
  );
}
