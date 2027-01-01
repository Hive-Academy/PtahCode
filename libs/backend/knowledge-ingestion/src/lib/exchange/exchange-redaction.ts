/**
 * The redaction rules of the exchange file.
 *
 * The exporter applies them so nothing private leaves the machine. The importer
 * applies them again, because a file is untrusted and may not come from our
 * exporter.
 */
import { homedir } from 'node:os';
import {
  redactLocalPaths,
  redactPath,
  redactUrl,
} from '../pipeline/display-redaction';
import { stripControlCharacters } from '../pipeline/extractors';
import { scanSecrets, type SecretScanResult } from '../pipeline/quality-gate';
import {
  EXCHANGE_LIMITS,
  IMPORTED_SOURCE_ROOT_PREFIX,
} from './exchange-format';

const PATH_MARKER = '[path]';
const PATH_CHAR = '[^\\s"\'`<>|,;)\\]}]';
const PATH_TAIL = `${PATH_CHAR}*`;

const WINDOWS_PATHS: readonly RegExp[] = [
  new RegExp(
    `(?<![A-Za-z0-9])[A-Za-z]:[\\\\/]+(?=[^\\s\\\\/])${PATH_TAIL}`,
    'g',
  ),
  new RegExp(`\\\\\\\\[\\w.$-]{2,}\\\\${PATH_TAIL}`, 'g'),
];

// Leave file://[path]/suffix from the known-root pass intact.
const FILE_URL = new RegExp(
  `\\bfile:/(?!/\\[path\\])${PATH_CHAR}+(?<![.!?:])`,
  'gi',
);
// Skip slashes inside URLs, relative paths and code delimiters.
const POSIX_PATH = new RegExp(
  `(?<![\\w.\\]~/-])/(?![/*\\\\])${PATH_CHAR}+(?<![.!?:])`,
  'g',
);

function hasRouteSyntax(before: string, after: string): boolean {
  return (
    (/\blocation\s+(?:(?:=|\^~)\s+)?$/.test(before) && /^\s*\{/.test(after)) ||
    /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+$/.test(before) ||
    /\.(?:get|post|put|patch|delete|head|options)\(\s*['"`]$/.test(before)
  );
}

function redactPosixPath(path: string, offset: number, text: string): string {
  // Home paths and traversal take priority over apparent route syntax.
  if (
    /^\/(?:mnt\/[a-z]\/)?(?:home|Users)\//.test(path) ||
    /\/\.\.(?:\/|$)/.test(path)
  ) {
    return PATH_MARKER;
  }
  if (/^\/api(?:[/?#]|$)/i.test(path)) return path;
  const before = text.slice(Math.max(0, offset - 40), offset);
  // An absolute Markdown destination can point to a local file, even without
  // an extension. Outside links a single word may be a route or division.
  if (/\]\(\s*<?$/.test(before)) return PATH_MARKER;
  if (/^\/[^/.]+$/.test(path)) return path;
  // An nginx opening brace can touch the route. Keep it in the match so
  // ordinary paths containing braces are still masked as a whole.
  const end = offset + path.length - (path.endsWith('{') ? 1 : 0);
  return hasRouteSyntax(before, text.slice(end, end + 40)) ? path : PATH_MARKER;
}

/** A root that names a real place. A bare `/` or `C:` would match everything. */
function isKnownRoot(root: string): boolean {
  return (
    root.startsWith(IMPORTED_SOURCE_ROOT_PREFIX) ||
    /^(?:[\\/]{1,2}[^\\/]|[a-z]:[\\/][^\\/])/i.test(root)
  );
}

/** The ways one root can be written: both slashes, escaped, or in a file URL. */
function spellingsOf(root: string): readonly string[] {
  const forward = root.replaceAll('\\', '/');
  const backward = root.replaceAll('/', '\\');
  return [
    root,
    forward,
    backward,
    backward.replaceAll('\\', '\\\\'),
    encodeURI(forward),
  ];
}

function rootMatcher(roots: readonly string[]): RegExp | null {
  const spellings = roots
    .map((root) => root.trim().replace(/[\\/]+$/, ''))
    .filter(isKnownRoot)
    .flatMap(spellingsOf);
  if (spellings.length === 0) return null;
  // Longest first, so a project inside the home folder goes as a whole.
  const alternatives = [...new Set(spellings)]
    .sort((a, b) => b.length - a.length)
    .map((spelling) => spelling.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  // Case-insensitive because Windows and macOS paths are.
  return new RegExp(alternatives.join('|'), 'gi');
}

export interface RedactedBody extends SecretScanResult {
  readonly removedControlCharacters: number;
}

/**
 * Control characters go first in every rule: one inside a credential or a path
 * would hide it from the rules that follow.
 */
export class ExchangeRedactor {
  private readonly roots: RegExp | null;

  /** The home folder is always a known root, whatever the caller passes. */
  constructor(knownRoots: readonly string[] = []) {
    this.roots = rootMatcher([...knownRoots, homedir()]);
  }

  private withoutRoots(text: string): string {
    return this.roots ? text.replace(this.roots, PATH_MARKER) : text;
  }

  private withoutUnknownPaths(text: string): string {
    let result = this.withoutRoots(text).replace(FILE_URL, 'file://[path]');
    for (const pattern of WINDOWS_PATHS) {
      result = result.replace(pattern, PATH_MARKER);
    }
    return result.replace(POSIX_PATH, redactPosixPath);
  }

  /** A document body may contain both filesystem paths and code samples. */
  body(text: string): RedactedBody {
    const stripped = stripControlCharacters(text);
    return {
      ...scanSecrets(this.withoutUnknownPaths(stripped.text)),
      removedControlCharacters: stripped.removed,
    };
  }

  /** Short free text: a name, a title, a reason, a note. */
  text(value: string, maxLength: number = EXCHANGE_LIMITS.label): string {
    const { text } = stripControlCharacters(value);
    return scanSecrets(redactLocalPaths(this.withoutRoots(text))).text.slice(
      0,
      maxLength,
    );
  }

  nullableText(value: string | null, maxLength?: number): string | null {
    return value === null ? null : this.text(value, maxLength);
  }

  prose(value: string | null): string | null {
    return this.nullableText(value, EXCHANGE_LIMITS.prose);
  }

  /** A web address without credentials, or `null`. A `file:` URL is a path. */
  url(url: string | null): string | null {
    if (url === null || !/^https?:\/\//i.test(url.trim())) return null;
    const redacted = this.withoutRoots(redactUrl(url));
    return URL.canParse(redacted) && redacted.length <= EXCHANGE_LIMITS.location
      ? redacted
      : null;
  }

  /**
   * A commit id is a long hex run, which the secret scan would replace. Only
   * that exact shape skips the scan.
   */
  revision(value: string): string {
    return /^[0-9a-f]{7,64}$/i.test(value) ? value : this.text(value);
  }

  /**
   * The display rule for a relative path: an absolute path, or one with a `..`
   * segment, keeps only its last segment.
   */
  relativePath(path: string): string {
    const normalized = stripControlCharacters(path)
      .text.trim()
      .replaceAll('\\', '/');
    const segments = normalized
      .split('/')
      .filter((part) => part !== '' && part !== '.' && part !== '..');
    const isRelative =
      !/^(?:\/|~|[a-z]+:)/i.test(normalized) &&
      !normalized.split('/').includes('..');
    const kept = isRelative ? segments : segments.slice(-1);
    return (
      redactPath(kept.join('/').replace(/^[a-z]+:/i, '')) || 'document'
    ).slice(-EXCHANGE_LIMITS.location);
  }
}

/**
 * Makes a value unique and records it. Redaction can give two documents the
 * same path, and the store would merge them into one.
 *
 * `used` maps a taken value to the next suffix to try, so a file full of equal
 * names does not make the search quadratic.
 */
export function uniqueName(value: string, used: Map<string, number>): string {
  const next = used.get(value);
  if (next === undefined) {
    used.set(value, 2);
    return value;
  }
  const dot = value.lastIndexOf('.');
  const split = dot > value.lastIndexOf('/') + 1 ? dot : value.length;
  let suffix = next;
  let candidate: string;
  do {
    candidate = `${value.slice(0, split)} (${suffix})${value.slice(split)}`;
    suffix += 1;
  } while (used.has(candidate));
  used.set(value, suffix);
  used.set(candidate, 2);
  return candidate;
}
