import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { LucideAngularModule, TriangleAlert } from 'lucide-angular';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahSkeletonComponent,
} from '@ptah-extension/ui';
import {
  MCP_IMPORT_ALREADY_RECORDED_COPY,
  MCP_IMPORT_CALL_FAILURE_COPY,
  MCP_IMPORT_MAX_SERVERS,
  MCP_IMPORT_PROVIDER_LABELS,
  type CapabilityScope,
  type McpImportCandidate,
  type McpImportDisplay,
  type McpImportProviderId,
  type McpImportSourceStatus,
} from '@ptah-extension/shared';

import {
  importNeedsApproval,
  McpImportStore,
  type McpImportOutcome,
} from '../../data/mcp-import.store';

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
 * Quotes a part that is empty or has a space or a quote, and escapes quotes and
 * backslashes inside it, so the shown line splits into arguments one way only.
 */
function quotePart(part: string): string {
  return part === '' || /[\s"]/.test(part)
    ? `"${part.replace(/["\\]/g, '\\$&')}"`
    : part;
}

/**
 * McpImportSectionComponent — "Import from your CLIs" on the Installed MCP
 * servers page (GitHub issue #1503).
 *
 * Scan reads the MCP config files of Claude Code, Codex, Antigravity (agy),
 * Copilot and Cursor, and only runs when the user asks for it. Each found
 * server is listed with its source file, its transport, what it would run (the
 * command and arguments, or the address), a duplicate badge when Ptah already
 * serves the same URL or the same command and args, and any blocker. The user
 * ticks servers, chooses a scope and presses Import; the host records Ptah
 * intents so the gateway serves them to every session and CLI lane.
 *
 * Nothing here writes a native CLI config: the scan is read only, and the
 * import writes Ptah's own intent store and secret store.
 *
 * SECURITY: the rows print {@link McpImportDisplay} and nothing else of a
 * config. It carries environment and header NAMES without values, and the host
 * has already masked each part of the command or address that looks secret.
 */
@Component({
  selector: 'ptah-mcp-import-section',
  standalone: true,
  imports: [
    LucideAngularModule,
    PtahButtonDirective,
    PtahBadgeDirective,
    PtahCheckboxDirective,
    PtahSkeletonComponent,
  ],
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
            [busy]="store.refreshing()"
            [disabled]="store.importing()"
            (click)="startScan()"
          >
            {{ store.refreshing() ? 'Scanning…' : 'Scan again' }}
          </button>
        }
      </div>

      @switch (store.state()) {
        @case ('idle') {
          <div class="space-y-2" data-testid="mcp-import-idle">
            <p class="text-xs text-base-content">
              Ptah reads no config file until you scan.
            </p>
            <button
              type="button"
              ptahButton
              variant="primary"
              size="sm"
              data-testid="mcp-import-scan"
              (click)="startScan()"
            >
              Scan your CLIs
            </button>
          </div>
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
            <ptah-skeleton [lines]="2" size="lg" />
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
              {{ emptyText() }}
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
                      [attr.aria-describedby]="'mcp-import-display-' + $index"
                      (change)="onToggle(row.id, $event)"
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
                      @if (row.state === 'changed') {
                        <span
                          class="flex items-start gap-1.5 text-xs text-base-content"
                        >
                          <lucide-angular
                            [img]="WarningIcon"
                            class="mt-px h-3.5 w-3.5 shrink-0 text-warning"
                            aria-hidden="true"
                          />
                          <span
                            class="min-w-0 break-words"
                            data-testid="mcp-import-changed-reason"
                            >{{ changedText }}</span
                          >
                        </span>
                      }
                      @for (blocker of row.blockers; track blocker.code) {
                        <span
                          class="flex items-start gap-1.5 text-xs text-base-content"
                          data-testid="mcp-import-blocker-row"
                        >
                          <lucide-angular
                            [img]="WarningIcon"
                            class="mt-px h-3.5 w-3.5 shrink-0 text-warning"
                            aria-hidden="true"
                          />
                          <span
                            class="min-w-0 break-words"
                            data-testid="mcp-import-blocker"
                            >{{ blocker.message }}</span
                          >
                        </span>
                      }
                    </span>
                  </label>
                  <!-- Outside the label, so selecting the text ticks nothing. -->
                  <div
                    class="mt-1.5 space-y-1 pl-6 text-xs text-base-content-muted"
                    [id]="'mcp-import-display-' + $index"
                    data-testid="mcp-import-display"
                  >
                    @if (endpointText(row.display); as endpoint) {
                      <!-- Scrolls when very long: nothing is cut off unseen. -->
                      <code
                        class="block max-h-32 overflow-y-auto whitespace-pre-wrap break-all rounded bg-base-200/60 px-2 py-1 font-mono text-xs text-base-content"
                        data-testid="mcp-import-endpoint"
                        >{{ endpoint }}</code
                      >
                    }
                    @if (row.display.envNames.length > 0) {
                      <p class="break-words" data-testid="mcp-import-env-names">
                        Environment variables:
                        <span class="break-all font-mono text-base-content">{{
                          row.display.envNames.join(', ')
                        }}</span>
                      </p>
                    }
                    @if (row.display.headerNames.length > 0) {
                      <p
                        class="break-words"
                        data-testid="mcp-import-header-names"
                      >
                        Headers:
                        <span class="break-all font-mono text-base-content">{{
                          row.display.headerNames.join(', ')
                        }}</span>
                      </p>
                    }
                  </div>
                </li>
              }
            </ul>
          }

          @if (store.candidates().length > 0) {
            <div class="flex flex-wrap items-center gap-2">
              <button
                type="button"
                ptahButton
                size="xs"
                data-testid="mcp-import-select-all"
                [disabled]="store.bulkSelectable().length === 0"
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
              <!-- Always in the DOM, so a screen reader announces the change. -->
              <p
                class="text-xs text-base-content"
                role="status"
                data-testid="mcp-import-limit"
              >
                {{ limitText() }}
              </p>
            </div>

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
                  class="radio radio-xs"
                  [attr.aria-describedby]="
                    store.hasWorkspace() ? null : 'mcp-import-scope-hint'
                  "
                  data-testid="mcp-import-scope-workspace"
                  [checked]="scope() === 'workspace'"
                  [disabled]="!store.hasWorkspace()"
                  (change)="chosenScope.set('workspace')"
                />
                This workspace
              </label>
              <label class="flex cursor-pointer items-center gap-1.5 text-xs">
                <input
                  type="radio"
                  name="mcp-import-scope"
                  value="global"
                  class="radio radio-xs"
                  data-testid="mcp-import-scope-global"
                  [checked]="scope() === 'global'"
                  (change)="chosenScope.set('global')"
                />
                All workspaces
              </label>
              @if (!store.hasWorkspace()) {
                <p
                  id="mcp-import-scope-hint"
                  class="text-xs text-base-content-muted"
                  data-testid="mcp-import-scope-hint"
                >
                  {{ noWorkspaceText }}
                </p>
              }
            </fieldset>

            <div class="flex flex-wrap items-center gap-2">
              <button
                type="button"
                ptahButton
                variant="primary"
                size="sm"
                data-testid="mcp-import-import"
                [busy]="store.importing()"
                [disabled]="!store.importing() && !canImport()"
                (click)="runImport()"
              >
                {{
                  store.importing()
                    ? 'Importing…'
                    : 'Import selected (' + store.selected().size + ')'
                }}
              </button>
              @if (hasApprovalRows()) {
                <p
                  class="min-w-0 text-xs text-base-content-muted"
                  data-testid="mcp-import-approval-hint"
                >
                  Local commands and servers with stored secrets are not served
                  until you approve them in the Installed tab.
                </p>
              }
            </div>
          }

          <!-- Always in the DOM, so a screen reader announces the result. -->
          <div
            class="space-y-1.5"
            [class.sr-only]="store.outcome() === null"
            role="status"
            data-testid="mcp-import-outcome-status"
          >
            @if (store.outcome(); as outcome) {
              <p
                class="text-xs text-base-content"
                data-testid="mcp-import-outcome"
              >
                {{ outcomeText(outcome) }}
              </p>
              @if (outcome.waitsForApproval) {
                <p
                  class="text-xs text-base-content"
                  data-testid="mcp-import-outcome-approval"
                >
                  Local commands and servers with stored secrets wait for your
                  approval in the Installed tab before they start.
                </p>
              }
              @if (outcome.issues.length > 0) {
                <ul class="space-y-1" aria-label="Servers not imported">
                  @for (issue of outcome.issues; track issue.id) {
                    <li
                      class="flex items-start gap-1.5 text-xs text-base-content"
                      data-testid="mcp-import-issue"
                    >
                      <lucide-angular
                        [img]="WarningIcon"
                        class="mt-px h-3.5 w-3.5 shrink-0 text-warning"
                        aria-hidden="true"
                      />
                      <span class="min-w-0 break-words"
                        ><span class="font-medium">{{ issue.name }}</span
                        >: {{ issue.message }}</span
                      >
                    </li>
                  }
                </ul>
              }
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
  protected readonly WarningIcon = TriangleAlert;
  protected readonly noWorkspaceText = MCP_IMPORT_CALL_FAILURE_COPY.noWorkspace;
  /** Why a changed row has no tick: Ptah's own record comes first. */
  protected readonly changedText = MCP_IMPORT_ALREADY_RECORDED_COPY;
  /** What the user picked; {@link scope} is what an import uses. */
  protected readonly chosenScope = signal<CapabilityScope>('workspace');
  /** Where an import goes; forced to global while no folder is open. */
  protected readonly scope = computed((): CapabilityScope =>
    this.store.hasWorkspace() ? this.chosenScope() : 'global',
  );

  protected readonly limitText = computed((): string =>
    this.store.selectionLimitReached()
      ? `You can import up to ${MCP_IMPORT_MAX_SERVERS} servers at a time. Import these first, or clear some.`
      : '',
  );

  /** Why the list is empty: no file, no server in the files, or none new. */
  protected readonly emptyText = computed((): string => {
    if (this.store.noFiles()) return 'No MCP config files found for your CLIs.';
    if (this.store.candidates().length === 0)
      return 'No MCP servers found in the config files of your CLIs.';
    return 'Nothing new to import.';
  });

  protected readonly hasApprovalRows = computed((): boolean =>
    this.store.candidates().some(importNeedsApproval),
  );

  protected readonly summary = computed((): string => {
    const rows = this.store.candidates();
    const sources = this.store.sources();
    const files = sources.filter((s) => s.status === 'ok').length;
    const unreadable = sources.filter((s) => s.status === 'error').length;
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
    if (unreadable > 0)
      parts.push(
        `${unreadable} ${unreadable === 1 ? 'file' : 'files'} could not be read`,
      );
    return parts.join(' · ');
  });

  protected readonly canImport = computed(
    (): boolean =>
      this.store.selected().size > 0 &&
      !this.store.importing() &&
      !this.store.refreshing(),
  );

  protected startScan(): void {
    void this.store.scan();
  }

  /**
   * Tick or untick a row. The browser flips the box before the store decides,
   * and a refused tick changes no signal, so the binding would never write the
   * box back: it is synced here.
   */
  protected onToggle(id: string, event: Event): void {
    this.store.toggle(id);
    if (event.target instanceof HTMLInputElement) {
      event.target.checked = this.store.selected().has(id);
    }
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

  /** The command line or the address, as the host prepared it for display. */
  protected endpointText(display: McpImportDisplay): string {
    if (display.url !== undefined) return display.url;
    return [display.command, ...(display.args ?? [])]
      .filter((part) => part !== undefined)
      .map(quotePart)
      .join(' ');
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

  protected outcomeText(outcome: McpImportOutcome): string {
    const parts: string[] = [];
    if (outcome.imported > 0) parts.push(`${outcome.imported} imported`);
    if (outcome.updated > 0) parts.push(`${outcome.updated} updated`);
    if (outcome.unchanged > 0)
      parts.push(`${outcome.unchanged} already in Ptah`);
    if (outcome.failed > 0) parts.push(`${outcome.failed} failed`);
    if (outcome.skipped > 0) parts.push(`${outcome.skipped} not imported`);
    return parts.length === 0 ? 'Nothing changed.' : parts.join(' · ');
  }
}
