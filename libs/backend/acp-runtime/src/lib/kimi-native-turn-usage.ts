import { lstat, open, opendir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseKimiWireUsage, type ProviderUsage } from '@ptah-extension/provider-session-contracts';

const MAX_WORKSPACES = 512;
const MAX_HEADER_BYTES = 4096;
const MAX_TURN_BYTES = 4 * 1024 * 1024;
/**
 * Kimi answers `session/prompt` before its wire writer has flushed the
 * turn's last records (`usage.record`, `turn.ended`, `prompt.completed` are
 * written about 10 ms apart, and the session directory itself is created by
 * the first prompt). The reader polls the append for this long.
 */
export const KIMI_WIRE_SETTLE_MS = 2000;
const KIMI_WIRE_POLL_MS = 50;

export interface KimiWireCursor {
  readonly root: string;
  readonly sessionId: string;
  /** Absent when the session had no wire log yet; it is located after the turn. */
  readonly file?: string;
  readonly offset: number;
  readonly device?: number;
  readonly inode?: number;
}

/** Why no native usage was taken. `pending` reasons may still settle. */
export type KimiWireMiss =
  | 'aborted'
  | 'wire-not-found'
  | 'no-append'
  | 'partial-line'
  | 'turn-incomplete'
  | 'turn-failed'
  | 'file-replaced'
  | 'oversized'
  | 'ambiguous'
  | 'model-mismatch'
  | 'unreadable';

type KimiWireTurnError = NonNullable<
  Awaited<ReturnType<typeof parseKimiWireUsage>>['turnError']
>;

export type KimiNativeTurnUsage =
  | { readonly usage: ProviderUsage; readonly reason?: undefined }
  | {
      readonly usage?: undefined;
      readonly reason: KimiWireMiss;
      /** The provider error a `turn-failed` turn carried, when it carried one. */
      readonly error?: KimiWireTurnError;
    };

const PENDING: ReadonlySet<KimiWireMiss> = new Set([
  'wire-not-found',
  'no-append',
  'partial-line',
  'turn-incomplete',
]);

const miss = (reason: KimiWireMiss): KimiNativeTurnUsage => ({ reason });

/**
 * Kimi keeps a session under `sessions/wd_<slug>_<hash>/<sessionId>`. The
 * hash is over Kimi's own spelling of the working directory (drive-letter
 * case, separators), so the session id, which is unique, selects the
 * directory instead.
 */
async function findWireFile(root: string, sessionId: string, signal: AbortSignal): Promise<string | undefined> {
  const entries = await opendir(root);
  let scanned = 0;
  for await (const entry of entries) {
    if (++scanned > MAX_WORKSPACES || signal.aborted) return undefined;
    if (!entry.isDirectory() || !entry.name.startsWith('wd_')) continue;
    const file = join(root, entry.name, sessionId, 'agents', 'main', 'wire.jsonl');
    const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (stat) return file;
  }
  return undefined;
}

/** Capture the append boundary before dispatching the ACP prompt. */
export async function captureKimiWireCursor(
  sessionId: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  signal: AbortSignal,
): Promise<KimiWireCursor | undefined> {
  if (!/^session_[a-zA-Z0-9_-]+$/.test(sessionId) || !isAbsolute(cwd) || signal.aborted) return;
  const home = env['KIMI_CODE_HOME'] || join(homedir(), '.kimi-code');
  const root = resolve(cwd, home, 'sessions');
  try {
    const file = await findWireFile(root, sessionId, signal).catch((error: NodeJS.ErrnoException) => {
      // No sessions directory yet: Kimi creates it with the first prompt.
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (signal.aborted) return;
    if (!file) return { root, sessionId, offset: 0 };
    const stat = await lstat(file);
    if (!stat.isFile()) return;
    return { root, sessionId, file, offset: stat.size, device: stat.dev, inode: stat.ino };
  } catch {
    // degradation-audit: optional-capability — absent or unreadable wire
    // evidence leaves turn usage unavailable while ACP continues normally.
    return undefined;
  }
}

async function readOnce(
  cursor: KimiWireCursor,
  selectedModel: string | undefined,
  signal: AbortSignal,
): Promise<KimiNativeTurnUsage> {
  const path = cursor.file ?? await findWireFile(cursor.root, cursor.sessionId, signal).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    },
  );
  if (signal.aborted) return miss('aborted');
  if (!path) return miss('wire-not-found');
  const linkStat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (!linkStat) return miss('wire-not-found');
  if (!linkStat.isFile()) return miss('unreadable');
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() ||
        (cursor.inode !== undefined && (stat.ino !== cursor.inode || stat.dev !== cursor.device))) {
      return miss('file-replaced');
    }
    const length = stat.size - cursor.offset;
    if (length < 0) return miss('file-replaced');
    if (length === 0) return miss('no-append');
    if (length > MAX_TURN_BYTES) return miss('oversized');
    if (signal.aborted) return miss('aborted');

    // A partial line at either boundary makes the append ambiguous.
    const start = Math.max(0, cursor.offset - 1);
    const appended = Buffer.alloc(stat.size - start);
    const { bytesRead } = await file.read(appended, 0, appended.length, start);
    if (bytesRead !== appended.length || appended[appended.length - 1] !== 10) return miss('partial-line');
    if (cursor.offset > 0 && appended[0] !== 10) return miss('ambiguous');
    const lines = appended.subarray(cursor.offset > 0 ? 1 : 0).toString('utf8').trimEnd().split('\n');
    if (cursor.offset > 0) {
      const header = Buffer.alloc(Math.min(cursor.offset, MAX_HEADER_BYTES));
      const { bytesRead: headerBytes } = await file.read(header, 0, header.length, 0);
      const newline = header.subarray(0, headerBytes).indexOf(10);
      if (newline < 0) return miss('unreadable');
      lines.unshift(header.subarray(0, newline).toString('utf8'));
    }

    // An append can open with the previous prompt's late terminal records.
    const parsed = await parseKimiWireUsage(lines, signal, cursor.offset > 0);
    if (signal.aborted) return miss('aborted');
    if (parsed.prompts > 1 || parsed.facts.length > 1) return miss('ambiguous');
    const [usage] = parsed.facts;
    // A failed turn (quota, provider error) records no usage; its error is
    // terminal, so it never joins the PENDING poll.
    if (!usage && parsed.turnError) {
      return { reason: 'turn-failed', error: parsed.turnError };
    }
    // The turn's terminal records may not be flushed yet.
    if (parsed.prompts === 0 || parsed.partial || parsed.malformed || !usage) return miss('turn-incomplete');
    if (selectedModel && selectedModel !== usage.modelId) return miss('model-mismatch');
    return {
      usage: {
        model: usage.modelId,
        inputTokens: usage.inputUncachedTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        outputTokens: usage.outputTokens,
      },
    };
  } finally {
    await file.close();
  }
}

/**
 * Read only bytes appended by this prompt, plus the wire protocol header.
 * Polls for up to `settleMs` while the append is still incomplete.
 */
export async function readKimiNativeTurnUsage(
  cursor: KimiWireCursor,
  selectedModel: string | undefined,
  signal: AbortSignal,
  settleMs = KIMI_WIRE_SETTLE_MS,
): Promise<KimiNativeTurnUsage> {
  const deadline = Date.now() + settleMs;
  try {
    for (;;) {
      if (signal.aborted) return miss('aborted');
      const outcome = await readOnce(cursor, selectedModel, signal);
      if (outcome.usage || !PENDING.has(outcome.reason) || Date.now() >= deadline) return outcome;
      await delay(KIMI_WIRE_POLL_MS, undefined, { signal });
    }
  } catch {
    // degradation-audit: reported — local wire I/O, parsing failure or an
    // abort during the poll; the caller logs the returned reason.
    return miss(signal.aborted ? 'aborted' : 'unreadable');
  }
}
