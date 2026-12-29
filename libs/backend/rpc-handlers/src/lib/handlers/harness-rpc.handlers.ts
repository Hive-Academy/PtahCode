/**
 * Harness RPC Handlers — thin facade.
 *
 * Registers the sixteen `harness:*` RPC methods and delegates each call to one
 * of the extracted harness services:
 *
 *   - `HarnessWorkspaceContextService`   — workspace detection, agent roster, skill discovery.
 *   - `HarnessSuggestionService`         — persona → config suggestion, freeform intent analysis.
 *   - `HarnessSubagentDesignService`     — subagent fleet design.
 *   - `HarnessSkillGenerationService`    — SKILL.md spec generation.
 *   - `HarnessDocumentGenerationService` — PRD document generation.
 *   - `HarnessPromptBuilderService`      — template-based system-prompt + CLAUDE.md builders.
 *   - `HarnessConfigStore`               — filesystem persistence for CLAUDE.md, settings.json, presets.
 *   - `HarnessWorkflowPromptService`     — composes the agent-driven workflow seed prompt.
 *   - `HarnessFsService`                 — custom-skill plugin write + MCP-config discovery.
 *
 * The METHODS tuple is kept in sync with `RpcMethodName` so `SHARED_HANDLERS`
 * coverage + runtime disjoint-ness both keep working.
 *
 * Error handling is centralised via the private `runRpc` helper: every delegate
 * call is wrapped once, mirroring the pre-extraction try/log/sentry boilerplate
 * without duplicating it at every call site. `wire()` is a thin sugar that
 * combines `runRpc` with `rpcHandler.registerMethod` so each register* method
 * stays a one-liner-plus-delegate.
 *
 * `registerHarnessServices(container)` from `@ptah-extension/rpc-handlers` must
 * be invoked BEFORE `registerAllRpcHandlers(container)` resolves this class —
 * the service registration order is documented in `../harness/di.ts`.
 */

import { findOpenWorkspaceRoot } from '../utils/workspace-authorization';
import { existsSync, readFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { injectable, inject, DependencyContainer } from 'tsyringe';
import { z } from 'zod';
import {
  Logger,
  RpcHandler,
  RpcUserError,
  TOKENS,
} from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import { SDK_TOKENS, PluginLoaderService } from '@ptah-extension/agent-sdk';
import {
  HARNESS_SYNC_TOKENS,
  resolveHarnessWorkspaceRoot,
  transformSkillMarkdown,
  type HarnessPropagationService,
  type HarnessPropagationReport,
  type SkillSyncGate,
} from '@ptah-extension/harness-sync';
import {
  FileType,
  PLATFORM_TOKENS,
  PlatformType,
  type IPlatformInfo,
  type IWorkspaceProvider,
  type IPlatformCommands,
  type IHarnessProposalStore,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import {
  SKILL_DRAFT_CHANGED_ERROR_MESSAGE,
  SKILL_DRAFT_NOT_FOUND_ERROR_MESSAGE,
  SkillDraftRefusalError,
  SkillDraftsBusyError,
  SkillDraftStore,
  checkSkillDraftConflict,
  computeSkillDraftContentHash,
  readProjectState,
  sameCanonicalWorkspacePath,
  seedProjectStateFile,
  writeHarnessSkillSource,
  type WriteHarnessSkillSourceResult,
} from '@ptah-extension/vscode-lm-tools';
import type { UserLayerMirrorService } from '@ptah-extension/agent-generation';
import {
  USER_LAYER_MIRROR_SERVICE_TOKEN,
  resolveSkillsRoot,
} from '@ptah-extension/skill-synthesis';
import {
  buildBlueprintSeedState,
  buildSeedProjectState,
  getBlueprint,
  refreshBuildPathSuggestionForState,
} from '@ptah-extension/shared/schemas';
import { probeStackToolchain } from '@ptah-extension/workspace-intelligence';
import {
  PLUGIN_MARKETPLACE_TOKENS,
  buildExternalPluginId,
  type ExternalPluginStateStore,
} from '@ptah-extension/plugin-marketplace';
import type {
  HarnessInitializeParams,
  HarnessInitializeResponse,
  HarnessSuggestConfigParams,
  HarnessSuggestConfigResponse,
  HarnessSearchSkillsParams,
  HarnessSearchSkillsResponse,
  HarnessCreateSkillParams,
  HarnessCreateSkillResponse,
  HarnessSkillDraftAcceptParams,
  HarnessSkillDraftAcceptResponse,
  HarnessSkillDraftDiscardParams,
  HarnessSkillDraftDiscardResponse,
  HarnessSkillDraftListParams,
  HarnessSkillDraftListResponse,
  HarnessSkillDraftView,
  HarnessDiscoverMcpParams,
  HarnessDiscoverMcpResponse,
  HarnessGeneratePromptParams,
  HarnessGeneratePromptResponse,
  HarnessGenerateClaudeMdParams,
  HarnessGenerateClaudeMdResponse,
  HarnessApplyParams,
  HarnessApplyResponse,
  HarnessSavePresetParams,
  HarnessSavePresetResponse,
  HarnessLoadPresetsParams,
  HarnessLoadPresetsResponse,
  HarnessDesignAgentsParams,
  HarnessDesignAgentsResponse,
  HarnessGenerateSkillsParams,
  HarnessGenerateSkillsResponse,
  HarnessGenerateDocumentParams,
  HarnessGenerateDocumentResponse,
  HarnessAnalyzeIntentParams,
  HarnessAnalyzeIntentResponse,
  HarnessStartNewProjectParams,
  HarnessStartNewProjectResult,
  HarnessExtractFactsParams,
  HarnessExtractFactsResult,
  HarnessGetProjectStateParams,
  HarnessGetProjectStateResult,
  NewProjectIntake,
  HarnessGetProposalParams,
  HarnessGetProposalResult,
  HarnessWorkflowPromptResponse,
  HarnessHealthParams,
  HarnessHealthResult,
  HarnessReconcileParams,
  HarnessReconcileResult,
  HarnessRemoveParams,
  HarnessRemoveResult,
  HarnessRepairBlockedParams,
  HarnessRepairBlockedResult,
  HarnessGetSkillSelectionParams,
  HarnessGetSkillSelectionResult,
  HarnessSetSkillSelectionParams,
  HarnessSetSkillSelectionResult,
  RpcMethodName,
  ExternalPluginRef,
  StackProfile,
  StackProfileId,
  ToolchainProbeResult,
} from '@ptah-extension/shared';
import {
  MESSAGE_TYPES,
  revealHiddenCharacters,
  resolveStackProfileForPlatform,
} from '@ptah-extension/shared';
import type { ProjectState } from '@ptah-extension/shared';

const SkillProjectionManifestSchema = z.object({
  entries: z.record(z.string(), z.object({ source: z.string() })),
});

const HarnessSkillDraftListParamsSchema = z.strictObject({});
const HarnessSkillDraftAcceptParamsSchema = z.strictObject({
  draftId: z.string().min(1),
  contentHash: z.string().min(1),
});
const HarnessSkillDraftDiscardParamsSchema = z.strictObject({
  draftId: z.string().min(1),
});

class AuthoredSkillProjectionError extends Error {
  constructor(
    readonly skillId: string,
    readonly skillPath: string,
    reason: string,
  ) {
    super(
      `Skill source was created at ${skillPath}, but native projection failed: ${reason}`,
    );
    this.name = 'AuthoredSkillProjectionError';
  }
}

import { HARNESS_TOKENS } from '../harness/tokens';
import {
  buildNewProjectSeedPrompt,
  WIZARD_VIEW_TYPE,
} from '../harness/harness-constants';
import {
  HarnessGetSkillSelectionParamsSchema,
  HarnessGetProposalParamsSchema,
  HarnessInitializeParamsSchema,
  HarnessHealthParamsSchema,
  HarnessReconcileParamsSchema,
  HarnessRemoveParamsSchema,
  HarnessRepairBlockedParamsSchema,
  HarnessSetSkillSelectionParamsSchema,
  HarnessStartNewProjectParamsSchema,
  HarnessExtractFactsParamsSchema,
  HarnessGetProjectStateParamsSchema,
  HarnessWorkflowPromptParamsSchema,
  HarnessWorkspacePinParamsSchema,
} from './harness-rpc.schema';
import type { HarnessWorkspaceContextService } from '../harness/workspace/harness-workspace-context.service';
import type { HarnessSuggestionService } from '../harness/ai/harness-suggestion.service';
import type { HarnessSubagentDesignService } from '../harness/ai/harness-subagent-design.service';
import type { HarnessSkillGenerationService } from '../harness/ai/harness-skill-generation.service';
import type { HarnessDocumentGenerationService } from '../harness/ai/harness-document-generation.service';
import type { HarnessPromptBuilderService } from '../harness/config/harness-prompt-builder.service';
import type { HarnessConfigStore } from '../harness/config/harness-config-store.service';
import { currentRpcSource } from '../remote-access';
import type { HarnessAgentFileWriterService } from '../harness/config/harness-agent-file-writer.service';
import type { HarnessWorkflowPromptService } from '../harness/ai/harness-workflow-prompt.service';
import type { HarnessFsService } from '../harness/io/harness-fs.service';
import type { HarnessMcpInstallService } from '../harness/io/harness-mcp-install.service';
import type { HarnessSkillInstallService } from '../harness/io/harness-skill-install.service';
import type { HarnessHealthRpcService } from '../harness/health/harness-health-rpc.service';
import type { HarnessSkillSelectionRpcService } from '../harness/selection/harness-skill-selection-rpc.service';
import type { NewProjectFactsService } from '../harness/ai/new-project-facts.service';

interface WizardWebviewLifecycleLike {
  disposeWebview(viewType: string): void;
}

const WIZARD_WEBVIEW_LIFECYCLE_TOKEN = Symbol.for(
  'WizardWebviewLifecycleService',
);

/**
 * Profiles whose toolchain is the runtime Ptah is ALREADY executing in, so the
 * probe is skipped for them.
 *
 * `node --version` answers "is there a Node on PATH", which is a different
 * question from "can this project be scaffolded". Electron ships its own Node,
 * and plenty of desktop users have none installed system-wide — probing them
 * would print "Node.js is not installed" into the seed prompt of every
 * TypeScript project on those machines, which is both false and a change to a
 * path that must not change.
 */
const RUNTIME_PROVIDED_PROFILE_IDS: readonly StackProfileId[] = ['node-ts'];

/**
 * Default bundled plugin that owns `ddd-architecture` and ships enabled by
 * default before a workspace plugin config is saved.
 */
const DEFAULT_BUNDLED_PLUGIN_ID = 'ptah-core';

/**
 * Lines the project's `.gitignore` needs so the state files and scratch files
 * the New Project flow writes under `.ptah/` never reach version control.
 */
const PROJECT_STATE_GITIGNORE_RULES: readonly string[] = [
  '.ptah/project-state*',
  '.ptah/tmp/',
];

/** Type of the RPC handler callback used by every `rpcHandler.registerMethod`. */
type RpcHandlerFn<TParams, TResp> = (params: TParams) => Promise<TResp>;

/**
 * RPC handlers for harness setup builder operations.
 *
 * Owns RPC registration + light orchestration only; all LLM, filesystem, and
 * stream-broadcasting logic lives in the harness sub-services registered via
 * `registerHarnessServices(container)`.
 */
@injectable()
export class HarnessRpcHandlers {
  static readonly METHODS = [
    'harness:initialize',
    'harness:suggest-config',
    'harness:search-skills',
    'harness:create-skill',
    'harness:skill-drafts-list',
    'harness:skill-draft-accept',
    'harness:skill-draft-discard',
    'harness:discover-mcp',
    'harness:generate-prompt',
    'harness:generate-claude-md',
    'harness:apply',
    'harness:save-preset',
    'harness:load-presets',
    'harness:design-agents',
    'harness:generate-skills',
    'harness:generate-document',
    'harness:analyze-intent',
    'harness:start-new-project',
    // The visual New Project flow: understand a free-text description and
    // read the project state file the page is drawn from.
    'harness:extract-facts',
    'harness:get-project-state',
    'harness:get-proposal',
    'harness:workflow-prompt',
    // The reconciler surface (TASK_2026_278 Batch 4). Registered here rather
    // than in a new handler class so the host-profile manifest, both app DI
    // bundles and the method-coverage specs keep working unchanged; the work
    // itself lives in `HarnessHealthRpcService`.
    'harness:health',
    'harness:reconcile',
    'harness:remove',
    // The consent-gated repair (TASK_2026_306 Batch 8). `harness:` is already
    // in `ALLOWED_METHOD_PREFIXES` (`vscode-core/.../rpc-handler.ts:70`), so
    // the runtime half of the dual registration is satisfied by the namespace
    // and only the compile-time half in `rpc.types.ts` was new.
    'harness:repairBlocked',
    // The per-workspace skill selection (TASK_2026_316 Batch 3). Same namespace
    // and therefore the same free runtime registration; the work lives in
    // `HarnessSkillSelectionRpcService`.
    'harness:get-skill-selection',
    'harness:set-skill-selection',
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
    @inject(SDK_TOKENS.SDK_PLUGIN_LOADER)
    private readonly pluginLoader: PluginLoaderService,
    @inject(HARNESS_SYNC_TOKENS.PROPAGATION)
    private readonly harnessPropagation: HarnessPropagationService,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: IWorkspaceProvider,
    @inject(TOKENS.PLATFORM_COMMANDS)
    private readonly platformCommands: IPlatformCommands,
    @inject(PLATFORM_TOKENS.DI_CONTAINER)
    private readonly container: DependencyContainer,
    @inject(HARNESS_TOKENS.WORKSPACE_CONTEXT)
    private readonly workspaceContext: HarnessWorkspaceContextService,
    @inject(HARNESS_TOKENS.SUGGESTION)
    private readonly suggestion: HarnessSuggestionService,
    @inject(HARNESS_TOKENS.SUBAGENT_DESIGN)
    private readonly subagentDesign: HarnessSubagentDesignService,
    @inject(HARNESS_TOKENS.SKILL_GENERATION)
    private readonly skillGeneration: HarnessSkillGenerationService,
    @inject(HARNESS_TOKENS.DOCUMENT_GENERATION)
    private readonly documentGeneration: HarnessDocumentGenerationService,
    @inject(HARNESS_TOKENS.PROMPT_BUILDER)
    private readonly promptBuilder: HarnessPromptBuilderService,
    @inject(HARNESS_TOKENS.CONFIG_STORE)
    private readonly configStore: HarnessConfigStore,
    @inject(HARNESS_TOKENS.AGENT_FILE_WRITER)
    private readonly agentFileWriter: HarnessAgentFileWriterService,
    @inject(HARNESS_TOKENS.WORKFLOW_PROMPT)
    private readonly workflowPrompt: HarnessWorkflowPromptService,
    @inject(HARNESS_TOKENS.IO_FS) private readonly fsService: HarnessFsService,
    @inject(HARNESS_TOKENS.MCP_INSTALL)
    private readonly mcpInstall: HarnessMcpInstallService,
    @inject(HARNESS_TOKENS.SKILL_INSTALL)
    private readonly skillInstall: HarnessSkillInstallService,
    @inject(HARNESS_TOKENS.HEALTH)
    private readonly healthService: HarnessHealthRpcService,
    @inject(HARNESS_TOKENS.SKILL_SELECTION)
    private readonly skillSelection: HarnessSkillSelectionRpcService,
    @inject(HARNESS_SYNC_TOKENS.SKILL_SYNC_GATE)
    private readonly skillSyncGate: SkillSyncGate,
    @inject(HARNESS_TOKENS.NEW_PROJECT_FACTS)
    private readonly newProjectFacts: NewProjectFactsService,
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fileSystem: IFileSystemProvider,
    @inject(PLATFORM_TOKENS.PLATFORM_INFO)
    private readonly platformInfo: IPlatformInfo,
  ) {
    this.skillDraftStore = new SkillDraftStore({ logger: this.logger });
  }

  private readonly skillDraftStore: SkillDraftStore;

  /**
   * Shared error funnel for every harness RPC method.
   *
   * Logs `RPC: {method} called` on entry and `RPC: {method} success` on exit.
   * On exception, logs the error, captures it in Sentry with an `errorSource`
   * matching the pre-extraction convention (`HarnessRpcHandlers.{tag}`), and
   * re-throws so the RPC layer can surface the failure to the webview.
   */
  private runRpc<TParams, TResp>(
    method: RpcMethodName,
    tag: string,
    fn: RpcHandlerFn<TParams, TResp>,
  ): RpcHandlerFn<TParams, TResp> {
    return async (params) => {
      this.logger.debug(`RPC: ${method} called`);
      try {
        const result = await fn(params);
        if (result === undefined) {
          throw new Error('The AI request did not complete successfully');
        }
        this.logger.debug(`RPC: ${method} success`);
        return result;
      } catch (error) {
        if (error instanceof RpcUserError) {
          this.logger.debug(
            `RPC: ${method} returned user error (${error.errorCode})`,
          );
          throw error;
        }
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(`RPC: ${method} failed`, err);
        this.sentryService.captureException(err, {
          errorSource: `HarnessRpcHandlers.${tag}`,
        });
        throw error;
      }
    };
  }

  /** Sugar: `runRpc` + `rpcHandler.registerMethod` combined. */
  private wire<TParams, TResp>(
    method: RpcMethodName,
    tag: string,
    fn: RpcHandlerFn<TParams, TResp>,
  ): void {
    this.rpcHandler.registerMethod<TParams, TResp>(
      method,
      this.runRpc(method, tag, fn),
    );
  }

  /**
   * Push whatever this handler just wrote out to every harness target.
   *
   * Delegates to `HarnessPropagationService`, which refreshes the user layer
   * FIRST. That ordering is what this handler in particular needs and what it
   * lacked: `createSkillPlugin` writes into `~/.ptah/plugins/ptah-harness-*`,
   * and the reconciler's desired state is `~/.ptah/user` — so a bare reconcile
   * here copied the state from before the skill was authored and reported a
   * clean pass (TASK_2026_278 Batch 3).
   *
   * Returns `null` on success (or when there is no workspace) and a short
   * message otherwise, so `harness:apply` can turn it into a user-visible
   * warning without letting it fail the whole apply — the skill files ARE on
   * disk in the user layer either way, and the next activation heals the copy.
   */
  private async reconcileHarness(
    reason: string,
    targetWorkspaceRoot?: string,
  ): Promise<string | null> {
    const workspaceRoot =
      targetWorkspaceRoot ?? this.workspaceProvider.getWorkspaceRoot();
    if (workspaceRoot === undefined || workspaceRoot === null) return null;
    try {
      const health = await this.harnessPropagation.propagate(
        workspaceRoot,
        reason,
      );
      if (health === null) return 'harness propagation did not run';
      const claude = health.targets.find((t) => t.target === 'claude');
      this.logger.debug('Harness reconciled', {
        reason,
        expected: claude?.expected ?? 0,
        found: claude?.found ?? 0,
        writeFailed: claude?.writeFailed.length ?? 0,
      });
      return null;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn('Harness reconcile failed (non-fatal)', {
        reason,
        error: message,
      });
      return message;
    }
  }

  /** A source write is not a successful create until a native host can load it. */
  private assertCreatedSkillProjection(
    report: HarnessPropagationReport,
    skillId: string,
    skillPath: string,
  ): void {
    if (report.userLayer !== 'refreshed') {
      throw new Error(`user-layer refresh ${report.userLayer}`);
    }
    const health = report.health;
    if (health === null) throw new Error('harness reconciliation did not run');
    if (health.sources !== 'ok') {
      throw new Error(`harness sources are ${health.sources}`);
    }
    const collision = health.collisions.find(
      (entry) => entry.shadowedPluginId === `ptah-harness-${skillId}`,
    );
    if (collision) {
      throw new Error(`authored skill lost a ${collision.reason} collision`);
    }

    const targets = health.targets.filter(
      (target) =>
        target.detected &&
        target.facets.skills === 'supported' &&
        (target.target === 'claude' ||
          target.target === 'codex' ||
          target.target === 'antigravity'),
    );
    if (targets.length === 0) {
      throw new Error('no supported native skill target was detected');
    }
    const sourceContent = readFileSync(skillPath, 'utf-8');
    for (const target of targets) {
      const skillsRoot = target.target === 'claude' ? '.claude' : '.agents';
      const relPath = `${skillsRoot}/skills/${skillId}`;
      const manifestRelPath = `.ptah/harness/${target.target}.manifest.json`;
      // Only failures that touch this skill count: a failed retirement of an
      // unrelated path or a legacy migration does not undo this projection.
      if (
        target.missing.includes(relPath) ||
        target.foreign.includes(relPath) ||
        target.keptLocalEdit.includes(relPath) ||
        target.writeFailed.some(
          (failure) =>
            failure.relPath === '(target)' ||
            failure.relPath === relPath ||
            failure.relPath === manifestRelPath,
        )
      ) {
        throw new Error(`${target.target} did not reconcile ${relPath}`);
      }
      const projectedPath = join(health.workspaceRoot, relPath, 'SKILL.md');
      // Rival hosts normalize skill frontmatter (notably a quoted `name`).
      // Compare with their canonical output so the authored body and native
      // invocation name must still match without requiring identical YAML bytes.
      const expectedContent =
        target.target === 'claude'
          ? sourceContent
          : transformSkillMarkdown(sourceContent, {
              isSkillManifest: true,
              folderName: skillId,
            });
      if (
        !existsSync(projectedPath) ||
        readFileSync(projectedPath, 'utf-8') !== expectedContent
      ) {
        throw new Error(
          `${target.target} did not receive the authored skill at ${relPath}`,
        );
      }
      const manifestPath = join(
        health.workspaceRoot,
        '.ptah',
        'harness',
        `${target.target}.manifest.json`,
      );
      const manifest = SkillProjectionManifestSchema.safeParse(
        JSON.parse(readFileSync(manifestPath, 'utf-8')),
      );
      const manifestSource = manifest.success
        ? manifest.data.entries[relPath]?.source
        : undefined;
      if (
        !manifestSource ||
        !existsSync(join(manifestSource, 'SKILL.md')) ||
        readFileSync(join(manifestSource, 'SKILL.md'), 'utf-8') !==
          sourceContent
      ) {
        throw new Error(
          `${target.target} has no current user-layer projection for ${relPath}`,
        );
      }
    }
  }

  /** Register all harness RPC methods. */
  register(): void {
    this.registerInitialize();
    this.registerSuggestConfig();
    this.registerSearchSkills();
    this.registerCreateSkill();
    this.registerSkillDraftsList();
    this.registerSkillDraftAccept();
    this.registerSkillDraftDiscard();
    this.registerDiscoverMcp();
    this.registerGeneratePrompt();
    this.registerGenerateClaudeMd();
    this.registerApply();
    this.registerSavePreset();
    this.registerLoadPresets();
    this.registerDesignAgents();
    this.registerGenerateSkills();
    this.registerGenerateDocument();
    this.registerAnalyzeIntent();
    this.registerStartNewProject();
    this.registerExtractFacts();
    this.registerGetProjectState();
    this.registerGetProposal();
    this.registerWorkflowPrompt();
    this.registerHealth();
    this.registerReconcile();
    this.registerRemove();
    this.registerRepairBlocked();
    this.registerGetSkillSelection();
    this.registerSetSkillSelection();

    this.logger.debug('Harness RPC handlers registered', {
      methods: HarnessRpcHandlers.METHODS,
    });
  }

  private registerInitialize(): void {
    this.wire<HarnessInitializeParams, HarnessInitializeResponse>(
      'harness:initialize',
      'registerInitialize',
      async (params) => {
        const { workspaceRoot: requestedRoot } =
          HarnessInitializeParamsSchema.parse(params ?? {});
        const pinnedFolder = requestedRoot
          ? findOpenWorkspaceRoot(requestedRoot, this.workspaceProvider)
          : undefined;
        if (requestedRoot && !pinnedFolder)
          throw new Error(
            'Pinned workspace root is not an open workspace folder.',
          );
        // One capture of the folder: every read below uses it, so a change of
        // the active folder during the call cannot mix two folders.
        // Return the resolved workspace root so the frontend can PIN it. Later
        // `harness:apply` calls echo this back, keeping file writes bound to the
        // workspace the build started in even after an Electron workspace switch.
        const workspaceRoot =
          pinnedFolder ?? this.workspaceProvider.getWorkspaceRoot() ?? null;
        const [workspaceContext, existingPresets] = await Promise.all([
          this.workspaceContext.resolveWorkspaceContext(
            workspaceRoot ?? undefined,
          ),
          this.configStore.loadPresetsFromDisk(),
        ]);
        const availableAgents = this.workspaceContext.getAvailableAgents();
        const availableSkills = this.workspaceContext.discoverAvailableSkills(
          workspaceRoot ?? undefined,
        );
        let workspaceEffectivelyEmpty = false;
        try {
          workspaceEffectivelyEmpty =
            await this.workspaceContext.isWorkspaceEffectivelyEmpty(
              workspaceRoot ?? undefined,
            );
        } catch (error: unknown) {
          // degradation-audit: optional-capability — this hint must not block initialization.
          this.logger.warn('Failed to check whether workspace is empty', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return {
          workspaceContext,
          availableAgents,
          availableSkills,
          existingPresets,
          workspaceRoot,
          workspaceEffectivelyEmpty,
        };
      },
    );
  }

  private registerSuggestConfig(): void {
    this.wire<HarnessSuggestConfigParams, HarnessSuggestConfigResponse>(
      'harness:suggest-config',
      'registerSuggestConfig',
      async (params) => {
        const availableSkills = this.workspaceContext.discoverAvailableSkills();
        const availableAgents = this.workspaceContext.getAvailableAgents();
        return this.suggestion.buildSuggestionFromPersona(
          params.personaDescription,
          params.goals,
          availableSkills,
          availableAgents,
        );
      },
    );
  }

  private registerSearchSkills(): void {
    this.wire<HarnessSearchSkillsParams, HarnessSearchSkillsResponse>(
      'harness:search-skills',
      'registerSearchSkills',
      async (params) => {
        const allSkills = this.workspaceContext.discoverAvailableSkills();
        const query = (params.query ?? '').toLowerCase().trim();
        const results =
          query.length === 0
            ? allSkills
            : allSkills.filter(
                (skill) =>
                  skill.name.toLowerCase().includes(query) ||
                  skill.description.toLowerCase().includes(query),
              );
        return { results };
      },
    );
  }

  private registerCreateSkill(): void {
    this.wire<HarnessCreateSkillParams, HarnessCreateSkillResponse>(
      'harness:create-skill',
      'registerCreateSkill',
      async (params) => {
        const result = await this.fsService.createSkillPlugin(params);
        // `createSkillPlugin` mirrors the new `ptah-harness-*` dir into the
        // user layer and stops there. Until Batch 3 nothing carried it the last
        // step into `{ws}/.claude/skills`, so a skill the user had just
        // authored — including one the model authored for itself through
        // `ptah_harness_create_skill` mid-session — did not exist for any tool
        // until the next activation. Awaited, not fire-and-forget: the caller's
        // very next act is usually to invoke the skill.
        try {
          const workspaceRoot = this.workspaceProvider.getWorkspaceRoot();
          if (!workspaceRoot) throw new Error('no workspace is open');
          const report = await this.harnessPropagation.propagateWithReport(
            workspaceRoot,
            'harness:create-skill',
          );
          this.assertCreatedSkillProjection(
            report,
            result.skillId,
            result.skillPath,
          );
        } catch (error: unknown) {
          throw new AuthoredSkillProjectionError(
            result.skillId,
            result.skillPath,
            error instanceof Error ? error.message : String(error),
          );
        }
        return result;
      },
    );
  }

  private broadcastSkillDraftsChanged(draftId: string): void {
    let messenger: {
      broadcastMessage?: (type: string, payload: unknown) => Promise<void>;
    } | null;
    try {
      messenger = this.container?.resolve(TOKENS.WEBVIEW_MANAGER) ?? null;
    } catch {
      // degradation-audit: optional-capability - a host without a webview
      // manager has no Skills page to refresh; the draft change is stored.
      return;
    }
    if (!messenger || typeof messenger.broadcastMessage !== 'function') {
      return;
    }
    void messenger
      .broadcastMessage(MESSAGE_TYPES.HARNESS_SKILL_DRAFTS_CHANGED, {
        draftId,
      })
      .catch((error: unknown) => {
        this.logger.debug('[harness] skill-drafts-changed broadcast failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  private async mirrorUserScopeSkillPlugin(
    pluginDir: string,
  ): Promise<{ ok: boolean; message?: string }> {
    let mirror: UserLayerMirrorService | null;
    try {
      mirror =
        this.container?.resolve<UserLayerMirrorService>(
          USER_LAYER_MIRROR_SERVICE_TOKEN,
        ) ?? null;
    } catch {
      // degradation-audit: optional-capability - hosts without the user
      // layer mirror keep the skill in the plugin directory only.
      return { ok: true };
    }
    if (!mirror || typeof mirror.mirrorAll !== 'function') {
      return { ok: true };
    }
    try {
      const result = await mirror.mirrorAll({
        pluginPaths: [],
        harnessPluginRoots: [pluginDir],
        synthesizedSkillsRoot: resolveSkillsRoot(this.workspaceProvider),
      });
      const failures = result
        ? (result.errors ?? 0) + (result.retiredSkills?.errors ?? 0)
        : 0;
      if (failures > 0) {
        const message = `User-layer skill copy failed (${failures} error${failures === 1 ? '' : 's'}).`;
        this.logger.warn(
          `RPC: harness:skill-draft-accept mirrored user-layer clone with errors: ${message}`,
        );
        return { ok: false, message };
      }
      return { ok: true };
    } catch (error: unknown) {
      // degradation-audit: reported - user-layer mirror failure is logged and
      // surfaced in the accept response projection notice.
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `RPC: harness:skill-draft-accept mirrored no user-layer clone: ${message}`,
      );
      return { ok: false, message };
    }
  }

  /**
   * The remote gate marks the three skill draft methods host-only; this check
   * holds on its own if that gate is ever bypassed. Only a remote source is
   * refused, so the desktop and the in-process CLI transport keep working.
   */
  private assertNotRemoteSkillDraftCaller(): void {
    if (currentRpcSource().kind === 'remote') {
      throw new RpcUserError(
        'Skill drafts are managed on the desktop only.',
        'REMOTE_FORBIDDEN',
      );
    }
  }

  /** An expected wait for another Ptah window is a user message, not a fault. */
  private mapSkillDraftsBusy(error: unknown): unknown {
    return error instanceof SkillDraftsBusyError
      ? new RpcUserError(error.message, 'SKILL_DRAFTS_BUSY')
      : error;
  }

  private registerSkillDraftsList(): void {
    this.wire<HarnessSkillDraftListParams, HarnessSkillDraftListResponse>(
      'harness:skill-drafts-list',
      'registerSkillDraftsList',
      async (params) => {
        this.assertNotRemoteSkillDraftCaller();
        HarnessSkillDraftListParamsSchema.parse(params ?? {});
        const currentWorkspaceRoot =
          this.workspaceProvider.getWorkspaceRoot() ?? null;
        const records = await this.skillDraftStore.list(currentWorkspaceRoot);
        const drafts: HarnessSkillDraftView[] = records.map((record) => ({
          draftId: record.draftId,
          skillId: record.skillId,
          name: record.name,
          description: record.description,
          scope: record.scope,
          workspaceRoot: record.workspaceRoot,
          workspaceName: record.workspaceRoot
            ? basename(record.workspaceRoot)
            : null,
          destinationPath: record.destinationPath,
          allowedTools: record.allowedTools,
          content: record.content,
          contentHash: record.contentHash,
          hiddenCharacters: revealHiddenCharacters(record.content).hidden,
          proposedBy: record.proposedBy,
          createdAt: record.createdAt,
          conflict: checkSkillDraftConflict(record, currentWorkspaceRoot),
        }));
        return { drafts };
      },
    );
  }

  private registerSkillDraftAccept(): void {
    this.wire<HarnessSkillDraftAcceptParams, HarnessSkillDraftAcceptResponse>(
      'harness:skill-draft-accept',
      'registerSkillDraftAccept',
      async (params) => {
        this.assertNotRemoteSkillDraftCaller();
        const parsed = HarnessSkillDraftAcceptParamsSchema.parse(params);
        try {
          return await this.acceptSkillDraft(parsed);
        } catch (error: unknown) {
          throw this.mapSkillDraftsBusy(error);
        }
      },
    );
  }

  /**
   * Host-side accept flow for a pending agent skill draft.
   * Holds the per-drafts-dir lock across read, hash check, workspace check,
   * SKILL.md exclusive write, and draft deletion, then broadcasts and runs
   * native projection after releasing the lock.
   */
  private async acceptSkillDraft(
    params: HarnessSkillDraftAcceptParams,
  ): Promise<HarnessSkillDraftAcceptResponse> {
    const currentWorkspaceRoot =
      this.workspaceProvider.getWorkspaceRoot() ?? null;

    const { draft, written } = await this.skillDraftStore.acceptExclusive(
      params.draftId,
      async (loadedDraft, discardDraft) => {
        if (!loadedDraft) {
          throw new RpcUserError(
            SKILL_DRAFT_NOT_FOUND_ERROR_MESSAGE,
            'SKILL_DRAFT_NOT_FOUND',
          );
        }

        const recomputedHash = computeSkillDraftContentHash({
          scope: loadedDraft.scope,
          workspaceRoot: loadedDraft.workspaceRoot,
          destinationPath: loadedDraft.destinationPath,
          skillId: loadedDraft.skillId,
          name: loadedDraft.name,
          description: loadedDraft.description,
          allowedTools: loadedDraft.allowedTools,
          content: loadedDraft.content,
        });
        if (
          recomputedHash !== loadedDraft.contentHash ||
          recomputedHash !== params.contentHash
        ) {
          throw new RpcUserError(
            SKILL_DRAFT_CHANGED_ERROR_MESSAGE,
            'SKILL_DRAFT_CHANGED',
          );
        }

        if (loadedDraft.scope === 'workspace') {
          if (
            !currentWorkspaceRoot ||
            currentWorkspaceRoot.trim().length === 0
          ) {
            throw new RpcUserError(
              'No workspace folder is currently open for this workspace-scoped draft.',
              'SKILL_DRAFT_WORKSPACE_MISMATCH',
            );
          }
          if (
            !loadedDraft.workspaceRoot ||
            !existsSync(loadedDraft.workspaceRoot)
          ) {
            throw new RpcUserError(
              'The workspace folder for this draft no longer exists.',
              'SKILL_DRAFT_WORKSPACE_MISMATCH',
            );
          }
          let actualWorkspaceRealpath: string;
          let currentWorkspaceRealpath: string;
          try {
            actualWorkspaceRealpath = await realpath(loadedDraft.workspaceRoot);
            currentWorkspaceRealpath = await realpath(currentWorkspaceRoot);
          } catch {
            throw new RpcUserError(
              'Could not resolve the workspace folder for this draft.',
              'SKILL_DRAFT_WORKSPACE_MISMATCH',
            );
          }
          if (
            !sameCanonicalWorkspacePath(
              actualWorkspaceRealpath,
              loadedDraft.workspaceRoot,
            ) ||
            !sameCanonicalWorkspacePath(
              currentWorkspaceRealpath,
              loadedDraft.workspaceRoot,
            )
          ) {
            throw new RpcUserError(
              'This draft belongs to a different workspace than the one currently open.',
              'SKILL_DRAFT_WORKSPACE_MISMATCH',
            );
          }
        }

        let writtenResult: WriteHarnessSkillSourceResult;
        try {
          writtenResult = await writeHarnessSkillSource(loadedDraft, {
            currentWorkspaceRoot,
          });
        } catch (error: unknown) {
          if (error instanceof SkillDraftRefusalError) {
            throw new RpcUserError(error.message, error.errorCode);
          }
          throw error;
        }

        try {
          await discardDraft();
        } catch (cleanupError: unknown) {
          this.logger.warn(
            '[harness] Skill accepted, but draft cleanup failed.',
            {
              draftId: loadedDraft.draftId,
              error:
                cleanupError instanceof Error
                  ? cleanupError.message
                  : String(cleanupError),
            },
          );
        }
        return { draft: loadedDraft, written: writtenResult };
      },
    );

    this.broadcastSkillDraftsChanged(draft.draftId);

    let mirrorOutcome: { ok: boolean; message?: string } | undefined;
    if (draft.scope === 'user') {
      mirrorOutcome = await this.mirrorUserScopeSkillPlugin(written.pluginDir);
    }

    const projectionWorkspaceRoot =
      draft.scope === 'workspace' ? draft.workspaceRoot : currentWorkspaceRoot;

    let projection: { ok: boolean; message?: string } | undefined;

    if (projectionWorkspaceRoot) {
      try {
        const report = await this.harnessPropagation.propagateWithReport(
          projectionWorkspaceRoot,
          'harness:skill-draft-accept',
        );
        this.assertCreatedSkillProjection(
          report,
          draft.skillId,
          written.skillMdPath,
        );
        // The projection passes only when the user layer was refreshed, which
        // copies the skill again; a failed earlier mirror is repaired by it.
        projection = { ok: true };
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          'RPC: harness:skill-draft-accept wrote SKILL.md but projection failed',
          {
            draftId: draft.draftId,
            skillId: draft.skillId,
            error: message,
          },
        );
        projection = {
          ok: false,
          message:
            mirrorOutcome && !mirrorOutcome.ok && mirrorOutcome.message
              ? `${mirrorOutcome.message}; ${message}`
              : message,
        };
      }
    } else {
      if (mirrorOutcome && !mirrorOutcome.ok) {
        projection = mirrorOutcome;
      }
      this.logger.info(
        'RPC: harness:skill-draft-accept — no workspace open, wrote user-scope skill source and skipped workspace projection',
        {
          draftId: draft.draftId,
          skillId: draft.skillId,
          skillPath: written.skillMdPath,
        },
      );
    }

    return {
      skillId: draft.skillId,
      skillPath: written.skillMdPath,
      scope: draft.scope,
      ...(projection !== undefined ? { projection } : {}),
    };
  }

  private registerSkillDraftDiscard(): void {
    this.wire<HarnessSkillDraftDiscardParams, HarnessSkillDraftDiscardResponse>(
      'harness:skill-draft-discard',
      'registerSkillDraftDiscard',
      async (params) => {
        this.assertNotRemoteSkillDraftCaller();
        const { draftId } = HarnessSkillDraftDiscardParamsSchema.parse(params);
        let discarded: boolean;
        try {
          discarded = await this.skillDraftStore.discard(draftId);
        } catch (error: unknown) {
          const busy = this.mapSkillDraftsBusy(error);
          if (busy !== error) {
            throw busy;
          }
          // The store error names a file in the drafts folder; the user gets
          // fixed text and the log keeps the detail.
          this.logger.warn('[harness] Skill draft discard failed.', {
            draftId,
            error: error instanceof Error ? error.message : String(error),
          });
          throw new RpcUserError(
            'Ptah could not remove this draft. Close any program that uses the Ptah skill drafts folder, then try again.',
            'SKILL_DRAFT_DISCARD_FAILED',
          );
        }
        if (discarded) {
          this.broadcastSkillDraftsChanged(draftId);
        }
        return { discarded };
      },
    );
  }

  private registerDiscoverMcp(): void {
    this.wire<HarnessDiscoverMcpParams, HarnessDiscoverMcpResponse>(
      'harness:discover-mcp',
      'registerDiscoverMcp',
      () => this.fsService.discoverMcpServers(),
    );
  }

  private registerGeneratePrompt(): void {
    this.wire<HarnessGeneratePromptParams, HarnessGeneratePromptResponse>(
      'harness:generate-prompt',
      'registerGeneratePrompt',
      async (params) => {
        const sections = this.promptBuilder.buildPromptSections(
          params.persona,
          params.enabledAgents,
          params.selectedSkills,
        );
        const generatedPrompt = Object.values(sections).join('\n\n');
        return { generatedPrompt, sections };
      },
    );
  }

  private registerGenerateClaudeMd(): void {
    this.wire<HarnessGenerateClaudeMdParams, HarnessGenerateClaudeMdResponse>(
      'harness:generate-claude-md',
      'registerGenerateClaudeMd',
      async (params) => ({
        content: this.promptBuilder.buildClaudeMdContent(params.config),
      }),
    );
  }

  private registerApply(): void {
    this.wire<HarnessApplyParams, HarnessApplyResponse>(
      'harness:apply',
      'registerApply',
      async (params) => {
        // Explicit pinned root wins; fall back to the active workspace when the
        // frontend didn't pin one (mirrors tasks-rpc `resolveRoot`).
        const { workspaceRoot: requestedRoot } =
          HarnessWorkspacePinParamsSchema.parse(params);
        const config = this.configStore.normalizeHarnessConfig(params.config);
        const appliedPaths: string[] = [];
        const warnings: string[] = [];
        const workspaceRoot = requestedRoot
          ? findOpenWorkspaceRoot(requestedRoot, this.workspaceProvider)
          : this.workspaceProvider.getWorkspaceRoot();
        if (requestedRoot && !workspaceRoot)
          throw new Error(
            'Pinned workspace root is not an open workspace folder.',
          );
        const presetPath = await this.configStore.writePresetToDisk(
          config.name,
          config,
        );
        appliedPaths.push(presetPath);
        if (config.claudeMd.generateProjectClaudeMd) {
          if (workspaceRoot) {
            const result = await this.configStore.writeClaudeMdToWorkspace(
              workspaceRoot,
              config,
            );
            if (result.backupPath) appliedPaths.push(result.backupPath);
            appliedPaths.push(result.claudeMdPath);
          } else {
            warnings.push(
              'No workspace folder open. CLAUDE.md was not generated.',
            );
          }
        }

        const subagents = config.agents.harnessSubagents ?? [];
        if (subagents.length > 0) {
          if (workspaceRoot) {
            const outcome = await this.agentFileWriter.writeSubagentFiles(
              workspaceRoot,
              subagents,
            );
            appliedPaths.push(...outcome.writtenPaths);
            warnings.push(...outcome.warnings);
          } else {
            warnings.push(
              'No workspace folder open. Subagent files were not generated.',
            );
          }
        }
        try {
          await this.configStore.updatePtahSettings(config);
          appliedPaths.push(this.configStore.settingsPath);
        } catch (settingsError) {
          const msg =
            settingsError instanceof Error
              ? settingsError.message
              : String(settingsError);
          warnings.push(`Failed to update settings.json: ${msg}`);
          this.logger.error(
            'RPC: harness:apply settings update failed',
            settingsError instanceof Error ? settingsError : new Error(msg),
          );
        }
        // Record the MCP servers the design named. Entries the agent left
        // without a transport config surface as warnings rather than silently
        // doing nothing. Recording writes no config file, so no MCP path joins
        // appliedPaths: Ptah's gateway serves the recorded servers.
        const mcpOutcome = await this.mcpInstall.installServers(
          config.mcp.servers ?? [],
          workspaceRoot,
        );
        warnings.push(...mcpOutcome.warnings);

        // Install the skills.sh skills the design recorded. Refs the agent
        // tagged skills.sh without an installSource surface as warnings rather
        // than silently doing nothing. Local selections are already on disk and
        // are handled by the junction pass below.
        const skillOutcome = await this.skillInstall.installSkills(
          config.skills.selectedSkillRefs,
          workspaceRoot,
        );
        appliedPaths.push(...skillOutcome.installedPaths);
        warnings.push(...skillOutcome.warnings);

        // Materialize skill definitions the agent proposed but never wrote via
        // harness:create-skill / ptah_harness_create_skill. Without this a skill
        // listed in createdSkills produces no file at all. createSkillPlugin
        // overwrites, so re-running it for already-created skills is idempotent.
        // Must run BEFORE junction creation so the SKILL.md files exist.
        const createdSkills = config.skills.createdSkills ?? [];
        for (const skill of createdSkills) {
          try {
            const { skillPath } = await this.fsService.createSkillPlugin(skill);
            appliedPaths.push(skillPath);
          } catch (skillError) {
            const msg =
              skillError instanceof Error
                ? skillError.message
                : String(skillError);
            const label = skill?.name ?? '(unnamed)';
            warnings.push(`Failed to create skill "${label}": ${msg}`);
            this.logger.error(
              `RPC: harness:apply skill creation failed for "${label}"`,
              skillError instanceof Error ? skillError : new Error(msg),
            );
          }
        }

        // UNCONDITIONAL since TASK_2026_278 Batch 3. The old
        // `selectedSkills.length > 0 || createdSkills.length > 0` gate read as
        // an optimisation and was a hole: an apply that wrote only subagents
        // (the common case for a harness whose skills were already installed)
        // left `{ws}/.claude/agents` mirrored into the user layer with nothing
        // fanning it out to Codex, Copilot or Cursor. The pass is idempotent —
        // an apply that changed nothing costs a directory walk.
        const failure = await this.reconcileHarness(
          'harness:apply',
          workspaceRoot ?? undefined,
        );
        if (failure !== null) {
          warnings.push(`Failed to sync harness skills: ${failure}`);
        }

        return { appliedPaths, warnings };
      },
    );
  }

  private registerSavePreset(): void {
    this.wire<HarnessSavePresetParams, HarnessSavePresetResponse>(
      'harness:save-preset',
      'registerSavePreset',
      async (params) => {
        const presetPath = await this.configStore.writePresetToDisk(
          params.name,
          params.config,
          params.description,
        );
        const presetId = this.configStore.sanitizeFileName(params.name);
        return { presetId, presetPath };
      },
    );
  }

  private registerLoadPresets(): void {
    this.wire<HarnessLoadPresetsParams, HarnessLoadPresetsResponse>(
      'harness:load-presets',
      'registerLoadPresets',
      async () => ({ presets: await this.configStore.loadPresetsFromDisk() }),
    );
  }

  private registerDesignAgents(): void {
    this.wire<HarnessDesignAgentsParams, HarnessDesignAgentsResponse>(
      'harness:design-agents',
      'registerDesignAgents',
      async (params) =>
        this.subagentDesign.designSubagentFleet(
          params.persona,
          params.existingAgents,
          params.workspaceContext,
        ),
    );
  }

  private registerGenerateSkills(): void {
    this.wire<HarnessGenerateSkillsParams, HarnessGenerateSkillsResponse>(
      'harness:generate-skills',
      'registerGenerateSkills',
      async (params) =>
        this.skillGeneration.generateSkillSpecs(
          params.persona,
          params.existingSkills,
          params.harnessSubagents,
        ),
    );
  }

  private registerGenerateDocument(): void {
    this.wire<HarnessGenerateDocumentParams, HarnessGenerateDocumentResponse>(
      'harness:generate-document',
      'registerGenerateDocument',
      async (params) =>
        this.documentGeneration.generateComprehensiveDocument(
          params.config,
          params.workspaceContext,
        ),
    );
  }

  private registerAnalyzeIntent(): void {
    this.wire<HarnessAnalyzeIntentParams, HarnessAnalyzeIntentResponse>(
      'harness:analyze-intent',
      'registerAnalyzeIntent',
      async (params) => {
        if (
          !params.input ||
          typeof params.input !== 'string' ||
          params.input.trim().length < 10
        ) {
          throw new Error('Input must be at least 10 characters for analysis');
        }

        const availableSkills = this.workspaceContext.discoverAvailableSkills();
        const availableAgents = this.workspaceContext.getAvailableAgents();

        return this.suggestion.analyzeIntent({
          input: params.input,
          availableSkills,
          availableAgents,
          workspaceContext: params.workspaceContext,
        });
      },
    );
  }

  private resolveService<T>(token: symbol, serviceName: string): T {
    const service = this.container.resolve<T>(token);
    if (service === null || service === undefined) {
      throw new Error(`${serviceName} resolved to null/undefined`);
    }
    return service;
  }

  /**
   * Split a profile's `requiredPlugins` into "turn these on" and "tell the user
   * these are missing".
   *
   * The asymmetry is the point. A bundled plugin ships inside Ptah, so enabling
   * it is a configuration flip the user already consented to by installing
   * Ptah. An external one is code downloaded from a third-party GitHub repo,
   * possibly carrying scripts and an MCP server, and the ONLY way it may reach
   * disk is the two-call consent flow in `ExternalPluginInstallerService`.
   * This method therefore never installs and never enables an external plugin —
   * it reads the consent record and reports what is absent, and the seed prompt
   * tells the user where to approve it.
   *
   * A host with no marketplace registered (the store fails to resolve) reports
   * every external ref as missing. Failing closed is the honest answer: we
   * cannot show the user something we cannot verify is there.
   */
  private partitionRequiredPlugins(profile: StackProfile | null): {
    bundled: string[];
    missingExternal: ExternalPluginRef[];
  } {
    const bundled: string[] = [];
    const external: ExternalPluginRef[] = [];
    for (const ref of profile?.requiredPlugins ?? []) {
      if (typeof ref === 'string') {
        bundled.push(ref);
      } else {
        external.push(ref);
      }
    }

    if (external.length === 0) {
      return { bundled, missingExternal: [] };
    }

    let stateStore: ExternalPluginStateStore | null = null;
    try {
      stateStore = this.container.resolve<ExternalPluginStateStore>(
        PLUGIN_MARKETPLACE_TOKENS.STATE_STORE,
      );
    } catch (error: unknown) {
      this.logger.debug(
        '[harness:start-new-project] External plugin state store unavailable; treating every external requirement as missing',
        { error: error instanceof Error ? error.message : String(error) },
      );
    }

    const missingExternal = external.filter((ref) => {
      const [owner, repo] = ref.marketplace.split('/');
      if (!owner || !repo) {
        return true;
      }
      const pluginId = buildExternalPluginId({
        owner,
        repo,
        plugin: ref.plugin,
      });
      return !stateStore?.isInstalled(pluginId);
    });

    return { bundled, missingExternal };
  }

  /**
   * The skill ids the agent can actually invoke, for the seed prompt to gate
   * the profile's Stage A skill names on.
   *
   * Read AFTER the profile's bundled plugin has been enabled and reconciled, so
   * a plugin turned on by this very call counts as present. Skills the user
   * disabled are excluded: `disabledSkillIds` keeps them out of the harness
   * dirs altogether, so from the agent's side they are not there.
   *
   * Anything unreadable comes back empty, which makes the prompt name no preset
   * skill at all — the same fail-closed posture as
   * {@link partitionRequiredPlugins}. A generic Stage A contract is a duller
   * prompt; a named skill that does not exist is a broken one.
   */
  private async resolveAvailableSkillIds(
    workspaceRoot?: string,
  ): Promise<string[]> {
    try {
      if (!workspaceRoot) return [];
      const normalizedRoot = resolveHarnessWorkspaceRoot(workspaceRoot);
      const effective =
        await this.pluginLoader.getEffectivePluginConfig(normalizedRoot);
      const effectiveSkills = new Set(
        this.pluginLoader
          .discoverSkillsForPlugins(
            effective.overlayPluginPaths,
            normalizedRoot,
          )
          .map((skill) => skill.descriptorId),
      );
      const disabled = new Set(effective.config.disabledSkillIds);
      const discovered = this.workspaceContext
        .discoverAvailableSkills(normalizedRoot)
        .filter(
          (skill) =>
            skill.isActive &&
            effectiveSkills.has(skill.descriptorId) &&
            !disabled.has(skill.id),
        )
        .map((skill) => skill.id);
      const decision = this.skillSyncGate.resolve(normalizedRoot);
      if (decision.mode === 'all') {
        return discovered;
      }
      const allowed = new Set(decision.slugs);
      return discovered.filter((id) => allowed.has(id));
    } catch (error: unknown) {
      // degradation-audit: optional-capability - skill discovery is an
      // optional prompt input; an empty list makes the seed prompt fall back
      // to the generic Stage A contract, which is the fail-closed posture.
      this.logger.debug(
        '[harness:start-new-project] Skill discovery unavailable; the seed prompt will use the generic Stage A contract',
        { error: error instanceof Error ? error.message : String(error) },
      );
      return [];
    }
  }

  /**
   * The slugs a new project's workspace is allowed to keep.
   *
   * `design` and `surface` are listed alongside the three Stage A slugs because
   * the guided flow has a UI/UX stage and publishes each stage as a page. Both
   * skills ship in `ptah-core`, which {@link registerStartNewProject} already
   * auto-enables, so omitting them here was the only reason a fresh workspace
   * could not reach them (TASK_2026_2576).
   */
  private collectProfileSkillSlugs(profile: StackProfile | null): string[] {
    if (!profile) return [];
    return [
      profile.skills.initializer,
      profile.skills.architect,
      profile.skills.domain,
      profile.skills.design,
      profile.skills.surface,
    ].filter((slug): slug is string => Boolean(slug));
  }

  private allowlistProfileSkills(
    workspaceRoot: string | undefined,
    slugs: readonly string[],
  ): boolean {
    if (slugs.length === 0) return true;
    if (!workspaceRoot) {
      this.logger.warn(
        '[harness:start-new-project] No workspace root open; skipping skill allowlist update',
        { slugs },
      );
      return false;
    }
    try {
      const kept = this.skillSyncGate.keepSelected(workspaceRoot, slugs);
      if (!kept) {
        this.logger.warn(
          '[harness:start-new-project] Skill allowlist write failed; seed prompt will omit Stage A skills',
          { workspaceRoot, slugs },
        );
        return false;
      }
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported - logged; the seed prompt then omits the skills it cannot deliver.
      this.logger.warn(
        '[harness:start-new-project] Skill allowlist write threw; seed prompt will omit Stage A skills',
        {
          workspaceRoot,
          slugs,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return false;
    }
  }

  /**
   * Probe the profile's toolchain so the prompt can warn about a missing SDK.
   *
   * Skipped for the profiles in {@link RUNTIME_PROVIDED_PROFILE_IDS} — see that
   * constant for why probing PATH there produces false alarms rather than
   * information.
   */
  private async probeProfileToolchain(
    profile: StackProfile | null,
  ): Promise<ToolchainProbeResult | undefined> {
    if (!profile || RUNTIME_PROVIDED_PROFILE_IDS.includes(profile.id)) {
      return undefined;
    }
    return probeStackToolchain(profile);
  }

  private registerStartNewProject(): void {
    this.rpcHandler.registerMethod<
      HarnessStartNewProjectParams,
      HarnessStartNewProjectResult
    >('harness:start-new-project', async (params) => {
      this.logger.debug('RPC: harness:start-new-project called');
      try {
        // Validate BEFORE any side effect: a malformed intake must not leave
        // a plugin half-enabled or the wizard panel disposed.
        const { intake, workspaceRoot: requestedRoot } =
          HarnessStartNewProjectParamsSchema.parse(params);
        // The pinned folder is the one the seed, the allowlist and the prompt
        // all use, so an Electron workspace switch between the start screen
        // and this call cannot move the project. Refused before any side effect.
        const pinnedFolder = requestedRoot
          ? findOpenWorkspaceRoot(requestedRoot, this.workspaceProvider)
          : undefined;
        if (requestedRoot && !pinnedFolder) {
          throw new Error(
            'Pinned workspace root is not an open workspace folder.',
          );
        }
        const profile = resolveStackProfileForPlatform(intake.platform);
        const { bundled, missingExternal } =
          this.partitionRequiredPlugins(profile);
        const profileSkillSlugs = this.collectProfileSkillSlugs(profile);

        const workspaceRoot =
          pinnedFolder ?? this.workspaceProvider.getWorkspaceRoot();
        const config =
          await this.pluginLoader.getWorkspacePluginConfigForWrite(
            workspaceRoot,
          );
        const effectiveConfig =
          await this.pluginLoader.getEffectivePluginConfig(workspaceRoot);
        const disabledPlugins = new Set(
          effectiveConfig.config.disabledPluginIds ?? [],
        );
        const availableBundled = bundled.filter(
          (id) => !disabledPlugins.has(id),
        );
        const requiredBundled =
          profile &&
          !disabledPlugins.has(DEFAULT_BUNDLED_PLUGIN_ID) &&
          !availableBundled.includes(DEFAULT_BUNDLED_PLUGIN_ID)
            ? [...availableBundled, DEFAULT_BUNDLED_PLUGIN_ID]
            : availableBundled;
        const enabled = new Set(config.enabledPluginIds);
        const newlyEnabled = requiredBundled.filter((id) => !enabled.has(id));
        let pluginConfigChanged = false;
        if (newlyEnabled.length > 0) {
          for (const id of newlyEnabled) {
            enabled.add(id);
          }
          await this.pluginLoader.saveWorkspacePluginConfig(
            {
              enabledPluginIds: Array.from(enabled),
              disabledSkillIds: config.disabledSkillIds,
            },
            workspaceRoot,
          );
          pluginConfigChanged = true;
          this.logger.info(
            '[harness:start-new-project] Enabled bundled plugins for workspace',
            { pluginIds: newlyEnabled },
          );
        }

        const allowlistReady = this.allowlistProfileSkills(
          workspaceRoot,
          profileSkillSlugs,
        );
        let reconcileSucceeded = true;
        if (
          pluginConfigChanged ||
          (allowlistReady && profileSkillSlugs.length > 0)
        ) {
          const reconcileFailure = await this.reconcileHarness(
            'harness:start-new-project',
            workspaceRoot,
          );
          reconcileSucceeded = reconcileFailure === null;
        }
        const toolchain = await this.probeProfileToolchain(profile);
        const availableSkillIds =
          allowlistReady && reconcileSucceeded
            ? await this.resolveAvailableSkillIds(workspaceRoot)
            : [];
        // The seed file is written BEFORE the prompt is built: the prompt says
        // whether the file exists, and a failure here changes what it says.
        const seeded = await this.seedProjectState(intake, workspaceRoot);
        const seedPrompt = buildNewProjectSeedPrompt(intake, {
          toolchain,
          missingExternalPlugins: missingExternal,
          availableSkillIds,
          ...(workspaceRoot ? { projectRoot: workspaceRoot } : {}),
          stateSeeded: seeded.stateSeeded,
          blueprintSeeded: seeded.blueprintSeeded,
          gitignoreCovered: seeded.gitignoreCovered,
          // The project page exists only in the desktop host. Other hosts keep
          // the question card.
          pageMode: this.platformInfo.type === PlatformType.Electron,
        });

        try {
          await this.platformCommands.focusChat();
        } catch (error: unknown) {
          this.logger.warn(
            '[harness:start-new-project] focusChat failed (non-fatal)',
            {
              error: error instanceof Error ? error.message : String(error),
            },
          );
        }
        try {
          const wizardLifecycle =
            this.resolveService<WizardWebviewLifecycleLike>(
              WIZARD_WEBVIEW_LIFECYCLE_TOKEN,
              'WizardWebviewLifecycleService',
            );
          wizardLifecycle.disposeWebview(WIZARD_VIEW_TYPE);
        } catch (error: unknown) {
          this.logger.debug(
            '[harness:start-new-project] Wizard panel dispose skipped (non-fatal)',
            {
              error: error instanceof Error ? error.message : String(error),
            },
          );
        }
        return {
          success: true,
          seedPrompt,
          intake,
          plugins: {
            enabledBundled: availableBundled,
            missingExternal,
            availableSkillIds,
          },
          ...(toolchain ? { toolchain } : {}),
          stateSeeded: seeded.stateSeeded,
          blueprintSeeded: seeded.blueprintSeeded,
        };
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(
          '[harness:start-new-project] Failed to open workflow',
          error instanceof Error ? error : new Error(message),
        );
        this.sentryService.captureException(
          error instanceof Error ? error : new Error(message),
          {
            errorSource: 'HarnessRpcHandlers.registerStartNewProject',
          },
        );
        return { success: false, error: message };
      }
    });
  }

  /**
   * The blueprint seed of a blueprint start, or `undefined` when the intake is
   * not one or the blueprint cannot be used. Every refusal is logged with its
   * reason, and the caller then seeds from the free text instead.
   */
  private buildBlueprintSeed(
    intake: NewProjectIntake,
    now: string,
  ): ProjectState | undefined {
    const { blueprint: ref, blueprintInput: input } = intake;
    if (ref === undefined || input === undefined) return undefined;
    const blueprint = getBlueprint(ref.id);
    if (blueprint === undefined || blueprint.version !== ref.version) {
      this.logger.warn(
        '[harness:start-new-project] Blueprint not available; seeding from the text',
        {
          blueprintId: ref.id,
          reason: blueprint === undefined ? 'unknown id' : 'version mismatch',
        },
      );
      return undefined;
    }
    const built = buildBlueprintSeedState(
      blueprint,
      {
        name: input.name,
        ...(input.groups === undefined ? {} : { groups: input.groups }),
        ...(input.featureChoices === undefined
          ? {}
          : { featureChoices: input.featureChoices }),
        ...(input.gapAnswers === undefined
          ? {}
          : { gapAnswers: input.gapAnswers }),
        // Facts the text gave stay as they are; an unknown never overwrites a
        // value the blueprint seed sets (the seed skips an id it already holds).
        ...(intake.facts === undefined ? {} : { facts: intake.facts }),
        ...(intake.unknown === undefined ? {} : { unknown: intake.unknown }),
        ...(input.deadlineWeeks === undefined
          ? {}
          : { deadlineWeeks: input.deadlineWeeks }),
      },
      now,
      randomUUID,
    );
    if (built.kind === 'invalid') {
      this.logger.warn(
        '[harness:start-new-project] Blueprint seed was invalid; seeding from the text',
        {
          blueprintId: ref.id,
          paths: built.issues.map((issue) => issue.path),
        },
      );
      return undefined;
    }
    return built.state;
  }

  /**
   * Write the first project state for the intake, then make sure the project's
   * `.gitignore` keeps the state files out of version control. Never throws:
   * a failed seed is reported as `stateSeeded: false` and the prompt then tells
   * the agent to create the file itself.
   */
  private async seedProjectState(
    intake: NewProjectIntake,
    workspaceRoot: string | undefined,
  ): Promise<{
    stateSeeded: boolean;
    blueprintSeeded: boolean;
    gitignoreCovered: boolean;
  }> {
    const notSeeded = {
      stateSeeded: false,
      blueprintSeeded: false,
      gitignoreCovered: false,
    };
    if (!workspaceRoot) {
      this.logger.warn(
        '[harness:start-new-project] No workspace root open; project state not seeded',
      );
      return notSeeded;
    }
    const now = new Date().toISOString();
    const blueprintState = this.buildBlueprintSeed(intake, now);
    const built =
      blueprintState !== undefined
        ? { kind: 'ok' as const, state: blueprintState }
        : buildSeedProjectState(
            // A start that is not seeded from a blueprint must not leave its
            // ref in the free-text file: the state would claim a blueprint it
            // holds no values from.
            intake.blueprint === undefined
              ? intake
              : { ...intake, blueprint: undefined },
            now,
            randomUUID,
          );
    if (built.kind === 'invalid') {
      this.logger.warn(
        '[harness:start-new-project] Seed project state was invalid; not written',
        { paths: built.issues.map((issue) => issue.path) },
      );
      return notSeeded;
    }
    // The build-path suggestion comes from the facts for every start, the
    // user's own text included. It does nothing while there is no decision.
    const written = await seedProjectStateFile(
      this.fileSystem,
      workspaceRoot,
      refreshBuildPathSuggestionForState(built.state),
    );
    if (written.kind === 'io-error') {
      this.logger.warn(
        '[harness:start-new-project] Project state could not be written',
        { error: written.message },
      );
      return notSeeded;
    }
    return {
      stateSeeded: true,
      blueprintSeeded: blueprintState !== undefined,
      gitignoreCovered: await this.ensureStateGitignore(workspaceRoot),
    };
  }

  /**
   * Append the state-file rules to an existing `.gitignore` when they are
   * missing. Best effort: a failure is logged and the prompt asks the agent to
   * add the rules to the scaffold's own `.gitignore`. A project with no
   * `.gitignore` is left alone (the scaffold creates one).
   */
  private async ensureStateGitignore(workspaceRoot: string): Promise<boolean> {
    const gitignorePath = join(workspaceRoot, '.gitignore');
    try {
      if (!(await this.fileSystem.exists(gitignorePath))) return false;
      // A link could send the append outside the workspace.
      const { type, mode } = await this.fileSystem.lstat(gitignorePath);
      if (type === FileType.SymbolicLink) {
        this.logger.warn(
          '[harness:start-new-project] .gitignore is a link; the project state rules were not added',
        );
        return false;
      }
      const current = await this.fileSystem.readFile(gitignorePath);
      const present = new Set(
        current.split(/\r?\n/).map((line) => line.trim()),
      );
      const missing = PROJECT_STATE_GITIGNORE_RULES.filter(
        (rule) => !present.has(rule),
      );
      if (missing.length === 0) return true;
      const eol = current.includes('\r\n') ? '\r\n' : '\n';
      const separator = current === '' || current.endsWith('\n') ? '' : eol;
      const tempPath = join(workspaceRoot, `.gitignore.${randomUUID()}.tmp`);
      const requireDirectory = async () => {
        if (
          (await this.fileSystem.lstat(workspaceRoot)).type !==
          FileType.Directory
        )
          throw new Error('workspace root is not a real directory');
      };
      await requireDirectory();
      let tempCreated = false;
      try {
        await this.fileSystem.writeFileExclusive(
          tempPath,
          `${current}${separator}${missing.join(eol)}${eol}`,
          { mode },
        );
        tempCreated = true;
        await requireDirectory();
        await this.fileSystem.rename(tempPath, gitignorePath);
      } catch (error: unknown) {
        const collision =
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'EEXIST';
        if (tempCreated || !collision) {
          if (await this.fileSystem.exists(tempPath)) {
            await requireDirectory();
            await this.fileSystem.delete(tempPath);
          }
        }
        throw error;
      }
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported - logged; the prompt asks the agent to add the rules.
      this.logger.warn(
        '[harness:start-new-project] Could not update .gitignore for the project state',
        { error: error instanceof Error ? error.message : String(error) },
      );
      return false;
    }
  }

  private registerExtractFacts(): void {
    this.wire<HarnessExtractFactsParams, HarnessExtractFactsResult>(
      'harness:extract-facts',
      'registerExtractFacts',
      async (params) => {
        const { text } = HarnessExtractFactsParamsSchema.parse(params);
        return this.newProjectFacts.extract(text);
      },
    );
  }

  private registerGetProjectState(): void {
    this.wire<HarnessGetProjectStateParams, HarnessGetProjectStateResult>(
      'harness:get-project-state',
      'registerGetProjectState',
      async (params) => {
        const { workspaceRoot: requestedRoot } =
          HarnessGetProjectStateParamsSchema.parse(params);
        const workspaceRoot = findOpenWorkspaceRoot(
          requestedRoot,
          this.workspaceProvider,
        );
        if (!workspaceRoot) {
          return {
            success: false,
            error: 'Workspace root is not an open workspace folder.',
          };
        }
        try {
          return {
            success: true,
            result: await readProjectState(this.fileSystem, workspaceRoot),
          };
        } catch (error: unknown) {
          // degradation-audit: reported - logged; the page shows a retryable error.
          this.logger.warn('[harness:get-project-state] Read failed', {
            error: error instanceof Error ? error.message : String(error),
          });
          return {
            success: false,
            error: 'The project state file could not be read.',
          };
        }
      },
    );
  }

  private registerGetProposal(): void {
    this.wire<HarnessGetProposalParams, HarnessGetProposalResult>(
      'harness:get-proposal',
      'registerGetProposal',
      async (params) => {
        const { sessionId, workspaceRoot: requestedRoot } =
          HarnessGetProposalParamsSchema.parse(params);
        const workspaceRoot = requestedRoot
          ? findOpenWorkspaceRoot(requestedRoot, this.workspaceProvider)
          : undefined;
        if (requestedRoot && !workspaceRoot)
          throw new Error(
            'Pinned workspace root is not an open workspace folder.',
          );
        const store = this.resolveService<IHarnessProposalStore>(
          PLATFORM_TOKENS.HARNESS_PROPOSAL_STORE,
          'HarnessProposalStore',
        );
        return { proposal: await store.get(sessionId, workspaceRoot) };
      },
    );
  }

  private registerWorkflowPrompt(): void {
    this.wire<
      Parameters<HarnessWorkflowPromptService['composePrompt']>[0],
      HarnessWorkflowPromptResponse
    >('harness:workflow-prompt', 'registerWorkflowPrompt', async (params) => {
      const parsed = HarnessWorkflowPromptParamsSchema.parse(params);
      return this.workflowPrompt.composePrompt(parsed);
    });
  }

  // -- Reconciler surface (TASK_2026_278 Batch 4) ---------------------------
  //
  // Three one-line delegates. The logic, the workspace resolution and the
  // `harness:healthChanged` push all live in `HarnessHealthRpcService`; what
  // stays here is registration, Zod parsing and the shared error funnel.

  private registerHealth(): void {
    this.wire<HarnessHealthParams, HarnessHealthResult>(
      'harness:health',
      'registerHealth',
      async (params) =>
        this.healthService.health(
          HarnessHealthParamsSchema.parse(params ?? {}),
        ),
    );
  }

  private registerReconcile(): void {
    this.wire<HarnessReconcileParams, HarnessReconcileResult>(
      'harness:reconcile',
      'registerReconcile',
      async (params) =>
        this.healthService.reconcile(
          HarnessReconcileParamsSchema.parse(params ?? {}),
        ),
    );
  }

  private registerRemove(): void {
    this.wire<HarnessRemoveParams, HarnessRemoveResult>(
      'harness:remove',
      'registerRemove',
      async (params) =>
        this.healthService.remove(HarnessRemoveParamsSchema.parse(params)),
    );
  }

  /**
   * The consent-gated repair (TASK_2026_306 Batch 8).
   *
   * `params` is parsed without a `?? {}` default, unlike `harness:health` and
   * `harness:reconcile` above. Those two are safe to call with nothing; this
   * one moves a directory the user may have written by hand, so a caller that
   * sends no params at all is a bug and must be rejected rather than quietly
   * turned into an empty selection.
   */
  private registerRepairBlocked(): void {
    this.wire<HarnessRepairBlockedParams, HarnessRepairBlockedResult>(
      'harness:repairBlocked',
      'registerRepairBlocked',
      async (params) =>
        this.healthService.repairBlocked(
          HarnessRepairBlockedParamsSchema.parse(params),
        ),
    );
  }

  // -- Skill selection (TASK_2026_316 Batch 3) ------------------------------

  /**
   * `params` defaults to `{}` like `harness:health`, and for the same reason:
   * this reads and writes nothing, so a caller that sends no params at all is
   * asking a well-formed question.
   */
  private registerGetSkillSelection(): void {
    this.wire<HarnessGetSkillSelectionParams, HarnessGetSkillSelectionResult>(
      'harness:get-skill-selection',
      'registerGetSkillSelection',
      async (params) => {
        HarnessGetSkillSelectionParamsSchema.parse(params ?? {});
        return this.skillSelection.getSelection();
      },
    );
  }

  /**
   * Parsed with no `?? {}` default, unlike the getter above.
   *
   * Skills are manifest-owned, so an absent `mode` cannot be given a default
   * here — either candidate is a real user decision with a real consequence,
   * and `'selected'` with no allowlist reaps every managed skill copy in the
   * workspace. A caller that sends nothing is a bug and the schema says so.
   */
  private registerSetSkillSelection(): void {
    this.wire<HarnessSetSkillSelectionParams, HarnessSetSkillSelectionResult>(
      'harness:set-skill-selection',
      'registerSetSkillSelection',
      async (params) =>
        this.skillSelection.setSelection(
          HarnessSetSkillSelectionParamsSchema.parse(params),
        ),
    );
  }
}
