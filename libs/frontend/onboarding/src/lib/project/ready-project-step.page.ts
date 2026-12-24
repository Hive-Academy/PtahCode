import { Clipboard } from '@angular/cdk/clipboard';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import type { GithubOperationSnapshot } from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahTooltipDirective,
  SetupFieldDirective,
} from '@ptah-extension/ui';
import {
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  LucideAngularModule,
  RefreshCw,
} from 'lucide-angular';
import { ConnectionLiveStore } from '../ready/connection-live.store';
import { ConnectionReadinessBannerComponent } from '../ready/connection-readiness-banner.component';
import { ProviderReadinessStore } from '../ready/provider-readiness.store';
import { ReadyStepFrameComponent } from '../ready/ready-step-frame.component';
import { StepActionsSlot } from '../ready/step-actions';
import { SetupProgressStore } from '../ready/setup-progress.store';
import { OnboardingAnnouncerService } from '../shell/onboarding-announcer.service';
import { OnboardingWorkspaceStore } from '../shell/onboarding-workspace.store';
import { WorkspaceHeaderComponent } from '../shell/workspace-header.component';
import { ClonePanelComponent } from './clone-panel.component';
import { CreatePanelComponent } from './create-panel.component';
import {
  DeferredOperationsComponent,
  type DeferredOperationAction,
} from './deferred-operations.component';
import {
  GitAccessPanelComponent,
  type GitAccessAction,
} from './git-access-panel.component';
import {
  GithubSetupPanelComponent,
  type GithubSetupAction,
} from './github-setup-panel.component';
import { FolderRepositoryComponent } from './folder-repository.component';
import { LeaveOperationDialogComponent } from './leave-operation-dialog.component';
import { LeaveOperationGate } from './leave-operation.guard';
import {
  OperationPanelComponent,
  type OperationAction,
} from './operation-panel.component';
import {
  ProjectChoiceRowComponent,
  type ProjectChoice,
} from './project-choice-row.component';
import { BUSY_TEXT, ProjectStepStore } from './project-step.store';

const COPY_FAILED = "Couldn't copy. Select the text and copy it yourself.";

/** Get ready, step 2: one open folder. No Git or GitHub check starts before a GitHub choice. */
@Component({
  selector: 'ptah-ready-project-step',
  standalone: true,
  imports: [
    ClonePanelComponent,
    ConnectionReadinessBannerComponent,
    CreatePanelComponent,
    DeferredOperationsComponent,
    FolderRepositoryComponent,
    GitAccessPanelComponent,
    GithubSetupPanelComponent,
    LeaveOperationDialogComponent,
    LucideAngularModule,
    OperationPanelComponent,
    ProjectChoiceRowComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahTooltipDirective,
    ReadyStepFrameComponent,
    SetupFieldDirective,
    WorkspaceHeaderComponent,
  ],
  providers: [ProjectStepStore, LeaveOperationGate, StepActionsSlot],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block', 'data-testid': 'ready-project-step' },
  template: `
    <ptah-ready-step-frame
      step="project"
      heading="Choose your project"
      lead="Ptah works inside one folder."
      [connectionName]="live.name()"
      [connectionState]="live.state()"
      [folder]="workspace.active()?.name ?? null"
      [canContinue]="canContinue()"
      [reason]="reason()"
      [backInside]="backInside()"
      (backed)="backToChoices()"
    >
      <ptah-connection-readiness-banner
        placement="project"
        [chosen]="readiness.chosen()"
      />
      @if (!workspace.hasProjectStep) {
        <ptah-workspace-header [canSwitch]="true" />
      } @else if (store.view() === 'choices') {
        <section
          class="grid min-w-0 gap-2 p-3 text-sm leading-5 [overflow-wrap:anywhere]"
          data-glass-surface="content"
          aria-label="Current folder"
          data-testid="project-folder"
        >
          @if (workspace.opening()?.path; as path) {
            <p class="flex items-center gap-2 text-xs leading-4" tabindex="-1">
              <lucide-angular
                [img]="icons.busy"
                class="size-4 shrink-0 motion-safe:animate-spin"
                aria-hidden="true"
              />Opening {{ path }}...
            </p>
          } @else {
            <div class="flex flex-wrap items-center gap-2">
              <lucide-angular
                [img]="icons.folder"
                class="size-4 shrink-0"
                aria-hidden="true"
              />
              @if (workspace.active(); as folder) {
                <span class="min-w-0 flex-1">
                  <strong class="font-semibold">{{ folder.name }}</strong>
                  <span
                    class="block font-mono text-xs leading-4 text-base-content-muted"
                    >{{ folder.path }}</span
                  >
                  <ptah-folder-repository class="mt-1" />
                </span>
                <span ptahBadge tone="ok">Open</span>
              } @else {
                <span class="min-w-0 flex-1">No folder is open.</span>
              }
              @if (workspace.folders().length > 1) {
                <label class="sr-only" for="project-folder-select"
                  >Switch open folder</label
                >
                <select
                  id="project-folder-select"
                  class="max-w-56"
                  [ptahSetupField]="'workspace'"
                  [disabled]="choicesBusy()"
                  (change)="switchFolder($event)"
                >
                  @if (workspace.activeIndex() < 0) {
                    <option value="-1" selected disabled>
                      Choose a folder
                    </option>
                  }
                  @for (
                    folder of workspace.folders();
                    track folder.path;
                    let index = $index
                  ) {
                    <option
                      [value]="index"
                      [selected]="index === workspace.activeIndex()"
                    >
                      {{ folder.name }}
                    </option>
                  }
                </select>
              }
              <button
                type="button"
                ptahButton
                variant="ghost"
                size="sm"
                aria-label="New folder"
                ptahTooltip="New folder"
                [busy]="choicesBusy()"
                (click)="pickFolder('create')"
              >
                <lucide-angular
                  [img]="icons.newFolder"
                  class="size-3.5"
                  aria-hidden="true"
                />
              </button>
            </div>
          }
          @if (workspace.openFailure(); as failure) {
            <div class="flex flex-wrap items-center gap-2" role="alert">
              <p class="min-w-0 flex-1 text-state-err">
                @if (failure.path) {
                  Couldn't open {{ failure.path }}.
                } @else {
                  Could not open a folder. Please try again.
                }
                @if (failure.stillOpen) {
                  {{ failure.stillOpen }} is still open.
                }
              </p>
              @if (failure.path; as path) {
                <button
                  type="button"
                  ptahButton
                  size="xs"
                  data-testid="project-retry-open"
                  [busy]="choicesBusy()"
                  (click)="openPath(path)"
                >
                  <lucide-angular
                    [img]="icons.retry"
                    class="size-3.5"
                    aria-hidden="true"
                  />Retry opening
                </button>
              }
              <button
                type="button"
                ptahButton
                variant="ghost"
                size="xs"
                [busy]="choicesBusy()"
                (click)="pickFolder('open')"
              >
                Choose another
              </button>
            </div>
          }
        </section>

        <ptah-deferred-operations
          [operations]="store.operations()"
          (chosen)="onDeferred($event)"
        />
        @if (store.operationRefusal(); as text) {
          <p class="text-sm leading-5 text-state-err" role="alert">
            {{ text }}
          </p>
        }

        @if (workspace.active() && store.github.available()) {
          <h2 class="text-xs font-medium leading-4 text-base-content-muted">
            Or use another project
          </h2>
        }
        <div
          class="grid gap-2"
          [class]="
            store.github.available()
              ? '[@container(min-width:800px)]:grid-cols-3'
              : ''
          "
        >
          <ptah-project-choice-row
            choice="folder"
            [primary]="!workspace.active() && !workspace.opening()"
            [busy]="choicesBusy()"
            (chosen)="choose($event)"
          />
          @if (store.github.available()) {
            <ptah-project-choice-row
              choice="clone"
              [busy]="choicesBusy() || store.working()"
              (chosen)="choose($event)"
            />
            <ptah-project-choice-row
              choice="create"
              [busy]="choicesBusy() || store.working()"
              (chosen)="choose($event)"
            />
          }
        </div>
        @if (store.github.available()) {
          @if (store.working()) {
            <p class="text-sm leading-5 text-base-content-muted">
              {{ busyText }}
            </p>
          }
        }
      } @else {
        @if (store.operation(); as operation) {
          <ptah-operation-panel
            #panel
            [operation]="operation"
            [opening]="store.operationOpening()"
            [openFailed]="store.openFailed(operation)"
            [currentFolder]="workspace.active()?.name"
            [visibility]="store.visibilityOf(operation)"
            [savePath]="store.savePath()"
            [busy]="store.operationBusy()"
            [refusal]="store.operationRefusal()"
            (action)="onOperation($event, operation)"
          >
            @if (panel.showsAccess()) {
              <ptah-git-access-panel
                [state]="operation.access"
                [repository]="
                  operation.repository.owner + '/' + operation.repository.name
                "
                [path]="operation.childPath"
                [manualCommand]="operation.manualGitCommand"
                [busy]="store.accessBusy()"
                [refusal]="store.accessRefusal()"
                (action)="onAccess($event, operation)"
              />
            }
          </ptah-operation-panel>
        } @else {
          <ptah-github-setup-panel
            [title]="title()"
            [readiness]="store.readiness()"
            [install]="store.installState()"
            [signIn]="store.signInState()"
            [prompt]="store.github.prompt()"
            [browserFailed]="store.browserFailed()"
            [manualOpen]="store.manualOpen()"
            [busy]="store.setupBusy()"
            [refusal]="store.setupRefusal()"
            (action)="onSetup($event)"
          />
          @if (store.formReady()) {
            <section
              class="p-4"
              data-glass-surface="content"
              [attr.aria-label]="title()"
            >
              @if (store.view() === 'clone') {
                <ptah-clone-panel
                  [formId]="formId"
                  [search]="store.search()"
                  [repositories]="store.repositories()"
                  [pastedRepository]="store.pasted()"
                  [selectedRepository]="store.selected()"
                  [listState]="store.listState()"
                  [hasMore]="store.hasMore()"
                  [organizationCount]="store.organizationCount()"
                  [searchError]="store.searchError()"
                  [destinationError]="store.destinationError()"
                  [childPath]="store.clonePath()"
                  [targetChanged]="store.targetChanged()"
                  [refusal]="store.refusal()"
                  [busy]="store.formBusy()"
                  (searchChange)="store.changeSearch($event)"
                  (repositoryChange)="store.selectRepository($event)"
                  (retryList)="store.loadRepositories(1)"
                  (loadMore)="loadMore()"
                  (chooseFolder)="chooseDestination()"
                  (submitted)="submit()"
                />
              } @else {
                <ptah-create-panel
                  [formId]="formId"
                  [draft]="store.draft()"
                  [owners]="store.owners()"
                  [organizationsFailed]="store.organizationsFailed()"
                  [childPath]="store.createPath()"
                  [errors]="store.createErrors()"
                  [targetChanged]="store.targetChanged()"
                  [refusal]="store.refusal()"
                  [busy]="store.formBusy()"
                  (draftChange)="store.changeDraft($event)"
                  (chooseFolder)="chooseDestination()"
                  (retryOwners)="store.loadOwners()"
                  (submitted)="submit()"
                />
              }
            </section>
          }
        }
      }
      @if (submitAction(); as action) {
        <button
          stepAction
          type="submit"
          ptahButton
          variant="primary"
          [attr.form]="formId"
          [attr.aria-label]="action.name"
          [busy]="store.formBusy()"
        >
          {{ action.label }}
        </button>
      }
    </ptah-ready-step-frame>
    <ptah-leave-operation-dialog
      [operation]="leaveGate.operation()"
      (chosen)="leaveGate.choose($event)"
    />
  `,
})
export class ReadyProjectStepPage {
  protected readonly store = inject(ProjectStepStore);
  /** Read by the leave guard of the route. */
  public readonly leaveGate = inject(LeaveOperationGate);
  protected readonly workspace = inject(OnboardingWorkspaceStore);
  protected readonly live = inject(ConnectionLiveStore);
  protected readonly readiness = inject(ProviderReadinessStore);
  private readonly progress = inject(SetupProgressStore);
  private readonly announcer = inject(OnboardingAnnouncerService);
  private readonly clipboard = inject(Clipboard);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly busyText = BUSY_TEXT;
  protected readonly formId = 'project-step-form';
  protected readonly icons = {
    busy: LoaderCircle,
    folder: FolderOpen,
    newFolder: FolderPlus,
    retry: RefreshCw,
  } as const;

  private readonly setupPanel = viewChild(GithubSetupPanelComponent);
  private readonly clonePanel = viewChild(ClonePanelComponent);
  private readonly createPanel = viewChild(CreatePanelComponent);
  private readonly accessPanel = viewChild(GitAccessPanelComponent);
  /** The panel of the shown operation. The deferred list has its own panels. */
  private readonly operationPanel = viewChild(OperationPanelComponent);
  private readonly returned = signal(false);

  protected readonly choicesBusy = computed(
    () => this.workspace.opening() !== null,
  );
  protected readonly opened = computed(
    () => this.store.operation()?.opened === true,
  );
  /** Back leaves the form first. A running or open copy keeps the step Back. */
  protected readonly backInside = computed(
    () =>
      this.workspace.hasProjectStep &&
      this.store.view() !== 'choices' &&
      !this.store.attachedWork() &&
      !this.opened() &&
      !this.store.operationOpening(),
  );
  protected readonly title = computed(() =>
    this.store.view() === 'create'
      ? 'Create a repository'
      : 'Clone from GitHub',
  );
  protected readonly canContinue = computed(() => {
    if (!this.workspace.active() || this.workspace.opening()) return false;
    if (this.store.view() === 'choices') return true;
    return this.opened() && this.store.accessBlock() === null;
  });
  private readonly formShown = computed(
    () =>
      this.workspace.hasProjectStep &&
      this.store.view() !== 'choices' &&
      !this.store.operation() &&
      this.store.formReady(),
  );
  /** The one primary action of the form. It sits in the footer, where Continue shows later. */
  protected readonly submitAction = computed<{
    readonly label: string;
    readonly name: string;
  } | null>(() => {
    if (!this.formShown()) return null;
    if (this.store.view() === 'create') {
      const label = `Create ${this.store.draft().visibility} repository`;
      return { label, name: label };
    }
    const repository =
      this.store.targetChanged()?.repository ?? this.store.selected();
    return repository
      ? {
          label: 'Clone',
          name: `Clone ${repository.owner}/${repository.name}`,
        }
      : null;
  });
  protected readonly reason = computed(() => {
    if (this.formShown())
      return this.submitAction() ? '' : 'Choose a repository.';
    const block = this.store.accessBlock();
    if (block === 'question') return 'Answer the Git access question.';
    if (block === 'checking') return 'Checking Git access.';
    return this.store.view() === 'choices' && !this.workspace.opening()
      ? 'Open a folder to continue.'
      : '';
  });
  /** One value for each view that must take a focus that got lost. */
  private readonly focusPhase = computed(() => {
    const operation = this.store.operation();
    if (this.store.view() === 'choices')
      return `choices:${this.choicesBusy()}:${this.workspace.openFailure()?.path ?? ''}`;
    if (operation)
      return `operation:${operation.operationId}:${operation.state}:${operation.opened}:${operation.access}:${this.store.operationOpening()}`;
    return `form:${this.store.view()}:${this.store.formReady()}:${this.store.signInState()?.state}:${this.store.installState()?.state}:${this.store.readiness()?.checkedAt}`;
  });

  public constructor() {
    void this.start();
    void this.readiness.refresh('mount');
    effect(() => {
      const key = this.store.accountKey();
      if (key) untracked(() => this.store.accountRead(key));
    });
    let settledSetup = this.setupKey();
    effect(() => {
      const key = this.setupKey();
      untracked(() => {
        if (key !== settledSetup && key && this.store.view() !== 'choices')
          this.store.setupFinished();
        settledSetup = key;
      });
    });
    effect(() => {
      this.store.operation();
      this.store.leaving();
      untracked(() => this.store.settleAttached());
    });
    effect(() => {
      this.leaveGate.operation();
      untracked(() => this.leaveGate.settle());
    });
    let phase = this.focusPhase();
    effect(() => {
      const next = this.focusPhase();
      if (next === phase) return;
      phase = next;
      untracked(() => this.restoreFocus());
    });
  }

  /** Identifies the last installation or sign-in that ended well. */
  private setupKey(): string {
    const install = this.store.installState();
    const signIn = this.store.signInState();
    return [
      install?.state === 'succeeded' ? install.installId : '',
      signIn?.state === 'signed-in' ? signIn.attemptId : '',
    ]
      .filter(Boolean)
      .join(':');
  }

  /** Reads the retained work. This starts no Git or GitHub check of its own. */
  private async start(): Promise<void> {
    const reviewId = this.progress.reviewOperationId();
    await this.store.github.refresh();
    // This page left before the answer, so the next page still needs the value.
    if (this.destroyRef.destroyed) return;
    if (this.progress.reviewOperationId() === reviewId)
      this.progress.reviewOperationId.set(null);
    if (this.returned() || this.store.view() !== 'choices') return;
    this.returned.set(true);
    const operations = this.store.operations();
    const wanted =
      operations.find((entry) => entry.operationId === reviewId) ??
      // A question of the folder that is open comes back with it.
      operations.find(
        (entry) =>
          entry.opened &&
          entry.childPath === this.workspace.activePath() &&
          (entry.access === 'needs-setup' || entry.access === 'setup-failed'),
      );
    if (wanted) await this.store.review(wanted);
  }

  protected choose(choice: ProjectChoice): void {
    if (choice === 'folder') void this.pickFolder('open');
    else this.store.choose(choice);
  }

  protected backToChoices(): void {
    const view = this.store.view();
    this.store.showChoices();
    this.afterRender(() =>
      this.host.nativeElement
        .querySelector<HTMLElement>(
          `ptah-project-choice-row:nth-of-type(${view === 'create' ? 3 : 2}) button`,
        )
        ?.focus(),
    );
  }

  protected async pickFolder(mode: 'open' | 'create'): Promise<void> {
    if (this.choicesBusy()) return;
    const result = await this.workspace.pickAndActivate(mode);
    if (result.kind === 'active') this.announceOpen();
  }

  protected async openPath(path: string): Promise<boolean> {
    if (this.choicesBusy()) return false;
    this.announcer.announce(`Opening ${path}`);
    const result = await this.workspace.activate(path);
    if (result.kind === 'active') this.announceOpen();
    return result.kind === 'active';
  }

  protected switchFolder(event: Event): void {
    if (!(event.target instanceof HTMLSelectElement)) return;
    const folder = this.workspace.folders()[Number(event.target.value)];
    // The select shows the open folder until the host confirms the new one.
    event.target.value = String(this.workspace.activeIndex());
    if (folder && folder.path !== this.workspace.activePath())
      void this.openPath(folder.path);
  }

  private announceOpen(): void {
    const name = this.workspace.active()?.name;
    if (name) this.announcer.announce(`${name} is open`);
  }

  protected onDeferred({ action, operation }: DeferredOperationAction): void {
    const id = operation.operationId;
    switch (action) {
      case 'cancel':
      case 'retry-stop':
        void this.store.cancel(id);
        return;
      case 'dismiss':
        void this.store.dismiss(id);
        return;
      case 'open':
        void this.store.openResult(operation);
        return;
      default:
        void this.store.review(operation);
    }
  }

  protected onSetup(action: GithubSetupAction): void {
    switch (action) {
      case 'cancel-check':
        return this.backToChoices();
      case 'install':
        return void this.store.install();
      case 'cancel-install':
      case 'retry-stop-install':
        return void this.store.cancelInstall();
      case 'sign-in':
        return void this.store.signIn();
      case 'cancel-sign-in':
      case 'retry-stop-sign-in':
        return void this.store.cancelSignIn();
      case 'open-github':
        return void this.store.openSignInPage();
      case 'copy-code':
        return this.copy(
          this.store.github.prompt()?.userCode,
          'Code copied',
          this.store.setupRefusal,
        );
      case 'copy-posix':
      case 'copy-powershell': {
        const commands = this.store.readiness()?.cli.manualSignIn;
        return this.copy(
          action === 'copy-posix' ? commands?.posix : commands?.powershell,
          'Command copied',
          this.store.setupRefusal,
        );
      }
      case 'check':
        return void this.store.check(true);
      case 'get-git':
        return void this.openGitPage();
      case 'get-cli':
        // The host opens no page for GitHub CLI, so the user gets the address.
        return this.store.setupRefusal.set(
          'Open https://cli.github.com in your browser to get GitHub CLI.',
        );
      case 'sign-out':
        return void this.store.signOut();
      case 'toggle-manual':
        return this.store.manualOpen.update((open) => !open);
    }
  }

  private async openGitPage(): Promise<void> {
    if (!(await this.store.github.openPage({ target: 'git-downloads' })))
      this.store.setupRefusal.set("Couldn't open your browser.");
  }

  protected onOperation(
    action: OperationAction,
    operation: GithubOperationSnapshot,
  ): void {
    const id = operation.operationId;
    switch (action) {
      case 'cancel':
      case 'retry-stop':
        return void this.store.cancel(id);
      case 'clone-again':
        return void this.store.cloneAgain(operation);
      case 'choose-place':
        return void this.store.chooseOtherPlace(operation);
      case 'show-folder':
        return void this.store.showFolder(id);
      case 'open':
        return void this.store.openResult(operation);
      case 'open-existing':
        return void this.openExisting(operation);
      case 'review-target':
        return this.store.reviewTarget(operation);
      case 'change-repository':
        return this.store.toClone(null);
      case 'sign-in':
        return this.store.signInForOperation();
      case 'check-github':
        return void this.store.checkCreated(id);
      case 'view-github':
        return void this.store.viewOnGithub(id);
      case 'clone-instead':
        return this.store.toClone(operation.repository);
      case 'back-to-form':
        return this.store.backToCreate(operation);
      case 'review':
        return void this.store.review(operation);
      case 'dismiss':
        void this.store.dismiss(id);
        return this.store.showChoices();
      case 'leave':
        return this.store.showChoices();
    }
  }

  private async openExisting(
    operation: GithubOperationSnapshot,
  ): Promise<void> {
    this.store.showChoices();
    await this.openPath(operation.failure?.childPath ?? operation.childPath);
  }

  protected onAccess(
    action: GitAccessAction,
    operation: GithubOperationSnapshot,
  ): void {
    const id = operation.operationId;
    switch (action) {
      case 'allow':
        return void this.store.answerAccess(id, 'allow');
      case 'decline':
        return void this.store.answerAccess(id, 'not-now');
      case 'check':
        return void this.store.checkAccess(id);
      case 'copy':
        return this.copy(
          operation.manualGitCommand,
          'Command copied',
          this.store.accessRefusal,
        );
    }
  }

  protected async chooseDestination(): Promise<void> {
    await this.store.chooseDestination();
    this.afterRender(() => {
      if (this.clonePanel() && !this.store.destinationError())
        this.host.nativeElement
          .querySelector<HTMLButtonElement>('footer button[type="submit"]')
          ?.focus();
      else (this.clonePanel() ?? this.createPanel())?.focusDestination();
    });
  }

  protected async loadMore(): Promise<void> {
    const count = this.store.repositories().length;
    await this.store.loadMore();
    if (this.store.repositories().length > count)
      this.afterRender(() => this.clonePanel()?.focusRepository(count));
  }

  protected async submit(): Promise<void> {
    if (await this.store.submit()) return;
    this.afterRender(() =>
      (this.clonePanel() ?? this.createPanel())?.focusFirstError(),
    );
  }

  private copy(
    text: string | undefined,
    announcement: string,
    refusal: { set(value: string | null): void },
  ): void {
    if (!text) return;
    if (this.clipboard.copy(text)) {
      refusal.set(null);
      this.announcer.announce(announcement);
    } else refusal.set(COPY_FAILED);
  }

  /** Moves the focus only when the last change removed the focused control. */
  private restoreFocus(): void {
    this.afterRender(() => {
      const root = this.host.nativeElement;
      const active = root.ownerDocument.activeElement;
      if (active && active !== root.ownerDocument.body) return;
      if (this.store.accessBlock() === 'question')
        return this.accessPanel()?.focusResult();
      if (this.canContinue())
        return root
          .querySelector<HTMLButtonElement>('footer button[variant="primary"]')
          ?.focus();
      if (this.store.operation()) return this.operationPanel()?.focusHeading();
      if (this.clonePanel()) return this.clonePanel()?.focusSearch();
      if (this.createPanel())
        return root
          .querySelector<HTMLInputElement>('ptah-create-panel input')
          ?.focus();
      if (this.setupPanel()) return this.setupPanel()?.focusHeading();
      root
        .querySelector<HTMLElement>(
          '[data-testid="project-retry-open"], ptah-project-choice-row button',
        )
        ?.focus();
    });
  }

  private afterRender(run: () => void): void {
    afterNextRender(run, { injector: this.injector });
  }
}
