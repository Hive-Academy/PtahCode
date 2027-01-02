/**
 * DI smoke test — proves every previously-factory-wired shared RPC handler
 * resolves cleanly against a production-shaped container.
 *
 * This test is intentionally tied to the constructor argument list rather than
 * to runtime behavior. Its job is to catch token-slot drift between a
 * handler's `@inject(...)` decorators and the container's `register(...)`
 * calls — exactly the failure mode that produced the v0.1.45 Sentry incident
 * (`SetupRpcHandlers` was wired with `CONFIG_MANAGER` in slot 3 after the
 * constructor swapped to `ModelSettings`).
 *
 * Why a hand-built minimal container (not `ElectronDIContainer.setup()`):
 * the real container pulls in better-sqlite3, sqlite-vec, the Anthropic SDK,
 * Electron, the embedder worker, and more — none of which can boot under
 * Jest without elaborate mocks. The minimal container registers exactly the
 * tokens these handlers `@inject`, so any future drift between decorator and
 * registration immediately fails this test.
 */

import 'reflect-metadata';
import {
  ClaudeAmbientLoginStatusReader,
  ClaudeNamedAccountPersistence,
  OpenRouterPricingService,
  ProviderAccountService,
  PlanUsageService,
  registerAuthProvidersServices,
} from '@ptah-extension/auth-providers';
import {
  SDK_NAMED_ACCOUNT_PERSISTENCE,
  SDK_SESSION_IMPORT_BINDING_LOOKUP,
  SessionStatsReaderService,
  SdkPermissionHandler,
  type SdkCliAgentOwnerLookup,
  type SdkSessionLivenessLookup,
} from '@ptah-extension/agent-sdk';
import {
  registerUsageAnalytics,
  USAGE_ANALYTICS_TOKENS,
} from '@ptah-extension/usage-analytics';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { container as rootContainer } from 'tsyringe';
import type { DependencyContainer, InjectionToken } from 'tsyringe';

import {
  TOKENS,
  registerVsCodeCorePlatformAgnostic,
  type Logger,
} from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  LANE_ROUTING_TOKENS,
  RoutingRulesModelCap,
  registerLaneRoutingServices,
} from '@ptah-extension/lane-routing';
import {
  CRON_TOKENS,
  JobRunner,
  NoopPowerMonitor,
  registerCronSchedulerServices,
} from '@ptah-extension/cron-scheduler';
import type { ScheduledModelCapPort } from '@ptah-extension/shared';
import { createMockOutputChannel } from '@ptah-extension/platform-core/testing';
import { registerOutputStyleServices } from '@ptah-extension/output-styles';
import {
  BackgroundEligibilityFactsBinding,
  BackgroundEligibilityService,
  BackgroundModelRouter,
  SDK_TOKENS,
  type UnattendedSessionPolicyRegistry,
  registerSdkServices,
  type IBackgroundNativeRunnerRegistry,
  type PostToolUseCallbackRegistry,
} from '@ptah-extension/agent-sdk';
import {
  PERSISTENCE_TOKENS,
  SessionStatsRepository,
} from '@ptah-extension/persistence-sqlite';
import {
  REVIEW_CORE_TOKENS,
  ReviewPolicyService,
} from '@ptah-extension/review-core';
import { REVIEW_GITHUB_TOKENS } from '@ptah-extension/review-github';
import {
  LANE_OUTCOME_TOKENS,
  registerLaneOutcomeServices,
  startAndRegisterLaneOutcomes,
  type LaneOutcomesDisposer,
} from '@ptah-extension/lane-outcomes';
import {
  registerSkillSynthesisServices,
  SKILL_SYNTHESIS_TOKENS,
} from '@ptah-extension/skill-synthesis';
import {
  registerTaskSpecsServices,
  TASK_SPECS_TOKENS,
  type TaskStatusTransitionRegistry,
} from '@ptah-extension/task-specs';
import {
  CLAUDE_LANE_ACCOUNT_PERSISTENCE,
  CLI_AGENT_RUNTIME_TOKENS,
  CodexAppServerLaneAdapter,
  ChildWorktreeProvisioner,
  LaneCompletionNotifier,
  AgentProcessManager,
  registerCliAgentRuntimeServices,
} from '@ptah-extension/cli-agent-runtime';
import {
  registerElectronCronModelCap,
  registerElectronSdkLaneOwnerLookup,
  registerElectronSdkSessionLivenessLookup,
} from './phase-2-libraries';
import { registerElectronCodexLaneFactory } from './codex-lane-composition';
import { registerElectronCliSetup } from './cli-setup-composition';
import {
  registerElectronGithubSetup,
  GITHUB_SETUP_TOKENS,
} from './github-setup-composition';
import {
  SESSION_ORGANIZATION_TOKENS,
  registerSessionOrganizationServices,
  startSessionOrganization,
} from '@ptah-extension/session-organization';
import {
  AgentToolDispatcher,
  DESKTOP_CAPABILITIES_TOKEN,
  PtahAPIBuilder,
  registerVsCodeLmToolsServices,
  SPACE_STATE_SERVICE,
  SpaceStateService,
} from '@ptah-extension/vscode-lm-tools';
import { MEMORY_CONTRACT_TOKENS } from '@ptah-extension/memory-contracts';
import { PLUGIN_MARKETPLACE_TOKENS } from '@ptah-extension/plugin-marketplace';
import { HARNESS_SYNC_TOKENS } from '@ptah-extension/harness-sync';
import {
  AGENT_GENERATION_TOKENS,
  registerAgentGenerationServices,
} from '@ptah-extension/agent-generation';
import { USER_LAYER_COMPOSITION_TOKENS } from '@ptah-extension/user-layer-composition';

import { SETTINGS_TOKENS } from '@ptah-extension/settings-core';
import {
  AgentRpcHandlers,
  AuthRpcHandlers,
  CliSetupRpcHandlers,
  DecisionModelCatalogRpcHandlers,
  EnhancedPromptsRpcHandlers,
  GitWatchRpcHandlers,
  GitWindowRpcHandlers,
  HARNESS_TOKENS,
  LanePlanLimitsRpcHandlers,
  PluginRpcHandlers,
  ProviderAccountRpcHandlers,
  SetupRpcHandlers,
  WizardGenerationRpcHandlers,
  SkillsSynthesisRpcHandlers,
  SKILL_RECOMMENDATION_SERVICE,
  SKILL_DRAFT_GENERATION_SERVICE,
  SKILL_JUDGE_SERVICE,
  SKILL_PROJECT_GUIDANCE_SERVICE,
  SKILL_SELECTION_SERVICE,
  SKILL_CONSENT_SERVICE,
  registerSharedRpcHandlers,
  CHAT_TOKENS,
  registerHostRouting,
} from '@ptah-extension/rpc-handlers';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers-tokens';

import {
  DECISION_MODEL_CATALOG_TOKEN,
  DECISION_MODEL_CONFIG_TOKEN,
  EXPECTED_RESOLVABLE,
  EXPECTED_TASK_END_TOKENS,
  EXPECTED_AGENT_MESSAGE_TOKENS,
  EXPECTED_RESOLVABLE_TOKENS,
  EXPECTED_RUNTIME_TOKENS,
  EXPECTED_NULL_RUNTIME_TOKENS,
  GIT_ROOT_WATCH_REGISTRY_TOKEN,
  HOST_ATTENTION_COORDINATOR_TOKEN,
  LANE_MODEL_LISTING_TOKEN,
  STRUCTURED_DECISION_TOKEN,
} from './expected-resolvable';
import { registerPhase0Platform } from './phase-0-platform';
import { registerPhase1Infra } from './phase-1-infra';
import { registerPhase4Handlers } from './phase-4-handlers';
import { registerSpaceHost } from './space-composition';
import { registerClaudeNamedAccountBindings } from './claude-named-account-bindings';
import { registerTaskEndHookComposition } from './task-end-hook-composition';
import { UPDATE_MANAGER_TOKEN } from '../services/update/update-tokens';
import { GitRootWatcherPool } from '../services/git-root-watcher-pool';
import { createElectronRpcHostProfile } from '../rpc-host-profile';
// The empty-host fixture needs the package-private skills registration without the shared facts binding.
// eslint-disable-next-line @nx/enforce-module-boundaries
import { registerSkillServices } from '../../../../libs/backend/rpc-handlers/src/lib/di/register';
import { bindElectronCodexChat } from './codex-runtime-composition';
import { bindElectronProviderSessionChat } from './provider-session-composition';
import {
  disposeElectronCodexBindings,
  hasElectronCodexBindings,
} from './codex-binding-registry';
import { disposeElectronProviderSessionBindings } from './provider-session-binding-registry';
import { createElectronBackgroundMcpAttachmentFactory } from './background-mcp-attachment-factory';
import { ElectronDIContainer } from './container';
import { createEmptyBootRefs } from '../activation/boot-coordinator';
import { disposeBootRefs } from '../activation/shutdown';

/** Compares code without layout, so a formatter run cannot break a source-text check. */
const squash = (text: string): string =>
  text.replace(/\s+/g, '').replace(/,([)}\]])/g, '$1');

it('shares the user-layer mirror token with the existing Electron binding', () => {
  expect(USER_LAYER_COMPOSITION_TOKENS.USER_LAYER_MIRROR_SERVICE).toBe(
    AGENT_GENERATION_TOKENS.USER_LAYER_MIRROR_SERVICE,
  );
});

describe('Electron DI — usage reconciliation guard', () => {
  it('expects the trigger, worker client and backfill registrations', () => {
    for (const name of [
      'USAGE_RECONCILIATION_TRIGGER',
      'USAGE_IMPORT_WORKER_CLIENT',
      'REPOSITORY_IDENTITY_BACKFILL',
    ]) {
      expect(EXPECTED_RESOLVABLE_TOKENS.some(([entry]) => entry === name)).toBe(
        true,
      );
    }
  });

  it('does not expect the in-process reconciliation service, which Electron never starts', () => {
    expect(EXPECTED_RESOLVABLE_TOKENS.map(([entry]) => entry)).not.toContain(
      'USAGE_RECONCILIATION_SERVICE',
    );
  });
});

describe('Electron DI — host attention coordinator', () => {
  it('resolves the phase-2 singleton independently of handler classes', () => {
    const c = buildMinimalContainer();
    c.register(PLATFORM_TOKENS.HOST_ATTENTION_NOTIFICATIONS, {
      useValue: {
        present: jest.fn(),
        resolve: jest.fn(),
        isEligible: jest.fn(() => false),
        open: jest.fn(),
        dispose: jest.fn(),
      },
    });
    c.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      useValue: { getWorkspaceRoot: jest.fn(() => null) },
    });
    registerSdkServices(c, c.resolve<Logger>(TOKENS.LOGGER));
    c.register(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {
      useValue: { get: jest.fn(), getAll: jest.fn() },
    });
    const coordinator = c.resolve(HOST_ATTENTION_COORDINATOR_TOKEN);
    expect(coordinator).toBeDefined();
    expect(c.resolve(HOST_ATTENTION_COORDINATOR_TOKEN)).toBe(coordinator);
  });
});

describe('Electron DI — skill telemetry seam', () => {
  it('resolves after skill services register', () => {
    const child = rootContainer.createChildContainer();
    const logger = { info: jest.fn() } as unknown as Logger;
    child.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {});
    child.registerInstance(PERSISTENCE_TOKENS.VEC_STATUS, {});
    // The seam reads through the owning stores, which inject the host Logger.
    child.registerInstance(TOKENS.LOGGER, logger);
    registerSkillSynthesisServices(child, logger);
    expect(() =>
      child.resolve(LANE_OUTCOME_TOKENS.SKILL_TELEMETRY_SEAM),
    ).not.toThrow();
  });
});

describe('Electron DI WAL checkpoint worker registration', () => {
  it('binds the worker factory before the persistence registration', () => {
    const phase = fs.readFileSync(
      path.join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    const factory = phase.indexOf(
      'container.register(PERSISTENCE_TOKENS.WAL_CHECKPOINT_WORKER_FACTORY, {',
    );
    const sqlite = phase.indexOf(
      'registerPersistenceSqliteServices(container, logger);',
    );
    expect(factory).toBeGreaterThan(-1);
    expect(factory).toBeLessThan(sqlite);
    expect(phase).toContain('new ElectronWalCheckpointWorkerFactory(');
    for (const name of [
      'WAL_CHECKPOINT_WORKER_FACTORY',
      'WAL_CHECKPOINT_SCHEDULER',
      'SQLITE_EXCLUSIVE_ACCESS',
    ]) {
      expect(EXPECTED_RESOLVABLE_TOKENS.some(([entry]) => entry === name)).toBe(
        true,
      );
    }
  });
});

describe('Electron DI search worker registration', () => {
  it('includes the host worker port in the resolvable census', () => {
    const entry = EXPECTED_RESOLVABLE_TOKENS.find(
      ([name]) => name === 'SQLITE_SEARCH_WORKER',
    );
    expect(entry).toBeDefined();
    const phase = fs.readFileSync(
      path.join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    expect(phase).toContain(
      'container.register(MEMORY_TOKENS.SQLITE_SEARCH_WORKER, {',
    );
    expect(phase).toContain('new ElectronSearchWorkerFactory(');
  });
});

describe('Electron DI desktop control registration', () => {
  it('includes DESKTOP_CAPABILITIES in the resolvable census and wires phase 3', () => {
    const entry = EXPECTED_RESOLVABLE_TOKENS.find(
      ([name]) => name === 'DESKTOP_CAPABILITIES',
    );
    expect(entry).toBeDefined();
    expect(entry?.[1]).toBe(DESKTOP_CAPABILITIES_TOKEN);
    const phase = fs.readFileSync(
      path.join(__dirname, 'phase-3-storage.ts'),
      'utf8',
    );
    expect(phase).toContain('registerDesktopControl(container, logger);');
    const composition = fs.readFileSync(
      path.join(__dirname, 'desktop-control-composition.ts'),
      'utf8',
    );
    expect(composition).toContain('DESKTOP_CAPABILITIES_TOKEN');
  });
});

describe('Electron DI review sync schedule registration (TASK_2026_901)', () => {
  it('lists the schedule and its hooks in the census and builds one cached schedule', () => {
    for (const name of ['REVIEW_SYNC_SCHEDULE', 'REVIEW_SYNC_HOOKS']) {
      expect(EXPECTED_RESOLVABLE_TOKENS.some(([entry]) => entry === name)).toBe(
        true,
      );
    }
    const phase = fs.readFileSync(
      path.join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    expect(squash(phase)).toContain(
      squash(
        'useFactory: instanceCachingFactory((provider) => new ReviewSyncScheduleService({',
      ),
    );
    expect(phase).toContain(
      'container.register<ReviewSyncHooks>(REVIEW_SYNC_TOKENS.HOOKS,',
    );
  });
});

function buildMinimalContainer({
  sharedHandlers = true,
} = {}): DependencyContainer {
  const c = rootContainer.createChildContainer();
  for (const token of [
    REVIEW_CORE_TOKENS.QUERY_REPOSITORY,
    REVIEW_CORE_TOKENS.SETTINGS_STORE,
    REVIEW_CORE_TOKENS.ARTIFACT_READER,
    REVIEW_CORE_TOKENS.SECRET_PRESENCE,
    REVIEW_CORE_TOKENS.QUEUE_SERVICE,
    REVIEW_CORE_TOKENS.ORCHESTRATOR,
    REVIEW_CORE_TOKENS.GITHUB,
    REVIEW_CORE_TOKENS.LANE_SETTINGS_STORE,
    REVIEW_CORE_TOKENS.LANE_LISTING,
    REVIEW_CORE_TOKENS.ENVIRONMENT,
    REVIEW_GITHUB_TOKENS.FETCH,
    REVIEW_GITHUB_TOKENS.PUBLICATION_PORT,
    REVIEW_GITHUB_TOKENS.REVIEW_PORT,
  ])
    c.register(token, { useValue: {} });
  c.register(ReviewPolicyService, { useValue: new ReviewPolicyService() });

  c.register(PLATFORM_TOKENS.DI_CONTAINER, { useValue: c });
  c.register(PLATFORM_TOKENS.HOST_ATTENTION_NOTIFICATIONS, {
    useValue: {
      present: jest.fn(),
      resolve: jest.fn(),
      isEligible: jest.fn(() => false),
      open: jest.fn(),
      dispose: jest.fn(),
    },
  });

  c.register(TOKENS.LOGGER, {
    useValue: {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
      trace: jest.fn(),
    },
  });
  c.register(TOKENS.RPC_HANDLER, {
    useValue: {
      registerMethod: jest.fn(),
      handleMessage: jest.fn(),
    },
  });
  c.register(TOKENS.SENTRY_SERVICE, {
    useValue: { captureException: jest.fn(), captureMessage: jest.fn() },
  });
  c.register(TOKENS.SAVE_DIALOG_PROVIDER, {
    useValue: { showSaveDialog: jest.fn() },
  });
  c.register(TOKENS.PLATFORM_COMMANDS, {
    useValue: { executeCommand: jest.fn(), registerCommand: jest.fn() },
  });
  c.register(TOKENS.MODEL_DISCOVERY, {
    useValue: {
      getCopilotModels: jest.fn(async () => []),
      getCodexModels: jest.fn(async () => []),
    },
  });
  // `watch` / `onDidChange` are here for `registerSdkServices`, which EAGERLY
  // resolves `SDK_CONFIG_WATCHER` (`agent-sdk/src/lib/di/register.ts:502`) and
  // whose constructor subscribes to both. The shared handler describe never
  // touches them.
  c.register(TOKENS.CONFIG_MANAGER, {
    useValue: {
      get: jest.fn(() => undefined),
      set: jest.fn(async () => undefined),
      watch: jest.fn(() => ({ dispose: jest.fn() })),
    },
  });
  c.register(PLATFORM_TOKENS.SECRET_STORAGE, {
    useValue: {
      get: jest.fn(async () => undefined),
      store: jest.fn(async () => undefined),
      delete: jest.fn(async () => undefined),
      onDidChange: jest.fn(() => ({ dispose: jest.fn() })),
    },
  });
  c.register(TOKENS.AUTH_SECRETS_SERVICE, {
    useValue: {
      getCredential: jest.fn(async () => undefined),
      setCredential: jest.fn(async () => undefined),
      deleteCredential: jest.fn(async () => undefined),
      hasCredential: jest.fn(async () => false),
      getProviderKey: jest.fn(async () => undefined),
      setProviderKey: jest.fn(async () => undefined),
      deleteProviderKey: jest.fn(async () => undefined),
      hasProviderKey: jest.fn(async () => false),
    },
  });

  c.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
    useValue: {
      getWorkspaceFolders: jest.fn(() => []),
      getConfiguration: jest.fn(
        (_section: string, _key: string, fallback: unknown) => fallback,
      ),
      onDidChangeConfiguration: jest.fn(() => ({ dispose: jest.fn() })),
      onDidChangeWorkspaceFolders: jest.fn(() => ({ dispose: jest.fn() })),
    },
  });
  c.register(PLATFORM_TOKENS.EDITOR_PROVIDER, {
    useValue: { notifyFileOpened: jest.fn() },
  });
  c.register(PLATFORM_TOKENS.EDITOR_LAUNCHER, {
    useValue: {
      detect: jest.fn(async () => []),
      openFile: jest.fn(async () => undefined),
      openWorkspace: jest.fn(async () => undefined),
    },
  });
  c.register(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, {
    useValue: {},
  });
  // `RecentWorkspacesService` (TASK_2026_721) persists its MRU list here. The
  // real Electron container binds it in `platform-electron/src/registration.ts`.
  c.register(PLATFORM_TOKENS.STATE_STORAGE, {
    useValue: {
      get: jest.fn(() => undefined),
      update: jest.fn(async () => undefined),
      keys: jest.fn(() => []),
    },
  });
  // `EditorRpcHandlers`, `FileViewRpcHandlers` and `FileEditRpcHandlers` inject
  // `FileLinkRootPolicy`, which needs GitInfoService to widen the authorized
  // root set to a registered folder's worktrees (TASK_2026_413 Batch 8a). The
  // real Electron container binds this in `phase-4-handlers.ts`.
  c.register(TOKENS.GIT_INFO_SERVICE, {
    useValue: { getWorktrees: jest.fn(async () => []) },
  });
  registerSpaceHost(c, c.resolve<Logger>(TOKENS.LOGGER));
  // `GitWatchRpcHandlers` (in EXPECTED_RESOLVABLE) injects the lease port. The
  // real Electron container binds the pool in `phase-4-handlers.ts`; that
  // binding is pinned by the "git root watch registry" describe below.
  c.register(GIT_ROOT_WATCH_REGISTRY_TOKEN, {
    useValue: new GitRootWatcherPool(c.resolve<Logger>(TOKENS.LOGGER)),
  });

  c.register(SDK_TOKENS.SDK_PLUGIN_LOADER, {
    useValue: {
      getWorkspacePluginConfig: jest.fn(() => ({ enabledPluginIds: [] })),
      resolvePluginPaths: jest.fn(() => []),
    },
  });
  // `EnhancedPromptsRpcHandlers` injects this to canonicalize an inbound
  // `analysisDir` before the enhanced-prompt trace writer can be reached
  // (TASK_2026_361). The real container registers it in `phase-2-libraries`.
  c.register(AGENT_GENERATION_TOKENS.ANALYSIS_STORAGE_SERVICE, {
    useValue: {
      resolveAuthorizedAnalysisDir: jest.fn(),
      getAnalysisDir: jest.fn(),
    },
  });
  // Batch 11 `GenerationPreviewService` (injected into
  // `WizardGenerationRpcHandlers`) reads wizard agent origins through this.
  // The real container registers it in `phase-2-libraries`.
  c.register(AGENT_GENERATION_TOKENS.AGENT_ORIGIN_STORE, {
    useValue: {
      read: jest.fn(),
      hashWrittenFile: jest.fn(),
    },
  });

  const fakeModelSettings = {
    selectedModel: { get: jest.fn(() => 'sonnet'), set: jest.fn() },
    setSelectedModel: jest.fn(),
  };
  c.register(SETTINGS_TOKENS.MODEL_SETTINGS, { useValue: fakeModelSettings });

  c.register(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_PROVIDER_RESOLVER, {
    useValue: {
      resolveActiveAuth: jest.fn(() => ({ authMethod: 'claudeCli' })),
      resolveThirdPartyProviderId: jest.fn(() => 'anthropic'),
    },
  });

  // ConfigScopeRpcHandlers is in EXPECTED_RESOLVABLE. Its peer's full auth
  // graph is covered by auth-providers' registration regression test.
  c.registerInstance(SETTINGS_TOKENS.WORKSPACE_SCOPE_RESOLVER, {});
  c.registerInstance(SDK_TOKENS.SDK_AGENT_ADAPTER, {});
  // Production binds the workspace LLM resolver in registerAuthProvidersServices
  // (auth-providers di/register.ts). Setup-pair handlers such as
  // EnhancedPromptsRpcHandlers inject it.
  c.registerInstance(SDK_TOKENS.SDK_WORKSPACE_LLM_RESOLVER, {});
  c.register<Pick<AuthRpcHandlers, 'invalidateAuthStatusCache'>>(
    AuthRpcHandlers,
    {
      useValue: { invalidateAuthStatusCache: jest.fn() },
    },
  );

  const fakePricing: Pick<
    OpenRouterPricingService,
    'getPricing' | 'ensureHydrated'
  > = {
    getPricing: jest.fn(),
    ensureHydrated: jest.fn(async () => false),
  };
  c.register(OpenRouterPricingService, { useValue: fakePricing });
  // Production registers this singleton in registerAuthProvidersServices;
  // usage analytics prices through it.
  c.register(AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_PRICING, {
    useValue: fakePricing,
  });
  c.register<Pick<SessionStatsReaderService, 'scanDatedUsage'>>(
    SessionStatsReaderService,
    { useValue: { scanDatedUsage: jest.fn() } },
  );
  // Production binds this class token in registerSessionStoreServices during phase 1.
  c.register<Pick<SessionStatsRepository, 'getWorkspaceCoverage'>>(
    SessionStatsRepository,
    { useValue: { getWorkspaceCoverage: jest.fn() } },
  );
  registerUsageAnalytics(c);
  if (sharedHandlers) registerSharedRpcHandlers(c);
  return c;
}

const BACKGROUND_CONSUMERS: ReadonlyArray<readonly [string, InjectionToken]> = [
  ['curator LLM', SDK_TOKENS.SDK_CURATOR_LLM_ADAPTER],
  ['skill enhancer', SKILL_SYNTHESIS_TOKENS.SKILL_ENHANCER_SERVICE],
  [
    'multi-phase analysis',
    AGENT_GENERATION_TOKENS.MULTI_PHASE_ANALYSIS_SERVICE,
  ],
  ['content generation', AGENT_GENERATION_TOKENS.CONTENT_GENERATION_SERVICE],
  ['agentic analysis', AGENT_GENERATION_TOKENS.AGENTIC_ANALYSIS_SERVICE],
  ['enhanced prompts', AGENT_GENERATION_TOKENS.ENHANCED_PROMPTS_SERVICE],
  ['skills.sh recommendation', SKILL_RECOMMENDATION_SERVICE],
  ['skills.sh draft generation', SKILL_DRAFT_GENERATION_SERVICE],
  ['skills.sh judge', SKILL_JUDGE_SERVICE],
  ['Setup RPC', SetupRpcHandlers],
  ['wizard RPC', WizardGenerationRpcHandlers],
  ['guidance RPC', EnhancedPromptsRpcHandlers],
];

function buildBackgroundContainer(
  sharedHandlers: boolean,
): DependencyContainer {
  const c = buildMinimalContainer({ sharedHandlers: false });
  const logger = c.resolve<Logger>(TOKENS.LOGGER);
  const pluginLoader = c.resolve(SDK_TOKENS.SDK_PLUGIN_LOADER);
  registerAuthProvidersServices(c, logger);
  registerSdkServices(c, logger, { env: {} });
  registerAgentGenerationServices(c, logger);
  registerSkillSynthesisServices(c, logger);
  if (sharedHandlers) {
    registerSharedRpcHandlers(c);
  } else {
    registerSkillServices(c);
  }

  // These host boundaries are unrelated to background routing. Construct the
  // consumers and their routing dependencies through the real registrations.
  c.registerInstance(SDK_TOKENS.SDK_INTERNAL_QUERY_SERVICE, {
    execute: jest.fn(),
  });
  c.registerInstance(SDK_TOKENS.SDK_PLUGIN_LOADER, pluginLoader);
  c.registerInstance(TOKENS.CLI_DETECTION_SERVICE, { getAdapter: jest.fn() });
  c.registerInstance(TOKENS.WEBVIEW_MANAGER, { broadcastMessage: jest.fn() });
  c.registerInstance(TOKENS.EXTENSION_CONTEXT, {});
  c.registerInstance(TOKENS.FILE_SYSTEM_MANAGER, {});
  c.registerInstance(TOKENS.WORKSPACE_ANALYZER_SERVICE, {});
  c.registerInstance(PLATFORM_TOKENS.CONTENT_DOWNLOAD, {
    getTemplatesPath: () => '/fixtures/templates',
  });
  c.registerInstance(
    USER_LAYER_COMPOSITION_TOKENS.USER_LAYER_MIRROR_SERVICE,
    {},
  );
  c.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {});
  c.registerInstance(SKILL_SYNTHESIS_TOKENS.LANE_RUNNER_SERVICE, {});
  c.registerInstance(SKILL_SYNTHESIS_TOKENS.SKILL_TASK_GRADE_STORE, {});
  c.registerInstance(HARNESS_TOKENS.LLM_RUNNER, {});
  return c;
}

describe.each([
  ['Electron', true],
  ['CLI-style without host facts', false],
] as const)('Background role DI — %s', (_host, sharedHandlers) => {
  let c: DependencyContainer;

  beforeAll(() => {
    c = buildBackgroundContainer(sharedHandlers);
  });

  it('resolves the router, native registry, target resolver and eligibility service', () => {
    for (const token of [
      SDK_TOKENS.SDK_BACKGROUND_MODEL_RUNNER,
      SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY,
      SDK_TOKENS.SDK_BACKGROUND_TARGET_RESOLVER,
      BackgroundEligibilityService,
    ]) {
      expect(
        EXPECTED_RESOLVABLE_TOKENS.some(([, entry]) => entry === token),
      ).toBe(true);
      expect(c.resolve(token as InjectionToken)).toBeDefined();
    }
  });

  it.each(BACKGROUND_CONSUMERS)('constructs %s', (_name, token) => {
    expect(c.resolve(token)).toBeDefined();
  });
});

describe('Background role admission without native runners', () => {
  it('refuses native providers and leaves SDK authentication to the SDK when facts are absent', async () => {
    const c = buildBackgroundContainer(false);
    const registry = c.resolve<IBackgroundNativeRunnerRegistry>(
      SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY,
    );
    const eligibility = c.resolve(BackgroundEligibilityService);
    expect(c.isRegistered(BackgroundEligibilityFactsBinding, true)).toBe(false);
    expect(registry.get('codex-app-server')).toBeUndefined();
    expect(registry.get('provider-session')).toBeUndefined();
    for (const providerId of [
      'openai-codex',
      'kimi-cli',
      'antigravity-cli',
      'copilot-cli',
    ]) {
      for (const role of [
        'setup-tools',
        'setup-tools-off',
        'memory-curator',
        'enhancement',
      ] as const) {
        await expect(
          eligibility.decideCell(role, providerId),
        ).resolves.toMatchObject({
          dispatchable: false,
          cause: 'unsupported-on-host',
        });
      }
    }
    await expect(
      eligibility.decideCell('memory-curator', 'claude-cli'),
    ).resolves.toMatchObject({
      dispatchable: true,
      disclosures: expect.arrayContaining(['checked-on-open']),
    });

    c.registerInstance(
      BackgroundEligibilityFactsBinding,
      new BackgroundEligibilityFactsBinding({
        readProviderFacts: async () =>
          new Map([
            [
              'claude-cli',
              { connection: 'connected', authenticated: true, stale: false },
            ],
          ]),
      }),
    );
    await expect(
      eligibility.decideCell('memory-curator', 'claude-cli'),
    ).resolves.toMatchObject({
      dispatchable: true,
      disclosures: [],
    });
  });
});

it('registers both native runners in the router registry and removes them through the tracked bindings', async () => {
  const c = buildBackgroundContainer(true);
  const registry = c.resolve<IBackgroundNativeRunnerRegistry>(
    SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY,
  );
  const router = c.resolve<BackgroundModelRouter>(
    SDK_TOKENS.SDK_BACKGROUND_MODEL_RUNNER,
  );
  expect(router).toBeInstanceOf(BackgroundModelRouter);
  expect(router['registry']).toBe(registry);
  expect(c.resolve(BackgroundEligibilityFactsBinding)).toBeInstanceOf(
    BackgroundEligibilityFactsBinding,
  );

  const spawn = jest.fn();
  c.registerInstance(SDK_TOKENS.SDK_PROCESS_SPAWNER, { spawn });
  c.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, { get: jest.fn() });
  c.registerInstance(
    AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
    {},
  );
  c.registerInstance(PLATFORM_TOKENS.PLATFORM_INFO, {});
  c.registerInstance(TOKENS.WEBVIEW_MANAGER, { broadcastMessage: jest.fn() });
  c.registerInstance(SDK_TOKENS.HOST_ATTENTION_COORDINATOR, {
    resolve: jest.fn(),
  });

  const lookup = {
    lookup: jest.fn(),
    dispose: jest.fn(),
    releaseSession: jest.fn(),
    updateCodexExecution: jest.fn(),
    incrementCodexMessageCount: jest.fn(),
  };
  const common = {
    scopeResolver: { readForPath: jest.fn() },
    settingsStore: { readGlobal: jest.fn(), writeGlobal: jest.fn() } as never,
  };
  try {
    const codex = await bindElectronCodexChat(
      c,
      {
        ...common,
        isPackaged: false,
        env: {},
        platform: { platform: process.platform, arch: process.arch },
        bundledRoot: '/app',
        selectionSnapshot: {
          selectForOpen: jest.fn(),
          current: jest.fn(),
          markUnsupported: jest.fn(),
          activateFallback: jest.fn(),
        },
      },
      lookup,
    );
    const sessions = bindElectronProviderSessionChat(
      c,
      { lookup },
      {
        ...common,
        pidLedger: { record: jest.fn(), remove: jest.fn() },
      },
    );
    expect(registry.get('codex-app-server')).toBeUndefined();
    expect(registry.get('provider-session')).toBeUndefined();
    codex.register();
    sessions.register();
    expect(hasElectronCodexBindings()).toBe(true);
    expect(registry.get('codex-app-server')).toMatchObject({
      kind: 'codex-app-server',
    });
    expect(registry.get('provider-session')).toMatchObject({
      kind: 'provider-session',
    });
    // A level change of either native runtime reaches the shared policy registry.
    const notifyLevelChange = jest
      .spyOn(
        c.resolve<UnattendedSessionPolicyRegistry>(
          SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
        ),
        'notifyLevelChange',
      )
      .mockImplementation(() => undefined);
    for (const token of [
      SDK_TOKENS.CODEX_CHAT_ADAPTER_PORTS,
      SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS,
    ]) {
      c.resolve<Pick<UnattendedSessionPolicyRegistry, 'notifyLevelChange'>>(
        token,
      ).notifyLevelChange('session-1', 'plan', 'rollback');
      expect(notifyLevelChange).toHaveBeenLastCalledWith(
        'session-1',
        'plan',
        'rollback',
      );
    }
    expect(notifyLevelChange).toHaveBeenCalledTimes(2);
    notifyLevelChange.mockRestore();

    const shutdownAll = registry.shutdownAll.bind(registry);
    const lifecycle: string[] = [];
    const unregister = registry.unregister.bind(registry);
    const remove = jest
      .spyOn(registry, 'unregister')
      .mockImplementation((kind) => {
        lifecycle.push(kind);
        unregister(kind);
      });
    const shutdown = jest
      .spyOn(registry, 'shutdownAll')
      .mockImplementation(async (budgetMs) => {
        await shutdownAll(budgetMs);
        lifecycle.push('background shutdown complete');
      });
    const isRegistered = jest
      .spyOn(ElectronDIContainer, 'isRegistered')
      .mockImplementation(
        (token) => token === SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY,
      );
    const resolve = jest
      .spyOn(ElectronDIContainer, 'resolve')
      .mockReturnValue(registry);
    try {
      await disposeBootRefs({
        refs: createEmptyBootRefs(),
        clearTimers: jest.fn(),
        disposeVoiceWorker: jest.fn(),
        disposeMcpGateway: jest.fn(),
        flushSessionMetadataStores: jest.fn(async () => undefined),
        codexSignIn: { isActive: () => false, stop: jest.fn() } as never,
      });
      expect(shutdown).toHaveBeenCalledWith(2000);
      expect(lifecycle).toEqual([
        'background shutdown complete',
        'codex-app-server',
        'provider-session',
      ]);
      expect(registry.get('codex-app-server')).toBeUndefined();
      expect(registry.get('provider-session')).toBeUndefined();
    } finally {
      shutdown.mockRestore();
      remove.mockRestore();
      isRegistered.mockRestore();
      resolve.mockRestore();
    }
  } finally {
    await Promise.all([
      disposeElectronCodexBindings(),
      disposeElectronProviderSessionBindings(),
    ]);
  }
  expect(registry.get('codex-app-server')).toBeUndefined();
  expect(registry.get('provider-session')).toBeUndefined();
  expect(spawn).not.toHaveBeenCalled();
});

it('builds a job-scoped MCP attachment from the Electron host ports', async () => {
  const c = buildMinimalContainer();
  const getPort = jest.fn<number | null, []>().mockReturnValue(51820);
  const issue = jest.fn(() => 'fixture-bearer');
  const revokeSubject = jest.fn();
  c.registerInstance(PLATFORM_TOKENS.MCP_SERVER_STATUS, { getPort });
  c.registerInstance(PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS, {
    issue,
    revokeSubject,
  });
  const factory = createElectronBackgroundMcpAttachmentFactory(c);
  const request = {
    jobId: 'smoke-job',
    workspaceRoot: '/workspace/smoke',
    signal: new AbortController().signal,
  };
  const attachment = await factory.acquire(request);
  if (!attachment)
    throw new Error('Expected a scoped background MCP attachment');
  const url = new URL(attachment.url);
  expect(url.origin).toBe('http://localhost:51820');
  expect(url.pathname.split('/').map(decodeURIComponent)).toEqual([
    '',
    'agent',
    request.jobId,
    'workspace',
    request.workspaceRoot,
  ]);
  expect(issue).toHaveBeenCalledWith(
    {
      kind: 'agent',
      agentId: request.jobId,
      workspaceRoot: request.workspaceRoot,
      capability: 'privileged',
    },
    request.jobId,
    expect.any(Number),
  );
  expect(JSON.stringify(attachment)).not.toContain('fixture-bearer');
  await attachment.release();
  await attachment.release();
  expect(revokeSubject).toHaveBeenCalledTimes(1);
  expect(revokeSubject).toHaveBeenCalledWith(request.jobId);

  getPort.mockReturnValue(null);
  await expect(factory.acquire(request)).resolves.toBeNull();
  expect(issue).toHaveBeenCalledTimes(1);
});

describe('Electron DI — shared RPC handler resolution', () => {
  let c: DependencyContainer;

  beforeAll(() => {
    c = buildMinimalContainer();
    c.registerInstance(SDK_TOKENS.SDK_BACKGROUND_TARGET_RESOLVER, {});
    c.registerInstance(AGENT_GENERATION_TOKENS.ENHANCED_PROMPTS_SERVICE, {
      setAnalysisReader: jest.fn(),
      getStatus: jest.fn(),
    });
    if (!c.isRegistered(TOKENS.CLI_DETECTION_SERVICE)) {
      c.registerInstance(TOKENS.CLI_DETECTION_SERVICE, {
        detectAll: jest.fn().mockResolvedValue([]),
      });
    }
  });

  it.each([
    SKILL_RECOMMENDATION_SERVICE,
    SKILL_PROJECT_GUIDANCE_SERVICE,
    SKILL_SELECTION_SERVICE,
    SKILL_CONSENT_SERVICE,
  ])('resolves shared skill service %s as a singleton', (token) => {
    const service = c.resolve(token);
    expect(service).toBeDefined();
    expect(c.resolve(token)).toBe(service);
  });

  it('resolves the usage analytics service token', () => {
    expect(
      c.resolve(USAGE_ANALYTICS_TOKENS.USAGE_ANALYTICS_SERVICE),
    ).toBeDefined();
  });

  it.each(
    EXPECTED_RESOLVABLE.map(
      (token) => [token.name, token as InjectionToken<unknown>] as const,
    ),
  )('resolves %s', (_name, token) => {
    let instance: unknown;
    expect(() => {
      instance = c.resolve(token);
    }).not.toThrow();
    expect(instance).toBeDefined();
  });

  it('registers exactly the Git window RPC family from a resolved handler', () => {
    const handlers = c.resolve(GitWindowRpcHandlers);
    const rpcHandler = c.resolve<{ registerMethod: jest.Mock }>(
      TOKENS.RPC_HANDLER,
    );
    rpcHandler.registerMethod.mockClear();
    handlers.register();
    const registered = rpcHandler.registerMethod.mock.calls.map(
      ([method]) => method as string,
    );
    expect(registered.sort()).toEqual([...GitWindowRpcHandlers.METHODS].sort());
  });
});

describe('Electron DI — provider accounts (TASK_2026_712 D32)', () => {
  it('resolves ProviderAccountRpcHandlers once and registers exactly its twelve methods', () => {
    const c = buildMinimalContainer();
    c.register(TOKENS.WEBVIEW_MANAGER, {
      useValue: { broadcastMessage: jest.fn(async () => undefined) },
    });
    c.register<Pick<ProviderAccountService, 'list'>>(ProviderAccountService, {
      useValue: { list: jest.fn(() => []) },
    });
    // The ambient login read (P5) is injected by class; a stub stands in.
    c.register<Pick<ClaudeAmbientLoginStatusReader, 'read'>>(
      ClaudeAmbientLoginStatusReader,
      {
        useValue: {
          read: jest.fn(async () => ({
            state: 'signed-out' as const,
            checkedAt: null,
          })),
        },
      },
    );
    // The handler injects the actions port by its token (Batch 17).
    const unsubscribe = jest.fn();
    const actions = {
      readStatus: jest.fn(),
      startSignIn: jest.fn(),
      cancelSignIn: jest.fn(),
      signOut: jest.fn(),
      revealEmail: jest.fn(),
      onStateChanged: jest.fn(() => unsubscribe),
    };
    c.register(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ACTIONS, {
      useValue: actions,
    });

    const handlers = c.resolve(ProviderAccountRpcHandlers);
    expect(handlers).toBeInstanceOf(ProviderAccountRpcHandlers);
    expect(c.resolve(ProviderAccountRpcHandlers)).toBe(handlers);

    const rpcHandler = c.resolve<{ registerMethod: jest.Mock }>(
      TOKENS.RPC_HANDLER,
    );
    rpcHandler.registerMethod.mockClear();
    handlers.register();
    expect(actions.onStateChanged).toHaveBeenCalledTimes(1);
    const registered = rpcHandler.registerMethod.mock.calls.map(
      ([method]) => method as string,
    );
    expect([...registered].sort()).toEqual(
      [...ProviderAccountRpcHandlers.METHODS].sort(),
    );
    expect(registered).toContain('provider:getAmbientClaudeStatus');
    expect(registered).toHaveLength(12);
    expect(new Set(registered).size).toBe(registered.length);
  });

  it('the Electron host profile turns providerAccounts on', () => {
    const c = buildMinimalContainer();
    const profile = createElectronRpcHostProfile(
      c,
      c.resolve<Logger>(TOKENS.LOGGER),
    );
    expect(profile.capabilities.providerAccounts).toBe(true);
  });
});

/**
 * Named Claude account persistence (TASK_2026_719 B17). Runs the REAL
 * auth-providers and agent-sdk registrations in phase 2 order, then the REAL
 * Electron binding helper. `phase-2-libraries.ts` cannot load under Jest, so
 * its call site is pinned by reading the source.
 */
describe('Electron DI — named Claude account persistence (TASK_2026_719 B17)', () => {
  function buildAccountsContainer(withSqlite: boolean): DependencyContainer {
    const c = buildMinimalContainer();
    const logger = c.resolve<Logger>(TOKENS.LOGGER);
    registerAuthProvidersServices(c, logger);
    registerSdkServices(c, logger);
    // Leaf stubs for collaborators whose own graphs this harness does not
    // bind. The assertions cover only the account persistence slots.
    for (const token of [
      SDK_TOKENS.SDK_RUNTIME_STATE,
      SDK_TOKENS.SDK_MODULE_LOADER,
      SDK_TOKENS.SDK_SUBAGENT_HOOK_HANDLER,
      SDK_TOKENS.SDK_COMPACTION_CONFIG_PROVIDER,
      SDK_TOKENS.SDK_MODEL_SERVICE,
    ]) {
      c.register(token, { useValue: {} });
    }
    c.register(PLATFORM_TOKENS.PLATFORM_INFO, {
      useValue: { platform: process.platform },
    });
    c.register(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {
      useValue: {
        saveAccountBound: jest.fn(async () => undefined),
        resolveAccountBinding: jest.fn(async () => null),
      },
    });
    c.register<Pick<ProviderAccountService, 'readStoredSelection'>>(
      ProviderAccountService,
      {
        useValue: {
          readStoredSelection: jest.fn(async () => ({
            profileId: null,
            revision: -1,
          })),
        },
      },
    );
    if (withSqlite) {
      c.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {});
    }
    return c;
  }

  it('resolves plan usage from the registered auth-provider bindings', () => {
    const c = buildAccountsContainer(false);
    c.register(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER, { useValue: {} });
    c.register(AUTH_PROVIDERS_TOKENS.PLAN_CREDENTIAL_SOURCE, { useValue: {} });
    c.register(SDK_TOKENS.SDK_SESSION_QUOTA_PROBE, { useValue: {} });
    c.register(AUTH_PROVIDERS_TOKENS.SDK_CODEX_ACCOUNT_USAGE, { useValue: {} });
    expect(
      c.resolve<PlanUsageService>(AUTH_PROVIDERS_TOKENS.PLAN_USAGE_SERVICE),
    ).toBeInstanceOf(PlanUsageService);
  });

  it('binds the three tokens to one adapter and the query runner holds it', () => {
    const c = buildAccountsContainer(true);
    expect(registerClaudeNamedAccountBindings(c)).toBe(true);

    const adapter = c.resolve(ClaudeNamedAccountPersistence);
    expect(adapter).toBeInstanceOf(ClaudeNamedAccountPersistence);
    expect(c.resolve(SDK_NAMED_ACCOUNT_PERSISTENCE)).toBe(adapter);
    expect(c.resolve(SDK_SESSION_IMPORT_BINDING_LOOKUP)).toBe(adapter);
    expect(c.resolve(CLAUDE_LANE_ACCOUNT_PERSISTENCE)).toBe(adapter);
    expect(
      c.resolve(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_SELECTION_READER),
    ).not.toBeNull();

    const runner = c.resolve<{ accountPersistence: unknown }>(
      SDK_TOKENS.SDK_QUERY_RUNNER,
    );
    expect(runner.accountPersistence).not.toBeNull();
    expect(runner.accountPersistence).toBe(adapter);
  });

  it('keeps the null defaults when SQLITE_CONNECTION is not registered', () => {
    const c = buildAccountsContainer(false);
    expect(registerClaudeNamedAccountBindings(c)).toBe(false);
    expect(c.resolve(SDK_NAMED_ACCOUNT_PERSISTENCE)).toBeNull();
    expect(c.resolve(SDK_SESSION_IMPORT_BINDING_LOOKUP)).toBeNull();
    expect(c.isRegistered(CLAUDE_LANE_ACCOUNT_PERSISTENCE, true)).toBe(false);
    const runner = c.resolve<{ accountPersistence: unknown }>(
      SDK_TOKENS.SDK_QUERY_RUNNER,
    );
    expect(runner.accountPersistence).toBeNull();
  });

  it('phase 2 calls the binding helper after the SQLite block', () => {
    const source = fs.readFileSync(
      path.join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    const sqlite = source.indexOf(
      'registerPersistenceSqliteServices(container, logger);',
    );
    const bind = source.indexOf(
      'registerClaudeNamedAccountBindings(container)',
    );
    const sdk = source.indexOf('registerSdkServices(container, logger, {');
    expect(sqlite).toBeGreaterThan(-1);
    expect(sdk).toBeGreaterThan(-1);
    expect(bind).toBeGreaterThan(sqlite);
    expect(bind).toBeGreaterThan(sdk);
  });

  it('phase 2 binds the slow-statement sink before the SQLite connection is registered', () => {
    const source = fs.readFileSync(
      path.join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    const sink = source.indexOf(
      'container.register(PERSISTENCE_TOKENS.SQLITE_SLOW_STATEMENT_SINK',
    );
    const sqlite = source.indexOf(
      'registerPersistenceSqliteServices(container, logger);',
    );
    expect(sink).toBeGreaterThan(-1);
    expect(sink).toBeLessThan(sqlite);
    expect(
      EXPECTED_RESOLVABLE_TOKENS.some(
        ([name]) => name === 'SQLITE_SLOW_STATEMENT_SINK',
      ),
    ).toBe(true);
  });
});

/** Stubs the lane-listing constructor deps this container does not bind. */
function registerLaneModelListingFixtures(c: DependencyContainer): void {
  if (!c.isRegistered(TOKENS.CLI_DETECTION_SERVICE)) {
    c.register(TOKENS.CLI_DETECTION_SERVICE, { useValue: {} });
  }
  if (!c.isRegistered(AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH)) {
    c.register(AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH, { useValue: {} });
  }
  if (!c.isRegistered(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS)) {
    c.register(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS, { useValue: {} });
  }
  const persistence = CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_CONFIG_PERSISTENCE;
  if (!c.isRegistered(persistence)) {
    c.register(persistence, { useValue: {} });
  }
}

/**
 * TASK_2026_701 B12/B13 (A-smoke). Electron registers both
 * `PluginRpcHandlers` and `SkillsSynthesisRpcHandlers`. They are registered
 * in the host's handler phase, not by `registerSharedRpcHandlers`, so they
 * are not in the handler-only `EXPECTED_RESOLVABLE`. Resolving them over the
 * shared registrations proves the marketplace and Library services they
 * depend on (`CloneRebaseService`, `CloneProvenanceResolver`, and in Batch 20
 * the local-item approval and apply services) resolve. The host-phase
 * collaborators of `PluginRpcHandlers` are stubbed; their own wiring is
 * covered by the host's phase specs.
 */
describe('Electron DI — plugin and Library handler resolution (TASK_2026_701)', () => {
  let c: DependencyContainer;

  beforeAll(() => {
    c = buildMinimalContainer();
    c.register(HARNESS_SYNC_TOKENS.PROPAGATION, { useValue: {} });
    // Batch 20: the local-item services read the destination scanner, the
    // digest-checked repair, the guarded agent writer and the file system;
    // stubbed (when the minimal container lacks them) like the ports above.
    for (const token of [
      HARNESS_SYNC_TOKENS.DESTINATION_SCANNER,
      HARNESS_SYNC_TOKENS.BLOCKED_REPAIR,
      AGENT_GENERATION_TOKENS.AGENT_FILE_WRITER_SERVICE,
      PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER,
    ]) {
      if (!c.isRegistered(token)) c.register(token, { useValue: {} });
    }
    c.register(TOKENS.COMMAND_DISCOVERY_SERVICE, { useValue: {} });
    c.register(PLUGIN_MARKETPLACE_TOKENS.REGISTRY, { useValue: {} });
    c.register(PLUGIN_MARKETPLACE_TOKENS.INSTALLER, { useValue: {} });
    c.register(PLUGIN_MARKETPLACE_TOKENS.STATE_STORE, { useValue: {} });
  });

  it.each([
    ['PluginRpcHandlers', PluginRpcHandlers],
    ['SkillsSynthesisRpcHandlers', SkillsSynthesisRpcHandlers],
  ] as const)('resolves %s', (_name, token) => {
    let instance: unknown;
    expect(() => {
      instance = c.resolve<unknown>(token);
    }).not.toThrow();
    expect(instance).toBeDefined();
  });
});

describe('Electron DI — lane model listing', () => {
  it('resolves LANE_MODEL_LISTING as one singleton', () => {
    const c = buildMinimalContainer();
    registerLaneModelListingFixtures(c);

    const first: unknown = c.resolve(LANE_MODEL_LISTING_TOKEN);

    expect(first).toBeDefined();
    expect(c.resolve(LANE_MODEL_LISTING_TOKEN)).toBe(first);
  });
});

describe('Electron DI — structured decision', () => {
  it('resolves STRUCTURED_DECISION as one singleton', () => {
    const c = buildMinimalContainer();
    const logger = c.resolve<Logger>(TOKENS.LOGGER);
    registerSdkServices(c, logger);
    // The real service pulls SdkQueryRunner. The registration under test is
    // the structured-decision token; the query collaborator stays a stub.
    c.register(SDK_TOKENS.SDK_INTERNAL_QUERY_SERVICE, {
      useValue: { execute: () => Promise.reject(new Error('unused')) },
    });

    const first: unknown = c.resolve(STRUCTURED_DECISION_TOKEN);

    expect(first).toBeDefined();
    expect(c.resolve(STRUCTURED_DECISION_TOKEN)).toBe(first);
  });
});

/** Stubs AgentRpcHandlers deps this container does not bind. */
function registerAgentHandlerFixtures(c: DependencyContainer): void {
  if (!c.isRegistered(PLATFORM_TOKENS.STATE_STORAGE)) {
    c.register(PLATFORM_TOKENS.STATE_STORAGE, {
      useValue: {
        get: jest.fn(() => undefined),
        update: jest.fn(async () => undefined),
        keys: jest.fn(() => []),
      },
    });
  }
  if (!c.isRegistered(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)) {
    c.register(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, { useValue: {} });
  }
  if (!c.isRegistered(PLATFORM_TOKENS.PLATFORM_INFO)) {
    c.register(PLATFORM_TOKENS.PLATFORM_INFO, { useValue: {} });
  }
  if (!c.isRegistered(CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_REGISTRY)) {
    c.register(CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_REGISTRY, {
      useValue: {},
    });
  }
  if (!c.isRegistered(TOKENS.AGENT_PROCESS_MANAGER)) {
    c.register(TOKENS.AGENT_PROCESS_MANAGER, { useValue: {} });
  }
  if (!c.isRegistered(SDK_TOKENS.SDK_SESSION_METADATA_STORE)) {
    c.register(SDK_TOKENS.SDK_SESSION_METADATA_STORE, { useValue: {} });
  }
  registerLaneModelListingFixtures(c);
}

describe('Electron DI — decision model config (TL-59)', () => {
  it('registers lane routing once, before vscode-lm-tools and the RPC surface', () => {
    const phase2 = fs.readFileSync(
      path.join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    expect(phase2.match(/registerLaneRoutingServices\(/g)).toHaveLength(1);
    expect(phase2).toContain('registerLaneRoutingServices(container, logger);');
    expect(
      phase2.indexOf('LANE_ROUTING_TOKENS.PHASE_DEFINITION_READER'),
    ).toBeLessThan(
      phase2.indexOf('registerLaneRoutingServices(container, logger);'),
    );
    expect(phase2).toContain('SKILL_FILE_WRITER_TOKEN');

    const di = fs.readFileSync(path.join(__dirname, 'container.ts'), 'utf8');
    expect(di.indexOf('registerPhase2Libraries(root')).toBeLessThan(
      di.indexOf('registerPhase3Storage(root'),
    );
    const phase3 = fs.readFileSync(
      path.join(__dirname, 'phase-3-storage.ts'),
      'utf8',
    );
    expect(
      phase3.indexOf('registerVsCodeLmToolsServices(container, logger);'),
    ).toBeGreaterThan(-1);

    const main = fs.readFileSync(path.join(__dirname, '../main.ts'), 'utf8');
    expect(main.indexOf('bootstrapElectron(')).toBeLessThan(
      main.indexOf('wireRuntimePreWindow('),
    );
    const wire = fs.readFileSync(
      path.join(__dirname, '../activation/wire-runtime.ts'),
      'utf8',
    );
    expect(wire.indexOf('registerRpcSurface(')).toBeGreaterThan(-1);
  });

  it('resolves DECISION_MODEL_CONFIG and AgentRpcHandlers', () => {
    const c = buildMinimalContainer();
    registerAgentHandlerFixtures(c);
    registerLaneRoutingServices(c, c.resolve<Logger>(TOKENS.LOGGER));

    expect(DECISION_MODEL_CONFIG_TOKEN).toBe(
      LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
    );
    const config: unknown = c.resolve(
      LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
    );
    expect(config).toBeDefined();
    expect(c.resolve(LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG)).toBe(config);

    const handlers = c.resolve(AgentRpcHandlers);
    expect(handlers).toBeInstanceOf(AgentRpcHandlers);
  });

  it('resolves DECISION_MODEL_CATALOG and DecisionModelCatalogRpcHandlers', () => {
    const c = buildMinimalContainer();
    registerAgentHandlerFixtures(c);
    registerLaneRoutingServices(c, c.resolve<Logger>(TOKENS.LOGGER));

    expect(DECISION_MODEL_CATALOG_TOKEN).toBe(
      LANE_ROUTING_TOKENS.DECISION_MODEL_CATALOG,
    );
    const catalog: unknown = c.resolve(DECISION_MODEL_CATALOG_TOKEN);
    expect(catalog).toBeDefined();
    expect(c.resolve(DECISION_MODEL_CATALOG_TOKEN)).toBe(catalog);

    const handlers = c.resolve(DecisionModelCatalogRpcHandlers);
    expect(handlers).toBeInstanceOf(DecisionModelCatalogRpcHandlers);
  });
});

describe('Electron DI — lane outcomes', () => {
  it('registers outcomes once before CLI runtime and aliases after both libraries', () => {
    const source = fs.readFileSync(
      path.join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    const routing = source.indexOf(
      'registerLaneRoutingServices(container, logger);',
    );
    const outcomes = source.indexOf(
      'registerLaneOutcomeServices(container, logger);',
    );
    const runtime = source.indexOf(
      'registerCliAgentRuntimeServices(container, logger);',
    );
    expect(source).toMatch(
      /container\.register\(CLI_AGENT_RUNTIME_TOKENS\.MCP_ATTACHMENT_PROBE,\s*\{\s*useValue: mcpAttachmentObserver,\s*\}\);/,
    );
    expect(squash(source)).toContain(
      squash(
        'container.register<IAgentSpawnTrustedRoots>(CLI_AGENT_RUNTIME_TOKENS.AGENT_SPAWN_TRUSTED_ROOTS',
      ),
    );
    expect(source).toContain(
      "resolve(app.getPath('userData'), 'review', 'attempts')",
    );
    const reader = source.indexOf('useToken: LANE_OUTCOME_TOKENS.READER');
    const classifier = source.indexOf(
      'useToken: LANE_ROUTING_TOKENS.FAILURE_CLASSIFIER',
    );
    expect(source.match(/registerLaneOutcomeServices\(/g)).toHaveLength(1);
    expect(routing).toBeGreaterThan(-1);
    expect(outcomes).toBeGreaterThan(routing);
    expect(outcomes).toBeLessThan(runtime);
    expect(reader).toBeGreaterThan(outcomes);
    expect(classifier).toBeGreaterThan(outcomes);
    expect(source).toContain(
      'useToken: LANE_ROUTING_TOKENS.TASK_KIND_CLASSIFIER',
    );
    const orchestrator = fs.readFileSync(
      path.join(__dirname, 'container.ts'),
      'utf8',
    );
    const handlers = orchestrator.indexOf(
      'registerPhase4Handlers(root, logger);',
    );
    const start = orchestrator.indexOf(
      'startAndRegisterLaneOutcomes(root, logger,',
    );
    expect(source).not.toContain('startAndRegisterLaneOutcomes(');
    expect(start).toBeGreaterThan(handlers);
    expect(orchestrator).toContain('observeSubagentEnded: true');
  });

  it('resolves the lane-routing and lane-outcome aliases and starts their recorder', async () => {
    const c = buildMinimalContainer();
    c.register(PLATFORM_TOKENS.STATE_STORAGE, {
      useValue: {
        get: jest.fn(() => undefined),
        update: jest.fn(async () => undefined),
        keys: jest.fn(() => []),
      },
    });
    const logger = c.resolve<Logger>(TOKENS.LOGGER);
    registerLaneRoutingServices(c, logger);
    registerLaneOutcomeServices(c, logger);
    c.register(LANE_ROUTING_TOKENS.LANE_OUTCOME_READER, {
      useToken: LANE_OUTCOME_TOKENS.READER,
    });
    c.register(LANE_OUTCOME_TOKENS.FAILURE_CLASSIFIER, {
      useToken: LANE_ROUTING_TOKENS.FAILURE_CLASSIFIER,
    });
    c.register(LANE_OUTCOME_TOKENS.TASK_KIND_CLASSIFIER, {
      useToken: LANE_ROUTING_TOKENS.TASK_KIND_CLASSIFIER,
    });
    expect(c.resolve(LANE_ROUTING_TOKENS.LANE_OUTCOME_READER)).toBe(
      c.resolve(LANE_OUTCOME_TOKENS.READER),
    );
    expect(c.resolve(LANE_OUTCOME_TOKENS.FAILURE_CLASSIFIER)).toBe(
      c.resolve(LANE_ROUTING_TOKENS.FAILURE_CLASSIFIER),
    );
    expect(c.resolve(LANE_OUTCOME_TOKENS.TASK_KIND_CLASSIFIER)).toBe(
      c.resolve(LANE_ROUTING_TOKENS.TASK_KIND_CLASSIFIER),
    );
    expect(c.resolve(LANE_OUTCOME_TOKENS.RECORDER)).toBeDefined();
    const warn = jest.spyOn(logger, 'warn');
    startAndRegisterLaneOutcomes(c, logger);
    expect(warn).not.toHaveBeenCalledWith(
      'Lane outcomes start failed (non-fatal)',
      expect.anything(),
    );
    const disposer = c.resolve<LaneOutcomesDisposer>(
      LANE_OUTCOME_TOKENS.DISPOSER,
    );
    await expect(disposer.dispose()).resolves.toBeUndefined();
    warn.mockRestore();
  });
});

describe('Electron DI — trusted host kind', () => {
  it('resolves HOST_KIND as electron after phase 1 registration', () => {
    const c = buildMinimalContainer();
    const logger = c.resolve<Logger>(TOKENS.LOGGER);
    const userDataPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'ptah-host-kind-'),
    );

    // Phase 1 schedules SQLite usage finalization. This registration-only
    // test keeps the timer from opening the store during Jest teardown.
    jest.useFakeTimers();
    try {
      registerPhase1Infra(
        c,
        {
          appPath: userDataPath,
          userDataPath,
          logsPath: path.join(userDataPath, 'logs'),
          safeStorage: {
            isEncryptionAvailable: () => false,
            encryptString: (value: string) => Buffer.from(value),
            decryptString: (value: Buffer) => value.toString(),
          },
          dialog: {} as never,
          getWindow: () => null,
        },
        logger,
      );

      expect(c.resolve(PLATFORM_TOKENS.HOST_KIND)).toBe('electron');
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
      fs.rmSync(userDataPath, { recursive: true, force: true });
    }
  });
});

/**
 * The aliasing describe below calls `registerPhase4Handlers` on its own, so it
 * has to satisfy phase 4's phase-2 precondition itself.
 *
 * `registerPhase4Handlers` calls `registerChatServices`, which THROWS at
 * registration time — not at resolve time — unless
 * `OUTPUT_STYLE_TOKENS.SESSION_ACTIVATION` is already bound
 * (`rpc-handlers/src/lib/chat/di.ts`). `ChatSessionService` injects it and
 * `output-styles` owns it, so the precondition is cross-lib and cross-phase.
 *
 * The shipped Electron boot satisfies it three phases earlier —
 * `phase-2-libraries.ts:188` via `container.ts:43`, before
 * `phase-4-handlers.ts:85` via `container.ts:45` — so the ordering fault was
 * only ever in this harness. Calls the REAL `registerOutputStyleServices`
 * rather than stubbing the token, so the harness keeps tracking phase 2 if that
 * contract moves.
 */
function buildPhase4Container(): { c: DependencyContainer; logger: Logger } {
  const c = rootContainer.createChildContainer();
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
  } as unknown as Logger;

  registerOutputStyleServices(c, logger);
  // The isolated phase-4 alias test supplies the earlier-phase tokens that
  // registerHostRouting validates at registration time.
  for (const token of [
    LANE_ROUTING_TOKENS.HOST_ROUTING_SETTING,
    LANE_ROUTING_TOKENS.SCOPE_CHECK_SERVICE,
    LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE,
    LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
    SDK_TOKENS.SDK_NEXT_TURN_REMINDER_QUEUE,
    TOKENS.PTAH_API_BUILDER,
  ]) {
    c.register(token, { useValue: {} });
  }

  return { c, logger };
}

/**
 * `SDK_TOKENS.SDK_PROCESS_SPAWNER` must be resolvable by a phase-4 handler
 * (TASK_2026_385, plan Assumption 1).
 *
 * The Electron boot registers it in phase 2 (`phase-2-libraries.ts` ->
 * `registerSdkServices`), several phases before `registerPhase4Handlers` runs,
 * so a handler constructed in phase 4 can `@inject` it. This asserts that
 * ordering against the REAL `registerSdkServices`, not a hand-written
 * `container.register` copy of it — a copy would keep passing after the
 * production registration moved or was dropped.
 *
 * `OffThreadProcessSpawner` is the one implementation and its only dependency
 * is `TOKENS.LOGGER`, which the minimal container already provides.
 */
describe('Electron DI — SDK process spawner (plan Assumption 1)', () => {
  it('resolves SDK_PROCESS_SPAWNER from a container that has run phase 2', () => {
    const c = buildMinimalContainer();
    const logger = c.resolve<Logger>(TOKENS.LOGGER);

    registerSdkServices(c, logger);

    const spawner = c.resolve(SDK_TOKENS.SDK_PROCESS_SPAWNER);

    expect(spawner).toBeDefined();
    expect(typeof (spawner as { spawnProcess: unknown }).spawnProcess).toBe(
      'function',
    );
  });
});

describe('Electron DI — SDK budget-stop registry', () => {
  it('resolves the same registry instance on repeated requests', () => {
    const c = buildMinimalContainer();
    registerSdkServices(c, c.resolve<Logger>(TOKENS.LOGGER));
    const first = c.resolve(
      SDK_TOKENS.SDK_SUBAGENT_BUDGET_STOP_CALLBACK_REGISTRY,
    );
    expect(
      c.resolve(SDK_TOKENS.SDK_SUBAGENT_BUDGET_STOP_CALLBACK_REGISTRY),
    ).toBe(first);
    const idleCompaction = c.resolve(SDK_TOKENS.SDK_IDLE_COMPACTION);
    expect(c.resolve(SDK_TOKENS.SDK_IDLE_COMPACTION)).toBe(idleCompaction);
  });
});

/**
 * Risk R1 — duplicate `UpdateManager` instance.
 *
 * `PLATFORM_TOKENS.APP_UPDATER` must be an ALIAS of `UPDATE_MANAGER_TOKEN`,
 * never a second registration. `activation/post-window.ts` resolves
 * `UPDATE_MANAGER_TOKEN` and calls `start()`, which performs the GitHub
 * Releases check and mutates the manager's private `_currentState`; `main.ts`
 * disposes that same instance on will-quit. A second `UpdateManager` would be
 * the one `update:get-state` reads, so it would answer `{state:'idle'}` forever
 * — the update dialog would never appear and nothing would throw.
 *
 * This asserts against the REAL wiring in `registerPhase4Handlers`, not a copy
 * of it, and it asserts reference identity (`toBe`): the two unions are
 * structurally identical, so `toEqual` would pass under a duplicate-instance
 * wiring and prove nothing.
 */
describe('Electron DI — app updater token aliasing (Risk R1)', () => {
  it('resolves APP_UPDATER to the very same instance as UPDATE_MANAGER_TOKEN', () => {
    const { c, logger } = buildPhase4Container();
    // UpdateManager is @injectable and injects these three; they are its
    // constructor dependencies, not part of the wiring under test.
    c.register(TOKENS.LOGGER, { useValue: logger });
    c.register(TOKENS.WEBVIEW_MANAGER, {
      useValue: { broadcastMessage: jest.fn(async () => undefined) },
    });
    c.register(PLATFORM_TOKENS.STATE_STORAGE, {
      useValue: {
        get: jest.fn(() => undefined),
        update: jest.fn(async () => undefined),
        keys: jest.fn(() => []),
      },
    });

    registerPhase4Handlers(c, logger);
    expect(c.isRegistered(UPDATE_MANAGER_TOKEN)).toBe(true);

    const viaPort = c.resolve(PLATFORM_TOKENS.APP_UPDATER);
    const viaConcreteToken = c.resolve(UPDATE_MANAGER_TOKEN);

    expect(viaPort).toBeDefined();
    expect(viaPort).toBe(viaConcreteToken);
  });
});

/**
 * The backend-owned follow-up queue (TASK_2026_884) is registered by the REAL
 * `registerPhase4Handlers` (through `registerChatServices`) and resolves to one
 * singleton that subscribes to the agent adapter's queued follow-up states.
 */
describe('Electron DI — chat follow-up queue (TASK_2026_884)', () => {
  it('registers FOLLOW_UP_QUEUE in phase 4 and resolves one subscribed singleton', () => {
    const { c, logger } = buildPhase4Container();
    c.register(TOKENS.LOGGER, { useValue: logger });
    c.register(TOKENS.WEBVIEW_MANAGER, {
      useValue: { broadcastMessage: jest.fn(async () => undefined) },
    });
    c.register(PLATFORM_TOKENS.STATE_STORAGE, {
      useValue: {
        get: jest.fn(() => undefined),
        update: jest.fn(async () => undefined),
        keys: jest.fn(() => []),
      },
    });
    const onQueuedFollowUpState = jest.fn(() => () => undefined);
    c.register(TOKENS.AGENT_ADAPTER, { useValue: { onQueuedFollowUpState } });

    registerPhase4Handlers(c, logger);
    const entry = EXPECTED_RESOLVABLE_TOKENS.find(
      ([name]) => name === 'FOLLOW_UP_QUEUE',
    );
    expect(entry).toBeDefined();
    const token = entry?.[1] as InjectionToken<unknown>;
    expect(c.isRegistered(token)).toBe(true);

    const first = c.resolve(token);
    expect(c.resolve(token)).toBe(first);
    expect(onQueuedFollowUpState).toHaveBeenCalledTimes(1);
  });
});

describe('Electron DI — offline parent delivery activation', () => {
  it('registers the activation host in phase 4', () => {
    const { c, logger } = buildPhase4Container();
    c.register(TOKENS.LOGGER, { useValue: logger });
    registerPhase4Handlers(c, logger);
    const entry = EXPECTED_RESOLVABLE_TOKENS.find(
      ([name]) => name === 'PARENT_ACTIVATION_HOST',
    );
    expect(entry?.[1]).toBe(CLI_AGENT_RUNTIME_TOKENS.PARENT_ACTIVATION_HOST);
    expect(
      c.isRegistered(CLI_AGENT_RUNTIME_TOKENS.PARENT_ACTIVATION_HOST),
    ).toBe(true);
  });
});

/**
 * `PLATFORM_TOKENS.GIT_ROOT_WATCH_REGISTRY` (TASK_2026_855 D20) is bound by the
 * REAL `registerPhase4Handlers` to one `GitRootWatcherPool`, and
 * `GitWatchRpcHandlers` resolves against it. The heavy boot attaches that same
 * instance, so a second registration would leave leases on an unattached pool.
 */
describe('Electron DI — git root watch registry (TASK_2026_855)', () => {
  it('binds the registry to a single GitRootWatcherPool that GitWatchRpcHandlers resolves', () => {
    const { c, logger } = buildPhase4Container();
    c.register(TOKENS.LOGGER, { useValue: logger });
    c.register(TOKENS.RPC_HANDLER, {
      useValue: { registerMethod: jest.fn(), handleMessage: jest.fn() },
    });
    c.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      useValue: { getWorkspaceFolders: jest.fn(() => []) },
    });
    c.register(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, { useValue: {} });

    registerPhase4Handlers(c, logger);

    const registry = c.resolve(GIT_ROOT_WATCH_REGISTRY_TOKEN);
    expect(registry).toBeInstanceOf(GitRootWatcherPool);
    expect(c.resolve(PLATFORM_TOKENS.GIT_ROOT_WATCH_REGISTRY)).toBe(registry);
    expect(c.resolve(GitWatchRpcHandlers)).toBeDefined();
    expect(c.isRegistered(PLATFORM_TOKENS.SPACE_HOST)).toBe(true);
    expect(c.resolve(SPACE_STATE_SERVICE)).toBeInstanceOf(SpaceStateService);
  });
});

/**
 * `PLATFORM_TOKENS.WORKSPACE_WATCHER` (TASK_2026_437 C8) is bound in PHASE 0,
 * by the real `registerPhase0Platform`, so every later phase and the heavy boot
 * can inject it. Pinned here rather than in `expected-resolvable.ts` (plan
 * defect D2). Resolving must fork NOTHING — the host starts on the first
 * `watch` — and `will-quit` must get the very instance consumers hold.
 */
describe('Electron DI — workspace watcher (TASK_2026_437)', () => {
  it('resolves WORKSPACE_WATCHER from phase 0 as an unforked singleton', () => {
    const c = rootContainer.createChildContainer();
    const userDataPath = path.join(os.tmpdir(), `ptah-watch-di-${Date.now()}`);
    const fork = jest.fn();

    registerPhase0Platform(c, {
      appPath: userDataPath,
      userDataPath,
      logsPath: path.join(userDataPath, 'logs'),
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString(),
      },
      dialog: {} as never,
      getWindow: () => null,
      workspaceWatchHost: { host: { fork } },
    });

    const watcher = c.resolve<{ watch: unknown; dispose: unknown }>(
      PLATFORM_TOKENS.WORKSPACE_WATCHER,
    );
    expect(typeof watcher.watch).toBe('function');
    expect(typeof watcher.dispose).toBe('function');
    expect(c.resolve(PLATFORM_TOKENS.WORKSPACE_WATCHER)).toBe(watcher);
    expect(fork).not.toHaveBeenCalled();
  });

  it('phase 0 supplies the production host wiring when the caller passes none', () => {
    const c = rootContainer.createChildContainer();
    const userDataPath = path.join(
      os.tmpdir(),
      `ptah-watch-di-${Date.now()}-b`,
    );

    registerPhase0Platform(c, {
      appPath: userDataPath,
      userDataPath,
      logsPath: path.join(userDataPath, 'logs'),
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString(),
      },
      dialog: {} as never,
      getWindow: () => null,
    });

    expect(c.isRegistered(PLATFORM_TOKENS.WORKSPACE_WATCHER)).toBe(true);
    expect(() => c.resolve(PLATFORM_TOKENS.WORKSPACE_WATCHER)).not.toThrow();
    expect(c.isRegistered(PLATFORM_TOKENS.ARTIFACT_STORE)).toBe(true);
    expect(c.resolve(PLATFORM_TOKENS.ARTIFACT_STORE)).toBeDefined();
  });
});

/**
 * `TOKENS.MAIN_LOOP_WATCHDOG` (TASK_2026_437) is bound by
 * `registerVsCodeCorePlatformAgnostic`, which this host reaches through
 * `apps/ptah-electron/src/di/phase-1-infra.ts`. Pinned here rather than in `expected-resolvable.ts`, which
 * lists RPC handler classes only (batches.md plan defect D2). Resolving must
 * NOT start the worker — arming belongs to `armDiagnostics`.
 */
describe('Electron DI — main-loop watchdog (TASK_2026_437)', () => {
  it('resolves MAIN_LOOP_WATCHDOG as an unstarted singleton', () => {
    const c = rootContainer.createChildContainer();
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as unknown as Logger;
    c.register(TOKENS.LOGGER, { useValue: logger });
    registerVsCodeCorePlatformAgnostic(c, logger, {
      includeAuthAndTelemetry: false,
    });

    const watchdog = c.resolve<{
      running: boolean;
      setBreadcrumb: (key: string, value: string | number) => void;
    }>(TOKENS.MAIN_LOOP_WATCHDOG);

    expect(watchdog.running).toBe(false);
    expect(typeof watchdog.setBreadcrumb).toBe('function');
    expect(c.resolve(TOKENS.MAIN_LOOP_WATCHDOG)).toBe(watchdog);
  });
});

/**
 * `TOKENS.BACKGROUND_WORK_GOVERNOR` (TASK_2026_437 C14) is bound by
 * `registerVsCodeCorePlatformAgnostic`, which this host reaches through
 * `apps/ptah-electron/src/di/phase-1-infra.ts`. Pinned here rather than in `expected-resolvable.ts` (plan defect D2).
 * Resolving attaches no lag source and arms no timer; it starts clear.
 */
describe('Electron DI — background-work governor (TASK_2026_437)', () => {
  it('resolves BACKGROUND_WORK_GOVERNOR as a clear singleton', () => {
    const c = rootContainer.createChildContainer();
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as unknown as Logger;
    c.register(TOKENS.LOGGER, { useValue: logger });
    registerVsCodeCorePlatformAgnostic(c, logger, {
      includeAuthAndTelemetry: false,
    });

    const governor = c.resolve<{
      isClear: () => boolean;
      whenClear: () => Promise<string>;
    }>(TOKENS.BACKGROUND_WORK_GOVERNOR);

    expect(governor.isClear()).toBe(true);
    expect(typeof governor.whenClear).toBe('function');
    expect(c.resolve(TOKENS.BACKGROUND_WORK_GOVERNOR)).toBe(governor);
  });
});

/**
 * Session organization (TASK_2026_580, risk R-TL11, B2 follow-up).
 *
 * `WorktreeHookHandler`, `SessionForkService`, `PtahAPIBuilder` and the 584
 * `SessionSpawnerService` (R-TL8) are singletons that take
 * `PLATFORM_TOKENS.SESSION_ORGANIZATION_RECORDER` as an OPTIONAL constructor
 * argument. One resolved before phase 2 binds the
 * recorder keeps `undefined` for the life of the process and silently never
 * records. Capture also subscribes to the PostToolUse registry; without it,
 * `startSessionOrganization` reports a non-fatal failure and no PR is captured.
 *
 * The real Electron container cannot boot under Jest (see the header and
 * `phase-2-diagnostics-override.spec.ts`), so the call order is pinned by
 * reading the source, and the registrations run for real in that order:
 * `registerSdkServices` (phase 2), the session-organization pair (phase 2,
 * after the SQLite block), then `registerVsCodeLmToolsServices` (phase 3).
 */
describe('Electron DI — session organization recorder binding (TASK_2026_580 R-TL11)', () => {
  it('phase 2 registers and starts session organization once, after the SDK and SQLite registrations', () => {
    const phase2 = fs.readFileSync(
      path.join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    const at = (call: string): number => {
      const index = phase2.indexOf(call);
      expect(index).toBeGreaterThan(-1);
      return index;
    };

    expect(phase2.match(/registerSessionOrganizationServices\(/g)).toHaveLength(
      1,
    );
    expect(phase2.match(/startSessionOrganization\(/g)).toHaveLength(1);
    const register = at('registerSessionOrganizationServices(container);');
    expect(at('registerSdkServices(container, logger, {')).toBeLessThan(
      register,
    );
    expect(
      at('registerPersistenceSqliteServices(container, logger);'),
    ).toBeLessThan(register);
    expect(at('startTaskSpecsIndex(container, logger);')).toBeLessThan(
      register,
    );
    expect(
      at('registerTaskEndHookComposition(container, logger);'),
    ).toBeLessThan(at('startTaskSpecsIndex(container, logger);'));
    expect(register).toBeLessThan(at('startSessionOrganization(container);'));
    // Phase 2 itself never resolves a producer early.
    expect(phase2).not.toMatch(
      /SDK_WORKTREE_HOOK_HANDLER|SDK_SESSION_FORK_SERVICE|PTAH_API_BUILDER|SESSION_SPAWNER/,
    );

    // The API builder is registered in phase 3, after phase 2 bound the recorder.
    const orchestrator = fs.readFileSync(
      path.join(__dirname, 'container.ts'),
      'utf8',
    );
    const phase2At = orchestrator.indexOf('registerPhase2Libraries(root');
    expect(phase2At).toBeGreaterThan(-1);
    expect(phase2At).toBeLessThan(
      orchestrator.indexOf('registerPhase3Storage(root'),
    );
    expect(
      fs.readFileSync(path.join(__dirname, 'phase-3-storage.ts'), 'utf8'),
    ).toContain('registerVsCodeLmToolsServices(container, logger);');
  });

  /**
   * Phase 1's one binding plus phase 2 in production order. The connection is
   * never opened. `withCliAgentRuntime` adds the runtime registration (it sits
   * between the SDK and session organization in phase 2) with the spawner's
   * run collaborators stubbed, so constructing the spawner touches only the
   * SDK registries and the recorder.
   */
  function composePhase2(
    withCliAgentRuntime: boolean,
    captureDetection = false,
    isPackaged = false,
    hostPlatform = { platform: 'linux', arch: 'x64' },
    realPermissionOwner = false,
  ) {
    const c = buildMinimalContainer();
    const logger = c.resolve<Logger>(TOKENS.LOGGER);
    const output = createMockOutputChannel();
    c.register(PLATFORM_TOKENS.OUTPUT_CHANNEL, { useValue: output });
    // Phase 1 binds this in production; `SessionMetadataStore` injects it.
    c.register(PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE, {
      useValue: {
        get: jest.fn(() => undefined),
        update: jest.fn(async () => undefined),
        keys: jest.fn(() => []),
      },
    });

    registerSdkServices(c, logger);
    let detection: { getAdapter(cli: 'codex'): unknown } | undefined;
    if (withCliAgentRuntime) {
      registerElectronCodexLaneFactory(c, logger, {
        isPackaged,
        resourcesPath: process.cwd(),
        appPath: process.cwd(),
        env: process.env,
        platform: hostPlatform,
      });
      registerCliAgentRuntimeServices(c, logger);
      if (realPermissionOwner) registerElectronSdkLaneOwnerLookup(c);
      if (realPermissionOwner) registerElectronSdkSessionLivenessLookup(c);
      if (realPermissionOwner) {
        c.register(TOKENS.SUBAGENT_REGISTRY_SERVICE, { useValue: {} });
        c.register(TOKENS.WEBVIEW_MANAGER, { useValue: {} });
        c.register(CLI_AGENT_RUNTIME_TOKENS.LANE_OWNER_RESOLVER, {
          useValue: {},
        });
        c.register(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER, { useValue: {} });
        c.register<object>(LaneCompletionNotifier, {
          useValue: { replayOutbox: jest.fn(async () => undefined) },
        });
      }
      for (const token of [
        TOKENS.AGENT_PROCESS_MANAGER,
        TOKENS.CLI_DETECTION_SERVICE,
        TOKENS.AGENT_ADAPTER,
        ChildWorktreeProvisioner,
        LaneCompletionNotifier,
        SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER,
        MEMORY_CONTRACT_TOKENS.TRANSCRIPT_READER,
      ] as InjectionToken[]) {
        // A captured detector is the real one, resolved below.
        if (captureDetection && token === TOKENS.CLI_DETECTION_SERVICE)
          continue;
        if (realPermissionOwner && token === TOKENS.AGENT_PROCESS_MANAGER)
          continue;
        if (realPermissionOwner && token === LaneCompletionNotifier) continue;
        c.register(token, { useValue: {} });
      }
      // The constructor subscribes to prompt lifecycle events.
      if (!realPermissionOwner)
        c.register(SDK_TOKENS.SDK_PERMISSION_HANDLER, {
          useValue: { onPromptLifecycle: () => () => undefined },
        });
      // `AgentSpawnEnvironment` (not exported) is built for real; these two of
      // its dependencies are bound by other phase-2 libraries in production.
      for (const token of [
        SETTINGS_TOKENS.REASONING_SETTINGS,
        TOKENS.SENTRY_SERVICE,
      ]) {
        if (!c.isRegistered(token, true)) c.register(token, { useValue: {} });
      }
      if (captureDetection) {
        // The detector builds the Claude lane, whose spawn options reach these
        // producers. Other phase-2 libraries bind them in production; they
        // play no part in Codex adapter selection.
        for (const token of [
          TOKENS.SUBAGENT_REGISTRY_SERVICE,
          TOKENS.WEBVIEW_MANAGER,
          AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER,
          AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_AUTH_ENV_VIEW,
          AGENT_GENERATION_TOKENS.ENHANCED_PROMPTS_SERVICE,
          AUTH_PROVIDERS_TOKENS.SDK_MODEL_RESOLVER,
          AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER,
          SDK_TOKENS.PRICING_PROVIDER,
        ] as InjectionToken[]) {
          if (!c.isRegistered(token, true)) c.register(token, { useValue: {} });
        }
        detection = c.resolve<{ getAdapter(cli: 'codex'): unknown }>(
          TOKENS.CLI_DETECTION_SERVICE,
        );
      }
    }
    // Never opened: the store-open signal is subscribed but never fires.
    c.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      useValue: {
        isOpen: false,
        onDidOpen: () => ({ dispose: () => undefined }),
      },
    });
    // Bound by the platform registration (phase 1) in production; the
    // auto-link service reads worktree pointers and task.md through it.
    if (!c.isRegistered(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, true)) {
      c.register(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, { useValue: {} });
    }
    registerSessionOrganizationServices(c);
    startSessionOrganization(c);
    return { c, logger, output, detection };
  }

  /**
   * Phase 3's `registerVsCodeLmToolsServices`, which binds
   * `TOKENS.PTAH_API_BUILDER`. Required producer dependencies unrelated to
   * these checks (bound by other phase-2 libraries in production) are bare
   * stubs, as in `ptah-extension-vscode/src/di/surface-composition.spec.ts`.
   */
  function composePhase3(c: DependencyContainer, logger: Logger): void {
    c.register(TOKENS.CONTEXT_ORCHESTRATION_SERVICE, { useValue: {} });
    registerVsCodeLmToolsServices(c, logger);
    for (const token of [
      AUTH_PROVIDERS_TOKENS.SDK_MODEL_RESOLVER,
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER,
      AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_AUTH_ENV_VIEW,
      AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER,
      SDK_TOKENS.PRICING_PROVIDER,
      TOKENS.SUBAGENT_REGISTRY_SERVICE,
      TOKENS.WEBVIEW_MANAGER,
      MEMORY_CONTRACT_TOKENS.MEMORY_READER,
      MEMORY_CONTRACT_TOKENS.MEMORY_LISTER,
      PLATFORM_TOKENS.PLATFORM_INFO,
      PLUGIN_MARKETPLACE_TOKENS.STATE_STORE,
      TOKENS.WORKSPACE_ANALYZER_SERVICE,
      TOKENS.FILE_SYSTEM_MANAGER,
      TOKENS.CONTEXT_SIZE_OPTIMIZER,
      TOKENS.MONOREPO_DETECTOR_SERVICE,
      TOKENS.DEPENDENCY_ANALYZER_SERVICE,
      TOKENS.FILE_RELEVANCE_SCORER,
      TOKENS.TOKEN_COUNTER_SERVICE,
      TOKENS.WORKSPACE_INDEXER_SERVICE,
      TOKENS.PROJECT_DETECTOR_SERVICE,
      TOKENS.CONTEXT_ENRICHMENT_SERVICE,
      TOKENS.DEPENDENCY_GRAPH_SERVICE,
      TOKENS.TREE_SITTER_PARSER_SERVICE,
      TOKENS.AST_ANALYSIS_SERVICE,
      TOKENS.AGENT_PROCESS_MANAGER,
      TOKENS.CLI_DETECTION_SERVICE,
      PLATFORM_TOKENS.DIAGNOSTICS_PROVIDER,
    ]) {
      if (!c.isRegistered(token, true)) c.register(token, { useValue: {} });
    }
  }

  it('composes the Electron route and policy ports for MCP lane dispatch', async () => {
    const { c, logger } = composePhase2(false);
    composePhase3(c, logger);
    const workspace = c.resolve<{ getConfiguration: jest.Mock }>(
      PLATFORM_TOKENS.WORKSPACE_PROVIDER,
    );
    workspace.getConfiguration.mockImplementation((section, key, fallback) =>
      section === 'ptah' && key === 'agentOrchestration.spawnRoutingPolicy'
        ? 'enforce'
        : fallback,
    );
    const facts = {
      routeId: 'electron',
      phaseId: 'implement',
      laneId: 'claude',
      model: 'default',
      effort: 'medium',
      source: 'ranking',
      decisionModel: null,
      proposalConfidence: null,
    };
    const rankForSpawn = jest
      .fn()
      .mockResolvedValue({ kind: 'unavailable', reason: 'no eligible lane' });
    const decide = jest.fn().mockResolvedValue({
      stage: 'gate-0.1',
      routeId: 'electron-gate',
      phases: [],
      unavailable: [],
      lanes: [],
      learn: 'none',
      expiresAt: '',
      refreshIf: [],
    });
    c.registerInstance(LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE, {
      decide,
      rankForSpawn,
      spawnFacts: () => facts,
      spawnContext: () => null,
    });
    const api = c.resolve<PtahAPIBuilder>(TOKENS.PTAH_API_BUILDER).build();
    expect(api.route.readSpawnRoutingPolicy?.()).toBe('enforce');
    // Electron-wired readSpawnRoutingPolicy enforces gate pins at RouteNamespace.decide
    // and direct pins at Code Mode api.agent.spawn.
    await expect(
      api.route.decide({
        stage: 'gate-0.1',
        request: 'pin without reason',
        taskType: 'FEATURE',
        depth: 'Minimal',
        phases: [{ id: 'build', kind: 'implement' }],
        pins: [{ phaseId: 'build', executor: 'codex' }],
      }),
    ).rejects.toThrow(/requires a pinReason under enforce/);
    expect(decide).not.toHaveBeenCalled();
    await expect(
      api.agent.spawn({ task: 'code mode pin', cli: 'codex' }),
    ).rejects.toThrow(/pinReason/);
    const startedAt = '2026-12-02T00:00:00Z';
    const agentId = 'child' as Awaited<
      ReturnType<typeof api.agent.spawn>
    >['agentId'];
    const spawn = jest.spyOn(api.agent, 'executeSpawn').mockResolvedValue({
      agentId,
      cli: 'codex',
      status: 'running',
      startedAt,
    });
    jest.spyOn(api.agent, 'beginSpawn').mockReturnValue({ agentId, startedAt });
    jest.spyOn(api.agent, 'list').mockResolvedValue([]);
    api.agent.spawnLimitModel = (request) => request.model;
    const dispatcher = new AgentToolDispatcher(api, logger, 'electron-session');
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call' } as const;
    await dispatcher.dispatch('agent_spawn', request, {
      task: 'named',
      cli: 'codex',
      pinReason: 'lane required',
    });
    await dispatcher.dispatch('agent_spawn', request, {
      task: 'override',
      cli: 'codex',
      pinReason: 'override lane required',
      route: { routeId: facts.routeId, phaseId: facts.phaseId },
    });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[1]?.[1]).toMatchObject({
      parentSessionId: 'electron-session',
      cli: 'codex',
      routingSource: 'pin',
      route: { routeId: facts.routeId, phaseId: facts.phaseId },
    });
  });

  it('the bound recorder reaches all three producers and capture subscribes to PostToolUse', () => {
    const { c, logger, output } = composePhase2(false);
    composePhase3(c, logger);

    const recorder = c.resolve(PLATFORM_TOKENS.SESSION_ORGANIZATION_RECORDER);
    expect(recorder).toBe(c.resolve(SESSION_ORGANIZATION_TOKENS.SERVICE));
    expect(
      c.resolve<{ recorder: unknown }>(SDK_TOKENS.SDK_WORKTREE_HOOK_HANDLER)
        .recorder,
    ).toBe(recorder);
    expect(
      c.resolve<{ recorder: unknown }>(SDK_TOKENS.SDK_SESSION_FORK_SERVICE)
        .recorder,
    ).toBe(recorder);
    expect(
      c.resolve<{ sessionOrganizationRecorder: unknown }>(
        TOKENS.PTAH_API_BUILDER,
      ).sessionOrganizationRecorder,
    ).toBe(recorder);
    // B2: the registry is bound on this host and capture actually subscribed.
    expect(
      c.isRegistered(SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY, true),
    ).toBe(true);
    expect(
      c.resolve<PostToolUseCallbackRegistry>(
        SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY,
      ).size,
    ).toBeGreaterThan(0);
    // TASK_2026_854: auto-link subscribed to both prompt registries and the
    // session-id registry (next to capture's own subscription there).
    for (const token of [
      SDK_TOKENS.SDK_USER_PROMPT_SUBMIT_CALLBACK_REGISTRY,
      SDK_TOKENS.SDK_USER_PROMPT_EXPANSION_REGISTRY,
      SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY,
    ]) {
      expect(c.resolve<{ size: number }>(token).size).toBeGreaterThan(0);
    }
    expect(
      c.resolve<{ size: number }>(
        SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY,
      ).size,
    ).toBeGreaterThan(1);
    expect(
      output.__state.lines.filter((line) =>
        line.startsWith('[SessionOrganization]'),
      ),
    ).toEqual([]);
  });

  it('resolves one lane instruction file store for the Electron runtime', () => {
    const { c } = composePhase2(true);
    const token = CLI_AGENT_RUNTIME_TOKENS.LANE_INSTRUCTION_FILE_STORE;
    expect(c.resolve(token)).toBe(c.resolve(token));
  });

  it('binds the production SDK lane owner port to the resolved process manager', () => {
    const { c } = composePhase2(
      true,
      false,
      false,
      { platform: 'linux', arch: 'x64' },
      true,
    );
    const owner = c.resolve<SdkCliAgentOwnerLookup>(
      SDK_TOKENS.SDK_CLI_AGENT_OWNER_LOOKUP,
    );
    const handler = c.resolve<SdkPermissionHandler>(
      SDK_TOKENS.SDK_PERMISSION_HANDLER,
    );
    expect(Reflect.get(handler, 'agentOwnerLookup')).toBe(owner);
    expect(owner.findAgentInfo('lane-1')).toBeUndefined();

    const manager = c.resolve<AgentProcessManager>(
      TOKENS.AGENT_PROCESS_MANAGER,
    );
    const parentSessionId = '11111111-2222-4333-8444-555555555555';
    manager.restoreAgents(
      [
        {
          cliSessionId: 'cli-session-1',
          cli: 'codex',
          agentId: 'lane-1' as Parameters<
            AgentProcessManager['restoreAgents']
          >[0][number]['agentId'],
          task: 'Review changes',
          startedAt: '2026-11-07T10:00:00.000Z',
          status: 'stopped',
        },
      ],
      '/workspace/root',
      parentSessionId,
    );
    expect(owner.findAgentInfo('lane-1')).toMatchObject({
      parentSessionId,
      status: 'stopped',
    });
  });

  it('binds the production SDK session-liveness port, fail-closed for an unknown session', () => {
    const { c } = composePhase2(
      true,
      false,
      false,
      { platform: 'linux', arch: 'x64' },
      true,
    );
    const liveness = c.resolve<SdkSessionLivenessLookup>(
      SDK_TOKENS.SDK_SESSION_LIVENESS_LOOKUP,
    );
    expect(liveness.isSessionLive('11111111-2222-4333-8444-555555555555')).toBe(
      false,
    );
  });

  it('registers the lane message services once in phase 2', () => {
    const { c } = composePhase2(true);
    for (const token of EXPECTED_AGENT_MESSAGE_TOKENS) {
      expect(c.isRegistered(token, true)).toBe(true);
    }
    const receiptStore = EXPECTED_AGENT_MESSAGE_TOKENS[1];
    expect(c.resolve(receiptStore)).toBe(c.resolve(receiptStore));
  });

  it('resolves native Codex through phase 2 when unpackaged', () => {
    const { detection } = composePhase2(true, true);
    expect(detection?.getAdapter('codex')).toBeInstanceOf(
      CodexAppServerLaneAdapter,
    );
  });

  it('binds native Codex when packaged on linux/x64', () => {
    const { c, detection } = composePhase2(true, true, true);
    expect(c.isRegistered(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY)).toBe(
      true,
    );
    const codex = detection?.getAdapter('codex');
    expect(codex).toBeInstanceOf(CodexAppServerLaneAdapter);
  });

  it('binds native Codex through phase 2 when packaged on win32/x64', () => {
    const { c, detection } = composePhase2(true, true, true, {
      platform: 'win32',
      arch: 'x64',
    });
    expect(c.isRegistered(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY)).toBe(
      true,
    );
    expect(detection?.getAdapter('codex')).toBeInstanceOf(
      CodexAppServerLaneAdapter,
    );
  });

  it('the bound recorder reaches the child-session spawner (R-TL8)', () => {
    const { c } = composePhase2(true);

    const recorder = c.resolve(PLATFORM_TOKENS.SESSION_ORGANIZATION_RECORDER);
    expect(recorder).toBe(c.resolve(SESSION_ORGANIZATION_TOKENS.SERVICE));
    expect(
      c.resolve<{ organizationRecorder: unknown }>(
        CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER,
      ).organizationRecorder,
    ).toBe(recorder);
  });

  /**
   * TASK_2026_623 assumption A2. `LanePlanLimitsRpcHandlers` is a lib-owned,
   * capability-gated family: `registerRpcSurface` runs
   * `container.resolve(ctor).register()` for it, with no `registerSingleton`
   * in `phase-4-handlers.ts`. Its third constructor slot is
   * `TOKENS.PTAH_API_BUILDER`, bound in phase 3, so it must resolve against
   * the phase-2-plus-phase-3 composition and register its one method.
   */
  it('resolves LanePlanLimitsRpcHandlers against the phase-3 API builder and registers agent:getLanePlanLimits (A2)', () => {
    const { c, logger } = composePhase2(false);
    composePhase3(c, logger);

    const handlers = c.resolve(LanePlanLimitsRpcHandlers);
    expect(handlers).toBeInstanceOf(LanePlanLimitsRpcHandlers);
    expect((handlers as unknown as { apiBuilder: unknown }).apiBuilder).toBe(
      c.resolve(TOKENS.PTAH_API_BUILDER),
    );

    const rpcHandler = c.resolve<{ registerMethod: jest.Mock }>(
      TOKENS.RPC_HANDLER,
    );
    rpcHandler.registerMethod.mockClear();
    handlers.register();
    const registered = rpcHandler.registerMethod.mock.calls.map(
      ([method]) => method as string,
    );
    expect(registered).toEqual([...LanePlanLimitsRpcHandlers.METHODS]);
    expect(registered).toEqual(['agent:getLanePlanLimits']);
  });

  /**
   * TASK_2026_2421. `CliSetupRpcHandlers` is a lib-owned family behind the
   * `cliSetup` capability; its runner and launcher are bound by
   * `cli-setup-composition.ts` in phase 2 and resolve lazily against the CLI
   * detection service and the Claude Code detector.
   */
  it('resolves CliSetupRpcHandlers against the phase-2 composition and registers its four methods', () => {
    const { c, logger } = composePhase2(true);
    registerElectronCliSetup(c, logger);
    if (!c.isRegistered(TOKENS.WEBVIEW_MANAGER, true)) {
      c.register(TOKENS.WEBVIEW_MANAGER, {
        useValue: { broadcastMessage: jest.fn() },
      });
    }

    const handlers = c.resolve(CliSetupRpcHandlers);
    expect(handlers).toBeInstanceOf(CliSetupRpcHandlers);
    expect((handlers as unknown as { runner: unknown }).runner).toBe(
      c.resolve(CLI_AGENT_RUNTIME_TOKENS.CLI_INSTALL_RUNNER),
    );
    expect((handlers as unknown as { launcher: unknown }).launcher).toBe(
      c.resolve(CLI_AGENT_RUNTIME_TOKENS.CLI_SIGN_IN_LAUNCHER),
    );

    const rpcHandler = c.resolve<{ registerMethod: jest.Mock }>(
      TOKENS.RPC_HANDLER,
    );
    rpcHandler.registerMethod.mockClear();
    handlers.register();
    const registered = rpcHandler.registerMethod.mock.calls.map(
      ([method]) => method as string,
    );
    expect(registered).toEqual([
      'agent:installCli',
      'agent:cancelCliInstall',
      'agent:getCliInstallState',
      'agent:openCliSignIn',
    ]);
    const phase2 = fs.readFileSync(
      path.join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    expect(phase2.match(/registerElectronCliSetup\(/g)).toHaveLength(1);
  });

  /**
   * TASK_2026_886 D39. `PtahAPIBuilder` takes the task-end run reader as an
   * optional slot, so once phase 2 binds the hook, building the API builder
   * builds the reader and the detector with every host port. Phase 2 order:
   * task-specs, then the hook composition (SQLite registered), then phase 3.
   */
  it('resolves the API builder with the task-end hook bound, and every task-end token (D39)', () => {
    const { c, logger } = composePhase2(false);
    // Phase 0 (`registerPlatformElectronServices`) binds the git cleanup port
    // in the real host; this harness skips phase 0, so stub it. The API
    // builder's optional close-out slot builds TaskCloseOutService eagerly.
    c.register(Symbol.for('PtahTaskEndGitCleanupPort'), {
      useValue: {
        inspectTaskWorktree: jest.fn(),
        removeWorktree: jest.fn(),
        deleteBranch: jest.fn(),
      },
    });
    registerTaskSpecsServices(c, logger);
    registerTaskEndHookComposition(c, logger);
    composePhase3(c, logger);

    const builder = c.resolve<{ taskEndRunReader: unknown }>(
      TOKENS.PTAH_API_BUILDER,
    );
    for (const [, token] of EXPECTED_TASK_END_TOKENS) {
      expect(c.resolve(token)).toBe(c.resolve(token));
    }
    expect(builder.taskEndRunReader).toBe(
      c.resolve(EXPECTED_TASK_END_TOKENS[2][1]),
    );
  });

  it('subscribes the Electron host coordinator to the API builder’s task transition singleton', () => {
    const { c, logger } = composePhase2(false);
    registerTaskSpecsServices(c, logger);
    registerLaneRoutingServices(c, logger);
    c.registerInstance(LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE, {
      decideHostGate: jest.fn(),
    });
    composePhase3(c, logger);
    registerHostRouting(c);

    const transitions = c.resolve<TaskStatusTransitionRegistry>(
      TASK_SPECS_TOKENS.TASK_STATUS_TRANSITION_REGISTRY,
    );
    const subscribe = jest.spyOn(transitions, 'register');
    const builder = c.resolve<{ taskTransitions: unknown }>(
      TOKENS.PTAH_API_BUILDER,
    );
    const coordinator = c.resolve<{ dispose(): void }>(
      CHAT_TOKENS.HOST_ROUTING_COORDINATOR,
    );
    expect(builder.taskTransitions).toBe(transitions);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(
      c.resolve<{ size: number }>(
        SDK_TOKENS.SDK_PLAN_APPROVED_CALLBACK_REGISTRY,
      ).size,
    ).toBe(1);
    coordinator.dispose();
  });
});

describe('Electron SDK runtime defaults before bootstrap', () => {
  it('registers every runtime port and keeps native disabled until host binding', () => {
    const c = buildMinimalContainer();
    registerSdkServices(c, c.resolve<Logger>(TOKENS.LOGGER));
    for (const token of EXPECTED_RUNTIME_TOKENS)
      expect(c.isRegistered(token, true)).toBe(true);
    for (const token of EXPECTED_NULL_RUNTIME_TOKENS)
      expect(c.resolve(token)).toBeNull();
    expect(c.resolve(SDK_TOKENS.RUNTIME_HOST_CAPABILITIES)).toEqual({
      nativeCodex: false,
    });
  });
});

/**
 * `CRON_TOKENS.CRON_MODEL_CAP` (TASK_2026_2430 item 5, B6b) is an optional
 * port bound in phase 2 to `LANE_ROUTING_TOKENS.ROUTING_RULES_MODEL_CAP`.
 * Pinned here rather than in `expected-resolvable.ts`, which lists handler
 * classes only (see comments in `expected-resolvable.ts:227-263`).
 */
describe('Electron DI — cron model cap (TASK_2026_2430)', () => {
  it('binds CRON_MODEL_CAP after lane-routing and before cron-scheduler in phase-2-libraries.ts', () => {
    const phase2 = fs.readFileSync(
      path.join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    const laneRouting = phase2.indexOf(
      'registerLaneRoutingServices(container, logger);',
    );
    const modelCap = phase2.indexOf('registerElectronCronModelCap(container);');
    const cron = phase2.indexOf(
      'registerCronSchedulerServices(container, logger);',
    );
    expect(laneRouting).toBeGreaterThan(-1);
    expect(modelCap).toBeGreaterThan(laneRouting);
    expect(cron).toBeGreaterThan(modelCap);
  });

  it('resolves CRON_MODEL_CAP to the RoutingRulesModelCap singleton and injects it into JobRunner', async () => {
    const c = buildMinimalContainer();
    const logger = c.resolve<Logger>(TOKENS.LOGGER);
    c.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      useValue: {
        getWorkspaceRoot: () => '/ws/cron',
        getWorkspaceFolders: () => [],
        getConfiguration: (_section: string, key: string) =>
          key === 'agentOrchestration.routingRules'
            ? [{ id: 'global-cap', match: {}, set: { maxTier: 'sonnet' } }]
            : undefined,
      },
    });
    registerLaneRoutingServices(c, logger);
    c.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, { useValue: {} });
    c.register(SDK_TOKENS.SDK_INTERNAL_QUERY_SERVICE, {
      useValue: { execute: jest.fn() },
    });
    c.register(SDK_TOKENS.SDK_WORKSPACE_LLM_RESOLVER, {
      useValue: { resolveForPath: jest.fn(), resolveSetup: jest.fn() },
    });
    c.register(CRON_TOKENS.CRON_POWER_MONITOR, {
      useValue: new NoopPowerMonitor(),
    });
    registerElectronCronModelCap(c);
    registerCronSchedulerServices(c, logger);

    expect(c.isRegistered(CRON_TOKENS.CRON_MODEL_CAP)).toBe(true);
    const cap = c.resolve<ScheduledModelCapPort>(CRON_TOKENS.CRON_MODEL_CAP);
    expect(cap).toBeInstanceOf(RoutingRulesModelCap);
    expect(cap).toBe(c.resolve(LANE_ROUTING_TOKENS.ROUTING_RULES_MODEL_CAP));

    const runner = c.resolve<JobRunner>(CRON_TOKENS.CRON_JOB_RUNNER);
    expect(runner).toBeInstanceOf(JobRunner);
    expect((runner as unknown as { modelCap: unknown }).modelCap).toBe(cap);
    expect(
      (runner as unknown as { workspaceSettings: unknown }).workspaceSettings,
    ).toBe(c.resolve(PLATFORM_TOKENS.WORKSPACE_PROVIDER));

    await expect(cap.capModel('claude-opus-4-6', '/ws/cron')).resolves.toEqual({
      model: 'sonnet',
      capped: true,
    });
    await expect(cap.capModel('claude-haiku-4-5', '/ws/cron')).resolves.toEqual(
      {
        model: 'claude-haiku-4-5',
        capped: false,
      },
    );
  });
});

describe('Electron GitHub DI smoke', () => {
  it('resolves singleton setup without publishing renderer methods', async () => {
    const c = rootContainer.createChildContainer();
    const spawnProcess = jest.fn();
    c.register(SDK_TOKENS.SDK_PROCESS_SPAWNER, { useValue: { spawnProcess } });
    registerElectronGithubSetup(c, { warn: jest.fn() } as unknown as Logger, {
      cwd: process.cwd(),
      mainWindow: {
        mainWindowId: () => null,
        captureDelivery: () => () => undefined,
        onReload: () => () => undefined,
        onDestroyed: () => () => undefined,
      },
    });
    const service = c.resolve<{ terminateAll(): Promise<string> }>(
      GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE,
    );
    expect(service).toBe(c.resolve(GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE));
    for (const token of [
      GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE,
      GITHUB_SETUP_TOKENS.GH_RESOLVER,
    ])
      expect(
        EXPECTED_RESOLVABLE_TOKENS.some(([, value]) => value === token),
      ).toBe(true);
    expect(spawnProcess).not.toHaveBeenCalled();
    await service.terminateAll();
  });
});
