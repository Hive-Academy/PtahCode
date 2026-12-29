/**
 * Pending skill draft store & source writer for agent-created skills.
 *
 * Agent calls to `ptah_harness_create_skill` / `ptah.harness.createSkill` do NOT
 * write SKILL.md directly. Instead they save a draft JSON under
 * `<resolvePtahHomeDir()>/skill-drafts/<draftId>.json` where no skill/plugin
 * discovery reads it. Only the desktop-only `harness:skill-draft-accept` RPC
 * writes the SKILL.md source after hash verification and conflict checks.
 */

import { createHash, randomUUID } from 'crypto';
import { existsSync } from 'fs';
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
  type FileHandle,
} from 'fs/promises';
import * as path from 'path';
import { z } from 'zod';
import { resolvePtahHomeDir } from '@ptah-extension/platform-core';
import {
  isFileLockTimeoutError,
  withFileLock,
} from '@ptah-extension/harness-sync';
import {
  HARNESS_PLUGIN_ID_PREFIX,
  workspacePluginsDir,
  type HarnessSkillDraftScope,
  type RpcUserErrorCode,
} from '@ptah-extension/shared';

export const MAX_SKILL_SLUG_LENGTH = 64;
export const MAX_SKILL_DRAFT_CONTENT_BYTES = 64 * 1024;
export const MAX_SKILL_DRAFTS_PER_SESSION = 5;
export const MAX_SKILL_DRAFTS_TOTAL = 20;
export const MAX_SKILL_DRAFTS_STORED = 200;
export const TOO_MANY_SKILL_DRAFTS_MESSAGE =
  'Too many skill drafts wait for review in this workspace. Ask the user to accept or discard drafts in Ptah Skills, then try again.';
export const TOO_MANY_SKILL_DRAFTS_PER_SESSION_MESSAGE =
  'This session already has 5 skill drafts waiting for review, possibly in other workspaces. Ask the user to accept or discard them in Ptah Skills, then try again.';
export const TOO_MANY_SKILL_DRAFTS_STORED_MESSAGE =
  'Too many skill drafts wait for review across workspaces. Ask the user to accept or discard drafts in Ptah Skills, then try again.';

export const SKILL_EXISTS_ERROR_MESSAGE =
  'A skill with this name already exists. Discard this draft.';
export const SKILL_DESTINATION_UNSAFE_ERROR_MESSAGE =
  'Ptah cannot write this skill: its folder is a link or lies outside the plugins folder.';
export const SKILL_DRAFT_CHANGED_ERROR_MESSAGE =
  'The draft changed after you opened it. Review it again.';
export const SKILL_DRAFT_NOT_FOUND_ERROR_MESSAGE =
  'This draft was replaced or removed. Review the current list.';

export type SkillDraftErrorCode = Extract<
  RpcUserErrorCode,
  | 'SKILL_DRAFT_NOT_FOUND'
  | 'SKILL_DRAFT_CHANGED'
  | 'SKILL_DRAFT_WORKSPACE_MISMATCH'
  | 'SKILL_EXISTS'
  | 'SKILL_DESTINATION_UNSAFE'
>;

export class SkillDraftRefusalError extends Error {
  readonly errorCode: SkillDraftErrorCode;

  constructor(
    message: string,
    errorCode: SkillDraftErrorCode,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'SkillDraftRefusalError';
    this.errorCode = errorCode;
  }
}

const NO_WORKSPACE_USER_HINT =
  "or pass scope: 'user' to install for every workspace";

const ALLOWED_TOOL_NAME_RE = new RegExp('^[A-Za-z0-9_.:*()/ -]{1,128}$');
const SAFE_DRAFT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SKILL_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface SkillDraftProposer {
  kind: 'agent';
  sessionId: string | null;
}

export interface SkillDraftRecord {
  draftId: string;
  skillId: string;
  name: string;
  description: string;
  allowedTools: string[];
  scope: HarnessSkillDraftScope;
  workspaceRoot: string | null;
  destinationPath: string;
  pluginId: string;
  content: string;
  proposedBy: SkillDraftProposer;
  createdAt: string;
  contentHash: string;
}

export interface SaveSkillDraftInput {
  skillId: string;
  name: string;
  description: string;
  allowedTools: string[];
  scope: HarnessSkillDraftScope;
  workspaceRoot: string | null;
  destinationPath: string;
  pluginId: string;
  content: string;
  sessionId: string | null;
}

export interface ResolvedSkillDestination {
  pluginId: string;
  targetPluginsDir: string;
  pluginDir: string;
  skillDir: string;
  skillMdPath: string;
  otherPluginsDir: string | null;
  otherSkillMdPath: string | null;
}

export interface SkillDestinationConflictOptions {
  ptahHomeDir?: string;
  errorPrefix?: string;
  throwRefusalError?: boolean;
}

export interface WriteHarnessSkillSourceResult {
  pluginId: string;
  pluginDir: string;
  skillDir: string;
  skillMdPath: string;
}

export interface SkillDraftStoreLogger {
  warn(message: string, meta?: unknown): void;
}

export interface SkillDraftStoreOptions {
  draftsDir?: string;
  logger?: SkillDraftStoreLogger;
  writeFile?: typeof writeFile;
  unlink?: typeof unlink;
  /** How long a draft operation waits for another host process (default 5 s). */
  lockMaxWaitMs?: number;
}

const SkillDraftRecordSchema = z
  .object({
    draftId: z.string().regex(SAFE_DRAFT_ID_RE),
    skillId: z.string().min(1).max(256).regex(SKILL_SLUG_RE),
    name: z.string().min(1),
    description: z.string(),
    allowedTools: z.array(z.string()),
    scope: z.enum(['workspace', 'user']),
    workspaceRoot: z.string().min(1).nullable(),
    destinationPath: z.string().min(1),
    pluginId: z.string().min(1),
    content: z
      .string()
      .refine(
        (value) =>
          Buffer.byteLength(value, 'utf8') <= MAX_SKILL_DRAFT_CONTENT_BYTES,
        'Draft content exceeds 64 KB limit',
      ),
    proposedBy: z.object({
      kind: z.literal('agent'),
      sessionId: z.string().nullable(),
    }),
    createdAt: z.string().min(1),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .refine(
    (record) =>
      record.scope === 'workspace'
        ? record.workspaceRoot !== null
        : record.workspaceRoot === null,
    'workspaceRoot presence must match scope',
  )
  .refine(
    (record) =>
      record.pluginId === `${HARNESS_PLUGIN_ID_PREFIX}${record.skillId}`,
    'pluginId must match HARNESS_PLUGIN_ID_PREFIX + skillId',
  );

function isErrnoCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

function normalizePathForComparison(targetPath: string): string {
  const normalized = path.normalize(targetPath).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function sameCanonicalWorkspacePath(a: string, b: string): boolean {
  return normalizePathForComparison(a) === normalizePathForComparison(b);
}

export async function canonicalizeWorkspaceRoot(
  workspaceRoot: string,
): Promise<string> {
  try {
    return await realpath(workspaceRoot);
  } catch {
    return path.normalize(workspaceRoot).replace(/[\\/]+$/, '');
  }
}

/**
 * Sanitize a skill name for use as a directory/file identifier.
 * Lowercases, removes non-alphanumeric except hyphens, replaces spaces with hyphens.
 */
export function sanitizeSkillSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'unnamed'
  );
}

/**
 * Validate `allowedTools` entries so newlines or YAML syntax in a tool name cannot
 * enter skill frontmatter.
 */
export function validateAllowedTools(
  allowedTools?: readonly string[],
): string[] {
  if (allowedTools === undefined) {
    return [];
  }
  if (!Array.isArray(allowedTools)) {
    throw new Error('Invalid allowedTools: expected an array of tool names');
  }
  const validated: string[] = [];
  for (const tool of allowedTools) {
    if (
      typeof tool !== 'string' ||
      /[\r\n]/.test(tool) ||
      tool.trim().length === 0 ||
      !ALLOWED_TOOL_NAME_RE.test(tool)
    ) {
      throw new Error(
        `Invalid allowedTools entry ${JSON.stringify(tool)}: must be 1-128 characters matching /^[A-Za-z0-9_.:*()\\-/ ]+$/ with no newlines`,
      );
    }
    validated.push(tool);
  }
  return validated;
}

function escapeYamlDoubleQuoted(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

/**
 * Render the exact SKILL.md bytes for a harness-authored skill.
 */
export function renderHarnessSkillMarkdown(input: {
  name: string;
  description: string;
  content: string;
  allowedTools?: readonly string[];
}): string {
  const escapedName = escapeYamlDoubleQuoted(input.name);
  const escapedDesc = escapeYamlDoubleQuoted(input.description);
  const validatedTools = validateAllowedTools(input.allowedTools);
  const toolsSection =
    validatedTools.length > 0
      ? `\nallowed_tools:\n${validatedTools.map((t) => `  - "${escapeYamlDoubleQuoted(t)}"`).join('\n')}`
      : '';

  return [
    '---',
    `name: "${escapedName}"`,
    `description: "${escapedDesc}"`,
    `source: harness${toolsSection}`,
    '---',
    '',
    input.content,
    '',
  ].join('\n');
}

/**
 * Resolve both the target plugin/SKILL.md paths and the opposite-scope clash
 * path for a harness skill.
 */
export function resolveSkillDestination(input: {
  skillId: string;
  scope: HarnessSkillDraftScope;
  workspaceRoot: string | null | undefined;
  ptahHomeDir?: string;
  throwRefusalError?: boolean;
}): ResolvedSkillDestination {
  const pluginId = `${HARNESS_PLUGIN_ID_PREFIX}${input.skillId}`;
  const userPluginsDir = path.join(
    input.ptahHomeDir ?? resolvePtahHomeDir(),
    'plugins',
  );
  const workspacePluginsDirPath = workspacePluginsDir(input.workspaceRoot);

  if (input.scope === 'workspace' && workspacePluginsDirPath === null) {
    if (input.throwRefusalError) {
      throw new SkillDraftRefusalError(
        'No workspace folder is currently open for this workspace-scoped draft.',
        'SKILL_DRAFT_WORKSPACE_MISMATCH',
      );
    }
    throw new Error(
      'Cannot create a workspace-scoped skill: no workspace folder is open. ' +
        `Open a folder and retry, ${NO_WORKSPACE_USER_HINT}`,
    );
  }

  const targetPluginsDir =
    input.scope === 'workspace'
      ? (workspacePluginsDirPath as string)
      : userPluginsDir;
  const pluginDir = path.join(targetPluginsDir, pluginId);
  const skillDir = path.join(pluginDir, 'skills', input.skillId);
  const skillMdPath = path.join(skillDir, 'SKILL.md');

  const otherPluginsDir =
    input.scope === 'workspace' ? userPluginsDir : workspacePluginsDirPath;
  const otherSkillMdPath =
    otherPluginsDir !== null
      ? path.join(
          otherPluginsDir,
          pluginId,
          'skills',
          input.skillId,
          'SKILL.md',
        )
      : null;

  return {
    pluginId,
    targetPluginsDir,
    pluginDir,
    skillDir,
    skillMdPath,
    otherPluginsDir,
    otherSkillMdPath,
  };
}

/**
 * Assert that neither the target scope nor the opposite scope already has a
 * SKILL.md for this harness plugin id. Never overwrites existing skills.
 */
export function assertNoSkillDestinationConflict(
  input: {
    name: string;
    skillId: string;
    scope: HarnessSkillDraftScope;
    workspaceRoot: string | null | undefined;
  },
  options: SkillDestinationConflictOptions = {},
): ResolvedSkillDestination {
  const resolved = resolveSkillDestination({
    skillId: input.skillId,
    scope: input.scope,
    workspaceRoot: input.workspaceRoot,
    ptahHomeDir: options.ptahHomeDir,
    throwRefusalError: options.throwRefusalError,
  });

  const prefix = options.errorPrefix ? `${options.errorPrefix} ` : '';
  const otherScopeName = input.scope === 'workspace' ? 'user' : 'workspace';

  if (
    resolved.otherSkillMdPath !== null &&
    existsSync(resolved.otherSkillMdPath)
  ) {
    if (options.throwRefusalError) {
      throw new SkillDraftRefusalError(
        SKILL_EXISTS_ERROR_MESSAGE,
        'SKILL_EXISTS',
      );
    }
    if (options.errorPrefix) {
      throw new Error(
        `${prefix}Skill "${input.name}" already exists in the ${otherScopeName} scope at ${resolved.otherSkillMdPath}. ` +
          `Both scopes share plugin id "${resolved.pluginId}", and existing skills are never overwritten.`,
      );
    }
    throw new Error(
      `Skill "${input.name}" already exists in the ${otherScopeName} scope at ${resolved.otherSkillMdPath}. ` +
        'Both scopes produce the plugin id ' +
        `"${resolved.pluginId}", and the workspace copy would shadow the user-global one. ` +
        'Pick a different name, or edit the existing skill.',
    );
  }

  if (existsSync(resolved.skillMdPath)) {
    if (options.throwRefusalError) {
      throw new SkillDraftRefusalError(
        SKILL_EXISTS_ERROR_MESSAGE,
        'SKILL_EXISTS',
      );
    }
    if (options.errorPrefix) {
      throw new Error(
        `${prefix}Skill "${input.name}" already exists at ${resolved.skillMdPath}. Existing skills are never overwritten.`,
      );
    }
    throw new Error(
      `Skill "${input.name}" already exists at ${resolved.skillMdPath}. Use a different name or delete the existing skill first.`,
    );
  }

  return resolved;
}

/**
 * Compute whether a pending draft conflicts with an existing skill on disk.
 */
export function checkSkillDraftConflict(
  draft: Pick<
    SkillDraftRecord,
    'skillId' | 'scope' | 'workspaceRoot' | 'destinationPath'
  >,
  currentWorkspaceRoot: string | null | undefined,
  ptahHomeDir?: string,
): 'none' | 'exists' | 'exists-other-scope' {
  if (existsSync(draft.destinationPath)) {
    return 'exists';
  }
  const effectiveWorkspaceRoot =
    draft.scope === 'workspace' ? draft.workspaceRoot : currentWorkspaceRoot;
  const resolved = resolveSkillDestination({
    skillId: draft.skillId,
    scope: draft.scope,
    workspaceRoot: effectiveWorkspaceRoot,
    ptahHomeDir,
  });
  if (
    resolved.otherSkillMdPath !== null &&
    existsSync(resolved.otherSkillMdPath)
  ) {
    return 'exists-other-scope';
  }
  return 'none';
}

function isPathInside(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(
    normalizePathForComparison(parentDir),
    normalizePathForComparison(candidatePath),
  );
  return (
    rel.length > 0 &&
    rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) &&
    !rel.startsWith('../') &&
    !path.isAbsolute(rel)
  );
}

async function assertExistingNotSymlinkedDir(
  dirPath: string,
): Promise<boolean> {
  try {
    const stats = await lstat(dirPath);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new SkillDraftRefusalError(
        SKILL_DESTINATION_UNSAFE_ERROR_MESSAGE,
        'SKILL_DESTINATION_UNSAFE',
      );
    }
    return true;
  } catch (error: unknown) {
    if (isErrnoCode(error, 'ENOENT')) {
      return false;
    }
    throw error;
  }
}

async function assertSafeSkillWriteAncestors(
  resolved: ResolvedSkillDestination,
  scope: HarnessSkillDraftScope,
): Promise<void> {
  if (scope === 'workspace') {
    await assertExistingNotSymlinkedDir(
      path.dirname(resolved.targetPluginsDir),
    );
  }

  const chain = [
    resolved.targetPluginsDir,
    resolved.pluginDir,
    path.dirname(resolved.skillDir),
    resolved.skillDir,
  ];

  const existingDirs: string[] = [];
  for (const dirPath of chain) {
    if (await assertExistingNotSymlinkedDir(dirPath)) {
      existingDirs.push(dirPath);
    }
  }

  if (existingDirs.includes(resolved.targetPluginsDir)) {
    const pluginsReal = await realpath(resolved.targetPluginsDir);
    for (const dirPath of existingDirs) {
      if (dirPath === resolved.targetPluginsDir) {
        continue;
      }
      const dirReal = await realpath(dirPath);
      if (!isPathInside(pluginsReal, dirReal)) {
        throw new SkillDraftRefusalError(
          SKILL_DESTINATION_UNSAFE_ERROR_MESSAGE,
          'SKILL_DESTINATION_UNSAFE',
        );
      }
    }
  }
}

/**
 * Write an accepted skill draft to its resolved SKILL.md destination.
 * Re-checks both scopes before writing, never overwrites, and uses exclusive
 * creation (`wx`).
 */
export async function writeHarnessSkillSource(
  draft: SkillDraftRecord,
  options: {
    currentWorkspaceRoot?: string | null;
    ptahHomeDir?: string;
    open?: typeof open;
  } = {},
): Promise<WriteHarnessSkillSourceResult> {
  if (
    !SKILL_SLUG_RE.test(draft.skillId) ||
    draft.pluginId !== `${HARNESS_PLUGIN_ID_PREFIX}${draft.skillId}`
  ) {
    throw new SkillDraftRefusalError(
      SKILL_DESTINATION_UNSAFE_ERROR_MESSAGE,
      'SKILL_DESTINATION_UNSAFE',
    );
  }

  const effectiveWorkspaceRoot =
    draft.scope === 'workspace'
      ? draft.workspaceRoot
      : (options.currentWorkspaceRoot ?? null);

  const resolved = assertNoSkillDestinationConflict(
    {
      name: draft.name,
      skillId: draft.skillId,
      scope: draft.scope,
      workspaceRoot: effectiveWorkspaceRoot,
    },
    {
      ptahHomeDir: options.ptahHomeDir,
      throwRefusalError: true,
    },
  );

  if (
    !isPathInside(
      path.resolve(resolved.targetPluginsDir),
      path.resolve(resolved.skillMdPath),
    )
  ) {
    throw new SkillDraftRefusalError(
      SKILL_DESTINATION_UNSAFE_ERROR_MESSAGE,
      'SKILL_DESTINATION_UNSAFE',
    );
  }

  if (
    !sameCanonicalWorkspacePath(draft.destinationPath, resolved.skillMdPath)
  ) {
    throw new SkillDraftRefusalError(
      SKILL_DRAFT_CHANGED_ERROR_MESSAGE,
      'SKILL_DRAFT_CHANGED',
    );
  }

  await assertSafeSkillWriteAncestors(resolved, draft.scope);
  await mkdir(resolved.skillDir, { recursive: true });
  await assertSafeSkillWriteAncestors(resolved, draft.scope);

  const pluginsReal = await realpath(resolved.targetPluginsDir);
  const skillDirReal = await realpath(resolved.skillDir);
  if (!isPathInside(pluginsReal, skillDirReal)) {
    throw new SkillDraftRefusalError(
      SKILL_DESTINATION_UNSAFE_ERROR_MESSAGE,
      'SKILL_DESTINATION_UNSAFE',
    );
  }

  const openFn = options.open ?? open;
  let handle: FileHandle;
  try {
    handle = await openFn(resolved.skillMdPath, 'wx', 0o666);
  } catch (error: unknown) {
    if (isErrnoCode(error, 'EEXIST')) {
      throw new SkillDraftRefusalError(
        SKILL_EXISTS_ERROR_MESSAGE,
        'SKILL_EXISTS',
        { cause: error },
      );
    }
    throw error;
  }

  let closeAttempted = false;
  try {
    await handle.writeFile(draft.content, 'utf8');
    closeAttempted = true;
    await handle.close();
  } catch (error: unknown) {
    if (!closeAttempted) {
      // degradation-audit: optional-capability - closing the handle before
      // unlinking a partial SKILL.md is best effort; the write error is rethrown.
      await handle.close().catch(() => undefined);
    }
    // degradation-audit: optional-capability - unlinking a partial SKILL.md
    // after write or close failure is best effort; the original error is rethrown.
    await unlink(resolved.skillMdPath).catch(() => undefined);
    throw error;
  }

  return {
    pluginId: resolved.pluginId,
    pluginDir: resolved.pluginDir,
    skillDir: resolved.skillDir,
    skillMdPath: resolved.skillMdPath,
  };
}

export function computeSkillDraftContentHash(input: {
  scope: HarnessSkillDraftScope;
  workspaceRoot: string | null;
  destinationPath: string;
  skillId: string;
  name: string;
  description: string;
  allowedTools: string[];
  content: string;
}): string {
  const canonical = JSON.stringify({
    v: 2,
    scope: input.scope,
    workspaceRoot: input.workspaceRoot,
    destinationPath: input.destinationPath,
    skillId: input.skillId,
    name: input.name,
    description: input.description,
    allowedTools: input.allowedTools,
    content: input.content,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function verifySkillDraftHash(draft: SkillDraftRecord): boolean {
  return (
    computeSkillDraftContentHash({
      scope: draft.scope,
      workspaceRoot: draft.workspaceRoot,
      destinationPath: draft.destinationPath,
      skillId: draft.skillId,
      name: draft.name,
      description: draft.description,
      allowedTools: draft.allowedTools,
      content: draft.content,
    }) === draft.contentHash
  );
}

const draftsDirLocks = new Map<string, Promise<void>>();

export const SKILL_DRAFTS_BUSY_MESSAGE =
  'Skill drafts are busy in another Ptah window. Try again in a moment.';

/** Another Ptah process holds the drafts lock; nothing was changed. */
export class SkillDraftsBusyError extends Error {
  constructor() {
    super(SKILL_DRAFTS_BUSY_MESSAGE);
    this.name = 'SkillDraftsBusyError';
  }
}

const DRAFTS_LOCK_FILE_NAME = '.drafts.lock';

/**
 * Serializes draft operations across host processes that share one drafts
 * folder, with the repo's file lock. The in-memory chain in
 * {@link withDraftsDirLock} keeps calls of one process in order first.
 */
async function withDraftsFileLock<T>(
  draftsDir: string,
  fn: () => Promise<T>,
  lockMaxWaitMs: number | undefined,
): Promise<T> {
  // The folder is created here with its private mode; the lock file lives in it.
  await mkdir(draftsDir, { recursive: true, mode: 0o700 });
  try {
    return await withFileLock(
      path.join(draftsDir, DRAFTS_LOCK_FILE_NAME),
      fn,
      lockMaxWaitMs === undefined ? {} : { maxWaitMs: lockMaxWaitMs },
    );
  } catch (error: unknown) {
    if (isFileLockTimeoutError(error)) {
      throw new SkillDraftsBusyError();
    }
    throw error;
  }
}

async function withDraftsDirLock<T>(
  draftsDir: string,
  fn: () => Promise<T>,
  lockMaxWaitMs?: number,
): Promise<T> {
  const key = normalizePathForComparison(path.resolve(draftsDir));
  const prev = draftsDirLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(
    () => gate,
    () => gate,
  );
  draftsDirLocks.set(key, tail);

  try {
    await prev;
    return await withDraftsFileLock(draftsDir, fn, lockMaxWaitMs);
  } finally {
    release();
    if (draftsDirLocks.get(key) === tail) {
      draftsDirLocks.delete(key);
    }
  }
}

function skillDraftSlotKey(input: {
  scope: HarnessSkillDraftScope;
  skillId: string;
  workspaceRoot: string | null;
}): string {
  const workspaceKey =
    input.scope === 'workspace' && input.workspaceRoot !== null
      ? normalizePathForComparison(input.workspaceRoot)
      : '';
  return JSON.stringify([input.scope, input.skillId, workspaceKey]);
}

/**
 * Timestamp for a new draft. It is later than every draft it replaces, so the
 * newest save wins a slot even when two saves share a millisecond or the clock
 * steps back.
 */
function nextCreatedAt(superseded: readonly SkillDraftRecord[]): string {
  let ms = Date.now();
  for (const older of superseded) {
    const olderMs = Date.parse(older.createdAt);
    // Stay inside the Date range: toISOString throws beyond it.
    if (Number.isFinite(olderMs) && olderMs >= ms && olderMs < 8.64e15) {
      ms = olderMs + 1;
    }
  }
  return new Date(ms).toISOString();
}

function compareDraftsNewestFirst(
  a: SkillDraftRecord,
  b: SkillDraftRecord,
): number {
  // An unparseable value counts as the oldest, so the order stays consistent.
  const aMs = Date.parse(a.createdAt);
  const bMs = Date.parse(b.createdAt);
  const aKey = Number.isFinite(aMs) ? aMs : Number.NEGATIVE_INFINITY;
  const bKey = Number.isFinite(bMs) ? bMs : Number.NEGATIVE_INFINITY;
  if (aKey !== bKey) {
    return aKey > bKey ? -1 : 1;
  }
  if (aKey === Number.NEGATIVE_INFINITY && a.createdAt !== b.createdAt) {
    return a.createdAt > b.createdAt ? -1 : 1;
  }
  return a.draftId.localeCompare(b.draftId);
}

function isDraftVisibleInWorkspace(
  record: SkillDraftRecord,
  canonicalWorkspaceRoot: string | null,
): boolean {
  if (record.scope === 'user') {
    return true;
  }
  if (canonicalWorkspaceRoot === null || record.workspaceRoot === null) {
    return false;
  }
  return sameCanonicalWorkspacePath(
    record.workspaceRoot,
    canonicalWorkspaceRoot,
  );
}

function countVisibleQueueForSave(
  remaining: readonly SkillDraftRecord[],
  scope: HarnessSkillDraftScope,
  canonicalWorkspaceRoot: string | null,
): number {
  if (scope === 'workspace') {
    return remaining.filter((record) =>
      isDraftVisibleInWorkspace(record, canonicalWorkspaceRoot),
    ).length;
  }

  let userCount = 0;
  const perWorkspaceCounts = new Map<string, number>();
  let maxWorkspaceCount = 0;
  for (const record of remaining) {
    if (record.scope === 'user') {
      userCount += 1;
      continue;
    }
    if (record.workspaceRoot === null) {
      continue;
    }
    const wsKey = normalizePathForComparison(record.workspaceRoot);
    const next = (perWorkspaceCounts.get(wsKey) ?? 0) + 1;
    perWorkspaceCounts.set(wsKey, next);
    if (next > maxWorkspaceCount) {
      maxWorkspaceCount = next;
    }
  }
  return userCount + maxWorkspaceCount;
}

function partitionNewestPerSlot(drafts: readonly SkillDraftRecord[]): {
  valid: SkillDraftRecord[];
  duplicates: SkillDraftRecord[];
} {
  const sorted = [...drafts].sort(compareDraftsNewestFirst);
  const seenSlots = new Set<string>();
  const valid: SkillDraftRecord[] = [];
  const duplicates: SkillDraftRecord[] = [];
  for (const draft of sorted) {
    const slotKey = skillDraftSlotKey(draft);
    if (!seenSlots.has(slotKey)) {
      seenSlots.add(slotKey);
      valid.push(draft);
    } else {
      duplicates.push(draft);
    }
  }
  return { valid, duplicates };
}

export class SkillDraftStore {
  private readonly explicitDraftsDir?: string;
  private readonly logger?: SkillDraftStoreLogger;
  private readonly writeFileFn: typeof writeFile;
  private readonly unlinkFn: typeof unlink;
  private readonly lockMaxWaitMs?: number;

  constructor(options: SkillDraftStoreOptions = {}) {
    this.explicitDraftsDir = options.draftsDir;
    this.logger = options.logger;
    this.writeFileFn = options.writeFile ?? writeFile;
    this.unlinkFn = options.unlink ?? unlink;
    this.lockMaxWaitMs = options.lockMaxWaitMs;
  }

  private withLock<T>(draftsDir: string, fn: () => Promise<T>): Promise<T> {
    return withDraftsDirLock(draftsDir, fn, this.lockMaxWaitMs);
  }

  getDraftsDir(): string {
    return (
      this.explicitDraftsDir ?? path.join(resolvePtahHomeDir(), 'skill-drafts')
    );
  }

  verifyHash(draft: SkillDraftRecord): boolean {
    return verifySkillDraftHash(draft);
  }

  async save(input: SaveSkillDraftInput): Promise<SkillDraftRecord> {
    const { draft } = await this.saveWithReplaced(input);
    return draft;
  }

  async saveWithReplaced(
    input: SaveSkillDraftInput,
  ): Promise<{ draft: SkillDraftRecord; replacedDraftIds: string[] }> {
    const contentBytes = Buffer.byteLength(input.content, 'utf8');
    if (contentBytes > MAX_SKILL_DRAFT_CONTENT_BYTES) {
      throw new Error(
        `Skill draft content exceeds the 64 KB limit (${contentBytes} bytes).`,
      );
    }

    const draftsDir = this.getDraftsDir();
    return this.withLock(draftsDir, async () => {
      const canonicalWorkspaceRoot =
        input.scope === 'workspace' && input.workspaceRoot !== null
          ? await canonicalizeWorkspaceRoot(input.workspaceRoot)
          : null;

      if (existsSync(input.destinationPath)) {
        throw new SkillDraftRefusalError(
          'A skill with this name already exists. Pick a different name, or ask the user to edit the existing skill.',
          'SKILL_EXISTS',
        );
      }

      const contentHash = computeSkillDraftContentHash({
        scope: input.scope,
        workspaceRoot: canonicalWorkspaceRoot,
        destinationPath: input.destinationPath,
        skillId: input.skillId,
        name: input.name,
        description: input.description,
        allowedTools: input.allowedTools,
        content: input.content,
      });

      const existing = await this.readAllDrafts();
      const targetSlotKey = skillDraftSlotKey({
        scope: input.scope,
        skillId: input.skillId,
        workspaceRoot: canonicalWorkspaceRoot,
      });
      const { valid: validActive, duplicates: slotDuplicates } =
        partitionNewestPerSlot(existing);

      const identical = validActive.find(
        (record) =>
          skillDraftSlotKey(record) === targetSlotKey &&
          record.contentHash === contentHash,
      );
      if (identical) {
        const replacedDraftIds: string[] = [];
        for (const dup of slotDuplicates) {
          if (skillDraftSlotKey(dup) === targetSlotKey) {
            if (
              await this.discardBestEffortUnlocked(dup.draftId, 'duplicate')
            ) {
              replacedDraftIds.push(dup.draftId);
            }
          }
        }
        return { draft: identical, replacedDraftIds };
      }

      const superseded = existing.filter(
        (record) => skillDraftSlotKey(record) === targetSlotKey,
      );
      const supersededIds = new Set(superseded.map((record) => record.draftId));
      const remaining = validActive.filter(
        (record) => !supersededIds.has(record.draftId),
      );
      const sessionCount = remaining.filter(
        (record) => record.proposedBy.sessionId === input.sessionId,
      ).length;
      if (sessionCount >= MAX_SKILL_DRAFTS_PER_SESSION) {
        throw new Error(TOO_MANY_SKILL_DRAFTS_PER_SESSION_MESSAGE);
      }

      const queueCount = countVisibleQueueForSave(
        remaining,
        input.scope,
        canonicalWorkspaceRoot,
      );
      if (queueCount >= MAX_SKILL_DRAFTS_TOTAL) {
        throw new Error(TOO_MANY_SKILL_DRAFTS_MESSAGE);
      }

      // Older records of this slot are already hidden behind its newest one, so
      // they go first. One that cannot be deleted stays on disk and counts.
      const replacedDraftIds: string[] = [];
      const [current, ...hiddenOlder] = [...superseded].sort(
        compareDraftsNewestFirst,
      );
      for (const older of hiddenOlder) {
        if (await this.discardBestEffortUnlocked(older.draftId, 'superseded')) {
          replacedDraftIds.push(older.draftId);
        }
      }

      // The newest record is replaced below, so it frees its own place.
      const storedCount =
        existing.length - replacedDraftIds.length - (current ? 1 : 0);
      if (storedCount >= MAX_SKILL_DRAFTS_STORED) {
        throw new Error(TOO_MANY_SKILL_DRAFTS_STORED_MESSAGE);
      }

      const draft = SkillDraftRecordSchema.parse({
        draftId: randomUUID(),
        skillId: input.skillId,
        name: input.name,
        description: input.description,
        allowedTools: [...input.allowedTools],
        scope: input.scope,
        workspaceRoot: canonicalWorkspaceRoot,
        destinationPath: input.destinationPath,
        pluginId: input.pluginId,
        content: input.content,
        proposedBy: { kind: 'agent', sessionId: input.sessionId },
        createdAt: nextCreatedAt(superseded),
        contentHash,
      }) as SkillDraftRecord;

      await mkdir(draftsDir, { recursive: true, mode: 0o700 });

      const finalPath = path.join(draftsDir, `${draft.draftId}.json`);
      const tempPath = path.join(
        draftsDir,
        `.tmp-${draft.draftId}-${randomUUID()}.json`,
      );

      try {
        await this.writeFileFn(tempPath, JSON.stringify(draft, null, 2), {
          encoding: 'utf8',
          mode: 0o600,
        });
        await rename(tempPath, finalPath);
      } catch (error: unknown) {
        // degradation-audit: optional-capability - temp file cleanup is best
        // effort; the original write error is re-thrown to the caller.
        await this.unlinkFn(tempPath).catch(() => undefined);
        throw error;
      }

      if (
        current &&
        (await this.discardBestEffortUnlocked(current.draftId, 'superseded'))
      ) {
        replacedDraftIds.push(current.draftId);
      }

      return { draft, replacedDraftIds };
    });
  }

  async list(workspaceRoot?: string | null): Promise<SkillDraftRecord[]> {
    const { valid } = partitionNewestPerSlot(await this.readAllDrafts());
    const trimmedRoot = workspaceRoot?.trim() ?? '';
    const canonicalFilter =
      trimmedRoot.length > 0
        ? await canonicalizeWorkspaceRoot(trimmedRoot)
        : null;

    return valid.filter((draft) =>
      isDraftVisibleInWorkspace(draft, canonicalFilter),
    );
  }

  async get(draftId: string): Promise<SkillDraftRecord | null> {
    return this.readValidDraft(draftId);
  }

  /**
   * Run an accept callback while holding the per-drafts-dir lock so read,
   * verification, SKILL.md write, and draft deletion serialize with saves.
   */
  async acceptExclusive<T>(
    draftId: string,
    fn: (
      draft: SkillDraftRecord | null,
      discardDraft: () => Promise<boolean>,
    ) => Promise<T>,
  ): Promise<T> {
    if (!SAFE_DRAFT_ID_RE.test(draftId)) {
      return fn(null, async () => false);
    }
    const draftsDir = this.getDraftsDir();
    return this.withLock(draftsDir, async () => {
      const draft = await this.readValidDraft(draftId);
      // After an accept the skill exists, so the target goes first and older
      // records are cleaned up on a best-effort basis.
      return fn(draft, () =>
        this.discardWithOlderSameSlotUnlocked(draftId, draft, false),
      );
    });
  }

  private async readValidDraft(
    draftId: string,
  ): Promise<SkillDraftRecord | null> {
    if (!SAFE_DRAFT_ID_RE.test(draftId)) {
      return null;
    }
    const filePath = path.join(this.getDraftsDir(), `${draftId}.json`);
    const target = await this.readDraftFile(filePath, `${draftId}.json`);
    if (!target) {
      return null;
    }
    const allDrafts = await this.readAllDrafts();
    const targetSlotKey = skillDraftSlotKey(target);
    const slotDrafts = allDrafts
      .filter((draft) => skillDraftSlotKey(draft) === targetSlotKey)
      .sort(compareDraftsNewestFirst);
    if (slotDrafts[0]?.draftId !== target.draftId) {
      return null;
    }
    return target;
  }

  async discard(draftId: string): Promise<boolean> {
    if (!SAFE_DRAFT_ID_RE.test(draftId)) {
      return false;
    }
    return this.withLock(this.getDraftsDir(), () =>
      this.discardWithOlderSameSlotUnlocked(draftId),
    );
  }

  private async discardWithOlderSameSlotUnlocked(
    draftId: string,
    knownTarget?: SkillDraftRecord | null,
    strict = true,
  ): Promise<boolean> {
    if (!SAFE_DRAFT_ID_RE.test(draftId)) {
      return false;
    }
    const filePath = path.join(this.getDraftsDir(), `${draftId}.json`);
    const target =
      knownTarget !== undefined
        ? knownTarget
        : await this.readDraftFile(filePath, `${draftId}.json`);
    if (!target) {
      return this.discardFileUnlocked(draftId);
    }
    const targetSlotKey = skillDraftSlotKey(target);
    const remaining = await this.readAllDrafts();
    const olderIds = remaining
      .filter(
        (other) =>
          other.draftId !== target.draftId &&
          skillDraftSlotKey(other) === targetSlotKey &&
          compareDraftsNewestFirst(target, other) < 0,
      )
      .map((other) => other.draftId);
    if (!strict) {
      const removed = await this.discardFileUnlocked(draftId);
      for (const olderId of olderIds) {
        await this.discardBestEffortUnlocked(olderId, 'superseded');
      }
      return removed;
    }
    // Retire the older records of the slot first. If one cannot be removed the
    // error propagates and the target stays, so a hidden older version never
    // comes back after a discard that reported success.
    for (const olderId of olderIds) {
      await this.discardFileUnlocked(olderId);
    }
    return this.discardFileUnlocked(draftId);
  }

  private async discardBestEffortUnlocked(
    draftId: string,
    label: string,
  ): Promise<boolean> {
    try {
      return await this.discardFileUnlocked(draftId);
    } catch (error: unknown) {
      // degradation-audit: optional-capability - older slot cleanup is best
      // effort once the winning draft is in place; while that draft exists,
      // read-back filtering hides older slot records.
      this.logger?.warn(
        `[SkillDraftStore] Failed to delete ${label} draft ${draftId}`,
        {
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return false;
    }
  }

  private async discardFileUnlocked(draftId: string): Promise<boolean> {
    if (!SAFE_DRAFT_ID_RE.test(draftId)) {
      return false;
    }
    const filePath = path.join(this.getDraftsDir(), `${draftId}.json`);
    try {
      await this.unlinkFn(filePath);
      return true;
    } catch (error: unknown) {
      if (isErrnoCode(error, 'ENOENT')) {
        return false;
      }
      throw error;
    }
  }

  private async readAllDrafts(): Promise<SkillDraftRecord[]> {
    const draftsDir = this.getDraftsDir();
    let entries: string[];
    try {
      entries = await readdir(draftsDir);
    } catch (error: unknown) {
      if (isErrnoCode(error, 'ENOENT')) {
        return [];
      }
      throw error;
    }

    const drafts: SkillDraftRecord[] = [];
    for (const entry of entries) {
      if (!entry.endsWith('.json') || entry.startsWith('.')) {
        continue;
      }
      const parsed = await this.readDraftFile(
        path.join(draftsDir, entry),
        entry,
      );
      if (parsed !== null) {
        drafts.push(parsed);
      }
    }
    return drafts;
  }

  private async readDraftFile(
    filePath: string,
    fileName: string,
  ): Promise<SkillDraftRecord | null> {
    let raw: string;
    try {
      raw = await readFile(filePath, 'utf8');
    } catch (error: unknown) {
      // degradation-audit: reported - a missing file was discarded meanwhile;
      // any other read error is logged and the draft is left out of the list.
      if (isErrnoCode(error, 'ENOENT')) {
        return null;
      }
      this.logger?.warn(
        `[SkillDraftStore] Failed to read draft file ${fileName}`,
        {
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return null;
    }

    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (error: unknown) {
      // degradation-audit: reported - a malformed draft file is logged and
      // left out of the list; it can never be accepted.
      this.logger?.warn(
        `[SkillDraftStore] Skipping malformed JSON draft file ${fileName}`,
        {
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return null;
    }

    const parsed = SkillDraftRecordSchema.safeParse(json);
    if (!parsed.success) {
      this.logger?.warn(
        `[SkillDraftStore] Skipping invalid draft schema in ${fileName}`,
        {
          issues: parsed.error.issues.map((issue) => issue.message),
        },
      );
      return null;
    }

    return parsed.data as SkillDraftRecord;
  }
}
