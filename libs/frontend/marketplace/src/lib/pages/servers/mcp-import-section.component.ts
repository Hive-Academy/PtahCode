import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahCheckboxDirective,
} from '@ptah-extension/ui';
import {
  MCP_IMPORT_MAX_SERVERS,
  MCP_IMPORT_PROVIDER_LABELS,
  type CapabilityScope,
  type McpImportCandidate,
  type McpImportProviderId,
  type McpImportSourceStatus,
} from '@ptah-extension/shared';

import { McpImportStore } from '../../data/mcp-import.store';

/** The transport words the rows show. */
const TRANSPORT_LABELS: Readonly<
  Record<McpImportCandidate['transport'], string>
> = {
  stdio: 'Local command',
  http: 'HTTP',
  sse: 'SSE',
};

/** The state words the rows show. `new` has no badge: it is the default. */
const STATE_LABELS: Readonly<
  Record<Exclude<McpImportCandidate['state'], 'new'>, string>
> = {
  changed: 'Changed',
  imported: 'Already imported',
};

/**
 * McpImportSectionComponent — "Import from your CLIs" on the Installed MCP
 * servers page (GitHub issue #1503).
 *
 * Scan reads the MCP config files of Claude Code, Codex, Antigravity (agy),
 * Copilot and Cursor. Each found server is listed with its source file, its
 * transport, a duplicate badge when Ptah already serves the same URL or the
 * same command and args, and any blocker. The user ticks servers, chooses a
 * scope and presses Import; the host records Ptah intents so the gateway
 * serves them to every session and CLI lane.
 *
 * Nothing here writes a native CLI config: the scan is read only, and the
 * import writes Ptah's own intent store and secret store.
 *
 * SECURITY: the rows render names only. The host masks every environment and
 * header value of a found server, and this component prints no config value.
 */
@Component({
  selector: 'ptah-mcp-import-section',
  standalone: true,
  imports: [PtahButtonDirective, PtahBadgeDirective, PtahCheckboxDirective],
  providers: [McpImportStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <section
      class="space-y-3 rounded-lg border border-base-300 bg-base-100 p-3"
      data-glass-surface="content"
      aria-labelledby="mcp-import-heading"
      data-testid="mcp-import-section"
    >
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0 space-y-0.5">
          <h2
            id="mcp-import-heading"
            class="text-sm font-semibold text-base-content"
          >
            Import from your CLIs
          </h2>
          <p class="text-xs text-base-content-muted">
            Servers you already set up in another CLI can be imported once. Ptah
            then serves them to every session and lane. It only reads their
            files, never changes them.
          </p>
        </div>
        @if (store.state() === 'ready' || store.state() === 'error') {
          <button
            type="button"
            ptahButton
            size="xs"
            data-testid="mcp-import-rescan"
            [disabled]="store.state() === 'loading' || store.importing()"
            (click)="startScan()"
          >
            Re-scan
          </button>
        }
      </div>

      @switch (store.state()) {
        @case ('idle') {
          <button
            type="button"
            ptahButton
            variant="primary"
            size="sm"
            data-testid="mcp-import-scan"
            (click)="startScan()"
          >
            Scan for servers
          </button>
        }
        @case ('loading') {
          <div
            role="status"
            aria-busy="true"
            class="space-y-2"
            data-testid="mcp-import-loading"
          >
            <span class="sr-only"
              >Reading the MCP config files of your CLIs…</span
            >
            <div class="skeleton h-4 w-1/2 rounded" aria-hidden="true"></div>
            <div class="skeleton h-4 w-2/3 rounded" aria-hidden="true"></div>
          </div>
        }
        @case ('error') {
          <div
            role="alert"
            class="flex flex-wrap items-center gap-2 rounded-md border border-error/40 bg-error/10 px-3 py-2 text-xs text-base-content"
            data-testid="mcp-import-error"
          >
            <span class="min-w-0 flex-1" data-testid="mcp-import-error-copy">{{
              store.error()
            }}</span>
            <button
              type="button"
              ptahButton
              size="xs"
              data-testid="mcp-import-retry"
              (click)="startScan()"
            >
              Retry
            </button>
          </div>
        }
        @default {
          <p
            class="text-xs text-base-content"
            role="status"
            data-testid="mcp-import-summary"
          >
            {{ summary() }}
          </p>

          @if (store.sources().length > 0) {
            <details class="text-xs" data-testid="mcp-import-sources">
              <summary class="cursor-pointer text-base-content-muted">
                Files scanned
              </summary>
              <ul class="mt-1.5 space-y-1" aria-label="Files scanned">
                @for (source of store.sources(); track source.id) {
                  <li
                    class="flex flex-wrap items-baseline gap-1.5"
                    data-testid="mcp-import-source"
                    [attr.data-status]="source.status"
                  >
                    <span class="font-medium text-base-content">{{
                      providerLabel(source.provider)
                    }}</span>
                    <code
                      class="break-all font-mono text-[11px] text-base-content-muted"
                      >{{ source.configPath }}</code
                    >
                    <span class="text-base-content-muted">{{
                      sourceText(source.status, source.serverCount)
                    }}</span>
                  </li>
                }
              </ul>
            </details>
          }

          @if (store.visible().length === 0) {
            <p
              class="text-xs text-base-content-muted"
              data-testid="mcp-import-empty"
            >
              Nothing new to import.
            </p>
          } @else {
            <ul
              class="divide-y divide-base-300"
              aria-label="Servers found in your CLIs"
            >
              @for (row of store.visible(); track row.id) {
                <li
                  class="py-2.5"
                  data-testid="mcp-import-row"
                  [attr.data-server-key]="row.serverKey"
                  [attr.data-provider]="row.provider"
                  [attr.data-state]="row.state"
                >
                  <label class="flex cursor-pointer items-start gap-2">
                    <input
                      type="checkbox"
                      ptahCheckbox
                      size="xs"
                      data-testid="mcp-import-check"
                      [checked]="store.selected().has(row.id)"
                      [disabled]="!row.selectable"
                      (change)="store.toggle(row.id)"
                    />
                    <span class="min-w-0 space-y-1">
                      <span class="flex flex-wrap items-center gap-1.5">
                        <span
                          class="truncate text-sm font-medium text-base-content"
                          >{{ row.serverKey }}</span
                        >
                        <span
                          ptahBadge
                          appearance="outline"
                          tone="neutral"
                          data-testid="mcp-import-transport"
                          >{{ transportLabel(row.transport) }}</span
                        >
                        @if (row.state !== 'new') {
                          <span
                            ptahBadge
                            [tone]="
                              row.state === 'changed' ? 'warn' : 'neutral'
                            "
                            data-testid="mcp-import-state"
                            >{{ stateLabel(row.state) }}</span
                          >
                        }
                        @if (row.duplicatesOf.length > 0) {
                          <span
                            ptahBadge
                            tone="info"
                            data-testid="mcp-import-duplicate"
                            >Already in Ptah:
                            {{ row.duplicatesOf.join(', ') }}</span
                          >
                        }
                      </span>
                      <span
                        class="block break-all font-mono text-[11px] text-base-content-muted"
                        data-testid="mcp-import-origin"
                        >{{ providerLabel(row.provider) }} ·
                        {{ row.configPath }}</span
                      >
                      @for (blocker of row.blockers; track blocker.code) {
                        <span
                          class="block text-[11px] text-warning"
                          data-testid="mcp-import-blocker-row"
                        >
                          <span data-testid="mcp-import-blocker">{{
                            blocker.message
                          }}</span>
                          @if (blocker.variables?.length) {
                            <span data-testid="mcp-import-blocker-variables"
                              >({{ blocker.variables?.join(', ') }})</span
                            >
                          }
                        </span>
                      }
                    </span>
                  </label>
                </li>
              }
            </ul>
          }

          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              ptahButton
              size="xs"
              data-testid="mcp-import-select-all"
              [disabled]="store.selectableVisible().length === 0"
              (click)="store.selectAllVisible()"
            >
              Select all
            </button>
            <button
              type="button"
              ptahButton
              size="xs"
              data-testid="mcp-import-clear"
              [disabled]="store.selected().size === 0"
              (click)="store.clearSelection()"
            >
              Clear
            </button>
            @if (store.hiddenCount() > 0 || store.showAll()) {
              <button
                type="button"
                ptahButton
                size="xs"
                data-testid="mcp-import-show-all"
                (click)="toggleShowAll()"
              >
                {{
                  store.showAll()
                    ? 'Hide already imported'
                    : 'Show already imported (' + store.hiddenCount() + ')'
                }}
              </button>
            }
          </div>
          @if (store.selectionLimitReached()) {
            <p
              class="text-[11px] text-warning"
              role="status"
              data-testid="mcp-import-limit"
            >
              You can import up to {{ maxServers }} servers at a time.
            </p>
          }

          <fieldset class="space-y-1.5" data-testid="mcp-import-scope">
            <legend
              class="text-[11px] font-medium uppercase tracking-wide text-base-content-muted"
            >
              Import into
            </legend>
            <label class="flex cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="radio"
                name="mcp-import-scope"
                value="workspace"
                data-testid="mcp-import-scope-workspace"
                [checked]="scope() === 'workspace'"
                [disabled]="!store.hasWorkspace()"
                (change)="scope.set('workspace')"
              />
              This workspace
            </label>
            <label class="flex cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="radio"
                name="mcp-import-scope"
                value="global"
                data-testid="mcp-import-scope-global"
                [checked]="scope() === 'global'"
                (change)="scope.set('global')"
              />
              All workspaces
            </label>
          </fieldset>

          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              ptahButton
              variant="primary"
              size="sm"
              data-testid="mcp-import-import"
              [disabled]="!canImport()"
              (click)="runImport()"
            >
              @if (store.importing()) {
                <span
                  class="loading loading-spinner loading-xs"
                  aria-hidden="true"
                ></span>
                Importing…
              } @else {
                Import selected ({{ store.selected().size }})
              }
            </button>
            @if (store.outcome(); as outcome) {
              <p
                class="text-xs text-base-content"
                role="status"
                data-testid="mcp-import-outcome"
              >
                {{ outcomeText(outcome) }}
              </p>
            }
          </div>

          @if (store.error(); as message) {
            <p
              role="alert"
              class="rounded-md border border-error/40 bg-error/10 px-3 py-2 text-xs text-base-content"
              data-testid="mcp-import-import-error"
            >
              {{ message }}
            </p>
          }
        }
      }
    </section>
  `,
})
export class McpImportSectionComponent {
  protected readonly store = inject(McpImportStore);
  /** The import request limit, shown when a tick is refused. */
  protected readonly maxServers = MCP_IMPORT_MAX_SERVERS;
  /** Where an import goes; forced to global when no folder is open. */
  protected readonly scope = signal<CapabilityScope>(
    this.store.hasWorkspace() ? 'workspace' : 'global',
  );

  protected readonly summary = computed((): string => {
    const rows = this.store.candidates();
    const files = this.store.sources().filter((s) => s.status === 'ok').length;
    const counts = {
      total: rows.length,
      new: rows.filter((row) => row.state === 'new').length,
      changed: rows.filter((row) => row.state === 'changed').length,
      imported: rows.filter((row) => row.state === 'imported').length,
    };
    const parts = [
      `${counts.total} ${counts.total === 1 ? 'server' : 'servers'} in ${files} ${files === 1 ? 'file' : 'files'}`,
    ];
    if (counts.new > 0) parts.push(`${counts.new} new`);
    if (counts.changed > 0) parts.push(`${counts.changed} changed`);
    if (counts.imported > 0) parts.push(`${counts.imported} already imported`);
    return parts.join(' · ');
  });

  protected readonly canImport = computed(
    (): boolean =>
      this.store.selected().size > 0 &&
      !this.store.importing() &&
      (this.scope() === 'global' || this.store.hasWorkspace()),
  );

  protected startScan(): void {
    void this.store.scan();
  }

  protected toggleShowAll(): void {
    this.store.showAll.update((value) => !value);
  }

  protected runImport(): void {
    void this.store.importSelected(this.scope());
  }

  protected providerLabel(provider: McpImportProviderId): string {
    return MCP_IMPORT_PROVIDER_LABELS[provider];
  }

  protected transportLabel(transport: McpImportCandidate['transport']): string {
    return TRANSPORT_LABELS[transport];
  }

  protected stateLabel(
    state: Exclude<McpImportCandidate['state'], 'new'>,
  ): string {
    return STATE_LABELS[state];
  }

  protected sourceText(status: McpImportSourceStatus, count: number): string {
    if (status === 'missing') return 'not found';
    if (status === 'error') return 'could not be read';
    return `${count} ${count === 1 ? 'server' : 'servers'}`;
  }

  protected outcomeText(outcome: {
    imported: number;
    updated: number;
    unchanged: number;
    failed: number;
  }): string {
    const parts: string[] = [];
    if (outcome.imported > 0) parts.push(`${outcome.imported} imported`);
    if (outcome.updated > 0) parts.push(`${outcome.updated} updated`);
    if (outcome.unchanged > 0)
      parts.push(`${outcome.unchanged} already in Ptah`);
    if (outcome.failed > 0) parts.push(`${outcome.failed} failed`);
    return parts.length === 0 ? 'Nothing changed.' : parts.join(' · ');
  }
}
