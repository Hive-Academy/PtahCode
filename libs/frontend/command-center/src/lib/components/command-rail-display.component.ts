import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
// Runtime symbol named only inside `@defer`, so the compiler keeps the
// display-panel chunk lazy for hosts using the inline fallback.
import {
  DisplayPanelComponent,
  type DisplayPanelViewStateChange,
} from '@ptah-extension/chat-ui/display-panel';
import {
  ArtifactStore,
  DisplayWindowSync,
  type DisplayDockSelection,
  type DisplayDockState,
  type DisplayDockTabState,
} from '@ptah-extension/chat';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';
import {
  CornerUpLeft,
  LucideAngularModule,
  Monitor,
  MonitorOff,
  MonitorUp,
} from 'lucide-angular';
import type { ArtifactRecord } from '@ptah-extension/shared';
import {
  CommandRailDisplayCardComponent,
  type RailDisplayCardIcon,
  type RailDisplayCardVm,
} from './command-rail-display-card.component';
import { relativeTime } from './command-relative-time';

export type {
  RailDisplayCardVm,
  RailDisplayItemKind,
} from './command-rail-display-card.component';

/**
 * The rail binding's discriminator. Declared here structurally (it equals
 * `CommandRailBinding['kind']`), so this component imports no binding module.
 */
export type RailBindingKind = 'tab' | 'subagent' | 'lane' | 'none';

/** Why a `none` binding is empty; `not-started` only occurs for worker nodes. */
export type RailNoneReason = 'no-session' | 'not-started' | 'ended';

const NO_ARTIFACTS: readonly ArtifactRecord[] = Object.freeze([]);
const NO_SURFACES: DisplayDockTabState['surfaces'] = Object.freeze([]);
const NO_FILES: DisplayDockTabState['files'] = Object.freeze([]);
const NO_VIEW_STATES: DisplayDockTabState['viewStates'] = new Map();
const NO_KEYS: ReadonlySet<string> = new Set();
/**
 * The display panel's artifact strip key prefix, shared with the display window so this component does not value-import the lazy entry.
 */
const ARTIFACT_KEY_PREFIX = 'artifact:';

/** The dock tab fields the card index reads. */
export type RailDisplaySource = Pick<DisplayDockTabState, 'surfaces' | 'files'>;

/** Maps a panel strip key back to the dock selection it denotes. */
function selectionForKey(key: string): DisplayDockSelection {
  if (key.startsWith(ARTIFACT_KEY_PREFIX)) {
    return {
      kind: 'artifact',
      artifactId: key.slice(ARTIFACT_KEY_PREFIX.length),
    };
  }
  if (key.startsWith('file:')) return { kind: 'file', fileKey: key };
  return { kind: 'surface', surfaceKey: key };
}

/** Maps a dock selection to the panel strip key. */
function keyForSelection(selection: DisplayDockSelection): string | null {
  if (selection === null) return null;
  if (selection.kind === 'artifact') {
    return `${ARTIFACT_KEY_PREFIX}${selection.artifactId}`;
  }
  if (selection.kind === 'file') return selection.fileKey;
  if (selection.kind === 'surface') return selection.surfaceKey;
  return null;
}

type DisplayFileKind = DisplayDockTabState['files'][number]['kind'];

const FILE_META: Readonly<
  Partial<Record<DisplayFileKind, { meta: string; icon: RailDisplayCardIcon }>>
> = {
  'markdown-file': { meta: 'Markdown file', icon: 'markdown' },
  'image-file': { meta: 'Image', icon: 'image' },
  'pdf-file': { meta: 'PDF', icon: 'pdf' },
  'html-file': { meta: 'HTML file', icon: 'html' },
};

/** `Date.parse` that maps an unparsable value to `null`. */
function parsedTime(value: string): number | null {
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

type UnmarkedCard = Omit<RailDisplayCardVm, 'isNew'>;

/**
 * The cards in their stable order (spec §4): surfaces by `updatedSeq` then
 * `createdSeq` descending; artifacts by parsed `createdAt` descending
 * (unparsable last), then `revision` descending, then `id`; files in reverse
 * insertion order. Groups are never interleaved.
 */
function orderedCards(
  dock: RailDisplaySource,
  artifacts: readonly ArtifactRecord[],
  now: number,
): UnmarkedCard[] {
  const surfaces = [...dock.surfaces]
    .sort((a, b) => b.updatedSeq - a.updatedSeq || b.createdSeq - a.createdSeq)
    .map<UnmarkedCard>((surface) => ({
      key: surface.key,
      kind: 'surface',
      title: surface.title ?? 'Display',
      meta: 'Display',
      icon: 'display',
      selection: { kind: 'surface', surfaceKey: surface.key },
    }));
  const timed = artifacts.map((artifact) => ({
    artifact,
    time: parsedTime(artifact.createdAt),
  }));
  timed.sort((a, b) => {
    if (a.time !== b.time) {
      if (a.time === null) return 1;
      if (b.time === null) return -1;
      return b.time - a.time;
    }
    const byRevision = b.artifact.revision - a.artifact.revision;
    if (byRevision !== 0) return byRevision;
    return a.artifact.id < b.artifact.id
      ? -1
      : a.artifact.id > b.artifact.id
        ? 1
        : 0;
  });
  const artifactCards = timed.map<UnmarkedCard>(({ artifact, time }) => {
    const age = time === null ? null : relativeTime(time, now);
    return {
      key: `${ARTIFACT_KEY_PREFIX}${artifact.id}`,
      kind: 'artifact',
      title: artifact.title,
      meta: age ? `Artifact, ${age}` : 'Artifact',
      icon: 'artifact',
      selection: { kind: 'artifact', artifactId: artifact.id },
    };
  });
  const files = [...dock.files].reverse().map<UnmarkedCard>((file) => {
    const known = FILE_META[file.kind];
    return {
      key: file.key,
      kind: 'file',
      title: file.title,
      meta: known?.meta ?? 'File',
      icon: known?.icon ?? 'file',
      selection: { kind: 'file', fileKey: file.key },
    };
  });
  return [...surfaces, ...artifactCards, ...files];
}

/**
 * The identity list of the rail Display cards, in card order. The page's
 * per-tab seen sets and unseen counts use it, so they never disagree with
 * the cards on what an item is.
 */
export function railDisplayKeys(
  dock: RailDisplaySource,
  artifacts: readonly ArtifactRecord[],
): string[] {
  return orderedCards(dock, artifacts, 0).map((card) => card.key);
}

/**
 * The rail Display cards for one dock tab. `isNew` marks keys missing from
 * `seenKeys`; without a seen set no card is new.
 */
export function railDisplayCards(
  dock: RailDisplaySource,
  artifacts: readonly ArtifactRecord[],
  now: number,
  seenKeys?: ReadonlySet<string>,
): readonly RailDisplayCardVm[] {
  return orderedCards(dock, artifacts, now).map((card) => ({
    ...card,
    isNew: seenKeys !== undefined && !seenKeys.has(card.key),
  }));
}

/**
 * The rail's Display tab: an index of what the bound tab has displayed
 * (spec §4 Display). Only `tab` bindings have a list; surfaces, artifacts and
 * files carry no agent identity, so a worker binding gets the worker empty
 * state. The desktop shows the card list and opens items in the Display window;
 * other clients keep the inline `ptah-display-panel` below the list.
 */
@Component({
  selector: 'ptah-command-rail-display',
  standalone: true,
  imports: [
    CommandRailDisplayCardComponent,
    DisplayPanelComponent,
    LucideAngularModule,
    PtahAlertComponent,
    PtahButtonDirective,
    PtahStatePanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex h-full min-h-0 flex-col' },
  template: `
    @if (isWorker()) {
      <ptah-state-panel
        class="block py-[var(--ptah-space-6)]"
        state="empty"
        density="compact"
        [icon]="workerIcon"
        body="This agent has not shown anything. Displays from the orchestrator are under the Orchestrator."
        actionLabel="Show orchestrator"
        [actionIcon]="showOrchestratorIcon"
        data-testid="rail-display-worker-empty"
        (action)="showOrchestrator.emit()"
      />
    } @else {
      @if (errors().length > 0) {
        <ptah-alert
          class="mb-2 block"
          tone="error"
          live="assertive"
          [compact]="true"
          data-testid="rail-display-errors"
        >
          @for (error of errors(); track $index) {
            <p class="m-0">{{ error }}</p>
          }
        </ptah-alert>
      }
      @if (cards().length === 0) {
        <ptah-state-panel
          class="block py-[var(--ptah-space-6)]"
          state="empty"
          density="compact"
          [icon]="emptyIcon"
          body="Nothing displayed yet. Tables, charts and files the agent shows appear here."
          data-testid="rail-display-empty"
        />
      } @else {
        @if (window?.detached()) {
          <div class="pb-3" role="status" data-testid="rail-display-detached">
            <ptah-state-panel
              state="empty"
              density="compact"
              [icon]="detachedIcon"
              body="The Display window is open."
            />
          </div>
        }
        @if (newCount() > 0) {
          <p
            class="m-0 pb-2 text-ptah-caption text-base-content-muted"
            data-testid="rail-display-new-count"
          >
            {{ newCount() }} new since you last looked
          </p>
        }
        <ul class="flex flex-col gap-2" aria-label="Displays">
          @for (card of cards(); track card.key) {
            <li>
              <ptah-command-rail-display-card
                [card]="card"
                [selected]="card.key === selectedKey()"
                (activate)="activate(card)"
              />
            </li>
          }
        </ul>
        @if (desktop) {
          <div class="pt-3">
            <button
              type="button"
              ptahButton
              variant="primary"
              size="sm"
              (click)="openWindow()"
            >
              <lucide-angular [img]="openWindowIcon" aria-hidden="true" />
              Open Display window
            </button>
          </div>
        } @else if (!window?.detached()) {
          @if (attempt(); as run) {
            @for (key of [run]; track key) {
              @defer (on immediate) {
                <ptah-display-panel
                  class="mt-3 min-h-0 flex-1"
                  [surfaces]="surfaces()"
                  [artifacts]="artifacts()"
                  [files]="files()"
                  [open]="true"
                  [fullscreenArtifactId]="fullscreenArtifactId()"
                  [selectedKey]="selectedKey()"
                  [scrollToSelectedOnMount]="selectedKey() !== null"
                  [pinned]="tabState()?.pinned ?? false"
                  [viewStates]="viewStates()"
                  (selectedKeyChange)="select($event)"
                  (viewStateChange)="saveViewState($event)"
                  (fullscreenChange)="onFullscreenChange($event)"
                  (openExternal)="openExternal($event)"
                  (retryArtifacts)="reloadArtifacts()"
                />
              } @placeholder {
                <p class="m-0 py-2 text-ptah-hint text-base-content-muted">
                  Loading display…
                </p>
              } @error {
                <ptah-alert
                  class="mt-3 block"
                  tone="error"
                  live="assertive"
                  [compact]="true"
                >
                  Display failed to load.
                  <button
                    alertAction
                    type="button"
                    ptahButton
                    variant="ghost"
                    size="xs"
                    (click)="retry()"
                  >
                    Retry
                  </button>
                </ptah-alert>
              }
            }
          }
        }
      }
    }
  `,
})
export class CommandRailDisplayComponent {
  /** The rail's dock tab id (`railDockTabId`); `null` for any non-tab binding. */
  public readonly tabId = input<string | null>(null);
  /** The page's display dock, shared with the Live embed; `null` outside Electron. */
  public readonly dock = input<DisplayDockState | null>(null);
  public readonly bindingKind = input<RailBindingKind>('none');
  /**
   * The reason of a `none` binding. `not-started` belongs to a worker node
   * (spec §3 table), which gets the worker empty state.
   */
  public readonly noneReason = input<RailNoneReason | null>(null);
  /** The page's seen keys for this tab (same identity as `railDisplayKeys`). */
  public readonly seenKeys = input<ReadonlySet<string>>(NO_KEYS);
  public readonly now = input.required<number>();
  public readonly showOrchestrator = output<void>();

  protected readonly artifactStore = inject(ArtifactStore);
  protected readonly window = inject(DisplayWindowSync, { optional: true });
  private readonly rpc = inject(ClaudeRpcService);
  private readonly vscode = inject(VSCodeService);
  /** A remote client has no Display window, so it keeps the inline panel. */
  protected readonly desktop =
    this.vscode.isElectron &&
    this.vscode.isAvailableRemotely('displayWindow:open');
  protected readonly emptyIcon = Monitor;
  protected readonly workerIcon = MonitorOff;
  protected readonly detachedIcon = MonitorUp;
  protected readonly openWindowIcon = MonitorUp;
  protected readonly showOrchestratorIcon = CornerUpLeft;

  protected readonly isWorker = computed(() => {
    const kind = this.bindingKind();
    return (
      kind === 'subagent' ||
      kind === 'lane' ||
      (kind === 'none' && this.noneReason() === 'not-started')
    );
  });

  /** The bound tab's id, only for a `tab` binding. */
  private readonly boundTabId = computed(() =>
    this.bindingKind() === 'tab' ? this.tabId() : null,
  );

  /** The bound tab's dock state, when there is a dock and a tab. */
  protected readonly tabState = computed(() => {
    const dock = this.dock();
    const id = this.boundTabId();
    return dock && id ? dock.tab(id) : null;
  });
  protected readonly surfaces = computed(
    () => this.tabState()?.surfaces ?? NO_SURFACES,
  );
  protected readonly files = computed(() => this.tabState()?.files ?? NO_FILES);
  protected readonly viewStates = computed(
    () => this.tabState()?.viewStates ?? NO_VIEW_STATES,
  );
  protected readonly fullscreenArtifactId = computed(() => {
    const dock = this.dock();
    const id = this.boundTabId();
    return dock && id ? dock.fullscreenArtifact(id) : null;
  });
  /**
   * The tab's artifacts plus the selected one from any bucket: the publishing
   * session can be routed to another tab id than the bound tab (a resumed or
   * continued session), and the index must still show what is selected.
   */
  protected readonly artifacts = computed<readonly ArtifactRecord[]>(() => {
    const id = this.boundTabId();
    const key = this.selectedKey();
    const selectedArtifactId =
      key !== null && key.startsWith(ARTIFACT_KEY_PREFIX)
        ? key.slice(ARTIFACT_KEY_PREFIX.length)
        : null;
    return id
      ? this.artifactStore.panelArtifacts(id, selectedArtifactId)
      : NO_ARTIFACTS;
  });
  protected readonly cards = computed(() =>
    railDisplayCards(
      { surfaces: this.surfaces(), files: this.files() },
      this.artifacts(),
      this.now(),
      this.seenKeys(),
    ),
  );
  protected readonly newCount = computed(
    () => this.cards().filter((card) => card.isNew).length,
  );

  /** Without a dock the selection is local; a new tab starts with none. */
  private readonly localSelectedKey = linkedSignal<
    string | null,
    string | null
  >({
    source: this.boundTabId,
    computation: () => null,
  });
  /** The open item: the dock's per-tab selection, else the local one. */
  protected readonly selectedKey = computed(() => {
    const state = this.tabState();
    return state ? keyForSelection(state.selection) : this.localSelectedKey();
  });

  protected readonly linkError = signal<string | null>(null);
  /** Window, artifact store and link failures, shown as one alert row. */
  protected readonly errors = computed(() =>
    [
      this.window?.error() ?? null,
      this.artifactStore.lastError(),
      this.linkError(),
    ].filter((error): error is string => !!error),
  );
  /** Rising key that remounts the deferred block for Retry. */
  protected readonly attempt = signal(1);
  private linkErrorTimer: ReturnType<typeof setTimeout> | null = null;

  public constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.linkErrorTimer !== null) clearTimeout(this.linkErrorTimer);
    });
  }

  protected retry(): void {
    this.attempt.update((value) => value + 1);
  }

  /** A card selects its item and, on Electron, opens or focuses the window. */
  protected activate(card: RailDisplayCardVm): void {
    this.select(card.key);
    if (this.desktop) this.openWindow();
  }

  protected openWindow(): void {
    const id = this.boundTabId();
    const dock = this.dock();
    if (dock && id) dock.open(id);
    else if (this.window) void this.window.focus();
  }

  /** The panel's Retry on a missing artifact: list the tab's artifacts again. */
  protected reloadArtifacts(): void {
    const id = this.boundTabId();
    if (id) void this.artifactStore.reload(id);
  }

  protected select(key: string): void {
    const dock = this.dock();
    const id = this.boundTabId();
    if (dock && id) dock.select(id, selectionForKey(key));
    else this.localSelectedKey.set(key);
  }

  protected saveViewState(change: DisplayPanelViewStateChange): void {
    const id = this.boundTabId();
    if (id) this.dock()?.setViewState(id, change.surfaceKey, change.viewState);
  }

  protected onFullscreenChange(active: boolean): void {
    const id = this.boundTabId();
    if (!active && id) this.dock()?.clearFullscreenArtifact(id);
  }

  /** Open locally when the remote host cannot handle the link. */
  protected openExternal(url: string): void {
    if (this.vscode.openExternalLinkFallback(url)) return;
    void this.rpc
      .call('artifacts:openLink', { url })
      .then((result) => {
        if (!(result.success && result.data?.opened === true))
          this.showLinkError();
      })
      .catch(() => this.showLinkError());
  }

  private showLinkError(): void {
    this.linkError.set('Could not open the link.');
    if (this.linkErrorTimer !== null) clearTimeout(this.linkErrorTimer);
    this.linkErrorTimer = setTimeout(() => {
      this.linkError.set(null);
      this.linkErrorTimer = null;
    }, 5000);
  }
}
