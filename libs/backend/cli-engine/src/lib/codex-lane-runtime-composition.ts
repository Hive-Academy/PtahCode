import {
  AUTH_PROVIDERS_TOKENS,
  CodexAccountRefService,
  type CodexHomeAuthService,
} from '@ptah-extension/auth-providers';
import {
  isCodexConnectionId,
  type CodexConnectionId,
} from '@ptah-extension/shared';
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
  type CodexAdapterFactory,
  type CodexLaneBinaryProbe,
  type CodexLaneIdentityStore,
  type CodexLaneProfileResolver,
  type CodexLaneRuntimeProvider,
} from '@ptah-extension/cli-agent-runtime';
import {
  buildCodexAccountProbeProfile,
  CODEX_RUNTIME_TOKENS,
  CodexAccountProbe,
  CodexAccountUsageClient,
  CodexSelectionSnapshot,
  createNodeCodexExecutableProbes,
  CodexRuntime,
  buildCodexExecutionProfile,
  ownCodexContext,
  registerCodexRuntime,
  type ApprovalSink,
  type CodexContext,
  type CodexExecutionProfile,
  type CodexExecutionProfileInput,
  type CodexMcpSecrets,
  type CodexSelection,
  type CodexSelectionSnapshotPort,
  type CodexRuntimeRegistrationPorts,
  type CodexThreadIdentity,
} from '@ptah-extension/codex-runtime';
import type { Logger } from '@ptah-extension/vscode-core';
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
  const billingAuth = {
    admit: (accountHome: string, providerId: CodexConnectionId) =>
      container
        .resolve<CodexHomeAuthService>(
          AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH,
        )
        .admit(accountHome, providerId),
  };
  async function confirmedConnection(
    accountHome: string,
    binaryPath?: string,
    selection?: CodexSelection,
  ): Promise<CodexConnectionId> {
    try {
      const current = selection ?? (await selectionSnapshot().selectForOpen());
      const result = await runtime.probeAccount?.(
        binaryPath ?? current.selected.path,
        accountHome,
        current,
      );
      if (result?.status === 'signed-in') {
        if (result.account?.type === 'chatgpt') return 'openai-codex';
        if (result.account?.type === 'apiKey') return 'codex-api';
      }
    } catch {
      // degradation-audit: reported - native probe diagnostics stay private.
    }
    throw new Error('Codex lane account unavailable.');
  }
  const profiles: CodexLaneProfileResolver = {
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
      const providerId = await confirmedConnection(selectedHome);
      if (prior && prior.providerId !== providerId)
        throw new Error('Codex lane account unavailable.');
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
  };
  const binary: CodexLaneBinaryProbe = {
    resolve: async (explicitPath) => {
      const selection = await selectionSnapshot().selectForOpen();
      const selected = selection.selected;
      if (explicitPath && canonical(explicitPath) !== selected.path)
        throw new Error(
          'Codex executable does not match the selected executable',
        );
      return { ...selected, selection };
    },
  };
  let accountProbe: CodexAccountProbe | undefined;
  const runtime: CodexLaneRuntimeProvider = {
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
    ) => {
      if (profile.consumer !== 'lane')
        throw new Error('Codex lane consumer required');
      return open(profile, resume, approvals, binaryPath, selection, secrets);
    },
    openCatalog: async (binaryPath, selectedHome, selection) => {
      const accountHome = selectedHome ? canonical(selectedHome) : await home();
      const cwd = canonical(tmpdir());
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
          providerId: await confirmedConnection(
            accountHome,
            binaryPath,
            selection,
          ),
          workspaceId: cwd,
          cwd,
          model: undefined,
          permissionLevel: 'ask',
          lane: { suppressedTools: [], explicitFullAccess: false },
        },
        paths: paths(accountHome, cwd),
      });
      const decline: ApprovalSink = { request: async () => 'decline' };
      return open(profile, undefined, decline, binaryPath, selection);
    },
    openFallback: async (
      profile,
      resume,
      approvals,
      binaryPath,
      method,
      selection,
      secrets,
    ) => {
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
        selectedFallback,
      );
    },
  };
  async function open(
    profile: CodexExecutionProfile,
    resume: CodexThreadIdentity | undefined,
    approvals: ApprovalSink,
    binaryPath: string,
    selection: CodexSelection | undefined,
    secrets: CodexMcpSecrets = new Map(),
    runtimeSnapshot: CodexSelectionSnapshotPort = selectionSnapshot(),
  ): Promise<CodexContext> {
    const openedSelection =
      selection ?? (await runtimeSnapshot.selectForOpen());
    if (openedSelection.selected.path !== binaryPath)
      throw new Error(
        'Codex executable does not match the selected executable',
      );
    const { normalizedHome, providerId } = profile;
    // RuntimeContext reads the live child's account before calling this hook
    // for thread open, turns, steering and compaction. admit re-probes the home.
    const admitChatDispatch = async (accountHome: string, connection: string) =>
      accountHome === normalizedHome &&
      connection === providerId &&
      isCodexConnectionId(connection) &&
      billingAuth.admit(accountHome, connection);
    // degradation-audit: reported - Lane admission rejects with a fixed account error to keep home paths private.
    if (
      !(await admitChatDispatch(normalizedHome, providerId).catch(() => false))
    )
      throw new Error('Codex lane account unavailable.');
    const guardedProfile = Object.freeze({ ...profile, admitChatDispatch });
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
      ).open(guardedProfile, resume, secrets);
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
  const factory: CodexAdapterFactory = {
    create: () =>
      new CodexAppServerLaneAdapter(
        runtime,
        profiles,
        identities,
        logger,
        binary,
        undefined,
        home,
        writers,
        writeDac,
      ),
  };
  container.register(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY, {
    useValue: factory,
  });
}
