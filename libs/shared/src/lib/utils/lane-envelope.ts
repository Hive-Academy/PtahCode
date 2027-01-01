/**
 * Lane envelopes: the text a lane or a child session sends into its parent
 * session as a peer turn (`<agent-report …>` from `AgentReportRouter`,
 * `<agent-lane-completed …>` from `LaneCompletionNotifier`, an SDK
 * subagent's `<agent-message …>`, or another Claude Code session's
 * `<cross-session-message …>`).
 *
 * The live echo carries no `origin`; live attribution uses the yielded-entry
 * identity. The CLI does not write `origin` to the JSONL transcript, so history
 * recognises a peer turn by this envelope. The webview uses the same parse to
 * render a compact header instead of the raw tags.
 *
 * Every value here is display text or a self-reported label. The attributes are
 * written by the sender and must never authorize anything. The host facts of a
 * completion tag (`cli-session-id`, `completed-at`, `deliverable-checks`) may drive
 * only the "Superseded" label of a card, nothing more.
 */

import {
  LANE_STOP_REASONS,
  type LaneStopReason,
} from '../types/agent-process.types';

export const BUDGET_MONITOR_CLI = 'ptah-budget-monitor';
export const BUDGET_MONITOR_LABEL = 'Ptah budget monitor';

export const JOINED_NOTICE_HEADER_PREFIX = 'Notices while you were busy';

export function joinedNoticeHeader(count: number): string {
  return `${JOINED_NOTICE_HEADER_PREFIX} (${count}):`;
}

export function joinedNoticePartHeader(
  index: number,
  total: number,
  label: string,
): string {
  const safeLabel = label.replace(/[\r\n]+/g, ' ').trim() || 'peer';
  return `--- Notice ${index} of ${total}: ${safeLabel} ---`;
}

export type LaneEnvelopeKind = 'report' | 'completed';

/**
 * What the host's disk check found for one declared deliverable. `outside` is a file found only
 * in the working directory while a task folder was given: nothing ties it to this lane.
 */
export type LaneDeliverableState = 'written' | 'missing' | 'empty' | 'stale' | 'outside';

/** One declared deliverable, as the host wrote it at spawn, and what the check found. */
export interface LaneDeliverableCheckFact {
  readonly declared: string;
  readonly state: LaneDeliverableState;
  /** Every place the host looked for it; two facts name the same file only when these are equal. */
  readonly candidates: readonly string[];
}

const DELIVERABLE_STATES: readonly string[] = ['written', 'missing', 'empty', 'stale', 'outside'];

/** The `deliverable-checks` attribute: a JSON array of `[declared, state, candidates]`; `undefined` when absent or malformed. */
function parseDeliverableChecks(value: string | undefined): readonly LaneDeliverableCheckFact[] | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return undefined;
    const facts: LaneDeliverableCheckFact[] = [];
    for (const item of parsed) {
      if (!Array.isArray(item) || typeof item[0] !== 'string' || typeof item[1] !== 'string') return undefined;
      if (!DELIVERABLE_STATES.includes(item[1])) return undefined;
      const candidates: unknown = item[2];
      if (!Array.isArray(candidates) || candidates.length === 0 || !candidates.every((c) => typeof c === 'string')) {
        return undefined;
      }
      facts.push({ declared: item[0], state: item[1] as LaneDeliverableState, candidates: candidates as string[] });
    }
    return facts;
  } catch {
    // degradation-audit: optional-capability - an attribute that is not JSON is
    // no fact; the card then has no deliverable checks and is never superseded.
    return undefined;
  }
}

export interface LaneEnvelope {
  readonly kind: LaneEnvelopeKind;
  /** `agent-id` attribute, or `from` for an SDK subagent message. */
  readonly agentId: string;
  /** The lane label, or a short sender id for an SDK subagent message. */
  readonly agent: string;
  /** `cli` attribute; `subagent` for an SDK subagent message. */
  readonly cli: string;
  /** `status` attribute of a completion envelope. */
  readonly status?: string;
  /** `verdict` attribute of a completion envelope. */
  readonly verdict?: string;
  readonly stopReason?: LaneStopReason;
  /**
   * `cli-session-id` attribute: the CLI-native session the lane ran in. With `completedAt` and
   * `deliverableChecks` it is a fact the host wrote into the opening tag of a completion envelope.
   * They are the only source for deciding that a later run replaced an earlier one; the body text
   * is for display. Absent in envelopes from older builds, which are then never matched.
   */
  readonly cliSessionId?: string;
  /** `completed-at` attribute: the host's completion time, epoch ms. */
  readonly completedAt?: number;
  /** `deliverable-checks` attribute: the declared deliverables and what the disk check found. */
  readonly deliverableChecks?: readonly LaneDeliverableCheckFact[];
  /** The text between the opening and the closing tag, trimmed. */
  readonly body: string;
  /** Set for a `<cross-session-message>` from another Claude Code session. */
  readonly crossSession?: true;
}

const TAG_KIND: Readonly<Record<string, LaneEnvelopeKind>> = {
  'agent-report': 'report',
  'agent-lane-completed': 'completed',
};

const ENVELOPE_PATTERN =
  /^\s*<(agent-report|agent-lane-completed)((?:\s+[a-zA-Z-]+="[^"]*")*)\s*>\n?([\s\S]*?)\n?<\/\1>\s*$/;

// The SDK safety trailer is one paragraph: a blank line after it starts other
// text, which must stay visible, so the whole message is then not an envelope.
const SDK_ENVELOPE_PATTERN =
  /^\s*(?:Another Claude session sent a message:\s*)?<agent-message\s+from\s*=\s*"([^"]+)"\s*>\n?([\s\S]*?)\n?<\/agent-message>(?:\s*That "other Claude session"[^\n]*(?:\n(?![ \t]*\n)[^\n]*)*)?\s*$/;
// A full opening tag with a `from` attribute; a bare `<agent-message` mention in
// the body is not a second envelope.
const SDK_ENVELOPE_TAG_PATTERN = /<agent-message\s+from\s*=\s*"[^"]*"\s*>/g;

// The CLI wraps a message from another Claude Code session in a preamble, the
// envelope and a one-paragraph safety trailer, like the SDK subagent form.
const CROSS_SESSION_PATTERN =
  /^\s*(?:Another Claude session sent a message:\s*)?<cross-session-message((?:\s+[a-z-]+="[^"]*")*)\s*>\n?([\s\S]*?)\n?<\/cross-session-message>(?:\s*This came from another Claude session[^\n]*(?:\n(?![ \t]*\n)[^\n]*)*)?\s*$/;
const CROSS_SESSION_TAG_PATTERN = /<cross-session-message(?:\s[^>]*)?>/g;

/** The `cli` value of a cross-session message: the sender is a Claude session. */
const CROSS_SESSION_CLI = 'claude';

// Mixed case is accepted: stored transcripts carry a camelCase `reportsFailed`
// attribute, and one unknown attribute must not turn the card into raw tags.
const ATTRIBUTE_PATTERN = /([a-zA-Z-]+)="([^"]*)"/g;

/** The `cli` attribute of an envelope from a child chat session. */
const SESSION_CHILD_CLI = 'ptah-session';

function unescapeAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [, name, value] of source.matchAll(ATTRIBUTE_PATTERN)) {
    attributes.set(name, unescapeAttribute(value));
  }
  return attributes;
}

function parseCrossSessionEnvelope(text: string): LaneEnvelope | null {
  if ([...text.matchAll(CROSS_SESSION_TAG_PATTERN)].length !== 1) return null;
  const match = CROSS_SESSION_PATTERN.exec(text);
  if (!match) return null;
  const attributes = parseAttributes(match[1]);
  const agentId = attributes.get('from')?.trim();
  if (!agentId) return null;
  return {
    kind: 'report',
    agentId,
    agent: attributes.get('from-name')?.trim() || 'Claude session',
    cli: CROSS_SESSION_CLI,
    body: match[2].trim(),
    crossSession: true,
  };
}

function parseSdkEnvelope(text: string): LaneEnvelope | null {
  if ([...text.matchAll(SDK_ENVELOPE_TAG_PATTERN)].length !== 1) return null;
  const match = SDK_ENVELOPE_PATTERN.exec(text);
  if (!match) return null;
  const agentId = unescapeAttribute(match[1]).trim();
  if (!agentId) return null;
  return {
    kind: 'report',
    agentId,
    agent: agentId.slice(0, 8),
    cli: 'subagent',
    body: match[2].trim(),
  };
}

/**
 * Parse one whole-message lane envelope. Returns `null` when the text is not
 * exactly one supported envelope, or when its required attributes are missing.
 */
export function parseLaneEnvelope(text: string): LaneEnvelope | null {
  const match = ENVELOPE_PATTERN.exec(text);
  if (!match) return parseSdkEnvelope(text) ?? parseCrossSessionEnvelope(text);
  const attributes = parseAttributes(match[2]);
  const agentId = attributes.get('agent-id');
  const agent = attributes.get('agent');
  const cli = attributes.get('cli');
  if (!agentId || !agent || !cli) return null;
  const status = attributes.get('status');
  const verdict = attributes.get('verdict');
  const stopReason = LANE_STOP_REASONS.find(
    (reason) => reason === attributes.get('stop-reason'),
  );
  const cliSessionId = attributes.get('cli-session-id')?.trim();
  const completedAt = Date.parse(attributes.get('completed-at') ?? '');
  const deliverableChecks = parseDeliverableChecks(attributes.get('deliverable-checks'));
  return {
    kind: TAG_KIND[match[1]],
    agentId,
    agent,
    cli,
    ...(status ? { status } : {}),
    ...(verdict ? { verdict } : {}),
    ...(stopReason ? { stopReason } : {}),
    ...(cliSessionId ? { cliSessionId } : {}),
    ...(Number.isFinite(completedAt) ? { completedAt } : {}),
    ...(deliverableChecks ? { deliverableChecks } : {}),
    body: match[3].trim(),
  };
}

/**
 * The peer label the live stream shows for this envelope's sender. It is the
 * `origin.name` the senders set: `<cli> · <agent>` for a CLI lane and
 * `session · <agent>` for a child chat session. SDK subagents have no CLI
 * origin name in history, so their short sender id is the fallback. Another
 * Claude Code session's origin name is its self-reported session name.
 */
export function laneEnvelopePeerLabel(envelope: LaneEnvelope): string {
  if (envelope.cli === 'subagent' || envelope.crossSession)
    return envelope.agent;
  if (envelope.cli === BUDGET_MONITOR_CLI) return BUDGET_MONITOR_LABEL;
  const sender = envelope.cli === SESSION_CHILD_CLI ? 'session' : envelope.cli;
  return `${sender} · ${envelope.agent}`;
}

export const JOINED_CARRIED_SECTION_HEADER =
  '--- Not new, written after the report ---';

const JOINED_NOTICE_HEADER_PATTERN =
  /^\s*Notices while you were busy \((\d+)\):[ \t]*(?:\r?\n|$)/;
const JOINED_FIRST_PART_PATTERN =
  /^\s*--- Notice 1 of (\d+): ([^\r\n]+?) ---[ \t]*\r?\n/;
// A report body is verbatim, so a delimiter line alone proves nothing. It
// frames the batch only between two complete envelopes: directly after a
// closing tag and directly before the next opening tag.
const JOINED_PART_BOUNDARY_PATTERN =
  /<\/(?:agent-report|agent-lane-completed)>[ \t]*\r?\n[ \t]*\r?\n(--- Notice (\d+) of (\d+): ([^\r\n]+?) ---[ \t]*\r?\n)(?=<(?:agent-report|agent-lane-completed)\s)/g;
const JOINED_CARRIED_BOUNDARY_PATTERN =
  /<\/(?:agent-report|agent-lane-completed)>[ \t]*\r?\n[ \t]*\r?\n(?=--- Not new, written after the report ---[ \t]*(?:\r?\n|$))/g;
const JOINED_PART_HEADER_LINE_PATTERN = /^--- Notice \d+ of \d+: /m;
const JOINED_CARRIED_HEADER_LINE_PATTERN =
  /^--- Not new, written after the report ---[ \t]*$/m;

export interface JoinedLaneNoticeBatch {
  readonly envelopes: readonly LaneEnvelope[];
  /** The sender label of each part's header, in the order of `envelopes`. */
  readonly labels: readonly string[];
  /** The text below the carried-note header, verbatim and trimmed. */
  readonly carried?: string;
}

/**
 * Parse a joined peer-notice batch produced by `ParentNoticeGate`. Returns
 * `null` unless the text starts with `Notices while you were busy (N):`,
 * contains exactly `N` ordered `--- Notice i of N: <label> ---` parts with
 * no preamble text before part 1, and every part parses via `parseLaneEnvelope`.
 * A delimiter-like line inside a report body is body text. An optional trailing
 * `--- Not new, written after the report ---` section is no envelope part; its
 * text is returned as `carried`. Ambiguous text (a wrong part count, order or
 * total, two carried sections, or a part header in the carried text) is `null`.
 */
export function parseJoinedLaneBatch(
  text: string,
): JoinedLaneNoticeBatch | null {
  const headerMatch = JOINED_NOTICE_HEADER_PATTERN.exec(text);
  if (!headerMatch) return null;
  const count = Number(headerMatch[1]);
  if (!Number.isInteger(count) || count < 1) return null;

  const rest = text.slice(headerMatch[0].length);
  const first = JOINED_FIRST_PART_PATTERN.exec(rest);
  if (!first || Number(first[1]) !== count) return null;

  // Count over the whole text: a body can forge a part or a carried section,
  // and text cut off before the count would hide the real parts behind it.
  const boundaries = [...rest.matchAll(JOINED_PART_BOUNDARY_PATTERN)];
  if (boundaries.length !== count - 1) return null;
  const carriedSections = [...rest.matchAll(JOINED_CARRIED_BOUNDARY_PATTERN)];

  // Before the last part, a carried header is quoted body text.
  const lastPartStart = boundaries.at(-1)?.index ?? 0;
  const trailingCarried = carriedSections.filter(
    ({ index }) => index > lastPartStart,
  );
  if (trailingCarried.length > 1) return null;
  const carried = trailingCarried[0];
  const partsEnd = carried ? carried.index + carried[0].length : rest.length;
  const carriedText = rest
    .slice(partsEnd)
    .replace(JOINED_CARRIED_SECTION_HEADER, '')
    .trim();
  if (
    JOINED_PART_HEADER_LINE_PATTERN.test(carriedText) ||
    JOINED_CARRIED_HEADER_LINE_PATTERN.test(carriedText)
  )
    return null;

  const envelopes: LaneEnvelope[] = [];
  const labels: string[] = [];
  let start = first[0].length;
  for (let i = 0; i < count; i++) {
    const next = boundaries[i];
    if (next && (Number(next[2]) !== i + 2 || Number(next[3]) !== count)) {
      return null;
    }
    const nextStart = next ? next.index + next[0].length : partsEnd;
    const end = next ? nextStart - next[1].length : partsEnd;
    const envelope = parseLaneEnvelope(rest.slice(start, end));
    if (!envelope) return null;
    envelopes.push(envelope);
    labels.push(i === 0 ? first[2] : boundaries[i - 1][4]);
    start = nextStart;
  }
  return { envelopes, labels, ...(carriedText ? { carried: carriedText } : {}) };
}

/** The envelopes of a joined batch, without its carried-note text. */
export function parseJoinedLaneNotices(
  text: string,
): readonly LaneEnvelope[] | null {
  return parseJoinedLaneBatch(text)?.envelopes ?? null;
}
