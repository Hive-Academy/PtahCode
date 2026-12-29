import {
  ChangeDetectionStrategy,
  Component,
  Input,
  NO_ERRORS_SCHEMA,
  NgModule,
  signal,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';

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

let pendingGitUiImport: Promise<unknown> | null = null;
const mockOpenChangeSet = jest.fn();
const mockOpenFile = jest.fn();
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
    openChangeSet = mockOpenChangeSet;
    openFile = mockOpenFile;
    selectComparison = mockSelectComparison;
  }

  const moduleExports = {
    __esModule: true,
    ReviewShellComponent: ReviewShellStubComponent,
    ReviewNavigationService,
  };
  const moduleMock = { ...moduleExports };
  Object.defineProperty(moduleMock, 'then', {
    configurable: true,
    get() {
      const pending = pendingGitUiImport;
      if (!pending) return undefined;
      return (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => pending.then(() => moduleExports).then(onFulfilled, onRejected);
    },
  });
  return moduleMock;
});

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  AppStateManager,
  type ConfigurationSurfaceId,
  ElectronLayoutService,
  LAYOUT_BREAKPOINT_QUERIES,
  LayoutBreakpointService,
  NavigationDrawerService,
  SETUP_RUN_ENTRY,
  SURFACE_ACTIVE,
  SurfaceRouterService,
  UnavailableGitRootsStore,
  VSCodeService,
  type ViewType,
} from '@ptah-extension/core';
import {
  MODEL_REFRESH_CONTROL,
  TabManagerService,
} from '@ptah-extension/chat-state';
import { MachinesStore } from '@ptah-extension/machines-ui/services';
import { NotificationSoundService } from '@ptah-extension/notification-center';
import { PtahIconButtonDirective } from '@ptah-extension/ui';
import { ChatFailedTurnAttentionService } from '../../services/chat-failed-turn-attention.service';
import { ClosedTabSessionEnderService } from '../../services/closed-tab-session-ender.service';
import {
  ChangeSetActionsService,
  CompactGitBridge,
} from '../../services/change-set/change-set-actions.service';
import { ChangeSetStore } from '../../services/change-set/change-set.store';
import { GitWindowSync } from '../../services/git-window/git-window-sync.service';
import { SessionGitStatsStore } from '../../services/session-git-stats/session-git-stats.store';
import { SessionWorktreeLookup } from '../../services/session-git-scope/session-worktree-lookup.service';
import {
  HandoffChainClient,
  SessionInspectorStore,
} from '../../services/session-inspector';
import { SessionRowActionsService } from '../../services/session-list/session-row-actions.service';
import { InspectorGitSectionComponent } from '../organisms/session-inspector/inspector-git-section.component';
import { SessionInspectorComponent } from '../organisms/session-inspector/session-inspector.component';
import { AppShellComponent } from './app-shell.component';
import { McpServersCardComponent } from '../molecules/mcp-servers-card.component';
import { WorkspaceSidebarComponent } from '../organisms/workspace-sidebar.component';
import { ElectronShellComponent } from './electron-shell.component';

let appShellCreateCount = 0;

@Component({
  selector: 'ptah-app-shell',
  standalone: true,
  imports: [SessionInspectorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div data-testid="app-shell-stub">
      <button type="button" data-testid="transcript-review-btn">
        Review turn
      </button>
      <ptah-session-inspector presentation="docked" tabId="tab-1" />
    </div>
  `,
})
class AppShellMediumStubComponent {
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

function createFakeMatchMedia(initial: 'compact' | 'medium' | 'expanded') {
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

  make(LAYOUT_BREAKPOINT_QUERIES.compact, initial === 'compact');
  make(LAYOUT_BREAKPOINT_QUERIES.medium, initial === 'medium');
  make(LAYOUT_BREAKPOINT_QUERIES.expanded, initial === 'expanded');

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
  };
}

describe('ElectronShellComponent medium branch & state split', () => {
  let fixture: ComponentFixture<ElectronShellComponent>;
  let fakeMedia: ReturnType<typeof createFakeMatchMedia>;
  let prevMatchMedia: typeof window.matchMedia | undefined;

  const setStateSpy = jest.fn();
  const workspaceSwitchError = signal<string | null>(null);
  const layoutStub = {
    hasWorkspaceFolders: signal(true),
    workspaceResolved: signal(true),
    pendingWorkspaceName: signal<string | null>(null),
    workspaceFolders: signal([{ path: '/ws/one', name: 'one' }]),
    activeWorkspaceIndex: signal(0),
    activeWorkspace: signal({ path: '/ws/one', name: 'one' }),
    workspaceSwitchError,
    clearWorkspaceSwitchError: jest.fn((): void => {
      workspaceSwitchError.set(null);
    }),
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

  const currentView = signal<ViewType>('chat');
  const appStateStub = {
    currentView,
    openConfigurationSurface: signal<ConfigurationSurfaceId | null>(null),
    configurationSurfaceRemountTick: signal(0),
    thothFirstRunDismissed: signal(true),
    canSwitchViews: signal(true),
    setCurrentView: jest.fn((v: ViewType): void => {
      currentView.set(v);
    }),
    dismissThothFirstRun: jest.fn(),
  };

  const surfaceRouterStub = {
    currentSurface: () => appStateStub.currentView(),
    remountActiveSurface: jest.fn(),
    pendingSurface: jest.fn(() => null),
    navigateToSurface: jest.fn().mockResolvedValue('navigated'),
  };

  const gitWindowSyncStub = {
    detached: signal(false),
    error: signal<string | null>(null),
    focus: jest.fn(),
    attach: jest.fn(),
    detach: jest.fn(),
  };

  const setupEntryStub = {
    attentionCount: signal(0),
    runningCount: signal(0),
    openSetup: jest.fn().mockResolvedValue('navigated'),
  };

  async function mount(initial: 'compact' | 'medium' | 'expanded' = 'medium') {
    appShellCreateCount = 0;
    pendingGitUiImport = null;
    fakeMedia = createFakeMatchMedia(initial);
    const win = window as unknown as { matchMedia?: typeof window.matchMedia };
    prevMatchMedia = win.matchMedia;
    win.matchMedia =
      fakeMedia.matchMedia as unknown as typeof window.matchMedia;

    const gitUi = jest.requireMock<{
      ReviewNavigationService: new () => unknown;
    }>('@ptah-extension/git-ui');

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
        gitUi.ReviewNavigationService,
        { provide: ChangeSetStore, useValue: { marksFor: jest.fn() } },
        {
          provide: UnavailableGitRootsStore,
          useValue: { roots: () => [], isPaused: () => false },
        },
        {
          provide: SessionGitStatsStore,
          useValue: {
            stateFor: () => ({
              kind: 'known',
              branch: 'feat/mobile-b4',
              additions: 3,
              deletions: 1,
              partial: false,
            }),
            track: () => () => undefined,
          },
        },
        {
          provide: SessionWorktreeLookup,
          useValue: { worktreeFor: () => ({ worktreePath: null }) },
        },
        {
          provide: SessionInspectorStore,
          useValue: {
            modelFor: () =>
              signal({
                tabId: 'tab-1',
                sessionId: 'session-1',
                orchestrator: {
                  model: null,
                  state: { kind: 'idle' },
                  contextPercent: null,
                  contextWindow: null,
                  tokens: null,
                  cost: null,
                  turns: null,
                  requests: [],
                },
                agents: { status: 'unknown', data: null },
                requests: [],
                needsYouCount: 0,
              }),
            answerMissed: () => false,
            clearAnswerMiss: jest.fn(),
          },
        },
        {
          provide: HandoffChainClient,
          useValue: {
            entriesFor: () => () => [],
            retain: jest.fn(),
            release: jest.fn(),
          },
        },
        {
          provide: SessionRowActionsService,
          useValue: { openSession: jest.fn() },
        },
      ],
    })
      .overrideComponent(ElectronShellComponent, {
        remove: { imports: [AppShellComponent] },
        add: { imports: [AppShellMediumStubComponent] },
      })
      .overrideComponent(WorkspaceSidebarComponent, {
        remove: { imports: [McpServersCardComponent] },
        add: { imports: [McpCardStubComponent] },
      })
      .overrideComponent(SessionInspectorComponent, {
        set: {
          imports: [
            NgTemplateOutlet,
            PtahIconButtonDirective,
            InspectorGitSectionComponent,
          ],
          schemas: [NO_ERRORS_SCHEMA],
        },
      })
      .compileComponents();

    jest
      .spyOn(TestBed.inject(TabManagerService), 'findTabByIdAcrossWorkspaces')
      .mockReturnValue({
        tab: {
          id: 'tab-1',
          title: 'Medium layout task',
          claudeSessionId: 'session-1',
        } as never,
        workspacePath: '/ws/one',
      });

    fixture = TestBed.createComponent(ElectronShellComponent);
    document.body.appendChild(el());
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function el(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function deferGitUiImport() {
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    pendingGitUiImport = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return {
      resolve: () => {
        pendingGitUiImport = null;
        resolve();
      },
      reject: (reason: unknown) => {
        pendingGitUiImport = null;
        reject(reason);
      },
    };
  }

  beforeEach(() => {
    layoutStub.hasWorkspaceFolders.set(true);
    layoutStub.workspaceResolved.set(true);
    layoutStub.workspaceSidebarVisible.set(true);
    layoutStub.editorPanelVisible.set(true);
    layoutStub.toggleWorkspaceSidebar.mockReset();
    layoutStub.setEditorPanelVisible.mockReset();
    layoutStub.toggleEditorPanel.mockReset();
    layoutStub.persistLayout.mockReset();
    setStateSpy.mockReset();
    mockOpenChangeSet.mockReset();
    mockOpenFile.mockReset();
    mockSelectComparison.mockReset();
    appStateStub.currentView.set('chat');
    appStateStub.openConfigurationSurface.set(null);
    appStateStub.setCurrentView.mockClear();
    gitWindowSyncStub.detached.set(false);
    gitWindowSyncStub.error.set(null);
  });

  afterEach(() => {
    el().remove();
    fixture?.destroy();
    const win = window as unknown as { matchMedia?: typeof window.matchMedia };
    win.matchMedia = prevMatchMedia;
  });

  it('renders desktop tab strip, menu button, and Git button in medium while hiding vertical tabs, inline sidebar, docked git, and min-width floors', async () => {
    await mount('medium');

    expect(el().querySelector('[data-testid="compact-top-bar"]')).toBeNull();
    expect(el().querySelector('[role="tablist"].electron-tabs')).not.toBeNull();

    const menuBtn = el().querySelector<HTMLButtonElement>(
      '[data-testid="medium-nav-menu-button"]',
    );
    expect(menuBtn).not.toBeNull();
    expect(menuBtn?.hasAttribute('data-ptah-button')).toBe(true);
    expect(menuBtn?.getAttribute('aria-label')).toBe('Open navigation');
    expect(menuBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(menuBtn?.classList.contains('min-w-[44px]')).toBe(true);
    expect(menuBtn?.classList.contains('min-h-[44px]')).toBe(true);

    const gitBtn = el().querySelector<HTMLButtonElement>(
      '[data-testid="medium-git-button"]',
    );
    expect(gitBtn).not.toBeNull();
    expect(gitBtn?.hasAttribute('data-ptah-button')).toBe(true);
    expect(gitBtn?.getAttribute('aria-label')).toBe('Git');
    expect(gitBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(gitBtn?.getAttribute('aria-haspopup')).toBe('dialog');
    expect(gitBtn?.classList.contains('min-w-[44px]')).toBe(true);
    expect(gitBtn?.classList.contains('min-h-[44px]')).toBe(true);

    // No inline workspace sidebar, no Workspaces/Git vertical tabs, no docked git column
    expect(el().querySelector('ptah-workspace-sidebar')).toBeNull();
    expect(el().querySelectorAll('ptah-sidebar-tab')).toHaveLength(0);
    expect(el().querySelector('.electron-git-dock')).toBeNull();

    // Chat column has no min-width floor below expanded; global actions drop 13rem floor in medium
    const host = el().querySelector('[data-test="configuration-surface-host"]');
    expect(host?.classList.contains('min-w-0')).toBe(true);
    expect(host?.classList.contains('expanded:min-w-[400px]')).toBe(true);
    expect(host?.classList.contains('min-w-[400px]')).toBe(false);

    const globalActions = el().querySelector(
      '[data-testid="titlebar-global-actions"]',
    );
    expect(globalActions?.classList.contains('medium:min-w-0')).toBe(true);

    // Git button is hidden when no workspace folders are open
    layoutStub.hasWorkspaceFolders.set(false);
    fixture.detectChanges();
    expect(el().querySelector('[data-testid="medium-git-button"]')).toBeNull();
  });

  it('opens the navigation drawer without the surfaces grid in medium and returns focus on close', async () => {
    await mount('medium');
    const navDrawer = TestBed.inject(NavigationDrawerService);

    const menuBtn = el().querySelector<HTMLButtonElement>(
      '[data-testid="medium-nav-menu-button"]',
    );
    expect(menuBtn).not.toBeNull();
    menuBtn?.focus();
    menuBtn?.click();
    fixture.detectChanges();

    expect(navDrawer.isOpen()).toBe(true);
    expect(menuBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(
      document.querySelector('[data-testid="native-drawer-panel"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="drawer-workspace-switcher"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="drawer-sessions-placeholder"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="nav-surfaces-grid"]'),
    ).toBeNull();

    const closeBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="native-drawer-close"]',
    );
    closeBtn?.click();
    fixture.detectChanges();

    expect(navDrawer.isOpen()).toBe(false);
    expect(menuBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(menuBtn);
  });

  it('opens and closes the medium Git overlay via Git button, Escape, and backdrop while returning focus to the Git button', async () => {
    await mount('medium');

    const gitBtn = el().querySelector<HTMLButtonElement>(
      '[data-testid="medium-git-button"]',
    );
    expect(gitBtn).not.toBeNull();
    gitBtn?.focus();
    gitBtn?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    const panel = document.querySelector<HTMLElement>(
      '[data-testid="native-drawer-panel"]',
    );
    expect(panel).not.toBeNull();
    expect(panel?.className).toContain('w-[min(90vw,512px)]');
    expect(panel?.className).not.toContain('ptah-drawer-panel-left');
    expect(gitBtn?.getAttribute('aria-expanded')).toBe('true');

    const dialog = panel?.closest('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-label')).toBe('Git');
    expect(document.querySelector('.ptah-drawer-backdrop')).not.toBeNull();
    expect(
      dialog?.previousElementSibling?.classList.contains(
        'cdk-focus-trap-anchor',
      ),
    ).toBe(true);
    expect(
      dialog?.nextElementSibling?.classList.contains('cdk-focus-trap-anchor'),
    ).toBe(true);
    expect(
      panel?.querySelector('[data-testid="review-shell-stub"]'),
    ).not.toBeNull();
    expect(document.activeElement).toBe(
      panel?.querySelector('[data-testid="native-drawer-close"]'),
    );

    // Escape closes and returns focus to the Git button
    panel?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(
      document.querySelector('[data-testid="medium-git-body"]'),
    ).toBeNull();
    expect(gitBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(gitBtn);

    // Backdrop click also closes and returns focus to the Git button
    gitBtn?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(
      document.querySelector('[data-testid="medium-git-body"]'),
    ).not.toBeNull();

    document.querySelector<HTMLElement>('.ptah-drawer-backdrop')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(
      document.querySelector('[data-testid="medium-git-body"]'),
    ).toBeNull();
    expect(document.activeElement).toBe(gitBtn);
    expect(layoutStub.setEditorPanelVisible).not.toHaveBeenCalled();
    expect(layoutStub.toggleEditorPanel).not.toHaveBeenCalled();
    expect(layoutStub.persistLayout).not.toHaveBeenCalled();
    expect(setStateSpy).not.toHaveBeenCalled();
  });

  it('hides the Git button and refuses the overlay while git is detached, and closes the overlay on detach', async () => {
    await mount('medium');
    const gitBtn = (): HTMLButtonElement | null =>
      el().querySelector<HTMLButtonElement>(
        '[data-testid="medium-git-button"]',
      );
    gitBtn()?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();
    expect(
      document.querySelector('[data-testid="native-drawer-panel"]'),
    ).not.toBeNull();

    gitWindowSyncStub.detached.set(true);
    fixture.detectChanges();
    TestBed.flushEffects();
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();
    expect(
      document.querySelector('[data-testid="native-drawer-panel"]'),
    ).toBeNull();
    expect(gitBtn()).toBeNull();
    expect(
      (
        fixture.componentInstance as unknown as {
          openMediumGit: () => boolean;
        }
      ).openMediumGit(),
    ).toBe(false);
  });

  it('routes inspector and transcript review handoffs to the medium Git overlay without mutating layout and enforces stale-request epoch', async () => {
    await mount('medium');
    layoutStub.editorPanelVisible.set(false);

    const reviewBtn = Array.from(
      el().querySelectorAll<HTMLButtonElement>(
        'ptah-inspector-git-section button',
      ),
    ).find((button) => button.textContent?.trim() === 'Review changes');
    expect(reviewBtn).not.toBeUndefined();
    reviewBtn?.focus();
    reviewBtn?.click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();

    expect(
      document.querySelector('[data-testid="medium-git-body"]'),
    ).not.toBeNull();
    expect(mockSelectComparison).toHaveBeenCalledWith('worktree');
    expect(layoutStub.editorPanelVisible()).toBe(false);
    expect(layoutStub.setEditorPanelVisible).not.toHaveBeenCalled();
    expect(layoutStub.toggleEditorPanel).not.toHaveBeenCalled();
    expect(layoutStub.persistLayout).not.toHaveBeenCalled();
    expect(setStateSpy).not.toHaveBeenCalled();

    document
      .querySelector<HTMLButtonElement>('[data-testid="native-drawer-close"]')
      ?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(document.activeElement).toBe(reviewBtn);

    // Transcript review handoff returns focus to transcript button
    const transcriptBtn = el().querySelector<HTMLButtonElement>(
      '[data-testid="transcript-review-btn"]',
    );
    expect(transcriptBtn).not.toBeNull();
    const changeSet = {
      sessionId: 'session-1',
      workspaceRoot: '/ws/one',
      turnStartedAt: 1,
      turnEndedAt: 2,
      files: [
        {
          path: 'src/a.ts',
          status: 'M' as const,
          additions: 1,
          deletions: 0,
        },
      ],
      truncatedCount: 0,
      totals: { files: 1, additions: 1, deletions: 0 },
      countsUnavailable: false,
    };
    const actions = TestBed.inject(ChangeSetActionsService);
    await actions.review(changeSet, transcriptBtn);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(
      document.querySelector('[data-testid="medium-git-body"]'),
    ).not.toBeNull();
    expect(mockOpenChangeSet).toHaveBeenCalledTimes(1);

    document
      .querySelector<HTMLButtonElement>('[data-testid="native-drawer-close"]')
      ?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(document.activeElement).toBe(transcriptBtn);

    // Stale pending handoff when leaving medium for expanded must reject and not open
    mockSelectComparison.mockReset();
    const deferred = deferGitUiImport();
    const stalePromise = actions.openScm();
    await Promise.resolve();
    fakeMedia.setBreakpoint('expanded');
    fixture.detectChanges();
    TestBed.flushEffects();
    deferred.resolve();

    await expect(stalePromise).rejects.toThrow('Could not open the review.');
    expect(
      document.querySelector('[data-testid="medium-git-body"]'),
    ).toBeNull();
    expect(mockSelectComparison).not.toHaveBeenCalled();
    expect(layoutStub.setEditorPanelVisible).not.toHaveBeenCalled();
  });

  it('refuses a late medium Git request while a navigation that skips the shell is under way', async () => {
    await mount('medium');
    const bridge = TestBed.inject(CompactGitBridge);
    const epoch = bridge.epoch;
    const overlay = () =>
      document.querySelector('[data-testid="medium-git-body"]');

    // The More menu's Settings goes through AppStateManager: the router has the
    // new surface pending while the current view and the epoch are unchanged.
    surfaceRouterStub.pendingSurface.mockReturnValue('settings');
    try {
      expect(bridge.epoch).toBe(epoch);
      expect(bridge.open()).toBe(false);
      // The refusal marks the request stale, so its caller shows no error.
      expect(bridge.epoch).toBeGreaterThan(epoch);
    } finally {
      surfaceRouterStub.pendingSurface.mockReturnValue(null);
    }

    // Settled, but the surface effect has not run yet.
    appStateStub.currentView.set('analytics');
    expect(bridge.open()).toBe(false);
    fixture.detectChanges();
    expect(overlay()).toBeNull();

    // At rest, and during a same-surface navigation, the request is accepted.
    surfaceRouterStub.pendingSurface.mockReturnValue('analytics');
    try {
      expect(bridge.open()).toBe(true);
    } finally {
      surfaceRouterStub.pendingSurface.mockReturnValue(null);
    }
    fixture.detectChanges();
    expect(overlay()).not.toBeNull();
  });

  it('closes drawer and Git overlay when growing from medium to expanded, preserves desktop state, and keeps one AppShell instance', async () => {
    await mount('medium');
    expect(appShellCreateCount).toBe(1);
    const navDrawer = TestBed.inject(NavigationDrawerService);

    const menuBtn = el().querySelector<HTMLButtonElement>(
      '[data-testid="medium-nav-menu-button"]',
    );
    const gitBtn = el().querySelector<HTMLButtonElement>(
      '[data-testid="medium-git-button"]',
    );
    expect(menuBtn).not.toBeNull();
    expect(gitBtn).not.toBeNull();
    if (!menuBtn || !gitBtn) return;

    const menuFocusSpy = jest.spyOn(menuBtn, 'focus');
    const gitFocusSpy = jest.spyOn(gitBtn, 'focus');

    menuBtn.click();
    fixture.detectChanges();
    expect(navDrawer.isOpen()).toBe(true);

    // Opening Git in medium closes the nav drawer
    gitBtn.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(navDrawer.isOpen()).toBe(false);
    expect(
      document.querySelector('[data-testid="medium-git-body"]'),
    ).not.toBeNull();

    // Open nav drawer as well, then grow to expanded
    navDrawer.open(menuBtn);
    fixture.detectChanges();
    menuFocusSpy.mockClear();
    gitFocusSpy.mockClear();

    fakeMedia.setBreakpoint('expanded');
    fixture.detectChanges();
    TestBed.flushEffects();
    fixture.detectChanges();

    expect(navDrawer.isOpen()).toBe(false);
    expect(
      document.querySelector('[data-testid="medium-git-body"]'),
    ).toBeNull();
    expect(
      document.querySelector('[data-testid="native-drawer-panel"]'),
    ).toBeNull();
    expect(menuFocusSpy).not.toHaveBeenCalled();
    expect(gitFocusSpy).not.toHaveBeenCalled();

    // Saved desktop state shows unchanged
    expect(appShellCreateCount).toBe(1);
    expect(el().querySelector('ptah-workspace-sidebar')).not.toBeNull();
    expect(el().querySelectorAll('ptah-sidebar-tab')).toHaveLength(2);
    expect(el().querySelector('.electron-git-dock')).not.toBeNull();
    expect(
      el().querySelector('[data-testid="medium-nav-menu-button"]'),
    ).toBeNull();
    expect(el().querySelector('[data-testid="medium-git-button"]')).toBeNull();

    // No medium interaction mutated saved desktop layout
    expect(layoutStub.toggleWorkspaceSidebar).not.toHaveBeenCalled();
    expect(layoutStub.setEditorPanelVisible).not.toHaveBeenCalled();
    expect(layoutStub.toggleEditorPanel).not.toHaveBeenCalled();
    expect(layoutStub.persistLayout).not.toHaveBeenCalled();
    expect(setStateSpy).not.toHaveBeenCalled();
  });
});
