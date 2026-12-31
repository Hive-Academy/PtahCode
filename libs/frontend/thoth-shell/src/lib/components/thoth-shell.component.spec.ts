import { TestBed } from '@angular/core/testing';
import { ErrorHandler, signal, type Provider } from '@angular/core';
import { Location } from '@angular/common';
import { SpyLocation, provideLocationMocks } from '@angular/common/testing';
import {
  ChildrenOutletContexts,
  NavigationEnd,
  PRIMARY_OUTLET,
  Router,
  provideRouter,
} from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { filter, firstValueFrom } from 'rxjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  AppStateManager,
  ClaudeRpcService,
  SurfaceRouterService,
  VSCodeService,
} from '@ptah-extension/core';
import { provideSurfaceRouterTesting } from '@ptah-extension/core/testing';
import { MODEL_REFRESH_CONTROL } from '@ptah-extension/chat-state';
import {
  MemoryRpcService,
  MemoryStateService,
} from '@ptah-extension/memory-curator-ui';
import {
  KnowledgeRpcService,
  MemoryDiagnosticsRpcService,
} from '@ptah-extension/memory-curator-ui/services';
import {
  SkillSynthesisRpcService,
  SkillSynthesisStateService,
} from '@ptah-extension/skill-synthesis-ui';
import { ThothStatusService } from '@ptah-extension/dashboard';
import { CronRpcService } from '@ptah-extension/cron-scheduler-ui';
import { GatewayRpcService } from '@ptah-extension/messaging-gateway-ui';

import {
  ThothShellComponent,
  type ThothActiveTabId,
} from './thoth-shell.component';
import { ThothViewMemoryService } from '../thoth-view-memory.service';
import { THOTH_ROUTES } from '../thoth.routes';

/**
 * Angular routes an exception thrown inside a subscription or an effect to the
 * application {@link ErrorHandler}, which logs it and lets the test go green.
 * That is how a stub drifting behind the signals the shell reads stayed
 * invisible here: `this.appState.workspaceInfo is not a function` was logged on
 * every run while all five specs passed. Collect what the handler receives and
 * fail the test on it, so the next drift is a red suite rather than a line of
 * console noise.
 */
class RecordingErrorHandler implements ErrorHandler {
  public readonly errors: unknown[] = [];

  public handleError(error: unknown): void {
    this.errors.push(error);
  }
}

const modelRefreshStub = {
  refreshModels: () => Promise.resolve(),
};

/**
 * Minimal stub for {@link SkillSynthesisStateService} so the embedded
 * `<ptah-skill-synthesis-tab />` component can be constructed by Angular DI
 * even in non-Electron tests where it renders only the placeholder.
 */
const skillStateStub = {
  // The Library tab's pause switch and telemetry controls.
  skillsEnabled: signal(true),
  skillsEnabledCommitted: signal(true),
  skillsPaused: signal(false),
  skillsSwitchSaving: signal(false),
  skillsSwitchError: signal(null),
  refreshSkillsEnabled: () => Promise.resolve(),
  setSkillsEnabled: () => Promise.resolve(),
  markSkillsPaused: () => undefined,
  telemetryEnabled: signal<boolean | null>(true),
  telemetrySaving: signal(false),
  telemetryError: signal<string | null>(null),
  refreshTelemetryEnabled: (): Promise<void> => Promise.resolve(),
  setTelemetryEnabled: (_enabled: boolean): Promise<void> => Promise.resolve(),
  // The Library tab's spec control (U5).
  specs: signal<readonly unknown[]>([]),
  specsLoading: signal(false),
  staleSpecCount: signal(0),
  // Harvest running state and result (TASK_2026_878 Batch 18).
  harvesting: signal(false),
  lastHarvest: signal(null),
  harvestError: signal<string | null>(null),
  refreshSpecs: (): Promise<void> => Promise.resolve(),
  harvestSpecs: (): Promise<void> => Promise.resolve(),
  clearStaleSpecs: (): Promise<number> => Promise.resolve(0),
};

/**
 * The Memory tab header renders the Memory master switch, which reads
 * `memory:getTriggers`; answer "on" so no test depends on a live RPC.
 */
function memoryDiagnosticsRpcStub(enabled = true) {
  return {
    getTriggers: jest.fn(async () => ({ triggers: {}, enabled })),
    diagnostics: jest.fn(async () => {
      throw new Error('not used');
    }),
  };
}

/**
 * Minimal stub for {@link MemoryStateService} so the embedded
 * `<ptah-memory-curator-tab />` rendered by the `@case ('memory')` arm of
 * the shell does not pull a real RPC dependency into the test bed.
 */
const memoryStateStub = {
  entries: () => [],
  query: () => '',
  tierFilter: () => 'all',
  scopeFilter: () => 'workspace',
  stats: () => null,
  loading: () => false,
  error: () => null,
  filteredEntries: () => [],
  total: () => 0,
  hasMore: () => false,
  loadingMore: () => false,
  loadMore: () => Promise.resolve(),
  totalsByTier: () => ({
    core: 0,
    recall: 0,
    archival: 0,
    codeIndex: 0,
    total: 0,
  }),
  setQuery: () => undefined,
  setTierFilter: () => undefined,
  setScopeFilter: () => undefined,
  refresh: () => Promise.resolve(),
  search: () => Promise.resolve(),
  pin: () => Promise.resolve(),
  unpin: () => Promise.resolve(),
  forget: () => Promise.resolve(),
  rebuildIndex: () => Promise.resolve(),
  loadStats: () => Promise.resolve(),
  symbolQuery: () => '',
  symbolItems: () => [],
  symbolTotal: () => 0,
  symbolLoading: () => false,
  symbolError: () => null,
  symbolOffset: () => 0,
  symbolLimit: () => 50,
  setSymbolQuery: () => undefined,
  setSymbolPage: () => undefined,
  loadSymbols: () => Promise.resolve(),
} as unknown as MemoryStateService;

type AppStateStub = jest.Mocked<
  Pick<
    AppStateManager,
    | 'thothActiveTab'
    | 'setThothActiveTab'
    | 'workspaceInfo'
    | 'consumeSkillsDivergedRequest'
  >
>;

type ActiveTabSignal = ReturnType<typeof signal<ThothActiveTabId>>;

/**
 * The one definition of the `AppStateManager` stub. Every TestBed in this file
 * builds it here rather than hand-writing its own literal — four separate
 * literals is exactly how two of them lost `workspaceInfo`, which
 * `ThothStatusService` reads on behalf of the shell.
 *
 * `consumeSkillsDivergedRequest` is read by the skills tab's deep-link effect,
 * which this shell mounts. Omitting it threw `is not a function` inside change
 * detection and failed two tests that have nothing to do with the deep link.
 */
function makeAppStateStub(activeTab: ActiveTabSignal): AppStateStub {
  return {
    thothActiveTab: activeTab.asReadonly(),
    setThothActiveTab: jest.fn((tab: ThothActiveTabId) => activeTab.set(tab)),
    workspaceInfo: signal(null),
    consumeSkillsDivergedRequest: jest.fn(() => false),
  } as unknown as AppStateStub;
}

/** The Electron-mode shell's stubs, without a Router. */
function electronShellProviders(
  errorHandler: RecordingErrorHandler,
  appState: AppStateStub,
): Provider[] {
  return [
    { provide: ErrorHandler, useValue: errorHandler },
    { provide: AppStateManager, useValue: appState },
    {
      provide: VSCodeService,
      useValue: {
        config: signal({ isElectron: true }),
        isRemoteClient: false,
        isAvailableRemotely: () => true,
      },
    },
    { provide: MemoryStateService, useValue: memoryStateStub },
    {
      provide: MemoryRpcService,
      useValue: {
        stats: jest.fn(async () => ({
          core: 0,
          recall: 0,
          archival: 0,
          codeIndex: 0,
          lastCuratedAt: null,
        })),
        listCorpora: jest.fn(async () => ({ corpora: [] })),
      },
    },
    {
      provide: KnowledgeRpcService,
      useValue: {
        listBases: jest.fn(async () => ({ bases: [] })),
      },
    },
    { provide: SkillSynthesisStateService, useValue: skillStateStub },
    { provide: MODEL_REFRESH_CONTROL, useValue: modelRefreshStub },
    {
      provide: MemoryDiagnosticsRpcService,
      useValue: memoryDiagnosticsRpcStub(),
    },
  ];
}

/**
 * Most specs create the shell directly rather than through `THOTH_ROUTES`, so
 * it has no `:tab` child and shows the remembered tab. They still get the
 * webview's Router (`provideSurfaceRouterTesting`, which carries `/thoth/:tab`),
 * because the shell injects it and a tab click navigates.
 */
describe('ThothShellComponent', () => {
  let appState: AppStateStub;
  let activeTabSignal: ActiveTabSignal;
  let errorHandler: RecordingErrorHandler;

  beforeEach(async () => {
    errorHandler = new RecordingErrorHandler();
    activeTabSignal = signal<ThothActiveTabId>('memory');
    appState = makeAppStateStub(activeTabSignal);

    await TestBed.configureTestingModule({
      imports: [ThothShellComponent],
      providers: [
        ...electronShellProviders(errorHandler, appState),
        ...provideSurfaceRouterTesting(),
      ],
    }).compileComponents();
  });

  afterEach(() => {
    expect(errorHandler.errors).toEqual([]);
  });

  it('wires enter and leave classes on every case, with an initial-enter guard', () => {
    // jsdom has no getAnimations(): Angular does not run animate.* here. Check
    // the owning template contract alongside the DOM and direction tests.
    const source = readFileSync(
      join(__dirname, 'thoth-shell.component.ts'),
      'utf8',
    );
    const cases = [
      ...source.matchAll(
        /@case \('(memory|knowledge|skills|cron|gateway)'\) \{\s*<div([^>]*)>/g,
      ),
    ];
    expect(cases.map((match) => match[1])).toEqual([
      'memory',
      'knowledge',
      'skills',
      'cron',
      'gateway',
    ]);
    for (const match of cases) {
      if (match[1] === 'memory') {
        expect(match[2]).toContain(
          'ptah-motion-panel flex min-h-[34rem] flex-1 flex-col p-[var(--ptah-space-3)]',
        );
      } else if (match[1] === 'knowledge') {
        expect(match[2]).toContain(
          'ptah-motion-panel flex min-h-0 flex-1 flex-col p-[var(--ptah-space-3)]',
        );
      } else {
        expect(match[2]).toContain(
          'ptah-motion-panel px-3 py-6 sm:px-4 lg:py-8',
        );
      }
      expect(match[2]).toContain(
        "[animate.enter]=\"hasSwitchedTabs() ? 'ptah-motion-enter' : ''\"",
      );
      expect(match[2]).toContain('animate.leave="ptah-motion-leave"');
    }

    expect(source).toContain('class="min-w-0 flex-1 overflow-y-auto"');
    expect(source).not.toContain('[class.overflow-hidden]="isFullHeightTab()"');
  });

  it('renders five tabs by default with Knowledge directly under Memory and Memory active', () => {
    const fixture = TestBed.createComponent(ThothShellComponent);
    fixture.detectChanges();

    const tablist = fixture.nativeElement.querySelector(
      '[role="tablist"][aria-label="Thoth feature tabs"]',
    ) as HTMLElement;
    const tabs = tablist.querySelectorAll(
      ':scope > [role="tab"]',
    ) as NodeListOf<HTMLButtonElement>;
    expect(tabs.length).toBe(5);
    const labelOf = (t: HTMLElement) =>
      t.querySelector('[data-testid="thoth-tab-label"]')?.textContent?.trim();
    const labels = Array.from(tabs).map(labelOf);
    expect(labels).toEqual([
      'Memory',
      'Knowledge',
      'Skills',
      'Schedules',
      'Messaging',
    ]);

    const active = Array.from(tabs).find(
      (t) => t.getAttribute('aria-selected') === 'true',
    );
    expect(active ? labelOf(active) : undefined).toBe('Memory');
    expect(active?.className).toContain('surface-3');
    const host = fixture.nativeElement as HTMLElement;
    expect(
      host.querySelector('[data-testid="thoth-section-nav"]')?.className,
    ).toContain('surface-1');
    expect(host.firstElementChild?.className).toContain('bg-surface-0');
    const panelWrapper = host.querySelector<HTMLElement>(
      '[data-testid="thoth-section-panel"] > div',
    );
    expect(panelWrapper).not.toBeNull();
    expect(panelWrapper?.className).not.toMatch(/\bmax-w-/);
  });

  /**
   * TASK_2026_524 Batch 4e: the URL decides the tab. Mounted the way the app
   * mounts it — `THOTH_ROUTES` through `loadChildren` under `thoth` — with the
   * real `SurfaceRouterService`.
   */
  describe('tab from the route (THOTH_ROUTES)', () => {
    let harness: RouterTestingHarness;
    let router: Router;

    const tabButton = (tab: ThothActiveTabId): HTMLButtonElement => {
      const button =
        harness.routeNativeElement?.querySelector<HTMLButtonElement>(
          `[role="tab"][data-pillar="${tab}"]`,
        );
      if (!button) throw new Error(`no tab button for ${tab}`);
      return button;
    };

    /**
     * The next navigation that settles. Subscribe BEFORE the click that starts
     * it. `fixture.whenStable()` is not usable here: with the real tab bodies
     * mounted the zone never reports stable, so it would wait for ever.
     */
    const nextNavigationEnd = (): Promise<NavigationEnd> =>
      firstValueFrom(
        router.events.pipe(
          filter(
            (event): event is NavigationEnd => event instanceof NavigationEnd,
          ),
        ),
      );

    /** The shell the primary outlet is showing right now. */
    const outletShell = (): ThothShellComponent =>
      TestBed.inject(ChildrenOutletContexts).getContext(PRIMARY_OUTLET)?.outlet
        ?.component as ThothShellComponent;

    beforeEach(async () => {
      TestBed.resetTestingModule();
      activeTabSignal = signal<ThothActiveTabId>('memory');
      appState = makeAppStateStub(activeTabSignal);
      TestBed.configureTestingModule({
        providers: [
          ...electronShellProviders(errorHandler, appState),
          provideLocationMocks(),
          provideRouter([{ path: 'thoth', loadChildren: () => THOTH_ROUTES }]),
        ],
      });
      harness = await RouterTestingHarness.create();
      router = TestBed.inject(Router);
    });

    it('selectTab navigates to /thoth/<tab>; the tab and its memory follow only once it settles', async () => {
      const shell = await harness.navigateByUrl(
        '/thoth/memory',
        ThothShellComponent,
      );
      appState.setThothActiveTab.mockClear();
      // `provideLocationMocks()` binds `Location` to `SpyLocation`, which logs
      // a push as the URL and a replace as `replace: <url>`.
      const location = TestBed.inject(Location) as SpyLocation;
      const changesBefore = location.urlChanges.length;
      const settled = nextNavigationEnd();

      tabButton('skills').click();

      // Nothing moves ahead of the navigation (TASK_2026_317 rule).
      expect(shell.activeTab()).toBe('memory');
      expect(appState.setThothActiveTab).not.toHaveBeenCalled();

      await settled;
      harness.detectChanges();

      expect(router.url).toBe('/thoth/skills');
      expect(shell.activeTab()).toBe('skills');
      expect(appState.setThothActiveTab).toHaveBeenCalledWith('skills');
      expect(tabButton('skills').getAttribute('aria-selected')).toBe('true');
      // A tab switch reuses the shell (Preserve list P6e).
      expect(outletShell()).toBe(shell);
      // D6: the tab switch replaced the URL, so Back leaves Thoth rather than
      // returning to /thoth/memory.
      expect(location.urlChanges.slice(changesBefore)).toEqual([
        'replace: /thoth/skills',
      ]);
    });

    it('stages every tab body and follows rail order in both directions', async () => {
      await harness.navigateByUrl('/thoth/memory', ThothShellComponent);

      const stage = (): HTMLElement => {
        const element =
          harness.routeNativeElement?.querySelector<HTMLElement>(
            '[ptahMotionStage]',
          );
        if (!element) throw new Error('Thoth motion stage was not rendered');
        return element;
      };
      const expectPanel = (tab: ThothActiveTabId): void => {
        const panels = stage().querySelectorAll<HTMLElement>(
          ':scope > .ptah-motion-panel',
        );
        expect(panels).toHaveLength(1);
        const panel = panels[0];
        const section = harness.routeNativeElement?.querySelector<HTMLElement>(
          '[data-testid="thoth-section-panel"]',
        );
        if (tab === 'memory') {
          expect(panel.classList.contains('flex')).toBe(true);
          expect(panel.classList.contains('min-h-[34rem]')).toBe(true);
          expect(section?.classList.contains('overflow-hidden')).toBe(false);
          expect(section?.classList.contains('overflow-y-auto')).toBe(true);
        } else if (tab === 'knowledge') {
          expect(panel.classList.contains('flex')).toBe(true);
          expect(panel.classList.contains('min-h-0')).toBe(true);
          expect(section?.classList.contains('overflow-hidden')).toBe(false);
          expect(section?.classList.contains('overflow-y-auto')).toBe(true);
        } else {
          expect(panel.classList.contains('px-3')).toBe(true);
          expect(panel.classList.contains('py-6')).toBe(true);
          expect(section?.classList.contains('overflow-y-auto')).toBe(true);
        }
        const expectedSelector: Record<ThothActiveTabId, string> = {
          memory: 'ptah-memory-curator-tab',
          knowledge: 'ptah-knowledge-page',
          skills: 'ptah-skill-synthesis-tab',
          cron: 'ptah-cron-scheduler-tab',
          gateway: 'ptah-messaging-gateway-tab',
        };
        expect(panel?.querySelector(expectedSelector[tab])).not.toBeNull();
      };

      expect(stage().classList.contains('ptah-motion-stage')).toBe(true);
      expect(stage().classList.contains('px-3')).toBe(false);
      expect(stage().getAttribute('data-motion-dir')).toBe('forward');
      expect(outletShell().hasSwitchedTabs()).toBe(false);
      expectPanel('memory');

      for (const [tab, direction] of [
        ['knowledge', 'forward'],
        ['cron', 'forward'],
        ['skills', 'back'],
        ['gateway', 'forward'],
      ] as const) {
        const settled = nextNavigationEnd();
        tabButton(tab).click();
        await settled;
        harness.detectChanges();
        expect(stage().getAttribute('data-motion-dir')).toBe(direction);
        expect(outletShell().hasSwitchedTabs()).toBe(true);
        expectPanel(tab);
      }
    });

    it('writes direction before the old panel is removed in either direction', async () => {
      await harness.navigateByUrl('/thoth/cron', ThothShellComponent);
      const stage =
        harness.routeNativeElement?.querySelector<HTMLElement>(
          '[ptahMotionStage]',
        );
      if (!stage) throw new Error('Thoth motion stage was not rendered');

      for (const [tab, direction] of [
        ['skills', 'back'],
        ['gateway', 'forward'],
      ] as const) {
        const oldPanel = stage.querySelector(':scope > .ptah-motion-panel');
        if (!oldPanel) throw new Error('old Thoth panel was not rendered');
        const observer = new MutationObserver(() => undefined);
        const settled = nextNavigationEnd();
        tabButton(tab).click();
        await settled;
        observer.observe(stage, {
          attributes: true,
          attributeFilter: ['data-motion-dir'],
          childList: true,
        });
        harness.detectChanges();
        const records = observer.takeRecords();
        observer.disconnect();

        const directionWrite = records.findIndex(
          (record) => record.type === 'attributes',
        );
        const oldRemoval = records.findIndex(
          (record) =>
            record.type === 'childList' &&
            Array.from(record.removedNodes).includes(oldPanel),
        );
        expect(directionWrite).toBeGreaterThanOrEqual(0);
        expect(oldRemoval).toBeGreaterThan(directionWrite);
        expect(stage.getAttribute('data-motion-dir')).toBe(direction);
        expect(
          stage.querySelectorAll(':scope > .ptah-motion-panel'),
        ).toHaveLength(1);
      }
    });

    it('ends a rapid memory-to-gateway-to-skills switch on one backward panel', async () => {
      await harness.navigateByUrl('/thoth/memory', ThothShellComponent);
      const stage =
        harness.routeNativeElement?.querySelector<HTMLElement>(
          '[ptahMotionStage]',
        );
      if (!stage) throw new Error('Thoth motion stage was not rendered');

      for (const tab of ['gateway', 'skills'] as const) {
        const settled = nextNavigationEnd();
        tabButton(tab).click();
        await settled;
        harness.detectChanges();
      }
      expect(stage.getAttribute('data-motion-dir')).toBe('back');
      const panels = stage.querySelectorAll(':scope > .ptah-motion-panel');
      expect(panels).toHaveLength(1);
      expect(
        panels[0].querySelector('ptah-skill-synthesis-tab'),
      ).not.toBeNull();
    });

    it('writes no memory for a navigation that never settles', async () => {
      await harness.navigateByUrl('/thoth/memory', ThothShellComponent);
      appState.setThothActiveTab.mockClear();

      // The second click supersedes the first navigation before it lands, so
      // the first NavigationEnd to arrive is the second click's.
      const settled = nextNavigationEnd();
      tabButton('skills').click();
      tabButton('cron').click();
      expect((await settled).urlAfterRedirects).toBe('/thoth/cron');

      expect(router.url).toBe('/thoth/cron');
      expect(appState.setThothActiveTab.mock.calls).toEqual([['cron']]);
    });

    it('keeps the seeded tab when a remount finds it already remembered', async () => {
      const first = await harness.navigateByUrl(
        '/thoth/cron',
        ThothShellComponent,
      );
      appState.setThothActiveTab.mockClear();

      TestBed.inject(SurfaceRouterService).remountActiveSurface();

      const remounted = outletShell();
      expect(remounted).toBeInstanceOf(ThothShellComponent);
      expect(remounted).not.toBe(first);
      // Synchronous: no NavigationEnd follows a remount.
      expect(remounted.activeTab()).toBe('cron');
      expect(appState.setThothActiveTab).not.toHaveBeenCalled();
      expect(router.url).toBe('/thoth/cron');
    });

    it("moves a remount to the incoming workspace's remembered tab and replaces the URL", async () => {
      await harness.navigateByUrl('/thoth/skills', ThothShellComponent);
      // The workspace switched to remembers another tab.
      activeTabSignal.set('cron');
      appState.setThothActiveTab.mockClear();
      const location = TestBed.inject(Location) as SpyLocation;
      const changesBefore = location.urlChanges.length;
      const settled = nextNavigationEnd();

      TestBed.inject(SurfaceRouterService).remountActiveSurface();

      const remounted = outletShell();
      // The outgoing workspace's tab is never shown or written.
      expect(remounted.activeTab()).toBe('cron');
      expect(appState.setThothActiveTab).not.toHaveBeenCalledWith('skills');

      await settled;
      expect(router.url).toBe('/thoth/cron');
      expect(remounted.activeTab()).toBe('cron');
      expect(appState.setThothActiveTab).not.toHaveBeenCalledWith('skills');
      expect(location.urlChanges.slice(changesBefore)).toEqual([
        'replace: /thoth/cron',
      ]);
    });

    it('replaces URL on view change and remembers last view per tab across tab switches', async () => {
      await harness.navigateByUrl('/thoth/memory/graph', ThothShellComponent);
      const location = TestBed.inject(Location) as SpyLocation;
      const changesBefore = location.urlChanges.length;

      const timelineTab =
        harness.routeNativeElement?.querySelector<HTMLButtonElement>(
          'ptah-memory-curator-tab [data-tab-id="timeline"]',
        );
      expect(timelineTab).not.toBeNull();
      const settledView = nextNavigationEnd();
      timelineTab?.click();
      await settledView;
      harness.detectChanges();

      expect(router.url).toBe('/thoth/memory/timeline');
      expect(location.urlChanges.slice(changesBefore)).toEqual([
        'replace: /thoth/memory/timeline',
      ]);

      const toSkills = nextNavigationEnd();
      tabButton('skills').click();
      await toSkills;
      harness.detectChanges();
      expect(router.url).toBe('/thoth/skills');

      const backToMemory = nextNavigationEnd();
      tabButton('memory').click();
      await backToMemory;
      harness.detectChanges();
      expect(router.url).toBe('/thoth/memory/timeline');
    });

    it('writes view memory only on NavigationEnd (cancelled view change writes nothing)', async () => {
      await harness.navigateByUrl('/thoth/memory/graph', ThothShellComponent);
      const viewMemory = TestBed.inject(ThothViewMemoryService);
      expect(viewMemory.viewsFor(null)).toEqual({ memory: 'graph' });

      // Start switching to timeline, then immediately supersede with skills
      // before the first navigation settles.
      const timelineTab =
        harness.routeNativeElement?.querySelector<HTMLButtonElement>(
          'ptah-memory-curator-tab [data-tab-id="timeline"]',
        );
      expect(timelineTab).not.toBeNull();
      const settled = nextNavigationEnd();
      timelineTab?.click();
      tabButton('skills').click();
      expect((await settled).urlAfterRedirects).toBe('/thoth/skills');

      expect(viewMemory.viewsFor(null).memory).toBe('graph');
    });

    it.each([{ remount: false }, { remount: true }])(
      'does not record a pending view change under a workspace that became active meanwhile (remount: $remount)',
      async ({ remount }) => {
        const wsInfo = appState.workspaceInfo as unknown as ReturnType<
          typeof signal<{ name: string; path: string; type: string } | null>
        >;
        wsInfo.set({ name: 'a', path: '/ws-a', type: 'workspace' });
        const viewMemory = TestBed.inject(ThothViewMemoryService);
        await harness.navigateByUrl('/thoth/memory/graph', ThothShellComponent);
        viewMemory.record('/ws-b', 'memory', 'list');

        const settled = nextNavigationEnd();
        harness.routeNativeElement
          ?.querySelector<HTMLButtonElement>(
            'ptah-memory-curator-tab [data-tab-id="timeline"]',
          )
          ?.click();
        expect(router.currentNavigation()).not.toBeNull();
        wsInfo.set({ name: 'b', path: '/ws-b', type: 'workspace' });
        if (remount)
          TestBed.inject(SurfaceRouterService).remountActiveSurface();
        expect((await settled).urlAfterRedirects).toBe(
          '/thoth/memory/timeline',
        );

        expect(viewMemory.viewsFor('/ws-b').memory).toBe('list');
        expect(viewMemory.viewsFor('/ws-a').memory).toBe('graph');

        // The next view change in the new workspace is recorded again.
        const next = nextNavigationEnd();
        void router.navigateByUrl('/thoth/memory/graph');
        await next;
        expect(viewMemory.viewsFor('/ws-b').memory).toBe('graph');
      },
    );

    it('partitions view memory by workspace and replaces URL on same-tab Memory remount', async () => {
      const wsInfo = appState.workspaceInfo as unknown as ReturnType<
        typeof signal<{ name: string; path: string; type: string } | null>
      >;
      wsInfo.set({ name: 'a', path: '/ws-a', type: 'workspace' });
      const viewMemory = TestBed.inject(ThothViewMemoryService);
      viewMemory.record('/ws-b', 'memory', 'timeline');

      await harness.navigateByUrl('/thoth/memory/list', ThothShellComponent);
      expect(viewMemory.viewsFor('/ws-a').memory).toBe('list');
      expect(viewMemory.viewsFor('/ws-b').memory).toBe('timeline');

      // Switch to workspace B (also on 'memory' tab): must NOT import A's 'list'.
      wsInfo.set({ name: 'b', path: '/ws-b', type: 'workspace' });
      const location = TestBed.inject(Location) as SpyLocation;
      const changesBefore = location.urlChanges.length;
      const settled = nextNavigationEnd();

      TestBed.inject(SurfaceRouterService).remountActiveSurface();
      const remounted = outletShell();
      expect(remounted['memoryView']()).toBe('timeline');

      await settled;
      expect(router.url).toBe('/thoth/memory/timeline');
      expect(location.urlChanges.slice(changesBefore)).toEqual([
        'replace: /thoth/memory/timeline',
      ]);
      expect(viewMemory.viewsFor('/ws-a').memory).toBe('list');
      expect(viewMemory.viewsFor('/ws-b').memory).toBe('timeline');

      // Switch to a fresh workspace C on 'memory' (no stored view): replaces /thoth/memory/timeline -> /thoth/memory (graph).
      wsInfo.set({ name: 'c', path: '/ws-c', type: 'workspace' });
      const settledC = nextNavigationEnd();
      TestBed.inject(SurfaceRouterService).remountActiveSurface();
      const remountedC = outletShell();
      expect(remountedC['memoryView']()).toBe('graph');

      await settledC;
      expect(router.url).toBe('/thoth/memory');
      expect(viewMemory.viewsFor('/ws-c')).toEqual({});
    });

    it('restores both tab and view on remount when incoming workspace remembers another tab', async () => {
      const wsInfo = appState.workspaceInfo as unknown as ReturnType<
        typeof signal<{ name: string; path: string; type: string } | null>
      >;
      wsInfo.set({ name: 'a', path: '/ws-a', type: 'workspace' });
      const viewMemory = TestBed.inject(ThothViewMemoryService);
      viewMemory.record('/ws-b', 'knowledge', 'library');

      await harness.navigateByUrl('/thoth/memory/list', ThothShellComponent);

      wsInfo.set({ name: 'b', path: '/ws-b', type: 'workspace' });
      activeTabSignal.set('knowledge');
      const settled = nextNavigationEnd();

      TestBed.inject(SurfaceRouterService).remountActiveSurface();
      const remounted = outletShell();
      expect(remounted.activeTab()).toBe('knowledge');
      expect(remounted['knowledgeView']()).toBe('library');

      await settled;
      expect(router.url).toBe('/thoth/knowledge/library');
    });

    it('updates the sidebar Knowledge boards tile when KnowledgePage emits boardsStateChange', async () => {
      const shell = await harness.navigateByUrl(
        '/thoth/knowledge/boards',
        ThothShellComponent,
      );
      harness.detectChanges();

      const knowledgeDe = harness.fixture.debugElement.query(
        (de) => de.name === 'ptah-knowledge-page',
      );
      expect(knowledgeDe).not.toBeNull();

      knowledgeDe.triggerEventHandler('boardsStateChange', {
        count: 7,
        error: false,
      });
      harness.detectChanges();

      const knowledgeCard = harness.routeNativeElement?.querySelector(
        '[data-pillar="knowledge"] [data-testid="dashboard-status-card-value"]',
      );
      expect(knowledgeCard?.textContent?.trim()).toBe('7');

      knowledgeDe.triggerEventHandler('boardsStateChange', {
        count: null,
        error: true,
      });
      harness.detectChanges();

      expect(shell['pillars']().knowledge.available).toBe(false);
      expect(shell['pillars']().knowledge.desc).toBe('Unavailable');

      // A late result that names another workspace does not change the tile.
      knowledgeDe.triggerEventHandler('boardsStateChange', {
        count: 9,
        error: false,
        workspaceRoot: '/another-workspace',
      });
      harness.detectChanges();
      expect(shell['pillars']().knowledge.available).toBe(false);
    });

    it('restores legacy remembered Memory views on remount and respects explicit Graph', async () => {
      const wsInfo = appState.workspaceInfo as unknown as ReturnType<
        typeof signal<{ name: string; path: string; type: string } | null>
      >;
      const viewMemory = TestBed.inject(ThothViewMemoryService);
      viewMemory.record('/ws-boards', 'memory', 'boards');
      viewMemory.record('/ws-library', 'memory', 'library');

      await harness.navigateByUrl('/thoth/memory/graph', ThothShellComponent);

      wsInfo.set({ name: 'boards', path: '/ws-boards', type: 'workspace' });
      const settledBoards = nextNavigationEnd();
      TestBed.inject(SurfaceRouterService).remountActiveSurface();
      const remountedBoards = outletShell();
      expect(remountedBoards.activeTab()).toBe('knowledge');
      expect(remountedBoards['knowledgeView']()).toBe('boards');
      await settledBoards;
      expect(router.url).toBe('/thoth/knowledge/boards');

      wsInfo.set({ name: 'library', path: '/ws-library', type: 'workspace' });
      activeTabSignal.set('memory');
      const settledLibrary = nextNavigationEnd();
      TestBed.inject(SurfaceRouterService).remountActiveSurface();
      const remountedLibrary = outletShell();
      expect(remountedLibrary.activeTab()).toBe('knowledge');
      expect(remountedLibrary['knowledgeView']()).toBe('library');
      await settledLibrary;
      expect(router.url).toBe('/thoth/knowledge/library');
    });

    it('keeps settled panel and rolls back tab focus when view navigation is canceled', async () => {
      const shell = await harness.navigateByUrl(
        '/thoth/memory/graph',
        ThothShellComponent,
      );
      harness.detectChanges();

      const surfaceRouter = TestBed.inject(SurfaceRouterService);
      const navSpy = jest
        .spyOn(surfaceRouter, 'navigateToSurface')
        .mockResolvedValueOnce('cancelled');

      const graphTab =
        harness.routeNativeElement?.querySelector<HTMLButtonElement>(
          'ptah-memory-curator-tab [data-tab-id="graph"]',
        );
      const timelineTab =
        harness.routeNativeElement?.querySelector<HTMLButtonElement>(
          'ptah-memory-curator-tab [data-tab-id="timeline"]',
        );
      expect(graphTab).not.toBeNull();
      expect(timelineTab).not.toBeNull();

      timelineTab?.focus();
      timelineTab?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      harness.detectChanges();

      expect(navSpy).toHaveBeenCalledWith('thoth', ['memory', 'timeline'], {
        replaceUrl: true,
      });
      expect(router.url).toBe('/thoth/memory/graph');
      expect(shell['memoryView']()).toBe('graph');
      expect(
        harness.routeNativeElement?.querySelector('ptah-timeline-view'),
      ).toBeNull();
      expect(graphTab?.getAttribute('aria-selected')).toBe('true');
      expect(timelineTab?.getAttribute('aria-selected')).toBe('false');
      expect(document.activeElement).toBe(graphTab);

      // Keyboard navigation in routed mode also leaves selection and focus on Graph when canceled.
      navSpy.mockResolvedValueOnce('cancelled');
      graphTab?.focus();
      graphTab?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      harness.detectChanges();

      expect(router.url).toBe('/thoth/memory/graph');
      expect(shell['memoryView']()).toBe('graph');
      expect(document.activeElement).toBe(graphTab);
    });

    it('gives phone Thoth tabs a 44 px touch height and takes the space back from the title row', async () => {
      await harness.navigateByUrl('/thoth/memory', ThothShellComponent);
      harness.detectChanges();
      const root = harness.routeNativeElement as HTMLElement;
      const buttons = Array.from(
        root.querySelectorAll<HTMLElement>(
          '[data-testid="dashboard-status-card"]',
        ),
      );
      expect(buttons.length).toBeGreaterThan(0);
      for (const button of buttons) {
        expect(button.classList).toContain('max-sm:h-11');
        expect(button.classList).not.toContain('max-sm:h-9');
      }
      // 48 px row leaves room for the focus ring around the 44 px buttons.
      expect(
        root.querySelector('[role="tablist"][aria-label="Thoth feature tabs"]')
          ?.classList,
      ).toContain('max-sm:h-12');
      const titleRow = root.querySelector<HTMLElement>(
        '[data-testid="thoth-shell-title-row"]',
      );
      expect(titleRow?.classList).toContain('max-sm:h-8');
      expect(titleRow?.classList).not.toContain('max-sm:h-10');
    });

    it('migrates a legacy Memory Library restore once so clicking Memory opens Memory (including bare URL, remote fallback, and explicit Graph)', async () => {
      const viewMemory = TestBed.inject(ThothViewMemoryService);
      viewMemory.record(null, 'memory', 'library');
      activeTabSignal.set('memory');

      // 1. Bare /thoth restore lands on /thoth/knowledge/library and clears obsolete memory entry.
      await harness.navigateByUrl('/thoth', ThothShellComponent);
      expect(router.url).toBe('/thoth/knowledge/library');
      expect(viewMemory.viewsFor(null)).toEqual({ knowledge: 'library' });

      // Clicking Memory now opens /thoth/memory (Graph) instead of bouncing back to Knowledge.
      const toMemory = nextNavigationEnd();
      tabButton('memory').click();
      await toMemory;
      expect(router.url).toBe('/thoth/memory');

      // 2. Direct bare /thoth/memory URL with legacy memory:library also migrates once.
      // Leave /thoth/memory first: the router ignores a same-URL navigation.
      await harness.navigateByUrl('/thoth/skills', ThothShellComponent);
      viewMemory.record(null, 'memory', 'library');
      await harness.navigateByUrl('/thoth/memory', ThothShellComponent);
      expect(router.url).toBe('/thoth/knowledge/library');
      expect(viewMemory.viewsFor(null).memory).toBeUndefined();

      const toMemoryAgain = nextNavigationEnd();
      tabButton('memory').click();
      await toMemoryAgain;
      expect(router.url).toBe('/thoth/memory');

      // 3. Remote fallback: legacy memory:library settles on /thoth/knowledge/boards and clears memory:library.
      const vscode = TestBed.inject(VSCodeService) as {
        isRemoteClient: boolean;
      };
      vscode.isRemoteClient = true;
      await harness.navigateByUrl('/thoth/skills', ThothShellComponent);
      viewMemory.record(null, 'memory', 'library');
      await harness.navigateByUrl('/thoth/memory', ThothShellComponent);
      expect(router.url).toBe('/thoth/knowledge/boards');
      expect(viewMemory.viewsFor(null).memory).toBeUndefined();

      const toMemoryRemote = nextNavigationEnd();
      tabButton('memory').click();
      await toMemoryRemote;
      expect(router.url).toBe('/thoth/memory');

      // 4. Explicit /thoth/memory/graph wins over legacy remembered memory:library.
      vscode.isRemoteClient = false;
      viewMemory.record(null, 'memory', 'library');
      const explicitShell = await harness.navigateByUrl(
        '/thoth/memory/graph',
        ThothShellComponent,
      );
      expect(router.url).toBe('/thoth/memory/graph');
      expect(explicitShell['memoryView']()).toBe('graph');
      expect(viewMemory.viewsFor(null).memory).toBe('graph');
    });
  });

  it('uses the body text token on desktop subtitle and Paused badge in a paused desktop fixture', async () => {
    TestBed.resetTestingModule();
    activeTabSignal = signal<ThothActiveTabId>('memory');
    const appState = makeAppStateStub(activeTabSignal);

    TestBed.configureTestingModule({
      imports: [ThothShellComponent],
      providers: [
        ...electronShellProviders(errorHandler, appState),
        ...provideSurfaceRouterTesting(),
        {
          provide: MemoryDiagnosticsRpcService,
          useValue: memoryDiagnosticsRpcStub(false),
        },
        {
          provide: ClaudeRpcService,
          useValue: {
            call: jest.fn(async () => ({
              isSuccess: () => true,
              data: { success: true, value: true },
            })),
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(ThothShellComponent);
    fixture.detectChanges();

    await TestBed.inject(ThothStatusService).refresh();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const subtitle = root.querySelector<HTMLElement>(
      '[data-testid="thoth-shell-subtitle"]',
    );
    expect(subtitle).not.toBeNull();
    expect(subtitle?.classList).toContain(
      'text-[length:var(--ptah-text-body-size)]',
    );
    expect(subtitle?.classList).toContain(
      'leading-[var(--ptah-text-body-leading)]',
    );
    expect(subtitle?.classList).not.toContain('text-[11px]');

    const pausedBadge = root.querySelector<HTMLElement>(
      '[data-testid="thoth-tab-paused"]',
    );
    expect(pausedBadge).not.toBeNull();
    expect(pausedBadge?.classList).toContain(
      '!text-[length:var(--ptah-text-body-size)]',
    );
    expect(pausedBadge?.classList).toContain(
      '!leading-[var(--ptah-text-body-leading)]',
    );
    expect(pausedBadge?.classList).not.toContain('text-xs');
  });

  it('shows desktop-only placeholder for gateway tab when not on Electron', () => {
    TestBed.resetTestingModule();
    activeTabSignal = signal<ThothActiveTabId>('gateway');

    TestBed.configureTestingModule({
      imports: [ThothShellComponent],
      providers: [
        { provide: ErrorHandler, useValue: errorHandler },
        ...provideSurfaceRouterTesting(),
        {
          provide: AppStateManager,
          useValue: makeAppStateStub(activeTabSignal),
        },
        {
          provide: VSCodeService,
          useValue: {
            config: signal({ isElectron: false }),
            isAvailableRemotely: () => true,
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(ThothShellComponent);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('PtahCode desktop');
  });

  it('shows desktop-only placeholder for memory tab when not on Electron', () => {
    TestBed.resetTestingModule();
    activeTabSignal = signal<ThothActiveTabId>('memory');

    TestBed.configureTestingModule({
      imports: [ThothShellComponent],
      providers: [
        { provide: ErrorHandler, useValue: errorHandler },
        ...provideSurfaceRouterTesting(),
        {
          provide: AppStateManager,
          useValue: makeAppStateStub(activeTabSignal),
        },
        {
          provide: VSCodeService,
          useValue: {
            config: signal({ isElectron: false }),
            isAvailableRemotely: () => true,
          },
        },
        { provide: MemoryStateService, useValue: memoryStateStub },
      ],
    });

    const fixture = TestBed.createComponent(ThothShellComponent);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('PtahCode desktop');

    // Confirm the live memory UI is not rendered.
    const search = (fixture.nativeElement as HTMLElement).querySelector(
      'input[type="search"]',
    );
    expect(search).toBeNull();
  });

  it('shows desktop-only placeholder for skills tab when not on Electron', () => {
    TestBed.resetTestingModule();
    activeTabSignal = signal<ThothActiveTabId>('skills');

    TestBed.configureTestingModule({
      imports: [ThothShellComponent],
      providers: [
        { provide: ErrorHandler, useValue: errorHandler },
        ...provideSurfaceRouterTesting(),
        {
          provide: AppStateManager,
          useValue: makeAppStateStub(activeTabSignal),
        },
        {
          provide: VSCodeService,
          useValue: {
            config: signal({ isElectron: false }),
            isAvailableRemotely: () => true,
          },
        },
        { provide: SkillSynthesisStateService, useValue: skillStateStub },
        { provide: MODEL_REFRESH_CONTROL, useValue: modelRefreshStub },
      ],
    });

    const fixture = TestBed.createComponent(ThothShellComponent);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('PtahCode desktop');

    expect(text).toContain('Skills Library');
  });

  /**
   * Acceptance: the sidebar tiles reload on a tab switch and on a workspace
   * switch, and the Skills tile reflects telemetry for the current workspace.
   * Runs the REAL ThothStatusService; only the RPC services are stubbed.
   */
  describe('tile refresh (real ThothStatusService)', () => {
    interface FakeSkillsBackend {
      root: string | null;
    }

    let backend: FakeSkillsBackend;
    let workspaceInfo: ReturnType<typeof signal<{ path: string } | null>>;
    let listCandidates: jest.Mock;
    let getSettings: jest.MockedFunction<() => Promise<{ enabled: boolean }>>;
    let settingsGet: jest.MockedFunction<
      (
        method: string,
        params: { key: string },
      ) => Promise<{
        isSuccess: () => boolean;
        data: { success: boolean; value: boolean };
      }>
    >;
    let telemetryByRoot: Record<string, boolean>;
    let memoryDiagnosticsRpc: ReturnType<typeof memoryDiagnosticsRpcStub>;

    const telemetryReads = () =>
      settingsGet.mock.calls.filter(
        ([method, params]) =>
          method === 'settings:get' &&
          params.key === 'skills.telemetry.enabled',
      );

    const flushAsync = (): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, 0));

    const skillsTileValue = (el: HTMLElement): string | undefined =>
      el
        .querySelector(
          '[data-pillar="skills"] [data-testid="dashboard-status-card-value"]',
        )
        ?.textContent?.trim();

    beforeEach(() => {
      TestBed.resetTestingModule();
      activeTabSignal = signal<ThothActiveTabId>('memory');
      workspaceInfo = signal<{ path: string } | null>({ path: '/ws-a' });
      backend = {
        root: '/ws-a',
      };
      telemetryByRoot = { '/ws-a': true, '/ws-b': true };

      listCandidates = jest.fn(async () => []);

      getSettings = jest.fn(async () => ({ enabled: true }));
      settingsGet = jest.fn(
        async (_method: string, params: { key: string }) => ({
          isSuccess: () => true,
          data: {
            success: true,
            value:
              params.key === 'skills.telemetry.enabled'
                ? (telemetryByRoot[backend.root ?? ''] ?? false)
                : params.key === 'skillSynthesis.enabled'
                  ? (await getSettings()).enabled
                  : true,
          },
        }),
      );
      memoryDiagnosticsRpc = memoryDiagnosticsRpcStub();

      TestBed.configureTestingModule({
        imports: [ThothShellComponent],
        providers: [
          { provide: ErrorHandler, useValue: errorHandler },
          ...provideSurfaceRouterTesting(),
          {
            provide: MemoryDiagnosticsRpcService,
            useValue: memoryDiagnosticsRpc,
          },
          {
            provide: AppStateManager,
            useValue: {
              ...makeAppStateStub(activeTabSignal),
              workspaceInfo: workspaceInfo.asReadonly(),
            },
          },
          {
            provide: VSCodeService,
            useValue: {
              config: signal({ isElectron: true }),
              isRemoteClient: false,
              isAvailableRemotely: () => true,
            },
          },
          { provide: MemoryStateService, useValue: memoryStateStub },
          { provide: SkillSynthesisStateService, useValue: skillStateStub },
          { provide: MODEL_REFRESH_CONTROL, useValue: modelRefreshStub },
          {
            provide: MemoryRpcService,
            useValue: {
              stats: jest.fn(async () => ({
                core: 0,
                recall: 0,
                archival: 0,
                codeIndex: 0,
                lastCuratedAt: null,
              })),
              listCorpora: jest.fn(async () => ({ corpora: [] })),
            },
          },
          {
            provide: KnowledgeRpcService,
            useValue: {
              listBases: jest.fn(async () => ({ bases: [] })),
            },
          },
          {
            provide: SkillSynthesisRpcService,
            useValue: { listCandidates, getSettings },
          },
          {
            provide: ClaudeRpcService,
            useValue: { call: settingsGet },
          },
          {
            provide: CronRpcService,
            useValue: { list: jest.fn(async () => ({ jobs: [] })) },
          },
          {
            provide: GatewayRpcService,
            useValue: {
              status: jest.fn(async () => ({ enabled: false, adapters: [] })),
              listBindings: jest.fn(async () => ({ bindings: [] })),
            },
          },
        ],
      });
    });

    it('reloads on tab switch, then on workspace switch, scoped to the workspace', async () => {
      const fixture = TestBed.createComponent(ThothShellComponent);
      const el = fixture.nativeElement as HTMLElement;
      fixture.detectChanges();
      await flushAsync();
      fixture.detectChanges();
      expect(skillsTileValue(el)).toBe('On');
      expect(telemetryReads()).toHaveLength(1);

      // Telemetry changes while the user sits on Memory.
      telemetryByRoot['/ws-a'] = false;

      const cronTab = el.querySelector<HTMLButtonElement>(
        '[role="tablist"][aria-label="Thoth feature tabs"] > [role="tab"][data-pillar="cron"]',
      );
      cronTab?.click(); // Schedules
      fixture.detectChanges();
      await flushAsync();
      fixture.detectChanges();
      // The click navigates; the tile reload does not wait for it.
      expect(TestBed.inject(Router).url).toBe('/thoth/cron');
      expect(skillsTileValue(el)).toBe('Off');
      expect(telemetryReads()).toHaveLength(2);

      // Workspace switch: the backend root moves first, then the webview's.
      backend.root = '/ws-b';
      workspaceInfo.set({ path: '/ws-b' });
      TestBed.tick();
      await flushAsync();
      fixture.detectChanges();
      expect(skillsTileValue(el)).toBe('On');

      expect(telemetryReads()).toHaveLength(3);
      for (const [method, params] of telemetryReads()) {
        expect(method).toBe('settings:get');
        expect(params).toEqual({ key: 'skills.telemetry.enabled' });
      }
      expect(listCandidates).not.toHaveBeenCalled();
    });

    it('does not refetch when the active tab is clicked again', async () => {
      const fixture = TestBed.createComponent(ThothShellComponent);
      const el = fixture.nativeElement as HTMLElement;
      fixture.detectChanges();
      await flushAsync();
      expect(telemetryReads()).toHaveLength(1);

      const tabs = el.querySelectorAll<HTMLButtonElement>(
        '[role="tablist"][aria-label="Thoth feature tabs"] > [role="tab"]',
      );
      tabs[0].click(); // Memory, already active
      fixture.detectChanges();
      await flushAsync();

      expect(telemetryReads()).toHaveLength(1);
    });

    describe('"Paused" badges', () => {
      const pausedBadge = (el: HTMLElement, pillar: string): Element | null =>
        el.querySelector(
          `[data-pillar="${pillar}"] [data-testid="thoth-tab-paused"]`,
        );

      it('shows a Paused badge on the Memory tile only while Memory is paused', async () => {
        memoryDiagnosticsRpc.getTriggers.mockResolvedValue({
          triggers: {},
          enabled: false,
        });
        const fixture = TestBed.createComponent(ThothShellComponent);
        const el = fixture.nativeElement as HTMLElement;
        fixture.detectChanges();
        await flushAsync();
        fixture.detectChanges();

        expect(pausedBadge(el, 'memory')?.textContent?.trim()).toBe('Paused');
        // Body text token (--ptah-text-body-size) on Paused badge and desktop subtitle.
        expect(pausedBadge(el, 'memory')?.getAttribute('data-size')).toBe('sm');
        expect(pausedBadge(el, 'memory')?.classList).toContain(
          '!text-[length:var(--ptah-text-body-size)]',
        );
        expect(pausedBadge(el, 'memory')?.classList).toContain(
          '!leading-[var(--ptah-text-body-leading)]',
        );
        expect(pausedBadge(el, 'memory')?.classList).not.toContain('text-xs');
        expect(pausedBadge(el, 'skills')).toBeNull();
        // The tab's accessible name carries the state too.
        expect(
          el.querySelector('[data-pillar="memory"]')?.textContent,
        ).toContain('Paused');
      });

      it('re-reads the pause flags when a tab reports its switch flipped', async () => {
        const fixture = TestBed.createComponent(ThothShellComponent);
        const el = fixture.nativeElement as HTMLElement;
        fixture.detectChanges();
        await flushAsync();
        fixture.detectChanges();
        expect(pausedBadge(el, 'skills')).toBeNull();
        getSettings.mockResolvedValue({ enabled: false });
        activeTabSignal.set('skills');
        fixture.detectChanges();
        const tab = fixture.debugElement.query(
          (de) => de.name === 'ptah-skill-synthesis-tab',
        );
        tab.triggerEventHandler('pausedChange', true);
        await flushAsync();
        fixture.detectChanges();

        expect(pausedBadge(el, 'skills')?.textContent?.trim()).toBe('Paused');
        // Only the flags were re-read; candidate fetching remains retired.
        expect(listCandidates).not.toHaveBeenCalled();
      });

      it('re-reads the pause flags when the window regains focus, and stops after destroy', async () => {
        const fixture = TestBed.createComponent(ThothShellComponent);
        const el = fixture.nativeElement as HTMLElement;
        fixture.detectChanges();
        await flushAsync();
        fixture.detectChanges();
        expect(pausedBadge(el, 'skills')).toBeNull();

        // Paused from the tray while the window was in the background.
        getSettings.mockResolvedValue({ enabled: false });
        window.dispatchEvent(new Event('focus'));
        await flushAsync();
        fixture.detectChanges();
        expect(pausedBadge(el, 'skills')).not.toBeNull();

        fixture.destroy();
        const calls = getSettings.mock.calls.length;
        window.dispatchEvent(new Event('focus'));
        await flushAsync();
        expect(getSettings.mock.calls).toHaveLength(calls);
      });
    });

    it('renders sidebar tile unit and description at text-sm (>= 14 px) without text-[11px]', async () => {
      const fixture = TestBed.createComponent(ThothShellComponent);
      const el = fixture.nativeElement as HTMLElement;
      fixture.detectChanges();
      await flushAsync();
      fixture.detectChanges();

      const tiles = el.querySelectorAll(
        '[data-testid="dashboard-status-card"]',
      );
      expect(tiles.length).toBe(5);
      for (const tile of Array.from(tiles)) {
        const tiny = tile.querySelectorAll('.text-\\[11px\\]');
        expect(tiny).toHaveLength(0);
        const unitOrDesc = tile.querySelectorAll('.text-sm');
        expect(unitOrDesc.length).toBeGreaterThanOrEqual(2);
      }
    });

    it('renders every sidebar tile value with high-contrast text-base-content and hides the horizontal nav scrollbar while keeping fade', async () => {
      const fixture = TestBed.createComponent(ThothShellComponent);
      const el = fixture.nativeElement as HTMLElement;
      fixture.detectChanges();
      await flushAsync();
      fixture.detectChanges();

      const nav = el.querySelector(
        'aside[data-testid="thoth-section-nav"] nav[role="tablist"]',
      ) as HTMLElement;
      expect(nav).not.toBeNull();
      expect(nav.classList).toContain('overflow-x-auto');
      expect(nav.classList).toContain(
        '[mask-image:linear-gradient(90deg,#000_88%,transparent)]',
      );
      expect(nav.classList).toContain('[scrollbar-width:none]');
      expect(nav.classList).toContain('[&::-webkit-scrollbar]:hidden');

      const values = Array.from(
        el.querySelectorAll<HTMLElement>(
          '[data-testid="dashboard-status-card-value"]',
        ),
      );
      expect(values.length).toBeGreaterThan(0);
      for (const valueEl of values) {
        expect(valueEl.classList).toContain('text-base-content');
        expect(valueEl.classList).not.toContain('text-primary');
        expect(valueEl.classList).not.toContain('text-secondary');
        expect(valueEl.classList).not.toContain('text-info');
        expect(valueEl.classList).not.toContain('text-accent');
      }
    });
  });
});
