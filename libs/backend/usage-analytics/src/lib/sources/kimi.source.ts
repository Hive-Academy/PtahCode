import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { z } from 'zod';
import type { UsageContribution, UsageSource, UsageSourceResult } from '../usage-source.types';
import { FileFactsCache, inRange, workspaceMatches, type ParsedFile } from './file-facts';

const SOURCE_ID = 'kimi-cli';
const MAX_FILES = 10_000;
const MAX_METADATA_BYTES = 64 * 1024 * 1024;
const nonempty = z.string().refine((value) => value.trim().length > 0);
const absolutePath = nonempty.refine(path.isAbsolute);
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
const stateRecord = z.object({ version: z.literal(2), cwd: absolutePath, id: nonempty });
const indexRecord = z.object({ sessionId: nonempty, sessionDir: absolutePath, workDir: absolutePath });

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
  // record as malformed and marks the Kimi source partial.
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

async function readSessionIndex(home: string, signal?: AbortSignal) {
  const file = path.join(home, 'session_index.jsonl');
  const byDirectory = new Map<string, z.infer<typeof indexRecord> | null>();
  if (signal?.aborted) return byDirectory;
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > MAX_METADATA_BYTES) return byDirectory;
    const input = createReadStream(file, { encoding: 'utf8', signal, end: MAX_METADATA_BYTES - 1 });
    const reader = readline.createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const line of reader) {
        if (signal?.aborted) break;
        const parsed = indexRecord.safeParse(parseJson(line));
        if (!parsed.success) continue;
        const entry = parsed.data;
        const directory = path.resolve(entry.sessionDir);
        const previous = byDirectory.get(directory);
        if (previous === null || (previous && (previous.sessionId !== entry.sessionId || previous.workDir !== entry.workDir))) {
          byDirectory.set(directory, null);
        } else {
          byDirectory.set(directory, entry);
        }
      }
    } finally {
      reader.close();
      input.destroy();
    }
  } catch {
    byDirectory.clear();
  }
  return byDirectory;
}

export class KimiSource implements UsageSource {
  private readonly cache = new FileFactsCache();

  constructor(private readonly home = path.join(os.homedir(), '.kimi-code')) {}

  async read(workspacePath: string, since: number, until: number, signal?: AbortSignal): Promise<UsageSourceResult> {
    if (signal?.aborted) {
      return { contributions: [], status: { sourceId: SOURCE_ID, status: 'partial', reason: 'time-budget' } };
    }
    const root = path.join(this.home, 'sessions');
    let workspaces;
    try {
      workspaces = await fs.readdir(root, { withFileTypes: true });
    } catch {
      return { contributions: [], status: { sourceId: SOURCE_ID, status: 'unavailable', reason: 'Kimi session store unavailable' } };
    }

    const contributions: UsageContribution[] = [];
    let sessionIndex: Awaited<ReturnType<typeof readSessionIndex>> | undefined;
    let malformedRecords = 0;
    let scannedFiles = 0;
    let visitedSessions = 0;
    let partial = false;

    workspacesLoop: for (const workspace of workspaces) {
      if (signal?.aborted) break;
      if (!workspace.isDirectory() || !workspace.name.startsWith('wd_')) continue;
      const workspaceDir = path.join(root, workspace.name);
      let sessions;
      try {
        sessions = await fs.readdir(workspaceDir, { withFileTypes: true });
      } catch {
        partial = true;
        continue;
      }

      for (const sessionEntry of sessions) {
        if (signal?.aborted) break workspacesLoop;
        if (!sessionEntry.isDirectory() || !sessionEntry.name.startsWith('session_')) continue;
        if (visitedSessions >= MAX_FILES) {
          partial = true;
          break workspacesLoop;
        }
        visitedSessions++;
        const directoryId = sessionEntry.name;
        const sessionDir = path.resolve(workspaceDir, directoryId);
        const file = path.join(sessionDir, 'agents', 'main', 'wire.jsonl');

        let state: unknown;
        let hasState = false;
        try {
          const statePath = path.join(sessionDir, 'state.json');
          const stat = await fs.stat(statePath);
          if (stat.size > MAX_METADATA_BYTES) {
            partial = true;
          } else {
            const chunks: Buffer[] = [];
            // Limit the actual read even if the file grows after stat.
            const stream = createReadStream(statePath, { end: MAX_METADATA_BYTES, signal });
            for await (const chunk of stream) chunks.push(chunk);
            const content = Buffer.concat(chunks);
            if (content.length > MAX_METADATA_BYTES) {
              partial = true;
            } else {
              hasState = true;
              state = parseJson(content.toString('utf8'));
            }
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') partial = true;
        }
        const parsedState = stateRecord.safeParse(state);
        if (typeof state === 'object' && state !== null && 'version' in state && state.version !== 2) {
          partial = true;
          malformedRecords++;
          continue;
        }
        let session = parsedState.success && parsedState.data.id === directoryId
          ? { id: parsedState.data.id, cwd: parsedState.data.cwd }
          : undefined;
        if (!session) {
          if (hasState) malformedRecords++;
          sessionIndex ??= await readSessionIndex(this.home, signal);
          const entry = sessionIndex.get(sessionDir);
          if (entry?.sessionId === directoryId) {
            session = { id: entry.sessionId, cwd: entry.workDir };
          }
        }
        if (!session) {
          partial = true;
          continue;
        }
        if (!workspaceMatches(session.cwd, workspacePath)) continue;

        try {
          const parsed = await this.cache.read(file, (lines) => this.parse(lines, signal), signal);
          scannedFiles++;
          malformedRecords += parsed.malformed;
          partial ||= parsed.partial;
          for (const fact of inRange(parsed.facts, since, until)) {
            contributions.push({
              ...fact,
              key: JSON.stringify([session.id, 'main', fact.key, fact.modelId]),
              sessionId: session.id,
              workspaceRoot: session.cwd,
            });
          }
        } catch {
          partial = true;
        }
      }
    }

    partial ||= signal?.aborted === true || malformedRecords > 0;
    return {
      contributions,
      status: {
        sourceId: SOURCE_ID,
        status: partial ? 'partial' : 'complete',
        scannedFiles,
        malformedRecords,
        ...(partial ? { reason: signal?.aborted ? 'time-budget' : 'Some Kimi session records were incomplete or unsupported' } : {}),
      },
    };
  }

  private async parse(lines: AsyncIterable<string>, signal?: AbortSignal): Promise<ParsedFile> {
    const facts: UsageContribution[] = [];
    let malformed = 0;
    let partial = false;
    let hasMetadata = false;
    let active: Turn | undefined;
    let uncertainBoundary = false;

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
            sourceId: SOURCE_ID,
            providerId: SOURCE_ID,
            modelId,
            timestampMs,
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
          return { facts: [], malformed: malformed + 1, partial: true };
        }
        hasMetadata = true;
        continue;
      }
      if (record.agentId !== undefined && record.agentId !== 'main') continue;

      switch (record.type) {
        case 'metadata':
          return { facts: [], malformed: malformed + 1, partial: true };
        case 'turn.prompt': {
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
    return { facts, malformed, partial: partial || !hasMetadata };
  }
}
