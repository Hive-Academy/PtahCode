/**
 * Pure parse and classification of default-branch history into per-task
 * merged evidence (TASK_2026_2412 Comp 4, acceptance 0b.1, 0b.2).
 *
 * No I/O. `GitMergedEvidenceService` runs git and hands the raw log text here.
 */

export type GitEvidenceVerdict = 'merged' | 'indeterminate' | 'no-evidence';
export type GitEvidenceStrength = 'strong' | 'weak';

export interface GitEvidenceCommit {
  readonly shortSha: string;
  readonly date: string;
  readonly subject: string;
  readonly prNumber: number | null;
  readonly kind: 'implementation' | 'status-sync';
}

export interface GitTaskEvidence {
  /** The ID token as matched in the commit text (case as written). */
  readonly taskId: string;
  readonly verdict: GitEvidenceVerdict;
  readonly strength: GitEvidenceStrength | null;
  /** Newest first, at most {@link MAX_COMMITS_PER_TASK}. */
  readonly commits: readonly GitEvidenceCommit[];
  /**
   * The newest commit that carries the verdict's strength: the newest strong
   * implementation commit for a strong verdict, the newest implementation
   * commit for a weak one, `null` otherwise. Kept separately from `commits`
   * because that list is capped and the deciding commit may fall outside it.
   */
  readonly mergedBy: GitEvidenceCommit | null;
}

export interface GitEvidenceSnapshot {
  readonly base: string;
  readonly baseSha: string;
  readonly commitsRead: number;
  /** Keyed by UPPER-CASE task ID. Read only through {@link evidenceForTask}. */
  readonly byTask: ReadonlyMap<string, GitTaskEvidence>;
}

export type GitEvidenceErrorCode =
  | 'NOT_A_REPOSITORY'
  | 'GIT_UNAVAILABLE'
  | 'NO_BASE_BRANCH'
  | 'GIT_FAILED';

export interface GitEvidenceError {
  readonly code: GitEvidenceErrorCode;
  readonly message: string;
}

/** One commit record from `git log --format=%x1e%h%x1f%ad%x1f%P%x1f%s%x1f%b`. */
export interface RawEvidenceCommit {
  readonly shortSha: string;
  readonly date: string;
  readonly parents: readonly string[];
  readonly subject: string;
  readonly body: string;
}

export const MAX_COMMITS_PER_TASK = 5;

/** The `git log` format the parser below expects. */
export const EVIDENCE_LOG_FORMAT = '--format=%x1e%h%x1f%ad%x1f%P%x1f%s%x1f%b';

const RECORD_SEP = '\x1e';
const FIELD_SEP = '\x1f';
/** The closing `\b` stops `TASK_1__draft` from matching as `TASK_1`. */
const TASK_TOKEN_RE = /\bTASK_[A-Z0-9]+(?:_[A-Z0-9]+)*\b/gi;
const MERGE_PR_RE = /^Merge pull request #(\d+)/;

/** research-stale-audit.md §2.1, copied into implementation-plan.md Comp 4. */
const STATUS_SYNC_SUBJECT_RES: readonly RegExp[] = [
  /^(docs|chore)\(task-specs\)/i,
  /^docs: (add|record|set)/i,
  /^.*\b(set|mark)(s|ed)?\b.*\bin[ _-]?review\b/i,
];

/** Parse raw `git log` output in {@link EVIDENCE_LOG_FORMAT}, newest first. */
export function parseEvidenceLog(stdout: string): RawEvidenceCommit[] {
  const commits: RawEvidenceCommit[] = [];
  for (const record of stdout.split(RECORD_SEP)) {
    if (record.trim() === '') continue;
    const [shortSha = '', date = '', parents = '', subject = '', ...rest] = record.split(FIELD_SEP);
    const sha = shortSha.trim();
    if (sha === '') continue;
    commits.push({
      shortSha: sha,
      date: date.trim(),
      parents: parents.trim() === '' ? [] : parents.trim().split(/\s+/),
      subject: subject.trim(),
      body: rest.join(FIELD_SEP).trim(),
    });
  }
  return commits;
}

/** Every distinct upper-cased `TASK_*` token in `text`. Whole tokens only (0b.2). */
export function taskTokens(text: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const match of text.matchAll(TASK_TOKEN_RE)) {
    const upper = match[0].toUpperCase();
    if (!tokens.has(upper)) tokens.set(upper, match[0]);
  }
  return tokens;
}

export function isStatusSyncSubject(subject: string): boolean {
  return STATUS_SYNC_SUBJECT_RES.some((re) => re.test(subject));
}

interface MergeInfo {
  readonly prNumber: number;
  readonly title: string;
}

function mergeInfo(commit: RawEvidenceCommit): MergeInfo | null {
  if (commit.parents.length < 2) return null;
  const match = MERGE_PR_RE.exec(commit.subject);
  if (!match) return null;
  return { prNumber: Number(match[1]), title: commit.body.split(/\r?\n/, 1)[0]?.trim() ?? '' };
}

interface Accumulator {
  taskId: string;
  commits: GitEvidenceCommit[];
  hasImplementation: boolean;
  strongBy: GitEvidenceCommit | null;
  implementationBy: GitEvidenceCommit | null;
}

/**
 * Classify commits (newest first) into per-task evidence keyed by upper-case ID.
 *
 * A merge-PR commit is classified by its PR title (the first body line) with
 * the same status-sync rules, so a merged "docs(task-specs): mark … in review"
 * PR stays status-sync. Its title citing an ID is strong evidence.
 */
export function classifyEvidence(
  commits: readonly RawEvidenceCommit[],
): Map<string, GitTaskEvidence> {
  const acc = new Map<string, Accumulator>();
  for (const commit of commits) {
    const merge = mergeInfo(commit);
    const headline = merge ? merge.title : commit.subject;
    const kind = isStatusSyncSubject(headline) ? 'status-sync' : 'implementation';
    const strongTokens = taskTokens(headline);
    const allTokens = taskTokens(`${commit.subject}\n${commit.body}`);
    if (allTokens.size === 0) continue;
    const evidence: GitEvidenceCommit = {
      shortSha: commit.shortSha,
      date: commit.date,
      subject: merge && merge.title !== '' ? merge.title : commit.subject,
      prNumber: merge?.prNumber ?? null,
      kind,
    };
    for (const [upper, written] of allTokens) {
      let entry = acc.get(upper);
      if (!entry) {
        entry = { taskId: written, commits: [], hasImplementation: false, strongBy: null, implementationBy: null };
        acc.set(upper, entry);
      }
      if (entry.commits.length < MAX_COMMITS_PER_TASK) entry.commits.push(evidence);
      if (kind !== 'implementation') continue;
      entry.hasImplementation = true;
      entry.implementationBy ??= evidence;
      if (strongTokens.has(upper)) entry.strongBy ??= evidence;
    }
  }

  const byTask = new Map<string, GitTaskEvidence>();
  for (const [upper, entry] of acc) {
    const strength: GitEvidenceStrength | null = !entry.hasImplementation
      ? null
      : entry.strongBy ? 'strong' : 'weak';
    byTask.set(upper, {
      taskId: entry.taskId,
      verdict: entry.hasImplementation ? 'merged' : 'indeterminate',
      strength,
      commits: entry.commits,
      mergedBy: entry.strongBy ?? entry.implementationBy,
    });
  }
  return byTask;
}

/**
 * The one read path into `byTask` (F7): folder IDs carry lower-case hex
 * suffixes while commit text may not, so the lookup upper-cases its argument.
 */
export function evidenceForTask(
  source: GitEvidenceSnapshot | ReadonlyMap<string, GitTaskEvidence>,
  taskId: string,
): GitTaskEvidence | undefined {
  const map = 'byTask' in source ? (source as GitEvidenceSnapshot).byTask : source;
  return (map as ReadonlyMap<string, GitTaskEvidence>).get(taskId.toUpperCase());
}

/** The strong subset of a snapshot, same upper-case keys. */
export function strongEvidence(
  byTask: ReadonlyMap<string, GitTaskEvidence>,
): Map<string, GitTaskEvidence> {
  const strong = new Map<string, GitTaskEvidence>();
  for (const [key, evidence] of byTask) {
    if (evidence.verdict === 'merged' && evidence.strength === 'strong') strong.set(key, evidence);
  }
  return strong;
}
