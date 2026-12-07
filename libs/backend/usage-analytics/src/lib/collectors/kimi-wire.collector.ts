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
import { readJsonlChunk, type JsonlChunk, type JsonlLine } from './jsonl-chunk-reader';
import type { ImportCollectorId } from './index';

const PROVIDER_ID = 'kimi-cli';
/**
 * A wire log untouched this long has no turn still being written; its open last
 * turn is imported as is. It also ends the hold on a session whose workspace is
 * not resolved yet: its turns are then counted as skipped.
 */
export const KIMI_WIRE_SETTLE_MS = 60 * 60 * 1000;
/** The largest single turn read whole; a longer turn is skipped rather than imported in parts. */
export const KIMI_MAX_TURN_BYTES = 4 * 1024 * 1024;

type ParsedFacts = Awaited<ReturnType<typeof parseKimiWireUsage>>['facts'];

/**
 * Replays Kimi Code `<sessionDir>/agents/main/wire.jsonl` logs named by
 * `session_index.jsonl` into the usage ledger. Turns are parsed by the same
 * wire parser as the live `KimiSource`, and each event key is
 * `kimi:<sessionId>:<prompt or turn id>:<model>`, so a re-read after a rewrite
 * upserts instead of duplicating. The cursor only advances past whole turns:
 * an unfinished last turn is re-read on the next pass unless the file has been
 * quiet for `KIMI_WIRE_SETTLE_MS`, and a turn larger than the budget is re-read
 * whole up to `KIMI_MAX_TURN_BYTES`. While the session's workspace cannot be
 * resolved, the cursor stays put until the log has been quiet that long.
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
    let read = await this.readWholeTurns(file, cursor, budgetBytes);
    let readBytes = read.chunk.readBytes;
    if (read.openAtStart && read.chunk.more && !read.oversized) {
      // The budget ended inside the open first turn: re-read with the turn as the whole budget.
      read = await this.readWholeTurns(file, cursor, KIMI_MAX_TURN_BYTES);
      readBytes += read.chunk.readBytes;
    }
    const { chunk, oversized } = read;

    const session = resolved.session;
    if (!session && !this.isQuiet(chunk.mtimeMs)) {
      // The index entry may not be written yet: keep the cursor so these turns are imported once it is.
      return {
        events: [],
        next: this.cursorAt(file, chunk.startOffset, chunk.startFingerprint, chunk.mtimeMs, chunk.startOffset === cursor?.byteOffset ? cursor.lastEventKey : null),
        more: false,
        consumedBytes: readBytes,
        malformed: 0,
        skipped: 0,
      };
    }

    let facts: ParsedFacts = [];
    let malformed = chunk.oversized + resolved.malformed;
    if (chunk.lines.length > 0 && !oversized) {
      const appended = chunk.startOffset > 0;
      const header = appended ? await readHeader(file) : null;
      const lines = chunk.lines.map(({ line }) => line);
      const parsed = await parseKimiWireUsage(header === null ? lines : [header, ...lines], undefined, appended);
      facts = parsed.facts;
      malformed += parsed.malformed;
    }

    const events = session ? facts.map((fact) => toContribution(session, fact, chunk.nextOffset)) : [];
    return {
      events,
      next: this.cursorAt(file, chunk.nextOffset, chunk.fingerprint, chunk.mtimeMs,
        events.at(-1)?.eventKey ?? (chunk.startOffset === cursor?.byteOffset ? cursor.lastEventKey : null)),
      more: chunk.more,
      consumedBytes: readBytes,
      malformed,
      // An oversized turn, or a session whose workspace stayed unresolved past the hold, is not imported.
      skipped: oversized ? 1 : session ? 0 : facts.length,
    };
  }

  /**
   * Reads a chunk whose cursor stops before an open turn. `openAtStart` reports
   * that the first line opens a turn still being written. When that turn fills
   * a read of `KIMI_MAX_TURN_BYTES`, it is `oversized`: the chunk consumes it
   * whole so the cursor moves past it, and its lines must not be parsed.
   */
  private async readWholeTurns(file: string, cursor: ReconciliationCursor | null, budget: number): Promise<{ chunk: JsonlChunk; openAtStart: boolean; oversized: boolean }> {
    let openAtStart = false;
    let oversized = false;
    const chunk = await readJsonlChunk(file, cursor, budget, (lines, { more, mtimeMs }) => {
      const end = wholeTurnsEnd(lines, !more && this.isQuiet(mtimeMs));
      openAtStart = end.openAtStart;
      oversized = end.openAtStart && more && budget >= KIMI_MAX_TURN_BYTES;
      return oversized ? lines.length : end.count;
    });
    return { chunk, openAtStart, oversized };
  }

  /** True once the wire log has been untouched for `KIMI_WIRE_SETTLE_MS`. */
  private isQuiet(mtimeMs: number): boolean {
    return this.now() - mtimeMs >= KIMI_WIRE_SETTLE_MS;
  }

  private cursorAt(file: string, byteOffset: number, fingerprint: string, mtimeMs: number, lastEventKey: string | null): ReconciliationCursor {
    return { sourceId: this.sourceId, sourcePath: file, fingerprint, mtimeMs, byteOffset, lastEventKey };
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
 * starts the chunk, nothing is taken and `openAtStart` is set: the caller then
 * re-reads with a larger budget or, at the cap, skips the turn.
 */
function wholeTurnsEnd(lines: readonly JsonlLine[], settled: boolean): { count: number; openAtStart: boolean } {
  if (settled) return { count: lines.length, openAtStart: false };
  let openTurn = -1;
  lines.forEach(({ line }, index) => {
    const type = mainAgentRecordType(line);
    if (type === 'turn.prompt') openTurn = index;
    else if (type === 'prompt.completed') openTurn = -1;
  });
  if (openTurn < 0) return { count: lines.length, openAtStart: false };
  return { count: openTurn, openAtStart: openTurn === 0 };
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
