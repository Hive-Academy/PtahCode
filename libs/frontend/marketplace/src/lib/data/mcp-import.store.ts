/**
 * The Marketplace "Import from your CLIs" state (GitHub issue #1503).
 *
 * Owns the two RPC calls of the import surface (`mcpDirectory:scanImportSources`
 * and `mcpDirectory:importCliServers`) and the selection between them. The
 * component renders this; no other webview owner calls those methods.
 *
 * No `providedIn`: one instance per import section, listed in the component's
 * `providers`. A root store would keep one workspace's scan alive across visits.
 *
 * ## Stale answers
 *
 * Every call captures the workspace generation first and reports only while it
 * is still the same one. A scan of workspace A that lands after a switch to B
 * would otherwise list A's files under B, and an import would address ids B
 * never scanned. The generation, not the path, is the identity (the same folder
 * reopened is a new scope with new rows). A workspace change also returns the
 * store to `idle` and drops the list, because each row's state and duplicates
 * were computed for the workspace that was scanned.
 *
 * ## When a scan runs
 *
 * Only on a user action: {@link McpImportStore.scan} from the scan buttons, and
 * the refresh that ends an import. Creating the store reads nothing.
 *
 * ## What the list shows
 *
 * Re-scan is the point of the feature, so rows Ptah already imported are hidden
 * by default: after an import, the next scan reports only what is new or
 * changed. {@link McpImportStore.showAll} brings the rest back, and
 * {@link McpImportStore.visible} is the one place that filter lives.
 */

import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { ClaudeRpcService, WorkspaceScopeService } from '@ptah-extension/core';
import {
  MCP_IMPORT_CALL_FAILURE_COPY,
  MCP_IMPORT_ENTRY_CHANGED_COPY,
  MCP_IMPORT_ENTRY_FAILURE_COPY,
  MCP_IMPORT_MAX_SERVERS,
  type CapabilityScope,
  type McpImportCandidate,
  type McpImportScanResult,
  type McpImportServersResult,
  type McpImportSource,
} from '@ptah-extension/shared';

import { CapabilityTogglesStore } from './capability-toggles.store';
import { MarketplaceInventoryStore } from './marketplace-inventory.store';

/**
 * Load state of the scan. `loading` is a scan with no list to show yet; a
 * re-scan over a list stays `ready` and raises {@link McpImportStore.refreshing}.
 */
export type McpImportLoadState = 'idle' | 'loading' | 'ready' | 'error';

/** One requested server that was not imported, and why. */
export interface McpImportIssue {
  readonly id: string;
  readonly name: string;
  readonly message: string;
}

/** One import outcome, as the section's status line reads it. */
export interface McpImportOutcome {
  readonly imported: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly failed: number;
  /** Entries with a status other than imported, updated, unchanged or failed. */
  readonly skipped: number;
  /** Whether a server of this import waits for {@link importNeedsApproval}. */
  readonly waitsForApproval: boolean;
  readonly issues: readonly McpImportIssue[];
}

/** The entry statuses after which the server is in Ptah. */
const DONE_STATUSES: ReadonlySet<string> = new Set([
  'imported',
  'updated',
  'unchanged',
]);

/** The entry statuses that wrote a record in this import. */
const RECORDED_STATUSES: ReadonlySet<string> = new Set(['imported', 'updated']);

/**
 * Whether the gateway holds this server back until the user approves it: a
 * local command, or a server whose environment or header values the import
 * moves to the secret store. The row carries only the names of those values.
 */
export function importNeedsApproval(row: McpImportCandidate): boolean {
  return (
    row.transport === 'stdio' ||
    row.display.envNames.length > 0 ||
    row.display.headerNames.length > 0
  );
}

// eslint-disable-next-line @angular-eslint/use-injectable-provided-in -- provided by McpImportSectionComponent; see the class note.
@Injectable()
export class McpImportStore {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly inventory = inject(MarketplaceInventoryStore);
  private readonly capabilities = inject(CapabilityTogglesStore);
  private readonly scope = inject(WorkspaceScopeService);

  public readonly state = signal<McpImportLoadState>('idle');
  public readonly sources = signal<readonly McpImportSource[]>([]);
  public readonly candidates = signal<readonly McpImportCandidate[]>([]);
  /** No CLI config file was found at all by the last scan. */
  public readonly noFiles = signal(false);
  /** A re-scan runs while the previous list stays on screen. */
  public readonly refreshing = signal(false);
  /** Whole-call failure copy; never the host's exception text. */
  public readonly error = signal<string | null>(null);
  public readonly selected = signal<ReadonlySet<string>>(new Set());
  public readonly importing = signal(false);
  /** The last import's counts, or `null` before one. */
  public readonly outcome = signal<McpImportOutcome | null>(null);
  /** Whether already-imported rows are shown (they are hidden by default). */
  public readonly showAll = signal(false);
  /**
   * True when a tick was refused because the selection is at
   * {@link MCP_IMPORT_MAX_SERVERS}: the import RPC rejects more ids than that,
   * so the section says so instead of sending a request that always fails.
   */
  public readonly selectionLimitReached = signal(false);

  /** The workspace generation the current state belongs to. */
  private stateGeneration = this.scope.generation();

  public constructor() {
    effect(() => {
      this.scope.generation();
      this.resetIfScopeChanged();
    });
  }

  /** Whether a folder is open, which a workspace-scoped import needs. */
  public readonly hasWorkspace = computed(
    () => this.scope.activeWorkspacePath() !== null,
  );

  /**
   * The rows the list renders: new and changed only, unless the user asked for
   * everything. That is what makes a Re-scan a report of what is new.
   */
  public readonly visible = computed((): readonly McpImportCandidate[] => {
    const rows = this.candidates();
    return this.showAll()
      ? rows
      : rows.filter((row) => row.state !== 'imported');
  });

  /**
   * The rows "Select all" ticks: shown, importable and new. A changed row is
   * never importable, because an import does not replace a record.
   */
  public readonly bulkSelectable = computed((): readonly McpImportCandidate[] =>
    this.visible().filter(
      (row) =>
        row.selectable && row.blockers.length === 0 && row.state === 'new',
    ),
  );

  /** The ticked rows, in scan order. */
  public readonly selectedRows = computed((): readonly McpImportCandidate[] => {
    const selected = this.selected();
    return this.candidates().filter((row) => selected.has(row.id));
  });

  public readonly hiddenCount = computed((): number => {
    const all = this.candidates();
    return all.length - this.visible().length;
  });

  /**
   * Read the CLIs' MCP configs.
   *
   * A re-scan keeps the previous list and the last import's outcome on screen,
   * also when it fails: the failure is then shown next to them. Only a scan
   * with no list to show uses the `loading` and `error` states.
   */
  public async scan(): Promise<void> {
    this.resetIfScopeChanged();
    if (this.state() === 'loading' || this.refreshing()) return;
    const generation = this.scope.generation();
    const hasList = this.state() === 'ready';
    if (hasList) this.refreshing.set(true);
    else this.state.set('loading');
    this.error.set(null);
    const result = await this.rpc.call('mcpDirectory:scanImportSources', {});
    if (this.scope.generation() !== generation) {
      this.resetIfScopeChanged();
      return;
    }
    this.refreshing.set(false);
    const scan = result.success ? result.data : undefined;
    // An error beside sources is a warning about Ptah's own records: the files
    // were read, so their list still applies.
    if (
      scan === undefined ||
      (scan.error !== undefined && scan.sources.length === 0)
    ) {
      this.state.set(hasList ? 'ready' : 'error');
      this.error.set(MCP_IMPORT_CALL_FAILURE_COPY.scanFailed);
      return;
    }
    this.applyScan(scan);
  }

  /**
   * Back to `idle` when the workspace changed since the state was recorded.
   * Called by the effect and by a scan that finds itself stale, whichever is
   * first; `importing` is left to the import call that raised it.
   */
  private resetIfScopeChanged(): void {
    const generation = this.scope.generation();
    if (generation === this.stateGeneration) return;
    this.stateGeneration = generation;
    this.state.set('idle');
    this.refreshing.set(false);
    this.sources.set([]);
    this.candidates.set([]);
    this.noFiles.set(false);
    this.error.set(null);
    this.outcome.set(null);
    this.showAll.set(false);
    this.clearSelection();
  }

  private applyScan(result: McpImportScanResult): void {
    this.sources.set(result.sources);
    this.candidates.set(result.servers);
    this.noFiles.set(result.empty);
    // Drop ticks of rows that are gone or no longer selectable.
    const selectable = new Set(
      result.servers.filter((row) => row.selectable).map((row) => row.id),
    );
    this.keepSelected((id) => selectable.has(id));
    this.state.set('ready');
    this.error.set(result.error ?? null);
  }

  /**
   * Tick or untick one row, up to the request limit. A row the host marks as
   * not selectable (blocked, changed or already imported) is never ticked.
   */
  public toggle(id: string): void {
    if (this.selected().has(id)) {
      this.selected.update((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      this.selectionLimitReached.set(false);
      return;
    }
    if (!this.candidates().some((row) => row.id === id && row.selectable)) {
      return;
    }
    const { next, capped } = addWithinLimit(this.selected(), [id]);
    this.selected.set(next);
    this.selectionLimitReached.set(capped);
  }

  /** Tick every {@link bulkSelectable} row, up to the limit. */
  public selectAllVisible(): void {
    const rows = this.bulkSelectable();
    const { next, capped } = addWithinLimit(
      this.selected(),
      rows.map((row) => row.id),
    );
    this.selected.set(next);
    this.selectionLimitReached.set(capped);
  }

  public clearSelection(): void {
    this.selected.set(new Set());
    this.selectionLimitReached.set(false);
  }

  /** Untick every row `keep` refuses; the limit notice goes with the room. */
  private keepSelected(keep: (id: string) => boolean): void {
    this.selected.update((current) => new Set([...current].filter(keep)));
    if (this.selected().size < MCP_IMPORT_MAX_SERVERS) {
      this.selectionLimitReached.set(false);
    }
  }

  /**
   * Import the ticked rows in `scope`.
   *
   * Re-reads the installed list afterwards, so the servers appear in the
   * Installed tab at once, and re-scans so the imported rows move to
   * `imported` and leave the default filter. A failed whole call keeps the
   * ticks, so the user can retry.
   */
  public async importSelected(scope: CapabilityScope): Promise<void> {
    const ids = this.selectedRows().map((row) => row.id);
    if (ids.length === 0 || this.importing() || this.refreshing()) return;
    const generation = this.scope.generation();
    this.importing.set(true);
    this.outcome.set(null);
    this.error.set(null);
    try {
      const result = await this.rpc.call('mcpDirectory:importCliServers', {
        ids,
        scope,
      });
      if (this.scope.generation() !== generation) return;
      if (
        !result.success ||
        result.data === undefined ||
        // The host reports a whole-call failure as counts without entries.
        (result.data.failed > 0 && result.data.results.length === 0)
      ) {
        this.error.set(importFailureCopy(result.error));
        return;
      }
      this.applyImport(result.data);
      await this.inventory.reload('installed');
      // The capability snapshot was read before the import: without a reload
      // the new server has no session toggle until the page is reopened.
      void this.capabilities.reload();
      if (this.scope.generation() !== generation) return;
      await this.scan();
    } finally {
      this.importing.set(false);
    }
  }

  private applyImport(result: McpImportServersResult): void {
    const rows = new Map(this.candidates().map((row) => [row.id, row]));
    const notDone = result.results.filter(
      (row) => !DONE_STATUSES.has(row.status),
    );
    this.outcome.set({
      imported: result.imported,
      updated: result.updated,
      unchanged: result.unchanged,
      failed: result.failed,
      skipped: notDone.filter((row) => row.status !== 'failed').length,
      waitsForApproval: result.results.some((entry) => {
        const row = rows.get(entry.id);
        return (
          RECORDED_STATUSES.has(entry.status) &&
          row !== undefined &&
          importNeedsApproval(row)
        );
      }),
      issues: notDone.map((row) => ({
        id: row.id,
        name: rows.get(row.id)?.serverKey ?? row.serverKey,
        message:
          row.error ??
          (row.status === 'failed'
            ? MCP_IMPORT_ENTRY_FAILURE_COPY
            : MCP_IMPORT_ENTRY_CHANGED_COPY),
      })),
    });
    // Only a failure keeps its tick for a retry: a server that changed since
    // the scan must be read again before the user ticks it.
    const settled = new Set(
      result.results
        .filter((row) => row.status !== 'failed')
        .map((row) => row.id),
    );
    this.keepSelected((id) => !settled.has(id));
  }
}

/**
 * The host's copy when it is one of the fixed messages (no folder open, bad
 * request), the general one otherwise: a transport error is not user copy.
 */
function importFailureCopy(error: string | undefined): string {
  return (
    Object.values(MCP_IMPORT_CALL_FAILURE_COPY).find(
      (copy) => copy === error,
    ) ?? MCP_IMPORT_CALL_FAILURE_COPY.importFailed
  );
}

/**
 * Add `ids` to a selection without passing `limit`, reporting whether any id
 * was left out. One place, so the tick and the "select all" cannot disagree
 * about the request bound the RPC schema enforces.
 */
export function addWithinLimit(
  current: ReadonlySet<string>,
  ids: readonly string[],
  limit: number = MCP_IMPORT_MAX_SERVERS,
): { next: ReadonlySet<string>; capped: boolean } {
  const next = new Set(current);
  let capped = false;
  for (const id of ids) {
    if (next.has(id)) continue;
    if (next.size >= limit) {
      capped = true;
      break;
    }
    next.add(id);
  }
  return { next, capped };
}
