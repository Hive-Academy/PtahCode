/**
 * RPC of the GitHub setup in the Project step (`github:*`).
 *
 * The methods install `gh`, sign in, and create or copy repositories with the
 * user's account, so only the main window of the desktop app may call them. The
 * remote gate refuses them too (`HOST_ONLY`); the check here also refuses the
 * other windows and calls without a window.
 *
 * Host gating is data: the manifest entry requires `githubSetup`, which only
 * the Electron profile enables. Electron also sends the `github:setupChanged`
 * push, because only its bridge can bind a push to one window document.
 *
 * Logs carry the method and the error class only: messages can contain paths,
 * repository names or an account.
 */

import { inject, injectable, type DependencyContainer } from 'tsyringe';
import type { z } from 'zod';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type GithubSetupService,
  type MainWindowPort,
} from '@ptah-extension/cli-agent-runtime';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type {
  GithubReadiness,
  GithubSetupRpcMethodRegistry,
  GithubSetupState,
  RpcMethodName,
} from '@ptah-extension/shared';
import { RpcUserError, TOKENS } from '@ptah-extension/vscode-core';
import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import { currentRpcSource } from '../remote-access';
import {
  GithubAnswerAccessParamsSchema,
  GithubAttemptIdSchema,
  GithubInstallIdSchema,
  GithubListOwnersParamsSchema,
  GithubListRepositoriesParamsSchema,
  GithubNoParamsSchema,
  GithubOperationIdSchema,
  GithubPageTargetSchema,
  GithubReadinessParamsSchema,
  GithubSignOutParamsSchema,
  GithubStartOperationParamsSchema,
} from './github-setup-rpc.schema';

type Method = keyof GithubSetupRpcMethodRegistry;
type Result<M extends Method> = GithubSetupRpcMethodRegistry[M]['result'];

type Identical<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : never;
/**
 * The service projects its private records into its own state type. Any field
 * that the service adds must first be reviewed in the shared contract.
 */
const STATE_IS_THE_SHARED_CONTRACT: Identical<
  ReturnType<GithubSetupService['getState']>,
  GithubSetupState
> = true;
void STATE_IS_THE_SHARED_CONTRACT;

const REFUSED = { ok: false, failure: { code: 'unexpected' } } as const;
const EMPTY_STATE: GithubSetupState = {
  busy: false,
  revision: 0,
  readiness: null,
  install: null,
  signIn: null,
  operations: [],
};
const failedReadiness = (): GithubReadiness => ({
  accountGeneration: 0,
  checkedAt: new Date().toISOString(),
  git: { state: 'check-failed' },
  cli: { state: 'check-failed', installSupported: false },
  account: { state: 'check-failed' },
});

@injectable()
export class GithubSetupRpcHandlers {
  static readonly METHODS = [
    'github:getState',
    'github:getReadiness',
    'github:installCli',
    'github:cancelInstall',
    'github:startSignIn',
    'github:cancelSignIn',
    'github:signOut',
    'github:openPage',
    'github:listRepositories',
    'github:listOwners',
    'github:chooseDestination',
    'github:startOperation',
    'github:cancelOperation',
    'github:dismissOperation',
    'github:checkCreated',
    'github:checkGitAccess',
    'github:answerGitAccess',
    'github:showFolder',
  ] as const satisfies readonly (RpcMethodName & Method)[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(PLATFORM_TOKENS.DI_CONTAINER)
    private readonly container: DependencyContainer,
  ) {}

  register(): void {
    this.on(
      'github:getState',
      GithubNoParamsSchema,
      async (setup, owner) => setup.getState(owner),
      () => EMPTY_STATE,
    );
    this.on(
      'github:getReadiness',
      GithubReadinessParamsSchema,
      (setup, owner, params) => setup.getReadiness(owner, params),
      failedReadiness,
    );
    this.on(
      'github:installCli',
      GithubNoParamsSchema,
      (setup, owner) => setup.installCli(owner),
      () => REFUSED,
    );
    this.on(
      'github:cancelInstall',
      GithubInstallIdSchema,
      (setup, owner, params) => setup.cancelInstall(owner, params.installId),
      () => REFUSED,
    );
    this.on(
      'github:startSignIn',
      GithubNoParamsSchema,
      (setup, owner) => setup.startSignIn(owner),
      () => REFUSED,
    );
    this.on(
      'github:cancelSignIn',
      GithubAttemptIdSchema,
      (setup, owner, params) => setup.cancelSignIn(owner, params.attemptId),
      () => REFUSED,
    );
    this.on(
      'github:signOut',
      GithubSignOutParamsSchema,
      (setup, owner, params) => setup.signOut(owner, params),
      () => REFUSED,
    );
    this.on(
      'github:openPage',
      GithubPageTargetSchema,
      (setup, owner, params) => setup.openPage(owner, params),
      () => ({ opened: false }),
    );
    this.on(
      'github:listRepositories',
      GithubListRepositoriesParamsSchema,
      (setup, owner, params) => setup.listRepositories(owner, params),
      () => REFUSED,
    );
    this.on(
      'github:listOwners',
      GithubListOwnersParamsSchema,
      (setup, owner, params) => setup.listOwners(owner, params),
      () => REFUSED,
    );
    this.on(
      'github:chooseDestination',
      GithubNoParamsSchema,
      (setup, owner) => setup.chooseDestination(owner),
      () => REFUSED,
    );
    this.on(
      'github:startOperation',
      GithubStartOperationParamsSchema,
      (setup, owner, params) => setup.startOperation(owner, params),
      () => REFUSED,
    );
    this.on(
      'github:cancelOperation',
      GithubOperationIdSchema,
      (setup, owner, params) => setup.cancelOperation(owner, params.operationId),
      () => REFUSED,
    );
    this.on(
      'github:dismissOperation',
      GithubOperationIdSchema,
      async (setup, owner, params) =>
        setup.dismissOperation(owner, params.operationId),
      () => ({ dismissed: false }),
    );
    this.on(
      'github:checkCreated',
      GithubOperationIdSchema,
      (setup, owner, params) => setup.checkCreated(owner, params.operationId),
      () => REFUSED,
    );
    this.on(
      'github:checkGitAccess',
      GithubOperationIdSchema,
      (setup, owner, params) => setup.checkGitAccess(owner, params.operationId),
      () => REFUSED,
    );
    this.on(
      'github:answerGitAccess',
      GithubAnswerAccessParamsSchema,
      (setup, owner, params) => setup.answerGitAccess(owner, params),
      () => REFUSED,
    );
    this.on(
      'github:showFolder',
      GithubOperationIdSchema,
      (setup, owner, params) => setup.showFolder(owner, params.operationId),
      () => ({ shown: false }),
    );
  }

  private on<M extends Method, P>(
    method: M,
    schema: z.ZodType<P>,
    run: (
      setup: GithubSetupService,
      ownerWindowId: number,
      params: P,
    ) => Promise<Result<M>>,
    refused: () => Result<M>,
  ): void {
    this.rpcHandler.registerMethod(method, async (raw: unknown) => {
      const ownerWindowId = this.mainWindowCaller(method);
      const parsed = schema.safeParse(raw ?? {});
      if (!parsed.success) {
        throw new RpcUserError(
          `${method}: the request is not valid.`,
          'INVALID_PARAMS',
        );
      }
      try {
        // Resolved for each call: a host that could not build the service
        // refuses the call, and the other RPC methods stay registered.
        const setup = this.container.resolve<GithubSetupService>(
          CLI_AGENT_RUNTIME_TOKENS.GITHUB_SETUP_SERVICE,
        );
        return await run(setup, ownerWindowId, parsed.data);
      } catch (error: unknown) {
        this.logger.warn(`[RPC] ${method} failed`, {
          error: error instanceof Error ? error.name : 'UnknownError',
        });
        return refused();
      }
    });
  }

  /**
   * Fails closed when no window is bound. Reading the ID also makes the port
   * observe the window, so a later reload revokes what this call creates.
   */
  private mainWindowCaller(method: Method): number {
    const source = currentRpcSource();
    if (
      source.kind === 'desktop' &&
      source.windowId !== undefined &&
      source.windowId === this.mainWindowId()
    ) {
      return source.windowId;
    }
    throw new RpcUserError(
      `${method} is available in the main window of the desktop app only.`,
      'REMOTE_FORBIDDEN',
    );
  }

  private mainWindowId(): number | null {
    const token = CLI_AGENT_RUNTIME_TOKENS.GITHUB_MAIN_WINDOW;
    return this.container.isRegistered(token, true)
      ? this.container.resolve<MainWindowPort>(token).mainWindowId()
      : null;
  }
}
