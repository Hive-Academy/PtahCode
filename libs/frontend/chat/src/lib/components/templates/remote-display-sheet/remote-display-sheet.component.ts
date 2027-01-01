import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  input,
  linkedSignal,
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

const LINK_ERROR_MS = 5000;

/** Requests of the shown tab that wait for an answer in the chat. */
export interface RemoteDisplayNeedsYou {
  readonly questions: number;
  readonly permissions: number;
}

/**
 * The display panel in the page, for a paired browser that cannot have the
 * detached Display window. It renders the view the window would get and applies
 * panel actions to the dock through `DisplayWindowSync`.
 *
 * On a narrow view it covers the chat (`overlay`); otherwise it is a column on
 * the right. The parent mounts it only while the dock is open.
 *
 * Artifact content has no remote transport yet, so an artifact shows a note
 * instead of its frame and the panel gets no artifacts. The link error and its
 * timer, the fullscreen handler and the artifact reload are reachable only once
 * reports can load on a paired browser; they wait for the report PR.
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
        type="button"
        ptahButton
        variant="ghost"
        size="sm"
        class="!min-h-11 !min-w-11"
        data-testid="remote-display-pin"
        [selected]="view().pinned"
        (click)="togglePin()"
      >
        Keep current view
      </button>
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
    <!-- The status element stays mounted: a live region announces only changes. -->
    <div
      data-testid="remote-display-needs-you"
      [class]="
        needsYouText() === null
          ? ''
          : 'flex shrink-0 items-center gap-2 border-b border-warning/70 bg-warning/15 px-3 py-1'
      "
    >
      <p
        role="status"
        aria-live="polite"
        class="m-0 min-w-0 flex-1 text-sm font-semibold"
      >
        {{ needsYouText() }}
      </p>
      @if (needsYouText() !== null) {
        <button
          type="button"
          ptahButton
          variant="primary"
          size="sm"
          class="!min-h-11 !min-w-11 shrink-0"
          data-testid="remote-display-go-to-chat"
          (click)="close()"
        >
          Go to chat
        </button>
      }
    </div>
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
            (click)="showOthers(key)"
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
          Display failed to load. Reload the page to try again.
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
  /** A cover hides the cards of these requests, so it names them. */
  readonly needsYou = input<RemoteDisplayNeedsYou>({
    questions: 0,
    permissions: 0,
  });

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
  /** Only for a cover: beside the chat, the cards stay visible and usable. */
  protected readonly needsYouText = computed(() => {
    if (!this.overlay()) return null;
    const { questions, permissions } = this.needsYou();
    const total = questions + permissions;
    if (total === 0) return null;
    if (total > 1) return `Ptah needs you: ${total} requests are waiting.`;
    return questions === 1
      ? 'Ptah needs you: a question is waiting.'
      : 'Ptah needs you: a permission request is waiting.';
  });
  /** Belongs to the shown tab: a direct tab switch keeps this instance. */
  protected readonly linkError = linkedSignal({
    source: this.tabId,
    computation: () => false,
  });
  private linkErrorTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    let opener = this.document.activeElement;
    // Covering makes the chat inert, so the focus moves in: on mount and when
    // a column turns into a cover. A column leaves the focus where it is, and
    // focus outside this chat view (another pane) is never taken.
    const takeFocus = (): void => {
      if (!this.overlay()) return;
      const active = this.document.activeElement;
      if (host.contains(active)) return;
      if (active !== null && active !== this.document.body) {
        if (!host.parentElement?.contains(active)) return;
        opener = active;
      }
      this.closeButton().nativeElement.focus();
    };
    afterRenderEffect(() => {
      // A change of these removes the focused button or panel: check again.
      this.artifactOnly();
      this.otherKey();
      takeFocus();
    });
    // The row goes away with its button when the request is settled elsewhere.
    // Its arrival must not move the focus: that would interrupt its message.
    afterRenderEffect(() => {
      if (this.needsYouText() === null) takeFocus();
    });
    inject(DestroyRef).onDestroy(() => {
      this.clearLinkErrorTimer();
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

  /** The clicked button goes away with the note, so the focus moves first. */
  protected showOthers(key: string): void {
    this.closeButton().nativeElement.focus();
    this.select(key);
  }

  protected togglePin(): void {
    this.sync.applyAction(this.dock(), this.tabId(), {
      type: 'pin',
      pinned: !this.view().pinned,
    });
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
    const refused = !this.vscode.openExternalLinkFallback(url);
    this.clearLinkErrorTimer();
    this.linkError.set(refused);
    if (!refused) return;
    this.linkErrorTimer = setTimeout(() => {
      this.linkError.set(false);
      this.linkErrorTimer = null;
    }, LINK_ERROR_MS);
  }

  private clearLinkErrorTimer(): void {
    if (this.linkErrorTimer !== null) clearTimeout(this.linkErrorTimer);
    this.linkErrorTimer = null;
  }

  protected reloadArtifacts(): void {
    void this.artifacts.reload(this.tabId());
  }
}
