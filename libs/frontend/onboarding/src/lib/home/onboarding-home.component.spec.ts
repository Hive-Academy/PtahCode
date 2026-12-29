import { signal, type WritableSignal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { SetupStatusStore } from '@ptah-extension/chat-ui';
import {
  AppStateManager,
  GithubSetupService,
  LoggingService,
  VSCodeService,
} from '@ptah-extension/core';
import { KnowledgeStateService } from '@ptah-extension/memory-curator-ui/services';
import type { SetupStatusGetResponse } from '@ptah-extension/shared';
import {
  OnboardingFlagService,
  type OnboardingFlag,
} from '../first-run/onboarding-flag.service';
import { ConnectionLiveStore } from '../ready/connection-live.store';
import { ProviderReadinessStore } from '../ready/provider-readiness.store';
import {
  deriveChosen,
  type ProviderReadinessState,
  type ProviderReadinessView,
} from '../ready/provider-readiness.derive';
import { OnboardingHomeComponent } from './onboarding-home.component';
import { OnboardingWorkspaceStore } from '../shell/onboarding-workspace.store';
import {
  SetupRunStore,
  isTerminalSetupRunStatus,
  type SetupRunRecord,
} from '@ptah-extension/setup-wizard';

/** The `KnowledgeStateService` surface the knowledge section reads. */
function knowledgeStateStub() {
  return {
    bases: signal([]),
    hasWorkspace: signal(false),
    workspaceRoot: signal<string | null>(null),
    boundBaseId: signal<string | null>(null),
    bindingEnabled: signal(false),
    decisionBranch: signal<null>(null),
    error: signal<string | null>(null),
    decisionAreas: signal<readonly string[]>([]),
    refreshBases: jest.fn().mockResolvedValue(undefined),
    refreshBinding: jest.fn().mockResolvedValue(undefined),
    refreshDecisionStates: jest.fn().mockResolvedValue(undefined),
    setBinding: jest.fn().mockResolvedValue(undefined),
    setDecisionBranch: jest.fn().mockResolvedValue(undefined),
    setDecisionState: jest.fn().mockResolvedValue(undefined),
    decisionStateFor: () => null,
  };
}

/** The `SetupStatusStore` surface Home reads, as writable signals. */
function createStatusStore() {
  return {
    workspaceNotOpen: signal(false),
    folderError: signal<string | null>(null),
    isLoading: signal(false),
    status: signal<SetupStatusGetResponse | null>(null),
    error: signal<string | null>(null),
    scanError: signal<string | null>(null),
    scanReady: signal<boolean | null>(null),
    refresh: jest.fn().mockResolvedValue(undefined),
    retry: jest.fn().mockResolvedValue(undefined),
    openFolder: jest.fn().mockResolvedValue(undefined),
  };
}

const CONFIGURED: SetupStatusGetResponse = {
  isConfigured: true,
  agentCount: 4,
  ruleCount: 2,
  lastUpdated: null,
  hasClaudeConfig: true,
};

describe('OnboardingHomeComponent', () => {
  let store: ReturnType<typeof createStatusStore>;
  let markDismissed: jest.Mock<void, []>;
  let setCurrentView: jest.Mock<void, [string]>;
  let fixture: ComponentFixture<OnboardingHomeComponent>;
  let readiness: ReturnType<typeof createReadinessStore>;
  let flag: WritableSignal<OnboardingFlag>;
  let workspacePath: WritableSignal<string>;
  let knowledge: ReturnType<typeof knowledgeStateStub>;
  let workspaceReady: WritableSignal<boolean>;
  const runsByPath = signal<Record<string, readonly SetupRunRecord[]>>({});
  const runs = {
    runsFor: (path: string | null | undefined) =>
      path ? (runsByPath()[path] ?? []) : [],
    isCancelling: (_id: string) => false,
    markSeen: jest.fn(),
    dismiss: (id: string): boolean => {
      for (const [path, list] of Object.entries(runsByPath())) {
        const target = list.find((candidate) => candidate.id === id);
        if (!target) continue;
        if (!isTerminalSetupRunStatus(target.status)) return false;
        runsByPath.update((map) => ({
          ...map,
          [path]: list.filter((candidate) => candidate.id !== id),
        }));
        return true;
      }
      return false;
    },
    savedAnalysisError: jest.fn((_path: string | null): string | null => null),
    isDiscoveringSavedAnalysis: jest.fn(() => false),
    retrySavedAnalysis: jest.fn().mockResolvedValue(undefined),
    hasDismissedGeneration: jest.fn(() => false),
    reopenDismissedGeneration: jest.fn(),
    refresh: jest.fn(),
  };
  function setRuns(list: readonly SetupRunRecord[]): void {
    runsByPath.set({ '/workspace': list });
  }

  function createReadinessStore(available: boolean) {
    return {
      available,
      chosen: signal(
        deriveChosen(
          { kind: 'claude-cli' },
          providerView('claude-cli', 'checking'),
          providerView('openai-codex', 'checking'),
        ),
      ),
      refresh: jest.fn().mockResolvedValue(undefined),
    };
  }
  function providerView(
    provider: ProviderReadinessView['provider'],
    state: ProviderReadinessState,
  ): ProviderReadinessView {
    return {
      provider,
      state,
      errorCause: state === 'slow' ? 'timeout' : null,
      failedFact: null,
      path: null,
      version: null,
      source: null,
    };
  }
  function setReadiness(state: ProviderReadinessState): void {
    readiness.chosen.set(
      deriveChosen(
        { kind: 'claude-cli' },
        providerView('claude-cli', state),
        providerView('openai-codex', 'checking'),
      ),
    );
    fixture.detectChanges();
  }
  function useReadiness(available: boolean): void {
    readiness = createReadinessStore(available);
    TestBed.overrideProvider(ProviderReadinessStore, { useValue: readiness });
  }

  function el(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }
  function byTestId<T extends Element = HTMLElement>(id: string): T | null {
    return el().querySelector<T>(`[data-testid="${id}"]`);
  }
  function render(): void {
    fixture = TestBed.createComponent(OnboardingHomeComponent);
    fixture.detectChanges();
  }

  beforeEach(() => {
    store = createStatusStore();
    markDismissed = jest.fn<void, []>();
    setCurrentView = jest.fn<void, [string]>();
    flag = signal<OnboardingFlag>({});
    workspacePath = signal('/workspace');
    workspaceReady = signal(true);
    readiness = createReadinessStore(true);
    runsByPath.set({});
    knowledge = knowledgeStateStub();
    TestBed.configureTestingModule({
      imports: [OnboardingHomeComponent],
      providers: [
        provideRouter([]),
        { provide: SetupStatusStore, useValue: store },
        // The knowledge section is covered by its own spec. Here it would pull
        // the real root `KnowledgeStateService`, which reads a part of
        // `AppStateManager` this suite does not stub.
        { provide: KnowledgeStateService, useValue: knowledge },
        {
          provide: VSCodeService,
          useValue: { isElectron: true, isRemoteClient: false },
        },
        { provide: OnboardingFlagService, useValue: { markDismissed, flag } },
        { provide: ProviderReadinessStore, useValue: readiness },
        { provide: AppStateManager, useValue: { setCurrentView } },
        { provide: LoggingService, useValue: { warn: jest.fn() } },
        { provide: SetupRunStore, useValue: runs },
        {
          provide: GithubSetupService,
          useValue: {
            state: signal(null),
            refresh: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: ConnectionLiveStore,
          useValue: { name: signal('Claude'), state: signal('Ready') },
        },
        {
          provide: OnboardingWorkspaceStore,
          useValue: {
            isElectron: true,
            hasProjectStep: true,
            active: signal(null),
            activePath: workspacePath,
            readyForActivePath: workspaceReady,
            folders: signal([]),
            activeIndex: signal(-1),
          },
        },
      ],
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  it('renders one focusable h1 and asks for fresh status on entry', () => {
    render();
    const headings = el().querySelectorAll('h1');
    expect(headings).toHaveLength(1);
    expect(headings[0].textContent?.trim()).toBe('Choose a path');
    expect(headings[0].getAttribute('tabindex')).toBe('-1');
    expect(store.refresh).toHaveBeenCalledTimes(1);
    // The runs store is the source of the runs list; Home never refreshes it.
    expect(runs.refresh).not.toHaveBeenCalled();
  });

  it('places the setup runs list after the connection banner and opens its run', () => {
    setRuns([
      {
        id: 'setup-1',
        workspacePath: '/workspace',
        workflow: 'analysis',
        status: 'running',
        step: 'analyzing',
        backendRunId: null,
        analysisRunId: null,
        parentId: null,
        unseen: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    render();
    setReadiness('missing');
    const banner = byTestId('connection-readiness-banner');
    const list = byTestId('setup-runs-list');
    expect(banner).not.toBeNull();
    expect(list).not.toBeNull();
    expect(
      banner!.compareDocumentPosition(list!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const navigate = jest
      .spyOn(TestBed.inject(Router), 'navigate')
      .mockResolvedValue(true);
    list
      ?.querySelector<HTMLButtonElement>('[data-testid="setup-run-open"]')
      ?.click();
    expect(runs.markSeen).toHaveBeenCalledWith('setup-1');
    expect(navigate).toHaveBeenCalledWith(['/onboarding', 'analyze'], {
      queryParams: { tab: 'setup-1' },
    });
  });

  it('renders the knowledge section in the local Electron window', () => {
    render();
    expect(byTestId('knowledge-base-selector')).not.toBeNull();
    expect(knowledge.refreshBinding).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['outside Electron', { isElectron: false, isRemoteClient: false }],
    ['on a remote client', { isElectron: true, isRemoteClient: true }],
  ])('renders no knowledge section %s and reads nothing', (_name, host) => {
    TestBed.overrideProvider(VSCodeService, { useValue: host });
    render();
    expect(byTestId('knowledge-base-selector')).toBeNull();
    expect(knowledge.refreshBases).not.toHaveBeenCalled();
    expect(knowledge.refreshBinding).not.toHaveBeenCalled();
    expect(knowledge.refreshDecisionStates).not.toHaveBeenCalled();
  });

  it('renders no runs list while the store has no runs', () => {
    render();
    expect(byTestId('setup-runs-list')).toBeNull();
  });

  it('focuses the Home heading when the last run row is dismissed', () => {
    setRuns([
      {
        id: 'setup-done',
        workspacePath: '/workspace',
        workflow: 'analysis',
        status: 'completed',
        step: 'analyzing',
        backendRunId: null,
        analysisRunId: null,
        parentId: null,
        unseen: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    render();
    const dismiss = byTestId<HTMLButtonElement>('setup-run-dismiss');
    dismiss?.focus();
    expect(document.activeElement).toBe(dismiss);
    dismiss?.click();
    expect(byTestId('setup-runs-list')).toBeNull();
    expect(document.activeElement).toBe(
      fixture.nativeElement.querySelector('#onboarding-home-title'),
    );
  });

  it('shows the three paths in order, Analyze first, each named by its h2 link', () => {
    render();
    const links = [...el().querySelectorAll<HTMLAnchorElement>('h2 a')];
    expect(links.map((link) => link.textContent?.trim())).toEqual([
      'Analyze current project',
      'New project',
      'AI team builder',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/onboarding/analyze',
      '/onboarding/new-project',
      '/onboarding/team-builder',
    ]);
    const descriptions = links.map((link) =>
      el()
        .querySelector(`#${link.getAttribute('aria-describedby')}`)
        ?.textContent?.trim(),
    );
    expect(descriptions[0]).toBeTruthy();
    expect(descriptions[1]).toBe(
      'Build a product you ship to your own users, such as a SaaS, a web app or an API. Answer five short questions and plan it in chat.',
    );
    expect(descriptions[2]).toBe(
      'Set up a team that Ptah runs for you, such as social media, research or support. Describe the work and shape its agents, skills and tools in chat.',
    );
  });

  it('offers the guidance secondary link', () => {
    render();
    expect(
      byTestId<HTMLAnchorElement>('onboarding-link-skills')?.getAttribute(
        'href',
      ),
    ).toBe('/onboarding/analyze');
    expect(
      byTestId<HTMLAnchorElement>('onboarding-link-skills')?.textContent,
    ).toContain('Analyze and review skills');
    expect(
      byTestId<HTMLAnchorElement>(
        'onboarding-link-guidance-only',
      )?.getAttribute('href'),
    ).toBe('/onboarding/guidance');
  });

  it('marks every icon decorative', () => {
    render();
    const icons = [...el().querySelectorAll('lucide-angular')];
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) {
      expect(icon.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('shows skeleton tiles while the first status read is pending', () => {
    store.isLoading.set(true);
    render();
    expect(
      el().querySelectorAll('[data-testid="onboarding-path-tile-skeleton"]'),
    ).toHaveLength(3);
    expect(el().querySelectorAll('h2 a')).toHaveLength(0);

    store.isLoading.set(false);
    store.status.set(CONFIGURED);
    fixture.detectChanges();
    expect(
      el().querySelectorAll('[data-testid="onboarding-path-tile-skeleton"]'),
    ).toHaveLength(0);
  });

  it('shows only scan status even when the workspace has configured agents', () => {
    store.status.set(CONFIGURED);
    store.scanReady.set(false);
    render();

    const chips = [
      ...el().querySelectorAll('[data-testid="onboarding-status-chips"] li'),
    ].map((chip) => chip.textContent?.trim());
    expect(chips).toEqual(['Not analyzed yet']);

    store.scanReady.set(true);
    fixture.detectChanges();
    expect(byTestId('onboarding-status-chips')?.textContent?.trim()).toBe(
      'Workspace analyzed',
    );
  });

  it('shows no chip for an unknown check', () => {
    render();
    expect(byTestId('onboarding-status-chips')).toBeNull();
  });

  it('replaces only the chips when the status read fails, and Retry retries', () => {
    store.error.set('Could not check workspace status. Please try again.');
    store.scanReady.set(true);
    render();

    expect(byTestId('onboarding-status-chips')).toBeNull();
    const unavailable = byTestId('onboarding-status-unavailable');
    expect(unavailable?.textContent).toContain('Status unavailable');
    expect(el().querySelectorAll('h2 a')).toHaveLength(3);

    unavailable?.querySelector('button')?.click();
    expect(store.retry).toHaveBeenCalledTimes(1);
  });

  it('disables the tiles with an inline reason when no folder is open', () => {
    store.workspaceNotOpen.set(true);
    render();

    expect(el().querySelectorAll('h2 a')).toHaveLength(0);
    for (const id of ['analyze', 'new-project', 'team-builder']) {
      expect(
        byTestId(`onboarding-path-${id}`)?.getAttribute('aria-disabled'),
      ).toBe('true');
      expect(
        byTestId(`onboarding-path-disabled-${id}`)?.textContent?.trim(),
      ).toBe('Open a folder to use this path.');
    }

    expect(byTestId('onboarding-open-folder')).toBeNull();
    expect(byTestId('onboarding-change-folder')?.getAttribute('href')).toBe(
      '/onboarding/ready/project',
    );
  });

  it('Skip for now dismisses onboarding and returns to chat', () => {
    render();
    byTestId<HTMLButtonElement>('onboarding-skip')?.click();
    expect(markDismissed).toHaveBeenCalledTimes(1);
    expect(setCurrentView).toHaveBeenCalledWith('chat');
  });

  it('tags its surfaces with approved glass roles only', () => {
    render();
    const roles = new Set(
      [...el().querySelectorAll('[data-glass-surface]')].map((node) =>
        node.getAttribute('data-glass-surface'),
      ),
    );
    expect([...roles].sort()).toEqual(['bar', 'chrome', 'content', 'tile']);
  });
  describe('Get ready (Electron)', () => {
    it('shows the strip before the h1 on step 4 and reads readiness on mount', () => {
      render();
      const strip = el().querySelector('ptah-setup-strip');
      const h1 = el().querySelector('h1');
      expect(strip).not.toBeNull();
      expect(
        strip!.compareDocumentPosition(h1!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const steps = [...strip!.querySelectorAll('li')];
      expect(steps).toHaveLength(4);
      expect(steps[3].classList.contains('current')).toBe(true);
      expect(readiness.refresh).toHaveBeenCalledWith('mount');
    });

    it('the CLI step reads Skipped on Home after a skip', () => {
      flag.set({
        ready: { steps: { cli: { skippedAt: '2026-10-01T10:00:00.000Z' } } },
      });
      render();
      expect(el().querySelectorAll('li')[2].textContent).toContain('Skipped');
    });

    it.each<[ProviderReadinessState, string]>([
      ['missing', 'Install Claude Code'],
      ['signed-out', 'Sign in'],
      ['error', 'Check again'],
    ])(
      'shows the banner for %s with "%s", after the lede and before the paths',
      (state, action) => {
        render();
        setReadiness(state);
        const banner = byTestId('connection-readiness-banner');
        expect(banner?.querySelector('a')?.textContent?.trim()).toBe(action);
        const lede = el().querySelector('section > p');
        const tiles = el().querySelector('ptah-onboarding-path-tile');
        expect(
          lede!.compareDocumentPosition(banner!) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(
          banner!.compareDocumentPosition(tiles!) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      },
    );

    it('clears the banner without a flag write once a re-read returns ready', () => {
      render();
      setReadiness('missing');
      expect(byTestId('connection-readiness-banner')).not.toBeNull();
      setReadiness('ready');
      expect(byTestId('connection-readiness-banner')).toBeNull();
      expect(markDismissed).not.toHaveBeenCalled();
    });

    it('shows no banner after a mount timeout', () => {
      render();
      setReadiness('slow');
      expect(byTestId('connection-readiness-banner')).toBeNull();
    });

    it('links "Review your connection" to stage 1 in the footer', () => {
      render();
      const link = byTestId<HTMLAnchorElement>('onboarding-review-ready');
      expect(link?.textContent?.trim()).toBe('Review your connection');
      expect(link?.getAttribute('href')).toBe('/onboarding/ready');
    });
  });

  describe('Get ready (VS Code)', () => {
    beforeEach(() => useReadiness(false));

    it('renders no strip, banner or link and reads nothing', () => {
      render();
      readiness.chosen.set(
        deriveChosen(
          { kind: 'openai-codex' },
          providerView('claude-cli', 'checking'),
          providerView('openai-codex', 'missing'),
        ),
      );
      fixture.detectChanges();
      expect(el().querySelector('ptah-setup-strip')).toBeNull();
      expect(el().querySelector('ptah-connection-readiness-banner')).toBeNull();
      expect(byTestId('onboarding-review-ready')).toBeNull();
      expect(readiness.refresh).not.toHaveBeenCalled();
    });
  });
});
