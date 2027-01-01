import {
  AUTH_PROVIDERS_TOKENS,
  CodexAccountRefService,
  NativeApiKeyAccess,
  type CodexHomeAuthService,
} from '@ptah-extension/auth-providers';
import { type CodexConnectionId } from '@ptah-extension/shared';
import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { DependencyContainer } from 'tsyringe';
import {
  createCodexThreadIdentityStore,
  resolveCodexNativeBinaryPath,
  SDK_TOKENS,
  type SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  CodexAppServerLaneAdapter,
  CodexLaneWriteDacPreflight,
  codexLaneSandboxMode,
  readCodexUserMcpServerNames,
  type CodexAdapterFactory,
  type CodexLaneBinaryProbe,
  type CodexLaneIdentityStore,
  type CodexLaneProfileResolver,
  type CodexLaneRuntimeProvider,
} from '@ptah-extension/cli-agent-runtime';
import {
  assertCodexApiExecutableSupported,
  buildCodexAccountProbeProfile,
  CODEX_RUNTIME_TOKENS,
  CodexAccountProbe,
  CodexAccountUsageClient,
  CodexSelectionSnapshot,
  createNodeCodexExecutableProbes,
  isCodexSpawnRefusal,
  CodexRuntime,
  buildCodexExecutionProfile,
  ownCodexContext,
  registerCodexRuntime,
  type ApprovalSink,
  type CodexContext,
  type CodexExecutionProfileInput,
  type CodexMcpSecrets,
  type CodexOpenOptions,
  type CodexSelection,
  type CodexSelectionSnapshotPort,
  type CodexRuntimeRegistrationPorts,
  type CodexThreadIdentity,
} from '@ptah-extension/codex-runtime';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { createCliAccountDatabaseOpener } from './cli-account-database';

export interface CliCodexLaneInput {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: { readonly platform: string; readonly arch: string };
}

function canonical(path: string): string {
  if (!isAbsolute(path) || path.includes('\0'))
    throw new Error('Invalid Codex lane path');
  try {
    return realpathSync(path);
  } catch {
    // degradation-audit: optional-capability - a missing home is valid before login; retain its absolute path
    return resolve(path);
  }
}

function pathEntry(
  path: string,
): { kind: 'directory'; realpath: string } | { kind: 'missing' } {
  try {
    const realpath = realpathSync(path);
    return statSync(realpath).isDirectory()
      ? { kind: 'directory', realpath }
      : { kind: 'missing' };
  } catch {
    // degradation-audit: optional-capability - profile validation handles the explicit missing path
    return { kind: 'missing' };
  }
}

function paths(home: string, cwd: string): CodexExecutionProfileInput['paths'] {
  return {
    platform: process.platform === 'win32' ? 'win32' : 'posix',
    baseDirectory: cwd,
    entries: { [home]: pathEntry(home), [cwd]: pathEntry(cwd) },
  };
}

type ApiSource = NonNullable<
  ConstructorParameters<typeof CodexAppServerLaneAdapter>[10]
>;

function hostApiCredentials(
  container: DependencyContainer,
): ApiSource & { issuedHere(handle: object): boolean } {
  const keys = () => {
    if (!container.isRegistered(TOKENS.AUTH_SECRETS_SERVICE, true))
      return undefined;
    if (!container.isRegistered(NativeApiKeyAccess, true))
      container.registerSingleton(NativeApiKeyAccess);
    return container.resolve(NativeApiKeyAccess);
  };
  type Handle = NonNullable<
    Awaited<ReturnType<NativeApiKeyAccess['forCodexApiLaunch']>>
  >;
  const issued = new WeakMap<object, Handle>();
  return {
    issuedHere: (handle) => issued.has(handle),
    async status() {
      return (await keys()?.status('codex-api'))?.status ?? 'disabled';
    },
    revision: () => keys()?.revision('codex-api'),
    async launch(revision) {
      const credential = await keys()?.forCodexApiLaunch(revision);
      if (credential) issued.set(credential, credential);
      return credential;
    },
    async isCurrent(credential) {
      const handle = issued.get(credential);
      return !!handle && !!(await keys()?.isLaunchCredentialCurrent(handle));
    },
  };
}

/** The CLI and TUI share this lane routing boundary. */
export function resolveCliCodexLaneRuntime(
  scope: DependencyContainer,
  _platform: { readonly platform: string; readonly arch: string },
): CodexRuntime {
  return scope.resolve<CodexRuntime>(CODEX_RUNTIME_TOKENS.Runtime);
}

/** Bind before CliDetectionService can be resolved; create() performs no I/O. */
export function registerCliCodexLaneFactory(
  container: DependencyContainer,
  logger: Logger,
  input: CliCodexLaneInput = { env: process.env, platform: process },
): void {
  if (!container.isRegistered(CODEX_RUNTIME_TOKENS.SelectionSnapshot, true)) {
    const snapshot = new CodexSelectionSnapshot(
      createNodeCodexExecutableProbes(async () =>
        resolveCodexNativeBinaryPath(),
      ),
    );
    container.register(CODEX_RUNTIME_TOKENS.SelectionSnapshot, {
      useValue: snapshot,
    });
  }
  const selectionSnapshot = (): CodexSelectionSnapshotPort =>
    container.resolve<CodexSelectionSnapshotPort>(
      CODEX_RUNTIME_TOKENS.SelectionSnapshot,
    );

  const openAccountDatabase = createCliAccountDatabaseOpener(container);
  let metadata: SessionMetadataStore | undefined;
  const getMetadata = (): SessionMetadataStore =>
    (metadata ??= container.resolve<SessionMetadataStore>(
      SDK_TOKENS.SDK_SESSION_METADATA_STORE,
    ));
  let store: ReturnType<typeof createCodexThreadIdentityStore> | undefined;
  const getStore = (): ReturnType<typeof createCodexThreadIdentityStore> =>
    (store ??= createCodexThreadIdentityStore(
      getMetadata(),
      getMetadata(),
      'lane',
    ));
  const home = async (): Promise<string> => {
    if (
      input.env['CODEX_HOME'] === '' ||
      (input.env['CODEX_HOME'] === undefined &&
        input.env['HOME'] === '' &&
        !input.env['USERPROFILE'])
    )
      throw new Error('Codex home is empty');
    return canonical(
      input.env['CODEX_HOME'] ??
        join(
          input.env['HOME'] || input.env['USERPROFILE'] || homedir(),
          '.codex',
        ),
    );
  };
  const identities: CodexLaneIdentityStore = {
    persist: (identity) => getStore().persist(identity),
    readByThreadId: async (threadId) => {
      const row = await getMetadata().get(threadId);
      if (row?.codexThread?.consumer !== 'lane') return undefined;
      const identity = await getStore().read(row.codexThread.contextId);
      return identity?.threadId === threadId ? identity : undefined;
    },
  };
  const apiCredentials = hostApiCredentials(container);
  const profilesFor = (
    providerId: CodexConnectionId,
  ): CodexLaneProfileResolver => ({
    // SQLite may register after lane composition. Resolve ownership at launch.
    // The default engine tier leaves that database closed, so open it first:
    // without it even a valid ambient account has no readable ownership.
    usageRefForHome: async (home) => {
      await openAccountDatabase();
      return container.resolve(CodexAccountRefService).refForHome(home);
    },
    resolve: async (options, variant) => {
      const selectedHome = await home();
      const cwd = canonical(options.workingDirectory);
      const prior = options.resumeSessionId
        ? await identities.readByThreadId(options.resumeSessionId)
        : undefined;
      const budgets = options.laneBudgets ?? {
        // Codex-internal auto-compact safe ceiling, kept independent of
        // agentBudget.handoffContextTokens (see CODEX_AUTO_COMPACT_SAFE_CEILING
        // in codex-lane-budgets.ts).
        autoCompactTokens: 127500,
        toolOutputTokenLimit: 2500,
        webSearch: true,
      };
      return {
        lane: {
          codexSandboxMode: codexLaneSandboxMode(
            container.resolve<IWorkspaceProvider>(
              PLATFORM_TOKENS.WORKSPACE_PROVIDER,
            ),
          ),
          permissionLevel: 'ask',
          identity: {
            contextId: prior?.contextId ?? randomUUID(),
            normalizedHome: selectedHome,
            providerId,
            workspaceId: cwd,
            ...(options.model ? { model: options.model } : {}),
          },
          config: {
            variant,
            workingDirectory: cwd,
            autoCompactTokens: budgets.autoCompactTokens,
            toolOutputTokenLimit: budgets.toolOutputTokenLimit,
            webSearch: budgets.webSearch,
            userMcpServerNames: [],
          },
        },
        paths: paths(selectedHome, cwd),
      };
    },
  });
  const binary: CodexLaneBinaryProbe = {
    resolve: async () => {
      const selection = await selectionSnapshot().selectForOpen();
      return { ...selection.selected, selection };
    },
  };
  let accountProbe: CodexAccountProbe | undefined;
  const runtimeFor = (
    providerId: CodexConnectionId,
  ): CodexLaneRuntimeProvider => ({
    probeAccount: async (binaryPath, accountHome, selection) => {
      const executable =
        selection?.selected ??
        (await selectionSnapshot().selectForOpen()).selected;
      if (executable.path !== binaryPath)
        throw new Error(
          'Codex executable does not match the selected executable',
        );
      accountProbe ??= CodexAccountProbe.forHost({
        spawner: container.resolve<CodexRuntimeRegistrationPorts['spawner']>(
          SDK_TOKENS.SDK_PROCESS_SPAWNER,
        ),
        executable: async () =>
          (await selectionSnapshot().selectForOpen()).selected,
        profileForHome: buildCodexAccountProbeProfile,
      });
      // Same preflight as Electron: the lane adapter refuses an exhausted
      // ChatGPT plan from the quota this probe reads.
      return accountProbe.probe(canonical(accountHome), {
        executable,
        refresh: true,
        includeQuota: true,
      });
    },
    open: async (
      profile,
      resume,
      approvals,
      binaryPath,
      selection,
      secrets,
      options,
    ) => {
      if (profile.consumer !== 'lane' || profile.providerId !== providerId)
        throw new Error('Codex lane identity mismatch');
      return open(
        profile,
        resume,
        approvals,
        binaryPath,
        selection,
        secrets,
        options,
      );
    },
    openCatalog: async (binaryPath, selectedHome, selection) => {
      const accountHome = selectedHome ? canonical(selectedHome) : await home();
      const cwd = canonical(tmpdir());
      const current = selection ?? (await selectionSnapshot().selectForOpen());
      if (current.selected.path !== binaryPath)
        throw new Error(
          'Codex executable does not match the selected executable',
        );
      let options: CodexOpenOptions | undefined;
      let disabledUserMcpServers: string[] | undefined;
      if (providerId === 'codex-api') {
        await assertCodexApiExecutableSupported(
          current.selected,
          current.bundledFallback,
        );
        const discovery = await readCodexUserMcpServerNames(cwd, {
          codexHome: accountHome,
          includePtah: true,
        });
        if (!discovery.complete || discovery.names.includes('ptah'))
          throw new Error('codexApiConfigRejected');
        disabledUserMcpServers = discovery.names;
        try {
          const revision = apiCredentials.revision();
          const apiCredential =
            revision === undefined
              ? undefined
              : await apiCredentials.launch(revision);
          if (!apiCredential || apiCredential.revision !== revision)
            throw new Error();
          options = { apiCredential };
        } catch {
          throw new Error('codexApiKeyUnavailable');
        }
      }
      const profile = buildCodexExecutionProfile({
        session: {
          codexSandboxMode: codexLaneSandboxMode(
            container.resolve<IWorkspaceProvider>(
              PLATFORM_TOKENS.WORKSPACE_PROVIDER,
            ),
          ),
          contextId: randomUUID(),
          consumer: 'lane',
          normalizedHome: accountHome,
          providerId,
          workspaceId: cwd,
          cwd,
          model: undefined,
          permissionLevel: 'ask',
          lane: {
            suppressedTools: [],
            explicitFullAccess: false,
            disabledUserMcpServers,
          },
        },
        paths: paths(accountHome, cwd),
      });
      const decline: ApprovalSink = { request: async () => 'decline' };
      const credential = options?.apiCredential;
      const bound = credential
        ? Object.freeze({
            ...profile,
            admitChatDispatch: async (
              requestedHome: string,
              connection: string,
            ) =>
              requestedHome === profile.normalizedHome &&
              connection === providerId &&
              apiCredentials.isCurrent(credential),
          })
        : profile;
      return open(
        bound,
        undefined,
        decline,
        binaryPath,
        current,
        undefined,
        options,
      );
    },
    openFallback: async (
      profile,
      resume,
      approvals,
      binaryPath,
      method,
      selection,
      secrets,
      options,
    ) => {
      if (profile.consumer !== 'lane' || profile.providerId !== providerId)
        throw new Error('Codex lane identity mismatch');
      const snapshot = selectionSnapshot();
      const failed = selection?.selected;
      if (
        !failed ||
        failed.path !== binaryPath ||
        failed.source !== 'installed'
      )
        throw new Error('Codex installed executable is not active');
      const fallback = await snapshot.activateFallback(failed, method);
      const selectedFallback: CodexSelectionSnapshotPort = {
        selectForOpen: async () => ({ selected: fallback }),
        current: () => fallback,
        markUnsupported: (failed, method) =>
          snapshot.markUnsupported(failed, method),
        activateFallback: (selected, missingMethod) =>
          snapshot.activateFallback(selected, missingMethod),
      };
      return open(
        profile,
        resume,
        approvals,
        fallback.path,
        { selected: fallback },
        secrets,
        options,
        selectedFallback,
      );
    },
  });
  async function open(
    profile: Parameters<CodexLaneRuntimeProvider['open']>[0],
    resume: CodexThreadIdentity | undefined,
    approvals: ApprovalSink,
    binaryPath: string,
    selection: CodexSelection | undefined,
    secrets: CodexMcpSecrets = new Map(),
    options?: CodexOpenOptions,
    runtimeSnapshot: CodexSelectionSnapshotPort = selectionSnapshot(),
  ): Promise<CodexContext> {
    const openedSelection =
      selection ?? (await runtimeSnapshot.selectForOpen());
    if (openedSelection.selected.path !== binaryPath)
      throw new Error(
        'Codex executable does not match the selected executable',
      );
    const { normalizedHome, providerId } = profile;
    const api = providerId === 'codex-api';
    if (api)
      await assertCodexApiExecutableSupported(
        openedSelection.selected,
        openedSelection.bundledFallback,
      );
    const admitChatDispatch = api
      ? profile.admitChatDispatch
      : async (accountHome: string, connection: string) =>
          accountHome === normalizedHome &&
          connection === 'openai-codex' &&
          container
            .resolve<CodexHomeAuthService>(
              AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH,
            )
            .admit(accountHome, 'openai-codex');
    if (
      (api &&
        (!options?.apiCredential ||
          !apiCredentials.issuedHere(options.apiCredential))) ||
      (!api && options?.apiCredential) ||
      !admitChatDispatch ||
      !(await admitChatDispatch(normalizedHome, providerId).catch(
        (error: unknown) => {
          // A refusal of the host spawn gate is no answer about the account:
          // it reaches the caller as it is, and is not a missing sign-in.
          if (isCodexSpawnRefusal(error)) throw error;
          // degradation-audit: reported - a failed admission read is a refusal, reported by the thrown fixed message.
          return false;
        },
      ))
    )
      throw new Error(
        api
          ? 'codexApiKeyUnavailable'
          : 'Codex lane account unavailable. Sign in to Codex with ChatGPT before starting a lane.',
      );
    const guardedProfile = api
      ? profile
      : Object.freeze({ ...profile, admitChatDispatch });
    const boundSnapshot: CodexSelectionSnapshotPort = {
      selectForOpen: async () => openedSelection,
      current: () => openedSelection.selected,
      markUnsupported: (failed, method) =>
        runtimeSnapshot.markUnsupported(failed, method),
      activateFallback: (failed, method) =>
        runtimeSnapshot.activateFallback(failed, method),
    };
    if (container.isRegistered(CODEX_RUNTIME_TOKENS.Runtime, true))
      throw new Error('Codex runtime must be owned by a lane scope');
    const scope = container.createChildContainer();
    let registered = false;
    let disposed: Promise<void> | undefined;
    const dispose = (): Promise<void> =>
      (disposed ??= (async () => {
        try {
          if (registered)
            await scope
              .resolve<CodexRuntime>(CODEX_RUNTIME_TOKENS.Runtime)
              .close();
        } finally {
          try {
            if (registered)
              await scope
                .resolve<CodexAccountUsageClient | null>(
                  CodexAccountUsageClient,
                )
                ?.close();
          } finally {
            await scope.dispose();
          }
        }
      })());
    try {
      const workspace = container.resolve<IWorkspaceProvider>(
        PLATFORM_TOKENS.WORKSPACE_PROVIDER,
      );
      const ports: CodexRuntimeRegistrationPorts = {
        selectionSnapshot: boundSnapshot,
        store: getStore(),
        spawner: container.resolve<CodexRuntimeRegistrationPorts['spawner']>(
          SDK_TOKENS.SDK_PROCESS_SPAWNER,
        ),
        clock: {
          now: Date.now,
          setTimeout: (callback, delay) => {
            const timer = setTimeout(callback, delay);
            return { dispose: () => clearTimeout(timer) };
          },
        },
        logger: {
          debug: (message, data) => logger.debug(message, data),
          info: (message, data) => logger.info(message, data),
          warn: (message, data) => logger.warn(message, data),
          error: (message, data) => logger.error(message, data),
        },
        sink: approvals,
        requestUserInput: async (request, signal) => {
          await approvals.request({ ...request, toolName: undefined }, signal);
          return {};
        },
        usage: null,
        childBudget: {
          readSetting: (key, fallback) =>
            workspace.getConfiguration('ptah', key, fallback),
        },
      };
      registerCodexRuntime(scope, ports);
      registered = true;
      const context = await resolveCliCodexLaneRuntime(
        scope,
        input.platform,
      ).open(guardedProfile, resume, secrets, openedSelection, options);
      // The scope owner forwards lifecycle operations but omits the live billing read.
      return Object.assign(ownCodexContext(context, dispose), {
        readBillingMode: context.readBillingMode?.bind(context),
      });
    } catch (error) {
      try {
        await dispose();
      } catch (disposeError) {
        // degradation-audit: reported - preserve the original open failure after logging cleanup failure
        logger.error(
          'Failed to dispose Codex lane scope',
          disposeError instanceof Error
            ? disposeError
            : new Error(String(disposeError)),
        );
      }
      throw error;
    }
  }
  const writers = CodexAppServerLaneAdapter.createWriterRegistry();
  // One preflight per host, so its WRITE_DAC cache outlives each per-spawn adapter.
  const writeDac = new CodexLaneWriteDacPreflight(logger);
  const create = (providerId: CodexConnectionId) =>
    new CodexAppServerLaneAdapter(
      runtimeFor(providerId),
      profilesFor(providerId),
      identities,
      logger,
      binary,
      undefined,
      home,
      writers,
      writeDac,
      providerId,
      providerId === 'codex-api' ? apiCredentials : undefined,
    );
  const factory: CodexAdapterFactory = {
    create: () => create('openai-codex'),
    createApi: () => create('codex-api'),
  };
  container.register(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY, {
    useValue: factory,
  });
}
