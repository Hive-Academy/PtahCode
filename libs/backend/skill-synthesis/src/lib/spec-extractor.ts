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
   * The review listing failed, so `reviews` is INCOMPLETE and must not be read
   * as "this task has no reviews". The harvester prunes grades against that
   * list, so an incomplete listing would delete recorded grades
   * (TASK_2026_2569 A). A truly absent folder is not a failure: the carrier was
   * already read from this directory, so an absent directory means it was
   * removed between the two reads and has no reviews to lose.
   */
  readonly scanFailed: boolean;
  /**
   * More review files exist than the artifact cap, so `reviews` holds only the
   * highest-priority ones. The set is INCOMPLETE but every entry in it is
   * valid, so the harvest still grades what it read and still writes its
   * marker; only the prune is skipped, because a truncated list is not
   * evidence that the missing grades are stale (TASK_2026_2569 A).
   */
  readonly reviewsTruncated: boolean;
  readonly reviewOutcome: WorkOutcome;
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
 * Why one artifact produced no text. An absent or oversized artifact is a
 * PERMANENT, normal outcome, while `unreadable` is a transient I/O failure that
 * leaves the review set incomplete. The harvester prunes grades against that
 * set, so the two must never collapse into one "no artifact" answer
 * (TASK_2026_2569 A).
 */
type ArtifactRead =
  | { readonly kind: 'ok'; readonly content: string }
  | { readonly kind: 'absent' }
  /** Larger than the cap. Permanent, so it must never block a harvest. */
  | { readonly kind: 'oversized' }
  /** A symlink that leaves the task folder. Permanent and deliberate. */
  | { readonly kind: 'excluded' }
  | { readonly kind: 'unreadable' };

/** Classify a filesystem rejection: an absent path is normal, anything else is not. */
function readFailure(error: unknown): ArtifactRead {
  return errorCode(error) === 'ENOENT'
    ? { kind: 'absent' }
    : { kind: 'unreadable' };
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
    // failure is carried to the caller as `unreadable`.
    const target = await realpath(path).then(
      (value) => value,
      (error: unknown) => readFailure(error),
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

  // `batches.md` first, then its legacy name. PERMANENT fallback — never warn.
  const batchesMd =
    (await readText(BATCHES_FILE)) ?? (await readText(LEGACY_BATCHES_FILE));
  const harvested = await fileExists(join(dir, HARVEST_MARKER_FILE));
  const batches = batchesMd ? parseBatchVerdicts(batchesMd) : [];

  const findingsParts: string[] = [];
  const reviews: SpecReviewVerdict[] = [];
  let reviewsWithoutVerdict = 0;
  let reviewsUnparsed = 0;
  let scanFailed = false;
  const entries = await readdir(dir).catch((error: unknown) => {
    // degradation-audit: reported - the failure is carried to the harvester,
    // which stops before it prunes or marks anything (TASK_2026_2569 A).
    const code = errorCode(error);
    if (code !== 'ENOENT') {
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
  const reviewsTruncated = discovered.length > MAX_ARTIFACTS;
  if (reviewsTruncated) diagnostics.push('review artifact count exceeds limit');
  for (const file of reviewFiles) {
    const read = await safeRead(file);
    if (read.kind !== 'ok') {
      // A LISTED review that cannot be read leaves the set incomplete, exactly
      // like a failed listing: its grade would drop out of the keep-list and
      // `removeAbsent` would delete it. `oversized` and `excluded` are
      // permanent, so they must never block the harvest for good.
      if (read.kind === 'unreadable') scanFailed = true;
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
    reviews,
    reviewsWithoutVerdict,
    reviewsUnparsed,
    scanFailed,
    reviewsTruncated,
    reviewOutcome: workOutcome(reviews),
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
