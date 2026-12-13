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

export interface AdmissionDeps {
  platform: NodeJS.Platform;
  realpath(target: string): Promise<string>;
}

const nodeDeps: AdmissionDeps = { platform: process.platform, realpath };

export type AdmissionVerdict =
  | { allow: true }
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
      if (own(obj, key)) found.push({ value: obj[key], exact: false });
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
 * Absolute, symlink-free form of `target`. A path that does not exist yet is
 * resolved through its nearest existing ancestor, so a link inside the
 * workspace cannot point a new path outside it. `null` refuses the value.
 */
async function canonical(
  target: string,
  deps: AdmissionDeps,
): Promise<string | null> {
  const api = pathApi(deps.platform);
  if (!api.isAbsolute(target)) return null;
  let current = api.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      return api.join(await deps.realpath(current), ...tail);
    } catch (error) {
      // degradation-audit: reported - null refuses the call with REMOTE_FORBIDDEN.
      // Only "does not exist" walks up to the parent; any other failure
      // (permissions, loops) refuses the value instead of trusting it.
      if (!isMissing(error)) return null;
      const parent = api.dirname(current);
      if (parent === current) return api.join(current, ...tail);
      tail.unshift(api.basename(current));
      current = parent;
    }
  }
}

function comparable(value: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? value.toLowerCase() : value;
}

function isInside(
  root: string,
  candidate: string,
  platform: NodeJS.Platform,
): boolean {
  const api = pathApi(platform);
  const rel = api.relative(
    comparable(root, platform),
    comparable(candidate, platform),
  );
  if (rel === '') return true;
  return (
    rel !== '..' && !rel.startsWith(`..${api.sep}`) && !api.isAbsolute(rel)
  );
}

/**
 * Admits a remote RPC call only when every workspace-selecting parameter
 * resolves inside a workspace folder already registered on the host. Desktop
 * and display callers are not checked. A remote `workspace:switch` must name a
 * registered workspace exactly, so a remote caller never registers a new one.
 */
export async function admitRemoteWorkspaceParams(
  request: AdmissionRequest,
  deps: AdmissionDeps = nodeDeps,
): Promise<AdmissionVerdict> {
  if (request.source.kind !== 'remote') return { allow: true };
  const candidates = collectCandidates(request.method, request.params);
  if (candidates.length === 0) return { allow: true };
  let roots: string[] | null = null;
  for (const { value, exact } of candidates) {
    if (value === undefined || value === null || value === '') continue;
    const refusal = exact
      ? ({ allow: false, reason: 'unregistered-switch' } as const)
      : ({ allow: false, reason: 'outside-workspace' } as const);
    if (typeof value !== 'string') return refusal;
    const target = await canonical(value, deps);
    if (target === null) return refusal;
    roots ??= await canonicalRoots(request.registeredRoots(), deps);
    const admitted = roots.some((root) =>
      exact
        ? comparable(root, deps.platform) === comparable(target, deps.platform)
        : isInside(root, target, deps.platform),
    );
    if (!admitted) return refusal;
  }
  return { allow: true };
}

async function canonicalRoots(
  roots: readonly string[],
  deps: AdmissionDeps,
): Promise<string[]> {
  const resolved = await Promise.all(
    roots.map((root) => canonical(root, deps)),
  );
  return resolved.filter((root): root is string => root !== null);
}
