/**
 * Tool trace of one scheduled run (issue #1687).
 *
 * A scheduled prompt run used to leave nothing behind but a 500-character
 * summary and an SDK session id whose transcript is not persisted (one-shot
 * internal queries run with `persistSession: false`). When a run stopped early
 * after a refused tool call, the refusal was the only clue and it was gone.
 *
 * This keeps the LAST {@link TOOL_TRACE_MAX_ENTRIES} tool calls of the run,
 * each with its redacted and capped input and result, and the runner persists
 * the serialized list on `job_runs.tool_trace` so `ptah_cron_runs` can show it
 * afterwards. It is deliberately not the full transcript: the SDK messages are
 * not retained (a retention/format product decision), and the trace is the
 * smallest record that answers "what did the run do, and what refused it".
 *
 * Entries are paired by tool-use id. A result whose call already left the
 * bounded window is dropped: the window is the contract, not a best effort.
 */
import type { CronToolTraceEntry } from '@ptah-extension/shared';

/** Tool calls kept per run. Oldest entries leave first. */
export const TOOL_TRACE_MAX_ENTRIES = 50;
/** Characters kept from one input or result. */
export const TOOL_TRACE_TEXT_CAP = 500;

/** Redacts provider tokens and MCP headers; supplied by the caller. */
export type ToolTraceRedactor = (text: string) => string;

function capped(text: string): string {
  return text.length > TOOL_TRACE_TEXT_CAP
    ? text.slice(0, TOOL_TRACE_TEXT_CAP)
    : text;
}

/**
 * The text of a tool_result `content` field: a plain string, or the text
 * blocks of an array (images carry no text to keep).
 */
export function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as { type?: unknown; text?: unknown };
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
  }
  return parts.join('\n');
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    // degradation-audit: reported - a cyclic input keeps its type name in the
    // trace instead of dropping the whole entry.
    return String(value);
  }
}

/** Bounded, ordered tool-call record of one run. */
export class ToolTrace {
  private readonly entries: CronToolTraceEntry[] = [];

  constructor(private readonly redact: ToolTraceRedactor) {}

  /** Calls recorded so far (the window, not the total). */
  get size(): number {
    return this.entries.length;
  }

  /** The kept entries, oldest first, as a copy. */
  snapshot(): CronToolTraceEntry[] {
    return this.entries.map((entry) => ({ ...entry }));
  }

  /** JSON for `job_runs.tool_trace`, or null when the run made no call. */
  serialize(): string | null {
    return this.entries.length > 0 ? JSON.stringify(this.entries) : null;
  }

  /** Records the tool calls and results carried by one SDK message. */
  record(msg: unknown): void {
    if (!msg || typeof msg !== 'object') return;
    const m = msg as { type?: unknown; message?: unknown };
    if (m.type === 'assistant') this.recordAssistant(m.message);
    else if (m.type === 'user') this.recordUser(m.message);
  }

  /**
   * Attaches a refusal reason to the call it refused, or keeps it as a
   * tool-less entry when the call itself already left the window.
   */
  recordRefusal(
    toolUseId: string | undefined,
    toolName: string,
    reason: string,
  ): void {
    const redacted = capped(this.redact(reason));
    const entry = toolUseId
      ? [...this.entries].reverse().find((e) => e.toolUseId === toolUseId)
      : undefined;
    if (entry) {
      entry.result = redacted;
      entry.isError = true;
      return;
    }
    this.push({
      tool: toolName,
      ...(toolUseId ? { toolUseId } : {}),
      result: redacted,
      isError: true,
    });
  }

  private recordAssistant(message: unknown): void {
    const content = (message as { content?: unknown } | null)?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as {
        type?: unknown;
        id?: unknown;
        name?: unknown;
        input?: unknown;
      };
      if (b.type !== 'tool_use' || typeof b.name !== 'string') continue;
      this.push({
        tool: b.name,
        ...(typeof b.id === 'string' ? { toolUseId: b.id } : {}),
        input: capped(this.redact(jsonText(b.input ?? {}))),
      });
    }
  }

  private recordUser(message: unknown): void {
    const content = (message as { content?: unknown } | null)?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as {
        type?: unknown;
        tool_use_id?: unknown;
        content?: unknown;
        is_error?: unknown;
      };
      if (b.type !== 'tool_result' || typeof b.tool_use_id !== 'string')
        continue;
      const entry = [...this.entries]
        .reverse()
        .find((e) => e.toolUseId === b.tool_use_id);
      if (!entry) continue;
      entry.result = capped(this.redact(toolResultText(b.content)));
      if (b.is_error === true) entry.isError = true;
    }
  }

  private push(entry: CronToolTraceEntry): void {
    this.entries.push(entry);
    if (this.entries.length > TOOL_TRACE_MAX_ENTRIES) this.entries.shift();
  }
}
