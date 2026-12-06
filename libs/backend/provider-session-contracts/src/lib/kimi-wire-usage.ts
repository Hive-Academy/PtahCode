import { z } from 'zod';

const nonempty = z.string().refine((value) => value.trim().length > 0);
const tokens = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const epochMs = tokens.max(8_640_000_000_000_000);
const usageBuckets = z.object({
  inputOther: tokens,
  inputCacheRead: tokens,
  inputCacheCreation: tokens,
  output: tokens,
});
const wireRecord = z.object({
  type: nonempty,
  agentId: z.unknown().optional(),
  protocol_version: z.unknown().optional(),
  turnId: z.unknown().optional(),
  promptId: z.unknown().optional(),
  time: z.unknown().optional(),
  finishedAt: z.unknown().optional(),
  reason: z.string().optional(),
  usageScope: z.unknown().optional(),
  model: z.unknown().optional(),
  usage: z.unknown().optional(),
});
type WireRecord = z.infer<typeof wireRecord>;
type Buckets = z.infer<typeof usageBuckets>;

interface Turn {
  turnId?: string;
  promptId?: string;
  models: Map<string, Buckets>;
  lastCallTime?: number;
  ended: boolean;
  interrupted?: boolean;
  endTime?: number;
}

function parseJson(text: string): unknown {
  // degradation-audit: reported - undefined fails the caller's schema parse, which counts the
  // record as malformed and marks the parse partial.
  try { return JSON.parse(text); } catch { return undefined; }
}

function turnIdentity(value: unknown): string | undefined {
  if (typeof value === 'number' && tokens.safeParse(value).success) return String(value);
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function promptIdentity(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function matchesTurn(record: WireRecord, turn: Turn, requireIdentity: boolean): boolean {
  const turnId = turnIdentity(record.turnId);
  const promptId = promptIdentity(record.promptId);
  if (record.turnId !== undefined && (!turnId || turnId !== turn.turnId)) return false;
  if (record.promptId !== undefined && (!promptId || promptId !== turn.promptId)) return false;
  return !requireIdentity || turnId !== undefined || promptId !== undefined;
}

function completionTime(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = epochMs.safeParse(Date.parse(value));
  return parsed.success ? parsed.data : undefined;
}

function addBuckets(previous: Buckets | undefined, next: Buckets): Buckets {
  if (!previous) return next;
  return {
    inputOther: previous.inputOther + next.inputOther,
    inputCacheRead: previous.inputCacheRead + next.inputCacheRead,
    inputCacheCreation: previous.inputCacheCreation + next.inputCacheCreation,
    output: previous.output + next.output,
  };
}

interface KimiWireUsage {
  key: string;
  modelId: string;
  timestampMs: number;
  kimiUsageRecordedAtMs: number | undefined;
  inputUncachedTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  requestCount: number;
  nativePromptId?: string;
}

/**
 * Parse Kimi Code wire protocol 1.5, including usage scoped by turn boundaries.
 * `appended` marks lines read from an append cursor (after the header), which
 * may start with the previous prompt's last records.
 */
export async function parseKimiWireUsage(
  lines: AsyncIterable<string> | Iterable<string>, signal?: AbortSignal, appended = false,
) {
  const facts: KimiWireUsage[] = [];
  let malformed = 0;
  let partial = false;
  let prompts = 0;
  let hasMetadata = false;
  let active: Turn | undefined;
  let uncertainBoundary = false;
  /**
   * A read that starts at an append cursor can begin with the last records of
   * the previous prompt, flushed after the cursor was captured. Before the
   * first `turn.prompt` they are checked for order and identity, never counted.
   */
  let tail: { turnId?: string; promptId?: string; ended: boolean; completed: boolean } | undefined;

  const acceptTail = (record: WireRecord): boolean => {
    if (!appended) return false;
    const turnId = turnIdentity(record.turnId);
    const promptId = promptIdentity(record.promptId);
    if ((record.turnId !== undefined && turnId === undefined) ||
        (record.promptId !== undefined && promptId === undefined)) return false;
    const next = tail ?? { ended: false, completed: false };
    if (next.completed ||
        (turnId !== undefined && next.turnId !== undefined && turnId !== next.turnId) ||
        (promptId !== undefined && next.promptId !== undefined && promptId !== next.promptId)) return false;
    const identified = turnId !== undefined || promptId !== undefined;
    if (record.type === 'usage.record' && next.ended) return false;
    if (record.type === 'turn.ended') {
      if (next.ended || !identified) return false;
      next.ended = true;
    }
    if (record.type === 'prompt.completed') {
      if (!identified) return false;
      next.completed = true;
    }
    if (turnId !== undefined) next.turnId = turnId;
    if (promptId !== undefined) next.promptId = promptId;
    tail = next;
    return true;
  };

  const finishTurn = (fallbackTime?: number) => {
    if (!active) return;
    const terminalTime = active.endTime ?? fallbackTime;
    const timestampMs = active.interrupted ? active.lastCallTime : terminalTime ?? active.lastCallTime;
    if (active.interrupted || terminalTime === undefined) partial = true;
    const identity = active.promptId ?? active.turnId;
    if (identity !== undefined && timestampMs !== undefined) {
      let requestCount = 1;
      for (const [modelId, usage] of active.models) {
        facts.push({
          key: identity,
          modelId,
          timestampMs,
          kimiUsageRecordedAtMs: active.lastCallTime,
          inputUncachedTokens: usage.inputOther,
          cacheReadTokens: usage.inputCacheRead,
          cacheWriteTokens: usage.inputCacheCreation,
          outputTokens: usage.output,
          requestCount,
          ...(active.promptId === undefined ? {} : { nativePromptId: active.promptId }),
        });
        requestCount = 0;
      }
    }
    active = undefined;
  };

  for await (const line of lines) {
    if (signal?.aborted) {
      partial = true;
      break;
    }
    const parsed = wireRecord.safeParse(parseJson(line));
    if (!parsed.success) {
      malformed++;
      // The unreadable record may have opened or closed a turn.
      uncertainBoundary = true;
      continue;
    }
    const record = parsed.data;
    if (!hasMetadata) {
      if (record.type !== 'metadata' || record.protocol_version !== '1.5') {
        return { facts: [], prompts, malformed: malformed + 1, partial: true };
      }
      hasMetadata = true;
      continue;
    }
    if (record.agentId !== undefined && record.agentId !== 'main') continue;

    switch (record.type) {
      case 'metadata':
        return { facts: [], prompts, malformed: malformed + 1, partial: true };
      case 'turn.prompt': {
        prompts++;
        finishTurn();
        const turnId = turnIdentity(record.turnId);
        const promptId = promptIdentity(record.promptId);
        if ((!turnId && !promptId) ||
            (record.turnId !== undefined && turnId === undefined) ||
            (record.promptId !== undefined && promptId === undefined)) {
          malformed++;
          break;
        }
        active = { turnId, promptId, models: new Map(), ended: false };
        uncertainBoundary = false;
        break;
      }
      case 'usage.record': {
        if (record.usageScope !== 'turn') {
          if (!nonempty.safeParse(record.usageScope).success) malformed++;
          break;
        }
        if (!active && prompts === 0) {
          if (!acceptTail(record)) malformed++;
          break;
        }
        const model = nonempty.safeParse(record.model);
        const time = epochMs.safeParse(record.time);
        const usage = usageBuckets.safeParse(record.usage);
        if (!active || active.ended || !matchesTurn(record, active, uncertainBoundary) ||
            !model.success || !time.success || !usage.success) {
          malformed++;
          break;
        }
        const total = addBuckets(active.models.get(model.data), usage.data);
        if (!usageBuckets.safeParse(total).success) {
          malformed++;
          break;
        }
        active.models.set(model.data, total);
        active.lastCallTime = time.data;
        break;
      }
      case 'turn.ended': {
        if (!active && prompts === 0) {
          if (!acceptTail(record)) malformed++;
          break;
        }
        if (!active || active.ended || !matchesTurn(record, active, true)) {
          malformed++;
          break;
        }
        active.ended = true;
        active.interrupted = record.reason !== undefined && record.reason !== 'completed';
        const time = epochMs.safeParse(record.time);
        // A matching prompt.completed can still supply a missing end timestamp.
        if (time.success) active.endTime = time.data;
        else if (record.time !== undefined) malformed++;
        break;
      }
      case 'prompt.completed': {
        if (!active && prompts === 0) {
          if (!acceptTail(record)) malformed++;
          break;
        }
        if (!active || !matchesTurn(record, active, true)) {
          malformed++;
          break;
        }
        const time = epochMs.safeParse(record.time);
        active.interrupted ||= record.reason !== undefined && record.reason !== 'completed';
        finishTurn(completionTime(record.finishedAt) ?? (time.success ? time.data : undefined));
        break;
      }
    }
  }

  finishTurn();
  return { facts, prompts, malformed, partial: partial || !hasMetadata };
}
