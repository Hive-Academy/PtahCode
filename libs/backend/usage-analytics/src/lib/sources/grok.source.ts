import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { canonicalUsageModelId } from '@ptah-extension/shared';
import { z } from 'zod';
import type { UsageContribution, UsageSource, UsageSourceResult } from '../usage-source.types';
import { FileFactsCache, inRange, workspaceMatches, type ParsedFile } from './file-facts';

// xAI defines one USD as 10^10 ticks: https://docs.x.ai/developers/cost-tracking
export const GROK_TICKS_PER_USD = 10_000_000_000;
const nonnegative = z.number().int().nonnegative();
const modelUsage = z.object({ inputTokens: nonnegative.default(0), outputTokens: nonnegative.default(0), cachedReadTokens: nonnegative.default(0), cacheCreationTokens: nonnegative.default(0), costUsdTicks: nonnegative.optional() }).passthrough();
const turn = z.object({ timestamp: z.union([z.number(), z.string()]).optional(), params: z.object({ update: z.object({ sessionUpdate: z.string(), prompt_id: z.string().optional(), usage: z.object({ modelUsage: z.record(z.string(), modelUsage).optional(), inputTokens: nonnegative.optional(), outputTokens: nonnegative.optional(), cachedReadTokens: nonnegative.optional(), cacheCreationTokens: nonnegative.optional(), costUsdTicks: nonnegative.optional() }).optional() }) }), _meta: z.object({ agentTimestampMs: nonnegative.optional() }).optional() }).passthrough();

/** One model's usage in a completed Grok turn; `inputUncachedTokens` excludes both cache counters. */
export interface GrokModelUsage {
  modelId: string;
  inputUncachedTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsdTicks?: number;
}

/**
 * One `updates.jsonl` line. `recordTimestampMs` is the record's own time
 * (`timestamp`, else `_meta.agentTimestampMs`), null when it has none; the
 * caller decides on a fallback so a key never has to depend on file mtime.
 */
export type GrokLine =
  | { kind: 'malformed' }
  | { kind: 'other' }
  | { kind: 'turn'; promptId: string | null; recordTimestampMs: number | null; models: GrokModelUsage[]; malformedModels: number; hasModelUsage: boolean };

/** Parses one Grok `updates.jsonl` line; shared by the live source and the import collector. */
export function parseGrokLine(line: string): GrokLine {
  let raw: unknown;
  try { raw = JSON.parse(line); } catch {
    // degradation-audit: reported - the caller counts a torn or invalid line as a malformed record.
    return { kind: 'malformed' };
  }
  const result = turn.safeParse(raw);
  if (!result.success) return { kind: 'malformed' };
  const update = result.data.params.update;
  if (update.sessionUpdate !== 'turn_completed' || !update.usage) return { kind: 'other' };
  const recordTimestampMs = recordTimeMs(result.data.timestamp, result.data._meta?.agentTimestampMs);
  if (recordTimestampMs !== null && !isLedgerTimeMs(recordTimestampMs)) return { kind: 'malformed' };
  const entries = Object.entries(update.usage.modelUsage ?? {});
  const models: GrokModelUsage[] = [];
  let malformedModels = 0;
  for (const [rawModelId, usage] of entries) {
    const cached = usage.cachedReadTokens + usage.cacheCreationTokens;
    if (cached > usage.inputTokens) { malformedModels++; continue; }
    models.push({
      modelId: canonicalUsageModelId('grok', rawModelId),
      inputUncachedTokens: usage.inputTokens - cached,
      cacheReadTokens: usage.cachedReadTokens,
      cacheWriteTokens: usage.cacheCreationTokens,
      outputTokens: usage.outputTokens,
      ...(usage.costUsdTicks !== undefined ? { costUsdTicks: usage.costUsdTicks } : {}),
    });
  }
  return { kind: 'turn', promptId: update.prompt_id ?? null, recordTimestampMs, models, malformedModels, hasModelUsage: entries.length > 0 };
}

/**
 * The record time in whole milliseconds. A numeric `timestamp` below 1e11 is in
 * seconds; a fractional value is floored, so whole-millisecond values stay as they are.
 */
function recordTimeMs(rawTime: number | string | undefined, agentTimestampMs: number | undefined): number | null {
  if (typeof rawTime === 'number') return Math.floor(rawTime < 1e11 ? rawTime * 1000 : rawTime);
  if (typeof rawTime === 'string') return Date.parse(rawTime);
  return agentTimestampMs ?? null;
}

/** The ledger stores times as non-negative safe integers; anything else is a malformed record. */
function isLedgerTimeMs(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export class GrokSource implements UsageSource {
  private readonly cache = new FileFactsCache();
  constructor(private readonly home = process.env['GROK_HOME'] || path.join(os.homedir(), '.grok')) {}

  async read(workspacePath: string, since: number, until: number, signal?: AbortSignal): Promise<UsageSourceResult> {
    const root = path.join(this.home, 'sessions');
    let workspaces: string[];
    try { workspaces = await fs.readdir(root); } catch { return { contributions: [], status: { sourceId: 'grok', status: 'unavailable', reason: 'Grok session store missing' } }; }
    const facts: UsageContribution[] = []; let malformed = 0; let partial = false; let scannedFiles = 0;
    for (const encoded of workspaces) {
      if (scannedFiles >= 10_000) { partial = true; break; }
      if (signal?.aborted) { partial = true; break; }
      let cwd: string | undefined;
      try { cwd = decodeURIComponent(encoded); } catch { partial = true; }
      if (!cwd && workspacePath) partial = true;
      if (!workspaceMatches(cwd, workspacePath)) continue;
      let sessions: string[];
      try { sessions = await fs.readdir(path.join(root, encoded)); } catch { partial = true; continue; }
      for (const session of sessions) {
        if (signal?.aborted) { partial = true; break; }
        if (scannedFiles >= 10_000) { partial = true; break; }
        const file = path.join(root, encoded, session, 'updates.jsonl');
        try {
          const parsed = await this.cache.read(file, (lines, mtime) => this.parse(lines, file, mtime, signal), signal);
          scannedFiles++; malformed += parsed.malformed; partial ||= parsed.partial;
          facts.push(...inRange(parsed.facts, since, until));
        } catch { partial = true; malformed++; }
      }
    }
    return { contributions: facts, status: { sourceId: 'grok', status: partial || malformed ? 'partial' : 'complete', scannedFiles, malformedRecords: malformed, ...(partial ? { reason: signal?.aborted ? 'time-budget' : 'Some session timestamps or files were unavailable' } : {}) } };
  }

  private async parse(lines: AsyncIterable<string>, file: string, mtimeMs: number, signal?: AbortSignal): Promise<ParsedFile> {
    const facts: UsageContribution[] = []; let malformed = 0; let partial = false; let index = 0;
    for await (const line of lines) {
      if (signal?.aborted) { partial = true; break; }
      index++;
      const parsed = parseGrokLine(line);
      if (parsed.kind === 'malformed') { malformed++; continue; }
      if (parsed.kind === 'other') continue;
      const timestampFromFile = parsed.recordTimestampMs === null;
      const timestampMs = parsed.recordTimestampMs ?? mtimeMs;
      partial ||= timestampFromFile;
      if (!parsed.hasModelUsage) { partial = true; continue; }
      malformed += parsed.malformedModels;
      const sessionId = path.basename(path.dirname(file));
      parsed.models.forEach((usage, position) => {
        facts.push({
          key: `${sessionId}:${parsed.promptId ?? `${timestampMs}:${index}`}:${usage.modelId}`,
          timestampMs,
          ...(timestampFromFile && { timestampFromFile: true as const }),
          sessionId,
          sessionTitle: `Session ${sessionId.slice(0, 8)}`,
          providerId: 'grok',
          modelId: usage.modelId,
          inputUncachedTokens: usage.inputUncachedTokens,
          cacheReadTokens: usage.cacheReadTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          outputTokens: usage.outputTokens,
          ...(usage.costUsdTicks !== undefined ? { reportedCostUsd: usage.costUsdTicks / GROK_TICKS_PER_USD } : {}),
          requestCount: position === 0 ? 1 : 0,
          sourceId: 'grok',
        });
      });
    }
    return { facts, malformed, partial };
  }
}
