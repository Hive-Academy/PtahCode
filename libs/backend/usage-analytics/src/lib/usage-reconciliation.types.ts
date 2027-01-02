import type { CodexImportCoverage, CodexRootListing } from '@ptah-extension/auth-providers-tokens';
import type { UsageImportStatus, UsageImportStatusPatch } from '@ptah-extension/persistence-sqlite';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import type { UsageLedgerChangedPayload } from '@ptah-extension/shared';

/**
 * Ports and DI tokens of usage reconciliation. They live apart from
 * `UsageReconciliationService` so a worker client and the usage summary can
 * depend on a port without importing the service.
 */

export interface ReconciliationCursor {
  sourceId: string;
  sourcePath: string;
  fingerprint: string;
  mtimeMs: number;
  /** Byte offset for line-oriented files; a database collector may store a rowid high-water mark. */
  byteOffset: number;
  lastEventKey: string | null;
}

export interface CollectResult {
  events: readonly SessionUsageContribution[];
  next: ReconciliationCursor;
  more: boolean;
  /**
   * Work charged against the pass byte budget. Grok, Kimi and Antigravity
   * report bytes read, including reads from offset 0 after a reset. Codex
   * counts all reads, including identity checks and backward recovery.
   * OpenCode charges a per-row cost. Collectors that omit this field (Claude)
   * are charged the bytes between the chunk start and `next.byteOffset`.
   */
  consumedBytes?: number;
  /** Records in this chunk that could not be parsed. */
  malformed?: number;
  /** Parsed records in this chunk that were deliberately not imported. */
  skipped?: number;
  /**
   * True when records remain that the collector cannot read yet (OpenCode holds
   * its scan behind too many unfinished messages). The file then counts as
   * unread for this cycle, so its provider is not reported caught up.
   */
  incomplete?: boolean;
}

export interface ReconciliationCollector {
  readonly sourceId: string;
  collect(
    path: string,
    cursor: ReconciliationCursor | null,
    budgetBytes: number,
    options?: { accountRef?: string },
  ): Promise<CollectResult>;
}

/** A collector that discovers its own roots and files; appended after Claude and Codex. */
export interface ImportCollector extends ReconciliationCollector {
  listRoots(): Promise<readonly string[]>;
  listFiles(root: string, startAfter?: string): AsyncIterable<string>;
}

export interface ReconciliationCursorStore {
  load(sourceId: string, sourcePath: string): Promise<ReconciliationCursor | null>;
  commit(cursor: ReconciliationCursor, events: readonly SessionUsageContribution[]): Promise<void>;
  loadDiscoveryKey?(): Promise<string | null>;
  saveDiscoveryKey?(key: string | null): Promise<void>;
  loadImportStatus?(sourceId: string): Promise<UsageImportStatus | null>;
  saveImportStatus?(sourceId: string, patch: UsageImportStatusPatch): Promise<void>;
}

// The import root contract has one owner, `auth-providers-tokens`, shared by the
// producer (`auth-providers`) and this consumer; it is re-exported, never redeclared.
export type { CodexImportCoverage, CodexImportRoot, CodexRootListing } from '@ptah-extension/auth-providers-tokens';

export interface ReconciliationSources {
  listClaudeRoots(): Promise<readonly string[]>;
  /**
   * The Codex roots and whether that list is complete. Coverage is data: a
   * root the host omitted, truncated or dropped makes the listing `'partial'`.
   */
  listCodexRoots(): Promise<CodexRootListing>;
  /**
   * Whether the last `listClaudeRoots()` held every Claude root the host knows
   * about. A host without it reports complete coverage, as before.
   */
  claudeRootCoverage?(): Promise<CodexImportCoverage>;
  /**
   * The version of the Codex roots this source answers from. It rises whenever
   * the host replaces them, so a pass can tell that a descriptor it listed is
   * no longer current and must not commit usage under its account reference.
   * A host that lists live roots on every pass omits it, and nothing changes.
   */
  codexRootsEpoch?(): number;
  listClaudeFiles(root: string, startAfter?: string): AsyncIterable<string>;
  listCodexFiles(root: string, startAfter?: string): AsyncIterable<string>;
  realpath(path: string): Promise<string>;
}

/** Non-blocking request for a bounded reconciliation pass (bound to `USAGE_RECONCILIATION_TOKENS.REFRESH`). */
export interface UsageReconciliationRefresh {
  requestRefresh(): void;
}

/** Lifecycle of the background usage import, as seen by the host that runs it. */
export type UsageImportHealthState = 'starting' | 'running' | 'backing-off' | 'failed' | 'stopped';

/**
 * Health of the background usage import (bound to `USAGE_RECONCILIATION_TOKENS.IMPORT_HEALTH`).
 * It only adds notes to import statuses; it never selects ledger or live mode.
 * A host without the binding is treated as `stopped`.
 */
export interface UsageImportHealth {
  getImportHealth(): UsageImportHealthState;
}

/**
 * Told when usage data newer than the last summary exists (bound to
 * `USAGE_ANALYTICS_TOKENS.LEDGER_CHANGED_SINK`). The host decides how to tell
 * its views; Electron pushes `usage:ledgerChanged`. Must not throw or block.
 */
export interface UsageLedgerChangedSink {
  notifyLedgerChanged(reason: UsageLedgerChangedPayload['reason']): void;
}

export const USAGE_RECONCILIATION_TOKENS = {
  CLAUDE_COLLECTOR: Symbol.for('UsageReconciliationClaudeCollector'),
  CODEX_COLLECTOR: Symbol.for('UsageReconciliationCodexCollector'),
  SOURCES: Symbol.for('UsageReconciliationSources'),
  CURSOR_STORE: Symbol.for('UsageReconciliationCursorStore'),
  IMPORT_COLLECTORS: Symbol.for('UsageReconciliationImportCollectors'),
  REFRESH: Symbol.for('UsageReconciliationRefresh'),
  IMPORT_HEALTH: Symbol.for('UsageReconciliationImportHealth'),
} as const;
