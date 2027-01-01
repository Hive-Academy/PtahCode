/**
 * MemoryPromptInjector — prepends recalled memory hits to the session system prompt.
 *
 * Injection paths:
 *   - buildBlock(query, cwd): mid-session semantic recall (uses IMemoryReader)
 *   - buildSessionStartBlock(workspaceRoot, observationCount, corpusCount):
 *       session-start workspace memory roster (uses IMemoryLister), for a chat
 *       or a lane; `buildSubagentBlock(workspaceRoot)` is its short form
 *   - buildCorpusBlock(corpusName, budgetTokens): knowledge-agent priming —
 *       resolves the named corpus + its member memories and emits a 5-field
 *       summary block bounded by `0.9 × budget`. Used by `SdkQueryOptionsBuilder`
 *       when `sessionConfig.corpusName` is set.
 *
 * Bot runs use `buildBotBlock(query, access)` and
 * `buildBotSessionStartBlock(access, ...)`, which read only the admitted
 * partition through `IBotMemoryAccess`.
 *
 * Returns '' on error or 0 hits. The one exception is `MemoryOwnershipError`:
 * an ownership refusal is never degraded to an empty block and always
 * propagates (bot entries also throw it for a missing access or port).
 *
 * Privacy invariant:
 *   - session start: the subject and one fact line of each memory, plus corpus
 *     name/count, cross the boundary; never the rest of the memory
 *   - recall: the subject and the matched chunk text, up to the caps
 *   - corpus priming: subject, 5-field summaries and type, cleaned the same way
 *   - no tool_response_text, no JSONL excerpt
 *   - session-start and recall text is cleaned by `memory-block-renderer`
 *     (credentials, home paths, tags, line breaks) and capped in bytes
 *   - ordinary reads use the checkout and, only in a linked worktree, its
 *     own legacy rows. Bot reads use the partition of their access unchanged.
 */

import { injectable, inject } from 'tsyringe';
import {
  renderMemorySnapshot,
  renderRecallBlock,
  sanitizeMemoryText,
  type MemoryBlockAudience,
} from './memory-block-renderer';
import { PromptReadCache } from './prompt-read-cache';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  RRF_SEARCH_K,
  MIN_SOURCE_WEIGHT,
  assertAdmitted,
  type AdmittedBotAccess,
  type IBotMemoryAccess,
  type IMemoryReader,
  type IMemoryLister,
  type IMemoryUsageRecorder,
  type MemoryListPage,
  type MemoryPartition,
} from '@ptah-extension/memory-contracts';
import {
  PLATFORM_TOKENS,
  checkoutMemoryRoot,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';

const CORPUS_STORE_TOKEN = Symbol.for('PtahCorpusStore');

export interface CorpusMemberView {
  readonly id: string;
  readonly subject: string | null;
  readonly type: string;
  readonly request: string | null;
  readonly investigated: string | null;
  readonly learned: string | null;
  readonly completed: string | null;
  readonly nextSteps: string | null;
}

/**
 * Structural contract for the corpus reader injected via `Symbol.for('PtahCorpusStore')`.
 * Defined locally to keep agent-sdk from importing memory-curator directly —
 * the concrete `CorpusStore` satisfies this shape.
 */
export interface CorpusReader {
  getByName(
    name: string,
  ): { readonly id: string; readonly name: string } | null;
  getCorpusMemoriesForPriming(name: string): readonly CorpusMemberView[];
}

const MAX_HITS = 5;
const MIN_QUERY_LENGTH = 8;

/**
 * MemorySearchService's search() scores hits by Reciprocal Rank Fusion:
 * sum(weight / (RRF_SEARCH_K + rank)) over the contributing lists, with
 * per-source weights summing to 1 but NOT split evenly — the weight given
 * to BM25 vs. vector depends on query length (see MIN_SOURCE_WEIGHT's doc
 * comment). The maximum reachable score — a hit ranked #1 in every
 * contributing list — is 1 / (RRF_SEARCH_K + 1), e.g. 1/26 ≈ 0.0385 for
 * RRF_SEARCH_K = 25, regardless of the weight split (the weights still sum
 * to 1). The previous floor of 0.05 sat above that ceiling, so no hit could
 * ever qualify and recall never injected.
 *
 * The floor is set to the worst case of "ranked #1 in a single channel
 * alone": MIN_SOURCE_WEIGHT / (RRF_SEARCH_K + 1) ≈ 0.0115. Using the equal
 * 0.5/0.5 split instead would set the floor too high — a BM25-only top hit
 * on a query of 4+ tokens (BM25 weight 0.3) would then score below it and
 * be wrongly filtered. A memory that is the top hit of at least one
 * retrieval channel, under any weight split the search side uses, clears
 * this floor; a memory that never ranks #1 in any channel is treated as
 * noise and filtered.
 */
const MIN_SCORE = MIN_SOURCE_WEIGHT / (RRF_SEARCH_K + 1);

const SESSION_START_SECTION = 'ptah';
const SESSION_START_INJECTION_ENABLED_KEY =
  'memory.triggers.sessionStart.injectionEnabled';
const SESSION_START_OBSERVATION_COUNT_KEY =
  'memory.triggers.sessionStart.observationCount';
const SESSION_START_CORPUS_COUNT_KEY =
  'memory.triggers.sessionStart.corpusCount';
const SESSION_START_DEFAULT_OBSERVATION_COUNT = 3;
const SESSION_START_DEFAULT_CORPUS_COUNT = 2;
const SESSION_START_MAX_OBSERVATIONS = 50;
const SESSION_START_MAX_CORPORA = 50;
const SUBAGENT_MAX_OBSERVATIONS = 3;

const CORPUS_PRIMING_BUDGET_KEY = 'memory.corpus.primingTokenBudget';
const CORPUS_PRIMING_DEFAULT_BUDGET = 50_000;
const CORPUS_PRIMING_BUDGET_RATIO = 0.9;

export interface CorpusSummary {
  readonly name: string;
  readonly count: number;
}

/**
 * Only a verified linked worktree has a second key. Keep checkout rows first
 * and fill spare slots from that worktree's pre-sharing rows, without moving
 * them or exposing them to the main checkout or other worktrees.
 */
async function readWorkspaceRows<T>(
  logger: Logger,
  workspaceRoot: string,
  memoryRoot: string,
  limit: number,
  read: (root: string, count: number) => Promise<readonly T[]>,
  id: (row: T) => string,
): Promise<{ rows: readonly T[]; checkoutCount: number }> {
  const rows = await read(memoryRoot, limit);
  if (memoryRoot === workspaceRoot) return { rows, checkoutCount: rows.length };
  const unique = new Map<string, T>();
  const append = (page: readonly T[]): void => {
    for (const row of page) {
      if (unique.size === limit) break;
      const key = id(row);
      if (!unique.has(key)) unique.set(key, row);
    }
  };
  append(rows);
  const checkoutCount = unique.size;
  if (checkoutCount < limit) {
    try {
      append(await read(workspaceRoot, limit - checkoutCount));
    } catch (err: unknown) {
      // degradation-audit: optional-capability - the checkout read succeeded.
      // Legacy support must not suppress that context or widen the search.
      if (err instanceof MemoryOwnershipError) throw err;
      logger.warn('[MemoryPromptInjector] Legacy worktree memory read failed');
    }
  }
  return { rows: [...unique.values()], checkoutCount };
}

@injectable()
export class MemoryPromptInjector {
  private readonly sessionStartCache = new PromptReadCache();
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    // A host without a memory store binds neither port. The injector then
    // builds no block, so lanes and subagents start as they did before.
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_READER, { isOptional: true })
    private readonly memoryReader: IMemoryReader | null,
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_LISTER, { isOptional: true })
    private readonly memoryLister: IMemoryLister | null,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: IWorkspaceProvider,
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_USAGE_RECORDER, {
      isOptional: true,
    })
    private readonly usage: IMemoryUsageRecorder | null = null,
    @inject(CORPUS_STORE_TOKEN, { isOptional: true })
    private readonly corpus: CorpusReader | null = null,
    @inject(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS, { isOptional: true })
    private readonly botMemory: IBotMemoryAccess | null = null,
  ) {
    // The SDK binds this injector as a singleton. Report missing capabilities
    // once when it resolves, without logging workspace or prompt data.
    if (!memoryReader || !memoryLister) {
      logger.debug('[MemoryPromptInjector] Memory ports unavailable', {
        readerAvailable: !!memoryReader,
        listerAvailable: !!memoryLister,
      });
    }
  }

  /**
   * Returns a formatted memory block for system prompt injection.
   * Returns '' when no hits, store unavailable, or any error occurs.
   *
   * Recall reads the memories of the open workspace only; a linked git worktree
   * prefers its main checkout. Without a workspace root it returns '' and
   * does not search.
   */
  async buildBlock(query: string, workspaceRoot?: string): Promise<string> {
    if (query.trim().length < MIN_QUERY_LENGTH) return '';
    const reader = this.memoryReader;
    if (!reader || !workspaceRoot?.trim()) return '';
    try {
      const { rows: hits, checkoutCount } = await readWorkspaceRows(
        this.logger,
        workspaceRoot,
        checkoutMemoryRoot(workspaceRoot),
        MAX_HITS,
        async (root, count) => {
          const result = await reader.search(query, count, {
            kind: 'workspace',
            root,
          });
          return result.hits.filter((h) => h.score >= MIN_SCORE);
        },
        (hit) => hit.memoryId,
      );
      if (hits.length === 0) return '';
      const block = renderRecallBlock(hits, 'chat');
      // Legacy rows are read-only, including their use counts.
      const shown = hits
        .slice(0, Math.min(block.hitCount, checkoutCount))
        .map((hit) => hit.memoryId);
      try {
        if (shown.length) this.usage?.recordUse(shown);
      } catch (err: unknown) {
        // The recorder is an optional side effect. Its port promises not to
        // throw, but prompt construction must survive a faulty implementation.
        this.logger.warn(
          '[MemoryPromptInjector] Memory use recording failed; continuing injection',
          { error: err instanceof Error ? err.message : String(err) },
        );
      }
      return block.text;
    } catch (err: unknown) {
      // degradation-audit: optional-capability - recalled memory is additive
      // prompt context; '' omits the block and the turn runs without recall,
      // the same answer an empty or low-scoring search already produces.
      if (err instanceof MemoryOwnershipError) throw err;
      this.logger.warn(
        '[MemoryPromptInjector] Memory search failed; skipping injection',
        {
          error: err instanceof Error ? err.message : String(err),
        },
      );
      return '';
    }
  }

  /**
   * Per-turn recall for a bot run. Reads only the admitted partition through
   * `IBotMemoryAccess` and records usage through the same port with the same
   * access (never through `IMemoryUsageRecorder`).
   *
   * Throws `MemoryOwnershipError` before any I/O for a missing or invalid
   * access (`OWNER_CONTEXT_MISSING`) or an unwired port (`MEMORY_UNAVAILABLE`),
   * and rethrows every ownership refusal of the port (e.g. `OWNER_NOT_LIVE`).
   * Other failures degrade to '' like `buildBlock`.
   */
  async buildBotBlock(
    query: string,
    access: AdmittedBotAccess,
  ): Promise<string> {
    const botMemory = this.requireBotMemory(access);
    if (query.trim().length < MIN_QUERY_LENGTH) return '';
    try {
      const result = await botMemory.search(access, query, MAX_HITS);
      const hits = result.hits.filter((h) => h.score >= MIN_SCORE);
      if (hits.length === 0) return '';
      const block = renderRecallBlock(hits, 'chat');
      const shown = hits.slice(0, block.hitCount);
      try {
        botMemory.recordUse(
          access,
          shown.map((hit) => hit.memoryId),
        );
      } catch (err: unknown) {
        // degradation-audit: reported - usage counting is a side effect of an
        // already-authorised read; logged at warn and the block is still served.
        if (err instanceof MemoryOwnershipError) throw err;
        this.logger.warn(
          '[MemoryPromptInjector] Bot memory use recording failed; continuing injection',
          { error: err instanceof Error ? err.message : String(err) },
        );
      }
      return block.text;
    } catch (err: unknown) {
      // degradation-audit: optional-capability - recalled memory is additive
      // prompt context; '' omits the block, as for ordinary recall failures.
      if (err instanceof MemoryOwnershipError) throw err;
      this.logger.warn(
        '[MemoryPromptInjector] Bot memory search failed; skipping injection',
        { error: err instanceof Error ? err.message : String(err) },
      );
      return '';
    }
  }

  /**
   * Session-start snapshot for a bot run, listed only from the admitted
   * partition. The cache key carries `['bot', principalBotId]` and the
   * partition scope, so two bots sharing a root and the ordinary block never
   * share an entry. The revision is re-read through the access port, which
   * checks liveness, before any cached block is served.
   *
   * Throws `MemoryOwnershipError` like `buildBotBlock`.
   */
  async buildBotSessionStartBlock(
    access: AdmittedBotAccess,
    observationCount?: number,
    corpusCount?: number,
    corpora: readonly CorpusSummary[] = [],
  ): Promise<string> {
    const botMemory = this.requireBotMemory(access);
    let revision: number;
    try {
      revision = botMemory.getRevision(access);
    } catch (err: unknown) {
      // degradation-audit: reported - logged at warn; the bot session starts
      // without a memory block, as on the ordinary path.
      if (err instanceof MemoryOwnershipError) throw err;
      this.logger.warn(
        '[MemoryPromptInjector] Bot SessionStart revision read failed',
        { error: err instanceof Error ? err.message : String(err) },
      );
      return '';
    }
    if (!this.sessionStartInjectionEnabled()) return '';
    const key = JSON.stringify([
      ['bot', access.principalBotId],
      partitionScope(access.partition),
      observationCount,
      corpusCount,
      corpora,
      revision,
    ]);
    return this.sessionStartCache.run(key, () =>
      this.buildSessionStartBlockUncached(
        (limit) => botMemory.listSnapshot(access, limit),
        observationCount,
        corpusCount,
        corpora,
        'chat',
      ),
    );
  }

  /** Admission check shared by the bot entries; runs before any I/O. */
  private requireBotMemory(access: AdmittedBotAccess): IBotMemoryAccess {
    assertAdmitted(access);
    if (!this.botMemory) {
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory is not available on this host',
      );
    }
    return this.botMemory;
  }

  /**
   * Returns a workspace-scoped roster of recent memories, prepended to the
   * system prompt at session start. A linked git worktree prefers memories of
   * its main checkout.
   *
   * Empty string when:
   *   - workspaceRoot is missing or blank (no cross-workspace surfacing)
   *   - injectionEnabled config is false
   *   - listAll yields no memories AND no corpora
   *   - any error path
   *
   * Privacy: only the subject and one cleaned fact line of each memory, plus
   * corpus name/count, cross the boundary. `audience` selects the byte cap.
   */
  async buildSessionStartBlock(
    workspaceRoot?: string,
    observationCount?: number,
    corpusCount?: number,
    corpora: readonly CorpusSummary[] = [],
    audience: MemoryBlockAudience = 'chat',
  ): Promise<string> {
    if (!workspaceRoot?.trim()) return '';
    const lister = this.memoryLister;
    if (!lister) return '';
    const memoryRoot = checkoutMemoryRoot(workspaceRoot);
    let revision: number | undefined;
    try {
      revision = lister.getRevision?.();
    } catch (err: unknown) {
      // degradation-audit: reported - logged at warn; the session starts
      // without a memory block, as for the injector's other read failures.
      if (err instanceof MemoryOwnershipError) throw err;
      this.logger.warn(
        '[MemoryPromptInjector] SessionStart revision read failed',
        { error: err instanceof Error ? err.message : String(err) },
      );
      return '';
    }
    if (!this.sessionStartInjectionEnabled()) return '';
    const key = JSON.stringify([
      ['ordinary', audience],
      ['unowned', memoryRoot, workspaceRoot],
      observationCount,
      corpusCount,
      corpora,
      revision,
    ]);
    return this.sessionStartCache.run(key, () =>
      this.buildSessionStartBlockUncached(
        async (limit) => {
          const { rows } = await readWorkspaceRows(
            this.logger,
            workspaceRoot,
            memoryRoot,
            limit,
            async (root, count) => {
              const page = await (lister.listSnapshot?.(root, count) ??
                lister.listAll(root, undefined, count, 0));
              return page.memories;
            },
            (memory) => memory.id,
          );
          return { memories: rows };
        },
        observationCount,
        corpusCount,
        corpora,
        audience,
      ),
    );
  }

  /**
   * The session-start snapshot for an SDK subagent: at most three memories and
   * no corpora. Returns '' in the same cases as `buildSessionStartBlock`.
   */
  async buildSubagentBlock(workspaceRoot?: string): Promise<string> {
    try {
      return await this.buildSessionStartBlock(
        workspaceRoot,
        undefined,
        undefined,
        [],
        'subagent',
      );
    } catch (err: unknown) {
      // degradation-audit: optional-capability - the snapshot is additive
      // context; '' starts the subagent without it, as with no memories.
      if (err instanceof MemoryOwnershipError) throw err;
      this.logger.warn(
        '[MemoryPromptInjector] Subagent memory block failed; skipping injection',
        { error: err instanceof Error ? err.message : String(err) },
      );
      return '';
    }
  }

  /** The setting can change while a cached snapshot is still valid. */
  private sessionStartInjectionEnabled(): boolean {
    return (
      this.workspace.getConfiguration<boolean>(
        SESSION_START_SECTION,
        SESSION_START_INJECTION_ENABLED_KEY,
        true,
      ) ?? true
    );
  }

  /**
   * Builds the snapshot from the ordinary workspace listing or a bot's
   * admitted partition.
   */
  private async buildSessionStartBlockUncached(
    listPage: (limit: number) => Promise<Pick<MemoryListPage, 'memories'>>,
    observationCount: number | undefined,
    corpusCount: number | undefined,
    corpora: readonly CorpusSummary[],
    audience: MemoryBlockAudience,
  ): Promise<string> {
    const resolvedObservationCount =
      observationCount ??
      this.workspace.getConfiguration<number>(
        SESSION_START_SECTION,
        SESSION_START_OBSERVATION_COUNT_KEY,
        SESSION_START_DEFAULT_OBSERVATION_COUNT,
      ) ??
      SESSION_START_DEFAULT_OBSERVATION_COUNT;
    const resolvedCorpusCount =
      corpusCount ??
      this.workspace.getConfiguration<number>(
        SESSION_START_SECTION,
        SESSION_START_CORPUS_COUNT_KEY,
        SESSION_START_DEFAULT_CORPUS_COUNT,
      ) ??
      SESSION_START_DEFAULT_CORPUS_COUNT;
    const memoryLimit = clampPositive(
      resolvedObservationCount,
      SESSION_START_DEFAULT_OBSERVATION_COUNT,
      audience === 'subagent'
        ? SUBAGENT_MAX_OBSERVATIONS
        : SESSION_START_MAX_OBSERVATIONS,
    );
    const corpusLimit = clampPositive(
      resolvedCorpusCount,
      SESSION_START_DEFAULT_CORPUS_COUNT,
      SESSION_START_MAX_CORPORA,
    );
    try {
      const memories =
        memoryLimit > 0 ? (await listPage(memoryLimit)).memories : [];
      return renderMemorySnapshot({
        memories,
        corpora: corpora.slice(0, corpusLimit),
        audience,
        maxMemories: memoryLimit,
      });
    } catch (err: unknown) {
      // degradation-audit: optional-capability - the SessionStart snapshot is
      // additive prompt context; '' omits the whole block and the session
      // starts unprimed rather than with a partial listing.
      if (err instanceof MemoryOwnershipError) throw err;
      this.logger.warn(
        '[MemoryPromptInjector] SessionStart memory listing failed; skipping injection',
        { error: err instanceof Error ? err.message : String(err) },
      );
      return '';
    }
  }

  /**
   * Returns the knowledge-agent priming block for `corpusName`, grouped by
   * memory `type`. The cumulative token estimate stops at
   * `CORPUS_PRIMING_BUDGET_RATIO × budget`.
   *
   * Empty string when:
   *   - corpusName is empty
   *   - no corpus reader is wired (registration deferred / unavailable)
   *   - corpus does not exist
   *   - corpus has no members
   *   - any error path
   *
   * Privacy: only subject + 5-field summaries + type cross the boundary.
   * Markdown framing: `## Knowledge corpus: ${name}\n${grouped sections}\n---`.
   */
  async buildCorpusBlock(
    corpusName: string,
    budgetTokens?: number,
  ): Promise<string> {
    const trimmedName = corpusName.trim();
    if (trimmedName.length === 0) return '';
    if (!this.corpus) return '';
    let members: readonly CorpusMemberView[];
    let resolvedName: string;
    try {
      const rec = this.corpus.getByName(trimmedName);
      if (!rec) return '';
      resolvedName = rec.name;
      members = this.corpus.getCorpusMemoriesForPriming(trimmedName);
    } catch (err: unknown) {
      // degradation-audit: optional-capability - the knowledge-corpus block is
      // additive prompt context whose documented contract already returns ''
      // for an unwired reader or an absent corpus; '' omits the block.
      this.logger.warn(
        '[MemoryPromptInjector] Corpus lookup failed; skipping injection',
        { error: err instanceof Error ? err.message : String(err) },
      );
      return '';
    }
    if (members.length === 0) return '';

    const budgetRaw =
      budgetTokens ??
      this.workspace.getConfiguration<number>(
        SESSION_START_SECTION,
        CORPUS_PRIMING_BUDGET_KEY,
        CORPUS_PRIMING_DEFAULT_BUDGET,
      ) ??
      CORPUS_PRIMING_DEFAULT_BUDGET;
    const effectiveBudget = clampBudget(
      budgetRaw,
      CORPUS_PRIMING_DEFAULT_BUDGET,
    );
    const tokenCeiling = Math.floor(
      effectiveBudget * CORPUS_PRIMING_BUDGET_RATIO,
    );

    const groups = new Map<string, CorpusMemberView[]>();
    for (const m of members) {
      const key = sanitizeMemoryText(m.type || 'discovery', 40) || 'discovery';
      const bucket = groups.get(key);
      if (bucket) bucket.push(m);
      else groups.set(key, [m]);
    }

    const sections: string[] = [
      `## Knowledge corpus: ${sanitizeMemoryText(resolvedName, 120)}`,
    ];
    let cumulativeTokens = estimateTokens(sections[0]);
    let truncated = false;

    outer: for (const [type, bucket] of groups) {
      const header = `### ${type}`;
      sections.push('', header);
      cumulativeTokens += estimateTokens(header);
      for (const m of bucket) {
        const entry = formatMemberEntry(m);
        const entryTokens = estimateTokens(entry);
        if (cumulativeTokens + entryTokens > tokenCeiling) {
          truncated = true;
          break outer;
        }
        sections.push(entry);
        cumulativeTokens += entryTokens;
      }
    }
    if (truncated) {
      sections.push('', '> (corpus truncated to fit token budget)');
    }
    sections.push('', '---');
    return sections.join('\n');
  }
}

/** Cache-key scope of an admitted partition; distinct per owner and root. */
function partitionScope(partition: MemoryPartition): readonly unknown[] {
  switch (partition.kind) {
    case 'owned':
      return ['owned', partition.ownerBotId, partition.root];
    case 'workspace':
      return ['workspace', partition.root];
    case 'unowned':
      return ['unowned', partition.root ?? null];
  }
}

function clampBudget(value: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.floor(value);
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function formatMemberEntry(m: CorpusMemberView): string {
  // Stored text is cleaned like the snapshot and recall blocks: one line per
  // field, secrets and home paths removed, markup escaped.
  const field = (value: string | null): string =>
    sanitizeMemoryText(value ?? '', 2000);
  const parts: string[] = [
    `- **${sanitizeMemoryText(m.subject ?? '', 200) || '(no subject)'}**`,
  ];
  if (m.request) parts.push(`  - request: ${field(m.request)}`);
  if (m.investigated) parts.push(`  - investigated: ${field(m.investigated)}`);
  if (m.learned) parts.push(`  - learned: ${field(m.learned)}`);
  if (m.completed) parts.push(`  - completed: ${field(m.completed)}`);
  if (m.nextSteps) parts.push(`  - nextSteps: ${field(m.nextSteps)}`);
  return parts.join('\n');
}

function clampPositive(value: number, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    return fallback;
  if (value === 0) return 0;
  return Math.min(Math.floor(value), max);
}
