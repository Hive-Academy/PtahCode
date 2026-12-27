/**
 * Origin patterns of the browser allowlists: exact scheme, host and port, with
 * one optional leading `*.` label. Anything else is refused, not repaired.
 *
 * `*.example.com` matches subdomains at any depth and never the apex.
 * Public suffixes (`*.co.uk`) are not recognised: two labels are enough.
 */

export interface OriginPattern {
  readonly scheme: 'http' | 'https';
  readonly wildcard: boolean;
  /** Canonical host (lower case, punycode) without the `*.` label. */
  readonly host: string;
  readonly port: string;
  readonly canonical: string;
}

const PATTERN_SHAPE =
  /^(https?):\/\/(\*\.)?(\[[0-9a-f:.]+\]|[^\s/?#@\\*:[\]%]+)(?::(\d{1,5}))?$/i;
const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;

function defaultPort(scheme: string): string {
  return scheme === 'https' ? '443' : '80';
}

/** Parses an http or https URL; undefined for every other scheme and for junk. */
export function parseHttpUrl(url: string): URL | undefined {
  if (!URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  return parsed.protocol === 'http:' || parsed.protocol === 'https:'
    ? parsed
    : undefined;
}

export function parseOriginPattern(input: unknown): OriginPattern | undefined {
  if (typeof input !== 'string') return undefined;
  const match = PATTERN_SHAPE.exec(input);
  if (!match) return undefined;
  const scheme = match[1].toLowerCase() === 'https' ? 'https' : 'http';
  const wildcard = match[2] !== undefined;
  const portSuffix = match[4] === undefined ? '' : `:${match[4]}`;

  const url = parseHttpUrl(`${scheme}://${match[3]}${portSuffix}`);
  if (!url) return undefined;
  const host = url.hostname;
  const labels = host.split('.');
  if (labels.some((label) => label === '')) return undefined;
  if (
    wildcard &&
    (labels.length < 2 || host.startsWith('[') || IPV4.test(host))
  ) {
    return undefined;
  }

  return {
    scheme,
    wildcard,
    host,
    port: url.port || defaultPort(scheme),
    canonical: `${scheme}://${wildcard ? '*.' : ''}${url.host}`,
  };
}

/** `scheme://host[:port]` of an http or https URL, else undefined. */
export function originOf(url: string): string | undefined {
  return parseHttpUrl(url)?.origin;
}

/**
 * An EMPTY list matches nothing. A URL that carries credentials never matches:
 * opening it would submit a password.
 */
export function urlMatchesOrigins(
  url: string,
  patterns: readonly string[],
): boolean {
  if (patterns.length === 0) return false;
  const parsed = parseHttpUrl(url);
  if (!parsed || parsed.username !== '' || parsed.password !== '') return false;
  const scheme = parsed.protocol.slice(0, -1);
  const port = parsed.port || defaultPort(scheme);
  return patterns.some((entry) => {
    const pattern = parseOriginPattern(entry);
    if (!pattern) return false;
    if (pattern.scheme !== scheme || pattern.port !== port) return false;
    return pattern.wildcard
      ? parsed.hostname.endsWith(`.${pattern.host}`)
      : parsed.hostname === pattern.host;
  });
}

/** True when every origin that `inner` matches is also matched by `outer`. */
export function originPatternCovers(outer: string, inner: string): boolean {
  const wide = parseOriginPattern(outer);
  const narrow = parseOriginPattern(inner);
  if (!wide || !narrow) return false;
  if (wide.scheme !== narrow.scheme || wide.port !== narrow.port) return false;
  if (narrow.host === wide.host) return wide.wildcard === narrow.wildcard;
  return wide.wildcard && narrow.host.endsWith(`.${wide.host}`);
}
