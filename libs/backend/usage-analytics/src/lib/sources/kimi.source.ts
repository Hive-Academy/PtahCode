import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { z } from 'zod';
import { parseKimiWireUsage } from '@ptah-extension/provider-session-contracts';
import type { UsageContribution, UsageSource, UsageSourceResult } from '../usage-source.types';
import { FileFactsCache, inRange, workspaceMatches } from './file-facts';

const SOURCE_ID = 'kimi-cli';
const MAX_FILES = 10_000;
const MAX_METADATA_BYTES = 64 * 1024 * 1024;
const nonempty = z.string().refine((value) => value.trim().length > 0);
const absolutePath = nonempty.refine(path.isAbsolute);
const stateRecord = z.object({ version: z.literal(2), cwd: absolutePath, id: nonempty });
const indexRecord = z.object({ sessionId: nonempty, sessionDir: absolutePath, workDir: absolutePath });

function parseJson(text: string): unknown {
  // degradation-audit: reported - undefined fails the caller's schema parse, which counts the
  // record as malformed and marks the Kimi source partial.
  try { return JSON.parse(text); } catch { return undefined; }
}

async function readSessionIndex(home: string, signal?: AbortSignal) {
  const file = path.join(home, 'session_index.jsonl');
  const byDirectory = new Map<string, z.infer<typeof indexRecord> | null>();
  if (signal?.aborted) return { partial: true };
  let partial = false;
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > MAX_METADATA_BYTES) return { partial: true };
    const input = createReadStream(file, { encoding: 'utf8', signal, end: MAX_METADATA_BYTES - 1 });
    const reader = readline.createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const line of reader) {
        if (signal?.aborted) break;
        const parsed = indexRecord.safeParse(parseJson(line));
        if (!parsed.success) {
          partial = true;
          continue;
        }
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
    // degradation-audit: reported - an unreadable index marks the source partial; validated state files still contribute.
    return { partial: true };
  }
  return { byDirectory, partial };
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
      // degradation-audit: reported - a failed session-store listing returns unavailable status.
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
        // degradation-audit: reported - an unreadable workspace marks the source partial.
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
          // degradation-audit: reported - read errors mark the source partial; missing state uses the index fallback.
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
          const entry = sessionIndex.byDirectory?.get(sessionDir);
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
          const parsed = await this.cache.read(file, async (lines) => {
            const parsed = await parseKimiWireUsage(lines, signal);
            return {
              ...parsed,
              facts: parsed.facts.map((fact) => ({ ...fact, sourceId: SOURCE_ID, providerId: SOURCE_ID })),
            };
          }, signal);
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
          // degradation-audit: reported - a failed wire read marks the source partial.
          partial = true;
        }
      }
    }

    const partialIndex = sessionIndex?.partial === true;
    partial ||= signal?.aborted === true || malformedRecords > 0 || partialIndex;
    const reason = signal?.aborted ? 'time-budget' : partialIndex
      ? 'Kimi session index was unreadable or incomplete' : 'Some Kimi session records were incomplete or unsupported';
    return {
      contributions,
      status: {
        sourceId: SOURCE_ID,
        status: partial ? 'partial' : 'complete',
        scannedFiles,
        malformedRecords,
        ...(partial ? { reason } : {}),
      },
    };
  }
}
