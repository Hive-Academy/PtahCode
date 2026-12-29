import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';

import type {
  IndexingActionMessage,
  IndexingUiState,
} from '@ptah-extension/workspace-indexing';
import { PtahButtonDirective } from '@ptah-extension/ui';

@Component({
  selector: 'ptah-memory-indexing-banner',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PtahButtonDirective],
  template: `
    @let message = actionMessage();
    @if (message) {
      <div
        class="flex min-h-10 items-center rounded-xl border px-3 py-1.5 text-sm"
        [class]="
          message.tone === 'error'
            ? 'border-error/40 bg-error/5 text-error'
            : 'border-info/40 bg-info/5'
        "
        role="alert"
        data-testid="memory-banner-action-message"
      >
        {{ message.text }}
      </div>
    }
    @if (showStateBanner()) {
      @let banner = state();
      @switch (banner.kind) {
        @case ('never-indexed') {
          <div
            class="flex min-h-10 flex-wrap items-center gap-3 rounded-xl border border-warning/40 bg-warning/5 px-3 py-1.5 text-sm"
            role="status"
            data-testid="memory-banner-never-indexed"
          >
            <span
              class="inline-block size-2 shrink-0 rounded-full bg-state-need"
              aria-hidden="true"
            ></span>
            <span class="min-w-0 flex-1 font-medium">
              This workspace has no code index yet.
            </span>
            <button
              type="button"
              ptahButton
              variant="primary"
              size="xs"
              class="!text-sm"
              [disabled]="!hasWorkspace() || busy()"
              (click)="indexNow.emit()"
              aria-label="Index workspace now"
            >
              @if (busy()) {
                <span class="loading loading-spinner loading-xs"></span>
              }
              Index now
            </button>
          </div>
        }
        @case ('code-only-no-memory') {
          <div
            class="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-xl border border-info/40 bg-info/5 px-3 py-1.5 text-sm"
            role="status"
            data-testid="memory-banner-code-only"
          >
            <span class="font-semibold">
              Code index ready — chat to populate memory
            </span>
            <span class="text-base-content-muted">
              Your codebase is indexed for symbol search ({{
                banner.codeSymbolCount
              }}
              symbols). Memory entries will appear here after your next
              qualifying conversation (5+ turns).
            </span>
          </div>
        }
        @case ('indexing') {
          <div
            class="surface-2 flex min-h-10 flex-wrap items-center gap-3 rounded-xl border border-surface-border px-3 py-1.5 text-sm"
            role="status"
            data-testid="memory-banner-indexing"
          >
            <span
              class="inline-block size-2 shrink-0 rounded-full bg-state-run"
              aria-hidden="true"
            ></span>
            <span class="font-semibold">
              @if (banner.totalKnown) {
                Indexing code {{ banner.percent }} %
              } @else {
                Indexing code…
              }
            </span>
            @if (banner.processed !== undefined && banner.total !== undefined) {
              <span class="font-mono tabular-nums text-base-content-muted">
                · {{ banner.processed.toLocaleString('en-US') }} of
                {{ banner.total.toLocaleString('en-US') }} files
              </span>
            }
            <span class="flex-1"></span>
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="xs"
              class="!text-sm"
              (click)="cancelIndex.emit()"
              aria-label="Cancel indexing"
            >
              Cancel
            </button>
          </div>
        }
        @case ('paused') {
          <div
            class="flex min-h-10 flex-wrap items-center gap-2 rounded-xl border border-warning/40 bg-warning/5 px-3 py-1.5 text-sm"
            role="status"
            data-testid="memory-banner-paused"
          >
            <span
              class="inline-block size-2 shrink-0 rounded-full bg-state-need"
              aria-hidden="true"
            ></span>
            <span class="min-w-0 flex-1 font-medium">
              Code indexing is paused at {{ banner.percent }} %.
            </span>
            <div class="flex shrink-0 items-center gap-2">
              <button
                type="button"
                ptahButton
                variant="primary"
                size="xs"
                class="!text-sm"
                (click)="resumeIndex.emit()"
              >
                Resume
              </button>
              <button
                type="button"
                ptahButton
                variant="ghost"
                size="xs"
                class="!text-sm"
                (click)="cancelIndex.emit()"
              >
                Cancel
              </button>
            </div>
          </div>
        }
        @case ('stale') {
          <div
            class="flex min-h-10 flex-wrap items-center gap-2 rounded-xl border border-warning/40 bg-warning/5 px-3 py-1.5 text-sm"
            role="status"
            data-testid="memory-banner-stale"
          >
            <span
              class="inline-block size-2 shrink-0 rounded-full bg-state-need"
              aria-hidden="true"
            ></span>
            <span class="min-w-0 flex-1">
              <span class="font-semibold">Code index is out of date.</span>
              <span class="text-base-content-muted">
                Workspace changed since last index.
              </span>
            </span>
            <div class="flex shrink-0 items-center gap-2">
              <button
                type="button"
                ptahButton
                variant="primary"
                size="xs"
                class="!text-sm"
                [disabled]="!hasWorkspace() || busy()"
                (click)="indexNow.emit()"
              >
                Re-index
              </button>
              @if (canDismissStale()) {
                <button
                  type="button"
                  ptahButton
                  variant="ghost"
                  size="xs"
                  class="!text-sm"
                  [disabled]="!hasWorkspace() || busy()"
                  (click)="dismissStale.emit()"
                >
                  Dismiss
                </button>
              }
            </div>
          </div>
        }
        @case ('error') {
          <div
            class="flex min-h-10 flex-wrap items-center gap-3 rounded-xl border border-error/40 bg-error/5 px-3 py-1.5 text-sm"
            role="status"
            data-testid="memory-banner-error"
          >
            <span
              class="inline-block size-2 shrink-0 rounded-full bg-state-err"
              aria-hidden="true"
            ></span>
            <span class="min-w-0 flex-1 font-medium text-error">
              Code indexing failed. Details are in Code index → Advanced
              indexing.
            </span>
            <button
              type="button"
              ptahButton
              variant="primary"
              size="xs"
              class="!text-sm"
              [disabled]="!hasWorkspace() || busy()"
              (click)="indexNow.emit()"
            >
              Index now
            </button>
          </div>
        }
      }
    }
  `,
})
export class MemoryIndexingBannerComponent {
  public readonly state = input.required<IndexingUiState>();
  public readonly hasWorkspace = input<boolean>(false);
  public readonly busy = input<boolean>(false);
  public readonly actionMessage = input<IndexingActionMessage | null>(null);
  public readonly showStateBanner = input<boolean>(true);
  /** Dismissing the out-of-date notice is host-only; a remote client has no button. */
  public readonly canDismissStale = input<boolean>(true);

  public readonly indexNow = output<void>();
  public readonly resumeIndex = output<void>();
  public readonly cancelIndex = output<void>();
  public readonly dismissStale = output<void>();
}
