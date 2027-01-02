/**
 * Electron DI — Phase 4: RPC handler registrations.
 *
 * Registers:
 *   - Phase 4.1: the RPC handler classes Electron shares with every other host,
 *                plus GitInfoService.
 *   - Phase 4.2: the capability-gated classes only Electron serves, plus the
 *                host service they depend on (UpdateManager behind
 *                PLATFORM_TOKENS.APP_UPDATER, and GitRootWatcherPool behind
 *                PLATFORM_TOKENS.GIT_ROOT_WATCH_REGISTRY). The former app-local editor
 *                handler (TASK_2026_173) was deleted in
 *                TASK_2026_385 Batch 4.2 — its file explorer/Monaco methods
 *                had no caller left once `libs/frontend/editor` was deleted.
 */

import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import { app } from 'electron';
import { registerBotsComposition } from './register-bots-composition';
import { resolveForPr } from './github-setup-composition';
import { registerSpaceHost } from './space-composition';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  PLATFORM_TOKENS,
  type IProcessSpawner,
  type ISecretStorage,
} from '@ptah-extension/platform-core';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  CODEX_RUNTIME_TOKENS,
  CodexActiveSkillCatalog,
} from '@ptah-extension/codex-runtime';
import {
  LANE_ROUTING_TOKENS,
  SkillRankingCallerService,
} from '@ptah-extension/lane-routing';
import {
  TOKENS,
  GitInfoService,
  type Logger,
} from '@ptah-extension/vscode-core';
import {
  PiSettingsRpcHandlers,
  PI_SETTINGS_PORT,
  type PiSettingsPort,
  SessionRpcHandlers,
  ChildTabCloseCoordinator,
  SessionHandoffCloser,
  ArtifactRpcHandlers,
  DisplayWindowRpcHandlers,
  GitWindowRpcHandlers,
  ChatRpcHandlers,
  ConfigRpcHandlers,
  ConfigScopeRpcHandlers,
  AuthRpcHandlers,
  ContextRpcHandlers,
  AutocompleteRpcHandlers,
  SubagentRpcHandlers,
  PluginRpcHandlers,
  PtahCliRpcHandlers,
  QualityRpcHandlers,
  ProviderRpcHandlers,
  WebSearchRpcHandlers,
  HarnessRpcHandlers,
  McpDirectoryRpcHandlers,
  CapabilityRpcHandlers,
  GitRpcHandlers,
  MemoryRpcHandlers,
  MemRpcHandlers,
  CorpusRpcHandlers,
  KnowledgeRpcHandlers,
  SkillsSynthesisRpcHandlers,
  CronRpcHandlers,
  GatewayRpcHandlers,
  VoiceRpcHandlers,
  IndexingRpcHandlers,
  SkillsShRpcHandlers,
  TasksRpcHandlers,
  TasksHygieneRpcHandlers,
  AgentRpcHandlers,
  CommandRpcHandlers,
  FileSystemRpcHandlers,
  FilePickerRpcHandlers,
  ImagePickerRpcHandlers,
  ElectronFileOpenRpcHandlers,
  EditorRpcHandlers,
  FileViewRpcHandlers,
  FileEditRpcHandlers,
  UpdateRpcHandlers,
  GitWatchRpcHandlers,
  registerHarnessServices,
  registerChatServices,
  ParentActivationHostAdapter,
  registerHostRouting,
  registerSharedRpcHandlers,
  clientIdReference,
} from '@ptah-extension/rpc-handlers';
import { PERMISSION_ID_REFERENCE } from '@ptah-extension/shared';
import { UpdateManager } from '../services/update/update-manager';
import { CLI_AGENT_RUNTIME_TOKENS } from '@ptah-extension/cli-agent-runtime';
import { UPDATE_MANAGER_TOKEN } from '../services/update/update-tokens';
import { GitRootWatcherPool } from '../services/git-root-watcher-pool';
import {
  MachineRegistry,
  MachineSecurityStore,
  MachineTokenStore,
  MachinesRpcHandlers,
  MachinesService,
  SshHostTrust,
  SshTunnelKeyProvisioner,
  type MachinesBroadcaster,
} from '@ptah-extension/remote-machines';
import { currentMachinesDocument } from '../ipc/ipc-bridge';
import { registerRemoteAccess } from '../remote-access/register-remote-access';

/**
 * Phase 4: Register all RPC handler classes with the container.
 *
 * Prerequisites: Phases 0–3 must have registered all dependencies the factory
 * bodies resolve. Registrations themselves are lazy; actual resolution happens
 * when `registerRpcSurface()` runs in `wire-runtime.ts`.
 *
 * NOTE: Factory-based registrations (SetupRpcHandlers, WizardGenerationRpcHandlers,
 * EnhancedPromptsRpcHandlers, LlmRpcHandlers) exist because these handlers need
 * the DependencyContainer interface itself (no reflection metadata) or resolve
 * WEBVIEW_MANAGER which is registered later in main.ts Phase 4.
 */
export function registerPhase4Handlers(
  container: DependencyContainer,
  logger: Logger,
): void {
  container.registerInstance(PERMISSION_ID_REFERENCE, clientIdReference);
  container.registerSingleton(
    CODEX_RUNTIME_TOKENS.ActiveSkillCatalog,
    CodexActiveSkillCatalog,
  );
  // The lane-routing library registers the caller token during phase 2.
  container.register(SkillRankingCallerService, {
    useToken: LANE_ROUTING_TOKENS.SKILL_RANKING_CALLER,
  });
  registerHarnessServices(container);
  registerBotsComposition(container, logger);
  registerChatServices(container);
  container.registerSingleton(
    CLI_AGENT_RUNTIME_TOKENS.PARENT_ACTIVATION_HOST,
    ParentActivationHostAdapter,
  );
  registerHostRouting(container);
  container.registerSingleton(ChildTabCloseCoordinator);
  container.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER, {
    useToken: ChildTabCloseCoordinator,
  });
  container.registerSingleton(SessionHandoffCloser);
  container.register(CLI_AGENT_RUNTIME_TOKENS.HANDOFF_PREDECESSOR_CLOSER, {
    useToken: SessionHandoffCloser,
  });
  container.registerSingleton(SessionRpcHandlers);
  container.registerSingleton(ArtifactRpcHandlers);
  container.registerSingleton(DisplayWindowRpcHandlers);
  container.registerSingleton(GitWindowRpcHandlers);
  registerSpaceHost(container, logger);
  container.registerSingleton(ChatRpcHandlers);
  container.registerSingleton(ConfigRpcHandlers);
  container.registerSingleton(AuthRpcHandlers);
  container.registerSingleton(ConfigScopeRpcHandlers);
  container.registerSingleton(ContextRpcHandlers);
  container.registerSingleton(AutocompleteRpcHandlers);
  container.registerSingleton(SubagentRpcHandlers);
  container.registerSingleton(PluginRpcHandlers);
  container.registerSingleton(PtahCliRpcHandlers);
  container.registerSingleton(QualityRpcHandlers);
  container.registerSingleton(ProviderRpcHandlers);
  container.registerSingleton(WebSearchRpcHandlers);
  registerSharedRpcHandlers(container);
  container.registerSingleton(HarnessRpcHandlers);
  container.registerSingleton(McpDirectoryRpcHandlers);
  container.registerSingleton(CapabilityRpcHandlers);
  // Hand GitInfoService the off-thread spawner phase 2 already bound. Every
  // `git:*` call otherwise runs `CreateProcessW` inline on the main thread,
  // which is the one synchronous main-thread spawn left on the boot path
  // (TASK_2026_383 Batch 11.3). Guarded by `isRegistered` so a stripped
  // container — the DI smoke specs build several — falls back to the inline
  // path instead of throwing during registration.
  const gitSpawner = container.isRegistered(SDK_TOKENS.SDK_PROCESS_SPAWNER)
    ? container.resolve<IProcessSpawner>(SDK_TOKENS.SDK_PROCESS_SPAWNER)
    : undefined;
  const gitInfoService = new GitInfoService(logger, gitSpawner, undefined, () =>
    resolveForPr(container),
  );
  container.register(TOKENS.GIT_INFO_SERVICE, {
    useValue: gitInfoService,
  });
  container.registerSingleton(GitRpcHandlers);
  container.registerSingleton(MemoryRpcHandlers);
  container.registerSingleton(MemRpcHandlers);
  container.registerSingleton(CorpusRpcHandlers);
  container.registerSingleton(KnowledgeRpcHandlers);
  container.registerSingleton(SkillsSynthesisRpcHandlers);
  container.registerSingleton(CronRpcHandlers);
  container.registerSingleton(GatewayRpcHandlers);
  container.registerSingleton(VoiceRpcHandlers);
  container.registerSingleton(IndexingRpcHandlers);
  container.registerSingleton(TasksRpcHandlers);
  container.registerSingleton(TasksHygieneRpcHandlers);
  container.registerSingleton(AgentRpcHandlers);
  container.registerSingleton(FileSystemRpcHandlers);
  container.registerSingleton(FilePickerRpcHandlers);
  container.registerSingleton(ImagePickerRpcHandlers);
  container.registerSingleton(ElectronFileOpenRpcHandlers);
  container.registerSingleton(EditorRpcHandlers);
  container.registerSingleton(FileViewRpcHandlers);
  container.registerSingleton(FileEditRpcHandlers);

  logger.info('[Electron DI] Shared RPC handler classes registered', {
    handlers: [
      'SessionRpcHandlers',
      'ArtifactRpcHandlers',
      'DisplayWindowRpcHandlers',
      'GitWindowRpcHandlers',
      'ChatRpcHandlers',
      'ConfigRpcHandlers',
      'AuthRpcHandlers',
      'ContextRpcHandlers',
      'AutocompleteRpcHandlers',
      'SubagentRpcHandlers',
      'PluginRpcHandlers',
      'PtahCliRpcHandlers',
      'QualityRpcHandlers',
      'ProviderRpcHandlers',
      'WebSearchRpcHandlers',
      // via registerSharedRpcHandlers()
      'SetupRpcHandlers',
      'WizardGenerationRpcHandlers',
      'EnhancedPromptsRpcHandlers',
      'LlmRpcHandlers',
      'SessionLifecycleNotifier',
      // ---
      'HarnessRpcHandlers',
      'McpDirectoryRpcHandlers',
      'CapabilityRpcHandlers',
      'GitRpcHandlers',
      'MemoryRpcHandlers',
      'MemRpcHandlers',
      'CorpusRpcHandlers',
      'KnowledgeRpcHandlers',
      'SkillsSynthesisRpcHandlers',
      'CronRpcHandlers',
      'GatewayRpcHandlers',
      'VoiceRpcHandlers',
      'IndexingRpcHandlers',
      'TasksRpcHandlers',
      'TasksHygieneRpcHandlers',
      'AgentRpcHandlers',
      'FileSystemRpcHandlers',
      'FilePickerRpcHandlers',
      'ImagePickerRpcHandlers',
      'ElectronFileOpenRpcHandlers',
      'EditorRpcHandlers',
    ],
  });
  container.registerSingleton(CommandRpcHandlers);
  container.registerSingleton(AgentRpcHandlers);
  container.registerSingleton(SkillsShRpcHandlers);
  container.registerSingleton(UPDATE_MANAGER_TOKEN, UpdateManager);
  // Alias, NOT a second registerSingleton — see Risk R1. post-window starts the
  // instance behind UPDATE_MANAGER_TOKEN and main.ts disposes it; a second
  // UpdateManager would leave update:get-state reading a permanently idle one.
  container.register(PLATFORM_TOKENS.APP_UPDATER, {
    useToken: UPDATE_MANAGER_TOKEN,
  });
  container.registerSingleton(UpdateRpcHandlers);
  // Secondary per-root git watchers behind `git:watchRoots` (TASK_2026_855).
  // The pool is built here so the handler can resolve it; the heavy boot
  // attaches the watcher factory once the primary git watcher exists.
  container.register(PLATFORM_TOKENS.GIT_ROOT_WATCH_REGISTRY, {
    useValue: new GitRootWatcherPool(logger),
  });
  container.registerSingleton(GitWatchRpcHandlers);
  const controllerRoot = join(homedir(), '.ptah');
  container.register(MachineSecurityStore, {
    useFactory: instanceCachingFactory(
      () =>
        new MachineSecurityStore(join(controllerRoot, 'machine-security.json')),
    ),
  });
  container.register(SshHostTrust, {
    useFactory: instanceCachingFactory(
      () =>
        new SshHostTrust(join(controllerRoot, 'ssh-host-trust'), {
          executable: process.execPath,
          script: app.isPackaged
            ? resolve(process.resourcesPath, 'ssh-host-key-candidate.cjs')
            : resolve(
                process.cwd(),
                'apps/ptah-electron/src/activation/ssh-host-key-candidate.cjs',
              ),
        }),
    ),
  });
  container.register(SshTunnelKeyProvisioner, {
    useFactory: instanceCachingFactory(
      (provider) =>
        new SshTunnelKeyProvisioner(
          provider.resolve(MachineSecurityStore),
          join(controllerRoot, 'tunnel-identities'),
        ),
    ),
  });
  container.register(MachinesService, {
    useFactory: instanceCachingFactory(
      (provider) =>
        new MachinesService({
          registry: new MachineRegistry(),
          security: provider.resolve(MachineSecurityStore),
          trust: provider.resolve(SshHostTrust),
          tunnel: provider.resolve(SshTunnelKeyProvisioner),
          tokens: new MachineTokenStore(
            provider.resolve<ISecretStorage>(PLATFORM_TOKENS.SECRET_STORAGE),
          ),
          webviewManager: provider.resolve<MachinesBroadcaster>(
            TOKENS.WEBVIEW_MANAGER,
          ),
          ptahVersion: app.getVersion(),
          logger: { error: (message) => logger.error(message) },
          // Dormant: without a protocol range that has profile 2, no chat
          // connection opens and the ledger file is not created.
          chat: {
            ledgerPath: join(controllerRoot, 'controller-receipts.json'),
            document: currentMachinesDocument,
          },
        }),
    ),
  });
  container.register(PiSettingsRpcHandlers, {
    useFactory: instanceCachingFactory(
      (provider) =>
        new PiSettingsRpcHandlers(
          provider.resolve(TOKENS.RPC_HANDLER),
          () =>
            provider.isRegistered(PI_SETTINGS_PORT, true)
              ? provider.resolve<PiSettingsPort>(PI_SETTINGS_PORT)
              : undefined,
          () => provider.resolve(AuthRpcHandlers).invalidateAuthStatusCache(),
        ),
    ),
  });
  container.registerSingleton(MachinesRpcHandlers);
  registerRemoteAccess(container);

  logger.info('[Electron DI] Capability-gated RPC handler classes registered', {
    // These live in @ptah-extension/rpc-handlers and are registered here
    // because their capabilities are Electron-only, not because they are
    // Electron code. The former app-local editor handler was deleted in
    // TASK_2026_385; the launcher-only EditorRpcHandlers above is lib-owned.
    handlers: [
      'CommandRpcHandlers',
      'AgentRpcHandlers',
      'SkillsShRpcHandlers',
      'UpdateRpcHandlers',
      'GitWatchRpcHandlers',
      'MachinesRpcHandlers',
      'RemoteAccessRpcHandlers',
    ],
  });
}
