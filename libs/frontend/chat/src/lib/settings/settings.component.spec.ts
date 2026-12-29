import { TableProperties } from 'lucide-angular';
import {
  Component,
  Input,
  NgModule,
  type OnInit,
  input,
  output,
  ChangeDetectionStrategy,
  signal,
  CUSTOM_ELEMENTS_SCHEMA,
} from '@angular/core';

jest.mock('ngx-markdown', () => {
  @Component({
    // eslint-disable-next-line @angular-eslint/component-selector
    selector: 'markdown',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `<div data-test="markdown-stub">{{ data }}</div>`,
  })
  class MarkdownStubComponent {
    @Input() data: string | null | undefined = '';
  }

  @NgModule({
    imports: [MarkdownStubComponent],
    exports: [MarkdownStubComponent],
  })
  class MarkdownModule {}

  return {
    MarkdownModule,
    MarkdownComponent: MarkdownStubComponent,
    provideMarkdown: () => [],
    MARKED_OPTIONS: 'MARKED_OPTIONS',
    CLIPBOARD_OPTIONS: 'CLIPBOARD_OPTIONS',
    MARKED_EXTENSIONS: 'MARKED_EXTENSIONS',
    MERMAID_OPTIONS: 'MERMAID_OPTIONS',
    SANITIZE: 'SANITIZE',
  };
});

import {
  DeferBlockBehavior,
  DeferBlockState,
  TestBed,
  type ComponentFixture,
} from '@angular/core/testing';
import {
  AppStateManager,
  AuthStateService,
  ClaudeRpcService,
  ProvidersSettingsStateService,
  VSCodeService,
  type PendingSettingsTab,
  type ProvidersSettingsCommit,
  type ProvidersSettingsSection,
} from '@ptah-extension/core';
import type { ConfigGetScopesResult } from '@ptah-extension/shared';
import { provideSurfaceRouterTesting } from '@ptah-extension/core/testing';
import {
  MotionStageDirective,
  PtahButtonDirective,
  PtahIconButtonDirective,
  PtahSettingsLayoutComponent,
  PtahDescriptionListComponent,
  PtahStatusComponent,
  PtahStatePanelComponent,
  PtahSkeletonComponent,
  PtahFormSectionComponent,
} from '@ptah-extension/ui';
import { SettingsComponent } from './settings.component';
import { OrchestrationSettingsComponent } from './ptah-ai/orchestration-settings.component';
import { AgentsRoutingSettingsComponent } from './providers/agents-routing-settings.component';

/** The deferred CLI matrix: only the table the `cli-agents` deep link focuses (Batch 34). */
@Component({
  selector: 'ptah-cli-orchestration-matrix',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template:
    '<table data-testid="cli-matrix" tabindex="-1" aria-label="CLI matrix"><tbody><tr><td>Codex</td></tr></tbody></table>',
})
class CliMatrixStub {
  readonly codexSettingsRequested = output<void>();
}

/** The slice of the shared Providers state the shell, the agents routing and the Context Management container read. */
function providersStateFake() {
  const unloaded = { status: 'unloaded' as const, data: null, error: null };
  return {
    scopes: signal<ProvidersSettingsSection<ConfigGetScopesResult>>(unloaded),
    commit: signal<ProvidersSettingsCommit>({
      status: 'idle',
      saved: [],
      unsaved: [],
      unconfirmed: [],
      refreshFailed: false,
      message: null,
    }),
    cliAgents: signal(unloaded),
    cliModels: signal(unloaded),
    orchestration: signal(unloaded),
    open: jest.fn(async () => undefined),
    redetectClis: jest.fn(async () => undefined),
  };
}

function authStateFake() {
  return {
    isLoading: signal(false),
    hasAnyCredential: signal(false),
    showProviderModels: signal(false),
    effectiveProviderId: signal('openrouter'),
    hasProviderCredential: signal(false),
    isCustomProviderSelected: signal(false),
    selectedCustomHost: signal<string | null>(null),
    loadAuthStatus: jest.fn().mockResolvedValue(undefined),
  };
}

describe('SettingsComponent deep-link', () => {
  let appState: AppStateManager;
  let providersStateStub: ReturnType<typeof providersStateFake>;

  const authStateStub = {
    isLoading: signal(false),
    hasAnyCredential: signal(false),
    showProviderModels: signal(false),
    loadAuthStatus: jest.fn().mockResolvedValue(undefined),
  };

  const vscodeServiceStub = {
    isElectron: false,
  };

  const claudeRpcStub = {
    call: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(() => {
    providersStateStub = providersStateFake();
    TestBed.configureTestingModule({
      providers: [
        // The real `AppStateManager` reads the current surface from the Router
        // (TASK_2026_524), so it cannot be constructed without a route table.
        ...provideSurfaceRouterTesting(),
        AppStateManager,
        { provide: AuthStateService, useValue: authStateStub },
        { provide: VSCodeService, useValue: vscodeServiceStub },
        { provide: ClaudeRpcService, useValue: claudeRpcStub },
        {
          provide: ProvidersSettingsStateService,
          useValue: providersStateStub,
        },
      ],
    });
    TestBed.overrideComponent(SettingsComponent, {
      set: { imports: [MotionStageDirective], template: '' },
    });
    appState = TestBed.inject(AppStateManager);
  });

  afterEach(() => {
    vscodeServiceStub.isElectron = false;
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('openSettingsTab sets the pending target', () => {
    // Replaces `WebviewNavigationService.navigateToSettingsTab`, which did the
    // same two things: raise the pending tab, then go to the Settings surface.
    // Only the request half is asserted here — the surface half belongs to the
    // Router and is pinned in `libs/frontend/core`.
    appState.openSettingsTab('orchestration');

    expect(appState.pendingSettingsTab()).toEqual({
      tab: 'orchestration',
      providerId: undefined,
    });
  });

  it('ngOnInit consumes the pending tab and selects orchestration', async () => {
    appState.requestSettingsTab({ tab: 'orchestration' });

    const fixture = TestBed.createComponent(SettingsComponent);
    await fixture.componentInstance.ngOnInit();

    expect(fixture.componentInstance.activeSettingsTab()).toBe('orchestration');
    expect(fixture.componentInstance.compactDetail()).toBe(true);
    expect(appState.consumePendingSettingsTab()).toBeNull();
  });

  it('starts at the section list without a target and keeps the selected section on Back', () => {
    const fixture = TestBed.createComponent(SettingsComponent);
    const page = fixture.componentInstance;
    expect(page.compactDetail()).toBe(false);
    page.setActiveTab('tools');
    expect(page.compactDetail()).toBe(true);
    page.backToSettingsList();
    expect(page.compactDetail()).toBe(false);
    expect(page.selectedSettingsTab()).toBe('tools');
  });
  it('routes Codex to Providers and clears the drawer request on tab departure', () => {
    vscodeServiceStub.isElectron = true;
    const fixture = TestBed.createComponent(SettingsComponent);
    const shell = fixture.componentInstance;
    shell.setActiveTab('orchestration');
    shell.openCodexSettings();
    expect(shell.activeSettingsTab()).toBe('claude-auth');
    expect(shell.requestedDrawer()).toEqual({
      providerId: 'openai-codex',
      tab: 'credentials',
    });
    shell.setActiveTab('tools');
    expect(shell.requestedDrawer()).toBeNull();
  });

  it('opens ordinary Providers on non-Electron hosts', () => {
    const fixture = TestBed.createComponent(SettingsComponent);
    fixture.componentInstance.openCodexSettings();
    expect(fixture.componentInstance.activeSettingsTab()).toBe('claude-auth');
    expect(fixture.componentInstance.requestedDrawer()).toBeNull();
  });

  it('routes gemini-api setup to the Gemini API Credentials drawer on Electron without opening the generic wizard', async () => {
    vscodeServiceStub.isElectron = true;
    const page = await landWith({ tab: 'providers', providerId: 'gemini-api' });
    expect(page.activeSettingsTab()).toBe('claude-auth');
    expect(page.requestedProviderId()).toBeUndefined();
    expect(page.requestedDrawer()).toEqual({
      providerId: 'gemini-api',
      tab: 'credentials',
    });
    expect(page.providersTarget()).toBeNull();
    expect(page.agentsRoutingTarget()).toBeNull();
    page.setActiveTab('tools');
    expect(page.requestedDrawer()).toBeNull();
  });

  it('falls back to focusing Connections for gemini-api setup on non-Electron hosts', async () => {
    vscodeServiceStub.isElectron = false;
    const page = await landWith({ tab: 'providers', providerId: 'gemini-api' });
    expect(page.activeSettingsTab()).toBe('claude-auth');
    expect(page.requestedProviderId()).toBeUndefined();
    expect(page.requestedDrawer()).toBeNull();
    expect(page.providersTarget()).toBe('connections');
    expect(page.agentsRoutingTarget()).toBeNull();
  });

  async function landWith(request: PendingSettingsTab) {
    appState.requestSettingsTab(request);
    const fixture = TestBed.createComponent(SettingsComponent);
    await fixture.componentInstance.ngOnInit();
    return fixture.componentInstance;
  }

  // Routing table, implementation-plan.md Component 10 (S5 rows).
  it('routes a providerId from any tab to Providers for the setup wizard, with no section focus', async () => {
    const page = await landWith({
      tab: 'orchestration',
      providerId: 'openrouter',
    });
    expect(page.activeSettingsTab()).toBe('claude-auth');
    expect(page.requestedProviderId()).toBe('openrouter');
    expect(page.providersTarget()).toBeNull();
    expect(page.agentsRoutingTarget()).toBeNull();
  });

  it.each([
    'main-agent',
    'main-model',
    'main-effort',
    'connections',
    'more-providers',
  ] as const)(
    'routes the %s section to Providers and focuses it there',
    async (section) => {
      const page = await landWith({ tab: 'orchestration', section });
      expect(page.activeSettingsTab()).toBe('claude-auth');
      expect(page.providersTarget()).toBe(section);
      expect(page.agentsRoutingTarget()).toBeNull();
    },
  );

  // Callers (memory diagnostics, tribunal, the connection drawer...) may still name tab 'orchestration': the section wins.
  it.each(
    (['orchestration', 'providers'] as const).flatMap((tab) =>
      (
        ['background-models', 'setup', 'memory-curator', 'enhancement'] as const
      ).map((section) => ({ tab, section })),
    ),
  )(
    'routes the $section background-role section requested for $tab to the agents routing on Providers',
    async (request) => {
      const page = await landWith(request);
      expect(page.activeSettingsTab()).toBe('claude-auth');
      expect(page.agentsRoutingTarget()).toBe(request.section);
      expect(page.providersTarget()).toBeNull();
    },
  );

  it('gives a provider sign-in request focus when a Setup section is also present', async () => {
    const page = await landWith({
      tab: 'providers',
      section: 'setup',
      providerId: 'openrouter',
    });
    expect(page.requestedProviderId()).toBe('openrouter');
    expect(page.providersTarget()).toBeNull();
    expect(page.agentsRoutingTarget()).toBeNull();
  });

  it.each(['orchestration', 'providers'] as const)(
    'routes cli-agents requested for %s to Providers (the CLI matrix lives there)',
    async (tab) => {
      const page = await landWith({ tab, section: 'cli-agents' });
      expect(page.activeSettingsTab()).toBe('claude-auth');
      expect(page.agentsRoutingTarget()).toBe('cli-agents');
      expect(page.providersTarget()).toBeNull();
    },
  );

  it('opens Context Management (tab id orchestration) with no focus when there is no section', async () => {
    const page = await landWith({ tab: 'orchestration' });
    expect(page.activeSettingsTab()).toBe('orchestration');
    expect(page.agentsRoutingTarget()).toBeNull();
    expect(page.providersTarget()).toBeNull();
  });

  it.each([
    'capability-matrix',
    'decision-matrix',
    'matrix',
    'host-routing',
    'routing-suggestions',
    'lane-rotation',
  ] as const)(
    'routes the old %s section deep link to the Decision matrix child page',
    async (section) => {
      vscodeServiceStub.isElectron = true;
      const page = await landWith({ tab: 'orchestration', section });
      expect(page.activeSettingsTab()).toBe('matrix');
      expect(page.selectedSettingsTab()).toBe('matrix');
      expect(
        page.settingsTabs().find((tab) => tab.id === 'matrix'),
      ).toMatchObject({
        label: 'Decision matrix',
        parent: 'orchestration',
        icon: TableProperties,
      });
      expect(page.providersTarget()).toBeNull();
    },
  );

  it('opens the requested tab with no focus when there is no section', async () => {
    const page = await landWith({ tab: 'pro-features' });
    expect(page.activeSettingsTab()).toBe('pro-features');
    expect(page.providersTarget()).toBeNull();
    expect(page.agentsRoutingTarget()).toBeNull();
  });

  it('falls back to the requested tab for an unknown section', async () => {
    const page = await landWith({
      tab: 'tools',
      section: 'not-a-section' as PendingSettingsTab['section'],
    });
    expect(page.activeSettingsTab()).toBe('tools');
    expect(page.providersTarget()).toBeNull();
    expect(page.agentsRoutingTarget()).toBeNull();
  });

  it('R2.7: reacts to a pending tab raised while Settings is already open', async () => {
    const fixture = TestBed.createComponent(SettingsComponent);
    await fixture.componentInstance.ngOnInit();
    fixture.componentInstance.setActiveTab('pro-features');
    fixture.detectChanges();
    // A cli-agents request raised while Settings is already open.
    appState.requestSettingsTab({ tab: 'providers', section: 'cli-agents' });
    TestBed.tick();
    expect(fixture.componentInstance.activeSettingsTab()).toBe('claude-auth');
    expect(fixture.componentInstance.agentsRoutingTarget()).toBe('cli-agents');
    expect(appState.pendingSettingsTab()).toBeNull();
  });

  // Batch 35: a background role's "Set up" raises `requestSettingsTab({tab:'providers', providerId})`; Settings is
  // already open, so the pending-tab effect lands on Providers with the wizard's provider.
  it('a background role asking for provider setup (raised while open) switches to Providers with that provider', async () => {
    const fixture = TestBed.createComponent(SettingsComponent);
    await fixture.componentInstance.ngOnInit();
    fixture.componentInstance.setActiveTab('orchestration');
    fixture.detectChanges();
    appState.requestSettingsTab({ tab: 'providers', providerId: 'z-ai' });
    TestBed.tick();
    expect(fixture.componentInstance.activeSettingsTab()).toBe('claude-auth');
    expect(fixture.componentInstance.requestedProviderId()).toBe('z-ai');
    expect(appState.pendingSettingsTab()).toBeNull();
  });

  // Batch 35 revise R3: a deep-link target belongs to the visit it opened; leaving the tab clears it.
  it('clears a deep-link target when the tab changes, so a later visit does not re-apply it', async () => {
    const page = await landWith({
      tab: 'orchestration',
      section: 'enhancement',
    });
    expect(page.agentsRoutingTarget()).toBe('enhancement');
    page.setActiveTab('providers');
    expect(page.agentsRoutingTarget()).toBe('enhancement');
    page.setActiveTab('pro-features');
    expect(page.agentsRoutingTarget()).toBeNull();
    page.setActiveTab('providers');
    expect(page.agentsRoutingTarget()).toBeNull();
    const providers = await landWith({
      tab: 'orchestration',
      section: 'connections',
    });
    expect(providers.providersTarget()).toBe('connections');
    providers.setActiveTab('tools');
    expect(providers.providersTarget()).toBeNull();
  });

  it('#84: a VS Code LM model change re-detects CLIs through the shared state', async () => {
    const page = await landWith({ tab: 'pro-features' });
    page.onModelChanged();
    expect(providersStateStub.redetectClis).toHaveBeenCalledTimes(1);
  });

  it('ngOnInit leaves the default tab when no pending target', async () => {
    const fixture = TestBed.createComponent(SettingsComponent);
    await fixture.componentInstance.ngOnInit();

    expect(fixture.componentInstance.activeSettingsTab()).toBe('claude-auth');
  });
});

/**
 * Plan :571-574: the harness cannot raise a pending-tab request, so this is the proof that a deep link
 * reaches the real agents routing on the Providers tab, and that a direct Context Management landing
 * opens the shared state without mounting the Providers page.
 */
describe('SettingsComponent agents-routing landing', () => {
  /** Lands on Settings with `request` and renders the real agents routing (children unresolved but the matrix stub). */
  async function land(request: PendingSettingsTab) {
    const state = providersStateFake();
    TestBed.configureTestingModule({
      providers: [
        ...provideSurfaceRouterTesting(),
        AppStateManager,
        { provide: AuthStateService, useValue: authStateFake() },
        {
          provide: VSCodeService,
          useValue: { isElectron: false, isAvailableRemotely: () => true },
        },
        {
          provide: ClaudeRpcService,
          useValue: { call: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: ProvidersSettingsStateService, useValue: state },
      ],
    });
    TestBed.overrideComponent(SettingsComponent, {
      set: {
        imports: [
          PtahSettingsLayoutComponent,
          PtahDescriptionListComponent,
          PtahStatusComponent,
          PtahStatePanelComponent,
          PtahSkeletonComponent,
          PtahFormSectionComponent,
          AgentsRoutingSettingsComponent,
          MotionStageDirective,
          PtahButtonDirective,
          PtahIconButtonDirective,
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
    TestBed.overrideComponent(AgentsRoutingSettingsComponent, {
      set: { imports: [CliMatrixStub], schemas: [CUSTOM_ELEMENTS_SCHEMA] },
    });
    TestBed.inject(AppStateManager).requestSettingsTab(request);
    const fixture = TestBed.createComponent(SettingsComponent);
    await fixture.componentInstance.ngOnInit();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  afterEach(() => TestBed.resetTestingModule());

  // Background roles stay visible; deep links scroll and focus the section.
  const scrollIntoView = jest.fn();
  const originalScrollIntoView = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'scrollIntoView',
  );
  beforeEach(() => {
    scrollIntoView.mockClear();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
  });
  afterEach(() => {
    if (originalScrollIntoView) {
      Object.defineProperty(
        HTMLElement.prototype,
        'scrollIntoView',
        originalScrollIntoView,
      );
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });
  it.each([
    'background-models',
    'setup',
    'memory-curator',
    'enhancement',
  ] as const)(
    'scrolls to and focuses the always-visible background section for the %s deep link',
    async (section) => {
      const element = await land({ tab: 'orchestration', section });
      const sectionNode = element.querySelector(
        '[data-focus="background-models"]',
      );
      expect(sectionNode).not.toBeNull();
      expect(sectionNode?.closest('details')).toBeNull();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
      expect(scrollIntoView.mock.contexts).toContain(sectionNode);
      expect(document.activeElement).toBe(sectionNode);
    },
  );

  // Batch 34 (plan Component 10, S6 row): cli-agents focuses the matrix table, not the retired CLI manager's heading.
  it('focuses the CLI matrix table for the cli-agents deep link', async () => {
    const element = await land({ tab: 'orchestration', section: 'cli-agents' });
    const table = element.querySelector('[data-testid="cli-matrix"]');
    expect(table).not.toBeNull();
    expect(document.activeElement).toBe(table);
    expect(element.querySelector('#providers-cli-heading')).toBeNull();
  });

  // A consumed deep link must not refocus the section on a later visit.
  it('re-visiting Providers after a background-role deep link leaves the visible section unfocused', async () => {
    const state = providersStateFake();
    TestBed.configureTestingModule({
      providers: [
        ...provideSurfaceRouterTesting(),
        AppStateManager,
        { provide: AuthStateService, useValue: authStateFake() },
        {
          provide: VSCodeService,
          useValue: { isElectron: false, isAvailableRemotely: () => true },
        },
        {
          provide: ClaudeRpcService,
          useValue: { call: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: ProvidersSettingsStateService, useValue: state },
      ],
    });
    TestBed.overrideComponent(SettingsComponent, {
      set: {
        imports: [
          PtahSettingsLayoutComponent,
          PtahDescriptionListComponent,
          PtahStatusComponent,
          PtahStatePanelComponent,
          PtahSkeletonComponent,
          PtahFormSectionComponent,
          AgentsRoutingSettingsComponent,
          MotionStageDirective,
          PtahButtonDirective,
          PtahIconButtonDirective,
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
    TestBed.overrideComponent(AgentsRoutingSettingsComponent, {
      set: { imports: [CliMatrixStub], schemas: [CUSTOM_ELEMENTS_SCHEMA] },
    });
    TestBed.inject(AppStateManager).requestSettingsTab({
      tab: 'providers',
      section: 'enhancement',
    });
    const fixture = TestBed.createComponent(SettingsComponent);
    await fixture.componentInstance.ngOnInit();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const initialSection = element.querySelector(
      '[data-focus="background-models"]',
    );
    expect(initialSection).not.toBeNull();
    expect(document.activeElement).toBe(initialSection);
    scrollIntoView.mockClear();
    fixture.componentInstance.setActiveTab('pro-features');
    fixture.detectChanges();
    (document.activeElement as HTMLElement | null)?.blur();
    fixture.componentInstance.setActiveTab('providers');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const sectionNode = element.querySelector(
      '[data-focus="background-models"]',
    );
    expect(sectionNode).not.toBeNull();
    expect(sectionNode?.closest('details')).toBeNull();
    expect(scrollIntoView.mock.contexts).not.toContain(sectionNode);
    expect(document.activeElement).not.toBe(
      element.querySelector('[data-focus="background-models"]'),
    );
  });

  // Gate V 36 M-1: a consumed target is cleared, so the same role deep-linked again while on the tab applies again.
  it('clears the agents-routing target once it was consumed, so a repeated deep link to the same role applies again', async () => {
    @Component({
      selector: 'ptah-agents-routing-settings',
      standalone: true,
      changeDetection: ChangeDetectionStrategy.OnPush,
      template: '',
    })
    class AgentsRoutingStub {
      readonly focusTarget = input<string | null>(null);
      readonly focusTargetConsumed = output<void>();
    }
    TestBed.configureTestingModule({
      providers: [
        ...provideSurfaceRouterTesting(),
        AppStateManager,
        { provide: AuthStateService, useValue: authStateFake() },
        {
          provide: VSCodeService,
          useValue: { isElectron: false, isAvailableRemotely: () => true },
        },
        {
          provide: ClaudeRpcService,
          useValue: { call: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: ProvidersSettingsStateService,
          useValue: providersStateFake(),
        },
      ],
    });
    TestBed.overrideComponent(SettingsComponent, {
      set: {
        imports: [
          PtahSettingsLayoutComponent,
          PtahDescriptionListComponent,
          PtahStatusComponent,
          PtahStatePanelComponent,
          PtahSkeletonComponent,
          PtahFormSectionComponent,
          AgentsRoutingStub,
          MotionStageDirective,
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
    const appState = TestBed.inject(AppStateManager);
    appState.requestSettingsTab({
      tab: 'orchestration',
      section: 'enhancement',
    });
    const fixture = TestBed.createComponent(SettingsComponent);
    await fixture.componentInstance.ngOnInit();
    fixture.detectChanges();
    // The Providers tab is a `@defer (on immediate)` block: let its chunk render first.
    await fixture.whenStable();
    fixture.detectChanges();
    const stub = () =>
      fixture.debugElement.query(
        (node) => node.componentInstance instanceof AgentsRoutingStub,
      ).componentInstance as AgentsRoutingStub;
    expect(stub().focusTarget()).toBe('enhancement');
    stub().focusTargetConsumed.emit();
    fixture.detectChanges();
    expect(fixture.componentInstance.agentsRoutingTarget()).toBeNull();
    expect(stub().focusTarget()).toBeNull();
    // Raised again from the same Providers tab (the connection drawer's role link).
    appState.requestSettingsTab({ tab: 'providers', section: 'enhancement' });
    TestBed.tick();
    expect(fixture.componentInstance.activeSettingsTab()).toBe('claude-auth');
    expect(stub().focusTarget()).toBe('enhancement');
  });

  it.each([
    { tab: 'providers' },
    { tab: 'orchestration', section: 'cli-agents' },
  ] as const)(
    'keeps the background section visible without focusing it for %o',
    async (request) => {
      const element = await land(request);
      const sectionNode = element.querySelector(
        '[data-focus="background-models"]',
      );
      expect(sectionNode).not.toBeNull();
      expect(sectionNode?.closest('details')).toBeNull();
      expect(scrollIntoView.mock.contexts).not.toContain(sectionNode);
      expect(document.activeElement).not.toBe(sectionNode);
    },
  );

  it('renders the Context Management container, not Providers or the agents routing, and opens the state', async () => {
    const state = providersStateFake();
    TestBed.configureTestingModule({
      providers: [
        ...provideSurfaceRouterTesting(),
        AppStateManager,
        { provide: AuthStateService, useValue: authStateFake() },
        {
          provide: VSCodeService,
          useValue: { isElectron: false, isAvailableRemotely: () => true },
        },
        {
          provide: ClaudeRpcService,
          useValue: { call: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: ProvidersSettingsStateService, useValue: state },
      ],
    });
    TestBed.overrideComponent(SettingsComponent, {
      set: {
        imports: [
          PtahSettingsLayoutComponent,
          PtahDescriptionListComponent,
          PtahStatusComponent,
          PtahStatePanelComponent,
          PtahSkeletonComponent,
          PtahFormSectionComponent,
          OrchestrationSettingsComponent,
          MotionStageDirective,
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
    TestBed.overrideComponent(OrchestrationSettingsComponent, {
      set: {
        imports: [
          MotionStageDirective,
          PtahButtonDirective,
          PtahIconButtonDirective,
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
    TestBed.inject(AppStateManager).requestSettingsTab({
      tab: 'orchestration',
    });
    const fixture = TestBed.createComponent(SettingsComponent);
    await fixture.componentInstance.ngOnInit();
    fixture.detectChanges();
    await fixture.whenStable();
    // The deferred Orchestration chunk has loaded; render it.
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('ptah-orchestration-settings')).not.toBeNull();
    expect(element.querySelector('ptah-providers-settings')).toBeNull();
    expect(element.querySelector('ptah-agents-routing-settings')).toBeNull();
    expect(state.open).toHaveBeenCalledTimes(1);
    TestBed.resetTestingModule();
  });
});

describe('SettingsComponent header', () => {
  let renderedFixture: ComponentFixture<SettingsComponent>;
  function render(isElectron: boolean, activePath: string | null) {
    const state = providersStateFake();
    state.scopes.set({
      status: 'ready',
      data: { activePath, entries: [] },
      error: null,
    });
    TestBed.configureTestingModule({
      providers: [
        ...provideSurfaceRouterTesting(),
        AppStateManager,
        { provide: AuthStateService, useValue: authStateFake() },
        {
          provide: VSCodeService,
          useValue: { isElectron, isAvailableRemotely: () => true },
        },
        {
          provide: ClaudeRpcService,
          useValue: { call: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: ProvidersSettingsStateService, useValue: state },
      ],
    });
    TestBed.overrideComponent(SettingsComponent, {
      set: {
        imports: [
          PtahSettingsLayoutComponent,
          PtahDescriptionListComponent,
          PtahStatusComponent,
          PtahStatePanelComponent,
          PtahSkeletonComponent,
          PtahFormSectionComponent,
          MotionStageDirective,
          PtahButtonDirective,
          PtahIconButtonDirective,
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
    renderedFixture = TestBed.createComponent(SettingsComponent);
    renderedFixture.detectChanges();
    return renderedFixture.nativeElement as HTMLElement;
  }
  afterEach(() => TestBed.resetTestingModule());

  it('shows the workspace name (full path in title) and the Desktop app label', () => {
    const element = render(true, 'C:\\work\\ptah-extension');
    const context = element.querySelector('[data-testid="settings-context"]');
    expect(
      Array.from(context?.querySelectorAll('dt, dd') ?? [], (node) =>
        node.textContent?.trim(),
      ),
    ).toEqual(['Workspace', 'ptah-extension', 'App', 'Desktop']);
    expect(context?.querySelector('dd')?.getAttribute('title')).toBe(
      'C:\\work\\ptah-extension',
    );
  });

  it('shows only the VS Code app label when no folder is open', () => {
    const element = render(false, null);
    expect(
      Array.from(
        element.querySelectorAll(
          '[data-testid="settings-context"] dt, [data-testid="settings-context"] dd',
        ),
        (node) => node.textContent?.trim(),
      ),
    ).toEqual(['App', 'VS Code']);
  });

  it('keeps Back and four enabled tab buttons with their names (D9)', () => {
    const element = render(false, null);
    expect(
      element
        .querySelector('[data-testid="settings-back"]')
        ?.getAttribute('aria-label'),
    ).toBe('Back to Chat');
    const tabs = Array.from(
      element.querySelectorAll<HTMLButtonElement>(
        '[data-testid="settings-layout-tablist"] button',
      ),
    );
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      'Providers',
      'Context Management',
      'Advanced',
      'Search & Voice',
    ]);
    expect(tabs.every((tab) => !tab.disabled)).toBe(true);
    expect(
      element
        .querySelector('[data-testid="settings-tabs"]')
        ?.getAttribute('aria-label'),
    ).toBe('Settings sections');
    expect(
      element
        .querySelector('[data-testid="settings-back"]')
        ?.closest('[nav-header]'),
    ).not.toBeNull();
    expect(tabs[0].classList.contains('tab-active')).toBe(true);
    expect(tabs[0].getAttribute('data-active')).toBe('true');
    expect(tabs[0].getAttribute('aria-current')).toBe('page');
  });

  it.each([
    ['the desktop window', true, true],
    ['VS Code', false, false],
  ])(
    'shows Browser profiles under Advanced only in the desktop window: %s',
    (_host, isElectron, shown) => {
      render(isElectron, null);
      const page = renderedFixture.componentInstance;
      expect(
        page.settingsTabs().some((tab) => tab.id === 'browser-profiles'),
      ).toBe(shown);
      if (shown) {
        expect(
          page.settingsTabs().find((tab) => tab.id === 'browser-profiles'),
        ).toMatchObject({ parent: 'pro-features' });
        page.setActiveTab('browser-profiles');
        expect(page.activeTabTitle()).toBe('Browser profiles');
      }
    },
  );

  it('F35/F37: shows the icon of the open page before the title, on a page with a stable scrollbar gutter', () => {
    const element = render(false, null);
    const header = element.querySelector(
      '[data-testid="settings-layout-header"]',
    );
    expect(
      header?.querySelector('[data-testid="settings-layout-icon"]'),
    ).not.toBeNull();
    expect(renderedFixture.componentInstance.activeTabIcon()).toBe(
      renderedFixture.componentInstance.settingsTabs()[0].icon,
    );
    renderedFixture.componentInstance.setActiveTab('pro-features');
    expect(renderedFixture.componentInstance.activeTabIcon()).toBe(
      renderedFixture.componentInstance
        .settingsTabs()
        .find((tab) => tab.id === 'pro-features')?.icon,
    );
    expect(
      element
        .querySelector('.settings-page')
        ?.classList.contains('[scrollbar-gutter:stable_both-edges]'),
    ).toBe(true);
  });

  it('F34: Back and the nav title share the nav inset', () => {
    const element = render(false, null);
    const back = element.querySelector('[data-testid="settings-back"]');
    expect(
      back?.classList.contains(
        '[--ptah-control-px:var(--ptah-settings-nav-px)]',
      ),
    ).toBe(true);
    const title = back?.closest('[nav-header]')?.querySelector('h2');
    expect(title?.textContent?.trim()).toBe('Settings');
    expect(title?.classList.contains('px-[var(--ptah-settings-nav-px)]')).toBe(
      true,
    );
  });

  it('F36: no state mark on Advanced', () => {
    const element = render(false, null);
    expect(
      element.querySelector('[data-testid="settings-layout-state-mark"]'),
    ).toBeNull();
  });

  describe('Setup (A-32)', () => {
    function openAdvanced(isElectron: boolean): HTMLElement {
      const element = render(isElectron, null);
      renderedFixture.componentInstance.setActiveTab('pro-features');
      renderedFixture.detectChanges();
      return element;
    }

    it('is a card with the shared inset: no inline padding, a section icon, one section gap', () => {
      const element = openAdvanced(true);
      const setup = element.querySelector('[data-testid="settings-setup"]');
      expect(setup?.getAttribute('data-glass-surface')).toBe('content');
      expect(setup?.hasAttribute('style')).toBe(false);
      expect(
        setup?.querySelector('[data-testid="form-section-icon"]'),
      ).not.toBeNull();
      expect(
        setup?.parentElement?.classList.contains(
          'gap-[var(--ptah-gap-section)]',
        ),
      ).toBe(true);
    });

    it('Run onboarding again opens onboarding; Check Claude Code opens the install check (Electron)', () => {
      const element = openAdvanced(true);
      const appState = TestBed.inject(AppStateManager);
      const setView = jest
        .spyOn(appState, 'setCurrentView')
        .mockImplementation(() => undefined);
      const openReady = jest
        .spyOn(appState, 'openOnboardingReady')
        .mockImplementation(() => undefined);
      const run = element.querySelector<HTMLButtonElement>(
        '[data-testid="settings-run-onboarding-again"]',
      );
      const check = element.querySelector<HTMLButtonElement>(
        '[data-testid="settings-check-claude-code"]',
      );
      expect(run?.textContent?.trim()).toBe('Run onboarding again');
      expect(check?.textContent?.trim()).toBe('Check Claude Code');
      expect(
        run?.querySelector('lucide-angular[aria-hidden="true"]'),
      ).not.toBeNull();
      expect(
        check?.querySelector('lucide-angular[aria-hidden="true"]'),
      ).not.toBeNull();
      run?.click();
      expect(setView).toHaveBeenCalledWith('onboarding');
      check?.click();
      expect(openReady).toHaveBeenCalledTimes(1);
    });

    it('Check Claude Code is Electron-only', () => {
      const element = openAdvanced(false);
      expect(
        element.querySelector('[data-testid="settings-run-onboarding-again"]'),
      ).not.toBeNull();
      expect(
        element.querySelector('[data-testid="settings-check-claude-code"]'),
      ).toBeNull();
    });
  });

  it('keeps one settings-back test id and a narrow-only Back in the header actions', () => {
    const element = render(false, null);
    expect(
      element.querySelectorAll('[data-testid="settings-back"]'),
    ).toHaveLength(1);
    const narrowBack =
      element.querySelector<HTMLButtonElement>('[data-narrow-back]');
    expect(narrowBack?.getAttribute('aria-label')).toBe('Back to Chat');
    expect(narrowBack?.hasAttribute('data-testid')).toBe(false);
    // The wrapper owns the hide rule: ptahButton's display rule beats a utility on the button.
    expect(
      narrowBack?.classList.contains('[@container(min-width:640px)]:hidden'),
    ).toBe(false);
    expect(
      narrowBack
        ?.closest('[data-narrow-back-slot]')
        ?.classList.contains('[@container(min-width:640px)]:hidden'),
    ).toBe(true);
    expect(narrowBack?.closest('[nav-header]')).toBeNull();
  });

  it.each([true, false])(
    'opens onboarding Home from Advanced in Electron=%s',
    (isElectron) => {
      const element = render(isElectron, '/work');
      const state = TestBed.inject(AppStateManager);
      const go = jest
        .spyOn(state, 'setCurrentView')
        .mockImplementation(() => undefined);
      const ready = jest
        .spyOn(state, 'openOnboardingReady')
        .mockImplementation(() => undefined);
      Array.from(
        element.querySelectorAll<HTMLButtonElement>(
          '[data-testid="settings-layout-tablist"] button',
        ),
      )
        .find((button) => button.textContent?.includes('Advanced'))
        ?.click();
      renderedFixture.detectChanges();
      element
        .querySelector<HTMLButtonElement>(
          '[data-testid="settings-run-onboarding-again"]',
        )
        ?.click();
      expect(go).toHaveBeenCalledWith('onboarding');
      const check = element.querySelector<HTMLButtonElement>(
        '[data-testid="settings-check-claude-code"]',
      );
      expect(Boolean(check)).toBe(isElectron);
      check?.click();
      expect(ready).toHaveBeenCalledTimes(isElectron ? 1 : 0);
    },
  );
});

/**
 * The security claim on the Authentication tab is two mutually exclusive
 * statements (TASK_2026_236). The built-in line asserts something auditable
 * about endpoints that ship in Ptah's source; a user-typed endpoint cannot
 * borrow that claim, so it gets its own line naming the host instead.
 *
 * Renders the real template with CUSTOM_ELEMENTS_SCHEMA so the child settings
 * components stay unresolved — the assertion is about copy, not about them.
 */
describe('SettingsComponent security copy', () => {
  const isCustomProviderSelected = signal(false);
  const selectedCustomHost = signal<string | null>(null);

  const authStateStub = {
    isLoading: signal(false),
    hasAnyCredential: signal(false),
    showProviderModels: signal(false),
    effectiveProviderId: signal('openrouter'),
    hasProviderCredential: signal(false),
    isCustomProviderSelected,
    selectedCustomHost,
    loadAuthStatus: jest.fn().mockResolvedValue(undefined),
  };

  function render() {
    TestBed.configureTestingModule({
      providers: [
        // See the note in the deep-link suite: the real `AppStateManager`
        // resolves the current surface through the Router.
        ...provideSurfaceRouterTesting(),
        AppStateManager,
        { provide: AuthStateService, useValue: authStateStub },
        {
          provide: VSCodeService,
          useValue: { isElectron: false, isAvailableRemotely: () => true },
        },
        {
          provide: ClaudeRpcService,
          useValue: { call: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: ProvidersSettingsStateService,
          useValue: providersStateFake(),
        },
      ],
    });
    TestBed.overrideComponent(SettingsComponent, {
      set: {
        imports: [
          PtahSettingsLayoutComponent,
          PtahDescriptionListComponent,
          PtahStatusComponent,
          PtahStatePanelComponent,
          PtahSkeletonComponent,
          PtahFormSectionComponent,
          MotionStageDirective,
          PtahButtonDirective,
          PtahIconButtonDirective,
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
    const fixture = TestBed.createComponent(SettingsComponent);
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(() => {
    isCustomProviderSelected.set(false);
    selectedCustomHost.set(null);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('shows the short local note for a shipped provider', () => {
    const fixture = render();
    const builtIn = fixture.nativeElement.querySelector(
      '[data-testid="builtin-provider-security-copy"]',
    );
    expect(builtIn).toBeTruthy();
    expect(builtIn.textContent.replace(/\s+/g, ' ')).toContain(
      'Credentials go straight from this machine to your provider. No proxies, no Ptah servers.',
    );
    expect(builtIn.querySelector('strong')?.textContent).toBe(
      'Runs 100% locally',
    );
    expect(builtIn.className).toContain('text-xs');
    expect(builtIn.querySelector('p')?.className).not.toContain('truncate');
    // The text is visible in full, so no title repeats it (a title is not reachable by keyboard or touch).
    expect(builtIn.hasAttribute('title')).toBe(false);
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="custom-provider-security-copy"]',
      ),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-narrow-endpoint-warning]'),
    ).toBeNull();
  });

  it('keeps a narrow-only custom endpoint warning in the header band', () => {
    isCustomProviderSelected.set(true);
    selectedCustomHost.set('192.168.1.50:8000');
    const fixture = render();

    const warning = fixture.nativeElement.querySelector(
      '[data-narrow-endpoint-warning]',
    ) as HTMLElement | null;
    expect(warning?.hasAttribute('header-band')).toBe(true);
    expect(
      warning?.classList.contains('[@container(min-width:640px)]:hidden'),
    ).toBe(true);
    // A compact detail view hides the layout's nav footer even in a wide container.
    expect(
      warning?.classList.contains("[[data-compact-detail='true']_&]:!block"),
    ).toBe(true);
    expect(warning?.hasAttribute('data-testid')).toBe(false);
    expect(warning?.querySelector('code')?.textContent?.trim()).toBe(
      '192.168.1.50:8000',
    );
    expect(warning?.textContent).toContain('Custom endpoint');
    expect(
      fixture.nativeElement.querySelectorAll(
        '[data-testid="custom-provider-security-copy"]',
      ).length,
    ).toBe(1);
  });

  it('swaps in a host-naming claim for a user-defined provider', () => {
    isCustomProviderSelected.set(true);
    selectedCustomHost.set('192.168.1.50:8000');
    const fixture = render();

    const custom = fixture.nativeElement.querySelector(
      '[data-testid="custom-provider-security-copy"]',
    );
    expect(custom).toBeTruthy();
    const text = custom.textContent.replace(/\s+/g, ' ');
    expect(text).toContain('192.168.1.50:8000');
    expect(text).toContain('Ptah does not operate, vet, or monitor it');
    expect(custom.hasAttribute('title')).toBe(false);
    expect(custom.querySelector('p')?.className).not.toContain('truncate');
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="builtin-provider-security-copy"]',
      ),
    ).toBeNull();
  });
});

/**
 * The Context Management, Advanced and Search & Voice tabs are `@defer (on immediate)` blocks so each loads
 * as its own chunk; the placeholder is `aria-busy` so the harness `waitForSettled` keeps waiting for it.
 */
describe('SettingsComponent deferred tabs', () => {
  @Component({
    selector: 'ptah-advanced-settings',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: '',
  })
  class AdvancedStub {
    readonly modelChanged = output<void>();
  }

  @Component({
    selector: 'ptah-search-voice-settings',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: '',
  })
  class SearchVoiceStub {}

  @Component({
    selector: 'ptah-orchestration-settings',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: '',
  })
  class OrchestrationStub {}

  @Component({
    selector: 'ptah-agents-routing-settings',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: '',
  })
  class AgentsRoutingStub {
    readonly focusTarget = input<string | null>(null);
    readonly focusTargetConsumed = output<void>();
  }

  let providersState: ReturnType<typeof providersStateFake>;

  function create(behavior: DeferBlockBehavior) {
    providersState = providersStateFake();
    TestBed.configureTestingModule({
      providers: [
        ...provideSurfaceRouterTesting(),
        AppStateManager,
        { provide: AuthStateService, useValue: authStateFake() },
        {
          provide: VSCodeService,
          useValue: { isElectron: false, isAvailableRemotely: () => true },
        },
        {
          provide: ClaudeRpcService,
          useValue: { call: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: ProvidersSettingsStateService, useValue: providersState },
      ],
      deferBlockBehavior: behavior,
    });
    TestBed.overrideComponent(SettingsComponent, {
      set: {
        imports: [
          PtahSettingsLayoutComponent,
          PtahDescriptionListComponent,
          PtahStatusComponent,
          PtahStatePanelComponent,
          PtahSkeletonComponent,
          PtahFormSectionComponent,
          MotionStageDirective,
          AdvancedStub,
          SearchVoiceStub,
          OrchestrationStub,
          AgentsRoutingStub,
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
    return TestBed.createComponent(SettingsComponent);
  }

  afterEach(() => TestBed.resetTestingModule());

  it('keeps a directional stage across deferred tab changes and animates the loaded body', async () => {
    const fixture = create(DeferBlockBehavior.Manual);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const stage = element.querySelector<HTMLElement>('.ptah-motion-stage');
    expect(stage).not.toBeNull();

    fixture.componentInstance.setActiveTab('pro-features');
    fixture.detectChanges();
    expect(stage?.getAttribute('data-motion-dir')).toBe('forward');
    expect(stage?.querySelector('.ptah-motion-panel')).not.toBeNull();
    expect(stage?.querySelectorAll(':scope > .ptah-motion-panel')).toHaveLength(
      1,
    );

    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete);
    expect(
      element
        .querySelector('ptah-advanced-settings')
        ?.parentElement?.classList.contains('ptah-motion-panel'),
    ).toBe(true);

    fixture.componentInstance.setActiveTab('claude-auth');
    fixture.detectChanges();
    expect(stage?.getAttribute('data-motion-dir')).toBe('back');
    expect(stage?.querySelectorAll(':scope > .ptah-motion-panel')).toHaveLength(
      1,
    );
  });

  it('settles a rapid Providers to Advanced to Providers switch on one backward panel', () => {
    const fixture = create(DeferBlockBehavior.Manual);
    fixture.detectChanges();
    const stage = (
      fixture.nativeElement as HTMLElement
    ).querySelector<HTMLElement>('.ptah-motion-stage');
    fixture.componentInstance.setActiveTab('pro-features');
    fixture.detectChanges();
    expect(stage?.getAttribute('data-motion-dir')).toBe('forward');
    fixture.componentInstance.setActiveTab('claude-auth');
    fixture.detectChanges();
    expect(stage?.getAttribute('data-motion-dir')).toBe('back');
    expect(stage?.querySelectorAll(':scope > .ptah-motion-panel')).toHaveLength(
      1,
    );
  });

  it('shows an aria-busy placeholder until the Advanced chunk renders, then wires modelChanged', async () => {
    const fixture = create(DeferBlockBehavior.Manual);
    fixture.componentInstance.setActiveTab('pro-features');
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('ptah-advanced-settings')).toBeNull();
    expect(element.querySelector('[aria-busy="true"]')).not.toBeNull();

    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete);
    expect(element.querySelector('[aria-busy="true"]')).toBeNull();
    const advanced = element.querySelector('ptah-advanced-settings');
    expect(advanced).not.toBeNull();
    expect(
      Array.from(
        element.querySelectorAll(
          'ptah-advanced-settings, [data-testid="settings-setup"]',
        ),
        (node) => node.tagName,
      ),
    ).toEqual(['PTAH-ADVANCED-SETTINGS', 'SECTION']);

    // The (modelChanged) binding survives the deferral (#84).
    fixture.debugElement
      .query((node) => node.nativeElement === advanced)
      .componentInstance.modelChanged.emit();
    expect(providersState.redetectClis).toHaveBeenCalledTimes(1);
  });

  // D73 F3: Providers is the boot auth redirect target, so a failed chunk must stay recoverable.
  it('offers an accessible Reload when the Providers chunk fails to load', async () => {
    const fixture = create(DeferBlockBehavior.Manual);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Error);
    expect(element.querySelector('[aria-busy="true"]')).toBeNull();
    expect(element.querySelector('ptah-providers-settings')).toBeNull();
    const error = element.querySelector(
      '[data-testid="providers-settings-load-error"]',
    );
    // Exactly one alert region (the panel's error section), so the error is announced one time.
    expect(error?.hasAttribute('role')).toBe(false);
    expect(error?.querySelectorAll('[role="alert"]').length).toBe(1);
    expect(error?.querySelector('[role="alert"]')?.textContent).toContain(
      'The Providers page could not load.',
    );
    expect(
      error?.querySelector('ptah-state-panel')?.getAttribute('state'),
    ).toBe('error');
    expect(error?.textContent).toContain('The Providers page could not load.');
    // One Reload button only: the panel has no action of its own.
    expect(
      Array.from(error?.querySelectorAll('button') ?? [], (button) =>
        button.textContent?.trim(),
      ),
    ).toEqual(['Reload']);

    const reload = jest
      .spyOn(fixture.componentInstance, 'reloadWindow')
      .mockImplementation(() => {
        // jsdom cannot reload; the call itself is the contract.
      });
    element
      .querySelector<HTMLButtonElement>(
        '[data-testid="providers-settings-reload"]',
      )
      ?.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('shows an aria-busy placeholder until the Context Management chunk renders', async () => {
    const fixture = create(DeferBlockBehavior.Manual);
    fixture.componentInstance.setActiveTab('orchestration');
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('ptah-orchestration-settings')).toBeNull();
    expect(element.querySelector('[aria-busy="true"]')).not.toBeNull();

    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete);
    expect(element.querySelector('[aria-busy="true"]')).toBeNull();
    expect(element.querySelector('ptah-orchestration-settings')).not.toBeNull();
  });

  it('renders the agents routing after the Providers page in the same chunk, then passes the deep-link target', async () => {
    const fixture = create(DeferBlockBehavior.Manual);
    fixture.componentInstance.agentsRoutingTarget.set('cli-agents');
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('ptah-agents-routing-settings')).toBeNull();

    const blocks = await fixture.getDeferBlocks();
    expect(blocks).toHaveLength(1);
    await blocks[0].render(DeferBlockState.Complete);
    const page = element.querySelector('ptah-providers-settings');
    const host = element.querySelector('ptah-agents-routing-settings');
    expect(page?.compareDocumentPosition(host as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const stub = fixture.debugElement.query(
      (node) => node.nativeElement === host,
    ).componentInstance as AgentsRoutingStub;
    expect(stub.focusTarget()).toBe('cli-agents');
    stub.focusTargetConsumed.emit();
    expect(fixture.componentInstance.agentsRoutingTarget()).toBeNull();
  });

  it.each([
    ['orchestration', 'ptah-orchestration-settings'],
    ['pro-features', 'ptah-advanced-settings'],
    ['tools', 'ptah-search-voice-settings'],
  ] as const)(
    'loads the %s tab on its own when shown (Playthrough)',
    async (tab, selector) => {
      const fixture = create(DeferBlockBehavior.Playthrough);
      fixture.componentInstance.setActiveTab(tab);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      expect(element.querySelector(selector)).not.toBeNull();
      expect(element.querySelector('[aria-busy="true"]')).toBeNull();
    },
  );
});

/**
 * PR 581: the deep-linked provider request is one-shot. The Providers page is
 * destroyed when another tab is shown, so a request that stayed set would
 * reopen the wizard every time the user came back to Providers.
 */
describe('SettingsComponent deep-linked provider request', () => {
  const opened: string[] = [];

  /** Stands in for ProvidersSettingsComponent's deep-link contract (spec'd in its own suite). */
  @Component({
    selector: 'ptah-providers-settings',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: '',
  })
  class ProvidersPageStub implements OnInit {
    readonly focusTarget = input<unknown>(null);
    readonly focusTargetConsumed = output<void>();
    readonly requestedProviderId = input<string>('');
    readonly requestedProviderConsumed = output<string>();
    // ngOnInit, not the constructor: the deferred page is created before its inputs are bound.
    ngOnInit(): void {
      queueMicrotask(() => {
        const id = this.requestedProviderId();
        if (id) {
          opened.push(id);
          this.requestedProviderConsumed.emit(id);
        }
      });
    }
  }

  const authStateStub = {
    isLoading: signal(false),
    hasAnyCredential: signal(false),
    showProviderModels: signal(false),
    effectiveProviderId: signal('openrouter'),
    hasProviderCredential: signal(false),
    isCustomProviderSelected: signal(false),
    selectedCustomHost: signal<string | null>(null),
    loadAuthStatus: jest.fn().mockResolvedValue(undefined),
  };

  afterEach(() => {
    TestBed.resetTestingModule();
    opened.length = 0;
  });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        ...provideSurfaceRouterTesting(),
        AppStateManager,
        { provide: AuthStateService, useValue: authStateStub },
        {
          provide: VSCodeService,
          useValue: { isElectron: false, isAvailableRemotely: () => true },
        },
        {
          provide: ClaudeRpcService,
          useValue: { call: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: ProvidersSettingsStateService,
          useValue: providersStateFake(),
        },
      ],
    });
    TestBed.overrideComponent(SettingsComponent, {
      set: {
        imports: [
          PtahSettingsLayoutComponent,
          PtahDescriptionListComponent,
          PtahStatusComponent,
          PtahStatePanelComponent,
          PtahSkeletonComponent,
          PtahFormSectionComponent,
          ProvidersPageStub,
          MotionStageDirective,
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
  });

  it('passes the same wizard focus target twice while Providers stays active', async () => {
    const appState = TestBed.inject(AppStateManager);
    const request = { tab: 'providers', section: 'more-providers' } as const;
    appState.requestSettingsTab(request);
    const fixture = TestBed.createComponent(SettingsComponent);
    await fixture.componentInstance.ngOnInit();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const page: ProvidersPageStub = fixture.debugElement.query(
      (node) => node.componentInstance instanceof ProvidersPageStub,
    ).componentInstance;
    expect(page.focusTarget()).toBe('more-providers');
    page.focusTargetConsumed.emit();
    fixture.detectChanges();
    expect(page.focusTarget()).toBeNull();

    appState.requestSettingsTab(request);
    TestBed.tick();
    expect(fixture.componentInstance.activeSettingsTab()).toBe('claude-auth');
    expect(page.focusTarget()).toBe('more-providers');
  });

  it('opens the wizard once and does not reopen it after leaving and returning to Providers', async () => {
    const appState = TestBed.inject(AppStateManager);
    appState.requestSettingsTab({
      tab: 'orchestration',
      providerId: 'openrouter',
    });
    const fixture = TestBed.createComponent(SettingsComponent);
    await fixture.componentInstance.ngOnInit();
    fixture.detectChanges();
    // The Providers page is a `@defer (on immediate)` block: let its chunk render, then let the
    // page consume the request (the stub emits from a microtask after it is created).
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(opened).toEqual(['openrouter']);
    expect(fixture.componentInstance.requestedProviderId()).toBeUndefined();

    fixture.componentInstance.setActiveTab('orchestration');
    fixture.detectChanges();
    fixture.componentInstance.setActiveTab('providers');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(opened).toEqual(['openrouter']);
  });
});
