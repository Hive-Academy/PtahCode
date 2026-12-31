import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  untracked,
  viewChild,
} from '@angular/core';
import { DOCUMENT, DatePipe } from '@angular/common';
import { AppStateManager } from '@ptah-extension/core';
import {
  PtahButtonDirective,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';
import { MemoryQuarantineStateService } from '../services/memory-quarantine-state.service';
import { MemoryStateService } from '../services/memory-state.service';

/** Last path segment, so a row names its workspace without the full path. */
function folderName(path: string | null): string {
  if (path === null) return 'No workspace';
  const parts = path.split(/[\\/]+/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? path;
}

/**
 * Review and restore the memories that the quarantine rules withheld from every
 * agent-facing read. It lives on the Health tab next to the counts that
 * announce these rows, and it follows the scope switch of the Memory page.
 */
@Component({
  selector: 'ptah-memory-quarantine-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, PtahButtonDirective, PtahStatePanelComponent],
  template: `
    <section
      class="space-y-3"
      aria-labelledby="memory-quarantine-heading"
      data-testid="memory-quarantine-panel"
    >
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2
          #heading
          id="memory-quarantine-heading"
          tabindex="-1"
          class="flex items-center gap-2 text-sm font-medium text-base-content-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ptah-focus"
        >
          Quarantined memories
          @if (state.status() === 'ready') {
            <span
              class="font-normal tabular-nums"
              data-testid="memory-quarantine-count"
              >({{ state.total() }})</span
            >
          }
        </h2>
        <div class="ml-auto flex items-center gap-2">
          <button
            type="button"
            ptahButton
            variant="ghost"
            size="md"
            [disabled]="state.status() === 'loading' || state.restoring()"
            (click)="state.load()"
            data-testid="memory-quarantine-reload"
          >
            Reload
          </button>
          <button
            type="button"
            ptahButton
            variant="primary"
            size="md"
            [disabled]="state.selectedCount() === 0 || state.restoring()"
            [busy]="state.restoring()"
            (click)="onRestoreSelected()"
            data-testid="memory-quarantine-restore-selected"
          >
            Restore selected ({{ state.selectedCount() }})
          </button>
        </div>
      </div>
      <p class="text-sm text-base-content-muted">
        Agents never read these memories. Restore the ones that are fine, and
        they return to search, the list and the graph.
      </p>

      <div
        role="status"
        aria-live="polite"
        data-testid="memory-quarantine-live"
      >
        @if (state.notice(); as notice) {
          <p
            class="rounded-lg border border-surface-border-strong px-3 py-2 text-sm"
            data-testid="memory-quarantine-notice"
          >
            {{ notice }}
          </p>
        }
      </div>
      @if (state.error(); as error) {
        <p
          class="rounded-lg border border-error/40 bg-error/5 px-3 py-2 text-sm text-error"
          role="alert"
          data-testid="memory-quarantine-error"
        >
          {{ error }}
        </p>
      }

      @if (state.status() === 'loading' && state.items().length === 0) {
        <ptah-state-panel
          state="loading"
          title="Loading quarantined memories"
        />
      } @else if (state.status() === 'ready' && state.items().length === 0) {
        <ptah-state-panel
          state="empty"
          title="Nothing is quarantined"
          body="No memory is held back from agents in this scope."
        />
      } @else if (state.items().length > 0) {
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            [checked]="state.allSelected()"
            [indeterminate]="state.selectedCount() > 0 && !state.allSelected()"
            [disabled]="state.restoring()"
            (change)="state.toggleAll()"
            data-testid="memory-quarantine-select-all"
          />
          Select all {{ state.items().length }} shown
        </label>
        <ul
          class="divide-y divide-surface-border-strong rounded-xl border border-surface-border-strong"
          aria-label="Quarantined memories"
        >
          @for (item of state.items(); track item.id) {
            <li
              class="flex items-start gap-3 p-3"
              data-testid="memory-quarantine-row"
            >
              <input
                type="checkbox"
                class="mt-1"
                [checked]="state.selected().has(item.id)"
                [disabled]="state.restoring()"
                [attr.aria-label]="
                  'Select ' + (item.subject || 'untitled memory')
                "
                (change)="state.toggle(item.id)"
              />
              <div class="min-w-0 flex-1 space-y-1">
                <p class="text-sm font-medium break-words">
                  {{ item.subject || 'Untitled' }}
                </p>
                <p class="line-clamp-2 text-sm break-words">
                  {{ item.excerpt }}
                </p>
                <p class="text-sm text-base-content-muted">
                  {{ item.kind }} · {{ item.tier }}
                  @if (showWorkspace()) {
                    ·
                    <span [attr.title]="item.workspaceRoot">{{
                      folder(item.workspaceRoot)
                    }}</span>
                  }
                  ·
                  <span data-testid="memory-quarantine-reason">{{
                    item.reason || 'No reason recorded'
                  }}</span>
                  · held {{ item.quarantinedAt | date: 'mediumDate' }}
                </p>
              </div>
              <button
                type="button"
                ptahButton
                variant="outline"
                size="md"
                [disabled]="state.restoring()"
                [attr.aria-label]="
                  'Restore ' + (item.subject || 'untitled memory')
                "
                (click)="onRestoreOne(item.id)"
                data-testid="memory-quarantine-restore"
              >
                Restore
              </button>
            </li>
          }
        </ul>
        <div class="flex items-center gap-3 text-sm text-base-content-muted">
          <span data-testid="memory-quarantine-shown"
            >Showing {{ state.items().length }} of {{ state.total() }}</span
          >
          @if (state.hasMore()) {
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="md"
              [disabled]="state.loadingMore() || state.restoring()"
              [busy]="state.loadingMore()"
              (click)="state.loadMore()"
              data-testid="memory-quarantine-more"
            >
              Load more
            </button>
          }
        </div>
      }
    </section>
  `,
})
export class MemoryQuarantinePanelComponent {
  protected readonly state = inject(MemoryQuarantineStateService);
  private readonly memory = inject(MemoryStateService);
  private readonly appState = inject(AppStateManager);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);

  protected readonly showWorkspace = computed(
    () => this.memory.scopeFilter() === 'all',
  );
  protected readonly folder = folderName;

  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly workspacePath = computed(
    () => this.appState.workspaceInfo()?.path ?? null,
  );

  public constructor() {
    // Read on open, and again when the scope or the workspace changes.
    effect(() => {
      void this.memory.scopeFilter();
      void this.workspacePath();
      untracked(() => void this.state.load());
    });
  }

  protected async onRestoreOne(id: string): Promise<void> {
    await this.state.restoreOne(id);
    this.recoverFocus();
  }

  protected async onRestoreSelected(): Promise<void> {
    await this.state.restoreSelected();
    this.recoverFocus();
  }

  /**
   * The clicked button can leave the page with its row, whatever the count that
   * came back. After the next render, focus the heading if focus was lost.
   */
  private recoverFocus(): void {
    afterNextRender(
      () => {
        const active = this.document.activeElement;
        if (!active || active === this.document.body) {
          this.heading()?.nativeElement.focus();
        }
      },
      { injector: this.injector },
    );
  }
}
