import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  EnvironmentInjector,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
  type OnInit,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  SpaceCatalogService,
  SpaceSurfaceOutlet,
  SURFACE_ACTIVE,
} from '@ptah-extension/core';
import type {
  SpaceManifestSnapshot,
  SpaceNavigateOutcome,
  SpaceNavigatePush,
  SpaceOpenResult,
  SpaceSharedSnapshot,
} from '@ptah-extension/shared';
import type {
  SpaceBridgeErrorObject,
  SpacePromptRequest,
} from '@ptah-extension/shared/mcp-apps-contracts';
import {
  SPACE_BRIDGE_ERROR,
  SPACE_SELECTION_LIMITS,
} from '@ptah-extension/shared/mcp-apps-contracts';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { LucideAngularModule } from 'lucide-angular';
import { SpaceBridgeRequestError } from '../bridge/space-bridge';
import {
  SPACE_HOST_PORT,
  type SpaceLaunch,
  type SpaceReport,
} from '../bridge/space-host-port';
import { SpaceFrameHostComponent } from './space-frame-host.component';
import { SpaceChatDockComponent } from './space-chat-dock.component';
import { spaceMenuIcon } from './space-menu-icons';
import { mergeSelection, type SelectionItem } from './space-selection-merge';

type LanguageChoice = 'auto' | 'en' | 'ar';
type ClosedState = 'offline' | 'unauthorized' | 'invalid';
type PageState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly launch: SpaceLaunch }
  | { readonly kind: ClosedState; readonly reason?: string };

const INVALID_MANIFEST = 'The app menu could not be read.';

function resolveSpaceLocale(
  choice: LanguageChoice,
  browserLanguage?: string,
): string {
  return choice === 'auto' ? browserLanguage || 'en' : choice;
}

function localized(
  labels: Readonly<Record<string, string>> | undefined,
  locale: string,
): string | undefined {
  return (
    labels?.[locale] ??
    labels?.[languageOf(locale)] ??
    labels?.['en'] ??
    Object.values(labels ?? {})[0]
  );
}

function languageOf(locale: string): string {
  return locale.split('-')[0].toLowerCase();
}

const HOST_TRANSPORT_ERROR_REASONS = new Set([
  'network',
  'timeout',
  'session-expired',
  'http-error',
  'invalid-response',
]);

function readOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    // degradation-audit: optional-capability - the server origin is an optional label.
    return '';
  }
}

function failedLaunch(
  failure: Extract<SpaceOpenResult, { ok: false }>,
): PageState {
  if (
    failure.httpStatus === 401 ||
    failure.reason === 'unauthorized' ||
    failure.reason === 'missing-key'
  ) {
    return { kind: 'unauthorized' };
  }
  switch (failure.reason) {
    case 'invalid-resource':
      return {
        kind: 'invalid',
        reason:
          'The app document has an unsupported format or exceeds the size limit.',
      };
    case 'invalid-response':
      return {
        kind: 'invalid',
        reason: 'The app server sent an invalid response.',
      };
    case 'not-found':
      return { kind: 'invalid', reason: 'This Space is unavailable.' };
    default:
      return { kind: 'offline' };
  }
}

/** The Electron shell owns the attached view; the route selects the Space. */
@Component({
  selector: 'ptah-space-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
})
export class SpacePageComponent {
  public constructor() {
    const outlet = inject(SpaceSurfaceOutlet);
    const environmentInjector = inject(EnvironmentInjector);
    const route = inject(ActivatedRoute);
    inject(DestroyRef).onDestroy(() => outlet.cancelPendingSwitch());
    const params = toSignal(route.paramMap, {
      initialValue: route.snapshot.paramMap,
    });

    effect(() => {
      const spaceId = params().get('spaceId');
      if (!spaceId || !outlet.location()) return;
      void untracked(() =>
        outlet.show(spaceId, (container) => {
          const view = container.createComponent(SpacePageViewComponent, {
            environmentInjector,
          });
          view.setInput('spaceId', spaceId);
          return view;
        }),
      );
    });
  }
}

@Component({
  selector: 'ptah-space-page-view',
  imports: [
    RouterLink,
    LucideAngularModule,
    PtahButtonDirective,
    SpaceFrameHostComponent,
    SpaceChatDockComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class:
      'relative flex h-full min-h-0 flex-col bg-surface-0 text-base-content',
  },
  templateUrl: './space-page.component.html',
})
export class SpacePageViewComponent implements OnInit {
  private readonly document = inject(DOCUMENT);
  private readonly port = inject(SPACE_HOST_PORT);
  private readonly spaceCatalog = inject(SpaceCatalogService, {
    optional: true,
  });
  private readonly destroy = inject(DestroyRef);
  private readonly frame = viewChild(SpaceFrameHostComponent);
  private readonly connectionName = signal('');
  private readonly manifest = signal<SpaceManifestSnapshot | null>(null);
  private readonly hostLocale = signal<string | undefined>(undefined);
  private menuRefresh?: { launch: SpaceLaunch; queued: boolean };
  private closing = false;
  private leaving = false;
  private frameClose?: Promise<void>;

  public readonly spaceId = input.required<string>();
  protected readonly visible = inject(SURFACE_ACTIVE);
  protected readonly state = signal<PageState>({ kind: 'loading' });
  protected readonly origin = signal('');
  protected readonly currentPath = signal<string | null>(null);
  private readonly locationTitle = signal('');
  private readonly selection = signal<SpaceSharedSnapshot['selection']>([]);
  protected readonly promptItems = signal<readonly SelectionItem[]>([]);
  protected readonly promptPath = signal<string | null>(null);
  protected readonly draftRequests = signal<
    readonly { id: number; text: string }[]
  >([]);
  private nextDraftRequestId = 0;
  private promptVersion = 0;
  private sendVersion = 0;
  protected readonly dockOpen = signal(false);
  protected readonly dockMounted = signal(false);
  protected readonly sharing = signal(true);
  protected readonly chipVisible = signal(true);
  protected readonly navigationStatus = signal('');
  private navigationPath?: string;
  private navigationTimer?: ReturnType<typeof setTimeout>;
  protected readonly selectionLabels = computed(() =>
    this.snapshot()
      .selection.map(({ label }) => label)
      .join('\n'),
  );
  protected readonly promptItemSummary = computed(() =>
    this.promptItems()
      .slice(0, 5)
      .map(({ label }) => label)
      .join(', '),
  );
  protected readonly promptItemLabels = computed(() =>
    this.promptItems()
      .map(({ label }) => label)
      .join('\n'),
  );
  protected readonly language = signal<LanguageChoice>('auto');
  protected readonly browserLanguage = signal(
    this.document.defaultView?.navigator.language,
  );
  protected readonly locale = computed(() =>
    resolveSpaceLocale(
      this.language(),
      this.hostLocale() || this.browserLanguage(),
    ),
  );
  protected readonly direction = computed(() =>
    ['ar', 'fa', 'he', 'ur'].includes(languageOf(this.locale()))
      ? 'rtl'
      : 'ltr',
  );
  protected readonly appName = computed(
    () => this.connectionName() || this.title(),
  );
  protected readonly title = computed(
    () =>
      localized(this.manifest()?.title, this.locale()) ||
      this.connectionName() ||
      'Space',
  );
  protected readonly groups = computed(() => this.manifest()?.menu ?? []);
  protected readonly launch = computed(() => {
    const state = this.state();
    return state.kind === 'ready' ? state.launch : null;
  });
  protected readonly snapshot = computed<SpaceSharedSnapshot>(() => {
    const shareContext = this.sharing() && this.chipVisible();
    const currentPath = this.currentPath() ?? '/';
    const path = shareContext
      ? (this.promptPath() ?? currentPath)
      : currentPath;
    const rawTitle =
      path === currentPath
        ? this.locationTitle() || this.pageTitle(currentPath)
        : this.pageTitle(path);
    return {
      space: { title: this.title(), origin: this.origin() },
      path,
      title: rawTitle.slice(0, SPACE_SELECTION_LIMITS.titleMax),
      selection: shareContext
        ? mergeSelection(
            this.selection(),
            this.promptItems(),
            SPACE_SELECTION_LIMITS.itemsMax,
          )
        : [],
    };
  });
  protected readonly hasCounts = computed(
    () => this.state().kind !== 'offline',
  );
  protected readonly manifestWarning = signal(false);
  protected readonly hostsChanged = signal(false);
  protected readonly keyForm = signal(false);
  protected readonly savingKey = signal(false);
  protected readonly keyError = signal('');
  protected readonly icon = spaceMenuIcon;
  protected readonly menuLabel = (labels: Readonly<Record<string, string>>) =>
    localized(labels, this.locale());

  public constructor() {
    effect((onCleanup) => {
      const instanceId = this.launch()?.instanceId;
      if (!instanceId) return;
      const unsubscribe = this.port.onNavigate?.(
        instanceId,
        (request) => this.navigateForAgent(request),
        () =>
          this.showNavigationStatus(
            'Could not report navigation to the agent.',
          ),
      );
      if (unsubscribe) onCleanup(unsubscribe);
    });
  }

  public ngOnInit(): void {
    this.destroy.onDestroy(() => {
      this.dismissNavigationStatus();
      void this.release(this.launch());
    });
    void this.open();
  }

  protected onLanguage(choice: string): void {
    if (choice === 'auto' || choice === 'en' || choice === 'ar')
      this.language.set(choice);
  }

  protected refreshBrowserLanguage(): void {
    this.browserLanguage.set(this.document.defaultView?.navigator.language);
  }

  protected async retry(): Promise<void> {
    if (
      this.state().kind === 'loading' ||
      this.savingKey() ||
      this.closing ||
      this.leaving
    )
      return;
    const launch = this.launch();
    this.closing = true;
    try {
      await this.closeFrame();
      if (this.leaving || this.destroy.destroyed) return;
      this.state.set({ kind: 'loading' });
      await this.release(launch);
      if (!this.leaving && !this.destroy.destroyed) await this.open();
    } finally {
      this.closing = false;
      if (!this.leaving) this.frameClose = undefined;
    }
  }

  /** Called by the shell before replacing the attached view. */
  public async close(): Promise<void> {
    this.leaving = true;
    await this.closeFrame();
  }

  private closeFrame(): Promise<void> {
    return (this.frameClose ??= this.frame()?.close() ?? Promise.resolve());
  }

  protected navigate(path: string): void {
    // degradation-audit: optional-capability - rejected navigation leaves the last accepted location active.
    void this.frame()
      ?.navigate({ path })
      .catch(() => undefined);
  }

  protected toggleSharing(): void {
    this.sharing.update((sharing) => !sharing);
    this.chipVisible.set(true);
  }

  protected removeContext(): void {
    this.chipVisible.set(false);
    this.sharing.set(false);
  }

  protected showContext(): void {
    this.chipVisible.set(true);
    this.sharing.set(true);
  }

  protected dismissNavigationStatus(): void {
    clearTimeout(this.navigationTimer);
    this.navigationTimer = undefined;
    this.navigationPath = undefined;
    this.navigationStatus.set('');
  }

  private showNavigationStatus(message: string, path?: string): void {
    this.dismissNavigationStatus();
    this.navigationPath = path;
    this.navigationStatus.set(message);
    this.navigationTimer = setTimeout(
      () => this.dismissNavigationStatus(),
      5_000,
    );
  }

  protected toggleDock(): void {
    this.dockMounted.set(true);
    this.dockOpen.update((open) => !open);
  }

  protected readonly acceptPrompt = (request: SpacePromptRequest): boolean => {
    if (
      this.leaving ||
      this.closing ||
      this.destroy.destroyed ||
      !this.visible() ||
      !this.launch()?.instanceId
    ) {
      return false;
    }
    this.dockMounted.set(true);
    this.dockOpen.set(true);
    this.draftRequests.update((queue) =>
      [...queue, { id: ++this.nextDraftRequestId, text: request.prompt }].slice(
        -20,
      ),
    );
    if (request.items !== undefined) {
      this.promptItems.set(
        request.items.map(({ type, id, label }) => ({ type, id, label })),
      );
      this.promptVersion++;
    }
    if (request.path !== undefined) {
      this.promptPath.set(request.path);
      this.promptVersion++;
    }
    return true;
  };

  protected onSendStarted(): void {
    this.sendVersion = this.promptVersion;
  }

  protected onPromptSent(): void {
    if (this.promptVersion === this.sendVersion) {
      this.clearPromptContext();
    }
  }

  protected clearPromptContext(): void {
    this.promptItems.set([]);
    this.promptPath.set(null);
  }

  private pageTitle(path: string): string {
    const item = this.groups()
      .flatMap((group) => group.items)
      .find((entry) => entry.path === path);
    return (item && this.menuLabel(item.label)) || path;
  }

  private async navigateForAgent(
    request: SpaceNavigatePush,
  ): Promise<SpaceNavigateOutcome> {
    const frame = this.frame();
    const launch = this.launch();
    const failure = {
      error: {
        code: SPACE_BRIDGE_ERROR.internalError,
        message: 'The Space could not navigate.',
      },
    };
    if (
      !frame ||
      launch?.instanceId !== request.spaceInstanceId ||
      this.closing ||
      this.leaving
    )
      return failure;
    this.dismissNavigationStatus();
    try {
      const { path } = await frame.navigate({
        path: request.path,
        highlight: request.highlight,
      });
      if (this.launch() !== launch || this.closing || this.leaving)
        return failure;
      const title =
        (this.currentPath() === path && this.locationTitle()) ||
        this.pageTitle(path);
      this.showNavigationStatus(`The agent opened ${title}`, path);
      return { result: { path } };
    } catch (error: unknown) {
      // The frame can supply app error data. Report a fixed failure across the agent boundary.
      if (
        error instanceof SpaceBridgeRequestError &&
        error.reason === 'superseded'
      ) {
        return {
          error: {
            code: SPACE_BRIDGE_ERROR.superseded,
            message: 'Space navigation was superseded.',
          },
        };
      }
      return failure;
    }
  }

  protected async onReport(report: SpaceReport): Promise<void> {
    if (this.leaving || this.closing) return;
    if (report.kind === 'location') {
      if (this.currentPath() !== report.path) {
        this.promptPath.set(null);
      }
      this.currentPath.set(report.path);
      this.locationTitle.set(report.title);
      if (this.navigationPath === report.path && this.navigationStatus()) {
        this.navigationStatus.set(
          `The agent opened ${report.title || this.pageTitle(report.path)}`,
        );
      }
    }
    if (report.kind === 'selection') {
      this.selection.set(
        report.items.map(({ type, id, label }) => ({ type, id, label })),
      );
    }
    if (report.kind !== 'menu') return;

    const launch = this.launch();
    if (!launch) return;
    if (this.menuRefresh?.launch === launch) {
      this.menuRefresh.queued = true;
      return;
    }

    const refresh = { launch, queued: false };
    this.menuRefresh = refresh;
    const isCurrent = () =>
      !this.leaving &&
      !this.closing &&
      !this.destroy.destroyed &&
      this.launch() === launch;
    try {
      do {
        refresh.queued = false;
        await this.refreshMenu(isCurrent);
      } while (refresh.queued && isCurrent());
    } finally {
      if (this.menuRefresh === refresh) this.menuRefresh = undefined;
    }
  }

  private async refreshMenu(isCurrent: () => boolean): Promise<void> {
    try {
      const result = await this.port.refreshManifest(this.spaceId());
      if (!isCurrent()) return;
      if (result.ok && result.manifest !== undefined) {
        this.manifest.set(result.manifest);
        void this.spaceCatalog?.refresh();
      }
      this.manifestWarning.set(!result.ok || Boolean(result.manifestWarning));
    } catch {
      // degradation-audit: reported - show a menu warning and keep the last accepted menu.
      if (isCurrent()) this.manifestWarning.set(true);
    }
  }

  protected onAppError(error: SpaceBridgeErrorObject): void {
    const launch = this.launch();
    if (!launch || this.closing || this.leaving) return;
    const details = error.data;
    const httpStatus =
      typeof details === 'object' && details !== null && 'httpStatus' in details
        ? details.httpStatus
        : undefined;
    if (error.code === -32001 && httpStatus === 401) {
      this.state.set({ kind: 'unauthorized' });
    } else if (error.code === -32002) {
      const reason =
        typeof details === 'object' && details !== null && 'reason' in details
          ? details.reason
          : undefined;
      if (
        typeof reason !== 'string' ||
        !HOST_TRANSPORT_ERROR_REASONS.has(reason)
      ) {
        return;
      }
      this.state.set(
        reason === 'invalid-response'
          ? {
              kind: 'invalid',
              reason: 'The app server sent an invalid response.',
            }
          : { kind: 'offline' },
      );
    } else {
      return;
    }
    void this.release(launch);
  }

  protected async saveKey(
    event: Event,
    field: HTMLInputElement,
  ): Promise<void> {
    event.preventDefault();
    if (!field.value || this.savingKey() || this.closing) return;

    this.savingKey.set(true);
    this.keyError.set('');
    try {
      const saving = this.port.saveConnection(this.connectionId, field.value);
      field.value = '';
      const result = await saving;
      if (this.destroy.destroyed) return;
      if (!result.ok) {
        this.keyError.set(result.message || 'The new key could not be saved.');
        return;
      }
    } catch {
      // degradation-audit: reported - show a closed error without exposing transport details.
      field.value = '';
      this.keyError.set('The new key could not be saved.');
      return;
    } finally {
      this.savingKey.set(false);
    }

    this.keyForm.set(false);
    void this.spaceCatalog?.refresh();
    await this.retry();
  }

  private get connectionId(): string {
    return this.spaceId().split(':', 1)[0];
  }

  private async open(): Promise<void> {
    this.keyForm.set(false);
    this.keyError.set('');
    try {
      // degradation-audit: optional-capability - the connection supplies display labels only.
      const connection = await this.port
        .connection(this.connectionId)
        .catch(() => undefined);
      if (this.leaving || this.destroy.destroyed) return;
      if (connection) {
        this.connectionName.set(connection.name);
        this.origin.set(readOrigin(connection.serverUrl));
      }
      const path = this.currentPath() ?? undefined;
      const result = await this.port.open(this.spaceId(), path);
      if (this.leaving || this.destroy.destroyed) {
        if (result.ok) void this.release({ instanceId: result.instanceId });
        return;
      }
      if (!result.ok) {
        this.state.set(failedLaunch(result));
        return;
      }
      this.origin.set(
        result.serverOrigin ||
          this.origin() ||
          readOrigin(result.documentUrl) ||
          `ptah-space://${result.host}`,
      );
      if (result.hostsChanged) this.hostsChanged.set(true);
      this.hostLocale.set(result.hostLocale);
      this.manifest.set(result.manifest);
      this.manifestWarning.set(Boolean(result.manifestWarning));
      if (!result.manifest && result.manifestWarning) {
        this.state.set({ kind: 'invalid', reason: INVALID_MANIFEST });
        void this.release({ instanceId: result.instanceId });
        return;
      }
      const currentPath = result.path ?? path ?? result.manifest?.home ?? '/';
      this.currentPath.set(currentPath);
      this.locationTitle.set('');
      this.selection.set([]);
      this.promptItems.set([]);
      this.promptPath.set(null);
      this.draftRequests.set([]);
      this.sharing.set(true);
      this.chipVisible.set(true);
      this.dismissNavigationStatus();
      this.state.set({
        kind: 'ready',
        launch: {
          host: result.host,
          spaceKey: result.spaceKey,
          instanceId: result.instanceId,
          spaceId: result.spaceId,
          title: this.title(),
          path: currentPath,
          launchResult: result.launchResult,
          toolInfo: { tool: result.toolInfo },
          hostVersion: result.hostVersion ?? '0.0.0',
        },
      });
    } catch {
      if (!this.leaving && !this.destroy.destroyed)
        this.state.set({ kind: 'offline' });
    }
  }

  private async release(
    launch: Pick<SpaceLaunch, 'instanceId'> | null,
  ): Promise<void> {
    if (launch?.instanceId) {
      // degradation-audit: optional-capability - closing an already removed view is best effort.
      await this.port.close(launch.instanceId).catch(() => undefined);
    }
  }
}
