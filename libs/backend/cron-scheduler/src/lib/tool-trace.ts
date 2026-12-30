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

function redactJsonLeaves(
  value: unknown,
  redact: ToolTraceRedactor,
  seen: WeakMap<object, unknown>,
): unknown {
  if (typeof value === 'string') return redact(value);
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  const cached = seen.get(value);
  if (cached !== undefined) return cached;
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) {
      copy.push(redactJsonLeaves(item, redact, seen));
    }
    return copy;
  }
  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const [key, entry] of Object.entries(value)) {
    copy[key] = redactJsonLeaves(entry, redact, seen);
  }
  return copy;
}

/**
 * Redacts every string leaf before `JSON.stringify`, then redacts the
 * serialized text so both quoted values inside strings and JSON key/value
 * pairs are masked. Returns `undefined` when `JSON.stringify` does.
 */
export function serializeRedactedJson(
  value: unknown,
  redact: ToolTraceRedactor,
): string | undefined {
  const redacted = redactJsonLeaves(value, redact, new WeakMap());
  const serialized = JSON.stringify(redacted);
  return serialized === undefined ? undefined : redact(serialized);
}

function jsonText(value: unknown, redact: ToolTraceRedactor): string {
  try {
    return serializeRedactedJson(value, redact) ?? redact(String(value));
  } catch {
    // degradation-audit: reported - a cyclic input keeps its type name in the
    // trace instead of dropping the whole entry.
    return redact(String(value));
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
   * tool-less entry when the call itself already left the window. Refusals
   * without a reason (e.g. `permission_denials` alone) still keep an error
   * entry so the refused call is visible in the trace.
   */
  recordRefusal(
    toolUseId: string | undefined,
    toolName: string,
    reason?: string,
    input?: string,
  ): void {
    const redacted =
      reason !== undefined ? capped(this.redact(reason)) : undefined;
    const entry = toolUseId
      ? [...this.entries].reverse().find((e) => e.toolUseId === toolUseId)
      : undefined;
    if (entry) {
      if (redacted !== undefined) entry.result = redacted;
      if (entry.input === undefined && input !== undefined) {
        entry.input = capped(input);
      }
      entry.isError = true;
      return;
    }
    this.push({
      tool: toolName,
      ...(toolUseId ? { toolUseId } : {}),
      ...(input !== undefined ? { input: capped(input) } : {}),
      ...(redacted !== undefined ? { result: redacted } : {}),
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
        input: capped(jsonText(b.input ?? {}, this.redact)),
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
