import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
// The panel is named only inside `@defer`, so the compiler loads its entry
// lazily; the type import is erased.
import {
  DisplayPanelComponent,
  type DisplayPanelViewStateChange,
} from '@ptah-extension/chat-ui/display-panel';
import { VSCodeService } from '@ptah-extension/core';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { ArtifactStore } from '../../../services/artifact.store';
import type { DisplayDockState } from '../../../services/display-dock/display-dock.state';
import { DisplayWindowSync } from '../../../services/display-window/display-window-sync.service';
import { selectionForKey } from '../../../services/display-window/display-window-wire';

/**
 * The display panel in the page, for a paired browser that cannot have the
 * detached Display window. It renders the view the window would get and applies
 * panel actions to the dock through `DisplayWindowSync`.
 *
 * On a narrow view it covers the chat (`overlay`); otherwise it is a column on
 * the right. The parent mounts it only while the dock is open.
 *
 * Artifact content has no remote transport yet, so an artifact shows a note
 * instead of its frame and the panel gets no artifacts.
 */
@Component({
  selector: 'ptah-remote-display-sheet',
  standalone: true,
  imports: [DisplayPanelComponent, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class:
      'flex min-h-0 flex-col border-base-content/10 bg-base-100 text-base-content',
    '[class]':
      "overlay() ? 'absolute inset-0 z-20' : 'w-[min(26rem,50%)] shrink-0 border-l'",
    '[attr.role]': "overlay() ? 'dialog' : 'region'",
    'aria-label': 'Display',
    '(keydown.escape)': 'onEscape($event)',
  },
  template: `
    <header
      class="flex shrink-0 items-center gap-2 border-b border-base-content/10 px-3 py-1"
    >
      <h2 class="m-0 min-w-0 flex-1 truncate text-sm font-semibold">Display</h2>
      <button
        #closeButton
        type="button"
        ptahButton
        variant="ghost"
        size="sm"
        class="!min-h-11 !min-w-11"
        aria-label="Close display"
        (click)="close()"
      >
        Close
      </button>
    </header>
    @if (linkError()) {
      <p role="alert" class="m-0 px-3 py-1 text-xs text-error">
        Could not open the link.
      </p>
    }
    @if (artifactOnly()) {
      <div class="flex flex-col items-start gap-2 p-3">
        <p
          class="m-0 text-sm text-base-content-muted"
          role="status"
          data-testid="remote-display-artifact-note"
        >
          This report is not available on this device yet.
        </p>
        @if (otherKey(); as key) {
          <button
            type="button"
            ptahButton
            variant="ghost"
            size="sm"
            class="!min-h-11"
            data-testid="remote-display-show-others"
            (click)="select(key)"
          >
            Show other displays
          </button>
        }
      </div>
    } @else {
      @defer (on immediate) {
        <ptah-display-panel
          class="min-h-0 flex-1"
          [surfaces]="view().surfaces"
          [files]="view().files"
          [open]="view().open"
          [selectedKey]="view().selectedKey"
          [scrollToSelectedOnMount]="view().scrollToSelectedOnMount"
          [pinned]="view().pinned"
          [viewStates]="view().viewStates"
          (selectedKeyChange)="select($event)"
          (fullscreenChange)="onFullscreenChange($event)"
          (viewStateChange)="onViewStateChange($event)"
          (openExternal)="openExternal($event)"
          (retryArtifacts)="reloadArtifacts()"
        />
      } @placeholder {
        <p class="p-3 text-xs text-base-content-muted">Loading display…</p>
      } @error {
        <p class="p-3 text-xs text-error" role="alert">
          Display failed to load.
        </p>
      }
    }
  `,
})
export class RemoteDisplaySheetComponent {
  readonly dock = input.required<DisplayDockState>();
  readonly tabId = input.required<string>();
  /** Cover the whole chat view (a phone) instead of taking a right column. */
  readonly overlay = input(false);

  private readonly sync = inject(DisplayWindowSync);
  private readonly artifacts = inject(ArtifactStore);
  private readonly vscode = inject(VSCodeService);
  private readonly document = inject(DOCUMENT);
  private readonly closeButton =
    viewChild.required<ElementRef<HTMLButtonElement>>('closeButton');

  protected readonly view = computed(() =>
    this.sync.buildView(this.dock(), this.tabId()),
  );
  /** The first item this device can show, for the way out of the note. */
  protected readonly otherKey = computed(
    () => this.view().surfaces[0]?.key ?? this.view().files[0]?.key ?? null,
  );
  /** The selected item, or the only kind of item there is, is an artifact. */
  protected readonly artifactOnly = computed(() => {
    const { selectedKey, artifacts } = this.view();
    if (selectedKey !== null)
      return selectionForKey(selectedKey)?.kind === 'artifact';
    return artifacts.length > 0 && this.otherKey() === null;
  });
  protected readonly linkError = signal(false);

  constructor() {
    const opener = this.document.activeElement;
    afterNextRender(() => {
      // A display the agent opened must not take the focus from the chat.
      if (this.dock().tab(this.tabId()).userOpened)
        this.closeButton().nativeElement.focus();
    });
    inject(DestroyRef).onDestroy(() => {
      // Removing the focused sheet leaves the focus on the body. Focus that
      // the user moved elsewhere stays there.
      const active = this.document.activeElement;
      if (active !== null && active !== this.document.body) return;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    });
  }

  protected close(): void {
    this.dock().close(this.tabId());
  }

  protected onEscape(event: Event): void {
    if (event.defaultPrevented) return;
    event.preventDefault();
    this.close();
  }

  protected select(key: string): void {
    this.sync.applyAction(this.dock(), this.tabId(), { type: 'select', key });
  }

  protected onFullscreenChange(active: boolean): void {
    if (active) return;
    this.sync.applyAction(this.dock(), this.tabId(), {
      type: 'fullscreen-closed',
    });
  }

  protected onViewStateChange(change: DisplayPanelViewStateChange): void {
    this.sync.applyAction(this.dock(), this.tabId(), {
      type: 'view-state',
      surfaceKey: change.surfaceKey,
      viewState: change.viewState,
    });
  }

  /** The device opens the link itself; `false` means the URL was refused. */
  protected openExternal(url: string): void {
    this.linkError.set(!this.vscode.openExternalLinkFallback(url));
  }

  protected reloadArtifacts(): void {
    void this.artifacts.reload(this.tabId());
  }
}
