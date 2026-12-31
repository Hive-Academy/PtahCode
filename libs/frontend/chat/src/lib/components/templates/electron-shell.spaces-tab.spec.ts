import {
  Component,
  Input,
  NgModule,
  ChangeDetectionStrategy,
  CUSTOM_ELEMENTS_SCHEMA,
  computed,
  signal,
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

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterOutlet } from '@angular/router';
import { AppWindow, LayoutDashboard } from 'lucide-angular';
import {
  AppStateManager,
  type ConfigurationSurfaceId,
  ElectronLayoutService,
  LayoutBreakpointService,
  SpaceCatalogService,
  type SpaceNavEntry,
  SurfaceRouterService,
  VSCodeService,
} from '@ptah-extension/core';
import { PtahBadgeDirective } from '@ptah-extension/ui';
import { ElectronShellComponent } from './electron-shell.component';
import { ClosedTabSessionEnderService } from '../../services/closed-tab-session-ender.service';

@Component({
  selector: 'ptah-space-route-stub',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<div data-testid="space-route-stub">Space</div>',
})
class SpaceRouteStubComponent {}

function makeSpace(
  index: number,
  overrides: Partial<SpaceNavEntry> = {},
): SpaceNavEntry {
  return {
    spaceId: `conn-${index}:open_space`,
    connectionId: `conn-${index}`,
    connectionName: `Space ${index}`,
    serverUrl: 'https://app.example.com/mcp',
    isDevelopment: false,
    title: `Space ${index}`,
    iconName: 'layout-dashboard',
    state: 'connected',
    ...overrides,
  };
}

describe('ElectronShellComponent Space tabs', () => {
  let fixture: ComponentFixture<ElectronShellComponent>;
  let router: Router;
  const spacesSignal = signal<readonly SpaceNavEntry[]>([]);
  const breakpointSignal = signal<'compact' | 'medium' | 'expanded'>(
    'expanded',
  );
  const canSwitchViewsSignal = signal(true);
  const ensureLoaded = jest.fn();

  const layoutStub = {
    hasWorkspaceFolders: signal(true),
    workspaceResolved: signal(true),
    pendingWorkspaceName: signal<string | null>(null),
    workspaceSidebarVisible: signal(false),
    workspaceSidebarWidth: signal(240),
    editorPanelVisible: signal(false),
    editorPanelWidth: signal(320),
  };
  const appStateStub = {
    currentView: signal('chat'),
    openConfigurationSurface: signal<ConfigurationSurfaceId | null>(null),
    configurationSurfaceRemountTick: signal(0),
    thothFirstRunDismissed: signal(true),
    canSwitchViews: canSwitchViewsSignal,
    setCurrentView: jest.fn(),
    dismissThothFirstRun: jest.fn(),
  };
  const surfaceRouterStub = {
    remountActiveSurface: jest.fn(),
    pendingSurface: jest.fn(() => null),
  };

  async function mount(
    options: {
      isElectron?: boolean;
      isRemoteClient?: boolean;
      spaces?: readonly SpaceNavEntry[];
    } = {},
  ): Promise<void> {
    spacesSignal.set(options.spaces ?? []);
    breakpointSignal.set('expanded');
    canSwitchViewsSignal.set(true);
    ensureLoaded.mockReset();
    appStateStub.currentView.set('chat');
    layoutStub.hasWorkspaceFolders.set(true);
    layoutStub.workspaceResolved.set(true);

    await TestBed.configureTestingModule({
      imports: [ElectronShellComponent],
      providers: [
        { provide: ClosedTabSessionEnderService, useValue: {} },
        provideRouter([
          { path: 'spaces/:spaceId', component: SpaceRouteStubComponent },
        ]),
        { provide: ElectronLayoutService, useValue: layoutStub },
        {
          provide: LayoutBreakpointService,
          useValue: {
            breakpoint: breakpointSignal,
            isCompact: computed(() => breakpointSignal() === 'compact'),
            isMedium: computed(() => breakpointSignal() === 'medium'),
            isExpanded: computed(() => breakpointSignal() === 'expanded'),
            isBelowExpanded: computed(() => breakpointSignal() !== 'expanded'),
          },
        },
        { provide: AppStateManager, useValue: appStateStub },
        { provide: SurfaceRouterService, useValue: surfaceRouterStub },
        {
          provide: SpaceCatalogService,
          useValue: {
            spaces: spacesSignal.asReadonly(),
            connections: signal([]).asReadonly(),
            loading: signal(false).asReadonly(),
            ensureLoaded,
            refresh: jest.fn(async () => undefined),
          },
        },
        {
          provide: VSCodeService,
          useValue: {
            isElectron: options.isElectron ?? true,
            isRemoteClient: options.isRemoteClient ?? false,
            isAvailableRemotely: () => true,
            getPtahIconUri: () => 'icon.png',
            config: () => ({ platform: 'linux' }),
          },
        },
      ],
    })
      .overrideComponent(ElectronShellComponent, {
        set: {
          imports: [RouterOutlet, PtahBadgeDirective],
          schemas: [CUSTOM_ELEMENTS_SCHEMA],
        },
      })
      .compileComponents();

    router = TestBed.inject(Router);
    fixture = TestBed.createComponent(ElectronShellComponent);
    fixture.detectChanges();
  }

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  function shell(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function allTabs(): HTMLButtonElement[] {
    return Array.from(
      shell().querySelectorAll<HTMLButtonElement>(
        '[role="tablist"].electron-tabs button[role="tab"]',
      ),
    );
  }

  function spaceTabs(): HTMLButtonElement[] {
    return Array.from(
      shell().querySelectorAll<HTMLButtonElement>(
        '[data-testid="space-nav-tab"]',
      ),
    );
  }

  it('keeps navbar unchanged when 0 Spaces exist', async () => {
    await mount({ spaces: [] });
    expect(ensureLoaded).toHaveBeenCalledTimes(1);
    expect(spaceTabs()).toHaveLength(0);
    expect(
      shell().querySelector('[data-testid="spaces-overflow-trigger"]'),
    ).toBeNull();
    expect(allTabs().map((tab) => tab.title)).toEqual([
      'Chat',
      'Voice',
      'Tasks',
      'Reviews',
      'Apps',
      'Bots',
      'Machines',
      'Analytics',
    ]);
  });

  it('renders up to 3 Space tabs immediately after Apps with icons, dev badge, and count rules', async () => {
    await mount({
      spaces: [
        makeSpace(1, {
          title: 'Zero Count',
          iconName: 'layout-dashboard',
          count: 0,
          isDevelopment: true,
        }),
        makeSpace(2, {
          title: 'Missing Count',
          iconName: 'unknown-icon-name',
          count: undefined,
          isDevelopment: false,
        }),
        makeSpace(3, {
          title: 'Offline Space',
          iconName: 'list',
          count: 5,
          state: 'offline',
        }),
      ],
    });

    const titles = allTabs().map((tab) => tab.title);
    const appsIndex = titles.indexOf('Apps');
    expect(titles.slice(appsIndex + 1, appsIndex + 4)).toEqual([
      'Zero Count',
      'Missing Count',
      'Offline Space',
    ]);
    expect(
      shell().querySelector('[data-testid="spaces-overflow-trigger"]'),
    ).toBeNull();

    const [zeroTab, missingTab, offlineTab] = spaceTabs();

    // Known icon vs fallback AppWindow icon
    const zeroIcon = zeroTab.querySelector('lucide-angular') as HTMLElement & {
      img?: unknown;
    };
    const missingIcon = missingTab.querySelector(
      'lucide-angular',
    ) as HTMLElement & {
      img?: unknown;
    };
    expect(zeroIcon.img).toBe(LayoutDashboard);
    expect(missingIcon.img).toBe(AppWindow);

    // Dev badge shown only for loopback development Space
    expect(
      zeroTab
        .querySelector('[data-testid="space-tab-dev-badge"]')
        ?.textContent?.trim(),
    ).toBe('dev');
    expect(
      missingTab.querySelector('[data-testid="space-tab-dev-badge"]'),
    ).toBeNull();

    // Count badge: explicit 0 renders "0"; missing renders no badge; offline hides badge
    expect(
      zeroTab
        .querySelector('[data-testid="space-tab-count"]')
        ?.textContent?.trim(),
    ).toBe('0');
    expect(
      missingTab.querySelector('[data-testid="space-tab-count"]'),
    ).toBeNull();
    expect(
      offlineTab.querySelector('[data-testid="space-tab-count"]'),
    ).toBeNull();
  });

  it('puts Spaces beyond the first 3 into a Spaces overflow menu and navigates on click', async () => {
    await mount({
      spaces: [
        makeSpace(1, { title: 'Alpha', count: 2 }),
        makeSpace(2, { title: 'Beta' }),
        makeSpace(3, { title: 'Gamma' }),
        makeSpace(4, { title: 'Delta', count: 7, isDevelopment: true }),
        makeSpace(5, { title: 'Epsilon' }),
      ],
    });

    const navigateSpy = jest.spyOn(router, 'navigate').mockResolvedValue(true);

    expect(spaceTabs().map((tab) => tab.title)).toEqual([
      'Alpha',
      'Beta',
      'Gamma',
    ]);

    const trigger = shell().querySelector<HTMLButtonElement>(
      '[data-testid="spaces-overflow-trigger"]',
    );
    expect(trigger).not.toBeNull();
    expect(
      shell().querySelector('[data-testid="spaces-overflow-menu"]'),
    ).toBeNull();

    // Clicking a visible tab navigates to ['/spaces', spaceId]
    spaceTabs()[0].click();
    expect(navigateSpy).toHaveBeenCalledWith(['/spaces', 'conn-1:open_space']);

    // Open overflow menu and click 4th Space
    trigger!.click();
    fixture.detectChanges();
    const menu = shell().querySelector('[data-testid="spaces-overflow-menu"]');
    expect(menu).not.toBeNull();
    const items = Array.from(
      menu!.querySelectorAll<HTMLButtonElement>(
        '[data-testid="spaces-overflow-item"]',
      ),
    );
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('Delta');
    expect(items[0].textContent).toContain('dev');
    expect(items[0].textContent).toContain('7');

    items[0].click();
    fixture.detectChanges();
    expect(navigateSpy).toHaveBeenCalledWith(['/spaces', 'conn-4:open_space']);
    expect(
      shell().querySelector('[data-testid="spaces-overflow-menu"]'),
    ).toBeNull();
  });

  it('never renders Space tabs on remote browser clients or VS Code', async () => {
    await mount({
      isElectron: true,
      isRemoteClient: true,
      spaces: [makeSpace(1, { title: 'Secret Space', count: 3 })],
    });
    expect(ensureLoaded).not.toHaveBeenCalled();
    expect(spaceTabs()).toHaveLength(0);

    fixture.destroy();
    TestBed.resetTestingModule();

    await mount({
      isElectron: false,
      isRemoteClient: false,
      spaces: [makeSpace(1, { title: 'VS Code Space', count: 3 })],
    });
    expect(ensureLoaded).not.toHaveBeenCalled();
    expect(spaceTabs()).toHaveLength(0);
  });

  it('clamps overflow menu left position to viewport, closes on compact transition, and respects canSwitchViews', async () => {
    await mount({
      spaces: [
        makeSpace(1, { title: 'Alpha' }),
        makeSpace(2, { title: 'Beta' }),
        makeSpace(3, { title: 'Gamma' }),
        makeSpace(4, { title: 'Delta' }),
      ],
    });

    const trigger = shell().querySelector<HTMLButtonElement>(
      '[data-testid="spaces-overflow-trigger"]',
    )!;
    jest.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      top: 8,
      bottom: 36,
      left: window.innerWidth - 20,
      right: window.innerWidth - 4,
      width: 16,
      height: 28,
      x: window.innerWidth - 20,
      y: 8,
      toJSON: () => ({}),
    });

    trigger.click();
    fixture.detectChanges();

    const menu = shell().querySelector<HTMLElement>(
      '[data-testid="spaces-overflow-menu"]',
    )!;
    expect(menu).not.toBeNull();
    const expectedLeft = Math.max(8, window.innerWidth - 200);
    expect(menu.style.left).toBe(`${expectedLeft}px`);

    // Entering compact mode closes and hides the overflow menu
    breakpointSignal.set('compact');
    fixture.detectChanges();
    expect(
      shell().querySelector('[data-testid="spaces-overflow-menu"]'),
    ).toBeNull();

    // Returning to expanded mode keeps the menu closed
    breakpointSignal.set('expanded');
    fixture.detectChanges();
    expect(
      shell().querySelector('[data-testid="spaces-overflow-menu"]'),
    ).toBeNull();

    // canSwitchViews() === false blocks openSpace navigation
    const navigateSpy = jest
      .spyOn(router, 'navigate')
      .mockRejectedValueOnce(new Error('nav failed'));
    canSwitchViewsSignal.set(false);
    spaceTabs()[0].click();
    expect(navigateSpy).not.toHaveBeenCalled();

    // canSwitchViews() === true allows navigation and swallows router rejection cleanly
    canSwitchViewsSignal.set(true);
    spaceTabs()[0].click();
    expect(navigateSpy).toHaveBeenCalledWith(['/spaces', 'conn-1:open_space']);
  });
});
