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
 * for another scope, like the MCP tool ptah_memory_search. ptah.memory.list
 * follows the same rule. Purge always uses the open workspace. All three
 * operations share the checkout mapping for that workspace, while an explicit
 * search root stays literal.
 * Zod validation is applied at the MCP boundary for MemorySearchOptions.
 */

import { z } from 'zod';
import { getCallerCapability } from '../mcp-core/mcp-request-context';
import type {
  IMemoryReader,
  IMemoryLister,
  IMemoryUsageRecorder,
  MemoryHit,
  MemoryReadScope,
  MemoryRecord,
} from '@ptah-extension/memory-contracts';
import {
  checkoutMemoryScope,
  type CheckoutMemoryScope,
  type IMemoryWriter,
} from '@ptah-extension/platform-core';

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
 * - `maxResults` — maximum hits to return (default: 10, integer from 1 to 50).
 *
 * `workspaceRoot` wins over both `workspace` and `global`.
 */
export interface MemorySearchOptions {
  workspace?: boolean;
  workspaceRoot?: string;
  global?: boolean;
  maxResults?: number;
}

/** Largest `maxResults` of `ptah_memory_search`, the memory namespace's cap. */
export const MEMORY_SEARCH_MAX_RESULTS = 50;

/** Added to a `ptah_memory_search` result whose `global: true` was not applied. */
export const MEMORY_SEARCH_WORKSPACE_ONLY_NOTE =
  'Searched the active workspace: searching all workspaces needs a privileged caller.';

/** Added to a `ptah.memory.list` result whose `global: true` was not applied. */
export const MEMORY_LIST_WORKSPACE_ONLY_NOTE =
  'Listed the active workspace: listing all workspaces needs a privileged caller.';

/**
 * Added to a `ptah_memory_search` result whose explicit `workspaceRoot` was not
 * applied; names the active root that was searched instead, if one is open.
 */
export function memorySearchActiveRootNote(
  activeRoot: string | undefined,
): string {
  return activeRoot
    ? `Searched the active workspace (${activeRoot}): searching another workspaceRoot needs a privileged caller.`
    : 'No workspace root was searched: searching another workspaceRoot needs a privileged caller.';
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
  maxResults: z
    .number()
    .int()
    .positive()
    .max(MEMORY_SEARCH_MAX_RESULTS)
    .optional(),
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
      note?: string;
      /** Explains `reason` and how to search all workspaces on purpose. */
      message?: string;
    }
  | {
      hits: [];
      bm25Only: true;
      scope: 'global' | 'workspace';
      note?: string;
      error: string;
    };

/**
 * Options bag for ptah.memory.list. Lists the caller's workspace unless
 * `global: true` asks for the memories of all workspaces.
 */
export interface MemoryListOptions {
  tier?: string;
  limit?: number;
  offset?: number;
  global?: boolean;
}

export type MemoryListResult =
  | {
      memories: readonly MemoryRecord[];
      total: number;
      /** Present only when the caller's workspace was to be listed but none was open. */
      reason?: 'no_workspace';
      /** Explains `reason` and how to list all workspaces on purpose. */
      message?: string;
      /** Present when `global: true` was ignored for a non-privileged caller. */
      note?: string;
    }
  | { memories: []; total: 0; error: string };

export interface MemoryNamespace {
  search(
    query: string,
    optionsOrMaxResults?: unknown,
  ): Promise<MemorySearchResult>;
  list(options?: MemoryListOptions): Promise<MemoryListResult>;
  purgeBySubjectPattern(
    pattern: string,
    mode: 'substring' | 'like',
  ): Promise<{ deleted: number } | { deleted: 0; error: string }>;
}

/** The storage keys of the open folder; an open worktree has its old key too. */
function openMemoryScope(root: string): CheckoutMemoryScope | undefined {
  return root?.trim() ? checkoutMemoryScope(root) : undefined;
}

/** Validate the count before resolving an explicit root, global opt-in or open folder. */
function resolveSearchScope(
  optionsOrMaxResults: unknown,
  getWorkspaceRoot: () => string,
):
  | {
      readScope: MemoryReadScope;
      scope: 'workspace' | 'global';
      noWorkspace: boolean;
      validatedOpts: MemorySearchOptions;
      note?: string;
    }
  | { error: string } {
  const options =
    typeof optionsOrMaxResults === 'number'
      ? { maxResults: optionsOrMaxResults }
      : optionsOrMaxResults;
  const parsed = MemorySearchOptionsSchema.safeParse(
    options === undefined ? {} : options,
  );
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) =>
        issue.path.length > 0
          ? `${issue.path.join('.')}: ${issue.message}`
          : issue.message,
      )
      .join('; ');
    return { error: `Invalid search options: ${issues}` };
  }
  const validatedOpts = parsed.data;

  const privileged = getCallerCapability() === 'privileged';
  if (privileged && validatedOpts.workspaceRoot !== undefined) {
    return {
      readScope: { kind: 'workspace', root: validatedOpts.workspaceRoot },
      scope: 'workspace',
      noWorkspace: false,
      validatedOpts,
    };
  }

  if (privileged && validatedOpts.global === true) {
    return {
      readScope: { kind: 'all-workspaces' },
      scope: 'global',
      noWorkspace: false,
      validatedOpts,
    };
  }

  const open = openMemoryScope(getWorkspaceRoot());
  // `workspaceRoot` wins over `global`, so its note takes precedence too.
  const note =
    validatedOpts.workspaceRoot !== undefined
      ? memorySearchActiveRootNote(open?.root)
      : validatedOpts.global
        ? MEMORY_SEARCH_WORKSPACE_ONLY_NOTE
        : undefined;
  return {
    readScope: { kind: 'workspace', ...(open ?? { root: '' }) },
    scope: 'workspace',
    noWorkspace: !open,
    note,
    validatedOpts,
  };
}

const NO_WORKSPACE_MESSAGE =
  'No workspace is open, so no memories were searched. To search the memories of all workspaces on purpose, pass global: true.';

const NO_WORKSPACE_LIST_MESSAGE =
  'No workspace is open, so no memories were listed. To list the memories of all workspaces on purpose, pass global: true.';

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
      const resolved = resolveSearchScope(
        optionsOrMaxResults,
        getWorkspaceRoot,
      );
      if ('error' in resolved) {
        return {
          hits: [],
          bm25Only: true,
          scope: 'workspace',
          error: resolved.error,
        };
      }
      const { readScope, scope, noWorkspace, validatedOpts } = resolved;
      const maxResults = validatedOpts.maxResults ?? 10;

      const scopeInfo = resolved.note
        ? { scope, note: resolved.note }
        : { scope };
      const reader = getMemorySearch();
      if (!reader) {
        return {
          hits: [] as [],
          bm25Only: true as const,
          ...scopeInfo,
          error: 'Memory search service not available',
        };
      }

      if (noWorkspace) {
        // A workspace-scoped request never widens to every workspace: without
        // a workspace root there is nothing to search.
        return {
          hits: [],
          bm25Only: true,
          ...scopeInfo,
          reason: 'no_workspace',
          message: NO_WORKSPACE_MESSAGE,
        };
      }

      try {
        const result = await reader.search(query, maxResults, readScope);
        try {
          getMemoryUsageRecorder?.()?.recordUse(
            result.hits.map((hit) => hit.memoryId),
          );
        } catch (error: unknown) {
          logger?.warn('ptah.memory.search use recording failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return { ...result, ...scopeInfo };
      } catch (err) {
        return {
          hits: [] as [],
          bm25Only: true as const,
          ...scopeInfo,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    list: async (options?: MemoryListOptions): Promise<MemoryListResult> => {
      const lister = getMemoryStore();
      if (!lister) {
        return {
          memories: [] as [],
          total: 0 as const,
          error: 'Memory store not available',
        };
      }
      // The store reads a blank root as "every workspace", so only an explicit
      // `global: true` from a privileged caller may reach it without a root,
      // the same gate that `resolveSearchScope` applies to search.
      const globalRequested = options?.global === true;
      const allWorkspaces =
        globalRequested && getCallerCapability() === 'privileged';
      const noteInfo =
        globalRequested && !allWorkspaces
          ? { note: MEMORY_LIST_WORKSPACE_ONLY_NOTE }
          : {};
      const open = allWorkspaces
        ? undefined
        : openMemoryScope(getWorkspaceRoot());
      if (!allWorkspaces && !open) {
        return {
          memories: [],
          total: 0,
          reason: 'no_workspace',
          message: NO_WORKSPACE_LIST_MESSAGE,
          ...noteInfo,
        };
      }
      try {
        const listed = lister.listAll(
          open?.root,
          options?.tier,
          options?.limit ?? 50,
          options?.offset ?? 0,
          ...(open?.legacyRoot === undefined
            ? []
            : [{ kind: 'unowned' as const, ...open }]),
        );
        return { ...listed, ...noteInfo };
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
      const open = openMemoryScope(getWorkspaceRoot());
      if (!open) {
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
          open.root,
          ...(open.legacyRoot === undefined ? [] : [open.legacyRoot]),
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
