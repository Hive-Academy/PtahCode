/**
 * Lane-routing composition (part A §2, SC-9, D11).
 *
 * Hosts pass the logger they already own. `DecisionModelConfig` is a plain
 * class, so it is built here with `useFactory` (precedent
 * `auth-providers/src/lib/di/register.ts`). Optional ports are resolved
 * only when the host has registered them. `FAILURE_CLASSIFIER` is built
 * here and reads `STRUCTURED_DECISION` only when that token is registered.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';

import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';

import {
  PLATFORM_TOKENS,
  type IFileSystemProvider,
  type ISecretStorage,
  type IStateStorage,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type { LaneOutcomeReader } from '@ptah-extension/shared';

import { LaneCatalogStore } from '../catalog/lane-catalog.store';
import { DecisionModelCatalog } from '../decision-model/decision-model.catalog';
import { DecisionModelConfig } from '../decision-model/decision-model.config';
import {
  DecisionCaller,
  type DecisionCallerDependencies,
} from '../decision-model/decision-caller';
import { DecisionGuard } from '../decision-model/decision-guard';
import { SkillRankingCallerService } from '../decision-model/skill-ranking-caller.service';
import type { StructuredDecisionCompleter } from '../decision-model/structured-decision.port';
import type { RoutingBypassReaderPort } from '../evidence/routing-bypass.port';
import { RoutingEvidenceService } from '../evidence/routing-evidence.service';
import { DecisionModelFailureClassifier } from '../failure-class/decision-model-failure-classifier';
import type { LaneModelListing } from '../lane-model-listing.port';
import type { PhaseDefinitionReader } from '../phase-definition-reader.port';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import { CapabilityMatrixStore } from '../matrix/capability-matrix.store';
import { RotationStore } from '../ranking/rotation.store';
import {
  RouteDecideService,
  type RouteDecideDependencies,
} from '../route-decide.service';
import { HostRoutingSetting } from '../scope/host-routing-setting';
import { LaneRotationSetting } from '../scope/lane-rotation-setting';
import { PerformanceRoutingSetting } from '../scope/performance-routing-setting';
import { RoutingGuidanceSetting } from '../scope/routing-guidance-setting';
import { RoutingRulesModelCap } from '../scope/routing-rules-model-cap';
import { RoutingRulesSetting } from '../scope/routing-rules-setting';
import {
  BurnRatePenaltySetting,
  ChildKeywordPromotionSetting,
  LaneHealthBreakerSetting,
} from '../scope/routing-toggle-settings';
import { WorkspaceRoutingOverridesReader } from '../scope/workspace-routing-overrides';
import { PreflightReuseCache } from '../scope/preflight-reuse-cache';
import { ScopeCheckService } from '../scope/scope-check.service';
import { DecisionModelTaskKindClassifier } from '../task-kind/decision-model-task-kind-classifier';
import { UserLanePinRegistry } from '../route/user-lane-pin.registry';
import { LANE_ROUTING_TOKENS } from './tokens';
import { ChildSettingRouterService } from '../child-session/child-setting-router.service';

/**
 * `platform-core` joins `homedir()` with `.ptah` privately and exports no
 * helper (batch 16, PA-2). This factory uses the same path. The matrix
 * store does not expand `~`.
 */
function ptahHomeDir(): string {
  return join(homedir(), '.ptah');
}

function optional<T>(
  container: DependencyContainer,
  token: symbol,
): T | undefined {
  if (!container.isRegistered(token, true)) return undefined;
  return container.resolve<T>(token);
}

export function registerLaneRoutingServices(
  container: DependencyContainer,
  logger: LaneRoutingLogger,
): void {
  container.registerInstance(LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY, new UserLanePinRegistry());
  container.registerInstance(LANE_ROUTING_TOKENS.LOGGER, logger);
  // Shared per container: one overlay reader cache and one RoutingRulesSetting
  // serve RouteDecideService, ChildSettingRouterService and RoutingRulesModelCap.
  let overridesResolved = false;
  let cachedOverridesReader: WorkspaceRoutingOverridesReader | undefined;
  const resolveOverridesReader = (
    c: DependencyContainer,
  ): WorkspaceRoutingOverridesReader | undefined => {
    if (!overridesResolved) {
      overridesResolved = true;
      const fs = optional<IFileSystemProvider>(
        c,
        PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER,
      );
      if (fs !== undefined) {
        cachedOverridesReader = new WorkspaceRoutingOverridesReader(
          fs,
          c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        );
      }
    }
    return cachedOverridesReader;
  };
  let cachedRoutingRulesSetting: RoutingRulesSetting | undefined;
  const resolveRoutingRulesSetting = (
    c: DependencyContainer,
  ): RoutingRulesSetting => {
    cachedRoutingRulesSetting ??= new RoutingRulesSetting(
      c.resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER),
      c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
      resolveOverridesReader(c),
    );
    return cachedRoutingRulesSetting;
  };
  // One guard per container: its per-model admission state must be shared by
  // every DecisionCaller below. Building it makes no network request.
  container.register(LANE_ROUTING_TOKENS.DECISION_GUARD, {
    useFactory: instanceCachingFactory(
      (c) =>
        new DecisionGuard(
          c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        ),
    ),
  });
  container.register(LANE_ROUTING_TOKENS.DECISION_CALLER, {
    useFactory: instanceCachingFactory((c) => {
      const structured = optional<StructuredDecisionCompleter>(
        c,
        LANE_ROUTING_TOKENS.STRUCTURED_DECISION,
      );
      const workspace = c.resolve<IWorkspaceProvider>(
        PLATFORM_TOKENS.WORKSPACE_PROVIDER,
      );
      return new DecisionCaller({
        config: c.resolve<DecisionModelConfig>(
          LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
        ),
        logger: c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        readPrefillTokensPerSecond: () =>
          workspace.getConfiguration<unknown>(
            'ptah',
            'agentOrchestration.decisionModelPrefillTokensPerSecond',
          ),
        guard: c.resolve<DecisionGuard>(LANE_ROUTING_TOKENS.DECISION_GUARD),
        ...(structured !== undefined ? { structured } : {}),
      });
    }),
  });
  container.register(LANE_ROUTING_TOKENS.SKILL_RANKING_CALLER, {
    useFactory: instanceCachingFactory(
      (c) =>
        new SkillRankingCallerService(
          c.resolve<DecisionCaller>(LANE_ROUTING_TOKENS.DECISION_CALLER),
          c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        ),
    ),
  });
  container.register(LANE_ROUTING_TOKENS.CHILD_SETTING_ROUTER, {
    useFactory: instanceCachingFactory((c) => {
      const workspace = c.resolve<IWorkspaceProvider>(
        PLATFORM_TOKENS.WORKSPACE_PROVIDER,
      );
      const childLogger = c.resolve<LaneRoutingLogger>(
        LANE_ROUTING_TOKENS.LOGGER,
      );
      return new ChildSettingRouterService(
        c.resolve<DecisionModelConfig>(
          LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
        ),
        childLogger,
        optional<StructuredDecisionCompleter>(
          c,
          LANE_ROUTING_TOKENS.STRUCTURED_DECISION,
        ),
        c.resolve<DecisionGuard>(LANE_ROUTING_TOKENS.DECISION_GUARD),
        resolveRoutingRulesSetting(c),
        new ChildKeywordPromotionSetting(workspace, childLogger),
      );
    }),
  });
  container.register(LANE_ROUTING_TOKENS.ROUTING_RULES_MODEL_CAP, {
    useFactory: instanceCachingFactory(
      (c) =>
        new RoutingRulesModelCap(
          resolveRoutingRulesSetting(c),
          c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        ),
    ),
  });

  container.register(LANE_ROUTING_TOKENS.ROTATION_STORE, {
    useFactory: instanceCachingFactory(
      (c) =>
        new RotationStore(
          c.resolve<IStateStorage>(PLATFORM_TOKENS.STATE_STORAGE),
          c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        ),
    ),
  });

  container.register(LANE_ROUTING_TOKENS.CAPABILITY_MATRIX_STORE, {
    useFactory: instanceCachingFactory((c) => {
      const outcomeReader = optional<LaneOutcomeReader>(
        c,
        LANE_ROUTING_TOKENS.LANE_OUTCOME_READER,
      );
      return new CapabilityMatrixStore({
        fileSystem: c.resolve<IFileSystemProvider>(
          PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER,
        ),
        workspace: optional<IWorkspaceProvider>(c, PLATFORM_TOKENS.WORKSPACE_PROVIDER),
        ptahHomeDir: ptahHomeDir(),
        ...(outcomeReader !== undefined ? { outcomeReader } : {}),
        logger: c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
      });
    }),
  });

  container.register(LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG, {
    useFactory: instanceCachingFactory((c) => {
      const structured = optional<StructuredDecisionCompleter>(
        c,
        LANE_ROUTING_TOKENS.STRUCTURED_DECISION,
      );
      return new DecisionModelConfig(
        c.resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER),
        c.resolve<ISecretStorage>(PLATFORM_TOKENS.SECRET_STORAGE),
        c.resolve<IStateStorage>(PLATFORM_TOKENS.STATE_STORAGE),
        c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        structured,
        undefined,
        c.resolve<DecisionGuard>(LANE_ROUTING_TOKENS.DECISION_GUARD),
      );
    }),
  });

  container.register(LANE_ROUTING_TOKENS.HOST_ROUTING_SETTING, {
    useFactory: instanceCachingFactory(
      (c) =>
        new HostRoutingSetting(
          c.resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER),
          c.resolve<DecisionModelConfig>(
            LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
          ),
        ),
    ),
  });

  container.register(LANE_ROUTING_TOKENS.PREFLIGHT_REUSE_CACHE, {
    useFactory: instanceCachingFactory(
      (c) =>
        new PreflightReuseCache(
          c.resolve<HostRoutingSetting>(
            LANE_ROUTING_TOKENS.HOST_ROUTING_SETTING,
          ),
        ),
    ),
  });

  container.register(LANE_ROUTING_TOKENS.SCOPE_CHECK_SERVICE, {
    useFactory: instanceCachingFactory((c) => {
      const structured = optional<StructuredDecisionCompleter>(
        c,
        LANE_ROUTING_TOKENS.STRUCTURED_DECISION,
      );
      return new ScopeCheckService({
        config: c.resolve<DecisionModelConfig>(
          LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
        ),
        logger: c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        setting: c.resolve<HostRoutingSetting>(
          LANE_ROUTING_TOKENS.HOST_ROUTING_SETTING,
        ),
        guard: c.resolve<DecisionGuard>(LANE_ROUTING_TOKENS.DECISION_GUARD),
        ...(structured !== undefined ? { structured } : {}),
      });
    }),
  });

  // The catalog reads the base URL on each `list` call; building it makes no
  // network request.
  container.register(LANE_ROUTING_TOKENS.DECISION_MODEL_CATALOG, {
    useFactory: instanceCachingFactory(
      (c) =>
        new DecisionModelCatalog(
          c.resolve<DecisionModelConfig>(
            LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
          ),
          c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        ),
    ),
  });

  container.register(LANE_ROUTING_TOKENS.LANE_CATALOG_STORE, {
    useFactory: instanceCachingFactory(
      (c) =>
        new LaneCatalogStore(
          c.resolve<IStateStorage>(PLATFORM_TOKENS.STATE_STORAGE),
          c.resolve<LaneModelListing>(LANE_ROUTING_TOKENS.LANE_MODEL_LISTING),
          c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        ),
    ),
  });

  container.register(LANE_ROUTING_TOKENS.ROUTING_EVIDENCE_SERVICE, {
    useFactory: instanceCachingFactory(
      (c) =>
        new RoutingEvidenceService({
          catalog: c.resolve<LaneCatalogStore>(
            LANE_ROUTING_TOKENS.LANE_CATALOG_STORE,
          ),
          outcomeReader: optional<LaneOutcomeReader>(
            c,
            LANE_ROUTING_TOKENS.LANE_OUTCOME_READER,
          ),
          bypassReader: optional<RoutingBypassReaderPort>(c, LANE_ROUTING_TOKENS.ROUTING_BYPASS_READER),
          logger: c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
          performanceRouting: new PerformanceRoutingSetting(
            c.resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER),
            c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
          ),
        }),
    ),
  });

  container.register(LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE, {
    useFactory: instanceCachingFactory((c) => {
      const phaseDefinitionReader = optional<PhaseDefinitionReader>(
        c,
        LANE_ROUTING_TOKENS.PHASE_DEFINITION_READER,
      );
      const listing = optional<LaneModelListing>(
        c,
        LANE_ROUTING_TOKENS.LANE_MODEL_LISTING,
      );
      const structured = optional<StructuredDecisionCompleter>(
        c,
        LANE_ROUTING_TOKENS.STRUCTURED_DECISION,
      );
      const workspace = c.resolve<IWorkspaceProvider>(
        PLATFORM_TOKENS.WORKSPACE_PROVIDER,
      );
      const logger = c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER);
      // One overlay reader (and cache) serves every workspace-overridable key.
      const overridesReader = resolveOverridesReader(c);
      // `RouteDecideService` passes its whole dependency object to its
      // `DecisionCaller`, so the guard reaches it from here. The intersection
      // keeps the guard typed until `RouteDecideDependencies` declares it.
      const deps: RouteDecideDependencies &
        Pick<DecisionCallerDependencies, 'guard'> = {
        readPrefillTokensPerSecond: () =>
          workspace.getConfiguration<unknown>(
            'ptah',
            'agentOrchestration.decisionModelPrefillTokensPerSecond',
          ),
        routingRulesSetting: resolveRoutingRulesSetting(c),
        routingGuidanceSetting: new RoutingGuidanceSetting(workspace, logger, overridesReader),
        burnRatePenaltySetting: new BurnRatePenaltySetting(workspace, logger, overridesReader),
        laneHealthBreakerSetting: new LaneHealthBreakerSetting(workspace, logger),
        rotationSetting: new LaneRotationSetting(
          workspace,
          c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        ),
        performanceRouting: new PerformanceRoutingSetting(
          workspace,
          c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        ),
        config: c.resolve<DecisionModelConfig>(
          LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
        ),
        matrix: c.resolve<CapabilityMatrixStore>(
          LANE_ROUTING_TOKENS.CAPABILITY_MATRIX_STORE,
        ),
        rotation: c.resolve<RotationStore>(LANE_ROUTING_TOKENS.ROTATION_STORE),
        logger: c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        reuse: c.resolve<PreflightReuseCache>(
          LANE_ROUTING_TOKENS.PREFLIGHT_REUSE_CACHE,
        ),
        guard: c.resolve<DecisionGuard>(LANE_ROUTING_TOKENS.DECISION_GUARD),
        ...(listing !== undefined
          ? {
              listing,
              catalog: c.resolve<LaneCatalogStore>(
                LANE_ROUTING_TOKENS.LANE_CATALOG_STORE,
              ),
            }
          : {}),
        ...(structured !== undefined ? { structured } : {}),
        ...(phaseDefinitionReader !== undefined
          ? { phaseDefinitionReader }
          : {}),
      };
      return new RouteDecideService(deps);
    }),
  });

  container.register(LANE_ROUTING_TOKENS.FAILURE_CLASSIFIER, {
    useFactory: instanceCachingFactory((c) => {
      const structured = optional<StructuredDecisionCompleter>(
        c,
        LANE_ROUTING_TOKENS.STRUCTURED_DECISION,
      );
      return new DecisionModelFailureClassifier({
        guard: c.resolve<DecisionGuard>(LANE_ROUTING_TOKENS.DECISION_GUARD),
        config: c.resolve<DecisionModelConfig>(
          LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
        ),
        logger: c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        ...(structured !== undefined ? { structured } : {}),
      });
    }),
  });

  container.register(LANE_ROUTING_TOKENS.TASK_KIND_CLASSIFIER, {
    useFactory: instanceCachingFactory((c) => {
      const structured = optional<StructuredDecisionCompleter>(
        c,
        LANE_ROUTING_TOKENS.STRUCTURED_DECISION,
      );
      return new DecisionModelTaskKindClassifier({
        config: c.resolve<DecisionModelConfig>(
          LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
        ),
        logger: c.resolve<LaneRoutingLogger>(LANE_ROUTING_TOKENS.LOGGER),
        guard: c.resolve<DecisionGuard>(LANE_ROUTING_TOKENS.DECISION_GUARD),
        ...(structured !== undefined ? { structured } : {}),
      });
    }),
  });
}
