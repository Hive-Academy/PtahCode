import {
  ChangeDetectionStrategy,
  Component,
  Input,
  NgModule,
  signal,
} from '@angular/core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

jest.mock('ngx-markdown', () => {
  @Component({
    // eslint-disable-next-line @angular-eslint/component-selector
    selector: 'markdown',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `<div>{{ data() }}</div>`,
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

jest.mock('@ptah-extension/chat-ui/ptah-ui', () => {
  @Component({
    selector: 'ptah-ui-message-text',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: '',
  })
  class PtahUiMessageTextStubComponent {}

  return { PtahUiMessageTextComponent: PtahUiMessageTextStubComponent };
});

const mockSelectComparison = jest.fn();

jest.mock('@ptah-extension/git-ui', () => {
  @Component({
    selector: 'ptah-review-shell',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: '<div data-testid="review-shell-stub">Git Review</div>',
  })
  class ReviewShellStubComponent {}

  class ReviewNavigationService {
    selectComparison = mockSelectComparison;
  }

  return {
    ReviewShellComponent: ReviewShellStubComponent,
    ReviewNavigationService,
  };
});

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  AppStateManager,
  AuthStateService,
  type ConfigurationSurfaceId,
  ElectronLayoutService,
  LAYOUT_BREAKPOINT_QUERIES,
  LayoutBreakpointService,
  NavigationDrawerService,
  NotificationService,
  SETUP_RUN_ENTRY,
  SURFACE_ACTIVE,
  SurfaceRouterService,
  VSCodeService,
  type ViewType,
} from '@ptah-extension/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import { MachinesStore } from '@ptah-extension/machines-ui/services';
import { MODEL_REFRESH_CONTROL } from '@ptah-extension/chat-state';
import { NotificationSoundService } from '@ptah-extension/notification-center';
import { ChatFailedTurnAttentionService } from '../../services/chat-failed-turn-attention.service';
import { ClosedTabSessionEnderService } from '../../services/closed-tab-session-ender.service';
import { ChangeSetActionsService } from '../../services/change-set/change-set-actions.service';
import { ChangeSetStore } from '../../services/change-set/change-set.store';
import { GitWindowSync } from '../../services/git-window/git-window-sync.service';
import { AppShellComponent } from './app-shell.component';
import { McpServersCardComponent } from '../molecules/mcp-servers-card.component';
import { WorkspaceSidebarComponent } from '../organisms/workspace-sidebar.component';
import { ElectronShellComponent } from './electron-shell.component';

let appShellCreateCount = 0;

@Component({
  selector: 'ptah-app-shell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<div data-testid="app-shell-stub">Chat</div>',
})
class AppShellStubComponent {
  readonly instanceId = ++appShellCreateCount;
}

@Component({ selector: 'ptah-mcp-servers-card', template: '' })
class McpCardStubComponent {}

interface FakeMediaQueryList {
  matches: boolean;
  media: string;
  addEventListener: jest.Mock;
  removeEventListener: jest.Mock;
  dispatch: (matches: boolean) => void;
}

function createFakeMatchMedia(initialCompact: boolean) {
  const lists = new Map<string, FakeMediaQueryList>();

  const make = (query: string, matches: boolean): FakeMediaQueryList => {
    const set = new Set<() => void>();
    const mql: FakeMediaQueryList = {
      matches,
      media: query,
      addEventListener: jest.fn((_type: string, cb: () => void) => set.add(cb)),
      removeEventListener: jest.fn((_type: string, cb: () => void) =>
        set.delete(cb),
      ),
      dispatch: (next: boolean) => {
        mql.matches = next;
        for (const cb of set) cb();
      },
    };
    lists.set(query, mql);
    return mql;
  };

  make(LAYOUT_BREAKPOINT_QUERIES.compact, initialCompact);
  make(LAYOUT_BREAKPOINT_QUERIES.medium, false);
  make(LAYOUT_BREAKPOINT_QUERIES.expanded, !initialCompact);

  const matchMedia = jest.fn(
    (query: string) => lists.get(query) ?? make(query, false),
  );

  return {
    matchMedia,
    setBreakpoint: (bp: 'compact' | 'medium' | 'expanded') => {
      lists.get(LAYOUT_BREAKPOINT_QUERIES.compact)?.dispatch(bp === 'compact');
      lists.get(LAYOUT_BREAKPOINT_QUERIES.medium)?.dispatch(bp === 'medium');
      lists
        .get(LAYOUT_BREAKPOINT_QUERIES.expanded)
        ?.dispatch(bp === 'expanded');
    },
    setCompact: (compact: boolean) => {
      lists.get(LAYOUT_BREAKPOINT_QUERIES.compact)?.dispatch(compact);
      lists.get(LAYOUT_BREAKPOINT_QUERIES.medium)?.dispatch(false);
      lists.get(LAYOUT_BREAKPOINT_QUERIES.expanded)?.dispatch(!compact);
    },
  };
}

describe('ElectronShellComponent compact branch & state split', () => {
  let fixture: ComponentFixture<ElectronShellComponent>;
  let fakeMedia: ReturnType<typeof createFakeMatchMedia>;
  let prevMatchMedia: typeof window.matchMedia | undefined;

  const setStateSpy = jest.fn();
  const layoutStub = {
    hasWorkspaceFolders: signal(true),
    workspaceResolved: signal(true),
    pendingWorkspaceName: signal<string | null>(null),
    workspaceFolders: signal([{ path: '/ws/one', name: 'one' }]),
    activeWorkspaceIndex: signal(0),
    activeWorkspace: signal({ path: '/ws/one', name: 'one' }),
    workspaceSwitchError: signal<string | null>(null),
    clearWorkspaceSwitchError: jest.fn(() =>
      layoutStub.workspaceSwitchError.set(null),
    ),
    workspaceSidebarVisible: signal(true),
    workspaceSidebarWidth: signal(240),
    editorPanelVisible: signal(true),
    editorPanelWidth: signal(320),
    toggleWorkspaceSidebar: jest.fn(),
    setEditorPanelVisible: jest.fn(),
    toggleEditorPanel: jest.fn(),
    setSidebarDragging: jest.fn(),
    setEditorDragging: jest.fn(),
    setWorkspaceSidebarWidth: jest.fn(),
    setEditorPanelWidth: jest.fn(),
    switchWorkspace: jest.fn(),
    removeFolder: jest.fn(),
    addFolder: jest.fn(),
    persistLayout: jest.fn(),
  };

  const appStateStub = {
    currentView: signal<ViewType>('chat'),
    openConfigurationSurface: signal<ConfigurationSurfaceId | null>(null),
    configurationSurfaceRemountTick: signal(0),
    thothFirstRunDismissed: signal(true),
    canSwitchViews: signal(true),
    setCurrentView: jest.fn((v: ViewType) => appStateStub.currentView.set(v)),
    dismissThothFirstRun: jest.fn(),
  };

  const surfaceRouterStub = {
    currentSurface: () => appStateStub.currentView(),
    remountActiveSurface: jest.fn(),
    pendingSurface: jest.fn(() => null),
    navigateToSurface: jest.fn().mockResolvedValue('navigated'),
  };

  const activeTabSig = signal<{
    id: string;
    title: string;
    providerId?: string;
  } | null>({
    id: 'tab-1',
    title: 'Fix login bug',
    providerId: 'claude-cli',
  });
  const activeProviderSig = signal<string>('anthropic');

  const gitWindowSyncStub = {
    detached: signal(false),
    error: signal<string | null>(null),
    focus: jest.fn(),
    attach: jest.fn(),
    detach: jest.fn(),
  };

  let openSetupResult: Promise<
    'navigated' | 'already-there' | 'cancelled' | 'failed'
  > = Promise.resolve('navigated');
  const setupEntryStub = {
    attentionCount: signal(0),
    runningCount: signal(0),
    openSetup: jest.fn(() => openSetupResult),
  };

  async function mount(
    initialCompact: boolean,
    beforeCreate?: () => void,
    extraProviders: unknown[] = [],
  ) {
    appShellCreateCount = 0;
    fakeMedia = createFakeMatchMedia(initialCompact);
    const win = window as unknown as { matchMedia?: typeof window.matchMedia };
    prevMatchMedia = win.matchMedia;
    win.matchMedia =
      fakeMedia.matchMedia as unknown as typeof window.matchMedia;

    await TestBed.configureTestingModule({
      imports: [ElectronShellComponent],
      providers: [
        provideRouter([]),
        {
          provide: MODEL_REFRESH_CONTROL,
          useValue: { refreshModels: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: SURFACE_ACTIVE, useValue: signal(true) },
        LayoutBreakpointService,
        NavigationDrawerService,
        { provide: ClosedTabSessionEnderService, useValue: {} },
        { provide: ChatFailedTurnAttentionService, useValue: {} },
        {
          provide: NotificationSoundService,
          useValue: { muted: signal(false), setMuted: jest.fn() },
        },
        { provide: ElectronLayoutService, useValue: layoutStub },
        { provide: AppStateManager, useValue: appStateStub },
        { provide: SurfaceRouterService, useValue: surfaceRouterStub },
        {
          provide: MachinesStore,
          useValue: { pendingApprovalCount: signal(0) },
        },
        { provide: GitWindowSync, useValue: gitWindowSyncStub },
        { provide: SETUP_RUN_ENTRY, useValue: setupEntryStub },
        {
          provide: VSCodeService,
          useValue: {
            isElectron: true,
            isRemoteClient: true,
            isAvailableRemotely: () => true,
            getPtahIconUri: () => 'icon.png',
            config: signal({ platform: 'linux', isDevInstance: false }),
            getState: jest.fn(() => undefined),
            setState: setStateSpy,
          },
        },
        ...extraProviders,
      ],
    })
      .overrideComponent(ElectronShellComponent, {
        remove: { imports: [AppShellComponent] },
        add: { imports: [AppShellStubComponent] },
      })
      .overrideComponent(WorkspaceSidebarComponent, {
        remove: { imports: [McpServersCardComponent] },
        add: { imports: [McpCardStubComponent] },
      })
      .compileComponents();

    beforeCreate?.();
    fixture = TestBed.createComponent(ElectronShellComponent);
    fixture.detectChanges();
  }

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
    const win = window as unknown as { matchMedia?: typeof window.matchMedia };
    win.matchMedia = prevMatchMedia;
    layoutStub.workspaceSidebarVisible.set(true);
    layoutStub.editorPanelVisible.set(true);
    layoutStub.toggleWorkspaceSidebar.mockReset();
    layoutStub.setEditorPanelVisible.mockReset();
    layoutStub.toggleEditorPanel.mockReset();
    layoutStub.persistLayout.mockReset();
    layoutStub.workspaceSwitchError.set(null);
    layoutStub.clearWorkspaceSwitchError.mockClear();
    activeTabSig.set({
      id: 'tab-1',
      title: 'Fix login bug',
      providerId: 'claude-cli',
    });
    activeProviderSig.set('anthropic');
    setStateSpy.mockReset();
    appStateStub.currentView.set('chat');
    appStateStub.openConfigurationSurface.set(null);
    appStateStub.setCurrentView.mockClear();
    surfaceRouterStub.navigateToSurface.mockClear();
    gitWindowSyncStub.error.set(null);
    setupEntryStub.openSetup.mockClear();
    openSetupResult = Promise.resolve('navigated');
  });

  function el(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  it('renders compact top bar and hides tab strip, logo, vertical tabs, and inline workspace sidebar in compact', async () => {
    await mount(true);

    expect(
      el().querySelector('[data-testid="compact-top-bar"]'),
    ).not.toBeNull();
    expect(el().querySelector('[role="tablist"].electron-tabs')).toBeNull();
    expect(el().querySelector('img[alt="PtahCode"]')).toBeNull();
    expect(el().querySelectorAll('ptah-sidebar-tab')).toHaveLength(0);
    expect(el().querySelector('ptah-workspace-sidebar')).toBeNull();
    expect(el().querySelector('.electron-git-dock')).toBeNull();

    const host = el().querySelector('[data-test="configuration-surface-host"]');
    expect(host?.classList.contains('min-w-0')).toBe(true);
    expect(host?.classList.contains('expanded:min-w-[400px]')).toBe(true);
    expect(host?.classList.contains('min-w-[400px]')).toBe(false);
  });

  it('renders unchanged desktop chrome in expanded', async () => {
    await mount(false);

    expect(el().querySelector('[data-testid="compact-top-bar"]')).toBeNull();
    expect(el().querySelector('[role="tablist"].electron-tabs')).not.toBeNull();
    expect(el().querySelector('img[alt="PtahCode"]')).not.toBeNull();
    expect(el().querySelectorAll('ptah-sidebar-tab')).toHaveLength(2);
    expect(el().querySelector('ptah-workspace-sidebar')).not.toBeNull();
    expect(el().querySelector('.electron-git-dock')).not.toBeNull();
  });

  it('raises the compact top bar while the notification panel is open', async () => {
    await mount(true);
    const bar = fixture.debugElement.query(
      (node) => node.name === 'ptah-compact-top-bar',
    );

    expect(bar.nativeElement.classList.contains('z-30')).toBe(false);
    bar.triggerEventHandler('notificationPanelOpenChange', true);
    fixture.detectChanges();
    expect(bar.nativeElement.classList.contains('z-30')).toBe(true);
  });

  // Glass mode puts an 8px flex gap between the in-flow children of the shell
  // root, so a host with no box of its own must leave the flow.
  it('adds no in-flow shell root child for the announcer and the drawer', async () => {
    await mount(false);

    for (const tag of [
      'ptah-notification-announcer',
      'ptah-navigation-drawer',
    ]) {
      const host = el().querySelector(`.electron-shell-root > ${tag}`);
      expect(host?.classList.contains('absolute')).toBe(true);
    }
  });

  it('keeps one AppShell instance across compact <-> expanded transitions', async () => {
    await mount(true);
    expect(appShellCreateCount).toBe(1);

    fakeMedia.setCompact(false);
    fixture.detectChanges();
    expect(appShellCreateCount).toBe(1);
    expect(el().querySelectorAll('ptah-sidebar-tab')).toHaveLength(2);

    fakeMedia.setCompact(true);
    fixture.detectChanges();
    expect(appShellCreateCount).toBe(1);
    expect(el().querySelectorAll('ptah-sidebar-tab')).toHaveLength(0);
  });

  it('never calls desktop layout toggles or persists layout in compact, and closes drawers when growing to expanded', async () => {
    await mount(true);
    const navDrawer = TestBed.inject(NavigationDrawerService);

    // Open navigation drawer via compact menu button
    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="compact-nav-menu-button"]',
      )
      ?.click();
    fixture.detectChanges();
    expect(navDrawer.isOpen()).toBe(true);

    // Select a surface inside the drawer
    document
      .querySelector<HTMLButtonElement>('[data-testid="nav-surface-tasks"]')
      ?.click();
    fixture.detectChanges();
    expect(appStateStub.setCurrentView).toHaveBeenCalledWith('tasks');
    expect(navDrawer.isOpen()).toBe(false);

    // Open More -> Git in compact
    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="compact-more-menu-button"]',
      )
      ?.click();
    fixture.detectChanges();
    const gitBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="more-menu-git"]',
    );
    expect(gitBtn).not.toBeNull();
    gitBtn?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    expect(
      el().querySelector('[data-testid="compact-git-sheet"]'),
    ).not.toBeNull();
    expect(
      el().querySelector('[data-testid="compact-git-back"]'),
    ).not.toBeNull();

    // Open drawer again and grow viewport back to expanded
    navDrawer.open();
    fixture.detectChanges();
    fakeMedia.setCompact(false);
    fixture.detectChanges();
    TestBed.flushEffects();
    fixture.detectChanges();

    expect(navDrawer.isOpen()).toBe(false);
    expect(el().querySelector('[data-testid="compact-git-sheet"]')).toBeNull();
    expect(el().querySelector('ptah-workspace-sidebar')).not.toBeNull();
    expect(el().querySelector('.electron-git-dock')).not.toBeNull();

    // No compact interaction touched desktop layout state
    expect(layoutStub.toggleWorkspaceSidebar).not.toHaveBeenCalled();
    expect(layoutStub.setEditorPanelVisible).not.toHaveBeenCalled();
    expect(layoutStub.toggleEditorPanel).not.toHaveBeenCalled();
    expect(layoutStub.persistLayout).not.toHaveBeenCalled();
    expect(setStateSpy).not.toHaveBeenCalled();
  });

  it('closes the compact Git sheet when Back is clicked without touching editorPanelVisible', async () => {
    await mount(true);

    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="compact-more-menu-button"]',
      )
      ?.click();
    fixture.detectChanges();
    document
      .querySelector<HTMLButtonElement>('[data-testid="more-menu-git"]')
      ?.click();
    fixture.detectChanges();

    expect(
      el().querySelector('[data-testid="compact-git-sheet"]'),
    ).not.toBeNull();

    el()
      .querySelector<HTMLButtonElement>('[data-testid="compact-git-back"]')
      ?.click();
    fixture.detectChanges();

    expect(el().querySelector('[data-testid="compact-git-sheet"]')).toBeNull();
    expect(layoutStub.setEditorPanelVisible).not.toHaveBeenCalled();
    expect(layoutStub.toggleEditorPanel).not.toHaveBeenCalled();
  });

  it('scopes the glass 384px min-width rule to expanded (>= 1024px)', () => {
    const source = readFileSync(
      resolve(__dirname, 'electron-shell.component.ts'),
      'utf8',
    );
    expect(source).toMatch(
      /@media\s*\(min-width:\s*1024px\)\s*\{[\s\S]*min-width:\s*384px;/,
    );
  });

  it('makes compact Git sheet a modal with cdkTrapFocus, inert top bar and body, Escape, and focus return to More', async () => {
    await mount(true);

    const moreBtn = el().querySelector<HTMLButtonElement>(
      '[data-testid="compact-more-menu-button"]',
    );
    expect(moreBtn).not.toBeNull();
    moreBtn?.focus();
    moreBtn?.click();
    fixture.detectChanges();

    const gitBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="more-menu-git"]',
    );
    gitBtn?.focus();
    gitBtn?.click();
    fixture.detectChanges();

    const sheet = el().querySelector<HTMLElement>(
      '[data-testid="compact-git-sheet"]',
    );
    expect(sheet).not.toBeNull();
    expect(
      sheet?.previousElementSibling?.classList.contains(
        'cdk-focus-trap-anchor',
      ),
    ).toBe(true);
    expect(
      sheet?.nextElementSibling?.classList.contains('cdk-focus-trap-anchor'),
    ).toBe(true);
    expect(
      el().querySelectorAll('.cdk-focus-trap-anchor').length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      el().querySelector('ptah-compact-top-bar')?.hasAttribute('inert'),
    ).toBe(true);
    expect(
      el().querySelector('.electron-shell-body')?.hasAttribute('inert'),
    ).toBe(true);

    // Escape closes Git sheet, clears inert, and returns focus to the More button
    sheet?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();

    expect(el().querySelector('[data-testid="compact-git-sheet"]')).toBeNull();
    expect(
      el().querySelector('ptah-compact-top-bar')?.hasAttribute('inert'),
    ).toBe(false);
    expect(
      el().querySelector('.electron-shell-body')?.hasAttribute('inert'),
    ).toBe(false);
    expect(document.activeElement).toBe(moreBtn);
  });

  it('closes the navigation drawer when opening compact Git', async () => {
    await mount(true);
    const navDrawer = TestBed.inject(NavigationDrawerService);

    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="compact-nav-menu-button"]',
      )
      ?.click();
    fixture.detectChanges();
    expect(navDrawer.isOpen()).toBe(true);

    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="compact-more-menu-button"]',
      )
      ?.click();
    fixture.detectChanges();
    document
      .querySelector<HTMLButtonElement>('[data-testid="more-menu-git"]')
      ?.click();
    fixture.detectChanges();

    expect(navDrawer.isOpen()).toBe(false);
    expect(
      el().querySelector('[data-testid="compact-git-sheet"]'),
    ).not.toBeNull();
  });

  it('closes navigation drawer and compact Git sheet when transitioning compact -> medium without restoring focus to removed opener', async () => {
    await mount(true);
    const navDrawer = TestBed.inject(NavigationDrawerService);

    const menuBtn = el().querySelector<HTMLButtonElement>(
      '[data-testid="compact-nav-menu-button"]',
    );
    expect(menuBtn).not.toBeNull();
    if (!menuBtn) return;
    const openerFocusSpy = jest.spyOn(menuBtn, 'focus');

    menuBtn?.click();
    fixture.detectChanges();
    expect(navDrawer.isOpen()).toBe(true);

    // Also verify Git sheet closes on compact -> medium
    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="compact-more-menu-button"]',
      )
      ?.click();
    fixture.detectChanges();
    document
      .querySelector<HTMLButtonElement>('[data-testid="more-menu-git"]')
      ?.click();
    fixture.detectChanges();
    expect(
      el().querySelector('[data-testid="compact-git-sheet"]'),
    ).not.toBeNull();

    // Re-open drawer as well before transition
    navDrawer.open(menuBtn);
    fixture.detectChanges();
    openerFocusSpy.mockClear();

    fakeMedia.setBreakpoint('medium');
    fixture.detectChanges();
    TestBed.flushEffects();
    fixture.detectChanges();

    expect(navDrawer.isOpen()).toBe(false);
    expect(el().querySelector('[data-testid="compact-git-sheet"]')).toBeNull();
    expect(openerFocusSpy).not.toHaveBeenCalled();
  });

  it('derives the phone top bar title and subtitle from the active session title, workspace, and provider', async () => {
    const providerSig = signal<string | null>('anthropic');
    await mount(true, () => {
      const tabManager = TestBed.inject(TabManagerService);
      const authState = TestBed.inject(AuthStateService);
      Object.defineProperty(tabManager, 'activeTab', {
        value: activeTabSig,
        configurable: true,
      });
      Object.defineProperty(authState, 'activeProviderId', {
        value: providerSig,
        configurable: true,
      });
    });

    const titleBtn = el().querySelector<HTMLButtonElement>(
      '[data-testid="compact-top-bar-title-button"]',
    );
    expect(titleBtn?.textContent).toContain('Fix login bug');
    expect(titleBtn?.textContent).toContain('one - Claude (subscription)');
    expect(titleBtn?.getAttribute('aria-label')).toBe(
      'Fix login bug, one - Claude (subscription)',
    );

    // Falls back to AuthStateService activeProviderId when tab.providerId is absent
    activeTabSig.set({ id: 'tab-2', title: 'Investigate build' });
    fixture.detectChanges();
    expect(titleBtn?.textContent).toContain('Investigate build');
    expect(titleBtn?.textContent).toContain('one - Claude (API)');

    // Falls back to 'Chat' when no active tab is present
    activeTabSig.set(null);
    fixture.detectChanges();
    expect(titleBtn?.textContent).toContain('Chat');
    expect(titleBtn?.textContent).toContain('one - Claude (API)');
  });

  it('displays and dismisses a refused remote workspace switch banner without changing workspace', async () => {
    await mount(true);

    expect(
      el().querySelector('[data-testid="workspace-switch-error"]'),
    ).toBeNull();

    layoutStub.workspaceSwitchError.set(
      'This workspace is unavailable remotely.',
    );
    fixture.detectChanges();

    const alert = el().querySelector<HTMLElement>(
      '[data-testid="workspace-switch-error"]',
    );
    expect(alert).not.toBeNull();
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain(
      'This workspace is unavailable remotely.',
    );

    const dismiss = el().querySelector<HTMLButtonElement>(
      '[data-testid="workspace-switch-error-dismiss"]',
    );
    expect(dismiss?.className).toContain('compact:!min-h-[44px]');
    expect(dismiss?.className).toContain('compact:!min-w-[44px]');
    dismiss?.click();
    fixture.detectChanges();

    expect(layoutStub.clearWorkspaceSwitchError).toHaveBeenCalled();
    expect(
      el().querySelector('[data-testid="workspace-switch-error"]'),
    ).toBeNull();
  });

  it('renders gitWindowSync.error() in a flex column above a min-h-0 flex-1 dock wrapper', async () => {
    await mount(true);
    gitWindowSyncStub.error.set(
      'Git scope is unavailable because the remote workspace disconnected unexpectedly',
    );

    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="compact-more-menu-button"]',
      )
      ?.click();
    fixture.detectChanges();
    document
      .querySelector<HTMLButtonElement>('[data-testid="more-menu-git"]')
      ?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    const sheet = el().querySelector('[data-testid="compact-git-sheet"]');
    const body = sheet?.querySelector('[data-testid="compact-git-body"]');
    const status = body?.querySelector('[role="status"]');
    const dockSlot = body?.querySelector(
      '[data-testid="compact-git-dock-slot"]',
    );

    expect(body?.classList.contains('flex')).toBe(true);
    expect(body?.classList.contains('flex-col')).toBe(true);
    expect(body?.classList.contains('min-h-0')).toBe(true);
    expect(body?.classList.contains('flex-1')).toBe(true);
    expect(body?.classList.contains('overflow-hidden')).toBe(true);
    expect(status?.classList.contains('shrink-0')).toBe(true);
    expect(status?.textContent?.trim()).toBe(
      'Git scope is unavailable because the remote workspace disconnected unexpectedly',
    );
    expect(status?.nextElementSibling).toBe(dockSlot);
    expect(dockSlot?.classList.contains('min-h-0')).toBe(true);
    expect(dockSlot?.classList.contains('flex-1')).toBe(true);
    expect(
      dockSlot?.querySelector('[data-testid="review-shell-stub"]'),
    ).not.toBeNull();
  });

  it('hides and marks snackbars inert while compact Git sheet is open and restores them on close', async () => {
    await mount(true);
    const notifications = TestBed.inject(NotificationService);
    notifications.upsert({
      key: 'req-1',
      generation: 1,
      kind: 'permission',
      source: 'test',
      workspacePath: '/ws/one',
      workspaceName: 'one',
      severity: 'warning',
      title: 'Approve command',
      actions: [{ id: 'allow', label: 'Allow' }],
      actionable: true,
      soundEligible: false,
    });
    fixture.detectChanges();

    const snackbarHost = el().querySelector('ptah-notification-snackbar');
    expect(snackbarHost?.querySelectorAll('.snackbar-card')).toHaveLength(1);
    expect(snackbarHost?.hasAttribute('inert')).toBe(false);

    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="compact-more-menu-button"]',
      )
      ?.click();
    fixture.detectChanges();
    document
      .querySelector<HTMLButtonElement>('[data-testid="more-menu-git"]')
      ?.click();
    fixture.detectChanges();

    expect(snackbarHost?.hasAttribute('inert')).toBe(true);
    expect(snackbarHost?.querySelectorAll('.snackbar-card')).toHaveLength(0);

    el()
      .querySelector<HTMLButtonElement>('[data-testid="compact-git-back"]')
      ?.click();
    fixture.detectChanges();

    expect(snackbarHost?.hasAttribute('inert')).toBe(false);
    expect(snackbarHost?.querySelectorAll('.snackbar-card')).toHaveLength(1);
  });

  it('marks a pending Setup fallback stale when opening compact Git', async () => {
    let resolveSetup!: (
      value: 'navigated' | 'already-there' | 'cancelled' | 'failed',
    ) => void;
    openSetupResult = new Promise((resolve) => {
      resolveSetup = resolve;
    });

    await mount(true);
    const setupPromise = fixture.componentInstance.openSetupHub();

    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="compact-more-menu-button"]',
      )
      ?.click();
    fixture.detectChanges();
    document
      .querySelector<HTMLButtonElement>('[data-testid="more-menu-git"]')
      ?.click();
    fixture.detectChanges();

    expect(
      el().querySelector('[data-testid="compact-git-sheet"]'),
    ).not.toBeNull();

    resolveSetup('failed');
    await setupPromise;
    fixture.detectChanges();

    expect(surfaceRouterStub.navigateToSurface).not.toHaveBeenCalled();
    expect(
      el().querySelector('[data-testid="compact-git-sheet"]'),
    ).not.toBeNull();
  });

  it('does not close compact Git sheet on Escape when a nested control captures Escape', async () => {
    await mount(true);

    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="compact-more-menu-button"]',
      )
      ?.click();
    fixture.detectChanges();
    document
      .querySelector<HTMLButtonElement>('[data-testid="more-menu-git"]')
      ?.click();
    fixture.detectChanges();

    const sheet = el().querySelector<HTMLElement>(
      '[data-testid="compact-git-sheet"]',
    );
    let popoverOpen = true;
    const nestedTab = document.createElement('button');
    nestedTab.setAttribute('role', 'tab');
    sheet?.appendChild(nestedTab);

    const onCaptureEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && popoverOpen) {
        popoverOpen = false;
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener('keydown', onCaptureEscape, { capture: true });
    try {
      nestedTab.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      fixture.detectChanges();
      expect(popoverOpen).toBe(false);
      expect(
        el().querySelector('[data-testid="compact-git-sheet"]'),
      ).not.toBeNull();
    } finally {
      document.removeEventListener('keydown', onCaptureEscape, {
        capture: true,
      });
      nestedTab.remove();
    }
  });

  it('releases notification snackbar suppression when crossing compact to expanded with panel open', async () => {
    await mount(true);
    const notifications = TestBed.inject(NotificationService);
    notifications.upsert({
      key: 'req-2',
      generation: 1,
      kind: 'permission',
      source: 'test',
      workspacePath: '/ws/one',
      workspaceName: 'one',
      severity: 'warning',
      title: 'Approve edit',
      actions: [{ id: 'allow', label: 'Allow' }],
      actionable: true,
      soundEligible: false,
    });
    fixture.detectChanges();

    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="notification-center-bell"]',
      )
      ?.click();
    fixture.detectChanges();
    TestBed.flushEffects();
    expect(notifications.snackbars()).toEqual([]);

    fakeMedia.setCompact(false);
    fixture.detectChanges();
    TestBed.flushEffects();
    fixture.detectChanges();

    expect(notifications.snackbars().map((item) => item.key)).toEqual([
      'req-2',
    ]);
  });

  it('routes inspector Review changes to compact Git on a paired phone without changing desktop editorPanelVisible', async () => {
    const gitUi = jest.requireMock<{
      ReviewNavigationService: new () => unknown;
    }>('@ptah-extension/git-ui');
    mockSelectComparison.mockReset();

    await mount(
      true,
      () => {
        layoutStub.editorPanelVisible.set(false);
      },
      [
        gitUi.ReviewNavigationService,
        { provide: ChangeSetStore, useValue: { marksFor: jest.fn() } },
      ],
    );

    const detailsSheetOpen = signal(true);
    await TestBed.inject(ChangeSetActionsService).openScm();
    detailsSheetOpen.set(false);
    fixture.detectChanges();
    TestBed.flushEffects();
    fixture.detectChanges();

    expect(detailsSheetOpen()).toBe(false);
    expect(
      el().querySelectorAll('[data-testid="compact-git-sheet"]'),
    ).toHaveLength(1);
    expect(mockSelectComparison).toHaveBeenCalledWith('worktree');
    expect(layoutStub.editorPanelVisible()).toBe(false);
    expect(layoutStub.setEditorPanelVisible).not.toHaveBeenCalled();
    expect(layoutStub.toggleEditorPanel).not.toHaveBeenCalled();
    expect(layoutStub.persistLayout).not.toHaveBeenCalled();
    expect(setStateSpy).not.toHaveBeenCalled();

    // Widening back to expanded must not reveal a newly opened desktop Git dock.
    fakeMedia.setCompact(false);
    fixture.detectChanges();
    TestBed.flushEffects();
    fixture.detectChanges();

    expect(el().querySelector('[data-testid="compact-git-sheet"]')).toBeNull();
    expect(el().querySelector('.electron-git-dock')).toBeNull();
    expect(layoutStub.editorPanelVisible()).toBe(false);
    expect(layoutStub.setEditorPanelVisible).not.toHaveBeenCalled();
  });
});
