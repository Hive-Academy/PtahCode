import type { CodexConnectionId } from '@ptah-extension/shared';
import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { DependencyContainer } from 'tsyringe';
import {
  createCodexThreadIdentityStore,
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
  CODEX_RUNTIME_TOKENS,
  CodexRuntime,
  assertCodexApiExecutableSupported,
  isCodexSpawnRefusal,
  buildCodexExecutionProfile,
  ownCodexContext,
  type ApprovalSink,
  type CodexContext,
  type CodexOpenOptions,
  type CodexExecutionProfileInput,
  type CodexMcpSecrets,
  type CodexSelection,
  type CodexSelectionSnapshotPort,
  type CodexRuntimeRegistrationPorts,
  type CodexThreadIdentity,
} from '@ptah-extension/codex-runtime';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  electronCodexAccountHome,
  electronCodexAccountProbe,
} from './codex-account-probe-composition';
import {
  createElectronCodexHomeAuth,
  createElectronCodexScopeFactory,
  resolveElectronCodexUsageRef,
} from './codex-runtime-composition';

export interface ElectronCodexLaneInput {
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly appPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: { readonly platform: string; readonly arch: string };
}

export function isElectronCodexLaneAdmitted(
  _input: Pick<ElectronCodexLaneInput, 'isPackaged' | 'platform'>,
): boolean {
  return true;
}

function canonical(path: string): string {
  if (!isAbsolute(path) || path.includes('\0'))
    throw new Error('Invalid Codex lane path');
  try {
    return realpathSync(path);
  } catch {
    // degradation-audit: optional-capability - a missing home is valid before login; the lexical absolute path remains its identity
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
    // degradation-audit: optional-capability - the profile builder receives an explicit missing path and refuses unsafe aliases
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

/** Register a lazy factory. Creating or selecting the adapter performs no I/O. */
export function registerElectronCodexLaneFactory(
  container: DependencyContainer,
  logger: Logger,
  input: ElectronCodexLaneInput,
): void {
  // Phase 2 only binds the factory. Resolve storage on first use after the
  // remaining host services have been composed.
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
  const selectionSnapshot = (): CodexSelectionSnapshotPort =>
    container.resolve<CodexSelectionSnapshotPort>(
      CODEX_RUNTIME_TOKENS.SelectionSnapshot,
    );
  // Phase 2 registers this factory before the workspace port exists. Cache its
  // instance on the first lane composition; read values from it on each use.
  let resolvedWorkspace: IWorkspaceProvider | undefined;
  const getWorkspace = (): IWorkspaceProvider =>
    (resolvedWorkspace ??= container.resolve<IWorkspaceProvider>(
      PLATFORM_TOKENS.WORKSPACE_PROVIDER,
    ));
  const home = async (): Promise<string> => {
    if (input.env['CODEX_HOME'] === '') throw new Error('Codex home is empty');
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
  const billingAuth = createElectronCodexHomeAuth(container);
  const profilesFor = (
    providerId: CodexConnectionId,
  ): CodexLaneProfileResolver => ({
    // The adapter passes the lane's selected physical home (`identity.normalizedHome` from `home()`),
    // so admission and usage use one home. A home that discovery did not list still resolves, and
    // the host then lists it for import (design note 2.3, Discoverability).
    usageRefForHome:
      providerId === 'openai-codex'
        ? (home) => resolveElectronCodexUsageRef(container, logger, home)
        : undefined,
    resolve: async (options, variant) => {
      const selectedHome = await home();
      const cwd = canonical(options.workingDirectory);
      const prior = options.resumeSessionId
        ? await identities.readByThreadId(options.resumeSessionId)
        : undefined;
      // The adapter validates the stored identity against this lane's provider before launch.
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
          codexSandboxMode: codexLaneSandboxMode(getWorkspace()),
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
  const runtimeFor = (
    providerId: CodexConnectionId,
  ): CodexLaneRuntimeProvider => ({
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
      const catalogCwd = canonical(tmpdir());
      const current = selection ?? (await selectionSnapshot().selectForOpen());
      if (current.selected.path !== binaryPath)
        throw new Error(
          'Codex executable does not match the selected executable',
        );
      let disabledUserMcpServers: string[] = [];
      if (providerId === 'codex-api') {
        const discovery = await readCodexUserMcpServerNames(catalogCwd, {
          codexHome: accountHome,
          includePtah: true,
        });
        // The lane builder reserves ptah for its own HTTP endpoint. A catalog
        // has no such endpoint and cannot disable a user server with that name.
        if (!discovery.complete || discovery.names.includes('ptah'))
          throw new Error('codexApiConfigRejected');
        disabledUserMcpServers = discovery.names;
      }
      const profile = buildCodexExecutionProfile({
        session: {
          codexSandboxMode: codexLaneSandboxMode(getWorkspace()),
          contextId: randomUUID(),
          consumer: 'lane',
          normalizedHome: accountHome,
          providerId,
          workspaceId: catalogCwd,
          cwd: catalogCwd,
          model: undefined,
          permissionLevel: 'ask',
          lane: {
            suppressedTools: [],
            explicitFullAccess: false,
            disabledUserMcpServers,
          },
        },
        paths: paths(accountHome, catalogCwd),
      });
      const decline: ApprovalSink = { request: async () => 'decline' };
      if (providerId === 'openai-codex')
        return open(profile, undefined, decline, binaryPath, current);
      const api = await billingAuth.prepareApi(accountHome, current);
      if (!api) throw new Error('codexApiKeyUnavailable');
      return open(
        Object.freeze({ ...profile, admitChatDispatch: api.admitChatDispatch }),
        undefined,
        decline,
        binaryPath,
        current,
        undefined,
        { apiCredential: api.apiCredential },
      );
    },
    probeAccount:
      providerId === 'codex-api'
        ? undefined
        : async (binaryPath, accountHome, selection) => {
            const executable = (
              selection ?? (await selectionSnapshot().selectForOpen())
            ).selected;
            if (executable.path !== binaryPath)
              throw new Error(
                'Codex executable does not match the selected executable',
              );
            return electronCodexAccountProbe(container, logger).probe(
              accountHome,
              {
                refresh: true,
                includeQuota: true,
                executable,
              },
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
    let guardedProfile = profile;
    if (providerId === 'codex-api') {
      await assertCodexApiExecutableSupported(
        openedSelection.selected,
        openedSelection.bundledFallback,
      );
      if (
        !options?.apiCredential ||
        !profile.admitChatDispatch ||
        !(await billingAuth.apiCredentials.isCurrent(options.apiCredential))
      )
        throw new Error('codexApiKeyUnavailable');
    } else {
      const admitChatDispatch = async (
        accountHome: string,
        connection: string,
      ) =>
        accountHome === normalizedHome &&
        connection === providerId &&
        billingAuth.admit(accountHome, connection);
      // degradation-audit: reported - a failed admission read is a refusal, reported by the thrown fixed message.
      if (
        options?.apiCredential ||
        !(await admitChatDispatch(normalizedHome, providerId).catch(
          (error: unknown) => {
            // A refusal of the host spawn gate is no answer about the account:
            // it reaches the caller as it is, and is not a missing sign-in.
            if (isCodexSpawnRefusal(error)) throw error;
            return false;
          },
        ))
      )
        throw new Error(
          'Codex lane account unavailable. Sign in to Codex with ChatGPT before starting a lane.',
        );
      guardedProfile = Object.freeze({ ...profile, admitChatDispatch });
    }
    const boundSnapshot: CodexSelectionSnapshotPort = {
      selectForOpen: async () => openedSelection,
      current: () => openedSelection.selected,
      markUnsupported: (failed, method) =>
        runtimeSnapshot.markUnsupported(failed, method),
      activateFallback: (failed, method) =>
        runtimeSnapshot.activateFallback(failed, method),
    };
    const ports: Omit<CodexRuntimeRegistrationPorts, 'sink'> = {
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
        debug: (message, metadata) => logger.debug(message, metadata),
        info: (message, metadata) => logger.info(message, metadata),
        warn: (message, metadata) => logger.warn(message, metadata),
        error: (message, metadata) => logger.error(message, metadata),
      },
      usage: null,
      requestUserInput: async (request, signal) => {
        await approvals.request(request, signal);
        return {};
      },
    };
    const scope = createElectronCodexScopeFactory(
      {
        ...input,
        parent: container,
        ports,
      },
      'lane',
    )(approvals);
    try {
      const context = await resolveElectronCodexLaneRuntime(
        scope.container,
        input,
      ).open(guardedProfile, resume, secrets, openedSelection, options);
      // The scope owner forwards lifecycle operations but omits the live billing read.
      return Object.assign(ownCodexContext(context, scope.dispose), {
        readBillingMode: context.readBillingMode?.bind(context),
      });
    } catch (error) {
      await scope.dispose();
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
      providerId === 'codex-api'
        ? undefined
        : {
            check: async (selectedHome) => {
              try {
                const result = await electronCodexAccountProbe(
                  container,
                  logger,
                ).probe(canonical(selectedHome ?? electronCodexAccountHome()));
                if (result.status === 'signed-in')
                  return result.account?.type === 'chatgpt'
                    ? 'fresh'
                    : 'missing';
                if (result.status === 'signed-out') return 'missing';
                // The host gate refused the probe: keep the refusal for the
                // adapter instead of calling the account unreadable.
                if (result.status === 'unavailable' && result.refusal)
                  throw result.refusal;
                return 'unreadable';
              } catch (error: unknown) {
                // degradation-audit: reported - a probe that cannot run is an unknown sign-in, not a missing install.
                if (isCodexSpawnRefusal(error)) throw error;
                logger.warn(
                  '[CodexLaneComposition] Codex account probe failed',
                  {
                    errorClass:
                      error instanceof Error
                        ? error.constructor.name
                        : typeof error,
                  },
                );
                return 'unreadable';
              }
            },
          },
      home,
      writers,
      writeDac,
      providerId,
      providerId === 'codex-api' ? billingAuth.apiCredentials : undefined,
    );
  const factory: CodexAdapterFactory = {
    create: () => create('openai-codex'),
    createApi: () => create('codex-api'),
  };
  container.register(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY, {
    useValue: factory,
  });
  prewarmCodexLaneWriteDac(container, writeDac, input);
}

/**
 * Probe each open workspace folder in the background on Windows, so the first
 * Codex lane there reads a cached WRITE_DAC result. Electron restores its
 * workspace after DI, so folder changes are probed as well.
 */
function prewarmCodexLaneWriteDac(
  container: DependencyContainer,
  preflight: Pick<CodexLaneWriteDacPreflight, 'prewarm'>,
  input: Pick<ElectronCodexLaneInput, 'platform'>,
): void {
  if (
    input.platform.platform !== 'win32' ||
    !container.isRegistered(PLATFORM_TOKENS.WORKSPACE_PROVIDER, true)
  )
    return;
  const workspace = container.resolve<IWorkspaceProvider>(
    PLATFORM_TOKENS.WORKSPACE_PROVIDER,
  );
  const warm = (): void => {
    const mode = codexLaneSandboxMode(workspace);
    if (mode === 'read-only' || mode === 'danger-full-access') return;
    for (const folder of workspace.getWorkspaceFolders()) {
      if (isAbsolute(folder) && !folder.includes('\0'))
        preflight.prewarm(canonical(folder));
    }
  };
  warm();
  workspace.onDidChangeWorkspaceFolders(warm);
}

export function resolveElectronCodexLaneRuntime(
  scope: DependencyContainer,
  _input: Pick<ElectronCodexLaneInput, 'isPackaged' | 'platform'>,
): CodexRuntime {
  return scope.resolve<CodexRuntime>(CODEX_RUNTIME_TOKENS.Runtime);
}
