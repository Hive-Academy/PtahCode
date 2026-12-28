/**
 * Spaces (issue 2016): CSP builder for an MCP App document
 * (`implementation-plan.md` 3.2, MCP Apps spec 2026-01-26 lines 114-135 and
 * 274-287).
 *
 * The builder maps `_meta.ui.csp.resourceDomains` to the five resource
 * directives and `connectDomains` to `connect-src`. Every origin is parsed,
 * normalized and checked. A value that fails a rule is dropped and reported;
 * it never widens the baseline. The header is written only from parsed parts
 * (scheme, ASCII host, port), never from the raw input.
 *
 * The public suffix check is injected (`isPublicSuffix`), so this file needs
 * no suffix list. The Electron main process passes the `tldts` check.
 */

export type SpaceServerClass = 'public' | 'development';

export type SpaceCspList = 'connectDomains' | 'resourceDomains';
export type SpaceCspIgnoredList = 'frameDomains' | 'baseUriDomains';

export type SpaceCspRejectReason =
  | 'not-an-array'
  | 'not-a-string'
  | 'too-long'
  | 'keyword'
  | 'forbidden-character'
  | 'scheme-only'
  | 'scheme-not-allowed'
  | 'wildcard-position'
  | 'invalid-origin'
  | 'ip-literal'
  | 'local-name'
  | 'public-suffix-wildcard'
  | 'list-limit'
  | 'csp-size';

export interface SpaceCspRejection {
  readonly list: SpaceCspList;
  /** The raw value, cut to 200 characters, control characters replaced. For logs only. */
  readonly value: string;
  readonly reason: SpaceCspRejectReason;
}

export interface SpaceCspInput {
  readonly connectDomains?: unknown;
  readonly resourceDomains?: unknown;
  readonly frameDomains?: unknown;
  readonly baseUriDomains?: unknown;
}

export interface SpaceCspOptions {
  readonly serverClass: SpaceServerClass;
  /** True when `hostname` (ASCII, lower case) is itself a public suffix. */
  readonly isPublicSuffix: (hostname: string) => boolean;
}

export interface SpaceCspResult {
  readonly header: string;
  readonly connectDomains: readonly string[];
  readonly resourceDomains: readonly string[];
  readonly rejected: readonly SpaceCspRejection[];
  /** Lists that milestone 1 does not apply. The host logs one warning for each. */
  readonly ignored: readonly SpaceCspIgnoredList[];
}

export const SPACE_CSP_MAX_ORIGINS = 32;
export const SPACE_CSP_MAX_BYTES = 8 * 1024;
const MAX_HOST_LENGTH = 253;
const MAX_RAW_LENGTH = 300;
const MAX_RAW_ENTRIES = SPACE_CSP_MAX_ORIGINS * 2;
const LOG_VALUE_MAX = 200;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);
const RESOURCE_SCHEMES = new Set(['https', 'http']);
const CONNECT_SCHEMES = new Set(['https', 'wss', 'http', 'ws']);
/** Schemes allowed only for a loopback host of a development server. */
const LOOPBACK_ONLY_SCHEMES = new Set(['http', 'ws']);

// Quotes, separators, whitespace, control characters and `%`. Any of them
// could end a source expression or a directive. `%` is refused because
// `new URL()` percent-decodes a host (`%2a` -> `*`, `%3b` -> `;`).
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS = /["';,%\s\u0000-\u001f\u007f-\u009f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
/** A parsed host: an IPv6 literal, or labels of ASCII letters, digits and hyphens. */
const PARSED_HOST_PATTERN = /^(\[[0-9a-f:.]+\]|[a-z0-9-]+(\.[a-z0-9-]+)*)$/;
const SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*):(.*)$/i;
const IPV4_PATTERN = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * The server class decides which extra hosts a document may name (R1). A
 * development server is one whose URL host is a loopback name (question Q4).
 */
export function classifySpaceServer(
  serverUrl: string,
): SpaceServerClass | null {
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    // degradation-audit: reported — null is the documented "not a server URL" result.
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.endsWith('.')
    ? url.hostname.slice(0, -1)
    : url.hostname;
  return LOOPBACK_HOSTS.has(host) ? 'development' : 'public';
}

function logValue(value: unknown): string {
  const text = typeof value === 'string' ? value : typeof value;
  return text.replace(CONTROL_CHARS, '?').slice(0, LOG_VALUE_MAX);
}

function isLocalName(host: string): boolean {
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === 'local' ||
    host.endsWith('.local') ||
    host === 'internal' ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain') ||
    host.endsWith('.lan') ||
    host.endsWith('.home') ||
    host === 'home.arpa' ||
    host.endsWith('.home.arpa')
  );
}

type OriginCheck =
  | { readonly ok: true; readonly origin: string }
  | { readonly ok: false; readonly reason: SpaceCspRejectReason };

function checkOrigin(
  raw: unknown,
  list: SpaceCspList,
  options: SpaceCspOptions,
): OriginCheck {
  const reject = (reason: SpaceCspRejectReason): OriginCheck => ({
    ok: false,
    reason,
  });
  if (typeof raw !== 'string') return reject('not-a-string');
  if (raw.length > MAX_RAW_LENGTH) return reject('too-long');
  if (raw.startsWith("'")) return reject('keyword');
  if (FORBIDDEN_CHARS.test(raw)) return reject('forbidden-character');
  if (raw.includes('*') && !raw.includes('://'))
    return reject('wildcard-position');

  const schemeMatch = SCHEME_PATTERN.exec(raw);
  if (!schemeMatch) return reject('invalid-origin');
  const scheme = schemeMatch[1].toLowerCase();
  const afterScheme = schemeMatch[2];
  if (afterScheme === '') return reject('scheme-only');
  if (!afterScheme.startsWith('//')) return reject('invalid-origin');

  const allowedSchemes =
    list === 'resourceDomains' ? RESOURCE_SCHEMES : CONNECT_SCHEMES;
  if (!allowedSchemes.has(scheme)) return reject('scheme-not-allowed');

  let rest = afterScheme.slice(2);
  if (rest.endsWith('/')) rest = rest.slice(0, -1);
  if (rest === '' || /[/?#@\\]/.test(rest)) return reject('invalid-origin');

  const wildcard = rest.startsWith('*.');
  if (wildcard) rest = rest.slice(2);
  if (rest.includes('*') || rest === '') return reject('wildcard-position');

  let url: URL;
  try {
    url = new URL(`${scheme}://${rest}`);
  } catch {
    // degradation-audit: reported — an unparsable origin is a rejection reason.
    return reject('invalid-origin');
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    return reject('invalid-origin');
  }

  let host = url.hostname.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!PARSED_HOST_PATTERN.test(host)) return reject('invalid-origin');
  if (host.length > MAX_HOST_LENGTH) return reject('too-long');

  const loopbackForDev =
    options.serverClass === 'development' &&
    !wildcard &&
    // A CSP host source cannot name an IPv6 address: the browser drops it.
    !host.startsWith('[') &&
    LOOPBACK_HOSTS.has(host);

  if (!loopbackForDev) {
    if (host.startsWith('[') || IPV4_PATTERN.test(host))
      return reject('ip-literal');
    if (isLocalName(host)) return reject('local-name');
    if (wildcard && options.isPublicSuffix(host))
      return reject('public-suffix-wildcard');
    if (!host.includes('.')) return reject('local-name');
    if (LOOPBACK_ONLY_SCHEMES.has(scheme)) return reject('scheme-not-allowed');
  }

  const port = url.port ? `:${url.port}` : '';
  return {
    ok: true,
    origin: `${scheme}://${wildcard ? '*.' : ''}${host}${port}`,
  };
}

const RESOURCE_DIRECTIVES = [
  ['script-src', "'self' 'unsafe-inline'"],
  ['style-src', "'self' 'unsafe-inline'"],
  ['img-src', "'self' data:"],
  ['font-src', "'self' data:"],
  ['media-src', "'self' data:"],
] as const;

function writeHeader(
  resource: readonly string[],
  connect: readonly string[],
): string {
  const extra = resource.length > 0 ? ` ${resource.join(' ')}` : '';
  return [
    "default-src 'none'",
    ...RESOURCE_DIRECTIVES.map(([name, base]) => `${name} ${base}${extra}`),
    `connect-src ${connect.length > 0 ? connect.join(' ') : "'none'"}`,
    "frame-src 'none'",
    "object-src 'none'",
    // Without it, workers fall back to script-src, not to default-src.
    "worker-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ');
}

const utf8Length = (text: string): number =>
  new TextEncoder().encode(text).byteLength;

/**
 * Builds the CSP header for a Space document from `_meta.ui.csp`. Pure and
 * deterministic: the same input gives the same header and the same report.
 */
export function buildSpaceCsp(
  input: SpaceCspInput | undefined,
  options: SpaceCspOptions,
): SpaceCspResult {
  const accepted: Record<SpaceCspList, string[]> = {
    connectDomains: [],
    resourceDomains: [],
  };
  const rejected: SpaceCspRejection[] = [];

  for (const list of ['resourceDomains', 'connectDomains'] as const) {
    const raw = input?.[list];
    if (raw === undefined) continue;
    if (!Array.isArray(raw)) {
      rejected.push({ list, value: logValue(raw), reason: 'not-an-array' });
      continue;
    }
    for (const value of raw.slice(0, MAX_RAW_ENTRIES)) {
      const check = checkOrigin(value, list, options);
      if (!check.ok) {
        rejected.push({ list, value: logValue(value), reason: check.reason });
        continue;
      }
      if (accepted[list].includes(check.origin)) continue;
      if (accepted[list].length >= SPACE_CSP_MAX_ORIGINS) {
        rejected.push({ list, value: logValue(value), reason: 'list-limit' });
        continue;
      }
      const next = { ...accepted, [list]: [...accepted[list], check.origin] };
      if (
        utf8Length(writeHeader(next.resourceDomains, next.connectDomains)) >
        SPACE_CSP_MAX_BYTES
      ) {
        rejected.push({ list, value: logValue(value), reason: 'csp-size' });
        continue;
      }
      accepted[list].push(check.origin);
    }
    if (raw.length > MAX_RAW_ENTRIES) {
      rejected.push({
        list,
        value: `(${raw.length - MAX_RAW_ENTRIES} more values not examined)`,
        reason: 'list-limit',
      });
    }
  }

  const ignored = (['frameDomains', 'baseUriDomains'] as const).filter(
    (list) => {
      const value = input?.[list];
      return Array.isArray(value) ? value.length > 0 : value !== undefined;
    },
  );

  return {
    header: writeHeader(accepted.resourceDomains, accepted.connectDomains),
    connectDomains: accepted.connectDomains,
    resourceDomains: accepted.resourceDomains,
    rejected,
    ignored,
  };
}
