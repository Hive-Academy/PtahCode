/**
 * Workspace routing overrides: `<workspaceRoot>/.ptah/routing.json`.
 *
 * The file is project content and therefore untrusted. Only the keys below
 * can be overridden; every other key (host routing, spawn policy, decision
 * model, disabled CLIs, lane health breaker, anything credentialed) fails the
 * whole overlay and the global settings stand. The product never writes it.
 */
import { join, relative, isAbsolute } from 'node:path';
import { z } from 'zod';
import {
  FileType,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import { GUIDANCE_TEXT_MAX_CHARS } from '../decision-model/decision-payload';
import { MAX_ROUTING_RULES, sanitizeDiagnostic } from './routing-rules-setting';

export const WORKSPACE_ROUTING_FILE_SEGMENTS = ['.ptah', 'routing.json'] as const;
export const MAX_WORKSPACE_ROUTING_FILE_BYTES = 64 * 1024;
/** A missing file costs one `lstat` per window, not one per route call. */
export const MISSING_FILE_CACHE_MS = 5000;

export const WorkspaceRoutingOverridesSchema = z
  .object({
    version: z.literal(1),
    /** Each entry is re-validated by `readRoutingRules`. */
    routingRules: z.array(z.unknown()).max(MAX_ROUTING_RULES).optional(),
    routingGuidance: z.string().max(GUIDANCE_TEXT_MAX_CHARS).optional(),
    burnRatePenalty: z.boolean().optional(),
  })
  .strict();

export type WorkspaceRoutingOverrides = z.infer<typeof WorkspaceRoutingOverridesSchema>;

export interface WorkspaceRoutingOverridesRead {
  readonly overrides: WorkspaceRoutingOverrides | undefined;
  /** Sanitised; empty when the file is absent or valid. */
  readonly diagnostics: readonly string[];
}

const NONE: WorkspaceRoutingOverridesRead = { overrides: undefined, diagnostics: [] };

interface CacheEntry {
  /** `mtime:size` of the file read, or `missing` (absent, rejected or transiently unreadable: short TTL). */
  readonly key: string;
  readonly result: WorkspaceRoutingOverridesRead;
  readonly checkedAt: number;
}

/** Reads and validates the workspace overlay; never throws. */
export class WorkspaceRoutingOverridesReader {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly fileSystem: Pick<IFileSystemProvider, 'lstat' | 'realpath' | 'readFileBoundedNoFollow'>,
    private readonly logger: LaneRoutingLogger,
    private readonly now: () => number = Date.now,
  ) {}

  async read(workspaceRoot: string | undefined): Promise<WorkspaceRoutingOverridesRead> {
    if (workspaceRoot === undefined || workspaceRoot === '') return NONE;
    const cached = this.cache.get(workspaceRoot);
    if (cached?.key === 'missing' && this.now() - cached.checkedAt < MISSING_FILE_CACHE_MS) {
      return cached.result;
    }
    const path = join(workspaceRoot, ...WORKSPACE_ROUTING_FILE_SEGMENTS);
    const dir = join(workspaceRoot, WORKSPACE_ROUTING_FILE_SEGMENTS[0]);
    const missing = (result: WorkspaceRoutingOverridesRead): WorkspaceRoutingOverridesRead =>
      this.remember(workspaceRoot, { key: 'missing', result, checkedAt: this.now() });
    try {
      let stat;
      try {
        const dirStat = await this.fileSystem.lstat(dir);
        // A symlinked `.ptah` would let a repository point the overlay outside the workspace.
        if (dirStat.type !== FileType.Directory) return missing(this.reject('directory is not a real directory'));
        stat = await this.fileSystem.lstat(path);
      } catch {
        // degradation-audit: reported - a missing overlay file is the normal case and means no overrides.
        return missing(NONE);
      }
      const canonicalRoot = await this.fileSystem.realpath(workspaceRoot);
      const canonicalDir = await this.fileSystem.realpath(dir);
      const canonicalFile = await this.fileSystem.realpath(path);
      if (!isInside(canonicalRoot, canonicalFile)) return missing(this.reject('resolves outside the workspace'));
      const key = `${stat.mtime}:${stat.size}`;
      if (cached?.key === key) return cached.result;
      // The open is relative to a path, not a directory handle: recheck the parent
      // and target after the read so a concurrent `.ptah` swap cannot slip through.
      const stillContained = async (): Promise<boolean> =>
        (await this.fileSystem.lstat(dir)).type === FileType.Directory &&
        (await this.fileSystem.realpath(dir)) === canonicalDir &&
        (await this.fileSystem.realpath(path)) === canonicalFile &&
        isInside(canonicalRoot, canonicalFile);
      const result = await this.load(path, stat.type, stat.size, stillContained);
      if (result === undefined) return missing(this.reject('changed location while being read'));
      return this.remember(workspaceRoot, { key, result, checkedAt: this.now() });
    } catch (error: unknown) {
      // degradation-audit: reported - an unreadable overlay leaves the global settings in force.
      // Transient I/O failures are cached only for the short missing-file window, never under mtime:size.
      return missing(this.reject(`could not be read (${error instanceof Error ? error.name : 'UNKNOWN'})`));
    }
  }

  private async load(
    path: string,
    type: FileType,
    size: number,
    stillContained: () => Promise<boolean>,
  ): Promise<WorkspaceRoutingOverridesRead | undefined> {
    if (type !== FileType.File) return this.reject('is not a regular file');
    if (size > MAX_WORKSPACE_ROUTING_FILE_BYTES) return this.reject('is larger than 64 KiB');
    const { bytes, truncated } = await this.fileSystem.readFileBoundedNoFollow(
      path,
      MAX_WORKSPACE_ROUTING_FILE_BYTES,
    );
    if (!(await stillContained())) return undefined;
    if (truncated) return this.reject('is larger than 64 KiB');
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      // degradation-audit: reported - malformed JSON ignores the overlay and reports one diagnostic.
      return this.reject('is not valid JSON');
    }
    const parsed = WorkspaceRoutingOverridesSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const where = first !== undefined && first.path.length > 0 ? ` at ${first.path.join('.')}` : '';
      return this.reject(`is invalid${where}`);
    }
    return { overrides: parsed.data, diagnostics: [] };
  }

  private reject(reason: string): WorkspaceRoutingOverridesRead {
    const diagnostic = sanitizeDiagnostic(`workspace routing overrides ${reason}; ignored`);
    this.logger.warn('Workspace routing overrides ignored', { reason: diagnostic });
    return { overrides: undefined, diagnostics: [diagnostic] };
  }

  private remember(root: string, entry: CacheEntry): WorkspaceRoutingOverridesRead {
    this.cache.set(root, entry);
    return entry.result;
  }
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}
