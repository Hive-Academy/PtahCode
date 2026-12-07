import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import { parseKimiWireUsage } from '@ptah-extension/provider-session-contracts';
import type { CollectResult, ImportCollector, ReconciliationCursor } from '../usage-reconciliation.service';
import {
  KIMI_MAIN_WIRE_PATH,
  KIMI_SESSION_INDEX_FILE,
  readKimiSessionIndex,
  resolveKimiSession,
  type KimiSessionIdentity,
  type KimiSessionIndex,
} from '../sources/kimi.source';
import { readJsonlChunk, type JsonlLine } from './jsonl-chunk-reader';
import type { ImportCollectorId } from './index';

const PROVIDER_ID = 'kimi-cli';
/** A wire log untouched this long has no turn still being written; its open last turn is imported as is. */
export const KIMI_WIRE_SETTLE_MS = 60 * 60 * 1000;

type ParsedFacts = Awaited<ReturnType<typeof parseKimiWireUsage>>['facts'];

/**
 * Replays Kimi Code `<sessionDir>/agents/main/wire.jsonl` logs named by
 * `session_index.jsonl` into the usage ledger. Turns are parsed by the same
 * wire parser as the live `KimiSource`, and each event key is
 * `kimi:<sessionId>:<prompt or turn id>:<model>`, so a re-read after a rewrite
 * upserts instead of duplicating. The cursor only advances past whole turns:
 * an unfinished last turn is re-read on the next pass, unless the budget
 * forces progress or the file has been quiet for `KIMI_WIRE_SETTLE_MS`.
 */
export class KimiWireCollector implements ImportCollector {
  readonly sourceId: ImportCollectorId = 'kimi-wire';
  private indexCache: { mtimeMs: number; size: number; index: KimiSessionIndex } | null = null;

  constructor(
    private readonly home = path.join(os.homedir(), '.kimi-code'),
    private readonly now: () => number = Date.now,
  ) {}

  /** Throws ENOENT/ENOTDIR when Kimi Code has never run here; the reconciler records that as `missing`. */
  async listRoots(): Promise<readonly string[]> {
    const stat = await fs.stat(path.join(this.home, KIMI_SESSION_INDEX_FILE));
    return stat.isFile() ? [this.home] : [];
  }

  async *listFiles(root: string, startAfter?: string): AsyncIterable<string> {
    if (path.resolve(root) !== path.resolve(this.home)) return;
    const index = await this.loadIndex();
    if (!index.sessionDirs) throw new Error('Kimi session index is unreadable');
    const files = [...index.sessionDirs].map((dir) => path.join(dir, KIMI_MAIN_WIRE_PATH)).sort();
    for (const file of files) {
      if (startAfter !== undefined && file <= startAfter) continue;
      if (await isFile(file)) yield file;
    }
  }

  async collect(file: string, cursor: ReconciliationCursor | null, budgetBytes: number): Promise<CollectResult> {
    const sessionDir = path.dirname(path.dirname(path.dirname(file)));
    const resolved = await resolveKimiSession(sessionDir, () => this.loadIndex());
    const chunk = await readJsonlChunk(file, cursor, budgetBytes);
    const settled = this.now() - chunk.mtimeMs >= KIMI_WIRE_SETTLE_MS;
    const taken = chunk.lines.slice(0, wholeTurnsEnd(chunk.lines, chunk.more, !chunk.more && settled));
    const nextOffset = taken.length < chunk.lines.length ? chunk.lines[taken.length].offset : chunk.nextOffset;
    const appended = chunk.startOffset > 0;

    let facts: ParsedFacts = [];
    let malformed = chunk.oversized + resolved.malformed;
    if (taken.length > 0) {
      const header = appended ? await readHeader(file) : null;
      const lines = taken.map(({ line }) => line);
      const parsed = await parseKimiWireUsage(header === null ? lines : [header, ...lines], undefined, appended);
      facts = parsed.facts;
      malformed += parsed.malformed;
    }

    const session = resolved.session;
    const events = session ? facts.map((fact) => toContribution(session, fact, nextOffset)) : [];
    return {
      events,
      next: {
        sourceId: this.sourceId,
        sourcePath: file,
        fingerprint: chunk.fingerprint,
        mtimeMs: chunk.mtimeMs,
        byteOffset: nextOffset,
        lastEventKey: events.at(-1)?.eventKey ?? (chunk.startOffset === cursor?.byteOffset ? cursor.lastEventKey : null),
      },
      more: chunk.more,
      malformed,
      // A session without a resolvable workspace is deliberately not imported.
      skipped: session ? 0 : facts.length,
    };
  }

  /** Re-reads the session index only when its size or mtime changed. */
  private async loadIndex(): Promise<KimiSessionIndex> {
    let stat;
    try {
      stat = await fs.stat(path.join(this.home, KIMI_SESSION_INDEX_FILE));
    } catch {
      // degradation-audit: reported - an index removed mid-pass is unreadable: listing throws and
      // `collect` counts the session's turns as skipped.
      this.indexCache = null;
      return { partial: true };
    }
    const cached = this.indexCache;
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.index;
    const index = await readKimiSessionIndex(this.home);
    this.indexCache = index.byDirectory ? { mtimeMs: stat.mtimeMs, size: stat.size, index } : null;
    return index;
  }
}

/**
 * Number of leading lines that hold only whole turns. A main-agent `turn.prompt`
 * without a later `prompt.completed` opens a turn still being written; the read
 * stops before it unless `settled` says nothing more will arrive. When that turn
 * starts the chunk, a chunk with bytes left (`more`) is taken whole so the
 * cursor always moves; at the end of the file nothing is taken and it is re-read.
 */
function wholeTurnsEnd(lines: readonly JsonlLine[], more: boolean, settled: boolean): number {
  if (settled) return lines.length;
  let openTurn = -1;
  lines.forEach(({ line }, index) => {
    const type = mainAgentRecordType(line);
    if (type === 'turn.prompt') openTurn = index;
    else if (type === 'prompt.completed') openTurn = -1;
  });
  if (openTurn < 0) return lines.length;
  if (openTurn > 0) return openTurn;
  return more ? lines.length : 0;
}

function mainAgentRecordType(line: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    // degradation-audit: reported - the wire parser counts this line as malformed when it reads it.
    return undefined;
  }
  if (typeof value !== 'object' || value === null || !('type' in value) || typeof value.type !== 'string') return undefined;
  if ('agentId' in value && value.agentId !== undefined && value.agentId !== 'main') return undefined;
  return value.type;
}

/** The protocol header line; an appended read needs it because the parser validates it first. */
async function readHeader(file: string): Promise<string | null> {
  const head = await readJsonlChunk(file, null, 1);
  return head.lines[0]?.offset === 0 ? head.lines[0].line : null;
}

function toContribution(session: KimiSessionIdentity, fact: ParsedFacts[number], revision: number): SessionUsageContribution {
  return {
    sessionId: session.id,
    producer: 'transcript-replay',
    runId: session.id,
    nativeThreadId: session.id,
    turnId: null,
    eventKey: `kimi:${session.id}:${fact.key}:${fact.modelId}`,
    parentSessionId: null,
    subagentId: null,
    providerId: PROVIDER_ID,
    workspaceKey: session.cwd,
    worktreePath: session.cwd,
    occurredAtMs: fact.timestampMs,
    // A re-read that reaches further into the file carries the turn's later records and wins.
    revision,
    models: [{
      modelId: fact.modelId,
      inputTokens: fact.inputUncachedTokens,
      outputTokens: fact.outputTokens,
      cacheReadTokens: fact.cacheReadTokens,
      cacheCreationTokens: fact.cacheWriteTokens,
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

async function isFile(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isFile();
  } catch {
    // degradation-audit: optional-capability - an indexed session without a readable wire log has nothing to import.
    return false;
  }
}
