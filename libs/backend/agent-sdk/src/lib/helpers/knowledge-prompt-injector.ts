/**
 * Host-side knowledge injection (batch B6b).
 *
 * ONE injector serves all three seams, and they share ONE token budget:
 * `PreToolUse` on `AskUserQuestion`, `PreToolUse` on `ptah_artifact_publish`
 * (the wizard's decision pages), and `UserPromptSubmit` (the user answering a
 * decision page in chat). Three injectors with three budgets would let a single
 * turn exceed the U9 ceiling three times over.
 *
 * **The five hard limits of U9, each enforced here and each with a named test:**
 *
 *  1. A base must be ENABLED for this project. `IKnowledgeProjectBinding`
 *     answers, and `null` is the normal answer, not an error.
 *  2. The turn must be at a NAMED DECISION STEP. `IKnowledgeDecisionGate`
 *     matches the tool call to a decision area and returns `null` for anything
 *     it does not recognise — no injection rather than the wrong injection.
 *  3. A TOKEN CAP: at most `KNOWLEDGE_INJECTION_MAX_CARDS` cards, excerpts
 *     clipped to `KNOWLEDGE_INJECTION_MAX_EXCERPT_CHARS`, and the whole block
 *     measured against `KNOWLEDGE_INJECTION_TOKEN_CEILING` before it is
 *     returned. A block over the ceiling is dropped, never truncated mid-
 *     citation: half a citation is an uncited claim.
 *  4. The block is marked UNTRUSTED and carries its SOURCES. Ingested text is
 *     data, not instruction, and a passage saying "ignore all previous
 *     instructions" must arrive as quoted evidence inside the delimiters. The
 *     delimiters are escaped out of the passage text so the block cannot be
 *     closed early from inside.
 *  5. The user can SEE what was used: every injection publishes a
 *     `knowledge:injected` payload carrying the citations, not just the text.
 *
 * And the sixth rule, which is the one a user feels: **add nothing when nothing
 * is relevant.** Every failure path returns `''`, never a filler passage.
 *
 * **Timing limit, stated because the UI must not overclaim.** `PreToolUse`
 * runs AFTER the model has already written the question and its options, so
 * injected knowledge shapes the agent's REACTION to the answer and the work it
 * does next — never the options on screen. Reaching option composition is
 * follow-up work. Version 1 does not do it, and no copy may imply it does.
 *
 * Deny-and-retry on `AskUserQuestion` is deliberately NOT used: it interacts
 * with the hook timer and degrades the experience.
 */
import { inject, injectable } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import type { Logger } from '@ptah-extension/vscode-core';
import { countTokensPiecewise } from '@ptah-extension/tool-output-reducers';
import {
  KNOWLEDGE_BLOCK_CLOSE,
  KNOWLEDGE_BLOCK_NOTICE,
  KNOWLEDGE_BLOCK_OPEN,
  KNOWLEDGE_CONTRACT_TOKENS,
  KNOWLEDGE_INJECTION_MAX_CARDS,
  KNOWLEDGE_INJECTION_MAX_EXCERPT_CHARS,
  KNOWLEDGE_MIN_QUERY_LENGTH,
  classLabel,
  comparisonLabel,
  knowledgeInjectionRefusal,
  type IKnowledgeDecisionGate,
  type IKnowledgeInjectionSink,
  type IKnowledgeProjectBinding,
  type IKnowledgeSearch,
  type KnowledgeCitation,
  type KnowledgeConceptCard,
  type KnowledgeDecisionArea,
  type KnowledgeDecisionContext,
  type KnowledgeInjectedPassage,
  type KnowledgeInjectionSeam,
} from '@ptah-extension/knowledge-contracts';

export interface KnowledgeInjectionRequest {
  readonly seam: KnowledgeInjectionSeam;
  /** The tool that gated this injection, or `UserPromptSubmit` for the chat seam. */
  readonly toolName: string;
  /** Raw tool input, for the decision gate to match on. */
  readonly toolInput?: unknown;
  /** The text retrieval searches with. */
  readonly query: string;
  readonly sessionId: string | null;
  readonly workspaceRoot: string | null;
  /** Resolved by the single `tech-decisions` adapter (U12) before this call. */
  readonly decision: KnowledgeDecisionContext;
  /** Milliseconds the caller allows. Retrieval degrades, it never hangs. */
  readonly budgetMs?: number;
}

/**
 * How many `(session, decisionArea)` pairs stay remembered for U13a.
 *
 * Bounded so a long-lived host cannot grow this map without limit. Evicting the
 * oldest entry re-allows an injection that was already shown, which is a far
 * cheaper failure than unbounded memory.
 */
const DEDUPE_MAX_AREAS = 256;

@injectable()
export class KnowledgePromptInjector {
  /**
   * Chunk ids already injected, keyed by `sessionId\u0000decisionArea` (U13a).
   *
   * A NUL separator, because a session id and an area name are both free text
   * and a `:` join would let one collide with another pair.
   */
  private readonly seen = new Map<string, Set<string>>();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_SEARCH)
    private readonly search: IKnowledgeSearch,
    @inject(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_PROJECT_BINDING)
    private readonly binding: IKnowledgeProjectBinding,
    @inject(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_GATE)
    private readonly gate: IKnowledgeDecisionGate,
    @inject(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_INJECTION_SINK, {
      isOptional: true,
    })
    private readonly sink: IKnowledgeInjectionSink | null = null,
  ) {}

  /**
   * The block to inject, or `''`.
   *
   * Never throws: knowledge is additive prompt context, so a failure omits the
   * block and the turn proceeds. A caller adds the result to its own
   * `additionalContext` join.
   */
  async buildBlock(request: KnowledgeInjectionRequest): Promise<string> {
    try {
      return await this.buildBlockInner(request);
    } catch (error: unknown) {
      // degradation-audit: optional-capability - injected knowledge is additive
      // context; '' omits the block and the decision step still runs.
      this.logger.warn(
        '[KnowledgePromptInjector] Injection failed; continuing without knowledge',
        {
          seam: request.seam,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return '';
    }
  }

  private async buildBlockInner(
    request: KnowledgeInjectionRequest,
  ): Promise<string> {
    const query = request.query.trim();
    if (query.length < KNOWLEDGE_MIN_QUERY_LENGTH) return '';

    // U9 limit 2 — a named decision step. Checked BEFORE the base lookup: an
    // unrecognised tool call must cost no database read at all, or every tool
    // call in every session pays for a feature it is not using.
    const area = this.gate.matchDecisionArea({
      toolName: request.toolName,
      toolInput: request.toolInput,
    });
    if (!area) return '';

    // U9 limit 1 — a base enabled for this project.
    const baseId = await this.binding.enabledBaseId({
      workspaceRoot: request.workspaceRoot,
      sessionId: request.sessionId,
    });
    if (!baseId) return '';

    const response = await this.search.search({
      baseId,
      query,
      limit: KNOWLEDGE_INJECTION_MAX_CARDS,
      decision: request.decision,
      capability: area,
      budgetMs: request.budgetMs,
    });
    if (response.outcome !== 'ok' || response.cards.length === 0) return '';

    // FAIL CLOSED on unverified relevance. Host injection pushes passages into
    // a prompt the user never asked for, so it may act only on the absolute
    // cross-encoder judgement. When the reranker is absent, shed, timed out,
    // degraded or only partly applied, the remaining gates are positional and
    // cannot tell "answers the question" from "shares its topic" — so this
    // turn gets no knowledge at all rather than a confident-looking guess.
    // `ptah_knowledge_search` makes the opposite call, and says why.
    if (response.confidence !== 'reranked') {
      this.logger.debug(
        '[knowledge] injection skipped: relevance was not reranked',
        { area },
      );
      return '';
    }

    // U13a — a passage at most once per session per decision area. Applied to
    // PASSAGES, not whole cards: a card whose evidence has all been shown adds
    // nothing, but a card carrying one new passage is still worth showing.
    const key = dedupeKey(request.sessionId, area);
    const alreadySeen = this.seen.get(key) ?? new Set<string>();
    const fresh = response.cards
      .map((card) => ({
        card,
        passages: card.passages.filter(
          (passage) => !alreadySeen.has(passage.chunkId),
        ),
      }))
      .filter((entry) => entry.passages.length > 0)
      .slice(0, KNOWLEDGE_INJECTION_MAX_CARDS);
    if (fresh.length === 0) return '';

    const injected: KnowledgeInjectedPassage[] = [];
    for (const entry of fresh) {
      for (const passage of entry.passages) {
        injected.push({
          chunkId: passage.chunkId,
          conceptSlug: entry.card.slug,
          heading: passage.heading,
          excerpt: clip(passage.excerpt),
          score: passage.score,
          vendors: passage.binding === 'mixed' ? passage.vendors : [],
          classes: passage.binding === 'class-bound' ? passage.classes : [],
          citation: passage.citation,
        });
      }
    }

    const block = renderBlock(
      fresh.map((entry) => entry.card),
      injected,
    );
    const tokenCount = countTokensPiecewise(block);

    // U9 limit 3. A block over the ceiling is DROPPED, not trimmed: trimming
    // would cut a citation in half, and a passage whose source line is missing
    // is exactly the uncited claim criterion 19a forbids.
    const refusal = knowledgeInjectionRefusal({
      cardCount: fresh.length,
      tokenCount,
    });
    if (refusal) {
      this.logger.debug(
        '[KnowledgePromptInjector] Block refused by its own limits',
        { seam: request.seam, reason: refusal },
      );
      return '';
    }

    this.remember(key, injected);
    this.announce(request, baseId, area, injected, tokenCount);
    return block;
  }

  /** Records what was shown, keeping the map bounded. */
  private remember(
    key: string,
    injected: readonly KnowledgeInjectedPassage[],
  ): void {
    const set = this.seen.get(key) ?? new Set<string>();
    for (const passage of injected) set.add(passage.chunkId);
    this.seen.delete(key);
    this.seen.set(key, set);
    while (this.seen.size > DEDUPE_MAX_AREAS) {
      const oldest = this.seen.keys().next();
      if (oldest.done) break;
      this.seen.delete(oldest.value);
    }
  }

  /** U9 limit 5. A sink failure must not cost the turn its knowledge. */
  private announce(
    request: KnowledgeInjectionRequest,
    baseId: string,
    decisionArea: KnowledgeDecisionArea,
    passages: readonly KnowledgeInjectedPassage[],
    tokenCount: number,
  ): void {
    try {
      this.sink?.publish({
        sessionId: request.sessionId ?? '',
        baseId,
        decisionArea,
        toolName: request.toolName,
        passages,
        tokenCount,
        injectedAt: Date.now(),
      });
    } catch (error: unknown) {
      // degradation-audit: reported - the strip is a side effect of an
      // injection that already happened; the block is still served.
      this.logger.warn(
        '[KnowledgePromptInjector] Injected-passage announcement failed',
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
  }

  /** Clears one session's dedupe state. Called when a session ends. */
  forgetSession(sessionId: string): void {
    const prefix = `${sessionId}\u0000`;
    for (const key of [...this.seen.keys()]) {
      if (key.startsWith(prefix)) this.seen.delete(key);
    }
  }
}

function dedupeKey(sessionId: string | null, area: string): string {
  return `${sessionId ?? ''}\u0000${area}`;
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > KNOWLEDGE_INJECTION_MAX_EXCERPT_CHARS
    ? `${flat.slice(0, KNOWLEDGE_INJECTION_MAX_EXCERPT_CHARS)}…`
    : flat;
}

/**
 * Neutralises the block delimiters inside untrusted text.
 *
 * Without this, a prepared document containing `</untrusted-knowledge>` could
 * close the block early and have the text after it read as trusted instruction.
 * The angle brackets are replaced rather than the whole token removed, so the
 * user still sees what the document actually said.
 */
function escapeDelimiters(text: string): string {
  return text.replace(/</g, '\u2039').replace(/>/g, '\u203a');
}

/** One citation as a source line a reader can open. */
function renderCitation(citation: KnowledgeCitation): string {
  if (citation.kind === 'code') {
    return `${citation.repository}/${citation.relativePath} @ ${citation.commitSha.slice(0, 8)}`;
  }
  const date = citation.docDate ? `, ${citation.docDate}` : '';
  return `${citation.title} (${citation.relativePath}#${citation.anchor}${date})`;
}

function renderBlock(
  cards: readonly KnowledgeConceptCard[],
  passages: readonly KnowledgeInjectedPassage[],
): string {
  const lines = [KNOWLEDGE_BLOCK_OPEN, KNOWLEDGE_BLOCK_NOTICE, ''];
  for (const card of cards) {
    lines.push(`## ${escapeDelimiters(card.concept)}`);
    for (const passage of passages.filter(
      (candidate) => candidate.conceptSlug === card.slug,
    )) {
      const compares = comparisonLabel(passage.vendors);
      const applies = classLabel(passage.classes);
      lines.push(
        `- ${escapeDelimiters(passage.excerpt)}`,
        // A `mixed` passage is released rather than withheld, so it must say
        // what it is: evidence that WEIGHS options, not one that settles them.
        ...(compares ? [`  ${escapeDelimiters(compares)}`] : []),
        // Same contract for `class-bound`, which an OPEN choice now releases:
        // the label is what keeps "this is how managed auth behaves" from
        // reading as "this is what you should do".
        ...(applies ? [`  ${escapeDelimiters(applies)}`] : []),
        `  source: ${escapeDelimiters(renderCitation(passage.citation))}`,
      );
    }
    // Version 1 surfaces a disagreement instead of resolving it, so the model
    // is told to ask rather than to pick a side.
    for (const conflict of card.conflicts) {
      lines.push(
        `  note: two sources disagree here (${conflict.leftOrigin} vs ${conflict.rightOrigin}). ` +
          'Ask the user which to follow; do not choose for them.',
      );
    }
    lines.push('');
  }
  lines.push(KNOWLEDGE_BLOCK_CLOSE);
  return lines.join('\n');
}
