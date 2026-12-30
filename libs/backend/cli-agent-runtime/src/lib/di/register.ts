import { freemem } from 'node:os';
import {
  type DependencyContainer,
  Lifecycle,
  instanceCachingFactory,
} from 'tsyringe';
import {
  TOKENS,
  type IAuthSecretsService,
  type Logger,
} from '@ptah-extension/vscode-core';
import {
  SDK_TOKENS,
  type LaneTerminalPort,
  type McpServerBackoffService,
  type PluginLoaderService,
  type SessionToolDispositionRegistry,
  type UnattendedSessionPolicyRegistry,
} from '@ptah-extension/agent-sdk';
import {
  PLATFORM_TOKENS,
  type IMcpGateway,
  type IOutputChannel,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  CLAUDE_LANE_ACCOUNT_PERSISTENCE,
  CLI_AGENT_RUNTIME_TOKENS,
} from './tokens';
import {
  LANE_OUTCOME_TOKENS,
  type LaneOutcomeRecorder,
} from '@ptah-extension/lane-outcomes';
import type { IFileSystemProvider } from '@ptah-extension/platform-core';
import type { IAgentAdapter } from '@ptah-extension/shared';
import { CliDetectionService } from '../cli-agents/cli-detection.service';
import { AgentProcessManager } from '../cli-agents/agent-process-manager.service';
import { GRACEFUL_EXIT_DELAY_MS } from '../cli-agents/agent-process-manager-helpers';
import type { LaneTerminalCheckpoint } from '../cli-agents/lane-terminal-checkpoint.port';
import {
  registerAgentMessageJournal,
  registerAgentOutputJournal,
  registerAgentMessagingServices,
} from './register-agent-messaging';
import { LaneInstructionFileStore } from '../cli-agents/lane-instruction-file-store';
import { AgentSpawnEnvironment } from '../cli-agents/agent-spawn-environment.service';
import { AgentOutputBuffer } from '../cli-agents/agent-output-buffer.service';
import {
  DEFAULT_SESSION_CHILD_BASH_ALLOWLIST,
  SESSION_CHILD_PERMISSION_DENY_WINDOW_MS,
  readSessionChildSettings,
} from '../session-children/session-child-settings';
import { LaneCompletionNotifier } from '../cli-agents/lane-completion-notifier.service';
import {
  EXTERNAL_OUTBOX_OPTIONS,
  ExternalCompletionOutbox,
  ExternalCompletionRecorder,
  type ExternalOutboxOptions,
} from '../cli-agents/external-delivery';
import { ParentEnvelopeStoreService } from '../cli-agents/parent-delivery/parent-envelope-store.service';
import { ParentDeliveryDrainerService } from '../cli-agents/parent-delivery/parent-delivery-drainer.service';
import { ParentNoticeGate } from '../cli-agents/parent-delivery/parent-notice-gate';
import { ChildNoticeLedger } from '../cli-agents/child-notice-ledger';
import { LaneResumeGate } from '../cli-agents/lane-resume-gate';
import { AgentReportRouter } from '../cli-agents/agent-report-router.service';
import { AgentReportCoalescer } from '../cli-agents/agent-report-coalescer';
import { LaneOwnerResolver } from '../cli-agents/limits/lane-owner.resolver';
import { LaneLimitLookupService } from '../cli-agents/limits/lane-limit-lookup.service';
import { PlanLimitOwnerDiscoveryService } from '../cli-agents/limits/plan-limit-owner-discovery.service';
import { SessionChildRegistry } from '../session-children/session-child.registry';
import { ChildWorktreeProvisioner } from '../session-children/child-worktree.provisioner';
import { SessionSpawnerService } from '../session-children/session-spawner.service';
import type { ISessionSpawner } from '../session-children/session-spawner.port';
import { SessionHandoffService } from '../session-children/session-handoff.service';
import { SessionHandoffAckStore } from '../session-children/session-handoff-ack.store';
import { SessionHandoffChainStore } from '../session-children/session-handoff-chain.store';
import { AgentRoleResolver } from '../roles';
import {
  PtahCliRegistry,
  PtahCliConfigPersistence,
  PtahCliSpawnOptions,
} from '../ptah-cli';
import { CapabilityToggleStore } from '../capabilities/capability-toggle-store';
import { CapabilityResolverService } from '../capabilities/capability-resolver.service';
import { ClaudeApprovalReader } from '../capabilities/claude-approval.reader';
import { McpInstallService } from '../mcp-directory/mcp-install.service';
import { McpImportSecretStore } from '../mcp-directory/mcp-import-secrets';
import { McpOAuthInstalledManifestStore } from '../mcp-directory/oauth/mcp-oauth-installed-manifest';
import { McpOAuthService } from '../mcp-directory/oauth/mcp-oauth.service';
import { createMcpOAuthTokenStore } from '../mcp-directory/oauth/mcp-oauth-token-store';
import { GatewayServerSources } from '../mcp-directory/gateway/server-sources';
import { McpGateway } from '../mcp-directory/gateway/mcp-gateway.service';
import { McpIntentStore } from '@ptah-extension/harness-sync';
import {
  AUTH_PROVIDERS_TOKENS,
  type ProviderAccountAdmissionPort,
} from '@ptah-extension/auth-providers-tokens';
import {
  SETTINGS_TOKENS,
  type ReasoningSettings,
} from '@ptah-extension/settings-core';
import {
  resolveSessionCapabilityPolicy,
  type SdkModuleLoader,
  type SdkModelService,
  type SdkMessageTransformer,
  type SdkPermissionHandler,
  type HarnessPolicySync,
} from '@ptah-extension/agent-sdk';
import type { ICapabilityResolver } from '@ptah-extension/shared';
import { ClaudeCliAdapter } from '../cli-agents/cli-adapters/claude-cli.adapter';
import {
  ClaudeSdkLaneRunner,
  type ClaudeLaneAccountPersistence,
} from '../claude/claude-sdk-lane-runner';
import type { ISdkProcessSpawner } from '../spawn/sdk-process-spawner.port';
import {
  PtahCliLanePlanLimits,
  type LanePlanLimitWriter,
} from '../ptah-cli/helpers/ptah-cli-lane-plan-limits';

import { ProviderAccountService } from '@ptah-extension/auth-providers';
import { classifyProviderAccountBinding } from '@ptah-extension/shared/schemas';
import type { LaneAccountBindingPort } from '../cli-agents/cli-adapters/cli-adapter.interface';
import { LaneAccountResumeError } from '../cli-agents/lane-resume-gate';

type ClaudeSessionLookupSource = Pick<
  ProviderAccountService,
  'lookupBySdkSession'
>;

/**
 * Read-only lane binding authority over the host's provider account service
 * (TASK_2026_712 D25 F3). Lookup is authoritative, so a never-bound session
 * (`absent`) resumes ambient. This port never writes: named runs need the
 * certified persistence port (`CLAUDE_LANE_ACCOUNT_PERSISTENCE`, with its
 * launch-boundary checks), which a certifying host binds. Here
 * `validateResume` refuses `unavailable-storage` and `persistReference`
 * rejects with it, so a bound named session cannot resume and nothing is ever
 * persisted. A missing or failing service also maps to `unavailable-storage`;
 * the service's own errors and values are never forwarded.
 */
export function createClaudeLaneReadOnlyBindings(
  source: () => ClaudeSessionLookupSource | null,
): LaneAccountBindingPort {
  return {
    async lookupBySdkSession(request) {
      try {
        const service = source();
        if (!service) return { status: 'unavailable-storage' };
        const found = await service.lookupBySdkSession({
          provider: 'claude',
          sdkSessionId: request.sdkSessionId,
        });
        if (found.status === 'absent') return { status: 'absent' };
        if (found.status === 'bound') {
          const parsed = classifyProviderAccountBinding(found.binding);
          return parsed.status === 'bound' &&
            parsed.binding.provider === 'claude'
            ? { status: 'bound', binding: parsed.binding }
            : { status: 'invalid-bound' };
        }
        return {
          status:
            found.status === 'invalid-bound'
              ? 'invalid-bound'
              : 'unavailable-storage',
        };
      } catch {
        // degradation-audit: optional-capability - an unresolvable or failing account store is a typed storage refusal, never ambient absence
        return { status: 'unavailable-storage' };
      }
    },
    async validateResume() {
      return { code: 'unavailable-storage' };
    },
    async persistReference() {
      throw new LaneAccountResumeError('unavailable-storage');
    },
  };
}

/**
 * Seam for the session tool disposition (TASK_2026_2297_920a). The SDK registers a default
 * registry whose answer is "running" for every session, and its permission handler and
 * PreToolUse hook consult it on each tool call. This runtime owns child-session cap state,
 * so the child spawner writes to the same registry on pause and clears it on release.
 * Returns undefined when the host registered no SDK default.
 */
export function registerSessionToolDispositionFeed(
  container: DependencyContainer,
): SessionToolDispositionRegistry | undefined {
  return container.isRegistered(SDK_TOKENS.SDK_SESSION_TOOL_DISPOSITION, true)
    ? container.resolve<SessionToolDispositionRegistry>(
        SDK_TOKENS.SDK_SESSION_TOOL_DISPOSITION,
      )
    : undefined;
}

export function registerCliAgentRuntimeServices(
  container: DependencyContainer,
  logger: Logger,
): void {
  logger.info('[CliAgentRuntime] Registering CLI agent runtime services...');
  registerSessionToolDispositionFeed(container);

  container.register(ClaudeSdkLaneRunner, {
    useFactory: instanceCachingFactory(
      (c) =>
        new ClaudeSdkLaneRunner(
          c.resolve<Logger>(TOKENS.LOGGER),
          c.resolve<SdkMessageTransformer>(SDK_TOKENS.SDK_MESSAGE_TRANSFORMER),
        ),
    ),
  });
  // Class tokens keep these runtime-local until the Batch 26 roster activation.
  // Resolve policy/owner services at spawn time to avoid a manager/detection cycle.
  container.register(ClaudeCliAdapter, {
    useFactory: instanceCachingFactory((c) => {
      // Resolved lazily per lookup: a host that does not register the
      // account service still boots and refuses with `unavailable-storage`.
      const readOnlyBindings = createClaudeLaneReadOnlyBindings(() =>
        c.isRegistered(ProviderAccountService, true)
          ? c.resolve(ProviderAccountService)
          : null,
      );
      return new ClaudeCliAdapter(c.resolve<Logger>(TOKENS.LOGGER), {
        loader: c.resolve<SdkModuleLoader>(SDK_TOKENS.SDK_MODULE_LOADER),
        assembly: c.resolve<PtahCliSpawnOptions>(
          CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_SPAWN_OPTIONS,
        ),
        runner: c.resolve(ClaudeSdkLaneRunner),
        unattended: c.isRegistered(
          SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
          true,
        )
          ? () => {
              const settings = c.isRegistered(
                PLATFORM_TOKENS.WORKSPACE_PROVIDER,
                true,
              )
                ? readSessionChildSettings(
                    c.resolve<IWorkspaceProvider>(
                      PLATFORM_TOKENS.WORKSPACE_PROVIDER,
                    ),
                  )
                : undefined;
              return {
                registry: c.resolve<UnattendedSessionPolicyRegistry>(
                  SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
                ),
                bashAllowlist:
                  settings?.bashAllowlist ??
                  DEFAULT_SESSION_CHILD_BASH_ALLOWLIST,
                permissionDenyWindowMs:
                  settings?.permissionDenyWindowMs ??
                  SESSION_CHILD_PERMISSION_DENY_WINDOW_MS.fallback,
              };
            }
          : undefined,
        permissionHandler: c.resolve<SdkPermissionHandler>(
          SDK_TOKENS.SDK_PERMISSION_HANDLER,
        ),
        processSpawner: c.resolve<ISdkProcessSpawner>(
          SDK_TOKENS.SDK_PROCESS_SPAWNER,
        ),
        models: {
          getNativeClaudeModels: () =>
            c
              .resolve<SdkModelService>(SDK_TOKENS.SDK_MODEL_SERVICE)
              .getNativeClaudeModels(),
        },
        defaults: () => ({
          chatEffort: c
            .resolve<ReasoningSettings>(SETTINGS_TOKENS.REASONING_SETTINGS)
            .effort.get(),
        }),
        admission: () =>
          c.isRegistered(
            AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ADMISSION,
            true,
          )
            ? c.resolve<ProviderAccountAdmissionPort>(
                AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ADMISSION,
              )
            : null,
        // The certified persistence port (with `checkLaunchBoundary`) is
        // bound only by a certifying host. Where it is absent or null,
        // named admission refuses before any route or SDK load, and
        // resumes fall back to the read-only bindings (ambient continues,
        // bound refuses `unavailable-storage`).
        accountPersistence: () =>
          c.isRegistered(CLAUDE_LANE_ACCOUNT_PERSISTENCE, true)
            ? c.resolve<ClaudeLaneAccountPersistence | null>(
                CLAUDE_LANE_ACCOUNT_PERSISTENCE,
              )
            : null,
        accountBindings: () => readOnlyBindings,
        policy: (cwd) =>
          resolveSessionCapabilityPolicy(
            c.resolve<ICapabilityResolver>(SDK_TOKENS.SDK_CAPABILITY_RESOLVER),
            cwd,
            logger,
          ),
        syncHarness: async (policy) => {
          if (
            policy.status !== 'verified' ||
            !c.isRegistered(SDK_TOKENS.SDK_HARNESS_POLICY_SYNC, true)
          )
            return;
          try {
            const result = await c
              .resolve<HarnessPolicySync>(SDK_TOKENS.SDK_HARNESS_POLICY_SYNC)
              .apply(policy.physicalRoot, policy.harnessFingerprint);
            if (!result.acknowledged)
              logger.warn('[ClaudeCliAdapter] Harness policy not acknowledged');
          } catch {
            logger.warn(
              '[ClaudeCliAdapter] Harness policy sync unavailable; capability restrictions remain active',
            );
          }
        },
        planLimits: () =>
          new PtahCliLanePlanLimits({
            logger,
            ptahCliId: 'claude',
            providerId: 'claude-cli',
            ledger: c.isRegistered(
              AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER,
              true,
            )
              ? c.resolve<LanePlanLimitWriter>(
                  AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER,
                )
              : null,
            owners: c.resolve<LaneOwnerResolver>(
              CLI_AGENT_RUNTIME_TOKENS.LANE_OWNER_RESOLVER,
            ),
            recordOwner: (id, owner) =>
              c
                .resolve<AgentProcessManager>(TOKENS.AGENT_PROCESS_MANAGER)
                .recordQuotaOwner(id, owner),
          }),
      });
    }),
  });

  container.register(
    CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_CONFIG_PERSISTENCE,
    { useClass: PtahCliConfigPersistence },
    { lifecycle: Lifecycle.Singleton },
  );

  container.register(
    CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_SPAWN_OPTIONS,
    { useClass: PtahCliSpawnOptions },
    { lifecycle: Lifecycle.Singleton },
  );

  container.register(
    CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_REGISTRY,
    { useClass: PtahCliRegistry },
    { lifecycle: Lifecycle.Singleton },
  );

  container.register(CLI_AGENT_RUNTIME_TOKENS.LANE_EXIT_GRACE_MS, {
    useValue: GRACEFUL_EXIT_DELAY_MS,
  });
  container.registerSingleton(
    TOKENS.CLI_DETECTION_SERVICE,
    CliDetectionService,
  );
  container.registerSingleton(AgentSpawnEnvironment);
  container.registerSingleton(AgentOutputBuffer);
  // The default limits apply. Tests construct the outbox with small limits.
  container.register<ExternalOutboxOptions>(EXTERNAL_OUTBOX_OPTIONS, {
    useValue: {},
  });
  container.registerSingleton(ExternalCompletionOutbox);
  container.registerSingleton(ExternalCompletionRecorder);
  container.register(CLI_AGENT_RUNTIME_TOKENS.EXTERNAL_COMPLETION_OUTBOX, {
    useToken: ExternalCompletionOutbox,
  });
  container.register(CLI_AGENT_RUNTIME_TOKENS.EXTERNAL_COMPLETION_RECORDER, {
    useToken: ExternalCompletionRecorder,
  });
  // Registered by class, not by token: the only consumer is the process
  // manager in this same lib, which injects it directly. Its optional
  // `TOKENS.AGENT_ADAPTER` injection is safe because all three hosts call
  // `registerSdkServices` — which registers that token — BEFORE this function
  // (`apps/ptah-extension-vscode/src/di/phase-2-libraries.ts:149`,
  // `apps/ptah-electron/src/di/phase-2-libraries.ts:183`,
  // `libs/backend/cli-engine/src/lib/container.ts:629`), so nothing can
  // construct the notifier while the adapter is still absent (TASK_2026_515).
  container.registerSingleton(ParentEnvelopeStoreService);
  container.register(ParentNoticeGate, {
    useFactory: instanceCachingFactory((c) => {
      const gate = new ParentNoticeGate(
        c.isRegistered(TOKENS.LOGGER, true)
          ? c.resolve<Logger>(TOKENS.LOGGER)
          : null,
      );
      gate.setCarrySource({
        takeQuietCarried: (parentSessionId) => {
          if (!c.isRegistered(CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER, true)) {
            return [];
          }
          return (
            c
              .resolve<ISessionSpawner>(
                CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER,
              )
              .takeQuietCarried?.(parentSessionId) ?? []
          );
        },
        restoreQuietCarried: (parentSessionId, items) => {
          if (!c.isRegistered(CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER, true)) {
            return;
          }
          c.resolve<ISessionSpawner>(
            CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER,
          ).restoreQuietCarried?.(parentSessionId, items);
        },
      });
      return gate;
    }),
  });
  container.registerSingleton(ParentDeliveryDrainerService);
  container.registerSingleton(AgentReportCoalescer);
  container.registerSingleton(ChildNoticeLedger);
  // Before the router and manager: the router injects the journal optionally.
  registerAgentMessageJournal(container);
  registerAgentOutputJournal(container);
  container.register(LaneCompletionNotifier, {
    useFactory: instanceCachingFactory(
      (c) =>
        new LaneCompletionNotifier(
          c.resolve<Logger>(TOKENS.LOGGER),
          c.resolve<IFileSystemProvider>(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER),
          c.isRegistered(TOKENS.AGENT_ADAPTER, true)
            ? c.resolve<IAgentAdapter>(TOKENS.AGENT_ADAPTER)
            : null,
          () =>
            c.isRegistered(LANE_OUTCOME_TOKENS.RECORDER, true)
              ? c.resolve<LaneOutcomeRecorder>(LANE_OUTCOME_TOKENS.RECORDER)
              : null,
          c.resolve(ParentDeliveryDrainerService),
          // Lazy: `wireAgentEventListeners` registers the checkpoint after this.
          () =>
            c.isRegistered(
              CLI_AGENT_RUNTIME_TOKENS.LANE_TERMINAL_CHECKPOINT,
              true,
            )
              ? c.resolve<LaneTerminalCheckpoint>(
                  CLI_AGENT_RUNTIME_TOKENS.LANE_TERMINAL_CHECKPOINT,
                )
              : null,
          c.resolve(AgentReportCoalescer),
          // Forward delivery after a kept handoff. Registered below; the
          // factory runs on first resolve, after registration completes.
          c.isRegistered(
            CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF_ACK_STORE,
            true,
          )
            ? c.resolve<SessionHandoffAckStore>(
                CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF_ACK_STORE,
              )
            : null,
          () =>
            c.isRegistered(SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE, true)
              ? c.resolve<LaneTerminalPort>(
                  SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE,
                )
              : null,
          c.resolve(ParentNoticeGate),
          c.resolve(ChildNoticeLedger),
        ),
    ),
  });
  container.register(CLI_AGENT_RUNTIME_TOKENS.LANE_COMPLETION_NOTIFIER, {
    useToken: LaneCompletionNotifier,
  });
  // A cached factory, not a class: the gate's constructor takes the output
  // channel plus spec-only seams the container cannot resolve by type. The
  // process manager below injects it.
  container.register(CLI_AGENT_RUNTIME_TOKENS.LANE_RESUME_GATE, {
    useFactory: instanceCachingFactory(
      (c) =>
        new LaneResumeGate(
          c.resolve<IOutputChannel>(PLATFORM_TOKENS.OUTPUT_CHANNEL),
        ),
    ),
  });
  // Plan limits (TASK_2026_596). The owner resolver is registered BEFORE the
  // manager that injects it. All three read the auth-providers plan-limit
  // services, which every host registers before this function.
  container.register(
    CLI_AGENT_RUNTIME_TOKENS.LANE_OWNER_RESOLVER,
    { useClass: LaneOwnerResolver },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    CLI_AGENT_RUNTIME_TOKENS.LANE_LIMIT_LOOKUP,
    { useClass: LaneLimitLookupService },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    CLI_AGENT_RUNTIME_TOKENS.PLAN_LIMIT_OWNER_DISCOVERY,
    { useClass: PlanLimitOwnerDiscoveryService },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(CLI_AGENT_RUNTIME_TOKENS.LANE_INSTRUCTION_FILE_STORE, {
    useFactory: instanceCachingFactory(
      (c) =>
        new LaneInstructionFileStore(
          c.resolve<IFileSystemProvider>(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER),
        ),
    ),
  });
  container.registerSingleton(
    TOKENS.AGENT_PROCESS_MANAGER,
    AgentProcessManager,
  );
  registerAgentMessagingServices(container);
  // The parent → child session link (TASK_2026_584). Registered by class,
  // BEFORE the router that injects it, so the router's optional injection
  // always finds the one shared instance rather than nothing.
  container.registerSingleton(SessionChildRegistry);
  // Registered in every host that registers this lib, so `ptah_agent_report`
  // behaves identically in VS Code, Electron and the CLI engine. A host that
  // registered the manager but not the router would have the tool succeed in
  // one product and fail in another.
  container.register(
    CLI_AGENT_RUNTIME_TOKENS.AGENT_REPORT_ROUTER,
    { useClass: AgentReportRouter },
    { lifecycle: Lifecycle.Singleton },
  );
  // Child chat sessions (TASK_2026_584). The spawner subscribes to the SDK
  // event fan-outs in its constructor, so it is constructed only when a
  // consumer resolves it; its optional `CHILD_CHAT_SESSION_HOST` is bound by
  // `registerChatServices`, which every host runs before that happens.
  container.registerSingleton(ChildWorktreeProvisioner);
  // The real free-memory reading; specs bind a fixed probe instead.
  container.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_MEMORY_PROBE, {
    useValue: freemem,
  });
  container.register(
    CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER,
    { useClass: SessionSpawnerService },
    { lifecycle: Lifecycle.Singleton },
  );
  // Session handoff (TASK_2026_655, TASK_2026_876). One singleton serves the
  // tool port and the flush stop, so they share one armed set. The chain
  // store is registered first: the service's optional inject resolves it.
  container.registerSingleton(SessionHandoffChainStore);
  container.register(CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF_CHAIN, {
    useToken: SessionHandoffChainStore,
  });
  container.registerSingleton(SessionHandoffService);
  container.registerSingleton(SessionHandoffAckStore);
  container.register(CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF_ACK_STORE, {
    useToken: SessionHandoffAckStore,
  });
  container.register(CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF, {
    useToken: SessionHandoffService,
  });
  container.register(CLI_AGENT_RUNTIME_TOKENS.HANDOFF_TURN_FLUSH, {
    useToken: SessionHandoffService,
  });
  container.register(
    CLI_AGENT_RUNTIME_TOKENS.AGENT_ROLE_RESOLVER,
    { useClass: AgentRoleResolver },
    { lifecycle: Lifecycle.Singleton },
  );
  registerCapabilityServices(container);
  registerMcpGateway(container);
  logger.info('[CliAgentRuntime] CLI agent runtime services registered', {
    services: Object.keys(CLI_AGENT_RUNTIME_TOKENS),
  });
}

/**
 * The capability policy (TASK_2026_560): the toggle store as the global layer
 * the plugin loader reads, and the resolver every enforcement point and the
 * RPC layer depend on.
 *
 * Both are cached factories rather than classes, because their constructors
 * take collaborators the container cannot resolve by type (a base directory,
 * a dependency object). Nothing is resolved until the first consumer asks, by
 * which point every host has registered the SDK, platform and auth services
 * the factories read.
 *
 * Write paths, for the Mode 3 trace (AC-2.3, AC-3.1): MCP toggles and
 * `setExplicit` write only `~/.ptah/capabilities/**` item files through the
 * store; skill/plugin workspace toggles write only the workspace
 * `PluginConfigState` through `PluginLoaderService.saveWorkspacePluginConfig`;
 * the import writes only `workspaces/<wsKey>/imported.json`. No user config
 * file (`.mcp.json`, `~/.claude.json`, `~/.codex/config.toml`, ...) is written.
 */
function registerCapabilityServices(container: DependencyContainer): void {
  container.register(SDK_TOKENS.SDK_CAPABILITY_GLOBAL_LAYER, {
    useFactory: instanceCachingFactory(
      (c) =>
        new CapabilityToggleStore(
          c.resolve<IOutputChannel>(PLATFORM_TOKENS.OUTPUT_CHANNEL),
        ),
    ),
  });

  container.register(SDK_TOKENS.SDK_CAPABILITY_RESOLVER, {
    useFactory: instanceCachingFactory((c) => {
      const backoff = c.isRegistered(
        SDK_TOKENS.SDK_MCP_SERVER_BACKOFF_SERVICE,
        true,
      )
        ? c.resolve<McpServerBackoffService>(
            SDK_TOKENS.SDK_MCP_SERVER_BACKOFF_SERVICE,
          )
        : undefined;
      return new CapabilityResolverService({
        output: c.resolve<IOutputChannel>(PLATFORM_TOKENS.OUTPUT_CHANNEL),
        store: c.resolve<CapabilityToggleStore>(
          SDK_TOKENS.SDK_CAPABILITY_GLOBAL_LAYER,
        ),
        inventory: createDeclarationInventory(),
        approvals: new ClaudeApprovalReader(),
        plugins: c.resolve<PluginLoaderService>(SDK_TOKENS.SDK_PLUGIN_LOADER),
        ...(backoff === undefined ? {} : { backoff }),
      });
    }),
  });
}

/**
 * The resolver's own read of the declaration inventory: the same four sources
 * `listInstalled` reads. It never installs, so it needs no reconciler.
 */
function createDeclarationInventory(): McpInstallService {
  return new McpInstallService(null, undefined, {
    oauth: new McpOAuthInstalledManifestStore(),
  });
}

/**
 * The MCP gateway (`PLATFORM_TOKENS.MCP_GATEWAY`, TASK_2026_979 Hub 1), bound
 * only where the auth secrets service exists: the OAuth tokens live there. A
 * host without it (the benchmark without auth) binds no gateway, and every
 * consumer injects the token as optional.
 *
 * Bound here, in phase 2 of Electron and before the CLI engine resolves
 * anything, so the optional injections of the SDK permission handler, the
 * query builder and runner, the stream transformer, the cron runner and the
 * HTTP MCP server (all resolved later) find it. A cached factory: nothing is
 * built until the first consumer resolves it, and the capability resolver is
 * looked up on each use, so building the gateway never builds the resolver.
 *
 * Pre-warm (M5): the gateway warms the host's active workspace root when its
 * first listener subscribes (the HTTP MCP server's start). The workspace
 * provider is read then, not here, and a host without one pre-warms nothing.
 */
function registerMcpGateway(container: DependencyContainer): void {
  if (!container.isRegistered(TOKENS.AUTH_SECRETS_SERVICE, true)) return;
  container.register<IMcpGateway>(PLATFORM_TOKENS.MCP_GATEWAY, {
    useFactory: instanceCachingFactory((c) => {
      const logger = c.resolve<Logger>(TOKENS.LOGGER);
      const secrets = c.resolve<IAuthSecretsService>(
        TOKENS.AUTH_SECRETS_SERVICE,
      );
      const slots = {
        getProviderKey: (id: string) => secrets.getProviderKey(id),
        setProviderKey: (id: string, value: string) =>
          secrets.setProviderKey(id, value),
        deleteProviderKey: (id: string) => secrets.deleteProviderKey(id),
      };
      const oauthManifest = new McpOAuthInstalledManifestStore();
      // Resolved per call, not here: the gateway is built when the SDK
      // permission handler is constructed, and the resolver pulls in the
      // plugin loader, which that point of the graph must not require.
      const capabilities: Pick<ICapabilityResolver, 'resolve'> = {
        resolve: (cwd, context) =>
          c
            .resolve<ICapabilityResolver>(SDK_TOKENS.SDK_CAPABILITY_RESOLVER)
            .resolve(cwd, context),
      };
      const sources = new GatewayServerSources({
        oauth: {
          manifest: oauthManifest,
          // Token paths only: no loopback or browser opener is needed.
          service: new McpOAuthService({
            tokenStore: createMcpOAuthTokenStore(slots),
            manifest: oauthManifest,
            logger,
          }),
        },
        intents: new McpIntentStore(),
        // Imported header/env values are resolved from the same encrypted
        // slots, per server key (issue #1503).
        secrets: new McpImportSecretStore(slots),
        capabilities,
        logger,
      });
      const prewarmRoots = (): readonly string[] => {
        if (!c.isRegistered(PLATFORM_TOKENS.WORKSPACE_PROVIDER, true)) {
          return [];
        }
        const root = c
          .resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
          .getWorkspaceRoot();
        return root === undefined || root === '' ? [] : [root];
      };
      return new McpGateway({ sources, capabilities, logger, prewarmRoots });
    }),
  });
}
