import { OverlayContainer } from '@angular/cdk/overlay';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import { PTAH_CLOCK } from '@ptah-extension/ui';
import type {
  ReviewFinding,
  ReviewRun,
} from '@ptah-extension/review-contracts';
import { ReviewRunsStore } from '../review-runs.store';
import { ReviewRunsPageComponent } from './review-runs-page.component';
import { ReviewSettingsDrawerComponent } from './review-settings-drawer.component';

// The run detail renders countdowns, which read the app-wide clock.
const clockProvider = {
  provide: PTAH_CLOCK,
  useValue: { now: signal(Date.now()), acquire: () => () => undefined },
};

const run: ReviewRun = {
  repo: { owner: 'Hive-Academy', name: 'PtahCode' },
  prNumber: 428,
  headSha: 'a'.repeat(40),
  attemptId: 'rvw-428',
  trigger: 'poll',
  configHash: 'b'.repeat(40),
  status: 'succeeded',
  createdAt: '2026-11-03T10:00:00.000Z',
  startedAt: '2026-11-03T10:00:01.000Z',
  completedAt: '2026-11-03T10:05:00.000Z',
  deadlineAt: '2026-11-03T11:00:00.000Z',
  coverage: [],
  stages: [],
};

const secondRun: ReviewRun = {
  repo: { owner: 'Hive-Academy', name: 'PtahCode' },
  prNumber: 429,
  headSha: 'c'.repeat(40),
  attemptId: 'rvw-429',
  trigger: 'poll',
  configHash: 'b'.repeat(40),
  status: 'queued',
  createdAt: '2026-11-03T11:00:00.000Z',
  startedAt: null,
  completedAt: null,
  deadlineAt: '2026-11-03T12:00:00.000Z',
  coverage: [],
  stages: [],
};

const finding: ReviewFinding = {
  schemaVersion: 1,
  lens: 'security-privacy',
  title: 'Settings parsed without a schema',
  failureMode: 'A crafted settings file can change runtime behavior.',
  affectedBehavior: 'The settings loader accepts arbitrary keys.',
  scenario: 'A workspace contains a crafted settings file.',
  path: 'src/settings.ts',
  line: 42,
  evidence: [
    {
      path: 'src/settings.ts',
      line: 42,
      excerpt: 'const parsed = JSON.parse(raw);',
    },
  ],
  affectedCaller: 'loadSettings',
  severity: 'Major',
  category: 'security',
  confidence: 0.9,
  verification: 'cross-family',
  suggestedDiff: null,
  fixPrompt: 'Validate the parsed settings against a schema.',
};

/** Row buttons of the runs pane, excluding the repositories pane rows. */
function runRows(element: HTMLElement): NodeListOf<HTMLButtonElement> {
  return element.querySelectorAll('[aria-label="Review runs"] button');
}

describe('ReviewRunsPageComponent', () => {
  it('moves the repository filter between the select and leading pane at 1800px', async () => {
    const initialWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    });
    const call = jest.fn().mockImplementation((method: string) =>
      Promise.resolve({
        isSuccess: () => true,
        data:
          method === 'review:listRepositories'
            ? [
                {
                  owner: 'Hive-Academy',
                  name: 'PtahCode',
                  enabled: true,
                  dryRun: true,
                  publicationPaused: false,
                },
              ]
            : method === 'review:listRuns'
              ? {
                  runs: [run],
                  nextCursor: null,
                  poll: {
                    status: null,
                    error: null,
                    lastSuccessAt: null,
                    lastErrorAt: null,
                  },
                }
              : { settings: null, hasToken: false },
      }),
    );
    TestBed.configureTestingModule({
      imports: [ReviewRunsPageComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        clockProvider,
      ],
    });
    const fixture = TestBed.createComponent(ReviewRunsPageComponent);
    try {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      runRows(fixture.nativeElement)[0].click();
      fixture.detectChanges();
      const back = fixture.nativeElement.querySelector(
        '[aria-label="Close run details"]',
      ) as HTMLButtonElement;
      expect(back.classList.contains('min-[768px]:hidden')).toBe(true);
      expect(back.classList.contains('compact:!inline-flex')).toBe(true);
      expect(back.textContent?.trim()).toBe('Back to runs');
      back.click();
      fixture.detectChanges();
      await Promise.resolve();
      expect(fixture.componentInstance.store.selectedRun()).toBeNull();
      expect(document.activeElement).toBe(runRows(fixture.nativeElement)[0]);
      const layout = fixture.nativeElement.querySelector(
        '[data-testid="inbox-layout"] > div',
      ) as HTMLElement;
      expect(layout.style.getPropertyValue('--ptah-list-width')).toBe('320px');
      expect(
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-layout-leading"]',
        ),
      ).toBeNull();
      const select = fixture.nativeElement.querySelector(
        '#review-repo-filter',
      ) as HTMLSelectElement;
      select.value = 'Hive-Academy/PtahCode';
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      expect(fixture.componentInstance.store.repoFilter()).toBe(
        'Hive-Academy/PtahCode',
      );
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 1800,
      });
      window.dispatchEvent(new Event('resize'));
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelector('#review-repo-filter'),
      ).toBeNull();
      expect(
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-layout-leading"]',
        ),
      ).not.toBeNull();
      const buttons = fixture.nativeElement.querySelectorAll(
        '[aria-label="Repositories"] button',
      ) as NodeListOf<HTMLButtonElement>;
      buttons[0].click();
      fixture.detectChanges();
      expect(fixture.componentInstance.store.repoFilter()).toBe('all');
      buttons[1].click();
      fixture.detectChanges();
      expect(fixture.componentInstance.store.repoFilter()).toBe(
        'Hive-Academy/PtahCode',
      );
    } finally {
      fixture.destroy();
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: initialWidth,
      });
      window.dispatchEvent(new Event('resize'));
    }
  });

  it('filters the visible list through the selects and the search box', async () => {
    const call = jest.fn().mockImplementation((method: string) =>
      Promise.resolve({
        isSuccess: () => true,
        data:
          method === 'review:listRepositories'
            ? [
                {
                  owner: 'Hive-Academy',
                  name: 'PtahCode',
                  enabled: true,
                  dryRun: true,
                  publicationPaused: false,
                },
              ]
            : {
                runs: [
                  {
                    repo: { owner: 'Hive-Academy', name: 'PtahCode' },
                    prNumber: 428,
                    headSha: 'a'.repeat(40),
                    attemptId: 'rvw-428',
                    trigger: 'poll',
                    configHash: 'b'.repeat(40),
                    status: 'queued',
                    createdAt: '2026-11-03T10:00:00.000Z',
                    startedAt: null,
                    completedAt: null,
                    deadlineAt: '2026-11-03T11:00:00.000Z',
                    coverage: [],
                    stages: [],
                  },
                ],
                nextCursor: null,
                poll: {
                  status: null,
                  error: null,
                  lastSuccessAt: null,
                  lastErrorAt: null,
                },
              },
      }),
    );
    TestBed.configureTestingModule({
      imports: [ReviewRunsPageComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        clockProvider,
      ],
    });
    const fixture = TestBed.createComponent(ReviewRunsPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(runRows(fixture.nativeElement)).toHaveLength(1);
    const stateFilter = fixture.nativeElement.querySelector(
      '#review-state-filter',
    ) as HTMLSelectElement;
    stateFilter.value = 'failed';
    stateFilter.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No matching runs');
    const clear = () =>
      Array.from(
        fixture.nativeElement.querySelectorAll(
          'button',
        ) as NodeListOf<HTMLButtonElement>,
      ).find((button) => button.textContent?.includes('Clear filters'));
    clear()?.click();
    fixture.detectChanges();
    expect(runRows(fixture.nativeElement)).toHaveLength(1);
    const search = fixture.nativeElement.querySelector(
      '[aria-label="Search runs"]',
    ) as HTMLInputElement;
    search.value = '999';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No matching runs');
    clear()?.click();
    fixture.detectChanges();
    expect(runRows(fixture.nativeElement)).toHaveLength(1);
  });

  it('appends the next runs page through Load more until the cursor ends', async () => {
    const call = jest
      .fn()
      .mockImplementation((method: string, params: { cursor?: string }) =>
        Promise.resolve({
          isSuccess: () => true,
          data:
            method === 'review:listRepositories'
              ? [
                  {
                    owner: 'Hive-Academy',
                    name: 'PtahCode',
                    enabled: true,
                    dryRun: true,
                    publicationPaused: false,
                  },
                ]
              : method === 'review:listRuns'
                ? params?.cursor
                  ? {
                      runs: [secondRun],
                      nextCursor: null,
                      poll: {
                        status: null,
                        error: null,
                        lastSuccessAt: null,
                        lastErrorAt: null,
                      },
                    }
                  : {
                      runs: [run],
                      nextCursor: 'cursor-1',
                      poll: {
                        status: null,
                        error: null,
                        lastSuccessAt: null,
                        lastErrorAt: null,
                      },
                    }
                : { settings: null, hasToken: false },
        }),
      );
    TestBed.configureTestingModule({
      imports: [ReviewRunsPageComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        clockProvider,
      ],
    });
    const fixture = TestBed.createComponent(ReviewRunsPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(runRows(fixture.nativeElement)).toHaveLength(1);
    call.mockClear();
    (
      Array.from(
        fixture.nativeElement.querySelectorAll(
          'button',
        ) as NodeListOf<HTMLButtonElement>,
      ).find((button) =>
        button.textContent?.includes('Load more'),
      ) as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(call).toHaveBeenCalledWith(
      'review:listRuns',
      { limit: 100, cursor: 'cursor-1' },
      expect.anything(),
    );
    expect(runRows(fixture.nativeElement)).toHaveLength(2);
    expect(fixture.nativeElement.textContent).not.toContain('Load more');
  });

  it('uses the header Refresh action to retry a failed poll', async () => {
    // The refreshed poll records a new error time, which ends the store's wait for the poll result.
    let refreshed = false;
    const call = jest.fn().mockImplementation((method: string) => {
      if (method === 'review:refresh') refreshed = true;
      return Promise.resolve({
        isSuccess: () => true,
        data:
          method === 'review:listRepositories'
            ? [
                {
                  owner: 'Hive-Academy',
                  name: 'PtahCode',
                  enabled: true,
                  dryRun: true,
                  publicationPaused: false,
                },
              ]
            : method === 'review:listRuns'
              ? {
                  runs: [],
                  nextCursor: null,
                  poll: {
                    status: 'failed',
                    error: 'poll failed',
                    lastSuccessAt: null,
                    lastErrorAt: refreshed ? '2026-11-05T00:00:00.000Z' : null,
                  },
                }
              : method === 'review:refresh'
                ? { ok: true }
                : { settings: null, hasToken: false },
      });
    });
    TestBed.configureTestingModule({
      imports: [ReviewRunsPageComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        clockProvider,
      ],
    });
    const fixture = TestBed.createComponent(ReviewRunsPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Retry with Refresh');
    call.mockClear();
    (
      fixture.nativeElement.querySelector(
        '[aria-label="Refresh review runs"]',
      ) as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'review:listRepositories',
      'review:listRuns',
      'review:refresh',
      'review:listRepositories',
      'review:listRuns',
      'review:listRuns',
    ]);
    expect(call).toHaveBeenCalledWith(
      'review:listRuns',
      { repo: { owner: 'Hive-Academy', name: 'PtahCode' }, limit: 1 },
      expect.anything(),
    );
  });

  it('routes failed-poll Retry to refresh and history-error Retry to load', async () => {
    const call = jest.fn().mockImplementation((method: string) =>
      Promise.resolve({
        isSuccess: () => true,
        data:
          method === 'review:listRepositories'
            ? []
            : method === 'review:listRuns'
              ? {
                  runs: [],
                  nextCursor: null,
                  poll: {
                    status: 'failed',
                    error: 'github-poll-failed',
                    lastSuccessAt: null,
                    lastErrorAt: null,
                  },
                }
              : { settings: null, hasToken: false },
      }),
    );
    TestBed.configureTestingModule({
      imports: [ReviewRunsPageComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        clockProvider,
      ],
    });
    const fixture = TestBed.createComponent(ReviewRunsPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const store = TestBed.inject(ReviewRunsStore);
    const refresh = jest.spyOn(store, 'refresh').mockResolvedValue();
    const load = jest.spyOn(store, 'load').mockResolvedValue();
    fixture.detectChanges();
    const buttons = () =>
      Array.from(
        fixture.nativeElement.querySelectorAll(
          'button',
        ) as NodeListOf<HTMLButtonElement>,
      );
    buttons()
      .find((button) => button.textContent?.includes('Retry with Refresh'))
      ?.click();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(load).not.toHaveBeenCalled();
    store.poll.set(null);
    store.state.set('error');
    fixture.detectChanges();
    buttons()
      .find((button) => button.textContent?.trim() === 'Retry')
      ?.click();
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('pauses directly and confirms before resuming publication', async () => {
    const call = jest.fn().mockImplementation((method: string) =>
      Promise.resolve({
        isSuccess: () => true,
        data:
          method === 'review:listRepositories'
            ? []
            : method === 'review:listRuns'
              ? {
                  runs: [],
                  nextCursor: null,
                  poll: {
                    status: null,
                    error: null,
                    lastSuccessAt: null,
                    lastErrorAt: null,
                  },
                }
              : method === 'review:setPublicationPause'
                ? { ok: true }
                : { settings: null, hasToken: false },
      }),
    );
    TestBed.configureTestingModule({
      imports: [ReviewRunsPageComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        clockProvider,
      ],
    });
    const fixture = TestBed.createComponent(ReviewRunsPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const store = TestBed.inject(ReviewRunsStore);
    const pauseButton = () =>
      Array.from(
        fixture.nativeElement.querySelectorAll(
          'header button',
        ) as NodeListOf<HTMLButtonElement>,
      ).find(
        (button) =>
          button.textContent?.trim() === 'Pause' ||
          button.textContent?.trim() === 'Resume',
      ) as HTMLButtonElement;
    // Settings are not loaded yet: the pause action stays disabled.
    expect(pauseButton().textContent?.trim()).toBe('Pause');
    expect(pauseButton().disabled).toBe(true);
    store.settings.set({
      repositories: [],
      maintainerLogins: ['maintainer'],
      pollMinutes: 10,
      globalPublicationPaused: true,
      laneCapPerPr: 6,
      confidenceFloor: 0.8,
      maxNewInline: 10,
      fallbackFamilies: [],
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Publishing paused');
    expect(pauseButton().textContent?.trim()).toBe('Resume');
    expect(pauseButton().disabled).toBe(false);
    call.mockClear();
    pauseButton().click();
    fixture.detectChanges();
    expect(call).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain(
      'Resume live publication?',
    );
    fixture.nativeElement
      .querySelector('#review-page-resume-confirm')
      ?.parentElement?.querySelectorAll('button')[0]
      ?.click();
    fixture.detectChanges();
    expect(call).not.toHaveBeenCalled();
    pauseButton().click();
    fixture.detectChanges();
    fixture.nativeElement
      .querySelector('#review-page-resume-confirm')
      ?.parentElement?.querySelectorAll('button')[1]
      ?.click();
    await fixture.whenStable();
    expect(call).toHaveBeenCalledWith(
      'review:setPublicationPause',
      { paused: false },
      { timeout: 15_000 },
    );
    store.settings.set({
      repositories: [],
      maintainerLogins: ['maintainer'],
      pollMinutes: 10,
      globalPublicationPaused: false,
      laneCapPerPr: 6,
      confidenceFloor: 0.8,
      maxNewInline: 10,
      fallbackFamilies: [],
    });
    fixture.detectChanges();
    call.mockClear();
    pauseButton().click();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).not.toContain(
      'Resume live publication?',
    );
    expect(call).toHaveBeenCalledWith(
      'review:setPublicationPause',
      { paused: true },
      { timeout: 15_000 },
    );
  });

  it('loads and renders findings for the run opened from the list', async () => {
    const call = jest.fn().mockImplementation((method: string) =>
      Promise.resolve({
        isSuccess: () => true,
        data:
          method === 'review:listRepositories'
            ? [
                {
                  owner: 'Hive-Academy',
                  name: 'PtahCode',
                  enabled: true,
                  dryRun: true,
                  publicationPaused: false,
                },
              ]
            : method === 'review:listRuns'
              ? {
                  runs: [run],
                  nextCursor: null,
                  poll: {
                    status: null,
                    error: null,
                    lastSuccessAt: null,
                    lastErrorAt: null,
                  },
                }
              : method === 'review:getRun'
                ? run
                : method === 'review:listFindings'
                  ? { findings: [finding] }
                  : method === 'review:getSettings'
                    ? {
                        settings: null,
                        hasToken: false,
                        tokenStorage: 'encrypted',
                        lanes: { pool: [], pins: {} },
                      }
                    : null,
      }),
    );
    TestBed.configureTestingModule({
      imports: [ReviewRunsPageComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        clockProvider,
      ],
    });
    const fixture = TestBed.createComponent(ReviewRunsPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Select a run to see its stats, lanes and failure causes.',
    );
    (runRows(fixture.nativeElement)[0] as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(call).toHaveBeenCalledWith(
      'review:listFindings',
      { attemptId: run.attemptId },
      { timeout: 15_000 },
    );
    expect(fixture.nativeElement.textContent).toContain('src/settings.ts:42');
    expect(fixture.nativeElement.textContent).toContain('Major');
  });

  it('retries the findings load from the drawer error state', async () => {
    let findingsFail = true;
    const call = jest.fn().mockImplementation((method: string) => {
      if (method === 'review:listFindings')
        return findingsFail
          ? Promise.reject(new Error('offline'))
          : Promise.resolve({
              isSuccess: () => true,
              data: { findings: [finding] },
            });
      return Promise.resolve({
        isSuccess: () => true,
        data:
          method === 'review:listRepositories'
            ? [
                {
                  owner: 'Hive-Academy',
                  name: 'PtahCode',
                  enabled: true,
                  dryRun: true,
                  publicationPaused: false,
                },
              ]
            : method === 'review:listRuns'
              ? {
                  runs: [run],
                  nextCursor: null,
                  poll: {
                    status: null,
                    error: null,
                    lastSuccessAt: null,
                    lastErrorAt: null,
                  },
                }
              : method === 'review:getRun'
                ? run
                : method === 'review:getSettings'
                  ? {
                      settings: null,
                      hasToken: false,
                      tokenStorage: 'encrypted',
                      lanes: { pool: [], pins: {} },
                    }
                  : null,
      });
    });
    TestBed.configureTestingModule({
      imports: [ReviewRunsPageComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        clockProvider,
      ],
    });
    const fixture = TestBed.createComponent(ReviewRunsPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    (runRows(fixture.nativeElement)[0] as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Findings are unavailable.',
    );
    findingsFail = false;
    const retry = Array.from(
      fixture.nativeElement.querySelectorAll(
        'button',
      ) as NodeListOf<HTMLButtonElement>,
    ).find((button) => button.textContent?.trim() === 'Retry');
    expect(retry).toBeInstanceOf(HTMLButtonElement);
    retry?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const findingsCalls = call.mock.calls.filter(
      ([method]) => method === 'review:listFindings',
    );
    expect(findingsCalls).toHaveLength(2);
    expect(findingsCalls[1][1]).toEqual({ attemptId: run.attemptId });
    expect(fixture.nativeElement.textContent).toContain('src/settings.ts:42');
  });

  it('opens the settings drawer with the lane draft, loads lanes, and restores focus on close', async () => {
    const savedLanes = {
      pool: [{ lane: 'claude-code', model: null }],
      pins: {},
    };
    const listing = {
      lanes: [
        {
          id: 'claude-code',
          label: 'Claude Code',
          family: 'anthropic',
          limitState: 'confirmed-room',
          catalog: {
            status: 'read',
            models: ['haiku'],
            truncated: false,
            verifiable: true,
          },
        },
      ],
      blockedModels: [],
    };
    const call = jest.fn().mockImplementation((method: string) =>
      Promise.resolve({
        isSuccess: () => true,
        data:
          method === 'review:listRepositories'
            ? []
            : method === 'review:listRuns'
              ? {
                  runs: [],
                  nextCursor: null,
                  poll: {
                    status: null,
                    error: null,
                    lastSuccessAt: null,
                    lastErrorAt: null,
                  },
                }
              : method === 'review:getSettings'
                ? {
                    settings: {
                      repositories: [],
                      maintainerLogins: [],
                      pollMinutes: 10,
                      globalPublicationPaused: false,
                      laneCapPerPr: 6,
                      confidenceFloor: 0.8,
                      maxNewInline: 10,
                      fallbackFamilies: [],
                    },
                    hasToken: false,
                    tokenStorage: 'encrypted',
                    lanes: savedLanes,
                  }
                : method === 'review:listLanes'
                  ? listing
                  : method === 'review:getBotIdentity'
                    ? null
                    : null,
      }),
    );
    TestBed.configureTestingModule({
      imports: [ReviewRunsPageComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        clockProvider,
      ],
    });
    const fixture = TestBed.createComponent(ReviewRunsPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const store = TestBed.inject(ReviewRunsStore);
    const opener = Array.from(
      fixture.nativeElement.querySelectorAll(
        'header button',
      ) as NodeListOf<HTMLButtonElement>,
    ).find((button) =>
      button.textContent?.includes('Review settings'),
    ) as HTMLButtonElement;
    expect(opener).toBeInstanceOf(HTMLButtonElement);
    opener.focus();
    call.mockClear();
    opener.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(call).toHaveBeenCalledWith(
      'review:listLanes',
      {},
      expect.anything(),
    );
    expect(store.laneListState()).toBe('ready');
    const drawer = fixture.debugElement.query(
      By.directive(ReviewSettingsDrawerComponent),
    ).componentInstance as ReviewSettingsDrawerComponent;
    expect(drawer.lanes()).toEqual(savedLanes);
    expect(drawer.laneListing()).toEqual(listing);
    expect(drawer.laneListState()).toBe('ready');
    expect(
      TestBed.inject(OverlayContainer)
        .getContainerElement()
        .querySelector('[role="dialog"][aria-label="Review settings"]'),
    ).not.toBeNull();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    expect(overlay.textContent).toContain('Review lanes');

    const edited = { pool: [], pins: {} };
    drawer.lanesChanged.emit(edited);
    expect(store.draftLanes()).toEqual(edited);
    call.mockClear();
    drawer.retryLanes.emit();
    await fixture.whenStable();
    expect(call).toHaveBeenCalledWith(
      'review:listLanes',
      {},
      expect.anything(),
    );

    (
      overlay.querySelector(
        'button[aria-label="Close review settings"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(
      fixture.debugElement.query(By.directive(ReviewSettingsDrawerComponent)),
    ).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  describe('remote client', () => {
    const HOST_ONLY = [
      'review:updateSettings',
      'review:setPublicationPause',
      'review:setBotToken',
      'review:clearBotToken',
      'review:getBotIdentity',
      'file:open',
    ];

    async function mountRemote(remote: boolean) {
      const call = jest.fn().mockImplementation((method: string) =>
        Promise.resolve({
          isSuccess: () => true,
          data:
            method === 'review:listRepositories'
              ? []
              : method === 'review:listRuns'
                ? {
                    runs: [run],
                    nextCursor: null,
                    poll: {
                      status: null,
                      error: null,
                      lastSuccessAt: null,
                      lastErrorAt: null,
                    },
                  }
                : { settings: null, hasToken: false },
        }),
      );
      TestBed.configureTestingModule({
        imports: [ReviewRunsPageComponent],
        providers: [
          { provide: ClaudeRpcService, useValue: { call } },
          clockProvider,
        ],
      });
      if (remote) {
        jest
          .spyOn(TestBed.inject(VSCodeService), 'isAvailableRemotely')
          .mockImplementation((method) => !HOST_ONLY.includes(method));
      }
      const fixture = TestBed.createComponent(ReviewRunsPageComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      return { fixture, call, store: TestBed.inject(ReviewRunsStore) };
    }

    const buttonLabels = (el: HTMLElement) =>
      Array.from(el.querySelectorAll('header button')).map((b) =>
        b.textContent?.trim(),
      );

    it('hides Pause and Review settings and sends no host-only call', async () => {
      const { fixture, call, store } = await mountRemote(true);
      expect(buttonLabels(fixture.nativeElement)).toEqual(['Refresh']);
      await store.setPublicationPause(true);
      await store.saveSettings();
      await store.setBotToken('x');
      await store.clearBotToken();
      await store.loadBotIdentity();
      fixture.componentInstance.openSettings();
      fixture.detectChanges();
      expect(fixture.componentInstance.settingsOpen()).toBe(false);
      const methods = call.mock.calls.map(([method]) => method as string);
      expect(methods).toContain('review:getSettings');
      expect(methods.filter((m) => HOST_ONLY.includes(m))).toEqual([]);
    });

    it('desktop keeps Pause and Review settings', async () => {
      const { fixture } = await mountRemote(false);
      expect(buttonLabels(fixture.nativeElement)).toEqual([
        'Pause',
        'Refresh',
        'Review settings',
      ]);
    });
  });
});
