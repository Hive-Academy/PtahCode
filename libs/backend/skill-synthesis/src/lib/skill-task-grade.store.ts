import { createHash } from 'node:crypto';
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { normalizeWorkspaceRoot } from '@ptah-extension/platform-core';
import { subagentRunId, taskKindForRole } from '@ptah-extension/lane-outcomes';
import {
  PERSISTENCE_TOKENS,
  type SqliteConnectionService,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  PHASE_KINDS,
  ROLE_PHASE_ALIASES,
  type PhaseKind,
} from '@ptah-extension/shared';
import type { SkillRegistryKind } from './skill-registry.store';
import { RepositoryRootMatcher } from './attribution/repository-root-matcher';

/**
 * Prefix the lane recorder puts on a subagent run id, taken from the one shared
 * helper so this store and the recorder cannot drift apart.
 */
const SUBAGENT_RUN_PREFIX = subagentRunId('');

/**
 * Subject kind of a grade. `phase` grades (migration 0075) key on the phase
 * kind of a lane row of any executor kind; the slug is the phase kind.
 */
export type GradeSubjectKind = SkillRegistryKind | 'phase';

export interface SkillTaskGrade {
  readonly taskId: string;
  readonly subjectKind: GradeSubjectKind;
  readonly subjectSlug: string;
  readonly attributionKey: string;
  readonly runId: string | null;
  readonly verdict: 'pass' | 'fail';
  readonly sourceFile: string | null;
  readonly sourceDigest: string | null;
  readonly evidenceSource: string;
  readonly workspaceRoot: string | null;
  readonly gradedAt: number;
  readonly findingsRef: string | null;
  /** Phase kind of the graded lane row (0075). Null or absent on legacy rows. */
  readonly phaseKind?: PhaseKind | null;
  /** Executor kind of the graded lane row (0075). Null or absent on legacy rows. */
  readonly executorKind?: string | null;
}

/**
 * One phase scorecard input row. `legacy` rows are role grades whose slug is in
 * `ROLE_PHASE_ALIASES`; they are read through the alias and never rewritten.
 */
export interface PhaseGradeAggregate extends SkillTaskGradeAggregate {
  readonly phaseKind: PhaseKind;
  readonly legacy: boolean;
  /** The role slugs whose legacy grades were read through the alias. */
  readonly aliasedRoles: readonly string[];
}

export interface SkillTaskGradeAggregate {
  readonly graded: number;
  readonly passed: number;
  readonly successRate: number | null;
}

/** What one {@link SkillTaskGradeStore.writeGrades} call actually persisted. */
export interface GradeWriteResult {
  /**
   * Keep-keys (`kind:slug:attributionKey`) this call confirmed persisted. The
   * caller prunes against these and nothing else.
   */
  readonly written: readonly string[];
  /** Keys refused because another workspace owns the stored row. */
  readonly refused: number;
  /**
   * The error name when an upsert threw. The write is INCOMPLETE, so the caller
   * must report a retryable failure and must not prune.
   */
  readonly failure: string | null;
}

export interface GradeAttribution {
  readonly kind: GradeSubjectKind;
  readonly slug: string;
  readonly runId: string | null;
  readonly sessionId: string | null;
  readonly attributionKey: string;
  readonly finalReview: 'approved' | 'rejected' | null;
  readonly phaseKind: PhaseKind | null;
  readonly executorKind: string | null;
  readonly reason?: 'no-phase';
}

const KindSchema = z.enum(['skill', 'agent', 'command', 'phase']);
/** An unknown stored phase kind reads as null; it never fails the row. */
const PhaseKindColumnSchema = z
  .string()
  .nullable()
  .optional()
  .transform((value): PhaseKind | null => toPhaseKind(value ?? null));
const AttributionRowSchema = z.object({
  kind: KindSchema,
  slug: z.string(),
  run_id: z.string().nullable(),
  session_id: z.string().nullable(),
  attribution_key: z.string(),
  final_review: z.enum(['approved', 'rejected']).nullable(),
  workspace_root: z.string().nullable(),
  phase_kind: PhaseKindColumnSchema,
  executor_kind: z
    .string()
    .nullable()
    .optional()
    .transform((value) => value ?? null),
});
type RawAttribution = z.infer<typeof AttributionRowSchema>;
const EventAttributionRowSchema = AttributionRowSchema.extend({
  lane_workspace_root: z.string().nullable(),
  task_id: z.string().nullable(),
});
const RegisteredAgentRowSchema = z.object({ slug: z.string() });
const GradeOwnerRowSchema = z.object({ workspace_root: z.string().nullable() });
const PhaseAttributionRowSchema = AttributionRowSchema.extend({
  fallback_session_id: z.string().nullable(),
});
const SessionLinkRowSchema = z.object({
  workspace_root: z.string().nullable(),
  session_id: z.string(),
  task_id: z.string().nullable(),
});
const UnresolvedSlugRowSchema = z.object({
  slug: z.string(),
  workspace_root: z.string().nullable(),
  session_id: z.string().nullable(),
  task_id: z.string().nullable(),
});

function toPhaseKind(value: string | null): PhaseKind | null {
  return PHASE_KINDS.find((kind) => kind === value) ?? null;
}

/** Role slugs that read as legacy rows of one phase kind. */
export function rolesForPhase(phaseKind: PhaseKind): string[] {
  return Object.entries(ROLE_PHASE_ALIASES)
    .filter(([, phase]) => phase === phaseKind)
    .map(([role]) => role)
    .sort();
}

export function groupGradeAttributions(
  rows: readonly RawAttribution[],
): GradeAttribution[] {
  const grouped = new Map<string, RawAttribution | null>();
  for (const row of rows) {
    const key = `${row.kind}:${row.slug}:${row.attribution_key}`;
    if (!grouped.has(key)) grouped.set(key, row);
    else {
      const previous = grouped.get(key);
      if (!previous || !row.run_id || previous.session_id !== row.session_id)
        grouped.set(key, null);
    }
  }
  return [...grouped.values()]
    .filter((row): row is RawAttribution => row !== null)
    .map((row) => ({
      kind: row.kind,
      slug: row.slug,
      runId: row.run_id,
      sessionId: row.session_id,
      attributionKey: row.attribution_key,
      finalReview: row.final_review,
      phaseKind: row.phase_kind,
      executorKind: row.executor_kind,
      ...(row.kind === 'agent' &&
      row.executor_kind !== null &&
      row.phase_kind === null
        ? { reason: 'no-phase' as const }
        : {}),
    }));
}

const AggregateRowSchema = z.object({ graded: z.number(), passed: z.number() });
const PruneRowSchema = z.object({
  subject_kind: KindSchema,
  subject_slug: z.string(),
  attribution_key: z.string(),
});
const GradeRowSchema = z.object({
  task_id: z.string(),
  subject_kind: KindSchema,
  subject_slug: z.string(),
  attribution_key: z.string(),
  run_id: z.string().nullable(),
  verdict: z.enum(['pass', 'fail']),
  source_file: z.string().nullable(),
  source_digest: z.string().nullable(),
  evidence_source: z.string(),
  workspace_root: z.string().nullable(),
  graded_at: z.number(),
  findings_ref: z.string().nullable(),
  phase_kind: PhaseKindColumnSchema,
  executor_kind: z
    .string()
    .nullable()
    .optional()
    .transform((value) => value ?? null),
});

@injectable()
export class SkillTaskGradeStore {
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly connection: SqliteConnectionService,
  ) {}

  private get db(): SqliteDatabase {
    return this.connection.db;
  }

  private parseRow<T>(schema: z.ZodType<T>, row: unknown): T {
    const parsed = schema.safeParse(row);
    if (!parsed.success) {
      this.logger.warn('[skill-synthesis] invalid task grade row');
      throw new Error('Invalid task grade row');
    }
    return parsed.data;
  }

  /**
   * Insert or update one grade. A conflicting row is updated only when it has
   * no workspace root yet (legacy 0056 backfill, adopted here) or the same
   * normalized root; a row owned by another workspace is never overwritten.
   * Returns false when the write was refused for that reason.
   */
  upsert(grade: SkillTaskGrade): boolean {
    return this.upsertWithOwner(grade, null);
  }

  private upsertWithOwner(
    grade: SkillTaskGrade,
    matchedOwner: string | null,
  ): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO skill_task_grades (
      task_id, subject_kind, subject_slug, attribution_key, run_id, verdict,
      source_file, source_digest, evidence_source, workspace_root, graded_at, findings_ref,
      phase_kind, executor_kind
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(task_id, subject_kind, subject_slug, attribution_key) DO UPDATE SET
      run_id = excluded.run_id,
      phase_kind = excluded.phase_kind,
      executor_kind = excluded.executor_kind,
      verdict = excluded.verdict,
      source_file = excluded.source_file,
      source_digest = excluded.source_digest,
      evidence_source = excluded.evidence_source,
      workspace_root = excluded.workspace_root,
      graded_at = excluded.graded_at,
      findings_ref = excluded.findings_ref
    WHERE skill_task_grades.workspace_root IS NULL
      OR skill_task_grades.workspace_root = excluded.workspace_root
      OR skill_task_grades.workspace_root = ?`,
      )
      .run(
        grade.taskId,
        grade.subjectKind,
        grade.subjectSlug,
        grade.attributionKey,
        grade.runId,
        grade.verdict,
        grade.sourceFile,
        grade.sourceDigest,
        grade.evidenceSource,
        grade.workspaceRoot === null
          ? null
          : normalizeWorkspaceRoot(grade.workspaceRoot),
        grade.gradedAt,
        grade.findingsRef,
        grade.phaseKind ?? null,
        grade.executorKind ?? null,
        matchedOwner,
      );
    return result.changes > 0;
  }

  /**
   * Write grades under the task workspace and report what actually persisted.
   *
   * The count used to be the number of REFUSED keys alone, so a throwing upsert
   * reported a failure with no written count even though earlier inserts had
   * already persisted, and the caller pruned against keys it did not own
   * (TASK_2026_2569 D). `written` carries only the keys this call confirmed, in
   * the `kind:slug:attributionKey` form {@link removeAbsent} compares, so the
   * prune can never reach a key the run does not own.
   */
  writeGrades(
    taskId: string,
    workspaceRoot: string,
    grades: readonly SkillTaskGrade[],
    repositoryRoots?: readonly string[],
  ): GradeWriteResult {
    if (grades.some((grade) => grade.taskId !== taskId)) {
      throw new Error('Grade task does not match the write task');
    }
    const matcher = new RepositoryRootMatcher(
      repositoryRoots ?? [workspaceRoot],
    );
    const findOwner = this.db
      .prepare(`SELECT workspace_root FROM skill_task_grades
      WHERE task_id = ? AND subject_kind = ? AND subject_slug = ? AND attribution_key = ?`);
    const refused = new Set<string>();
    const written: string[] = [];
    for (const grade of grades) {
      const key = `${grade.subjectKind}:${grade.subjectSlug}:${grade.attributionKey}`;
      try {
        const owner = findOwner.get(
          taskId,
          grade.subjectKind,
          grade.subjectSlug,
          grade.attributionKey,
        );
        const storedRoot =
          owner === undefined
            ? null
            : this.parseRow(GradeOwnerRowSchema, owner).workspace_root;
        const matchedOwner =
          storedRoot !== null && matcher.match(storedRoot) !== null
            ? storedRoot
            : null;
        if (
          (grade.workspaceRoot !== null &&
            matcher.match(grade.workspaceRoot) === null) ||
          (storedRoot !== null && matchedOwner === null) ||
          !this.upsertWithOwner({ ...grade, workspaceRoot }, matchedOwner)
        ) {
          refused.add(
            JSON.stringify([
              grade.subjectKind,
              grade.subjectSlug,
              grade.attributionKey,
            ]),
          );
          continue;
        }
        written.push(key);
      } catch (error: unknown) {
        // The rows written before this point stay reported, so the caller can
        // state what persisted instead of claiming zero. The write is
        // incomplete, so the caller must NOT prune.
        this.logger.warn('[skill-synthesis] grade upsert failed', {
          taskId,
          reason: error instanceof Error ? error.name : 'unknown',
        });
        return {
          written,
          refused: refused.size,
          failure: error instanceof Error ? error.name : 'unknown',
        };
      }
    }
    return { written, refused: refused.size, failure: null };
  }

  /**
   * Only exact task or uniquely linked session facts are eligible.
   *
   * Three sources: skill invocation events (skill, agent or command), role lane
   * rows (subagent and CLI executors with a registered or mapped role) and phase
   * lane rows (any executor kind with a `phase_kind`; subject kind `phase`, slug
   * = the phase kind). One lane row can give a role and a phase attribution. Both
   * are written as separate subjects; the phase scorecard reads only one of them
   * (see `getPhaseAggregates`), so the row is never counted twice in one total.
   */
  findAttributions(
    taskId: string,
    workspaceRoot: string,
    repositoryRoots?: readonly string[],
  ): GradeAttribution[] {
    const matcher = new RepositoryRootMatcher(
      repositoryRoots ?? [workspaceRoot],
    );
    const inRepository = (root: string | null): boolean =>
      root !== null && matcher.match(root) !== null;
    const registeredAgents = new Set(
      this.db
        .prepare(`SELECT slug FROM skill_registry WHERE kind = 'agent'`)
        .all()
        .map((row) => this.parseRow(RegisteredAgentRowSchema, row).slug),
    );
    const linkedSessions = this.sessionsLinkedOnlyTo(taskId, inRepository);
    const rows: RawAttribution[] = this.db
      .prepare(
        `WITH ev AS (
      SELECT e.*,
        -- The lane recorder stores a subagent run as subagent:AGENT_ID, but the
        -- trigger wrote the BARE agent id until TASK_2026_2554, so joining
        -- l.run_id to e.run_id matched nothing and every subagent event stayed
        -- ungraded. The writer is fixed, and old rows are never rewritten, so both
        -- forms exist side by side: normalize to the lane form here so old and new
        -- rows join AND build the same attribution key. instr(x, p) <> 1 is
        -- "does not start with" and, unlike LIKE, carries no wildcard meaning.
        CASE WHEN e.source = 'subagent' AND e.run_id IS NOT NULL AND e.run_id <> ''
                  AND instr(e.run_id, ?) <> 1
             THEN ? || e.run_id ELSE e.run_id END AS run_id_joined
        FROM skill_invocation_events e
      )
      SELECT
      CASE WHEN e.source = 'subagent' THEN 'agent'
           WHEN e.source = 'slash-command' THEN 'command' ELSE 'skill' END AS kind,
      e.skill_slug AS slug, e.run_id_joined AS run_id, e.session_id,
      CASE WHEN e.run_id_joined IS NOT NULL THEN 'run:' || e.run_id_joined ELSE 'event:' || e.id END AS attribution_key,
       l.final_review, e.workspace_root, e.task_id, l.phase_kind, l.executor_kind, l.workspace_root AS lane_workspace_root
      FROM ev e
      LEFT JOIN lane_outcome_records l ON l.run_id = e.run_id_joined
      WHERE e.source IN ('subagent', 'tool-use', 'slash-command')
        AND e.skill_slug <> ''
        AND (e.source = 'subagent' OR EXISTS (SELECT 1 FROM skill_registry registry
          WHERE registry.slug = e.skill_slug AND registry.kind =
            CASE WHEN e.source = 'slash-command' THEN 'command' ELSE 'skill' END))
        AND (e.task_id = ? OR (e.task_id IS NULL AND EXISTS (
          SELECT 1 FROM session_task_links s
          WHERE s.session_id = e.session_id AND s.task_id = ?
         )))`,
      )
      .all(SUBAGENT_RUN_PREFIX, SUBAGENT_RUN_PREFIX, taskId, taskId)
      .map((row) => this.parseRow(EventAttributionRowSchema, row))
      .filter(
        (row) =>
          inRepository(row.workspace_root) &&
          (row.task_id !== null ||
            (row.session_id !== null && linkedSessions.has(row.session_id))) &&
          // A subagent is eligible through the SAME test the lane rows use below.
          // `skill_registry` is filled from `mirror.listClones`
          // (`SkillRegistryCatalogService.sync`), so it holds cloned plugin items
          // only and never an authored agent: requiring a registry row here
          // discarded every subagent event (TASK_2026_2554).
          (row.kind !== 'agent' ||
            registeredAgents.has(row.slug) ||
            taskKindForRole(row.slug) !== null),
      )
      .map((row) =>
        inRepository(row.lane_workspace_root)
          ? row
          : {
              ...row,
              final_review: null,
              phase_kind: null,
              executor_kind: null,
            },
      );
    const laneRows = this.db
      .prepare(
        `SELECT 'agent' AS kind, role AS slug,
      run_id, subagent_session_id AS session_id, 'run:' || run_id AS attribution_key,
      final_review, workspace_root, phase_kind, executor_kind FROM lane_outcome_records
      WHERE task_id = ? AND role IS NOT NULL AND role <> ''
         AND executor_kind IN ('subagent', 'cli', 'ptah-cli')`,
      )
      .all(taskId)
      .map((row) => this.parseRow(AttributionRowSchema, row))
      .filter(
        (row) =>
          inRepository(row.workspace_root) &&
          (registeredAgents.has(row.slug) ||
            taskKindForRole(row.slug) !== null),
      );
    for (const row of laneRows) {
      if (
        !rows.some(
          (event) =>
            event.kind === row.kind &&
            event.slug === row.slug &&
            event.run_id === row.run_id,
        )
      )
        rows.push(row);
    }
    // Phase rows: every executor kind. An unknown phase kind reads as null and is dropped.
    // A taskless row is attributed through its parent session link, matched in code so
    // the lane and its session link both belong to the repository.
    const phaseRows = this.db
      .prepare(
        `SELECT 'phase' AS kind, phase_kind AS slug,
      run_id, subagent_session_id AS session_id, 'run:' || run_id AS attribution_key,
      final_review, workspace_root, phase_kind, executor_kind,
      CASE WHEN task_id IS NULL THEN parent_session_id ELSE NULL END AS fallback_session_id
      FROM lane_outcome_records
      WHERE (task_id = ? OR (task_id IS NULL AND parent_session_id IS NOT NULL
        AND parent_session_id IN (SELECT session_id FROM session_task_links WHERE task_id = ?)))
        AND phase_kind IS NOT NULL AND phase_kind <> ''`,
      )
      .all(taskId, taskId)
      .map((row) => this.parseRow(PhaseAttributionRowSchema, row))
      .filter(
        (row) =>
          row.phase_kind !== null &&
          inRepository(row.workspace_root) &&
          (row.fallback_session_id === null ||
            linkedSessions.has(row.fallback_session_id)),
      );
    rows.push(...phaseRows);
    return groupGradeAttributions(rows);
  }

  /**
   * Distinct qualified skill slugs of this task whose name matches no registry
   * row, so {@link findAttributions} excludes them.
   *
   * A namespaced `plugin:name` slug is stored verbatim, while the registry holds
   * the bare slug, so the join can never match and the event is dropped without
   * a trace. Another attribution then masks the loss, because the harvester
   * counts "no attributions" only when the whole set is empty.
   *
   * This REPORTS the loss and nothing else. It resolves no alias: stripping the
   * prefix can credit a different skill (TASK_2026_2569 C).
   */
  countUnresolvedSkillSlugs(
    taskId: string,
    workspaceRoot: string,
    repositoryRoots?: readonly string[],
  ): number {
    const matcher = new RepositoryRootMatcher(
      repositoryRoots ?? [workspaceRoot],
    );
    const inRepository = (root: string | null): boolean =>
      root !== null && matcher.match(root) !== null;
    const linkedSessions = this.sessionsLinkedOnlyTo(taskId, inRepository);
    const rows = this.db
      .prepare(
        `SELECT DISTINCT e.skill_slug AS slug, e.workspace_root, e.session_id, e.task_id
      FROM skill_invocation_events e
      WHERE e.source IN ('tool-use', 'slash-command')
        AND e.skill_slug <> ''
        AND instr(e.skill_slug, ':') > 0
        AND NOT EXISTS (SELECT 1 FROM skill_registry registry
          WHERE registry.slug = e.skill_slug AND registry.kind =
            CASE WHEN e.source = 'slash-command' THEN 'command' ELSE 'skill' END)
        AND (e.task_id = ? OR (e.task_id IS NULL AND EXISTS (
          SELECT 1 FROM session_task_links s
          WHERE s.session_id = e.session_id AND s.task_id = ?
         )))`,
      )
      .all(taskId, taskId)
      .map((row) => this.parseRow(UnresolvedSlugRowSchema, row))
      .filter(
        (row) =>
          inRepository(row.workspace_root) &&
          (row.task_id !== null ||
            (row.session_id !== null && linkedSessions.has(row.session_id))),
      );
    return new Set(rows.map((row) => row.slug)).size;
  }

  /**
   * Session ids whose task links in the repository name only `taskId`.
   */
  private sessionsLinkedOnlyTo(
    taskId: string,
    inRepository: (root: string | null) => boolean,
  ): Set<string> {
    const links = this.db
      .prepare(
        `SELECT workspace_root, session_id, task_id FROM session_task_links
      WHERE session_id IN (SELECT session_id FROM session_task_links WHERE task_id = ?)`,
      )
      .all(taskId)
      .map((row) => this.parseRow(SessionLinkRowSchema, row))
      .filter((row) => inRepository(row.workspace_root));
    const linked = new Set(
      links
        .filter((row) => row.task_id === taskId)
        .map((row) => row.session_id),
    );
    for (const row of links)
      if (row.task_id !== null && row.task_id !== taskId)
        linked.delete(row.session_id);
    return linked;
  }

  /** Digest the facts that can change a task's grades, independent of query order. */
  attributionFingerprint(
    taskId: string,
    workspaceRoot: string,
    repositoryRoots?: readonly string[],
  ): string {
    const rows = this.findAttributions(
      taskId,
      workspaceRoot,
      repositoryRoots,
    ).map((row) =>
      JSON.stringify([
        row.kind,
        row.slug,
        row.attributionKey,
        row.runId,
        row.sessionId,
        row.finalReview,
        row.phaseKind,
        row.executorKind,
      ]),
    );
    rows.sort();
    return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  }

  removeAbsent(
    taskId: string,
    workspaceRoot: string,
    keys: readonly string[],
  ): number {
    // An empty keep-list means all current attributions were skipped; remove stale non-spec grades.
    const normalizedRoot = normalizeWorkspaceRoot(workspaceRoot);
    const rows = this.db
      .prepare(
        `SELECT subject_kind, subject_slug, attribution_key FROM skill_task_grades
      WHERE task_id = ? AND workspace_root = ? AND evidence_source NOT LIKE 'spec:%'`,
      )
      .all(taskId, normalizedRoot)
      .map((row) => this.parseRow(PruneRowSchema, row));
    const keep = new Set(keys);
    const remove = this.db.prepare(`DELETE FROM skill_task_grades
      WHERE task_id = ? AND workspace_root = ? AND subject_kind = ? AND subject_slug = ? AND attribution_key = ?
        AND evidence_source NOT LIKE 'spec:%'`);
    let removed = 0;
    for (const row of rows)
      if (
        !keep.has(
          `${row.subject_kind}:${row.subject_slug}:${row.attribution_key}`,
        )
      )
        removed += remove.run(
          taskId,
          normalizedRoot,
          row.subject_kind,
          row.subject_slug,
          row.attribution_key,
        ).changes;
    return removed;
  }

  /** True when a grade exists for the task and slug; scoped to one workspace when a root is given. */
  hasGradeForTask(
    taskId: string,
    slug: string,
    kind?: GradeSubjectKind,
    workspaceRoot?: string,
  ): boolean {
    const root =
      workspaceRoot === undefined
        ? null
        : normalizeWorkspaceRoot(workspaceRoot);
    const row = this.db
      .prepare(
        `SELECT 1 FROM skill_task_grades
      WHERE task_id = ? AND subject_slug = ? AND (? IS NULL OR subject_kind = ?)
        AND (? IS NULL OR workspace_root = ?) LIMIT 1`,
      )
      .get(taskId, slug, kind ?? null, kind ?? null, root, root);
    return row !== undefined;
  }

  /**
   * Phase scorecard inputs for one workspace. For each phase kind it returns one
   * current row (`subject_kind = 'phase'`) and, when legacy grades exist, one
   * legacy row: role grades whose slug maps to the phase in `ROLE_PHASE_ALIASES`.
   * A role grade is excluded when its run has a phase grade, including a
   * subagent run stored with either raw or prefixed agent ID. Paired raw and
   * prefixed agent grades count once in legacy totals; stored rows are unchanged.
   */
  getPhaseAggregates(workspaceRoot: string | null): PhaseGradeAggregate[] {
    if (!workspaceRoot) return [];
    const normalizedRoot = normalizeWorkspaceRoot(workspaceRoot);
    const current = this.db.prepare(`SELECT COUNT(*) AS graded,
      COALESCE(SUM(CASE WHEN verdict = 'pass' THEN 1 ELSE 0 END), 0) AS passed
      FROM skill_task_grades INDEXED BY idx_skill_task_grades_subject
      WHERE subject_kind = 'phase' AND subject_slug = ? AND workspace_root = ?`);
    const legacy = this.db.prepare(`SELECT COUNT(*) AS graded,
      COALESCE(SUM(CASE WHEN g.verdict = 'pass' THEN 1 ELSE 0 END), 0) AS passed
      FROM skill_task_grades g INDEXED BY idx_skill_task_grades_subject
      WHERE g.subject_kind = 'agent' AND g.subject_slug = ? AND g.workspace_root = ?
        AND NOT EXISTS (SELECT 1 FROM skill_task_grades p
          WHERE p.subject_kind = 'phase' AND p.task_id = g.task_id
            AND p.workspace_root = g.workspace_root
            AND (p.attribution_key = g.attribution_key OR
              (g.attribution_key LIKE 'run:%' AND g.attribution_key NOT LIKE 'run:subagent:%'
                AND p.attribution_key = 'run:subagent:' || substr(g.attribution_key, 5))))
        AND NOT EXISTS (SELECT 1 FROM skill_task_grades g2
          WHERE g.attribution_key LIKE 'run:%' AND g.attribution_key NOT LIKE 'run:subagent:%'
            AND g2.subject_kind = 'agent' AND g2.task_id = g.task_id
            AND g2.workspace_root = g.workspace_root AND g2.subject_slug = g.subject_slug
            AND g2.attribution_key = 'run:subagent:' || substr(g.attribution_key, 5))`);
    const result: PhaseGradeAggregate[] = [];
    for (const phaseKind of PHASE_KINDS) {
      const row = this.parseRow(
        AggregateRowSchema,
        current.get(phaseKind, normalizedRoot),
      );
      result.push(
        toPhaseAggregate(phaseKind, false, [], row.graded, row.passed),
      );
      let graded = 0;
      let passed = 0;
      const aliasedRoles: string[] = [];
      for (const role of rolesForPhase(phaseKind)) {
        const roleRow = this.parseRow(
          AggregateRowSchema,
          legacy.get(role, normalizedRoot),
        );
        if (roleRow.graded === 0) continue;
        aliasedRoles.push(role);
        graded += roleRow.graded;
        passed += roleRow.passed;
      }
      if (graded > 0)
        result.push(
          toPhaseAggregate(phaseKind, true, aliasedRoles, graded, passed),
        );
    }
    return result;
  }

  getAggregates(
    kind: GradeSubjectKind,
    slugs: readonly string[],
    workspaceRoot: string | null,
  ): Map<string, SkillTaskGradeAggregate> {
    const result = new Map<string, SkillTaskGradeAggregate>();
    const normalizedRoot = workspaceRoot
      ? normalizeWorkspaceRoot(workspaceRoot)
      : null;
    const stmt = this.db.prepare(`SELECT COUNT(*) AS graded,
      COALESCE(SUM(CASE WHEN verdict = 'pass' THEN 1 ELSE 0 END), 0) AS passed
      FROM skill_task_grades INDEXED BY idx_skill_task_grades_subject
      WHERE subject_kind = ? AND subject_slug = ? AND workspace_root = ?`);
    for (const slug of slugs) {
      const row = this.parseRow(
        AggregateRowSchema,
        stmt.get(kind, slug, normalizedRoot),
      );
      result.set(slug, {
        graded: row.graded,
        passed: row.passed,
        successRate: row.graded > 0 ? row.passed / row.graded : null,
      });
    }
    return result;
  }

  listRecent(
    kind: GradeSubjectKind,
    slug: string,
    limit: number,
    workspaceRoot: string | null,
  ): SkillTaskGrade[] {
    const normalizedRoot = workspaceRoot
      ? normalizeWorkspaceRoot(workspaceRoot)
      : null;
    const rows = this.db
      .prepare(
        `SELECT * FROM skill_task_grades
      INDEXED BY idx_skill_task_grades_subject
      WHERE subject_kind = ? AND subject_slug = ? AND workspace_root = ?
      ORDER BY graded_at DESC LIMIT ?`,
      )
      .all(kind, slug, normalizedRoot, limit)
      .map((row) => this.parseRow(GradeRowSchema, row));
    return rows.map((row) => ({
      taskId: row.task_id,
      subjectKind: row.subject_kind,
      subjectSlug: row.subject_slug,
      attributionKey: row.attribution_key,
      runId: row.run_id,
      verdict: row.verdict,
      sourceFile: row.source_file,
      sourceDigest: row.source_digest,
      evidenceSource: row.evidence_source,
      workspaceRoot: row.workspace_root,
      gradedAt: row.graded_at,
      findingsRef: row.findings_ref,
      phaseKind: row.phase_kind,
      executorKind: row.executor_kind,
    }));
  }
}

function toPhaseAggregate(
  phaseKind: PhaseKind,
  legacy: boolean,
  aliasedRoles: readonly string[],
  graded: number,
  passed: number,
): PhaseGradeAggregate {
  return {
    phaseKind,
    legacy,
    aliasedRoles,
    graded,
    passed,
    successRate: graded > 0 ? passed / graded : null,
  };
}
