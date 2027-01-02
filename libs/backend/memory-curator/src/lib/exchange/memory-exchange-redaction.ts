/**
 * The redaction rules of the memory section.
 *
 * The exporter applies them so nothing private leaves the machine. The
 * importer applies them again, because a file is untrusted and may not come
 * from our exporter.
 */
import { homedir } from 'node:os';
import { redactSecrets } from '@ptah-extension/shared';
import type { MemoryExportItem } from './memory-exchange-format';

const PATH_MARKER = '[path]';
const PATH_TAIL = '[^\\s"\'`<>|,;)\\]}]*';

/**
 * Absolute paths that no caller told us about, for example of another project.
 * Only shapes that name a local place: a generic rule for a leading `/` would
 * also replace a route such as `/api/users`. The POSIX rule is case-sensitive
 * for the same reason (`/Users/x` is a folder, `/users/x` is a route).
 */
const LOCAL_PATHS: readonly RegExp[] = [
  new RegExp(`\\b(?:file|vscode(?:-[a-z]+)*):\\/\\/${PATH_TAIL}`, 'gi'),
  new RegExp(
    `(?<![A-Za-z0-9])[A-Za-z]:[\\\\/]+(?=[^\\s\\\\/])${PATH_TAIL}`,
    'g',
  ),
  new RegExp(`\\\\\\\\[\\w.$-]{2,}\\\\${PATH_TAIL}`, 'g'),
  new RegExp(
    `(?<![\\w.\\]~-])\\/(?:(?:[a-z]\\/)?(?:home|Users)|root|mnt|media|Volumes|opt|srv|var|tmp|private)\\/${PATH_TAIL}`,
    'g',
  ),
];

/**
 * Without control characters, except tab and line breaks. A JSON file can carry
 * them as escapes.
 */
function stripControlCharacters(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

/**
 * A root exactly as given, and trimmed. A folder name can end in a space, and
 * text can still name the folder without it.
 */
function rootForms(root: string): readonly string[] {
  return [root, root.trim()].map((form) => form.replace(/[\\/]+$/, ''));
}

/** A root that names a real place. A bare `/` or `C:` would match everything. */
function isKnownRoot(root: string): boolean {
  return /^(?:[\\/]{1,2}[^\\/]|[a-z]:[\\/][^\\/])/i.test(root);
}

/** The ways one root can be written: both slashes, escaped, or in a URL. */
function spellingsOf(root: string): readonly string[] {
  const forward = root.replaceAll('\\', '/');
  const backward = root.replaceAll('/', '\\');
  return [
    forward,
    backward,
    backward.replaceAll('\\', '\\\\'),
    encodeURI(forward),
  ];
}

function rootMatcher(roots: readonly string[]): RegExp | null {
  const spellings = new Set(roots.flatMap(spellingsOf));
  if (spellings.size === 0) return null;
  // Longest first, so a project inside the home folder goes as a whole.
  const alternatives = [...spellings]
    .sort((a, b) => b.length - a.length)
    .map((spelling) => {
      const literal = spelling.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // `/app` must not match inside the relative path `src/app`.
      return /^[\\/][^\\/]+$/.test(spelling)
        ? `(?<![\\w.-])${literal}`
        : literal;
    });
  // Case-insensitive because Windows and macOS paths are.
  return new RegExp(alternatives.join('|'), 'gi');
}

export class MemoryExchangeRedactor {
  private readonly roots: RegExp | null;
  private readonly workspaceRoot: string | null;

  /** The home folder is always a known root, whatever the caller passes. */
  constructor(
    workspaceRoot: string | null = null,
    extraLocalRoots: readonly string[] = [],
  ) {
    const root = rootForms(workspaceRoot ?? '').find(isKnownRoot);
    this.workspaceRoot = root?.replaceAll('\\', '/') ?? null;
    this.roots = rootMatcher(
      [workspaceRoot ?? '', ...extraLocalRoots, homedir()]
        .flatMap(rootForms)
        .filter(isKnownRoot),
    );
  }

  private withoutLocalPaths(value: string): string {
    let result = this.roots ? value.replace(this.roots, PATH_MARKER) : value;
    for (const pattern of LOCAL_PATHS) {
      result = result.replace(pattern, PATH_MARKER);
    }
    return result;
  }

  /**
   * Control characters go first: one inside a path or a credential would hide
   * it. Then paths: a partly redacted path would no longer match its root.
   */
  text(value: string): string {
    return redactSecrets(this.withoutLocalPaths(stripControlCharacters(value)));
  }

  nullableText(value: string | null): string | null {
    return value === null ? null : this.text(value);
  }

  /** Repository-relative paths only; any other path is dropped. */
  files(files: readonly string[]): string[] {
    const kept = files.flatMap((file) => this.file(file) ?? []);
    return [...new Set(kept)];
  }

  private file(file: string): string | null {
    const path = this.toRelative(
      stripControlCharacters(file).trim().replaceAll('\\', '/'),
    );
    if (path === null) return null;
    // Per segment: over a whole path the matcher takes `/` as a base64
    // character and could replace an ordinary path.
    const redacted = path
      .split('/')
      .filter((segment) => segment !== '' && segment !== '.')
      .map(redactSecrets)
      .join('/');
    return this.withoutLocalPaths(redacted) || null;
  }

  private toRelative(path: string): string | null {
    if (path.split('/').includes('..')) return null;
    const root = this.workspaceRoot;
    if (root !== null) {
      const head = path.slice(0, root.length + 1);
      const prefix = `${root}/`;
      const isInside = /^[a-z]:/i.test(root)
        ? head.toLowerCase() === prefix.toLowerCase()
        : head === prefix;
      if (isInside) return path.slice(prefix.length);
    }
    return /^(?:\/|~|[a-z][a-z0-9+.-]*:)/i.test(path) ? null : path;
  }

  item(item: MemoryExportItem): MemoryExportItem {
    return {
      ...item,
      subject: this.nullableText(item.subject),
      content: this.text(item.content),
      chunks: item.chunks.map((c) => ({ ord: c.ord, text: this.text(c.text) })),
      request: this.nullableText(item.request),
      investigated: this.nullableText(item.investigated),
      learned: this.nullableText(item.learned),
      completed: this.nullableText(item.completed),
      nextSteps: this.nullableText(item.nextSteps),
      concepts: item.concepts.map((concept) => this.text(concept)),
      files: this.files(item.files),
    };
  }
}
