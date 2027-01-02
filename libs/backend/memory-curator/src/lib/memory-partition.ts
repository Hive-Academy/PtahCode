/**
 * The single partition predicate of the memory store (bots phase 2a, plan 2.2).
 *
 * Every statement over `memories`, `memory_chunks` (through its parent) and
 * `observation_queue` adds the clause built here to the WHERE of its innermost
 * SELECT, UPDATE or DELETE, before ORDER BY, LIMIT, OFFSET, COUNT or GROUP BY.
 * The clause is never empty: it always carries the owner condition, so no
 * statement that adopts it can read or change a row of another partition.
 *
 * Contract shared by every builder in this file:
 * - `sql` is a bare boolean expression with no leading `AND`/`WHERE`; the
 *   caller writes `WHERE <own conditions> AND (<sql>)` or `WHERE <sql>`.
 * - Placeholders are positional `?`; `params` lists their values in order.
 * - `alias` qualifies the columns (`m.owner_bot_id`). Pass `''` for a
 *   statement with no table alias (bare `owner_bot_id`). Aliases are code
 *   constants; anything other than an SQL identifier throws.
 */

import {
  MemoryOwnershipError,
  type AdmittedBotAccess,
  type MemoryPartition,
} from '@ptah-extension/memory-contracts';

/**
 * How the `unowned` partition reads its root. Each API keeps today's rule (F6).
 *
 * - `'search'` (searchRich, search, searchIndex): `undefined` or `''` = every
 *   root; `null` = `workspace_root IS NULL`; a string = that root.
 * - `'exact'` (list, stats, listQuarantined, graph, timeline): `undefined` =
 *   every root; `null` = `IS NULL`; any string, `''` included, = that root.
 * - `'id'` (reads and mutations by id): no root clause for `unowned`.
 *
 * A `legacyRoot` of the `unowned` partition is read next to a named root only.
 *
 * `owned` and `workspace` ignore the mode: both always pin the exact root,
 * `'id'` included (round 3 F6).
 */
export type RootMode = 'search' | 'exact' | 'id';

/** A WHERE fragment and its positional parameters. */
export interface SqlFragment {
  readonly sql: string;
  readonly params: readonly unknown[];
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function qualifier(alias: string): string {
  if (alias === '') return '';
  if (!IDENTIFIER.test(alias)) {
    throw new Error(`Invalid SQL alias for a partition predicate: ${alias}`);
  }
  return `${alias}.`;
}

function requireText(
  value: string,
  code: 'OWNER_CONTEXT_MISSING' | 'ROOT_RULE_VIOLATION',
  message: string,
): void {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new MemoryOwnershipError(code, message);
  }
}

/** Rejects an `owned` or `workspace` partition without a bot id or root. */
function assertBotPartition(p: MemoryPartition): void {
  if (p.kind === 'owned') {
    requireText(
      p.ownerBotId,
      'OWNER_CONTEXT_MISSING',
      'An owned memory partition requires a bot id',
    );
    requireText(
      p.root,
      'ROOT_RULE_VIOLATION',
      'An owned memory partition requires a root',
    );
  } else if (p.kind === 'workspace') {
    requireText(
      p.root,
      'ROOT_RULE_VIOLATION',
      'A workspace memory partition requires a root',
    );
  }
}

/**
 * The unowned root, resolved through the mode: `'all'` (no root clause),
 * `null` (NULL root) or a root string.
 */
function unownedRoot(
  root: string | null | undefined,
  mode: RootMode,
): 'all' | null | { readonly named: string } {
  if (mode === 'id' || root === undefined) return 'all';
  if (root === null) return null;
  if (root === '' && mode === 'search') return 'all';
  return { named: root };
}

/**
 * The partition predicate over `memories` (or any table with
 * `owner_bot_id` and `workspace_root`).
 *
 * - `unowned`: `<a>owner_bot_id IS NULL` plus the root clause of `mode`
 *   (`IS NULL` or `IS ?`; none for `'id'` or "every root").
 * - `owned`: `<a>owner_bot_id = ? AND <a>workspace_root = ?`.
 * - `workspace`: `<a>owner_bot_id IS NULL AND <a>workspace_root = ?`, in every
 *   mode, so a workspace-memory bot never reaches another root or NULL-root
 *   rows by id.
 *
 * Throws `MemoryOwnershipError` for an `owned`/`workspace` partition with a
 * blank bot id or root (fail closed; admission already refuses these).
 */
export function partitionPredicate(
  p: MemoryPartition,
  mode: RootMode,
  alias = 'm',
): SqlFragment {
  const a = qualifier(alias);
  assertBotPartition(p);
  switch (p.kind) {
    case 'owned':
      return {
        sql: `${a}owner_bot_id = ? AND ${a}workspace_root = ?`,
        params: [p.ownerBotId, p.root],
      };
    case 'workspace':
      return {
        sql: `${a}owner_bot_id IS NULL AND ${a}workspace_root = ?`,
        params: [p.root],
      };
    case 'unowned': {
      const root = unownedRoot(p.root, mode);
      if (root === 'all')
        return { sql: `${a}owner_bot_id IS NULL`, params: [] };
      if (root === null) {
        return {
          sql: `${a}owner_bot_id IS NULL AND ${a}workspace_root IS NULL`,
          params: [],
        };
      }
      if (p.legacyRoot !== undefined) {
        return {
          sql: `${a}owner_bot_id IS NULL AND ${a}workspace_root IN (?, ?)`,
          params: [root.named, p.legacyRoot],
        };
      }
      return {
        sql: `${a}owner_bot_id IS NULL AND ${a}workspace_root IS ?`,
        params: [root.named],
      };
    }
  }
}

/**
 * Rowids of the active (not quarantined) chunks of the partition, for the
 * vec0 pre-filter (F1): `<vec>.rowid IN (<sql>)`.
 */
export function eligibleChunkRowidsSql(
  p: MemoryPartition,
  mode: RootMode,
): SqlFragment {
  const where = partitionPredicate(p, mode, 'm');
  return {
    sql:
      'SELECT mc.rowid FROM memory_chunks mc JOIN memories m ON m.id = mc.memory_id ' +
      `WHERE m.quarantined_at IS NULL AND ${where.sql}`,
    params: where.params,
  };
}

/**
 * The data-revision scope of a partition, JSON-encoded into cache keys.
 * `workspace(W)` maps to `['unowned', 'named', W]`: it reads the same rows as
 * the ordinary W scope, so it shares that revision (round 3 F7). The caller
 * identity is a separate key field, `CacheKeyPrincipal`.
 */
export type PartitionCacheScope =
  | readonly ['unowned', 'all']
  | readonly ['unowned', 'null']
  | readonly ['unowned', 'named', string]
  /** A named root and its legacy worktree root. */
  | readonly ['unowned', 'named', string, string]
  | readonly ['owned', string, string];

/** `['ordinary']` on the ordinary path; `['bot', principalBotId]` on `IBotMemoryAccess`. */
export type CacheKeyPrincipal =
  readonly ['ordinary'] | readonly ['bot', string];

/** Data-revision scope; `'id'` has no root, so an unowned id read maps to `'all'`. */
export function partitionCacheScope(
  p: MemoryPartition,
  mode: RootMode,
): PartitionCacheScope {
  assertBotPartition(p);
  switch (p.kind) {
    case 'owned':
      return ['owned', p.ownerBotId, p.root];
    case 'workspace':
      return ['unowned', 'named', p.root];
    case 'unowned': {
      const root = unownedRoot(p.root, mode);
      if (root === 'all') return ['unowned', 'all'];
      if (root === null) return ['unowned', 'null'];
      return p.legacyRoot === undefined
        ? ['unowned', 'named', root.named]
        : ['unowned', 'named', root.named, p.legacyRoot];
    }
  }
}

export const ORDINARY_PRINCIPAL: CacheKeyPrincipal = ['ordinary'];

/** The cache-key principal of an admitted bot call. */
export function botCacheKeyPrincipal(
  access: AdmittedBotAccess,
): CacheKeyPrincipal {
  return ['bot', access.principalBotId];
}

/** Key of the unowned aggregate revision ("every root"). */
export const UNOWNED_ALL_REVISION_KEY = '\0all';
/** Key of the unowned NULL-root revision; distinct from the `''` root. */
export const UNOWNED_NULL_REVISION_KEY = '\0null';

/**
 * The revision counter a scope reads (of a scope with a legacy root, the one of
 * its first root): map `unowned` keyed by
 * `UNOWNED_ALL_REVISION_KEY`, `UNOWNED_NULL_REVISION_KEY` or the root string;
 * map `owned` keyed by `JSON.stringify([botId, root])`.
 */
export interface PartitionRevisionKey {
  readonly map: 'unowned' | 'owned';
  readonly key: string;
}

export function partitionRevisionKey(
  scope: PartitionCacheScope,
): PartitionRevisionKey {
  if (scope[0] === 'owned') {
    return { map: 'owned', key: JSON.stringify([scope[1], scope[2]]) };
  }
  if (scope[1] === 'all')
    return { map: 'unowned', key: UNOWNED_ALL_REVISION_KEY };
  if (scope[1] === 'null')
    return { map: 'unowned', key: UNOWNED_NULL_REVISION_KEY };
  return { map: 'unowned', key: scope[2] };
}

/** A written row's partition, as read back from `owner_bot_id, workspace_root`. */
export interface PartitionChange {
  readonly ownerBotId: string | null;
  readonly root: string | null;
}

/**
 * The counters one change bumps. An unowned change bumps its root key; the
 * caller bumps the aggregate once per call, not once per change. An owned
 * change bumps only its `[botId, root]` key, never an unowned counter.
 */
export function revisionKeyForChange(
  change: PartitionChange,
): PartitionRevisionKey {
  if (change.ownerBotId !== null) {
    return {
      map: 'owned',
      key: JSON.stringify([change.ownerBotId, change.root]),
    };
  }
  return {
    map: 'unowned',
    key: change.root === null ? UNOWNED_NULL_REVISION_KEY : change.root,
  };
}

/**
 * Who a queue row belongs to (F4). `ordinary` = rows with no owner and no
 * actor (today's session-only rows). `bot` = rows captured by `actingBotId`
 * for the partition owner (`null` for workspace memory) at exactly `root`.
 */
export type QueueScope =
  | { readonly kind: 'ordinary' }
  | {
      readonly kind: 'bot';
      readonly actingBotId: string;
      readonly ownerBotId: string | null;
      readonly root: string;
    };

export const ORDINARY_QUEUE_SCOPE: QueueScope = { kind: 'ordinary' };

/** The queue scope of an admitted access: actor = principal, owner = partition owner. */
export function queueScopeFromAccess(access: AdmittedBotAccess): QueueScope {
  const p = access.partition;
  return {
    kind: 'bot',
    actingBotId: access.principalBotId,
    ownerBotId: p.kind === 'owned' ? p.ownerBotId : null,
    root: p.root,
  };
}

/**
 * The queue predicate over `observation_queue`.
 * - `ordinary`: `<a>owner_bot_id IS NULL AND <a>acting_bot_id IS NULL`.
 * - `bot`: `<a>acting_bot_id = ? AND <a>owner_bot_id IS ? AND <a>workspace_root = ?`.
 * Default alias `''` because the queue statements address the table unaliased.
 */
export function queueScopePredicate(
  scope: QueueScope,
  alias = '',
): SqlFragment {
  const a = qualifier(alias);
  if (scope.kind === 'ordinary') {
    return {
      sql: `${a}owner_bot_id IS NULL AND ${a}acting_bot_id IS NULL`,
      params: [],
    };
  }
  requireText(
    scope.actingBotId,
    'OWNER_CONTEXT_MISSING',
    'A bot queue scope requires an acting bot id',
  );
  requireText(
    scope.root,
    'ROOT_RULE_VIOLATION',
    'A bot queue scope requires a root',
  );
  return {
    sql: `${a}acting_bot_id = ? AND ${a}owner_bot_id IS ? AND ${a}workspace_root = ?`,
    params: [scope.actingBotId, scope.ownerBotId, scope.root],
  };
}
