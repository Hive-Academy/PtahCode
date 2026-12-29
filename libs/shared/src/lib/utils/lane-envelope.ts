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
 * Every value here is display text. The attributes are self-reported by the
 * sender and must never be used as an identity or to authorize anything.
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
  return {
    kind: TAG_KIND[match[1]],
    agentId,
    agent,
    cli,
    ...(status ? { status } : {}),
    ...(verdict ? { verdict } : {}),
    ...(stopReason ? { stopReason } : {}),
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
const JOINED_NOTICE_PART_PATTERN =
  /^--- Notice (\d+) of (\d+): [^\r\n]+ ---$/gm;
const JOINED_CARRIED_SECTION_PATTERN =
  /^--- Not new, written after the report ---[ \t]*(?:\r?\n|$)/m;

/**
 * Parse a joined peer-notice batch produced by `ParentNoticeGate`. Returns
 * `null` unless the text starts with `Notices while you were busy (N):`,
 * contains exactly `N` ordered `--- Notice i of N: <label> ---` parts with
 * no preamble text before part 1, and every part parses via `parseLaneEnvelope`.
 * An optional trailing `--- Not new, written after the report ---` section is
 * stripped before parsing the envelope parts.
 */
export function parseJoinedLaneNotices(
  text: string,
): readonly LaneEnvelope[] | null {
  const headerMatch = JOINED_NOTICE_HEADER_PATTERN.exec(text);
  if (!headerMatch) return null;
  const count = Number(headerMatch[1]);
  if (!Number.isInteger(count) || count < 1) return null;

  const rawRest = text.slice(headerMatch[0].length);
  const carriedMatch = JOINED_CARRIED_SECTION_PATTERN.exec(rawRest);
  const rest = carriedMatch ? rawRest.slice(0, carriedMatch.index) : rawRest;
  const partMatches = [...rest.matchAll(JOINED_NOTICE_PART_PATTERN)];
  if (partMatches.length !== count) return null;

  const firstStart = partMatches[0]?.index ?? 0;
  if (rest.slice(0, firstStart).trim().length > 0) return null;

  const envelopes: LaneEnvelope[] = [];
  for (let i = 0; i < count; i++) {
    const match = partMatches[i];
    if (Number(match[1]) !== i + 1 || Number(match[2]) !== count) {
      return null;
    }
    const bodyStart = (match.index ?? 0) + match[0].length;
    const bodyEnd =
      i + 1 < count ? (partMatches[i + 1].index ?? rest.length) : rest.length;
    const envelope = parseLaneEnvelope(rest.slice(bodyStart, bodyEnd));
    if (!envelope) return null;
    envelopes.push(envelope);
  }
  return envelopes;
}
