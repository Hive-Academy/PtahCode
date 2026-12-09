/**
 * Workspace routing overrides: `<workspaceRoot>/.ptah/routing.json`.
 *
 * The file is project content and therefore untrusted. Only the keys below
 * can be overridden; every other key (host routing, spawn policy, decision
 * model, disabled CLIs, lane health breaker, anything credentialed) fails the
 * whole overlay and the global settings stand. The product never writes it.
 */
import { join } from 'node:path';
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
  /** `mtime:size` of the file read, or `missing`. */
  readonly key: string;
  readonly result: WorkspaceRoutingOverridesRead;
  readonly checkedAt: number;
}

/** Reads and validates the workspace overlay; never throws. */
export class WorkspaceRoutingOverridesReader {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly fileSystem: Pick<IFileSystemProvider, 'lstat' | 'readFileBoundedNoFollow'>,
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
    let key = 'missing';
    try {
      let stat;
      try {
        stat = await this.fileSystem.lstat(path);
      } catch {
        // degradation-audit: reported - a missing overlay file is the normal case and means no overrides.
        return this.remember(workspaceRoot, { key, result: NONE, checkedAt: this.now() });
      }
      key = `${stat.mtime}:${stat.size}`;
      if (cached?.key === key) return cached.result;
      const result = await this.load(path, stat.type, stat.size);
      return this.remember(workspaceRoot, { key, result, checkedAt: this.now() });
    } catch (error: unknown) {
      // degradation-audit: reported - an unreadable overlay leaves the global settings in force.
      return this.remember(workspaceRoot, {
        key,
        result: this.reject(`could not be read (${error instanceof Error ? error.name : 'UNKNOWN'})`),
        checkedAt: this.now(),
      });
    }
  }

  private async load(
    path: string,
    type: FileType,
    size: number,
  ): Promise<WorkspaceRoutingOverridesRead> {
    if (type !== FileType.File) return this.reject('is not a regular file');
    if (size > MAX_WORKSPACE_ROUTING_FILE_BYTES) return this.reject('is larger than 64 KiB');
    const { bytes, truncated } = await this.fileSystem.readFileBoundedNoFollow(
      path,
      MAX_WORKSPACE_ROUTING_FILE_BYTES,
    );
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
