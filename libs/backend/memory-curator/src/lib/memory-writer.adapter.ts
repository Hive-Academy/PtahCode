/**
 * MemoryWriterAdapter — implements `IMemoryWriter` from `@ptah-extension/platform-core`
 * on top of the existing `MemoryStore`.
 *
 * Identity model: the upsert key is `(workspaceFingerprint, subject)`. The
 * fingerprint is encoded inside the memory's `content` field via the
 * `<!-- ptah-seed:hash=<hex64>;fp=<hex16>;v=1 -->` prefix line — the
 * `Memory` schema has no metadata column, so the prefix is the only
 * schema-free way to attach this identity.
 *
 * Dedupe: SHA-256 of `subject + ' ' + content` (single space — see plan
 * §3.5 reference, which is authoritative). When exactly one match exists
 * and its embedded hash equals the new hash, no DB writes are performed.
 *
 * Ownership (bots phase 2a): `upsert` is the ordinary path and reads, matches
 * and deletes unowned rows only. `upsertOwned` is the bot path behind
 * `IBotMemoryAccess.upsertOwned`: it runs the same identity rules inside one
 * partition through `MemoryStore.upsertInPartitionTx`, so rows of every other
 * partition are never matched, deleted or rewritten.
 */

import { createHash } from 'crypto';
import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  MemoryOwnershipError,
  type MemoryPartition,
} from '@ptah-extension/memory-contracts';
import {
  checkoutMemoryRoot,
  type IMemoryWriter,
  type MemoryWriteRequest,
  type MemoryWriteResult,
} from '@ptah-extension/platform-core';
import { MEMORY_TOKENS } from './di/tokens';
import { MemoryStore } from './memory.store';
import type { ChunkInsert, Memory, MemoryInsert } from './memory.types';

const PREFIX_RE =
  /^<!-- ptah-seed:hash=([a-f0-9]{64});fp=([a-f0-9]{16});v=1 -->\n/;

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function formatSeedPrefix(hash: string, fp: string): string {
  return `<!-- ptah-seed:hash=${hash};fp=${fp};v=1 -->\n`;
}

/** Plain workspaces retain fingerprint matching after a folder move. */
const UNOWNED_ANY_ROOT: MemoryPartition = { kind: 'unowned', root: undefined };

/** One seed write, computed once for either path. */
interface PreparedSeedWrite {
  readonly insert: MemoryInsert;
  readonly chunks: readonly Omit<ChunkInsert, 'memoryId'>[];
  /** Same fingerprint: the row this request replaces. */
  isMatch(existing: Memory): boolean;
  /** Same fingerprint and same hash: nothing to write. */
  isUnchanged(existing: Memory): boolean;
}

export function parseSeedPrefix(
  content: string,
): { hash: string; fp: string } | null {
  const m = PREFIX_RE.exec(content);
  return m ? { hash: m[1], fp: m[2] } : null;
}

@injectable()
export class MemoryWriterAdapter implements IMemoryWriter {
  constructor(
    @inject(MEMORY_TOKENS.MEMORY_STORE) private readonly store: MemoryStore,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
  ) {}

  /** Ordinary upsert: matches, deletes and inserts unowned rows only. */
  async upsert(req: MemoryWriteRequest): Promise<MemoryWriteResult> {
    const root = checkoutMemoryRoot(req.workspaceRoot);
    // A linked worktree shares new seeds with its checkout. Its old rows and
    // matching fingerprints in other folders must survive a reseed.
    const partition: MemoryPartition =
      root === req.workspaceRoot ? UNOWNED_ANY_ROOT : { kind: 'unowned', root };
    const prepared = prepareSeedWrite({ ...req, workspaceRoot: root });
    const matches = this.store
      .findBySubjectAndTier(req.subject, req.tier, partition)
      .filter((m) => {
        if (!prepared.isMatch(m)) return false;
        // A reseed from the main checkout can have the same fingerprint as a
        // legacy worktree seed. That row is not a moved workspace.
        const previous = m.workspaceRoot;
        return (
          !previous ||
          previous === root ||
          checkoutMemoryRoot(previous) === previous
        );
      });

    if (matches.length === 1 && prepared.isUnchanged(matches[0])) {
      this.logUnchanged(req.subject);
      return { status: 'unchanged', id: matches[0].id };
    }

    // `forget` without an access is the unowned caller: an owned id is a no-op.
    for (const m of matches) this.store.forget(m.id);

    const id = await this.store.insertMemoryWithChunks(
      prepared.insert,
      prepared.chunks,
    );
    return {
      status: matches.length > 0 ? 'replaced' : 'inserted',
      id,
    };
  }

  /**
   * Bot upsert inside `partition` (owned or workspace), on behalf of
   * `principalBotId`, whose liveness the store checks inside the write
   * transaction. Same identity and hash rules as `upsert`, but matching and
   * deletion see only `partition`, at exactly its root. `req.workspaceRoot`
   * must equal the partition root (`ROOT_RULE_VIOLATION` otherwise). An
   * unowned partition is refused (`OWNER_CONTEXT_MISSING`): ordinary writes
   * go through `upsert`.
   */
  async upsertOwned(
    partition: MemoryPartition,
    principalBotId: string,
    req: MemoryWriteRequest,
  ): Promise<MemoryWriteResult> {
    if (partition.kind === 'unowned') {
      throw new MemoryOwnershipError(
        'OWNER_CONTEXT_MISSING',
        'An owned upsert requires an owned or workspace partition',
      );
    }
    const prepared = prepareSeedWrite(req);
    const result = await this.store.upsertInPartitionTx(
      partition,
      principalBotId,
      prepared,
    );
    if (result.status === 'unchanged') this.logUnchanged(req.subject);
    return { status: result.status, id: result.id };
  }

  purgeBySubjectPattern(
    pattern: string,
    mode: 'substring' | 'like',
    workspaceRoot: string,
    legacyRoot?: string,
  ): number {
    return this.store.purgeBySubjectPattern(
      pattern,
      mode,
      workspaceRoot,
      legacyRoot,
    );
  }

  private logUnchanged(subject: string): void {
    this.logger.debug(
      `[SetupWizard] Memory '${subject}' unchanged; skipping reseed`,
    );
  }
}

function prepareSeedWrite(req: MemoryWriteRequest): PreparedSeedWrite {
  const newHash = sha256Hex(`${req.subject} ${req.content}`);
  const prefixed =
    formatSeedPrefix(newHash, req.workspaceFingerprint) + req.content;
  const insert: MemoryInsert = {
    workspaceRoot: req.workspaceRoot,
    sessionId: null,
    tier: req.tier,
    kind: req.kind,
    subject: req.subject,
    content: prefixed,
    pinned: req.pinned,
    salience: req.salience ?? (req.pinned ? 1.0 : 0.6),
    decayRate: req.decayRate ?? (req.pinned ? 0 : 0.01),
    sourceMessageIds: [],
    expiresAt: null,
  };
  const tokenCount = Math.max(1, Math.ceil(prefixed.length / 4));
  return {
    insert,
    chunks: [{ ord: 0, text: prefixed, tokenCount }],
    isMatch: (existing) =>
      parseSeedPrefix(existing.content)?.fp === req.workspaceFingerprint,
    isUnchanged: (existing) => {
      const parsed = parseSeedPrefix(existing.content);
      return parsed?.fp === req.workspaceFingerprint && parsed.hash === newHash;
    },
  };
}
