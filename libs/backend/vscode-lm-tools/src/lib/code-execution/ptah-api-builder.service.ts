/**
 * Ptah API Builder Service
 *
 * Constructs the complete "ptah" API object with 22 namespaces for code execution context.
 * Delegates to specialized namespace builders for each domain:
 *
 * Core (workspace discovery):
 * - workspace: analysis, project type, frameworks detection
 * - search: file search and relevance
 * - diagnostics: errors, warnings, all diagnostics
 *
 * System (VS Code integration):
 * - files: read, list operations
 *
 * Analysis (workspace intelligence):
 * - context: token budget management and optimization
 * - project: monorepo detection, dependencies
 * - relevance: file scoring with explanations
 *
 * AST (code structure):
 * - ast: tree-sitter based code analysis
 */

import { buildUnavailableNamespace } from './unavailable-namespace';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parentLanePermission } from './parent-lane-permission';
import { injectable, inject, type DependencyContainer } from 'tsyringe';
import type { AgentMessageCoordinator } from '@ptah-extension/cli-agent-runtime';
import { TOKENS, Logger, FileSystemManager } from '@ptah-extension/vscode-core';
import type { WebviewManager } from '@ptah-extension/vscode-core';
import type {
  IMemoryReader,
  IMemoryLister,
  IMemoryUsageRecorder,
  ICodeSymbolReader,
  IKnowledgeAgent,
} from '@ptah-extension/memory-contracts';
import {
  KNOWLEDGE_AGENT_TOKEN,
  MEMORY_CONTRACT_TOKENS,
} from '@ptah-extension/memory-contracts';
import {
  KNOWLEDGE_CONTRACT_TOKENS,
  type IKnowledgeDecisionResolver,
  type IKnowledgeProjectBinding,
  type IKnowledgeSearch,
} from '@ptah-extension/knowledge-contracts';
import type { CodeSymbolIndexer } from '@ptah-extension/workspace-intelligence';
import { CODE_SYMBOL_INDEXER } from '@ptah-extension/workspace-intelligence';
import {
  PLATFORM_TOKENS,
  checkoutMemoryRoot,
  isPathWithinRoots,
  normalizeWorkspaceRoot,
  type LiveChatSessionResolver,
} from '@ptah-extension/platform-core';
import type {
  IWorkspaceProvider,
  IFileSystemProvider,
  IDiagnosticsProvider,
  ISecretStorage,
  IMemoryWriter,
  ISessionOrganizationRecorder,
  IHarnessProposalStore,
} from '@ptah-extension/platform-core';
import {
  WorkspaceAnalyzerService,
  ContextOrchestrationService,
  ContextSizeOptimizerService,
  MonorepoDetectorService,
  DependencyAnalyzerService,
  FileRelevanceScorerService,
  TokenCounterService,
  WorkspaceIndexerService,
  ProjectDetectorService,
  TreeSitterParserService,
  AstAnalysisService,
  ContextEnrichmentService,
  DependencyGraphService,
} from '@ptah-extension/workspace-intelligence';
import type { AgentNamespace, PtahAPI } from './types';
import { WebSearchService } from './services/web-search.service';
import {
  buildWorkspaceNamespace,
  buildSearchNamespace,
  buildDiagnosticsNamespace,
  buildFilesNamespace,
  buildHelpMethod,
  buildContextNamespace,
  buildProjectNamespace,
  buildRelevanceNamespace,
  buildDependencyNamespace,
  buildAstNamespace,
  buildIDENamespace,
  type IIDECapabilities,
  buildOrchestrationNamespace,
  buildAgentNamespace,
  buildGitNamespace,
  buildJsonNamespace,
  buildBrowserNamespace,
  type IBrowserCapabilities,
  BROWSER_PROFILE_HOST_TOKEN,
  type BrowserProfileHost,
  buildDesktopNamespace,
  type IDesktopCapabilities,
  buildSkillNamespace,
  buildKnowledgeNamespace,
  buildMemoryNamespace,
  buildCorpusNamespace,
  buildCodeNamespace,
  startIndexFreshnessCheck,
  buildDashboardNamespace,
  createDashboardBroadcast,
  buildSurfaceNamespace,
  buildHarnessNamespace,
  buildTasksNamespace,
  type TaskSpecWriterLike,
  type TaskSpecIndexLike,
} from './namespace-builders';
// Imported from the builder file, not the barrel: the helper is this
// service's own concern and is not part of the namespace-builder surface.
import {
  resolveEffectivePluginPaths,
  type EffectivePluginPolicySource,
} from './namespace-builders/harness-namespace.builder';
// Imported from the builder file, not the barrel: only this injection site
// names the reader shape.
import type { TaskEndRunReaderLike } from './namespace-builders/tasks-namespace.builder';
import { buildCronNamespace } from './namespace-builders/cron-namespace.builder';
import {
  CRON_TOKENS,
  type CronJobService,
} from '@ptah-extension/cron-scheduler';
import type { TaskCloseOutServiceLike } from './namespace-builders/task-close-out.namespace';
import type {
  CallerWorktreeRecord,
  WorktreeChangeCallback,
} from './namespace-builders/git-namespace.builder';
// Imported from the builder file, not the barrel, like the git types above.
import { buildSessionOrganizationNamespace } from './namespace-builders/session-organization-namespace.builder';
import {
  TASK_SPECS_TOKENS,
  readTaskPhaseState,
  type TaskDoctorService,
  type TaskStatusTransitionRegistry,
} from '@ptah-extension/task-specs';
import { buildSessionAwareWorkspaceProvider } from './session-aware-workspace-provider';
import { withAppsNamespaceProfile } from './mcp-core/mcp-tool-profile';
import {
  getCallerToolProfile,
  getCallerSessionId,
  getCallerSpawnRoot,
  getCallerWorkspaceRoot,
} from './mcp-core/mcp-request-context';
import { resolveSessionWorkspaceRoot as resolveWorkspaceRootWithPrecedence } from './workspace-root-resolver';
import {
  AgentProcessManager,
  AgentSpawnEnvironment,
  CLI_AGENT_RUNTIME_TOKENS,
  CliDetectionService,
  McpRegistryProvider,
  McpInstallService,
  refreshBoundMcpGateway,
  SkillsShApiClient,
} from '@ptah-extension/cli-agent-runtime';
import type {
  AgentReportRouter,
  AgentRoleResolver,
  ISessionHandoff,
  ISessionSpawner,
  LaneLimitLookupService,
} from '@ptah-extension/cli-agent-runtime';
import {
  SpawnRoutingPolicySetting,
  userLaneInventory,
} from '@ptah-extension/lane-routing';
import { buildSessionNamespace } from './namespace-builders/session-namespace.builder';
import {
  buildRouteNamespace,
  resolveRouteDecideService,
} from './namespace-builders/route-namespace.builder';
import type { OutcomeReportDependencies } from './mcp-core/tools/outcome-report.tool';
import { adaptOutcomeLogger } from './mcp-core/tools/outcome-report.handler';
import {
  LANE_OUTCOME_PIPELINE,
  LANE_OUTCOME_TOKENS,
  type LaneOutcomeReader,
  type LaneOutcomeStore,
  type OutcomeWritePipeline,
} from '@ptah-extension/lane-outcomes';
import {
  DIAGNOSTICS_CACHE_INVALIDATOR,
  DiagnosticsCacheInvalidator,
} from '../diagnostics/diagnostics-cache-invalidator.service';
import { VSCODE_LM_TOOLS_TOKENS } from '../di/tokens';
import {
  createDashboardSurfaceBridge,
  type SurfaceStateService,
} from '../surface';

/**
 * Duplicated from SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER to avoid circular dependency
 * between vscode-lm-tools -> agent-sdk. Must match the string in:
 * libs/backend/agent-sdk/src/lib/di/tokens.ts
 *
 * @see SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER in libs/backend/agent-sdk/src/lib/di/tokens.ts
 * @warning Keep Symbol.for() string value in sync with the canonical definition
 */
const SDK_SESSION_LIFECYCLE_MANAGER = Symbol.for('SdkSessionLifecycleManager');
/** Canonical token is SDK_TOKENS.SDK_SESSION_METADATA_STORE; kept local to avoid a cycle. */
const SDK_SESSION_METADATA_STORE = Symbol.for('SdkSessionMetadataStore');
/** Canonical token is SDK_TOKENS.CODEX_CHAT_ADAPTER; kept local to avoid a cycle. */
const CODEX_CHAT_ADAPTER = Symbol.for('CodexChatAdapter');
/** Canonical token is SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER; kept local to avoid a cycle. */
const PROVIDER_SESSION_CHAT_ADAPTER = Symbol.for('ProviderSessionChatAdapter');

/** The read-only session lookup used by native chat adapters. */
interface NativeChatSessionReader {
  getPermissionLevel(
    sessionId: string,
  ): 'ask' | 'auto-edit' | 'yolo' | 'plan' | undefined;
  /** Live native session id for an MCP caller id (tab id or session id). */
  resolveLiveSessionId?(callerId: string): string | undefined;
}

/**
 * Duplicated from AGENT_GENERATION_TOKENS.ENHANCED_PROMPTS_SERVICE to avoid taking
 * a hard dependency from vscode-lm-tools onto agent-generation. Must match the
 * Symbol.for() description in:
 * libs/backend/agent-generation/src/lib/di/tokens.ts
 *
 * @warning Keep Symbol.for() string value in sync with the canonical definition
 */
const ENHANCED_PROMPTS_SERVICE_TOKEN = Symbol.for('SdkEnhancedPromptsService');

/**
 * Duplicated from SDK_TOKENS.SDK_PTAH_CLI_REGISTRY to avoid circular dependency
 * between vscode-lm-tools -> agent-sdk. Must match the string in:
 * libs/backend/agent-sdk/src/lib/di/tokens.ts
 *
 * @see SDK_TOKENS.SDK_PTAH_CLI_REGISTRY in libs/backend/agent-sdk/src/lib/di/tokens.ts
 * @warning Keep Symbol.for() string value in sync with the canonical definition
 */
const SDK_PTAH_CLI_REGISTRY = Symbol.for('SdkPtahCliRegistry');

/**
 * Duplicated from SDK_TOKENS.SDK_PLUGIN_LOADER to avoid circular dependency
 * between vscode-lm-tools -> agent-sdk. Must match the string in:
 * libs/backend/agent-sdk/src/lib/di/tokens.ts
 *
 * @see SDK_TOKENS.SDK_PLUGIN_LOADER in libs/backend/agent-sdk/src/lib/di/tokens.ts
 * @warning Keep Symbol.for() string value in sync with the canonical definition
 */
const SDK_PLUGIN_LOADER = Symbol.for('SdkPluginLoader');

/**
 * `HARNESS_SYNC_TOKENS.RECONCILER` from `@ptah-extension/harness-sync`, declared
 * locally for the same reason as the tokens around it: this lib must not take a
 * dependency on the reconciler to hand it to `McpInstallService`.
 *
 * @warning Keep the `Symbol.for()` string in sync with
 * `libs/backend/harness-sync/src/lib/di/tokens.ts`.
 */
const HARNESS_SYNC_RECONCILER = Symbol.for('HarnessSyncReconciler');

/**
 * Duplicated from MEMORY_TOKENS.MEMORY_SEARCH to avoid circular dependency
 * between vscode-lm-tools -> memory-curator. Must match the string in:
 * libs/backend/memory-curator/src/lib/di/tokens.ts
 *
 * @see MEMORY_TOKENS.MEMORY_SEARCH in libs/backend/memory-curator/src/lib/di/tokens.ts
 * @warning Keep Symbol.for() string value in sync with the canonical definition
 */
const MEMORY_SEARCH_TOKEN = Symbol.for('PtahMemorySearch');

/**
 * Duplicated from MEMORY_TOKENS.MEMORY_STORE to avoid circular dependency
 * between vscode-lm-tools -> memory-curator. Must match the string in:
 * libs/backend/memory-curator/src/lib/di/tokens.ts
 *
 * @see MEMORY_TOKENS.MEMORY_STORE in libs/backend/memory-curator/src/lib/di/tokens.ts
 * @warning Keep Symbol.for() string value in sync with the canonical definition
 */
const MEMORY_STORE_TOKEN = Symbol.for('PtahMemoryStore');

/**
 * Duplicated from MEMORY_CONTRACT_TOKENS.CODE_SYMBOL_READER to avoid a hard
 * dependency from vscode-lm-tools onto memory-curator's concrete store. Must
 * match the Symbol.for() description in:
 * libs/backend/memory-contracts/src/lib/tokens.ts
 *
 * @warning Keep Symbol.for() string value in sync with the canonical definition
 */
const CODE_SYMBOL_READER_TOKEN = Symbol.for('PtahCodeSymbolReader');

/**
 * Duplicated from PLATFORM_TOKENS.MEMORY_WRITER to avoid circular dependency
 * between vscode-lm-tools -> platform-core via DI resolution.
 * Must match: libs/backend/platform-core/src/di/tokens.ts
 *
 * @see PLATFORM_TOKENS.MEMORY_WRITER in libs/backend/platform-core/src/di/tokens.ts
 * @warning Keep Symbol.for() string value in sync with the canonical definition
 */
const MEMORY_WRITER_TOKEN = Symbol.for('PlatformMemoryWriter');

/**
 * Duplicated from TASK_END_TOKENS.RUN_READER (TASK_2026_886) so that
 * vscode-lm-tools never imports `@ptah-extension/task-end-hook`. Only the
 * Electron host registers it; elsewhere `ptah_task_get` carries no `endHook`.
 * Must match: libs/backend/task-end-hook/src/lib/di/tokens.ts
 *
 * @warning Keep Symbol.for() string value in sync with the canonical definition
 */
const TASK_END_RUN_READER_TOKEN = Symbol.for('PtahTaskEndRunReader');
const TASK_END_DETECTOR_TOKEN = Symbol.for('PtahTaskEndTransitionDetector');
const TASK_END_CLOSE_OUT_PR_STATUS_TOKEN = Symbol.for(
  'PtahTaskEndCloseOutPrStatusPort',
);
const SESSION_ORGANIZATION_STORE_TOKEN = Symbol.for('SessionOrganizationStore');
const TASK_END_CLOSE_OUT_SERVICE_TOKEN = Symbol.for(
  'PtahTaskEndCloseOutService',
);

/**
 * DI token for IDE capabilities (VS Code-specific).
 * In VS Code, VscodeIDECapabilities is registered under this token.
 * In Electron/standalone, this token is NOT registered, so buildIDENamespace()
 * receives undefined and returns graceful degradation stubs.
 *
 * @see VscodeIDECapabilities in namespace-builders/ide-capabilities.vscode.ts
 */
export const IDE_CAPABILITIES_TOKEN = Symbol.for('IDECapabilities');

interface SdkSessionLifecycleManagerLike {
  getActiveSessionIds(): string[];
  getActiveSessionWorkspace(): string | undefined;
  getSessionWorkspace(idOrTabId: string): string | undefined;
  find(id: string):
    | {
        realSessionId: string | null;
        permissionLevel?: 'ask' | 'plan' | 'auto-edit' | 'yolo';
      }
    | undefined;
}

interface EnhancedPromptsServiceLike {
  getProjectGuidanceContent(workspacePath: string): Promise<string | null>;
}

/**
 * Structural slice of agent-sdk's `PluginLoaderService`. Every policy read goes
 * through `getEffectivePluginConfig` (workspace ?? global ?? default); the
 * loader's synchronous workspace-only reads are deliberately absent.
 */
interface PluginLoaderLike extends EffectivePluginPolicySource {
  resolvePluginPaths(pluginIds: string[], workspaceRoot?: string): string[];
  discoverSkillsForPlugins(pluginPaths: string[]): Array<{
    skillId: string;
    descriptorId: string;
    invocationName: string;
    displayName: string;
    description: string;
    pluginId: string;
    sourceId: string;
    invocability: 'invocable' | 'not-invocable' | 'unknown';
  }>;
}

interface PtahCliRegistryLike {
  listAgents(): Promise<
    Array<{
      id: string;
      name: string;
      providerName: string;
      hasApiKey: boolean;
      enabled: boolean;
    }>
  >;
  spawnAgent(
    id: string,
    task: string,
    options?: {
      workingDirectory?: string;
    },
  ): Promise<
    | {
        handle: {
          abort: AbortController;
          done: Promise<number>;
          onOutput: (cb: (data: string) => void) => void;
        };
        agentName: string;
        setAgentId: (id: string) => void;
      }
    | {
        status: 'not_found' | 'disabled' | 'no_api_key' | 'unknown_provider';
        message: string;
      }
  >;
}

/**
 * DI token for browser capabilities.
 * In Electron, ElectronBrowserCapabilities is registered under this token.
 * In VS Code, ChromeLauncherBrowserCapabilities is registered under this token.
 * When not registered, buildBrowserNamespace() returns graceful degradation stubs.
 *
 * @see ElectronBrowserCapabilities in apps/ptah-electron/src/services/electron-browser-capabilities.ts
 * @see ChromeLauncherBrowserCapabilities in services/chrome-launcher-browser-capabilities.ts
 */
export const BROWSER_CAPABILITIES_TOKEN = Symbol.for('BrowserCapabilities');

/**
 * DI token for desktop control capabilities (`DesktopControlPort`).
 * When not registered, buildDesktopNamespace() delegates to NullDesktopBackend.
 */
export const DESKTOP_CAPABILITIES_TOKEN = Symbol.for('DesktopCapabilities');

@injectable()
export class PtahAPIBuilder {
  constructor(
    @inject(TOKENS.WORKSPACE_ANALYZER_SERVICE)
    private readonly workspaceAnalyzer: WorkspaceAnalyzerService,

    @inject(TOKENS.CONTEXT_ORCHESTRATION_SERVICE)
    private readonly contextOrchestration: ContextOrchestrationService,

    @inject(TOKENS.LOGGER)
    private readonly logger: Logger,

    @inject(TOKENS.FILE_SYSTEM_MANAGER)
    private readonly fileSystemManager: FileSystemManager,
    @inject(TOKENS.CONTEXT_SIZE_OPTIMIZER)
    private readonly contextOptimizer: ContextSizeOptimizerService,

    @inject(TOKENS.MONOREPO_DETECTOR_SERVICE)
    private readonly monorepoDetector: MonorepoDetectorService,

    @inject(TOKENS.DEPENDENCY_ANALYZER_SERVICE)
    private readonly dependencyAnalyzer: DependencyAnalyzerService,

    @inject(TOKENS.FILE_RELEVANCE_SCORER)
    private readonly relevanceScorer: FileRelevanceScorerService,

    @inject(TOKENS.TOKEN_COUNTER_SERVICE)
    private readonly tokenCounter: TokenCounterService,

    @inject(TOKENS.WORKSPACE_INDEXER_SERVICE)
    private readonly workspaceIndexer: WorkspaceIndexerService,

    @inject(TOKENS.PROJECT_DETECTOR_SERVICE)
    private readonly projectDetector: ProjectDetectorService,
    @inject(TOKENS.CONTEXT_ENRICHMENT_SERVICE)
    private readonly contextEnrichment: ContextEnrichmentService,

    @inject(TOKENS.DEPENDENCY_GRAPH_SERVICE)
    private readonly dependencyGraph: DependencyGraphService,
    @inject(TOKENS.TREE_SITTER_PARSER_SERVICE)
    private readonly treeSitterParser: TreeSitterParserService,

    @inject(TOKENS.AST_ANALYSIS_SERVICE)
    private readonly astAnalysis: AstAnalysisService,
    @inject(TOKENS.AGENT_PROCESS_MANAGER)
    private readonly agentProcessManager: AgentProcessManager,

    @inject(TOKENS.CLI_DETECTION_SERVICE)
    private readonly cliDetectionService: CliDetectionService,

    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: IWorkspaceProvider,

    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fileSystemProvider: IFileSystemProvider,

    @inject(PLATFORM_TOKENS.DIAGNOSTICS_PROVIDER)
    private readonly diagnosticsProvider: IDiagnosticsProvider,

    @inject(PLATFORM_TOKENS.SECRET_STORAGE)
    private readonly secretStorage: ISecretStorage,

    @inject(SDK_SESSION_LIFECYCLE_MANAGER, { isOptional: true })
    private readonly sdkSessionLifecycleManager:
      SdkSessionLifecycleManagerLike | undefined,

    @inject(ENHANCED_PROMPTS_SERVICE_TOKEN, { isOptional: true })
    private readonly enhancedPromptsService:
      EnhancedPromptsServiceLike | undefined,

    @inject(SDK_PLUGIN_LOADER, { isOptional: true })
    private readonly pluginLoader: PluginLoaderLike | undefined,

    /**
     * Optional: hosts that never registered `harness-sync` still build the API
     * surface, and `McpInstallService` reports a clear per-target error instead
     * of writing config files through a second path.
     */
    @inject(HARNESS_SYNC_RECONCILER, { isOptional: true })
    private readonly harnessReconciler:
      ConstructorParameters<typeof McpInstallService>[0] | undefined,

    @inject(SDK_PTAH_CLI_REGISTRY, { isOptional: true })
    private readonly ptahCliRegistry: PtahCliRegistryLike | undefined,

    @inject(MEMORY_SEARCH_TOKEN, { isOptional: true })
    private readonly memorySearch: IMemoryReader | undefined,

    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_USAGE_RECORDER, {
      isOptional: true,
    })
    private readonly memoryUsageRecorder: IMemoryUsageRecorder | undefined,

    @inject(MEMORY_STORE_TOKEN, { isOptional: true })
    private readonly memoryStore: IMemoryLister | undefined,

    @inject(KNOWLEDGE_AGENT_TOKEN, { isOptional: true })
    private readonly knowledgeAgent: IKnowledgeAgent | undefined,

    @inject(CODE_SYMBOL_READER_TOKEN, { isOptional: true })
    private readonly codeSymbolReader: ICodeSymbolReader | undefined,

    @inject(MEMORY_WRITER_TOKEN, { isOptional: true })
    private readonly memoryWriter: IMemoryWriter | undefined,

    @inject(CODE_SYMBOL_INDEXER, { isOptional: true })
    private readonly symbolIndexer: CodeSymbolIndexer | undefined,

    @inject(TOKENS.WEBVIEW_MANAGER, { isOptional: true })
    private readonly webviewManager: WebviewManager | undefined,

    @inject(IDE_CAPABILITIES_TOKEN, { isOptional: true })
    private readonly ideCapabilities: IIDECapabilities | undefined,

    @inject(BROWSER_CAPABILITIES_TOKEN, { isOptional: true })
    private readonly browserCapabilities: IBrowserCapabilities | undefined,

    @inject(SkillsShApiClient, { isOptional: true })
    private readonly skillsShApiClient: SkillsShApiClient | undefined,

    // Task-spec collaborators (TASK_2026_179, step 17). Optional so a host that
    // has not registered `task-specs` still boots — the namespace reports the
    // absence instead of the whole API failing to construct.
    @inject(TASK_SPECS_TOKENS.TASK_WRITER, { isOptional: true })
    private readonly taskWriter: TaskSpecWriterLike | undefined,

    @inject(TASK_SPECS_TOKENS.TASK_INDEX_SERVICE, { isOptional: true })
    private readonly taskIndex: TaskSpecIndexLike | undefined,

    /**
     * Child -> parent report delivery (TASK_2026_402). Optional for the same
     * reason `ptahCliRegistry` is: a host that never registered
     * `cli-agent-runtime` must still construct this builder. Absence becomes a
     * NAMED error at call time (see `deliverAgentReport` below), never a silent
     * no-op — the same rule `HarnessMcpInstaller` follows.
     */
    @inject(CLI_AGENT_RUNTIME_TOKENS.AGENT_REPORT_ROUTER, { isOptional: true })
    private readonly agentReportRouter: AgentReportRouter | undefined,

    @inject(CLI_AGENT_RUNTIME_TOKENS.AGENT_ROLE_RESOLVER, { isOptional: true })
    private readonly agentRoleResolver: AgentRoleResolver | undefined,

    /**
     * NOT stored — injected to be constructed and started.
     *
     * This class is the only injection site of
     * `PLATFORM_TOKENS.DIAGNOSTICS_PROVIDER` in the workspace, so no caller can
     * reach `getDiagnostics` without first constructing this builder. Binding
     * the invalidator's subscription to that fact covers every window in which
     * the provider's result cache could hold a pre-edit answer, in all three
     * hosts, without a wiring line in each of them. Required rather than
     * optional: `registerVsCodeLmToolsServices` registers the two together, and
     * an invalidator nobody constructs is exactly the no-op defect it exists to
     * fix (TASK_2026_325 finding 2).
     */
    @inject(DIAGNOSTICS_CACHE_INVALIDATOR)
    diagnosticsCacheInvalidator: DiagnosticsCacheInvalidator,

    /**
     * Host-owned surface state (TASK_2026_538). Optional and last so every
     * existing positional construction still compiles; absent means v2 tools
     * report `unavailable` and v1 proposals keep the direct webview broadcast.
     */
    @inject(VSCODE_LM_TOOLS_TOKENS.SURFACE_STATE_SERVICE, { isOptional: true })
    private readonly surfaceStateService?: SurfaceStateService,

    /**
     * Session-organization capture port (TASK_2026_580). Optional and last for
     * the same reason as `surfaceStateService`: it is bound only where the
     * SQLite connection is (not VS Code), and absence skips the capture.
     */
    @inject(PLATFORM_TOKENS.SESSION_ORGANIZATION_RECORDER, { isOptional: true })
    private readonly sessionOrganizationRecorder?: ISessionOrganizationRecorder,

    /**
     * The container, for the ONE collaborator looked up per call: the session
     * spawner (TASK_2026_584). This builder is registered in an earlier phase
     * than the chat services the spawner's host adapter needs, so injecting
     * the spawner here would construct it too early in some host. Optional and
     * last for the same reason as `surfaceStateService`; every host registers
     * `PLATFORM_TOKENS.DI_CONTAINER` (precedent: `PtahCliRegistry`).
     */
    @inject(PLATFORM_TOKENS.DI_CONTAINER, { isOptional: true })
    private readonly container?: DependencyContainer,

    @inject(CLI_AGENT_RUNTIME_TOKENS.LANE_LIMIT_LOOKUP, { isOptional: true })
    private readonly laneLimitLookup?: LaneLimitLookupService,

    /**
     * Task-end run reader (TASK_2026_886). Optional and last for the same
     * reason as `surfaceStateService`; absent means `ptah_task_get` omits
     * its `endHook` block.
     */
    @inject(TASK_END_RUN_READER_TOKEN, { isOptional: true })
    private readonly taskEndRunReader?: TaskEndRunReaderLike,

    /**
     * Native Codex chat adapter, read through a narrow port: the live
     * permission level of a session, and the live session id of an MCP
     * caller. Optional (and `null` when the host has no Codex chat), so
     * hosts without it keep SDK-only behavior.
     */
    @inject(CODEX_CHAT_ADAPTER, { isOptional: true })
    private readonly codexChatSessions?: NativeChatSessionReader | null,

    @inject(TASK_END_DETECTOR_TOKEN, { isOptional: true })
    private readonly taskEndDetector?: {
      cachedRepoId(root: string): string | null;
    },
    @inject(TASK_END_CLOSE_OUT_PR_STATUS_TOKEN, { isOptional: true })
    private readonly closeOutPrStatus?: {
      prStatus(
        root: string,
        branch: string,
      ): Promise<{ kind: string; number?: number; url?: string }>;
    },
    @inject(SESSION_ORGANIZATION_STORE_TOKEN, { isOptional: true })
    private readonly taskSessionStore?: {
      listTaskLinks(
        root: string,
        taskIds: readonly string[],
      ): Array<{ sessionId: string }>;
      getOrganization(
        root: string,
        sessionId: string,
      ): { worktreePath?: string; branch?: string } | null;
    },
    @inject(TASK_END_CLOSE_OUT_SERVICE_TOKEN, { isOptional: true })
    private readonly taskCloseOutService?: TaskCloseOutServiceLike,
    @inject(PLATFORM_TOKENS.LIVE_CHAT_SESSION_RESOLVER, { isOptional: true })
    private readonly liveChatSessions?: LiveChatSessionResolver,
    /**
     * Native provider-session chat adapter (e.g. Antigravity), read through the
     * same narrow port as `codexChatSessions`. Optional so existing
     * positional constructor calls keep compiling.
     */
    @inject(PROVIDER_SESSION_CHAT_ADAPTER, { isOptional: true })
    private readonly providerSessionChatSessions?: NativeChatSessionReader | null,
    @inject(TASK_SPECS_TOKENS.TASK_STATUS_TRANSITION_REGISTRY, {
      isOptional: true,
    })
    private readonly taskTransitions?: TaskStatusTransitionRegistry,
    @inject(SDK_SESSION_METADATA_STORE, { isOptional: true })
    private readonly sessionMetadata?: {
      get(sessionId: string): Promise<{ workspaceId?: string } | null>;
    },
    @inject(TASK_SPECS_TOKENS.TASK_DOCTOR, { isOptional: true })
    private readonly taskDoctor?: TaskDoctorService,
    /**
     * Ingested knowledge (TASK_2026_2577, U9 path 2). All three are optional
     * and the namespace reports "not available" unless every one is bound: a
     * search without the project binding would skip U9 limit 1, and one
     * without the decision resolver would skip the release gate.
     */
    @inject(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_SEARCH, { isOptional: true })
    private readonly knowledgeSearch?: IKnowledgeSearch,
    @inject(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_PROJECT_BINDING, {
      isOptional: true,
    })
    private readonly knowledgeBinding?: IKnowledgeProjectBinding,
    @inject(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_RESOLVER, {
      isOptional: true,
    })
    private readonly knowledgeDecisions?: IKnowledgeDecisionResolver,
  ) {
    diagnosticsCacheInvalidator.start();
    this.logger.info('PtahAPIBuilder initialized with 24 namespaces');
  }

  /**
   * True only when both the code-symbol indexer and memory reader were
   * injected (Electron). VS Code/CLI leave these optional tokens unbound,
   * so this is the reliable discriminator for the SQLite-backed tools.
   */
  hasSymbolAndMemoryLayer(): boolean {
    return this.symbolIndexer !== undefined && this.memorySearch !== undefined;
  }

  /**
   * Build the complete Ptah API object with all 22 namespaces.
   *
   * Each namespace builder is wrapped in try/catch so that one failing
   * namespace does not prevent the remaining namespaces (and their tools)
   * from being available. A failed namespace is replaced with a proxy that
   * throws a descriptive error on any method call.
   */
  build(): PtahAPI {
    this.logger.debug('Building Ptah API with all namespaces');
    // Assigned while the object literal evaluates `agent`, then read by the
    // next property. `buildNamespaceSafe` runs the factory immediately.
    let builtAgent: AgentNamespace | undefined;
    // ORDERING CONTRACT (TASK_2026_200, task 3.1) — the session-aware provider
    // MUST be constructed BEFORE any dependency bag, and every bag MUST carry
    // it. It previously sat below `coreDeps`, so `coreDeps` was built without a
    // provider at all and the `workspace` + `search` namespaces silently
    // answered for the process-global active folder instead of the calling
    // session's root (context.md §2). Do not move this construction back down,
    // and do not add a bag above it.
    //
    // Session-aware provider: `getWorkspaceRoot()` prefers the calling session's
    // workspace over the process-global active folder. Path-resolving agent
    // namespaces use this so a relative path resolves against the right
    // workspace when multiple workspaces are open in Electron.
    //
    // NOTE: deliberately NOT registered globally against
    // `PLATFORM_TOKENS.WORKSPACE_PROVIDER` — the same singletons serve non-MCP
    // callers (webview RPC, watchers, indexer warm-up) that have no caller
    // session id to resolve against (context.md §4 "Alternative considered",
    // research-report.md §6 — both reject global registration).
    const sessionAwareWorkspaceProvider = buildSessionAwareWorkspaceProvider(
      this.workspaceProvider,
      () => this.resolveSessionWorkspaceRoot(),
    );

    const coreDeps = {
      workspaceAnalyzer: this.workspaceAnalyzer,
      contextOrchestration: this.contextOrchestration,
      workspaceProvider: sessionAwareWorkspaceProvider,
      fileSystemProvider: this.fileSystemProvider,
    };

    const systemDeps = {
      fileSystemManager: this.fileSystemManager,
      workspaceProvider: sessionAwareWorkspaceProvider,
      fileSystemProvider: this.fileSystemProvider,
    };

    const analysisDeps = {
      contextOptimizer: this.contextOptimizer,
      monorepoDetector: this.monorepoDetector,
      dependencyAnalyzer: this.dependencyAnalyzer,
      relevanceScorer: this.relevanceScorer,
      tokenCounter: this.tokenCounter,
      workspaceIndexer: this.workspaceIndexer,
      projectDetector: this.projectDetector,
      workspaceAnalyzer: this.workspaceAnalyzer,
      contextEnrichment: this.contextEnrichment,
      dependencyGraph: this.dependencyGraph,
      workspaceProvider: sessionAwareWorkspaceProvider,
      // Containment boundary of `enrichFile`: the host's own roots plus the
      // root the host bound to the caller's lane credential, so a root the
      // caller declared in its MCP URL never widens it.
      getHostWorkspaceRoots: () => this.getCallerReadRoots(),
      fileSystemProvider: this.fileSystemProvider,
      logger: this.logger,
    };

    const astDeps = {
      treeSitterParser: this.treeSitterParser,
      astAnalysis: this.astAnalysis,
      fileSystemProvider: this.fileSystemProvider,
      workspaceProvider: sessionAwareWorkspaceProvider,
      // As in `analysisDeps`: the containment boundary of every AST read.
      getHostWorkspaceRoots: () => this.getCallerReadRoots(),
    };
    const getWorkspaceRootLazy = () => this.getWorkspaceRoot();
    const orchestrationDeps = {
      get workspaceRoot() {
        return getWorkspaceRootLazy();
      },
    };

    const ast = this.buildNamespaceSafe('ast', () =>
      buildAstNamespace(astDeps),
    );
    const code = this.buildNamespaceSafe('code', () =>
      buildCodeNamespace({
        getCodeSymbolSearch: () => this.codeSymbolReader,
        getMemorySearch: () => this.memorySearch,
        getMemoryRoot: () => this.getMemoryWorkspaceRoot(),
        getSymbolIndexer: () => this.symbolIndexer,
        getWorkspaceRoot: () => this.getWorkspaceRoot(),
        getHostWorkspaceRoots: () => this.getHostWorkspaceRoots(),
        // `grep` and `readSymbol` read the caller's own tree, as the direct
        // tools do; a reindex keeps to the host roots above.
        getNavReadRoots: () => this.getCallerReadRoots(),
        getNavWorkspaceRoot: () => this.resolveSessionWorkspaceRoot(),
        analyze: (absolutePath) => ast.analyze(absolutePath),
        logger: this.logger,
      }),
    );

    return {
      workspace: this.buildNamespaceSafe('workspace', () =>
        buildWorkspaceNamespace(coreDeps),
      ),
      search: this.buildNamespaceSafe('search', () =>
        buildSearchNamespace(coreDeps),
      ),
      diagnostics: this.buildNamespaceSafe('diagnostics', () =>
        buildDiagnosticsNamespace(
          this.diagnosticsProvider,
          sessionAwareWorkspaceProvider,
        ),
      ),
      files: this.buildNamespaceSafe('files', () =>
        buildFilesNamespace(systemDeps),
      ),
      context: this.buildNamespaceSafe('context', () =>
        buildContextNamespace(analysisDeps),
      ),
      project: this.buildNamespaceSafe('project', () =>
        buildProjectNamespace(analysisDeps),
      ),
      relevance: this.buildNamespaceSafe('relevance', () =>
        buildRelevanceNamespace(analysisDeps),
      ),
      dependencies: this.buildNamespaceSafe('dependencies', () =>
        buildDependencyNamespace(analysisDeps),
      ),
      ast,
      ide: this.buildNamespaceSafe('ide', () =>
        // The desktop host answers definitions from the symbol index, so a
        // definition lookup (direct tool or execute_code) starts the lazy
        // freshness check without waiting on it (TASK_2026_559).
        buildIDENamespace(this.resolveIDECapabilities(), {
          onDefinitionLookup: () => startIndexFreshnessCheck(code, this.logger),
        }),
      ),
      orchestration: this.buildNamespaceSafe('orchestration', () =>
        buildOrchestrationNamespace(orchestrationDeps),
      ),
      agent: (builtAgent = this.buildNamespaceSafe('agent', () =>
        buildAgentNamespace({
          getMessageCoordinator: () =>
            this.container?.isRegistered(
              CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_COORDINATOR,
              true,
            )
              ? this.container.resolve<AgentMessageCoordinator>(
                  CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_COORDINATOR,
                )
              : undefined,
          agentProcessManager: this.agentProcessManager,
          cliDetectionService: this.cliDetectionService,
          getRouteRecordReader: () => resolveRouteDecideService(this.container),
          resolveModel: (...args) =>
            this.container?.resolve(AgentSpawnEnvironment).resolveModel(...args)
              .model,
          getWorkspaceRoot: () => this.getWorkspaceRoot(),
          // No `os.homedir()` fallback, unlike `getWorkspaceRoot` above —
          // matches `resolveLaneOutcomeReader()`'s own root below, so local
          // limit evidence scopes stop records and outcome rows the same way.
          getScopedWorkspaceRoot: () => this.resolveSessionWorkspaceRoot(),
          // Same key and default as the router's `LaneHealthBreakerSetting`:
          // only an explicit `false` turns the breaker off.
          isHealthBreakerEnabled: () => {
            try {
              return (
                this.workspaceProvider.getConfiguration<unknown>(
                  'ptah',
                  'agentOrchestration.laneHealthBreaker',
                ) !== false
              );
            } catch {
              // degradation-audit: optional-capability - unreadable settings keep the
              // breaker at its default (on), the same as the router.
              return true;
            }
          },
          resolveSessionId: (tabIdOrSessionId: string) => {
            try {
              if (this.liveChatSessions) {
                const result = this.liveChatSessions.resolve(tabIdOrSessionId);
                return result.kind === 'resolved'
                  ? result.session.sessionId
                  : tabIdOrSessionId;
              }
              const rec =
                this.sdkSessionLifecycleManager?.find(tabIdOrSessionId);
              return (
                rec?.realSessionId ??
                this.resolveNativeCallerId(tabIdOrSessionId)
              );
            } catch {
              return this.liveChatSessions
                ? tabIdOrSessionId
                : this.resolveNativeCallerId(tabIdOrSessionId);
            }
          },
          getParentLevel: (tabIdOrSessionId: string) => {
            if (this.liveChatSessions) {
              const result = this.liveChatSessions.resolve(tabIdOrSessionId);
              return result.kind === 'resolved'
                ? (result.session.permissionLevel ?? 'plan')
                : 'plan';
            }
            return parentLanePermission(
              tabIdOrSessionId,
              this.sdkSessionLifecycleManager,
              this.codexChatSessions ?? undefined,
              this.providerSessionChatSessions ?? undefined,
            );
          },
          // Both the raw id and the id of a native chat tab are checked.
          // A host without a session spawner has no child sessions.
          isChildCaller: (tabIdOrSessionId: string) => {
            const spawner = this.resolveSessionSpawner();
            return (
              spawner !== undefined &&
              (spawner.isChildSession(tabIdOrSessionId) ||
                spawner.isChildSession(
                  this.resolveNativeCallerId(tabIdOrSessionId),
                ))
            );
          },
          getProjectGuidance: async () => {
            if (!this.enhancedPromptsService) return undefined;
            try {
              const workspacePath = this.getWorkspaceRoot();
              const content =
                await this.enhancedPromptsService.getProjectGuidanceContent(
                  workspacePath,
                );
              return content ?? undefined;
            } catch {
              // degradation-audit: optional-capability - project guidance is an
              // optional add-on already gated by the enhancedPromptsService
              // presence check above; a read failure degrades to no extra
              // guidance rather than failing session setup.
              return undefined;
            }
          },
          getPluginPaths: async () => {
            if (!this.pluginLoader) return undefined;
            // The layered policy, so a global ON opt-in plugin reaches the
            // spawned agent; an unreadable policy yields no plugin paths
            // (restrictive) and is logged by the helper. No workspace fallback
            // to the home directory: `undefined` reads the active workspace.
            return resolveEffectivePluginPaths(
              this.pluginLoader,
              this.resolveSessionWorkspaceRoot(),
              this.logger,
            );
          },
          getPtahCliRegistry: () => {
            return this.ptahCliRegistry;
          },
          // The ONE wiring point for `ptah_agent_report`: there is a single
          // `buildAgentNamespace` call in the workspace, behind a single DI
          // singleton, so this is wired once rather than per host.
          deliverAgentReport: async (input) => {
            if (!this.agentReportRouter) {
              throw new Error(
                'Agent reporting is unavailable: the CLI agent runtime is not ' +
                  'registered in this host, so there is no router to deliver ' +
                  'the report. Register cli-agent-runtime services during ' +
                  'container setup.',
              );
            }
            return this.agentReportRouter.deliver(input);
          },
          resolveAgentRole: async (workspaceRoot, role) => {
            if (!this.agentRoleResolver) {
              throw new Error(
                'Agent roles are unavailable: the CLI agent runtime is not ' +
                  'registered in this host, so there is no role resolver. ' +
                  'Register cli-agent-runtime services during container setup.',
              );
            }
            return this.agentRoleResolver.resolve(workspaceRoot, role);
          },
          listAgentRoles: async (workspaceRoot) => {
            if (!this.agentRoleResolver) {
              return [];
            }
            return this.agentRoleResolver.listRoles(workspaceRoot);
          },
          getLaneLimits: this.laneLimitLookup?.lookup.bind(
            this.laneLimitLookup,
          ),
          getLaneOutcomeReader: () => this.resolveLaneOutcomeReader(),
          getDisabledClis: () => {
            return (
              this.workspaceProvider.getConfiguration<string[]>(
                'ptah',
                'agentOrchestration.disabledClis',
                [],
              ) ?? []
            );
          },
          getPreferredAgentOrder: () => {
            return (
              this.workspaceProvider.getConfiguration<string[]>(
                'ptah.agentOrchestration',
                'preferredAgentOrder',
                [],
              ) ?? []
            );
          },
          logger: this.logger,
        }),
      )),
      route: this.buildNamespaceSafe('route', () => {
        if (builtAgent === undefined) {
          throw new Error(
            'ptah.route requires ptah.agent, which was not built',
          );
        }
        const policy = new SpawnRoutingPolicySetting({
          getConfiguration: (...args) => {
            try {
              return sessionAwareWorkspaceProvider.getConfiguration(...args);
            } catch (error) {
              this.logger.debug(
                'Spawn routing policy read failed. Using advise.',
              );
              throw error;
            }
          },
        });
        return buildRouteNamespace({
          agent: builtAgent,
          isUserPinRecordingActive: () =>
            this.container?.isRegistered(
              Symbol.for('LaneRoutingUserPinRecording'),
              true,
            ) === true,
          readUserLaneInventory: () =>
            userLaneInventory(
              this.workspaceProvider.getConfiguration<
                Parameters<typeof userLaneInventory>[0]
              >('ptah', 'ptahCliAgents', []) ?? [],
            ),
          readSpawnRoutingPolicy: () => policy.read(),
          childSession: {
            canStart: () =>
              this.resolveSessionSpawner()?.canStart(
                this.resolveChildSessionCallerId(),
              ) ?? {
                ok: false,
                code: 'chat-runtime-unavailable',
                reason: 'session spawner unavailable',
              },
            isNamedAccountParent: async () => {
              try {
                return (
                  (await this.resolveSessionSpawner()?.isNamedAccountParent?.(
                    this.resolveChildSessionCallerId(),
                    getWorkspaceRootLazy(),
                  )) ?? false
                );
              } catch {
                // degradation-audit: optional-capability — unknown is the
                // same risk as named: a card with no model always starts.
                return true;
              }
            },
          },
          container: this.container,
          hasIDECapabilities: this.ideCapabilities !== undefined,
        });
      }),
      git: this.buildNamespaceSafe('git', () =>
        buildGitNamespace({
          getWorkspaceRoot: getWorkspaceRootLazy,
          onWorktreeChanged: this.buildWorktreeChangeHandler(),
          resolveCallerSessionId: () => this.resolveCallerLiveSessionId(),
          recordWorktreeForCaller: (record) =>
            this.recordWorktreeForCaller(record),
        }),
      ),
      json: this.buildNamespaceSafe('json', () =>
        buildJsonNamespace({
          fileSystemProvider: this.fileSystemProvider,
          workspaceProvider: sessionAwareWorkspaceProvider,
        }),
      ),
      browser: this.buildNamespaceSafe('browser', () =>
        buildBrowserNamespace({
          capabilities: this.resolveBrowserCapabilities(),
          getAllowLocalhost: () =>
            this.workspaceProvider.getConfiguration<boolean>(
              'ptah',
              'browser.allowLocalhost',
              false,
            ) ?? false,
          getWorkspaceRoots: () => this.getHostWorkspaceRoots(),
          profileHost: this.container?.isRegistered(
            BROWSER_PROFILE_HOST_TOKEN,
            true,
          )
            ? this.container.resolve<BrowserProfileHost>(
                BROWSER_PROFILE_HOST_TOKEN,
              )
            : undefined,
        }),
      ),
      desktop: this.buildNamespaceSafe('desktop', () =>
        buildDesktopNamespace({
          capabilities: this.container?.isRegistered(
            DESKTOP_CAPABILITIES_TOKEN,
            true,
          )
            ? this.container.resolve<IDesktopCapabilities>(
                DESKTOP_CAPABILITIES_TOKEN,
              )
            : undefined,
        }),
      ),
      skill: this.buildNamespaceSafe('skill', () =>
        buildSkillNamespace({
          getSkillsRoot: () => path.join(os.homedir(), '.ptah', 'skills'),
        }),
      ),
      webSearch: this.buildNamespaceSafe('webSearch', () => {
        const service = new WebSearchService({
          secretStorage: this.secretStorage,
          workspaceProvider: this.workspaceProvider,
          logger: this.logger,
        });
        // An explicit surface: execute_code lists the methods named here
        // and never the fields or private methods of the service.
        return {
          search: (
            query: string,
            options?: Parameters<WebSearchService['search']>[1],
          ) => service.search(query, options),
        };
      }),
      memory: this.buildNamespaceSafe('memory', () =>
        buildMemoryNamespace({
          getMemorySearch: () => this.memorySearch,
          getMemoryUsageRecorder: () => this.memoryUsageRecorder,
          logger: this.logger,
          getMemoryStore: () => this.memoryStore,
          getMemoryWriter: () => this.memoryWriter,
          getWorkspaceRoot: () => this.getMemoryWorkspaceRoot(),
        }),
      ),
      corpus: this.buildNamespaceSafe('corpus', () =>
        buildCorpusNamespace({
          getKnowledgeAgent: () => this.knowledgeAgent,
          getWorkspaceRoot: () => this.getMemoryWorkspaceRoot(),
        }),
      ),
      knowledge: this.buildNamespaceSafe('knowledge', () =>
        buildKnowledgeNamespace({
          getKnowledgeSearch: () => this.knowledgeSearch,
          getKnowledgeBinding: () => this.knowledgeBinding,
          getKnowledgeDecisions: () => this.knowledgeDecisions,
          getWorkspaceRoot: () => this.getWorkspaceRoot(),
          logger: this.logger,
        }),
      ),
      code,
      tasks: this.buildNamespaceSafe('tasks', () =>
        buildTasksNamespace({
          getWriter: () => this.taskWriter,
          onStatusTransition: (event) => this.taskTransitions?.notify(event),
          onTaskCreated: (event) => this.linkTaskForCaller(event),
          getIndex: () => this.taskIndex,
          getWorkspaceRoot: () => this.getWorkspaceRoot(),
          getEndHookReader: () => this.taskEndRunReader,
          getSessionWorktree: (callerSessionId) =>
            this.resolveCallerWorktreePath(callerSessionId),
          getCloseOutService: () => this.taskCloseOutService,
          taskDoctor: this.taskDoctor,
          getRepoId: () =>
            this.taskEndDetector?.cachedRepoId(this.getWorkspaceRoot()) ?? null,
          getLinks: (root, taskId) =>
            this.taskSessionStore
              ?.listTaskLinks(root, [taskId])
              .map((link) => ({
                sessionId: link.sessionId,
                ...this.taskSessionStore?.getOrganization(root, link.sessionId),
              })) ?? [],
          getPrStatus: (root, branch) =>
            this.closeOutPrStatus?.prStatus(root, branch) ??
            Promise.resolve({ kind: 'unknown' }),
          readPhaseState: (root, taskId) => readTaskPhaseState(root, taskId),
          allowRemoval: () =>
            this.workspaceProvider.getConfiguration<unknown>(
              'ptah',
              'taskCloseOut.autoRemoveMergedWorktreeAndBranch',
              false,
            ) === true,
          autoCloseSessions: () =>
            this.workspaceProvider.getConfiguration<unknown>(
              'ptah',
              'agentSessions.autoClearFinished',
              false,
            ) === true,
          logger: this.logger,
        }),
      ),
      cron: this.buildNamespaceSafe('cron', () =>
        buildCronNamespace({
          getService: () => this.resolveCronJobService(),
          // The caller id can be a tab id; a job records the canonical session.
          getSessionId: () => this.resolveCallerLiveSessionId(),
          // Not `getWorkspaceRoot()`: its home-directory fallback must never
          // become the workspace of a scheduled job.
          getWorkspaceRoot: () => this.resolveSessionWorkspaceRoot(),
        }),
      ),
      sessionOrganization: this.buildNamespaceSafe('sessionOrganization', () =>
        buildSessionOrganizationNamespace({
          resolveCallerSessionId: () => this.resolveCallerLiveSessionId(),
          resolveNamedSessionId: (id) => this.resolveNamedSessionId(id),
          getRecorder: () => this.sessionOrganizationRecorder,
          getWorkspaceRootHint: () => this.resolveSessionWorkspaceRoot(),
        }),
      ),
      harness: this.buildNamespaceSafe('harness', () => {
        if (!this.pluginLoader) {
          throw new Error(
            'SDK_PLUGIN_LOADER not registered — harness namespace requires the plugin loader',
          );
        }
        const webviewManager = this.webviewManager;
        return buildHarnessNamespace({
          pluginLoader: this.pluginLoader,
          mcpRegistry: new McpRegistryProvider(this.logger),
          skillsDirectory: this.skillsShApiClient,
          // Same installer that backs the marketplace MCP directory and
          // harness:apply, so an agent-initiated install records the same
          // intent in ~/.ptah/mcp-installed.json, which the MCP gateway
          // serves. No config file is written.
          mcpInstaller: new McpInstallService(
            this.harnessReconciler ?? null,
            undefined,
            {
              // #1506: every install on this instance comes from an agent
              // tool call, so a stdio command is recorded as pending and the
              // gateway does not spawn it before the user allows it. Set
              // here, where the host builds the namespace: the agent passes
              // tool arguments only and cannot reach this value.
              provenance: 'agent',
              onIntentsChanged: () => {
                if (this.container) refreshBoundMcpGateway(this.container);
              },
            },
          ),
          getWorkspaceRoot: () => this.getWorkspaceRoot(),
          // Same root source as `getPluginPaths`: never the home fallback.
          getPolicyWorkspaceRoot: () => this.resolveSessionWorkspaceRoot(),
          getCallerSdkSessionId: () => this.resolveCallerLiveSessionId(),
          getProposingTurnStartedAt: (sessionId, workspaceRoot) => {
            if (!workspaceRoot) {
              return { release: () => undefined };
            }
            const token = PLATFORM_TOKENS.HARNESS_PROPOSAL_STORE;
            if (!this.container?.isRegistered(token, true)) {
              throw new Error(
                'Harness proposal store is unavailable; retry when the host is ready.',
              );
            }
            return this.container
              .resolve<IHarnessProposalStore>(token)
              .captureProposingTurnStartedAt(sessionId, workspaceRoot);
          },
          saveProposal: (
            sessionId,
            update,
            complete,
            turnStartedAt,
            workspaceRoot,
          ) => {
            const token = PLATFORM_TOKENS.HARNESS_PROPOSAL_STORE;
            if (!this.container?.isRegistered(token, true)) {
              throw new Error(
                'Harness proposal store is unavailable; retry when the host is ready.',
              );
            }
            return this.container
              .resolve<IHarnessProposalStore>(token)
              .save(sessionId, update, complete, turnStartedAt, workspaceRoot);
          },
          broadcast: (type, payload) => {
            if (!webviewManager) {
              this.logger.debug(
                '[PtahAPIBuilder] WebviewManager not registered, skipping harness broadcast',
              );
              return;
            }
            void webviewManager.broadcastMessage(type, payload);
          },
          logger: this.logger,
        });
      }),
      dashboard: withAppsNamespaceProfile(
        'dashboard',
        this.buildNamespaceSafe('dashboard', () => {
          // Captured exactly as the harness namespace above does it: the
          // callback outlives this call and must not re-read the field.
          const webviewManager = this.webviewManager;
          const surfaceStateService = this.surfaceStateService;
          return buildDashboardNamespace({
            // With the surface service, v1 proposals are stored per session and
            // pushed as `surface:updated` (plan Component 11). Without it
            // (defensive), `createDashboardBroadcast` keeps the pre-538 direct
            // `dashboard:spec-proposed` push so v1 never regresses; an absent
            // manager there is a `no-surface` SUCCESS (TASK_2026_493 rev. 1).
            broadcast: surfaceStateService
              ? createDashboardSurfaceBridge(surfaceStateService)
              : createDashboardBroadcast(() => webviewManager, this.logger),
            logger: this.logger,
          });
        }),
        getCallerToolProfile,
      ),
      surface: withAppsNamespaceProfile(
        'surface',
        this.buildNamespaceSafe('surface', () =>
          buildSurfaceNamespace({
            service: this.surfaceStateService,
            logger: this.logger,
          }),
        ),
        getCallerToolProfile,
      ),
      session: this.buildNamespaceSafe('session', () =>
        buildSessionNamespace({
          getSpawner: () => this.resolveSessionSpawner(),
          getHandoff: () => this.resolveSessionHandoff(),
          getCallerSessionId: () => this.resolveChildSessionCallerId(),
          onWorktreeChanged: this.buildWorktreeChangeHandler(),
        }),
      ),
      help: buildHelpMethod({ getCallerToolProfile }),
    };
  }

  /**
   * Safely build a namespace, catching any errors during construction.
   *
   * If a namespace builder throws (e.g., missing dependency, initialization error),
   * the failure is logged and a proxy is returned that throws descriptive errors
   * when any method is called. This prevents one broken namespace from killing
   * all 21 MCP tools.
   *
   * @param name - Namespace name for logging (e.g., 'workspace', 'ide')
   * @param builder - Factory function that builds the namespace
   * @returns The built namespace, or a proxy that throws on access
   */
  private buildNamespaceSafe<T extends object>(
    name: string,
    builder: () => T,
  ): T {
    try {
      return builder();
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[PtahAPIBuilder] Failed to build '${name}' namespace: ${errorMessage}. ` +
          `The namespace reports itself as unavailable.`,
        'PtahAPIBuilder',
      );
      return buildUnavailableNamespace(name) as unknown as T;
    }
  }

  /**
   * Get workspace root, preferring the active SDK session's projectPath.
   *
   * Resolution order:
   * 1. Active session's projectPath (per-session accuracy for multi-workspace)
   * 2. IWorkspaceProvider.getWorkspaceRoot() (platform-level: active editor folder or Electron active folder)
   * 3. Empty string (never process.cwd() — that's the app installation directory)
   *
   * This ensures MCP tools (ptah_agent_spawn, git worktrees, orchestration) operate
   * in the correct project directory even when multiple workspaces are open in Electron
   * or multiple sessions target different workspace folders.
   */
  private getWorkspaceRoot(): string {
    return this.resolveSessionWorkspaceRoot() ?? os.homedir();
  }

  /** A lane can declare its working folder, including a linked checkout. */
  private getMemoryWorkspaceRoot(): string {
    const declared = getCallerWorkspaceRoot();
    if (declared === undefined) return this.resolveSessionWorkspaceRoot() ?? '';
    if (!path.isAbsolute(declared) || declared.split(/[\\/]/).includes('..')) {
      return '';
    }
    const roots = this.getHostWorkspaceRoots().filter(path.isAbsolute);
    if (roots.includes(declared)) return declared;
    const parents = roots.filter((root) => isPathWithinRoots(declared, [root]));
    if (
      parents.length &&
      !parents.some((root) => this.isMemoryFolderUnder(declared, root))
    ) {
      return '';
    }
    // A nested worktree can belong to an unrelated repository. Authorize
    // its storage key independently, including when the open root is linked.
    const mapped = checkoutMemoryRoot(declared);
    if (mapped === declared) return parents.length ? declared : '';
    const authorized = roots.some((root) =>
      this.isMemoryFolderUnder(mapped, checkoutMemoryRoot(root), true),
    );
    return authorized ? declared : '';
  }

  /** Lexical containment alone allows a symlink or junction to leave the root. */
  private isMemoryFolderUnder(
    folder: string,
    root: string,
    allowMissing = false,
  ): boolean {
    if (!isPathWithinRoots(folder, [root])) return false;
    let current = root;
    try {
      for (const part of path.relative(root, folder).split(path.sep)) {
        current = path.join(current, part);
        const stat = fs.lstatSync(current, { throwIfNoEntry: false });
        // The corresponding folder may exist only on the lane's branch.
        if (!stat) return allowMissing;
        if (!stat.isDirectory()) return false;
      }
      return true;
    } catch {
      // degradation-audit: optional-capability - refuse an unverifiable root.
      return false;
    }
  }

  /**
   * Session-aware workspace root, or `undefined` when neither a session nor a
   * platform workspace resolves. Unlike {@link getWorkspaceRoot} this does NOT
   * fall back to the home directory — path-resolving namespaces need the
   * `undefined` so a relative path against a missing workspace surfaces a clear
   * "No workspace folder open" error instead of silently resolving under $HOME.
   *
   * Resolution order:
   * 1. The workspace root the caller DECLARED in its MCP URL
   *    (`/workspace/{root}` — the only identity an external caller has;
   *    TASK_2026_364 Batch C wired the tier Batch A left open here).
   * 2. The workspace of the session that issued THIS MCP call, resolved from
   *    the request-scoped caller session id (concurrency-safe: bound to the
   *    exact caller, not whichever session is globally most-recently-active).
   * 3. IWorkspaceProvider.getWorkspaceRoot() (global active folder).
   */
  private resolveSessionWorkspaceRoot(): string | undefined {
    const mgr = this.sdkSessionLifecycleManager;
    return resolveWorkspaceRootWithPrecedence({
      getCallerWorkspaceRoot,
      getCallerSessionId,
      getSessionWorkspace: (id) => mgr?.getSessionWorkspace(id),
      getProviderRoot: () => this.workspaceProvider.getWorkspaceRoot(),
    });
  }

  /**
   * Workspace roots the host itself recorded: the session-derived root
   * (caller session → platform provider, with the
   * caller-declared tier left out) and the platform's open folders. A
   * caller-declared root (an MCP URL segment, so caller input) is never in
   * this list unless the host recorded the same root itself.
   */
  private getHostWorkspaceRoots(): string[] {
    const mgr = this.sdkSessionLifecycleManager;
    const sessionRoot = resolveWorkspaceRootWithPrecedence({
      getCallerSessionId,
      getSessionWorkspace: (id) => mgr?.getSessionWorkspace(id),
      getActiveSessionWorkspace: () => mgr?.getActiveSessionWorkspace(),
      getProviderRoot: () => this.workspaceProvider.getWorkspaceRoot(),
    });
    return [
      ...(sessionRoot ? [sessionRoot] : []),
      ...this.workspaceProvider.getWorkspaceFolders(),
    ].filter((root) => typeof root === 'string' && root.trim() !== '');
  }

  /**
   * Roots the path-taking AST and context reads may read for the current
   * caller: {@link getHostWorkspaceRoots} plus the working directory the host
   * bound to the caller's lane credential at spawn time. That root is read
   * from the call's own context, so another lane's root is never included.
   */
  private getCallerReadRoots(): string[] {
    const spawnRoot = getCallerSpawnRoot();
    const hostRoots = this.getHostWorkspaceRoots();
    return spawnRoot ? [...hostRoots, spawnRoot] : hostRoots;
  }

  /**
   * The MCP caller id that child-session start and its route eligibility
   * check both use: a native Codex tab id becomes its live thread id, and any
   * other caller id passes through unchanged.
   */
  private resolveChildSessionCallerId(): string | undefined {
    const raw = getCallerSessionId();
    return raw ? this.resolveNativeCallerId(raw) : raw;
  }

  private resolveNativeCallerId(raw: string): string {
    try {
      return (
        this.codexChatSessions?.resolveLiveSessionId?.(raw) ??
        this.providerSessionChatSessions?.resolveLiveSessionId?.(raw) ??
        raw
      );
    } catch (error: unknown) {
      // degradation-audit: reported - preserve the transport-bound caller when lookup fails.
      this.logger.debug(
        '[PtahAPIBuilder] Native chat caller lookup failed',
        error,
      );
      return raw;
    }
  }

  private resolveCallerLiveSessionId(): string | undefined {
    return this.resolveCallerLiveSession()?.sessionId;
  }

  /**
   * The SDK session id of a session the caller names (a chat tab id, as every
   * `ptah_session_*` tool prints it), or the id unchanged when it is not a live
   * tab, so an SDK id passes through. Only an identifier is translated: the
   * recorder still decides whether the caller may act on it.
   */
  private resolveNamedSessionId(id: string): string {
    return (
      this.resolveChildSdkSessionId(id) ??
      this.resolveLiveSession(id)?.sessionId ??
      id
    );
  }

  /**
   * The SDK id of a child the caller started, by the tab id `ptah_session_start`
   * returned. Unlike the live-tab lookup this also finds a child that has ended
   * or whose tab was closed, as long as the spawner's registry still holds it
   * (the last ended children of this process). The spawner's own owner check
   * applies: a child of another session is not found. `undefined` otherwise.
   */
  private resolveChildSdkSessionId(id: string): string | undefined {
    // The id the child paths use: a native Codex or provider tab maps to its
    // live thread id, under which its children are registered.
    const caller = this.resolveChildSessionCallerId();
    if (!caller) return undefined;
    try {
      const status = this.resolveSessionSpawner()?.status({
        callerSessionId: caller,
        childSessionId: id,
      });
      const child = status?.ok ? status.children[0] : undefined;
      // `status` follows a handoff to the latest successor. Accept only the
      // record that was named, so a handed-off predecessor is never swapped
      // for its successor (whose link would then be removed instead).
      return child && (child.childSessionId === id || child.sdkSessionId === id)
        ? child.sdkSessionId
        : undefined;
    } catch (error: unknown) {
      // degradation-audit: reported - the id is then checked as given, which
      // the lineage check refuses when it is not an SDK id.
      this.logger.debug(
        `[PtahAPIBuilder] Spawner lookup of named session ${id} failed`,
        error,
      );
      return undefined;
    }
  }

  /** Resolve the authenticated caller and retain the host's workspace attribution. */
  private resolveCallerLiveSession():
    { sessionId: string; workspaceRoot?: string } | undefined {
    return this.resolveLiveSession(getCallerSessionId());
  }

  private resolveLiveSession(
    callerId: string | undefined,
  ): { sessionId: string; workspaceRoot?: string } | undefined {
    if (!callerId) {
      return undefined;
    }
    let realSessionId: string | undefined;
    try {
      if (this.liveChatSessions) {
        const result = this.liveChatSessions.resolve(callerId);
        if (result.kind === 'resolved') {
          if (!result.session.sessionIdIsProvisional) return result.session;
          this.logger.debug(
            `[PtahAPIBuilder] MCP caller ${callerId} is awaiting a session id`,
          );
          return undefined;
        }
        this.logger.debug(
          `[PtahAPIBuilder] MCP caller ${callerId} is ${result.kind}`,
        );
        return undefined;
      }
      const sdk = this.sdkSessionLifecycleManager;
      const sdkSessionId = sdk?.find(callerId)?.realSessionId;
      if (sdk && sdkSessionId) {
        return {
          sessionId: sdkSessionId,
          workspaceRoot: sdk.getSessionWorkspace(callerId),
        };
      }
      realSessionId =
        this.codexChatSessions?.resolveLiveSessionId?.(callerId) ??
        this.providerSessionChatSessions?.resolveLiveSessionId?.(callerId) ??
        undefined;
    } catch (error: unknown) {
      // degradation-audit: reported - the lookup error is debug-logged below,
      // and undefined becomes an explicit unattributed-caller result for the agent.
      this.logger.debug(
        `[PtahAPIBuilder] Resolving the live session id of MCP caller ${callerId} failed; caller not attributed`,
        error,
      );
      return undefined;
    }
    if (!realSessionId) {
      this.logger.debug(
        `[PtahAPIBuilder] MCP caller ${callerId} has no live session id; caller not attributed`,
      );
      return undefined;
    }
    return { sessionId: realSessionId };
  }

  /**
   * Record a worktree an agent's `ptah_git_worktree_add` created on the
   * calling session. The only MCP worktree capture path (L15): the shared
   * change handler below records nothing. Never throws: the recorder's
   * contract is never-throw, and a faulty recorder is logged here so the git
   * namespace can keep reporting the add as the success it was.
   */
  /**
   * Link a newly created task to the session that created it
   * (TASK_2026_2415). Resolves the caller's own canonical session id and
   * workspace root rather than trusting the raw event fields, which can be a
   * worktree path (`ptah_task_create({ worktreePath })`) or a webview tab
   * id that `SessionOrganizationStore` does not key rows by. A child MCP
   * root is its worktree, so use metadata.workspaceId to find the row
   * the recorder stored under the main repository root. When an
   * explicit `worktreePath` was requested, only link if it matches the
   * caller's own registered worktree — otherwise a session in one worktree
   * could link a task created inside a different one. Never throws: a link
   * failure must not turn an already-committed task creation into an error.
   */
  private async linkTaskForCaller(event: {
    taskId: string;
    worktreePath?: string;
  }): Promise<void> {
    try {
      const liveSessionId = this.resolveCallerLiveSessionId();
      if (!liveSessionId) return;
      const sessionRoot = this.resolveSessionWorkspaceRoot();
      let root = sessionRoot;
      try {
        const metadata = await this.sessionMetadata?.get(liveSessionId);
        root = metadata?.workspaceId?.trim() || sessionRoot;
      } catch (error: unknown) {
        // degradation-audit: reported - the session root can still identify the caller's row.
        this.logger.debug(
          '[PtahAPIBuilder] Metadata lookup failed, using the session root for task linking',
          error,
        );
      }
      if (!root) return;
      const callerWorktreePath = this.taskSessionStore?.getOrganization(
        normalizeWorkspaceRoot(root),
        liveSessionId,
      )?.worktreePath;
      if (!callerWorktreePath) {
        this.logger.debug(
          `[PtahAPIBuilder] No registered worktree for session ${liveSessionId}, skipping link for task ${event.taskId}`,
        );
        return;
      }
      if (
        event.worktreePath &&
        this.canonicalWorktreePath(callerWorktreePath) !==
          this.canonicalWorktreePath(event.worktreePath)
      ) {
        return;
      }
      this.sessionOrganizationRecorder?.linkTask({
        sessionId: liveSessionId,
        workspaceRootHint: root,
        taskId: event.taskId,
        role: 'primary',
        source: 'agent',
      });
    } catch (error: unknown) {
      this.logger.debug(
        `[PtahAPIBuilder] Task-creation session link failed for task ${event.taskId}`,
        error,
      );
    }
  }

  /**
   * The worktree the calling session is linked to, for the tasks namespace's
   * D15 default-root guard (0f.7). Uses the authenticated caller's canonical
   * session id and verifies the persisted organization partition against the
   * host-attributed workspace. An unbound store, a caller without a session
   * identity, or a confirmed absent link leaves the guard inactive. Failed
   * attribution or lookup throws so the guard requires an explicit worktree path.
   */
  private async resolveCallerWorktreePath(
    callerSessionId: string | undefined,
  ): Promise<string | null> {
    const store = this.taskSessionStore;
    if (!store) return null;
    if (!getCallerSessionId() && !callerSessionId?.trim()) return null;
    try {
      const session = this.resolveCallerLiveSession();
      if (!session?.sessionId)
        throw new Error('Could not attribute the caller to a live session');
      if (!session.workspaceRoot?.trim()) {
        throw new Error('Could not resolve the caller session workspace');
      }
      const metadata = await this.sessionMetadata?.get(session.sessionId);
      const persistedRoot = metadata?.workspaceId;
      if (
        !persistedRoot?.trim() ||
        this.canonicalWorktreePath(persistedRoot) !==
          this.canonicalWorktreePath(session.workspaceRoot)
      ) {
        throw new Error(
          'Could not verify the caller session organization partition',
        );
      }
      // The writer keys by the persisted spelling, even when the live runtime
      // supplies an equivalent Windows path with different directory casing.
      return (
        store.getOrganization(
          normalizeWorkspaceRoot(persistedRoot),
          session.sessionId,
        )?.worktreePath ?? null
      );
    } catch (error: unknown) {
      this.logger.debug(
        '[PtahAPIBuilder] Caller worktree lookup for the task guard failed',
        error,
      );
      throw error;
    }
  }

  /**
   * Canonicalize paths for caller workspace and worktree identity checks.
   * `normalizeWorkspaceRoot` only lower-cases the drive letter, so on Windows
   * a worktree path differing from the registered one purely in
   * directory-name case (or via a symlink/junction) would wrongly compare as
   * different and the task would be created unlinked. `realpathSync.native`
   * resolves both; `path.resolve` is the fallback when the path does not
   * exist on disk yet (same shape as `tasks.ready`'s own canonicalization).
   */
  private canonicalWorktreePath(value: string): string {
    let resolved: string;
    try {
      resolved = fs.realpathSync.native(value);
    } catch {
      resolved = (process.platform === 'win32' ? path.win32 : path).resolve(
        value,
      );
    }
    resolved = resolved.replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  private recordWorktreeForCaller(record: CallerWorktreeRecord): void {
    const recorder = this.sessionOrganizationRecorder;
    if (!recorder) {
      this.logger.debug(
        '[PtahAPIBuilder] Session-organization recorder not registered, skipping worktree capture',
      );
      return;
    }
    try {
      recorder.recordWorktree({
        sessionId: record.sessionId,
        worktreePath: record.worktreePath,
        branch: record.branch,
        workspaceRootHint: this.resolveSessionWorkspaceRoot(),
      });
    } catch (error: unknown) {
      this.logger.debug(
        `[PtahAPIBuilder] Worktree capture failed for session ${record.sessionId} at ${record.worktreePath}`,
        error,
      );
    }
  }

  /**
   * Build a worktree change handler that broadcasts git:worktreeChanged
   * to the frontend via WebviewManager when MCP tools create/remove worktrees.
   *
   * It only forwards `event.sessionId` and records nothing: agent session
   * start (TASK_2026_584) reuses this handler for a child's worktree, which
   * must never be attributed to the calling parent session (D9). Capture
   * happens in the git namespace through `recordWorktreeForCaller`.
   *
   * WebviewManager is resolved lazily on each invocation (not at build time)
   * to handle cases where the manager is registered after PtahAPIBuilder.build().
   */
  private buildWorktreeChangeHandler(): WorktreeChangeCallback {
    const logger = this.logger;

    const webviewManager = this.webviewManager;

    return (event) => {
      if (event.action === 'removed' && event.worktreePath) {
        const cleanup =
          this.sessionOrganizationRecorder?.clearRemovedWorktree?.(
            event.worktreePath,
          );
        if (cleanup && 'error' in cleanup)
          logger.warn(
            '[PtahAPIBuilder] Worktree removed but session link cleanup failed',
            { error: cleanup.error.message },
          );
      }
      if (!webviewManager) {
        logger.debug(
          '[PtahAPIBuilder] WebviewManager not registered, skipping worktree notification',
        );
        return;
      }

      logger.info(
        `[PtahAPIBuilder] MCP worktree ${event.action}: ${event.worktreePath ?? event.branch}`,
      );
      webviewManager
        .broadcastMessage('git:worktreeChanged', {
          action: event.action,
          name: event.branch,
          path: event.worktreePath,
          ...(event.sessionId ? { sessionId: event.sessionId } : {}),
        })
        .catch((error) => {
          logger.error(
            '[PtahAPIBuilder] Failed to send git:worktreeChanged',
            error instanceof Error ? error : new Error(String(error)),
          );
        });
    };
  }

  /**
   * The session spawner, resolved on EVERY call (TASK_2026_584 Task 6.6),
   * never captured at construction: an early capture would hold `undefined`
   * (or a spawner built before its chat host was registered) for the life of
   * the process. `undefined` when the host never registered it; the session
   * namespace turns that into a named error. A resolve that throws propagates
   * to the caller as that call's error.
   */
  private resolveSessionSpawner(): ISessionSpawner | undefined {
    const token = CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER;
    const container = this.container;
    if (!container?.isRegistered(token, true)) return undefined;
    return container.resolve<ISessionSpawner>(token);
  }

  /**
   * The cron job service (issue #1400), resolved on EVERY call for the same
   * reason as `resolveSessionSpawner`. `undefined` when the host never
   * registered the scheduler; the cron namespace turns that into a refusal.
   */
  private resolveCronJobService(): CronJobService | undefined {
    const token = CRON_TOKENS.CRON_JOB_SERVICE;
    const container = this.container;
    if (!container?.isRegistered(token, true)) return undefined;
    return container.resolve<CronJobService>(token);
  }

  /**
   * The session handoff service (TASK_2026_655), resolved on EVERY call for
   * the same reason as `resolveSessionSpawner`. `undefined` when the host
   * never registered it; the session namespace turns that into a named error.
   */
  private resolveSessionHandoff(): ISessionHandoff | undefined {
    const token = CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF;
    const container = this.container;
    if (!container?.isRegistered(token, true)) return undefined;
    return container.resolve<ISessionHandoff>(token);
  }

  /**
   * The lane outcome reader for `ptah.agent.limits` evidence
   * (TASK_2026_2405), resolved on the call like the outcome-report
   * collaborators below; `undefined` when lane-outcomes is not registered.
   * Reads the calling session's workspace, not the global active folder, and
   * rejects on a store failure so the evidence is marked unavailable instead
   * of an empty window (PR #1680 review).
   */
  private resolveLaneOutcomeReader():
    Pick<LaneOutcomeReader, 'recentOutcomes'> | undefined {
    const container = this.container;
    if (!container?.isRegistered(LANE_OUTCOME_TOKENS.READER, true)) {
      return undefined;
    }
    const reader = container.resolve<LaneOutcomeReader>(
      LANE_OUTCOME_TOKENS.READER,
    );
    const workspaceRoot = this.resolveSessionWorkspaceRoot();
    // A caller-declared root is caller input: read outcomes under it only
    // when it lies inside an open folder, so a stale or `/` root cannot
    // widen or redirect the read (PR #1680 review). The rejection marks the
    // evidence unavailable. A relative root is refused too: containment
    // resolves it against cwd, but the outcome key builder rewrites `\` to `/`
    // without resolving, so on POSIX the two would read `x\..\..\o` differently
    // (TASK_2026_2424).
    const declared = getCallerWorkspaceRoot();
    const refused =
      declared !== undefined &&
      declared !== '' &&
      (!path.isAbsolute(declared) ||
        !isPathWithinRoots(
          declared,
          this.workspaceProvider.getWorkspaceFolders(),
        ));
    return {
      recentOutcomes: (laneId, window) =>
        refused
          ? Promise.reject(new Error('caller workspace is not an open folder'))
          : reader.laneEvidenceOutcomes(laneId, {
              sinceMs: window.sinceMs,
              ...(workspaceRoot !== undefined && { workspaceRoot }),
            }),
    };
  }

  /**
   * Outcome-report collaborators, resolved on the call (TASK_2026_646).
   * Hosts do not register lane-outcomes until Batch 30, so this is a
   * locator, not an `@inject`. An unregistered pipeline or store leaves
   * the tool able to parse and answer `outcome store unavailable`.
   * The workspace root is the caller session's root, never `$HOME`.
   */
  outcomeReportDependencies(): OutcomeReportDependencies {
    const container = this.container;
    const pipeline =
      container?.isRegistered(LANE_OUTCOME_PIPELINE, true) === true
        ? container.resolve<OutcomeWritePipeline>(LANE_OUTCOME_PIPELINE)
        : undefined;
    const store =
      container?.isRegistered(LANE_OUTCOME_TOKENS.STORE, true) === true
        ? container.resolve<LaneOutcomeStore>(LANE_OUTCOME_TOKENS.STORE)
        : undefined;
    return {
      pipeline,
      store,
      fileSystem: this.fileSystemProvider,
      workspaceRoot: this.resolveSessionWorkspaceRoot() ?? '',
      logger: adaptOutcomeLogger(this.logger),
    };
  }

  /**
   * Lazily resolve IDE capabilities from DI container.
   *
   * In VS Code, VscodeIDECapabilities is registered under IDE_CAPABILITIES_TOKEN.
   * In Electron/standalone, the token is NOT registered, so this returns undefined
   * and buildIDENamespace() uses graceful degradation stubs instead.
   *
   * Follows the same pattern as SDK_SESSION_LIFECYCLE_MANAGER lazy resolution.
   */
  private resolveIDECapabilities(): IIDECapabilities | undefined {
    return this.ideCapabilities;
  }

  /**
   * Lazily resolve browser capabilities from DI container.
   *
   * In Electron, ElectronBrowserCapabilities is registered under BROWSER_CAPABILITIES_TOKEN.
   * In VS Code, ChromeLauncherBrowserCapabilities is registered under BROWSER_CAPABILITIES_TOKEN.
   * When not registered, returns undefined and buildBrowserNamespace() uses graceful degradation.
   *
   * Follows the same pattern as IDE_CAPABILITIES_TOKEN lazy resolution.
   */
  private resolveBrowserCapabilities(): IBrowserCapabilities | undefined {
    return this.browserCapabilities;
  }
}
