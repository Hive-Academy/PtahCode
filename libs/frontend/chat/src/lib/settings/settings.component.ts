import {
  Component,
  inject,
  ChangeDetectionStrategy,
  computed,
  signal,
  OnInit,
  effect,
  ElementRef,
  untracked,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import {
  LucideAngularModule,
  AppWindow,
  ArrowLeft,
  Plug,
  Layers,
  SlidersHorizontal,
  TableProperties,
  AudioLines,
  ShieldCheck,
  Play,
  RefreshCw,
} from 'lucide-angular';
import {
  MotionStageDirective,
  PROVIDER_MODELS_LOADER,
  PtahAlertComponent,
  PtahButtonDirective,
  PtahIconButtonDirective,
  PtahSettingsLayoutComponent,
  PtahStatusComponent,
  PtahStatePanelComponent,
  PtahFormSectionComponent,
  PtahSkeletonComponent,
} from '@ptah-extension/ui';
// Two declarations on purpose: each component import must hold only the `@defer`-only class, or
// Angular keeps the whole tab (Providers with its named-accounts UI and agents routing, Context Management) in the eager chunk.
import { ProvidersSettingsComponent } from './providers/providers-settings.component';
import type {
  ProvidersSettingsDrawerRequest,
  ProvidersSettingsFocusTarget,
} from './providers/providers-settings.component';
import { ProvidersModelsLoader } from './providers/providers-models-loader.service';
import { SettingsSaveFeedbackService } from './feedback/settings-save-feedback.service';
import { SettingsToastComponent } from './feedback/settings-toast.component';
import { AgentsRoutingSettingsComponent } from './providers/agents-routing-settings.component';
import type { AgentsRoutingFocusTarget } from './providers/agents-routing-settings.component';
import { OrchestrationSettingsComponent } from './ptah-ai/orchestration-settings.component';
import { DecisionMatrixPageComponent } from './ptah-ai/decision-matrix-page.component';
import { AdvancedSettingsComponent } from './advanced-settings.component';
import { BrowserProfilesPageComponent } from './advanced/browser-profiles/browser-profiles-page.component';
import { SearchVoiceSettingsComponent } from './search-voice-settings.component';
import { restoreSetupFocus } from './restore-setup-focus';
import {
  AppStateManager,
  AuthStateService,
  LayoutBreakpointService,
  ProvidersSettingsStateService,
  VSCodeService,
  type PendingSettingsDrawer,
  type PendingSettingsTab,
  type RequestedDrawerSettled,
} from '@ptah-extension/core';

const DRAWER_REQUESTS: Readonly<
  Record<PendingSettingsDrawer, ProvidersSettingsDrawerRequest>
> = {
  'claude-accounts': { connection: 'claude-cli', tab: 'accounts' },
  'codex-credentials': { providerId: 'openai-codex', tab: 'credentials' },
};

type PendingSection = NonNullable<PendingSettingsTab['section']>;

const PROVIDERS_SECTIONS: ReadonlySet<string> =
  new Set<ProvidersSettingsFocusTarget>([
    'main-agent',
    'main-model',
    'main-effort',
    'connections',
    'more-providers',
  ]);
/** The CLI matrix and the background roles: on the Providers tab, below the Main agent and Connections. */
const AGENTS_ROUTING_SECTIONS: ReadonlySet<string> =
  new Set<AgentsRoutingFocusTarget>([
    'background-models',
    'setup',
    'cli-agents',
    'memory-curator',
    'enhancement',
    'intern',
    'voice-refiner',
  ]);

const isProvidersSection = (
  section: PendingSection | undefined,
): section is ProvidersSettingsFocusTarget =>
  section !== undefined && PROVIDERS_SECTIONS.has(section);
const isAgentsRoutingSection = (
  section: PendingSection | undefined,
): section is AgentsRoutingFocusTarget =>
  section !== undefined && AGENTS_ROUTING_SECTIONS.has(section);

/**
 * SettingsComponent - Main settings page container
 *
 * Complexity Level: 2 (Container with visibility logic based on auth status)
 * Patterns: conditional rendering
 *
 * Reached as the `settings` ROUTE (`apps/ptah-extension-webview/src/app/app.routes.ts`),
 * eagerly rather than lazily: `initialView: 'settings'` is startup-reachable
 * and the boot auth check navigates here when no credential is configured.
 * Its own "back" button goes through `AppStateManager.setCurrentView('chat')`,
 * which is a Router navigation (TASK_2026_524 batch 1 — the old
 * "signal-based navigation" this comment described is gone).
 *
 * Responsibilities:
 * - Display settings page header with back navigation
 * - Container for settings sections (authentication, model selection, autopilot)
 * - Navigate back to chat view on back button click
 * - Conditional visibility: Show additional sections only after auth configured
 *
 * Child Components:
 * - ProvidersSettingsComponent + AgentsRoutingSettingsComponent: Providers tab (Main agent, Connections, then the
 *   CLI matrix and the background model roles)
 * - OrchestrationSettingsComponent: Context Management tab (tab id `orchestration`: subagent cache TTL, session
 *   budget, lane guards, context budgets, Codex agents, background queries)
 * - AdvancedSettingsComponent: Advanced tab (data portability, agent behaviour, MCP, VS Code LM)
 * - BrowserProfilesPageComponent: child page of Advanced, only in the desktop window
 * - SearchVoiceSettingsComponent: Search & Voice tab (web search, voice, go vet consent)
 *
 * Deep links (`AppStateManager.requestSettingsTab`) are routed by section to the tab that owns
 * it, whatever tab the caller named (implementation-plan.md Component 10); an unknown or missing
 * section opens the requested tab. See `applyPendingTab`.
 */
@Component({
  selector: 'ptah-settings',
  standalone: true,
  imports: [
    // Used only inside `@defer` in the template, so each tab compiles to its own lazy chunk.
    // Referencing any of these classes anywhere else in this file would make it eager again.
    ProvidersSettingsComponent,
    AgentsRoutingSettingsComponent,
    OrchestrationSettingsComponent,
    DecisionMatrixPageComponent,
    AdvancedSettingsComponent,
    BrowserProfilesPageComponent,
    SearchVoiceSettingsComponent,
    SettingsToastComponent,
    LucideAngularModule,
    MotionStageDirective,
    PtahAlertComponent,
    PtahButtonDirective,
    PtahIconButtonDirective,
    PtahSettingsLayoutComponent,
    PtahStatusComponent,
    PtahStatePanelComponent,
    PtahFormSectionComponent,
    PtahSkeletonComponent,
  ],
  // Page-scoped: the toast timer dies with the page; one models loader for every tab.
  providers: [
    SettingsSaveFeedbackService,
    { provide: PROVIDER_MODELS_LOADER, useClass: ProvidersModelsLoader },
  ],
  templateUrl: './settings.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Glass (data-glass on, any theme): the page plane clears like the other shell pages, so the blurred chrome
  // pane and its scene show behind the settings layout. Light and dark keep the solid surface-0 plane.
  styles: `
    :host-context([data-glass='on']) .settings-page {
      background-color: transparent;
    }
  `,
})
export class SettingsComponent implements OnInit {
  private readonly appState = inject(AppStateManager);
  private readonly vscodeService = inject(VSCodeService);
  private readonly providersState = inject(ProvidersSettingsStateService);
  readonly authState = inject(AuthStateService);
  private readonly document = inject(DOCUMENT);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly isCompact = inject(LayoutBreakpointService).isCompact;
  /** In compact navigation, opening without a target starts at the section list. */
  readonly compactDetail = signal(false);
  /** Set only while Settings was opened from a setup step. */
  readonly setupReturn = this.appState.settingsReturn;
  /** The pending drawer link; it stays pending in core until the drawer opens, so a remount repeats it. */
  private drawerLink: PendingSettingsTab | null = null;
  /** The linked Claude accounts could not be shown. */
  readonly accountsUnavailable = signal(false);
  private retryingAccounts = false;
  readonly ArrowLeftIcon = ArrowLeft;
  readonly SecurityIcon = ShieldCheck;
  /** Section icon of Setup: the icon map entry for the other Advanced sections. */
  readonly SetupIcon = SlidersHorizontal;
  readonly PlayIcon = Play;
  readonly RefreshIcon = RefreshCw;
  /**
   * Card tabs, in order. Each label is the button's exact accessible name (live-app scripts use it).
   */
  readonly settingsTabs = computed(() => {
    return [
      { id: 'claude-auth', label: 'Providers', icon: Plug },
      { id: 'orchestration', label: 'Context Management', icon: Layers },
      ...(this.vscodeService.isElectron
        ? ([
            {
              id: 'matrix',
              label: 'Decision matrix',
              icon: TableProperties,
              parent: 'orchestration',
            },
          ] as const)
        : []),
      {
        id: 'pro-features',
        label: 'Advanced',
        icon: SlidersHorizontal,
      },
      ...(this.showsBrowserProfiles
        ? ([
            {
              id: 'browser-profiles',
              label: 'Browser profiles',
              icon: AppWindow,
              parent: 'pro-features',
            },
          ] as const)
        : []),
      { id: 'tools', label: 'Search & Voice', icon: AudioLines },
    ] as const;
  });
  /** The icon of the open page, shown before the page title. */
  readonly activeTabIcon = computed(
    () =>
      this.settingsTabs().find((tab) => tab.id === this.selectedSettingsTab())
        ?.icon ?? null,
  );
  readonly activeSettingsTab = signal<
    | 'providers'
    | 'claude-auth'
    | 'orchestration'
    | 'matrix'
    | 'pro-features'
    | 'browser-profiles'
    | 'tools'
  >('claude-auth');
  readonly selectedSettingsTab = computed(() =>
    this.activeSettingsTab() === 'providers'
      ? 'claude-auth'
      : this.activeSettingsTab(),
  );
  readonly activeTabTitle = computed(
    () =>
      this.settingsTabs().find((tab) => tab.id === this.selectedSettingsTab())
        ?.label ?? 'Providers',
  );
  readonly activeTabDescription = computed(
    () =>
      ({
        providers:
          'Choose which models and CLI agents do the work, and in which order lanes run.',
        'claude-auth':
          'Choose which models and CLI agents do the work, and in which order lanes run.',
        orchestration:
          'Limits that keep chats and lanes inside your budget and plan limits.',
        matrix:
          'Routing suggestions, executor rotation and the ratings behind them.',
        'pro-features':
          'Import and export, agent behaviour, the MCP server, tools and setup.',
        'browser-profiles':
          'What agents may do in a Chrome profile where you are signed in.',
        tools: 'Web search providers, voice engines and workspace checks.',
      })[this.selectedSettingsTab()],
  );
  readonly contextRows = computed(() => [
    ...(this.workspaceName()
      ? [
          {
            key: 'workspace',
            term: 'Workspace',
            value: this.workspaceName(),
            title: this.workspacePath(),
          },
        ]
      : []),
    { key: 'app', term: 'App', value: this.appLabel, title: this.appLabel },
  ]);
  readonly settingsTabIndex = computed(() =>
    this.settingsTabs().findIndex(
      (tab) => tab.id === this.selectedSettingsTab(),
    ),
  );

  readonly providersTarget = signal<ProvidersSettingsFocusTarget | null>(null);
  /** Focus target for the CLI matrix / background roles part of the Providers tab. */
  readonly agentsRoutingTarget = signal<AgentsRoutingFocusTarget | null>(null);

  /**
   * Provider id carried by a deep-link into the settings page (e.g. the
   * tribunal panel's "Configure" action). Forwarded to ProvidersSettingsComponent,
   * which opens the setup wizard for that provider.
   */
  readonly requestedProviderId = signal<string | undefined>(undefined);
  readonly requestedDrawer = signal<ProvidersSettingsDrawerRequest | null>(
    null,
  );

  openCodexSettings(): void {
    this.setActiveTab('providers');
    this.endDrawerLink();
    this.requestedDrawer.set(
      this.isElectron
        ? { providerId: 'openai-codex', tab: 'credentials' }
        : null,
    );
  }

  readonly isElectron = this.vscodeService.isElectron;
  /** A remote client also reports Electron, but the host refuses the browser profile calls from it. */
  readonly showsBrowserProfiles =
    this.isElectron && !this.vscodeService.isRemoteClient;
  /** Header "App: …" label. */
  readonly appLabel = this.isElectron ? 'Desktop' : 'VS Code';

  runOnboardingAgain(): void {
    this.appState.setCurrentView('onboarding');
  }

  checkClaudeCode(): void {
    if (this.isElectron) this.appState.openOnboardingReady();
  }
  /** Header workspace path (full, for `title`); null until setting sources load or with no folder open. */
  readonly workspacePath = computed(
    () => this.providersState.scopes().data?.activePath ?? null,
  );
  readonly workspaceName = computed(
    () => this.workspacePath()?.split(/[\\/]/).filter(Boolean).pop() ?? null,
  );

  /**
   * Initialize: Load auth status on component mount.
   * Auth status is loaded via AuthStateService.
   */
  constructor() {
    // A request raised while Settings is already open (e.g. the connection
    // drawer's role link, or a role's provider setup) never re-runs ngOnInit, so react to it here.
    effect(() => {
      if (this.appState.pendingSettingsTab())
        untracked(() => this.applyPendingTab());
    });
  }

  /** The Providers page reports how the drawer request ended. */
  settleRequestedDrawer(result: RequestedDrawerSettled): void {
    const link = this.drawerLink;
    if (link) this.appState.settleRequestedDrawer(link, result);
    if (result === 'opened') {
      this.requestedDrawer.set(null);
      this.drawerLink = null;
      this.accountsUnavailable.set(false);
      return;
    }
    // A missing Codex connection has its own "Connect Codex" button on the page.
    if (link?.drawer !== 'claude-accounts' || this.accountsUnavailable())
      return;
    this.accountsUnavailable.set(true);
    const heading = this.element.nativeElement.querySelector('h1');
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }

  consumeRequestedDrawer(): void {
    this.requestedDrawer.set(null);
    this.endDrawerLink();
  }

  async retryAccounts(): Promise<void> {
    if (this.retryingAccounts) return;
    const link = this.drawerLink;
    this.retryingAccounts = true;
    try {
      await this.providersState.refreshConnections();
    } finally {
      this.retryingAccounts = false;
    }
    // The drawer can be open already, or the user can have left the tab.
    if (link && this.drawerLink === link)
      this.requestedDrawer.set({ ...DRAWER_REQUESTS['claude-accounts'] });
  }

  async backToSetup(): Promise<void> {
    const origin = await this.appState.returnToSetup();
    if (origin?.focusKey) restoreSetupFocus(this.document, origin.focusKey);
  }

  /** Ends a link that no longer applies, so a later visit does not open its drawer. */
  private endDrawerLink(): void {
    if (
      this.drawerLink &&
      this.appState.pendingSettingsTab() === this.drawerLink
    )
      this.appState.consumePendingSettingsTab();
    this.drawerLink = null;
    this.accountsUnavailable.set(false);
  }

  private applyDrawerLink(
    link: PendingSettingsTab,
    drawer: PendingSettingsDrawer,
  ): void {
    // ngOnInit and the constructor effect both see the same pending link.
    if (link === this.drawerLink) return;
    this.setActiveTab('providers');
    this.requestedProviderId.set(undefined);
    this.agentsRoutingTarget.set(null);
    this.accountsUnavailable.set(false);
    if (!this.isElectron) {
      this.appState.consumePendingSettingsTab();
      this.drawerLink = null;
      this.requestedDrawer.set(null);
      this.providersTarget.set('connections');
      return;
    }
    this.drawerLink = link;
    this.providersTarget.set(null);
    this.requestedDrawer.set({ ...DRAWER_REQUESTS[drawer] });
  }

  async ngOnInit(): Promise<void> {
    this.applyPendingTab();
    await this.authState.loadAuthStatus();
  }

  /**
   * The Providers page opened the wizard for the deep-linked provider: consume
   * the request (like `consumePendingSettingsTab`) so leaving and returning to
   * the Providers tab does not reopen it.
   */
  consumeRequestedProvider(providerId: string): void {
    if (this.requestedProviderId() === providerId)
      this.requestedProviderId.set(undefined);
  }

  /**
   * The one routing table for deep links (implementation-plan.md Component 10). The section decides the tab, not the
   * caller's `tab`: Providers sections and every `providerId` land on Providers. The `cli-agents`,
   * `background-models` and role sections (including `setup`) land on Providers too, where
   * `AgentsRoutingSettingsComponent` focuses the CLI matrix table
   * (`[data-testid="cli-matrix"]`) or opens the background roles. Callers that still name `tab: 'orchestration'` for
   * those sections keep working unchanged.
   */
  private applyPendingTab(): void {
    const link = this.appState.pendingSettingsTab();
    if (link?.drawer) {
      this.applyDrawerLink(link, link.drawer);
      return;
    }
    const pending = this.appState.consumePendingSettingsTab();
    if (!pending) return;
    // A newer link replaces a drawer request that is still waiting.
    if (this.drawerLink) this.consumeRequestedDrawer();
    const { section, providerId } = pending;
    if (providerId === 'gemini-api') {
      this.setActiveTab('providers');
      this.requestedProviderId.set(undefined);
      this.agentsRoutingTarget.set(null);
      if (this.isElectron) {
        this.requestedDrawer.set({
          providerId: 'gemini-api',
          tab: 'credentials',
        });
        this.providersTarget.set(null);
      } else {
        this.requestedDrawer.set(null);
        this.providersTarget.set('connections');
      }
      return;
    }
    this.requestedProviderId.set(providerId);
    if (providerId || isProvidersSection(section)) {
      this.setActiveTab('providers');
      this.providersTarget.set(isProvidersSection(section) ? section : null);
      this.agentsRoutingTarget.set(null);
    } else if (
      this.isElectron &&
      (section === 'capability-matrix' ||
        section === 'decision-matrix' ||
        section === 'host-routing' ||
        section === 'routing-suggestions' ||
        section === 'lane-rotation' ||
        section === 'matrix')
    ) {
      this.setActiveTab('matrix');
      this.providersTarget.set(null);
      this.agentsRoutingTarget.set(null);
    } else if (isAgentsRoutingSection(section)) {
      this.setActiveTab('providers');
      this.agentsRoutingTarget.set(section);
      this.providersTarget.set(null);
    } else {
      this.setActiveTab(pending.tab);
      this.providersTarget.set(null);
      this.agentsRoutingTarget.set(null);
    }
  }

  /**
   * Switch active settings tab
   */
  setActiveTab(
    tab:
      | 'providers'
      | 'claude-auth'
      | 'orchestration'
      | 'matrix'
      | 'pro-features'
      | 'browser-profiles'
      | 'tools',
  ): void {
    this.compactDetail.set(true);
    const next = tab === 'providers' ? 'claude-auth' : tab;
    if (next !== 'claude-auth') this.consumeRequestedDrawer();
    if (next !== this.activeSettingsTab()) {
      // A deep-link target belongs to the visit it opened: a tab is torn down when left and rebuilt on return, and a
      // kept target would re-open the roles (or a role's popover) and take focus again (Batch 35 revise, R3).
      // applyPendingTab sets the new target after this call.
      this.providersTarget.set(null);
      this.agentsRoutingTarget.set(null);
    }
    this.activeSettingsTab.set(next);
  }

  backToSettingsList(): void {
    this.compactDetail.set(false);
  }

  /**
   * Navigate back to chat view
   */
  backToChat(): void {
    this.appState.setCurrentView('chat');
  }

  /**
   * Recovery for a Providers chunk that failed to load. Angular and the module
   * loader cache the failure, so reopening Settings would fail again; a reload
   * restarts the renderer instead (as electron-shell's welcome screen does).
   */
  reloadWindow(): void {
    this.document.defaultView?.location.reload();
  }

  /**
   * A VS Code LM model change can change which CLIs are usable (#84). Re-detect through the
   * shared state: the Providers tab (which holds the CLI matrix) is never mounted while Advanced is shown.
   */
  onModelChanged(): void {
    void this.providersState.redetectClis();
  }
}
