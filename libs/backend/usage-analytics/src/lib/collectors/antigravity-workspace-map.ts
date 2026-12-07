import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const SUMMARIES_DB = 'conversation_summaries.db';
const HISTORY_FILE = 'history.jsonl';

const summaryRowSchema = z.object({ id: z.string().min(1), uris: z.string() });
const workspaceUrisSchema = z.array(z.string());
const historyEntrySchema = z.object({ conversationId: z.string().min(1), workspace: z.string() }).passthrough();

interface Database { prepare(sql: string): { all(): unknown[] }; close(): void }
type DatabaseCtor = new (file: string, options: { readonly: boolean; fileMustExist: boolean }) => Database;

/**
 * Maps an Antigravity conversation id to the workspace it ran in.
 *
 * `conversation_summaries.db` (`workspace_uris`, a JSON array of `file:` URIs) is
 * the authority; `history.jsonl` `{conversationId, workspace}` fills conversations
 * the database does not list and is the whole map when the database is absent.
 * The map is rebuilt only when either file's mtime or size changes, so one
 * reconciliation pass over many transcripts reads each file once.
 */
export class AntigravityWorkspaceMap {
  private cacheKey: string | null = null;
  private workspaces = new Map<string, string>();

  constructor(private readonly home: string) {}

  /** Absolute workspace path, or null when neither source names one. Throws when the database exists but cannot be read. */
  async workspaceOf(conversationId: string): Promise<string | null> {
    await this.refresh();
    return this.workspaces.get(conversationId) ?? null;
  }

  private async refresh(): Promise<void> {
    const dbFile = path.join(this.home, SUMMARIES_DB);
    const historyFile = path.join(this.home, HISTORY_FILE);
    const [dbStat, historyStat] = await Promise.all([statIfPresent(dbFile), statIfPresent(historyFile)]);
    const key = `${stamp(dbStat)}|${stamp(historyStat)}`;
    if (key === this.cacheKey) return;
    const workspaces = dbStat ? readSummaries(dbFile) : new Map<string, string>();
    if (historyStat) {
      for (const [id, workspace] of await readHistory(historyFile)) {
        if (!workspaces.has(id)) workspaces.set(id, workspace);
      }
    }
    this.workspaces = workspaces;
    this.cacheKey = key;
  }
}

/** Reads every summary row; a locked or driver-less database throws so the reconciler records an error and retries. */
function readSummaries(file: string): Map<string, string> {
  // Lazy load keeps other hosts usable if their native module is unavailable (as `opencode.source.ts`).
  const Driver = require('better-sqlite3') as DatabaseCtor;
  const db = new Driver(file, { readonly: true, fileMustExist: true });
  try {
    const rows = db.prepare('SELECT conversation_id AS id, workspace_uris AS uris FROM conversation_summaries').all();
    const workspaces = new Map<string, string>();
    for (const raw of rows) {
      const row = summaryRowSchema.safeParse(raw);
      if (!row.success) continue;
      const workspace = firstWorkspace(row.data.uris);
      if (workspace) workspaces.set(row.data.id, workspace);
    }
    return workspaces;
  } finally {
    db.close();
  }
}

/** Later history entries win, matching the order Antigravity appends them. */
async function readHistory(file: string): Promise<Map<string, string>> {
  const workspaces = new Map<string, string>();
  for (const line of (await fs.readFile(file, 'utf8')).split('\n')) {
    if (line.trim().length === 0) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      // degradation-audit: reported - an unreadable history line maps no conversation; its steps are skipped and counted.
      continue;
    }
    const entry = historyEntrySchema.safeParse(value);
    const workspace = entry.success ? toWorkspacePath(entry.data.workspace) : null;
    if (entry.success && workspace) workspaces.set(entry.data.conversationId, workspace);
  }
  return workspaces;
}

function firstWorkspace(uris: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(uris);
  } catch {
    // degradation-audit: reported - a conversation without parseable workspace URIs is skipped and counted by the collector.
    return null;
  }
  const parsed = workspaceUrisSchema.safeParse(value);
  if (!parsed.success) return null;
  for (const uri of parsed.data) {
    const workspace = toWorkspacePath(uri);
    if (workspace) return workspace;
  }
  return null;
}

/** Accepts a `file:` URI or an absolute path; anything else is no workspace. */
function toWorkspacePath(value: string): string | null {
  if (value.startsWith('file:')) {
    try {
      return fileURLToPath(value);
    } catch {
      // degradation-audit: reported - a non-local file URI has no workspace on this machine; the collector skips and counts it.
      return null;
    }
  }
  return value.length > 0 && path.isAbsolute(value) ? value : null;
}

function stamp(stat: { mtimeMs: number; size: number } | null): string {
  return stat ? `${stat.mtimeMs}:${stat.size}` : '-';
}

async function statIfPresent(file: string): Promise<{ mtimeMs: number; size: number } | null> {
  try {
    const stat = await fs.stat(file);
    return stat.isFile() ? { mtimeMs: stat.mtimeMs, size: stat.size } : null;
  } catch (error: unknown) {
    // degradation-audit: optional-capability - an absent map file means the other source (or none) supplies workspaces.
    if (isMissing(error)) return null;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}
