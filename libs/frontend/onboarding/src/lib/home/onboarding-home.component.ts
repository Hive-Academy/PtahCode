import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { SetupStatusStore } from '@ptah-extension/chat-ui';
import {
  AppStateManager,
  GithubSetupService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  BookOpen,
  CircleCheck,
  CircleDashed,
  FolderOpen,
  FolderPlus,
  ListChecks,
  LucideAngularModule,
  RefreshCw,
  Route,
  ScanSearch,
  Users,
  WandSparkles,
} from 'lucide-angular';
import { OnboardingFlagService } from '../first-run/onboarding-flag.service';
import { ConnectionReadinessBannerComponent } from '../ready/connection-readiness-banner.component';
import { ProviderReadinessStore } from '../ready/provider-readiness.store';
import {
  DeferredOperationsComponent,
  type DeferredOperationAction,
} from '../project/deferred-operations.component';
import { FolderRepositoryComponent } from '../project/folder-repository.component';
import { isOpenOperation } from '../project/project-step.store';
import { ConnectionLiveStore } from '../ready/connection-live.store';
import { STEP_URL } from '../ready/ready-steps';
import { SetupProgressStore } from '../ready/setup-progress.store';
import { SetupStripComponent } from '../ready/setup-strip.component';
import { onboardingStepLink } from '../shell/onboarding-step-link';
import { WorkspaceHeaderComponent } from '../shell/workspace-header.component';
import { OnboardingWorkspaceStore } from '../shell/onboarding-workspace.store';
import { OnboardingPathTileComponent } from './path-tile.component';
import { SetupRunsListComponent } from './setup-runs-list.component';
import { KnowledgeBaseSelectorComponent } from './knowledge-base-selector.component';
import { PtahButtonDirective } from '@ptah-extension/ui';

const NO_WORKSPACE_REASON = 'Open a folder to use this path.';

/**
 * Onboarding Home (`/onboarding`): the three paths and the way out.
 *
 * The scan status comes from the shared `SetupStatusStore`. A failed status read
 * replaces the scan status ("Status unavailable" with Retry) and leaves the
 * tiles usable; no open workspace disables the tiles with an inline reason.
 */
@Component({
  selector: 'ptah-onboarding-home',
  standalone: true,
  imports: [
    RouterLink,
    LucideAngularModule,
    OnboardingPathTileComponent,
    SetupStripComponent,
    FolderRepositoryComponent,
    DeferredOperationsComponent,
    ConnectionReadinessBannerComponent,
    SetupRunsListComponent,
    WorkspaceHeaderComponent,
    KnowledgeBaseSelectorComponent,
    PtahButtonDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block', 'data-testid': 'onboarding-home' },
  template: `
    <section
      aria-labelledby="onboarding-home-title"
      [class]="
        readyAvailable
          ? 'mx-auto w-[min(69rem,calc(100%-1rem))] p-4 max-[720px]:p-3'
          : ''
      "
      [attr.data-glass-surface]="readyAvailable ? 'bar' : null"
    >
      @if (readyAvailable) {
        <ptah-setup-strip
          class="mb-4 block"
          current="home"
          [connectionName]="live.name()"
          [connectionState]="live.state()"
          [folder]="workspace.active()?.name ?? null"
        />
      }
      <div class="flex items-center gap-3 max-[480px]:gap-2.5">
        <span
          class="grid size-11 flex-none place-items-center rounded-xl border border-base-300 bg-base-200 max-[480px]:size-[38px]"
          data-glass-surface="tile"
          aria-hidden="true"
        >
          <lucide-angular
            [img]="icons.route"
            class="size-[1.35rem]"
            aria-hidden="true"
          />
        </span>
        <h1
          #homeTitle
          id="onboarding-home-title"
          tabindex="-1"
          class="text-[1.7rem] font-semibold leading-tight tracking-tight outline-none max-[720px]:text-[1.35rem]"
        >
          {{ readyAvailable ? 'Choose a path' : 'Set up Ptah for your work' }}
        </h1>
      </div>
      <p class="mt-2 max-w-[62ch] text-base-content-muted">
        @if (readyAvailable) {
          Pick what to do next.
        } @else {
          Pick the situation you are in. Each path walks you through the steps
          and shows what is happening; you never need to read an agent
          transcript.
        }
      </p>
      @if (workspace.hasProjectStep) {
        <div
          class="mt-4 flex flex-wrap items-center gap-2 px-3 py-2 text-sm leading-5 [overflow-wrap:anywhere]"
          data-glass-surface="content"
          data-testid="onboarding-home-folder"
        >
          <lucide-angular
            [img]="icons.folderOpen"
            class="size-4 shrink-0"
            aria-hidden="true"
          />
          @if (workspace.active(); as folder) {
            <strong class="min-w-0 font-semibold">{{ folder.name }}</strong>
          } @else {
            <span>No folder is open. Open one to start a path.</span>
          }
          <a
            class="link"
            [href]="projectUrl"
            [attr.aria-label]="
              workspace.active() ? 'Change folder' : 'Open a folder'
            "
            data-testid="onboarding-change-folder"
            (click)="progress.follow($event, 'project')"
            >{{ workspace.active() ? 'Change' : 'Open a folder' }}</a
          >
          <ptah-folder-repository />
        </div>
        <ptah-deferred-operations
          class="mt-3"
          [operations]="openOperations()"
          (chosen)="onOperation($event)"
        />
      } @else {
        <ptah-workspace-header class="mt-5 block" [canSwitch]="true" />
      }

      @if (readyAvailable) {
        <ptah-connection-readiness-banner
          class="mt-5"
          placement="home"
          [chosen]="chosen()"
        />
      }

      <ptah-setup-runs-list
        class="mt-5 block"
        (lastRunDismissed)="homeTitle.focus()"
      />

      @if (status.workspaceNotOpen() && !workspace.hasProjectStep) {
        <div
          class="mt-5 flex flex-wrap items-center gap-3 rounded-xl border border-base-300 bg-base-200 px-4 py-3 text-sm"
          data-glass-surface="content"
          data-testid="onboarding-no-workspace"
        >
          <span>No folder is open. Open one to start a path.</span>
          <button
            ptahButton
            type="button"
            data-testid="onboarding-open-folder"
            (click)="openFolder()"
          >
            <lucide-angular
              [img]="icons.folderOpen"
              class="size-4"
              aria-hidden="true"
            />
            Open folder
          </button>
          @if (status.folderError(); as folderError) {
            <span class="text-state-err" role="alert">{{ folderError }}</span>
          }
        </div>
      }

      <div
        class="mt-6 grid grid-cols-1 gap-4 min-[721px]:grid-cols-[1.35fr_1fr] min-[721px]:grid-rows-2"
      >
        <ptah-onboarding-path-tile
          class="min-[721px]:row-span-2"
          testId="analyze"
          title="Analyze current project"
          description="Best when you already have code. Ptah reads your workspace, recommends project skills and prepares project guidance."
          callToAction="Start analysis"
          [icon]="icons.scanSearch"
          [link]="analyzeLink"
          [primary]="true"
          [loading]="loading()"
          [disabledReason]="disabledReason()"
        >
          <ol class="grid gap-1.5 text-sm text-base-content-muted">
            <li class="flex items-center gap-2">
              <lucide-angular
                [img]="icons.scanSearch"
                class="size-4 text-base-content"
                aria-hidden="true"
              />
              Analyze workspace
            </li>
            <li class="flex items-center gap-2">
              <lucide-angular
                [img]="icons.listChecks"
                class="size-4 text-base-content"
                aria-hidden="true"
              />
              Review skills
            </li>
            <li class="flex items-center gap-2">
              <lucide-angular
                [img]="icons.wandSparkles"
                class="size-4 text-base-content"
                aria-hidden="true"
              />
              Install skills
            </li>
            <li class="flex items-center gap-2">
              <lucide-angular
                [img]="icons.bookOpen"
                class="size-4 text-base-content"
                aria-hidden="true"
              />
              Project guidance
            </li>
          </ol>
          <button
            type="button"
            class="relative z-10 mt-2 w-fit text-sm link"
            (click)="analyzeAnotherProject()"
          >
            Analyze another project
          </button>

          @let scanned = status.scanReady();
          @if (statusUnavailable()) {
            <div
              class="relative z-10 flex flex-wrap items-center gap-2 text-xs"
              data-testid="onboarding-status-unavailable"
            >
              <span class="text-base-content-muted">Status unavailable</span>
              <button
                ptahButton
                variant="ghost"
                size="xs"
                type="button"
                (click)="retryStatus()"
              >
                <lucide-angular
                  [img]="icons.refresh"
                  class="size-3.5"
                  aria-hidden="true"
                />
                Retry
              </button>
            </div>
          } @else if (scanned !== null) {
            <ul
              class="flex flex-wrap gap-2"
              aria-label="Project status"
              data-testid="onboarding-status-chips"
            >
              <li
                class="inline-flex items-center gap-1.5 rounded-full border border-base-300 px-2.5 py-0.5 text-xs"
                [class.text-state-done]="scanned"
                [class.text-state-idle]="!scanned"
                data-glass-surface="tile"
              >
                <lucide-angular
                  [img]="scanned ? icons.circleCheck : icons.circleDashed"
                  class="size-[1.1em]"
                  aria-hidden="true"
                />
                {{ scanned ? 'Workspace analyzed' : 'Not analyzed yet' }}
              </li>
            </ul>
          }

          @if (!disabledReason()) {
            <p class="relative z-10 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              <a
                class="link link-hover"
                [routerLink]="analyzeSkillsLink.commands"
                [queryParams]="analyzeSkillsLink.queryParams"
                data-testid="onboarding-link-skills"
                >Analyze and review skills</a
              >
              <a
                class="link link-hover"
                [routerLink]="guidanceOnlyLink.commands"
                [queryParams]="guidanceOnlyLink.queryParams"
                data-testid="onboarding-link-guidance-only"
                >Only regenerate guidance</a
              >
            </p>
          }
        </ptah-onboarding-path-tile>

        <ptah-onboarding-path-tile
          testId="new-project"
          title="New project"
          description="Build a product you ship to your own users, such as a SaaS, a web app or an API. Answer five short questions and plan it in chat."
          callToAction="Start a project"
          [icon]="icons.folderPlus"
          [link]="newProjectLink"
          [loading]="loading()"
          [disabledReason]="disabledReason()"
        />

        <ptah-onboarding-path-tile
          testId="team-builder"
          title="AI team builder"
          description="Set up a team that Ptah runs for you, such as social media, research or support. Describe the work and shape its agents, skills and tools in chat."
          callToAction="Build a team"
          [icon]="icons.users"
          [link]="teamBuilderLink"
          [loading]="loading()"
          [disabledReason]="disabledReason()"
        />
      </div>

      @if (knowledgeAvailable) {
        <ptah-knowledge-base-selector class="mt-6 block" />
      }

      <div
        class="mt-6 flex flex-wrap items-center justify-between gap-4 text-sm"
      >
        <span class="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span class="text-base-content-muted">
            Reopen this anytime from the configuration menu: Setup.
          </span>
          @if (readyAvailable) {
            <a
              class="link"
              routerLink="/onboarding/ready"
              data-testid="onboarding-review-ready"
              >Review your connection</a
            >
            <a
              class="link"
              [href]="cliUrl"
              data-testid="onboarding-back-to-cli"
              (click)="progress.follow($event, 'cli')"
              >Back to CLI tools</a
            >
          }
        </span>
        <button
          ptahButton
          variant="ghost"
          type="button"
          data-testid="onboarding-skip"
          (click)="skip()"
        >
          Skip for now
        </button>
      </div>
    </section>
  `,
})
export class OnboardingHomeComponent {
  protected readonly status = inject(SetupStatusStore);
  private readonly flag = inject(OnboardingFlagService);
  private readonly appState = inject(AppStateManager);
  private readonly readinessStore = inject(ProviderReadinessStore);
  private readonly router = inject(Router);
  protected readonly workspace = inject(OnboardingWorkspaceStore);
  protected readonly live = inject(ConnectionLiveStore);
  protected readonly progress = inject(SetupProgressStore);
  private readonly github = inject(GithubSetupService);
  protected readonly projectUrl = STEP_URL.project;
  protected readonly cliUrl = STEP_URL.cli;
  /** Clones and creations that still run or wait for an answer. */
  protected readonly openOperations = computed(
    () => this.github.state()?.operations.filter(isOpenOperation) ?? [],
  );
  private readonly vscode = inject(VSCodeService);

  /** Only the local Electron window can reach the `knowledge:*` methods. */
  protected readonly knowledgeAvailable =
    this.vscode.isElectron && !this.vscode.isRemoteClient;

  /** The Get ready strip, banner and footer link exist only in Electron. */
  protected readonly readyAvailable = this.readinessStore.available;
  protected readonly chosen = this.readinessStore.chosen;

  protected readonly icons = {
    route: Route,
    scanSearch: ScanSearch,
    listChecks: ListChecks,
    wandSparkles: WandSparkles,
    bookOpen: BookOpen,
    folderPlus: FolderPlus,
    folderOpen: FolderOpen,
    users: Users,
    circleCheck: CircleCheck,
    circleDashed: CircleDashed,
    refresh: RefreshCw,
  } as const;

  protected readonly analyzeLink = onboardingStepLink('analyze', 'analyze', {});
  protected readonly analyzeSkillsLink = {
    commands: ['/onboarding', 'analyze'],
    queryParams: {},
  };

  protected readonly guidanceOnlyLink = onboardingStepLink(
    'guidance-only',
    'guidance-only',
    {},
  );
  protected readonly newProjectLink = onboardingStepLink(
    'new-project',
    'new-project',
    {},
  );
  protected readonly teamBuilderLink = onboardingStepLink(
    'team-builder',
    'team-builder',
    {},
  );

  /** Skeleton tiles until the first status answer for this workspace. */
  protected readonly loading = computed(
    () =>
      this.status.isLoading() &&
      this.status.status() === null &&
      !this.status.workspaceNotOpen(),
  );

  protected readonly disabledReason = computed(() =>
    this.status.workspaceNotOpen() ? NO_WORKSPACE_REASON : null,
  );

  protected readonly statusUnavailable = computed(
    () =>
      !this.status.workspaceNotOpen() &&
      (this.status.error() !== null || this.status.scanError() !== null),
  );

  constructor() {
    // The store refreshes on workspace changes itself; Home asks once more on
    // entry so the chips are current. Concurrent reads are de-duplicated.
    void this.status.refresh();
    // Read provider readiness on entry; the banner clears when the chosen
    // connection becomes ready without a flag write.
    if (this.readyAvailable) void this.readinessStore.refresh('mount');
    if (this.workspace.hasProjectStep) void this.github.refresh();
  }

  protected retryStatus(): void {
    void this.status.retry();
  }

  protected openFolder(): void {
    void this.status.openFolder();
  }

  protected onOperation({ action, operation }: DeferredOperationAction): void {
    const id = operation.operationId;
    if (action === 'cancel' || action === 'retry-stop')
      void this.github.cancelOperation(id);
    else if (action === 'dismiss') void this.github.dismissOperation(id);
    else {
      this.progress.reviewOperationId.set(id);
      void this.progress.goToStep('project');
    }
  }

  protected async analyzeAnotherProject(): Promise<void> {
    if (this.workspace.hasProjectStep) {
      void this.progress.goToStep('project');
      return;
    }
    const before = this.workspace.activePath();
    if (this.workspace.isElectron) await this.workspace.openFolder();
    else await this.status.openFolder();
    if (this.workspace.activePath() !== before) {
      void this.router.navigate(['/onboarding', 'analyze']);
    }
  }

  protected skip(): void {
    this.flag.markDismissed();
    this.appState.setCurrentView('chat');
  }
}
