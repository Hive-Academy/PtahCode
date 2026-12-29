import { OverlayContainer } from '@angular/cdk/overlay';
import { ChangeDetectorRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import {
  AppStateManager,
  ClaudeRpcService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  SetupRunStore,
  WizardRpcService,
  type SetupRunRecord,
  type SetupRunReport,
  type SetupRunStartOptions,
  type SetupRunWorkflow,
} from '@ptah-extension/setup-wizard';
import type {
  ModelPair,
  SetupPairState,
  SkillJudgeResult,
  SkillShEntry,
  WizardRecommendAnalysisSkillsResult,
} from '@ptah-extension/shared';
import { SkillSelectionRailComponent } from '../proposal/skill-selection-rail.component';
import { StackSkillReviewComponent } from '../proposal/stack-skill-review.component';
import { OnboardingRunPillService } from '../shell/onboarding-run-pill.service';
import { AnalysisStepStore } from './analysis-step.store';
import { AnalyzeSkillsPage } from './analyze-skills.page';

function overlay(): HTMLElement {
  return TestBed.inject(OverlayContainer).getContainerElement();
}

jest.mock('@ptah-extension/setup-wizard', () => ({
  normalizeSetupWorkspacePath: jest.requireActual<
    typeof import('@ptah-extension/setup-wizard')
  >('@ptah-extension/setup-wizard').normalizeSetupWorkspacePath,
  isTerminalSetupRunStatus: jest.requireActual<
    typeof import('@ptah-extension/setup-wizard')
  >('@ptah-extension/setup-wizard').isTerminalSetupRunStatus,
  safeFailureCopy: jest.requireActual<
    typeof import('@ptah-extension/setup-wizard')
  >('@ptah-extension/setup-wizard').safeFailureCopy,
  SetupRunStore: class SetupRunStore {},
  WizardRpcService: class WizardRpcService {},
}));

const DEFAULT_PAIR: ModelPair = {
  provider: 'claude',
  model: 'claude-sonnet-4',
};

function emptyJudge(
  overrides: Partial<SkillJudgeResult> = {},
): SkillJudgeResult {
  return {
    method: 'decision',
    counts: { decision: 0, normal: 0, notJudged: 0 },
    items: [],
    candidates: [],
    proposals: [],
    stages: [],
    ...overrides,
  };
}

function makeRecommendResult(
  overrides: Partial<WizardRecommendAnalysisSkillsResult> = {},
): WizardRecommendAnalysisSkillsResult {
  const detectedItems = overrides.detectedItems ?? [
    {
      kind: 'framework',
      name: 'Angular',
      evidence: 'package.json',
      sourcePhase: 'project-profile',
    },
  ];
  return {
    skills: [],
    analysisPair: DEFAULT_PAIR,
    judge: emptyJudge({
      counts: { decision: detectedItems.length, normal: 0, notJudged: 0 },
      items: detectedItems.map((item, idx) => ({
        itemId: `${item.kind}:${item.name}:${idx}`,
        item,
        registry: 'no-match',
        candidateIds: [],
        candidateAssessments: [],
        outcomes: [
          {
            verdict: 'no-skill',
            reason: 'Covered by repo conventions.',
            stage: 'decision',
          },
        ],
        judgedBy: 'decision',
      })),
      stages: [
        {
          stage: 'decision',
          status: 'used',
          pairUsed: DEFAULT_PAIR,
          itemsJudged: detectedItems.length,
          invalidItemIds: [],
        },
      ],
    }),
    detectedItems,
    unmatchedItems: [],
    searchFailures: [],
    summarySource: 'structured',
    ...overrides,
  };
}

function makeJudgedResultWithInstallAndBuild(): WizardRecommendAnalysisSkillsResult {
  const angularSkill: SkillShEntry = {
    source: 'owner/repo',
    skillId: 'angular',
    name: 'Angular Patterns',
    description: 'Standalone Angular guidance',
    installs: 42,
    isInstalled: false,
  };
  const rejectedSkill: SkillShEntry = {
    source: 'owner/repo',
    skillId: 'legacy-ng',
    name: 'Legacy Angular',
    description: 'Outdated NgModule patterns',
    installs: 3,
    isInstalled: false,
  };
  const angularItem = {
    kind: 'framework' as const,
    name: 'Angular',
    evidence: 'package.json',
    sourcePhase: 'project-profile',
  };
  const nxItem = {
    kind: 'pattern' as const,
    name: 'Nx Boundaries',
    evidence: 'nx.json',
    sourcePhase: 'architecture-assessment',
  };
  return {
    skills: [
      { skill: angularSkill, evidence: 'Angular', score: 100 },
      { skill: rejectedSkill, evidence: 'Angular', score: 50 },
    ],
    analysisPair: { provider: 'claude', model: 'claude-opus-4' },
    judge: {
      method: 'decision',
      counts: { decision: 2, normal: 0, notJudged: 0 },
      items: [
        {
          itemId: 'item-angular',
          item: angularItem,
          registry: 'matched',
          candidateIds: ['owner/repo/angular', 'owner/repo/legacy-ng'],
          candidateAssessments: [
            { candidateId: 'owner/repo/angular', eligible: true },
            {
              candidateId: 'owner/repo/legacy-ng',
              eligible: false,
              rejection: {
                reason: 'Targets legacy NgModules',
                stage: 'decision',
              },
            },
          ],
          outcomes: [
            {
              verdict: 'install',
              candidateId: 'owner/repo/angular',
              reason: 'Matches standalone signals architecture.',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        },
        {
          itemId: 'item-nx',
          item: nxItem,
          registry: 'no-match',
          candidateIds: [],
          candidateAssessments: [],
          outcomes: [
            {
              verdict: 'build',
              proposalId: 'prop-nx',
              reason: 'Project has custom Nx boundary tags.',
              stage: 'decision',
            },
          ],
          judgedBy: 'decision',
        },
      ],
      candidates: [
        {
          candidateId: 'owner/repo/angular',
          selectionKey: 'owner/repo/angular',
          skill: angularSkill,
          deprecated: false,
        },
        {
          candidateId: 'owner/repo/legacy-ng',
          selectionKey: 'owner/repo/legacy-ng',
          skill: rejectedSkill,
          deprecated: false,
        },
      ],
      proposals: [
        {
          proposalId: 'prop-nx',
          name: 'nx-boundaries',
          description: 'Enforce workspace library boundaries',
          itemIds: ['item-nx'],
        },
      ],
      stages: [
        {
          stage: 'decision',
          status: 'used',
          pairUsed: { provider: 'claude', model: 'claude-haiku-4' },
          itemsJudged: 2,
          invalidItemIds: [],
        },
      ],
    },
    detectedItems: [angularItem, nxItem],
    unmatchedItems: [nxItem],
    searchFailures: [],
    summarySource: 'structured',
  };
}

describe('AnalyzeSkillsPage', () => {
  afterEach(() => jest.restoreAllMocks());
  const loaded = signal<{ manifest: { runId: string; slug?: string } } | null>({
    manifest: { runId: 'run-1' },
  });
  const root = signal({ workspaceRoot: '/ws' });
  const call = jest.fn();
  const records = new Map<string, SetupRunRecord>();
  const get = (id: string) => records.get(id) ?? null;
  const runsFor = (workspacePath: string) =>
    [...records.values()].filter(
      (record) => record.workspacePath === workspacePath,
    );
  const start = jest.fn(
    (
      workflow: SetupRunWorkflow,
      workspacePath: string,
      options: SetupRunStartOptions,
    ) => {
      const live = runsFor(workspacePath).find(
        (record) =>
          record.workflow === workflow &&
          (record.status === 'running' || record.status === 'needs-input'),
      );
      if (live) return live;
      const record: SetupRunRecord = {
        id: `setup-${records.size + 1}`,
        workspacePath,
        workflow,
        status: 'running',
        step: workflow === 'skill-review' ? 'reviewing' : 'generating',
        analysisRunId: options.analysisRunId ?? null,
        parentId: options.parentId ?? null,
        backendRunId: null,
        unseen: false,
        createdAt: 0,
        updatedAt: 0,
      };
      records.set(record.id, record);
      return record;
    },
  );
  const report = (id: string, update: SetupRunReport) => {
    const record = get(id);
    if (record) Object.assign(record, update);
    return record;
  };
  const setSelection = (id: string, skillIds: readonly string[]) => {
    const record = get(id);
    if (record) record.selection = { skillIds: [...skillIds] };
  };
  const reviewSkills = jest.fn<
    ReturnType<SetupRunStore['reviewSkills']>,
    Parameters<SetupRunStore['reviewSkills']>
  >();
  const attach = jest.fn(get);
  const release = jest.fn();
  const getSkillReview = jest.fn();
  let setupStateResponse: SetupPairState;
  let recommendResponse: () => Promise<unknown>;
  const requestSettingsTab = jest.fn();
  const setCurrentView = jest.fn();

  function defaultRpcImpl(method: string): Promise<unknown> {
    if (method === 'wizard:get-setup-model') {
      return Promise.resolve({
        isSuccess: () => true,
        data: { state: setupStateResponse },
      });
    }
    if (method === 'wizard:recommend-analysis-skills') {
      return recommendResponse();
    }
    return Promise.resolve({ isSuccess: () => true, data: {} });
  }

  beforeEach(() => {
    loaded.set({ manifest: { runId: 'run-1' } });
    root.set({ workspaceRoot: '/ws' });
    setupStateResponse = { kind: 'unset', effective: DEFAULT_PAIR };
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeRecommendResult(),
      });
    call.mockReset();
    call.mockImplementation((method: string) => defaultRpcImpl(method));
    records.clear();
    start.mockClear();
    attach.mockClear();
    release.mockClear();
    getSkillReview
      .mockReset()
      .mockResolvedValue({ review: null, reviewedAt: null });
    reviewSkills.mockReset().mockImplementation(async (id) => {
      const record = get(id);
      if (!record) return null;
      const response = await call(
        'wizard:recommend-analysis-skills',
        { runId: record.analysisRunId, workspacePath: record.workspacePath },
        { timeout: 75_000 },
      );
      if (!response.isSuccess()) {
        throw Object.assign(new Error('Review failed'), {
          code: response.errorCode,
        });
      }
      if (record.status !== 'completed')
        report(id, { status: 'needs-input', step: 'selecting' });
      return response.data;
    });
    requestSettingsTab.mockReset();
    setCurrentView.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: WizardRpcService,
          useValue: { getResumableRun: jest.fn(), getSkillReview },
        },
        { provide: VSCodeService, useValue: { config: root } },
        {
          provide: AppStateManager,
          useValue: { requestSettingsTab, setCurrentView },
        },
        {
          provide: AnalysisStepStore,
          useValue: {
            loaded,
            selected: signal('saved'),
            useAnalysis: jest.fn(),
          },
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: convertToParamMap({ analysis: 'saved' }),
            },
            queryParamMap: of(convertToParamMap({ analysis: 'saved' })),
          },
        },
        { provide: Router, useValue: { navigate: jest.fn() } },
        {
          provide: SetupRunStore,
          useValue: {
            start,
            runsFor,
            get,
            attach,
            release,
            report,
            markSeen: jest.fn(),
            setSelection,
            reviewSkills,
            targetOf: (record: SetupRunRecord) => ({
              subPath: record.parentId ? ['analyze', 'guidance'] : ['guidance'],
              queryParams: { tab: record.id, analysis: record.analysisRunId },
            }),
          },
        },
      ],
    });
  });

  function primaryButton(element: HTMLElement): HTMLButtonElement {
    const button = element.querySelector(
      '[data-testid="skill-install-primary"], button[variant="primary"]',
    );
    if (!(button instanceof HTMLButtonElement))
      throw new Error('Missing primary continue button');
    return button;
  }

  function seedRoutedReview() {
    const record = start('skill-review', '/ws', { analysisRunId: 'run-1' });
    report(record.id, { status: 'needs-input', step: 'selecting' });
    setSelection(record.id, []);
    loaded.set(null);
    const params = convertToParamMap({ analysis: 'run-1', tab: record.id });
    TestBed.overrideProvider(ActivatedRoute, {
      useValue: {
        snapshot: { queryParamMap: params },
        queryParamMap: of(params),
      },
    });
    const review = makeJudgedResultWithInstallAndBuild();
    getSkillReview.mockResolvedValue({
      review,
      reviewedAt: '2026-11-28T00:00:00.000Z',
    });
    return { record, review };
  }

  it('opens a saved Setup review by run id and restores the selection without requesting recommendations', async () => {
    const { record, review } = seedRoutedReview();
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(getSkillReview).toHaveBeenCalledWith('run-1', '/ws');
    expect(call).not.toHaveBeenCalled();
    expect(reviewSkills).not.toHaveBeenCalled();
    expect(attach).toHaveBeenCalledWith(record.id);
    expect(fixture.componentInstance.summary()).toBe(review);
    expect(fixture.componentInstance.state.selectedSelectionKeys()).toEqual([]);
    expect(
      TestBed.inject(AnalysisStepStore).useAnalysis,
    ).not.toHaveBeenCalled();

    fixture.componentInstance.state.toggle('owner/repo/angular');
    fixture.destroy();
    expect(get(record.id)?.selection).toEqual({
      skillIds: ['owner/repo/angular'],
    });
    expect(release).toHaveBeenCalledWith(record.id);
  });

  it('completes the skill review and opens guidance without recording an unstarted run', async () => {
    const { record } = seedRoutedReview();
    jest.mocked(TestBed.inject(Router).navigate).mockResolvedValue(true);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    primaryButton(fixture.nativeElement).click();
    await fixture.whenStable();

    expect(
      runsFor('/ws').some((entry) => entry.workflow === 'project-guidance'),
    ).toBe(false);
    expect(get(record.id)?.status).toBe('completed');
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(
      ['/onboarding', 'analyze', 'guidance'],
      { queryParams: { analysis: 'run-1' } },
    );
  });

  it.each(['agent-generation', 'project-guidance', 'recordless'] as const)(
    'opens a review by its analysis ID from %s and sends the saved slug on Back',
    async (source) => {
      seedRoutedReview();
      const record =
        source === 'recordless'
          ? null
          : start(source, '/ws', { analysisRunId: 'run-1' });
      const params = convertToParamMap({
        analysis: 'run-1',
        ...(record ? { tab: record.id } : {}),
      });
      TestBed.overrideProvider(ActivatedRoute, {
        useValue: {
          snapshot: { queryParamMap: params },
          queryParamMap: of(params),
        },
      });
      loaded.set({ manifest: { runId: 'run-1', slug: 'saved-slug' } });
      const fixture = TestBed.createComponent(AnalyzeSkillsPage);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(getSkillReview).toHaveBeenCalledWith('run-1', '/ws');
      expect(
        TestBed.inject(AnalysisStepStore).useAnalysis,
      ).not.toHaveBeenCalled();
      await fixture.componentInstance.back();
      expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(
        ['/onboarding/analyze'],
        { queryParams: { analysis: 'saved-slug' } },
      );
    },
  );

  it('enables and runs Review again from a routed review', async () => {
    const { record } = seedRoutedReview();
    const replacement = makeJudgedResultWithInstallAndBuild();
    reviewSkills.mockResolvedValueOnce(replacement);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement;
    const button = [...element.querySelectorAll('button')].find(
      (entry) => entry.textContent?.trim() === 'Re-run skill search',
    );
    expect(button?.disabled).toBe(false);
    button?.click();
    await fixture.whenStable();

    expect(reviewSkills).toHaveBeenCalledWith(record.id, { force: true });
    expect(fixture.componentInstance.summary()).toBe(replacement);
  });

  it('keeps the prior selection when opening a different analysis interrupts it', async () => {
    const earlier = start('skill-review', '/ws', { analysisRunId: 'run-2' });
    report(earlier.id, { status: 'needs-input', step: 'selecting' });
    setSelection(earlier.id, ['owner/repo/angular']);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(get(earlier.id)).toEqual(
      expect.objectContaining({
        status: 'interrupted',
        selection: { skillIds: ['owner/repo/angular'] },
      }),
    );
    expect(start).toHaveBeenCalledWith(
      'skill-review',
      '/ws',
      expect.objectContaining({ analysisRunId: 'run-1' }),
    );
    expect(fixture.componentInstance.summary()).not.toBeNull();
  });

  it('leaves a waiting selection alone when another review is still running', async () => {
    const waiting = start('skill-review', '/ws', { analysisRunId: 'run-2' });
    report(waiting.id, { status: 'interrupted', step: 'selecting' });
    const running = start('skill-review', '/ws', { analysisRunId: 'run-3' });
    report(waiting.id, { status: 'needs-input' });
    setSelection(waiting.id, ['owner/repo/angular']);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(get(waiting.id)).toEqual(
      expect.objectContaining({
        status: 'needs-input',
        selection: { skillIds: ['owner/repo/angular'] },
      }),
    );
    expect(get(running.id)?.status).toBe('running');
    expect(reviewSkills).not.toHaveBeenCalled();
    expect(fixture.componentInstance.state.error()).toContain(
      'Wait for it to finish before opening this review.',
    );
  });

  it('attaches a new page to the review that is already in flight in Setup', async () => {
    const record = start('skill-review', '/ws', { analysisRunId: 'run-1' });
    const review = makeJudgedResultWithInstallAndBuild();
    let finish!: (review: WizardRecommendAnalysisSkillsResult) => void;
    const pending = new Promise<WizardRecommendAnalysisSkillsResult>(
      (resolve) => {
        finish = resolve;
      },
    );
    reviewSkills.mockReturnValue(pending);

    const first = TestBed.createComponent(AnalyzeSkillsPage);
    first.detectChanges();
    first.destroy();
    const second = TestBed.createComponent(AnalyzeSkillsPage);
    second.detectChanges();
    expect(second.componentInstance.state.loading()).toBe(true);
    expect(reviewSkills.mock.calls).toEqual([[record.id], [record.id]]);
    expect(getSkillReview).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(record.id);
    finish(review);
    await second.whenStable();

    expect(second.componentInstance.summary()).toBe(review);
    expect(attach.mock.calls).toEqual([[record.id], [record.id]]);
  });

  it('retains the saved review and selection when Review again fails and resets them on success', async () => {
    const record = start('skill-review', '/ws', { analysisRunId: 'run-1' });
    report(record.id, { status: 'needs-input', step: 'selecting' });
    setSelection(record.id, []);
    const review = makeJudgedResultWithInstallAndBuild();
    getSkillReview.mockResolvedValue({
      review,
      reviewedAt: '2026-11-28T00:00:00.000Z',
    });
    reviewSkills.mockRejectedValueOnce(new Error('Offline'));

    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(reviewSkills).toHaveBeenCalledWith(record.id, { force: true });
    expect(fixture.componentInstance.summary()).toBe(review);
    expect(get(record.id)?.selection).toEqual({ skillIds: [] });

    reviewSkills.mockResolvedValueOnce({
      ...makeRecommendResult(),
      summarySource: 'none',
      warning: 'The saved analysis run was not found in this workspace.',
    });
    fixture.componentInstance.retry();
    await fixture.whenStable();
    expect(fixture.componentInstance.summary()).toBe(review);
    expect(get(record.id)?.selection).toEqual({ skillIds: [] });

    const replacement = makeJudgedResultWithInstallAndBuild();
    reviewSkills.mockResolvedValueOnce(replacement);
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.summary()).toBe(replacement);
    expect(get(record.id)?.selection).toEqual({
      skillIds: ['owner/repo/angular'],
    });
  });

  it('invalidates a pending manual search on rerun without leaving searching stuck', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    let finish: () => void = () => {
      throw new Error('Search was not started');
    };
    call.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              isSuccess: () => true,
              data: { skills: [{ source: 'stale' }] },
            });
        }),
    );
    const pending = page.search('angular');
    expect(page.state.searching()).toBe(true);
    page.retry();
    expect(page.state.searching()).toBe(false);
    finish();
    await pending;
    await fixture.whenStable();
    expect(page.state.searchResults()).toEqual([]);
    expect(page.state.searching()).toBe(false);
  });

  it('starts guidance once while navigation is pending', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const router = TestBed.inject(Router);
    let finish: () => void = () => {
      throw new Error('Navigation was not started');
    };
    jest.mocked(router.navigate).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = () => resolve(true);
        }),
    );
    const first = fixture.componentInstance.preview();
    await fixture.componentInstance.preview();
    fixture.detectChanges();
    expect(primaryButton(fixture.nativeElement).disabled).toBe(true);
    expect(
      start.mock.calls.filter(([workflow]) => workflow === 'project-guidance'),
    ).toHaveLength(0);
    expect(router.navigate).toHaveBeenCalledTimes(1);
    finish();
    await first;
    expect(fixture.componentInstance.leaving()).toBe(false);
  });

  it('announces selection reset after a successful rerun', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Skill selection was reset to the new recommendations.',
    );
  });

  it.each(['empty', 'error', 'nothing selected'])(
    'continues to guidance with %s',
    async (scenario) => {
      if (scenario === 'error') {
        recommendResponse = () => Promise.reject(new Error('offline'));
      }
      const fixture = TestBed.createComponent(AnalyzeSkillsPage);
      fixture.detectChanges();
      await fixture.whenStable();
      if (scenario === 'nothing selected') {
        fixture.componentInstance.state.setRecommendations([
          {
            skill: {
              source: 'owner/repo',
              skillId: 'angular',
              name: 'Angular',
              description: 'Patterns',
              installs: 1,
              isInstalled: false,
            },
            evidence: 'Angular',
            score: 100,
          },
        ]);
        fixture.componentInstance.state.setSelectedIds(new Set());
      }
      fixture.detectChanges();
      const element: HTMLElement = fixture.nativeElement;
      const button = primaryButton(element);
      expect(button.disabled).toBe(false);
      expect(button.textContent).toContain('Continue without skills');
      expect(element.textContent).toContain('Re-run skill search');
      button.click();
      await fixture.whenStable();
      expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(
        ['/onboarding', 'analyze', 'guidance'],
        expect.objectContaining({
          queryParams: expect.objectContaining({ analysis: 'run-1' }),
        }),
      );
    },
  );

  it('continues without previewing the retained selection after a failed rerun', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    const selected = [...page.state.selectedIds()];
    expect(selected).toHaveLength(1);

    recommendResponse = () => Promise.reject(new Error('offline'));
    page.retry();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(page.loadError()).toBe(true);
    expect([...page.state.selectedIds()]).toEqual(selected);
    const primary = primaryButton(fixture.nativeElement);
    expect(primary.textContent).toContain('Continue without skills');
    primary.click();
    await fixture.whenStable();

    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(
      ['/onboarding', 'analyze', 'guidance'],
      { queryParams: { analysis: 'run-1' } },
    );
    expect(call.mock.calls.map(([method]) => method)).not.toContain(
      'wizard:preview-skills-for-consent',
    );
    expect(call.mock.calls.map(([method]) => method)).not.toContain(
      'wizard:install-skills-with-consent',
    );
  });

  it('persists no hidden retained selection when continuing after a load error', async () => {
    jest.mocked(TestBed.inject(Router).navigate).mockResolvedValue(true);
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    expect([...page.state.selectedIds()]).toEqual(['owner/repo/angular']);

    recommendResponse = () => Promise.reject(new Error('offline'));
    page.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page.loadError()).toBe(true);
    expect([...page.state.selectedIds()]).toEqual(['owner/repo/angular']);
    const review = runsFor('/ws').find(
      (record) => record.workflow === 'skill-review',
    );
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: ['owner/repo/angular'],
    });

    await page.continueToGuidance();
    expect(get(review?.id ?? '')?.selection).toEqual({ skillIds: [] });

    fixture.destroy();
    expect(get(review?.id ?? '')?.selection).toEqual({ skillIds: [] });
  });

  it('preserves a non-empty saved selection when a failed rerun is left without continuing', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    const review = runsFor('/ws').find(
      (record) => record.workflow === 'skill-review',
    );
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: ['owner/repo/angular'],
    });

    recommendResponse = () => Promise.reject(new Error('offline'));
    page.retry();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(page.loadError()).toBe(true);
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: ['owner/repo/angular'],
    });

    fixture.destroy();
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: ['owner/repo/angular'],
    });
  });

  it('skips autosave and release writes while a rerun is loading', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    const review = runsFor('/ws').find(
      (record) => record.workflow === 'skill-review',
    );
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: ['owner/repo/angular'],
    });

    let started = false;
    let finishRerun!: (value: WizardRecommendAnalysisSkillsResult) => void;
    recommendResponse = () =>
      new Promise<WizardRecommendAnalysisSkillsResult>((resolve) => {
        started = true;
        finishRerun = resolve;
      });
    page.state.setSelectedIds(
      new Set(['owner/repo/angular', 'owner/repo/stale']),
    );
    page.retry();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(started).toBe(true);
    expect(page.state.loading()).toBe(true);
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: ['owner/repo/angular'],
    });

    fixture.destroy();
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: ['owner/repo/angular'],
    });
    finishRerun(makeJudgedResultWithInstallAndBuild());
  });

  it('preserves one recommendation and one search-only pick across leave and reopen', async () => {
    const review = makeJudgedResultWithInstallAndBuild();
    recommendResponse = () =>
      Promise.resolve({ isSuccess: () => true, data: review });
    const searchSkill: SkillShEntry = {
      source: 'owner/repo',
      skillId: 'eslint',
      name: 'ESLint',
      description: 'Lint rules',
      installs: 200,
      isInstalled: false,
    };
    const first = TestBed.createComponent(AnalyzeSkillsPage);
    first.detectChanges();
    await first.whenStable();
    first.detectChanges();
    const record = runsFor('/ws').find(
      (entry) => entry.workflow === 'skill-review',
    );
    if (!record) throw new Error('Missing skill-review record');

    call.mockImplementationOnce((method: string) => {
      expect(method).toBe('wizard:search-skills');
      return Promise.resolve({
        isSuccess: () => true,
        data: { skills: [searchSkill] },
      });
    });
    await first.componentInstance.search('eslint');
    first.componentInstance.toggleSelection('owner/repo/eslint');
    first.detectChanges();

    expect(get(record.id)?.selection).toEqual({
      skillIds: ['owner/repo/angular', 'owner/repo/eslint'],
    });
    first.destroy();
    expect(get(record.id)?.selection).toEqual({
      skillIds: ['owner/repo/angular', 'owner/repo/eslint'],
    });

    getSkillReview.mockResolvedValue({
      review,
      reviewedAt: '2026-11-28T00:00:00.000Z',
    });

    const reopened = TestBed.createComponent(AnalyzeSkillsPage);
    reopened.detectChanges();
    await reopened.whenStable();
    reopened.detectChanges();

    const page2 = reopened.componentInstance;
    expect(page2.state.selectedSelectionKeys()).toEqual([
      'owner/repo/angular',
      'owner/repo/eslint',
    ]);
    expect(page2.state.pooledSelectionKeys()).toEqual(['owner/repo/angular']);
    expect(page2.state.unpooledSelectionKeys()).toEqual(['owner/repo/eslint']);
    expect(get(record.id)?.selection).toEqual({
      skillIds: ['owner/repo/angular', 'owner/repo/eslint'],
    });
    expect(primaryButton(reopened.nativeElement).textContent?.trim()).toBe(
      'Install 1 skill and continue',
    );

    call.mockImplementationOnce((method: string) => {
      expect(method).toBe('wizard:preview-skills-for-consent');
      return Promise.resolve({
        isSuccess: () => true,
        data: {
          skills: [
            {
              skillName: 'owner/repo/angular',
              contentHash: 'hash-a',
              hasScripts: false,
            },
          ],
        },
      });
    });
    primaryButton(reopened.nativeElement).click();
    await reopened.whenStable();

    expect(call).toHaveBeenCalledWith(
      'wizard:preview-skills-for-consent',
      { skills: ['owner/repo/angular'] },
      { timeout: 165_000 },
    );
    expect(page2.state.consentOpen()).toBe(true);
    expect(page2.state.preview().map((s) => s.skillName)).toEqual([
      'owner/repo/angular',
    ]);
  });

  it('keeps unresolved search picks in the draft and excludes them from consent until validated', async () => {
    const { record } = seedRoutedReview();
    setSelection(record.id, ['owner/repo/angular', 'owner/repo/remote-only']);
    let resolveSearch!: (value: unknown) => void;
    call.mockImplementationOnce(
      (method: string) =>
        new Promise((resolve) => {
          expect(method).toBe('wizard:search-skills');
          resolveSearch = resolve;
        }),
    );

    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const page = fixture.componentInstance;
    expect(get(record.id)?.selection).toEqual({
      skillIds: ['owner/repo/angular', 'owner/repo/remote-only'],
    });
    expect(page.state.pooledSelectionKeys()).toEqual(['owner/repo/angular']);
    expect(primaryButton(fixture.nativeElement).textContent?.trim()).toBe(
      'Install 1 skill and continue',
    );

    resolveSearch({
      isSuccess: () => true,
      data: {
        skills: [
          {
            source: 'owner/repo',
            skillId: 'remote-only',
            name: 'Remote Only',
            description: 'Validated from registry',
            installs: 50,
            isInstalled: false,
          },
        ],
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(page.state.pooledSelectionKeys()).toEqual([
      'owner/repo/angular',
      'owner/repo/remote-only',
    ]);
    expect(primaryButton(fixture.nativeElement).textContent?.trim()).toBe(
      'Install 2 skills and continue',
    );
  });

  it('commits only the submitted install keys when deferred search resolves after consent opens', async () => {
    const { record } = seedRoutedReview();
    setSelection(record.id, ['owner/repo/angular', 'owner/repo/remote-only']);
    jest.mocked(TestBed.inject(Router).navigate).mockResolvedValue(true);
    let resolveSearch!: (value: unknown) => void;
    call.mockImplementation((method: string) => {
      if (method === 'wizard:search-skills') {
        return new Promise((resolve) => {
          resolveSearch = resolve;
        });
      }
      if (method === 'wizard:preview-skills-for-consent') {
        return Promise.resolve({
          isSuccess: () => true,
          data: {
            skills: [
              {
                skillName: 'owner/repo/angular',
                files: [],
                scriptFiles: [],
                contentHash: 'hash-a',
                hasScripts: false,
              },
            ],
          },
        });
      }
      if (method === 'wizard:install-skills-with-consent') {
        return Promise.resolve({
          isSuccess: () => true,
          data: {
            success: true,
            installed: ['owner/repo/angular'],
            workspacePath: '/ws',
          },
        });
      }
      return defaultRpcImpl(method);
    });

    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const page = fixture.componentInstance;
    expect(primaryButton(fixture.nativeElement).textContent?.trim()).toBe(
      'Install 1 skill and continue',
    );

    primaryButton(fixture.nativeElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(page.state.consentOpen()).toBe(true);
    expect(page.state.preview().map((s) => s.skillName)).toEqual([
      'owner/repo/angular',
    ]);

    resolveSearch({
      isSuccess: () => true,
      data: {
        skills: [
          {
            source: 'owner/repo',
            skillId: 'remote-only',
            name: 'Remote Only',
            description: 'Validated from registry',
            installs: 50,
            isInstalled: false,
          },
        ],
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    await page.install();
    expect(call).toHaveBeenCalledWith(
      'wizard:install-skills-with-consent',
      expect.objectContaining({
        skills: ['owner/repo/angular'],
      }),
      expect.anything(),
    );

    fixture.destroy();
    expect(get(record.id)).toEqual(
      expect.objectContaining({
        status: 'completed',
        selection: { skillIds: ['owner/repo/angular'] },
      }),
    );
  });

  it('ignores late search resolution after explicit continuation commits the review', async () => {
    const { record } = seedRoutedReview();
    setSelection(record.id, ['owner/repo/remote-only']);
    jest.mocked(TestBed.inject(Router).navigate).mockResolvedValue(true);
    let resolveSearch!: (value: unknown) => void;
    call.mockImplementation((method: string) => {
      if (method === 'wizard:search-skills') {
        return new Promise((resolve) => {
          resolveSearch = resolve;
        });
      }
      return defaultRpcImpl(method);
    });

    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const page = fixture.componentInstance;
    expect(primaryButton(fixture.nativeElement).textContent?.trim()).toBe(
      'Continue without skills',
    );
    primaryButton(fixture.nativeElement).click();
    await fixture.whenStable();

    resolveSearch({
      isSuccess: () => true,
      data: {
        skills: [
          {
            source: 'owner/repo',
            skillId: 'remote-only',
            name: 'Remote Only',
            description: 'Validated late',
            installs: 50,
            isInstalled: false,
          },
        ],
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(page.state.retainedSearchResults()).toEqual([]);
    fixture.destroy();
    expect(get(record.id)?.selection).toEqual({ skillIds: [] });
  });

  it('persists no retained selection when the pool is empty', async () => {
    jest.mocked(TestBed.inject(Router).navigate).mockResolvedValue(true);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.state.setSelectedIds(new Set(['owner/repo/old-skill']));
    fixture.detectChanges();

    primaryButton(fixture.nativeElement).click();
    await fixture.whenStable();

    const review = runsFor('/ws').find(
      (record) => record.workflow === 'skill-review',
    );
    fixture.destroy();
    expect(get(review?.id ?? '')?.selection).toEqual({ skillIds: [] });
  });

  it('persists an empty selection when continuing without skills with only an unresolved pick', async () => {
    const { record } = seedRoutedReview();
    setSelection(record.id, ['owner/repo/remote-only']);
    jest.mocked(TestBed.inject(Router).navigate).mockResolvedValue(true);
    call.mockImplementation((method: string) =>
      method === 'wizard:search-skills'
        ? Promise.reject(new Error('offline'))
        : defaultRpcImpl(method),
    );

    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const button = primaryButton(fixture.nativeElement);
    expect(button.textContent?.trim()).toBe('Continue without skills');
    button.click();
    await fixture.whenStable();

    fixture.destroy();
    expect(get(record.id)).toEqual(
      expect.objectContaining({
        status: 'completed',
        selection: { skillIds: [] },
      }),
    );
  });

  it('persists only installed pooled keys for a mixed selection when unresolved lookup fails', async () => {
    const { record } = seedRoutedReview();
    setSelection(record.id, ['owner/repo/angular', 'owner/repo/remote-only']);
    jest.mocked(TestBed.inject(Router).navigate).mockResolvedValue(true);
    call.mockImplementation((method: string) => {
      if (method === 'wizard:search-skills') {
        return Promise.reject(new Error('offline'));
      }
      if (method === 'wizard:preview-skills-for-consent') {
        return Promise.resolve({
          isSuccess: () => true,
          data: {
            skills: [
              {
                skillName: 'owner/repo/angular',
                files: [],
                scriptFiles: [],
                contentHash: 'hash-a',
                hasScripts: false,
              },
            ],
          },
        });
      }
      if (method === 'wizard:install-skills-with-consent') {
        return Promise.resolve({
          isSuccess: () => true,
          data: {
            success: true,
            installed: ['owner/repo/angular'],
            workspacePath: '/ws',
          },
        });
      }
      return defaultRpcImpl(method);
    });

    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const page = fixture.componentInstance;
    expect(primaryButton(fixture.nativeElement).textContent?.trim()).toBe(
      'Install 1 skill and continue',
    );
    primaryButton(fixture.nativeElement).click();
    await fixture.whenStable();
    expect(page.state.consentOpen()).toBe(true);

    await page.install();
    fixture.destroy();
    expect(get(record.id)).toEqual(
      expect.objectContaining({
        status: 'completed',
        selection: { skillIds: ['owner/repo/angular'] },
      }),
    );
  });

  it('commits an empty selection when Skip skills is clicked with a pooled recommendation selected', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    jest.mocked(TestBed.inject(Router).navigate).mockResolvedValue(true);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const page = fixture.componentInstance;
    expect(page.state.pooledSelectionKeys()).toEqual(['owner/repo/angular']);
    const review = runsFor('/ws').find(
      (record) => record.workflow === 'skill-review',
    );
    expect(review).toBeDefined();

    const skip = fixture.nativeElement.querySelector('[data-selection-skip]');
    expect(skip).toBeInstanceOf(HTMLButtonElement);
    (skip as HTMLButtonElement).click();
    await fixture.whenStable();

    const calledMethods = call.mock.calls.map(([method]) => method);
    expect(calledMethods).not.toContain('wizard:preview-skills-for-consent');
    expect(calledMethods).not.toContain('wizard:install-skills-with-consent');

    fixture.destroy();
    expect(get(review?.id ?? '')).toEqual(
      expect.objectContaining({
        status: 'completed',
        selection: { skillIds: [] },
      }),
    );
  });

  it('keeps consent closed when preview returns duplicate skill rows', async () => {
    seedRoutedReview();
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    page.state.setSelectedIds(
      new Set(['owner/repo/angular', 'owner/repo/legacy-ng']),
    );
    fixture.detectChanges();
    call.mockImplementationOnce((method: string) => {
      expect(method).toBe('wizard:preview-skills-for-consent');
      return Promise.resolve({
        isSuccess: () => true,
        data: {
          skills: [
            {
              skillName: 'owner/repo/angular',
              files: [],
              scriptFiles: [],
              contentHash: 'hash-1',
              hasScripts: false,
            },
            {
              skillName: 'owner/repo/angular',
              files: [],
              scriptFiles: [],
              contentHash: 'hash-2',
              hasScripts: false,
            },
          ],
        },
      });
    });

    primaryButton(fixture.nativeElement).click();
    await fixture.whenStable();

    expect(page.state.consentOpen()).toBe(false);
    expect(page.state.stage()).toBe('review');
    expect(page.state.error()).toBe('Could not preview skills. Try again.');
  });

  it('previews only selected keys that exist in the pool', async () => {
    seedRoutedReview();
    jest.mocked(TestBed.inject(Router).navigate).mockResolvedValue(true);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    page.state.setSelectedIds(
      new Set(['owner/repo/angular', 'owner/repo/stale']),
    );
    fixture.detectChanges();
    call.mockImplementationOnce((method: string) => {
      expect(method).toBe('wizard:preview-skills-for-consent');
      return Promise.resolve({
        isSuccess: () => true,
        data: {
          skills: [
            {
              skillName: 'owner/repo/angular',
              contentHash: 'hash',
              hasScripts: false,
            },
          ],
        },
      });
    });

    primaryButton(fixture.nativeElement).click();
    await fixture.whenStable();

    expect(call).toHaveBeenCalledWith(
      'wizard:preview-skills-for-consent',
      { skills: ['owner/repo/angular'] },
      { timeout: 165_000 },
    );
    expect(page.state.stage()).toBe('consent');
    expect(page.state.consentOpen()).toBe(true);
    expect(page.state.preview()).toEqual([
      {
        skillName: 'owner/repo/angular',
        contentHash: 'hash',
        hasScripts: false,
      },
    ]);
    expect(page.state.error()).toBeNull();
  });

  it('reviews selected skills, installs with consent, and continues to guidance', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect([...fixture.componentInstance.state.selectedIds()]).toEqual([
      'owner/repo/angular',
    ]);
    const element: HTMLElement = fixture.nativeElement;
    const button = primaryButton(element);
    expect(button.disabled).toBe(false);
    call.mockImplementationOnce((method: string) => {
      expect(method).toBe('wizard:preview-skills-for-consent');
      return Promise.resolve({
        isSuccess: () => true,
        data: {
          skills: [
            {
              skillName: 'owner/repo/angular',
              contentHash: 'hash',
              hasScripts: false,
            },
          ],
        },
      });
    });
    button.click();
    await fixture.whenStable();
    expect(call).toHaveBeenCalledWith(
      'wizard:preview-skills-for-consent',
      { skills: ['owner/repo/angular'] },
      { timeout: 165_000 },
    );
    expect(fixture.componentInstance.state.stage()).toBe('consent');
    call.mockImplementationOnce((method: string, params: unknown) => {
      expect(method).toBe('wizard:install-skills-with-consent');
      expect(params).toEqual({
        skills: ['owner/repo/angular'],
        consentRecords: [],
        workspacePath: '/ws',
        installRunId: expect.any(String),
      });
      return Promise.resolve({
        isSuccess: () => true,
        data: {
          success: true,
          installed: ['owner/repo/angular'],
          workspacePath: '/ws',
        },
      });
    });
    await fixture.componentInstance.install();
    const review = runsFor('/ws').find(
      (record) => record.workflow === 'skill-review',
    );
    expect(review).toEqual(
      expect.objectContaining({
        status: 'completed',
        selection: { skillIds: ['owner/repo/angular'] },
      }),
    );
    expect(start).not.toHaveBeenCalledWith(
      'project-guidance',
      expect.anything(),
      expect.anything(),
    );
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(
      ['/onboarding', 'analyze', 'guidance'],
      expect.anything(),
    );
  });

  it.each([false, true])(
    'shows confirmed installs when selection saving fails or installation is cancelled (cancelled %s)',
    async (cancelled) => {
      const fixture = TestBed.createComponent(AnalyzeSkillsPage);
      fixture.detectChanges();
      await fixture.whenStable();
      const page = fixture.componentInstance;
      page.state.openConsent([
        {
          skillName: 'owner/repo/one',
          files: [],
          scriptFiles: [],
          hasScripts: false,
          contentHash: 'hash',
        },
      ]);
      call.mockResolvedValueOnce({
        isSuccess: () => true,
        data: {
          success: false,
          cancelled,
          installed: ['owner/repo/one'],
          workspacePath: '/ws',
          reason: 'Could not save workspace skill selection.',
        },
      });
      await page.install();
      fixture.detectChanges();
      const text = (fixture.nativeElement as HTMLElement).textContent;
      expect(text).toContain('Installed skills: owner/repo/one.');
      expect(text).toContain('Could not save workspace skill selection.');
      if (cancelled)
        expect(text).toContain('Skill installation was cancelled.');
      expect(page.skillsInstalled()).toBe(false);
      expect(page.state.stage()).toBe('review');
      expect(TestBed.inject(Router).navigate).not.toHaveBeenCalled();
    },
  );

  it.each(['workspace switch', 'destroy'])(
    'cancels the active install on %s and ignores its late response',
    async (scenario) => {
      const fixture = TestBed.createComponent(AnalyzeSkillsPage);
      fixture.detectChanges();
      await fixture.whenStable();
      const router = TestBed.inject(Router);
      const page = fixture.componentInstance;
      page.state.openConsent([
        {
          skillName: 'owner/repo/one',
          files: [],
          scriptFiles: [],
          hasScripts: false,
          contentHash: 'hash',
        },
      ]);
      let finish!: (value: unknown) => void;
      const reply = new Promise((resolve) => {
        finish = resolve;
      });
      call.mockReturnValueOnce(reply);
      const pending = page.install();
      const install = call.mock.lastCall?.[1] as { installRunId: string };
      expect(install.installRunId).toEqual(expect.any(String));
      if (scenario === 'destroy') fixture.destroy();
      else {
        root.set({ workspaceRoot: '/other' });
        loaded.set(null);
        fixture.detectChanges();
      }
      expect(call).toHaveBeenCalledWith('wizard:cancel-skill-install', {
        installRunId: install.installRunId,
      });
      finish({
        isSuccess: () => true,
        data: {
          success: true,
          installed: ['owner/repo/one'],
          workspacePath: '/ws',
        },
      });
      await pending;
      expect(page.state.installed()).toEqual([]);
      expect(router.navigate).not.toHaveBeenCalled();
    },
  );

  it('does not apply install effects reported for another workspace', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.state.openConsent([
      {
        skillName: 'owner/repo/one',
        files: [],
        scriptFiles: [],
        hasScripts: false,
        contentHash: 'hash',
      },
    ]);
    call.mockResolvedValueOnce({
      isSuccess: () => true,
      data: {
        success: true,
        installed: ['owner/repo/one'],
        workspacePath: '/other',
      },
    });

    await page.install();

    expect(call).toHaveBeenCalledWith(
      'wizard:install-skills-with-consent',
      expect.objectContaining({ workspacePath: '/ws' }),
      { timeout: 165_000 },
    );
    expect(page.state.installed()).toEqual([]);
    expect(page.skillsInstalled()).toBe(false);
    expect(page.state.stage()).toBe('review');
    expect(TestBed.inject(Router).navigate).not.toHaveBeenCalled();
  });

  it('blocks consent preview and duplicate re-runs during Setup preflight, then protects open consent', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    const element = fixture.nativeElement as HTMLElement;
    const rerun = element.querySelector<HTMLButtonElement>(
      '[data-testid="rerun-skill-search"]',
    );
    if (!rerun) throw new Error('Missing Re-run action');
    call.mockClear();
    let settleSetup!: (value: unknown) => void;
    const setup = new Promise((resolve) => {
      settleSetup = resolve;
    });
    call.mockReturnValueOnce(setup);
    const result = await recommendResponse();
    let settleRecommendation!: (value: unknown) => void;
    const recommendation = new Promise((resolve) => {
      settleRecommendation = resolve;
    });
    recommendResponse = () => recommendation;

    rerun.click();
    fixture.detectChanges();
    expect(rerun.disabled).toBe(true);
    expect(primaryButton(element).disabled).toBe(true);
    primaryButton(element).click();
    await page.preview();
    page.retry();
    expect(call.mock.calls).toEqual([['wizard:get-setup-model', {}]]);
    expect(page.state.consentOpen()).toBe(false);

    settleSetup({ isSuccess: () => true, data: { state: setupStateResponse } });
    await setup;
    settleRecommendation(result);
    await recommendation;
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page.state.loading()).toBe(false);
    const skills = [
      {
        skillName: 'owner/repo/angular',
        contentHash: 'hash',
        hasScripts: false,
        files: [],
        scriptFiles: [],
      },
    ];
    call.mockResolvedValueOnce({ isSuccess: () => true, data: { skills } });
    await page.preview();
    fixture.detectChanges();
    expect(page.state.stage()).toBe('consent');
    expect(rerun.disabled).toBe(true);
    page.retry();
    expect(page.state.preview()).toEqual(skills);
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'wizard:get-setup-model',
      'wizard:recommend-analysis-skills',
      'wizard:preview-skills-for-consent',
    ]);

    let settleInstallation!: (value: unknown) => void;
    call.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settleInstallation = resolve;
        }),
    );
    const installation = page.install();
    expect(page.state.stage()).toBe('installing');
    page.retry();
    expect(page.state.preview()).toEqual(skills);
    expect(call).toHaveBeenCalledTimes(4);
    settleInstallation({
      isSuccess: () => true,
      data: {
        success: true,
        installed: ['owner/repo/angular'],
        workspacePath: '/ws',
      },
    });
    await installation;
  });

  it('loads recommendations for the completed run and drops responses after workspace change', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(call).toHaveBeenCalledWith('wizard:get-setup-model', {});
    expect(call).toHaveBeenCalledWith(
      'wizard:recommend-analysis-skills',
      { runId: 'run-1', workspacePath: '/ws' },
      { timeout: 75_000 },
    );
    expect(fixture.componentInstance.summary()?.detectedItems[0].name).toBe(
      'Angular',
    );
    root.set({ workspaceRoot: '/other' });
    fixture.detectChanges();
    await fixture.whenStable();
    const recommendCalls = call.mock.calls.filter(
      ([method]) => method === 'wizard:recommend-analysis-skills',
    );
    expect(recommendCalls).toHaveLength(2);
  });

  it('shows the error when no analysis is loaded', async () => {
    loaded.set(null);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.state.error()).toBe(
      'Choose a completed analysis first.',
    );
    expect(call).not.toHaveBeenCalled();
    const buttons: NodeListOf<HTMLButtonElement> =
      fixture.nativeElement.querySelectorAll('button');
    const rerun = Array.from(buttons).find((button) =>
      button.textContent?.includes('Re-run skill search'),
    );
    expect(rerun?.disabled).toBe(true);
    loaded.set({ manifest: { runId: 'run-1' } });
  });

  it('restores the analysis directory for a resumed generation route', async () => {
    loaded.set(null);
    const useAnalysis = jest.fn().mockResolvedValue('loaded');
    const query = convertToParamMap({ run: 'generation-1' });
    TestBed.overrideProvider(AnalysisStepStore, {
      useValue: { loaded, selected: signal(null), useAnalysis },
    });
    TestBed.overrideProvider(ActivatedRoute, {
      useValue: {
        snapshot: { queryParamMap: query },
        queryParamMap: of(query),
      },
    });
    TestBed.overrideProvider(WizardRpcService, {
      useValue: {
        getResumableRun: jest.fn().mockResolvedValue({
          generation: {
            runId: 'generation-1',
            analysisDirectory: '/ws/.ptah/analysis/saved',
          },
        }),
      },
    });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(useAnalysis).toHaveBeenCalledWith('saved');
    loaded.set({ manifest: { runId: 'run-1' } });
  });

  it('keeps cards visible while preparing consent and resets preview helper on selection changes', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    let finish: () => void = () => {
      throw new Error('Preview not started');
    };
    call.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              isSuccess: () => true,
              data: {
                skills: [
                  {
                    skillName: 'owner/repo/angular',
                    files: ['SKILL.md'],
                    scriptFiles: ['run.sh'],
                    hasScripts: true,
                    contentHash: 'abc',
                  },
                ],
              },
            });
        }),
    );
    const pending = page.preview();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(page.state.previewing()).toBe(true);
    expect(page.state.loading()).toBe(false);
    expect(
      element.querySelectorAll(
        '[data-testid="skill-candidate-row"], ptah-stack-skill-table td[ptahColumn="skill"] input[type="checkbox"]',
      ).length,
    ).toBeGreaterThanOrEqual(1);
    expect(primaryButton(element).textContent).toContain(
      'Preparing install\u2026',
    );
    finish();
    await pending;
    fixture.detectChanges();
    expect(page.state.previewing()).toBe(false);
    expect(page.state.previewScriptCount()).toBe(1);
    page.toggleSelection('owner/repo/angular');
    expect(page.state.previewScriptCount()).toBeNull();
  });

  it('runs a registry search for an unmatched item and clears the reset notice on selection change', async () => {
    const unmatchedItem = {
      kind: 'library' as const,
      name: 'Unmatched',
      evidence: 'package.json',
      sourcePhase: 'profile',
    };
    const foundSkill: SkillShEntry = {
      source: 'owner/repo',
      skillId: 'unmatched-helper',
      name: 'Unmatched Helper',
      description: 'Found via item search',
      installs: 5,
      isInstalled: false,
    };
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeRecommendResult({
          detectedItems: [unmatchedItem],
          unmatchedItems: [unmatchedItem],
        }),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    call.mockImplementationOnce((method: string, params: unknown) => {
      if (method === 'wizard:search-skills') {
        expect(params).toEqual({ query: 'Unmatched' });
        return Promise.resolve({
          isSuccess: () => true,
          data: { skills: [foundSkill] },
        });
      }
      return defaultRpcImpl(method);
    });
    element
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Details for Unmatched"]',
      )
      ?.click();
    fixture.detectChanges();
    [...element.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Search for Unmatched'))
      ?.click();
    await fixture.whenStable();
    expect(call).toHaveBeenCalledWith('wizard:search-skills', {
      query: 'Unmatched',
    });
    expect(
      fixture.componentInstance.state
        .itemSearchResultsByItemId()
        .get('library:Unmatched:0'),
    ).toEqual([foundSkill]);
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.textContent).toContain('Skill selection was reset');
    fixture.componentInstance.toggleSelection('owner/repo/one');
    fixture.detectChanges();
    expect(element.textContent).not.toContain('Skill selection was reset');
  });

  it('keeps selected metadata editable in the compact disclosure across searches and Clear', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    const first: SkillShEntry = {
      source: 'owner/repo',
      skillId: 'first',
      name: 'First search skill',
      description: '',
      installs: 0,
      isInstalled: false,
    };
    const second: SkillShEntry = {
      ...first,
      skillId: 'second',
      name: 'Second search skill',
    };
    page.state.setSearchResults([first]);
    page.toggleSelection('owner/repo/first');
    call.mockResolvedValueOnce({
      isSuccess: () => true,
      data: { skills: [second] },
    });
    await page.search('second');
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const rail = fixture.debugElement.query(
      By.directive(SkillSelectionRailComponent),
    );
    const selection = rail.injector.get(SkillSelectionRailComponent);
    jest.spyOn(selection, 'responsive').mockReturnValue(false);
    jest.spyOn(selection, 'layout').mockReturnValue('rail');
    rail.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
    expect(
      element.querySelector('[data-selected-list]')?.textContent,
    ).toContain('First search skill');
    expect(
      element.querySelector('[aria-label="Search results skills"]')
        ?.textContent,
    ).not.toContain('First search skill');
    page.clearSearch();
    fixture.detectChanges();
    expect(
      element.querySelector('[aria-label="Search results skills"]'),
    ).toBeNull();
    expect(
      element.querySelector('[data-selected-list]')?.textContent,
    ).toContain('First search skill');
    element
      .querySelector<HTMLButtonElement>(
        '[aria-label="Remove First search skill"]',
      )
      ?.click();
    expect(page.state.selectedIds().size).toBe(0);
  });

  it.each(['cancel', 'partial', 'throw'])(
    'closes consent and returns focus on %s',
    async (scenario) => {
      const fixture = TestBed.createComponent(AnalyzeSkillsPage);
      fixture.detectChanges();
      await fixture.whenStable();
      const page = fixture.componentInstance;
      page.state.setSelectedIds(new Set(['owner/repo/one']));
      page.state.openConsent([
        {
          skillName: 'owner/repo/one',
          files: [],
          scriptFiles: [],
          hasScripts: false,
          contentHash: 'hash',
        },
      ]);
      fixture.detectChanges();
      const button = (
        fixture.nativeElement as HTMLElement
      ).querySelector<HTMLElement>('[data-testid="skill-install-primary"]');
      if (!button) throw new Error('Missing primary');
      const dialog = overlay().querySelector<HTMLElement>(
        '[role="dialog"][aria-labelledby="skill-consent-title"]',
      );
      if (!dialog) throw new Error('Missing consent dialog');
      const nativeFocus = HTMLElement.prototype.focus;
      const focus = jest
        .spyOn(HTMLElement.prototype, 'focus')
        .mockImplementation(function (
          this: HTMLElement,
          options?: FocusOptions,
        ) {
          if (dialog.isConnected && !dialog.contains(this)) return;
          nativeFocus.call(this, options);
        });
      dialog.querySelector<HTMLButtonElement>('button')?.focus();
      if (scenario === 'cancel') page.closeConsent();
      else {
        if (scenario === 'throw')
          call.mockRejectedValueOnce(new Error('offline'));
        else
          call.mockResolvedValueOnce({
            isSuccess: () => true,
            data: { success: false, installed: [], workspacePath: '/ws' },
          });
        TestBed.inject(Router).navigate = jest.fn().mockResolvedValue(false);
        await page.install();
      }
      await fixture.whenStable();
      fixture.detectChanges();
      expect(page.state.stage()).toBe('review');
      expect(page.state.selectedIds().has('owner/repo/one')).toBe(true);
      expect(dialog.isConnected).toBe(false);
      expect(document.activeElement).toBe(button);
      focus.mockRestore();
    },
  );

  it.each(['reject', 'false'])(
    'retries navigation after successful installation without reinstalling (%s)',
    async (failure) => {
      const fixture = TestBed.createComponent(AnalyzeSkillsPage);
      fixture.detectChanges();
      await fixture.whenStable();
      const page = fixture.componentInstance;
      page.state.setSelectedIds(new Set(['owner/repo/one']));
      page.state.openConsent([
        {
          skillName: 'owner/repo/one',
          files: [],
          scriptFiles: [],
          hasScripts: false,
          contentHash: 'hash',
        },
      ]);
      fixture.detectChanges();
      call.mockResolvedValueOnce({
        isSuccess: () => true,
        data: {
          success: true,
          installed: ['owner/repo/one'],
          workspacePath: '/ws',
        },
      });
      const navigate = jest.spyOn(TestBed.inject(Router), 'navigate');
      if (failure === 'reject')
        navigate.mockRejectedValueOnce(new Error('guard failed'));
      else navigate.mockResolvedValueOnce(false);
      await page.install();
      await fixture.whenStable();
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      expect(page.state.installed()).toEqual(['owner/repo/one']);
      expect(page.state.stage()).toBe('review');
      expect(
        overlay().querySelector(
          '[role="dialog"][aria-labelledby="skill-consent-title"]',
        ),
      ).toBeNull();
      expect(element.textContent).toContain(
        'Skills are installed. Could not open the next step. Try again.',
      );
      expect(
        element.querySelector('[data-testid="skill-install-primary"]'),
      ).toBeNull();
      const callsAfterInstall = call.mock.calls.length;
      await page.install();
      expect(call).toHaveBeenCalledTimes(callsAfterInstall);
      navigate.mockResolvedValueOnce(true);
      const retryBtn = [...element.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Continue to Project guidance'),
      );
      expect(retryBtn).toBeDefined();
      retryBtn?.click();
      await fixture.whenStable();
      expect(navigate).toHaveBeenCalledTimes(2);
      expect(call).toHaveBeenCalledTimes(callsAfterInstall);
    },
  );

  it('handles rejected navigation when continuing without skills and restores editable autosave', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const review = runsFor('/ws').find(
      (record) => record.workflow === 'skill-review',
    );
    expect(review).toBeDefined();
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: [],
    });

    jest
      .spyOn(TestBed.inject(Router), 'navigate')
      .mockRejectedValueOnce(new Error('guard failed'));
    await fixture.componentInstance.continueToGuidance();
    fixture.detectChanges();
    expect(fixture.componentInstance.state.error()).toBe(
      'Could not open Project guidance. Try again.',
    );
    expect(fixture.componentInstance.leaving()).toBe(false);
    expect(get(review?.id ?? '')).toEqual(
      expect.objectContaining({
        status: 'needs-input',
        selection: { skillIds: [] },
      }),
    );

    const page = fixture.componentInstance;
    page.state.setSearchResults([
      {
        source: 'owner/repo',
        skillId: 'eslint',
        name: 'ESLint',
        description: 'Lint rules',
        installs: 20,
        isInstalled: false,
      },
    ]);
    page.toggleSelection('owner/repo/eslint');
    fixture.detectChanges();
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: ['owner/repo/eslint'],
    });

    fixture.destroy();
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: ['owner/repo/eslint'],
    });
  });

  it('restores editable autosave when navigation returns false after clicking Skip skills', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const review = runsFor('/ws').find(
      (record) => record.workflow === 'skill-review',
    );
    expect(review).toBeDefined();

    jest.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValueOnce(false);
    const skip = fixture.nativeElement.querySelector('[data-selection-skip]');
    expect(skip).toBeInstanceOf(HTMLButtonElement);
    (skip as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.state.error()).toBe(
      'Could not open Project guidance. Try again.',
    );
    expect(get(review?.id ?? '')).toEqual(
      expect.objectContaining({
        status: 'needs-input',
        selection: { skillIds: ['owner/repo/angular'] },
      }),
    );

    const page = fixture.componentInstance;
    page.state.setSearchResults([
      {
        source: 'owner/repo',
        skillId: 'eslint',
        name: 'ESLint',
        description: 'Lint rules',
        installs: 20,
        isInstalled: false,
      },
    ]);
    page.toggleSelection('owner/repo/angular');
    page.toggleSelection('owner/repo/eslint');
    fixture.detectChanges();
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: ['owner/repo/eslint'],
    });

    fixture.destroy();
    expect(get(review?.id ?? '')?.selection).toEqual({
      skillIds: ['owner/repo/eslint'],
    });
  });

  it('recovers from preview failure without a load retry or selection loss (GAP 58)', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    // The selected candidate must exist in the review pool: stale retained
    // keys are not previewed (issue #1636 M3).
    page.state.setSearchResults([
      {
        source: 'owner/repo',
        skillId: 'one',
        name: 'One',
        description: 'One description',
        installs: 1,
        isInstalled: false,
      },
    ]);
    page.state.setSelectedIds(new Set(['owner/repo/one']));
    call.mockRejectedValueOnce(new Error('offline'));
    await page.preview();
    fixture.detectChanges();
    expect(page.state.previewing()).toBe(false);
    expect(page.loadError()).toBe(false);
    expect(page.state.error()).toBe('Could not preview skills. Try again.');
    expect(page.state.selectedIds().size).toBe(1);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        'ptah-state-panel[state="error"]',
      ),
    ).toBeNull();
    call.mockResolvedValueOnce({
      isSuccess: () => true,
      data: {
        skills: [
          {
            skillName: 'owner/repo/one',
            files: [],
            scriptFiles: [],
            hasScripts: false,
            contentHash: 'hash',
          },
        ],
      },
    });
    await page.preview();
    expect(page.state.stage()).toBe('consent');
  });

  it('exposes read-only store signals with methods as the only public writers', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    expect('set' in fixture.componentInstance.loadError).toBe(false);
    const state = fixture.componentInstance.state;
    expect('set' in state.stage).toBe(false);
    expect('set' in state.selectedIds).toBe(false);
    expect('set' in state.searchResults).toBe(false);
    state.setIntent('A team');
    expect(state.intent()).toBe('A team');
  });

  it('requires a workspace and loads automatically when one becomes available', async () => {
    root.set({ workspaceRoot: '' });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.canRetry()).toBe(false);
    expect(fixture.componentInstance.state.error()).toBe(
      'Open a workspace to find skills.',
    );
    fixture.componentInstance.retry();
    expect(call).not.toHaveBeenCalled();
    root.set({ workspaceRoot: '/ws' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(call).toHaveBeenCalledWith(
      'wizard:recommend-analysis-skills',
      { runId: 'run-1', workspacePath: '/ws' },
      { timeout: 75_000 },
    );
  });

  it('clears old matches on failed searches and retains selected metadata separately', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    const skill: SkillShEntry = {
      source: 'owner/repo',
      skillId: 'eslint',
      name: 'ESLint',
      description: '',
      installs: 0,
      isInstalled: false,
    };
    page.state.setSearchResults([skill]);
    page.state.toggle('owner/repo/eslint');
    call.mockRejectedValueOnce(new Error('offline'));
    await page.search('pytest');
    expect(page.state.searchResults()).toEqual([]);
    expect(page.state.retainedSearchResults()).toEqual([skill]);
    page.state.toggle('owner/repo/eslint');
    page.state.setSearchResults([]);
    expect(page.state.retainedSearchResults()).toEqual([]);
  });

  it('reuses the guidance record after navigation fails and ignores stale failures (GAP 63)', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const router = TestBed.inject(Router);
    jest.spyOn(router, 'navigate').mockResolvedValue(false);
    await fixture.componentInstance.continueToGuidance();
    await fixture.componentInstance.continueToGuidance();
    expect(router.navigate).toHaveBeenCalledTimes(2);
    expect(jest.mocked(router.navigate).mock.calls[0]).toEqual(
      jest.mocked(router.navigate).mock.calls[1],
    );
    let finish: (value: boolean) => void = () => {
      throw new Error('navigation not started');
    };
    jest.spyOn(router, 'navigate').mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const pending = fixture.componentInstance.continueToGuidance();
    loaded.set({ manifest: { runId: 'run-2' } });
    fixture.detectChanges();
    await fixture.whenStable();
    finish(false);
    await pending;
    expect(fixture.componentInstance.state.error()).toBeNull();
  });

  it('pre-selects only valid install verdicts via applyRecommendationResult and records/clears the run pill', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const runPill = TestBed.inject(OnboardingRunPillService);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    expect([...page.state.selectedIds()]).toEqual(['owner/repo/angular']);
    expect(page.state.selectedIds().has('owner/repo/legacy-ng')).toBe(false);
    expect(runPill.badges()).toEqual([
      {
        key: 'analysis',
        label: 'Analysis',
        pair: 'claude / claude-opus-4',
        status: 'used',
      },
      {
        key: 'decision',
        label: 'Decision stage',
        pair: 'claude / claude-haiku-4',
        status: 'used',
      },
    ]);
    // Re-run preserves immutable analysisPair (R14) while updating stages
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: {
          ...makeJudgedResultWithInstallAndBuild(),
          analysisPair: { provider: 'openai', model: 'gpt-5' },
        },
      });
    page.retry();
    await fixture.whenStable();
    expect(runPill.badges()[0]).toEqual({
      key: 'analysis',
      label: 'Analysis',
      pair: 'claude / claude-opus-4',
      status: 'used',
    });
    fixture.destroy();
    expect(runPill.badges()).toEqual([]);
  });

  it('keeps the previous judged grid visible without loading skeletons during Re-run (GAP 25)', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain('Angular Patterns');
    let finishRerun: () => void = () => {
      throw new Error('Rerun did not start');
    };
    recommendResponse = () =>
      new Promise((resolve) => {
        finishRerun = () =>
          resolve({
            isSuccess: () => true,
            data: makeJudgedResultWithInstallAndBuild(),
          });
      });
    fixture.componentInstance.retry();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(fixture.componentInstance.state.loading()).toBe(true);
    expect(element.textContent).toContain('Angular Patterns');
    expect(element.querySelectorAll('ptah-skeleton')).toHaveLength(0);
    finishRerun();
    await fixture.whenStable();
  });

  it('settles draft preview by revision/seq, handles generation failure safely, and drops stale preview responses', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    const review = fixture.debugElement.query(
      By.directive(StackSkillReviewComponent),
    ).componentInstance as StackSkillReviewComponent;
    const opened = page.state.openProposalDraft('prop-nx');
    if (opened.status !== 'ok') throw new Error('Draft failed to open');
    const firstRev = opened.draft.revision;
    const firstSeq = opened.draft.previewRequestSeq;
    let resolveStale!: (value: unknown) => void;
    call.mockImplementationOnce(
      (method: string) =>
        new Promise((resolve) => {
          expect(method).toBe('wizard:generate-skill-draft');
          resolveStale = resolve;
        }),
    );
    review.draftPreviewRequested.emit({
      params: {
        runId: 'run-1',
        proposalId: 'prop-nx',
        proposalName: 'nx-boundaries',
        items: [
          {
            itemId: 'item-nx',
            name: 'Nx Boundaries',
            kind: 'pattern',
            evidence: 'nx.json',
            buildReasons: ['Project has custom Nx boundary tags.'],
          },
        ],
      },
      revision: firstRev,
      previewRequestSeq: firstSeq,
    });
    // Close and reopen -> stale response must be ignored
    page.state.closeDraft({ forceDiscardDirty: true });
    const reopened = page.state.openProposalDraft('prop-nx');
    if (reopened.status !== 'ok') throw new Error('Draft failed to reopen');
    resolveStale({
      isSuccess: () => true,
      data: {
        ok: true,
        name: 'stale-skill',
        description: 'stale',
        body: 'stale body',
        content: 'stale',
        destinationSlug: 'stale-skill',
        pairUsed: DEFAULT_PAIR,
      },
    });
    await fixture.whenStable();
    expect(page.state.openDraft()?.name).toBe('nx-boundaries');

    // Fresh response settles the current revision/seq
    call.mockResolvedValueOnce({
      isSuccess: () => true,
      data: {
        ok: true,
        name: 'nx-boundaries',
        description: 'Enforce Nx tags',
        body: '## Rules\n\nRespect Nx tags.',
        content: '---\nname: nx-boundaries\n---\n## Rules\n\nRespect Nx tags.',
        destinationSlug: 'nx-boundaries',
        pairUsed: DEFAULT_PAIR,
      },
    });
    await page.generateDraftPreview({
      params: {
        runId: 'run-1',
        proposalId: 'prop-nx',
        proposalName: 'nx-boundaries',
        items: [],
      },
      revision: reopened.draft.revision,
      previewRequestSeq: reopened.draft.previewRequestSeq,
    });
    expect(page.state.openDraft()?.mode).toBe('preview');
    expect(page.state.openDraft()?.body).toContain('Respect Nx tags.');

    // RPC error enters edit fallback with safe copy (no raw provider message)
    const retried = page.state.beginRetryDraftGeneration();
    if (retried.status !== 'ok') throw new Error('Retry failed');
    call.mockResolvedValueOnce({
      isSuccess: () => false,
      error: 'RAW_PROVIDER_STACK_TRACE_401',
    });
    await page.generateDraftPreview({
      params: {
        runId: 'run-1',
        proposalId: 'prop-nx',
        proposalName: 'nx-boundaries',
        items: [],
      },
      revision: retried.draft.revision,
      previewRequestSeq: retried.draft.previewRequestSeq,
    });
    expect(page.state.openDraft()?.mode).toBe('edit');
    expect(page.state.openDraft()?.generationError?.message).not.toContain(
      'RAW_PROVIDER_STACK_TRACE_401',
    );
  });

  it('settles draft creation via harness:create-skill and handles create failure without leaking raw errors', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    const opened = page.state.openManualDraft('item-nx');
    if (opened.status !== 'ok') throw new Error('Manual draft failed');
    page.state.updateDraftFields({
      name: 'nx-rules',
      description: 'Nx rules',
      body: '## Guidance\n\nUse public barrels.',
    });

    // Failure keeps editor open and clears busy with safe error
    const firstCreate = page.state.beginCreateDraft();
    if (!firstCreate) throw new Error('beginCreateDraft failed');
    call.mockResolvedValueOnce({
      isSuccess: () => false,
      error: 'EACCES raw fs stack',
    });
    await page.createDraft(firstCreate);
    expect(page.state.openDraft()?.busy).toBe(false);
    expect(page.state.openDraft()?.createError).toBe(
      'Could not create this skill. Your draft is still here.',
    );
    expect(page.state.openDraft()?.body).toContain('Use public barrels.');

    // Success records path, closes draft, and updates createdSkillSlugs
    const secondCreate = page.state.beginCreateDraft();
    if (!secondCreate) throw new Error('second beginCreateDraft failed');
    call.mockResolvedValueOnce({
      isSuccess: () => true,
      data: {
        skillPath:
          '~/.ptah/plugins/ptah-harness-nx-rules/skills/nx-rules/SKILL.md',
      },
    });
    await page.createDraft(secondCreate);
    expect(call).toHaveBeenCalledWith('harness:create-skill', {
      name: 'nx-rules',
      description: 'Nx rules',
      content: '## Guidance\n\nUse public barrels.',
    });
    expect(page.state.openDraft()).toBeNull();
    expect(page.state.createdPathFor('manual:item-nx')).toBe(
      '~/.ptah/plugins/ptah-harness-nx-rules/skills/nx-rules/SKILL.md',
    );
  });

  it('continues to guidance with zero build skills created', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    expect(page.state.createdSkillSlugs()).toEqual([]);
    // Unselect the pre-selected install skill so Continue proceeds with zero installs and zero builds
    page.toggleSelection('owner/repo/angular');
    fixture.detectChanges();
    const router = TestBed.inject(Router);
    jest.mocked(router.navigate).mockResolvedValueOnce(true);
    await page.preview();
    expect(page.state.error()).toBeNull();
    expect(router.navigate).toHaveBeenCalledWith(
      ['/onboarding', 'analyze', 'guidance'],
      expect.anything(),
    );
  });

  it('enforces F29 blocking with visible reasons in both orders and clears consent preview and approvals on selection toggle', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    const element = fixture.nativeElement as HTMLElement;

    // Order 1: Draft open blocks consent preview and shows visible reason in rail
    const opened = page.state.openManualDraft('item-nx');
    expect(opened.status).toBe('ok');
    fixture.detectChanges();
    expect(element.textContent).toContain(
      'Finish or cancel the open skill draft before installing',
    );
    const callsBeforePreview = call.mock.calls.length;
    await page.preview();
    expect(call).toHaveBeenCalledTimes(callsBeforePreview);
    expect(page.state.consentOpen()).toBe(false);

    // Close draft, open consent -> Order 2: Consent open keeps review mounted with visible blocker and blocks drafts
    page.state.closeDraft({ forceDiscardDirty: true });
    page.state.openConsent([
      {
        skillName: 'owner/repo/angular',
        files: ['SKILL.md'],
        scriptFiles: ['setup.sh'],
        hasScripts: true,
        contentHash: 'hash-1',
      },
    ]);
    page.state.approve('owner/repo/angular');
    fixture.detectChanges();
    expect(element.querySelector('ptah-stack-skill-review')).not.toBeNull();
    expect(element.textContent).toContain(
      'Close the install consent dialog before opening a skill draft',
    );
    expect(page.state.openManualDraft('item-nx').status).toBe('blocked');
    const callsBeforeDraft = call.mock.calls.length;
    await page.generateDraftPreview({
      params: {
        runId: 'run-1',
        proposalId: 'prop-nx',
        proposalName: 'nx-boundaries',
        items: [],
      },
      revision: 99,
      previewRequestSeq: 99,
    });
    expect(call).toHaveBeenCalledTimes(callsBeforeDraft);

    // Selection toggle clears consent preview and approvals and closes consent
    page.toggleSelection('owner/repo/angular');
    expect(page.state.preview()).toEqual([]);
    expect(page.state.approvedIds().size).toBe(0);
    expect(page.state.consentOpen()).toBe(false);
  });

  it.each([
    [
      'deferred-provider',
      'grok',
      'This provider is not available for background tasks yet. Choose another provider.',
      'Choose a provider',
    ],
    [
      'role-exception',
      'openai-codex',
      'This provider cannot run this step. Choose another provider.',
      'Choose a provider',
    ],
    [
      'not-installed',
      'kimi-cli',
      'This provider’s command-line app is not installed. Install it and try again.',
      'Open provider settings',
    ],
    [
      'runtime-unavailable',
      'antigravity-cli',
      'This provider could not start. Try again.',
      'Open provider settings',
    ],
    [
      'cooling-down',
      'copilot-cli',
      'This provider has reached a usage limit. Try again in 3 seconds.',
      'Retry',
    ],
    [
      'provider-unsupported',
      'openai-codex',
      'Setup cannot run with Codex (subscription). Choose another provider.',
      'Choose a provider',
    ],
  ] as const)(
    'shows cause-specific Setup recovery for %s',
    async (cause, provider, message, action) => {
      const pair = { source: 'setup', provider, model: null } as const;
      if (cause === 'cooling-down') {
        setupStateResponse = {
          ...pair,
          kind: 'unavailable',
          cause,
          retryAfterMs: 2001,
        };
      } else if (cause === 'provider-unsupported') {
        setupStateResponse = { ...pair, kind: 'invalid', cause };
      } else {
        setupStateResponse = { ...pair, kind: 'unavailable', cause };
      }
      const fixture = TestBed.createComponent(AnalyzeSkillsPage);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      expect(
        element.querySelector('[data-testid="setup-model-blocked"]')
          ?.textContent,
      ).toContain(message);
      const recovery = element.querySelector<HTMLButtonElement>(
        '[data-testid="setup-model-recovery-action"]',
      );
      expect(recovery?.textContent?.trim()).toBe(action);
      if (action === 'Open provider settings') {
        recovery?.click();
        expect(requestSettingsTab).toHaveBeenCalledWith({
          tab: 'providers',
          section: 'setup',
          providerId: provider,
        });
      }
      fixture.destroy();
    },
  );

  it('blocked initial load hides skeleton and prior-result copy; blocked Re-run retains prior result; clicking Choose/Sign-in/Retry invokes settings deep link or retries', async () => {
    // 1. Blocked initial load (model-stale on Setup)
    setupStateResponse = {
      kind: 'invalid',
      source: 'setup',
      provider: 'claude',
      model: 'claude-old',
      cause: 'model-stale',
    };
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(
      call.mock.calls.filter(
        ([method]) => method === 'wizard:recommend-analysis-skills',
      ),
    ).toHaveLength(0);
    expect(element.querySelectorAll('ptah-skeleton')).toHaveLength(0);
    const alertText =
      element.querySelector('[data-testid="setup-model-blocked"]')
        ?.textContent ?? '';
    expect(alertText).toContain('no longer offers');
    expect(alertText).not.toContain('claude-old');
    expect(alertText.toLowerCase()).not.toContain('previous');
    expect(alertText.toLowerCase()).not.toContain('workspace model');
    const actionBtn = element.querySelector<HTMLButtonElement>(
      '[data-testid="setup-model-recovery-action"]',
    );
    expect(actionBtn?.textContent?.trim()).toBe('Choose a model');
    actionBtn?.click();
    expect(requestSettingsTab).toHaveBeenCalledWith({
      tab: 'providers',
      section: 'setup',
    });
    expect(setCurrentView).toHaveBeenCalledWith('settings');

    // 2. Provider becomes valid -> retry loads judged result
    setupStateResponse = { kind: 'set', pair: DEFAULT_PAIR };
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.textContent).toContain('Angular Patterns');

    // 3. Blocked Re-run (not-signed-in on Setup) retains prior result and opens Sign in with providerId
    requestSettingsTab.mockClear();
    setCurrentView.mockClear();
    setupStateResponse = {
      kind: 'invalid',
      source: 'setup',
      provider: 'openai',
      model: 'gpt-5',
      cause: 'not-signed-in',
    };
    const recCallsBeforeBlockedRerun = call.mock.calls.filter(
      ([method]) => method === 'wizard:recommend-analysis-skills',
    ).length;
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(
      call.mock.calls.filter(
        ([method]) => method === 'wizard:recommend-analysis-skills',
      ),
    ).toHaveLength(recCallsBeforeBlockedRerun);
    expect(element.textContent).toContain('Angular Patterns');
    const signInText =
      element.querySelector('[data-testid="setup-model-blocked"]')
        ?.textContent ?? '';
    expect(signInText).toContain('OpenAI');
    expect(signInText.toLowerCase()).not.toContain('workspace model');
    const signInBtn = element.querySelector<HTMLButtonElement>(
      '[data-testid="setup-model-recovery-action"]',
    );
    expect(signInBtn?.textContent?.trim()).toBe('Sign in');
    signInBtn?.click();
    expect(requestSettingsTab).toHaveBeenCalledWith({
      tab: 'providers',
      section: 'setup',
      providerId: 'openai',
    });
    expect(setCurrentView).toHaveBeenCalledWith('settings');

    // 4. Blocked Re-run (provider-unknown -> Choose a provider)
    requestSettingsTab.mockClear();
    setupStateResponse = {
      kind: 'invalid',
      source: 'setup',
      provider: 'removed-provider',
      model: 'm1',
      cause: 'provider-unknown',
    };
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    const chooseProvBtn = element.querySelector<HTMLButtonElement>(
      '[data-testid="setup-model-recovery-action"]',
    );
    expect(chooseProvBtn?.textContent?.trim()).toBe('Choose a provider');
    chooseProvBtn?.click();
    expect(requestSettingsTab).toHaveBeenCalledWith({
      tab: 'providers',
      section: 'setup',
    });

    // A retired provider names its replacement.
    setupStateResponse = {
      kind: 'invalid',
      source: 'setup',
      provider: 'kimi-code',
      model: 'm1',
      cause: 'provider-unknown',
    };
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(
      element.querySelector('[data-testid="setup-model-blocked"]')?.textContent,
    ).toContain(
      'Setup uses a provider that has been replaced. Choose Kimi Code or another provider.',
    );

    // 5. Blocked Re-run (provider-unavailable -> Retry re-runs F27 guard + request)
    setupStateResponse = {
      kind: 'unavailable',
      source: 'setup',
      provider: 'claude',
      model: 'claude-sonnet-4',
      cause: 'provider-unavailable',
    };
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    const retryBtn = element.querySelector<HTMLButtonElement>(
      '[data-testid="setup-model-recovery-action"]',
    );
    expect(retryBtn?.textContent?.trim()).toBe('Retry');
    setupStateResponse = { kind: 'set', pair: DEFAULT_PAIR };
    retryBtn?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(
      call.mock.calls.filter(
        ([method]) => method === 'wizard:recommend-analysis-skills',
      ),
    ).toHaveLength(recCallsBeforeBlockedRerun + 1);
    expect(
      element.querySelector('[data-testid="setup-model-blocked"]'),
    ).toBeNull();
  });

  it('shows the navigation error when Skip skills fails on the Setup-blocked screen', async () => {
    setupStateResponse = {
      kind: 'invalid',
      source: 'setup',
      provider: 'claude',
      model: 'claude-old',
      cause: 'model-stale',
    };
    const router = TestBed.inject(Router);
    jest.mocked(router.navigate).mockResolvedValueOnce(false);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const skip = Array.from(element.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Skip skills',
    );
    expect(skip).toBeDefined();
    skip?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const alerts = Array.from(element.querySelectorAll('ptah-alert')).map((a) =>
      a.textContent?.trim(),
    );
    expect(alerts).toContain('Could not open Project guidance. Try again.');
    expect(
      element.querySelector('[data-testid="setup-model-blocked"]'),
    ).not.toBeNull();
    expect(
      element.querySelector('[data-testid="setup-model-recovery-action"]'),
    ).not.toBeNull();
    expect(skip?.disabled).toBe(false);
  });

  it('maps SETUP_MODEL_INVALID race from recommend RPC into R13 Setup-error banner retaining prior result', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    // Pre-flight passes, then recommend returns SETUP_MODEL_INVALID race
    let getSetupCalls = 0;
    call.mockImplementation((method: string) => {
      if (method === 'wizard:get-setup-model') {
        getSetupCalls++;
        return Promise.resolve({
          isSuccess: () => true,
          data: {
            state:
              getSetupCalls === 1
                ? { kind: 'set', pair: DEFAULT_PAIR }
                : {
                    kind: 'invalid',
                    source: 'setup',
                    provider: 'claude',
                    model: 'stale-race',
                    cause: 'model-stale',
                  },
          },
        });
      }
      if (method === 'wizard:recommend-analysis-skills') {
        return Promise.resolve({
          isSuccess: () => false,
          error: 'raw backend error',
          errorCode: 'SETUP_MODEL_INVALID',
        });
      }
      return defaultRpcImpl(method);
    });
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(
      element.querySelector('[data-testid="setup-model-blocked"]')?.textContent,
    ).toContain('no longer offers');
    expect(
      element.querySelector('[data-testid="setup-model-blocked"]')?.textContent,
    ).not.toContain('stale-race');
    expect(element.textContent).toContain('Angular Patterns');
    expect(
      element.querySelector('ptah-stack-skill-table td:has([role="alert"])'),
    ).toBeNull();
  });

  it('ANALYSIS_LOAD_FAILED and SKILLS_RECOMMEND_FAILED open loadError panel with Try again and Back', async () => {
    for (const [errorCode, expectedMessage] of [
      ['ANALYSIS_LOAD_FAILED', 'Could not read the saved analysis.'],
      ['SKILLS_RECOMMEND_FAILED', 'Could not load skill recommendations.'],
    ] as const) {
      recommendResponse = () =>
        Promise.resolve({
          isSuccess: () => false,
          error: 'RAW_INTERNAL_ERROR_DO_NOT_LEAK',
          errorCode,
        });
      const fixture = TestBed.createComponent(AnalyzeSkillsPage);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      expect(fixture.componentInstance.loadError()).toBe(true);
      expect(fixture.componentInstance.backOnLoadError()).toBe(true);
      const panel = element.querySelector(
        'ptah-stack-skill-table td:has([role="alert"])',
      );
      expect(panel).not.toBeNull();
      expect(panel?.textContent).toContain(expectedMessage);
      expect(panel?.textContent).not.toContain(
        'RAW_INTERNAL_ERROR_DO_NOT_LEAK',
      );
      const tryAgainBtn = [...(panel?.querySelectorAll('button') ?? [])].find(
        (btn) => btn.textContent?.trim() === 'Try again',
      );
      expect(tryAgainBtn).toBeDefined();
      const getSetupBeforeTryAgain = call.mock.calls.filter(
        ([method]) => method === 'wizard:get-setup-model',
      ).length;
      tryAgainBtn?.click();
      await fixture.whenStable();
      expect(
        call.mock.calls.filter(
          ([method]) => method === 'wizard:get-setup-model',
        ).length,
      ).toBe(getSetupBeforeTryAgain + 1);
      const backBtn = [...element.querySelectorAll('button')].find(
        (btn) => btn.textContent?.trim() === 'Back',
      );
      expect(backBtn).toBeDefined();
      backBtn?.click();
      expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(
        ['/onboarding/analyze'],
        { queryParams: { analysis: 'saved' } },
      );
      fixture.destroy();
    }
  });

  it('renders loadError with Try again and Back on whole-request failure and keeps all actions working in no-judge/both-failed', async () => {
    // Whole-request failure -> loadError panel with Try again and Back
    recommendResponse = () => Promise.reject(new Error('network down'));
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(
      element.querySelector('ptah-stack-skill-table td:has([role="alert"])'),
    ).not.toBeNull();
    expect(element.textContent).toContain('Try again');
    expect(element.textContent).toContain('Back');

    // Recover into both-failed (method === 'none' + search-failed): search, manual draft, skip, back remain active
    const angularItem = {
      kind: 'framework' as const,
      name: 'Angular',
      evidence: 'package.json',
      sourcePhase: 'project-profile',
    };
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: {
          skills: [],
          analysisPair: DEFAULT_PAIR,
          judge: {
            method: 'none',
            counts: { decision: 0, normal: 0, notJudged: 1 },
            items: [
              {
                itemId: 'item-ng',
                item: angularItem,
                registry: 'search-failed',
                registryFailure: { kind: 'timed-out', reason: 'Timed out' },
                candidateIds: [],
                candidateAssessments: [],
                outcomes: [],
                judgedBy: 'none',
              },
            ],
            candidates: [],
            proposals: [],
            stages: [
              {
                stage: 'normal',
                status: 'failed',
                category: 'provider-error',
                pairAttempted: DEFAULT_PAIR,
                itemsJudged: 0,
                invalidItemIds: [],
              },
            ],
          },
          detectedItems: [angularItem],
          unmatchedItems: [],
          searchFailures: [{ item: 'Angular', reason: 'Timed out' }],
          summarySource: 'structured',
        },
      });
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.state.selectedIds().size).toBe(0);
    expect(element.textContent).toContain('Search failed for 1 stack item');
    element
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Details for Angular"]',
      )
      ?.click();
    fixture.detectChanges();
    expect(element.textContent).toContain(
      'AI review is unavailable. Showing registry order (1 not judged).',
    );
    expect(element.textContent).toContain('Search for Angular');
    expect(element.textContent).toContain('Write a skill by hand');
    expect(element.textContent).toContain('Back');
  });

  it('uses neutral registry-order copy when the Analyze stack is available without a judge', async () => {
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    expect(page.summary()?.detectedItems).toHaveLength(1);
    page.state.reset();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const summary = root.querySelector('[data-testid="skill-review-summary"]');
    expect(summary?.querySelector('p')?.textContent?.trim()).toBe(
      'Showing registry order.',
    );
    expect(
      [...(summary?.querySelectorAll('dt') ?? [])].map((label) =>
        label.textContent?.trim(),
      ),
    ).toEqual(['Stack items', 'Covered', 'Skills found']);
  });

  it('asks for dirty-draft confirmation before advancing version or clearing state on Re-run and discards only after confirm', async () => {
    const initialResult = makeJudgedResultWithInstallAndBuild();
    const rerunSkill: SkillShEntry = {
      source: 'owner/repo',
      skillId: 'vitest',
      name: 'Vitest Patterns',
      description: 'Modern Vitest testing guidance',
      installs: 88,
      isInstalled: false,
    };
    const rerunItem = {
      kind: 'test-tool' as const,
      name: 'Vitest',
      evidence: 'vitest.config.ts',
      sourcePhase: 'project-profile',
    };
    const rerunResult: WizardRecommendAnalysisSkillsResult = {
      skills: [{ skill: rerunSkill, evidence: 'Vitest', score: 95 }],
      analysisPair: DEFAULT_PAIR,
      judge: {
        method: 'decision',
        counts: { decision: 1, normal: 0, notJudged: 0 },
        items: [
          {
            itemId: 'item-vitest',
            item: rerunItem,
            registry: 'matched',
            candidateIds: ['owner/repo/vitest'],
            candidateAssessments: [
              { candidateId: 'owner/repo/vitest', eligible: true },
            ],
            outcomes: [
              {
                verdict: 'install',
                candidateId: 'owner/repo/vitest',
                reason: 'Matches Vitest config.',
                stage: 'decision',
              },
            ],
            judgedBy: 'decision',
          },
        ],
        candidates: [
          {
            candidateId: 'owner/repo/vitest',
            selectionKey: 'owner/repo/vitest',
            skill: rerunSkill,
            deprecated: false,
          },
        ],
        proposals: [],
        stages: [
          {
            stage: 'decision',
            status: 'used',
            pairUsed: { provider: 'claude', model: 'claude-sonnet-4' },
            itemsJudged: 1,
            invalidItemIds: [],
          },
        ],
      },
      detectedItems: [rerunItem],
      unmatchedItems: [],
      searchFailures: [],
      summarySource: 'structured',
    };

    recommendResponse = () =>
      Promise.resolve({ isSuccess: () => true, data: initialResult });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    const element = fixture.nativeElement as HTMLElement;

    // Open a manual draft and edit it so it becomes dirty
    const opened = page.state.openManualDraft('item-nx');
    expect(opened.status).toBe('ok');
    page.state.updateDraftFields({
      body: '## Custom rules\n\nPreserve this unsaved draft.',
    });
    expect(page.state.openDraft()?.dirty).toBe(true);
    fixture.detectChanges();

    // Start a pending search to confirm retry() does not advance version or clear search before confirm
    let resolveSearch!: (value: unknown) => void;
    call.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSearch = resolve;
        }),
    );
    const pendingSearch = page.search('vitest');
    const callsBeforeRerun = call.mock.calls.length;

    // Click Re-run skill search -> must show confirmation without starting RPC or clearing state
    const rerunBtn = element.querySelector<HTMLButtonElement>(
      '[data-testid="rerun-skill-search"]',
    );
    expect(rerunBtn).not.toBeNull();
    expect(rerunBtn?.disabled).toBe(false);
    rerunBtn?.click();
    fixture.detectChanges();

    expect(call).toHaveBeenCalledTimes(callsBeforeRerun);
    expect(page.state.searching()).toBe(true);
    expect([...page.state.selectedIds()]).toEqual(['owner/repo/angular']);
    expect(page.state.openDraft()?.body).toContain(
      'Preserve this unsaved draft.',
    );
    const confirmAlert = element.querySelector(
      '[data-testid="dirty-draft-confirm"]',
    );
    expect(confirmAlert).not.toBeNull();
    expect(confirmAlert?.textContent).toContain('unsaved edits');

    // Keep editing cancels confirmation and lets the pending search complete cleanly (version did not advance)
    element
      .querySelector<HTMLButtonElement>('[data-testid="dirty-draft-keep"]')
      ?.click();
    fixture.detectChanges();
    expect(
      element.querySelector('[data-testid="dirty-draft-confirm"]'),
    ).toBeNull();
    resolveSearch({
      isSuccess: () => true,
      data: { skills: [rerunSkill] },
    });
    await pendingSearch;
    expect(page.state.searchResults()).toEqual([rerunSkill]);
    expect(call).toHaveBeenCalledTimes(callsBeforeRerun);

    // Trigger via retry() (same path as Try again), then confirm discard -> rerun executes and applies
    const applySpy = jest.spyOn(page.state, 'applyRecommendationResult');
    recommendResponse = () =>
      Promise.resolve({ isSuccess: () => true, data: rerunResult });
    page.retry();
    fixture.detectChanges();
    expect(
      element.querySelector('[data-testid="dirty-draft-confirm"]'),
    ).not.toBeNull();

    element
      .querySelector<HTMLButtonElement>('[data-testid="dirty-draft-discard"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(applySpy).toHaveBeenCalledWith(rerunResult, {
      discardDirtyDraft: true,
    });
    expect(page.state.openDraft()).toBeNull();
    expect(page.summary()?.detectedItems[0].name).toBe('Vitest');
    expect([...page.state.selectedIds()]).toEqual(['owner/repo/vitest']);
    expect(
      element.querySelector('[data-testid="dirty-draft-confirm"]'),
    ).toBeNull();
  });

  it('blocks Re-run and Try again with a visible reason while a draft Create or preview is in flight', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    const element = fixture.nativeElement as HTMLElement;

    // 1. Draft Create in flight (busy === true)
    const opened = page.state.openManualDraft('item-nx');
    if (opened.status !== 'ok') throw new Error('Manual draft failed');
    page.state.updateDraftFields({
      name: 'nx-rules',
      description: 'Nx rules',
      body: '## Rules\n\nFollow tags.',
    });
    const createAction = page.state.beginCreateDraft();
    if (!createAction) throw new Error('beginCreateDraft failed');
    fixture.detectChanges();

    const rerunBtn = element.querySelector<HTMLButtonElement>(
      '[data-testid="rerun-skill-search"]',
    );
    expect(rerunBtn?.disabled).toBe(true);
    const reasonEl = element.querySelector(
      '[data-testid="rerun-blocked-reason"]',
    );
    expect(reasonEl?.textContent).toContain('skill creation');

    const callsBeforeRetry = call.mock.calls.length;
    page.retry();
    await fixture.whenStable();
    expect(call).toHaveBeenCalledTimes(callsBeforeRetry);
    expect([...page.state.selectedIds()]).toEqual(['owner/repo/angular']);
    expect(page.state.openDraft()?.busy).toBe(true);

    // Settle Create so we can also verify previewLoading blocking
    page.state.failCreateDraft(createAction.revision, 'retry later');
    page.state.closeDraft({ forceDiscardDirty: true });

    // 2. Draft preview generation in flight (previewLoading === true)
    const propOpened = page.state.openProposalDraft('prop-nx');
    expect(propOpened.status).toBe('ok');
    expect(page.state.openDraft()?.previewLoading).toBe(true);
    fixture.detectChanges();

    expect(rerunBtn?.disabled).toBe(true);
    expect(
      element.querySelector('[data-testid="rerun-blocked-reason"]')
        ?.textContent,
    ).toContain('draft generation');
    page.retry();
    await fixture.whenStable();
    expect(call).toHaveBeenCalledTimes(callsBeforeRetry);
  });

  it('settles an in-flight Create response by draft revision even after page version advances', async () => {
    recommendResponse = () =>
      Promise.resolve({
        isSuccess: () => true,
        data: makeJudgedResultWithInstallAndBuild(),
      });
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;

    // 1. Success settles after page version advances
    const opened = page.state.openManualDraft('item-nx');
    if (opened.status !== 'ok') throw new Error('Manual draft failed');
    page.state.updateDraftFields({
      name: 'nx-rules',
      description: 'Nx rules',
      body: '## Rules\n\nFollow tags.',
    });
    const createAction = page.state.beginCreateDraft();
    if (!createAction) throw new Error('beginCreateDraft failed');

    let resolveCreate!: (value: unknown) => void;
    call.mockImplementationOnce(
      (method: string) =>
        new Promise((resolve) => {
          expect(method).toBe('harness:create-skill');
          resolveCreate = resolve;
        }),
    );
    const pendingCreate = page.createDraft(createAction);

    // Advance the page version while Create is in flight
    (page as unknown as { version: number }).version += 1;

    resolveCreate({
      isSuccess: () => true,
      data: {
        skillPath:
          '~/.ptah/plugins/ptah-harness-nx-rules/skills/nx-rules/SKILL.md',
      },
    });
    await pendingCreate;

    expect(page.state.openDraft()).toBeNull();
    expect(page.state.createdPathFor('manual:item-nx')).toBe(
      '~/.ptah/plugins/ptah-harness-nx-rules/skills/nx-rules/SKILL.md',
    );
    expect(page.state.createdSkillSlugs()).toContain('nx-rules');

    // 2. Failure also settles by draft revision after page version advances
    const blank = page.state.openBlankManualDraft();
    if (blank.status !== 'ok') throw new Error('Blank draft failed');
    page.state.updateDraftFields({
      name: 'custom-skill',
      description: 'Custom',
      body: '## Body\n\nDetails.',
    });
    const failingCreate = page.state.beginCreateDraft();
    if (!failingCreate) throw new Error('second beginCreateDraft failed');

    let rejectCreate!: (error: Error) => void;
    call.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectCreate = reject;
        }),
    );
    const pendingFail = page.createDraft(failingCreate);
    (page as unknown as { version: number }).version += 1;

    rejectCreate(new Error('disk full'));
    await pendingFail;

    expect(page.state.openDraft()?.busy).toBe(false);
    expect(page.state.openDraft()?.createError).toBe(
      'Could not create this skill. Your draft is still here.',
    );
    expect(page.state.openDraft()?.body).toContain('Details.');

    // 3. After workspace/run reset (new draftRevision), a stale Create response is safely ignored
    const staleCreate = page.state.beginCreateDraft();
    if (!staleCreate) throw new Error('third beginCreateDraft failed');
    let resolveStale!: (value: unknown) => void;
    call.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    const pendingStale = page.createDraft(staleCreate);
    loaded.set({ manifest: { runId: 'run-2' } });
    fixture.detectChanges();
    await fixture.whenStable();

    resolveStale({
      isSuccess: () => true,
      data: { skillPath: '~/.ptah/plugins/stale/SKILL.md' },
    });
    await pendingStale;
    expect(page.state.createdSkillSlugs()).toEqual([]);
  });

  it('keeps the old result and shows the reason on non-ok applyRecommendationResult statuses, then applies after dirty confirm', async () => {
    const initialResult = makeJudgedResultWithInstallAndBuild();
    const freshSkill: SkillShEntry = {
      source: 'owner/repo',
      skillId: 'playwright',
      name: 'Playwright Testing',
      description: 'E2E guidance',
      installs: 55,
      isInstalled: false,
    };
    const freshItem = {
      kind: 'test-tool' as const,
      name: 'Playwright',
      evidence: 'playwright.config.ts',
      sourcePhase: 'project-profile',
    };
    const nextResult: WizardRecommendAnalysisSkillsResult = {
      skills: [{ skill: freshSkill, evidence: 'Playwright', score: 90 }],
      analysisPair: DEFAULT_PAIR,
      judge: {
        method: 'decision',
        counts: { decision: 1, normal: 0, notJudged: 0 },
        items: [
          {
            itemId: 'item-pw',
            item: freshItem,
            registry: 'matched',
            candidateIds: ['owner/repo/playwright'],
            candidateAssessments: [
              { candidateId: 'owner/repo/playwright', eligible: true },
            ],
            outcomes: [
              {
                verdict: 'install',
                candidateId: 'owner/repo/playwright',
                reason: 'Covers Playwright tests.',
                stage: 'decision',
              },
            ],
            judgedBy: 'decision',
          },
        ],
        candidates: [
          {
            candidateId: 'owner/repo/playwright',
            selectionKey: 'owner/repo/playwright',
            skill: freshSkill,
            deprecated: false,
          },
        ],
        proposals: [],
        stages: [
          {
            stage: 'decision',
            status: 'used',
            pairUsed: { provider: 'claude', model: 'claude-sonnet-4' },
            itemsJudged: 1,
            invalidItemIds: [],
          },
        ],
      },
      detectedItems: [freshItem],
      unmatchedItems: [],
      searchFailures: [],
      summarySource: 'structured',
    };

    recommendResponse = () =>
      Promise.resolve({ isSuccess: () => true, data: initialResult });
    const runPill = TestBed.inject(OnboardingRunPillService);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.componentInstance;
    const element = fixture.nativeElement as HTMLElement;

    // 1. 'busy' from applyRecommendationResult keeps old result and displays visible reason
    let resolveBusyRerun!: (value: unknown) => void;
    recommendResponse = () =>
      new Promise((resolve) => {
        resolveBusyRerun = resolve;
      });
    page.retry();
    await Promise.resolve();
    await Promise.resolve();

    // Draft becomes busy while rerun is already in flight
    const manual = page.state.openManualDraft('item-nx');
    if (manual.status !== 'ok') throw new Error('Manual draft failed');
    page.state.updateDraftFields({
      name: 'nx-rules',
      description: 'Nx rules',
      body: '## Rules\n\nUse boundaries.',
    });
    const busyCreate = page.state.beginCreateDraft();
    if (!busyCreate) throw new Error('beginCreateDraft failed');

    resolveBusyRerun({ isSuccess: () => true, data: nextResult });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(page.summary()?.detectedItems[0].name).toBe('Angular');
    expect([...page.state.selectedIds()]).toEqual(['owner/repo/angular']);
    expect(page.selectionReset()).toBe(false);
    expect(page.state.loading()).toBe(false);
    expect(page.state.openDraft()?.busy).toBe(true);
    expect(runPill.badges()[1]?.pair).toBe('claude / claude-haiku-4');
    const busyAlert = element.querySelector(
      '[data-testid="recommendation-apply-blocked"]',
    );
    expect(busyAlert?.textContent).toContain('skill creation is in progress');

    // Finish Create (fail so draft stays open & dirty), then close to start next race
    page.state.failCreateDraft(busyCreate.revision, 'Create failed');
    page.state.closeDraft({ forceDiscardDirty: true });

    // 2. 'confirm-dirty' from applyRecommendationResult keeps old result until user confirms
    let resolveDirtyRerun!: (value: unknown) => void;
    recommendResponse = () =>
      new Promise((resolve) => {
        resolveDirtyRerun = resolve;
      });
    page.retry();
    await Promise.resolve();
    await Promise.resolve();

    // User opens and edits a draft while rerun is already in flight
    const dirtyOpened = page.state.openManualDraft('item-nx');
    if (dirtyOpened.status !== 'ok')
      throw new Error('Second manual draft failed');
    page.state.updateDraftFields({
      body: '## Unsaved\n\nDo not discard silently.',
    });

    resolveDirtyRerun({ isSuccess: () => true, data: nextResult });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(page.summary()?.detectedItems[0].name).toBe('Angular');
    expect([...page.state.selectedIds()]).toEqual(['owner/repo/angular']);
    expect(page.selectionReset()).toBe(false);
    expect(page.state.openDraft()?.body).toContain('Do not discard silently.');
    expect(runPill.badges()[1]?.pair).toBe('claude / claude-haiku-4');
    const confirmAlert = element.querySelector(
      '[data-testid="dirty-draft-confirm"]',
    );
    expect(confirmAlert?.textContent).toContain(
      'New skill recommendations are ready',
    );

    // Confirming calls applyRecommendationResult again with { discardDirtyDraft: true }
    const applySpy = jest.spyOn(page.state, 'applyRecommendationResult');
    element
      .querySelector<HTMLButtonElement>('[data-testid="dirty-draft-discard"]')
      ?.click();
    fixture.detectChanges();

    expect(applySpy).toHaveBeenCalledWith(nextResult, {
      discardDirtyDraft: true,
    });
    expect(page.summary()?.detectedItems[0].name).toBe('Playwright');
    expect([...page.state.selectedIds()]).toEqual(['owner/repo/playwright']);
    expect(page.state.openDraft()).toBeNull();
    expect(page.selectionReset()).toBe(true);
    expect(runPill.badges()[1]?.pair).toBe('claude / claude-sonnet-4');
    expect(
      element.querySelector('[data-testid="dirty-draft-confirm"]'),
    ).toBeNull();
  });

  it.each(['replacement', 'edit'] as const)(
    'dismisses a post-result discard confirmation after a draft %s',
    async (change) => {
      const initialResult = makeJudgedResultWithInstallAndBuild();
      recommendResponse = () =>
        Promise.resolve({ isSuccess: () => true, data: initialResult });
      const fixture = TestBed.createComponent(AnalyzeSkillsPage);
      fixture.detectChanges();
      await fixture.whenStable();
      const page = fixture.componentInstance;
      const element = fixture.nativeElement as HTMLElement;
      let settleRecommendation!: (value: unknown) => void;
      recommendResponse = () =>
        new Promise((resolve) => {
          settleRecommendation = resolve;
        });
      page.retry();
      await Promise.resolve();
      expect(page.state.openManualDraft('item-nx').status).toBe('ok');
      page.state.updateDraftFields({ body: '## Original edits' });
      settleRecommendation({
        isSuccess: () => true,
        data: makeRecommendResult(),
      });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(
        element.querySelector('[data-testid="dirty-draft-confirm"]')
          ?.textContent,
      ).toContain('Discard edits and apply');

      if (change === 'replacement') {
        page.state.closeDraft({ forceDiscardDirty: true });
        expect(page.state.openManualDraft('item-nx').status).toBe('ok');
        page.state.updateDraftFields({ body: '## Original edits' });
        fixture.detectChanges();
        expect(
          element.querySelector('[data-testid="dirty-draft-confirm"]'),
        ).toBeNull();
      } else {
        page.state.updateDraftFields({ body: '## Updated edits' });
      }
      const currentDraft = page.state.openDraft();
      const apply = jest.spyOn(page.state, 'applyRecommendationResult');
      page.confirmDirtyDraftAction();
      fixture.detectChanges();

      expect(apply).not.toHaveBeenCalled();
      expect(page.state.openDraft()).toBe(currentDraft);
      expect(page.summary()).toBe(initialResult);
      expect(
        element.querySelector('[data-testid="dirty-draft-confirm"]'),
      ).toBeNull();
    },
  );

  it('preserves the analysis query param when navigating back', async () => {
    const router = TestBed.inject(Router);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();

    await fixture.componentInstance.back();
    expect(router.navigate).toHaveBeenCalledWith(['/onboarding/analyze'], {
      queryParams: { analysis: 'saved' },
    });
  });

  it('navigates back without queryParams when no analysis query param or loaded analysis is present', async () => {
    loaded.set(null);
    TestBed.overrideProvider(AnalysisStepStore, {
      useValue: {
        loaded,
        selected: signal(null),
        useAnalysis: jest.fn(),
      },
    });
    TestBed.overrideProvider(ActivatedRoute, {
      useValue: {
        snapshot: { queryParamMap: convertToParamMap({}) },
        queryParamMap: of(convertToParamMap({})),
      },
    });
    const router = TestBed.inject(Router);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();

    await fixture.componentInstance.back();
    expect(router.navigate).toHaveBeenCalledWith(['/onboarding/analyze'], {});
  });

  it('[m1] preserves the loaded analysis slug when navigating back after entering via ?run=', async () => {
    loaded.set({
      manifest: { runId: 'run-1', slug: 'from-loaded-manifest' },
    } as { manifest: { runId: string; slug: string } });
    const selected = signal<string | null>(null);
    TestBed.overrideProvider(AnalysisStepStore, {
      useValue: {
        loaded,
        selected,
        useAnalysis: jest.fn(),
      },
    });
    const query = convertToParamMap({ run: 'generation-1' });
    TestBed.overrideProvider(ActivatedRoute, {
      useValue: {
        snapshot: { queryParamMap: query },
        queryParamMap: of(query),
      },
    });
    const router = TestBed.inject(Router);
    const fixture = TestBed.createComponent(AnalyzeSkillsPage);
    fixture.detectChanges();
    await fixture.whenStable();

    await fixture.componentInstance.back();
    expect(router.navigate).toHaveBeenCalledWith(['/onboarding/analyze'], {
      queryParams: { analysis: 'from-loaded-manifest' },
    });

    selected.set('from-selected-slug');
    await fixture.componentInstance.back();
    expect(router.navigate).toHaveBeenLastCalledWith(['/onboarding/analyze'], {
      queryParams: { analysis: 'from-selected-slug' },
    });
  });
});
