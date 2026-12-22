import { createHash } from 'node:crypto';
import type { TaskEndCurationResult } from '@ptah-extension/shared';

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
 * Nothing here carries transcript text. Result codes come from the curation
 * port's closed vocabulary. The only free text is the message of an exception
 * that the port itself throws, and that goes through
 * {@link sanitizeCloseOutError} first.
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
  /** Sanitized exception text. Set only for an exception from the port. */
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
const MAX_ERROR_CHARS = 120;
const MAX_SCAN_CHARS = 2_000;

/**
 * A short, stable, non-reversible reference for a session. The detail and the
 * log line carry the same value, so one can be matched to the other. The full
 * ID stays in the log line next to it.
 */
export function sessionRef(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 10);
}

const SECRET_RULES: readonly RegExp[] = [
  // `token=abc`, `client_secret=abc`, `"api_key": "abc"`, `Authorization: Basic abc`.
  /[\w-]*(?:authorization|token|secret|password|passwd|api[_-]?key|access[_-]?key)(?:\\?["'])?\s*[:=]\s*(?:(?:bearer|basic)\s+)?(?:\\?"(?:[^"\\\r\n]|\\.)*"?|'(?:[^'\\\r\n]|\\.)*'?|[^\s"',;&]+)/gi,
  /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  // Provider token prefixes and JSON web tokens.
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,})/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  // Long hex runs and long mixed-case base64 runs.
  /\b[0-9a-f]{32,}\b/gi,
  /(?<![A-Za-z0-9+/_-])(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*[A-Z])[A-Za-z0-9+/_-]{32,}={0,2}/g,
];

/**
 * Paths can hold spaces (`C:\Users\Jane Doe\x`). Node quotes such a path in
 * its error text, so a quoted span with a separator is replaced whole. A path
 * that starts at a drive letter or a home folder and is not quoted is read
 * segment by segment, so a space inside a folder name does not end it. The
 * last rule catches any other token with a separator and a second segment.
 */
const PATH_RULES: readonly RegExp[] = [
  /(["'`])[^"'`\r\n]*[\\/][^"'`\r\n]*\1/g,
  /(?:[A-Za-z]:[\\/]|~[\\/]|\/(?:home|Users|root)\/)(?:[^"'`<>|\r\n\\/]+[\\/])*[^\s"'`<>|,;()\\/]*/g,
  /(?:[A-Za-z]:)?[\\/][^\s"'`<>|,;()]+[\\/][^\s"'`<>|,;()]*/g,
];

const EMAIL_RULE = /[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+/g;

/**
 * A short, single-line description of an exception that is safe to store and
 * to log: the error class name plus a bounded message with paths, e-mail
 * addresses and credential-shaped values replaced.
 *
 * The task-end hook cannot import the memory curator's own redaction helper
 * (the curation port is the only link between the two), so this repeats the
 * same credential shapes on purpose.
 */
export function sanitizeCloseOutError(error: unknown): string {
  const name =
    error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name)
      ? error.name
      : 'Error';
  let text =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  // Bound the input first: some rules scan a long word more than once.
  text = text.slice(0, MAX_SCAN_CHARS);
  for (const rule of SECRET_RULES) text = text.replace(rule, '[redacted]');
  for (const rule of PATH_RULES) text = text.replace(rule, '<path>');
  text = text
    .replace(EMAIL_RULE, '<email>')
    .replace(/\s+/g, ' ')
    .replace(/\|/g, '/')
    .trim();
  if (text.length > MAX_ERROR_CHARS)
    text = `${text.slice(0, MAX_ERROR_CHARS)}...`;
  return text ? `${name}: ${text}` : name;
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
      return { kind, code: codeOf(value['gate']) ?? 'no-gate', error: null };
    case 'stalled':
      return { kind, code: codeOf(value['reason']) ?? 'no-reason', error: null };
    case 'failed': {
      const parts = [
        codeOf(value['reason']) ?? 'no-reason',
        codeOf(value['observations']),
        value['transcript'] === 'read-failed' ? 'transcript-read-failed' : null,
      ].filter((part): part is string => part !== null);
      return { kind, code: parts.join('+'), error: null };
    }
    case 'threw':
      return { kind, code: codeOf(value['stage']) ?? 'no-stage', error: null };
  }
}

function codeOf(value: unknown): string | null {
  return typeof value === 'string' && /^[a-z0-9-]{1,48}$/.test(value)
    ? value
    : null;
}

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
 * that lists the session again does not curate it a second time.
 *
 * `total=3 ran=1 gated=0 stalled=1 failed=0 threw=1 carried=0 done=ab12cd34ef
 *  | stalled:0f9e8d7c6b:curator-queue-wait-timeout | threw:1a2b3c4d5e:pass`
 */
export function formatMemoryDetail(
  outcomes: readonly SessionCurationOutcome[],
  keptDone: readonly string[] = [],
): string {
  const count = (kind: MemoryResultKind): number =>
    outcomes.filter((outcome) => outcome.kind === kind).length;
  const done = [
    ...outcomes.filter(isSuccess).map((outcome) => outcome.ref),
    ...keptDone,
  ];
  const head = [
    `total=${outcomes.length}`,
    ...KINDS.map((kind) => `${kind}=${count(kind)}`),
    `carried=${outcomes.filter((outcome) => outcome.carried).length}`,
    `done=${done.join(',')}`,
  ].join(' ');
  const issues = outcomes.filter(isIssue);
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
