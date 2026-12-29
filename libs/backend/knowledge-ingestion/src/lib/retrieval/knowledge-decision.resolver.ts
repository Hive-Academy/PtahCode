/**
 * The decision gate and the decision resolver (batch B8).
 *
 * Two small pieces that the injection seams depend on and that nothing
 * implemented before this batch:
 *
 *  - {@link KnowledgeDecisionGate} matches a tool call to one decision area
 *    (U9 limit 2). An unrecognised or ambiguous question matches NOTHING, which
 *    is the safe direction: no injection rather than the wrong injection.
 *  - {@link KnowledgeDecisionResolver} answers what the project decided for that
 *    area. It prefers the decision state the user set for this project and
 *    falls back to the ONE `tech-decisions` adapter (U12).
 *
 * **Why the per-project state exists at all.** Nothing in the repository writes
 * a `tech-decisions` fence in version 1, so the adapter always takes its
 * fallback and answers `open`. `bindingsForBranch('open')` releases `neutral`
 * and `mixed` passages only, which means version 1 would permanently withhold
 * every `class-bound` and `vendor-specific` passage — in a SaaS or
 * domain-driven-design corpus, much of the most useful material, withheld
 * without ever saying why. The Setup Hub control writes this state so the gate
 * means something before the wizard branch merges (U6 forbids depending on it).
 *
 * When that branch does merge, its status field becomes a SECOND signal through
 * the same adapter (U13b). Precedence then needs its own decision; today the
 * user's explicit choice wins because it is the only one that exists.
 */
import {
  isKnowledgeDecisionArea,
  KNOWLEDGE_DECISION_AREAS,
  KNOWLEDGE_SEARCH_TOOL_PATTERN,
  knowledgeQueryFromToolInput,
  mergeDecisionState,
  type IKnowledgeDecisionGate,
  type IKnowledgeDecisionResolver,
  type KnowledgeDecisionArea,
  type KnowledgeDecisionContext,
  type KnowledgeDecisionState,
  type KnowledgeReleaseBranch,
} from '@ptah-extension/knowledge-contracts';
import { CAPABILITY_TERMS } from '../pipeline/chunker';
import type { ScopeDecisionsAdapter } from './scope-decisions.adapter';

/**
 * Reads the decision state the user set for a project.
 *
 * A port rather than the store itself, so this file needs no database and a
 * test needs no migration.
 */
export interface KnowledgeProjectDecisionReader {
  /**
   * The project-wide branch set for this scope, or `null` when none was set.
   *
   * Kept as the coarse fallback. A per-area state always wins over it, because
   * "we accepted Postgres for storage" says nothing about authentication.
   */
  decisionBranchFor(workspaceRoot: string): KnowledgeReleaseBranch | null;
  /**
   * The state the user set for ONE area, with its class or product, or `null`.
   *
   * Optional on the port so a host that has not wired the table yet still
   * resolves: an absent method reads as "no state set", which falls through to
   * the record and then to `open`.
   */
  decisionStateFor?(
    workspaceRoot: string,
    area: KnowledgeDecisionArea,
  ): KnowledgeDecisionState | null;
}

/** The `open` answer every fail-soft path resolves to. */
function openContext(): KnowledgeDecisionContext {
  return {
    branch: 'open',
    tenancyModel: null,
    classes: {},
    choice: null,
    conditions: [],
    resolvedByFallback: true,
    provenance: 'fallback',
  };
}

/**
 * Matches a tool call to exactly one decision area.
 *
 * It reads the SAME keyword table the chunker classified the passages with, so
 * a question and the material that answers it are matched by one vocabulary.
 * Two areas in one question is treated as no match: a question that spans
 * tenancy and billing has no single decision to look up, and guessing one would
 * inject the wrong half.
 */
/** Only the knowledge search tool carries a `capability` that narrows its search. */
function namedCapability(
  toolName: string,
  toolInput: unknown,
): KnowledgeDecisionArea | null {
  if (!KNOWLEDGE_SEARCH_TOOL_PATTERN.test(toolName)) return null;
  if (typeof toolInput !== 'object' || toolInput === null) return null;
  const value = (toolInput as { capability?: unknown }).capability;
  return typeof value === 'string' && isKnowledgeDecisionArea(value)
    ? value
    : null;
}

export class KnowledgeDecisionGate implements IKnowledgeDecisionGate {
  matchDecisionArea(input: {
    readonly toolName: string;
    readonly toolInput: unknown;
  }): KnowledgeDecisionArea | null {
    // An explicit `capability` the caller named wins over the keyword match:
    // the search tool narrows to that area, so the decision state has to be the
    // state of the same area, not of whichever area the query text happens to
    // mention.
    const named = namedCapability(input.toolName, input.toolInput);
    if (named !== null) return named;

    const query = knowledgeQueryFromToolInput(
      input.toolName,
      input.toolInput,
    ).toLowerCase();
    if (query === '') return null;

    // Substring, not word-boundary, matching. The table holds STEMS shared with
    // the chunker: `auth` has to match `authenticate`, which a word-boundary
    // test rejects. The cost is that it also matches `author` and `authority`,
    // so an unrelated question can be filed under a decision area. That costs
    // precision, never safety: the branch still gates what may be released, and
    // an irrelevant area yields passages that score too low to be injected.
    const matched = KNOWLEDGE_DECISION_AREAS.filter((area) =>
      CAPABILITY_TERMS[area].some((term) => query.includes(term)),
    );
    return matched.length === 1 ? matched[0] : null;
  }
}

/**
 * Answers the decision context for the area a tool call belongs to.
 *
 * The workspace root can be `null` — version 1 binds knowledge per project and
 * U11 defers pre-workspace binding — and that resolves to `open` rather than
 * throwing, because a session with no folder open is an ordinary state.
 */
export class KnowledgeDecisionResolver implements IKnowledgeDecisionResolver {
  constructor(
    private readonly gate: IKnowledgeDecisionGate,
    private readonly adapter: ScopeDecisionsAdapter,
    private readonly projects: KnowledgeProjectDecisionReader,
  ) {}

  async resolveForTool(input: {
    readonly toolName: string;
    readonly toolInput: unknown;
    readonly workspaceRoot: string | null;
  }): Promise<KnowledgeDecisionContext> {
    if (input.workspaceRoot === null) return openContext();

    const area = this.gate.matchDecisionArea({
      toolName: input.toolName,
      toolInput: input.toolInput,
    });
    // No area means no decision to look up. The injector checks the area again
    // and injects nothing, so the cheapest honest answer is the open context.
    if (area === null) return openContext();

    const record = await this.adapter.resolve(input.workspaceRoot, area);

    // Order: the per-area state the user set, then the project-wide branch,
    // then the record. The user's own act in the Setup Hub is the most recent
    // and most specific statement there is, and Ptah never writes it back into
    // `.ptah/scope-decisions.md`, so without this precedence the setting would
    // be unreachable in every workspace that has a record at all.
    const state = this.safeDecisionState(input.workspaceRoot, area);
    if (state !== null) return mergeDecisionState(record.context, state);

    const chosen = this.safeProjectBranch(input.workspaceRoot);
    if (chosen === null) return record.context;

    // The coarse control: a branch with no class or product behind it. The
    // other fields still come from the record, which is the only source for a
    // tenancy model or a class dimension.
    return {
      ...record.context,
      branch: chosen,
      resolvedByFallback: false,
      provenance: 'user-setting',
    };
  }

  private safeDecisionState(
    workspaceRoot: string,
    area: KnowledgeDecisionArea,
  ): KnowledgeDecisionState | null {
    try {
      return this.projects.decisionStateFor?.(workspaceRoot, area) ?? null;
    } catch {
      // degradation-audit: optional-capability - nothing is logged here on
      // purpose; this runs on every tool call and a broken store would flood
      // the log. A read failure falls through to the project branch and then
      // the record, both of which withhold more rather than less.
      return null;
    }
  }

  private safeProjectBranch(
    workspaceRoot: string,
  ): KnowledgeReleaseBranch | null {
    try {
      return this.projects.decisionBranchFor(workspaceRoot);
    } catch {
      // degradation-audit: reported - a store read failure falls back to the
      // decision record, which withholds more rather than less.
      return null;
    }
  }
}
