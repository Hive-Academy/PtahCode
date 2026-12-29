import { inject } from '@angular/core';
import { Router, type RedirectFunction, type Routes } from '@angular/router';
import { AnalyzeWorkspacePage } from './analyze/analyze-workspace.page';
import { AnalyzeSkillsPage } from './analyze/analyze-skills.page';
import { AgentGenerationRunPage } from './analyze/agent-generation-run.page';

import { ProjectGuidancePage } from './analyze/project-guidance.page';
import { AnalyzeDonePage } from './analyze/analyze-done.page';
import { OnboardingHomeComponent } from './home/onboarding-home.component';
import { onboardingReadyHostGuard } from './ready/onboarding-ready-host.guard';
import { leaveOperationGuard } from './project/leave-operation.guard';
import { ReadyProjectStepPage } from './project/ready-project-step.page';
import { readyLinkGuard } from './ready/ready-link.guard';
import { ReadyConnectionStepPage } from './ready/ready-connection-step.page';
import {
  READY_SETTINGS_PROVIDERS,
  ReadySettingsStepPage,
} from './ready/ready-settings-step.page';
import { OnboardingShellComponent } from './shell/onboarding-shell.component';
import { BlueprintFlowPage } from './proposal/blueprint-flow.page';
import { BlueprintRegistryComponent } from './proposal/blueprint-registry.component';
import { NewProjectIntakePage } from './proposal/new-project-intake.page';
import { ProjectStartPage } from './proposal/project-start.page';
import { TeamBuilderStartPage } from './proposal/team-builder-start.page';

/**
 * Unknown sub-paths (including removed `/workspace` and `/review` proposal
 * routes) redirect to bare `/onboarding`, dropping any stale query string or
 * fragment so old bookmarks and restored URLs land on a clean Home URL.
 */
const onboardingHomeRedirect: RedirectFunction = () =>
  inject(Router).createUrlTree(['/onboarding']);

/**
 * The onboarding surface's route tree, loaded by the webview's `onboarding`
 * route through `loadChildren`. Every page renders inside the shell and ships
 * in this one lazy chunk.
 *
 * Flow routes are added before the `**` fallback, which keeps it last.
 */
export const ONBOARDING_ROUTES: Routes = [
  {
    path: '',
    component: OnboardingShellComponent,
    children: [
      { path: '', pathMatch: 'full', component: OnboardingHomeComponent },
      {
        // Get ready pre-steps (Electron only; elsewhere they land on Home).
        path: 'ready',
        canMatch: [onboardingReadyHostGuard],
        data: { crumb: 'Get ready' },
        children: [
          {
            path: '',
            pathMatch: 'full',
            component: ReadyConnectionStepPage,
            // Room for three main-connection cards side by side on desktop.
            data: { layout: 'wide' },
          },
          {
            path: 'project',
            component: ReadyProjectStepPage,
            canDeactivate: [leaveOperationGuard],
          },
          {
            path: 'settings',
            component: ReadySettingsStepPage,
            canActivate: [readyLinkGuard],
            runGuardsAndResolvers: 'paramsOrQueryParamsChange',
            providers: READY_SETTINGS_PROVIDERS,
          },
        ],
      },
      {
        path: 'analyze',
        component: AnalyzeWorkspacePage,
        data: { crumb: 'Analyze workspace' },
      },
      {
        path: 'analyze/skills',
        component: AnalyzeSkillsPage,
        data: { crumb: 'Review skills', layout: 'full' },
      },
      {
        path: 'analyze/agents',
        pathMatch: 'full',
        redirectTo: '/onboarding/team-builder',
      },
      {
        path: 'analyze/generate',
        component: AgentGenerationRunPage,
        data: { crumb: 'Agent generation', layout: 'full' },
      },
      {
        path: 'analyze/guidance',
        component: ProjectGuidancePage,
        data: { crumb: 'Project guidance' },
      },
      {
        path: 'analyze/done',
        component: AnalyzeDonePage,
        data: { crumb: 'Done' },
      },
      {
        path: 'guidance',
        component: ProjectGuidancePage,
        data: { crumb: 'Project guidance', standalone: true },
      },
      {
        // The start screen is the default. The classic form stays reachable
        // under "Advanced" for one release. Both live below one `new-project`
        // path so the shell treats them as the same entry page.
        path: 'new-project',
        data: { crumb: 'New project' },
        children: [
          { path: '', pathMatch: 'full', component: ProjectStartPage },
          { path: 'classic', component: NewProjectIntakePage },
          {
            // Start from a blueprint: the list, then one blueprint's preview
            // and fill-in-the-gaps step (two steps of the same page).
            path: 'blueprints',
            children: [
              {
                path: '',
                pathMatch: 'full',
                component: BlueprintRegistryComponent,
                data: { layout: 'wide' },
              },
              {
                path: ':id',
                component: BlueprintFlowPage,
                data: { layout: 'wide' },
              },
            ],
          },
        ],
      },
      {
        path: 'team-builder',
        component: TeamBuilderStartPage,
        data: { crumb: 'AI team builder' },
      },
      { path: '**', redirectTo: onboardingHomeRedirect },
    ],
  },
];
