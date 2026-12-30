import * as nodePath from 'node:path';
import { realpath } from 'node:fs/promises';

/**
 * Parameter keys that select a workspace or a root on the host. They are
 * checked at the top level of `params` and inside each plain object directly
 * below it (`params.options.cwd`). Arrays and deeper levels are not walked.
 */
export const REMOTE_WORKSPACE_PARAM_KEYS = [
  'workspacePath',
  'workspaceRoot',
  'cwd',
  'projectPath',
  'projectRoot',
  'rootPath',
  'repoRoot',
  'worktreePath',
] as const;

/**
 * Checked at the top level only: `root` is too generic one level down (a
 * plugin override records a harness `root` that is not a workspace).
 */
const TOP_LEVEL_ONLY_KEYS = ['root'] as const;

/** `workspace:switch` names its target as `path`; it must be a registered workspace. */
const SWITCH_METHOD = 'workspace:switch';
const INDEXING_WRITE_METHODS = new Set([
  'indexing:start',
  'indexing:resume',
  'indexing:setPipelineEnabled',
  'indexing:dismissStale',
  'indexing:acknowledgeDisclosure',
]);

export interface AdmissionDeps {
  platform: NodeJS.Platform;
  realpath(target: string): Promise<string>;
}

const nodeDeps: AdmissionDeps = { platform: process.platform, realpath };

export type AdmissionVerdict =
  /**
   * `switchPath`: for a remote `workspace:switch`, the registered folder
   * exactly as the desktop registered it. The caller dispatches with this
   * spelling, never the caller's alias.
   */
  | { allow: true; switchPath?: string; indexingRoot?: string }
  | { allow: false; reason: 'outside-workspace' | 'unregistered-switch' };

export interface AdmissionRequest {
  method: string;
  params: unknown;
  source: { kind: string };
  /** Read only when the call carries a workspace parameter. */
  registeredRoots: () => readonly string[];
}

interface Candidate {
  value: unknown;
  exact: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function own(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function collectCandidates(method: string, params: unknown): Candidate[] {
  if (!isPlainObject(params)) return [];
  const found: Candidate[] = [];
  const take = (obj: Record<string, unknown>, keys: readonly string[]) => {
    for (const key of keys)
      if (own(obj, key))
        found.push({
          value: obj[key],
          exact:
            INDEXING_WRITE_METHODS.has(method) &&
            obj === params &&
            key === 'workspaceRoot',
        });
  };
  take(params, REMOTE_WORKSPACE_PARAM_KEYS);
  take(params, TOP_LEVEL_ONLY_KEYS);
  if (method === SWITCH_METHOD && own(params, 'path'))
    found.push({ value: params['path'], exact: true });
  for (const value of Object.values(params))
    if (isPlainObject(value)) take(value, REMOTE_WORKSPACE_PARAM_KEYS);
  return found;
}

function pathApi(platform: NodeJS.Platform) {
  return platform === 'win32' ? nodePath.win32 : nodePath.posix;
}

/** Structural check: Node fs errors may come from another realm, so no `instanceof`. */
function isMissing(error: unknown): boolean {
  if (error === null || typeof error !== 'object' || !('code' in error))
    return false;
  return error.code === 'ENOENT' || error.code === 'ENOTDIR';
}

/**
 * Symlink-free form of `target`, split into the canonical path of its nearest
 * existing ancestor (`existing`) and the missing names below it (`tail`). The
 * tail is not canonical, so containment is decided by `existing` alone and an
 * exact match requires an empty tail. `null` refuses the value.
 */
interface CanonicalPath {
  existing: string;
  tail: readonly string[];
}

async function canonical(
  target: string,
  deps: AdmissionDeps,
): Promise<CanonicalPath | null> {
  const api = pathApi(deps.platform);
  if (!api.isAbsolute(target)) return null;
  let current = api.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      return {
        existing: comparable(await deps.realpath(current), deps.platform),
        tail,
      };
    } catch (error) {
      // degradation-audit: reported - null refuses the call with REMOTE_FORBIDDEN.
      // Only "does not exist" walks up to the parent; any other failure
      // (permissions, loops) refuses the value instead of trusting it.
      if (!isMissing(error)) return null;
      const parent = api.dirname(current);
      // Not even the filesystem root exists: nothing canonical to compare.
      if (parent === current) return null;
      tail.unshift(api.basename(current));
      current = parent;
    }
  }
}

/**
 * The native realpath already returns the on-disk spelling, so names are
 * compared exactly, also on Windows, where a directory can be case-sensitive.
 * Only the drive letter's case and the separators are normalised there.
 */
function comparable(value: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return value;
  const slashes = value.replace(/\//g, '\\');
  return /^[a-z]:/.test(slashes)
    ? slashes[0].toUpperCase() + slashes.slice(1)
    : slashes;
}

function isInside(
  root: string,
  candidate: string,
  platform: NodeJS.Platform,
): boolean {
  const api = pathApi(platform);
  if (candidate === root) return true;
  const prefix = root.endsWith(api.sep) ? root : root + api.sep;
  return candidate.startsWith(prefix);
}

interface RegisteredRoot {
  registered: string;
  canonical: string;
}

/**
 * Admits a remote RPC call only when every workspace-selecting parameter
 * resolves inside a workspace folder already registered on the host. Desktop
 * and display callers are not checked. A remote `workspace:switch` must name
 * an existing registered workspace; the verdict carries that folder's
 * registered spelling, so a remote caller never registers a new one.
 */
export async function admitRemoteWorkspaceParams(
  request: AdmissionRequest,
  deps: AdmissionDeps = nodeDeps,
): Promise<AdmissionVerdict> {
  if (request.source.kind !== 'remote') return { allow: true };
  const isSwitch = request.method === SWITCH_METHOD;
  const isIndexingWrite = INDEXING_WRITE_METHODS.has(request.method);
  if (
    isIndexingWrite &&
    !(isPlainObject(request.params) && own(request.params, 'workspaceRoot'))
  )
    return { allow: false, reason: 'outside-workspace' };
  const switchRefusal = {
    allow: false,
    reason: 'unregistered-switch',
  } as const;
  if (
    isSwitch &&
    !(isPlainObject(request.params) && own(request.params, 'path'))
  )
    return switchRefusal;
  const candidates = collectCandidates(request.method, request.params);
  if (candidates.length === 0) return { allow: true };
  let roots: RegisteredRoot[] | null = null;
  let switchPath: string | undefined;
  let indexingRoot: string | undefined;
  for (const { value, exact } of candidates) {
    if (!exact && (value === undefined || value === null || value === ''))
      continue;
    const refusal =
      exact && isSwitch
        ? switchRefusal
        : ({ allow: false, reason: 'outside-workspace' } as const);
    if (typeof value !== 'string' || value === '') return refusal;
    const target = await canonical(value, deps);
    if (target === null) return refusal;
    roots ??= await canonicalRoots(request.registeredRoots(), deps);
    if (exact) {
      const matches =
        target.tail.length === 0
          ? roots.filter((root) => root.canonical === target.existing)
          : [];
      // Two registrations can share one canonical folder. Prefer the exact
      // spelling the caller sent; an alias that matches several is refused.
      const match =
        matches.find((root) => root.registered === value) ??
        (matches.length === 1 ? matches[0] : undefined);
      if (!match) return refusal;
      if (isSwitch) switchPath = match.registered;
      else indexingRoot = match.registered;
    } else if (
      !roots.some((root) =>
        isInside(root.canonical, target.existing, deps.platform),
      )
    )
      return refusal;
  }
  if (indexingRoot !== undefined) return { allow: true, indexingRoot };
  return switchPath === undefined
    ? { allow: true }
    : { allow: true, switchPath };
}

/** Registered folders that exist; a missing folder admits nothing. */
async function canonicalRoots(
  roots: readonly string[],
  deps: AdmissionDeps,
): Promise<RegisteredRoot[]> {
  const resolved = await Promise.all(
    roots.map(async (registered) => {
      const root = await canonical(registered, deps);
      return root && root.tail.length === 0
        ? { registered, canonical: root.existing }
        : null;
    }),
  );
  return resolved.filter((root): root is RegisteredRoot => root !== null);
}
