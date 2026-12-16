import { inject, injectable } from 'tsyringe';
import {
  BackgroundRunError,
  SDK_TOKENS,
  type BackgroundRunTarget,
  type BackgroundTargetRequest,
  type IBackgroundNativeRunnerRegistry,
  type IBackgroundTargetResolver,
  type IProviderAuthResolver,
  type OneShotAuthOverride,
  type SavedSetupPair,
  type SetupPin,
  type SetupTargetResolution,
  type WorkspaceTargetResolution,
} from '@ptah-extension/agent-sdk';
import {
  isClaudeConnectionProviderId,
  BACKGROUND_ROLE_CELLS,
  getAnthropicProvider,
  getBackgroundRoleCell,
  providerRuntimeFor,
  toBackgroundMatrixProviderId,
  type BackgroundRole,
  type InheritedBackgroundTarget,
  type ProviderTierScope,
  type SetupPairState,
} from '@ptah-extension/shared';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import type { ProviderModelsService } from '../provider-models.service';
import { ProviderAuthError, unavailableProviderMessage } from './provider-auth.error';
import { ProviderQuotaError } from './provider-quota.error';
import {
  awaitBackgroundResolution,
  checkBackgroundSignal,
  type WorkspaceLlmResolver,
} from './workspace-llm-resolver';

function freezeAuth(auth: OneShotAuthOverride): Readonly<OneShotAuthOverride> {
  return Object.freeze({ ...auth, env: Object.freeze({ ...auth.env }) });
}

/** Tier scope for the inherited-target preview. `lane` mirrors a tools-off, one-shot role. */
const INHERITED_TARGET_TIER_SCOPE: Readonly<Record<BackgroundRole, ProviderTierScope>> = {
  setup: 'mainAgent',
  'memory-curator': 'mainAgent',
  enhancement: 'lane',
  intern: 'mainAgent',
  'voice-refiner': 'lane',
};

function isKnownProvider(providerId: string): boolean {
  return isClaudeConnectionProviderId(providerId) ||
    providerId === 'apiKey' ||
    providerId === 'claudeCli' ||
    getAnthropicProvider(providerId) !== undefined;
}

@injectable()
export class BackgroundTargetResolver implements IBackgroundTargetResolver {
  constructor(
    @inject(SDK_TOKENS.SDK_PROVIDER_AUTH_RESOLVER)
    private readonly providerAuth: IProviderAuthResolver,
    @inject(SDK_TOKENS.SDK_WORKSPACE_LLM_RESOLVER)
    private readonly workspace: WorkspaceLlmResolver,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS)
    private readonly providerModels: Pick<ProviderModelsService, 'resolveActiveProviderId'>,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY, { isOptional: true })
    private readonly nativeRunners?: Pick<IBackgroundNativeRunnerRegistry, 'get'>,
  ) {}

  async resolveTarget(
    request: BackgroundTargetRequest,
    signal?: AbortSignal,
  ): Promise<BackgroundRunTarget> {
    checkBackgroundSignal(signal);
    const pin = request.providerId.trim();
    if (!pin) {
      const result = await this.resolveWorkspace(request, signal);
      checkBackgroundSignal(signal);
      return result.target;
    }

    this.workspace.assertBackgroundQuota(pin);
    const providerId = await this.workspace.resolveBackgroundPin(pin, request.workspaceRoot.trim(), signal);
    checkBackgroundSignal(signal);
    const scope = request.scope;
    const runtime = providerRuntimeFor(providerId);
    const preferredTier =
      (request.role === 'enhancement' || request.role === 'voice-refiner') && runtime === 'claude-sdk'
        ? 'haiku'
        : undefined;
    const { model, modelSource, rejectedModel } = this.workspace.selectBackgroundModel(
      providerId, scope, request.workspaceRoot.trim(), request.model, undefined, preferredTier,
    );
    const selection = { model, modelSource, ...(rejectedModel && { rejectedModel }) };
    if (rejectedModel && request.model.trim()) {
      this.logger.warn(
        `[BackgroundTargetResolver] Pinned ${request.role} model is not offered by ${providerId}; using fallback`,
        { providerId, role: request.role, rejectedModel, model, modelSource },
      );
    }
    const matrixProviderId = toBackgroundMatrixProviderId(providerId);
    if (BACKGROUND_ROLE_CELLS[request.role].some(cell => getBackgroundRoleCell(cell, matrixProviderId)?.status === 'deferred')) {
      throw new BackgroundRunError('deferred-provider', { providerId });
    }
    if (!isKnownProvider(providerId)) {
      throw new ProviderAuthError(providerId, unavailableProviderMessage(providerId));
    }

    const authSource = request.authSource ?? 'pinned';
    if (runtime !== 'claude-sdk') {
      return Object.freeze({ runtime, providerId, scope, authSource, ...selection });
    }

    let auth: OneShotAuthOverride | null;
    try {
      auth = await awaitBackgroundResolution(() => this.providerAuth.resolve(providerId, scope), signal);
    } catch (error: unknown) {
      checkBackgroundSignal(signal);
      if (error instanceof ProviderQuotaError) throw error;
      throw new BackgroundRunError('auth', { providerId });
    }
    checkBackgroundSignal(signal);
    if (auth === null && authSource === 'pinned') {
      return Object.freeze({
        runtime, providerId, scope, authSource, ...selection, auth,
        assertAmbientProviderCurrent: () => {
          if (this.providerModels.resolveActiveProviderId() !== providerId) {
            throw new BackgroundRunError('auth', { providerId, code: 'active-provider-changed' });
          }
        },
      });
    }
    return Object.freeze({
      runtime, providerId, scope, authSource, ...selection, auth: auth === null ? null : freezeAuth(auth),
    });
  }

  async resolveSetupTarget(
    workspaceRoot: string | undefined,
    setupPin: SetupPin,
    signal?: AbortSignal,
  ): Promise<SetupTargetResolution> {
    checkBackgroundSignal(signal);
    const { provider, model } = setupPin;
    const saved: SavedSetupPair = { provider, model, provenance: provider || model ? 'set' : 'unset' };
    const pinnedProvider = provider?.trim() || null;
    const pinnedModel = model?.trim() || null;
    const path = workspaceRoot?.trim() ?? '';
    const active = pinnedProvider ? undefined : await this.workspace.resolveBackgroundWorkspaceAuth(path, signal);
    checkBackgroundSignal(signal);
    const providerId = pinnedProvider ?? active?.providerId ?? '';
    const source = pinnedProvider || pinnedModel ? 'setup' : 'workspace';
    const authSource = pinnedProvider ? 'pinned' : 'inherited-workspace';
    const attempt = { provider: providerId, model: pinnedModel, source } as const;
    const state = (value: SetupPairState): SetupTargetResolution => ({ kind: 'state', state: value, saved });

    try {
      this.workspace.assertBackgroundQuota(providerId);
      const matrixProviderId = toBackgroundMatrixProviderId(providerId);
      for (const cellId of BACKGROUND_ROLE_CELLS.setup) {
        const cell = getBackgroundRoleCell(cellId, matrixProviderId);
        if (cell?.status === 'deferred') {
          return state({ kind: 'unavailable', ...attempt, cause: 'deferred-provider' });
        }
        if (cell?.status === 'approved-exception') {
          return state({ kind: 'unavailable', ...attempt, cause: 'role-exception' });
        }
      }
      if (!isKnownProvider(providerId)) {
        return state({ kind: 'invalid', ...attempt, cause: 'provider-unknown' });
      }

      const runtime = providerRuntimeFor(providerId);
      if (runtime !== 'claude-sdk') {
        if (pinnedProvider && !pinnedModel) {
          return state({ kind: 'invalid', ...attempt, cause: 'model-missing' });
        }
        const stale = pinnedModel && !this.workspace.isBackgroundModelOffered(providerId, pinnedModel);
        if (stale && pinnedProvider) {
          return state({ kind: 'invalid', ...attempt, cause: 'model-stale' });
        }
        const scope = 'mainAgent';
        const selection = this.workspace.selectBackgroundModel(providerId, scope, path, stale ? '' : pinnedModel ?? '');
        const availability = this.nativeRunners?.get(runtime)?.availability(providerId);
        if (availability !== 'available') {
          return state({
            kind: 'unavailable', ...attempt, model: selection.model || null,
            cause: availability === 'not-installed' ? 'not-installed' : 'runtime-unavailable',
          });
        }
        return {
          kind: 'ready-native',
          target: Object.freeze({ runtime, providerId, scope, authSource, ...selection }),
          saved,
        };
      }

      const resolution = await this.workspace.resolveBackgroundSetupSdk(path, pinnedProvider, pinnedModel, active, signal);
      checkBackgroundSignal(signal);
      if (resolution.kind === 'invalid' || resolution.kind === 'unavailable') {
        const failure = { ...resolution };
        delete failure.storedPair;
        return state(failure);
      }
      const { snapshot } = resolution;
      this.workspace.assertBackgroundQuota(snapshot.providerId);
      const workspaceModel = active && this.workspace.readBackgroundWorkspaceModel(providerId, active.authMethod, path);
      let modelSource: BackgroundRunTarget['modelSource'] = 'tier';
      if (pinnedModel && snapshot.model.toLowerCase() === pinnedModel.toLowerCase()) modelSource = 'pinned';
      else if (workspaceModel && snapshot.model.toLowerCase() === workspaceModel.toLowerCase()) modelSource = 'workspace';
      else if (snapshot.model === 'sonnet') modelSource = 'runtime-default';
      return {
        kind: 'ready-sdk',
        snapshot,
        saved,
        target: Object.freeze({
          runtime, providerId: snapshot.providerId, model: snapshot.model, modelSource,
          scope: 'mainAgent', authSource, auth: freezeAuth(snapshot.auth),
        }),
      };
    } catch (error: unknown) {
      checkBackgroundSignal(signal);
      if (error instanceof ProviderQuotaError) {
        return state({ kind: 'unavailable', ...attempt, cause: 'cooling-down', retryAfterMs: error.retryAfterMs });
      }
      throw new BackgroundRunError('unreachable', { providerId });
    }
  }

  async resolveFallbackTarget(
    role: BackgroundRole,
    workspaceRoot: string,
    signal?: AbortSignal,
  ): Promise<BackgroundRunTarget> {
    const { target } = await this.resolveWorkspace({
      role, workspaceRoot, model: '', scope: 'mainAgent', authSource: 'fallback-active',
    }, signal);
    checkBackgroundSignal(signal);
    return target;
  }

  resolveWorkspaceTarget(
    role: BackgroundRole,
    workspaceRoot: string | undefined,
    signal?: AbortSignal,
  ): Promise<WorkspaceTargetResolution> {
    return this.resolveWorkspace({ role, workspaceRoot, model: '', scope: 'mainAgent' }, signal);
  }

  /** Pair-only preview for eligibility. SDK credentials are built at target resolution. */
  async resolveInheritedTarget(
    role: BackgroundRole,
    workspaceRoot: string | undefined,
    signal?: AbortSignal,
  ): Promise<(Pick<BackgroundRunTarget, 'providerId' | 'model' | 'modelSource'> & Pick<InheritedBackgroundTarget, 'rejectedModel'>) | null> {
    const path = workspaceRoot?.trim() ?? '';
    const requestedModel = this.workspace.readInheritedRoleModel(role, path);
    const { providerId, model, modelSource, rejectedModel } = await this.workspace.selectBackgroundWorkspace(
      path, INHERITED_TARGET_TIER_SCOPE[role], requestedModel, signal,
    );
    checkBackgroundSignal(signal);
    return isKnownProvider(providerId) ? { providerId, model, modelSource, ...(rejectedModel && { rejectedModel }) } : null;
  }

  async assertTargetDispatchable(target: BackgroundRunTarget): Promise<void> {
    this.workspace.assertBackgroundQuota(target.providerId);
  }

  private async resolveWorkspace(
    request: Omit<BackgroundTargetRequest, 'providerId' | 'workspaceRoot'> & { workspaceRoot: string | undefined },
    signal?: AbortSignal,
  ): Promise<WorkspaceTargetResolution> {
    checkBackgroundSignal(signal);
    const { scope } = request;
    const authSource = request.authSource ?? (request.workspaceRoot?.trim() ? 'inherited-workspace' : 'inherited-active');
    const resolved = await this.workspace.resolveBackgroundForPath(
      request.role, request.workspaceRoot, scope, request.model, signal,
    );
    checkBackgroundSignal(signal);
    const { model, modelSource } = resolved;
    if (resolved.kind === 'native') {
      const providerId = resolved.providerId;
      const runtime = providerRuntimeFor(providerId);
      return { kind: 'ready-native', target: Object.freeze({ runtime, providerId, model, modelSource, authSource, scope }) };
    }
    const { snapshot } = resolved;
    const target = Object.freeze({
      runtime: 'claude-sdk' as const, providerId: snapshot.providerId, model, modelSource,
      authSource, scope, auth: snapshot.auth ? freezeAuth(snapshot.auth) : null,
    });
    return { kind: 'ready-sdk', snapshot, target };
  }
}
