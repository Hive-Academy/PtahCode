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
 * reopened is a new scope with new rows).
 *
 * ## What the list shows
 *
 * Re-scan is the point of the feature, so rows Ptah already imported are hidden
 * by default: after an import, the next scan reports only what is new or
 * changed. {@link McpImportStore.showAll} brings the rest back, and
 * {@link McpImportStore.visible} is the one place that filter lives.
 */

import { Injectable, computed, inject, signal } from '@angular/core';
import { ClaudeRpcService, WorkspaceScopeService } from '@ptah-extension/core';
import {
  MCP_IMPORT_CALL_FAILURE_COPY,
  type CapabilityScope,
  type McpImportCandidate,
  type McpImportScanResult,
  type McpImportServersResult,
  type McpImportSource,
} from '@ptah-extension/shared';

import { MarketplaceInventoryStore } from './marketplace-inventory.store';

/** Load state of the scan. */
export type McpImportLoadState = 'idle' | 'loading' | 'ready' | 'error';

/** One import outcome, as the section's status line reads it. */
export interface McpImportOutcome {
  readonly imported: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly failed: number;
}

// eslint-disable-next-line @angular-eslint/use-injectable-provided-in -- provided by McpImportSectionComponent; see the class note.
@Injectable()
export class McpImportStore {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly inventory = inject(MarketplaceInventoryStore);
  private readonly scope = inject(WorkspaceScopeService);

  public readonly state = signal<McpImportLoadState>('idle');
  public readonly sources = signal<readonly McpImportSource[]>([]);
  public readonly candidates = signal<readonly McpImportCandidate[]>([]);
  /** Whole-call failure copy; never the host's exception text. */
  public readonly error = signal<string | null>(null);
  public readonly selected = signal<ReadonlySet<string>>(new Set());
  public readonly importing = signal(false);
  /** The last import's counts, or `null` before one. */
  public readonly outcome = signal<McpImportOutcome | null>(null);
  /** Whether already-imported rows are shown (they are hidden by default). */
  public readonly showAll = signal(false);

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

  /** Rows the user can tick, under the current filter. */
  public readonly selectableVisible = computed(
    (): readonly McpImportCandidate[] =>
      this.visible().filter((row) => row.selectable),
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
   * Keeps the previous list while re-scanning, so the section does not blink;
   * a failure replaces it with the fixed error copy.
   */
  public async scan(): Promise<void> {
    const generation = this.scope.generation();
    this.state.set('loading');
    this.error.set(null);
    const result = await this.rpc.call('mcpDirectory:scanImportSources', {});
    if (this.scope.generation() !== generation) return;
    if (!result.success || result.data === undefined) {
      this.state.set('error');
      this.candidates.set([]);
      this.sources.set([]);
      this.error.set(result.error ?? MCP_IMPORT_CALL_FAILURE_COPY.scanFailed);
      return;
    }
    this.applyScan(result.data);
  }

  private applyScan(result: McpImportScanResult): void {
    this.sources.set(result.sources);
    this.candidates.set(result.servers);
    // Drop ticks of rows that are gone or no longer selectable.
    const selectable = new Set(
      result.servers.filter((row) => row.selectable).map((row) => row.id),
    );
    this.selected.update(
      (current) => new Set([...current].filter((id) => selectable.has(id))),
    );
    this.state.set('ready');
    this.error.set(result.error ?? null);
  }

  /** Tick or untick one row. */
  public toggle(id: string): void {
    this.selected.update((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** Tick every selectable row of the current filter. */
  public selectAllVisible(): void {
    this.selected.update(
      (current) =>
        new Set([...current, ...this.selectableVisible().map((row) => row.id)]),
    );
  }

  public clearSelection(): void {
    this.selected.set(new Set());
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
    if (ids.length === 0 || this.importing()) return;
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
      if (!result.success || result.data === undefined) {
        this.error.set(
          result.error ?? MCP_IMPORT_CALL_FAILURE_COPY.importFailed,
        );
        return;
      }
      this.applyImport(result.data);
      await this.inventory.reload('installed');
      if (this.scope.generation() !== generation) return;
      await this.scan();
    } finally {
      this.importing.set(false);
    }
  }

  private applyImport(result: McpImportServersResult): void {
    this.outcome.set({
      imported: result.imported,
      updated: result.updated,
      unchanged: result.unchanged,
      failed: result.failed,
    });
    const done = new Set(
      result.results
        .filter((row) => row.status !== 'failed')
        .map((row) => row.id),
    );
    this.selected.update(
      (current) => new Set([...current].filter((id) => !done.has(id))),
    );
  }
}
