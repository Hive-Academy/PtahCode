import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import {
  ClaudeRpcService,
  ElectronLayoutService,
  WORKSPACE_COORDINATOR,
} from '@ptah-extension/core';
import type {
  BotRecord,
  BotSummary,
  InstalledSkill,
} from '@ptah-extension/shared';
import {
  PROVIDER_MODELS_LOADER,
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahInputDirective,
  PtahListDetailComponent,
  PtahSelectDirective,
  PtahSkeletonComponent,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';
import { LucideAngularModule, Search } from 'lucide-angular';
import { BotConversationPanelComponent } from './bot-conversation-panel.component';
import { BotConversationStore } from './bot-conversation.store';
import { conversationHasActiveWork } from './bot-conversation-store.helpers';
import { BotEditorComponent } from './bot-editor.component';
import { BotListRowComponent } from './bot-list-row.component';
import { BotsStore } from './bots.store';
import { BotsProviderModelsLoader } from './bots-provider-models-loader';

@Component({
  selector: 'ptah-bots-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    LucideAngularModule,
    BotConversationPanelComponent,
    BotEditorComponent,
    BotListRowComponent,
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahCheckboxDirective,
    PtahInputDirective,
    PtahListDetailComponent,
    PtahSelectDirective,
    PtahSkeletonComponent,
    PtahStatePanelComponent,
  ],
  providers: [
    BotsStore,
    BotConversationStore,
    { provide: PROVIDER_MODELS_LOADER, useClass: BotsProviderModelsLoader },
  ],
  styleUrl: './bots-page.css',
  styles: [
    `
      @media (max-width: 639.98px),
        (max-height: 499.98px) and (max-width: 1023.98px) {
        :host {
          padding: 12px;
        }
        .roster {
          padding: 0;
          min-width: 0;
        }
        .filters {
          width: 100%;
        }
        .search-filter,
        .scope-filter {
          flex: 1 1 100%;
          max-width: none;
        }
        .filters .archive-filter {
          min-height: 44px;
        }
        .pagination {
          flex-wrap: wrap;
        }
      }
    `,
  ],
  template: `
    <header>
      <div>
        <h1>Bots</h1>
        <p>
          Saved bots: instructions, model, skills, memory and approval rules.
        </p>
      </div>
      @if (!empty() && store.canCreate()) {
        <button
          ptahButton
          variant="primary"
          type="button"
          (click)="newBot()"
          [disabled]="busy()"
        >
          New bot
        </button>
      }
    </header>
    @if (!store.canCreate() || !store.canUpdate()) {
      <ptah-alert
        tone="info"
        title="Create and edit on the host"
        [compact]="true"
      >
        You can view, enable, archive and delete bots here. Create and edit bots
        on the host computer.
      </ptah-alert>
    }
    @if (!store.canTalk()) {
      <ptah-alert tone="info" title="Bots cannot start yet" [compact]="true">
        @if (store.canCreate() && store.canUpdate()) {
          You can create and edit bots now.
        }
        Starting a bot, and triggers such as schedules and messages, come in
        later updates.
      </ptah-alert>
    }
    @if (workspaceNotice()) {
      <p role="status" aria-live="polite">{{ workspaceNotice() }}</p>
    }
    @if (store.requiresCreateScope() || !store.workspaceRoots().length) {
      <label class="create-scope"
        >New bot scope
        <select ptahSelect (change)="setCreateScope($event)">
          <option value="" [selected]="createScope() === ''">
            Choose a scope
          </option>
          <option value="user" [selected]="createScope() === 'user'">
            User
          </option>
          @for (root of store.workspaceRoots(); track root) {
            <option [value]="root" [selected]="createScope() === root">
              {{ root }}
            </option>
          }
        </select>
      </label>
    }
    @if (
      (!store.draft() || detailMode() === 'talk') && store.error();
      as error
    ) {
      <ptah-alert tone="error" live="assertive">{{ error.message }}</ptah-alert>
    }
    @if (empty()) {
      <div class="empty-state">
        <ptah-state-panel
          state="empty"
          title="No bots yet"
          body="A bot keeps a name, instructions, a model, skills, memory and approval rules in one place. Create one to get started."
        />
        @if (store.canCreate()) {
          <button ptahButton variant="primary" type="button" (click)="newBot()">
            New bot
          </button>
        }
      </div>
    } @else {
      <ptah-list-detail
        [splitAt]="960"
        [selectedId]="detailOpen() ? (store.selected()?.id ?? 'new') : null"
        backLabel="Back to bots"
        (back)="back()"
      >
        <div list class="roster" [attr.aria-busy]="store.loading()">
          <div class="filters">
            <label class="search-filter">
              <span class="sr-only">Search bots</span>
              <lucide-icon [img]="searchIcon" [size]="14" aria-hidden="true" />
              <input
                ptahInput
                type="search"
                placeholder="Search bots"
                size="sm"
                [disabled]="firstLoading()"
                [value]="search()"
                (input)="setSearch($event)"
            /></label>
            <label class="scope-filter">
              <span class="sr-only">Scope</span>
              <select
                ptahSelect
                size="sm"
                [value]="scope()"
                (change)="setScope($event)"
              >
                <option value="all">All scopes</option>
                <option value="current">Current workspace</option>
                <option value="user">User</option>
              </select></label
            >
            <label class="archive-filter"
              ><input
                ptahCheckbox
                type="checkbox"
                [checked]="showArchived()"
                (change)="toggleArchived($event)"
              />Show archived ({{ archivedCount() }})</label
            >
          </div>
          @if (store.listError(); as error) {
            <ptah-alert
              tone="error"
              title="Could not load bots"
              [compact]="true"
              >{{ error.message
              }}<button
                alertAction
                ptahButton
                variant="ghost"
                type="button"
                (click)="reload()"
              >
                Retry
              </button></ptah-alert
            >
          }
          @if (firstLoading()) {
            <ptah-skeleton [lines]="3" />
          } @else {
            @if (store.unidentifiedRowNotice(); as notice) {
              <p role="note">{{ notice }}</p>
            }
            <nav aria-label="Bots">
              @for (bot of visibleRows(); track bot.id) {
                <ptah-bot-list-row
                  [bot]="bot"
                  [selected]="store.selected()?.id === bot.id"
                  [executionAvailable]="store.canTalk()"
                  [lastEdit]="lastEdit(bot)"
                  [avatar]="avatarFor(bot)"
                  (selectedBot)="selectBot($event)"
                  (talkToBot)="talkToBot($event)"
                  (avatarNeeded)="requestAvatar(bot, $event)"
                  (avatarRetry)="requestAvatar(bot, $event, true)"
                />
              }
            </nav>
            @if (!filtered().length && store.summaries().length) {
              <p>No bots match these filters.</p>
            }
            @for (item of store.unreadable(); track item.id) {
              <ptah-bot-list-row [unreadable]="item" />
            }
            @if (filtered().length > pageSize) {
              <div class="pagination">
                <button
                  ptahButton
                  variant="ghost"
                  type="button"
                  [disabled]="currentPage() === 0"
                  (click)="page.set(currentPage() - 1)"
                >
                  Previous</button
                ><span>Page {{ currentPage() + 1 }} of {{ pageCount() }}</span
                ><button
                  ptahButton
                  variant="ghost"
                  type="button"
                  [disabled]="currentPage() + 1 >= pageCount()"
                  (click)="page.set(currentPage() + 1)"
                >
                  Next
                </button>
              </div>
            }
          }
          <div class="import-preview">
            Import saved custom agents <span ptahBadge>Preview later</span>
          </div>
        </div>
        <div detail>
          @if (detailMode() === 'talk' && conversationBot(); as activeBot) {
            <ptah-bot-conversation-panel
              [bot]="activeBot"
              [workspaceRoot]="conversationWorkspaceRoot(activeBot)"
              [executionAvailable]="store.canTalk()"
              (editBot)="openEditorFromTalk()"
            />
          } @else {
            <ptah-bot-editor
              [installedSkills]="installedSkills()"
              [knownToolIds]="knownToolIds()"
              [catalogLoaded]="catalogLoaded()"
              [catalogLoading]="catalogLoading()"
              [catalogFailed]="catalogFailed()"
              (talkRequested)="talkToBot($event)"
            />
          }
        </div>
        <ptah-state-panel
          class="selection-prompt"
          empty
          state="empty"
          title="Select a bot"
          body="Pick a bot in the list to edit it, or create a new one."
        />
      </ptah-list-detail>
    }
  `,
})
export class BotsPageComponent {
  protected readonly searchIcon = Search;
  protected readonly store = inject(BotsStore);
  protected readonly conversationStore = inject(BotConversationStore);
  private readonly rpc = inject(ClaudeRpcService);
  private readonly layout = inject(ElectronLayoutService);
  private readonly coordinator = inject(WORKSPACE_COORDINATOR);
  private readonly destroyRef = inject(DestroyRef);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute, { optional: true });
  /** `?botId=<id>` opens one bot; `&mode=talk` opens its conversation. */
  private readonly query = this.route
    ? toSignal(this.route.queryParamMap)
    : null;
  /** A link taken from the query that waits until the page is free. */
  private readonly pendingLink = signal<{ id: string; talk: boolean } | null>(
    null,
  );
  /** A newer link or another workspace makes every older link void. */
  private linkSequence = 0;
  /** The active folder that a waiting link belongs to; empty until one is known. */
  private linkWorkspace = '';
  protected readonly search = signal('');
  protected readonly scope = signal('all');
  protected readonly createScope = signal('');
  protected readonly showArchived = signal(false);
  private readonly hasDraft = computed(() => this.store.draft() !== null);
  protected readonly detailOpen = linkedSignal({
    source: this.hasDraft,
    computation: () => false,
  });
  protected readonly detailMode = signal<'edit' | 'talk'>('edit');
  protected readonly conversationBot = computed<BotRecord | BotSummary | null>(
    () => this.store.selected(),
  );
  protected readonly workspaceNotice = signal('');
  protected readonly firstLoading = computed(
    () => this.store.loading() && this.store.list() === null,
  );
  protected readonly page = signal(0);
  protected readonly pageSize = 32;
  protected readonly installedSkills = signal<readonly InstalledSkill[]>([]);
  protected readonly knownToolIds = signal<readonly string[]>([]);
  protected readonly catalogLoading = signal(true);
  protected readonly catalogFailed = signal(false);
  protected readonly catalogLoaded = computed(
    () => !this.catalogLoading() && !this.catalogFailed(),
  );
  private readonly navigating = signal(false);
  protected readonly busy = computed(
    () => this.navigating() || this.store.selecting() || this.store.saving(),
  );
  protected readonly empty = computed(
    () =>
      !this.store.loading() &&
      !this.store.listError() &&
      this.store.list() !== null &&
      !this.store.summaries().length &&
      !this.store.unreadable().length &&
      !this.store.unidentifiedRowNotice() &&
      !this.detailOpen(),
  );
  private readonly matchingRows = computed(() =>
    this.store
      .summaries()
      .filter(
        (bot) =>
          (this.scope() === 'all' ||
            (this.scope() === 'user'
              ? bot.scope.kind === 'user'
              : bot.scope.kind === 'workspace' &&
                bot.scope.workspaceRoot ===
                  this.layout.activeWorkspace()?.path)) &&
          (bot.name + ' ' + bot.description)
            .toLocaleLowerCase()
            .includes(this.search().toLocaleLowerCase()),
      ),
  );
  protected readonly archivedCount = computed(
    () => this.matchingRows().filter((bot) => bot.archivedAt !== null).length,
  );
  protected readonly filtered = computed(() =>
    this.matchingRows().filter(
      (bot) => this.showArchived() || bot.archivedAt === null,
    ),
  );
  protected readonly pageCount = computed(() =>
    Math.ceil(this.filtered().length / this.pageSize),
  );
  protected readonly currentPage = computed(() =>
    Math.min(this.page(), Math.max(this.pageCount() - 1, 0)),
  );
  protected readonly visibleRows = computed(() =>
    this.filtered().slice(
      this.currentPage() * this.pageSize,
      (this.currentPage() + 1) * this.pageSize,
    ),
  );
  protected setCreateScope(event: Event): void {
    if (event.target instanceof HTMLSelectElement)
      this.createScope.set(event.target.value);
  }
  private readonly recoveredAvatars = new Set<string>();
  private readonly seenAvatars = new Set<string>();
  private readonly pendingAvatars = new Set<string>();
  private catalogSequence = 0;
  private workspaceKey: string | null = null;
  private workspaceGeneration = 0;

  public constructor() {
    // A conversation that is held outside the Talk view (Back, Edit, a disabled
    // bot) lives only while it has active work. Then it is dropped, so that
    // its polling ends.
    effect(() => {
      const conversation = this.conversationStore.conversation();
      const rollingOver = this.conversationStore.rollingOver();
      const busy = this.conversationStore.busy();
      if (this.detailMode() === 'talk' || conversation === null || busy) {
        return;
      }
      if (!conversationHasActiveWork(conversation, rollingOver)) {
        untracked(() => this.conversationStore.clear());
      }
    });
    effect(() => {
      const roots = this.layout.workspaceFolders().map((folder) => folder.path);
      const active = this.layout.activeWorkspace()?.path ?? '';
      untracked(() => {
        const key = JSON.stringify({ roots, active });
        if (key === this.workspaceKey) return;
        if (this.linkWorkspace && this.linkWorkspace !== active) {
          ++this.linkSequence;
          this.pendingLink.set(null);
        }
        this.linkWorkspace = active;
        if (this.workspaceKey !== null) {
          const dirty = this.store.dirty();
          this.store.clearList();
          this.store.clearSelection();
          this.conversationStore.clear();
          this.detailMode.set('edit');
          this.detailOpen.set(false);
          this.workspaceNotice.set(
            dirty
              ? 'Unsaved changes were discarded because the workspace changed.'
              : '',
          );
        }
        this.workspaceKey = key;
        this.workspaceGeneration++;
        this.createScope.set('');
        this.page.set(0);
        this.store.setWorkspaceRoots(roots);
        void this.store.load({
          workspaceRoot: active,
          scopeFilter: 'all',
          includeArchived: true,
        });
        void this.store.loadLaneChoices();
        void this.loadCatalogs();
      });
    });
    effect(() => {
      const query = this.query?.();
      const botId = query?.get('botId');
      if (!botId) return;
      const talk = query?.get('mode') === 'talk';
      untracked(() => void this.takeLink(botId, talk));
    });
    effect(() => {
      const link = this.pendingLink();
      // The first list answer also says whether bots can run here.
      if (
        !link ||
        this.store.list() === null ||
        // An unknown bot waits for the newest list, and after an error for Retry.
        ((this.store.listError() || this.store.loading()) &&
          !this.store.summaries().some((bot) => bot.id === link.id)) ||
        this.busy() ||
        // The end of an upload changes the draft, so a read must not overtake it.
        this.store.avatarUpload()?.status === 'loading'
      )
        return;
      untracked(() => {
        this.pendingLink.set(null);
        void this.openLinkedBot(link);
      });
    });
  }
  protected reload(): void {
    void this.store.refresh();
  }
  protected setSearch(event: Event): void {
    const value =
      event.target instanceof HTMLInputElement ? event.target.value : '';
    this.search.set(value);
    this.page.set(0);
  }
  protected setScope(event: Event): void {
    const value =
      event.target instanceof HTMLSelectElement ? event.target.value : 'all';
    this.scope.set(value);
    this.page.set(0);
  }
  protected toggleArchived(event: Event): void {
    const value =
      event.target instanceof HTMLInputElement && event.target.checked;
    this.showArchived.set(value);
    this.page.set(0);
  }
  protected lastEdit(bot: BotSummary): string {
    return 'Edited ' + new Date(bot.updatedAt).toLocaleString();
  }
  protected avatarFor(bot: BotSummary) {
    if (bot.avatar?.kind !== 'image') return null;
    const avatar = this.store.avatars().get(bot.avatar.imageId) ?? null;
    // A row's one-time output cannot repeat after cache eviction. Re-request only mounted rows.
    if (avatar) this.seenAvatars.add(bot.avatar.imageId);
    if (
      !avatar &&
      this.seenAvatars.has(bot.avatar.imageId) &&
      !this.recoveredAvatars.has(bot.avatar.imageId)
    ) {
      // One recovery per mount prevents request churn when images exceed the cache byte budget.
      this.recoveredAvatars.add(bot.avatar.imageId);
      this.requestAvatar(bot, bot.avatar.imageId);
    }
    const visibleImages = new Set(
      this.visibleRows().flatMap((row) =>
        row.avatar?.kind === 'image' ? [row.avatar.imageId] : [],
      ),
    );
    for (const id of this.seenAvatars)
      if (!visibleImages.has(id)) {
        this.seenAvatars.delete(id);
        this.recoveredAvatars.delete(id);
      }
    return avatar;
  }
  protected requestAvatar(
    bot: BotSummary,
    imageId: string,
    retry = false,
  ): void {
    if (this.pendingAvatars.has(imageId)) return;
    this.pendingAvatars.add(imageId);
    queueMicrotask(() => {
      if (
        this.destroyRef.destroyed ||
        !this.visibleRows().some((row) => row.id === bot.id)
      ) {
        this.pendingAvatars.delete(imageId);
        return;
      }
      void this.store
        .loadAvatar(bot.id, imageId, retry)
        .finally(() => this.pendingAvatars.delete(imageId));
    });
  }
  private async leaveDraft(): Promise<boolean> {
    if (!this.store.dirty()) return true;
    const generation = this.workspaceGeneration;
    const confirmed = await this.coordinator.confirm({
      title: 'Discard changes?',
      message: 'Your unsaved bot changes will be lost.',
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      confirmStyle: 'warning',
    });
    if (generation !== this.workspaceGeneration) return false;
    if (confirmed) this.store.discard();
    return confirmed;
  }
  protected conversationWorkspaceRoot(bot: BotRecord | BotSummary): string {
    if (bot.scope.kind === 'workspace') return bot.scope.workspaceRoot;
    return (
      this.layout.activeWorkspace()?.path ??
      this.store.workspaceRoots()[0] ??
      ''
    );
  }
  protected async talkToBot(id: string, reload = false): Promise<void> {
    if (this.busy() || (!this.store.canTalk() && !this.showsConversation(id))) {
      return;
    }
    this.workspaceNotice.set('');
    this.navigating.set(true);
    const generation = this.workspaceGeneration;
    try {
      if (
        !(await this.leaveDraft()) ||
        generation !== this.workspaceGeneration
      ) {
        return;
      }
      if (reload || id !== this.store.selected()?.id) {
        const loaded = await this.store.select(id);
        if (generation !== this.workspaceGeneration) return;
        if (!loaded) {
          // The open bot shows the error; a closed detail would hide it.
          if (id === this.store.selected()?.id) {
            this.detailOpen.set(true);
          } else if (!this.detailOpen() && this.store.draft()) {
            this.workspaceNotice.set(this.store.error()?.message ?? '');
          }
          return;
        }
      }
      const bot = this.store.selected();
      if (bot?.id !== id) return;
      // The read also says whether bots can still run here.
      if (!this.store.canTalk()) {
        // An open panel keeps its unsent text and its active work.
        const held =
          this.showsConversation(id) ||
          (this.conversationStore.botId() === id &&
            this.conversationHasActiveWork());
        if (!held) this.conversationStore.clear();
        this.detailMode.set(held ? 'talk' : 'edit');
        this.detailOpen.set(true);
        return;
      }
      this.detailMode.set('talk');
      this.detailOpen.set(true);
      const root = this.conversationWorkspaceRoot(bot);
      if (root && bot.enabled && bot.archivedAt == null) {
        const alreadyOpen =
          this.conversationStore.botId() === bot.id &&
          this.conversationStore.workspaceRoot() === root &&
          (this.conversationStore.conversation() !== null ||
            this.conversationStore.loading());
        if (!alreadyOpen) {
          void this.conversationStore.open(bot.id, root);
        }
      }
    } finally {
      this.navigating.set(false);
    }
  }
  /** Handles a deep link once: the query goes away before the bot opens. */
  private async takeLink(id: string, talk: boolean): Promise<void> {
    const sequence = ++this.linkSequence;
    this.pendingLink.set(null);
    await this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {},
      replaceUrl: true,
    });
    if (this.destroyRef.destroyed || sequence !== this.linkSequence) return;
    this.pendingLink.set({ id, talk });
  }
  private async openLinkedBot(link: {
    id: string;
    talk: boolean;
  }): Promise<void> {
    const known = () =>
      this.store.summaries().some((bot) => bot.id === link.id);
    if (!known()) {
      // The bot can be newer than the list on this page.
      const sequence = this.linkSequence;
      await this.store.refresh();
      if (this.destroyRef.destroyed || sequence !== this.linkSequence) return;
      if (
        known() ||
        this.store.list() === null ||
        this.store.listError() ||
        // A save started a newer read, so this list is not the last answer.
        this.store.loading()
      ) {
        // The page can be busy again, so wait once more.
        this.pendingLink.set(link);
      } else {
        this.workspaceNotice.set('The linked bot is not in this list.');
      }
      return;
    }
    // The draft card changes bots on the host, so a selected record can be old.
    if (
      link.talk &&
      (this.store.canTalk() || this.showsConversation(link.id))
    ) {
      await this.talkToBot(link.id, true);
      return;
    }
    const reload = link.id === this.store.selected()?.id;
    await this.selectBot(link.id);
    // Unsaved edits stay: the store does not read the bot again over them.
    if (reload) await this.store.select(link.id);
  }
  private showsConversation(id: string): boolean {
    return (
      this.detailMode() === 'talk' && this.conversationStore.botId() === id
    );
  }
  private conversationHasActiveWork(): boolean {
    return conversationHasActiveWork(
      this.conversationStore.conversation(),
      this.conversationStore.rollingOver(),
    );
  }
  protected openEditorFromTalk(): void {
    if (!this.conversationHasActiveWork()) {
      this.conversationStore.clear();
    }
    this.detailMode.set('edit');
  }
  protected async selectBot(id: string): Promise<void> {
    if (this.busy()) return;
    this.workspaceNotice.set('');
    // Selecting the bot that is already open must not drop its active work:
    // the editor offers Talk (and so Stop) for a disabled bot only while the
    // store holds that conversation.
    const keepActive =
      id === this.store.selected()?.id &&
      this.conversationStore.botId() === id &&
      this.conversationHasActiveWork();
    if (!keepActive) {
      this.conversationStore.clear();
    }
    this.detailMode.set('edit');
    if (id === this.store.selected()?.id) {
      this.detailOpen.set(true);
      return;
    }
    this.navigating.set(true);
    const generation = this.workspaceGeneration;
    try {
      if (
        (await this.leaveDraft()) &&
        generation === this.workspaceGeneration
      ) {
        await this.store.select(id);
        this.detailOpen.set(this.store.draft() !== null);
      }
    } finally {
      this.navigating.set(false);
    }
  }
  protected async newBot(): Promise<void> {
    if (this.busy() || !this.store.canCreate()) return;
    this.workspaceNotice.set('');
    this.conversationStore.clear();
    this.detailMode.set('edit');
    this.navigating.set(true);
    const generation = this.workspaceGeneration;
    try {
      if (!(await this.leaveDraft()) || generation !== this.workspaceGeneration)
        return;
      const requested = this.createScope();
      const choice =
        requested === 'user' || this.store.workspaceRoots().includes(requested)
          ? requested
          : '';
      if (requested !== choice) this.createScope.set('');
      const scope =
        choice === 'user'
          ? { kind: 'user' as const }
          : choice
            ? { kind: 'workspace' as const, workspaceRoot: choice }
            : undefined;
      if (this.store.newDraft(scope)) this.detailOpen.set(true);
    } finally {
      this.navigating.set(false);
    }
  }
  protected async back(): Promise<void> {
    if (this.busy()) return;
    this.navigating.set(true);
    const generation = this.workspaceGeneration;
    try {
      if (
        (await this.leaveDraft()) &&
        generation === this.workspaceGeneration
      ) {
        // Active work stays reachable: a disabled bot offers Talk (and so
        // Stop) only while the store holds its conversation. A send in flight
        // keeps the store too, so that its reply still applies.
        if (
          !this.conversationHasActiveWork() &&
          !this.conversationStore.busy()
        ) {
          this.conversationStore.clear();
        }
        this.detailMode.set('edit');
        this.detailOpen.set(false);
      }
    } finally {
      this.navigating.set(false);
    }
  }
  private async loadCatalogs(): Promise<void> {
    const sequence = ++this.catalogSequence;
    this.catalogLoading.set(true);
    this.catalogFailed.set(false);
    try {
      const [skills, tools] = await Promise.all([
        this.rpc.call('skillsSh:listInstalled', {}),
        this.rpc.call('agent:getClaudeBuiltins', {}),
      ]);
      if (sequence !== this.catalogSequence || this.destroyRef.destroyed)
        return;
      this.installedSkills.set(skills.isSuccess() ? skills.data.skills : []);
      this.knownToolIds.set(
        tools.isSuccess() ? tools.data.tools.map((tool) => tool.id) : [],
      );
      this.catalogFailed.set(!skills.isSuccess() || !tools.isSuccess());
    } catch {
      // degradation-audit: reported - editor displays the failed catalogue state.
      if (sequence === this.catalogSequence && !this.destroyRef.destroyed)
        this.catalogFailed.set(true);
    } finally {
      if (sequence === this.catalogSequence && !this.destroyRef.destroyed)
        this.catalogLoading.set(false);
    }
  }
}
