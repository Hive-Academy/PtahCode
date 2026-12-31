import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { RpcMethodName } from '@ptah-extension/shared';
import { CREDENTIAL_DENY_LIST } from '../handlers/file-link-root-policy';
import { currentRpcSource, type GuardSource } from './rpc-caller-context';

export const REMOTE_FILE_REFUSAL_MESSAGE =
  'This file is not available on a remote device.';

export const REMOTE_FOLDER_REFUSAL_MESSAGE =
  'This folder is not available on a remote device.';

export const REMOTE_OPEN_WORKTREE_REFUSAL_MESSAGE =
  'This worktree is open on the desktop app. Close it there, then remove it.';

export const REMOTE_GUARDED_CONTENT_METHODS = [
  'file:viewContent',
  'file:viewBinary',
  'git:diffFile',
  'git:showFile',
  'git:reviewFile',
  'tasks:readFolderMarkdown',
  'tasks:getArtifact',
  'tasks:hygieneDiff',
  'tasks:hygienePlan',
  'quality:getAssessment',
  'outputStyle:get',
  'outputStyle:list',
  'outputStyle:activate',
  'outputStyle:diagnose',
] as const satisfies readonly RpcMethodName[];

export function isRemoteCaller(source?: GuardSource): boolean {
  try {
    const kind = (source ?? currentRpcSource()).kind;
    return kind !== 'desktop' && kind !== 'internal';
  } catch {
    // degradation-audit: reported - an unknown caller kind is treated as
    // remote, so the caller applies the policy and its fixed refusal.
    return true;
  }
}

const DOCUMENT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.html',
  '.htm',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.pdf',
  '.mp4',
  '.webm',
  '.mp3',
  '.wav',
  '.ogg',
]);

/**
 * Generated task documents below the opened root that stay restricted. The
 * registry holds the title of every task, also of one whose own document is
 * refused. Remote task lists come from the `tasks:*` methods.
 */
const GENERATED_TASK_DOCUMENTS = new Set(['.ptah/specs/registry.md']);

function segmentMatches(segment: string, entry: string): boolean {
  return (
    segment === entry ||
    (segment.startsWith(entry) &&
      CREDENTIAL_DENY_LIST.renameSuffixes.some(
        (suffix) => segment[entry.length] === suffix,
      ))
  );
}

/**
 * How a backslash is read. It always separates on Windows. Elsewhere it is an
 * ordinary character of a name, but a listed name must not pass because of it,
 * so a path is refused when either reading is listed.
 */
type BackslashReading = 'separator' | 'character';

function backslashReadings(): readonly BackslashReading[] {
  return process.platform === 'win32'
    ? ['separator']
    : ['separator', 'character'];
}

function parseSegments(
  value: string,
  reading: BackslashReading,
): string[] | undefined {
  const normalized =
    reading === 'separator' ? value.replace(/\\/g, '/') : value;
  if (normalized.startsWith('/') || /^[a-z]:/i.test(normalized))
    return undefined;
  const segments: string[] = [];
  for (const raw of normalized.split('/')) {
    if (!raw || raw === '.') continue;
    if (raw === '..') {
      if (!segments.length) return undefined;
      segments.pop();
      continue;
    }
    const segment = raw
      .replace(/[. ]+$/g, '')
      .toUpperCase()
      .toLowerCase();
    if (!segment || segment.includes(':')) return undefined;
    segments.push(segment);
  }
  return segments;
}

/**
 * `documentRoot` is the part of `value` that leads to the opened root, where
 * the task documents are readable; null when there is no such root.
 */
function restricted(
  value: string,
  directory = false,
  documentRoot: string | null = '',
): boolean {
  return backslashReadings().some((reading) =>
    restrictedIn(reading, value, directory, documentRoot),
  );
}

function restrictedIn(
  reading: BackslashReading,
  value: string,
  directory: boolean,
  documentRoot: string | null,
): boolean {
  const segments = parseSegments(value, reading);
  if (!segments || !segments.length) return true;
  const documentBoundary =
    documentRoot === null
      ? -1
      : (parseSegments(documentRoot, reading)?.length ?? -1);
  const leaf = segments[segments.length - 1];
  const document =
    documentBoundary >= 0 &&
    documentBoundary + 1 < segments.length &&
    segments[documentBoundary] === '.ptah' &&
    ['specs', 'analysis', 'tmp'].includes(segments[documentBoundary + 1]) &&
    DOCUMENT_EXTENSIONS.has(path.posix.extname(leaf)) &&
    !GENERATED_TASK_DOCUMENTS.has(segments.slice(documentBoundary).join('/'));
  for (const { value: entry } of CREDENTIAL_DENY_LIST.directories) {
    const run = entry.toLowerCase().split('/');
    for (let start = 0; start + run.length <= segments.length; start++) {
      if (
        !directory &&
        entry === '.ptah' &&
        start === documentBoundary &&
        document
      )
        continue;
      if (
        run.every((part, offset) =>
          !directory && start + offset === segments.length - 1
            ? segments[start + offset] === part
            : segmentMatches(segments[start + offset], part),
        )
      )
        return true;
    }
  }
  if (directory) return false;
  for (const { value: entry } of CREDENTIAL_DENY_LIST.files) {
    const run = entry.toLowerCase().split('/');
    const start = segments.length - run.length;
    if (
      start >= 0 &&
      run.every((part, i) => segmentMatches(segments[start + i], part))
    )
      return true;
  }
  return CREDENTIAL_DENY_LIST.basenames.some(({ value: pattern }) =>
    pattern.test(leaf),
  );
}

export function isCanonicalRepoRelativePath(
  value: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!value) return false;
  const normalized = platform === 'win32' ? value.replace(/\\/g, '/') : value;
  if (normalized.startsWith('/') || normalized.endsWith('/')) return false;
  return normalized
    .split('/')
    .every(
      (segment) => segment.length > 0 && segment !== '.' && segment !== '..',
    );
}

export function isRemoteRestrictedPath(
  rootRelativePath: string,
  documentRoot: string | null = '',
): boolean {
  if (restricted(rootRelativePath, false, documentRoot)) return true;
  if (!rootRelativePath.includes('%')) return false;
  try {
    return restricted(
      decodeURIComponent(rootRelativePath),
      false,
      documentRoot,
    );
  } catch {
    // degradation-audit: reported - a path that does not decode counts as
    // restricted; the caller applies the fixed remote refusal or redaction.
    return true;
  }
}

/**
 * Comparison form of a path for containment, with the same case rule as
 * `isPathWithinRoots`: only Windows folds case. A macOS volume can be
 * case-sensitive, and a resolved macOS path already has its on-disk case.
 * Listed names are matched without regard to case in `restricted`.
 */
function canonicalPath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isContainedRelative(relative: string): boolean {
  return (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function stripPathRoot(absolutePath: string): string {
  const rootLength = path.parse(absolutePath).root.length;
  return absolutePath
    .slice(rootLength)
    .replace(process.platform === 'win32' ? /^[\\/]+/ : /^\/+/, '');
}

function relativeToRegisteredRoot(
  realTarget: string,
  realRegisteredFolders: readonly string[],
): { relative: string; folder: string } | undefined {
  const canonicalTarget = canonicalPath(realTarget);
  let bestLength = -1;
  let bestMatch: { relative: string; folder: string } | undefined;
  for (const folder of realRegisteredFolders) {
    const canonicalFolder = canonicalPath(folder);
    const relative = path.relative(canonicalFolder, canonicalTarget);
    if (isContainedRelative(relative) && canonicalFolder.length > bestLength) {
      bestLength = canonicalFolder.length;
      bestMatch = { relative, folder: canonicalFolder };
    }
  }
  return bestMatch;
}

function isRestrictedRealTarget(
  realTarget: string,
  realRegisteredFolders: readonly string[],
  directory: boolean,
  realRoot?: string,
): boolean {
  const matched = relativeToRegisteredRoot(realTarget, realRegisteredFolders);
  if (matched !== undefined) {
    if (directory && matched.relative === '') return false;
    let documentRoot: string | null = '';
    if (!directory && realRoot !== undefined) {
      const prefix = path.relative(matched.folder, canonicalPath(realRoot));
      documentRoot = isContainedRelative(prefix) ? prefix : null;
    }
    return directory
      ? restricted(matched.relative, true)
      : isRemoteRestrictedPath(matched.relative, documentRoot);
  }
  const stripped = stripPathRoot(realTarget);
  const documentRoot =
    !directory && realRoot !== undefined ? stripPathRoot(realRoot) : null;
  return directory
    ? restricted(stripped, true)
    : isRemoteRestrictedPath(stripped, documentRoot);
}

export async function resolveRemoteRegisteredRoots(
  registeredFolders: readonly string[],
  fsApi: Pick<typeof fs, 'realpath'> = fs,
): Promise<string[]> {
  // An open folder whose real path cannot be resolved is left out, so paths
  // below it are judged on their full real path.
  const resolved = await Promise.allSettled(
    registeredFolders.map(async (folder) => fsApi.realpath(folder)),
  );
  return resolved.flatMap((result) =>
    result.status === 'fulfilled' ? [result.value] : [],
  );
}

export function checkRemoteOpenedFile(
  realTarget: string,
  realRoot: string,
  realRegisteredFolders: readonly string[] = [],
): boolean {
  const relativeToRoot = path.relative(
    canonicalPath(realRoot),
    canonicalPath(realTarget),
  );
  if (!relativeToRoot || !isContainedRelative(relativeToRoot)) {
    return false;
  }
  return !isRestrictedRealTarget(
    realTarget,
    realRegisteredFolders,
    false,
    realRoot,
  );
}

type PolicyFileSystem = Pick<typeof fs, 'realpath' | 'lstat'>;
function absent(error: unknown): boolean {
  return ['ENOENT', 'ENOTDIR'].includes(
    (error as NodeJS.ErrnoException)?.code ?? '',
  );
}

async function resolveCandidate(
  candidate: string,
  api: PolicyFileSystem,
  leaf = true,
): Promise<string> {
  let resolved: string;
  try {
    resolved = await api.realpath(candidate);
  } catch (error) {
    if (!absent(error)) throw error;
    try {
      await api.lstat(candidate);
    } catch (statError) {
      if (!absent(statError)) throw statError;
      const parent = path.dirname(candidate);
      if (parent === candidate) throw error;
      return path.join(
        await resolveCandidate(parent, api, false),
        path.basename(candidate),
      );
    }
    throw error;
  }
  // A resolved file must exist with one link; any lstat failure refuses.
  if (leaf) {
    const stat = await api.lstat(resolved);
    if (stat.isFile() && stat.nlink > 1) {
      throw new Error(REMOTE_FILE_REFUSAL_MESSAGE);
    }
  }
  return resolved;
}

export async function checkRemoteReadable(
  root: string,
  candidates: readonly string[],
  fsApi: PolicyFileSystem = fs,
  registeredFolders: readonly string[],
): Promise<{ ok: true } | { ok: false }> {
  try {
    const targets = candidates.map((candidate) => {
      const normalized =
        process.platform === 'win32'
          ? candidate.replace(/\\/g, '/')
          : candidate;
      const relative = path.isAbsolute(normalized)
        ? path.relative(root, normalized)
        : normalized;
      return {
        relative,
        absolute: path.resolve(root, normalized),
      };
    });
    if (targets.some((target) => isRemoteRestrictedPath(target.relative)))
      return { ok: false };
    const [realRoot, realRegistered] = await Promise.all([
      fsApi.realpath(root),
      resolveRemoteRegisteredRoots(registeredFolders, fsApi),
    ]);
    for (const target of targets) {
      if (
        !checkRemoteOpenedFile(
          await resolveCandidate(target.absolute, fsApi),
          realRoot,
          realRegistered,
        )
      )
        return { ok: false };
    }
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export async function checkRemoteRoot(
  root: string,
  registeredFolders: readonly string[],
  fsApi: Pick<typeof fs, 'realpath'> = fs,
): Promise<boolean> {
  try {
    const realRoot = await fsApi.realpath(root);
    if (
      registeredFolders.some(
        (folder) => canonicalPath(folder) === canonicalPath(root),
      )
    )
      return true;
    const realRegistered = await resolveRemoteRegisteredRoots(
      registeredFolders,
      fsApi,
    );
    return !isRestrictedRealTarget(realRoot, realRegistered, true);
  } catch {
    // degradation-audit: reported - a root that cannot be resolved is
    // refused; the caller returns the fixed remote refusal message.
    return false;
  }
}

/**
 * Whether a folder ends where a listed entry of two or more names begins, for
 * example `.config` of `.config/gh`. Files below such a root would lose the
 * first names of the entry and pass as ordinary files.
 */
function endsInsideListedEntry(realFolder: string): boolean {
  const entries = [
    ...CREDENTIAL_DENY_LIST.directories,
    ...CREDENTIAL_DENY_LIST.files,
  ].map(({ value }) => value.toLowerCase().split('/'));
  return backslashReadings().some((reading) => {
    const segments = parseSegments(stripPathRoot(realFolder), reading) ?? [];
    return entries.some((entry) =>
      entry.slice(1).some((_, index) => {
        const start = entry.slice(0, index + 1);
        const tail = segments.slice(-start.length);
        return (
          tail.length === start.length &&
          tail.every((segment, i) => segmentMatches(segment, start[i]))
        );
      }),
    );
  });
}

/**
 * Whether a folder must not become a new root for a remote caller. File checks
 * run on the path below an open folder, so a restricted folder that opens as a
 * root would hide its own name from them. A folder that does not exist yet is
 * judged from its nearest existing parent. A folder that is open already is
 * not restricted.
 */
export async function isRemoteRestrictedRoot(
  folder: string,
  registeredFolders: readonly string[],
  fsApi: PolicyFileSystem = fs,
): Promise<boolean> {
  try {
    const [realFolder, realRegistered] = await Promise.all([
      resolveCandidate(path.resolve(folder), fsApi, false),
      resolveRemoteRegisteredRoots(registeredFolders, fsApi),
    ]);
    if (
      realRegistered.some(
        (open) => canonicalPath(open) === canonicalPath(realFolder),
      )
    )
      return false;
    return (
      isRestrictedRealTarget(realFolder, realRegistered, true) ||
      endsInsideListedEntry(realFolder)
    );
  } catch {
    // degradation-audit: reported - a folder that cannot be resolved counts
    // as restricted; the caller returns the fixed remote refusal message.
    return true;
  }
}

/** The real path, or the name below the nearest parent that resolves. */
async function resolveOrName(
  folder: string,
  api: PolicyFileSystem,
): Promise<string> {
  return resolveCandidate(folder, api, false).catch(async () => {
    const parent = path.dirname(folder);
    return parent === folder
      ? folder
      : path.join(await resolveOrName(parent, api), path.basename(folder));
  });
}

/**
 * Whether a folder that the desktop has open is this folder or lies below it.
 * A remote caller must not remove such a folder. The folder list of a device
 * can be out of date, so the host decides. An open folder that is missing on
 * disk is judged from its nearest existing parent. An open folder that cannot
 * be resolved is judged by its name, as given and below its nearest parent that
 * resolves, so it does not block the removal of other folders. A folder to
 * remove that cannot be resolved counts as open.
 */
export async function containsOpenFolder(
  folder: string,
  registeredFolders: readonly string[],
  fsApi: PolicyFileSystem = fs,
): Promise<boolean> {
  const named = path.resolve(folder);
  try {
    const [realFolder, openFolders] = await Promise.all([
      resolveCandidate(named, fsApi, false),
      Promise.all(
        registeredFolders.map(async (open) => {
          const openNamed = path.resolve(open);
          return [openNamed, await resolveOrName(openNamed, fsApi)];
        }),
      ),
    ]);
    return openFolders
      .flat()
      .some((open) =>
        [realFolder, named].some((target) =>
          isContainedRelative(
            path.relative(canonicalPath(target), canonicalPath(open)),
          ),
        ),
      );
  } catch {
    // degradation-audit: reported - the caller returns the fixed refusal
    // message for an open worktree.
    return true;
  }
}
