import { BOT_HOST_DENIED_TOOLS } from '@ptah-extension/agent-sdk';
import type {
  ActiveProviderResolver,
  WorkspaceProviderProfileResolver,
} from '@ptah-extension/auth-providers';
import type {
  BotCatalogPort,
  BotHostResolution,
  BotHostResolveInput,
} from '@ptah-extension/bots';
import type { IHarnessSourceResolver } from '@ptah-extension/harness-sync';
import type { ModelSettings } from '@ptah-extension/settings-core';
import { providerRuntimeFor } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { readSkillCandidates } from '../harness/selection/skill-catalog';
import {
  containsPathLikeSegment,
  safeErrorDetail,
} from './bot-session-host-helpers';

export interface BotHostResolutionDependencies {
  readonly logger: Pick<Logger, 'warn'>;
  readonly activeProvider?: Pick<
    ActiveProviderResolver,
    'resolveActiveAuthForPath'
  >;
  readonly workspaceProviderProfileResolver: Pick<
    WorkspaceProviderProfileResolver,
    'resolveStoredModel' | 'resolveProviderProfileForWorkspace'
  >;
  readonly modelSettings: Pick<ModelSettings, 'selectedModel'>;
  readonly catalog?: Pick<BotCatalogPort, 'read'>;
  readonly harnessSources?: Pick<IHarnessSourceResolver, 'resolve'>;
}

/** Resolves provider, model, effort, and host tool denials for a bot turn. */
export async function resolveBotHostExecution(
  deps: BotHostResolutionDependencies,
  input: BotHostResolveInput,
): Promise<BotHostResolution> {
  if (input.runtime.kind === 'lane') {
    return {
      ok: false,
      code: 'BOT_RUNTIME_UNSUPPORTED',
      reason: 'Lane runtimes are not supported for bot conversations yet.',
    };
  }

  let activeProviderId: string;
  try {
    const auth = deps.activeProvider?.resolveActiveAuthForPath(
      input.workspaceRoot,
    );
    if (!auth?.providerId) {
      return {
        ok: false,
        code: 'BOT_POLICY_UNAVAILABLE',
        reason: 'Active workspace provider could not be determined.',
      };
    }
    activeProviderId = auth.providerId;
  } catch (error: unknown) {
    deps.logger.warn(
      '[BotSessionHostAdapter] Active workspace provider lookup failed',
      {
        botId: input.botId,
        error: safeErrorDetail(error),
      },
    );
    return {
      ok: false,
      code: 'BOT_POLICY_UNAVAILABLE',
      reason: 'Active workspace provider lookup failed.',
    };
  }

  const activeRuntime = providerRuntimeFor(activeProviderId);
  if (activeRuntime !== 'claude-sdk') {
    return {
      ok: false,
      code: 'BOT_RUNTIME_UNSUPPORTED',
      reason: `Active workspace provider "${activeProviderId}" uses runtime "${activeRuntime}", but bot conversations only support claude-sdk.`,
    };
  }

  if (
    input.runtime.kind === 'main' &&
    input.runtime.providerId !== activeProviderId
  ) {
    return {
      ok: false,
      code: 'BOT_RUNTIME_UNSUPPORTED',
      reason: `Bot main provider "${input.runtime.providerId}" does not match the workspace active provider "${activeProviderId}".`,
    };
  }

  const requestedModel =
    input.runtime.kind === 'main' && input.runtime.model?.trim()
      ? input.runtime.model.trim()
      : deps.modelSettings.selectedModel.get() || 'default';
  const resolvedModel = deps.workspaceProviderProfileResolver.resolveStoredModel
    ? deps.workspaceProviderProfileResolver.resolveStoredModel(
        input.workspaceRoot,
        requestedModel,
      )
    : requestedModel;

  let profile: Awaited<
    ReturnType<
      WorkspaceProviderProfileResolver['resolveProviderProfileForWorkspace']
    >
  >;
  try {
    profile =
      await deps.workspaceProviderProfileResolver.resolveProviderProfileForWorkspace(
        input.workspaceRoot,
        resolvedModel,
      );
  } catch (error: unknown) {
    deps.logger.warn(
      '[BotSessionHostAdapter] Workspace provider profile lookup failed',
      {
        botId: input.botId,
        error: safeErrorDetail(error),
      },
    );
    return {
      ok: false,
      code: 'BOT_RESOURCE_MISSING',
      reason: 'Workspace provider profile could not be resolved.',
    };
  }

  const checkExplicitMainModelOrEffort =
    input.runtime.kind === 'main' &&
    (input.runtime.model !== undefined || input.runtime.effort !== undefined);
  if (input.skills.length > 0 || checkExplicitMainModelOrEffort) {
    const resourceFailure = await checkCatalogResources(deps, input);
    if (resourceFailure) {
      return resourceFailure;
    }
  }

  const effort =
    input.runtime.kind === 'main' && input.runtime.effort !== undefined
      ? input.runtime.effort
      : profile?.reasoningEffort;
  const finalModel =
    resolvedModel === 'default' && profile?.model
      ? profile.model
      : resolvedModel;

  return {
    ok: true,
    runtime: 'claude-sdk',
    providerId: activeProviderId,
    model: finalModel,
    ...(effort ? { effort } : {}),
    hostDeny: [...BOT_HOST_DENIED_TOOLS],
  };
}

async function checkCatalogResources(
  deps: BotHostResolutionDependencies,
  input: BotHostResolveInput,
): Promise<Extract<BotHostResolution, { ok: false }> | null> {
  if (deps.catalog) {
    try {
      const snapshot = await deps.catalog.read(
        { kind: 'workspace', workspaceRoot: input.workspaceRoot },
        {
          runtime: input.runtime,
          skills: [...input.skills],
          toolRequirements: { allow: [], deny: [] },
        },
      );
      const failureCodes = new Set([
        ...(input.skills.length > 0
          ? ['SKILL_UNRESOLVED', 'SKILLS_UNAVAILABLE']
          : []),
        'MODEL_UNRESOLVED',
        'EFFORT_UNSUPPORTED',
        'RUNTIME_UNRESOLVED',
      ]);
      const failed = snapshot.diagnostics.find((d) => failureCodes.has(d.code));
      if (failed) {
        if (containsPathLikeSegment(failed.message)) {
          deps.logger.warn(
            '[BotSessionHostAdapter] Sanitized catalog diagnostic with path',
            {
              botId: input.botId,
              diagnosticCode: failed.code,
              detail: failed.message,
            },
          );
          return {
            ok: false,
            code: 'BOT_RESOURCE_MISSING',
            reason: 'Required bot resource is unavailable.',
          };
        }
        return {
          ok: false,
          code: 'BOT_RESOURCE_MISSING',
          reason: failed.message,
        };
      }
      return null;
    } catch (error: unknown) {
      deps.logger.warn(
        '[BotSessionHostAdapter] Bot resource catalog check failed',
        {
          botId: input.botId,
          error: safeErrorDetail(error),
        },
      );
      return {
        ok: false,
        code: 'BOT_RESOURCE_MISSING',
        reason: 'Bot resource catalog check failed.',
      };
    }
  }

  if (input.skills.length > 0 && deps.harnessSources) {
    try {
      const sources = await deps.harnessSources.resolve(input.workspaceRoot);
      const available = new Set(
        readSkillCandidates(sources).map((candidate) => candidate.slug),
      );
      for (const skill of input.skills) {
        if (!available.has(skill.id)) {
          return {
            ok: false,
            code: 'BOT_RESOURCE_MISSING',
            reason: `Selected skill "${skill.id}" is unavailable.`,
          };
        }
      }
    } catch (error: unknown) {
      deps.logger.warn('[BotSessionHostAdapter] Skill catalog check failed', {
        botId: input.botId,
        error: safeErrorDetail(error),
      });
      return {
        ok: false,
        code: 'BOT_RESOURCE_MISSING',
        reason: 'Skill catalog is unavailable.',
      };
    }
  }

  return null;
}
