import { createHash } from 'node:crypto';
import {
  TASK_END_CURATOR_REASONS,
  type TaskEndCurationResult,
} from '@ptah-extension/shared';

/**
 * Per-session outcomes of the close-out `memory` step.
 *
 * The step used to fold the `failed`, `threw` and `stalled` results of every
 * linked session into one boolean, so the session and the reason were lost
 * and one failed session marked the whole step failed with no detail. This
 * module keeps one small record per session, builds the step `detail` from
 * them and reads the sessions that already succeeded back from the stored
 * detail, so a retry curates only the sessions that still need it.
 *
 * Nothing here carries transcript text or free text. Result codes come from
 * the curation port's closed vocabulary. For an exception that the port
 * itself throws, {@link describeCloseOutError} gives the class name and the
 * error code only, never the message.
 */

export type MemoryResultKind = TaskEndCurationResult['kind'];

export interface SessionCurationOutcome {
  /** The full session ID. Written to the log line only, never to the detail. */
  readonly sessionId: string;
  /** Stable short reference, derived by {@link sessionRef}. */
  readonly ref: string;
  readonly kind: MemoryResultKind;
  /** Short code: gate, curator reason or stage. `null` for `ran`. */
  readonly code: string | null;
  /** Class name and error code of an exception from the port, else `null`. */
  readonly error: string | null;
  /** `true` when an earlier attempt already curated this session. */
  readonly carried: boolean;
}

const KINDS: readonly MemoryResultKind[] = [
  'ran',
  'gated',
  'stalled',
  'failed',
  'threw',
];

/** Issues listed in the detail. The counts still cover every session. */
const MAX_LISTED_ISSUES = 6;

/**
 * A short, stable, non-reversible reference for a session. The detail and the
 * log line carry the same value, so one can be matched to the other. The full
 * ID stays in the log line next to it.
 */
export function sessionRef(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 10);
}

const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,39}$/;

/** The class name and the error code of one value. Never its message. */
function describeOne(value: unknown): string {
  try {
    if (!(value instanceof Error)) return 'NonError';
    const name = NAME_PATTERN.test(value.name) ? value.name : 'Error';
    const code = (value as { code?: unknown }).code;
    return typeof code === 'string' && CODE_PATTERN.test(code)
      ? `${name}/${code}`
      : name;
  } catch {
    // degradation-audit: reported - a getter that throws on an odd error
    // object gives the generic class name; the outcome is still recorded.
    return 'Error';
  }
}

/**
 * A short, fixed-shape description of an exception that is safe to store and
 * to log: the class name, the error code when it has the strict form
 * (`EACCES`, `SQLITE_BUSY`) and the same two facts for `error.cause`, one
 * level only. Example: `TypeError/ERR_INVALID_ARG_TYPE<-SyntaxError`.
 *
 * The message is never read. A filter that searches free text for secrets
 * cannot be complete, so no free text reaches the stored detail or the log
 * line. The curator logs the full message of an exception in its own code
 * (`task-end curate failed unexpectedly`), and an engine that is not
 * registered throws a class with a fixed name.
 */
export function describeCloseOutError(error: unknown): string {
  const head = describeOne(error);
  let cause: unknown;
  try {
    cause = (error as { cause?: unknown } | null | undefined)?.cause;
  } catch {
    // degradation-audit: optional-capability - the cause is extra detail.
    cause = undefined;
  }
  return cause === undefined || cause === null
    ? head
    : `${head}<-${describeOne(cause)}`;
}

function isKnownKind(value: unknown): value is MemoryResultKind {
  return KINDS.includes(value as MemoryResultKind);
}

/**
 * Reduces one port result to a kind and a short code. A malformed result
 * (not an object, or an unknown kind) is a `threw` with the code
 * `invalid-result`, never a success.
 */
export function classifyCurationResult(
  result: unknown,
): Pick<SessionCurationOutcome, 'kind' | 'code' | 'error'> {
  const value = (
    typeof result === 'object' && result !== null ? result : {}
  ) as Partial<Record<string, unknown>>;
  const kind = value['kind'];
  if (!isKnownKind(kind))
    return { kind: 'threw', code: 'invalid-result', error: null };
  switch (kind) {
    case 'ran':
      return { kind, code: null, error: null };
    case 'gated':
      return {
        kind,
        code: codeOf(value['gate'], GATES) ?? 'no-gate',
        error: null,
      };
    case 'stalled':
      return {
        kind,
        code: codeOf(value['reason'], TASK_END_CURATOR_REASONS) ?? 'no-reason',
        error: null,
      };
    case 'failed': {
      const parts = [
        codeOf(value['reason'], TASK_END_CURATOR_REASONS) ?? 'no-reason',
        codeOf(value['observations'], OBSERVATIONS),
        value['transcript'] === 'read-failed' ? 'transcript-read-failed' : null,
      ].filter((part): part is string => part !== null);
      return { kind, code: parts.join('+'), error: null };
    }
    case 'threw':
      return {
        kind,
        code: codeOf(value['stage'], STAGES) ?? 'no-stage',
        error: null,
      };
  }
}

/** A code is kept only when it is one of the known words of its field. */
function codeOf(value: unknown, known: readonly string[]): string | null {
  return typeof value === 'string' && known.includes(value) ? value : null;
}

const GATES: readonly string[] = [
  'memory-disabled',
  'session-end-disabled',
  'in-flight',
  'hourly-limit',
];
const STAGES: readonly string[] = ['pass', 'unexpected'];
const OBSERVATIONS: readonly string[] = ['kept', 'marked-uncurated'];

export function isSuccess(outcome: SessionCurationOutcome): boolean {
  return outcome.kind === 'ran';
}

export function isIssue(outcome: SessionCurationOutcome): boolean {
  return (
    outcome.kind === 'stalled' ||
    outcome.kind === 'failed' ||
    outcome.kind === 'threw'
  );
}

/**
 * The step `detail`: counts by result kind, the sessions that succeeded
 * (`done=`, which a retry reads back) and one entry per session that did not.
 * `keptDone` holds references that an earlier attempt curated for a session
 * that is not in the current list; they stay in `done=` so a later attempt
 * that lists the session again does not curate it a second time. `todo=` lists
 * every session that still needs a pass, with `keptTodo` for the sessions that
 * failed earlier and are not in the current list. The step stays failed while
 * `todo=` is not empty, so a failed session is never dropped because its link
 * is gone for one attempt.
 *
 * `total=3 ran=1 gated=0 stalled=1 failed=0 threw=1 carried=0 done=ab12cd34ef
 *  | stalled:0f9e8d7c6b:curator-queue-wait-timeout | threw:1a2b3c4d5e:pass`
 */
export function formatMemoryDetail(
  outcomes: readonly SessionCurationOutcome[],
  keptDone: readonly string[] = [],
  keptTodo: readonly string[] = [],
): string {
  const count = (kind: MemoryResultKind): number =>
    outcomes.filter((outcome) => outcome.kind === kind).length;
  const done = [
    ...outcomes.filter(isSuccess).map((outcome) => outcome.ref),
    ...keptDone,
  ];
  const issues = outcomes.filter(isIssue);
  const todo = [...issues.map((outcome) => outcome.ref), ...keptTodo];
  const head = [
    `total=${outcomes.length}`,
    ...KINDS.map((kind) => `${kind}=${count(kind)}`),
    `carried=${outcomes.filter((outcome) => outcome.carried).length}`,
    `done=${done.join(',')}`,
    ...(todo.length > 0 ? [`todo=${todo.join(',')}`] : []),
  ].join(' ');
  const listed = issues.slice(0, MAX_LISTED_ISSUES).map((outcome) => {
    const parts = [outcome.kind, outcome.ref, outcome.code ?? 'no-code'];
    if (outcome.error) parts.push(outcome.error);
    return parts.join(':');
  });
  if (issues.length > listed.length)
    listed.push(`+${issues.length - listed.length} more`);
  return [head, ...listed].join(' | ');
}

/** The session references that an earlier attempt already curated. */
export function parseDoneRefs(detail: string | null): ReadonlySet<string> {
  const match = detail ? /(?:^|\s)done=([0-9a-f,]*)/.exec(detail) : null;
  return new Set(match?.[1]?.split(',').filter(Boolean) ?? []);
}

/** The session references that still need a pass, from an earlier attempt. */
export function parseTodoRefs(detail: string | null): ReadonlySet<string> {
  const match = detail ? /(?:^|\s)todo=([0-9a-f,]*)/.exec(detail) : null;
  return new Set(match?.[1]?.split(',').filter(Boolean) ?? []);
}

/**
 * The session references that an interrupted attempt had not started yet.
 * They are saved apart from `todo=`, so `todo=` keeps its meaning: sessions
 * that failed or were interrupted.
 */
export function parseQueuedRefs(detail: string | null): ReadonlySet<string> {
  const match = detail ? /(?:^|\s)queued=([0-9a-f,]*)/.exec(detail) : null;
  return new Set(match?.[1]?.split(',').filter(Boolean) ?? []);
}
