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
  /** `target-changed` and `create-unconfirmed`: the values that the user must see before a new start. */
  readonly repository?: GithubRepositoryRef;
  readonly childPath?: string;
  /** Only when the affected operation belongs to this window. */
  readonly operationId?: string;
}

/** Expected refusals are data. RpcUserError is only for malformed params and a wrong caller. */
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
    /** Quoted commands for "Do it myself". Built by the host. */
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

/** Deliver the prompt only to the initiating document while this attempt is waiting. */
export type GithubSetupPush = {
  readonly state: GithubSetupState;
  readonly prompt?: {
    readonly attemptId: string;
    readonly userCode: string;
    readonly verificationUrl: 'https://github.com/login/device';
  };
};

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

export type GitAccessState =
  | 'not-checked'
  | 'checking'
  | 'verified'
  | 'read-only'
  | 'empty'
  | 'needs-setup'
  /** The user allowed the change, and nothing changed. The question stays open. */
  | 'setup-failed'
  /** The user allowed the change. Git settings may have changed, and access is not proven. */
  | 'setup-incomplete'
  | 'declined'
  | 'foreign-helper'
  | 'inconclusive';

/** The last progress line of Git. Each phase counts from 0 to 100 on its own. */
export interface GithubCloneProgress {
  readonly phase: 'receiving' | 'resolving' | 'checkout';
  readonly percent: number;
  /** Size that Git received, for example "12.30 MiB". Only for `receiving`. */
  readonly received?: string;
}

export interface GithubOperationSnapshot {
  readonly operationId: string;
  readonly kind: GithubStartOperationParams['kind'];
  readonly state: GithubCliInstallState['state'] | 'unconfirmed';
  readonly stage: 'resolve' | 'create' | 'clone';
  readonly repository: GithubRepositoryRef;
  readonly childPath: string;
  /** Host time in milliseconds. Only while the clone runs. */
  readonly cloneStartedAt?: number;
  /** Only while the clone runs, and only after Git reported a number. */
  readonly cloneProgress?: GithubCloneProgress;
  /** Set when the host proved that the repository exists on GitHub. */
  readonly remote?: { readonly url: string; readonly createdByPtah: boolean };
  readonly retainedPath?: string;
  readonly failure?: GithubFailure;
  readonly empty?: boolean;
  readonly createCheck?: 'created' | 'namesake' | 'retry-allowed' | 'unknown';
  readonly retryId?: string;
  readonly opened: boolean;
  readonly access: GitAccessState;
  /** Absent for `foreign-helper`. */
  readonly manualGitCommand?: string;
}

/** Owner-filtered snapshot. Revision increases on change and reads never carry a prompt. */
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
  /** The path on the screen. The host only compares it. */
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
      readonly visibility: Exclude<
        GithubRepositorySummary['visibility'],
        'internal'
      >;
    }
  | { readonly kind: 'clone-created'; readonly operationId: string }
);

export type GithubPageTarget =
  | { readonly target: 'sign-in' | 'git-downloads' }
  | { readonly target: 'repository'; readonly operationId: string };

/** Discard list replies if the verified account changed during the read. */
export interface GithubRepositoryPage extends Pick<
  GithubReadiness,
  'accountGeneration'
> {
  readonly login: string;
  readonly repositories: readonly GithubRepositorySummary[];
  readonly nextPage: number | null;
}

export interface GithubOwnerList extends Pick<
  GithubRepositoryPage,
  'login' | 'accountGeneration'
> {
  readonly owners: readonly GithubOwnerChoice[];
  readonly organizationsFailed: boolean;
}

/** Merged into `RpcMethodRegistry`. Only the Electron main window can call these methods. */
export interface GithubSetupRpcMethodRegistry {
  /** Reads the present state and starts no check. */
  'github:getState': {
    params: Record<string, never>;
    result: GithubSetupState;
  };
  'github:getReadiness': {
    params: { readonly refresh?: boolean };
    result: GithubReadiness;
  };
  'github:installCli': {
    params: Record<string, never>;
    result: GithubResult<GithubCliInstallState>;
  };
  'github:cancelInstall': {
    params: { readonly installId: string };
    result: GithubResult<GithubCliInstallState>;
  };
  'github:startSignIn': {
    params: Record<string, never>;
    result: GithubResult<GithubSignInState>;
  };
  'github:cancelSignIn': {
    params: { readonly attemptId: string };
    result: GithubResult<GithubSignInState>;
  };
  'github:signOut': {
    params: {
      readonly expectedLogin: string;
      readonly accountGeneration: number;
    };
    result: GithubResult<GithubReadiness>;
  };
  'github:openPage': {
    params: GithubPageTarget;
    result: { readonly opened: boolean };
  };
  'github:listRepositories': {
    params: { readonly page: number; readonly accountGeneration: number };
    result: GithubResult<GithubRepositoryPage>;
  };
  'github:listOwners': {
    params: { readonly accountGeneration: number };
    result: GithubResult<GithubOwnerList>;
  };
  /** `null` is a dismissed picker. */
  'github:chooseDestination': {
    params: Record<string, never>;
    result: GithubResult<GithubDestination | null>;
  };
  'github:startOperation': {
    params: GithubStartOperationParams;
    result: GithubResult<GithubOperationSnapshot>;
  };
  'github:cancelOperation': {
    params: { readonly operationId: string };
    result: GithubResult<GithubOperationSnapshot>;
  };
  'github:dismissOperation': {
    params: { readonly operationId: string };
    result: { readonly dismissed: boolean };
  };
  'github:checkCreated': {
    params: { readonly operationId: string };
    result: GithubResult<GithubOperationSnapshot>;
  };
  'github:checkGitAccess': {
    params: { readonly operationId: string };
    result: GithubResult<GithubOperationSnapshot>;
  };
  'github:answerGitAccess': {
    params: {
      readonly operationId: string;
      readonly answer: 'allow' | 'not-now';
    };
    result: GithubResult<GithubOperationSnapshot>;
  };
  'github:showFolder': {
    params: { readonly operationId: string };
    result: { readonly shown: boolean };
  };
}
