/**
 * Workspace containment for the path-taking read namespaces (`ptah.context`
 * and `ptah.ast`), which the MCP tools `ptah_context_enrich_file` and
 * `ptah_ast_analyze` reach.
 *
 * Both namespaces used to accept an absolute path verbatim and to join a
 * relative one against the session root with no containment check, so a tool
 * argument could name a file outside every open folder. The navigation tools
 * closed the same hole with `mcp-core/nav/nav-workspace-path.ts`; this module
 * states the rule for the namespaces, which keep their own path arguments.
 *
 * Three rules, in this order:
 *
 *  1. The allowed roots are the ones the HOST recorded: its open folders, plus
 *     the session root when that root lies inside one of them. The session root
 *     can come from the `/workspace/{root}` segment of the caller's MCP URL, so
 *     it is caller input and may never widen the set on its own. With no open
 *     folder there is no root and every path is refused, as
 *     `resolveNavCallerRoot` and `McpCallerWorkspaceResolver` already refuse
 *     one. A single-root host keeps working because its provider reports that
 *     root as an open folder.
 *  2. Containment is decided on the canonical form of both ends, so a `..`
 *     segment and a symlink that points outside are refused. The canonical form
 *     of a path that does not exist is that of its nearest existing ancestor
 *     plus the remaining segments, so a workspace under a symlinked parent
 *     (`/tmp` on macOS) still matches.
 *  3. The LEXICAL path is returned, not the canonical one, so the caller reads
 *     the file it named. Only the decision uses the canonical form. The
 *     returned path is `path.resolve`d, so it holds no `..` segment: the path
 *     that was judged and the path that is opened are the same string.
 *
 * Accepted race: the canonical form is read before the caller opens the file,
 * so a symlink swapped in between is not seen. `readContainedWorkspaceFile`
 * (`browser-file-url.ts`) closes that race by re-checking `dev` and `ino` after
 * the open; the namespaces here read through their own providers and keep the
 * check-then-open form.
 */

import { realpath as nodeRealpath } from 'node:fs/promises';
import * as path from 'node:path';
import { canonicalPathInsideRoot } from './browser-file-url';

/** The two workspace reads this guard needs from `IWorkspaceProvider`. */
export interface WorkspaceReadGuardProvider {
  /** Session root: the caller's declared root, its session, or the provider. */
  getWorkspaceRoot(): string | undefined;
  /** Folders the host itself has open. */
  getWorkspaceFolders(): string[];
}

/**
 * The roots the HOST recorded: the session-derived root (caller session, then
 * platform provider) and the open folders, with the caller-declared tier left
 * out (`getHostWorkspaceRoots`, `ptah-api-builder.service.ts`). A lane whose
 * working directory is its own git worktree is reachable this way even when
 * that worktree is not an open folder.
 */
export type HostWorkspaceRootsFn = () => readonly string[];

/** `realpath`, as a seam so a spec can drive the canonical form. */
export type RealpathFn = (target: string) => Promise<string>;

export const NO_WORKSPACE_MESSAGE = 'No workspace folder open';

/** A path that resolves outside every allowed root. Names no other path. */
export function outsideWorkspaceMessage(target: string): string {
  return `"${target}" resolves outside the workspace; only paths inside an open workspace folder can be read.`;
}

/** An absolute path (POSIX, Windows drive, or UNC), which resolves to itself. */
export function isAbsoluteFileArg(filePath: string): boolean {
  return (
    filePath.startsWith('/') ||
    /^[A-Za-z]:/.test(filePath) ||
    filePath.startsWith('\\\\')
  );
}

/**
 * The canonical form of `target`: `realpath` where the path exists, and the
 * canonical form of its nearest existing ancestor plus the remaining segments
 * where it does not.
 */
async function canonicalize(
  target: string,
  realpath: RealpathFn,
): Promise<string> {
  const resolved = path.resolve(target);
  const pending: string[] = [];
  let current = resolved;
  for (;;) {
    try {
      const real = await realpath(current);
      return pending.length === 0
        ? real
        : path.join(real, ...[...pending].reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      pending.push(path.basename(current));
      current = parent;
    }
  }
}

/** Non-empty, trimmed roots, in the order they were reported. */
function cleanRoots(reported: readonly string[] | undefined): string[] {
  return (Array.isArray(reported) ? reported : [])
    .filter((root): root is string => typeof root === 'string')
    .map((root) => root.trim())
    .filter((root) => root !== '');
}

/** Open folders of the host, or none when the provider cannot answer. */
function openFolders(provider: WorkspaceReadGuardProvider): string[] {
  try {
    return cleanRoots(provider.getWorkspaceFolders());
  } catch {
    // degradation-audit: reported — a provider that cannot list folders leaves
    // the session root as the only root, as a single-root host does.
    return [];
  }
}

/**
 * Resolve a tool-supplied path and prove it stays inside the workspace.
 *
 * @returns the lexical absolute path to read.
 * @throws when no workspace is open, or when the path resolves outside every
 * allowed root. Neither case reads the file.
 */
export async function resolveContainedReadPath(
  filePath: string,
  provider: WorkspaceReadGuardProvider,
  options: {
    readonly explicitRoot?: string;
    readonly realpath?: RealpathFn;
    readonly getHostWorkspaceRoots?: HostWorkspaceRootsFn;
  } = {},
): Promise<string> {
  const realpath = options.realpath ?? nodeRealpath;
  const target = filePath.trim();
  if (target === '') {
    throw new Error('A file path is required.');
  }
  // A NUL byte truncates the path for some readers. `validateWorkspaceGlob`
  // refuses it too; refuse it here before any root is read.
  if (target.includes('\0')) {
    throw new Error(outsideWorkspaceMessage(target.replace(/\0/g, '')));
  }

  const sessionRoot = provider.getWorkspaceRoot()?.trim() || undefined;
  const hostRecorded = cleanRoots(options.getHostWorkspaceRoots?.());
  const folders = openFolders(provider);
  // The host's own roots already hold the session-derived root and leave the
  // caller-declared tier out, so they are taken as they are. Without that
  // reader, a session root is allowed only when the host has that root open.
  // An empty folder list leaves no root, because the session root alone can be
  // the caller's own `/workspace/{root}` segment.
  const sessionRootAllowed =
    sessionRoot !== undefined &&
    canonicalPathInsideRootList(sessionRoot, folders);
  const roots =
    hostRecorded.length > 0
      ? hostRecorded
      : [
          ...folders,
          ...(sessionRootAllowed && sessionRoot !== undefined
            ? [sessionRoot]
            : []),
        ];
  const firstRoot = roots[0];
  if (firstRoot === undefined) {
    throw new Error(NO_WORKSPACE_MESSAGE);
  }

  // `explicitRoot` is a tool argument (`ptah_ast_analyze`), so it only picks
  // the base of a relative path, and only when it is itself absolute.
  // Containment still decides the answer.
  const explicitRoot = options.explicitRoot?.trim();
  const base =
    explicitRoot !== undefined &&
    explicitRoot !== '' &&
    isAbsoluteFileArg(explicitRoot)
      ? explicitRoot
      : sessionRoot || firstRoot;
  // `path.normalize` and `path.join` both collapse every `..` segment, so the
  // string returned below is the string judged for containment (rule 3).
  // `path.resolve` is not used: it would join a Windows path to the current
  // directory of a POSIX host.
  const candidate = isAbsoluteFileArg(target)
    ? path.normalize(target)
    : path.join(base, target);

  const canonicalTarget = await canonicalize(candidate, realpath);
  for (const root of roots) {
    const canonicalRoot = await canonicalize(root, realpath);
    if (canonicalPathInsideRoot(canonicalTarget, canonicalRoot)) {
      return candidate;
    }
  }
  throw new Error(outsideWorkspaceMessage(filePath.trim()));
}

/** Lexical containment of `candidate` in any of `roots`, both resolved. */
function canonicalPathInsideRootList(
  candidate: string,
  roots: readonly string[],
): boolean {
  const target = path.resolve(candidate);
  return roots.some((root) =>
    canonicalPathInsideRoot(target, path.resolve(root)),
  );
}
