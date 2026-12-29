import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { addPathDirectories } from '../cli-agents/cli-adapters/fix-path';
import {
  CloneDestinationStore,
  sameRealPath,
  verifyFolderIdentity,
} from './clone-destination';
import type { CloneWorkspaceFsHooks } from './clone-workspace';
import { GhInstaller } from './gh-installer';
import { ghPaths } from './gh-paths';
import {
  GitAccess,
  type GitAccessContext,
  type GitAccessState,
  type GitSetupOutcome,
} from './git-access';
import { GithubApi } from './github-api';
import type {
  AccountGeneration,
  CloneProgress,
  ExternalPagePort,
  FolderIdentity,
  FolderPickerPort,
  GhApiResult,
  GhProcessPort,
  GhRequestPort,
  GhResolverPort,
  GhUseLockPort,
  MainWindowPort,
  OperationRecord,
  OwnerChoiceGrant,
  OwnerWindowId,
} from './github-ports';
import {
  GithubAccount,
  GithubCommands,
  GithubReadiness as GithubReadinessChecker,
} from './github-readiness';
import { GithubSignIn } from './github-sign-in';
import {
  RepositoryOperationRunner,
  type AccountSession,
  type OperationFailure,
  type RunnerOperationView,
} from './repository-operation-runner';
import { canonicalRepositoryTarget } from './repository-target';

export type { GitAccessState } from './git-access';

export type GithubFailureCode =
  | 'network'
  | 'timeout'
  | 'signed-out'
  | 'no-access'
  | 'rate-limited'
  | 'git-missing'
  | 'gh-missing'
  | 'busy'
  | 'invalid-target'
  | 'invalid-name'
  | 'destination-expired'
  | 'destination-not-writable'
  | 'target-exists'
  | 'target-changed'
  | 'path-too-long'
  | 'disk-full'
  | 'identity-changed'
  | 'name-taken'
  | 'owner-denied'
  | 'visibility-forbidden'
  | 'create-rejected'
  | 'create-unconfirmed'
  | 'clone-failed'
  | 'stop-failed'
  | 'unexpected';

export interface GithubRepositoryRef {
  readonly owner: string;
  readonly name: string;
}

export interface GithubFailure {
  readonly code: GithubFailureCode;
  readonly repository?: GithubRepositoryRef;
  readonly childPath?: string;
  readonly operationId?: string;
}

export type GithubResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: GithubFailure };

export interface GithubReadiness {
  readonly accountGeneration: number;
  readonly checkedAt: string;
  readonly git: {
    readonly state: 'ready' | 'missing' | 'too-old' | 'check-failed';
    readonly version?: string;
  };
  readonly cli: {
    readonly state: GithubReadiness['git']['state'];
    readonly version?: string;
    readonly origin?: 'user' | 'ptah';
    readonly manualSignIn?: {
      readonly posix?: string;
      readonly powershell?: string;
    };
    readonly installSupported: boolean;
  };
  readonly account:
    | {
        readonly state: 'signed-in';
        readonly login: string;
        readonly storage: 'system' | 'plain-text' | 'unknown';
      }
    | { readonly state: 'signed-out' | 'check-failed' | 'not-checked' };
}

export interface GithubCliInstallState {
  readonly installId: string;
  readonly state:
    | 'running'
    | 'cancelling'
    | 'stop-failed'
    | 'succeeded'
    | 'failed'
    | 'cancelled';
  /** Meaningful only when `state === 'failed'`; running installs show progress without a stage. */
  readonly stage: 'download' | 'verify' | 'extract' | 'activate';
  readonly error?:
    | 'download'
    | 'integrity'
    | 'extract'
    | 'policy-blocked'
    | 'network'
    | 'not-found-after-install'
    | 'unsupported-platform';
}

export interface GithubSignInState {
  readonly attemptId: string;
  readonly state:
    | 'starting'
    | 'waiting'
    /** Reserved in the contract; sign-in transitions directly to 'signed-in' or a failure state. */
    | 'verifying'
    | 'cancelling'
    | 'stop-failed'
    | 'signed-in'
    | 'cancelled'
    | 'expired'
    | 'denied'
    | 'network'
    | 'prompt-not-recognized'
    | 'failed';
}

export interface GithubDevicePrompt {
  readonly attemptId: string;
  readonly userCode: string;
  readonly verificationUrl: 'https://github.com/login/device';
}

export interface GithubSetupPush {
  readonly state: GithubSetupState;
  readonly prompt?: GithubDevicePrompt;
}

export interface GithubOwnerChoice {
  readonly ownerChoiceId: string;
  readonly login: string;
  readonly kind: 'user' | 'organization';
}

export interface GithubRepositorySummary extends GithubRepositoryRef {
  readonly visibility: 'private' | 'public' | 'internal';
  readonly canPush: boolean;
  readonly pushedAt: string | null;
}

export interface GithubDestination {
  readonly destinationId: string;
  readonly parentPath: string;
}

export interface GithubOperationSnapshot {
  readonly operationId: string;
  readonly kind: GithubStartOperationParams['kind'];
  readonly state: GithubCliInstallState['state'] | 'unconfirmed';
  readonly stage: 'resolve' | 'create' | 'clone';
  readonly repository: GithubRepositoryRef;
  readonly childPath: string;
  readonly cloneStartedAt?: number;
  readonly cloneProgress?: CloneProgress;
  readonly remote?: { readonly url: string; readonly createdByPtah: boolean };
  readonly retainedPath?: string;
  readonly failure?: GithubFailure;
  readonly empty?: boolean;
  readonly createCheck?: 'created' | 'namesake' | 'retry-allowed' | 'unknown';
  readonly retryId?: string;
  readonly opened: boolean;
  readonly access: GitAccessState;
  readonly manualGitCommand?: string;
}

export interface GithubSetupState {
  readonly busy: boolean;
  readonly revision: number;
  readonly readiness: GithubReadiness | null;
  readonly install: GithubCliInstallState | null;
  readonly signIn: GithubSignInState | null;
  readonly operations: readonly GithubOperationSnapshot[];
}

export type GithubStartOperationParams = {
  readonly requestId: string;
  readonly expectedLogin: string;
  readonly accountGeneration: number;
  readonly destinationId: string;
  readonly expectedChildPath: string;
} & (
  | { readonly kind: 'clone'; readonly repository: string }
  | {
      readonly kind: 'create';
      readonly owner: string;
      readonly ownerChoiceId: string;
      readonly retryId?: string;
      readonly name: string;
      readonly description?: string;
      readonly visibility: 'private' | 'public';
    }
  | { readonly kind: 'clone-created'; readonly operationId: string }
);

export type GithubPageTarget =
  | { readonly target: 'sign-in' | 'git-downloads' }
  | { readonly target: 'repository'; readonly operationId: string };

export interface GithubRepositoryPage {
  readonly accountGeneration: number;
  readonly login: string;
  readonly repositories: readonly GithubRepositorySummary[];
  readonly nextPage: number | null;
}

export interface GithubOwnerList {
  readonly accountGeneration: number;
  readonly login: string;
  readonly owners: readonly GithubOwnerChoice[];
  readonly organizationsFailed: boolean;
}

export type GithubSetupChangeListener = (
  ownerWindowId: OwnerWindowId,
  push: GithubSetupPush,
) => void;

export interface GithubSetupServiceOptions {
  readonly processes: GhProcessPort;
  readonly lock: GhUseLockPort;
  readonly ghResolver: GhResolverPort & {
    setManagedBlocked(blocked: boolean): void;
  };
  readonly gitResolver: GhResolverPort;
  readonly request: GhRequestPort;
  readonly mainWindow: MainWindowPort;
  readonly folderPicker: FolderPickerPort;
  readonly externalPage: ExternalPagePort;
  readonly getActiveWorkspacePath: () => string | null;
  readonly cwd: string;
  /** For the log of the host. The outcome has no command output, path or account. */
  readonly onGitSetupFailed?: (outcome: GitSetupOutcome) => void;
  readonly installSupported: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly arch?: NodeJS.Architecture;
  readonly paths?: ReturnType<typeof ghPaths>;
  readonly addPath?: typeof addPathDirectories;
  readonly apiTimeoutMs?: number;
  readonly fsHooks?: CloneWorkspaceFsHooks;
}

interface ActiveInstall {
  readonly installId: string;
  ownerWindowId: OwnerWindowId;
  state: GithubCliInstallState['state'];
  stage: GithubCliInstallState['stage'];
  readonly controller: AbortController;
  promise?: Promise<void>;
}

interface ActiveSignIn {
  readonly attemptId: string;
  ownerWindowId: OwnerWindowId;
  state: GithubSignInState['state'];
  promptAllowed: boolean;
  readonly controller: AbortController;
  resolvePromise?: Promise<void>;
  promise?: Promise<void>;
}

interface InFlightReadiness {
  readonly ownerWindowId: OwnerWindowId;
  readonly seq: number;
  readonly promise: Promise<GithubReadiness>;
}

const DEVICE_SIGN_IN_URL = 'https://github.com/login/device';
const GIT_DOWNLOADS_URL = 'https://git-scm.com/downloads';
const READ_TIMEOUT_MS = 60_000;

function cloneReadiness(readiness: GithubReadiness): GithubReadiness {
  return {
    accountGeneration: readiness.accountGeneration,
    checkedAt: readiness.checkedAt,
    git: { ...readiness.git },
    cli: {
      ...readiness.cli,
      ...(readiness.cli.manualSignIn
        ? { manualSignIn: { ...readiness.cli.manualSignIn } }
        : {}),
    },
    account: { ...readiness.account },
  };
}

function cloneInstall(state: GithubCliInstallState): GithubCliInstallState {
  return { ...state };
}

function cloneSignIn(state: GithubSignInState): GithubSignInState {
  return { ...state };
}

function projectFailure(failure: OperationFailure): GithubFailure {
  return {
    code: failure.code,
    ...(failure.repository
      ? {
          repository: {
            owner: failure.repository.owner,
            name: failure.repository.name,
          },
        }
      : {}),
    ...(failure.childPath !== undefined
      ? { childPath: failure.childPath }
      : {}),
    ...(failure.operationId !== undefined
      ? { operationId: failure.operationId }
      : {}),
  };
}

function projectOperation(view: RunnerOperationView): GithubOperationSnapshot {
  const { record, retryId } = view;
  return {
    operationId: record.operationId,
    kind: record.kind,
    state: record.state,
    stage: record.stage,
    repository: {
      owner: record.repository.owner,
      name: record.repository.name,
    },
    childPath: record.childPath,
    ...(record.state === 'running' && record.cloneStartedAt !== undefined
      ? {
          cloneStartedAt: record.cloneStartedAt,
          ...(record.cloneProgress
            ? { cloneProgress: { ...record.cloneProgress } }
            : {}),
        }
      : {}),
    ...(record.remote
      ? {
          remote: {
            url: record.remote.repository.url,
            createdByPtah: record.remote.createdByPtah,
          },
        }
      : {}),
    ...(record.retainedPath !== undefined
      ? { retainedPath: record.retainedPath }
      : {}),
    ...(record.failure ? { failure: projectFailure(record.failure) } : {}),
    ...(record.empty !== undefined ? { empty: record.empty } : {}),
    ...(record.createCheck !== undefined
      ? { createCheck: record.createCheck }
      : {}),
    ...(retryId !== undefined ? { retryId } : {}),
    opened: record.opened,
    access: record.access,
    ...(record.manualGitCommand !== undefined &&
    record.access !== 'foreign-helper'
      ? { manualGitCommand: record.manualGitCommand }
      : {}),
  };
}

function manualSetupGitCommand(
  ghPath: string | undefined,
  platform: NodeJS.Platform,
): string {
  if (!ghPath) {
    return 'gh auth setup-git --hostname github.com';
  }
  if (platform === 'win32') {
    return `& '${ghPath.replace(/'/g, "''")}' auth setup-git --hostname github.com`;
  }
  return `'${ghPath.replace(/'/g, "'\\''")}' auth setup-git --hostname github.com`;
}

function mapApiErrorCode(
  result: Exclude<GhApiResult<unknown>, { kind: 'ok' }>,
  expectedGeneration: AccountGeneration,
  currentGeneration: AccountGeneration,
): GithubFailureCode {
  if (result.kind === 'stop-failed') return 'stop-failed';
  if (result.kind === 'http') {
    if (result.status === 401) return 'signed-out';
    if (result.status === 403 || result.status === 429) return 'rate-limited';
    if (result.status === 404) return 'no-access';
    return 'unexpected';
  }
  if (result.kind === 'timeout') return 'timeout';
  if (result.kind === 'network') return 'network';
  if (currentGeneration !== expectedGeneration) return 'identity-changed';
  return 'unexpected';
}

function mapInstallOutcome(
  installId: string,
  outcome: Awaited<ReturnType<GhInstaller['install']>>,
  fallbackStage: GithubCliInstallState['stage'],
): GithubCliInstallState {
  switch (outcome) {
    case 'installed':
      return { installId, state: 'succeeded', stage: 'activate' };
    case 'cancelled':
      return { installId, state: 'cancelled', stage: fallbackStage };
    case 'stop-failed':
      return { installId, state: 'stop-failed', stage: fallbackStage };
    case 'download':
    case 'unsupported-platform':
      return { installId, state: 'failed', stage: 'download', error: outcome };
    case 'integrity':
      return {
        installId,
        state: 'failed',
        stage: 'verify',
        error: 'integrity',
      };
    case 'extract':
      return { installId, state: 'failed', stage: 'extract', error: 'extract' };
    case 'policy-blocked':
    case 'not-found-after-install':
      return { installId, state: 'failed', stage: 'activate', error: outcome };
    case 'busy':
      return {
        installId,
        state: 'failed',
        stage: 'download',
        error: 'download',
      };
  }
}

/** A stop that throws is not confirmed. */
function confirmedStop(stop: Promise<boolean>): Promise<boolean> {
  // degradation-audit: reported - false keeps the stop-failed state, so the
  // window shows that the process may still run and offers the stop again.
  return stop.catch(() => false);
}

export class GithubSetupService {
  private readonly platform: NodeJS.Platform;
  private readonly processes: GhProcessPort;
  private readonly lock: GhUseLockPort;
  private readonly ghResolver: GhResolverPort & {
    setManagedBlocked(blocked: boolean): void;
  };
  private readonly gitResolver: GhResolverPort;
  private readonly mainWindow: MainWindowPort;
  private readonly folderPicker: FolderPickerPort;
  private readonly externalPage: ExternalPagePort;
  private readonly getActiveWorkspacePath: () => string | null;
  private readonly installSupported: boolean;

  private readonly account: GithubAccount;
  private readonly commands: GithubCommands;
  private readonly api: GithubApi;
  private readonly readinessChecker: GithubReadinessChecker;
  private readonly signIn: GithubSignIn;
  private readonly gitAccess: GitAccess;
  private readonly destinations: CloneDestinationStore;
  private readonly installer: GhInstaller;
  private readonly runner: RepositoryOperationRunner;

  private readonly listeners = new Set<GithubSetupChangeListener>();
  private readonly destroyedWindows = new Set<OwnerWindowId>();
  private readonly windowControllers = new Map<
    OwnerWindowId,
    Set<AbortController>
  >();
  private readonly declinedOperations = new Set<string>();
  private readonly cachedCanPush = new Map<
    string,
    { readonly accountGeneration: AccountGeneration; readonly canPush: boolean }
  >();
  private readonly inFlightAccess = new Map<
    string,
    Promise<GithubResult<GithubOperationSnapshot>>
  >();
  private readonly inFlightAnswer = new Map<
    string,
    Promise<GithubResult<GithubOperationSnapshot>>
  >();
  private readonly activeAnswerTokens = new Map<string, symbol>();

  private revision = 0;
  private shuttingDown = false;
  private probingRunnerBusy = false;
  private bootRecoveryStopFailed = false;
  private lastReportedBusy = false;
  private stopRetryPromise: Promise<boolean> | null = null;
  private retryNeededAfterCurrent = false;

  private readiness: GithubReadiness | null = null;
  private readinessOwnerWindowId: OwnerWindowId | null = null;
  private readinessSeq = 0;
  private inFlightReadiness: InFlightReadiness | null = null;

  private activeInstall: ActiveInstall | null = null;
  private lastInstall: GithubCliInstallState | null = null;
  private lastInstallOwnerWindowId: OwnerWindowId | null = null;

  private activeSignIn: ActiveSignIn | null = null;
  private lastSignIn: GithubSignInState | null = null;
  private lastSignInOwnerWindowId: OwnerWindowId | null = null;

  private signingOut = false;
  private signOutController: AbortController | null = null;
  private signOutPromise: Promise<void> | null = null;

  private readonly unsubReload: () => void;
  private readonly unsubDestroyed: () => void;

  constructor(options: GithubSetupServiceOptions) {
    this.platform = options.platform ?? process.platform;
    this.processes = options.processes;
    this.lock = options.lock;
    this.ghResolver = options.ghResolver;
    this.gitResolver = options.gitResolver;
    this.mainWindow = options.mainWindow;
    this.folderPicker = options.folderPicker;
    this.externalPage = options.externalPage;
    this.getActiveWorkspacePath = options.getActiveWorkspacePath;
    this.installSupported = options.installSupported;

    this.account = new GithubAccount();
    this.commands = new GithubCommands({
      lock: options.lock,
      processes: options.processes,
      gh: options.ghResolver,
      git: options.gitResolver,
      cwd: options.cwd,
      env: options.env as NodeJS.ProcessEnv | undefined,
    });
    this.api = new GithubApi(this.commands, this.account);
    this.readinessChecker = new GithubReadinessChecker(
      this.commands,
      this.api,
      this.account,
      options.installSupported,
      this.platform,
    );
    this.signIn = new GithubSignIn(this.commands, this.api, this.account);
    this.gitAccess = new GitAccess(this.commands, options.onGitSetupFailed);
    this.destinations = new CloneDestinationStore(this.platform);
    this.installer = new GhInstaller({
      processes: options.processes,
      request: options.request,
      lock: options.lock,
      resolver: options.ghResolver,
      operationActive: () => this.operationActive(),
      paths: options.paths,
      platform: this.platform,
      arch: options.arch,
      addPath: options.addPath,
    });
    this.runner = new RepositoryOperationRunner({
      api: this.api,
      processes: options.processes,
      lock: options.lock,
      gitResolver: options.gitResolver,
      ghResolver: options.ghResolver,
      destinations: this.destinations,
      getAccountSession: () => this.currentAccountSession(),
      isExternalBusy: () => this.isExternalBusy(),
      onChange: () => this.handleRunnerChange(),
      env: options.env,
      platform: this.platform,
      apiTimeoutMs: options.apiTimeoutMs,
      fsHooks: options.fsHooks,
      retryCommandStop: async () =>
        (await this.commands.retryStop()) &&
        (await this.processes.retryFenced()) === 'confirmed',
    });

    this.unsubReload = this.mainWindow.onReload((windowId) => {
      this.handleWindowReload(windowId);
    });
    this.unsubDestroyed = this.mainWindow.onDestroyed((windowId) => {
      this.handleWindowDestroyed(windowId);
    });
    options.processes.onFenceChange?.(() => this.handleFenceChange());
  }

  /** Synchronous mutual-exclusion check for the installer. */
  operationActive(): boolean {
    if (
      this.shuttingDown ||
      this.activeSignIn !== null ||
      this.signingOut ||
      this.bootRecoveryStopFailed ||
      this.commands.hasUnconfirmed() ||
      (this.processes.hasFenced?.() ?? false)
    ) {
      return true;
    }
    this.probingRunnerBusy = true;
    try {
      return this.runner.isBusy();
    } finally {
      this.probingRunnerBusy = false;
    }
  }

  async recoverAtBoot(
    signal?: AbortSignal,
  ): Promise<Awaited<ReturnType<GhInstaller['recoverAtBoot']>>> {
    if (this.shuttingDown) return 'cancelled';
    if (this.bootRecoveryStopFailed) {
      await this.retryUnconfirmedStops();
      if (this.shuttingDown) return 'cancelled';
    }
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) controller.abort();
    try {
      const res = await this.installer.recoverAtBoot(controller.signal);
      if (res === 'stop-failed' && !this.shuttingDown) {
        this.bootRecoveryStopFailed = true;
        this.bumpAndEmit();
      }
      return res;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  onChange(listener: GithubSetupChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(ownerWindowId: OwnerWindowId): GithubSetupState {
    this.adoptOwnerlessWork(ownerWindowId);
    const alive = !this.destroyedWindows.has(ownerWindowId);
    const readiness =
      alive && this.readiness && this.readinessOwnerWindowId === ownerWindowId
        ? cloneReadiness(this.readiness)
        : null;
    const installOwner =
      this.activeInstall?.ownerWindowId ?? this.lastInstallOwnerWindowId;
    const install =
      alive && this.lastInstall && installOwner === ownerWindowId
        ? cloneInstall(this.lastInstall)
        : null;
    const signInOwner =
      this.activeSignIn?.ownerWindowId ?? this.lastSignInOwnerWindowId;
    const signIn =
      alive && this.lastSignIn && signInOwner === ownerWindowId
        ? cloneSignIn(this.lastSignIn)
        : null;
    const operations = alive
      ? this.runner.getOperations(ownerWindowId).map(projectOperation)
      : [];

    const busy = this.isBusy();
    if (alive) this.lastReportedBusy = busy;
    return {
      busy,
      revision: this.revision,
      readiness,
      install,
      signIn,
      operations,
    };
  }

  async getReadiness(
    ownerWindowId: OwnerWindowId,
    params?: { readonly refresh?: boolean },
  ): Promise<GithubReadiness> {
    if (this.shuttingDown || this.destroyedWindows.has(ownerWindowId)) {
      return this.failedReadinessSnapshot();
    }
    if (this.hasPendingUnconfirmedStops()) {
      const cleared = await this.retryUnconfirmedStops();
      if (
        this.shuttingDown ||
        this.destroyedWindows.has(ownerWindowId) ||
        !cleared
      ) {
        return this.failedReadinessSnapshot();
      }
    }
    const refresh = params?.refresh === true;
    if (
      !refresh &&
      this.readiness &&
      this.readinessOwnerWindowId === ownerWindowId &&
      this.readiness.accountGeneration === this.account.generation
    ) {
      return cloneReadiness(this.readiness);
    }
    if (!refresh && this.inFlightReadiness?.ownerWindowId === ownerWindowId) {
      return this.inFlightReadiness.promise;
    }
    if (refresh) {
      this.ghResolver.invalidate();
      this.gitResolver.invalidate();
    }

    const seq = ++this.readinessSeq;
    const promise = this.runWindowScoped(
      ownerWindowId,
      async (signal) => {
        try {
          const result = await this.readinessChecker.check(signal);
          if (
            this.shuttingDown ||
            this.destroyedWindows.has(ownerWindowId) ||
            signal.aborted
          ) {
            return this.failedReadinessSnapshot();
          }
          if (seq === this.readinessSeq) {
            this.readiness = result;
            this.readinessOwnerWindowId = ownerWindowId;
            this.bumpAndEmit();
          }
          return cloneReadiness(result);
        } catch {
          return this.failedReadinessSnapshot();
        } finally {
          if (this.inFlightReadiness?.seq === seq) {
            this.inFlightReadiness = null;
          }
        }
      },
      READ_TIMEOUT_MS,
    );

    this.inFlightReadiness = { ownerWindowId, seq, promise };
    return promise;
  }

  async installCli(
    ownerWindowId: OwnerWindowId,
  ): Promise<GithubResult<GithubCliInstallState>> {
    if (this.destroyedWindows.has(ownerWindowId)) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    if (this.shuttingDown) {
      return { ok: false, failure: { code: 'busy' } };
    }
    if (this.hasPendingUnconfirmedStops()) {
      const cleared = await this.retryUnconfirmedStops();
      if (this.destroyedWindows.has(ownerWindowId)) {
        return { ok: false, failure: { code: 'unexpected' } };
      }
      if (this.shuttingDown || !cleared) {
        return { ok: false, failure: { code: 'busy' } };
      }
    }
    if (this.isBusy()) {
      return { ok: false, failure: { code: 'busy' } };
    }

    const installId = randomUUID();
    const controller = new AbortController();
    const active: ActiveInstall = {
      installId,
      ownerWindowId,
      state: 'running',
      stage: 'download',
      controller,
    };
    this.activeInstall = active;
    this.lastInstall = { installId, state: 'running', stage: 'download' };
    this.lastInstallOwnerWindowId = ownerWindowId;
    this.bumpAndEmit();

    active.promise = this.runInstall(active);
    return {
      ok: true,
      value: { installId, state: 'running', stage: 'download' },
    };
  }

  async cancelInstall(
    ownerWindowId: OwnerWindowId,
    installId: string,
  ): Promise<GithubResult<GithubCliInstallState>> {
    if (this.destroyedWindows.has(ownerWindowId)) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    const active = this.activeInstall;
    if (active && active.installId === installId) {
      if (active.ownerWindowId !== ownerWindowId) {
        return { ok: false, failure: { code: 'unexpected' } };
      }
      if (active.state === 'running') {
        active.state = 'cancelling';
        this.lastInstall = {
          installId,
          state: 'cancelling',
          stage: active.stage,
        };
        this.bumpAndEmit();
        active.controller.abort();
        await active.promise;
        return {
          ok: true,
          value: cloneInstall(
            this.lastInstall ?? {
              installId,
              state: 'cancelled',
              stage: active.stage,
            },
          ),
        };
      }
      if (active.state === 'cancelling') {
        await active.promise;
        return {
          ok: true,
          value: cloneInstall(
            this.lastInstall ?? {
              installId,
              state: 'cancelled',
              stage: active.stage,
            },
          ),
        };
      }
      if (active.state === 'stop-failed') {
        const confirmed = await this.retryUnconfirmedStops();
        if (confirmed && this.activeInstall !== active) {
          if (
            this.lastInstall &&
            this.lastInstall.installId === installId &&
            this.lastInstallOwnerWindowId === ownerWindowId
          ) {
            return { ok: true, value: cloneInstall(this.lastInstall) };
          }
          return {
            ok: true,
            value: { installId, state: 'cancelled', stage: active.stage },
          };
        }
        return {
          ok: true,
          value: { installId, state: 'stop-failed', stage: active.stage },
        };
      }
    }

    if (
      this.lastInstall &&
      this.lastInstall.installId === installId &&
      this.lastInstallOwnerWindowId === ownerWindowId
    ) {
      return { ok: true, value: cloneInstall(this.lastInstall) };
    }
    return { ok: false, failure: { code: 'unexpected' } };
  }

  async startSignIn(
    ownerWindowId: OwnerWindowId,
  ): Promise<GithubResult<GithubSignInState>> {
    if (this.destroyedWindows.has(ownerWindowId)) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    if (this.shuttingDown) {
      return { ok: false, failure: { code: 'busy' } };
    }
    if (this.hasPendingUnconfirmedStops()) {
      const cleared = await this.retryUnconfirmedStops();
      if (this.destroyedWindows.has(ownerWindowId)) {
        return { ok: false, failure: { code: 'unexpected' } };
      }
      if (this.shuttingDown || !cleared) {
        return { ok: false, failure: { code: 'busy' } };
      }
    }
    if (this.isBusy()) {
      return { ok: false, failure: { code: 'busy' } };
    }

    const attemptId = randomUUID();
    const controller = new AbortController();
    const deliverPrompt = this.mainWindow.captureDelivery(ownerWindowId);
    const active: ActiveSignIn = {
      attemptId,
      ownerWindowId,
      state: 'starting',
      promptAllowed: true,
      controller,
    };
    this.activeSignIn = active;
    this.lastSignIn = { attemptId, state: 'starting' };
    this.lastSignInOwnerWindowId = ownerWindowId;
    this.bumpAndEmit();

    const finishStopped = (): GithubResult<GithubSignInState> | null => {
      const destroyed = this.destroyedWindows.has(ownerWindowId);
      if (!this.shuttingDown && !destroyed && !controller.signal.aborted) {
        return null;
      }
      if (this.activeSignIn === active) this.activeSignIn = null;
      // Keep the recorded owner: the next window can have adopted this attempt.
      this.lastSignIn = { attemptId, state: 'cancelled' };
      this.bumpAndEmit();
      return destroyed
        ? { ok: false, failure: { code: 'unexpected' } }
        : { ok: true, value: { attemptId, state: 'cancelled' } };
    };

    let ghPath: string;
    let markResolved!: () => void;
    active.resolvePromise = new Promise<void>((resolve) => {
      markResolved = resolve;
    });
    try {
      const resolved = await this.resolveReadyGh(controller.signal);
      const stopped = finishStopped();
      if (stopped) return stopped;
      if (resolved.kind !== 'ready') {
        if (this.activeSignIn === active) this.activeSignIn = null;
        this.lastSignIn = null;
        this.lastSignInOwnerWindowId = null;
        this.bumpAndEmit();
        return { ok: false, failure: { code: 'gh-missing' } };
      }
      ghPath = resolved.path;
    } catch {
      const stopped = finishStopped();
      if (stopped) return stopped;
      if (this.activeSignIn === active) this.activeSignIn = null;
      this.lastSignIn = null;
      this.lastSignInOwnerWindowId = null;
      this.bumpAndEmit();
      return { ok: false, failure: { code: 'gh-missing' } };
    } finally {
      markResolved();
    }

    active.promise = this.runSignIn(active, ghPath, deliverPrompt);
    return { ok: true, value: { attemptId, state: 'starting' } };
  }

  async cancelSignIn(
    ownerWindowId: OwnerWindowId,
    attemptId: string,
  ): Promise<GithubResult<GithubSignInState>> {
    if (this.destroyedWindows.has(ownerWindowId)) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    const active = this.activeSignIn;
    if (active && active.attemptId === attemptId) {
      if (active.ownerWindowId !== ownerWindowId) {
        return { ok: false, failure: { code: 'unexpected' } };
      }
      active.promptAllowed = false;
      if (
        active.state === 'starting' ||
        active.state === 'waiting' ||
        active.state === 'verifying'
      ) {
        active.state = 'cancelling';
        this.lastSignIn = { attemptId, state: 'cancelling' };
        this.bumpAndEmit();
        active.controller.abort();
        this.signIn.cancel();
        if (active.resolvePromise) await active.resolvePromise;
        if (active.promise) await active.promise;
        return {
          ok: true,
          value: cloneSignIn(
            this.lastSignIn ?? { attemptId, state: 'cancelled' },
          ),
        };
      }
      if (active.state === 'cancelling') {
        if (active.resolvePromise) await active.resolvePromise;
        if (active.promise) await active.promise;
        return {
          ok: true,
          value: cloneSignIn(
            this.lastSignIn ?? { attemptId, state: 'cancelled' },
          ),
        };
      }
      if (active.state === 'stop-failed') {
        const confirmed = await this.retryUnconfirmedStops();
        if (confirmed && this.activeSignIn !== active) {
          if (
            this.lastSignIn &&
            this.lastSignIn.attemptId === attemptId &&
            this.lastSignInOwnerWindowId === ownerWindowId
          ) {
            return { ok: true, value: cloneSignIn(this.lastSignIn) };
          }
          return { ok: true, value: { attemptId, state: 'cancelled' } };
        }
        return { ok: true, value: { attemptId, state: 'stop-failed' } };
      }
    }

    if (
      this.lastSignIn &&
      this.lastSignIn.attemptId === attemptId &&
      this.lastSignInOwnerWindowId === ownerWindowId
    ) {
      return { ok: true, value: cloneSignIn(this.lastSignIn) };
    }
    return { ok: false, failure: { code: 'unexpected' } };
  }

  async signOut(
    ownerWindowId: OwnerWindowId,
    params: {
      readonly expectedLogin: string;
      readonly accountGeneration: number;
    },
  ): Promise<GithubResult<GithubReadiness>> {
    if (this.destroyedWindows.has(ownerWindowId)) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    if (this.shuttingDown) {
      return { ok: false, failure: { code: 'busy' } };
    }
    if (this.hasPendingUnconfirmedStops()) {
      const cleared = await this.retryUnconfirmedStops();
      if (this.destroyedWindows.has(ownerWindowId)) {
        return { ok: false, failure: { code: 'unexpected' } };
      }
      if (this.shuttingDown || !cleared) {
        return { ok: false, failure: { code: 'busy' } };
      }
    }
    if (this.isBusy()) {
      return { ok: false, failure: { code: 'busy' } };
    }
    const actor = this.account.actor;
    if (!actor) {
      return { ok: false, failure: { code: 'signed-out' } };
    }
    if (
      this.account.generation !== params.accountGeneration ||
      actor.login !== params.expectedLogin
    ) {
      return { ok: false, failure: { code: 'identity-changed' } };
    }

    const controller = new AbortController();
    this.signingOut = true;
    this.signOutController = controller;
    if (this.lastSignInOwnerWindowId === ownerWindowId) {
      this.lastSignIn = null;
      this.lastSignInOwnerWindowId = null;
    }
    if (this.readinessOwnerWindowId === ownerWindowId) {
      this.readiness = null;
      this.readinessOwnerWindowId = null;
    }
    this.bumpAndEmit();

    let result: GithubResult<GithubReadiness> = {
      ok: false,
      failure: { code: 'unexpected' },
    };
    const work = (async () => {
      try {
        const loggedOut = await this.readinessChecker.signOut(
          controller.signal,
        );
        this.api.revokeWindow(ownerWindowId);
        if (
          this.shuttingDown ||
          this.destroyedWindows.has(ownerWindowId) ||
          controller.signal.aborted
        ) {
          result = {
            ok: false,
            failure: { code: this.shuttingDown ? 'stop-failed' : 'unexpected' },
          };
          return;
        }
        const checked = await this.readinessChecker.check(controller.signal);
        if (!this.destroyedWindows.has(ownerWindowId)) {
          this.readiness = checked;
          this.readinessOwnerWindowId = ownerWindowId;
        }
        result = loggedOut
          ? { ok: true, value: cloneReadiness(checked) }
          : { ok: false, failure: { code: 'unexpected' } };
      } catch {
        result = { ok: false, failure: { code: 'unexpected' } };
      } finally {
        this.signingOut = false;
        if (this.signOutController === controller) {
          this.signOutController = null;
        }
        this.signOutPromise = null;
        this.bumpAndEmit();
      }
    })();

    this.signOutPromise = work;
    await work;
    return result;
  }

  async openPage(
    ownerWindowId: OwnerWindowId,
    target: GithubPageTarget,
  ): Promise<{ readonly opened: boolean }> {
    if (this.shuttingDown || this.destroyedWindows.has(ownerWindowId)) {
      return { opened: false };
    }
    let url: string | null = null;
    if (target.target === 'sign-in') {
      url = DEVICE_SIGN_IN_URL;
    } else if (target.target === 'git-downloads') {
      url = GIT_DOWNLOADS_URL;
    } else if (target.target === 'repository') {
      const record = this.runner.getOperation(
        ownerWindowId,
        target.operationId,
      )?.record;
      // A namesake is not proven to be ours, so it has no remote. The user can still look at it.
      const namesake =
        record?.createCheck === 'namesake'
          ? record.failure?.repository
          : undefined;
      const remoteUrl =
        record?.remote?.repository.url ??
        (namesake &&
          canonicalRepositoryTarget(
            namesake.owner,
            namesake.name,
            this.platform,
          )?.httpsUrl);
      if (remoteUrl && remoteUrl.startsWith('https://github.com/')) {
        url = remoteUrl;
      }
    }
    if (!url) return { opened: false };
    try {
      const opened = await this.externalPage.open(ownerWindowId, url);
      return { opened: Boolean(opened) };
    } catch {
      return { opened: false };
    }
  }

  async listRepositories(
    ownerWindowId: OwnerWindowId,
    params: { readonly page: number; readonly accountGeneration: number },
  ): Promise<GithubResult<GithubRepositoryPage>> {
    if (this.shuttingDown || this.destroyedWindows.has(ownerWindowId)) {
      return {
        ok: false,
        failure: { code: this.shuttingDown ? 'busy' : 'unexpected' },
      };
    }
    if (!Number.isSafeInteger(params.page) || params.page < 1) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    if (this.hasPendingUnconfirmedStops()) {
      const cleared = await this.retryUnconfirmedStops();
      if (this.destroyedWindows.has(ownerWindowId)) {
        return { ok: false, failure: { code: 'unexpected' } };
      }
      if (this.shuttingDown || !cleared) {
        return { ok: false, failure: { code: 'busy' } };
      }
    }
    if (!this.account.actor) {
      this.syncLostAccountReadiness();
      return { ok: false, failure: { code: 'signed-out' } };
    }
    if (this.account.generation !== params.accountGeneration) {
      this.syncLostAccountReadiness();
      return { ok: false, failure: { code: 'identity-changed' } };
    }

    return this.runWindowScoped(
      ownerWindowId,
      async (signal) => {
        const beforeActor = this.account.actor;
        const beforeGeneration = this.account.generation;
        try {
          const res = await this.api.repositories(signal, params.page);
          if (this.destroyedWindows.has(ownerWindowId)) {
            return { ok: false, failure: { code: 'unexpected' } };
          }
          if (res.kind !== 'ok') {
            const code = mapApiErrorCode(
              res,
              params.accountGeneration,
              this.account.generation,
            );
            if (code === 'signed-out') {
              this.account.observe(null);
            }
            const lostAccount =
              (beforeActor !== null && !this.account.actor) ||
              code === 'signed-out';
            if (lostAccount || this.account.generation !== beforeGeneration) {
              this.syncLostAccountReadiness(lostAccount);
            }
            return { ok: false, failure: { code } };
          }
          if (
            res.value.accountGeneration !== params.accountGeneration ||
            this.account.generation !== params.accountGeneration
          ) {
            this.syncLostAccountReadiness();
            return { ok: false, failure: { code: 'identity-changed' } };
          }
          return {
            ok: true,
            value: {
              accountGeneration: res.value.accountGeneration,
              login: res.value.login,
              repositories: res.value.repositories.map((repo) => ({
                owner: repo.owner,
                name: repo.name,
                visibility: repo.visibility,
                canPush: repo.canPush,
                pushedAt: repo.pushedAt,
              })),
              nextPage: res.value.nextPage,
            },
          };
        } catch {
          return { ok: false, failure: { code: 'unexpected' } };
        }
      },
      READ_TIMEOUT_MS,
    );
  }

  async listOwners(
    ownerWindowId: OwnerWindowId,
    params: { readonly accountGeneration: number },
  ): Promise<GithubResult<GithubOwnerList>> {
    if (this.shuttingDown || this.destroyedWindows.has(ownerWindowId)) {
      return {
        ok: false,
        failure: { code: this.shuttingDown ? 'busy' : 'unexpected' },
      };
    }
    if (this.hasPendingUnconfirmedStops()) {
      const cleared = await this.retryUnconfirmedStops();
      if (this.destroyedWindows.has(ownerWindowId)) {
        return { ok: false, failure: { code: 'unexpected' } };
      }
      if (this.shuttingDown || !cleared) {
        return { ok: false, failure: { code: 'busy' } };
      }
    }
    if (!this.account.actor) {
      this.syncLostAccountReadiness();
      return { ok: false, failure: { code: 'signed-out' } };
    }
    if (this.account.generation !== params.accountGeneration) {
      this.syncLostAccountReadiness();
      return { ok: false, failure: { code: 'identity-changed' } };
    }

    return this.runWindowScoped(
      ownerWindowId,
      async (signal) => {
        const beforeActor = this.account.actor;
        const beforeGeneration = this.account.generation;
        try {
          const res = await this.api.owners(ownerWindowId, signal);
          if (this.destroyedWindows.has(ownerWindowId)) {
            this.api.revokeWindow(ownerWindowId);
            return { ok: false, failure: { code: 'unexpected' } };
          }
          if (res.kind !== 'ok') {
            const code = mapApiErrorCode(
              res,
              params.accountGeneration,
              this.account.generation,
            );
            if (code === 'signed-out') {
              this.account.observe(null);
            }
            const lostAccount =
              (beforeActor !== null && !this.account.actor) ||
              code === 'signed-out';
            if (lostAccount || this.account.generation !== beforeGeneration) {
              this.syncLostAccountReadiness(lostAccount);
            }
            return { ok: false, failure: { code } };
          }
          if (
            res.value.accountGeneration !== params.accountGeneration ||
            this.account.generation !== params.accountGeneration
          ) {
            this.api.revokeWindow(ownerWindowId);
            this.syncLostAccountReadiness();
            return { ok: false, failure: { code: 'identity-changed' } };
          }

          const grants: OwnerChoiceGrant[] = [];
          for (const choice of res.value.owners) {
            const grant = this.api.ownerChoice(
              ownerWindowId,
              choice.ownerChoiceId,
            );
            if (grant) grants.push(grant);
          }
          this.runner.registerOwnerChoices(ownerWindowId, grants);

          return {
            ok: true,
            value: {
              accountGeneration: res.value.accountGeneration,
              login: res.value.login,
              owners: res.value.owners.map((choice) => ({
                ownerChoiceId: choice.ownerChoiceId,
                login: choice.login,
                kind: choice.kind,
              })),
              organizationsFailed: res.value.organizationsFailed,
            },
          };
        } catch {
          return { ok: false, failure: { code: 'unexpected' } };
        }
      },
      READ_TIMEOUT_MS,
    );
  }

  async chooseDestination(
    ownerWindowId: OwnerWindowId,
  ): Promise<GithubResult<GithubDestination | null>> {
    if (this.shuttingDown || this.destroyedWindows.has(ownerWindowId)) {
      return {
        ok: false,
        failure: { code: this.shuttingDown ? 'busy' : 'unexpected' },
      };
    }
    try {
      const res = await this.destinations.chooseDestination(
        ownerWindowId,
        this.folderPicker,
      );
      if (this.destroyedWindows.has(ownerWindowId) || this.shuttingDown) {
        this.destinations.invalidateWindow(ownerWindowId);
        return { ok: false, failure: { code: 'unexpected' } };
      }
      return res;
    } catch {
      return { ok: false, failure: { code: 'unexpected' } };
    }
  }

  async startOperation(
    ownerWindowId: OwnerWindowId,
    params: GithubStartOperationParams,
  ): Promise<GithubResult<GithubOperationSnapshot>> {
    if (this.destroyedWindows.has(ownerWindowId)) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    if (this.shuttingDown) {
      return { ok: false, failure: { code: 'busy' } };
    }
    if (this.hasPendingUnconfirmedStops()) {
      const cleared = await this.retryUnconfirmedStops();
      if (this.destroyedWindows.has(ownerWindowId)) {
        return { ok: false, failure: { code: 'unexpected' } };
      }
      if (this.shuttingDown || !cleared) {
        return { ok: false, failure: { code: 'busy' } };
      }
    }
    const res = await this.runner.startOperation(ownerWindowId, params);
    if (!res.ok) {
      return { ok: false, failure: projectFailure(res.failure) };
    }
    const view = this.runner.getOperation(
      ownerWindowId,
      res.value.operationId,
    ) ?? { record: res.value };
    return { ok: true, value: projectOperation(view) };
  }

  async cancelOperation(
    ownerWindowId: OwnerWindowId,
    operationId: string,
  ): Promise<GithubResult<GithubOperationSnapshot>> {
    const res = await this.runner.cancelOperation(ownerWindowId, operationId);
    if (!res.ok) {
      return { ok: false, failure: projectFailure(res.failure) };
    }
    const view = this.runner.getOperation(
      ownerWindowId,
      res.value.operationId,
    ) ?? { record: res.value };
    return { ok: true, value: projectOperation(view) };
  }

  dismissOperation(
    ownerWindowId: OwnerWindowId,
    operationId: string,
  ): { readonly dismissed: boolean } {
    return this.runner.dismissOperation(ownerWindowId, operationId);
  }

  async checkCreated(
    ownerWindowId: OwnerWindowId,
    operationId: string,
  ): Promise<GithubResult<GithubOperationSnapshot>> {
    if (this.shuttingDown || this.destroyedWindows.has(ownerWindowId)) {
      return {
        ok: false,
        failure: { code: this.shuttingDown ? 'busy' : 'unexpected' },
      };
    }
    if (this.hasPendingUnconfirmedStops()) {
      const cleared = await this.retryUnconfirmedStops();
      if (this.destroyedWindows.has(ownerWindowId)) {
        return { ok: false, failure: { code: 'unexpected' } };
      }
      if (this.shuttingDown || !cleared) {
        return { ok: false, failure: { code: 'busy' } };
      }
    }
    const res = await this.runner.checkCreated(ownerWindowId, operationId);
    if (!res.ok) {
      if (res.failure.code === 'signed-out') {
        this.account.observe(null);
        this.syncLostAccountReadiness(true);
      } else if (!this.account.actor) {
        this.syncLostAccountReadiness();
      }
      return { ok: false, failure: projectFailure(res.failure) };
    }
    const view = this.runner.getOperation(
      ownerWindowId,
      res.value.operationId,
    ) ?? { record: res.value };
    return { ok: true, value: projectOperation(view) };
  }

  async checkGitAccess(
    ownerWindowId: OwnerWindowId,
    operationId: string,
  ): Promise<GithubResult<GithubOperationSnapshot>> {
    const accessKey = `${ownerWindowId}:${operationId}`;
    const existing = this.inFlightAccess.get(accessKey);
    if (existing) return existing;

    let finished = false;
    const task = this.performCheckGitAccess(ownerWindowId, operationId).finally(
      () => {
        finished = true;
        if (this.inFlightAccess.get(accessKey) === task) {
          this.inFlightAccess.delete(accessKey);
        }
      },
    );
    if (!finished) {
      this.inFlightAccess.set(accessKey, task);
    }
    return task;
  }

  async answerGitAccess(
    ownerWindowId: OwnerWindowId,
    params: {
      readonly operationId: string;
      readonly answer: 'allow' | 'not-now';
    },
  ): Promise<GithubResult<GithubOperationSnapshot>> {
    if (this.shuttingDown || this.destroyedWindows.has(ownerWindowId)) {
      return {
        ok: false,
        failure: { code: this.shuttingDown ? 'busy' : 'unexpected' },
      };
    }
    const accessKey = `${ownerWindowId}:${params.operationId}`;
    if (this.inFlightAnswer.has(accessKey)) {
      return {
        ok: false,
        failure: { code: 'unexpected', operationId: params.operationId },
      };
    }

    let finished = false;
    let answerToken: symbol | undefined;
    const task = (async (): Promise<GithubResult<GithubOperationSnapshot>> => {
      const pendingCheck = this.inFlightAccess.get(accessKey);
      // "Not now" to an open question does not wait: the check could close the question first.
      const declinesOpenQuestion =
        params.answer === 'not-now' &&
        this.runner.getOperation(ownerWindowId, params.operationId)?.record
          .questionOpen === true;
      if (pendingCheck && !declinesOpenQuestion) {
        // degradation-audit: reported - the caller of that request gets its error.
        await pendingCheck.catch(() => undefined);
      }
      if (this.shuttingDown || this.destroyedWindows.has(ownerWindowId)) {
        return {
          ok: false,
          failure: { code: this.shuttingDown ? 'busy' : 'unexpected' },
        };
      }

      const view = this.runner.getOperation(ownerWindowId, params.operationId);
      if (!view) {
        return { ok: false, failure: { code: 'unexpected' } };
      }
      const record = view.record;
      if (
        record.state !== 'succeeded' ||
        !record.checkout ||
        !record.remote ||
        !record.opened
      ) {
        return {
          ok: false,
          failure: { code: 'unexpected', operationId: params.operationId },
        };
      }
      if (
        this.declinedOperations.has(params.operationId) ||
        record.access === 'declined'
      ) {
        if (params.answer === 'not-now') {
          return { ok: true, value: projectOperation(view) };
        }
        return {
          ok: false,
          failure: { code: 'unexpected', operationId: params.operationId },
        };
      }
      if (
        !record.questionOpen ||
        (record.access !== 'needs-setup' && record.access !== 'setup-failed')
      ) {
        return {
          ok: false,
          failure: { code: 'unexpected', operationId: params.operationId },
        };
      }

      const checkout = record.checkout;
      const expectedRemote = record.remote.repository.url;
      const remoteNodeId = record.remote.repository.nodeId;
      const savedPreviousAccess = record.access;

      if (params.answer === 'not-now') {
        const manualCmd =
          record.manualGitCommand ??
          manualSetupGitCommand(undefined, this.platform);
        const context = this.buildGitAccessContext(
          ownerWindowId,
          record,
          checkout,
          expectedRemote,
          savedPreviousAccess,
          false,
          undefined,
        );
        // `answer` tests the open question before it returns its promise. Record the refusal
        // in the same turn, so that a check that continues now cannot replace it.
        const decision = this.gitAccess.answer(
          context,
          'decline',
          new AbortController().signal,
        );
        if (this.mainWindow.mainWindowId() === ownerWindowId) {
          this.declinedOperations.add(params.operationId);
        }
        const next = await decision;
        if (this.destroyedWindows.has(ownerWindowId) || this.shuttingDown) {
          return { ok: false, failure: { code: 'unexpected' } };
        }
        if (next === 'declined') {
          this.declinedOperations.add(params.operationId);
          this.runner.updateAccess(
            ownerWindowId,
            params.operationId,
            'declined',
            false,
            manualCmd,
          );
        } else {
          this.runner.updateAccess(
            ownerWindowId,
            params.operationId,
            next,
            false,
          );
        }
        const updated = this.runner.getOperation(
          ownerWindowId,
          params.operationId,
        );
        return updated
          ? { ok: true, value: projectOperation(updated) }
          : { ok: false, failure: { code: 'unexpected' } };
      }

      // Consume the open question in the same turn so concurrent answers are refused.
      answerToken = Symbol();
      this.activeAnswerTokens.set(params.operationId, answerToken);
      this.runner.updateAccess(
        ownerWindowId,
        params.operationId,
        'checking',
        false,
      );

      const restoreQuestionIfOpenable = () => {
        if (
          !this.declinedOperations.has(params.operationId) &&
          !this.destroyedWindows.has(ownerWindowId) &&
          !this.shuttingDown
        ) {
          this.runner.updateAccess(
            ownerWindowId,
            params.operationId,
            savedPreviousAccess,
            true,
          );
        }
      };

      if (this.hasPendingUnconfirmedStops()) {
        const cleared = await this.retryUnconfirmedStops();
        if (this.destroyedWindows.has(ownerWindowId)) {
          return { ok: false, failure: { code: 'unexpected' } };
        }
        if (this.shuttingDown || !cleared) {
          restoreQuestionIfOpenable();
          return {
            ok: false,
            failure: { code: 'busy', operationId: params.operationId },
          };
        }
      }

      if (!(await this.isCheckoutActive(checkout))) {
        restoreQuestionIfOpenable();
        return {
          ok: false,
          failure: { code: 'unexpected', operationId: params.operationId },
        };
      }
      if (this.destroyedWindows.has(ownerWindowId) || this.shuttingDown) {
        return { ok: false, failure: { code: 'unexpected' } };
      }

      const answerGeneration = this.account.generation;
      return this.runWindowScoped(
        ownerWindowId,
        async (signal) => {
          const ghPath = await this.resolveGhPath(signal);
          const manualCmd = manualSetupGitCommand(ghPath, this.platform);
          const pushAllowed = await this.resolveCanPush(
            params.operationId,
            remoteNodeId,
            answerGeneration,
            signal,
          );
          if (
            pushAllowed === null ||
            this.destroyedWindows.has(ownerWindowId) ||
            this.shuttingDown
          ) {
            restoreQuestionIfOpenable();
            return {
              ok: false,
              failure: { code: 'unexpected', operationId: params.operationId },
            };
          }

          const context = this.buildGitAccessContext(
            ownerWindowId,
            record,
            checkout,
            expectedRemote,
            savedPreviousAccess,
            pushAllowed,
            ghPath,
            answerGeneration,
            answerToken,
          );
          const next = await this.gitAccess.answer(context, 'allow', signal);
          if (this.destroyedWindows.has(ownerWindowId) || this.shuttingDown) {
            return { ok: false, failure: { code: 'unexpected' } };
          }
          this.applyAccessResult(
            ownerWindowId,
            params.operationId,
            next,
            manualCmd,
          );
          const updated = this.runner.getOperation(
            ownerWindowId,
            params.operationId,
          );
          return updated
            ? { ok: true, value: projectOperation(updated) }
            : { ok: false, failure: { code: 'unexpected' } };
        },
        READ_TIMEOUT_MS,
      );
    })().finally(() => {
      finished = true;
      if (this.inFlightAnswer.get(accessKey) === task) {
        this.inFlightAnswer.delete(accessKey);
      }
      if (
        answerToken &&
        this.activeAnswerTokens.get(params.operationId) === answerToken
      ) {
        this.activeAnswerTokens.delete(params.operationId);
      }
    });

    if (!finished) {
      this.inFlightAnswer.set(accessKey, task);
    }
    return task;
  }

  async showFolder(
    ownerWindowId: OwnerWindowId,
    operationId: string,
  ): Promise<{ readonly shown: boolean }> {
    if (this.shuttingDown || this.destroyedWindows.has(ownerWindowId)) {
      return { shown: false };
    }
    const view = this.runner.getOperation(ownerWindowId, operationId);
    if (!view) return { shown: false };
    const { checkout, staging, retainedPath } = view.record;

    let targetPath: string | null = null;
    if (checkout) {
      if (
        await verifyFolderIdentity(checkout.realPath, checkout, this.platform)
      ) {
        targetPath = checkout.realPath;
      }
    } else if (retainedPath && staging) {
      if (await verifyFolderIdentity(retainedPath, staging, this.platform)) {
        targetPath = retainedPath;
      }
    }
    if (!targetPath || this.destroyedWindows.has(ownerWindowId)) {
      return { shown: false };
    }
    try {
      const shown = await this.folderPicker.showFolder(
        ownerWindowId,
        targetPath,
      );
      return { shown: Boolean(shown) };
    } catch {
      return { shown: false };
    }
  }

  async terminateAll(): Promise<'confirmed' | 'unconfirmed'> {
    this.shuttingDown = true;
    this.unsubReload();
    this.unsubDestroyed();
    this.destinations.invalidateAll();

    for (const controllers of this.windowControllers.values()) {
      for (const controller of controllers) controller.abort();
    }
    this.windowControllers.clear();

    if (this.activeInstall) {
      if (this.activeInstall.state === 'running') {
        this.activeInstall.state = 'cancelling';
      }
      this.activeInstall.controller.abort();
    }
    if (this.activeSignIn) {
      this.activeSignIn.promptAllowed = false;
      if (
        this.activeSignIn.state === 'starting' ||
        this.activeSignIn.state === 'waiting' ||
        this.activeSignIn.state === 'verifying'
      ) {
        this.activeSignIn.state = 'cancelling';
      }
      this.activeSignIn.controller.abort();
      this.signIn.cancel();
    }
    this.signOutController?.abort();

    const runnerPromise = this.runner.terminateAll();
    const processPromise = this.processes.terminateAll();

    await Promise.all([
      this.stopRetryPromise,
      this.activeInstall?.promise,
      this.activeSignIn?.resolvePromise,
      this.activeSignIn?.promise,
      this.signOutPromise,
    ]);

    let installConfirmed = true;
    if (
      this.activeInstall?.state === 'stop-failed' ||
      this.bootRecoveryStopFailed
    ) {
      installConfirmed = await confirmedStop(this.installer.retryStop());
      if (installConfirmed) {
        this.activeInstall = null;
        this.bootRecoveryStopFailed = false;
      }
    }

    let signInConfirmed = true;
    if (this.activeSignIn?.state === 'stop-failed') {
      signInConfirmed = await confirmedStop(this.signIn.retryStop());
      if (signInConfirmed) this.activeSignIn = null;
    }

    const [runnerResult, processResult] = await Promise.all([
      runnerPromise,
      processPromise,
    ]);
    const commandsConfirmed = await confirmedStop(this.commands.retryStop());
    this.bumpAndEmit();

    return runnerResult === 'confirmed' &&
      processResult === 'confirmed' &&
      installConfirmed &&
      signInConfirmed &&
      commandsConfirmed
      ? 'confirmed'
      : 'unconfirmed';
  }

  private async performCheckGitAccess(
    ownerWindowId: OwnerWindowId,
    operationId: string,
  ): Promise<GithubResult<GithubOperationSnapshot>> {
    const accessKey = `${ownerWindowId}:${operationId}`;
    const pendingAnswer = this.inFlightAnswer.get(accessKey);
    if (pendingAnswer) {
      // degradation-audit: reported - the caller of that request gets its error.
      await pendingAnswer.catch(() => undefined);
    }
    if (this.shuttingDown || this.destroyedWindows.has(ownerWindowId)) {
      return {
        ok: false,
        failure: { code: this.shuttingDown ? 'busy' : 'unexpected' },
      };
    }
    if (this.hasPendingUnconfirmedStops()) {
      const cleared = await this.retryUnconfirmedStops();
      if (this.destroyedWindows.has(ownerWindowId)) {
        return { ok: false, failure: { code: 'unexpected' } };
      }
      if (this.shuttingDown || !cleared) {
        return { ok: false, failure: { code: 'busy' } };
      }
    }
    const view = this.runner.getOperation(ownerWindowId, operationId);
    if (!view) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    const record = view.record;
    if (record.state !== 'succeeded' || !record.checkout || !record.remote) {
      return {
        ok: false,
        failure: { code: 'unexpected', operationId },
      };
    }

    const checkout = record.checkout;
    const expectedRemote = record.remote.repository.url;
    const remoteNodeId = record.remote.repository.nodeId;
    const savedPreviousAccess: GitAccessState = this.declinedOperations.has(
      operationId,
    )
      ? 'declined'
      : record.access;
    if (savedPreviousAccess === 'declined') {
      this.declinedOperations.add(operationId);
    }

    const active = await this.isCheckoutActive(checkout);
    if (this.destroyedWindows.has(ownerWindowId) || this.shuttingDown) {
      return { ok: false, failure: { code: 'unexpected' } };
    }
    if (active && !record.opened) {
      this.runner.markOpened(ownerWindowId, operationId, true);
    }
    if (!active) {
      if (!this.declinedOperations.has(operationId)) {
        this.runner.updateAccess(
          ownerWindowId,
          operationId,
          'inconclusive',
          false,
        );
      }
      const updated = this.runner.getOperation(ownerWindowId, operationId);
      return updated
        ? { ok: true, value: projectOperation(updated) }
        : { ok: false, failure: { code: 'unexpected' } };
    }

    this.runner.updateAccess(
      ownerWindowId,
      operationId,
      savedPreviousAccess === 'declined' ? 'declined' : 'checking',
      false,
    );

    return this.runWindowScoped(
      ownerWindowId,
      async (signal) => {
        const ghPath = await this.resolveGhPath(signal);
        const manualCmd = manualSetupGitCommand(ghPath, this.platform);
        const pushAllowed = await this.resolveCanPush(
          operationId,
          remoteNodeId,
          record.accountGeneration,
          signal,
        );
        if (this.destroyedWindows.has(ownerWindowId) || this.shuttingDown) {
          return { ok: false, failure: { code: 'unexpected' } };
        }
        if (pushAllowed === null) {
          this.applyAccessResult(
            ownerWindowId,
            operationId,
            'inconclusive',
            manualCmd,
          );
          const updated = this.runner.getOperation(ownerWindowId, operationId);
          return updated
            ? { ok: true, value: projectOperation(updated) }
            : { ok: false, failure: { code: 'unexpected' } };
        }

        const context = this.buildGitAccessContext(
          ownerWindowId,
          record,
          checkout,
          expectedRemote,
          savedPreviousAccess,
          pushAllowed,
          ghPath,
        );
        const next = await this.gitAccess.check(context, signal);
        if (this.destroyedWindows.has(ownerWindowId) || this.shuttingDown) {
          return { ok: false, failure: { code: 'unexpected' } };
        }
        this.applyAccessResult(ownerWindowId, operationId, next, manualCmd);
        const updated = this.runner.getOperation(ownerWindowId, operationId);
        return updated
          ? { ok: true, value: projectOperation(updated) }
          : { ok: false, failure: { code: 'unexpected' } };
      },
      READ_TIMEOUT_MS,
    );
  }

  private applyAccessResult(
    ownerWindowId: OwnerWindowId,
    operationId: string,
    access: GitAccessState,
    manualCmd: string,
  ): void {
    if (
      access === 'declined' ||
      (this.declinedOperations.has(operationId) &&
        (access === 'needs-setup' || access === 'inconclusive'))
    ) {
      this.declinedOperations.add(operationId);
      this.runner.updateAccess(
        ownerWindowId,
        operationId,
        'declined',
        false,
        manualCmd,
      );
      return;
    }
    // Proof of another state ends the refusal. A later offline check must not show it again.
    if (access === 'verified' || access === 'read-only' || access === 'empty') {
      this.declinedOperations.delete(operationId);
    }
    if (
      access === 'needs-setup' ||
      access === 'setup-failed' ||
      access === 'setup-incomplete'
    ) {
      this.runner.updateAccess(
        ownerWindowId,
        operationId,
        access,
        access !== 'setup-incomplete',
        manualCmd,
      );
      return;
    }
    if (access === 'foreign-helper') {
      this.runner.updateAccess(
        ownerWindowId,
        operationId,
        'foreign-helper',
        false,
        undefined,
      );
      return;
    }
    this.runner.updateAccess(ownerWindowId, operationId, access, false);
  }

  private buildGitAccessContext(
    ownerWindowId: OwnerWindowId,
    record: OperationRecord,
    checkout: FolderIdentity,
    expectedRemote: string,
    savedPreviousAccess: GitAccessState,
    pushAllowed: boolean,
    ghPath: string | undefined,
    accountGeneration: AccountGeneration = record.accountGeneration,
    answerToken?: symbol,
  ): GitAccessContext {
    return {
      checkout: checkout.realPath,
      expectedRemote,
      storedIdentity: checkout,
      activePath: () => this.normalizedActivePath(),
      identity: async (signal) => {
        const res = await this.api.identity(signal);
        return res.kind === 'ok' ? res.value.login : null;
      },
      ownerWindowId,
      currentWindowId: () => this.mainWindow.mainWindowId(),
      login: record.login,
      accountGeneration,
      currentAccount: () => ({
        login: this.account.actor?.login ?? '',
        generation: this.account.generation,
      }),
      operationOpen: () => {
        const current = this.runner.getOperation(
          ownerWindowId,
          record.operationId,
        );
        if (
          !current ||
          !current.record.opened ||
          current.record.access === 'declined' ||
          this.declinedOperations.has(record.operationId) ||
          this.destroyedWindows.has(ownerWindowId)
        ) {
          return false;
        }
        if (answerToken !== undefined) {
          return (
            this.activeAnswerTokens.get(record.operationId) === answerToken
          );
        }
        return current.record.questionOpen;
      },
      previousAccess: () => savedPreviousAccess,
      permissions: { push: pushAllowed },
      ghPath,
    };
  }

  private normalizedActivePath(): string | null {
    const active = this.getActiveWorkspacePath();
    if (!active) return null;
    try {
      return realpathSync.native(active);
    } catch {
      return active;
    }
  }

  private async isCheckoutActive(checkout: FolderIdentity): Promise<boolean> {
    const active = this.normalizedActivePath();
    if (!active || !sameRealPath(active, checkout.realPath, this.platform)) {
      return false;
    }
    return verifyFolderIdentity(checkout.realPath, checkout, this.platform);
  }

  private async resolveCanPush(
    operationId: string,
    nodeId: string,
    accountGeneration: AccountGeneration,
    signal: AbortSignal,
  ): Promise<boolean | null> {
    const repoRes = await this.api.repository({ nodeId }, signal);
    if (repoRes.kind === 'ok') {
      const canPush = repoRes.value.canPush;
      this.cachedCanPush.set(operationId, { accountGeneration, canPush });
      return canPush;
    }
    const cached = this.cachedCanPush.get(operationId);
    if (cached && cached.accountGeneration === accountGeneration) {
      return cached.canPush;
    }
    return null;
  }

  private async resolveReadyGh(signal: AbortSignal) {
    const lease = await this.lock.acquireShared(signal);
    try {
      return await this.ghResolver.resolve({ signal });
    } finally {
      lease.release();
    }
  }

  private async resolveGhPath(
    signal: AbortSignal,
  ): Promise<string | undefined> {
    try {
      const res = await this.resolveReadyGh(signal);
      return res.kind === 'ready' ? res.path : undefined;
    } catch {
      // degradation-audit: optional-capability - the path only makes the manual command
      // complete; without it the command uses the plain name gh.
      return undefined;
    }
  }

  private async runInstall(active: ActiveInstall): Promise<void> {
    let outcome: Awaited<ReturnType<GhInstaller['install']>>;
    try {
      outcome = await this.installer.install(active.controller.signal);
    } catch {
      outcome = 'policy-blocked';
    }
    const nextState = mapInstallOutcome(
      active.installId,
      outcome,
      active.stage,
    );
    if (outcome === 'installed') {
      this.ghResolver.invalidate();
      this.readiness = null;
      this.readinessOwnerWindowId = null;
    }
    if (nextState.state === 'stop-failed') {
      active.state = 'stop-failed';
      this.lastInstall = nextState;
      // Read before the change event, which can give the install to the next window.
      const ownerless = this.destroyedWindows.has(active.ownerWindowId);
      this.bumpAndEmit();
      if (ownerless && !this.shuttingDown) {
        void this.retryUnconfirmedStops(true);
      }
      return;
    }
    if (this.activeInstall === active) {
      this.activeInstall = null;
    }
    this.lastInstall = nextState;
    this.bumpAndEmit();
  }

  private async runSignIn(
    active: ActiveSignIn,
    ghPath: string,
    deliverPrompt: (deliver: () => void) => void,
  ): Promise<void> {
    const end = await this.signIn
      .start(
        ghPath,
        (prompt) => {
          if (
            this.activeSignIn !== active ||
            active.controller.signal.aborted ||
            active.state === 'cancelling' ||
            this.destroyedWindows.has(active.ownerWindowId)
          ) {
            return;
          }
          active.state = 'waiting';
          this.lastSignIn = { attemptId: active.attemptId, state: 'waiting' };
          this.revision++;
          const snapshot = this.getState(active.ownerWindowId);
          if (
            active.promptAllowed &&
            this.mainWindow.mainWindowId() === active.ownerWindowId &&
            !this.destroyedWindows.has(active.ownerWindowId)
          ) {
            deliverPrompt(() => {
              if (
                this.activeSignIn === active &&
                active.promptAllowed &&
                active.state === 'waiting' &&
                this.mainWindow.mainWindowId() === active.ownerWindowId &&
                !this.destroyedWindows.has(active.ownerWindowId)
              ) {
                this.notifyListeners(active.ownerWindowId, {
                  state: snapshot,
                  prompt: {
                    attemptId: active.attemptId,
                    userCode: prompt.code,
                    verificationUrl: prompt.address,
                  },
                });
              }
            });
          } else if (!this.destroyedWindows.has(active.ownerWindowId)) {
            this.emitToCurrentWindow();
          }
        },
        active.controller.signal,
      )
      .catch(() => ({ kind: 'failed' }) as const);

    active.promptAllowed = false;
    if (end.kind === 'stop-failed') {
      active.state = 'stop-failed';
      this.lastSignIn = { attemptId: active.attemptId, state: 'stop-failed' };
      // Read before the change event, which can give the sign-in to the next window.
      const ownerless = this.destroyedWindows.has(active.ownerWindowId);
      this.bumpAndEmit();
      if (ownerless && !this.shuttingDown) {
        void this.retryUnconfirmedStops(true);
      }
      return;
    }

    if (this.activeSignIn === active) {
      this.activeSignIn = null;
    }
    if (end.kind === 'signed-in') {
      this.readiness = null;
      this.readinessOwnerWindowId = null;
    }
    const mappedState: GithubSignInState['state'] =
      end.kind === 'busy' ? 'failed' : end.kind;
    this.lastSignIn = { attemptId: active.attemptId, state: mappedState };
    this.bumpAndEmit();
  }

  private handleWindowReload(windowId: OwnerWindowId): void {
    if (this.destroyedWindows.has(windowId)) return;
    this.abortWindowControllers(windowId);
    this.api.revokeWindow(windowId);
    if (this.inFlightReadiness?.ownerWindowId === windowId) {
      this.inFlightReadiness = null;
    }
    if (this.activeSignIn?.ownerWindowId === windowId) {
      this.activeSignIn.promptAllowed = false;
    }
    this.runner.handleWindowReload(windowId);
    this.bumpAndEmit();
  }

  private handleWindowDestroyed(windowId: OwnerWindowId): void {
    this.destroyedWindows.add(windowId);
    this.abortWindowControllers(windowId);
    this.api.revokeWindow(windowId);
    if (this.readinessOwnerWindowId === windowId) {
      this.readiness = null;
      this.readinessOwnerWindowId = null;
    }
    if (this.inFlightReadiness?.ownerWindowId === windowId) {
      this.inFlightReadiness = null;
    }
    const signIn = this.activeSignIn;
    if (signIn?.ownerWindowId === windowId) {
      signIn.promptAllowed = false;
      if (
        signIn.state === 'starting' ||
        signIn.state === 'waiting' ||
        signIn.state === 'verifying'
      ) {
        signIn.state = 'cancelling';
        this.lastSignIn = { attemptId: signIn.attemptId, state: 'cancelling' };
      }
      signIn.controller.abort();
      this.signIn.cancel();
    }
    this.runner.handleWindowDestroyed(windowId);
    if (!this.shuttingDown && this.hasPendingUnconfirmedStops()) {
      void this.retryUnconfirmedStops();
    }
  }

  /**
   * The app can stay open without a window, and the next window has another id. Only the
   * main window takes over the work and the results of the windows that closed.
   */
  private adoptOwnerlessWork(windowId: OwnerWindowId): void {
    if (
      this.mainWindow.mainWindowId() !== windowId ||
      this.destroyedWindows.has(windowId)
    ) {
      return;
    }
    const ownerless = (id: OwnerWindowId | null): boolean =>
      id !== null && this.destroyedWindows.has(id);
    let moved = this.runner.adoptOwnerless(windowId);
    if (this.activeInstall && ownerless(this.activeInstall.ownerWindowId)) {
      this.activeInstall.ownerWindowId = windowId;
      moved = true;
    }
    if (ownerless(this.lastInstallOwnerWindowId)) {
      this.lastInstallOwnerWindowId = windowId;
      moved = true;
    }
    if (this.activeSignIn && ownerless(this.activeSignIn.ownerWindowId)) {
      this.activeSignIn.ownerWindowId = windowId;
      moved = true;
    }
    if (ownerless(this.lastSignInOwnerWindowId)) {
      this.lastSignInOwnerWindowId = windowId;
      moved = true;
    }
    if (moved) this.revision++;
  }

  private hasPendingUnconfirmedStops(): boolean {
    return (
      this.stopRetryPromise !== null ||
      this.bootRecoveryStopFailed ||
      this.activeInstall?.state === 'stop-failed' ||
      this.activeSignIn?.state === 'stop-failed' ||
      this.commands.hasUnconfirmed() ||
      (this.processes.hasFenced?.() ?? false) ||
      this.runner.hasStopFailed()
    );
  }

  private retryUnconfirmedStops(fromNewStop = false): Promise<boolean> {
    if (this.shuttingDown) return Promise.resolve(false);
    if (this.stopRetryPromise) {
      if (fromNewStop) this.retryNeededAfterCurrent = true;
      return this.stopRetryPromise;
    }
    this.retryNeededAfterCurrent = false;
    const promise = this.runRetryUnconfirmedStops().finally(() => {
      if (this.stopRetryPromise === promise) {
        this.stopRetryPromise = null;
      }
    });
    this.stopRetryPromise = promise;
    return promise;
  }

  private async runRetryUnconfirmedStops(): Promise<boolean> {
    let allClear: boolean;
    do {
      this.retryNeededAfterCurrent = false;
      if (this.shuttingDown) return false;

      let changed = false;
      const tasks: Array<Promise<boolean>> = [];

      if (this.activeInstall?.state === 'stop-failed') {
        const active = this.activeInstall;
        tasks.push(
          confirmedStop(this.installer.retryStop()).then((confirmed) => {
            if (confirmed) {
              if (this.activeInstall === active) {
                this.activeInstall = null;
              }
              this.lastInstall = {
                installId: active.installId,
                state: 'cancelled',
                stage: active.stage,
              };
              changed = true;
            }
            return confirmed;
          }),
        );
      } else if (this.bootRecoveryStopFailed) {
        tasks.push(
          confirmedStop(this.installer.retryStop()).then((confirmed) => {
            if (confirmed) {
              this.bootRecoveryStopFailed = false;
              changed = true;
            }
            return confirmed;
          }),
        );
      }

      if (this.activeSignIn?.state === 'stop-failed') {
        const active = this.activeSignIn;
        tasks.push(
          confirmedStop(this.signIn.retryStop()).then((confirmed) => {
            if (confirmed) {
              if (this.activeSignIn === active) {
                this.activeSignIn = null;
              }
              this.lastSignIn = {
                attemptId: active.attemptId,
                state: 'cancelled',
              };
              changed = true;
            }
            return confirmed;
          }),
        );
      }

      if (this.runner.hasStopFailed()) {
        tasks.push(confirmedStop(this.runner.retryStopFailed()));
      }

      if (this.commands.hasUnconfirmed()) {
        tasks.push(confirmedStop(this.commands.retryStop()));
      }

      tasks.push(
        confirmedStop(
          this.processes.retryFenced().then((res) => res === 'confirmed'),
        ),
      );

      const results = await Promise.all(tasks);
      if (this.shuttingDown) return false;

      allClear = results.every(Boolean);
      if (changed) {
        this.bumpAndEmit();
      } else {
        this.pushBusyChange();
      }
    } while (this.retryNeededAfterCurrent && !this.shuttingDown);

    return allClear && !this.shuttingDown;
  }

  private syncLostAccountReadiness(forceBump = false): void {
    const readinessStale =
      this.readiness !== null &&
      (!this.account.actor ||
        this.readiness.accountGeneration !== this.account.generation);
    if (readinessStale) {
      this.readiness = null;
      this.readinessOwnerWindowId = null;
    }
    if (readinessStale || forceBump) {
      this.bumpAndEmit();
    }
  }

  private handleRunnerChange(): void {
    if (
      this.readiness !== null &&
      (!this.account.actor ||
        this.readiness.accountGeneration !== this.account.generation)
    ) {
      this.readiness = null;
      this.readinessOwnerWindowId = null;
    }
    this.bumpAndEmit();
  }

  private handleFenceChange(): void {
    if (this.shuttingDown) return;
    if (!this.processes.hasFenced?.() && this.commands.hasUnconfirmed()) {
      // The children ended, so this only releases the records of their commands.
      void confirmedStop(this.commands.retryStop()).then(() =>
        this.pushBusyChange(),
      );
      return;
    }
    this.pushBusyChange();
  }

  private pushBusyChange(): void {
    if (!this.shuttingDown && this.isBusy() !== this.lastReportedBusy) {
      this.bumpAndEmit();
    }
  }

  private bumpAndEmit(): void {
    this.revision++;
    this.emitToCurrentWindow();
  }

  private emitToCurrentWindow(): void {
    const currentId = this.mainWindow.mainWindowId();
    if (currentId === null || this.destroyedWindows.has(currentId)) return;
    const state = this.getState(currentId);
    const deliver = this.mainWindow.captureDelivery(currentId);
    deliver(() => {
      if (
        this.mainWindow.mainWindowId() === currentId &&
        !this.destroyedWindows.has(currentId)
      ) {
        this.notifyListeners(currentId, { state });
      }
    });
  }

  private notifyListeners(
    ownerWindowId: OwnerWindowId,
    push: GithubSetupPush,
  ): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(ownerWindowId, push);
      } catch {
        // Isolate subscriber errors from host state transitions.
      }
    }
  }

  private isExternalBusy(): boolean {
    if (this.probingRunnerBusy) return false;
    return (
      this.shuttingDown ||
      this.activeInstall !== null ||
      this.activeSignIn !== null ||
      this.signingOut ||
      this.bootRecoveryStopFailed ||
      this.commands.hasUnconfirmed() ||
      (this.processes.hasFenced?.() ?? false)
    );
  }

  private isBusy(): boolean {
    return this.isExternalBusy() || this.runner.isBusy();
  }

  private currentAccountSession(): AccountSession | null {
    const actor = this.account.actor;
    if (!actor) return null;
    return {
      accountGeneration: this.account.generation,
      login: actor.login,
      actorId: actor.nodeId,
    };
  }

  private failedReadinessSnapshot(): GithubReadiness {
    return {
      accountGeneration: this.account.generation,
      checkedAt: new Date().toISOString(),
      git: { state: 'check-failed' },
      cli: {
        state: 'check-failed',
        installSupported: this.installSupported,
      },
      account: { state: 'check-failed' },
    };
  }

  private abortWindowControllers(windowId: OwnerWindowId): void {
    const set = this.windowControllers.get(windowId);
    if (!set) return;
    for (const controller of set) controller.abort();
    set.clear();
    this.windowControllers.delete(windowId);
  }

  private async runWindowScoped<T>(
    ownerWindowId: OwnerWindowId,
    fn: (signal: AbortSignal) => Promise<T>,
    timeoutMs: number,
  ): Promise<T> {
    const controller = new AbortController();
    let set = this.windowControllers.get(ownerWindowId);
    if (!set) {
      set = new Set();
      this.windowControllers.set(ownerWindowId, set);
    }
    set.add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fn(controller.signal);
    } finally {
      clearTimeout(timer);
      set.delete(controller);
      if (set.size === 0) {
        this.windowControllers.delete(ownerWindowId);
      }
    }
  }
}
