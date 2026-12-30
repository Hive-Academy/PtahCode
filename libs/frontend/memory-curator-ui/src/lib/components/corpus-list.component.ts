import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  InjectionToken,
  OnInit,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { AppStateManager, VSCodeService } from '@ptah-extension/core';
import {
  MESSAGE_TYPES,
  SessionId,
  type CorpusBuildParams,
  type CorpusEntry,
  type CorpusSuggestion,
} from '@ptah-extension/shared';

import { MemoryRpcService } from '../services/memory-rpc.service';

import { CorpusBuildDialogComponent } from './corpus-build-dialog.component';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { CorpusSuggestionsComponent } from './corpus-suggestions.component';

/**
 * Optional injection slot for the chat navigator. The Thoth shell binds this
 * to a function delegating to `ChatStore.switchSession(sessionId)`. We use a
 * token (rather than importing `@ptah-extension/chat`) to keep this lib's
 * jest config free of ngx-markdown's ESM transform (the chat barrel pulls
 * `markdown` which pulls `ngx-markdown`).
 */
export interface CorpusChatNavigator {
  switchSession(sessionId: SessionId): Promise<void> | void;
}

export const CORPUS_CHAT_NAVIGATOR = new InjectionToken<CorpusChatNavigator>(
  'CorpusChatNavigator',
);

/**
 * CorpusListComponent
 *
 * Smart container for the Memory tab's Corpus panel. Loads the
 * workspace-scoped corpus list on init, supports build / prime /
 * reprime / rebuild / delete actions, and routes "Prime in new chat"
 * through `ChatStore.switchSession()` so the priming session opens in
 * the existing chat shell.
 */
@Component({
  selector: 'ptah-corpus-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PtahButtonDirective,
    CommonModule,
    CorpusBuildDialogComponent,
    CorpusSuggestionsComponent,
  ],
  template: `
    <section
      class="flex h-full w-full flex-col gap-5 rounded-xl border border-surface-border bg-base-100 p-4"
    >
      <header class="flex flex-wrap items-start gap-3">
        <div>
          <h2 class="text-base font-semibold">Knowledge boards</h2>
          <p class="text-sm text-base-content-muted">
            Named, primeable bundles of memories. {{ corpora().length }} boards.
          </p>
        </div>
        <div class="ml-auto flex gap-1">
          <button
            type="button"
            ptahButton
            variant="ghost"
            [disabled]="loading()"
            (click)="onRefresh()"
            aria-label="Refresh corpus list"
          >
            @if (loading()) {
              <span class="loading loading-spinner loading-xs"></span>
            }
            Refresh
          </button>
          <button
            type="button"
            ptahButton
            variant="primary"
            (click)="onOpenBuild()"
            aria-label="Open build corpus dialog"
          >
            Build board
          </button>
        </div>
      </header>

      @if (error()) {
        <div
          class="rounded-xl border border-error/40 bg-error/5 px-4 py-2"
          role="alert"
        >
          <span class="text-sm text-error">{{ error() }}</span>
        </div>
      }
      @if (info()) {
        <div
          class="rounded-xl border border-success/40 bg-success/5 px-4 py-2"
          role="status"
        >
          <span class="text-sm text-success">{{ info() }}</span>
        </div>
      }

      @if (loading() && corpora().length === 0) {
        <div class="overflow-hidden surface-2 rounded-xl">
          <div class="divide-y divide-surface-border">
            @for (n of skeletonRows; track n) {
              <div class="flex items-center gap-3 px-4 py-3">
                <div class="skeleton h-3 w-40"></div>
                <div class="skeleton h-3 flex-1"></div>
              </div>
            }
          </div>
        </div>
      } @else if (corpora().length === 0) {
        <div class="flex flex-col items-center gap-2 px-6 py-12 text-center">
          <p class="text-sm font-medium">No boards yet</p>
          <p class="text-xs text-base-content-muted">
            Click Build board to snapshot a memory filter into a named,
            primeable bundle.
          </p>
        </div>
      } @else {
        <ul class="divide-y divide-surface-border">
          @for (corpus of corpora(); track corpus.id) {
            <li
              class="group flex flex-col gap-2 py-4 transition-colors duration-150 hover:bg-surface-2 md:flex-row md:items-center"
            >
              <div class="min-w-0 flex-1">
                <div class="flex flex-col gap-0.5">
                  <span class="text-sm font-medium">{{ corpus.name }}</span>
                  <span class="text-xs text-base-content-muted">
                    {{ corpus.count }} memories · built
                    {{ formatTimestamp(corpus.builtAt) }}
                  </span>
                  @if (corpus.rebuiltAt !== null) {
                    <span class="text-xs text-base-content-muted">
                      · rebuilt {{ formatTimestamp(corpus.rebuiltAt) }}
                    </span>
                  }
                </div>
              </div>
              <div class="flex shrink-0 flex-wrap items-center gap-1">
                <button
                  type="button"
                  ptahButton
                  variant="ghost"
                  size="xs"
                  [disabled]="busyNames().has(corpus.name)"
                  (click)="onPrimeInNewChat(corpus)"
                  [attr.aria-label]="
                    'Prime corpus ' + corpus.name + ' in a new chat'
                  "
                >
                  Prime in new chat
                </button>
                <button
                  type="button"
                  ptahButton
                  variant="ghost"
                  size="xs"
                  [disabled]="busyNames().has(corpus.name)"
                  (click)="onReprime(corpus)"
                  [attr.aria-label]="'Reprime corpus ' + corpus.name"
                >
                  Reprime
                </button>
                <button
                  type="button"
                  ptahButton
                  variant="ghost"
                  size="xs"
                  [disabled]="busyNames().has(corpus.name)"
                  (click)="onRebuild(corpus)"
                  [attr.aria-label]="'Rebuild corpus ' + corpus.name"
                >
                  Rebuild
                </button>
                <button
                  type="button"
                  class="btn btn-xs btn-ghost text-error"
                  [disabled]="busyNames().has(corpus.name)"
                  (click)="onDelete(corpus)"
                  [attr.aria-label]="'Delete corpus ' + corpus.name"
                >
                  Delete
                </button>
              </div>
            </li>
          }
        </ul>
      }

      @if (suggestLoading() || visibleSuggestions().length > 0) {
        <div class="border-t border-surface-border pt-4">
          <ptah-corpus-suggestions
            [suggestions]="visibleSuggestions()"
            [loading]="suggestLoading()"
            [busyNames]="busyNames()"
            (create)="onCreateSuggestion($event)"
            (dismiss)="onDismissSuggestion($event)"
          />
        </div>
      }

      @if (buildOpen()) {
        <ptah-corpus-build-dialog
          (submitParams)="onSubmitBuild($event)"
          (cancelDialog)="onCloseBuild()"
        />
      }
    </section>
  `,
})
export class CorpusListComponent implements OnInit {
  private readonly rpc = inject(MemoryRpcService);
  private readonly appState = inject(AppStateManager);
  private readonly vscodeService = inject(VSCodeService);
  private readonly chatNavigator = inject(CORPUS_CHAT_NAVIGATOR, {
    optional: true,
  });

  /** Emits the latest boards count (or error flag) after list reloads or mutations. */
  public readonly corporaStateChange = output<{
    readonly count: number | null;
    readonly error: boolean;
  }>();

  protected readonly corpora = signal<readonly CorpusEntry[]>([]);
  protected readonly loading = signal<boolean>(false);
  private readonly listError = signal<string | null>(null);
  /** Kept apart from `listError`, so the reload after one action keeps the error of another. */
  private readonly actionError = signal<string | null>(null);
  protected readonly error = computed(
    () =>
      [this.actionError(), this.listError()]
        .filter((message) => message !== null)
        .join(' ') || null,
  );
  protected readonly info = signal<string | null>(null);
  protected readonly buildOpen = signal<boolean>(false);
  /** Actions in flight, oldest first. Actions on different boards can overlap. */
  private readonly runningActions = signal<
    readonly { readonly name: string }[]
  >([]);
  protected readonly busyNames = computed<ReadonlySet<string>>(
    () => new Set(this.runningActions().map((action) => action.name)),
  );
  protected readonly skeletonRows = [0, 1, 2] as const;

  protected readonly suggestions = signal<readonly CorpusSuggestion[]>([]);
  protected readonly suggestLoading = signal<boolean>(false);
  /** Session-scoped set of dismissed suggestion names (no persistence, no RPC). */
  private readonly dismissed = signal<ReadonlySet<string>>(new Set());
  protected readonly visibleSuggestions = computed(() => {
    const hidden = this.dismissed();
    return this.suggestions().filter((s) => !hidden.has(s.suggestedName));
  });

  private destroyed = false;
  private listReqSeq = 0;
  private suggestReqSeq = 0;
  /** Bumped on a workspace change; answers of earlier actions are then dropped. */
  private actionEpoch = 0;
  private lastWorkspaceRoot: string | null = null;

  public constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.listReqSeq++;
      this.suggestReqSeq++;
      this.actionEpoch++;
    });

    this.lastWorkspaceRoot = this.appState.workspaceInfo()?.path ?? null;
    effect(() => {
      const path = this.appState.workspaceInfo()?.path ?? null;
      const prev = this.lastWorkspaceRoot;
      this.lastWorkspaceRoot = path;
      if (prev === path) return;
      untracked(() => this.resetAndReloadForWorkspace());
    });
  }

  public ngOnInit(): void {
    // `refresh()` tail-calls `loadSuggestions()`, so a single call loads both
    // the corpus list and the suggestion strip — no separate suggest fetch here.
    void this.refresh();
  }

  protected onRefresh(): void {
    this.actionError.set(null);
    void this.refresh();
  }

  protected onOpenBuild(): void {
    this.buildOpen.set(true);
  }

  protected onCloseBuild(): void {
    this.buildOpen.set(false);
  }

  protected onSubmitBuild(params: CorpusBuildParams): void {
    this.buildOpen.set(false);
    void this.runBuild(params);
  }

  protected onCreateSuggestion(suggestion: CorpusSuggestion): void {
    // `filter` is a complete CorpusBuildParams — reuse the existing build path
    // (sets the banner + refreshes). Backend dedupe drops the created concept
    // from the next suggest pass, so the card falls out of the strip.
    void this.runBuild(suggestion.filter);
  }

  protected onDismissSuggestion(suggestion: CorpusSuggestion): void {
    this.dismissed.update((prev) => {
      const next = new Set(prev);
      next.add(suggestion.suggestedName);
      return next;
    });
  }

  protected onPrimeInNewChat(corpus: CorpusEntry): void {
    void this.runPrime(corpus);
  }

  protected onReprime(corpus: CorpusEntry): void {
    void this.runReprime(corpus);
  }

  protected onRebuild(corpus: CorpusEntry): void {
    void this.runRebuild(corpus);
  }

  protected onDelete(corpus: CorpusEntry): void {
    const confirmed = window.confirm(
      `Delete corpus '${corpus.name}'? Underlying memories are kept; only the snapshot is removed.`,
    );
    if (!confirmed) return;
    void this.runDelete(corpus);
  }

  protected formatTimestamp(ms: number): string {
    try {
      return new Date(ms).toLocaleString();
    } catch {
      return String(ms);
    }
  }

  private resetAndReloadForWorkspace(): void {
    this.listReqSeq++;
    this.suggestReqSeq++;
    this.actionEpoch++;
    this.corpora.set([]);
    this.suggestions.set([]);
    this.listError.set(null);
    this.actionError.set(null);
    this.info.set(null);
    this.buildOpen.set(false);
    this.runningActions.set([]);
    this.dismissed.set(new Set());
    this.loading.set(false);
    this.suggestLoading.set(false);
    void this.refresh();
  }

  private async refresh(): Promise<void> {
    const requestRoot = this.appState.workspaceInfo()?.path ?? null;
    const seq = ++this.listReqSeq;
    const isCurrent = (): boolean =>
      !this.destroyed &&
      seq === this.listReqSeq &&
      (this.appState.workspaceInfo()?.path ?? null) === requestRoot;

    this.loading.set(true);
    this.listError.set(null);
    try {
      const result = await this.rpc.listCorpora(requestRoot ?? undefined);
      if (!isCurrent()) return;
      this.corpora.set(result.corpora);
      this.corporaStateChange.emit({
        count: result.corpora.length,
        error: false,
      });
    } catch (err) {
      // degradation-audit: reported - shown to the user through error(); a stale
      // answer is dropped because a newer request owns the state.
      if (!isCurrent()) return;
      this.listError.set(toErrorMessage(err));
      this.corporaStateChange.emit({ count: null, error: true });
    } finally {
      if (isCurrent()) {
        this.loading.set(false);
      }
    }
    // A stale request returned early above, so this request is still current.
    void this.loadSuggestions();
  }

  /**
   * Load the "Suggested boards" strip. Tolerant by design: a suggest failure
   * only clears the strip and must NEVER surface an error banner or block the
   * corpus list (which is the primary content of this panel).
   */
  private async loadSuggestions(): Promise<void> {
    const requestRoot = this.appState.workspaceInfo()?.path ?? null;
    const seq = ++this.suggestReqSeq;
    const isCurrent = (): boolean =>
      !this.destroyed &&
      seq === this.suggestReqSeq &&
      (this.appState.workspaceInfo()?.path ?? null) === requestRoot;

    this.suggestLoading.set(true);
    try {
      const result = await this.rpc.suggestCorpora(
        requestRoot !== null ? { workspaceRoot: requestRoot } : undefined,
      );
      if (!isCurrent()) return;
      this.suggestions.set(result.suggestions);
    } catch (err) {
      // degradation-audit: optional-capability - suggestions are an optional
      // hint; a failed read is logged and the strip stays empty. A stale answer
      // is dropped because a newer request owns the list.
      if (!isCurrent()) return;
      console.warn('[corpus-list] suggestCorpora failed', err);
      this.suggestions.set([]);
    } finally {
      if (isCurrent()) {
        this.suggestLoading.set(false);
      }
    }
  }

  /**
   * Start an action on one board. Its answer stays current while actions on other
   * boards run, until the workspace changes or the component is destroyed.
   */
  private beginAction(name: string): {
    readonly isCurrent: () => boolean;
    readonly finish: () => void;
  } {
    const requestRoot = this.appState.workspaceInfo()?.path ?? null;
    const epoch = this.actionEpoch;
    const action = { name };
    this.listError.set(null);
    this.actionError.set(null);
    this.info.set(null);
    this.runningActions.update((running) => [...running, action]);
    return {
      isCurrent: () =>
        !this.destroyed &&
        epoch === this.actionEpoch &&
        (this.appState.workspaceInfo()?.path ?? null) === requestRoot,
      finish: () =>
        this.runningActions.update((running) =>
          running.filter((other) => other !== action),
        ),
    };
  }

  private async runBuild(params: CorpusBuildParams): Promise<void> {
    if (this.busyNames().has(params.name)) return;
    const { isCurrent, finish } = this.beginAction(params.name);
    try {
      const result = await this.rpc.buildCorpus(params);
      if (!isCurrent()) return;
      this.info.set(
        `Built corpus '${result.corpus.name}' (${result.corpus.count} memories).`,
      );
      await this.refresh();
    } catch (err) {
      // degradation-audit: reported - shown to the user through error(); an
      // answer for a previous workspace or a destroyed view is dropped.
      if (!isCurrent()) return;
      this.actionError.set(toErrorMessage(err));
    } finally {
      finish();
    }
  }

  private async runPrime(corpus: CorpusEntry): Promise<void> {
    const { isCurrent, finish } = this.beginAction(corpus.name);
    try {
      const result = await this.rpc.primeCorpus(corpus.name);
      if (!isCurrent()) return;
      const opened = await this.routeToChat(result.sessionId);
      if (!isCurrent()) return;
      if (opened) {
        this.info.set(
          `Primed '${corpus.name}' — opened priming session ${result.sessionId}.`,
        );
      } else {
        this.info.set(
          `Primed '${corpus.name}' — session id ${result.sessionId}.`,
        );
      }
      void this.refresh();
    } catch (err) {
      // degradation-audit: reported - shown to the user through error(); an
      // answer for a previous workspace or a destroyed view is dropped.
      if (!isCurrent()) return;
      this.actionError.set(toErrorMessage(err));
    } finally {
      finish();
    }
  }

  private async runReprime(corpus: CorpusEntry): Promise<void> {
    const { isCurrent, finish } = this.beginAction(corpus.name);
    try {
      const result = await this.rpc.reprimeCorpus(corpus.name);
      if (!isCurrent()) return;
      this.info.set(
        `Reprimed '${corpus.name}' — new session ${result.sessionId}.`,
      );
      void this.refresh();
    } catch (err) {
      // degradation-audit: reported - shown to the user through error(); an
      // answer for a previous workspace or a destroyed view is dropped.
      if (!isCurrent()) return;
      this.actionError.set(toErrorMessage(err));
    } finally {
      finish();
    }
  }

  private async runRebuild(corpus: CorpusEntry): Promise<void> {
    const { isCurrent, finish } = this.beginAction(corpus.name);
    try {
      const result = await this.rpc.rebuildCorpus(corpus.name);
      if (!isCurrent()) return;
      this.info.set(
        `Rebuilt '${corpus.name}' — added ${result.added}, removed ${result.removed}.`,
      );
      await this.refresh();
    } catch (err) {
      // degradation-audit: reported - shown to the user through error(); an
      // answer for a previous workspace or a destroyed view is dropped.
      if (!isCurrent()) return;
      this.actionError.set(toErrorMessage(err));
    } finally {
      finish();
    }
  }

  private async routeToChat(rawSessionId: string): Promise<boolean> {
    if (!SessionId.validate(rawSessionId)) return false;
    const sessionId = rawSessionId as SessionId;
    if (this.chatNavigator !== null) {
      await this.chatNavigator.switchSession(sessionId);
      return true;
    }
    this.vscodeService.postMessage({
      type: MESSAGE_TYPES.CHAT_SWITCH_SESSION,
      payload: { sessionId },
    });
    return true;
  }

  private async runDelete(corpus: CorpusEntry): Promise<void> {
    const { isCurrent, finish } = this.beginAction(corpus.name);
    try {
      await this.rpc.deleteCorpus(corpus.name);
      if (!isCurrent()) return;
      this.info.set(`Deleted '${corpus.name}'.`);
      await this.refresh();
    } catch (err) {
      // degradation-audit: reported - shown to the user through error(); an
      // answer for a previous workspace or a destroyed view is dropped.
      if (!isCurrent()) return;
      this.actionError.set(toErrorMessage(err));
    } finally {
      finish();
    }
  }
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'Unknown corpus error';
}
