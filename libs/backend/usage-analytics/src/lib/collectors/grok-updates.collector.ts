import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import type { CollectResult, ImportCollector, ReconciliationCursor } from '../usage-reconciliation.service';
import { GROK_TICKS_PER_USD, parseGrokLine, type GrokModelUsage } from '../sources/grok.source';
import { readJsonlChunk } from './jsonl-chunk-reader';
import { chunkGeneration, generationRevision, splitGeneration, withGeneration } from './rewrite-generation';
import type { ImportCollectorId } from './index';

const UPDATES_FILE = 'updates.jsonl';
const TICKS_PER_MICRO_USD = GROK_TICKS_PER_USD / 1_000_000;

/**
 * Replays Grok `sessions/<encoded cwd>/<session>/updates.jsonl` into the usage
 * ledger. Event keys use the turn's `prompt_id`, else a hash of the line, so a
 * re-read after a rewrite upserts instead of duplicating even when the rewrite
 * moved the line; file mtime only fills `occurredAtMs` for records without a time.
 */
export class GrokUpdatesCollector implements ImportCollector {
  readonly sourceId: ImportCollectorId = 'grok-updates';

  constructor(private readonly home = process.env['GROK_HOME'] || path.join(os.homedir(), '.grok')) {}

  /** Throws ENOENT/ENOTDIR when Grok has never run here; the reconciler records that as `missing`. */
  async listRoots(): Promise<readonly string[]> {
    const root = path.join(this.home, 'sessions');
    const stat = await fs.stat(root);
    return stat.isDirectory() ? [root] : [];
  }

  async *listFiles(root: string, startAfter?: string): AsyncIterable<string> {
    const after = startAfter ? positionOf(root, startAfter) : null;
    for (const encoded of await childDirectories(root)) {
      if (after && encoded < after.encoded) continue;
      for (const session of await childDirectoriesIfPresent(path.join(root, encoded))) {
        if (after && encoded === after.encoded && session <= after.session) continue;
        const file = path.join(root, encoded, session, UPDATES_FILE);
        if (await isFile(file)) yield file;
      }
    }
  }

  async collect(file: string, cursor: ReconciliationCursor | null, budgetBytes: number): Promise<CollectResult> {
    const stored = splitGeneration(cursor);
    const chunk = await readJsonlChunk(file, stored.position, budgetBytes);
    const generation = chunkGeneration(stored, chunk);
    const sessionDir = path.dirname(file);
    const sessionId = path.basename(sessionDir);
    const worktreePath = decodeWorkspace(path.basename(path.dirname(sessionDir)));
    const events: SessionUsageContribution[] = [];
    let malformed = chunk.oversized;
    let skipped = 0;
    for (const { line, offset } of chunk.lines) {
      const parsed = parseGrokLine(line);
      if (parsed.kind === 'malformed') { malformed++; continue; }
      if (parsed.kind === 'other') continue;
      malformed += parsed.malformedModels;
      if (!worktreePath || parsed.models.length === 0) { skipped++; continue; }
      const turnKey = parsed.promptId ?? lineKey(line);
      const occurredAtMs = parsed.recordTimestampMs ?? chunk.mtimeMs;
      for (const usage of parsed.models) {
        events.push(toContribution(sessionId, worktreePath, `grok:${sessionId}:${turnKey}:${usage.modelId}`, generationRevision(generation, offset), occurredAtMs, usage));
      }
    }
    return {
      events,
      next: {
        sourceId: this.sourceId,
        sourcePath: file,
        fingerprint: withGeneration(chunk.fingerprint, generation),
        mtimeMs: chunk.mtimeMs,
        byteOffset: chunk.nextOffset,
        lastEventKey: events.at(-1)?.eventKey ?? (chunk.startOffset === cursor?.byteOffset ? cursor.lastEventKey : null),
      },
      more: chunk.more,
      consumedBytes: chunk.readBytes,
      malformed,
      skipped,
    };
  }
}

/**
 * Key of a usage line without a `prompt_id`: its content, not its offset, which
 * shifts when the file is rewritten. Two byte-identical lines (same usage and
 * same time, or both without one) are one record re-emitted, and upsert as one.
 */
function lineKey(line: string): string {
  return `#${createHash('sha256').update(line).digest('hex').slice(0, 16)}`;
}

function toContribution(sessionId: string, worktreePath: string, eventKey: string, revision: number, occurredAtMs: number, usage: GrokModelUsage): SessionUsageContribution {
  const costMicroUsd = usage.costUsdTicks === undefined ? null : Math.round(usage.costUsdTicks / TICKS_PER_MICRO_USD);
  const costAuthority = costMicroUsd === null ? 'unpriced' : 'provider-reported';
  return {
    sessionId,
    producer: 'transcript-replay',
    runId: sessionId,
    nativeThreadId: sessionId,
    turnId: null,
    eventKey,
    parentSessionId: null,
    subagentId: null,
    providerId: 'grok',
    workspaceKey: worktreePath,
    worktreePath,
    occurredAtMs,
    // Later lines of an append-only file win when the same prompt is reported twice,
    // and a rewritten file's lines win over its earlier contents (see rewrite-generation.ts).
    revision,
    models: [{
      modelId: usage.modelId,
      inputTokens: usage.inputUncachedTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheCreationTokens: usage.cacheWriteTokens,
      knownCostMicroUsd: costMicroUsd,
      costAuthority,
    }],
    totalCostMicroUsd: costMicroUsd,
    totalCostAuthority: costAuthority,
    pricingVersion: null,
    source: 'replay',
    missingReason: null,
    billable: true,
    coverageStartMs: null,
    coverageEndMs: null,
  };
}

/** The session directory's parent is the URL-encoded cwd; anything that is not an absolute path is unresolved. */
function decodeWorkspace(encoded: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(encoded);
  } catch {
    // degradation-audit: reported - an undecodable workspace makes the caller skip and count the record.
    return null;
  }
  return decoded.length > 0 && path.isAbsolute(decoded) ? decoded : null;
}

/** Resume position inside `<root>/<encoded>/<session>/updates.jsonl`; null when the key lies elsewhere. */
function positionOf(root: string, file: string): { encoded: string; session: string } | null {
  const parts = path.relative(root, file).split(path.sep);
  if (parts.length < 2 || parts[0] === '..' || path.isAbsolute(parts[0])) return null;
  return { encoded: parts[0], session: parts[1] };
}

async function childDirectories(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

/** A workspace directory removed while the root is listed has no sessions left to import. */
async function childDirectoriesIfPresent(dir: string): Promise<string[]> {
  try {
    return await childDirectories(dir);
  } catch (error: unknown) {
    // degradation-audit: optional-capability - only a vanished directory is skipped; other failures reach the reconciler.
    if (isMissing(error)) return [];
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

/** Absent update files are skipped; any other failure reaches the reconciler's root-scan error handler. */
async function isFile(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isFile();
  } catch (error: unknown) {
    // degradation-audit: optional-capability - only a session without an updates file is skipped; other failures are rethrown.
    if (isMissing(error)) return false;
    throw error;
  }
}
