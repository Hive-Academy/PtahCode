/**
 * spec-extractor — pure(ish) reader for a single `.ptah/specs/TASK_*` folder.
 *
 * Task-level completion is driven ENTIRELY by the `task.md` frontmatter contract
 * (shared `parseTaskFile` from `@ptah-extension/task-specs`): a folder with no
 * valid `task.md` is skipped (returns `null`), and `completed` means the
 * frontmatter `status` is `done` or `cancelled`. There is no legacy emoji /
 * state-file / marker-file completion inference (TASK_2026_157, no-legacy).
 *
 * The orchestration skill still writes graded, attributed artifacts here:
 *  - `batches.md` — per-batch `**Recommended Executor**` (the subagent slug)
 *                  plus a word-token COMPLETE/FAILED status. Its former name
 *                  `tasks.md` is read as a PERMANENT fallback: task folders live
 *                  under the gitignored `.ptah/**`, so no migration can ever be
 *                  assumed to have run, and the fallback is never deprecated.
 *  - `*-review.md` / `test-report.md` — graded critique of the work produced.
 *
 * The parse helpers (`parseBatchVerdicts`, `detectStatus`, `normalizeExecutor`)
 * are exported pure functions so they can be unit-tested without the filesystem.
 */
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import {
  basename,
  dirname,
  join,
  relative,
  resolve,
  isAbsolute,
} from 'node:path';
import { parseTaskFile } from '@ptah-extension/task-specs';
import {
  BATCHES_FILE,
  CARRIER_FILE,
  LEGACY_BATCHES_FILE,
  labelKey,
  type TaskSpecSummary,
  type TaskStatus,
} from '@ptah-extension/shared';

export type SpecBatchStatus = 'COMPLETE' | 'FAILED';

export interface SpecBatchVerdict {
  readonly slug: string;
  readonly status: SpecBatchStatus;
}

export interface HarvestedSpec {
  readonly taskId: string;
  readonly dir: string;
  /** Frontmatter `status` of the task's `task.md` carrier. */
  readonly taskStatus: TaskStatus;
  /**
   * The carrier carries the retirement mark: a `superseded_by` relation or the
   * reserved `archived` label (TASK_2026_2412 0e.6). A retired *task* is this
   * mark on a `cancelled` carrier; the harvester checks both, because an
   * archived `done` task is still a completed task.
   */
  readonly retired: boolean;
  readonly completed: boolean;
  readonly harvested: boolean;
  readonly batches: readonly SpecBatchVerdict[];
  /** Concatenated, trimmed task-level review text (graded findings). */
  readonly reviewFindings: string;
  readonly windowStart: number;
  readonly windowEnd: number;
  readonly artifactDigest: string;
  readonly reviews: readonly SpecReviewVerdict[];
  readonly diagnostics: readonly string[];
  readonly reviewsWithoutVerdict: number;
  readonly reviewsUnparsed: number;
  /**
   * A TRANSIENT failure left the verdict evidence incomplete, so `reviews` or
   * `batches` must not be read as "this task has none". The harvester prunes
   * grades against both, so an incomplete set would delete recorded grades
   * (TASK_2026_2569 A). The next run can succeed, so the harvest stops and
   * retries. A truly absent folder or file is not a failure: the carrier was
   * already read from this directory, so an absent artifact means it was
   * removed and has no verdict to lose.
   */
  readonly scanFailed: boolean;
  /**
   * The verdict evidence is INCOMPLETE, but every entry in it is valid and no
   * retry can complete it: the list was cut at the artifact cap, or a listed
   * review, or `batches.md`, is permanently unreadable, oversized or excluded.
   *
   * The harvest still grades what it read and still writes its marker, so the
   * task settles instead of failing on every future run. Only the prune is
   * skipped, because an incomplete set is no evidence that the grades outside
   * it are stale (TASK_2026_2569 A).
   */
  readonly reviewsIncomplete: boolean;
  /**
   * Review chains whose verdict is withheld because a listed file of the same
   * or a higher rank was never read. Their reviews are NOT in `reviews`, so no
   * stale verdict reaches the task events or the grade rows. Each entry names
   * the file and the kind of failure, so a caller can count and log a reason
   * that identifies the artifact (TASK_2026_2569 A).
   */
  readonly blockedReviewChains: readonly BlockedReviewChain[];
  /**
   * The error code of a permanent review LISTING failure, or `null`. The names
   * of the unread files are then unknown, so every review-based verdict of the
   * task is withheld and `reviews` is empty.
   */
  readonly reviewListingBlocked: string | null;
  readonly reviewOutcome: WorkOutcome;
}

/** A review chain whose verdict is withheld, and the file that withheld it. */
export interface BlockedReviewChain {
  /** The chain key, as {@link latestWorkReviewRounds} derives it. */
  readonly chain: string;
  /** The unread file, relative to the task folder. Never an absolute path. */
  readonly file: string;
  /** `absent`, `oversized`, `excluded`, `unreadable-permanent` or `truncated`. */
  readonly kind: string;
}

export interface SpecReviewVerdict {
  readonly file: string;
  readonly digest: string;
  /** Terminal grade value. A recognized revision has no grade value. */
  readonly verdict: 'pass' | 'fail' | null;
  readonly runId: string | null;
  readonly sessionId: string | null;
  readonly batch: number | null;
  readonly taskId: string | null;
  /** `lstat` mtime (ms) of the review file for diagnostics. */
  readonly modifiedAt: number;
}

export type TaskVerdict = 'succeeded' | 'failed';
export type ReviewVerdict = 'approve' | 'reject' | 'revise' | null;

export const HARVEST_MARKER_FILE = '.harvested.json';

/**
 * Review artifacts read from a task folder: `<name>-review.md` with an optional
 * suffix (`code-logic-review-phase-a.md`, `visual-review-home.md`),
 * `test-report.md` with an optional suffix (`test-report-batch-2.md`), and
 * tribunal `judge-round-<n>.json` files.
 */
const REVIEW_FILE_PATTERN =
  /^(?:(?:[\w.-]+-)?(?:re-?review|review)(?:[-.][\w.-]+)?\.md|test-report(?:-[\w-]+)?\.md|judge-round-\d+\.json)$/i;
const FIX_REPORT_PATTERN = /fix-report|(?:^|-)review-fixes-report/i;

/**
 * Reviews of planning documents rather than of the delivered work. They never
 * decide a task verdict (P3). Tested against the name before its first
 * `-review` only, so a work review's suffix (`code-style-review-architecture-
 * compliance.md`) does not make it a document review.
 */
const DOCUMENT_REVIEW_PATTERN =
  /(?:^|-)(?:plan|architecture|design(?:-spec|-doc(?:ument)?|-handoff)?|task-description)(?=[.-]|$)/i;

const MAX_FINDINGS_CHARS = 6000;
const MAX_ARTIFACT_BYTES = 256 * 1024;
const MAX_ARTIFACTS = 64;

const APPROVAL =
  /^(?:approved? with notes|pass with notes|ready for done|approved?|pass(?:ed)?|complete|success|ready)(?=$|[ .(])/;
const REVISION =
  /^(?:approved? (?:with (?:changes|fixes|defects?|minors?|minor changes)|after fixes)|needs revision|changes (?:required|requested|needed)|request changes|needs work|conditional|revise|changes)(?=$|[ .(])/;
const REJECTION = /^(?:reject(?:ed)?|fail(?:ed)?|blocked|blocker)(?=$|[ .(])/;
const LEADING_SCORE = /^(?:score:\s*)?\d+(?:\.\d+)?\s*\/\s*\d+\s*[.—–·:-]\s*/i;
const TRAILING_SCORE =
  /\s*[.—–·-]\s*(?:score:\s*)?\d+(?:\.\d+)?\s*\/\s*\d+(?=$|[.\s])/i;
const HEADING =
  /^#{1,6}\s+(?:\d+\.\s+)?(?:(?:final|score and)\s+)?(?:verdict|review status|status)$/i;

function verdictValue(value: string, labelled: boolean): ReviewVerdict {
  const phrase = value
    .replace(/^(?:[✅✔☑❌✖❎🚫⚠]\uFE0F?\s*)+/u, '')
    .replace(LEADING_SCORE, '')
    .split(/\s*[—–·]\s*|\s+-\s+/, 1)[0]
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\.$/, '');
  for (const [pattern, verdict] of [
    [REVISION, 'revise'],
    [APPROVAL, 'approve'],
    [REJECTION, 'reject'],
  ] as const) {
    const match = pattern.exec(phrase);
    if (!match) continue;
    const tail = phrase.slice(match[0].length);
    if (!tail || (labelled && /^(?:[.]|\s*\(| after the fix\b)/.test(tail)))
      return verdict;
    if (labelled && verdict === 'revise' && match[0] !== 'changes')
      return verdict;
  }
  return null;
}

function reviewJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    // degradation-audit: optional-capability - malformed review JSON has no verdict.
    return null;
  }
}

function jsonVerdict(data: Record<string, unknown>): ReviewVerdict {
  const value =
    data['finalVerdict'] ??
    data['final_verdict'] ??
    data['verdict'] ??
    data['status'];
  const verdict =
    typeof value === 'string' ? verdictValue(value.trim(), false) : null;
  return (
    verdict ??
    (typeof data['pass'] === 'boolean'
      ? data['pass']
        ? 'approve'
        : 'reject'
      : null)
  );
}

/** Parse explicit verdict forms in the first and last 40 lines of a review. */
export function parseVerdict(text: string): ReviewVerdict {
  if (/^\s*\{/.test(text)) {
    const data = reviewJson(text);
    return data ? jsonVerdict(data) : null;
  }
  const lines = text.split(/\r?\n/);
  let explicit: ReviewVerdict = null;
  let bare: ReviewVerdict = null;
  let heading = false;
  let fence: string | undefined;
  for (const [index, raw] of lines.entries()) {
    const marker = /^\s*(\x60{3,}|~{3,})/.exec(raw)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && raw.trim() === marker)
        fence = undefined;
      heading = false;
      continue;
    }
    if (fence || (index >= 40 && index < lines.length - 40)) {
      heading = false;
      continue;
    }
    const line = raw
      .replace(/^\s*[-*+]\s+/, '')
      .replace(/\*\*|\x60/g, '')
      .trim();
    if (!line) continue;
    const body = line.replace(/^#{1,6}\s+/, '').replace(LEADING_SCORE, '');
    const field =
      /^(?:final\s+)?(?:verdict|review status|status|recommendation)\s*:\s*(.+)$/i.exec(
        body,
      ) ??
      /^\*\*\s*(?:final\s+)?verdict\s+(.+?)\*\*\s*$/i.exec(raw.trim()) ??
      /^\|\s*assessment\s*\|\s*([^|]+)\|/i.exec(body);
    if (field) {
      explicit =
        verdictValue(field[1].replace(/\*\*|\x60/g, '').trim(), true) ??
        explicit;
    } else if (heading && !line.startsWith('#')) {
      explicit = verdictValue(body, true) ?? explicit;
    } else if (!line.startsWith('#')) {
      const score = TRAILING_SCORE.exec(line);
      bare =
        verdictValue(score ? line.slice(0, score.index) : line, false) ?? bare;
    }
    heading = HEADING.test(line);
  }
  return explicit ?? bare;
}

function stringField(
  value: Record<string, unknown>,
  ...keys: string[]
): string | null {
  for (const key of keys)
    if (typeof value[key] === 'string' && value[key])
      return value[key] as string;
  return null;
}

function reviewTaskId(
  content: string,
  data?: Record<string, unknown>,
): string | null {
  return data
    ? stringField(data, 'taskId', 'task_id')
    : (/^\s*task[_ -]?id\s*:\s*(TASK_[\w-]+)/im.exec(content)?.[1] ?? null);
}

export function parseReviewVerdict(
  file: string,
  content: string,
  digest: string,
  modifiedAt: number,
): SpecReviewVerdict | null {
  const data = file.toLowerCase().endsWith('.json')
    ? reviewJson(content)
    : undefined;
  return reviewRecord(file, content, digest, modifiedAt, data);
}

/** The `errno` code of a filesystem rejection, when it carries one. */
function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  const { code } = error as { code?: unknown };
  return typeof code === 'string' ? code : undefined;
}

function reviewRecord(
  file: string,
  content: string,
  digest: string,
  modifiedAt: number,
  data: Record<string, unknown> | null | undefined,
): SpecReviewVerdict | null {
  const parsed =
    data === undefined ? parseVerdict(content) : data && jsonVerdict(data);
  if (!parsed) return null;
  const verdict =
    parsed === 'approve' ? 'pass' : parsed === 'reject' ? 'fail' : null;
  if (data) {
    const rawBatch = data['batch'] ?? data['batchNumber'];
    return {
      file,
      digest,
      verdict,
      modifiedAt,
      taskId: reviewTaskId(content, data),
      runId: stringField(data, 'runId', 'run_id'),
      sessionId: stringField(data, 'sessionId', 'session_id'),
      batch:
        typeof rawBatch === 'number' && Number.isSafeInteger(rawBatch)
          ? rawBatch
          : null,
    };
  }
  const batchText = /^\s*batch\s*:\s*(\d+)/im.exec(content)?.[1];
  return {
    file,
    digest,
    verdict,
    modifiedAt,
    runId: /^\s*run[_ -]?id\s*:\s*([\w:-]+)/im.exec(content)?.[1] ?? null,
    sessionId:
      /^\s*session[_ -]?id\s*:\s*([\w:-]+)/im.exec(content)?.[1] ?? null,
    batch:
      batchText && Number.isSafeInteger(Number(batchText))
        ? Number(batchText)
        : null,
    taskId: reviewTaskId(content),
  };
}

/**
 * True when a review file grades a planning document (implementation plan,
 * architecture, design spec, task description) rather than the delivered work.
 */
export function isDocumentReview(file: string): boolean {
  const subjectEnd = file.search(/-(?:re-?review|review)\b/i);
  return (
    subjectEnd > 0 && DOCUMENT_REVIEW_PATTERN.test(file.slice(0, subjectEnd))
  );
}

function reviewArtifactPriority(file: string): number {
  if (/^judge-round-/i.test(file)) return 2;
  return Number(isDocumentReview(file));
}

function reviewRound(file: string): { chain: string; rank: number } {
  const stem = file.toLowerCase().replace(/\.(?:md|json)$/, '');
  const suffix =
    /(?:(?:-re-?review)?(?:-(?:round-?|delta|r|v)?(\d+)|\.[br](\d+)[a-z]?)|-(final|fix(?:es)?|re-?review))$/.exec(
      stem,
    );
  if (!suffix) return { chain: stem, rank: 0 };
  const base = stem.slice(0, suffix.index);
  const chain =
    /^-re-?review/.test(suffix[0]) && !/(?:^|-)review(?:-|$)/.test(base)
      ? base + '-review'
      : base;
  const rank =
    suffix[3] === 'final'
      ? Infinity
      : suffix[3]
        ? Number.MAX_SAFE_INTEGER
        : Math.min(Number(suffix[1] ?? suffix[2]), Number.MAX_SAFE_INTEGER - 1);
  return { chain, rank: Math.max(1, rank) };
}

type WorkOutcome =
  TaskVerdict | 'conflicting-verdicts' | 'revise-unresolved' | 'no-verdict';

function winningReviewChains(
  reviews: readonly SpecReviewVerdict[],
): Map<string, { rank: number; reviews: SpecReviewVerdict[] }> {
  const work = reviews.filter((review) => !isDocumentReview(review.file));
  const final = work.filter((review) => !/^judge-round-/i.test(review.file));
  const chains = new Map<
    string,
    { rank: number; reviews: SpecReviewVerdict[] }
  >();
  for (const review of final.length ? final : work) {
    const { chain, rank } = reviewRound(review.file);
    const current = chains.get(chain);
    if (!current || rank > current.rank) {
      chains.set(chain, { rank, reviews: [review] });
    } else if (rank === current.rank) {
      current.reviews.push(review);
    }
  }
  return chains;
}

export function latestWorkReviewRounds(
  reviews: readonly SpecReviewVerdict[],
): SpecReviewVerdict[] {
  return [...winningReviewChains(reviews).values()].flatMap(
    (chain) => chain.reviews,
  );
}

/** A listed review whose verdict never arrived, and the reason. */
interface UnreadReview {
  readonly file: string;
  readonly kind: string;
}

/** True for a tribunal judge round, which only decides when no final review does. */
const isJudgeRound = (file: string): boolean => /^judge-round-/i.test(file);

/** A work review that can decide a chain on its own. */
const decidesTheWork = (file: string): boolean =>
  !isDocumentReview(file) && !isJudgeRound(file);

/**
 * Withhold the verdict of every chain that an unread file could still change.
 *
 * {@link winningReviewChains} keeps only the highest rank PRESENT in the set,
 * so a newer round that was never read is simply not there and an older round
 * wins its chain. The stale verdict then reaches `reconcileTaskEvents` through
 * {@link taskVerdict} AND the grade rows through `review.verdict`, so it is
 * written to durable data (found in the independent review of TASK_2026_2569 A).
 *
 * A chain is blocked when an unread file of the SAME or a higher rank belongs
 * to it. The same rank counts, because an equal sibling can carry the opposite
 * verdict. When the listing itself failed, every review-based verdict of the
 * task is blocked, because the unread names are then unknown. A judge round
 * never wins only because a final review was not read. Document reviews never
 * decide the work verdict, so an unread one blocks nothing.
 *
 * The blocked reviews are dropped from the set instead of being flagged, so
 * every consumer of `reviews` is covered by construction. Chains with a
 * complete set keep their verdict and their grades; the rows of a blocked
 * chain survive because `reviewsIncomplete` always skips the prune.
 */
function blockUndecidedChains(
  reviews: readonly SpecReviewVerdict[],
  unread: readonly UnreadReview[],
  listingBlocked: string | null,
): {
  readonly reviews: readonly SpecReviewVerdict[];
  readonly blocked: readonly BlockedReviewChain[];
} {
  if (listingBlocked !== null) return { reviews: [], blocked: [] };
  if (unread.length === 0) return { reviews, blocked: [] };
  const bestRead = new Map<string, number>();
  for (const review of reviews) {
    if (isDocumentReview(review.file)) continue;
    const { chain, rank } = reviewRound(review.file);
    bestRead.set(chain, Math.max(bestRead.get(chain) ?? -1, rank));
  }
  const blocked: BlockedReviewChain[] = [];
  const blockedChains = new Set<string>();
  for (const entry of unread) {
    if (isDocumentReview(entry.file)) continue;
    const { chain, rank } = reviewRound(entry.file);
    // No read review in the chain gives `-1`, so an unread file alone in its
    // chain blocks it: its verdict could decide the task by itself.
    if (rank < (bestRead.get(chain) ?? -1)) continue;
    // One entry per CHAIN, named after the first file that blocked it, so the
    // artifact cap cannot flood the caller's reasons with one key per file.
    if (blockedChains.has(chain)) continue;
    blocked.push({ chain, file: entry.file, kind: entry.kind });
    blockedChains.add(chain);
  }
  let kept = reviews.filter(
    (review) => !blockedChains.has(reviewRound(review.file).chain),
  );
  // The judge fallback must not win because a final review was not read. Every
  // such file already blocked its own chain above, so no reason is added here.
  if (
    !kept.some((review) => decidesTheWork(review.file)) &&
    unread.some((entry) => decidesTheWork(entry.file))
  ) {
    kept = kept.filter((review) => isDocumentReview(review.file));
  }
  return { reviews: kept, blocked };
}

function workOutcome(reviews: readonly SpecReviewVerdict[]): WorkOutcome {
  const chains = winningReviewChains(reviews);
  if (!chains.size) return 'no-verdict';
  const latest = [...chains.values()].map(({ reviews: winners }) => ({
    verdicts: new Set(winners.map((review) => review.verdict)),
  }));
  if (
    latest.some(({ verdicts }) => verdicts.size === 1 && verdicts.has('fail'))
  )
    return 'failed';
  if (latest.some(({ verdicts }) => verdicts.size > 1))
    return 'conflicting-verdicts';
  const revised = latest.filter(({ verdicts }) => verdicts.has(null));
  if (!revised.length) return 'succeeded';
  return revised.length === latest.length
    ? 'revise-unresolved'
    : 'conflicting-verdicts';
}

/** Resolve work review chains, with carrier handling for existing callers. */
export function taskVerdict(
  reviews: readonly SpecReviewVerdict[],
): TaskVerdict | null;
export function taskVerdict(
  spec: Pick<HarvestedSpec, 'taskStatus' | 'reviews'>,
): TaskVerdict | null;
export function taskVerdict(
  input:
    | readonly SpecReviewVerdict[]
    | Pick<HarvestedSpec, 'taskStatus' | 'reviews'>,
): TaskVerdict | null {
  if ('taskStatus' in input) {
    if (input.taskStatus === 'cancelled') return 'failed';
    if (input.taskStatus !== 'done') return null;
  }
  const outcome = workOutcome('reviews' in input ? input.reviews : input);
  return outcome === 'succeeded' || outcome === 'failed' ? outcome : null;
}

/** The reserved label that marks an archived task (TASK_2026_2412 0e). */
export const ARCHIVED_LABEL = 'archived';

/**
 * Whether a carrier carries the retirement mark: a non-empty `superseded_by`
 * relation or the reserved `archived` label (compared on {@link labelKey}, so
 * `Archived` and `archived ` are the same label). Withdrawal of the mark
 * un-retires the task, so a later restore harvests normally.
 */
export function retiredMark(
  task: Pick<TaskSpecSummary, 'labels' | 'archived' | 'supersededBy'>,
): boolean {
  if (task.archived === true) return true;
  if (task.labels.some((label) => labelKey(label) === ARCHIVED_LABEL))
    return true;
  return (
    typeof task.supersededBy === 'string' && task.supersededBy.trim().length > 0
  );
}

/**
 * Reduce a raw `**Recommended Executor**` value to a single subagent slug.
 * Strips markdown/brackets, keeps the first pipe/comma-delimited segment, and
 * returns the leading kebab token (`backend-developer`). Non-agent executors
 * like "CLI agent" reduce to a harmless token that matches no library slug.
 */
export function normalizeExecutor(raw: string): string | null {
  const cleaned = raw.replace(/[[\]`*]/g, '').trim();
  const first = cleaned.split(/[|,]/)[0]?.trim() ?? '';
  const match = /^[a-z0-9]+(?:-[a-z0-9]+)*/i.exec(first);
  return match ? match[0].toLowerCase() : null;
}

/**
 * Classify a chunk of tasks.md text into a terminal verdict. FAILED wins over
 * COMPLETE; an unresolved (pending/in-progress) chunk returns null.
 */
export function detectStatus(text: string): SpecBatchStatus | null {
  if (/\bFAILED\b/.test(text)) return 'FAILED';
  if (/\b(PENDING|IN PROGRESS|IMPLEMENTED)\b/.test(text)) return null;
  if (/\bCOMPLETE\b/.test(text)) return 'COMPLETE';
  return null;
}

/**
 * Parse per-batch verdicts from tasks.md. Each `## Batch` block contributes one
 * verdict keyed on its executor slug, using the batch-heading status (falling
 * back to the aggregate status of the block's text). Batches without a terminal
 * status or a resolvable executor are skipped.
 */
export function parseBatchVerdicts(tasksMd: string): SpecBatchVerdict[] {
  const blocks = tasksMd.split(/^##\s+Batch\b/im).slice(1);
  const verdicts: SpecBatchVerdict[] = [];
  for (const block of blocks) {
    const headingLine = block.split('\n', 1)[0] ?? '';
    const execMatch = /\*\*Recommended Executor\*\*:\s*(.+)/i.exec(block);
    if (!execMatch) continue;
    const slug = normalizeExecutor(execMatch[1]);
    if (!slug) continue;
    const status = detectStatus(headingLine);
    if (!status) continue;
    verdicts.push({ slug, status });
  }
  return verdicts;
}

/**
 * Why one artifact produced no text. Three outcomes matter to the harvester,
 * because it prunes grades against the review set (TASK_2026_2569 A):
 *
 *  - `absent`: nothing to lose. Normal.
 *  - `oversized`, `excluded`, `unreadable-permanent`: the artifact EXISTS and
 *    its verdict is unknown, but nothing will ever change that by itself. The
 *    harvest must proceed and skip only the prune. Blocking would stop the task
 *    for good.
 *  - `unreadable`: a transient I/O failure. The harvest stops and retries,
 *    because the next run can succeed.
 */
type ArtifactRead =
  | { readonly kind: 'ok'; readonly content: string }
  | { readonly kind: 'absent' }
  /** Larger than the cap. */
  | { readonly kind: 'oversized' }
  /** A symlink that leaves the task folder. Deliberate. */
  | { readonly kind: 'excluded' }
  /** A permission, loop or path error that no retry can clear. */
  | { readonly kind: 'unreadable-permanent' }
  | { readonly kind: 'unreadable' };

/**
 * Error codes that no retry can clear. Blocking a harvest on one of these would
 * stop the task on every future run, so they are permanent and never block.
 * Everything else, including an unknown code, is treated as transient.
 */
const PERMANENT_READ_CODES: ReadonlySet<string> = new Set([
  'EACCES',
  'EPERM',
  'ELOOP',
  'ENOTDIR',
  'ENAMETOOLONG',
  'EISDIR',
  'EINVAL',
]);

/** Classify a filesystem rejection: absent, permanently unreadable, or transient. */
function readFailure(error: unknown): ArtifactRead {
  const code = errorCode(error);
  if (code === 'ENOENT') return { kind: 'absent' };
  if (code !== undefined && PERMANENT_READ_CODES.has(code)) {
    return { kind: 'unreadable-permanent' };
  }
  return { kind: 'unreadable' };
}

async function readFileSafe(path: string): Promise<ArtifactRead> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(path);
  } catch (error: unknown) {
    return readFailure(error);
  }
  if (!info.isFile()) return { kind: 'absent' };
  if (info.size > MAX_ARTIFACT_BYTES) return { kind: 'oversized' };
  try {
    const handle = await open(path, 'r');
    try {
      const buffer = Buffer.alloc(MAX_ARTIFACT_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return bytesRead > MAX_ARTIFACT_BYTES
        ? { kind: 'oversized' }
        : {
            kind: 'ok',
            content: buffer.subarray(0, bytesRead).toString('utf8'),
          };
    } finally {
      await handle.close();
    }
  } catch (error: unknown) {
    return readFailure(error);
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    // degradation-audit: optional-capability - This is an existence probe for
    // an optional harvest marker; false means it is absent or inaccessible.
    return false;
  }
}

/**
 * Read and classify a single TASK_* spec folder. Returns null when the folder
 * has no valid `task.md` frontmatter carrier (no-legacy: legacy folders without
 * a carrier are skipped, never inferred). `completed` is derived solely from the
 * frontmatter `status` (`done` / `cancelled`).
 */
export async function extractSpec(
  dir: string,
  specsRoot = dirname(dir),
): Promise<HarvestedSpec | null> {
  const taskId = basename(dir);
  if (!/^TASK_[A-Za-z0-9_-]+$/.test(taskId)) return null;
  // degradation-audit: optional-capability - a missing specs root means no spec to harvest.
  const root = await realpath(specsRoot).catch(() => null);
  // degradation-audit: optional-capability - a missing task folder means no spec to harvest.
  const actual = await realpath(dir).catch(() => null);
  if (!root || !actual) return null;
  const inside = relative(root, actual);
  if (
    !inside ||
    inside.startsWith('..') ||
    isAbsolute(inside) ||
    resolve(root, taskId) !== resolve(dir)
  )
    return null;
  const diagnostics: string[] = [];
  const digest = createHash('sha256');
  const safeRead = async (file: string): Promise<ArtifactRead> => {
    const path = join(dir, file);
    // degradation-audit: reported - an absent artifact is normal; any other
    // failure is carried to the caller, as `unreadable-permanent` or as
    // `unreadable`. The `.catch` form keeps this marker attached to a site the
    // ratchet recognizes; a `.then(ok, err)` pair orphans it.
    const target = await realpath(path).catch((error: unknown) =>
      readFailure(error),
    );
    if (typeof target !== 'string') {
      if (target.kind === 'unreadable') diagnostics.push(`${file}: unreadable`);
      return target;
    }
    if (
      relative(actual, target).startsWith('..') ||
      isAbsolute(relative(actual, target))
    ) {
      diagnostics.push(`${file}: path outside task folder`);
      return { kind: 'excluded' };
    }
    const result = await readFileSafe(path);
    if (result.kind === 'ok') {
      digest.update(file);
      digest.update('\0');
      digest.update(result.content);
      digest.update('\0');
    } else if (result.kind !== 'absent') {
      diagnostics.push(`${file}: ${result.kind}`);
    }
    return result;
  };
  /** The text of an artifact, or `null` for every non-`ok` outcome. */
  const readText = async (file: string): Promise<string | null> => {
    const result = await safeRead(file);
    return result.kind === 'ok' ? result.content : null;
  };

  const taskMd = await readText(CARRIER_FILE);
  if (taskMd === null) return null; // no carrier — folder skipped

  const parsed = parseTaskFile(taskId, taskMd);
  if (parsed.kind === 'excluded') return null; // no valid frontmatter — skipped

  const completed =
    parsed.task.status === 'done' || parsed.task.status === 'cancelled';

  const findingsParts: string[] = [];
  const reviews: SpecReviewVerdict[] = [];
  let reviewsWithoutVerdict = 0;
  let reviewsUnparsed = 0;
  let scanFailed = false;
  let reviewsIncomplete = false;
  /** Listed review files whose verdict never arrived, with the reason. */
  const unreadReviews: UnreadReview[] = [];
  /**
   * The error code of a PERMANENT listing failure. The names of the unread
   * files are then unknown, so no chain can be proved complete.
   */
  let reviewListingBlocked: string | null = null;

  // `batches.md` is the second verdict source, so it needs the same care as a
  // review. An absent file is normal and no batch has a verdict. Any other
  // outcome means the file EXISTS and its verdicts are unknown, which is NOT
  // the same: an empty verdict set is itself a prune reason, so the grade of
  // every batch subject would be deleted (TASK_2026_2569 A). The state is
  // carried to the harvester. The legacy name is read only when the current
  // one is absent, because a failure on the current name must never be
  // replaced by the content of another file.
  let batchesRead = await safeRead(BATCHES_FILE);
  if (batchesRead.kind === 'absent') {
    batchesRead = await safeRead(LEGACY_BATCHES_FILE);
  }
  if (batchesRead.kind === 'unreadable') scanFailed = true;
  else if (batchesRead.kind !== 'ok' && batchesRead.kind !== 'absent') {
    reviewsIncomplete = true;
  }
  const harvested = await fileExists(join(dir, HARVEST_MARKER_FILE));
  const batches =
    batchesRead.kind === 'ok' ? parseBatchVerdicts(batchesRead.content) : [];
  const entries = await readdir(dir).catch((error: unknown) => {
    // degradation-audit: reported - the failure is carried to the harvester,
    // which stops before it prunes or marks anything (TASK_2026_2569 A). A
    // PERMANENT listing failure (a folder with no read permission, a path that
    // is no longer a directory) is carried as an incomplete set instead: the
    // harvest proceeds and skips only the prune, because a retry can never
    // clear it and the task would stay unharvested for good.
    const code = errorCode(error);
    if (code === 'ENOENT') return [] as string[];
    if (code !== undefined && PERMANENT_READ_CODES.has(code)) {
      reviewsIncomplete = true;
      reviewListingBlocked = code;
      diagnostics.push(`review scan blocked: ${code}`);
    } else {
      scanFailed = true;
      diagnostics.push(`review scan failed: ${code ?? 'unknown'}`);
    }
    return [] as string[];
  });
  const discovered = entries.filter(
    (name) => REVIEW_FILE_PATTERN.test(name) && !FIX_REPORT_PATTERN.test(name),
  );
  const reviewFiles = discovered
    .sort(
      (a, b) =>
        reviewArtifactPriority(a) - reviewArtifactPriority(b) ||
        (a < b ? -1 : a > b ? 1 : 0),
    )
    .slice(0, MAX_ARTIFACTS);
  if (discovered.length > MAX_ARTIFACTS) {
    reviewsIncomplete = true;
    diagnostics.push('review artifact count exceeds limit');
    // A CUT file is an unread review like any other: its round can be newer
    // than every round that was kept, so its chain stays undecided.
    const kept = new Set(reviewFiles);
    for (const file of discovered) {
      if (!kept.has(file)) unreadReviews.push({ file, kind: 'truncated' });
    }
  }
  for (const file of reviewFiles) {
    const read = await safeRead(file);
    if (read.kind !== 'ok') {
      // A LISTED review whose content never arrived leaves the verdict set
      // incomplete, so its grade would drop out of the keep-list and
      // `removeAbsent` would delete it. A transient failure stops the harvest
      // and retries; a permanent one lets the harvest finish and only blocks
      // the prune, because retrying it forever would never grade the task.
      //
      // `absent` is INCLUDED here, unlike an artifact that was never listed:
      // `readdir` named this file, so a dangling symlink (`realpath` fails with
      // ENOENT) or a file removed between the listing and the read is a
      // MISSING verdict, not an absent one. It set no flag at all, so the
      // prune deleted a valid row (found in the independent review of A).
      if (read.kind === 'unreadable') scanFailed = true;
      else {
        reviewsIncomplete = true;
        unreadReviews.push({ file, kind: read.kind });
      }
      reviewsUnparsed++;
      continue;
    }
    const content = read.content;
    if (!content.trim()) {
      reviewsUnparsed++;
      diagnostics.push(`${file}: empty review`);
      continue;
    }
    const data = file.toLowerCase().endsWith('.json')
      ? reviewJson(content)
      : undefined;
    if (data === null) {
      reviewsUnparsed++;
      continue;
    }
    // degradation-audit: reported - a missing mtime is recorded for diagnostics only.
    const modifiedAt = await lstat(join(dir, file))
      .then((info) => info.mtimeMs)
      .catch(() => {
        diagnostics.push(`${file}: modification time unavailable`);
        return 0;
      });
    const review = reviewRecord(
      file,
      content,
      createHash('sha256').update(content).digest('hex'),
      modifiedAt,
      data,
    );
    const declaredTaskId = review ? review.taskId : reviewTaskId(content, data);
    if (declaredTaskId && declaredTaskId !== taskId) {
      reviewsUnparsed++;
      diagnostics.push(`${file}: task id mismatch`);
      continue;
    }
    findingsParts.push(`### ${file}\n${content.trim()}`);
    if (review) reviews.push(review);
    else reviewsWithoutVerdict++;
  }
  const reviewFindings = findingsParts
    .join('\n\n')
    .slice(0, MAX_FINDINGS_CHARS);

  const { windowStart, windowEnd } = await readWindow(dir);

  // Drop every chain that an unread file could still decide, so no consumer of
  // `reviews` can write a stale verdict (TASK_2026_2569 A).
  const trusted = blockUndecidedChains(
    reviews,
    unreadReviews,
    reviewListingBlocked,
  );
  if (trusted.blocked.length > 0) reviewsIncomplete = true;

  return {
    taskId,
    dir,
    taskStatus: parsed.task.status,
    retired: retiredMark(parsed.task),
    completed,
    harvested,
    batches,
    reviewFindings,
    windowStart,
    windowEnd,
    artifactDigest: digest.digest('hex'),
    reviews: trusted.reviews,
    reviewsWithoutVerdict,
    reviewsUnparsed,
    scanFailed,
    reviewsIncomplete,
    blockedReviewChains: trusted.blocked,
    reviewListingBlocked,
    reviewOutcome: workOutcome(trusted.reviews),
    diagnostics: diagnostics.slice(0, 8),
  };
}

async function readWindow(
  dir: string,
): Promise<{ windowStart: number; windowEnd: number }> {
  let windowStart = Number.POSITIVE_INFINITY;
  let windowEnd = 0;
  try {
    const entries = await readdir(dir);
    for (const entry of entries) {
      try {
        const info = await stat(join(dir, entry));
        if (!info.isFile()) continue;
        windowStart = Math.min(windowStart, info.mtimeMs);
        windowEnd = Math.max(windowEnd, info.mtimeMs);
      } catch {
        // skip unreadable entry
      }
    }
  } catch {
    // unreadable dir — leave defaults
  }
  if (!Number.isFinite(windowStart)) windowStart = 0;
  return { windowStart, windowEnd };
}
