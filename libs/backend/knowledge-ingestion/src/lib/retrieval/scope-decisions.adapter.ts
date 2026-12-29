/**
 * The ONE reader of `.ptah/scope-decisions.md` (batch B5b, decision U12).
 *
 * No other module in this feature opens that file. The format is owned by the
 * New Project wizard branch and is still changing, so every caller goes through
 * the narrow return type below and a format change is one edit here.
 *
 * Three binding rules from the plan, all enforced in this file:
 *
 *  1. **v2 only.** Exactly one ` ```tech-decisions ` fenced block, validated
 *     with `z.strictObject`, under a size cap. The old `<details>` JSON shape
 *     is NOT supported and must never be added as a fallback — a second parser
 *     is precisely the drift this rule exists to prevent.
 *  2. **Fail soft, always.** A missing file, zero blocks, more than one block, a
 *     size-cap breach or a schema failure all resolve to "no decision known",
 *     which is the `open` branch: `neutral` items only. They never throw, never
 *     block a search and never log noise on an ordinary workspace. The failure
 *     direction is deliberate — an unknown decision WITHHOLDS vendor-specific
 *     guidance rather than releasing it.
 *  3. **No guessed vocabulary.** The wizard's status strings live in exactly one
 *     constant, {@link DECISION_STATUS_VALUES}, and are mapped onto this
 *     feature's four release branches. When the wizard's real values arrive,
 *     aligning is a one-line edit to that constant and its map.
 */
import { z } from 'zod';
import {
  KNOWLEDGE_DECISION_AREAS,
  type KnowledgeDecisionArea,
  type KnowledgeDecisionContext,
  type KnowledgeReleaseBranch,
} from '@ptah-extension/knowledge-contracts';

/** Reads the workspace file. Injected so a spec needs no temporary directory. */
export interface ScopeDecisionsFileReader {
  /** The file's text, or `null` when it is absent or unreadable. */
  read(workspaceRoot: string): Promise<string | null>;
}

export type ScopeDecisionsLogger = {
  debug(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
};

/** `.ptah/scope-decisions.md`, relative to the workspace root. */
export const SCOPE_DECISIONS_RELATIVE_PATH = '.ptah/scope-decisions.md';

/** The fence info string of the v2 block. */
export const TECH_DECISIONS_FENCE = 'tech-decisions';

/**
 * Size cap on the block, in characters. A decision record is a handful of
 * rows; anything larger is a different document and is refused rather than
 * parsed.
 */
export const MAX_BLOCK_CHARACTERS = 64 * 1024;

/**
 * The wizard's status vocabulary — the ONE place it is written.
 *
 * These are the values the approver reported for v2 and they are expected to
 * change. Everything downstream uses {@link KnowledgeReleaseBranch} instead, so
 * a rename lands here and in {@link BRANCH_BY_STATUS} only.
 */
export const DECISION_STATUS_VALUES = [
  'open',
  'proposed',
  'class-accepted',
  'product-accepted',
] as const;
export type DecisionStatus = (typeof DECISION_STATUS_VALUES)[number];

/** Wizard status to release branch. */
const BRANCH_BY_STATUS: Readonly<Record<DecisionStatus, KnowledgeReleaseBranch>> =
  Object.freeze({
    open: 'open',
    proposed: 'proposed',
    'class-accepted': 'class-accepted',
    'product-accepted': 'product-accepted',
  });

/**
 * One decision row. `strictObject` on purpose: an unknown key means the format
 * moved on, and silently ignoring it is how a reader starts lying about what
 * the user decided.
 */
const decisionRow = z.strictObject({
  id: z.string().min(1),
  status: z.enum(DECISION_STATUS_VALUES),
  choice: z.string().optional(),
  classes: z.record(z.string(), z.string()).optional(),
  conditions: z.array(z.string()).optional(),
  rationale: z.string().optional(),
});

const decisionRecord = z.strictObject({
  version: z.literal(2),
  decisions: z.array(decisionRow),
});

export type ScopeDecisionRow = z.infer<typeof decisionRow>;

/** Why the adapter fell back. `null` when it read a real record. */
export type ScopeDecisionsFallback =
  | 'no-file'
  | 'no-block'
  | 'several-blocks'
  | 'too-large'
  | 'invalid-json'
  | 'schema-mismatch'
  | 'no-such-decision';

export interface ScopeDecisionsResult {
  readonly context: KnowledgeDecisionContext;
  readonly fallback: ScopeDecisionsFallback | null;
  /** Every row the record carried, for a caller that shows the whole record. */
  readonly rows: readonly ScopeDecisionRow[];
}

/** The `open` answer every fail-soft path resolves to. */
function openContext(): KnowledgeDecisionContext {
  return {
    branch: 'open',
    tenancyModel: null,
    choice: null,
    classes: {},
    conditions: [],
    resolvedByFallback: true,
    provenance: 'fallback',
  };
}

/** Extracts the fenced blocks with the `tech-decisions` info string. */
export function findTechDecisionBlocks(markdown: string): readonly string[] {
  const blocks: string[] = [];
  const pattern = new RegExp(
    `^\\u0060{3,}\\s*${TECH_DECISIONS_FENCE}\\s*$([\\s\\S]*?)^\\u0060{3,}\\s*$`,
    'gm',
  );
  for (let match = pattern.exec(markdown); match; match = pattern.exec(markdown)) {
    blocks.push(match[1]);
  }
  return blocks;
}

export class ScopeDecisionsAdapter {
  constructor(
    private readonly reader: ScopeDecisionsFileReader,
    private readonly logger: ScopeDecisionsLogger,
  ) {}

  /**
   * Resolves the decision context for one area.
   *
   * `area` is a {@link KnowledgeDecisionArea}, so the decision id and the
   * capability name cannot drift apart: the same constant names both.
   */
  async resolve(
    workspaceRoot: string,
    area: KnowledgeDecisionArea,
  ): Promise<ScopeDecisionsResult> {
    const parsed = await this.readRecord(workspaceRoot);
    if (parsed.fallback !== null) {
      return { context: openContext(), fallback: parsed.fallback, rows: [] };
    }

    const row = parsed.rows.find((candidate) => candidate.id === area);
    if (!row) {
      // An absent capability is `open` (D10). Not an error: a record that has
      // not reached this decision yet is the normal early state.
      return {
        context: openContext(),
        fallback: 'no-such-decision',
        rows: parsed.rows,
      };
    }

    const tenancyRow = parsed.rows.find(
      (candidate) => candidate.id === 'tenancy-model',
    );

    return {
      context: {
        branch: BRANCH_BY_STATUS[row.status],
        // Read from the `tenancy-model` row specifically, so the capability
        // name and the P1 class dimension never drift apart.
        tenancyModel: tenancyRow?.choice ?? null,
        choice: row.choice ?? null,
        classes: row.classes ?? {},
        conditions: row.conditions ?? [],
        resolvedByFallback: false,
        provenance: 'record',
      },
      fallback: null,
      rows: parsed.rows,
    };
  }

  /** Every decision row, or the reason none could be read. */
  async readRecord(workspaceRoot: string): Promise<{
    readonly rows: readonly ScopeDecisionRow[];
    readonly fallback: ScopeDecisionsFallback | null;
  }> {
    const text = await this.safeRead(workspaceRoot);
    if (text === null) {
      // Debug, not warn: most workspaces have no decision record and that is
      // not a problem to report.
      this.logger.debug('[knowledge] no scope-decisions record', {
        workspaceRoot,
      });
      return { rows: [], fallback: 'no-file' };
    }

    const blocks = findTechDecisionBlocks(text);
    if (blocks.length === 0) return { rows: [], fallback: 'no-block' };
    if (blocks.length > 1) {
      // Worth a warning: the file exists and is malformed, which the user can
      // fix, unlike an absent file.
      this.logger.warn('[knowledge] scope-decisions has several blocks', {
        blockCount: blocks.length,
      });
      return { rows: [], fallback: 'several-blocks' };
    }

    const block = blocks[0];
    if (block.length > MAX_BLOCK_CHARACTERS) {
      this.logger.warn('[knowledge] scope-decisions block over the size cap', {
        characters: block.length,
        cap: MAX_BLOCK_CHARACTERS,
      });
      return { rows: [], fallback: 'too-large' };
    }

    let json: unknown;
    try {
      json = JSON.parse(block);
    } catch {
      this.logger.warn('[knowledge] scope-decisions block is not valid JSON');
      return { rows: [], fallback: 'invalid-json' };
    }

    const result = decisionRecord.safeParse(json);
    if (!result.success) {
      this.logger.warn('[knowledge] scope-decisions block failed validation', {
        issues: result.error.issues.slice(0, 3).map((issue) => issue.path.join('.')),
      });
      return { rows: [], fallback: 'schema-mismatch' };
    }

    return { rows: result.data.decisions, fallback: null };
  }

  private async safeRead(workspaceRoot: string): Promise<string | null> {
    try {
      return await this.reader.read(workspaceRoot);
    } catch {
      // degradation-audit: optional-capability - a read error is
      // indistinguishable from an absent file for the caller's purposes, and
      // both resolve to `open`, which is the narrowest gate there is.
      return null;
    }
  }
}

/** The areas this adapter understands, for a caller that wants to show them. */
export const SCOPE_DECISION_AREAS = KNOWLEDGE_DECISION_AREAS;
