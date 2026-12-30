/**
 * Keeps workflow artifacts (task specs, reports, analysis) out of the review input.
 * The patterns are repository-relative globs from the review base config; `**` crosses
 * path segments, `*` and `?` stay inside one segment.
 */

const REGEX_SPECIALS = /[.+^${}()|[\]\\]/g;

function escapeSegment(segment: string): string {
  let source = '';
  for (const char of segment) {
    if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char.replace(REGEX_SPECIALS, '\\$&');
  }
  return source;
}

export function pathGlobToRegExp(glob: string): RegExp {
  const segments = glob.split('/');
  let source = '^';
  segments.forEach((segment, index) => {
    const last = index === segments.length - 1;
    if (segment === '**') {
      // A middle `**` matches zero or more whole segments; a trailing one matches the rest.
      source += last ? '.*' : '(?:[^/]+/)*';
    } else {
      source += escapeSegment(segment);
      if (!last) source += '/';
    }
  });
  return new RegExp(`${source}$`);
}

export function pathMatchesGlob(path: string, glob: string): boolean {
  return pathGlobToRegExp(glob).test(path);
}

/** Compiles globs once, bounded to the two workflow directories; an empty list opts out. */
export function createPathGlobMatcher(
  globs: readonly string[],
): (path: string) => boolean {
  const matchers = globs.map(pathGlobToRegExp);
  return (path) =>
    /^(?:\.ptah\/specs|\.ptah\/analysis)\/.+/.test(path) &&
    !path.split('/').some((segment) => segment === '..' || segment === '.') &&
    matchers.some((matcher) => matcher.test(path));
}

export interface WorkflowArtifactPartition {
  keptPaths: string[];
  excludedPaths: string[];
}

/** Splits repository-relative paths into the ones to review and the workflow artifacts to skip. */
export function partitionWorkflowArtifactPaths(
  paths: readonly string[],
  globs: readonly string[],
): WorkflowArtifactPartition {
  const isExcluded = createPathGlobMatcher(globs);
  const keptPaths: string[] = [];
  const excludedPaths: string[] = [];
  for (const path of paths) {
    (isExcluded(path) ? excludedPaths : keptPaths).push(path);
  }
  return { keptPaths, excludedPaths };
}

/**
 * Drops the sections of a unified diff whose target path is excluded. Section headers
 * (`diff --git a/... b/...`) are the only lines that start with `diff --git `; content
 * lines carry a ` `, `+` or `-` prefix.
 */
export function filterDiffByExcludedPaths(
  patch: string,
  excludedPaths: ReadonlySet<string>,
): string {
  if (excludedPaths.size === 0 || patch === '') return patch;
  const kept: string[] = [];
  let keep = true;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      // Retain unknown headers and renames from reviewable source into an excluded directory.
      keep =
        !header ||
        !excludedPaths.has(header[1]) ||
        !excludedPaths.has(header[2]);
    }
    if (keep) kept.push(line);
  }
  return kept.join('\n');
}
