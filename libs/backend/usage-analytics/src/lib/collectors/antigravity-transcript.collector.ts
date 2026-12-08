import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { z } from 'zod';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import type { CollectResult, ImportCollector, ReconciliationCursor } from '../usage-reconciliation.service';
import { AntigravityWorkspaceMap } from './antigravity-workspace-map';
import { readJsonlChunk, type JsonlChunk } from './jsonl-chunk-reader';
import { chunkGeneration, generationRevision, splitGeneration, withGeneration } from './rewrite-generation';
import type { ImportCollectorId } from './index';

/** The one transcript form read; `logs/chunks/**` holds copies of the same steps and is never read. */
const TRANSCRIPT_SEGMENTS = ['.system_generated', 'logs', 'transcript_full.jsonl'] as const;
/**
 * How long a transcript keeps its cursor while its conversation has no resolvable
 * workspace, measured from the file mtime. Past it, the usage steps are skipped.
 */
export const ANTIGRAVITY_UNRESOLVED_HOLD_MS = 60 * 60 * 1000;

const tokenCount = z.number().int().nonnegative();
const modelStepSchema = z.object({
  step_index: z.number().int().nonnegative(),
  source: z.literal('MODEL'),
  model: z.string().min(1),
  created_at: z.string().optional(),
  input_tokens: tokenCount.optional(),
  cache_read_tokens: tokenCount.optional(),
  output_tokens: tokenCount.optional(),
}).passthrough();
type ModelStep = z.infer<typeof modelStepSchema>;

type ParsedStep =
  | { kind: 'usage'; step: ModelStep }
  | { kind: 'no-tokens' }
  | { kind: 'other' }
  | { kind: 'malformed' };

/**
 * Replays Antigravity `brain/<conversationId>/.system_generated/logs/transcript_full.jsonl`
 * into the usage ledger. Only `source:"MODEL"` steps with token fields count. The
 * event key is `agy:<conversationId>:<step_index>:<model>`, content-derived so a
 * re-read after a rewrite upserts instead of duplicating; the conversation id is
 * the session, run and native thread id (the ACP session id Ptah lanes record).
 */
export class AntigravityTranscriptCollector implements ImportCollector {
  readonly sourceId: ImportCollectorId = 'antigravity-transcript';
  private readonly workspaces: AntigravityWorkspaceMap;

  constructor(
    private readonly home = path.join(os.homedir(), '.gemini', 'antigravity-cli'),
    private readonly now: () => number = Date.now,
  ) {
    this.workspaces = new AntigravityWorkspaceMap(home);
  }

  /** Throws ENOENT/ENOTDIR when Antigravity has never run here; the reconciler records that as `missing`. */
  async listRoots(): Promise<readonly string[]> {
    const root = path.join(this.home, 'brain');
    const stat = await fs.stat(root);
    return stat.isDirectory() ? [root] : [];
  }

  async *listFiles(root: string, startAfter?: string): AsyncIterable<string> {
    const after = startAfter ? conversationOf(root, startAfter) : null;
    const entries = await fs.readdir(root, { withFileTypes: true });
    const conversations = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    for (const conversationId of conversations) {
      if (after !== null && conversationId <= after) continue;
      const file = path.join(root, conversationId, ...TRANSCRIPT_SEGMENTS);
      if (await isFile(file)) yield file;
    }
  }

  async collect(file: string, cursor: ReconciliationCursor | null, budgetBytes: number): Promise<CollectResult> {
    const stored = splitGeneration(cursor);
    const chunk = await readJsonlChunk(file, stored.position, budgetBytes);
    const generation = chunkGeneration(stored, chunk);
    const conversationId = path.basename(path.resolve(file, '..', '..', '..'));
    const events: SessionUsageContribution[] = [];
    let malformed = chunk.oversized;
    let skipped = 0;
    // Resolved once per chunk and only when the chunk holds usage, so a mapless conversation costs no lookup otherwise.
    let workspace: string | null | undefined;
    for (const { line, offset } of chunk.lines) {
      const parsed = parseStep(line);
      if (parsed.kind === 'malformed') { malformed++; continue; }
      if (parsed.kind === 'other') continue;
      if (parsed.kind === 'no-tokens') { skipped++; continue; }
      if (workspace === undefined) workspace = await this.workspaces.workspaceOf(conversationId);
      if (!workspace) {
        if (this.now() - chunk.mtimeMs < ANTIGRAVITY_UNRESOLVED_HOLD_MS) return this.hold(file, cursor, chunk, generation);
        skipped++;
        continue;
      }
      events.push(toContribution(conversationId, workspace, generationRevision(generation, offset), parsed.step, chunk.mtimeMs));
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

  /**
   * Keeps the cursor where this read began: the conversation's workspace may
   * not be recorded yet, and a later pass imports these steps once it is. The
   * file is `incomplete` meanwhile, so the provider cannot be caught up while
   * its steps are held. A reset read keeps its new generation, so the held
   * steps outrank the rows of the file's earlier contents once imported.
   */
  private hold(file: string, cursor: ReconciliationCursor | null, chunk: JsonlChunk, generation: number): CollectResult {
    return {
      events: [],
      next: {
        sourceId: this.sourceId,
        sourcePath: file,
        fingerprint: withGeneration(chunk.startFingerprint, generation),
        mtimeMs: chunk.mtimeMs,
        byteOffset: chunk.startOffset,
        lastEventKey: chunk.startOffset === cursor?.byteOffset ? cursor.lastEventKey : null,
      },
      more: false,
      incomplete: true,
      consumedBytes: chunk.readBytes,
      // The held lines are read again, so nothing is counted for them yet.
      malformed: 0,
      skipped: 0,
    };
  }
}

function parseStep(line: string): ParsedStep {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    // degradation-audit: reported - an unparseable step line is counted as malformed in the import status.
    return { kind: 'malformed' };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { kind: 'malformed' };
  if (!('source' in value) || value.source !== 'MODEL') return { kind: 'other' };
  const hasTokens = 'input_tokens' in value || 'cache_read_tokens' in value || 'output_tokens' in value;
  if (!hasTokens) return { kind: 'no-tokens' };
  const step = modelStepSchema.safeParse(value);
  return step.success ? { kind: 'usage', step: step.data } : { kind: 'malformed' };
}

function toContribution(conversationId: string, workspace: string, revision: number, step: ModelStep, fileMtimeMs: number): SessionUsageContribution {
  const createdAtMs = step.created_at === undefined ? Number.NaN : Date.parse(step.created_at);
  return {
    sessionId: conversationId,
    producer: 'transcript-replay',
    runId: conversationId,
    nativeThreadId: conversationId,
    turnId: null,
    eventKey: `agy:${conversationId}:${step.step_index}:${step.model}`,
    parentSessionId: null,
    subagentId: null,
    providerId: 'antigravity',
    workspaceKey: workspace,
    worktreePath: workspace,
    occurredAtMs: Number.isFinite(createdAtMs) ? createdAtMs : fileMtimeMs,
    // Later lines of an append-only file win when the same step is reported twice,
    // and a rewritten file's lines win over its earlier contents (see rewrite-generation.ts).
    revision,
    models: [{
      modelId: step.model,
      // `input_tokens` excludes the cached prefix, which `cache_read_tokens` reports separately.
      // A missing count is unknown, not zero.
      inputTokens: step.input_tokens ?? null,
      outputTokens: step.output_tokens ?? null,
      cacheReadTokens: step.cache_read_tokens ?? 0,
      cacheCreationTokens: 0,
      knownCostMicroUsd: null,
      costAuthority: 'unpriced',
    }],
    totalCostMicroUsd: null,
    totalCostAuthority: 'unpriced',
    pricingVersion: null,
    source: 'replay',
    missingReason: null,
    billable: true,
    coverageStartMs: null,
    coverageEndMs: null,
  };
}

/** The conversation directory of a resume key under `root`; null when the key lies elsewhere. */
function conversationOf(root: string, file: string): string | null {
  const [first] = path.relative(root, file).split(path.sep);
  return first && first !== '..' && !path.isAbsolute(first) ? first : null;
}

/** Absent transcripts are skipped; any other failure reaches the reconciler's root-scan error handler. */
async function isFile(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isFile();
  } catch (error: unknown) {
    // degradation-audit: optional-capability - only a conversation without a transcript is skipped; other failures are rethrown.
    if (isMissing(error)) return false;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}
