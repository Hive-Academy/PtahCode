import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  MESSAGE_TYPES,
  type GithubCliInstallState,
  type GithubDestination,
  type GithubFailure,
  type GithubOperationSnapshot,
  type GithubOwnerList,
  type GithubPageTarget,
  type GithubReadiness,
  type GithubRepositoryPage,
  type GithubResult,
  type GithubSetupPush,
  type GithubSetupState,
  type GithubSignInState,
  type GithubStartOperationParams,
  type RpcMethodName,
  type RpcMethodParams,
  type RpcMethodResult,
} from '@ptah-extension/shared';
import { AppStateManager } from './app-state.service';
import { ClaudeRpcService } from './claude-rpc.service';
import type { MessageHandler } from './message-router.types';
import { VSCodeService } from './vscode.service';

/** Longer than the read limit of the host, so its own answer arrives first. */
const HOST_TIMEOUT_MS = 90_000;
const STATE_TIMEOUT_MS = 15_000;
/** The user can keep the folder dialog open for a long time. */
const DIALOG_TIMEOUT_MS = 300_000;
const PROBE_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;

type GithubMethod = Extract<RpcMethodName, `github:${string}`>;
type SignInPrompt = NonNullable<GithubSetupPush['prompt']>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isSetupState(value: unknown): value is GithubSetupState {
  return (
    isRecord(value) &&
    typeof value['busy'] === 'boolean' &&
    typeof value['revision'] === 'number' &&
    Array.isArray(value['operations'])
  );
}

function parsePrompt(value: unknown): SignInPrompt | null {
  if (!isRecord(value)) return null;
  const { attemptId, userCode, verificationUrl } = value;
  return typeof attemptId === 'string' &&
    typeof userCode === 'string' &&
    verificationUrl === 'https://github.com/login/device'
    ? { attemptId, userCode, verificationUrl }
    : null;
}

const UNEXPECTED: { readonly ok: false; readonly failure: GithubFailure } = {
  ok: false,
  failure: { code: 'unexpected' },
};

/**
 * Renderer side of the GitHub setup: the newest host state, the one-time
 * sign-in code and the calls. Only the local Electron window has it. The code
 * lives only here and only while its own sign-in waits.
 */
@Injectable({ providedIn: 'root' })
export class GithubSetupService implements MessageHandler {
  public readonly handledMessageTypes = [
    MESSAGE_TYPES.GITHUB_SETUP_CHANGED,
  ] as const;
  private readonly rpc = inject(ClaudeRpcService);
  private readonly vscode = inject(VSCodeService);
  private readonly appState = inject(AppStateManager);
  private readonly localConnection = computed(() =>
    Boolean(
      this.vscode.isElectron &&
      !this.vscode.isRemoteClient &&
      this.vscode.isConnected?.() &&
      this.appState.isConnected?.(),
    ),
  );
  private readonly _state = signal<GithubSetupState | null>(null);
  private readonly _prompt = signal<SignInPrompt | null>(null);
  /** The sign-in that this document started. A code for another one is dropped. */
  private attemptId: string | null = null;
  /** A push can arrive before the reply of `startSignIn` names its attempt. */
  private starting = false;
  private heldPrompt: SignInPrompt | null = null;
  private signInRequest = 0;
  private connection = 0;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  /** The newest state. Null until the host answered. */
  public readonly state = this._state.asReadonly();
  /** True only in the local Electron window, after the host answered one read. */
  public readonly available = computed(
    () => this.localConnection() && this._state() !== null,
  );
  public readonly prompt = computed(() => {
    const signIn = this._state()?.signIn;
    const prompt = this._prompt();
    return signIn?.state === 'waiting' && signIn.attemptId === prompt?.attemptId
      ? prompt
      : undefined;
  });

  public constructor() {
    effect(() => {
      const connected = this.localConnection();
      const connection = ++this.connection;
      untracked(() => {
        // A new host process counts its revisions from the start.
        this._state.set(null);
        this.dropPrompt();
        this.clearProbeTimer();
        if (connected) void this.probe(connection);
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.disposed = true;
      this.clearProbeTimer();
      this.dropPrompt();
    });
  }

  public handleMessage(message: { type: string; payload?: unknown }): void {
    if (
      this.disposed ||
      !this.localConnection() ||
      message.type !== MESSAGE_TYPES.GITHUB_SETUP_CHANGED ||
      !isRecord(message.payload)
    )
      return;
    const { state } = message.payload;
    if (!isSetupState(state)) return;
    this.merge(state);
    const prompt = parsePrompt(message.payload['prompt']);
    if (!prompt) return;
    if (this.starting) this.heldPrompt = prompt;
    else this.acceptPrompt(prompt);
  }

  /** Reads the present state. The host starts no Git or GitHub check for it. */
  public async refresh(): Promise<boolean> {
    if (!this.localConnection() || this.disposed) return false;
    const connection = this.connection;
    const state = await this.request('github:getState', {}, STATE_TIMEOUT_MS);
    if (!isSetupState(state) || this.disposed || connection !== this.connection)
      return false;
    this.merge(state);
    return true;
  }

  /** Null when the host did not answer. */
  public getReadiness(refresh: boolean): Promise<GithubReadiness | null> {
    return this.settled('github:getReadiness', { refresh });
  }

  public installCli(): Promise<GithubResult<GithubCliInstallState>> {
    return this.act('github:installCli', {});
  }

  /** Also tries again to stop an installation that did not stop. */
  public cancelInstall(
    installId: string,
  ): Promise<GithubResult<GithubCliInstallState>> {
    return this.act('github:cancelInstall', { installId });
  }

  public async startSignIn(): Promise<GithubResult<GithubSignInState>> {
    this.dropPrompt();
    const request = this.signInRequest;
    this.starting = true;
    const result = await this.act('github:startSignIn', {});
    if (request !== this.signInRequest) {
      // The user left before the answer: this sign-in has no reader.
      if (result.ok) void this.cancelSignIn(result.value.attemptId);
      return result;
    }
    this.starting = false;
    const held = this.heldPrompt;
    this.heldPrompt = null;
    if (result.ok) {
      this.attemptId = result.value.attemptId;
      if (held) this.acceptPrompt(held);
    }
    return result;
  }

  /** Also tries again to stop a sign-in that did not stop. */
  public cancelSignIn(
    attemptId: string,
  ): Promise<GithubResult<GithubSignInState>> {
    if (attemptId === this.attemptId) this.dropPrompt();
    return this.act('github:cancelSignIn', { attemptId });
  }

  /** Departure: removes the code and stops a sign-in that has no reader. */
  public leaveSignIn(): void {
    this.dropPrompt();
    const signIn = this._state()?.signIn;
    if (
      signIn &&
      ['starting', 'waiting', 'verifying'].includes(signIn.state)
    )
      void this.cancelSignIn(signIn.attemptId);
  }

  public signOut(
    expectedLogin: string,
    accountGeneration: number,
  ): Promise<GithubResult<GithubReadiness>> {
    return this.act('github:signOut', { expectedLogin, accountGeneration });
  }

  public async openPage(target: GithubPageTarget): Promise<boolean> {
    const reply = await this.request('github:openPage', target);
    return reply?.opened === true;
  }

  public listRepositories(
    page: number,
    accountGeneration: number,
  ): Promise<GithubResult<GithubRepositoryPage>> {
    return this.act('github:listRepositories', { page, accountGeneration });
  }

  public listOwners(
    accountGeneration: number,
  ): Promise<GithubResult<GithubOwnerList>> {
    return this.act('github:listOwners', { accountGeneration });
  }

  public chooseDestination(): Promise<GithubResult<GithubDestination | null>> {
    return this.act('github:chooseDestination', {}, DIALOG_TIMEOUT_MS);
  }

  /** Never repeated here: a lost answer shows its operation in the next state. */
  public startOperation(
    params: GithubStartOperationParams,
  ): Promise<GithubResult<GithubOperationSnapshot>> {
    return this.act('github:startOperation', params);
  }

  /** Also tries again to stop an operation that did not stop. */
  public cancelOperation(
    operationId: string,
  ): Promise<GithubResult<GithubOperationSnapshot>> {
    return this.act('github:cancelOperation', { operationId });
  }

  public async dismissOperation(operationId: string): Promise<boolean> {
    const reply = await this.settled('github:dismissOperation', {
      operationId,
    });
    return reply?.dismissed === true;
  }

  public checkCreated(
    operationId: string,
  ): Promise<GithubResult<GithubOperationSnapshot>> {
    return this.act('github:checkCreated', { operationId });
  }

  public checkGitAccess(
    operationId: string,
  ): Promise<GithubResult<GithubOperationSnapshot>> {
    return this.act('github:checkGitAccess', { operationId });
  }

  public answerGitAccess(
    operationId: string,
    answer: 'allow' | 'not-now',
  ): Promise<GithubResult<GithubOperationSnapshot>> {
    return this.act('github:answerGitAccess', { operationId, answer });
  }

  public async showFolder(operationId: string): Promise<boolean> {
    const reply = await this.request('github:showFolder', { operationId });
    return reply?.shown === true;
  }

  private async act<M extends GithubMethod>(
    method: M,
    params: RpcMethodParams<M>,
    timeout?: number,
  ): Promise<RpcMethodResult<M> | typeof UNEXPECTED> {
    return (await this.settled(method, params, timeout)) ?? UNEXPECTED;
  }

  /** Reads the state after the reply, so the caller continues on the new facts. */
  private async settled<M extends GithubMethod>(
    method: M,
    params: RpcMethodParams<M>,
    timeout?: number,
  ): Promise<RpcMethodResult<M> | null> {
    const reply = await this.request(method, params, timeout);
    await this.refresh();
    return reply;
  }

  private async request<M extends GithubMethod>(
    method: M,
    params: RpcMethodParams<M>,
    timeout = HOST_TIMEOUT_MS,
  ): Promise<RpcMethodResult<M> | null> {
    if (!this.localConnection() || this.disposed) return null;
    try {
      const result = await this.rpc.call(method, params, { timeout });
      return result.isSuccess() ? (result.data ?? null) : null;
    } catch {
      // degradation-audit: reported - null becomes a visible failure in the
      // caller; the error text could hold a path, so it is not logged.
      return null;
    }
  }

  private merge(next: GithubSetupState): void {
    const current = this._state();
    if (!current || next.revision > current.revision) this._state.set(next);
    const signIn = this._state()?.signIn;
    const prompt = this._prompt();
    if (
      prompt &&
      (signIn?.attemptId !== prompt.attemptId || signIn.state !== 'waiting')
    )
      this._prompt.set(null);
  }

  private acceptPrompt(prompt: SignInPrompt): void {
    const signIn = this._state()?.signIn;
    if (
      prompt.attemptId === this.attemptId &&
      signIn?.attemptId === prompt.attemptId &&
      signIn.state === 'waiting'
    )
      this._prompt.set(prompt);
  }

  private dropPrompt(): void {
    this.signInRequest++;
    this.starting = false;
    this.heldPrompt = null;
    this.attemptId = null;
    this._prompt.set(null);
  }

  private clearProbeTimer(): void {
    if (this.probeTimer === null) return;
    clearTimeout(this.probeTimer);
    this.probeTimer = null;
  }

  private async probe(connection: number, attempt = 0): Promise<void> {
    const confirmed = await this.refresh();
    if (confirmed || this.disposed || connection !== this.connection) return;
    const delay = PROBE_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) return;
    this.clearProbeTimer();
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      void this.probe(connection, attempt + 1);
    }, delay);
  }
}
