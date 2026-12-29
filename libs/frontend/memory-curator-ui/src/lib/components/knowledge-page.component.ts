import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  OnInit,
  booleanAttribute,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
import { BookOpen, Layers, LucideAngularModule } from 'lucide-angular';

import { AppStateManager, VSCodeService } from '@ptah-extension/core';
import { PtahButtonDirective } from '@ptah-extension/ui';

import { KnowledgeStateService } from '../services/knowledge-state.service';
import { MemoryRpcService } from '../services/memory-rpc.service';
import { CorpusListComponent } from './corpus-list.component';
import { KnowledgeLibraryPaneComponent } from './knowledge-library-pane.component';
import {
  MemoryViewTabsComponent,
  type MemoryViewTab,
  type MemoryViewTabMeta,
} from './memory-view-tabs.component';

export type KnowledgeTabView = 'boards' | 'library';

/**
 * KnowledgePageComponent — standalone Thoth tab for Knowledge boards
 * (snapshots of session memories) and the Knowledge library (local documents
 * and repositories).
 *
 * Host capability rules (visual-spec §9):
 * - Non-Electron host: renders desktop-only placeholder; issues no RPCs.
 * - Electron remote client: Boards only (no tab bar, no Library tab, no `knowledge:*` RPCs).
 * - Electron local: Boards + Library tabs sharing {@link MemoryViewTabsComponent}.
 */
@Component({
  selector: 'ptah-knowledge-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'flex min-h-0 min-w-0 flex-1 flex-col',
  },
  imports: [
    LucideAngularModule,
    PtahButtonDirective,
    CorpusListComponent,
    KnowledgeLibraryPaneComponent,
    MemoryViewTabsComponent,
  ],
  template: `
    @if (!isElectron()) {
      <div
        class="flex flex-col items-center gap-2 px-6 py-16 text-center"
        role="status"
        data-testid="knowledge-desktop-only"
      >
        <lucide-angular
          [img]="BookOpenIcon"
          class="size-8 text-base-content-muted"
          aria-hidden="true"
        />
        <p class="text-sm font-medium">Knowledge lives in the desktop app</p>
        <p class="text-sm text-base-content-muted">
          Knowledge boards and the local library run only in PtahCode desktop.
        </p>
        <a
          ptahButton
          variant="primary"
          class="mt-1"
          href="https://github.com/Hive-Academy/PtahCode/releases"
          target="_blank"
          rel="noopener noreferrer"
          >Download PtahCode desktop</a
        >
      </div>
    } @else {
      <div
        class="surface-1 flex min-h-0 min-w-0 flex-1 flex-col gap-2 rounded-xl p-[var(--ptah-space-3)] max-sm:rounded-none max-sm:p-2"
        data-testid="thoth-section-knowledge"
      >
        <header
          class="flex min-h-[var(--ptah-control-h-md)] shrink-0 flex-wrap items-baseline gap-x-4 gap-y-1"
        >
          <h1
            class="text-[length:var(--ptah-text-page-title-size)] leading-[var(--ptah-text-page-title-leading)] font-semibold text-base-content"
          >
            Knowledge
          </h1>
          <p class="text-sm text-base-content-muted">
            @if (isRemoteClient) {
              Boards are snapshots of your memories.
            } @else {
              Boards are snapshots of your memories. The library holds your own
              documents and repositories.
            }
          </p>
        </header>

        @if (isRemoteClient) {
          <div class="min-h-0 flex-1 overflow-y-auto pt-1">
            <ptah-corpus-list
              (corporaStateChange)="onCorporaStateChange($event)"
            />
          </div>
        } @else {
          <ptah-memory-view-tabs
            [tabs]="tabs()"
            [activeId]="effectiveView()"
            [routed]="routed()"
            [syncRevision]="syncRevision()"
            (tabSelected)="onSelectView($event)"
            ariaLabel="Knowledge views"
          >
            @switch (effectiveView()) {
              @case ('boards') {
                <div class="p-1 pt-2">
                  <ptah-corpus-list
                    (corporaStateChange)="onCorporaStateChange($event)"
                  />
                </div>
              }
              @case ('library') {
                <div class="p-1 pt-2">
                  <ptah-knowledge-library-pane />
                </div>
              }
            }
          </ptah-memory-view-tabs>
        }
      </div>
    }
  `,
})
export class KnowledgePageComponent implements OnInit {
  private readonly vscodeService = inject(VSCodeService);
  private readonly appState = inject(AppStateManager);
  private readonly memoryRpc = inject(MemoryRpcService);
  private readonly injector = inject(Injector);

  protected readonly BookOpenIcon = BookOpen;

  public readonly view = input<KnowledgeTabView>('boards');
  /** When true, `view` is driven by the settled route rather than local state. */
  public readonly routed = input(false, { transform: booleanAttribute });
  /** Incremented by the shell when a requested view navigation is canceled. */
  public readonly syncRevision = input(0);
  public readonly viewChange = output<KnowledgeTabView>();
  /** Emitted when the Boards list refreshes (count or error) so the shell can sync the sidebar tile. */
  public readonly boardsStateChange = output<{
    readonly count: number | null;
    readonly error: boolean;
    /** Workspace the count belongs to, so the sidebar can drop a late result. */
    readonly workspaceRoot: string | null;
  }>();

  protected readonly activeView = linkedSignal(() => this.view());

  protected readonly isElectron = computed(
    () => this.vscodeService.config()?.isElectron === true,
  );
  protected readonly isRemoteClient = this.vscodeService.isRemoteClient;

  protected readonly effectiveView = computed<KnowledgeTabView>(() =>
    this.isRemoteClient ? 'boards' : this.activeView(),
  );

  private readonly boardsCount = signal<number | null>(null);
  private readonly boardsError = signal(false);

  private readonly knowledgeState = computed(() =>
    this.isElectron() && !this.isRemoteClient
      ? this.injector.get(KnowledgeStateService)
      : null,
  );

  private readonly currentWorkspaceKey = computed(
    () => this.appState.workspaceInfo()?.path ?? null,
  );

  private lastWorkspacePath: string | null = null;
  private corporaRequestSeq = 0;

  public constructor() {
    this.lastWorkspacePath = this.appState.workspaceInfo()?.path ?? null;
    effect(() => {
      const path = this.appState.workspaceInfo()?.path ?? null;
      const prev = this.lastWorkspacePath;
      this.lastWorkspacePath = path;
      if (prev === path) return;
      untracked(() => {
        this.corporaRequestSeq++;
        this.boardsCount.set(null);
        this.boardsError.set(false);
        if (this.isElectron()) {
          void this.loadBoardsCount(path);
        }
      });
    });
  }

  public ngOnInit(): void {
    if (!this.isElectron()) return;
    const root = this.appState.workspaceInfo()?.path ?? null;
    void this.loadBoardsCount(root);
    const ks = this.knowledgeState();
    if (ks) {
      void ks.refreshBases();
    }
  }

  protected readonly tabs = computed<readonly MemoryViewTab[]>(() => [
    {
      id: 'boards',
      label: 'Boards',
      icon: Layers,
      meta: this.boardsMeta(),
    },
    {
      id: 'library',
      label: 'Library',
      icon: BookOpen,
      meta: this.libraryMeta(),
    },
  ]);

  protected onSelectView(viewId: string): void {
    if (this.isRemoteClient) return;
    if (viewId === 'boards' || viewId === 'library') {
      if (viewId === this.activeView()) return;
      if (!this.routed()) {
        this.activeView.set(viewId);
      }
      this.viewChange.emit(viewId);
    }
  }

  /**
   * The child list drops results from an earlier workspace itself, so each
   * event here belongs to the current workspace.
   */
  protected onCorporaStateChange(state: {
    readonly count: number | null;
    readonly error: boolean;
  }): void {
    this.corporaRequestSeq++;
    const workspaceRoot = this.currentWorkspaceKey();
    if (state.error || state.count === null) {
      this.boardsCount.set(null);
      this.boardsError.set(true);
      this.boardsStateChange.emit({ count: null, error: true, workspaceRoot });
      return;
    }
    this.boardsError.set(false);
    this.boardsCount.set(state.count);
    this.boardsStateChange.emit({
      count: state.count,
      error: false,
      workspaceRoot,
    });
  }

  private async loadBoardsCount(workspaceRoot: string | null): Promise<void> {
    const seq = ++this.corporaRequestSeq;
    this.boardsCount.set(null);
    this.boardsError.set(false);
    try {
      const result = await this.memoryRpc.listCorpora(
        workspaceRoot ?? undefined,
      );
      if (seq !== this.corporaRequestSeq) return;
      this.boardsCount.set(result.corpora.length);
    } catch {
      // degradation-audit: reported - the Boards tab shows "Unavailable" through
      // boardsError; a stale answer is dropped because a newer request owns it.
      if (seq !== this.corporaRequestSeq) return;
      this.boardsCount.set(null);
      this.boardsError.set(true);
    }
  }

  private boardsMeta(): MemoryViewTabMeta {
    if (this.boardsError()) {
      return { text: 'Unavailable', shortText: 'Unavailable', state: 'err' };
    }
    const count = this.boardsCount();
    if (count === null) return { text: '—', shortText: '—' };
    const text = `${count.toLocaleString('en-US')} ${count === 1 ? 'board' : 'boards'}`;
    return { text, shortText: text };
  }

  private libraryMeta(): MemoryViewTabMeta {
    const ks = this.knowledgeState();
    if (!ks) return { text: '—', shortText: '—' };
    const bases = ks.bases();
    const state = ks.basesState();
    if (state === 'loading' && bases.length === 0) {
      return { text: '—', shortText: '—' };
    }
    if (state === 'error' && bases.length === 0) {
      return { text: 'Unavailable', shortText: 'Unavailable', state: 'err' };
    }
    const count = bases.length;
    const baseText = `${count.toLocaleString('en-US')} ${count === 1 ? 'base' : 'bases'}`;
    const preparingSources = ks
      .sources()
      .filter((s) => s.syncState === 'running').length;
    const preparingCount =
      preparingSources > 0 ? preparingSources : ks.progress() !== null ? 1 : 0;

    if (preparingCount > 0) {
      return {
        prefix: `${baseText} · `,
        text: `${preparingCount} preparing`,
        shortText: baseText,
        state: 'run',
        dot: true,
      };
    }
    return { text: baseText, shortText: baseText };
  }
}
