/**
 * Workspace containment for the path-taking reads: the `ptah.context` and
 * `ptah.ast` namespaces (`ptah_context_enrich_file`, `ptah_ast_analyze`) and
 * the VS Code LSP file check through `resolveContainedReadPath`, and the
 * `ptah.files`, `ptah.json` and `ptah.search` namespaces through the root
 * checks below. The navigation tools follow the same rule through
 * `mcp-core/nav/nav-workspace-path.ts`.
 *
 * Three rules, in this order:
 *
 *  1. The allowed roots are the ones the HOST recorded. With a host-roots
 *     reader (`getHostWorkspaceRoots`) they are its open folders and the
 *     session root it recorded, even when no open folder holds that root.
 *     For a CLI lane it also holds its validated working directory, for
 *     that caller only. Without one, they are the open folders, plus the
 *     session root when that
 *     root lies inside one of them. The session root can come from the
 *     `/workspace/{root}` segment of the caller's MCP URL, so it never widens
 *     the set on its own. With no open folder there is no root
 *     and every path is refused, as `resolveNavCallerRoot` and
 *     `McpCallerWorkspaceResolver` do. A single-root host keeps working because
 *     its provider reports that root as an open folder.
 *  2. Containment is decided on the canonical form of both ends, so a path is
 *     judged by where its `..` segments and symlinks lead. The canonical form
 *     of a path that does not exist is that of its nearest existing ancestor
 *     plus the remaining segments, so a workspace under a symlinked parent
 *     (`/tmp` on macOS) still matches. Only a missing segment falls back to
 *     the parent; a link whose target is missing, or any other `realpath`
 *     error, refuses the path. A UNC or device path is resolved only when it
 *     lies lexically inside an allowed root.
 *  3. The LEXICAL path is returned, not the canonical one, so the caller reads
 *     the file it named. Only the decision uses the canonical form. The
 *     returned path is normalized, so it holds no `..` segment: the path that
 *     was judged and the path that is opened are the same string. An
 *     absolute path with a `..` segment is the exception: the file system
 *     applies `..` after a link, so the lexical form can name another file.
 *     Its canonical form is judged and returned instead. So a relative
 *     `linked/../f` is collapsed lexically, while an absolute
 *     `${root}/linked/../f` is resolved after the link. Each form reads the
 *     file it judged, so both are safe, but the same spelling can name
 *     different files depending on a leading `/`.
 *
 * A recorded root is used exactly as recorded: on POSIX `/ws ` and `/ws` are
 * different directories. Trimming only tells a blank root, which is refused.
 */

import { lstat as nodeLstat, realpath as nodeRealpath } from 'node:fs/promises';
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
 * out (`getHostWorkspaceRoots`, `ptah-api-builder.service.ts`). The session
 * root is included only for a caller that carries a session id: the workspace
 * the host recorded for that session is then an allowed root even when it is
 * not an open folder. A caller without a session id (a CLI lane URL carries
 * none) gets the open folders and the platform root, plus the working
 * directory the host bound to its own credential when it spawned the lane
 * (`getCallerSpawnRoot`). A root named in the URL or a tool argument is never
 * added.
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

/** `lstat`, as a seam beside {@link RealpathFn}. */
export type LstatFn = (target: string) => Promise<unknown>;

/** A UNC (`\\server\share`, `//server/share`) or device (`\\?\`, `\\.\`) path. */
function isNetworkOrDevicePath(target: string): boolean {
  return /^[\\/]{2}/.test(target);
}

/** The `code` of a file-system error, when it has one. */
function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/** Whether an entry exists at `target` itself, without following a link. */
async function entryExists(target: string, lstat: LstatFn): Promise<boolean> {
  try {
    await lstat(target);
    return true;
  } catch {
    // degradation-audit: optional-capability — no entry at this path, so
    // the canonical form moves on to the parent.
    return false;
  }
}

/**
 * The canonical form of `target`: `realpath` where the path exists, and the
 * canonical form of its nearest existing ancestor plus the remaining segments
 * where it does not. `undefined` when the path cannot be resolved: an entry
 * that exists but has no real path (a link whose target is missing), or a
 * `realpath` error other than a missing segment.
 */
async function canonicalize(
  target: string,
  realpath: RealpathFn,
  lstat: LstatFn,
): Promise<string | undefined> {
  // `path.resolve` collapses `..` before any link is followed. An absolute
  // path keeps its `..` segments so `realpath` applies them after the link,
  // as the file system does when the path is opened.
  const resolved = hasParentSegment(target) ? target : path.resolve(target);
  const pending: string[] = [];
  let current = resolved;
  for (;;) {
    try {
      const real = await realpath(current);
      return pending.length === 0
        ? real
        : path.join(real, ...[...pending].reverse());
    } catch (error: unknown) {
      // degradation-audit: reported — an error other than a missing segment
      // makes the caller refuse the path, so nothing is read.
      const code = errorCode(error);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return undefined;
      }
      if (await entryExists(current, lstat)) {
        return undefined;
      }
      // A missing segment is expected for a file that does not exist yet;
      // its nearest existing ancestor decides.
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      const segment = path.basename(current);
      // A `..` below a missing directory leads nowhere on the file system.
      if (segment === '..') {
        return undefined;
      }
      pending.push(segment);
      current = parent;
    }
  }
}

/** Non-blank roots, unchanged and in the order they were reported. */
function cleanRoots(reported: readonly string[] | undefined): string[] {
  return (Array.isArray(reported) ? reported : []).filter(
    (root): root is string => typeof root === 'string' && root.trim() !== '',
  );
}

/**
 * Whether `target` is an absolute local path with a `..` segment. A UNC or
 * device path is left out: it is resolved only after its lexical check.
 */
function hasParentSegment(target: string): boolean {
  return (
    path.isAbsolute(target) &&
    !isNetworkOrDevicePath(target) &&
    pathSegments(target).includes('..')
  );
}

/** Open folders of the host, or none when the provider cannot answer. */
function openFolders(provider: WorkspaceReadGuardProvider): string[] {
  try {
    return cleanRoots(provider.getWorkspaceFolders());
  } catch {
    // degradation-audit: reported — a provider that cannot list folders
    // leaves no open folder, so only host-recorded roots remain allowed.
    return [];
  }
}

/** Lexical containment of `candidate` in any of `roots`, both resolved. */
function lexicalPathInsideRootList(
  candidate: string,
  roots: readonly string[],
): boolean {
  const target = path.resolve(candidate);
  return roots.some((root) =>
    canonicalPathInsideRoot(target, path.resolve(root)),
  );
}

/**
 * Whether the canonical form of `target` lies inside the canonical form of
 * `root` (rule 2). A UNC or device `target` is resolved only when it lies
 * lexically inside `root`. False when either end cannot be resolved.
 */
export async function pathResolvesInsideRoot(
  target: string,
  root: string,
  options: { readonly realpath?: RealpathFn; readonly lstat?: LstatFn } = {},
): Promise<boolean> {
  if (
    isNetworkOrDevicePath(target) &&
    !lexicalPathInsideRootList(target, [root])
  ) {
    return false;
  }
  const insideRoot = await rootContainmentCheck(root, options);
  return insideRoot(target);
}

/**
 * {@link pathResolvesInsideRoot} bound to one `root`, for a caller that
 * judges many targets against it. The canonical form of `root` is read once,
 * here; each call of the returned check reads the canonical form of its
 * target only. A check whose root cannot be resolved answers false.
 */
export async function rootContainmentCheck(
  root: string,
  options: { readonly realpath?: RealpathFn; readonly lstat?: LstatFn } = {},
): Promise<(target: string) => Promise<boolean>> {
  const realpath = options.realpath ?? nodeRealpath;
  const lstat = options.lstat ?? nodeLstat;
  const canonicalRoot = await canonicalize(root, realpath, lstat);
  return async (target: string): Promise<boolean> => {
    if (canonicalRoot === undefined) {
      return false;
    }
    if (
      isNetworkOrDevicePath(target) &&
      !lexicalPathInsideRootList(target, [root])
    ) {
      return false;
    }
    const canonicalTarget = await canonicalize(target, realpath, lstat);
    return (
      canonicalTarget !== undefined &&
      canonicalPathInsideRoot(canonicalTarget, canonicalRoot)
    );
  };
}

/** The segments of a relative path, split on either separator. */
function pathSegments(relative: string): string[] {
  return relative.split(/[\\/]/).filter((segment) => segment !== '');
}

/**
 * Whether the canonical form of `target` lies at or below a `node_modules`
 * directory of a folder the host has open. Each open folder is canonicalised
 * before the comparison, and the `node_modules` segment must appear in the
 * target's path relative to that same folder, so a link to any other content
 * of an open folder answers false. False when `target` cannot be resolved.
 *
 * Only the files namespace (`ptah.files.read`, `readJson`, `list`) calls this,
 * for a path that names a `node_modules` segment inside the session root
 * (a git worktree links its `node_modules` to the main checkout). Every other
 * check keeps {@link pathResolvesInsideRoot}.
 */
export async function canonicalPathInOpenFolderNodeModules(
  target: string,
  provider: WorkspaceReadGuardProvider,
  options: { readonly realpath?: RealpathFn; readonly lstat?: LstatFn } = {},
): Promise<boolean> {
  const realpath = options.realpath ?? nodeRealpath;
  const lstat = options.lstat ?? nodeLstat;
  const canonicalTarget = await canonicalize(target, realpath, lstat);
  if (canonicalTarget === undefined) {
    return false;
  }
  for (const folder of openFolders(provider)) {
    const canonicalFolder = await canonicalize(folder, realpath, lstat);
    if (
      canonicalFolder !== undefined &&
      canonicalPathInsideRoot(canonicalTarget, canonicalFolder) &&
      pathSegments(path.relative(canonicalFolder, canonicalTarget)).includes(
        'node_modules',
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Resolve a tool-supplied path and confirm it stays inside the workspace.
 *
 * @returns the absolute path to read: the lexical path, or the canonical
 * (symlink-resolved) path when `filePath` is a local absolute path with a `..`
 * segment.
 * @throws when no workspace is open, or when the path resolves outside every
 * allowed root. Neither case reads the file.
 */
export async function resolveContainedReadPath(
  filePath: string,
  provider: WorkspaceReadGuardProvider,
  options: {
    readonly explicitRoot?: string;
    readonly realpath?: RealpathFn;
    readonly lstat?: LstatFn;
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

  const reportedRoot = provider.getWorkspaceRoot();
  const sessionRoot =
    reportedRoot !== undefined && reportedRoot.trim() !== ''
      ? reportedRoot
      : undefined;
  const hostRecorded = cleanRoots(options.getHostWorkspaceRoots?.());
  const folders = openFolders(provider);
  // The host's own roots already hold the session-derived root and leave the
  // caller-declared tier out, so they are taken as they are. Without that
  // reader, a session root is allowed only when the host has that root open.
  // An empty folder list leaves no root, because the session root alone can be
  // the caller's own `/workspace/{root}` segment.
  const sessionRootAllowed =
    sessionRoot !== undefined &&
    lexicalPathInsideRootList(sessionRoot, folders);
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
  // `path.normalize` and `path.join` both collapse every `..` segment. Unless
  // `physical` is set below, this string is the one judged for containment and
  // returned; a physical target is judged and returned in canonical form
  // (rule 3).
  // `path.resolve` is not used: it would join a Windows path to the current
  // directory of a POSIX host.
  const candidate = isAbsoluteFileArg(target)
    ? path.normalize(target)
    : path.join(base, target);

  // A UNC or device path is resolved only when it lies lexically inside an
  // allowed root, so only a share the host already has open is touched.
  // Local paths skip this rule: the real-path spelling of a symlinked root
  // is not lexically inside it and must still be accepted.
  if (
    (isNetworkOrDevicePath(target) || isNetworkOrDevicePath(candidate)) &&
    !lexicalPathInsideRootList(candidate, roots)
  ) {
    throw new Error(outsideWorkspaceMessage(target));
  }

  const lstat = options.lstat ?? nodeLstat;
  // An absolute path with a `..` segment is judged, and read, by where the
  // file system takes it (rule 3).
  const physical = hasParentSegment(target);
  const canonicalTarget = await canonicalize(
    physical ? target : candidate,
    realpath,
    lstat,
  );
  if (canonicalTarget === undefined) {
    // The same answer as for a target outside: a different one would tell
    // whether the outside target of a link exists.
    throw new Error(outsideWorkspaceMessage(target));
  }
  for (const root of roots) {
    const canonicalRoot = await canonicalize(root, realpath, lstat);
    if (
      canonicalRoot !== undefined &&
      canonicalPathInsideRoot(canonicalTarget, canonicalRoot)
    ) {
      return physical ? canonicalTarget : candidate;
    }
  }
  throw new Error(outsideWorkspaceMessage(target));
}
