/**
 * Memory namespace builder — exposes `ptah.memory.search`, `ptah.memory.list`,
 * and `ptah.memory.purgeBySubjectPattern` as MCP tools so the agent can retrieve
 * and manage memories on demand during a session.
 *
 * Services are resolved lazily (via getter functions) to avoid DI timing issues
 * and to degrade gracefully when memory-curator is not registered (e.g. VS Code
 * without SQLite support). Following the established pattern from
 * `agent-namespace.builder.ts` and `git-namespace.builder.ts`.
 *
 * ptah.memory.search searches the caller's workspace unless the options bag asks
 * for another scope, like the MCP tool ptah_memory_search.
 * Zod validation is applied at the MCP boundary for MemorySearchOptions.
 */

import { z } from 'zod';
import type {
  IMemoryReader,
  IMemoryLister,
  IMemoryUsageRecorder,
  MemoryHit,
  MemoryRecord,
} from '@ptah-extension/memory-contracts';
import type { IMemoryWriter } from '@ptah-extension/platform-core';

export interface MemoryNamespaceDependencies {
  getMemorySearch: () => IMemoryReader | undefined;
  getMemoryUsageRecorder?: () => IMemoryUsageRecorder | undefined;
  logger?: {
    warn(message: string, metadata?: Record<string, unknown>): void;
  };
  getMemoryStore: () => IMemoryLister | undefined;
  getMemoryWriter: () => IMemoryWriter | undefined;
  getWorkspaceRoot: () => string;
}

/**
 * Options bag for ptah.memory.search.
 *
 * - `workspace` — the caller's workspace (auto-injected root). This is the default,
 *   so the option changes nothing; `workspace: false` does not widen the search.
 * - `workspaceRoot: '/abs/path'` — scope search to an explicit absolute path.
 * - `global: true` — search all workspaces. The only way to do so.
 * - `maxResults` — maximum hits to return (default: 10, capped to 50 by service).
 *
 * `workspaceRoot` wins over both `workspace` and `global`.
 */
export interface MemorySearchOptions {
  workspace?: boolean;
  workspaceRoot?: string;
  global?: boolean;
  maxResults?: number;
}

/**
 * Zod schema for validating the `MemorySearchOptions` object at the MCP boundary.
 *
 * The MCP tool path receives untrusted JSON from AI agent code. Fields like
 * `workspaceRoot` must be validated before calling `.trim()` or similar string
 * methods, as agents may send `{ workspaceRoot: 123 }` or `{ workspaceRoot: null }`.
 *
 * Schema constraints mirror the RPC-handler `MemorySearchParamsSchema` in
 * `rpc-handlers/src/lib/handlers/memory-rpc.schema.ts`:
 * - `workspaceRoot` uses `min(1)` to reject empty strings.
 * - `maxResults` is capped at 50 (same as the RPC handler's `topK` limit).
 */
export const MemorySearchOptionsSchema = z.object({
  workspace: z.boolean().optional(),
  workspaceRoot: z.string().min(1).optional(),
  global: z.boolean().optional(),
  maxResults: z.number().int().positive().max(50).optional(),
});

/**
 * Search result with the `scope` that applied, so the agent knows whether the
 * hits come from one workspace or from all of them.
 */
export type MemorySearchResult =
  | {
      hits: readonly MemoryHit[];
      bm25Only: boolean;
      scope: 'workspace' | 'global';
      /** Present only when the caller's workspace was to be searched but none was open. */
      reason?: 'no_workspace';
      /** Explains `reason` and how to search all workspaces on purpose. */
      message?: string;
    }
  | { hits: []; bm25Only: true; scope: 'global' | 'workspace'; error: string };

export interface MemoryNamespace {
  search(
    query: string,
    optionsOrMaxResults?: unknown,
  ): Promise<MemorySearchResult>;
  list(options?: {
    tier?: string;
    limit?: number;
    offset?: number;
  }): Promise<
    | { memories: readonly MemoryRecord[]; total: number }
    | { memories: []; total: 0; error: string }
  >;
  purgeBySubjectPattern(
    pattern: string,
    mode: 'substring' | 'like',
  ): Promise<{ deleted: number } | { deleted: 0; error: string }>;
}

/**
 * Resolve the effective workspace root and scope label from the options bag.
 *
 * Resolution order (most restrictive first):
 * 1. `options.workspaceRoot` (explicit absolute path) — always wins, also over
 *    `global`.
 * 2. `options.global === true` — all workspaces (undefined workspaceRoot).
 * 3. Everything else — the caller's workspace: no option, a number (legacy
 *    positional maxResults), an invalid object, `workspace` true or false.
 *    Without an open workspace `noWorkspace` is true and nothing is searched.
 *
 * The second argument accepts `unknown` because the MCP boundary receives
 * untrusted JSON. Object inputs are validated via `MemorySearchOptionsSchema`
 * using `safeParse`; an invalid value is treated as no opts (the caller's
 * workspace), so it never widens the search and no TypeError escapes.
 *
 * Returns `{ workspaceRoot, scope, noWorkspace, validatedOpts }`.
 * `validatedOpts` carries the parsed `MemorySearchOptions` when an object
 * passed validation (used by the caller to read `maxResults`).
 */
function resolveSearchScope(
  optionsOrMaxResults: unknown,
  getWorkspaceRoot: () => string,
): {
  workspaceRoot: string | undefined;
  scope: 'workspace' | 'global';
  noWorkspace: boolean;
  validatedOpts: MemorySearchOptions | undefined;
} {
  const parsed = MemorySearchOptionsSchema.safeParse(optionsOrMaxResults);
  const validatedOpts = parsed.success ? parsed.data : undefined;

  if (validatedOpts?.workspaceRoot !== undefined) {
    return {
      workspaceRoot: validatedOpts.workspaceRoot,
      scope: 'workspace',
      noWorkspace: false,
      validatedOpts,
    };
  }

  if (validatedOpts?.global === true) {
    return {
      workspaceRoot: undefined,
      scope: 'global',
      noWorkspace: false,
      validatedOpts,
    };
  }

  const root = getWorkspaceRoot();
  return {
    workspaceRoot: root || undefined,
    scope: 'workspace',
    noWorkspace: !root,
    validatedOpts,
  };
}

const NO_WORKSPACE_MESSAGE =
  'No workspace is open, so no memories were searched. To search the memories of all workspaces on purpose, pass global: true.';

export function buildMemoryNamespace(
  deps: MemoryNamespaceDependencies,
): MemoryNamespace {
  const {
    getMemorySearch,
    getMemoryUsageRecorder,
    logger,
    getMemoryStore,
    getMemoryWriter,
    getWorkspaceRoot,
  } = deps;

  return {
    search: async (
      query: string,
      optionsOrMaxResults?: unknown,
    ): Promise<MemorySearchResult> => {
      const reader = getMemorySearch();
      if (!reader) {
        return {
          hits: [] as [],
          bm25Only: true as const,
          scope: 'global',
          error: 'Memory search service not available',
        };
      }

      const { workspaceRoot, scope, noWorkspace, validatedOpts } =
        resolveSearchScope(optionsOrMaxResults, getWorkspaceRoot);
      const maxResults =
        typeof optionsOrMaxResults === 'number'
          ? optionsOrMaxResults
          : (validatedOpts?.maxResults ?? 10);

      if (noWorkspace) {
        // A workspace-scoped request never widens to every workspace: without
        // a workspace root there is nothing to search.
        return {
          hits: [],
          bm25Only: true,
          scope: 'workspace',
          reason: 'no_workspace',
          message: NO_WORKSPACE_MESSAGE,
        };
      }

      try {
        const result = await reader.search(
          query,
          maxResults,
          workspaceRoot === undefined
            ? { kind: 'all-workspaces' }
            : { kind: 'workspace', root: workspaceRoot },
        );
        try {
          getMemoryUsageRecorder?.()?.recordUse(
            result.hits.map((hit) => hit.memoryId),
          );
        } catch (error: unknown) {
          logger?.warn('ptah.memory.search use recording failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return { ...result, scope };
      } catch (err) {
        return {
          hits: [] as [],
          bm25Only: true as const,
          scope,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    list: async (options?: {
      tier?: string;
      limit?: number;
      offset?: number;
    }) => {
      const lister = getMemoryStore();
      if (!lister) {
        return {
          memories: [] as [],
          total: 0 as const,
          error: 'Memory store not available',
        };
      }
      try {
        return lister.listAll(
          getWorkspaceRoot(),
          options?.tier,
          options?.limit ?? 50,
          options?.offset ?? 0,
        );
      } catch (err) {
        return {
          memories: [] as [],
          total: 0 as const,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    purgeBySubjectPattern: async (
      pattern: string,
      mode: 'substring' | 'like',
    ) => {
      const writer = getMemoryWriter();
      if (!writer) {
        return { deleted: 0 as const, error: 'Memory writer not available' };
      }
      if (pattern.trim() === '') {
        return { deleted: 0 as const, error: 'Pattern must not be empty' };
      }
      if (mode !== 'substring' && mode !== 'like') {
        return { deleted: 0 as const, error: 'Invalid mode' };
      }
      const workspaceRoot = getWorkspaceRoot();
      if (!workspaceRoot) {
        return {
          deleted: 0 as const,
          error:
            'No active workspace; cross-workspace purge is not permitted from MCP',
        };
      }
      try {
        const deleted = writer.purgeBySubjectPattern(
          pattern,
          mode,
          workspaceRoot,
        );
        return { deleted };
      } catch (err) {
        return {
          deleted: 0 as const,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}
