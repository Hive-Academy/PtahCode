/**
 * Code namespace builder — exposes ptah.code.searchSymbols, ptah.code.reindex
 * and ptah.code.ensureIndexFresh as execute_code namespace tools so agents can
 * search indexed code symbols and keep the index current.
 *
 * Services resolved lazily via getter functions for graceful degradation when
 * SQLite / CodeSymbolIndexer is not registered.
 *
 * Index freshness (TASK_2026_559 User Decision 1): the first symbol call that
 * finds the index empty or older than {@link CODE_INDEX_STALE_MS} starts a
 * governed background reindex and returns without waiting for it.
 *
 * Coverage (TASK_2026_559 Batch 24b): a search carries the index's live
 * `coverage` (`updating` / `current` / `incomplete`, or `unknown` in a new
 * host session) before its hits, and a file in a language the index does not
 * hold is answered `unsupported-language` instead of an empty search or a
 * reindex that pretends to have scanned it.
 */

import { realpath } from 'fs/promises';
import * as path from 'path';
import type {
  CodeIndexFreshness,
  IMemoryReader,
  ICodeSymbolReader,
  MemoryHit,
} from '@ptah-extension/memory-contracts';
import {
  withCoverageVerdict,
  type LanguageCoverage,
  type UnsupportedLanguageAnswer,
} from '@ptah-extension/platform-core';
import {
  classifyFileForCoverage,
  languageForExtension,
  supportedLanguagesFor,
  type CodeSymbolIndexer,
} from '@ptah-extension/workspace-intelligence';
import type { AstCodeInsights } from '../types';
import {
  handleGrep,
  type GrepArgs,
  type GrepReply,
} from '../mcp-core/nav/grep';
import {
  handleReadSymbol,
  type ReadSymbolArgs,
} from '../mcp-core/nav/read-symbol';
import {
  shapeSymbolHits,
  symbolCandidateCount,
  type RawSymbolHit,
  type ShapedSymbolHit,
} from './symbol-hit-format';

/**
 * An index whose newest symbol is older than this is stale. It is also the
 * shortest gap between two lazy background runs for one workspace root, so a
 * run that leaves the index empty (no source files, every file failed) is not
 * restarted by every symbol call.
 */
export const CODE_INDEX_STALE_MS = 24 * 60 * 60 * 1000;

export interface CodeNamespaceDependencies {
  /**
   * Dedicated hybrid (BM25 + vector) search over the code_symbols index.
   * Present in SQLite-backed runtimes (Electron); preferred when available.
   */
  getCodeSymbolSearch?: () => ICodeSymbolReader | undefined;
  getMemorySearch: () => IMemoryReader | undefined;
  /** The host-validated memory root, empty when no workspace is available. */
  getMemoryRoot?: () => string;
  getSymbolIndexer: () => CodeSymbolIndexer | undefined;
  /** The root symbol searches run against (may be the caller-declared root). */
  getWorkspaceRoot: () => string;
  /**
   * Workspace roots the host itself recorded (session and platform folders),
   * never a caller-declared value. A reindex writes to the index, so it runs
   * only when the searched root is exactly one of these.
   */
  getHostWorkspaceRoots: () => readonly string[];
  /**
   * Roots `grep` and `readSymbol` may read: the host roots plus the roots the
   * host recorded for the current caller (a lane's validated working
   * directory). Defaults to {@link getHostWorkspaceRoots}.
   */
  getNavReadRoots?: () => readonly string[];
  /**
   * Root of `grep` and `readSymbol`: the session root, or `undefined` when no
   * workspace is open. Unlike `getWorkspaceRoot` there is no home-directory
   * fallback, so a free-text search never walks the home directory.
   */
  getNavWorkspaceRoot?: () => string | undefined;
  /** Tree-sitter outline of an absolute file path, for `grep` and `readSymbol`. */
  analyze?: (absolutePath: string) => Promise<AstCodeInsights>;
  logger: {
    warn(message: string, metadata?: Record<string, unknown>): void;
  };
  /** Clock in epoch ms; injected by specs. Defaults to `Date.now`. */
  now?: () => number;
}

/**
 * One search hit. The index fields (`subject`, absolute `filePath`,
 * `symbolName`, `text`) stay for `execute_code` callers; the navigation
 * fields (`file`, `name`, lines, `signature`, `extract`) were added by
 * TASK_2026_2299 and are what the MCP tool returns.
 */
export type SymbolHit = ShapedSymbolHit;

/**
 * How current the symbol index is, returned with every symbol search so a
 * caller can tell "0 hits, the index is stale" from "0 hits, not found".
 */
export interface IndexFreshnessStatus {
  /** Symbols indexed under the searched root; `null` when freshness is unknown. */
  readonly symbolCount: number | null;
  /** Ms since the newest symbol was written; `null` when unknown or empty. */
  readonly indexAgeMs: number | null;
  /** This call started a background reindex. */
  readonly reindexStarted: boolean;
  /** A background reindex of this root is running. */
  readonly reindexInFlight: boolean;
}

/**
 * Key order is the wire order: the freshness and coverage blocks come before
 * the unbounded `hits`, so a budget cut of a long answer never removes them.
 */
export interface SymbolSearchResult {
  index: IndexFreshnessStatus;
  /** What the index covers right now; `unknown` never reads as complete. */
  coverage: LanguageCoverage;
  bm25Only: boolean;
  /** Hits whose source file could not be read for a signature or extract; absent when 0. */
  extractUnavailable?: number;
  hits: readonly SymbolHit[];
}

export interface SymbolSearchError {
  index: IndexFreshnessStatus;
  coverage: LanguageCoverage;
  bm25Only: true;
  error: string;
  hits: [];
}

/** A single-file reindex, awaited. */
export interface ReindexResult {
  /**
   * The file's own one-file coverage, first: a recovered parse reads
   * `failed`, an unknown parse quality `unchecked`, a skipped file
   * `excluded` — never a bare zero-error success.
   */
  coverage: LanguageCoverage;
  filesScanned: number;
  symbolsIndexed: number;
  errors: number;
  durationMs: number;
}

/**
 * A full reindex, started in the background (it can outlast a client's tool
 * timeout). `started` is false when a run for this root was already running.
 */
export interface ReindexStarted {
  started: boolean;
  symbolCount: number | null;
  indexAgeMs: number | null;
  reindexInFlight: boolean;
}

export interface ReindexError {
  error: string;
}

export interface CodeNamespace {
  /**
   * A `filePath` whose language is recognised but not in the index is
   * answered `unsupported-language` without searching.
   */
  searchSymbols(
    query: string,
    options?: { maxResults?: number; filePath?: string },
  ): Promise<
    SymbolSearchResult | SymbolSearchError | UnsupportedLanguageAnswer
  >;

  /**
   * `filePath` reindexes one file and waits; no `filePath` starts a full run
   * in the background. A full run is forced (TASK_2026_2312_c3ef D5): every
   * file is parsed even when its stored fingerprint shows no change. A file
   * the index cannot hold is answered `unsupported-language`: nothing is
   * deleted and nothing is counted.
   */
  reindex(options?: {
    filePath?: string;
  }): Promise<
    ReindexResult | ReindexStarted | ReindexError | UnsupportedLanguageAnswer
  >;

  /**
   * Reads the index freshness and, when the index is stale, starts a governed
   * background reindex without waiting for it. Never rejects.
   */
  ensureIndexFresh(): Promise<IndexFreshnessStatus>;

  /**
   * Free-text search of the workspace, the same engine and plain-text answer
   * as the `ptah_grep` tool. The root is the session workspace;
   * `workspaceRoot` is refused. Throws the tool's error text on a failed call.
   */
  grep(args: NavCallArgs<GrepArgs>): Promise<string>;

  /**
   * Reads one declaration by name, or a line range, the same as the
   * `ptah_read_symbol` tool. The root is the session workspace;
   * `workspaceRoot` is refused. Throws the tool's error text on a failed call.
   */
  readSymbol(args: NavCallArgs<ReadSymbolArgs>): Promise<string>;
}

/** Arguments of a Code Mode nav call: those of the tool, minus `workspaceRoot`. */
export type NavCallArgs<T> = Omit<T, 'workspaceRoot'>;

export function buildCodeNamespace(
  deps: CodeNamespaceDependencies,
): CodeNamespace {
  const {
    getCodeSymbolSearch,
    getMemorySearch,
    getSymbolIndexer,
    getWorkspaceRoot,
    getHostWorkspaceRoots,
    getNavReadRoots = getHostWorkspaceRoots,
    getNavWorkspaceRoot,
    analyze,
    logger,
  } = deps;
  const now = deps.now ?? Date.now;

  /**
   * The canonical path of `root` when it is a nav read root
   * (`getNavReadRoots`, by default the host-recorded roots) or a directory
   * inside one, else `undefined`. The caller uses the returned path, so the
   * checked location is the one that is searched.
   */
  async function resolveInsideNavRoot(
    root: string,
  ): Promise<string | undefined> {
    const canonical = async (value: string): Promise<string> => {
      try {
        return await realpath(value);
      } catch {
        return path.resolve(value);
      }
    };
    const target = await canonical(root);
    for (const host of getNavReadRoots()) {
      const relative = path.relative(await canonical(host), target);
      // A parent segment is `..` or `..` plus a separator: a folder whose
      // name only starts with two dots (`..project`) is a valid descendant.
      const leavesRoot =
        relative === '..' ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative);
      if (!leavesRoot) {
        return target;
      }
    }
    return undefined;
  }

  /**
   * One nav call: the tool's own handler, so the tool and Code Mode cannot
   * drift. `workspaceRoot` is refused because the MCP tool checks it against
   * the open folders and a Code Mode call has no such check.
   */
  async function runNav(
    toolName: string,
    handler: (
      args: unknown,
      navDeps: {
        analyze: (absolutePath: string) => Promise<AstCodeInsights>;
        defaultWorkspaceRoot: () => Promise<string | undefined>;
      },
    ) => Promise<GrepReply>,
    args: unknown,
  ): Promise<string> {
    if (!analyze || !getNavWorkspaceRoot) {
      throw new Error(`ptah.code: ${toolName} is not available in this host`);
    }
    // One read of the caller's object: a getter or Proxy cannot show a
    // different `workspaceRoot` to this check and to the handler's schema.
    const snapshot: unknown =
      typeof args === 'object' && args !== null ? { ...args } : args;
    if (
      typeof snapshot === 'object' &&
      snapshot !== null &&
      (snapshot as { workspaceRoot?: unknown }).workspaceRoot !== undefined
    ) {
      throw new Error(
        `ptah.code: "workspaceRoot" is not supported; ${toolName} runs in the current workspace`,
      );
    }
    // The session root can come from a caller-declared tier (an MCP URL
    // segment). The MCP tools refuse a declared root outside the open
    // folders; so does this call, rather than search the wrong tree.
    const declaredRoot = getNavWorkspaceRoot();
    const root =
      declaredRoot === undefined
        ? undefined
        : await resolveInsideNavRoot(declaredRoot);
    if (declaredRoot !== undefined && root === undefined) {
      throw new Error(
        `ptah.code: the workspace '${declaredRoot}' is not an open folder of this host or a directory inside one, so ${toolName} did not run`,
      );
    }
    const reply = await handler(snapshot, {
      analyze,
      defaultWorkspaceRoot: async () => root,
    });
    if (reply.isError) {
      throw new Error(reply.text);
    }
    return reply.text;
  }

  /** When the last background run for a root started (epoch ms). */
  const lastRunStartedAt = new Map<string, number>();

  /**
   * `root` when the host itself recorded it, else `undefined`. Exact string
   * equality: the index is keyed by the root string, so a reindex under any
   * other spelling would not refresh the rows the search reads.
   */
  function hostOwned(root: string): string | undefined {
    if (root.trim() === '') return undefined;
    return getHostWorkspaceRoots().includes(root) ? root : undefined;
  }

  /** The reader's freshness for `root`; `undefined` when the reader cannot report it. */
  async function readFreshness(
    root: string,
  ): Promise<CodeIndexFreshness | undefined> {
    const reader = getCodeSymbolSearch?.();
    if (!reader?.getIndexFreshness) return undefined;
    return reader.getIndexFreshness(root);
  }

  /**
   * {@link readFreshness} for a result that reports a run already admitted:
   * a failed read yields unknown freshness instead of replacing the start
   * acknowledgment with an error.
   */
  async function readAdvisoryFreshness(
    root: string,
  ): Promise<CodeIndexFreshness | undefined> {
    try {
      return await readFreshness(root);
    } catch {
      // degradation-audit: reported — the reindex was already admitted, so a
      // failed advisory read is logged at warn and reported as unknown
      // freshness alongside the real start state. Fixed text: store errors can
      // carry paths.
      logger.warn(
        '[ptah.code] index freshness read failed after reindex admission; freshness reported as unknown',
      );
      return undefined;
    }
  }

  /**
   * A full census is already owned for `root` when the indexer has one
   * (this namespace or any other caller, same path identity).
   */
  function runIsActive(root: string): boolean {
    const indexer = getSymbolIndexer();
    return indexer !== undefined && indexer.isIndexing(root);
  }

  function ageOf(freshness: CodeIndexFreshness | undefined): number | null {
    if (freshness === undefined || freshness.newestUpdatedAt === null) {
      return null;
    }
    return Math.max(0, now() - freshness.newestUpdatedAt);
  }

  /** Empty without a validated run, or older than the threshold. An unknown age is never stale. */
  function isStale(freshness: CodeIndexFreshness): boolean {
    if (freshness.symbolCount === 0) {
      // A root a complete run validated — even one that wrote no symbols —
      // is not stale (TASK_2026_2312_c3ef D2): without this, every tool call
      // on a zero-symbol root would start another run.
      return (freshness.validatedAt ?? null) === null;
    }
    const age = ageOf(freshness);
    return age !== null && age > CODE_INDEX_STALE_MS;
  }

  /**
   * Starts `indexWorkspace` without awaiting it. The indexer records the
   * census synchronously, before its first `await`, so {@link runIsActive}
   * is true before this returns and clears when that census settles.
   * A lazy run is `userInitiated: false` and so waits on the background-work
   * governor before each batch; it is never awaited from inside a tool call,
   * which would make the generating turn wait for itself (TASK_2026_437).
   *
   * A user-initiated full reindex also sets `force` (TASK_2026_2312_c3ef D5):
   * an agent asked for it, so every file is parsed even when its stored
   * fingerprint shows no change. The lazy run never forces, so its options
   * stay exactly as before.
   *
   * `indexWorkspace` is called synchronously (inside the executor), because
   * it begins its run before its first `await`: coverage read right after
   * this returns already says `updating`. A synchronous throw still becomes
   * a rejection of the chain below.
   */
  function startBackgroundRun(
    indexer: CodeSymbolIndexer,
    root: string,
    userInitiated: boolean,
  ): void {
    lastRunStartedAt.set(root, now());
    void new Promise<unknown>((resolve) =>
      resolve(
        indexer.indexWorkspace(root, {
          userInitiated,
          ...(userInitiated ? { force: true } : {}),
        }),
      ),
    ).catch((error: unknown) => {
      // degradation-audit: reported — a background reindex failure is logged
      // at warn and never reaches the tool call that started it. Fixed text:
      // indexer errors can carry file paths, so only the error name is kept.
      if (isAbortError(error)) return;
      logger.warn('[ptah.code] background code-symbol reindex failed', {
        errorName: error instanceof Error ? error.name : typeof error,
        userInitiated,
      });
    });
  }

  /**
   * The indexer's live coverage of `root`. No indexer on this host means
   * nothing can say what the rows cover: `unknown`, never clean.
   */
  function readCoverage(root: string): LanguageCoverage {
    const indexer = getSymbolIndexer();
    if (indexer === undefined) return unknownIndexCoverage();
    try {
      return indexer.getCoverage(root);
    } catch {
      // degradation-audit: reported — coverage is advisory beside the hits:
      // a failed read is logged at warn and reported as unknown coverage,
      // which never reads as complete. Fixed text: indexer errors can carry
      // paths.
      logger.warn(
        '[ptah.code] code index coverage read failed; coverage reported as unknown',
      );
      return unknownIndexCoverage();
    }
  }

  async function checkFreshness(
    searchRoot: string,
  ): Promise<IndexFreshnessStatus> {
    const freshness = await readFreshness(searchRoot);
    const hostRoot = hostOwned(searchRoot);
    const indexer = getSymbolIndexer();
    let reindexStarted = false;
    if (
      freshness !== undefined &&
      indexer !== undefined &&
      hostRoot !== undefined &&
      !runIsActive(hostRoot) &&
      isStale(freshness) &&
      !startedWithinThreshold(hostRoot)
    ) {
      startBackgroundRun(indexer, hostRoot, false);
      reindexStarted = true;
    }
    return {
      symbolCount: freshness?.symbolCount ?? null,
      indexAgeMs: ageOf(freshness),
      reindexStarted,
      reindexInFlight: runIsActive(searchRoot),
    };
  }

  function startedWithinThreshold(root: string): boolean {
    const startedAt = lastRunStartedAt.get(root);
    return startedAt !== undefined && now() - startedAt < CODE_INDEX_STALE_MS;
  }

  async function ensureIndexFresh(): Promise<IndexFreshnessStatus> {
    // Captured before the read so a failure still reports this root's own
    // run state, which the namespace knows independently of the database.
    let searchRoot: string | undefined;
    try {
      searchRoot = getWorkspaceRoot();
      return await checkFreshness(searchRoot);
    } catch {
      // degradation-audit: reported — freshness is advisory: a failed read is
      // logged at warn and reported as unknown freshness, which never starts a
      // reindex; a run already in flight for the root is still reported.
      // Fixed text: store errors can carry paths.
      logger.warn(
        '[ptah.code] index freshness check failed; freshness reported as unknown',
      );
      return {
        symbolCount: null,
        indexAgeMs: null,
        reindexStarted: false,
        reindexInFlight: searchRoot !== undefined && runIsActive(searchRoot),
      };
    }
  }

  return {
    async searchSymbols(query, options = {}) {
      if (options.filePath != null) {
        const unsupported = unsupportedFileAnswer(options.filePath, 'search');
        if (unsupported !== undefined) return unsupported;
      }
      const maxResults = options.maxResults ?? 20;
      const workspaceRoot = getWorkspaceRoot();
      const index = await ensureIndexFresh();
      // Read after the freshness check, so a run it started reads
      // `updating`, and again once the rows were read (see spanningRead).
      const coverageBefore = readCoverage(workspaceRoot);
      const coverageNow = (): LanguageCoverage =>
        spanningRead(coverageBefore, readCoverage(workspaceRoot));

      // Preferred path: dedicated hybrid search over the code_symbols index.
      const codeReader = getCodeSymbolSearch?.();
      if (codeReader) {
        try {
          const page = await codeReader.searchSymbols(
            query,
            symbolCandidateCount(maxResults),
            workspaceRoot,
          );
          const raw: RawSymbolHit[] = page.hits
            .filter((h) =>
              options.filePath != null
                ? h.filePath.includes(options.filePath)
                : true,
            )
            .map((h) => ({
              subject: h.subject,
              filePath: h.filePath,
              symbolName: h.symbolName,
              kind: h.kind,
              text: h.text,
              score: h.score,
            }));
          return {
            index,
            coverage: coverageNow(),
            bm25Only: page.bm25Only ?? false,
            ...(await shapedHits(raw, query, maxResults, workspaceRoot)),
          };
        } catch (err) {
          return {
            index,
            coverage: coverageNow(),
            bm25Only: true as const,
            error: err instanceof Error ? err.message : String(err),
            hits: [] as [],
          };
        }
      }

      // Fallback: filter generic memory hits for legacy `code:` subjects.
      // Retained for runtimes where the dedicated reader is not registered.
      const memoryRoot = deps.getMemoryRoot?.() ?? workspaceRoot;
      if (!memoryRoot.trim() || memoryRoot !== workspaceRoot) {
        return { index, coverage: coverageNow(), bm25Only: true, hits: [] };
      }
      const reader = getMemorySearch();
      if (!reader) {
        return {
          index,
          coverage: coverageNow(),
          bm25Only: true as const,
          error: 'Code symbol search service not available',
          hits: [] as [],
        };
      }
      try {
        const page = await reader.search(
          query,
          symbolCandidateCount(maxResults),
          { kind: 'workspace', root: workspaceRoot },
        );
        const codeHits = page.hits.filter(
          (hit: MemoryHit) =>
            hit.tier === 'archival' &&
            typeof hit.subject === 'string' &&
            hit.subject.startsWith('code:'),
        );
        const raw: RawSymbolHit[] = codeHits
          .filter((h) =>
            options.filePath != null
              ? (h.subject ?? '').includes(options.filePath)
              : true,
          )
          .map((h) => ({
            subject: h.subject,
            filePath: subjectToFilePath(h.subject),
            symbolName: subjectToSymbolName(h.subject),
            kind: '',
            text: h.chunkText,
            score: h.score,
          }));
        return {
          index,
          coverage: coverageNow(),
          bm25Only: page.bm25Only ?? false,
          ...(await shapedHits(raw, query, maxResults, workspaceRoot)),
        };
      } catch (err) {
        return {
          index,
          coverage: coverageNow(),
          bm25Only: true as const,
          error: err instanceof Error ? err.message : String(err),
          hits: [] as [],
        };
      }
    },

    async reindex(options = {}) {
      const indexer = getSymbolIndexer();
      if (!indexer) {
        return {
          error: 'CodeSymbolIndexer not available (SQLite may be disabled)',
        };
      }
      try {
        const workspaceRoot = hostOwned(getWorkspaceRoot());
        if (workspaceRoot === undefined) {
          return {
            error:
              'Reindex runs only for a workspace folder this host opened; the current workspace root is not one of them',
          };
        }
        if (options.filePath != null) {
          const unsupported = unsupportedFileAnswer(
            options.filePath,
            'reindex',
          );
          if (unsupported !== undefined) return unsupported;
          const stats = await indexer.reindexFile(
            options.filePath,
            workspaceRoot,
          );
          return {
            coverage: stats.coverage,
            filesScanned: 1,
            symbolsIndexed: stats.symbolsIndexed,
            errors: stats.errors,
            durationMs: stats.durationMs,
          };
        }
        // A full run can take minutes, past a client's tool timeout, so it
        // starts in the background and this returns at once. It is
        // user-initiated: the agent asked for it, and a governed run would wait
        // for the very turn that requested it to end (TASK_2026_437).
        const started = !runIsActive(workspaceRoot);
        if (started) {
          startBackgroundRun(indexer, workspaceRoot, true);
        }
        const freshness = await readAdvisoryFreshness(workspaceRoot);
        return {
          started,
          symbolCount: freshness?.symbolCount ?? null,
          indexAgeMs: ageOf(freshness),
          reindexInFlight: runIsActive(workspaceRoot),
        };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    },

    ensureIndexFresh,

    grep: (args) => runNav('grep', handleGrep, args),

    readSymbol: (args) => runNav('readSymbol', handleReadSymbol, args),
  };
}

/**
 * Starts `code.ensureIndexFresh()` without waiting for it, for lookups the
 * symbol index answers outside `searchSymbols` (definitions). The namespace
 * layer wires it, so the direct MCP tool and `execute_code` share it.
 * `ensureIndexFresh` never rejects, but a namespace that failed to build is a
 * proxy whose methods throw synchronously, so the call runs inside a promise
 * chain and can never fail or delay the lookup.
 */
export function startIndexFreshnessCheck(
  code: Pick<CodeNamespace, 'ensureIndexFresh'>,
  logger: { debug(message: string, ...args: unknown[]): void },
): void {
  void Promise.resolve()
    .then(() => code.ensureIndexFresh())
    .catch(() => {
      // degradation-audit: reported — freshness is advisory and must never
      // fail the lookup that triggered it; the failure is logged at debug with
      // fixed text (namespace errors can carry paths).
      logger.debug('[ptah.code] index freshness check could not start');
    });
}

/**
 * The ranked, shaped hits and the `extractUnavailable` count (only when
 * some source file could not be read), in wire order before `hits`.
 */
async function shapedHits(
  raw: readonly RawSymbolHit[],
  query: string,
  maxResults: number,
  workspaceRoot: string,
): Promise<{ extractUnavailable?: number; hits: SymbolHit[] }> {
  const { hits, extractUnavailable } = await shapeSymbolHits(
    raw,
    query,
    maxResults,
    workspaceRoot,
  );
  return extractUnavailable > 0 ? { extractUnavailable, hits } : { hits };
}

/**
 * The coverage of a search that read rows between two coverage reads. A
 * write that was pending when the read began may have cleared rows the
 * search then missed, even if it has finished by now, so the answer stays
 * `updating` (or worse); otherwise the later read stands.
 */
function spanningRead(
  before: LanguageCoverage,
  after: LanguageCoverage,
): LanguageCoverage {
  if (before.state !== 'updating' || after.state !== 'current') return after;
  return withCoverageVerdict({ ...after, state: 'updating' });
}

/**
 * Coverage when no indexer can describe the rows (a host without one, or a
 * failed read): nothing was enumerated, so it is never clean.
 */
function unknownIndexCoverage(): LanguageCoverage {
  return withCoverageVerdict({
    supportedLanguages: supportedLanguagesFor('codeIndex'),
    census: 'unknown',
    analyzed: null,
    unchecked: null,
    failed: null,
    unsupported: null,
    unrecognised: null,
    nonSource: null,
    excluded: null,
    omittedByCap: null,
  });
}

/**
 * The `unsupported-language` answer for a file the code index cannot hold,
 * or `undefined` when it can. A search filter is answered only when its
 * extension names a recognised language without `codeIndex` (a filter
 * without one, such as a directory, is an ordinary substring filter); a
 * reindex target is answered whenever its extension is not indexable.
 */
function unsupportedFileAnswer(
  filePath: string,
  use: 'search' | 'reindex',
): UnsupportedLanguageAnswer | undefined {
  const fileClass = classifyFileForCoverage(filePath, 'codeIndex');
  if (fileClass === 'eligible') return undefined;
  if (use === 'search' && fileClass !== 'unsupported') return undefined;
  const extension = path.extname(filePath).toLowerCase();
  const language =
    languageForExtension(extension) ??
    (extension === '' ? 'unknown' : extension);
  const supportedLanguages = supportedLanguagesFor('codeIndex');
  const subject =
    language === extension || language === 'unknown'
      ? `Files with extension "${extension}"`
      : `${language} files (${extension})`;
  const outcome =
    use === 'search'
      ? 'have no symbols in the code symbol index on this host, so nothing was searched'
      : 'are not indexed by the code symbol index on this host, so nothing was reindexed';
  return {
    status: 'unsupported-language',
    language,
    supportedLanguages,
    message:
      `${subject} ${outcome}. Indexed languages: ${supportedLanguages.join(', ')}. ` +
      'Use ptah_search_files or Grep for this file.',
  };
}

/** The indexer's clean stop (governor abort on shutdown, or a signal). */
function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/** Parse the file path from a legacy `code:<path>#<name>` memory subject. */
function subjectToFilePath(subject: string | null): string {
  if (!subject) return '';
  const withoutPrefix = subject.startsWith('code:')
    ? subject.slice('code:'.length)
    : subject;
  const hashIdx = withoutPrefix.lastIndexOf('#');
  return hashIdx >= 0 ? withoutPrefix.slice(0, hashIdx) : withoutPrefix;
}

/** Parse the symbol name from a legacy `code:<path>#<name>` memory subject. */
function subjectToSymbolName(subject: string | null): string {
  if (!subject) return '';
  const hashIdx = subject.lastIndexOf('#');
  return hashIdx >= 0 ? subject.slice(hashIdx + 1) : '';
}
