import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AppStateManager, GithubSetupService, VSCodeService } from '@ptah-extension/core';
import { OnboardingFlagService } from './first-run/onboarding-flag.service';
import { ONBOARDING_ROUTES } from './onboarding.routes';

function stubPage(selector: string) {
  @Component({
    selector,
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: '<p>Page</p>',
  })
  class StubPage {}
  return StubPage;
}
jest.mock('./home/onboarding-home.component', () => ({
  OnboardingHomeComponent: stubPage('ptah-onboarding-home'),
}));
jest.mock('./ready/ready-connection-step.page', () => ({
  ReadyConnectionStepPage: stubPage('ptah-ready-connection-step'),
}));
jest.mock('./project/ready-project-step.page', () => ({
  ReadyProjectStepPage: stubPage('ptah-ready-project-step'),
}));
jest.mock('./ready/ready-settings-step.page', () => ({
  READY_SETTINGS_PROVIDERS: [],
  ReadySettingsStepPage: stubPage('ptah-ready-settings-step'),
}));
jest.mock('./analyze/analyze-workspace.page', () => ({
  AnalyzeWorkspacePage: stubPage('ptah-analyze-workspace-page'),
}));
jest.mock('./analyze/analyze-skills.page', () => ({
  AnalyzeSkillsPage: stubPage('ptah-analyze-skills-page'),
}));
jest.mock('./analyze/agent-generation-run.page', () => ({
  AgentGenerationRunPage: stubPage('ptah-agent-generation-run-page'),
}));
jest.mock('./analyze/project-guidance.page', () => ({
  ProjectGuidancePage: stubPage('ptah-project-guidance-page'),
}));
jest.mock('./analyze/analyze-done.page', () => ({
  AnalyzeDonePage: stubPage('ptah-analyze-done-page'),
}));
jest.mock('./proposal/new-project-intake.page', () => ({
  NewProjectIntakePage: stubPage('ptah-new-project-intake-page'),
}));
jest.mock('./proposal/blueprint-registry.component', () => ({
  BlueprintRegistryComponent: stubPage('ptah-blueprint-registry'),
}));
jest.mock('./proposal/blueprint-flow.page', () => ({
  BlueprintFlowPage: stubPage('ptah-blueprint-flow-page'),
}));
jest.mock('./proposal/project-start.page', () => ({
  ProjectStartPage: stubPage('ptah-project-start-page'),
}));
jest.mock('./proposal/team-builder-start.page', () => ({
  TeamBuilderStartPage: stubPage('ptah-team-builder-start-page'),
}));

describe('ONBOARDING_ROUTES', () => {
  function configure(): Router {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'onboarding', children: ONBOARDING_ROUTES }]),
        { provide: VSCodeService, useValue: { isElectron: true } },
        {
          provide: OnboardingFlagService,
          useValue: { markDismissed: jest.fn() },
        },
        { provide: GithubSetupService, useValue: { state: signal(null) } },
        { provide: AppStateManager, useValue: { setCurrentView: jest.fn() } },
      ],
    });
    return TestBed.inject(Router);
  }
  afterEach(() => TestBed.resetTestingModule());
  it('redirects a legacy agent selection link to the AI team builder without the old run identity', async () => {
    const router = configure();
    await router.navigateByUrl(
      '/onboarding/analyze/agents?tab=deleted-run&analysis=old-scan#preview',
    );
    expect(router.url).toBe('/onboarding/team-builder');
    expect(
      router.routerState.snapshot.root.firstChild?.firstChild?.firstChild?.data[
        'crumb'
      ],
    ).toBe('AI team builder');
  });
  it('opens the agent generation page and keeps the run identity', async () => {
    const router = configure();
    await router.navigateByUrl('/onboarding/analyze/generate?tab=t');
    expect(router.url).toBe('/onboarding/analyze/generate?tab=t');
    expect(
      router.routerState.snapshot.root.firstChild?.firstChild?.firstChild
        ?.routeConfig?.path,
    ).toBe('analyze/generate');
  });
  it('resolves the Review skills page', async () => {
    const router = configure();
    await router.navigateByUrl('/onboarding/analyze/skills');
    expect(router.url).toBe('/onboarding/analyze/skills');
    let page = router.routerState.snapshot.root;
    while (page.firstChild) page = page.firstChild;
    expect(page.data['layout']).toBe('full');
  });
  function deepest(router: Router) {
    let page = router.routerState.snapshot.root;
    while (page.firstChild) page = page.firstChild;
    return page;
  }
  it('opens the start screen at the New project route', async () => {
    const router = configure();
    await router.navigateByUrl('/onboarding/new-project');
    expect(router.url).toBe('/onboarding/new-project');
    expect(
      router.routerState.snapshot.root.firstChild?.firstChild?.firstChild
        ?.routeConfig?.path,
    ).toBe('new-project');
    expect(deepest(router).routeConfig?.path).toBe('');
  });
  it('keeps the classic form reachable under the same entry path', async () => {
    const router = configure();
    await router.navigateByUrl('/onboarding/new-project/classic');
    expect(router.url).toBe('/onboarding/new-project/classic');
    expect(deepest(router).routeConfig?.path).toBe('classic');
    expect(
      router.routerState.snapshot.root.firstChild?.firstChild?.firstChild?.data[
        'crumb'
      ],
    ).toBe('New project');
  });
  it('opens the blueprint list under the New project entry path', async () => {
    const router = configure();
    await router.navigateByUrl('/onboarding/new-project/blueprints');
    expect(router.url).toBe('/onboarding/new-project/blueprints');
    expect(deepest(router).routeConfig?.path).toBe('');
    expect(
      router.routerState.snapshot.root.firstChild?.firstChild?.firstChild?.data[
        'crumb'
      ],
    ).toBe('New project');
  });
  it('opens one blueprint with its id, preview and gaps being steps of the same page', async () => {
    const router = configure();
    await router.navigateByUrl(
      '/onboarding/new-project/blueprints/paid-community',
    );
    expect(deepest(router).routeConfig?.path).toBe(':id');
    expect(deepest(router).paramMap.get('id')).toBe('paid-community');
  });
});
