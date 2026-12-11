import type { Dirent } from 'node:fs';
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
/**
 * The largest single turn read whole. A longer turn is skipped whole and counted
 * once: the cursor moves through it without parsing, up to its `prompt.completed`
 * or the next turn, so no part of it is imported.
 */
export const KIMI_MAX_TURN_BYTES = 4 * 1024 * 1024;
/**
 * `lastEventKey` of a cursor inside a turn skipped for its size. Event keys are
 * `kimi:<session>:<turn>:<model>`, so this marker cannot match one.
 */
const SKIPPED_TURN_KEY = 'kimi-skipped-turn';

type ParsedFacts = Awaited<ReturnType<typeof parseKimiWireUsage>>['facts'];

interface WholeTurnsRead {
  chunk: JsonlChunk;
  /** The first line opens a turn still being written, so nothing was consumed. */
  openAtStart: boolean;
  /** The open first turn filled a read of `KIMI_MAX_TURN_BYTES`: it is skipped from here on. */
  oversized: boolean;
  /** Leading consumed lines that belong to a skipped turn and are not parsed. */
  skippedLines: number;
  /** The cursor at `nextOffset` is still inside a skipped turn. */
  inSkippedTurn: boolean;
  /** The read reached the end of the file and left an open last turn unread for a later pass. */
  heldOpen: boolean;
}

/** An open first turn that needed a whole-turn read, and the file state it was read at. */
interface OpenTurn {
  offset: number;
  fingerprint: string;
  size: number;
  mtimeMs: number;
}

/**
 * Replays Kimi Code `<sessionDir>/agents/main/wire.jsonl` logs into the usage
 * ledger, for every `session_<id>` directory under `sessions/wd_<hash>` the live reader visits
 * and every directory `session_index.jsonl` names. Turns are parsed by the same
 * wire parser as the live `KimiSource`, and each event key is
 * `kimi:<sessionId>:<prompt or turn id>:<model>`, so a re-read after a rewrite
 * upserts instead of duplicating. The cursor only advances past whole turns:
 * an unfinished last turn is re-read on the next pass unless the file has been
 * quiet for `KIMI_WIRE_SETTLE_MS`, and a turn larger than the budget is re-read
 * whole up to `KIMI_MAX_TURN_BYTES`. While the session's workspace cannot be
 * resolved, the cursor stays put until the log has been quiet that long, and
 * the file is reported `incomplete`; so is a file whose open last turn is held.
 */
export class KimiWireCollector implements ImportCollector {
  readonly sourceId: ImportCollectorId = 'kimi-wire';
  private indexCache: { mtimeMs: number; size: number; index: KimiSessionIndex } | null = null;
  /**
   * Per file, the open first turn that needed a `KIMI_MAX_TURN_BYTES` read. While
   * the file is unchanged a later pass reuses that outcome instead of reading the
   * turn again, and once it grows the turn is read in one whole-turn read.
   */
  private readonly openTurns = new Map<string, OpenTurn>();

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
    // The live reader visits every `sessions/wd_*/session_*` directory; the index adds sessions stored elsewhere.
    const sessionDirs = new Set([...await listStoreSessionDirs(this.home), ...index.sessionDirs]);
    const files = [...sessionDirs].map((dir) => path.join(dir, KIMI_MAIN_WIRE_PATH)).sort();
    for (const file of files) {
      if (startAfter !== undefined && file <= startAfter) continue;
      if (await isFile(file)) yield file;
    }
  }

  async collect(file: string, cursor: ReconciliationCursor | null, budgetBytes: number): Promise<CollectResult> {
    const sessionDir = path.dirname(path.dirname(path.dirname(file)));
    const resolved = await resolveKimiSession(sessionDir, () => this.loadIndex());
    const session = resolved.session;
    const openTurn = this.knownOpenTurn(file, cursor);
    if (cursor && openTurn && await this.isUnchanged(file, openTurn)) {
      // The same bytes were read last time and the turn was still open: nothing new to take,
      // and the file stays unread until that turn completes or settles.
      return { events: [], next: cursor, more: false, incomplete: true, consumedBytes: 0, malformed: 0, skipped: 0 };
    }

    let read = await this.readWholeTurns(file, cursor, openTurn ? KIMI_MAX_TURN_BYTES : budgetBytes);
    let readBytes = read.chunk.readBytes;
    let wholeTurnRead = openTurn !== null || budgetBytes >= KIMI_MAX_TURN_BYTES;
    if (read.openAtStart && read.chunk.more && !read.oversized) {
      // The budget ended inside the open first turn: re-read with the turn as the whole budget.
      read = await this.readWholeTurns(file, cursor, KIMI_MAX_TURN_BYTES);
      readBytes += read.chunk.readBytes;
      wholeTurnRead = true;
    }
    const { chunk, oversized, skippedLines, inSkippedTurn, heldOpen } = read;
    this.rememberOpenTurn(file, read, wholeTurnRead);

    if (!session && !this.isQuiet(chunk.mtimeMs)) {
      // The index entry may not be written yet: keep the cursor so these turns are imported once it is.
      return {
        events: [],
        next: this.cursorAt(file, chunk.startOffset, chunk.startFingerprint, chunk.mtimeMs, chunk.startOffset === cursor?.byteOffset ? cursor.lastEventKey : null),
        more: false,
        incomplete: true,
        consumedBytes: readBytes,
        malformed: 0,
        skipped: 0,
      };
    }

    let facts: ParsedFacts = [];
    // The session is resolved again for every chunk; a malformed state counts once per file read.
    let malformed = chunk.oversized + (chunk.startOffset === 0 ? resolved.malformed : 0);
    const parsedLines = oversized ? [] : chunk.lines.slice(skippedLines);
    if (parsedLines.length > 0) {
      const appended = chunk.startOffset > 0 || skippedLines > 0;
      const header = appended ? await readHeader(file) : null;
      const lines = parsedLines.map(({ line }) => line);
      const parsed = await parseKimiWireUsage(header === null ? lines : [header, ...lines], undefined, appended);
      facts = parsed.facts;
      malformed += parsed.malformed;
    }

    const events = session ? facts.map((fact) => toContribution(session, fact, chunk.nextOffset)) : [];
    const resumedKey = chunk.startOffset === cursor?.byteOffset && cursor.lastEventKey !== SKIPPED_TURN_KEY ? cursor.lastEventKey : null;
    return {
      events,
      next: this.cursorAt(file, chunk.nextOffset, chunk.fingerprint, chunk.mtimeMs,
        inSkippedTurn ? SKIPPED_TURN_KEY : events.at(-1)?.eventKey ?? resumedKey),
      more: chunk.more,
      // An open last turn left unread keeps the file unread, so the reconciler does not report it caught up.
      ...(heldOpen ? { incomplete: true } : {}),
      consumedBytes: readBytes,
      malformed,
      // An oversized turn counts once, when the cursor enters it. A session whose
      // workspace stayed unresolved past the hold has its turns skipped.
      skipped: (oversized ? 1 : 0) + (session ? 0 : facts.length),
    };
  }

  /**
   * Reads a chunk whose cursor stops before an open turn. When the cursor sits
   * inside a skipped turn, the lines up to that turn's `prompt.completed` (or
   * up to the next turn) are consumed unparsed first. An open first turn that
   * fills a read of `KIMI_MAX_TURN_BYTES` is `oversized`: the chunk consumes it
   * unparsed and the cursor stays inside a skipped turn until it ends.
   */
  private async readWholeTurns(file: string, cursor: ReconciliationCursor | null, budget: number): Promise<WholeTurnsRead> {
    let openAtStart = false;
    let oversized = false;
    let skippedLines = 0;
    let inSkippedTurn = false;
    let heldOpen = false;
    const chunk = await readJsonlChunk(file, cursor, budget, (lines, { more, mtimeMs, startOffset }) => {
      let from = 0;
      if (cursor?.lastEventKey === SKIPPED_TURN_KEY && startOffset > 0 && startOffset === cursor.byteOffset) {
        const end = skippedTurnEnd(lines);
        if (end === null) {
          skippedLines = lines.length;
          inSkippedTurn = true;
          return lines.length;
        }
        skippedLines = end;
        from = end;
      }
      const turns = wholeTurnsEnd(lines.slice(from), !more && this.isQuiet(mtimeMs));
      openAtStart = from === 0 && turns.openAtStart;
      oversized = openAtStart && more && budget >= KIMI_MAX_TURN_BYTES;
      if (oversized) {
        skippedLines = lines.length;
        inSkippedTurn = true;
        return lines.length;
      }
      heldOpen = !more && from + turns.count < lines.length;
      return from + turns.count;
    });
    return { chunk, openAtStart, oversized, skippedLines, inSkippedTurn, heldOpen };
  }

  /** The remembered open turn at this cursor, if the cursor still points at it. */
  private knownOpenTurn(file: string, cursor: ReconciliationCursor | null): OpenTurn | null {
    const open = this.openTurns.get(file);
    if (!open || !cursor || cursor.byteOffset !== open.offset || cursor.fingerprint !== open.fingerprint) return null;
    return open;
  }

  /** True while the file is the size and age it had when the open turn was read, and not yet quiet. */
  private async isUnchanged(file: string, open: OpenTurn): Promise<boolean> {
    const stat = await fs.stat(file);
    return stat.size === open.size && Math.floor(stat.mtimeMs) === open.mtimeMs && !this.isQuiet(open.mtimeMs);
  }

  private rememberOpenTurn(file: string, read: WholeTurnsRead, wholeTurnRead: boolean): void {
    const { chunk } = read;
    if (wholeTurnRead && read.openAtStart && !read.oversized) {
      this.openTurns.set(file, { offset: chunk.startOffset, fingerprint: chunk.startFingerprint, size: chunk.size, mtimeMs: chunk.mtimeMs });
    } else {
      this.openTurns.delete(file);
    }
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

/**
 * Number of leading lines that still belong to a skipped turn: through its
 * `prompt.completed`, or up to the next turn's `turn.prompt`. Null when every
 * line does.
 */
function skippedTurnEnd(lines: readonly JsonlLine[]): number | null {
  for (let index = 0; index < lines.length; index++) {
    const type = mainAgentRecordType(lines[index].line);
    if (type === 'prompt.completed') return index + 1;
    if (type === 'turn.prompt') return index;
  }
  return null;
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

/**
 * The session directories the live `KimiSource` reads: each `session_<id>` folder under a `sessions/wd_<hash>` folder.
 * A missing store has none; any other listing failure propagates to the root scan.
 */
async function listStoreSessionDirs(home: string): Promise<string[]> {
  const root = path.join(home, 'sessions');
  const workspaces = await readDirOrEmpty(root);
  const dirs: string[] = [];
  for (const workspace of workspaces) {
    if (!workspace.isDirectory() || !workspace.name.startsWith('wd_')) continue;
    const workspaceDir = path.join(root, workspace.name);
    for (const session of await readDirOrEmpty(workspaceDir)) {
      if (session.isDirectory() && session.name.startsWith('session_')) dirs.push(path.resolve(workspaceDir, session.name));
    }
  }
  return dirs;
}

async function readDirOrEmpty(dir: string): Promise<Dirent[]> {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch (error: unknown) {
    // degradation-audit: optional-capability - a store or workspace folder that does not exist
    // (or vanished mid-scan) holds no sessions; every other failure is rethrown to the root scan.
    if (isMissingPath(error)) return [];
    throw error;
  }
}

function isMissingPath(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isFile();
  } catch {
    // degradation-audit: optional-capability - an indexed session without a readable wire log has nothing to import.
    return false;
  }
}
