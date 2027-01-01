import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';
import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { z } from 'zod';
import { isUsageSentinelModelId } from '@ptah-extension/shared';
import type {
  UsageSource,
  UsageSourceResult,
  UsageContribution,
} from '../usage-source.types';
import {
  providerRouteFingerprint,
  type CodexImportRoot,
  type CodexRootListing,
} from '@ptah-extension/auth-providers-tokens';
import type { ReconciliationSources } from '../usage-reconciliation.types';
import {
  FileFactsCache,
  fileVersionKey,
  inRange,
  workspaceMatches,
  type ParsedFile,
} from './file-facts';

const usage = z
  .object({
    input_tokens: z.number().int().nonnegative().default(0),
    cached_input_tokens: z.number().int().nonnegative().default(0),
    cache_write_input_tokens: z.number().int().nonnegative().catch(0),
    output_tokens: z.number().int().nonnegative().default(0),
  })
  .passthrough();
/** Cumulative counters. Writes are left out: the same gross input cannot hold new tokens. */
const totalsSchema = z.object({
  input_tokens: z.number().nonnegative(),
  cached_input_tokens: z.number().nonnegative().default(0),
  output_tokens: z.number().nonnegative(),
});
const lineSchema = z
  .object({
    timestamp: z.string().optional(),
    type: z.string(),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();
const payloadSchema = z
  .object({
    type: z.string().optional(),
    info: z
      .object({
        last_token_usage: z
          .record(z.string(), z.unknown())
          .refine((last) => 'input_tokens' in last || 'output_tokens' in last)
          .pipe(usage)
          .optional(),
        total_token_usage: z.unknown().optional(),
      })
      .optional(),
    model: z.string().nullish(),
    cwd: z.string().optional(),
  })
  .passthrough();
const rolloutThread =
  /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/;
const sessionMeta = z.object({ id: z.string().min(1) });
const modelContext = z.object({ model: z.string().optional() });
/** Bounds one model lookup, so large rollouts cannot use up the time budget of the summary. */
const MODEL_HEAD_BYTES = 256 * 1024;
const MAX_CACHED_LEDGER_MODELS = 20_000;
/** These mirror `unreadableChange` in the rollout collector (`codex-rollout-usage.reader.ts`). */
const RECORD_HEAD_BYTES = 1024;
/** The first top-level `type`, after scalar fields only. */
const RECORD_TYPE_RE =
  /^\s*\{(?:\s*"[^"\\]+"\s*:\s*(?:"(?:[^"\\]|\\.)*"|[-+\d.eE]+|true|false|null)\s*,)*?\s*"type"\s*:\s*"([^"\\]*)"/;
/** An unescaped model record, for example one appended to a torn line. */
const MODEL_RECORD_RE = /"type"\s*:\s*"(?:turn_context|session_meta)"/;

/** Whether an unreadable line can hide a model change, so the earlier model must not carry over. */
function withdrawsModel(line: string): boolean {
  if (!line.trim()) return false;
  return (
    !RECORD_TYPE_RE.test(line.slice(0, RECORD_HEAD_BYTES)) ||
    MODEL_RECORD_RE.test(line)
  );
}

const importRootSchema = z
  .object({
    root: z.string().refine((root) => path.isAbsolute(root)),
    homePath: z
      .string()
      .refine((home) => path.isAbsolute(home))
      .optional(),
    accountRef: z.string().min(1).max(128),
    routeFingerprint: z.string().regex(/^[0-9a-f]*$/u),
  })
  .refine(
    ({ homePath, routeFingerprint }) =>
      homePath === undefined || routeFingerprint.length > 0,
  );

export function normalizeCodexImportRoot(
  value: unknown,
): CodexImportRoot | undefined {
  const candidate =
    typeof value === 'string'
      ? {
          root: path.resolve(value),
          accountRef: 'ambient',
          routeFingerprint: '',
        }
      : value;
  const parsed = importRootSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

function inside(parent: string, child: string): boolean {
  return (
    child !== parent &&
    child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep)
  );
}

/** The physical identity of a home, so a replacement directory at the same path is refused. */
export async function codexHomeFingerprint(home: string): Promise<string> {
  const { dev, ino, birthtimeNs } = await fs.stat(home, { bigint: true });
  return providerRouteFingerprint({
    volumeId: String(dev),
    fileId: String(ino),
    birthtimeNs: String(birthtimeNs),
  });
}

/**
 * A host may send the resolved target. Check the sessions entry itself even then.
 *
 * With a route fingerprint, the home must still be the same directory. A path and a containment
 * check cannot see a replacement home at the same path, and reading it would attribute its threads
 * to the account that owned the path before.
 */
export async function resolveCodexSessions(
  homePath: string,
  sessionsPath: string,
  routeFingerprint?: string,
) {
  const home = await fs.realpath(homePath);
  if (
    routeFingerprint &&
    (await codexHomeFingerprint(home)) !== routeFingerprint
  ) {
    throw new Error('Codex home identity changed');
  }
  const sessions = path.join(home, 'sessions');
  const root = await fs.realpath(sessions);
  if (
    !inside(home, root) ||
    (sessionsPath !== sessions && (await fs.realpath(sessionsPath)) !== root)
  ) {
    throw new Error('Codex sessions boundary changed');
  }
  return { home, root };
}

function usableModel(model: unknown): model is string {
  return (
    typeof model === 'string' &&
    model !== '' &&
    model !== 'unknown' &&
    !isUsageSentinelModelId(model)
  );
}

class SessionsBoundaryError extends Error {}

/** One path that resolves out of its sessions root. The root stays valid; this path never is. */
class RolloutEscapeError extends Error {}

/** True only for a path that disappeared between its enumeration and its check. */
function vanished(error: unknown): boolean {
  return (
    !(error instanceof SessionsBoundaryError) &&
    !(error instanceof RolloutEscapeError) &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

async function checkedPath(
  entry: CodexImportRoot,
  candidate: string,
): Promise<string> {
  if (!entry.homePath) return candidate;
  // A missing sessions boundary invalidates the root. A missing date folder is normal.
  // Rethrow as the boundary error rather than returning a sentinel: the caller
  // drops the root and marks the cycle incomplete, so the failure is never lost.
  const current = await resolveCodexSessions(
    entry.homePath,
    entry.root,
    entry.routeFingerprint,
  ).catch(() => {
    throw new SessionsBoundaryError();
  });
  if (current.root !== entry.root) throw new SessionsBoundaryError();
  if (candidate === entry.root) return entry.root;
  const resolved = await fs.realpath(candidate);
  if (!inside(entry.root, resolved))
    throw new RolloutEscapeError('Codex rollout outside sessions');
  return resolved;
}

function ambientHome(): string {
  return process.env['CODEX_HOME'] || path.join(os.homedir(), '.codex');
}

export function codexModelKey(
  accountRef: string | undefined,
  threadId: string,
): string {
  return JSON.stringify([accountRef ?? 'ambient', threadId]);
}

export class CodexSource implements UsageSource {
  private readonly cache = new FileFactsCache();
  // The host's singleton analytics service owns this cache across requests.
  private readonly ledgerModels = new Map<string, string | null>();
  constructor(
    private readonly homes:
      string | Pick<ReconciliationSources, 'listCodexRoots'> = ambientHome(),
  ) {}

  private async roots(): Promise<CodexRootListing> {
    // Host roots are sessions directories; a string constructor argument is a Codex home.
    const listing =
      typeof this.homes === 'string'
        ? {
            roots: [path.join(this.homes, 'sessions')],
            coverage: 'complete' as const,
          }
        : await this.homes.listCodexRoots();
    let coverage = listing.coverage;
    const roots = new Map<string, CodexImportRoot>();
    for (const value of listing.roots) {
      const entry = normalizeCodexImportRoot(value);
      if (!entry) {
        coverage = 'partial';
        continue;
      }
      try {
        const canonical = entry.homePath
          ? (
              await resolveCodexSessions(
                entry.homePath,
                entry.root,
                entry.routeFingerprint,
              )
            ).root
          : await fs
              .realpath(entry.root)
              .catch(() => path.normalize(entry.root));
        if (!roots.has(canonical))
          roots.set(canonical, { ...entry, root: canonical });
      } catch {
        coverage = 'partial';
      }
    }
    return { roots: [...roots.values()], coverage };
  }

  private async defaultModelHome() {
    const { roots } = await this.roots();
    if (roots.some((root) => root.homePath)) {
      // degradation-audit: optional-capability — a host may have only named accounts and no
      // ambient home at all, so an unresolvable ambient path is normal here and the next line
      // falls back to the root that already claims the ambient reference. Reporting partial
      // coverage would mark every named-only host incomplete for a home it never had, which is
      // the false-partial defect the sessions-root fix removed. This choice only picks which
      // root supplies a model name; it never changes a token or cost total.
      const ambient = await fs.realpath(ambientHome()).catch(() => undefined);
      const match = ambient && roots.find((root) => root.homePath === ambient);
      if (match) return match;
    }
    return roots.find((root) => root.accountRef === 'ambient');
  }

  async readAccountModels(
    threads: ReadonlyMap<string, ReadonlySet<string>>,
    signal: AbortSignal,
    onUnavailable?: (accountRef?: string) => void,
  ) {
    const models = new Map<string, string | null>();
    const { roots, coverage } = await this.roots();
    if (coverage === 'partial') {
      const available = new Set(roots.map((root) => root.accountRef));
      const omitted = [...threads.keys()].filter((ref) => !available.has(ref));
      if (!omitted.length) onUnavailable?.();
      for (const ref of omitted) onUnavailable?.(ref);
    }
    for (const home of roots) {
      if (signal.aborted) break;
      const ids = threads.get(home.accountRef);
      if (!ids) continue;
      let evidence: ReadonlyMap<string, string | null>;
      try {
        evidence = await this.readLedgerModels(ids, signal, home);
      } catch {
        if (signal.aborted) break;
        onUnavailable?.(home.accountRef);
        continue;
      }
      for (const [id, model] of evidence) {
        const key = codexModelKey(home.accountRef, id);
        models.set(
          key,
          models.has(key) && models.get(key) !== model ? null : model,
        );
      }
    }
    return models;
  }

  /** The ledger already scoped these native IDs. This lookup only supplies model evidence. */
  async readLedgerModels(
    threadIds: ReadonlySet<string>,
    signal: AbortSignal,
    home?: CodexImportRoot,
  ): Promise<ReadonlyMap<string, string | null>> {
    const models = new Map<string, string | null>();
    const resolved = home ?? (await this.defaultModelHome());
    if (!resolved) return models;
    const root = resolved.homePath
      ? (
          await resolveCodexSessions(
            resolved.homePath,
            resolved.root,
            resolved.routeFingerprint,
          )
        ).root
      : resolved.root;
    const entry = { ...resolved, root };
    if (signal.aborted || !threadIds.size) return models;

    for await (const folder of rolloutFolders(entry, signal)) {
      let names: Awaited<ReturnType<typeof readRolloutDirectory>>;
      try {
        names = await readRolloutDirectory(await checkedPath(entry, folder));
      } catch (error) {
        // A day folder can vanish between its enumeration and this check. That drops one folder,
        // not the whole account. Every other failure, a changed sessions boundary and an escaped
        // path included, still invalidates every thread of this home.
        if (!vanished(error)) throw error;
        continue;
      }
      for (const name of names) {
        if (signal.aborted) return models;
        const threadId = rolloutThread.exec(name.name)?.[1];
        if (!threadId || !threadIds.has(threadId) || !name.isFile()) continue;
        try {
          // The path check belongs inside this block: one unreadable rollout must not discard the
          // model evidence that other threads of the same account already produced.
          const file = await checkedPath(entry, path.join(folder, name.name));
          const model = await this.rolloutModel(file, threadId, signal);
          if (model === undefined) continue;
          models.set(
            threadId,
            !models.has(threadId) || models.get(threadId) === model
              ? model
              : null,
          );
        } catch (error) {
          // The recovery below covers the churn of a live rollout store only. A changed sessions
          // boundary and a path that escapes it still fail the whole home closed.
          if (
            error instanceof SessionsBoundaryError ||
            error instanceof RolloutEscapeError
          )
            throw error;
          if (signal.aborted) return models;
          // A rollout can disappear or be unreadable while Codex is writing it.
        }
      }
    }
    return models;
  }

  private async rolloutModel(
    file: string,
    threadId: string,
    signal: AbortSignal,
  ) {
    // A resumed thread can append a model switch to a previously verified file.
    const stat = await fs.stat(file);
    const key = `${threadId}\0${fileVersionKey(file, stat)}`;
    const cached = this.ledgerModels.get(key);
    if (cached !== undefined) return cached;
    const model = await readRolloutModel(file, threadId, signal, stat.size);
    if (model === undefined || signal.aborted) return model;
    if (this.ledgerModels.size >= MAX_CACHED_LEDGER_MODELS) {
      const oldest = this.ledgerModels.keys().next().value;
      if (oldest !== undefined) this.ledgerModels.delete(oldest);
    }
    this.ledgerModels.set(key, model);
    return model;
  }

  async read(
    workspacePath: string,
    since: number,
    until: number,
    signal?: AbortSignal,
  ): Promise<UsageSourceResult> {
    const facts: UsageContribution[] = [];
    let malformed = 0;
    let scannedFiles = 0;
    let available = false;
    const { roots, coverage } = await this.roots();
    let partial = coverage === 'partial';
    for (const home of roots) {
      if (signal?.aborted || scannedFiles >= 10_000) {
        partial = true;
        break;
      }
      const root = home.root;
      try {
        await fs.access(root);
      } catch (error) {
        // A named account without sessions yet is not a partial read.
        if (home.homePath || (error as NodeJS.ErrnoException).code !== 'ENOENT')
          partial = true;
        continue;
      }
      available = true;
      const result = await this.scan(
        home,
        workspacePath,
        since,
        until,
        10_000 - scannedFiles,
        signal,
      );
      for (const fact of result.facts) facts.push(fact);
      malformed += result.malformed;
      scannedFiles += result.scannedFiles;
      partial ||= result.partial;
    }
    if (!available && !partial && !signal?.aborted) {
      return {
        contributions: [],
        status: {
          sourceId: 'codex',
          status: 'unavailable',
          reason: 'Codex session store missing',
        },
      };
    }
    return {
      contributions: facts,
      status: {
        sourceId: 'codex',
        status: partial || malformed ? 'partial' : 'complete',
        scannedFiles,
        malformedRecords: malformed,
        ...(partial
          ? {
              reason: signal?.aborted
                ? 'time-budget'
                : 'Some files or workspace metadata were unavailable',
            }
          : {}),
      },
    };
  }

  private async scan(
    home: CodexImportRoot,
    workspacePath: string,
    since: number,
    until: number,
    limit: number,
    signal?: AbortSignal,
  ) {
    const facts: UsageContribution[] = [];
    let malformed = 0;
    let partial = false;
    let scannedFiles = 0;
    const { root, accountRef } = home;
    for (
      let day = Math.floor(since / 86_400_000) * 86_400_000;
      day < until;
      day += 86_400_000
    ) {
      if (signal?.aborted || scannedFiles >= limit) {
        partial = true;
        break;
      }
      const date = new Date(day);
      const folder = path.join(
        root,
        String(date.getUTCFullYear()),
        String(date.getUTCMonth() + 1).padStart(2, '0'),
        String(date.getUTCDate()).padStart(2, '0'),
      );
      let names: string[];
      try {
        names = (await fs.readdir(await checkedPath(home, folder))).filter(
          (n) => /^rollout-.*\.jsonl$/.test(n),
        );
      } catch (error) {
        if (error instanceof SessionsBoundaryError) {
          partial = true;
          break;
        }
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') partial = true;
        continue;
      }
      for (const name of names) {
        if (signal?.aborted) {
          partial = true;
          break;
        }
        if (scannedFiles >= limit) {
          partial = true;
          break;
        }
        try {
          const candidate = path.join(folder, name);
          const file = home.homePath
            ? await checkedPath(home, candidate)
            : await fs.realpath(candidate);
          const relative = path.relative(root, file);
          if (
            !relative ||
            relative === '..' ||
            relative.startsWith(`..${path.sep}`) ||
            path.isAbsolute(relative)
          ) {
            partial = true;
            continue;
          }
          const parsed = await this.cache.read(
            file,
            (lines) => this.parse(lines, file, signal),
            signal,
            MODEL_RECORD_RE,
          );
          scannedFiles++;
          malformed += parsed.malformed;
          partial ||= parsed.partial;
          const dated = inRange(parsed.facts, since, until);
          if (workspacePath && dated.some((f) => !f.workspaceRoot))
            partial = true;
          for (const fact of dated) {
            if (workspaceMatches(fact.workspaceRoot, workspacePath))
              facts.push({ ...fact, accountRef });
          }
        } catch (error) {
          if (error instanceof SessionsBoundaryError)
            return { facts, malformed, partial: true, scannedFiles };
          partial = true;
          malformed++;
        }
      }
    }
    return { facts, malformed, partial, scannedFiles };
  }

  private async parse(
    lines: AsyncIterable<string>,
    file: string,
    signal?: AbortSignal,
  ): Promise<ParsedFile> {
    const facts: UsageContribution[] = [];
    let malformed = 0;
    // Empty while no model is known, as `UsageContribution.modelId` has no null.
    let model = '';
    let cwd: string | undefined;
    let sessionId: string | undefined;
    let totals: z.infer<typeof totalsSchema> | undefined;
    let lastYield = performance.now();
    for await (const line of lines) {
      if (performance.now() - lastYield >= 20) {
        await yieldImmediate();
        lastYield = performance.now();
      }
      if (signal?.aborted) break;
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        malformed++;
        if (withdrawsModel(line)) model = '';
        continue;
      }
      const entry = lineSchema.safeParse(raw);
      if (!entry.success) {
        malformed++;
        if (withdrawsModel(line)) model = '';
        continue;
      }
      const { type } = entry.data;
      if (type === 'turn_context' || type === 'session_meta') {
        // Read before the payload check: a turn whose model is unusable in any way must not
        // keep the model of an earlier turn.
        const named = entry.data.payload?.['model'];
        if (usableModel(named)) model = named;
        else if (type === 'turn_context') model = '';
      }
      const payload = payloadSchema.safeParse(entry.data.payload);
      if (!payload.success) {
        malformed++;
        continue;
      }
      if (type === 'session_meta') {
        cwd = payload.data.cwd ?? cwd;
        const meta = sessionMeta.safeParse(entry.data.payload);
        if (meta.success) sessionId = meta.data.id;
      }
      if (type !== 'event_msg' || payload.data.type !== 'token_count') continue;
      // Codex repeats a snapshot without a new request, for example after a model change.
      const current = totalsSchema.safeParse(
        payload.data.info?.total_token_usage,
      );
      if (
        current.success &&
        JSON.stringify(totals) === JSON.stringify(current.data)
      )
        continue;
      const tokens = payload.data.info?.last_token_usage;
      const timestampMs = Date.parse(entry.data.timestamp ?? '');
      if (
        !tokens ||
        !Number.isFinite(timestampMs) ||
        tokens.cached_input_tokens > tokens.input_tokens
      ) {
        malformed++;
        continue;
      }
      // Clamp writes to the gross input remaining after reads. An inconsistent
      // cache breakdown cannot increase the provider's reported input.
      const remaining = tokens.input_tokens - tokens.cached_input_tokens;
      const writes = Math.min(remaining, tokens.cache_write_input_tokens);
      const eventId = createHash('sha256')
        .update(JSON.stringify([entry.data.timestamp, model, tokens]))
        .digest('hex');
      facts.push({
        key: `${sessionId ?? path.basename(file)}:${eventId}`,
        timestampMs,
        sessionId: sessionId ?? path.basename(file),
        sessionTitle:
          'Session ' + (sessionId ?? path.basename(file)).slice(0, 8),
        providerId: 'openai-codex',
        modelId: model,
        workspaceRoot: cwd,
        inputUncachedTokens: remaining - writes,
        cacheReadTokens: tokens.cached_input_tokens,
        cacheWriteTokens: writes,
        outputTokens: tokens.output_tokens,
        sourceId: 'codex',
        requestCount: 1,
      });
      if (current.success) totals = current.data;
    }
    return { facts, malformed, partial: signal?.aborted ?? false };
  }
}

/** Whether a `token_count` payload counts tokens. Codex also writes it with rate limits alone. */
function countsTokens(payload: Record<string, unknown> | undefined): boolean {
  if (payload?.['type'] !== 'token_count' || !payload['info']) return false;
  const info = payloadSchema.safeParse(payload).data?.info;
  const counters = [
    totalsSchema.safeParse(info?.total_token_usage).data,
    info?.last_token_usage,
  ].filter((value) => value !== undefined);
  // Counters that cannot be read could hold usage.
  return (
    !counters.length ||
    counters.some((value) => value.input_tokens > 0 || value.output_tokens > 0)
  );
}

/**
 * Confirm the ID and the one model of a rollout head without projecting usage events.
 *
 * `null` means the head names a model but does not prove that it covers all usage in it;
 * `undefined` means it holds no evidence for this thread. A model switch after the first
 * `MODEL_HEAD_BYTES` is not seen.
 */
async function readRolloutModel(
  file: string,
  threadId: string,
  signal: AbortSignal,
  size: number,
): Promise<string | null | undefined> {
  const stream = createReadStream(file, {
    encoding: 'utf8',
    end: MODEL_HEAD_BYTES - 1,
    highWaterMark: MODEL_HEAD_BYTES,
    signal,
  });
  let pending = '';
  let verified = false;
  // Any record that cannot be read could be a model switch.
  let unproven = false;
  const models = new Set<string>();
  const accept = (line: string): boolean => {
    if (!line.trim()) return true;
    let raw: unknown;
    // A malformed line withholds the model, so the ledger row stays visible as "Unattributed model".
    try {
      raw = JSON.parse(line);
    } catch {
      unproven = true;
    }
    const entry = lineSchema.safeParse(raw);
    if (!entry.success) {
      unproven = true;
      return true;
    }
    const { type, payload } = entry.data;
    if (type === 'session_meta') {
      const meta = sessionMeta.safeParse(payload);
      if (meta.success && meta.data.id !== threadId) return false;
      verified ||= meta.success;
    }
    if (type === 'session_meta' || type === 'turn_context') {
      const context = modelContext.safeParse(payload);
      const model = context.success ? context.data.model : undefined;
      if (usableModel(model)) models.add(model);
      else if (type === 'turn_context') unproven = true;
    }
    // Usage before the first model has no proven model, so the head cannot speak for the thread.
    if (type === 'event_msg' && !models.size && countsTokens(payload))
      unproven = true;
    return true;
  };
  for await (const chunk of stream) {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop() ?? '';
    // Check all complete records already read for contradictory evidence.
    for (const line of lines) if (!accept(line)) return undefined;
    if (verified && models.size > 1) return null;
  }
  if (!verified || !models.size) return undefined;
  // Codex ends every record with a newline. A torn last record, or bytes written since the
  // size was taken, could hold a model switch. The bound itself cuts a record of a longer file.
  const torn = pending !== '' && size <= MODEL_HEAD_BYTES;
  if (unproven || torn || stream.bytesRead !== Math.min(size, MODEL_HEAD_BYTES))
    return null;
  return models.size === 1 ? [...models][0] : null;
}

async function readRolloutDirectory(folder: string) {
  try {
    return await fs.readdir(folder, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function* rolloutFolders(
  home: CodexImportRoot,
  signal: AbortSignal,
  root = home.root,
  depth = 0,
): AsyncGenerator<string> {
  if (signal.aborted) return;
  if (depth === 3) {
    yield root;
    return;
  }
  let entries: Awaited<ReturnType<typeof readRolloutDirectory>>;
  try {
    entries = await readRolloutDirectory(await checkedPath(home, root));
  } catch (error) {
    // A year or month folder can vanish mid-walk. Its days are gone with it, and the rest of the
    // home still reads. Every other failure still fails this home closed.
    if (!vanished(error)) throw error;
    return;
  }
  const pattern = depth === 0 ? /^\d{4}$/ : /^\d{2}$/;
  const names = entries
    .filter((entry) => entry.isDirectory() && pattern.test(entry.name))
    .map((entry) => entry.name);
  for (const name of names.sort().reverse())
    yield* rolloutFolders(home, signal, path.join(root, name), depth + 1);
}
