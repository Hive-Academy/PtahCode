import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { RpcMethodName } from '@ptah-extension/shared';
import { CREDENTIAL_DENY_LIST } from '../handlers/file-link-root-policy';
import { currentRpcSource, type GuardSource } from './rpc-caller-context';

export const REMOTE_FILE_REFUSAL_MESSAGE =
  'This file is not available on a remote device.';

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

function segmentMatches(segment: string, entry: string): boolean {
  return (
    segment === entry ||
    (segment.startsWith(entry) &&
      CREDENTIAL_DENY_LIST.renameSuffixes.some(
        (suffix) => segment[entry.length] === suffix,
      ))
  );
}

function parseSegments(value: string): string[] | undefined {
  const normalized = value.replace(/\\/g, '/');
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

function restricted(
  value: string,
  directory = false,
  documentBoundary = 0,
): boolean {
  const segments = parseSegments(value);
  if (!segments || !segments.length) return true;
  const leaf = segments[segments.length - 1];
  const document =
    documentBoundary >= 0 &&
    documentBoundary + 1 < segments.length &&
    segments[documentBoundary] === '.ptah' &&
    ['specs', 'analysis', 'tmp'].includes(segments[documentBoundary + 1]) &&
    DOCUMENT_EXTENSIONS.has(path.posix.extname(leaf));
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
  documentBoundary = 0,
): boolean {
  if (restricted(rootRelativePath, false, documentBoundary)) return true;
  if (!rootRelativePath.includes('%')) return false;
  try {
    return restricted(
      decodeURIComponent(rootRelativePath),
      false,
      documentBoundary,
    );
  } catch {
    return true;
  }
}

function canonicalPath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved;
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
  return absolutePath.slice(rootLength).replace(/^[\\/]+/, '');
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

function rootBoundaryIndex(prefix: string | undefined): number {
  if (prefix === undefined) return -1;
  const segments = parseSegments(prefix);
  return segments ? segments.length : -1;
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
    let boundary = 0;
    if (!directory && realRoot !== undefined) {
      const prefix = path.relative(matched.folder, canonicalPath(realRoot));
      boundary = isContainedRelative(prefix) ? rootBoundaryIndex(prefix) : -1;
    }
    return directory
      ? restricted(matched.relative, true)
      : isRemoteRestrictedPath(matched.relative, boundary);
  }
  const stripped = stripPathRoot(realTarget);
  const boundary =
    !directory && realRoot !== undefined
      ? rootBoundaryIndex(stripPathRoot(realRoot))
      : -1;
  return directory
    ? restricted(stripped, true)
    : isRemoteRestrictedPath(stripped, boundary);
}

export async function resolveRemoteRegisteredRoots(
  registeredFolders: readonly string[],
  fsApi: Pick<typeof fs, 'realpath'> = fs,
): Promise<string[]> {
  const resolved = await Promise.all(
    registeredFolders.map(async (folder) => {
      try {
        return await fsApi.realpath(folder);
      } catch {
        return undefined;
      }
    }),
  );
  return resolved.filter((value): value is string => value !== undefined);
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
): Promise<string> {
  try {
    return await api.realpath(candidate);
  } catch (error) {
    if (!absent(error)) throw error;
    try {
      await api.lstat(candidate);
    } catch (statError) {
      if (!absent(statError)) throw statError;
      const parent = path.dirname(candidate);
      if (parent === candidate) throw error;
      return path.join(
        await resolveCandidate(parent, api),
        path.basename(candidate),
      );
    }
    throw error;
  }
}

export async function checkRemoteReadable(
  root: string,
  candidates: readonly string[],
  fsApi: PolicyFileSystem = fs,
  registeredFolders: readonly string[],
): Promise<{ ok: true } | { ok: false }> {
  try {
    const targets = candidates.map((candidate) => {
      const normalized = candidate.replace(/\\/g, '/');
      const relative = path.isAbsolute(normalized)
        ? path.relative(root, normalized)
        : normalized;
      return { relative, absolute: path.resolve(root, normalized) };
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

export function withoutRestrictedContent<T>(
  items: readonly T[],
  pathOf: (item: T) => string,
  strip: (item: T) => T,
): T[] {
  return items.map((item) =>
    isRemoteRestrictedPath(pathOf(item)) ? strip(item) : item,
  );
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
    return false;
  }
}
