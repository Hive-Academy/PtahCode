/**
 * Electron DI — Phase 2: Library registrations.
 *
 * Registers (in order):
 *   - Phase 2.1: workspace-intelligence
 *   - Phase 2.2: agent-sdk + TOKENS.AGENT_ADAPTER factory
 *   - Phase 2.2.5: WEBVIEW_MESSAGE_HANDLER / WEBVIEW_HTML_GENERATOR stubs
 *   - Phase 2.3: agent-generation
 *   - Phase 2.3.5: SETUP_WIZARD_SERVICE override (ElectronSetupWizardService)
 *   - Phase 2.5: llm-abstraction
 */

import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import { resolve, join } from 'node:path';
import { resolveReviewRootsForPath } from '../services/review/resolve-review-roots-for-path';
import {
  electronCodexUsageRoots,
  registerElectronCodexLaunchedHomes,
} from './codex-usage-roots';
import { registerElectronCodexAccountProbe } from './codex-account-probe-composition';
import { registerElectronCodexReadinessAndLogin } from './codex-login-composition';
import { registerElectronCliSetup } from './cli-setup-composition';
import { registerElectronGithubSetup } from './github-setup-composition';
import { registerTaskEndHookComposition } from './task-end-hook-composition';
import { composeKnowledgeForBoot } from './knowledge-composition';
import { registerElectronDiagnosticsWorker } from './ts-diagnostics-worker-composition';
import { registerElectronTreeSitterWorker } from './tree-sitter-worker-composition';

import {
  TOKENS,
  hangBreadcrumbs,
  type Logger,
  type WorkspaceAwareStateStorage,
} from '@ptah-extension/vscode-core';
import {
  PLATFORM_TOKENS,
  resolvePtahHomeDir,
  type IFileSystemProvider,
  type ContentDownloadService,
  type IProcessSpawner,
  type IWorkspaceProvider,
  type ISecretStorage,
} from '@ptah-extension/platform-core';
import {
  registerReviewCore,
  findRepositoryWorkspaceFolder,
  REVIEW_CORE_TOKENS,
  REVIEW_CONTEXT_TOKENS,
  REVIEW_LANE_TOKENS,
  ReviewWorktreeService,
  ReviewPolicyService,
  ReviewStatusCoordinatorService,
  type IReviewSettingsStore,
  type ReviewOrchestratorService,
  type ReviewStageEnvironment,
} from '@ptah-extension/review-core';
import {
  registerReviewGithubServices,
  REVIEW_GITHUB_TOKENS,
  REVIEW_GITHUB_TOKEN_KEY,
  type ReviewPublicationGuard,
} from '@ptah-extension/review-github';
import type { IGitHubReviewPort } from '@ptah-extension/review-contracts';
import { ReviewSecretPresence } from '../services/review/review-secret-presence';
import { ElectronReviewEnvironment } from '../services/review/electron-review-environment';
import { ReviewCommandRunner } from '../services/review/review-command-runner';
import {
  ReviewLaneGateway,
  type ReviewPtahCliRegistry,
} from '../services/review/review-lane-gateway';
import { ReviewFiles } from '../services/review/review-files';
import { ReviewLaneFiles } from '../services/review/review-lane-files';
import {
  REVIEW_SYNC_TOKENS,
  ReviewSyncScheduleService,
  type ReviewSyncHooks,
} from '../services/review/review-sync-schedule.service';
import {
  ElectronEditorLauncher,
  resolveElectronWindowsJobBinaryPath,
  createAgentModelSettingsGetter,
} from '@ptah-extension/platform-electron';
import {
  SessionId,
  type IAgentAdapter,
  type ScheduledModelCapPort,
} from '@ptah-extension/shared';
import {
  registerWorkspaceIntelligenceServices,
  registerTypeScriptDiagnosticsProvider,
} from '@ptah-extension/workspace-intelligence';
import {
  TreeSitterCodeOutliner,
  mcpAttachmentObserver,
} from '@ptah-extension/vscode-lm-tools';
import {
  registerSdkServices,
  wireAgentAdapterAliases,
  SDK_TOKENS,
  type SdkCliAgentOwnerLookup,
  type SdkSessionLivenessLookup,
  HARNESS_PREFLIGHT_TOKEN,
  type PluginLoaderService,
  type CodexChatAdapter,
  type ProviderSessionChatAdapter,
  type SessionLifecycleManager,
} from '@ptah-extension/agent-sdk';
import {
  registerHarnessSyncServices,
  createPluginConfigSourceResolver,
  HARNESS_SYNC_TOKENS,
  type IHarnessSourceResolver,
  SkillSyncGate,
  ManagedManifestStore,
  createOrchestrationPhaseSources,
  resolveHarnessWorkspaceRoot,
  type HarnessPluginConfigReader,
} from '@ptah-extension/harness-sync';
import {
  registerAuthProvidersServices,
  registerCuratorAuthServices,
} from '@ptah-extension/auth-providers';
import {
  registerUsageAnalytics,
  RepositoryIdentityBackfillService,
  USAGE_ANALYTICS_TOKENS,
  USAGE_RECONCILIATION_TOKENS,
  REPOSITORY_IDENTITY_BACKFILL_TOKENS,
  type ReconciliationSources,
  type UsageLedgerChangedSink,
  type UsageRepositoryIdentityResolver,
} from '@ptah-extension/usage-analytics';
import { ClaudeUsageSourceRegistry } from '@ptah-extension/agent-sdk';
import { listCodexFiles } from '@ptah-extension/cli-agent-runtime';
import {
  AUTH_PROVIDERS_TOKENS,
  type ClaudeUsageProfileRoots,
} from '@ptah-extension/auth-providers-tokens';
import {
  RepositoryIdentityResolver,
  ReadOnlyGit,
  TASK_END_TOKENS,
  type GitReadRunner,
} from '@ptah-extension/task-end-hook';
import {
  createLiveChatSessionResolver,
  toClaudeLiveChatSession,
} from './live-chat-session-resolver';
import { listClaudeProjectFiles } from './claude-project-discovery';
import {
  registerCliAgentRuntimeServices,
  CLI_AGENT_RUNTIME_TOKENS,
  type IAgentSpawnTrustedRoots,
  createContainerHarnessCliDetector,
  AgentProcessManager,
  AgentSpawnEnvironment,
  CliDetectionService,
  LaneLimitLookupService,
} from '@ptah-extension/cli-agent-runtime';
import {
  LANE_ROUTING_TOKENS,
  PhaseDefinitionFileReader,
  registerLaneRoutingServices,
  type LaneModelListing,
} from '@ptah-extension/lane-routing';
import {
  LANE_OUTCOME_TOKENS,
  registerLaneOutcomeServices,
} from '@ptah-extension/lane-outcomes';
import { bindRoutingBypassPorts } from './routing-bypass-composition';
import {
  registerAgentGenerationServices,
  AGENT_GENERATION_TOKENS,
} from '@ptah-extension/agent-generation';
import {
  registerUserLayerCompositionServices,
  USER_LAYER_COMPOSITION_TOKENS,
  type UserLayerMirrorService,
} from '@ptah-extension/user-layer-composition';
import {
  registerPersistenceSqliteServices,
  PERSISTENCE_TOKENS,
  resolvePtahDbPath,
  resolveVecPackageName,
  resolveVecBinaryName,
  type SlowStatementSink,
  type SqliteConnectionService,
  type IEmbedder,
  type SqliteVecPathResolver,
  type VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import * as fs from 'node:fs';
import { app } from 'electron';
import {
  registerMemoryCuratorServices,
  isMemoryOwnershipComplete,
  registerUnavailableMemoryOwnership,
  MEMORY_TOKENS,
  SearchWorkerClient,
} from '@ptah-extension/memory-curator';
import { ElectronSearchWorkerFactory } from '../services/platform/electron-search-worker-factory';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  registerSkillSynthesisServices,
  SKILL_FILE_WRITER_TOKEN,
  type SkillFileWriterPort,
  SKILL_REPROPAGATION_TOKEN,
} from '@ptah-extension/skill-synthesis';
import {
  registerTaskSpecsServices,
  startTaskSpecsIndex,
} from '@ptah-extension/task-specs';
import {
  registerSessionOrganizationServices,
  startSessionOrganization,
} from '@ptah-extension/session-organization';
import { registerOutputStyleServices } from '@ptah-extension/output-styles';
import { registerPluginMarketplaceServices } from '@ptah-extension/plugin-marketplace';
import {
  CRON_TOKENS,
  registerCronSchedulerServices,
  type IHandlerRegistry,
  type IJobStore,
} from '@ptah-extension/cron-scheduler';
import {
  registerMessagingGatewayServices,
  GATEWAY_TOKENS,
  type ISessionActivityProbe,
} from '@ptah-extension/messaging-gateway';
import {
  registerVoiceProviderServices,
  VOICE_TOKENS,
} from '@ptah-extension/voice-providers';
import { VOICE_CONTRACT_TOKENS } from '@ptah-extension/voice-contracts';
import { registerGatewayChatBridge } from '@ptah-extension/gateway-chat-bridge';
import { ElectronSafeStorageVault } from '../services/platform/electron-safe-storage-vault';
import { ElectronVoiceWorkerFactory } from '../services/platform/electron-voice-worker-factory';
import { ElectronEmbedderWorkerFactory } from '../services/platform/electron-embedder-worker-factory';
import { ElectronIntegrityWorkerFactory } from '../services/platform/electron-integrity-worker-factory';
import {
  ElectronWalCheckpointWorkerFactory,
  WAL_CHECKPOINT_WORKER_FILE,
} from '../services/platform/electron-wal-checkpoint-worker-factory';
import {
  ElectronUsageImportWorkerFactory,
  USAGE_IMPORT_WORKER_FILE,
} from '../services/platform/electron-usage-import-worker-factory';
import {
  createUsageImportWorkerClient,
  USAGE_IMPORT_WORKER_CLIENT,
} from '../usage-import/usage-import-worker-client';
import { UsageLedgerChangeNotifier } from '../usage-import/usage-ledger-change-notifier';
import { MetadataGatewaySessionLister } from '../services/gateway/metadata-gateway-session-lister';
import { ElectronSetupWizardService } from '../services/electron-setup-wizard.service';
import { ElectronSkillRepropagation } from '../activation/skill-repropagation';
import { createUserLayerRefresher } from '../activation/plugin-activation';
import { registerClaudeNamedAccountBindings } from './claude-named-account-bindings';
import { createCustomAcpBackgroundUse } from './custom-acp-composition';
import {
  SETTINGS_TOKENS,
  type CustomAcpAgentStore,
} from '@ptah-extension/settings-core';
import { registerElectronCodexLaneFactory } from './codex-lane-composition';

/**
 * Directory of the running main bundle, where the worker `.mjs` files sit.
 * `__dirname` is absent when the bundle runs as ESM without the CJS banner,
 * so it falls back to `~/.ptah`.
 */
function resolveBundleDir(): string {
  return (
    (globalThis as unknown as { __dirname?: string }).__dirname ??
    path.join(os.homedir(), '.ptah')
  );
}

/** `fs.promises.realpath`, or a rejection as soon as `signal` aborts; a late result is dropped. */
function realpathUntilAborted(
  folder: string,
  signal: AbortSignal,
): Promise<string> {
  return new Promise<string>((resolvePath, reject) => {
    const onAbort = (): void =>
      reject(new Error('Review usage folder lookup aborted'));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    void fs.promises
      .realpath(folder)
      .then(resolvePath, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * `harness.preflightTimeoutMs` — how long a session start may wait for the
 * harness check. `undefined` (unset, unreadable, or non-positive) means "use
 * the lib default", which is deliberately NOT restated as a literal here: two
 * hosts disagreeing about the default is exactly the drift a single default in
 * `harness-sync` exists to prevent.
 *
 * Section `'ptah'` with a DOTTED key: `FILE_BASED_SETTINGS_KEYS` routes only
 * that section to `~/.ptah/settings.json` (TASK_2026_278 Batch 4).
 */
function readPreflightTimeoutMs(
  container: DependencyContainer,
): number | undefined {
  try {
    const workspace = container.resolve<IWorkspaceProvider>(
      PLATFORM_TOKENS.WORKSPACE_PROVIDER,
    );
    const value = workspace.getConfiguration<number>(
      'ptah',
      'harness.preflightTimeoutMs',
    );
    return typeof value === 'number' && value > 0 ? value : undefined;
  } catch {
    // degradation-audit: optional-capability - the preflight timeout setting
    // is optional; undefined means "use the harness-sync default", identical to
    // `harness.preflightTimeoutMs` simply being unset.
    return undefined;
  }
}

/**
 * `harness.manageGitignore`, or `undefined` to take the lib default (on).
 * The default lives in `harness-sync`; answering `true` here would be a second
 * copy of it.
 */
function readManageGitignore(
  container: DependencyContainer,
): boolean | undefined {
  try {
    const workspace = container.resolve<IWorkspaceProvider>(
      PLATFORM_TOKENS.WORKSPACE_PROVIDER,
    );
    const value = workspace.getConfiguration<boolean>(
      'ptah',
      'harness.manageGitignore',
    );
    return typeof value === 'boolean' ? value : undefined;
  } catch {
    // degradation-audit: optional-capability - the manage-gitignore setting
    // is optional; undefined means "use the harness-sync default" (on),
    // identical to `harness.manageGitignore` simply being unset.
    return undefined;
  }
}

/**
 * Phase 2: Register library services in the order required by inter-library deps.
 *
 * Prerequisites: Phase 1 shims (FILE_SYSTEM_MANAGER, CONFIG_MANAGER,
 * EXTENSION_CONTEXT) must already be registered — workspace-intelligence,
 * agent-sdk, and llm-abstraction resolve them at registration time.
 */
export function registerPhase2Libraries(
  container: DependencyContainer,
  logger: Logger,
): void {
  container.register(PLATFORM_TOKENS.LIVE_CHAT_SESSION_RESOLVER, {
    useValue: createLiveChatSessionResolver([
      (callerId) =>
        container
          .resolve<SessionLifecycleManager>(
            SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER,
          )
          .findMatches(callerId)
          .map(toClaudeLiveChatSession),
      (callerId) =>
        container
          .resolve<CodexChatAdapter | null>(SDK_TOKENS.CODEX_CHAT_ADAPTER)
          ?.findLiveChatSessions(callerId) ?? [],
      (callerId) =>
        container
          .resolve<ProviderSessionChatAdapter | null>(
            SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER,
          )
          ?.findLiveChatSessions(callerId) ?? [],
    ]),
  });
  // Before workspace-intelligence: its registration resolves the parser,
  // which reads the optional worker factory once, at construction.
  registerElectronTreeSitterWorker(container, logger);
  registerElectronDiagnosticsWorker(container, logger, resolveBundleDir());
  registerWorkspaceIntelligenceServices(container, logger);
  // Override the Phase 0 diagnostics stub with the real TypeScript compiler
  // provider. Must come AFTER workspace-intelligence so IFileSystemProvider is
  // registered. PtahAPIBuilder resolves DIAGNOSTICS_PROVIDER in Phase 4 (later).
  //
  // The getter attaches the opt-in `go vet` checker (TASK_2026_559 Batch 37b1d,
  // O2 §2 "DI timing"). It is lazy because `registerSdkServices`, which owns
  // SDK_PROCESS_SPAWNER, runs a few lines below; the checker reads it at its
  // first run. Consent stays off until the user grants it per workspace
  // (`diagnostics:go-vet-consent-set`, served because this host's profile
  // enables `goVetDiagnostics`), so nothing is spawned before that.
  registerTypeScriptDiagnosticsProvider(container, logger, {
    getProcessSpawner: () =>
      container.resolve<IProcessSpawner>(SDK_TOKENS.SDK_PROCESS_SPAWNER),
  });
  // Install the Electron executable selection before auth providers register their fallback.
  registerElectronCodexAccountProbe(container, logger);
  registerAuthProvidersServices(container, logger);
  // The shared registration also binds the in-process reconciliation service
  // for the CLI benchmark host. Electron never resolves it, so its collector
  // and cursor-store tokens are not bound here; SOURCES is, because the
  // import start reads the provider roots from it for the worker's init.
  registerUsageAnalytics(container);
  // One launched-home set on the host container, shared by chat, lanes and the import listing.
  registerElectronCodexLaunchedHomes(container);
  container.register<ReconciliationSources>(
    USAGE_RECONCILIATION_TOKENS.SOURCES,
    {
      useFactory: (c) => ({
        listClaudeRoots: () =>
          new ClaudeUsageSourceRegistry(
            c.resolve<ClaudeUsageProfileRoots>(
              AUTH_PROVIDERS_TOKENS.SDK_CLAUDE_USAGE_PROFILE_ROOTS,
            ),
          ).listRoots(),
        // The service owns resolution, containment and coverage; launched homes join the listing.
        listCodexRoots: () => electronCodexUsageRoots(c),
        listClaudeFiles: listClaudeProjectFiles,
        listCodexFiles,
        realpath: (file) =>
          c
            .resolve<IFileSystemProvider>(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
            .realpath(file),
      }),
    },
  );
  // The import runs in its own utility process (TASK_2026_2254_b94b keeps
  // transcript scans off main). Trigger, refresh and health resolve to the
  // worker client; `startUsageImportAfterMigrations` forks it after boot.
  const usageImportWorkerPath = path.join(
    resolveBundleDir(),
    USAGE_IMPORT_WORKER_FILE,
  );
  // One notifier pushes `usage:ledgerChanged` for import passes and for the
  // usage summary's background Codex read (the summary injects it optionally).
  container.register<UsageLedgerChangedSink>(
    USAGE_ANALYTICS_TOKENS.LEDGER_CHANGED_SINK,
    {
      useFactory: instanceCachingFactory(
        () => new UsageLedgerChangeNotifier(container, logger),
      ),
    },
  );
  container.register(USAGE_IMPORT_WORKER_CLIENT, {
    useFactory: instanceCachingFactory((c) =>
      createUsageImportWorkerClient(
        container,
        new ElectronUsageImportWorkerFactory(usageImportWorkerPath),
        logger,
        c.resolve<UsageLedgerChangedSink>(
          USAGE_ANALYTICS_TOKENS.LEDGER_CHANGED_SINK,
        ),
      ),
    ),
  });
  container.register(PLATFORM_TOKENS.USAGE_RECONCILIATION_TRIGGER, {
    useToken: USAGE_IMPORT_WORKER_CLIENT,
  });
  container.register(USAGE_RECONCILIATION_TOKENS.REFRESH, {
    useToken: USAGE_IMPORT_WORKER_CLIENT,
  });
  container.register(USAGE_RECONCILIATION_TOKENS.IMPORT_HEALTH, {
    useToken: USAGE_IMPORT_WORKER_CLIENT,
  });
  container.registerSingleton(RepositoryIdentityBackfillService);
  // MUST precede registerSdkServices: PluginLoaderService injects the external
  // consent store as its allowlist source. Its late `initialize()` runs from
  // plugin activation, next to `pluginLoader.initialize()`.
  registerPluginMarketplaceServices(container, logger);
  // Code outliner for the tool-output capper: must be bound BEFORE
  // registerSdkServices' capper is first resolved (it looks the token up then).
  // The parser is resolved lazily; workspace-intelligence registered it above.
  container.register(SDK_TOKENS.SDK_CODE_OUTLINER, {
    useFactory: (c) =>
      new TreeSitterCodeOutliner(c.resolve(TOKENS.TREE_SITTER_PARSER_SERVICE)),
  });
  // MUST precede registerSdkServices: the session metadata store injects it. The
  // settings store behind it is registered later, so it is looked up per call.
  container.register(SDK_TOKENS.CUSTOM_ACP_BACKGROUND_USE, {
    useValue: createCustomAcpBackgroundUse(() =>
      container.isRegistered(SETTINGS_TOKENS.CUSTOM_ACP_AGENT_STORE, true)
        ? container.resolve<CustomAcpAgentStore>(
            SETTINGS_TOKENS.CUSTOM_ACP_AGENT_STORE,
          )
        : undefined,
    ),
  });
  registerSdkServices(container, logger, {
    // Unpackaged builds only (`npm run dev`); packaged apps ignore PTAH_DEV_* overrides.
    devHost: !app.isPackaged,
    windowsJobs: {
      assigner: container.resolve(PLATFORM_TOKENS.WINDOWS_JOB_ASSIGNER),
      binaryPath: resolveElectronWindowsJobBinaryPath({
        appPath: app.getAppPath(),
      }),
      setting: () =>
        container
          .resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
          .getConfiguration<boolean>(
            'ptah',
            'agentOrchestration.windowsJobs',
          ) === true,
    },
  });
  registerElectronCodexReadinessAndLogin(container, logger);
  // Guided CLI install and sign-in (TASK_2026_2421), behind `cliSetup`.
  registerElectronCliSetup(container, logger);
  registerElectronGithubSetup(container, logger);
  container.register(PLATFORM_TOKENS.EDITOR_LAUNCHER, {
    useValue: new ElectronEditorLauncher(
      container.resolve<IProcessSpawner>(SDK_TOKENS.SDK_PROCESS_SPAWNER),
    ),
  });
  // harness-sync AFTER registerSdkServices so the plugin loader token exists.
  // The resolver lambda is lazy anyway — the loader is only usable after
  // `initialize()` runs in plugin activation, long after this phase.
  //
  // Every target, in every host — the lib's own default. A workspace is
  // populated for the tools the USER has, not for the one running Ptah, and
  // undetected CLIs are skipped at reconcile time. The detector is likewise the
  // lib's, and lazy, because `registerCliAgentRuntimeServices` (which owns
  // `CLI_DETECTION_SERVICE`) runs a few lines further down.
  registerHarnessSyncServices(container, logger, {
    cliDetector: createContainerHarnessCliDetector(container),
    sourceResolver: createPluginConfigSourceResolver(
      (): HarnessPluginConfigReader | null => {
        if (!container.isRegistered(SDK_TOKENS.SDK_PLUGIN_LOADER)) return null;
        const loader = container.resolve<PluginLoaderService>(
          SDK_TOKENS.SDK_PLUGIN_LOADER,
        );
        // Every wrapper forwards `workspaceRoot`. Electron is the ONE host that
        // can have two folders open at once, so it is the one host where the
        // active workspace and the root being reconciled are routinely different
        // — dropping the argument here is how folder B's overlay was written into
        // folder A and reaped again on the way back (TASK_2026_346).
        return {
          resolveCurrentPluginPaths: (workspaceRoot) =>
            loader.resolveCurrentPluginPaths(workspaceRoot),
          getDisabledSkillIds: (workspaceRoot) =>
            loader.getDisabledSkillIds(workspaceRoot),
          getWorkspacePluginConfig: (workspaceRoot) =>
            loader.getWorkspacePluginConfig(workspaceRoot),
          // The layered (global + workspace) policy, which the source resolver
          // reads INSTEAD of the three members above whenever it is present
          // (TASK_2026_560).
          getEffectivePluginConfig: (workspaceRoot) =>
            loader.getEffectivePluginConfig(workspaceRoot),
        };
      },
      undefined,
      createAgentModelSettingsGetter(container),
    ),
    // Batch 3. `HarnessPropagationService` runs this before each reconcile, so
    // a trigger that changed an upstream source is visible in `~/.ptah/user`
    // before the reconciler reads it. Lazy by construction — the mirror service
    // is registered by `registerAgentGenerationServices`, which runs below.
    userLayerRefresher: createUserLayerRefresher(container),
    gitignore: { readManageGitignore: () => readManageGitignore(container) },
    preflight: {
      readTimeoutMs: () => readPreflightTimeoutMs(container),
      contentGate: {
        awaitContentReady: (timeoutMs) =>
          container
            .resolve<ContentDownloadService>(PLATFORM_TOKENS.CONTENT_DOWNLOAD)
            .awaitContentReady(timeoutMs),
      },
    },
  });
  // The one line that lets a session path reach the reconciler without
  // `agent-sdk` importing `harness-sync`. See
  // `agent-sdk/src/lib/harness/harness-preflight.port.ts`.
  container.register(HARNESS_PREFLIGHT_TOKEN, {
    useToken: HARNESS_SYNC_TOKENS.PREFLIGHT,
  });
  registerCuratorAuthServices(container, logger);
  // Before phase 3 registerVsCodeLmToolsServices and wire-runtime
  // registerRpcSurface. AgentRpcHandlers injects DECISION_MODEL_CONFIG.
  container.register(LANE_ROUTING_TOKENS.PHASE_DEFINITION_READER, {
    useFactory: (c) => {
      const userSkillsRoot = join(resolvePtahHomeDir(), 'user', 'skills');
      const pluginsRoot = c
        .resolve<ContentDownloadService>(PLATFORM_TOKENS.CONTENT_DOWNLOAD)
        .getPluginsPath();
      const workspaceRoot = () =>
        resolveHarnessWorkspaceRoot(
          c
            .resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
            .getWorkspaceRoot() ?? process.cwd(),
        );
      const sources = createOrchestrationPhaseSources({
        resolveWorkspaceRoot: workspaceRoot,
        userSkillsRoot,
        pluginsRoot,
        sourceResolver: c.resolve<IHarnessSourceResolver>(
          HARNESS_SYNC_TOKENS.SOURCE_RESOLVER,
        ),
        skillSyncGate: c.resolve<SkillSyncGate>(
          HARNESS_SYNC_TOKENS.SKILL_SYNC_GATE,
        ),
        manifestStore: c.resolve<ManagedManifestStore>(
          HARNESS_SYNC_TOKENS.MANIFEST_STORE,
        ),
      });
      return new PhaseDefinitionFileReader(
        c.resolve<IFileSystemProvider>(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER),
        userSkillsRoot,
        pluginsRoot,
        sources.isCloneActive,
        () =>
          c
            .resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
            .getWorkspaceRoot() == null
            ? undefined
            : sources.workspaceSkillsRoot(),
        sources.isWorkspaceOwned,
      );
    },
  });
  registerLaneRoutingServices(container, logger);
  if (
    container.isRegistered(LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY, true)
  ) {
    container.registerInstance(Symbol.for('LaneRoutingUserPinRecording'), true);
  }
  registerLaneOutcomeServices(container, logger);
  container.register(LANE_ROUTING_TOKENS.LANE_OUTCOME_READER, {
    useToken: LANE_OUTCOME_TOKENS.READER,
  });
  container.register(LANE_OUTCOME_TOKENS.FAILURE_CLASSIFIER, {
    useToken: LANE_ROUTING_TOKENS.FAILURE_CLASSIFIER,
  });
  container.register(LANE_OUTCOME_TOKENS.TASK_KIND_CLASSIFIER, {
    useToken: LANE_ROUTING_TOKENS.TASK_KIND_CLASSIFIER,
  });
  registerElectronCodexLaneFactory(container, logger, {
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    env: process.env,
    platform: process,
  });
  registerCliAgentRuntimeServices(container, logger);
  registerElectronSdkLaneOwnerLookup(container);
  registerElectronSdkSessionLivenessLookup(container);
  container.register<IAgentSpawnTrustedRoots>(
    CLI_AGENT_RUNTIME_TOKENS.AGENT_SPAWN_TRUSTED_ROOTS,
    {
      useValue: {
        roots: () => [resolve(app.getPath('userData'), 'review', 'attempts')],
      },
    },
  );
  container.register(CLI_AGENT_RUNTIME_TOKENS.MCP_ATTACHMENT_PROBE, {
    useValue: mcpAttachmentObserver,
  });

  wireAgentAdapterAliases(container);
  try {
    container.register(TOKENS.WEBVIEW_MESSAGE_HANDLER, { useValue: {} });
    container.register(TOKENS.WEBVIEW_HTML_GENERATOR, { useValue: {} });
    logger.info(
      '[Electron DI] WEBVIEW_MESSAGE_HANDLER and WEBVIEW_HTML_GENERATOR stubs registered (TASK_2025_214)',
    );
  } catch (error) {
    logger.error(
      '[Electron DI] Failed to register webview stubs for WizardWebviewLifecycleService',
      { error: error instanceof Error ? error.message : String(error) },
    );
  }
  registerAgentGenerationServices(container, logger);
  registerUserLayerCompositionServices(container);
  container.register(AGENT_GENERATION_TOKENS.SETUP_WIZARD_SERVICE, {
    useClass: ElectronSetupWizardService,
  });
  logger.info(
    '[Electron DI] ElectronSetupWizardService registered (overrides SetupWizardService) (TASK_2025_214)',
  );
  try {
    const dbPath = resolvePtahDbPath();
    container.register(PERSISTENCE_TOKENS.SQLITE_DB_PATH, {
      useValue: dbPath,
    });
    const bundleDir = resolveBundleDir();
    const workerEntry = path.join(bundleDir, 'embedder-worker.mjs');

    const modelCacheDir = path.join(os.homedir(), '.ptah', 'models');
    try {
      fs.mkdirSync(modelCacheDir, { recursive: true });
    } catch (error) {
      logger.warn(
        '[Electron DI] Failed to create embedder model cache dir (non-fatal)',
        { error: error instanceof Error ? error.message : String(error) },
      );
    }

    // Embedder worker now runs in an Electron utilityProcess behind a
    // host-implemented factory port (mirrors voice). The client owns respawn /
    // idle-teardown / crash-loop; the factory owns fork + init config. Absent
    // this factory (VS Code / CLI) the embedder degrades to unavailable.
    container.register(MEMORY_TOKENS.EMBEDDER_WORKER_PROCESS_FACTORY, {
      useValue: new ElectronEmbedderWorkerFactory(workerEntry, modelCacheDir),
    });

    // Integrity worker: the `quick_check` pragma that used to run inside
    // `openAndMigrate` (20-26 s cold on a 1 GB database, gating every renderer
    // IPC reply) now runs in its own utilityProcess, on a cadence
    // `SqliteIntegrityService` owns (TASK_2026_380). Registered BEFORE
    // `registerPersistenceSqliteServices` so the service resolves a factory
    // rather than its optional `null`. Path is derived from `__dirname` exactly
    // as the embedder path above; `build-integrity-worker` puts
    // `integrity-worker.mjs` beside `embedder-worker.mjs`.
    const integrityWorkerEntry = path.join(bundleDir, 'integrity-worker.mjs');
    container.register(PERSISTENCE_TOKENS.INTEGRITY_WORKER_PATH, {
      useValue: integrityWorkerEntry,
    });
    container.register(PERSISTENCE_TOKENS.INTEGRITY_WORKER_PROCESS_FACTORY, {
      useValue: new ElectronIntegrityWorkerFactory(integrityWorkerEntry),
    });

    // WAL checkpoints run in their own utilityProcess, so no COMMIT on the main
    // thread copies WAL frames into the database file and fsyncs it (a 1150 ms
    // `<transaction anonymous>` in fix-10). Electron only: without this
    // factory `WalCheckpointScheduler.start()` changes nothing and VS Code and
    // the CLI keep SQLite's auto-checkpoint. `build-wal-checkpoint-worker`
    // puts the bundle beside `integrity-worker.mjs`.
    container.register(PERSISTENCE_TOKENS.WAL_CHECKPOINT_WORKER_FACTORY, {
      useValue: new ElectronWalCheckpointWorkerFactory(
        path.join(bundleDir, WAL_CHECKPOINT_WORKER_FILE),
      ),
    });

    // Slow SQLite statements feed the main-loop watchdog's hang breadcrumbs,
    // so a freeze inside better-sqlite3 names its SQL. Host composition only:
    // the persistence lib defaults to no observer (VS Code, CLI benchmark).
    const slowStatementSink: SlowStatementSink = {
      noteSlowStatement: (label, durationMs) =>
        hangBreadcrumbs.noteSlowSql(label, durationMs),
    };
    container.register(PERSISTENCE_TOKENS.SQLITE_SLOW_STATEMENT_SINK, {
      useValue: slowStatementSink,
    });
    // Includes BOT_REPOSITORY on the shared connection, with its default clock.
    registerPersistenceSqliteServices(container, logger);
    bindRoutingBypassPorts(container, logger);
    registerReviewCore(container);
    registerReviewGithubServices(container);
    container.register<ReviewPublicationGuard>(
      REVIEW_GITHUB_TOKENS.PUBLICATION_GUARD,
      {
        useFactory: (provider) => ({
          mayPublish: async (target) => {
            if (
              !(await provider
                .resolve<ISecretStorage>(PLATFORM_TOKENS.SECRET_STORAGE)
                .get(REVIEW_GITHUB_TOKEN_KEY))
            )
              return false;
            const settings = await provider
              .resolve<IReviewSettingsStore>(REVIEW_CORE_TOKENS.SETTINGS_STORE)
              .getSettings();
            const gate = await provider
              .resolve<IReviewSettingsStore>(REVIEW_CORE_TOKENS.SETTINGS_STORE)
              .getLiveGate();
            if (
              !gate?.attestation ||
              !gate.verifiedAt ||
              gate.repo.owner !== target.repo.owner ||
              gate.repo.name !== target.repo.name ||
              !settings?.maintainerLogins.some(
                (login) =>
                  login.toLowerCase() === gate.attestation?.who.toLowerCase(),
              )
            )
              return false;
            const pull = await provider
              .resolve<IGitHubReviewPort>(REVIEW_GITHUB_TOKENS.REVIEW_PORT)
              .getPull(target.repo, target.number);
            if (pull.headSha !== target.headSha) return false;
            const config = await provider
              .resolve<ReviewStageEnvironment>(REVIEW_CORE_TOKENS.ENVIRONMENT)
              .baseConfig(target.repo, pull.baseSha);
            const policy = provider.resolve(ReviewPolicyService);
            return (
              policy.eligibility({
                owner: target.repo.owner,
                name: target.repo.name,
                authorLogin: pull.authorLogin,
                state: pull.state,
                draft: pull.draft,
                headIsFork: pull.headIsFork,
                headRepoId: pull.headRepoId,
                baseRepoId: pull.baseRepoId,
                settings,
                baseConfig: config,
              }).eligible &&
              policy.publication(settings, config, target.repo).allowed
            );
          },
        }),
      },
    );
    container.register(REVIEW_CORE_TOKENS.GITHUB, {
      useToken: REVIEW_GITHUB_TOKENS.REVIEW_PORT,
    });
    container.register(REVIEW_CORE_TOKENS.STATUS_PORT, {
      useToken: REVIEW_GITHUB_TOKENS.STATUS_PORT,
    });
    container.register(REVIEW_CORE_TOKENS.SECRET_PRESENCE, {
      useFactory: (provider) =>
        new ReviewSecretPresence(
          provider.resolve<ISecretStorage>(PLATFORM_TOKENS.SECRET_STORAGE),
        ),
    });
    container.register(REVIEW_CORE_TOKENS.ENVIRONMENT, {
      useFactory: (provider) =>
        new ElectronReviewEnvironment(
          provider.resolve<IReviewSettingsStore>(
            REVIEW_CORE_TOKENS.SETTINGS_STORE,
          ),
          provider.resolve<IWorkspaceProvider>(
            PLATFORM_TOKENS.WORKSPACE_PROVIDER,
          ),
          undefined,
          undefined,
          undefined,
          provider.resolve<ISecretStorage>(PLATFORM_TOKENS.SECRET_STORAGE),
        ),
    });
    container.register(REVIEW_CONTEXT_TOKENS.COMMAND_RUNNER, {
      useFactory: (provider) => {
        const environment = provider.resolve<ReviewStageEnvironment>(
          REVIEW_CORE_TOKENS.ENVIRONMENT,
        );
        return new ReviewCommandRunner(
          (repo) => environment.resolve(repo),
          logger,
        );
      },
    });
    container.register(REVIEW_LANE_TOKENS.GATEWAY, {
      useFactory: (provider) => {
        const workspaceProvider = (): IWorkspaceProvider | undefined => {
          try {
            return provider.resolve<IWorkspaceProvider>(
              PLATFORM_TOKENS.WORKSPACE_PROVIDER,
            );
          } catch (error) {
            // degradation-audit: reported - logged at warn here; review lanes
            // get no workspace provider (undefined).
            logger.warn(
              '[Electron DI] Review lanes cannot resolve the workspace provider',
              {
                error: error instanceof Error ? error.message : String(error),
              },
            );
            return undefined;
          }
        };
        return new ReviewLaneGateway(
          provider.resolve<AgentProcessManager>(TOKENS.AGENT_PROCESS_MANAGER),
          provider.resolve(CliDetectionService),
          provider.resolve<LaneLimitLookupService>(
            CLI_AGENT_RUNTIME_TOKENS.LANE_LIMIT_LOOKUP,
          ),
          provider.resolve(AgentSpawnEnvironment),
          () => {
            try {
              return provider.resolve<ReviewPtahCliRegistry>(
                CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_REGISTRY,
              );
            } catch (error) {
              // degradation-audit: reported - logged at warn here; review lanes
              // get no Ptah CLI registry (undefined).
              logger.warn(
                '[Electron DI] Review lanes cannot resolve the Ptah CLI registry',
                {
                  error: error instanceof Error ? error.message : String(error),
                },
              );
              return undefined;
            }
          },
          workspaceProvider,
          logger,
          () => {
            try {
              return provider.resolve<LaneModelListing>(
                LANE_ROUTING_TOKENS.LANE_MODEL_LISTING,
              );
            } catch (error) {
              // degradation-audit: reported - logged at warn here; review lanes
              // read no model catalogs (undefined), so saved models pass unchecked.
              logger.warn(
                '[Electron DI] Review lanes cannot resolve the lane model listing',
                {
                  error: error instanceof Error ? error.message : String(error),
                },
              );
              return undefined;
            }
          },
          // The checkout folder keys the lane's usage ledger rows; the folder read stops when the lane's signal aborts.
          (repo, signal) =>
            findRepositoryWorkspaceFolder({
              environment: provider.resolve<ReviewStageEnvironment>(
                REVIEW_CORE_TOKENS.ENVIRONMENT,
              ),
              repo,
              folders: workspaceProvider()?.getWorkspaceFolders() ?? [],
              realpath: (folder) => realpathUntilAborted(folder, signal),
            }),
        );
      },
    });
    container.register(ReviewFiles, {
      useFactory: (provider) => {
        const environment = provider.resolve<ReviewStageEnvironment>(
          REVIEW_CORE_TOKENS.ENVIRONMENT,
        );
        return new ReviewFiles((path) =>
          resolveReviewRootsForPath(
            path,
            environment,
            provider.resolve<IReviewSettingsStore>(
              REVIEW_CORE_TOKENS.SETTINGS_STORE,
            ),
          ),
        );
      },
    });
    container.register(REVIEW_CONTEXT_TOKENS.FILES, { useToken: ReviewFiles });
    container.register(REVIEW_CORE_TOKENS.ARTIFACT_FILES, {
      useToken: ReviewFiles,
    });
    container.register(REVIEW_LANE_TOKENS.FILES, {
      useFactory: (provider) => {
        const environment = provider.resolve<ReviewStageEnvironment>(
          REVIEW_CORE_TOKENS.ENVIRONMENT,
        );
        return new ReviewLaneFiles(
          provider.resolve(ReviewWorktreeService),
          (path) =>
            resolveReviewRootsForPath(
              path,
              environment,
              provider.resolve<IReviewSettingsStore>(
                REVIEW_CORE_TOKENS.SETTINGS_STORE,
              ),
            ),
        );
      },
    });
    container.register<ReviewSyncHooks>(REVIEW_SYNC_TOKENS.HOOKS, {
      useFactory: (provider) => ({
        syncThreads: (repo, signal) =>
          provider
            .resolve<ReviewOrchestratorService>(REVIEW_CORE_TOKENS.ORCHESTRATOR)
            .syncThreads(repo, signal),
        recoverStatuses: async () => {
          const statuses = provider.resolve(ReviewStatusCoordinatorService);
          await statuses.recoverOwnPending();
          await statuses.retryDue();
          return 0;
        },
      }),
    });
    // Cron registers later in this phase and may fail (non-fatal); the factory runs at boot, so a
    // missing scheduler gives a schedule that reports itself unavailable instead of a boot error.
    container.register(REVIEW_SYNC_TOKENS.SCHEDULE, {
      useFactory: instanceCachingFactory(
        (provider) =>
          new ReviewSyncScheduleService({
            orchestrator: provider.resolve<ReviewOrchestratorService>(
              REVIEW_CORE_TOKENS.ORCHESTRATOR,
            ),
            settings: provider.resolve<IReviewSettingsStore>(
              REVIEW_CORE_TOKENS.SETTINGS_STORE,
            ),
            jobs: provider.isRegistered(CRON_TOKENS.CRON_JOB_STORE, true)
              ? provider.resolve<IJobStore>(CRON_TOKENS.CRON_JOB_STORE)
              : null,
            registry: provider.isRegistered(
              CRON_TOKENS.CRON_HANDLER_REGISTRY,
              true,
            )
              ? provider.resolve<IHandlerRegistry>(
                  CRON_TOKENS.CRON_HANDLER_REGISTRY,
                )
              : null,
            hooks: provider.resolve<ReviewSyncHooks>(REVIEW_SYNC_TOKENS.HOOKS),
            logger: provider.resolve<Logger>(TOKENS.LOGGER),
          }),
      ),
    });
    try {
      const sqliteConnection = container.resolve<SqliteConnectionService>(
        PERSISTENCE_TOKENS.SQLITE_CONNECTION,
      );
      const electronVecResolver = createElectronVecPathResolver(logger);
      sqliteConnection.configure({
        vecPathResolver: electronVecResolver,
      });
    } catch (error) {
      logger.warn(
        '[Electron DI] Failed to wire electron vec resolver (non-fatal)',
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
    registerMemoryCuratorServices(container, logger);
    // Memory / code-symbol search, the session-start memory listing and chunk
    // lookup run in their own utilityProcess with a read-only connection, so
    // their synchronous SQLite reads never block this thread. Built
    // `search-worker.mjs` sits beside `main.mjs`, like the embedder worker.
    // The stores take this token as optional; VS Code and the CLI leave it
    // unregistered and keep searching in-process.
    const searchWorkerEntry = path.join(bundleDir, 'search-worker.mjs');
    container.register(MEMORY_TOKENS.SQLITE_SEARCH_WORKER, {
      useFactory: instanceCachingFactory(
        (c) =>
          new SearchWorkerClient(
            new ElectronSearchWorkerFactory(searchWorkerEntry, dbPath, () =>
              loadedVecPath(
                c.resolve<VecStatusService>(PERSISTENCE_TOKENS.VEC_STATUS),
              ),
            ),
            c.resolve<IEmbedder>(PERSISTENCE_TOKENS.EMBEDDER),
            logger,
          ),
      ),
    });
    logger.info('[Electron DI] Memory curator services registered (Track 1)', {
      dbPath,
      workerEntry,
      modelCacheDir,
    });
  } catch (error) {
    logger.warn(
      '[Electron DI] Memory curator registration skipped (non-fatal)',
      {
        error: error instanceof Error ? error.message : String(error),
      },
    );
  }
  // Bot-private memory (bots phase 2a): when the curator block above failed
  // before its ownership gate completed, bind refusing owner services so a
  // bot session is never captured as ordinary memory and bot delete refuses.
  if (!isMemoryOwnershipComplete(container)) {
    registerUnavailableMemoryOwnership(container);
    logger.warn(
      '[Electron DI] Memory ownership unavailable; owned memory access refuses',
    );
  }
  // Knowledge bases (TASK_2026_2577_b7a3): after the SQLite block, which binds
  // the connection and the local embedder, and after `registerSdkServices`,
  // which binds the session-end registry.
  // A failure leaves knowledge off for the run (see `KNOWLEDGE_COMPOSED`).
  composeKnowledgeForBoot(container, logger);
  // Named Claude accounts (TASK_2026_719 B17): binds the certified adapter
  // over the null defaults only when the SQLite block above registered
  // SQLITE_CONNECTION; otherwise named runs keep refusing.
  const namedAccountsBound = registerClaudeNamedAccountBindings(container);
  logger.info('[Electron DI] Named Claude account persistence', {
    bound: namedAccountsBound,
  });
  // Register the skill trigger and telemetry seam for library RPC handlers.
  registerSkillSynthesisServices(container, logger);
  container.register<SkillFileWriterPort>(SKILL_FILE_WRITER_TOKEN, {
    useFactory: (c) =>
      c.resolve<UserLayerMirrorService>(
        USER_LAYER_COMPOSITION_TOKENS.USER_LAYER_MIRROR_SERVICE,
      ),
  });
  registerTaskSpecsServices(container, logger);
  // Task-end hook (TASK_2026_886): binds the seven host ports, then the
  // library. Only with the SQLite block's connection: the run store and its
  // journal live there. Bound before phase 3 registers the API builder, whose
  // optional run-reader slot builds the detector with these ports (D39).
  // Starting the hook is an activation step, not a registration.
  if (container.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true)) {
    registerTaskEndHookComposition(container, logger);
  }
  container.register<UsageRepositoryIdentityResolver>(
    REPOSITORY_IDENTITY_BACKFILL_TOKENS.resolver,
    {
      useFactory: (c) => {
        const resolver = new RepositoryIdentityResolver(
          new ReadOnlyGit(
            c.resolve<GitReadRunner>(TASK_END_TOKENS.GIT_READ_RUNNER),
          ),
          (file) =>
            c
              .resolve<IFileSystemProvider>(
                PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER,
              )
              .realpath(file),
        );
        return {
          resolve: async (file) => {
            try {
              const result = await resolver.resolve(file);
              if (result.kind === 'ok')
                return {
                  repositoryId: result.identity.repoId,
                  worktreePath: file,
                };
              // Only a rejected git runner (timeout, spawn failure) can be transient,
              // and only when the path still exists: a deleted worktree also rejects.
              // Each other code is a definitive answer, so the row gets its retry mark.
              if (result.error === 'common-dir-git-failed') {
                let exists = true;
                try {
                  await c
                    .resolve<IFileSystemProvider>(
                      PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER,
                    )
                    .realpath(file);
                } catch (error: unknown) {
                  if (!(
                    error instanceof Error &&
                    'code' in error &&
                    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
                  ))
                    throw error;
                  exists = false;
                }
                if (exists)
                  throw new Error(
                    `Repository identity backfill probe failed: ${result.error}`,
                  );
              }
              logger.debug(
                'Repository identity backfill could not resolve path',
              );
              return null;
            } catch (error: unknown) {
              const failure =
                error instanceof Error ? error : new Error(String(error));
              logger.warn('Repository identity backfill probe failed', failure);
              throw failure;
            }
          },
        };
      },
    },
  );
  // Resolve the index after the task-end hook has bound its status overlay.
  // The helper also retries when Electron restores workspace folders.
  startTaskSpecsIndex(container, logger);
  // Session organization (TASK_2026_580). Binds nothing when the SQLite block
  // above was skipped, and `start` only subscribes, never aborting activation.
  // Runs after `registerSdkServices` (the callback registries it subscribes
  // to) and before phase 4, so the producers holding the optional recorder
  // (WorktreeHookHandler, SessionForkService, PtahAPIBuilder) are first
  // resolved with the recorder already bound.
  registerSessionOrganizationServices(container);
  startSessionOrganization(container);
  // output-styles registered in all three hosts: OutputStyleRpcHandlers is a
  // `requires: []` manifest entry, so every host resolves it. Its services
  // depend only on the Phase 1 platform adapters (FILE_SYSTEM_PROVIDER,
  // WORKSPACE_PROVIDER) and are consumed by Phase 3/4 handlers.
  registerOutputStyleServices(container, logger);
  container.registerInstance(
    SKILL_REPROPAGATION_TOKEN,
    new ElectronSkillRepropagation(container),
  );
  try {
    registerElectronCronModelCap(container);
    registerCronSchedulerServices(container, logger);
    logger.info('[Electron DI] Cron scheduler services registered (Track 3)');
  } catch (error) {
    logger.warn(
      '[Electron DI] Cron scheduler registration skipped (non-fatal)',
      {
        error: error instanceof Error ? error.message : String(error),
      },
    );
  }
  try {
    container.register(GATEWAY_TOKENS.GATEWAY_TOKEN_VAULT, {
      useClass: ElectronSafeStorageVault,
    });
    // Host-implemented command-plane collaborators (TASK_2026_156 §4.3) —
    // registered before registerMessagingGatewayServices per its doc contract.
    container.register(GATEWAY_TOKENS.GATEWAY_SESSION_LISTER, {
      useFactory: (c) =>
        new MetadataGatewaySessionLister(
          c.resolve<WorkspaceAwareStateStorage>(
            PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE,
          ),
        ),
    });
    container.register<ISessionActivityProbe>(
      GATEWAY_TOKENS.GATEWAY_SESSION_ACTIVITY_PROBE,
      {
        useFactory: (c) => ({
          isActive: (sessionUuid: string): boolean => {
            try {
              const adapter = c.resolve<IAgentAdapter>(TOKENS.AGENT_ADAPTER);
              return adapter.isSessionActive(SessionId.from(sessionUuid));
            } catch (error: unknown) {
              // degradation-audit: optional-capability - the agent adapter is
              // optional for this probe; false means "no live session", which
              // is the only truthful answer when no adapter can be resolved.
              // No resolvable adapter / invalid uuid → nothing can be running.
              logger.warn(
                '[Electron DI] session activity probe fell back to inactive',
                {
                  error: error instanceof Error ? error.message : String(error),
                },
              );
              return false;
            }
          },
        }),
      },
    );
    // Voice providers must be registered before GatewayService resolves — it
    // now injects VOICE_PROVIDER_SELECTOR for voice-note transcription.
    configureElectronVoiceProviders(container, logger);
    registerMessagingGatewayServices(container, logger);
    registerGatewayChatBridge(container, logger);
    logger.info(
      '[Electron DI] Messaging gateway services registered (Track 4)',
    );
  } catch (error) {
    logger.warn(
      '[Electron DI] Messaging gateway registration skipped (non-fatal)',
      { error: error instanceof Error ? error.message : String(error) },
    );
  }
}

/** Bind the SDK lane owner port after the CLI runtime registers its manager. */
export function registerElectronSdkLaneOwnerLookup(
  container: DependencyContainer,
): void {
  let permissionOwnerManager: AgentProcessManager | undefined;
  const permissionOwnerLookup: SdkCliAgentOwnerLookup = {
    findAgentInfo: (agentId) => permissionOwnerManager?.findAgentInfo(agentId),
  };
  container.registerInstance(
    SDK_TOKENS.SDK_CLI_AGENT_OWNER_LOOKUP,
    permissionOwnerLookup,
  );
  container.afterResolution(
    TOKENS.AGENT_PROCESS_MANAGER,
    (_token, resolved) => {
      if (resolved instanceof AgentProcessManager)
        permissionOwnerManager = resolved;
    },
  );
}

/**
 * Bind the SDK session-liveness port a child's `AskUserQuestion`/
 * `ExitPlanMode` uses to decide whether its parent tab can still be asked.
 * Resolved lazily, same as {@link ISessionActivityProbe} above: the agent
 * adapter is bound later in composition, and a failed resolution means "no
 * live session", the only truthful answer when no adapter exists yet.
 */
export function registerElectronSdkSessionLivenessLookup(
  container: DependencyContainer,
): void {
  const sessionLiveness: SdkSessionLivenessLookup = {
    isSessionLive: (routingId: string): boolean => {
      try {
        const adapter = container.resolve<IAgentAdapter>(TOKENS.AGENT_ADAPTER);
        return adapter.isSessionActive(SessionId.from(routingId));
      } catch {
        // degradation-audit: optional-capability - the adapter is bound later in
        // composition; resolving before then means no live session, the only
        // truthful default for a child's parent-routing check.
        return false;
      }
    },
  };
  container.registerInstance(
    SDK_TOKENS.SDK_SESSION_LIVENESS_LOOKUP,
    sessionLiveness,
  );
}

/**
 * Bind `CRON_TOKENS.CRON_MODEL_CAP` to the lane-routing model-cap singleton so
 * scheduled runs honor global `routingRules` `maxTier` caps (TASK_2026_2430
 * item 5). Uses a factory so resolution stays lazy and shares the single
 * `RoutingRulesModelCap` instance registered by `registerLaneRoutingServices`.
 */
export function registerElectronCronModelCap(
  container: DependencyContainer,
): void {
  container.register<ScheduledModelCapPort>(CRON_TOKENS.CRON_MODEL_CAP, {
    useFactory: (c) =>
      c.resolve<ScheduledModelCapPort>(
        LANE_ROUTING_TOKENS.ROUTING_RULES_MODEL_CAP,
      ),
  });
}

// Native ffmpeg cannot spawn from inside app.asar (the archive is a file).
// Returns the unpacked node_modules dir when packaged, or null in
// dev/unpacked builds where the library's own resolution already works.
function resolveUnpackedNodeModulesDir(): string | null {
  const candidates: string[] = [];
  if (
    typeof process.resourcesPath === 'string' &&
    process.resourcesPath.length > 0
  ) {
    candidates.push(
      path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules'),
    );
  }
  try {
    const appPath = app.getAppPath();
    if (appPath.endsWith('app.asar')) {
      candidates.push(path.join(appPath + '.unpacked', 'node_modules'));
    }
  } catch {
    /* app.getAppPath() unavailable — fall through to resourcesPath candidate */
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

// Native ffmpeg cannot spawn from inside app.asar. When packaged, resolve the
// unpacked binary; in dev/unpacked builds fall back to ffmpeg-static's own
// resolution (require) so the worker still receives a usable path.
function resolveElectronFfmpegPath(logger: Logger): string | null {
  const unpacked = resolveUnpackedNodeModulesDir();
  const ffmpegBinary = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  if (unpacked) {
    return path.join(unpacked, 'ffmpeg-static', ffmpegBinary);
  }
  try {
    const resolved = require('ffmpeg-static') as string | { default?: string };
    if (typeof resolved === 'string') return resolved;
    if (resolved && typeof resolved.default === 'string') {
      return resolved.default;
    }
  } catch (error) {
    logger.warn('[Electron DI] ffmpeg-static resolution failed (non-fatal)', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return null;
}

function configureElectronVoiceProviders(
  container: DependencyContainer,
  logger: Logger,
): void {
  const bundleDir = resolveBundleDir();
  const workerPath = path.join(bundleDir, 'voice-worker.mjs');
  const modelCacheDir = path.join(os.homedir(), '.ptah', 'models');
  const ffmpegPath = resolveElectronFfmpegPath(logger);

  container.register(VOICE_TOKENS.VOICE_WORKER_PATH, { useValue: workerPath });
  container.register(VOICE_TOKENS.VOICE_MODEL_CACHE_DIR, {
    useValue: modelCacheDir,
  });
  container.register(VOICE_TOKENS.VOICE_WORKER_PROCESS_FACTORY, {
    useValue: new ElectronVoiceWorkerFactory(
      workerPath,
      ffmpegPath,
      modelCacheDir,
    ),
  });
  // Dual-register the SAME vault under the voice port token (D4 — structural
  // twin, no adapter class needed).
  container.register(VOICE_CONTRACT_TOKENS.VOICE_TOKEN_VAULT, {
    useFactory: (c) => c.resolve(GATEWAY_TOKENS.GATEWAY_TOKEN_VAULT),
  });

  registerVoiceProviderServices(container, logger);
  logger.info('[Electron DI] Voice providers registered', {
    workerPath,
    modelCacheDir,
    ffmpegConfigured: ffmpegPath !== null,
  });
}

/**
 * The sqlite-vec binary the main connection actually loaded, so the search
 * worker loads the same file. `undefined` while vec is unavailable: the
 * worker then searches lexically, as the main connection would.
 */
function loadedVecPath(vecStatus: VecStatusService): string | undefined {
  const diagnostic = vecStatus.diagnostic;
  return diagnostic.ok ? diagnostic.attemptedPath : undefined;
}

function createElectronVecPathResolver(logger: Logger): SqliteVecPathResolver {
  return () => {
    const packageName = resolveVecPackageName();
    if (!packageName) {
      throw new Error(
        `[Electron DI] no sqlite-vec package mapping for ${process.platform}/${process.arch}`,
      );
    }
    const binaryName = resolveVecBinaryName();
    const candidates: string[] = [];
    if (
      typeof process.resourcesPath === 'string' &&
      process.resourcesPath.length > 0
    ) {
      candidates.push(
        path.join(
          process.resourcesPath,
          'app.asar.unpacked',
          'node_modules',
          packageName,
          binaryName,
        ),
      );
    }
    let appPath: string | undefined;
    try {
      appPath = app.getAppPath();
    } catch (error: unknown) {
      logger.warn(
        '[Electron DI] app.getAppPath() unavailable during vec fallback resolution',
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
    if (appPath && appPath.endsWith('app.asar')) {
      candidates.push(
        path.join(
          appPath + '.unpacked',
          'node_modules',
          packageName,
          binaryName,
        ),
      );
    }
    if (appPath) {
      candidates.push(
        path.join(appPath, 'node_modules', packageName, binaryName),
      );
    }
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch (error: unknown) {
        logger.warn('[Electron DI] fs.existsSync threw for vec candidate', {
          candidate,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    throw new Error(
      `[Electron DI] no sqlite-vec binary found among electron-host candidates: ${candidates.join(' | ')}`,
    );
  };
}
