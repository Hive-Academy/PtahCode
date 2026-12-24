import {
  DestroyRef,
  Injectable,
  computed,
  inject,
  signal,
} from '@angular/core';
import { GithubSetupService, VSCodeService } from '@ptah-extension/core';
import type {
  GithubDestination,
  GithubFailure,
  GithubFailureCode,
  GithubOperationSnapshot,
  GithubOwnerChoice,
  GithubReadiness,
  GithubRepositoryRef,
  GithubRepositorySummary,
  GithubResult,
  GithubStartOperationParams,
} from '@ptah-extension/shared';
import { SetupProgressStore } from '../ready/setup-progress.store';
import { OnboardingAnnouncerService } from '../shell/onboarding-announcer.service';
import { OnboardingWorkspaceStore } from '../shell/onboarding-workspace.store';
import type {
  CreateRepositoryDraft,
  CreateRepositoryFieldErrors,
} from './create-panel.component';
import {
  childPathOf,
  parseRepositoryInput,
  repositoryNameError,
} from './repository-input';

export type ProjectView = 'choices' | 'clone' | 'create';
type ListState = 'ready' | 'loading' | 'loading-more' | 'failed';
type StartTarget = Pick<
  GithubStartOperationParams,
  'destinationId' | 'expectedChildPath'
> &
  (
    | { readonly kind: 'clone'; readonly repository: string }
    | {
        readonly kind: 'create';
        readonly owner: string;
        readonly ownerChoiceId: string;
        readonly name: string;
        readonly description?: string;
        readonly visibility: 'private' | 'public';
        readonly retryId?: string;
      }
    | { readonly kind: 'clone-created'; readonly operationId: string }
  );

export const BUSY_TEXT =
  'Wait for the running operation, or cancel it, before you start another.';

const EMPTY_DRAFT: CreateRepositoryDraft = {
  ownerChoiceId: '',
  name: '',
  description: '',
  visibility: 'private',
};

/** Shown when the host did not answer, so the panel offers "Check again". */
const CHECK_FAILED: GithubReadiness = {
  accountGeneration: -1,
  checkedAt: '',
  git: { state: 'check-failed' },
  cli: { state: 'check-failed', installSupported: false },
  account: { state: 'check-failed' },
};

const REFUSALS: Partial<Record<GithubFailureCode, string>> = {
  network: 'Ptah could not reach GitHub.',
  timeout: 'GitHub did not answer in time.',
  'signed-out': 'You are signed out of GitHub.',
  'identity-changed':
    'The GitHub account changed. Review the form, then try again.',
  'no-access': "Can't access this repository.",
  'rate-limited': 'GitHub limits requests now. Try again later.',
  'git-missing': 'Ptah could not use Git.',
  'gh-missing': 'Ptah could not use GitHub CLI.',
  busy: BUSY_TEXT,
  'stop-failed': 'Ptah could not stop it. Work may still be running.',
};
const refusalOf = (failure: GithubFailure): string =>
  REFUSALS[failure.code] ?? 'Ptah could not do this. Try again.';

const WORKING: ReadonlySet<GithubOperationSnapshot['state']> = new Set([
  'running',
  'cancelling',
  'stop-failed',
]);
const SETTLED_ACCESS: ReadonlySet<GithubOperationSnapshot['access']> = new Set([
  'verified',
  'read-only',
  'empty',
  'declined',
]);

export function isWorking(operation: GithubOperationSnapshot): boolean {
  return WORKING.has(operation.state);
}

/** A result that the user must still see: running, not open, or without settled Git access. */
export function isOpenOperation(operation: GithubOperationSnapshot): boolean {
  return !(operation.opened && SETTLED_ACCESS.has(operation.access));
}

/**
 * One visit of the Project page. The page provides it, so a new visit has a new
 * draft, and work that was started before is detached: it never opens a folder.
 */
// The page lists it in its providers, so each visit gets its own instance.
@Injectable({ providedIn: 'root' })
export class ProjectStepStore {
  public readonly github = inject(GithubSetupService);
  private readonly workspace = inject(OnboardingWorkspaceStore);
  private readonly announcer = inject(OnboardingAnnouncerService);
  private readonly progress = inject(SetupProgressStore);
  private readonly platform = inject(VSCodeService).config().platform;

  public readonly view = signal<ProjectView>('choices');

  private readonly checking = signal(false);
  private readonly checkFailed = signal(false);
  /** The user asked to sign in again although an account is signed in. */
  private readonly signInAgain = signal(false);
  private readonly setupPending = signal(false);
  public readonly setupRefusal = signal<string | null>(null);
  public readonly browserFailed = signal(false);
  public readonly manualOpen = signal(false);

  public readonly search = signal('');
  public readonly selected = signal<GithubRepositoryRef | null>(null);
  private readonly loaded = signal<readonly GithubRepositorySummary[]>([]);
  private readonly nextPage = signal<number | null>(null);
  public readonly listState = signal<ListState>('ready');
  public readonly searchError = signal<string | null>(null);

  public readonly draft = signal<CreateRepositoryDraft>(EMPTY_DRAFT);
  public readonly owners = signal<readonly GithubOwnerChoice[]>([]);
  public readonly organizationsFailed = signal(false);
  private readonly fieldErrors = signal<CreateRepositoryFieldErrors>({});
  private formAccount: string | null = null;
  private retry: { id: string; owner: string; name: string } | null = null;

  public readonly destination = signal<GithubDestination | null>(null);
  public readonly destinationError = signal<string | null>(null);
  public readonly targetChanged = signal<GithubFailure | null>(null);
  public readonly refusal = signal<string | null>(null);
  private readonly submitting = signal(false);

  private readonly shownId = signal<string | null>(null);
  public readonly operationRefusal = signal<string | null>(null);
  public readonly accessRefusal = signal<string | null>(null);
  private readonly actionPending = signal(false);
  private readonly accessPending = signal(false);
  private readonly openingId = signal<string | null>(null);
  private readonly openFailedId = signal<string | null>(null);
  private readonly visibilities = new Map<string, 'private' | 'public'>();
  /** The operation that may open its folder by itself, with the folder at its start. */
  private readonly attached = signal<{
    readonly id: string;
    readonly activePath: string | null;
  } | null>(null);
  /** A navigation waits for an answer: nothing opens by itself meanwhile. */
  public readonly leaving = signal(false);
  private sequence = 0;
  private departed = false;

  public readonly operations = computed(
    () => this.github.state()?.operations.filter(isOpenOperation) ?? [],
  );
  /** The operation in the full panel. Its settled result stays until the user leaves it. */
  public readonly operation = computed(() => {
    const id = this.shownId();
    return (
      this.github.state()?.operations.find((op) => op.operationId === id) ??
      null
    );
  });
  public readonly working = computed(
    () => this.github.state()?.operations.some(isWorking) ?? false,
  );
  public readonly attachedWork = computed(() => {
    const operation = this.operation();
    return operation &&
      isWorking(operation) &&
      this.attached()?.id === operation.operationId
      ? operation
      : null;
  });
  public readonly hostBusy = computed(() => this.github.state()?.busy ?? false);
  public readonly setupBusy = computed(
    () => this.hostBusy() || this.setupPending(),
  );
  public readonly formBusy = computed(
    () => this.hostBusy() || this.submitting(),
  );
  public readonly operationBusy = computed(
    () => this.hostBusy() || this.actionPending(),
  );
  public readonly accessBusy = this.accessPending.asReadonly();
  public readonly operationOpening = computed(
    () =>
      this.openingId() !== null &&
      this.openingId() === this.operation()?.operationId,
  );

  public readonly readiness = computed<GithubReadiness | null>(() => {
    if (this.checking()) return null;
    if (this.checkFailed()) return CHECK_FAILED;
    const readiness = this.github.state()?.readiness ?? null;
    return readiness && this.signInAgain()
      ? { ...readiness, account: { state: 'signed-out' } }
      : readiness;
  });
  private readonly account = computed(() => {
    const readiness = this.readiness();
    return readiness?.cli.state === 'ready' &&
      readiness.account.state === 'signed-in'
      ? {
          login: readiness.account.login,
          generation: readiness.accountGeneration,
        }
      : null;
  });
  public readonly accountKey = computed(() => {
    const account = this.account();
    return account ? `${account.generation}:${account.login}` : null;
  });
  /** The forms need a verified account and Git. */
  public readonly formReady = computed(
    () => this.account() !== null && this.readiness()?.git.state === 'ready',
  );
  public readonly installState = computed(
    () => this.github.state()?.install ?? null,
  );
  public readonly signInState = computed(
    () => this.github.state()?.signIn ?? null,
  );

  public readonly pasted = computed(() =>
    parseRepositoryInput(this.search(), this.platform),
  );
  public readonly repositories = computed(() => {
    const pasted = this.pasted();
    const text = (
      pasted ? `${pasted.owner}/${pasted.name}` : this.search().trim()
    ).toLowerCase();
    return this.loaded().filter((repository) =>
      `${repository.owner}/${repository.name}`.toLowerCase().includes(text),
    );
  });
  public readonly hasMore = computed(() => this.nextPage() !== null);
  public readonly organizationCount = computed(() => {
    const login = this.account()?.login.toLowerCase();
    const owners = this.loaded().map((entry) => entry.owner.toLowerCase());
    return new Set(owners.filter((owner) => owner !== login)).size;
  });
  public readonly clonePath = computed(() =>
    this.pathFor(this.selected()?.name),
  );
  public readonly createPath = computed(() => {
    const { name } = this.draft();
    return repositoryNameError(name, this.platform) === null
      ? this.pathFor(name)
      : (this.destination()?.parentPath ?? null);
  });
  public readonly createErrors = computed<CreateRepositoryFieldErrors>(() => {
    const destination = this.destinationError();
    return destination
      ? { ...this.fieldErrors(), destination }
      : this.fieldErrors();
  });
  /** Undefined: the panel decides from the path of the operation. */
  public readonly savePath = computed(() => {
    const operation = this.operation();
    if (!operation || !this.destination()) return null;
    const path = this.pathFor(operation.repository.name);
    return path === operation.childPath ? undefined : path;
  });

  /** Continue waits for the check of the opened copy and for the answer of the user. */
  public readonly accessBlock = computed<'checking' | 'question' | null>(() => {
    const operation = this.operation();
    if (!operation?.opened) return null;
    if (
      operation.access === 'needs-setup' ||
      operation.access === 'setup-failed'
    )
      return 'question';
    return this.accessPending() || operation.access === 'checking'
      ? 'checking'
      : null;
  });

  public constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.departed = true;
      this.sequence++;
    });
  }

  public openFailed(operation: GithubOperationSnapshot): boolean {
    return this.openFailedId() === operation.operationId;
  }

  public visibilityOf(
    operation: GithubOperationSnapshot,
  ): 'private' | 'public' | undefined {
    return this.visibilities.get(operation.operationId);
  }

  public choose(view: 'clone' | 'create'): void {
    this.resetForm();
    this.showForm(view);
  }

  public showChoices(): void {
    this.sequence++;
    this.checking.set(false);
    this.signInAgain.set(false);
    this.github.leaveSignIn();
    this.shownId.set(null);
    this.attached.set(null);
    this.view.set('choices');
  }

  // --- GitHub setup -------------------------------------------------------

  public async check(refresh: boolean): Promise<void> {
    const sequence = ++this.sequence;
    this.checking.set(true);
    this.checkFailed.set(false);
    this.setupRefusal.set(null);
    const readiness = await this.github.getReadiness(refresh);
    if (sequence !== this.sequence) return;
    this.checking.set(false);
    this.checkFailed.set(readiness === null);
  }

  public install(): Promise<void> {
    return this.setupRequest(() => this.github.installCli());
  }

  public cancelInstall(): Promise<void> {
    const install = this.installState();
    if (!install) return Promise.resolve();
    return this.setupRequest(() =>
      this.github.cancelInstall(install.installId),
    );
  }

  public signIn(): Promise<void> {
    this.browserFailed.set(false);
    this.manualOpen.set(false);
    return this.setupRequest(() => this.github.startSignIn());
  }

  public cancelSignIn(): Promise<void> {
    const signIn = this.signInState();
    if (!signIn) return Promise.resolve();
    return this.setupRequest(() => this.github.cancelSignIn(signIn.attemptId));
  }

  public async signOut(): Promise<void> {
    const account = this.account();
    if (!account) return;
    await this.setupRequest(() =>
      this.github.signOut(account.login, account.generation),
    );
  }

  public async openSignInPage(): Promise<void> {
    this.browserFailed.set(
      !(await this.github.openPage({ target: 'sign-in' })),
    );
  }

  /** The host has new facts after an installation or a sign-in. */
  public setupFinished(): void {
    this.signInAgain.set(false);
    void this.check(true);
  }

  private async setupRequest(
    run: () => Promise<GithubResult<unknown>>,
  ): Promise<void> {
    this.setupPending.set(true);
    this.setupRefusal.set(null);
    const result = await run();
    this.setupPending.set(false);
    if (!result.ok) this.setupRefusal.set(refusalOf(result.failure));
  }

  // --- Forms --------------------------------------------------------------

  /** A list, an owner and a draft belong to the account that they were read with. */
  public accountRead(key: string): void {
    const previous = this.formAccount;
    this.formAccount = key;
    if (previous !== null && previous !== key) {
      this.loaded.set([]);
      this.nextPage.set(null);
      this.owners.set([]);
      this.organizationsFailed.set(false);
      this.resetForm();
      if (previous.split(':')[1] !== key.split(':')[1])
        this.refusal.set(
          'The GitHub account changed. Review the form, then try again.',
        );
    }
    this.loadForm();
  }

  public loadForm(): void {
    if (!this.formReady()) return;
    if (this.view() === 'clone' && !this.loaded().length)
      void this.loadRepositories(1);
    if (this.view() === 'create' && !this.owners().length)
      void this.loadOwners();
  }

  public loadMore(): Promise<void> {
    const page = this.nextPage();
    return page === null || this.listState() === 'loading-more'
      ? Promise.resolve()
      : this.loadRepositories(page);
  }

  public async loadRepositories(page: number): Promise<void> {
    const account = this.account();
    if (!account) return;
    const key = this.accountKey();
    this.listState.set(page === 1 ? 'loading' : 'loading-more');
    const result = await this.github.listRepositories(page, account.generation);
    if (this.departed) return;
    if (key !== this.accountKey()) return;
    if (!result.ok) {
      this.listState.set('failed');
      return;
    }
    const known = page === 1 ? [] : this.loaded();
    const names = new Set(known.map((entry) => `${entry.owner}/${entry.name}`));
    this.loaded.set([
      ...known,
      ...result.value.repositories.filter(
        (entry) => !names.has(`${entry.owner}/${entry.name}`),
      ),
    ]);
    this.nextPage.set(result.value.nextPage);
    this.listState.set('ready');
  }

  public async loadOwners(): Promise<void> {
    const account = this.account();
    if (!account) return;
    const key = this.accountKey();
    const result = await this.github.listOwners(account.generation);
    if (this.departed || key !== this.accountKey()) return;
    if (!result.ok) {
      this.refusal.set(refusalOf(result.failure));
      return;
    }
    const previous = this.owners().find(
      (owner) => owner.ownerChoiceId === this.draft().ownerChoiceId,
    );
    const { owners } = result.value;
    this.owners.set(owners);
    this.organizationsFailed.set(result.value.organizationsFailed);
    // A new read has new IDs, so keep the owner by name. Default: the account itself.
    const wanted = this.retry?.owner ?? previous?.login ?? account.login;
    const owner =
      owners.find(
        (entry) => entry.login.toLowerCase() === wanted.toLowerCase(),
      ) ?? owners.find((entry) => entry.kind === 'user');
    this.draft.update((draft) => ({
      ...draft,
      ownerChoiceId: owner?.ownerChoiceId ?? '',
    }));
  }

  public changeSearch(text: string): void {
    this.search.set(text);
    this.searchError.set(null);
    this.selectRepository(this.pasted());
  }

  public selectRepository(repository: GithubRepositoryRef | null): void {
    this.selected.set(repository);
    this.searchError.set(null);
    this.forgetTarget();
  }

  public changeDraft(draft: CreateRepositoryDraft): void {
    const before = this.draft();
    this.draft.set(draft);
    this.fieldErrors.update((errors) => ({
      ...errors,
      ...(draft.name !== before.name && { name: undefined }),
      ...(draft.visibility !== before.visibility && { visibility: undefined }),
      ...(draft.description !== before.description && {
        description: undefined,
      }),
      ...(draft.ownerChoiceId !== before.ownerChoiceId && {
        owner: undefined,
        name: undefined,
        visibility: undefined,
      }),
    }));
    this.forgetTarget();
  }

  /** True when the user picked a folder. */
  public async chooseDestination(): Promise<boolean> {
    const result = await this.github.chooseDestination();
    if (this.departed) return false;
    if (!result.ok) {
      this.destinationError.set(
        this.destinationText(result.failure) ??
          'Ptah could not use this folder. Choose another folder.',
      );
      return false;
    }
    if (!result.value) return false;
    this.destination.set(result.value);
    this.destinationError.set(null);
    this.forgetTarget();
    return true;
  }

  /**
   * The only start of a clone or a creation from a form: click and Enter end
   * here. False means that a field needs the user.
   */
  public async submit(): Promise<boolean> {
    if (this.formBusy()) return false;
    this.refusal.set(null);
    this.searchError.set(null);
    this.fieldErrors.set({});
    this.destinationError.set(null);
    if (!this.formReady()) {
      await this.check(true);
      return false;
    }
    const target =
      this.view() === 'create' ? await this.createTarget() : this.cloneTarget();
    if (!target) return false;
    // The values of a changed target are on the screen; this press accepts them.
    this.targetChanged.set(null);
    return this.start(target);
  }

  private cloneTarget(): StartTarget | null {
    const changed = this.targetChanged();
    const repository = changed?.repository ?? this.selected();
    if (!repository) {
      const text = this.search().trim();
      this.searchError.set(
        /[/:]/.test(text) && !this.pasted()
          ? 'Use owner/name or an https://github.com address.'
          : 'Choose a repository first.',
      );
      return null;
    }
    const nameError = repositoryNameError(repository.name, this.platform);
    if (nameError) {
      this.searchError.set(nameError);
      return null;
    }
    const grant = this.grantFor(repository.name, changed);
    return grant
      ? {
          kind: 'clone',
          repository: `${repository.owner}/${repository.name}`,
          ...grant,
        }
      : null;
  }

  private async createTarget(): Promise<StartTarget | null> {
    if (!this.owners().length) {
      this.submitting.set(true);
      await this.loadOwners();
      this.submitting.set(false);
      if (!this.owners().length) return null;
    }
    const draft = this.draft();
    const changed = this.targetChanged();
    const name = changed?.repository?.name ?? draft.name;
    const description = draft.description?.trim() ?? '';
    const owner = this.owners().find(
      (entry) => entry.ownerChoiceId === draft.ownerChoiceId,
    );
    const nameError = repositoryNameError(name, this.platform);
    const errors: CreateRepositoryFieldErrors = {
      ...(nameError && { name: nameError }),
      ...(!owner && { owner: 'Choose an owner.' }),
      ...(description.length > 350 && {
        description: 'Use 350 characters or fewer.',
      }),
    };
    this.fieldErrors.set(errors);
    const grant = this.grantFor(name, changed);
    if (!grant || !owner || Object.keys(errors).length) return null;
    const retry = this.retry;
    this.retry = null;
    const isRetry =
      retry?.owner.toLowerCase() === owner.login.toLowerCase() &&
      retry.name.toLowerCase() === name.toLowerCase();
    return {
      kind: 'create',
      owner: owner.login,
      ownerChoiceId: owner.ownerChoiceId,
      name,
      visibility: draft.visibility,
      ...(description && { description }),
      ...(retry && isRetry && { retryId: retry.id }),
      ...grant,
    };
  }

  private grantFor(
    name: string,
    changed: GithubFailure | null,
  ): Pick<StartTarget, 'destinationId' | 'expectedChildPath'> | null {
    const destination = this.destination();
    if (!destination) {
      this.destinationError.set('Choose a folder.');
      return null;
    }
    return {
      destinationId: destination.destinationId,
      expectedChildPath:
        changed?.childPath ??
        childPathOf(destination.parentPath, name, this.platform),
    };
  }

  private async start(target: StartTarget): Promise<boolean> {
    const account = this.account();
    if (!account) return false;
    const activePath = this.workspace.activePath();
    this.submitting.set(true);
    const result = await this.github.startOperation({
      requestId: crypto.randomUUID(),
      expectedLogin: account.login,
      accountGeneration: account.generation,
      ...target,
    });
    this.submitting.set(false);
    // After a departure the work goes on, but nobody waits for its folder.
    if (this.departed) return result.ok;
    if (!result.ok) {
      this.refuseStart(result.failure);
      return false;
    }
    const { operationId } = result.value;
    if (target.kind === 'create')
      this.visibilities.set(operationId, target.visibility);
    this.attached.set({ id: operationId, activePath });
    this.show(operationId);
    return true;
  }

  private refuseStart(failure: GithubFailure): void {
    const field = (key: keyof CreateRepositoryFieldErrors, text: string) =>
      this.view() === 'create'
        ? this.fieldErrors.set({ [key]: text })
        : this.refusal.set(text);
    const destinationText = this.destinationText(failure);
    if (destinationText) {
      if (failure.code === 'destination-expired') this.destination.set(null);
      this.destinationError.set(destinationText);
      return;
    }
    switch (failure.code) {
      case 'target-changed':
        this.targetChanged.set(failure);
        return;
      case 'invalid-target':
        this.searchError.set(
          'Use owner/name or an https://github.com address.',
        );
        return;
      case 'invalid-name':
        return field('name', "This name can't be used on this computer.");
      case 'name-taken':
        return field('name', 'You already have a repository with this name.');
      case 'visibility-forbidden':
        return field(
          'visibility',
          'This organization does not allow public repositories.',
        );
      case 'owner-denied':
        return field(
          'owner',
          "You can't create repositories in this organization. Choose another owner.",
        );
      case 'create-unconfirmed':
        if (failure.operationId) return this.show(failure.operationId);
        return this.refusal.set(
          `${failure.repository?.name ?? this.draft().name} may exist on GitHub. Ptah could not confirm it.`,
        );
      case 'signed-out':
      case 'identity-changed':
      case 'gh-missing':
      case 'git-missing':
        this.refusal.set(refusalOf(failure));
        void this.check(true);
        return;
      default:
        this.refusal.set(refusalOf(failure));
    }
  }

  private destinationText(failure: GithubFailure): string | null {
    switch (failure.code) {
      case 'destination-expired':
        return 'Choose a folder.';
      case 'destination-not-writable':
        return 'Choose a writable folder.';
      case 'path-too-long':
        return 'The path is too long.';
      case 'target-exists':
        return `${failure.childPath ?? 'This folder'} already exists. Ptah did not change it. Choose another place.`;
      default:
        return null;
    }
  }

  // --- Operations ---------------------------------------------------------

  /** Shows an operation in the full panel. */
  public show(operationId: string): void {
    this.operationRefusal.set(null);
    this.accessRefusal.set(null);
    this.shownId.set(operationId);
    const operation = this.operation();
    if (operation && this.view() === 'choices')
      this.view.set(operation.kind === 'create' ? 'create' : 'clone');
  }

  /** The user looks again at a result: an open copy also gets a new read of its access. */
  public async review(operation: GithubOperationSnapshot): Promise<void> {
    this.show(operation.operationId);
    if (operation.state !== 'succeeded' || !operation.opened) return;
    if (this.workspace.activePath() === operation.childPath)
      await this.checkAccess(operation.operationId);
    else await this.openResult(operation);
  }

  public async cancel(operationId: string): Promise<void> {
    await this.operationRequest(() => this.github.cancelOperation(operationId));
  }

  public checkCreated(operationId: string): Promise<void> {
    return this.operationRequest(() => this.github.checkCreated(operationId));
  }

  public async dismiss(operationId: string): Promise<void> {
    if (!(await this.github.dismissOperation(operationId)))
      this.operationRefusal.set('Ptah could not do this. Try again.');
  }

  public async showFolder(operationId: string): Promise<void> {
    if (!(await this.github.showFolder(operationId)))
      this.operationRefusal.set("Ptah couldn't show the folder.");
  }

  public async viewOnGithub(operationId: string): Promise<void> {
    if (!(await this.github.openPage({ target: 'repository', operationId })))
      this.operationRefusal.set("Couldn't open your browser.");
  }

  /** The state of the attached work changed: open its folder one time. */
  public settleAttached(): void {
    const attached = this.attached();
    const operation = this.operation();
    if (
      !attached ||
      this.leaving() ||
      operation?.operationId !== attached.id ||
      operation.state !== 'succeeded' ||
      operation.opened
    )
      return;
    this.attached.set(null);
    // Another folder is open since the start, so this copy waits for the user.
    if (attached.activePath !== this.workspace.activePath()) {
      this.shownId.set(null);
      this.view.set('choices');
      return;
    }
    void this.openResult(operation);
  }

  public detach(): void {
    this.attached.set(null);
    this.shownId.set(null);
  }

  public async openResult(operation: GithubOperationSnapshot): Promise<void> {
    const { operationId, childPath, repository } = operation;
    if (this.workspace.opening()) return;
    this.show(operationId);
    this.openFailedId.set(null);
    this.openingId.set(operationId);
    this.announcer.announce(`Opening ${childPath}`);
    // The app shell builds the page again for the new folder. That page reads
    // this value and goes on with the Git access check of the opened copy.
    this.progress.reviewOperationId.set(operationId);
    const result = await this.workspace.activate(childPath);
    this.openingId.set(null);
    // The answer can be "superseded" because the old page leaves after the open.
    if (this.workspace.activePath() !== childPath) this.reviewed(operationId);
    if (result.kind === 'failed') this.openFailedId.set(operationId);
    if (result.kind !== 'active' || this.departed) return;
    this.announcer.announce(`${repository.name} is open. Checking Git access.`);
    await this.checkAccess(operationId);
    if (!this.departed) this.reviewed(operationId);
  }

  /** No new page has to show this result. */
  private reviewed(operationId: string): void {
    if (this.progress.reviewOperationId() === operationId)
      this.progress.reviewOperationId.set(null);
  }

  public checkAccess(operationId: string): Promise<void> {
    return this.accessRequest(() => this.github.checkGitAccess(operationId));
  }

  public answerAccess(
    operationId: string,
    answer: 'allow' | 'not-now',
  ): Promise<void> {
    return this.accessRequest(() =>
      this.github.answerGitAccess(operationId, answer),
    );
  }

  /** A new copy of the same repository into the folder on the screen. */
  public async cloneAgain(operation: GithubOperationSnapshot): Promise<void> {
    const { repository } = operation;
    if (this.formBusy()) return;
    const destination = this.destination();
    if (!destination || !this.formReady()) {
      if (operation.remote?.createdByPtah) {
        this.operationRefusal.set(
          destination ? 'Sign in to GitHub first.' : 'Choose a folder.',
        );
        return;
      }
      this.toClone(repository);
      return;
    }
    const target = {
      destinationId: destination.destinationId,
      expectedChildPath: childPathOf(
        destination.parentPath,
        repository.name,
        this.platform,
      ),
    };
    const started = await this.start(
      operation.remote?.createdByPtah
        ? {
            kind: 'clone-created',
            operationId: operation.operationId,
            ...target,
          }
        : {
            kind: 'clone',
            repository: `${repository.owner}/${repository.name}`,
            ...target,
          },
    );
    if (started || operation.operationId !== this.shownId()) return;
    const refusal =
      this.destinationError() ??
      this.searchError() ??
      this.refusal() ??
      this.fieldErrors().name;
    if (this.targetChanged()) this.reviewTarget(operation);
    else this.operationRefusal.set(refusal ?? null);
  }

  /** "Choose another place": the form shows the new path before the next start. */
  public async chooseOtherPlace(
    operation: GithubOperationSnapshot,
  ): Promise<void> {
    if (!(await this.chooseDestination())) {
      this.operationRefusal.set(this.destinationError());
      return;
    }
    this.operationRefusal.set(null);
    if (operation.remote?.createdByPtah) return;
    if (operation.kind === 'create') this.showForm('create');
    else this.toClone(operation.repository);
  }

  /** A repository that exists already must never come back in the create form. */
  public reviewTarget(operation: GithubOperationSnapshot): void {
    const failure = this.targetChanged() ?? operation.failure;
    if (!failure?.repository) return;
    if (operation.kind === 'create' && !operation.remote) {
      this.showForm('create');
    } else {
      this.toClone(failure.repository);
    }
    this.targetChanged.set(failure);
  }

  public toClone(repository: GithubRepositoryRef | null): void {
    this.search.set(repository ? `${repository.owner}/${repository.name}` : '');
    this.showForm('clone');
    this.selectRepository(repository);
  }

  public backToCreate(operation: GithubOperationSnapshot): void {
    const { owner, name } = operation.repository;
    if (this.draft().name !== name) {
      this.draft.set({ ...EMPTY_DRAFT, name });
    }
    this.retry = operation.retryId
      ? { id: operation.retryId, owner, name }
      : null;
    const choice = this.owners().find(
      (entry) => entry.login.toLowerCase() === owner.toLowerCase(),
    );
    if (choice)
      this.draft.update((draft) => ({
        ...draft,
        ownerChoiceId: choice.ownerChoiceId,
      }));
    this.showForm('create');
  }

  public signInForOperation(): void {
    this.showForm(this.view() === 'create' ? 'create' : 'clone');
    this.signInAgain.set(true);
  }

  private showForm(view: 'clone' | 'create'): void {
    this.shownId.set(null);
    this.attached.set(null);
    this.signInAgain.set(false);
    this.view.set(view);
    if (this.formReady()) this.loadForm();
    else if (!this.checking()) void this.check(true);
  }

  private resetForm(): void {
    this.search.set('');
    this.selected.set(null);
    this.searchError.set(null);
    this.draft.update(({ ownerChoiceId }) => ({
      ...EMPTY_DRAFT,
      ownerChoiceId:
        this.owners().find((owner) => owner.kind === 'user')?.ownerChoiceId ??
        ownerChoiceId,
    }));
    this.fieldErrors.set({});
    this.destinationError.set(null);
    this.setupRefusal.set(null);
    this.manualOpen.set(false);
    this.retry = null;
    this.forgetTarget();
  }

  private forgetTarget(): void {
    this.targetChanged.set(null);
    this.refusal.set(null);
  }

  private pathFor(name: string | undefined): string | null {
    const destination = this.destination();
    return destination && name
      ? childPathOf(destination.parentPath, name, this.platform)
      : null;
  }

  private async operationRequest(
    run: () => Promise<GithubResult<unknown>>,
  ): Promise<void> {
    this.actionPending.set(true);
    this.operationRefusal.set(null);
    const result = await run();
    this.actionPending.set(false);
    if (!result.ok) this.operationRefusal.set(refusalOf(result.failure));
  }

  private async accessRequest(
    run: () => Promise<GithubResult<unknown>>,
  ): Promise<void> {
    if (this.accessPending()) return;
    this.accessPending.set(true);
    this.accessRefusal.set(null);
    const result = await run();
    this.accessPending.set(false);
    if (!result.ok) this.accessRefusal.set(refusalOf(result.failure));
  }
}
