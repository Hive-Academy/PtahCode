/**
 * `TaskDoctorService` — diagnose and (only when asked) repair `.ptah/specs/`.
 *
 * ## The two rules that shape this whole file
 *
 * 1. **Nothing here ever runs by itself.** `plan()` is pure computation;
 *    `apply()` is the only method that touches a task file, and it must be
 *    called explicitly by a human-facing surface. Nothing wires the doctor into
 *    `ensureStarted` or any activation path, and nothing should: a migration
 *    that runs on launch is a migration nobody consented to.
 *
 * 2. **The journal IS the undo.** `.ptah/**` is gitignored, so there is no
 *    `git checkout` waiting behind a bad repair. `apply()` therefore writes
 *    `.doctor-journal.json` — recording every creation, rename and deletion,
 *    the latter two WITH the original bytes — BEFORE it mutates anything, and
 *    aborts outright if that write fails. A mutation with no undo record is not
 *    a repair, it is data loss with good intentions.
 *
 * ## Why a file stamp and not a SQLite column
 *
 * Migration gating reads `.ptah-spec-contract.json`. It cannot be a SQLite
 * column: the index store is selected LAZILY in `di/register.ts` and falls back
 * to `InMemoryTaskIndexStore` whenever better-sqlite3 fails to load, so on those
 * hosts a "have I migrated?" column would be empty on every launch and the
 * migration would re-run forever. A file in the directory being migrated is the
 * only thing whose availability matches the thing it gates.
 *
 * An UNREADABLE stamp fails closed. "I cannot tell what state this tree is in"
 * must never be treated as "it is fine to mutate".
 *
 * ## What the doctor deliberately does NOT do
 *
 *  - It never auto-normalizes a mismatched frontmatter `id:`. That mismatch is
 *    the only surviving record that an id was once declared; erasing it would
 *    let the folder-scan allocator re-issue that id to a different task. It is
 *    reported as a WARNING and nothing else.
 *  - It never backfills the carrier banner or the contract version into an
 *    existing carrier. Rewriting a file the user did not ask about is exactly
 *    the clobbering this task set exists to stop.
 */
import { inject, injectable } from 'tsyringe';
import * as path from 'path';
import {
  PLATFORM_TOKENS,
  FileType,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  BATCHES_FILE,
  CARRIER_FILE,
  CONTEXT_FILE,
  deriveCrossFileIssues,
  isCompletionArtifact,
  isPlanningArtifact,
  LEGACY_BATCHES_FILE,
  SPEC_CONTRACT_VERSION,
  type TaskSpecSummary,
  type TaskStatus,
  type TaskType,
  type TaskValidationIssue,
} from '@ptah-extension/shared';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';
import { parseTaskFile, updateFrontmatter } from './task-frontmatter';
import { toTaskStatus, toTaskType } from './task-enum-narrowing';
import { isResidueFolder } from './task-folder-residue';
import { TaskWriterService } from './task-writer.service';
import { TASK_SPECS_TOKENS } from './di/tokens';

/** Doctor-private bookkeeping files. Nothing outside this service reads them. */
const JOURNAL_FILE = '.doctor-journal.json';
const CONTRACT_STAMP_FILE = '.ptah-spec-contract.json';

/** Only `TASK_*` folders are in scope; anything else is not a task folder. */
const TASK_FOLDER_RE = /^TASK_/;

// ---------------------------------------------------------------------------
// Plan model
// ---------------------------------------------------------------------------

/** Adopt a carrier-less folder by writing it a `task.md`. */
export interface AdoptAction {
  kind: 'adopt';
  folderName: string;
  title: string;
  type: TaskType;
  /** Deduced from `inferredFrom`; always written alongside `status_inferred`. */
  status: TaskStatus;
  /** The artifact filenames the status was deduced from. Empty ⇒ `backlog`. */
  inferredFrom: string[];
  /**
   * One-line card summary, forwarded to the carrier when present (D4).
   *
   * The doctor never invents one — nothing in an orphaned folder is reliably a
   * description. The field exists so a caller that DOES know (a human editing
   * the plan before `apply()`, or an RPC client) is not silently dropped
   * between two layers that both already accept it.
   */
  description?: string;
}

/** Move a legacy batch breakdown onto its current name. */
export interface RenameBatchesAction {
  kind: 'renameLegacyBatches';
  folderName: string;
  from: string;
  to: string;
}

export type DoctorAction = AdoptAction | RenameBatchesAction;

/**
 * One defect a carrier repair fixes (0c.1). A proposal lists every defect it
 * found; the order is stable so a preview reads the same on every scan.
 */
export type CarrierDefect =
  | 'bom'
  | 'no-frontmatter'
  | 'status-alias'
  | 'status-in-body'
  | 'status-missing'
  | 'title-missing';

/**
 * A read-only repair proposal for one existing `task.md` (D22).
 *
 * Deliberately NOT a {@link DoctorAction}: `apply()` journals and executes
 * actions against the OPEN root, and a doctor batch writes only inside its own
 * hygiene worktree (decision 15). The hygiene batch service turns proposals
 * into `replaceCarrier` writes there.
 */
export interface CarrierRepairProposal {
  folderName: string;
  defects: CarrierDefect[];
  /** The carrier bytes the proposal was computed from (BOM included). */
  currentText: string;
  /** Exact replacement bytes; always parses as a task. */
  proposedText: string;
  proposedStatus: TaskStatus;
  /** The status as declared before the repair, verbatim; null when none was declared. */
  declaredStatus: string | null;
  /** True when `proposedStatus` is the `backlog` default, written with `status_inferred`. */
  statusInferred: boolean;
  /** Title the repaired carrier carries. */
  title: string;
}

/**
 * Something worth SAYING that the doctor will not change on its own.
 *
 * The four cross-file codes (TASK_2026_181) are reported and NEVER repaired.
 * There is deliberately no `DoctorAction` for any of them: a "normalize
 * metadata" action would rewrite a carrier the user did not ask about, and
 * `.ptah/**` is gitignored, so the rewrite would have no undo outside the
 * journal. The `assertNever` exhaustiveness guard on the RPC projection of
 * `DoctorAction` is the tripwire that keeps it that way — it must never be
 * tripped by this feature.
 */
export interface DoctorWarning {
  folderName: string;
  code:
    | 'id_mismatch'
    | 'unparseable_carrier'
    /** `parent` names a folder that is not a readable task. */
    | 'dangling_parent'
    /** The task's parent chain closes on itself. */
    | 'parent_cycle'
    /** The declared parent itself declares a parent; parentage is one level. */
    | 'parent_depth_exceeded'
    /** A `duplicates` / `relates_to` / `superseded_by` entry pointing at nothing, or at itself. */
    | 'dangling_relation'
    /**
     * The carrier says `backlog` while the folder holds a review or a test
     * report — the board is reporting finished work as never started.
     */
    | 'status_contradicted_by_artifacts';
  message: string;
}

export interface DoctorPlan {
  /** Normalized workspace root the plan was computed against. */
  workspaceRoot: string;
  /** Contract version this build writes. */
  contractVersion: number;
  /** Version recorded on disk, or null when the tree was never stamped. */
  stampVersion: number | null;
  actions: DoctorAction[];
  warnings: DoctorWarning[];
}

export interface DoctorPlanOptions {
  /**
   * Whether the caller may see the `task.md` of this folder. A refused carrier
   * is reported as one that could not be read, and its fields take no part in
   * the warnings of other tasks. Omit to read every carrier.
   */
  canReadCarrier?: (folderName: string) => Promise<boolean>;
}

export type DoctorPlanResult =
  | { ok: true; plan: DoctorPlan }
  | { ok: false; error: { code: DoctorErrorCode; message: string } };

export type DoctorErrorCode =
  /** The stamp exists but could not be read or parsed — refuse to guess. */
  | 'STAMP_UNREADABLE'
  /** The undo record could not be written, so nothing was mutated. */
  | 'JOURNAL_WRITE_FAILED'
  /** No journal to undo. */
  | 'JOURNAL_NOT_FOUND'
  | 'JOURNAL_UNREADABLE'
  | 'SCAN_FAILED'
  | 'APPLY_FAILED';

export interface DoctorApplyResult {
  ok: boolean;
  /** Actions actually carried out. */
  applied: DoctorAction[];
  /** Where the undo record was written, or null when there was nothing to do. */
  journalPath: string | null;
  error?: { code: DoctorErrorCode; message: string };
}

export interface DoctorUndoResult {
  ok: boolean;
  reverted: number;
  error?: { code: DoctorErrorCode; message: string };
}

// ---------------------------------------------------------------------------
// Journal model
// ---------------------------------------------------------------------------

/**
 * One reversible filesystem effect.
 *
 * `delete` and `rename` carry the original bytes base64-encoded, because a
 * gitignored tree offers no other way to get them back. `create` needs no bytes
 * — its inverse is a deletion.
 */
export type DoctorJournalEntry =
  | { kind: 'create'; path: string }
  | { kind: 'delete'; path: string; contentBase64: string }
  | { kind: 'rename'; from: string; to: string; contentBase64: string };

export interface DoctorJournal {
  version: 1;
  createdAt: string;
  entries: DoctorJournalEntry[];
}

/** What one carrier told us: warnings to report, plus the task when it parsed. */
interface CarrierInspection {
  warnings: DoctorWarning[];
  /** Absent when the carrier could not be read or was excluded. */
  task?: TaskSpecSummary;
}

/**
 * The cross-file codes the doctor reports, mapped to the union it publishes.
 *
 * Keyed off {@link deriveCrossFileIssues}'s output rather than duplicated: the
 * doctor and the scanner must agree on what counts as a broken parent claim, or
 * a user gets a board that says one thing and a doctor that says another.
 *
 * Note what is NOT here: an action. Every one of these is reported and left
 * alone, exactly like the pre-existing `id_mismatch` warning.
 */
const DOCTOR_CROSS_FILE_CODES = [
  'dangling_parent',
  'parent_cycle',
  'parent_depth_exceeded',
  'dangling_relation',
] as const;

type DoctorCrossFileCode = (typeof DOCTOR_CROSS_FILE_CODES)[number];

function isDoctorCrossFileCode(
  code: TaskValidationIssue['code'],
): code is DoctorCrossFileCode {
  return (DOCTOR_CROSS_FILE_CODES as readonly string[]).includes(code);
}

/**
 * Run the whole-set pass over the carriers that parsed, and project its issues
 * onto doctor warnings.
 *
 * The doctor's view of "which tasks exist" is the `TASK_*` folders that hold a
 * READABLE carrier — narrower than the scanner's, which counts every non-dot
 * directory. That is the correct view for a diagnostic: a parent pointing at a
 * folder the doctor cannot read is a thing the author wants to hear about.
 */
function crossFileWarnings(tasks: readonly TaskSpecSummary[]): DoctorWarning[] {
  const warnings: DoctorWarning[] = [];
  for (const [folderName, issues] of deriveCrossFileIssues(tasks)) {
    for (const issue of issues) {
      if (!isDoctorCrossFileCode(issue.code)) continue;
      warnings.push({ folderName, code: issue.code, message: issue.message });
    }
  }
  return warnings;
}

/**
 * `superseded_by` pointing at no readable task, or at itself (0e.5), reported
 * as `dangling_relation` like a broken `relates_to` entry.
 *
 * Separate from {@link crossFileWarnings} because the shared cross-file pass
 * does not know the 0e field. Same view of "which tasks exist": the `TASK_*`
 * folders with a readable carrier. A retired task keeps its folder and a
 * valid carrier (0e.10), so a pointer at an archived task never dangles
 * (0e.8).
 */
function supersededByWarnings(
  tasks: readonly TaskSpecSummary[],
): DoctorWarning[] {
  const known = new Set(tasks.map((task) => task.folderName));
  const warnings: DoctorWarning[] = [];
  for (const task of tasks) {
    const target = task.supersededBy;
    if (target === undefined || target === null) continue;
    if (target !== task.folderName && known.has(target)) continue;
    warnings.push({
      folderName: task.folderName,
      code: 'dangling_relation',
      message:
        target === task.folderName
          ? `superseded_by entry '${target}' refers to this task itself.`
          : `superseded_by entry '${target}' does not match any task under .ptah/specs.`,
    });
  }
  return warnings;
}

/**
 * Report a carrier whose declared status the folder's own artifacts contradict.
 *
 * ## Why this exists at all
 *
 * The defect that produced D1 has a general shape: a file claims a state, the
 * artifacts next to it prove another, and nothing compares the two, so the drift
 * survives until a human happens to look. `TASK_2026_179`'s own batch file
 * carried `PENDING` markers for three batches that had shipped, undetected for
 * days. Adoption fixes that only for folders with NO carrier; this fixes the
 * reverse case, and it is the whole reason the doctor is worth running twice.
 *
 * ## Deliberately narrow
 *
 * Only `backlog` + a completion artifact. That pair has no innocent reading: a
 * folder holding a review or a test report is not work that was never started.
 * `in_progress` alongside a review is ordinary mid-flight state and stays
 * silent — a diagnostic that cries wolf gets ignored, and an ignored diagnostic
 * is worse than none.
 *
 * REPORTED, never repaired. Same rule as every other doctor warning: rewriting a
 * carrier the user did not ask about is the clobbering this task set exists to
 * stop, and `.ptah/**` is gitignored, so it would have no undo.
 */
function statusContradiction(
  folderName: string,
  status: TaskStatus,
  docs: readonly string[],
): DoctorWarning | undefined {
  if (status !== 'backlog') return undefined;
  const evidence = docs.filter(isCompletionArtifact).sort();
  if (evidence.length === 0) return undefined;

  return {
    folderName,
    code: 'status_contradicted_by_artifacts',
    message:
      `${folderName} declares 'backlog' but holds ${evidence.join(', ')} — ` +
      `artifacts that only exist once work reached verification. The board is ` +
      `reporting finished work as never started. Left as-is: only a human can ` +
      `say which is true.`,
  };
}

/**
 * Generic words a `context.md` H1 pairs with the id when it is titling the
 * DOCUMENT rather than the task. `# TASK_2026_170 — Context` is a heading for
 * the context file; it is not a title for the work.
 */
const UNINFORMATIVE_TITLE_SUFFIXES = [
  'context',
  'notes',
  'plan',
  'report',
  'overview',
  'readme',
  'tasks',
  'batches',
  'spec',
];

/**
 * Reject a title that carries no information beyond the folder name: the bare
 * id, or the id plus a separator plus one generic word.
 */
function isUninformativeTitle(title: string, folderName: string): boolean {
  const trimmed = title.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.toLowerCase() === folderName.toLowerCase()) return true;

  const lower = trimmed.toLowerCase();
  const prefix = folderName.toLowerCase();
  if (!lower.startsWith(prefix)) return false;

  // Everything after the id, with any separator run (—, -, :, |, whitespace)
  // stripped from the front.
  const rest = lower.slice(prefix.length).replace(/^[\s–—:|-]+/, '');
  return UNINFORMATIVE_TITLE_SUFFIXES.includes(rest);
}

type StampState =
  | { state: 'absent' }
  | { state: 'present'; version: number }
  | { state: 'unreadable'; reason: string };

// ---------------------------------------------------------------------------
// Carrier repair (0c) — pure helpers
// ---------------------------------------------------------------------------

const BOM = '\uFEFF';
const FRONTMATTER_BLOCK_RE = /^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/;
const FRONTMATTER_STATUS_RE = /^status:[ \t]*["']?([^"'\r\n#]*)/m;
/** `**Status:** x`, `- status: x`, `status: x` at the start of a body line. */
const BODY_STATUS_LINE_RE =
  /^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?status(?:\*\*:|:(?:\*\*)?)[ \t]*(.+)$/im;
/** `## Status` heading followed by its value on the next non-blank line. */
const BODY_STATUS_HEADING_RE =
  /^#{1,6}[ \t]+status[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*(.+)$/im;
const FIRST_HEADING_RE = /^#[ \t]+(.+?)[ \t]*$/m;

/**
 * Narrow a declared status, folding the aliases audit §1.3 found
 * (`in-review`, `completed`). Returns whether an alias was folded.
 */
function narrowDeclaredStatus(
  value: string,
): { status: TaskStatus; alias: boolean } | null {
  const whole = value.replace(/^[*_`]+|[*_`]+$/g, '').trim();
  const firstWord = whole.split(/[\s(]/)[0]?.trim() ?? '';
  for (const candidate of [whole, firstWord]) {
    if (!candidate) continue;
    const exact = toTaskStatus(candidate);
    if (exact !== undefined) return { status: exact, alias: false };
    const folded = candidate.toLowerCase().replace(/[-\s]+/g, '_');
    const aliased =
      folded === 'completed' || folded === 'complete'
        ? 'done'
        : folded === 'review'
          ? 'in_review'
          : folded;
    const status = toTaskStatus(aliased);
    if (status !== undefined) return { status, alias: true };
  }
  return null;
}

function bodyStatus(body: string): string | null {
  const heading = BODY_STATUS_HEADING_RE.exec(body);
  if (heading) return heading[1];
  const line = BODY_STATUS_LINE_RE.exec(body);
  return line ? line[1] : null;
}

/** Quote a YAML scalar; a JSON string is a valid YAML double-quoted scalar. */
function yamlString(value: string): string {
  return JSON.stringify(value);
}

/**
 * Compute the repair for one carrier, or null when it is canonical or not
 * repairable without losing information (unparseable YAML).
 */
export function proposeCarrierRepair(
  folderName: string,
  raw: string,
): CarrierRepairProposal | null {
  const hasBom = raw.startsWith(BOM);
  const source = hasBom ? raw.slice(BOM.length) : raw;
  const defects: CarrierDefect[] = hasBom ? ['bom'] : [];
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const headingTitle = FIRST_HEADING_RE.exec(source)?.[1]?.trim();

  const block = FRONTMATTER_BLOCK_RE.exec(source)?.[0];
  if (block !== undefined) {
    const parsed = parseTaskFile(folderName, source);
    if (parsed.kind === 'task') {
      if (!hasBom) return null;
      return {
        folderName,
        defects,
        currentText: raw,
        proposedText: source,
        proposedStatus: parsed.task.status,
        declaredStatus: parsed.task.status,
        statusInferred: false,
        title: parsed.task.title,
      };
    }
    if (parsed.excluded.reason === 'yaml_unparseable') return null;

    const declared = FRONTMATTER_STATUS_RE.exec(block)?.[1]?.trim() || null;
    const body = source.slice(block.length);
    let narrowed = declared === null ? null : narrowDeclaredStatus(declared);
    if (narrowed?.alias) defects.push('status-alias');
    let declaredStatus = declared;
    if (narrowed === null) {
      const lifted = bodyStatus(body);
      narrowed = lifted === null ? null : narrowDeclaredStatus(lifted);
      if (narrowed !== null) {
        declaredStatus = lifted?.trim() ?? null;
        defects.push('status-in-body');
        if (narrowed.alias) defects.push('status-alias');
      }
    }
    const statusInferred = narrowed === null;
    if (statusInferred) defects.push('status-missing');
    const status = narrowed?.status ?? 'backlog';
    const statusPatch = {
      status,
      ...(statusInferred ? { status_inferred: true } : {}),
    };
    // Re-parse with the status fixed: the parser checks status before title,
    // so only now is it known whether the declared title is usable. A usable
    // one is kept (and is the proposal's title); a missing or invalid one is
    // a defect of its own and is written from the heading or folder name.
    let proposedText = updateFrontmatter(source, statusPatch);
    const statusFixed = parseTaskFile(folderName, proposedText);
    let title = headingTitle || folderName;
    if (statusFixed.kind === 'task') {
      title = statusFixed.task.title;
    } else if (statusFixed.excluded.reason === 'missing_title') {
      defects.push('title-missing');
      proposedText = updateFrontmatter(source, { ...statusPatch, title });
    }
    return {
      folderName,
      defects,
      currentText: raw,
      proposedText,
      proposedStatus: status,
      declaredStatus,
      statusInferred,
      title,
    };
  }

  defects.push('no-frontmatter');
  const lifted = bodyStatus(source);
  const narrowed = lifted === null ? null : narrowDeclaredStatus(lifted);
  if (narrowed !== null) {
    defects.push('status-in-body');
    if (narrowed.alias) defects.push('status-alias');
  } else {
    defects.push('status-missing');
  }
  const status = narrowed?.status ?? 'backlog';
  const statusInferred = narrowed === null;
  const title = headingTitle || folderName;
  const lines = [
    '---',
    `id: ${yamlString(folderName)}`,
    `status: ${status}`,
    ...(statusInferred ? ['status_inferred: true'] : []),
    `title: ${yamlString(title)}`,
    '---',
  ];
  return {
    folderName,
    defects,
    currentText: raw,
    // The body follows the new block byte for byte (BOM excepted).
    proposedText: lines.join(eol) + eol + source,
    proposedStatus: status,
    declaredStatus: narrowed === null ? null : (lifted?.trim() ?? null),
    statusInferred,
    title,
  };
}

@injectable()
export class TaskDoctorService {
  constructor(
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fs: IFileSystemProvider,
    @inject(TOKENS.LOGGER)
    private readonly logger: Logger,
    // Same reason as `RegistryGeneratorService.scanner`: esbuild emits no
    // `design:paramtypes`, so an undecorated class parameter is `undefined`
    // in the bundled hosts.
    @inject(TASK_SPECS_TOKENS.TASK_WRITER)
    private readonly writer: TaskWriterService,
  ) {}

  // -------------------------------------------------------------------------
  // plan — pure computation, zero writes
  // -------------------------------------------------------------------------

  /**
   * Work out what is wrong and what would fix it. Writes NOTHING.
   *
   * Callers can show the result verbatim and let a human decide; `apply()` takes
   * the returned plan back unchanged.
   */
  async plan(
    workspaceRoot: string,
    options?: DoctorPlanOptions,
  ): Promise<DoctorPlanResult> {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const specsDir = path.join(root, '.ptah', 'specs');

    const stamp = await this.readStamp(specsDir);
    if (stamp.state === 'unreadable') {
      return this.stampRefusal(stamp.reason);
    }

    let folders: string[];
    try {
      folders = await this.listTaskFolders(specsDir);
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] doctor scan failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        ok: false,
        error: {
          code: 'SCAN_FAILED',
          message: `Could not read ${specsDir}.`,
        },
      };
    }

    const actions: DoctorAction[] = [];
    const warnings: DoctorWarning[] = [];
    /**
     * Every folder that parsed into a task, kept so the cross-file pass below
     * can run. A parent claim, a duplicate marker and a `relates_to` entry are
     * all statements about ANOTHER folder, so none of them can be judged from
     * the file that makes them.
     */
    const parsed: TaskSpecSummary[] = [];

    for (const folderName of folders) {
      const folderPath = path.join(specsDir, folderName);
      const docs = await this.listFileNames(folderPath);

      if (docs.includes(CARRIER_FILE)) {
        const inspection = await this.inspectCarrier(
          folderPath,
          folderName,
          options,
        );
        warnings.push(...inspection.warnings);
        if (inspection.task !== undefined) {
          parsed.push(inspection.task);
          const contradiction = statusContradiction(
            folderName,
            inspection.task.status,
            docs,
          );
          if (contradiction) warnings.push(contradiction);
        }
      } else if (!(await this.isResidue(folderPath))) {
        actions.push(await this.planAdoption(folderPath, folderName, docs));
      }

      // The collider rename is independent of the carrier: a folder can have a
      // perfectly good `task.md` and still hold the batch breakdown under its
      // pre-rename name.
      if (docs.includes(LEGACY_BATCHES_FILE) && !docs.includes(BATCHES_FILE)) {
        actions.push({
          kind: 'renameLegacyBatches',
          folderName,
          from: path.join(folderPath, LEGACY_BATCHES_FILE),
          to: path.join(folderPath, BATCHES_FILE),
        });
      }
    }

    warnings.push(...crossFileWarnings(parsed));
    warnings.push(...supersededByWarnings(parsed));

    return {
      ok: true,
      plan: {
        workspaceRoot: root,
        contractVersion: SPEC_CONTRACT_VERSION,
        stampVersion: stamp.state === 'present' ? stamp.version : null,
        actions,
        warnings,
      },
    };
  }

  // -------------------------------------------------------------------------
  // planCarrierRepairs — read-only repair proposals for existing carriers
  // -------------------------------------------------------------------------

  /**
   * Propose exact replacement text for every non-canonical `task.md` (0c.1).
   *
   * Reads only. Only `TASK_*` folders are considered, like `plan()`: a
   * README, a registry file or a plain folder such as `microsoft-store` under
   * `.ptah/specs` is not a task and must never surface as a doctor finding
   * (#1698 review). Folder names are never part of a proposal (0c.5). A carrier
   * whose YAML is unparseable is left to the existing warning path: there is
   * no byte-preserving repair for it.
   */
  async planCarrierRepairs(
    workspaceRoot: string,
  ): Promise<CarrierRepairProposal[]> {
    const specsDir = path.join(
      normalizeWorkspaceRoot(workspaceRoot),
      '.ptah',
      'specs',
    );
    const folders = await this.listTaskFolders(specsDir);

    const proposals: CarrierRepairProposal[] = [];
    for (const folderName of folders) {
      const carrier = path.join(specsDir, folderName, CARRIER_FILE);
      let raw: string;
      try {
        if (!(await this.fs.exists(carrier))) continue;
        raw = await this.fs.readFile(carrier);
      } catch (error: unknown) {
        // degradation-audit: reported - an unreadable carrier gets no repair
        // proposal; the warn names the folder and plan() still reports it as
        // `unparseable_carrier`.
        this.logger.warn(
          '[task-specs] doctor could not read a carrier for repair',
          {
            folderName,
            error: error instanceof Error ? error.message : String(error),
          },
        );
        continue;
      }
      const proposal = proposeCarrierRepair(folderName, raw);
      if (proposal === null) continue;
      if (parseTaskFile(folderName, proposal.proposedText).kind !== 'task') {
        this.logger.warn(
          '[task-specs] doctor repair proposal does not parse; dropped',
          {
            folderName,
            defects: proposal.defects,
          },
        );
        continue;
      }
      proposals.push(proposal);
    }
    return proposals;
  }

  // -------------------------------------------------------------------------
  // apply — the only mutating path, and it is fail-closed
  // -------------------------------------------------------------------------

  /**
   * Carry out a plan.
   *
   * Ordering is the safety property, not an implementation detail:
   *   1. re-check the stamp (it may have changed since `plan()`),
   *   2. compute the COMPLETE undo record, reading every byte we are about to
   *      destroy,
   *   3. write the journal,
   *   4. only then mutate.
   *
   * If step 3 fails we return before step 4. There is no partial-journal state.
   */
  async apply(plan: DoctorPlan): Promise<DoctorApplyResult> {
    const specsDir = path.join(plan.workspaceRoot, '.ptah', 'specs');

    const stamp = await this.readStamp(specsDir);
    if (stamp.state === 'unreadable') {
      const refusal = this.stampRefusal(stamp.reason);
      return {
        ok: false,
        applied: [],
        journalPath: null,
        error: refusal.error,
      };
    }

    if (plan.actions.length === 0) {
      return { ok: true, applied: [], journalPath: null };
    }

    const journalPath = path.join(specsDir, JOURNAL_FILE);

    // Step 2 — build the undo record FIRST. This reads the bytes of everything
    // a rename is going to remove, while those bytes still exist.
    let entries: DoctorJournalEntry[];
    try {
      entries = await this.buildJournalEntries(specsDir, plan, stamp);
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] doctor could not build the undo record',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        ok: false,
        applied: [],
        journalPath: null,
        error: {
          code: 'JOURNAL_WRITE_FAILED',
          message:
            'Could not read the files this repair would replace, so no undo ' +
            'record could be built. Nothing was changed.',
        },
      };
    }

    // Step 3 — the fail-closed gate (R7).
    const journal: DoctorJournal = {
      version: 1,
      createdAt: new Date().toISOString(),
      entries,
    };
    try {
      await this.fs.writeFile(journalPath, JSON.stringify(journal, null, 2));
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] doctor journal write failed — aborting before any mutation',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        ok: false,
        applied: [],
        journalPath: null,
        error: {
          code: 'JOURNAL_WRITE_FAILED',
          message:
            'Could not write the undo journal. `.ptah/**` is gitignored, so ' +
            'without it a repair could not be reversed. Nothing was changed.',
        },
      };
    }

    // Step 4 — mutate.
    const applied: DoctorAction[] = [];
    try {
      for (const action of plan.actions) {
        await this.executeAction(plan.workspaceRoot, action);
        applied.push(action);
      }
      await this.fs.writeFile(
        path.join(specsDir, CONTRACT_STAMP_FILE),
        JSON.stringify(
          { version: SPEC_CONTRACT_VERSION, appliedAt: journal.createdAt },
          null,
          2,
        ),
      );
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] doctor apply failed part-way — journal retained for undo',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        ok: false,
        applied,
        journalPath,
        error: {
          code: 'APPLY_FAILED',
          message:
            `Applied ${applied.length} of ${plan.actions.length} action(s) before failing. ` +
            `The undo journal at ${JOURNAL_FILE} is intact — run undo to roll back.`,
        },
      };
    }

    return { ok: true, applied, journalPath };
  }

  // -------------------------------------------------------------------------
  // undo — reverse creations, renames and deletions alike
  // -------------------------------------------------------------------------

  /** Reverse the last `apply()`, newest effect first. */
  async undo(workspaceRoot: string): Promise<DoctorUndoResult> {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const specsDir = path.join(root, '.ptah', 'specs');
    const journalPath = path.join(specsDir, JOURNAL_FILE);

    if (!(await this.fs.exists(journalPath))) {
      return {
        ok: false,
        reverted: 0,
        error: {
          code: 'JOURNAL_NOT_FOUND',
          message: `No ${JOURNAL_FILE} found; there is nothing to undo.`,
        },
      };
    }

    let journal: DoctorJournal;
    try {
      const raw = await this.fs.readFile(journalPath);
      journal = JSON.parse(raw) as DoctorJournal;
      if (!Array.isArray(journal.entries)) {
        throw new Error('journal has no entries array');
      }
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] doctor journal unreadable',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        ok: false,
        reverted: 0,
        error: {
          code: 'JOURNAL_UNREADABLE',
          message: `${JOURNAL_FILE} could not be parsed; refusing to guess at a rollback.`,
        },
      };
    }

    let reverted = 0;
    try {
      // Reverse order: a later effect may depend on an earlier one.
      for (const entry of [...journal.entries].reverse()) {
        await this.revertEntry(entry);
        reverted++;
      }
      await this.fs.delete(journalPath);
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] doctor undo failed part-way',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        ok: false,
        reverted,
        error: {
          code: 'APPLY_FAILED',
          message: `Reverted ${reverted} of ${journal.entries.length} effect(s) before failing.`,
        },
      };
    }

    return { ok: true, reverted };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private stampRefusal(reason: string): {
    ok: false;
    error: { code: DoctorErrorCode; message: string };
  } {
    this.logger.warn(
      '[task-specs] doctor refused — contract stamp unreadable',
      {
        reason,
      },
    );
    return {
      ok: false,
      error: {
        code: 'STAMP_UNREADABLE',
        message:
          `${CONTRACT_STAMP_FILE} exists but could not be read (${reason}). ` +
          `Refusing to run: an unreadable stamp means the migration state of ` +
          `this tree is unknown, and guessing risks re-running a repair that ` +
          `already happened.`,
      },
    };
  }

  /**
   * Read the migration stamp.
   *
   * ABSENT is a legitimate state (a tree that was never stamped) and permits the
   * doctor to run. UNREADABLE is not: it is indistinguishable from a corrupted
   * or partially-written stamp, so it fails closed.
   */
  private async readStamp(specsDir: string): Promise<StampState> {
    const stampPath = path.join(specsDir, CONTRACT_STAMP_FILE);
    let exists: boolean;
    try {
      exists = await this.fs.exists(stampPath);
    } catch (error: unknown) {
      return {
        state: 'unreadable',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    if (!exists) return { state: 'absent' };

    try {
      const raw = await this.fs.readFile(stampPath);
      const parsed = JSON.parse(raw) as { version?: unknown };
      if (typeof parsed.version !== 'number') {
        return { state: 'unreadable', reason: 'no numeric "version" field' };
      }
      return { state: 'present', version: parsed.version };
    } catch (error: unknown) {
      return {
        state: 'unreadable',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Read only the requested task, without exposing carrier contents to callers. */
  async proposeTaskRepair(
    workspaceRoot: string,
    folderName: string,
  ): Promise<{ status: TaskStatus; title: string } | null> {
    const specsDir = path.join(
      normalizeWorkspaceRoot(workspaceRoot),
      '.ptah',
      'specs',
    );
    if (!(await this.listTaskFolders(specsDir)).includes(folderName))
      return null;

    const folder = path.join(specsDir, folderName);
    const entries = await this.fs.readDirectory(folder);
    const carrier = entries.find(
      (entry) => entry.name.toLowerCase() === CARRIER_FILE,
    );
    if (carrier) {
      if (carrier.type !== FileType.File) return null;
      const raw = await this.fs.readFile(path.join(folder, carrier.name));
      const repair = proposeCarrierRepair(folderName, raw);
      if (!repair) return null;
      const parsed = parseTaskFile(folderName, repair.proposedText);
      if (parsed.kind !== 'task' || !parsed.task.frontmatterValid) return null;
      return { status: repair.proposedStatus, title: repair.title };
    }

    if (isResidueFolder(entries.map((entry) => entry.name))) return null;
    if (
      entries.some(
        (entry) =>
          entry.name.toLowerCase() === CONTEXT_FILE &&
          entry.type !== FileType.File,
      )
    ) {
      return null;
    }
    const docs = entries
      .filter((entry) => entry.type === FileType.File)
      .map((entry) => entry.name);
    const { status, title } = await this.planAdoption(folder, folderName, docs);
    return { status, title };
  }

  private async listTaskFolders(specsDir: string): Promise<string[]> {
    if (!(await this.fs.exists(specsDir))) return [];
    const entries = await this.fs.readDirectory(specsDir);
    return entries
      .filter((e) => e.type === FileType.Directory)
      .map((e) => e.name)
      .filter((name) => TASK_FOLDER_RE.test(name))
      .sort();
  }

  /** Residue of a removed task is not adopted — see {@link isResidueFolder}. */
  private async isResidue(folderPath: string): Promise<boolean> {
    try {
      const entries = await this.fs.readDirectory(folderPath);
      return isResidueFolder(entries.map((e) => e.name));
    } catch {
      // degradation-audit: optional-capability - an unreadable folder is not
      // residue, so the doctor still plans its adoption as before. Nothing is
      // skipped because of this failure.
      return false;
    }
  }

  private async listFileNames(folderPath: string): Promise<string[]> {
    try {
      const entries = await this.fs.readDirectory(folderPath);
      return entries.filter((e) => e.type === FileType.File).map((e) => e.name);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn here; an unreadable
      // folder lists no documents, so callers see none in it.
      this.logger.warn('[task-specs] doctor could not list a task folder', {
        folderName: path.basename(folderPath),
        code: (error as NodeJS.ErrnoException | null)?.code,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Inspect an existing carrier for things worth SAYING but not worth changing.
   *
   * A mismatched `id:` lands here and nowhere else — see the class comment for
   * why normalizing it would destroy information.
   */
  private async inspectCarrier(
    folderPath: string,
    folderName: string,
    options?: DoctorPlanOptions,
  ): Promise<CarrierInspection> {
    const unreadable: CarrierInspection = {
      warnings: [
        {
          folderName,
          code: 'unparseable_carrier',
          message: `${folderName} has a carrier that could not be read.`,
        },
      ],
    };
    if (options?.canReadCarrier && !(await options.canReadCarrier(folderName)))
      return unreadable;

    let raw: string;
    try {
      raw = await this.fs.readFile(path.join(folderPath, CARRIER_FILE));
    } catch {
      return unreadable;
    }

    const parsed = parseTaskFile(folderName, raw);
    if (parsed.kind !== 'task') {
      return {
        warnings: [
          {
            folderName,
            code: 'unparseable_carrier',
            message: `${folderName} has a carrier excluded as '${parsed.excluded.reason}'. Fix it by hand — the doctor will not rewrite a carrier it cannot read.`,
          },
        ],
      };
    }

    return {
      task: parsed.task,
      warnings: parsed.task.validationIssues
        .filter((issue) => issue.code === 'id_mismatch')
        .map((issue) => ({
          folderName,
          code: 'id_mismatch' as const,
          message:
            `${issue.message} Left as-is deliberately: the declared id is the ` +
            `only record that it was ever handed out, and erasing it would let ` +
            `the allocator re-issue it to a different task.`,
        })),
    };
  }

  /**
   * Decide what an orphaned folder should become.
   *
   * Status is DEDUCED, never asserted, so the result always carries
   * `status_inferred`. The ordering matters: a folder holding a test report or
   * a review is finished work whose carrier went missing, and calling that
   * `backlog` would misreport completed work as never started.
   */
  private async planAdoption(
    folderPath: string,
    folderName: string,
    docs: string[],
  ): Promise<AdoptAction> {
    // Matched against the folder's ACTUAL filenames (D1). The previous version
    // intersected `docs` with the closed `DOC_FILES` set, so a folder whose
    // only evidence was `batch2-logic-review.md` produced an empty
    // `inferredFrom` and adopted as `backlog` despite three shipped commits.
    const completion = docs.filter(isCompletionArtifact).sort();
    const planning = docs.filter(isPlanningArtifact).sort();

    let status: TaskStatus = 'backlog';
    let inferredFrom: string[] = [];
    if (completion.length > 0) {
      status = 'done';
      inferredFrom = completion;
    } else if (planning.length > 0) {
      status = 'in_progress';
      inferredFrom = planning;
    }

    const declared = await this.readDeclaredMetadata(folderPath);

    return {
      kind: 'adopt',
      folderName,
      title: await this.inferTitle(folderPath, folderName, declared.title),
      // Lifted from the prose doc when it declares one (D2). `status` is NEVER
      // lifted the same way: several folders declare a stale `in_progress` in
      // prose that the artifacts contradict, and the artifacts are evidence
      // while the prose is a claim. Absent a declaration this stays the neutral
      // default, stated in `--plan` output before anything is written.
      type: declared.type ?? 'FEATURE',
      status,
      inferredFrom,
    };
  }

  /**
   * Lift `type` and `title` from whatever the folder's prose already declares.
   *
   * Two shapes are recognised, both present in this tree:
   *  - a full carrier frontmatter block at the head of `context.md`
   *    (`TASK_2026_164`, `TASK_2026_166` declare `type: CREATIVE` there);
   *  - a `**Type**: BUGFIX` line in the opening prose (`161`, `168`, `170`).
   *
   * This is deliberately a hand-rolled scan rather than a `parseTaskFile` call:
   * `context.md` is agent-owned prose that happens to open with frontmatter, not
   * a carrier, and running the carrier parser over it would report exclusions
   * for a file that is not required to satisfy the carrier contract at all.
   */
  private async readDeclaredMetadata(
    folderPath: string,
  ): Promise<{ type?: TaskType; title?: string }> {
    let raw: string;
    try {
      raw = await this.fs.readFile(path.join(folderPath, CONTEXT_FILE));
    } catch (error: unknown) {
      // degradation-audit: optional-capability - a folder without context.md
      // declares no metadata ({}); other read failures are logged at warn and
      // also return {}.
      // Node uses ENOENT; vscode.workspace.fs uses FileNotFound.
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== 'ENOENT' && code !== 'FileNotFound') {
        this.logger.warn('[task-specs] doctor could not read context.md', {
          folderName: path.basename(folderPath),
          code,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return {};
    }

    const lines = raw.split(/\r?\n/);
    const declared: { type?: TaskType; title?: string } = {};

    // Frontmatter block, when the prose opens with one.
    if (lines[0]?.trim() === '---') {
      for (const line of lines.slice(1)) {
        if (line.trim() === '---') break;
        const field = /^([A-Za-z_]+):\s*(.+?)\s*$/.exec(line);
        if (!field) continue;
        const [, key, value] = field;
        const unquoted = value.replace(/^["']|["']$/g, '');
        if (key === 'type') declared.type = toTaskType(unquoted);
        else if (key === 'title' && unquoted.length > 0) {
          declared.title = unquoted;
        }
      }
    }

    // `**Type**: X` in the opening prose. Bounded to the first 40 lines so a
    // sentence deep in a narrative cannot masquerade as a declaration.
    if (declared.type === undefined) {
      for (const line of lines.slice(0, 40)) {
        const match = /^\s*[*_]{0,2}Type[*_]{0,2}\s*:\s*([A-Za-z_]+)/.exec(
          line,
        );
        const parsed = match ? toTaskType(match[1]) : undefined;
        if (parsed !== undefined) {
          declared.type = parsed;
          break;
        }
      }
    }

    return declared;
  }

  /**
   * Best available human-readable title, in descending order of trust.
   *
   * The fallback chain exists because the naive "first H1 of `context.md`"
   * produced content-free titles for 3 of 12 real folders (D3): `context.md`
   * conventionally opens `# TASK_2026_170 — Context`, which restates the id and
   * says nothing, and a folder with no `context.md` fell straight through to the
   * bare folder name while its one review file carried a serviceable H1. A board
   * row reading "TASK_2026_170 — Context" is the unknown-task outcome under a
   * different spelling.
   */
  private async inferTitle(
    folderPath: string,
    folderName: string,
    declaredTitle?: string,
  ): Promise<string> {
    if (
      declaredTitle !== undefined &&
      !isUninformativeTitle(declaredTitle, folderName)
    ) {
      return declaredTitle;
    }

    const docs = await this.listFileNames(folderPath);
    // `context.md` first, then the rest of the prose in a stable order, so the
    // proposed title does not depend on directory-listing order.
    const candidates = [
      CONTEXT_FILE,
      ...docs
        .filter((name) => name !== CONTEXT_FILE && name.endsWith('.md'))
        .sort(),
    ];

    for (const doc of candidates) {
      let raw: string;
      try {
        raw = await this.fs.readFile(path.join(folderPath, doc));
      } catch {
        continue;
      }
      for (const line of raw.split(/\r?\n/)) {
        const heading = /^#\s+(.+?)\s*$/.exec(line);
        if (!heading) continue;
        const title = heading[1];
        if (title.length > 0 && !isUninformativeTitle(title, folderName)) {
          return title;
        }
      }
    }

    // Nothing in the folder says anything. The folder name is at least honest.
    return folderName;
  }

  /**
   * Compute the complete undo record for a plan, BEFORE anything is mutated.
   *
   * Every rename reads its source bytes here, while they still exist. The stamp
   * write is journaled too — otherwise undo would leave behind a stamp claiming
   * a migration that had been rolled back.
   */
  private async buildJournalEntries(
    specsDir: string,
    plan: DoctorPlan,
    stamp: StampState,
  ): Promise<DoctorJournalEntry[]> {
    const entries: DoctorJournalEntry[] = [];

    for (const action of plan.actions) {
      if (action.kind === 'adopt') {
        entries.push({
          kind: 'create',
          path: path.join(specsDir, action.folderName, CARRIER_FILE),
        });
        continue;
      }

      const bytes = await this.fs.readFileBytes(action.from);
      entries.push({
        kind: 'rename',
        from: action.from,
        to: action.to,
        contentBase64: Buffer.from(bytes).toString('base64'),
      });
    }

    const stampPath = path.join(specsDir, CONTRACT_STAMP_FILE);
    if (stamp.state === 'absent') {
      entries.push({ kind: 'create', path: stampPath });
    } else {
      const previous = await this.fs.readFileBytes(stampPath);
      entries.push({
        kind: 'delete',
        path: stampPath,
        contentBase64: Buffer.from(previous).toString('base64'),
      });
    }

    return entries;
  }

  private async executeAction(
    workspaceRoot: string,
    action: DoctorAction,
  ): Promise<void> {
    if (action.kind === 'adopt') {
      const result = await this.writer.adoptFolder(
        workspaceRoot,
        action.folderName,
        {
          title: action.title,
          type: action.type,
          status: action.status,
          description: action.description,
          // ALWAYS. A deduced status that does not say it was deduced is a
          // fabricated fact.
          statusInferred: true,
        },
      );
      if (!result.success) {
        throw new Error(
          `adopt ${action.folderName} failed: ${result.error.code}`,
        );
      }
      return;
    }

    // The port has no `rename` — deliberately, since `vscode.workspace.fs`
    // offers nothing atomic here either. Copy-then-delete is honest about that,
    // and the journal already holds the source bytes if this is interrupted.
    const bytes = await this.fs.readFileBytes(action.from);
    await this.fs.writeFileBytes(action.to, bytes);
    await this.fs.delete(action.from);
  }

  private async revertEntry(entry: DoctorJournalEntry): Promise<void> {
    if (entry.kind === 'create') {
      if (await this.fs.exists(entry.path)) {
        await this.fs.delete(entry.path);
      }
      return;
    }
    if (entry.kind === 'delete') {
      await this.fs.writeFileBytes(
        entry.path,
        new Uint8Array(Buffer.from(entry.contentBase64, 'base64')),
      );
      return;
    }
    // rename: put the original back byte-for-byte, then remove the copy.
    await this.fs.writeFileBytes(
      entry.from,
      new Uint8Array(Buffer.from(entry.contentBase64, 'base64')),
    );
    if (await this.fs.exists(entry.to)) {
      await this.fs.delete(entry.to);
    }
  }
}
