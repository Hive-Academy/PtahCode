import {
  createElectronCodexSessionState,
  createElectronCodexControls,
  createElectronCodexSessionLifecycle,
  createElectronCodexShutdownStore,
  createElectronCodexBindingHandle,
} from './codex-session-binding';
import { electronCodexUsageRef } from './codex-usage-roots';
import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { mcpAttachmentObserver } from '@ptah-extension/vscode-lm-tools';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type {
  IMcpCallerCredentials,
  IProcessSpawner,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  codexSandboxModeSchema,
  DEFAULT_CODEX_SANDBOX_MODE,
  isCodexConnectionId,
  type SessionId,
} from '@ptah-extension/shared';
import {
  AUTH_PROVIDERS_TOKENS,
  CodexAccountUsageService,
  NativeApiKeyAccess,
  type PlanLimitLedgerService,
  type CodexHomeResolver,
  type CodexHomeAuthService,
  type ProviderOwnerResolver,
} from '@ptah-extension/auth-providers';
import {
  CHAT_TOKENS,
  createCodexChatHostPorts,
  createCodexChatUserQuestions,
  createCodexChatEventCallbacks,
  createCodexSessionSettingsRecord,
  CodexSessionSettingsError,
  resolveSavedCodexPermissionLevel,
  type CodexChatHostPorts,
  type CodexChatHostPortsDeps,
  type CodexChatEventCallbacksDeps,
} from '@ptah-extension/rpc-handlers';
import type { DependencyContainer } from 'tsyringe';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  SDK_TOKENS,
  type IBackgroundNativeRunnerRegistry,
  type SdkPermissionHandler,
  createCodexThreadIdentityStore,
  createCodexChatMetadataPort,
  restoreChildLimit,
  type UnattendedSessionPolicyRegistry,
  type SessionMetadataStore,
  type SessionMetadata,
  type NativeSessionHistoryPort,
  type CodexChatAdapterPorts,
  resolveCodexNativeBinaryPath,
  type CodexChatScope,
} from '@ptah-extension/agent-sdk';
import {
  assertCodexApiExecutableSupported,
  isCodexSpawnRefusal,
  type CodexApiLaunchCredentialPort,
  type CodexSelection,
  buildCodexAccountProbeProfile,
  buildCodexExecutionProfile,
  normalizeCodexHomeKey,
  normalizeCodexWorkspaceKey,
  CODEX_RUNTIME_TOKENS,
  CodexActiveSkillCatalog,
  CodexAccountProbe,
  CodexAccountUsageClient,
  CodexSessionHistoryError,
  registerCodexRuntime,
  CodexSelectionSnapshot,
  createNodeCodexExecutableProbes,
  type ApprovalSink,
  type CodexSelectionSnapshotPort,
  CodexRuntime,
  type CodexHistoryReader,
  type CodexSessionHistory,
  type CodexExecutionProfile,
  type CodexThreadIdentity,
  type CodexRuntimeRegistrationPorts,
} from '@ptah-extension/codex-runtime';
import {
  CodexBackgroundRunner,
  type CodexAppServerLaneAdapter,
  type CodexBackgroundRunnerPorts,
} from '@ptah-extension/cli-agent-runtime';
import { electronCodexAccountHome } from './codex-account-probe-composition';
import { withCodexChatLimitEvidence } from './chat-limit-evidence';
import { withCodexChatThreadLimits } from './codex-chat-thread-limits';
import { createElectronBackgroundMcpAttachmentFactory } from './background-mcp-attachment-factory';

import type {
  ElectronCodexBinding,
  ElectronCodexBindingInput,
  ElectronCodexIdentityLookup,
  ElectronCodexPendingBinding,
  ElectronCodexRouting,
  ElectronCodexRoutingInput,
  ElectronCodexSessionControls,
  ElectronCodexSessionState,
  ElectronCodexSettingsRecord,
  ElectronCodexShutdownStore,
} from './codex-binding.types';

/** Native Codex is available to every Electron platform. */
export function createElectronCodexRouting(
  _input: ElectronCodexRoutingInput,
): ElectronCodexRouting {
  const capabilities = Object.freeze({
    nativeCodex: true,
    nativeCodexGateway: true,
  });
  return Object.freeze({ capabilities });
}

export interface ElectronCodexBundledRootInput {
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly appPath: string;
}

/** Walk ancestors so both source launches and dist/apps/ptah-electron work. */
export function resolveElectronCodexBundledRoot(
  input: ElectronCodexBundledRootInput,
  isDirectory: (path: string) => boolean = (path) => {
    try {
      return statSync(path).isDirectory();
    } catch {
      // degradation-audit: optional-capability - a missing or unreadable candidate means "not a directory"; the walk tries the next ancestor
      return false;
    }
  },
): string {
  if (input.isPackaged)
    return join(input.resourcesPath, 'app.asar.unpacked', 'node_modules');
  let directory = resolve(input.appPath);
  while (true) {
    const candidate = join(directory, 'node_modules');
    if (isDirectory(candidate)) return candidate;
    const parent = dirname(directory);
    if (parent === directory)
      return join(resolve(input.appPath), 'node_modules');
    directory = parent;
  }
}

/** Resolve the host bundle only; installed candidates come from the shared probes. */
export function createElectronCodexBundledCandidate(
  bundledRoot: string,
): string | undefined {
  const detectedPath = resolveCodexNativeBinaryPath();
  if (!detectedPath) return undefined;
  if (!isAbsolute(bundledRoot))
    throw new Error('Codex executable is outside the host bundle');
  let resolvedPath: string;
  let local: string;
  try {
    resolvedPath = realpathSync(detectedPath);
    local = relative(realpathSync(bundledRoot), resolvedPath);
  } catch {
    // degradation-audit: reported - selector can use an installed candidate when the bundle is absent.
    return undefined;
  }
  // The shared resolver also probes global installations. They must not become
  // an Electron runtime fallback if the host's bundled package is absent.
  if (
    !local ||
    isAbsolute(local) ||
    local === '..' ||
    local.startsWith(`..${sep}`)
  ) {
    return undefined;
  }
  return resolvedPath;
}

/**
 * `processSpawner` runs each `--version` probe off the main thread. Selection
 * runs during startup detection, readiness and plan limits, and a direct
 * spawn on Windows blocks the main process for seconds.
 */
export function createElectronCodexSelectionSnapshot(
  bundledRoot: string,
  logger: Logger,
  processSpawner?: IProcessSpawner,
): CodexSelectionSnapshotPort {
  const snapshot = new CodexSelectionSnapshot(
    createNodeCodexExecutableProbes(
      async () => createElectronCodexBundledCandidate(bundledRoot),
      { processSpawner },
    ),
  );
  let lastLoggedSelection: string | undefined;
  const logSelection = (
    selected: NonNullable<ReturnType<CodexSelectionSnapshotPort['current']>>,
  ) => {
    const key = JSON.stringify([
      selected.source,
      selected.version,
      selected.path,
    ]);
    const log =
      key === lastLoggedSelection
        ? logger.debug.bind(logger)
        : logger.info.bind(logger);
    lastLoggedSelection = key;
    log('Codex executable selected', {
      source: selected.source,
      version: selected.version,
      path: selected.path,
      reason: selected.reason,
    });
  };
  return {
    selectForOpen: async () => {
      const selection = await snapshot.selectForOpen();
      logSelection(selection.selected);
      return selection;
    },
    current: () => snapshot.current(),
    markUnsupported: (failed, method) =>
      snapshot.markUnsupported(failed, method),
    activateFallback: async (failed, method) => {
      const selected = await snapshot.activateFallback(failed, method);
      logSelection(selected);
      return selected;
    },
  };
}

type CodexRateLimitsUpdate = Parameters<
  CodexAccountUsageService['applyRateLimitsUpdated']
>[0];

export interface ElectronCodexScopeInput extends ElectronCodexRoutingInput {
  readonly parent: DependencyContainer;
  readonly ports: Omit<CodexRuntimeRegistrationPorts, 'sink'>;
  readonly sharedUsage?: { client: CodexAccountUsageClient | null };
  readonly usageNotifications?: {
    readonly onRateLimitsUpdated: (
      update: CodexRateLimitsUpdate,
    ) => Promise<void>;
    readonly onContextClosed: (contextId: string) => void;
    readonly onContextOpened?: (contextId: string) => void;
  };
}

/**
 * Per-session registration, never a runtime on the parent. The adapter calls
 * dispose on failed opens as well as normal closure. Usage owns explicit-home
 * auth watchers through CodexAccountUsageClient and releases them on close.
 */
export function createElectronCodexScopeFactory(
  input: ElectronCodexScopeInput,
  consumer: 'chat' | 'lane' = 'chat',
) {
  return (sink: ApprovalSink): CodexChatScope => {
    // Reject before allocating a child: registration disallows inherited runtimes.
    if (input.parent.isRegistered(CODEX_RUNTIME_TOKENS.Runtime, true)) {
      throw new Error('Codex runtime must be owned by a session scope');
    }
    const container = input.parent.createChildContainer();
    try {
      const workspace = input.parent.resolve<IWorkspaceProvider>(
        PLATFORM_TOKENS.WORKSPACE_PROVIDER,
      );
      registerCodexRuntime(container, {
        ...input.ports,
        // The catalog feeds the main-chat slash picker; lane contexts use
        // other settings and close on their own schedule, so keep them out.
        activeSkillCatalog:
          consumer === 'chat' &&
          input.parent.isRegistered(
            CODEX_RUNTIME_TOKENS.ActiveSkillCatalog,
            true,
          )
            ? input.parent.resolve<CodexActiveSkillCatalog>(
                CODEX_RUNTIME_TOKENS.ActiveSkillCatalog,
              )
            : undefined,
        usage: input.ports.usage
          ? { ...input.ports.usage, ...input.usageNotifications }
          : null,
        // Chat and lane scopes both register here, so each context is observed once.
        childBudget: {
          readSetting: (key, fallback) =>
            workspace.getConfiguration('ptah', key, fallback),
        },
        sink,
      });
      // Lifecycle ownership is the only allowed use of the raw token. Resolving
      // here starts no process and ensures failed opens retain a closeable owner.
      const runtime = container.resolve<CodexRuntime>(
        CODEX_RUNTIME_TOKENS.Runtime,
      );
      const usage = container.resolve<CodexAccountUsageClient | null>(
        CodexAccountUsageClient,
      );
      if (input.sharedUsage && usage && !input.sharedUsage.client) {
        input.parent
          .resolve<CodexAccountUsageService>(
            AUTH_PROVIDERS_TOKENS.SDK_CODEX_ACCOUNT_USAGE,
          )
          .attachCoreClient(usage);
        input.sharedUsage.client = usage;
      }
      let closing: Promise<void> | undefined;
      const close = async () => {
        try {
          await runtime.close();
        } finally {
          try {
            if (usage !== input.sharedUsage?.client) await usage?.close();
          } finally {
            await container.dispose();
          }
        }
      };
      return { container, dispose: () => (closing ??= close()) };
    } catch (error) {
      // The scope contract is synchronous; observe asynchronous cleanup failures.
      void Promise.resolve()
        .then(() => container.dispose())
        .catch((disposeError: unknown) => {
          // The runtime logger port takes flat metadata, not an Error object.
          input.ports.logger.error('Failed to dispose Codex child container', {
            errorName:
              disposeError instanceof Error ? disposeError.name : 'Error',
            errorMessage:
              disposeError instanceof Error
                ? disposeError.message
                : 'Codex cleanup failed',
          });
        });
      throw error;
    }
  };
}

interface BindingContext {
  readonly container: DependencyContainer;
  readonly input: ElectronCodexBindingInput;
  readonly logger: Logger;
  readonly metadataStore: SessionMetadataStore;
  readonly lookup: ElectronCodexIdentityLookup;
  readonly record: ElectronCodexSettingsRecord;
  readonly routing: ElectronCodexRouting;
  readonly store: ElectronCodexShutdownStore;
  readonly scopes: Set<CodexChatScope>;
  readonly state: ElectronCodexSessionState;
  disposed: boolean;
}

function createElectronCodexBindingContext(
  container: DependencyContainer,
  input: ElectronCodexBindingInput,
  logger: Logger,
  metadataStore: SessionMetadataStore,
  lookup: ElectronCodexIdentityLookup,
  record: ElectronCodexSettingsRecord,
): BindingContext {
  const routing = createElectronCodexRouting(input);
  return {
    container,
    input,
    logger,
    metadataStore,
    lookup,
    record,
    routing,
    store: createElectronCodexShutdownStore(
      createCodexThreadIdentityStore(lookup, metadataStore),
    ),
    scopes: new Set<CodexChatScope>(),
    disposed: false,
    state: createElectronCodexSessionState(container),
  };
}

interface HostDependencies {
  readonly deps: Pick<
    CodexChatHostPortsDeps,
    | 'resolver'
    | 'workspaceProvider'
    | 'platformInfo'
    | 'hostCapabilities'
    | 'webviewManager'
  >;
  readonly broadcaster: CodexChatHostPortsDeps['broadcaster'];
}

interface ScopePorts {
  createScope(sink: ApprovalSink): CodexChatScope;
  verifyBinary(): Promise<void>;
  closeSharedUsage(): Promise<void>;
}

function createElectronCodexHostDependencies(
  context: BindingContext,
): HostDependencies {
  const { container, routing } = context;
  const broadcaster: CodexChatHostPortsDeps['broadcaster'] = {
    streamEventsToWebview: (...args) =>
      container
        .resolve<CodexChatHostPortsDeps['broadcaster']>(
          CHAT_TOKENS.STREAM_BROADCASTER,
        )
        .streamEventsToWebview(...args),
  };
  const deps = {
    resolver: container.resolve<CodexChatHostPortsDeps['resolver']>(
      AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
    ),
    workspaceProvider: container.resolve<
      CodexChatHostPortsDeps['workspaceProvider']
    >(PLATFORM_TOKENS.WORKSPACE_PROVIDER),
    platformInfo: container.resolve<CodexChatHostPortsDeps['platformInfo']>(
      PLATFORM_TOKENS.PLATFORM_INFO,
    ),
    hostCapabilities: routing.capabilities,
    webviewManager: container.resolve<CodexChatHostPortsDeps['webviewManager']>(
      TOKENS.WEBVIEW_MANAGER,
    ),
  };
  return { deps, broadcaster };
}

function createElectronCodexScopePorts(context: BindingContext): ScopePorts {
  const { container, input, logger, store, scopes } = context;
  const { profiles } = context.state;
  const sharedUsage: { client: CodexAccountUsageClient | null } = {
    client: null,
  };
  const usageService = () =>
    container.resolve<CodexAccountUsageService>(
      AUTH_PROVIDERS_TOKENS.SDK_CODEX_ACCOUNT_USAGE,
    );
  const verifyBinary = async () => {
    try {
      await input.selectionSnapshot.selectForOpen();
      if (context.disposed) throw new Error('Native Codex chat is disabled');
    } catch (error) {
      logger.error(
        'Codex executable verification failed',
        error instanceof Error ? error : new Error('Codex verification failed'),
      );
      throw new Error('Codex executable verification failed');
    }
  };
  const createScope = (sink: ApprovalSink): CodexChatScope => {
    if (context.disposed) throw new Error('Native Codex chat is disabled');
    const scope = createElectronCodexScopeFactory({
      ...input,
      parent: container,
      sharedUsage,
      usageNotifications: {
        onRateLimitsUpdated: async (update) => {
          const live = await usageService().applyRateLimitsUpdated(update);
          if (!live) return;
          const ledger = container.resolve<PlanLimitLedgerService>(
            AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER,
          );
          for (const window of live.windows)
            ledger.recordWindowEvidence(live.owner, window);
        },
        onContextClosed: (contextId) => {
          usageService().releaseRateLimitsContext(contextId);
        },
        onContextOpened: (contextId) => {
          usageService().openRateLimitsContext(contextId);
        },
      },
      ports: {
        selectionSnapshot: input.selectionSnapshot,
        store,
        requestUserInput: createCodexChatUserQuestions({
          permissionHandler: container.resolve<SdkPermissionHandler>(
            SDK_TOKENS.SDK_PERMISSION_HANDLER,
          ),
          tabId: context.state.tabId,
          logger,
        }),
        spawner: container.resolve<CodexRuntimeRegistrationPorts['spawner']>(
          SDK_TOKENS.SDK_PROCESS_SPAWNER,
        ),
        clock: {
          now: Date.now,
          setTimeout: (callback, delay) => {
            const timer = setTimeout(callback, delay);
            timer.unref();
            return { dispose: () => clearTimeout(timer) };
          },
        },
        logger: {
          debug: (message, metadata) => logger.debug(message, metadata),
          info: (message, metadata) => logger.info(message, metadata),
          warn: (message, metadata) => logger.warn(message, metadata),
          error: (message, metadata) => logger.error(message, metadata),
        },
        usage: {
          auth: container.resolve<
            NonNullable<CodexRuntimeRegistrationPorts['usage']>['auth']
          >(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH),
          profileForHome: (home) => {
            const prepared = [...profiles.values()].find(
              (entry) => entry.profile.normalizedHome === home,
            );
            if (!prepared)
              throw new Error('No live Codex session owns this usage home');
            const canonical = realpathSync(home);
            const cwd = realpathSync(prepared.profile.cwd);
            return buildCodexExecutionProfile({
              session: {
                contextId: randomUUID(),
                codexSandboxMode: codexSandboxModeSchema.parse(
                  container
                    .resolve<IWorkspaceProvider>(
                      PLATFORM_TOKENS.WORKSPACE_PROVIDER,
                    )
                    .getConfiguration(
                      'ptah',
                      'agentOrchestration.codexSandboxMode',
                      DEFAULT_CODEX_SANDBOX_MODE,
                    ),
                ),
                consumer: 'usage',
                normalizedHome: canonical,
                providerId: prepared.profile.providerId,
                workspaceId: prepared.profile.workspaceId,
                cwd,
                model: prepared.profile.model,
                permissionLevel: 'ask',
              },
              paths: {
                platform: process.platform === 'win32' ? 'win32' : 'posix',
                baseDirectory: canonical,
                entries: {
                  [canonical]: { kind: 'directory', realpath: canonical },
                  [cwd]: { kind: 'directory', realpath: cwd },
                },
              },
            });
          },
        },
      },
    })(sink);
    const owned: CodexChatScope = {
      container: scope.container,
      dispose: async () => {
        try {
          await scope.dispose();
        } finally {
          scopes.delete(owned);
        }
      },
    };
    scopes.add(owned);
    return owned;
  };
  const closeSharedUsage = async () => {
    const client = sharedUsage.client;
    if (!client) return;
    sharedUsage.client = null;
    usageService().detachCoreClient(client);
    await client.close();
  };
  return { createScope, verifyBinary, closeSharedUsage };
}

export type ElectronCodexHistoryErrorCode =
  | 'invalidIdentity'
  | 'homeMismatch'
  | 'binaryUnavailable'
  | 'threadNotFound'
  | 'timeout'
  | 'cancelled'
  | 'runtimeFailed'
  | 'pathUnavailable'
  | 'busy'
  | 'malformedPage';

/** Only fixed text crosses the RPC boundary. */
export class ElectronCodexHistoryError extends Error {
  constructor(readonly code: ElectronCodexHistoryErrorCode) {
    const messages: Record<ElectronCodexHistoryErrorCode, string> = {
      invalidIdentity: 'Saved Codex session identity is incomplete.',
      homeMismatch:
        'The saved Codex session belongs to a different Codex home.',
      binaryUnavailable: 'The Codex executable is unavailable.',
      threadNotFound: 'The saved Codex thread could not be found.',
      timeout: 'Reading Codex history timed out.',
      cancelled: 'Reading Codex history was cancelled.',
      runtimeFailed: 'Codex history could not be read.',
      pathUnavailable: 'The saved Codex home or workspace is unavailable.',
      busy: 'Too many Codex history reads are in progress.',
      malformedPage: 'Saved Codex history has an unsupported format.',
    };
    super(messages[code]);
    this.name = 'ElectronCodexHistoryError';
  }
}

export interface ElectronCodexHistoryDeps {
  readonly currentHome: () => string;
  readonly verifyBinary: () => Promise<void>;
  readonly createScope: (sink: ApprovalSink) => CodexChatScope;
  readonly resolveRuntime: (
    ...args: Parameters<NonNullable<CodexChatAdapterPorts['resolveRuntime']>>
  ) => Pick<CodexRuntime, 'open'> & Partial<CodexHistoryReader>;
  readonly liveProfiles: ElectronCodexSessionState['profiles'];
  readonly timeoutMs?: number;
  readonly logger: Pick<Logger, 'error'>;
}

type CodexHistoryTailBound = Parameters<
  CodexHistoryReader['readHistoryTail']
>[2];
type CodexHistoryTail = Awaited<
  ReturnType<CodexHistoryReader['readHistoryTail']>
>;

export interface ElectronCodexHistoryPort extends NativeSessionHistoryPort {
  readHistory(
    session: SessionMetadata,
    signal?: AbortSignal,
  ): Promise<CodexSessionHistory>;
  readHistoryTail(
    session: SessionMetadata,
    bound: CodexHistoryTailBound,
    signal?: AbortSignal,
  ): Promise<CodexHistoryTail>;
}

type ElectronCodexHistoryRuntime = ReturnType<
  ElectronCodexHistoryDeps['resolveRuntime']
>;

/** One runtime read; it throws `runtimeFailed` when the runtime lacks the method it needs. */
type ElectronCodexHistoryRead<T> = (
  runtime: ElectronCodexHistoryRuntime,
  profile: CodexExecutionProfile,
  resume: CodexThreadIdentity,
  signal: AbortSignal,
) => Promise<T>;

/** A history read owns a fresh scope, even after all chat scopes were lost on reload. */
export function createElectronCodexHistoryPort(
  deps: ElectronCodexHistoryDeps,
): ElectronCodexHistoryPort {
  // Shared by every read kind, so full and tail reads together stay at two.
  let activeReads = 0;
  const runHistoryRead = async <T>(
    session: SessionMetadata,
    signal: AbortSignal | undefined,
    read: ElectronCodexHistoryRead<T>,
  ): Promise<T> => {
    if (activeReads >= 2) throw new ElectronCodexHistoryError('busy');
    activeReads++;
    try {
      if (signal?.aborted) throw new ElectronCodexHistoryError('cancelled');
      const execution = session.codexExecution;
      if (
        !execution ||
        execution.runtime !== 'codex-app-server' ||
        execution.sessionId !== session.sessionId ||
        !isCodexConnectionId(execution.providerId)
      )
        throw new ElectronCodexHistoryError('invalidIdentity');
      const savedHome = normalizeCodexHomeKey(
        execution.codex.normalizedHome,
        process.platform,
      );
      const currentHome = normalizeCodexHomeKey(
        deps.currentHome(),
        process.platform,
      );
      if (savedHome !== currentHome)
        throw new ElectronCodexHistoryError('homeMismatch');
      const workspace = session.codexThread?.workspaceId ?? session.workspaceId;
      if (
        normalizeCodexWorkspaceKey(workspace, process.platform) !==
        execution.workspaceId
      )
        throw new ElectronCodexHistoryError('invalidIdentity');
      let homePath: string;
      let cwd: string;
      try {
        homePath = realpathSync(deps.currentHome());
        cwd = realpathSync(workspace);
      } catch {
        throw new ElectronCodexHistoryError('pathUnavailable');
      }
      const candidate = deps.liveProfiles.get(execution.sessionId)?.profile;
      const live =
        candidate?.normalizedHome === savedHome &&
        candidate.providerId === execution.providerId &&
        normalizeCodexWorkspaceKey(candidate.workspaceId, process.platform) ===
          execution.workspaceId
          ? candidate
          : undefined;
      // The read-only process also loads the unchanged config in CODEX_HOME.
      // When the live profile still exists, carry its explicit MCP references too.
      const profile = buildCodexExecutionProfile({
        session: {
          contextId: session.codexThread?.contextId ?? randomUUID(),
          codexSandboxMode:
            live?.codexSandboxMode ?? DEFAULT_CODEX_SANDBOX_MODE,
          consumer: 'chat',
          normalizedHome: savedHome,
          providerId: execution.providerId,
          workspaceId: workspace,
          cwd,
          model: live?.model ?? 'history-read',
          permissionLevel: live?.permissionLevel ?? 'ask',
          mcpServers:
            live?.mcpServers.map((server) =>
              server.transport === 'stdio'
                ? {
                    ...server,
                    args: [...server.args],
                    envReferences: { ...server.envReferences },
                  }
                : {
                    ...server,
                    headerReferences: { ...server.headerReferences },
                  },
            ) ?? [],
        },
        paths: {
          platform: process.platform === 'win32' ? 'win32' : 'posix',
          baseDirectory: cwd,
          entries: {
            [cwd]: { kind: 'directory', realpath: cwd },
            [savedHome]: { kind: 'directory', realpath: homePath },
          },
        },
      });
      const resume: CodexThreadIdentity = {
        threadId: execution.sessionId,
        contextId: profile.contextId,
        processGeneration: session.codexThread?.processGeneration ?? 1,
        normalizedHome: savedHome,
        workspaceId: workspace,
        providerId: execution.providerId,
        // The runtime refuses a codex-api thread that lacks its transport.
        ...(execution.providerId === 'codex-api'
          ? { apiTransport: 'env-key' as const }
          : {}),
        profileFingerprint:
          session.codexThread?.profileFingerprint ?? profile.profileFingerprint,
      };
      try {
        await deps.verifyBinary();
      } catch {
        throw new ElectronCodexHistoryError('binaryUnavailable');
      }
      if (signal?.aborted) throw new ElectronCodexHistoryError('cancelled');
      const scope = deps.createScope({ request: async () => 'decline' });
      const controller = new AbortController();
      let rejectCancellation: (error: ElectronCodexHistoryError) => void = () =>
        undefined;
      const cancelled = new Promise<never>((_resolve, reject) => {
        rejectCancellation = reject;
      });
      // A synchronous setup failure must not leave the cancellation promise unobserved.
      // degradation-audit: optional-capability — the race owns cancellation; this observer only prevents an unhandled rejection during setup.
      void cancelled.catch(() => undefined);
      const cancel = (code: 'cancelled' | 'timeout') => {
        rejectCancellation(new ElectronCodexHistoryError(code));
        controller.abort();
      };
      const onAbort = () => cancel('cancelled');
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(
        () => cancel('timeout'),
        deps.timeoutMs ?? 30_000,
      );
      timer.unref();
      try {
        if (signal?.aborted) throw new ElectronCodexHistoryError('cancelled');
        const runtime = deps.resolveRuntime(scope.container, 'chat');
        return await Promise.race([
          read(runtime, profile, resume, controller.signal),
          cancelled,
        ]);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        controller.abort();
        try {
          await scope.dispose();
        } catch (error) {
          deps.logger.error(
            'Codex history scope disposal failed',
            error instanceof Error
              ? error
              : new Error('Codex history scope disposal failed'),
          );
        }
      }
    } catch (error) {
      if (error instanceof ElectronCodexHistoryError) throw error;
      // A refusal of the host spawn gate (a desktop grant) keeps its code,
      // so the caller shows the hold instead of a failed read.
      if (isCodexSpawnRefusal(error)) throw error;
      if (error instanceof CodexSessionHistoryError) {
        if (error.code === 'threadNotFound')
          throw new ElectronCodexHistoryError('threadNotFound');
        if (error.code === 'homeMismatch')
          throw new ElectronCodexHistoryError('homeMismatch');
        // Keep the page defect separate: nativeHistoryRpcError maps this
        // code to HISTORY_MALFORMED instead of the generic HISTORY_FAILED.
        if (error.code === 'malformedPage')
          throw new ElectronCodexHistoryError('malformedPage');
        throw new ElectronCodexHistoryError('runtimeFailed');
      }
      throw new ElectronCodexHistoryError('runtimeFailed');
    } finally {
      activeReads--;
    }
  };
  return {
    readHistory: (session, signal) =>
      runHistoryRead(
        session,
        signal,
        (runtime, profile, resume, readSignal) => {
          if (typeof runtime.readHistory !== 'function')
            throw new ElectronCodexHistoryError('runtimeFailed');
          return runtime.readHistory(profile, resume, readSignal);
        },
      ),
    readHistoryTail: (session, bound, signal) =>
      runHistoryRead(
        session,
        signal,
        (runtime, profile, resume, readSignal) => {
          // A runtime built before tail reads existed still serves readHistory.
          if (typeof runtime.readHistoryTail !== 'function')
            throw new ElectronCodexHistoryError('runtimeFailed');
          return runtime.readHistoryTail(profile, resume, bound, readSignal);
        },
      ),
  };
}

export function createElectronCodexDriverGate(
  container: DependencyContainer,
): CodexChatAdapterPorts['driver'] {
  return {
    admit: (sessionId, admissionContext) =>
      container
        .resolve<{
          admitNative: CodexChatAdapterPorts['driver']['admit'];
        }>(CHAT_TOKENS.SESSION_DRIVER_LOCK_COORDINATOR)
        .admitNative(sessionId, admissionContext),
  };
}

export async function resolveElectronCodexUsageRef(
  container: DependencyContainer,
  logger: Pick<Logger, 'warn'>,
  home: string,
): Promise<string | undefined> {
  // One path for chat and lanes: the service fails closed on a degraded registry or ledger, and a
  // home that no profile claims resolves as ambient even when discovery did not list it.
  return electronCodexUsageRef(container, logger, home);
}

type CodexApiCredentialSource = NonNullable<
  ConstructorParameters<typeof CodexAppServerLaneAdapter>[10]
>;
type LaunchCredential = NonNullable<
  Awaited<ReturnType<NativeApiKeyAccess['forCodexApiLaunch']>>
>;

/** Resolve only the registered host singleton. Never auto-construct a second revision owner. */
function createApiCredentials(container: DependencyContainer) {
  const issued = new WeakMap<CodexApiLaunchCredentialPort, LaunchCredential>();
  const keys = () =>
    container.isRegistered(NativeApiKeyAccess, true)
      ? container.resolve(NativeApiKeyAccess)
      : undefined;
  return {
    async status() {
      try {
        return (await keys()?.status('codex-api'))?.status ?? 'disabled';
      } catch {
        // degradation-audit: reported - an unreadable key slot is reported as the fixed `unreadable` status.
        return 'unreadable';
      }
    },
    revision() {
      try {
        return keys()?.revision('codex-api');
      } catch {
        // degradation-audit: reported - an unreadable key slot has no revision; callers treat it as unavailable.
        return undefined;
      }
    },
    async launch(revision: number): Promise<LaunchCredential | undefined> {
      try {
        const credential = await keys()?.forCodexApiLaunch(revision);
        if (!credential || credential.revision !== revision) return undefined;
        issued.set(credential, credential);
        return credential;
      } catch {
        // degradation-audit: reported - a failed launch read is reported as no credential, which fails closed.
        return undefined;
      }
    },
    async isCurrent(handle) {
      const credential = issued.get(handle);
      if (!credential) return false;
      try {
        return (await keys()?.isLaunchCredentialCurrent(credential)) ?? false;
      } catch {
        // degradation-audit: reported - a failed currency check is reported as revoked, which fails closed.
        return false;
      }
    },
  } satisfies CodexApiCredentialSource;
}

/** Resolve lazily so every consumer uses the host's shared transition queue and key store. */
export function createElectronCodexHomeAuth(container: DependencyContainer) {
  const apiCredentials = createApiCredentials(container);
  const prepareApi = async (
    home: string,
    selection: CodexSelection,
    signal?: AbortSignal,
  ) => {
    await assertCodexApiExecutableSupported(
      selection.selected,
      selection.bundledFallback,
    );
    signal?.throwIfAborted();
    const revision = apiCredentials.revision();
    const apiCredential =
      revision === undefined
        ? undefined
        : await apiCredentials.launch(revision);
    if (!apiCredential) return undefined;
    const admitChatDispatch = async (requestedHome: string, provider: string) =>
      requestedHome === home &&
      provider === 'codex-api' &&
      apiCredentials.isCurrent(apiCredential);
    signal?.throwIfAborted();
    return { apiCredential, admitChatDispatch };
  };
  const owner = () =>
    container.resolve<CodexHomeAuthService>(
      AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH,
    );
  const admit = async (home: string, providerId: string) =>
    providerId === 'openai-codex' && owner().admit(home, providerId);
  return {
    apiCredentials,
    nativeKeys: {
      revision: apiCredentials.revision,
      forCodexApiLaunch: apiCredentials.launch,
      isLaunchCredentialCurrent: apiCredentials.isCurrent,
    },
    prepareApi,
    forHome: (home: string) => owner().forHome(home),
    guardChatRuntime(runtime: CodexRuntime): CodexRuntime {
      const open: CodexRuntime['open'] = async (profile, ...args) => {
        const { normalizedHome, providerId } = profile;
        if (providerId === 'codex-api') {
          const [, , selection, options] = args;
          if (
            !selection ||
            !options?.apiCredential ||
            !('admitChatDispatch' in profile) ||
            typeof profile.admitChatDispatch !== 'function'
          )
            throw new Error('codexApiKeyUnavailable');
          if (
            !('disabledUserMcpServers' in profile) ||
            !Array.isArray(profile.disabledUserMcpServers) ||
            profile.disabledUserMcpServers.includes('ptah') ||
            profile.mcpServers.some((server) => server.transport === 'stdio')
          )
            throw new Error('codexApiConfigRejected');
          await assertCodexApiExecutableSupported(
            selection.selected,
            selection.bundledFallback,
          );
          if (!(await apiCredentials.isCurrent(options.apiCredential)))
            throw new Error('codexApiKeyUnavailable');
          return runtime.open(profile, ...args);
        }
        // degradation-audit: reported - Chat open refuses the selected connection without exposing the home probe error.
        if (
          args[3]?.apiCredential ||
          !(await admit(normalizedHome, providerId).catch((error: unknown) => {
            // A refusal of the host spawn gate is no answer about the account:
            // it reaches the caller as it is, and is not a missing sign-in.
            if (isCodexSpawnRefusal(error)) throw error;
            return false;
          }))
        )
          throw new Error(
            'Codex account unavailable for the selected connection.',
          );
        return runtime.open(profile, ...args);
      };
      // Keep the scoped runtime intact for history and disposal.
      return new Proxy(runtime, {
        get: (target, key) =>
          key === 'open' ? open : Reflect.get(target, key),
      });
    },
    admit,
    async requirePayer(
      identity: Pick<
        CodexThreadIdentity,
        'normalizedHome' | 'providerId' | 'apiTransport'
      >,
      mode: 'subscription' | 'api-key' | 'unknown',
    ): Promise<void> {
      const { normalizedHome, providerId } = identity;
      // RuntimeContext.readBillingMode already revalidated the API credential,
      // the child provider and its generation. Home transitions only affect ChatGPT.
      if (
        providerId === 'codex-api' &&
        identity.apiTransport === 'env-key' &&
        mode === 'api-key'
      )
        return;
      if (mode !== 'subscription' || !(await admit(normalizedHome, providerId)))
        throw new Error(
          'Codex account unavailable for the selected connection.',
        );
    },
  };
}

function createElectronCodexAdapterPorts(
  context: BindingContext,
  host: HostDependencies,
  scope: ScopePorts,
  sessions: NonNullable<CodexChatAdapterPorts['sessions']>,
): CodexChatHostPorts & Pick<CodexChatAdapterPorts, 'driver'> {
  const { container, input, logger, metadataStore, store, lookup } = context;
  const { tabId, preparedTabs, profiles } = context.state;
  const { deps, broadcaster } = host;
  const { createScope } = scope;
  // Resolved on use, so the registration order does not matter here.
  const unattendedPolicies = () =>
    container.isRegistered(
      SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
      true,
    )
      ? container.resolve<UnattendedSessionPolicyRegistry>(
          SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
        )
      : undefined;
  const credentialReleases = new Map<string, () => void>();
  const releaseCredential = (release: (() => void) | undefined): void => {
    if (!release) return;
    try {
      release();
    } catch (error) {
      logger.error(
        'Codex Ptah MCP credential cleanup failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  };
  const billingAuth = createElectronCodexHomeAuth(container);
  const ports = createCodexChatHostPorts({
    ...deps,
    billingAuth,
    nativeKeys: billingAuth.nativeKeys,
    selectionSnapshot: input.selectionSnapshot,
    usageRefForHome: (home) =>
      resolveElectronCodexUsageRef(container, logger, home),
    // Resolved per open, not at composition, so DI order never matters here.
    codexOwner: {
      ownerForCodexHome: (home) =>
        container
          .resolve<ProviderOwnerResolver>(
            AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER,
          )
          .ownerForCodexHome(home),
      ownerForCodexApiHome: (home) =>
        container
          .resolve<ProviderOwnerResolver>(
            AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER,
          )
          .ownerForCodexApiHome(home),
      codexApiSpendOwnerKey: (home) =>
        container
          .resolve<ProviderOwnerResolver>(
            AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER,
          )
          .codexApiSpendOwnerKey(home),
    },
    readSavedPermissionLevel: (workspacePath) =>
      resolveSavedCodexPermissionLevel(
        (name) => input.scopeResolver.readForPath(name, workspacePath, true),
        () => {
          throw new CodexSessionSettingsError('invalid-settings');
        },
      ),
    logger,
    createScope,
    broadcaster,
    tabId,
    catalogProbe: mcpAttachmentObserver,
    mcpCredentials: container.isRegistered(
      PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS,
      true,
    )
      ? container.resolve<IMcpCallerCredentials>(
          PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS,
        )
      : undefined,
    info: {
      id: 'codex-app-server',
      name: 'Codex App Server',
      vendor: 'OpenAI',
      version: '1',
      description: 'Native Codex chat runtime',
      capabilities: {
        streaming: true,
        fileAttachments: true,
        contextManagement: true,
        sessionPersistence: true,
        multiTurn: true,
        codeGeneration: true,
        imageAnalysis: true,
        functionCalling: true,
      },
    },
    // The shared port keeps the native title and counts completed turns (8m-8).
    metadata: createCodexChatMetadataPort(lookup, metadataStore),
    approvals: {
      register: (...args) =>
        container
          .resolve<CodexChatAdapterPorts['approvals']>(
            SDK_TOKENS.SESSION_APPROVAL_ROUTER,
          )
          .register(...args),
      respond: (...args) =>
        container
          .resolve<CodexChatAdapterPorts['approvals']>(
            SDK_TOKENS.SESSION_APPROVAL_ROUTER,
          )
          .respond(...args),
      cancelPrompt: (...args) =>
        container
          .resolve<CodexChatAdapterPorts['approvals']>(
            SDK_TOKENS.SESSION_APPROVAL_ROUTER,
          )
          .cancelPrompt(...args),
    },
    promptLifecycle: {
      publish: (event) =>
        container
          .resolve<SdkPermissionHandler>(SDK_TOKENS.SDK_PERMISSION_HANDLER)
          .publishPromptLifecycle(event),
    },
    hostAttention: container.resolve<CodexChatHostPortsDeps['hostAttention']>(
      SDK_TOKENS.HOST_ATTENTION_COORDINATOR,
    ),
    readResumeIdentity: async (id) => {
      const row = await metadataStore.get(id);
      return row?.codexThread
        ? store.read(row.codexThread.contextId)
        : undefined;
    },
    callbacks: (id, turn, billingMode) =>
      withCodexChatLimitEvidence(
        createCodexChatEventCallbacks({
          sessionId: id,
          tabId: tabId(id),
          turn,
          logger,
          webviewManager: deps.webviewManager,
          delivery: container.resolve<CodexChatEventCallbacksDeps['delivery']>(
            CHAT_TOKENS.STREAM_DELIVERY_COORDINATOR,
          ),
        }),
        {
          container,
          logger,
          profile: profiles.get(id)?.profile,
          billingMode,
        },
      ),
  });
  const limitedProfile = withCodexChatThreadLimits(ports.profile, {
    container,
    readMetadata: (id) => metadataStore.get(id),
    logger,
  });
  return {
    ...ports,
    async resolveBilling(context, home, signal) {
      const billing = await ports.resolveBilling?.(context, home, signal);
      signal?.throwIfAborted();
      if (!billing || context.identity.normalizedHome !== home)
        throw new Error('Codex account home unavailable.');
      await billingAuth.requirePayer(context.identity, billing.billingMode);
      return billing;
    },
    // After a restart the registry is empty. A resumed limited child takes its
    // stored limit again before any turn or lane can start; a failure refuses
    // the resume.
    restoreChildLimit: (sessionId, tab, callerLevel) =>
      restoreChildLimit({
        store: metadataStore,
        registry: unattendedPolicies(),
        sessionId,
        routingId: tab ?? sessionId,
        callerLevel,
      }),
    persistChildUserLevel: async (sessionId, level) => {
      await metadataStore.setChildUserLevel(sessionId, level);
    },
    notifyLevelChange: (sessionId, level, source) =>
      unattendedPolicies()?.notifyLevelChange(sessionId, level, source),
    resolveRuntime: (scope, _consumer) => {
      return billingAuth.guardChatRuntime(
        scope.resolve<CodexRuntime>(CODEX_RUNTIME_TOKENS.Runtime),
      );
    },
    profile: async (...args: Parameters<CodexChatAdapterPorts['profile']>) => {
      const prepared = await limitedProfile(...args);
      const tab = args[0].tabId;
      if (tab) preparedTabs.set(prepared, tab);
      return prepared;
    },
    sessions: {
      opened: (id, prepared) => {
        if (prepared.releasePtahCredential)
          credentialReleases.set(id, prepared.releasePtahCredential);
        try {
          sessions.opened(id, prepared);
        } catch (error) {
          credentialReleases.delete(id);
          releaseCredential(prepared.releasePtahCredential);
          throw error;
        }
      },
      closed: (id) => {
        const release = credentialReleases.get(id);
        credentialReleases.delete(id);
        try {
          releaseCredential(release);
        } finally {
          sessions.closed(id);
        }
      },
    },
    driver: createElectronCodexDriverGate(container),
  };
}

/** Codex-only ports. The neutral core tokens (identity lookup, admission,
 * host capabilities) belong to the native chat core composition. */
function registerElectronCodexBinding(
  context: BindingContext,
  adapterPorts: CodexChatHostPorts,
  sessionControls: ElectronCodexSessionControls,
  historyPort: NativeSessionHistoryPort,
) {
  const { container } = context;
  const { controls, legacyPorts } = sessionControls;
  container.register<CodexChatHostPorts>(SDK_TOKENS.CODEX_CHAT_ADAPTER_PORTS, {
    useValue: adapterPorts,
  });
  container.register<(sessionId: string) => string | undefined>(
    CHAT_TOKENS.CODEX_SESSION_OWNER,
    {
      useValue: (sessionId) => context.state.tabs.get(sessionId as SessionId),
    },
  );
  container.register(SDK_TOKENS.NATIVE_SESSION_CONTROLS, {
    useValue: controls,
  });
  container.register(SDK_TOKENS.LEGACY_SESSION_CONTROL_PORTS, {
    useValue: legacyPorts,
  });
  container.register(SDK_TOKENS.NATIVE_SESSION_HISTORY_PORT, {
    useValue: historyPort,
  });
}

function createElectronCodexBackgroundRunner(context: BindingContext) {
  const { container, input, logger } = context;
  const billingAuth = createElectronCodexHomeAuth(container);
  const spawner = container.resolve<IProcessSpawner>(
    SDK_TOKENS.SDK_PROCESS_SPAWNER,
  );
  // Runtime messages and their metadata can contain provider diagnostics.
  const runtimeLogger = {
    debug: () => logger.debug('Background Codex runtime diagnostic'),
    info: () => logger.info('Background Codex runtime diagnostic'),
    warn: () => logger.warn('Background Codex runtime diagnostic'),
    error: () => logger.error('Background Codex runtime diagnostic'),
  };
  const accountProbe = CodexAccountProbe.forHost({
    spawner,
    executable: async () =>
      (await input.selectionSnapshot.selectForOpen()).selected,
    profileForHome: buildCodexAccountProbeProfile,
    logger: runtimeLogger,
  });
  const runner = new CodexBackgroundRunner({
    attachmentFactory: createElectronBackgroundMcpAttachmentFactory(container),
    resolveExecutable: async (signal) => {
      signal.throwIfAborted();
      const { selected } = await input.selectionSnapshot.selectForOpen();
      return { selected };
    },
    capturePaths: async (cwd, signal) => {
      signal.throwIfAborted();
      const codexHome = electronCodexAccountHome();
      const absoluteCwd = resolve(cwd);
      const realCwd = realpathSync(absoluteCwd);
      if (!statSync(realCwd).isDirectory())
        throw new Error('Invalid background Codex working directory');
      const homeEntry = statSync(codexHome, {
        throwIfNoEntry: false,
      })?.isDirectory()
        ? { kind: 'directory' as const, realpath: codexHome }
        : { kind: 'missing' as const };
      return {
        codexHome,
        paths: {
          platform: process.platform === 'win32' ? 'win32' : 'posix',
          baseDirectory: absoluteCwd,
          entries: {
            [codexHome]: homeEntry,
            [absoluteCwd]: { kind: 'directory', realpath: realCwd },
          },
        },
      };
    },
    ...createElectronCodexBackgroundPorts(
      accountProbe,
      billingAuth,
      spawner,
      runtimeLogger,
    ),
  });
  return { runner, closeProbe: () => accountProbe.close() };
}

export function createElectronCodexBackgroundPorts(
  accountProbe: Pick<CodexAccountProbe, 'probe'>,
  billingAuth: Pick<
    ReturnType<typeof createElectronCodexHomeAuth>,
    'admit' | 'requirePayer' | 'prepareApi'
  >,
  spawner: IProcessSpawner,
  runtimeLogger: ConstructorParameters<typeof CodexRuntime>[0]['logger'],
): Pick<
  CodexBackgroundRunnerPorts,
  'readAccount' | 'createScope' | 'prepareApi'
> {
  return {
    prepareApi: billingAuth.prepareApi,
    readAccount: async ({ codexHome, providerId, selection, signal }) => {
      signal.throwIfAborted();
      if (providerId !== 'openai-codex') return { status: 'signed-out' };
      const result = await accountProbe.probe(codexHome, {
        executable: selection.selected,
        refresh: true,
      });
      signal.throwIfAborted();
      if (result.status === 'signed-in') {
        if (
          result.account?.type !== 'chatgpt' ||
          !(await billingAuth.admit(codexHome, providerId))
        )
          return { status: 'signed-out' };
        signal.throwIfAborted();
      }
      return { status: result.status };
    },
    createScope: ({ approvalSink, signal }) => {
      signal.throwIfAborted();
      const receipts: Promise<void>[] = [];
      let seal!: () => void;
      const exited = new Promise<void>((resolve) => {
        seal = resolve;
      }).then(async () => {
        const outcomes = await Promise.allSettled(receipts);
        if (outcomes.some(({ status }) => status === 'rejected')) {
          throw new Error('Background Codex process settlement failed');
        }
      });
      const runtime = new CodexRuntime({
        spawner,
        sink: approvalSink,
        selectionSnapshot: {
          // The runner supplies the job's selected executable explicitly to open.
          selectForOpen: async () => {
            throw new Error('Background Codex executable selection required');
          },
          current: () => undefined,
          markUnsupported: () => undefined,
          activateFallback: async () => {
            throw new Error('Background Codex startup fallback is disabled');
          },
        },
        store: {
          persist: async () => undefined,
          markInactive: async () => undefined,
          read: async () => undefined,
        },
        clock: {
          now: Date.now,
          setTimeout: (callback, delay) => {
            const timer = setTimeout(callback, delay);
            timer.unref();
            return { dispose: () => clearTimeout(timer) };
          },
        },
        logger: runtimeLogger,
        onProcessAcquired: (receipt) => {
          receipts.push(receipt);
        },
      });
      let closing: Promise<void> | undefined;
      return {
        runtime: {
          async open(...args) {
            const live = await runtime.open(...args);
            const {
              providerId,
              normalizedHome,
              processGeneration,
              apiTransport,
            } = live.identity;
            return {
              get identity() {
                return live.identity;
              },
              ...('exited' in live && { exited: live.exited }),
              reportedSettings: live.reportedSettings?.bind(live),
              listModels: () => live.listModels(),
              events: (abort) => live.events(abort),
              close: () => live.close(),
              async startTurn(turn) {
                signal.throwIfAborted();
                const mode = (await live.readBillingMode?.()) ?? 'unknown';
                await billingAuth.requirePayer(
                  { providerId, normalizedHome, apiTransport },
                  mode,
                );
                signal.throwIfAborted();
                const current = live.identity;
                if (
                  current.providerId !== providerId ||
                  current.normalizedHome !== normalizedHome ||
                  current.processGeneration !== processGeneration
                )
                  throw new Error(
                    'Codex account unavailable for the selected connection.',
                  );
                return live.startTurn(turn);
              },
            };
          },
        },
        exited,
        // Once close fences pending opens, the receipt set is complete.
        dispose: () => (closing ??= runtime.close().finally(seal)),
      };
    },
  };
}

/**
 * Bind the Codex ports before resolving either adapter. The identity lookup
 * comes from the native chat core, which outlives a failed Codex binding:
 * a failure here never disposes it. After success the binding disposes the
 * lookup on shutdown, as before.
 */
export async function bindElectronCodexChat(
  container: DependencyContainer,
  input: ElectronCodexBindingInput,
  coreLookup: ElectronCodexIdentityLookup,
): Promise<ElectronCodexPendingBinding> {
  const logger = container.resolve<Logger>(TOKENS.LOGGER);
  const metadataStore = container.resolve<SessionMetadataStore>(
    SDK_TOKENS.SDK_SESSION_METADATA_STORE,
  );
  // True once the ports are registered; until then the core owns the lookup.
  let bound = false;
  const lookup: ElectronCodexIdentityLookup = {
    ...coreLookup,
    dispose: () => {
      if (bound) coreLookup.dispose();
    },
  };
  let record: ElectronCodexSettingsRecord | undefined;
  let binding: ElectronCodexBinding | undefined;
  let unregisterBackground: (() => void) | undefined;
  let closeBackgroundProbe: (() => Promise<void>) | undefined;
  try {
    record = createCodexSessionSettingsRecord({
      identities: lookup,
      scopeResolver: input.scopeResolver,
    });
    const context = createElectronCodexBindingContext(
      container,
      input,
      logger,
      metadataStore,
      lookup,
      record,
    );
    const host = createElectronCodexHostDependencies(context);
    const scope = createElectronCodexScopePorts(context);
    const sessionControls = createElectronCodexControls(
      container,
      input,
      context.state,
      record,
      lookup,
      host.broadcaster,
      { store: metadataStore, logger },
    );
    const lifecycle = createElectronCodexSessionLifecycle(
      record,
      context.state,
      lookup,
      sessionControls.controls,
    );
    const adapterPorts = createElectronCodexAdapterPorts(
      context,
      host,
      scope,
      lifecycle,
    );
    const baseBinding = createElectronCodexBindingHandle(context);
    const disposeBaseBinding = baseBinding.dispose;
    let closing: Promise<void> | undefined;
    // Shutdown tracks this same handle, so both disposal paths unregister the runner.
    binding = Object.assign(baseBinding, {
      dispose: async () => {
        closing ??= (async () => {
          unregisterBackground?.();
          try {
            await disposeBaseBinding();
          } finally {
            await Promise.all([
              scope.closeSharedUsage(),
              closeBackgroundProbe?.(),
            ]);
          }
        })();
        await closing;
      },
    });
    const historyPort = createElectronCodexHistoryPort({
      currentHome: () =>
        container.resolve<CodexHomeResolver>(
          AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_RESOLVER,
        ).path,
      verifyBinary: scope.verifyBinary,
      createScope: scope.createScope,
      resolveRuntime: (child, consumer) => {
        if (!adapterPorts.resolveRuntime)
          throw new ElectronCodexHistoryError('runtimeFailed');
        return adapterPorts.resolveRuntime(child, consumer);
      },
      liveProfiles: context.state.profiles,
      logger,
    });
    const built = binding;
    return {
      ...built,
      register: () => {
        if (bound) throw new Error('Codex chat binding is already registered');
        if (context.disposed) throw new Error('Codex chat binding is disposed');
        const registry = container.resolve<IBackgroundNativeRunnerRegistry>(
          SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY,
        );
        const { runner, closeProbe } =
          createElectronCodexBackgroundRunner(context);
        closeBackgroundProbe = closeProbe;
        registerElectronCodexBinding(
          context,
          adapterPorts,
          sessionControls,
          historyPort,
        );
        registry.register(runner);
        unregisterBackground = () => {
          if (registry.get(runner.kind) === runner)
            registry.unregister(runner.kind);
        };
        bound = true;
      },
    };
  } catch (error) {
    // The core lookup stays alive: `lookup.dispose` is a no-op until bound.
    if (binding) {
      await binding.dispose();
    } else {
      record?.dispose();
    }
    throw error;
  }
}
